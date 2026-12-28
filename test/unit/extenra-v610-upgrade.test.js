'use strict';

/**
 * Extenra v6.1.0 ("Interface Contracts & Isolation Hardening") Alignment Suite.
 *
 * Verifies:
 * 1. AnalyzerPolicyV1 (`--policy 1 --format json|text` = 0 diagnostics, `--policy 99` = ERR_SDK_UNSUPPORTED_POLICY_VERSION).
 * 2. TestHarnessV1 (`testHarnessVersion: 1`) Desktop & Remote Web E2E: Closed Shadow DOM opaque overlay handle,
 *    declarative settings page, automatic password masking (`cloudApiKeyDraft`), and zero-leak disposal/revocation.
 * 3. Tier-2 Declarative UI contract (`permissions.ui.canvas === false`, `MODAL_CSS === ''`, `application/json` export MIME).
 * 4. v6.1.0 SRI-pinned Userscript build (`astViolations: 0`, exact v6.1.0 host-lib SHA-256).
 * 5. v6.1.0 path/manifest hardening (`CLOCK$`, C1/Bidi/zero-width control chars, leading-space segments, untrimmed paths,
 *    and non-escaping `..foo` allowance).
 * 6. CI workflow Extenra v6.1.0 SHA pinning & version `6.1.0` metadata alignment.
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('INT');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { Window } = require('happy-dom');

const {
  PLUGIN_VERSION,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_TAB_ID,
  createKoTranslator,
  createQuickSettingsUi,
  createHostCapabilityAdapter,
} = require('../../src/index');
const { MODAL_CSS } = require('../../src/adapters/antigravity/quick-settings-ui');
const { QUICK_SETTINGS_NODE_IDS } = require('../../src/adapters/antigravity/quick-settings-schema');
const { loadSourceAddonManifest, validateAddonManifestContract } = require('../../host/addon-registry');
const {
  hasControlChar,
  isEscapingRelativePath,
  isStrictlyInsideDir,
  assertSafeOutputFilePath,
} = require('../../scripts/fs-safety');
const {
  DEFAULT_HOST_LIB_URL,
  DEFAULT_HOST_LIB_SHA256,
  buildUserscript,
} = require('../../scripts/build-userscript');
const { buildBundle } = require('../../scripts/build');
const { createDeclarativeOverlayController, findNodeById, walkUiNodes } = require('./_declarative-ui-helper');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
const EXTENRA_V610_SHA = '3449efd94fbc5254d774ec5e8c118b2b2bc58f83';
const EXTENRA_V610_HOST_LIB_SHA256 = '5ae561fcc73a8e09ac5b8e0307d59f648c54e0865bd7c4740b04bd549d3d7a44';

function resolveExtenraRoot() {
  const dir = path.resolve(REPO_ROOT, '..', 'extenra');
  return fs.existsSync(path.join(dir, 'packages', 'sdk', 'src', 'test-host.js')) &&
    fs.existsSync(path.join(dir, 'packages', 'sdk', 'bin', 'ag-addon.js')) &&
    fs.existsSync(path.join(dir, 'src', 'core', 'manifest-validator.js'))
    ? dir
    : null;
}

// ============================================================================
// TC-V610-01: Version 6.1.0 metadata, CI pinning, and Tier-2 declarative UI contract
// ============================================================================
test('TC-V610-01: version 6.1.0 alignment, CI Extenra v6.1.0 SHA pin, and Tier-2 declarative UI contract', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0076', async () => {
  assert.equal(PLUGIN_VERSION, '6.1.0');
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const pluginJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  const manifest = loadSourceAddonManifest(MANIFEST_PATH);

  assert.equal(pkg.version, '6.1.0');
  assert.equal(pluginJson.version, '6.1.0');
  assert.equal(manifest.version, '6.1.0');
  assert.equal(manifest.compatibility.minHostVersion, '6.1.0');
  assert.equal(manifest.permissions.ui.canvas, false);
  assert.equal(MODAL_CSS, '');

  assert.equal(DEFAULT_HOST_LIB_SHA256, EXTENRA_V610_HOST_LIB_SHA256);
  assert.match(DEFAULT_HOST_LIB_URL, /\/v6\.1\.0\/antigravity-remote-host\.lib\.js$/);

  const ciYml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');
  assert.match(ciYml, new RegExp(`ref:\\s*${EXTENRA_V610_SHA}\\b`));
  assert.match(ciYml, /ag-addon\.js\s+check\s+--manifest\s+addon-manifest\.v4\.json\s+--policy\s+1\s+--format\s+json/);

  // Export uses exact SAFE_EXPORT_MIME_TYPES.JSON ('application/json')
  const exportCalls = [];
  const win = new Window({ url: 'https://antigravity.local/' });
  const overlayCtrl = createDeclarativeOverlayController();
  try {
    const v3Ctx = {
      apiVersion: 3,
      meta: { pluginId: 'ko-thought-translator', version: '6.1.0', trustLevel: 'trusted', sourceSchemaVersion: 4 },
      env: { surface: 'desktop', hostVersion: '6.1.0', capabilities: { hasFiles: true, hasSecrets: true } },
      ui: {
        registerStatusItem: () => ({ update() {}, dispose() {} }),
        registerSettingsPage: () => ({ update() {}, dispose() {} }),
        registerCommand: () => ({ update() {}, dispose() {} }),
        openModal: (opts) => overlayCtrl.openModal(opts),
        showToast: () => ({ dismiss() {} }),
        injectStyle() {},
        removeStyle() {},
      },
      files: {
        exportText: async (opts) => {
          exportCalls.push(opts);
          return { ok: true, bytes: 128 };
        },
        importText: async () => ({ ok: false, cancelled: true }),
      },
      secrets: {
        getPersistenceMode: () => 'os-encrypted',
        has: async () => false,
        set: async () => ({ ok: true }),
        delete: async () => true,
      },
      storage: { get: async () => null, set: async () => true, onDidChange: () => () => {} },
      lifecycle: { onDispose() {} },
    };
    const adapted = createHostCapabilityAdapter(v3Ctx);
    const tr = createKoTranslator({ win, doc: win.document, hostCapability: adapted });
    const ui = createQuickSettingsUi({ win, doc: win.document, translator: tr, hostCapability: adapted });
    try {
      tr.start();
      ui.start();
      assert.equal(ui.openModal(), true);
      assert.equal(ui.getOpenModalRoot(), null, 'Closed Shadow DOM handle must never expose DOM root');

      const tree = overlayCtrl.getTree();
      const passwordInput = findNodeById(tree, 'qs-cloud-api-key');
      assert.equal(passwordInput && passwordInput.inputType, 'password');
      assert.equal(walkUiNodes(tree).filter((n) => n.type === 'toggle').length, 4);

      overlayCtrl.triggerAction('export-settings');
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(exportCalls.length, 1);
      assert.equal(exportCalls[0].mimeType, 'application/json');
    } finally {
      ui.dispose();
      tr.dispose();
    }
  } finally {
    win.happyDOM.close();
  }
}));

// ============================================================================
// TC-V610-02: v6.1.0 Path, Control-Char, CLOCK$, Leading-Space & Untrimmed Hardening
// ============================================================================
test('TC-V610-02: fs-safety and addon-registry enforce v6.1.0 CLOCK$, C1/Bidi/zero-width, leading-space, untrimmed, and ..foo path rules', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0077', () => {
  // hasControlChar catches ASCII C0/DEL, C1 (0x80-0x9f), zero-width (200b-200f, feff), and Bidi overrides (202a-202e, 2066-2069)
  for (const ch of ['\u0000', '\u001f', '\u007f', '\u0080', '\u009f', '\u200b', '\u200f', '\u202a', '\u202e', '\u2066', '\u2069', '\ufeff']) {
    assert.equal(hasControlChar(`safe${ch}name`), true, `Expected control/invisible char U+${ch.codePointAt(0).toString(16)} to be flagged`);
  }
  assert.equal(hasControlChar('normal-file_name.js'), false);

  // isEscapingRelativePath: rejects '..' and '../x', allows valid '..foo'
  assert.equal(isEscapingRelativePath('..', '/'), true);
  assert.equal(isEscapingRelativePath('../escape', '/'), true);
  assert.equal(isEscapingRelativePath('..\\escape', '\\'), true);
  assert.equal(isEscapingRelativePath('..foo', '/'), false);
  assert.equal(isEscapingRelativePath('sub/..foo.js', '/'), false);

  // isStrictlyInsideDir allows '..foo' sibling child inside baseDir while blocking actual parent escape
  const baseDir = path.join(os.tmpdir(), 'ko-v610-inside');
  assert.equal(isStrictlyInsideDir(baseDir, path.join(baseDir, '..foo')), true);
  assert.equal(isStrictlyInsideDir(baseDir, path.resolve(baseDir, '..', 'escape')), false);

  // assertSafeOutputFilePath blocks CLOCK$, C1/Bidi, leading space, untrimmed
  for (const badName of ['CLOCK$', 'clock$.txt', ' leading.txt', 'trailing.txt ', 'bidi\u202ename.js', 'c1\u0085name.js', 'zw\u200bname.js']) {
    assert.throws(() => assertSafeOutputFilePath(baseDir, badName), /ERR_RELEASE_UNSAFE_PATH/, `Expected rejection for ${JSON.stringify(badName)}`);
  }

  // addon-registry rejects CLOCK$, C1/Bidi/zero-width, leading space, and untrimmed entryFile/rootDir
  const manifest = loadSourceAddonManifest(MANIFEST_PATH);
  for (const badEntry of ['CLOCK$.js', 'clock$/index.js', ' index.js', 'index.js ', 'sub/ leading.js', 'in\u202edex.js', 'in\u0085dex.js', 'in\u200bdex.js']) {
    const res = validateAddonManifestContract(
      { ...manifest, entry: { rendererBundle: { rootDir: 'src', entryFile: badEntry, format: 'cjs' } } },
      null,
      { hostVersion: '6.1.0', checkFilesExist: false }
    );
    assert.equal(res.ok, false, `Expected manifest rejection for entryFile=${JSON.stringify(badEntry)}`);
  }
  for (const badRoot of [' src', 'src ', 'CLOCK$', 'src\u202e']) {
    const res = validateAddonManifestContract(
      { ...manifest, entry: { rendererBundle: { rootDir: badRoot, entryFile: 'index.js', format: 'cjs' } } },
      null,
      { hostVersion: '6.1.0', checkFilesExist: false }
    );
    assert.equal(res.ok, false, `Expected manifest rejection for rootDir=${JSON.stringify(badRoot)}`);
  }
}));

// ============================================================================
// TC-V610-03: Real Extenra v6.1.0 SDK E2E (AnalyzerPolicyV1 + TestHarnessV1 + SRI Userscript)
// ============================================================================
test(
  'TC-V610-03: Real Extenra v6.1.0 SDK E2E verifies AnalyzerPolicyV1 (0 diagnostics), TestHarnessV1 Desktop+Remote Web Closed Shadow DOM, password masking, zero-leak disposal, and SRI Userscript',
  { skip: resolveExtenraRoot() || process.env.CI === 'true' ? false : 'Sibling extenra v6.1.0 repo not present locally' },
  veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0078', async () => {
    const extenraRoot = resolveExtenraRoot();
    if (!extenraRoot) {
      assert.fail('Sibling extenra v6.1.0 repository is required in CI');
    }

    const agAddonBin = path.join(extenraRoot, 'packages', 'sdk', 'bin', 'ag-addon.js');
    const localBuild = buildBundle({ checkOnly: true });

    // 1. AnalyzerPolicyV1 JSON & Text pass with 0 diagnostics
    const jsonRes = JSON.parse(
      execFileSync(
        process.execPath,
        [agAddonBin, 'check', '--manifest', 'addon-manifest.v4.json', '--policy', '1', '--format', 'json'],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      )
    );
    assert.equal(jsonRes.ok, true, `AnalyzerPolicyV1 JSON check failed: ${JSON.stringify(jsonRes)}`);
    assert.equal(jsonRes.policyVersion, 1);
    assert.equal(jsonRes.policyRevision, '1.0');
    assert.deepEqual(jsonRes.diagnostics, []);
    assert.deepEqual(jsonRes.errors, []);
    assert.equal(jsonRes.rendererBundleSha256, localBuild.rendererBundleSha256);

    const textProc = spawnSync(
      process.execPath,
      [agAddonBin, 'check', '--manifest', 'addon-manifest.v4.json', '--policy', '1', '--format', 'text'],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    assert.equal(textProc.status, 0, `AnalyzerPolicyV1 text check failed: ${textProc.stderr}`);

    // 2. Unsupported policy version fails closed with ERR_SDK_UNSUPPORTED_POLICY_VERSION
    const badPolicyProc = spawnSync(
      process.execPath,
      [agAddonBin, 'check', '--manifest', 'addon-manifest.v4.json', '--policy', '99', '--format', 'json'],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    assert.notEqual(badPolicyProc.status, 0);
    assert.match(`${badPolicyProc.stdout}\n${badPolicyProc.stderr}`, /ERR_SDK_UNSUPPORTED_POLICY_VERSION/);

    // 3. TestHarnessV1 Desktop & Remote Web mountPluginDir + Closed Shadow DOM + Password Masking + Zero-Leak Cleanup
    const { createTestHost } = require(path.join(extenraRoot, 'packages', 'sdk', 'src', 'test-host.js'));
    for (const surface of ['desktop', 'remote-web']) {
      const host = createTestHost({
        surface,
        hostVersion: '6.1.0',
        themeMode: 'dark',
        remoteBridgeConnected: surface === 'remote-web',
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
      assert.equal(host.testHarnessVersion, 1, 'Extenra v6.1.0 TestHost must expose testHarnessVersion === 1');

      const mounted = await host.mountPluginDir(REPO_ROOT, { manifest: 'addon-manifest.v4.json' });
      try {
        assert.ok(mounted);
        const statusItems = host.getStatusItems();
        assert.equal(statusItems.length, 1);
        assert.equal(statusItems[0].id, STATUSBAR_ADDON_ID);
        assert.equal(statusItems[0].label, '번역:구글');

        const pages = host.getSettingsPages();
        assert.equal(pages.length, 1);
        assert.equal(pages[0].id, QUICK_SETTINGS_TAB_ID);

        // Open Quick Settings modal via TestHarnessV1 invokeStatusItem -> verify opaque Closed Shadow DOM overlay
        const invokeRes = host.invokeStatusItem('ko-thought-translator', STATUSBAR_ADDON_ID);
        assert.equal(invokeRes.ok, true, `${surface}: invokeStatusItem failed: ${JSON.stringify(invokeRes)}`);
        await new Promise((r) => setTimeout(r, 25));

        const overlays = host.getOverlays();
        assert.ok(overlays.length >= 1, `${surface}: expected declarative modal overlay`);
        const ov = overlays[0];
        const ovId = ov.id || ov.overlayId;
        assert.equal(ov.hasCanvasBody, false, `${surface}: Tier-2 declarative modal must not use canvas body`);
        assert.equal(host.getOverlayCanvas(ovId), null, `${surface}: Closed Shadow DOM overlay must not expose canvas`);
        assert.equal(ov.element ?? null, null, `${surface}: Closed Shadow DOM overlay must not expose element`);
        assert.equal(ov.bodyEl ?? null, null, `${surface}: Closed Shadow DOM overlay must not expose bodyEl`);

        // Switch to cloud-api via real segmented engine node and type a secret into password field
        const switchRes = host.triggerOverlayNode(
          ovId,
          { nodeId: QUICK_SETTINGS_NODE_IDS.engineSegmented, optionValue: 'cloud-api' },
          { type: 'click' }
        );
        assert.equal(switchRes.ok, true, `${surface}: engine switch failed: ${JSON.stringify(switchRes)}`);
        await new Promise((r) => setTimeout(r, 15));
        const afterSwitchSnap = host.getOverlayState(ovId);
        assert.equal(afterSwitchSnap.provider, 'cloud-api', `${surface}: provider must switch to cloud-api`);

        const inputRes = host.triggerOverlayNode(
          ovId,
          { nodeId: QUICK_SETTINGS_NODE_IDS.cloudApiKey },
          { type: 'input', value: 'sk-test-v610-masked-secret-9999' }
        );
        assert.equal(inputRes.ok, true, `${surface}: cloudApiKey input failed: ${JSON.stringify(inputRes)}`);
        const snap = host.getOverlayState(ovId);
        assert.ok(snap && typeof snap === 'object', `${surface}: expected TestHarnessV1 overlay state snapshot`);
        assert.equal(snap.provider, 'cloud-api');
        assert.equal(snap.cloudApiKeyDraft, null, `${surface}: TestHarnessV1 must mask password field as null`);
        assert.equal(
          JSON.stringify(snap).includes('sk-test-v610-masked-secret-9999'),
          false,
          `${surface}: TestHarnessV1 must mask password field value in read-only state snapshots`
        );

        // Dispose / trust-revocation zero-leak verification
        assert.equal(host.disposePlugin('ko-thought-translator'), true);
        const summary = host.getMountedArtifactSummary('ko-thought-translator');
        assert.equal(summary.ownerNodeCount, 0);
        assert.equal(summary.slotCount, 0);
        assert.equal(summary.overlayCount, 0);
        assert.equal(summary.toastCount, 0);
        assert.equal(summary.dialogCount, 0);
        assert.equal(summary.statusItemCount, 0);
        assert.equal(summary.sectionActionCount, 0);
        assert.equal(summary.settingsPageCount, 0);
        assert.equal(summary.styleCount, 0);
        assert.equal(summary.sharedStyleCount, 0);
        assert.equal(summary.activeObserverCount, 0);
        assert.equal(summary.activeListenerCount, 0);
        assert.equal(summary.activeTimerCount, 0);
      } finally {
        host.disposePlugin('ko-thought-translator');
      }
    }

    // 4. v6.1.0 SRI-pinned Userscript build verifies 0 AST violations and exact v6.1.0 SHA-256
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v610-us-'));
    try {
      const usRes = buildUserscript({ outDir: tmpOut });
      assert.equal(usRes.ok, true);
      assert.equal(usRes.astViolations, 0);
      assert.equal(usRes.verification.ok, true);
      assert.equal(usRes.verification.version, '6.1.0');
      assert.equal(
        usRes.verification.hostLibRequire,
        `${DEFAULT_HOST_LIB_URL}#sha256=${EXTENRA_V610_HOST_LIB_SHA256}`
      );
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  })
);
