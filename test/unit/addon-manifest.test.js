'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  validateAddonManifestContract,
  loadSourceAddonManifest,
  registerAddonManifest,
  unregisterAddonManifest,
} = require('../../host/addon-registry');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SOURCE_MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');

test('addon-manifest.v4.json satisfies AddonManifest.v4 native modular CJS bundle + permissions + settingsBridge contract invariants', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0001', () => {
  const manifest = loadSourceAddonManifest(SOURCE_MANIFEST_PATH);
  assert.equal(manifest.schemaVersion, 4);
  assert.equal(manifest.apiVersion, 3);
  assert.equal(manifest.pluginId, 'ko-thought-translator');
  assert.equal(manifest.version, '6.1.0');
  assert.equal(manifest.trustLevel, 'trusted');
  assert.equal(manifest.compatibility.hostProfile, 'antigravity-desktop');
  assert.deepEqual(manifest.compatibility.hostProfiles, ['antigravity-desktop', 'antigravity-remote-web']);
  assert.deepEqual(manifest.compatibility.surfaces, ['desktop', 'remote-web']);
  assert.equal(manifest.compatibility.minHostVersion, '6.1.0');
  assert.deepEqual(manifest.update, {
    github: 'jaeseongs95/antigravity-ko-translator',
    checksumAsset: 'SHA256SUMS.txt',
    channel: 'stable',
  });
  assert.deepEqual(manifest.capabilities, ['renderer']);
  assert.deepEqual(manifest.entry.rendererBundle, {
    rootDir: 'src',
    entryFile: 'index.js',
    format: 'cjs',
  });
  assert.equal(manifest.entry.rendererScript, undefined);
  assert.equal(manifest.entry.mainHookScript, undefined);
  assert.equal(manifest.entry.mainHookBundle, undefined);
  assert.match(manifest.integrity.rendererBundleSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(manifest.permissions.secrets, {
    maxKeys: 8,
    maxBytes: 16384,
    allowRead: false,
  });
  assert.equal(manifest.permissions.net.userApprovedHttps, true);
  assert.deepEqual(manifest.permissions.net.localLoopback, [11434]);
  for (const host of [
    'translate.googleapis.com',
    'api.openai.com',
    'api.anthropic.com',
    'generativelanguage.googleapis.com',
    'openrouter.ai',
  ]) {
    assert.equal(manifest.permissions.net.httpsHosts.includes(host), true, `missing httpsHost: ${host}`);
  }
  assert.deepEqual(manifest.permissions.dom, { documentTransform: true });
  assert.deepEqual(manifest.permissions.services, { consume: ['host.statusbar'] });
  assert.equal(manifest.permissions.ui.statusItems, true);
  assert.equal(manifest.permissions.ui.settingsPages, true);
  assert.equal(manifest.permissions.ui.commands, true);
  assert.equal(manifest.permissions.ui.overlays, true);
  assert.deepEqual(manifest.settingsBridge, {
    fileName: 'ko_translator_settings.json',
    maxBytes: 65536,
    rejectSecrets: true,
  });
  assert.equal(manifest.uiSlots[0].slot, 'document-transform');
  assert.equal(manifest.uiSlots[0].scope, 'native-host-only');
  assert.equal(manifest.uiSlots[0].shadow, false);
  assert.deepEqual(manifest.uiSlots[1], {
    slot: 'modal',
    slotId: 'ko-translator.quick-settings-modal',
    exclusive: false,
    scope: 'addon-owned-slot',
    shadow: true,
  });
  assert.equal(manifest.isolation.respectsNoTranslate, true);
  assert.equal(manifest.isolation.storageNamespace, 'ko-thought-translator');
  assert.equal(manifest.isolation.ipcChannelPrefix, 'ko-translator:');

  const checkDesktop = validateAddonManifestContract(manifest, null, {
    expectedHostProfileId: 'antigravity-desktop',
    hostVersion: '6.1.0',
    checkFilesExist: false,
  });
  assert.equal(checkDesktop.ok, true);

  const checkRemoteWeb = validateAddonManifestContract(manifest, null, {
    expectedHostProfileId: 'antigravity-remote-web',
    hostVersion: '6.1.0',
    checkFilesExist: false,
  });
  assert.equal(checkRemoteWeb.ok, true);

  const checkUnlistedProfile = validateAddonManifestContract(manifest, null, {
    expectedHostProfileId: 'unknown-host-profile',
    hostVersion: '6.1.0',
    checkFilesExist: false,
  });
  assert.equal(checkUnlistedProfile.ok, false);
  assert.equal(checkUnlistedProfile.reason, 'ERR_INCOMPATIBLE_HOST_PROFILE');
}));

