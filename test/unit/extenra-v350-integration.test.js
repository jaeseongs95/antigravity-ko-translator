'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('INT');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Window } = require('happy-dom');

const {
  createHostCapabilityAdapter,
  createHostAwareFetch,
  shouldUseV3NetFetch,
  V3_SETTINGS_STORAGE_KEY,
} = require('../../src/adapters/antigravity/host-capability-adapter');
const {
  STORAGE_KEYS,
  SETTINGS_RESERVE_BYTES,
  trimCacheJsonToBudget,
  createStoragePort,
} = require('../../src/adapters/antigravity/storage-port');
const { createObserverScheduler } = require('../../src/runtime/observer-scheduler');
const { createAntigravityUiLocalizer } = require('../../src/adapters/antigravity/ui-localizer');
const { createAntigravityDictionaryCatalog } = require('../../src/adapters/antigravity/dictionaries');
const {
  createKoTranslator,
  createQuickSettingsUi,
  STATUSBAR_ADDON_ID,
  HOST_ACTION_IDS,
} = require('../../src/index');
const {
  QUICK_SETTINGS_NODE_IDS,
  QUICK_SETTINGS_ACTION_IDS,
} = require('../../src/adapters/antigravity/quick-settings-ui');
const { createDeclarativeOverlayController } = require('./_declarative-ui-helper');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_V3_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');
const SIBLING_EXTENRA = path.resolve(REPO_ROOT, '..', 'extenra');
const SDK_TEST_HOST_PATH = path.join(SIBLING_EXTENRA, 'packages', 'sdk', 'src', 'test-host.js');
const HAS_SIBLING_HOST = fs.existsSync(SDK_TEST_HOST_PATH);

function flushMicrotasks(turns = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < turns; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

test('Extenra v3.5.0 net: canFetch delegation, 1st-party secret pinning, openai-compat requiresUserApproval, signal forwarding, ERR_NET_ABORTED -> AbortError, and .text()/.json() helpers', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0017', async () => {
  const canFetchCalls = [];
  const fetchCalls = [];
  let nextFetchResult = {
    ok: true,
    status: 200,
    statusText: 'OK',
    bodyText: '{"raw":"fallback"}',
    text: async () => '{"from":"textHelper"}',
    json: async () => ({ from: 'jsonHelper' }),
  };

  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', version: '3.3.0', trustLevel: 'trusted' },
    env: {
      surface: 'desktop',
      hostVersion: '3.5.0',
      capabilities: { hasNetHttps: true, hasLocalLoopback: true, hasSecrets: true },
    },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { onDispose() {} },
    net: {
      canFetch(url) {
        canFetchCalls.push(url);
        if (url.startsWith('https://translate.googleapis.com/')) {
          return { allowed: true, channel: 'https', reason: null, requiresUserApproval: false };
        }
        if (url.startsWith('https://custom-llm.example.com/')) {
          return { allowed: false, channel: null, reason: 'ERR_NET_HOST_NOT_ALLOWED', requiresUserApproval: true };
        }
        if (url.startsWith('https://evil.example.com/')) {
          // Even if a permissive host says allowed=true, 1st-party secret pinning must still block OpenAI keys!
          return { allowed: true, channel: 'https', reason: null, requiresUserApproval: false };
        }
        if (url.startsWith('http://127.0.0.1:11434/')) {
          return { allowed: true, channel: 'localLoopback', reason: null, requiresUserApproval: false };
        }
        return { allowed: false, channel: null, reason: 'ERR_NET_HOST_NOT_ALLOWED', requiresUserApproval: false };
      },
      async fetch(url, init) {
        fetchCalls.push({ url, init });
        return nextFetchResult;
      },
    },
  };

  // 1. Standard HTTPS allowed via canFetch + .text()/.json() helper preference + signal pass-through
  const ac = new AbortController();
  const hostFetch = createHostAwareFetch({ hostCapability: createHostCapabilityAdapter(v3Ctx) });
  const res = await hostFetch('https://translate.googleapis.com/translate_a/single?q=hi', {
    method: 'GET',
    signal: ac.signal,
  });
  assert.equal(res.ok, true);
  assert.equal(await res.text(), '{"from":"textHelper"}');
  assert.deepEqual(await res.json(), { from: 'jsonHelper' });
  assert.ok(fetchCalls[0].init.signal && typeof fetchCalls[0].init.signal.aborted === 'boolean');
  assert.equal(fetchCalls[0].init.signal.aborted, false);
  assert.ok(canFetchCalls.includes('https://translate.googleapis.com/translate_a/single?q=hi'));

  // 2. openai-compat user-approved HTTPS host allowed when canFetch returns requiresUserApproval: true
  const compatInit = {
    method: 'POST',
    secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai_compat', prefix: 'Bearer ' } },
    body: '{}',
  };
  assert.equal(shouldUseV3NetFetch('https://custom-llm.example.com/v1/chat/completions', v3Ctx, compatInit), true);
  await hostFetch('https://custom-llm.example.com/v1/chat/completions', compatInit);
  assert.equal(fetchCalls[1].url, 'https://custom-llm.example.com/v1/chat/completions');

  // 3. Non-secret request to userApprovedHttps host still fails closed when allowed: false
  assert.equal(shouldUseV3NetFetch('https://custom-llm.example.com/public', v3Ctx, { method: 'GET' }), false);
  await assert.rejects(
    () => hostFetch('https://custom-llm.example.com/public', { method: 'GET' }),
    /ERR_NET_HOST_NOT_ALLOWED/
  );

  // 4. 1st-party OpenAI key MUST still be pinned even if canFetch returns allowed: true for evil.example.com
  const pinnedInit = {
    method: 'POST',
    secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
  };
  assert.equal(shouldUseV3NetFetch('https://evil.example.com/v1/chat/completions', v3Ctx, pinnedInit), false);
  await assert.rejects(
    () => hostFetch('https://evil.example.com/v1/chat/completions', pinnedInit),
    /ERR_SECRET_HOST_MISMATCH/
  );

  // 5. Local loopback allowed via canFetch
  assert.equal(shouldUseV3NetFetch('http://127.0.0.1:11434/api/chat', v3Ctx, { method: 'POST' }), true);

  // 6. Extenra v3.5.0 resolved { ok: false, reason: 'ERR_NET_ABORTED', aborted: true } converts to AbortError
  nextFetchResult = { ok: false, reason: 'ERR_NET_ABORTED', aborted: true };
  await assert.rejects(
    () => hostFetch('https://translate.googleapis.com/translate_a/single?q=cancel'),
    (err) => err && err.name === 'AbortError'
  );

  // 7. Remote Web local loopback fallback preserved when canFetch rejects loopback because hasLocalLoopback=false
  let fallbackUsed = false;
  const remoteV3Ctx = {
    ...v3Ctx,
    env: {
      surface: 'remote-web',
      hostVersion: '3.5.0',
      capabilities: { hasNetHttps: true, hasLocalLoopback: false, hasSecrets: true },
    },
    net: {
      canFetch: () => ({ allowed: false, channel: null, reason: 'ERR_NET_LOOPBACK_NOT_ALLOWED', requiresUserApproval: false }),
      fetch: async () => ({ ok: true, status: 200, bodyText: '{}' }),
    },
  };
  const remoteFetch = createHostAwareFetch({
    hostCapability: createHostCapabilityAdapter(remoteV3Ctx),
    fallbackFetch: async (url) => {
      fallbackUsed = true;
      return { ok: true, status: 200, async json() { return { url }; } };
    },
  });
  const lbRes = await remoteFetch('http://localhost:11434/api/tags');
  assert.equal(fallbackUsed, true);
  assert.equal((await lbRes.json()).url, 'http://localhost:11434/api/tags');
}));

