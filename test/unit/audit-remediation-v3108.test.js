'use strict';

/**
 * Comprehensive regression, boundary, adversarial, and tarball-CLI smoke tests
 * for v3.10.8 remediation (I-0113, I-0119, I-0120, I-0129..I-0132, I-0142..I-0152).
 */

const test = require('node:test');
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

test('v3.10.8: redactSensitiveText preserves quote phase across nested JSON keys and trailing Bearer/KV phrases', () => {
  const leakCases = [
    ['nested-obj-single-quote', JSON.stringify({ "x 'token':": { password: 'SUPER_SECRET_VALUE_987654321' } }), 'SUPER_SECRET_VALUE_987654321'],
    ['nested-arr-single-quote', '{"x \'token\':":[{"password":"SUPER_SECRET_VALUE_987654321"}]}', 'SUPER_SECRET_VALUE_987654321'],
    ['nested-single-outer', "{'x \"token\":':{'password':'TOP_SECRET_999888777'}}", 'TOP_SECRET_999888777'],
    ['trailing-bearer-kv', 'err="expected Bearer " password="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['trailing-bearer-json-then-kv', '{"err":"expected Bearer "} password="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['trailing-token-kv', 'err="expected token: " api_key="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['trailing-quoted-key-kv', 'err="missing \'token\':" password="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['trailing-single-quoted-key-kv', "err='missing \"token\"=' password='TOP_SECRET_999888777'", 'TOP_SECRET_999888777'],
    ['double-encoded-trailing-bearer', '{"outer":"{\\"err\\":\\"expected Bearer \\",\\"password\\":\\"TOP_SECRET_999888777\\"}"}', 'TOP_SECRET_999888777'],
    ['depth1-trailing-bearer-space-kv', '{"outer":"err=\\"expected Bearer \\" password=\\"TOP_SECRET_999888777\\""}', 'TOP_SECRET_999888777'],
    ['escaped-trailing-quote-bearer', 'err="expected Bearer \\"" password="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['cookie-empty-eq-before-close', '{"hdr":"Cookie: sid=abc; empty=","password":"TOP_SECRET_999888777"}', 'TOP_SECRET_999888777'],
    ['digest-empty-eq-before-close', '{"hdr":"Authorization: Digest x=","password":"TOP_SECRET_999888777"}', 'TOP_SECRET_999888777'],
    ['contraction-before-single-secret', "It's failing: token='TOP_SECRET_999888777'", 'TOP_SECRET_999888777'],
    ['truncated-prefix-quote', '...truncated err" password="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['newline-resets-unclosed-quote', 'err="unclosed\npassword="TOP_SECRET_999888777"', 'TOP_SECRET_999888777'],
    ['escaped-quote-in-earlier-field', '{"x":"a\\"b","y":"expected Bearer ","password":"TOP_SECRET_999888777"}', 'TOP_SECRET_999888777'],
    // Pre-commit review B-2: valid JSON secrets containing opposite quote + structural delimiter must not leak tail
    ['b2-json-single-quote-comma', JSON.stringify({ password: "abc',TOP_SECRET_TAIL_999" }), 'TOP_SECRET_TAIL_999'],
    ['b2-json-single-quote-paren', JSON.stringify({ password: "foo')TOP_SECRET_TAIL_888" }), 'TOP_SECRET_TAIL_888'],
    ['b2-json-single-quote-colon', JSON.stringify({ password: "foo':TOP_SECRET_TAIL_777" }), 'TOP_SECRET_TAIL_777'],
    ['b2-single-quoted-double-comma', "{'password':'abc\",TOP_SECRET_TAIL_222'}", 'TOP_SECRET_TAIL_222'],
    // Pre-commit review B-3: 4 quote-phase desync vectors
    ['b3-1-non-sep-secret-key', '"token" err="missing \'key\':" "password":"SECRET_DESYNC_1"', 'SECRET_DESYNC_1'],
    ['b3-2-delim-opening-string', 'a=")" err="expected Bearer " password="SECRET_DESYNC_3"', 'SECRET_DESYNC_3'],
    ['b3-2-comma-opening-string', 'a=",!" err="expected Bearer " password="SECRET_DESYNC_4"', 'SECRET_DESYNC_4'],
    ['b3-3-depth2-bearer', JSON.stringify({ outer: JSON.stringify({ inner: 'err="expected Bearer " password="SECRET_DESYNC_9"' }) }), 'SECRET_DESYNC_9'],
    ['b3-3-depth2-token', JSON.stringify({ outer: JSON.stringify({ inner: 'err="expected token: " password="SECRET_DESYNC_10"' }) }), 'SECRET_DESYNC_10'],
    ['b3-3-adjacent-close-quote', 'err="expected Bearer "password="SECRET_DESYNC_7"', 'SECRET_DESYNC_7'],
    ['b3-3-plus-close-quote', 'err="expected Bearer "+password="SECRET_DESYNC_8"', 'SECRET_DESYNC_8'],
    ['b3-4-same-quote-nested-key', JSON.stringify({ log: 'err="missing "token":" password="TOP_SECRET_SQ_1"' }), 'TOP_SECRET_SQ_1'],
    // Pre-commit review NB-1 / NB-5: base64 trailing = cookie & double-escaped \n / \u000a
    ['nb1-base64-cookie-close', 'err="Cookie: sid=YWRtaW4=" other="KEEP_ME_OK"', 'YWRtaW4='],
    // Round 2 R2-B1: trailing literal backslash before closing quote (bsRun=2/5) must close quote depth cleanly
    ['r2-b1-win-path-json', JSON.stringify({ path: 'C:\\Users\\foo\\' }) + ' err="expected Bearer " password="SUPER_SECRET_WIN_JSON"', 'SUPER_SECRET_WIN_JSON'],
    ['r2-b1-even-bs2', 'a="foo\\\\" err="expected Bearer " password="SUPER_SECRET_EVEN_BS2"', 'SUPER_SECRET_EVEN_BS2'],
    ['r2-b1-even-bs-nested', JSON.stringify({ outer: 'a="foo\\\\" err="expected Bearer " password="SUPER_SECRET_EVEN_BS3"' }), 'SUPER_SECRET_EVEN_BS3'],
    ['r2-b1-sq-even-bs', "a='foo\\\\' err='expected Bearer ' password='SECRET_SQ_EVEN_BS'", 'SECRET_SQ_EVEN_BS'],
    // Round 2 R2-B2: adjacent closing quote immediately after : or =, and nested same-quote variants
    ['r2-b2-colon-adj', 'err="expected token:"password="SUPER_SECRET_COL_ADJ"', 'SUPER_SECRET_COL_ADJ'],
    ['r2-b2-eq-adj', 'err="expected token="password="SUPER_SECRET_EQ_ADJ"', 'SUPER_SECRET_EQ_ADJ'],
    ['r2-b2-nested-adj', JSON.stringify({ log: 'err="missing "foo bar":"password="TOP_SECRET_SQ_ADJ"' }), 'TOP_SECRET_SQ_ADJ'],
    ['r2-b2-nested-plain', 'err="missing "token":" password="TOP_SECRET_SQ_PLAIN"', 'TOP_SECRET_SQ_PLAIN'],
    ['r2-b2-bare-after-close', 'err="expected Bearer "foo password="TOP_SECRET_BARE_AFTER"', 'TOP_SECRET_BARE_AFTER'],
    ['r2-b2-nested-escaped-bs', JSON.stringify({ log: 'err="missing "a\\b":" password="TOP_SECRET_ESC_BS"' }), 'TOP_SECRET_ESC_BS'],
  ];

  for (const [label, input, secret] of leakCases) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `${label} leaked secret: ${out}`);
  }

  // Non-sensitive JSON with trailing Bearer/token must NOT be corrupted
  const cleanJson = '{"err":"expected Bearer ","other":"hello"}';
  assert.equal(redactSensitiveText(cleanJson), cleanJson);

  const parsedNested = JSON.parse(
    redactSensitiveText(JSON.stringify({ "x 'token':": { password: 'SUPER_SECRET_VALUE_987654321' } }))
  );
  assert.equal(parsedNested["x 'token':"].password, '[REDACTED]');

  const parsedDouble = JSON.parse(
    redactSensitiveText('{"outer":"{\\"hdr\\":\\"Authorization: Digest realm=\\\\\\"r\\\\\\", response=\\\\\\"DIGEST_SEC_26\\\\\\"\\",\\"other\\":\\"ok\\"}"}')
  );
  assert.equal(parsedDouble.outer.includes('DIGEST_SEC_26'), false);
  assert.equal(parsedDouble.outer.includes('"other":"ok"'), true);

  // NB-1: Cookie ending in base64 '=' inside quotes must not swallow following fields
  const nb1Out = redactSensitiveText('err="Cookie: sid=YWRtaW4=" other="KEEP_ME_OK"');
  assert.equal(nb1Out.includes('YWRtaW4='), false);
  assert.equal(nb1Out.includes('other="KEEP_ME_OK"'), true);

  // NB-5: Double-escaped \\n and \u000a in param-list auth/cookie preserve following lines
  const nb5DoubleNl = redactSensitiveText(
    JSON.stringify(JSON.stringify({ log: 'line1\nAuthorization: Digest x="SECRET_NB5"\nKEEP_LINE3' }))
  );
  assert.equal(nb5DoubleNl.includes('SECRET_NB5'), false);
  assert.equal(nb5DoubleNl.includes('KEEP_LINE3'), true);
  const nb5UnicodeNl = redactSensitiveText('{"log":"Cookie: sid=SECRET_NB5B\\u000aKEEP_LINE3"}');
  assert.equal(nb5UnicodeNl.includes('SECRET_NB5B'), false);
  assert.equal(nb5UnicodeNl.includes('KEEP_LINE3'), true);
});

/* ============================================================================
 * 2. JSON-escaped whitespace (\n/\r/\t/\u000a) & CLI flags (I-0131, I-0143)
 * ============================================================================ */

test('v3.10.8: redactSensitiveText handles JSON-escaped whitespace boundaries and CLI secret flags', () => {
  const samples = [
    ['json-nl-password', JSON.stringify({ log: 'line1\npassword=SUPER_SECRET_01\nline3' }), 'SUPER_SECRET_01', true],
    ['json-nl-token', JSON.stringify({ log: 'line1\ntoken: SUPER_SECRET_02\nline3' }), 'SUPER_SECRET_02', true],
    ['json-nl-x-api-key', JSON.stringify({ log: 'line1\nx-api-key: SUPER_SECRET_03\nline3' }), 'SUPER_SECRET_03', true],
    ['json-tab-auth-token', JSON.stringify({ log: 'line1\tAuthorization: Token SUPER_SECRET_04\nline3' }), 'SUPER_SECRET_04', true],
    ['json-nl-auth-digest', JSON.stringify({ log: 'line1\nAuthorization: Digest username="u", response="SUPER_SECRET_05"\nline3' }), 'SUPER_SECRET_05', true],
    ['json-nl-auth-aws4', JSON.stringify({ log: 'line1\nAuthorization: AWS4-HMAC-SHA256 Credential=AKIA/2026, Signature=SUPER_SECRET_06\nline3' }), 'SUPER_SECRET_06', true],
    ['json-nl-cookie', JSON.stringify({ log: 'line1\nCookie: sid=SUPER_SECRET_07\nline3' }), 'SUPER_SECRET_07', true],
    ['json-nl-bearer', JSON.stringify({ log: 'line1\nBearer SUPER_SECRET_08\nline3' }), 'SUPER_SECRET_08', true],
    ['json-nl-sk', JSON.stringify({ log: 'line1\nsk-1234567890abcdef\nline3' }), 'sk-1234567890abcdef', true],
    ['json-nl-aiza', JSON.stringify({ log: 'line1\nAIzaSy1234567890abcdef\nline3' }), 'AIzaSy1234567890abcdef', true],
    ['json-cr-gsk', JSON.stringify({ log: 'line1\rgsk_1234567890abcdef\nline3' }), 'gsk_1234567890abcdef', true],
    ['json-double-esc-nl', JSON.stringify(JSON.stringify({ log: 'line1\npassword=DOUBLE_ESC_SECRET_09' })), 'DOUBLE_ESC_SECRET_09', false],
    ['json-unicode-u000a', '{"log":"line1\\u000apassword=UNICODE_NL_SECRET_10"}', 'UNICODE_NL_SECRET_10', true],
    ['win-path-token', 'C:\\token=WIN_PATH_SECRET_11', 'WIN_PATH_SECRET_11', false],
    ['cli-eq-password', 'curl --password=CLI_SECRET_12 https://example.com', 'CLI_SECRET_12', false],
    ['cli-eq-api-key', 'curl --api-key=CLI_SECRET_13 --token="CLI_SECRET_14"', 'CLI_SECRET_13', false],
    ['cli-space-password', 'curl --password CLI_SECRET_15 https://example.com', 'CLI_SECRET_15', false],
    ['cli-single-dash-password', 'tool -password CLI_SECRET_15B https://example.com', 'CLI_SECRET_15B', false],
    ['json-nl-cli-flag', JSON.stringify({ log: 'cmd\n--password=CLI_NL_SECRET_16' }), 'CLI_NL_SECRET_16', true],
  ];

  for (const [label, input, secret, checkJson] of samples) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `${label} leaked secret: ${out}`);
    if (checkJson) {
      const parsed = JSON.parse(out);
      if (input.includes('line3')) {
        assert.equal(parsed.log.includes('line3'), true, `${label} swallowed trailing line3: ${out}`);
      }
    }
  }

  // Flag followed by another flag must not swallow the next flag
  assert.equal(redactSensitiveText('cli --password --help'), 'cli --password --help');
});

