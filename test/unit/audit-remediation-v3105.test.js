'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { validateTranslationEndpointUrl } = require('../../src/adapters/translators/endpoint-validator');
const { validateCloudApiConfig } = require('../../src/adapters/translators/cloud-api');
const { validateCustomProviderSpec } = require('../../src/adapters/translators/custom-provider');
const { createHostCapabilityAdapter } = require('../../src/adapters/antigravity/host-capability-adapter');
const { createProviderRegistry } = require('../../src/core/provider-registry');
const { createTranslationService } = require('../../src/core/translation-service');
const { REDACT_SECRET_RE, redactSensitiveText } = require('../../src/core/secret-redactor');
const { assertSafeUpdateBaseUrl } = require('../../scripts/build-userscript');
const {
  inspectSafeSettingsPath,
  writeFileAtomicSync,
  isPluginEnabled,
  readTranslatorSettings,
  saveTranslatorSettings,
  removeTranslatorSettings,
} = require('../../host/config-store');
const { runCli } = require('../../host/cli');

const { createPortableDirLinkSync } = require('../helpers/fs-links');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const NINE_FORBIDDEN_SECRET_KEYS = [
  'apiKey',
  'api_key',
  'key',
  'secret',
  'token',
  'accessToken',
  'access_token',
  'authorization',
  'password',
];

function createMockV3StorageHost() {
  const store = new Map();
  let setCalls = 0;
  let casCalls = 0;
  const openExternalCalls = [];
  const v3Ctx = {
    apiVersion: 3,
    hostVersion: '3.9.5',
    ui: {
      registerStatusItem: () => ({ update() {}, dispose() {} }),
      registerSettingsPage: () => ({ dispose() {} }),
      registerCommand: () => ({ dispose() {} }),
    },
    lifecycle: {
      isVisible: true,
      signal: new AbortController().signal,
      onVisibilityChange: () => () => {},
      whenDomReady: () => Promise.resolve(),
      setTimeout: (fn, ms) => setTimeout(() => fn(), ms),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: (fn, ms) => setInterval(() => fn(), ms),
      clearInterval: (id) => clearInterval(id),
      addManagedListener: () => () => {},
    },
    storage: {
      get: async (k) => (store.has(k) ? store.get(k) : undefined),
      set: async (k, v) => {
        setCalls += 1;
        store.set(k, v);
      },
      compareAndSet: async (k, expected, nextVal) => {
        casCalls += 1;
        const cur = store.has(k) ? store.get(k) : undefined;
        if (cur !== expected) throw new Error('ERR_STORAGE_CONFLICT');
        store.set(k, nextVal);
      },
      onDidChange: () => () => {},
    },
    env: {
      surface: 'remote-web',
      openExternal: async (url) => {
        openExternalCalls.push(url);
        return { ok: true };
      },
    },
  };
  return {
    v3Ctx,
    store,
    getWriteCount: () => setCalls + casCalls,
    openExternalCalls,
  };
}

test('endpoint-validator, cloud-api, and build-userscript reject control chars, backslashes, non-canonical slashes, and raw @ userinfo', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0032', () => {
  const bypassVectors = [
    'https:///@api.openai.com/v1',
    'https:/@api.openai.com/v1',
    'https:\t//@api.openai.com/v1',
    'https:\\\\@api.openai.com/v1',
    'https://api.openai.com\n/v1',
    'https://api.openai.com\r/v1',
    'https://@api.openai.com/v1',
    'https://:@api.openai.com/v1',
    'http:///@127.0.0.1:11434',
    'http:/@127.0.0.1:11434',
    'http:\\\\127.0.0.1:11434',
    'http://127.0.0.1\t:11434',
  ];

  for (const url of bypassVectors) {
    assert.throws(
      () => validateTranslationEndpointUrl(url, { allowRemoteHttps: true }),
      RangeError,
      `validateTranslationEndpointUrl must reject ${JSON.stringify(url)}`
    );
    assert.throws(
      () => validateCloudApiConfig({ preset: 'openai', baseUrl: url }),
      Error,
      `validateCloudApiConfig must reject ${JSON.stringify(url)}`
    );
    assert.throws(
      () => assertSafeUpdateBaseUrl(url),
      /ERR_INVALID_UPDATE_BASE_URL/,
      `assertSafeUpdateBaseUrl must reject ${JSON.stringify(url)}`
    );
  }

  // Canonical valid URLs still pass
  assert.equal(
    validateTranslationEndpointUrl('https://api.openai.com/v1', { allowRemoteHttps: true }).hostname,
    'api.openai.com'
  );
  assert.equal(validateTranslationEndpointUrl('http://127.0.0.1:11434').hostname, '127.0.0.1');
  assert.equal(
    assertSafeUpdateBaseUrl('https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download/'),
    'https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download'
  );
}));

