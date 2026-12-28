'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Window } = require('happy-dom');

const { redactSensitiveText, createCloudApiAdapter } = require('../../src/adapters/translators/cloud-api');
const { createLocalLlmAdapter } = require('../../src/adapters/translators/local-llm');
const { createTranslationService } = require('../../src/core/translation-service');
const { createProviderRegistry } = require('../../src/core/provider-registry');
const { createHostCapabilityAdapter } = require('../../src/adapters/antigravity/host-capability-adapter');
const { createQuickSettingsUi, QUICK_SETTINGS_NODE_IDS, QUICK_SETTINGS_ACTION_IDS } = require('../../src/adapters/antigravity/quick-settings-ui');
const { createDeclarativeOverlayController } = require('./_declarative-ui-helper');
const { validateAddonManifestContract, loadSourceAddonManifest } = require('../../host/addon-registry');
const { buildUserscriptArgs } = require('../../scripts/build-userscript');
const { assertSafeRelativeEntryPath } = require('../../scripts/pack-release');
const { assertSafeLocalPath } = require('../../scripts/fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SOURCE_MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');

test('I-0072: REDACT_SECRET_RE masks base64/JWT/+/:=/= Bearer and x-api-key tokens completely including UI error paths', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0001', async () => {
  const bearerBase64 = 'eyJhbGciOiJIUzI1NiJ9.abc+def/ghi==';
  const apiKeySpecial = 'live:key+part/12345=';
  const googKeySpecial = 'AIzaSyAbc+def/123456==';

  const sample = `Unauthorized: Bearer ${bearerBase64} | x-api-key: ${apiKeySpecial} | x-goog-api-key=${googKeySpecial}`;
  const masked = redactSensitiveText(sample);
  for (const leak of [bearerBase64, 'abc+def', 'ghi==', apiKeySpecial, 'key+part', '12345=', googKeySpecial]) {
    assert.equal(masked.includes(leak), false, `Secret fragment "${leak}" leaked in "${masked}"`);
  }
  assert.ok(masked.includes('[REDACTED]'));

  // End-to-end CloudApiAdapter HTTP 401 error detail redaction
  const adapter = createCloudApiAdapter({
    cloudApiConfigPort: {
      getCloudApiConfig: () => ({
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        timeoutMs: 5000,
      }),
    },
    fetchFn: async () => ({
      ok: false,
      status: 401,
      text: async () =>
        JSON.stringify({
          error: {
            message: `Bad credentials Bearer ${bearerBase64} and x-api-key=${apiKeySpecial}`,
          },
        }),
    }),
  });

  await assert.rejects(
    () => adapter.translate('Checking authentication token handling.'),
    (err) => {
      const msg = String(err && err.message ? err.message : err);
      assert.equal(msg.includes('abc+def'), false, `Bearer tail leaked in error: ${msg}`);
      assert.equal(msg.includes('ghi=='), false, `Bearer padding leaked in error: ${msg}`);
      assert.equal(msg.includes('key+part'), false, `x-api-key leaked in error: ${msg}`);
      assert.equal(msg.includes('Bad credentials'), false, `Raw HTTP body must never echo: ${msg}`);
      assert.match(msg, /API 인증 실패 \(HTTP 401\)/);
      return true;
    }
  );
}));

