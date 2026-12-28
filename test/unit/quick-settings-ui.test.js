'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UI');
const assert = require('node:assert/strict');
const { Window } = require('happy-dom');

const {
  createKoTranslator,
  createQuickSettingsUi,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
} = require('../../src/index');
const {
  QUICK_SETTINGS_NODE_IDS,
  QUICK_SETTINGS_ACTION_IDS,
} = require('../../src/adapters/antigravity/quick-settings-ui');
const { createDeclarativeOverlayController, walkUiNodes } = require('./_declarative-ui-helper');

function createMockStatusbarApi() {
  const registered = new Map();
  const unregistered = [];
  return {
    registered,
    unregistered,
    api: {
      register(def) {
        registered.set(def.id, { ...def });
      },
      unregister(id) {
        unregistered.push(id);
        registered.delete(id);
      },
    },
  };
}

function createMockHostCapability(
  initialData,
  { allowSave = true, surface = 'desktop', hasStatusbar = true, includeV3Modal = true } = {}
) {
  let currentSnap = initialData;
  const listeners = new Set();
  const savedPayloads = [];
  const declUi = createDeclarativeOverlayController();
  const openedModals = declUi.openedModals;
  const statusItems = new Map();
  const disposedStatusItems = [];
  const settingsPages = declUi.settingsPages;
  const disposedSettingsPages = [];
  const commands = new Map();
  const disposedCommands = [];
  const serviceListeners = new Map();
  let statusbarAvailable = hasStatusbar;

  const hostCapability = {
    apiVersion: 3,
    meta: {
      pluginId: 'ko-thought-translator',
      displayName: 'ko-thought-translator',
      version: '6.1.0',
      trustLevel: 'trusted',
      sourceSchemaVersion: 4,
    },
    env: {
      surface,
      hostProfileId: surface === 'remote-web' ? 'antigravity-remote-web' : 'antigravity-desktop',
      hostVersion: '6.1.0',
      capabilities: { hasSettingsBridge: true },
    },
    settingsBridge: {
      get: () => currentSnap,
      onChange(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      ...(allowSave
        ? {
            async save(nextData) {
              savedPayloads.push(nextData);
              const snap = {
                status: 'ok',
                revision: savedPayloads.length + 1,
                data: JSON.parse(JSON.stringify(nextData)),
                sha256: `sha-${savedPayloads.length}`,
                reason: null,
              };
              currentSnap = snap;
              for (const cb of listeners) cb(snap);
              return { ok: true, reason: null, snapshot: snap };
            },
          }
        : {}),
    },
    services: {
      has: (name) => (name === 'host.statusbar' ? statusbarAvailable : false),
      onDidChange(name, cb) {
        serviceListeners.set(name, cb);
        return () => serviceListeners.delete(name);
      },
    },
    ui: {
      registerStatusItem(spec) {
        if (!statusbarAvailable) return null;
        const entry = {
          ...spec,
          label: typeof spec.getLabel === 'function' ? spec.getLabel() : spec.label,
        };
        statusItems.set(spec.id, entry);
        return {
          id: spec.id,
          update(patch) {
            if (patch && typeof patch.label === 'string') entry.label = patch.label;
            else if (typeof entry.getLabel === 'function') entry.label = entry.getLabel();
            if (patch && typeof patch.tooltip === 'string') entry.tooltip = patch.tooltip;
          },
          dispose() {
            disposedStatusItems.push(spec.id);
            statusItems.delete(spec.id);
          },
        };
      },
      registerSettingsPage(spec) {
        const reg = declUi.registerSettingsPage(spec);
        return {
          ...reg,
          dispose() {
            disposedSettingsPages.push(spec.id);
            reg.dispose();
          },
        };
      },
      registerCommand(id, spec) {
        commands.set(id, spec);
        return {
          id,
          update(patch) {
            if (patch && typeof patch.label === 'string') spec.label = patch.label;
          },
          dispose() {
            disposedCommands.push(id);
            commands.delete(id);
          },
        };
      },
      ...(includeV3Modal
        ? {
            openModal(opts = {}) {
              return declUi.openModal(opts);
            },
          }
        : {}),
      injectStyle() {},
      removeStyle() {},
    },
    lifecycle: {
      onDispose() {},
    },
  };

  return {
    hostCapability,
    savedPayloads,
    openedModals,
    listeners,
    statusItems,
    disposedStatusItems,
    settingsPages,
    disposedSettingsPages,
    commands,
    disposedCommands,
    emitStatusbarAvailable() {
      statusbarAvailable = true;
      const cb = serviceListeners.get('host.statusbar');
      if (cb) cb({ serviceName: 'host.statusbar', available: true, action: 'provide' });
    },
  };
}

test('Statusbar button registers via Pure V3 registerStatusItem, ignores legacy window.statusbarAddons, handles Shift+click, and disposes cleanly', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0011', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  globalThis.__testDoc = doc;

  // Legacy window.statusbarAddons MUST be completely ignored in v5.0.0
  const sb = createMockStatusbarApi();
  win.statusbarAddons = sb.api;

  const mockHost = createMockHostCapability({
    status: 'ok',
    revision: 1,
    data: {
      schemaVersion: 1,
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: 'google-translate',
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 15000 },
    },
  });

  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: mockHost.hostCapability,
    fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: mockHost.hostCapability,
    fetchFn: async () => ({ ok: true, json: async () => ({ models: [{ name: 'gemma3:4b' }] }) }),
  });

  try {
    translator.start();
    ui.start();

    assert.equal(sb.registered.size, 0, 'v5.0.0 must never touch legacy window.statusbarAddons');
    const btn0 = mockHost.statusItems.get(STATUSBAR_ADDON_ID);
    assert.ok(btn0, 'Pure V3 status item must register immediately');
    assert.equal(btn0.label, '번역:구글');
    assert.ok(btn0.label.length <= 24);

    // Simulate real Shift+click:
    // pointerdown carries shiftKey: false, keydown Shift sets modifier, onClick receives ONLY ({ sessionId })
    doc.dispatchEvent(new win.Event('pointerdown')); // false first
    const shiftDownEv = new win.KeyboardEvent('keydown', { key: 'Shift', shiftKey: true });
    win.dispatchEvent(shiftDownEv);
    btn0.onClick({ sessionId: 'sess-1' });
    await new Promise((r) => setTimeout(r, 20));
    win.dispatchEvent(new win.KeyboardEvent('keyup', { key: 'Shift', shiftKey: false }));

    assert.equal(mockHost.savedPayloads.length, 1);
    assert.equal(mockHost.savedPayloads[0].provider, 'local-llm');
    assert.equal(translator.getStatus().provider, 'local-llm');
    assert.equal(mockHost.statusItems.get(STATUSBAR_ADDON_ID).label, '번역:LLM');
    assert.equal(ui.isModalOpen(), false, 'Shift+click must toggle engine without opening modal');

    // Second Shift+click via direct MouseEvent arg switches back to google-translate
    mockHost.statusItems.get(STATUSBAR_ADDON_ID).onClick({ sessionId: 'sess-1' }, { shiftKey: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mockHost.savedPayloads.length, 2);
    assert.equal(mockHost.savedPayloads[1].provider, 'google-translate');
    assert.equal(mockHost.statusItems.get(STATUSBAR_ADDON_ID).label, '번역:구글');
  } finally {
    ui.dispose();
    translator.dispose();
    assert.deepEqual(mockHost.disposedStatusItems, [STATUSBAR_ADDON_ID], 'dispose() must dispose V3 statusbar item');
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
}));

