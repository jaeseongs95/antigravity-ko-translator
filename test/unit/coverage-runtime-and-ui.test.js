'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Window } = require('happy-dom');

const indexMod = require('../../src/index');
const {
  createKoTranslator,
  mountIfBrowser,
  createTranslatorRuntime,
  createQuickSettingsUi,
  createHostAwareFetch,
  createHostCapabilityAdapter,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
} = indexMod;
const {
  V3_SETTINGS_STORAGE_KEY,
  shouldUseV3NetFetch,
} = require('../../src/adapters/antigravity/host-capability-adapter');
const { createObserverScheduler } = require('../../src/runtime/observer-scheduler');
const { canonicalizeProviderId } = require('../../src/runtime/bootstrap');
const {
  computeStatusbarMeta,
  buildProbeUrl,
  deriveToggleSaveState,
  isTranslationActiveStatus,
} = require('../../src/adapters/antigravity/quick-settings-ui');
const { createAntigravityHostAdapter } = require('../../src/adapters/antigravity/host-adapter');
const { createDefaultProviderBundle } = require('../../src/adapters/translators/default-providers');

function closeWindowSafe(win) {
  if (!win) return;
  try {
    if (typeof win.close === 'function') {
      win.close();
    }
  } catch (_err) {}
}

function flushMicrotasks(ticks = 4) {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i += 1) {
    p = p.then(() => {});
  }
  return p;
}

function createFakeTimers() {
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  return {
    timeouts,
    intervals,
    setTimeout(fn, ms) {
      const id = nextId++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
    setInterval(fn, ms) {
      const id = nextId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    runAllTimeouts() {
      for (const [id, entry] of Array.from(timeouts.entries())) {
        timeouts.delete(id);
        entry.fn();
      }
    },
    runAllIntervals() {
      for (const [, entry] of Array.from(intervals.entries())) {
        entry.fn();
      }
    },
  };
}

function createPureV3Context(overrides = {}) {
  const disposeCallbacks = [];
  const storageMap = new Map();
  const storageChangeListeners = new Set();
  const secretsMap = new Map();
  const injectedStyles = new Map();
  const statusItems = [];
  const settingsPages = [];
  const commands = [];
  const modals = [];

  const ctx = {
    apiVersion: 3,
    meta: {
      pluginId: 'ko-thought-translator',
      displayName: 'Ko Translator',
      version: '3.2.6',
      trustLevel: 'trusted',
    },
    env: {
      surface: 'desktop',
      capabilities: {
        hasNetHttps: true,
        hasLocalLoopback: true,
        secretsPersistence: 'os-encrypted',
      },
    },
    ui: {
      injectStyle(id, css) {
        injectedStyles.set(id, css);
      },
      removeStyle(id) {
        injectedStyles.delete(id);
      },
      registerStatusItem(def) {
        const entry = {
          def: { ...def },
          updates: [],
          disposed: false,
          update(next) {
            entry.updates.push(next);
          },
          dispose() {
            entry.disposed = true;
          },
        };
        statusItems.push(entry);
        return entry;
      },
      registerSettingsPage(def) {
        const reg = { def, disposed: false, dispose() { reg.disposed = true; } };
        settingsPages.push(reg);
        return reg;
      },
      registerCommand(id, def) {
        const reg = { id, def, disposed: false, dispose() { reg.disposed = true; } };
        commands.push(reg);
        return reg;
      },
      openModal(opts) {
        const m = {
          opts,
          closed: false,
          element: null,
          bodyEl: null,
          close() {
            if (m.closed) return;
            m.closed = true;
            if (typeof opts.onClose === 'function') opts.onClose();
          },
        };
        modals.push(m);
        return m;
      },
    },
    lifecycle: {
      onDispose(fn) {
        disposeCallbacks.push(fn);
      },
    },
    storage: {
      async get(key) {
        return storageMap.get(key);
      },
      async set(key, val) {
        storageMap.set(key, val);
      },
      onDidChange(cb) {
        storageChangeListeners.add(cb);
        return () => storageChangeListeners.delete(cb);
      },
    },
    secrets: {
      getPersistenceMode() {
        return 'os-encrypted';
      },
      async set(k, v) {
        secretsMap.set(k, v);
        return { ok: true };
      },
      async has(k) {
        return secretsMap.has(k);
      },
      async delete(k) {
        return secretsMap.delete(k);
      },
      async keys() {
        return Array.from(secretsMap.keys());
      },
    },
    services: {
      has(name) {
        return name === 'host.statusbar';
      },
    },
    dom: {
      isElementInsideIgnored() {
        return false;
      },
    },
    ...overrides,
  };

  return {
    ctx,
    disposeCallbacks,
    storageMap,
    storageChangeListeners,
    secretsMap,
    injectedStyles,
    statusItems,
    settingsPages,
    commands,
    modals,
    emitStorageChange(ev) {
      for (const cb of Array.from(storageChangeListeners)) cb(ev);
    },
    triggerDispose() {
      for (const fn of disposeCallbacks.slice()) fn();
    },
  };
}

// =============================================================================
// 1. src/index.js
// =============================================================================

test('src/index.js: mountIfBrowser handles missing window/doc, auto-mount opt-out, non-top frames, and throwing win.top', () => {
  assert.equal(mountIfBrowser(null), null);
  assert.equal(mountIfBrowser({}), null);

  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    // Auto-mount disabled in standalone mode exposes factory only
    win.__AGY_KO_TRANSLATOR_AUTO_MOUNT__ = false;
    assert.equal(mountIfBrowser(win), null);
    assert.equal(typeof win.__agyCreateKoTranslator, 'function');
    delete win.__agyCreateKoTranslator;

    // Auto-mount disabled in host-managed mode exposes zero globals
    const hostCap = createPureV3Context().ctx;
    assert.equal(mountIfBrowser(win, hostCap), null);
    assert.equal(win.__agyCreateKoTranslator, undefined);
    delete win.__AGY_KO_TRANSLATOR_AUTO_MOUNT__;

    // Non-top frame in standalone vs host-managed mode
    const fakeSubframe = {
      document: win.document,
      top: { other: true },
    };
    assert.equal(mountIfBrowser(fakeSubframe), null);
    assert.equal(typeof fakeSubframe.__agyCreateKoTranslator, 'function');

    const fakeSubframeHost = {
      document: win.document,
      top: { other: true },
    };
    assert.equal(mountIfBrowser(fakeSubframeHost, hostCap), null);
    assert.equal(fakeSubframeHost.__agyCreateKoTranslator, undefined);

    // Cross-origin frame where win.top getter throws SecurityError
    const crossOriginWin = {
      document: win.document,
      get top() {
        throw new Error('Blocked a frame with origin');
      },
    };
    assert.equal(mountIfBrowser(crossOriginWin), null);
  } finally {
    closeWindowSafe(win);
  }
});

test('src/index.js: mountIfBrowser standalone hot-reload dispose, initial settings, open/closeQuickSettings, and throwing onDispose', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    let prevDisposed = 0;
    win.__agyKoTranslator = {
      dispose() {
        prevDisposed += 1;
        throw new Error('stale dispose error');
      },
    };
    win.__AGY_KO_TRANSLATOR_INITIAL_SETTINGS__ = {
      enabled: true,
      provider: 'google-translate',
      translateThinking: false,
    };

    const inst = mountIfBrowser(win, null);
    assert.ok(inst);
    assert.equal(prevDisposed, 1);
    assert.equal(win.__agyKoTranslator, inst);
    assert.equal(win.__agyCreateKoTranslator, createKoTranslator);
    assert.equal(inst.getStatus().translateThinking, false);

    // openQuickSettings / closeQuickSettings wrappers
    const portal = inst.openQuickSettings();
    assert.ok(portal);
    assert.equal(inst.closeQuickSettings(), true);

    inst.dispose();
    assert.equal(inst.getStatus().disposed, true);

    // Host-managed mount with throwing onDispose is handled gracefully
    const v3 = createPureV3Context({
      lifecycle: {
        onDispose() {
          throw new Error('onDispose boom');
        },
      },
    });
    const hostInst = mountIfBrowser(win, v3.ctx);
    assert.ok(hostInst);
    hostInst.dispose();
  } finally {
    closeWindowSafe(win);
  }
});

test('src/index.js: module load has zero top-level side effects and exports setup(ctx) / activate(ctx) for Extenra v6.0.0', () => {
  const indexPath = require.resolve('../../src/index');
  const origCacheEntry = require.cache[indexPath];
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const hadAddonHost = Object.prototype.hasOwnProperty.call(globalThis, 'addonHost');
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origAddonHost = globalThis.addonHost;

  const win1 = new Window({ url: 'http://127.0.0.1:4242/' });
  const win2 = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    // Pure CJS module load must NOT auto-mount on require()
    globalThis.window = win1;
    globalThis.document = win1.document;
    delete globalThis.addonHost;
    delete require.cache[indexPath];
    const mod1 = require(indexPath);
    assert.equal(win1.__agyKoTranslator, undefined, 'v6.0.0 CJS entry must not auto-mount on require()');
    assert.equal(typeof mod1.setup, 'function');
    assert.equal(mod1.activate, mod1.setup);
    const standaloneInst = mod1.mountIfBrowser(win1, null);
    assert.ok(standaloneInst);
    assert.equal(win1.__agyKoTranslator, standaloneInst);
    standaloneInst.dispose();

    // Extenra v6.0.0 host lifecycle mounts via setup(ctx) with zero leaked window globals
    const v3 = createPureV3Context();
    globalThis.window = win2;
    globalThis.document = win2.document;
    delete globalThis.addonHost;
    const hostInst = mod1.setup(v3.ctx);
    assert.ok(hostInst);
    assert.equal(win2.__agyKoTranslator, undefined);
    assert.ok(v3.disposeCallbacks.length >= 1);
    v3.triggerDispose();

    // Headless Node.js setup(ctx) without global window/document falls back cleanly using ctx DOM or headless shim
    delete globalThis.window;
    delete globalThis.document;
    const v3Headless = createPureV3Context();
    v3Headless.ctx.ui.createStyleElementSafe = () => win2.document.createElement('style');
    const headlessInst = mod1.setup(v3Headless.ctx);
    assert.ok(headlessInst);
    v3Headless.triggerDispose();
  } finally {
    if (hadWindow) globalThis.window = origWindow;
    else delete globalThis.window;
    if (hadDocument) globalThis.document = origDocument;
    else delete globalThis.document;
    if (hadAddonHost) globalThis.addonHost = origAddonHost;
    else delete globalThis.addonHost;
    require.cache[indexPath] = origCacheEntry;
    closeWindowSafe(win1);
    closeWindowSafe(win2);
  }
});

// =============================================================================
// 2. src/adapters/antigravity/host-capability-adapter.js
// =============================================================================

