'use strict';

/**
 * Comprehensive regression, boundary, adversarial, and tarball-CLI smoke tests
 * for v3.10.8 remediation (I-0113, I-0119, I-0120, I-0129..I-0132, I-0142..I-0152).
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { Window } = require('happy-dom');

const {
  hasForbiddenSecretUrlParam,
  hasDangerousProtoKey,
  findForbiddenSecretKeyDeep,
  redactSensitiveText,
  sanitizeErrorLocal,
} = require('../../src/core/secret-redactor');
const {
  sanitizeHeaders,
  sanitizeBodyTemplate,
  validateCustomProviderSpec,
} = require('../../src/adapters/translators/custom-provider');
const { validateCloudApiConfig } = require('../../src/adapters/translators/cloud-api');
const { createLocalLlmAdapter } = require('../../src/adapters/translators/local-llm');
const { createHostCapabilityAdapter } = require('../../src/adapters/antigravity/host-capability-adapter');
const {
  buildExportableSettingsPayload,
  parseAndValidateImportedSettingsJson,
} = require('../../src/adapters/antigravity/settings-backup');
const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
const { createKoTranslator } = require('../../src/index');
const {
  saveTranslatorSettings,
  readTranslatorSettings,
  sanitizeCustomProviders,
} = require('../../host/config-store');
const { packRelease, STATIC_DIRS } = require('../../scripts/pack-release');
const {
  RELEASE_NOTE_ONLY_RULES,
  scanPublicText,
  runHygieneCheck,
} = require('../../scripts/check-public-text-hygiene');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeValidCustomProvider(overrides = {}) {
  return {
    id: 'custom-v3108',
    label: 'Custom v3108',
    endpointUrl: 'http://127.0.0.1:11434/translate',
    method: 'POST',
    headers: { 'X-Custom-Header': 'ok' },
    bodyTemplate: { q: '{{text}}' },
    responsePath: 'data.text',
    allowRemoteHttps: false,
    maxConcurrency: 2,
    timeoutMs: 15000,
    ...overrides,
  };
}

function createNativeV3Mock(initialData = null) {
  let current = initialData || {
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
  const writes = [];
  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', displayName: 'Test', version: '3.10.8', trustLevel: 'trusted' },
    env: { surface: 'desktop', hostVersion: '3.9.5', capabilities: {} },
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
    settingsBridge: {
      get: async () => ({ status: 'ok', data: current }),
      save: async (next) => {
        writes.push(next);
        current = next;
        return { ok: true, snapshot: { status: 'ok', data: current } };
      },
      onChange: () => () => {},
    },
  };
  return { v3Ctx, writes };
}

function createStorageFallbackV3Mock() {
  const store = new Map();
  const writes = [];
  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', displayName: 'Test', version: '3.10.8', trustLevel: 'trusted' },
    env: { surface: 'remote-web', hostVersion: '3.9.5', capabilities: {} },
    ui: {
      registerStatusItem: () => () => {},
      registerSettingsPage: () => () => {},
      registerCommand: () => () => {},
      openModal: () => ({ close() {} }),
      injectStyle: () => {},
      removeStyle: () => {},
    },
    storage: {
      get: async (k) => (store.has(k) ? store.get(k) : null),
      set: async (k, v) => {
        writes.push({ key: k, value: v });
        store.set(k, v);
      },
    },
    lifecycle: { onDispose: () => {} },
  };
  return { v3Ctx, writes };
}

function extractUstarTarGz(tarGzPath, destDir) {
  const tarBuf = zlib.gunzipSync(fs.readFileSync(tarGzPath));
  const files = [];
  let offset = 0;
  while (offset + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(offset, offset + 512);
    if (hdr.every((b) => b === 0)) break;
    const rawName = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const rawPrefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const entryName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const sizeOctal = hdr.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeOctal || '0', 8);
    const typeflag = String.fromCharCode(hdr[156]);
    offset += 512;
    const data = tarBuf.subarray(offset, offset + size);
    const padded = Math.ceil(size / 512) * 512;
    offset += padded;
    if (typeflag === '0' || typeflag === '\0') {
      const targetPath = path.join(destDir, ...entryName.split('/'));
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, data);
      files.push(entryName);
    }
  }
  return files;
}

/* ============================================================================
 * 1. Quote-phase integrity & nested JSON / trailing Bearer/KV (I-0130, I-0142)
 * ============================================================================ */

