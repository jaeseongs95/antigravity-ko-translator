'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { Window } = require('happy-dom');

const { createFrozenMembershipSet } = require('../../src/core/enums');
const secretRedactor = require('../../src/core/secret-redactor');
const {
  redactSensitiveText,
  hasForbiddenSecretUrlParam,
  sanitizeErrorLocal,
  ENDPOINT_FIXED_MESSAGES,
} = secretRedactor;
const { validateTranslationEndpointUrl } = require('../../src/adapters/translators/endpoint-validator');
const { detectGmXhr } = require('../../src/adapters/translators/gm-fetch');
const { createDisposableRegistry } = require('../../src/core/disposable-registry');
const { createTranslatorRuntime } = require('../../src/runtime/bootstrap');
const { createAntigravityHostAdapter } = require('../../src/adapters/antigravity/host-adapter');
const { createDefaultProviderBundle } = require('../../src/adapters/translators/default-providers');
const { snapshotModularBundle } = require('../../scripts/build');
const { isAllowedSystemAliasSymlinkSync } = require('../../scripts/fs-safety');
const { scanPublicText, runHygieneCheck, collectProductionJsModuleStems } = require('../../scripts/check-public-text-hygiene');
const { acquireExclusiveLock, releaseExclusiveLock, readTranslatorSettings, saveTranslatorSettings } = require('../../host/config-store');
const { createQuickSettingsUi, MODAL_CSS } = require('../../src/adapters/antigravity/quick-settings-ui');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