test('addon-registry enforces v4 bundle confinement, rejects v3 schema, mainHook, restricted settingsBridge, reserved files, and invalid document-transform', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0002', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-addon-reg-v4-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const pluginDir = path.join(pluginsRoot, 'ko-thought-translator');
    fs.cpSync(path.join(REPO_ROOT, 'src'), path.join(pluginDir, 'src'), { recursive: true });

    const baseManifest = loadSourceAddonManifest(SOURCE_MANIFEST_PATH);

    // 1. Valid registration & unregistration
    const paths = {
      SOURCE_MANIFEST_PATH,
      PLUGINS_ROOT_DIR: pluginsRoot,
      ADDONS_DIR: path.join(dir, 'addons.d'),
      MANIFEST_PATH: path.join(dir, 'addons.d', 'ko-thought-translator.json'),
      ADDONS_LOCK_PATH: path.join(dir, 'addon-host-addons.lock'),
    };
    const reg = registerAddonManifest(paths);
    assert.equal(reg.ok, true);
    assert.equal(fs.existsSync(paths.MANIFEST_PATH), true);
    assert.equal(unregisterAddonManifest(paths), true);
    assert.equal(fs.existsSync(paths.MANIFEST_PATH), false);

    // 2. Traversal entry.rendererBundle.rootDir MUST be rejected
    const badTraversal = validateAddonManifestContract(
      { ...baseManifest, entry: { rendererBundle: { rootDir: '../outside', entryFile: 'index.js', format: 'cjs' } } },
      pluginsRoot,
      { checkFilesExist: true }
    );
    assert.equal(badTraversal.ok, false);
    assert.equal(badTraversal.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');

    // 3. mainHook MUST be forbidden in v4 renderer-only plugin, and schemaVersion: 3 MUST fail closed
    const badV3Schema = validateAddonManifestContract(
      { ...baseManifest, schemaVersion: 3 },
      pluginsRoot,
      { checkFilesExist: false }
    );
    assert.equal(badV3Schema.ok, false);
    assert.equal(badV3Schema.reason, 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION');

    const badMainHook = validateAddonManifestContract(
      {
        ...baseManifest,
        capabilities: ['renderer', 'mainHook'],
        entry: {
          rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
          mainHookBundle: { rootDir: 'main', entryFile: 'index.js', format: 'cjs' },
        },
      },
      pluginsRoot,
      { checkFilesExist: false }
    );
    assert.equal(badMainHook.ok, false);
    assert.equal(badMainHook.reason, 'ERR_MAIN_HOOK_FORBIDDEN_IN_V4_PLUGIN');

    // 4. restricted trustLevel with settingsBridge MUST fail closed
    const badRestricted = validateAddonManifestContract(
      { ...baseManifest, trustLevel: 'restricted' },
      pluginsRoot,
      { checkFilesExist: false }
    );
    assert.equal(badRestricted.ok, false);
    assert.equal(badRestricted.reason, 'ERR_RESTRICTED_SETTINGS_BRIDGE_FORBIDDEN');

    // 5. Reserved settingsBridge filename MUST be rejected
    const badReserved = validateAddonManifestContract(
      { ...baseManifest, settingsBridge: { fileName: 'trust-policy.json', maxBytes: 65536 } },
      pluginsRoot,
      { checkFilesExist: false }
    );
    assert.equal(badReserved.ok, false);
    assert.equal(badReserved.reason, 'ERR_INVALID_SETTINGS_BRIDGE');

    // 6. document-transform with shadow: true or wrong scope MUST be rejected
    const badShadow = validateAddonManifestContract(
      {
        ...baseManifest,
        uiSlots: [{ slot: 'document-transform', slotId: 'ko-translator.native-app', scope: 'native-host-only', shadow: true }],
      },
      pluginsRoot,
      { checkFilesExist: true }
    );
    assert.equal(badShadow.ok, false);
    assert.equal(badShadow.reason, 'ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW');

    const badScope = validateAddonManifestContract(
      {
        ...baseManifest,
        uiSlots: [{ slot: 'document-transform', slotId: 'ko-translator.native-app', scope: 'addon-owned-slot', shadow: false }],
      },
      pluginsRoot,
      { checkFilesExist: true }
    );
    assert.equal(badScope.ok, false);
    assert.equal(badScope.reason, 'ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED');

    const badNoTranslate = validateAddonManifestContract(
      {
        ...baseManifest,
        isolation: { ...baseManifest.isolation, respectsNoTranslate: false },
      },
      pluginsRoot,
      { checkFilesExist: true }
    );
    assert.equal(badNoTranslate.ok, false);
    assert.equal(badNoTranslate.reason, 'ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE');

    // 7. I7: Windows DOS device names in settingsBridge.fileName MUST be rejected
    for (const dosName of ['nul.json', 'con.json', 'com1.json', 'lpt9.json']) {
      const badDos = validateAddonManifestContract(
        { ...baseManifest, settingsBridge: { fileName: dosName, maxBytes: 65536 } },
        pluginsRoot,
        { checkFilesExist: false }
      );
      assert.equal(badDos.ok, false, `DOS name ${dosName} must be rejected`);
      assert.equal(badDos.reason, 'ERR_INVALID_SETTINGS_BRIDGE');
    }

    // 8. I7 & v3.4.0: compatibility.minHostVersion SemVer comparison and hostProfiles/excludeHostProfiles
    const tooOldHost = validateAddonManifestContract(baseManifest, pluginsRoot, {
      hostVersion: '3.6.0',
      checkFilesExist: false,
    });
    assert.equal(tooOldHost.ok, false);
    assert.equal(tooOldHost.reason, 'ERR_HOST_VERSION_TOO_OLD');

    const okHost = validateAddonManifestContract(baseManifest, pluginsRoot, {
      hostVersion: '6.1.0',
      checkFilesExist: false,
    });
    assert.equal(okHost.ok, true);

    const excludedProfile = validateAddonManifestContract(
      {
        ...baseManifest,
        compatibility: {
          ...baseManifest.compatibility,
          excludeHostProfiles: ['antigravity-remote-web'],
        },
      },
      pluginsRoot,
      { expectedHostProfileId: 'antigravity-remote-web', hostVersion: '6.1.0', checkFilesExist: false }
    );
    assert.equal(excludedProfile.ok, false);
    assert.equal(excludedProfile.reason, 'ERR_INCOMPATIBLE_HOST_PROFILE');

    const invalidHostProfiles = validateAddonManifestContract(
      {
        ...baseManifest,
        compatibility: {
          ...baseManifest.compatibility,
          hostProfiles: [],
        },
      },
      pluginsRoot,
      { expectedHostProfileId: 'antigravity-desktop', hostVersion: '6.1.0', checkFilesExist: false }
    );
    assert.equal(invalidHostProfiles.ok, false);
    assert.equal(invalidHostProfiles.reason, 'ERR_INVALID_HOST_PROFILES');

    // 9. v3 restricted localLoopback MUST fail closed
    const badRestrictedLoopback = validateAddonManifestContract(
      {
        ...baseManifest,
        trustLevel: 'restricted',
        settingsBridge: undefined,
        uiSlots: [],
        permissions: { ...baseManifest.permissions, dom: undefined },
      },
      pluginsRoot,
      { checkFilesExist: false }
    );
    assert.equal(badRestrictedLoopback.ok, false);
    assert.equal(badRestrictedLoopback.reason, 'ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('Version metadata parity (I-0043): package.json, package-lock.json, plugin.json, addon-manifest.v4.json, runtime, host-capability-adapter, CLI, and modular bundle match', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0003', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const pkgLock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  const pluginJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  const manifestV4 = loadSourceAddonManifest(SOURCE_MANIFEST_PATH);
  const { PLUGIN_VERSION, createHostCapabilityAdapter } = require('../../src/index');
  const { createTranslatorRuntime } = require('../../src/runtime/bootstrap');
  const { createAntigravityHostAdapter } = require('../../src/adapters/antigravity/host-adapter');
  const { createDefaultProviderBundle } = require('../../src/adapters/translators/default-providers');
  const { buildBundle } = require('../../scripts/build');

  const expected = pkg.version;
  assert.match(expected, /^\d+\.\d+\.\d+$/);
  assert.equal(pkgLock.version, expected, 'package-lock.json root version drift');
  assert.equal(pkgLock.packages[''].version, expected, 'package-lock.json packages[""] version drift');
  assert.equal(pluginJson.version, expected, 'plugin.json version drift');
  assert.ok(
    typeof pluginJson.description === 'string' &&
      pluginJson.description.includes(`Extenra v${manifestV4.compatibility.minHostVersion}+`),
    `plugin.json description minHostVersion drift: expected Extenra v${manifestV4.compatibility.minHostVersion}+`
  );
  assert.equal(manifestV4.version, expected, 'addon-manifest.v4.json version drift');
  assert.equal(PLUGIN_VERSION, expected, 'src/index.js PLUGIN_VERSION drift');

  // Runtime verification of src/runtime/bootstrap.js default `version` parameter
  const defaultVerRuntime = createTranslatorRuntime({
    win: {},
    doc: {},
    hostAdapter: createAntigravityHostAdapter(),
    providerBundle: createDefaultProviderBundle(),
    settings: { enabled: false, provider: 'google-translate' },
  });
  try {
    assert.equal(defaultVerRuntime.getStatus().version, expected, 'src/runtime/bootstrap.js default version drift');
  } finally {
    defaultVerRuntime.dispose();
  }

  // Runtime verification of src/adapters/antigravity/host-capability-adapter.js fallback version
  const adaptedNoMetaVer = createHostCapabilityAdapter({
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator' },
    env: { surface: 'desktop', hostProfile: 'antigravity-desktop', capabilities: {} },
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
  });
  assert.equal(adaptedNoMetaVer.version, expected, 'host-capability-adapter fallback version drift');

  // Runtime verification of host/cli.js fallback PKG_VERSION when package.json omits version
  const pkgPath = require.resolve('../../package.json');
  const cliPath = require.resolve('../../host/cli.js');
  const origPkgCache = require.cache[pkgPath];
  const origCliCache = require.cache[cliPath];
  try {
    require.cache[pkgPath] = { id: pkgPath, filename: pkgPath, loaded: true, exports: {} };
    delete require.cache[cliPath];
    const fallbackCli = require('../../host/cli.js');
    const tmpCliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-ver-cli-'));
    try {
      const status = fallbackCli.buildStatusReport({
        MANIFEST_PATH: path.join(tmpCliDir, 'manifest.json'),
        LOADER_SCRIPT_PATH: path.join(tmpCliDir, 'loader.js'),
        PLUGINS_ROOT_DIR: tmpCliDir,
        CONFIG_JSON_PATH: path.join(tmpCliDir, 'config.json'),
        SETTINGS_JSON_PATH: path.join(tmpCliDir, 'settings.json'),
      });
      assert.equal(status.version, expected, 'host/cli.js PKG_VERSION fallback drift');
    } finally {
      fs.rmSync(tmpCliDir, { recursive: true, force: true });
    }
  } finally {
    if (origPkgCache) require.cache[pkgPath] = origPkgCache;
    else delete require.cache[pkgPath];
    if (origCliCache) require.cache[cliPath] = origCliCache;
    else delete require.cache[cliPath];
  }

  // Modular bundle Merkle integrity matches addon-manifest.v4.json
  const bundleCheck = buildBundle({ checkOnly: true });
  assert.equal(bundleCheck.ok, true);
  assert.equal(bundleCheck.rendererBundleSha256, manifestV4.integrity.rendererBundleSha256);
}));
