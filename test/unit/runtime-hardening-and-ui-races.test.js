'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Window } = require('happy-dom');
const { findNodeById, isNodeDisabled } = require('./_declarative-ui-helper');

const {
  createFrozenMembershipSet,
  DANGEROUS_PROTO_KEYS,
  ALLOWED_DIAGNOSTIC_CATEGORY_SET,
} = require('../../src/core/enums');
const {
  redactSensitiveText,
  ALLOWED_DIAGNOSTIC_CODE_SET,
  FORBIDDEN_SECRET_KEY_SET,
} = require('../../src/core/secret-redactor');
const {
  ALLOWED_NET_HTTPS_HOSTS,
  ALLOWED_NET_LOOPBACK_PORTS,
  createHostCapabilityAdapter,
} = require('../../src/adapters/antigravity/host-capability-adapter');
const { validateTranslationEndpointUrl } = require('../../src/adapters/translators/endpoint-validator');
const { createTranslatorRuntime } = require('../../src/runtime/bootstrap');
const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
const { createAntigravityHostAdapter } = require('../../src/adapters/antigravity/host-adapter');
const { createDefaultProviderBundle } = require('../../src/adapters/translators/default-providers');
const { snapshotModularBundle } = require('../../scripts/build');
const { isAllowedSystemAliasSymlinkSync } = require('../../scripts/fs-safety');
const {
  acquireExclusiveLock,
  releaseExclusiveLock,
  readTranslatorSettings,
} = require('../../host/config-store');
const { scanPublicText, scanPushRange } = require('../../scripts/check-public-text-hygiene');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeLiveDirLink(targetDir, linkPath) {
  try {
    fs.symlinkSync(targetDir, linkPath, 'junction');
  } catch (_err) {
    fs.symlinkSync(targetDir, linkPath, 'dir');
  }
}

test('R10 I-0211: all 14 leaking CLI/URL/cookie redactor variants mask secrets without overmasking URLs and stay idempotent', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0101', () => {
  const cases = [
    ['CK-06', 'curl -b a="1"; b="s3cr3t" https://example.com', 's3cr3t'],
    ['OTH-01', 'curl -b "a=1";\nb="s3cr3t" https://example.com', 's3cr3t'],
    ['CK-11', 'curl -b\\x0asid=s3cr3t https://example.com', 's3cr3t'],
    ['CK-12', 'curl -b\\u000asid=s3cr3t https://example.com', 's3cr3t'],
    ['CK-13', 'curl -b\\x20sid=s3cr3t https://example.com', 's3cr3t'],
    ['CK-18', 'curl --cookie\\x0asid=s3cr3t https://example.com', 's3cr3t'],
    ['AU-06', 'curl -u\\x0auser:s3cr3tPass https://example.com', 's3cr3tPass'],
    ['AU-10', 'curl --oauth2-bearer\\x0as3cr3tTok https://example.com', 's3cr3tTok'],
    ['URL-10', 'https%3A//user:s3cr3t@host.example/path', 's3cr3t'],
    ['URL-15', 'https://user:s3cr3t%2525252540host.example/path', 's3cr3t'],
    ['URL-16', 'http:\\u002f\\u002fuser:s3cr3t@host.example/path', 's3cr3t'],
    ['CK-19', 'curl -b=sid=s3cr3t https://example.com', 's3cr3t'],
    ['AU-25', 'curl -Uuser:s3cr3tPass https://example.com', 's3cr3tPass'],
    ['AU-31', 'curl -pass s3cr3tPass https://example.com', 's3cr3tPass'],
  ];
  for (const [id, input, secret] of cases) {
    const once = redactSensitiveText(input);
    const twice = redactSensitiveText(once);
    assert.equal(once.includes(secret), false, `${id} leaked secret in ${JSON.stringify(once)}`);
    if (input.includes('https://example.com')) {
      assert.equal(once.includes('https://example.com'), true, `${id} overmasked trailing URL in ${JSON.stringify(once)}`);
    }
    assert.equal(twice, once, `${id} redaction must be idempotent`);
  }
  // Non-sensitive URLs remain intact
  assert.equal(redactSensitiveText('https://example.com/docs?page=2'), 'https://example.com/docs?page=2');
  assert.equal(redactSensitiveText('user@example.com'), 'user@example.com');
}));