/* ============================================================================
 * 3. Auth schemes (MAC/AWS/Hawk/Custom/Digest = ) & early-delim API keys (I-0144)
 * ============================================================================ */

test('v3.10.8: redactSensitiveText masks MAC/AWS/Hawk/custom auth schemes, spaced Digest, and early-delimiter API keys', () => {
  const samples = [
    ['auth-mac', 'Authorization: MAC id="h480", ts="1336363200", nonce="dj83hs9s", mac="MAC_SECRET_999"', 'MAC_SECRET_999'],
    ['auth-aws', 'Authorization: AWS AKIAIOSFODNN7EXAMPLE:AWS_SECRET_999', 'AWS_SECRET_999'],
    ['auth-hawk', 'Authorization: Hawk id="dh37fgj492je", ts="1353832234", mac="HAWK_SECRET_999"', 'HAWK_SECRET_999'],
    ['auth-digest-spaced', 'Authorization: Digest username = "Mufasa", response = "DIGEST_SPACED_999"', 'DIGEST_SPACED_999'],
    ['auth-digest-json-spaced', '{"h":"Authorization: Digest username = \\"Mufasa\\", response = \\"DIGEST_JSON_999\\""}', 'DIGEST_JSON_999'],
    ['auth-custom-single', 'Authorization: CustomScheme CUSTOM_SECRET_999', 'CUSTOM_SECRET_999'],
    ['auth-custom-quoted', '{"h":"Authorization: CustomScheme \\"CUSTOM_QUOTED_999\\""}', 'CUSTOM_QUOTED_999'],
    ['auth-custom-params', 'Authorization: CustomParam id = "1", sig = "CUSTOM_PARAM_999"', 'CUSTOM_PARAM_999'],
    ['auth-vapid-k-first', 'Authorization: vapid k=PUBLIC_KEY_ABC, t=JWT_SECRET_VAPID_999', 'JWT_SECRET_VAPID_999'],
    ['auth-vapid-t-first', 'Authorization: vapid t=JWT_SECRET_111, k=PUBLIC_KEY_SECRET_222', 'PUBLIC_KEY_SECRET_222'],
    ['auth-scheme-dot', 'Authorization: Custom.v2 SECRET_DOT_SCHEME_999', 'SECRET_DOT_SCHEME_999'],
    ['auth-scheme-plus', 'Authorization: Custom+Auth SECRET_PLUS_SCHEME_999', 'SECRET_PLUS_SCHEME_999'],
    ['proxy-auth-custom', 'Proxy-Authorization: CustomProxy PROXY_SECRET_999', 'PROXY_SECRET_999'],
    ['api-key-sk-dot', 'sk-ab.cdef1234567890', 'cdef1234567890'],
    ['api-key-aiza-dot', 'AIzaSy.1234567890abcd', '1234567890abcd'],
    ['api-key-gsk-plus', 'gsk_ab+1234567890ab', '1234567890ab'],
    ['api-key-xai-slash', 'xai-ab/1234567890ab', '1234567890ab'],
  ];

  for (const [label, input, secret] of samples) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `${label} leaked secret: ${out}`);
  }

  // Must not over-consume trailing prose or match short non-secret prefixes
  const customWithProse = redactSensitiveText('Authorization: CustomScheme SECRET_TOK failed with 401');
  assert.equal(customWithProse.includes('SECRET_TOK'), false);
  assert.equal(customWithProse.endsWith('failed with 401'), true);
  assert.equal(redactSensitiveText('token: mysecret keep_prose').endsWith('keep_prose'), true);
  assert.equal(redactSensitiveText('prefix sk-test is short'), 'prefix sk-test is short');
});