test('host-capability-adapter: shouldUseV3NetFetch edge cases and createHostAwareFetch abort, fallback, and error paths', async () => {
  const v3NoEnv = { apiVersion: 3, ui: {}, lifecycle: {}, net: { fetch: async () => ({ ok: true }) } };
  assert.equal(shouldUseV3NetFetch('https://api.openai.com/v1/models', null), false);
  assert.equal(shouldUseV3NetFetch('https://api.openai.com/v1/models', v3NoEnv), false);

  const v3Full = {
    apiVersion: 3,
    ui: {},
    lifecycle: {},
    env: { capabilities: { hasNetHttps: true, hasLocalLoopback: true } },
    net: { fetch: async () => ({ ok: true }) },
  };
  assert.equal(shouldUseV3NetFetch('not a valid url', v3Full), false);
  assert.equal(shouldUseV3NetFetch('ftp://example.com/file', v3Full), false);
  assert.equal(shouldUseV3NetFetch('http://127.0.0.1:11434/api/chat', v3Full, { secretHeaders: { Authorization: 'x' } }), false);
  assert.equal(shouldUseV3NetFetch('http://example.com:11434/api/chat', v3Full), false);
  assert.equal(shouldUseV3NetFetch('http://127.0.0.1/api/chat', v3Full), false);
  assert.equal(shouldUseV3NetFetch('http://localhost:11434/api/chat', v3Full), true);

  // No v3 net & no fallbackFetch -> throws ERR_NET_FETCH_FALLBACK_UNAVAILABLE
  const noFallback = createHostAwareFetch({ hostCapability: null, fallbackFetch: null });
  await assert.rejects(() => noFallback('https://api.openai.com/v1/models', null), /ERR_NET_FETCH_FALLBACK_UNAVAILABLE/);

  // Non-whitelisted URL in host-managed mode fails closed with ERR_NET_HOST_NOT_ALLOWED (I-0052 SEC-03)
  const nonWhitelisted = createHostAwareFetch({ hostCapability: v3Full, fallbackFetch: null });
  await assert.rejects(() => nonWhitelisted('https://unlisted.example.com/api'), /ERR_NET_HOST_NOT_ALLOWED/);

  // Pre-aborted signal -> rejects with AbortError
  const acAlready = new AbortController();
  acAlready.abort();
  const abortFetch = createHostAwareFetch({ hostCapability: v3Full });
  await assert.rejects(
    () => abortFetch(new URL('https://api.openai.com/v1/models'), { signal: acAlready.signal }),
    (err) => err && err.name === 'AbortError'
  );

  // Abort mid-flight while v3.net.fetch is pending
  let resolvePending;
  const v3Pending = {
    ...v3Full,
    net: {
      fetch: () => new Promise((resolve) => { resolvePending = resolve; }),
    },
  };
  const acMid = new AbortController();
  const midFetch = createHostAwareFetch({ hostCapability: v3Pending });
  const midPromise = midFetch('https://api.openai.com/v1/models', { signal: acMid.signal });
  acMid.abort();
  await assert.rejects(() => midPromise, (err) => err && err.name === 'AbortError');
  resolvePending({ ok: true, status: 200, bodyText: '{}' });

  // Signal whose removeEventListener throws in finally, and response with omitted status/statusText/bodyText
  const weirdSignal = {
    aborted: false,
    addEventListener() {},
    removeEventListener() {
      throw new Error('remove failed');
    },
  };
  const v3MinimalRes = {
    ...v3Full,
    net: { fetch: async () => ({ ok: true }) },
  };
  const minFetch = createHostAwareFetch({ hostCapability: v3MinimalRes });
  const minRes = await minFetch('https://api.openai.com/v1/models', { signal: weirdSignal });
  assert.equal(minRes.ok, true);
  assert.equal(minRes.status, 200);
  assert.equal(minRes.statusText, '');
  assert.equal(await minRes.text(), '');

  // Fail-closed on ERR_NET_HOST_NOT_ALLOWED / ERR_NET_LOOPBACK_NOT_ALLOWED (I-0052 SEC-03: zero fallbackFetch bypass)
  let fallbackCalls = 0;
  const v3HostDenied = {
    ...v3Full,
    net: {
      fetch: async () => ({ ok: false, reason: 'ERR_NET_HOST_NOT_ALLOWED' }),
    },
  };
  const fbFetch = createHostAwareFetch({
    hostCapability: v3HostDenied,
    fallbackFetch: async () => {
      fallbackCalls += 1;
      return { ok: true, status: 200, text: async () => 'fallback-ok' };
    },
  });
  await assert.rejects(() => fbFetch('https://api.openai.com/v1/models'), /ERR_NET_HOST_NOT_ALLOWED/);
  assert.equal(fallbackCalls, 0);

  // Null response or generic failure reason -> throws error
  const v3NullRes = { ...v3Full, net: { fetch: async () => null } };
  await assert.rejects(
    () => createHostAwareFetch({ hostCapability: v3NullRes })('https://api.openai.com/v1/models'),
    /ERR_NET_FETCH_FAILED/
  );
  const v3ReasonErr = { ...v3Full, net: { fetch: async () => ({ ok: false, reason: 'ERR_NET_TIMEOUT' }) } };
  await assert.rejects(
    () => createHostAwareFetch({ hostCapability: v3ReasonErr })('https://api.openai.com/v1/models'),
    /ERR_NET_TIMEOUT/
  );

  // HTTP 500 response preserves ok: false, status: 500
  const v3Http500 = { ...v3Full, net: { fetch: async () => ({ ok: false, status: 500, statusText: 'ISE', bodyText: 'err' }) } };
  const errRes = await createHostAwareFetch({ hostCapability: v3Http500 })('https://api.openai.com/v1/models');
  assert.equal(errRes.ok, false);
  assert.equal(errRes.status, 500);
  assert.equal(await errRes.text(), 'err');
});

