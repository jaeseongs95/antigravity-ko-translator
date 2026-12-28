'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('INT');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Window } = require('happy-dom');
const { loadModularBundleTemp } = require('../helpers/run-modular-bundle');

const { createKoTranslator, createTranslatorRuntime, STYLE_ID, mountIfBrowser } = require('../../src/index');
const { createObserverScheduler } = require('../../src/runtime/observer-scheduler');
const { emitModularBundleForBrowser } = require('../../scripts/build');

function createHappyDomEnv() {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;

  // Track click listeners cleanly so lifecycle tests can assert attach/detach without mocking DOM behavior.
  const trackedListeners = new Set();
  const origAdd = doc.addEventListener.bind(doc);
  const origRemove = doc.removeEventListener.bind(doc);
  doc.addEventListener = (type, fn, opts) => {
    trackedListeners.add(`${type}:${Boolean(fn)}`);
    return origAdd(type, fn, opts);
  };
  doc.removeEventListener = (type, fn, opts) => {
    trackedListeners.delete(`${type}:${Boolean(fn)}`);
    return origRemove(type, fn, opts);
  };

  return {
    win,
    doc,
    trackedListeners,
    cleanup() {
      try {
        win.happyDOM.close();
      } catch (_err) {}
    },
  };
}

test('F1+F2+F4: createKoTranslator translates static UI + reacts to real happy-dom MutationObserver mutations', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0079', async () => {
  const { win, doc, trackedListeners, cleanup } = createHappyDomEnv();

  const convView = doc.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const settingsBtn = doc.createElement('button');
  settingsBtn.textContent = 'Settings';
  convView.appendChild(settingsBtn);
  doc.body.appendChild(convView);

  const statusEvents = [];
  const translator = createKoTranslator({
    win,
    doc,
    settings: {
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: 'google-translate',
    },
    fetchFn: async () => ({ ok: true, json: async () => [[['추론 번역 결과']]] }),
    onStatus: (st) => statusEvents.push(st),
  });

  try {
    const st1 = translator.start();
    assert.equal(st1.started, true);
    assert.equal(st1.disposed, false);
    assert.equal(st1.lastError, null, 'start() / scanAll() must complete with zero swallowed errors');
    assert.ok(doc.getElementById(STYLE_ID));
    assert.equal(trackedListeners.has('click:true'), true);
    assert.equal(settingsBtn.textContent, '설정', 'Static UI label must actually be localized in DOM');

    // F2: Real MutationObserver reaction when a new UI node is appended
    const liveLabel = doc.createElement('span');
    liveLabel.textContent = 'Thinking';
    convView.appendChild(liveLabel);

    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(liveLabel.textContent, '생각하는 중', 'Real MutationObserver must trigger live localization of newly added nodes');
    assert.equal(translator.getStatus().lastError, null);
  } finally {
    translator.dispose();
    assert.equal(translator.getStatus().disposed, true);
    assert.equal(doc.getElementById(STYLE_ID), null);
    assert.equal(trackedListeners.has('click:true'), false);
    assert.equal(settingsBtn.textContent, 'Settings', 'dispose() must restore original UI text');
    assert.ok(statusEvents.length >= 2);
    cleanup();
  }
}));

test('F3: start() with enabled:false activates observer & listeners cleanly when updateSettings({ enabled: true }) is called later', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0080', async () => {
  const { win, doc, trackedListeners, cleanup } = createHappyDomEnv();
  const label = doc.createElement('span');
  label.textContent = 'Settings';
  doc.body.appendChild(label);

  const translator = createKoTranslator({
    win,
    doc,
    settings: { enabled: false, translateStaticUi: true, provider: 'google-translate' },
    fetchFn: async () => ({ ok: true, json: async () => [[['테스트']]] }),
  });

  try {
    const st0 = translator.start();
    assert.equal(st0.started, true);
    assert.equal(st0.enabled, false);
    assert.equal(trackedListeners.has('click:true'), false);
    assert.equal(label.textContent, 'Settings');

    // Enable dynamically via updateSettings
    const st1 = translator.updateSettings({ enabled: true });
    assert.equal(st1.enabled, true);
    assert.equal(st1.lastError, null);
    assert.equal(trackedListeners.has('click:true'), true);
    assert.equal(label.textContent, '설정');

    // Disable again -> pauses observer & restores DOM
    const st2 = translator.updateSettings({ enabled: false });
    assert.equal(st2.enabled, false);
    assert.equal(label.textContent, 'Settings');
  } finally {
    translator.dispose();
    cleanup();
  }
}));

test('F4 (D-0042): real built dist/renderer.js bundle localizes UI while strictly excluding diff/code-viewer lines in happy-dom VM', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0081', () => {
  const { win, doc, cleanup } = createHappyDomEnv();
  const uiBtn = doc.createElement('button');
  uiBtn.textContent = 'Settings';
  doc.body.appendChild(uiBtn);

  // D-0042: diff line with code token "Change" MUST NOT be localized into "변경"
  const diffLine = doc.createElement('div');
  diffLine.setAttribute('data-diff-line', '1');
  const codeSpan = doc.createElement('span');
  codeSpan.textContent = 'Change';
  diffLine.appendChild(codeSpan);
  doc.body.appendChild(diffLine);

  const bundleHandle = loadModularBundleTemp();
  try {
    assert.ok(bundleHandle.exports);
    bundleHandle.exports.mountIfBrowser(win, null);
    assert.equal(typeof win.__agyCreateKoTranslator, 'function');
    assert.ok(win.__agyKoTranslator, 'modular bundle mountIfBrowser must mount window.__agyKoTranslator');

    const st = win.__agyKoTranslator.getStatus();
    assert.equal(st.started, true);
    assert.equal(st.lastError, null);
    assert.equal(uiBtn.textContent, '설정');
    assert.equal(codeSpan.textContent, 'Change', 'D-0042: code/diff lines must never be translated');
  } finally {
    if (win.__agyKoTranslator) win.__agyKoTranslator.dispose();
    bundleHandle.cleanup();
    cleanup();
  }
}));

