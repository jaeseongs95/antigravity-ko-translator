'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('CLI');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { resolveHostPaths, PLUGIN_ID } = require('../../host/paths');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../host/profiles/antigravity');
const {
  parseSemver,
  compareSemver,
  validateAddonManifestContract,
  loadSourceAddonManifest,
  readRegisteredManifest,
  isAddonHostLoaderPresent,
  readInstalledAddonHostVersion,
  registerAddonManifest,
  unregisterAddonManifest,
} = require('../../host/addon-registry');
const {
  DEFAULT_LLM_CONFIG,
  DEFAULT_CLOUD_API_CONFIG,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeFileAtomicSync,
  normalizeProviderId,
  sanitizeLlmConfig,
  sanitizeCloudApiConfig,
  isPluginEnabled,
  readTranslatorSettings,
  saveTranslatorSettings,
  removeTranslatorSettings,
} = require('../../host/config-store');
const { buildStatusReport, runCli } = require('../../host/cli');
const {
  resolveExtenraBinPath,
  buildUserscriptArgs,
  verifyUserscriptMetadata,
  buildUserscript,
} = require('../../scripts/build-userscript');
const { MANIFEST_REL_PATH, buildBundle, snapshotModularBundle } = require('../../scripts/build');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function withTempDir(prefix, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(prefix, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(tmpDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function withIsolatedHomeEnv(homeDir, fn) {
  const prevUserProfile = process.env.USERPROFILE;
  const prevHome = process.env.HOME;
  const prevLocalAppData = process.env.LOCALAPPDATA;
  const restore = () => {
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prevLocalAppData;
  };
  process.env.USERPROFILE = homeDir;
  process.env.HOME = homeDir;
  process.env.LOCALAPPDATA = path.join(homeDir, 'AppData', 'Local');
  try {
    const result = fn();
    if (result && typeof result.then === 'function') {
      return result.finally(restore);
    }
    restore();
    return result;
  } catch (err) {
    restore();
    throw err;
  }
}

async function withCapturedStdout(fn) {
  let captured = '';
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk) => {
    captured += String(chunk);
    return true;
  };
  try {
    const result = await fn();
    return { result, stdout: captured };
  } finally {
    process.stdout.write = origWrite;
  }
}

function makeValidManifest(overrides = {}) {
  return {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'ko-thought-translator',
    displayName: 'Test Translator',
    version: '6.0.0',
    trustLevel: 'trusted',
    compatibility: {
      hostProfile: 'antigravity-desktop',
      hostProfiles: ['antigravity-desktop'],
      minHostVersion: '6.0.0',
    },
    capabilities: ['renderer'],
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
    },
    isolation: {
      noTranslate: false,
      i18nSelfManaged: true,
      respectsNoTranslate: true,
    },
    uiSlots: [
      {
        slot: 'document-transform',
        slotId: 'ko-translator.native-app',
        scope: 'native-host-only',
        shadow: false,
      },
    ],
    ...overrides,
  };
}

function createTempHostLayout(tmpDir) {
  const homeDir = path.join(tmpDir, 'home');
  const agyDir = path.join(homeDir, '.gemini', 'antigravity');
  const configDir = path.join(homeDir, '.gemini', 'config');
  const pluginsRootDir = path.join(configDir, 'plugins');
  const pluginDir = path.join(pluginsRootDir, PLUGIN_ID);
  const addonsDir = path.join(agyDir, 'addons.d');
  const rendererFile = path.join(pluginDir, 'src', 'index.js');
  const sourceManifestPath = path.join(pluginDir, 'addon-manifest.v4.json');

  fs.mkdirSync(path.dirname(rendererFile), { recursive: true });
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.writeFileSync(rendererFile, 'module.exports = { setup() {} };\n', 'utf8');
  fs.writeFileSync(sourceManifestPath, JSON.stringify(makeValidManifest(), null, 2), 'utf8');

  return {
    HOME_DIR: homeDir,
    AGY_DIR: agyDir,
    CONFIG_DIR: configDir,
    PLUGINS_ROOT_DIR: pluginsRootDir,
    CONFIG_JSON_PATH: path.join(configDir, 'config.json'),
    ADDONS_DIR: addonsDir,
    MANIFEST_PATH: path.join(addonsDir, `${PLUGIN_ID}.json`),
    ADDONS_LOCK_PATH: path.join(agyDir, 'addon-host-addons.lock'),
    LOADER_SCRIPT_PATH: path.join(agyDir, 'addon-host-loader.js'),
    SETTINGS_PATH: path.join(agyDir, 'ko_translator_settings.json'),
    SETTINGS_LOCK_PATH: path.join(agyDir, 'ko_translator_settings.lock'),
    SOURCE_MANIFEST_PATH: sourceManifestPath,
    PLUGIN_DIR: pluginDir,
    RENDERER_FILE: rendererFile,
  };
}

// ============================================================================
// 1. host/paths.js
// ============================================================================

test('host/paths: resolveHostPaths handles env fallbacks and optional profile fields', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0003', () => {
  const fromHome = resolveHostPaths({ HOME: '/custom/home' }, null);
  assert.equal(fromHome.HOME_DIR, '/custom/home');
  assert.equal(fromHome.LOCAL_APPDATA, path.join('/custom/home', 'AppData', 'Local'));
  assert.equal(fromHome.PLUGIN_ID, ANTIGRAVITY_HOST_PROFILE.pluginId);

  const fromLocalAppData = resolveHostPaths(
    { USERPROFILE: 'C:\\Users\\tester', LOCALAPPDATA: 'C:\\CustomLocal' },
    ANTIGRAVITY_HOST_PROFILE
  );
  assert.equal(fromLocalAppData.HOME_DIR, 'C:\\Users\\tester');
  assert.equal(fromLocalAppData.LOCAL_APPDATA, 'C:\\CustomLocal');

  const fromEmptyEnv = resolveHostPaths({}, ANTIGRAVITY_HOST_PROFILE);
  assert.equal(fromEmptyEnv.HOME_DIR, os.homedir());

  const fromNullEnv = resolveHostPaths(null, {
    id: 'custom-host',
    pluginId: 'custom-plugin',
    configRootSegments: ['.custom'],
    appDirSegments: ['.custom', 'app'],
    configDirSegments: ['.custom', 'cfg'],
    settingsFileName: 'settings.json',
    settingsLockName: 'settings.lock',
  });
  assert.equal(fromNullEnv.HOME_DIR, os.homedir());
  assert.equal(fromNullEnv.ADDONS_DIR, path.join(os.homedir(), '.custom', 'app', 'addons.d'));
  assert.equal(fromNullEnv.ADDONS_LOCK_PATH, path.join(os.homedir(), '.custom', 'app', 'addon-host-addons.lock'));
  assert.equal(fromNullEnv.LOADER_SCRIPT_PATH, path.join(os.homedir(), '.custom', 'app', 'addon-host-loader.js'));
  assert.equal(fromNullEnv.MANIFEST_PATH, path.join(fromNullEnv.ADDONS_DIR, 'custom-plugin.json'));
}));

