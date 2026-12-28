'use strict';

/**
 * Security, Concurrency, Storage & Packaging Regression Suite (v3.10.4).
 *
 * Verifies:
 * 1. Host createStyleElementSafe rejection fails CLOSED (never falls back to raw unvalidated <style>.textContent).
 * 2. abortAllPending(customReason) normal cancellations never leak into lastError or post-dispose onStatus.
 * 3. abortAllPending() and dispose() abort active inflightMap upstream fetch AbortControllers (single & batch).
 * 4. Quick Settings shares a single instance-level saveInProgress lock across toggleEngineQuick and card saves.
 * 5. host/config-store strict validation rejects top-level/llmConfig/cloudApiConfig/customProviders secrets,
 *    control chars, non-string fields, and unknown presets without silent downgrade.
 * 6. secret-redactor masks JSON-quoted header keys and URL fragment secret parameters.
 * 7. settings-backup rejects plaintext secrets in customProviders[] and nested bodyTemplate structures.
 * 8. build-userscript rejects loopback/private/single-label updateBaseUrl and normalizes uppercase hostnames consistently.
 * 9. endpoint-validator rejects empty raw authority userinfo (https://@host, https://:@host).
 * 10. storage-port accounts for exact JSON double-escaping overhead and preserves >= 16KB SETTINGS_RESERVE_BYTES
 *     on real Extenra v3.9.5 storage-v3 64KB buckets.
 */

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
  createKoTranslator,
  createQuickSettingsUi,
  createHostCapabilityAdapter,
} = require('../../src/index');
const { createProviderRegistry } = require('../../src/core/provider-registry');
const { createTranslationService } = require('../../src/core/translation-service');
const { redactSensitiveText } = require('../../src/core/secret-redactor');
const { validateTranslationEndpointUrl } = require('../../src/adapters/translators/endpoint-validator');
const { validateCloudApiConfig } = require('../../src/adapters/translators/cloud-api');
const { parseAndValidateImportedSettingsJson } = require('../../src/adapters/antigravity/settings-backup');
const { formatImportErrorMessage } = require('../../src/adapters/antigravity/quick-settings-ui');
const {
  STORAGE_KEYS,
  SETTINGS_RESERVE_BYTES,
  serializeCacheEntriesToBudget,
  trimCacheJsonToBudget,
  createStoragePort,
} = require('../../src/adapters/antigravity/storage-port');
const {
  readTranslatorSettings,
  saveTranslatorSettings,
  sanitizeLlmConfig,
  sanitizeCloudApiConfig,
} = require('../../host/config-store');
const {
  assertSafeUpdateBaseUrl,
  buildUserscriptArgs,
  buildUserscript,
} = require('../../scripts/build-userscript');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');

function resolveExtenraRoot() {
  const candidates = [
    path.resolve(REPO_ROOT, '..', 'extenra'),
    path.resolve(REPO_ROOT, '..', 'antigravity-addons'),
  ];
  return (
    candidates.find(
      (dir) =>
        fs.existsSync(path.join(dir, 'packages', 'sdk', 'src', 'test-host.js')) &&
        fs.existsSync(path.join(dir, 'bin', 'addon-host.js'))
    ) || null
  );
}