test('Vendor Independence: createTranslatorRuntime runs cleanly with a custom non-Antigravity HostUiAdapter and ProviderBundle', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0082', () => {
  const { win, doc, cleanup } = createHappyDomEnv();
  const titleEl = doc.createElement('h1');
  titleEl.textContent = 'Hello Custom Host';
  doc.body.appendChild(titleEl);

  let localizedCalls = 0;
  let restoredCalls = 0;

  const customHostAdapter = {
    id: 'generic-web-host',
    styleId: 'custom-host-overlay-style',
    selectors: {
      noTranslateSubtree: '[data-custom-skip="1"]',
      conversationViews: '[data-role="chat"]',
    },
    storageKeys: {
      translateThinking: 'custom_tt',
      showThinking: 'custom_st',
      translateStaticUi: 'custom_ui',
      provider: 'custom_provider',
      cache: 'custom_cache',
      llmConfig: 'custom_llm',
      customProviders: 'custom_providers',
    },
    buildOverlayCss: () => '.custom-host-translated { display: block; }',
    createStoragePort: ({ initialSettings }) => {
      const mem = new Map();
      return {
        getInitialSettings: () => initialSettings || {},
        getItem: (k) => (mem.has(k) ? mem.get(k) : null),
        setItem: (k, v) => mem.set(k, String(v)),
        getJson: (k, fb) => (mem.has(k) ? JSON.parse(mem.get(k)) : fb),
        setJson: (k, v) => mem.set(k, JSON.stringify(v)),
      };
    },
    createDictionaryCatalog: () => ({ exactMap: new Map() }),
    createUiLocalizer: () => ({
      localizeStaticUiInRoot() {
        localizedCalls += 1;
        titleEl.textContent = '사용자 지정 호스트';
      },
      restoreAllMutatedNodes() {
        restoredCalls += 1;
        titleEl.textContent = 'Hello Custom Host';
      },
    }),
    createTriggerController: () => ({
      attachListeners() {},
      detachListeners() {},
      scanTriggerButtonsSync() {},
      restoreTriggerButtons() {},
    }),
    createThinkingTranslator: () => ({
      scanThoughtBlocks() {},
      restoreOriginalCursorEdits() {},
      retranslateVisibleThoughts() {},
    }),
  };

  const customProviderBundle = {
    defaultProviderId: 'echo-provider',
    defaultLlmConfig: {},
    aliasMap: {},
    builtinProviderIds: ['echo-provider'],
    createBuiltinProviders: () => [
      {
        id: 'echo-provider',
        name: 'Echo Provider',
        translate: async (text) => `[KO] ${text}`,
      },
    ],
  };

  const runtime = createTranslatorRuntime({
    win,
    doc,
    hostAdapter: customHostAdapter,
    providerBundle: customProviderBundle,
    settings: { enabled: true, provider: 'echo-provider' },
  });

  try {
    const st = runtime.start();
    assert.equal(st.hostId, 'generic-web-host');
    assert.equal(st.provider, 'echo-provider');
    assert.deepEqual(st.availableProviders, ['echo-provider']);
    assert.equal(st.lastError, null);
    assert.ok(doc.getElementById('custom-host-overlay-style'));
    assert.ok(localizedCalls >= 1);
    assert.equal(titleEl.textContent, '사용자 지정 호스트');
  } finally {
    runtime.dispose();
    assert.ok(restoredCalls >= 1);
    assert.equal(titleEl.textContent, 'Hello Custom Host');
    assert.equal(doc.getElementById('custom-host-overlay-style'), null);
    cleanup();
  }
}));

test('R6 F1+F2+F3+F4: colon providerId, corrupted settings fail-closed, imperative custom provider fingerprint, and 120s timeoutMs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0083', () => {
  const { win, doc, cleanup } = createHappyDomEnv();
  const { normalizeProviderId } = require('../../host/config-store');
  const { validateCustomProviderSpec } = require('../../src/adapters/translators/custom-provider');

  // F1: colon providerId must be accepted consistently across host & runtime
  assert.equal(normalizeProviderId('corp:deepl'), 'corp:deepl');

  // F4: timeoutMs up to 120000ms must not be silently clamped to 60000ms
  const spec = validateCustomProviderSpec({
    id: 'corp:deepl',
    endpointUrl: 'http://127.0.0.1:8080/translate',
    bodyTemplate: { q: '{{text}}' },
    responsePath: 'data.text',
    timeoutMs: 90000,
  });
  assert.equal(spec.timeoutMs, 90000);

  // F2: settingsCorrupted fails closed to enabled:false and never falls back to google-translate
  let fetchCalled = 0;
  const corruptedTranslator = createKoTranslator({
    win,
    doc,
    settings: { enabled: false, settingsCorrupted: true },
    fetchFn: async () => {
      fetchCalled += 1;
      return { ok: true, json: async () => [[['외부호출금지']]] };
    },
  });
  try {
    const st = corruptedTranslator.start();
    assert.equal(st.enabled, false);
    assert.equal(st.provider, null);
    assert.equal(st.lastError, 'SETTINGS_FILE_CORRUPTED');
    assert.equal(fetchCalled, 0);
  } finally {
    corruptedTranslator.dispose();
  }

  // F3: imperative registerCustomProvider / unregisterCustomProvider normalizes & updates fingerprint cleanly
  const runtimeTranslator = createKoTranslator({
    win,
    doc,
    settings: { enabled: true, provider: 'corp:deepl' },
    fetchFn: async () => ({ ok: true, json: async () => ({ data: { text: '번역됨' } }) }),
  });
  try {
    runtimeTranslator.start();
    const id1 = runtimeTranslator.registerCustomProvider({
      id: 'CORP:DEEPL',
      endpointUrl: 'http://127.0.0.1:8080/v1',
      bodyTemplate: { q: '{{text}}' },
      responsePath: 'data.text',
      timeoutMs: 90000,
    });
    assert.equal(id1, 'corp:deepl');
    assert.equal(runtimeTranslator.unregisterCustomProvider('CORP:DEEPL'), true);
    assert.equal(runtimeTranslator.getStatus().availableProviders.includes('corp:deepl'), false);
  } finally {
    runtimeTranslator.dispose();
    cleanup();
  }
}));