test('I-0073: buildUserscriptArgs rejects malicious --connect hosts and --update-base-url inputs fail-closed', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0002', () => {
  const baseManifest = loadSourceAddonManifest(SOURCE_MANIFEST_PATH);
  const outDir = path.join(os.tmpdir(), 'ko-userscript-args-check');

  const badHosts = [
    '--grant-xhr',
    '-evil.example.com',
    'api.openai.com\n// @grant unsafeWindow',
    'api.openai.com\r',
    'api.openai.com\0',
    'api.openai.com extra',
    '.api.openai.com',
    'api.openai.com.',
    'api.openai.com:443',
    'api.openai.com/v1',
    'bad_host.example.com',
    '',
    'a'.repeat(254),
    123,
  ];
  for (const host of badHosts) {
    assert.throws(
      () =>
        buildUserscriptArgs({
          outDir,
          manifestObj: {
            ...baseManifest,
            permissions: { ...baseManifest.permissions, net: { httpsHosts: [host] } },
          },
        }),
      /ERR_INVALID_CONNECT_HOST/,
      `Expected ERR_INVALID_CONNECT_HOST for ${JSON.stringify(host)}`
    );
  }

  const badUrls = [
    '--evil-flag',
    'http://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download',
    'javascript:alert(1)',
    'https://github.com/path\n// @grant unsafe',
    'https://github.com/path with spaces',
    'https://user:pass@github.com/jaeseongs95/repo',
    'https://github.com/jaeseongs95/repo#fragment',
    'https://github.com/jaeseongs95/repo?token=1',
    'not-a-url',
    'https://[invalid-host]/download',
    42,
  ];
  for (const badUrl of badUrls) {
    assert.throws(
      () => buildUserscriptArgs({ outDir, updateBaseUrl: badUrl, manifestObj: baseManifest }),
      /ERR_INVALID_UPDATE_BASE_URL/,
      `Expected ERR_INVALID_UPDATE_BASE_URL for ${JSON.stringify(badUrl)}`
    );
  }

  // Valid https base URL strips trailing slashes; empty string cleanly omits --update-base-url
  const valid = buildUserscriptArgs({
    outDir,
    updateBaseUrl: 'https://example.com/releases/latest///',
    manifestObj: baseManifest,
  });
  assert.ok(valid.args.includes('https://example.com/releases/latest'));
  const withoutUpdate = buildUserscriptArgs({ outDir, updateBaseUrl: '', manifestObj: baseManifest });
  assert.equal(withoutUpdate.args.includes('--update-base-url'), false);
}));

test('I-0074: assertSafeRelativeEntryPath and assertSafeLocalPath reject NTFS ADS, trailing dot/space, and control chars', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0003', () => {
  const unsafeEntries = [
    'host/cli.js:zone.identifier',
    'scripts/foo:bar',
    'host/cli.js.',
    'SHA256SUMS.',
    'host/cli.js ',
    'docs/dir /file.md',
    'host/cli\x01.js',
    'host/cli\n.js',
    'host/cli\x7f.js',
    'host/cli\0.js',
    'host/CON.js',
    'host/NUL .txt',
    '../escape.js',
    '/abs/path.js',
    'C:/drive/path.js',
  ];
  for (const entry of unsafeEntries) {
    assert.throws(
      () => assertSafeRelativeEntryPath(entry),
      /ERR_RELEASE_UNSAFE_ENTRY_PATH/,
      `Expected ERR_RELEASE_UNSAFE_ENTRY_PATH for ${JSON.stringify(entry)}`
    );
  }

  assert.equal(assertSafeRelativeEntryPath('dist/renderer.js'), 'dist/renderer.js');
  assert.equal(
    assertSafeRelativeEntryPath('docs/releases/RELEASE_NOTES_v3.10.1.md'),
    'docs/releases/RELEASE_NOTES_v3.10.1.md'
  );

  // fs-safety.js control char enforcement
  assert.throws(() => assertSafeLocalPath(path.join(os.tmpdir(), 'bad\x07dir'), { label: 'outDir' }), /ERR_RELEASE_UNSAFE_PATH/);
  assert.throws(() => assertSafeLocalPath(path.join(os.tmpdir(), 'bad\ndir'), { label: 'outDir' }), /ERR_RELEASE_UNSAFE_PATH/);
}));