test('v3.10.8 / v4.1.0: lightweight redactor masks standard JSON/KV/headers and sanitizeErrorLocal guarantees Zero-Raw-Echo on adversarial quote-desync payloads', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0059', () => {
  const redactorCases = [
    ['nested-obj-single-quote', JSON.stringify({ "x 'token':": { password: 'SUPER_SECRET_VALUE_987654321' } }), 'SUPER_SECRET_VALUE_987654321'],
    ['nested-arr-single-quote', '{"x \'token\':":[{"password":"SUPER_SECRET_VALUE_987654321"}]}', 'SUPER_SECRET_VALUE_987654321'],
    ['nested-single-outer', "{'x \"token\":':{'password':'TOP_SECRET_999888777'}}", 'TOP_SECRET_999888777'],
    ['trailing-bearer-kv', 'err="expected Bearer " password="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['trailing-bearer-json-then-kv', '{"err":"expected Bearer "} password="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['trailing-token-kv', 'err="expected token: " api_key="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['contraction-before-single-secret', "It's failing: token='TOP_SECRET_999888777'", 'TOP_SECRET_999888777'],
    ['truncated-prefix-quote', '...truncated err" password="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['newline-resets-unclosed-quote', 'err="unclosed\npassword="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['b2-json-single-quote-comma', JSON.stringify({ password: "abc',TOP_SECRET_TAIL_999" }), 'TOP_SECRET_TAIL_999'],
    ['b2-json-single-quote-paren', JSON.stringify({ password: "foo')TOP_SECRET_TAIL_888" }), 'TOP_SECRET_TAIL_888'],
    ['b2-json-single-quote-colon', JSON.stringify({ password: "foo':TOP_SECRET_TAIL_777" }), 'TOP_SECRET_TAIL_777'],
    ['b2-single-quoted-double-comma', "{'password':'abc\",TOP_SECRET_TAIL_222'}", 'TOP_SECRET_TAIL_222'],
  ];

  for (const [label, input, secret] of redactorCases) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `${label} leaked secret: ${out}`);
    const sanitized = sanitizeErrorLocal(new Error(input));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes(secret), false);
  }

  // Non-sensitive JSON with trailing Bearer/token must NOT be corrupted
  const cleanJson = '{"err":"expected Bearer ","other":"hello"}';
  assert.equal(redactSensitiveText(cleanJson), cleanJson);

  const parsedNested = JSON.parse(
    redactSensitiveText(JSON.stringify({ "x 'token':": { password: 'SUPER_SECRET_VALUE_987654321' } }))
  );
  assert.equal(parsedNested["x 'token':"].password, '[REDACTED]');

  // Sentinel idempotency (Extenra v4.1.0 contract)
  assert.equal(redactSensitiveText('Authorization: Bearer [REDACTED]'), 'Authorization: Bearer [REDACTED]');
  assert.equal(redactSensitiveText('password="REDACTED"'), 'password="REDACTED"');
  assert.equal(redactSensitiveText('api_key=••••••••'), 'api_key=••••••••');
}));

/* ============================================================================
 * 2. JSON-escaped whitespace & CLI secret flags (Fail-Closed Allowlist + lightweight redactor)
 * ============================================================================ */

test('v3.10.8 / v4.1.0: redactSensitiveText handles standard prefixes/KV and sanitizeErrorLocal blocks CLI/escaped secret errors with Zero-Raw-Echo', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0060', () => {
  const samples = [
    ['json-nl-password', JSON.stringify({ log: 'line1\npassword=SUPER_SECRET_01\nline3' }), 'SUPER_SECRET_01'],
    ['json-nl-token', JSON.stringify({ log: 'line1\ntoken: SUPER_SECRET_02\nline3' }), 'SUPER_SECRET_02'],
    ['json-nl-x-api-key', JSON.stringify({ log: 'line1\nx-api-key: SUPER_SECRET_03\nline3' }), 'SUPER_SECRET_03'],
    ['json-nl-cookie', JSON.stringify({ log: 'line1\nCookie: sid=SUPER_SECRET_07\nline3' }), 'SUPER_SECRET_07'],
    ['json-nl-bearer', JSON.stringify({ log: 'line1\nBearer SUPER_SECRET_08\nline3' }), 'SUPER_SECRET_08'],
    ['json-nl-sk', JSON.stringify({ log: 'line1\nsk-1234567890abcdef\nline3' }), 'sk-1234567890abcdef'],
    ['json-nl-aiza', JSON.stringify({ log: 'line1\nAIzaSy1234567890abcdef\nline3' }), 'AIzaSy1234567890abcdef'],
    ['json-cr-gsk', JSON.stringify({ log: 'line1\rgsk_1234567890abcdef\nline3' }), 'gsk_1234567890abcdef'],
    ['cli-eq-password', 'curl --password=CLI_SECRET_12 https://example.com', 'CLI_SECRET_12'],
    ['cli-eq-api-key', 'curl --api-key=CLI_SECRET_13 --token="CLI_SECRET_14"', 'CLI_SECRET_13'],
  ];

  for (const [label, input, secret] of samples) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `${label} leaked secret: ${out}`);
    const sanitized = sanitizeErrorLocal(new Error(input));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes(secret), false);
  }

  // Flag followed by another flag must not swallow the next flag
  assert.equal(redactSensitiveText('cli --password --help'), 'cli --password --help');
}));

/* ============================================================================
 * 3. Auth schemes & early-delimiter API keys (v4.1.0 lightweight + Zero-Raw-Echo)
 * ============================================================================ */