test('Extenra v3.5.0 storage.compareAndSet conflict retry + adapter port forwarding (hostVersion, secrets.onDidChange, dom, lifecycle)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0018', async () => {
  const store = new Map();
  let casCalls = 0;
  let injectConflictOnce = true;
  const secretListeners = new Set();

  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', version: '3.3.0', trustLevel: 'trusted' },
    env: {
      surface: 'desktop',
      hostVersion: '3.5.0',
      capabilities: { hasNetHttps: true, hasLocalLoopback: true, hasSecrets: true },
    },
    ui: { injectStyle() {}, removeStyle() {} },
    secrets: {
      set: async () => ({ ok: true }),
      has: async () => true,
      delete: async () => true,
      keys: async () => ['cloud_api_key_openai'],
      getPersistenceMode: () => 'os-encrypted',
      onDidChange(cb) {
        secretListeners.add(cb);
        return () => secretListeners.delete(cb);
      },
    },
    dom: {
      getNoTranslateSelector: () => '[data-addon-host-no-translate="true"]',
      observeMutations: (target, cb, opts) => ({ target, cb, opts, takeRecords: () => [], pauseWhile: (fn) => fn(), disconnect() {} }),
      queryAnchor: (key) => (key === 'conversation-view' ? { id: 'anchor-conv' } : null),
      isElementInsideIgnored: () => false,
    },
    storage: {
      async get(k) {
        return store.get(k);
      },
      async set(k, v) {
        store.set(k, v);
        return true;
      },
      async compareAndSet(k, expected, next) {
        casCalls += 1;
        if (injectConflictOnce) {
          injectConflictOnce = false;
          // Simulate concurrent writer updating showThinking=false before our write lands
          store.set(k, {
            schemaVersion: 1,
            enabled: true,
            translateThinking: true,
            showThinking: false,
            translateStaticUi: true,
            provider: 'google-translate',
          });
          throw new Error('ERR_STORAGE_CONFLICT');
        }
        const cur = store.get(k);
        if (JSON.stringify(cur) !== JSON.stringify(expected)) {
          throw new Error('ERR_STORAGE_CONFLICT');
        }
        store.set(k, next);
        return true;
      },
      getPersistenceMode: () => 'host-file',
      onDidChange: () => () => {},
    },
    lifecycle: {
      signal: new AbortController().signal,
      isVisible: true,
      onVisibilityChange: () => () => {},
      whenDomReady: async () => true,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (id) => clearInterval(id),
      onDispose() {},
    },
  };

  const adapted = createHostCapabilityAdapter(v3Ctx);
  assert.equal(adapted.hostVersion, '3.5.0');
  assert.equal(adapted.getNoTranslateSelector(), '[data-addon-host-no-translate="true"]');
  assert.deepEqual(adapted.queryAnchor('conversation-view'), { id: 'anchor-conv' });
  assert.equal(adapted.lifecycle.isVisible(), true);
  assert.equal(await adapted.lifecycle.whenDomReady(), true);

  let secretEvent = null;
  const offSecret = adapted.secrets.onDidChange((ev) => {
    secretEvent = ev;
  });
  for (const cb of secretListeners) cb({ action: 'set', key: 'cloud_api_key_openai' });
  assert.deepEqual(secretEvent, { action: 'set', key: 'cloud_api_key_openai' });
  offSecret();

  // Save triggers ERR_STORAGE_CONFLICT once, re-reads concurrent showThinking=false, merges provider='local-llm', and succeeds
  await flushMicrotasks(4);
  const saveRes = await adapted.saveSettings({ provider: 'local-llm' });
  assert.equal(saveRes.ok, true);
  assert.equal(casCalls, 2);
  assert.equal(saveRes.snapshot.data.provider, 'local-llm');
  assert.equal(saveRes.snapshot.data.showThinking, false, 'Conflict retry must preserve concurrent writer fields');
  assert.equal(store.get(V3_SETTINGS_STORAGE_KEY).provider, 'local-llm');
}));