test('I-0075: CloudApiAdapter and LocalLlmAdapter single translate() reject dropped placeholder tokens and prevent caching', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0004', async () => {
  // 1. CloudApiAdapter: drops token on both initial and retry -> returns ''
  let cloudCalls = 0;
  const cloudDropAll = createCloudApiAdapter({
    cloudApiConfigPort: {
      getCloudApiConfig: () => ({
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        timeoutMs: 5000,
      }),
    },
    fetchFn: async () => {
      cloudCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '함수를 호출하여 결과를 확인합니다.' } }] }),
      };
    },
  });
  const droppedCloud = await cloudDropAll.translate('Inspect ⟦T0⟧ before saving.', {
    cleanText: 'Inspect `saveSettings()` before saving.',
    savedTokens: ['`saveSettings()`'],
  });
  assert.equal(cloudCalls, 2, 'CloudApiAdapter should retry once when placeholder is dropped');
  assert.equal(droppedCloud, '', 'CloudApiAdapter must reject final output missing placeholder');

  // 2. CloudApiAdapter: drops token initially, restores on retry -> accepted
  let cloudRetryCalls = 0;
  const cloudRecover = createCloudApiAdapter({
    cloudApiConfigPort: {
      getCloudApiConfig: () => ({
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        timeoutMs: 5000,
      }),
    },
    fetchFn: async () => {
      cloudRetryCalls += 1;
      const content =
        cloudRetryCalls === 1 ? '저장하기 전에 확인합니다.' : '저장하기 전에 ⟦T0⟧를 확인합니다.';
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content } }] }),
      };
    },
  });
  const recoveredCloud = await cloudRecover.translate('Inspect ⟦T0⟧ before saving.', {
    cleanText: 'Inspect `saveSettings()` before saving.',
    savedTokens: ['`saveSettings()`'],
  });
  assert.equal(cloudRetryCalls, 2);
  assert.equal(recoveredCloud, '저장하기 전에 ⟦T0⟧를 확인합니다.');

  // 3. LocalLlmAdapter: drops token on both attempts -> returns ''
  let localCalls = 0;
  const localDropAll = createLocalLlmAdapter({
    llmConfigPort: {
      getLlmConfig: () => ({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'gemma3:4b',
        apiFormat: 'ollama',
        timeoutMs: 5000,
      }),
    },
    fetchFn: async () => {
      localCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ message: { content: '저장하기 전에 구성을 확인합니다.' } }),
      };
    },
  });
  const droppedLocal = await localDropAll.translate('Inspect ⟦T0⟧ before saving.', {
    cleanText: 'Inspect `saveSettings()` before saving.',
    savedTokens: ['`saveSettings()`'],
  });
  assert.equal(localCalls, 2, 'LocalLlmAdapter should retry once when placeholder is dropped');
  assert.equal(droppedLocal, '', 'LocalLlmAdapter must reject final output missing placeholder');

  // 4. LocalLlmAdapter: drops token initially, restores on retry -> accepted
  let localRecoverCalls = 0;
  const localRecover = createLocalLlmAdapter({
    llmConfigPort: {
      getLlmConfig: () => ({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'gemma3:4b',
        apiFormat: 'ollama',
        timeoutMs: 5000,
      }),
    },
    fetchFn: async () => {
      localRecoverCalls += 1;
      const content =
        localRecoverCalls === 1 ? '구성을 확인합니다.' : '저장하기 전에 ⟦T0⟧ 구성을 확인합니다.';
      return {
        ok: true,
        status: 200,
        json: async () => ({ message: { content } }),
      };
    },
  });
  const recoveredLocal = await localRecover.translate('Inspect ⟦T0⟧ before saving.', {
    cleanText: 'Inspect `saveSettings()` before saving.',
    savedTokens: ['`saveSettings()`'],
  });
  assert.equal(localRecoverCalls, 2);
  assert.equal(recoveredLocal, '저장하기 전에 ⟦T0⟧ 구성을 확인합니다.');

  // 5. Integrated TranslationService: dropped token must neither render nor cache
  const reg = createProviderRegistry();
  reg.registerProvider(localDropAll);
  const service = createTranslationService({
    registry: reg,
    defaultProviderId: localDropAll.id,
    batchWindowMs: 0,
  });
  try {
    const srcText = 'Inspect `saveSettings()` before saving.';
    const out = await service.translateText(srcText);
    assert.equal(out, srcText, 'Corrupted output with dropped token must fall back to source text');
    assert.equal(service.getCachedSync(srcText), null, 'Corrupted output must never be cached');
  } finally {
    service.dispose();
  }
}));