test('v3.10.8 / v4.1.0: redactSensitiveText masks early-delimiter API keys & standard headers and sanitizeErrorLocal blocks custom auth error strings', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0061', () => {
  const redactorSamples = [
    ['auth-aws', 'Authorization: AWS AKIAIOSFODNN7EXAMPLE:AWS_SECRET_999', 'AWS_SECRET_999'],
    ['auth-custom-single', 'Authorization: CustomScheme CUSTOM_SECRET_999', 'CUSTOM_SECRET_999'],
    ['auth-vapid-k-first', 'Authorization: vapid k=PUBLIC_KEY_ABC, t=JWT_SECRET_VAPID_999', 'JWT_SECRET_VAPID_999'],
    ['proxy-auth-custom', 'Proxy-Authorization: CustomProxy PROXY_SECRET_999', 'PROXY_SECRET_999'],
    ['api-key-sk-dot', 'sk-ab.cdef1234567890', 'cdef1234567890'],
    ['api-key-aiza-dot', 'AIzaSy.1234567890abcd', '1234567890abcd'],
    ['api-key-gsk-plus', 'gsk_ab+1234567890ab', '1234567890ab'],
    ['api-key-xai-slash', 'xai-ab/1234567890ab', '1234567890ab'],
  ];

  for (const [label, input, secret] of redactorSamples) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `${label} leaked secret: ${out}`);
  }
  assert.equal(redactSensitiveText('prefix sk-test is short'), 'prefix sk-test is short');

  for (const rawAuthErr of [
    'Authorization: MAC id="h480", ts="1336363200", nonce="dj83hs9s", mac="MAC_SECRET_999"',
    'Authorization: Digest username = "Mufasa", response = "DIGEST_SPACED_999"',
    '{"h":"Authorization: CustomScheme \\"CUSTOM_QUOTED_999\\""}',
  ]) {
    const sanitized = sanitizeErrorLocal(new Error(rawAuthErr));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes('SECRET'), false);
    assert.equal(sanitized.safeSummary.includes('999'), false);
  }
}));

/* ============================================================================
 * 4. Backslash depth error payloads (v4.1.0 Fail-Closed Allowlist)
 * ============================================================================ */

test('v3.10.8 / v4.1.0: sanitizeErrorLocal blocks multi-backslash escaped JSON error payloads with Zero-Raw-Echo', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0062', () => {
  const samples = [
    ['odd-bs-1-literal', JSON.stringify({ err: 'path\\"password":"TOP_SECRET_BS1"' }), 'TOP_SECRET_BS1'],
    ['odd-bs-3-literal', JSON.stringify({ err: 'path\\\\\\"password":"TOP_SECRET_BS3"' }), 'TOP_SECRET_BS3'],
    ['valbs-2-run-4', '\\\\"token\\\\":\\\\"foo\\\\\\\\",\\\\"password\\\\":\\\\"TOP_SECRET_V2_4\\\\"', 'TOP_SECRET_V2_4'],
    ['valbs-4-inner-esc', '\\\\\\\\"token\\\\\\\\":\\\\\\\\"a\\\\\\\\\\"INNER_V4_SECRET\\\\\\\\",\\\\\\\\"password\\\\\\\\":\\\\\\\\"TOP_SECRET_V4_IN\\\\\\\\"', 'INNER_V4_SECRET'],
  ];

  for (const [label, input, secret] of samples) {
    const sanitized = sanitizeErrorLocal(new Error(input));
    assert.equal(sanitized.code, 'ERR_UNKNOWN', `${label} must fail closed`);
    assert.equal(sanitized.safeSummary.includes(secret), false, `${label} leaked secret`);
  }
}));

/* ============================================================================
 * 5. RFC 3986 URL userinfo credential redaction (I-0120, I-0132, I-0146)
 * ============================================================================ */

test('v3.10.8 / v4.1.0: redactSensitiveText masks RFC 3986 URL userinfo without false-positiving emails or path @', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0063', () => {
  const secretUrls = [
    ['https-user-pass', 'https://alice:SUPER_SECRET_U1@api.example.com/v1/translate', 'SUPER_SECRET_U1'],
    ['https-token-only', 'https://SUPER_SECRET_U2@api.example.com/v1/translate', 'SUPER_SECRET_U2'],
    ['json-url-userinfo', '{"url":"https://user:TOP_SECRET_U3@api.example.com/v1"}', 'TOP_SECRET_U3'],
    ['at-inside-password', 'https://user:p@ssSECRET_U5@api.example.com/v1', 'ssSECRET_U5'],
    ['ipv6-authority', 'https://user:SECRET_U6@[::1]:8443/v1', 'SECRET_U6'],
    ['postgres-scheme', 'postgres://admin:SECRET_U7@db.internal:5432/app', 'SECRET_U7'],
    ['json-nl-url', '{"log":"line1\\nhttps://user:SECRET_U10@api.example.com/v1\\nline3"}', 'SECRET_U10'],
  ];

  for (const [label, input, secret] of secretUrls) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `${label} leaked userinfo: ${out}`);
    assert.equal(out.includes('[REDACTED]'), true, `${label} must emit [REDACTED]: ${out}`);
  }

  // Idempotency and non-false-positives
  assert.equal(redactSensitiveText('https://[REDACTED]@api.example.com/v1'), 'https://[REDACTED]@api.example.com/v1');
  assert.equal(redactSensitiveText('contact alice@example.com for support'), 'contact alice@example.com for support');
  assert.equal(
    redactSensitiveText('https://example.com/users/@alice?email=bob@example.com'),
    'https://example.com/users/@alice?email=bob@example.com'
  );
  assert.equal(
    redactSensitiveText('[https://example.com][alice@bob.com]'),
    '[https://example.com][alice@bob.com]'
  );
  assert.equal(redactSensitiveText('https://@example.com/v1'), 'https://@example.com/v1');
}));

