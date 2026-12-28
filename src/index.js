'use strict';

/**
 * Clean-Slate Modular Composition Root for Antigravity Desktop & Remote Web
 * Korean Thought & UI Translator (Extenra v6.1.0+ / `AddonManifest.v4`).
 *
 * Security Invariant (World 998 & Remote Web Isolation):
 * - Extenra v6.1.0+ loads `src/` natively as a sealed multi-file CJS bundle and invokes
 *   `setup(ctx)` / `activate(ctx)` with the per-plugin `AddonContextV3` handle.
 * - Loading this module has ZERO top-level DOM/mount side effects; when activated inside
 *   Extenra (`AddonContextV3` present), the runtime instance is strictly closure-scoped with
 *   ZERO mutable globals (`window.__agyKoTranslator` / `window.__agyCreateKoTranslator`), and
 *   settings come exclusively from `settingsBridge` / `ctx.storage`.
 * - Explicit `mountIfBrowser(win, null)` calls without a host handle retain standalone globals
 *   for isolated browser/VM tests.
 */

const { HOST_SURFACE } = require('./core/enums');
const { sanitizeErrorLocal } = require('./core/secret-redactor');
const bootstrapMod = require('./runtime/bootstrap');
const hostAdapterMod = require('./adapters/antigravity/host-adapter');
const {
  STYLE_ID,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  buildMinimalOverlayCss,
  isAddonContextV3,
  extractV3Context,
} = hostAdapterMod;
const defaultProvidersMod = require('./adapters/translators/default-providers');
const gmFetchMod = require('./adapters/translators/gm-fetch');

const PLUGIN_VERSION = '6.1.0';

/**
 * Creates an Antigravity Korean translator runtime wired with host capability adapters and default providers.
 *
 * @param {Record<string, unknown>} [options={}]
 * @returns {Record<string, Function>}
 */
function createKoTranslator(options = {}) {
  const adaptedHostCap = hostAdapterMod.createHostCapabilityAdapter(options.hostCapability || null);
  const baseFetch =
    typeof options.fetchFn === 'function' ? options.fetchFn : gmFetchMod.createUserscriptFetch();
  const effectiveFetch =
    typeof options.fetchFn === 'function'
      ? options.fetchFn
      : hostAdapterMod.createHostAwareFetch({ hostCapability: adaptedHostCap, fallbackFetch: baseFetch });
  return bootstrapMod.createTranslatorRuntime({
    ...options,
    hostCapability: adaptedHostCap,
    fetchFn: effectiveFetch,
    hostAdapter: options.hostAdapter || hostAdapterMod.createAntigravityHostAdapter(),
    providerBundle: options.providerBundle || defaultProvidersMod.createDefaultProviderBundle(),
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
    } catch (_err) {
      // Headless or disposed UI handle cannot supply an ownerDocument probe.
    }
  }
  return null;
}