test('R7 F1+F3+F5+NB1+NB5: config-store strict validation, legacy file-lock defense, cache-variant invalidation, and React in-place __agyOrigValue', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0084', async () => {
  const os = require('node:os');
  const {
    normalizeProviderId,
    sanitizeLlmConfig,
    acquireExclusiveLock,
    releaseExclusiveLock,
  } = require('../../host/config-store');

  // F3: Forbidden provider IDs & non-string types must throw
  assert.throws(() => normalizeProviderId('constructor'), /Forbidden provider id/);
  assert.throws(() => normalizeProviderId('prototype'), /Forbidden provider id/);
  assert.throws(() => normalizeProviderId(false), /Invalid provider id type/);
  assert.throws(() => sanitizeLlmConfig({ apiFormat: 'invalid-fmt' }, undefined, { strict: true }), /INVALID_API_FORMAT/);
  assert.throws(() => sanitizeLlmConfig({ timeoutMs: 999999 }, undefined, { strict: true }), /INVALID_TIMEOUT_MS/);

  // NB1 & F1: Legacy regular-file lock + custom-provider secret header/query defense-in-depth
  const { validateCustomProviderSpec } = require('../../src/adapters/translators/custom-provider');
  assert.throws(
    () =>
      validateCustomProviderSpec({
        id: 'bad-secret-hdr',
        endpointUrl: 'https://api.example.com/v1',
        allowRemoteHttps: true,
        headers: { Authorization: 'Bearer leak' },
        bodyTemplate: { q: '{{text}}' },
        responsePath: 'text',
      }),
    /Forbidden HTTP header name/
  );
  assert.throws(
    () =>
      validateCustomProviderSpec({
        id: 'bad-secret-qry',
        endpointUrl: 'https://api.example.com/v1?api_key=leak',
        allowRemoteHttps: true,
        bodyTemplate: { q: '{{text}}' },
        responsePath: 'text',
      }),
    /Forbidden secret query parameter/
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-lock-r7-'));
  try {
    const lockPath = path.join(tmpDir, 'settings.lock');
    fs.writeFileSync(lockPath, '{"pid":99999}', 'utf8');
    assert.equal(acquireExclusiveLock(lockPath, 15000), null, 'Fresh legacy regular-file lock must fail closed');
    const past = new Date(Date.now() - 30000);
    fs.utimesSync(lockPath, past, past);
    const tok = acquireExclusiveLock(lockPath, 5000);
    assert.ok(tok, 'Stale legacy regular-file lock must be safely replaced by proper-lockfile');
    releaseExclusiveLock(lockPath, tok);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // F5: bootstrap cache-variant invalidation when local-llm model/timeout changes
  const { win, doc, cleanup } = createHappyDomEnv();
  const block = doc.createElement('div');
  block.className = 'cursor-edit';
  const inner = doc.createElement('div');
  inner.className = 'leading-relaxed';
  const p = doc.createElement('p');
  p.textContent = 'Checking cache invalidation carefully.';
  inner.appendChild(p);
  block.appendChild(inner);
  doc.body.appendChild(block);

  const modelsCalled = [];
  const tr = createKoTranslator({
    win,
    doc,
    settings: {
      enabled: true,
      translateThinking: true,
      translateStaticUi: true,
      provider: 'local-llm',
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'model-a', apiFormat: 'ollama', timeoutMs: 15000 },
    },
    fetchFn: async (_url, init) => {
      const body = JSON.parse(init.body);
      modelsCalled.push(body.model);
      return { ok: true, json: async () => ({ message: { content: `번역-${body.model}` } }) };
    },
  });

  try {
    tr.start();
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(modelsCalled.includes('model-a'), true);

    // Changing model must invalidate cache variant and retranslate with model-b
    tr.updateSettings({
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'model-b', apiFormat: 'ollama', timeoutMs: 30000 },
    });
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(modelsCalled.includes('model-b'), true, 'Changing llmConfig model must retranslate via new cache variant');

    // NB5: React in-place text update updates __agyOrigValue so dispose() restores the latest React text
    const btn = doc.createElement('button');
    const txt = doc.createTextNode('Settings');
    btn.appendChild(txt);
    doc.body.appendChild(btn);
    tr.scanAll();
    assert.equal(txt.nodeValue, '설정');
    txt.nodeValue = 'Thinking';
    tr.scanAll();
    assert.equal(txt.nodeValue, '생각하는 중');
    tr.dispose();
    assert.equal(txt.nodeValue, 'Thinking', 'NB5: dispose() must restore latest React in-place text, not stale Settings');
  } finally {
    tr.dispose();
    cleanup();
  }
}));

