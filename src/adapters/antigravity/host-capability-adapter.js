'use strict';

/**
 * Antigravity Host Capability Adapter (AddonContextV3 Primary + V2 Compat — AddonManifest.v3).
 *
 * Isolates all `AddonContextV3` vs. legacy v2 `addonHost` differences behind a clean
 * capability facade so vendor-neutral `src/runtime/bootstrap.js` and `quick-settings-ui.js`
 * work identically across:
 * - Antigravity Desktop (Extenra v3.3.0+ `AddonContextV3` & v2 compat)
 * - Antigravity Remote Web (`AddonContextV3` via Userscript / extension / SDK test host)
 * - Standalone tests without a host capability handle
 */

const { DEFAULT_LLM_CONFIG, DEFAULT_CLOUD_API_CONFIG } = require('../translators/default-providers');
const {
  CLOUD_API_PRESETS,
  validateCloudApiConfig,
  getAllowedHostsForCloudSecretKey,
  normalizeCloudPresetId,
} = require('../translators/cloud-api');
const { validateCustomProviderSpec } = require('../translators/custom-provider');
const {
  stripTrailingSlashes,
  isHttpsNonLoopbackEndpoint,
  validateTranslationEndpointUrl,
} = require('../translators/endpoint-validator');

const V3_SETTINGS_STORAGE_KEY = 'ko_translator_settings_v1';
const ALLOWED_NET_HTTPS_HOSTS = new Set([
  'translate.googleapis.com',
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'openrouter.ai',
  'api.deepseek.com',
  'api.groq.com',
  'api.x.ai',
  'api.mistral.ai',
  'api.together.xyz',
]);
const ALLOWED_NET_LOOPBACK_PORTS = new Set([11434]);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_CLOUD_SECRET_KEYS = new Set(['apikey', 'api_key', 'secret', 'token', 'authorization', 'key']);
const SECRET_QUERY_RE = /[?&](?:key|api_key|apikey|token|access_token|secret|auth)=/i;
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const KNOWN_CLOUD_SECRET_KEYS = new Set(Object.values(CLOUD_API_PRESETS).map((preset) => preset.secretKey));

function isAddonContextV3(candidate) {
  return Boolean(
    candidate &&
      typeof candidate === 'object' &&
      candidate.apiVersion === 3 &&
      candidate.ui &&
      typeof candidate.ui === 'object' &&
      candidate.lifecycle &&
      typeof candidate.lifecycle === 'object'
  );
}

function extractV3Context(candidate) {
  if (isAddonContextV3(candidate)) return candidate;
  if (candidate && typeof candidate === 'object' && isAddonContextV3(candidate.v3)) {
    return candidate.v3;
  }
  return null;
}

function sanitizeDeepPlain(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeepPlain(item, depth + 1));
  }
  if (t === 'object') {
    const out = {};
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = sanitizeDeepPlain(value[k], depth + 1);
    }
    return out;
  }
  return undefined;
}

function buildDefaultSettings() {
  return {
    schemaVersion: 1,
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: 'google-translate',
    llmConfig: { ...DEFAULT_LLM_CONFIG },
    cloudApiConfig: { ...DEFAULT_CLOUD_API_CONFIG },
    customProviders: [],
  };
}

