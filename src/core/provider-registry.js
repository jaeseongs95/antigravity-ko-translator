'use strict';

const { DANGEROUS_PROTO_KEYS, PROVIDER_REGISTRY_EVENT } = require('./enums');

const _reflectApply = Reflect.apply;
const _regexpTest = RegExp.prototype.test;
const _PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const FORBIDDEN_KEYS = DANGEROUS_PROTO_KEYS;

/**
 * Normalizes and validates a translation provider identifier against optional aliases and prototype-key guards.
 *
 * @param {string} rawId
 * @param {Record<string, string> | null} [aliasMap=null]
 * @returns {string | null}
 */
function normalizeProviderId(rawId, aliasMap = null) {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim().toLowerCase();
  if (!trimmed || FORBIDDEN_KEYS.has(trimmed)) return null;
  const aliasHit =
    aliasMap && typeof aliasMap === 'object' ? Object.entries(aliasMap).find(([k]) => k === trimmed) : null;
  const mapped = aliasHit ? String(aliasHit[1]).trim().toLowerCase() : trimmed;
  if (!mapped || FORBIDDEN_KEYS.has(mapped) || !_reflectApply(_regexpTest, _PROVIDER_ID_PATTERN, [mapped])) {
    return null;
  }
  return mapped;
}

/**
 * @typedef {object} TranslationProvider
 * @property {string} id
 * @property {string} [label]
 * @property {string} [description]
 * @property {boolean} [supportsRemote]
 * @property {number} [maxConcurrency]
 * @property {number} [maxBatchItems]
 * @property {number} [maxBatchChars]
 * @property {number} [batchWindowMs]
 * @property {(text: string, ctx?: Record<string, unknown>) => Promise<string>} translate
 * @property {((texts: string[], ctx?: Record<string, unknown>) => Promise<string[] | null>) | null} [translateBatch]
 * @property {(() => void) | null} [onDeactivate]
 */

/**
 * Creates a protected registry managing built-in and declarative custom translation providers.
 *
 * @param {{ aliasMap?: Record<string, string> | null }} [options]
 * @returns {Record<string, Function>}
 */
function createProviderRegistry({ aliasMap = null } = {}) {
  const providers = new Map();
  const protectedIds = new Set();
  const listeners = new Set();

  function notify(event) {
    for (const listener of Array.from(listeners)) {
      try {
        listener(event);
      } catch {
        // Isolate failing subscriber so subsequent registry listeners still receive updates.
      }
    }
  }

  function normalizeId(rawId) {
    return normalizeProviderId(rawId, aliasMap);
  }

  function protectProvider(rawId) {
    const normId = normalizeId(rawId);
    if (normId) {
      protectedIds.add(normId);
    }
    return Boolean(normId);
  }

  function registerProvider(provider) {
    if (!provider || typeof provider !== 'object') {
      throw new TypeError('Provider must be an object');
    }
    const normId = normalizeId(provider.id);
    if (!normId) {
      throw new RangeError(`Invalid translation provider id: "${String(provider.id)}"`);
    }
    if (protectedIds.has(normId)) {
      throw new RangeError(`Translation provider "${normId}" is protected`);
    }
    if (typeof provider.translate !== 'function') {
      throw new TypeError(`Translation provider "${normId}" must implement translate(text, ctx)`);
    }

    const record = {
      id: normId,
      get label() {
        return typeof provider.label === 'string' && provider.label.trim() ? provider.label.trim() : normId;
      },
      get description() {
        return typeof provider.description === 'string' ? provider.description : '';
      },
      get supportsRemote() {
        return provider.supportsRemote === undefined ? false : Boolean(provider.supportsRemote);
      },
      get maxConcurrency() {
        const raw = Number(provider.maxConcurrency);
        return Number.isFinite(raw) && raw > 0 ? Math.min(8, Math.max(1, Math.trunc(raw))) : 2;
      },
      get maxBatchItems() {
        if (typeof provider.translateBatch !== 'function') return 1;
        const raw = Number(provider.maxBatchItems);
        return Number.isFinite(raw) && raw > 0 ? Math.min(20, Math.max(1, Math.trunc(raw))) : 8;
      },
      get maxBatchChars() {
        const raw = Number(provider.maxBatchChars);
        return Number.isFinite(raw) && raw > 0 ? Math.min(12000, Math.max(256, Math.trunc(raw))) : 3000;
      },
      get batchWindowMs() {
        const raw = Number(provider.batchWindowMs);
        return Number.isFinite(raw) && raw >= 0 ? Math.min(250, Math.max(0, Math.trunc(raw))) : 25;
      },
      translate: (...args) => provider.translate(...args),
      translateBatch: typeof provider.translateBatch === 'function' ? (...args) => provider.translateBatch(...args) : null,
      onDeactivate: typeof provider.onDeactivate === 'function' ? () => provider.onDeactivate() : null,
    };

    const frozenRecord = Object.freeze(record);
    providers.set(normId, frozenRecord);
    notify({ type: PROVIDER_REGISTRY_EVENT.REGISTER, id: normId, provider: frozenRecord });
    return frozenRecord;
  }

  function unregisterProvider(rawId) {
    const normId = normalizeId(rawId);
    if (!normId || protectedIds.has(normId) || !providers.has(normId)) {
      return false;
    }
    providers.delete(normId);
    notify({ type: PROVIDER_REGISTRY_EVENT.UNREGISTER, id: normId });
    return true;
  }

  function getProvider(rawId) {
    const normId = normalizeId(rawId);
    if (!normId || !providers.has(normId)) {
      return null;
    }
    return providers.get(normId);
  }

  function hasProvider(rawId) {
    return Boolean(getProvider(rawId));
  }

  function listProviderIds() {
    return Array.from(providers.keys());
  }

  function listProviders() {
    return Array.from(providers.values());
  }

  function onChange(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    normalizeId,
    protectProvider,
    registerProvider,
    unregisterProvider,
    getProvider,
    hasProvider,
    listProviderIds,
    listProviders,
    onChange,
  };
}

module.exports = Object.freeze({
  get PROVIDER_ID_PATTERN() {
    return new RegExp(_PROVIDER_ID_PATTERN.source, _PROVIDER_ID_PATTERN.flags);
  },
  normalizeProviderId,
  createProviderRegistry,
});
