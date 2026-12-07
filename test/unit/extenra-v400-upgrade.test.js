'use strict';

/**
 * Extenra v4.0.0 Alignment, Node.js >= 24.0.0 Runtime Guard, Node 24 Native API Modernization,
 * and Production JSDoc Contract Parity Suite (v4.0.0).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { Window } = require('happy-dom');

const {
  MIN_NODE_MAJOR,
  MIN_NODE_RANGE,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
} = require('../../host/node-version-guard');
const { runCli } = require('../../host/cli');
const { validateAddonManifestContract, loadSourceAddonManifest } = require('../../host/addon-registry');
const { buildBundle } = require('../../scripts/build');
const { buildUserscript, assertSafeUpdateBaseUrl } = require('../../scripts/build-userscript');
const { packRelease, buildDeterministicTarGz, formatSha256Sums } = require('../../scripts/pack-release');
const { runHygieneCheck } = require('../../scripts/check-public-text-hygiene');
const { createLinkedAbort } = require('../../src/adapters/translators/google-translate');
const { createCloudApiAdapter } = require('../../src/adapters/translators/cloud-api');
const { safeParseUrl, validateTranslationEndpointUrl } = require('../../src/adapters/translators/endpoint-validator');
const { createUserscriptFetch } = require('../../src/adapters/translators/gm-fetch');
const {
  createKoTranslator,
  createQuickSettingsUi,
  createHostCapabilityAdapter,
  createHostAwareFetch,
  QUICK_SETTINGS_TAB_ID,
} = require('../../src/index');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v3.json');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
const EXTENRA_V400_SHA = '9d20f95bde39e03356ac9de1e0a9296a0f4aa191';

function resolveExtenraRoot() {
  const candidates = [
    path.resolve(REPO_ROOT, '..', 'extenra'),
    path.resolve(REPO_ROOT, '..', 'antigravity-addons'),
  ];
  return (
    candidates.find(
      (dir) =>
        fs.existsSync(path.join(dir, 'packages', 'sdk', 'src', 'test-host.js')) &&
        fs.existsSync(path.join(dir, 'packages', 'sdk', 'bin', 'ag-addon.js')) &&
        fs.existsSync(path.join(dir, 'src', 'core', 'manifest-validator.js'))
    ) || null
  );
}

function walkJsFiles(dirPath, out = []) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true }).toSorted((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

// ============================================================================
// TC-V400-01: Node.js >= 24.0.0 runtime guard & fail-fast CLI/scripts enforcement
// ============================================================================
test('TC-V400-01: node-version-guard and all CLI/build/release entrypoints fail fast on Node.js < 24', async () => {
  assert.equal(MIN_NODE_MAJOR, 24);
  assert.equal(MIN_NODE_RANGE, '>=24.0.0');

  // parseNodeMajor boundary inputs
  assert.equal(parseNodeMajor('24.0.0'), 24);
  assert.equal(parseNodeMajor('v24.19.0'), 24);
  assert.equal(parseNodeMajor('25.1.0-nightly'), 25);
  assert.equal(parseNodeMajor('22.18.0'), 22);
  assert.equal(parseNodeMajor(''), null);
  assert.equal(parseNodeMajor('v24'), null);
  assert.equal(parseNodeMajor('invalid'), null);
  assert.equal(parseNodeMajor('24.0.0garbage'), null);
  assert.equal(parseNodeMajor('24.0.0+build.1'), 24);
  assert.equal(parseNodeMajor(null), null);
  assert.equal(parseNodeMajor(24), null);
  assert.equal(parseNodeMajor('99999999999999999999.0.0'), null);

  // Invalid minMajor must fail closed (never coerce null/false/''/0 to 0 and bypass guard)
  for (const badMin of [null, false, '', 0, -1, Number.NaN, 24.5]) {
    const res = checkNodeVersion('18.20.0', badMin);
    assert.equal(res.ok, false, `Invalid minMajor=${String(badMin)} must fail closed`);
    assert.equal(res.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
    assert.equal(res.minMajor, 24);
    assert.match(res.message, /Node\.js >= 24\.0\.0/);
    assert.equal(checkNodeVersion('24.19.0', badMin).ok, false);
  }

  // checkNodeVersion & assertSupportedNodeVersion boundary inputs
  for (const okVer of ['24.0.0', 'v24.19.0', '24.22.3', '25.0.0']) {
    const res = checkNodeVersion(okVer);
    assert.equal(Object.isFrozen(res), true);
    assert.equal(res.ok, true, `Expected ${okVer} to pass`);
    assert.equal(res.reason, null);
    assert.equal(res.message, null);
    assert.equal(assertSupportedNodeVersion(okVer).ok, true);
  }
  for (const badVer of ['18.20.0', '20.19.0', '22.18.0', '23.11.0', '', 'not-a-semver', null]) {
    const res = checkNodeVersion(badVer);
    assert.equal(Object.isFrozen(res), true);
    assert.equal(res.ok, false, `Expected ${String(badVer)} to fail`);
    assert.equal(res.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
    assert.match(res.message, /Node\.js >= 24\.0\.0/);
    assert.throws(
      () => assertSupportedNodeVersion(badVer),
      (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION' && /24\.0\.0/.test(err.message)
    );
  }

  // Active runtime passes default guard, including runCli(..., options = null)
  assert.equal(assertSupportedNodeVersion().ok, true);
  const nullOptsTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v400-nullopts-'));
  try {
    const statusReport = await runCli(
      ['--status'],
      {
        MANIFEST_PATH: path.join(nullOptsTmp, 'manifest.json'),
        LOADER_SCRIPT_PATH: path.join(nullOptsTmp, 'loader.js'),
        PLUGINS_ROOT_DIR: nullOptsTmp,
        CONFIG_JSON_PATH: path.join(nullOptsTmp, 'config.json'),
        SETTINGS_PATH: path.join(nullOptsTmp, 'settings.json'),
      },
      null,
      null
    );
    assert.equal(statusReport.version, '4.0.0');
  } finally {
    fs.rmSync(nullOptsTmp, { recursive: true, force: true });
  }

  // Every wired Node CLI/script entrypoint rejects Node < 24 BEFORE mutating filesystem
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v400-guard-'));
  try {
    const untouchedOut = path.join(tmpDir, 'should-not-be-created');
    await assert.rejects(
      () => runCli(['--status'], null, null, { nodeVersion: '22.18.0' }),
      (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION'
    );
    assert.throws(
      () => buildBundle({ checkOnly: true, nodeVersion: '20.19.0' }),
      (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION'
    );
    assert.throws(
      () => buildUserscript({ outDir: untouchedOut, nodeVersion: '22.0.0' }),
      (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION'
    );
    assert.throws(
      () => packRelease({ outDir: untouchedOut, includeUserscript: false, verifyBundle: false, nodeVersion: '23.11.0' }),
      (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION'
    );
    assert.throws(
      () => runHygieneCheck({ releaseNotes: true }, { nodeVersion: '18.20.0' }),
      (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION'
    );
    assert.equal(fs.existsSync(untouchedOut), false, 'fail-fast Node guard must reject before creating output directories');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// TC-V400-02: Extenra v4.0.0 manifest contract parity (reserved files & entry syntax)
// ============================================================================
test('TC-V400-02: host/addon-registry aligns 1:1 with Extenra v4.0.0 reserved settingsBridge files and entry syntax guards', () => {
  const baseManifest = loadSourceAddonManifest(MANIFEST_PATH);

  // 1. Live manifest requires Extenra >= 4.0.0
  assert.equal(baseManifest.version, '4.0.0');
  assert.equal(baseManifest.compatibility.minHostVersion, '4.0.0');
  const oldHost = validateAddonManifestContract(baseManifest, null, {
    expectedHostProfileId: 'antigravity-desktop',
    hostVersion: '3.10.3',
    checkFilesExist: false,
  });
  assert.equal(oldHost.ok, false);
  assert.equal(oldHost.reason, 'ERR_HOST_VERSION_TOO_OLD');

  const v4Host = validateAddonManifestContract(baseManifest, null, {
    expectedHostProfileId: 'antigravity-desktop',
    hostVersion: '4.0.0',
    checkFilesExist: false,
  });
  assert.equal(v4Host.ok, true);

  // 2. All 4 newly synced Extenra v4.0.0 reserved settingsBridge filenames fail closed
  for (const reservedFile of ['trusted-sources.json', 'plugin-sources.json', 'update-state.json', 'remote-bridge.json']) {
    const res = validateAddonManifestContract(
      { ...baseManifest, settingsBridge: { fileName: reservedFile, maxBytes: 65536 } },
      null,
      { hostVersion: '4.0.0', checkFilesExist: false }
    );
    assert.equal(res.ok, false, `Expected reserved file ${reservedFile} to be rejected`);
    assert.equal(res.reason, 'ERR_INVALID_SETTINGS_BRIDGE');
  }

  // 3. Entry script syntax rejects leading slashes, colons (NTFS ADS), and Windows reserved device segments pre-resolution
  for (const badEntry of ['\\dist\\renderer.js', '/dist/renderer.js', 'dist/renderer.js:stream', 'dist/CON.js', 'dist/NUL .js', 'dist/aux.txt', 'com1/renderer.js']) {
    const res = validateAddonManifestContract(
      { ...baseManifest, entry: { rendererScript: badEntry } },
      null,
      { hostVersion: '4.0.0', checkFilesExist: false }
    );
    assert.equal(res.ok, false, `Expected entry "${badEntry}" to be rejected`);
    assert.equal(res.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');
  }
});

// ============================================================================
// TC-V400-03: Node 24 native APIs (AbortSignal.any, URL.parse, crypto.hash, toSorted)
// ============================================================================
test('TC-V400-03: Node 24 modernized APIs preserve exact abort, URL fail-closed, and deterministic hashing semantics', async () => {
  // 1. createLinkedAbort: native AbortSignal.any() external abort + timer expiry + duck-typed mock signal cleanup
  const nativeCtrl = new AbortController();
  const linkedNative = createLinkedAbort(nativeCtrl.signal, 10000);
  assert.equal(linkedNative.signal.aborted, false);
  nativeCtrl.abort();
  assert.equal(linkedNative.signal.aborted, true, 'native AbortSignal must propagate via AbortSignal.any()');
  linkedNative.cleanup();

  // Timer expiry path with native AbortSignal.any()
  let timerCb = null;
  let timerCleared = false;
  const idleCtrl = new AbortController();
  const linkedTimer = createLinkedAbort(
    idleCtrl.signal,
    250,
    (fn) => {
      timerCb = fn;
      return 42;
    },
    (id) => {
      if (id === 42) timerCleared = true;
    }
  );
  assert.equal(linkedTimer.signal.aborted, false);
  timerCb();
  assert.equal(linkedTimer.signal.aborted, true, 'timer abort must trigger composed AbortSignal.any() signal');
  linkedTimer.cleanup();
  assert.equal(timerCleared, true);

  // CloudApiAdapter preserves AbortError cancellation even when external AbortSignal aborts with a custom non-AbortError reason
  const customReasonCtrl = new AbortController();
  const cloudAdapter = createCloudApiAdapter({
    cloudApiConfigPort: {
      getCloudApiConfig: () => ({
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        timeoutMs: 10000,
      }),
    },
    fetchFn: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
      }),
  });
  const cloudPromise = cloudAdapter.translate('Hello world', { signal: customReasonCtrl.signal });
  customReasonCtrl.abort('HOST_CUSTOM_CANCEL');
  await assert.rejects(
    () => cloudPromise,
    (err) => err && err.name === 'AbortError'
  );

  let duckListener = null;
  let duckRemoved = false;
  const duckSignal = {
    aborted: false,
    addEventListener(_ev, fn) {
      duckListener = fn;
    },
    removeEventListener(_ev, fn) {
      if (fn === duckListener) duckRemoved = true;
    },
  };
  const linkedDuck = createLinkedAbort(duckSignal, 10000);
  assert.equal(linkedDuck.signal.aborted, false);
  duckSignal.aborted = true;
  duckListener();
  assert.equal(linkedDuck.signal.aborted, true, 'duck-typed mock signal must remain supported');
  linkedDuck.cleanup();
  assert.equal(duckRemoved, true, 'duck-typed mock signal listener must be removed on cleanup');

  // 2. Quick Settings UI probe cancellation via native AbortSignal.any(), duck-typed, pre-aborted, and non-listener lifecycle signals
  for (const kind of ['native', 'duck', 'pre-aborted', 'plain-object']) {
    const win = new Window({ url: 'http://127.0.0.1:4242/' });
    let capturedSignal = null;
    let duckCb = null;
    let duckDetached = false;
    let lifecycleSignal;
    let abortTrigger = () => {};
    if (kind === 'native') {
      const ac = new AbortController();
      lifecycleSignal = ac.signal;
      abortTrigger = () => ac.abort();
    } else if (kind === 'pre-aborted') {
      lifecycleSignal = AbortSignal.abort();
    } else if (kind === 'plain-object') {
      lifecycleSignal = { aborted: false };
    } else {
      lifecycleSignal = {
        aborted: false,
        addEventListener(_ev, fn) {
          duckCb = fn;
        },
        removeEventListener(_ev, fn) {
          if (fn === duckCb) duckDetached = true;
        },
      };
      abortTrigger = () => {
        lifecycleSignal.aborted = true;
        if (duckCb) duckCb();
      };
    }

    const ui = createQuickSettingsUi({
      win,
      doc: win.document,
      hostCapability: {
        lifecycle: { signal: lifecycleSignal },
      },
      translator: {
        getStatus: () => ({
          version: '4.0.0',
          enabled: true,
          translateThinking: true,
          showThinking: true,
          translateStaticUi: true,
          provider: 'local-llm',
          cacheSize: 0,
          lastError: null,
        }),
        getConfigSnapshot: () => ({
          version: '4.0.0',
          enabled: true,
          translateThinking: true,
          showThinking: true,
          translateStaticUi: true,
          provider: 'local-llm',
          llmConfig: {
            baseUrl: 'http://127.0.0.1:11434',
            model: 'gemma3:4b',
            apiFormat: 'ollama',
            allowRemoteHttps: false,
            timeoutMs: 15000,
          },
          cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', timeoutMs: 20000 },
          customProviders: [],
          canSaveSettings: true,
        }),
        saveSettings: async () => ({ ok: true, persisted: true }),
        retranslateNow: () => {},
        subscribeStatus: () => () => {},
      },
      fetchFn: (_url, init) => {
        capturedSignal = init && init.signal;
        return new Promise((_resolve, reject) => {
          if (capturedSignal && capturedSignal.aborted) {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
            return;
          }
          if (capturedSignal && typeof capturedSignal.addEventListener === 'function') {
            capturedSignal.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }
        });
      },
    });
    try {
      ui.openModal();
      const root = ui.getOpenModalRoot();
      const probeBtn = root.querySelector('[data-testid="ko-qs-llm-test"]');
      probeBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(capturedSignal, `probe must forward composed AbortSignal (${kind})`);
      if (kind === 'plain-object') {
        assert.equal(capturedSignal.aborted, false, 'plain non-listener signal must not crash or spuriously abort probe');
      } else {
        if (kind !== 'pre-aborted') {
          assert.equal(capturedSignal.aborted, false);
          abortTrigger();
          await new Promise((r) => setTimeout(r, 15));
        }
        assert.equal(capturedSignal.aborted, true, `probe AbortSignal must abort (${kind})`);
      }
      if (kind === 'duck') {
        assert.equal(duckDetached, true, 'duck-typed lifecycle signal listener must be removed in finally');
      }
    } finally {
      ui.dispose();
      win.happyDOM.close();
    }
  }

  // 3. URL.parse & browser-fallback safeParseUrl fail-closed checks (including URL.parse = undefined)
  assert.equal(safeParseUrl('https://example.com/ok').hostname, 'example.com');
  assert.equal(safeParseUrl('https://[invalid-host'), null);
  const origUrlParse = URL.parse;
  try {
    URL.parse = undefined;
    assert.equal(safeParseUrl('https://example.com/fallback').hostname, 'example.com');
    assert.equal(safeParseUrl('https://[invalid-host'), null);
    const gmFallback = createUserscriptFetch({
      gmXhr(req) {
        req.onload({
          status: 200,
          statusText: 'OK',
          responseText: 'ok',
          finalUrl: 'https://translate.googleapis.com/translate_a/single',
        });
      },
    });
    const gmFallbackRes = await gmFallback('https://translate.googleapis.com/translate_a/single', { redirect: 'error' });
    assert.equal(gmFallbackRes.ok, true);

    // Built dist/renderer.js must work cleanly in an older-browser VM where URL.parse is undefined
    const distBundle = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'renderer.js'), 'utf8');
    const LegacyURL = function LegacyURL(input, base) {
      return new URL(input, base);
    };
    const mod = { exports: {} };
    const ctx = vm.createContext({
      module: mod,
      exports: mod.exports,
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      URL: LegacyURL,
      AbortController,
    });
    vm.runInContext(distBundle, ctx, { filename: 'dist/renderer.js' });
    const legacyHostFetch = mod.exports.createHostAwareFetch({
      hostCapability: mod.exports.createHostCapabilityAdapter({
        apiVersion: 3,
        meta: { pluginId: 'ko-thought-translator', version: '4.0.0' },
        env: { surface: 'remote-web', hostVersion: '4.0.0', capabilities: { hasNetHttps: true } },
        ui: {
          registerStatusItem: () => ({ dispose() {} }),
          registerSettingsPage: () => ({ dispose() {} }),
          registerCommand: () => ({ dispose() {} }),
          openModal: () => ({ close() {} }),
          injectStyle: () => {},
          removeStyle: () => {},
        },
        storage: { get: async () => null, set: async () => {} },
        net: { fetch: async () => ({ ok: true, status: 200, bodyText: '{"ok":true}' }) },
        lifecycle: { onDispose: () => {} },
      }),
    });
    const legacyRes = await legacyHostFetch('https://translate.googleapis.com/translate_a/single?q=hi');
    assert.equal(legacyRes.ok, true);
    await assert.rejects(() => legacyHostFetch('http://[invalid-url'), /ERR_NET_HOST_NOT_ALLOWED/);
  } finally {
    URL.parse = origUrlParse;
  }

  assert.throws(() => assertSafeUpdateBaseUrl('https://[invalid-host'), /ERR_INVALID_UPDATE_BASE_URL/);
  assert.throws(() => validateTranslationEndpointUrl('https://[invalid-host', { allowRemoteHttps: true }), RangeError);
  const gmFetch = createUserscriptFetch({
    gmXhr(req) {
      req.onload({ status: 200, statusText: 'OK', responseText: 'ok', finalUrl: ':::malformed-final-url' });
    },
  });
  await assert.rejects(
    () => gmFetch('https://translate.googleapis.com/translate_a/single', { redirect: 'error' }),
    /ERR_REDIRECT_DISALLOWED/
  );
  const hostFetch = createHostAwareFetch({
    hostCapability: createHostCapabilityAdapter({
      apiVersion: 3,
      meta: { pluginId: 'ko-thought-translator', version: '4.0.0' },
      env: { surface: 'desktop', hostVersion: '4.0.0', capabilities: { hasNetHttps: true } },
      ui: {
        registerStatusItem: () => ({ dispose() {} }),
        registerSettingsPage: () => ({ dispose() {} }),
        registerCommand: () => ({ dispose() {} }),
        openModal: () => ({ close() {} }),
        injectStyle: () => {},
        removeStyle: () => {},
      },
      storage: { get: async () => null, set: async () => {} },
      net: { fetch: async () => ({ ok: true, status: 200, bodyText: '{}' }) },
      lifecycle: { onDispose: () => {} },
    }),
  });
  await assert.rejects(() => hostFetch('http://[invalid-url'), /ERR_NET_HOST_NOT_ALLOWED/);

  // 4. crypto.hash + toSorted deterministic tar.gz & SHA256SUMS equivalence
  const tarA = buildDeterministicTarGz([
    { name: 'z.txt', content: 'zeta' },
    { name: 'a.txt', content: 'alpha' },
  ]);
  const tarB = buildDeterministicTarGz([
    { name: 'a.txt', content: 'alpha' },
    { name: 'z.txt', content: 'zeta' },
  ]);
  assert.equal(crypto.hash('sha256', tarA, 'hex'), crypto.hash('sha256', tarB, 'hex'));
  assert.equal(
    formatSha256Sums([
      { fileName: 'b.txt', sha256: '2222' },
      { fileName: 'a.txt', sha256: '1111' },
    ]),
    '1111  a.txt\n2222  b.txt\n'
  );
});

// ============================================================================
// TC-V400-04: Node >=24.0.0 metadata, CI, docs, node: imports, and 100% JSDoc
// ============================================================================
test('TC-V400-04: Node >=24.0.0 metadata, workflows, docs, node: specifiers, and 100% production JSDoc stay aligned', () => {
  // 1. package.json & package-lock.json engines.node
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const pkgLock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(pkg.engines && pkg.engines.node, '>=24.0.0');
  assert.equal(pkgLock.packages[''].engines && pkgLock.packages[''].engines.node, '>=24.0.0');

  // 2. CI workflow pinned to Node 24, Extenra v4.0.0 SHA, and 40-char Action SHAs
  const ciYml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');
  assert.match(ciYml, /node-version:\s*'24'/);
  assert.doesNotMatch(ciYml, /node-version:\s*'(?:18|20|22)'/);
  assert.match(ciYml, new RegExp(`ref:\\s*${EXTENRA_V400_SHA}\\b`));
  assert.match(ciYml, /Extenra v4\.0\.0/);

  // 3. Primary user docs aligned to Node.js >= 24.0.0 and Extenra >= 4.0.0
  for (const rel of [
    'README.md',
    'SECURITY.md',
    'skills/ko-thought-translator/SKILL.md',
    'docs/tutorials/getting-started.md',
    'docs/guides/installation.md',
    'docs/guides/operations.md',
    'docs/reference/cli.md',
    'docs/reference/manifest.md',
    'docs/architecture/overview.md',
    'docs/templates/RELEASE_NOTES_TEMPLATE.md',
  ]) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.match(content, /4\.0\.0|4\.0\.x/, `${rel} must reference Extenra 4.0.0 / 4.0.x`);
    assert.doesNotMatch(content, /Node\.js\s*`?>=\s*20`?/i, `${rel} must not retain stale Node.js >= 20 prerequisite`);
  }
  for (const rel of [
    'README.md',
    'SECURITY.md',
    'skills/ko-thought-translator/SKILL.md',
    'docs/tutorials/getting-started.md',
    'docs/guides/installation.md',
    'docs/guides/operations.md',
    'docs/reference/cli.md',
    'docs/architecture/overview.md',
  ]) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.match(content, /24\.0\.0/, `${rel} must document Node.js 24.0.0 requirement`);
  }

  // 4. All host/ and scripts/ Node built-in requires use explicit node: specifier
  const nodeLayerFiles = [...walkJsFiles(path.join(REPO_ROOT, 'host')), ...walkJsFiles(path.join(REPO_ROOT, 'scripts'))];
  const bareBuiltinRe = /require\(['"](?:fs|path|os|crypto|child_process|zlib|url|http|https|util)['"]\)/;
  for (const filePath of nodeLayerFiles) {
    const rel = path.relative(REPO_ROOT, filePath).replaceAll('\\', '/');
    const src = fs.readFileSync(filePath, 'utf8');
    assert.equal(bareBuiltinRe.test(src), false, `${rel} must use explicit node: built-in specifier`);
  }

  // 5. 100% JSDoc type-contract coverage across all production JS files (host/, scripts/, src/)
  const prodFiles = [
    ...nodeLayerFiles,
    ...walkJsFiles(path.join(REPO_ROOT, 'src')),
  ];
  assert.ok(prodFiles.length >= 41, `Expected >= 41 production JS files, found ${prodFiles.length}`);
  for (const filePath of prodFiles) {
    const rel = path.relative(REPO_ROOT, filePath).replaceAll('\\', '/');
    const src = fs.readFileSync(filePath, 'utf8');
    assert.match(src, /@(?:param|returns|typedef|type)\b/, `${rel} must include JSDoc type annotations`);
  }
});

// ============================================================================
// TC-V400-05: Real Extenra v4.0.0 SDK E2E (Acorn + zero-dep fallback AST + TestHost)
// ============================================================================
test(
  'TC-V400-05: Real Extenra v4.0.0 SDK E2E verifies manifest, Acorn + fallback AST scanners (0 violations), and Desktop/Remote Web parity',
  { skip: resolveExtenraRoot() || process.env.CI === 'true' ? false : 'Sibling extenra v4.0.0 repo not present locally' },
  async () => {
    const extenraRoot = resolveExtenraRoot();
    if (!extenraRoot) {
      assert.fail('Sibling extenra v4.0.0 repository is required to run SDK parity tests in CI');
    }
    const { validateAddonManifest } = require(path.join(extenraRoot, 'src', 'core', 'manifest-validator.js'));
    const { createTestHost } = require(path.join(extenraRoot, 'packages', 'sdk', 'src', 'test-host.js'));
    const { scanUnsafeSinksAst } = require(path.join(extenraRoot, 'packages', 'sdk', 'bin', 'ag-addon.js'));
    const manifest = loadSourceAddonManifest(MANIFEST_PATH);

    // 1. Extenra v4.0.0 manifest validator rejects 3.10.3 and accepts 4.0.0 on both profiles
    for (const hostProfileId of ['antigravity-desktop', 'antigravity-remote-web']) {
      const oldRes = validateAddonManifest(manifest, { hostProfileId, hostVersion: '3.10.3', checkFilesExist: false });
      assert.equal(oldRes.ok, false);
      assert.equal(oldRes.reason, 'ERR_INCOMPATIBLE_HOST_VERSION');

      const okRes = validateAddonManifest(manifest, { hostProfileId, hostVersion: '4.0.0', checkFilesExist: false });
      assert.equal(okRes.ok, true, `Extenra v4.0.0 manifest validation failed on ${hostProfileId}: ${JSON.stringify(okRes)}`);
    }

    // 2. BOTH Acorn AST AND zero-dep fallback ESTree scanners report 0 violations on dist/renderer.js & built userscript
    const distCode = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'renderer.js'), 'utf8');
    for (const forceFallback of [false, true]) {
      const astRes = scanUnsafeSinksAst(distCode, { filePath: 'dist/renderer.js', forceFallback });
      assert.equal(
        astRes.ok,
        true,
        `Extenra v4.0.0 AST violations (forceFallback=${forceFallback}) on dist/renderer.js: ${JSON.stringify(astRes.violations)}`
      );
      assert.deepEqual(astRes.violations, []);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v400-userscript-'));
    try {
      const built = buildUserscript({ outDir: tmpDir });
      assert.equal(built.ok, true);
      assert.equal(built.astViolations, 0);
      const userCode = fs.readFileSync(built.userscriptPath, 'utf8');
      for (const forceFallback of [false, true]) {
        const userAst = scanUnsafeSinksAst(userCode, { filePath: 'ko-thought-translator.user.js', forceFallback });
        assert.equal(
          userAst.ok,
          true,
          `Extenra v4.0.0 AST violations (forceFallback=${forceFallback}) on userscript: ${JSON.stringify(userAst.violations)}`
        );
        assert.deepEqual(userAst.violations, []);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 3. Real Extenra v4.0.0 createTestHost mount/dispose parity across Desktop & Remote Web
    for (const surface of ['desktop', 'remote-web']) {
      const host = createTestHost({
        surface,
        hostVersion: '4.0.0',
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
      await host.mountPlugin(manifest, (v3Ctx) => {
        mountedCtx = v3Ctx;
        const adapted = createHostCapabilityAdapter(v3Ctx);
        const translator = createKoTranslator({
          win: host.win,
          doc: host.doc,
          hostCapability: adapted,
          fetchFn: async () => ({ ok: true, json: async () => [[['v4 번역']]] }),
        });
        const ui = createQuickSettingsUi({
          win: host.win,
          doc: host.doc,
          translator,
          hostCapability: adapted,
        });
        v3Ctx.lifecycle.onDispose(() => {
          ui.dispose();
          translator.dispose();
        });
        translator.start();
        ui.start();
      });
      try {
        assert.equal(mountedCtx.env.hostVersion, '4.0.0');
        assert.equal(host.getSettingsPages()[0].id, QUICK_SETTINGS_TAB_ID);
        assert.equal(host.getSettingsPages()[0].showLocaleSwitch, false);
        assert.equal(host.disposePlugin('ko-thought-translator'), true);
        assert.equal(mountedCtx.lifecycle.signal.aborted, true);
        assert.equal(host.getStatusItems().length, 0);
        assert.equal(host.getSettingsPages().length, 0);
      } finally {
        host.disposePlugin('ko-thought-translator');
      }
    }
  }
);