// ============================================================================
// 2. host/addon-registry.js
// ============================================================================

test('host/addon-registry: parseSemver and compareSemver validate prerelease and invalid cases', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0004', () => {
  assert.equal(parseSemver(null), null);
  assert.equal(parseSemver(123), null);
  assert.equal(parseSemver('invalid'), null);
  assert.equal(parseSemver('1.2.3-01'), null);
  assert.equal(parseSemver('1.2.3-alpha.01'), null);

  const parsed = parseSemver(' 1.2.3-alpha.1+build.42 ');
  assert.deepEqual(parsed, { major: 1, minor: 2, patch: 3, prerelease: ['alpha', '1'] });

  assert.equal(compareSemver('bad', '1.0.0'), null);
  assert.equal(compareSemver('1.0.0', 'bad'), null);
  assert.ok(compareSemver('2.0.0', '1.0.0') > 0);
  assert.ok(compareSemver('1.2.0', '1.1.0') > 0);
  assert.ok(compareSemver('1.1.2', '1.1.1') > 0);
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);

  // Release vs prerelease
  assert.equal(compareSemver('1.0.0', '1.0.0-alpha'), 1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);

  // Prerelease identifier comparisons
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha'), 1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.1'), 0);
  assert.ok(compareSemver('1.0.0-1', '1.0.0-2') < 0);
  assert.equal(compareSemver('1.0.0-1', '1.0.0-alpha'), -1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-1'), 1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-beta'), -1);
  assert.equal(compareSemver('1.0.0-beta', '1.0.0-alpha'), 1);
}));

test('host/addon-registry: validateAddonManifestContract rejects invalid schema, identity, compat, entry, isolation, slots, permissions', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0005', () => {
  assert.deepEqual(validateAddonManifestContract(null, null), { ok: false, reason: 'INVALID_MANIFEST_OBJECT' });
  assert.deepEqual(validateAddonManifestContract([], null), { ok: false, reason: 'INVALID_MANIFEST_OBJECT' });

  assert.equal(
    validateAddonManifestContract(makeValidManifest({ schemaVersion: 1 }), null).reason,
    'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ schemaVersion: 3 }), null).reason,
    'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ schemaVersion: 4, apiVersion: 2 }), null).reason,
    'ERR_INVALID_API_VERSION'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ pluginId: '__proto__' }), null).reason,
    'ERR_INVALID_PLUGIN_ID'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ displayName: '   ' }), null).reason,
    'ERR_MISSING_DISPLAY_NAME'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ version: '1.0' }), null).reason,
    'ERR_INVALID_VERSION'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ trustLevel: 'admin' }), null).reason,
    'ERR_INVALID_TRUST_LEVEL'
  );

  // Legacy single hostProfile fallback & compatibleHostProfiles
  const legacyProfileManifest = makeValidManifest({
    compatibility: { hostProfile: 'legacy-desktop', minHostVersion: '3.0.0' },
  });
  assert.equal(
    validateAddonManifestContract(legacyProfileManifest, null, {
      expectedHostProfileId: 'antigravity-desktop',
      checkFilesExist: false,
    }).reason,
    'ERR_INCOMPATIBLE_HOST_PROFILE'
  );
  assert.equal(
    validateAddonManifestContract(legacyProfileManifest, null, {
      expectedHostProfileId: 'antigravity-desktop',
      compatibleHostProfiles: ['legacy-desktop'],
      hostVersion: '3.3.0',
      checkFilesExist: false,
    }).ok,
    true
  );

  // Invalid minHostVersion
  assert.equal(
    validateAddonManifestContract(
      makeValidManifest({ compatibility: { minHostVersion: 'bad-ver' } }),
      null,
      { checkFilesExist: false }
    ).reason,
    'ERR_INVALID_MIN_HOST_VERSION'
  );

  // Capabilities & entry errors
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ capabilities: [] }), null).reason,
    'ERR_MISSING_CAPABILITIES'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ capabilities: 'renderer' }), null).reason,
    'ERR_MISSING_CAPABILITIES'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ entry: null }), null).reason,
    'ERR_MISSING_ENTRY'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ entry: {} }), null).reason,
    'ERR_MISSING_RENDERER_ENTRY'
  );
  assert.equal(
    validateAddonManifestContract(
      makeValidManifest({
        capabilities: ['commands'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      }),
      null
    ).reason,
    'ERR_UNDECLARED_RENDERER_CAPABILITY'
  );

  // Non-renderer capability with empty entry succeeds without resolving rendererBundle
  const nonRenderer = validateAddonManifestContract(
    makeValidManifest({ capabilities: ['commands'], entry: {}, uiSlots: null }),
    null,
    { checkFilesExist: false }
  );
  assert.equal(nonRenderer.ok, true);
  assert.equal(nonRenderer.resolvedEntries.rendererBundleRoot, null);
  assert.equal(nonRenderer.resolvedEntries.rendererBundleEntry, null);

  // settingsBridge maxBytes validation
  assert.equal(
    validateAddonManifestContract(
      makeValidManifest({ settingsBridge: { fileName: 'my_settings.json', maxBytes: 512 } }),
      null
    ).reason,
    'ERR_INVALID_SETTINGS_BRIDGE_MAX_BYTES'
  );
  assert.equal(
    validateAddonManifestContract(
      makeValidManifest({ settingsBridge: { fileName: 'my_settings.json', maxBytes: 300000 } }),
      null
    ).reason,
    'ERR_INVALID_SETTINGS_BRIDGE_MAX_BYTES'
  );

  // isolation validation
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ isolation: null }), null).reason,
    'ERR_MISSING_ISOLATION'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ isolation: { noTranslate: 'no', i18nSelfManaged: true } }), null)
      .reason,
    'ERR_INVALID_ISOLATION'
  );

  // uiSlots validation
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ uiSlots: [{ slot: 'modal' }] }), null).reason,
    'ERR_INVALID_UI_SLOT'
  );
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ trustLevel: 'restricted' }), null).reason,
    'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN'
  );

  // v3 permissions validation
  assert.equal(
    validateAddonManifestContract(makeValidManifest({ uiSlots: [], permissions: [] }), null).reason,
    'ERR_INVALID_PERMISSIONS'
  );
  assert.equal(
    validateAddonManifestContract(
      makeValidManifest({
        uiSlots: [],
        isolation: { noTranslate: false, i18nSelfManaged: true, respectsNoTranslate: false },
        permissions: { dom: { documentTransform: true } },
      }),
      null
    ).reason,
    'ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE'
  );
  assert.equal(
    validateAddonManifestContract(
      makeValidManifest({
        uiSlots: [],
        trustLevel: 'restricted',
        permissions: { dom: { documentTransform: true } },
      }),
      null
    ).reason,
    'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN'
  );
  assert.equal(
    validateAddonManifestContract(
      makeValidManifest({
        uiSlots: [],
        trustLevel: 'restricted',
        permissions: { secrets: { maxKeys: 1 } },
      }),
      null
    ).reason,
    'ERR_RESTRICTED_SECRETS_FORBIDDEN'
  );
}));

