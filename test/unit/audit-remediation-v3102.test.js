'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Window } = require('happy-dom');
const { findNodeById, isNodeVisible, isNodeDisabled } = require('./_declarative-ui-helper');

const { redactSensitiveText } = require('../../src/core/secret-redactor');
const {
  formatCloudApiError,
  fetchCloudApiModels,
  probeCloudApiConnection,
  createCloudApiAdapter,
} = require('../../src/adapters/translators/cloud-api');
const { createCustomProviderAdapter } = require('../../src/adapters/translators/custom-provider');
const { createProviderRegistry } = require('../../src/core/provider-registry');
const { createTranslationService } = require('../../src/core/translation-service');
const { createHostCapabilityAdapter, createExternalNavFacade } = require('../../src/adapters/antigravity/host-capability-adapter');
const { parseAndValidateImportedSettingsJson, buildExportableSettingsPayload } = require('../../src/adapters/antigravity/settings-backup');
const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
const { createAntigravityUiLocalizer } = require('../../src/adapters/antigravity/ui-localizer');
const { createAntigravityDictionaryCatalog } = require('../../src/adapters/antigravity/dictionaries');
const { createObserverScheduler } = require('../../src/runtime/observer-scheduler');
const {
  STORAGE_KEYS,
  serializeCacheEntriesToBudget,
  trimCacheJsonToBudget,
  createStoragePort,
} = require('../../src/adapters/antigravity/storage-port');
const { createKoTranslator } = require('../../src/index');
const { assertSafeUpdateBaseUrl, buildUserscriptArgs } = require('../../scripts/build-userscript');
const { assertSafeOutputFilePath } = require('../../scripts/fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('Cloud API exception formatting and host redactor wiring redact secrets across HTTP and thrown error paths', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0009', async () => {
  const hostCalls = [];
  const hostRedactFn = (text) => {
    hostCalls.push(text);
    return String(text).replace(/HOST_PRIVATE_TOKEN_XYZ/g, '[HOST_REDACTED]');
  };

  const formatted = formatCloudApiError(
    new Error('fetch failed with Bearer tok_secret_12345678 and sk-proj-secret_99999999 and HOST_PRIVATE_TOKEN_XYZ'),
    '',
    hostRedactFn
  );
  assert.equal(formatted.includes('tok_secret_12345678'), false);
  assert.equal(formatted.includes('sk-proj-secret_99999999'), false);
  assert.equal(formatted.includes('HOST_PRIVATE_TOKEN_XYZ'), false);
  assert.equal(formatted, '외부 API 요청에 실패했습니다 (ERR_CLOUD_API_REQUEST_FAILED)');

  const modelsErr = await fetchCloudApiModels({
    config: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 5000 },
    fetchFn: async () => {
      throw new Error('network error Authorization: Bearer secret_models_token_12345 HOST_PRIVATE_TOKEN_XYZ');
    },
    hostRedactFn,
  });
  assert.equal(modelsErr.ok, false);
  assert.equal(modelsErr.reason.includes('secret_models_token_12345'), false);
  assert.equal(modelsErr.reason.includes('HOST_PRIVATE_TOKEN_XYZ'), false);

  const modelsHttpErr = await fetchCloudApiModels({
    config: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 5000 },
    fetchFn: async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: { message: 'bad key HOST_PRIVATE_TOKEN_XYZ sk-live-abcdef123456' } }),
    }),
    hostRedactFn,
  });
  assert.equal(modelsHttpErr.ok, false);
  assert.equal(modelsHttpErr.reason.includes('HOST_PRIVATE_TOKEN_XYZ'), false);
  assert.equal(modelsHttpErr.reason.includes('sk-live-abcdef123456'), false);

  const probeErr = await probeCloudApiConnection({
    config: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 5000 },
    fetchFn: async () => {
      throw new Error('upstream failed x-api-key="probe_secret_987654" HOST_PRIVATE_TOKEN_XYZ');
    },
    hostRedactFn,
  });
  assert.equal(probeErr.ok, false);
  assert.equal(probeErr.reason.includes('probe_secret_987654'), false);
  assert.equal(probeErr.reason.includes('HOST_PRIVATE_TOKEN_XYZ'), false);

  const adapter = createCloudApiAdapter({
    cloudApiConfigPort: {
      getCloudApiConfig: () => ({
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        timeoutMs: 5000,
      }),
    },
    fetchFn: async () => {
      throw new Error('socket fail Bearer adapter_secret_token_999 HOST_PRIVATE_TOKEN_XYZ');
    },
    hostRedactFn,
  });
  await assert.rejects(
    () => adapter.translate('Hello world'),
    (err) => {
      assert.equal(err.message.includes('adapter_secret_token_999'), false);
      assert.equal(err.message.includes('HOST_PRIVATE_TOKEN_XYZ'), false);
      return true;
    }
  );
}));

