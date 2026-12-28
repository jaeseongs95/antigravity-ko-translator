'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Window } = require('happy-dom');
const { findNodeById } = require('./_declarative-ui-helper');

const {
  CANONICAL_SECRET_KEY_NAMES,
  SECRET_QUERY_PARAM_NAMES,
  SECRET_HEADER_NAMES,
  SECRET_QUERY_RE,
  redactSensitiveText,
  sanitizeErrorLocal,
} = require('../../src/core/secret-redactor');
const { createProviderRegistry } = require('../../src/core/provider-registry');
const { createTranslationService } = require('../../src/core/translation-service');
const { createHostCapabilityAdapter } = require('../../src/adapters/antigravity/host-capability-adapter');
const { parseAndValidateImportedSettingsJson } = require('../../src/adapters/antigravity/settings-backup');
const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
const { validateCustomProviderSpec } = require('../../src/adapters/translators/custom-provider');
const { validateCloudApiConfig } = require('../../src/adapters/translators/cloud-api');
const { createTranslatorRuntime } = require('../../src/runtime/bootstrap');
const { createAntigravityHostAdapter } = require('../../src/adapters/antigravity/host-adapter');
const { createDefaultProviderBundle } = require('../../src/adapters/translators/default-providers');
const { sanitizeLlmConfig, saveTranslatorSettings } = require('../../host/config-store');
const {
  validateAddonManifestContract,
  loadSourceAddonManifest,
  readRegisteredManifest,
  isAddonHostLoaderPresent,
  readInstalledAddonHostVersion,
  registerAddonManifest,
  unregisterAddonManifest,
} = require('../../host/addon-registry');
const { buildStatusReport, runCli } = require('../../host/cli');
const {
  scanPublicText,
  assertSafeGitRange,
  scanCommitRange,
  scanReleaseNotesDir,
  parseCliArgs,
  runHygieneCheck,
} = require('../../scripts/check-public-text-hygiene');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function createMockNativeV3BridgeHost(initialData = null) {
  const nativeSaveCalls = [];
  let currentData = initialData || {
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
      model: '',
      timeoutMs: 20000,
    },
    customProviders: [],
  };
  let rev = 1;
  const v3Ctx = {
    apiVersion: 3,
    hostVersion: '3.9.5',
    meta: { pluginId: 'ko-thought-translator', version: '3.10.6', trustLevel: 'trusted' },
    env: { surface: 'desktop', hostProfile: 'antigravity-desktop', capabilities: { hasSettingsBridge: true } },
    ui: {
      registerStatusItem: () => ({ update() {}, dispose() {} }),
      registerSettingsPage: () => ({ dispose() {} }),
      registerCommand: () => ({ dispose() {} }),
      openModal: () => ({ close() {} }),
      injectStyle: () => {},
      removeStyle: () => {},
    },
    lifecycle: {
      isVisible: true,
      signal: new AbortController().signal,
      onDispose: () => {},
    },
    settingsBridge: {
      get: () => ({ status: 'ok', revision: rev, data: currentData, reason: null }),
      save: async (payload) => {
        nativeSaveCalls.push(payload);
        currentData = { ...currentData, ...payload };
        rev += 1;
        return { ok: true, reason: null, snapshot: { status: 'ok', revision: rev, data: currentData, reason: null } };
      },
      onChange: () => () => {},
    },
  };
  return { v3Ctx, nativeSaveCalls, getData: () => currentData };
}

function createMockFallbackV3StorageHost({ conflictOnce = false } = {}) {
  const store = new Map();
  let writes = 0;
  let conflicted = false;
  const v3Ctx = {
    apiVersion: 3,
    hostVersion: '3.9.5',
    env: { surface: 'remote-web', capabilities: {} },
    ui: {
      registerStatusItem: () => ({ update() {}, dispose() {} }),
      registerSettingsPage: () => ({ dispose() {} }),
      registerCommand: () => ({ dispose() {} }),
    },
    lifecycle: {
      isVisible: true,
      signal: new AbortController().signal,
      onDispose: () => {},
    },
    storage: {
      get: async (k) => (store.has(k) ? store.get(k) : undefined),
      set: async (k, v) => {
        writes += 1;
        store.set(k, v);
      },
      compareAndSet: async (k, expected, nextVal) => {
        if (conflictOnce && !conflicted) {
          conflicted = true;
          throw new Error('ERR_STORAGE_CONFLICT');
        }
        const cur = store.has(k) ? store.get(k) : undefined;
        if (cur !== expected) throw new Error('ERR_STORAGE_CONFLICT');
        writes += 1;
        store.set(k, nextVal);
      },
      onDidChange: () => () => {},
    },
  };
  return { v3Ctx, store, getWriteCount: () => writes };
}

