'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('INT');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Window } = require('happy-dom');

const { validateAddonManifestContract, loadSourceAddonManifest } = require('../../host/addon-registry');
const { createHostCapabilityAdapter } = require('../../src/adapters/antigravity/host-capability-adapter');
const {
  formatUpdateErrorMessage,
  summarizePluginUpdateInfo,
  createQuickSettingsUi,
  QUICK_SETTINGS_NODE_IDS,
  QUICK_SETTINGS_ACTION_IDS,
} = require('../../src/adapters/antigravity/quick-settings-ui');
const { createDeclarativeOverlayController } = require('./_declarative-ui-helper');
const { createKoTranslator } = require('../../src/index');
const {
  sha256Hex,
  buildDeterministicTarGz,
  formatSha256Sums,
  packRelease,
} = require('../../scripts/pack-release');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_V3_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');
const SIBLING_EXTENRA_ROOT = path.resolve(REPO_ROOT, '..', 'extenra');
const SDK_TEST_HOST_PATH = path.join(SIBLING_EXTENRA_ROOT, 'packages', 'sdk', 'src', 'test-host.js');
const GITHUB_INSTALLER_PATH = path.join(SIBLING_EXTENRA_ROOT, 'src', 'runtime', 'main', 'github-addon-installer.js');
const HAS_SIBLING_EXTENRA =
  fs.existsSync(SDK_TEST_HOST_PATH) && fs.existsSync(GITHUB_INSTALLER_PATH);

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeFakeTranslator(version = '3.4.0') {
  const status = {
    version,
    enabled: true,
    translateStaticUi: true,
    translateThinking: true,
    showThinking: true,
    provider: 'google-translate',
    cacheSize: 0,
    lastError: null,
  };
  return {
    getStatus: () => ({ ...status }),
    getConfigSnapshot: () => ({
      ...status,
      llmConfig: {
        baseUrl: 'http://127.0.0.1:11434',
        model: 'gemma3:4b',
        apiFormat: 'ollama',
        timeoutMs: 15000,
        allowRemoteHttps: false,
      },
      cloudApiConfig: {
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        timeoutMs: 15000,
      },
      customProviders: [],
      failClosed: false,
      settingsMissing: false,
      canSaveSettings: true,
    }),
    saveSettings: async () => ({ ok: true }),
    retranslateNow: () => {},
    subscribeStatus: () => () => {},
  };
}

function makeMinimalV3Ctx(overrides = {}) {
  return {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', displayName: 'Test', version: '3.4.0', trustLevel: 'trusted' },
    env: { surface: 'desktop', hostVersion: '3.9.0', capabilities: {} },
    ui: {
      registerStatusItem: () => () => {},
      registerSettingsPage: () => () => {},
      registerCommand: () => () => {},
      openModal: () => ({ close() {} }),
      injectStyle: () => {},
      removeStyle: () => {},
    },
    storage: { get: async () => null, set: async () => {} },
    lifecycle: { onDispose: () => {} },
    ...overrides,
  };
}

test('host/addon-registry validates optional AddonManifest.v3.update metadata and rejects unsafe shapes', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0025', () => {
  const base = loadSourceAddonManifest(MANIFEST_V3_PATH);
  const okRes = validateAddonManifestContract(base, null, { hostVersion: '6.1.0', checkFilesExist: false });
  assert.equal(okRes.ok, true);

  const okWithAsset = validateAddonManifestContract(
    {
      ...base,
      update: {
        github: 'jaeseongs95/antigravity-ko-translator',
        assetName: 'antigravity-ko-translator-v3.4.0.tar.gz',
        checksumAsset: 'SHA256SUMS.txt',
        channel: 'prerelease',
      },
    },
    null,
    { hostVersion: '6.1.0', checkFilesExist: false }
  );
  assert.equal(okWithAsset.ok, true);

  const invalidCases = [
    null,
    [],
    { github: 'jaeseongs95/antigravity-ko-translator', extraKey: true },
    { github: 'not-a-slug' },
    { github: 'jaeseongs95/..' },
    { github: 'jaeseongs95/antigravity-ko-translator', assetName: '../evil.tar.gz' },
    { github: 'jaeseongs95/antigravity-ko-translator', assetName: 'nul.tar.gz' },
    { github: 'jaeseongs95/antigravity-ko-translator', checksumAsset: 'sub/SHA256SUMS.txt' },
    { github: 'jaeseongs95/antigravity-ko-translator', channel: 'nightly' },
  ];
  for (const badUpdate of invalidCases) {
    const res = validateAddonManifestContract({ ...base, update: badUpdate }, null, {
      hostVersion: '6.1.0',
      checkFilesExist: false,
    });
    assert.equal(res.ok, false, `must reject update=${JSON.stringify(badUpdate)}`);
    assert.equal(res.reason, 'ERR_INVALID_UPDATE_METADATA');
  }
}));