/* ============================================================================
 * 4. Backslash depth parity (odd literal backslashes & valBs=2/4) (I-0145)
 * ============================================================================ */

test('v3.10.8: redactSensitiveText handles odd literal backslashes before JSON keys and valBs=2/4 trailing backslashes', () => {
  const samples = [
    ['odd-bs-1-literal', JSON.stringify({ err: 'path\\"password":"TOP_SECRET_BS1"' }), 'TOP_SECRET_BS1'],
    ['odd-bs-3-literal', JSON.stringify({ err: 'path\\\\\\"password":"TOP_SECRET_BS3"' }), 'TOP_SECRET_BS3'],
    ['odd-bs-4-literal', JSON.stringify({ err: 'path\\\\\\\\"password":"TOP_SECRET_BS4"' }), 'TOP_SECRET_BS4'],
    ['valbs-2-run-4', '\\\\"token\\\\":\\\\"foo\\\\\\\\",\\\\"password\\\\":\\\\"TOP_SECRET_V2_4\\\\"', 'TOP_SECRET_V2_4'],
    ['valbs-2-run-6', '\\\\"token\\\\":\\\\"foo\\\\\\\\\\\\",\\\\"password\\\\":\\\\"TOP_SECRET_V2_6\\\\"', 'TOP_SECRET_V2_6'],
    ['valbs-2-inner-esc', '\\\\"token\\\\":\\\\"a\\\\\\"INNER_V2_SECRET\\\\",\\\\"password\\\\":\\\\"TOP_SECRET_V2_IN\\\\"', 'INNER_V2_SECRET'],
    ['valbs-2-outer-stop', '\\\\"token\\\\":\\\\"VAL_V2_OUT\\",\\"password\\":\\"TOP_SECRET_V2_OUT\\"', 'TOP_SECRET_V2_OUT'],
    ['valbs-4-run-8', '\\\\\\\\"token\\\\\\\\":\\\\\\\\"foo\\\\\\\\\\\\\\\\",\\\\\\\\"password\\\\\\\\":\\\\\\\\"TOP_SECRET_V4_8\\\\\\\\"', 'TOP_SECRET_V4_8'],
    ['valbs-4-inner-esc', '\\\\\\\\"token\\\\\\\\":\\\\\\\\"a\\\\\\\\\\"INNER_V4_SECRET\\\\\\\\",\\\\\\\\"password\\\\\\\\":\\\\\\\\"TOP_SECRET_V4_IN\\\\\\\\"', 'INNER_V4_SECRET'],
    ['valbs-1-run-5', JSON.stringify('{"token":"foo\\\\","password":"TOP_SECRET_L1_5"}'), 'TOP_SECRET_L1_5'],
    ['valbs-1-inner-esc', JSON.stringify('{"token":"foo\\"bar","password":"TOP_SECRET_L1_IN"}'), 'TOP_SECRET_L1_IN'],
  ];

  for (const [label, input, secret] of samples) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `${label} leaked secret: ${out}`);
  }
});