test('I-0110 & I-0117: native V3 settingsBridge saveSettings enforces strict validation before host save (0 calls on forbidden payloads) and whitelists fields', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0039', async () => {
  const mock = createMockNativeV3BridgeHost();
  const adapted = createHostCapabilityAdapter(mock.v3Ctx);

  // 1. All 9 canonical secret keys rejected across top-level, llmConfig, cloudApiConfig, customProviders, and nested bodyTemplate
  for (const key of CANONICAL_SECRET_KEY_NAMES) {
    assert.equal((await adapted.saveSettings({ [key]: 'plain-secret-1234' })).reason, 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS');
    assert.equal((await adapted.saveSettings({ llmConfig: { [key]: 'plain-secret-1234' } })).reason, 'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG');
    assert.equal((await adapted.saveSettings({ cloudApiConfig: { [key]: 'plain-secret-1234' } })).reason, 'FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG');
    assert.equal(
      (
        await adapted.saveSettings({
          customProviders: [
            {
              id: 'cp-sec',
              endpointUrl: 'http://127.0.0.1:11434/t',
              [key]: 'plain-secret-1234',
              bodyTemplate: { text: '{{text}}' },
              responsePath: 'out',
            },
          ],
        })
      ).reason,
      'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER'
    );
    assert.equal(
      (
        await adapted.saveSettings({
          customProviders: [
            {
              id: 'cp-body-sec',
              endpointUrl: 'http://127.0.0.1:11434/t',
              bodyTemplate: { deep: [{ [key]: 'plain-secret-1234' }], text: '{{text}}' },
              responsePath: 'out',
            },
          ],
        })
      ).reason,
      'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY'
    );
  }

  // 2. Control characters, bad types, proto keys, secret queries, and invalid customProviders rejected before native save
  assert.equal((await adapted.saveSettings(null)).reason, 'ERR_SETTINGS_MUST_BE_OBJECT');
  assert.equal((await adapted.saveSettings(JSON.parse('{"__proto__":{"x":1}}'))).reason, 'ERR_UNSAFE_JSON_PROTO_KEY');
  assert.equal((await adapted.saveSettings({ schemaVersion: 2 })).reason, 'UNSUPPORTED_SETTINGS_SCHEMA_VERSION');
  assert.match((await adapted.saveSettings({ enabled: 'yes' })).reason, /^INVALID_BOOLEAN_SETTING:/);
  assert.equal((await adapted.saveSettings({ provider: 'bad!!' })).reason, 'INVALID_PROVIDER_ID');
  assert.equal((await adapted.saveSettings({ llmConfig: { model: 'gemma3\n:4b' } })).reason, 'INVALID_LLM_MODEL');
  assert.equal((await adapted.saveSettings({ llmConfig: { baseUrl: 'http://127.0.0.1:11434\n' } })).reason, 'INVALID_LLM_BASE_URL');
  assert.equal((await adapted.saveSettings({ llmConfig: { baseUrl: 'http://127.0.0.1:11434/?password=plain' } })).reason, 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
  assert.equal((await adapted.saveSettings({ llmConfig: { allowRemoteHttps: 'true' } })).reason, 'INVALID_ALLOW_REMOTE_HTTPS');
  assert.equal((await adapted.saveSettings({ llmConfig: { apiFormat: 123 } })).reason, 'INVALID_API_FORMAT');
  assert.equal((await adapted.saveSettings({ llmConfig: { apiFormat: 'xml' } })).reason, 'INVALID_API_FORMAT');
  assert.equal((await adapted.saveSettings({ llmConfig: { timeoutMs: 500 } })).reason, 'INVALID_TIMEOUT_MS');
  assert.equal((await adapted.saveSettings({ cloudApiConfig: { preset: 'unknown-vendor' } })).reason, 'INVALID_CLOUD_API_PRESET');
  assert.equal((await adapted.saveSettings({ cloudApiConfig: { baseUrl: 'https://api.openai.com/v1?password=plain' } })).reason, 'ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN');
  assert.equal((await adapted.saveSettings({ cloudApiConfig: { timeoutMs: 999999 } })).reason, 'INVALID_CLOUD_API_TIMEOUT_MS');
  assert.equal((await adapted.saveSettings({ cloudApiConfig: { model: 'gpt-4o\n' } })).reason, 'INVALID_CLOUD_API_MODEL');
  assert.equal((await adapted.saveSettings({ customProviders: [null] })).reason, 'INVALID_CUSTOM_PROVIDER_SPEC');
  assert.equal(
    (
      await adapted.saveSettings({
        customProviders: [
          {
            id: 'cp-hdr',
            endpointUrl: 'http://127.0.0.1:11434/t',
            headers: { Authorization: 'Bearer plain' },
            bodyTemplate: { text: '{{text}}' },
            responsePath: 'out',
          },
        ],
      })
    ).reason,
    'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS'
  );
  assert.equal(
    (
      await adapted.saveSettings({
        customProviders: [
          {
            id: 'cp-url',
            endpointUrl: 'http://127.0.0.1:11434/t\n',
            bodyTemplate: { text: '{{text}}' },
            responsePath: 'out',
          },
        ],
      })
    ).reason,
    'ERR_INVALID_CUSTOM_PROVIDER_URL'
  );

  assert.equal(mock.nativeSaveCalls.length, 0, 'native settingsBridge.save must be called 0 times for forbidden payloads');

  // 3. Valid payload strips non-whitelisted extra fields before invoking native settingsBridge.save
  const okRes = await adapted.saveSettings({
    enabled: true,
    strayTopField: 'drop-me',
    llmConfig: {
      baseUrl: 'http://127.0.0.1:11434/',
      model: 'gemma3:4b',
      apiFormat: 'openai-compat',
      allowRemoteHttps: false,
      timeoutMs: 12000,
      extraLlmField: 'drop-me',
    },
    cloudApiConfig: {
      preset: 'anthropic',
      model: 'claude-3-5-haiku-latest',
      timeoutMs: 25000,
      extraCloudField: 'drop-me',
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(mock.nativeSaveCalls.length, 1);
  const forwarded = mock.nativeSaveCalls[0];
  assert.equal(forwarded.strayTopField, undefined);
  assert.deepEqual(Object.keys(forwarded.llmConfig).sort(), [
    'allowRemoteHttps',
    'apiFormat',
    'baseUrl',
    'model',
    'timeoutMs',
  ]);
  assert.equal(forwarded.llmConfig.apiFormat, 'openai');
  assert.deepEqual(Object.keys(forwarded.cloudApiConfig).sort(), ['baseUrl', 'model', 'preset', 'timeoutMs']);
  assert.equal(forwarded.cloudApiConfig.baseUrl, 'https://api.anthropic.com');

  // 4. End-to-end through bootstrap.js with native V3 settingsBridge
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const rt = createTranslatorRuntime({
      win,
      doc: win.document,
      hostAdapter: createAntigravityHostAdapter(),
      providerBundle: createDefaultProviderBundle(),
      hostCapability: adapted,
    });
    try {
      const badRtSave = await rt.saveSettings({
        llmConfig: { apiKey: 'plain-llm-secret', model: 'gemma3\n:4b' },
      });
      assert.equal(badRtSave.ok, false);
      assert.equal(badRtSave.reason, 'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG');
      assert.equal((await rt.saveSettings({ llmConfig: 'bad' })).reason, 'INVALID_LLM_CONFIG');
      assert.equal((await rt.saveSettings({ cloudApiConfig: [] })).reason, 'INVALID_CLOUD_API_CONFIG');
      assert.equal((await rt.saveSettings({ customProviders: 'bad' })).reason, 'INVALID_CUSTOM_PROVIDERS_LIST');
      assert.equal(mock.nativeSaveCalls.length, 1, 'bootstrap rejected saves must not invoke native settingsBridge.save');
    } finally {
      rt.dispose();
    }

    // 5. Startup hydration strips stray/legacy secret fields so unrelated toggle saves succeed (F-6)
    const legacyMock = createMockNativeV3BridgeHost({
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
        apiKey: 'legacy-stray-secret',
        stray: 1,
      },
      cloudApiConfig: {
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: '',
        timeoutMs: 20000,
        token: 'legacy-cloud-token',
      },
      customProviders: [],
    });
    const legacyAdapted = createHostCapabilityAdapter(legacyMock.v3Ctx);
    const legacyRt = createTranslatorRuntime({
      win,
      doc: win.document,
      hostAdapter: createAntigravityHostAdapter(),
      providerBundle: createDefaultProviderBundle(),
      hostCapability: legacyAdapted,
    });
    try {
      assert.equal(legacyRt.getConfigSnapshot().llmConfig.apiKey, undefined);
      assert.equal(legacyRt.getConfigSnapshot().llmConfig.stray, undefined);
      assert.equal(legacyRt.getConfigSnapshot().cloudApiConfig.token, undefined);
      const toggleOk = await legacyRt.saveSettings({ enabled: false });
      assert.equal(toggleOk.ok, true);
      assert.equal(legacyMock.nativeSaveCalls.length, 1);
    } finally {
      legacyRt.dispose();
    }
  } finally {
    win.happyDOM.close();
  }

  // 6. Legacy V2 (!pureV3) handles fail closed (null) in v5.0.0, and nativeSettingsBridge without onChange does not throw
  const v2Adapted = createHostCapabilityAdapter({
    hasSettingsBridge: true,
    getSettings: () => ({ status: 'ok', data: { enabled: true, provider: 'google-translate' } }),
    saveSettings: async () => ({ ok: true }),
  });
  assert.equal(v2Adapted, null, 'v5.0.0 must reject legacy V2 capability handles fail-closed');

  const noOnChangeMock = createMockNativeV3BridgeHost();
  delete noOnChangeMock.v3Ctx.settingsBridge.onChange;
  const noOnChangeAdapted = createHostCapabilityAdapter(noOnChangeMock.v3Ctx);
  const unsubNoop = noOnChangeAdapted.onSettingsChange(() => {});
  assert.equal(typeof unsubNoop, 'function');
  unsubNoop();

  // Deeply nested __proto__ at bodyTemplate depth 14 (root depth 17) still rejected fail-closed
  let deepBody = JSON.parse('{"__proto__":{"polluted":true}}');
  for (let i = 0; i < 14; i += 1) deepBody = { nested: deepBody };
  const deepProtoRes = await adapted.saveSettings({
    customProviders: [
      {
        id: 'cp-deep-proto',
        endpointUrl: 'http://127.0.0.1:11434/t',
        bodyTemplate: deepBody,
        responsePath: 'out',
      },
    ],
  });
  assert.equal(deepProtoRes.ok, false);
  assert.equal(deepProtoRes.reason, 'ERR_UNSAFE_JSON_PROTO_KEY');
}));

test('I-0123: V3 fallback storage saveSettings rejects secret-query baseUrl and invalid customProviders with strict config-store parity error codes and 0 writes', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0040', async () => {
  const mock = createMockFallbackV3StorageHost();
  const adapted = createHostCapabilityAdapter(mock.v3Ctx);

  const validCp = {
    id: 'my-custom-ok',
    label: 'Safe',
    endpointUrl: 'http://127.0.0.1:11434/t',
    bodyTemplate: { text: '{{text}}' },
    responsePath: 'out',
  };

  // Secret query baseUrl -> FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL (no silent reset to default!)
  const rSecretQ = await adapted.saveSettings({
    llmConfig: { baseUrl: 'http://127.0.0.1:11434/?token=secret123' },
  });
  assert.equal(rSecretQ.ok, false);
  assert.equal(rSecretQ.reason, 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');

  // Invalid customProvider with Authorization header -> FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS (no silent drop!)
  const rAuthHdr = await adapted.saveSettings({
    customProviders: [{ ...validCp, headers: { Authorization: 'Bearer tok' } }],
  });
  assert.equal(rAuthHdr.ok, false);
  assert.equal(rAuthHdr.reason, 'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS');

  // Invalid customProvider with secret query -> FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS
  const rCpQuery = await adapted.saveSettings({
    customProviders: [{ ...validCp, endpointUrl: 'http://127.0.0.1:11434/t?password=abc' }],
  });
  assert.equal(rCpQuery.ok, false);
  assert.equal(rCpQuery.reason, 'FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS');

  // Too many customProviders (> 16) -> TOO_MANY_CUSTOM_PROVIDERS
  const seventeen = Array.from({ length: 17 }, (_, i) => ({ ...validCp, id: `cp-${i}` }));
  assert.equal((await adapted.saveSettings({ customProviders: seventeen })).reason, 'TOO_MANY_CUSTOM_PROVIDERS');

  // Duplicate customProvider ID -> DUPLICATE_CUSTOM_PROVIDER_ID
  assert.equal((await adapted.saveSettings({ customProviders: [validCp, validCp] })).reason, 'DUPLICATE_CUSTOM_PROVIDER_ID');

  // Invalid customProvider endpoint URL -> ERR_INVALID_CUSTOM_PROVIDER_URL
  assert.equal(
    (await adapted.saveSettings({ customProviders: [{ ...validCp, endpointUrl: 'http://169.254.169.254/latest' }] })).reason,
    'ERR_INVALID_CUSTOM_PROVIDER_URL'
  );

  // Invalid customProvider method / missing responsePath -> INVALID_CUSTOM_PROVIDER_SPEC
  assert.equal(
    (await adapted.saveSettings({ customProviders: [{ ...validCp, method: 'GET' }] })).reason,
    'INVALID_CUSTOM_PROVIDER_SPEC'
  );

  // Cloud API preset host mismatch & invalid model
  assert.equal(
    (await adapted.saveSettings({ cloudApiConfig: { preset: 'openai', baseUrl: 'https://evil.example.com/v1' } })).reason,
    'ERR_CLOUD_API_PRESET_HOST_MISMATCH'
  );
  assert.equal(
    (await adapted.saveSettings({ cloudApiConfig: { preset: 'openai', model: 'bad model with spaces!' } })).reason,
    'ERR_CLOUD_API_INVALID_MODEL'
  );

  assert.equal(mock.getWriteCount(), 0, 'rejected fallback saveSettings must perform 0 storage writes');
  assert.equal(mock.store.size, 0);

  // CAS conflict retry succeeds cleanly for valid payload
  const casMock = createMockFallbackV3StorageHost({ conflictOnce: true });
  const casAdapted = createHostCapabilityAdapter(casMock.v3Ctx);
  const casOk = await casAdapted.saveSettings({ customProviders: [validCp] });
  assert.equal(casOk.ok, true);
  assert.equal(casMock.getWriteCount(), 1);
}));