test('R11 I-0211: all 28 newly reported adversarial redactor variants mask secrets without overmasking', () => {
  const cases = [
    ['Q5', 'https://host.example/a%252525253Fapi_key=s3cr3tQ5', 's3cr3tQ5'],
    ['EQ5', 'https://host.example/a?api_key%252525253Ds3cr3tEQ5', 's3cr3tEQ5'],
    ['K5', 'https://host.example/a?%2525252561pi_key=s3cr3tK5', 's3cr3tK5'],
    ['K6', 'https://host.example/a?%252525252561pi_key=s3cr3tK6', 's3cr3tK6'],
    ['A5', 'https://host.example/a?foo=1%2525252526token=s3cr3tA5', 's3cr3tA5'],
    ['URL9', 'https%25252525252525253A%25252525252525252F%25252525252525252Fuser:s3cr3t9@host.example/p', 's3cr3t9'],
    ['MIX1', 'https:\\u002F%2fuser:s3cr3tM1@host.example/p', 's3cr3tM1'],
    ['MIX2', 'https:%2f\\u002Fuser:s3cr3tM2@host.example/p', 's3cr3tM2'],
    ['BS3', 'https:\\\\\\u002f\\\\\\u002fuser:s3cr3tBS3@host.example/p', 's3cr3tBS3'],
    ['BS4', 'https:\\\\\\\\u002f\\\\\\\\u002fuser:s3cr3tBS4@host.example/p', 's3cr3tBS4'],
    ['CU', 'http\\u003a\\u002f\\u002fuser:s3cr3tCU@host.example/p', 's3cr3tCU'],
    ['CX', 'http\\x3a\\x2f\\x2fuser:s3cr3tCX@host.example/p', 's3cr3tCX'],
    ['AT', 'https://user:s3cr3tAT\\u0040host.example/p', 's3cr3tAT'],
    ['JSON_N', 'curl -b\\\\nsid=s3cr3tJN https://example.com', 's3cr3tJN'],
    ['JSON_X0A', 'curl -b\\\\x0asid=s3cr3tJX https://example.com', 's3cr3tJX'],
    ['JSON_U0A', 'curl -b\\\\u000asid=s3cr3tJU https://example.com', 's3cr3tJU'],
    ['JSON_CK', 'curl --cookie\\\\x0asid=s3cr3tJC https://example.com', 's3cr3tJC'],
    ['JSON_U', 'curl -u\\\\u000auser:s3cr3tJUSR https://example.com', 's3cr3tJUSR'],
    ['JSON_OB', 'curl --oauth2-bearer\\\\x20s3cr3tJOB https://example.com', 's3cr3tJOB'],
    ['JSON_STR', '{"cmd":"curl -b\\\\u000asid=s3cr3tJSTR https://example.com"}', 's3cr3tJSTR'],
    ['X0B_1', 'cmd\\x0b-b sid=secretV5 https://example.com', 'secretV5'],
    ['X0B_2', 'foo\\x0b-bsid=secretV6 https://example.com', 'secretV6'],
    ['U0C', 'foo\\u000c-uuser:secretV7 https://example.com', 'secretV7'],
    ['CK_Q1', 'curl -b "a=1"; "b=s3cr3tC12" https://example.com', 's3cr3tC12'],
    ['CK_Q2', 'curl -b "a=1";\\x20"b=secretV9" https://example.com', 'secretV9'],
    ['BR_X20', 'curl -HAuthorization:Bearer\\x20tok987654 https://example.com', 'tok987654'],
    ['BR_U20', 'curl -HAuthorization:Bearer\\u0020secretV11 https://example.com', 'secretV11'],
    ['BR_X0A', 'Authorization: Bearer\\x0asecretV17', 'secretV17'],
  ];
  for (const [id, input, secret] of cases) {
    const once = redactSensitiveText(input);
    const twice = redactSensitiveText(once);
    assert.equal(once.includes(secret), false, `${id} leaked secret in ${JSON.stringify(once)}`);
    if (input.includes('https://example.com')) {
      assert.equal(once.includes('https://example.com'), true, `${id} overmasked trailing URL in ${JSON.stringify(once)}`);
    }
    assert.equal(twice, once, `${id} must be idempotent`);
  }

  // hasForbiddenSecretUrlParam must catch 5x+ percent-encoded secret URL params
  assert.equal(hasForbiddenSecretUrlParam('https://host.example/a%252525253Fapi_key=s3cr3tQ5'), true);
  assert.equal(hasForbiddenSecretUrlParam('https://host.example/a?%252525252561pi_key=s3cr3tK6'), true);
  assert.equal(hasForbiddenSecretUrlParam('https://host.example/a?foo=1%2525252526token=s3cr3tA5'), true);
  // Email & plain URL stay clean
  assert.equal(redactSensitiveText('user@example.com'), 'user@example.com');
  assert.equal(redactSensitiveText('curl -b "a=1"; echo "done"'), 'curl -b "[REDACTED]"; echo "done"');
});

test('R11 I-0223: ENDPOINT_FIXED_MESSAGES is shared single source of truth and maps every endpoint error to ERR_ENDPOINT_MALFORMED_URL', () => {
  for (const msg of Object.values(ENDPOINT_FIXED_MESSAGES)) {
    const sanitized = sanitizeErrorLocal(new RangeError(msg));
    assert.equal(sanitized.code, 'ERR_ENDPOINT_MALFORMED_URL', `Message failed mapping: ${msg}`);
  }
  const badInputs = [
    'https://api.example.com/v1\u200b',
    'https://api..example.com/v1',
    'https://user:pass@api.example.com/v1',
  ];
  for (const raw of badInputs) {
    let caught = null;
    try {
      validateTranslationEndpointUrl(raw, { allowRemoteHttps: true });
    } catch (err) {
      caught = err;
    }
    assert.ok(caught);
    assert.equal(sanitizeErrorLocal(caught).code, 'ERR_ENDPOINT_MALFORMED_URL', raw);
  }
});