function createHeadlessWindowShim(doc) {
  return {
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    setTimeout: typeof setTimeout === 'function' ? (fn, ms) => setTimeout(() => fn(), ms) : undefined,
    clearTimeout: typeof clearTimeout === 'function' ? (id) => clearTimeout(id) : undefined,
    setInterval: typeof setInterval === 'function' ? (fn, ms) => setInterval(() => fn(), ms) : undefined,
    clearInterval: typeof clearInterval === 'function' ? (id) => clearInterval(id) : undefined,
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

function createMountedTranslatorInstance({ win, doc, initialSettings, resolvedHostCap }) {
  const effectiveFetch = hostAdapterMod.createHostAwareFetch({
    hostCapability: resolvedHostCap,
    fallbackFetch: gmFetchMod.createUserscriptFetch(),
  });
  const instance = createKoTranslator({
    win,
    doc,
    settings: initialSettings,
    hostCapability: resolvedHostCap,
    version: PLUGIN_VERSION,
    fetchFn: effectiveFetch,
  });

  const quickSettingsUi = hostAdapterMod.createQuickSettingsUi({
    win,
    doc,
    translator: instance,
    hostCapability: resolvedHostCap,
    fetchFn: effectiveFetch,
  });

  const origDispose = instance.dispose;
  instance.dispose = function disposeWithQuickSettingsUi() {
    let uiDisposeErr = null;
    try {
      quickSettingsUi.dispose();
    } catch (err) {
      uiDisposeErr = err;
    }
    const res = origDispose();
    if (uiDisposeErr) {
      throw uiDisposeErr;
    }
    return res;
  };
  instance.openQuickSettings = () => quickSettingsUi.openModal();
  instance.closeQuickSettings = () => quickSettingsUi.closeModal();

  try {
    if (resolvedHostCap && typeof resolvedHostCap.onDispose === 'function') {
      try {
        resolvedHostCap.onDispose(() => {
          instance.dispose();
        });
      } catch (disposeRegErr) {
        // Isolate host onDispose registration errors so mount remains resilient.
        void sanitizeErrorLocal(disposeRegErr, { fallbackCode: 'ERR_LIFECYCLE_DISPOSE_REG_FAILED' });
      }
    }
    instance.start();
    quickSettingsUi.start();
  } catch (startErr) {
    try {
      quickSettingsUi.dispose();
    } catch (_uiErr) {
      // Preserve primary initialization error while still cleaning up runtime instance below.
    }
    try {
      origDispose();
    } catch (_instErr) {
      // Preserve primary initialization error during rollback cleanup.
    }
    throw startErr;
  }
  return instance;
}

function isBlockedInNonTopFrame(win, allowRemoteSubframe) {
  try {
    if (win.top && win.top !== win && !allowRemoteSubframe) {
      return true;
    }
  } catch {
    if (!allowRemoteSubframe) {
      return true;
    }
  }
  return false;
}

function writeStandaloneGlobal(globalScope, prop, value) {
  if (globalScope && typeof globalScope === 'object') {
    if (prop === 'factory') globalScope.__agyCreateKoTranslator = value;
    else globalScope.__agyKoTranslator = value;
    return;
  }
  if (typeof window !== 'undefined' && window) {
    if (prop === 'factory') window.__agyCreateKoTranslator = value;
    else window.__agyKoTranslator = value;
  }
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

  const resolvedHostCap = hostAdapterMod.createHostCapabilityAdapter(
    hostCapabilityArg && typeof hostCapabilityArg === 'object' ? hostCapabilityArg : null
  );
  const isHostManaged = Boolean(resolvedHostCap);
  const allowRemoteSubframe = Boolean(isHostManaged && resolvedHostCap.surface === HOST_SURFACE.REMOTE_WEB);

  // Never run inside non-top frames (e.g. Sidecar AUX_PANE iframes) unless explicitly mounted by caller or remote-web host-managed subframe.
  if (win.__AGY_KO_TRANSLATOR_AUTO_MOUNT__ === false) {
    if (!isHostManaged) {
      writeStandaloneGlobal(globalScope, 'factory', createKoTranslator);
    }
    return null;
  }

  if (isBlockedInNonTopFrame(win, allowRemoteSubframe)) {
    if (!isHostManaged) {
      writeStandaloneGlobal(globalScope, 'factory', createKoTranslator);
    }
    return null;
  }

  // In standalone (non-host) mode, cleanly dispose any previous instance on hot reload.
  if (!isHostManaged && win.__agyKoTranslator && typeof win.__agyKoTranslator.dispose === 'function') {
    try {
      win.__agyKoTranslator.dispose();
    } catch (_err) {
      // Isolate errors from a previous standalone instance during hot-reload replacement.
    }
  }

  // Under Extenra AddonManifest.v4 host mode, ignore mutable window globals; settings come exclusively from settingsBridge / ctx.storage.
  const initialSettings =
    !isHostManaged &&
    win.__AGY_KO_TRANSLATOR_INITIAL_SETTINGS__ &&
    typeof win.__AGY_KO_TRANSLATOR_INITIAL_SETTINGS__ === 'object'
      ? win.__AGY_KO_TRANSLATOR_INITIAL_SETTINGS__
      : null;

  const instance = createMountedTranslatorInstance({
    win,
    doc,
    initialSettings,
    resolvedHostCap,
  });

  if (!isHostManaged) {
    writeStandaloneGlobal(globalScope, 'factory', createKoTranslator);
    writeStandaloneGlobal(globalScope, 'instance', instance);
  }

  return instance;
}

/**
 * Extenra v6.1.0+ `AddonManifest.v4` modular bundle activation entrypoint (`setup(ctx)` / `activate(ctx)`).
 * Rejects non-v3 / legacy host handles fail-closed (`null`) and never mutates `window` globals.
 *
 * @param {Record<string, unknown>} ctx
 * @returns {Record<string, Function> | null}
 */
function setup(ctx) {
  const v3 = extractV3Context(ctx);
  if (!v3) {
    return null;
  }
  const win = typeof window !== 'undefined' ? window : null;
  const doc = (win && win.document) || (typeof document !== 'undefined' ? document : null) || resolveDocumentFromV3Context(v3);
  const effectiveWin = win || (doc ? doc.defaultView || createHeadlessWindowShim(doc) : null);
  if (!effectiveWin || !doc) return null;

  const resolvedHostCap = hostAdapterMod.createHostCapabilityAdapter(ctx);
  if (!resolvedHostCap) return null;

  const allowRemoteSubframe = resolvedHostCap.surface === HOST_SURFACE.REMOTE_WEB;
  if (isBlockedInNonTopFrame(effectiveWin, allowRemoteSubframe)) {
    return null;
  }

  return createMountedTranslatorInstance({
    win: effectiveWin,
    doc,
    initialSettings: null,
    resolvedHostCap,
  });
}

module.exports = Object.freeze({
  PLUGIN_VERSION,
  STYLE_ID,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  buildMinimalOverlayCss,
  createTranslatorRuntime: bootstrapMod.createTranslatorRuntime,
  createKoTranslator,
  createQuickSettingsUi: hostAdapterMod.createQuickSettingsUi,
  isAddonContextV3,
  extractV3Context,
  createHostAwareFetch: hostAdapterMod.createHostAwareFetch,
  createHostCapabilityAdapter: hostAdapterMod.createHostCapabilityAdapter,
  mountIfBrowser,
  setup,
  activate: setup,
});