test('I-0119: all 6 settings persistence validators reject all 9 canonical secret query names (+ auth) across ?, &, and # separators case-insensitively', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0041', async () => {
  const separators = ['?', '&', '#'];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-qsecret-'));
  const nativeMock = createMockNativeV3BridgeHost();
  const nativeAdapted = createHostCapabilityAdapter(nativeMock.v3Ctx);
  const fallbackMock = createMockFallbackV3StorageHost();
  const fallbackAdapted = createHostCapabilityAdapter(fallbackMock.v3Ctx);

  try {
    for (const rawName of SECRET_QUERY_PARAM_NAMES) {
      const upperMixed = rawName.slice(0, 1).toUpperCase() + rawName.slice(1).toUpperCase();
      for (const sep of separators) {
        const prefix = sep === '&' ? '?ok=1&' : sep;
        const llmUrl = `http://127.0.0.1:11434/v1${prefix}${upperMixed}=plainSECRET`;
        const cloudUrl = `https://api.openai.com/v1${prefix}${upperMixed}=plainSECRET`;

        assert.equal(SECRET_QUERY_RE.test(llmUrl), true, `SECRET_QUERY_RE must match ${llmUrl}`);

        // 1. host/config-store.js (llmConfig + customProviders)
        assert.throws(() => sanitizeLlmConfig({ baseUrl: llmUrl }, undefined, { strict: true }), /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/);
        assert.throws(
          () =>
            saveTranslatorSettings(
              {
                customProviders: [
                  {
                    id: 'cp-q',
                    endpointUrl: llmUrl,
                    bodyTemplate: { text: '{{text}}' },
                    responsePath: 'out',
                  },
                ],
              },
              {
                SETTINGS_PATH: path.join(tmpDir, 's.json'),
                SETTINGS_LOCK_PATH: path.join(tmpDir, 's.lock'),
              }
            ),
          /FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS/
        );

        // 2. settings-backup.js
        const backupJson = JSON.stringify({
          schemaVersion: 1,
          enabled: true,
          translateThinking: true,
          showThinking: true,
          translateStaticUi: true,
          provider: 'local-llm',
          llmConfig: { baseUrl: llmUrl, model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
          cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', timeoutMs: 20000 },
          customProviders: [],
        });
        assert.throws(() => parseAndValidateImportedSettingsJson(backupJson), /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/);

        // 3. custom-provider.js
        assert.throws(
          () =>
            validateCustomProviderSpec({
              id: 'cp-direct-q',
              endpointUrl: llmUrl,
              bodyTemplate: { text: '{{text}}' },
              responsePath: 'out',
            }),
          RangeError
        );

        // 4. cloud-api.js
        assert.throws(() => validateCloudApiConfig({ preset: 'openai', baseUrl: cloudUrl }), /ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN/);

        // 5. host-capability-adapter.js (both native settingsBridge & fallback ctx.storage)
        assert.equal((await nativeAdapted.saveSettings({ llmConfig: { baseUrl: llmUrl } })).reason, 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
        assert.equal((await fallbackAdapted.saveSettings({ llmConfig: { baseUrl: llmUrl } })).reason, 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
      }
    }
    assert.equal(nativeMock.nativeSaveCalls.length, 0);
    assert.equal(fallbackMock.getWriteCount(), 0);

    // 6. quick-settings-ui.js LLM baseUrl validation rejects all 9 canonical keys (+ auth) across ?, &, #
    const win = new Window({ url: 'http://127.0.0.1:4242/' });
    let uiSaveCalls = 0;
    try {
      const ui = createQuickSettingsUi({
        win,
        doc: win.document,
        translator: {
          getStatus: () => ({
            enabled: true,
            translateThinking: true,
            showThinking: true,
            translateStaticUi: true,
            provider: 'local-llm',
          }),
          getConfigSnapshot: () => ({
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
          subscribeStatus: () => () => {},
          saveSettings: async () => {
            uiSaveCalls += 1;
            return { ok: true };
          },
          retranslateNow: () => {},
        },
        hostCapability: null,
      });
      try {
        ui.openModal();
        const handle = ui.getActiveOverlayHandle();
        assert.ok(handle);

        for (const name of SECRET_QUERY_PARAM_NAMES) {
          for (const sep of separators) {
            const prefix = sep === '&' ? '?a=1&' : sep;
            handle.triggerChange('llmBaseUrl', `http://127.0.0.1:11434/v1${prefix}${name}=plainUISECRET`);
            handle.triggerAction('save-settings');
            await new Promise((r) => setTimeout(r, 0));
            const feedback = findNodeById(handle.getTree(), 'qs-feedback-alert');
            assert.equal(feedback && feedback.variant, 'danger', `Quick Settings UI must reject ${sep}${name}=`);
          }
        }
        assert.equal(uiSaveCalls, 0, 'Quick Settings UI must never call runtime.saveSettings for secret query URLs');
      } finally {
        ui.dispose();
      }
    } finally {
      win.happyDOM.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('I-0113 & I-0120: secret-redactor masks multi-escaped JSON headers, RFC 6750 ~ chars, short values, and all 9 canonical secrets in query + JSON in linear time', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0042', () => {
  // 1. All 8 secret header names across unquoted short (<6), RFC 6750 ~, plain JSON, single/double-escaped JSON, truncated
  for (const header of SECRET_HEADER_NAMES) {
    const cases = [
      { input: `${header}: ab1`, secret: 'ab1' },
      { input: `${header}: ab~SECRET99`, secret: 'ab~SECRET99' },
      { input: `{"${header}": "ab~SEC1"}`, secret: 'ab~SEC1' },
      { input: `{\\"${header}\\": \\"SINGLE_ESC_99\\"}`, secret: 'SINGLE_ESC_99' },
      { input: `{\\\\\\"${header}\\\\\\": \\\\\\"DOUBLE_ESC_99\\\\\\"}`, secret: 'DOUBLE_ESC_99' },
      { input: `{\\\\\\"${header}\\\\\\": \\\\\\"TRUNC_DBL_99`, secret: 'TRUNC_DBL_99' },
    ];
    for (const c of cases) {
      const masked = redactSensitiveText(c.input);
      assert.equal(masked.includes('[REDACTED]'), true, `expected [REDACTED] for ${c.input}`);
      assert.equal(masked.includes(c.secret), false, `secret "${c.secret}" leaked in "${masked}"`);
      const sanitized = sanitizeErrorLocal(new Error(c.input));
      assert.equal(sanitized.code, 'ERR_UNKNOWN');
      assert.equal(sanitized.safeSummary.includes(c.secret), false);
    }
  }

  // 2. All 9 canonical secret names (+ auth) across query (?, &, #) and JSON fields (plain, single-escaped, double-escaped, truncated)
  for (const name of CANONICAL_SECRET_KEY_NAMES) {
    const secret = `VAL_${name.toUpperCase()}_99`;
    const samples = [
      `https://h.example/x?${name}=${secret}&ok=1`,
      `https://h.example/x?ok=1&${name}=${secret}`,
      `https://h.example/x#${name}=${secret}`,
      `{"${name}": "${secret}", "safe": "keep"}`,
      `{'${name}': '${secret}'}`,
      `{\\"${name}\\": \\"${secret}\\"}`,
      `{\\\\\\"${name}\\\\\\": \\\\\\"${secret}\\\\\\"}`,
      `{"${name}": "xy"}`,
      `{"${name}": "${secret}`,
    ];
    for (const sample of samples) {
      const masked = redactSensitiveText(sample);
      assert.equal(masked.includes('[REDACTED]'), true, `expected [REDACTED] for ${sample}`);
      assert.equal(masked.includes(secret), false, `leaked ${secret} in ${masked}`);
      if (sample.includes('"safe": "keep"')) {
        assert.equal(masked.includes('"safe": "keep"'), true, `unrelated field corrupted in ${masked}`);
      }
    }
  }

  // 3. Structural non-secret values (null, empty string, nested object) preserved while nested secrets redacted
  assert.equal(redactSensitiveText('{"key": null, "password": ""}'), '{"key": null, "password": ""}');
  const nestedObjMasked = redactSensitiveText('{"token": {"access_token": "NESTED_SECRET_123"}}');
  assert.equal(nestedObjMasked.includes('NESTED_SECRET_123'), false);
  assert.equal(nestedObjMasked.includes('[REDACTED]'), true);
  assert.equal(redactSensitiveText('{"x-api-key": null}'), '{"x-api-key": null}');
  assert.equal(redactSensitiveText('{"x-api-key": Bearer tok~999}').includes('tok~999'), false);
  assert.equal(redactSensitiveText('{"x-api-key": Basic dXNlcjpwYXNz}').includes('dXNlcjpwYXNz'), false);
  assert.equal(redactSensitiveText('{"x-api-key": "abc\nnext line"}').includes('abc'), false);
  assert.equal(redactSensitiveText('{\\"x-api-key\\": \\"abc\\\\\\"}\n').includes('abc'), false);
  // Mismatched quote / missing separator after quoted secret key leaves non-secret syntax intact
  assert.equal(redactSensitiveText('"token\' no-close and "token" without-sep'), '"token\' no-close and "token" without-sep');

  // Quoted values after Authorization: Bearer/Basic
  const quotedAuthSamples = [
    { input: 'Authorization: Bearer "SECRET_123"', leak: 'SECRET_123' },
    { input: "Authorization: Bearer 'SECRET_456'", leak: 'SECRET_456' },
    { input: 'Authorization: Basic "SECRET_789"', leak: 'SECRET_789' },
  ];
  for (const s of quotedAuthSamples) {
    const out = redactSensitiveText(s.input);
    assert.equal(out.includes(s.leak), false, `leaked ${s.leak} in ${out}`);
    assert.equal(out.includes('[REDACTED]'), true);
  }

  // Truncated nested escaped JSON error strings are blocked with Zero-Raw-Echo by sanitizeErrorLocal
  const truncNestedSamples = [
    {
      input: '{"outer1":"{\\"api_key\\": \\"TRUNC1","outer2":"{\\"password\\":\\"LEAKED_PW_99\\"}"}',
      leaks: ['TRUNC1', 'LEAKED_PW_99'],
    },
    {
      input: '{"outer1":"{\\"api_key\\": \\"TRUNC1","outer2":"{\\"x-api-key\\":\\"LEAKED_XAPI_99\\"}"}',
      leaks: ['TRUNC1', 'LEAKED_XAPI_99'],
    },
    {
      input: '{"outer1":"{\\"api_key\\": \\"TRUNC\\\\","outer2":"{\\"password\\":\\"LEAKED_BS_99\\"}"}',
      leaks: ['TRUNC', 'LEAKED_BS_99'],
    },
    {
      input: '{"a":"\\"{\\\\\\"token\\\\\\": \\\\\\"TRUNC2\\"","b":"\\"{\\\\\\"secret\\\\\\":\\\\\\"LEAKED_DBL_99\\\\\\"}\\""}',
      leaks: ['TRUNC2', 'LEAKED_DBL_99'],
    },
  ];
  for (const s of truncNestedSamples) {
    const sanitized = sanitizeErrorLocal(new Error(s.input));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.reason, 'ERR_UNKNOWN');
    for (const leak of s.leaks) {
      assert.equal(sanitized.safeSummary.includes(leak), false, `leaked ${leak} in ${sanitized.safeSummary}`);
    }
  }

  // 4. Linear-time ReDoS guard across adversarial multi-escape / backslash inputs
  const adversarials = [
    '{\\\\\\"x-api-key\\\\\\": \\\\\\"' + 'a\\'.repeat(25000),
    '{"password": "' + '\\'.repeat(50000),
    '{\\"token\\": \\"' + '\\\\\\"'.repeat(8000),
  ];
  for (const adv of adversarials) {
    const t0 = Date.now();
    const out = redactSensitiveText(adv);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 250, `secret-redactor exceeded linear time budget (${elapsed}ms)`);
    assert.ok(out.includes('[REDACTED]'));
  }
}));

test('I-0114 & I-0118: host/addon-registry eliminates existsSync and rejects ADDONS_DIR NTFS junction and dangling symlinks fail-closed', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0043', async () => {
  // 1. Static source invariant: ZERO fs.existsSync across all host/*.js files
  for (const fileName of ['addon-registry.js', 'config-store.js', 'cli.js', 'paths.js']) {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'host', fileName), 'utf8');
    assert.equal(/\bexistsSync\s*\(/.test(src), false, `host/${fileName} must not call existsSync`);
  }

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-reg-fs-safety-'));
  const outsideDir = path.join(tmpBase, 'outside-victim');
  const junctionAddonsDir = path.join(tmpBase, 'addons.d');
  const danglingManifest = path.join(tmpBase, 'addons-dangling', 'ko-thought-translator.json');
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

  fs.mkdirSync(outsideDir, { recursive: true });
  fs.mkdirSync(path.dirname(danglingManifest), { recursive: true });
  const victimFile = path.join(outsideDir, 'ko-thought-translator.json');
  fs.writeFileSync(victimFile, JSON.stringify({ victim: true }), 'utf8');

  // Create live directory symlink/NTFS junction at ADDONS_DIR pointing outside
  symlinkDirPortable(outsideDir, junctionAddonsDir);

  // Create dangling symlink/junction directly at MANIFEST_PATH (existsSync === false, lstatSync.isSymbolicLink() === true)
  const missingTarget = path.join(tmpBase, 'gone-target');
  fs.mkdirSync(missingTarget, { recursive: true });
  symlinkDirPortable(missingTarget, danglingManifest);
  fs.rmdirSync(missingTarget);
  assert.equal(fs.existsSync(danglingManifest), false);
  assert.equal(fs.lstatSync(danglingManifest).isSymbolicLink(), true);

  const junctionManifestPath = path.join(junctionAddonsDir, 'ko-thought-translator.json');
  const lockPath = path.join(tmpBase, 'addons.lock');
  const safeSettingsPath = path.join(tmpBase, 'ko_translator_settings.json');
  const safeSettingsLockPath = path.join(tmpBase, 'ko_translator_settings.lock');

  try {
    // 2. ADDONS_DIR NTFS junction: readRegisteredManifest, loadSourceAddonManifest, unregisterAddonManifest, CLI --uninstall/--rollback MUST fail closed
    assert.throws(() => readRegisteredManifest(junctionManifestPath), /ERR_SETTINGS_SYMLINK_FORBIDDEN/);
    assert.throws(() => loadSourceAddonManifest(junctionManifestPath), /ERR_SETTINGS_SYMLINK_FORBIDDEN/);
    assert.throws(
      () =>
        unregisterAddonManifest({
          ADDONS_DIR: junctionAddonsDir,
          MANIFEST_PATH: junctionManifestPath,
          ADDONS_LOCK_PATH: lockPath,
        }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    assert.equal(fs.existsSync(victimFile), true, 'victim file outside ADDONS_DIR junction must remain intact after unregisterAddonManifest');

    await assert.rejects(
      () =>
        runCli(['--uninstall'], {
          ADDONS_DIR: junctionAddonsDir,
          MANIFEST_PATH: junctionManifestPath,
          ADDONS_LOCK_PATH: lockPath,
          SETTINGS_PATH: safeSettingsPath,
          SETTINGS_LOCK_PATH: safeSettingsLockPath,
        }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    await assert.rejects(
      () =>
        runCli(['--rollback'], {
          ADDONS_DIR: junctionAddonsDir,
          MANIFEST_PATH: junctionManifestPath,
          ADDONS_LOCK_PATH: lockPath,
          SETTINGS_PATH: safeSettingsPath,
          SETTINGS_LOCK_PATH: safeSettingsLockPath,
        }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );
    assert.equal(fs.existsSync(victimFile), true, 'victim file must remain intact after CLI --uninstall/--rollback');

    // buildStatusReport surfaces path safety failure without reading victim file
    const status = buildStatusReport({
      ADDONS_DIR: junctionAddonsDir,
      MANIFEST_PATH: junctionManifestPath,
      SETTINGS_PATH: safeSettingsPath,
      CONFIG_JSON_PATH: path.join(tmpBase, 'missing-config.json'),
      LOADER_SCRIPT_PATH: path.join(junctionAddonsDir, 'loader.js'),
    });
    assert.equal(status.manifestRegistered, false);
    assert.match(status.manifestValidation.reason, /ERR_SETTINGS_SYMLINK_FORBIDDEN/);
    assert.equal(status.addonHostInstalled, false);

    // 3. Dangling symlink/junction directly at MANIFEST_PATH fails closed
    assert.throws(() => readRegisteredManifest(danglingManifest), /ERR_SETTINGS_SYMLINK_FORBIDDEN/);
    assert.throws(
      () =>
        unregisterAddonManifest({
          ADDONS_DIR: path.dirname(danglingManifest),
          MANIFEST_PATH: danglingManifest,
          ADDONS_LOCK_PATH: lockPath,
        }),
      /ERR_SETTINGS_SYMLINK_FORBIDDEN/
    );

    // 4. Non-directory ADDONS_DIR & directory MANIFEST_PATH rejected
    const fileAsAddonsDir = path.join(tmpBase, 'addons-file');
    fs.writeFileSync(fileAsAddonsDir, 'x', 'utf8');
    assert.throws(
      () =>
        unregisterAddonManifest({
          ADDONS_DIR: fileAsAddonsDir,
          MANIFEST_PATH: path.join(fileAsAddonsDir, 'ko-thought-translator.json'),
          ADDONS_LOCK_PATH: lockPath,
        }),
      /ERR_SETTINGS_NON_DIRECTORY/
    );

    const safeAddonsDir = path.join(tmpBase, 'safe-addons');
    const dirAsManifest = path.join(safeAddonsDir, 'ko-thought-translator.json');
    fs.mkdirSync(dirAsManifest, { recursive: true });
    assert.throws(
      () =>
        unregisterAddonManifest({
          ADDONS_DIR: safeAddonsDir,
          MANIFEST_PATH: dirAsManifest,
          ADDONS_LOCK_PATH: lockPath,
        }),
      /ERR_SETTINGS_NON_REGULAR_FILE/
    );

    // 5. Loader check fails closed on junction ancestor
    assert.equal(isAddonHostLoaderPresent(junctionManifestPath), false);
    assert.equal(readInstalledAddonHostVersion(junctionManifestPath), null);

    // 6. validateAddonManifestContract rejects dangling symlink bundle entry and junction pluginsRootDir
    const pluginsRoot = path.join(tmpBase, 'plugins');
    const pluginDir = path.join(pluginsRoot, 'ko-thought-translator');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    const danglingEntry = path.join(pluginDir, 'src', 'index.js');
    const goneEntryDir = path.join(tmpBase, 'gone-entry');
    fs.mkdirSync(goneEntryDir, { recursive: true });
    symlinkDirPortable(goneEntryDir, danglingEntry);
    fs.rmdirSync(goneEntryDir);

    const srcManifest = loadSourceAddonManifest(path.join(REPO_ROOT, 'addon-manifest.v4.json'));
    const danglingRes = validateAddonManifestContract(srcManifest, pluginsRoot, { checkFilesExist: true });
    assert.equal(danglingRes.ok, false);
    assert.equal(danglingRes.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');

    // Also reject non-file entry script (directory) and non-directory parent component (F-7 ENOTDIR safety)
    fs.unlinkSync(danglingEntry);
    fs.mkdirSync(danglingEntry, { recursive: true });
    const dirEntryRes = validateAddonManifestContract(srcManifest, pluginsRoot, { checkFilesExist: true });
    assert.equal(dirEntryRes.ok, false);
    assert.equal(dirEntryRes.reason, 'ERR_ENTRY_SCRIPT_NOT_FOUND');

    const fileAsParentDir = path.join(pluginDir, 'not-a-dir');
    fs.writeFileSync(fileAsParentDir, 'file', 'utf8');
    const enotdirRes = validateAddonManifestContract(
      { ...srcManifest, entry: { rendererBundle: { rootDir: 'not-a-dir', entryFile: 'index.js', format: 'cjs' } } },
      pluginsRoot,
      { checkFilesExist: true }
    );
    assert.equal(enotdirRes.ok, false);
    assert.equal(enotdirRes.reason, 'ERR_ENTRY_SCRIPT_NOT_FOUND');

    // Also reject junction pluginsRootDir
    const junctionPluginsRoot = path.join(tmpBase, 'junction-plugins-root');
    const realPluginsRoot = path.join(tmpBase, 'real-plugins-root');
    fs.cpSync(path.join(REPO_ROOT, 'src'), path.join(realPluginsRoot, 'ko-thought-translator', 'src'), { recursive: true });
    symlinkDirPortable(realPluginsRoot, junctionPluginsRoot);
    try {
      const rootLinkRes = validateAddonManifestContract(srcManifest, junctionPluginsRoot, { checkFilesExist: true });
      assert.equal(rootLinkRes.ok, false);
      assert.equal(rootLinkRes.reason, 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE');
    } finally {
      try {
        fs.unlinkSync(junctionPluginsRoot);
      } catch (_err) {}
    }

    // Also ensure registerAddonManifest fails closed if ADDONS_DIR is a junction
    const regFail = (() => {
      try {
        return registerAddonManifest({
          SOURCE_MANIFEST_PATH: path.join(REPO_ROOT, 'addon-manifest.v4.json'),
          PLUGINS_ROOT_DIR: realPluginsRoot,
          ADDONS_DIR: junctionAddonsDir,
          MANIFEST_PATH: junctionManifestPath,
          ADDONS_LOCK_PATH: lockPath,
        });
      } catch (err) {
        return { threw: err.message };
      }
    })();
    assert.match(String(regFail.threw || regFail.reason), /ERR_SETTINGS_SYMLINK_FORBIDDEN/);
  } finally {
    for (const p of [danglingManifest, junctionAddonsDir]) {
      try {
        fs.unlinkSync(p);
      } catch (_err) {}
    }
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}));

test('I-0121: enqueueBatchGroup outer catch enforces epoch & effectiveId guard (reports active unexpected error, suppresses stale error)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0044', async () => {
  const reportedErrors = [];
  let resolveBatch = null;
  let throwOnCacheSet = false;
  let switchProviderInsideCacheSet = false;
  let stalePostprocessThrowCount = 0;

  const reg = createProviderRegistry();
  reg.registerProvider({
    id: 'batch-prov',
    label: 'Batch Prov',
    supportsRemote: true,
    maxConcurrency: 2,
    maxBatchItems: 4,
    batchWindowMs: 5,
    translate: async () => '단건',
    translateBatch() {
      return new Promise((resolve) => {
        resolveBatch = resolve;
      });
    },
  });

  let svc = null;
  const sharedMemCache = new Map();
  const origSet = sharedMemCache.set.bind(sharedMemCache);
  sharedMemCache.set = (k, v) => {
    if (throwOnCacheSet) {
      if (switchProviderInsideCacheSet && svc) {
        stalePostprocessThrowCount += 1;
        svc.syncDesiredProviderFromExternal('custom-not-yet');
      }
      throw new Error('UNEXPECTED_BATCH_POSTPROCESS_FAILURE');
    }
    return origSet(k, v);
  };

  svc = createTranslationService({
    registry: reg,
    defaultProviderId: 'batch-prov',
    sharedMemCache,
    onTranslationError: (err, providerId) => {
      reportedErrors.push({ message: err.message, providerId });
    },
  });

  try {
    // 1. Active context: unexpected post-process exception in enqueueBatchGroup reaches outer catch AND IS reported
    throwOnCacheSet = true;
    const p1 = svc.translateText('Active batch sentence one for error test.');
    const p2 = svc.translateText('Active batch sentence two for error test.');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(resolveBatch, 'batch request must have started');
    resolveBatch(['첫 번째 번역 결과입니다.', '두 번째 번역 결과입니다.']);
    await Promise.all([p1, p2]);
    assert.equal(reportedErrors.length, 1, 'active batch outer-catch error must be reported with valid epoch & effectiveId');
    assert.equal(reportedErrors[0].providerId, 'batch-prov');
    assert.equal(reportedErrors[0].message, 'UNEXPECTED_BATCH_POSTPROCESS_FAILURE');

    // 2. Stale context AFTER passing line 689 early-abort check:
    // resolveBatch runs while still active, enters post-processing (sharedMemCache.set), switches provider
    // (bumping epoch), and throws into enqueueBatchGroup outer .catch(:730) -> 0 stale errors reported.
    reportedErrors.length = 0;
    resolveBatch = null;
    switchProviderInsideCacheSet = true;
    const p3 = svc.translateText('Stale batch sentence one before switch.');
    const p4 = svc.translateText('Stale batch sentence two before switch.');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(resolveBatch);

    resolveBatch(['구 컨텍스트 번역 1', '구 컨텍스트 번역 2']);
    await Promise.all([p3, p4]);
    assert.equal(
      stalePostprocessThrowCount,
      1,
      'post-processing must pass line 689 and throw into enqueueBatchGroup outer catch under stale epoch'
    );
    assert.equal(reportedErrors.length, 0, 'stale batch post-process error must report 0 errors after provider switch');
  } finally {
    svc.dispose();
  }
}));

test('I-0122: translation-service immediately aborts active single and batch requests on EVERY effective provider change path without bootstrap', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0045', async () => {
  const deactivated = [];
  let activeSingleSignal = null;
  let activeBatchSignal = null;

  function makeProvider(id, tag) {
    return {
      id,
      label: `${id}-${tag}`,
      supportsRemote: true,
      maxConcurrency: 2,
      maxBatchItems: 4,
      batchWindowMs: 5,
      onDeactivate() {
        deactivated.push(`${id}:${tag}`);
      },
      translate(_text, ctx) {
        activeSingleSignal = ctx.signal;
        return new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve(''), { once: true });
        });
      },
      translateBatch(_texts, ctx) {
        activeBatchSignal = ctx.signal;
        return new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve([]), { once: true });
        });
      },
    };
  }

  function makeSingleOnlyProvider(id, tag) {
    return {
      id,
      label: `${id}-${tag}`,
      supportsRemote: true,
      maxConcurrency: 2,
      onDeactivate() {
        deactivated.push(`${id}:${tag}`);
      },
      translate(_text, ctx) {
        activeSingleSignal = ctx.signal;
        return new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve(''), { once: true });
        });
      },
    };
  }

  const reg = createProviderRegistry();
  reg.registerProvider(makeProvider('prov-a', 'v1'));
  reg.registerProvider(makeSingleOnlyProvider('prov-single', 'v1'));

  const svc = createTranslationService({
    registry: reg,
    defaultProviderId: 'prov-a',
  });

  try {
    // Path 1: syncDesiredProviderFromExternal('custom-not-yet') aborts active batch request immediately
    const b1 = svc.translateText('Unregistered sync batch item one.');
    const b2 = svc.translateText('Unregistered sync batch item two.');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(activeBatchSignal && !activeBatchSignal.aborted);

    svc.syncDesiredProviderFromExternal('custom-not-yet');
    assert.equal(activeBatchSignal.aborted, true, 'syncDesiredProviderFromExternal(unregistered) must abort active batch signal');
    assert.ok(deactivated.includes('prov-a:v1'));
    await Promise.all([b1, b2]);

    // Path 2: syncDesiredProviderFromExternal('custom-not-yet') aborts active single request immediately
    svc.setProvider('prov-single', { persist: false });
    activeSingleSignal = null;
    const s1 = svc.translateText('Unregistered sync single item.');
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(activeSingleSignal && !activeSingleSignal.aborted);

    svc.syncDesiredProviderFromExternal('another-unregistered');
    assert.equal(activeSingleSignal.aborted, true, 'syncDesiredProviderFromExternal(unregistered) must abort active single signal');
    await s1;

    // Path 3: registry.unregisterProvider(activeId) aborts active batch request immediately
    svc.setProvider('prov-a', { persist: false });
    activeBatchSignal = null;
    const b3 = svc.translateText('Unregister active provider batch one.');
    const b4 = svc.translateText('Unregister active provider batch two.');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(activeBatchSignal && !activeBatchSignal.aborted);

    reg.unregisterProvider('prov-a');
    assert.equal(activeBatchSignal.aborted, true, 'registry.unregisterProvider must abort active batch signal');
    await Promise.all([b3, b4]);

    // Path 4: registry.registerProvider replacing active provider aborts old instance's active request immediately
    reg.registerProvider(makeProvider('prov-a', 'v2'));
    svc.setProvider('prov-a', { persist: false });
    activeBatchSignal = null;
    const b5 = svc.translateText('Replace active provider batch one.');
    const b6 = svc.translateText('Replace active provider batch two.');
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(activeBatchSignal && !activeBatchSignal.aborted);

    // Registering an unrelated provider must NOT abort prov-a
    reg.registerProvider(makeSingleOnlyProvider('unrelated-prov', 'v1'));
    assert.equal(activeBatchSignal.aborted, false, 'registering an unrelated provider must not abort active request');

    // Replacing prov-a itself MUST abort old prov-a:v2 immediately
    reg.registerProvider(makeProvider('prov-a', 'v3'));
    assert.equal(activeBatchSignal.aborted, true, 'replacing active provider in registry must abort active request');
    assert.ok(deactivated.includes('prov-a:v2'));
    await Promise.all([b5, b6]);

    // Path 5: unregistering active single-only provider aborts single inflight immediately
    svc.setProvider('prov-single', { persist: false });
    activeSingleSignal = null;
    const s2 = svc.translateText('Unregister active single provider.');
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(activeSingleSignal && !activeSingleSignal.aborted);
    reg.unregisterProvider('prov-single');
    assert.equal(activeSingleSignal.aborted, true, 'unregistering active single provider must abort active single signal');
    await s2;

    // Path 6 (F-3): Batch where one item settles from cache before dequeue MUST still abort batchCtrl on bumpEpoch/dispose
    const cachedBatchReg = createProviderRegistry();
    let releaseBlocker = null;
    let queuedBatchSignal = null;
    cachedBatchReg.registerProvider({
      id: 'cache-race-batch',
      label: 'Cache Race Batch',
      supportsRemote: true,
      maxConcurrency: 1,
      maxBatchItems: 4,
      batchWindowMs: 5,
      translate: () => new Promise((r) => { releaseBlocker = r; }),
      translateBatch(_texts, ctx) {
        queuedBatchSignal = ctx.signal;
        return new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve([]), { once: true });
        });
      },
    });
    const sharedCache = new Map();
    const raceSvc = createTranslationService({
      registry: cachedBatchReg,
      defaultProviderId: 'cache-race-batch',
      sharedMemCache: sharedCache,
    });
    try {
      // Occupy the single concurrency slot with a 1-item batch (runs via single path)
      const blocker = raceSvc.translateText('Blocker sentence occupying single slot.');
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(releaseBlocker);

      // Enqueue a 3-item batch while slot is busy
      const qA = raceSvc.translateText('Queued batch item alpha.');
      const qB = raceSvc.translateText('Queued batch item beta.');
      const qC = raceSvc.translateText('Queued batch item gamma.');
      await new Promise((r) => setTimeout(r, 20));

      // Populate cache for item alpha BEFORE the batch dequeues
      sharedCache.set('cache-race-batch\u0000Queued batch item alpha.', '알파 캐시 번역');
      releaseBlocker('블로커 번역 완료');
      await blocker;
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(queuedBatchSignal && !queuedBatchSignal.aborted, 'queued batch must be running for beta & gamma');

      raceSvc.bumpEpoch();
      assert.equal(queuedBatchSignal.aborted, true, 'batchCtrl must abort even when an earlier batch item settled from cache');
      await Promise.all([qA, qB, qC]);
    } finally {
      raceSvc.dispose();
    }
  } finally {
    svc.dispose();
  }
}));