test('host-capability-adapter: sanitizeStoredSettings, V3 storage bridge error/edge paths, secrets facade, and nativeSettingsBridge', async () => {
  // 1. Pure V3 with storage bridge, invalid initial stored value, throwing onDidChange/onDispose, and saveSettings edge cases
  let setShouldFail = false;
  let setErrorObj = null;
  let unsubShouldThrow = false;
  let didChangeCb = null;
  const v3 = createPureV3Context({
    meta: null,
    dom: {},
    lifecycle: {
      onDispose(fn) {
        v3.disposeCallbacks.push(fn);
      },
    },
    storage: {
      async get() {
        return 'not-an-object';
      },
      async set(k, v) {
        if (setShouldFail) throw setErrorObj;
        v3.storageMap.set(k, v);
      },
      onDidChange(cb) {
        didChangeCb = cb;
        return () => {
          if (unsubShouldThrow) throw new Error('unsub error');
        };
      },
    },
    secrets: {
      getPersistenceMode() {
        throw new Error('mode failed');
      },
      async set(k, v) {
        v3.secretsMap.set(k, v);
        return { ok: true };
      },
      async has(k) {
        return v3.secretsMap.has(k);
      },
      async delete(k) {
        return v3.secretsMap.delete(k);
      },
    },
  });

  const adapted = createHostCapabilityAdapter(v3.ctx);
  await flushMicrotasks();

  // Default meta fallbacks & missing dom.isElementInsideIgnored -> false
  assert.equal(adapted.pluginId, 'ko-thought-translator');
  assert.equal(adapted.isElementInsideIgnored({}), false);

  // Secrets facade fallback when getPersistenceMode throws & keys absent
  assert.equal(adapted.secrets.available, true);
  assert.equal(adapted.secrets.getPersistenceMode(), 'os-encrypted');
  assert.deepEqual(await adapted.secrets.keys(), []);

  // onSettingsChange ignores non-function and catches listener throws
  const noopUnsub = adapted.onSettingsChange('not-a-fn');
  noopUnsub();
  const seenRevs = [];
  adapted.onSettingsChange(() => {
    throw new Error('listener boom');
  });
  adapted.onSettingsChange((snap) => seenRevs.push(snap.revision));

  // storage onDidChange ignores wrong key, missing value, and non-object newValue
  didChangeCb(null);
  didChangeCb({ key: 'other', newValue: { enabled: false } });
  didChangeCb({ key: V3_SETTINGS_STORAGE_KEY, newValue: null });
  didChangeCb({ key: V3_SETTINGS_STORAGE_KEY, newValue: ['bad'] });
  assert.deepEqual(seenRevs, [], 'unrelated storage keys and malformed payloads must not notify settings listeners');
  assert.equal(adapted.getSettings().data.enabled, true, 'unrelated storage key must not mutate cached settings');

  // Matching storage key with valid object notifies listener and updates cached snapshot
  didChangeCb({ key: V3_SETTINGS_STORAGE_KEY, newValue: { enabled: false, provider: 'google-translate' } });
  assert.equal(seenRevs.length, 1);
  assert.equal(adapted.getSettings().data.enabled, false);
  const revCountBeforeSave = seenRevs.length;

  // saveSettings rejects non-object / array
  const bad1 = await adapted.saveSettings(null);
  assert.equal(bad1.ok, false);
  assert.equal(bad1.reason, 'ERR_SETTINGS_MUST_BE_OBJECT');
  const bad2 = await adapted.saveSettings([]);
  assert.equal(bad2.ok, false);

  // Prototype-pollution keys, secret queries, invalid llmConfig & cloudApiConfig are Fail-Closed rejected by saveSettings
  let deep = { leaf: 1 };
  for (let i = 0; i < 12; i += 1) deep = { child: deep };
  const payload = JSON.parse('{"__proto__":{"polluted":true},"enabled":true}');
  payload.extraFn = () => {};
  payload.deepObj = deep;
  assert.equal((await adapted.saveSettings(payload)).reason, 'ERR_UNSAFE_JSON_PROTO_KEY');
  assert.equal(({}).polluted, undefined);

  // Plaintext secrets in cloudApiConfig and blank llmConfig.model are Fail-Closed rejected by saveSettings
  const rejectedSecret = await adapted.saveSettings({
    cloudApiConfig: { preset: 'openai', apiKey: 'sk-leaked', secret: 'no' },
  });
  assert.equal(rejectedSecret.ok, false);
  assert.equal(rejectedSecret.reason, 'FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG');
  const rejectedBlankModel = await adapted.saveSettings({
    llmConfig: { model: '   ' },
  });
  assert.equal(rejectedBlankModel.ok, false);
  assert.equal(rejectedBlankModel.reason, 'INVALID_LLM_MODEL');

  // Secret query baseUrl, unsupported apiFormat, out-of-range timeoutMs, and non-HTTPS cloud URL are rejected fail-closed on write
  assert.equal(
    (await adapted.saveSettings({ llmConfig: { baseUrl: 'http://127.0.0.1:11434/?api_key=secret' } })).reason,
    'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL'
  );
  assert.equal(
    (await adapted.saveSettings({ llmConfig: { apiFormat: 'unsupported-format' } })).reason,
    'INVALID_API_FORMAT'
  );
  assert.equal(
    (await adapted.saveSettings({ llmConfig: { timeoutMs: 50 } })).reason,
    'INVALID_TIMEOUT_MS'
  );
  assert.equal(
    (await adapted.saveSettings({ cloudApiConfig: { preset: 'openai', baseUrl: 'http://evil.invalid/v1' } })).reason,
    'INVALID_CLOUD_API_BASE_URL'
  );
  assert.equal(
    (await adapted.saveSettings({ cloudApiConfig: { preset: 'openai', baseUrl: 'http://127.0.0.1:11434/v1' } })).reason,
    'ERR_CLOUD_API_HTTPS_REQUIRED'
  );
  assert.equal(
    (await adapted.saveSettings({ llmConfig: { baseUrl: 'http://169.254.169.254/latest', allowRemoteHttps: true } })).reason,
    'INVALID_LLM_BASE_URL'
  );

  // Valid write strips unknown top-level non-secret keys and publishes exactly one new revision
  const resValidSave = await adapted.saveSettings({
    enabled: true,
    extraFn: () => {},
    deepObj: deep,
    llmConfig: {
      baseUrl: 'http://127.0.0.1:11434',
      apiFormat: 'ollama',
      timeoutMs: 15000,
      model: 'gemma3:4b',
      allowRemoteHttps: false,
    },
    cloudApiConfig: {
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
    },
  });
  assert.equal(resValidSave.ok, true);
  assert.equal(resValidSave.snapshot.data.llmConfig.baseUrl, 'http://127.0.0.1:11434');
  assert.equal(resValidSave.snapshot.data.llmConfig.apiFormat, 'ollama');
  assert.equal(resValidSave.snapshot.data.llmConfig.allowRemoteHttps, false);
  assert.equal(resValidSave.snapshot.data.llmConfig.model, 'gemma3:4b');
  assert.equal(resValidSave.snapshot.data.cloudApiConfig.preset, 'openai');
  assert.equal(seenRevs.length, revCountBeforeSave + 1, 'saveSettings must publish exactly one new revision');

  // External storage read (onDidChange) still sanitizes pre-existing tampered/corrupted stored objects gracefully
  const tamperedStored = JSON.parse('{"__proto__":{"polluted":true},"enabled":true}');
  tamperedStored.extraFn = () => {};
  tamperedStored.deepObj = deep;
  tamperedStored.llmConfig = {
    baseUrl: 'http://127.0.0.1:11434/?api_key=secret',
    apiFormat: 'unsupported-format',
    timeoutMs: 50,
    model: 'gemma3:4b',
    allowRemoteHttps: true,
  };
  tamperedStored.cloudApiConfig = {
    preset: 'openai',
    baseUrl: 'http://evil.invalid/v1',
    apiKey: 'sk-tampered',
  };
  didChangeCb({ key: V3_SETTINGS_STORAGE_KEY, newValue: tamperedStored });
  assert.equal(adapted.getSettings().data.llmConfig.baseUrl, 'http://127.0.0.1:11434');
  assert.equal(adapted.getSettings().data.llmConfig.apiFormat, 'ollama');
  assert.equal(adapted.getSettings().data.llmConfig.allowRemoteHttps, false);
  assert.equal(adapted.getSettings().data.cloudApiConfig.preset, 'openai');
  assert.equal(({}).polluted, undefined);

  didChangeCb({
    key: V3_SETTINGS_STORAGE_KEY,
    newValue: { llmConfig: { baseUrl: 'http://169.254.169.254/latest', allowRemoteHttps: true } },
  });
  assert.equal(adapted.getSettings().data.llmConfig.baseUrl, 'http://127.0.0.1:11434');
  assert.equal(adapted.getSettings().data.llmConfig.allowRemoteHttps, false);

  // storage.set rejection returns ok: false with reason / default reason
  setShouldFail = true;
  setErrorObj = new Error('DISK_IO_FAIL');
  const fail1 = await adapted.saveSettings({ enabled: false });
  assert.equal(fail1.ok, false);
  assert.equal(fail1.reason, 'ERR_SETTINGS_WRITE_FAILED');

  setErrorObj = {};
  const fail2 = await adapted.saveSettings({ enabled: false });
  assert.equal(fail2.ok, false);
  assert.equal(fail2.reason, 'ERR_SETTINGS_WRITE_FAILED');

  // Dispose catches throwing storageUnsub
  unsubShouldThrow = true;
  v3.triggerDispose();

  // 2. Pure V3 with nativeSettingsBridge & throwing onDispose & no secrets
  let nativeSavePayload = null;
  let nativeChangeCb = null;
  const nativeSnap = { status: 'ok', revision: 7, data: { enabled: true, provider: 'google-translate' } };
  const v3Native = createPureV3Context({
    storage: null,
    secrets: null,
    lifecycle: {
      onDispose() {
        throw new Error('lifecycle throw');
      },
    },
    settingsBridge: {
      get: () => nativeSnap,
      save: async (data) => {
        nativeSavePayload = data;
        return { ok: true, snapshot: nativeSnap };
      },
      onChange: (cb) => {
        nativeChangeCb = cb;
        return () => {};
      },
    },
  });
  const adaptedNative = createHostCapabilityAdapter(v3Native.ctx);
  assert.equal(adaptedNative.getSettings(), nativeSnap);
  adaptedNative.onSettingsChange(() => {});
  assert.equal(typeof nativeChangeCb, 'function');
  await adaptedNative.saveSettings({ enabled: false });
  assert.deepEqual(nativeSavePayload, { enabled: false });

  // Unavailable secrets facade methods
  assert.equal(adaptedNative.secrets.available, false);
  assert.equal(adaptedNative.secrets.getPersistenceMode(), 'none');
  assert.deepEqual(await adaptedNative.secrets.set('k', 'v'), { ok: false, reason: 'ERR_SECRETS_UNAVAILABLE' });
  assert.equal(await adaptedNative.secrets.has('k'), false);
  assert.equal(await adaptedNative.secrets.delete('k'), false);
  assert.deepEqual(await adaptedNative.secrets.keys(), []);

  // 3. Pure V3 with throwing storage.onDidChange and no storage
  const v3ThrowOnChange = createPureV3Context({
    storage: {
      async get() { return null; },
      onDidChange() { throw new Error('onDidChange fail'); },
    },
  });
  const adaptedThrow = createHostCapabilityAdapter(v3ThrowOnChange.ctx);
  assert.equal(adaptedThrow.getSettings().status, 'ok');

  // 4. Legacy V2 handle fails closed (null) in v5.0.0; Pure V3 remote-web surface & adapter idempotence
  assert.equal(createHostCapabilityAdapter({ hostProfileId: 'antigravity-remote-web' }), null);
  const v3Remote = createHostCapabilityAdapter(createPureV3Context({ env: { surface: 'remote-web' } }).ctx);
  assert.equal(v3Remote.surface, 'remote-web');
  assert.equal(createHostCapabilityAdapter(v3Remote), v3Remote);

  const v3SecretsKeys = createPureV3Context({
    env: { surface: 'desktop' },
    secrets: {
      async set(k, v) { v3SecretsKeys.secretsMap.set(k, v); return { ok: true }; },
      async has(k) { return v3SecretsKeys.secretsMap.has(k); },
      async delete(k) { return v3SecretsKeys.secretsMap.delete(k); },
      async keys() { return ['cloud_api_key_openai']; },
    },
  });
  const adaptedKeys = createHostCapabilityAdapter(v3SecretsKeys.ctx);
  assert.equal(adaptedKeys.secrets.getPersistenceMode(), 'os-encrypted');
  assert.deepEqual(await adaptedKeys.secrets.keys(), ['cloud_api_key_openai']);
});

// =============================================================================
// 3. src/runtime/observer-scheduler.js
// =============================================================================

