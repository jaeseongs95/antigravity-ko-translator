'use strict';

const {
  BUILTIN_PROVIDER_ID,
  CLOUD_API_PROTOCOL,
  CLOUD_API_PRESET,
  CLOUD_FALLBACK_FLAG,
  LLM_MESSAGE_ROLE,
  createFrozenMembershipSet,
} = require('../../core/enums');

/**
 * External Cloud LLM Translation Adapter (OpenAI · Anthropic Claude · Google Gemini · OpenAI-Compatible)
 *
 * Security Invariants (Extenra v6.0.0+ `ctx.secrets` + `net.fetch secretHeaders` + Zero-Raw-Echo):
 * - Strictly HTTPS non-loopback endpoints ONLY (blocks HTTP, loopback, RFC1918, link-local, IMDS, userinfo, secret queries).
 * - NEVER accepts or stores plaintext API keys inside config objects or `localStorage`.
 * - Passes ONLY declarative `secretHeaders` descriptors (`{ HeaderName: { secretKey, prefix? } }`) to `fetchFn`,
 *   so the Extenra host main process (Desktop OS-encrypted vault / Remote Bridge) injects credentials
 *   strictly AFTER the target URL passes allowlist checks.
 */

const {
  isHttpsNonLoopbackEndpoint,
  stripTrailingSlashes,
  validateTranslationEndpointUrl,
} = require('./endpoint-validator');
const {
  hasForbiddenSecretUrlParam,
  redactSensitiveText,
  sanitizeErrorLocal,
} = require('../../core/secret-redactor');
const { createLinkedAbort } = require('./google-translate');
const {
  LLM_SYSTEM_PROMPT,
  LLM_BATCH_SYSTEM_PROMPT,
  sanitizeLlmOutput,
  computeBatchMaxTokens,
  executeLlmSingleTranslationWithRetry,
  executeLlmBatchTranslation,
} = require('./llm-batch-protocol');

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
const MAX_PARAM_FALLBACK_CACHE = 64;

function getNormalizedBaseModel(validated) {
  return String((validated && validated.model) || '').trim().split('/').pop() || '';
}

function supportsOpenAiZeroTemperature(validated) {
  const baseModel = getNormalizedBaseModel(validated);
  if (validated && validated.preset === CLOUD_API_PRESET.OPENAI) {
    return LEGACY_OPENAI_TEMP_MODEL_RE.test(baseModel);
  }
  return !REASONING_OR_MODERN_OPENAI_MODEL_RE.test(baseModel) && !CLAUDE_MODEL_RE.test(baseModel);
}

function resolveOpenAiReasoningEffort(validated) {
  if (!validated || validated.preset !== CLOUD_API_PRESET.OPENAI) return null;
  const baseModel = getNormalizedBaseModel(validated);
  if (MODERN_OPENAI_GPT_MODEL_RE.test(baseModel)) return 'minimal';
  if (OPENAI_O_SERIES_MODEL_RE.test(baseModel)) return 'low';
  return null;
}

function resolveGeminiThinkingBudget(validated) {
  if (!validated || validated.protocol !== CLOUD_API_PROTOCOL.GEMINI) return null;
  const baseModel = getNormalizedBaseModel(validated);
  if (!GEMINI_THINKING_MODEL_RE.test(baseModel)) return null;
  return GEMINI_PRO_MODEL_RE.test(baseModel) ? 128 : 0;
}

function needsThinkingTokenHeadroom(validated) {
  if (!validated) return false;
  if (validated.protocol === CLOUD_API_PROTOCOL.ANTHROPIC || validated.protocol === CLOUD_API_PROTOCOL.GEMINI) return true;
  return validated.protocol === CLOUD_API_PROTOCOL.OPENAI && !supportsOpenAiZeroTemperature(validated);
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
    return CLOUD_FALLBACK_FLAG.OMIT_TEMPERATURE;
  }
  const text = String(detail || '');
  if (
    REASONING_PARAM_UNSUPPORTED_RE.test(text) &&
    (/"reasoning_effort"\s*:/.test(bodyStr) || /"thinkingConfig"\s*:/.test(bodyStr))
  ) {
    return CLOUD_FALLBACK_FLAG.OMIT_REASONING;
  }
  if (
    JSON_MODE_UNSUPPORTED_RE.test(text) &&
    (/"response_format"\s*:/.test(bodyStr) || /"responseMimeType"\s*:/.test(bodyStr))
  ) {
    return CLOUD_FALLBACK_FLAG.OMIT_JSON_MODE;
  }
  return null;
}

const BEARER_HEADER_PREFIX = 'Bearer ';
const ANTHROPIC_API_VERSION = '2023-06-01';