test('host-capability-adapter openExternal rejects non-canonical slash, control-char, backslash, and empty userinfo URLs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0033', async () => {
  const mock = createMockV3StorageHost();
  const adapted = createHostCapabilityAdapter(mock.v3Ctx);
  const blockedUrls = [
      'https:///@github.com/jaeseongs95/antigravity-ko-translator',
      'https:/@github.com/jaeseongs95/antigravity-ko-translator',
      'https://@github.com/jaeseongs95/antigravity-ko-translator',
      'https://:@github.com/jaeseongs95/antigravity-ko-translator',
      'https:\t//@github.com/jaeseongs95/antigravity-ko-translator',
      'https://github.com\n/jaeseongs95/antigravity-ko-translator',
      'https:\\\\@github.com/jaeseongs95/antigravity-ko-translator',
    ];

    for (const url of blockedUrls) {
      const res = await adapted.externalNav.openExternal(url);
      assert.equal(res.ok, false, `openExternal must block ${JSON.stringify(url)}`);
    }
    assert.equal(mock.openExternalCalls.length, 0, 'host openExternal must never be called for blocked URLs');

    const okRes = await adapted.externalNav.openExternal('https://github.com/jaeseongs95/antigravity-ko-translator');
    assert.equal(okRes.ok, true);
    assert.equal(mock.openExternalCalls.length, 1);
}));