test('observer-scheduler: session switch freeze timer, fallback views, fastPass/scanAll defaults, error reporting, and MutationObserver branches', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const timers = createFakeTimers();
  let capturedObserverCb = null;
  let takeRecordsThrows = false;
  let disconnected = 0;

  class MockMutationObserver {
    constructor(cb) {
      capturedObserverCb = cb;
    }
    observe() {}
    disconnect() {
      disconnected += 1;
    }
    takeRecords() {
      if (takeRecordsThrows) throw new Error('takeRecords fail');
      return [];
    }
  }

  const fakeWin = {
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    MutationObserver: MockMutationObserver,
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
  };

  try {
    const doc = win.document;
    doc.body.innerHTML = '';

    // 1. Session switch transitions + fallback query + armFreezeTimer short-circuit + freeze expiry
    const fallbackContainer = doc.createElement('div');
    fallbackContainer.className = 'fallback-conv';
    fallbackContainer.setAttribute('data-cascade-id', 'c1');
    fallbackContainer.setAttribute('data-testid', 'primary-conv');
    doc.body.appendChild(fallbackContainer);

    const localizedRoots = [];
    const errors = [];
    let scanTriggerCalls = 0;
    let scanThoughtCalls = 0;
    let ensureStyleCalls = 0;
    let shouldThrowInLocalizer = false;
    let enabledFlag = true;
    let hostIgnoredThrows = false;

    const scheduler = createObserverScheduler({
      targetWin: fakeWin,
      targetDoc: doc,
      selectors: {
        conversationViews: '.primary-missing',
        conversationViewFallbackList: ['.non-existent', '.fallback-conv'],
        mountedTurn: '.turn-item',
        fastPassRoots: '',
        cascadeIdAttr: 'data-cascade-id',
        viewTestIdAttr: 'data-testid',
        primaryViewTestId: 'primary-conv',
        triggerLabelClass: 'trigger-lbl',
        autoExpandedAttr: 'data-auto-exp',
        origLabelAttr: 'data-orig-lbl',
        noTranslateSubtree: '[data-ko-no-translate="true"]',
      },
      uiLocalizer: {
        localizeStaticUiInRoot(root) {
          if (shouldThrowInLocalizer) throw new Error('localize boom');
          localizedRoots.push(root);
        },
      },
      triggerController: {
        scanTriggerButtonsSync() {
          scanTriggerCalls += 1;
        },
      },
      thinkingTranslator: {
        scanThoughtBlocks() {
          scanThoughtCalls += 1;
        },
      },
      isHostIgnoredElement(el) {
        if (hostIgnoredThrows) throw new Error('host ignored boom');
        return Boolean(el && el.hasAttribute && el.hasAttribute('data-host-ignored'));
      },
      isEnabled: () => enabledFlag,
      onEnsureStyle: () => {
        ensureStyleCalls += 1;
      },
      onError: (err) => {
        errors.push(err.message);
        if (err.message === 'rethrow-in-error') throw new Error('onError boom');
      },
      scanIntervalMs: 500,
    });

    scheduler.start();
    // Duplicate start is a no-op
    scheduler.start();
    assert.equal(scheduler.isRunning(), true);
    // Default scanAll path (no onScanAll callback) ran on start
    assert.ok(ensureStyleCalls >= 1);
    assert.ok(scanTriggerCalls >= 1);
    assert.ok(scanThoughtCalls >= 1);
    assert.ok(localizedRoots.includes(doc.body));

    // Initial observation records c1
    scheduler.guardSessionSwitchTransitions();
    assert.equal(fallbackContainer.getAttribute('data-ko-session-switching'), null);

    // Switch cascade c1 -> c2 (no mounted turn yet -> awaiting async trajectory, arms 650ms freeze)
    fallbackContainer.setAttribute('data-cascade-id', 'c2');
    scheduler.guardSessionSwitchTransitions();
    assert.equal(fallbackContainer.getAttribute('data-ko-session-switching'), '1');
    assert.equal(fallbackContainer.classList.contains('ko-no-animations'), true);
    assert.equal(fallbackContainer.getAttribute('data-ko-added-no-animations'), '1');

    // Now mount a turn element while 650ms freeze is active -> hits wasSwitching + armFreezeTimer(views, 250) early return
    const turn = doc.createElement('div');
    turn.className = 'turn-item';
    fallbackContainer.appendChild(turn);
    scheduler.guardSessionSwitchTransitions();

    // Run freeze timeout callback -> clears sessionSwitchingAttr & noAnimationsClass
    timers.runAllTimeouts();
    assert.equal(fallbackContainer.getAttribute('data-ko-session-switching'), null);
    assert.equal(fallbackContainer.classList.contains('ko-no-animations'), false);
    assert.equal(fallbackContainer.getAttribute('data-ko-added-no-animations'), null);

    // Switch again c2 -> c3, remove fallbackContainer from DOM before timeout expires (liveViews.length === 0 fallback)
    fallbackContainer.setAttribute('data-cascade-id', 'c3');
    scheduler.guardSessionSwitchTransitions();
    fallbackContainer.remove();
    timers.runAllTimeouts();
    assert.equal(fallbackContainer.getAttribute('data-ko-session-switching'), null);
    doc.body.appendChild(fallbackContainer);

    // FastPass fallback to queryConversationViews (fastPassRoots === '')
    localizedRoots.length = 0;
    scheduler.runFastPass();
    assert.ok(localizedRoots.includes(fallbackContainer));

    // Error handling in runFastPass & scanAll (including throwing onError)
    shouldThrowInLocalizer = true;
    scheduler.runFastPass();
    scheduler.scanAll();
    assert.ok(errors.includes('localize boom'));
    shouldThrowInLocalizer = false;

    // takeRecords throwing is caught
    takeRecordsThrows = true;
    scheduler.takeRecords();
    takeRecordsThrows = false;

    // MutationObserver callback branches (each ignored guard isolated from triggering batches)
    assert.equal(typeof capturedObserverCb, 'function');
    const ignoredParent = doc.createElement('div');
    ignoredParent.setAttribute('data-host-ignored', '1');
    doc.body.appendChild(ignoredParent);

    const noTransEl = doc.createElement('div');
    noTransEl.setAttribute('data-ko-no-translate', 'true');
    doc.body.appendChild(noTransEl);

    const trigLbl = doc.createElement('span');
    trigLbl.className = 'trigger-lbl';
    doc.body.appendChild(trigLbl);

    const normalEl = doc.createElement('div');
    const txtNode = doc.createTextNode('Hello');
    normalEl.appendChild(txtNode);
    doc.body.appendChild(normalEl);

    const getScanCounts = () => ({
      trigger: scanTriggerCalls,
      thought: scanThoughtCalls,
      style: ensureStyleCalls,
      localized: localizedRoots.length,
    });

    // 1a) childList on host-ignored, trigger-label, or no-translate targets must NOT schedule or run scans
    const beforeChildIgnored = getScanCounts();
    capturedObserverCb([
      { type: 'childList', target: ignoredParent, addedNodes: [doc.createElement('span')], removedNodes: [] },
      { type: 'childList', target: trigLbl, addedNodes: [doc.createElement('span')], removedNodes: [] },
      { type: 'childList', target: noTransEl, addedNodes: [doc.createElement('span')], removedNodes: [] },
    ]);
    assert.equal(timers.timeouts.size, 0, 'ignored childList batch must not schedule full scan timer');
    await flushMicrotasks();
    assert.deepEqual(getScanCounts(), beforeChildIgnored, 'ignored childList batch must not trigger fastPass or scanAll');

    // 1b) childList on non-ignored text node falls back to parentElement and schedules fastPass + full scan
    const beforeChildTrigger = getScanCounts();
    capturedObserverCb([
      { type: 'childList', target: txtNode, addedNodes: [doc.createElement('span')], removedNodes: [] },
    ]);
    assert.equal(timers.timeouts.size, 1, 'valid childList mutation must schedule coalesced full scan timer');
    await flushMicrotasks();
    assert.equal(scanTriggerCalls, beforeChildTrigger.trigger + 1, 'microtask fastPass must invoke trigger scan');
    assert.equal(scanThoughtCalls, beforeChildTrigger.thought + 1, 'microtask fastPass must invoke thought scan');
    timers.runAllTimeouts();
    assert.equal(scanTriggerCalls, beforeChildTrigger.trigger + 2, 'full scan timer must invoke scanAll');
    assert.equal(scanThoughtCalls, beforeChildTrigger.thought + 2, 'full scan timer must invoke thought scan');

    // 2a) characterData infinite-loop guard: text matching __koAppliedText must NOT schedule scan
    txtNode.__koAppliedText = 'Hello';
    const beforeAppliedChar = getScanCounts();
    capturedObserverCb([{ type: 'characterData', target: txtNode }]);
    assert.equal(timers.timeouts.size, 0, 'characterData matching __koAppliedText must not re-schedule scan');
    await flushMicrotasks();
    assert.deepEqual(getScanCounts(), beforeAppliedChar, 'matching __koAppliedText must not trigger scan');

    // 2b) characterData inside trigger-label or no-translate parent must NOT schedule scan
    const trigTxt = doc.createTextNode('5초 동안 생각함');
    trigLbl.appendChild(trigTxt);
    const noTransTxt = doc.createTextNode('Raw code');
    noTransEl.appendChild(noTransTxt);
    capturedObserverCb([
      { type: 'characterData', target: trigTxt },
      { type: 'characterData', target: noTransTxt },
    ]);
    assert.equal(timers.timeouts.size, 0, 'characterData in ignored/trigger parent must not schedule scan');
    await flushMicrotasks();
    assert.deepEqual(getScanCounts(), beforeAppliedChar);

    // 2c) characterData with changed text schedules fastPass + full scan
    const beforeUpdatedChar = getScanCounts();
    txtNode.nodeValue = 'Updated thought';
    capturedObserverCb([{ type: 'characterData', target: txtNode }]);
    assert.equal(timers.timeouts.size, 1, 'changed characterData must schedule coalesced scan');
    await flushMicrotasks();
    timers.runAllTimeouts();
    assert.equal(scanTriggerCalls, beforeUpdatedChar.trigger + 2);
    assert.equal(scanThoughtCalls, beforeUpdatedChar.thought + 2);

    // 3a) attributes ignored guards (isolated): no-translate subtree (with throwing isHostIgnoredElement),
    //     programmatic click aria-expanded, auto-expanded aria-expanded="true", and non-orig-label class
    hostIgnoredThrows = true; // exercises catch in isHostIgnoredElement while still respecting noTranslateSubtree
    const ariaBtn = doc.createElement('button');
    ariaBtn.__koProgrammaticClick = true;
    doc.body.appendChild(ariaBtn);

    const autoExpBtn = doc.createElement('button');
    autoExpBtn.setAttribute('data-auto-exp', '1');
    autoExpBtn.setAttribute('aria-expanded', 'true');
    doc.body.appendChild(autoExpBtn);

    const userBtn = doc.createElement('button');
    userBtn.setAttribute('aria-expanded', 'false');
    doc.body.appendChild(userBtn);

    const origLblEl = doc.createElement('span');
    origLblEl.setAttribute('data-orig-lbl', '1');
    doc.body.appendChild(origLblEl);

    const beforeIgnoredAttrs = getScanCounts();
    capturedObserverCb([
      { type: 'attributes', target: noTransEl, attributeName: 'class' },
      { type: 'attributes', target: ariaBtn, attributeName: 'aria-expanded' },
      { type: 'attributes', target: autoExpBtn, attributeName: 'aria-expanded' },
      { type: 'attributes', target: normalEl, attributeName: 'class' },
    ]);
    assert.equal(timers.timeouts.size, 0, 'ignored attribute mutations must not schedule scan');
    await flushMicrotasks();
    assert.deepEqual(getScanCounts(), beforeIgnoredAttrs, 'ignored attribute mutations must not run scan');
    hostIgnoredThrows = false;

    // 3b) attributes triggering cases (isolated): manual aria-expanded, cascadeIdAttr, origLabel class
    const beforeUserAria = getScanCounts();
    capturedObserverCb([{ type: 'attributes', target: userBtn, attributeName: 'aria-expanded' }]);
    assert.equal(timers.timeouts.size, 1, 'manual aria-expanded mutation must schedule scan');
    await flushMicrotasks();
    timers.runAllTimeouts();
    assert.equal(scanTriggerCalls, beforeUserAria.trigger + 2);

    const beforeCascade = getScanCounts();
    fallbackContainer.setAttribute('data-cascade-id', 'c4');
    capturedObserverCb([{ type: 'attributes', target: fallbackContainer, attributeName: 'data-cascade-id' }]);
    assert.equal(fallbackContainer.getAttribute('data-ko-session-switching'), '1', 'cascadeIdAttr mutation must arm session switch guard');
    assert.ok(timers.timeouts.size >= 1, 'cascadeIdAttr mutation must schedule scan');
    await flushMicrotasks();
    timers.runAllTimeouts();
    assert.equal(scanTriggerCalls, beforeCascade.trigger + 2);
    assert.equal(fallbackContainer.getAttribute('data-ko-session-switching'), null, 'freeze timer expiry must clear guard');

    const beforeOrigLbl = getScanCounts();
    capturedObserverCb([{ type: 'attributes', target: origLblEl, attributeName: 'class' }]);
    assert.equal(timers.timeouts.size, 1, 'origLabel class mutation must schedule scan');
    await flushMicrotasks();
    timers.runAllTimeouts();
    assert.equal(scanTriggerCalls, beforeOrigLbl.trigger + 2);

    // 4) Disabled mode early returns must block observer callback, runFastPass, scanAll, and scheduleCoalescedScan
    enabledFlag = false;
    const beforeDisabled = getScanCounts();
    capturedObserverCb([{ type: 'childList', target: normalEl, addedNodes: [doc.createElement('b')], removedNodes: [] }]);
    scheduler.runFastPass();
    scheduler.scanAll();
    scheduler.scheduleCoalescedScan();
    assert.equal(timers.timeouts.size, 0, 'disabled scheduler must not schedule full scan timer');
    await flushMicrotasks();
    assert.deepEqual(getScanCounts(), beforeDisabled, 'disabled scheduler must execute zero scans');
    enabledFlag = true;

    // 5) Microtask catch branch (line 296) when isEnabled throws inside microtask
    let throwInEnabled = false;
    const errScheduler = createObserverScheduler({
      targetWin: fakeWin,
      targetDoc: doc,
      isEnabled: () => {
        if (throwInEnabled) throw new Error('rethrow-in-error');
        return true;
      },
      onError: (err) => {
        errors.push(err.message);
        throw new Error('swallowed onError');
      },
      scanIntervalMs: 0,
    });
    errScheduler.start();
    errScheduler.scheduleCoalescedScan();
    throwInEnabled = true;
    await flushMicrotasks();
    assert.ok(errors.includes('rethrow-in-error'));
    errScheduler.dispose();

    // 6) start() when doc has neither body nor documentElement registers DOMContentLoaded via disposables
    let registeredEventName = null;
    const emptyDocScheduler = createObserverScheduler({
      targetWin: fakeWin,
      targetDoc: { body: null, documentElement: null },
      disposables: {
        registerEvent(_target, evName) {
          registeredEventName = evName;
        },
      },
    });
    emptyDocScheduler.start();
    assert.equal(registeredEventName, 'DOMContentLoaded');
    emptyDocScheduler.guardSessionSwitchTransitions();
    emptyDocScheduler.dispose();

    // 7) fullScanTimer firing after stop(), scanAll using documentElement, clearSessionSwitchGuards catch,
    //    and armFreezeTimer replacing a shorter 250ms timer with a 650ms timer
    const docElOnly = doc.createElement('div');
    let qsaThrows = false;
    const docElWrapper = {
      body: null,
      documentElement: docElOnly,
      querySelectorAll() {
        if (qsaThrows) throw new Error('qsa boom');
        return [];
      },
    };
    const minTimers = createFakeTimers();
    const minWin = {
      setTimeout: minTimers.setTimeout,
      clearTimeout: minTimers.clearTimeout,
      setInterval: minTimers.setInterval,
      clearInterval: minTimers.clearInterval,
      MutationObserver: MockMutationObserver,
    };
    const docElLocalizedRoots = [];
    const docElSched = createObserverScheduler({
      targetWin: minWin,
      targetDoc: docElWrapper,
      selectors: null,
      uiLocalizer: {
        localizeStaticUiInRoot(root) {
          docElLocalizedRoots.push(root);
        },
      },
      scanIntervalMs: 0,
    });
    docElSched.start();
    assert.equal(docElSched.isRunning(), true);
    assert.deepEqual(docElLocalizedRoots, [docElOnly], 'scanAll must fall back to documentElement when body is null');
    docElSched.runFastPass();
    docElSched.scheduleCoalescedScan();
    assert.equal(minTimers.timeouts.size, 1, 'scheduleCoalescedScan must arm fullScanTimer while running');
    qsaThrows = true;
    // Capture fullScanTimer callback before stop clears it, then verify stopped guard blocks scanAll
    const savedTimeouts = Array.from(minTimers.timeouts.values());
    const localizeCountBeforeStop = docElLocalizedRoots.length;
    docElSched.stop();
    assert.equal(docElSched.isRunning(), false);
    assert.equal(minTimers.timeouts.size, 0, 'stop() must clear pending fullScanTimer');
    for (const t of savedTimeouts) t.fn();
    await flushMicrotasks();
    assert.equal(
      docElLocalizedRoots.length,
      localizeCountBeforeStop,
      'stale fullScanTimer callback fired after stop() must NOT execute scanAll'
    );
    docElSched.dispose();

    scheduler.dispose();
    assert.ok(disconnected >= 1);
  } finally {
    closeWindowSafe(win);
  }
});