/* ============================================================================
 * 5. RFC 3986 URL userinfo credential redaction (I-0120, I-0132, I-0146)
 * ============================================================================ */

test('v3.10.8: redactSensitiveText masks RFC 3986 URL userinfo without false-positiving emails or path @', () => {
  const secretUrls = [
    ['https-user-pass', 'https://alice:SUPER_SECRET_U1@api.example.com/v1/translate', 'SUPER_SECRET_U1'],
    ['https-token-only', 'https://SUPER_SECRET_U2@api.example.com/v1/translate', 'SUPER_SECRET_U2'],
    ['json-url-userinfo', '{"url":"https://user:TOP_SECRET_U3@api.example.com/v1"}', 'TOP_SECRET_U3'],
    ['json-escaped-slashes', '{"url":"https:\\/\\/user:TOP_SECRET_U4@api.example.com\\/v1"}', 'TOP_SECRET_U4'],
    ['at-inside-password', 'https://user:p@ssSECRET_U5@api.example.com/v1', 'ssSECRET_U5'],
    ['ipv6-authority', 'https://user:SECRET_U6@[::1]:8443/v1', 'SECRET_U6'],
    ['postgres-scheme', 'postgres://admin:SECRET_U7@db.internal:5432/app', 'SECRET_U7'],
    ['percent-encoded-url', '?redirect=https%3A%2F%2Fuser%3ASECRET_U8%40api.example.com%2Fv1', 'SECRET_U8'],
    ['percent-encoded-raw-at', '?redirect=https%3A%2F%2Fuser:SECRET_U9@api.example.com%2Fv1', 'SECRET_U9'],
    ['double-encoded-url', '?redirect=https%253A%252F%252Fuser%253ASECRET_U_DBL%2540api.example.com%252Fv1', 'SECRET_U_DBL'],
    ['double-escaped-slashes', 'https:\\\\/\\\\/user:SECRET_U_ESC2@api.example.com', 'SECRET_U_ESC2'],
    ['double-stringified-slashes', JSON.stringify(JSON.stringify({ url: 'https:\\/\\/user:SECRET_U_ESC4@api.example.com' })), 'SECRET_U_ESC4'],
    ['json-nl-url', '{"log":"line1\\nhttps://user:SECRET_U10@api.example.com/v1\\nline3"}', 'SECRET_U10'],
  ];

  for (const [label, input, secret] of secretUrls) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `${label} leaked userinfo: ${out}`);
    assert.equal(out.includes('[REDACTED]'), true, `${label} must emit [REDACTED]: ${out}`);
  }

  // Idempotency and non-false-positives (including B-5 & / ] / %20 stop boundaries)
  assert.equal(redactSensitiveText('https://[REDACTED]@api.example.com/v1'), 'https://[REDACTED]@api.example.com/v1');
  assert.equal(redactSensitiveText('contact alice@example.com for support'), 'contact alice@example.com for support');
  assert.equal(
    redactSensitiveText('https://example.com/users/@alice?email=bob@example.com'),
    'https://example.com/users/@alice?email=bob@example.com'
  );
  assert.equal(
    redactSensitiveText('?callback=https://app.example.com&contact=alice@example.com'),
    '?callback=https://app.example.com&contact=alice@example.com'
  );
  assert.equal(
    redactSensitiveText('[https://example.com][alice@bob.com]'),
    '[https://example.com][alice@bob.com]'
  );
  assert.equal(
    redactSensitiveText('?msg=https%3A%2F%2Fexample.com%20alice%40bob.com'),
    '?msg=https%3A%2F%2Fexample.com%20alice%40bob.com'
  );
  assert.equal(redactSensitiveText('https://@example.com/v1'), 'https://@example.com/v1');
  assert.equal(redactSensitiveText(`${'a'.repeat(65)}://user:pass@host`).includes('pass'), true);
  assert.equal(redactSensitiveText('1invalid://user:pass@host').includes('pass'), true);
});

