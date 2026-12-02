'use strict';

/**
 * External Cloud LLM Translation Adapter (OpenAI · Anthropic Claude · Google Gemini · OpenAI-Compatible)
 *
 * Security Invariants (v3.1.0 — Extenra v3.3.0 `ctx.secrets` + `net.fetch secretHeaders`):
 * - Strictly HTTPS non-loopback endpoints ONLY (blocks HTTP, loopback, RFC1918, link-local, IMDS, userinfo, secret queries).
 * - NEVER accepts or stores plaintext API keys inside config objects or `localStorage`.
 * - Passes ONLY declarative `secretHeaders` descriptors (`{ HeaderName: { secretKey, prefix? } }`) to `fetchFn`,
 *   so the Extenra host main process (Desktop OS-encrypted vault / Remote Bridge) injects credentials
 *   strictly AFTER the target URL passes allowlist checks.
 */

const {
  isInvalidCachedOrTranslatedText,
  restoreIdentifiersInThoughtText,
} = require('../../core/text-tokenizer');
const {
  isHttpsNonLoopbackEndpoint,
  stripTrailingSlashes,
  validateTranslationEndpointUrl,
} = require('./endpoint-validator');
const { createLinkedAbort } = require('./google-translate');
const {
  LLM_SYSTEM_PROMPT,
  LLM_BATCH_SYSTEM_PROMPT,
  isSuspiciouslyAmplifiedTranslation,
  sanitizeLlmOutput,
  normalizeLlmTranslationInput,
  computeBatchMaxTokens,
  executeLlmBatchTranslation,
} = require('./llm-batch-protocol');

const SECRET_QUERY_RE = /[?&](?:key|api_key|apikey|token|access_token|secret|auth)=/i;
const SAFE_MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,127}$/;
const LEGACY_OPENAI_TEMP_MODEL_RE = /^(?:gpt-3\.5|gpt-4(?:$|o$|o-|[-.])|chatgpt-4o)/i;
const REASONING_OR_MODERN_OPENAI_MODEL_RE = /^(?:o[1-9](?:$|-|\.)|gpt-(?:[5-9]|\d{2,})(?:$|-|\.)|codex(?:$|-|\.))/i;
const MODERN_OPENAI_GPT_MODEL_RE = /^gpt-(?:[5-9]|\d{2,})(?:$|-|\.)/i;
const OPENAI_O_SERIES_MODEL_RE = /^o[1-9](?:$|-|\.)/i;
const GEMINI_THINKING_MODEL_RE = /^gemini-(?:2\.5|[3-9]\.)/i;
const GEMINI_PRO_MODEL_RE = /-pro(?:$|-)/i;
const CLAUDE_MODEL_RE = /^claude(?:$|-|\.)/i;
const TEMPERATURE_UNSUPPORTED_DETAIL_RE =
  /(?:deprecated|unsupported|not\s+supported|cannot\s+be\s+modified|only\s+the\s+default|must\s+be\s+1|not\s+allowed|invalid)/i;
const REASONING_PARAM_UNSUPPORTED_RE = /\b(?:reasoning_effort|thinkingConfig|thinking_budget|thinkingBudget)\b/i;
const JSON_MODE_UNSUPPORTED_RE = /\b(?:response_format|responseMimeType|json_object)\b/i;
const REDACT_SECRET_RE =
  /\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{8,}|xai-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|x-(?:api|goog-api)-key\s*[:=]\s*[A-Za-z0-9._-]{6,})\b/gi;
const MAX_PARAM_FALLBACK_CACHE = 64;

function getNormalizedBaseModel(validated) {
  return String((validated && validated.model) || '').trim().split('/').pop() || '';
}

function supportsOpenAiZeroTemperature(validated) {
  const baseModel = getNormalizedBaseModel(validated);
  if (validated && validated.preset === 'openai') {
    return LEGACY_OPENAI_TEMP_MODEL_RE.test(baseModel);
  }
  return !REASONING_OR_MODERN_OPENAI_MODEL_RE.test(baseModel) && !CLAUDE_MODEL_RE.test(baseModel);
}

function resolveOpenAiReasoningEffort(validated) {
  if (!validated || validated.preset !== 'openai') return null;
  const baseModel = getNormalizedBaseModel(validated);
  if (MODERN_OPENAI_GPT_MODEL_RE.test(baseModel)) return 'minimal';
  if (OPENAI_O_SERIES_MODEL_RE.test(baseModel)) return 'low';
  return null;
}

function resolveGeminiThinkingBudget(validated) {
  if (!validated || validated.protocol !== 'gemini') return null;
  const baseModel = getNormalizedBaseModel(validated);
  if (!GEMINI_THINKING_MODEL_RE.test(baseModel)) return null;
  return GEMINI_PRO_MODEL_RE.test(baseModel) ? 128 : 0;
}

function needsThinkingTokenHeadroom(validated) {
  if (!validated) return false;
  if (validated.protocol === 'anthropic' || validated.protocol === 'gemini') return true;
  return validated.protocol === 'openai' && !supportsOpenAiZeroTemperature(validated);
}