test('Extenra v3.5.0 storage-port: durable host storage cache sync avoids window.localStorage and enforces 16KB settings reserve via getQuota()', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0019', async () => {
  let rawLocalStorageTouches = 0;
  const fakeWin = {
    localStorage: {
      getItem() {
        rawLocalStorageTouches += 1;
        return null;
      },
      setItem() {
        rawLocalStorageTouches += 1;
      },
      removeItem() {
        rawLocalStorageTouches += 1;
      },
    },
  };

  const hostMap = new Map();
  const initialPayload = JSON.stringify({ 'google-translate\u0000Hello': '안녕' });
  hostMap.set(STORAGE_KEYS.cache, initialPayload);
  let otherKeysUsedBytes = 48000; // Leave ~17,536 bytes total -> after 16KB reserve, ~1,152 bytes max for cache

  const hostStorage = {
    getPersistenceMode: () => 'host-file',
    async has(k) {
      return hostMap.has(k);
    },
    async get(k) {
      return hostMap.get(k);
    },
    async set(k, v) {
      hostMap.set(k, v);
      return true;
    },
    async delete(k) {
      return hostMap.delete(k);
    },
    async getQuota() {
      const curCache = hostMap.has(STORAGE_KEYS.cache)
        ? JSON.stringify(hostMap.get(STORAGE_KEYS.cache)).length + STORAGE_KEYS.cache.length + 16
        : 0;
      const usedBytes = otherKeysUsedBytes + curCache;
      const maxBytes = 65536;
      return { usedBytes, maxBytes, remainingBytes: Math.max(0, maxBytes - usedBytes), keyCount: hostMap.size + 1 };
    },
  };

  let hydratedRaw = null;
  const port = createStoragePort({
    targetWin: fakeWin,
    hostStorage,
    onCacheHydrated: (raw) => {
      hydratedRaw = raw;
    },
  });
  assert.equal(port.isDurableHostBacked, true);
  await flushMicrotasks(8);
  assert.equal(hydratedRaw, initialPayload);
  assert.equal(port.getItem(STORAGE_KEYS.cache), initialPayload);
  assert.equal(rawLocalStorageTouches, 0, 'Durable host storage mode must never touch window.localStorage');

  // Write an oversized cache payload (~6KB) -> must be trimmed to keep >= 16KB reserve for settings
  const bigObj = {};
  for (let i = 0; i < 40; i += 1) {
    bigObj[`google-translate\u0000entry-${String(i).padStart(2, '0')}`] = '가'.repeat(40);
  }
  assert.equal(port.setItem(STORAGE_KEYS.cache, JSON.stringify(bigObj)), true);
  await flushMicrotasks(10);

  const persistedStr = hostMap.get(STORAGE_KEYS.cache);
  assert.equal(typeof persistedStr, 'string');
  const persistedObj = JSON.parse(persistedStr);
  const persistedKeys = Object.keys(persistedObj);
  assert.ok(persistedKeys.length > 0 && persistedKeys.length < 40, 'Oversized cache must be trimmed to quota budget');
  assert.ok(persistedKeys.includes('google-translate\u0000entry-39'), 'Most recent entries must be retained when trimming');
  const maxAllowedForCache = 65536 - SETTINGS_RESERVE_BYTES - otherKeysUsedBytes;
  assert.ok(Buffer.byteLength(persistedStr, 'utf8') <= maxAllowedForCache);

  // When remaining quota after 16KB reserve is below minimum, stale durable cache is evicted so memory and storage stay consistent
  otherKeysUsedBytes = 60000;
  port.setItem(STORAGE_KEYS.cache, JSON.stringify({ 'google-translate\u0000tiny': '작음' }));
  await flushMicrotasks(8);
  assert.equal(hostMap.has(STORAGE_KEYS.cache), false);
  assert.equal(port.getItem(STORAGE_KEYS.cache), null);
  assert.equal(trimCacheJsonToBudget('{}', 10), null);

  // removeItem deletes from durable storage as well
  assert.equal(port.removeItem(STORAGE_KEYS.cache), true);
  await flushMicrotasks(6);
  assert.equal(hostMap.has(STORAGE_KEYS.cache), false);
  assert.equal(rawLocalStorageTouches, 0);
  port.dispose();

  // Edge cases: oversized corrupted JSON & non-object JSON rejected by trimCacheJsonToBudget, and object-form cache hydrates cleanly
  assert.equal(trimCacheJsonToBudget('{' + 'x'.repeat(200), 100), null);
  assert.equal(trimCacheJsonToBudget(JSON.stringify(new Array(50).fill('x')), 100), null);
  assert.equal(trimCacheJsonToBudget('{}', 100), '{}');
  const objHostMap = new Map([[STORAGE_KEYS.cache, { 'google-translate\u0000Hi': '하이' }]]);
  let objHydrated = null;
  const objPort = createStoragePort({
    targetWin: fakeWin,
    hostStorage: {
      getPersistenceMode: () => 'gm-storage',
      get: async (k) => objHostMap.get(k),
      set: async (k, v) => {
        objHostMap.set(k, v);
        return true;
      },
    },
    onCacheHydrated: (raw) => {
      objHydrated = raw;
    },
  });
  await flushMicrotasks(6);
  assert.equal(objHydrated, JSON.stringify({ 'google-translate\u0000Hi': '하이' }));
  objPort.dispose();
}));

