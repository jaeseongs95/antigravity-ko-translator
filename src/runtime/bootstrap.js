'use strict';

const { SNAPSHOT_STATUS, UI_THEME, HOST_SURFACE, DANGEROUS_PROTO_KEYS, hasOwn } = require('../core/enums');

/**
 * Vendor-Neutral Pure Read-Only DOM Overlay Runtime Bootstrap (AddonManifest.v4).
 *
 * Exports `createTranslatorRuntime({ win, doc, hostAdapter, providerBundle, hostCapability, settings, version, fetchFn, onStatus })`
 * -> `{ start(), updateSettings(next), registerCustomProvider(spec), unregisterCustomProvider(id), dispose(), getStatus(), scanAll() }`.
 *
 * Security & DIP Invariants:
 * - Zero concrete host/vendor or translator-provider imports.
 * - Zero `localStorage` authority over security-sensitive settings (`enabled`, toggles,
 *   `provider`, `llmConfig`, `customProviders`): `storage` is used strictly for the translation text cache.
 * - Under `hostCapability` with `settingsBridge` (`getSettings` / `onSettingsChange`), missing or
 *   corrupted host snapshots fail CLOSED (`enabled: false`, `provider: null`).
 * - Respects `hostCapability.isElementInsideIgnored(el)` across Shadow DOM boundaries.
 */

const { createDisposableRegistry } = require('../core/disposable-registry');
const providerRegistryMod = require('../core/provider-registry');
const translationServiceMod = require('../core/translation-service');
const {
  isAllowedDiagnosticCode,
  sanitizeErrorLocal,
  isPlainRecordObject,
  hasDangerousProtoKey,
  findForbiddenSecretKey,
  findForbiddenSecretKeyDeep,
  findForbiddenSecretHeaderKey,
  hasForbiddenSecretUrlParam,
} = require('../core/secret-redactor');
const { createObserverScheduler } = require('./observer-scheduler');

function resolveBooleanOption(overrideVal, fallback) {
  if (typeof overrideVal === 'boolean') return overrideVal;
  return Boolean(fallback);
}

/**
 * Canonicalizes a provider ID using an optional alias map while blocking prototype-pollution keys.
 *
 * @param {string} rawId
 * @param {Record<string, string>} [aliasMap={}]
 * @returns {string | null}
 */
function canonicalizeProviderId(rawId, aliasMap = {}) {
  return providerRegistryMod.normalizeProviderId(rawId, aliasMap);
}

function unwrapHostSettingsSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return {
      ok: false,
      enabled: false,
      settingsMissing: true,
      settingsCorrupted: false,
      reason: 'ERR_SETTINGS_FILE_MISSING',
      data: null,
    };
  }
  if (
    snapshot.status === SNAPSHOT_STATUS.OK &&
    snapshot.data &&
    typeof snapshot.data === 'object' &&
    !Array.isArray(snapshot.data)
  ) {
    return {
      ok: true,
      enabled: snapshot.data.enabled !== false,
      settingsMissing: false,
      settingsCorrupted: false,
      reason: null,
      data: snapshot.data,
    };
  }
  if (snapshot.status === SNAPSHOT_STATUS.MISSING) {
    return {
      ok: false,
      enabled: false,
      settingsMissing: true,
      settingsCorrupted: false,
      reason: snapshot.reason || 'ERR_SETTINGS_FILE_MISSING',
      data: null,
    };
  }
  return {
    ok: false,
    enabled: false,
    settingsMissing: false,
    settingsCorrupted: true,
    reason: snapshot.reason || 'SETTINGS_FILE_CORRUPTED',
    data: null,
  };
}

/**
 * Creates the vendor-neutral read-only DOM overlay translation runtime.
 *
 * @param {{ win?: Window & typeof globalThis | null, doc?: Document | null, hostAdapter?: Record<string, unknown> | null, providerBundle?: Record<string, unknown> | null, hostCapability?: Record<string, unknown> | null, settings?: Record<string, unknown> | null, version?: string, fetchFn?: Function | null, onStatus?: ((status: Record<string, unknown>) => void) | null }} [options]
 * @returns {Record<string, Function>}
 */
