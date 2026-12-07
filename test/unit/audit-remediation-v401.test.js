'use strict';

/**
 * Audit Remediation & Regression Test Suite for v4.0.1:
 * - Quoted bracket & triple percent-encoded secret URL params across all 7 settings validators (0-write) & redactor
 * - Quoted values for percent-encoded / bracket URL & form secret keys
 * - Encoded-level-aware URL userinfo, RFC 3986 sub-delims, and 17..64-char compound schemes (0 email false positives)
 * - O(N) nested same-quote phase synchronization (=, :, URL, >64 chars) & 256KB linear stress
 * - Multi-token / multi-quoted custom Authorization credentials, hex-escaped whitespace, CLI -u/--user flags
 * - Strict SemVer 2.0.0 Node version guard (1:1 parity with host/addon-registry compareSemver)
 * - Fail-fast Node guard before third-party require() & disk I/O across all 6 CLI/script entrypoints (node_modules absent)
 * - ES2020 Array.prototype.toSorted-absent cache hydration fallback (source + dist/renderer.js VM)
 * - Standalone & bridge bootstrap saveSettings strict boolean allowRemoteHttps enforcement
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync, spawnSync } = require('node:child_process');
const { Window } = require('happy-dom');

const {
  hasForbiddenSecretUrlParam,
  redactSensitiveText,
} = require('../../src/core/secret-redactor');
const { isForbiddenIp, validateTranslationEndpointUrl } = require('../../src/adapters/translators/endpoint-validator');
const { createTranslationService } = require('../../src/core/translation-service');
const { createProviderRegistry } = require('../../src/core/provider-registry');
const { saveTranslatorSettings, readTranslatorSettings } = require('../../host/config-store');
const { parseAndValidateImportedSettingsJson } = require('../../src/adapters/antigravity/settings-backup');
const { validateCustomProviderSpec } = require('../../src/adapters/translators/custom-provider');
const { validateCloudApiConfig } = require('../../src/adapters/translators/cloud-api');
const { createLocalLlmAdapter } = require('../../src/adapters/translators/local-llm');
const { createHostCapabilityAdapter } = require('../../src/adapters/antigravity/host-capability-adapter');
const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
const { createKoTranslator } = require('../../src/index');
const {
  parseStrictSemver,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
  assertCliMainNodeVersion,
} = require('../../host/node-version-guard');
const { compareSemver } = require('../../host/addon-registry');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function copyDirSync(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, ent.name);
    const dstPath = path.join(dstDir, ent.name);
    if (ent.isDirectory()) {
      copyDirSync(srcPath, dstPath);
    } else if (ent.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

// ============================================================================
// 1. Quoted bracket & triple percent-encoded secret URL params (I-0153, I-0164)
// ============================================================================
test('v4.0.1: quoted bracket and triple percent-encoded secret URL params are rejected across all 7 settings validators (0-write) and redacted', async () => {
  const SEC = 'PLAIN_SEC_99999';
  const bypassUrls = [
    `https://api.example.com/v1?cfg['token']=${SEC}`,
    `https://api.example.com/v1?cfg['a.token']=${SEC}`,
    `https://api.example.com/v1?cfg[ 'token' ]=${SEC}`,
    `https://api.example.com/v1?cfg["password"]=${SEC}`,
    `https://api.example.com/v1?cfg%5B%27token%27%5D=${SEC}`,
    `https://api.example.com/v1?cfg%5B%22password%22%5D=${SEC}`,
    `https://api.example.com/v1?user['api_key']=${SEC}`,
    `https://api.example.com/v1?a['b']["token"][0]=${SEC}`,
    `https://api.example.com/v1?a=1%25253Bpassword=${SEC}`,
    `https://api.example.com/v1?%252570assword=${SEC}`,
    `https://api.example.com/v1?a=1%252526token=${SEC}`,
    `https://api.example.com/v1?redirect=http://x%25253Fsecret%25253D${SEC}`,
    `https://api.example.com/v1?redirect=http://x%252523key%25253D${SEC}`,
  ];

  // (a) Direct detector + redactor
  for (const u of bypassUrls) {
    assert.equal(hasForbiddenSecretUrlParam(u), true, `hasForbiddenSecretUrlParam missed: ${u}`);
    const masked = redactSensitiveText(u);
    assert.equal(masked.includes(SEC), false, `redactSensitiveText leaked URL: ${u} -> ${masked}`);
  }

  // Non-secret quoted bracket keys must remain preserved (0 false positives)
  assert.equal(hasForbiddenSecretUrlParam("https://api.example.com/v1?cfg['lang']=ko"), false);
  assert.equal(hasForbiddenSecretUrlParam("https://api.example.com/v1?cfg['a.lang']=ko"), false);
  assert.equal(redactSensitiveText("https://api.example.com/v1?cfg['lang']=ko"), "https://api.example.com/v1?cfg['lang']=ko");
  assert.equal(redactSensitiveText(`{"cfg['lang']":"ko"}`), `{"cfg['lang']":"ko"}`);

  // Form and JSON quoted bracket secret keys (including spaces, dot-in-quotes, and triple-escaped JSON)
  for (const s of [
    `auth['token']=${SEC}`,
    `{"cfg['token']":"${SEC}"}`,
    `{"cfg[ 'token' ]":"${SEC}"}`,
    `{"cfg['a.token']":"${SEC}"}`,
    `{"cfg[\\"password\\"]":"${SEC}"}`,
    `{'cfg["password"]':'${SEC}'}`,
    `{"url":"https://api.example.com/v1?cfg[\\"password\\"]=${SEC}"}`,
    `{"log":"{\\"url\\":\\"https://api.example.com/v1?cfg[\\\\\\"password\\\\\\"]=${SEC}\\"}"}`,
  ]) {
    const out = redactSensitiveText(s);
    assert.equal(out.includes(SEC), false, `Quoted bracket form/JSON leaked: ${s} -> ${out}`);
  }

  // (b) All 7 settings persistence validators must reject with 0 writes
  const tmpDir = makeTempDir('ko-v401-val-');
  try {
    const paths = {
      SETTINGS_DIR: tmpDir,
      SETTINGS_PATH: path.join(tmpDir, 'ko_translator_settings.json'),
      CONFIG_PATH: path.join(tmpDir, 'config.json'),
    };
    const sampleUrls = [
      `https://api.example.com/v1?cfg['token']=${SEC}`,
      `https://api.example.com/v1?cfg%5B%27token%27%5D=${SEC}`,
      `https://api.example.com/v1?a=1%25253Bpassword=${SEC}`,
    ];

    for (const badUrl of sampleUrls) {
      // 1. host/config-store.js (real disk persistence — 0 files created)
      assert.throws(
        () => saveTranslatorSettings({ llmConfig: { baseUrl: badUrl, allowRemoteHttps: true } }, paths),
        /FORBIDDEN_SECRET_QUERY/
      );
      assert.equal(fs.existsSync(paths.SETTINGS_PATH), false, `config-store wrote to disk for ${badUrl}`);
      assert.equal(readTranslatorSettings(paths).llmConfig.baseUrl, 'http://127.0.0.1:11434');

      // 2. settings-backup.js
      assert.throws(
        () =>
          parseAndValidateImportedSettingsJson(
            JSON.stringify({
              schemaVersion: 1,
              enabled: true,
              translateThinking: true,
              showThinking: true,
              translateStaticUi: true,
              provider: 'local-llm',
              llmConfig: { baseUrl: badUrl, model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: true, timeoutMs: 15000 },
              cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', timeoutMs: 20000 },
              customProviders: [],
            })
          ),
        /FORBIDDEN_SECRET_QUERY/
      );

      // 3. custom-provider.js
      assert.throws(
        () =>
          validateCustomProviderSpec({
            id: 'cp-sec',
            name: 'CP',
            endpointUrl: badUrl,
            allowRemoteHttps: true,
          }),
        /FORBIDDEN_SECRET_QUERY/
      );

      // 4. cloud-api.js
      assert.throws(
        () => validateCloudApiConfig({ preset: 'openai-compat', baseUrl: badUrl, model: 'gpt-4o-mini' }),
        /ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN/
      );

      // 5. local-llm.js
      const llm = createLocalLlmAdapter({
        llmConfigPort: {
          getLlmConfig: () => ({ baseUrl: badUrl, model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: true }),
        },
        fetchFn: async () => {
          throw new Error('UNEXPECTED_FETCH_CALL');
        },
      });
      await assert.rejects(() => llm.translate('hello'), /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/);

      // 6. host-capability-adapter.js (V3 native settingsBridge — 0 host writes)
      let hostWrites = 0;
      const v3RawCtx = {
        apiVersion: 3,
        meta: { pluginId: 'ko-thought-translator', version: '4.0.1', trustLevel: 'trusted' },
        env: { surface: 'desktop', hostVersion: '4.0.0', capabilities: { hasSettingsBridge: true } },
        ui: {
          injectStyle() {},
          removeStyle() {},
          registerStatusItem: () => ({ update() {}, dispose() {} }),
          registerCommand: () => () => {},
          openModal: () => ({ contentRoot: null, close() {} }),
          registerSettingsPage: () => () => {},
        },
        lifecycle: { signal: null, onDispose() {} },
        dom: { getNoTranslateSelector: () => '', isElementInsideIgnored: () => false },
        storage: { get: () => null, set: async () => true, delete: async () => true, keys: () => [] },
        settingsBridge: {
          get: () => ({ status: 'ok', revision: 1, data: { schemaVersion: 1, provider: 'google-translate' }, reason: null }),
          save: async () => {
            hostWrites += 1;
            return { ok: true };
          },
          onChange: () => () => {},
        },
      };
      const cap = createHostCapabilityAdapter(v3RawCtx);
      const v3Res = await cap.saveSettings({
        llmConfig: { baseUrl: badUrl, allowRemoteHttps: true },
      });
      assert.equal(v3Res.ok, false);
      assert.equal(hostWrites, 0);

      // 7. quick-settings-ui.js modal save & runtime save path (0 host writes)
      const win = new Window({ url: 'https://antigravity.local/' });
      try {
        const runtime = createKoTranslator({
          win,
          doc: win.document,
          hostCapability: v3RawCtx,
          settings: { schemaVersion: 1, enabled: true, provider: 'local-llm' },
        });
        const rtRes = await runtime.saveSettings({
          llmConfig: { baseUrl: badUrl, allowRemoteHttps: true },
        });
        assert.equal(rtRes.ok, false);
        assert.equal(rtRes.persisted, false);
        assert.equal(hostWrites, 0);

        const qs = createQuickSettingsUi({ win, doc: win.document, translator: runtime });
        runtime.start();
        qs.start();
        qs.openModal();
        const modalRoot = qs.getOpenModalRoot();
        const urlInput = modalRoot.querySelector('[data-testid="ko-qs-llm-url"]');
        const saveBtn = modalRoot.querySelector('[data-testid="ko-qs-save"]');
        const feedback = modalRoot.querySelector('.ko-qs-feedback');
        urlInput.value = badUrl;
        saveBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(feedback.getAttribute('data-kind'), 'err');
        assert.match(feedback.textContent, /비밀 쿼리/);
        assert.equal(hostWrites, 0);
        qs.dispose();
        runtime.dispose();
      } finally {
        win.close();
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. Quoted values of percent-encoded & bracket URL/form secret keys (I-0154)
// ============================================================================
test('v4.0.1: scanUrlParamValueRange redacts quoted values of percent-encoded and bracket URL/form secret keys cleanly', () => {
  const SEC = 'PLAIN_SEC_99999';
  const cases = [
    [`https://api.example.com/v1?%70assword="${SEC}"`, 'https://api.example.com/v1?%70assword="[REDACTED]"'],
    [`https://api.example.com/v1?auth[token][0]="${SEC}"`, 'https://api.example.com/v1?auth[token][0]="[REDACTED]"'],
    [`https://api.example.com/v1?api%5Fkey='${SEC}'`, "https://api.example.com/v1?api%5Fkey='[REDACTED]'"],
    [`api%5Fkey="${SEC}"&foo=bar`, 'api%5Fkey="[REDACTED]"&foo=bar'],
    [`https://api.example.com/v1?%70assword="ab\\"cd${SEC}"&foo=bar`, 'https://api.example.com/v1?%70assword="[REDACTED]"&foo=bar'],
    [
      `{"url":"https://api.example.com/v1?%70assword=\\"${SEC}\\"&a=1"}`,
      '{"url":"https://api.example.com/v1?%70assword=\\"[REDACTED]\\"&a=1"}',
    ],
    [
      `{"url":"https://api.example.com/v1?cfg['token']=\\"${SEC}\\""}`,
      '{"url":"https://api.example.com/v1?cfg[\'token\']=\\"[REDACTED]\\""}',
    ],
    // Quoted values starting with structural delimiters (:, ,, ;, }, ], )) and nested inside outer quotes
    [`https://api.example.com/v1?%70assword=":${SEC}"&foo=bar`, 'https://api.example.com/v1?%70assword="[REDACTED]"&foo=bar'],
    [`msg="GET /v1?%70assword="${SEC}" 401"`, 'msg="GET /v1?%70assword="[REDACTED]" 401"'],
    [`msg="GET /v1?%70assword="${SEC}""`, 'msg="GET /v1?%70assword="[REDACTED]""'],
    [`msg="GET /v1?%70assword=":${SEC}" 401"`, 'msg="GET /v1?%70assword="[REDACTED]" 401"'],
    [`msg="GET /v1?auth[token][0]="${SEC}" 401"`, 'msg="GET /v1?auth[token][0]="[REDACTED]" 401"'],
  ];

  for (const [input, expected] of cases) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(SEC), false, `Leaked quoted URL/form secret: ${out}`);
    assert.equal(out, expected);
  }

  // Quoted JSON & Authorization secrets starting with structural delimiters (:, ,, ;, }, ], ))
  for (const [input, expected] of [
    [`{"password":":${SEC}"}`, '{"password":"[REDACTED]"}'],
    [`{"token":",${SEC}"}`, '{"token":"[REDACTED]"}'],
    [`{"api_key":";${SEC}"}`, '{"api_key":"[REDACTED]"}'],
    [`{"secret":"}${SEC}"}`, '{"secret":"[REDACTED]"}'],
    [`{"token":"]${SEC}"}`, '{"token":"[REDACTED]"}'],
    [`{"password":")${SEC}"}`, '{"password":"[REDACTED]"}'],
    [`{"log":"{\\"password\\":\\":${SEC}\\"}"}`, '{"log":"{\\"password\\":\\"[REDACTED]\\"}"}'],
    [`Authorization: Bearer ":${SEC}"`, '[REDACTED]'],
    [`Authorization: Digest response=":${SEC}"`, '[REDACTED]'],
  ]) {
    assert.equal(redactSensitiveText(input), expected, `Structural-leading quoted secret failed: ${input}`);
  }
  assert.equal(
    redactSensitiveText('{"err":"expected Bearer ","other":"ok"}'),
    '{"err":"expected Bearer ","other":"ok"}'
  );

  // Empty URL param right before outer JSON closing quote must NOT desync subsequent fields
  const emptyBoundary = `{"url":"https://api.example.com/v1?token=","password":"${SEC}"}`;
  assert.equal(
    redactSensitiveText(emptyBoundary),
    '{"url":"https://api.example.com/v1?token=","password":"[REDACTED]"}'
  );
  // Empty quoted value itself must not corrupt surrounding query
  assert.equal(redactSensitiveText('https://api.example.com/v1?%70assword=""&foo=bar'), 'https://api.example.com/v1?%70assword=""&foo=bar');
});

// ============================================================================
// 3. URL userinfo encodedLevel, RFC 3986 sub-delims, 17..64-char schemes (I-0155, I-0156, I-0157)
// ============================================================================
test('v4.0.1: URL userinfo redaction handles encodedLevel %25XX, RFC 3986 sub-delims, and 17..64-char schemes with 0 email false positives', () => {
  const SEC = 'PLAIN_SEC_99999';

  // (a) I-0155: encodedLevel=1 and encodedLevel=2 with encoded delimiters inside password
  for (const enc of ['%2F', '%3F', '%23', '%20', '%26', '%3B', '%40']) {
    const l1 = encodeURIComponent(`https://user:p${enc}${SEC}@api.example.com/v1`);
    const out1 = redactSensitiveText(l1);
    assert.equal(out1.includes(SEC), false, `Level-1 URL leaked ${enc}: ${out1}`);
    assert.equal(out1, 'https%3A%2F%2F[REDACTED]%40api.example.com%2Fv1');

    const l2 = encodeURIComponent(l1);
    const out2 = redactSensitiveText(l2);
    assert.equal(out2.includes(SEC), false, `Level-2 URL leaked ${enc}: ${out2}`);
    assert.equal(out2, 'https%253A%252F%252F[REDACTED]%2540api.example.com%252Fv1');

    const l3 = encodeURIComponent(l2);
    const out3 = redactSensitiveText(l3);
    assert.equal(out3.includes(SEC), false, `Level-3 URL leaked ${enc}: ${out3}`);
    assert.equal(out3, 'https%25253A%25252F%25252F[REDACTED]%252540api.example.com%25252Fv1');
  }
  const ampL1 = encodeURIComponent(`https://user:p&${SEC}@api.example.com/v1`);
  assert.equal(redactSensitiveText(ampL1), 'https%3A%2F%2F[REDACTED]%40api.example.com%2Fv1');

  // Encoded URL preceded by percent-encoded delimiters (%3D, %20, %22, %253D) & mixed raw colon
  for (const [input, expected] of [
    [
      `url%3Dhttps%3A%2F%2Fuser%3A${SEC}%40api.example.com%2Fv1`,
      'url%3Dhttps%3A%2F%2F[REDACTED]%40api.example.com%2Fv1',
    ],
    [
      `msg%20https%3A%2F%2Fuser%3A${SEC}%40api.example.com%2Fv1`,
      'msg%20https%3A%2F%2F[REDACTED]%40api.example.com%2Fv1',
    ],
    [
      `q%22https://user:${SEC}@api.example.com/v1`,
      'q%22https://[REDACTED]@api.example.com/v1',
    ],
    [
      `url%253Dhttps%253A%252F%252Fuser%253A${SEC}%2540api.example.com%252Fv1`,
      'url%253Dhttps%253A%252F%252F[REDACTED]%2540api.example.com%252Fv1',
    ],
    [
      `https%3A%2F%2Fuser:p%26${SEC}%40api.example.com/v1`,
      'https%3A%2F%2F[REDACTED]%40api.example.com/v1',
    ],
    // Mixed encoding depth (L2/L3 scheme with lower-level %40/%3A) and %2B (+) prefix
    [
      encodeURIComponent(`https%3A%2F%2Fuser%3A${SEC}@api.example.com%2Fv1`),
      'https%253A%252F%252F[REDACTED]%40api.example.com%252Fv1',
    ],
    [
      `https%25253A%25252F%25252Fuser%25253A${SEC}%2540api.example.com%25252Fv1`,
      'https%25253A%25252F%25252F[REDACTED]%2540api.example.com%25252Fv1',
    ],
    [
      `https%253A%252F%252Fuser%3Ap%2526${SEC}%2540api.example.com%252Fv1`,
      'https%253A%252F%252F[REDACTED]%2540api.example.com%252Fv1',
    ],
    [
      `a%2Bhttps%3A%2F%2Fuser%3A${SEC}%40api.example.com%2Fv1`,
      'a%2Bhttps%3A%2F%2F[REDACTED]%40api.example.com%2Fv1',
    ],
  ]) {
    assert.equal(redactSensitiveText(input), expected, `Encoded scheme/mixed userinfo failed: ${input}`);
  }

  // (b) I-0156: RFC 3986 sub-delims in plain userinfo (dot-username + numeric prefix & sub-delim in username)
  for (const sd of ['&', "'", '(', ')', ',', ';']) {
    const u = `https://user:p${sd}${SEC}@api.example.com/v1`;
    assert.equal(redactSensitiveText(u), 'https://[REDACTED]@api.example.com/v1', `Plain sub-delim ${sd} leaked`);
  }
  for (const u of [
    `https://user:p(a,b;c&d'e)${SEC}@api.example.com/v1`,
    `https://john.doe:1234&${SEC}@api.example.com/v1`,
    `https://alice.smith:999,${SEC}@api.example.com/v1`,
    `https://user&1:${SEC}@api.example.com/v1`,
    `https://user,1:${SEC}@api.example.com/v1`,
  ]) {
    assert.equal(redactSensitiveText(u), 'https://[REDACTED]@api.example.com/v1', `Plain userinfo leaked: ${u}`);
  }
  assert.equal(
    redactSensitiveText(`https://john.doe:1234&${SEC}@api.example.com:8443`),
    'https://[REDACTED]@api.example.com:8443'
  );
  // Sub-delim after host must stop before following email
  assert.equal(
    redactSensitiveText(`https://user:${SEC}@api.example.com,contact@other.com`),
    'https://[REDACTED]@api.example.com,contact@other.com'
  );

  // Zero false positives on non-userinfo URLs (plain & encoded) adjacent to emails
  for (const safe of [
    'https://a.com/x, user@example.com',
    'https://a.com, user@example.com',
    'https://a.com,user@example.com',
    'https://a.com;user@example.com',
    '(https://a.com)user@example.com',
    'url=https://a.com&email=user@example.com',
    "{'url':'https://a.com','email':'user@example.com'}",
    'https://api.example.com:8443,user@example.com',
    'https://localhost:3000;user@example.com',
    'https://redis:6379,user@example.com',
    'https://api.example.com:8443&email=alice@example.com',
    'https://api.example.com:8443&email=alice@example.com?next=1',
    encodeURIComponent('https://api.example.com/v1?email=alice@example.com'),
    'url%3Dhttps%3A%2F%2Fapi.example.com%26email%3Dalice%40example.com',
    'url%253Dhttps%253A%252F%252Fapi.example.com%2526email%253Dalice%2540example.com',
    'https%3A%2F%2Fapi.example.com%3A8443%26email%3Dalice%40example.com',
    'https%3A%2F%2Fapi.example.com%3A8443%26email%3Dalice%40example.com%2Ffoo',
    'https%3A%2F%2Fapi.example.com%3A8443%2Cuser%40example.com',
    'https%253A%252F%252Fapi.example.com%253A8443%252Cuser%2540example.com',
    'https%3A%2F%2Fredis%3A6379%2Cuser%40example.com',
    '(https%3A%2F%2Fa.com)user%40example.com',
    'url%3Dhttps%3A%2F%2Fapi.example.com%3A8443%26email%3Dalice%40example.com',
    'u=https%253A%252F%252Fapi.example.com%26email%3Dalice%40example.com',
  ]) {
    assert.equal(redactSensitiveText(safe), safe, `False positive on: ${safe}`);
  }

  // (c) I-0157: 17..64-char compound schemes
  for (const scheme of ['postgresql+psycopg2', 'postgresql+asyncpg', 'mssql+pyodbc', 'oracle+cx_oracle', 'mongodb+srv']) {
    const u = `${scheme}://dbuser:${SEC}@db.internal:5432/app`;
    assert.equal(redactSensitiveText(u), `${scheme}://[REDACTED]@db.internal:5432/app`);
  }
  assert.equal(redactSensitiveText(`${'a'.repeat(65)}://dbuser:${SEC}@db.internal/app`).includes(SEC), true);
});

// ============================================================================
// 4. Nested same-quote sync, multi-token custom auth, hex escapes, CLI -u/--user, O(N) (I-0158, I-0159, I-0165, I-0166)
// ============================================================================
test('v4.0.1: nested same-quote sync (=, :, >64 chars), custom multi-token auth, hex whitespace escapes, CLI -u/--user, and 256KB O(N)', () => {
  const SEC = 'PLAIN_SEC_99999';
  const TOP = 'TOP_SECRET_VAL_98765';

  // (a) I-0158: nested same-quote with =, :, URL, >64 chars, (, UNC backslash, and adjacent closing quote
  for (const s of [
    `log="prefix "a=1" Bearer " password="${TOP}"`,
    `err="key="val" Bearer " password="${TOP}"`,
    `err="prefix("a=1") Bearer " password="${TOP}"`,
    `err="path "\\\\server\\share" missing Bearer " password="${TOP}"`,
    `err="prefix "a=1"" Bearer " password="${TOP}"`,
    `err="prefix "a=1"" password="${TOP}"`,
    `echo " hello Bearer "password="${TOP}"`,
    `err="request to "https://api.example.com" missing Bearer " password="${SEC}"`,
    `err="hdr "foo:bar" missing Bearer " password="${SEC}"`,
    `err="msg "${'x'.repeat(70)}" missing Bearer " password="${SEC}"`,
    `err="hello "password="${SEC}"`,
  ]) {
    const out = redactSensitiveText(s);
    assert.equal(out.includes(TOP) || out.includes(SEC), false, `Nested quote leaked: ${s} -> ${out}`);
  }

  // (b) I-0159: multi-token, comma-separated multi-quoted, param-tail, and leading-hyphen custom Authorization credentials
  for (const s of [
    `Authorization: CustomScheme pubid123 ${TOP}`,
    `Authorization: CustomScheme "part1" "${TOP}"`,
    `Authorization: CustomScheme "part1", "${TOP}"`,
    `Authorization: CustomScheme "part1","${TOP}"`,
    `Authorization: CustomScheme "a=1", "${TOP}"`,
    `Authorization: CustomScheme pubid123 "${TOP}"`,
    `Authorization: CustomScheme "part1" ${TOP}`,
    `Authorization: CustomScheme pubid123 sig="${TOP}"`,
    `Authorization: CustomScheme pubid123 -${TOP}`,
    `Proxy-Authorization: CustomProxy app1 sig2 ${TOP}`,
  ]) {
    const out = redactSensitiveText(s);
    assert.equal(out.includes(TOP), false, `Custom auth leaked: ${s} -> ${out}`);
  }
  assert.equal(
    redactSensitiveText(`{"err":"Authorization: CustomScheme \\"part1\\" \\"${TOP}\\"","safe":"ok"}`),
    '{"err":"[REDACTED]","safe":"ok"}'
  );
  assert.equal(
    redactSensitiveText(`{"err":"Authorization: CustomScheme \\"part1\\", \\"${TOP}\\"","safe":"ok"}`),
    '{"err":"[REDACTED]","safe":"ok"}'
  );
  assert.equal(
    redactSensitiveText(`{"err":"Authorization: CustomScheme pubid123 sig=\\"${TOP}\\"","safe":"ok"}`),
    '{"err":"[REDACTED]","safe":"ok"}'
  );
  // Preserves trailing prose, CLI options, URL, and next header line (even after Base64 padding ==)
  assert.equal(
    redactSensitiveText(`Authorization: CustomScheme pubid123 ${TOP} failed with 401`).endsWith('failed with 401'),
    true
  );
  assert.equal(
    redactSensitiveText(`Authorization: CustomScheme pubid123 c2VjcmV0== failed with 401`).endsWith('failed with 401'),
    true
  );
  assert.equal(
    redactSensitiveText(`Authorization: CustomScheme pubid123 ${TOP} -H "X-Safe: ok"`).endsWith('-H "X-Safe: ok"'),
    true
  );
  assert.equal(
    redactSensitiveText(`Authorization: CustomScheme pubid123 ${TOP} https://api.example.com`).endsWith(
      'https://api.example.com'
    ),
    true
  );
  assert.equal(
    redactSensitiveText(`Authorization: CustomScheme pubid123 ${TOP}\nX-Safe: ok`).endsWith('\nX-Safe: ok'),
    true
  );

  // (c) I-0165: hex-escaped whitespace (\x0a, \x0d, \x09, \x20)
  for (const esc of ['\\x0a', '\\x0d', '\\x09', '\\x20', '\\X0A', '\\X20']) {
    assert.equal(redactSensitiveText(`{"log":"line1${esc}password=${TOP}"}`).includes(TOP), false);
    assert.equal(redactSensitiveText(`{"log":"line1${esc}Bearer ${TOP}"}`).includes(TOP), false);
    assert.equal(redactSensitiveText(`{"log":"line1${esc}api%5Fkey=${TOP}"}`).includes(TOP), false);
  }
  assert.equal(
    redactSensitiveText(`Authorization: Digest response="${TOP}"\\x0aX-Safe: ok`).endsWith('\\x0aX-Safe: ok'),
    true
  );

  // (d) I-0166: CLI Basic auth flags (-u / --user / --proxy-user)
  for (const [input, expected] of [
    [`curl -u alice:${TOP} https://api.example.com`, 'curl -u alice:[REDACTED] https://api.example.com'],
    [`curl --user alice:${TOP} https://api.example.com`, 'curl --user alice:[REDACTED] https://api.example.com'],
    [`curl --user=alice:${TOP} https://api.example.com`, 'curl --user=alice:[REDACTED] https://api.example.com'],
    [`curl --proxy-user=alice:${TOP} https://api.example.com`, 'curl --proxy-user=alice:[REDACTED] https://api.example.com'],
    [`curl -u :${TOP} https://api.example.com`, 'curl -u :[REDACTED] https://api.example.com'],
    [`curl -u ":${TOP}" https://api.example.com`, 'curl -u ":[REDACTED]" https://api.example.com'],
    [`{"cmd":"curl -u \\":${TOP}\\""}`, '{"cmd":"curl -u \\":[REDACTED]\\""}'],
    [`curl -u "alice:${TOP}" https://api.example.com`, 'curl -u "alice:[REDACTED]" https://api.example.com'],
    [`curl --user 'alice:${TOP}' https://api.example.com`, "curl --user 'alice:[REDACTED]' https://api.example.com"],
    [`{"cmd":"curl --user \\"alice:${TOP}\\""}`, '{"cmd":"curl --user \\"alice:[REDACTED]\\""}'],
  ]) {
    assert.equal(redactSensitiveText(input), expected);
  }
  // Must NOT false-positive on colon-free usernames or empty password prompt
  for (const safe of [
    'curl --user alice https://api.example.com',
    'curl -u alice https://api.example.com',
    'curl --user=alice https://api.example.com',
    'curl --user "alice" https://api.example.com',
    'curl -u alice: https://api.example.com',
    'curl --user https://api.example.com',
  ]) {
    assert.equal(redactSensitiveText(safe), safe, `CLI -u/--user false positive: ${safe}`);
  }

  // (e) O(N) 256KB stress test for nested quotes & 100KB triple-encoded delimiters
  const t0 = Date.now();
  const bigNested = `a=" ${'"x '.repeat(85000)}" password="${TOP}"`;
  const bigNestedOut = redactSensitiveText(bigNested);
  const msNested = Date.now() - t0;
  assert.equal(bigNestedOut.includes(TOP), false);
  assert.ok(msNested < 2000, `256KB nested-quote stress exceeded linear budget: ${msNested}ms`);

  const t1 = Date.now();
  const bigPct = `https://api.example.com/v1?${'a=1%25253B'.repeat(10000)}password=${SEC}`;
  assert.equal(hasForbiddenSecretUrlParam(bigPct), true);
  assert.equal(redactSensitiveText(bigPct).includes(SEC), false);
  const msPct = Date.now() - t1;
  assert.ok(msPct < 2000, `100KB triple-encoded stress exceeded linear budget: ${msPct}ms`);

  // 256KB linear stress for CLI `-u` without colons (guards against O(N^2) indexOf(':') regression)
  const t2 = Date.now();
  const bigCliU = `${'-u a '.repeat(52000)}curl -u alice:${TOP}`;
  const bigCliOut = redactSensitiveText(bigCliU);
  const msCliU = Date.now() - t2;
  assert.equal(bigCliOut.includes(TOP), false);
  assert.ok(msCliU < 1000, `256KB CLI -u stress exceeded linear budget: ${msCliU}ms`);
});

// ============================================================================
// 5. Strict SemVer 2.0.0 Node version guard parity (I-0160)
// ============================================================================
test('v4.0.1: host/node-version-guard rejects <24.0.0 prereleases & malformed SemVer and matches addon-registry compareSemver', () => {
  // Prereleases strictly below 24.0.0 must fail closed
  for (const preVer of ['24.0.0-pre', '24.0.0-alpha.1', '24.0.0-rc.1', 'v24.0.0-rc.1']) {
    assert.equal(parseNodeMajor(preVer), 24);
    const res = checkNodeVersion(preVer);
    assert.equal(res.ok, false, `Expected prerelease ${preVer} to fail >=24.0.0`);
    assert.equal(res.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
    assert.equal(compareSemver(preVer.replace(/^v/, ''), '24.0.0') < 0, true);
    assert.throws(() => assertSupportedNodeVersion(preVer), (e) => e.code === 'ERR_UNSUPPORTED_NODE_VERSION');
  }

  // Malformed SemVer strings must fail closed with major === null
  for (const badVer of ['24.0.0-', '24.0.0+!', '24.0.0+', '024.0.0', '24.00.0', '24.0.00', '24.0.0-01', '24.0.0-a..b', '24.0.0+a..b', '24.0.0garbage', 'v']) {
    assert.equal(parseStrictSemver(badVer), null, `Malformed SemVer must parse null: ${badVer}`);
    assert.equal(parseNodeMajor(badVer), null);
    const res = checkNodeVersion(badVer);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
  }

  // Valid >=24.0.0 releases (and >24.0.0 prereleases) must pass in 1:1 parity with compareSemver
  for (const okVer of ['24.0.0', 'v24.0.0', '24.0.0+build.1', '24.0.1-nightly.1', '24.19.0', '25.0.0-alpha.1', '25.0.0']) {
    const res = checkNodeVersion(okVer);
    assert.equal(res.ok, true, `Expected ${okVer} to pass >=24.0.0`);
    assert.equal(compareSemver(okVer.replace(/^v/, ''), '24.0.0') >= 0, true);
  }

  // assertCliMainNodeVersion unit check (pass, null-options, & fail paths)
  const passRes = assertCliMainNodeVersion('[test]', { versionStr: '24.19.0' });
  assert.equal(passRes && passRes.ok, true);
  const nullOptRes = assertCliMainNodeVersion('[test]', null);
  assert.equal(nullOptRes && nullOptRes.ok, true);

  let stderrBuf = '';
  let exitCode = null;
  const failRes = assertCliMainNodeVersion('[test]', {
    versionStr: '24.0.0-rc.1',
    stderr: { write: (s) => { stderrBuf += s; } },
    exit: (code) => { exitCode = code; },
  });
  assert.equal(failRes, null);
  assert.equal(exitCode, 1);
  assert.match(stderrBuf, /\[test\] error: ERR_UNSUPPORTED_NODE_VERSION:/);
});

// ============================================================================
// 6. All 6 CLI/script entrypoints fail fast BEFORE require() or disk I/O (I-0161)
// ============================================================================
test('v4.0.1: all 6 CLI/script entrypoints fail fast with ERR_UNSUPPORTED_NODE_VERSION before third-party require() or disk I/O even without node_modules', () => {
  const tmpCopy = makeTempDir('ko-v401-nomod-');
  try {
    // Copy ONLY source files (NO node_modules!)
    for (const dirName of ['host', 'scripts', 'src']) {
      copyDirSync(path.join(REPO_ROOT, dirName), path.join(tmpCopy, dirName));
    }
    fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(tmpCopy, 'package.json'));
    fs.copyFileSync(path.join(REPO_ROOT, 'addon-manifest.v3.json'), path.join(tmpCopy, 'addon-manifest.v3.json'));
    assert.equal(fs.existsSync(path.join(tmpCopy, 'node_modules')), false);

    // Preload script spoofs Node 22.18.0 and records any disk I/O beyond CJS loading the entrypoint + node-version-guard
    const preloadPath = path.join(tmpCopy, 'spoof-node22.js');
    fs.writeFileSync(
      preloadPath,
      [
        "'use strict';",
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        "Object.defineProperty(process.versions, 'node', { value: '22.18.0', configurable: true });",
        'const allowedJs = new Set([path.resolve(process.argv[1]), path.resolve(process.cwd(), "host", "node-version-guard.js")]);',
        'const unexpectedIo = [];',
        'const origReaddir = fs.readdirSync;',
        'const origReadFile = fs.readFileSync;',
        'fs.readdirSync = function (p, ...rest) { unexpectedIo.push("readdir:" + String(p)); return origReaddir.call(this, p, ...rest); };',
        'fs.readFileSync = function (p, ...rest) {',
        '  const resolved = typeof p === "string" ? path.resolve(p) : String(p);',
        '  if (!allowedJs.has(resolved)) unexpectedIo.push("readFile:" + resolved);',
        '  return origReadFile.call(this, p, ...rest);',
        '};',
        "process.on('exit', () => { process.stderr.write('\\nUNEXPECTED_FS_IO=' + JSON.stringify(unexpectedIo) + '\\n'); });",
      ].join('\n'),
      'utf8'
    );

    const entrypoints = [
      'scripts/ensure_ko_thought_patch.js',
      'host/cli.js',
      'scripts/build.js',
      'scripts/build-userscript.js',
      'scripts/pack-release.js',
      'scripts/check-public-text-hygiene.js',
    ];

    for (const relEntry of entrypoints) {
      const proc = spawnSync(process.execPath, ['--require', preloadPath, path.join(tmpCopy, relEntry)], {
        cwd: tmpCopy,
        encoding: 'utf8',
      });
      assert.notEqual(proc.status, 0, `${relEntry} must exit non-zero on spoofed Node 22.18.0`);
      assert.equal(proc.status, 1, `${relEntry} expected exit 1, got ${proc.status}; stderr=${proc.stderr}`);
      assert.match(proc.stderr, /ERR_UNSUPPORTED_NODE_VERSION/, `${relEntry} must emit ERR_UNSUPPORTED_NODE_VERSION: ${proc.stderr}`);
      assert.equal(proc.stderr.includes('MODULE_NOT_FOUND'), false, `${relEntry} crashed on MODULE_NOT_FOUND before guard: ${proc.stderr}`);
      assert.match(proc.stderr, /UNEXPECTED_FS_IO=\[\]/, `${relEntry} performed disk I/O before Node version guard: ${proc.stderr}`);
    }

    // Also verify direct `node host/cli.js --status` and `--help` work cleanly on Node 24
    const fakeHome = path.join(tmpCopy, 'fake-home');
    fs.mkdirSync(fakeHome, { recursive: true });
    const statusJson = execFileSync(process.execPath, [path.join(REPO_ROOT, 'host', 'cli.js'), '--status'], {
      cwd: REPO_ROOT,
      env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
      encoding: 'utf8',
    });
    const parsedStatus = JSON.parse(statusJson);
    assert.equal(parsedStatus.version, '4.0.1');
    const helpOut = execFileSync(process.execPath, [path.join(REPO_ROOT, 'host', 'cli.js'), '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.match(helpOut, /Usage:/);
  } finally {
    fs.rmSync(tmpCopy, { recursive: true, force: true });
  }
});

// ============================================================================
// 7. ES2020 fallback when Array.prototype.toSorted is absent (I-0163)
// ============================================================================
test('v4.0.1: translation-service hydrateCache restores durable cache on ES2020 runtimes lacking Array.prototype.toSorted (source + dist/renderer.js VM)', async () => {
  // (a) Source unit verification with temporary removal of Array.prototype.toSorted
  const origToSorted = Array.prototype.toSorted;
  const cachedPayload = JSON.stringify({
    'google-translate\u0000Inspecting file layout': '파일 구조 점검 중',
    'google-translate\u0000Inspecting file layout carefully': '파일 구조를 면밀히 점검 중',
    'google-translate\u0000Running test suite': '테스트 스위트 실행 중',
  });
  let flushedPayload = null;
  const storage = {
    getItem: () => cachedPayload,
    setItem: (_k, v) => {
      flushedPayload = v;
    },
    removeItem: () => {},
  };
  let networkCalls = 0;
  try {
    // eslint-free safe deletion & restore in finally
    Object.defineProperty(Array.prototype, 'toSorted', { value: undefined, configurable: true, writable: true });
    const registry = createProviderRegistry({ defaultProviderId: 'google-translate' });
    registry.registerProvider({
      id: 'google-translate',
      translate: async (txt) => {
        networkCalls += 1;
        return `NET:${txt}`;
      },
    });
    const svc = createTranslationService({
      registry,
      storage,
      defaultProviderId: 'google-translate',
      maxCacheEntries: 100,
    });
    assert.equal(svc.getCacheSize(), 2);
    assert.equal(await svc.translateText('Running test suite'), '테스트 스위트 실행 중');
    assert.equal(await svc.translateText('Inspecting file layout carefully'), '파일 구조를 면밀히 점검 중');
    assert.equal(networkCalls, 0);
    assert.ok(flushedPayload && !flushedPayload.includes('Inspecting file layout":'));
  } finally {
    Object.defineProperty(Array.prototype, 'toSorted', {
      value: origToSorted,
      configurable: true,
      writable: true,
      enumerable: false,
    });
  }

  // (b) Built dist/renderer.js VM verification with Array.prototype.toSorted deleted in realm
  const bundleSrc = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'renderer.js'), 'utf8');
  const vmWin = new Window({ url: 'https://antigravity.local/' });
  try {
    vmWin.localStorage.setItem(
      'agy-ko-thought-cache-v15',
      JSON.stringify({
        'google-translate\u0000Alpha task done': '알파 작업 완료',
        'google-translate\u0000Beta task done': '베타 작업 완료',
      })
    );
    const ctx = vm.createContext({
      console,
      setTimeout,
      clearTimeout,
      URL,
      AbortController,
      AbortSignal,
      __testWin: vmWin,
      __testDoc: vmWin.document,
    });
    vm.runInContext('delete Array.prototype.toSorted;', ctx);
    assert.equal(vm.runInContext('typeof [].toSorted', ctx), 'undefined');
    vm.runInContext(bundleSrc, ctx);
    const vmResult = vm.runInContext(
      `
      (() => {
        const api = __agyKoTranslatorBundleExports;
        const rt = api.createKoTranslator({
          win: __testWin,
          doc: __testDoc,
          settings: { schemaVersion: 1, enabled: true, provider: 'google-translate' },
          fetchFn: async () => { throw new Error('UNEXPECTED_NET'); },
        });
        const status = rt.getStatus();
        rt.dispose();
        return { cacheSize: status.cacheSize };
      })()
      `,
      ctx
    );
    assert.equal(vmResult.cacheSize, 2);
  } finally {
    vmWin.close();
  }
});

// ============================================================================
// 8. Standalone & bridge bootstrap saveSettings allowRemoteHttps boolean guard (I-0167)
// ============================================================================
test('v4.0.1: bootstrap saveSettings rejects non-boolean allowRemoteHttps with INVALID_ALLOW_REMOTE_HTTPS in both standalone and bridge modes (0-write)', async () => {
  const win = new Window({ url: 'https://antigravity.local/' });
  try {
    // (a) Standalone mode (!hasHostSettingsBridge)
    const standaloneRt = createKoTranslator({
      win,
      doc: win.document,
      settings: { schemaVersion: 1, provider: 'google-translate' },
    });

    for (const badVal of ['yes', 'false', 1, 0, null, {}, []]) {
      const r1 = await standaloneRt.saveSettings({
        llmConfig: { baseUrl: 'http://127.0.0.1:11434', allowRemoteHttps: badVal },
      });
      assert.equal(r1.ok, false, `standalone llmConfig.allowRemoteHttps=${JSON.stringify(badVal)} must fail`);
      assert.equal(r1.persisted, false);
      assert.equal(r1.reason, 'INVALID_ALLOW_REMOTE_HTTPS');

      const r2 = await standaloneRt.saveSettings({
        customProviders: [
          { id: 'cp1', name: 'CP1', endpointUrl: 'http://127.0.0.1:8080/v1', allowRemoteHttps: badVal },
        ],
      });
      assert.equal(r2.ok, false, `standalone customProviders[].allowRemoteHttps=${JSON.stringify(badVal)} must fail`);
      assert.equal(r2.persisted, false);
      assert.equal(r2.reason, 'INVALID_ALLOW_REMOTE_HTTPS');
    }

    // Valid boolean values must still pass in standalone mode
    const rOk = await standaloneRt.saveSettings({
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', allowRemoteHttps: false },
      customProviders: [
        { id: 'cp1', name: 'CP1', endpointUrl: 'http://127.0.0.1:8080/v1', allowRemoteHttps: false },
      ],
    });
    assert.equal(rOk.ok, true);

    // (b) Bridge mode parity (0 host writes)
    let writes = 0;
    const bridgeRawCtx = {
      apiVersion: 3,
      meta: { pluginId: 'ko-thought-translator', version: '4.0.1', trustLevel: 'trusted' },
      env: { surface: 'desktop', hostVersion: '4.0.0', capabilities: { hasSettingsBridge: true } },
      ui: {
        injectStyle() {},
        removeStyle() {},
        registerStatusItem: () => ({ update() {}, dispose() {} }),
        registerCommand: () => () => {},
        openModal: () => ({ contentRoot: null, close() {} }),
        registerSettingsPage: () => () => {},
      },
      lifecycle: { signal: null, onDispose() {} },
      dom: { getNoTranslateSelector: () => '', isElementInsideIgnored: () => false },
      storage: { get: () => null, set: async () => true, delete: async () => true, keys: () => [] },
      settingsBridge: {
        get: () => ({ status: 'ok', revision: 1, data: { schemaVersion: 1, provider: 'google-translate' }, reason: null }),
        save: async () => {
          writes += 1;
          return { ok: true };
        },
        onChange: () => () => {},
      },
    };
    const bridgeRt = createKoTranslator({
      win,
      doc: win.document,
      hostCapability: bridgeRawCtx,
      settings: { schemaVersion: 1, provider: 'google-translate' },
    });
    const b1 = await bridgeRt.saveSettings({ llmConfig: { allowRemoteHttps: 'yes' } });
    const b2 = await bridgeRt.saveSettings({
      customProviders: [{ id: 'cp1', name: 'CP1', endpointUrl: 'http://127.0.0.1:8080/v1', allowRemoteHttps: 'yes' }],
    });
    assert.equal(b1.ok, false);
    assert.equal(b1.reason, 'INVALID_ALLOW_REMOTE_HTTPS');
    assert.equal(b2.ok, false);
    assert.equal(b2.reason, 'INVALID_ALLOW_REMOTE_HTTPS');
    assert.equal(writes, 0);
  } finally {
    win.close();
  }
});

// ============================================================================
// 9. Endpoint SSRF validator hardening (Zero-Raw-Echo, internal DNS TLDs, 6to4 2002::/16)
// ============================================================================
test('v4.0.1: endpoint-validator suppresses raw URL echo on malformed URLs and blocks internal TLDs and deprecated 6to4 2002::/16', () => {
  const SEC = 'MALFORMED_URL_SECRET_77777';
  assert.throws(
    () => validateTranslationEndpointUrl(`https://user:${SEC}@bad host/v1?api_key=${SEC}`, { allowRemoteHttps: true }),
    (err) => {
      assert.equal(err instanceof RangeError, true);
      assert.equal(err.message, 'Malformed endpoint URL');
      assert.equal(err.message.includes(SEC), false);
      return true;
    }
  );

  for (const host of [
    'router.lan',
    'nas.home',
    'api.corp',
    'wiki.intranet',
    '1.0.0.127.in-addr.arpa',
    'printer.home.arpa',
    'home.arpa',
  ]) {
    assert.throws(
      () => validateTranslationEndpointUrl(`https://${host}/v1`, { allowRemoteHttps: true }),
      /Forbidden local\/internal hostname/,
      `Expected internal hostname to be rejected: ${host}`
    );
  }

  for (const ip6to4 of ['2002:0a00:0001::1', '2002:0808:0808::1', '2002:c000:0201::1']) {
    assert.equal(isForbiddenIp(`[${ip6to4}]`), true, `Expected 6to4 ${ip6to4} to be unconditionally blocked`);
    assert.throws(
      () => validateTranslationEndpointUrl(`https://[${ip6to4}]/v1`, { allowRemoteHttps: true }),
      /Forbidden private, loopback, or reserved IP address/
    );
  }
});