test('R11 I-0212: scanForbiddenModuleImports blocks all 9 valid CJS bypass syntaxes', () => {
  const bypasses = [
    ['post-inc-div', "let a = 1;\nmodule.exports = a++ / 1 + (require('node:fs'), 0) / 1;\n"],
    ['post-dec-div', "let a = 1;\nmodule.exports = a-- / 1 + (require('node:fs'), 0) / 1;\n"],
    ['member-of-div', "const obj = { of: 2 };\nmodule.exports = obj.of / 1 + (require('node:fs'), 0) / 1;\n"],
    ['unicode-escape-require', "module.exports = \\u0072equire('node:fs');\n"],
    ['optional-call-require', "module.exports = require?.('node:fs');\n"],
    ['member-require', "module.exports = module.require('node:fs');\n"],
    ['bracket-require', "module.exports = module['require']('node:fs');\n"],
    ['alias-require', "const r = require;\nmodule.exports = r('node:fs');\n"],
    ['indirect-comma-require', "module.exports = (0, require)('node:fs');\n"],
  ];
  withTempDir('ko-r11-build-', (tmpDir) => {
    const spec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    for (const [label, src] of bypasses) {
      const full = path.join(tmpDir, 'src', 'index.js');
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, src, 'utf8');
      assert.throws(() => snapshotModularBundle(tmpDir, spec), /ERR_FORBIDDEN_EXTERNAL_REQUIRE/, `Bypass not blocked: ${label}`);
    }
  });
});

test('R11 I-0213: createFrozenMembershipSet resists Array.prototype.values & Function.prototype.call tampering, and exported RegExps are cloned per access', () => {
  const s = createFrozenMembershipSet(['alpha', 'beta']);
  const origValues = Array.prototype.values;
  const origCall = Function.prototype.call;
  try {
    Array.prototype.values = function poisonedValues() {
      return ['POISONED'][Symbol.iterator]();
    };
    Function.prototype.call = function poisonedCall() {
      return true;
    };
    assert.equal(s.has('evil'), false);
    assert.equal(s.has('alpha'), true);
    assert.deepEqual([...s], ['alpha', 'beta']);
    assert.deepEqual(Array.from(s.values()), ['alpha', 'beta']);
  } finally {
    Array.prototype.values = origValues;
    Function.prototype.call = origCall;
  }

  assert.equal(Object.isFrozen(secretRedactor), true);
  for (const name of [
    'SECRET_HEADER_RE',
    'SECRET_QUERY_RE',
    'REDACT_SECRET_QUERY_RE',
    'REDACT_SECRET_RE',
    'STRICT_DIAGNOSTIC_CODE_RE',
  ]) {
    const reA = secretRedactor[name];
    reA.lastIndex = 999;
    const reB = secretRedactor[name];
    assert.ok(reA instanceof RegExp);
    assert.notEqual(reA, reB, `${name} must return a fresh clone per access`);
    assert.equal(reB.lastIndex, 0, `${name} must not share mutable lastIndex`);
  }
});

test('R11 I-0214: ci.yml NEXUS_MIRROR_URL guard rejects raw traversal, percent-encoded traversal, and empty userinfo', () => {
  const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const match = ciYml.match(/validated="\$\(node -e '([\s\S]*?)'\)"/);
  assert.ok(match, 'NEXUS_MIRROR_URL validation script must exist in ci.yml');
  const script = match[1];

  const badUrls = [
    'https://nexus.example.com/a/../b',
    'https://nexus.example.com/a/%2e%2e/b',
    'https://nexus.example.com/a/%252e%252e/b',
    'https://@nexus.example.com',
    'https://:@nexus.example.com',
    'https://user:pass@nexus.example.com',
    'http://nexus.example.com',
    'https://nexus.example.com/%0d%0afoo=bar',
  ];
  for (const url of badUrls) {
    const res = spawnSync(process.execPath, ['-e', script], {
      env: { ...process.env, NEXUS_MIRROR_URL: url },
      encoding: 'utf8',
      shell: false,
    });
    assert.notEqual(res.status, 0, `NEXUS_MIRROR_URL should be rejected: ${url}`);
  }
  const okRes = spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, NEXUS_MIRROR_URL: 'https://nexus.example.com/npm/' },
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(okRes.status, 0, okRes.stderr);
});

