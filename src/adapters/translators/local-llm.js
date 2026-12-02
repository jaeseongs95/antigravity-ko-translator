'use strict';

const {
  isInvalidCachedOrTranslatedText,
  restoreIdentifiersInThoughtText,
} = require('../../core/text-tokenizer');
const {
  isCanonicalLoopbackHost,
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
  executeLlmBatchTranslation,
} = require('./llm-batch-protocol');

function buildChatUrl(baseUrl, apiFormat) {
  const cleanBase = stripTrailingSlashes(baseUrl);
  if (apiFormat === 'ollama') {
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

function createLocalLlmAdapter({
  llmConfigPort,
  fetchFn = typeof fetch === 'function' ? fetch.bind(globalThis) : null,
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
    const cfg = llmConfigPort.getLlmConfig();
    const parsed = validateTranslationEndpointUrl(cfg.baseUrl, {
      allowRemoteHttps: Boolean(cfg.allowRemoteHttps),
    });
    const timeoutRaw = Number(cfg.timeoutMs);
    const timeoutMs = Number.isFinite(timeoutRaw) ? Math.min(120000, Math.max(1000, Math.trunc(timeoutRaw))) : 15000;
    const apiFormat = cfg.apiFormat === 'openai' || cfg.apiFormat === 'openai-compat' ? 'openai' : 'ollama';
    const model = typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim() : 'gemma3:4b';
    return {
      baseUrl: `${parsed.origin}${stripTrailingSlashes(parsed.pathname)}`,
      hostname: parsed.hostname,
      model,
      apiFormat,
      allowRemoteHttps: Boolean(cfg.allowRemoteHttps),
      timeoutMs,
    };
  }

  function sendLoopbackOllamaUnloadHint(target) {
    if (!target || target.apiFormat !== 'ollama' || !isCanonicalLoopbackHost(target.hostname)) {
      return;
    }
    try {
      Promise.resolve(
        fetchFn(buildOllamaUnloadUrl(target.baseUrl), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'omit',
          redirect: 'error',
          body: JSON.stringify({ model: target.model, keep_alive: 0 }),
        })
      ).catch(() => {});
    } catch (_err) {}
  }

  if (typeof llmConfigPort.subscribe === 'function') {
    llmConfigPort.subscribe(() => {
      try {
        const nextCfg = readValidatedConfig();
        if (
          lastActiveLoopbackOllama &&
          (!isCanonicalLoopbackHost(nextCfg.hostname) ||
            nextCfg.apiFormat !== 'ollama' ||
            nextCfg.baseUrl !== lastActiveLoopbackOllama.baseUrl ||
            nextCfg.model !== lastActiveLoopbackOllama.model)
        ) {
          sendLoopbackOllamaUnloadHint(lastActiveLoopbackOllama);
          lastActiveLoopbackOllama = null;
        }
      } catch (_err) {}
    });
  }

  async function sendLocalChatRequest(cfg, systemPrompt, userPrompt, signal) {
    if (signal && signal.aborted) return '';
    const linked = createLinkedAbort(signal, cfg.timeoutMs, setTimer, clearTimer);
    try {
      const chatUrl = buildChatUrl(cfg.baseUrl, cfg.apiFormat);
      const payload =
        cfg.apiFormat === 'ollama'
          ? {
              model: cfg.model,
              stream: false,
              options: { temperature: 0 },
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
            }
          : {
              model: cfg.model,
              temperature: 0,
              stream: false,
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
            };
      const res = await fetchFn(chatUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        redirect: 'error',
        body: JSON.stringify(payload),
        signal: linked.signal,
      });
      if (!res || !res.ok) {
        throw new Error(`HTTP ${res ? res.status : 'ERR'}`);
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
    id: 'local-llm',
    get label() {
      try {
        const cfg = llmConfigPort.getLlmConfig();
        return `로컬 LLM (${cfg.model || 'gemma3:4b'})`;
      } catch (_err) {
        return '로컬 LLM (Ollama / OpenAI 호환)';
      }
    },
    description: '문맥·전문 용어 번역 우수 · 로컬 또는 지정 HTTPS 엔드포인트 사용',
    get supportsRemote() {
      try {
        const cfg = llmConfigPort.getLlmConfig();
        return Boolean(cfg.allowRemoteHttps && isHttpsNonLoopbackEndpoint(cfg.baseUrl));
      } catch (_err) {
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
    async translate(text, ctx = {}) {
      const signal = ctx && ctx.signal ? ctx.signal : undefined;
      if (signal && signal.aborted) return '';

      const cfg = readValidatedConfig();
      if (cfg.apiFormat === 'ollama' && isCanonicalLoopbackHost(cfg.hostname)) {
        lastActiveLoopbackOllama = cfg;
      }

      const { normalizedInput, allPlaceholders } = normalizeLlmTranslationInput(text);
      const tokenHint = allPlaceholders.length > 0 ? ` (필수 포함 토큰: ${allPlaceholders.join(', ')})` : '';

      const requestOnce = async (prefixPrompt) => {
        const rawContent = await sendLocalChatRequest(cfg, LLM_SYSTEM_PROMPT, prefixPrompt + normalizedInput, signal);
        return sanitizeLlmOutput(rawContent);
      };

      const sourceCheckText = typeof ctx.cleanText === 'string' && ctx.cleanText ? ctx.cleanText : String(text || '');
      const savedTokens = Array.isArray(ctx.savedTokens) ? ctx.savedTokens : [];

      let candidate = await requestOnce(`Translate to Korean${tokenHint}:\n`);
      if (signal && signal.aborted) return '';

      const previewRestored = restoreIdentifiersInThoughtText(candidate, savedTokens);
      if (
        !candidate ||
        isSuspiciouslyAmplifiedTranslation(previewRestored, sourceCheckText) ||
        isInvalidCachedOrTranslatedText(previewRestored, sourceCheckText)
      ) {
        candidate = await requestOnce(
          `Translate every clause into pure Korean (한글) ONLY (no Japanese/Hanja) and MUST include all tokens${tokenHint}:\n`
        );
      }
      const finalRestored = restoreIdentifiersInThoughtText(candidate, savedTokens);
      if (!candidate || isSuspiciouslyAmplifiedTranslation(finalRestored, sourceCheckText)) {
        return '';
      }
      return candidate;
    },
    async translateBatch(texts, ctx = {}) {
      return executeLlmBatchTranslation(texts, ctx, {
        translateSingle: (singleText, singleCtx) => this.translate(singleText, singleCtx),
        sendBatch: async ({ userPrompt, signal }) => {
          const cfg = readValidatedConfig();
          if (cfg.apiFormat === 'ollama' && isCanonicalLoopbackHost(cfg.hostname)) {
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