test('V3 settings bridge and validateCustomProviderSpec reject 9 secret keys, control chars, and whitelist 5 llmConfig fields', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0034', async () => {
  const mock = createMockV3StorageHost();
  const adapted = createHostCapabilityAdapter(mock.v3Ctx);
    // 1. All 9 forbidden secret keys rejected across top-level, llmConfig, cloudApiConfig, customProviders[], and nested bodyTemplate
    for (const key of NINE_FORBIDDEN_SECRET_KEYS) {
      const rTop = await adapted.saveSettings({ [key]: 'plain-secret-1234' });
      assert.equal(rTop.ok, false);
      assert.equal(rTop.reason, 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS');

      const rLlm = await adapted.saveSettings({ llmConfig: { [key]: 'plain-secret-1234' } });
      assert.equal(rLlm.ok, false);
      assert.equal(rLlm.reason, 'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG');

      const rCloud = await adapted.saveSettings({ cloudApiConfig: { [key]: 'plain-secret-1234' } });
      assert.equal(rCloud.ok, false);
      assert.equal(rCloud.reason, 'FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG');

      const rCustomTop = await adapted.saveSettings({
        customProviders: [
          {
            id: 'cp-sec',
            endpointUrl: 'http://127.0.0.1:11434/t',
            [key]: 'plain-secret-1234',
            bodyTemplate: { text: '{{text}}' },
            responsePath: 'out',
          },
        ],
      });
      assert.equal(rCustomTop.ok, false);
      assert.equal(rCustomTop.reason, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER');

      const rCustomBody = await adapted.saveSettings({
        customProviders: [
          {
            id: 'cp-body',
            endpointUrl: 'http://127.0.0.1:11434/t',
            bodyTemplate: { nested: [{ [key]: 'plain-secret-1234' }], text: '{{text}}' },
            responsePath: 'out',
          },
        ],
      });
      assert.equal(rCustomBody.ok, false);
      assert.equal(rCustomBody.reason, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY');

      // Direct validateCustomProviderSpec also rejects both top-level and nested bodyTemplate secret keys
      assert.throws(
        () =>
          validateCustomProviderSpec({
            id: 'cp-direct',
            endpointUrl: 'http://127.0.0.1:11434/t',
            [key]: 'plain-secret-1234',
            bodyTemplate: { text: '{{text}}' },
            responsePath: 'out',
          }),
        RangeError
      );
      assert.throws(
        () =>
          validateCustomProviderSpec({
            id: 'cp-direct-body',
            endpointUrl: 'http://127.0.0.1:11434/t',
            bodyTemplate: { meta: [{ [key]: 'plain-secret-1234' }], text: '{{text}}' },
            responsePath: 'out',
          }),
        RangeError
      );
    }

    // 2. Control characters in model/baseUrl/endpointUrl rejected without writing to storage
    const rLlmModelCtrl = await adapted.saveSettings({ llmConfig: { model: 'gemma3\n:4b' } });
    assert.equal(rLlmModelCtrl.ok, false);
    assert.equal(rLlmModelCtrl.reason, 'INVALID_LLM_MODEL');

    const rLlmUrlCtrl = await adapted.saveSettings({ llmConfig: { baseUrl: 'http://127.0.0.1:11434\n' } });
    assert.equal(rLlmUrlCtrl.ok, false);
    assert.equal(rLlmUrlCtrl.reason, 'INVALID_LLM_BASE_URL');

    const rCloudModelCtrl = await adapted.saveSettings({ cloudApiConfig: { model: 'gpt-4o\r\n' } });
    assert.equal(rCloudModelCtrl.ok, false);
    assert.equal(rCloudModelCtrl.reason, 'INVALID_CLOUD_API_MODEL');

    const rCloudUrlCtrl = await adapted.saveSettings({ cloudApiConfig: { baseUrl: 'https://api.openai.com/v1\t' } });
    assert.equal(rCloudUrlCtrl.ok, false);
    assert.equal(rCloudUrlCtrl.reason, 'INVALID_CLOUD_API_BASE_URL');

    const rCustomUrlCtrl = await adapted.saveSettings({
      customProviders: [
        {
          id: 'cp-ctrl',
          endpointUrl: 'http://127.0.0.1:11434/t\n',
          bodyTemplate: { text: '{{text}}' },
          responsePath: 'out',
        },
      ],
    });
    assert.equal(rCustomUrlCtrl.ok, false);
    assert.equal(rCustomUrlCtrl.reason, 'ERR_INVALID_CUSTOM_PROVIDER_URL');

    // Non-object llmConfig / cloudApiConfig and non-array customProviders rejected fail-closed
    const rBadLlmType = await adapted.saveSettings({ llmConfig: 'not-an-object' });
    assert.equal(rBadLlmType.ok, false);
    assert.equal(rBadLlmType.reason, 'INVALID_LLM_CONFIG');

    const rBadCloudType = await adapted.saveSettings({ cloudApiConfig: [] });
    assert.equal(rBadCloudType.ok, false);
    assert.equal(rBadCloudType.reason, 'INVALID_CLOUD_API_CONFIG');

    const rBadCustomType = await adapted.saveSettings({ customProviders: 'not-an-array' });
    assert.equal(rBadCustomType.ok, false);
    assert.equal(rBadCustomType.reason, 'INVALID_CUSTOM_PROVIDERS_LIST');

    assert.equal(mock.getWriteCount(), 0, 'rejected saveSettings calls must never write to v3Ctx.storage');

    // 3. Valid saveSettings serializes ONLY the 5 whitelisted llmConfig fields
    const okSave = await adapted.saveSettings({
      llmConfig: {
        baseUrl: 'http://127.0.0.1:11434/',
        model: 'gemma3:4b',
        apiFormat: 'ollama',
        allowRemoteHttps: false,
        timeoutMs: 12000,
        unexpectedExtraField: 'must-not-persist',
      },
    });
    assert.equal(okSave.ok, true);
    assert.equal(mock.getWriteCount(), 1);
    const persisted = mock.store.get('ko_translator_settings_v1');
    assert.deepEqual(Object.keys(persisted.llmConfig).sort(), [
      'allowRemoteHttps',
      'apiFormat',
      'baseUrl',
      'model',
      'timeoutMs',
    ]);
    assert.equal(persisted.llmConfig.unexpectedExtraField, undefined);
}));

test('translation-service bumpEpoch aborts active single/batch inflight AbortControllers and suppresses stale-epoch errors', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0035', async () => {
  const reportedErrors = [];
  let singleSignal = null;
  let rejectSingleDelayed = null;
  let batchSignal = null;
  let rejectBatchDelayed = null;

  const reg = createProviderRegistry();
  reg.registerProvider({
    id: 'old-single',
    label: 'Old Single',
    supportsRemote: true,
    maxConcurrency: 2,
    translate(_text, ctx) {
      singleSignal = ctx.signal;
      return new Promise((_resolve, reject) => {
        rejectSingleDelayed = reject;
      });
    },
  });
  reg.registerProvider({
    id: 'old-batch',
    label: 'Old Batch',
    supportsRemote: true,
    maxConcurrency: 2,
    supportsBatch: true,
    batchWindowMs: 5,
    translate: async () => '단건',
    translateBatch(_texts, ctx) {
      batchSignal = ctx.signal;
      return new Promise((_resolve, reject) => {
        rejectBatchDelayed = reject;
      });
    },
  });
  reg.registerProvider({
    id: 'new-active',
    label: 'New Active',
    supportsRemote: true,
    maxConcurrency: 2,
    async translate(text) {
      if (text.includes('trigger-real-error')) {
        throw new Error('HTTP 503 Service Unavailable');
      }
      return '새 프로바이더 번역';
    },
  });

  const svc = createTranslationService({
    registry: reg,
    defaultProviderId: 'old-single',
    onTranslationError: (err, providerId) => {
      reportedErrors.push({ message: err.message, providerId });
    },
  });

  try {
    // 1. Single inflight request aborted immediately on setProvider() (bumpEpoch)
    const pSingle = svc.translateText('Inflight single request before switch');
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(singleSignal, 'single request must be active');
    assert.equal(singleSignal.aborted, false);

    svc.setProvider('old-batch', { persist: false });
    assert.equal(singleSignal.aborted, true, 'bumpEpoch must immediately abort active single inflight controller');

    // Old provider rejects with a delayed non-AbortError HTTP failure
    rejectSingleDelayed(new Error('HTTP 500 Delayed Old Single Error'));
    await pSingle;
    assert.equal(reportedErrors.length, 0, 'stale-epoch single error must not leak into onTranslationError');

    // 2. Batch inflight request aborted immediately on setProvider() (bumpEpoch)
    const pB1 = svc.translateText('First batch item before switch');
    const pB2 = svc.translateText('Second batch item before switch');
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(batchSignal, 'batch request must be active');
    assert.equal(batchSignal.aborted, false);

    svc.setProvider('new-active', { persist: false });
    assert.equal(batchSignal.aborted, true, 'bumpEpoch must immediately abort active batch inflight controller');

    rejectBatchDelayed(new Error('HTTP 502 Delayed Old Batch Error'));
    await Promise.all([pB1, pB2]);
    assert.equal(reportedErrors.length, 0, 'stale-epoch batch error must not leak into onTranslationError');

    // 3. Current active provider error IS reported normally
    await svc.translateText('Sentence that should trigger-real-error');
    assert.equal(reportedErrors.length, 1);
    assert.equal(reportedErrors[0].providerId, 'new-active');
    assert.match(reportedErrors[0].message, /HTTP 503/);
  } finally {
    svc.dispose();
  }
}));