test('host/addon-registry: resolveConfinedBundle rejects empty, absolute, dot, symlink escape, and realpath error', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0006', () => {
  withTempDir('ko-cov-confined-', (tmpDir) => {
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const pluginDir = path.join(pluginsRoot, 'ko-thought-translator');
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(path.join(outsideDir, 'evil.js'), '// evil\n', 'utf8');

    // Whitespace-only entryFile -> ERR_EMPTY_ENTRY_SCRIPT
    assert.equal(
      validateAddonManifestContract(
        makeValidManifest({ entry: { rendererBundle: { rootDir: 'src', entryFile: '   ', format: 'cjs' } } }),
        pluginsRoot,
        { checkFilesExist: false }
      ).reason,
      'ERR_EMPTY_ENTRY_SCRIPT'
    );

    // Absolute / drive / null byte -> ERR_ENTRY_ESCAPES_PLUGIN_DIR
    assert.equal(
      validateAddonManifestContract(
        makeValidManifest({ entry: { rendererBundle: { rootDir: 'src', entryFile: 'C:\\evil.js', format: 'cjs' } } }),
        pluginsRoot,
        { checkFilesExist: false }
      ).reason,
      'ERR_ENTRY_ESCAPES_PLUGIN_DIR'
    );
    assert.equal(
      validateAddonManifestContract(
        makeValidManifest({ entry: { rendererBundle: { rootDir: 'src', entryFile: 'a\0b.js', format: 'cjs' } } }),
        pluginsRoot,
        { checkFilesExist: false }
      ).reason,
      'ERR_ENTRY_ESCAPES_PLUGIN_DIR'
    );

    // Dot rootDir resolves to pluginDir itself (not strictly inside)
    assert.equal(
      validateAddonManifestContract(
        makeValidManifest({ entry: { rendererBundle: { rootDir: '.', entryFile: 'index.js', format: 'cjs' } } }),
        pluginsRoot,
        { checkFilesExist: false }
      ).reason,
      'ERR_ENTRY_ESCAPES_PLUGIN_DIR'
    );

    // Junction inside pluginDir pointing to outsideDir -> ERR_RELEASE_SYMLINK_FORBIDDEN or ERR_ENTRY_ESCAPES_PLUGIN_DIR
    const innerLink = path.join(pluginDir, 'escaped-link');
    fs.symlinkSync(outsideDir, innerLink, 'junction');
    const escapedRes = validateAddonManifestContract(
      makeValidManifest({ entry: { rendererBundle: { rootDir: 'escaped-link', entryFile: 'evil.js', format: 'cjs' } } }),
      pluginsRoot,
      { checkFilesExist: true }
    );
    assert.equal(escapedRes.ok, false);
    assert.ok(
      escapedRes.reason === 'ERR_RELEASE_SYMLINK_FORBIDDEN' || escapedRes.reason === 'ERR_ENTRY_ESCAPES_PLUGIN_DIR'
    );

    // Junction for pluginDir itself pointing outside pluginsRoot -> ERR_PLUGIN_DIR_SYMLINK_ESCAPE
    const escapedPluginId = 'escaped-plugin';
    const escapedPluginLink = path.join(pluginsRoot, escapedPluginId);
    fs.symlinkSync(outsideDir, escapedPluginLink, 'junction');
    assert.equal(
      validateAddonManifestContract(
        makeValidManifest({
          pluginId: escapedPluginId,
          entry: { rendererBundle: { rootDir: 'src', entryFile: 'evil.js', format: 'cjs' } },
        }),
        pluginsRoot,
        { checkFilesExist: true }
      ).reason,
      'ERR_PLUGIN_DIR_SYMLINK_ESCAPE'
    );

    // fs.realpathSync throws -> ERR_BUNDLE_REALPATH_FAILED
    const origRealpath = fs.realpathSync;
    fs.realpathSync = () => {
      throw new Error('EACCES_SIMULATED');
    };
    try {
      const rpRes = validateAddonManifestContract(makeValidManifest(), pluginsRoot, { checkFilesExist: true });
      assert.equal(rpRes.ok, false);
    } finally {
      fs.realpathSync = origRealpath;
    }
  });
}));

test('host/addon-registry: manifest IO, loader version detection, register & unregister edge cases', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0007', () => {
  withTempDir('ko-cov-reg-', (tmpDir) => {
    const layout = createTempHostLayout(tmpDir);

    // readRegisteredManifest & loadSourceAddonManifest malformed / array / missing
    const badJsonPath = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(badJsonPath, '{ not valid json', 'utf8');
    assert.throws(() => readRegisteredManifest(badJsonPath), /ERR_MANIFEST_CORRUPT/);

    const arrayJsonPath = path.join(tmpDir, 'arr.json');
    fs.writeFileSync(arrayJsonPath, '[1, 2, 3]', 'utf8');
    assert.throws(() => readRegisteredManifest(arrayJsonPath), /ERR_MANIFEST_CORRUPT/);

    assert.throws(() => loadSourceAddonManifest(path.join(tmpDir, 'missing.json')), /SOURCE_MANIFEST_UNREADABLE:/);

    // readInstalledAddonHostVersion edge cases
    assert.equal(isAddonHostLoaderPresent(null), false);
    assert.equal(readInstalledAddonHostVersion(path.join(tmpDir, 'nope.js')), null);

    // Reading a directory causes readFileSync to throw EISDIR -> null
    assert.equal(readInstalledAddonHostVersion(tmpDir), null);

    // Malformed HOST_CFG falls through to regex fallback
    const fallbackLoader = path.join(tmpDir, 'loader-fallback.js');
    fs.writeFileSync(
      fallbackLoader,
      'const HOST_CFG = { invalid json };\nconst meta = { "hostVersion": "3.4.1" };\n',
      'utf8'
    );
    assert.equal(readInstalledAddonHostVersion(fallbackLoader), '3.4.1');

    // Loader without valid hostVersion -> null
    const noVerLoader = path.join(tmpDir, 'loader-nover.js');
    fs.writeFileSync(noVerLoader, 'const HOST_CFG = { "hostVersion": "invalid" };\n', 'utf8');
    assert.equal(readInstalledAddonHostVersion(noVerLoader), null);

    // registerAddonManifest with non-direct child MANIFEST_PATH -> ERR_INVALID_MANIFEST_PATH
    const nestedManifest = path.join(layout.ADDONS_DIR, 'nested', `${PLUGIN_ID}.json`);
    const badPathReg = registerAddonManifest({ ...layout, MANIFEST_PATH: nestedManifest }, null);
    assert.equal(badPathReg.ok, false);
    assert.equal(badPathReg.reason, 'ERR_INVALID_MANIFEST_PATH');

    // unregisterAddonManifest with non-direct child MANIFEST_PATH -> throws
    assert.throws(
      () => unregisterAddonManifest({ ...layout, MANIFEST_PATH: nestedManifest }, null),
      /ERR_INVALID_MANIFEST_PATH/
    );

    // unregisterAddonManifest when manifest does not exist -> returns false
    assert.equal(unregisterAddonManifest(layout, null), false);

    // Lock busy on registerAddonManifest and unregisterAddonManifest
    const heldToken = acquireExclusiveLock(layout.ADDONS_LOCK_PATH, 30000);
    assert.ok(heldToken);
    try {
      const busyReg = registerAddonManifest(layout);
      assert.equal(busyReg.ok, false);
      assert.equal(busyReg.reason, 'ERR_ADDONS_LOCK_BUSY');

      assert.throws(() => unregisterAddonManifest(layout), /ERR_ADDONS_LOCK_BUSY/);
    } finally {
      releaseExclusiveLock(layout.ADDONS_LOCK_PATH, heldToken);
    }
  });
}));