/* ============================================================================
 * 6. Encoded delimiters (%3F/%23/%253B), %09 tab keys, & all 6 settings validators (100% preserved)
 * ============================================================================ */

test('v3.10.8: URL secret detector blocks %3F/%23/%09/%253B across all 6 settings validators and UI fail-closed', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0064', async () => {
  const bypassUrls = [
    'http://127.0.0.1:11434/v1?redirect=http://evil%3Fpassword%3DSECRET_V1',
    'http://127.0.0.1:11434/v1?redirect=http://evil%23token%3DSECRET_V2',
    'http://127.0.0.1:11434/v1?%09password=SECRET_V3',
    'http://127.0.0.1:11434/v1?a=1%253Bpassword=SECRET_V4',
    'http://127.0.0.1:11434/v1?a=1%253Fpassword%253DSECRET_V5',
    'http://127.0.0.1:11434/v1?a=1%2526token=SECRET_V6',
    'http://127.0.0.1:11434/v1?a=1%2523api_key=SECRET_V7',
    'http://127.0.0.1:11434/v1?%2509password=SECRET_V8',
    'http://127.0.0.1:11434/v1?%00password=SECRET_V9',
    'http://127.0.0.1:11434/v1? %70assword=SECRET_V10',
    'http://127.0.0.1:11434/v1?auth[token][0] =SECRET_V11',
  ];

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v3108-url-'));
  try {
    const cfgPath = path.join(tmpDir, 'settings.json');
    const lockPath = path.join(tmpDir, 'settings.json.lock');
    const pathOverrides = { SETTINGS_PATH: cfgPath, SETTINGS_LOCK_PATH: lockPath };

    for (const url of bypassUrls) {
      assert.equal(hasForbiddenSecretUrlParam(url), true, `hasForbiddenSecretUrlParam missed: ${url}`);
      const sanitized = sanitizeErrorLocal(new Error(url));
      assert.equal(sanitized.code, 'ERR_UNKNOWN');
      assert.equal(sanitized.safeSummary.includes('SECRET_V'), false);

      // Validator 1: host/config-store.js
      assert.throws(
        () => saveTranslatorSettings({ llmConfig: { baseUrl: url } }, pathOverrides),
        /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/
      );
      assert.equal(fs.existsSync(cfgPath), false);

      // Validator 2: custom-provider.js
      assert.throws(
        () => validateCustomProviderSpec(makeValidCustomProvider({ endpointUrl: url })),
        /FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS/
      );

      // Validator 3: cloud-api.js
      const httpsUrl = url.replace('http://127.0.0.1:11434', 'https://api.openai.com');
      assert.throws(
        () => validateCloudApiConfig({ preset: 'openai', baseUrl: httpsUrl }),
        /ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN/
      );

      // Validator 4: local-llm.js runtime
      const llm = createLocalLlmAdapter({
        llmConfigPort: { getLlmConfig: () => ({ baseUrl: url, model: 'gemma3:4b', apiFormat: 'ollama' }) },
        fetchFn: async () => {
          throw new Error('must not fetch');
        },
      });
      await assert.rejects(() => llm.translate('Hello'), /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/);

      // Validator 5: settings-backup.js import & export
      const importJson = JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        translateThinking: true,
        showThinking: true,
        translateStaticUi: true,
        provider: 'local-llm',
        llmConfig: { baseUrl: url, model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
        cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', timeoutMs: 20000 },
        customProviders: [],
      });
      assert.throws(() => parseAndValidateImportedSettingsJson(importJson), /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/);
      const exported = buildExportableSettingsPayload({ llmConfig: { baseUrl: url } });
      assert.equal(exported.llmConfig.baseUrl, 'http://127.0.0.1:11434');

      // Validator 6: host-capability-adapter.js (native V3 + storage fallback)
      const nativeMock = createNativeV3Mock();
      const nativeAdapter = createHostCapabilityAdapter(nativeMock.v3Ctx);
      const nativeRes = await nativeAdapter.saveSettings({ llmConfig: { baseUrl: url } });
      assert.equal(nativeRes.ok, false);
      assert.equal(nativeRes.reason, 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
      assert.equal(nativeMock.writes.length, 0);

      const fallbackMock = createStorageFallbackV3Mock();
      const fallbackAdapter = createHostCapabilityAdapter(fallbackMock.v3Ctx);
      const fallbackRes = await fallbackAdapter.saveSettings({ llmConfig: { baseUrl: url } });
      assert.equal(fallbackRes.ok, false);
      assert.equal(fallbackRes.reason, 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
      assert.equal(fallbackMock.writes.length, 0);
    }

    // Quick Settings UI rejects %3F/%09/%253B URLs before saveSettings
    const happyWin = new Window();
    try {
      const saveCalls = [];
      const ui = createQuickSettingsUi({
        win: happyWin,
        doc: happyWin.document,
        translator: {
          getStatus: () => ({
            version: '3.10.8',
            enabled: true,
            translateStaticUi: true,
            translateThinking: true,
            showThinking: true,
            provider: 'local-llm',
            cacheSize: 0,
            lastError: null,
          }),
          getConfigSnapshot: () => ({
            version: '3.10.8',
            enabled: true,
            translateStaticUi: true,
            translateThinking: true,
            showThinking: true,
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
          saveSettings: async (patch) => {
            saveCalls.push(patch);
            return { ok: true, persisted: true };
          },
          retranslateNow: () => {},
          subscribeStatus: () => () => {},
        },
      });
      ui.openModal();
      const handle = ui.getActiveOverlayHandle();
      handle.triggerChange('llmBaseUrl', 'http://127.0.0.1:11434/v1?%09password=UI_SECRET');
      handle.triggerAction('save-settings');
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(saveCalls.length, 0, 'Quick Settings UI must reject %09password URL before calling saveSettings');
      ui.dispose();
    } finally {
      happyWin.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('v3.10.8: secret-redactor maintains linear O(N) performance on 256KB adversarial inputs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0065', () => {
  const adversarial = [
    'https://' + 'a'.repeat(262144),
    'https://user:' + 'a'.repeat(262144) + '@api.example.com/v1',
    'http://h/v1?' + 'k=v&'.repeat(65536),
    '{"a":"' + '\\"'.repeat(131072) + '"}',
    'Authorization: Digest ' + 'a = "b", '.repeat(29000),
    '::::::'.repeat(43690),
    '%%%%%%'.repeat(43690),
    'a[b][c]'.repeat(37000) + '=1',
    // Pre-commit review B-1: prevent O(N^2) blowup on repeated boundary+non-secret-assignment patterns
    '(a='.repeat(65536),
    ',a='.repeat(65536),
    '[a='.repeat(65536),
    '{a='.repeat(65536),
  ];
  for (const sample of adversarial) {
    const t0 = performance.now();
    redactSensitiveText(sample);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 2000, `256KB adversarial input exceeded linear budget: ${elapsed.toFixed(1)}ms`);
  }
}));

/* ============================================================================
 * 7. Release tarball includes src/ and extracted CLI runs cleanly (I-0148)
 * ============================================================================ */

test('v3.10.8: packed release tarball includes src/ and extracted host/cli.js + ensure_ko_thought_patch.js run without MODULE_NOT_FOUND', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0066', () => {
  assert.equal(STATIC_DIRS.includes('src'), true, 'STATIC_DIRS must include src');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v3108-tar-smoke-'));
  try {
    const outDir = path.join(tmpDir, 'out');
    const extractDir = path.join(tmpDir, 'extract');
    const fakeHome = path.join(tmpDir, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });

    const packed = packRelease({ outDir, includeUserscript: false, verifyBundle: true });
    assert.equal(packed.ok, true);

    const entries = extractUstarTarGz(packed.tarballPath, extractDir);
    const rootPrefix = `antigravity-ko-translator-v${packed.version}`;
    assert.equal(entries.includes(`${rootPrefix}/src/adapters/translators/default-providers.js`), true);
    assert.equal(entries.includes(`${rootPrefix}/src/core/secret-redactor.js`), true);
    assert.equal(entries.includes(`${rootPrefix}/host/cli.js`), true);
    assert.equal(entries.includes(`${rootPrefix}/scripts/ensure_ko_thought_patch.js`), true);

    const extractedRoot = path.join(extractDir, rootPrefix);
    const isolatedEnv = {
      ...process.env,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      NODE_PATH: path.join(REPO_ROOT, 'node_modules'),
    };

    // 1. Direct execution of extracted host/cli.js must load all src/ dependencies with 0 MODULE_NOT_FOUND
    const helpOut = execFileSync(process.execPath, [path.join(extractedRoot, 'host', 'cli.js'), '--help'], {
      cwd: extractedRoot,
      env: isolatedEnv,
      encoding: 'utf8',
    });
    assert.equal(typeof helpOut, 'string');

    // 2. Programmatic runCli(['--status']) from extracted host/cli.js works end-to-end
    const cliStatusOut = execFileSync(
      process.execPath,
      ['-e', "require('./host/cli').runCli(['--status'])"],
      {
        cwd: extractedRoot,
        env: isolatedEnv,
        encoding: 'utf8',
      }
    );
    const cliStatus = JSON.parse(cliStatusOut);
    assert.equal(cliStatus.version, packed.version);
    assert.equal(cliStatus.manifestSchema, 'AddonManifest.v4');
    assert.equal(cliStatus.settingsCorrupted, false);

    // 3. Official CLI entrypoint scripts/ensure_ko_thought_patch.js --status runs cleanly from tarball
    const patchStatusOut = execFileSync(
      process.execPath,
      [path.join(extractedRoot, 'scripts', 'ensure_ko_thought_patch.js'), '--status'],
      {
        cwd: extractedRoot,
        env: isolatedEnv,
        encoding: 'utf8',
      }
    );
    const patchStatus = JSON.parse(patchStatusOut);
    assert.equal(patchStatus.version, packed.version);
    assert.equal(patchStatus.manifestSchema, 'AddonManifest.v4');
    assert.equal(patchStatus.settingsCorrupted, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

/* ============================================================================
 * 8. Non-object customProviders[].headers Fail-Closed (I-0149)
 * ============================================================================ */

test('v3.10.8: non-object customProviders[].headers is rejected fail-closed (0-write) across all validators', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0067', async () => {
  const badHeadersList = [
    ['Authorization: Bearer SECRET_IN_ARRAY'],
    null,
    'Authorization: Bearer SECRET',
    123,
    true,
    new Date(),
    new Map(),
    /regex/,
  ];

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v3108-hdr-'));
  try {
    const cfgPath = path.join(tmpDir, 'settings.json');
    const lockPath = path.join(tmpDir, 'settings.json.lock');
    const pathOverrides = { SETTINGS_PATH: cfgPath, SETTINGS_LOCK_PATH: lockPath };

    for (const badHeaders of badHeadersList) {
      assert.throws(() => sanitizeHeaders(badHeaders), /INVALID_CUSTOM_PROVIDER_SPEC/);
      const badProvider = makeValidCustomProvider({ headers: badHeaders });

      assert.throws(() => validateCustomProviderSpec(badProvider), /INVALID_CUSTOM_PROVIDER_SPEC/);
      assert.throws(() => sanitizeCustomProviders([badProvider], { strict: true }), /INVALID_CUSTOM_PROVIDER_SPEC/);
      assert.throws(
        () => saveTranslatorSettings({ customProviders: [badProvider] }, pathOverrides),
        /INVALID_CUSTOM_PROVIDER_SPEC/
      );
      assert.equal(fs.existsSync(cfgPath), false);

      const nativeMock = createNativeV3Mock();
      const nativeAdapter = createHostCapabilityAdapter(nativeMock.v3Ctx);
      const nativeRes = await nativeAdapter.saveSettings({ customProviders: [badProvider] });
      assert.equal(nativeRes.ok, false);
      assert.equal(nativeRes.reason, 'INVALID_CUSTOM_PROVIDER_SPEC');
      assert.equal(nativeMock.writes.length, 0);

      const fallbackMock = createStorageFallbackV3Mock();
      const fallbackAdapter = createHostCapabilityAdapter(fallbackMock.v3Ctx);
      const fallbackRes = await fallbackAdapter.saveSettings({ customProviders: [badProvider] });
      assert.equal(fallbackRes.ok, false);
      assert.equal(fallbackRes.reason, 'INVALID_CUSTOM_PROVIDER_SPEC');
      assert.equal(fallbackMock.writes.length, 0);

      const isJsonSerializedAsEmptyObject = badHeaders instanceof Map || badHeaders instanceof RegExp;
      if (!isJsonSerializedAsEmptyObject) {
        const importJson = JSON.stringify({
          schemaVersion: 1,
          enabled: true,
          translateThinking: true,
          showThinking: true,
          translateStaticUi: true,
          provider: 'google-translate',
          llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
          cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', timeoutMs: 20000 },
          customProviders: [badProvider],
        });
        assert.throws(() => parseAndValidateImportedSettingsJson(importJson), /INVALID_CUSTOM_PROVIDER_SPEC/);
      }

      const exported = buildExportableSettingsPayload({ customProviders: [badProvider] });
      assert.deepEqual(exported.customProviders, []);
    }

    // Prototype-pollution key in headers & non-string method must also fail closed
    assert.throws(() => sanitizeHeaders(JSON.parse('{"__proto__":{"polluted":1}}')), /ERR_UNSAFE_JSON_PROTO_KEY/);
    assert.throws(
      () => validateCustomProviderSpec(makeValidCustomProvider({ method: ['POST'] })),
      /Unsupported custom provider HTTP method/
    );
    // Omitted (undefined) headers remains valid and defaults to {}
    assert.deepEqual(sanitizeHeaders(undefined), Object.create(null));
    assert.equal(validateCustomProviderSpec(makeValidCustomProvider({ headers: undefined })).id, 'custom-v3108');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

/* ============================================================================
 * 9. bootstrap.js saveSettings & sanitizeBodyTemplate Fail-Closed (I-0150)
 * ============================================================================ */

test('v3.10.8: bootstrap saveSettings rejects top-level secrets & proto keys (0-write) and sanitizeBodyTemplate rejects proto keys', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0068', async () => {
  // 1. Direct sanitizeBodyTemplate & validateCustomProviderSpec proto-key rejection
  const jsonProtoTpl = JSON.parse('{"q":"{{text}}","__proto__":{"polluted":true}}');
  assert.throws(() => sanitizeBodyTemplate(jsonProtoTpl), /ERR_UNSAFE_JSON_PROTO_KEY/);
  assert.throws(() => sanitizeBodyTemplate({ nested: [{ constructor: 'bad' }] }), /ERR_UNSAFE_JSON_PROTO_KEY/);
  assert.throws(() => sanitizeBodyTemplate({ prototype: { x: 1 } }), /ERR_UNSAFE_JSON_PROTO_KEY/);
  const nonEnumProto = {};
  Object.defineProperty(nonEnumProto, '__proto__', { value: { x: 1 }, enumerable: false });
  assert.throws(() => sanitizeBodyTemplate(nonEnumProto), /ERR_UNSAFE_JSON_PROTO_KEY/);
  const nonEnumBenign = { q: '{{text}}' };
  Object.defineProperty(nonEnumBenign, 'hiddenMeta', { value: 1, enumerable: false });
  assert.deepEqual(Object.keys(sanitizeBodyTemplate(nonEnumBenign)), ['q']);

  assert.throws(
    () => validateCustomProviderSpec(makeValidCustomProvider({ bodyTemplate: jsonProtoTpl })),
    /ERR_UNSAFE_JSON_PROTO_KEY/
  );
  const topProtoSpec = JSON.parse(JSON.stringify(makeValidCustomProvider()));
  Object.defineProperty(topProtoSpec, '__proto__', { value: { x: 1 }, enumerable: true });
  assert.throws(() => validateCustomProviderSpec(topProtoSpec), /ERR_UNSAFE_JSON_PROTO_KEY/);

  // 2. bootstrap.js saveSettings with native host settings bridge (0 writes!)
  const happyWin = new Window();
  try {
    const nativeMock = createNativeV3Mock();
    const adapted = createHostCapabilityAdapter(nativeMock.v3Ctx);
    const runtime = createKoTranslator({ win: happyWin, doc: happyWin.document, hostCapability: adapted });

    const secretPatchRes = await runtime.saveSettings({ apiKey: 'TOP_PLAIN_SECRET' });
    assert.equal(secretPatchRes.ok, false);
    assert.equal(secretPatchRes.persisted, false);
    assert.equal(secretPatchRes.reason, 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS');
    assert.equal(nativeMock.writes.length, 0);

    const protoPatch = JSON.parse('{"enabled":true,"__proto__":{"x":1}}');
    const protoPatchRes = await runtime.saveSettings(protoPatch);
    assert.equal(protoPatchRes.ok, false);
    assert.equal(protoPatchRes.persisted, false);
    assert.equal(protoPatchRes.reason, 'ERR_UNSAFE_JSON_PROTO_KEY');
    assert.equal(nativeMock.writes.length, 0);

    const badSchemaRes = await runtime.saveSettings({ schemaVersion: 2 });
    assert.equal(badSchemaRes.ok, false);
    assert.equal(badSchemaRes.reason, 'UNSUPPORTED_SETTINGS_SCHEMA_VERSION');

    const badBoolRes = await runtime.saveSettings({ enabled: 'yes' });
    assert.equal(badBoolRes.ok, false);
    assert.equal(badBoolRes.reason, 'INVALID_BOOLEAN_SETTING:enabled');

    // 3. Standalone (no settingsBridge) runtime saveSettings also enforces Fail-Closed on nested secrets/headers/URLs
    const standalone = createKoTranslator({ win: happyWin, doc: happyWin.document });
    const standaloneInvalidPatches = [
      [{ llmConfig: { token: 'plain' } }, 'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG'],
      [{ llmConfig: { baseUrl: 'http://127.0.0.1:11434?%09password=x' } }, 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL'],
      [{ cloudApiConfig: { secret: 'plain' } }, 'FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG'],
      [{ cloudApiConfig: { baseUrl: 'https://api.openai.com/v1?%3Ftoken%3Dx' } }, 'ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN'],
      [{ customProviders: [null] }, 'INVALID_CUSTOM_PROVIDER_SPEC'],
      [{ customProviders: [makeValidCustomProvider({ apiKey: 'plain' })] }, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER'],
      [{ customProviders: [makeValidCustomProvider({ bodyTemplate: { secret: 'plain' } })] }, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY'],
      [{ customProviders: [makeValidCustomProvider({ headers: ['bad'] })] }, 'INVALID_CUSTOM_PROVIDER_SPEC'],
      [{ customProviders: [makeValidCustomProvider({ headers: { Authorization: 'Bearer x' } })] }, 'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS'],
      [{ customProviders: [makeValidCustomProvider({ endpointUrl: 'http://127.0.0.1:11434?%09password=x' })] }, 'FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS'],
    ];
    for (const [patch, expectedReason] of standaloneInvalidPatches) {
      const res = await standalone.saveSettings(patch);
      assert.equal(res.ok, false, `standalone saveSettings must reject ${expectedReason}`);
      assert.equal(res.persisted, false);
      assert.equal(res.reason, expectedReason);
    }
    standalone.dispose();
    runtime.dispose();
  } finally {
    happyWin.close();
  }
}));

/* ============================================================================
 * 10. Release-note hygiene rules (I-0151) & configuration.md parity (I-0152)
 * ============================================================================ */

test('v3.10.8: check-public-text-hygiene release-note profile detects SonarQube and raw CRITICAL/HIGH severity', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0069', () => {
  assert.ok(Array.isArray(RELEASE_NOTE_ONLY_RULES) && RELEASE_NOTE_ONLY_RULES.length >= 2);

  const probe = scanPublicText('SonarQube QG OK and CRITICAL bypass', { kind: 'release-note' });
  const ruleIds = new Set(probe.map((v) => v.rule));
  assert.equal(ruleIds.has('internal-scanner-brand'), true);
  assert.equal(ruleIds.has('raw-audit-severity'), true);

  const cloudProbe = scanPublicText('SonarCloud scan passed with HIGH security flaw', { kind: 'release-note' });
  assert.ok(cloudProbe.some((v) => v.rule === 'internal-scanner-brand'));
  assert.ok(cloudProbe.some((v) => v.rule === 'raw-audit-severity'));

  const lowerEnProbe = scanPublicText('Fixed a critical vulnerability in parser', { kind: 'release-note' });
  assert.ok(lowerEnProbe.some((v) => v.rule === 'raw-audit-severity-phrase'));

  // B-7: Korean raw audit severity phrases must be detected independently (no dead \b after Hangul)
  for (const koSample of [
    'Fixed high 보안 결함 in redactor.',
    'critical 취약점 수정',
    'high 결함 해결',
    'critical 보안 우회 차단',
  ]) {
    const koProbe = scanPublicText(koSample, { kind: 'release-note' });
    assert.equal(
      koProbe.some((v) => v.rule === 'raw-audit-severity-phrase'),
      true,
      `Korean raw-audit-severity-phrase missed: ${koSample}`
    );
  }

  // NB-7: WeakMap min-depth DAG check finds proto/secret key reached both deep (>max) and shallow (depth 1)
  const sharedProtoLeaf = JSON.parse('{"child":{"__proto__":{"p":1}}}');
  let deepProtoChain = sharedProtoLeaf;
  for (let d = 0; d < 34; d += 1) deepProtoChain = { next: deepProtoChain };
  assert.equal(hasDangerousProtoKey({ a: deepProtoChain, b: sharedProtoLeaf }), true);

  const sharedSecretLeaf = { child: { password: 'LEAK' } };
  let deepSecretChain = sharedSecretLeaf;
  for (let d = 0; d < 18; d += 1) deepSecretChain = { next: deepSecretChain };
  assert.equal(findForbiddenSecretKeyDeep({ a: deepSecretChain, b: sharedSecretLeaf }), 'password');

  // All repository release notes and public docs (including RELEASE_NOTES_v3.10.8.md) must have 0 violations
  const repoResult = runHygieneCheck({ releaseNotes: true, publicDocs: true }, { repoRoot: REPO_ROOT });
  assert.equal(repoResult.ok, true, `Hygiene violations found: ${JSON.stringify(repoResult.violations)}`);
  assert.equal(repoResult.violationCount, 0);
}));

test('v3.10.8: docs/reference/configuration.md documents customProviders[].allowRemoteHttps strict boolean and header/proto contracts', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0070', () => {
  const cfgDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'reference', 'configuration.md'), 'utf8');
  const lines = cfgDoc.split(/\r?\n/);
  const customAllowRow = lines.find((l) => l.includes('| `allowRemoteHttps` | boolean | 아니오 | `false` |'));
  assert.ok(customAllowRow, 'customProviders[].allowRemoteHttps row must exist');
  assert.match(customAllowRow, /엄격 boolean/);

  const errRow = lines.find((l) => l.includes('| `INVALID_ALLOW_REMOTE_HTTPS` |'));
  assert.ok(errRow, 'INVALID_ALLOW_REMOTE_HTTPS row must exist');
  assert.match(errRow, /llmConfig\.allowRemoteHttps/);
  assert.match(errRow, /customProviders\[\]\.allowRemoteHttps/);

  // Ensure config-store strict reader also rejects non-object headers from disk
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v3108-cfg-read-'));
  try {
    const cfgPath = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        provider: 'google-translate',
        customProviders: [makeValidCustomProvider({ headers: ['bad'] })],
      }),
      'utf8'
    );
    assert.throws(() => readTranslatorSettings({ SETTINGS_PATH: cfgPath }, { strict: true }), /INVALID_CUSTOM_PROVIDER_SPEC/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
