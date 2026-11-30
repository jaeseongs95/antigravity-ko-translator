'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
  createHostAwareFetch,
  shouldUseV3NetFetch,
  createHostCapabilityAdapter,
} = require('../../src/adapters/antigravity/host-capability-adapter');
const { createAntigravityUiLocalizer } = require('../../src/adapters/antigravity/ui-localizer');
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
const { sanitizeCloudApiConfig } = require('../../host/config-store');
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
    meta: { pluginId: 'ko-thought-translator', displayName: 'Translator', version: '3.2.10', trustLevel: 'trusted', sourceSchemaVersion: 3 },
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

  // Remote Web (hasLocalLoopback=false) still blocks arbitrary non-11434 loopback ports fail-closed
  const v3Remote = {
    apiVersion: 3,
    ui: {},
    lifecycle: {},
    env: { capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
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
      /Forbidden local\/internal hostname/
    );
    assert.equal(isHttpsNonLoopbackEndpoint(blockedUrl), false);
  }
});