// ============================================================================
// 3. host/config-store.js
// ============================================================================

test('host/config-store: lock edge cases, Atomics.wait fallback, and writeFileAtomicSync retry/cleanup', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0008', () => {
  withTempDir('ko-cov-store-lock-', (tmpDir) => {
    const lockPath = path.join(tmpDir, 'test.lock');

    // Falsy lockPath
    assert.equal(acquireExclusiveLock(''), null);
    assert.equal(acquireExclusiveLock(null), null);

    // Default staleMs fallback (0 -> 15000) and non-integer maxRetries
    const token = acquireExclusiveLock(lockPath, 0, { maxRetries: 'bad', retryDelayMs: 0 });
    assert.ok(token);

    // releaseExclusiveLock edge cases: falsy token, unknown token, mismatched lockPath
    releaseExclusiveLock(lockPath, null);
    releaseExclusiveLock(lockPath, 'non-existent-token');
    releaseExclusiveLock(path.join(tmpDir, 'other.lock'), token);

    // Trigger syncSleepMs(0) and Atomics.wait catch fallback (busy-wait 5ms)
    assert.equal(acquireExclusiveLock(lockPath, 15000, { maxRetries: 1, retryDelayMs: 0 }), null);

    const origAtomicsWait = Atomics.wait;
    Atomics.wait = () => {
      throw new Error('ATOMICS_WAIT_UNAVAILABLE');
    };
    try {
      assert.equal(acquireExclusiveLock(lockPath, 15000, { maxRetries: 1, retryDelayMs: 5 }), null);
    } finally {
      Atomics.wait = origAtomicsWait;
    }

    // Remove lock dir before release to trigger entry.release() catch path
    fs.rmSync(lockPath, { recursive: true, force: true });
    releaseExclusiveLock(lockPath, token);

    // writeFileAtomicSync transient rename error -> retry -> success
    const targetFile = path.join(tmpDir, 'atomic.json');
    const origRename = fs.renameSync;
    let renameCalls = 0;
    fs.renameSync = (src, dest) => {
      renameCalls += 1;
      if (renameCalls === 1) {
        const err = new Error('EBUSY_SIMULATED');
        err.code = 'EBUSY';
        throw err;
      }
      return origRename(src, dest);
    };
    try {
      writeFileAtomicSync(targetFile, '{"ok":true}\n');
    } finally {
      fs.renameSync = origRename;
    }
    assert.equal(renameCalls, 2);
    assert.equal(fs.readFileSync(targetFile, 'utf8'), '{"ok":true}\n');

    // writeFileAtomicSync non-transient error -> cleans up tmp file and rethrows
    const failTarget = path.join(tmpDir, 'atomic-fail.json');
    fs.renameSync = () => {
      const err = new Error('EINVAL_SIMULATED');
      err.code = 'EINVAL';
      throw err;
    };
    try {
      assert.throws(() => writeFileAtomicSync(failTarget, '{}'), /EINVAL_SIMULATED/);
    } finally {
      fs.renameSync = origRename;
    }
    const leftovers = fs.readdirSync(tmpDir).filter((f) => f.startsWith('atomic-fail.json.tmp.'));
    assert.equal(leftovers.length, 0);

    // writeFileAtomicSync finally unlink error is swallowed while original error propagates
    const origUnlink = fs.unlinkSync;
    fs.renameSync = () => {
      const err = new Error('EIO_SIMULATED');
      err.code = 'EIO';
      throw err;
    };
    fs.unlinkSync = () => {
      throw new Error('UNLINK_FAILED');
    };
    try {
      assert.throws(() => writeFileAtomicSync(failTarget, '{}'), /EIO_SIMULATED/);
    } finally {
      fs.renameSync = origRename;
      fs.unlinkSync = origUnlink;
    }
  });
}));