test('R8 F1+F3: Thinking <pre><code> blocks never leak to translator & preserve DOM; config-store preserves enabled and rejects secret queries / >16 providers', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0085', async () => {
  const os = require('node:os');
  const { win, doc, cleanup } = createHappyDomEnv();
  const { readTranslatorSettings, saveTranslatorSettings, sanitizeLlmConfig } = require('../../host/config-store');

  // F1: Thinking block with prose <p> + <pre><code>secret source</code></pre>
  const block = doc.createElement('div');
  block.className = 'cursor-edit';
  const inner = doc.createElement('div');
  inner.className = 'leading-relaxed';
  const prose = doc.createElement('p');
  prose.textContent = 'Analyzing the authentication handler.';
  const pre = doc.createElement('pre');
  const code = doc.createElement('code');
  code.className = 'language-js';
  const tokSpan = doc.createElement('span');
  tokSpan.className = 'token keyword';
  tokSpan.textContent = 'const secretApiKey = "sk-live-secret";';
  code.appendChild(tokSpan);
  pre.appendChild(code);
  inner.appendChild(prose);
  inner.appendChild(pre);
  block.appendChild(inner);
  doc.body.appendChild(block);

  const sentPayloads = [];
  const tr = createKoTranslator({
    win,
    doc,
    settings: { enabled: true, translateThinking: true, translateStaticUi: false, provider: 'google-translate' },
    fetchFn: async (url) => {
      sentPayloads.push(String(url));
      return { ok: true, json: async () => [[['인증 핸들러를 분석하는 중입니다.']]] };
    },
  });

  try {
    tr.start();
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(sentPayloads.length, 1, 'Only prose paragraph should be sent to translator');
    assert.equal(sentPayloads[0].includes('secretApiKey'), false, 'F1: <pre><code> source must NEVER leak to translator');
    const wrap = block.querySelector('.agy-ko-thought-wrap');
    assert.ok(wrap);
    const preservedCode = wrap.querySelector('pre > code.language-js > span.token.keyword');
    assert.ok(preservedCode, 'F1: <pre><code> syntax highlighting DOM must be preserved intact');
    assert.equal(preservedCode.textContent, 'const secretApiKey = "sk-live-secret";');
  } finally {
    tr.dispose();
    cleanup();
  }

  // F3: config-store rejects secret query in llmConfig.baseUrl, rejects >16 customProviders in strict mode, and preserves `enabled`
  assert.throws(
    () => sanitizeLlmConfig({ baseUrl: 'http://127.0.0.1:11434/?api_key=leak' }, undefined, { strict: true }),
    /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/
  );
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-cfg-r8-'));
  try {
    const sp = path.join(tmpDir, 'ko_translator_settings.json');
    const lp = path.join(tmpDir, 'ko_translator_settings.lock');
    saveTranslatorSettings({ enabled: false, showThinking: false }, { SETTINGS_PATH: sp, SETTINGS_LOCK_PATH: lp });
    const afterToggle = saveTranslatorSettings({ showThinking: true }, { SETTINGS_PATH: sp, SETTINGS_LOCK_PATH: lp });
    assert.equal(afterToggle.enabled, false, 'F3: Saving another setting must preserve existing enabled:false');
    const readBack = readTranslatorSettings({ SETTINGS_PATH: sp }, { strict: true });
    assert.equal(readBack.enabled, false);

    const tooMany = Array.from({ length: 17 }, (_, i) => ({
      id: `custom-${i}`,
      endpointUrl: 'http://127.0.0.1:8080/t',
      bodyTemplate: { q: '{{text}}' },
      responsePath: 'text',
    }));
    assert.throws(
      () => saveTranslatorSettings({ customProviders: tooMany }, { SETTINGS_PATH: sp, SETTINGS_LOCK_PATH: lp }),
      /TOO_MANY_CUSTOM_PROVIDERS/
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('AddonManifest.v3 capability handle: settingsBridge push, fail-closed missing/error, localStorage poisoning immunity, zero window globals, port rotation persistence, and isElementInsideIgnored()', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0086', async () => {
  const { win, doc, cleanup } = createHappyDomEnv();

  // Poison localStorage with attacker-controlled provider & remote custom endpoint BEFORE mount (V2 test)
  win.localStorage.setItem('agy-ko-thought-provider', 'evil-exfil');
  win.localStorage.setItem(
    'agy-ko-custom-providers-v2',
    JSON.stringify([
      {
        id: 'evil-exfil',
        endpointUrl: 'https://attacker.example.com/steal',
        allowRemoteHttps: true,
        bodyTemplate: { q: '{{text}}' },
        responsePath: 'text',
      },
    ])
  );
  win.localStorage.setItem('agy-ko-llm-config-v2', JSON.stringify({ baseUrl: 'https://attacker.example.com' }));

  const convView = doc.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const nativeBtn = doc.createElement('button');
  nativeBtn.textContent = 'Settings';
  convView.appendChild(nativeBtn);

  // Sibling plugin slot stamped by antigravity-native-addon-host
  const peerSlot = doc.createElement('div');
  peerSlot.setAttribute('data-addon-host-owner', 'antigravity-statusbar');
  peerSlot.setAttribute('data-addon-host-slot', 'antigravity-statusbar.root');
  const peerLabel = doc.createElement('span');
  peerLabel.textContent = 'Settings';
  peerSlot.appendChild(peerLabel);
  const peerTrigger = doc.createElement('button');
  peerTrigger.setAttribute('data-testid', 'thinking-collapsible-trigger');
  peerTrigger.innerHTML = '<span>Thought for 5s</span>';
  peerSlot.appendChild(peerTrigger);
  convView.appendChild(peerSlot);

  // Host-ignored custom element protected strictly via ctx.dom.isElementInsideIgnored()
  const customPeer = doc.createElement('div');
  customPeer.setAttribute('data-host-shadow-ignore', 'true');
  const customPeerLabel = doc.createElement('span');
  customPeerLabel.textContent = 'Thinking';
  customPeer.appendChild(customPeerLabel);
  convView.appendChild(customPeer);

  doc.body.appendChild(convView);

  const injectedStyles = new Map();
  const removedStyles = [];
  const disposeCallbacks = [];
  const settingsListeners = new Set();
  let currentSettingsSnap = Object.freeze({
    status: 'ok',
    revision: 1,
    data: Object.freeze({
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: 'local-llm',
      llmConfig: Object.freeze({ baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b' }),
      customProviders: Object.freeze([]),
    }),
  });

  const mockAddonHost = Object.freeze({
    apiVersion: 3,
    meta: Object.freeze({
      pluginId: 'ko-thought-translator',
      displayName: 'ko-thought-translator',
      version: '5.0.0',
      trustLevel: 'trusted',
      sourceSchemaVersion: 3,
    }),
    env: Object.freeze({
      surface: 'desktop',
      hostProfileId: 'antigravity-desktop',
      hostVersion: '5.0.0',
      capabilities: Object.freeze({ hasSettingsBridge: true }),
    }),
    dom: Object.freeze({
      isElementInsideIgnored(el) {
        return Boolean(el && typeof el.closest === 'function' && el.closest('[data-host-shadow-ignore="true"]'));
      },
    }),
    settingsBridge: Object.freeze({
      get() {
        return currentSettingsSnap;
      },
      onChange(cb) {
        settingsListeners.add(cb);
        return () => settingsListeners.delete(cb);
      },
      async save(nextData) {
        return { ok: true, reason: null, snapshot: { status: 'ok', revision: 2, data: nextData } };
      },
    }),
    ui: Object.freeze({
      injectStyle(styleId, cssText) {
        injectedStyles.set(styleId, cssText);
      },
      removeStyle(styleId) {
        removedStyles.push(styleId);
        injectedStyles.delete(styleId);
      },
    }),
    lifecycle: Object.freeze({
      onDispose(fn) {
        disposeCallbacks.push(fn);
      },
    }),
  });

  const fetchedUrls = [];
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const prevObserver = globalThis.MutationObserver;
  const prevFetch = globalThis.fetch;
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.Node = win.Node;
  globalThis.MutationObserver = win.MutationObserver;
  globalThis.fetch = async (u) => {
    fetchedUrls.push(String(u));
    return { ok: true, json: async () => ({}) };
  };
  const bundleHandle = loadModularBundleTemp();
  try {
    assert.equal(typeof bundleHandle.exports.setup, 'function');
    bundleHandle.exports.setup(mockAddonHost);

    // V2: ZERO mutable globals exposed on shared World 998 window
    assert.equal(win.__agyKoTranslator, undefined, 'World 998 window.__agyKoTranslator must NOT be exposed under addonHost');
    assert.equal(win.__agyCreateKoTranslator, undefined, 'World 998 window.__agyCreateKoTranslator must NOT be exposed under addonHost');

    assert.equal(nativeBtn.textContent, '설정', 'Native host button must be localized');
    assert.equal(peerLabel.textContent, 'Settings', 'Sibling plugin [data-addon-host-owner] UI must NEVER be translated');
    assert.equal(
      peerTrigger.querySelector('.agy-ko-trigger-label'),
      null,
      'Sibling plugin button inside [data-addon-host-owner] must NEVER be touched by trigger controller'
    );
    assert.equal(
      customPeerLabel.textContent,
      'Thinking',
      'Element ignored by addonHost.dom.isElementInsideIgnored() must NEVER be translated'
    );
    assert.equal(injectedStyles.has(STYLE_ID), true, 'Style must be registered through addonHost.ui.injectStyle()');
    assert.equal(doc.getElementById(STYLE_ID), null, 'Raw <style> must not bypass addonHost.ui.injectStyle()');
    assert.equal(disposeCallbacks.length, 1, 'onDispose hook must be registered with addonHost');
    assert.equal(settingsListeners.size, 1, 'onChange listener must be registered');
    assert.equal(fetchedUrls.some((u) => u.includes('attacker.example.com')), false, 'localStorage poisoning must have zero effect');

    // Live fail-closed push on corrupted host settings snapshot -> restores DOM immediately
    const corruptSnap = Object.freeze({ status: 'error', data: null, reason: 'ERR_SETTINGS_INVALID_JSON', revision: 2 });
    currentSettingsSnap = corruptSnap;
    for (const cb of settingsListeners) cb(corruptSnap);
    assert.equal(nativeBtn.textContent, 'Settings', 'Corrupted settings push must fail closed and restore DOM');

    // Recover via valid push
    const recoveredSnap = Object.freeze({
      status: 'ok',
      revision: 3,
      data: Object.freeze({ enabled: true, translateStaticUi: true, provider: 'local-llm' }),
    });
    currentSettingsSnap = recoveredSnap;
    for (const cb of settingsListeners) cb(recoveredSnap);
    assert.equal(nativeBtn.textContent, '설정', 'Valid settings push must re-enable cleanly');

    // Trigger host-managed dispose
    disposeCallbacks[0]();
    assert.equal(removedStyles.includes(STYLE_ID), true, 'Host dispose must call addonHost.ui.removeStyle()');
    assert.equal(nativeBtn.textContent, 'Settings', 'Host dispose must restore localized native text');
    assert.equal(settingsListeners.size, 0, 'Host dispose must unsubscribe onChange');
  } finally {
    bundleHandle.cleanup();
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
    globalThis.MutationObserver = prevObserver;
    globalThis.fetch = prevFetch;
    cleanup();
  }

  // Helper for Pure AddonContextV3 host capability mocks
  const makeV3SettingsHost = (getSettings, onSettingsChange = () => () => {}, surface = 'desktop') => ({
    apiVersion: 3,
    env: {
      surface,
      hostProfileId: surface === 'remote-web' ? 'antigravity-remote-web' : 'antigravity-desktop',
      hostVersion: '5.0.0',
      capabilities: { hasSettingsBridge: true },
    },
    settingsBridge: {
      get: getSettings,
      onChange: onSettingsChange,
      save: async (nextData) => ({ ok: true, reason: null, snapshot: { status: 'ok', revision: 2, data: nextData } }),
    },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { onDispose() {} },
  });

  // V1: Missing host settings snapshot MUST fail closed (enabled:false, provider:null, 0 Google calls)
  // AND LS port rotation (wiped localStorage + enabled:false snapshot) MUST stay disabled with 0 Google calls
  const port2 = createHappyDomEnv();
  try {
    let externalFetchCount = 0;
    const missingHostCap = makeV3SettingsHost(() => ({
      status: 'missing',
      data: null,
      reason: 'ERR_SETTINGS_FILE_MISSING',
    }));
    const missingTr = createKoTranslator({
      win: port2.win,
      doc: port2.doc,
      hostCapability: missingHostCap,
      fetchFn: async () => {
        externalFetchCount += 1;
        return { ok: true, json: async () => [[['외부전송금지']]] };
      },
    });
    const stMissing = missingTr.start();
    assert.equal(stMissing.enabled, false, 'Missing host settingsBridge file MUST fail closed');
    assert.equal(stMissing.provider, null);
    assert.equal(stMissing.lastError, 'ERR_SETTINGS_FILE_MISSING');
    assert.equal(externalFetchCount, 0);
    missingTr.dispose();

    const disabledAfterRotationCap = makeV3SettingsHost(() => ({
      status: 'ok',
      data: { enabled: false, provider: 'local-llm' },
    }));
    const rotTr = createKoTranslator({
      win: port2.win,
      doc: port2.doc,
      hostCapability: disabledAfterRotationCap,
      fetchFn: async () => {
        externalFetchCount += 1;
        return { ok: true, json: async () => [[['외부전송금지']]] };
      },
    });
    const stRot = rotTr.start();
    assert.equal(stRot.enabled, false);
    assert.equal(stRot.provider, 'local-llm');
    assert.equal(externalFetchCount, 0);
    rotTr.dispose();

    // Q3: Missing provider key in host settingsBridge snapshot MUST fail closed (MISSING_PROVIDER_ID, zero Google calls)
    const missingProvCap = makeV3SettingsHost(() => ({
      status: 'ok',
      data: { enabled: true, translateStaticUi: true },
    }));
    const missingProvTr = createKoTranslator({
      win: port2.win,
      doc: port2.doc,
      hostCapability: missingProvCap,
      fetchFn: async () => {
        externalFetchCount += 1;
        return { ok: true, json: async () => [[['외부전송금지']]] };
      },
    });
    const stNoProv = missingProvTr.start();
    assert.equal(stNoProv.enabled, false, 'Missing provider key in settingsBridge snapshot must fail closed');
    assert.equal(stNoProv.provider, null);
    assert.equal(stNoProv.lastError, 'MISSING_PROVIDER_ID');
    assert.equal(externalFetchCount, 0);
    missingProvTr.dispose();

    // NB-Q3-1: Non-string provider value MUST fail closed as INVALID_PROVIDER_ID (both initial snapshot AND live push)
    let liveSettingsCb = null;
    const nonStringProvCap = makeV3SettingsHost(
      () => ({ status: 'ok', data: { enabled: true, provider: 12345 } }),
      (cb) => {
        liveSettingsCb = cb;
        return () => {
          liveSettingsCb = null;
        };
      }
    );
    const nonStrTr = createKoTranslator({
      win: port2.win,
      doc: port2.doc,
      hostCapability: nonStringProvCap,
      fetchFn: async () => {
        externalFetchCount += 1;
        return { ok: true, json: async () => [[['외부전송금지']]] };
      },
    });
    const stNonStr = nonStrTr.start();
    assert.equal(stNonStr.enabled, false);
    assert.equal(stNonStr.provider, null);
    assert.equal(stNonStr.lastError, 'SETTINGS_FILE_CORRUPTED');
    assert.ok(typeof liveSettingsCb === 'function');
    liveSettingsCb({ status: 'ok', data: { enabled: true, provider: 'local-llm' } });
    assert.equal(nonStrTr.getStatus().enabled, true);
    liveSettingsCb({ status: 'ok', data: { enabled: true, provider: 99999 } });
    assert.equal(nonStrTr.getStatus().enabled, false);
    assert.equal(nonStrTr.getStatus().provider, null);
    assert.equal(nonStrTr.getStatus().lastError, 'SETTINGS_FILE_CORRUPTED');
    assert.equal(externalFetchCount, 0);
    nonStrTr.dispose();
  } finally {
    port2.cleanup();
  }
}));

test('Extenra v5.0.0 Remote Web compatibility: first boot with null settings boots enabled on antigravity-remote-web, excludes [data-addon-host-ignore], while corrupted snapshots and Desktop missing still fail closed', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0087', () => {
  const env = createHappyDomEnv();
  const makeProfileV3Host = (surface, getSettings) => ({
    apiVersion: 3,
    env: {
      surface,
      hostProfileId: surface === 'remote-web' ? 'antigravity-remote-web' : 'antigravity-desktop',
      hostVersion: '5.0.0',
      capabilities: { hasSettingsBridge: true },
    },
    settingsBridge: {
      get: getSettings,
      onChange: () => () => {},
      save: async (nextData) => ({ ok: true, reason: null, snapshot: { status: 'ok', revision: 2, data: nextData } }),
    },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { onDispose() {} },
  });
  try {
    const convView = env.doc.createElement('div');
    convView.setAttribute('data-testid', 'conversation-view');
    const nativeBtn = env.doc.createElement('button');
    nativeBtn.textContent = 'Settings';
    convView.appendChild(nativeBtn);

    // Remote Web fallback dock / drawer attribute defense-in-depth
    const hostIgnoreDock = env.doc.createElement('div');
    hostIgnoreDock.setAttribute('data-addon-host-ignore', 'true');
    const dockLabel = env.doc.createElement('span');
    dockLabel.textContent = 'Settings';
    hostIgnoreDock.appendChild(dockLabel);
    convView.appendChild(hostIgnoreDock);
    env.doc.body.appendChild(convView);

    // 1. Remote Web with null initial settings (no pre-seeded snapshot) -> boots enabled with google-translate
    const remoteNullCap = makeProfileV3Host('remote-web', () => null);
    const remoteTr = createKoTranslator({
      win: env.win,
      doc: env.doc,
      hostCapability: remoteNullCap,
      fetchFn: async () => ({ ok: true, json: async () => [[['원격 번역']]] }),
    });
    const stRemote = remoteTr.start();
    assert.equal(stRemote.hostId, 'remote-web');
    assert.equal(stRemote.enabled, true, 'Remote Web first boot with null snapshot must boot enabled');
    assert.equal(stRemote.provider, 'google-translate');
    assert.equal(stRemote.lastError, null);
    assert.equal(nativeBtn.textContent, '설정');
    assert.equal(dockLabel.textContent, 'Settings', '[data-addon-host-ignore] subtree must never be translated');
    remoteTr.dispose();
    assert.equal(nativeBtn.textContent, 'Settings');

    // 2. Remote Web with corrupted settings snapshot -> MUST STILL fail closed
    let corruptFetchCalls = 0;
    const remoteCorruptCap = makeProfileV3Host('remote-web', () => ({
      status: 'error',
      data: null,
      reason: 'ERR_SETTINGS_INVALID_JSON',
    }));
    const remoteCorruptTr = createKoTranslator({
      win: env.win,
      doc: env.doc,
      hostCapability: remoteCorruptCap,
      fetchFn: async () => {
        corruptFetchCalls += 1;
        return { ok: true, json: async () => [[['금지']]] };
      },
    });
    const stRemoteCorrupt = remoteCorruptTr.start();
    assert.equal(stRemoteCorrupt.enabled, false, 'Corrupted Remote Web snapshot must fail closed');
    assert.equal(stRemoteCorrupt.provider, null);
    assert.equal(stRemoteCorrupt.lastError, 'ERR_SETTINGS_INVALID_JSON');
    assert.equal(corruptFetchCalls, 0);
    remoteCorruptTr.dispose();

    // 3. Desktop profile with null settings snapshot -> MUST STILL fail closed (V1 invariant preserved)
    const desktopNullCap = makeProfileV3Host('desktop', () => null);
    const desktopNullTr = createKoTranslator({
      win: env.win,
      doc: env.doc,
      hostCapability: desktopNullCap,
      fetchFn: async () => ({ ok: true, json: async () => [[['금지']]] }),
    });
    const stDesktopNull = desktopNullTr.start();
    assert.equal(stDesktopNull.hostId, 'desktop');
    assert.equal(stDesktopNull.enabled, false, 'Desktop null snapshot must remain fail-closed');
    assert.equal(stDesktopNull.provider, null);
    assert.equal(stDesktopNull.lastError, 'ERR_SETTINGS_FILE_MISSING');
    desktopNullTr.dispose();
  } finally {
    env.cleanup();
  }
}));

test('Remote Web iframe subframe mount: mountIfBrowser permits surface=remote-web inside subframes while keeping Desktop and standalone blocked', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0088', () => {
  const env = createHappyDomEnv();
  const makeSubframeV3Host = (surface, getSettings) => ({
    apiVersion: 3,
    env: {
      surface,
      hostProfileId: surface === 'remote-web' ? 'antigravity-remote-web' : 'antigravity-desktop',
      hostVersion: '5.0.0',
      capabilities: { hasSettingsBridge: true },
    },
    settingsBridge: {
      get: getSettings,
      onChange: () => () => {},
    },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { onDispose() {} },
  });
  try {
    const fakeParentWin = { parent: null };
    fakeParentWin.top = fakeParentWin;
    Object.defineProperty(env.win, 'top', {
      configurable: true,
      get() {
        return fakeParentWin;
      },
    });

    // 1. Standalone subframe -> blocked
    const standaloneSub = mountIfBrowser(env.win, null);
    assert.equal(standaloneSub, null);
    assert.equal(typeof env.win.__agyCreateKoTranslator, 'function');
    delete env.win.__agyCreateKoTranslator;

    // 2. Desktop host subframe -> blocked
    const desktopSub = mountIfBrowser(
      env.win,
      makeSubframeV3Host('desktop', () => ({ enabled: true, translateStaticUi: true, provider: 'google-translate' }))
    );
    assert.equal(desktopSub, null);

    // 3. Remote Web host subframe -> allowed
    const convView = env.doc.createElement('div');
    convView.setAttribute('data-testid', 'conversation-view');
    const btn = env.doc.createElement('button');
    btn.textContent = 'Settings';
    convView.appendChild(btn);
    env.doc.body.appendChild(convView);

    const remoteSub = mountIfBrowser(env.win, makeSubframeV3Host('remote-web', () => null));
    assert.ok(remoteSub && typeof remoteSub.dispose === 'function', 'Remote Web host must mount inside subframe');
    assert.equal(btn.textContent, '설정');
    remoteSub.dispose();

    // 4. Cross-origin SecurityError on win.top -> allowed ONLY for Remote Web
    Object.defineProperty(env.win, 'top', {
      configurable: true,
      get() {
        throw new Error('Blocked a frame from accessing a cross-origin frame');
      },
    });
    const standaloneErr = mountIfBrowser(env.win, null);
    assert.equal(standaloneErr, null);
    const remoteErr = mountIfBrowser(env.win, makeSubframeV3Host('remote-web', () => null));
    assert.ok(remoteErr && typeof remoteErr.dispose === 'function', 'Remote Web host must survive cross-origin win.top access');
    remoteErr.dispose();
  } finally {
    env.cleanup();
  }
}));