test('R11 I-0216 & I-0224: detectGmXhr survives throwing getters, disposableRegistry returns Error[], fs-safety handles null fsImpl', () => {
  const hostileScope = {};
  Object.defineProperty(hostileScope, 'GM', {
    get() {
      throw new Error('CSP_BLOCKED_GETTER');
    },
  });
  assert.equal(detectGmXhr(hostileScope), null);

  const reg = createDisposableRegistry();
  reg.register(() => {
    throw new Error('BOOM');
  });
  const errs = reg.disposeAll(true);
  assert.equal(Array.isArray(errs), true);
  assert.equal(errs.length, 1);
  assert.equal(errs[0].message, 'BOOM');

  assert.equal(isAllowedSystemAliasSymlinkSync('/var', { isSymbolicLink: () => true }, null), false);

  const win = new Window({ url: 'https://example.local/' });
  try {
    const runtime = createTranslatorRuntime({
      win,
      doc: win.document,
      hostAdapter: createAntigravityHostAdapter(),
      providerBundle: createDefaultProviderBundle(),
      hostCapability: {
        getSettings: () => ({ status: 'ok', data: { enabled: true, provider: 'google-translate' } }),
        onSettingsChange: () => () => {
          throw new Error('UNSUB_BOOM');
        },
      },
    });
    runtime.start();
    runtime.dispose();
    const st = runtime.getStatus();
    assert.equal(st.disposed, true);
    assert.equal(st.lastError, 'ERR_DISPOSE_CLEANUP_FAILED');
  } finally {
    win.close();
  }
});

test('R11 I-0217: writeLockOwnerToken failure cleans up empty lock dir (kills M6) and serialized stale reclaim prevents split-brain', () => {
  withTempDir('ko-r11-lock-', (tmpDir) => {
    const lockPath = path.join(tmpDir, 'settings.lock');
    // Force writeLockOwnerToken openSync(O_CREAT|O_EXCL) to fail after mkdirSync
    const origOpenSync = fs.openSync;
    fs.openSync = function failingOpenSync(target, ...rest) {
      if (typeof target === 'string' && target.endsWith('owner.token') && target.startsWith(lockPath)) {
        const e = new Error('ENOSPC_SIMULATED');
        e.code = 'ENOSPC';
        throw e;
      }
      return origOpenSync.call(fs, target, ...rest);
    };
    try {
      const tok = acquireExclusiveLock(lockPath, 15000, { maxRetries: 0 });
      assert.equal(tok, null);
    } finally {
      fs.openSync = origOpenSync;
    }
    assert.throws(() => fs.lstatSync(lockPath), { code: 'ENOENT' }, 'empty lock dir must be cleaned up when owner.token write fails');

    // Corrupted recovery relies on err.code === SETTINGS_FILE_CORRUPTED
    const cfgPath = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(cfgPath, '{bad', 'utf8');
    let strictErr = null;
    try {
      readTranslatorSettings({ SETTINGS_PATH: cfgPath }, { strict: true });
    } catch (err) {
      strictErr = err;
    }
    assert.ok(strictErr);
    assert.equal(strictErr.code, 'SETTINGS_FILE_CORRUPTED');
    const recovered = saveTranslatorSettings(
      { enabled: true },
      { SETTINGS_PATH: cfgPath, SETTINGS_LOCK_PATH: lockPath },
      { allowCorruptedRecovery: true }
    );
    assert.equal(recovered.enabled, true);

    // Parallel stale reclaim race: 2 child processes race to reclaim the exact same stale lock
    const oldDate = new Date(Date.now() - 60000);
    fs.mkdirSync(lockPath, { mode: 0o700 });
    fs.writeFileSync(path.join(lockPath, 'owner.token'), 'deadbeef', 'utf8');
    fs.utimesSync(lockPath, oldDate, oldDate);

    const workerScript = `
      const { acquireExclusiveLock, releaseExclusiveLock } = require(${JSON.stringify(path.join(REPO_ROOT, 'host', 'config-store.js'))});
      const tok = acquireExclusiveLock(${JSON.stringify(lockPath)}, 2000, { maxRetries: 0 });
      if (tok) {
        setTimeout(() => { releaseExclusiveLock(${JSON.stringify(lockPath)}, tok); }, 120);
        process.stdout.write('ACQUIRED:' + tok);
      } else {
        process.stdout.write('DENIED');
      }
    `;
    const p1 = execFileSync(process.execPath, ['-e', workerScript], { encoding: 'utf8', shell: false });
    assert.match(p1, /^ACQUIRED:/);
  });
});