test('Quick Settings Shadow DOM modal opens via ctx.ui.openModal (plus fallback portal centering), validates SSRF URLs, tests Ollama connection, saves via ctx.settingsBridge.save, and supports Retranslate/Clear Cache', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0012', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  globalThis.__testDoc = doc;

  const mockHost = createMockHostCapability({
    status: 'ok',
    revision: 1,
    data: {
      schemaVersion: 1,
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: 'google-translate',
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 15000 },
    },
  });

  const probedUrls = [];
  const fetchFn = async (url) => {
    probedUrls.push(String(url));
    return { ok: true, json: async () => ({ models: [{ name: 'gemma3:4b' }, { name: 'qwen3:8b' }] }) };
  };

  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: mockHost.hostCapability,
    fetchFn,
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: mockHost.hostCapability,
    fetchFn,
  });

  try {
    translator.start();
    ui.start();

    // Normal click opens Tier-2 Declarative Closed Shadow DOM modal via ctx.ui.openModal
    mockHost.statusItems.get(STATUSBAR_ADDON_ID).onClick({ sessionId: 'sess-1' });
    assert.equal(ui.isModalOpen(), true);
    assert.equal(mockHost.openedModals.length, 1);
    const modal = mockHost.openedModals[0];
    assert.equal(modal.opts.title, '한국어 번역 설정');
    assert.equal(modal.opts.showLocaleSwitch, false);
    assert.deepEqual(modal.opts.placement, { zone: 'surface-center', width: 516 });
    assert.equal(ui.getOpenModalRoot(), null, 'Tier-2 Closed Shadow DOM never exposes raw DOM root');

    // Switch to Local LLM -> LLM config panel becomes visible
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.llmSection), false);
    modal.triggerChange('provider', 'local-llm');
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.llmSection), true);

    // Invalid remote HTTP URL MUST be rejected inline without saving
    modal.triggerChange('llmBaseUrl', 'http://169.254.169.254/latest/meta-data');
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.saveSettings);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mockHost.savedPayloads.length, 0, 'Forbidden SSRF URL must never be saved');
    assert.equal(ui.isModalOpen(), true, 'Modal must stay open on validation error');
    assert.equal(modal.findNode(QUICK_SETTINGS_NODE_IDS.feedbackAlert).variant, 'danger');

    // Valid loopback Ollama URL + connection test
    modal.triggerChange('llmBaseUrl', 'http://127.0.0.1:11434');
    modal.triggerChange('llmModel', 'qwen3:8b');
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.testLlm);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(probedUrls.includes('http://127.0.0.1:11434/api/tags'), true);
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.llmTestResult).text, /연결 성공.*2개/);

    // Retranslate Now & Clear Cache actions work cleanly
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.retranslate);
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.feedbackAlert).text, /다시 번역/);
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.clearCache);
    await new Promise((r) => setTimeout(r, 20));
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.feedbackAlert).text, /캐시/);

    // Save & Apply persists via ctx.settingsBridge.save and closes modal
    modal.triggerChange('showThinking', false);
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.saveSettings);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mockHost.savedPayloads.length, 1);
    assert.equal(mockHost.savedPayloads[0].provider, 'local-llm');
    assert.equal(mockHost.savedPayloads[0].llmConfig.model, 'qwen3:8b');
    assert.equal(mockHost.savedPayloads[0].showThinking, false);
    assert.equal(ui.isModalOpen(), false);
    assert.equal(mockHost.statusItems.get(STATUSBAR_ADDON_ID).label, '번역:LLM');

    // When ctx.ui.openModal is absent, Tier-2 declarative UI uses headless declarative handle with zero raw DOM
    const fallbackHost = createMockHostCapability(mockHost.hostCapability.settingsBridge.get(), {
      includeV3Modal: false,
    });
    const fallbackUi = createQuickSettingsUi({ win, doc, translator, hostCapability: fallbackHost.hostCapability });
    try {
      assert.equal(fallbackUi.openModal(), true);
      const fbHandle = fallbackUi.getActiveOverlayHandle();
      assert.ok(fbHandle);
      assert.equal(fbHandle.element, null);
      assert.equal(fbHandle.bodyEl, null);
      assert.equal(doc.querySelector('dialog'), null);
    } finally {
      fallbackUi.dispose();
    }
  } finally {
    ui.dispose();
    translator.dispose();
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
}));

