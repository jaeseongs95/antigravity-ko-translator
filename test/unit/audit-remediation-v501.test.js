'use strict';

/**
 * Comprehensive v5.0.1 security, architecture, accessibility, and mutation-killing regression tests.
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Window } = require('happy-dom');
const { runModularBundleInSubprocess } = require('../helpers/run-modular-bundle');
const {
  createDeclarativeOverlayController,
  walkUiNodes,
  findNodeById,
} = require('./_declarative-ui-helper');

const { createPortableDirLinkSync } = require('../helpers/fs-links');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const { replaceInlineBacktickCodeSpans, protectIdentifiersInThoughtText } = require('../../src/core/text-tokenizer');
const {
  redactSensitiveText,
  sanitizeErrorLocal,
  isAllowedDiagnosticCode,
  sanitizeDiagnosticObject,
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
  DIAGNOSTIC_CATEGORY,
  hasOwn,
} = require('../../src/core/enums');
const { createAntigravityHostAdapter } = require('../../src/adapters/antigravity/host-adapter');
const { createHostCapabilityAdapter, createHostAwareFetch } = require('../../src/adapters/antigravity/host-capability-adapter');
const { createUserscriptFetch } = require('../../src/adapters/translators/gm-fetch');
const { createCloudApiAdapter, fetchCloudApiModels } = require('../../src/adapters/translators/cloud-api');
const { createCustomProviderAdapter } = require('../../src/adapters/translators/custom-provider');
const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
const { parseAndValidateImportedSettingsJson } = require('../../src/adapters/antigravity/settings-backup');
const { createTranslatorRuntime } = require('../../src/runtime/bootstrap');
const { createDefaultProviderBundle } = require('../../src/adapters/translators/default-providers');
const { buildBundle, emitModularBundleForBrowser } = require('../../scripts/build');
const { packRelease } = require('../../scripts/pack-release');
const { scanPublicText, parseCliArgs, HYGIENE_TEXT_KIND } = require('../../scripts/check-public-text-hygiene');
const { acquireExclusiveLock, releaseExclusiveLock, isPluginEnabled } = require('../../host/config-store');

// 1. Linear-time inline backtick code span tokenization (ReDoS immunity)
test('v5.0.1: text-tokenizer handles 64KB adversarial unclosed backticks in linear O(N) time', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0078', () => {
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
}));

// 2. Unlimited-length secret redaction, PEM blocks, sentinel idempotency, and Fail-Closed depth > 32
test('v5.0.1: secret-redactor masks unlimited-length JWT/PEM/tokens, keeps sentinels idempotent, and fails closed above depth 32', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0079', () => {
  const longJwt = `eyJ${'A'.repeat(400)}.eyJ${'B'.repeat(400)}.${'C'.repeat(400)}`;
  const maskedJwt = redactSensitiveText(`token=${longJwt}`);
  assert.equal(maskedJwt.includes('A'.repeat(20)), false);
  assert.ok(maskedJwt.includes('[REDACTED]') || maskedJwt.includes('REDACTED'));

  // Standalone bare JWT without key/scheme prefix (verifies JWT_LINEAR_RE directly)
  const bareJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456';
  const bareMasked1 = redactSensitiveText(`debug log: ${bareJwt} end`);
  assert.equal(bareMasked1, 'debug log: [REDACTED] end');
  assert.equal(redactSensitiveText(bareMasked1), bareMasked1, 'bare JWT redaction must be idempotent');
  const bareLongMasked = redactSensitiveText(`prefix\n${longJwt}-tail`);
  assert.equal(bareLongMasked.includes('A'.repeat(20)), false);
  assert.equal(bareLongMasked.includes('C'.repeat(20)), false);
  assert.ok(bareLongMasked.includes('[REDACTED]'));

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
}));

// 3. Closed diagnostic allowlist & Zero-Raw-Echo across adapters and fetches
test('v5.0.1: closed ALLOWED_DIAGNOSTIC_CODE_SET rejects unlisted codes and enforces Zero-Raw-Echo', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0080', async () => {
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
}));

// 4. Strict ES2020 VM execution (no Object.hasOwn or String.prototype.replaceAll in src/ modular bundle)
test('v5.0.1: src/ modular bundle executes cleanly under a strict ES2020 environment without Object.hasOwn or replaceAll', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0081', () => {
  const bundleCode = emitModularBundleForBrowser().source;
  assert.equal(/\bObject\.hasOwn\s*\(/.test(bundleCode), false, 'modular src/ bundle must not call Object.hasOwn');
  assert.equal(/\.replaceAll\s*\(/.test(bundleCode), false, 'modular src/ bundle must not call String.prototype.replaceAll');

  const out = JSON.parse(
    runModularBundleInSubprocess(`
      delete Object.hasOwn;
      delete String.prototype.replaceAll;
      const exportsObj = require(process.argv[2]);
      process.stdout.write(JSON.stringify({ ok: typeof exportsObj.createKoTranslator === 'function' }));
    `)
  );
  assert.equal(out.ok, true);
}));

// 5. Frozen enums & null-prototype containers (prototype pollution immunity)
test('v5.0.1: core enums are frozen and cloud-api request headers use null-prototype objects', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0082', async () => {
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
  const obj = { __proto__: null, k: 'v' };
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
}));

// 6. M4b: packRelease rejects nested symlinks inside src/ & verifyBundle validates custom repoRoot
test('v5.0.1: packRelease fails closed on nested symlink inside src/ and verifyBundle validates custom repoRoot', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0083', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-pack-m4b-'));
  try {
    for (const file of ['package.json', 'package-lock.json', 'addon-manifest.v4.json', 'plugin.json', 'LICENSE', 'README.md']) {
      fs.copyFileSync(path.join(REPO_ROOT, file), path.join(tmpRoot, file));
    }
    for (const dir of ['host', 'scripts', 'skills', 'src', 'vendor']) {
      fs.cpSync(path.join(REPO_ROOT, dir), path.join(tmpRoot, dir), { recursive: true });
    }
    const outDir = path.join(tmpRoot, 'release');

    // Clean pack without node_modules succeeds
    const okRes = packRelease({ repoRoot: tmpRoot, outDir, verifyBundle: false, includeUserscript: false });
    assert.equal(okRes.ok, true);

    // buildBundle and packRelease(verifyBundle: true) on custom repoRoot detect stale rendererBundleSha256
    const tmpManifestPath = path.join(tmpRoot, 'addon-manifest.v4.json');
    const tmpManifest = JSON.parse(fs.readFileSync(tmpManifestPath, 'utf8'));
    tmpManifest.integrity.rendererBundleSha256 = '0'.repeat(64);
    fs.writeFileSync(tmpManifestPath, JSON.stringify(tmpManifest, null, 2) + '\n', 'utf8');
    assert.throws(
      () => buildBundle({ checkOnly: true, repoRoot: tmpRoot }),
      /Stale integrity\.rendererBundleSha256/
    );
    assert.throws(
      () => packRelease({ repoRoot: tmpRoot, outDir: path.join(tmpRoot, 'release-stale'), verifyBundle: true, includeUserscript: false }),
      /Stale integrity\.rendererBundleSha256/
    );

    // buildBundle({ checkOnly: false, repoRoot: tmpRoot }) resyncs integrity.rendererBundleSha256 in custom repoRoot
    const rebuilt = buildBundle({ checkOnly: false, repoRoot: tmpRoot });
    assert.equal(rebuilt.ok, true);
    assert.equal(buildBundle({ checkOnly: true, repoRoot: tmpRoot }).ok, true);

    // Plant nested symlink inside src/core/ — packRelease MUST reject fail-closed
    const externalDir = path.join(tmpRoot, 'outside-secret-dir');
    fs.mkdirSync(externalDir, { recursive: true });
    fs.writeFileSync(path.join(externalDir, 'secret.js'), 'module.exports = 1;', 'utf8');
    const nestedLink = path.join(tmpRoot, 'src', 'core', 'nested-escape-link');
    createPortableDirLinkSync(externalDir, nestedLink);

    assert.throws(
      () => packRelease({ repoRoot: tmpRoot, outDir: path.join(tmpRoot, 'release2'), verifyBundle: false, includeUserscript: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}));

// 7. Zero-dep native atomic lock & manifest canvas:false & decoupled addon-registry
test('v5.0.1: proper-lockfile removed, native atomic lock works, canvas is false, and addon-registry decouples host profile', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0084', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies && pkg.dependencies['proper-lockfile'], undefined);
  assert.equal(pkg.devDependencies && pkg.devDependencies['proper-lockfile'], undefined);

  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'addon-manifest.v4.json'), 'utf8'));
  assert.equal(manifest.permissions.ui.canvas, false);

  const registrySrc = fs.readFileSync(path.join(REPO_ROOT, 'host', 'addon-registry.js'), 'utf8');
  assert.equal(/profiles\/antigravity/.test(registrySrc), false, 'host/addon-registry.js must not reference profiles/antigravity anywhere');
  assert.equal(/\bSEMVER_RE\b/.test(registrySrc), false, 'host/addon-registry.js must not duplicate SEMVER_RE');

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
}));

// 8. Quick Settings UI Tier-2 Declarative Accessibility: accessible labels, segmented engine options, password inputType, zero raw DOM
test('v5.0.1: Quick Settings Tier-2 declarative schema enforces accessible labels, segmented engine choices, password masking, and clean open/close lifecycle', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0085', async () => {
  const win = new Window({ url: 'http://localhost/' });
  const doc = win.document;
  const overlayCtrl = createDeclarativeOverlayController();

  let statusbarClick = null;
  const v3Ctx = {
    apiVersion: 3,
    env: { surface: 'desktop', hostVersion: '6.1.0', layoutMode: 'desktop', capabilities: { hasSettingsBridge: true } },
    settings: {
      get: async () => ({ status: 'ok', data: { schemaVersion: 1, enabled: true, provider: 'google-translate' } }),
      set: async () => ({ ok: true }),
      onChange: () => () => {},
    },
    ui: {
      registerStatusItem: (spec) => {
        statusbarClick = spec && spec.onClick;
        return { update() {}, dispose() {} };
      },
      registerSettingsPage: () => ({ update() {}, dispose() {} }),
      registerCommand: () => ({ update() {}, dispose() {} }),
      openModal: (opts) => overlayCtrl.openModal(opts),
      showToast: () => {},
      confirm: async () => true,
    },
    theme: { getMode: () => 'dark', onDidChange: () => () => {} },
    lifecycle: {
      signal: new AbortController().signal,
      onDispose: () => {},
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
    retranslateNow: () => {},
  };

  const ui = createQuickSettingsUi({ win, doc, translator: runtime, hostCapability: hostHandle });
  ui.start();

  if (typeof statusbarClick === 'function') {
    statusbarClick({ shiftKey: false });
  } else {
    ui.openModal();
  }
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(ui.isModalOpen(), true);
  assert.equal(ui.getOpenModalRoot(), null, 'Tier-2 Closed Shadow DOM overlay must never expose raw DOM');
  assert.equal(overlayCtrl.getLastOpts().title, '한국어 번역 설정');

  // Every interactive field node (input/select/toggle/segmented) must declare a non-empty accessible label
  const tree = overlayCtrl.getTree();
  const fieldNodes = walkUiNodes(tree).filter((n) => ['input', 'select', 'toggle', 'segmented'].includes(n.type));
  assert.ok(fieldNodes.length >= 10);
  for (const node of fieldNodes) {
    assert.ok(typeof node.label === 'string' && node.label.trim().length > 0, `node ${node.id} must declare accessible label`);
  }

  // Engine segmented control has >= 3 choices and switches state cleanly
  const engineSeg = findNodeById(tree, 'qs-engine-segmented');
  assert.ok(engineSeg && Array.isArray(engineSeg.options) && engineSeg.options.length >= 3);
  overlayCtrl.triggerChange('provider', 'local-llm');
  assert.equal(overlayCtrl.getState().provider, 'local-llm');
  overlayCtrl.triggerChange('provider', 'cloud-api');
  assert.equal(overlayCtrl.getState().provider, 'cloud-api');

  // Cloud API key input enforces password inputType
  const keyNode = findNodeById(tree, 'qs-cloud-api-key');
  assert.equal(keyNode.inputType, 'password');

  // Close modal via declarative action updates modal open state
  overlayCtrl.triggerAction('close-modal');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ui.isModalOpen(), false);

  ui.dispose();
  await win.happyDOM.close();
}));

// 9. Percent-encoded whitespace delimiters (%09/%0A/%0D), attached curl -u<user>:<pass>, M11 URL redaction, and depth JSDoc parity
test('v5.0.2: secret-redactor masks %09/%0A/%0D URL params, attached -uuser:pass, and keeps JSDoc depth parity', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0086', () => {
  for (const delim of ['%09', '%0A', '%0D', '%2509']) {
    const raw = `https://ex.com/path${delim}api_key=sec_tab_999`;
    const out = redactSensitiveText(raw);
    assert.equal(out.includes('sec_tab_999'), false, `leaked with ${delim}: ${out}`);
    assert.equal(out.includes('[REDACTED]'), true);
  }

  const curlAttached = redactSensitiveText('curl -uadmin:pw_attached_4 https://ex.com');
  assert.equal(curlAttached.includes('pw_attached_4'), false, `leaked attached -u password: ${curlAttached}`);
  assert.equal(curlAttached.includes('[REDACTED]'), true);

  const curlQuoted = redactSensitiveText('curl -u"admin:pw_quoted_5" https://ex.com');
  assert.equal(curlQuoted.includes('pw_quoted_5'), false, `leaked quoted -u password: ${curlQuoted}`);

  // Explicit M11 kill check on standard URL query secret
  const urlRedacted = redactSensitiveText('https://api.example.com/v1/chat?api_key=sec_m11_token_999&lang=ko');
  assert.equal(urlRedacted.includes('sec_m11_token_999'), false);
  assert.equal(urlRedacted.includes('[REDACTED]'), true);

  // JSDoc depth > 32 parity
  const redactorSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'core', 'secret-redactor.js'), 'utf8');
  assert.equal(redactorSrc.includes('Fail-Closed on depth > 32'), true);
  assert.equal(redactorSrc.includes('Fail-Closed on depth > 16'), false);
}));

// 10. Zero-Raw-Echo companion diagnostic fields (category/safeSummary) and host fallbackCode preservation
test('v5.0.2: diagnostic companion fields are strictly allowlisted/static and host ERR_UNKNOWN preserves fallbackCode', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0087', async () => {
  assert.equal(Object.isFrozen(DIAGNOSTIC_CATEGORY), true);

  // sanitizeDiagnosticObject rejects spoofed category and never echoes untrusted safeSummary
  const cleaned = sanitizeDiagnosticObject(
    {
      code: 'ERR_NET_FETCH_FAILED',
      category: 'spoofed_category_sk_secret',
      httpStatus: 9999,
      retryable: 1,
      safeSummary: 'raw leak sk-live-9999999999',
    },
    DIAGNOSTIC_CATEGORY.NETWORK
  );
  assert.equal(cleaned.code, 'ERR_NET_FETCH_FAILED');
  assert.equal(cleaned.category, DIAGNOSTIC_CATEGORY.NETWORK);
  assert.equal(cleaned.httpStatus, null);
  assert.equal(cleaned.safeSummary.includes('sk-live-'), false);

  // host-capability-adapter net.fetch error diagnostic and security.sanitizeError
  const v3Ctx = {
    apiVersion: 3,
    pluginId: 'ko-thought-translator',
    env: { surface: 'desktop', hostVersion: '5.0.0', layoutMode: 'desktop', capabilities: { hasNetHttps: true, hasStructuredDiagnostics: true } },
    storage: { get: async () => null, set: async () => {} },
    ui: { openModal: () => () => {} },
    lifecycle: { onDispose: () => {} },
    dom: { isElementInsideIgnored: () => false },
    net: {
      canFetch: () => ({ allowed: true }),
      async fetch() {
        return {
          ok: false,
          status: 0,
          reason: 'ERR_NET_HOST_NOT_ALLOWED',
          diagnostic: {
            code: 'ERR_NET_HOST_NOT_ALLOWED',
            category: 'evil_cat',
            httpStatus: 403,
            retryable: false,
            safeSummary: 'secret=TOP_SECRET_NET_123',
          },
        };
      },
    },
    security: {
      sanitizeError() {
        return {
          code: 'ERR_UNKNOWN',
          category: 'evil_sec_cat',
          httpStatus: null,
          retryable: false,
          safeSummary: 'secret=TOP_SECRET_SEC_456',
        };
      },
    },
  };
  const cap = createHostCapabilityAdapter(v3Ctx);
  const hostFetch = createHostAwareFetch({ hostCapability: cap });
  await assert.rejects(
    () => hostFetch('https://api.openai.com/v1/models'),
    (err) => {
      assert.equal(err.code, 'ERR_NET_HOST_NOT_ALLOWED');
      assert.equal(err.diagnostic.category, DIAGNOSTIC_CATEGORY.NETWORK);
      assert.equal(err.diagnostic.safeSummary.includes('TOP_SECRET_NET_123'), false);
      return true;
    }
  );

  // Host returns ERR_UNKNOWN while caller specifies plugin-specific fallbackCode -> must preserve fallbackCode
  const fallbackDiag = cap.security.sanitizeError(new Error('unrecognized host failure'), {
    fallbackCode: 'ERR_SETTINGS_IMPORT_FAILED',
  });
  assert.equal(fallbackDiag.code, 'ERR_SETTINGS_IMPORT_FAILED');
  assert.equal(fallbackDiag.safeSummary.includes('TOP_SECRET_SEC_456'), false);
}));

// 11. Sync gm-fetch error sanitization, bootstrap saveSettings reason sanitization, and null-prototype headers
test('v5.0.2: gm-fetch sync throw & bootstrap saveSettings sanitize errors; models & custom-provider headers use null-prototype', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0088', async () => {
  // gm-fetch sync throw must not leak raw secret message
  const gmFetch = createUserscriptFetch({
    gmXhr() {
      throw new Error('sync crash with api_key=SECRET_GM_SYNC_999');
    },
  });
  await assert.rejects(
    () => gmFetch('https://api.example.com/v1/test'),
    (err) => {
      assert.equal(err.message, 'GM_XHR_NETWORK_ERROR');
      assert.equal(err.message.includes('SECRET_GM_SYNC_999'), false);
      return true;
    }
  );

  // bootstrap saveSettings failure must sanitize raw res.reason
  const win = new Window({ url: 'https://example.test/' });
  const rt = createTranslatorRuntime({
    win,
    doc: win.document,
    hostAdapter: createAntigravityHostAdapter(),
    providerBundle: createDefaultProviderBundle(),
    hostCapability: {
      surface: HOST_SURFACE.DESKTOP,
      hasSettingsBridge: true,
      getSettings: () => ({ status: 'ok', data: {} }),
      onSettingsChange: () => () => {},
      async saveSettings() {
        return { ok: false, reason: 'disk error Bearer RAW_SECRET_SAVE_777' };
      },
    },
  });
  const saveRes = await rt.saveSettings({ enabled: true });
  assert.equal(saveRes.ok, false);
  assert.equal(saveRes.reason, 'ERR_SETTINGS_SAVE_FAILED');
  assert.equal(saveRes.reason.includes('RAW_SECRET_SAVE_777'), false);
  rt.dispose();

  // Null-prototype headers in fetchCloudApiModels and createCustomProviderAdapter
  let modelsInit = null;
  await fetchCloudApiModels({
    config: { preset: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet' },
    async fetchFn(_url, init) {
      modelsInit = init;
      return { ok: true, status: 200, async json() { return { data: [] }; } };
    },
  });
  assert.equal(Object.getPrototypeOf(modelsInit.headers), null);
  assert.equal(Object.getPrototypeOf(modelsInit.secretHeaders), null);

  let customInit = null;
  const customAdapter = createCustomProviderAdapter(
    {
      id: 'my-custom',
      name: 'My Custom',
      endpointUrl: 'https://translate.example.com/v1/run',
      allowRemoteHttps: true,
      headers: { 'X-Custom-Mode': 'fast' },
      bodyTemplate: { q: '{{text}}' },
      responsePath: 'translated',
    },
    {
      async fetchFn(_url, init) {
        customInit = init;
        return { ok: true, status: 200, async json() { return { translated: '안녕하세요' }; } };
      },
    }
  );
  await customAdapter.translate('Hello');
  assert.equal(Object.getPrototypeOf(customInit.headers), null);
  assert.equal(customInit.headers['Content-Type'], 'application/json');
  assert.equal(customInit.headers['X-Custom-Mode'], 'fast');
}));

// 12. Hygiene checker rules (space-separated IDs, round markers, dead code removal, parseArgs) & dead hostRedactFn removal
test('v5.0.2: hygiene checker blocks spaced IDs and round markers, uses parseArgs, and dead hostRedactFn is removed', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0089', () => {
  const vSpaced = scanPublicText('Fixed I - 0123 and D - 0042', { kind: HYGIENE_TEXT_KIND.COMMIT });
  assert.equal(vSpaced.some((v) => v.rule === 'internal-audit-id'), true);

  const vRound = scanPublicText('Completed R8 audit and R9 pass checks', { kind: HYGIENE_TEXT_KIND.COMMIT });
  assert.equal(vRound.filter((v) => v.rule === 'internal-wave-ref').length >= 2, true);

  const hygieneSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'check-public-text-hygiene.js'), 'utf8');
  assert.equal(hygieneSrc.includes('isVersionAtLeast'), false);
  assert.equal(hygieneSrc.includes('STRICT_RELEASE_MIN_VERSION'), false);
  assert.equal(hygieneSrc.includes("require('node:util')"), true);

  const parsed = parseCliArgs(['--release-notes', '--public-docs', '--kind', 'commit']);
  assert.equal(parsed.releaseNotes, true);
  assert.equal(parsed.publicDocs, true);
  assert.equal(parsed.kind, HYGIENE_TEXT_KIND.COMMIT);
  assert.throws(() => parseCliArgs(['--bogus-flag']), /ERR_UNKNOWN_CLI_ARG/);
  assert.throws(() => parseCliArgs(['--kind', '']), /ERR_INVALID_CLI_ARG/);

  const defaultProvSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'translators', 'default-providers.js'), 'utf8');
  const bootstrapSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'runtime', 'bootstrap.js'), 'utf8');
  assert.equal(defaultProvSrc.includes('hostRedactFn'), false);
  assert.equal(bootstrapSrc.includes('hostRedactFn'), false);
}));

// 13. v5.0.1 patch: attached -H CLI header redaction, R<n>: hygiene rule, enums parity, and secret-redactor branch coverage
test('v5.0.1: redactSensitiveText masks attached -H CLI headers without false positives', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0090', () => {
  const attachedApiKey = redactSensitiveText('curl -Hx-api-key:sk_attached_13 https://example.com');
  assert.equal(attachedApiKey.includes('sk_attached_13'), false);
  assert.equal(attachedApiKey, 'curl -H[REDACTED] https://example.com');

  const attachedAuth = redactSensitiveText('curl -HAuthorization:Bearer tok_attached_99 https://example.com');
  assert.equal(attachedAuth.includes('tok_attached_99'), false);

  const attachedCookie = redactSensitiveText('curl -Hcookie:session=sec_cookie_42 https://example.com');
  assert.equal(attachedCookie.includes('sec_cookie_42'), false);

  // Non-secret flags must remain untouched
  assert.equal(redactSensitiveText('curl -help -host:8080 https://example.com'), 'curl -help -host:8080 https://example.com');
}));

test('v5.0.1: public text hygiene detects R<n>: colon wave references', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0091', () => {
  const { scanPublicText } = require('../../scripts/check-public-text-hygiene');
  const v1 = scanPublicText('R8: fixed in patch', { kind: 'commit', source: 'test' });
  assert.equal(v1.some((x) => x.rule === 'internal-wave-ref' || x.id === 'internal-wave-ref'), true);

  const v2 = scanPublicText('R9: pass', { kind: 'commit', source: 'test' });
  assert.equal(v2.some((x) => x.rule === 'internal-wave-ref' || x.id === 'internal-wave-ref'), true);

  const v3 = scanPublicText('R8: 감사 완료', { kind: 'commit', source: 'test' });
  assert.equal(v3.some((x) => x.rule === 'internal-wave-ref' || x.id === 'internal-wave-ref'), true);

  // Normal benign text must pass
  const ok = scanPublicText('Antigravity 2.0 번역 캐시 개선', { kind: 'commit', source: 'test' });
  assert.equal(ok.length, 0);
}));

test('v5.0.1: extended enums (CLOUD_API_PRESET, LOCAL_LLM_FORMAT_ALIAS, UI_DATA_STATE) are frozen', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0092', () => {
  const enums = require('../../src/core/enums');
  for (const e of [enums.CLOUD_API_PRESET, enums.LOCAL_LLM_FORMAT_ALIAS, enums.UI_DATA_STATE]) {
    assert.equal(Object.isFrozen(e), true);
  }
  assert.equal(enums.CLOUD_API_PRESET.OPENAI_COMPAT, 'openai-compat');
  assert.equal(enums.LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT, 'openai-compat');
  assert.equal(enums.UI_DATA_STATE.NONE, 'none');
}));

test('v5.0.1: secret-redactor handles encoded URL userinfo, escaped whitespace boundaries, CLI basic user flags, and custom auth', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0093', () => {
  // Percent-encoded and double-encoded URL scheme + userinfo
  const enc1 = redactSensitiveText('redirect=https%3A%2F%2Falice%3AsecretPass1%40example.com%2Fapi');
  assert.equal(enc1.includes('secretPass1'), false);

  const enc2 = redactSensitiveText('redirect=https%253A%252F%252Falice%253AsecretPass2%2540example.com%252Fapi');
  assert.equal(enc2.includes('secretPass2'), false);

  const encBadHex = redactSensitiveText('https%3A%2F%2Fuser%ZZ%3Apass3%40example.com%2Fapi');
  assert.equal(typeof encBadHex, 'string');

  const encStop = redactSensitiveText('https%3A%2F%2Fuser%3Apass4%40example.com%20tail&x=1');
  assert.equal(encStop.includes('pass4'), false);

  // Authority subdelim edge cases (port range, domain prefix, subdelim before/after colon)
  const sub1 = redactSensitiveText('https://a;b:secretSub1@example.com/path');
  assert.equal(sub1.includes('secretSub1'), false);

  const sub2 = redactSensitiveText('https://localhost;x:secretSub2@example.com');
  assert.equal(typeof sub2, 'string');

  const sub3 = redactSensitiveText('https://user:notport;x@example.com');
  assert.equal(sub3.includes('notport'), false);

  const sub4 = redactSensitiveText('https://user:8080;x@example.com/path');
  assert.equal(sub4.includes('8080'), false);

  const sub5 = redactSensitiveText('https://user:8080&k=v@example.com');
  assert.equal(typeof sub5, 'string');

  const sub6 = redactSensitiveText('https://a)b:pass@example.com/path');
  assert.equal(typeof sub6, 'string');

  // Escaped whitespace boundaries in form params and unquoted headers (\x0a, \u000a, %20, %2520)
  for (const sep of ['\\x0a', '\\x0d', '\\x09', '\\x20', '\\u000a', '\\u000d', '\\u0009', '\\u0020']) {
    const rForm = redactSensitiveText(`foo${sep}api_key%3Dsec_form_99`);
    assert.equal(rForm.includes('sec_form_99'), false, `failed for form sep ${sep}`);
    const rHdr = redactSensitiveText(`foo${sep}x-api-key:sec_hdr_99`);
    assert.equal(rHdr.includes('sec_hdr_99'), false, `failed for header sep ${sep}`);
  }
  const rPctWs = redactSensitiveText(')%20api_key%3Dsec_pct_1 )%2520api_key%3Dsec_pct_2');
  assert.equal(rPctWs.includes('sec_pct_1'), false);
  assert.equal(rPctWs.includes('sec_pct_2'), false);

  // Quoted URL param value + bracketed param key with escaped quote
  const rQParam = redactSensitiveText('?api_key="sec_quoted_param_1"&cfg[\"token\"]=sec_br_2');
  assert.equal(rQParam.includes('sec_quoted_param_1'), false);
  assert.equal(rQParam.includes('sec_br_2'), false);

  // CLI basic user flags (--user=, --user, -u"...", -ualice:pass, --proxy-user=)
  assert.equal(redactSensitiveText('curl --user=alice:cli_pw_1 https://example.com').includes('cli_pw_1'), false);
  assert.equal(redactSensitiveText('curl --user alice:cli_pw_2 https://example.com').includes('cli_pw_2'), false);
  assert.equal(redactSensitiveText('curl -u"alice:cli_pw_3" https://example.com').includes('cli_pw_3'), false);
  assert.equal(redactSensitiveText('curl -ualice:cli_pw_4 https://example.com').includes('cli_pw_4'), false);
  assert.equal(redactSensitiveText('curl --proxy-user=bob:cli_pw_5 https://example.com').includes('cli_pw_5'), false);
  assert.equal(redactSensitiveText('curl --user -v https://example.com'), 'curl --user -v https://example.com');

  // Space-surrounded quote parity in quote tracker + custom auth multi-part / param-list
  const rSpaceQuote = redactSensitiveText('log " note " x-api-key: "sec_after_spq_1"');
  assert.equal(rSpaceQuote.includes('sec_after_spq_1'), false);

  const rOddQuote = redactSensitiveText('log " x-api-key: sec_after_odd_q');
  assert.equal(rOddQuote.includes('sec_after_odd_q'), false);

  const rCustomAuth1 = redactSensitiveText('Authorization: CustomScheme realm="api", token="sec_custom_1"');
  assert.equal(rCustomAuth1.includes('sec_custom_1'), false);

  const rCustomAuth2 = redactSensitiveText('Authorization: CustomScheme tok_part_1 tok_part_2 status=200');
  assert.equal(rCustomAuth2.includes('tok_part_1'), false);

  const rDigestEsc = redactSensitiveText('Authorization: Digest username="u", response="sec_dig_1\\n" next=ok');
  assert.equal(rDigestEsc.includes('sec_dig_1'), false);
}));

// 14. v5.0.2 patch: CLI -b / --cookie redaction, -H / --header / Authorization / Cookie trailing-URL preservation, and repo-wide enum parity
test('v5.0.2: redactSensitiveText masks attached and spaced -b / --cookie CLI flags and preserves trailing URLs on -H / Authorization', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0094', () => {
  // Attached & spaced -b cookie flags
  assert.equal(
    redactSensitiveText('curl -bsession=sec_28 https://example.com'),
    'curl -b[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('curl -bsession=sec_28;uid=42 https://example.com'),
    'curl -b[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('curl -b.sid=sec_28b https://example.com'),
    'curl -b[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('curl -bsession="sec_28c; uid=42" https://example.com'),
    'curl -b[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('curl -b"session=sec_29; uid=42" https://example.com'),
    'curl -b"[REDACTED]" https://example.com'
  );
  assert.equal(
    redactSensitiveText("curl -b'session=sec_30; uid=42' https://example.com"),
    "curl -b'[REDACTED]' https://example.com"
  );
  assert.equal(
    redactSensitiveText('curl -b session=sec_31 https://example.com'),
    'curl -b [REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('curl -b "session=sec_32; uid=42" https://example.com'),
    'curl -b "[REDACTED]" https://example.com'
  );

  // --cookie variants preserve trailing URL
  const longCookie1 = redactSensitiveText('curl --cookie=session=sec_33;uid=42 https://example.com');
  assert.equal(longCookie1.includes('sec_33'), false);
  assert.equal(longCookie1.endsWith(' https://example.com'), true);

  const longCookie2 = redactSensitiveText('curl --cookie="session=sec_34; uid=42" https://example.com');
  assert.equal(longCookie2.includes('sec_34'), false);
  assert.equal(longCookie2.endsWith(' https://example.com'), true);

  const longCookie3 = redactSensitiveText('curl --cookie session=sec_35 https://example.com');
  assert.equal(longCookie3.includes('sec_35'), false);
  assert.equal(longCookie3.endsWith(' https://example.com'), true);

  // Attached -H and --header= and raw Authorization / Cookie preserve trailing URL (zero over-masking)
  assert.equal(
    redactSensitiveText('curl -HAuthorization:Bearer_tok_16 https://example.com'),
    'curl -H[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('curl --header=Authorization:Bearer_tok_22 https://example.com'),
    'curl --header=[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('curl --proxy-header=Proxy-Authorization:Bearer_tok_23 https://example.com'),
    'curl --proxy-header=[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('curl -HCookie:session=sec_21;a=b https://example.com'),
    'curl -H[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('Authorization: Bearer_tok_16 https://example.com'),
    '[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('Cookie: session=sec_40; theme=dark https://example.com'),
    '[REDACTED] https://example.com'
  );
  assert.equal(
    redactSensitiveText('Cookie: sid="sec_41"; uid="42"'),
    '[REDACTED]'
  );

  // Benign controls & idempotency
  assert.equal(redactSensitiveText('curl -b cookiejar.txt https://example.com'), 'curl -b cookiejar.txt https://example.com');
  assert.equal(redactSensitiveText('git checkout -b clean/main-v502'), 'git checkout -b clean/main-v502');
  assert.equal(redactSensitiveText('npm run -build --branch=main'), 'npm run -build --branch=main');
  assert.equal(redactSensitiveText('curl -B session=not_cookie https://example.com'), 'curl -B session=not_cookie https://example.com');
  assert.equal(redactSensitiveText('curl -b -v https://example.com'), 'curl -b -v https://example.com');
  assert.equal(redactSensitiveText('curl -b'), 'curl -b');
  assert.equal(redactSensitiveText('curl -b[REDACTED] https://example.com'), 'curl -b[REDACTED] https://example.com');
  assert.equal(redactSensitiveText('curl -b"[REDACTED]" https://example.com'), 'curl -b"[REDACTED]" https://example.com');
}));

test('v5.0.2: SECRETS_PERSISTENCE_MODE includes REMOTE_BRIDGE and closed-set enums are used across modules', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0095', () => {
  const enums = require('../../src/core/enums');
  assert.equal(enums.SECRETS_PERSISTENCE_MODE.REMOTE_BRIDGE, 'remote-bridge');
  assert.equal(enums.SECRETS_PERSISTENCE_MODE.SESSION_MEMORY, 'session-memory');

  const localLlmSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'adapters', 'translators', 'local-llm.js'), 'utf8');
  assert.equal(/'(?:ollama|openai|openai-compat)'/.test(localLlmSrc.replace(/\/\*[\s\S]*?\*\//g, '')), false);

  const redactorTail = fs
    .readFileSync(path.join(REPO_ROOT, 'src', 'core', 'secret-redactor.js'), 'utf8')
    .split('const DIAGNOSTIC_CATEGORY_RULES')[1];
  assert.equal(/category:\s*'/.test(redactorTail), false);
}));