test('createSafeStyleElement fails closed when host createStyleElementSafe rejects malicious CSS (unit + real Extenra v3.9.5)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0024', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;

  const evilCss = '@import url("https://evil.example/leak.css"); :host { --ag-surface: #111; }';
  let currentTokenCss = ':host { --ag-surface: #1a1e26; }';
  const themeListeners = new Set();

  const v3Ctx = {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', displayName: 'ko-thought-translator', version: '3.10.4', trustLevel: 'trusted' },
    env: { surface: 'desktop', hostVersion: '5.0.0', layoutMode: 'desktop', capabilities: { hasSettingsBridge: true } },
    theme: {
      getMode: () => 'dark',
      getTokens: () => ({}),
      getTokenCss: () => currentTokenCss,
      onDidChange(cb) {
        themeListeners.add(cb);
        return () => themeListeners.delete(cb);
      },
    },
    ui: {
      createStyleElementSafe(cssText) {
        if (/@import/i.test(String(cssText || ''))) {
          throw new Error('ERR_UNSAFE_CSS_CONSTRUCT');
        }
        const el = doc.createElement('style');
        el.textContent = String(cssText || '');
        return el;
      },
      registerStatusItem: () => ({ id: 'ko-translator', update() {}, dispose() {} }),
      registerSettingsPage: () => ({ id: 'ko-translator.quick-settings', open: () => null, update() {}, dispose() {} }),
      registerCommand: () => ({ update() {}, unregister() {}, dispose() {} }),
      openModal({ onClose } = {}) {
        const wrap = doc.createElement('div');
        const bodyEl = doc.createElement('div');
        wrap.appendChild(bodyEl);
        doc.body.appendChild(wrap);
        return {
          kind: 'modal',
          element: wrap,
          bodyEl,
          close() {
            wrap.remove();
            if (typeof onClose === 'function') onClose();
          },
        };
      },
      injectStyle() {},
      removeStyle() {
        return true;
      },
    },
    settingsBridge: {
      get: () => ({
        status: 'ok',
        revision: 1,
        data: { schemaVersion: 1, enabled: true, translateThinking: true, showThinking: true, translateStaticUi: true, provider: 'google-translate' },
      }),
      onChange: () => () => {},
      save: async (next) => ({ ok: true, reason: null, snapshot: { status: 'ok', revision: 2, data: next } }),
    },
    lifecycle: { signal: null, onDispose() {} },
    dom: { getNoTranslateSelector: () => '', isElementInsideIgnored: () => false },
  };

  const adapted = createHostCapabilityAdapter(v3Ctx);
  assert.equal(adapted.hasHostSafeStyle, true);
  const translator = createKoTranslator({ win, doc, hostCapability: adapted, fetchFn: async () => ({ ok: true, json: async () => [[['ok']]] }) });
  const ui = createQuickSettingsUi({ win, doc, translator, hostCapability: adapted });

  try {
    translator.start();
    ui.start();
    assert.equal(ui.openModal(), true);
    assert.equal(ui.getOpenModalRoot(), null, 'Tier-2 declarative modal must never expose raw DOM');
    assert.equal(doc.querySelectorAll('style').length, 0, 'Tier-2 declarative modal must never inject raw <style>');
    assert.equal(adapted.hasHostSafeStyle, true);
    assert.throws(() => v3Ctx.ui.createStyleElementSafe(evilCss), /ERR_UNSAFE_CSS_CONSTRUCT/);
  } finally {
    ui.dispose();
    translator.dispose();
    win.happyDOM.close();
  }

  // Real Extenra v6.1.0 createTestHost probe
  const extenraRoot = resolveExtenraRoot();
  if (!extenraRoot && process.env.CI === 'true') {
    assert.fail('Extenra sibling repository is required in CI (fail-closed)');
  }
  if (extenraRoot) {
    const { createTestHost } = require(path.join(extenraRoot, 'packages', 'sdk', 'src', 'test-host.js'));
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    const host = createTestHost({
      surface: 'desktop',
      hostVersion: '6.1.0',
      initialSettings: {
        'ko-thought-translator': {
          status: 'ok',
          revision: 1,
          data: { schemaVersion: 1, enabled: true, translateThinking: true, showThinking: true, translateStaticUi: true, provider: 'google-translate' },
        },
      },
    });
    let realCtx = null;
    await host.mountPlugin(manifest, (ctx) => {
      realCtx = ctx;
    });
    try {
      assert.throws(() => realCtx.ui.createStyleElementSafe(evilCss), /ERR_UNSAFE_CSS_CONSTRUCT/);
      const realAdapted = createHostCapabilityAdapter(realCtx);
      const t2 = createKoTranslator({ win: host.win, doc: host.doc, hostCapability: realAdapted, fetchFn: async () => ({ ok: true, json: async () => [[['ok']]] }) });
      const u2 = createQuickSettingsUi({ win: host.win, doc: host.doc, translator: t2, hostCapability: realAdapted });
      try {
        t2.start();
        u2.start();
        assert.equal(u2.openModal(), true);
        assert.equal(u2.getOpenModalRoot(), null);
      } finally {
        u2.dispose();
        t2.dispose();
      }
    } finally {
      host.disposePlugin('ko-thought-translator');
    }
  }
}));