test('host/config-store: normalizeProviderId, sanitizeLlmConfig, and sanitizeCloudApiConfig contracts', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0009', () => {
  assert.equal(normalizeProviderId(undefined), 'google-translate');
  assert.equal(normalizeProviderId(null), 'google-translate');
  assert.equal(normalizeProviderId(''), 'google-translate');
  assert.equal(normalizeProviderId('   '), 'google-translate');
  assert.throws(() => normalizeProviderId(123), /Invalid provider id type: number/);
  assert.throws(() => normalizeProviderId('__proto__'), /Forbidden provider id: __proto__/);
  assert.throws(() => normalizeProviderId('bad provider!'), /Invalid provider id:/);

  // sanitizeLlmConfig branches
  assert.deepEqual(sanitizeLlmConfig(null, null), DEFAULT_LLM_CONFIG);
  assert.deepEqual(sanitizeLlmConfig('not-an-object', DEFAULT_LLM_CONFIG, { strict: false }), DEFAULT_LLM_CONFIG);
  assert.throws(() => sanitizeLlmConfig([], DEFAULT_LLM_CONFIG, { strict: true }), /INVALID_LLM_CONFIG/);

  assert.throws(
    () => sanitizeLlmConfig({ baseUrl: 'http://127.0.0.1:11434?api_key=leak' }, DEFAULT_LLM_CONFIG, { strict: true }),
    /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/
  );
  assert.throws(
    () => sanitizeLlmConfig({ allowRemoteHttps: 'yes' }, DEFAULT_LLM_CONFIG, { strict: true }),
    /INVALID_ALLOW_REMOTE_HTTPS/
  );
  assert.equal(
    sanitizeLlmConfig({ allowRemoteHttps: 'yes' }, DEFAULT_LLM_CONFIG, { strict: false }).allowRemoteHttps,
    false
  );

  assert.throws(
    () => sanitizeLlmConfig({ model: 123 }, DEFAULT_LLM_CONFIG, { strict: true }),
    /INVALID_LLM_MODEL/
  );
  assert.equal(
    sanitizeLlmConfig({ model: 123 }, DEFAULT_LLM_CONFIG, { strict: false }).model,
    DEFAULT_LLM_CONFIG.model
  );

  assert.throws(
    () => sanitizeLlmConfig({ apiFormat: 42 }, DEFAULT_LLM_CONFIG, { strict: true }),
    /INVALID_API_FORMAT/
  );
  assert.throws(
    () => sanitizeLlmConfig({ apiFormat: 'unknown-fmt' }, DEFAULT_LLM_CONFIG, { strict: true }),
    /INVALID_API_FORMAT:unknown-fmt/
  );
  assert.throws(
    () => sanitizeLlmConfig({ timeoutMs: 500 }, DEFAULT_LLM_CONFIG, { strict: true }),
    /INVALID_TIMEOUT_MS:500/
  );
  assert.equal(
    sanitizeLlmConfig({ apiFormat: 42 }, { ...DEFAULT_LLM_CONFIG, apiFormat: 'openai-compat' }, { strict: false })
      .apiFormat,
    'openai'
  );
  assert.equal(
    sanitizeLlmConfig({ apiFormat: 'openai-compat' }, DEFAULT_LLM_CONFIG, { strict: true }).apiFormat,
    'openai'
  );

  // sanitizeCloudApiConfig branches
  assert.deepEqual(sanitizeCloudApiConfig(null, null), DEFAULT_CLOUD_API_CONFIG);
  assert.deepEqual(
    sanitizeCloudApiConfig('bad', DEFAULT_CLOUD_API_CONFIG, { strict: false }),
    DEFAULT_CLOUD_API_CONFIG
  );
  assert.throws(
    () => sanitizeCloudApiConfig([], DEFAULT_CLOUD_API_CONFIG, { strict: true }),
    /INVALID_CLOUD_API_CONFIG/
  );
  assert.deepEqual(
    sanitizeCloudApiConfig({ baseUrl: 'http://evil.example.com' }, DEFAULT_CLOUD_API_CONFIG, { strict: false }),
    DEFAULT_CLOUD_API_CONFIG
  );
  assert.throws(
    () => sanitizeCloudApiConfig({ baseUrl: 'http://evil.example.com' }, DEFAULT_CLOUD_API_CONFIG, { strict: true }),
    /HTTPS/i
  );
}));

test('host/config-store: isPluginEnabled, readTranslatorSettings, saveTranslatorSettings, removeTranslatorSettings', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0010', () => {
  withTempDir('ko-cov-store-io-', (tmpDir) => {
    const layout = createTempHostLayout(tmpDir);

    // isPluginEnabled: enabled true, non-object JSON array, empty pluginId fallback, default env path
    fs.writeFileSync(
      layout.CONFIG_JSON_PATH,
      JSON.stringify({ plugins: { [PLUGIN_ID]: { enabled: true } } }),
      'utf8'
    );
    assert.equal(isPluginEnabled(layout.CONFIG_JSON_PATH, ''), true);

    fs.writeFileSync(layout.CONFIG_JSON_PATH, '[]', 'utf8');
    assert.equal(isPluginEnabled(layout.CONFIG_JSON_PATH, PLUGIN_ID), false);

    withIsolatedHomeEnv(layout.HOME_DIR, () => {
      assert.equal(isPluginEnabled(null), false);
      assert.equal(readTranslatorSettings(null).enabled, true);
      assert.equal(saveTranslatorSettings({ enabled: true }, null).enabled, true);
      assert.equal(removeTranslatorSettings(null), true);
      assert.equal(removeTranslatorSettings(null), false);
    });

    // readTranslatorSettings: non-object JSON, unsupported schemaVersion, invalid boolean in strict mode, missing customProviders
    fs.writeFileSync(layout.SETTINGS_PATH, '[]', 'utf8');
    assert.throws(() => readTranslatorSettings(layout, { strict: true }), /SETTINGS_FILE_CORRUPTED/);

    fs.writeFileSync(layout.SETTINGS_PATH, JSON.stringify({ schemaVersion: 2 }), 'utf8');
    assert.throws(
      () => readTranslatorSettings(layout, { strict: true }),
      /UNSUPPORTED_SETTINGS_SCHEMA_VERSION:2/
    );

    fs.writeFileSync(layout.SETTINGS_PATH, JSON.stringify({ schemaVersion: 1, enabled: 'yes' }), 'utf8');
    assert.throws(() => readTranslatorSettings(layout, { strict: true }), /INVALID_BOOLEAN_SETTING:enabled/);

    fs.writeFileSync(
      layout.SETTINGS_PATH,
      JSON.stringify({ schemaVersion: 1, enabled: true, llmConfig: { baseUrl: 'http://127.0.0.1:11434' } }),
      'utf8'
    );
    const parsedNoCustom = readTranslatorSettings(layout, { strict: true });
    assert.deepEqual(parsedNoCustom.customProviders, []);

    // saveTranslatorSettings invalid patch, invalid boolean, & too many customProviders
    assert.throws(() => saveTranslatorSettings(null, layout), /INVALID_SETTINGS_PATCH/);
    assert.throws(() => saveTranslatorSettings([], layout), /INVALID_SETTINGS_PATCH/);
    assert.throws(
      () => saveTranslatorSettings({ showThinking: 'yes' }, layout),
      /INVALID_BOOLEAN_SETTING:showThinking/
    );
    assert.throws(
      () => saveTranslatorSettings({ customProviders: Array.from({ length: 17 }, () => ({})) }, layout),
      /TOO_MANY_CUSTOM_PROVIDERS/
    );

    // removeTranslatorSettings when file does not exist -> false
    fs.unlinkSync(layout.SETTINGS_PATH);
    assert.equal(removeTranslatorSettings(layout), false);

    // removeTranslatorSettings when lock is busy -> SETTINGS_LOCK_BUSY
    const heldToken = acquireExclusiveLock(layout.SETTINGS_LOCK_PATH, 30000);
    assert.ok(heldToken);
    try {
      assert.throws(() => removeTranslatorSettings(layout), /SETTINGS_LOCK_BUSY/);
    } finally {
      releaseExclusiveLock(layout.SETTINGS_LOCK_PATH, heldToken);
    }
  });
}));

