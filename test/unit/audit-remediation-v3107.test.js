'use strict';

/**
 * Wave 25 Comprehensive Audit Remediation Regression Suite (v3.10.7)
 *
 * Covers every open & reopened issue invariant:
 * - I-0127 / I-0110 / I-0117: customProviders[].headers 9 canonical secret keys + hyphen/underscore variants
 * - I-0128 / I-0110 / I-0117: native V3 settingsBridge get/onChange Fail-Closed, local-llm runtime guard,
 *                             bootstrap customProviders state sanitation, buildExportableSettingsPayload 0-leak
 * - I-0129 / I-0119: percent-encoded, semicolon (; / %3B), bracket/array/dot URL secret params across all 6 validators + 64KB O(N)
 * - I-0130 / I-0113 / I-0120: multi-field JSON quote-phase integrity (zero resync leaks)
 * - I-0131 / I-0113: pipe Bearer tokens, Token/ApiKey/Digest auth schemes, inner-escaped quotes, unquoted canonical headers
 * - I-0132 / I-0120: ;/%3B, percent-encoded, bracket/array query & JSON key redaction + 64KB O(N)
 * - I-0133 / I-0118: host/addon-registry resolveConfinedScript ancestor NTFS junction & mixed-slash UNC blocking
 * - I-0134 / I-0123: prepareStrictV3SettingsWrite rejects empty/whitespace provider (0-write, no silent drop)
 * - I-0135: scripts/build.js zero existsSync & Fail-Closed symlink/NTFS junction rejection on dist/output
 * - I-0136 / I-0137 / I-0126: ci.yml pull_request.edited + push hygiene gate, all production JS modules dynamic detection, public docs scan
 * - I-0138: docs/guides/translation-engines.md fix + bidirectional check of all public doc error codes against emitted source codes
 * - I-0139: docs/reference/cli.md 1:1 sync with package.json scripts and check-public-text-hygiene.js CLI flags
 * - I-0141: host/config-store.js saveTranslatorSettings & sanitizeCustomProviders in-memory proto-key 0-write rejection
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Window } = require('happy-dom');
const { findNodeById } = require('./_declarative-ui-helper');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const {
  CANONICAL_SECRET_KEY_NAMES,
  isForbiddenSecretHeaderName,
  findForbiddenSecretHeaderKey,
  hasForbiddenSecretUrlParam,
  redactSensitiveText,
  sanitizeErrorLocal,
} = require('../../src/core/secret-redactor');
const { createHostCapabilityAdapter } = require('../../src/adapters/antigravity/host-capability-adapter');
const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
const {
  buildExportableSettingsPayload,
  parseAndValidateImportedSettingsJson,
} = require('../../src/adapters/antigravity/settings-backup');
const { validateCustomProviderSpec } = require('../../src/adapters/translators/custom-provider');
const { validateCloudApiConfig } = require('../../src/adapters/translators/cloud-api');
const { createLocalLlmAdapter } = require('../../src/adapters/translators/local-llm');
const { createKoTranslator } = require('../../src/index');
const {
  sanitizeLlmConfig,
  sanitizeCloudApiConfig,
  sanitizeCustomProviders,
  readTranslatorSettings,
  saveTranslatorSettings,
} = require('../../host/config-store');
const {
  validateAddonManifestContract,
  loadSourceAddonManifest,
  registerAddonManifest,
} = require('../../host/addon-registry');
const { buildStatusReport } = require('../../host/cli');
const { buildBundle, MANIFEST_REL_PATH } = require('../../scripts/build');
const {
  collectProductionJsModuleStems,
  scanPublicText,
  assertSafeCommitSha,
  scanPushRange,
  scanPublicDocs,
  parseCliArgs,
  runHygieneCheck,
} = require('../../scripts/check-public-text-hygiene');

function createHappyDomEnv() {
  const win = new Window({ url: 'https://antigravity.google.com/' });
  return {
    win,
    doc: win.document,
    cleanup: () => {
      try {
        win.happyDOM.close();
      } catch (_err) {}
    },
  };
}

function createNativeV3Mock(initialData = null) {
  let currentSnap = initialData
    ? { status: 'ok', revision: 1, data: initialData, reason: null }
    : { status: 'ok', revision: 1, data: { schemaVersion: 1, enabled: true, provider: 'google-translate' }, reason: null };
  const nativeSaveCalls = [];
  const listeners = new Set();

  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', version: '3.10.7', trustLevel: 'trusted' },
    env: { surface: 'desktop', hostProfile: 'antigravity-desktop', capabilities: { hasSettingsBridge: true } },
    ui: {
      injectStyle() {},
      removeStyle() {},
      registerStatusItem() {
        return { update() {}, dispose() {} };
      },
      registerCommand() {
        return () => {};
      },
      openModal() {
        return { contentRoot: null, close() {} };
      },
      registerSettingsPage() {
        return () => {};
      },
    },
    lifecycle: { signal: null, onDispose() {} },
    dom: { getNoTranslateSelector: () => '', isElementInsideIgnored: () => false },
    settingsBridge: {
      get: () => currentSnap,
      onChange: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      save: async (payload) => {
        nativeSaveCalls.push(payload);
        currentSnap = { status: 'ok', revision: currentSnap.revision + 1, data: payload, reason: null };
        return { ok: true, reason: null, snapshot: currentSnap };
      },
    },
  };

  return {
    v3Ctx,
    nativeSaveCalls,
    pushSnapshot(snap) {
      currentSnap = snap;
      for (const cb of listeners) cb(snap);
    },
  };
}

function createFallbackV3Mock() {
  const store = new Map();
  let writeCount = 0;
  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', version: '3.10.7', trustLevel: 'trusted' },
    env: { surface: 'remote-web', hostProfile: 'antigravity-remote-web', capabilities: {} },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { signal: null, onDispose() {} },
    dom: { getNoTranslateSelector: () => '', isElementInsideIgnored: () => false },
    storage: {
      async get(k) {
        return store.get(k);
      },
      async set(k, v) {
        writeCount += 1;
        store.set(k, v);
      },
      async compareAndSet(k, expected, next) {
        if (store.get(k) !== expected) throw new Error('ERR_STORAGE_CONFLICT');
        writeCount += 1;
        store.set(k, next);
      },
      onDidChange() {
        return () => {};
      },
    },
  };
  return { v3Ctx, getWriteCount: () => writeCount };
}

function makeBaseCustomProvider(overrides = {}) {
  return {
    id: 'my-cp',
    label: 'My Custom Provider',
    endpointUrl: 'http://127.0.0.1:11434/translate',
    method: 'POST',
    headers: {},
    bodyTemplate: { text: '{{text}}' },
    responsePath: 'data.text',
    allowRemoteHttps: false,
    ...overrides,
  };
}

function makeBaseBackupPayload(overrides = {}) {
  return {
    schemaVersion: 1,
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: 'google-translate',
    llmConfig: {
      baseUrl: 'http://127.0.0.1:11434',
      model: 'gemma3:4b',
      apiFormat: 'ollama',
      allowRemoteHttps: false,
      timeoutMs: 15000,
    },
    cloudApiConfig: {
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      timeoutMs: 20000,
    },
    customProviders: [],
    ...overrides,
  };
}

// ============================================================================
// 1. I-0127 / I-0110 / I-0117: customProviders[].headers 9 canonical secret keys
// ============================================================================

function withIsolatedCleanGitRepo(fn) {
  const cp = require('node:child_process');
  const probe = cp.spawnSync('git', ['--version'], { stdio: 'ignore' });
  if (probe.error && probe.error.code === 'ENOENT') {
    if (process.env.CI === 'true') {
      assert.fail('git binary is required in CI');
    }
    return false;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-hygiene-git-'));
  try {
    cp.execFileSync('git', ['init'], { cwd: dir, stdio: 'pipe' });
    cp.execFileSync('git', ['config', 'user.email', 'ci@example.com'], { cwd: dir, stdio: 'pipe' });
    cp.execFileSync('git', ['config', 'user.name', 'CI Test'], { cwd: dir, stdio: 'pipe' });
    fs.writeFileSync(path.join(dir, 'README.md'), '# Clean Test Repo\n', 'utf8');
    cp.execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'pipe' });
    cp.execFileSync('git', ['commit', '-m', 'chore: initialize clean test fixture'], { cwd: dir, stdio: 'pipe' });
    const headSha = cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    fn(dir, headSha);
    return true;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('I-0127: customProviders[].headers rejects all 9 canonical secret keys and hyphen/underscore variants Fail-Closed (0-write) across every validator', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0047', async () => {
  const forbiddenHeaderNames = [
    ...CANONICAL_SECRET_KEY_NAMES,
    'APIKEY',
    'Api-Key',
    'access-token',
    'ACCESS_TOKEN',
    'auth-token',
    'auth_token',
    'auth',
    'x-api-key',
    'x_api_key',
    'x-goog-api-key',
    'x-auth-token',
    'x-access-token',
    'x-secret',
    'proxy-authorization',
    'cookie',
    'set-cookie',
  ];

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-i0127-'));
  const settingsPath = path.join(tmpDir, 'ko_translator_settings.json');
  const lockPath = path.join(tmpDir, 'ko_translator_settings.lock');
  const nativeMock = createNativeV3Mock();
  const nativeAdapter = createHostCapabilityAdapter(nativeMock.v3Ctx);
  const fallbackMock = createFallbackV3Mock();
  const fallbackAdapter = createHostCapabilityAdapter(fallbackMock.v3Ctx);

  try {
    for (const hdr of forbiddenHeaderNames) {
      assert.equal(isForbiddenSecretHeaderName(hdr), true, `isForbiddenSecretHeaderName must reject "${hdr}"`);
      assert.equal(findForbiddenSecretHeaderKey({ [hdr]: 'PLAIN_SECRET_VAL' }), hdr);

      const cp = makeBaseCustomProvider({ headers: { [hdr]: 'PLAIN_SECRET_VAL' } });

      // 1) custom-provider.js
      assert.throws(
        () => validateCustomProviderSpec(cp),
        /FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS/,
        `validateCustomProviderSpec must reject header "${hdr}"`
      );

      // 2) host-capability-adapter.js (native V3 settingsBridge)
      const resNative = await nativeAdapter.saveSettings({ customProviders: [cp] });
      assert.equal(resNative.ok, false, `native V3 saveSettings must reject header "${hdr}"`);
      assert.equal(resNative.reason, 'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS');

      // 3) host-capability-adapter.js (V3 ctx.storage fallback)
      const resFallback = await fallbackAdapter.saveSettings({ customProviders: [cp] });
      assert.equal(resFallback.ok, false, `fallback V3 saveSettings must reject header "${hdr}"`);
      assert.equal(resFallback.reason, 'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS');

      // 4) host/config-store.js
      assert.throws(
        () => saveTranslatorSettings({ customProviders: [cp] }, { SETTINGS_PATH: settingsPath, SETTINGS_LOCK_PATH: lockPath }),
        /FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS/,
        `config-store must reject header "${hdr}"`
      );

      // 5) settings-backup.js
      assert.throws(
        () => parseAndValidateImportedSettingsJson(JSON.stringify(makeBaseBackupPayload({ customProviders: [cp] }))),
        /FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS/,
        `settings-backup must reject header "${hdr}"`
      );
    }

    assert.equal(nativeMock.nativeSaveCalls.length, 0, 'native settingsBridge.save must have 0 writes');
    assert.equal(fallbackMock.getWriteCount(), 0, 'fallback storage must have 0 writes');
    assert.equal(fs.existsSync(settingsPath), false, 'config-store must write 0 files on rejected headers');

    // Non-secret custom headers remain accepted, while non-secret protocol headers keep INVALID_CUSTOM_PROVIDER_SPEC
    const safeCp = makeBaseCustomProvider({ headers: { 'X-Custom-Client': 'antigravity', 'Accept-Language': 'ko' } });
    const okSpec = validateCustomProviderSpec(safeCp);
    assert.equal(okSpec.headers['X-Custom-Client'], 'antigravity');
    const badProtoRes = await nativeAdapter.saveSettings({
      customProviders: [makeBaseCustomProvider({ headers: { 'Content-Type': 'text/plain' } })],
    });
    assert.equal(badProtoRes.ok, false);
    assert.equal(badProtoRes.reason, 'INVALID_CUSTOM_PROVIDER_SPEC');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

// ============================================================================
// 2. I-0128 / I-0110 / I-0117: Native settingsBridge read/onChange + local-llm + backup export
// ============================================================================

test('I-0128: native V3 settingsBridge get/onChange Fail-Closed on corrupted snapshots, local-llm rejects dirty runtime config, and backup export leaks 0 secrets/control chars', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0048', async () => {
  const dirtySnapshots = [
    {
      label: 'secret-query + control-char-model + secret-custom-provider',
      data: {
        schemaVersion: 1,
        enabled: true,
        provider: 'local-llm',
        llmConfig: {
          baseUrl: 'http://127.0.0.1:11434?password=DISK_QUERY_SECRET',
          model: 'gemma3\n:4b',
          apiFormat: 'ollama',
          allowRemoteHttps: false,
          timeoutMs: 15000,
        },
        customProviders: [
          makeBaseCustomProvider({
            apiKey: 'DISK_PLAIN_API_KEY',
            headers: { apikey: 'DISK_HEADER_SECRET' },
            bodyTemplate: { text: '{{text}}', password: 'DISK_BODY_PASSWORD' },
          }),
        ],
      },
    },
    {
      label: 'top-level plaintext secret',
      data: { schemaVersion: 1, enabled: true, provider: 'google-translate', apiKey: 'TOP_PLAIN_SECRET' },
    },
    {
      label: 'encoded secret query in llmConfig.baseUrl',
      data: {
        schemaVersion: 1,
        enabled: true,
        provider: 'local-llm',
        llmConfig: { baseUrl: 'http://127.0.0.1:11434?%70assword=ENC_DISK_SEC', model: 'gemma3:4b' },
      },
    },
    {
      label: 'prototype pollution key in disk snapshot',
      data: JSON.parse('{"schemaVersion":1,"enabled":true,"provider":"google-translate","__proto__":{"polluted":1}}'),
    },
  ];

  const env = createHappyDomEnv();
  try {
    // 1) Initial native settingsBridge.get() Fail-Closed
    for (const tc of dirtySnapshots) {
      let fetchCalls = 0;
      const mock = createNativeV3Mock(tc.data);
      const adapter = createHostCapabilityAdapter(mock.v3Ctx);
      const got = adapter.getSettings();
      assert.equal(got.status, 'error', `${tc.label}: getSettings must convert dirty snapshot to error`);
      assert.equal(got.data, null);
      assert.match(String(got.reason), /^SETTINGS_FILE_CORRUPTED:/);

      const tr = createKoTranslator({
        win: env.win,
        doc: env.doc,
        hostCapability: adapter,
        fetchFn: async () => {
          fetchCalls += 1;
          return { ok: true, json: async () => ({}) };
        },
      });
      const st = tr.start();
      const snap = tr.getConfigSnapshot();
      assert.equal(st.enabled, false, `${tc.label}: runtime must Fail-Closed`);
      assert.equal(st.provider, null);
      assert.equal(snap.failClosed, true);
      assert.equal(snap.settingsCorrupted, true);
      assert.equal(fetchCalls, 0);

      const exported = JSON.stringify(buildExportableSettingsPayload(snap));
      for (const secret of ['DISK_QUERY_SECRET', 'DISK_PLAIN_API_KEY', 'DISK_HEADER_SECRET', 'DISK_BODY_PASSWORD', 'gemma3\\n:4b']) {
        assert.equal(exported.includes(secret), false, `exported backup must never leak ${secret}`);
      }
      tr.dispose();
    }

    // 2) Live native settingsBridge.onChange() push Fail-Closed
    const liveMock = createNativeV3Mock({
      schemaVersion: 1,
      enabled: true,
      provider: 'local-llm',
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
    });
    const liveAdapter = createHostCapabilityAdapter(liveMock.v3Ctx);
    const receivedSnaps = [];
    liveAdapter.onSettingsChange((s) => receivedSnaps.push(s));
    const liveTr = createKoTranslator({
      win: env.win,
      doc: env.doc,
      hostCapability: liveAdapter,
      fetchFn: async () => ({ ok: true, json: async () => ({ message: { content: '번역됨' } }) }),
    });
    assert.equal(liveTr.start().enabled, true);

    liveMock.pushSnapshot({ status: 'ok', revision: 2, data: dirtySnapshots[0].data, reason: null });
    assert.equal(receivedSnaps.length, 1);
    assert.equal(receivedSnaps[0].status, 'error');
    assert.match(String(receivedSnaps[0].reason), /^SETTINGS_FILE_CORRUPTED:/);
    assert.equal(liveTr.getStatus().enabled, false);
    assert.equal(liveTr.getConfigSnapshot().failClosed, true);
    liveTr.dispose();

    // 3) Direct local-llm adapter rejects control-char model & secret-query baseUrl with 0 fetch calls
    let llmFetchCount = 0;
    let currentLlmCfg = { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3\n:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 };
    const llmAdapter = createLocalLlmAdapter({
      llmConfigPort: { getLlmConfig: () => currentLlmCfg },
      fetchFn: async () => {
        llmFetchCount += 1;
        return { ok: true, json: async () => ({ message: { content: '번역' } }) };
      },
    });
    await assert.rejects(() => llmAdapter.translate('Hello world'), /INVALID_LLM_MODEL/);
    currentLlmCfg = { baseUrl: 'http://127.0.0.1:11434?%70assword=LLM_QUERY_SEC', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 };
    await assert.rejects(() => llmAdapter.translate('Hello world'), /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/);
    await assert.rejects(() => llmAdapter.translateBatch(['Hello', 'World']), /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/);
    assert.equal(llmFetchCount, 0, 'local-llm must perform 0 fetch calls on control-char model or secret-query baseUrl');

    // 4) Direct buildExportableSettingsPayload with heavily poisoned arbitrary snapshot emits 0 secrets & 0 control chars
    const directExport = buildExportableSettingsPayload({
      enabled: true,
      provider: 'bad\nprovider',
      apiKey: 'DIRECT_TOP_SECRET',
      llmConfig: {
        baseUrl: 'http://127.0.0.1:11434?%70assword=DIRECT_LLM_QUERY_SECRET',
        model: 'gemma3\n:4b',
        apiKey: 'DIRECT_LLM_KEY',
      },
      cloudApiConfig: {
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1?mode=1;token=DIRECT_CLOUD_QUERY_SECRET',
        model: 'gpt-4o\r',
        secret: 'DIRECT_CLOUD_SECRET',
      },
      customProviders: [
        makeBaseCustomProvider({
          id: 'dirty-cp',
          apiKey: 'DIRECT_CP_KEY',
          headers: { apikey: 'DIRECT_CP_HDR_SECRET' },
          bodyTemplate: { text: '{{text}}', password: 'DIRECT_CP_BODY_SECRET' },
          endpointUrl: 'http://127.0.0.1:11434/t?auth[token][0]=DIRECT_CP_URL_SECRET',
        }),
        makeBaseCustomProvider({ id: 'clean-cp' }),
      ],
    });
    const exportJson = JSON.stringify(directExport);
    for (const forbidden of [
      'DIRECT_TOP_SECRET',
      'DIRECT_LLM_QUERY_SECRET',
      'DIRECT_LLM_KEY',
      'DIRECT_CLOUD_QUERY_SECRET',
      'DIRECT_CLOUD_SECRET',
      'DIRECT_CP_KEY',
      'DIRECT_CP_HDR_SECRET',
      'DIRECT_CP_BODY_SECRET',
      'DIRECT_CP_URL_SECRET',
      'gemma3\\n:4b',
      'gpt-4o\\r',
      'bad\\nprovider',
    ]) {
      assert.equal(exportJson.includes(forbidden), false, `buildExportableSettingsPayload leaked: ${forbidden}`);
    }
    assert.equal(directExport.customProviders.length, 1);
    assert.equal(directExport.customProviders[0].id, 'clean-cp');

    // 5) Direct bootstrap settings injection drops invalid customProviders from state.customProviders
    const directTr = createKoTranslator({
      win: env.win,
      doc: env.doc,
      settings: {
        enabled: true,
        provider: 'google-translate',
        customProviders: [
          makeBaseCustomProvider({ id: 'poisoned', apiKey: 'BOOTSTRAP_LEAK_KEY', bodyTemplate: { password: 'BOOTSTRAP_LEAK_BODY' } }),
        ],
      },
      fetchFn: async () => ({ ok: true, json: async () => [[['ok']]] }),
    });
    assert.deepEqual(directTr.getConfigSnapshot().customProviders, []);
    directTr.dispose();
  } finally {
    env.cleanup();
  }
}));

// ============================================================================
// 3. I-0129 / I-0119: Encoded, semicolon, and bracket/array/dot URL secret params across all 6 validators
// ============================================================================

test('I-0129 & I-0119: all 6 settings persistence validators reject percent-encoded, semicolon, and bracket/array URL secret params in O(N) time', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0049', async () => {
  const bypassSuffixes = [
    '?%70assword=PLAIN_SEC',
    '?api%5Fkey=PLAIN_SEC',
    '?%2570assword=DOUBLE_ENC_SEC',
    '?mode=1;password=PLAIN_SEC',
    '?mode=1%3Btoken=PLAIN_SEC',
    '?auth[token][0]=PLAIN_SEC',
    '?token[]=PLAIN_SEC',
    '?auth%5Btoken%5D=PLAIN_SEC',
    '?user.credentials.secret=PLAIN_SEC',
    '#%61ccess_token=FRAG_SEC',
    '?+password+=PLUS_SEC',
    '?%ZZ&%70assword=MALFORMED_PCT_SEC',
  ];

  // Benign query params remain permitted
  assert.equal(hasForbiddenSecretUrlParam('https://api.anthropic.com/v1/models?limit=100&lifecycle[]=active'), false);
  assert.equal(hasForbiddenSecretUrlParam('http://127.0.0.1:11434/v1?keep_alive=5m&mode=fast'), false);

  const nativeMock = createNativeV3Mock();
  const nativeAdapter = createHostCapabilityAdapter(nativeMock.v3Ctx);
  const fallbackMock = createFallbackV3Mock();
  const fallbackAdapter = createHostCapabilityAdapter(fallbackMock.v3Ctx);

  for (const suffix of bypassSuffixes) {
    const localUrl = `http://127.0.0.1:11434/v1${suffix}`;
    const cloudUrl = `https://openrouter.ai/api/v1${suffix}`;

    assert.equal(hasForbiddenSecretUrlParam(localUrl), true, `hasForbiddenSecretUrlParam must detect ${suffix}`);

    // 1) host/config-store.js (llmConfig + customProviders)
    assert.throws(
      () => sanitizeLlmConfig({ baseUrl: localUrl }, undefined, { strict: true }),
      /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/,
      `config-store llmConfig must reject ${suffix}`
    );
    assert.throws(
      () => sanitizeCustomProviders([makeBaseCustomProvider({ endpointUrl: localUrl })], { strict: true }),
      /FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS/,
      `config-store customProviders must reject ${suffix}`
    );

    // 2) src/adapters/antigravity/settings-backup.js
    assert.throws(
      () =>
        parseAndValidateImportedSettingsJson(
          JSON.stringify(
            makeBaseBackupPayload({
              llmConfig: { baseUrl: localUrl, model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
            })
          )
        ),
      /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/,
      `settings-backup llmConfig must reject ${suffix}`
    );
    assert.throws(
      () =>
        parseAndValidateImportedSettingsJson(
          JSON.stringify(makeBaseBackupPayload({ customProviders: [makeBaseCustomProvider({ endpointUrl: localUrl })] }))
        ),
      /FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS/,
      `settings-backup customProviders must reject ${suffix}`
    );

    // 3) src/adapters/translators/custom-provider.js
    assert.throws(
      () => validateCustomProviderSpec(makeBaseCustomProvider({ endpointUrl: localUrl })),
      /FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS|Forbidden secret query/,
      `custom-provider must reject ${suffix}`
    );

    // 4) src/adapters/translators/cloud-api.js
    assert.throws(
      () => validateCloudApiConfig({ preset: 'openai-compat', baseUrl: cloudUrl, model: 'gpt-4o-mini' }),
      /ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN/,
      `cloud-api must reject ${suffix}`
    );

    // 5) src/adapters/antigravity/host-capability-adapter.js (native + fallback)
    const rNativeLlm = await nativeAdapter.saveSettings({ llmConfig: { baseUrl: localUrl } });
    assert.equal(rNativeLlm.ok, false, `native V3 llmConfig must reject ${suffix}`);
    assert.equal(rNativeLlm.reason, 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');

    const rFallbackCloud = await fallbackAdapter.saveSettings({
      cloudApiConfig: { preset: 'openai-compat', baseUrl: cloudUrl, model: 'gpt-4o-mini' },
    });
    assert.equal(rFallbackCloud.ok, false, `fallback V3 cloudApiConfig must reject ${suffix}`);
    assert.equal(rFallbackCloud.reason, 'ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN');

    const rNativeCp = await nativeAdapter.saveSettings({ customProviders: [makeBaseCustomProvider({ endpointUrl: localUrl })] });
    assert.equal(rNativeCp.ok, false, `native V3 customProvider must reject ${suffix}`);
    assert.equal(rNativeCp.reason, 'FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS');
  }

  // 6) src/adapters/antigravity/quick-settings-ui.js modal save rejects encoded secret query
  const env = createHappyDomEnv();
  try {
    const tr = createKoTranslator({
      win: env.win,
      doc: env.doc,
      settings: { enabled: true, provider: 'local-llm' },
      fetchFn: async () => ({ ok: true, json: async () => ({}) }),
    });
    const ui = createQuickSettingsUi({ win: env.win, doc: env.doc, translator: tr });
    tr.start();
    ui.start();
    ui.openModal();
    const handle = ui.getActiveOverlayHandle();
    handle.triggerChange('llmBaseUrl', 'http://127.0.0.1:11434/v1?%70assword=UI_ENC_SECRET');
    handle.triggerAction('save-settings');
    await new Promise((r) => setTimeout(r, 20));
    const feedback = findNodeById(handle.getTree(), 'qs-feedback-alert');
    assert.equal(feedback && feedback.variant, 'danger');
    assert.match(String(feedback && feedback.text || ''), /비밀 쿼리/);
    ui.dispose();
    tr.dispose();
  } finally {
    env.cleanup();
  }

  // 64KB linear-time benchmark across URL validators
  const hugeQuery = `http://127.0.0.1:11434/v1?${'a=1&'.repeat(16000)}%70assword=FINAL_SEC`;
  const t0 = performance.now();
  assert.equal(hasForbiddenSecretUrlParam(hugeQuery), true);
  assert.throws(() => sanitizeLlmConfig({ baseUrl: hugeQuery }, undefined, { strict: true }), /FORBIDDEN_SECRET_QUERY/);
  assert.throws(() => validateCustomProviderSpec(makeBaseCustomProvider({ endpointUrl: hugeQuery })), /FORBIDDEN_SECRET_QUERY/);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 2000, `URL secret validator exceeded O(N) time budget (${elapsed.toFixed(2)}ms)`);
}));

// ============================================================================
// 4. I-0130 / I-0131 / I-0132 / I-0113 / I-0120: secret-redactor comprehensive linear tests
// ============================================================================

test('I-0130, I-0131 & I-0132: secret-redactor prevents multi-field JSON quote resync, masks extended auth schemes/pipe tokens/inner-escaped quotes/unquoted headers, and masks encoded/semicolon/bracket keys in O(N) time', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0050', () => {
  // I-0130: Multi-field JSON error strings are Fail-Closed Zero-Raw-Echo via sanitizeErrorLocal and standard fields redacted
  const multiFieldCases = [
    {
      input: JSON.stringify({ err: 'missing "token"=', password: 'REAL_PASSWORD_12345' }),
      leaks: ['REAL_PASSWORD_12345'],
    },
    {
      input: JSON.stringify({ err: "missing 'token'=", api_key: 'REAL_API_KEY_12345' }),
      leaks: ['REAL_API_KEY_12345'],
    },
    {
      input: "{'err': \"missing 'token'=\", 'password': 'REAL_PASSWORD_67890'}",
      leaks: ['REAL_PASSWORD_67890'],
    },
    {
      input: '{"err":"missing \\"Authorization\\": ","secret":"REAL_SECRET_ABCDE"}',
      leaks: ['REAL_SECRET_ABCDE'],
    },
    {
      input: '{"err":"say \'token\'=\'unterminated","password":"REAL_AFTER_UNTERM_999"}',
      leaks: ['REAL_AFTER_UNTERM_999'],
    },
    {
      input: JSON.stringify({ outer: JSON.stringify({ err: 'missing "token"=', password: 'NESTED_REAL_PASSWORD_555' }) }),
      leaks: ['NESTED_REAL_PASSWORD_555'],
    },
  ];
  for (const tc of multiFieldCases) {
    const out = redactSensitiveText(tc.input);
    for (const leak of tc.leaks) {
      assert.equal(out.includes(leak), false, `I-0130 leaked "${leak}" in output: ${out}`);
    }
    assert.ok(out.includes('[REDACTED]'), `expected [REDACTED] in: ${out}`);
    const sanitized = sanitizeErrorLocal(new Error(tc.input));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
  }

  // I-0131: Standard Bearer/Token/ApiKey/Digest/unquoted headers redacted in O(N); exotic escaped errors blocked Zero-Raw-Echo
  const authAndHeaderCases = [
    { input: 'Bearer 1|sanctumSecretToken987654321', leaks: ['sanctumSecretToken987654321', '1|'] },
    { input: 'Authorization: Bearer 1|sanctumSecretToken987654321', leaks: ['sanctumSecretToken987654321'] },
    { input: 'Authorization: Token djangoSecretToken987654', leaks: ['djangoSecretToken987654'] },
    { input: 'Authorization: ApiKey customApiKeyValue987654', leaks: ['customApiKeyValue987654'] },
    { input: 'apikey: supabase_secret_role_key_999', leaks: ['supabase_secret_role_key_999'] },
    { input: 'token: plain_unquoted_tok_888', leaks: ['plain_unquoted_tok_888'] },
    { input: 'access-token: plain_access_tok_777', leaks: ['plain_access_tok_777'] },
    { input: 'password = plain_pass_666', leaks: ['plain_pass_666'] },
  ];
  for (const tc of authAndHeaderCases) {
    const out = redactSensitiveText(tc.input);
    for (const leak of tc.leaks) {
      assert.equal(out.includes(leak), false, `I-0131 leaked "${leak}" in output: ${out}`);
    }
    assert.ok(out.includes('[REDACTED]'), `expected [REDACTED] in: ${out}`);
  }
  for (const exotic of [
    'Authorization: Digest username="Mufasa", realm="testrealm@host.com", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", uri="/dir/index.html", response="939e7578ed9e3c518a452acee763bce9"',
    'Bearer \\"prefix\\\\\\"INNER_SECRET_999\\"',
    '{\\"password\\": \\"prefix\\\\\\"INNER_JSON_SECRET_999\\"}',
  ]) {
    const sanitized = sanitizeErrorLocal(new Error(exotic));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes('939e7578'), false);
    assert.equal(sanitized.safeSummary.includes('INNER_'), false);
  }

  // I-0132: Semicolon (;/%3B) query redaction + structural URL policy detector (100% preserved) + Fail-Closed error sanitization
  for (const tc of [
    { input: 'https://h/x?mode=fast;password=SEMI_SECRET_123', leaks: ['SEMI_SECRET_123'] },
    { input: 'https://h/x?mode=fast%3Btoken=PCT_SEMI_SECRET_123', leaks: ['PCT_SEMI_SECRET_123'] },
  ]) {
    const out = redactSensitiveText(tc.input);
    for (const leak of tc.leaks) {
      assert.equal(out.includes(leak), false, `I-0132 leaked "${leak}" in output: ${out}`);
    }
    assert.ok(out.includes('[REDACTED]'), `expected [REDACTED] in: ${out}`);
  }
  for (const policyUrl of [
    'https://h/x?%70assword=PCT_NAME_SECRET_123',
    'https://h/x?api%5Fkey=PCT_UNDERSCORE_SECRET_123',
    'https://h/x?auth[token][0]=BRACKET_SECRET_123',
    'https://h/x?auth%5Bpassword%5D=PCT_BRACKET_SECRET_123',
    'https://h/x?api_key[]=ARRAY_SECRET_123',
  ]) {
    assert.equal(hasForbiddenSecretUrlParam(policyUrl), true, `URL policy validator must still block: ${policyUrl}`);
    const sanitized = sanitizeErrorLocal(new Error(policyUrl));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes('SECRET_123'), false);
  }

  // 64KB O(N) adversarial benchmark
  const adversarial64k = [
    '?'.repeat(65536),
    ';'.repeat(65536),
    '%3B'.repeat(21845),
    '&a=1'.repeat(16384),
    `{"token":${'\\'.repeat(65000)}"x"}`,
    `Bearer ${' '.repeat(65000)}@`,
    `Authorization: Digest ${'a="1", '.repeat(9000)}response="END_SEC"`,
    '""'.repeat(32768),
  ];
  for (const sample of adversarial64k) {
    const t0 = performance.now();
    redactSensitiveText(sample);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 2000, `secret-redactor exceeded O(N) 64KB budget (${elapsed.toFixed(2)}ms)`);
  }
}));

// ============================================================================
// 5. I-0133 / I-0118: host/addon-registry resolveConfinedScript ancestor NTFS junction & mixed-slash UNC
// ============================================================================

function symlinkDirPortable(target, linkPath) {
  try {
    fs.symlinkSync(target, linkPath, 'dir');
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
      fs.symlinkSync(target, linkPath, 'junction');
    } else {
      throw err;
    }
  }
}

test('I-0133 & I-0118: resolveConfinedScript blocks ancestor directory NTFS junction/symlink above PLUGINS_ROOT_DIR and mixed-slash UNC paths', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0051', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-i0133-'));
  const realConfig = path.join(tmpBase, 'real-config');
  const junctionConfig = path.join(tmpBase, 'junction-config');
  const realPluginSrc = path.join(realConfig, 'plugins', 'ko-thought-translator', 'src');
  const srcManifest = loadSourceAddonManifest(path.join(REPO_ROOT, 'addon-manifest.v4.json'));

  try {
    fs.mkdirSync(realPluginSrc, { recursive: true });
    fs.writeFileSync(path.join(realPluginSrc, 'index.js'), '// outside target\n', 'utf8');
    symlinkDirPortable(realConfig, junctionConfig);

    const ancestorJunctionPluginsRoot = path.join(junctionConfig, 'plugins');

    // 1) Ancestor NTFS junction above PLUGINS_ROOT_DIR MUST fail closed
    const valRes = validateAddonManifestContract(srcManifest, ancestorJunctionPluginsRoot, { checkFilesExist: true });
    assert.equal(valRes.ok, false, 'validateAddonManifestContract must reject ancestor junction above PLUGINS_ROOT_DIR');
    assert.equal(valRes.reason, 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE');

    // 2) registerAddonManifest with ancestor junction PLUGINS_ROOT_DIR fails closed
    const addonsDir = path.join(tmpBase, 'addons.d');
    const lockPath = path.join(tmpBase, 'addons.lock');
    const regRes = registerAddonManifest({
      SOURCE_MANIFEST_PATH: path.join(REPO_ROOT, 'addon-manifest.v4.json'),
      PLUGINS_ROOT_DIR: ancestorJunctionPluginsRoot,
      ADDONS_DIR: addonsDir,
      MANIFEST_PATH: path.join(addonsDir, 'ko-thought-translator.json'),
      ADDONS_LOCK_PATH: lockPath,
    });
    assert.equal(regRes.ok, false);
    assert.equal(regRes.reason, 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE');

    // 3) buildStatusReport with ancestor junction PLUGINS_ROOT_DIR reports manifestRegistered: false
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.writeFileSync(path.join(addonsDir, 'ko-thought-translator.json'), JSON.stringify(srcManifest), 'utf8');
    const status = buildStatusReport({
      PLUGINS_ROOT_DIR: ancestorJunctionPluginsRoot,
      ADDONS_DIR: addonsDir,
      MANIFEST_PATH: path.join(addonsDir, 'ko-thought-translator.json'),
      CONFIG_JSON_PATH: path.join(tmpBase, 'config.json'),
      SETTINGS_PATH: path.join(tmpBase, 'settings.json'),
      LOADER_SCRIPT_PATH: path.join(tmpBase, 'missing-loader.js'),
    });
    assert.equal(status.manifestRegistered, false);
    assert.equal(status.manifestValidation.reason, 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE');

    // 4) Mixed-slash UNC, standard UNC, Win32 device path, and reserved device names rejected BEFORE fs access
    for (const unsafeRoot of [
      '\\/evil-host/share/plugins',
      '/\\evil-host\\share\\plugins',
      '\\\\evil-host\\share\\plugins',
      '//evil-host/share/plugins',
      '\\\\.\\C:\\plugins',
      '\\\\?\\C:\\plugins',
      'file:///C:/plugins',
      'C:relative-plugins',
      path.join(tmpBase, 'CON', 'plugins'),
    ]) {
      const uncRes = validateAddonManifestContract(srcManifest, unsafeRoot, { checkFilesExist: false });
      assert.equal(uncRes.ok, false, `must reject unsafe pluginsRootDir "${unsafeRoot}"`);
      assert.equal(uncRes.reason, 'ERR_PLUGIN_DIR_ESCAPES_ROOT');
    }

    // 5) Mixed-slash UNC in bundle paths rejected
    for (const unsafeEntry of ['\\/evil/share/a.js', '/\\evil\\share\\a.js', 'CON.js', 'foo. ']) {
      const scriptRes = validateAddonManifestContract(
        { ...srcManifest, entry: { rendererBundle: { rootDir: 'src', entryFile: unsafeEntry, format: 'cjs' } } },
        path.join(realConfig, 'plugins'),
        { checkFilesExist: false }
      );
      assert.equal(scriptRes.ok, false, `must reject unsafe rendererBundle.entryFile "${unsafeEntry}"`);
    }
  } finally {
    try {
      fs.unlinkSync(junctionConfig);
    } catch (_err) {}
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}));

// ============================================================================
// 6. I-0134 / I-0123: prepareStrictV3SettingsWrite rejects empty/whitespace provider
// ============================================================================

test('I-0134 & I-0123: saveSettings rejects empty or whitespace-only provider across native and fallback V3 bridges (legacy V2 rejected fail-closed)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0052', async () => {
  const nativeMock = createNativeV3Mock();
  const nativeAdapter = createHostCapabilityAdapter(nativeMock.v3Ctx);
  const fallbackMock = createFallbackV3Mock();
  const fallbackAdapter = createHostCapabilityAdapter(fallbackMock.v3Ctx);
  const v2Adapter = createHostCapabilityAdapter({
    getSettings: () => ({ status: 'ok', data: { enabled: true, provider: 'google-translate' } }),
    saveSettings: async () => ({ ok: true }),
  });
  assert.equal(v2Adapter, null, 'v5.0.0 must reject legacy V2 handles fail-closed');

  for (const blankProvider of ['', '   ', '\t\n']) {
    const r1 = await nativeAdapter.saveSettings({ provider: blankProvider });
    assert.equal(r1.ok, false);
    assert.equal(r1.reason, 'INVALID_PROVIDER_ID');

    const r2 = await fallbackAdapter.saveSettings({ provider: blankProvider });
    assert.equal(r2.ok, false);
    assert.equal(r2.reason, 'INVALID_PROVIDER_ID');
  }
  assert.equal(nativeMock.nativeSaveCalls.length, 0);
  assert.equal(fallbackMock.getWriteCount(), 0);
}));

// ============================================================================
// 7. I-0135: scripts/build.js zero existsSync + Fail-Closed NTFS junction & dangling link protection
// ============================================================================

test('I-0135: all production JS files have 0 fs.existsSync calls and scripts/build.js blocks dist NTFS junction & dangling link escapes', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0053', () => {
  // 1) Repository-wide production existsSync static scan = 0
  function collectProdJs(dir, out = []) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) collectProdJs(p, out);
      else if (ent.isFile() && ent.name.endsWith('.js')) out.push(p);
    }
    return out;
  }
  const prodFiles = [
    ...collectProdJs(path.join(REPO_ROOT, 'src')),
    ...collectProdJs(path.join(REPO_ROOT, 'host')),
    ...collectProdJs(path.join(REPO_ROOT, 'scripts')),
  ];
  for (const file of prodFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file).replaceAll('\\', '/');
    assert.equal(/\bfs\.existsSync\s*\(/.test(src), false, `Forbidden fs.existsSync call found in ${rel}`);
  }

  // 2) Windows/POSIX real NTFS junction src directory & dangling link manifest fail closed
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-i0135-'));
  const outsideDir = path.join(tmpBase, 'outside-victim');
  const outsideVictimFile = path.join(outsideDir, 'index.js');
  const fakeRepo = path.join(tmpBase, 'fake-repo');
  const srcJunction = path.join(fakeRepo, 'src');
  const danglingRepo = path.join(tmpBase, 'dangling-repo');
  const danglingManifestFile = path.join(danglingRepo, MANIFEST_REL_PATH);

  try {
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(outsideVictimFile, '// VICTIM_SENTINEL_UNTOUCHED\n', 'utf8');
    fs.mkdirSync(fakeRepo, { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, MANIFEST_REL_PATH), path.join(fakeRepo, MANIFEST_REL_PATH));
    symlinkDirPortable(outsideDir, srcJunction);

    assert.throws(
      () => buildBundle({ checkOnly: false, repoRoot: fakeRepo }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/,
      'buildBundle write must reject NTFS junction src directory'
    );
    assert.throws(
      () => buildBundle({ checkOnly: true, repoRoot: fakeRepo }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/,
      'buildBundle --check must reject NTFS junction src directory'
    );
    assert.equal(
      fs.readFileSync(outsideVictimFile, 'utf8'),
      '// VICTIM_SENTINEL_UNTOUCHED\n',
      'outside victim file must remain untouched'
    );

    // Dangling junction at addon-manifest.v4.json itself
    fs.mkdirSync(danglingRepo, { recursive: true });
    const goneTarget = path.join(tmpBase, 'gone-target');
    fs.mkdirSync(goneTarget, { recursive: true });
    symlinkDirPortable(goneTarget, danglingManifestFile);
    fs.rmdirSync(goneTarget);

    assert.throws(
      () => buildBundle({ checkOnly: false, repoRoot: danglingRepo }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/,
      'buildBundle write must reject dangling link at addon-manifest.v4.json'
    );
    assert.throws(
      () => buildBundle({ checkOnly: true, repoRoot: danglingRepo }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/,
      'buildBundle --check must reject dangling link at addon-manifest.v4.json'
    );
  } finally {
    for (const lnk of [srcJunction, danglingManifestFile]) {
      try {
        fs.unlinkSync(lnk);
      } catch (_err) {}
    }
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}));

// ============================================================================
// 8. I-0136 / I-0137 / I-0126: CI workflow hygiene triggers + dynamic all-module detection + public docs scan
// ============================================================================

test('I-0136 & I-0137: ci.yml enforces pull_request edited & push hygiene gates and check-public-text-hygiene catches all production JS modules, unprefixed file:line, and public docs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0054', (t) => {
  const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ciYml, /pull_request:\s*\r?\n\s*types:\s*\[opened,\s*synchronize,\s*reopened,\s*edited\]/);
  assert.match(ciYml, /github\.event_name == 'push'/);
  assert.match(ciYml, /PUSH_BEFORE_SHA:\s*\$\{\{\s*github\.event\.before\s*\}\}/);
  assert.match(ciYml, /PUSH_AFTER_SHA:\s*\$\{\{\s*github\.sha\s*\}\}/);
  assert.match(ciYml, /--before-sha "\$PUSH_BEFORE_SHA" --after-sha "\$PUSH_AFTER_SHA"/);

  // Verify no ${{ ... }} interpolation inside run: lines
  for (const line of ciYml.split(/\r?\n/)) {
    if (/^\s*run:/.test(line)) {
      assert.equal(line.includes('${{'), false, `CI run line must not interpolate expressions directly: ${line}`);
    }
  }

  // Package script includes --public-docs
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['hygiene:check'], /--release-notes/);
  assert.match(pkg.scripts['hygiene:check'], /--public-docs/);

  // I-0137: Every single production JS file under src/, host/, scripts/ MUST be detected (0 missed)
  const stems = collectProductionJsModuleStems(REPO_ROOT);
  assert.ok(stems.length >= 30, `expected >= 30 production JS stems, got ${stems.length}`);
  for (const stem of stems) {
    const vFile = scanPublicText(`fix: harden ${stem}.js`, { kind: 'commit' });
    assert.ok(vFile.length > 0, `hygiene checker missed production module filename "${stem}.js"`);

    const vLine = scanPublicText(`fix: bypass in ${stem}.js:42`, { kind: 'commit' });
    assert.ok(vLine.length > 0, `hygiene checker missed "${stem}.js:42"`);
  }

  // Exact adversarial probe from I-0137
  const probeViolations = scanPublicText('fix: bypass in bootstrap.js:708 and cli.js:117 via sanitizeBodyTemplate', {
    kind: 'commit',
  });
  const matchedTokens = new Set(probeViolations.map((v) => v.match));
  assert.ok(matchedTokens.has('bootstrap.js:708'));
  assert.ok(matchedTokens.has('cli.js:117'));
  assert.ok(matchedTokens.has('sanitizeBodyTemplate'));

  // Push SHA validation & zero-SHA branch scan
  assert.throws(() => assertSafeCommitSha('--bad'), /ERR_INVALID_COMMIT_SHA/);
  assert.throws(() => assertSafeCommitSha('not-a-sha'), /ERR_INVALID_COMMIT_SHA/);
  const headRes = runHygieneCheck({ releaseNotes: true, publicDocs: true }, { repoRoot: REPO_ROOT });
  assert.equal(headRes.ok, true, `repo hygiene:check failed: ${JSON.stringify(headRes.violations)}`);
  assert.ok(headRes.scanned >= 50);

  // Public docs scanner catches leaked internal ID in README.md in isolated repo
  const tmpDocRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-i0136-docs-'));
  try {
    fs.writeFileSync(path.join(tmpDocRepo, 'README.md'), '# Guide\nFixes I-0136 leak.\n', 'utf8');
    const badDocs = scanPublicDocs(tmpDocRepo);
    assert.ok(badDocs.violations.some((v) => v.rule === 'internal-audit-id' && v.match === 'I-0136'));
  } finally {
    fs.rmSync(tmpDocRepo, { recursive: true, force: true });
  }

  // Zero-SHA push scan against an isolated temp git repo works cleanly without depending on REPO_ROOT/.git
  const ranGit = withIsolatedCleanGitRepo((tmpGitDir, gitHead) => {
    const pushZeroRes = scanPushRange('0000000000000000000000000000000000000000', gitHead, { cwd: tmpGitDir });
    assert.ok(pushZeroRes.scanned >= 1);
    assert.equal(pushZeroRes.violations.length, 0);
  });
  if (!ranGit) t.skip('git binary not available in PATH');
}));

// ============================================================================
// 9. I-0138: docs/guides/translation-engines.md fix + ALL public docs error codes emitted by source
// ============================================================================

test('I-0138: docs/guides/translation-engines.md uses ERR_CLOUD_API_PRESET_HOST_MISMATCH and all error codes in README/docs exist as emitted codes in source', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0055', () => {
  const guideDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'guides', 'translation-engines.md'), 'utf8');
  assert.equal(guideDoc.includes('ERR_CLOUD_API_HOST_MISMATCH'), false);
  assert.equal(guideDoc.includes('ERR_CLOUD_API_PRESET_HOST_MISMATCH'), true);

  // Collect codes ACTUALLY EMITTED (thrown/returned/assigned as reason or error, NOT merely compared via ===)
  function collectProdFiles(dir, out = []) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) collectProdFiles(p, out);
      else if (ent.isFile() && ent.name.endsWith('.js')) out.push(p);
    }
    return out;
  }

  const emittedCodes = new Set([
    // Extenra host-emitted contract codes referenced in plugin docs & error formatters
    'ERR_SECRET_NOT_FOUND',
    'ERR_SECRETS_NOT_DECLARED',
    'ERR_NET_HOST_NOT_ALLOWED',
    'ERR_NET_LOOPBACK_NOT_ALLOWED',
  ]);
  const codePattern =
    /(?:throw\s+new\s+\w*Error\s*\(\s*['"`]|(?:reason|error)\s*:\s*['"`]|return\s+['"`]|(?:assertNoForbiddenSecretFields(?:Deep)?|assertNoForbiddenSecretKeys(?:Deep)?)\([^,]+,\s*['"`])((?:ERR_|FORBIDDEN_SECRET_|INVALID_|UNSUPPORTED_|SETTINGS_|TOO_MANY_|DUPLICATE_|MISSING_PROVIDER_ID|SOURCE_MANIFEST_UNREADABLE|MANIFEST_NOT_FOUND)[A-Z0-9_]*)/g;
  const ternaryReturnPattern = /\?\s*['"`]((?:ERR_|FORBIDDEN_SECRET_|INVALID_|UNSUPPORTED_|SETTINGS_|TOO_MANY_|DUPLICATE_)[A-Z0-9_]+)['"`]\s*:\s*['"`]((?:ERR_|FORBIDDEN_SECRET_|INVALID_|UNSUPPORTED_|SETTINGS_|TOO_MANY_|DUPLICATE_)[A-Z0-9_]+)['"`]/g;
  const fallbackOrPattern = /\|\|\s*['"`]((?:ERR_|FORBIDDEN_SECRET_|INVALID_|UNSUPPORTED_|SETTINGS_|TOO_MANY_|DUPLICATE_|MANIFEST_NOT_FOUND)[A-Z0-9_]*)['"`]/g;

  for (const file of [
    ...collectProdFiles(path.join(REPO_ROOT, 'src')),
    ...collectProdFiles(path.join(REPO_ROOT, 'host')),
    ...collectProdFiles(path.join(REPO_ROOT, 'scripts')),
  ]) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(codePattern)) {
      emittedCodes.add(m[1]);
    }
    for (const m of src.matchAll(ternaryReturnPattern)) {
      emittedCodes.add(m[1]);
      emittedCodes.add(m[2]);
    }
    for (const m of src.matchAll(fallbackOrPattern)) {
      emittedCodes.add(m[1]);
    }
  }
  // mapSettingsFsError rewrites ERR_RELEASE_* -> ERR_SETTINGS_*
  for (const c of Array.from(emittedCodes)) {
    if (c.startsWith('ERR_RELEASE_')) {
      emittedCodes.add(c.replace(/^ERR_RELEASE_/, 'ERR_SETTINGS_'));
    }
  }

  // Ensure bogus ERR_CLOUD_API_HOST_MISMATCH is NOT in emittedCodes
  assert.equal(emittedCodes.has('ERR_CLOUD_API_HOST_MISMATCH'), false);

  function collectMdFiles(dir, out = []) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) collectMdFiles(p, out);
      else if (ent.isFile() && ent.name.endsWith('.md')) out.push(p);
    }
    return out;
  }

  const publicDocs = [
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'SECURITY.md'),
    ...collectMdFiles(path.join(REPO_ROOT, 'docs')).filter((f) => !/RELEASE_NOTES_v/.test(f)),
  ];
  const docCodeRe =
    /`((?:ERR_|FORBIDDEN_SECRET_|INVALID_|UNSUPPORTED_|SETTINGS_|TOO_MANY_|DUPLICATE_|MISSING_PROVIDER_ID|SOURCE_MANIFEST_UNREADABLE|MANIFEST_NOT_FOUND)[A-Z0-9_]*)`/g;
  const bogusDocCodes = [];
  for (const mdPath of publicDocs) {
    const rel = path.relative(REPO_ROOT, mdPath).replaceAll('\\', '/');
    const txt = fs.readFileSync(mdPath, 'utf8');
    for (const m of txt.matchAll(docCodeRe)) {
      const code = m[1];
      if (!emittedCodes.has(code)) {
        bogusDocCodes.push(`${rel}:${code}`);
      }
    }
  }
  assert.deepEqual(bogusDocCodes, [], `Documented error codes not emitted by source: ${bogusDocCodes.join(', ')}`);
}));

// ============================================================================
// 10. I-0139: docs/reference/cli.md 1:1 parity with package.json scripts & hygiene CLI flags
// ============================================================================

test('I-0139: docs/reference/cli.md documents every npm script in package.json and every CLI flag of check-public-text-hygiene.js', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0056', () => {
  const cliDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'reference', 'cli.md'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

  const missingScripts = [];
  for (const scriptName of Object.keys(pkg.scripts)) {
    const documented =
      cliDoc.includes(`\`npm run ${scriptName}\``) ||
      (scriptName === 'test' && cliDoc.includes('`npm test`')) ||
      cliDoc.includes(`\`${scriptName}\``);
    if (!documented) {
      missingScripts.push(scriptName);
    }
  }
  assert.deepEqual(missingScripts, [], `package.json scripts missing in docs/reference/cli.md: ${missingScripts.join(', ')}`);

  const hygieneSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'check-public-text-hygiene.js'), 'utf8');
  const parseIdx = hygieneSrc.indexOf('function parseCliArgs');
  const parseEnd = hygieneSrc.indexOf('\nfunction ', parseIdx + 10);
  const parseSlice = hygieneSrc.slice(parseIdx, parseEnd);
  const missingFlags = [];
  for (const m of parseSlice.matchAll(/arg === '(--[a-z-]+)'/g)) {
    const flag = m[1];
    if (!cliDoc.includes(`\`${flag}`)) {
      missingFlags.push(flag);
    }
  }
  assert.deepEqual(missingFlags, [], `check-public-text-hygiene.js CLI flags missing in docs/reference/cli.md: ${missingFlags.join(', ')}`);
}));

// ============================================================================
// 11. I-0141: host/config-store.js in-memory proto-key rejection (0-write)
// ============================================================================

test('I-0141: host/config-store.js saveTranslatorSettings and sanitizeCustomProviders(strict:true) reject __proto__/constructor/prototype keys with ERR_UNSAFE_JSON_PROTO_KEY (0-write)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0057', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-i0141-'));
  const settingsPath = path.join(tmpDir, 'ko_translator_settings.json');
  const lockPath = path.join(tmpDir, 'ko_translator_settings.lock');
  const overrides = { SETTINGS_PATH: settingsPath, SETTINGS_LOCK_PATH: lockPath };

  try {
    const protoPatches = [
      JSON.parse('{"enabled":true,"__proto__":{"polluted":1}}'),
      { enabled: true, constructor: { prototype: { polluted: 1 } } },
      { enabled: true, prototype: { polluted: 1 } },
      { llmConfig: JSON.parse('{"model":"gemma3:4b","__proto__":{"x":1}}') },
      { cloudApiConfig: JSON.parse('{"preset":"openai","prototype":{"x":1}}') },
      {
        customProviders: [
          JSON.parse(
            '{"id":"cp-proto","endpointUrl":"http://127.0.0.1:11434/t","bodyTemplate":{"nested":{"__proto__":{"x":1}}},"responsePath":"a"}'
          ),
        ],
      },
      {
        customProviders: [
          JSON.parse(
            '{"id":"cp-ctor","endpointUrl":"http://127.0.0.1:11434/t","bodyTemplate":{"constructor":{"x":1}},"responsePath":"a"}'
          ),
        ],
      },
    ];

    for (const patch of protoPatches) {
      assert.throws(
        () => saveTranslatorSettings(patch, overrides),
        /ERR_UNSAFE_JSON_PROTO_KEY/,
        'saveTranslatorSettings must reject in-memory prototype pollution keys'
      );
    }
    assert.equal(fs.existsSync(settingsPath), false, '0-write invariant: settings file must not be created');

    const cpWithProto = JSON.parse(
      '[{"id":"cp-proto","endpointUrl":"http://127.0.0.1:11434/t","bodyTemplate":{"__proto__":{"x":1}},"responsePath":"a"}]'
    );
    const cpWithPrototype = JSON.parse(
      '[{"id":"cp-p","endpointUrl":"http://127.0.0.1:11434/t","bodyTemplate":{"prototype":{"x":1}},"responsePath":"a"}]'
    );
    assert.throws(() => sanitizeCustomProviders(cpWithProto, { strict: true }), /ERR_UNSAFE_JSON_PROTO_KEY/);
    assert.throws(() => sanitizeCustomProviders(cpWithPrototype, { strict: true }), /ERR_UNSAFE_JSON_PROTO_KEY/);
    assert.deepEqual(sanitizeCustomProviders(cpWithProto, { strict: false }), []);

    // NB-1: saveTranslatorSettings rejects blank provider & invalid schemaVersion
    assert.throws(() => saveTranslatorSettings({ provider: '   ' }, overrides), /INVALID_PROVIDER_ID/);
    assert.throws(() => saveTranslatorSettings({ schemaVersion: 999 }, overrides), /UNSUPPORTED_SETTINGS_SCHEMA_VERSION/);
    assert.equal(fs.existsSync(settingsPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

// ============================================================================
// 12. Adversarial Review Hardening (B-1..B-9 & NB-1..NB-7): matrix ;/%3B, %3D,
//     mixed quotes, multi-cookie, Digest-in-JSON, V2 read guard, allowRemoteHttps
//     strict boolean, hyphenated bodyTemplate secrets, cycle/DAG DoS, force-push & CLI args
// ============================================================================

test('Adversarial hardening: path matrix ;/%3B, %3D/%26 redaction, mixed quotes, Cookie/Digest/x-apikey/token chars, V2 read guard, strict allowRemoteHttps, hyphenated secrets, DAG/cycle safety, and hygiene CLI', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0058', async (t) => {
  // B-1 & B-2: Matrix semicolon / %3B before ? or without ?, plus %3D and %26 symmetry
  const matrixAndPctUrls = [
    'https://openrouter.ai/api/v1;api_key=SEMI_PATH_SEC',
    'http://127.0.0.1:11434/v1;api%5Fkey=SEMI_ENC_SEC',
    'http://127.0.0.1:11434/v1%3Btoken=PCT_SEMI_PATH_SEC',
    'http://127.0.0.1:11434/v1;password=BEFORE_Q_SEC?mode=fast',
    'http://127.0.0.1:11434/v1?api_key%3DPCT_EQ_SEC',
    'http://127.0.0.1:11434/v1?mode=1&token%3dPCT_EQ_LOWER&bar=2',
    'http://127.0.0.1:11434/v1?a=1%26password=PCT_AMP_SEC',
    'http://127.0.0.1:11434/v1?x-apikey=XAPIKEY_QUERY_SEC',
  ];
  for (const url of matrixAndPctUrls) {
    assert.equal(hasForbiddenSecretUrlParam(url), true, `hasForbiddenSecretUrlParam missed: ${url}`);
    const red = redactSensitiveText(url);
    assert.equal(red.includes('SEC') || red.includes('PCT_EQ_LOWER'), false, `redactSensitiveText leaked: ${url} -> ${red}`);
    assert.ok(red.includes('[REDACTED]'));
  }
  // Ensure ?mode=fast survives after path matrix secret redaction
  assert.equal(
    redactSensitiveText('http://127.0.0.1:11434/v1;password=BEFORE_Q_SEC?mode=fast'),
    'http://127.0.0.1:11434/v1;password=[REDACTED]?mode=fast'
  );

  // B-3 & NB-3: Mixed quotes, quotes inside single-quoted secret, pretty-printed JSON, Cookie/headers, and Zero-Raw-Echo on exotic nested payloads
  const quoteAndAuthProbes = [
    { input: '{"apiKey": \'MIXED_SECRET_1\'}', leaks: ['MIXED_SECRET_1'] },
    { input: "{'apiKey': \"MIXED_SECRET_2\"}", leaks: ['MIXED_SECRET_2'] },
    { input: '{"x-api-key": \'MIXED_SECRET_3\'}', leaks: ['MIXED_SECRET_3'] },
    { input: "{'password': 'my\"SECRET_AFTER_DQ'}", leaks: ['SECRET_AFTER_DQ'] },
    { input: '{"apiKey":\n  "NEWLINE_JSON_SECRET_999"}', leaks: ['NEWLINE_JSON_SECRET_999'] },
    { input: 'Cookie: theme=dark; session_id=COOKIE_LEAK_999', leaks: ['COOKIE_LEAK_999', 'theme=dark'] },
    { input: 'x-token: XTOKEN_LEAK_999 | x-key: XKEY_LEAK_999 | x-password: XPASS_LEAK_999 | x-apikey: XAPIKEY_999', leaks: ['XTOKEN_LEAK_999', 'XKEY_LEAK_999', 'XPASS_LEAK_999', 'XAPIKEY_999'] },
    { input: 'Authorization: Bearer tok%2FSECRET999 and Bearer tok$SECRET888!abc and password: p@ssw0rd!SECRET777', leaks: ['SECRET999', 'SECRET888', 'SECRET777'] },
    { input: 'error-sk-1234567890abcdef', leaks: ['1234567890abcdef'] },
  ];
  for (const tc of quoteAndAuthProbes) {
    const out = redactSensitiveText(tc.input);
    for (const leak of tc.leaks) {
      assert.equal(out.includes(leak), false, `leaked "${leak}" in: ${out}`);
    }
  }
  // Exotic unclosed nested quote resync & JSON-escaped Digest error payloads are blocked with Zero-Raw-Echo by sanitizeErrorLocal
  for (const exotic of [
    '{\'err\': \'say "token": "abc\', "password": "RESYNC_LEAK_999"}',
    JSON.stringify({
      err: 'Authorization: Digest username="alice", response="DIGEST_IN_JSON_999"',
      next: 'keep_me',
      password: 'AFTER_DIGEST_PASS_777',
    }),
  ]) {
    const sanitized = sanitizeErrorLocal(new Error(exotic));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes('RESYNC_LEAK_999'), false);
    assert.equal(sanitized.safeSummary.includes('DIGEST_IN_JSON_999'), false);
    assert.equal(sanitized.safeSummary.includes('AFTER_DIGEST_PASS_777'), false);
  }

  // B-5: Pure V3 settingsBridge get & onChange reject dirty snapshots Fail-Closed; legacy V2 handle is rejected as null
  let v3Push = null;
  const dirtyV3Adapter = createHostCapabilityAdapter({
    apiVersion: 3,
    env: { surface: 'desktop', hostVersion: '5.0.0', capabilities: { hasSettingsBridge: true } },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { onDispose() {} },
    settingsBridge: {
      get: () => ({
        status: 'ok',
        data: { schemaVersion: 1, enabled: true, provider: 'local-llm', apiKey: 'V3_DIRTY_SECRET' },
      }),
      onChange: (cb) => {
        v3Push = cb;
        return () => {};
      },
      save: async () => ({ ok: true }),
    },
  });
  const dirtyInitial = dirtyV3Adapter.getSettings();
  assert.equal(dirtyInitial.status, 'error');
  assert.match(String(dirtyInitial.reason), /^SETTINGS_FILE_CORRUPTED:/);
  const dirtyReceived = [];
  dirtyV3Adapter.onSettingsChange((s) => dirtyReceived.push(s));
  v3Push({ status: 'ok', data: { enabled: true, provider: 'local-llm', llmConfig: { model: 'gemma3\n:4b' } } });
  assert.equal(dirtyReceived[0].status, 'error');
  assert.match(String(dirtyReceived[0].reason), /^SETTINGS_FILE_CORRUPTED:/);
  assert.equal(
    createHostCapabilityAdapter({
      getSettings: () => ({ status: 'ok', data: { enabled: true } }),
      saveSettings: async () => ({ ok: true }),
    }),
    null,
    'v5.0.0 must reject legacy V2 handles fail-closed'
  );

  // B-6: allowRemoteHttps: "false" MUST NOT be coerced to true
  const remoteStringBoolCp = makeBaseCustomProvider({
    endpointUrl: 'https://api.example.com/translate',
    allowRemoteHttps: 'false',
  });
  assert.throws(() => validateCustomProviderSpec(remoteStringBoolCp), /allowRemoteHttps must be a boolean/);
  const nativeMock = createNativeV3Mock();
  const nativeAdapter = createHostCapabilityAdapter(nativeMock.v3Ctx);
  const resBoolStr = await nativeAdapter.saveSettings({ customProviders: [remoteStringBoolCp] });
  assert.equal(resBoolStr.ok, false);
  assert.equal(resBoolStr.reason, 'INVALID_ALLOW_REMOTE_HTTPS');
  assert.throws(() => sanitizeCustomProviders([remoteStringBoolCp], { strict: true }), /INVALID_ALLOW_REMOTE_HTTPS/);
  assert.equal(buildExportableSettingsPayload({ customProviders: [remoteStringBoolCp] }).customProviders.length, 0);

  // B-7: Hyphenated secret keys in bodyTemplate & headers ('api-key', 'access-token', 'x-apikey') rejected everywhere
  const hyphenBodyCp = makeBaseCustomProvider({
    bodyTemplate: { text: '{{text}}', 'api-key': 'HYPHEN_BODY_SECRET' },
  });
  assert.throws(() => validateCustomProviderSpec(hyphenBodyCp), /FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY/);
  const resHyphenBody = await nativeAdapter.saveSettings({ customProviders: [hyphenBodyCp] });
  assert.equal(resHyphenBody.ok, false);
  assert.equal(resHyphenBody.reason, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY');
  assert.equal(
    JSON.stringify(buildExportableSettingsPayload({ customProviders: [hyphenBodyCp] })).includes('HYPHEN_BODY_SECRET'),
    false
  );
  assert.throws(
    () => validateCustomProviderSpec(makeBaseCustomProvider({ headers: { 'x-apikey': 'XAPIKEY_HDR' } })),
    /FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS/
  );

  // B-8: Circular object & 24-level diamond DAG complete in O(nodes) without crash or freeze
  const circular = { id: 'cyc' };
  circular.self = circular;
  assert.doesNotThrow(() => buildExportableSettingsPayload({ customProviders: [circular] }));
  let dag = { leaf: 1 };
  for (let i = 0; i < 24; i += 1) {
    dag = { a: dag, b: dag };
  }
  const tDag = performance.now();
  const resDag = await nativeAdapter.saveSettings({ llmConfig: dag });
  assert.equal(resDag.ok, true);
  assert.ok(performance.now() - tDag < 100, 'diamond DAG validation must remain linear via WeakSet');

  // B-9 & NB-4: Hygiene CLI rejects invalid/empty args, handles unreachable force-push beforeSha, and catches mixed-case module names
  assert.throws(() => parseCliArgs(['--before-sha', '', '--after-sha', 'a'.repeat(40)]), /ERR_INVALID_CLI_ARG/);
  assert.throws(() => parseCliArgs(['--before-sha', 'a'.repeat(40)]), /ERR_INCOMPLETE_PUSH_SHA_PAIR/);
  assert.throws(() => parseCliArgs(['--kind', 'bogus']), /ERR_INVALID_HYGIENE_KIND/);
  assert.throws(() => parseCliArgs(['--unknown-flag']), /ERR_UNKNOWN_CLI_ARG/);
  assert.ok(scanPublicText('fix: Secret-Redactor.js and BOOTSTRAP.js', { kind: 'commit' }).length >= 2);
  const ranGit = withIsolatedCleanGitRepo((tmpGitDir, gitHead) => {
    const forcePushRes = scanPushRange('f'.repeat(40), gitHead, { cwd: tmpGitDir });
    assert.ok(forcePushRes.scanned >= 1);
    assert.equal(forcePushRes.violations.length, 0);
  });
  if (!ranGit) t.skip('git binary not available in PATH');

  // NB-6: Windows DOS device names rejected as pluginId even without entry.rendererBundle
  const srcManifest = loadSourceAddonManifest(path.join(REPO_ROOT, 'addon-manifest.v4.json'));
  const dosPluginRes = validateAddonManifestContract(
    { ...srcManifest, pluginId: 'con', entry: {} },
    null,
    { checkFilesExist: false }
  );
  assert.equal(dosPluginRes.ok, false);
  assert.equal(dosPluginRes.reason, 'ERR_INVALID_PLUGIN_ID');

  // Additional real defensive boundary checks across new paths:
  // 1) buildBundle manifestRelPath traversal escape rejected
  const tmpBuildRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-build-esc-'));
  try {
    assert.throws(
      () => buildBundle({ checkOnly: true, repoRoot: tmpBuildRoot, manifestRelPath: '../outside.json' }),
      /ERR_RELEASE_PATH_OUTSIDE_OUT_DIR/
    );
  } finally {
    fs.rmSync(tmpBuildRoot, { recursive: true, force: true });
  }

  // 2) runHygieneCheck --before-sha/--after-sha in an isolated git repo without origin/main
  const ranPushGit = withIsolatedCleanGitRepo((tmpGitRepo, headSha) => {
    const { execFileSync } = require('node:child_process');
    const cleanPush = runHygieneCheck(
      { beforeSha: 'f'.repeat(40), afterSha: headSha },
      { repoRoot: tmpGitRepo }
    );
    assert.equal(cleanPush.ok, true);
    assert.equal(cleanPush.scanned, 1);

    fs.writeFileSync(path.join(tmpGitRepo, 'b.txt'), 'ok2\n', 'utf8');
    execFileSync('git', ['add', 'b.txt'], { cwd: tmpGitRepo, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'fix: I-0136 leaked audit id'], { cwd: tmpGitRepo, stdio: 'pipe' });
    const badHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: tmpGitRepo, encoding: 'utf8' }).trim();
    const badPush = runHygieneCheck(
      { beforeSha: '0'.repeat(40), afterSha: badHead },
      { repoRoot: tmpGitRepo }
    );
    assert.equal(badPush.ok, false);
    assert.ok(badPush.violations.some((v) => v.rule === 'internal-audit-id'));
  });
  if (!ranPushGit) t.skip('git binary not available in PATH');

  // 3) validateStrictHostSettingsSnapshot non-object data & whitespace/uppercase provider normalization
  const badDataMock = createNativeV3Mock();
  badDataMock.v3Ctx.settingsBridge.get = () => ({ status: 'ok', revision: 7, data: ['not-an-object'] });
  const badDataAdapter = createHostCapabilityAdapter(badDataMock.v3Ctx);
  const badSnap = badDataAdapter.getSettings();
  assert.equal(badSnap.status, 'error');
  assert.equal(badSnap.reason, 'SETTINGS_FILE_CORRUPTED: ERR_SETTINGS_MUST_BE_OBJECT');

  const upperProvMock = createNativeV3Mock({ provider: '  Google-Translate  ' });
  const upperProvAdapter = createHostCapabilityAdapter(upperProvMock.v3Ctx);
  const upperSnap = upperProvAdapter.getSettings();
  assert.equal(upperSnap.status, 'ok');
  assert.equal(upperSnap.data.provider, 'google-translate');

  // 4) customProvider proto key & URL validation error mapping through nativeAdapter.saveSettings
  const protoCp = JSON.parse(
    '{"id":"cp-proto","label":"P","endpointUrl":"http://127.0.0.1:8080/t","bodyTemplate":{"text":"{{text}}"},"responsePath":"out","__proto__":{"polluted":1}}'
  );
  const resProtoCp = await nativeAdapter.saveSettings({ customProviders: [protoCp] });
  assert.equal(resProtoCp.ok, false);
  assert.equal(resProtoCp.reason, 'ERR_UNSAFE_JSON_PROTO_KEY');

  const resBadUrlCp = await nativeAdapter.saveSettings({
    customProviders: [makeBaseCustomProvider({ endpointUrl: 'http://evil.example.com/translate', allowRemoteHttps: false })],
  });
  assert.equal(resBadUrlCp.ok, false);
  assert.equal(resBadUrlCp.reason, 'ERR_INVALID_CUSTOM_PROVIDER_URL');

  // 5) buildExportableSettingsPayload fallback on invalid remote llmConfig / mismatched cloudApiConfig
  const fallbackExport = buildExportableSettingsPayload({
    llmConfig: { baseUrl: 'http://evil.example.com/v1', allowRemoteHttps: false },
    cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.anthropic.com/v1/messages' },
  });
  assert.equal(fallbackExport.llmConfig.baseUrl, 'http://127.0.0.1:11434');
  assert.equal(fallbackExport.llmConfig.allowRemoteHttps, false);
  assert.equal(fallbackExport.cloudApiConfig.preset, 'openai');
  assert.equal(fallbackExport.cloudApiConfig.baseUrl, 'https://api.openai.com/v1');

  // 6) config-store proto key in sanitizeLlmConfig/sanitizeCloudApiConfig & blank provider in strict readTranslatorSettings
  const protoLlm = JSON.parse('{"__proto__":{"x":1},"baseUrl":"http://127.0.0.1:11434"}');
  assert.throws(() => sanitizeLlmConfig(protoLlm, undefined, { strict: true }), /ERR_UNSAFE_JSON_PROTO_KEY/);
  assert.equal(sanitizeLlmConfig(protoLlm, undefined, { strict: false }).baseUrl, 'http://127.0.0.1:11434');
  const protoCloud = JSON.parse('{"__proto__":{"x":1},"preset":"openai"}');
  assert.throws(() => sanitizeCloudApiConfig(protoCloud, undefined, { strict: true }), /ERR_UNSAFE_JSON_PROTO_KEY/);
  assert.equal(sanitizeCloudApiConfig(protoCloud, undefined, { strict: false }).preset, 'openai');

  const tmpStrictCfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-strict-cfg-'));
  try {
    const cfgPath = path.join(tmpStrictCfgDir, 'ko_translator_settings.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ schemaVersion: 1, provider: '   ' }), 'utf8');
    assert.throws(
      () => readTranslatorSettings({ SETTINGS_PATH: cfgPath }, { strict: true }),
      /INVALID_PROVIDER_ID/
    );
  } finally {
    fs.rmSync(tmpStrictCfgDir, { recursive: true, force: true });
  }

  // 7) secret-redactor edge cases: invalid percent hex & Fail-Closed Zero-Raw-Echo on escaped-quote Digest payloads
  assert.equal(hasForbiddenSecretUrlParam('https://h/x?%ZZ=1'), false);
  for (const digestExotic of [
    'Authorization: Digest realm=\\"r\\", response=\\"ESC_DIGEST_SEC_999\\"   | after=visible',
    'Authorization: Digest opaque=foo\\bar, response="BS_DIGEST_SEC_777"   ',
  ]) {
    const sanitized = sanitizeErrorLocal(new Error(digestExotic));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes('ESC_DIGEST_SEC_999'), false);
    assert.equal(sanitized.safeSummary.includes('BS_DIGEST_SEC_777'), false);
  }
}));