// =============================================================================
// 4. src/runtime/bootstrap.js
// =============================================================================

test('bootstrap: canonicalizeProviderId, validation errors, host bridge errors, customProviders sync, cloudApiConfig subscribers, and saveSettings paths', async () => {
  // canonicalizeProviderId edge cases
  assert.equal(canonicalizeProviderId(123), null);
  assert.equal(canonicalizeProviderId('__proto__'), null);
  assert.equal(canonicalizeProviderId('constructor'), null);
  assert.equal(canonicalizeProviderId('bad provider!'), null);
  assert.equal(canonicalizeProviderId('google', { google: 'google-translate' }), 'google-translate');

  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const hostAdapter = createAntigravityHostAdapter();
    const providerBundle = createDefaultProviderBundle();

    // Missing required arguments throw
    assert.throws(() => createTranslatorRuntime({ win: null, doc: null, hostAdapter, providerBundle }), /valid window and document/);
    assert.throws(() => createTranslatorRuntime({ win, doc, hostAdapter: null, providerBundle }), /hostAdapter/);
    assert.throws(() => createTranslatorRuntime({ win, doc, hostAdapter, providerBundle: null }), /providerBundle/);

    // 1. Host settings bridge throwing on initial read -> fail-closed
    const elemForIgnored = doc.createElement('button');
    elemForIgnored.textContent = 'Accept';
    doc.body.appendChild(elemForIgnored);
    const throwingBridgeRt = createTranslatorRuntime({
      win,
      doc,
      hostAdapter,
      providerBundle,
      hostCapability: {
        getSettings() {
          throw new Error('bridge read fail');
        },
        onSettingsChange() {
          throw new Error('onSettingsChange fail');
        },
        getNoTranslateSelector: () => '.custom-no-trans',
        isElementInsideIgnored() {
          throw new Error('ignored check boom');
        },
        removeStyle() {
          throw new Error('removeStyle boom');
        },
      },
    });
    assert.equal(throwingBridgeRt.getConfigSnapshot().failClosed, true);
    assert.equal(throwingBridgeRt.getStatus().lastError, 'ERR_SETTINGS_BRIDGE_READ_FAILED');
    // saveSettings when hostCapability lacks saveSettings
    const noSaveRes = await throwingBridgeRt.saveSettings({ enabled: true, provider: 'google-translate' });
    assert.equal(noSaveRes.ok, false);
    assert.equal(noSaveRes.reason, 'ERR_HOST_SAVE_UNSUPPORTED');
    // Enable & start briefly so isHostIgnoredElement catch path (lines 367-368) is exercised
    throwingBridgeRt.updateSettings({ enabled: true, provider: 'google-translate' });
    throwingBridgeRt.start();
    throwingBridgeRt.scanAll();
    throwingBridgeRt.dispose();
    elemForIgnored.remove();

    // Start on disposed instance throws
    assert.throws(() => throwingBridgeRt.start(), /Cannot start a disposed/);
    // registerCustomProvider on disposed instance throws
    assert.throws(() => throwingBridgeRt.registerCustomProvider({ id: 'x' }), /disposed/);
    // saveSettings on disposed instance returns ERR_INSTANCE_DISPOSED
    const disposedSave = await throwingBridgeRt.saveSettings({ enabled: true });
    assert.equal(disposedSave.ok, false);
    assert.equal(disposedSave.reason, 'ERR_INSTANCE_DISPOSED');
    // retranslateNow on disposed instance returns disposed status
    assert.equal(throwingBridgeRt.retranslateNow(false).disposed, true);

    // 2. Host bridge onSettingsChange live snapshots (corrupted, missing provider, blank provider, invalid provider, saveSettings reject/fail/no-snapshot)
    let onChangeCb = null;
    let saveMode = 'ok-no-snap';
    const bridgeCap = {
      getSettings: () => ({ status: 'ok', data: { enabled: true, provider: 'google-translate' } }),
      onSettingsChange(cb) {
        onChangeCb = cb;
        return () => {};
      },
      async saveSettings() {
        if (saveMode === 'throw-msg') throw new Error('WRITE_DENIED');
        if (saveMode === 'throw-empty') throw {};
        if (saveMode === 'not-ok') return { ok: false, reason: 'ERR_QUOTA' };
        if (saveMode === 'null') return null;
        return { ok: true }; // without .snapshot
      },
    };
    const bridgeRt = createTranslatorRuntime({
      win,
      doc,
      hostAdapter,
      providerBundle,
      hostCapability: bridgeCap,
    });
    bridgeRt.start();
    // Duplicate start is idempotent
    assert.equal(bridgeRt.start().started, true);

    // Trigger applyHostSettingsSnapshot error branches
    onChangeCb({ status: 'error', reason: 'CORRUPT_JSON' });
    assert.equal(bridgeRt.getConfigSnapshot().failClosed, true);
    onChangeCb({ status: 'ok', data: { enabled: true } }); // missing provider
    assert.equal(bridgeRt.getStatus().lastError, 'MISSING_PROVIDER_ID');
    onChangeCb({ status: 'ok', data: { enabled: true, provider: '   ' } }); // blank provider
    assert.equal(bridgeRt.getStatus().lastError, 'MISSING_PROVIDER_ID');
    onChangeCb({ status: 'ok', data: { enabled: true, provider: 'bad!!' } }); // invalid provider
    assert.match(bridgeRt.getStatus().lastError, /INVALID_PROVIDER_ID/);

    // saveSettings validation & bridge error modes
    assert.equal((await bridgeRt.saveSettings(null)).reason, 'INVALID_SETTINGS_PATCH');
    assert.equal((await bridgeRt.saveSettings([])).reason, 'INVALID_SETTINGS_PATCH');
    assert.match((await bridgeRt.saveSettings({ provider: 'bad!!' })).reason, /INVALID_PROVIDER_ID/);

    saveMode = 'throw-msg';
    assert.equal((await bridgeRt.saveSettings({ provider: 'google-translate' })).reason, 'ERR_SETTINGS_SAVE_FAILED');
    saveMode = 'throw-empty';
    assert.equal((await bridgeRt.saveSettings({ provider: 'google-translate' })).reason, 'ERR_SETTINGS_SAVE_FAILED');
    saveMode = 'not-ok';
    assert.equal((await bridgeRt.saveSettings({ provider: 'google-translate' })).reason, 'ERR_SETTINGS_SAVE_FAILED');
    saveMode = 'null';
    assert.equal((await bridgeRt.saveSettings({ provider: 'google-translate' })).reason, 'ERR_SETTINGS_SAVE_FAILED');

    // ok without snapshot falls back to applyHostSettingsSnapshot({ status: 'ok', data: nextSettings })
    saveMode = 'ok-no-snap';
    const okNoSnap = await bridgeRt.saveSettings({ enabled: true, provider: 'google-translate', customProviders: [] });
    assert.equal(okNoSnap.ok, true);
    assert.equal(okNoSnap.persisted, true);
    assert.equal(bridgeRt.getStatus().enabled, true);

    let statusEventsAfterDispose = 0;
    bridgeRt.subscribeStatus(() => {
      statusEventsAfterDispose += 1;
    });
    bridgeRt.dispose();
    statusEventsAfterDispose = 0;
    // Snapshot after dispose is ignored: state, provider, and status listeners remain unchanged
    onChangeCb({ status: 'ok', data: { enabled: false, provider: 'local-llm' } });
    assert.equal(statusEventsAfterDispose, 0, 'onChangeCb after dispose must not emit status updates');
    assert.equal(bridgeRt.getStatus().disposed, true);
    assert.equal(bridgeRt.getStatus().enabled, true, 'onChangeCb after dispose must not mutate enabled flag');
    assert.equal(bridgeRt.getConfigSnapshot().provider, 'google-translate', 'onChangeCb after dispose must not mutate provider');

    // 3. Standalone runtime: declarative & imperative customProviders, cloudApiConfig & llmConfig subscribers,
    //    updateSettings branches (corrupted, missing, clearCache, invalid provider, unregistered provider, toggles),
    //    onTranslationError, scanAll error, and standalone saveSettings
    const cloudSubEvents = [];
    let scanShouldThrow = false;
    let triggerTranslateError = false;
    let fastPassShouldThrow = false;
    let triggerScanCount = 0;
    const customAdapter = {
      ...hostAdapter,
      createTriggerController(opts) {
        const ctrl = hostAdapter.createTriggerController(opts);
        return {
          ...ctrl,
          scanTriggerButtonsSync(arg) {
            triggerScanCount += 1;
            if (scanShouldThrow) throw new Error('trigger scan boom');
            if (fastPassShouldThrow) throw new Error('fastpass boom');
            return ctrl.scanTriggerButtonsSync(arg);
          },
        };
      },
      createThinkingTranslator(opts) {
        const tt = hostAdapter.createThinkingTranslator(opts);
        return {
          ...tt,
          scanThoughtBlocks() {
            if (triggerTranslateError) {
              triggerTranslateError = false;
              opts.translationService.translateText('Trigger provider failure for onTranslationError').catch(() => {});
              return;
            }
            return tt.scanThoughtBlocks();
          },
        };
      },
    };
    const customBundle = {
      ...providerBundle,
      createBuiltinProviders({ fetchFn, llmConfigPort, cloudApiConfigPort }) {
        // Exercise non-function subscribe & throwing subscribers
        llmConfigPort.subscribe('not-fn')();
        llmConfigPort.subscribe(() => { throw new Error('llm sub boom'); });
        cloudApiConfigPort.subscribe('not-fn')();
        cloudApiConfigPort.subscribe(() => { throw new Error('cloud sub boom'); });
        cloudApiConfigPort.subscribe((cfg) => cloudSubEvents.push(cfg.model));
        return [
          ...providerBundle.createBuiltinProviders({ fetchFn, llmConfigPort, cloudApiConfigPort }),
          {
            id: 'always-fail',
            async translate() {
              throw new Error('provider network down');
            },
          },
        ];
      },
    };

    const standaloneRt = createTranslatorRuntime({
      win,
      doc,
      hostAdapter: customAdapter,
      providerBundle: customBundle,
      onStatus() {
        throw new Error('onStatus boom');
      },
      settings: {
        enabled: true,
        provider: 'google-translate',
        customProviders: [
          {
            id: 'decl-ok',
            endpointUrl: 'http://127.0.0.1:9999/translate',
            bodyTemplate: { text: '{{text}}' },
            responsePath: 'text',
          },
          {
            id: 'decl-bad',
            endpointUrl: 'javascript:alert(1)',
            bodyTemplate: { text: '{{text}}' },
            responsePath: 'text',
          },
        ],
      },
    });
    try {
      // subscribeStatus non-fn + throwing listener
      standaloneRt.subscribeStatus('not-fn')();
      standaloneRt.subscribeStatus(() => { throw new Error('status listener boom'); });

      assert.ok(standaloneRt.getStatus().availableProviders.includes('decl-ok'));
      assert.equal(standaloneRt.getStatus().lastError, 'ERR_UNKNOWN');

      standaloneRt.start();

      // Register imperative custom provider, then update declarative list to remove 'decl-ok'
      const impId = standaloneRt.registerCustomProvider({
        id: 'imp-one',
        endpointUrl: 'http://127.0.0.1:9998/translate',
        bodyTemplate: { text: '{{text}}' },
        responsePath: 'text',
      });
      assert.equal(impId, 'imp-one');
      // Select decl-ok then remove it from customProviders -> triggers syncDesiredProviderFromExternal (line 676)
      standaloneRt.updateSettings({ provider: 'decl-ok' });
      standaloneRt.updateSettings({ customProviders: [] });
      assert.equal(standaloneRt.getStatus().availableProviders.includes('decl-ok'), false);
      assert.equal(standaloneRt.getStatus().availableProviders.includes('imp-one'), true);

      // Unregister builtin returns false
      assert.equal(standaloneRt.unregisterCustomProvider('google-translate'), false);

      // updateSettings with null, unregistered provider, clearCache, toggle changes, showThinking, cloudApiConfig
      const snapBeforeNull = standaloneRt.getConfigSnapshot();
      standaloneRt.updateSettings(null);
      assert.deepEqual(standaloneRt.getConfigSnapshot(), snapBeforeNull, 'updateSettings(null) must be a no-op');

      standaloneRt.updateSettings({ cloudApiConfig: { model: 'gpt-5-mini' }, llmConfig: { model: 'qwen3:8b' } });
      assert.ok(cloudSubEvents.includes('gpt-5-mini'));
      assert.equal(standaloneRt.getConfigSnapshot().llmConfig.model, 'qwen3:8b');
      assert.equal(standaloneRt.getConfigSnapshot().cloudApiConfig.model, 'gpt-5-mini');

      standaloneRt.updateSettings({ provider: 'future-unregistered-id' });
      assert.equal(standaloneRt.getConfigSnapshot().provider, 'future-unregistered-id');
      assert.equal(standaloneRt.getStatus().provider, 'future-unregistered-id');
      assert.equal(standaloneRt.getStatus().availableProviders.includes('future-unregistered-id'), false);

      standaloneRt.updateSettings({ provider: 'google-translate', clearCache: true });
      assert.equal(standaloneRt.getStatus().provider, 'google-translate');
      assert.equal(standaloneRt.getStatus().cacheSize, 0);

      standaloneRt.updateSettings({ translateThinking: false });
      assert.equal(standaloneRt.getConfigSnapshot().translateThinking, false);
      assert.equal(standaloneRt.getStatus().translateThinking, false);

      standaloneRt.updateSettings({ translateStaticUi: false });
      assert.equal(standaloneRt.getConfigSnapshot().translateStaticUi, false);
      assert.equal(standaloneRt.getStatus().translateStaticUi, false);

      standaloneRt.updateSettings({ showThinking: false });
      assert.equal(standaloneRt.getConfigSnapshot().showThinking, false);
      assert.equal(standaloneRt.getStatus().showThinking, false);
      assert.equal(doc.documentElement.getAttribute('data-agy-hide-thinking'), '1');

      // Trigger scanAll error path (lines 478-480), then recover scanError with clean scanAll
      scanShouldThrow = true;
      standaloneRt.scanAll();
      assert.equal(standaloneRt.getStatus().lastError, 'ERR_UNKNOWN');
      scanShouldThrow = false;
      standaloneRt.scanAll();
      assert.equal(standaloneRt.getStatus().lastError, null);

      // Trigger updateSettings failClosed branches (corrupted, missing, invalid provider)
      standaloneRt.updateSettings({ settingsCorrupted: true });
      assert.equal(standaloneRt.getConfigSnapshot().settingsCorrupted, true);
      standaloneRt.updateSettings({ settingsMissing: true });
      assert.equal(standaloneRt.getConfigSnapshot().settingsMissing, true);
      standaloneRt.updateSettings({ provider: 'bad!!' });
      assert.match(standaloneRt.getStatus().lastError || '', /INVALID_PROVIDER_ID/);

      // Standalone saveSettings recovers from failClosed
      const savedStandalone = await standaloneRt.saveSettings({
        enabled: true,
        translateThinking: true,
        translateStaticUi: true,
        provider: 'always-fail',
      });
      assert.equal(savedStandalone.ok, true);
      assert.equal(savedStandalone.persisted, false);

      // Trigger onTranslationError callback via always-fail provider (lines 347-348)
      triggerTranslateError = true;
      standaloneRt.scanAll();
      await flushMicrotasks(8);
      assert.equal(standaloneRt.getStatus().lastError, 'ERR_UNKNOWN');

      // Trigger scheduler onError callback via DOM mutation causing fastPass error (lines 504-505)
      fastPassShouldThrow = true;
      const mutNode = doc.createElement('div');
      mutNode.textContent = 'Trigger mutation';
      doc.body.appendChild(mutNode);
      await flushMicrotasks(12);
      assert.equal(standaloneRt.getStatus().lastError, 'ERR_UNKNOWN');
      fastPassShouldThrow = false;
      mutNode.remove();
    } finally {
      standaloneRt.dispose();
    }
    // scanAll after dispose is a strict no-op (zero trigger scans)
    const triggerScansAtDispose = triggerScanCount;
    standaloneRt.scanAll();
    assert.equal(triggerScanCount, triggerScansAtDispose, 'scanAll() after dispose must not invoke triggerController');

    // 4. Minimal providerBundle without createCustomProvider / signatures / builtinProviders throws on registerCustomProvider
    const minRt = createTranslatorRuntime({
      win,
      doc,
      hostAdapter: {
        createStoragePort: hostAdapter.createStoragePort,
        createDictionaryCatalog: hostAdapter.createDictionaryCatalog,
        createUiLocalizer: hostAdapter.createUiLocalizer,
        createTriggerController: hostAdapter.createTriggerController,
        createThinkingTranslator: hostAdapter.createThinkingTranslator,
      },
      providerBundle: {},
      settings: { enabled: true },
    });
    assert.throws(() => minRt.registerCustomProvider({ id: 'x' }), /does not support custom providers/);
    minRt.updateSettings({ llmConfig: { model: 'x' }, cloudApiConfig: { model: 'y' } });
    assert.equal(minRt.getConfigSnapshot().llmConfig.model, 'x');
    assert.equal(minRt.getConfigSnapshot().cloudApiConfig.model, 'y');
    minRt.dispose();
  } finally {
    closeWindowSafe(win);
  }
});

