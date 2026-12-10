'use strict';

const test = require('node:test');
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
const SOURCE_MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v3.json');

test('addon-manifest.v3.json satisfies AddonManifest.v3 API-First + permissions + settingsBridge contract invariants', () => {
  const manifest = loadSourceAddonManifest(SOURCE_MANIFEST_PATH);
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.apiVersion, 3);
  assert.equal(manifest.pluginId, 'ko-thought-translator');
  assert.equal(manifest.version, '5.0.2');
  assert.equal(manifest.trustLevel, 'trusted');
  assert.equal(manifest.compatibility.hostProfile, 'antigravity-desktop');
  assert.deepEqual(manifest.compatibility.hostProfiles, ['antigravity-desktop', 'antigravity-remote-web']);
  assert.deepEqual(manifest.compatibility.surfaces, ['desktop', 'remote-web']);
  assert.equal(manifest.compatibility.minHostVersion, '5.0.0');
  assert.deepEqual(manifest.update, {
    github: 'jaeseongs95/antigravity-ko-translator',
    checksumAsset: 'SHA256SUMS.txt',
    channel: 'stable',
  });
  assert.deepEqual(manifest.capabilities, ['renderer']);
  assert.equal(manifest.entry.rendererScript, 'dist/renderer.js');
  assert.equal(manifest.entry.mainHookScript, undefined);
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
    hostVersion: '5.0.0',
    checkFilesExist: false,
  });
  assert.equal(checkDesktop.ok, true);

  const checkRemoteWeb = validateAddonManifestContract(manifest, null, {
    expectedHostProfileId: 'antigravity-remote-web',
    hostVersion: '5.0.0',
    checkFilesExist: false,
  });
  assert.equal(checkRemoteWeb.ok, true);

  const checkUnlistedProfile = validateAddonManifestContract(manifest, null, {
    expectedHostProfileId: 'unknown-host-profile',
    hostVersion: '5.0.0',
    checkFilesExist: false,
  });
  assert.equal(checkUnlistedProfile.ok, false);
  assert.equal(checkUnlistedProfile.reason, 'ERR_INCOMPATIBLE_HOST_PROFILE');
});

test('addon-registry enforces v3 path confinement, rejects v2 schema, mainHook, restricted settingsBridge, reserved files, and invalid document-transform', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-addon-reg-v2-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const pluginDir = path.join(pluginsRoot, 'ko-thought-translator');
    fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'dist', 'renderer.js'), '// renderer\n', 'utf8');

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

    // 2. Traversal entryScript MUST be rejected
    const badTraversal = validateAddonManifestContract(
      { ...baseManifest, entry: { rendererScript: '../outside.js' } },
      pluginsRoot,
      { checkFilesExist: true }
    );
    assert.equal(badTraversal.ok, false);
    assert.equal(badTraversal.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');

    // 3. mainHook MUST be forbidden in v3 renderer-only plugin, and schemaVersion: 2 MUST fail closed
    const badV2Schema = validateAddonManifestContract(
      { ...baseManifest, schemaVersion: 2 },
      pluginsRoot,
      { checkFilesExist: false }
    );
    assert.equal(badV2Schema.ok, false);
    assert.equal(badV2Schema.reason, 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION');

    const badMainHook = validateAddonManifestContract(
      { ...baseManifest, capabilities: ['renderer', 'mainHook'], entry: { rendererScript: 'dist/renderer.js', mainHookScript: 'dist/main-hook.js' } },
      pluginsRoot,
      { checkFilesExist: false }
    );
    assert.equal(badMainHook.ok, false);
    assert.equal(badMainHook.reason, 'ERR_MAIN_HOOK_FORBIDDEN_IN_V3_PLUGIN');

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
      hostVersion: '5.0.0',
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
      { expectedHostProfileId: 'antigravity-remote-web', hostVersion: '5.0.0', checkFilesExist: false }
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
      { expectedHostProfileId: 'antigravity-desktop', hostVersion: '5.0.0', checkFilesExist: false }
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
});

test('Version metadata parity (I-0043): package.json, package-lock.json, plugin.json, addon-manifest.v3.json, runtime, host-capability-adapter, CLI, build script, and dist/renderer.js match', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const pkgLock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  const pluginJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  const manifestV3 = loadSourceAddonManifest(SOURCE_MANIFEST_PATH);
  const { PLUGIN_VERSION, createHostCapabilityAdapter } = require('../../src/index');
  const { createTranslatorRuntime } = require('../../src/runtime/bootstrap');
  const { createAntigravityHostAdapter } = require('../../src/adapters/antigravity/host-adapter');
  const { createDefaultProviderBundle } = require('../../src/adapters/translators/default-providers');
  const bundleHeader = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'renderer.js'), 'utf8').split('\n')[0];

  const expected = pkg.version;
  assert.match(expected, /^\d+\.\d+\.\d+$/);
  assert.equal(pkgLock.version, expected, 'package-lock.json root version drift');
  assert.equal(pkgLock.packages[''].version, expected, 'package-lock.json packages[""] version drift');
  assert.equal(pluginJson.version, expected, 'plugin.json version drift');
  assert.ok(
    typeof pluginJson.description === 'string' &&
      pluginJson.description.includes(`Extenra v${manifestV3.compatibility.minHostVersion}+`),
    `plugin.json description minHostVersion drift: expected Extenra v${manifestV3.compatibility.minHostVersion}+`
  );
  assert.equal(manifestV3.version, expected, 'addon-manifest.v3.json version drift');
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

  // Runtime verification of scripts/build.js fallback PLUGIN_VERSION when package.json omits version
  const buildPath = require.resolve('../../scripts/build.js');
  const origBuildCache = require.cache[buildPath];
  const origReadFileSync = fs.readFileSync;
  const resolvedPkgJson = path.resolve(REPO_ROOT, 'package.json');
  try {
    fs.readFileSync = (filePath, ...rest) => {
      if (typeof filePath === 'string' && path.resolve(filePath) === resolvedPkgJson) {
        return '{}';
      }
      return origReadFileSync.call(fs, filePath, ...rest);
    };
    delete require.cache[buildPath];
    const fallbackBuild = require('../../scripts/build.js');
    fs.readFileSync = origReadFileSync;
    const fallbackBanner = fallbackBuild.generateBundleSource().split('\n')[0];
    assert.ok(
      fallbackBanner.includes(`v${expected} `),
      `scripts/build.js PLUGIN_VERSION fallback drift: expected v${expected} in "${fallbackBanner}"`
    );
  } finally {
    fs.readFileSync = origReadFileSync;
    if (origBuildCache) require.cache[buildPath] = origBuildCache;
    else delete require.cache[buildPath];
  }

  assert.ok(
    bundleHeader.includes(`v${expected} `),
    `dist/renderer.js banner drift: expected v${expected} in "${bundleHeader}"`
  );
});