test('Secret redactor masks quoted headers, Basic auth, and URL secret queries, and bootstrap always applies built-in redaction fallback', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0010', async () => {
  const quoted = redactSensitiveText('x-api-key="custom_key_abc+def/123=" and x-goog-api-key=\'goog_sec+123/=\'');
  assert.equal(quoted.includes('custom_key_abc+def/123='), false);
  assert.equal(quoted.includes('goog_sec+123/='), false);

  const basic = redactSensitiveText('Authorization: Basic dXNlcjpwYXNzMTIzNDU= and Bearer "quoted_bearer_token_999"');
  assert.equal(basic.includes('dXNlcjpwYXNzMTIzNDU='), false);
  assert.equal(basic.includes('quoted_bearer_token_999'), false);

  const queryRedacted = redactSensitiveText(
    'GET https://api.example.com/v1?api_key=my_custom_secret_12345&token=tok_xyz_987&access_token=at_555&secret=sec_777&auth=au_888 failed'
  );
  for (const leaked of ['my_custom_secret_12345', 'tok_xyz_987', 'at_555', 'sec_777', 'au_888']) {
    assert.equal(queryRedacted.includes(leaked), false, `secret query value ${leaked} must be redacted`);
  }
  assert.match(queryRedacted, /api_key=\[REDACTED\]/);

  // Empty/null input and non-string/throwing hostRedactFn fall back safely to built-in redaction
  assert.equal(redactSensitiveText(''), '');
  assert.equal(redactSensitiveText(null), '');
  assert.equal(
    redactSensitiveText('Bearer tok_fallback_123456', () => 42).includes('tok_fallback_123456'),
    false
  );
  assert.equal(
    redactSensitiveText('Bearer tok_throw_123456', () => {
      throw new Error('host redactor crashed');
    }).includes('tok_throw_123456'),
    false
  );

  // Standalone runtime (no hostCapability.security.redactText) MUST still redact lastError
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  const runtime = createKoTranslator({
    win,
    doc,
    settings: {
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: false,
      provider: 'cloud-api',
      cloudApiConfig: {
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        timeoutMs: 5000,
      },
    },
    fetchFn: async () => {
      throw new Error('GET https://api.openai.com/v1?api_key=standalone_secret_999 x-api-key="hdr_secret_888"');
    },
  });

  try {
    runtime.start();
    // Trigger a failing translation via a realistic Thinking .cursor-edit > .leading-relaxed > p container
    const block = doc.createElement('div');
    block.className = 'cursor-edit';
    const inner = doc.createElement('div');
    inner.className = 'leading-relaxed';
    const p = doc.createElement('p');
    p.textContent = 'Trigger secret redaction check on standalone error path.';
    inner.appendChild(p);
    block.appendChild(inner);
    doc.body.appendChild(block);
    runtime.scanAll();
    await new Promise((r) => setTimeout(r, 300));

    const lastErr = runtime.getStatus().lastError || '';
    assert.ok(lastErr.length > 0, 'lastError should be populated from failing cloud fetch');
    assert.equal(lastErr.includes('standalone_secret_999'), false);
    assert.equal(lastErr.includes('hdr_secret_888'), false);
  } finally {
    runtime.dispose();
    win.happyDOM.close();
  }
}));

