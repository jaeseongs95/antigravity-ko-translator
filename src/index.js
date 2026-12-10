'use strict';

/**
 * Clean-Slate Composition Root for Antigravity Desktop & Remote Web Korean Thought & UI Translator (AddonManifest.v3).
 *
 * Security Invariant (World 998 & Remote Web Isolation — Extenra v5.0.0+):
 * - When executed inside Extenra (`AddonContextV3` present),
 *   the runtime instance is strictly closure-scoped: ZERO mutable globals (`window.__agyKoTranslator`
 *   / `window.__agyCreateKoTranslator`) are exposed on shared World 998 `window`, and settings come
 *   exclusively from `settingsBridge` / `ctx.storage`.
 * - Standalone browser/VM invocations without a host handle retain `window.__agyCreateKoTranslator`
 *   and `window.__agyKoTranslator` for isolated tests.
 */

const { HOST_SURFACE } = require('./core/enums');
const { createTranslatorRuntime } = require('./runtime/bootstrap');
const {
  STYLE_ID,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  buildMinimalOverlayCss,
  createAntigravityHostAdapter,
  createQuickSettingsUi,
  isAddonContextV3,
  extractV3Context,
  createHostAwareFetch,
  createHostCapabilityAdapter,
} = require('./adapters/antigravity/host-adapter');
const { createDefaultProviderBundle } = require('./adapters/translators/default-providers');
const { createUserscriptFetch } = require('./adapters/translators/gm-fetch');

const PLUGIN_VERSION = '5.0.2';

/**
 * Creates an Antigravity Korean translator runtime wired with host capability adapters and default providers.
 *
 * @param {Record<string, unknown>} [options={}]
 * @returns {Record<string, Function>}
 */
function createKoTranslator(options = {}) {
  const adaptedHostCap = createHostCapabilityAdapter(options.hostCapability || null);
  const baseFetch =
    typeof options.fetchFn === 'function' ? options.fetchFn : createUserscriptFetch();
  const effectiveFetch =
    typeof options.fetchFn === 'function'
      ? options.fetchFn
      : createHostAwareFetch({ hostCapability: adaptedHostCap, fallbackFetch: baseFetch });
  return createTranslatorRuntime({
    ...options,
    hostCapability: adaptedHostCap,
    fetchFn: effectiveFetch,
    hostAdapter: options.hostAdapter || createAntigravityHostAdapter(),
    providerBundle: options.providerBundle || createDefaultProviderBundle(),
  });
}

/**
 * Auto-mounts the Korean translator and Quick Settings UI inside a browser or Extenra Isolated World 998 scope.
 *
 * @param {(Window & typeof globalThis) | null} [globalScope]
 * @param {Record<string, unknown> | null} [hostCapabilityArg=null]
 * @returns {Record<string, Function> | null}
 */
function mountIfBrowser(globalScope, hostCapabilityArg = null) {
  const win = globalScope || (typeof window !== 'undefined' ? window : null);
  const doc = win && win.document ? win.document : typeof document !== 'undefined' ? document : null;
  if (!win || !doc) return null;

  const resolvedHostCap = createHostCapabilityAdapter(
    hostCapabilityArg && typeof hostCapabilityArg === 'object' ? hostCapabilityArg : null
  );
  const isHostManaged = Boolean(resolvedHostCap);
  const allowRemoteSubframe = Boolean(isHostManaged && resolvedHostCap.surface === HOST_SURFACE.REMOTE_WEB);

  // Never run inside non-top frames (e.g. Sidecar AUX_PANE iframes) unless explicitly mounted by caller or remote-web host-managed subframe.
  if (win.__AGY_KO_TRANSLATOR_AUTO_MOUNT__ === false) {
    if (!isHostManaged) {
      win.__agyCreateKoTranslator = createKoTranslator;
    }
    return null;
  }

  try {
    if (win.top && win.top !== win && !allowRemoteSubframe) {
      if (!isHostManaged) {
        win.__agyCreateKoTranslator = createKoTranslator;
      }
      return null;
    }
  } catch (_err) {
    if (!allowRemoteSubframe) {
      return null;
    }
  }

  // In standalone (non-host) mode, cleanly dispose any previous instance on hot reload.
  if (!isHostManaged && win.__agyKoTranslator && typeof win.__agyKoTranslator.dispose === 'function') {
    try {
      win.__agyKoTranslator.dispose();
    } catch (_err) {}
  }

  // Under Extenra AddonManifest.v3 host mode, ignore mutable window globals; settings come exclusively from addonHost.getSettings().
  const initialSettings =
    !isHostManaged &&
    win.__AGY_KO_TRANSLATOR_INITIAL_SETTINGS__ &&
    typeof win.__AGY_KO_TRANSLATOR_INITIAL_SETTINGS__ === 'object'
      ? win.__AGY_KO_TRANSLATOR_INITIAL_SETTINGS__
      : null;

  const effectiveFetch = createHostAwareFetch({
    hostCapability: resolvedHostCap,
    fallbackFetch: createUserscriptFetch(),
  });
  const instance = createKoTranslator({
    win,
    doc,
    settings: initialSettings,
    hostCapability: resolvedHostCap,
    version: PLUGIN_VERSION,
    fetchFn: effectiveFetch,
  });

  const quickSettingsUi = createQuickSettingsUi({
    win,
    doc,
    translator: instance,
    hostCapability: resolvedHostCap,
    fetchFn: effectiveFetch,
  });

  const origDispose = instance.dispose.bind(instance);
  instance.dispose = function disposeWithQuickSettingsUi() {
    try {
      quickSettingsUi.dispose();
    } catch (_err) {}
    return origDispose();
  };
  instance.openQuickSettings = () => quickSettingsUi.openModal();
  instance.closeQuickSettings = () => quickSettingsUi.closeModal();

  if (!isHostManaged) {
    win.__agyCreateKoTranslator = createKoTranslator;
    win.__agyKoTranslator = instance;
  }

  if (resolvedHostCap && typeof resolvedHostCap.onDispose === 'function') {
    try {
      resolvedHostCap.onDispose(() => {
        instance.dispose();
      });
    } catch (_err) {}
  }

  instance.start();
  quickSettingsUi.start();
  return instance;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  // Capture the per-plugin scoped capability handle supplied by Extenra's
  // `(function(addonHost){ ... })(__h)` wrapper when present.
  const detectedHostCap = typeof addonHost !== 'undefined' ? addonHost : null;
  mountIfBrowser(window, detectedHostCap);
}

module.exports = {
  PLUGIN_VERSION,
  STYLE_ID,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  buildMinimalOverlayCss,
  createTranslatorRuntime,
  createKoTranslator,
  createQuickSettingsUi,
  isAddonContextV3,
  extractV3Context,
  createHostAwareFetch,
  createHostCapabilityAdapter,
  mountIfBrowser,
};
