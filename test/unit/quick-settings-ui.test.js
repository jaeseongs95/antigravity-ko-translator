'use strict';

const test = require('node:test');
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
  const openedModals = [];
  const statusItems = new Map();
  const disposedStatusItems = [];
  const settingsPages = new Map();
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
      version: '5.0.0',
      trustLevel: 'trusted',
      sourceSchemaVersion: 3,
    },
    env: {
      surface,
      hostProfileId: surface === 'remote-web' ? 'antigravity-remote-web' : 'antigravity-desktop',
      hostVersion: '5.0.0',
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
        settingsPages.set(spec.id, spec);
        return {
          id: spec.id,
          dispose() {
            disposedSettingsPages.push(spec.id);
            settingsPages.delete(spec.id);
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
              const doc = opts._doc || globalThis.__testDoc;
              const dlg = doc.createElement('dialog');
              dlg.setAttribute('data-addon-host-modal-dialog', '1');
              dlg.setAttribute('data-addon-host-placement', (opts.placement && opts.placement.zone) || 'surface-center');
              const wrap = doc.createElement('div');
              dlg.appendChild(wrap);
              const sr = wrap.attachShadow({ mode: 'open' });
              const bodyEl = doc.createElement('div');
              bodyEl.className = 'addon-host-slot-root';
              sr.appendChild(bodyEl);
              doc.body.appendChild(dlg);
              const entry = {
                opts,
                closed: false,
                element: dlg,
                bodyEl,
                close() {
                  if (entry.closed) return;
                  entry.closed = true;
                  if (dlg.parentNode) dlg.parentNode.removeChild(dlg);
                  if (typeof opts.onClose === 'function') opts.onClose();
                },
              };
              openedModals.push(entry);
              return Object.freeze({
                id: `mock-modal-${openedModals.length}`,
                element: dlg,
                bodyEl,
                close: () => entry.close(),
              });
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

test('Statusbar button registers via Pure V3 registerStatusItem, ignores legacy window.statusbarAddons, handles Shift+click, and disposes cleanly', async () => {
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
});

test('Quick Settings Shadow DOM modal opens via ctx.ui.openModal (plus fallback portal centering), validates SSRF URLs, tests Ollama connection, saves via ctx.settingsBridge.save, and supports Retranslate/Clear Cache', async () => {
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

    // Normal click opens Shadow DOM modal via ctx.ui.openModal
    mockHost.statusItems.get(STATUSBAR_ADDON_ID).onClick({ sessionId: 'sess-1' });
    assert.equal(ui.isModalOpen(), true);
    assert.equal(mockHost.openedModals.length, 1);
    assert.equal(mockHost.openedModals[0].opts.title, '한국어 번역 설정');
    assert.deepEqual(mockHost.openedModals[0].opts.placement, { zone: 'surface-center', width: 516 });

    const root = ui.getOpenModalRoot();
    assert.ok(root);

    // Switch to Local LLM -> LLM config panel becomes visible
    const llmSection = root.querySelector('[data-testid="ko-qs-llm-section"]');
    assert.equal(llmSection.hidden, true);
    root.querySelector('[data-testid="ko-qs-engine-local-llm"]').click();
    assert.equal(llmSection.hidden, false);

    // Invalid remote HTTP URL MUST be rejected inline without saving
    const urlInput = root.querySelector('[data-testid="ko-qs-llm-url"]');
    urlInput.value = 'http://169.254.169.254/latest/meta-data';
    root.querySelector('[data-testid="ko-qs-save"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mockHost.savedPayloads.length, 0, 'Forbidden SSRF URL must never be saved');
    assert.equal(ui.isModalOpen(), true, 'Modal must stay open on validation error');
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').getAttribute('data-kind'), 'err');

    // Valid loopback Ollama URL + connection test
    urlInput.value = 'http://127.0.0.1:11434';
    root.querySelector('[data-testid="ko-qs-llm-model"]').value = 'qwen3:8b';
    root.querySelector('[data-testid="ko-qs-llm-test"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(probedUrls.includes('http://127.0.0.1:11434/api/tags'), true);
    assert.match(root.querySelector('[data-testid="ko-qs-llm-test-result"]').textContent, /연결 성공.*2개/);

    // Retranslate Now & Clear Cache actions work cleanly
    root.querySelector('[data-testid="ko-qs-retranslate"]').click();
    assert.match(root.querySelector('[data-testid="ko-qs-feedback"]').textContent, /다시 번역/);
    root.querySelector('[data-testid="ko-qs-clear-cache"]').click();
    assert.match(root.querySelector('[data-testid="ko-qs-feedback"]').textContent, /캐시/);

    // Save & Apply persists via ctx.settingsBridge.save and closes modal
    root.querySelector('[data-testid="ko-qs-opt-show-thinking"]').checked = false;
    root.querySelector('[data-testid="ko-qs-save"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mockHost.savedPayloads.length, 1);
    assert.equal(mockHost.savedPayloads[0].provider, 'local-llm');
    assert.equal(mockHost.savedPayloads[0].llmConfig.model, 'qwen3:8b');
    assert.equal(mockHost.savedPayloads[0].showThinking, false);
    assert.equal(ui.isModalOpen(), false);
    assert.equal(mockHost.statusItems.get(STATUSBAR_ADDON_ID).label, '번역:LLM');

    // Standalone fallback portal centering invariant (when ctx.ui.openModal is absent)
    const fallbackHost = createMockHostCapability(mockHost.hostCapability.settingsBridge.get(), {
      includeV3Modal: false,
    });
    const fallbackUi = createQuickSettingsUi({ win, doc, translator, hostCapability: fallbackHost.hostCapability });
    try {
      const fbPortal = fallbackUi.openModal();
      const dlgEl = fbPortal.element;
      assert.equal(dlgEl.getAttribute('data-addon-host-slot'), QUICK_SETTINGS_MODAL_SLOT_ID);
      assert.equal(dlgEl.style.position, 'fixed');
      assert.equal(dlgEl.style.margin, 'auto');
      assert.equal(dlgEl.style.marginTop, 'auto');
      assert.ok(
        dlgEl.style.top === '36px' || dlgEl.style.top === 'max(env(titlebar-area-height, 36px), 36px)',
        `expected titlebar-safe top inset, got ${dlgEl.style.top}`
      );
      assert.equal(dlgEl.style.width, 'fit-content');
      assert.equal(dlgEl.style.height, 'fit-content');
    } finally {
      fallbackUi.dispose();
    }
  } finally {
    ui.dispose();
    translator.dispose();
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
});

test('Quick Settings modal handles delayed host.statusbar service event and corrupted settings recovery', async () => {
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

    // Open modal -> corrupted banner visible -> click recover
    ui.openModal();
    const root = ui.getOpenModalRoot();
    assert.equal(root.querySelector('[data-testid="ko-qs-corrupt-banner"]').hidden, false);
    root.querySelector('[data-testid="ko-qs-recover"]').click();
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
});

test('Extenra v5.0.0 Remote Web integration: registers ctx.ui.registerSettingsPage & registerCommand when statusbar is absent, opens modal / toggles engine, and cleans up on dispose', async () => {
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

    // Render Quick Settings inside registered Settings Page
    const pageSpec = mockHost.settingsPages.get(QUICK_SETTINGS_TAB_ID);
    const canvasRoot = doc.createElement('div');
    doc.body.appendChild(canvasRoot);
    pageSpec.render(canvasRoot, { close: () => pageSpec.onClose() });
    assert.equal(ui.isModalOpen(), true, 'Settings page render must mount Quick Settings card');
    pageSpec.onClose();
    assert.equal(ui.isModalOpen(), false);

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
});

test('v3.0.0 UX redesign: merges checkbox #1 & #4 into 1 clear slide ON/OFF switch, converts all toggles to role=switch sliders, and derives enabled accurately', async () => {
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

    const root = ui.getOpenModalRoot();
    assert.ok(root);

    // 1. Old duplicate #1 checkbox ('ko-qs-opt-enabled') MUST NOT exist; legacy .ko-qs-checkbox MUST be 0
    assert.equal(root.querySelector('[data-testid="ko-qs-opt-enabled"]'), null);
    assert.equal(root.querySelectorAll('.ko-qs-checkbox').length, 0, 'Zero legacy checkboxes allowed');

    // 2. Exactly 3 main option switches + 1 LLM remote switch, ALL using role="switch" + slide track/thumb
    const mainToggles = root.querySelector('[data-testid="ko-qs-toggles"]');
    const mainSwitches = mainToggles.querySelectorAll('input[role="switch"]');
    assert.equal(mainSwitches.length, 3, 'Main options must have exactly 3 merged slide ON/OFF switches');
    assert.equal(root.querySelectorAll('input[role="switch"]').length, 4, 'All 4 toggles (3 main + 1 LLM remote) must be slide switches');
    assert.equal(root.querySelectorAll('.ko-qs-switch-track .ko-qs-switch-thumb').length, 4);

    const staticSwitch = root.querySelector('[data-testid="ko-qs-opt-static-ui"]');
    const thinkingSwitch = root.querySelector('[data-testid="ko-qs-opt-thinking"]');
    const showThinkingSwitch = root.querySelector('[data-testid="ko-qs-opt-show-thinking"]');

    assert.equal(staticSwitch.getAttribute('data-merged-enabled'), 'true');
    assert.equal(staticSwitch.checked, true);
    assert.equal(staticSwitch.getAttribute('aria-checked'), 'true');
    assert.equal(thinkingSwitch.checked, false);
    assert.equal(thinkingSwitch.getAttribute('aria-checked'), 'false');
    assert.equal(showThinkingSwitch.checked, false);
    assert.equal(showThinkingSwitch.getAttribute('aria-checked'), 'false');

    // 3. Turn OFF merged UI localization switch while Thinking block stays hidden ->
    //    saves translateStaticUi:false, translateThinking:false, showThinking:false, enabled:true (so hiding still works!)
    //    AND statusbar truthfully shows 번역:꺼짐!
    staticSwitch.checked = false;
    staticSwitch.dispatchEvent(new win.Event('change'));
    assert.equal(staticSwitch.getAttribute('aria-checked'), 'false');
    root.querySelector('[data-testid="ko-qs-save"]').click();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(mockHost.savedPayloads.length, 1);
    assert.equal(mockHost.savedPayloads[0].translateStaticUi, false);
    assert.equal(mockHost.savedPayloads[0].translateThinking, false);
    assert.equal(mockHost.savedPayloads[0].showThinking, false);
    assert.equal(mockHost.savedPayloads[0].enabled, true, 'Keep runtime active to honor showThinking:false');
    assert.equal(mockHost.statusItems.get(STATUSBAR_ADDON_ID).label, '번역:꺼짐', 'Statusbar must show 번역:꺼짐 when both translation switches are OFF');

    // 4. Reopen modal -> badge shows 번역 꺼짐 -> turn showThinking ON -> now ALL features are idle -> enabled becomes false!
    ui.openModal();
    const root2 = ui.getOpenModalRoot();
    assert.equal(root2.querySelector('[data-testid="ko-qs-status-badge"]').textContent, '번역 꺼짐');
    const showSwitch2 = root2.querySelector('[data-testid="ko-qs-opt-show-thinking"]');
    showSwitch2.checked = true;
    showSwitch2.dispatchEvent(new win.Event('change'));
    root2.querySelector('[data-testid="ko-qs-save"]').click();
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
});
