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
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { Window } = require('happy-dom');
const { runModularBundleInSubprocess } = require('../helpers/run-modular-bundle');
const { findNodeById } = require('./_declarative-ui-helper');

const {
  hasForbiddenSecretUrlParam,
  redactSensitiveText,
  sanitizeErrorLocal,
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
test('v4.0.1: quoted bracket and triple percent-encoded secret URL params are rejected across all 7 settings validators (0-write) and redacted', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0071', async () => {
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

  // (a) Direct policy detector (100% preserved) + Fail-Closed error sanitizer (Zero-Raw-Echo)
  for (const u of bypassUrls) {
    assert.equal(hasForbiddenSecretUrlParam(u), true, `hasForbiddenSecretUrlParam missed: ${u}`);
    const sanitized = sanitizeErrorLocal(new Error(u));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes(SEC), false, `sanitizeErrorLocal leaked URL: ${u}`);
  }

  // Non-secret quoted bracket keys must remain preserved (0 false positives)
  assert.equal(hasForbiddenSecretUrlParam("https://api.example.com/v1?cfg['lang']=ko"), false);
  assert.equal(hasForbiddenSecretUrlParam("https://api.example.com/v1?cfg['a.lang']=ko"), false);
  assert.equal(redactSensitiveText("https://api.example.com/v1?cfg['lang']=ko"), "https://api.example.com/v1?cfg['lang']=ko");
  assert.equal(redactSensitiveText(`{"cfg['lang']":"ko"}`), `{"cfg['lang']":"ko"}`);

  // Quoted bracket form/JSON payloads on error paths are closed with Zero-Raw-Echo via sanitizeErrorLocal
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
    const sanitized = sanitizeErrorLocal(new Error(s));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes(SEC), false);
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
        const handle = qs.getActiveOverlayHandle();
        handle.triggerChange('llmBaseUrl', badUrl);
        handle.triggerAction('save-settings');
        await new Promise((r) => setTimeout(r, 20));
        const feedback = findNodeById(handle.getTree(), 'qs-feedback-alert');
        assert.equal(feedback && feedback.variant, 'danger');
        assert.match(String(feedback && feedback.text || ''), /비밀 쿼리/);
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
}));