test('Quick Settings shares single mutual-exclusion save lock across handleSave, handleImportSettings, and handleRecoverWithConfirm', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0011', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;

  const confirmGate = makeDeferred();
  const saveGate = makeDeferred();
  let inFlightSaves = 0;
  let maxConcurrentSaves = 0;
  let totalSaves = 0;

  const validExport = buildExportableSettingsPayload({
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: 'google-translate',
  });

  const v3Ctx = {
    apiVersion: 3,
    version: '3.9.3',
    lifecycle: { onDispose: () => () => {} },
    meta: { pluginId: 'ko-thought-translator', version: '3.10.2', surface: 'desktop' },
    ui: {
      confirm: async () => confirmGate.promise,
      showToast: () => ({ dismiss() {} }),
      createStyleElementSafe: (css) => {
        const el = doc.createElement('style');
        el.textContent = String(css || '');
        return el;
      },
    },
    files: {
      exportText: async () => ({ ok: true }),
      importText: async () => ({
        ok: true,
        cancelled: false,
        name: 'backup.json',
        text: JSON.stringify(validExport),
      }),
    },
    settings: {
      get: () => ({ status: 'ok', data: validExport }),
      onChange: () => () => {},
    },
  };

  const translator = {
    getConfigSnapshot: () => ({ ...validExport, canSaveSettings: true, settingsCorrupted: false }),
    getStatus: () => ({ ...validExport, cacheSize: 5, lastError: null }),
    subscribeStatus: () => () => {},
    saveSettings: async () => {
      totalSaves += 1;
      inFlightSaves += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, inFlightSaves);
      try {
        await saveGate.promise;
        return { ok: true, persisted: true, reason: null };
      } finally {
        inFlightSaves -= 1;
      }
    },
    retranslateNow: () => {},
  };

  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: createHostCapabilityAdapter(v3Ctx),
  });

  try {
    ui.start();
    ui.openModal();
    const handle = ui.getActiveOverlayHandle();

    // 1. Start import -> blocks at confirm dialog
    handle.triggerAction('import-settings');
    await new Promise((r) => setTimeout(r, 15));

    // 2. While import confirm is open, trigger handleSave -> acquires saving lock and awaits saveGate
    handle.triggerAction('save-settings');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(totalSaves, 1);
    assert.equal(maxConcurrentSaves, 1);

    // 3. Approve import while handleSave is still in flight -> MUST NOT re-enter saveSettings or clear handleSave lock
    confirmGate.resolve(true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(totalSaves, 1, 'import must not concurrently call saveSettings while handleSave holds the lock');
    assert.equal(maxConcurrentSaves, 1);
    assert.equal(
      isNodeDisabled(findNodeById(handle.getTree(), 'qs-save-btn'), handle.getState()),
      true,
      'saveBtn must remain locked until handleSave completes'
    );

    // 4. Finish handleSave cleanly
    saveGate.resolve();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(inFlightSaves, 0);
  } finally {
    ui.dispose();
    win.happyDOM.close();
  }
}));

