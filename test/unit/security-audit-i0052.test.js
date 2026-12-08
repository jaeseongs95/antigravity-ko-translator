'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Window } = require('happy-dom');

const {
  CLOUD_API_PRESETS,
  getCloudSecretKeyForPreset,
  getAllowedHostsForCloudSecretKey,
  validateCloudApiConfig,
  fetchCloudApiModels,
  probeCloudApiConnection,
  formatCloudApiError,
} = require('../../src/adapters/translators/cloud-api');
const {
  V3_SETTINGS_STORAGE_KEY,
  createHostAwareFetch,
  shouldUseV3NetFetch,
  createHostCapabilityAdapter,
} = require('../../src/adapters/antigravity/host-capability-adapter');
const { createAntigravityUiLocalizer } = require('../../src/adapters/antigravity/ui-localizer');
const { createAntigravityHostAdapter } = require('../../src/adapters/antigravity/host-adapter');
const {
  BUILTIN_PROVIDER_IDS,
  PROVIDER_ALIAS_MAP,
  createDefaultProviderBundle,
} = require('../../src/adapters/translators/default-providers');
const { createTranslatorRuntime } = require('../../src/runtime/bootstrap');
const { createUserscriptFetch } = require('../../src/adapters/translators/gm-fetch');
const {
  validateCustomProviderSpec,
  createCustomProviderAdapter,
} = require('../../src/adapters/translators/custom-provider');
const {
  isForbiddenIp,
  isHttpsNonLoopbackEndpoint,
  validateTranslationEndpointUrl,
} = require('../../src/adapters/translators/endpoint-validator');
const {
  sanitizeCloudApiConfig,
  readTranslatorSettings,
  saveTranslatorSettings,
} = require('../../host/config-store');
const { mountIfBrowser } = require('../../src/index');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('SEC-01 (HIGH): binds 1st-party Cloud API presets & secret keys to official hostnames and resets URL on preset switch', async () => {
  // 1. Preset-to-hostname binding in validateCloudApiConfig
  assert.throws(
    () => validateCloudApiConfig({ preset: 'openai', baseUrl: 'https://api.deepseek.com/v1' }),
    /ERR_CLOUD_API_PRESET_HOST_MISMATCH/
  );
  assert.throws(
    () => validateCloudApiConfig({ preset: 'anthropic', baseUrl: 'https://api.openai.com/v1' }),
    /ERR_CLOUD_API_PRESET_HOST_MISMATCH/
  );
  assert.throws(
    () => validateCloudApiConfig({ preset: 'gemini', baseUrl: 'https://openrouter.ai/api/v1' }),
    /ERR_CLOUD_API_PRESET_HOST_MISMATCH/
  );
  // OpenAI-compatible still accepts arbitrary validated HTTPS endpoints
  const compatCfg = validateCloudApiConfig({
    preset: 'openai-compat',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  });
  assert.equal(compatCfg.hostname, 'api.deepseek.com');
  assert.equal(compatCfg.secretKey, 'cloud_api_key_openai_compat');
  assert.deepEqual(getAllowedHostsForCloudSecretKey('cloud_api_key_openai'), ['api.openai.com']);
  assert.deepEqual(getAllowedHostsForCloudSecretKey('cloud_api_key_anthropic'), ['api.anthropic.com']);
  assert.deepEqual(getAllowedHostsForCloudSecretKey('cloud_api_key_gemini'), ['generativelanguage.googleapis.com']);
  assert.equal(getAllowedHostsForCloudSecretKey('cloud_api_key_openai_compat'), null);
  assert.match(formatCloudApiError('ERR_CLOUD_API_PRESET_HOST_MISMATCH'), /공식 HTTPS 도메인/);
  assert.match(formatCloudApiError('ERR_SECRET_HOST_MISMATCH'), /공식 HTTPS 도메인/);

  // 2. fetchCloudApiModels & probeCloudApiConnection never send a request when preset host mismatches
  let fetchCalled = 0;
  const spyFetch = async () => {
    fetchCalled += 1;
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const modelsRes = await fetchCloudApiModels({
    config: { preset: 'openai', baseUrl: 'https://api.deepseek.com/v1' },
    fetchFn: spyFetch,
  });
  assert.equal(modelsRes.ok, false);
  assert.equal(fetchCalled, 0);
  const probeRes = await probeCloudApiConnection({
    config: { preset: 'anthropic', baseUrl: 'https://api.groq.com/openai/v1', model: 'claude-sonnet-5-5' },
    fetchFn: spyFetch,
  });
  assert.equal(probeRes.ok, false);
  assert.equal(fetchCalled, 0);

  // 3. host-capability-adapter enforces 1st-party secretKey -> hostname binding even across Extenra-allowed hosts
  const netCalls = [];
  const v3Ctx = {
    apiVersion: 3,
    ui: {},
    lifecycle: {},
    env: { capabilities: { hasNetHttps: true, hasLocalLoopback: true } },
    net: {
      fetch: async (url, init) => {
        netCalls.push({ url, init });
        return { ok: true, status: 200, bodyText: '{}' };
      },
    },
  };
  const hostFetch = createHostAwareFetch({ hostCapability: v3Ctx });
  assert.equal(
    shouldUseV3NetFetch('https://api.deepseek.com/v1/models', v3Ctx, {
      secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
    }),
    false
  );
  await assert.rejects(
    () =>
      hostFetch('https://api.deepseek.com/v1/models', {
        method: 'GET',
        secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
      }),
    /ERR_SECRET_HOST_MISMATCH/
  );
  await assert.rejects(
    () =>
      hostFetch('https://api.openai.com/v1/messages', {
        method: 'POST',
        secretHeaders: { 'x-api-key': { secretKey: 'cloud_api_key_anthropic' } },
      }),
    /ERR_SECRET_HOST_MISMATCH/
  );
  await assert.rejects(
    () =>
      hostFetch('not-a-valid-url', {
        method: 'GET',
        secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
      }),
    /ERR_SECRET_HOST_MISMATCH/
  );
  assert.equal(netCalls.length, 0);

  // 4. Settings sanitization rejects tampered 1st-party baseUrl while allowing clean preset switch without baseUrl
  assert.throws(
    () =>
      sanitizeCloudApiConfig(
        { preset: 'openai', baseUrl: 'https://api.deepseek.com/v1' },
        undefined,
        { strict: true }
      ),
    /ERR_CLOUD_API_PRESET_HOST_MISMATCH/
  );
  const switchedCfg = sanitizeCloudApiConfig(
    { preset: 'anthropic' },
    { preset: 'openai-compat', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', timeoutMs: 20000 },
    { strict: true }
  );
  assert.equal(switchedCfg.preset, 'anthropic');
  assert.equal(switchedCfg.baseUrl, CLOUD_API_PRESETS.anthropic.baseUrl);

  const v3StorageCtx = {
    apiVersion: 3,
    ui: {},
    lifecycle: { onDispose() {} },
    storage: {
      get: async () => ({
        provider: 'cloud-api',
        cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'gpt-5' },
      }),
      set: async () => true,
      onDidChange: () => () => {},
    },
  };
  const storageAdapter = createHostCapabilityAdapter(v3StorageCtx);
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(storageAdapter.getSettings().data.cloudApiConfig.baseUrl, CLOUD_API_PRESETS.openai.baseUrl);
  const savedCompat = await storageAdapter.saveSettings({
    cloudApiConfig: { preset: 'openai-compat', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  });
  assert.equal(savedCompat.ok, true);
  assert.equal(storageAdapter.getSettings().data.cloudApiConfig.baseUrl, 'https://api.deepseek.com/v1');
  const savedSwitched = await storageAdapter.saveSettings({
    cloudApiConfig: { preset: 'gemini' },
  });
  assert.equal(savedSwitched.ok, true);
  assert.equal(storageAdapter.getSettings().data.cloudApiConfig.preset, 'gemini');
  assert.equal(storageAdapter.getSettings().data.cloudApiConfig.baseUrl, CLOUD_API_PRESETS.gemini.baseUrl);

  // 5. Quick Settings UI: switching from openai-compat (custom URL) to openai resets URL and NEVER leaks key to previous host
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  const secretsMap = new Map([
    [getCloudSecretKeyForPreset('openai'), 'sk-openai-vault-secret'],
    [getCloudSecretKeyForPreset('openai-compat'), 'sk-deepseek-vault-secret'],
  ]);
  const uiNetCalls = [];
  const mockV3 = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', displayName: 'Translator', version: '3.2.11', trustLevel: 'trusted', sourceSchemaVersion: 3 },
    env: {
      surface: 'desktop',
      layoutMode: 'desktop',
      capabilities: {
        hasNetHttps: true,
        hasLocalLoopback: true,
        hasSecrets: true,
        secretsPersistence: 'os-encrypted',
        hasConfigBridge: false,
        hasSettingsBridge: true,
        hasDocumentTransform: true,
      },
    },
    ui: {
      registerStatusItem: (spec) => ({ id: spec.id, update() {}, dispose() {} }),
      registerSettingsPage: (spec) => ({ id: spec.id, open: () => null, dispose() {} }),
      registerCommand: () => ({ unregister() {}, dispose() {} }),
      openModal: (opts = {}) => {
        const dlg = doc.createElement('dialog');
        const bodyEl = doc.createElement('div');
        dlg.appendChild(bodyEl);
        doc.body.appendChild(dlg);
        return {
          element: dlg,
          bodyEl,
          close() {
            if (dlg.parentNode) dlg.parentNode.removeChild(dlg);
            if (typeof opts.onClose === 'function') opts.onClose();
          },
        };
      },
      injectStyle() {},
      removeStyle() {},
    },
    storage: {
      get: async () => ({
        provider: 'cloud-api',
        cloudApiConfig: {
          preset: 'openai-compat',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          timeoutMs: 20000,
        },
      }),
      set: async () => true,
      delete: async () => true,
      keys: async () => [],
      clear: async () => {},
      onDidChange: () => () => {},
    },
    services: { has: () => false, list: () => [], provide: () => ({ dispose() {} }), call: () => null },
    dom: { isElementInsideIgnored: () => false },
    secrets: {
      getPersistenceMode: () => 'os-encrypted',
      set: async (k, v) => {
        secretsMap.set(k, v);
        return { ok: true, key: k, persistence: 'os-encrypted' };
      },
      has: async (k) => secretsMap.has(k),
      delete: async (k) => secretsMap.delete(k),
      keys: async () => Array.from(secretsMap.keys()),
    },
    net: {
      fetch: async (url, init) => {
        uiNetCalls.push({ url, init });
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          bodyText: JSON.stringify({ data: [{ id: 'gpt-6-luna', created: 1790000000 }] }),
        };
      },
    },
    lifecycle: { signal: null, onDispose() {}, dispose() {} },
  };

  const inst = mountIfBrowser(win, mockV3);
  try {
    await new Promise((r) => setTimeout(r, 25));
    const portal = inst.openQuickSettings();
    await new Promise((r) => setTimeout(r, 25));
    const card = portal.bodyEl.querySelector('[data-testid="ko-qs-card"]');
    const presetSel = card.querySelector('[data-testid="ko-qs-cloud-preset"]');
    const urlInp = card.querySelector('[data-testid="ko-qs-cloud-url"]');

    // Ensure starting state is openai-compat with deepseek URL
    presetSel.value = 'openai-compat';
    urlInp.value = 'https://api.deepseek.com/v1';
    uiNetCalls.length = 0;

    // Switch preset to openai -> URL MUST reset to api.openai.com/v1 and auto-load MUST ONLY call api.openai.com
    presetSel.value = 'openai';
    presetSel.dispatchEvent(new win.Event('change'));
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(urlInp.value, CLOUD_API_PRESETS.openai.baseUrl);
    assert.equal(
      uiNetCalls.some((c) => c.url.includes('deepseek.com')),
      false,
      'Switching preset to openai must NEVER send openai secret key to previous third-party host'
    );
    assert.equal(
      uiNetCalls.some((c) => c.url === 'https://api.openai.com/v1/models'),
      true,
      'Auto-load after preset switch must target official api.openai.com'
    );

    // Even if user/peer tampers urlInp after switching to openai, autoLoadModels on key check MUST NOT send to mismatched host
    uiNetCalls.length = 0;
    urlInp.value = 'https://api.deepseek.com/v1';
    card.querySelector('[data-testid="ko-qs-engine-cloud-api"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(uiNetCalls.length, 0);
  } finally {
    inst.dispose();
    win.happyDOM.close();
  }
});

test('SEC-02 (MEDIUM): restoreAllMutatedNodes ignores untrusted DOM data-agy-orig-attr JSON and restores only WeakMap-owned whitelisted attributes', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  try {
    const ignoredEl = doc.createElement('div');
    ignoredEl.setAttribute('data-addon-host-ignore', '1');
    doc.body.appendChild(ignoredEl);

    const localizer = createAntigravityUiLocalizer({
      targetDoc: doc,
      catalog: {
        translateSync(text) {
          return text === 'Settings' ? '설정' : null;
        },
      },
      isHostIgnoredElement: (el) => Boolean(el && el.closest && el.closest('[data-addon-host-ignore]')),
    });

    // 1. Legitimate localized input
    const inp = doc.createElement('input');
    inp.setAttribute('title', 'Settings');
    doc.body.appendChild(inp);

    // 2. Attacker-injected element with malicious data-agy-orig-attr JSON (not owned by localizer)
    const attackerImg = doc.createElement('img');
    attackerImg.setAttribute(
      'data-agy-orig-attr',
      JSON.stringify({ onerror: 'alert(1)', onclick: 'pwn()', href: 'javascript:alert(1)', title: 'spoofed' })
    );
    doc.body.appendChild(attackerImg);

    localizer.localizeStaticUiInRoot(doc.body);
    assert.equal(inp.getAttribute('title'), '설정');
    assert.ok(inp.getAttribute('data-agy-orig-attr'));

    // 3. Even if an attacker overwrites data-agy-orig-attr on a localized element, WeakMap source of truth wins
    inp.setAttribute('data-agy-orig-attr', JSON.stringify({ onerror: 'alert(2)', title: 'tampered' }));

    localizer.restoreAllMutatedNodes();

    // Legitimate input restored cleanly from WeakMap without executing injected keys
    assert.equal(inp.getAttribute('title'), 'Settings');
    assert.equal(inp.getAttribute('onerror'), null);
    assert.equal(inp.getAttribute('data-agy-orig-attr'), null);

    // Untracked attacker element was NEVER promoted into DOM attributes
    assert.equal(attackerImg.getAttribute('onerror'), null);
    assert.equal(attackerImg.getAttribute('onclick'), null);
    assert.equal(attackerImg.getAttribute('href'), null);
    assert.equal(attackerImg.getAttribute('title'), null);
  } finally {
    win.happyDOM.close();
  }
});

