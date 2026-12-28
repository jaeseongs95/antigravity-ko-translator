'use strict';

/**
 * Extenra v5.0.0 Major Framework Upgrade & Breaking-Change Parity Suite (v5.0.0).
 *
 * Verifies:
 * 1. Pure AddonManifest.v3-only schema enforcement (`schemaVersion === 3`),
 *    `ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION`, `ERR_MAIN_HOOK_FORBIDDEN_IN_V3_PLUGIN`,
 *    and `minHostVersion: "5.0.0"` / `MIN_REQUIRED_HOST_VERSION = '5.0.0'`.
 * 2. Pure `AddonContextV3` adapter boundary (all legacy v2 capability handles fail closed to `null`)
 *    and null-prototype (`Object.create(null)`) sanitized request headers.
 * 3. Removal of legacy v2 Quick Settings UI paths (`window.statusbarAddons`, `statusbar-addons-ready`,
 *    500ms polling timer, legacy `registerSettingsTab`/`registerAction`/`openModal(slotId)`).
 * 4. Lazy UTF-8 byte-length measurement (`TextEncoder` + VM-sandbox fallback) across
 *    `storage-port.js`, `settings-backup.js`, and built `dist/renderer.js`.
 * 5. `.github/workflows/ci.yml` pinned Extenra v5.0.0 SHA + `ag-addon check` step and
 *    `scripts/build-userscript.js` removal of legacy `antigravity-addons` alias + internal TLD blocking.
 * 6. Real Extenra v5.0.0 SDK E2E (`ag-addon check`, standalone bundled Acorn 8.19,
 *    `validateAddonManifest`, `createTestHost` Desktop & Remote Web with `settingsBridge.rejectSecrets`
 *    Default-Deny and `DOMException` Zero-Raw-Echo sanitization).
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('INT');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Window } = require('happy-dom');
const { runModularBundleInSubprocess } = require('../helpers/run-modular-bundle');
const { createDeclarativeOverlayController, collectUiText } = require('./_declarative-ui-helper');

const { loadSourceAddonManifest, validateAddonManifestContract } = require('../../host/addon-registry');
const { buildStatusReport } = require('../../host/cli');
const { resolveExtenraBinPath, assertSafeUpdateBaseUrl } = require('../../scripts/build-userscript');
const {
  PLUGIN_VERSION,
  createKoTranslator,
  createQuickSettingsUi,
  createHostCapabilityAdapter,
  createHostAwareFetch,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
} = require('../../src/index');
const { formatErrorMessage } = require('../../src/adapters/antigravity/quick-settings-ui');
const {
  STORAGE_KEYS,
  serializeCacheEntriesToBudget,
  createStoragePort,
} = require('../../src/adapters/antigravity/storage-port');
const {
  parseAndValidateImportedSettingsJson,
  SETTINGS_BACKUP_MAX_BYTES,
} = require('../../src/adapters/antigravity/settings-backup');

const { emitModularBundleForBrowser } = require('../../scripts/build');
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
const EXTENRA_V610_SHA = 'aa95decfa442183c738732fa7831775703945b02';

function resolveExtenraRoot() {
  const dir = path.resolve(REPO_ROOT, '..', 'extenra');
  return fs.existsSync(path.join(dir, 'packages', 'sdk', 'src', 'test-host.js')) &&
    fs.existsSync(path.join(dir, 'packages', 'sdk', 'bin', 'ag-addon.js')) &&
    fs.existsSync(path.join(dir, 'src', 'core', 'manifest-validator.js'))
    ? dir
    : null;
}

// ============================================================================
// TC-V500-01: AddonManifest.v3-only schema & Extenra >= 5.0.0 contract
// ============================================================================
test('TC-V500-01: addon-registry and host CLI enforce AddonManifest.v4-only schema and Extenra >= 6.1.0', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0064', () => {
  assert.equal(PLUGIN_VERSION, '6.1.0');

  const manifest = loadSourceAddonManifest(MANIFEST_PATH);
  assert.equal(manifest.schemaVersion, 4);
  assert.equal(manifest.apiVersion, 3);
  assert.equal(manifest.version, '6.1.0');
  assert.equal(manifest.compatibility.minHostVersion, '6.1.0');
  assert.equal(manifest.settingsBridge.rejectSecrets, true);

  // Every schemaVersion !== 4 fails closed with ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION
  for (const badSchema of [1, 2, 3, 5, '4', null, undefined]) {
    const res = validateAddonManifestContract({ ...manifest, schemaVersion: badSchema }, null, {
      hostVersion: '6.1.0',
      checkFilesExist: false,
    });
    assert.equal(res.ok, false, `Expected schemaVersion=${String(badSchema)} to be rejected`);
    assert.equal(res.reason, 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION');
  }

  // entry.mainHookBundle/mainHookScript and capabilities:['mainHook'] are rejected with v4 error code
  const mainHookRes = validateAddonManifestContract(
    { ...manifest, entry: { ...manifest.entry, mainHookBundle: { rootDir: 'main', entryFile: 'index.js', format: 'cjs' } } },
    null,
    { hostVersion: '6.1.0', checkFilesExist: false }
  );
  assert.equal(mainHookRes.ok, false);
  assert.equal(mainHookRes.reason, 'ERR_MAIN_HOOK_FORBIDDEN_IN_V4_PLUGIN');

  const mainHookCapRes = validateAddonManifestContract(
    { ...manifest, capabilities: ['renderer', 'mainHook'] },
    null,
    { hostVersion: '6.1.0', checkFilesExist: false }
  );
  assert.equal(mainHookCapRes.ok, false);
  assert.equal(mainHookCapRes.reason, 'ERR_MAIN_HOOK_FORBIDDEN_IN_V4_PLUGIN');

  // Extenra 6.0.1 is rejected; 6.1.0 is accepted
  assert.equal(
    validateAddonManifestContract(manifest, null, { hostVersion: '6.0.1', checkFilesExist: false }).reason,
    'ERR_HOST_VERSION_TOO_OLD'
  );
  assert.equal(
    validateAddonManifestContract(manifest, null, { hostVersion: '6.1.0', checkFilesExist: false }).ok,
    true
  );

  // host/cli buildStatusReport always reports AddonManifest.v4 and checks >= 6.1.0
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v500-cli-'));
  try {
    const loaderPath = path.join(tmpDir, 'loader.js');
    fs.writeFileSync(loaderPath, '// ADDON_HOST_LOADER_V2\nconst HOST_CFG = {"hostVersion":"6.0.1"};\n', 'utf8');
    const overrides = {
      MANIFEST_PATH: path.join(tmpDir, 'manifest.json'),
      LOADER_SCRIPT_PATH: loaderPath,
      PLUGINS_ROOT_DIR: tmpDir,
      CONFIG_JSON_PATH: path.join(tmpDir, 'config.json'),
      SETTINGS_PATH: path.join(tmpDir, 'settings.json'),
    };
    const oldReport = buildStatusReport(overrides);
    assert.equal(oldReport.version, '6.1.0');
    assert.equal(oldReport.manifestSchema, 'AddonManifest.v4');
    assert.equal(oldReport.addonHostCompatible, false);

    fs.writeFileSync(loaderPath, '// ADDON_HOST_LOADER_V2\nconst HOST_CFG = {"hostVersion":"6.1.0"};\n', 'utf8');
    const okReport = buildStatusReport(overrides);
    assert.equal(okReport.addonHostCompatible, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

// ============================================================================
// TC-V500-02: Pure AddonContextV3 fail-closed & null-prototype request headers
// ============================================================================
test('TC-V500-02: createHostCapabilityAdapter rejects legacy v2 handles and sanitizeRequestHeaders returns null-prototype objects', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0065', async () => {
  const validV3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', version: '5.0.0' },
    env: {
      surface: 'desktop',
      hostVersion: '5.0.0',
      capabilities: { hasNetHttps: true, hasLocalLoopback: true, hasStructuredDiagnostics: true },
    },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { onDispose() {} },
    net: {
      canFetch: () => ({ allowed: true }),
      fetch: async () => ({ ok: true, status: 200, bodyText: '{}' }),
    },
  };

  // Legacy v2 handles, wrapper objects with nested .v3, and non-v3 shapes MUST fail closed (null)
  const legacyHandles = [
    null,
    undefined,
    {},
    { apiVersion: 2, ui: {}, lifecycle: {} },
    { schemaVersion: 2, getSettings: () => null, onSettingsChange: () => () => {} },
    { hostProfileId: 'antigravity-desktop', v3: validV3Ctx },
    { hostProfileId: 'antigravity-remote-web', hasSettingsBridge: true, getSettings: () => null },
    { apiVersion: 3, env: { surface: 'desktop' } }, // missing ui & lifecycle
  ];
  for (const legacy of legacyHandles) {
    assert.equal(
      createHostCapabilityAdapter(legacy),
      null,
      `Legacy/non-v3 handle must fail closed to null: ${JSON.stringify(legacy && Object.keys(legacy))}`
    );
  }

  // Pure V3 adapter succeeds and exposes isPureV3 === true
  const adapted = createHostCapabilityAdapter(validV3Ctx);
  assert.ok(adapted);
  assert.equal(adapted.isPureV3, true);
  assert.equal(adapted.hostVersion, '5.0.0');
  assert.equal(adapted.hasStructuredDiagnostics, true);

  // Null-prototype header isolation on BOTH v3 net.fetch and fallback-loopback routes
  const capturedV3Headers = [];
  const v3Fetch = createHostAwareFetch({
    hostCapability: {
      ...validV3Ctx,
      net: {
        canFetch: () => ({ allowed: true }),
        fetch: async (_url, init) => {
          capturedV3Headers.push(init.headers);
          return { ok: true, status: 200, bodyText: '{}' };
        },
      },
    },
  });
  const dirtyHeaders = { 'X-Safe': 'yes', constructor: 'evil', prototype: 'evil' };
  Object.defineProperty(dirtyHeaders, '__proto__', { value: 'evil', enumerable: true });
  await v3Fetch('https://translate.googleapis.com/translate_a/single?q=hi', { headers: dirtyHeaders });
  assert.equal(capturedV3Headers.length, 1);
  assert.equal(Object.getPrototypeOf(capturedV3Headers[0]), null);
  assert.deepEqual({ ...capturedV3Headers[0] }, { 'X-Safe': 'yes' });

  const capturedFbHeaders = [];
  const fbFetch = createHostAwareFetch({
    hostCapability: {
      ...validV3Ctx,
      env: { surface: 'remote-web', hostVersion: '5.0.0', capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
      net: { canFetch: () => ({ allowed: false }), fetch: async () => ({ ok: true, status: 200, bodyText: '{}' }) },
    },
    fallbackFetch: async (_url, init) => {
      capturedFbHeaders.push(init.headers);
      return { ok: true, status: 200, text: async () => '{}' };
    },
  });
  await fbFetch('http://127.0.0.1:11434/api/tags', { headers: dirtyHeaders });
  assert.equal(capturedFbHeaders.length, 1);
  assert.equal(Object.getPrototypeOf(capturedFbHeaders[0]), null);
  assert.deepEqual({ ...capturedFbHeaders[0] }, { 'X-Safe': 'yes' });
}));

// ============================================================================
// TC-V500-03: Quick Settings UI legacy v2 path retirement & Pure V3 lifecycle
// ============================================================================
test('TC-V500-03: quick-settings-ui ignores legacy statusbar globals/events/timers and runs purely on AddonContextV3', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0066', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  let intervalCalls = 0;
  win.setInterval = () => {
    intervalCalls += 1;
    return intervalCalls;
  };
  win.clearInterval = () => {};

  let legacyRegCalls = 0;
  let legacyUnregCalls = 0;
  win.statusbarAddons = {
    register() {
      legacyRegCalls += 1;
    },
    unregister() {
      legacyUnregCalls += 1;
    },
  };

  const trackedListeners = [];
  const origWinAdd = win.addEventListener.bind(win);
  win.addEventListener = (type, fn, opts) => {
    trackedListeners.push(type);
    return origWinAdd(type, fn, opts);
  };

  const translator = {
    getStatus: () => ({
      version: '5.0.0',
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: 'google-translate',
      cacheSize: 0,
      lastError: null,
    }),
    getConfigSnapshot: () => ({
      version: '5.0.0',
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: 'google-translate',
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 15000 },
      cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', timeoutMs: 20000 },
      customProviders: [],
      canSaveSettings: true,
    }),
    subscribeStatus: () => () => {},
    saveSettings: async () => ({ ok: true }),
    retranslateNow() {},
  };

  try {
    // 1. Standalone mode: zero polling intervals, zero statusbar-addons-ready listeners, zero legacy statusbar calls
    const standaloneUi = createQuickSettingsUi({ win, doc, translator, hostCapability: null });
    standaloneUi.start();
    win.dispatchEvent(new win.Event('statusbar-addons-ready'));
    assert.equal(intervalCalls, 0, 'v5.0.0 must never start legacy 500ms statusbar polling');
    assert.equal(legacyRegCalls, 0);
    assert.equal(trackedListeners.includes('statusbar-addons-ready'), false);
    standaloneUi.dispose();
    assert.equal(legacyUnregCalls, 0);

    // 2. Pure V3 mode registers status item, settings page (showLocaleSwitch: false), and both commands
    const statusItems = [];
    const settingsPages = [];
    const commands = new Map();
    const serviceUnsubs = [];
    const overlayCtrl = createDeclarativeOverlayController();
    const v3Ctx = {
      apiVersion: 3,
      meta: { pluginId: 'ko-thought-translator', version: '6.1.0' },
      env: { surface: 'desktop', hostVersion: '6.1.0', capabilities: {} },
      services: {
        onDidChange(name, cb) {
          serviceUnsubs.push({ name, cb, unsubbed: false });
          return () => {
            serviceUnsubs[serviceUnsubs.length - 1].unsubbed = true;
          };
        },
      },
      ui: {
        registerStatusItem(spec) {
          const item = { spec, disposed: false, update() {}, dispose() { item.disposed = true; } };
          statusItems.push(item);
          return item;
        },
        registerSettingsPage(spec) {
          const page = { spec, disposed: false, dispose() { page.disposed = true; } };
          settingsPages.push(page);
          return page;
        },
        registerCommand(id, spec) {
          const cmd = { id, spec, disposed: false, update() {}, dispose() { cmd.disposed = true; } };
          commands.set(id, cmd);
          return cmd;
        },
        openModal: (opts) => overlayCtrl.openModal(opts),
        injectStyle() {},
        removeStyle() {},
      },
      lifecycle: { onDispose() {} },
    };

    const v3Ui = createQuickSettingsUi({ win, doc, translator, hostCapability: createHostCapabilityAdapter(v3Ctx) });
    v3Ui.start();
    assert.equal(legacyRegCalls, 0);
    assert.equal(statusItems.length, 1);
    assert.equal(statusItems[0].spec.id, STATUSBAR_ADDON_ID);
    assert.equal(settingsPages.length, 1);
    assert.equal(settingsPages[0].spec.id, QUICK_SETTINGS_TAB_ID);
    assert.equal(settingsPages[0].spec.showLocaleSwitch, false);
    assert.equal(commands.has(HOST_ACTION_IDS.openQuickSettings), true);
    assert.equal(commands.has(HOST_ACTION_IDS.toggleEngine), true);
    assert.equal(serviceUnsubs.length, 1);
    assert.equal(serviceUnsubs[0].name, 'host.statusbar');

    v3Ui.dispose();
    assert.equal(statusItems[0].disposed, true);
    assert.equal(settingsPages[0].disposed, true);
    assert.equal(commands.get(HOST_ACTION_IDS.openQuickSettings).disposed, true);
    assert.equal(commands.get(HOST_ACTION_IDS.toggleEngine).disposed, true);
    assert.equal(serviceUnsubs[0].unsubbed, true);

    // 3. UI modal guidance references Extenra v6.1.0 when secrets vault is unavailable
    const noSecretUi = createQuickSettingsUi({ win, doc, translator, hostCapability: createHostCapabilityAdapter(v3Ctx) });
    try {
      noSecretUi.openModal();
      const modalText = collectUiText(overlayCtrl.getTree());
      assert.match(modalText, /Extenra v6\.1\.0/);
    } finally {
      noSecretUi.dispose();
    }
    assert.match(formatErrorMessage('ERR_HOST_SAVE_UNSUPPORTED'), /addon-host 업그레이드/);
  } finally {
    win.happyDOM.close();
  }
}));

// ============================================================================
// TC-V500-04: Lazy UTF-8 byte measurement (TextEncoder + VM sandbox fallback)
// ============================================================================
test('TC-V500-04: storage-port and settings-backup measure UTF-8 multi-byte payloads accurately and work in TextEncoder-less VM sandboxes', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0067', () => {
  // 1. Multi-byte Korean JSON import exceeding SETTINGS_BACKUP_MAX_BYTES by UTF-8 bytes (even if char length < limit)
  const koreanChunk = '한'.repeat(Math.ceil((SETTINGS_BACKUP_MAX_BYTES + 300) / 3));
  assert.ok(koreanChunk.length < SETTINGS_BACKUP_MAX_BYTES, 'char length is below byte limit');
  assert.ok(Buffer.byteLength(koreanChunk, 'utf8') > SETTINGS_BACKUP_MAX_BYTES, 'UTF-8 byte length exceeds limit');
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ schemaVersion: 1, enabled: true, provider: koreanChunk })),
    /ERR_SETTINGS_IMPORT_TOO_LARGE/
  );

  // 2. storage-port caps Korean cache strictly under budget in UTF-8 bytes (not UTF-16 char count)
  const budgetBytes = 4096;
  const val2kBytes = '가'.repeat(700); // 700 chars = 2,100 UTF-8 bytes
  const entries = [
    ['google-translate||item-0', val2kBytes],
    ['google-translate||item-1', val2kBytes],
    ['google-translate||item-2', val2kBytes],
  ];
  const serialized = serializeCacheEntriesToBudget(entries, budgetBytes);
  assert.ok(typeof serialized === 'string' && serialized.length > 0);
  assert.ok(
    Buffer.byteLength(serialized, 'utf8') <= budgetBytes,
    `Serialized UTF-8 bytes (${Buffer.byteLength(serialized, 'utf8')}) must stay <= ${budgetBytes}`
  );
  const parsedEntries = Object.keys(JSON.parse(serialized));
  assert.equal(parsedEntries.length, 1, 'UTF-8 byte budget must fit at most 1 entry of ~2100 UTF-8 bytes + JSON envelope in 4096B');

  const mem = new Map();
  const port = createStoragePort({
    storage: {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    },
  });
  port.setJson(STORAGE_KEYS.cache, { 'google-translate||Hello': '안녕하세요' });
  assert.deepEqual(port.getJson(STORAGE_KEYS.cache), { 'google-translate||Hello': '안녕하세요' });

  // 3. Modular src/ bundle loads and executes cleanly inside isolated subprocess without TextEncoder global
  const subOut = JSON.parse(
    runModularBundleInSubprocess(`
      const { Window } = require('happy-dom');
      delete globalThis.TextEncoder;
      const exportsObj = require(process.argv[2]);
      const vmWin = new Window({ url: 'http://127.0.0.1:4242/' });
      try {
        const vmTranslator = exportsObj.createKoTranslator({
          win: vmWin,
          doc: vmWin.document,
          settings: { enabled: true, translateStaticUi: true, translateThinking: true, showThinking: true, provider: 'google-translate' },
          fetchFn: async () => ({ ok: true, json: async () => [[['안녕하세요']]] }),
        });
        const startedVersion = vmTranslator.start().version;
        vmTranslator.dispose();
        process.stdout.write(JSON.stringify({ pluginVersion: exportsObj.PLUGIN_VERSION, startedVersion, noTextEncoder: typeof globalThis.TextEncoder === 'undefined' }));
      } finally {
        vmWin.happyDOM.close();
      }
    `)
  );
  assert.equal(subOut.noTextEncoder, true);
  assert.equal(subOut.pluginVersion, '6.1.0');
  assert.equal(subOut.startedVersion, '6.1.0');
}));

// ============================================================================
// TC-V500-05: CI workflow v5.0.0 SHA + ag-addon check & build-userscript alignment
// ============================================================================
test('TC-V500-05: CI pins Extenra v6.1.0 SHA + ag-addon check and build-userscript retires antigravity-addons alias & blocks internal TLDs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0068', () => {
  const ciYml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');
  assert.match(ciYml, new RegExp(`ref:\\s*${EXTENRA_V610_SHA}\\b`));
  assert.match(ciYml, /Extenra v6\.1\.0/);
  assert.match(ciYml, /ag-addon\.js\s+check\s+--manifest\s+addon-manifest\.v4\.json/);
  assert.doesNotMatch(ciYml, /persist-credentials:\s*true/);

  // resolveExtenraBinPath never references legacy antigravity-addons directory
  const resolvedDefault = resolveExtenraBinPath(null);
  assert.equal(resolvedDefault.includes('antigravity-addons'), false);
  assert.ok(resolvedDefault.endsWith(path.join('extenra', 'bin', 'addon-host.js')));

  // assertSafeUpdateBaseUrl blocks internal TLDs aligned with endpoint-validator
  for (const internalUrl of [
    'https://router.lan/releases',
    'https://nas.home/releases',
    'https://pkg.corp/releases',
    'https://mirror.intranet/releases',
    'https://gw.home.arpa/releases',
    'https://dns.arpa/releases',
  ]) {
    assert.throws(
      () => assertSafeUpdateBaseUrl(internalUrl),
      /ERR_INVALID_UPDATE_BASE_URL/,
      `Expected internal TLD update URL to be rejected: ${internalUrl}`
    );
  }
}));

// ============================================================================
// TC-V500-06: Real Extenra v5.0.0 SDK E2E (Acorn 8.19, Default-Deny, DOMException)
// ============================================================================
test(
  'TC-V500-06: Real Extenra v5.0.0 SDK E2E verifies ag-addon check (bundled Acorn), manifest validator, settingsBridge Default-Deny, and DOMException sanitization',
  { skip: resolveExtenraRoot() || process.env.CI === 'true' ? false : 'Sibling extenra v5.0.0 repo not present locally' },
  veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0069', async () => {
    const extenraRoot = resolveExtenraRoot();
    if (!extenraRoot) {
      assert.fail('Sibling extenra v5.0.0 repository is required in CI');
    }

    // 1. Standalone bundled Acorn 8.19 exists & legacy js-fallback-parser.js is gone
    assert.equal(fs.existsSync(path.join(extenraRoot, 'packages', 'sdk', 'dist', 'acorn.cjs')), true);
    assert.equal(fs.existsSync(path.join(extenraRoot, 'packages', 'sdk', 'src', 'js-fallback-parser.js')), false);

    // 2. Real Extenra v6.0.1 manifest validator rejects 5.0.0 and accepts 6.0.0 across both profiles
    const { validateAddonManifest } = require(path.join(extenraRoot, 'src', 'core', 'manifest-validator.js'));
    const { createTestHost } = require(path.join(extenraRoot, 'packages', 'sdk', 'src', 'test-host.js'));
    const manifest = loadSourceAddonManifest(MANIFEST_PATH);

    for (const hostProfileId of ['antigravity-desktop', 'antigravity-remote-web']) {
      const oldRes = validateAddonManifest(manifest, { hostProfileId, hostVersion: '6.0.1', checkFilesExist: false });
      assert.equal(oldRes.ok, false);
      assert.equal(oldRes.reason, 'ERR_INCOMPATIBLE_HOST_VERSION');

      const v6Res = validateAddonManifest(manifest, { hostProfileId, hostVersion: '6.1.0', checkFilesExist: false });
      assert.equal(v6Res.ok, true, `Extenra v6.1.0 manifest validation failed on ${hostProfileId}: ${JSON.stringify(v6Res)}`);
      assert.equal(v6Res.sourceSchemaVersion, 4);
    }

    // 3. Real Extenra v6.1.0 createTestHost Desktop & Remote Web parity
    for (const surface of ['desktop', 'remote-web']) {
      const host = createTestHost({
        surface,
        hostVersion: '6.1.0',
        themeMode: 'dark',
        initialSettings:
          surface === 'desktop'
            ? {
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
              }
            : {},
      });

      let mountedCtx = null;
      let translator = null;
      let ui = null;
      await host.mountPlugin(manifest, (ctx) => {
        mountedCtx = ctx;
        const adapted = createHostCapabilityAdapter(ctx);
        translator = createKoTranslator({
          win: host.win,
          doc: host.doc,
          hostCapability: adapted,
          fetchFn: async () => ({ ok: true, json: async () => [[['v5 번역']]] }),
        });
        ui = createQuickSettingsUi({
          win: host.win,
          doc: host.doc,
          translator,
          hostCapability: adapted,
        });
        ctx.lifecycle.onDispose(() => {
          ui.dispose();
          translator.dispose();
        });
        translator.start();
        ui.start();
      });

      try {
        assert.equal(mountedCtx.env.hostVersion, '6.1.0');
        assert.equal(mountedCtx.env.capabilities.hasStructuredDiagnostics, true);

        // DOMException prototype getter Zero-Raw-Echo via Extenra v5.0.0 ctx.security.sanitizeError
        const domErr = new DOMException('Authorization: Bearer sk-live-DOM_SECRET_999', 'AbortError');
        const sanitizedDom = mountedCtx.security.sanitizeError(domErr);
        assert.equal(sanitizedDom.safeSummary.includes('DOM_SECRET_999'), false);
        assert.equal(sanitizedDom.safeSummary.includes('sk-live-'), false);

        if (surface === 'desktop') {
          // settingsBridge.rejectSecrets Default-Deny blocks plaintext secrets & allows benign fields (maxTokens)
          const blocked = await mountedCtx.settingsBridge.save({
            schemaVersion: 1,
            enabled: true,
            apiKey: 'sk-proj-v5-secret-blocked-123456',
          });
          assert.equal(blocked.ok, false);
          assert.equal(blocked.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

          const allowed = await mountedCtx.settingsBridge.save({
            schemaVersion: 1,
            enabled: true,
            provider: 'google-translate',
            maxTokens: 2048,
          });
          assert.equal(allowed.ok, true);
        }

        // Clean dispose with zero leaks
        assert.equal(host.disposePlugin('ko-thought-translator'), true);
        assert.equal(mountedCtx.lifecycle.signal.aborted, true);
        assert.equal(translator.getStatus().disposed, true);
        assert.equal(host.getStatusItems().length, 0);
        assert.equal(host.getSettingsPages().length, 0);
      } finally {
        host.disposePlugin('ko-thought-translator');
      }
    }
  })
);