test('I-0076: Quick Settings handleSave acquires saving lock synchronously before awaited secretsFacade.set()', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0005', async () => {
  const win = new Window({ url: 'https://antigravity.local/' });
  const doc = win.document;

  let resolveSecretSet = null;
  let secretSetCalls = 0;
  let saveSettingsCalls = 0;
  const declUi = createDeclarativeOverlayController();

  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', version: '6.1.0' },
    env: { surface: 'desktop', hostVersion: '6.1.0', capabilities: {} },
    ui: {
      registerStatusItem: () => () => {},
      registerSettingsPage: (def) => declUi.registerSettingsPage(def),
      registerCommand: () => () => {},
      openModal: (opts) => declUi.openModal(opts),
      injectStyle: () => {},
      removeStyle: () => {},
    },
    secrets: {
      getPersistenceMode: () => 'os-encrypted',
      has: async () => false,
      set: () => {
        secretSetCalls += 1;
        return new Promise((resolve) => {
          resolveSecretSet = resolve;
        });
      },
      delete: async () => ({ ok: true }),
    },
    storage: { get: async () => null, set: async () => {} },
    lifecycle: { onDispose: () => {} },
  };
  const hostCap = createHostCapabilityAdapter(v3Ctx);

  const baseStatus = {
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: 'cloud-api',
    desiredProvider: 'cloud-api',
    isRemoteEnv: false,
    settingsCorrupted: false,
    cacheSize: 0,
    llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 30000 },
    cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 30000 },
    customProviders: [],
    availableProviders: ['google-translate', 'local-llm', 'cloud-api'],
    lastError: null,
  };
  const translator = {
    getStatus: () => ({ ...baseStatus }),
    getConfigSnapshot: () => ({ ...baseStatus }),
    getCacheSize: () => 0,
    onStatusChange: () => () => {},
    saveSettings: async () => {
      saveSettingsCalls += 1;
      return { ok: true };
    },
    retranslateNow: () => {},
  };

  const ui = createQuickSettingsUi({ win, doc, translator, hostCapability: hostCap });
  ui.start();
  try {
    const page = declUi.settingsPages.get('ko-translator.quick-settings');
    assert.ok(page, 'declarative settings page must be registered');
    page.open();

    page.triggerChange('cloudApiKeyDraft', 'sk-test-1234567890abcdef');
    // Trigger duplicate actions while secretsFacade.set() is still pending
    page.triggerAction(QUICK_SETTINGS_ACTION_IDS.saveSettings);
    assert.equal(page.isDisabled(QUICK_SETTINGS_NODE_IDS.saveBtn), true, 'saveBtn must be disabled synchronously before first await');
    assert.equal(page.getState().saveInProgress, true, 'saveInProgress state must flip synchronously before first await');
    page.triggerAction(QUICK_SETTINGS_ACTION_IDS.saveSettings);

    assert.equal(secretSetCalls, 1, 'Duplicate save actions during pending secret save must not re-enter handleSave');
    assert.equal(saveSettingsCalls, 0);

    // Resolve secret save and verify single saveSettings call + lock release
    resolveSecretSet({ ok: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(secretSetCalls, 1);
    assert.equal(saveSettingsCalls, 1);
    assert.equal(page.isDisabled(QUICK_SETTINGS_NODE_IDS.saveBtn), false, 'saveBtn must be re-enabled in finally');
  } finally {
    ui.dispose();
    await win.happyDOM.close();
  }
}));

test('I-0077: TranslationService batch partial fallback enforces global maxConcurrency without deadlock', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0006', async () => {
  // 1. Multi-batch fallback concurrency bound: maxConcurrency = 2 across 3 batches (9 items, 6 fallbacks)
  let inFlight = 0;
  let peakInFlight = 0;
  let batchCalls = 0;
  let singleCalls = 0;

  const trackAsync = async (delayMs, fn) => {
    inFlight += 1;
    if (inFlight > peakInFlight) peakInFlight = inFlight;
    try {
      await new Promise((r) => setTimeout(r, delayMs));
      return fn();
    } finally {
      inFlight -= 1;
    }
  };

  const reg = createProviderRegistry();
  reg.registerProvider({
    id: 'mock-batch-bounded',
    label: 'Mock Bounded',
    maxConcurrency: 2,
    maxBatchItems: 3,
    maxBatchChars: 4000,
    batchWindowMs: 1,
    async translateBatch(texts) {
      batchCalls += 1;
      return trackAsync(15, () =>
        texts.map((_, idx) => (idx === 0 ? `배치번역-${batchCalls}-${idx}` : ''))
      );
    },
    async translate(text) {
      singleCalls += 1;
      return trackAsync(15, () => `단건폴백:${text.slice(0, 8)}`);
    },
  });

  const service = createTranslationService({
    registry: reg,
    defaultProviderId: 'mock-batch-bounded',
    batchWindowMs: 1,
  });
  try {
    const inputs = Array.from({ length: 9 }, (_, i) => `Sentence number ${i + 1} needs Korean translation.`);
    const results = await Promise.all(inputs.map((t) => service.translateText(t)));
    assert.ok(batchCalls >= 3, `Expected >= 3 batch calls, got ${batchCalls}`);
    assert.ok(singleCalls >= 6, `Expected >= 6 fallback single calls, got ${singleCalls}`);
    assert.ok(peakInFlight <= 2, `Concurrent HTTP requests (${peakInFlight}) exceeded maxConcurrency (2)`);
    for (let i = 0; i < results.length; i += 1) {
      assert.match(results[i], /[가-힣]/, `Item ${i} did not settle to Korean translation: ${results[i]}`);
    }
  } finally {
    service.dispose();
  }

  // 2. Deadlock-free check with maxConcurrency = 1 when entire batch falls back to single items
  let singlePeak = 0;
  let singleActive = 0;
  const regOne = createProviderRegistry();
  regOne.registerProvider({
    id: 'mock-batch-one',
    label: 'Mock One',
    maxConcurrency: 1,
    maxBatchItems: 3,
    maxBatchChars: 4000,
    batchWindowMs: 1,
    async translateBatch() {
      singleActive += 1;
      singlePeak = Math.max(singlePeak, singleActive);
      await new Promise((r) => setTimeout(r, 10));
      singleActive -= 1;
      return null; // Forces all 3 items onto single fallback
    },
    async translate(text) {
      singleActive += 1;
      singlePeak = Math.max(singlePeak, singleActive);
      await new Promise((r) => setTimeout(r, 10));
      singleActive -= 1;
      return `단건성공:${text.slice(0, 6)}`;
    },
  });
  const serviceOne = createTranslationService({
    registry: regOne,
    defaultProviderId: 'mock-batch-one',
    batchWindowMs: 1,
  });
  try {
    const out = await Promise.all([
      serviceOne.translateText('First item for single-slot fallback check.'),
      serviceOne.translateText('Second item for single-slot fallback check.'),
      serviceOne.translateText('Third item for single-slot fallback check.'),
    ]);
    assert.equal(singlePeak, 1, `maxConcurrency=1 violated: peak=${singlePeak}`);
    assert.equal(out.every((s) => s.startsWith('단건성공:')), true);
  } finally {
    serviceOne.dispose();
  }
}));