const CLOUD_API_PRESETS = Object.freeze({
  [CLOUD_API_PRESET.OPENAI]: Object.freeze({
    id: CLOUD_API_PRESET.OPENAI,
    label: 'OpenAI',
    protocol: CLOUD_API_PROTOCOL.OPENAI,
    baseUrl: 'https://api.openai.com/v1',
    allowedHosts: Object.freeze(['api.openai.com']),
    defaultModel: '',
    secretKey: 'cloud_api_key_openai',
    headerName: 'Authorization',
    headerPrefix: BEARER_HEADER_PREFIX,
    keyPlaceholder: 'sk-...',
  }),
  [CLOUD_API_PRESET.ANTHROPIC]: Object.freeze({
    id: CLOUD_API_PRESET.ANTHROPIC,
    label: 'Anthropic (Claude)',
    protocol: CLOUD_API_PROTOCOL.ANTHROPIC,
    baseUrl: 'https://api.anthropic.com',
    allowedHosts: Object.freeze(['api.anthropic.com']),
    defaultModel: '',
    secretKey: 'cloud_api_key_anthropic',
    headerName: 'x-api-key',
    headerPrefix: '',
    keyPlaceholder: 'sk-ant-...',
  }),
  [CLOUD_API_PRESET.GEMINI]: Object.freeze({
    id: CLOUD_API_PRESET.GEMINI,
    label: 'Google Gemini',
    protocol: CLOUD_API_PROTOCOL.GEMINI,
    baseUrl: 'https://generativelanguage.googleapis.com',
    allowedHosts: Object.freeze(['generativelanguage.googleapis.com']),
    defaultModel: '',
    secretKey: 'cloud_api_key_gemini',
    headerName: 'x-goog-api-key',
    headerPrefix: '',
    keyPlaceholder: 'AIza...',
  }),
  [CLOUD_API_PRESET.OPENAI_COMPAT]: Object.freeze({
    id: CLOUD_API_PRESET.OPENAI_COMPAT,
    label: 'OpenAI 호환 (OpenRouter · DeepSeek · Groq 등)',
    protocol: CLOUD_API_PROTOCOL.OPENAI,
    baseUrl: 'https://openrouter.ai/api/v1',
    allowedHosts: null,
    defaultModel: '',
    secretKey: 'cloud_api_key_openai_compat',
    headerName: 'Authorization',
    headerPrefix: BEARER_HEADER_PREFIX,
    keyPlaceholder: 'sk-...',
  }),
});

const FIRST_PARTY_SECRET_ALLOWED_HOSTS = Object.freeze({
  cloud_api_key_openai: CLOUD_API_PRESETS.openai.allowedHosts,
  cloud_api_key_anthropic: CLOUD_API_PRESETS.anthropic.allowedHosts,
  cloud_api_key_gemini: CLOUD_API_PRESETS.gemini.allowedHosts,
});

const FIRST_PARTY_SECRET_ALLOWED_HOSTS_MAP = new Map(Object.entries(FIRST_PARTY_SECRET_ALLOWED_HOSTS));
const CLOUD_API_PRESET_MAP = new Map(Object.entries(CLOUD_API_PRESETS));

/**
 * Returns the frozen 1st-party allowed hostnames for a cloud API secret key, or `null` for custom/unknown keys.
 *
 * @param {string} secretKey
 * @returns {readonly string[] | null}
 */
function getAllowedHostsForCloudSecretKey(secretKey) {
  const key = typeof secretKey === 'string' ? secretKey.trim() : '';
  if (!key) {
    return null;
  }
  return FIRST_PARTY_SECRET_ALLOWED_HOSTS_MAP.get(key) || null;
}

const PRESET_ALIAS_MAP = Object.freeze({
  openai: CLOUD_API_PRESET.OPENAI,
  gpt: CLOUD_API_PRESET.OPENAI,
  anthropic: CLOUD_API_PRESET.ANTHROPIC,
  claude: CLOUD_API_PRESET.ANTHROPIC,
  gemini: CLOUD_API_PRESET.GEMINI,
  google: CLOUD_API_PRESET.GEMINI,
  'google-gemini': CLOUD_API_PRESET.GEMINI,
  [CLOUD_API_PRESET.OPENAI_COMPAT]: CLOUD_API_PRESET.OPENAI_COMPAT,
  compat: CLOUD_API_PRESET.OPENAI_COMPAT,
  openrouter: CLOUD_API_PRESET.OPENAI_COMPAT,
  deepseek: CLOUD_API_PRESET.OPENAI_COMPAT,
  groq: CLOUD_API_PRESET.OPENAI_COMPAT,
  custom: CLOUD_API_PRESET.OPENAI_COMPAT,
});

const PRESET_ALIAS_LOOKUP = new Map(Object.entries(PRESET_ALIAS_MAP));

const DEFAULT_CLOUD_API_CONFIG = Object.freeze({
  preset: CLOUD_API_PRESET.OPENAI,
  baseUrl: CLOUD_API_PRESETS.openai.baseUrl,
  model: CLOUD_API_PRESETS.openai.defaultModel,
  timeoutMs: 20000,
});

function resolveKnownCloudPresetId(rawPreset) {
  if (typeof rawPreset !== 'string') return null;
  const key = rawPreset.trim().toLowerCase();
  return PRESET_ALIAS_LOOKUP.get(key) || null;
}

function normalizeCloudPresetId(rawPreset) {
  return resolveKnownCloudPresetId(rawPreset) || CLOUD_API_PRESET.OPENAI;
}

function getCloudPreset(rawPreset) {
  const id = normalizeCloudPresetId(rawPreset);
  return CLOUD_API_PRESET_MAP.get(id) || CLOUD_API_PRESETS.openai;
}

function getCloudSecretKeyForPreset(rawPreset) {
  return getCloudPreset(rawPreset).secretKey;
}

function validateCloudApiConfig(rawCfg = {}, { requireModel = false } = {}) {
  const src = rawCfg && typeof rawCfg === 'object' && !Array.isArray(rawCfg) ? rawCfg : {};
  const presetId = normalizeCloudPresetId(src.preset);
  const preset = CLOUD_API_PRESET_MAP.get(presetId) || CLOUD_API_PRESETS.openai;

  const rawUrl =
    typeof src.baseUrl === 'string' && src.baseUrl.trim() ? src.baseUrl.trim() : preset.baseUrl;
  if (hasForbiddenSecretUrlParam(rawUrl)) {
    throw new Error('ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN');
  }
  const parsed = validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps: true });
  if (!isHttpsNonLoopbackEndpoint(parsed.href)) {
    throw new Error('ERR_CLOUD_API_HTTPS_REQUIRED');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (Array.isArray(preset.allowedHosts)) {
    if (!preset.allowedHosts.includes(hostname)) {
      throw new Error('ERR_CLOUD_API_PRESET_HOST_MISMATCH');
    }
    if (parsed.port !== '' && parsed.port !== '443') {
      throw new Error('ERR_NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN');
    }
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
    preset: '' + preset.id,
    protocol: '' + preset.protocol,
    label: '' + preset.label,
    secretKey: '' + preset.secretKey,
    headerName: '' + preset.headerName,
    headerPrefix: '' + preset.headerPrefix,
    baseUrl: `${parsed.origin}${stripTrailingSlashes(parsed.pathname)}`,
    hostname: '' + parsed.hostname,
    model: '' + rawModel,
    timeoutMs,
  };
}