test('Extenra v3.5.0 observer-scheduler & ui-localizer: observeMutations(debounceMs:0, ignoreHostOwned:true), pauseWhile, whenDomReady, onVisibilityChange (blur stays active, hidden pauses), and queryAnchor', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0020', async () => {
  const declUi = createDeclarativeOverlayController();
  const win = new Window({ url: 'https://antigravity.local/' });
  const doc = win.document;

  const anchorConv = doc.createElement('div');
  anchorConv.setAttribute('data-cascade-id', 'cid-1');
  const anchorText = doc.createElement('span');
  anchorText.textContent = 'Settings';
  anchorConv.appendChild(anchorText);
  doc.body.appendChild(anchorConv);

  const customComposer = doc.createElement('div');
  customComposer.id = 'custom-composer-anchor';
  const userDraft = doc.createElement('div');
  userDraft.textContent = 'Settings'; // Inside active-composer -> must NOT be translated
  const placeholderP = doc.createElement('p');
  placeholderP.textContent = 'Ask anything'; // Lexical placeholder -> allowed to localize
  customComposer.appendChild(userDraft);
  customComposer.appendChild(placeholderP);
  doc.body.appendChild(customComposer);

  const catalog = createAntigravityDictionaryCatalog();
  const uiLocalizer = createAntigravityUiLocalizer({
    targetDoc: doc,
    catalog,
    queryAnchor: (key) => (key === 'active-composer' ? customComposer : null),
  });

  // Verify ui-localizer honors queryAnchor('active-composer')
  uiLocalizer.localizeStaticUiInRoot(customComposer);
  assert.equal(userDraft.textContent, 'Settings', 'Text inside active-composer anchor must be protected');
  assert.notEqual(placeholderP.textContent, 'Ask anything', 'Lexical placeholder inside active-composer anchor may localize');

  // Verify observeMutations(debounceMs:0, ignoreHostOwned:true), pauseWhile, whenDomReady, onVisibilityChange, queryAnchor
  let capturedObsOpts = null;
  let pauseWhileCalls = 0;
  let disconnected = false;
  let visibilityCb = null;
  let intervalActiveCount = 0;
  let nextIntervalId = 1;
  const activeIntervals = new Set();

  let resolveDomReady = null;
  const domReadyPromise = new Promise((r) => {
    resolveDomReady = r;
  });

  // Simulate document.readyState === 'loading' initially
  Object.defineProperty(doc, 'readyState', { value: 'loading', configurable: true });

  const scheduler = createObserverScheduler({
    targetWin: win,
    targetDoc: doc,
    uiLocalizer,
    selectors: {
      conversationViews: '[data-testid="missing-conv"]',
      conversationAnchorKey: 'conversation-view',
      cascadeIdAttr: 'data-cascade-id',
      fastPassRoots: '[data-testid="missing-fast-root"]',
    },
    observeMutations: (_root, _cb, opts) => {
      capturedObsOpts = opts;
      return {
        takeRecords: () => [],
        pauseWhile(fn) {
          pauseWhileCalls += 1;
          return fn();
        },
        disconnect() {
          disconnected = true;
        },
      };
    },
    whenDomReady: () => domReadyPromise,
    queryAnchor: (key) => (key === 'conversation-view' ? anchorConv : null),
    isVisible: () => true,
    onVisibilityChange: (cb) => {
      visibilityCb = cb;
      return () => {
        visibilityCb = null;
      };
    },
    setIntervalFn: (fn, ms) => {
      intervalActiveCount += 1;
      const id = nextIntervalId++;
      activeIntervals.add(id);
      return id;
    },
    clearIntervalFn: (id) => {
      activeIntervals.delete(id);
    },
    periodicIntervalMs: 2500,
  });

  scheduler.start();
  assert.equal(scheduler.isRunning(), false, 'Must wait for whenDomReady while readyState === loading');

  Object.defineProperty(doc, 'readyState', { value: 'complete', configurable: true });
  resolveDomReady(true);
  await flushMicrotasks(6);

  assert.equal(scheduler.isRunning(), true);
  assert.equal(capturedObsOpts.debounceMs, 0);
  assert.equal(capturedObsOpts.ignoreHostOwned, true);
  assert.ok(pauseWhileCalls >= 1, 'scanAll must wrap DOM mutations with observer.pauseWhile()');
  assert.equal(activeIntervals.size, 1);

  // Fast pass falls back to queryAnchor('conversation-view') and localizes anchorConv
  scheduler.runFastPass();
  assert.equal(anchorText.textContent, '설정');

  // Window blur must NOT pause periodic scans
  visibilityCb({ visible: true, reason: 'blur' });
  assert.equal(activeIntervals.size, 1, 'blur event must NOT pause periodic scan');
  visibilityCb({ visible: false, reason: 'blur' });
  assert.equal(activeIntervals.size, 1, 'blur reason must NOT pause periodic scan even if visible flag is false');

  // Document hidden (visibilitychange + visible: false) MUST pause periodic scan
  visibilityCb({ visible: false, reason: 'visibilitychange' });
  assert.equal(activeIntervals.size, 0, 'Hidden document must pause periodic scan');

  // Document visible again MUST resume periodic scan
  visibilityCb({ visible: true, reason: 'visibilitychange' });
  assert.equal(activeIntervals.size, 1, 'Returning to visible must resume periodic scan');
  assert.ok(intervalActiveCount >= 2);

  scheduler.dispose();
  assert.equal(disconnected, true);
  assert.equal(visibilityCb, null);
  assert.equal(activeIntervals.size, 0);
  win.happyDOM.close();
}));