function isTemperatureUnsupportedError(status, detail) {
  if (Number(status) !== 400) return false;
  const text = String(detail || '');
  return /\btemperature\b/i.test(text) && TEMPERATURE_UNSUPPORTED_DETAIL_RE.test(text);
}

function requestBodyIncludesTemperature(bodyStr) {
  return typeof bodyStr === 'string' && /"temperature"\s*:/.test(bodyStr);
}

function detectUnsupportedRequestParam(status, detail, bodyStr) {
  if (Number(status) !== 400 || typeof bodyStr !== 'string') return null;
  if (isTemperatureUnsupportedError(status, detail) && requestBodyIncludesTemperature(bodyStr)) {
    return 'omitTemperature';
  }
  const text = String(detail || '');
  if (
    REASONING_PARAM_UNSUPPORTED_RE.test(text) &&
    (/"reasoning_effort"\s*:/.test(bodyStr) || /"thinkingConfig"\s*:/.test(bodyStr))
  ) {
    return 'omitReasoning';
  }
  if (
    JSON_MODE_UNSUPPORTED_RE.test(text) &&
    (/"response_format"\s*:/.test(bodyStr) || /"responseMimeType"\s*:/.test(bodyStr))
  ) {
    return 'omitJsonMode';
  }
  return null;
}

const CLOUD_API_PRESETS = Object.freeze({
  openai: Object.freeze({
    id: 'openai',
    label: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    allowedHosts: Object.freeze(['api.openai.com']),
    defaultModel: '',
    secretKey: 'cloud_api_key_openai',
    headerName: 'Authorization',
    headerPrefix: 'Bearer ',
    keyPlaceholder: 'sk-...',
  }),
  anthropic: Object.freeze({
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    allowedHosts: Object.freeze(['api.anthropic.com']),
    defaultModel: '',
    secretKey: 'cloud_api_key_anthropic',
    headerName: 'x-api-key',
    headerPrefix: '',
    keyPlaceholder: 'sk-ant-...',
  }),
  gemini: Object.freeze({
    id: 'gemini',
    label: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    allowedHosts: Object.freeze(['generativelanguage.googleapis.com']),
    defaultModel: '',
    secretKey: 'cloud_api_key_gemini',
    headerName: 'x-goog-api-key',
    headerPrefix: '',
    keyPlaceholder: 'AIza...',
  }),
  'openai-compat': Object.freeze({
    id: 'openai-compat',
    label: 'OpenAI 호환 (OpenRouter · DeepSeek · Groq 등)',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    allowedHosts: null,
    defaultModel: '',
    secretKey: 'cloud_api_key_openai_compat',
    headerName: 'Authorization',
    headerPrefix: 'Bearer ',
    keyPlaceholder: 'sk-...',
  }),
});

const FIRST_PARTY_SECRET_ALLOWED_HOSTS = Object.freeze({
  cloud_api_key_openai: CLOUD_API_PRESETS.openai.allowedHosts,
  cloud_api_key_anthropic: CLOUD_API_PRESETS.anthropic.allowedHosts,
  cloud_api_key_gemini: CLOUD_API_PRESETS.gemini.allowedHosts,
});

function getAllowedHostsForCloudSecretKey(secretKey) {
  const key = typeof secretKey === 'string' ? secretKey.trim() : '';
  if (!key || !Object.prototype.hasOwnProperty.call(FIRST_PARTY_SECRET_ALLOWED_HOSTS, key)) {
    return null;
  }
  return FIRST_PARTY_SECRET_ALLOWED_HOSTS[key];
}

const PRESET_ALIAS_MAP = Object.freeze({
  openai: 'openai',
  gpt: 'openai',
  anthropic: 'anthropic',
  claude: 'anthropic',
  gemini: 'gemini',
  google: 'gemini',
  'google-gemini': 'gemini',
  'openai-compat': 'openai-compat',
  compat: 'openai-compat',
  openrouter: 'openai-compat',
  deepseek: 'openai-compat',
  groq: 'openai-compat',
  custom: 'openai-compat',
});

const DEFAULT_CLOUD_API_CONFIG = Object.freeze({
  preset: 'openai',
  baseUrl: CLOUD_API_PRESETS.openai.baseUrl,
  model: CLOUD_API_PRESETS.openai.defaultModel,
  timeoutMs: 20000,
});

function normalizeCloudPresetId(rawPreset) {
  if (typeof rawPreset !== 'string') return 'openai';
  const key = rawPreset.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(PRESET_ALIAS_MAP, key)) {
    return PRESET_ALIAS_MAP[key];
  }
  return 'openai';
}

function getCloudPreset(rawPreset) {
  const id = normalizeCloudPresetId(rawPreset);
  return CLOUD_API_PRESETS[id] || CLOUD_API_PRESETS.openai;
}

function getCloudSecretKeyForPreset(rawPreset) {
  return getCloudPreset(rawPreset).secretKey;
}