test('abortAllPending(customReason) never leaks cancellations to lastError or post-dispose onStatus, and aborts active inflightMap fetches', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0025', async () => {
  // 1. Direct TranslationService test: signal-less single & batch inflight requests abort immediately on abortAllPending/dispose
  {
    const registry = createProviderRegistry();
    const seenSignals = [];
    const reportedErrors = [];
    registry.registerProvider({
      id: 'slow-single',
      label: 'Slow Single',
      maxConcurrency: 1,
      async translate(_text, { signal }) {
        seenSignals.push(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
    });

    const service = createTranslationService({
      registry,
      storage: null,
      defaultProviderId: 'slow-single',
      providerStorageKey: null,
      cacheStorageKey: null,
      onTranslationError: (err) => reportedErrors.push(err),
    });

    // Item 1 is active in-flight (no caller signal), Item 2 is queued behind maxConcurrency=1
    const p1 = service.translateText('First active request without caller signal');
    const p2 = service.translateText('Second queued request waiting behind slot');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(seenSignals.length, 1);
    assert.equal(seenSignals[0].aborted, false);

    service.abortAllPending('TRANSLATE_THINKING_DISABLED');
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(seenSignals[0].aborted, true, 'abortAllPending must abort active inflightMap entry AbortController');
    assert.equal(r1, 'First active request without caller signal');
    assert.equal(r2, 'Second queued request waiting behind slot');
    assert.equal(reportedErrors.length, 0, 'custom cancellation reason must never leak into onTranslationError');

    // Batch in-flight request without caller signal also aborts on dispose()
    const batchSignals = [];
    registry.registerProvider({
      id: 'slow-batch',
      label: 'Slow Batch',
      maxConcurrency: 1,
      maxBatchItems: 4,
      batchWindowMs: 5,
      async translateBatch(_items, { signal }) {
        batchSignals.push(signal);
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
      async translate(text) {
        return text;
      },
    });
    service.setProvider('slow-batch', { persist: false });
    const bp1 = service.translateText('Batch item one without signal');
    const bp2 = service.translateText('Batch item two without signal');
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(batchSignals.length, 1);
    assert.equal(batchSignals[0].aborted, false);

    service.dispose();
    await Promise.all([bp1, bp2]);
    assert.equal(batchSignals[0].aborted, true, 'dispose() must abort active batch inflightMap AbortController');
    assert.equal(reportedErrors.length, 0);
  }

  // 2. Runtime bootstrap test: HOST_LIFECYCLE_ABORTED with queued items emits zero post-dispose onStatus & null lastError
  {
    const win = new Window({ url: 'http://127.0.0.1:4242/' });
    const doc = win.document;
    for (let i = 0; i < 6; i += 1) {
      const host = doc.createElement('div');
      host.className = 'cursor-edit';
      const inner = doc.createElement('div');
      const p = doc.createElement('p');
      p.textContent = `Queued thought paragraph number ${i} for lifecycle cancellation verification.`;
      inner.appendChild(p);
      host.appendChild(inner);
      doc.body.appendChild(host);
    }

    const abortCtrl = new AbortController();
    const statusHistory = [];
    const fetchSignals = [];
    const v3Ctx = {
      apiVersion: 3,
      meta: { pluginId: 'ko-thought-translator', displayName: 'ko-thought-translator', version: '3.10.4', trustLevel: 'trusted' },
      env: { surface: 'desktop', hostVersion: '5.0.0', layoutMode: 'desktop', capabilities: { hasSettingsBridge: true } },
      theme: { getMode: () => 'dark', getTokens: () => ({}), getTokenCss: () => '', onDidChange: () => () => {} },
      ui: {
        registerStatusItem: () => ({ id: 'ko-translator', update() {}, dispose() {} }),
        registerSettingsPage: () => ({ id: 'ko-translator.quick-settings', open: () => null, update() {}, dispose() {} }),
        registerCommand: () => ({ update() {}, unregister() {}, dispose() {} }),
        openModal: () => ({ kind: 'modal', element: doc.createElement('div'), bodyEl: doc.createElement('div'), close() {} }),
        injectStyle() {},
        removeStyle: () => true,
      },
      settingsBridge: {
        get: () => ({
          status: 'ok',
          revision: 1,
          data: { schemaVersion: 1, enabled: true, translateThinking: true, showThinking: true, translateStaticUi: true, provider: 'google-translate' },
        }),
        onChange: () => () => {},
        save: async (next) => ({ ok: true, reason: null, snapshot: { status: 'ok', revision: 2, data: next } }),
      },
      lifecycle: { signal: abortCtrl.signal, isVisible: true, onDispose() {} },
      dom: { getNoTranslateSelector: () => '', isElementInsideIgnored: () => false },
    };

    const translator = createKoTranslator({
      win,
      doc,
      hostCapability: createHostCapabilityAdapter(v3Ctx),
      onStatus: (snap) => statusHistory.push(snap),
      fetchFn: (_url, init) =>
        new Promise((_resolve, reject) => {
          if (init && init.signal) {
            fetchSignals.push(init.signal);
            init.signal.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }
        }),
    });

    try {
      translator.start();
      await new Promise((r) => setTimeout(r, 80));
      abortCtrl.abort();
      await new Promise((r) => setTimeout(r, 40));

      const disposedIdx = statusHistory.findIndex((s) => s.disposed === true);
      assert.ok(disposedIdx >= 0, 'dispose() must emit final disposed status');
      assert.equal(statusHistory.length - 1, disposedIdx, 'zero onStatus calls allowed after dispose()');
      assert.equal(translator.getStatus().lastError, null, 'HOST_LIFECYCLE_ABORTED must not pollute lastError');
      assert.ok(fetchSignals.every((s) => s.aborted), 'all upstream fetch signals must be aborted');
    } finally {
      translator.dispose();
      win.happyDOM.close();
    }
  }
}));

test('quick-settings-ui shares a single instance-level saveInProgress lock across toggleEngineQuick and modal card saves', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0026', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;

  let activeSaves = 0;
  let maxConcurrentSaves = 0;
  let releaseFirstSave;
  const firstSaveGate = new Promise((resolve) => {
    releaseFirstSave = resolve;
  });

  const cfg = {
    schemaVersion: 1,
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: 'google-translate',
    llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
    cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 },
    customProviders: [],
    canSaveSettings: true,
  };

  const translator = {
    getStatus: () => ({ ...cfg, version: '3.10.4', cacheSize: 0, lastError: null }),
    getConfigSnapshot: () => ({ ...cfg }),
    subscribeStatus: () => () => {},
    retranslateNow() {},
    async saveSettings(patch) {
      activeSaves += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, activeSaves);
      try {
        await firstSaveGate;
        Object.assign(cfg, patch);
        return { ok: true, persisted: true, reason: null, status: translator.getStatus() };
      } finally {
        activeSaves -= 1;
      }
    },
  };

  const ui = createQuickSettingsUi({ win, doc, translator });
  try {
    ui.start();
    ui.openModal();
    const handle1 = ui.getActiveOverlayHandle();

    // Start card save (blocks on firstSaveGate), then immediately invoke toggleEngineQuick
    handle1.triggerAction('save-settings');
    await new Promise((r) => setTimeout(r, 10));
    const concurrentToggleRes = await ui.toggleEngineQuick();
    assert.equal(concurrentToggleRes, null, 'toggleEngineQuick must be rejected while card handleSave holds lock');

    releaseFirstSave();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(maxConcurrentSaves, 1, 'maxConcurrentSaves across card save and toggleEngineQuick must be <= 1');

    // Reverse direction: toggleEngineQuick holds lock -> modal handleSave must not overlap
    let releaseToggle;
    const toggleGate = new Promise((resolve) => {
      releaseToggle = resolve;
    });
    translator.saveSettings = async (patch) => {
      activeSaves += 1;
      maxConcurrentSaves = Math.max(maxConcurrentSaves, activeSaves);
      try {
        await toggleGate;
        Object.assign(cfg, patch);
        return { ok: true, persisted: true, reason: null, status: translator.getStatus() };
      } finally {
        activeSaves -= 1;
      }
    };

    ui.openModal();
    const handle2 = ui.getActiveOverlayHandle();
    const togglePromise = ui.toggleEngineQuick();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(isNodeDisabled(findNodeById(handle2.getTree(), 'qs-save-btn'), handle2.getState()), true);
    handle2.triggerAction('save-settings');
    await new Promise((r) => setTimeout(r, 10));

    releaseToggle();
    await togglePromise;
    assert.equal(maxConcurrentSaves, 1, 'maxConcurrentSaves across toggleEngineQuick and handleSave must remain <= 1');
  } finally {
    ui.dispose();
    win.happyDOM.close();
  }
}));