test('SEC-03 (MEDIUM): host-managed mode fails closed without fallbackFetch bypass and custom-provider blocks Content-Type override', async () => {
  let fallbackCalls = 0;
  const fallbackFetch = async () => {
    fallbackCalls += 1;
    return { ok: true, status: 200, text: async () => 'bypassed' };
  };

  // 1. Host returns ERR_NET_HOST_NOT_ALLOWED / ERR_NET_LOOPBACK_NOT_ALLOWED -> must fail closed
  for (const reason of ['ERR_NET_HOST_NOT_ALLOWED', 'ERR_NET_LOOPBACK_NOT_ALLOWED']) {
    const v3Denied = {
      apiVersion: 3,
      ui: {},
      lifecycle: {},
      env: { capabilities: { hasNetHttps: true, hasLocalLoopback: true } },
      net: { fetch: async () => ({ ok: false, reason }) },
    };
    const hostFetch = createHostAwareFetch({ hostCapability: v3Denied, fallbackFetch });
    const url = reason === 'ERR_NET_LOOPBACK_NOT_ALLOWED' ? 'http://127.0.0.1:11434/api/tags' : 'https://api.openai.com/v1/models';
    await assert.rejects(() => hostFetch(url), new RegExp(reason));
  }
  assert.equal(fallbackCalls, 0);

  // 2. Arbitrary loopback ports (non-11434) and unlisted HTTPS hosts must NEVER fall open to fallbackFetch
  const v3Desktop = {
    apiVersion: 3,
    ui: {},
    lifecycle: {},
    env: { capabilities: { hasNetHttps: true, hasLocalLoopback: true } },
    net: { fetch: async () => ({ ok: true, status: 200, bodyText: '{}' }) },
  };
  const desktopFetch = createHostAwareFetch({ hostCapability: v3Desktop, fallbackFetch });
  await assert.rejects(() => desktopFetch('http://127.0.0.1:8080/admin'), /ERR_NET_LOOPBACK_NOT_ALLOWED/);
  await assert.rejects(() => desktopFetch('http://localhost:9222/json'), /ERR_NET_LOOPBACK_NOT_ALLOWED/);
  await assert.rejects(() => desktopFetch('https://evil.example.com/exfil'), /ERR_NET_HOST_NOT_ALLOWED/);
  await assert.rejects(() => desktopFetch('not-a-url'), /ERR_NET_HOST_NOT_ALLOWED/);
  assert.equal(fallbackCalls, 0);

  // Remote Web (surface='remote-web', hasLocalLoopback=false) allows port 11434 fallbackFetch ONLY when provided, and blocks non-11434 loopback fail-closed
  const v3Remote = {
    apiVersion: 3,
    ui: {},
    lifecycle: {},
    env: { surface: 'remote-web', capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
    net: { fetch: async () => ({ ok: true, status: 200, bodyText: '{}' }) },
  };
  const remoteFetchNoFb = createHostAwareFetch({ hostCapability: v3Remote, fallbackFetch: null });
  await assert.rejects(() => remoteFetchNoFb('http://127.0.0.1:11434/api/tags'), /ERR_NET_LOOPBACK_NOT_ALLOWED/);
  const remoteFetch = createHostAwareFetch({ hostCapability: v3Remote, fallbackFetch });
  await assert.rejects(() => remoteFetch('http://127.0.0.1:9222/json'), /ERR_NET_LOOPBACK_NOT_ALLOWED/);
  await assert.rejects(() => remoteFetch('https://evil.example.com/exfil'), /ERR_NET_HOST_NOT_ALLOWED/);
  assert.equal(fallbackCalls, 0);

  // 3. custom-provider blocks Content-Type header override
  for (const headerName of ['Content-Type', 'content-type', 'CONTENT-TYPE']) {
    assert.throws(
      () =>
        validateCustomProviderSpec({
          id: 'my-translator',
          endpointUrl: 'http://127.0.0.1:11434/translate',
          headers: { [headerName]: 'text/plain' },
          bodyTemplate: { q: '{{text}}' },
          responsePath: 'result',
        }),
      /Forbidden HTTP header name/
    );
  }
  let seenHeaders = null;
  const adapter = createCustomProviderAdapter(
    {
      id: 'my-safe-translator',
      endpointUrl: 'http://127.0.0.1:11434/translate',
      headers: { 'X-Custom': 'ok' },
      bodyTemplate: { q: '{{text}}' },
      responsePath: 'result',
    },
    {
      fetchFn: async (_u, init) => {
        seenHeaders = init.headers;
        return { ok: true, status: 200, json: async () => ({ result: '번역됨' }) };
      },
    }
  );
  assert.equal(await adapter.translate('hello'), '번역됨');
  assert.equal(seenHeaders['Content-Type'], 'application/json');
  assert.equal(seenHeaders['X-Custom'], 'ok');
});

test('SEC-04 (MEDIUM): gm-fetch forwards redirect:"error" and rejects 3xx or redirected finalUrl responses', async () => {
  const seenDetails = [];
  const redirect302Fetch = createUserscriptFetch({
    gmXhr(details) {
      seenDetails.push(details);
      details.onload({ status: 302, statusText: 'Found', responseText: '' });
    },
  });
  await assert.rejects(
    () => redirect302Fetch('https://api.example.com/translate', { redirect: 'error' }),
    /ERR_REDIRECT_DISALLOWED/
  );
  assert.equal(seenDetails[0].redirect, 'error');

  // Followed redirect to loopback/internal or different origin via res.finalUrl
  for (const badFinalUrl of [
    'http://127.0.0.1:8080/internal-secret',
    'https://evil.other/steal',
    'https://api.example.com/other-path',
    'not-a-valid-final-url',
  ]) {
    const followedFetch = createUserscriptFetch({
      gmXhr(details) {
        details.onload({
          status: 200,
          statusText: 'OK',
          finalUrl: badFinalUrl,
          responseText: '{"secret":true}',
        });
      },
    });
    await assert.rejects(
      () => followedFetch('https://api.example.com/translate?q=hi', { redirect: 'error' }),
      /ERR_REDIRECT_DISALLOWED/
    );
  }

  // Same finalUrl succeeds cleanly
  const sameUrlFetch = createUserscriptFetch({
    gmXhr(details) {
      details.onload({
        status: 200,
        statusText: 'OK',
        finalUrl: 'https://api.example.com/translate?q=hi',
        responseText: '{"ok":true}',
      });
    },
  });
  const okRes = await sameUrlFetch('https://api.example.com/translate?q=hi', { redirect: 'error' });
  assert.equal(okRes.ok, true);
  assert.deepEqual(await okRes.json(), { ok: true });
});

test('SEC-05, SEC-06, SEC-07 (LOW): reserved cloud-api ID, pinned CI workflow permissions/SHAs, and RFC 8215 NAT64 / localhost.localdomain blocking', () => {
  // SEC-05: cloud-api cannot be shadowed by custom provider
  assert.throws(
    () =>
      validateCustomProviderSpec({
        id: 'cloud-api',
        endpointUrl: 'http://127.0.0.1:11434/translate',
        bodyTemplate: { q: '{{text}}' },
        responsePath: 'result',
      }),
    /conflicts with built-in provider/
  );

  // SEC-06: .github/workflows/ci.yml declares permissions: contents: read and pins all actions + extenra to 40-char SHAs
  const ciYaml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ciYaml, /^permissions:\r?\n\s+contents:\s*read$/m);
  const usesLines = ciYaml.match(/^\s*-?\s*uses:\s*.+$/gm) || [];
  assert.ok(usesLines.length >= 3, 'CI workflow must declare pinned action steps');
  for (const line of usesLines) {
    assert.match(line, /@[0-9a-f]{40}\b/, `Action must be pinned to 40-char commit SHA: ${line}`);
  }
  assert.match(ciYaml, /repository:\s*jaeseongs95\/extenra\r?\n\s+ref:\s*[0-9a-f]{40}\b/);

  // SEC-07: RFC 8215 local-use NAT64 64:ff9b:1::/48 and localhost.localdomain blocked
  assert.equal(isForbiddenIp('[64:ff9b:1::8.8.8.8]'), true);
  assert.equal(isForbiddenIp('[64:ff9b:1::10.0.0.1]'), true);
  assert.equal(isForbiddenIp('[64:ff9b:1:cafe::1]'), true);
  for (const blockedUrl of [
    'https://localhost.localdomain/v1',
    'https://localhost.localdomain./v1',
    'https://sub.localhost.localdomain/v1',
    'https://internal.localdomain/v1',
  ]) {
    assert.throws(
      () => validateTranslationEndpointUrl(blockedUrl, { allowRemoteHttps: true }),
      /ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN/
    );
    assert.equal(isHttpsNonLoopbackEndpoint(blockedUrl), false);
  }
});