test('host-capability-adapter wraps ctx.updates safely for present, missing, and throwing hosts', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0026', async () => {
  const noUpdates = createHostCapabilityAdapter(makeMinimalV3Ctx());
  assert.equal(noUpdates.updates.available, false);
  assert.equal((await noUpdates.updates.getStatus()).reason, 'ERR_UPDATE_UNAVAILABLE');
  assert.equal((await noUpdates.updates.check()).reason, 'ERR_UPDATE_UNAVAILABLE');
  assert.equal((await noUpdates.updates.requestUpdate()).reason, 'ERR_UPDATE_UNAVAILABLE');
  assert.equal(typeof noUpdates.updates.onStatusChange(() => {}), 'function');

  const partialCtx = createHostCapabilityAdapter(
    makeMinimalV3Ctx({
      updates: {
        getStatus: () => Promise.reject(new Error('boom-status')),
        onStatusChange: () => {
          throw new Error('boom-sub');
        },
      },
    })
  );
  assert.equal(partialCtx.updates.available, true);
  assert.equal((await partialCtx.updates.getStatus()).reason, 'ERR_UPDATE_STATUS_FAILED');
  assert.equal((await partialCtx.updates.check()).reason, 'ERR_UPDATE_UNAVAILABLE');
  assert.equal((await partialCtx.updates.requestUpdate()).reason, 'ERR_UPDATE_UNAVAILABLE');
  assert.equal(typeof partialCtx.updates.onStatusChange(() => {}), 'function');
  assert.equal(typeof partialCtx.updates.onStatusChange(null), 'function');

  const throwingMethods = createHostCapabilityAdapter(
    makeMinimalV3Ctx({
      updates: {
        getStatus: () => ({ ok: true, supported: true }),
        check: () => Promise.reject(new Error('boom-check')),
        requestUpdate: () => Promise.reject(new Error('boom-apply')),
        onStatusChange: () => 'not-a-fn',
      },
    })
  );
  assert.equal((await throwingMethods.updates.check()).reason, 'ERR_UPDATE_CHECK_FAILED');
  assert.equal((await throwingMethods.updates.requestUpdate()).reason, 'ERR_PLUGIN_UPDATE_FAILED');
  assert.equal(typeof throwingMethods.updates.onStatusChange(() => {}), 'function');

  // Pure V3 exposes updates facade; legacy v2 wrapper fails closed (returns null) in v5.0.0
  const updatesV3Ctx = makeMinimalV3Ctx({
    updates: {
      getStatus: async () => ({ ok: true, supported: true, currentVersion: '5.0.0' }),
      check: async () => ({ ok: true, supported: true, updateAvailable: false }),
      requestUpdate: async () => ({ ok: false, supported: true, applied: false, reason: 'ERR_ALREADY_UP_TO_DATE' }),
      onStatusChange: () => () => {},
    },
  });
  const pureUpdates = createHostCapabilityAdapter(updatesV3Ctx);
  assert.equal(pureUpdates.updates.available, true);
  assert.equal((await pureUpdates.updates.getStatus()).currentVersion, '5.0.0');
  assert.equal(
    createHostCapabilityAdapter({ hostProfileId: 'antigravity-desktop', v3: updatesV3Ctx }),
    null,
    'v5.0.0 must reject legacy v2 wrapper handles fail-closed'
  );
}));