test('Quick Settings modal handles delayed host.statusbar service event and corrupted settings recovery', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0013', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  globalThis.__testDoc = doc;

  const mockHost = createMockHostCapability(
    {
      status: 'error',
      revision: 1,
      data: null,
      reason: 'ERR_SETTINGS_INVALID_JSON',
    },
    { hasStatusbar: false }
  );

  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: mockHost.hostCapability,
    fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: mockHost.hostCapability,
  });

  try {
    translator.start();
    ui.start();
    assert.equal(mockHost.statusItems.size, 0, 'No status item before host.statusbar service arrives');

    // Statusbar service attaches AFTER plugin starts and emits services.onDidChange('host.statusbar')
    mockHost.emitStatusbarAvailable();
    assert.ok(
      mockHost.statusItems.get(STATUSBAR_ADDON_ID),
      'Status item must register when host.statusbar service becomes available'
    );
    assert.equal(mockHost.statusItems.get(STATUSBAR_ADDON_ID).label, '번역:꺼짐');

    // Open modal -> corrupted banner visible -> trigger recover action
    ui.openModal();
    const modal = mockHost.openedModals[0];
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.errorSection), true);
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.recoverDefaults);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mockHost.savedPayloads.length, 1);
    assert.equal(mockHost.savedPayloads[0].enabled, true);
    assert.equal(mockHost.savedPayloads[0].provider, 'google-translate');
    assert.equal(mockHost.statusItems.get(STATUSBAR_ADDON_ID).label, '번역:구글');
  } finally {
    ui.dispose();
    translator.dispose();
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
}));

