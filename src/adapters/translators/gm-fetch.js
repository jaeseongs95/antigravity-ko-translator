'use strict';

/**
 * Userscript CSP/CORS-resilient HTTPS fetch adapter (v2.4.0).
 *
 * On Antigravity Remote Web (`https://antigravity.google.com`), strict page CSP
 * `connect-src` or CORS can block direct `fetch()` calls to `translate.googleapis.com`
 * or remote HTTPS translation endpoints. When running inside a Userscript manager
 * (Tampermonkey, Violentmonkey, Safari Userscripts) with `@grant GM_xmlhttpRequest`,
 * this adapter transparently routes `https:` requests through `GM_xmlhttpRequest`
 * (`GM.xmlHttpRequest`), honoring `AbortSignal` and `anonymous: true`, while leaving
 * Desktop Electron, MV3 extensions, and local loopback HTTP (`http://127.0.0.1:...`)
 * on standard `fetch`.
 */

const { DANGEROUS_PROTO_KEYS, hasOwn } = require('../../core/enums');
const { hasDangerousProtoKey } = require('../../core/secret-redactor');
const { safeParseUrl } = require('./endpoint-validator');

const GM_HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const GM_HEADER_CTRL_RE = /[\r\n\0]/;

function validateGmHeaderPair(rawName, rawValue) {
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name || DANGEROUS_PROTO_KEYS.has(name) || !GM_HEADER_NAME_RE.test(name)) {
    const err = new RangeError('ERR_NET_FORBIDDEN_HEADER');
    err.code = 'ERR_NET_FORBIDDEN_HEADER';
    throw err;
  }
  const value = rawValue === undefined || rawValue === null ? '' : String(rawValue);
  if (GM_HEADER_CTRL_RE.test(value)) {
    const err = new RangeError('ERR_NET_FORBIDDEN_HEADER');
    err.code = 'ERR_NET_FORBIDDEN_HEADER';
    throw err;
  }
  return [name, value];
}

function normalizeGmRequestHeaders(rawHeaders) {
  if (rawHeaders === undefined || rawHeaders === null) return undefined;
  if (typeof rawHeaders !== 'object') {
    const err = new TypeError('ERR_NET_FORBIDDEN_HEADER');
    err.code = 'ERR_NET_FORBIDDEN_HEADER';
    throw err;
  }
  const entries = [];
  if (typeof Headers === 'function' && rawHeaders instanceof Headers) {
    rawHeaders.forEach((value, name) => {
      entries.push(validateGmHeaderPair(name, value));
    });
    return entries.length > 0 ? { __proto__: null, ...Object.fromEntries(entries) } : {};
  }
  if (Array.isArray(rawHeaders)) {
    for (let i = 0; i < rawHeaders.length; i += 1) {
      const tuple = rawHeaders[i];
      if (!Array.isArray(tuple) || tuple.length !== 2) {
        const err = new TypeError('ERR_NET_FORBIDDEN_HEADER');
        err.code = 'ERR_NET_FORBIDDEN_HEADER';
        throw err;
      }
      entries.push(validateGmHeaderPair(tuple[0], tuple[1]));
    }
    return entries.length > 0 ? { __proto__: null, ...Object.fromEntries(entries) } : {};
  }
  if (hasDangerousProtoKey(rawHeaders)) {
    const err = new RangeError('ERR_NET_FORBIDDEN_HEADER');
    err.code = 'ERR_NET_FORBIDDEN_HEADER';
    throw err;
  }
  for (const [key, val] of Object.entries(rawHeaders)) {
    entries.push(validateGmHeaderPair(key, val));
  }
  return entries.length > 0 ? { __proto__: null, ...Object.fromEntries(entries) } : {};
}

/**
 * Detects an active Userscript `GM_xmlhttpRequest` or `GM.xmlHttpRequest` transport function if available.
 *
 * @param {Record<string, unknown> | null} [globalScope]
 * @returns {Function | null}
 */
function detectGmXhr(globalScope) {
  try {
    if (typeof GM_xmlhttpRequest === 'function') return GM_xmlhttpRequest;
  } catch {
    // Fail safe: blocked/throwing GM_xmlhttpRequest getter must not prevent fallback checks.
  }
  try {
    if (typeof GM === 'object' && GM && typeof GM.xmlHttpRequest === 'function') {
      return (req) => GM.xmlHttpRequest(req);
    }
  } catch {
    // Fail safe: blocked/throwing GM getter must not crash detection.
  }
  let scope = null;
  try {
    scope = globalScope || (typeof globalThis !== 'undefined' ? globalThis : null);
  } catch {
    return null;
  }
  if (!scope || typeof scope !== 'object') return null;
  try {
    if (typeof scope.GM_xmlhttpRequest === 'function') {
      return (req) => scope.GM_xmlhttpRequest(req);
    }
  } catch {
    // Fail safe: hostile globalScope.GM_xmlhttpRequest getter must fall through cleanly.
  }
  try {
    if (scope.GM && typeof scope.GM.xmlHttpRequest === 'function') {
      return (req) => scope.GM.xmlHttpRequest(req);
    }
  } catch {
    // Fail safe: hostile globalScope.GM getter must fall back to null/standard fetch.
  }
  return null;
}