// ============================================================================
// 2–4. v4.1.0 Fail-Closed Zero-Raw-Echo + lightweight O(N) redactor invariants
// ============================================================================
test('v4.1.0: lightweight redactor masks standard JSON/URL/header secrets in O(N) and sanitizeErrorLocal blocks all adversarial free-text payloads with Zero-Raw-Echo', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0072', () => {
  const SEC = 'PLAIN_SEC_99999';
  const TOP = 'TOP_SECRET_VAL_98765';

  // Standard JSON secrets (including structural-leading characters) redacted cleanly
  for (const [input, expected] of [
    [`{"password":":${SEC}"}`, '{"password":"[REDACTED]"}'],
    [`{"token":",${SEC}"}`, '{"token":"[REDACTED]"}'],
    [`{"api_key":";${SEC}"}`, '{"api_key":"[REDACTED]"}'],
    [`{"secret":"}${SEC}"}`, '{"secret":"[REDACTED]"}'],
    [`{"token":"]${SEC}"}`, '{"token":"[REDACTED]"}'],
    [`{"password":")${SEC}"}`, '{"password":"[REDACTED]"}'],
    [`{"log":"{\\"password\\":\\":${SEC}\\"}"}`, '{"log":"{\\"password\\":\\"[REDACTED]\\"}"}'],
  ]) {
    assert.equal(redactSensitiveText(input), expected, `Structural-leading quoted secret failed: ${input}`);
  }
  assert.equal(
    redactSensitiveText('{"err":"expected Bearer ","other":"ok"}'),
    '{"err":"expected Bearer ","other":"ok"}'
  );
  assert.equal(
    redactSensitiveText(`{"url":"https://api.example.com/v1?token=","password":"${SEC}"}`),
    '{"url":"https://api.example.com/v1?token=","password":"[REDACTED]"}'
  );

  // Compound scheme URL userinfo & zero false positives on emails
  for (const scheme of ['postgresql+psycopg2', 'postgresql+asyncpg', 'mssql+pyodbc', 'oracle+cx_oracle', 'mongodb+srv']) {
    const u = `${scheme}://dbuser:${SEC}@db.internal:5432/app`;
    assert.equal(redactSensitiveText(u), `${scheme}://[REDACTED]@db.internal:5432/app`);
  }
  for (const safe of [
    'https://a.com/x, user@example.com',
    'https://a.com, user@example.com',
    '(https://a.com)user@example.com',
    '{"url":"https://a.com","email":"user@example.com"}',
  ]) {
    assert.equal(redactSensitiveText(safe), safe, `False positive on: ${safe}`);
  }

  // All complex/exotic free-text payloads (multi-encoded URLs, nested same-quotes, custom auth, hex escapes, CLI -u)
  // are rejected with 0% raw echo by Fail-Closed Allowlist sanitizeErrorLocal
  const exoticPayloads = [
    encodeURIComponent(`https://user:p%2F${SEC}@api.example.com/v1`),
    `log="prefix "a=1" Bearer " password="${TOP}"`,
    `Authorization: CustomScheme "part1", "${TOP}"`,
    `{"log":"line1\\x0apassword=${TOP}"}`,
    `curl -u alice:${TOP} https://api.example.com`,
    `curl --user=alice:${TOP} https://api.example.com`,
  ];
  for (const raw of exoticPayloads) {
    const sanitized = sanitizeErrorLocal(new Error(raw));
    assert.equal(sanitized.code, 'ERR_UNKNOWN');
    assert.equal(sanitized.reason, 'ERR_UNKNOWN');
    assert.equal(sanitized.safeSummary.includes(SEC), false);
    assert.equal(sanitized.safeSummary.includes(TOP), false);
  }

  // O(N) 256KB stress tests (zero ReDoS)
  const t0 = Date.now();
  const bigNested = `a=" ${'"x '.repeat(85000)}" password="${TOP}"`;
  const bigNestedOut = redactSensitiveText(bigNested);
  const msNested = Date.now() - t0;
  assert.equal(bigNestedOut.includes(TOP), false);
  assert.ok(msNested < 2000, `256KB nested-quote stress exceeded linear budget: ${msNested}ms`);

  const t1 = Date.now();
  const bigPct = `https://api.example.com/v1?${'a=1%25253B'.repeat(10000)}password=${SEC}`;
  assert.equal(hasForbiddenSecretUrlParam(bigPct), true);
  const bigPctOut = redactSensitiveText(bigPct);
  const msPct = Date.now() - t1;
  assert.equal(bigPctOut.includes(SEC), false, 'redactSensitiveText must mask triple-encoded URL secret parameter');
  assert.equal(bigPctOut.includes('[REDACTED]'), true);
  assert.ok(msPct < 2000, `100KB triple-encoded stress exceeded linear budget: ${msPct}ms`);
}));

// ============================================================================
// 5. Strict SemVer 2.0.0 Node version guard parity (I-0160)
// ============================================================================
test('v4.0.1: host/node-version-guard rejects <24.0.0 prereleases & malformed SemVer and matches addon-registry compareSemver', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0073', () => {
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
}));