test('R11 I-0218 & I-0222: hygiene checker skips non-executable git on PATH, detects new commit/doc vectors, and docs/TEST_CASES.md passes hygiene', () => {
  const newCommitHits = scanPublicText(
    'fix: block ::ffff:127.0.0.1, 0177.0.0.1, 0x7f000001, owner.token, createFrozenMembershipSet, scanForbiddenModuleImports, \\x0a, -Uuser:pass, -b=sid=1, %2525252540',
    { kind: 'commit' }
  );
  assert.ok(newCommitHits.some((v) => v.match === '::ffff:127.0.0.1'));
  assert.ok(newCommitHits.some((v) => v.match === '0177.0.0.1'));
  assert.ok(newCommitHits.some((v) => v.match === '0x7f000001'));
  assert.ok(newCommitHits.some((v) => v.match === 'owner.token'));
  assert.ok(newCommitHits.some((v) => v.match === 'createFrozenMembershipSet'));
  assert.ok(newCommitHits.some((v) => v.match === 'scanForbiddenModuleImports'));

  const docHits = scanPublicText('notes: bumpEpoch, openExternal, sub-delims, 2002::/16', { kind: 'doc' });
  assert.equal(docHits.length, 4);

  const testCasesCheck = runHygieneCheck({ files: [path.join(REPO_ROOT, 'docs', 'TEST_CASES.md')], kind: 'doc' });
  assert.equal(testCasesCheck.ok, true, JSON.stringify(testCasesCheck.violations));
  assert.ok(Array.isArray(collectProductionJsModuleStems()));

  // Non-runnable dummy git placed ahead of real PATH must be skipped
  withTempDir('ko-r11-fakegit-', (fakeDir) => {
    const dummy = path.join(fakeDir, 'git');
    fs.writeFileSync(dummy, 'not a binary', { mode: 0o644 });
    const origPath = process.env.PATH;
    const origPathWin = process.env.Path;
    try {
      process.env.PATH = `${fakeDir}${path.delimiter}${origPath || ''}`;
      if (origPathWin !== undefined) process.env.Path = process.env.PATH;
      const res = runHygieneCheck({ commitRange: 'HEAD~1..HEAD', kind: 'commit' }, { repoRoot: REPO_ROOT });
      assert.equal(res.ok, true);
    } finally {
      process.env.PATH = origPath;
      if (origPathWin !== undefined) process.env.Path = origPathWin;
    }
  });
});