function isHttpsUrl(rawUrl) {
  return typeof rawUrl === 'string' && /^https:\/\//i.test(rawUrl.trim());
}

function isRedirectedFinalUrl(requestUrl, finalUrl) {
  if (typeof finalUrl !== 'string' || !finalUrl.trim()) return false;
  const reqParsed = safeParseUrl(requestUrl);
  const finalParsed = safeParseUrl(finalUrl.trim());
  if (!reqParsed || !finalParsed) {
    return true;
  }
  return (
    reqParsed.protocol !== finalParsed.protocol ||
    reqParsed.host !== finalParsed.host ||
    reqParsed.pathname !== finalParsed.pathname ||
    reqParsed.search !== finalParsed.search
  );
}

function makeAbortError() {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

/**
 * Creates a CSP/CORS-resilient HTTPS fetch wrapper using `GM_xmlhttpRequest` in Userscript runtimes
 * while delegating non-HTTPS requests to `fallbackFetch`.
 *
 * @param {{ fallbackFetch?: Function | null, gmXhr?: Function | null, globalScope?: Record<string, unknown> | null }} [options]
 * @returns {Function | null}
 */
function createUserscriptFetch({
  fallbackFetch = typeof fetch === 'function' ? (url, init) => fetch(url, init) : null,
  gmXhr = null,
  globalScope = null,
} = {}) {
  const xhrFn = typeof gmXhr === 'function' ? gmXhr : detectGmXhr(globalScope);
  if (typeof xhrFn !== 'function') {
    return fallbackFetch;
  }

  return function userscriptFetch(url, init = {}) {
    const rawTargetUrl = typeof url === 'string' ? url : String(url || '');
    const targetUrl = rawTargetUrl.trim();
    if (!isHttpsUrl(targetUrl)) {
      if (typeof fallbackFetch === 'function') {
        return fallbackFetch(rawTargetUrl, init && typeof init === 'object' ? { ...init } : init);
      }
      return Promise.reject(new Error('ERR_NON_HTTPS_WITHOUT_FALLBACK_FETCH'));
    }

    const opts = init && typeof init === 'object' ? { __proto__: null, ...init } : Object.create(null);
    const signal = opts.signal || null;
    if (signal && signal.aborted) {
      return Promise.reject(makeAbortError());
    }

    const method = typeof opts.method === 'string' && opts.method.trim() ? opts.method.trim().toUpperCase() : 'GET';
    let headers;
    try {
      headers = normalizeGmRequestHeaders(opts.headers);
    } catch (headerErr) {
      return Promise.reject(headerErr);
    }
    const data = opts.body !== undefined && opts.body !== null ? String(opts.body) : undefined;
    const redirectMode =
      typeof opts.redirect === 'string' && opts.redirect.trim() ? opts.redirect.trim().toLowerCase() : 'follow';
    const anonymous = opts.credentials !== 'include';

    return new Promise((resolve, reject) => {
      let settled = false;
      let reqHandle = null;

      const abortHandleBestEffort = (handle) => {
        try {
          if (handle && typeof handle.abort === 'function') {
            handle.abort();
          }
        } catch (_err) {
          // Best-effort abort during cancellation; promise still rejects with AbortError.
        }
      };

      const onAbort = () => {
        if (settled) return;
        settled = true;
        abortHandleBestEffort(reqHandle);
        reject(makeAbortError());
      };

      const cleanup = () => {
        if (signal && typeof signal.removeEventListener === 'function') {
          try {
            signal.removeEventListener('abort', onAbort);
          } catch (_err) {
            // Best-effort listener detach during settlement teardown.
          }
        }
      };

      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        reqHandle = xhrFn({
          method,
          url: targetUrl,
          headers,
          data,
          redirect: redirectMode,
          anonymous,
          onload(res) {
            if (settled) return;
            settled = true;
            cleanup();
            const status = res && typeof res.status === 'number' ? res.status : 0;
            if (
              redirectMode === 'error' &&
              ((status >= 300 && status < 400) || isRedirectedFinalUrl(targetUrl, res && res.finalUrl))
            ) {
              reject(new Error('ERR_REDIRECT_DISALLOWED'));
              return;
            }
            const statusText = res && typeof res.statusText === 'string' ? res.statusText : '';
            const responseText = res && typeof res.responseText === 'string' ? res.responseText : '';
            resolve({
              ok: status >= 200 && status < 300,
              status,
              statusText,
              async text() {
                return responseText;
              },
              async json() {
                return JSON.parse(responseText);
              },
            });
          },
          onerror() {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error('GM_XHR_NETWORK_ERROR'));
          },
          ontimeout() {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error('GM_XHR_TIMEOUT'));
          },
          onabort() {
            if (settled) return;
            settled = true;
            cleanup();
            reject(makeAbortError());
          },
        });
        if (settled) {
          abortHandleBestEffort(reqHandle);
        }
      } catch (err) {
        if (!settled) {
          settled = true;
          cleanup();
          const isAbort = Boolean(err && typeof err === 'object' && err.name === 'AbortError');
          reject(isAbort ? makeAbortError() : new Error('GM_XHR_NETWORK_ERROR', { cause: err }));
        }
      }
    });
  };
}

module.exports = {
  detectGmXhr,
  createUserscriptFetch,
};