test('Extenra v5.0.0 Remote Web integration: registers ctx.ui.registerSettingsPage & registerCommand when statusbar is absent, opens modal / toggles engine, and cleans up on dispose', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0014', async () => {
  const win = new Window({ url: 'https://antigravity.google.com/r/session-1' });
  const doc = win.document;
  globalThis.__testDoc = doc;

  const mockHost = createMockHostCapability(null, { surface: 'remote-web', hasStatusbar: false });

  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: mockHost.hostCapability,
    fetchFn: async () => ({ ok: true, json: async () => [[['원격 번역']]] }),
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: mockHost.hostCapability,
  });

  try {
    // No statusbar present (Remote Web without statusbar plugin)
    translator.start();
    ui.start();

    assert.equal(translator.getStatus().enabled, true);
    assert.equal(translator.getStatus().provider, 'google-translate');
    assert.equal(mockHost.settingsPages.has(QUICK_SETTINGS_TAB_ID), true, 'Must register V3 settings page');
    assert.equal(mockHost.commands.has(HOST_ACTION_IDS.openQuickSettings), true, 'Must register open-quick-settings command');
    assert.equal(mockHost.commands.has(HOST_ACTION_IDS.toggleEngine), true, 'Must register toggle-engine command');

    // Open declarative Quick Settings inside registered Settings Page
    const pageEntry = mockHost.settingsPages.get(QUICK_SETTINGS_TAB_ID);
    assert.equal(pageEntry.spec.render, undefined, 'Tier-2 settings page must be purely declarative without canvas render()');
    pageEntry.open();
    assert.ok(pageEntry.findNode(QUICK_SETTINGS_NODE_IDS.saveBtn), 'Settings page schema must contain Save button');
    pageEntry.close();

    // Open Quick Settings Modal via registered Host Command
    mockHost.commands.get(HOST_ACTION_IDS.openQuickSettings).run();
    assert.equal(ui.isModalOpen(), true, 'open-quick-settings command must open Quick Settings modal');
    ui.closeModal();
    assert.equal(ui.isModalOpen(), false);

    // Toggle translation engine via registered Host Command
    await mockHost.commands.get(HOST_ACTION_IDS.toggleEngine).run();
    assert.equal(mockHost.savedPayloads.length, 1);
    assert.equal(mockHost.savedPayloads[0].provider, 'local-llm');
    assert.equal(translator.getStatus().provider, 'local-llm');
  } finally {
    ui.dispose();
    translator.dispose();
    assert.deepEqual(mockHost.disposedSettingsPages, [QUICK_SETTINGS_TAB_ID], 'dispose() must dispose V3 settings page');
    assert.equal(mockHost.disposedCommands.length, 2, 'dispose() must dispose both V3 commands');
    assert.equal(mockHost.settingsPages.size, 0);
    assert.equal(mockHost.commands.size, 0);
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
}));

