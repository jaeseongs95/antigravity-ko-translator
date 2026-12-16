'use strict';

/**
 * Clean-Slate Modular Composition Root for Antigravity Desktop & Remote Web
 * Korean Thought & UI Translator (Extenra v6.0.0+ / `AddonManifest.v4`).
 *
 * Security Invariant (World 998 & Remote Web Isolation):
 * - Extenra v6.0.0+ loads `src/` natively as a sealed multi-file CJS bundle and invokes
 *   `setup(ctx)` / `activate(ctx)` with the per-plugin `AddonContextV3` handle.
 * - Loading this module has ZERO top-level DOM/mount side effects; when activated inside
 *   Extenra (`AddonContextV3` present), the runtime instance is strictly closure-scoped with
 *   ZERO mutable globals (`window.__agyKoTranslator` / `window.__agyCreateKoTranslator`), and
 *   settings come exclusively from `settingsBridge` / `ctx.storage`.
 * - Explicit `mountIfBrowser(win, null)` calls without a host handle retain standalone globals
 *   for isolated browser/VM tests.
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

const PLUGIN_VERSION = '6.0.0';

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

function resolveDocumentFromV3Context(v3Ctx) {
  if (!v3Ctx || typeof v3Ctx !== 'object') return null;
  const ui = v3Ctx.ui && typeof v3Ctx.ui === 'object' ? v3Ctx.ui : null;
  if (ui && typeof ui.createStyleElementSafe === 'function') {
    try {
      const probe = ui.createStyleElementSafe('');
      if (probe && probe.ownerDocument) {
        return probe.ownerDocument;
      }
    } catch (_err) {}
  }
  return null;
}

function createHeadlessWindowShim(doc) {
  return {
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    setTimeout: typeof setTimeout === 'function' ? setTimeout.bind(globalThis) : undefined,
    clearTimeout: typeof clearTimeout === 'function' ? clearTimeout.bind(globalThis) : undefined,
    setInterval: typeof setInterval === 'function' ? setInterval.bind(globalThis) : undefined,
    clearInterval: typeof clearInterval === 'function' ? clearInterval.bind(globalThis) : undefined,
  };
}

function resolveBrowserPair(globalScope, hostCapabilityArg) {
  let win = globalScope || (typeof window !== 'undefined' ? window : null);
  let doc = win && win.document ? win.document : typeof document !== 'undefined' ? document : null;
  if (!doc) {
    const v3 = extractV3Context(hostCapabilityArg);
    doc = resolveDocumentFromV3Context(v3);
  }
  if (!win && doc) {
    win = doc.defaultView || createHeadlessWindowShim(doc);
  }
  return { win, doc };
}

/**
 * Mounts the Korean translator and Quick Settings UI inside a browser, Extenra Isolated World 998,
 * Remote Web, or SDK `createTestHost()` headless DOM scope.
 *
 * @param {(Window & typeof globalThis) | null} [globalScope]
 * @param {Record<string, unknown> | null} [hostCapabilityArg=null]
 * @returns {Record<string, Function> | null}
 */
function mountIfBrowser(globalScope, hostCapabilityArg = null) {
  const { win, doc } = resolveBrowserPair(globalScope, hostCapabilityArg);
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

  // Under Extenra AddonManifest.v4 host mode, ignore mutable window globals; settings come exclusively from settingsBridge / ctx.storage.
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

/**
 * Extenra v6.0.0+ `AddonManifest.v4` modular bundle activation entrypoint (`setup(ctx)` / `activate(ctx)`).
 * Rejects non-v3 / legacy host handles fail-closed (`null`).
 *
 * @param {Record<string, unknown>} ctx
 * @returns {Record<string, Function> | null}
 */
function setup(ctx) {
  if (!extractV3Context(ctx)) {
    return null;
  }
  const targetWin = typeof window !== 'undefined' ? window : null;
  return mountIfBrowser(targetWin, ctx);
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
  setup,
  activate: setup,
};