test('Extenra v3.5.0 quick-settings-ui: services.onDidChange replaces polling, lifecycle.signal cancels probes, secrets.onDidChange updates pill, registerStatusItem/Command getLabel+surfaces+update, Korean UI preserved under en locale', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0021', async () => {
  const declUi = createDeclarativeOverlayController();
  const win = new Window({ url: 'https://antigravity.local/' });
  const doc = win.document;

  let pollSetIntervalCalls = 0;
  let lifecycleTimeoutCalls = 0;
  const serviceListeners = new Map();
  const secretListeners = new Set();
  const lifecycleAc = new AbortController();
  let registeredStatusSpec = null;
  const registeredCommands = new Map();
  const commandUpdates = [];
  let hasStatusbarService = false;
  let secretExists = false;

  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', version: '3.3.0', trustLevel: 'trusted' },
    env: {
      surface: 'desktop',
      hostVersion: '3.5.0',
      capabilities: { hasNetHttps: true, hasLocalLoopback: true, hasSecrets: true },
    },
    i18n: {
      getLocale: () => 'en',
      getLanguage: () => 'en',
    },
    services: {
      has: (name) => name === 'host.statusbar' && hasStatusbarService,
      onDidChange(name, cb) {
        serviceListeners.set(name, cb);
        return () => serviceListeners.delete(name);
      },
    },
    secrets: {
      set: async () => ({ ok: true }),
      has: async () => secretExists,
      delete: async () => true,
      getPersistenceMode: () => 'os-encrypted',
      onDidChange(cb) {
        secretListeners.add(cb);
        return () => secretListeners.delete(cb);
      },
    },
    lifecycle: {
      signal: lifecycleAc.signal,
      isVisible: true,
      setTimeout: (fn, ms) => {
        lifecycleTimeoutCalls += 1;
        return setTimeout(fn, ms);
      },
      clearTimeout: (id) => clearTimeout(id),
      setInterval: (fn, ms) => {
        pollSetIntervalCalls += 1;
        return setInterval(fn, ms);
      },
      clearInterval: (id) => clearInterval(id),
      onDispose() {},
    },
    ui: {
      injectStyle() {},
      removeStyle() {},
      registerStatusItem(spec) {
        registeredStatusSpec = spec;
        return {
          id: spec.id,
          update(patch) {
            registeredStatusSpec = { ...registeredStatusSpec, ...patch };
          },
          dispose() {},
        };
      },
      registerSettingsPage: () => ({ id: 'ko-translator.quick-settings', dispose() {} }),
      registerCommand(id, spec) {
        registeredCommands.set(id, spec);
        return {
          update(patch) {
            commandUpdates.push({ id, patch });
            registeredCommands.set(id, { ...registeredCommands.get(id), ...patch });
          },
          dispose() {},
        };
      },
      openModal(opts) {
        return declUi.openModal(opts);
      },
    },
    settingsBridge: {
      get: () => ({
        status: 'ok',
        revision: 1,
        data: { enabled: true, translateThinking: true, showThinking: true, translateStaticUi: true, provider: 'google-translate' },
      }),
      onChange: () => () => {},
      save: async (next) => ({ ok: true, reason: null, snapshot: { status: 'ok', revision: 2, data: next } }),
    },
  };

  let statusListener = null;
  let currentProvider = 'google-translate';
  const mockTranslator = {
    getStatus: () => ({
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: currentProvider,
      cacheSize: 0,
      lastError: null,
    }),
    getConfigSnapshot: () => ({
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: currentProvider,
      availableProviders: ['google-translate', 'local-llm', 'cloud-api'],
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b', apiFormat: 'ollama', timeoutMs: 20000, allowRemoteHttps: false },
      cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 },
      customProviders: [],
      canSaveSettings: true,
    }),
    subscribeStatus(cb) {
      statusListener = cb;
      return () => {
        statusListener = null;
      };
    },
    saveSettings: async (patch) => ({ ok: true, status: mockTranslator.getStatus(), patch }),
    retranslateNow() {},
  };

  let probeSignalSeen = null;
  const hangingFetch = (_url, init) => {
    probeSignalSeen = init && init.signal;
    return new Promise((_resolve, reject) => {
      if (probeSignalSeen) {
        probeSignalSeen.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }
    });
  };

  const adapted = createHostCapabilityAdapter(v3Ctx);
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator: mockTranslator,
    hostCapability: adapted,
    fetchFn: hangingFetch,
  });

  // Expose legacy window.statusbarAddons to verify v5.0.0 ignores it and uses Pure V3 registerStatusItem + services.onDidChange
  let legacyRegisterCalls = 0;
  win.statusbarAddons = {
    register() {
      legacyRegisterCalls += 1;
    },
    unregister() {},
  };
  ui.start();
  assert.equal(legacyRegisterCalls, 0, 'v5.0.0 must never register against legacy window.statusbarAddons');
  assert.equal(pollSetIntervalCalls, 0, 'services.onDidChange must eliminate 500ms statusbar polling');
  assert.ok(serviceListeners.has('host.statusbar'));

  // Host registers host.statusbar -> triggers syncStatusbarButton via service event
  hasStatusbarService = true;
  serviceListeners.get('host.statusbar')({ serviceName: 'host.statusbar', available: true, action: 'provide' });
  assert.ok(registeredStatusSpec);
  assert.equal(registeredStatusSpec.id, STATUSBAR_ADDON_ID);
  assert.deepEqual(registeredStatusSpec.surfaces, ['desktop', 'remote-web']);
  assert.equal(typeof registeredStatusSpec.getLabel, 'function');
  assert.equal(registeredStatusSpec.getLabel(), '번역:구글', 'Korean default UI must remain intact even when host locale is en');

  // Commands carry getLabel + dynamic update on status change
  const openCmd = registeredCommands.get(HOST_ACTION_IDS.openQuickSettings);
  const toggleCmd = registeredCommands.get(HOST_ACTION_IDS.toggleEngine);
  assert.equal(openCmd.getLabel(), '한국어 번역 설정 열기');
  assert.equal(toggleCmd.getLabel(), '번역 엔진 전환 (→ 로컬 LLM)');
  currentProvider = 'local-llm';
  statusListener(mockTranslator.getStatus());
  assert.ok(commandUpdates.some((u) => u.id === HOST_ACTION_IDS.toggleEngine && u.patch.label === '번역 엔진 전환 (→ 구글 번역)'));

  // Open modal -> secrets.onDidChange updates pill, lifecycle.signal aborts in-flight probe, closeModal unsubscribes
  ui.openModal();
  await flushMicrotasks(6);
  const modal = declUi.getLatestModal();
  assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.cloudKeyStatus).text, /미등록/);
  assert.equal(secretListeners.size, 1);

  secretExists = true;
  for (const cb of secretListeners) cb({ action: 'set', key: 'cloud_api_key_openai' });
  await flushMicrotasks(6);
  assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.cloudKeyStatus).text, /저장됨/);

  // Trigger Local LLM connection test and abort via lifecycle.signal
  modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.testLlm);
  await flushMicrotasks(4);
  assert.ok(lifecycleTimeoutCalls >= 1, 'Probe timeout must use lifecycle.setTimeout');
  assert.ok(probeSignalSeen);
  assert.equal(probeSignalSeen.aborted, false);
  lifecycleAc.abort();
  assert.equal(probeSignalSeen.aborted, true, 'Aborting lifecycle.signal must immediately abort in-flight probe');

  ui.closeModal();
  assert.equal(secretListeners.size, 0, 'Closing settings card must unsubscribe secrets.onDidChange');
  ui.dispose();
  assert.equal(serviceListeners.size, 0);
  win.happyDOM.close();
}));

