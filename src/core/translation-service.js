'use strict';

const {
  isAlreadyKoreanOrNonEnglish,
  isInvalidCachedOrTranslatedText,
  protectIdentifiersInThoughtText,
  restoreIdentifiersInThoughtText,
} = require('./text-tokenizer');

function compareLex(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * @typedef {object} TranslationServiceOptions
 * @property {Record<string, Function>} registry
 * @property {{ getItem?: (key: string) => string | null, setItem?: (key: string, val: string) => void, removeItem?: (key: string) => void } | null} [storage]
 * @property {string} defaultProviderId
 * @property {boolean} [isRemoteEnv=false]
 * @property {string} [providerStorageKey='ko-thought-provider']
 * @property {string} [cacheStorageKey='ko-thought-cache-v5']
 * @property {number} [maxCacheEntries=3000]
 * @property {number} [saveDebounceMs=1000]
 * @property {typeof setTimeout} [setTimer=setTimeout]
 * @property {typeof clearTimeout} [clearTimer=clearTimeout]
 * @property {Map<string, string> | null} [sharedMemCache=null]
 * @property {((providerId: string) => string) | null} [getProviderCacheVariant=null]
 * @property {((err: unknown, providerId: string) => void) | null} [onTranslationError=null]
 */

/**
 * Creates the core translation orchestrator managing bounded LRU caching, inflight deduplication,
 * batch queuing, concurrency throttling, epoch invalidation, and provider switching.
 *
 * @param {TranslationServiceOptions} [options]
 * @returns {Record<string, Function>}
 */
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

  const isExternalMemCache = sharedMemCache instanceof Map;
  const memCache = isExternalMemCache ? sharedMemCache : new Map();
  const inflightMap = new Map();
  const activeBatchControllers = new Set();
  const queue = [];
  let queueHead = 0;
  const subscribers = new Set();
  const lruThreshold = Math.max(1, Math.floor(maxCacheEntries / 2));
  let activeRequests = 0;
  let epoch = 0;
  let disposed = false;
  let saveCacheTimer = null;
  let pendingBatch = [];
  let pendingBatchChars = 0;
  let pendingBatchTimer = null;
  let pendingBatchEpoch = null;
  let pendingBatchProviderId = null;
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

  let lastEffectiveProvider = resolveEffectiveProvider();

  function reconcileEffectiveProviderChange(forceBump = false) {
    const prevEff = lastEffectiveProvider;
    const nextEff = resolveEffectiveProvider();
    const effChanged = prevEff !== nextEff;
    lastEffectiveProvider = nextEff;
    if (effChanged && prevEff && typeof prevEff.onDeactivate === 'function') {
      try {
        prevEff.onDeactivate();
      } catch (_err) {}
    }
    if (effChanged || forceBump) {
      bumpEpoch();
    }
    return effChanged;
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
          reconcileEffectiveProviderChange();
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
    if (disposed || !storage) return;
    enforceCacheBound();
    if (typeof storage.setCacheEntries === 'function') {
      const entries = [];
      for (const [k, v] of memCache.entries()) {
        if (isExternalMemCache && isInvalidCachedOrTranslatedText(v, k)) continue;
        entries.push([k, v]);
      }
      storage.setCacheEntries(cacheStorageKey, entries);
      return;
    }
    if (typeof storage.setItem !== 'function') return;
    const serialized = Object.create(null);
    for (const [k, v] of memCache.entries()) {
      if (isExternalMemCache && isInvalidCachedOrTranslatedText(v, k)) continue;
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

  function collectValidCacheKeys(parsed) {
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
    return { validKeys, purged };
  }

  function findPrefixFragmentKeys(validKeys) {
    const sortedKeys =
      typeof validKeys.toSorted === 'function' ? validKeys.toSorted(compareLex) : validKeys.slice().sort(compareLex);
    const prefixFragments = new Set();
    for (let i = 0; i < sortedKeys.length - 1; i++) {
      const cur = sortedKeys[i];
      const next = sortedKeys[i + 1];
      if (next.length > cur.length && next.startsWith(cur) && !/[.!?:)"'\]]$/.test(cur.trim())) {
        prefixFragments.add(cur);
      }
    }
    return prefixFragments;
  }

  function hydrateCache() {
    if (!storage || typeof storage.getItem !== 'function') return;
    const raw = storage.getItem(cacheStorageKey);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      const { validKeys, purged: invalidCount } = collectValidCacheKeys(parsed);
      const prefixFragments = findPrefixFragmentKeys(validKeys);
      let purged = invalidCount;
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

  function abortActiveInflightEntries() {
    const activeEntries = Array.from(inflightMap.values());
    inflightMap.clear();
    for (const entry of activeEntries) {
      if (entry && entry.ctrl && typeof entry.ctrl.abort === 'function' && (!entry.ctrl.signal || !entry.ctrl.signal.aborted)) {
        try {
          entry.ctrl.abort();
        } catch (_err) {}
      }
    }
    const batchCtrls = Array.from(activeBatchControllers);
    activeBatchControllers.clear();
    for (const ctrl of batchCtrls) {
      if (ctrl && typeof ctrl.abort === 'function' && (!ctrl.signal || !ctrl.signal.aborted)) {
        try {
          ctrl.abort();
        } catch (_err) {}
      }
    }
  }

  function bumpEpoch() {
    epoch += 1;
    clearPendingBatch();
    if (saveCacheTimer) {
      clearTimer(saveCacheTimer);
      saveCacheTimer = null;
    }
    abortActiveInflightEntries();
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
    desiredProviderId = normId;
    pendingSavedCustomProviderId = null;
    if (persist && hasProviderStorage && typeof storage.setItem === 'function') {
      storage.setItem(providerStorageKey, desiredProviderId);
    }
    reconcileEffectiveProviderChange(prevDesired !== desiredProviderId);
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
        reconcileEffectiveProviderChange();
        drainQueue();
        notifySubscribers();
        return true;
      }
      pendingSavedCustomProviderId = null;
      if (desiredProviderId !== normId) {
        desiredProviderId = normId;
        if (hasProviderStorage && typeof storage.setItem === 'function') {
          storage.setItem(providerStorageKey, normId);
        }
        reconcileEffectiveProviderChange(true);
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
    reconcileEffectiveProviderChange();
    drainQueue();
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

  function makeCancellationError(reason = 'ABORTED') {
    const err = new Error(reason);
    err.name = 'AbortError';
    err.__koAborted = true;
    return err;
  }

  function abortAllPending(reason = 'ABORTED') {
    clearPendingBatch();
    while (queueHead < queue.length) {
      const item = queue[queueHead];
      queue[queueHead] = undefined;
      queueHead += 1;
      if (!item || item.aborted) continue;
      item.aborted = true;
      try {
        item.reject(makeCancellationError(reason));
      } catch (_err) {}
    }
    queue.length = 0;
    queueHead = 0;
    abortActiveInflightEntries();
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

  function settleBatchItem(item, value) {
    if (item.settled) return;
    item.settled = true;
    if (inflightMap.get(item.cacheKey) === item.entry) {
      inflightMap.delete(item.cacheKey);
    }
    item.resolveEntry(value);
  }

  function resetPendingBatchBuffer() {
    if (pendingBatchTimer) {
      clearTimer(pendingBatchTimer);
      pendingBatchTimer = null;
    }
    const items = pendingBatch;
    const reqEpoch = pendingBatchEpoch;
    const reqEffectiveId = pendingBatchProviderId;
    pendingBatch = [];
    pendingBatchChars = 0;
    pendingBatchEpoch = null;
    pendingBatchProviderId = null;
    return { items, reqEpoch, reqEffectiveId };
  }

  function clearPendingBatch() {
    const { items } = resetPendingBatchBuffer();
    for (const item of items) {
      if (item && item.upstreamCtrl && typeof item.upstreamCtrl.abort === 'function' && (!item.upstreamSignal || !item.upstreamSignal.aborted)) {
        try {
          item.upstreamCtrl.abort();
        } catch (_err) {}
      }
      settleBatchItem(item, item.text);
    }
  }

  function isRequestContextStale(reqEpoch, reqEffectiveId) {
    return disposed || epoch !== reqEpoch || getEffectiveProviderId() !== reqEffectiveId;
  }

  function filterLiveBatchItems(items) {
    const live = [];
    for (const it of items) {
      if (it.upstreamSignal.aborted || isRequestContextStale(it.reqEpoch, it.reqEffectiveId)) {
        settleBatchItem(it, it.text);
        continue;
      }
      const cached = getCachedSync(it.clean);
      if (cached !== null) {
        settleBatchItem(it, cached);
        continue;
      }
      live.push(it);
    }
    return live;
  }

  function reportTranslationError(err, providerId, reqEpoch, reqEffectiveId) {
    if (
      disposed ||
      !err ||
      err.__koAborted === true ||
      err.message === 'ABORTED' ||
      err.message === 'DISPOSED' ||
      err.name === 'AbortError' ||
      typeof reqEpoch !== 'number' ||
      !reqEffectiveId ||
      isRequestContextStale(reqEpoch, reqEffectiveId) ||
      typeof onTranslationError !== 'function'
    ) {
      return;
    }
    try {
      onTranslationError(err, providerId);
    } catch (_ignored) {}
  }

  function cacheAndSettleIfValid(item, candidate) {
    if (item.upstreamSignal.aborted) {
      settleBatchItem(item, item.text);
      return true;
    }
    if (candidate && candidate !== item.clean && !isInvalidCachedOrTranslatedText(candidate, item.clean)) {
      if (!isRequestContextStale(item.reqEpoch, item.reqEffectiveId)) {
        memCache.set(item.cacheKey, candidate);
        scheduleSaveCache(item.reqEpoch);
      }
      settleBatchItem(item, candidate);
      return true;
    }
    return false;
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

  async function runSingleItemTranslation(item, provider, signal) {
    if (!provider || signal.aborted || item.upstreamSignal.aborted || isRequestContextStale(item.reqEpoch, item.reqEffectiveId)) {
      settleBatchItem(item, item.text);
      return;
    }
    const recheck = getCachedSync(item.clean);
    if (recheck !== null) {
      settleBatchItem(item, recheck);
      return;
    }
    const { protectedText, savedTokens } = protectIdentifiersInThoughtText(item.clean);
    let candidate = null;
    try {
      candidate = await invokeProviderWithFallback(provider, item.clean, protectedText, savedTokens, signal);
    } catch (err) {
      candidate = null;
      reportTranslationError(err, provider.id, item.reqEpoch, item.reqEffectiveId);
    }
    if (!cacheAndSettleIfValid(item, candidate)) {
      settleBatchItem(item, item.text);
    }
  }

  function enqueueSingleBatchItem(item) {
    enqueue(async () => {
      await runSingleItemTranslation(item, resolveEffectiveProvider(), item.upstreamSignal);
    }, item.upstreamSignal)
      .catch((err) => {
        reportTranslationError(err, item.reqEffectiveId, item.reqEpoch, item.reqEffectiveId);
      })
      .finally(() => {
        settleBatchItem(item, item.text);
      });
  }

  function enqueueBatchGroup(items, reqEpoch, reqEffectiveId) {
    const batchCtrl = new AbortController();
    activeBatchControllers.add(batchCtrl);
    const cleanups = [];
    const checkAllAborted = () => {
      if (!batchCtrl.signal.aborted && items.every((it) => it.settled || it.upstreamSignal.aborted)) {
        batchCtrl.abort();
      }
    };
    for (const it of items) {
      if (typeof it.upstreamSignal.addEventListener === 'function') {
        it.upstreamSignal.addEventListener('abort', checkAllAborted, { once: true });
        cleanups.push(() => it.upstreamSignal.removeEventListener('abort', checkAllAborted));
      }
    }
    checkAllAborted();

    const handedOffFallbackItems = new Set();

    enqueue(async () => {
      if (batchCtrl.signal.aborted || isRequestContextStale(reqEpoch, reqEffectiveId)) return [];
      const provider = resolveEffectiveProvider();
      if (!provider) return [];

      const active = filterLiveBatchItems(items);
      checkAllAborted();
      if (active.length === 0) return [];
      if (active.length === 1) {
        await runSingleItemTranslation(active[0], provider, active[0].upstreamSignal);
        return [];
      }

      const prepared = active.map((item) => {
        const { protectedText, savedTokens } = protectIdentifiersInThoughtText(item.clean);
        return { item, protectedText, savedTokens };
      });

      let rawResults = null;
      if (typeof provider.translateBatch === 'function') {
        try {
          rawResults = await provider.translateBatch(
            prepared.map((p) => p.protectedText),
            {
              signal: batchCtrl.signal,
              sourceLang: 'en',
              targetLang: 'ko',
              items: prepared.map((p) => ({
                cleanText: p.item.clean,
                protectedText: p.protectedText,
                savedTokens: p.savedTokens,
              })),
            }
          );
        } catch (err) {
          // Transport / HTTP / 429 / auth errors fail fast without amplifying into N single retries.
          reportTranslationError(err, provider.id, reqEpoch, reqEffectiveId);
          return [];
        }
      }

      if (disposed || batchCtrl.signal.aborted) return [];

      const fallbackItems = [];
      if (Array.isArray(rawResults) && rawResults.length === prepared.length) {
        for (let i = 0; i < prepared.length; i++) {
          const { item, savedTokens } = prepared[i];
          const rawOut = rawResults[i];
          const candidate =
            typeof rawOut === 'string' && rawOut ? restoreIdentifiersInThoughtText(rawOut, savedTokens) : null;
          if (!cacheAndSettleIfValid(item, candidate)) {
            fallbackItems.push(item);
          }
        }
      } else {
        for (const p of prepared) {
          if (!p.item.upstreamSignal.aborted) {
            fallbackItems.push(p.item);
          }
        }
      }

      // Return fallback items so they are scheduled via enqueueSingleBatchItem() after this batch slot
      // finishes, enforcing global maxConcurrency without deadlocking occupied slots.
      return fallbackItems;
    }, batchCtrl.signal)
      .then((fallbackItems) => {
        if (!Array.isArray(fallbackItems) || fallbackItems.length === 0) return;
        for (const item of fallbackItems) {
          if (
            disposed ||
            batchCtrl.signal.aborted ||
            item.upstreamSignal.aborted ||
            isRequestContextStale(reqEpoch, reqEffectiveId)
          ) {
            continue;
          }
          handedOffFallbackItems.add(item);
          enqueueSingleBatchItem(item);
        }
      })
      .catch((err) => {
        reportTranslationError(err, reqEffectiveId, reqEpoch, reqEffectiveId);
      })
      .finally(() => {
        activeBatchControllers.delete(batchCtrl);
        for (const off of cleanups) {
          try {
            off();
          } catch (_err) {}
        }
        for (const it of items) {
          if (!handedOffFallbackItems.has(it)) {
            settleBatchItem(it, it.text);
          }
        }
      });
  }

  function flushPendingBatch() {
    const { items, reqEpoch, reqEffectiveId } = resetPendingBatchBuffer();
    if (items.length === 0) return;

    const liveItems = filterLiveBatchItems(items);
    if (liveItems.length === 0) return;
    if (liveItems.length === 1) {
      enqueueSingleBatchItem(liveItems[0]);
      return;
    }
    enqueueBatchGroup(liveItems, reqEpoch, reqEffectiveId);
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

    const provider = resolveEffectiveProvider();
    const canBatch = Boolean(
      provider &&
        typeof provider.translateBatch === 'function' &&
        Number(provider.maxBatchItems) > 1 &&
        clean.length < Number(provider.maxBatchChars || 3000)
    );

    if (canBatch) {
      const maxItems = Number(provider.maxBatchItems) || 8;
      const maxChars = Number(provider.maxBatchChars) || 3000;
      const windowMs = Number(provider.batchWindowMs);
      const effectiveWindowMs = Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : 25;

      if (
        pendingBatch.length > 0 &&
        (pendingBatchEpoch !== reqEpoch ||
          pendingBatchProviderId !== reqEffectiveId ||
          pendingBatch.length >= maxItems ||
          pendingBatchChars + clean.length > maxChars)
      ) {
        flushPendingBatch();
      }

      const upstreamCtrl = new AbortController();
      let resolveEntry;
      const promise = new Promise((resolve) => {
        resolveEntry = resolve;
      });
      const entry = {
        epoch: reqEpoch,
        ctrl: upstreamCtrl,
        waiters: 0,
        unabortable: false,
        promise,
      };
      const batchItem = {
        text,
        clean,
        cacheKey,
        reqEpoch,
        reqEffectiveId,
        entry,
        upstreamCtrl,
        upstreamSignal: upstreamCtrl.signal,
        resolveEntry,
        settled: false,
      };

      inflightMap.set(cacheKey, entry);
      if (pendingBatch.length === 0) {
        pendingBatchEpoch = reqEpoch;
        pendingBatchProviderId = reqEffectiveId;
      }
      pendingBatch.push(batchItem);
      pendingBatchChars += clean.length;

      if (pendingBatch.length >= maxItems || pendingBatchChars >= maxChars) {
        flushPendingBatch();
      } else if (!pendingBatchTimer) {
        pendingBatchTimer = setTimer(() => {
          pendingBatchTimer = null;
          flushPendingBatch();
        }, effectiveWindowMs);
      }

      return attachToSharedInflight(entry, signal, text);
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

      const activeProvider = resolveEffectiveProvider();
      if (!activeProvider) return text;

      const { protectedText, savedTokens } = protectIdentifiersInThoughtText(clean);
      let candidate = null;
      try {
        candidate = await invokeProviderWithFallback(activeProvider, clean, protectedText, savedTokens, upstreamSignal);
      } catch (err) {
        candidate = null;
        reportTranslationError(err, activeProvider.id, reqEpoch, reqEffectiveId);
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
        reportTranslationError(err, reqEffectiveId, reqEpoch, reqEffectiveId);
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

  async function translateTexts(texts, options = {}) {
    if (!Array.isArray(texts) || texts.length === 0) return [];
    return Promise.all(texts.map((item) => translateText(item, options)));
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
    translateTexts,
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