test('quick-settings-ui update helpers format all error codes and summary states accurately', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0027', () => {
  assert.match(formatUpdateErrorMessage('ERR_UPDATE_DESKTOP_ONLY'), /데스크톱/);
  assert.match(formatUpdateErrorMessage('ERR_UPDATE_SOURCE_UNBOUND'), /저장소가 연결되지/);
  assert.match(formatUpdateErrorMessage('ERR_UNTRUSTED_ASSET_SOURCE'), /신뢰된 GitHub/);
  assert.match(formatUpdateErrorMessage('ERR_UNTRUSTED_NO_RELEASE'), /신뢰된 GitHub/);
  assert.match(formatUpdateErrorMessage('ERR_ASSET_CHECKSUM_MISMATCH'), /SHA-256/);
  assert.match(formatUpdateErrorMessage('ERR_ASSET_DIGEST_MISMATCH'), /SHA-256/);
  assert.match(formatUpdateErrorMessage('ERR_UPDATE_DOWNGRADE_BLOCKED'), /다운그레이드/);
  assert.match(formatUpdateErrorMessage('ERR_ALREADY_UP_TO_DATE'), /최신 버전/);
  assert.match(formatUpdateErrorMessage('ERR_PLUGIN_UPDATE_BUSY'), /진행 중/);
  assert.match(formatUpdateErrorMessage('ERR_CUSTOM_CODE'), /ERR_PLUGIN_UPDATE_FAILED/);
  assert.match(formatUpdateErrorMessage(null), /ERR_PLUGIN_UPDATE_FAILED/);

  const pending = summarizePluginUpdateInfo({ pendingTrustApproval: true, latestVersion: '3.5.0' }, '3.4.0');
  assert.equal(pending.kind, 'warn');
  assert.equal(pending.showApply, false);
  assert.match(pending.text, /신뢰 승인 필요/);

  const avail = summarizePluginUpdateInfo({ updateAvailable: true, currentVersion: '3.4.0', latestVersion: '3.5.0' }, '3.4.0');
  assert.equal(avail.kind, 'info');
  assert.equal(avail.showApply, true);
  assert.match(avail.text, /v3\.5\.0/);

  const errInfo = summarizePluginUpdateInfo({ ok: false, reason: 'ERR_UPDATE_SOURCE_UNBOUND' }, '3.4.0');
  assert.equal(errInfo.kind, 'err');
  assert.equal(errInfo.showApply, false);

  const upToDate = summarizePluginUpdateInfo({ ok: true, updateAvailable: false, currentVersion: '3.4.0' }, '3.4.0');
  assert.equal(upToDate.kind, 'ok');
  assert.equal(upToDate.showApply, false);
  assert.match(upToDate.text, /v3\.4\.0/);
}));