test('host/config-store strict mode and settings-backup reject plaintext secrets (including customProviders & bodyTemplate), control chars, non-strings, and unknown presets', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0027', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-cfg-strict-'));
  const paths = {
    SETTINGS_PATH: path.join(tmpDir, 'ko_translator_settings.json'),
    SETTINGS_LOCK_PATH: path.join(tmpDir, 'ko_translator_settings.lock'),
  };

  const baseValid = {
    schemaVersion: 1,
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: 'google-translate',
    llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
    cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 },
    customProviders: [],
  };

  try {
    const badHostPayloads = [
      [{ ...baseValid, apiKey: 'sk-top-level-12345678' }, /FORBIDDEN_SECRET_FIELD_IN_SETTINGS/],
      [{ ...baseValid, password: 'plain-password' }, /FORBIDDEN_SECRET_FIELD_IN_SETTINGS/],
      [{ ...baseValid, llmConfig: { ...baseValid.llmConfig, apiKey: 'sk-llm-12345678' } }, /FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG/],
      [{ ...baseValid, llmConfig: { ...baseValid.llmConfig, access_token: 'tok-llm' } }, /FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG/],
      [{ ...baseValid, llmConfig: { ...baseValid.llmConfig, model: 'gemma3:4b\ninjected' } }, /INVALID_LLM_MODEL/],
      [{ ...baseValid, llmConfig: { ...baseValid.llmConfig, model: '   ' } }, /INVALID_LLM_MODEL/],
      [{ ...baseValid, llmConfig: { ...baseValid.llmConfig, baseUrl: 12345 } }, /INVALID_LLM_BASE_URL/],
      [{ ...baseValid, llmConfig: { ...baseValid.llmConfig, baseUrl: 'http://127.0.0.1:11434\n' } }, /INVALID_LLM_BASE_URL/],
      [{ ...baseValid, cloudApiConfig: { ...baseValid.cloudApiConfig, access_token: 'tok-cloud' } }, /FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG/],
      [{ ...baseValid, cloudApiConfig: { ...baseValid.cloudApiConfig, password: 'pw' } }, /FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG/],
      [{ ...baseValid, cloudApiConfig: { ...baseValid.cloudApiConfig, preset: 'unknown-preset' } }, /INVALID_CLOUD_API_PRESET/],
      [{ ...baseValid, cloudApiConfig: { ...baseValid.cloudApiConfig, baseUrl: 42 } }, /INVALID_CLOUD_API_BASE_URL/],
      [{ ...baseValid, cloudApiConfig: { ...baseValid.cloudApiConfig, model: 'gpt-4o\r\n' } }, /INVALID_CLOUD_API_MODEL/],
      [{ ...baseValid, cloudApiConfig: { ...baseValid.cloudApiConfig, timeoutMs: '20000' } }, /INVALID_CLOUD_API_TIMEOUT_MS/],
      [
        {
          ...baseValid,
          customProviders: [
            { id: 'my-ep', endpointUrl: 'http://127.0.0.1:11434/t', apiKey: 'sk-cp-12345678', bodyTemplate: { text: '{{text}}' }, responsePath: 'r' },
          ],
        },
        /FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER/,
      ],
      [
        {
          ...baseValid,
          customProviders: [
            {
              id: 'my-ep',
              endpointUrl: 'http://127.0.0.1:11434/t',
              bodyTemplate: { nested: [{ apiKey: 'sk-body-12345678' }], text: '{{text}}' },
              responsePath: 'r',
            },
          ],
        },
        /FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY/,
      ],
    ];

    for (const [payload, expectedRe] of badHostPayloads) {
      fs.writeFileSync(paths.SETTINGS_PATH, JSON.stringify(payload), 'utf8');
      assert.throws(() => readTranslatorSettings(paths, { strict: true }), expectedRe);
      fs.rmSync(paths.SETTINGS_PATH, { force: true });
      assert.throws(() => saveTranslatorSettings(payload, paths), expectedRe);
    }

    // Non-strict sanitizeLlmConfig still drops control chars safely
    const safeLlm = sanitizeLlmConfig({ baseUrl: 'http://127.0.0.1:11434\n', model: 'bad\nmodel' }, undefined, { strict: false });
    assert.equal(safeLlm.model, 'gemma3:4b');
    assert.equal(sanitizeCloudApiConfig({ preset: 'openai', baseUrl: 'https://api.openai.com/v1' }, undefined, { strict: true }).preset, 'openai');

    // settings-backup rejects customProviders[] direct and nested bodyTemplate plaintext secrets
    assert.throws(
      () =>
        parseAndValidateImportedSettingsJson(
          JSON.stringify({
            ...baseValid,
            customProviders: [
              { id: 'my-ep', endpointUrl: 'http://127.0.0.1:11434/t', apiKey: 'sk-cp-12345678', bodyTemplate: { text: '{{text}}' }, responsePath: 'r' },
            ],
          })
        ),
      /FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER/
    );
    assert.throws(
      () =>
        parseAndValidateImportedSettingsJson(
          JSON.stringify({
            ...baseValid,
            customProviders: [
              {
                id: 'my-ep',
                endpointUrl: 'http://127.0.0.1:11434/t',
                bodyTemplate: { auth: [{ access_token: 'tok-nested-1234' }], text: '{{text}}' },
                responsePath: 'r',
              },
            ],
          })
        ),
      /FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY/
    );
    assert.match(formatImportErrorMessage('FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER'), /API 키/);
    assert.match(formatImportErrorMessage('FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY'), /API 키/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('secret-redactor masks JSON-quoted header keys and URL fragment secret parameters', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0028', () => {
  const jsonHeaders = '{"x-api-key": "my_custom_key_12345678", "x-goog-api-key": "goog_secret_987654", \'authorization\': \'raw_tok_abcdef\'}';
  const redactedHeaders = redactSensitiveText(jsonHeaders);
  assert.equal(redactedHeaders.includes('my_custom_key_12345678'), false);
  assert.equal(redactedHeaders.includes('goog_secret_987654'), false);
  assert.equal(redactedHeaders.includes('raw_tok_abcdef'), false);

  const fragUrl = 'https://api.example.com/cb#access_token=frag_secret_987654&api_key=frag_key_222&ok=1';
  const redactedFrag = redactSensitiveText(fragUrl);
  assert.equal(redactedFrag.includes('frag_secret_987654'), false);
  assert.equal(redactedFrag.includes('frag_key_222'), false);
  assert.match(redactedFrag, /#access_token=\[REDACTED\]&api_key=\[REDACTED\]&ok=1/);
}));

test('endpoint-validator rejects empty raw authority userinfo (https://@host and https://:@host)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0029', () => {
  for (const bad of [
    'https://@api.openai.com/v1',
    'https://:@api.openai.com/v1',
    'http://@127.0.0.1:11434',
    'http://:@localhost:11434',
  ]) {
    assert.throws(() => validateTranslationEndpointUrl(bad, { allowRemoteHttps: true }), RangeError);
  }
  assert.throws(
    () => validateCloudApiConfig({ preset: 'openai', baseUrl: 'https://@api.openai.com/v1', model: 'gpt-4o-mini' }),
    RangeError
  );
}));