test('R10 I-0212: scripts/build.js uses lexical import scanning + node --check and blocks dynamic require, template require, import(), and syntax errors', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0102', () => {
  withTempDir('ko-r10-build-', (tmpDir) => {
    const writeMod = (rel, content) => {
      const full = path.join(tmpDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, 'utf8');
    };

    writeMod(
      'src/index.js',
      [
        "'use strict';",
        "// Comment mentioning require('node:fs') and import('./evil')",
        'const msg = "string mentioning require(\'node:child_process\')";',
        'const tpl = `template ${1 + 1} require("node:http")`;',
        'const re = /require\\((?:a|b)\\)/g;',
        "const helper = require('./helper');",
        'module.exports = { msg, tpl, re, helper };',
        '',
      ].join('\n')
    );
    writeMod('src/helper.js', "'use strict';\nmodule.exports = 42;\n");
    const spec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const okSnap = snapshotModularBundle(tmpDir, spec);
    assert.equal(okSnap.fileCount, 2);

    // Dynamic require(variable) must fail
    writeMod('src/helper.js', "'use strict';\nconst name = './x';\nmodule.exports = require(name);\n");
    assert.throws(() => snapshotModularBundle(tmpDir, spec), /ERR_FORBIDDEN_EXTERNAL_REQUIRE:helper\.js:dynamic-require/);

    // Template literal require must fail
    writeMod('src/helper.js', "'use strict';\nmodule.exports = require(`./a`);\n");
    assert.throws(() => snapshotModularBundle(tmpDir, spec), /ERR_FORBIDDEN_EXTERNAL_REQUIRE:helper\.js:dynamic-require/);

    // Dynamic import() must fail
    writeMod('src/helper.js', "'use strict';\nmodule.exports = () => import('./other');\n");
    assert.throws(() => snapshotModularBundle(tmpDir, spec), /ERR_FORBIDDEN_EXTERNAL_REQUIRE:helper\.js:/);

    // Syntax error caught by node --check without dynamic code compilation
    writeMod('src/helper.js', "'use strict';\nconst broken = (;\n");
    assert.throws(() => snapshotModularBundle(tmpDir, spec), /ERR_BUNDLE_SYNTAX_INVALID/);
  });
}));

test('R10 I-0213 & I-0188: createFrozenMembershipSet and shared security lookup sets are truly immutable without [[SetData]]', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0103', () => {
  const custom = createFrozenMembershipSet(['__proto__', 'toString', '1', 2, NaN, '__proto__']);
  assert.equal(custom.size, 5);
  assert.equal(Object.getPrototypeOf(custom), null);
  assert.equal(Object.isFrozen(custom), true);
  assert.equal(custom.has('__proto__'), true);
  assert.equal(custom.has('constructor'), false);
  assert.equal(custom.has('toString'), true);
  assert.equal(custom.has('1'), true);
  assert.equal(custom.has(1), false);
  assert.equal(custom.has(2), true);
  assert.equal(custom.has('2'), false);
  assert.equal(custom.has(NaN), true);
  assert.equal(custom.has('NaN'), false);
  assert.deepEqual(Array.from(custom), ['__proto__', 'toString', '1', 2, NaN]);
  assert.throws(() => createFrozenMembershipSet([{}]), TypeError);

  const sharedSets = [
    DANGEROUS_PROTO_KEYS,
    ALLOWED_DIAGNOSTIC_CATEGORY_SET,
    ALLOWED_DIAGNOSTIC_CODE_SET,
    FORBIDDEN_SECRET_KEY_SET,
    ALLOWED_NET_HTTPS_HOSTS,
    ALLOWED_NET_LOOPBACK_PORTS,
  ];
  for (const s of sharedSets) {
    assert.equal(Object.isFrozen(s), true);
    assert.equal(s.add, undefined);
    assert.equal(s.delete, undefined);
    assert.equal(s.clear, undefined);
    assert.throws(() => Set.prototype.add.call(s, '__tampered__'), TypeError);
    assert.throws(() => Set.prototype.delete.call(s, '__proto__'), TypeError);
    assert.throws(() => {
      'use strict';
      s.has = () => false;
    }, TypeError);
  }
  assert.equal(DANGEROUS_PROTO_KEYS.has('__tampered__'), false);
  assert.equal(ALLOWED_NET_HTTPS_HOSTS.has('evil.example'), false);
  assert.equal(ALLOWED_DIAGNOSTIC_CODE_SET.has('ERR_FAKE_INJECTED'), false);
  assert.equal(FORBIDDEN_SECRET_KEY_SET.has('password'), true);
}));

