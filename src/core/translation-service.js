'use strict';

const {
  PROVIDER_REGISTRY_EVENT,
  CANCELLATION_CODE,
} = require('./enums');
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

  const effectiveMaxCacheEntries =
    Number.isInteger(maxCacheEntries) && maxCacheEntries > 0 ? maxCacheEntries : 3000;
  const isExternalMemCache = sharedMemCache instanceof Map;
  const memCache = isExternalMemCache ? sharedMemCache : new Map();
  const inflightMap = new Map();
  const activeBatchControllers = new Set();
  const queue = new Set();
  const subscribers = new Set();
  const lruThreshold = Math.max(1, Math.floor(effectiveMaxCacheEntries / 2));
  const activeTaskTokens = new Set();
  let epochCounter = 0;
  let disposed = false;
  const settledBatchItems = new WeakSet();
  let saveCacheTimer = null;
  let pendingBatch = [];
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
      epoch: epochCounter,
      cacheSize: memCache.size,
    };
    for (const fn of Array.from(subscribers)) {
      try {
        fn(snap);
      } catch (_err) {
        // Isolate subscriber callback errors so remaining listeners still receive updates.
      }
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
      } catch (_err) {
        // Provider deactivation hooks are best-effort during provider switch.
      }
    }
    if (effChanged || forceBump) {
      bumpEpoch();
    }
    return effChanged;
  }

  const offRegistry =
    typeof registry.onChange === 'function'
      ? registry.onChange(({ type, id }) => {
          if (type === PROVIDER_REGISTRY_EVENT.REGISTER && pendingSavedCustomProviderId && id === pendingSavedCustomProviderId) {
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
      } catch {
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
    while (memCache.size > effectiveMaxCacheEntries) {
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
    const entries = [];
    for (const [k, v] of memCache.entries()) {
      if (isExternalMemCache && isInvalidCachedOrTranslatedText(v, k)) continue;
      entries.push([k, v]);
    }
    storage.setItem(cacheStorageKey, JSON.stringify(Object.fromEntries(entries)));
  }

  function scheduleSaveCache(writeEpoch) {
    enforceCacheBound();
    if (disposed || saveCacheTimer || writeEpoch !== epochCounter) return;
    saveCacheTimer = setTimer(() => {
      saveCacheTimer = null;
      if (!disposed && writeEpoch === epochCounter) {
        flushCache();
      }
    }, saveDebounceMs);
  }

  function collectValidCacheEntries(parsed) {
    let hasInvalid = false;
    const validEntries = [];
    const validKeys = [];
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v && !isInvalidCachedOrTranslatedText(v, k)) {
        validEntries.push([k, v]);
        validKeys.push(k);
      } else {
        hasInvalid = true;
      }
    }
    return { validEntries, validKeys, hasInvalid };
  }

  function findPrefixFragmentKeys(validKeys) {
    const sortedKeys =
      typeof validKeys.toSorted === 'function' ? validKeys.toSorted(compareLex) : validKeys.slice().sort(compareLex);
    const prefixFragments = new Set();
    let prev = null;
    for (const next of sortedKeys) {
      if (prev !== null && next.length > prev.length && next.startsWith(prev) && !/[.!?:)"'\]]$/.test(prev.trim())) {
        prefixFragments.add(prev);
      }
      prev = next;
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
      const { validEntries, validKeys, hasInvalid } = collectValidCacheEntries(parsed);
      const prefixFragments = findPrefixFragmentKeys(validKeys);
      let shouldFlush = hasInvalid;
      for (const [k, v] of validEntries) {
        if (prefixFragments.has(k)) {
          shouldFlush = true;
        } else {
          memCache.set(k, v);
        }
      }
      enforceCacheBound();
      if (shouldFlush) {
        flushCache();
      }
    } catch (_err) {
      // Corrupt persisted translation cache is ignored safely; fresh translations repopulate it.
    }
  }

  function abortActiveInflightEntries() {
    const activeEntries = Array.from(inflightMap.values());
    inflightMap.clear();
    for (const entry of activeEntries) {
      if (entry && entry.ctrl && typeof entry.ctrl.abort === 'function' && (!entry.ctrl.signal || !entry.ctrl.signal.aborted)) {
        try {
          entry.ctrl.abort();
        } catch (_err) {
          // Best-effort abort of inflight controller during epoch bump or disposal.
        }
      }
    }
    const batchCtrls = Array.from(activeBatchControllers);
    activeBatchControllers.clear();
    for (const ctrl of batchCtrls) {
      if (ctrl && typeof ctrl.abort === 'function' && (!ctrl.signal || !ctrl.signal.aborted)) {
        try {
          ctrl.abort();
        } catch (_err) {
          // Best-effort abort of batch controller during epoch bump or disposal.
        }
      }
    }
  }

  function bumpEpoch() {
    epochCounter += 1;
    clearPendingBatch();
    if (saveCacheTimer) {
      clearTimer(saveCacheTimer);
      saveCacheTimer = null;
    }
    abortActiveInflightEntries();
    return epochCounter;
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
    while (activeTaskTokens.size < maxConc && queue.size > 0) {
      const entry = queue.values().next().value;
      queue.delete(entry);
      if (!entry || entry.aborted) continue;
      if (entry.signal && entry.signal.aborted) {
        entry.aborted = true;
        entry.cleanupAbortListener();
        entry.reject(makeCancellationError(CANCELLATION_CODE.ABORTED));
        continue;
      }
      entry.started = true;
      entry.cleanupAbortListener();
      const taskToken = {};
      activeTaskTokens.add(taskToken);
      void Promise.resolve()
        .then(() => entry.fn())
        .then(
          (val) => entry.resolve(val),
          (err) => entry.reject(err)
        )
        .finally(() => {
          activeTaskTokens.delete(taskToken);
          drainQueue();
        });
    }
  }

  function enqueue(fn, { signal = null } = {}) {
    if (disposed) return Promise.reject(makeCancellationError(CANCELLATION_CODE.DISPOSED));
    if (signal && signal.aborted) return Promise.reject(makeCancellationError(CANCELLATION_CODE.ABORTED));
    return new Promise((resolve, reject) => {
      let onAbort = null;
      const cleanupAbortListener = () => {
        if (onAbort && signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbort);
          onAbort = null;
        }
      };
      const entry = { fn, resolve, reject, signal, started: false, aborted: false, cleanupAbortListener };
      if (signal && typeof signal.addEventListener === 'function') {
        onAbort = () => {
          onAbort = null;
          if (!entry.started && !entry.aborted) {
            entry.aborted = true;
            queue.delete(entry);
            reject(makeCancellationError(CANCELLATION_CODE.ABORTED));
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
      queue.add(entry);
      drainQueue();
    });
  }

  function makeCancellationError(reason = CANCELLATION_CODE.ABORTED) {
    const err = new Error(reason);
    err.name = 'AbortError';
    err.code = reason;
    err.__koAborted = true;
    return err;
  }

  function abortAllPending(reason = CANCELLATION_CODE.ABORTED) {
    clearPendingBatch();
    const pendingItems = Array.from(queue.values());
    queue.clear();
    for (const item of pendingItems) {
      if (!item || item.aborted) continue;
      item.aborted = true;
      item.cleanupAbortListener();
      try {
        item.reject(makeCancellationError(reason));
      } catch (_err) {
        // Rejection callback error must not interrupt aborting remaining queued entries.
      }
    }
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
    return '' + cached;
  }

  async function attachToSharedInflight({ entry, signal = null, fallbackText = '' }) {
    if (!signal) {
      entry.unabortable = true;
      return entry.promise;
    }
    if (signal.aborted) {
      return fallbackText;
    }
    const waiterToken = {};
    entry.waiters.add(waiterToken);
    let settled = false;
    let onAbort = null;
    const abortPromise = new Promise((resolve) => {
      onAbort = () => {
        if (settled) return;
        settled = true;
        entry.waiters.delete(waiterToken);
        if (!entry.unabortable && entry.waiters.size === 0 && !entry.ctrl.signal.aborted) {
          entry.ctrl.abort();
        }
        resolve('' + fallbackText);
      };
      if (typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    try {
      const val = await Promise.race([
        entry.promise.catch(() => fallbackText),
        abortPromise,
      ]);
      settled = true;
      return '' + (val === undefined || val === null ? '' : val);
    } finally {
      settled = true;
      if (onAbort && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }

  function settleBatchItem({ item, value }) {
    if (settledBatchItems.has(item)) return;
    settledBatchItems.add(item);
    if (inflightMap.get(item.cacheKey) === item.entry) {
      inflightMap.delete(item.cacheKey);
    }
    item.resolveEntry('' + value);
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
    pendingBatchEpoch = null;
    pendingBatchProviderId = null;
    return { items, reqEpoch, reqEffectiveId };
  }

  function clearPendingBatch() {
    const { items } = batchOps.resetPendingBatchBuffer();
    for (const item of items) {
      if (item && item.upstreamCtrl && typeof item.upstreamCtrl.abort === 'function' && (!item.upstreamSignal || !item.upstreamSignal.aborted)) {
        try {
          item.upstreamCtrl.abort();
        } catch (_err) {
          // Best-effort abort of buffered batch item during epoch bump or disposal.
        }
      }
      settleBatchItem({ item, value: item.text });
    }
  }

  function isRequestContextStale(reqEpoch, reqEffectiveId) {
    return disposed || epochCounter !== reqEpoch || getEffectiveProviderId() !== reqEffectiveId;
  }

  function filterLiveBatchItems({ items }) {
    const live = [];
    for (const it of items) {
      if (it.upstreamSignal.aborted || isRequestContextStale(it.reqEpoch, it.reqEffectiveId)) {
        settleBatchItem({ item: it, value: it.text });
        continue;
      }
      const cached = getCachedSync(it.clean);
      if (cached !== null) {
        settleBatchItem({ item: it, value: cached });
        continue;
      }
      live.push(it);
    }
    return live;
  }

  function reportTranslationError({ err, providerId, reqEpoch, reqEffectiveId }) {
    if (
      disposed ||
      !err ||
      err.__koAborted === true ||
      err.code === CANCELLATION_CODE.ABORTED ||
      err.code === CANCELLATION_CODE.DISPOSED ||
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
    } catch (_err) {
      // Isolate user/host error reporter failures so translation queue processing continues.
    }
  }

  function cacheAndSettleIfValid({ item, candidate }) {
    if (item.upstreamSignal.aborted) {
      settleBatchItem({ item, value: item.text });
      return true;
    }
    if (candidate && candidate !== item.clean && !isInvalidCachedOrTranslatedText(candidate, item.clean)) {
      if (!isRequestContextStale(item.reqEpoch, item.reqEffectiveId)) {
        memCache.set(item.cacheKey, '' + candidate);
        scheduleSaveCache(item.reqEpoch);
      }
      settleBatchItem({ item, value: candidate });
      return true;
    }
    return false;
  }

  async function invokeProviderWithFallback({ provider, cleanText, protectedText, savedTokens, signal = null }) {
    const rawOut = await provider.translate(protectedText, {
      signal: signal || undefined,
      sourceLang: 'en',
      targetLang: 'ko',
      cleanText,
      protectedText,
      savedTokens,
    });
    if (!rawOut || typeof rawOut !== 'string') return null;
    return '' + restoreIdentifiersInThoughtText(rawOut, savedTokens);
  }

  async function runSingleItemTranslation({ item, provider, signal = null }) {
    if (!provider || (signal && signal.aborted) || item.upstreamSignal.aborted || isRequestContextStale(item.reqEpoch, item.reqEffectiveId)) {
      settleBatchItem({ item, value: item.text });
      return;
    }
    const recheck = getCachedSync(item.clean);
    if (recheck !== null) {
      settleBatchItem({ item, value: recheck });
      return;
    }
    const { protectedText, savedTokens } = protectIdentifiersInThoughtText(item.clean);
    let candidate = null;
    try {
      candidate = await batchOps.invokeProviderWithFallback({
        provider,
        cleanText: item.clean,
        protectedText,
        savedTokens,
        signal,
      });
    } catch (err) {
      candidate = null;
      reportTranslationError({ err, providerId: provider.id, reqEpoch: item.reqEpoch, reqEffectiveId: item.reqEffectiveId });
    }
    if (!cacheAndSettleIfValid({ item, candidate })) {
      settleBatchItem({ item, value: item.text });
    }
  }

  function enqueueSingleBatchItem({ item }) {
    batchOps
      .enqueue(
        async () => {
          await batchOps.runSingleItemTranslation({
            item,
            provider: resolveEffectiveProvider(),
            signal: item.upstreamSignal,
          });
        },
        { signal: item.upstreamSignal }
      )
      .catch((err) => {
        reportTranslationError({ err, providerId: item.reqEffectiveId, reqEpoch: item.reqEpoch, reqEffectiveId: item.reqEffectiveId });
      })
      .finally(() => {
        settleBatchItem({ item, value: item.text });
      });
  }

  function enqueueBatchGroup({ items, reqEpoch, reqEffectiveId }) {
    const batchCtrl = new AbortController();
    activeBatchControllers.add(batchCtrl);
    const cleanups = [];
    const checkAllAborted = () => {
      if (!batchCtrl.signal.aborted && items.every((it) => settledBatchItems.has(it) || it.upstreamSignal.aborted)) {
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
    let fallbackItemsToSchedule = [];

    batchOps
      .enqueue(
        async () => {
      if (batchCtrl.signal.aborted || isRequestContextStale(reqEpoch, reqEffectiveId)) return;
      const provider = resolveEffectiveProvider();
      if (!provider) return;

      const active = batchOps.filterLiveBatchItems({ items });
      checkAllAborted();
      if (active.length === 0) return;
      if (active.length === 1) {
        await batchOps.runSingleItemTranslation({
          item: active[0],
          provider,
          signal: active[0].upstreamSignal,
        });
        return;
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
          reportTranslationError({ err, providerId: provider.id, reqEpoch, reqEffectiveId });
          return;
        }
      }

      if (disposed || batchCtrl.signal.aborted) return;

      const fallbackItems = [];
      if (Array.isArray(rawResults) && rawResults.length === prepared.length) {
        const rawIter = rawResults.values();
        for (const entry of prepared) {
          const rawOut = rawIter.next().value;
          const candidate =
            typeof rawOut === 'string' && rawOut ? restoreIdentifiersInThoughtText(rawOut, entry.savedTokens) : null;
          if (!cacheAndSettleIfValid({ item: entry.item, candidate })) {
            fallbackItems.push(entry.item);
          }
        }
      } else {
        for (const p of prepared) {
          if (!p.item.upstreamSignal.aborted) {
            fallbackItems.push(p.item);
          }
        }
      }

      // Store fallback items in closure so they are scheduled via enqueueSingleBatchItem() after this batch slot
      // finishes, enforcing global maxConcurrency without deadlocking occupied slots.
      fallbackItemsToSchedule = fallbackItems;
        },
        { signal: batchCtrl.signal }
      )
      .then(() => {
        const fallbackItems = fallbackItemsToSchedule;
        fallbackItemsToSchedule = [];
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
          enqueueSingleBatchItem({ item });
        }
      })
      .catch((err) => {
        reportTranslationError({ err, providerId: reqEffectiveId, reqEpoch, reqEffectiveId });
      })
      .finally(() => {
        activeBatchControllers.delete(batchCtrl);
        for (const off of cleanups) {
          try {
            off();
          } catch (_err) {
            // Best-effort abort listener cleanup after batch completion.
          }
        }
        for (const it of items) {
          if (!handedOffFallbackItems.has(it)) {
            settleBatchItem({ item: it, value: it.text });
          }
        }
      });
  }

  const batchOps = {
    enqueue,
    attachToSharedInflight,
    resetPendingBatchBuffer,
    filterLiveBatchItems,
    invokeProviderWithFallback,
    runSingleItemTranslation,
    enqueueSingleBatchItem,
    enqueueBatchGroup,
  };

  function flushPendingBatch() {
    const { items, reqEpoch, reqEffectiveId } = batchOps.resetPendingBatchBuffer();
    if (items.length === 0) return;

    const liveItems = batchOps.filterLiveBatchItems({ items });
    if (liveItems.length === 0) return;
    if (liveItems.length === 1) {
      batchOps.enqueueSingleBatchItem({ item: liveItems[0] });
      return;
    }
    batchOps.enqueueBatchGroup({ items: liveItems, reqEpoch, reqEffectiveId });
  }

  async function translateText(text, options = {}) {
    if (typeof text !== 'string') return '';
    const clean = text.trim();
    if (!clean || isAlreadyKoreanOrNonEnglish(clean)) return text;

    const cachedHit = getCachedSync(clean);
    if (cachedHit !== null) return cachedHit;

    const reqEpoch = epochCounter;
    const reqEffectiveId = getEffectiveProviderId();
    if (!reqEffectiveId) return text;
    const cacheKey = makeCacheKey(reqEffectiveId, clean);

    const signal = options && options.signal ? options.signal : null;
    if (signal && signal.aborted) return text;

    const existingInflight = inflightMap.get(cacheKey);
    if (existingInflight && existingInflight.epoch === reqEpoch && !existingInflight.ctrl.signal.aborted) {
      return batchOps.attachToSharedInflight({ entry: existingInflight, signal, fallbackText: text });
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

      const currentBatchChars = pendingBatch.reduce((acc, it) => acc + it.clean.length, 0);
      if (
        pendingBatch.length > 0 &&
        (pendingBatchEpoch !== reqEpoch ||
          pendingBatchProviderId !== reqEffectiveId ||
          pendingBatch.length >= maxItems ||
          currentBatchChars + clean.length > maxChars)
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
        waiters: new Set(),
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
      };

      inflightMap.set(cacheKey, entry);
      if (pendingBatch.length === 0) {
        pendingBatchEpoch = reqEpoch;
        pendingBatchProviderId = reqEffectiveId;
      }
      pendingBatch.push(batchItem);
      const pendingBatchChars = pendingBatch.reduce((acc, it) => acc + it.clean.length, 0);

      if (pendingBatch.length >= maxItems || pendingBatchChars >= maxChars) {
        flushPendingBatch();
      } else if (!pendingBatchTimer) {
        pendingBatchTimer = setTimer(() => {
          pendingBatchTimer = null;
          flushPendingBatch();
        }, effectiveWindowMs);
      }

      return batchOps.attachToSharedInflight({ entry, signal, fallbackText: text });
    }

    const upstreamCtrl = new AbortController();
    const upstreamSignal = upstreamCtrl.signal;
    const entry = {
      epoch: reqEpoch,
      ctrl: upstreamCtrl,
      waiters: new Set(),
      unabortable: false,
      promise: null,
    };

    entry.promise = batchOps
      .enqueue(
        async () => {
      if (disposed || upstreamSignal.aborted) return text;
      if (epochCounter !== reqEpoch || getEffectiveProviderId() !== reqEffectiveId) {
        return text;
      }
      const recheck = getCachedSync(clean);
      if (recheck !== null) return recheck;

      const activeProvider = resolveEffectiveProvider();
      if (!activeProvider) return text;

      const { protectedText, savedTokens } = protectIdentifiersInThoughtText(clean);
      let candidate = null;
      try {
        candidate = await batchOps.invokeProviderWithFallback({
          provider: activeProvider,
          cleanText: clean,
          protectedText,
          savedTokens,
          signal: upstreamSignal,
        });
      } catch (err) {
        candidate = null;
        reportTranslationError({ err, providerId: activeProvider.id, reqEpoch, reqEffectiveId });
      }

      if (upstreamSignal.aborted) return text;
      if (candidate && candidate !== clean && !isInvalidCachedOrTranslatedText(candidate, clean)) {
        if (!disposed && epochCounter === reqEpoch && getEffectiveProviderId() === reqEffectiveId) {
          memCache.set(cacheKey, '' + candidate);
          scheduleSaveCache(reqEpoch);
        }
        return '' + candidate;
      }
      return text;
        },
        { signal: upstreamSignal }
      )
      .catch((err) => {
        reportTranslationError({ err, providerId: reqEffectiveId, reqEpoch, reqEffectiveId });
        return text;
      })
      .finally(() => {
        if (inflightMap.get(cacheKey) === entry) {
          inflightMap.delete(cacheKey);
        }
      });

    inflightMap.set(cacheKey, entry);
    return batchOps.attachToSharedInflight({ entry, signal, fallbackText: text });
  }

  async function translateTexts(texts, options = {}) {
    if (!Array.isArray(texts) || texts.length === 0) return [];
    const signal = options && options.signal ? options.signal : null;
    return Promise.all(texts.map((item) => translateText(item, { signal })));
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
      } catch (_err) {
        // Provider deactivation hook error is isolated during disposal.
      }
    }
    disposed = true;
    offRegistry();
    abortAllPending(CANCELLATION_CODE.DISPOSED);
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
    getEpoch: () => epochCounter,
    getMemCache: () => memCache,
    subscribe,
    dispose,
  };
}

module.exports = Object.freeze({
  createTranslationService,
});