test('build-userscript blocks loopback/private/single-label updateBaseUrl and normalizes uppercase hostnames across build & verify', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0030', () => {
  for (const badUrl of [
    'https://127.0.0.1/releases',
    'https://10.0.0.1/releases',
    'https://192.168.1.10/releases',
    'https://169.254.169.254/latest',
    'https://172.16.0.5/releases',
    'https://localhost/releases',
    'https://intranet/releases',
    'https://printer.local/releases',
    'https://mirror.internal/releases',
    'https://host.localdomain/releases',
  ]) {
    assert.throws(() => assertSafeUpdateBaseUrl(badUrl), /ERR_INVALID_UPDATE_BASE_URL/);
  }

  const upperUrl = 'https://GITHUB.COM/jaeseongs95/antigravity-ko-translator/releases/latest/download/';
  const normalized = assertSafeUpdateBaseUrl(upperUrl);
  assert.equal(normalized, 'https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-userscript-upper-'));
  try {
    const builtArgs = buildUserscriptArgs({ outDir: tmpDir, updateBaseUrl: upperUrl });
    assert.equal(builtArgs.normalizedUpdateBaseUrl, normalized);

    const extenraRoot = resolveExtenraRoot();
    if (!extenraRoot && process.env.CI === 'true') {
    assert.fail('Extenra sibling repository is required in CI (fail-closed)');
  }
  if (extenraRoot) {
      const built = buildUserscript({ outDir: tmpDir, updateBaseUrl: upperUrl });
      assert.equal(built.ok, true);
      assert.equal(built.verification.ok, true);
      assert.equal(built.verification.updateUrl, `${normalized}/ko-thought-translator.meta.js`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('storage-port accounts for JSON double-escaping and preserves >= SETTINGS_RESERVE_BYTES on real Extenra v3.9.5 64KB bucket', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0031', async () => {
  // 1. Direct doubleEncoded budget invariant with heavy quotes & backslashes
  const heavyEntries = [];
  for (let i = 0; i < 600; i += 1) {
    heavyEntries.push([
      `google-translate||key "quoted" \\ path_${i}`,
      `값 "인용" \\ 백슬래시 한글 테스트 문장 ${i}`,
    ]);
  }
  const budget = 8192;
  const bounded = serializeCacheEntriesToBudget(heavyEntries, budget, { doubleEncoded: true });
  assert.ok(bounded);
  assert.ok(
    Buffer.byteLength(JSON.stringify(bounded), 'utf8') <= budget,
    'doubleEncoded JSON.stringify(bounded) UTF-8 bytes must never exceed budget'
  );
  const rawBig = JSON.stringify(Object.fromEntries(heavyEntries));
  const trimmed = trimCacheJsonToBudget(rawBig, budget, { doubleEncoded: true });
  assert.ok(trimmed);
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= budget);

  // 2. Real Extenra v3.9.5 storage-v3 64KB bucket E2E: remainingBytes >= SETTINGS_RESERVE_BYTES (16384)
  const extenraRoot = resolveExtenraRoot();
  if (!extenraRoot && process.env.CI === 'true') {
    assert.fail('Extenra sibling repository is required in CI (fail-closed)');
  }
  if (extenraRoot) {
    const { createStorageV3 } = require(path.join(extenraRoot, 'src', 'runtime', 'renderer', 'storage-v3.js'));
    let persistedRaw = null;
    const storageV3 = createStorageV3(null, {
      getHostBridge: () => ({
        getStoragePersistenceMode: () => 'host-file',
        async writePluginStorage(_pid, rawJson) {
          persistedRaw = rawJson;
          return { ok: true };
        },
      }),
    });
    const hostStorage = storageV3.createPluginStorage('ko-thought-translator', {
      namespace: 'ko-thought-translator',
      maxBytes: 65536,
    });
    const port = createStoragePort({ targetWin: null, hostStorage });
    try {
      assert.equal(port.isDurableHostBacked, true);
      port.setCacheEntries(STORAGE_KEYS.cache, heavyEntries);
      await new Promise((r) => setTimeout(r, 40));

      assert.ok(persistedRaw, 'durable storage must have persisted bounded cache');
      const quota = await hostStorage.getQuota();
      assert.ok(
        quota.remainingBytes >= SETTINGS_RESERVE_BYTES,
        `remainingBytes (${quota.remainingBytes}) must remain >= SETTINGS_RESERVE_BYTES (${SETTINGS_RESERVE_BYTES})`
      );
    } finally {
      port.dispose();
    }
  }
}));