test('R10 I-0214: CI workflow validates NEXUS_MIRROR_URL as https-only without traversal and cleans up .npmrc with if: always()', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0104', () => {
  const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ciYml, /u\.protocol !== "https:"/);
  assert.match(ciYml, /if:\s*always\(\)/);
  assert.match(ciYml, /rm -f "\$HOME\/\.npmrc"/);
  assert.equal(/host="\$\{host#http:\/\/\}"/.test(ciYml), false);
}));

test('R10 I-0215: real filesystem link checks reject symlinked /private ancestor and traversal', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0105', () => {
  withTempDir('ko-r10-alias-', (tmpDir) => {
    const realPrivate = path.join(tmpDir, 'real-private');
    const realVar = path.join(realPrivate, 'var');
    fs.mkdirSync(realVar, { recursive: true });
    const fakePrivateLink = path.join(tmpDir, 'private');
    makeLiveDirLink(realPrivate, fakePrivateLink);

    const st = fs.lstatSync(fakePrivateLink);
    assert.equal(st.isSymbolicLink(), true);
    // Non-system alias path must always be rejected on real FS
    assert.equal(isAllowedSystemAliasSymlinkSync(fakePrivateLink, st), false);

    // Mocked /private real-FS behavior check: symlinked /private or traversal target rejected
    const realFsAdapter = {
      readlinkSync: () => '/private/var',
      lstatSync: (p) => (p === '/private' ? st : fs.lstatSync(realVar)),
    };
    assert.equal(isAllowedSystemAliasSymlinkSync('/var', { isSymbolicLink: () => true }, realFsAdapter), false);
    // Kill M4 standalone: even if a directory stat reports isDirectory() === true alongside isSymbolicLink() === true, must reject
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', { isSymbolicLink: () => true }, {
        readlinkSync: () => '/private/var',
        lstatSync: (p) =>
          p === '/private'
            ? { isSymbolicLink: () => false, isDirectory: () => true }
            : { isSymbolicLink: () => true, isDirectory: () => true },
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', { isSymbolicLink: () => true }, {
        readlinkSync: () => '/private/var',
        lstatSync: (p) =>
          p === '/private'
            ? { isSymbolicLink: () => true, isDirectory: () => true }
            : { isSymbolicLink: () => false, isDirectory: () => true },
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', { isSymbolicLink: () => true }, {
        readlinkSync: () => 'private/../private/var',
        lstatSync: () => fs.lstatSync(realVar),
      }),
      false
    );
  });
}));

test('R10 I-0216: wrapStrictHostSave and bootstrap fail closed on bridge read/subscribe errors and readTranslatorSettings preserves cause', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0106', async () => {
  let saveCalls = 0;
  const adapter = createHostCapabilityAdapter({
    apiVersion: 3,
    ui: { injectStyle: () => {}, removeStyle: () => {} },
    lifecycle: { onDispose: () => {} },
    settingsBridge: {
      get: () => {
        throw new Error('BRIDGE_EXPLODED');
      },
      save: async () => {
        saveCalls += 1;
        return { ok: true };
      },
    },
  });
  const saveRes = await adapter.saveSettings({ enabled: true, provider: 'google-translate' });
  assert.equal(saveRes.ok, false);
  assert.equal(saveRes.reason, 'ERR_SETTINGS_BRIDGE_READ_FAILED');
  assert.equal(saveCalls, 0);

  const win = new Window({ url: 'https://example.local/' });
  try {
    const runtime = createTranslatorRuntime({
      win,
      doc: win.document,
      hostAdapter: createAntigravityHostAdapter(),
      providerBundle: createDefaultProviderBundle(),
      hostCapability: {
        getSettings: () => ({ status: 'ok', data: { enabled: true, provider: 'google-translate' } }),
        onSettingsChange: () => {
          throw new Error('SUB_FAILED');
        },
      },
    });
    const snap = runtime.getConfigSnapshot();
    assert.equal(snap.failClosed, true);
    assert.equal(snap.enabled, false);
    assert.equal(snap.lastError, 'ERR_SETTINGS_BRIDGE_READ_FAILED');
    runtime.dispose();
  } finally {
    win.close();
  }

  withTempDir('ko-r10-cause-', (tmpDir) => {
    const cfgPath = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(cfgPath, '{invalid-json', 'utf8');
    let caught = null;
    try {
      readTranslatorSettings({ SETTINGS_PATH: cfgPath }, { strict: true });
    } catch (err) {
      caught = err;
    }
    assert.ok(caught);
    assert.match(caught.message, /SETTINGS_FILE_CORRUPTED/);
    assert.ok(caught.cause instanceof SyntaxError, 'strict readTranslatorSettings must preserve SyntaxError cause');
  });
}));