// ============================================================================
// 4. host/cli.js
// ============================================================================

test('host/cli: buildStatusReport and runCli validate status, corrupted settings, v4 schema, compatible host, and invalid args', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0011', async () => {
  await withTempDirAsync('ko-cov-cli-', async (tmpDir) => {
    const layout = createTempHostLayout(tmpDir);

    // Corrupted settings + manifest registered -> buildStatusReport catches settings error and always reports AddonManifest.v4
    fs.writeFileSync(layout.SETTINGS_PATH, '{ corrupted', 'utf8');
    fs.writeFileSync(
      layout.MANIFEST_PATH,
      JSON.stringify(makeValidManifest(), null, 2),
      'utf8'
    );
    const corruptedReport = buildStatusReport(layout, null);
    assert.equal(corruptedReport.manifestSchema, 'AddonManifest.v4');
    assert.equal(corruptedReport.settingsCorrupted, true);
    assert.match(corruptedReport.settingsError, /SETTINGS_FILE_CORRUPTED/);

    // buildStatusReport with pathOverrides = null using isolated HOME
    withIsolatedHomeEnv(layout.HOME_DIR, () => {
      const envReport = buildStatusReport(null, null);
      assert.equal(envReport.manifestSchema, 'AddonManifest.v4');
    });

    // Clean corrupted settings & manifest before CLI tests
    fs.unlinkSync(layout.SETTINGS_PATH);
    fs.unlinkSync(layout.MANIFEST_PATH);

    // runCli with [] (default --status) and ['--status']
    const emptyArgRes = await withCapturedStdout(() => runCli([], layout, null));
    assert.equal(emptyArgRes.result.manifestRegistered, false);
    assert.equal(JSON.parse(emptyArgRes.stdout).manifestRegistered, false);

    const statusArgRes = await withCapturedStdout(() => runCli(['--status'], layout));
    assert.equal(statusArgRes.result.manifestRegistered, false);

    // runCli --install with compatible host loader installed AND manifest without minHostVersion (fallback to MIN_REQUIRED_HOST_VERSION)
    fs.writeFileSync(
      layout.LOADER_SCRIPT_PATH,
      'const HOST_CFG = { "hostVersion": "6.1.0" };\n',
      'utf8'
    );
    const noMinVerManifest = makeValidManifest({
      compatibility: { hostProfiles: ['antigravity-desktop'] },
    });
    fs.writeFileSync(layout.SOURCE_MANIFEST_PATH, JSON.stringify(noMinVerManifest, null, 2), 'utf8');

    const installRes = await withCapturedStdout(() => runCli(['--install'], layout));
    assert.equal(installRes.result.status, 'INSTALLED');
    assert.equal(installRes.result.addonHostCompatible, true);
    assert.equal(installRes.result.hostInstallHint, undefined);

    // runCli with unsupported argument -> rejects
    await assert.rejects(() => runCli(['--unknown-flag'], layout), /Unsupported CLI arguments: --unknown-flag/);

    // runCli with pathOverrides = null and isolated HOME for --status (async callback stays isolated across await)
    const origHomeBefore = process.env.HOME;
    await withIsolatedHomeEnv(layout.HOME_DIR, async () => {
      assert.equal(process.env.HOME, layout.HOME_DIR);
      const envCli = await withCapturedStdout(() => runCli(['--status'], null, null));
      assert.equal(process.env.HOME, layout.HOME_DIR, 'async callback must keep isolated HOME until Promise settles');
      assert.equal(envCli.result.manifestRegistered, true);
    });
    assert.equal(process.env.HOME, origHomeBefore, 'isolated HOME must be restored after async callback settles');
  });
}));

// ============================================================================
// 5. scripts/build-userscript.js
// ============================================================================