test('I-0126: scripts/check-public-text-hygiene.js detects vulnerable symbols, paths, bypass syntax, audit IDs, and unfinished PR verification', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0046', (t) => {
  // 1. Detects all forbidden disclosure classes in commit / PR / release-note text
  const dirtySamples = [
    { kind: 'commit', text: 'fix: reject raw @ userinfo and non-canonical slashes in endpoint-validator', expectedRule: 'internal-module-name' },
    { kind: 'commit', text: 'fix: replace existsSync with lstatNoFollow in host/config-store.js:117', expectedRule: 'internal-source-path' },
    { kind: 'commit', text: 'fix: resolve I-0126 and SEC-01 from Wave 24', expectedRule: 'internal-audit-id' },
    { kind: 'pr', text: '## Verification\n- CI 검증 진행', expectedRule: 'unfinished-verification' },
    { kind: 'release-note', text: '보안 수정\u000b제어문자', expectedRule: 'control-char' },
    { kind: 'doc', text: '내부 경로 C:\\Users\\dev\\repo 및 https://sonar.internal.example', expectedRule: 'local-or-internal-infra' },
    { kind: 'release-note', text: 'fix ReDoS and SSRF issue', expectedRule: 'exploit-or-bypass-syntax' },
  ];
  for (const s of dirtySamples) {
    const violations = scanPublicText(s.text, { kind: s.kind, source: 'unit' });
    assert.ok(violations.length > 0, `expected violations for: ${s.text}`);
    assert.ok(
      violations.some((v) => v.rule === s.expectedRule),
      `expected rule ${s.expectedRule} in ${JSON.stringify(violations)}`
    );
  }

  // 2. Clean generalized commit, PR, and release note pass with 0 violations
  const cleanPr = [
    '## Why',
    '- 설정 저장과 파일시스템 접근 전반의 검증 일관성을 강화하고 번역 엔진 전환 시 진행 중 요청을 즉시 정리합니다.',
    '## Verification',
    '- `npm test`: 전체 단위 테스트 통과 (0 fail, 0 skipped)',
  ].join('\n');
  assert.deepEqual(scanPublicText(cleanPr, { kind: 'pr', source: 'clean-pr' }), []);
  assert.deepEqual(scanPublicText('fix(security): harden settings validation and filesystem path checks', { kind: 'commit' }), []);

  // 3. assertSafeGitRange blocks CLI option injection
  assert.throws(() => assertSafeGitRange('--exec=evil'), /ERR_INVALID_GIT_RANGE/);
  assert.throws(() => assertSafeGitRange('-n'), /ERR_INVALID_GIT_RANGE/);
  assert.throws(() => assertSafeGitRange(''), /ERR_INVALID_GIT_RANGE/);
  assert.throws(() => assertSafeGitRange('a..b..c'), /ERR_INVALID_GIT_RANGE/);
  assert.throws(() => assertSafeGitRange('HEAD..-evil'), /ERR_INVALID_GIT_RANGE/);
  assert.equal(assertSafeGitRange('HEAD~1..HEAD'), 'HEAD~1..HEAD');

  // 4. Repository release notes pass with 0 violations
  const relRes = scanReleaseNotesDir(REPO_ROOT);
  assert.ok(relRes.scanned >= 37);
  assert.deepEqual(relRes.violations, []);

  // 5. Isolated synthetic git repo tests scanCommitRange (shallow-clone & tarball safe) + parseCliArgs + runHygieneCheck + CLI subprocess
  const gitProbe = require('node:child_process').spawnSync('git', ['--version'], { stdio: 'ignore' });
  if (gitProbe.error && gitProbe.error.code === 'ENOENT') {
    if (process.env.CI === 'true') {
      assert.fail('git binary is required in CI');
    }
    t.skip('git binary not available in PATH');
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-hygiene-'));
  try {
    const gitRepoDir = path.join(tmpDir, 'synthetic-repo');
    fs.mkdirSync(gitRepoDir, { recursive: true });
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    };
    execFileSync('git', ['init'], { cwd: gitRepoDir, env: gitEnv, shell: false });
    fs.writeFileSync(path.join(gitRepoDir, 'a.txt'), 'v1\n', 'utf8');
    execFileSync('git', ['add', 'a.txt'], { cwd: gitRepoDir, env: gitEnv, shell: false });
    execFileSync('git', ['commit', '-m', 'chore: initial clean commit'], { cwd: gitRepoDir, env: gitEnv, shell: false });
    fs.writeFileSync(path.join(gitRepoDir, 'a.txt'), 'v2\n', 'utf8');
    execFileSync('git', ['add', 'a.txt'], { cwd: gitRepoDir, env: gitEnv, shell: false });
    execFileSync('git', ['commit', '-m', 'fix: replace existsSync in host/config-store.js for I-0126'], {
      cwd: gitRepoDir,
      env: gitEnv,
      shell: false,
    });

    const dirtyCommitRes = scanCommitRange('HEAD~1..HEAD', { cwd: gitRepoDir });
    assert.equal(dirtyCommitRes.scanned, 1);
    assert.ok(dirtyCommitRes.violations.length >= 3, 'dirty synthetic commit must be caught by scanCommitRange');

    const cleanFile = path.join(tmpDir, 'clean.md');
    const dirtyFile = path.join(tmpDir, 'dirty.md');
    fs.writeFileSync(cleanFile, '일반화된 보안 강화 요약입니다.\n', 'utf8');
    fs.writeFileSync(dirtyFile, 'existsSync 제거 및 I-0126 수정\n', 'utf8');

    const parsed = parseCliArgs(['--release-notes', '--file', cleanFile, '--env-var', 'MY_PR', '--commit-range', 'HEAD~1..HEAD', '--kind', 'pr']);
    assert.equal(parsed.releaseNotes, true);
    assert.deepEqual(parsed.files, [cleanFile]);
    assert.deepEqual(parsed.envVars, ['MY_PR']);
    assert.equal(parsed.commitRange, 'HEAD~1..HEAD');
    assert.equal(parsed.kind, 'pr');

    const okRun = runHygieneCheck(
      { releaseNotes: false, files: [cleanFile], envVars: ['MY_PR'], commitRange: null, kind: 'pr' },
      { env: { MY_PR: cleanPr } }
    );
    assert.equal(okRun.ok, true);
    assert.equal(okRun.scanned, 2);

    const failRun = runHygieneCheck(
      { releaseNotes: false, files: [dirtyFile], envVars: [], commitRange: 'HEAD~1..HEAD', kind: 'pr' },
      { repoRoot: gitRepoDir, env: {} }
    );
    assert.equal(failRun.ok, false);
    assert.ok(failRun.violationCount >= 4);

    // Subprocess CLI exit 0 on clean release notes and exit 1 on dirty file or invalid git range
    const cliOut = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'check-public-text-hygiene.js')], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      shell: false,
    });
    assert.equal(JSON.parse(cliOut).ok, true);

    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [path.join(REPO_ROOT, 'scripts', 'check-public-text-hygiene.js'), '--file', dirtyFile, '--kind', 'pr'],
          { cwd: REPO_ROOT, encoding: 'utf8', shell: false }
        ),
      (err) => err && err.status === 1
    );
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [path.join(REPO_ROOT, 'scripts', 'check-public-text-hygiene.js'), '--commit-range', '--bad-flag'],
          { cwd: REPO_ROOT, encoding: 'utf8', shell: false }
        ),
      (err) => err && err.status === 1
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