// =============================================================================
// 5. src/adapters/antigravity/quick-settings-ui.js
// =============================================================================

test('quick-settings-ui: pure helpers, validation error, statusbar fallback/errors, and fallback portal lifecycle', async () => {
  // Helper functions
  assert.equal(isTranslationActiveStatus({ enabled: true, translateStaticUi: false, translateThinking: false }), false);
  assert.deepEqual(deriveToggleSaveState({ translateStaticUi: false, translateThinking: false, showThinking: false }), {
    enabled: true,
    translateStaticUi: false,
    translateThinking: false,
    showThinking: false,
  });

  // computeStatusbarMeta custom provider & null provider
  const customMeta = computeStatusbarMeta({ enabled: true, provider: 'my-custom-provider-long-id' });
  assert.equal(customMeta.label, '번역:my-custom-prov');
  const unnamedMeta = computeStatusbarMeta({ enabled: true, provider: null });
  assert.equal(unnamedMeta.label, '번역:커스텀');

  // buildProbeUrl openai format with & without /v1
  assert.equal(buildProbeUrl('http://127.0.0.1:1234', 'openai'), 'http://127.0.0.1:1234/v1/models');
  assert.equal(buildProbeUrl('http://127.0.0.1:1234/v1/', 'openai'), 'http://127.0.0.1:1234/v1/models');
  assert.equal(buildProbeUrl('http://127.0.0.1:11434/v1', 'ollama'), 'http://127.0.0.1:11434/api/tags');

  // Missing required args throws
  assert.throws(() => createQuickSettingsUi({ win: null, doc: null, translator: null }), /requires win, doc, and translator/);

  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    let statusListeners = new Set();
    let currentStatus = {
      enabled: true,
      translateStaticUi: true,
      translateThinking: true,
      showThinking: true,
      provider: 'my-custom',
      cacheSize: 3,
      lastError: null,
    };
    let saveResult = { ok: false, reason: 'ERR_SETTINGS_WRITE_FAILED' };

    const mockTranslator = {
      getStatus: () => currentStatus,
      getConfigSnapshot: () => ({
        ...currentStatus,
        llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 15000, allowRemoteHttps: false },
        cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 },
        customProviders: [{ id: 'my-custom', label: '커스텀 엔진' }],
        failClosed: false,
        canSaveSettings: false,
      }),
      subscribeStatus(cb) {
        statusListeners.add(cb);
        return () => statusListeners.delete(cb);
      },
      async saveSettings() {
        return saveResult;
      },
      retranslateNow() {},
    };

    // Standalone (no hostCapability) -> uses createFallbackPortal
    const ui = createQuickSettingsUi({ win, doc, translator: mockTranslator, hostCapability: null });
    ui.start();

    // Dispatch blur and mousedown listeners
    win.dispatchEvent(new win.Event('blur'));
    doc.dispatchEvent(new win.MouseEvent('mousedown', { shiftKey: true }));

    // Open fallback portal -> shows ERR_HOST_SAVE_UNSUPPORTED feedback because canSaveSettings === false
    const portal = ui.openModal();
    assert.ok(portal);
    assert.equal(ui.isModalOpen(), true);
    const root = ui.getOpenModalRoot();
    assert.ok(root);
    assert.match(root.querySelector('[data-testid="ko-qs-status-badge"]').textContent, /활성 · my-custom/);
    assert.ok(root.querySelector('[data-testid="ko-qs-engine-my-custom"]'));
    assert.match(root.querySelector('[data-testid="ko-qs-feedback"]').textContent, /구버전/);

    // Calling openModal again while open updates feedback and returns same portal
    const samePortal = ui.openModal({ initialError: '이미 열림 오류' });
    assert.equal(samePortal, portal);
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').textContent, '이미 열림 오류');

    // Escape key with isComposing ignored, normal Escape closes fallback portal
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', isComposing: true }));
    assert.equal(ui.isModalOpen(), true);
    win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.equal(ui.isModalOpen(), false);
    // Double close on fallback portal is a safe no-op
    portal.close();
    assert.equal(ui.getOpenModalRoot(), null);

    // Fallback portal when shadowHost.attachShadow is unavailable (lines 827-828)
    const origCreateElement = doc.createElement.bind(doc);
    let strippedOnce = false;
    doc.createElement = function createElNoShadow(tag) {
      const el = origCreateElement(tag);
      if (!strippedOnce && tag === 'div') {
        strippedOnce = true;
        el.attachShadow = undefined;
      }
      return el;
    };
    try {
      const noShadowPortal = ui.openModal();
      assert.ok(noShadowPortal);
      assert.ok(noShadowPortal.bodyEl);
      ui.closeModal();
    } finally {
      doc.createElement = origCreateElement;
    }

    // Reopen and close via backdrop click on <dialog>
    const portal2 = ui.openModal();
    portal2.element.dispatchEvent(new win.MouseEvent('click'));
    assert.equal(ui.isModalOpen(), false);

    // toggleModal opens then closes
    assert.ok(ui.toggleModal());
    assert.equal(ui.isModalOpen(), true);
    assert.equal(ui.toggleModal(), null);
    assert.equal(ui.isModalOpen(), false);

    // toggleEngineQuick failure opens modal with formatted error message (all error codes)
    for (const [reason, expectedRe] of [
      ['ERR_SETTINGS_WRITE_FAILED', /저장하지 못했습니다/],
      ['ERR_SETTINGS_BRIDGE_NOT_BOUND', /신뢰된 설정 브리지/],
      ['ERR_SETTINGS_FILE_TOO_LARGE', /허용 한도를 초과/],
      ['ERR_UNKNOWN_XYZ', /저장 실패 \(ERR_SETTINGS_SAVE_FAILED\)/],
    ]) {
      saveResult = { ok: false, reason };
      await ui.toggleEngineQuick();
      assert.equal(ui.isModalOpen(), true);
      assert.match(ui.getOpenModalRoot().querySelector('[data-testid="ko-qs-feedback"]').textContent, expectedRe);
      ui.closeModal();
    }

    // Start twice is a no-op; dispose twice and post-dispose calls return safe defaults
    ui.start();
    ui.dispose();
    ui.dispose();
    assert.equal(ui.openModal(), null);
    assert.equal(ui.syncStatusbarButton(), false);
    assert.equal(await ui.toggleEngineQuick(), null);
  } finally {
    closeWindowSafe(win);
  }
});