test('quick-settings-ui desktop ctx.updates bar supports check, apply, trust-approval, onStatusChange, errors, and remote-web hide guard', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0028', async () => {
  const happyWin = new Window();
  try {
    const doc = happyWin.document;
    let updateListener = null;
    let unsubCalled = 0;
    let checkRes = {
      ok: true,
      supported: true,
      currentVersion: '3.4.0',
      latestVersion: '3.5.0',
      updateAvailable: true,
      host: { currentVersion: '3.9.0', latestVersion: '3.7.1', updateAvailable: true, restartRequired: false },
    };
    let applyRes = {
      ok: true,
      supported: true,
      applied: true,
      version: '3.5.0',
      requiresTrustApproval: true,
    };

    const declUi = createDeclarativeOverlayController();
    const desktopV3Ctx = makeMinimalV3Ctx({
      ui: {
        registerStatusItem: () => () => {},
        registerSettingsPage: (spec) => declUi.registerSettingsPage(spec),
        registerCommand: () => () => {},
        openModal: (opts) => declUi.openModal(opts),
        injectStyle: () => {},
        removeStyle: () => {},
      },
      updates: {
        getStatus: async () => ({
          ok: true,
          supported: true,
          currentVersion: '3.4.0',
          latestVersion: '3.4.0',
          updateAvailable: false,
          host: { currentVersion: '3.9.0', latestVersion: '3.9.0', updateAvailable: false, restartRequired: false },
        }),
        check: async () => checkRes,
        requestUpdate: async () => applyRes,
        onStatusChange: (cb) => {
          updateListener = cb;
          return () => {
            unsubCalled += 1;
            updateListener = null;
          };
        },
      },
    });

    const ui = createQuickSettingsUi({
      win: happyWin,
      doc,
      translator: makeFakeTranslator('3.4.0'),
      hostCapability: createHostCapabilityAdapter(desktopV3Ctx),
    });
    ui.openModal();
    await flushMicrotasks();

    const modal = declUi.getLatestModal();
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.updatesSection), true);
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /v3\.4\.0 · 최신 버전/);
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.updateApplyBtn), false);
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.updateHostHint), false);

    // Click check -> update available + host update hint
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.checkUpdate);
    await flushMicrotasks();
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /새 버전 v3\.5\.0 사용 가능/);
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.updateApplyBtn), true);
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.updateHostHint), true);
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateHostHint).text, /Extenra 호스트 v3\.7\.1/);

    // Click apply -> requiresTrustApproval warning (never falsely reported as active)
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.applyUpdate);
    await flushMicrotasks();
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.updateApplyBtn), false);
    assert.equal(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).variant, 'warning');
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /신뢰 승인 후 적용됩니다/);

    // Live onStatusChange event pushes new update & host restart banner
    assert.equal(typeof updateListener, 'function');
    updateListener({
      kind: 'updates-checked',
      plugin: { currentVersion: '3.4.0', latestVersion: '3.6.0', updateAvailable: true },
      host: { restartRequired: true, stagedVersion: '3.8.0' },
    });
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /v3\.6\.0/);
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.updateApplyBtn), true);
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateHostHint).text, /재시작해 주세요/);

    // Host-only event updates host hint
    updateListener({
      kind: 'host-update-staged',
      plugin: null,
      host: { restartRequired: false, updateAvailable: false },
    });
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.updateHostHint), false);

    // Apply without trust approval required -> ok
    applyRes = { ok: true, supported: true, applied: true, version: '3.6.0', requiresTrustApproval: false };
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.applyUpdate);
    await flushMicrotasks();
    assert.equal(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).variant, 'success');
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /v3\.6\.0 업데이트 적용 완료/);

    // Apply returning ERR_ALREADY_UP_TO_DATE and error
    updateListener({ kind: 'updates-checked', plugin: { currentVersion: '3.6.0', latestVersion: '3.6.1', updateAvailable: true } });
    applyRes = { ok: false, supported: true, applied: false, reason: 'ERR_ALREADY_UP_TO_DATE' };
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.applyUpdate);
    await flushMicrotasks();
    assert.equal(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).variant, 'success');
    assert.equal(modal.isVisible(QUICK_SETTINGS_NODE_IDS.updateApplyBtn), false);

    updateListener({ kind: 'updates-checked', plugin: { currentVersion: '3.6.0', latestVersion: '3.6.1', updateAvailable: true } });
    applyRes = { ok: false, supported: true, applied: false, reason: 'ERR_ASSET_CHECKSUM_MISMATCH' };
    modal.triggerAction(QUICK_SETTINGS_ACTION_IDS.applyUpdate);
    await flushMicrotasks();
    assert.equal(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).variant, 'danger');
    assert.match(modal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /SHA-256/);

    // Closing modal unsubscribes onStatusChange cleanly
    ui.closeModal();
    assert.equal(unsubCalled, 1);
    ui.dispose();

    // Error resilience: throwing check() / requestUpdate() and desktop-only response on apply + raw v3Ctx without pre-adapted updates
    const errDeclUi = createDeclarativeOverlayController();
    const errV3Ctx = makeMinimalV3Ctx({
      ui: {
        registerStatusItem: () => () => {},
        registerSettingsPage: (spec) => errDeclUi.registerSettingsPage(spec),
        registerCommand: () => () => {},
        openModal: (opts) => errDeclUi.openModal(opts),
        injectStyle: () => {},
        removeStyle: () => {},
      },
      updates: {
        getStatus: async () => ({
          ok: true,
          supported: true,
          currentVersion: '3.4.0',
          latestVersion: '3.5.0',
          updateAvailable: true,
        }),
        check: async () => {
          throw new Error('network-down');
        },
        requestUpdate: async () => {
          throw new Error('apply-down');
        },
        onStatusChange: () => () => {},
      },
    });
    const errUi = createQuickSettingsUi({
      win: happyWin,
      doc,
      translator: makeFakeTranslator('3.4.0'),
      hostCapability: { isPureV3: true, v3: errV3Ctx },
    });
    errUi.openModal();
    await flushMicrotasks();
    const errModal = errDeclUi.getLatestModal();
    errModal.triggerAction(QUICK_SETTINGS_ACTION_IDS.checkUpdate);
    await flushMicrotasks();
    assert.equal(errModal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).variant, 'danger');
    assert.match(errModal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /ERR_UPDATE_CHECK_FAILED/);
    errModal.triggerAction(QUICK_SETTINGS_ACTION_IDS.applyUpdate);
    await flushMicrotasks();
    assert.equal(errModal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).variant, 'danger');
    assert.match(errModal.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /ERR_PLUGIN_UPDATE_FAILED/);
    errUi.dispose();

    // Desktop-only response returned on requestUpdate hides bar cleanly
    const desktopOnlyApplyCtx = makeMinimalV3Ctx({
      ui: errV3Ctx.ui,
      updates: {
        getStatus: async () => ({ ok: true, supported: true, currentVersion: '3.4.0', latestVersion: '3.5.0', updateAvailable: true }),
        requestUpdate: async () => ({ ok: false, supported: false, applied: false, reason: 'ERR_UPDATE_DESKTOP_ONLY' }),
      },
    });
    const desktopOnlyUi = createQuickSettingsUi({
      win: happyWin,
      doc,
      translator: makeFakeTranslator('3.4.0'),
      hostCapability: { isPureV3: true, v3: desktopOnlyApplyCtx },
    });
    desktopOnlyUi.openModal();
    await flushMicrotasks();
    const doModal = errDeclUi.getLatestModal();
    doModal.triggerAction(QUICK_SETTINGS_ACTION_IDS.applyUpdate);
    await flushMicrotasks();
    assert.equal(doModal.isVisible(QUICK_SETTINGS_NODE_IDS.updatesSection), false);
    desktopOnlyUi.dispose();

    // Remote Web guard: supported: false / ERR_UPDATE_DESKTOP_ONLY keeps update bar hidden
    const remoteDeclUi = createDeclarativeOverlayController();
    const remoteV3Ctx = makeMinimalV3Ctx({
      env: { surface: 'remote-web', hostVersion: '3.9.0', capabilities: {} },
      ui: {
        registerStatusItem: () => () => {},
        registerSettingsPage: (spec) => remoteDeclUi.registerSettingsPage(spec),
        registerCommand: () => () => {},
        openModal: (opts) => remoteDeclUi.openModal(opts),
        injectStyle: () => {},
        removeStyle: () => {},
      },
      updates: {
        getStatus: async () => ({
          ok: false,
          supported: false,
          updateAvailable: false,
          reason: 'ERR_UPDATE_DESKTOP_ONLY',
        }),
        check: async () => ({ ok: false, supported: false, reason: 'ERR_UPDATE_DESKTOP_ONLY' }),
        requestUpdate: async () => ({ ok: false, supported: false, applied: false, reason: 'ERR_UPDATE_DESKTOP_ONLY' }),
        onStatusChange: () => () => {},
      },
    });
    const remoteUi = createQuickSettingsUi({
      win: happyWin,
      doc,
      translator: makeFakeTranslator('3.4.0'),
      hostCapability: createHostCapabilityAdapter(remoteV3Ctx),
    });
    remoteUi.openModal();
    await flushMicrotasks();
    assert.equal(remoteDeclUi.getLatestModal().isVisible(QUICK_SETTINGS_NODE_IDS.updatesSection), false);
    remoteUi.dispose();
  } finally {
    happyWin.close();
  }
}));