function sanitizeStoredSettings(raw, fallback = buildDefaultSettings()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = sanitizeDeepPlain(raw);
  if (!clean || typeof clean !== 'object') return null;

  const next = {
    ...fallback,
    llmConfig: { ...DEFAULT_LLM_CONFIG, ...(fallback.llmConfig || {}) },
    cloudApiConfig: { ...DEFAULT_CLOUD_API_CONFIG, ...(fallback.cloudApiConfig || {}) },
    customProviders: Array.isArray(fallback.customProviders) ? fallback.customProviders.slice() : [],
  };

  if (typeof clean.enabled === 'boolean') next.enabled = clean.enabled;
  if (typeof clean.translateThinking === 'boolean') next.translateThinking = clean.translateThinking;
  if (typeof clean.showThinking === 'boolean') next.showThinking = clean.showThinking;
  if (typeof clean.translateStaticUi === 'boolean') next.translateStaticUi = clean.translateStaticUi;
  if (typeof clean.provider === 'string' && clean.provider.trim()) {
    const p = clean.provider.trim().toLowerCase();
    if (!FORBIDDEN_KEYS.has(p) && /^[a-z0-9][a-z0-9._:-]{0,63}$/.test(p)) {
      next.provider = p;
    }
  }
  if (clean.llmConfig && typeof clean.llmConfig === 'object' && !Array.isArray(clean.llmConfig)) {
    const mergedLlm = { ...next.llmConfig, ...clean.llmConfig };
    const allowRemoteHttps = Boolean(mergedLlm.allowRemoteHttps);
    if (typeof mergedLlm.baseUrl === 'string' && mergedLlm.baseUrl.trim() && !SECRET_QUERY_RE.test(mergedLlm.baseUrl)) {
      try {
        const parsed = validateTranslationEndpointUrl(mergedLlm.baseUrl.trim(), { allowRemoteHttps });
        mergedLlm.baseUrl = stripTrailingSlashes(parsed.href);
      } catch (_err) {
        mergedLlm.baseUrl = DEFAULT_LLM_CONFIG.baseUrl;
        mergedLlm.allowRemoteHttps = false;
      }
    } else {
      mergedLlm.baseUrl = DEFAULT_LLM_CONFIG.baseUrl;
      mergedLlm.allowRemoteHttps = false;
    }
    if (mergedLlm.apiFormat !== 'openai' && mergedLlm.apiFormat !== 'ollama') {
      mergedLlm.apiFormat = 'ollama';
    }
    const rawTimeout = Number(mergedLlm.timeoutMs);
    mergedLlm.timeoutMs =
      Number.isFinite(rawTimeout) && rawTimeout >= 1000 && rawTimeout <= 120000
        ? Math.floor(rawTimeout)
        : DEFAULT_LLM_CONFIG.timeoutMs;
    mergedLlm.model =
      typeof mergedLlm.model === 'string' && mergedLlm.model.trim()
        ? mergedLlm.model.trim().slice(0, 128)
        : DEFAULT_LLM_CONFIG.model;
    mergedLlm.allowRemoteHttps = Boolean(mergedLlm.allowRemoteHttps);
    next.llmConfig = mergedLlm;
  }
  if (clean.cloudApiConfig && typeof clean.cloudApiConfig === 'object' && !Array.isArray(clean.cloudApiConfig)) {
    const strippedCloud = {};
    for (const k of Object.keys(clean.cloudApiConfig)) {
      if (FORBIDDEN_CLOUD_SECRET_KEYS.has(String(k).toLowerCase())) continue;
      strippedCloud[k] = clean.cloudApiConfig[k];
    }
    try {
      const presetChanged =
        strippedCloud.preset !== undefined &&
        normalizeCloudPresetId(strippedCloud.preset) !== normalizeCloudPresetId(next.cloudApiConfig.preset);
      const mergedCloud = {
        ...next.cloudApiConfig,
        ...strippedCloud,
        ...(presetChanged && strippedCloud.baseUrl === undefined ? { baseUrl: undefined } : {}),
      };
      const v = validateCloudApiConfig(mergedCloud);
      next.cloudApiConfig = {
        preset: v.preset,
        baseUrl: v.baseUrl,
        model: v.model,
        timeoutMs: v.timeoutMs,
      };
    } catch (_err) {
      next.cloudApiConfig = { ...DEFAULT_CLOUD_API_CONFIG };
    }
  }
  if (Array.isArray(clean.customProviders)) {
    next.customProviders = sanitizeStoredCustomProviders(clean.customProviders);
  }
  next.schemaVersion = 1;
  return next;
}

function sanitizeStoredCustomProviders(rawList) {
  const out = [];
  const seen = new Set();
  for (const item of rawList.slice(0, 16)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    try {
      const rawEndpoint = item.endpointUrl !== undefined ? item.endpointUrl : item.url;
      const spec = validateCustomProviderSpec({
        ...item,
        endpointUrl: rawEndpoint,
        allowRemoteHttps: Boolean(item.allowRemoteHttps),
      });
      if (seen.has(spec.id)) continue;
      seen.add(spec.id);
      out.push({
        id: spec.id,
        label: spec.label,
        endpointUrl: spec.endpointUrl,
        method: spec.method,
        headers: { ...spec.headers },
        bodyTemplate: spec.bodyTemplate,
        responsePath: spec.responsePath,
        allowRemoteHttps: spec.allowRemoteHttps,
        maxConcurrency: spec.maxConcurrency,
        timeoutMs: spec.timeoutMs,
      });
    } catch (_err) {
      // Fail-closed: drop invalid or reserved custom provider entries before persisting to v3Ctx.storage
    }
  }
  return out;
}

