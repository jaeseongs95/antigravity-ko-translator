'use strict';

const { BUILTIN_PROVIDER_ID } = require('../../core/enums');
const { validateTranslationEndpointUrl } = require('./endpoint-validator');

const DEFAULT_GTX_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';

/**
 * Creates a timeout-bounded `AbortSignal` optionally linked to an external `AbortSignal`
 * with deterministic listener cleanup for both native and duck-typed signals.
 *
 * @param {AbortSignal | { aborted?: boolean, addEventListener?: Function, removeEventListener?: Function } | null | undefined} externalSignal
 * @param {number} timeoutMs
 * @param {typeof setTimeout} [setTimer=setTimeout]
 * @param {typeof clearTimeout} [clearTimer=clearTimeout]
 * @returns {{ signal: AbortSignal, isTimedOut: () => boolean, cleanup: () => void }}
 */
function createLinkedAbort(externalSignal, timeoutMs, setTimer = setTimeout, clearTimer = clearTimeout) {
  const ctrl = new AbortController();
  const signal = ctrl.signal;
  let timedOut = false;
  if (externalSignal && externalSignal.aborted) {
    ctrl.abort();
    return {
      signal,
      isTimedOut: () => false,
      cleanup() {},
    };
  }
  const timer = setTimer(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  let listenerAttached = false;
  function handleExternalAbort() {
    ctrl.abort();
  }
  if (externalSignal && typeof externalSignal.addEventListener === 'function') {
    externalSignal.addEventListener('abort', handleExternalAbort, { once: true });
    listenerAttached = true;
  }
  return {
    signal,
    isTimedOut: () => timedOut,
    cleanup() {
      clearTimer(timer);
      if (listenerAttached && externalSignal && typeof externalSignal.removeEventListener === 'function') {
        externalSignal.removeEventListener('abort', handleExternalAbort);
      }
    },
  };
}

/**
 * Creates the built-in Google Translate HTTPS adapter.
 *
 * @param {{ fetchFn?: Function | null, endpointUrl?: string, timeoutMs?: number, maxConcurrency?: number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout }} [options]
 * @returns {import('../../core/provider-registry').TranslationProvider}
 */
function createGoogleTranslateAdapter({
  fetchFn = typeof fetch === 'function' ? (url, init) => fetch(url, init) : null,
  endpointUrl = DEFAULT_GTX_ENDPOINT,
  timeoutMs = 10000,
  maxConcurrency = 4,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  if (typeof fetchFn !== 'function') {
    throw new TypeError('fetchFn is required for GoogleTranslateAdapter');
  }
  const validatedEndpointUrl =
    endpointUrl === DEFAULT_GTX_ENDPOINT
      ? DEFAULT_GTX_ENDPOINT
      : validateTranslationEndpointUrl(endpointUrl, { allowRemoteHttps: true }).href;

  return {
    id: BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE,
    label: 'Google 번역 (웹 무료 API)',
    description: '빠른 응답 · 추가 리소스 소모 없음 · 네트워크 연결 필요',
    supportsRemote: true,
    maxConcurrency,
    async translate(text, ctx = {}) {
      const signal = ctx && ctx.signal ? ctx.signal : undefined;
      if (signal && signal.aborted) return '';
      const sourceLang = (ctx && ctx.sourceLang) || 'en';
      const targetLang = (ctx && ctx.targetLang) || 'ko';

      const linked = createLinkedAbort(signal, timeoutMs, setTimer, clearTimer);
      try {
        const sep = validatedEndpointUrl.includes('?') ? '&' : '?';
        const url = `${validatedEndpointUrl}${sep}client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(
          targetLang
        )}&dt=t&q=${encodeURIComponent(String(text || ''))}`;
        const res = await fetchFn(url, {
          method: 'GET',
          credentials: 'omit',
          redirect: 'error',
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
        if (!Array.isArray(data) || !Array.isArray(data[0])) {
          return '';
        }
        return data[0]
          .map((part) => (Array.isArray(part) && typeof part[0] === 'string' ? part[0] : ''))
          .join('')
          .trim();
      } finally {
        linked.cleanup();
      }
    },
  };
}

module.exports = {
  DEFAULT_GTX_ENDPOINT,
  createLinkedAbort,
  createGoogleTranslateAdapter,
};
