'use strict';

/**
 * Comprehensive v5.0.1 security, architecture, accessibility, and mutation-killing regression tests.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Window } = require('happy-dom');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const { replaceInlineBacktickCodeSpans, protectIdentifiersInThoughtText } = require('../../src/core/text-tokenizer');
const {
  redactSensitiveText,
  sanitizeErrorLocal,
  isAllowedDiagnosticCode,
  findForbiddenSecretKeyDeep,
  hasDangerousProtoKey,
  FORBIDDEN_SECRET_KEY_SET,
  ALLOWED_DIAGNOSTIC_CODE_SET,
} = require('../../src/core/secret-redactor');
const {
  BUILTIN_PROVIDER_ID,
  LOCAL_LLM_FORMAT,
  CLOUD_API_PROTOCOL,
  HOST_SURFACE,
  UI_THEME,
  UI_LAYOUT,
  SNAPSHOT_STATUS,
  SECRETS_PERSISTENCE_MODE,
  DANGEROUS_PROTO_KEY,
  hasOwn,
  defineNullDataProperty,
} = require('../../src/core/enums');
const { createHostCapabilityAdapter, createHostAwareFetch } = require('../../src/adapters/antigravity/host-capability-adapter');
const { createUserscriptFetch } = require('../../src/adapters/translators/gm-fetch');
const { createCloudApiAdapter } = require('../../src/adapters/translators/cloud-api');
const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
const { parseAndValidateImportedSettingsJson } = require('../../src/adapters/antigravity/settings-backup');
const { packRelease, verifyBundle } = require('../../scripts/pack-release');
const { acquireExclusiveLock, releaseExclusiveLock, isPluginEnabled } = require('../../host/config-store');

// 1. Linear-time inline backtick code span tokenization (ReDoS immunity)
test('v5.0.1: text-tokenizer handles 64KB adversarial unclosed backticks in linear O(N) time', () => {
  const payload = '`'.repeat(4) + 'a'.repeat(65536);
  const t0 = performance.now();
  const out = replaceInlineBacktickCodeSpans(payload, (m) => m);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 250, `Expected linear-time tokenization (<250ms), took ${elapsed.toFixed(1)}ms`);
  assert.equal(out, payload);

  const multi = 'Use ``code with `inner` tick`` and `simple` safely.';
  const res2 = protectIdentifiersInThoughtText(multi);
  assert.equal(res2.savedTokens.length, 2);
  assert.equal(res2.savedTokens[0], '``code with `inner` tick``');
  assert.equal(res2.savedTokens[1], '`simple`');
});

// 2. Unlimited-length secret redaction, PEM blocks, sentinel idempotency, and Fail-Closed depth > 32
test('v5.0.1: secret-redactor masks unlimited-length JWT/PEM/tokens, keeps sentinels idempotent, and fails closed above depth 32', () => {
  const longJwt = `eyJ${'A'.repeat(400)}.eyJ${'B'.repeat(400)}.${'C'.repeat(400)}`;
  const maskedJwt = redactSensitiveText(`token=${longJwt}`);
  assert.equal(maskedJwt.includes('A'.repeat(20)), false);
  assert.ok(maskedJwt.includes('[REDACTED]') || maskedJwt.includes('REDACTED'));

  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA1234567890SECRETBODY\n-----END RSA PRIVATE KEY-----';
  const maskedPem = redactSensitiveText(`leak: ${pem}`);
  assert.equal(maskedPem.includes('SECRETBODY'), false);
  assert.ok(maskedPem.includes('[REDACTED]'));

  const ghToken = ['ghp', 'a1b2c3d4e5'.repeat(4)].join('_');
  const slackToken = ['xoxb', '1234567890', '1234567890', 'secretTokenValue'].join('-');
  const awsKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  for (const tok of [ghToken, slackToken, awsKey]) {
    const out = redactSensitiveText(`auth ${tok} end`);
    assert.equal(out.includes(tok), false, `Must redact token: ${tok.slice(0, 6)}...`);
  }

  // Sentinel idempotency
  assert.equal(redactSensitiveText('api_key=REDACTED'), 'api_key=REDACTED');
  assert.equal(redactSensitiveText('api_key=[REDACTED]'), 'api_key=[REDACTED]');
  assert.equal(redactSensitiveText('api_key=••••••••'), 'api_key=••••••••');

  // Extenra-aligned normalized secret field set
  assert.ok(FORBIDDEN_SECRET_KEY_SET.size >= 9);
  assert.equal(findForbiddenSecretKeyDeep({ client_secret: 'abc' }), 'client_secret');
  assert.equal(findForbiddenSecretKeyDeep({ nested: { privateKey: 'xyz' } }), 'privateKey');

  // Fail-Closed depth > 32 for both hasDangerousProtoKey and findForbiddenSecretKeyDeep
  let deepObj = { safe: 1 };
  for (let i = 0; i < 36; i += 1) {
    deepObj = { nested: deepObj };
  }
  assert.equal(hasDangerousProtoKey(deepObj), true, 'depth > 32 must fail closed');
  assert.equal(findForbiddenSecretKeyDeep(deepObj), '__MAX_DEPTH_EXCEEDED__', 'depth > 32 must fail closed');

  // Shallow secret still reported over deep benign branch
  const mixed = { deep: deepObj, apiKey: 'sk-1234567890' };
  assert.equal(findForbiddenSecretKeyDeep(mixed), 'apiKey');

  // DOM-neutral DOMException detection (works without globalThis.DOMException)
  const fakeDomErr = {
    [Symbol.toStringTag]: 'DOMException',
    name: 'AbortError',
    message: 'raw secret sk-12345678901234',
  };
  const sanDom = sanitizeErrorLocal(fakeDomErr);
  assert.equal(sanDom.code, 'ERR_NET_ABORTED');
  assert.equal(sanDom.reason, 'ERR_NET_ABORTED');
});

// 3. Closed diagnostic allowlist & Zero-Raw-Echo across adapters and fetches
test('v5.0.1: closed ALLOWED_DIAGNOSTIC_CODE_SET rejects unlisted codes and enforces Zero-Raw-Echo', async () => {
  assert.ok(ALLOWED_DIAGNOSTIC_CODE_SET.size >= 50);
  assert.equal(isAllowedDiagnosticCode('ERR_NET_TIMEOUT'), true);
  assert.equal(isAllowedDiagnosticCode('ERR_FORGED_CUSTOM_999'), false);
  assert.equal(isAllowedDiagnosticCode('HTTP_999'), false);
  assert.equal(sanitizeErrorLocal(new Error('ERR_FORGED_CUSTOM_999'), { fallbackCode: 'ERR_UNKNOWN' }).code, 'ERR_UNKNOWN');

  // createHostAwareFetch validates res.diagnostic against closed set
  const forgedFetch = createHostAwareFetch({
    hostCapability: createHostCapabilityAdapter({
      env: { surface: 'desktop', hostVersion: '5.0.0', layoutMode: 'desktop', capabilities: { hasNetFetch: true, hasStructuredDiagnostics: true } },
      apiVersion: 3,
      ui: {},
      lifecycle: {},
      storage: { get: async () => null, set: async () => ({ ok: true }) },
      settings: { get: async () => ({ status: 'ok', data: {} }), set: async () => ({ ok: true }), onChange: () => () => {} },
      net: {
        fetch: async () => ({
          ok: false,
          error: 'ERR_FORGED_BY_HOST',
          diagnostic: { code: 'ERR_FORGED_BY_HOST', category: 'net', retryable: false, source: 'host' },
        }),
      },
    }),
  });
  await assert.rejects(
    () => forgedFetch('https://api.openai.com/v1/chat/completions', { method: 'POST' }),
    (err) => err && err.message === 'ERR_NET_HOST_NOT_ALLOWED' && !String(err.message).includes('FORGED') && (!err.diagnostic || err.diagnostic.code === 'ERR_NET_HOST_NOT_ALLOWED')
  );

  // gm-fetch Zero-Raw-Echo
  const gmFetch = createUserscriptFetch({
    gmXhr: (req) => req.onerror({ error: 'RAW_SECRET_sk-1234567890123456' }),
  });
  await assert.rejects(() => gmFetch('https://example.com'), (err) => err.message === 'GM_XHR_NETWORK_ERROR');

  // settings-backup deep secret detection + Zero-Raw-Echo closed codes
  assert.throws(
    () =>
      parseAndValidateImportedSettingsJson(
        JSON.stringify({
          schemaVersion: 1,
          enabled: true,
          translateThinking: true,
          showThinking: true,
          translateStaticUi: true,
          provider: 'google-translate',
          extra: { nested: { privateKey: 'secret' } },
        })
      ),
    /FORBIDDEN_SECRET_FIELD_IN_SETTINGS/
  );
});

// 4. Strict ES2020 VM execution (no Object.hasOwn or String.prototype.replaceAll in src/ or dist/renderer.js)
test('v5.0.1: src/ and dist/renderer.js execute cleanly under a strict ES2020 environment without Object.hasOwn or replaceAll', () => {
  const bundleCode = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'renderer.js'), 'utf8');
  assert.equal(/\bObject\.hasOwn\s*\(/.test(bundleCode), false, 'dist/renderer.js must not call Object.hasOwn');
  assert.equal(/\.replaceAll\s*\(/.test(bundleCode), false, 'dist/renderer.js must not call String.prototype.replaceAll');

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    TextDecoder,
    AbortController,
    window: undefined,
    document: undefined,
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext('delete Object.hasOwn; delete String.prototype.replaceAll;', ctx);
  assert.doesNotThrow(() => vm.runInContext(bundleCode, ctx));
});

// 5. Frozen enums & null-prototype containers (prototype pollution immunity)
test('v5.0.1: core enums are frozen and cloud-api request headers use null-prototype objects', async () => {
  for (const e of [
    BUILTIN_PROVIDER_ID,
    LOCAL_LLM_FORMAT,
    CLOUD_API_PROTOCOL,
    HOST_SURFACE,
    UI_THEME,
    UI_LAYOUT,
    SNAPSHOT_STATUS,
    SECRETS_PERSISTENCE_MODE,
    DANGEROUS_PROTO_KEY,
  ]) {
    assert.equal(Object.isFrozen(e), true);
  }
  const obj = Object.create(null);
  defineNullDataProperty(obj, 'k', 'v');
  assert.equal(hasOwn(obj, 'k'), true);
  assert.equal(Object.getPrototypeOf(obj), null);

  let capturedInit = null;
  const adapter = createCloudApiAdapter({
    cloudApiConfigPort: {
      getCloudApiConfig: () => ({
        preset: 'openai',
        baseUrl: 'https://api.openai.com',
        model: 'gpt-4.1-mini',
        timeoutMs: 20000,
      }),
    },
    fetchFn: async (_url, init) => {
      capturedInit = init;
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '안녕' } }] }),
      };
    },
  });
  await adapter.translate('hello');
  assert.equal(Object.getPrototypeOf(capturedInit.headers), null);
  assert.equal(Object.getPrototypeOf(capturedInit.secretHeaders), null);
});

// 6. M4b: packRelease rejects nested symlinks inside src/ & verifyBundle validates custom repoRoot
test('v5.0.1: packRelease fails closed on nested symlink inside src/ and verifyBundle validates custom repoRoot', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-pack-m4b-'));
  try {
    for (const file of ['package.json', 'package-lock.json', 'addon-manifest.v3.json', 'plugin.json', 'LICENSE', 'README.md']) {
      fs.copyFileSync(path.join(REPO_ROOT, file), path.join(tmpRoot, file));
    }
    for (const dir of ['dist', 'host', 'scripts', 'skills', 'src']) {
      fs.cpSync(path.join(REPO_ROOT, dir), path.join(tmpRoot, dir), { recursive: true });
    }
    const outDir = path.join(tmpRoot, 'release');

    // Clean pack without esbuild re-verify in isolated temp dir (no node_modules) succeeds
    const okRes = packRelease({ repoRoot: tmpRoot, outDir, verifyBundle: false, includeUserscript: false });
    assert.equal(okRes.ok, true);

    // verifyBundle on custom repoRoot detects stale dist/renderer.js (proving it uses custom repoRoot, not REPO_ROOT)
    assert.throws(() => {
      // Corrupt dist/renderer.js in tmpRoot; verifyBundle should run against tmpRoot (either missing node_modules or mismatch)
      fs.writeFileSync(path.join(tmpRoot, 'dist', 'renderer.js'), '// tampered\n', 'utf8');
      verifyBundle(tmpRoot);
    });

    // Plant nested symlink inside src/core/ — packRelease MUST reject fail-closed (kills M4b)
    const externalDir = path.join(tmpRoot, 'outside-secret-dir');
    fs.mkdirSync(externalDir, { recursive: true });
    fs.writeFileSync(path.join(externalDir, 'secret.js'), 'module.exports = 1;', 'utf8');
    const nestedLink = path.join(tmpRoot, 'src', 'core', 'nested-escape-link');
    fs.symlinkSync(externalDir, nestedLink, process.platform === 'win32' ? 'junction' : 'dir');

    assert.throws(
      () => packRelease({ repoRoot: tmpRoot, outDir: path.join(tmpRoot, 'release2'), verifyBundle: false, includeUserscript: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// 7. Zero-dep native atomic lock & manifest canvas:false & decoupled addon-registry
test('v5.0.1: proper-lockfile removed, native atomic lock works, canvas is false, and addon-registry decouples host profile', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies && pkg.dependencies['proper-lockfile'], undefined);
  assert.equal(pkg.devDependencies && pkg.devDependencies['proper-lockfile'], undefined);

  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'addon-manifest.v3.json'), 'utf8'));
  assert.equal(manifest.permissions.ui.canvas, false);

  const registrySrc = fs.readFileSync(path.join(REPO_ROOT, 'host', 'addon-registry.js'), 'utf8');
  assert.equal(/require\(['"]\.\/profiles\/antigravity['"]\)/.test(registrySrc.slice(0, 600)), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-native-lock-'));
  try {
    const lockPath = path.join(tmpDir, 'test.lock');
    const tok1 = acquireExclusiveLock(lockPath, 15000, { maxRetries: 0 });
    assert.ok(tok1);
    const tok2 = acquireExclusiveLock(lockPath, 15000, { maxRetries: 0 });
    assert.equal(tok2, null, 'second concurrent acquire must fail closed while lock is held');
    releaseExclusiveLock(lockPath, tok1);
    const tok3 = acquireExclusiveLock(lockPath, 15000, { maxRetries: 0 });
    assert.ok(tok3);
    releaseExclusiveLock(lockPath, tok3);

    // isPluginEnabled uses parseSafeJson and rejects __proto__ pollution fail-closed
    const cfgPath = path.join(tmpDir, 'addons.json');
    fs.writeFileSync(cfgPath, '{"plugins":{"ko-thought-translator":{"enabled":false}}}', 'utf8');
    assert.equal(isPluginEnabled(cfgPath, 'ko-thought-translator'), false);
    const badCfgPath = path.join(tmpDir, 'bad-addons.json');
    fs.writeFileSync(badCfgPath, '{"__proto__":{"polluted":true},"plugins":{}}', 'utf8');
    assert.equal(isPluginEnabled(badCfgPath, 'ko-thought-translator'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// 8. Quick Settings UI Accessibility: focus restore, aria-labelledby, label[for], radiogroup roving tabindex
test('v5.0.1: Quick Settings modal enforces dialog aria-labelledby, focus save/restore, label-for linkage, and radiogroup keyboard navigation', async () => {
  const win = new Window({ url: 'http://localhost/' });
  win.document.body.innerHTML = '<button id="opener-btn">Open</button>';
  const doc = win.document;
  const openerBtn = doc.getElementById('opener-btn');
  openerBtn.focus();

  let statusbarClick = null;
  const v3Ctx = {
    env: { surface: 'desktop', hostVersion: '5.0.0', layoutMode: 'desktop', capabilities: { hasSettingsBridge: true } },
    settings: {
      get: async () => ({ status: 'ok', data: { schemaVersion: 1, enabled: true, provider: 'google-translate' } }),
      set: async () => ({ ok: true }),
      onChange: () => () => {},
    },
    ui: {
      registerStatusBarItem: (_id, spec) => {
        statusbarClick = spec && spec.onClick ? spec.onClick : _id && _id.onClick;
        return () => {};
      },
      showToast: () => {},
      confirm: async () => true,
    },
    theme: { get: () => ({ mode: 'dark' }), onChange: () => () => {} },
    lifecycle: {
      signal: new AbortController().signal,
      addManagedListener: (t, ev, fn, opts) => {
        t.addEventListener(ev, fn, opts);
        return () => t.removeEventListener(ev, fn, opts);
      },
    },
  };

  const hostHandle = createHostCapabilityAdapter(v3Ctx);
  const runtime = {
    getStatus: () => ({ enabled: true, provider: 'google-translate', availableProviders: ['google-translate', 'local-llm', 'cloud-api'] }),
    getConfigSnapshot: () => ({
      schemaVersion: 1,
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: 'google-translate',
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 20000 },
      cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com', model: 'gpt-4.1-mini', timeoutMs: 20000 },
      customProviders: [],
    }),
    subscribeStatus: () => () => {},
    saveSettings: async () => ({ ok: true, persisted: true }),
    setEnabled: () => {},
    setProvider: () => {},
    clearCache: () => {},
  };

  const ui = createQuickSettingsUi({ win, doc, translator: runtime, hostCapabilities: hostHandle });
  ui.start();

  openerBtn.focus();
  if (typeof statusbarClick === 'function') {
    statusbarClick({ shiftKey: false });
  } else {
    ui.openModal();
  }
  await new Promise((r) => setTimeout(r, 20));

  const dialog = doc.querySelector('dialog');
  assert.ok(dialog, 'fallback modal must render a <dialog> element');
  assert.equal(dialog.getAttribute('aria-labelledby'), 'ko-qs-modal-title');
  const titleEl = doc.getElementById('ko-qs-modal-title');
  assert.ok(titleEl, 'dialog aria-labelledby target must exist in light DOM');

  const shadowRoot = Array.from(dialog.querySelectorAll('*')).find((el) => el.shadowRoot)?.shadowRoot || dialog.shadowRoot;
  assert.ok(shadowRoot, 'modal card must mount inside Shadow DOM');

  // Every <label> inside the card must have a matching htmlFor -> #id control
  const labels = Array.from(shadowRoot.querySelectorAll('label'));
  assert.ok(labels.length >= 6);
  for (const lbl of labels) {
    const hasFor = Boolean(lbl.htmlFor && shadowRoot.getElementById(lbl.htmlFor));
    const hasWrapped = Boolean(lbl.querySelector('input, select, textarea'));
    assert.ok(hasFor || hasWrapped, `label "${lbl.textContent.trim()}" must be linked via htmlFor->#id or wrap its control`);
  }

  // Radiogroup roving tabindex & ArrowRight / Home / End navigation
  const radioGroup = shadowRoot.querySelector('[role="radiogroup"]');
  assert.ok(radioGroup);
  const radios = Array.from(radioGroup.querySelectorAll('[role="radio"]'));
  assert.ok(radios.length >= 3);
  assert.equal(radios.filter((r) => r.tabIndex === 0).length, 1, 'exactly one radio must have tabindex=0');

  radios[0].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.equal(radios[1].getAttribute('aria-checked'), 'true');
  assert.equal(radios[1].tabIndex, 0);
  assert.equal(radios[0].tabIndex, -1);

  radios[1].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  assert.equal(radios[radios.length - 1].getAttribute('aria-checked'), 'true');

  radios[radios.length - 1].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  assert.equal(radios[0].getAttribute('aria-checked'), 'true');

  // Close modal -> focus restores to openerBtn
  const closeBtn = shadowRoot.querySelector('[data-testid="ko-qs-close"]');
  closeBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.activeElement, openerBtn, 'closing modal must restore focus to opener button');

  ui.dispose();
  await win.happyDOM.close();
});