test('createExternalNavFacade and wireUpdatesBar block userinfo spoofing, control chars, private IPs, and non-official release URLs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0012', async () => {
  const opened = [];
  const nav = createExternalNavFacade({
    env: {
      openExternal: async (url) => {
        opened.push(url);
        return { ok: true };
      },
    },
  });

  const blockedUrls = [
    ['https://github.com@evil.example/jaeseongs95/releases', 'ERR_EXTERNAL_URL_USERINFO_FORBIDDEN'],
    ['https://@github.com/jaeseongs95/antigravity-ko-translator/releases', 'ERR_EXTERNAL_URL_USERINFO_FORBIDDEN'],
    ['https://user:pass@github.com/repo', 'ERR_EXTERNAL_URL_USERINFO_FORBIDDEN'],
    ['https://127.0.0.1:8443/internal', 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN'],
    ['https://[::1]/internal', 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN'],
    ['https://10.0.0.1/admin', 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN'],
    ['https://169.254.169.254/latest/meta-data', 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN'],
    ['https://[::ffff:127.0.0.1]/admin', 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN'],
    ['https://localhost/admin', 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN'],
    ['https://printer.local/admin', 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN'],
    ['https://intranet/admin', 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN'],
    ['https://github.com/\nbad', 'ERR_INVALID_EXTERNAL_URL'],
    ['http://github.com/jaeseongs95/antigravity-ko-translator', 'ERR_EXTERNAL_HTTPS_REQUIRED'],
  ];

  for (const [badUrl, expectedReason] of blockedUrls) {
    const res = await nav.openExternal(badUrl);
    assert.equal(res.ok, false, `openExternal must reject ${badUrl}`);
    assert.equal(res.reason, expectedReason, `unexpected reason for ${badUrl}`);
  }
  assert.equal(opened.length, 0);

  const okRes = await nav.openExternal('https://github.com/jaeseongs95/antigravity-ko-translator/releases/tag/v3.10.2');
  assert.equal(okRes.ok, true);
  assert.equal(opened.length, 1);

  // wireUpdatesBar rejects spoofed / third-party releaseUrl and only shows button for official repo releases path
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  let updateListener = null;
  const v3Ctx = {
    apiVersion: 3,
    version: '3.9.3',
    lifecycle: { onDispose: () => () => {} },
    meta: { pluginId: 'ko-thought-translator', version: '3.10.2', surface: 'desktop' },
    ui: { showToast: () => ({ dismiss() {} }) },
    env: { surface: 'desktop', openExternal: async () => ({ ok: true }) },
    updates: {
      getStatus: async () => ({
        ok: true,
        supported: true,
        updateAvailable: true,
        currentVersion: '3.10.1',
        latestVersion: '3.10.2',
        releaseUrl: 'https://github.com@evil.example/jaeseongs95/antigravity-ko-translator/releases/tag/v3.10.2',
      }),
      check: async () => ({ ok: true, supported: true, updateAvailable: false }),
      requestUpdate: async () => ({ ok: true, supported: true, applied: false }),
      onStatusChange: (cb) => {
        updateListener = cb;
        return () => {};
      },
    },
  };
  const validExport = buildExportableSettingsPayload({});
  const translator = {
    getConfigSnapshot: () => ({ ...validExport, canSaveSettings: true }),
    getStatus: () => ({ ...validExport, cacheSize: 0, lastError: null }),
    subscribeStatus: () => () => {},
    saveSettings: async () => ({ ok: true }),
    retranslateNow: () => {},
  };
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: createHostCapabilityAdapter(v3Ctx),
  });
  try {
    ui.start();
    ui.openModal();
    await new Promise((r) => setTimeout(r, 20));
    const handle = ui.getActiveOverlayHandle();
    const isReleaseVisible = () => isNodeVisible(findNodeById(handle.getTree(), 'qs-update-release'), handle.getState());
    assert.equal(isReleaseVisible(), false, 'spoofed userinfo releaseUrl must hide release button');

    updateListener({
      plugin: {
        ok: true,
        supported: true,
        updateAvailable: true,
        currentVersion: '3.10.1',
        latestVersion: '3.10.2',
        releaseUrl: 'https://evil.example/jaeseongs95/antigravity-ko-translator/releases/tag/v3.10.2',
      },
    });
    assert.equal(isReleaseVisible(), false, 'non-github origin releaseUrl must hide release button');

    updateListener({
      plugin: {
        ok: true,
        supported: true,
        updateAvailable: true,
        currentVersion: '3.10.1',
        latestVersion: '3.10.2',
        releaseUrl: 'https://github.com/other/repo/releases/tag/v1.0.0',
      },
    });
    assert.equal(isReleaseVisible(), false, 'other GitHub repo releaseUrl must hide release button');

    updateListener({
      plugin: {
        ok: true,
        supported: true,
        updateAvailable: true,
        currentVersion: '3.10.1',
        latestVersion: '3.10.2',
        releaseUrl: 'https://github.com:8443/jaeseongs95/antigravity-ko-translator/releases/tag/v3.10.2',
      },
    });
    assert.equal(isReleaseVisible(), false, 'non-standard port releaseUrl must hide release button');

    updateListener({
      plugin: {
        ok: true,
        supported: true,
        updateAvailable: true,
        currentVersion: '3.10.1',
        latestVersion: '3.10.2',
        releaseUrl: 'https://[invalid-release-url',
      },
    });
    assert.equal(isReleaseVisible(), false, 'malformed releaseUrl must hide release button');

    updateListener({
      plugin: {
        ok: true,
        supported: true,
        updateAvailable: true,
        currentVersion: '3.10.1',
        latestVersion: '3.10.2',
        releaseUrl: 'https://github.com/jaeseongs95/antigravity-ko-translator/releases/tag/v3.10.2',
      },
    });
    assert.equal(isReleaseVisible(), true, 'official repo releaseUrl must enable release button');
  } finally {
    ui.dispose();
    win.happyDOM.close();
  }
}));

test('build-userscript assertSafeUpdateBaseUrl rejects empty userinfo (@) and returns normalized origin+pathname', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0013', () => {
  for (const badUrl of [
    'https://@github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download',
    'https://user:pass@github.com/repo',
    'https://github.com\\@evil.com/repo',
    'not-a-url-without-scheme',
    'https://[invalid-host/repo',
    `https://${'a'.repeat(64)}.example.com/repo`,
  ]) {
    assert.throws(() => assertSafeUpdateBaseUrl(badUrl), /ERR_INVALID_UPDATE_BASE_URL/);
    assert.throws(
      () =>
        buildUserscriptArgs({
          outDir: os.tmpdir(),
          manifestObj: { permissions: { net: { httpsHosts: ['translate.googleapis.com'] } } },
          updateBaseUrl: badUrl,
        }),
      /ERR_INVALID_UPDATE_BASE_URL/
    );
  }
  const normalized = assertSafeUpdateBaseUrl('https://GITHUB.COM/jaeseongs95/antigravity-ko-translator/releases/latest/download///');
  assert.equal(normalized, 'https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download');
}));

test('fs-safety assertSafeOutputFilePath rejects ASCII control chars (0x00-0x1f, 0x7f) and trailing dots/spaces', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0014', () => {
  const base = os.tmpdir();
  for (const badName of ['bad\nname.txt', 'bad\rname.txt', 'bad\x01name.txt', 'bad\x1fname.txt', 'bad\x7fname.txt', 'bad.txt.', 'bad.txt ']) {
    assert.throws(() => assertSafeOutputFilePath(base, badName), /ERR_RELEASE_UNSAFE_PATH/);
  }
}));

test('settings-backup rejects top-level and llmConfig secrets, non-string fields, unknown cloud presets, and control chars in model', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0015', () => {
  const base = buildExportableSettingsPayload({
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: 'google-translate',
  });

  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...base, apiKey: 'sk-top-level-secret' })),
    /FORBIDDEN_SECRET_FIELD_IN_SETTINGS/
  );
  assert.throws(
    () =>
      parseAndValidateImportedSettingsJson(
        JSON.stringify({ ...base, llmConfig: { ...base.llmConfig, apiKey: 'sk-llm-secret' } })
      ),
    /FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG/
  );

  for (const badLlm of [
    { ...base.llmConfig, baseUrl: 12345 },
    { ...base.llmConfig, apiFormat: 12345 },
    { ...base.llmConfig, model: 12345 },
    { ...base.llmConfig, model: 'gemma3:4b\nmalicious' },
    { ...base.llmConfig, model: 'gemma3\u0000:4b' },
    { ...base.llmConfig, timeoutMs: '15000' },
  ]) {
    assert.throws(
      () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...base, llmConfig: badLlm })),
      /ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG/
    );
  }

  for (const badCloud of [
    { ...base.cloudApiConfig, preset: 'totally-invalid-preset' },
    { ...base.cloudApiConfig, preset: 123 },
    { ...base.cloudApiConfig, baseUrl: 12345 },
    { ...base.cloudApiConfig, model: 12345 },
    { ...base.cloudApiConfig, model: 'gpt-4o\n' },
    { ...base.cloudApiConfig, timeoutMs: '20000' },
  ]) {
    assert.throws(
      () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...base, cloudApiConfig: badCloud })),
      /ERR_SETTINGS_IMPORT_INVALID_CLOUD_CONFIG/
    );
  }
}));

