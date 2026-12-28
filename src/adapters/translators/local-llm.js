'use strict';

const { BUILTIN_PROVIDER_ID, LOCAL_LLM_FORMAT, LOCAL_LLM_FORMAT_ALIAS, LLM_MESSAGE_ROLE } = require('../../core/enums');

const {
  isCanonicalLoopbackHost,
  isHttpsNonLoopbackEndpoint,
  stripTrailingSlashes,
  validateTranslationEndpointUrl,
} = require('./endpoint-validator');
const { hasForbiddenSecretUrlParam } = require('../../core/secret-redactor');
const { createLinkedAbort } = require('./google-translate');

const MODEL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const {
  LLM_SYSTEM_PROMPT,
  LLM_BATCH_SYSTEM_PROMPT,
  sanitizeLlmOutput,
  executeLlmSingleTranslationWithRetry,
  executeLlmBatchTranslation,
} = require('./llm-batch-protocol');

/**
 * Builds the Ollama `/api/chat` or OpenAI-compatible `/v1/chat/completions` endpoint URL.
 *
 * @param {string} baseUrl
 * @param {'ollama' | 'openai'} apiFormat
 * @returns {string}
 */
function buildChatUrl(baseUrl, apiFormat) {
  const cleanBase = stripTrailingSlashes(baseUrl);
  if (apiFormat === LOCAL_LLM_FORMAT.OLLAMA) {
    const strippedV1 = cleanBase.replace(/\/v1$/i, '');
    return `${strippedV1}/api/chat`;
  }
  if (/\/v1$/i.test(cleanBase)) {
    return `${cleanBase}/chat/completions`;
  }
  return `${cleanBase}/v1/chat/completions`;
}

function buildOllamaUnloadUrl(baseUrl) {
  const cleanBase = stripTrailingSlashes(baseUrl).replace(/\/v1$/i, '');
  return `${cleanBase}/api/generate`;
}

/**
 * Creates the Local LLM (Ollama / OpenAI-compatible) single and batch translation adapter.
 *
 * @param {{ llmConfigPort: { getLlmConfig: () => Record<string, unknown>, subscribe?: (cb: () => void) => void }, fetchFn?: Function | null, maxConcurrency?: number, maxBatchItems?: number, maxBatchChars?: number, batchWindowMs?: number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} [options]
 * @returns {import('../../core/provider-registry').TranslationProvider}
 */