test('scripts/build-userscript: resolveExtenraBinPath, buildUserscriptArgs, and verifyUserscriptMetadata contracts', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0012', () => {
  // Custom bin path
  const customPath = resolveExtenraBinPath('./custom/addon-host.js');
  assert.equal(customPath, path.resolve('./custom/addon-host.js'));

  // Fallback when neither candidate exists
  const origExists = fs.existsSync;
  fs.existsSync = () => false;
  try {
    const fallback = resolveExtenraBinPath(null);
    assert.ok(fallback.endsWith(path.join('extenra', 'bin', 'addon-host.js')));
  } finally {
    fs.existsSync = origExists;
  }

  // buildUserscriptArgs errors and trailing slash stripping
  assert.throws(() => buildUserscriptArgs({}), /ERR_MISSING_OUT_DIR/);
  assert.throws(() => buildUserscriptArgs({ outDir: 123 }), /ERR_MISSING_OUT_DIR/);
  assert.throws(
    () => buildUserscriptArgs({ outDir: 'out', manifestObj: { pluginId: 'p', permissions: { net: { httpsHosts: [] } } } }),
    /ERR_EMPTY_MANIFEST_HTTPS_HOSTS/
  );
  assert.throws(
    () => buildUserscriptArgs({ outDir: 'out', manifestObj: { pluginId: 'p' } }),
    /ERR_EMPTY_MANIFEST_HTTPS_HOSTS/
  );

  const builtArgs = buildUserscriptArgs({
    outDir: 'out',
    updateBaseUrl: 'https://example.com/releases///',
    manifestObj: {
      pluginId: 'ko-thought-translator',
      version: '3.2.6',
      permissions: { net: { httpsHosts: ['translate.googleapis.com'] } },
    },
  });
  const updateIdx = builtArgs.args.indexOf('--update-base-url');
  assert.equal(builtArgs.args[updateIdx + 1], 'https://example.com/releases');

  const noUpdateArgs = buildUserscriptArgs({
    outDir: 'out',
    updateBaseUrl: '',
    manifestObj: {
      pluginId: 'ko-thought-translator',
      version: '3.2.6',
      permissions: { net: { httpsHosts: ['translate.googleapis.com'] } },
    },
  });
  assert.equal(noUpdateArgs.args.includes('--update-base-url'), false);

  // verifyUserscriptMetadata all validation error branches
  const manifest = {
    pluginId: 'ko-thought-translator',
    version: '3.2.6',
    permissions: { net: { httpsHosts: ['translate.googleapis.com'] } },
  };
  const validSha = 'a'.repeat(64);
  const validHostLibUrl = 'https://example.com/extenra/antigravity-remote-host.lib.js';
  const validHeader = [
    '// ==UserScript==',
    '// @name         Test',
    '// @version      3.2.6',
    `// @require      ${validHostLibUrl}#sha256=${validSha}`,
    '// @grant        GM_xmlhttpRequest',
    '// @connect      translate.googleapis.com',
    '// @updateURL    https://example.com/dl/ko-thought-translator.meta.js',
    '// @downloadURL  https://example.com/dl/ko-thought-translator.user.js',
    '// ==/UserScript==',
  ].join('\n');

  const okVerify = verifyUserscriptMetadata({
    metaContent: validHeader,
    userContent: validHeader,
    manifest,
    updateBaseUrl: 'https://example.com/dl/',
    hostLibUrl: validHostLibUrl,
    hostLibSha256: validSha,
  });
  assert.equal(okVerify.ok, true);

  // Manifest without httpsHosts and empty updateBaseUrl
  const noHostsVerify = verifyUserscriptMetadata({
    metaContent: `// ==UserScript==\n// @version 3.2.6\n// @require ${validHostLibUrl}#sha256=${validSha}\n// @grant GM_xmlhttpRequest\n// ==/UserScript==`,
    userContent: `// ==UserScript==\n// @version 3.2.6\n// @require ${validHostLibUrl}#sha256=${validSha}\n// @grant GM_xmlhttpRequest\n// ==/UserScript==`,
    manifest: { pluginId: 'p', version: '3.2.6' },
    updateBaseUrl: '',
    hostLibUrl: validHostLibUrl,
    hostLibSha256: validSha,
  });
  assert.equal(noHostsVerify.connectCount, 0);

  assert.throws(
    () =>
      verifyUserscriptMetadata({
        metaContent: validHeader.replace(`#sha256=${validSha}`, ''),
        userContent: validHeader,
        manifest,
        updateBaseUrl: 'https://example.com/dl',
        hostLibUrl: validHostLibUrl,
        hostLibSha256: validSha,
      }),
    /ERR_MISSING_HOST_LIB_SRI:meta\.js/
  );

  assert.throws(
    () => verifyUserscriptMetadata({ metaContent: 'not-a-userscript', userContent: validHeader, manifest }),
    /ERR_INVALID_USERSCRIPT_HEADER:meta\.js/
  );
  assert.throws(
    () =>
      verifyUserscriptMetadata({
        metaContent: validHeader.replace('3.2.6', '9.9.9'),
        userContent: validHeader,
        manifest,
        updateBaseUrl: 'https://example.com/dl',
      }),
    /ERR_USERSCRIPT_VERSION_MISMATCH:meta\.js/
  );
  assert.throws(
    () =>
      verifyUserscriptMetadata({
        metaContent: validHeader.replace('GM_xmlhttpRequest', 'none'),
        userContent: validHeader,
        manifest,
        updateBaseUrl: 'https://example.com/dl',
      }),
    /ERR_MISSING_GRANT_GM_XHR:meta\.js/
  );
  assert.throws(
    () =>
      verifyUserscriptMetadata({
        metaContent: validHeader.replace('translate.googleapis.com', 'other.example.com'),
        userContent: validHeader,
        manifest,
        updateBaseUrl: 'https://example.com/dl',
      }),
    /ERR_MISSING_CONNECT_HOST:meta\.js:translate\.googleapis\.com/
  );
  assert.throws(
    () =>
      verifyUserscriptMetadata({
        metaContent: validHeader.replace('@updateURL', '@otherURL'),
        userContent: validHeader,
        manifest,
        updateBaseUrl: 'https://example.com/dl',
      }),
    /ERR_MISSING_UPDATE_URL:meta\.js/
  );
  assert.throws(
    () =>
      verifyUserscriptMetadata({
        metaContent: validHeader.replace('@downloadURL', '@otherURL'),
        userContent: validHeader,
        manifest,
        updateBaseUrl: 'https://example.com/dl',
      }),
    /ERR_MISSING_DOWNLOAD_URL:meta\.js/
  );
}));