test('CustomProviderAdapter rejects dropped ⟦T#⟧ placeholder tokens and overly amplified outputs without caching', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0016', async () => {
  let mockResponse = '토큰을 누락한 잘못된 번역';
  const adapter = createCustomProviderAdapter(
    {
      id: 'custom-verify',
      endpointUrl: 'http://127.0.0.1:9001/translate',
      bodyTemplate: { q: '{{text}}' },
      responsePath: 'out',
    },
    {
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ out: mockResponse }),
      }),
    }
  );

  const registry = createProviderRegistry();
  registry.registerProvider(adapter);
  const service = createTranslationService({
    registry,
    defaultProviderId: 'custom-verify',
  });

  try {
    // 1. Dropped ⟦T0⟧ token -> rejected, original text preserved, not cached
    const srcWithToken = 'Check `config.json` before saving.';
    const droppedOut = await service.translateText(srcWithToken);
    assert.equal(droppedOut, srcWithToken);
    assert.equal(service.getCacheSize(), 0);

    // 2. Overly amplified output (> 512 chars for tiny source) -> rejected, not cached
    mockResponse = '⟦T0⟧ ' + '가'.repeat(600);
    const amplifiedOut = await service.translateText(srcWithToken);
    assert.equal(amplifiedOut, srcWithToken);
    assert.equal(service.getCacheSize(), 0);

    // 3. Valid output preserving ⟦T0⟧ -> accepted and cached
    mockResponse = '저장하기 전에 ⟦T0⟧ 파일을 확인합니다.';
    const validOut = await service.translateText(srcWithToken);
    assert.equal(validOut, '저장하기 전에 `config.json` 파일을 확인합니다.');
    assert.equal(service.getCacheSize(), 1);
  } finally {
    service.dispose();
  }
}));