/* ============================================================================
 * 6. Encoded delimiters (%3F/%23/%253B), %09 tab keys, & bare form params (I-0119, I-0129, I-0147)
 * ============================================================================ */

test('v3.10.8: URL secret detector & redactor block %3F/%23/%09/%253B across all 6 settings validators and bare form params', async () => {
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
      const masked = redactSensitiveText(url);
      assert.equal(masked.includes('SECRET_V'), false, `redactSensitiveText leaked: ${url} -> ${masked}`);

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

    // Bare form-urlencoded parameters without leading delimiter
    const bareFormCases = [
      ['bare-pct-key', 'api%5Fkey=FORM_SEC_1&foo=bar', 'FORM_SEC_1'],
      ['bare-bracket-key', 'auth[token][0]=FORM_SEC_2&foo=bar', 'FORM_SEC_2'],
      ['bare-pct-bracket', 'auth%5Btoken%5D=FORM_SEC_3&foo=bar', 'FORM_SEC_3'],
      ['bare-pct-eq', 'password%3DFORM_SEC_4&foo=bar', 'FORM_SEC_4'],
      ['bare-dot-key', 'auth.password=FORM_SEC_5&foo=bar', 'FORM_SEC_5'],
      ['json-nl-bare-form', '{"body":"line1\\napi%5Fkey=FORM_SEC_6&foo=bar"}', 'FORM_SEC_6'],
      ['json-u000a-bare-form', '{"body":"line1\\u000aapi%5Fkey=FORM_SEC_U000A&x=1"}', 'FORM_SEC_U000A'],
      ['nb3-colon-bare-form', 'body:api%5Fkey=FORM_SEC_7&x=1', 'FORM_SEC_7'],
      ['nb3-eq-bare-form', 'body=api%5Fkey%3DFORM_SEC_8&x=1', 'FORM_SEC_8'],
      // Pre-commit review B-6: whitespace after = / %3D
      ['b6-auth-sp', 'http://127.0.0.1:11434/v1?auth= SECRET_URL_SP1', 'SECRET_URL_SP1'],
      ['b6-bracket-sp', 'http://127.0.0.1:11434/v1?auth[token]= SECRET_URL_SP2', 'SECRET_URL_SP2'],
      ['b6-pct-key-sp', 'http://127.0.0.1:11434/v1?%70assword= SECRET_URL_SP3', 'SECRET_URL_SP3'],
      ['b6-pct-eq-sp', 'http://127.0.0.1:11434/v1?token%3D SECRET_URL_SP4', 'SECRET_URL_SP4'],
    ];
    for (const [label, input, secret] of bareFormCases) {
      const out = redactSensitiveText(input);
      assert.equal(out.includes(secret), false, `${label} leaked: ${out}`);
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
      const root = ui.getOpenModalRoot();
      const baseInput = root.querySelector('[data-testid="ko-qs-llm-url"]');
      const saveBtn = root.querySelector('[data-testid="ko-qs-save"]');
      baseInput.value = 'http://127.0.0.1:11434/v1?%09password=UI_SECRET';
      saveBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(saveCalls.length, 0, 'Quick Settings UI must reject %09password URL before calling saveSettings');
      ui.dispose();
    } finally {
      happyWin.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v3.10.8: secret-redactor maintains linear O(N) performance on 256KB adversarial inputs', () => {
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
});

/* ============================================================================
 * 7. Release tarball includes src/ and extracted CLI runs cleanly (I-0148)
 * ============================================================================ */

test('v3.10.8: packed release tarball includes src/ and extracted host/cli.js + ensure_ko_thought_patch.js run without MODULE_NOT_FOUND', () => {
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
    assert.equal(cliStatus.manifestSchema, 'AddonManifest.v3');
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
    assert.equal(patchStatus.manifestSchema, 'AddonManifest.v3');
    assert.equal(patchStatus.settingsCorrupted, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

/* ============================================================================
 * 8. Non-object customProviders[].headers Fail-Closed (I-0149)
 * ============================================================================ */

test('v3.10.8: non-object customProviders[].headers is rejected fail-closed (0-write) across all validators', async () => {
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
});

/* ============================================================================
 * 9. bootstrap.js saveSettings & sanitizeBodyTemplate Fail-Closed (I-0150)
 * ============================================================================ */

test('v3.10.8: bootstrap saveSettings rejects top-level secrets & proto keys (0-write) and sanitizeBodyTemplate rejects proto keys', async () => {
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
});

/* ============================================================================
 * 10. Release-note hygiene rules (I-0151) & configuration.md parity (I-0152)
 * ============================================================================ */

test('v3.10.8: check-public-text-hygiene release-note profile detects SonarQube and raw CRITICAL/HIGH severity', () => {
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
});

test('v3.10.8: docs/reference/configuration.md documents customProviders[].allowRemoteHttps strict boolean and header/proto contracts', () => {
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
});