function createTranslatorRuntime({
  win = typeof window !== 'undefined' ? window : null,
  doc = null,
  hostAdapter = null,
  providerBundle = null,
  hostCapability = null,
  settings = null,
  version = '6.1.0',
  fetchFn = null,
  onStatus = null,
} = {}) {
  const targetWin = win;
  const targetDoc = doc || (targetWin && targetWin.document) || null;
  if (!targetWin || !targetDoc) {
    throw new Error('createTranslatorRuntime requires valid window and document objects');
  }
  if (!hostAdapter || typeof hostAdapter !== 'object') {
    throw new Error('createTranslatorRuntime requires a hostAdapter port');
  }
  if (!providerBundle || typeof providerBundle !== 'object') {
    throw new Error('createTranslatorRuntime requires a providerBundle port');
  }

  const effectiveFetch =
    typeof fetchFn === 'function'
      ? fetchFn
      : typeof targetWin.fetch === 'function'
        ? (url, init) => targetWin.fetch(url, init)
        : typeof fetch === 'function'
          ? (url, init) => fetch(url, init)
          : null;

  const storageKeys = hostAdapter.storageKeys || {};
  const defaultProviderId = providerBundle.defaultProviderId || 'default';
  const defaultLlmConfig = providerBundle.defaultLlmConfig || {};
  const defaultCloudApiConfig = providerBundle.defaultCloudApiConfig || {};
  const aliasMap = providerBundle.aliasMap || {};
  const builtinProviderIds = new Set(
    Array.isArray(providerBundle.builtinProviderIds) ? providerBundle.builtinProviderIds : [defaultProviderId]
  );

  const hasHostSettingsBridge = Boolean(
    hostCapability && typeof hostCapability.getSettings === 'function'
  );

  let effectiveInitialSettings = settings;
  let initialBridgeError = null;
  let initialSettingsFailClosed = false;

  if (effectiveInitialSettings === null && hasHostSettingsBridge) {
    let rawSnap = null;
    try {
      rawSnap = hostCapability.getSettings();
    } catch {
      rawSnap = { status: SNAPSHOT_STATUS.ERROR, reason: 'ERR_SETTINGS_BRIDGE_READ_FAILED', data: null };
    }
    const unwrapped = unwrapHostSettingsSnapshot(rawSnap);
    if (unwrapped.ok) {
      effectiveInitialSettings = unwrapped.data;
    } else if (
      unwrapped.settingsMissing &&
      typeof hostAdapter.resolveUninitializedSettings === 'function'
    ) {
      const adapterDefaults = hostAdapter.resolveUninitializedSettings(hostCapability);
      if (adapterDefaults && typeof adapterDefaults === 'object' && !Array.isArray(adapterDefaults)) {
        effectiveInitialSettings = adapterDefaults;
      } else {
        effectiveInitialSettings = {
          enabled: false,
          settingsCorrupted: unwrapped.settingsCorrupted,
          settingsMissing: unwrapped.settingsMissing,
        };
        initialSettingsFailClosed = true;
        initialBridgeError = unwrapped.reason;
      }
    } else {
      effectiveInitialSettings = {
        enabled: false,
        settingsCorrupted: unwrapped.settingsCorrupted,
        settingsMissing: unwrapped.settingsMissing,
      };
      initialSettingsFailClosed = true;
      initialBridgeError = unwrapped.reason;
    }
  }

  const hostLifecycle =
    hostCapability && hostCapability.lifecycle && typeof hostCapability.lifecycle === 'object'
      ? hostCapability.lifecycle
      : null;
  const hostStorage =
    hostCapability && hostCapability.hostStorage && typeof hostCapability.hostStorage === 'object'
      ? hostCapability.hostStorage
      : null;
  const managedSetTimer =
    hostLifecycle && typeof hostLifecycle.setTimeout === 'function'
      ? hostLifecycle.setTimeout
      : typeof targetWin.setTimeout === 'function'
        ? (fn, ms) =>
            targetWin.setTimeout(() => {
              if (typeof fn === 'function') fn();
            }, ms)
        : (fn, ms) =>
            setTimeout(() => {
              if (typeof fn === 'function') fn();
            }, ms);
  const managedClearTimer =
    hostLifecycle && typeof hostLifecycle.clearTimeout === 'function'
      ? hostLifecycle.clearTimeout
      : typeof targetWin.clearTimeout === 'function'
        ? (id) => targetWin.clearTimeout(id)
        : (id) => clearTimeout(id);
  const managedSetInterval =
    hostLifecycle && typeof hostLifecycle.setInterval === 'function'
      ? hostLifecycle.setInterval
      : null;
  const managedClearInterval =
    hostLifecycle && typeof hostLifecycle.clearInterval === 'function'
      ? hostLifecycle.clearInterval
      : null;
  const managedAddListener =
    hostLifecycle && typeof hostLifecycle.addManagedListener === 'function'
      ? hostLifecycle.addManagedListener
      : null;
  const hostLifecycleSignal =
    hostLifecycle && hostLifecycle.signal && typeof hostLifecycle.signal === 'object'
      ? hostLifecycle.signal
      : null;

  let translationService = null;
  const storage = hostAdapter.createStoragePort({
    targetWin,
    initialSettings: effectiveInitialSettings,
    hostStorage,
    onCacheHydrated: () => {
      if (!disposed && translationService && typeof translationService.hydrateCache === 'function') {
        translationService.hydrateCache();
      }
    },
  });
  const initCfg = storage.getInitialSettings() || {};
  const settingsCorrupted = initCfg.settingsCorrupted === true;
  const settingsMissing = initCfg.settingsMissing === true;
  const rawInitialProvider =
    initCfg.provider !== undefined && initCfg.provider !== null ? initCfg.provider : null;
  const nonStringInitialProvider =
    rawInitialProvider !== null && typeof rawInitialProvider !== 'string';
  const trimmedInitialProvider = typeof rawInitialProvider === 'string' ? rawInitialProvider.trim() : '';
  const missingBridgeProvider =
    hasHostSettingsBridge &&
    settings === null &&
    !settingsCorrupted &&
    !settingsMissing &&
    !initialSettingsFailClosed &&
    !nonStringInitialProvider &&
    trimmedInitialProvider === '';
  const resolvedInitialProvider =
    !nonStringInitialProvider && trimmedInitialProvider !== ''
      ? canonicalizeProviderId(trimmedInitialProvider, aliasMap)
      : defaultProviderId;
  const invalidInitialProvider =
    !settingsCorrupted &&
    !settingsMissing &&
    !initialSettingsFailClosed &&
    !missingBridgeProvider &&
    (nonStringInitialProvider || (trimmedInitialProvider !== '' && !resolvedInitialProvider));
  const failClosed =
    settingsCorrupted ||
    settingsMissing ||
    initialSettingsFailClosed ||
    missingBridgeProvider ||
    invalidInitialProvider;

  const LLM_CONFIG_KEYS = Object.freeze(['baseUrl', 'model', 'apiFormat', 'allowRemoteHttps', 'timeoutMs']);
  const CLOUD_API_CONFIG_KEYS = Object.freeze(['preset', 'baseUrl', 'model', 'timeoutMs']);

  function pickKnownConfigFields(defaultsObj, currentObj, incomingObj, fallbackKeys) {
    const out = { ...defaultsObj };
    const defaultKeys = Object.keys(defaultsObj);
    const allowedKeys = defaultKeys.length > 0 ? defaultKeys : fallbackKeys;
    if (currentObj && typeof currentObj === 'object' && !Array.isArray(currentObj)) {
      for (const k of allowedKeys) {
        if (hasOwn(currentObj, k) && currentObj[k] !== undefined) out[k] = currentObj[k];
      }
    }
    if (incomingObj && typeof incomingObj === 'object' && !Array.isArray(incomingObj)) {
      for (const k of allowedKeys) {
        if (hasOwn(incomingObj, k) && incomingObj[k] !== undefined) out[k] = incomingObj[k];
      }
    }
    return out;
  }

  let state = {
    enabled: failClosed ? false : initCfg.enabled !== false,
    translateThinking: resolveBooleanOption(initCfg.translateThinking, true),
    showThinking: resolveBooleanOption(initCfg.showThinking, true),
    translateStaticUi: resolveBooleanOption(initCfg.translateStaticUi, true),
    provider: failClosed ? null : resolvedInitialProvider,
    llmConfig: pickKnownConfigFields(defaultLlmConfig, null, initCfg.llmConfig, LLM_CONFIG_KEYS),
    cloudApiConfig: pickKnownConfigFields(defaultCloudApiConfig, null, initCfg.cloudApiConfig, CLOUD_API_CONFIG_KEYS),
    customProviders: Array.isArray(initCfg.customProviders) ? initCfg.customProviders.slice() : [],
  };

  let started = false;
  let runtimeActive = false;
  let disposed = false;
  let failClosedFlag = failClosed;
  let settingsCorruptedFlag = settingsCorrupted;
  let settingsMissingFlag = settingsMissing;
  let scanError = null;
  let customProviderError = null;
  let translationError = initialBridgeError
    ? initialBridgeError
    : settingsCorrupted
      ? 'SETTINGS_FILE_CORRUPTED'
      : settingsMissing
        ? 'ERR_SETTINGS_FILE_MISSING'
        : missingBridgeProvider
          ? 'MISSING_PROVIDER_ID'
          : invalidInitialProvider
            ? 'INVALID_PROVIDER_ID'
            : null;

  const disposables = createDisposableRegistry();
  const statusListeners = new Set();
  const catalog = hostAdapter.createDictionaryCatalog();
  const providerRegistry = providerRegistryMod.createProviderRegistry({ aliasMap });
  const customProviderSpecFingerprints = new Map();
  const imperativeCustomProviders = new Map();
  const llmConfigSubscribers = new Set();
  const cloudApiConfigSubscribers = new Set();

  function notifyLlmConfigSubscribers() {
    for (const fn of Array.from(llmConfigSubscribers)) {
      try {
        fn(state.llmConfig);
      } catch {
        // Isolate throwing config subscriber from sibling listeners
      }
    }
  }

  function notifyCloudApiConfigSubscribers() {
    for (const fn of Array.from(cloudApiConfigSubscribers)) {
      try {
        fn(state.cloudApiConfig);
      } catch {
        // Isolate throwing config subscriber from sibling listeners
      }
    }
  }

  const llmConfigPort = {
    getLlmConfig: () => state.llmConfig,
    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      llmConfigSubscribers.add(fn);
      return () => llmConfigSubscribers.delete(fn);
    },
  };

  const cloudApiConfigPort = {
    getCloudApiConfig: () => state.cloudApiConfig,
    subscribe(fn) {
      if (typeof fn !== 'function') return () => {};
      cloudApiConfigSubscribers.add(fn);
      return () => cloudApiConfigSubscribers.delete(fn);
    },
  };

  const builtinProviders =
    typeof providerBundle.createBuiltinProviders === 'function'
      ? providerBundle.createBuiltinProviders({
          fetchFn: effectiveFetch,
          llmConfigPort,
          cloudApiConfigPort,
        })
      : [];
  for (const provider of builtinProviders) {
    const registered = providerRegistry.registerProvider(provider);
    if (registered && registered.id) {
      builtinProviderIds.add(registered.id);
      providerRegistry.protectProvider(registered.id);
    }
  }

  const registeredDeclarativeIds = new Set();

  function assertCustomProviderIdAllowed(rawId) {
    const normId = providerRegistry.normalizeId(rawId);
    const rawTrimmed = typeof rawId === 'string' ? rawId.trim().toLowerCase() : '';
    const isAliasedKey = Boolean(rawTrimmed && hasOwn(aliasMap, rawTrimmed));
    if (!normId || builtinProviderIds.has(normId) || isAliasedKey) {
      throw new RangeError(`Custom provider id "${String(rawId)}" conflicts with built-in provider`);
    }
    return normId;
  }

  function buildCustomProviderFingerprint(spec) {
    if (!spec || typeof spec !== 'object') return '';
    return `${spec.endpointUrl || ''}|${spec.responsePath || ''}|${spec.timeoutMs || ''}|${JSON.stringify(spec.headers || null)}|${JSON.stringify(spec.bodyTemplate || null)}`;
  }

  function syncDeclarativeCustomProviders(hostList) {
    customProviderError = null;
    const validDeclarativeSpecs = [];
    if (typeof providerBundle.createCustomProvider !== 'function') {
      return validDeclarativeSpecs;
    }
    const nextIds = new Set();
    const mergedById = new Map();
    for (const [id, spec] of imperativeCustomProviders.entries()) {
      mergedById.set(id, { spec, isImperative: true });
    }
    for (const spec of Array.isArray(hostList) ? hostList : []) {
      if (spec && typeof spec === 'object' && spec.id) {
        mergedById.set(String(spec.id).trim().toLowerCase(), { spec, isImperative: false });
      } else if (spec !== undefined) {
        customProviderError = 'custom-provider(invalid): CustomProviderSpec must have a valid id';
      }
    }
    for (const { spec, isImperative } of mergedById.values()) {
      try {
        assertCustomProviderIdAllowed(spec.id);
        const provider = providerBundle.createCustomProvider(spec, { fetchFn: effectiveFetch });
        const canonicalId = assertCustomProviderIdAllowed(provider && provider.id);
        const cleanSpec = provider.spec ? { ...provider.spec } : { ...spec, id: canonicalId };
        providerRegistry.registerProvider(provider);
        customProviderSpecFingerprints.set(canonicalId, buildCustomProviderFingerprint(cleanSpec));
        nextIds.add(canonicalId);
        if (!isImperative) {
          validDeclarativeSpecs.push(cleanSpec);
        }
      } catch (err) {
        customProviderError = `custom-provider(${spec.id}): ${err && err.message ? err.message : String(err)}`;
      }
    }
    for (const oldId of Array.from(registeredDeclarativeIds)) {
      if (!nextIds.has(oldId)) {
        if (!builtinProviderIds.has(oldId)) {
          providerRegistry.unregisterProvider(oldId);
        }
        customProviderSpecFingerprints.delete(oldId);
        registeredDeclarativeIds.delete(oldId);
      }
    }
    for (const id of nextIds) {
      registeredDeclarativeIds.add(id);
    }
    return validDeclarativeSpecs;
  }
  if (typeof providerBundle.createCustomProvider === 'function') {
    state.customProviders = syncDeclarativeCustomProviders(state.customProviders);
  }

  translationService = translationServiceMod.createTranslationService({
    registry: providerRegistry,
    storage,
    defaultProviderId,
    providerStorageKey: null, // Strictly forbid localStorage authority over provider selection
    cacheStorageKey: storageKeys.cache,
    setTimer: managedSetTimer,
    clearTimer: managedClearTimer,
    getProviderCacheVariant: (pid) => {
      if (typeof providerBundle.getProviderCacheVariant === 'function') {
        const builtinVariant = providerBundle.getProviderCacheVariant(pid, state.llmConfig, state.cloudApiConfig);
        if (builtinVariant) return builtinVariant;
      }
      return customProviderSpecFingerprints.get(pid) || '';
    },
    onTranslationError: (err, pid) => {
      if (disposed) return;
      translationError = `${pid}: ${err && err.message ? err.message : String(err)}`;
      emitStatus();
    },
  });
  if (state.provider) {
    translationService.syncDesiredProviderFromExternal(state.provider);
  }
  disposables.register(() => translationService.dispose());
  if (storage && typeof storage.dispose === 'function') {
    disposables.register(() => storage.dispose());
  }

  const hostNoTranslateSelector =
    hostCapability && typeof hostCapability.getNoTranslateSelector === 'function'
      ? hostCapability.getNoTranslateSelector()
      : null;

  const isHostIgnoredElement =
    hostCapability && typeof hostCapability.isElementInsideIgnored === 'function'
      ? (el) => {
          try {
            return Boolean(hostCapability.isElementInsideIgnored(el));
          } catch (_err) {
            // Fail-closed: if host ignore boundary throws, treat element as ignored to protect host DOM.
            return true;
          }
        }
      : null;

  const queryHostAnchor =
    hostCapability && typeof hostCapability.queryAnchor === 'function'
      ? (anchorKey) => {
          try {
            return hostCapability.queryAnchor(anchorKey);
          } catch {
            return null;
          }
        }
      : null;

  const observeHostMutations =
    hostCapability && typeof hostCapability.observeMutations === 'function'
      ? (root, cb, opts) => hostCapability.observeMutations(root, cb, opts)
      : null;

  const uiLocalizer = hostAdapter.createUiLocalizer({
    targetDoc,
    catalog,
    translationService,
    extraExcludedSelector: hostNoTranslateSelector,
    isHostIgnoredElement,
    queryAnchor: queryHostAnchor,
    isDisposed: () => disposed,
  });

  const triggerController = hostAdapter.createTriggerController({
    targetDoc,
    targetWin,
    catalog,
    extraExcludedSelector: hostNoTranslateSelector,
    isHostIgnoredElement,
    addManagedListener: managedAddListener,
    getShowThinkingEnabled: () => state.showThinking,
    isDisposed: () => disposed,
  });

  const thinkingTranslator = hostAdapter.createThinkingTranslator({
    targetDoc,
    catalog,
    translationService,
    triggerController,
    extraExcludedSelector: hostNoTranslateSelector,
    isHostIgnoredElement,
    getTranslateThinkingEnabled: () => state.enabled && state.translateThinking,
    isDisposed: () => disposed,
    setTimer: managedSetTimer,
    clearTimer: managedClearTimer,
  });

  let scheduler = null;
  let cachedOverlayCss = null;
  let hostStyleInjected = false;

  function emitStatus() {
    if (typeof onStatus !== 'function' && statusListeners.size === 0) return;
    const snap = getStatus();
    if (typeof onStatus === 'function') {
      try {
        onStatus(snap);
      } catch {
        // Isolate throwing external status callback
      }
    }
    for (const fn of Array.from(statusListeners)) {
      try {
        fn(snap);
      } catch {
        // Isolate throwing status subscriber from sibling listeners
      }
    }
  }

  function subscribeStatus(fn) {
    if (typeof fn !== 'function') return () => {};
    statusListeners.add(fn);
    return () => {
      statusListeners.delete(fn);
    };
  }

  const hostThemeFacade =
    hostCapability && hostCapability.theme && typeof hostCapability.theme.getMode === 'function'
      ? hostCapability.theme
      : null;
  let activeThemeMode = hostThemeFacade
    ? hostThemeFacade.getMode() === UI_THEME.LIGHT
      ? UI_THEME.LIGHT
      : UI_THEME.DARK
    : UI_THEME.DARK;

  function redactRuntimeError(raw) {
    if (!raw) return null;
    if (hostCapability && hostCapability.security && typeof hostCapability.security.sanitizeError === 'function') {
      try {
        const diag = hostCapability.security.sanitizeError(raw, { fallbackCode: 'ERR_UNKNOWN' });
        if (diag && typeof diag.code === 'string' && isAllowedDiagnosticCode(diag.code)) {
          return diag.code;
        }
      } catch {
        // Fall back to local error redactor when host sanitizer throws
      }
    }
    return sanitizeErrorLocal(raw, { fallbackCode: 'ERR_UNKNOWN' }).code;
  }

  function ensureStyleElement(forceRefresh = false) {
    if (disposed || !targetDoc || !hostAdapter.styleId) return;
    if (cachedOverlayCss === null || forceRefresh) {
      cachedOverlayCss =
        typeof hostAdapter.buildOverlayCss === 'function' ? hostAdapter.buildOverlayCss(activeThemeMode) : '';
    }
    if (!cachedOverlayCss) return;
    if (hostCapability && typeof hostCapability.injectStyle === 'function') {
      if (!hostStyleInjected || forceRefresh) {
        hostCapability.injectStyle(hostAdapter.styleId, cachedOverlayCss);
        hostStyleInjected = true;
      }
      return;
    }
    const existing = targetDoc.getElementById && targetDoc.getElementById(hostAdapter.styleId);
    if (existing) {
      if (forceRefresh) {
        existing.textContent = cachedOverlayCss;
      }
      return;
    }
    const styleParent = targetDoc.head || targetDoc.documentElement;
    if (!styleParent || typeof targetDoc.createElement !== 'function') return;
    const styleEl = targetDoc.createElement('style');
    styleEl.id = hostAdapter.styleId;
    styleEl.textContent = cachedOverlayCss;
    styleParent.appendChild(styleEl);
  }

  function restoreThoughtBlocks() {
    if (typeof thinkingTranslator.restoreAll === 'function') {
      thinkingTranslator.restoreAll();
    } else if (typeof thinkingTranslator.restoreOriginalBlocks === 'function') {
      thinkingTranslator.restoreOriginalBlocks();
    }
  }

  function scanAll(activeObserver = null) {
    if (disposed || !state.enabled) return;
    try {
      ensureStyleElement();
      triggerController.scanTriggerButtonsSync(false);
      if (state.translateThinking) {
        thinkingTranslator.scanThoughtBlocks({ skipTriggerScan: true });
      } else {
        restoreThoughtBlocks();
      }
      if (state.translateStaticUi) {
        const root = targetDoc.body || targetDoc.documentElement;
        if (root) {
          uiLocalizer.localizeStaticUiInRoot(root, activeObserver || (scheduler ? scheduler.getObserver() : null));
        }
      } else {
        uiLocalizer.restoreAllMutatedNodes();
      }
      if (scheduler && typeof scheduler.takeRecords === 'function') {
        scheduler.takeRecords();
      }
      scanError = null;
    } catch (err) {
      scanError = err && err.message ? err.message : String(err);
      emitStatus();
    }
  }

  function activateRuntime() {
    if (disposed || runtimeActive || !state.enabled) return;
    runtimeActive = true;
    ensureStyleElement();
    triggerController.attachListeners();
    if (!scheduler) {
      scheduler = createObserverScheduler({
        targetWin,
        targetDoc,
        disposables,
        uiLocalizer,
        triggerController,
        thinkingTranslator,
        selectors: hostAdapter.selectors || null,
        isHostIgnoredElement,
        observeMutations: observeHostMutations,
        whenDomReady: hostLifecycle && hostLifecycle.whenDomReady ? hostLifecycle.whenDomReady : null,
        queryAnchor: queryHostAnchor,
        isVisible: hostLifecycle && hostLifecycle.isVisible ? hostLifecycle.isVisible : null,
        onVisibilityChange:
          hostLifecycle && hostLifecycle.onVisibilityChange ? hostLifecycle.onVisibilityChange : null,
        setTimeoutFn: managedSetTimer,
        clearTimeoutFn: managedClearTimer,
        setIntervalFn: managedSetInterval,
        clearIntervalFn: managedClearInterval,
        addManagedListener: managedAddListener,
        isEnabled: () => !disposed && state.enabled,
        isTranslateThinkingEnabled: () => state.translateThinking,
        isTranslateStaticUiEnabled: () => state.translateStaticUi,
        onEnsureStyle: ensureStyleElement,
        onScanAll: scanAll,
        onError: (err) => {
          if (disposed) return;
          scanError = err && err.message ? err.message : String(err);
          emitStatus();
        },
        periodicIntervalMs: 2500,
      });
      disposables.register(() => {
        if (scheduler) {
          scheduler.dispose();
          scheduler = null;
        }
      });
    }
    scheduler.start();
  }

  function deactivateRuntime() {
    if (!runtimeActive) return;
    runtimeActive = false;
    if (scheduler) {
      scheduler.stop();
    }
    triggerController.detachListeners();
    restoreThoughtBlocks();
    uiLocalizer.restoreAllMutatedNodes();
    triggerController.restoreTriggerButtons();
  }

  function applyFailClosed(reason, { corrupted = false, missing = false } = {}) {
    failClosedFlag = true;
    settingsCorruptedFlag = Boolean(corrupted);
    settingsMissingFlag = Boolean(missing);
    state.enabled = false;
    state.provider = null;
    translationError = reason || 'SETTINGS_FILE_CORRUPTED';
    deactivateRuntime();
    emitStatus();
  }

  function applyHostSettingsSnapshot(snapshot) {
    if (disposed) return;
    const unwrapped = unwrapHostSettingsSnapshot(snapshot);
    if (!unwrapped.ok) {
      applyFailClosed(unwrapped.reason, {
        corrupted: unwrapped.settingsCorrupted,
        missing: unwrapped.settingsMissing,
      });
      return;
    }
    const data = unwrapped.data;
    if (data.provider === undefined || data.provider === null) {
      applyFailClosed('MISSING_PROVIDER_ID', { corrupted: true });
      return;
    }
    if (typeof data.provider !== 'string') {
      applyFailClosed('INVALID_PROVIDER_ID', { corrupted: true });
      return;
    }
    const rawProv = data.provider.trim();
    if (!rawProv) {
      applyFailClosed('MISSING_PROVIDER_ID', { corrupted: true });
      return;
    }
    if (!canonicalizeProviderId(rawProv, aliasMap)) {
      applyFailClosed('INVALID_PROVIDER_ID', { corrupted: true });
      return;
    }
    failClosedFlag = false;
    settingsCorruptedFlag = false;
    settingsMissingFlag = false;
    translationError = null;
    updateSettings({
      enabled: data.enabled !== false,
      translateThinking: resolveBooleanOption(data.translateThinking, true),
      showThinking: resolveBooleanOption(data.showThinking, true),
      translateStaticUi: resolveBooleanOption(data.translateStaticUi, true),
      llmConfig: pickKnownConfigFields(defaultLlmConfig, null, data.llmConfig, LLM_CONFIG_KEYS),
      cloudApiConfig: pickKnownConfigFields(defaultCloudApiConfig, null, data.cloudApiConfig, CLOUD_API_CONFIG_KEYS),
      customProviders: Array.isArray(data.customProviders) ? data.customProviders : [],
      provider: rawProv,
    });
  }

  if (hostCapability && typeof hostCapability.onSettingsChange === 'function') {
    try {
      const unsubscribeSettings = hostCapability.onSettingsChange((snap) => {
        applyHostSettingsSnapshot(snap);
      });
      if (typeof unsubscribeSettings === 'function') {
        disposables.register(unsubscribeSettings);
      }
    } catch {
      applyFailClosed('ERR_SETTINGS_BRIDGE_READ_FAILED', { corrupted: false });
    }
  }

  if (hostLifecycleSignal && typeof hostLifecycleSignal.addEventListener === 'function') {
    const onLifecycleAbort = () => {
      if (disposed) return;
      translationService.abortAllPending('HOST_LIFECYCLE_ABORTED');
      dispose();
    };
    try {
      hostLifecycleSignal.addEventListener('abort', onLifecycleAbort, { once: true });
      disposables.register(() => {
        if (typeof hostLifecycleSignal.removeEventListener === 'function') {
          try {
            hostLifecycleSignal.removeEventListener('abort', onLifecycleAbort);
          } catch {
            // Best-effort abort listener cleanup
          }
        }
      });
    } catch {
      scanError = 'ERR_LIFECYCLE_ABORT_SUBSCRIBE_FAILED';
    }
  }

  function start() {
    if (disposed) {
      throw new Error('Cannot start a disposed translator runtime instance');
    }
    if (hostLifecycleSignal && hostLifecycleSignal.aborted) {
      translationService.abortAllPending('HOST_LIFECYCLE_ABORTED');
      dispose();
      return getStatus();
    }
    if (started) return getStatus();
    started = true;
    disposables.register(() => triggerController.detachListeners());

    if (hostThemeFacade && typeof hostThemeFacade.onDidChange === 'function') {
      try {
        const unsubTheme = hostThemeFacade.onDidChange((snap) => {
          if (disposed) return;
          const nextMode = snap && snap.mode === UI_THEME.LIGHT ? UI_THEME.LIGHT : UI_THEME.DARK;
          if (nextMode !== activeThemeMode) {
            activeThemeMode = nextMode;
            if (runtimeActive) {
              ensureStyleElement(true);
            }
          }
        });
        if (typeof unsubTheme === 'function') {
          disposables.register(unsubTheme);
        }
      } catch {
        scanError = 'ERR_THEME_SUBSCRIBE_FAILED';
      }
    }

    if (state.enabled) {
      activateRuntime();
    }
    emitStatus();
    return getStatus();
  }

  function updateSettings(next = {}) {
    if (disposed || !next || typeof next !== 'object') return getStatus();

    if (next.settingsCorrupted === true || next.settingsMissing === true) {
      applyFailClosed(next.settingsCorrupted ? 'SETTINGS_FILE_CORRUPTED' : 'ERR_SETTINGS_FILE_MISSING', {
        corrupted: next.settingsCorrupted === true,
        missing: next.settingsMissing === true,
      });
      return getStatus();
    }

    const prevProvider = state.provider;
    const prevEnabled = state.enabled;
    const prevTranslateThinking = state.translateThinking;
    const prevTranslateStaticUi = state.translateStaticUi;
    const getConfigSig = (cfg) =>
      typeof providerBundle.getRuntimeConfigSignature === 'function'
        ? providerBundle.getRuntimeConfigSignature(cfg)
        : JSON.stringify(cfg || null);
    const getCloudSig = (cfg) =>
      typeof providerBundle.getCloudApiConfigSignature === 'function'
        ? providerBundle.getCloudApiConfigSignature(cfg)
        : JSON.stringify(cfg || null);
    const prevLlmSig = getConfigSig(state.llmConfig);
    const prevCloudSig = getCloudSig(state.cloudApiConfig);

    if (typeof next.enabled === 'boolean') state.enabled = next.enabled;
    if (typeof next.translateThinking === 'boolean') {
      state.translateThinking = next.translateThinking;
    }
    if (typeof next.showThinking === 'boolean') {
      state.showThinking = next.showThinking;
    }
    if (typeof next.translateStaticUi === 'boolean') {
      state.translateStaticUi = next.translateStaticUi;
    }
    if (next.llmConfig && typeof next.llmConfig === 'object' && !Array.isArray(next.llmConfig)) {
      state.llmConfig = pickKnownConfigFields(defaultLlmConfig, state.llmConfig, next.llmConfig, LLM_CONFIG_KEYS);
    }
    if (next.cloudApiConfig && typeof next.cloudApiConfig === 'object' && !Array.isArray(next.cloudApiConfig)) {
      state.cloudApiConfig = pickKnownConfigFields(
        defaultCloudApiConfig,
        state.cloudApiConfig,
        next.cloudApiConfig,
        CLOUD_API_CONFIG_KEYS
      );
    }
    const nextLlmSig = getConfigSig(state.llmConfig);
    const nextCloudSig = getCloudSig(state.cloudApiConfig);
    const llmConfigChanged = nextLlmSig !== prevLlmSig;
    const cloudConfigChanged = nextCloudSig !== prevCloudSig;
    if (llmConfigChanged) {
      notifyLlmConfigSubscribers();
    }
    if (cloudConfigChanged) {
      notifyCloudApiConfigSubscribers();
    }
    let customProvidersChanged = false;
    if (Array.isArray(next.customProviders)) {
      const prevCustomSig = JSON.stringify(state.customProviders || []);
      const syncedCustom =
        typeof providerBundle.createCustomProvider === 'function'
          ? syncDeclarativeCustomProviders(next.customProviders)
          : next.customProviders;
      const nextCustomSig = JSON.stringify(syncedCustom || []);
      state.customProviders = syncedCustom;
      customProvidersChanged = nextCustomSig !== prevCustomSig;
      if (state.provider && !providerRegistry.hasProvider(state.provider)) {
        translationService.syncDesiredProviderFromExternal(state.provider);
      }
    }
    if (typeof next.provider === 'string' && next.provider.trim()) {
      const candidate = canonicalizeProviderId(next.provider, aliasMap);
      if (candidate) {
        state.provider = candidate;
        failClosedFlag = false;
        settingsCorruptedFlag = false;
        settingsMissingFlag = false;
        translationError = null;
        if (providerRegistry.hasProvider(candidate)) {
          translationService.setProvider(candidate, { persist: false });
        } else {
          translationService.syncDesiredProviderFromExternal(candidate);
        }
      } else {
        applyFailClosed('INVALID_PROVIDER_ID', { corrupted: true });
        return getStatus();
      }
    }

    if (next.clearCache === true) {
      translationService.clearCache();
    }

    if (!state.enabled && prevEnabled) {
      deactivateRuntime();
    } else if (state.enabled && started) {
      if (!runtimeActive) {
        activateRuntime();
      } else {
        const toggleChanged =
          state.translateThinking !== prevTranslateThinking || state.translateStaticUi !== prevTranslateStaticUi;
        const needsRetranslate =
          state.provider !== prevProvider ||
          next.clearCache === true ||
          customProvidersChanged ||
          ((llmConfigChanged || cloudConfigChanged) &&
            (typeof providerBundle.shouldRetranslateOnConfigChange === 'function'
              ? providerBundle.shouldRetranslateOnConfigChange(state.provider)
              : true));
        if (toggleChanged) {
          scanAll();
        }
        if (needsRetranslate) {
          translationService.bumpEpoch();
          thinkingTranslator.retranslateVisibleThoughts(false);
        } else if (!toggleChanged) {
          triggerController.scanTriggerButtonsSync(false);
        }
      }
    }

    emitStatus();
    return getStatus();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    started = false;
    const disposeErrors = disposables.disposeAll(true);
    if (Array.isArray(disposeErrors) && disposeErrors.length > 0 && !scanError && !customProviderError && !translationError) {
      translationError = 'ERR_DISPOSE_CLEANUP_FAILED';
    }
    restoreThoughtBlocks();
    uiLocalizer.restoreAllMutatedNodes();
    triggerController.restoreTriggerButtons();
    if (hostAdapter.styleId && hostCapability && typeof hostCapability.removeStyle === 'function') {
      try {
        hostCapability.removeStyle(hostAdapter.styleId);
      } catch (_err) {
        // Best-effort host style teardown during dispose
      }
    }
    hostStyleInjected = false;
    const styleEl = hostAdapter.styleId && targetDoc.getElementById && targetDoc.getElementById(hostAdapter.styleId);
    if (styleEl && typeof styleEl.remove === 'function') {
      styleEl.remove();
    }
    emitStatus();
    statusListeners.clear();
    llmConfigSubscribers.clear();
    cloudApiConfigSubscribers.clear();
  }

  function getStatus() {
    return {
      version,
      hostId:
        (hostCapability && typeof hostCapability.hostProfileId === 'string' && hostCapability.hostProfileId) ||
        (hostCapability && typeof hostCapability.surface === 'string' && hostCapability.surface) ||
        hostAdapter.id ||
        HOST_SURFACE.UNKNOWN,
      started,
      disposed,
      enabled: state.enabled,
      translateThinking: state.translateThinking,
      showThinking: state.showThinking,
      translateStaticUi: state.translateStaticUi,
      provider: state.provider,
      availableProviders: providerRegistry.listProviderIds(),
      cacheSize: translationService.getCacheSize(),
      lastError: redactRuntimeError(scanError || customProviderError || translationError),
    };
  }

  function getConfigSnapshot() {
    return {
      schemaVersion: 1,
      enabled: state.enabled,
      translateThinking: state.translateThinking,
      showThinking: state.showThinking,
      translateStaticUi: state.translateStaticUi,
      provider: state.provider,
      defaultProviderId,
      builtinProviderIds: Array.from(builtinProviderIds),
      availableProviders: providerRegistry.listProviderIds(),
      llmConfig: { ...defaultLlmConfig, ...state.llmConfig },
      cloudApiConfig: { ...defaultCloudApiConfig, ...state.cloudApiConfig },
      customProviders: state.customProviders.map((cp) => (cp && typeof cp === 'object' ? { ...cp } : cp)),
      cacheSize: translationService.getCacheSize(),
      failClosed: failClosedFlag,
      settingsCorrupted: settingsCorruptedFlag,
      settingsMissing: settingsMissingFlag,
      lastError: redactRuntimeError(scanError || customProviderError || translationError),
      hasHostSettingsBridge,
      canSaveSettings: Boolean(
        !hasHostSettingsBridge || (hostCapability && typeof hostCapability.saveSettings === 'function')
      ),
    };
  }

  function retranslateNow(clearCache = false) {
    if (disposed) return getStatus();
    if (clearCache) {
      translationService.clearCache();
    }
    if (state.enabled && started) {
      if (!runtimeActive) {
        activateRuntime();
      } else {
        translationService.bumpEpoch();
        thinkingTranslator.retranslateVisibleThoughts(false);
        scanAll();
      }
    }
    emitStatus();
    return getStatus();
  }

  function validateSaveSettingsCustomProviderItem(item) {
    if (!isPlainRecordObject(item)) return 'INVALID_CUSTOM_PROVIDER_SPEC';
    if (findForbiddenSecretKey(item)) return 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER';
    if (findForbiddenSecretKeyDeep(item.bodyTemplate)) return 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY';
    if (item.allowRemoteHttps !== undefined && typeof item.allowRemoteHttps !== 'boolean') {
      return 'INVALID_ALLOW_REMOTE_HTTPS';
    }
    if (item.headers !== undefined && !isPlainRecordObject(item.headers)) {
      return 'INVALID_CUSTOM_PROVIDER_SPEC';
    }
    if (findForbiddenSecretHeaderKey(item.headers)) return 'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS';
    if (findForbiddenSecretKeyDeep(item)) return 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER';
    const rawEp = item.endpointUrl !== undefined ? item.endpointUrl : item.url;
    if (typeof rawEp === 'string' && hasForbiddenSecretUrlParam(rawEp)) {
      return 'FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS';
    }
    return null;
  }

  function validateSaveSettingsCustomProviders(list) {
    if (!Array.isArray(list)) return 'INVALID_CUSTOM_PROVIDERS_LIST';
    for (const item of list) {
      const err = validateSaveSettingsCustomProviderItem(item);
      if (err) return err;
    }
    return null;
  }

  function validateSaveSettingsSubConfig(
    rawCfg,
    invalidCode,
    secretFieldCode,
    secretQueryCode,
    checkAllowRemoteHttps = false
  ) {
    if (rawCfg === undefined) return null;
    if (!rawCfg || typeof rawCfg !== 'object' || Array.isArray(rawCfg)) return invalidCode;
    if (findForbiddenSecretKeyDeep(rawCfg)) return secretFieldCode;
    if (checkAllowRemoteHttps && rawCfg.allowRemoteHttps !== undefined && typeof rawCfg.allowRemoteHttps !== 'boolean') {
      return 'INVALID_ALLOW_REMOTE_HTTPS';
    }
    if (typeof rawCfg.baseUrl === 'string' && hasForbiddenSecretUrlParam(rawCfg.baseUrl)) return secretQueryCode;
    return null;
  }

  function validateSaveSettingsPatch(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return 'INVALID_SETTINGS_PATCH';
    if (hasDangerousProtoKey(patch)) return 'ERR_UNSAFE_JSON_PROTO_KEY';
    if (findForbiddenSecretKey(patch)) return 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS';
    if (patch.schemaVersion !== undefined && patch.schemaVersion !== 1) return 'UNSUPPORTED_SETTINGS_SCHEMA_VERSION';
    for (const boolKey of ['enabled', 'translateThinking', 'showThinking', 'translateStaticUi']) {
      if (patch[boolKey] !== undefined && typeof patch[boolKey] !== 'boolean') {
        return `INVALID_BOOLEAN_SETTING:${boolKey}`;
      }
    }
    const llmErr = validateSaveSettingsSubConfig(
      patch.llmConfig,
      'INVALID_LLM_CONFIG',
      'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG',
      'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL',
      true
    );
    if (llmErr) return llmErr;
    const cloudErr = validateSaveSettingsSubConfig(
      patch.cloudApiConfig,
      'INVALID_CLOUD_API_CONFIG',
      'FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG',
      'ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN'
    );
    if (cloudErr) return cloudErr;
    const customErr = patch.customProviders !== undefined ? validateSaveSettingsCustomProviders(patch.customProviders) : null;
    if (customErr) return customErr;
    if (findForbiddenSecretKeyDeep(patch)) return 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS';
    return null;
  }

  async function saveSettings(patch = {}) {
    if (disposed) {
      return { ok: false, persisted: false, reason: 'ERR_INSTANCE_DISPOSED', status: getStatus() };
    }
    const patchError = validateSaveSettingsPatch(patch);
    if (patchError) {
      return { ok: false, persisted: false, reason: patchError, status: getStatus() };
    }
    const candidateProviderRaw =
      patch.provider !== undefined ? patch.provider : state.provider || defaultProviderId;
    const resolvedProvider =
      typeof candidateProviderRaw === 'string' && candidateProviderRaw.trim()
        ? canonicalizeProviderId(candidateProviderRaw, aliasMap)
        : null;
    if (!resolvedProvider) {
      return {
        ok: false,
        persisted: false,
        reason: 'INVALID_PROVIDER_ID',
        status: getStatus(),
      };
    }

    const pickByKeys = (src, keys) => {
      const out = {};
      if (!src || typeof src !== 'object') return out;
      for (const k of keys) {
        if (hasOwn(src, k) && src[k] !== undefined) out[k] = src[k];
      }
      return out;
    };
    const nextLlmConfig =
      patch.llmConfig !== undefined
        ? { ...defaultLlmConfig, ...pickByKeys(state.llmConfig, LLM_CONFIG_KEYS), ...pickByKeys(patch.llmConfig, LLM_CONFIG_KEYS) }
        : { ...defaultLlmConfig, ...pickByKeys(state.llmConfig, LLM_CONFIG_KEYS) };

    const nextCloudApiConfig =
      patch.cloudApiConfig !== undefined
        ? {
            ...defaultCloudApiConfig,
            ...pickByKeys(state.cloudApiConfig, CLOUD_API_CONFIG_KEYS),
            ...pickByKeys(patch.cloudApiConfig, CLOUD_API_CONFIG_KEYS),
          }
        : { ...defaultCloudApiConfig, ...pickByKeys(state.cloudApiConfig, CLOUD_API_CONFIG_KEYS) };

    const nextSettings = {
      schemaVersion: 1,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : failClosedFlag ? true : state.enabled,
      translateThinking:
        typeof patch.translateThinking === 'boolean' ? patch.translateThinking : state.translateThinking,
      showThinking: typeof patch.showThinking === 'boolean' ? patch.showThinking : state.showThinking,
      translateStaticUi:
        typeof patch.translateStaticUi === 'boolean' ? patch.translateStaticUi : state.translateStaticUi,
      provider: resolvedProvider,
      llmConfig: nextLlmConfig,
      cloudApiConfig: nextCloudApiConfig,
      customProviders: Array.isArray(patch.customProviders)
        ? patch.customProviders.slice()
        : state.customProviders.slice(),
    };

    if (hasHostSettingsBridge) {
      if (!hostCapability || typeof hostCapability.saveSettings !== 'function') {
        return { ok: false, persisted: false, reason: 'ERR_HOST_SAVE_UNSUPPORTED', status: getStatus() };
      }
      let res;
      try {
        res = await hostCapability.saveSettings(nextSettings);
      } catch (err) {
        return {
          ok: false,
          persisted: false,
          reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_SETTINGS_SAVE_FAILED' }).code,
          status: getStatus(),
        };
      }
      if (!res || res.ok !== true) {
        return {
          ok: false,
          persisted: false,
          reason: sanitizeErrorLocal(res && res.reason ? res.reason : res, {
            fallbackCode: 'ERR_SETTINGS_SAVE_FAILED',
          }).code,
          status: getStatus(),
        };
      }
      if (res.snapshot && typeof res.snapshot === 'object') {
        applyHostSettingsSnapshot(res.snapshot);
      } else {
        applyHostSettingsSnapshot({ status: SNAPSHOT_STATUS.OK, data: nextSettings });
      }
      return { ok: true, persisted: true, reason: null, status: getStatus() };
    }

    failClosedFlag = false;
    settingsCorruptedFlag = false;
    settingsMissingFlag = false;
    translationError = null;
    updateSettings(nextSettings);
    return { ok: true, persisted: false, reason: null, status: getStatus() };
  }

  function registerCustomProvider(spec) {
    if (disposed) throw new Error('Cannot register custom provider on disposed instance');
    if (typeof providerBundle.createCustomProvider !== 'function') {
      throw new Error('Active providerBundle does not support custom providers');
    }
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new TypeError('CustomProviderSpec must be an object');
    }
    assertCustomProviderIdAllowed(spec.id);
    const provider = providerBundle.createCustomProvider(spec, { fetchFn: effectiveFetch });
    const canonicalId = assertCustomProviderIdAllowed(provider && provider.id);
    const normalizedSpec = provider.spec ? { ...provider.spec } : { ...spec, id: canonicalId };
    imperativeCustomProviders.set(canonicalId, normalizedSpec);
    providerRegistry.registerProvider(provider);
    customProviderSpecFingerprints.set(canonicalId, buildCustomProviderFingerprint(normalizedSpec));
    translationService.bumpEpoch();
    if (started && runtimeActive && state.enabled && state.provider === canonicalId) {
      thinkingTranslator.retranslateVisibleThoughts(false);
    }
    emitStatus();
    return canonicalId;
  }

  function unregisterCustomProvider(rawId) {
    const normId = providerRegistry.normalizeId(rawId);
    if (!normId || builtinProviderIds.has(normId)) return false;
    const removed = providerRegistry.unregisterProvider(normId);
    imperativeCustomProviders.delete(normId);
    registeredDeclarativeIds.delete(normId);
    customProviderSpecFingerprints.delete(normId);
    if (removed) {
      translationService.bumpEpoch();
      if (state.provider === normId && started && runtimeActive && state.enabled) {
        restoreThoughtBlocks();
      }
    }
    emitStatus();
    return removed;
  }

  return {
    start,
    updateSettings,
    saveSettings,
    retranslateNow,
    subscribeStatus,
    getConfigSnapshot,
    registerCustomProvider,
    unregisterCustomProvider,
    dispose,
    getStatus,
    scanAll,
  };
}

module.exports = Object.freeze({
  canonicalizeProviderId,
  createTranslatorRuntime,
});