test('Quick Settings Tier-2 declarative modal injects zero raw <style> elements and delegates theme rendering to Extenra Closed Shadow DOM', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0017', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  let styleSafeCalls = 0;

  const v3Ctx = {
    apiVersion: 3,
    version: '6.1.0',
    lifecycle: { onDispose: () => () => {} },
    meta: { pluginId: 'ko-thought-translator', version: '6.1.0', surface: 'desktop' },
    theme: {
      getMode: () => 'dark',
      getTokenCss: () => ':host { --ag-surface: #111111; }',
      onDidChange: () => () => {},
    },
    ui: {
      createStyleElementSafe: () => {
        styleSafeCalls += 1;
        return doc.createElement('style');
      },
    },
  };
  const validExport = buildExportableSettingsPayload({});
  const translator = {
    getConfigSnapshot: () => ({ ...validExport, canSaveSettings: true }),
    getStatus: () => ({ ...validExport, cacheSize: 0, lastError: null }),
    subscribeStatus: () => () => {},
    saveSettings: async () => ({ ok: true }),
    retranslateNow: () => {},
  };

  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: createHostCapabilityAdapter(v3Ctx),
  });
  try {
    ui.start();
    assert.equal(ui.openModal(), true);
    assert.equal(ui.getOpenModalRoot(), null);
    assert.equal(styleSafeCalls, 0, 'Tier-2 declarative modal must never construct raw <style> elements');
    assert.equal(doc.querySelectorAll('style').length, 0);
  } finally {
    ui.dispose();
    win.happyDOM.close();
  }
}));

test('Quick Settings recover and clear-cache buttons guard against rapid double-click spawning duplicate confirm dialogs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0018', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;

  const confirmGates = [];
  const v3Ctx = {
    apiVersion: 3,
    version: '6.1.0',
    lifecycle: { onDispose: () => () => {} },
    meta: { pluginId: 'ko-thought-translator', version: '6.1.0', surface: 'desktop' },
    ui: {
      confirm: async () => {
        const d = makeDeferred();
        confirmGates.push(d);
        return d.promise;
      },
      showToast: () => ({ dismiss() {} }),
    },
  };

  const validExport = buildExportableSettingsPayload({});
  const translator = {
    getConfigSnapshot: () => ({ ...validExport, canSaveSettings: true, settingsCorrupted: true }),
    getStatus: () => ({ ...validExport, cacheSize: 12, lastError: null }),
    subscribeStatus: () => () => {},
    saveSettings: async () => ({ ok: true }),
    retranslateNow: () => {},
  };

  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: createHostCapabilityAdapter(v3Ctx),
  });

  try {
    ui.start();
    ui.openModal();
    const handle = ui.getActiveOverlayHandle();

    handle.triggerAction('recover-defaults');
    handle.triggerAction('recover-defaults');
    handle.triggerAction('clear-cache');
    handle.triggerAction('clear-cache');
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(confirmGates.length, 2, 'each action must spawn at most 1 confirm dialog under double-click');
    assert.equal(isNodeDisabled(findNodeById(handle.getTree(), 'qs-recover-btn'), handle.getState()), true);
    assert.equal(isNodeDisabled(findNodeById(handle.getTree(), 'qs-clear-cache-btn'), handle.getState()), true);

    confirmGates[0].resolve(false);
    confirmGates[1].resolve(false);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(isNodeDisabled(findNodeById(handle.getTree(), 'qs-recover-btn'), handle.getState()), false);
    assert.equal(isNodeDisabled(findNodeById(handle.getTree(), 'qs-clear-cache-btn'), handle.getState()), false);
  } finally {
    ui.dispose();
    win.happyDOM.close();
  }
}));

test('TranslationService non-batch single translateText does not leak AbortError into onTranslationError', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0019', async () => {
  const errors = [];
  const registry = createProviderRegistry();
  registry.registerProvider({
    id: 'single-abortable',
    label: 'Single Abortable',
    supportsRemote: true,
    maxConcurrency: 2,
    translate(_text, ctx) {
      return new Promise((_resolve, reject) => {
        const onAbort = () => {
          const err = new Error('The operation was aborted');
          err.name = 'AbortError';
          reject(err);
        };
        if (ctx && ctx.signal) {
          if (ctx.signal.aborted) {
            onAbort();
            return;
          }
          ctx.signal.addEventListener('abort', onAbort, { once: true });
        }
      });
    },
  });

  const service = createTranslationService({
    registry,
    defaultProviderId: 'single-abortable',
    onTranslationError: (err, pid) => {
      errors.push({ err, pid });
    },
  });

  try {
    const ctrl = new AbortController();
    const pending = service.translateText('Cancel me cleanly', { signal: ctrl.signal });
    await new Promise((r) => setTimeout(r, 10));
    ctrl.abort();
    const out = await pending;
    assert.equal(out, 'Cancel me cleanly');
    assert.equal(errors.length, 0, 'normal AbortError must not trigger onTranslationError');
  } finally {
    service.dispose();
  }
}));