function makeAbortError() {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function isAllowedLoopbackPortUrl(parsed) {
  if (!parsed || parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') return false;
  const port = parsed.port ? Number(parsed.port) : 80;
  return ALLOWED_NET_LOOPBACK_PORTS.has(port);
}

function hasRequestedSecretHeaders(opts) {
  if (!opts || typeof opts !== 'object') return false;
  const sh = opts.secretHeaders;
  if (sh === undefined || sh === null) return false;
  if (typeof sh !== 'object' || Array.isArray(sh)) return true;
  return Object.keys(sh).length > 0;
}

function isValidSecretHeaderDescriptor(headerName, desc) {
  if (!HEADER_NAME_RE.test(headerName.trim())) return false;
  if (!desc || typeof desc !== 'object' || Array.isArray(desc)) return false;
  if (typeof desc.secretKey !== 'string') return false;
  const secretKey = desc.secretKey.trim();
  if (!secretKey || desc.secretKey !== secretKey || !KNOWN_CLOUD_SECRET_KEYS.has(secretKey)) {
    return false;
  }
  if (desc.prefix !== undefined && (typeof desc.prefix !== 'string' || /[\r\n\0]/.test(desc.prefix))) {
    return false;
  }
  return true;
}

function areSecretHeadersAllowedForUrl(parsed, rawUrl, secretHeaders) {
  if (!parsed || parsed.protocol !== 'https:') return false;
  if (!isHttpsNonLoopbackEndpoint(rawUrl)) return false;
  if (!secretHeaders || typeof secretHeaders !== 'object' || Array.isArray(secretHeaders)) return false;
  const host = parsed.hostname.toLowerCase();
  for (const [headerName, desc] of Object.entries(secretHeaders)) {
    if (!isValidSecretHeaderDescriptor(headerName, desc)) {
      return false;
    }
    const allowedHosts = getAllowedHostsForCloudSecretKey(desc.secretKey);
    if (allowedHosts && !allowedHosts.includes(host)) {
      return false;
    }
  }
  return true;
}

function shouldUseV3NetFetch(rawUrl, v3Ctx, init = null) {
  if (!v3Ctx || !v3Ctx.net || typeof v3Ctx.net.fetch !== 'function') return false;
  const caps = (v3Ctx.env && v3Ctx.env.capabilities) || {};
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_err) {
    return false;
  }
  const hasSecretHeaders = hasRequestedSecretHeaders(init);
  if (parsed.protocol === 'https:') {
    if (hasSecretHeaders) {
      return Boolean(caps.hasNetHttps && areSecretHeadersAllowedForUrl(parsed, rawUrl, init.secretHeaders));
    }
    return Boolean(caps.hasNetHttps && ALLOWED_NET_HTTPS_HOSTS.has(parsed.hostname.toLowerCase()));
  }
  if (parsed.protocol === 'http:') {
    if (hasSecretHeaders) return false;
    if (!caps.hasLocalLoopback) return false;
    return isAllowedLoopbackPortUrl(parsed);
  }
  return false;
}

function resolveHostManagedFetchRoute(targetUrl, v3Ctx, opts, hasSecretHeaders) {
  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
  } catch (_err) {
    throw new Error(hasSecretHeaders ? 'ERR_SECRET_HOST_MISMATCH' : 'ERR_NET_HOST_NOT_ALLOWED');
  }
  if (hasSecretHeaders) {
    if (!areSecretHeadersAllowedForUrl(parsedTarget, targetUrl, opts.secretHeaders)) {
      throw new Error('ERR_SECRET_HOST_MISMATCH');
    }
    if (!shouldUseV3NetFetch(targetUrl, v3Ctx, opts)) {
      throw new Error('ERR_SECRETS_NET_BRIDGE_REQUIRED');
    }
    return 'v3';
  }
  if (shouldUseV3NetFetch(targetUrl, v3Ctx, opts)) {
    return 'v3';
  }
  const env = v3Ctx && v3Ctx.env && typeof v3Ctx.env === 'object' ? v3Ctx.env : {};
  const caps = env.capabilities && typeof env.capabilities === 'object' ? env.capabilities : {};
  if (env.surface === 'remote-web' && !caps.hasLocalLoopback && isAllowedLoopbackPortUrl(parsedTarget)) {
    return 'fallback-loopback';
  }
  throw new Error(parsedTarget.protocol === 'http:' ? 'ERR_NET_LOOPBACK_NOT_ALLOWED' : 'ERR_NET_HOST_NOT_ALLOWED');
}