test('secret-redactor masks escaped JSON quoted headers and all 8 secret header names in linear time', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0036', () => {
  const samples = [
    '{\\"x-api-key\\": \\"secret-escaped-123456\\", \\"ok\\": true}',
    '{\\"x-api-key\\": \\"secret-truncated-123456',
    "{\\'authorization\\': \\'Bearer tok-escaped-9999\\'}",
    '{"proxy-authorization": "Basic dXNlcjpwYXNzMTIzNA=="}',
    'api-key: raw-apikey-987654',
    'x-goog-api-key: goog-key-12345678',
    'x-auth-token: auth-tok-12345678',
    'x-access-token="access-tok-12345678"',
    '{"x-secret": "my-top-secret-value"}',
  ];

  for (const sample of samples) {
    const masked = redactSensitiveText(sample);
    assert.equal(masked.includes('[REDACTED]'), true, `expected redaction for: ${sample}`);
    assert.equal(
      /(secret-escaped|secret-truncated|tok-escaped|dXNlcjpwYXNz|raw-apikey|goog-key|auth-tok-12345678|access-tok-12345678|my-top-secret)/.test(
        masked
      ),
      false,
      `secret leaked in: ${masked}`
    );
  }

  // Linear-time ReDoS guard (50,000-char adversarial input must complete well under 250ms)
  const adversarial = '{"x-api-key": "' + 'a\\'.repeat(25000);
  const t0 = Date.now();
  const out = redactSensitiveText(adversarial);
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 250, `REDACT_SECRET_RE took too long (${elapsedMs}ms)`);
  assert.ok(out.includes('[REDACTED]'));
  assert.ok(REDACT_SECRET_RE instanceof RegExp);
}));