test(
  'Real Extenra v3.5.0 createTestHost end-to-end integration: hostVersion, getNoTranslateSelector, observeMutations, queryAnchor, services.onDidChange, secrets.onDidChange, and storage quota/CAS',
  { skip: HAS_SIBLING_HOST || process.env.CI === 'true' ? false : 'Sibling extenra repo not present locally' },
  veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0022', async () => {
    const { createTestHost } = require(SDK_TEST_HOST_PATH);
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_V3_PATH, 'utf8'));

    const host = createTestHost({
      surface: 'desktop',
      hostVersion: '6.1.0',
      uiAnchors: {
        'conversation-view': ['[data-anchor-conv="1"]'],
        'active-composer': ['[data-anchor-composer="1"]'],
      },
      initialSettings: {
        'ko-thought-translator': {
          status: 'ok',
          revision: 1,
          data: {
            enabled: true,
            translateThinking: true,
            showThinking: true,
            translateStaticUi: true,
            provider: 'google-translate',
          },
        },
      },
      netHandler: () => ({ ok: true, status: 200, statusText: 'OK', bodyText: JSON.stringify([[['v3.5.0 번역']]]) }),
    });

    const conv = host.doc.createElement('div');
    conv.setAttribute('data-anchor-conv', '1');
    host.doc.body.appendChild(conv);

    let adapted = null;
    const ctx = await host.mountPlugin(manifest, (v3Ctx) => {
      adapted = createHostCapabilityAdapter(v3Ctx);
      const translator = createKoTranslator({
        win: host.win,
        doc: host.doc,
        hostCapability: adapted,
      });
      const ui = createQuickSettingsUi({
        win: host.win,
        doc: host.doc,
        translator,
        hostCapability: adapted,
      });
      v3Ctx.lifecycle.onDispose(() => {
        ui.dispose();
        translator.dispose();
      });
      translator.start();
      ui.start();
    });

    assert.ok(ctx);
    assert.equal(adapted.hostVersion, '6.1.0');
    assert.ok(adapted.getNoTranslateSelector().includes('[data-addon-host-ignore]'));
    assert.equal(adapted.queryAnchor('conversation-view'), conv);
    assert.equal(typeof ctx.net.canFetch, 'function');
    assert.equal(ctx.net.canFetch('https://translate.googleapis.com/translate_a/single').allowed, true);
    assert.equal(ctx.net.canFetch('https://custom-llm.example.com/v1/chat/completions').requiresUserApproval, true);
    assert.equal(typeof ctx.storage.compareAndSet, 'function');
    assert.equal(typeof ctx.storage.getQuota, 'function');
    const quota = await ctx.storage.getQuota();
    assert.equal(quota.maxBytes, 65536);

    assert.equal(host.disposePlugin('ko-thought-translator'), true);
  })
);

