'use strict';

const {
  isAlreadyKoreanOrNonEnglish,
  isInvalidCachedOrTranslatedText,
  protectIdentifiersInThoughtText,
  restoreIdentifiersInThoughtText,
} = require('./text-tokenizer');

function createTranslationService({
  registry,
  storage,
  defaultProviderId,
  isRemoteEnv = false,
  providerStorageKey = 'ko-thought-provider',
  cacheStorageKey = 'ko-thought-cache-v5',
  maxCacheEntries = 3000,
  saveDebounceMs = 1000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  sharedMemCache = null,
  getProviderCacheVariant = null,
  onTranslationError = null,
} = {}) {
  if (!registry || typeof registry.getProvider !== 'function' || typeof registry.normalizeId !== 'function') {
    throw new TypeError('registry implementing ProviderRegistry is required');
  }
  const normalizedDefaultId = registry.normalizeId(defaultProviderId);
  if (!normalizedDefaultId) {
    throw new RangeError('defaultProviderId must be a valid provider id');
  }

  const memCache = sharedMemCache instanceof Map ? sharedMemCache : new Map();
  const inflightMap = new Map();
  const queue = [];
  let queueHead = 0;
  const subscribers = new Set();
  const lruThreshold = Math.max(1, Math.floor(maxCacheEntries / 2));
  let activeRequests = 0;
  let epoch = 0;
  let disposed = false;
  let saveCacheTimer = null;
  let desiredProviderId = normalizedDefaultId;
  let pendingSavedCustomProviderId = null;

  const hasProviderStorage =
    Boolean(providerStorageKey && typeof providerStorageKey === 'string') &&
    Boolean(storage && typeof storage.getItem === 'function');
  const savedRaw = hasProviderStorage ? storage.getItem(providerStorageKey) : null;
  const savedNorm = savedRaw ? registry.normalizeId(savedRaw) : null;
  if (savedNorm) {
    desiredProviderId = savedNorm;
    if (!registry.hasProvider(savedNorm)) {
      pendingSavedCustomProviderId = savedNorm;
    }
  } else if (hasProviderStorage && typeof storage.setItem === 'function') {
    storage.setItem(providerStorageKey, desiredProviderId);
  }

  function notifySubscribers() {
    const snap = {
      desiredProviderId,
      effectiveProviderId: getEffectiveProviderId(),
      epoch,
      cacheSize: memCache.size,
    };
    for (const fn of Array.from(subscribers)) {
      try {
        fn(snap);
      } catch (_err) {}
    }
  }

  const offRegistry =
    typeof registry.onChange === 'function'
      ? registry.onChange(({ type, id }) => {
          if (type === 'register' && pendingSavedCustomProviderId && id === pendingSavedCustomProviderId) {
            desiredProviderId = id;
            pendingSavedCustomProviderId = null;
            if (hasProviderStorage && typeof storage.setItem === 'function') {
              storage.setItem(providerStorageKey, id);
            }
          }
          drainQueue();
          notifySubscribers();
        })
      : () => {};

  function resolveEffectiveProvider() {
    const desired = registry.getProvider(desiredProviderId);
    if (desired) {
      if (isRemoteEnv && !desired.supportsRemote) {
        return registry.getProvider(normalizedDefaultId) || null;
      }
      return desired;
    }
    if (desiredProviderId === normalizedDefaultId) {
      return registry.getProvider(normalizedDefaultId) || null;
    }
    // Fail-closed: NEVER silently fall back to google-translate when a non-default provider is missing/unregistered.
    return null;
  }

  function getDesiredProviderId() {
    return desiredProviderId;
  }

  function getEffectiveProviderId() {
    const prov = resolveEffectiveProvider();
    return prov ? prov.id : null;
  }

  function makeCacheKey(providerId, cleanText) {
    let variant = '';
    if (typeof getProviderCacheVariant === 'function') {
      try {
        variant = String(getProviderCacheVariant(providerId) || '');
      } catch (_err) {
        variant = '';
      }
    }
    return variant ? `${providerId}\u0001${variant}\u0000${cleanText}` : `${providerId}\u0000${cleanText}`;
  }

  function getEffectiveProvider() {
    return resolveEffectiveProvider();
  }

  function getEffectiveProviderLabel() {
    const prov = resolveEffectiveProvider();
    return prov ? prov.label : desiredProviderId;
  }

  function enforceCacheBound() {
    while (memCache.size > maxCacheEntries) {
      const oldestKey = memCache.keys().next().value;
      if (oldestKey === undefined) break;
      memCache.delete(oldestKey);
    }
  }

  function flushCache() {
    if (disposed || !storage || typeof storage.setItem !== 'function') return;
    enforceCacheBound();
    const entries = Array.from(memCache.entries())
      .filter(([k, v]) => !isInvalidCachedOrTranslatedText(v, k))
      .slice(-maxCacheEntries);
    const serialized = Object.create(null);
    for (const [k, v] of entries) {
      serialized[k] = v;
    }
    storage.setItem(cacheStorageKey, JSON.stringify(serialized));
  }

  function scheduleSaveCache(writeEpoch) {
    enforceCacheBound();
    if (disposed || saveCacheTimer || writeEpoch !== epoch) return;
    saveCacheTimer = setTimer(() => {
      saveCacheTimer = null;
      if (!disposed && writeEpoch === epoch) {
        flushCache();
      }
    }, saveDebounceMs);
  }

  function hydrateCache() {
    if (!storage || typeof storage.getItem !== 'function') return;
    const raw = storage.getItem(cacheStorageKey);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      let purged = 0;
      const validKeys = [];
      for (const k of Object.keys(parsed)) {
        const v = parsed[k];
        if (typeof v === 'string' && v && !isInvalidCachedOrTranslatedText(v, k)) {
          validKeys.push(k);
        } else {
          purged++;
        }
      }
      const sortedKeys = validKeys.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const prefixFragments = new Set();
      for (let i = 0; i < sortedKeys.length - 1; i++) {
        const cur = sortedKeys[i];
        const next = sortedKeys[i + 1];
        if (next.length > cur.length && next.startsWith(cur) && !/[.!?:)"'\]]$/.test(cur.trim())) {
          prefixFragments.add(cur);
        }
      }
      for (let i = 0; i < validKeys.length; i++) {
        const k = validKeys[i];
        if (prefixFragments.has(k)) {
          purged++;
        } else {
          memCache.set(k, parsed[k]);
        }
      }
      enforceCacheBound();
      if (purged > 0) {
        flushCache();
      }
    } catch (_err) {}
  }

  function bumpEpoch() {
    epoch += 1;
    if (saveCacheTimer) {
      clearTimer(saveCacheTimer);
      saveCacheTimer = null;
    }
    inflightMap.clear();
    return epoch;
  }

  function clearCache() {
    bumpEpoch();
    memCache.clear();
    if (storage && typeof storage.removeItem === 'function') {
      storage.removeItem(cacheStorageKey);
    }
    notifySubscribers();
  }

  function setProvider(candidateId, { persist = true } = {}) {
    const normId = registry.normalizeId(candidateId);
    if (!normId || !registry.hasProvider(normId)) {
      throw new Error(
        `Unknown translation provider "${String(candidateId)}". Available: ${registry.listProviderIds().join(', ')}`
      );
    }
    const prevDesired = desiredProviderId;
    const prevEffective = resolveEffectiveProvider();
    desiredProviderId = normId;
    pendingSavedCustomProviderId = null;
    if (persist && hasProviderStorage && typeof storage.setItem === 'function') {
      storage.setItem(providerStorageKey, desiredProviderId);
    }
    const nextEffective = resolveEffectiveProvider();
    if (prevEffective && (!nextEffective || prevEffective.id !== nextEffective.id)) {
      if (typeof prevEffective.onDeactivate === 'function') {
        try {
          prevEffective.onDeactivate();
        } catch (_err) {}
      }
    }
    if (prevDesired !== desiredProviderId) {
      bumpEpoch();
    }
    drainQueue();
    notifySubscribers();
    return {
      desiredProviderId,
      effectiveProviderId: getEffectiveProviderId(),
      availableProviders: registry.listProviderIds(),
    };
  }

  function syncDesiredProviderFromExternal(rawId) {
    const normId = registry.normalizeId(rawId);
    if (!normId) return false;
    if (registry.hasProvider(normId)) {
      const candidate = registry.getProvider(normId);
      if (isRemoteEnv && !candidate.supportsRemote) {
        const currentDesired = registry.getProvider(desiredProviderId);
        if (
          (currentDesired && currentDesired.supportsRemote && desiredProviderId !== normalizedDefaultId) ||
          pendingSavedCustomProviderId
        ) {
          return false;
        }
        desiredProviderId = normId;
        notifySubscribers();
        return true;
      }
      pendingSavedCustomProviderId = null;
      if (desiredProviderId !== normId) {
        const prevEff = resolveEffectiveProvider();
        desiredProviderId = normId;
        if (hasProviderStorage && typeof storage.setItem === 'function') {
          storage.setItem(providerStorageKey, normId);
        }
        const nextEff = resolveEffectiveProvider();
        if (prevEff && (!nextEff || prevEff.id !== nextEff.id) && typeof prevEff.onDeactivate === 'function') {
          try {
            prevEff.onDeactivate();
          } catch (_err) {}
        }
        bumpEpoch();
        drainQueue();
        notifySubscribers();
        return true;
      }
      return false;
    }
    pendingSavedCustomProviderId = normId;
    desiredProviderId = normId;
    if (hasProviderStorage && typeof storage.setItem === 'function' && !storage.getItem(providerStorageKey)) {
      storage.setItem(providerStorageKey, normId);
    }
    notifySubscribers();
    return true;
  }

  function drainQueue() {
    if (disposed) return;
    const prov = resolveEffectiveProvider();
    const maxConc = prov ? prov.maxConcurrency : 2;
    while (activeRequests < maxConc && queueHead < queue.length) {
      const entry = queue[queueHead];
      queue[queueHead] = undefined;
      queueHead += 1;
      if (queueHead === queue.length) {
        queue.length = 0;
        queueHead = 0;
      } else if (queueHead >= 64 && queueHead * 2 >= queue.length) {
        queue.splice(0, queueHead);
        queueHead = 0;
      }
      if (!entry || entry.aborted) continue;
      if (entry.signal && entry.signal.aborted) {
        entry.aborted = true;
        entry.reject(new Error('ABORTED'));
        continue;
      }
      entry.started = true;
      activeRequests += 1;
      void Promise.resolve()
        .then(() => entry.fn())
        .then(
          (val) => entry.resolve(val),
          (err) => entry.reject(err)
        )
        .finally(() => {
          activeRequests -= 1;
          drainQueue();
        })
        .catch(() => {});
    }
  }

  function enqueue(fn, signal = null) {
    if (disposed) return Promise.reject(new Error('DISPOSED'));
    if (signal && signal.aborted) return Promise.reject(new Error('ABORTED'));
    return new Promise((resolve, reject) => {
      const entry = { fn, resolve, reject, signal, started: false, aborted: false };
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener(
          'abort',
          () => {
            if (!entry.started && !entry.aborted) {
              entry.aborted = true;
              reject(new Error('ABORTED'));
            }
          },
          { once: true }
        );
      }
      queue.push(entry);
      drainQueue();
    });
  }

  function abortAllPending(reason = 'ABORTED') {
    while (queueHead < queue.length) {
      const item = queue[queueHead];
      queue[queueHead] = undefined;
      queueHead += 1;
      if (!item || item.aborted) continue;
      item.aborted = true;
      try {
        item.reject(new Error(reason));
      } catch (_err) {}
    }
    queue.length = 0;
    queueHead = 0;
  }

  function getCachedSync(rawText) {
    if (typeof rawText !== 'string') return null;
    const clean = rawText.trim();
    if (!clean) return null;
    const effId = getEffectiveProviderId();
    if (!effId) return null;
    const key = makeCacheKey(effId, clean);
    const cached = memCache.get(key);
    if (cached === undefined) return null;
    if (isInvalidCachedOrTranslatedText(cached, clean)) {
      memCache.delete(key);
      return null;
    }
    if (memCache.size >= lruThreshold) {
      memCache.delete(key);
      memCache.set(key, cached);
    }
    return cached;
  }

  function attachToSharedInflight(entry, signal, fallbackText) {
    if (!signal) {
      entry.unabortable = true;
      return entry.promise;
    }
    if (signal.aborted) {
      return Promise.resolve(fallbackText);
    }
    entry.waiters += 1;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        if (typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
        }
        resolve(val);
      };
      const onAbort = () => {
        entry.waiters -= 1;
        if (!entry.unabortable && entry.waiters <= 0 && !entry.ctrl.signal.aborted) {
          entry.ctrl.abort();
        }
        finish(fallbackText);
      };
      if (typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      entry.promise.then(
        (val) => finish(val),
        () => finish(fallbackText)
      );
    });
  }

  async function invokeProviderWithFallback(provider, cleanText, protectedText, savedTokens, signal) {
    const ctx = {
      signal: signal || undefined,
      sourceLang: 'en',
      targetLang: 'ko',
      cleanText,
      protectedText,
      savedTokens,
    };
    const rawOut = await provider.translate(protectedText, ctx);
    if (!rawOut || typeof rawOut !== 'string') return null;
    return restoreIdentifiersInThoughtText(rawOut, savedTokens);
  }

  async function translateText(text, options = {}) {
    if (typeof text !== 'string') return '';
    const clean = text.trim();
    if (!clean || isAlreadyKoreanOrNonEnglish(clean)) return text;

    const cachedHit = getCachedSync(clean);
    if (cachedHit !== null) return cachedHit;

    const reqEpoch = epoch;
    const reqEffectiveId = getEffectiveProviderId();
    if (!reqEffectiveId) return text;
    const cacheKey = makeCacheKey(reqEffectiveId, clean);

    const signal = options && options.signal ? options.signal : null;
    if (signal && signal.aborted) return text;

    const existingInflight = inflightMap.get(cacheKey);
    if (existingInflight && existingInflight.epoch === reqEpoch && !existingInflight.ctrl.signal.aborted) {
      return attachToSharedInflight(existingInflight, signal, text);
    }

    const upstreamCtrl = new AbortController();
    const upstreamSignal = upstreamCtrl.signal;
    const entry = {
      epoch: reqEpoch,
      ctrl: upstreamCtrl,
      waiters: 0,
      unabortable: false,
      promise: null,
    };

    entry.promise = enqueue(async () => {
      if (disposed || upstreamSignal.aborted) return text;
      if (epoch !== reqEpoch || getEffectiveProviderId() !== reqEffectiveId) {
        return text;
      }
      const recheck = getCachedSync(clean);
      if (recheck !== null) return recheck;

      const provider = resolveEffectiveProvider();
      if (!provider) return text;

      const { protectedText, savedTokens } = protectIdentifiersInThoughtText(clean);
      let candidate = null;
      try {
        candidate = await invokeProviderWithFallback(provider, clean, protectedText, savedTokens, upstreamSignal);
      } catch (err) {
        candidate = null;
        if (typeof onTranslationError === 'function') {
          try {
            onTranslationError(err, provider.id);
          } catch (_ignored) {}
        }
      }

      if (upstreamSignal.aborted) return text;
      if (candidate && candidate !== clean && !isInvalidCachedOrTranslatedText(candidate, clean)) {
        if (!disposed && epoch === reqEpoch && getEffectiveProviderId() === reqEffectiveId) {
          memCache.set(cacheKey, candidate);
          scheduleSaveCache(reqEpoch);
        }
        return candidate;
      }
      return text;
    }, upstreamSignal)
      .catch((err) => {
        if (
          err &&
          err.message !== 'ABORTED' &&
          err.message !== 'DISPOSED' &&
          typeof onTranslationError === 'function'
        ) {
          try {
            onTranslationError(err, reqEffectiveId);
          } catch (_ignored) {}
        }
        return text;
      })
      .finally(() => {
        if (inflightMap.get(cacheKey) === entry) {
          inflightMap.delete(cacheKey);
        }
      });

    inflightMap.set(cacheKey, entry);
    return attachToSharedInflight(entry, signal, text);
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
    };
  }

  function dispose() {
    if (disposed) return;
    const activeProv = resolveEffectiveProvider();
    if (activeProv && typeof activeProv.onDeactivate === 'function') {
      try {
        activeProv.onDeactivate();
      } catch (_err) {}
    }
    disposed = true;
    offRegistry();
    abortAllPending('DISPOSED');
    if (saveCacheTimer) {
      clearTimer(saveCacheTimer);
      saveCacheTimer = null;
    }
    inflightMap.clear();
    subscribers.clear();
  }

  hydrateCache();

  return {
    getDesiredProviderId,
    getEffectiveProviderId,
    getEffectiveProvider,
    getEffectiveProviderLabel,
    getPendingCustomProviderId: () => pendingSavedCustomProviderId,
    setProvider,
    syncDesiredProviderFromExternal,
    translateText,
    getCachedSync,
    hydrateCache,
    flushCache,
    clearCache,
    bumpEpoch,
    abortAllPending,
    getCacheSize: () => memCache.size,
    getEpoch: () => epoch,
    getMemCache: () => memCache,
    subscribe,
    dispose,
  };
}

module.exports = {
  createTranslationService,
};