function validateCloudApiConfig(rawCfg = {}, { requireModel = false } = {}) {
  const src = rawCfg && typeof rawCfg === 'object' && !Array.isArray(rawCfg) ? rawCfg : {};
  const presetId = normalizeCloudPresetId(src.preset);
  const preset = CLOUD_API_PRESETS[presetId];

  const rawUrl =
    typeof src.baseUrl === 'string' && src.baseUrl.trim() ? src.baseUrl.trim() : preset.baseUrl;
  if (SECRET_QUERY_RE.test(rawUrl)) {
    throw new Error('ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN');
  }
  const parsed = validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps: true });
  if (!isHttpsNonLoopbackEndpoint(parsed.href)) {
    throw new Error('ERR_CLOUD_API_HTTPS_REQUIRED');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (Array.isArray(preset.allowedHosts) && !preset.allowedHosts.includes(hostname)) {
    throw new Error('ERR_CLOUD_API_PRESET_HOST_MISMATCH');
  }

  const rawModel = typeof src.model === 'string' ? src.model.trim() : '';
  if (!rawModel) {
    if (requireModel) {
      throw new Error('ERR_CLOUD_API_MODEL_REQUIRED');
    }
  } else if (!SAFE_MODEL_RE.test(rawModel)) {
    throw new Error('ERR_CLOUD_API_INVALID_MODEL');
  }

  const timeoutRaw = Number(src.timeoutMs);
  const timeoutMs = Number.isFinite(timeoutRaw)
    ? Math.min(120000, Math.max(1000, Math.trunc(timeoutRaw)))
    : DEFAULT_CLOUD_API_CONFIG.timeoutMs;

  return {
    preset: preset.id,
    protocol: preset.protocol,
    label: preset.label,
    secretKey: preset.secretKey,
    headerName: preset.headerName,
    headerPrefix: preset.headerPrefix,
    baseUrl: `${parsed.origin}${stripTrailingSlashes(parsed.pathname)}`,
    hostname: parsed.hostname,
    model: rawModel,
    timeoutMs,
  };
}

function buildCloudApiUrl(validated) {
  const cleanBase = stripTrailingSlashes(validated.baseUrl);
  if (validated.protocol === 'anthropic') {
    if (/\/v1\/messages$/i.test(cleanBase)) return cleanBase;
    return `${cleanBase.replace(/\/v1$/i, '')}/v1/messages`;
  }
  if (validated.protocol === 'gemini') {
    if (/:generateContent$/i.test(cleanBase)) return cleanBase;
    const stripped = cleanBase.replace(/\/v1beta\/models\/[^/]+$/i, '').replace(/\/v1beta$/i, '');
    return `${stripped}/v1beta/models/${encodeURIComponent(validated.model)}:generateContent`;
  }
  if (/\/chat\/completions$/i.test(cleanBase)) return cleanBase;
  if (/\/v1$/i.test(cleanBase)) return `${cleanBase}/chat/completions`;
  return `${cleanBase}/v1/chat/completions`;
}

function buildCloudApiRequest(
  validated,
  userPrompt,
  {
    maxTokens = 1024,
    omitTemperature = false,
    omitReasoning = false,
    omitJsonMode = false,
    jsonMode = false,
    systemPrompt = LLM_SYSTEM_PROMPT,
  } = {}
) {
  if (!validated || !validated.model) {
    throw new Error('ERR_CLOUD_API_MODEL_REQUIRED');
  }
  const url = buildCloudApiUrl(validated);
  const headers = { 'Content-Type': 'application/json' };
  const secretHeaders = {
    [validated.headerName]: validated.headerPrefix
      ? { secretKey: validated.secretKey, prefix: validated.headerPrefix }
      : { secretKey: validated.secretKey },
  };
  const effectiveSystemPrompt = typeof systemPrompt === 'string' && systemPrompt ? systemPrompt : LLM_SYSTEM_PROMPT;

  let bodyObj;
  if (validated.protocol === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    // Anthropic frontier Claude models (Opus 4.7+, Sonnet 5+, Haiku 5+) reject `temperature` with HTTP 400,
    // and `temperature` is optional on all legacy Claude models as well.
    bodyObj = {
      model: validated.model,
      max_tokens: maxTokens,
      system: effectiveSystemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    };
  } else if (validated.protocol === 'gemini') {
    const generationConfig = {
      maxOutputTokens: maxTokens,
    };
    if (!omitTemperature) {
      generationConfig.temperature = 0;
    }
    if (!omitReasoning) {
      const thinkingBudget = resolveGeminiThinkingBudget(validated);
      if (thinkingBudget !== null) {
        generationConfig.thinkingConfig = { thinkingBudget };
      }
    }
    if (jsonMode && !omitJsonMode) {
      generationConfig.responseMimeType = 'application/json';
    }
    bodyObj = {
      systemInstruction: {
        parts: [{ text: effectiveSystemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: userPrompt }],
        },
      ],
      generationConfig,
    };
  } else {
    const allowZeroTemp = !omitTemperature && supportsOpenAiZeroTemperature(validated);
    bodyObj = {
      model: validated.model,
      messages: [
        { role: 'system', content: effectiveSystemPrompt },
        { role: 'user', content: userPrompt },
      ],
    };
    if (allowZeroTemp) {
      bodyObj.temperature = 0;
    }
    if (!omitReasoning) {
      const effort = resolveOpenAiReasoningEffort(validated);
      if (effort) {
        bodyObj.reasoning_effort = effort;
      }
    }
    if (jsonMode && !omitJsonMode && validated.preset === 'openai') {
      bodyObj.response_format = { type: 'json_object' };
    }
    if (validated.preset === 'openai') {
      bodyObj.max_completion_tokens = maxTokens;
    } else {
      bodyObj.max_tokens = maxTokens;
    }
  }

  return {
    url,
    method: 'POST',
    headers,
    secretHeaders,
    body: JSON.stringify(bodyObj),
  };
}