test('I-0078: createHostCapabilityAdapter delegates isElementInsideIgnored on Pure V3 and rejects legacy V2 handles fail-closed', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0007', () => {
  const calls = [];
  const pureV3Ctx = {
    apiVersion: 3,
    ui: {},
    dom: {
      isElementInsideIgnored(node, opts) {
        calls.push({ node, opts });
        return Boolean(node && node.ignored === true);
      },
    },
    lifecycle: { onDispose: () => {} },
  };
  const adapted = createHostCapabilityAdapter(pureV3Ctx);
  assert.equal(adapted.isPureV3, true);
  assert.equal(typeof adapted.isElementInsideIgnored, 'function');
  assert.equal(adapted.isElementInsideIgnored({ ignored: true }, { shadow: true }), true);
  assert.equal(adapted.isElementInsideIgnored({ ignored: false }), false);
  assert.equal(calls.length, 2);

  // Legacy V2 wrappers are rejected fail-closed in v5.0.0
  assert.equal(
    createHostCapabilityAdapter({ apiVersion: 2, hostProfileId: 'antigravity-desktop', v3: pureV3Ctx }),
    null
  );
  assert.equal(
    createHostCapabilityAdapter({ apiVersion: 2, isElementInsideIgnored: () => true, v3: pureV3Ctx }),
    null
  );
}));

test('I-0079: isSafeUpdateAssetName rejects Windows trailing dot and trailing space asset names', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0008', () => {
  const baseManifest = loadSourceAddonManifest(SOURCE_MANIFEST_PATH);
  const pluginsRoot = path.join(os.tmpdir(), 'ko-asset-name-test');

  for (const badChecksum of ['SHA256SUMS.', 'SHA256SUMS ', 'checksums.txt.']) {
    const res = validateAddonManifestContract(
      { ...baseManifest, update: { ...baseManifest.update, checksumAsset: badChecksum } },
      pluginsRoot,
      { checkFilesExist: false }
    );
    assert.equal(res.ok, false, `Expected trailing dot/space checksumAsset "${badChecksum}" to fail`);
    assert.equal(res.reason, 'ERR_INVALID_UPDATE_METADATA');
  }

  for (const badAsset of ['antigravity-ko-translator-v3.10.1.tar.gz.', 'archive.tar.gz ']) {
    const res = validateAddonManifestContract(
      { ...baseManifest, update: { ...baseManifest.update, assetName: badAsset } },
      pluginsRoot,
      { checkFilesExist: false }
    );
    assert.equal(res.ok, false, `Expected trailing dot/space assetName "${badAsset}" to fail`);
    assert.equal(res.reason, 'ERR_INVALID_UPDATE_METADATA');
  }

  const validRes = validateAddonManifestContract(baseManifest, pluginsRoot, { checkFilesExist: false });
  assert.equal(validRes.ok, true);
}));