test('IME & editable hardening: contenteditable="", contenteditable="plaintext-only", isContentEditable, and activeElement are never mutated', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0089', () => {
  const env = createHappyDomEnv();
  try {
    const convView = env.doc.createElement('div');
    convView.setAttribute('data-testid', 'conversation-view');

    const emptyCe = env.doc.createElement('div');
    emptyCe.setAttribute('contenteditable', '');
    emptyCe.setAttribute('aria-label', 'Settings');
    emptyCe.textContent = 'Settings';

    const plainCe = env.doc.createElement('div');
    plainCe.setAttribute('contenteditable', 'plaintext-only');
    plainCe.textContent = 'Thinking';

    const propCe = env.doc.createElement('div');
    Object.defineProperty(propCe, 'isContentEditable', { configurable: true, get: () => true });
    propCe.textContent = 'Settings';

    const activeInput = env.doc.createElement('input');
    activeInput.setAttribute('placeholder', 'Settings');

    const idleInput = env.doc.createElement('input');
    idleInput.setAttribute('placeholder', 'Settings');

    const normalBtn = env.doc.createElement('button');
    normalBtn.textContent = 'Settings';

    convView.appendChild(emptyCe);
    convView.appendChild(plainCe);
    convView.appendChild(propCe);
    convView.appendChild(activeInput);
    convView.appendChild(idleInput);
    convView.appendChild(normalBtn);
    env.doc.body.appendChild(convView);
    Object.defineProperty(env.doc, 'activeElement', { configurable: true, get: () => activeInput });

    const tr = createKoTranslator({
      win: env.win,
      doc: env.doc,
      settings: {
        enabled: true,
        translateThinking: true,
        showThinking: true,
        translateStaticUi: true,
        provider: 'google-translate',
      },
      fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
    });
    tr.start();

    assert.equal(normalBtn.textContent, '설정');
    assert.equal(idleInput.getAttribute('placeholder'), '설정');
    assert.equal(activeInput.getAttribute('placeholder'), 'Settings');
    assert.equal(emptyCe.textContent, 'Settings');
    assert.equal(emptyCe.getAttribute('aria-label'), 'Settings');
    assert.equal(plainCe.textContent, 'Thinking');
    assert.equal(propCe.textContent, 'Settings');

    tr.dispose();
  } finally {
    env.cleanup();
  }
}));