function buildV3NetInit(opts, hasSecretHeaders) {
  const netInit = {
    method: typeof opts.method === 'string' && opts.method.trim() ? opts.method.trim().toUpperCase() : 'GET',
  };
  if (opts.headers && typeof opts.headers === 'object') {
    netInit.headers = { ...opts.headers };
  }
  if (hasSecretHeaders) {
    netInit.secretHeaders = { ...opts.secretHeaders };
  }
  if (opts.body !== undefined && opts.body !== null) {
    netInit.body = String(opts.body);
  }
  if (Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0) {
    netInit.timeoutMs = Math.floor(Number(opts.timeoutMs));
  }
  return netInit;
}

function createHostAwareFetch({ hostCapability = null, fallbackFetch = null } = {}) {
  const v3Ctx = extractV3Context(hostCapability);

  return async function hostAwareFetch(url, init = {}) {
    const opts = init && typeof init === 'object' ? init : {};
    const hasSecretHeaders = hasRequestedSecretHeaders(opts);
    if (!v3Ctx || !v3Ctx.net || typeof v3Ctx.net.fetch !== 'function') {
      if (hasSecretHeaders) {
        throw new Error('ERR_SECRETS_NET_BRIDGE_REQUIRED');
      }
      if (typeof fallbackFetch === 'function') {
        return fallbackFetch(url, init);
      }
      throw new Error('ERR_NET_FETCH_FALLBACK_UNAVAILABLE');
    }

    const targetUrl = typeof url === 'string' ? url : String(url || '');
    const route = resolveHostManagedFetchRoute(targetUrl, v3Ctx, opts, hasSecretHeaders);
    if (route === 'fallback-loopback') {
      if (typeof fallbackFetch === 'function') {
        return fallbackFetch(url, init);
      }
      throw new Error('ERR_NET_LOOPBACK_NOT_ALLOWED');
    }

    const signal = opts.signal || null;
    if (signal && signal.aborted) {
      throw makeAbortError();
    }

    const netInit = buildV3NetInit(opts, hasSecretHeaders);

    let aborted = false;
    let onAbort = null;
    const hasAbortSignal = Boolean(signal && typeof signal.addEventListener === 'function');
    const abortPromise = hasAbortSignal
      ? new Promise((_resolve, reject) => {
          onAbort = () => {
            aborted = true;
            reject(makeAbortError());
          };
          signal.addEventListener('abort', onAbort, { once: true });
        })
      : null;

    try {
      const fetchPromise = Promise.resolve(v3Ctx.net.fetch(targetUrl, netInit));
      const res = hasAbortSignal ? await Promise.race([fetchPromise, abortPromise]) : await fetchPromise;
      if (aborted) throw makeAbortError();

      if (!res || (res.ok === false && !res.status && res.reason)) {
        throw new Error((res && res.reason) || 'ERR_NET_FETCH_FAILED');
      }

      const status = typeof res.status === 'number' ? res.status : res.ok ? 200 : 0;
      const statusText = typeof res.statusText === 'string' ? res.statusText : '';
      const bodyText = typeof res.bodyText === 'string' ? res.bodyText : '';
      return {
        ok: Boolean(res.ok && status >= 200 && status < 300),
        status,
        statusText,
        async text() {
          return bodyText;
        },
        async json() {
          return JSON.parse(bodyText);
        },
      };
    } finally {
      if (signal && onAbort && typeof signal.removeEventListener === 'function') {
        try {
          signal.removeEventListener('abort', onAbort);
        } catch (_err) {}
      }
    }
  };
}