test('scripts/pack-release.js builds deterministic tar.gz + SHA256SUMS.txt and validates safety invariants', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0029', () => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-pack-rel-1-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-pack-rel-2-'));
  try {
    const r1 = packRelease({ outDir: dir1, includeUserscript: false, verifyBundle: true });
    const r2 = packRelease({ outDir: dir2, includeUserscript: false, verifyBundle: true });
    assert.equal(r1.ok, true);
    assert.equal(r1.pluginId, 'ko-thought-translator');
    assert.equal(r1.tarballName, `antigravity-ko-translator-v${r1.version}.tar.gz`);
    assert.equal(r1.tarballSha256, r2.tarballSha256, 'tar.gz output must be byte-for-byte deterministic');
    assert.equal(r1.checksumSha256, r2.checksumSha256, 'SHA256SUMS.txt must be deterministic');
    assert.ok(r1.entryCount >= 10);

    const sumsText = fs.readFileSync(r1.checksumPath, 'utf8');
    assert.equal(sumsText, `${r1.tarballSha256}  ${r1.tarballName}\n`);
    assert.equal(sha256Hex(fs.readFileSync(r1.tarballPath)), r1.tarballSha256);

    // CLI invocation (--skip-userscript)
    const cliDir = path.join(dir1, 'cli-out');
    const cliOut = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'pack-release.js'), '--out-dir', cliDir, '--skip-userscript'],
      { encoding: 'utf8' }
    );
    const parsedCli = JSON.parse(cliOut);
    assert.equal(parsedCli.ok, true);
    assert.equal(parsedCli.tarballSha256, r1.tarballSha256);

    // Helper & error boundary checks
    assert.throws(() => packRelease({ outDir: '' }), /ERR_MISSING_OUT_DIR/);
    const longPrefixName = `${'a'.repeat(60)}/${'b'.repeat(50)}/file.js`;
    const splitTar = buildDeterministicTarGz([
      { name: 'a/empty.txt', content: '' },
      { name: longPrefixName, content: 'ok' },
    ]);
    assert.ok(Buffer.isBuffer(splitTar) && splitTar.length > 0);
    assert.throws(
      () => buildDeterministicTarGz([{ name: `${'x'.repeat(160)}/${'y'.repeat(110)}.js`, content: 'too-long' }]),
      /ERR_TAR_PATH_TOO_LONG/
    );
    assert.equal(
      formatSha256Sums([
        { fileName: 'b.txt', sha256: '2'.repeat(64) },
        { fileName: 'a.txt', sha256: '1'.repeat(64) },
      ]),
      `${'1'.repeat(64)}  a.txt\n${'2'.repeat(64)}  b.txt\n`
    );

    // Mismatched version, mismatched pluginId, invalid manifest, and missing files must fail closed
    const badRepo = path.join(dir2, 'bad-repo');
    fs.mkdirSync(path.join(badRepo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(badRepo, 'package.json'), JSON.stringify({ name: 'x', version: '9.9.9' }), 'utf8');
    const validManifest = loadSourceAddonManifest(MANIFEST_V3_PATH);
    fs.writeFileSync(path.join(badRepo, 'addon-manifest.v4.json'), JSON.stringify(validManifest), 'utf8');
    assert.throws(
      () => packRelease({ repoRoot: badRepo, outDir: path.join(dir2, 'bad-out'), includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_VERSION_MISMATCH/
    );

    fs.writeFileSync(path.join(badRepo, 'package.json'), JSON.stringify({ name: 'x', version: validManifest.version }), 'utf8');
    fs.writeFileSync(
      path.join(badRepo, 'addon-manifest.v4.json'),
      JSON.stringify({ ...validManifest, pluginId: 'other-plugin' }),
      'utf8'
    );
    assert.throws(
      () => packRelease({ repoRoot: badRepo, outDir: path.join(dir2, 'bad-out'), includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_PLUGIN_ID_MISMATCH/
    );

    fs.writeFileSync(
      path.join(badRepo, 'addon-manifest.v4.json'),
      JSON.stringify({ ...validManifest, update: { channel: 'invalid' } }),
      'utf8'
    );
    assert.throws(
      () => packRelease({ repoRoot: badRepo, outDir: path.join(dir2, 'bad-out'), includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_MANIFEST_INVALID/
    );

    fs.writeFileSync(path.join(badRepo, 'addon-manifest.v4.json'), JSON.stringify(validManifest), 'utf8');
    assert.throws(
      () => packRelease({ repoRoot: badRepo, outDir: path.join(dir2, 'bad-out'), includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_NON_REGULAR_OR_MISSING/
    );

    // CLI error path returns non-zero exit code
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [
            path.join(REPO_ROOT, 'scripts', 'pack-release.js'),
            '--out-dir',
            path.join(dir2, 'cli-err'),
            '--skip-bundle-check',
            '--update-base-url',
            'https://example.invalid',
            '--extenra-bin',
            path.join(dir2, 'missing-addon-host.js'),
          ],
          { encoding: 'utf8', stdio: 'pipe' }
        )
    );
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
}));

test(
  'Real Extenra v3.9.0 E2E: packed release archive + SHA256SUMS.txt passes installAddonFromGitHub and ctx.updates works on createTestHost',
  { skip: HAS_SIBLING_EXTENRA || process.env.CI === 'true' ? false : 'Sibling extenra v3.9.0 repo not present locally' },
  veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0030', async () => {
    const { createTestHost } = require(SDK_TEST_HOST_PATH);
    const { installAddonFromGitHub } = require(GITHUB_INSTALLER_PATH);
    const manifest = loadSourceAddonManifest(MANIFEST_V3_PATH);

    // 1. Pack release archive + SHA256SUMS.txt and feed into real Extenra v3.9.0 installAddonFromGitHub
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v370-e2e-'));
    try {
      const releaseOut = path.join(tmpRoot, 'release');
      const packed = packRelease({ outDir: releaseOut, includeUserscript: true, verifyBundle: true });
      assert.equal(packed.ok, true);
      assert.equal(packed.assets.length, 3);
      const tarBuf = fs.readFileSync(packed.tarballPath);
      const sumsBuf = fs.readFileSync(packed.checksumPath);
      const releaseTag = `v${packed.version}`;
      const tarUrl = `https://release-assets.githubusercontent.com/jaeseongs95/${packed.tarballName}`;
      const sumsUrl = 'https://release-assets.githubusercontent.com/jaeseongs95/SHA256SUMS.txt';

      const mockRelease = {
        tag_name: releaseTag,
        draft: false,
        prerelease: false,
        html_url: `https://github.com/jaeseongs95/antigravity-ko-translator/releases/tag/${releaseTag}`,
        published_at: '2026-12-01T06:40:00Z',
        assets: [
          { name: packed.tarballName, browser_download_url: tarUrl, digest: `sha256:${packed.tarballSha256}` },
          { name: 'SHA256SUMS.txt', browser_download_url: sumsUrl, digest: `sha256:${packed.checksumSha256}` },
        ],
      };

      const addonsDir = path.join(tmpRoot, 'addons.d');
      const pluginsRootDir = path.join(tmpRoot, 'plugins');
      const existingDataDir = path.join(pluginsRootDir, 'ko-thought-translator', 'data');
      fs.mkdirSync(existingDataDir, { recursive: true });
      fs.writeFileSync(path.join(existingDataDir, 'keep.txt'), 'preserve-me', 'utf8');

      const fetchJson = async () => ({ ok: true, status: 200, data: mockRelease });
      const fetchBuffer = async (url) => {
        if (url === tarUrl) return { ok: true, status: 200, buffer: tarBuf };
        if (url === sumsUrl) return { ok: true, status: 200, buffer: sumsBuf };
        return { ok: false, status: 404, reason: 'ERR_NOT_FOUND', buffer: null };
      };

      const installed = await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/antigravity-ko-translator',
        expectedPluginId: 'ko-thought-translator',
        addonsDir,
        pluginsRootDir,
        profile: {
          id: 'antigravity-desktop',
          compatibleHostProfiles: ['antigravity-desktop'],
          supportedCapabilities: ['renderer'],
        },
        hostVersion: '6.1.0',
        minVersionExclusive: '3.3.0',
        fetchJson,
        fetchBuffer,
      });

      assert.equal(installed.ok, true, `Extenra v5.0.0 install failed: ${JSON.stringify(installed)}`);
      assert.equal(installed.pluginId, 'ko-thought-translator');
      assert.equal(installed.version, packed.version);
      assert.equal(installed.verifiedTier, 'release-checksum-verified');
      assert.equal(installed.requiresTrustApproval, true);
      assert.equal(
        installed.liveRendererBundleSha256,
        manifest.integrity.rendererBundleSha256
      );
      assert.equal(fs.readFileSync(path.join(existingDataDir, 'keep.txt'), 'utf8'), 'preserve-me');

      // Downgrade / same-version check must be blocked
      const downgradeBlocked = await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/antigravity-ko-translator',
        expectedPluginId: 'ko-thought-translator',
        addonsDir,
        pluginsRootDir,
        profile: {
          id: 'antigravity-desktop',
          compatibleHostProfiles: ['antigravity-desktop'],
          supportedCapabilities: ['renderer'],
        },
        hostVersion: '6.1.0',
        minVersionExclusive: packed.version,
        fetchJson,
        fetchBuffer,
      });
      assert.equal(downgradeBlocked.ok, false);
      assert.equal(downgradeBlocked.reason, 'ERR_UPDATE_DOWNGRADE_BLOCKED');

      // Tampered checksum must fail closed
      const tamperedSums = Buffer.from(`${'0'.repeat(64)}  ${packed.tarballName}\n`, 'utf8');
      const tamperedRes = await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/antigravity-ko-translator',
        expectedPluginId: 'ko-thought-translator',
        addonsDir,
        pluginsRootDir,
        profile: {
          id: 'antigravity-desktop',
          compatibleHostProfiles: ['antigravity-desktop'],
          supportedCapabilities: ['renderer'],
        },
        hostVersion: '6.1.0',
        fetchJson: async () => ({
          ok: true,
          status: 200,
          data: {
            ...mockRelease,
            assets: [
              { name: packed.tarballName, browser_download_url: tarUrl },
              { name: 'SHA256SUMS.txt', browser_download_url: sumsUrl },
            ],
          },
        }),
        fetchBuffer: async (url) => {
          if (url === tarUrl) return { ok: true, status: 200, buffer: tarBuf };
          if (url === sumsUrl) return { ok: true, status: 200, buffer: tamperedSums };
          return { ok: false, status: 404, reason: 'ERR_NOT_FOUND', buffer: null };
        },
      });
      assert.equal(tamperedRes.ok, false);
      assert.equal(tamperedRes.reason, 'ERR_ASSET_CHECKSUM_MISMATCH');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    // 2. Real Extenra v3.9.0 createTestHost ctx.updates parity across Desktop & Remote Web
    let updateApplyCalls = 0;
    const desktopHost = createTestHost({
      surface: 'desktop',
      hostVersion: '6.1.0',
      initialSettings: {
        'ko-thought-translator': {
          status: 'ok',
          revision: 1,
          data: { enabled: true, provider: 'google-translate', translateStaticUi: true, translateThinking: true, showThinking: true },
        },
      },
      updateState: {
        'ko-thought-translator': {
          currentVersion: manifest.version,
          latestVersion: manifest.version,
          updateAvailable: false,
        },
      },
      onPluginUpdateRequest: async () => {
        updateApplyCalls += 1;
        return { ok: true, applied: true, version: '6.2.0', requiresTrustApproval: true };
      },
    });

    let desktopTranslator = null;
    let desktopUi = null;
    await desktopHost.mountPlugin(manifest, (ctx) => {
      const adapted = createHostCapabilityAdapter(ctx);
      desktopTranslator = createKoTranslator({
        win: desktopHost.win,
        doc: desktopHost.doc,
        hostCapability: adapted,
      });
      desktopUi = createQuickSettingsUi({
        win: desktopHost.win,
        doc: desktopHost.doc,
        translator: desktopTranslator,
        hostCapability: adapted,
      });
      desktopTranslator.start();
      desktopUi.start();
    });
    try {
      assert.equal(desktopUi.openModal(), true);
      await flushMicrotasks();
      const overlays = desktopHost.getOverlays({ pluginId: 'ko-thought-translator' });
      assert.equal(overlays.length, 1);
      const ovId = overlays[0].id;
      assert.equal(desktopHost.getOverlayNode(ovId, QUICK_SETTINGS_NODE_IDS.updatesSection).hidden, false);
      assert.match(desktopHost.getOverlayNode(ovId, QUICK_SETTINGS_NODE_IDS.updateStatus).textContent, /최신 버전/);
      assert.equal(desktopHost.getOverlayNode(ovId, QUICK_SETTINGS_NODE_IDS.updateApplyBtn).hidden, true);

      desktopHost.emitUpdateStatus('ko-thought-translator', {
        currentVersion: manifest.version,
        latestVersion: '6.2.0',
        updateAvailable: true,
      });
      assert.equal(desktopHost.getOverlayNode(ovId, QUICK_SETTINGS_NODE_IDS.updateApplyBtn).hidden, false);
      assert.match(desktopHost.getOverlayNode(ovId, QUICK_SETTINGS_NODE_IDS.updateStatus).textContent, /v6\.2\.0/);

      desktopHost.triggerOverlayNode(ovId, QUICK_SETTINGS_NODE_IDS.updateApplyBtn, { type: 'click' });
      await flushMicrotasks();
      assert.equal(updateApplyCalls, 1);
      assert.match(desktopHost.getOverlayNode(ovId, QUICK_SETTINGS_NODE_IDS.updateStatus).textContent, /신뢰 승인/);
    } finally {
      desktopUi.dispose();
      desktopTranslator.dispose();
    }

    const remoteHost = createTestHost({
      surface: 'remote-web',
      hostVersion: '6.1.0',
    });
    let remoteTranslator = null;
    let remoteUi = null;
    await remoteHost.mountPlugin(manifest, (ctx) => {
      const adapted = createHostCapabilityAdapter(ctx);
      remoteTranslator = createKoTranslator({
        win: remoteHost.win,
        doc: remoteHost.doc,
        hostCapability: adapted,
      });
      remoteUi = createQuickSettingsUi({
        win: remoteHost.win,
        doc: remoteHost.doc,
        translator: remoteTranslator,
        hostCapability: adapted,
      });
      remoteTranslator.start();
      remoteUi.start();
    });
    try {
      assert.equal(remoteUi.openModal(), true);
      await flushMicrotasks();
      const remoteOverlays = remoteHost.getOverlays({ pluginId: 'ko-thought-translator' });
      assert.equal(remoteOverlays.length, 1);
      assert.equal(
        remoteHost.getOverlayNode(remoteOverlays[0].id, QUICK_SETTINGS_NODE_IDS.updatesSection).hidden,
        true
      );
    } finally {
      remoteUi.dispose();
      remoteTranslator.dispose();
    }
  })
);