test('ui-localizer calls queryAnchor("active-composer") at most once per scan pass across 50 outer buttons', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0020', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;

  const composer = doc.createElement('div');
  composer.setAttribute('data-testid', 'custom-composer');
  doc.body.appendChild(composer);

  for (let i = 0; i < 50; i += 1) {
    const btn = doc.createElement('button');
    btn.textContent = 'Settings';
    btn.setAttribute('title', 'Settings');
    doc.body.appendChild(btn);
  }

  let anchorCalls = 0;
  const localizer = createAntigravityUiLocalizer({
    targetDoc: doc,
    catalog: createAntigravityDictionaryCatalog(),
    queryAnchor: (key) => {
      if (key === 'active-composer') anchorCalls += 1;
      return composer;
    },
  });

  try {
    localizer.localizeStaticUiInRoot(doc.body);
    assert.equal(anchorCalls, 1, 'localizeStaticUiInRoot must call queryAnchor("active-composer") at most once per pass');
  } finally {
    win.happyDOM.close();
  }
}));

test('observer-scheduler skips DOM ancestor traversal for unrelated class attribute mutations', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0021', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;

  const regularDiv = doc.createElement('div');
  doc.body.appendChild(regularDiv);

  let hostIgnoreCalls = 0;
  let scanCalls = 0;
  const scheduler = createObserverScheduler({
    targetWin: win,
    targetDoc: doc,
    selectors: {
      origLabelAttr: 'data-agy-orig-label',
    },
    periodicIntervalMs: 0,
    isEnabled: () => true,
    isHostIgnoredElement: () => {
      hostIgnoreCalls += 1;
      return false;
    },
    onScanAll: () => {
      scanCalls += 1;
    },
  });

  try {
    scheduler.start();
    const ignoreBefore = hostIgnoreCalls;
    const scansBefore = scanCalls;

    for (let i = 0; i < 20; i += 1) {
      regularDiv.className = `hover-state-${i}`;
    }
    await new Promise((r) => setTimeout(r, 180));

    assert.equal(hostIgnoreCalls, ignoreBefore, 'unrelated class mutations must perform zero isHostIgnoredElement traversals');
    assert.equal(scanCalls, scansBefore, 'unrelated class mutations must not schedule scans');

    // Orig-label element class change STILL triggers scan after appendChild coalesced scan (120ms) fully drains
    const origLabelSpan = doc.createElement('span');
    origLabelSpan.setAttribute('data-agy-orig-label', '1');
    doc.body.appendChild(origLabelSpan);
    await new Promise((r) => setTimeout(r, 220));
    const scansBeforeOrigClass = scanCalls;
    origLabelSpan.className = 'updated-trigger';
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(scanCalls > scansBeforeOrigClass, 'orig-label class mutation must still schedule scan');
  } finally {
    scheduler.dispose();
    win.happyDOM.close();
  }
}));