test('scripts/build-userscript: buildUserscript errors and CLI entrypoint success/failure in temp dir', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0013', () => {
  withTempDir('ko-cov-userscript-', (tmpDir) => {
    const outDir = path.join(tmpDir, 'out');
    const manifestPath = path.join(tmpDir, 'manifest.json');
    const baseUrl = 'https://example.com/releases';
    const manifest = {
      pluginId: 'ko-thought-translator',
      version: '3.2.6',
      permissions: { net: { httpsHosts: ['translate.googleapis.com'] } },
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    // Missing bin -> ERR_EXTENRA_BIN_NOT_FOUND
    const missingBin = path.join(tmpDir, 'nonexistent-bin.js');
    assert.throws(
      () => buildUserscript({ manifestPath, outDir, updateBaseUrl: baseUrl, extenraBinPath: missingBin }),
      /ERR_EXTENRA_BIN_NOT_FOUND:/
    );

    // Fake failing bin -> ERR_USERSCRIPT_BUILD_FAILED
    const failBin = path.join(tmpDir, 'fail-bin.js');
    fs.writeFileSync(failBin, 'console.log(JSON.stringify({ ok: false, astViolations: 1 }));\n', 'utf8');
    assert.throws(
      () => buildUserscript({ manifestPath, outDir, updateBaseUrl: baseUrl, extenraBinPath: failBin }),
      /ERR_USERSCRIPT_BUILD_FAILED:/
    );

    // Fake succeeding bin that writes valid meta.js & user.js in outDir
    const okBin = path.join(tmpDir, 'ok-bin.js');
    fs.writeFileSync(
      okBin,
      [
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        'const args = process.argv.slice(2);',
        "const outDir = args[args.indexOf('--out-dir') + 1];",
        "const baseUrl = args[args.indexOf('--update-base-url') + 1];",
        "const hostLibUrl = args[args.indexOf('--host-lib-url') + 1];",
        "const hostLibSha = args[args.indexOf('--host-lib-sha256') + 1];",
        "const metaPath = path.join(outDir, 'ko-thought-translator.meta.js');",
        "const userscriptPath = path.join(outDir, 'ko-thought-translator.user.js');",
        'const header = [',
        "  '// ==UserScript==',",
        "  '// @version      3.2.6',",
        "  `// @require      ${hostLibUrl}#sha256=${hostLibSha}`,",
        "  '// @grant        GM_xmlhttpRequest',",
        "  '// @connect      translate.googleapis.com',",
        "  `// @updateURL    ${baseUrl}/ko-thought-translator.meta.js`,",
        "  `// @downloadURL  ${baseUrl}/ko-thought-translator.user.js`,",
        "  '// ==/UserScript==',",
        "].join('\\n');",
        "fs.writeFileSync(metaPath, header, 'utf8');",
        "fs.writeFileSync(userscriptPath, header + '\\nconsole.log(1);\\n', 'utf8');",
        'console.log(JSON.stringify({ ok: true, astViolations: 0, metaPath, userscriptPath }));',
      ].join('\n'),
      'utf8'
    );

    const scriptPath = path.join(REPO_ROOT, 'scripts', 'build-userscript.js');

    // CLI entrypoint success
    const cliOk = spawnSync(
      process.execPath,
      [
        scriptPath,
        '--out-dir',
        outDir,
        '--manifest',
        manifestPath,
        '--update-base-url',
        baseUrl,
        '--extenra-bin',
        okBin,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(cliOk.status, 0, cliOk.stderr);
    const parsedOk = JSON.parse(cliOk.stdout);
    assert.equal(parsedOk.ok, true);
    assert.equal(parsedOk.verification.connectCount, 1);

    // CLI entrypoint failure
    const cliFail = spawnSync(
      process.execPath,
      [scriptPath, '--out-dir', outDir, '--manifest', manifestPath, '--extenra-bin', missingBin],
      { encoding: 'utf8' }
    );
    assert.equal(cliFail.status, 1);
    assert.match(cliFail.stderr, /\[build-userscript\] ERR_EXTENRA_BIN_NOT_FOUND:/);
  });
}));

// ============================================================================
// 6. scripts/build.js
// ============================================================================

test('scripts/build: snapshotModularBundle, buildBundle check/write contracts, legacy dist rejection, and CLI entrypoint', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0014', () => {
  // 1. Legacy dist/renderer.js present -> throws ERR_LEGACY_RENDERER_BUNDLE_FORBIDDEN
  withTempDir('ko-cov-build-legacy-', (tmpRepo) => {
    fs.mkdirSync(path.join(tmpRepo, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, 'dist', 'renderer.js'), '// legacy\n', 'utf8');
    assert.throws(
      () => buildBundle({ checkOnly: true, repoRoot: tmpRepo }),
      /ERR_LEGACY_RENDERER_BUNDLE_FORBIDDEN/
    );
  });

  // 2. checkOnly: true when integrity.rendererBundleSha256 is stale -> throws Stale integrity.rendererBundleSha256
  withTempDir('ko-cov-build-stale-', (tmpRepo) => {
    fs.mkdirSync(path.join(tmpRepo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, 'src', 'index.js'), 'module.exports = { setup() {} };\n', 'utf8');
    fs.writeFileSync(
      path.join(tmpRepo, MANIFEST_REL_PATH),
      JSON.stringify(makeValidManifest({ integrity: { rendererBundleSha256: '0'.repeat(64) } }), null, 2) + '\n',
      'utf8'
    );
    assert.throws(
      () => buildBundle({ checkOnly: true, repoRoot: tmpRepo }),
      /Stale integrity\.rendererBundleSha256/
    );

    // 3. checkOnly: false updates integrity.rendererBundleSha256 cleanly and passes --check
    const res = buildBundle({ checkOnly: false, repoRoot: tmpRepo });
    assert.equal(res.ok, true);
    assert.equal(res.checkOnly, false);
    assert.equal(res.rootDir, 'src');
    assert.equal(res.fileCount, 1);
    const checkOk = buildBundle({ checkOnly: true, repoRoot: tmpRepo });
    assert.equal(checkOk.ok, true);
    assert.equal(checkOk.sha256, res.sha256);

    // 4. Invalid syntax JS file in bundle fails node --check validation
    fs.writeFileSync(path.join(tmpRepo, 'src', 'broken.js'), 'function ( { broken syntax\n', 'utf8');
    assert.throws(() => snapshotModularBundle(tmpRepo), /ERR_BUNDLE_SYNTAX_INVALID/);
  });

  // 5. CLI entrypoint (`require.main === module`): --check success & failure on invalid repo
  const buildScriptPath = path.join(REPO_ROOT, 'scripts', 'build.js');
  const cliOk = spawnSync(process.execPath, [buildScriptPath, '--check'], { encoding: 'utf8' });
  assert.equal(cliOk.status, 0, cliOk.stderr);
  const parsedRes = JSON.parse(cliOk.stdout);
  assert.equal(parsedRes.ok, true);
  assert.equal(parsedRes.checkOnly, true);

  withTempDir('ko-cov-build-cli-', (tmpDir) => {
    const cliFail = spawnSync(process.execPath, [buildScriptPath, '--check'], {
      cwd: tmpDir,
      encoding: 'utf8',
    });
    assert.equal(cliFail.status, 0); // REPO_ROOT is resolved from __dirname
    const spoofScript = path.join(tmpDir, 'spoof-fail.js');
    fs.writeFileSync(
      spoofScript,
      `const fs = require('node:fs'); const orig = fs.readFileSync; fs.readFileSync = function (p, ...r) { if (String(p).endsWith('addon-manifest.v4.json')) throw new Error('FORCED_FAIL'); return orig.call(this, p, ...r); };`,
      'utf8'
    );
    const cliForcedFail = spawnSync(process.execPath, ['-r', spoofScript, buildScriptPath, '--check'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(cliForcedFail.status, 1);
    assert.match(cliForcedFail.stderr, /\[build\]/);
  });
}));

// ============================================================================
// 7. scripts/ensure_ko_thought_patch.js (CLI entrypoint for npm scripts)
// ============================================================================

test('scripts/ensure_ko_thought_patch: re-exports host/cli API and executes --status / error exit via CLI', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0015', () => {
  const entrypointPath = path.join(REPO_ROOT, 'scripts', 'ensure_ko_thought_patch.js');
  const entrypointExports = require(entrypointPath);
  const hostCliExports = require('../../host/cli');

  assert.equal(entrypointExports, hostCliExports, 'entrypoint must re-export host/cli module');
  assert.equal(typeof entrypointExports.runCli, 'function');
  assert.equal(typeof entrypointExports.buildStatusReport, 'function');

  withTempDir('ko-entry-cli-', (tmpHome) => {
    const isolatedEnv = {
      ...process.env,
      HOME: tmpHome,
      USERPROFILE: tmpHome,
      LOCALAPPDATA: path.join(tmpHome, 'AppData', 'Local'),
    };

    const okRun = spawnSync(process.execPath, [entrypointPath, '--status'], {
      cwd: REPO_ROOT,
      env: isolatedEnv,
      encoding: 'utf8',
    });
    assert.equal(okRun.status, 0, okRun.stderr);
    const report = JSON.parse(okRun.stdout);
    assert.equal(report.manifestSchema, 'AddonManifest.v4');
    assert.equal(report.manifestRegistered, false);

    const errRun = spawnSync(process.execPath, [entrypointPath, '--unsupported-entry-flag'], {
      cwd: REPO_ROOT,
      env: isolatedEnv,
      encoding: 'utf8',
    });
    assert.equal(errRun.status, 1);
    assert.match(errRun.stderr, /\[ko-thought-translator\] error: Unsupported CLI arguments: --unsupported-entry-flag/);
  });
}));