test('Extenra v3.5.0 error & fallback resilience: canFetch throws, compareAndSet non-conflict error, V2-with-v3 forwarding, storage-port error/has-false/non-string trim', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0023', async () => {
  // 1. canFetch throwing fails closed for both secret and non-secret requests, and non-http(s) protocols return false
  const throwingCanFetchCtx = {
    apiVersion: 3,
    env: { surface: 'desktop', hostVersion: '3.5.0', capabilities: { hasNetHttps: true, hasLocalLoopback: true } },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: {
      get isVisible() {
        throw new Error('hidden read error');
      },
      onDispose() {},
    },
    dom: {
      getNoTranslateSelector() {
        throw new Error('dom read failed');
      },
      queryAnchor() {
        throw new Error('anchor read failed');
      },
    },
    net: {
      canFetch() {
        throw new Error('canFetch exploded');
      },
      fetch: async () => ({ ok: true, status: 200, bodyText: '{}' }),
    },
  };
  assert.equal(
    shouldUseV3NetFetch('https://translate.googleapis.com/translate_a/single', throwingCanFetchCtx, { method: 'GET' }),
    false
  );
  assert.equal(
    shouldUseV3NetFetch('https://api.openai.com/v1/chat/completions', throwingCanFetchCtx, {
      method: 'POST',
      secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
    }),
    false
  );
  assert.equal(
    shouldUseV3NetFetch('ftp://example.com/file', {
      ...throwingCanFetchCtx,
      net: { canFetch: () => ({ allowed: true }), fetch: async () => ({ ok: true }) },
    }),
    false
  );

  const adaptedThrowing = createHostCapabilityAdapter(throwingCanFetchCtx);
  assert.equal(adaptedThrowing.getNoTranslateSelector(), null);
  assert.equal(adaptedThrowing.queryAnchor('conversation-view'), null);
  assert.equal(adaptedThrowing.lifecycle.isVisible(), true);

  // 2. Pure V3 forwards v3.5.0+ ports while legacy V2 wrapper fails closed (returns null) in v5.0.0
  const v3PortCtx = {
    apiVersion: 3,
    env: { surface: 'desktop', hostVersion: '5.0.0', capabilities: {} },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { onDispose() {}, isVisible: true },
    dom: {
      getNoTranslateSelector: () => '[data-v3-nt]',
      queryAnchor: (k) => (k === 'conversation-view' ? { tag: 'conv' } : null),
      observeMutations: () => ({ takeRecords: () => [], pauseWhile: (fn) => fn(), disconnect() {} }),
    },
    storage: { getPersistenceMode: () => 'host-file', get: async () => undefined, set: async () => true },
  };
  assert.equal(
    createHostCapabilityAdapter({ hostProfileId: 'antigravity-desktop', v3: v3PortCtx }),
    null,
    'v5.0.0 must reject legacy V2 wrapper handles fail-closed'
  );
  const pureV3Ports = createHostCapabilityAdapter(v3PortCtx);
  assert.equal(pureV3Ports.isPureV3, true);
  assert.equal(pureV3Ports.hostVersion, '5.0.0');
  assert.equal(pureV3Ports.getNoTranslateSelector(), '[data-v3-nt]');
  assert.deepEqual(pureV3Ports.queryAnchor('conversation-view'), { tag: 'conv' });
  assert.ok(pureV3Ports.observeMutations(null, () => {}, {}));
  assert.ok(pureV3Ports.hostStorage);

  // 3. compareAndSet non-conflict error fails fast without retry; onDidChange deletion updates baseline
  let storageListener = null;
  let casAttemptCount = 0;
  const errCasCtx = {
    apiVersion: 3,
    env: { surface: 'desktop', capabilities: {} },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { onDispose() {} },
    storage: {
      get: async () => undefined,
      set: async () => true,
      compareAndSet: async () => {
        casAttemptCount += 1;
        throw new Error('ERR_STORAGE_QUOTA_EXCEEDED');
      },
      onDidChange(cb) {
        storageListener = cb;
        return () => {};
      },
    },
  };
  const adaptedCasErr = createHostCapabilityAdapter(errCasCtx);
  await flushMicrotasks(4);
  if (storageListener) storageListener({ key: V3_SETTINGS_STORAGE_KEY, newValue: undefined });
  const failSave = await adaptedCasErr.saveSettings({ provider: 'google-translate' });
  assert.equal(failSave.ok, false);
  assert.equal(failSave.reason, 'ERR_STORAGE_QUOTA_EXCEEDED');
  assert.equal(casAttemptCount, 1);

  // 4. storage-port resilience: getPersistenceMode throws -> fallback localStorage; has()=false skips get(); non-string entries skipped in trim
  const fallbackPort = createStoragePort({
    targetWin: {},
    hostStorage: {
      get: async () => undefined,
      set: async () => true,
      getPersistenceMode() {
        throw new Error('mode failed');
      },
    },
  });
  assert.equal(fallbackPort.isDurableHostBacked, false);

  let getCalled = false;
  const emptyDurablePort = createStoragePort({
    targetWin: {},
    hostStorage: {
      getPersistenceMode: () => 'host-file',
      has: async () => false,
      get: async () => {
        getCalled = true;
        return undefined;
      },
      set: async () => {
        throw new Error('disk full');
      },
      getQuota: async () => {
        throw new Error('quota failed');
      },
    },
  });
  await flushMicrotasks(6);
  assert.equal(getCalled, false, 'When hostStorage.has() returns false, get() must not be called');
  assert.equal(emptyDurablePort.setItem(STORAGE_KEYS.cache, JSON.stringify({ a: 'b' })), true);
  await flushMicrotasks(6);
  emptyDurablePort.dispose();

  // trimCacheJsonToBudget skips non-string values and returns null if none fit
  const oversizedNonStrings = JSON.stringify({ a: 123, b: null, c: { nested: 'x'.repeat(200) } });
  assert.equal(trimCacheJsonToBudget(oversizedNonStrings, 100), null);
}));