test('quick-settings-ui: Pure V3 statusbar transitions, registerSettingsPage render/close, zero polling timer, and function disposers', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const timers = createFakeTimers();
  win.setInterval = timers.setInterval;
  win.clearInterval = timers.clearInterval;

  try {
    const doc = win.document;
    let regCmdCleanupCount = 0;
    const v3 = createPureV3Context({});
    // Return plain function cleanup from registerCommand to hit plain-function disposer path,
    // and omit v3 openModal so ui.openModal() exercises the fallback portal -> settingsPage transition
    v3.ctx.ui.registerCommand = () => () => {
      regCmdCleanupCount += 1;
    };
    delete v3.ctx.ui.openModal;

    const translator = {
      getStatus: () => ({ enabled: true, provider: 'google-translate', cacheSize: 0 }),
      getConfigSnapshot: () => ({
        enabled: true,
        translateStaticUi: true,
        translateThinking: true,
        showThinking: true,
        provider: 'google-translate',
        llmConfig: {},
        cloudApiConfig: {},
        customProviders: [],
        canSaveSettings: true,
      }),
      subscribeStatus: () => () => {},
      saveSettings: async () => ({ ok: true }),
      retranslateNow() {},
    };

    // Pass raw Pure V3 context directly (also exercises ctx.secrets direct fallback)
    const ui = createQuickSettingsUi({ win, doc, translator, hostCapability: v3.ctx });
    ui.start();

    // Pure V3 status item registered immediately
    assert.equal(v3.statusItems.length, 1);

    // Even if legacy window.statusbarAddons appears, v5.0.0 ignores it and preserves Pure V3 status item
    let legacyCalls = 0;
    win.statusbarAddons = {
      register() {
        legacyCalls += 1;
      },
      unregister() {},
    };
    assert.equal(ui.syncStatusbarButton(), true);
    assert.equal(legacyCalls, 0);
    assert.equal(v3.statusItems[0].disposed, false);

    // Exercise Tier-1 registerSettingsPage render & onClose
    assert.equal(v3.settingsPages.length, 1);
    const pageDef = v3.settingsPages[0].def;
    const canvasRoot = doc.createElement('div');
    doc.body.appendChild(canvasRoot);
    // Open a fallback modal first so render() closes the existing portal
    const prevPortal = ui.openModal();
    assert.equal(ui.isModalOpen(), true);
    assert.equal(prevPortal.element.isConnected, true);
    let handleClosed = 0;
    const handle1 = {
      close() {
        handleClosed += 1;
      },
    };
    pageDef.render(canvasRoot, handle1);
    assert.equal(prevPortal.element.isConnected, false, 'settings page render must close and detach existing fallback modal');
    // Clicking cancel inside settings page calls handle.close()
    canvasRoot.querySelector('[data-testid="ko-qs-cancel"]').click();
    assert.equal(handleClosed, 1);

    // Render again with handle without .close -> falls back to closeModal()
    const canvasRoot2 = doc.createElement('div');
    doc.body.appendChild(canvasRoot2);
    pageDef.render(canvasRoot2, {});
    assert.equal(ui.isModalOpen(), true);
    canvasRoot2.querySelector('[data-testid="ko-qs-cancel"]').click();
    assert.equal(ui.isModalOpen(), false, 'cancel button without handle.close must close active portal via closeModal()');
    pageDef.render(canvasRoot2, {});
    assert.equal(ui.isModalOpen(), true);
    pageDef.onClose();
    assert.equal(ui.isModalOpen(), false, 'settings page onClose must clear active portal state');

    ui.dispose();
    assert.equal(regCmdCleanupCount, 2);
    assert.equal(v3.statusItems[0].disposed, true);

    // v5.0.0 has ZERO legacy 500ms statusbar polling timer when hostCapability is absent
    delete win.statusbarAddons;
    const uiStandalone = createQuickSettingsUi({ win, doc, translator, hostCapability: null });
    uiStandalone.start();
    assert.equal(timers.intervals.size, 0, 'v5.0.0 must never start legacy statusbar polling intervals');
    assert.equal(uiStandalone.syncStatusbarButton(), false);
    uiStandalone.dispose();
  } finally {
    closeWindowSafe(win);
  }
});