// ============================================================================
// 6. All 6 CLI/script entrypoints fail fast BEFORE require() or disk I/O (I-0161)
// ============================================================================
test('v4.0.1: all 6 CLI/script entrypoints fail fast with ERR_UNSUPPORTED_NODE_VERSION before third-party require() or disk I/O even without node_modules', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0074', () => {
  const tmpCopy = makeTempDir('ko-v401-nomod-');
  try {
    // Copy ONLY source files (NO node_modules!)
    for (const dirName of ['host', 'scripts', 'src']) {
      copyDirSync(path.join(REPO_ROOT, dirName), path.join(tmpCopy, dirName));
    }
    fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(tmpCopy, 'package.json'));
    fs.copyFileSync(path.join(REPO_ROOT, 'addon-manifest.v4.json'), path.join(tmpCopy, 'addon-manifest.v4.json'));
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
        'const entryResolved = path.resolve(process.argv[1]);',
        'const guardResolved = path.resolve(process.cwd(), "host", "node-version-guard.js");',
        'const allowedJs = new Set([entryResolved, guardResolved, fs.realpathSync(entryResolved), fs.realpathSync(guardResolved)]);',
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
    assert.equal(parsedStatus.version, '6.1.0');
    const helpOut = execFileSync(process.execPath, [path.join(REPO_ROOT, 'host', 'cli.js'), '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.match(helpOut, /Usage:/);
  } finally {
    fs.rmSync(tmpCopy, { recursive: true, force: true });
  }
}));

// ============================================================================
// 7. ES2020 fallback when Array.prototype.toSorted is absent (I-0163)
// ============================================================================
test('v4.0.1: translation-service hydrateCache restores durable cache on ES2020 runtimes lacking Array.prototype.toSorted (source + dist/renderer.js VM)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0075', async () => {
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

  // (b) Modular CJS bundle isolated subprocess verification with Array.prototype.toSorted deleted in realm
  const vmResult = JSON.parse(
    runModularBundleInSubprocess(`
      const { Window } = require('happy-dom');
      delete Array.prototype.toSorted;
      if (typeof [].toSorted !== 'undefined') throw new Error('toSorted must be deleted');
      const api = require(process.argv[2]);
      const vmWin = new Window({ url: 'https://antigravity.local/' });
      try {
        vmWin.localStorage.setItem(
          'agy-ko-thought-cache-v15',
          JSON.stringify({
            'google-translate\\u0000Alpha task done': '알파 작업 완료',
            'google-translate\\u0000Beta task done': '베타 작업 완료',
          })
        );
        const rt = api.createKoTranslator({
          win: vmWin,
          doc: vmWin.document,
          settings: { schemaVersion: 1, enabled: true, provider: 'google-translate' },
          fetchFn: async () => { throw new Error('UNEXPECTED_NET'); },
        });
        const status = rt.getStatus();
        rt.dispose();
        process.stdout.write(JSON.stringify({ cacheSize: status.cacheSize }));
      } finally {
        vmWin.happyDOM.close();
      }
    `)
  );
  assert.equal(vmResult.cacheSize, 2);
}));

// ============================================================================
// 8. Standalone & bridge bootstrap saveSettings allowRemoteHttps boolean guard (I-0167)
// ============================================================================
test('v4.0.1: bootstrap saveSettings rejects non-boolean allowRemoteHttps with INVALID_ALLOW_REMOTE_HTTPS in both standalone and bridge modes (0-write)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0076', async () => {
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
}));

// ============================================================================
// 9. Endpoint SSRF validator hardening (Zero-Raw-Echo, internal DNS TLDs, 6to4 2002::/16)
// ============================================================================
test('v4.0.1: endpoint-validator suppresses raw URL echo on malformed URLs and blocks internal TLDs and deprecated 6to4 2002::/16', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0077', () => {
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
      /ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN/,
      `Expected internal hostname to be rejected: ${host}`
    );
  }

  for (const ip6to4 of ['2002:0a00:0001::1', '2002:0808:0808::1', '2002:c000:0201::1']) {
    assert.equal(isForbiddenIp(`[${ip6to4}]`), true, `Expected 6to4 ${ip6to4} to be unconditionally blocked`);
    assert.throws(
      () => validateTranslationEndpointUrl(`https://[${ip6to4}]/v1`, { allowRemoteHttps: true }),
      /ERR_ENDPOINT_PRIVATE_IP_FORBIDDEN/
    );
  }
}));