test('R10 I-0217: lock owner token prevents delayed stale holder from deleting a new holder lock directory', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0107', () => {
  withTempDir('ko-r10-lock-', (tmpDir) => {
    const lockPath = path.join(tmpDir, 'settings.lock');
    const firstToken = acquireExclusiveLock(lockPath, 1000, { maxRetries: 0 });
    assert.ok(firstToken);
    // Age the directory mtime so the second acquirer legitimately reclaims the stale lock
    const oldDate = new Date(Date.now() - 60000);
    fs.utimesSync(lockPath, oldDate, oldDate);

    const secondToken = acquireExclusiveLock(lockPath, 1000, { maxRetries: 0 });
    assert.ok(secondToken);
    assert.notEqual(secondToken, firstToken);

    // Stale first holder finishes late and calls releaseExclusiveLock — MUST NOT delete second holder's lock
    releaseExclusiveLock(lockPath, firstToken);
    assert.equal(fs.lstatSync(lockPath).isDirectory(), true, 'stale owner must not remove active lock dir');

    // Third acquirer must still see the active second lock
    assert.equal(acquireExclusiveLock(lockPath, 60000, { maxRetries: 0 }), null);

    // Active second holder releases cleanly
    releaseExclusiveLock(lockPath, secondToken);
    assert.throws(() => fs.lstatSync(lockPath), { code: 'ENOENT' });
  });
}));

test('R10 I-0218: hygiene checker detects nexus infra, bypass/TLD/CIDR phrases in commit profile, and reports ERR_GIT_BINARY_NOT_FOUND when PATH has no git', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0108', () => {
  const nexusHits = scanPublicText('chore: mirror deps through nexus.example.com', { kind: 'commit' });
  assert.ok(nexusHits.some((v) => v.rule === 'local-or-internal-infra'));

  const bypassHits = scanPublicText('fix: block .home.arpa, 2002::/16, quoted bracket keys, and multi-level percent-encoded paths', {
    kind: 'commit',
  });
  assert.ok(bypassHits.some((v) => v.rule === 'bypass-vector-detail'));

  const vmHits = scanPublicText(['refactor: avoid vm', '.compileFunction in build script'].join(''), { kind: 'pr' });
  assert.ok(vmHits.some((v) => v.rule === 'exploit-or-bypass-syntax'));

  const origPath = process.env.PATH;
  const origPathWin = process.env.Path;
  try {
    process.env.PATH = '';
    delete process.env.Path;
    assert.throws(
      () => scanPushRange('0'.repeat(40), 'a'.repeat(40), { cwd: REPO_ROOT }),
      /ERR_GIT_BINARY_NOT_FOUND/
    );
  } finally {
    process.env.PATH = origPath;
    if (origPathWin !== undefined) process.env.Path = origPathWin;
  }
}));