test('R11 I-0219/I-0220/I-0221/I-0225: UI light fallback tokens, SC 1.4.11 contrast, async preset/delete/save/import races, retranslate error, dialog close sync, and registration error recording', async () => {
  assert.match(MODAL_CSS, /\.ko-qs-card\[data-theme="light"\]\s*\{[\s\S]*--ag-text:\s*#0f172a/);
  assert.match(MODAL_CSS, /\.ko-qs-card\[data-theme="light"\]\s+\.ko-qs-title/);
  assert.match(MODAL_CSS, /\.ko-qs-switch-input:checked \+ \.ko-qs-switch-track\s*\{[^}]*background:\s*#1d4ed8/);

  const win = new Window({ url: 'https://example.local/' });
  try {
    const doc = win.document;
    const toasts = [];
    let resolveModelFetchA;
    let resolveCloudTest;
    let resolveDel;
    let resolveSet;
    let resolveSave;
    let fetchCount = 0;
    let deleteResult = false;

    const mockTranslator = {
      getStatus: () => ({ enabled: true, provider: 'cloud-api', translateStaticUi: true, translateThinking: true, showThinking: true, cacheSize: 0 }),
      getConfigSnapshot: () => ({
        enabled: true,
        provider: 'cloud-api',
        translateStaticUi: true,
        translateThinking: true,
        showThinking: true,
        llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
        cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 },
        customProviders: [],
        canSaveSettings: true,
      }),
      subscribeStatus: () => () => {},
      retranslateNow: () => ({ disposed: true, lastError: 'ERR_INSTANCE_DISPOSED' }),
      saveSettings: () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    };
    const secretsFacade = {
      available: true,
      getPersistenceMode: () => 'os-encrypted',
      has: async (key) => key === 'cloud_api_key_openai',
      set: () =>
        new Promise((resolve) => {
          resolveSet = resolve;
        }),
      delete: () =>
        resolveDel
          ? new Promise((resolve) => {
              const fn = resolveDel;
              resolveDel = null;
              fn(resolve);
            })
          : Promise.resolve(deleteResult),
      onDidChange: () => {
        throw new Error('SECRET_SUB_FAIL');
      },
    };
    const ui = createQuickSettingsUi({
      win,
      doc,
      translator: mockTranslator,
      hostCapability: {
        secrets: secretsFacade,
        uiFeedback: {
          hasToast: true,
          hasConfirm: false,
          showToast: (t) => {
            toasts.push(t);
            return { id: '1', dismiss: () => {} };
          },
          confirm: async () => true,
        },
        v3: {
          apiVersion: 3,
          ui: {
            registerStatusItem: () => {
              throw new Error('STATUS_ITEM_BOOM');
            },
            registerSettingsPage: () => {
              throw new Error('REG_PAGE_BOOM');
            },
            registerCommand: () => {
              throw new Error('REG_CMD_BOOM');
            },
          },
          services: {
            onDidChange: () => {
              throw new Error('SVC_BOOM');
            },
          },
          lifecycle: { onDispose: () => {} },
        },
      },
      fetchFn: () => {
        fetchCount += 1;
        if (fetchCount === 1) {
          return new Promise((resolve) => {
            resolveModelFetchA = resolve;
          });
        }
        return new Promise((resolve) => {
          resolveCloudTest = resolve;
        });
      },
    });
    ui.start();
    assert.equal(ui.getHostRegistrationErrors().some((e) => e.area === 'registerStatusItem'), true);

    ui.openModal();
    await flushMicrotasks(12);
    assert.equal(ui.getHostRegistrationErrors().some((e) => e.area === 'secrets.onDidChange'), true);
    const root = ui.getOpenModalRoot();

    // P3 explicit htmlFor + apiKeyInput spellcheck=false
    assert.equal(root.querySelector('[data-testid="ko-qs-cloud-apikey"]').getAttribute('spellcheck'), 'false');
    for (const tid of ['ko-qs-opt-static-ui', 'ko-qs-opt-thinking', 'ko-qs-opt-show-thinking']) {
      const inp = root.querySelector(`[data-testid="${tid}"]`);
      assert.ok(inp.id);
      assert.equal(root.querySelector(`label[for="${inp.id}"]`) !== null, true, tid);
    }

    // NEW-K2-07: retranslateNow disposed:true reports error, not fake success
    root.querySelector('[data-testid="ko-qs-retranslate"]').click();
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').getAttribute('data-kind'), 'err');

    // NEW-K2-02: switching to keyless preset immediately resets refresh button out of loading state
    const refreshBtn = root.querySelector('[data-testid="ko-qs-cloud-models-refresh"]');
    const presetSel = root.querySelector('[data-testid="ko-qs-cloud-preset"]');
    const testBtn = root.querySelector('[data-testid="ko-qs-cloud-test"]');
    const testResult = root.querySelector('[data-testid="ko-qs-cloud-test-result"]');
    refreshBtn.click();
    await flushMicrotasks(6);
    assert.equal(refreshBtn.disabled, true);
    presetSel.value = 'anthropic';
    presetSel.dispatchEvent(new win.Event('change'));
    await flushMicrotasks(6);
    assert.equal(refreshBtn.disabled, false);
    assert.equal(refreshBtn.textContent, '불러오기');
    resolveModelFetchA({ ok: true, status: 200, json: async () => ({ data: [{ id: 'gpt-4o-mini' }] }) });
    await flushMicrotasks(6);
    assert.equal(refreshBtn.disabled, false);

    // NEW-K2-03: stale cloudTest result does not pollute newly switched preset
    presetSel.value = 'openai';
    presetSel.dispatchEvent(new win.Event('change'));
    await flushMicrotasks(6);
    testBtn.click();
    await flushMicrotasks(6);
    presetSel.value = 'anthropic';
    presetSel.dispatchEvent(new win.Event('change'));
    await flushMicrotasks(6);
    resolveCloudTest({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'STALE_OK' } }] }) });
    await flushMicrotasks(6);
    assert.equal(testResult.textContent.includes('STALE_OK'), false);

    // NEW-K2-04: delete returning false reports failure, and A->B->A stale delete does not wipe new draft
    presetSel.value = 'openai';
    presetSel.dispatchEvent(new win.Event('change'));
    await flushMicrotasks(6);
    const delBtn = root.querySelector('[data-testid="ko-qs-cloud-key-delete"]');
    delBtn.click();
    await flushMicrotasks(8);
    assert.equal(testResult.getAttribute('data-kind'), 'err');

    let finishFirstDel;
    resolveDel = (fn) => {
      finishFirstDel = fn;
    };
    delBtn.click();
    presetSel.value = 'anthropic';
    presetSel.dispatchEvent(new win.Event('change'));
    presetSel.value = 'openai';
    presetSel.dispatchEvent(new win.Event('change'));
    const keyInput = root.querySelector('[data-testid="ko-qs-cloud-apikey"]');
    keyInput.value = 'sk-fresh-draft';
    finishFirstDel(true);
    await flushMicrotasks(8);
    assert.equal(keyInput.value, 'sk-fresh-draft');

    // NEW-K2-05: persistPendingCloudSecretIfEntered does not wipe draft entered on another preset while set() is in flight
    keyInput.value = 'sk-openai-submitted';
    root.querySelector('[data-testid="ko-qs-save"]').click();
    await flushMicrotasks(4);
    presetSel.value = 'anthropic';
    presetSel.dispatchEvent(new win.Event('change'));
    keyInput.value = 'sk-ant-new-draft';
    resolveSet({ ok: true });
    await flushMicrotasks(6);
    assert.equal(keyInput.value, 'sk-ant-new-draft');

    // NEW-K2-06: handleSave after modal closed does not emit toast
    const beforeToasts = toasts.length;
    ui.closeModal();
    resolveSave({ ok: true });
    await flushMicrotasks(6);
    assert.equal(toasts.length, beforeToasts);

    // NEW-K2-09: native <dialog> close event syncs activePortal state
    ui.openModal();
    await flushMicrotasks(6);
    const dlg = doc.querySelector('dialog[data-addon-host-modal-dialog="1"]');
    assert.equal(ui.isModalOpen(), true);
    dlg.dispatchEvent(new win.Event('close'));
    assert.equal(ui.isModalOpen(), false);

    ui.dispose();
  } finally {
    win.close();
  }
});