function extractCloudApiResponseText(protocol, data) {
  if (!data || typeof data !== 'object') return '';
  if (protocol === 'anthropic') {
    if (!Array.isArray(data.content)) return '';
    return data.content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n')
      .trim();
  }
  if (protocol === 'gemini') {
    const first = Array.isArray(data.candidates) ? data.candidates[0] : null;
    const parts = first && first.content && Array.isArray(first.content.parts) ? first.content.parts : [];
    return parts
      .filter((p) => p && p.thought !== true && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n')
      .trim();
  }
  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : '';
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n')
      .trim();
  }
  return '';
}

function redactSensitiveText(text, hostRedactFn = null) {
  const base = String(text == null ? '' : text).replace(REDACT_SECRET_RE, '[REDACTED]');
  if (!base || typeof hostRedactFn !== 'function') return base;
  try {
    const out = hostRedactFn(base);
    return typeof out === 'string' ? out : base;
  } catch (_err) {
    return base;
  }
}

async function extractCloudApiErrorDetail(res, hostRedactFn = null) {
  if (!res || typeof res.text !== 'function') return '';
  let rawText = '';
  try {
    rawText = String((await res.text()) || '').trim();
  } catch (_err) {
    return '';
  }
  if (!rawText) return '';
  let detail = '';
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === 'object') {
      if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
        detail = parsed.error.message;
      } else if (typeof parsed.error === 'string') {
        detail = parsed.error;
      } else if (typeof parsed.message === 'string') {
        detail = parsed.message;
      }
    }
  } catch (_jsonErr) {
    detail = rawText;
  }
  const cleaned = redactSensitiveText(
    String(detail || '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/\s{2,}/g, ' '),
    hostRedactFn
  ).trim();
  if (!cleaned) return '';
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}...` : cleaned;
}

function formatCloudApiError(errOrStatus, detail = '') {
  const suffix = typeof detail === 'string' && detail.trim() ? `: ${detail.trim()}` : '';
  if (typeof errOrStatus === 'number') {
    if (errOrStatus === 401 || errOrStatus === 403) {
      return `API 인증 실패 (HTTP ${errOrStatus}) — API 키와 권한을 확인해 주세요${suffix}`;
    }
    if (errOrStatus === 429) {
      return `API 호출 한도 초과 (HTTP 429) — 잠시 후 다시 시도해 주세요${suffix}`;
    }
    return `외부 API HTTP 오류 (${errOrStatus})${suffix}`;
  }
  const msg = String(errOrStatus && errOrStatus.message ? errOrStatus.message : errOrStatus || '');
  if (msg === 'ERR_CLOUD_API_MODEL_REQUIRED') {
    return '모델이 선택되지 않았습니다. API 키 입력 후 [불러오기]로 모델을 선택하거나 직접 입력해 주세요.';
  }
  if (msg.startsWith('ERR_SECRET_NOT_FOUND:')) {
    return 'API 키가 등록되지 않았습니다. 설정에서 API 키를 입력하고 저장해 주세요.';
  }
  if (msg === 'ERR_SECRETS_NOT_DECLARED' || msg === 'ERR_SECRETS_NET_BRIDGE_REQUIRED') {
    return 'Extenra v3.3.0 이상 호스트의 시크릿 저장소가 필요합니다.';
  }
  if (msg === 'ERR_CLOUD_API_PRESET_HOST_MISMATCH' || msg === 'ERR_SECRET_HOST_MISMATCH') {
    return '선택한 API 프리셋의 공식 HTTPS 도메인과 입력된 주소가 일치하지 않습니다. 기본 주소를 사용하거나 OpenAI 호환 프리셋을 선택해 주세요.';
  }
  if (msg === 'ERR_NET_HOST_NOT_ALLOWED') {
    return '호스트 네트워크 허용 목록에 없는 도메인입니다. Remote Web의 Allowed HTTPS Hosts에서 도메인을 승인하거나 기본 프리셋을 사용해 주세요.';
  }
  return msg || '외부 API 요청에 실패했습니다.';
}

function buildCloudModelsUrl(validated) {
  const cleanBase = stripTrailingSlashes(validated.baseUrl);
  if (validated.protocol === 'anthropic') {
    const stripped = cleanBase.replace(/\/v1\/messages$/i, '').replace(/\/v1$/i, '');
    return `${stripped}/v1/models?limit=100&lifecycle[]=active`;
  }
  if (validated.protocol === 'gemini') {
    const stripped = cleanBase
      .replace(/\/v1beta\/models\/[^/]+(?::[A-Za-z]+)?$/i, '')
      .replace(/\/v1beta\/models$/i, '')
      .replace(/\/v1beta$/i, '');
    return `${stripped}/v1beta/models?pageSize=100`;
  }
  const stripped = cleanBase.replace(/\/chat\/completions$/i, '');
  if (/\/models$/i.test(stripped)) return stripped;
  if (/\/v1$/i.test(stripped)) return `${stripped}/models`;
  return `${stripped}/v1/models`;
}

const OPENAI_NON_CHAT_OR_RETIRED_MODEL_RE =
  /(?:^gpt-live(?:$|-|\.)|^ft:|embedding|whisper|tts(?:$|-)|dall-e|moderation|realtime|transcribe|diarize|sora|audio|image|video|search(?:-preview|-api)?(?:$|-)|deep-research|computer-use|-healthcare(?:$|-)|-pro(?:$|-)|-codex(?:$|-)|^codex(?:$|-|\.)|-instruct(?:$|-)|^chat-latest$|^chatgpt-|^babbage|^davinci|^curie|^ada(?:$|-)|^gpt-3\.5(?:$|-|\.)|^gpt-4(?:$|-(?:0|1|3|turbo|vision|preview))|^o1(?:$|-))/i;
const OPENAI_DATED_SNAPSHOT_RE = /-(?:\d{4}-\d{2}-\d{2}|\d{4})$/;
const GEMINI_NON_TEXT_MODEL_RE =
  /(?:^|-)(?:imagen|veo|embedding|aqa|tts|image|audio|live|robotics|computer-use|deep-research|bisociative)(?:$|-)/i;
const GEMINI_DEPRECATED_DESC_RE = /(?:deprecated|discontinued|retired|shut\s*down|legacy\s+model)/i;
const GEMINI_NUMBERED_REV_RE = /-\d{3}$/;
const INACTIVE_STATUS_SET = new Set(['deprecated', 'retired', 'inactive', 'shutdown', 'discontinued', 'legacy']);
const MAX_RETURNED_CLOUD_MODELS = 200;

function isInactiveModelMetadata(item, nowMs = Date.now()) {
  if (!item || typeof item !== 'object') return true;
  if (item.deprecated === true || item.retired === true || item.is_deprecated === true) return true;
  if (item.active === false || item.enabled === false) return true;
  if (typeof item.lifecycle === 'string' && item.lifecycle.trim()) {
    if (item.lifecycle.trim().toLowerCase() !== 'active') return true;
  }
  if (typeof item.status === 'string' && item.status.trim()) {
    if (INACTIVE_STATUS_SET.has(item.status.trim().toLowerCase())) return true;
  }
  if (typeof item.deprecated_at === 'string' && item.deprecated_at.trim()) return true;
  if (typeof item.deprecatedAt === 'string' && item.deprecatedAt.trim()) return true;
  for (const field of ['retires_at', 'retired_at', 'shutdown_date', 'sunset_date']) {
    if (typeof item[field] === 'string' && item[field].trim()) {
      const ts = Date.parse(item[field]);
      if (Number.isFinite(ts) && ts <= nowMs) return true;
    }
  }
  return false;
}

function parseCloudApiModelsResponse(protocol, data, { preset = null, nowMs = Date.now() } = {}) {
  const seen = new Set();
  const rawItems = [];

  if (protocol === 'gemini') {
    const list = data && Array.isArray(data.models) ? data.models : [];
    for (const item of list) {
      if (isInactiveModelMetadata(item, nowMs)) continue;
      if (
        Array.isArray(item.supportedGenerationMethods) &&
        item.supportedGenerationMethods.length > 0 &&
        !item.supportedGenerationMethods.includes('generateContent')
      ) {
        continue;
      }
      if (typeof item.description === 'string' && GEMINI_DEPRECATED_DESC_RE.test(item.description)) {
        continue;
      }
      const id = String(item.name || '').replace(/^models\//i, '').trim();
      if (!id || !SAFE_MODEL_RE.test(id) || seen.has(id)) continue;
      if (GEMINI_NON_TEXT_MODEL_RE.test(id)) continue;
      seen.add(id);
      const displayName = typeof item.displayName === 'string' && item.displayName.trim() ? item.displayName.trim() : '';
      rawItems.push({
        id,
        label: displayName && displayName !== id ? `${id} (${displayName})` : id,
        created: 0,
      });
    }
  } else if (protocol === 'anthropic') {
    const list = data && Array.isArray(data.data) ? data.data : [];
    for (const item of list) {
      if (isInactiveModelMetadata(item, nowMs)) continue;
      const id = String(item.id || '').trim();
      if (!id || !SAFE_MODEL_RE.test(id) || seen.has(id)) continue;
      seen.add(id);
      const displayName = typeof item.display_name === 'string' && item.display_name.trim() ? item.display_name.trim() : '';
      rawItems.push({
        id,
        label: displayName && displayName !== id ? `${id} (${displayName})` : id,
        created: item.created_at ? Date.parse(item.created_at) || 0 : 0,
      });
    }
  } else {
    const list =
      data && Array.isArray(data.data) ? data.data : Array.isArray(data) ? data : [];
    for (const item of list) {
      if (isInactiveModelMetadata(item, nowMs)) continue;
      const id = String(item.id || '').trim();
      if (!id || !SAFE_MODEL_RE.test(id) || seen.has(id)) continue;
      seen.add(id);
      const displayName = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
      rawItems.push({
        id,
        label: displayName && displayName !== id ? `${id} (${displayName})` : id,
        created: Number(item.created) || 0,
      });
    }
  }

  let filtered = rawItems;
  if (preset === 'openai') {
    const chatOnly = rawItems.filter((m) => !OPENAI_NON_CHAT_OR_RETIRED_MODEL_RE.test(m.id));
    const undated = chatOnly.filter((m) => !OPENAI_DATED_SNAPSHOT_RE.test(m.id));
    filtered = undated.length > 0 ? undated : chatOnly;
  } else if (protocol === 'gemini') {
    const idSet = new Set(rawItems.map((m) => m.id));
    filtered = rawItems.filter(
      (m) => !(GEMINI_NUMBERED_REV_RE.test(m.id) && idSet.has(m.id.replace(GEMINI_NUMBERED_REV_RE, '')))
    );
  }

  filtered.sort((a, b) => {
    if (b.created !== a.created) return b.created - a.created;
    return a.id.localeCompare(b.id);
  });

  return filtered.slice(0, MAX_RETURNED_CLOUD_MODELS).map(({ id, label }) => ({ id, label }));
}

async function fetchCloudApiModels({ config, fetchFn, signal = undefined } = {}) {
  if (typeof fetchFn !== 'function') {
    return { ok: false, status: 0, models: [], reason: 'ERR_FETCH_UNAVAILABLE' };
  }
  let validated;
  try {
    validated = validateCloudApiConfig(config, { requireModel: false });
  } catch (err) {
    return { ok: false, status: 0, models: [], reason: formatCloudApiError(err) };
  }
  const url = buildCloudModelsUrl(validated);
  const headers = { Accept: 'application/json' };
  if (validated.protocol === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
  }
  const secretHeaders = {
    [validated.headerName]: validated.headerPrefix
      ? { secretKey: validated.secretKey, prefix: validated.headerPrefix }
      : { secretKey: validated.secretKey },
  };
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers,
      secretHeaders,
      timeoutMs: Math.min(validated.timeoutMs, 15000),
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
    if (!res || !res.ok) {
      const detail = await extractCloudApiErrorDetail(res);
      return {
        ok: false,
        status: res ? Number(res.status) || 0 : 0,
        models: [],
        reason: formatCloudApiError(res ? Number(res.status) || 0 : 'ERR_NO_RESPONSE', detail),
      };
    }
    const data = await res.json();
    const models = parseCloudApiModelsResponse(validated.protocol, data, { preset: validated.preset });
    if (models.length === 0) {
      return {
        ok: false,
        status: Number(res.status) || 200,
        models: [],
        reason: '사용 가능한 모델 목록이 비어 있습니다.',
      };
    }
    return { ok: true, status: Number(res.status) || 200, models, reason: null };
  } catch (err) {
    return { ok: false, status: 0, models: [], reason: formatCloudApiError(err) };
  }
}

async function executeCloudFetchWithFallback({
  validated,
  userPrompt,
  fetchFn,
  maxTokens,
  systemPrompt = LLM_SYSTEM_PROMPT,
  jsonMode = false,
  timeoutMs,
  signal,
  initialFlags,
  onUnsupportedFlag = null,
}) {
  let flags = {
    omitTemperature: Boolean(initialFlags && initialFlags.omitTemperature),
    omitReasoning: Boolean(initialFlags && initialFlags.omitReasoning),
    omitJsonMode: Boolean(initialFlags && initialFlags.omitJsonMode),
  };
  const dispatch = async () => {
    const req = buildCloudApiRequest(validated, userPrompt, {
      maxTokens,
      omitTemperature: flags.omitTemperature,
      omitReasoning: flags.omitReasoning,
      omitJsonMode: flags.omitJsonMode,
      jsonMode,
      systemPrompt,
    });
    const res = await fetchFn(req.url, {
      method: req.method,
      headers: req.headers,
      secretHeaders: req.secretHeaders,
      body: req.body,
      timeoutMs,
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
    return { req, res };
  };

  let { req, res } = await dispatch();
  for (let attempt = 0; attempt < 2 && (!res || !res.ok); attempt += 1) {
    const status = res ? Number(res.status) || 0 : 0;
    const detail = await extractCloudApiErrorDetail(res);
    const unsupportedFlag = detectUnsupportedRequestParam(status, detail, req.body);
    if (unsupportedFlag && !flags[unsupportedFlag]) {
      flags = { ...flags, [unsupportedFlag]: true };
      if (typeof onUnsupportedFlag === 'function') {
        onUnsupportedFlag(unsupportedFlag);
      }
      const retried = await dispatch();
      req = retried.req;
      res = retried.res;
      continue;
    }
    return { ok: false, status, detail, hasRes: Boolean(res), res: null };
  }
  if (!res || !res.ok) {
    const status = res ? Number(res.status) || 0 : 0;
    const detail = await extractCloudApiErrorDetail(res);
    return { ok: false, status, detail, hasRes: Boolean(res), res: null };
  }
  return { ok: true, status: Number(res.status) || 200, detail: '', hasRes: true, res };
}

async function probeCloudApiConnection({ config, fetchFn, signal = undefined } = {}) {
  if (typeof fetchFn !== 'function') {
    return { ok: false, status: 0, sample: '', reason: 'ERR_FETCH_UNAVAILABLE' };
  }
  let validated;
  try {
    validated = validateCloudApiConfig(config, { requireModel: true });
  } catch (err) {
    return { ok: false, status: 0, sample: '', reason: formatCloudApiError(err) };
  }
  const probeMaxTokens = needsThinkingTokenHeadroom(validated) ? 512 : 64;
  try {
    const outcome = await executeCloudFetchWithFallback({
      validated,
      userPrompt: 'Translate to Korean:\nReady.',
      fetchFn,
      maxTokens: probeMaxTokens,
      timeoutMs: Math.min(validated.timeoutMs, 15000),
      signal,
    });
    if (!outcome.ok) {
      return {
        ok: false,
        status: outcome.status,
        sample: '',
        reason: formatCloudApiError(outcome.hasRes ? outcome.status : 'ERR_NO_RESPONSE', outcome.detail),
      };
    }
    const data = await outcome.res.json();
    const text = sanitizeLlmOutput(extractCloudApiResponseText(validated.protocol, data));
    if (!text) {
      return { ok: false, status: outcome.status, sample: '', reason: '응답 본문에 번역 텍스트가 비어 있습니다.' };
    }
    return { ok: true, status: outcome.status, sample: text.slice(0, 60), reason: null };
  } catch (err) {
    return { ok: false, status: 0, sample: '', reason: formatCloudApiError(err) };
  }
}

function createCloudApiAdapter({
  cloudApiConfigPort,
  fetchFn = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
  maxConcurrency = 4,
  maxBatchItems = 8,
  maxBatchChars = 3000,
  batchWindowMs = 25,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (!cloudApiConfigPort || typeof cloudApiConfigPort.getCloudApiConfig !== 'function') {
    throw new TypeError('cloudApiConfigPort implementing getCloudApiConfig() is required');
  }
  if (typeof fetchFn !== 'function') {
    throw new TypeError('fetchFn is required for CloudApiAdapter');
  }
  const paramFallbackCache = new Map();

  function rememberUnsupportedParam(modelCacheKey, flagName) {
    const prev = paramFallbackCache.get(modelCacheKey) || {
      omitTemperature: false,
      omitReasoning: false,
      omitJsonMode: false,
    };
    const next = { ...prev, [flagName]: true };
    if (paramFallbackCache.has(modelCacheKey)) {
      paramFallbackCache.delete(modelCacheKey);
    } else if (paramFallbackCache.size >= MAX_PARAM_FALLBACK_CACHE) {
      const oldestKey = paramFallbackCache.keys().next().value;
      if (oldestKey !== undefined) paramFallbackCache.delete(oldestKey);
    }
    paramFallbackCache.set(modelCacheKey, next);
  }

  async function requestCloudResponseText(
    validated,
    userPrompt,
    { maxTokens, systemPrompt, jsonMode = false, signal }
  ) {
    if (signal && signal.aborted) return '';
    const modelCacheKey = `${validated.protocol}|${validated.baseUrl}|${validated.model}`;
    const linked = createLinkedAbort(signal, validated.timeoutMs, setTimer, clearTimer);
    try {
      const outcome = await executeCloudFetchWithFallback({
        validated,
        userPrompt,
        fetchFn,
        maxTokens,
        systemPrompt,
        jsonMode,
        timeoutMs: validated.timeoutMs,
        signal: linked.signal,
        initialFlags: paramFallbackCache.get(modelCacheKey),
        onUnsupportedFlag: (flagName) => rememberUnsupportedParam(modelCacheKey, flagName),
      });
      if (!outcome.ok) {
        throw new Error(formatCloudApiError(outcome.hasRes ? outcome.status : 'ERR_NO_RESPONSE', outcome.detail));
      }
      const data = await outcome.res.json();
      return extractCloudApiResponseText(validated.protocol, data);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      throw new Error(formatCloudApiError(err));
    } finally {
      linked.cleanup();
    }
  }

  return {
    id: 'cloud-api',
    get label() {
      try {
        const cfg = validateCloudApiConfig(cloudApiConfigPort.getCloudApiConfig());
        return cfg.model ? `외부 API (${cfg.label} · ${cfg.model})` : `외부 API (${cfg.label})`;
      } catch (_err) {
        return '외부 API (OpenAI · Claude · Gemini)';
      }
    },
    description: 'API 키 연결 외부 LLM 번역 · Extenra 암호화 시크릿 저장소 사용',
    supportsRemote: true,
    maxConcurrency,
    maxBatchItems,
    maxBatchChars,
    batchWindowMs,
    async translate(text, ctx = {}) {
      const signal = ctx && ctx.signal ? ctx.signal : undefined;
      if (signal && signal.aborted) return '';

      const validated = validateCloudApiConfig(cloudApiConfigPort.getCloudApiConfig(), { requireModel: true });

      const { normalizedInput, allPlaceholders } = normalizeLlmTranslationInput(text);
      const tokenHint = allPlaceholders.length > 0 ? ` (필수 포함 토큰: ${allPlaceholders.join(', ')})` : '';
      const translateMaxTokens = needsThinkingTokenHeadroom(validated) ? 2048 : 1024;

      const requestOnce = async (prefixPrompt) => {
        const rawOut = await requestCloudResponseText(validated, `${prefixPrompt}\n${normalizedInput}`, {
          maxTokens: translateMaxTokens,
          systemPrompt: LLM_SYSTEM_PROMPT,
          signal,
        });
        return sanitizeLlmOutput(rawOut);
      };

      const sourceCheckText = typeof ctx.cleanText === 'string' && ctx.cleanText ? ctx.cleanText : String(text || '');
      const savedTokens = Array.isArray(ctx.savedTokens) ? ctx.savedTokens : [];

      let candidate = await requestOnce(`Translate to Korean (한글만 사용, 모든 토큰 유지)${tokenHint}:`);
      if (signal && signal.aborted) return '';

      const missingToken = allPlaceholders.some((tok) => !candidate.includes(tok));
      const previewRestored = restoreIdentifiersInThoughtText(candidate, savedTokens);
      if (
        !candidate ||
        missingToken ||
        isSuspiciouslyAmplifiedTranslation(previewRestored, sourceCheckText) ||
        isInvalidCachedOrTranslatedText(previewRestored, sourceCheckText)
      ) {
        if (signal && signal.aborted) return '';
        const retry = await requestOnce(
          `Translate strictly to Korean (한글만 사용; 일본어·한자 절대 금지; ${allPlaceholders.join(', ')} 토큰 전부 포함):`
        );
        const retryRestored = restoreIdentifiersInThoughtText(retry, savedTokens);
        if (
          retry &&
          !isSuspiciouslyAmplifiedTranslation(retryRestored, sourceCheckText) &&
          !isInvalidCachedOrTranslatedText(retryRestored, sourceCheckText)
        ) {
          candidate = retry;
        }
      }

      const finalRestored = restoreIdentifiersInThoughtText(candidate, savedTokens);
      if (
        !candidate ||
        isSuspiciouslyAmplifiedTranslation(finalRestored, sourceCheckText) ||
        isInvalidCachedOrTranslatedText(finalRestored, sourceCheckText)
      ) {
        return '';
      }
      return candidate;
    },
    async translateBatch(texts, ctx = {}) {
      return executeLlmBatchTranslation(texts, ctx, {
        translateSingle: (singleText, singleCtx) => this.translate(singleText, singleCtx),
        sendBatch: async ({ userPrompt, totalChars, itemCount, signal }) => {
          const validated = validateCloudApiConfig(cloudApiConfigPort.getCloudApiConfig(), { requireModel: true });
          const batchMaxTokens = computeBatchMaxTokens({
            totalChars,
            itemCount,
            needsThinkingHeadroom: needsThinkingTokenHeadroom(validated),
          });
          return requestCloudResponseText(validated, userPrompt, {
            maxTokens: batchMaxTokens,
            systemPrompt: LLM_BATCH_SYSTEM_PROMPT,
            jsonMode: true,
            signal,
          });
        },
      });
    },
  };
}

module.exports = {
  CLOUD_API_PRESETS,
  DEFAULT_CLOUD_API_CONFIG,
  normalizeCloudPresetId,
  getCloudPreset,
  getCloudSecretKeyForPreset,
  getAllowedHostsForCloudSecretKey,
  validateCloudApiConfig,
  buildCloudApiUrl,
  buildCloudModelsUrl,
  buildCloudApiRequest,
  parseCloudApiModelsResponse,
  extractCloudApiResponseText,
  redactSensitiveText,
  extractCloudApiErrorDetail,
  isTemperatureUnsupportedError,
  formatCloudApiError,
  fetchCloudApiModels,
  probeCloudApiConnection,
  createCloudApiAdapter,
};