function buildCloudApiUrl(validated) {
  const cleanBase = stripTrailingSlashes(validated.baseUrl);
  if (validated.protocol === CLOUD_API_PROTOCOL.ANTHROPIC) {
    if (/\/v1\/messages$/i.test(cleanBase)) return cleanBase;
    return `${cleanBase.replace(/\/v1$/i, '')}/v1/messages`;
  }
  if (validated.protocol === CLOUD_API_PROTOCOL.GEMINI) {
    if (/:generateContent$/i.test(cleanBase)) return cleanBase;
    const stripped = cleanBase.replace(/\/v1beta\/models\/[^/]+$/i, '').replace(/\/v1beta$/i, '');
    return `${stripped}/v1beta/models/${encodeURIComponent(validated.model)}:generateContent`;
  }
  if (/\/chat\/completions$/i.test(cleanBase)) return cleanBase;
  if (/\/v1$/i.test(cleanBase)) return `${cleanBase}/chat/completions`;
  return `${cleanBase}/v1/chat/completions`;
}

function buildCloudSecretHeadersRecord(headerName, secretSpec) {
  const secretHeaders = Object.create(null);
  if (headerName === 'x-api-key') {
    secretHeaders['x-api-key'] = secretSpec;
  } else if (headerName === 'x-goog-api-key') {
    secretHeaders['x-goog-api-key'] = secretSpec;
  } else {
    secretHeaders.Authorization = secretSpec;
  }
  return secretHeaders;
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
  const headers = Object.create(null);
  headers['Content-Type'] = 'application/json';
  const secretDesc = Object.create(null);
  secretDesc.secretKey = validated.secretKey;
  if (validated.headerPrefix) {
    secretDesc.prefix = validated.headerPrefix;
  }
  const secretHeaders = buildCloudSecretHeadersRecord(validated.headerName, secretDesc);
  const effectiveSystemPrompt = typeof systemPrompt === 'string' && systemPrompt ? systemPrompt : LLM_SYSTEM_PROMPT;

  let bodyObj;
  if (validated.protocol === CLOUD_API_PROTOCOL.ANTHROPIC) {
    headers['anthropic-version'] = ANTHROPIC_API_VERSION;
    // Anthropic frontier Claude models (Opus 4.7+, Sonnet 5+, Haiku 5+) reject `temperature` with HTTP 400,
    // and `temperature` is optional on all legacy Claude models as well.
    bodyObj = {
      model: validated.model,
      max_tokens: maxTokens,
      system: effectiveSystemPrompt,
      messages: [{ role: LLM_MESSAGE_ROLE.USER, content: userPrompt }],
    };
  } else if (validated.protocol === CLOUD_API_PROTOCOL.GEMINI) {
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
          role: LLM_MESSAGE_ROLE.USER,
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
        { role: LLM_MESSAGE_ROLE.SYSTEM, content: effectiveSystemPrompt },
        { role: LLM_MESSAGE_ROLE.USER, content: userPrompt },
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
    if (jsonMode && !omitJsonMode && validated.preset === CLOUD_API_PRESET.OPENAI) {
      bodyObj.response_format = { type: 'json_object' };
    }
    if (validated.preset === CLOUD_API_PRESET.OPENAI) {
      bodyObj.max_completion_tokens = maxTokens;
    } else {
      bodyObj.max_tokens = maxTokens;
    }
  }

  const req = Object.create(null);
  req.url = url;
  req.method = 'POST';
  req.headers = headers;
  req.secretHeaders = secretHeaders;
  req.body = JSON.stringify(bodyObj);
  return req;
}