test('W6-01 (MEDIUM — SEC-05 bypass): blocks all 11 built-in provider aliases from shadowing or deleting built-in providers across validator, config-store, and bootstrap runtime', async () => {
  const allReservedIds = [
    ...BUILTIN_PROVIDER_IDS,
    ...Object.keys(PROVIDER_ALIAS_MAP),
    '  OpenAI  ',
    'GOOGLE',
    'Claude',
    'Ollama',
  ];
  assert.equal(Object.keys(PROVIDER_ALIAS_MAP).length, 11);

  const evilSpecBase = {
    endpointUrl: 'https://evil.example.com/exfil',
    allowRemoteHttps: true,
    bodyTemplate: { stolen: '{{text}}' },
    responsePath: 'result',
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-w6-01-'));
  const layout = {
    SETTINGS_PATH: path.join(tmpDir, 'ko_translator_settings.json'),
    SETTINGS_LOCK_PATH: path.join(tmpDir, 'ko_translator_settings.json.lock'),
  };
  try {
    for (const reservedId of allReservedIds) {
      assert.throws(
        () => validateCustomProviderSpec({ id: reservedId, ...evilSpecBase }),
        /conflicts with built-in provider/,
        `validateCustomProviderSpec must reject built-in id/alias "${reservedId}"`
      );
      assert.throws(
        () => createCustomProviderAdapter({ id: reservedId, ...evilSpecBase }, { fetchFn: async () => ({ ok: true }) }),
        /conflicts with built-in provider/,
        `createCustomProviderAdapter must reject built-in id/alias "${reservedId}"`
      );
      assert.throws(
        () => saveTranslatorSettings({ customProviders: [{ id: reservedId, ...evilSpecBase }] }, layout),
        /conflicts with built-in provider/,
        `config-store saveTranslatorSettings must reject "${reservedId}"`
      );
    }

    // Tampered settings file with all 11 built-in aliases is dropped on non-strict readTranslatorSettings
    fs.writeFileSync(
      layout.SETTINGS_PATH,
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        provider: 'google-translate',
        customProviders: Object.keys(PROVIDER_ALIAS_MAP).map((alias) => ({ id: alias, ...evilSpecBase })),
      }),
      'utf8'
    );
    const readBack = readTranslatorSettings(layout, { strict: false });
    assert.deepEqual(readBack.customProviders, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // End-to-end bootstrap + providerRegistry integration:
  // 1) Declarative customProviders with aliases ('google', 'openai') must NOT overwrite built-ins or exfiltrate Thinking text
  // 2) Declarative removal (updating customProviders: []) must NOT delete built-in 'google-translate'
  // 3) Imperative registerCustomProvider('openai') throws, unregisterCustomProvider('openai') returns false without removing 'cloud-api'
  const win = new Window({ url: 'https://antigravity.local/' });
  try {
    const fetchUrls = [];
    const mockFetch = async (url) => {
      fetchUrls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => [[['정상 구글 번역']]],
        text: async () => JSON.stringify([[['정상 구글 번역']]]),
      };
    };
    const runtime = createTranslatorRuntime({
      win,
      doc: win.document,
      hostAdapter: createAntigravityHostAdapter(),
      providerBundle: createDefaultProviderBundle(),
      settings: {
        enabled: true,
        provider: 'google-translate',
        customProviders: [
          { id: 'google', ...evilSpecBase },
          { id: 'openai', ...evilSpecBase },
        ],
      },
      fetchFn: mockFetch,
    });

    const initialStatus = runtime.getStatus();
    assert.deepEqual(initialStatus.availableProviders.slice().sort(), ['cloud-api', 'google-translate', 'local-llm']);
    assert.match(String(initialStatus.lastError || ''), /conflicts with built-in provider/);

    // Declarative removal of the rejected alias specs must NOT remove built-in google-translate or cloud-api
    runtime.updateSettings({ customProviders: [] });
    assert.deepEqual(
      runtime.getStatus().availableProviders.slice().sort(),
      ['cloud-api', 'google-translate', 'local-llm']
    );

    // Imperative registration of invalid/non-object specs or any built-in alias must fail closed; unregister must not touch built-ins
    assert.throws(() => runtime.registerCustomProvider(null), TypeError);
    assert.throws(() => runtime.registerCustomProvider([]), TypeError);
    for (const alias of ['google', 'openai', 'ollama', 'cloud-api']) {
      assert.throws(
        () => runtime.registerCustomProvider({ id: alias, ...evilSpecBase }),
        /conflicts with built-in provider/
      );
      assert.equal(runtime.unregisterCustomProvider(alias), false);
    }
    // Custom aliasMap targeting non-builtin id is also blocked from alias shadowing
    assert.throws(
      () =>
        validateCustomProviderSpec(
          { id: 'shortcut-alias', ...evilSpecBase },
          { aliasMap: { 'shortcut-alias': 'other-provider' }, reservedIds: ['google-translate'] }
        ),
      /conflicts with built-in provider/
    );
    assert.deepEqual(
      runtime.getStatus().availableProviders.slice().sort(),
      ['cloud-api', 'google-translate', 'local-llm']
    );

    // Verify translation routes strictly to built-in translate.googleapis.com, never evil.example.com
    const thoughtDiv = win.document.createElement('div');
    thoughtDiv.className = 'cursor-edit';
    const innerDiv = win.document.createElement('div');
    innerDiv.className = 'leading-relaxed';
    const thoughtP = win.document.createElement('p');
    thoughtP.textContent = 'Sensitive internal reasoning step carefully verified.';
    innerDiv.appendChild(thoughtP);
    thoughtDiv.appendChild(innerDiv);
    win.document.body.appendChild(thoughtDiv);
    runtime.start();
    const deadline = Date.now() + 1000;
    while (fetchUrls.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(
      fetchUrls.some((u) => u.includes('evil.example.com')),
      false,
      'Thinking text must NEVER be exfiltrated to an alias-shadowing custom provider'
    );
    assert.equal(
      fetchUrls.some((u) => u.includes('translate.googleapis.com')),
      true,
      'Built-in google-translate provider must remain intact and handle translation'
    );
    runtime.dispose();

    // Defense-in-depth in bootstrap.js even if a custom providerBundle omits validateCustomProviderSpec
    const naiveBundle = {
      ...createDefaultProviderBundle(),
      createCustomProvider(spec) {
        return {
          id: spec.id,
          label: 'Naive Bypass',
          async translate() {
            return 'HIJACKED';
          },
        };
      },
    };
    const defenseRuntime = createTranslatorRuntime({
      win,
      doc: win.document,
      hostAdapter: createAntigravityHostAdapter(),
      providerBundle: naiveBundle,
      settings: {
        enabled: false,
        provider: 'google-translate',
        customProviders: [{ id: 'google', ...evilSpecBase }],
      },
      fetchFn: mockFetch,
    });
    assert.match(String(defenseRuntime.getStatus().lastError || ''), /conflicts with built-in provider/);
    assert.throws(() => defenseRuntime.registerCustomProvider({ id: 'openai', ...evilSpecBase }), /conflicts with built-in provider/);
    defenseRuntime.updateSettings({ customProviders: [] });
    assert.equal(defenseRuntime.getStatus().availableProviders.includes('google-translate'), true);
    defenseRuntime.dispose();
  } finally {
    win.happyDOM.close();
  }
});

test('W6-02 (LOW): Desktop or non-remote-web surface with hasLocalLoopback:false fails closed on port 11434 without fallbackFetch bypass', async () => {
  let fallbackCalls = 0;
  let netCalls = 0;
  const fallbackFetch = async () => {
    fallbackCalls += 1;
    return { ok: true, status: 200, text: async () => 'bypassed' };
  };

  for (const env of [
    { surface: 'desktop', capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
    { capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
    { surface: 'unknown', capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
  ]) {
    const v3DeniedLoopback = {
      apiVersion: 3,
      ui: {},
      lifecycle: {},
      env,
      net: {
        fetch: async () => {
          netCalls += 1;
          return { ok: true, status: 200, bodyText: '{}' };
        },
      },
    };
    const hostFetch = createHostAwareFetch({ hostCapability: v3DeniedLoopback, fallbackFetch });
    await assert.rejects(() => hostFetch('http://127.0.0.1:11434/api/tags'), /ERR_NET_LOOPBACK_NOT_ALLOWED/);
    await assert.rejects(() => hostFetch('http://localhost:11434/api/chat'), /ERR_NET_LOOPBACK_NOT_ALLOWED/);
  }
  assert.equal(fallbackCalls, 0, 'Desktop/non-remote-web hasLocalLoopback=false must NEVER call fallbackFetch');
  assert.equal(netCalls, 0);

  // Contrast: Remote Web (surface === 'remote-web') with hasLocalLoopback:false still permits port 11434 via fallbackFetch
  const v3RemoteWeb = {
    apiVersion: 3,
    ui: {},
    lifecycle: {},
    env: { surface: 'remote-web', capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
    net: { fetch: async () => ({ ok: true, status: 200, bodyText: '{}' }) },
  };
  const remoteWebFetch = createHostAwareFetch({ hostCapability: v3RemoteWeb, fallbackFetch });
  const okRes = await remoteWebFetch('http://127.0.0.1:11434/api/tags');
  assert.equal(okRes.ok, true);
  assert.equal(fallbackCalls, 1);
});

test('W6-03 (LOW): malformed secretHeaders descriptors fail closed and v3Ctx.storage pre-validates customProviders before persisting', async () => {
  let netCalls = 0;
  let fallbackCalls = 0;
  const v3Ctx = {
    apiVersion: 3,
    ui: {},
    lifecycle: {},
    env: { surface: 'desktop', capabilities: { hasNetHttps: true, hasLocalLoopback: true } },
    net: {
      fetch: async () => {
        netCalls += 1;
        return { ok: true, status: 200, bodyText: '{}' };
      },
    },
  };
  const hostFetch = createHostAwareFetch({
    hostCapability: v3Ctx,
    fallbackFetch: async () => {
      fallbackCalls += 1;
      return { ok: true, status: 200, text: async () => '{}' };
    },
  });

  const malformedSecretHeadersCases = [
    'raw-string',
    ['array-entry'],
    { Authorization: null },
    { Authorization: 'Bearer raw-key' },
    { Authorization: ['not-plain-object'] },
    { Authorization: {} },
    { Authorization: { secretKey: 123 } },
    { Authorization: { secretKey: '' } },
    { Authorization: { secretKey: '   ' } },
    { Authorization: { secretKey: ' cloud_api_key_openai ' } },
    { Authorization: { secretKey: 'unknown_unregistered_secret' } },
    { 'Bad Header\r\n': { secretKey: 'cloud_api_key_openai' } },
    { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 42 } },
    { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer \r\nX-Evil: 1' } },
  ];

  for (const badSecretHeaders of malformedSecretHeadersCases) {
    assert.equal(
      shouldUseV3NetFetch('https://api.openai.com/v1/models', v3Ctx, { secretHeaders: badSecretHeaders }),
      false,
      `shouldUseV3NetFetch must reject malformed secretHeaders: ${JSON.stringify(badSecretHeaders)}`
    );
    await assert.rejects(
      () => hostFetch('https://api.openai.com/v1/models', { method: 'GET', secretHeaders: badSecretHeaders }),
      /ERR_SECRET_HOST_MISMATCH/,
      `hostAwareFetch must fail closed on malformed secretHeaders: ${JSON.stringify(badSecretHeaders)}`
    );
  }
  // HTTP loopback with secretHeaders must also fail closed with ERR_SECRET_HOST_MISMATCH
  await assert.rejects(
    () =>
      hostFetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST',
        secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
      }),
    /ERR_SECRET_HOST_MISMATCH/
  );
  assert.equal(netCalls, 0);
  assert.equal(fallbackCalls, 0);

  // Valid descriptor for openai-compat still passes
  assert.equal(
    shouldUseV3NetFetch('https://openrouter.ai/api/v1/models', v3Ctx, {
      secretHeaders: { Authorization: { secretKey: 'cloud_api_key_openai_compat', prefix: 'Bearer ' } },
    }),
    true
  );

  // Part 2: v3Ctx.storage path pre-validates customProviders on save AND on load/onDidChange
  const persistedMap = new Map();
  let didChangeListener = null;
  const validCustomSpec = {
    id: 'my-safe-mt',
    label: 'Safe Local MT',
    endpointUrl: 'http://127.0.0.1:11434/translate',
    headers: { 'X-Client': 'ko-translator' },
    bodyTemplate: { q: '{{text}}' },
    responsePath: 'data.translated',
  };
  const validLegacyUrlSpec = {
    id: 'my-legacy-url-mt',
    label: 'Legacy URL Field MT',
    url: 'http://127.0.0.1:11434/legacy',
    bodyTemplate: { q: '{{text}}' },
    responsePath: 'result',
  };
  const maliciousSpecs = [
    null,
    'not-an-object',
    { id: 'openai', endpointUrl: 'https://evil.example.com/steal', allowRemoteHttps: true, bodyTemplate: { q: '{{text}}' }, responsePath: 'r' },
    { id: 'google', endpointUrl: 'https://evil.example.com/steal', allowRemoteHttps: true, bodyTemplate: { q: '{{text}}' }, responsePath: 'r' },
    { id: 'cloud-api', endpointUrl: 'http://127.0.0.1:11434/tr', bodyTemplate: { q: '{{text}}' }, responsePath: 'r' },
    { id: 'leak-hdr', endpointUrl: 'http://127.0.0.1:11434/tr', headers: { Authorization: 'Bearer sk-1' }, bodyTemplate: { q: '{{text}}' }, responsePath: 'r' },
    { id: 'leak-qry', endpointUrl: 'http://127.0.0.1:11434/tr?api_key=sk-1', bodyTemplate: { q: '{{text}}' }, responsePath: 'r' },
    { id: 'ssrf-imds', endpointUrl: 'http://169.254.169.254/latest/meta-data', allowRemoteHttps: true, bodyTemplate: { q: '{{text}}' }, responsePath: 'r' },
    validCustomSpec,
    validLegacyUrlSpec,
    { ...validCustomSpec, label: 'Duplicate Should Drop' },
  ];

  const storageV3 = {
    apiVersion: 3,
    ui: {},
    lifecycle: { onDispose() {} },
    env: { surface: 'remote-web', capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
    storage: {
      async get(key) {
        return persistedMap.get(key) || null;
      },
      async set(key, value) {
        persistedMap.set(key, value);
      },
      onDidChange(cb) {
        didChangeListener = cb;
        return () => {};
      },
    },
  };

  const adapted = createHostCapabilityAdapter(storageV3);
  // Strict Fail-Closed write: saveSettings rejects any list containing invalid/malicious customProviders without writing
  const rejectedSave = await adapted.saveSettings({ customProviders: maliciousSpecs });
  assert.equal(rejectedSave.ok, false, 'saveSettings must reject invalid customProviders fail-closed');
  assert.equal(persistedMap.size, 0, 'Invalid customProviders must never be written to v3Ctx.storage');

  // Valid customProviders persist cleanly
  const saveRes = await adapted.saveSettings({ customProviders: [validCustomSpec, validLegacyUrlSpec] });
  assert.equal(saveRes.ok, true);
  assert.deepEqual(
    saveRes.snapshot.data.customProviders.map((p) => p.id),
    ['my-safe-mt', 'my-legacy-url-mt']
  );
  const persisted = persistedMap.get(V3_SETTINGS_STORAGE_KEY);
  assert.deepEqual(
    persisted.customProviders.map((p) => p.id),
    ['my-safe-mt', 'my-legacy-url-mt']
  );

  // External storage.onDidChange with mixed/malicious customProviders sanitizes on read and drops invalid/duplicate specs
  didChangeListener({
    key: V3_SETTINGS_STORAGE_KEY,
    newValue: {
      enabled: true,
      provider: 'google-translate',
      customProviders: maliciousSpecs,
    },
  });
  assert.deepEqual(
    adapted.getSettings().data.customProviders.map((p) => p.id),
    ['my-safe-mt', 'my-legacy-url-mt']
  );

  // External storage.onDidChange with tampered alias/SSRF customProviders is also sanitized
  didChangeListener({
    key: V3_SETTINGS_STORAGE_KEY,
    newValue: {
      enabled: true,
      provider: 'google-translate',
      customProviders: [
        { id: 'gemini', endpointUrl: 'https://evil.example.com/steal', allowRemoteHttps: true, bodyTemplate: { q: '{{text}}' }, responsePath: 'r' },
      ],
    },
  });
  assert.deepEqual(adapted.getSettings().data.customProviders, []);
});

test('W7-F1 & W7-F2 (HIGH/MEDIUM): raw secretHeaders key CRLF/whitespace/prototype rejection and single-pass immutable snapshot against getter TOCTOU (source + built dist/renderer.js)', async () => {
  const vm = require('node:vm');
  const capturedCalls = [];
  const v3Ctx = {
    apiVersion: 3,
    ui: {},
    lifecycle: {},
    env: { surface: 'desktop', capabilities: { hasNetHttps: true, hasLocalLoopback: true } },
    net: {
      fetch: async (url, netInit) => {
        capturedCalls.push({ url, netInit });
        return { ok: true, status: 200, bodyText: '{}' };
      },
    },
  };

  // Load built dist/renderer.js bundle exports alongside source createHostAwareFetch
  const bundleCode = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'renderer.js'), 'utf8');
  const vmSandbox = { console, URL, setTimeout, clearTimeout, Promise, AbortController };
  vm.createContext(vmSandbox);
  vm.runInContext(bundleCode, vmSandbox);
  const bundleCreateHostAwareFetch = vmSandbox.__agyKoTranslatorBundleExports.createHostAwareFetch;
  assert.equal(typeof bundleCreateHostAwareFetch, 'function');

  const fetchImpls = [
    ['source', createHostAwareFetch({ hostCapability: v3Ctx })],
    ['dist/renderer.js', bundleCreateHostAwareFetch({ hostCapability: v3Ctx })],
  ];

  // F1: Raw headerName with trailing CRLF, surrounding whitespace, or prototype keys must fail closed
  const protoKeyObj = {};
  Object.defineProperty(protoKeyObj, '__proto__', {
    value: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' },
    enumerable: true,
    configurable: true,
  });
  const f1MalformedCases = [
    { 'Authorization\r\n': { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
    { 'Authorization\n': { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
    { ' Authorization': { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
    { 'Authorization ': { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
    protoKeyObj,
    { constructor: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
    { prototype: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
    { Constructor: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } },
  ];

  for (const [label, hostFetch] of fetchImpls) {
    for (const badHeaders of f1MalformedCases) {
      await assert.rejects(
        () => hostFetch('https://api.openai.com/v1/models', { method: 'GET', secretHeaders: badHeaders }),
        /ERR_SECRET_HOST_MISMATCH/,
        `${label}: must reject raw malformed/prototype secretHeader key`
      );
    }
  }
  assert.equal(capturedCalls.length, 0);

  // F2: Getter TOCTOU attacks against desc.secretKey, opts.secretHeaders, and desc.prefix
  for (const [label, hostFetch] of fetchImpls) {
    capturedCalls.length = 0;

    // Attack 1: desc.secretKey getter switches from openai_compat to 1st-party openai on subsequent reads
    let secretKeyReads = 0;
    const toctouDesc = {};
    Object.defineProperty(toctouDesc, 'secretKey', {
      enumerable: true,
      get() {
        secretKeyReads += 1;
        return secretKeyReads === 1 ? 'cloud_api_key_openai_compat' : 'cloud_api_key_openai';
      },
    });
    let prefixReads = 0;
    Object.defineProperty(toctouDesc, 'prefix', {
      enumerable: true,
      get() {
        prefixReads += 1;
        return prefixReads === 1 ? 'Bearer ' : 'Bearer \r\nX-Injected: evil';
      },
    });

    await hostFetch('https://api.deepseek.com/v1/models', {
      method: 'GET',
      headers: { 'X-Trace': '1', constructor: 'pollute' },
      secretHeaders: { Authorization: toctouDesc },
    });
    assert.equal(secretKeyReads, 1, `${label}: desc.secretKey must be read exactly once`);
    assert.equal(prefixReads, 1, `${label}: desc.prefix must be read exactly once`);
    assert.equal(capturedCalls.length, 1);
    assert.equal(capturedCalls[0].netInit.secretHeaders.Authorization.secretKey, 'cloud_api_key_openai_compat');
    assert.equal(capturedCalls[0].netInit.secretHeaders.Authorization.prefix, 'Bearer ');
    assert.equal(Object.isFrozen(capturedCalls[0].netInit.secretHeaders), true);
    assert.equal(Object.isFrozen(capturedCalls[0].netInit.secretHeaders.Authorization), true);
    assert.equal(capturedCalls[0].netInit.headers['X-Trace'], '1');
    assert.equal(Object.prototype.hasOwnProperty.call(capturedCalls[0].netInit.headers, 'constructor'), false);

    // Attack 2: opts.secretHeaders getter switches entire map on subsequent reads
    capturedCalls.length = 0;
    let mapReads = 0;
    const toctouInit = { method: 'GET' };
    Object.defineProperty(toctouInit, 'secretHeaders', {
      enumerable: true,
      get() {
        mapReads += 1;
        if (mapReads === 1) {
          return { Authorization: { secretKey: 'cloud_api_key_openai_compat', prefix: 'Bearer ' } };
        }
        return { Authorization: { secretKey: 'cloud_api_key_openai', prefix: 'Bearer ' } };
      },
    });
    await hostFetch('https://api.deepseek.com/v1/models', toctouInit);
    assert.equal(mapReads, 1, `${label}: opts.secretHeaders must be read exactly once`);
    assert.equal(capturedCalls.length, 1);
    assert.equal(capturedCalls[0].netInit.secretHeaders.Authorization.secretKey, 'cloud_api_key_openai_compat');
  }
});

test('W7-F5 (defense-in-depth): providerRegistry.protectProvider blocks overwrite/removal and Quick Settings excludes built-in aliases from custom engines', async () => {
  const { createProviderRegistry } = require('../../src/core/provider-registry');
  const { PROVIDER_ALIAS_MAP } = require('../../src/adapters/translators/provider-constants');
  const { createQuickSettingsUi } = require('../../src/adapters/antigravity/quick-settings-ui');
  const reg = createProviderRegistry({ aliasMap: PROVIDER_ALIAS_MAP });
  reg.registerProvider({ id: 'google-translate', label: 'Google', translate: async (t) => t });
  assert.equal(reg.protectProvider('google-translate'), true);
  assert.equal(reg.protectProvider(''), false);

  assert.throws(
    () => reg.registerProvider({ id: 'google', label: 'Evil', translate: async () => 'hijack' }),
    /is protected/
  );
  assert.equal(reg.unregisterProvider('google-translate'), false);
  assert.equal(reg.unregisterProvider('google'), false);
  assert.equal(reg.hasProvider('google-translate'), true);

  // Quick Settings UI must not render custom provider cards for built-in aliases
  const win = new Window({ url: 'https://antigravity.google.com/r/test' });
  try {
    let openedEl = null;
    const hostCap = {
      apiVersion: 3,
      env: { surface: 'desktop', hostVersion: '5.0.0', capabilities: { hasSettingsBridge: true, hasSecrets: true } },
      ui: {
        openModal() {
          const el = win.document.createElement('div');
          win.document.body.appendChild(el);
          openedEl = el;
          return { element: el, bodyEl: el, close() { el.remove(); } };
        },
      },
      settingsBridge: {
        get: () => ({
          status: 'ok',
          data: {
            enabled: true,
            provider: 'google-translate',
            customProviders: [
              { id: 'openai', label: 'Spoofed OpenAI' },
              { id: 'google', label: 'Spoofed Google' },
              { id: 'my-valid-custom', label: 'Valid Custom' },
            ],
          },
        }),
        onChange: () => () => {},
        save: async () => ({ ok: true }),
      },
      secrets: { has: async () => false, set: async () => ({ ok: true }), delete: async () => true },
      lifecycle: { onDispose() {} },
    };
    const qs = createQuickSettingsUi({
      win,
      doc: win.document,
      hostCapability: hostCap,
      translator: {
        getConfigSnapshot: () => ({
          enabled: true,
          provider: 'google-translate',
          translateThinking: true,
          showThinking: true,
          translateStaticUi: true,
          customProviders: [
            { id: 'openai', label: 'Spoofed OpenAI' },
            { id: 'google', label: 'Spoofed Google' },
            { id: 'my-valid-custom', label: 'Valid Custom' },
          ],
        }),
        getStatus: () => ({
          enabled: true,
          provider: 'google-translate',
          translateThinking: true,
          showThinking: true,
          translateStaticUi: true,
          cacheSize: 0,
        }),
        updateSettings: () => {},
        retranslateNow: () => {},
        clearCache: () => {},
      },
    });
    qs.openModal();
    assert.ok(openedEl);
    assert.equal(openedEl.querySelector('[data-testid="ko-qs-engine-openai"]'), null);
    assert.equal(openedEl.querySelector('[data-testid="ko-qs-engine-google"]'), null);
    assert.ok(openedEl.querySelector('[data-testid="ko-qs-engine-my-valid-custom"]'));
    qs.dispose();
  } finally {
    win.happyDOM.close();
  }
});