function createV3StorageSettingsBridge(v3Ctx) {
  const listeners = new Set();
  let revision = 1;
  let saveSeq = 0;
  let currentData = buildDefaultSettings();
  let currentSnap = Object.freeze({
    status: 'ok',
    revision,
    data: Object.freeze({ ...currentData, llmConfig: Object.freeze({ ...currentData.llmConfig }) }),
    reason: null,
  });

  function makeFrozenSnap(data, rev) {
    return Object.freeze({
      status: 'ok',
      revision: rev,
      data: Object.freeze({
        ...data,
        llmConfig: Object.freeze({ ...(data.llmConfig || DEFAULT_LLM_CONFIG) }),
        cloudApiConfig: Object.freeze({ ...(data.cloudApiConfig || DEFAULT_CLOUD_API_CONFIG) }),
        customProviders: Object.freeze(Array.isArray(data.customProviders) ? data.customProviders.slice() : []),
      }),
      reason: null,
    });
  }

  function emitSnapshot(snap) {
    currentSnap = snap;
    for (const cb of Array.from(listeners)) {
      try {
        cb(snap);
      } catch (_err) {}
    }
  }

  const storage = v3Ctx && v3Ctx.storage && typeof v3Ctx.storage.get === 'function' ? v3Ctx.storage : null;
  let storageUnsub = null;
  if (storage) {
    const seqAtStart = saveSeq;
    Promise.resolve(storage.get(V3_SETTINGS_STORAGE_KEY))
      .then((stored) => {
        if (saveSeq !== seqAtStart || !stored) return;
        const sanitized = sanitizeStoredSettings(stored, currentData);
        if (!sanitized) return;
        currentData = sanitized;
        revision += 1;
        emitSnapshot(makeFrozenSnap(currentData, revision));
      })
      .catch(() => {});

    if (typeof storage.onDidChange === 'function') {
      try {
        storageUnsub = storage.onDidChange((ev) => {
          if (!ev || ev.key !== V3_SETTINGS_STORAGE_KEY || !ev.newValue) return;
          const sanitized = sanitizeStoredSettings(ev.newValue, currentData);
          if (!sanitized) return;
          currentData = sanitized;
          revision += 1;
          emitSnapshot(makeFrozenSnap(currentData, revision));
        });
      } catch (_err) {}
    }
  }

  return {
    getSettings() {
      return currentSnap;
    },
    onSettingsChange(cb) {
      if (typeof cb !== 'function') return () => {};
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    async saveSettings(nextData) {
      if (!nextData || typeof nextData !== 'object' || Array.isArray(nextData)) {
        return Object.freeze({ ok: false, reason: 'ERR_SETTINGS_MUST_BE_OBJECT', snapshot: null });
      }
      const merged = sanitizeStoredSettings({ ...currentData, ...nextData }, currentData);
      if (!merged) {
        return Object.freeze({ ok: false, reason: 'ERR_SETTINGS_INVALID_JSON', snapshot: null });
      }
      saveSeq += 1;
      if (storage && typeof storage.set === 'function') {
        try {
          await storage.set(V3_SETTINGS_STORAGE_KEY, merged);
        } catch (err) {
          return Object.freeze({
            ok: false,
            reason: (err && err.message) || 'ERR_SETTINGS_WRITE_FAILED',
            snapshot: null,
          });
        }
      }
      currentData = merged;
      revision += 1;
      const snap = makeFrozenSnap(currentData, revision);
      emitSnapshot(snap);
      return Object.freeze({ ok: true, reason: null, snapshot: snap });
    },
    dispose() {
      listeners.clear();
      if (typeof storageUnsub === 'function') {
        try {
          storageUnsub();
        } catch (_err) {}
        storageUnsub = null;
      }
    },
  };
}

function createSecretsFacade(v3Ctx) {
  const s = v3Ctx && v3Ctx.secrets && typeof v3Ctx.secrets === 'object' ? v3Ctx.secrets : null;
  if (!s || typeof s.set !== 'function' || typeof s.has !== 'function' || typeof s.delete !== 'function') {
    return Object.freeze({
      available: false,
      getPersistenceMode: () => 'none',
      set: async () => ({ ok: false, reason: 'ERR_SECRETS_UNAVAILABLE' }),
      has: async () => false,
      delete: async () => false,
      keys: async () => [],
    });
  }
  return Object.freeze({
    available: true,
    getPersistenceMode: () => {
      if (typeof s.getPersistenceMode === 'function') {
        try {
          return s.getPersistenceMode();
        } catch (_err) {}
      }
      return (v3Ctx.env && v3Ctx.env.capabilities && v3Ctx.env.capabilities.secretsPersistence) || 'os-encrypted';
    },
    set: (key, value) => Promise.resolve(s.set(key, value)),
    has: (key) => Promise.resolve(s.has(key)),
    delete: (key) => Promise.resolve(s.delete(key)),
    keys: () => (typeof s.keys === 'function' ? Promise.resolve(s.keys()) : Promise.resolve([])),
  });
}

function createHostCapabilityAdapter(rawHostCapability) {
  if (!rawHostCapability || typeof rawHostCapability !== 'object') {
    return null;
  }
  if (rawHostCapability.__isHostCapabilityAdapter === true) {
    return rawHostCapability;
  }

  const v3Ctx = extractV3Context(rawHostCapability);
  const pureV3 = isAddonContextV3(rawHostCapability);
  const secretsFacade = createSecretsFacade(v3Ctx);
  const surface =
    v3Ctx && v3Ctx.env && typeof v3Ctx.env.surface === 'string'
      ? v3Ctx.env.surface
      : rawHostCapability.hostProfileId === 'antigravity-remote-web'
        ? 'remote-web'
        : 'desktop';

  if (!pureV3) {
    // V2 handle (or v2CompatAdapter with optional `.v3` bridge, or unit test mock)
    return Object.freeze({
      ...rawHostCapability,
      __isHostCapabilityAdapter: true,
      v3: v3Ctx,
      surface,
      isV3: Boolean(v3Ctx),
      isPureV3: false,
      secrets: rawHostCapability.secrets || secretsFacade,
    });
  }

  // Pure AddonContextV3 (`schemaVersion: 3`)
  const nativeSettingsBridge =
    rawHostCapability.settingsBridge &&
    typeof rawHostCapability.settingsBridge.get === 'function' &&
    typeof rawHostCapability.settingsBridge.save === 'function'
      ? rawHostCapability.settingsBridge
      : null;

  const fallbackStorageBridge = nativeSettingsBridge ? null : createV3StorageSettingsBridge(rawHostCapability);
  if (fallbackStorageBridge && typeof rawHostCapability.lifecycle.onDispose === 'function') {
    try {
      rawHostCapability.lifecycle.onDispose(() => fallbackStorageBridge.dispose());
    } catch (_err) {}
  }

  const adapted = {
    __isHostCapabilityAdapter: true,
    apiVersion: 3,
    isV3: true,
    isPureV3: true,
    v3: rawHostCapability,
    surface,
    pluginId: (rawHostCapability.meta && rawHostCapability.meta.pluginId) || 'ko-thought-translator',
    displayName: (rawHostCapability.meta && rawHostCapability.meta.displayName) || 'ko-thought-translator',
    version: (rawHostCapability.meta && rawHostCapability.meta.version) || '3.2.11',
    trustLevel: (rawHostCapability.meta && rawHostCapability.meta.trustLevel) || 'trusted',
    hasSettingsBridge: true,
    secrets: secretsFacade,
    getSettings() {
      if (nativeSettingsBridge) return nativeSettingsBridge.get();
      return fallbackStorageBridge.getSettings();
    },
    onSettingsChange(cb) {
      if (nativeSettingsBridge && typeof nativeSettingsBridge.onChange === 'function') {
        return nativeSettingsBridge.onChange(cb);
      }
      return fallbackStorageBridge.onSettingsChange(cb);
    },
    saveSettings(nextData) {
      if (nativeSettingsBridge) return nativeSettingsBridge.save(nextData);
      return fallbackStorageBridge.saveSettings(nextData);
    },
    injectStyle(styleId, cssText, opts) {
      return rawHostCapability.ui.injectStyle(styleId, cssText, opts);
    },
    removeStyle(styleId) {
      return rawHostCapability.ui.removeStyle(styleId);
    },
    isElementInsideIgnored(nodeOrEvent, opts) {
      if (rawHostCapability.dom && typeof rawHostCapability.dom.isElementInsideIgnored === 'function') {
        return rawHostCapability.dom.isElementInsideIgnored(nodeOrEvent, opts);
      }
      return false;
    },
    onDispose(fn) {
      return rawHostCapability.lifecycle.onDispose(fn);
    },
  };

  return Object.freeze(adapted);
}

module.exports = {
  V3_SETTINGS_STORAGE_KEY,
  ALLOWED_NET_HTTPS_HOSTS,
  ALLOWED_NET_LOOPBACK_PORTS,
  isAddonContextV3,
  extractV3Context,
  shouldUseV3NetFetch,
  createHostAwareFetch,
  createHostCapabilityAdapter,
};