test('storage-port avoids double stringify->parse and stops early once durable cache budget is saturated', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0022', async () => {
  const entries = [];
  for (let i = 0; i < 3000; i += 1) {
    entries.push([`k-${String(i).padStart(4, '0')}`, `번역 결과 문자열 ${i} `.repeat(4)]);
  }

  const budget = 4096;
  const trimmedDirect = serializeCacheEntriesToBudget(entries, budget);
  assert.ok(trimmedDirect && Buffer.byteLength(trimmedDirect, 'utf8') <= budget);
  const parsedDirect = JSON.parse(trimmedDirect);
  assert.equal(parsedDirect['k-2999'], entries[2999][1], 'most recent entry must be kept');
  assert.equal(parsedDirect['k-0000'], undefined, 'oldest entries beyond budget must be dropped');

  // Verify early termination: entries before the saturation point are never touched
  let readOldestGetterCalls = 0;
  const proxyEntries = entries.map((pair, idx) => {
    if (idx >= 500) return pair;
    return new Proxy(pair, {
      get(target, prop) {
        readOldestGetterCalls += 1;
        return target[prop];
      },
    });
  });
  const earlyOut = serializeCacheEntriesToBudget(proxyEntries, budget);
  assert.ok(earlyOut && Buffer.byteLength(earlyOut, 'utf8') <= budget);
  assert.equal(readOldestGetterCalls, 0, 'serializeCacheEntriesToBudget must break early without scanning thousands of older keys');

  // trimCacheJsonToBudget uses the same early-break serializer
  const trimmedFromJson = trimCacheJsonToBudget(JSON.stringify(Object.fromEntries(entries)), budget);
  assert.equal(trimmedFromJson, trimmedDirect);

  // Edge boundaries of serializeCacheEntriesToBudget: undersized budget, non-array, empty, oversized newest skipped
  assert.equal(serializeCacheEntriesToBudget(entries, 10), null);
  assert.equal(serializeCacheEntriesToBudget(null, 512), null);
  assert.equal(serializeCacheEntriesToBudget([], 512), '{}');
  const skippedHugeNewest = serializeCacheEntriesToBudget(
    [
      ['k-small', '작은 번역'],
      ['k-huge', '가'.repeat(400)],
    ],
    128
  );
  assert.ok(skippedHugeNewest);
  assert.deepEqual(JSON.parse(skippedHugeNewest), { 'k-small': '작은 번역' });

  // TranslationService.flushCache -> storagePort.setCacheEntries end-to-end (durable + read-after-write + local fallback)
  const persisted = new Map();
  const hostStorage = {
    getPersistenceMode: () => 'host-durable',
    getQuota: async () => ({ maxBytes: 24576, usedBytes: 0 }),
    has: async (k) => persisted.has(k),
    get: async (k) => persisted.get(k) || null,
    set: async (k, v) => {
      persisted.set(k, v);
    },
    delete: async (k) => {
      persisted.delete(k);
    },
  };
  const port = createStoragePort({ hostStorage });
  const origParse = JSON.parse;
  let parseCalls = 0;
  JSON.parse = (...args) => {
    parseCalls += 1;
    return origParse(...args);
  };
  try {
    port.setCacheEntries(STORAGE_KEYS.cache, entries);
    // Read-after-write before async durable sync completes still returns serialized cache
    const immediateRead = port.getItem(STORAGE_KEYS.cache);
    assert.ok(typeof immediateRead === 'string' && immediateRead.includes('k-2999'));
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(parseCalls, 0, 'setCacheEntries durable sync must not call JSON.parse on full cache');
    assert.ok(persisted.has(STORAGE_KEYS.cache));
  } finally {
    JSON.parse = origParse;
    port.dispose();
  }

  // TranslationService flushCache invokes storage.setCacheEntries on both durable and local fallback ports
  const localWin = new Window({ url: 'http://127.0.0.1:4242/' });
  const localPort = createStoragePort({ targetWin: localWin });
  const reg = createProviderRegistry();
  reg.registerProvider({
    id: 'mock-flush',
    label: 'Mock Flush',
    supportsRemote: true,
    maxConcurrency: 2,
    async translate(t) {
      return `번역됨: ${t}`;
    },
  });
  const svc = createTranslationService({
    registry: reg,
    storage: localPort,
    defaultProviderId: 'mock-flush',
    cacheStorageKey: STORAGE_KEYS.cache,
    saveDebounceMs: 10,
  });
  try {
    const translated = await svc.translateText('Flush cache through setCacheEntries');
    assert.equal(translated, '번역됨: Flush cache through setCacheEntries');
    await new Promise((r) => setTimeout(r, 40));
    const stored = localPort.getItem(STORAGE_KEYS.cache);
    assert.ok(stored && stored.includes('Flush cache through setCacheEntries'));
    assert.equal(localPort.setCacheEntries('disallowed-key', [['a', 'b']]), false);
  } finally {
    svc.dispose();
    localPort.dispose();
    localWin.happyDOM.close();
  }
}));

test('CI-only SDK parity guard and reference error codes match implementation 1:1', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0023', () => {
  const v393TestSrc = fs.readFileSync(path.join(REPO_ROOT, 'test', 'unit', 'extenra-v393-features.test.js'), 'utf8');
  assert.match(
    v393TestSrc,
    /skip:\s*resolveExtenraRoot\(\)\s*\|\|\s*process\.env\.CI\s*===\s*'true'\s*\?\s*false\s*:/,
    'extenra-v393-features.test.js must guard real SDK parity test with process.env.CI === "true"'
  );

  const cfgDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'reference', 'configuration.md'), 'utf8');
  assert.equal(cfgDoc.includes('`ERR_CLOUD_API_PRESET_HOST_MISMATCH`'), true);
  assert.equal(cfgDoc.includes('`ERR_CLOUD_API_HOST_MISMATCH`'), false);

  const cliDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'reference', 'cli.md'), 'utf8');
  assert.equal(cliDoc.includes('`ERR_INVALID_CONNECT_HOST`'), true);
  assert.equal(cliDoc.includes('`ERR_INVALID_UPDATE_BASE_URL`'), true);
}));