test('host/config-store and host/cli eliminate existsSync and reject NTFS junction / dangling symlink paths fail-closed', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0037', async () => {
  // 1. Static source invariant: zero fs.existsSync in host/config-store.js and host/cli.js
  const configStoreSrc = fs.readFileSync(path.join(REPO_ROOT, 'host', 'config-store.js'), 'utf8');
  const cliSrc = fs.readFileSync(path.join(REPO_ROOT, 'host', 'cli.js'), 'utf8');
  assert.equal(/\bexistsSync\s*\(/.test(configStoreSrc), false, 'host/config-store.js must not call existsSync');
  assert.equal(/\bexistsSync\s*\(/.test(cliSrc), false, 'host/cli.js must not call existsSync');

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-cfg-fs-safety-'));
  const outsideDir = path.join(tmpBase, 'outside');
  const junctionDir = path.join(tmpBase, 'junction-dir');
  const danglingLink = path.join(tmpBase, 'dangling-settings.json');
  fs.mkdirSync(outsideDir, { recursive: true });
  const outsideSettings = path.join(outsideDir, 'ko_translator_settings.json');
  const outsideConfig = path.join(outsideDir, 'config.json');
  fs.writeFileSync(outsideSettings, JSON.stringify({ schemaVersion: 1, enabled: false, provider: 'local-llm' }), 'utf8');
  fs.writeFileSync(outsideConfig, JSON.stringify({ plugins: { 'ko-thought-translator': { enabled: true } } }), 'utf8');

  // Create live directory link (symlink or NTFS junction via OS-neutral capability detection)
  createPortableDirLinkSync(outsideDir, junctionDir);

  // Create dangling directory link at SETTINGS_PATH (existsSync === false, lstatSync.isSymbolicLink() === true)
  const missingTarget = path.join(tmpBase, 'dangling-target');
  fs.mkdirSync(missingTarget, { recursive: true });
  createPortableDirLinkSync(missingTarget, danglingLink);
  fs.rmdirSync(missingTarget);
  assert.equal(fs.existsSync(danglingLink), false, 'fixture must be dangling so existsSync returns false');
  assert.equal(fs.lstatSync(danglingLink).isSymbolicLink(), true, 'fixture must be detected via lstatSync');

  const junctionSettingsPath = path.join(junctionDir, 'ko_translator_settings.json');
  const junctionLockPath = path.join(junctionDir, 'ko_translator_settings.lock');
  const junctionConfigPath = path.join(junctionDir, 'config.json');

  try {
    // 2. NTFS junction / symlink ancestor blocked across read, write, atomic write, remove, isPluginEnabled, and CLI --install
    assert.throws(
      () => inspectSafeSettingsPath(junctionSettingsPath),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    assert.throws(
      () => readTranslatorSettings({ SETTINGS_PATH: junctionSettingsPath }, { strict: true }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    const nonStrict = readTranslatorSettings({ SETTINGS_PATH: junctionSettingsPath }, { strict: false });
    assert.equal(nonStrict.provider, 'google-translate', 'non-strict read must fall back to defaults without reading outside file');

    assert.throws(
      () => saveTranslatorSettings({ enabled: true }, { SETTINGS_PATH: junctionSettingsPath, SETTINGS_LOCK_PATH: junctionLockPath }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    assert.throws(
      () => writeFileAtomicSync(junctionSettingsPath, '{}'),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    assert.throws(
      () => removeTranslatorSettings({ SETTINGS_PATH: junctionSettingsPath, SETTINGS_LOCK_PATH: junctionLockPath }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    assert.equal(fs.existsSync(outsideSettings), true, 'outside file must remain untouched');
    assert.equal(isPluginEnabled(junctionConfigPath), false, 'isPluginEnabled must fail closed on junction/symlink ancestor');

    // CLI --install with junction SETTINGS_PATH must throw fail-closed
    const safePluginsDir = path.join(tmpBase, 'plugins');
    const safeAddonsDir = path.join(tmpBase, 'addons.d');
    const safePluginDir = path.join(safePluginsDir, 'ko-thought-translator');
    fs.cpSync(path.join(REPO_ROOT, 'src'), path.join(safePluginDir, 'src'), { recursive: true });
    fs.mkdirSync(safeAddonsDir, { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, 'addon-manifest.v4.json'), path.join(safePluginDir, 'addon-manifest.v4.json'));

    await assert.rejects(
      () =>
        runCli(['--install'], {
          PLUGINS_ROOT_DIR: safePluginsDir,
          PLUGIN_DIR: safePluginDir,
          ADDONS_DIR: safeAddonsDir,
          MANIFEST_PATH: path.join(safeAddonsDir, 'ko-thought-translator.json'),
          SETTINGS_PATH: junctionSettingsPath,
          SETTINGS_LOCK_PATH: junctionLockPath,
          CONFIG_JSON_PATH: junctionConfigPath,
          LOADER_SCRIPT_PATH: path.join(tmpBase, 'missing-loader.js'),
        }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );

    // 3. Dangling symlink/junction directly at SETTINGS_PATH (where existsSync === false) fails closed without bypass
    assert.throws(
      () => readTranslatorSettings({ SETTINGS_PATH: danglingLink }, { strict: true }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    assert.throws(
      () => saveTranslatorSettings({ enabled: true }, { SETTINGS_PATH: danglingLink, SETTINGS_LOCK_PATH: path.join(tmpBase, 'd.lock') }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    assert.throws(
      () => removeTranslatorSettings({ SETTINGS_PATH: danglingLink, SETTINGS_LOCK_PATH: path.join(tmpBase, 'd.lock') }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    assert.equal(isPluginEnabled(danglingLink), false, 'isPluginEnabled must fail closed on dangling symlink/junction');

    // 4. Directory at SETTINGS_PATH / non-directory ancestor / UNC path fail closed cleanly
    const dirTarget = path.join(tmpBase, 'dir-as-settings');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.throws(
      () => readTranslatorSettings({ SETTINGS_PATH: dirTarget }, { strict: true }),
      /SETTINGS_FILE_CORRUPTED/
    );
    assert.throws(
      () => writeFileAtomicSync(dirTarget, '{}'),
      /ERR_SETTINGS_NON_REGULAR_FILE/
    );
    assert.throws(
      () => removeTranslatorSettings({ SETTINGS_PATH: dirTarget, SETTINGS_LOCK_PATH: path.join(tmpBase, 'dir.lock') }),
      /ERR_SETTINGS_NON_REGULAR_FILE/
    );
    assert.equal(isPluginEnabled(dirTarget), false);

    const fileAncestor = path.join(tmpBase, 'regular-file-ancestor');
    fs.writeFileSync(fileAncestor, 'x', 'utf8');
    assert.throws(
      () => inspectSafeSettingsPath(path.join(fileAncestor, 'settings.json')),
      /ERR_SETTINGS_NON_DIRECTORY/
    );
    assert.throws(
      () => inspectSafeSettingsPath('\\\\evil-host\\share\\settings.json'),
      /ERR_SETTINGS_UNSAFE_PATH/
    );
  } finally {
    fs.rmSync(danglingLink, { force: true });
    fs.rmSync(junctionDir, { force: true });
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}));

function extractSourceSlice(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `Missing start marker in source: ${startMarker}`);
  const end = endMarker ? src.indexOf(endMarker, start) : src.length;
  assert.ok(end > start, `Missing end marker in source: ${endMarker}`);
  return src.slice(start, end);
}

function collectErrorCodesFromSourceText(text) {
  const out = new Set();
  const re = /['"`]((?:ERR_|INVALID_|FORBIDDEN_|SETTINGS_|UNSUPPORTED_|TOO_MANY_|DUPLICATE_)[A-Z0-9_]+)(?::|['"`]|\$\{)/g;
  for (const m of text.matchAll(re)) {
    const code = m[1];
    if (code.endsWith('_')) continue;
    out.add(code);
  }
  return out;
}

function collectAllSettingsValidationErrorCodesFromSource() {
  const configStoreSrc = fs.readFileSync(path.join(REPO_ROOT, 'host', 'config-store.js'), 'utf8');
  const fsSafetySrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'fs-safety.js'), 'utf8');
  const backupSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'antigravity', 'settings-backup.js'), 'utf8');
  const adapterSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'antigravity', 'host-capability-adapter.js'), 'utf8');
  const cloudSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'translators', 'cloud-api.js'), 'utf8');
  const customSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'translators', 'custom-provider.js'), 'utf8');

  const codes = new Set();
  for (const c of collectErrorCodesFromSourceText(configStoreSrc)) codes.add(c);

  const fsUsedSlice = extractSourceSlice(fsSafetySrc, 'function assertSafePathSegments', 'function assertSafeOutputFilePath');
  for (const c of collectErrorCodesFromSourceText(fsUsedSlice)) {
    if (c === 'ERR_RELEASE_MISSING_DIR') continue;
    codes.add(c.replace(/^ERR_RELEASE_/, 'ERR_SETTINGS_'));
  }

  for (const c of collectErrorCodesFromSourceText(backupSrc)) codes.add(c);

  const adapterValSlice = extractSourceSlice(adapterSrc, 'function resolveStrictLlmApiFormat', 'function sanitizeStoredSettings');
  const bridgeStart = adapterSrc.indexOf('function createV3StorageSettingsBridge');
  const bridgeEnd = adapterSrc.indexOf('\nfunction ', bridgeStart + 10);
  const adapterBridgeSlice = adapterSrc.slice(bridgeStart, bridgeEnd);
  const strictSaveStart = adapterSrc.indexOf('function wrapStrictHostSave');
  const strictSaveEnd = adapterSrc.indexOf('const nativeSettingsBridge =', strictSaveStart);
  const adapterStrictSaveSlice = strictSaveStart >= 0 && strictSaveEnd > strictSaveStart ? adapterSrc.slice(strictSaveStart, strictSaveEnd) : '';
  for (const c of collectErrorCodesFromSourceText(`${adapterValSlice}\n${adapterBridgeSlice}\n${adapterStrictSaveSlice}`)) {
    if (c === 'ERR_STORAGE_CONFLICT') continue;
    codes.add(c);
  }

  const cloudValSlice = extractSourceSlice(cloudSrc, 'function validateCloudApiConfig', 'function buildCloudApiUrl');
  for (const c of collectErrorCodesFromSourceText(cloudValSlice)) codes.add(c);

  const customValSlice = extractSourceSlice(customSrc, 'function validateCustomProviderSpec', 'module.exports');
  for (const c of collectErrorCodesFromSourceText(customValSlice)) codes.add(c);

  return codes;
}

function parseErrorCodeTableFromConfigDoc(cfgDoc) {
  const sectionIdx = cfgDoc.indexOf('## 검증 및 저장소 오류 코드');
  assert.ok(sectionIdx >= 0, 'docs/reference/configuration.md missing "## 검증 및 저장소 오류 코드" section');
  const section = cfgDoc.slice(sectionIdx);
  const docCodes = new Set();
  for (const line of section.split(/\r?\n/)) {
    const m = /^\|\s*`([A-Z][A-Z0-9_]+)`\s*\|/.exec(line.trim());
    if (m) docCodes.add(m[1]);
  }
  return docCodes;
}

test('docs/reference/configuration.md documents all validation error codes and bodyTemplate secret prohibition 1:1 (bidirectional)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0038', () => {
  const cfgDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'reference', 'configuration.md'), 'utf8');
  const sourceCodes = collectAllSettingsValidationErrorCodesFromSource();
  const docCodes = parseErrorCodeTableFromConfigDoc(cfgDoc);

  const missingInDoc = [...sourceCodes].filter((c) => !docCodes.has(c)).sort();
  const extraInDoc = [...docCodes].filter((c) => !sourceCodes.has(c)).sort();

  assert.deepEqual(missingInDoc, [], `Error codes emitted by source but missing in docs/reference/configuration.md: ${missingInDoc.join(', ')}`);
  assert.deepEqual(extraInDoc, [], `Error codes documented in docs/reference/configuration.md but not emitted by source: ${extraInDoc.join(', ')}`);
  assert.ok(sourceCodes.size >= 40, `Expected full auto-extracted error code set, got ${sourceCodes.size}`);
  assert.match(cfgDoc, /bodyTemplate.*평문 비밀 필드/, 'docs/reference/configuration.md must document bodyTemplate secret prohibition');
}));