function extractCloudApiResponseText(protocol, data) {
  if (!data || typeof data !== 'object') return '';
  if (protocol === CLOUD_API_PROTOCOL.ANTHROPIC) {
    if (!Array.isArray(data.content)) return '';
    return data.content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n')
      .trim();
  }
  if (protocol === CLOUD_API_PROTOCOL.GEMINI) {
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

const MAX_ERROR_BODY_PROBE_BYTES = 16384;

const CLOUD_API_PROVIDER_ERROR_CODE_MAP = Object.freeze({
  invalid_api_key: 'ERR_CLOUD_API_AUTH_FAILED',
  authentication_error: 'ERR_CLOUD_API_AUTH_FAILED',
  unauthenticated: 'ERR_CLOUD_API_AUTH_FAILED',
  permission_error: 'ERR_CLOUD_API_PERMISSION_DENIED',
  permission_denied: 'ERR_CLOUD_API_PERMISSION_DENIED',
  insufficient_permissions: 'ERR_CLOUD_API_PERMISSION_DENIED',
  insufficient_quota: 'ERR_CLOUD_API_QUOTA_EXCEEDED',
  rate_limit_exceeded: 'ERR_CLOUD_API_RATE_LIMITED',
  rate_limit_error: 'ERR_CLOUD_API_RATE_LIMITED',
  resource_exhausted: 'ERR_CLOUD_API_RATE_LIMITED',
  model_not_found: 'ERR_CLOUD_API_MODEL_NOT_FOUND',
  not_found_error: 'ERR_CLOUD_API_MODEL_NOT_FOUND',
  not_found: 'ERR_CLOUD_API_MODEL_NOT_FOUND',
  context_length_exceeded: 'ERR_CLOUD_API_CONTEXT_TOO_LONG',
  invalid_request_error: 'ERR_CLOUD_API_INVALID_REQUEST',
  invalid_argument: 'ERR_CLOUD_API_INVALID_REQUEST',
  bad_request: 'ERR_CLOUD_API_INVALID_REQUEST',
  overloaded_error: 'ERR_CLOUD_API_OVERLOADED',
  unavailable: 'ERR_CLOUD_API_OVERLOADED',
  service_unavailable: 'ERR_CLOUD_API_OVERLOADED',
  server_error: 'ERR_CLOUD_API_UPSTREAM_ERROR',
  api_error: 'ERR_CLOUD_API_UPSTREAM_ERROR',
  internal: 'ERR_CLOUD_API_UPSTREAM_ERROR',
  internal_error: 'ERR_CLOUD_API_UPSTREAM_ERROR',
  deadline_exceeded: 'ERR_CLOUD_API_TIMEOUT',
  timeout: 'ERR_CLOUD_API_TIMEOUT',
});

const CLOUD_API_PROVIDER_CODE_SET = createFrozenMembershipSet(Object.values(CLOUD_API_PROVIDER_ERROR_CODE_MAP));
const CLOUD_API_PROVIDER_ERROR_CODE_LOOKUP = new Map(Object.entries(CLOUD_API_PROVIDER_ERROR_CODE_MAP));

const CLOUD_API_KOREAN_ERROR_MESSAGES = Object.freeze({
  ERR_CLOUD_API_MODEL_REQUIRED:
    '모델이 선택되지 않았습니다. API 키 입력 후 [불러오기]로 모델을 선택하거나 직접 입력해 주세요.',
  ERR_CLOUD_API_INVALID_MODEL: '올바른 모델 ID 형식이 아닙니다.',
  ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN: '외부 API 주소에 비밀 쿼리 파라미터를 넣을 수 없습니다.',
  ERR_CLOUD_API_HTTPS_REQUIRED: '외부 API 주소는 공개 HTTPS 엔드포인트만 허용됩니다.',
  ERR_SECRET_NOT_FOUND: 'API 키가 등록되지 않았습니다. 설정에서 API 키를 입력하고 저장해 주세요.',
  ERR_SECRETS_NOT_DECLARED: 'Extenra v6.0.0 이상 호스트의 시크릿 저장소가 필요합니다.',
  ERR_SECRETS_NET_BRIDGE_REQUIRED: 'Extenra v6.0.0 이상 호스트의 시크릿 저장소가 필요합니다.',
  ERR_SECRETS_UNAVAILABLE: 'Extenra v6.0.0 이상 호스트의 시크릿 저장소가 필요합니다.',
  ERR_SECRETS_QUOTA_EXCEEDED: '시크릿 저장소 용량 한도를 초과했습니다. 사용하지 않는 API 키를 삭제해 주세요.',
  ERR_SECRETS_VALUE_TOO_LARGE: '입력한 API 키 길이가 시크릿 저장소 허용 한도를 초과했습니다.',
  ERR_CLOUD_API_PRESET_HOST_MISMATCH:
    '선택한 API 프리셋의 공식 HTTPS 도메인과 입력된 주소가 일치하지 않습니다. 기본 주소를 사용하거나 OpenAI 호환 프리셋을 선택해 주세요.',
  ERR_SECRET_HOST_MISMATCH:
    '선택한 API 프리셋의 공식 HTTPS 도메인과 입력된 주소가 일치하지 않습니다. 기본 주소를 사용하거나 OpenAI 호환 프리셋을 선택해 주세요.',
  ERR_NET_HOST_NOT_ALLOWED:
    '호스트 네트워크 허용 목록에 없는 도메인입니다. Remote Web의 Allowed HTTPS Hosts에서 도메인을 승인하거나 기본 프리셋을 사용해 주세요.',
  ERR_NET_PRIVATE_IP_BLOCKED: '사설·예약 IP 주소로의 연결이 차단되었습니다.',
  ERR_ENDPOINT_PRIVATE_IP_FORBIDDEN: '사설·예약 IP 주소로의 연결이 차단되었습니다.',
  ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN: '로컬·내부 호스트명은 외부 API 엔드포인트로 허용되지 않습니다.',
  ERR_ENDPOINT_NON_HTTPS_FORBIDDEN: '외부 API 주소는 공개 HTTPS 엔드포인트만 허용됩니다.',
  ERR_ENDPOINT_UNSUPPORTED_PROTOCOL: '지원하지 않는 프로토콜입니다. https:// 주소만 허용됩니다.',
  ERR_ENDPOINT_MALFORMED_URL: '올바른 외부 API 주소 형식이 아닙니다.',
  ERR_CLOUD_API_AUTH_FAILED: 'API 인증 실패 — API 키와 권한을 확인해 주세요.',
  ERR_CLOUD_API_PERMISSION_DENIED: 'API 접근 권한이 없습니다 — 프로젝트·키 권한을 확인해 주세요.',
  ERR_CLOUD_API_QUOTA_EXCEEDED: 'API 사용 한도 또는 결제 잔액이 부족합니다.',
  ERR_CLOUD_API_RATE_LIMITED: 'API 호출 한도 초과 — 잠시 후 다시 시도해 주세요.',
  ERR_CLOUD_API_MODEL_NOT_FOUND: '선택한 모델을 찾을 수 없습니다. 모델 목록을 다시 불러와 주세요.',
  ERR_CLOUD_API_CONTEXT_TOO_LONG: '요청 텍스트가 모델의 최대 컨텍스트 길이를 초과했습니다.',
  ERR_CLOUD_API_INVALID_REQUEST: '외부 API 요청 형식이 올바르지 않습니다.',
  ERR_CLOUD_API_OVERLOADED: '외부 API 서버가 일시적으로 혼잡합니다 — 잠시 후 다시 시도해 주세요.',
  ERR_CLOUD_API_UPSTREAM_ERROR: '외부 API 서버 일시 오류가 발생했습니다 — 잠시 후 다시 시도해 주세요.',
  ERR_CLOUD_API_TIMEOUT: '외부 API 요청 시간이 초과되었습니다.',
  ERR_NET_TIMEOUT: '외부 API 요청 시간이 초과되었습니다.',
  ERR_TIMEOUT: '외부 API 요청 시간이 초과되었습니다.',
  ERR_NET_ABORTED: '외부 API 요청이 취소되었습니다.',
  ERR_NET_CONNECTION_REFUSED: '외부 API 서버에 연결하지 못했습니다. 네트워크 상태와 주소를 확인해 주세요.',
  ERR_NET_DNS_RESOLUTION_FAILED: '외부 API 도메인을 찾을 수 없습니다. 주소와 네트워크를 확인해 주세요.',
  ERR_NET_CONNECTION_RESET: '외부 API 서버 연결이 초기화되었습니다. 잠시 후 다시 시도해 주세요.',
  ERR_NET_REQUEST_FAILED: '외부 API 네트워크 요청에 실패했습니다.',
  ERR_NO_RESPONSE: '외부 API 응답을 받지 못했습니다.',
  ERR_FETCH_UNAVAILABLE: 'fetch API를 사용할 수 없습니다.',
});

const CLOUD_API_KOREAN_ERROR_MESSAGE_MAP = new Map(Object.entries(CLOUD_API_KOREAN_ERROR_MESSAGES));

function normalizeCloudProviderErrorCode(rawCode) {
  if (typeof rawCode !== 'string') return '';
  const trimmed = rawCode.trim();
  if (!trimmed) return '';
  if (CLOUD_API_PROVIDER_CODE_SET.has(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  const mapped = CLOUD_API_PROVIDER_ERROR_CODE_LOOKUP.get(lower);
  return mapped || '';
}

function extractAllowlistedProviderCodeFromJson(parsed) {
  if (!parsed || typeof parsed !== 'object') return '';
  const candidates = [];
  if (parsed.error && typeof parsed.error === 'object') {
    candidates.push(parsed.error.code, parsed.error.type, parsed.error.status);
  }
  candidates.push(parsed.code, parsed.type, parsed.status);
  for (const cand of candidates) {
    const mapped = normalizeCloudProviderErrorCode(cand);
    if (mapped) return mapped;
  }
  return '';
}

async function readCloudErrorResponse(res) {
  if (!res || typeof res.text !== 'function') {
    return { rawBodyForParamProbe: '', providerCode: '' };
  }
  let rawText = '';
  try {
    rawText = String((await res.text()) || '').trim();
  } catch (_err) {
    // Error response body stream could not be read; fall back to HTTP status classification.
    return { rawBodyForParamProbe: '', providerCode: '' };
  }
  if (!rawText) return { rawBodyForParamProbe: '', providerCode: '' };
  const bounded = rawText.length > MAX_ERROR_BODY_PROBE_BYTES ? rawText.slice(0, MAX_ERROR_BODY_PROBE_BYTES) : rawText;
  let providerCode;
  try {
    providerCode = extractAllowlistedProviderCodeFromJson(JSON.parse(bounded));
  } catch (_err) {
    // Non-JSON error body is expected from proxies/CDNs; rely on HTTP status code instead.
    providerCode = '';
  }
  return { rawBodyForParamProbe: bounded, providerCode };
}

/**
 * Extracts ONLY a strict allowlisted provider error code from an HTTP error response (Zero-Raw-Echo).
 * Never echoes raw response bodies or free-text error messages.
 *
 * @param {{ text?: () => Promise<string> } | null} res
 * @returns {Promise<string>}
 */
async function extractCloudApiErrorDetail(res) {
  const { providerCode } = await readCloudErrorResponse(res);
  return providerCode;
}

const PROVIDER_HTTP_ERROR_TEMPLATES = new Map([
  ['ERR_CLOUD_API_QUOTA_EXCEEDED', (s) => `API 사용 한도/잔액 부족 (HTTP ${s}) — 결제 한도를 확인해 주세요`],
  ['ERR_CLOUD_API_MODEL_NOT_FOUND', (s) => `선택한 모델을 찾을 수 없습니다 (HTTP ${s}) — 모델 목록을 다시 불러와 주세요`],
  ['ERR_CLOUD_API_CONTEXT_TOO_LONG', (s) => `요청 텍스트 길이 초과 (HTTP ${s}) — 짧은 구간으로 다시 시도해 주세요`],
  ['ERR_CLOUD_API_OVERLOADED', (s) => `외부 API 서버 일시 혼잡 (HTTP ${s}) — 잠시 후 다시 시도해 주세요`],
]);

function formatHttpStatusCloudError(status, providerCode) {
  const tpl = PROVIDER_HTTP_ERROR_TEMPLATES.get(providerCode);
  if (typeof tpl === 'function') {
    return tpl(status);
  }
  if (status === 401 || status === 403 || providerCode === 'ERR_CLOUD_API_AUTH_FAILED' || providerCode === 'ERR_CLOUD_API_PERMISSION_DENIED') {
    return `API 인증 실패 (HTTP ${status}) — API 키와 권한을 확인해 주세요`;
  }
  if (status === 429 || providerCode === 'ERR_CLOUD_API_RATE_LIMITED') {
    return `API 호출 한도 초과 (HTTP ${status}) — 잠시 후 다시 시도해 주세요`;
  }
  if (status === 404) {
    return '외부 API 리소스 또는 모델을 찾을 수 없습니다 (HTTP 404)';
  }
  if (status === 408 || status === 504 || providerCode === 'ERR_CLOUD_API_TIMEOUT') {
    return `외부 API 요청 시간 초과 (HTTP ${status}) — 잠시 후 다시 시도해 주세요`;
  }
  if (status === 400 || status === 422 || providerCode === 'ERR_CLOUD_API_INVALID_REQUEST') {
    return `외부 API 요청 형식 오류 (HTTP ${status}) — 모델 및 설정을 확인해 주세요`;
  }
  if (status >= 500 && status <= 599) {
    return `외부 API 서버 일시 오류 (HTTP ${status}) — 잠시 후 다시 시도해 주세요`;
  }
  return `외부 API HTTP 오류 (${status})`;
}

/**
 * Formats an external Cloud API HTTP status or error into a fixed Allowlisted Korean message (Zero-Raw-Echo).
 *
 * @param {number | Error | Record<string, unknown> | string} errOrStatus
 * @param {string} [detail='']
 * @returns {string}
 */
function formatCloudApiError(errOrStatus, detail = '') {
  const providerCode = normalizeCloudProviderErrorCode(detail);
  if (typeof errOrStatus === 'number' && Number.isInteger(errOrStatus) && errOrStatus >= 100 && errOrStatus <= 599) {
    return formatHttpStatusCloudError(errOrStatus, providerCode);
  }
  if (errOrStatus === null || errOrStatus === undefined || errOrStatus === '') {
    return '외부 API 요청에 실패했습니다.';
  }
  const sanitized = sanitizeErrorLocal(errOrStatus, { fallbackCode: 'ERR_CLOUD_API_REQUEST_FAILED' });
  const mappedProvider = normalizeCloudProviderErrorCode(sanitized.code);
  const effectiveCode = mappedProvider || sanitized.code;
  const knownMessage = CLOUD_API_KOREAN_ERROR_MESSAGE_MAP.get(effectiveCode);
  if (knownMessage) {
    return knownMessage;
  }
  if (sanitized.httpStatus !== null) {
    return formatHttpStatusCloudError(sanitized.httpStatus, providerCode);
  }
  return `외부 API 요청에 실패했습니다 (${effectiveCode})`;
}

function buildCloudModelsUrl(validated) {
  const cleanBase = stripTrailingSlashes(validated.baseUrl);
  if (validated.protocol === CLOUD_API_PROTOCOL.ANTHROPIC) {
    const stripped = cleanBase.replace(/\/v1\/messages$/i, '').replace(/\/v1$/i, '');
    return `${stripped}/v1/models?limit=100&lifecycle[]=active`;
  }
  if (validated.protocol === CLOUD_API_PROTOCOL.GEMINI) {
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
const INACTIVE_STATUS_SET = createFrozenMembershipSet(['deprecated', 'retired', 'inactive', 'shutdown', 'discontinued', 'legacy']);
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
  for (const rawDate of [item.retires_at, item.retired_at, item.shutdown_date, item.sunset_date]) {
    if (typeof rawDate === 'string' && rawDate.trim()) {
      const ts = Date.parse(rawDate);
      if (Number.isFinite(ts) && ts <= nowMs) return true;
    }
  }
  return false;
}

function parseCloudApiModelsResponse(protocol, data, { preset = null, nowMs = Date.now() } = {}) {
  const seen = new Set();
  const rawItems = [];

  if (protocol === CLOUD_API_PROTOCOL.GEMINI) {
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
  } else if (protocol === CLOUD_API_PROTOCOL.ANTHROPIC) {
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
  if (preset === CLOUD_API_PRESET.OPENAI) {
    const chatOnly = rawItems.filter((m) => !OPENAI_NON_CHAT_OR_RETIRED_MODEL_RE.test(m.id));
    const undated = chatOnly.filter((m) => !OPENAI_DATED_SNAPSHOT_RE.test(m.id));
    filtered = undated.length > 0 ? undated : chatOnly;
  } else if (protocol === CLOUD_API_PROTOCOL.GEMINI) {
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

function buildCloudModelsExceptionResult(err) {
  const sanitized = sanitizeErrorLocal(err, { fallbackCode: 'ERR_CLOUD_API_REQUEST_FAILED' });
  return {
    ok: false,
    status: 0,
    code: sanitized.code,
    providerCode: '',
    models: [],
    reason: formatCloudApiError(err),
  };
}

async function buildCloudModelsHttpErrorResult(res) {
  const status = res ? Number(res.status) || 0 : 0;
  const providerCode = await extractCloudApiErrorDetail(res);
  const validStatus = status >= 100 && status <= 599 ? status : null;
  const code = providerCode || (validStatus ? `ERR_CLOUD_API_HTTP_${validStatus}` : 'ERR_NO_RESPONSE');
  return {
    ok: false,
    status,
    code,
    providerCode,
    models: [],
    reason: formatCloudApiError(validStatus || 'ERR_NO_RESPONSE', providerCode),
  };
}

function buildCloudModelsRequestHeaders(validated) {
  const headers = Object.create(null);
  headers.Accept = 'application/json';
  if (validated.protocol === CLOUD_API_PROTOCOL.ANTHROPIC) {
    headers['anthropic-version'] = ANTHROPIC_API_VERSION;
  }
  const secretSpec = Object.create(null);
  secretSpec.secretKey = validated.secretKey;
  if (validated.headerPrefix) {
    secretSpec.prefix = validated.headerPrefix;
  }
  const secretHeaders = buildCloudSecretHeadersRecord(validated.headerName, secretSpec);
  return { headers, secretHeaders };
}

async function fetchCloudApiModels({ config, fetchFn, signal = undefined } = {}) {
  if (typeof fetchFn !== 'function') {
    return { ok: false, status: 0, code: 'ERR_FETCH_UNAVAILABLE', providerCode: '', models: [], reason: 'ERR_FETCH_UNAVAILABLE' };
  }
  let validated;
  try {
    validated = validateCloudApiConfig(config, { requireModel: false });
  } catch (err) {
    return buildCloudModelsExceptionResult(err);
  }
  const url = buildCloudModelsUrl(validated);
  const { headers, secretHeaders } = buildCloudModelsRequestHeaders(validated);
  const effectiveTimeoutMs = Math.min(validated.timeoutMs, 15000);
  const linked = createLinkedAbort(signal, effectiveTimeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers,
      secretHeaders,
      timeoutMs: effectiveTimeoutMs,
      credentials: 'omit',
      redirect: 'error',
      signal: linked.signal,
    });
    if (!res || !res.ok) {
      return buildCloudModelsHttpErrorResult(res);
    }
    const data = await res.json();
    const models = parseCloudApiModelsResponse(validated.protocol, data, { preset: validated.preset });
    const okStatus = Number(res.status) || 200;
    if (models.length === 0) {
      return {
        ok: false,
        status: okStatus,
        code: 'ERR_CLOUD_API_EMPTY_MODELS',
        providerCode: '',
        models: [],
        reason: '사용 가능한 모델 목록이 비어 있습니다.',
      };
    }
    return { ok: true, status: okStatus, code: null, providerCode: '', models, reason: null };
  } catch (err) {
    if (linked.isTimedOut()) {
      const timeoutErr = new Error('The operation timed out.', { cause: err });
      timeoutErr.name = 'TimeoutError';
      timeoutErr.code = 'ERR_NET_TIMEOUT';
      return buildCloudModelsExceptionResult(timeoutErr);
    }
    return buildCloudModelsExceptionResult(err);
  } finally {
    linked.cleanup();
  }
}

async function dispatchCloudApiRequest({ validated, userPrompt, fetchFn, maxTokens, systemPrompt, jsonMode, timeoutMs, signal, flags }) {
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
}

function normalizeFallbackFlags(initialFlags) {
  return {
    omitTemperature: Boolean(initialFlags && initialFlags.omitTemperature),
    omitReasoning: Boolean(initialFlags && initialFlags.omitReasoning),
    omitJsonMode: Boolean(initialFlags && initialFlags.omitJsonMode),
  };
}

function buildCloudFetchFailureOutcome(res, providerCode) {
  const status = res ? Number(res.status) || 0 : 0;
  return { ok: false, status, detail: providerCode, hasRes: Boolean(res), res: null };
}

function hasFallbackFlag(flags, flagName) {
  switch (flagName) {
    case CLOUD_FALLBACK_FLAG.OMIT_TEMPERATURE:
      return flags.omitTemperature;
    case CLOUD_FALLBACK_FLAG.OMIT_REASONING:
      return flags.omitReasoning;
    case CLOUD_FALLBACK_FLAG.OMIT_JSON_MODE:
      return flags.omitJsonMode;
    default:
      return true;
  }
}

function withFallbackFlag(flags, flagName) {
  switch (flagName) {
    case CLOUD_FALLBACK_FLAG.OMIT_TEMPERATURE:
      return { ...flags, omitTemperature: true };
    case CLOUD_FALLBACK_FLAG.OMIT_REASONING:
      return { ...flags, omitReasoning: true };
    case CLOUD_FALLBACK_FLAG.OMIT_JSON_MODE:
      return { ...flags, omitJsonMode: true };
    default:
      return flags;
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
  let flags = normalizeFallbackFlags(initialFlags);
  const reqBase = { validated, userPrompt, fetchFn, maxTokens, systemPrompt, jsonMode, timeoutMs, signal };
  let { req, res } = await dispatchCloudApiRequest({ ...reqBase, flags });
  for (let attempt = 0; attempt < 2 && (!res || !res.ok); attempt += 1) {
    const status = res ? Number(res.status) || 0 : 0;
    const { rawBodyForParamProbe, providerCode } = await readCloudErrorResponse(res);
    const unsupportedFlag = detectUnsupportedRequestParam(status, rawBodyForParamProbe, req.body);
    if (!unsupportedFlag || hasFallbackFlag(flags, unsupportedFlag)) {
      return buildCloudFetchFailureOutcome(res, providerCode);
    }
    flags = withFallbackFlag(flags, unsupportedFlag);
    if (typeof onUnsupportedFlag === 'function') {
      onUnsupportedFlag(unsupportedFlag);
    }
    ({ req, res } = await dispatchCloudApiRequest({ ...reqBase, flags }));
  }
  if (!res || !res.ok) {
    return buildCloudFetchFailureOutcome(res, await extractCloudApiErrorDetail(res));
  }
  return { ok: true, status: Number(res.status) || 200, detail: '', hasRes: true, res };
}

async function probeCloudApiConnection({ config, fetchFn, signal = undefined } = {}) {
  if (typeof fetchFn !== 'function') {
    return { ok: false, status: 0, code: 'ERR_FETCH_UNAVAILABLE', providerCode: '', sample: '', reason: 'ERR_FETCH_UNAVAILABLE' };
  }
  let validated;
  try {
    validated = validateCloudApiConfig(config, { requireModel: true });
  } catch (err) {
    const sanitized = sanitizeErrorLocal(err, { fallbackCode: 'ERR_CLOUD_API_REQUEST_FAILED' });
    return {
      ok: false,
      status: 0,
      code: sanitized.code,
      providerCode: '',
      sample: '',
      reason: formatCloudApiError(err),
    };
  }
  const probeMaxTokens = needsThinkingTokenHeadroom(validated) ? 512 : 64;
  const effectiveTimeoutMs = Math.min(validated.timeoutMs, 15000);
  const linked = createLinkedAbort(signal, effectiveTimeoutMs);
  try {
    const outcome = await executeCloudFetchWithFallback({
      validated,
      userPrompt: 'Translate to Korean:\nReady.',
      fetchFn,
      maxTokens: probeMaxTokens,
      timeoutMs: effectiveTimeoutMs,
      signal: linked.signal,
    });
    if (!outcome.ok) {
      const validStatus = outcome.hasRes && outcome.status >= 100 && outcome.status <= 599 ? outcome.status : null;
      const code = outcome.detail || (validStatus ? `ERR_CLOUD_API_HTTP_${validStatus}` : 'ERR_NO_RESPONSE');
      return {
        ok: false,
        status: outcome.status,
        code,
        providerCode: outcome.detail || '',
        sample: '',
        reason: formatCloudApiError(validStatus || 'ERR_NO_RESPONSE', outcome.detail),
      };
    }
    const data = await outcome.res.json();
    const text = sanitizeLlmOutput(extractCloudApiResponseText(validated.protocol, data));
    if (!text) {
      return {
        ok: false,
        status: outcome.status,
        code: 'ERR_CLOUD_API_EMPTY_RESPONSE',
        providerCode: '',
        sample: '',
        reason: '응답 본문에 번역 텍스트가 비어 있습니다.',
      };
    }
    return { ok: true, status: outcome.status, code: null, providerCode: '', sample: text.slice(0, 60), reason: null };
  } catch (err) {
    const effectiveErr = linked.isTimedOut()
      ? Object.assign(new Error('The operation timed out.', { cause: err }), {
          name: 'TimeoutError',
          code: 'ERR_NET_TIMEOUT',
        })
      : err;
    const sanitized = sanitizeErrorLocal(effectiveErr, { fallbackCode: 'ERR_CLOUD_API_REQUEST_FAILED' });
    return {
      ok: false,
      status: 0,
      code: sanitized.code,
      providerCode: '',
      sample: '',
      reason: formatCloudApiError(effectiveErr),
    };
  } finally {
    linked.cleanup();
  }
}

/**
 * Creates the Extenra `ctx.secrets`-backed Cloud API translation adapter supporting OpenAI, Anthropic, Gemini, and OpenAI-compatible endpoints.
 *
 * @param {{ cloudApiConfigPort: { getCloudApiConfig: () => Record<string, unknown> }, fetchFn?: Function | null, maxConcurrency?: number, maxBatchItems?: number, maxBatchChars?: number, batchWindowMs?: number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} [options]
 * @returns {import('../../core/provider-registry').TranslationProvider}
 */
function createFormattedCloudOutcomeError(outcome) {
  const validStatus = outcome.hasRes && outcome.status >= 100 && outcome.status <= 599 ? outcome.status : null;
  const formattedErr = new Error(formatCloudApiError(validStatus || 'ERR_NO_RESPONSE', outcome.detail));
  formattedErr.code = outcome.detail || (validStatus ? `ERR_CLOUD_API_HTTP_${validStatus}` : 'ERR_NO_RESPONSE');
  formattedErr.__isFormattedCloudApiError = true;
  return formattedErr;
}

function createCloudApiAdapter({
  cloudApiConfigPort,
  fetchFn = typeof fetch === 'function' ? (url, init) => fetch(url, init) : null,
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
        throw createFormattedCloudOutcomeError(outcome);
      }
      const data = await outcome.res.json();
      return extractCloudApiResponseText(validated.protocol, data);
    } catch (err) {
      if (err && (err.name === 'AbortError' || err.name === 'TimeoutError' || err.__isFormattedCloudApiError === true)) {
        throw err;
      }
      if (linked.isTimedOut()) {
        const timeoutErr = new Error('The operation timed out.', { cause: err });
        timeoutErr.name = 'TimeoutError';
        timeoutErr.code = 'ERR_NET_TIMEOUT';
        throw timeoutErr;
      }
      if (linked.signal.aborted || (signal && signal.aborted)) {
        const abortErr = new Error('The operation was aborted.', { cause: err });
        abortErr.name = 'AbortError';
        abortErr.code = 'ERR_NET_ABORTED';
        throw abortErr;
      }
      const sanitized = sanitizeErrorLocal(err, { fallbackCode: 'ERR_CLOUD_API_REQUEST_FAILED' });
      const wrapped = new Error(formatCloudApiError(err), { cause: err });
      wrapped.code = sanitized.code;
      wrapped.__isFormattedCloudApiError = true;
      throw wrapped;
    } finally {
      linked.cleanup();
    }
  }

  return {
    id: BUILTIN_PROVIDER_ID.CLOUD_API,
    get label() {
      try {
        const cfg = validateCloudApiConfig(cloudApiConfigPort.getCloudApiConfig());
        return cfg.model ? `외부 API (${cfg.label} · ${cfg.model})` : `외부 API (${cfg.label})`;
      } catch (_err) {
        // Fallback static label when config port is temporarily unreadable or invalid.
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
      const translateMaxTokens = needsThinkingTokenHeadroom(validated) ? 2048 : 1024;

      return executeLlmSingleTranslationWithRetry({
        text,
        ctx,
        signal,
        requestOnce: async (userPrompt) => {
          const rawOut = await requestCloudResponseText(validated, userPrompt, {
            maxTokens: translateMaxTokens,
            systemPrompt: LLM_SYSTEM_PROMPT,
            signal,
          });
          return sanitizeLlmOutput(rawOut);
        },
        buildPrimaryPrompt: ({ normalizedInput, tokenHint }) =>
          `Translate to Korean (한글만 사용, 모든 토큰 유지)${tokenHint}:\n${normalizedInput}`,
        buildRetryPrompt: ({ normalizedInput, allPlaceholders }) => {
          const tokenClause = allPlaceholders.length > 0 ? `; ${allPlaceholders.join(', ')} 토큰 전부 포함` : '';
          return `Translate strictly to Korean (한글만 사용; 일본어·한자 절대 금지${tokenClause}):\n${normalizedInput}`;
        },
      });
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
  resolveKnownCloudPresetId,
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
  normalizeCloudProviderErrorCode,
  isTemperatureUnsupportedError,
  formatCloudApiError,
  fetchCloudApiModels,
  probeCloudApiConnection,
  createCloudApiAdapter,
};
