'use strict';

/**
 * Isolated Renderer Storage Port (Cache-Only Boundary — Extenra v5.0.0 Durable Storage + Standalone Fallback).
 *
 * Security Invariant:
 * - Ephemeral translation text cache (`STORAGE_KEYS.cache`) is stored exclusively via:
 *   1. Extenra durable host-backed `ctx.storage` (when `getPersistenceMode() !== 'local-storage'`)
 *      backed by an in-memory map + asynchronous quota-guarded sync (reserving >= 16 KB for settings), OR
 *   2. `window.localStorage` fallback in standalone / `local-storage` modes.
 * - Security-sensitive settings (`enabled`, `provider`, `llmConfig`, `customProviders`,
 *   toggles) MUST NEVER be read from or written to `window.localStorage`.
 */

const { sanitizeErrorLocal } = require('../../core/secret-redactor');

const STORAGE_KEYS = Object.freeze({
  cache: 'agy-ko-thought-cache-v15',
  provider: 'agy-ko-thought-provider',
  showThinking: 'agy-ko-thought-show-thinking',
  translateThinking: 'agy-ko-thought-translate-thinking',
  translateStaticUi: 'agy-ko-thought-translate-static-ui',
  llmConfig: 'agy-ko-llm-config-v2',
  customProviders: 'agy-ko-custom-providers-v2',
});

const SETTINGS_RESERVE_BYTES = 16384;
const DEFAULT_STORAGE_MAX_BYTES = 65536;
const MIN_CACHE_BUDGET_BYTES = 64;
const CACHE_BUCKET_ENVELOPE_OVERHEAD_BYTES = 64;
let sharedTextEncoder = null;

function utf8ByteLength(str) {
  const s = String(str || '');
  if (!sharedTextEncoder && typeof TextEncoder === 'function') {
    sharedTextEncoder = new TextEncoder();
  }
  if (sharedTextEncoder) {
    return sharedTextEncoder.encode(s).length;
  }
  return typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function' ? Buffer.byteLength(s, 'utf8') : s.length;
}

function measureJsonEncodedValueBytes(str) {
  return utf8ByteLength(JSON.stringify(String(str || '')));
}

function measurePersistedCacheBytes(serializedCacheStr) {
  return measureJsonEncodedValueBytes(serializedCacheStr) + CACHE_BUCKET_ENVELOPE_OVERHEAD_BYTES;
}

function isDurableHostStorage(hostStorage) {
  if (
    !hostStorage ||
    typeof hostStorage !== 'object' ||
    typeof hostStorage.get !== 'function' ||
    typeof hostStorage.set !== 'function' ||
    typeof hostStorage.getPersistenceMode !== 'function'
  ) {
    return false;
  }
  try {
    const mode = hostStorage.getPersistenceMode();
    return typeof mode === 'string' && mode !== '' && mode !== 'local-storage';
  } catch {
    return false;
  }
}

function serializeCacheEntriesToBudget(entries, budgetBytes, { doubleEncoded = false } = {}) {
  if (!Number.isFinite(budgetBytes) || budgetBytes < MIN_CACHE_BUDGET_BYTES) {
    return null;
  }
  if (!Array.isArray(entries)) {
    return null;
  }
  if (entries.length === 0) return '{}';

  // Keep the most recent entries (tail of insertion-ordered list) that fit within budgetBytes,
  // stopping immediately once the budget is saturated so thousands of older keys are never scanned.
  // When `doubleEncoded` is true, account for the exact UTF-8 byte cost of storing the JSON string
  // inside Extenra storage-v3's JSON bucket (`JSON.stringify(out)`), including quote/backslash escaping.
  const keptPairs = [];
  let runningBytes = doubleEncoded ? 4 : 2; // "\"{}\"" vs "{}"
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const pair = entries[i];
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const k = pair[0];
    const v = pair[1];
    if (typeof k !== 'string' || typeof v !== 'string') continue;
    const pairJson = `${JSON.stringify(k)}:${JSON.stringify(v)}`;
    const pairCost = doubleEncoded ? measureJsonEncodedValueBytes(pairJson) - 2 : utf8ByteLength(pairJson);
    const entryBytes = pairCost + (keptPairs.length > 0 ? 1 : 0);
    if (runningBytes + entryBytes > budgetBytes) {
      if (keptPairs.length > 0) {
        break;
      }
      continue;
    }
    runningBytes += entryBytes;
    keptPairs.push(pairJson);
  }
  if (keptPairs.length === 0) return null;
  keptPairs.reverse();
  const out = `{${keptPairs.join(',')}}`;
  const finalBytes = doubleEncoded ? measureJsonEncodedValueBytes(out) : utf8ByteLength(out);
  return finalBytes <= budgetBytes ? out : null;
}