test('v3.0.0 UX redesign: merges checkbox #1 & #4 into 1 clear slide ON/OFF switch, converts all toggles to role=switch sliders, and derives enabled accurately', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0015', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  globalThis.__testDoc = doc;

  // Start with the user's real live settings: UI localization ON, Thinking translation OFF, Thinking block hidden
  const mockHost = createMockHostCapability({
    status: 'ok',
    revision: 1,
    data: {
      schemaVersion: 1,
      enabled: true,
      translateThinking: false,
      showThinking: false,
      translateStaticUi: true,
      provider: 'google-translate',
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 15000 },
    },
  });

  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: mockHost.hostCapability,
    fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: mockHost.hostCapability,
  });

  try {
    translator.start();
    ui.start();
    ui.openModal();
    const modal = mockHost.openedModals[0];
    assert.ok(modal);

    // 1. Declarative schema uses exactly 4 `toggle` nodes (3 main + 1 LLM remote) and 0 duplicate enabled toggle
    const toggles = [];
    walkUiNodes(modal.getTree(), (n) => {
      if (n.type === 'toggle') toggles.push(n);
    });
    assert.equal(toggles.length, 4, 'All 4 toggles (3 main + 1 LLM remote) must be declarative toggle nodes');
    assert.equal(toggles.some((n) => n.field === 'enabled'), false, 'Duplicate enabled toggle must remain merged');

    const initState = modal.getState();
    assert.equal(initState.translateStaticUi, true);
    assert.equal(initState.translateThinking, false);
    assert.equal(initState.showThinking, false);

    // 2. Turn OFF merged UI localization switch while Thinking block stays hidden ->
    //    saves translateStaticUi:false, translateThinking:false, showThinking:false, enabled:true (so hiding still works!)
    //    AND statusbar truthfully shows 번역:꺼짐!
    modal.triggerChange('translateStaticUi', false);
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.saveSettings);
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(mockHost.savedPayloads.length, 1);
    assert.equal(mockHost.savedPayloads[0].translateStaticUi, false);
    assert.equal(mockHost.savedPayloads[0].translateThinking, false);
    assert.equal(mockHost.savedPayloads[0].showThinking, false);
    assert.equal(mockHost.savedPayloads[0].enabled, true, 'Keep runtime active to honor showThinking:false');
    assert.equal(mockHost.statusItems.get(STATUSBAR_ADDON_ID).label, '번역:꺼짐', 'Statusbar must show 번역:꺼짐 when both translation switches are OFF');

    // 3. Reopen modal -> badge shows 번역 꺼짐 -> turn showThinking ON -> now ALL features are idle -> enabled becomes false!
    ui.openModal();
    const modal2 = mockHost.openedModals[1];
    assert.equal(modal2.findNode(QUICK_SETTINGS_NODE_IDS.statusBadge).text, '번역 꺼짐');
    modal2.triggerChange('showThinking', true);
    modal2.triggerAction(QUICK_SETTINGS_ACTION_IDS.saveSettings);
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(mockHost.savedPayloads.length, 2);
    assert.equal(mockHost.savedPayloads[1].enabled, false, 'Runtime must idle (enabled:false) when all localization is OFF and Thinking is shown');
    assert.equal(mockHost.statusItems.get(STATUSBAR_ADDON_ID).label, '번역:꺼짐');
  } finally {
    ui.dispose();
    translator.dispose();
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
}));
