'use strict';

/**
 * Extenra v3.9.5 Framework Upgrade & Parity Tests (v3.10.3).
 *
 * Verifies:
 * 1. `ctx.lifecycle.addManagedListener` delegation across `host-capability-adapter`,
 *    `quick-settings-ui`, `observer-scheduler`, and `trigger-controller` (including fallback on throw/non-fn).
 * 2. `ctx.lifecycle.signal` runtime abort wiring in `bootstrap.js` (mid-flight abort & pre-aborted start).
 * 3. `ctx.dom.observeMutations` Extenra v3.9.5 bounded-buffer & composition/editable options
 *    (`maxPendingRecords: 1000`, `maxWaitMs: 250`, `ignoreEditable: true`, `deferDuringComposition: true`).
 * 4. `ctx.ui.registerSettingsPage` passes `showLocaleSwitch: false` for Korean-only self-managed UI.
 * 5. Real Extenra v3.9.5 `@extenra/sdk` `createTestHost` + `scanUnsafeSinksAst` + `storage-v3` UTF-8 parity
 *    and `.github/workflows/ci.yml` pinned Extenra v3.9.5 commit SHA.
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('INT');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Window } = require('happy-dom');

const {
  createKoTranslator,
  createQuickSettingsUi,
  createHostCapabilityAdapter,
  QUICK_SETTINGS_TAB_ID,
} = require('../../src/index');
const { createAntigravityTriggerController } = require('../../src/adapters/antigravity/trigger-controller');
const { createObserverScheduler } = require('../../src/runtime/observer-scheduler');
const { STORAGE_KEYS } = require('../../src/adapters/antigravity/storage-port');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
const EXTENRA_V610_SHA = '3449efd94fbc5254d774ec5e8c118b2b2bc58f83';

function resolveExtenraRoot() {
  const candidates = [
    path.resolve(REPO_ROOT, '..', 'extenra'),
    path.resolve(REPO_ROOT, '..', 'antigravity-addons'),
  ];
  return (
    candidates.find(
      (dir) =>
        fs.existsSync(path.join(dir, 'packages', 'sdk', 'src', 'test-host.js')) &&
        fs.existsSync(path.join(dir, 'packages', 'sdk', 'bin', 'ag-addon.js'))
    ) || null
  );
}

function createV3LifecycleMock(doc, win, { managedListenerMode = 'normal', abortCtrl = new AbortController() } = {}) {
  const managedRegistrations = [];
  const managedDisposed = [];
  const registeredSettingsPages = [];
  const observedCalls = [];
  const injectedStyles = new Map();
  const disposers = [];

  const addManagedListener = (target, type, listener, opts) => {
    if (managedListenerMode === 'throw') {
      throw new Error('managed-listener-boom');
    }
    if (managedListenerMode === 'invalid-return') {
      return null;
    }
    target.addEventListener(type, listener, opts);
    const rec = { target, type, listener, opts, disposed: false };
    managedRegistrations.push(rec);
    return () => {
      if (rec.disposed) return;
      rec.disposed = true;
      managedDisposed.push(rec);
      target.removeEventListener(type, listener, opts);
    };
  };

  const ctx = {
    apiVersion: 3,
    meta: {
      pluginId: 'ko-thought-translator',
      displayName: 'ko-thought-translator',
      version: '3.10.3',
      trustLevel: 'trusted',
      sourceSchemaVersion: 3,
    },
    env: {
      surface: 'desktop',
      hostVersion: '3.9.5',
      layoutMode: 'desktop',
      capabilities: {
        hasLocalLoopback: true,
        hasNetHttps: true,
        hasSecrets: true,
        secretsPersistence: 'os-encrypted',
        hasSettingsBridge: true,
        hasDocumentTransform: true,
      },
    },
    theme: {
      getMode: () => 'dark',
      getTokens: () => ({ '--ag-surface': '#1a1e26' }),
      getTokenCss: () => ':host { --ag-surface: #1a1e26; }',
      onDidChange: () => () => {},
    },
    ui: {
      showToast: () => ({ id: 't1', dismiss() {} }),
      confirm: async () => true,
      registerStatusItem: () => ({ id: 'ko-translator', update() {}, dispose() {} }),
      registerSettingsPage(spec) {
        registeredSettingsPages.push(spec);
        return { id: spec.id, open: () => null, update() {}, dispose() {} };
      },
      registerCommand: () => ({ update() {}, unregister() {}, dispose() {} }),
      openModal: () => ({ kind: 'modal', element: doc.createElement('div'), bodyEl: doc.createElement('div'), close() {} }),
      injectStyle(id, css) {
        injectedStyles.set(id, css);
      },
      removeStyle(id) {
        return injectedStyles.delete(id);
      },
    },
    settingsBridge: {
      get: () => ({
        status: 'ok',
        revision: 1,
        data: {
          schemaVersion: 1,
          enabled: true,
          translateThinking: true,
          showThinking: true,
          translateStaticUi: true,
          provider: 'google-translate',
        },
      }),
      onChange: () => () => {},
      save: async (nextData) => ({ ok: true, reason: null, snapshot: { status: 'ok', revision: 2, data: nextData } }),
    },
    dom: {
      getNoTranslateSelector: () => '[data-addon-host-ignore]',
      isElementInsideIgnored: () => false,
      queryAnchor: () => null,
      observeMutations(target, cb, opts) {
        observedCalls.push({ target, cb, opts });
        return {
          takeRecords: () => [],
          pauseWhile: (fn) => fn(),
          disconnect() {},
        };
      },
    },
    lifecycle: {
      signal: abortCtrl.signal,
      isVisible: true,
      onVisibilityChange: () => () => {},
      whenDomReady: async () => true,
      setTimeout: (fn, ms) => win.setTimeout(fn, ms),
      clearTimeout: (id) => win.clearTimeout(id),
      setInterval: (fn, ms) => win.setInterval(fn, ms),
      clearInterval: (id) => win.clearInterval(id),
      addManagedListener: managedListenerMode === 'missing' ? undefined : addManagedListener,
      onDispose(fn) {
        disposers.push(fn);
      },
    },
  };

  return {
    ctx,
    abortCtrl,
    managedRegistrations,
    managedDisposed,
    registeredSettingsPages,
    observedCalls,
    injectedStyles,
    disposers,
  };
}

test('ctx.lifecycle.addManagedListener delegates listeners across runtime & quick-settings UI and cleans up on dispose', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0047', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;

  const mock = createV3LifecycleMock(doc, win, { managedListenerMode: 'normal' });
  const adapted = createHostCapabilityAdapter(mock.ctx);
  assert.equal(typeof adapted.lifecycle.addManagedListener, 'function');

  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: adapted,
    fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: adapted,
  });

  try {
    translator.start();
    ui.start();

    // TriggerController (1 click) + ObserverScheduler (4 IME) + QuickSettingsUi (4 window/doc; Tier-2 Closed Shadow DOM owns resize/layout) = 9 managed listeners
    const types = mock.managedRegistrations.map((r) => r.type);
    assert.ok(types.includes('click'), 'trigger-controller click listener must use addManagedListener');
    assert.ok(types.includes('compositionstart'), 'observer-scheduler IME listeners must use addManagedListener');
    assert.ok(types.includes('compositionend'), 'observer-scheduler IME listeners must use addManagedListener');
    assert.ok(types.includes('keydown'), 'quick-settings-ui listeners must use addManagedListener');
    assert.equal(types.includes('statusbar-addons-ready'), false, 'v5.0.0 must not subscribe to legacy statusbar-addons-ready');
    assert.equal(mock.managedRegistrations.length, 9);

    // Extenra v3.9.5 observeMutations options passed explicitly
    assert.equal(mock.observedCalls.length, 1);
    const obsOpts = mock.observedCalls[0].opts;
    assert.equal(obsOpts.ignoreHostOwned, true);
    assert.equal(obsOpts.ignoreEditable, true);
    assert.equal(obsOpts.deferDuringComposition, true);
    assert.equal(obsOpts.maxPendingRecords, 1000);
    assert.equal(obsOpts.maxWaitMs, 250);

    // Extenra Settings Page disables irrelevant [한국어|EN] switch for Korean-only plugin
    assert.equal(mock.registeredSettingsPages.length, 1);
    assert.equal(mock.registeredSettingsPages[0].id, QUICK_SETTINGS_TAB_ID);
    assert.equal(mock.registeredSettingsPages[0].showLocaleSwitch, false);

    ui.dispose();
    translator.dispose();
    assert.equal(
      mock.managedDisposed.length,
      mock.managedRegistrations.length,
      'every host-managed listener must be cleanly unsubscribed on dispose'
    );
  } finally {
    ui.dispose();
    translator.dispose();
    win.happyDOM.close();
  }
}));

test('addManagedListener falls back cleanly to standard addEventListener when host method throws or returns non-function', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0048', () => {
  for (const mode of ['throw', 'invalid-return']) {
    const win = new Window({ url: 'http://127.0.0.1:4242/' });
    const doc = win.document;
    const mock = createV3LifecycleMock(doc, win, { managedListenerMode: mode });
    const adapted = createHostCapabilityAdapter(mock.ctx);

    const translator = createKoTranslator({
      win,
      doc,
      hostCapability: adapted,
      fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
    });
    const ui = createQuickSettingsUi({
      win,
      doc,
      translator,
      hostCapability: adapted,
    });

    try {
      translator.start();
      ui.start();
      assert.equal(translator.getStatus().started, true);

      // Direct unit check on trigger-controller & observer-scheduler fallback paths
      let removedCount = 0;
      const fakeDoc = {
        addEventListener() {},
        removeEventListener() {
          removedCount += 1;
        },
        body: doc.body,
        documentElement: doc.documentElement,
        readyState: 'complete',
      };
      const badAdder = () => {
        if (mode === 'throw') throw new Error('boom');
        return 'not-a-fn';
      };
      const tc = createAntigravityTriggerController({
        targetDoc: fakeDoc,
        targetWin: win,
        catalog: { translateSync: () => null },
        addManagedListener: badAdder,
      });
      tc.attachListeners();
      tc.detachListeners();
      assert.equal(removedCount, 1);

      const sched = createObserverScheduler({
        targetWin: win,
        targetDoc: fakeDoc,
        addManagedListener: badAdder,
        observeMutations: () => ({ takeRecords: () => [], pauseWhile: (fn) => fn(), disconnect() {} }),
        periodicIntervalMs: 0,
      });
      sched.start();
      sched.stop();
      assert.equal(removedCount, 5);
    } finally {
      ui.dispose();
      translator.dispose();
      win.happyDOM.close();
    }
  }
}));

test('ctx.lifecycle.signal aborts in-flight translations and disposes runtime on both mid-flight and pre-aborted signals', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0049', async () => {
  // 1. Mid-flight host lifecycle abort cancels pending fetch and disposes runtime
  {
    const win = new Window({ url: 'http://127.0.0.1:4242/' });
    const doc = win.document;
    const uiBtn = doc.createElement('button');
    uiBtn.textContent = 'Settings';
    const thoughtHost = doc.createElement('div');
    thoughtHost.className = 'cursor-edit';
    const inner = doc.createElement('div');
    const p = doc.createElement('p');
    p.textContent = 'Investigating lifecycle signal cancellation behavior.';
    inner.appendChild(p);
    thoughtHost.appendChild(inner);
    doc.body.appendChild(uiBtn);
    doc.body.appendChild(thoughtHost);

    let fetchSignalAborted = false;
    const abortCtrl = new AbortController();
    const mock = createV3LifecycleMock(doc, win, { abortCtrl });
    const translator = createKoTranslator({
      win,
      doc,
      hostCapability: createHostCapabilityAdapter(mock.ctx),
      fetchFn: (_url, init) =>
        new Promise((_resolve, reject) => {
          if (init && init.signal) {
            init.signal.addEventListener('abort', () => {
              fetchSignalAborted = true;
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }
        }),
    });

    try {
      translator.start();
      assert.equal(uiBtn.textContent, '설정');
      await new Promise((r) => setTimeout(r, 80));

      // Trigger host lifecycle signal abort
      abortCtrl.abort();
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(translator.getStatus().disposed, true);
      assert.equal(fetchSignalAborted, true, 'in-flight translation fetch must abort immediately on lifecycle.signal');
      assert.equal(uiBtn.textContent, 'Settings', 'DOM must be restored when lifecycle.signal aborts runtime');
      assert.equal(mock.injectedStyles.size, 0, 'host styles must be removed on lifecycle.signal abort');
    } finally {
      translator.dispose();
      win.happyDOM.close();
    }
  }

  // 2. Pre-aborted lifecycle.signal causes start() to dispose cleanly without running scans
  {
    const win = new Window({ url: 'http://127.0.0.1:4242/' });
    const doc = win.document;
    const uiBtn = doc.createElement('button');
    uiBtn.textContent = 'Settings';
    doc.body.appendChild(uiBtn);

    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const mock = createV3LifecycleMock(doc, win, { abortCtrl });
    const translator = createKoTranslator({
      win,
      doc,
      hostCapability: createHostCapabilityAdapter(mock.ctx),
      fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
    });

    try {
      const status = translator.start();
      assert.equal(status.disposed, true);
      assert.equal(status.started, false);
      assert.equal(uiBtn.textContent, 'Settings', 'pre-aborted lifecycle.signal must not mutate DOM');
      assert.equal(mock.observedCalls.length, 0);
    } finally {
      translator.dispose();
      win.happyDOM.close();
    }
  }
}));

test('CI workflow pins sibling Extenra checkout to immutable v6.1.0 commit SHA', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0050', () => {
  const yml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');
  assert.match(yml, new RegExp(`ref:\\s*${EXTENRA_V610_SHA}\\b`));
  assert.match(yml, /Extenra v6\.1\.0/);
}));

test(
  'Real Extenra v3.9.5 SDK E2E: showLocaleSwitch=false, addManagedListener, observeMutations v3.9.5 options, UTF-8 storage-v3 quota, and AST scanner 0 violations',
  { skip: resolveExtenraRoot() || process.env.CI === 'true' ? false : 'Sibling extenra repo not present locally' },
  veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0051', async () => {
    const extenraRoot = resolveExtenraRoot();
    if (!extenraRoot) {
      assert.fail('Sibling extenra v3.9.5 repository is required to run SDK parity tests in CI');
    }
    const { createTestHost } = require(path.join(extenraRoot, 'packages', 'sdk', 'src', 'test-host.js'));
    const { scanUnsafeSinksAst } = require(path.join(extenraRoot, 'packages', 'sdk', 'bin', 'ag-addon.js'));
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

    // 1. Extenra AST scanner reports 0 violations on modular src/index.js
    const entryCode = fs.readFileSync(path.join(REPO_ROOT, 'src', 'index.js'), 'utf8');
    const astRes = scanUnsafeSinksAst(entryCode, 'src/index.js');
    assert.equal(astRes.ok, true, `Extenra AST violations: ${JSON.stringify(astRes.violations)}`);
    assert.deepEqual(astRes.violations, []);

    // 2. Boot real Extenra test host & verify full framework integration
    const host = createTestHost({
      surface: 'desktop',
      hostVersion: '6.1.0',
      themeMode: 'dark',
      initialSettings: {
        'ko-thought-translator': {
          status: 'ok',
          revision: 1,
          data: {
            schemaVersion: 1,
            enabled: true,
            translateThinking: true,
            showThinking: true,
            translateStaticUi: true,
            provider: 'google-translate',
          },
        },
      },
    });

    let mountedCtx = null;
    let translatorInst = null;
    await host.mountPlugin(manifest, (v3Ctx) => {
      mountedCtx = v3Ctx;
      const adapted = createHostCapabilityAdapter(v3Ctx);
      translatorInst = createKoTranslator({
        win: host.win,
        doc: host.doc,
        hostCapability: adapted,
        fetchFn: async () => ({ ok: true, json: async () => [[['실전 번역']]] }),
      });
      const ui = createQuickSettingsUi({
        win: host.win,
        doc: host.doc,
        translator: translatorInst,
        hostCapability: adapted,
      });
      v3Ctx.lifecycle.onDispose(() => {
        ui.dispose();
        translatorInst.dispose();
      });
      translatorInst.start();
      ui.start();
    });

    assert.ok(mountedCtx);
    try {
      assert.equal(mountedCtx.env.hostVersion, '6.1.0');

      // Settings page registered with showLocaleSwitch: false
      const pages = host.getSettingsPages();
      assert.equal(pages.length, 1);
      assert.equal(pages[0].id, QUICK_SETTINGS_TAB_ID);
      assert.equal(pages[0].showLocaleSwitch, false);

      // UTF-8 multi-byte Korean cache persists cleanly under Extenra v3.9.5 storage-v3 serialized writes & UTF-8 quota
      assert.equal(typeof mountedCtx.storage.set, 'function');
      const koreanCachePayload = JSON.stringify({
        'google-translate||Hello world': '안녕하세요 세계',
        'google-translate||Thinking...': '생각하는 중...',
      });
      await Promise.all([
        mountedCtx.storage.set(STORAGE_KEYS.cache, JSON.stringify({ 'google-translate||First': '첫 번째' })),
        mountedCtx.storage.set(STORAGE_KEYS.cache, koreanCachePayload),
      ]);
      const persisted = await mountedCtx.storage.get(STORAGE_KEYS.cache);
      assert.equal(persisted, koreanCachePayload);
      const quota = await mountedCtx.storage.getQuota();
      assert.ok(
        quota.usedBytes >= Buffer.byteLength(koreanCachePayload, 'utf8'),
        'Extenra v3.9.5 storage-v3 quota must account for UTF-8 multi-byte Korean payload length'
      );

      // Dispose plugin via host kernel -> lifecycle.signal aborts & runtime cleans up with zero leaks
      assert.equal(host.disposePlugin('ko-thought-translator'), true);
      assert.equal(mountedCtx.lifecycle.signal.aborted, true);
      assert.equal(translatorInst.getStatus().disposed, true);
      assert.equal(host.getStatusItems().length, 0);
      assert.equal(host.getSettingsPages().length, 0);
    } finally {
      host.disposePlugin('ko-thought-translator');
    }
  })
);