function trimCacheJsonToBudget(rawJson, budgetBytes, { doubleEncoded = false } = {}) {
  if (!Number.isFinite(budgetBytes) || budgetBytes < MIN_CACHE_BUDGET_BYTES) {
    return null;
  }
  const str = String(rawJson || '');
  const currentBytes = doubleEncoded ? measureJsonEncodedValueBytes(str) : utf8ByteLength(str);
  if (currentBytes <= budgetBytes) {
    return str;
  }
  let parsed;
  try {
    parsed = JSON.parse(str);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  return serializeCacheEntriesToBudget(Object.entries(parsed), budgetBytes, { doubleEncoded });
}

function createSafeLocalStorage(targetWin) {
  let ls = null;
  try {
    const candidate = targetWin && targetWin.localStorage;
    if (candidate && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function') {
      ls = candidate;
    }
  } catch (err) {
    ls = null;
    void sanitizeErrorLocal(err, { fallbackCode: 'ERR_STORAGE_UNAVAILABLE' });
  }
  if (ls) {
    return ls;
  }

  const map = new Map();
  return {
    getItem(k) {
      const key = String(k);
      return map.has(key) ? map.get(key) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
  };
}

/**
 * Creates the cache-only renderer storage port backed by Extenra durable `ctx.storage` with localStorage fallback.
 *
 * @param {{ targetWin?: (Window & typeof globalThis) | null, initialSettings?: Record<string, unknown> | null, hostStorage?: Record<string, Function> | null, onCacheHydrated?: (() => void) | null }} [options]
 * @returns {{ keys: typeof STORAGE_KEYS, isDurableHostBacked: boolean, getItem: (key: string) => string | null, setItem: (key: string, value: string) => boolean, setCacheEntries: (key: string, entries: Array<[string, string]>) => boolean, removeItem: (key: string) => boolean, getJson: (key: string, fallback?: unknown) => unknown, setJson: (key: string, value: unknown) => boolean, getInitialSettings: () => Record<string, unknown> | null, dispose: () => void }}
 */
function createStoragePort({
  targetWin,
  initialSettings = null,
  hostStorage = null,
  onCacheHydrated = null,
} = {}) {
  const useDurableHostStorage = isDurableHostStorage(hostStorage);
  const ls = useDurableHostStorage ? null : createSafeLocalStorage(targetWin);
  const memMap = new Map();
  let pendingCacheEntries = null;
  let disposed = false;
  let writeSeq = 0;
  let lastPersistedCacheBytes = 0;
  let lastStorageError = null;
  let hostOpQueue = Promise.resolve();

  function recordStorageError(err, fallbackCode = 'ERR_STORAGE_IO_FAILED') {
    lastStorageError = sanitizeErrorLocal(err, { fallbackCode }).code;
  }

  function enqueueHostOp(task) {
    const run = () => Promise.resolve().then(task);
    hostOpQueue = hostOpQueue.then(run, run);
    return hostOpQueue;
  }

  function isAllowedCacheKey(key) {
    return key === STORAGE_KEYS.cache;
  }

  async function deleteCacheFromHostStorage(key, seq) {
    if (!useDurableHostStorage || disposed || seq !== writeSeq) return;
    if (typeof hostStorage.delete !== 'function') return;
    try {
      await hostStorage.delete(key);
      if (!disposed && seq === writeSeq) {
        lastPersistedCacheBytes = 0;
      }
    } catch (err) {
      recordStorageError(err, 'ERR_STORAGE_DELETE_FAILED');
    }
  }

  async function syncCacheToHostStorage(rawOrEntries, seq) {
    if (!useDurableHostStorage || disposed || seq !== writeSeq) return;
    try {
      let budgetBytes = DEFAULT_STORAGE_MAX_BYTES - SETTINGS_RESERVE_BYTES;
      if (typeof hostStorage.getQuota === 'function') {
        const quota = await hostStorage.getQuota();
        if (disposed || seq !== writeSeq) return;
        if (quota && Number.isFinite(quota.maxBytes) && Number.isFinite(quota.usedBytes)) {
          const otherBytes = Math.max(0, quota.usedBytes - lastPersistedCacheBytes);
          budgetBytes = Math.max(0, quota.maxBytes - SETTINGS_RESERVE_BYTES - otherBytes);
        }
      }
      // Account for exact JSON-stringification (double-escaping) and bucket envelope overhead inside Extenra storage-v3.
      const envelopeBudget = Math.max(0, budgetBytes - CACHE_BUCKET_ENVELOPE_OVERHEAD_BYTES);
      const bounded = Array.isArray(rawOrEntries)
        ? serializeCacheEntriesToBudget(rawOrEntries, envelopeBudget, { doubleEncoded: true })
        : trimCacheJsonToBudget(rawOrEntries, envelopeBudget, { doubleEncoded: true });
      if (disposed || seq !== writeSeq) return;
      if (bounded === null) {
        memMap.delete(STORAGE_KEYS.cache);
        pendingCacheEntries = null;
        lastPersistedCacheBytes = 0;
        if (typeof hostStorage.delete === 'function') {
          await hostStorage.delete(STORAGE_KEYS.cache);
        }
        return;
      }
      await hostStorage.set(STORAGE_KEYS.cache, bounded);
      if (!disposed && seq === writeSeq) {
        memMap.set(STORAGE_KEYS.cache, bounded);
        pendingCacheEntries = null;
        lastPersistedCacheBytes = measurePersistedCacheBytes(bounded);
      }
    } catch (err) {
      recordStorageError(err, 'ERR_STORAGE_WRITE_FAILED');
    }
  }

  if (useDurableHostStorage) {
    const startSeq = writeSeq;
    const readInitial = async () => {
      if (typeof hostStorage.has === 'function') {
        const exists = await hostStorage.has(STORAGE_KEYS.cache);
        if (!exists || disposed || writeSeq !== startSeq) return;
      }
      const stored = await hostStorage.get(STORAGE_KEYS.cache);
      if (disposed || writeSeq !== startSeq) return;
      if (typeof stored === 'string' && stored.length > 0) {
        memMap.set(STORAGE_KEYS.cache, stored);
        lastPersistedCacheBytes = measurePersistedCacheBytes(stored);
        if (typeof onCacheHydrated === 'function') {
          try {
            onCacheHydrated(stored);
          } catch (err) {
            recordStorageError(err, 'ERR_STORAGE_HYDRATE_CALLBACK_FAILED');
          }
        }
      } else if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
        const serialized = JSON.stringify(stored);
        memMap.set(STORAGE_KEYS.cache, serialized);
        lastPersistedCacheBytes = measurePersistedCacheBytes(serialized);
        if (typeof onCacheHydrated === 'function') {
          try {
            onCacheHydrated(serialized);
          } catch (err) {
            recordStorageError(err, 'ERR_STORAGE_HYDRATE_CALLBACK_FAILED');
          }
        }
      }
    };
    void enqueueHostOp(async () => {
      try {
        await readInitial();
      } catch (err) {
        recordStorageError(err, 'ERR_STORAGE_HYDRATE_FAILED');
      }
    });
  }

  function getItem(key) {
    if (!isAllowedCacheKey(key)) return null;
    if (useDurableHostStorage) {
      if (pendingCacheEntries !== null) {
        const obj = Object.create(null);
        for (let i = 0; i < pendingCacheEntries.length; i += 1) {
          const pair = pendingCacheEntries[i];
          if (Array.isArray(pair) && pair.length >= 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
            obj[pair[0]] = pair[1];
          }
        }
        const serialized = JSON.stringify(obj);
        memMap.set(key, serialized);
        pendingCacheEntries = null;
        return serialized;
      }
      return memMap.has(key) ? memMap.get(key) : null;
    }
    try {
      return ls.getItem(key);
    } catch {
      return null;
    }
  }

  function setItem(key, value) {
    if (!isAllowedCacheKey(key)) return false;
    const str = String(value);
    if (useDurableHostStorage) {
      pendingCacheEntries = null;
      memMap.set(key, str);
      const seq = ++writeSeq;
      void enqueueHostOp(() => syncCacheToHostStorage(str, seq));
      return true;
    }
    try {
      ls.setItem(key, str);
      return true;
    } catch {
      return false;
    }
  }

  function setCacheEntries(key, entries) {
    if (!isAllowedCacheKey(key)) return false;
    const list = Array.isArray(entries) ? entries : Array.from(entries || []);
    if (useDurableHostStorage) {
      pendingCacheEntries = list;
      const seq = ++writeSeq;
      void enqueueHostOp(() => syncCacheToHostStorage(list, seq));
      return true;
    }
    const obj = Object.create(null);
    for (let i = 0; i < list.length; i += 1) {
      const pair = list[i];
      if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
        obj[pair[0]] = pair[1];
      }
    }
    try {
      ls.setItem(key, JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  function removeItem(key) {
    if (!isAllowedCacheKey(key)) return false;
    if (useDurableHostStorage) {
      pendingCacheEntries = null;
      memMap.delete(key);
      const seq = ++writeSeq;
      lastPersistedCacheBytes = 0;
      if (typeof hostStorage.delete === 'function') {
        void enqueueHostOp(() => deleteCacheFromHostStorage(key, seq));
      }
      return true;
    }
    try {
      ls.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }

  function getJson(key, fallback = null) {
    if (!isAllowedCacheKey(key)) return fallback;
    const raw = getItem(key);
    if (!raw) return fallback;
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function setJson(key, value) {
    if (!isAllowedCacheKey(key)) return false;
    try {
      return setItem(key, JSON.stringify(value));
    } catch {
      return false;
    }
  }

  function getInitialSettings() {
    return initialSettings && typeof initialSettings === 'object' ? { ...initialSettings } : null;
  }

  function dispose() {
    disposed = true;
    pendingCacheEntries = null;
    writeSeq += 1;
  }

  return {
    keys: STORAGE_KEYS,
    isDurableHostBacked: useDurableHostStorage,
    getItem,
    setItem,
    setCacheEntries,
    removeItem,
    getJson,
    setJson,
    getInitialSettings,
    getLastStorageError: () => lastStorageError,
    flushPendingHostOps: () => hostOpQueue,
    dispose,
  };
}

module.exports = Object.freeze({
  STORAGE_KEYS,
  SETTINGS_RESERVE_BYTES,
  isDurableHostStorage,
  serializeCacheEntriesToBudget,
  trimCacheJsonToBudget,
  createSafeLocalStorage,
  createStoragePort,
});