test('R10 I-0220 & I-0221: non-canonical loopback rejected, manifest metadata is Korean, and Quick Settings async races, partial save, export guard, spellcheck, focus trap, and registration errors work', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0109', async () => {
  for (const nonCanonical of [
    'https://0177.0.0.1/v1',
    'https://0x7f000001/v1',
    'https://2130706433/v1',
    'https://127.1/v1',
    'https://[0000:0000:0000:0000:0000:0000:0000:0001]/v1',
  ]) {
    assert.throws(
      () => validateTranslationEndpointUrl(nonCanonical, { allowRemoteHttps: true }),
      RangeError,
      `Expected non-canonical loopback rejection for ${nonCanonical}`
    );
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'addon-manifest.v4.json'), 'utf8'));
  assert.match(manifest.displayName, /[가-힣]/);
  assert.match(manifest.description, /[가-힣]/);

  const win = new Window({ url: 'https://example.local/' });
  try {
    const doc = win.document;
    const toasts = [];
    const savedSecrets = [];
    let failSaveSettings = true;
    let deferredA;
    let deferredB;
    let fetchCallIdx = 0;
    let resolveExport;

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
      retranslateNow: () => ({ disposed: false, lastError: 'ERR_UNKNOWN' }),
      saveSettings: async () => (failSaveSettings ? { ok: false, reason: 'ERR_SETTINGS_WRITE_FAILED' } : { ok: true }),
    };
    const secretsFacade = {
      available: true,
      getPersistenceMode: () => 'os-encrypted',
      has: async () => true,
      set: async (k) => {
        savedSecrets.push(k);
        return { ok: true };
      },
      delete: async () => true,
      onDidChange: () => () => {},
    };
    const ui = createQuickSettingsUi({
      win,
      doc,
      translator: mockTranslator,
      hostCapability: {
        secrets: secretsFacade,
        files: {
          available: true,
          exportText: () =>
            new Promise((resolve) => {
              resolveExport = resolve;
            }),
          importText: async () => ({ ok: false, reason: 'ERR_FILES_UNAVAILABLE' }),
        },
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
        fetchCallIdx += 1;
        if (fetchCallIdx === 1) {
          return new Promise((resolve) => {
            deferredA = resolve;
          });
        }
        return new Promise((resolve) => {
          deferredB = resolve;
        });
      },
    });
    ui.start();
    const regErrs = ui.getHostRegistrationErrors();
    assert.equal(regErrs.length, 4);

    ui.openModal();
    await flushMicrotasks(12);
    const handle = ui.getActiveOverlayHandle();

    // Slow A -> fast B model fetch race: resolving A MUST NOT re-enable refresh button while B is in flight
    handle.triggerAction('fetch-cloud-models');
    handle.triggerChange('cloudPreset', 'anthropic');
    await flushMicrotasks(6);
    handle.triggerAction('fetch-cloud-models');
    assert.equal(isNodeDisabled(findNodeById(handle.getTree(), 'qs-cloud-models-refresh'), handle.getState()), true);
    deferredA({ ok: true, status: 200, json: async () => ({ data: [{ id: 'gpt-4o-mini' }] }) });
    await flushMicrotasks(8);
    assert.equal(
      isNodeDisabled(findNodeById(handle.getTree(), 'qs-cloud-models-refresh'), handle.getState()),
      true,
      'stale model fetch finally must not re-enable refresh button'
    );
    deferredB({ ok: true, status: 200, json: async () => ({ data: [{ id: 'claude-3-5-sonnet' }] }) });
    await flushMicrotasks(8);
    assert.equal(isNodeDisabled(findNodeById(handle.getTree(), 'qs-cloud-models-refresh'), handle.getState()), false);

    // Partial save: secret save succeeds, saveSettings fails -> explicit partial completion notice
    handle.triggerChange('cloudApiKeyDraft', 'sk-test-1234567890');
    handle.triggerAction('save-settings');
    await flushMicrotasks(10);
    assert.equal(savedSecrets.length, 1);
    const fb = findNodeById(handle.getTree(), 'qs-feedback-alert').text;
    assert.match(fb, /API 키는 안전하게 저장되었으나 설정 저장에 실패했습니다/);

    // Clear cache error check
    handle.triggerAction('clear-cache');
    await flushMicrotasks(6);
    assert.match(findNodeById(handle.getTree(), 'qs-feedback-alert').text, /오류가 발생했습니다/);

    // Export after close MUST NOT emit toast
    const beforeToasts = toasts.length;
    handle.triggerAction('export-settings');
    ui.closeModal();
    resolveExport({ ok: true });
    await flushMicrotasks(8);
    assert.equal(toasts.length, beforeToasts, 'closed modal export must not emit toast');

    // apiKeyDelBtn preset-switch race: deleting openai key while switching to anthropic must NOT wipe anthropic UI
    let resolveDel;
    secretsFacade.delete = () =>
      new Promise((resolve) => {
        resolveDel = resolve;
      });
    ui.openModal();
    await flushMicrotasks(10);
    const handle3 = ui.getActiveOverlayHandle();
    handle3.triggerChange('cloudPreset', 'openai');
    await flushMicrotasks(8);
    handle3.triggerAction('delete-cloud-key');
    handle3.triggerChange('cloudPreset', 'anthropic');
    await flushMicrotasks(6);
    handle3.triggerChange('cloudApiKeyDraft', 'sk-ant-unsaved-draft');
    resolveDel(true);
    await flushMicrotasks(8);
    assert.equal(handle3.getState().cloudApiKeyDraft, 'sk-ant-unsaved-draft', 'stale key delete must not clear new preset draft');
    assert.equal(handle3.getState().cloudPreset, 'anthropic');
    ui.closeModal();
    assert.equal(ui.isModalOpen(), false);
    ui.dispose();
  } finally {
    win.close();
  }
}));