test('quick-settings-ui: LLM & Cloud API validation errors, connection test failures, live model refresh, persistence modes, and Enter submit', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const timers = createFakeTimers();
  win.setTimeout = timers.setTimeout;
  win.clearTimeout = timers.clearTimeout;

  try {
    const doc = win.document;
    let persistenceMode = 'remote-bridge';
    let secretsAvailable = true;
    let hasKeyVal = true;
    let hasKeyThrows = false;
    let setKeyRes = { ok: true };
    let saveSettingsRes = { ok: true };
    let saveCalls = 0;

    const secretsFacade = {
      get available() {
        return secretsAvailable;
      },
      getPersistenceMode: () => persistenceMode,
      async set() {
        return setKeyRes;
      },
      async has() {
        if (hasKeyThrows) throw new Error('vault unreachable');
        return hasKeyVal;
      },
      async delete() {
        hasKeyVal = false;
        return true;
      },
    };

    let fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'm-1' }, { id: 'm-2' }] }) });
    const mockTranslator = {
      getStatus: () => ({ enabled: true, provider: 'cloud-api', cacheSize: 1 }),
      getConfigSnapshot: () => ({
        enabled: true,
        translateStaticUi: true,
        translateThinking: true,
        showThinking: true,
        provider: 'cloud-api',
        llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'openai', timeoutMs: 15000, allowRemoteHttps: false },
        cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 },
        customProviders: [],
        canSaveSettings: true,
      }),
      subscribeStatus: () => () => {},
      async saveSettings() {
        saveCalls += 1;
        return saveSettingsRes;
      },
      retranslateNow() {},
    };

    const ui = createQuickSettingsUi({
      win,
      doc,
      translator: mockTranslator,
      hostCapability: { secrets: secretsFacade },
      fetchFn: (url, opts) => fetchImpl(url, opts),
    });
    ui.openModal();
    await flushMicrotasks(8);
    const root = ui.getOpenModalRoot();

    // Persistence label: remote-bridge -> session-memory -> unknown -> throwing has()
    assert.match(root.querySelector('[data-testid="ko-qs-cloud-key-status"]').textContent, /Remote Bridge/);
    persistenceMode = 'session-memory';
    const presetSel = root.querySelector('[data-testid="ko-qs-cloud-preset"]');
    presetSel.value = 'anthropic';
    presetSel.dispatchEvent(new win.Event('change'));
    await flushMicrotasks(8);
    assert.match(root.querySelector('[data-testid="ko-qs-cloud-key-status"]').textContent, /세션 메모리/);
    assert.equal(root.querySelector('[data-testid="ko-qs-cloud-key-status"]').getAttribute('data-state'), 'warn');

    persistenceMode = 'custom-unknown';
    presetSel.value = 'openai';
    presetSel.dispatchEvent(new win.Event('change'));
    await flushMicrotasks(8);
    assert.match(root.querySelector('[data-testid="ko-qs-cloud-key-status"]').textContent, /미지원/);

    hasKeyThrows = true;
    presetSel.value = 'gemini';
    presetSel.dispatchEvent(new win.Event('change'));
    await flushMicrotasks(8);
    assert.equal(root.querySelector('[data-testid="ko-qs-cloud-key-status"]').textContent, '확인 실패');
    hasKeyThrows = false;
    presetSel.value = 'openai';
    presetSel.dispatchEvent(new win.Event('change'));
    await flushMicrotasks(8);

    // Select custom model mode, then refresh models -> exercises preserveCustomMode + !silent success/failure/errors
    const modelSel = root.querySelector('[data-testid="ko-qs-cloud-model-select"]');
    const modelInput = root.querySelector('[data-testid="ko-qs-cloud-model"]');
    const refreshBtn = root.querySelector('[data-testid="ko-qs-cloud-models-refresh"]');
    const apiKeyInput = root.querySelector('[data-testid="ko-qs-cloud-apikey"]');
    const cloudResult = root.querySelector('[data-testid="ko-qs-cloud-test-result"]');
    const cloudTestBtn = root.querySelector('[data-testid="ko-qs-cloud-test"]');
    const saveBtn = root.querySelector('[data-testid="ko-qs-save"]');
    const feedback = root.querySelector('[data-testid="ko-qs-feedback"]');

    modelSel.value = '__custom__';
    modelSel.dispatchEvent(new win.Event('change'));
    assert.equal(modelInput.hidden, false);

    // 1) Refresh models succeeds & preserves custom mode
    fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-5-mini' }] }),
      text: async () => JSON.stringify({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-5-mini' }] }),
    });
    refreshBtn.click();
    await flushMicrotasks(8);
    assert.match(cloudResult.textContent, /모델 목록 2개/);
    assert.equal(modelSel.value, '__custom__');
    assert.equal(modelInput.hidden, false);

    // 2) Refresh models fails with HTTP 401
    fetchImpl = async () => ({ ok: false, status: 401, text: async () => '{"error":{"message":"bad key"}}' });
    refreshBtn.click();
    await flushMicrotasks(8);
    assert.match(cloudResult.textContent, /모델 목록 불러오기 실패/);

    // 3) Refresh models with timeout abort firing mid-flight
    let abortedSeen = false;
    fetchImpl = (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        abortedSeen = true;
        reject(new Error('Aborted'));
      });
    });
    refreshBtn.click();
    await flushMicrotasks(6);
    timers.runAllTimeouts();
    await flushMicrotasks(6);
    assert.equal(abortedSeen, true);

    // 4) Refresh models when pending secret save fails
    apiKeyInput.value = 'sk-new-key';
    setKeyRes = { ok: false, reason: 'ERR_VAULT_LOCKED' };
    refreshBtn.click();
    await flushMicrotasks(8);
    assert.match(cloudResult.textContent, /ERR_SECRETS_SAVE_FAILED/);
    apiKeyInput.value = '';
    setKeyRes = { ok: true };

    // 5) Refresh models when no key stored
    hasKeyVal = false;
    refreshBtn.click();
    await flushMicrotasks(8);
    assert.match(cloudResult.textContent, /API 키를 입력한 뒤/);

    // 6) Cloud test button: missing model, secret save fail, missing key, probe failure, abort timeout
    modelInput.value = '';
    cloudTestBtn.click();
    await flushMicrotasks(6);
    assert.match(cloudResult.textContent, /모델을 선택하거나 직접 입력/);

    modelInput.value = 'gpt-4o-mini';
    apiKeyInput.value = 'sk-fail';
    setKeyRes = { ok: false, reason: 'ERR_KEY_FAIL' };
    cloudTestBtn.click();
    await flushMicrotasks(8);
    assert.match(cloudResult.textContent, /ERR_SECRETS_SAVE_FAILED/);
    apiKeyInput.value = '';
    setKeyRes = { ok: true };

    hasKeyVal = false;
    cloudTestBtn.click();
    await flushMicrotasks(8);
    assert.match(cloudResult.textContent, /API 키가 등록되지 않았습니다/);

    hasKeyVal = true;
    fetchImpl = async () => ({ ok: false, status: 403, text: async () => 'forbidden' });
    cloudTestBtn.click();
    await flushMicrotasks(8);
    assert.match(cloudResult.textContent, /연결 실패/);

    let cloudAborted = false;
    fetchImpl = (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        cloudAborted = true;
        reject(new Error('Aborted'));
      });
    });
    cloudTestBtn.click();
    await flushMicrotasks(6);
    timers.runAllTimeouts();
    await flushMicrotasks(6);
    assert.equal(cloudAborted, true);

    // 7) Save validation errors: LLM secret query, LLM timeout range, Cloud empty model, Cloud secret fail, saveSettings fail
    const urlInput = root.querySelector('[data-testid="ko-qs-llm-url"]');
    const timeoutInput = root.querySelector('[data-testid="ko-qs-llm-timeout"]');
    const llmTestBtn = root.querySelector('[data-testid="ko-qs-llm-test"]');
    const llmTestResult = root.querySelector('[data-testid="ko-qs-llm-test-result"]');

    urlInput.value = 'http://127.0.0.1:11434/?api_key=leak';
    saveBtn.click();
    await flushMicrotasks(4);
    assert.match(feedback.textContent, /비밀 쿼리 파라미터/);

    // LLM test button with invalid input
    llmTestBtn.click();
    await flushMicrotasks(4);
    assert.match(llmTestResult.textContent, /비밀 쿼리 파라미터/);

    urlInput.value = 'http://127.0.0.1:11434';
    timeoutInput.value = '100';
    saveBtn.click();
    await flushMicrotasks(4);
    assert.match(feedback.textContent, /1000~120000ms/);
    timeoutInput.value = '15000';

    // LLM test button: HTTP 503, OpenAI { data: [...] }, invalid JSON, network rejection, timeout abort
    fetchImpl = async () => ({ ok: false, status: 503 });
    llmTestBtn.click();
    await flushMicrotasks(6);
    assert.match(llmTestResult.textContent, /HTTP 503/);

    fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: 'a' }, { id: 'b' }] }) });
    llmTestBtn.click();
    await flushMicrotasks(6);
    assert.match(llmTestResult.textContent, /모델 2개 확인/);

    fetchImpl = async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } });
    llmTestBtn.click();
    await flushMicrotasks(6);
    assert.equal(llmTestResult.textContent, '연결 성공');

    fetchImpl = async () => { throw new Error('ECONNREFUSED'); };
    llmTestBtn.click();
    await flushMicrotasks(6);
    assert.match(llmTestResult.textContent, /ECONNREFUSED/);

    let llmAborted = false;
    fetchImpl = (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        llmAborted = true;
        reject(new Error('Aborted'));
      });
    });
    llmTestBtn.click();
    await flushMicrotasks(4);
    timers.runAllTimeouts();
    await flushMicrotasks(4);
    assert.equal(llmAborted, true);

    // Cloud save errors: empty model, secret save fail, translator.saveSettings failure
    modelInput.value = '';
    saveBtn.click();
    await flushMicrotasks(4);
    assert.match(feedback.textContent, /모델을 선택하거나 직접 입력/);

    modelInput.value = 'gpt-4o-mini';
    apiKeyInput.value = 'sk-bad';
    setKeyRes = { ok: false, reason: 'ERR_SECRET_REJECTED' };
    saveBtn.click();
    await flushMicrotasks(6);
    assert.match(feedback.textContent, /ERR_SECRETS_SAVE_FAILED/);

    // Toggle secretsFacade.available = false to exercise unavailable guards inside click/save handlers
    secretsAvailable = false;
    saveBtn.click();
    await flushMicrotasks(6);
    assert.match(feedback.textContent, /ERR_SECRETS_UNAVAILABLE/);

    refreshBtn.click();
    await flushMicrotasks(4);
    assert.match(cloudResult.textContent, /시크릿 저장소가 필요합니다/);

    cloudTestBtn.click();
    await flushMicrotasks(4);
    assert.match(cloudResult.textContent, /시크릿 저장소가 필요합니다/);

    secretsAvailable = true;
    apiKeyInput.value = '';
    setKeyRes = { ok: true };
    saveSettingsRes = { ok: false, reason: 'ERR_SETTINGS_WRITE_FAILED' };
    saveBtn.click();
    await flushMicrotasks(6);
    assert.match(feedback.textContent, /저장하지 못했습니다/);

    // IME-safe Enter key submit on text input
    saveSettingsRes = { ok: true };
    const prevSaveCalls = saveCalls;
    urlInput.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
    await flushMicrotasks(4);
    assert.equal(saveCalls, prevSaveCalls);

    urlInput.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter' }));
    await flushMicrotasks(6);
    assert.equal(saveCalls, prevSaveCalls + 1);
    assert.equal(ui.isModalOpen(), false);

    ui.dispose();

    // 8) Missing fetch API guards in handleTestConnection, handleTestCloudConnection, loadVendorCloudModels
    const origGlobalFetch = globalThis.fetch;
    const origWinFetch = win.fetch;
    let uiNoFetch;
    try {
      globalThis.fetch = undefined;
      win.fetch = undefined;
      uiNoFetch = createQuickSettingsUi({
        win,
        doc,
        translator: mockTranslator,
        hostCapability: { secrets: secretsFacade },
        fetchFn: null,
      });
    } finally {
      globalThis.fetch = origGlobalFetch;
      win.fetch = origWinFetch;
    }

    uiNoFetch.openModal();
    await flushMicrotasks(6);
    const nfRoot = uiNoFetch.getOpenModalRoot();
    nfRoot.querySelector('[data-testid="ko-qs-llm-test"]').click();
    await flushMicrotasks(4);
    assert.match(nfRoot.querySelector('[data-testid="ko-qs-llm-test-result"]').textContent, /fetch API/);

    nfRoot.querySelector('[data-testid="ko-qs-cloud-test"]').click();
    await flushMicrotasks(4);
    assert.match(nfRoot.querySelector('[data-testid="ko-qs-cloud-test-result"]').textContent, /fetch API/);

    nfRoot.querySelector('[data-testid="ko-qs-cloud-models-refresh"]').click();
    await flushMicrotasks(4);
    assert.match(nfRoot.querySelector('[data-testid="ko-qs-cloud-test-result"]').textContent, /fetch API/);

    uiNoFetch.dispose();
  } finally {
    closeWindowSafe(win);
  }
});