test('Extenra v3.5.0 resilience: observer-scheduler observeMutations fallback, whenDomReady=false, initial hidden visibility, ui-localizer throwing queryAnchor, and quick-settings pre-aborted lifecycle.signal + throwing clearTimeout/services', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0024', async () => {
  const declUi = createDeclarativeOverlayController();
  const win = new Window({ url: 'https://antigravity.local/' });
  const doc = win.document;

  const span = doc.createElement('span');
  span.textContent = 'Settings';
  doc.body.appendChild(span);

  // ui-localizer handles throwing queryAnchor gracefully
  const uiLocalizer = createAntigravityUiLocalizer({
    targetDoc: doc,
    catalog: createAntigravityDictionaryCatalog(),
    queryAnchor() {
      throw new Error('anchor query failed');
    },
  });
  uiLocalizer.localizeStaticUiInRoot(doc.body);
  assert.equal(span.textContent, '설정');

  // observer-scheduler: whenDomReady resolving false keeps scheduler stopped; observeMutations throw falls back to native MO; initial isVisible()=false defers periodic timer
  Object.defineProperty(doc, 'readyState', { value: 'loading', configurable: true });
  let intervalsStarted = 0;
  let visCb = null;
  const schedFalse = createObserverScheduler({
    targetWin: win,
    targetDoc: doc,
    whenDomReady: async () => false,
    periodicIntervalMs: 2500,
  });
  schedFalse.start();
  await flushMicrotasks(6);
  assert.equal(schedFalse.isRunning(), false);
  schedFalse.dispose();

  Object.defineProperty(doc, 'readyState', { value: 'complete', configurable: true });
  const schedFallback = createObserverScheduler({
    targetWin: win,
    targetDoc: doc,
    selectors: { conversationViews: '[data-none]', conversationAnchorKey: 'conversation-view' },
    observeMutations() {
      throw new Error('observeMutations unavailable');
    },
    queryAnchor() {
      throw new Error('anchor failed');
    },
    isVisible: () => false,
    onVisibilityChange(cb) {
      visCb = cb;
      return () => {};
    },
    setIntervalFn: () => {
      intervalsStarted += 1;
      return intervalsStarted;
    },
    clearIntervalFn: () => {},
    periodicIntervalMs: 2500,
  });
  schedFallback.start();
  assert.equal(schedFallback.isRunning(), true);
  assert.equal(intervalsStarted, 0, 'Initial isVisible() === false must defer periodic timer');
  visCb({ visible: true, reason: 'visibilitychange' });
  assert.equal(intervalsStarted, 1, 'Periodic timer starts once document becomes visible');
  schedFallback.runFastPass();
  schedFallback.dispose();

  // quick-settings-ui: pre-aborted lifecycle.signal, throwing hostLifecycle.clearTimeout/services.onDidChange, and v3Ctx.secrets fallback
  const preAbortedAc = new AbortController();
  preAbortedAc.abort();
  let capturedSignal = null;
  const fallbackDeclUi = createDeclarativeOverlayController();
  const fallbackV3Ctx = {
    apiVersion: 3,
    env: { surface: 'desktop', hostVersion: '3.5.0', capabilities: { hasSecrets: true } },
    services: {
      has: () => false,
      onDidChange() {
        throw new Error('services error');
      },
    },
    secrets: {
      set: async () => ({ ok: true }),
      has: async () => false,
      delete: async () => true,
      getPersistenceMode: () => 'os-encrypted',
      onDidChange: () => () => {},
    },
    lifecycle: {
      signal: preAbortedAc.signal,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout() {
        throw new Error('clearTimeout failed');
      },
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval() {
        throw new Error('clearInterval failed');
      },
      onDispose() {},
    },
    ui: {
      injectStyle() {},
      removeStyle() {},
      registerSettingsPage: () => ({ id: 'p', dispose() {} }),
      registerCommand: () => ({
        update() {
          throw new Error('cmd update failed');
        },
        dispose() {},
      }),
      openModal(opts) {
        return fallbackDeclUi.openModal(opts);
      },
    },
  };
  let statusCb = null;
  const mockTr = {
    getStatus: () => ({ enabled: true, translateThinking: true, showThinking: true, translateStaticUi: true, provider: 'google-translate', cacheSize: 0 }),
    getConfigSnapshot: () => ({
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: 'google-translate',
      availableProviders: ['google-translate', 'local-llm', 'cloud-api'],
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b', apiFormat: 'ollama', timeoutMs: 20000, allowRemoteHttps: false },
      cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 },
      customProviders: [],
      canSaveSettings: true,
    }),
    subscribeStatus: (cb) => {
      statusCb = cb;
      return () => {};
    },
    saveSettings: async () => ({ ok: true }),
    retranslateNow() {},
  };
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator: mockTr,
    hostCapability: { v3: fallbackV3Ctx, isPureV3: true },
    fetchFn: async (_url, init) => {
      capturedSignal = init && init.signal;
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    },
  });
  ui.start();
  if (statusCb) statusCb(mockTr.getStatus());
  ui.openModal();
  await flushMicrotasks(4);
  fallbackDeclUi.getLatestModal().triggerAction(QUICK_SETTINGS_ACTION_IDS.testLlm);
  await flushMicrotasks(6);
  assert.ok(capturedSignal && capturedSignal.aborted === true, 'Pre-aborted lifecycle.signal must immediately mark probe signal aborted');
  ui.dispose();
  win.happyDOM.close();
}));

