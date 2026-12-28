'use strict';

/**
 * Security Hardening, Algorithmic Linear-Time Bounds, Concurrency, and
 * Extenra v6.1.0 Tier-2 UI Contract Regression Suite.
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { Window } = require('happy-dom');

const { DIAGNOSTIC_CATEGORY } = require('../../src/core/enums');
const {
  redactSensitiveText,
  findForbiddenSecretKeyDeep,
  hasDangerousProtoKey,
  sanitizeDiagnosticObject,
} = require('../../src/core/secret-redactor');
const { protectIdentifiersInThoughtText } = require('../../src/core/text-tokenizer');
const { createUserscriptFetch } = require('../../src/adapters/translators/gm-fetch');
const {
  createHostCapabilityAdapter,
  createHostAwareFetch,
  shouldUseV3NetFetch,
} = require('../../src/adapters/antigravity/host-capability-adapter');
const { createLocalLlmAdapter } = require('../../src/adapters/translators/local-llm');
const { createCustomProviderAdapter, validateCustomProviderSpec } = require('../../src/adapters/translators/custom-provider');
const { createStoragePort, STORAGE_KEYS } = require('../../src/adapters/antigravity/storage-port');
const { createAntigravityUiLocalizer } = require('../../src/adapters/antigravity/ui-localizer');
const { createAntigravityDictionaryCatalog } = require('../../src/adapters/antigravity/dictionaries');
const { createWorkbenchPatternMatcher } = require('../../src/adapters/antigravity/dictionaries/workbench-ui');
const {
  buildQuickSettingsSchema,
  QUICK_SETTINGS_NODE_IDS,
  QUICK_SETTINGS_ACTION_IDS,
} = require('../../src/adapters/antigravity/quick-settings-schema');
const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
const { snapshotModularBundle } = require('../../scripts/build');
const { assertSafeLocalPath, writeRegularFileNoSymlink } = require('../../scripts/fs-safety');
const { readRegisteredManifest } = require('../../host/addon-registry');
const { runCli } = require('../../host/cli');
const {
  verifyUserscriptMetadata,
  DEFAULT_HOST_LIB_URL,
  DEFAULT_HOST_LIB_SHA256,
} = require('../../scripts/build-userscript');
const { buildDeterministicTarGz } = require('../../scripts/pack-release');
const { scanPublicText } = require('../../scripts/check-public-text-hygiene');
const { createDeclarativeOverlayController, findNodeById, isNodeVisible, walkUiNodes } = require('./_declarative-ui-helper');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

test('linear-time ReDoS bounds on param-list auth, PEM/PGP blocks, and dotted paths plus deep secret-key fail-closed checks', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0140', () => {
  // 1. 200KB param-list auth DoS probe completes in linear time
  const hugeParamInput = 'Authorization: Digest ' + 'a=1;'.repeat(45000) + 'token=tok_linear_secret_12345';
  const tParam0 = performance.now();
  const maskedParam = redactSensitiveText(hugeParamInput);
  const tParamMs = performance.now() - tParam0;
  assert.ok(tParamMs < 400, `param-list redaction took too long: ${tParamMs.toFixed(1)}ms`);
  assert.equal(maskedParam.includes('tok_linear_secret_12345'), false);
  assert.equal(maskedParam.includes('[REDACTED]'), true);

  // 2. 200KB unclosed PEM & OpenPGP block DoS probe completes in linear time
  const hugePemInput = '-----BEGIN PRIVATE KEY-----\n' + 'A'.repeat(200000);
  const tPem0 = performance.now();
  const maskedPem = redactSensitiveText(hugePemInput);
  const tPemMs = performance.now() - tPem0;
  assert.ok(tPemMs < 400, `PEM redaction took too long: ${tPemMs.toFixed(1)}ms`);
  assert.equal(maskedPem.includes('AAAAAAAAAA'), false);

  const pgpBlock = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG\n\nSECRETKEYDATA12345\n-----END PGP PRIVATE KEY BLOCK-----';
  const maskedPgp = redactSensitiveText(pgpBlock);
  assert.equal(maskedPgp.includes('SECRETKEYDATA12345'), false);
  assert.equal(maskedPgp.includes('[REDACTED]'), true);

  // 3. 200KB dotted identifier chain in text-tokenizer completes in linear time
  const hugeDotted = 'a.'.repeat(80000) + 'js';
  const tTok0 = performance.now();
  const tokRes = protectIdentifiersInThoughtText(hugeDotted);
  const tTokMs = performance.now() - tTok0;
  assert.ok(tTokMs < 400, `text-tokenizer took too long: ${tTokMs.toFixed(1)}ms`);
  assert.equal(typeof tokRes.protectedText, 'string');

  // 4. Deep secret detection: non-enumerable props, Map, Headers, Symbol.toStringTag spoofing, NaN/Infinity depth fail-closed
  const nonEnumObj = {};
  Object.defineProperty(nonEnumObj, 'apiKey', { value: 'hidden_secret', enumerable: false });
  assert.equal(findForbiddenSecretKeyDeep(nonEnumObj), 'apiKey');

  const secretMap = new Map([['access_token', 'tok_map_secret']]);
  assert.equal(findForbiddenSecretKeyDeep(secretMap), 'access_token');

  if (typeof Headers === 'function') {
    const hdrs = new Headers({ 'x-api-key': 'hdr_secret_123' });
    assert.equal(findForbiddenSecretKeyDeep(hdrs), 'x-api-key');
  }

  const spoofedTag = { [Symbol.toStringTag]: 'RegExp', token: 'spoofed_tok' };
  assert.equal(findForbiddenSecretKeyDeep(spoofedTag), 'token');
  assert.equal(findForbiddenSecretKeyDeep({ a: 1 }, Number.NaN), '__MAX_DEPTH_EXCEEDED__');
  assert.equal(findForbiddenSecretKeyDeep({ a: 1 }, Number.POSITIVE_INFINITY), '__MAX_DEPTH_EXCEEDED__');
  assert.equal(hasDangerousProtoKey({ a: 1 }, Number.NaN), true);

  // 5. Adversarial variants: trailing-hyphen JWT, attached -HAuthorization:CustomScheme, opaque JDBC, benign CLI flags preserved
  const hyphenJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.sig_with_trailing_hyphen-';
  assert.equal(redactSensitiveText(hyphenJwt).includes('eyJhbGciOiJIUzI1NiJ9'), false);

  const customHdr = 'curl -HAuthorization:CustomScheme my_custom_tok_999 https://api.example.com';
  assert.equal(redactSensitiveText(customHdr).includes('my_custom_tok_999'), false);

  const jdbcUrl = 'jdbc:postgresql://admin:db_pass_secret_77@db.example.com:5432/prod';
  assert.equal(redactSensitiveText(jdbcUrl).includes('db_pass_secret_77'), false);

  const benignCli = 'node tool.js -bundle=main -usage: see docs -error: timeout';
  assert.equal(redactSensitiveText(benignCli), benignCli);
}));

test('AST-based scripts/build.js module scanner blocks CJS bypass syntaxes and root escapes without subprocesses', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0141', () => {
  const bypassCases = [
    ["direct builtin require", "const fs = require('node:fs'); module.exports = fs;"],
    ["aliased require", "const r = require; module.exports = r('fs');"],
    ["computed globalThis require", "module.exports = globalThis['require']('child_process');"],
    ["dynamic import expression", "module.exports = () => import('node:fs');"],
    ["process.getBuiltinModule", "module.exports = process.getBuiltinModule('fs');"],
    ["module.constructor._load", "module.exports = module.constructor._load('fs');"],
    ["template literal require", "module.exports = require(`fs`);"],
    ["dynamic eval call", "module.exports = " + "ev" + "al('1+1');"],
    ["Function constructor", "module.exports = new " + "Func" + "tion('return 1')();"],
    ["root escape relative require", "module.exports = require('../../host/cli');"],
  ];

  withTempDir('ko-ast-scan-', (tmpDir) => {
    const srcRoot = path.join(tmpDir, 'src');
    fs.mkdirSync(srcRoot, { recursive: true });
    fs.writeFileSync(path.join(srcRoot, 'helper.js'), "'use strict';\nmodule.exports = { ok: true };\n", 'utf8');
    for (const [label, code] of bypassCases) {
      fs.writeFileSync(path.join(srcRoot, 'probe.js'), `'use strict';\n${code}\n`, 'utf8');
      assert.throws(
        () => snapshotModularBundle(tmpDir, { rootDir: 'src', entryFile: 'probe.js', format: 'cjs' }),
        /ERR_FORBIDDEN_|ERR_BUNDLE_/,
        `AST scanner must block: ${label}`
      );
    }
    // Valid local relative require stays allowed
    fs.writeFileSync(path.join(srcRoot, 'probe.js'), "'use strict';\nconst x = require('./helper');\nmodule.exports = x;\n", 'utf8');
    assert.doesNotThrow(() => snapshotModularBundle(tmpDir, { rootDir: 'src', entryFile: 'probe.js', format: 'cjs' }));
  });
}));

test('gm-fetch rejects CRLF headers and forwards Headers instances; host-capability-adapter gates userApprovedHttps and accepts CONFLICT diagnostics', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0142', async () => {
  // 1. gm-fetch CRLF rejection & Headers forwarding
  const seenHeaders = [];
  const gmFetch = createUserscriptFetch({
    gmXhr: (opts) => {
      seenHeaders.push(opts.headers);
      opts.onload({ status: 200, statusText: 'OK', responseText: '{"ok":true}', finalUrl: opts.url });
      return { abort() {} };
    },
  });
  await assert.rejects(
    () => gmFetch('https://api.example.com/v1', { headers: { 'X-Bad': 'a\r\nInjected: 1' } }),
    /ERR_NET_FORBIDDEN_HEADER/
  );
  if (typeof Headers === 'function') {
    const res = await gmFetch('https://api.example.com/v1', {
      headers: new Headers({ 'Content-Type': 'application/json', 'X-Trace': 'ok' }),
    });
    assert.equal(res.ok, true);
    assert.equal(seenHeaders[0]['content-type'], 'application/json');
    assert.equal(seenHeaders[0]['x-trace'], 'ok');
  }

  // 2. userApprovedHttps gating for local-llm / custom-provider vs unapproved generic GET
  const netCalls = [];
  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', version: '6.1.0', trustLevel: 'trusted' },
    env: {
      surface: 'desktop',
      hostVersion: '6.1.0',
      capabilities: { hasNetHttps: true, hasLocalLoopback: true, hasSecrets: true },
    },
    ui: { injectStyle() {}, removeStyle() {} },
    lifecycle: { onDispose() {} },
    net: {
      canFetch: (url) =>
        url.startsWith('https://remote-llm.example.com/')
          ? { allowed: false, channel: null, reason: 'ERR_NET_HOST_NOT_ALLOWED', requiresUserApproval: true }
          : { allowed: false, channel: null, reason: 'ERR_NET_HOST_NOT_ALLOWED', requiresUserApproval: false },
      fetch: async (url, init) => {
        netCalls.push({ url, init });
        return {
          ok: true,
          status: 200,
          bodyText: JSON.stringify({ choices: [{ message: { content: '번역 완료' } }], translated: '커스텀 번역' }),
        };
      },
    },
  };
  const adapted = createHostCapabilityAdapter(v3Ctx);
  const hostFetch = createHostAwareFetch({ hostCapability: adapted });

  assert.equal(shouldUseV3NetFetch('https://remote-llm.example.com/v1/chat/completions', v3Ctx, { method: 'POST' }), false);
  assert.equal(
    shouldUseV3NetFetch('https://remote-llm.example.com/v1/chat/completions', v3Ctx, {
      method: 'POST',
      userApprovedHttps: true,
    }),
    true
  );

  const llm = createLocalLlmAdapter({
    llmConfigPort: {
      getLlmConfig: () => ({
        baseUrl: 'https://remote-llm.example.com/v1',
        model: 'gemma3:4b',
        apiFormat: 'openai',
        allowRemoteHttps: true,
        timeoutMs: 10000,
      }),
    },
    fetchFn: hostFetch,
  });
  assert.equal(await llm.translate('Hello world'), '번역 완료');
  assert.equal(netCalls.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(netCalls[0].init, 'userApprovedHttps'), false);

  const customSpec = validateCustomProviderSpec({
    id: 'remote-custom',
    label: 'Remote Custom',
    endpointUrl: 'https://remote-llm.example.com/translate',
    method: 'POST',
    allowRemoteHttps: true,
    bodyTemplate: { text: '{{text}}' },
    responsePath: 'translated',
  });
  const custom = createCustomProviderAdapter(customSpec, { fetchFn: hostFetch });
  assert.equal(await custom.translate('Hello world'), '커스텀 번역');
  assert.equal(netCalls.length, 2);

  // 3. Official Extenra v6.1.0 CONFLICT category and diagnostic allowlist
  assert.equal(DIAGNOSTIC_CATEGORY.CONFLICT, 'conflict');
  const diag = sanitizeDiagnosticObject(
    { code: 'ERR_STORAGE_CONFLICT', category: DIAGNOSTIC_CATEGORY.CONFLICT },
    DIAGNOSTIC_CATEGORY.INTERNAL
  );
  assert.equal(diag.code, 'ERR_STORAGE_CONFLICT');
  assert.equal(diag.category, 'conflict');
  assert.equal(diag.safeSummary, 'A state or version conflict prevented completion.');
}));

test('Tier-2 declarative UI enforces official Extenra v6.1.0 variants, ARIA alert live regions, settings-page lifecycle, and fail-closed openModal', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0143', async () => {
  const ALLOWED_VARIANTS = new Set(['default', 'primary', 'success', 'warning', 'danger']);
  const ALLOWED_TONES = new Set(['default', 'muted']);

  const longLabel = 'A'.repeat(80);
  const baseVm = {
    isModalSurface: true,
    statusBadgeText: '활성',
    statusBadgeVariant: 'success',
    engineSummaryText: '구글 번역',
    cacheCountText: '캐시 0건',
    errorBannerText: '',
    showUpdatesBar: true,
    updateStatusText: '최신 버전',
    updateStatusVariant: 'success',
    updateHostHintText: '',
    showBridgeBar: true,
    bridgeStatusText: '연결됨',
    bridgeStatusVariant: 'success',
    engineOptions: [
      { value: 'google-translate', label: '구글' },
      { value: 'local-llm', label: '로컬 LLM' },
      { value: 'cloud-api', label: '외부 API' },
      { value: 'custom-long', label: longLabel.slice(0, 15) + '…' },
    ],
    llmTestText: '연결 성공',
    llmTestVariant: 'success',
    cloudKeyStatusText: '등록됨',
    cloudKeyStatusVariant: 'success',
    cloudModelOptions: [{ value: 'gpt-4o-mini', label: 'gpt-4o-mini' }],
    cloudTestText: '연결 성공',
    cloudTestVariant: 'success',
    feedbackText: '완료',
    feedbackVariant: 'success',
  };

  const modalTree = buildQuickSettingsSchema(baseVm);
  const violations = [];
  walkUiNodes(modalTree, (node) => {
    if (node.variant !== undefined && !ALLOWED_VARIANTS.has(node.variant)) {
      violations.push({ id: node.id, attr: 'variant', value: node.variant });
    }
    if (node.tone !== undefined && !ALLOWED_TONES.has(node.tone)) {
      violations.push({ id: node.id, attr: 'tone', value: node.tone });
    }
  });
  assert.deepEqual(violations, []);
  assert.equal(findNodeById(modalTree, QUICK_SETTINGS_NODE_IDS.llmTestResult).type, 'alert');
  assert.equal(findNodeById(modalTree, QUICK_SETTINGS_NODE_IDS.cloudTestResult).type, 'alert');
  assert.equal(findNodeById(modalTree, QUICK_SETTINGS_NODE_IDS.updateStatus).type, 'alert');
  const cancelNode = findNodeById(modalTree, QUICK_SETTINGS_NODE_IDS.cancelBtn);
  assert.ok(cancelNode, 'schema includes cancel button');
  assert.equal(isNodeVisible(cancelNode, { isModalSurface: true }), true, 'modal surface shows cancel button');
  assert.equal(isNodeVisible(cancelNode, { isModalSurface: false }), false, 'settings-page hides modal-only cancel button');

  // openModal returns false + error toast when host openModal throws (no phantom headless fallback)
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const toasts = [];
    const declUi = createDeclarativeOverlayController();
    let getStatusResolve = null;
    const v3Ctx = {
      apiVersion: 3,
      meta: { pluginId: 'ko-thought-translator', version: '6.1.0', trustLevel: 'trusted' },
      env: { surface: 'desktop', hostVersion: '6.1.0', capabilities: {} },
      ui: {
        registerStatusItem: () => () => {},
        registerSettingsPage: (spec) => declUi.registerSettingsPage(spec),
        registerCommand: () => () => {},
        openModal: () => {
          throw new Error('ERR_OVERLAY_LIMIT_REACHED');
        },
        showToast: (t) => toasts.push(t),
        injectStyle: () => {},
        removeStyle: () => {},
      },
      updates: {
        getStatus: () => new Promise((r) => { getStatusResolve = r; }),
        check: async () => ({ ok: true, supported: true, currentVersion: '6.1.0', latestVersion: '6.2.0', updateAvailable: true }),
        requestUpdate: async () => ({ ok: true, supported: true, applied: true, version: '6.2.0' }),
        onStatusChange: () => () => {},
      },
      lifecycle: { onDispose: () => {} },
    };
    const baseCfg = {
      enabled: true,
      translateStaticUi: true,
      translateThinking: true,
      showThinking: true,
      provider: 'google-translate',
      llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 15000, allowRemoteHttps: false },
      cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 },
      customProviders: [
        { id: 'custom-long', label: longLabel, endpointUrl: 'http://127.0.0.1:11434/api/chat', method: 'POST', bodyTemplate: { text: '{{text}}' }, responsePath: 'text' },
      ],
      canSaveSettings: true,
    };
    const ui = createQuickSettingsUi({
      win,
      doc: win.document,
      translator: {
        getStatus: () => ({ enabled: true, provider: 'google-translate', cacheSize: 0 }),
        getConfigSnapshot: () => ({ ...baseCfg }),
        subscribeStatus: () => () => {},
        saveSettings: async () => ({ ok: true }),
        retranslateNow: () => {},
      },
      hostCapability: createHostCapabilityAdapter(v3Ctx),
    });
    ui.start();
    assert.equal(ui.openModal(), false, 'throwing host openModal must return false without phantom fallback');
    assert.equal(ui.isModalOpen(), false);
    assert.ok(toasts.length >= 1, 'throwing host openModal must surface error toast');

    // settings-page update sequence guard: late initial getStatus() must NOT clobber newer checkUpdate result
    const page = declUi.settingsPages.get('ko-translator.quick-settings');
    page.open();
    const segNode = page.findNode(QUICK_SETTINGS_NODE_IDS.engineSegmented);
    const customOpt = segNode.options.find((o) => o.value === 'custom-long');
    assert.ok(customOpt && customOpt.label.length <= 16, 'long custom provider label must be truncated to <= 16 chars');
    page.triggerAction(QUICK_SETTINGS_ACTION_IDS.checkUpdate);
    await flushMicrotasks(8);
    assert.match(page.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /6\.2\.0/);
    getStatusResolve({ ok: true, supported: true, currentVersion: '6.1.0', latestVersion: '6.1.0', updateAvailable: false });
    await flushMicrotasks(8);
    assert.match(page.findNode(QUICK_SETTINGS_NODE_IDS.updateStatus).text, /6\.2\.0/, 'stale getStatus must not overwrite newer checkUpdate');
    ui.dispose();
  } finally {
    await win.happyDOM.close();
  }
}));

test('storage-port serializes host set/delete queue, guards lastPersistedCacheBytes, and safely skips malformed tuples in getItem', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0144', async () => {
  const hostMap = new Map();
  let releaseFirstSet = null;
  let setCalls = 0;
  const hostStorage = {
    getPersistenceMode: () => 'host-file',
    async has(k) { return hostMap.has(k); },
    async get(k) { return hostMap.get(k); },
    async set(k, v) {
      setCalls += 1;
      if (setCalls === 1) {
        await new Promise((r) => { releaseFirstSet = r; });
      }
      hostMap.set(k, v);
      return true;
    },
    async delete(k) {
      hostMap.delete(k);
      return true;
    },
    async getQuota() {
      return { usedBytes: 1024, maxBytes: 65536, remainingBytes: 64512, keyCount: hostMap.size };
    },
  };

  const port = createStoragePort({ hostStorage });
  await flushMicrotasks(6);

  // Fire set1 (blocked in flight), then immediately removeItem -> serialized queue must execute delete AFTER set1
  port.setItem(STORAGE_KEYS.cache, JSON.stringify({ 'google-translate\u0000A': '가' }));
  await flushMicrotasks(4);
  port.removeItem(STORAGE_KEYS.cache);
  assert.ok(releaseFirstSet, 'first hostStorage.set must be in flight');
  releaseFirstSet();
  await flushMicrotasks(12);
  assert.equal(hostMap.has(STORAGE_KEYS.cache), false, 'delayed set must never resurrect removed durable cache');

  // Malformed entries in setCacheEntries must not crash getItem
  port.setCacheEntries(STORAGE_KEYS.cache, [null, ['only-key'], [123, 'bad'], ['google-translate\u0000ok', '정상']]);
  const raw = port.getItem(STORAGE_KEYS.cache);
  assert.deepEqual(JSON.parse(raw), { 'google-translate\u0000ok': '정상' });
  port.dispose();
}));

test('workbench-ui bounds recursive pattern nesting and ui-localizer prunes lowercase <svg>/<math> without mutation', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0145', () => {
  // 1. Deeply nested recursive workbench pattern does not stack-overflow
  const catalog = createAntigravityDictionaryCatalog();
  const match = createWorkbenchPatternMatcher((s) => catalog.translateSync(s));
  const deepInput = 'Wait for '.repeat(400) + 'Running command';
  const t0 = performance.now();
  const res = match(deepInput);
  assert.ok(performance.now() - t0 < 200, 'bounded pattern matcher must finish quickly without recursion DoS');
  assert.equal(res, null);

  // 2. Lowercase foreign-namespace <svg>/<math> tagName preservation
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const svgText = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
    svgText.textContent = 'File';
    svg.appendChild(svgText);
    const math = doc.createElementNS('http://www.w3.org/1998/Math/MathML', 'math');
    const mi = doc.createElementNS('http://www.w3.org/1998/Math/MathML', 'mi');
    mi.textContent = 'Run';
    math.appendChild(mi);
    const btn = doc.createElement('button');
    btn.textContent = 'Settings';
    doc.body.append(svg, math, btn);

    const localizer = createAntigravityUiLocalizer({ targetDoc: doc, catalog });
    localizer.localizeStaticUiInRoot(doc.body);
    assert.equal(svgText.textContent, 'File', 'lowercase <svg> child must remain untouched');
    assert.equal(mi.textContent, 'Run', 'lowercase <math> child must remain untouched');
    assert.equal(btn.textContent, '설정', 'normal UI button must still localize');
  } finally {
    win.happyDOM.close();
  }
}));

test('fs-safety superscript reserved names & temp cleanup, ERR_MANIFEST_CORRUPT, strict CLI flags, userscript header boundary, and multi-slash USTAR', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0146', async () => {
  // 1. Windows superscript COM/LPT device names rejected
  for (const name of ['COM\u00b9', 'LPT\u00b2.txt', 'COM\u00b3.js']) {
    assert.throws(
      () => assertSafeLocalPath(path.join(os.tmpdir(), name), { label: 'testPath' }),
      /ERR_RELEASE_UNSAFE_PATH/
    );
  }

  // 2. writeRegularFileNoSymlink cleans up temp file on rename failure and preserves original error
  withTempDir('ko-fs-temp-cleanup-', (tmpDir) => {
    const origRename = fs.renameSync;
    fs.renameSync = () => {
      throw new Error('SIMULATED_RENAME_BOOM');
    };
    try {
      assert.throws(
        () => writeRegularFileNoSymlink(tmpDir, 'out.json', '{"ok":true}\n', 'utf8'),
        /SIMULATED_RENAME_BOOM/
      );
    } finally {
      fs.renameSync = origRename;
    }
    const leftovers = fs.readdirSync(tmpDir);
    assert.deepEqual(leftovers, [], 'failed atomic write must leave zero temp files behind');
  });

  // 3. Corrupt manifest JSON throws ERR_MANIFEST_CORRUPT with SyntaxError cause (distinct from missing null)
  withTempDir('ko-corrupt-manifest-', (tmpDir) => {
    const badPath = path.join(tmpDir, 'bad-manifest.json');
    fs.writeFileSync(badPath, '{ corrupt', 'utf8');
    assert.throws(
      () => readRegisteredManifest(badPath),
      (err) => err && err.code === 'ERR_MANIFEST_CORRUPT' && err.cause instanceof SyntaxError
    );
    assert.equal(readRegisteredManifest(path.join(tmpDir, 'does-not-exist.json')), null);
  });

  // 4. Strict host/cli.js unknown and conflicting flags
  await assert.rejects(() => runCli(['--unknown-flag']), /Unsupported CLI arguments/);
  await assert.rejects(() => runCli(['--register', '--unregister']), /Conflicting|Unsupported CLI arguments/);

  // 5. Userscript header boundary ignores literal // ==/UserScript== inside script body
  const manifestObj = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'addon-manifest.v4.json'), 'utf8'));
  const baseUrl = 'https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download';
  const connectLines = (manifestObj.permissions.net.httpsHosts || []).map((h) => `// @connect      ${h}`);
  const headerLines = [
    '// ==UserScript==',
    `// @name         ${manifestObj.displayName}`,
    `// @version      ${manifestObj.version}`,
    `// @updateURL    ${baseUrl}/${manifestObj.pluginId}.meta.js`,
    `// @downloadURL  ${baseUrl}/${manifestObj.pluginId}.user.js`,
    `// @require      ${DEFAULT_HOST_LIB_URL}#sha256=${DEFAULT_HOST_LIB_SHA256}`,
    '// @grant        GM_xmlhttpRequest',
    '// @grant        GM_getValue',
    '// @grant        GM_setValue',
    '// @grant        GM_deleteValue',
    '// @grant        GM_listValues',
    ...connectLines,
    '// ==/UserScript==',
  ];
  const metaContent = headerLines.join('\n') + '\n';
  const userContent = metaContent + "\nconst marker = '// ==/UserScript==';\nconsole.log(marker);\n";
  const verified = verifyUserscriptMetadata({
    metaContent,
    userContent,
    manifest: manifestObj,
    updateBaseUrl: baseUrl,
  });
  assert.equal(verified.ok, true);

  // 6. Multi-slash deep USTAR entry > 100 bytes packs cleanly
  const deepPath = 'antigravity-ko-translator/level-one-segment/level-two-segment/level-three-segment/level-four-segment/file-name.js';
  assert.ok(Buffer.byteLength(deepPath, 'utf8') > 100);
  const tarGz = buildDeterministicTarGz([{ name: deepPath, content: '// ok\n' }]);
  assert.ok(Buffer.isBuffer(tarGz) && tarGz.length > 0);
}));

test('public-text hygiene scanner detects verification IDs, hyphenated rounds, forward-slash Windows paths, internal TLDs, .cjs modules, and doc file:line pointers', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0147', () => {
  const verHits = scanPublicText('Passed VER-0042 audit verification', { kind: 'commit' });
  assert.ok(verHits.some((v) => v.rule === 'internal-audit-id'));

  const hyphenRound = scanPublicText('Added r12-remediation regression checks', { kind: 'commit' });
  assert.ok(hyphenRound.some((v) => v.rule === 'internal-wave-ref'));

  const fwdWin = scanPublicText('See C:/Users/dev/secret/project for logs', { kind: 'doc' });
  assert.ok(fwdWin.some((v) => v.rule === 'local-or-internal-infra'));

  const internalTld = scanPublicText('Fetch from https://nexus.internal/npm', { kind: 'doc' });
  assert.ok(internalTld.some((v) => v.rule === 'local-or-internal-infra'));

  const cjsMod = scanPublicText('Patched secret-redactor.cjs parser check', { kind: 'commit' });
  assert.ok(cjsMod.length > 0);

  const docFileLine = scanPublicText('Bug was in src/core/secret-redactor.js:420', { kind: 'doc' });
  assert.ok(docFileLine.some((v) => v.rule === 'internal-file-line'));
}));