function createLocalLlmAdapter({
  llmConfigPort,
  fetchFn = typeof fetch === 'function' ? (url, init) => fetch(url, init) : null,
  maxConcurrency = 2,
  maxBatchItems = 6,
  maxBatchChars = 2400,
  batchWindowMs = 25,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (!llmConfigPort || typeof llmConfigPort.getLlmConfig !== 'function') {
    throw new TypeError('llmConfigPort implementing getLlmConfig() is required');
  }
  if (typeof fetchFn !== 'function') {
    throw new TypeError('fetchFn is required for LocalLlmAdapter');
  }

  let lastActiveLoopbackOllama = null;

  function readValidatedConfig() {
    const cfg = llmConfigPort.getLlmConfig() || {};
    if (hasForbiddenSecretUrlParam(String(cfg.baseUrl || ''))) {
      throw new RangeError('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
    }
    const parsed = validateTranslationEndpointUrl(cfg.baseUrl, {
      allowRemoteHttps: cfg.allowRemoteHttps === true,
    });
    if (cfg.model !== undefined && cfg.model !== null) {
      if (typeof cfg.model !== 'string' || MODEL_CONTROL_CHAR_RE.test(cfg.model) || cfg.model.trim().length > 128) {
        throw new RangeError('INVALID_LLM_MODEL');
      }
    }
    const timeoutRaw = Number(cfg.timeoutMs);
    const timeoutMs = Number.isFinite(timeoutRaw) ? Math.min(120000, Math.max(1000, Math.trunc(timeoutRaw))) : 15000;
    const apiFormat =
      cfg.apiFormat === LOCAL_LLM_FORMAT.OPENAI || cfg.apiFormat === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT
        ? LOCAL_LLM_FORMAT.OPENAI
        : LOCAL_LLM_FORMAT.OLLAMA;
    const model = typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim() : 'gemma3:4b';
    return {
      baseUrl: `${parsed.origin}${stripTrailingSlashes(parsed.pathname)}`,
      hostname: parsed.hostname,
      model,
      apiFormat,
      allowRemoteHttps: cfg.allowRemoteHttps === true,
      timeoutMs,
    };
  }

  function sendLoopbackOllamaUnloadHint(target) {
    if (!target || target.apiFormat !== LOCAL_LLM_FORMAT.OLLAMA || !isCanonicalLoopbackHost(target.hostname)) {
      return;
    }
    const unloadLinked = createLinkedAbort(null, 3000, setTimer, clearTimer);
    try {
      Promise.resolve(
        fetchFn(buildOllamaUnloadUrl(target.baseUrl), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'omit',
          redirect: 'error',
          signal: unloadLinked.signal,
          body: JSON.stringify({ model: target.model, keep_alive: 0 }),
        })
      )
        .catch(() => {
          // Best-effort loopback Ollama unload hint must never emit an unhandled rejection.
        })
        .finally(() => {
          unloadLinked.cleanup();
        });
    } catch (_err) {
      unloadLinked.cleanup();
      // Best-effort loopback Ollama unload hint must never break provider deactivation/switching.
    }
  }

  let unsubscribeConfig = null;
  if (typeof llmConfigPort.subscribe === 'function') {
    const off = llmConfigPort.subscribe(() => {
      try {
        const nextCfg = readValidatedConfig();
        if (
          lastActiveLoopbackOllama &&
          (!isCanonicalLoopbackHost(nextCfg.hostname) ||
            nextCfg.apiFormat !== LOCAL_LLM_FORMAT.OLLAMA ||
            nextCfg.baseUrl !== lastActiveLoopbackOllama.baseUrl ||
            nextCfg.model !== lastActiveLoopbackOllama.model)
        ) {
          sendLoopbackOllamaUnloadHint(lastActiveLoopbackOllama);
          lastActiveLoopbackOllama = null;
        }
      } catch (_err) {
        // Keep previous unload target when transient config state is temporarily invalid during editing.
      }
    });
    if (typeof off === 'function') {
      unsubscribeConfig = off;
    }
  }

  async function sendLocalChatRequest(cfg, systemPrompt, userPrompt, signal) {
    if (signal && signal.aborted) return '';
    const linked = createLinkedAbort(signal, cfg.timeoutMs, setTimer, clearTimer);
    try {
      const chatUrl = buildChatUrl(cfg.baseUrl, cfg.apiFormat);
      const payload =
        cfg.apiFormat === LOCAL_LLM_FORMAT.OLLAMA
          ? {
              model: cfg.model,
              stream: false,
              options: { temperature: 0 },
              messages: [
                { role: LLM_MESSAGE_ROLE.SYSTEM, content: systemPrompt },
                { role: LLM_MESSAGE_ROLE.USER, content: userPrompt },
              ],
            }
          : {
              model: cfg.model,
              temperature: 0,
              stream: false,
              messages: [
                { role: LLM_MESSAGE_ROLE.SYSTEM, content: systemPrompt },
                { role: LLM_MESSAGE_ROLE.USER, content: userPrompt },
              ],
            };
      const res = await fetchFn(chatUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        userApprovedHttps: cfg.allowRemoteHttps === true,
        body: JSON.stringify(payload),
        signal: linked.signal,
      });
      if (!res || !res.ok) {
        const httpErr = new Error(`HTTP ${res ? res.status : 'ERR'}`);
        if (res && Number.isInteger(Number(res.status))) {
          httpErr.httpStatus = Number(res.status);
        }
        throw httpErr;
      }
      const data = await res.json();
      return (
        (data && data.message && typeof data.message.content === 'string' && data.message.content) ||
        (data &&
          Array.isArray(data.choices) &&
          data.choices[0] &&
          data.choices[0].message &&
          typeof data.choices[0].message.content === 'string' &&
          data.choices[0].message.content) ||
        ''
      );
    } finally {
      linked.cleanup();
    }
  }

  return {
    id: BUILTIN_PROVIDER_ID.LOCAL_LLM,
    get label() {
      try {
        const cfg = llmConfigPort.getLlmConfig();
        return `로컬 LLM (${cfg.model || 'gemma3:4b'})`;
      } catch {
        // Safe UI fallback label if config port is momentarily unreadable.
        return '로컬 LLM (Ollama / OpenAI 호환)';
      }
    },
    description: '문맥·전문 용어 번역 우수 · 로컬 또는 지정 HTTPS 엔드포인트 사용',
    get supportsRemote() {
      try {
        const cfg = llmConfigPort.getLlmConfig();
        return Boolean(cfg && cfg.allowRemoteHttps === true && isHttpsNonLoopbackEndpoint(cfg.baseUrl));
      } catch {
        // Fail closed: report non-remote if config port cannot be read.
        return false;
      }
    },
    maxConcurrency,
    maxBatchItems,
    maxBatchChars,
    batchWindowMs,
    onDeactivate() {
      if (lastActiveLoopbackOllama) {
        sendLoopbackOllamaUnloadHint(lastActiveLoopbackOllama);
        lastActiveLoopbackOllama = null;
      }
    },
    dispose() {
      if (unsubscribeConfig) {
        const off = unsubscribeConfig;
        unsubscribeConfig = null;
        off();
      }
      if (lastActiveLoopbackOllama) {
        sendLoopbackOllamaUnloadHint(lastActiveLoopbackOllama);
        lastActiveLoopbackOllama = null;
      }
    },
    async translate(text, ctx = {}) {
      const signal = ctx && ctx.signal ? ctx.signal : undefined;
      if (signal && signal.aborted) return '';

      const cfg = readValidatedConfig();
      if (cfg.apiFormat === LOCAL_LLM_FORMAT.OLLAMA && isCanonicalLoopbackHost(cfg.hostname)) {
        lastActiveLoopbackOllama = cfg;
      }

      return executeLlmSingleTranslationWithRetry({
        text,
        ctx,
        signal,
        requestOnce: async (userPrompt) => {
          const rawContent = await sendLocalChatRequest(cfg, LLM_SYSTEM_PROMPT, userPrompt, signal);
          return sanitizeLlmOutput(rawContent);
        },
        buildPrimaryPrompt: ({ normalizedInput, tokenHint }) => `Translate to Korean${tokenHint}:\n${normalizedInput}`,
        buildRetryPrompt: ({ normalizedInput, tokenHint }) =>
          `Translate every clause into pure Korean (한글) ONLY (no Japanese/Hanja) and MUST include all tokens${tokenHint}:\n${normalizedInput}`,
      });
    },
    async translateBatch(texts, ctx = {}) {
      return executeLlmBatchTranslation(texts, ctx, {
        translateSingle: (singleText, singleCtx) => this.translate(singleText, singleCtx),
        sendBatch: async ({ userPrompt, signal }) => {
          const cfg = readValidatedConfig();
          if (cfg.apiFormat === LOCAL_LLM_FORMAT.OLLAMA && isCanonicalLoopbackHost(cfg.hostname)) {
            lastActiveLoopbackOllama = cfg;
          }
          return sendLocalChatRequest(cfg, LLM_BATCH_SYSTEM_PROMPT, userPrompt, signal);
        },
      });
    },
  };
}

module.exports = {
  LLM_SYSTEM_PROMPT,
  sanitizeLlmOutput,
  buildChatUrl,
  createLocalLlmAdapter,
};