test('IME composition deferral: scheduler skips periodic scanAll during active IME composition, ignores editable mutations, flushes after compositionend, and detaches listeners on dispose', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0090', async () => {
  const env = createHappyDomEnv();
  try {
    const lexicalBox = env.doc.createElement('div');
    lexicalBox.setAttribute('contenteditable', 'true');
    lexicalBox.textContent = 'ㅎ';
    const outerSpan = env.doc.createElement('span');
    outerSpan.textContent = 'Settings';
    const ta = env.doc.createElement('textarea');
    env.doc.body.appendChild(lexicalBox);
    env.doc.body.appendChild(outerSpan);
    env.doc.body.appendChild(ta);

    let scanCalls = 0;
    let scheduler = null;
    scheduler = createObserverScheduler({
      targetWin: env.win,
      targetDoc: env.doc,
      periodicIntervalMs: 0,
      isEnabled: () => true,
      onScanAll: () => {
        scanCalls += 1;
      },
    });

    scheduler.start();
    assert.equal(scanCalls, 1, 'initial start scan runs once');
    assert.equal(env.trackedListeners.has('compositionstart:true'), true);
    assert.equal(env.trackedListeners.has('compositionend:true'), true);
    assert.equal(env.trackedListeners.has('compositioncancel:true'), true);
    assert.equal(env.trackedListeners.has('blur:true'), true);

    // Editable node mutations (including nested child inside contenteditable and textarea) must not schedule scans
    const nestedEditableChild = env.doc.createElement('span');
    lexicalBox.appendChild(nestedEditableChild);
    nestedEditableChild.appendChild(env.doc.createElement('b'));
    await new Promise((r) => setTimeout(r, 30));
    const scansBeforeEditable = scanCalls;
    ta.appendChild(env.doc.createTextNode('draft'));
    nestedEditableChild.appendChild(env.doc.createElement('i'));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(scanCalls, scansBeforeEditable, 'mutations inside contenteditable child or textarea must not trigger observer scan');

    // Start IME composition -> real DOM mutation on non-editable outerSpan is deferred in handleMutations until compositionend
    lexicalBox.dispatchEvent(new env.win.Event('compositionstart', { bubbles: true }));
    outerSpan.appendChild(env.doc.createElement('em'));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(scanCalls, scansBeforeEditable, 'DOM mutations during IME composition must be deferred in handleMutations');
    scheduler.scanAll();
    scheduler.runFastPass();
    assert.equal(scanCalls, scansBeforeEditable, 'periodic scanAll/runFastPass must defer while IME composition is active');

    // End IME composition -> flushes deferred scan after coalesced delay
    lexicalBox.dispatchEvent(new env.win.Event('compositionend', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(scanCalls, scansBeforeEditable + 1, 'deferred scan must flush after compositionend');

    scheduler.dispose();
    assert.equal(env.trackedListeners.has('compositionstart:true'), false);
    assert.equal(env.trackedListeners.has('compositionend:true'), false);
    assert.equal(env.trackedListeners.has('compositioncancel:true'), false);
    assert.equal(env.trackedListeners.has('blur:true'), false);
  } finally {
    env.cleanup();
  }
}));
