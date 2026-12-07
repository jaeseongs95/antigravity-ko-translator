'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Window } = require('happy-dom');

const { createKoTranslator } = require('../../src/index');
const {
  createThemeFacade,
  createFilesFacade,
  createUiFeedbackFacade,
  createSecurityFacade,
  createRemoteBridgeFacade,
  createExternalNavFacade,
  createClipboardFacade,
  readHostLayoutMode,
  createHostCapabilityAdapter,
} = require('../../src/adapters/antigravity/host-capability-adapter');
const { buildMinimalOverlayCss } = require('../../src/adapters/antigravity/host-adapter');
const {
  SETTINGS_BACKUP_MAX_BYTES,
  SETTINGS_BACKUP_FILENAME,
  buildExportableSettingsPayload,
  parseAndValidateImportedSettingsJson,
} = require('../../src/adapters/antigravity/settings-backup');
const {
  createQuickSettingsUi,
  formatImportErrorMessage,
  MODAL_CSS,
} = require('../../src/adapters/antigravity/quick-settings-ui');
const { redactSensitiveText, extractCloudApiErrorDetail } = require('../../src/adapters/translators/cloud-api');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function resolveExtenraRoot() {
  const candidates = [
    path.resolve(REPO_ROOT, '..', 'extenra'),
    path.resolve(REPO_ROOT, '..', 'antigravity-addons'),
  ];
  return candidates.find((p) => fs.existsSync(path.join(p, 'packages', 'sdk', 'src', 'test-host.js'))) || null;
}

function createV3MockContext({
  initialMode = 'dark',
  initialSettings = {
    schemaVersion: 1,
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: 'google-translate',
    llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
    cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', timeoutMs: 20000 },
    customProviders: [],
  },
  settingsStatus = 'ok',
  confirmResult = true,
  exportResult = { ok: true, filename: SETTINGS_BACKUP_FILENAME, reason: null },
  importResult = { ok: false, cancelled: true, reason: null },
  saveOk = true,
} = {}) {
  let currentMode = initialMode;
  const themeListeners = new Set();
  const settingsListeners = new Set();
  let currentSnapshot =
    settingsStatus === 'ok'
      ? { status: 'ok', revision: 1, data: initialSettings }
      : { status: settingsStatus, revision: 1, data: null, reason: 'SETTINGS_FILE_CORRUPTED' };

  const injectedStyles = new Map();
  const toasts = [];
  const confirms = [];
  const exportedFiles = [];
  const savedPayloads = [];
  const disposers = [];

  const v3Ctx = {
    apiVersion: 3,
    meta: {
      pluginId: 'ko-thought-translator',
      displayName: 'ko-thought-translator',
      version: '3.10.0',
      trustLevel: 'trusted',
      sourceSchemaVersion: 3,
    },
    env: {
      surface: 'desktop',
      hostVersion: '3.9.3',
      layoutMode: 'desktop',
      capabilities: {
        hasLocalLoopback: true,
        hasNetHttps: true,
        hasSecrets: true,
        secretsPersistence: 'os-encrypted',
        hasSettingsBridge: true,
        hasDocumentTransform: true,
      },
    },
    theme: {
      getMode: () => currentMode,
      getTokens: () => ({ '--ag-surface': currentMode === 'light' ? '#ffffff' : '#1a1e26' }),
      getTokenCss: () => `:host { --ag-surface: ${currentMode === 'light' ? '#ffffff' : '#1a1e26'}; }`,
      onDidChange(cb) {
        themeListeners.add(cb);
        return () => themeListeners.delete(cb);
      },
    },
    files: {
      async exportText(opts) {
        exportedFiles.push(opts);
        return typeof exportResult === 'function' ? exportResult(opts) : exportResult;
      },
      async importText(opts) {
        return typeof importResult === 'function' ? importResult(opts) : importResult;
      },
    },
    security: {
      redactText(text) {
        return String(text || '')
          .replace(/\bghp_[A-Za-z0-9]{10,}\b/g, '[HOST_REDACTED]')
          .replace(/\bAKIA[0-9A-Z]{16}\b/g, '[HOST_REDACTED]');
      },
    },
    ui: {
      showToast(opts) {
        toasts.push(opts);
        return { id: `toast-${toasts.length}`, dismiss() {} };
      },
      async confirm(opts) {
        confirms.push(opts);
        return typeof confirmResult === 'function' ? confirmResult(opts) : confirmResult;
      },
      injectStyle(id, css) {
        injectedStyles.set(id, css);
      },
      removeStyle(id) {
        injectedStyles.delete(id);
        return true;
      },
      registerStatusItem() {
        return { id: 'ko-translator', update() {}, dispose() {} };
      },
      registerSettingsPage() {
        return { id: 'ko-translator.quick-settings', open: () => null, update() {}, dispose() {} };
      },
      registerCommand() {
        return { update() {}, unregister() {}, dispose() {} };
      },
      openModal({ onClose } = {}) {
        const doc = globalThis.__testDoc;
        const wrap = doc.createElement('div');
        const bodyEl = doc.createElement('div');
        wrap.appendChild(bodyEl);
        doc.body.appendChild(wrap);
        let closed = false;
        return {
          kind: 'modal',
          element: wrap,
          bodyEl,
          close() {
            if (closed) return false;
            closed = true;
            wrap.remove();
            if (typeof onClose === 'function') onClose();
            return true;
          },
        };
      },
    },
    secrets: {
      set: async () => ({ ok: true }),
      has: async () => false,
      delete: async () => true,
      keys: async () => [],
      getPersistenceMode: () => 'os-encrypted',
      onDidChange: () => () => {},
    },
    settingsBridge: {
      get: () => currentSnapshot,
      onChange(cb) {
        settingsListeners.add(cb);
        return () => settingsListeners.delete(cb);
      },
      async save(nextData) {
        if (!saveOk) {
          return { ok: false, reason: 'ERR_SETTINGS_WRITE_FAILED', snapshot: currentSnapshot };
        }
        savedPayloads.push(nextData);
        currentSnapshot = { status: 'ok', revision: (currentSnapshot.revision || 0) + 1, data: nextData };
        for (const cb of Array.from(settingsListeners)) cb(currentSnapshot);
        return { ok: true, reason: null, snapshot: currentSnapshot };
      },
    },
    lifecycle: {
      signal: null,
      isVisible: true,
      onDispose(fn) {
        disposers.push(fn);
      },
    },
    dom: {
      getNoTranslateSelector: () => '[data-addon-host-ignore]',
      isElementInsideIgnored: () => false,
    },
  };

  return {
    v3Ctx,
    injectedStyles,
    toasts,
    confirms,
    exportedFiles,
    savedPayloads,
    themeListeners,
    setThemeMode(nextMode) {
      currentMode = nextMode;
      const snap = { mode: nextMode, tokens: v3Ctx.theme.getTokens() };
      for (const cb of Array.from(themeListeners)) cb(snap);
    },
    setConfirmResult(val) {
      confirmResult = val;
    },
    setImportResult(val) {
      importResult = val;
    },
    setExportResult(val) {
      exportResult = val;
    },
    setSaveOk(val) {
      saveOk = val;
    },
  };
}

test('host-capability-adapter facades for theme, files, uiFeedback, and security handle valid, missing, and throwing hosts', async () => {
  // Missing / unavailable fallbacks
  const noTheme = createThemeFacade(null);
  assert.equal(noTheme.available, false);
  assert.equal(noTheme.getMode(), 'dark');
  assert.deepEqual(noTheme.getTokens(), {});
  assert.equal(noTheme.getTokenCss(), '');
  assert.equal(typeof noTheme.onDidChange(() => {}), 'function');

  const noFiles = createFilesFacade(null);
  assert.equal(noFiles.available, false);
  assert.equal((await noFiles.exportText({})).reason, 'ERR_FILES_UNAVAILABLE');
  assert.equal((await noFiles.importText({})).reason, 'ERR_FILES_UNAVAILABLE');

  const noUi = createUiFeedbackFacade(null);
  assert.equal(noUi.hasToast, false);
  assert.equal(noUi.hasConfirm, false);
  assert.equal(noUi.showToast({ message: 'x' }).id, null);
  assert.equal(await noUi.confirm({ message: 'x' }), true);

  const noSec = createSecurityFacade(null);
  assert.equal(noSec.available, false);
  assert.equal(noSec.redactText('abc'), 'abc');

  // Throwing / malformed host implementations fail safely
  const throwingCtx = {
    theme: {
      getMode() { throw new Error('boom'); },
      getTokens() { throw new Error('boom'); },
      getTokenCss() { throw new Error('boom'); },
      onDidChange() { throw new Error('boom'); },
    },
    files: {
      exportText() { throw new Error('export boom'); },
      importText() { return Promise.resolve('not-an-object'); },
    },
    ui: {
      showToast() { throw new Error('toast boom'); },
      confirm() { return Promise.reject(new Error('confirm boom')); },
    },
    security: {
      redactText() { throw new Error('redact boom'); },
    },
  };
  const badTheme = createThemeFacade(throwingCtx);
  assert.equal(badTheme.available, true);
  assert.equal(badTheme.getMode(), 'dark');
  assert.deepEqual(badTheme.getTokens(), {});
  assert.equal(badTheme.getTokenCss(), '');
  assert.equal(typeof badTheme.onDidChange(() => {}), 'function');
  assert.equal(typeof badTheme.onDidChange(null), 'function');

  const badFiles = createFilesFacade(throwingCtx);
  assert.equal((await badFiles.exportText({})).reason, 'ERR_FILE_EXPORT_FAILED');
  assert.equal((await badFiles.importText({})).reason, 'ERR_FILE_IMPORT_FAILED');

  const badUi = createUiFeedbackFacade(throwingCtx);
  assert.equal(badUi.hasToast, true);
  assert.equal(badUi.hasConfirm, true);
  assert.equal(badUi.showToast({ message: 'hi' }).id, null);
  assert.equal(await badUi.confirm({ message: 'ok?' }), false, 'rejected confirm must fail closed to false');

  const badSec = createSecurityFacade(throwingCtx);
  assert.equal(badSec.redactText('secret-fallback'), 'secret-fallback');
  assert.equal(badSec.redactText(''), '');

  // Pure V3 and V2-wrapped adapter expose all 4 facades
  const mock = createV3MockContext({ initialMode: 'light' });
  const pureAdapted = createHostCapabilityAdapter(mock.v3Ctx);
  assert.equal(pureAdapted.theme.available, true);
  assert.equal(pureAdapted.theme.getMode(), 'light');
  assert.equal(pureAdapted.files.available, true);
  assert.equal(pureAdapted.uiFeedback.hasToast, true);
  assert.equal(pureAdapted.uiFeedback.hasConfirm, true);
  assert.equal(pureAdapted.security.available, true);
  assert.equal(pureAdapted.security.redactText('tok ghp_1234567890abcdef'), 'tok [HOST_REDACTED]');

  const v2Wrapped = createHostCapabilityAdapter({ v3: mock.v3Ctx, hostProfileId: 'antigravity-desktop' });
  assert.equal(v2Wrapped.theme.getMode(), 'light');
  assert.equal(v2Wrapped.files.available, true);
  assert.equal(v2Wrapped.uiFeedback.hasConfirm, true);
  assert.equal(v2Wrapped.security.available, true);
});

test('settings-backup validates exported payloads and fails closed on prototype pollution, secrets, SSRF, and malformed imports', () => {
  const exported = buildExportableSettingsPayload({
    enabled: true,
    translateThinking: true,
    showThinking: false,
    translateStaticUi: true,
    provider: 'cloud-api',
    llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false, timeoutMs: 15000 },
    cloudApiConfig: {
      preset: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-5',
      timeoutMs: 25000,
      apiKey: 'sk-ant-should-never-be-exported',
    },
    customProviders: [
      {
        id: 'my-local-box',
        label: 'My Local',
        endpointUrl: 'http://127.0.0.1:11434/translate',
        method: 'POST',
        bodyTemplate: { text: '{{text}}' },
        responsePath: 'result',
      },
    ],
    settingsCorrupted: false,
    cacheSize: 42,
  });

  assert.equal('apiKey' in exported.cloudApiConfig, false, 'exported payload must strip plaintext secrets');
  assert.equal('cacheSize' in exported, false, 'exported payload must strip runtime metadata');

  const roundTripped = parseAndValidateImportedSettingsJson(JSON.stringify(exported));
  assert.equal(roundTripped.provider, 'cloud-api');
  assert.equal(roundTripped.showThinking, false);
  assert.equal(roundTripped.cloudApiConfig.preset, 'anthropic');
  assert.equal(roundTripped.customProviders.length, 1);

  // Fail-closed security boundary cases
  assert.throws(() => parseAndValidateImportedSettingsJson(''), /ERR_SETTINGS_IMPORT_EMPTY/);
  assert.throws(() => parseAndValidateImportedSettingsJson('a'.repeat(SETTINGS_BACKUP_MAX_BYTES + 10)), /ERR_SETTINGS_IMPORT_TOO_LARGE/);
  assert.throws(() => parseAndValidateImportedSettingsJson('{bad'), /ERR_SETTINGS_IMPORT_INVALID_JSON/);
  assert.throws(() => parseAndValidateImportedSettingsJson('[]'), /ERR_SETTINGS_IMPORT_INVALID_JSON/);
  assert.throws(
    () => parseAndValidateImportedSettingsJson('{"schemaVersion":1,"__proto__":{"polluted":true}}'),
    /ERR_UNSAFE_JSON_PROTO_KEY/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, schemaVersion: 2 })),
    /UNSUPPORTED_SETTINGS_SCHEMA_VERSION/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, enabled: 'yes' })),
    /INVALID_BOOLEAN_SETTING:enabled/
  );
  assert.throws(
    () =>
      parseAndValidateImportedSettingsJson(
        JSON.stringify({
          ...exported,
          cloudApiConfig: { ...exported.cloudApiConfig, apiKey: 'sk-leak-12345678' },
        })
      ),
    /FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG/
  );
  assert.throws(
    () =>
      parseAndValidateImportedSettingsJson(
        JSON.stringify({
          ...exported,
          llmConfig: { ...exported.llmConfig, baseUrl: 'http://127.0.0.1:11434?api_key=secret' },
        })
      ),
    /FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL/
  );
  assert.throws(
    () =>
      parseAndValidateImportedSettingsJson(
        JSON.stringify({
          ...exported,
          llmConfig: { ...exported.llmConfig, baseUrl: 'http://169.254.169.254/latest' },
        })
      ),
    /ERR_ENDPOINT_NON_HTTPS_FORBIDDEN/
  );
  assert.throws(
    () =>
      parseAndValidateImportedSettingsJson(
        JSON.stringify({
          ...exported,
          cloudApiConfig: { preset: 'openai', baseUrl: 'https://evil.example/v1', model: 'gpt-5', timeoutMs: 20000 },
        })
      ),
    /ERR_CLOUD_API_PRESET_HOST_MISMATCH/
  );
  assert.throws(
    () =>
      parseAndValidateImportedSettingsJson(
        JSON.stringify({
          ...exported,
          customProviders: Array.from({ length: 17 }, (_, i) => ({
            id: `p-${i}`,
            endpointUrl: 'http://127.0.0.1:11434/t',
            bodyTemplate: { t: '{{text}}' },
            responsePath: 'r',
          })),
        })
      ),
    /TOO_MANY_CUSTOM_PROVIDERS/
  );
  assert.throws(
    () =>
      parseAndValidateImportedSettingsJson(
        JSON.stringify({
          ...exported,
          customProviders: [
            { id: 'dup-id', endpointUrl: 'http://127.0.0.1:11434/t', bodyTemplate: { t: '{{text}}' }, responsePath: 'r' },
            { id: 'dup-id', endpointUrl: 'http://127.0.0.1:11434/t', bodyTemplate: { t: '{{text}}' }, responsePath: 'r' },
          ],
        })
      ),
    /DUPLICATE_CUSTOM_PROVIDER_ID/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, provider: 'unknown-provider' })),
    /INVALID_PROVIDER_ID/
  );
  // Additional real boundary checks for llmConfig, cloudApiConfig, customProviders, and nested prototype keys
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, llmConfig: 'bad' })),
    /ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, llmConfig: { ...exported.llmConfig, allowRemoteHttps: 'yes' } })),
    /ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, llmConfig: { ...exported.llmConfig, apiFormat: 'unsupported' } })),
    /ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, llmConfig: { ...exported.llmConfig, timeoutMs: 500 } })),
    /ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, llmConfig: { ...exported.llmConfig, model: '' } })),
    /ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, cloudApiConfig: [] })),
    /ERR_SETTINGS_IMPORT_INVALID_CLOUD_CONFIG/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson(JSON.stringify({ ...exported, customProviders: 'not-array' })),
    /ERR_SETTINGS_IMPORT_INVALID_CUSTOM_PROVIDERS/
  );
  assert.throws(
    () => parseAndValidateImportedSettingsJson('{"schemaVersion":1,"enabled":true,"translateThinking":true,"showThinking":true,"translateStaticUi":true,"provider":"google-translate","customProviders":[{"constructor":{}}]}'),
    /ERR_UNSAFE_JSON_PROTO_KEY/
  );
  // openai-compat apiFormat normalization + minimal defaults payload
  const normalizedCompat = parseAndValidateImportedSettingsJson(
    JSON.stringify({
      schemaVersion: 1,
      enabled: true,
      translateThinking: true,
      showThinking: true,
      translateStaticUi: true,
      provider: 'local-llm',
      llmConfig: { baseUrl: 'http://127.0.0.1:11434/', model: 'qwen3:8b', apiFormat: 'openai-compat', allowRemoteHttps: false, timeoutMs: 12000 },
    })
  );
  assert.equal(normalizedCompat.llmConfig.apiFormat, 'openai');
  assert.equal(normalizedCompat.llmConfig.baseUrl, 'http://127.0.0.1:11434');

  const defaultExport = buildExportableSettingsPayload(null);
  assert.equal(defaultExport.schemaVersion, 1);
  assert.equal(defaultExport.provider, 'google-translate');
  const openaiExport = buildExportableSettingsPayload({ llmConfig: { apiFormat: 'openai', timeoutMs: 'bad' } });
  assert.equal(openaiExport.llmConfig.apiFormat, 'openai');
  assert.equal(openaiExport.llmConfig.timeoutMs, 15000);

  // Import error message formatting coverage
  assert.match(formatImportErrorMessage('ERR_SETTINGS_IMPORT_EMPTY'), /비어/);
  assert.match(formatImportErrorMessage('ERR_SETTINGS_IMPORT_TOO_LARGE'), /64KB/);
  assert.match(formatImportErrorMessage('ERR_SETTINGS_IMPORT_INVALID_JSON'), /JSON/);
  assert.match(formatImportErrorMessage('ERR_UNSAFE_JSON_PROTO_KEY'), /차단/);
  assert.match(formatImportErrorMessage('UNSUPPORTED_SETTINGS_SCHEMA_VERSION'), /schemaVersion/);
  assert.match(formatImportErrorMessage('FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG'), /API 키/);
  assert.match(formatImportErrorMessage('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL'), /비밀 쿼리/);
  assert.match(formatImportErrorMessage('ERR_CLOUD_API_HTTPS_REQUIRED'), /HTTPS/);
  assert.match(formatImportErrorMessage('ERR_CLOUD_API_HOST_MISMATCH'), /공식 호스트/);
  assert.match(formatImportErrorMessage('TOO_MANY_CUSTOM_PROVIDERS'), /16개/);
  assert.match(formatImportErrorMessage('DUPLICATE_CUSTOM_PROVIDER_ID:x'), /중복/);
  assert.match(formatImportErrorMessage('INVALID_BOOLEAN_SETTING:enabled'), /불리언/);
  assert.match(formatImportErrorMessage('INVALID_PROVIDER_ID:bad'), /프로바이더/);
  assert.match(formatImportErrorMessage('ERR_OTHER_IMPORT'), /ERR_OTHER_IMPORT/);
  assert.match(formatImportErrorMessage('OTHER_ERR'), /ERR_SETTINGS_IMPORT_FAILED/);
});

test('ctx.theme real-time synchronization updates Thinking overlay CSS and Quick Settings modal theme without leaks', () => {
  assert.match(MODAL_CSS, /\.ko-qs-card\[data-theme="light"\]/);
  assert.match(buildMinimalOverlayCss('light'), /color-scheme:\s*light/);
  assert.match(buildMinimalOverlayCss('dark'), /color-scheme:\s*dark/);

  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  globalThis.__testDoc = doc;

  const mock = createV3MockContext({ initialMode: 'dark' });
  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: mock.v3Ctx,
    fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: mock.v3Ctx,
  });

  try {
    translator.start();
    ui.start();

    assert.match(mock.injectedStyles.get('agy-ko-thought-localizer-style'), /color-scheme:\s*dark/);

    ui.openModal();
    const root = ui.getOpenModalRoot();
    const card = root.querySelector('[data-testid="ko-qs-card"]');
    const tokenStyle = root.querySelector('style[data-ko-theme-tokens="1"]');
    assert.equal(card.getAttribute('data-theme'), 'dark');
    assert.match(tokenStyle.textContent, /#1a1e26/);

    // Switch host theme to light live
    mock.setThemeMode('light');
    assert.match(mock.injectedStyles.get('agy-ko-thought-localizer-style'), /color-scheme:\s*light/);
    assert.equal(card.getAttribute('data-theme'), 'light');
    const updatedTokenStyle = root.querySelector('style[data-ko-theme-tokens="1"]');
    assert.ok(updatedTokenStyle, 'token style element must remain mounted after replaceChild');
    assert.match(updatedTokenStyle.textContent, /#ffffff/);

    // Close modal -> card theme listener unsubscribed
    ui.closeModal();
    assert.equal(mock.themeListeners.size, 1, 'only runtime bootstrap listener should remain after modal closes');

    // Dispose translator -> zero theme listeners left
    ui.dispose();
    translator.dispose();
    assert.equal(mock.themeListeners.size, 0, 'all theme listeners must be disposed cleanly');
  } finally {
    ui.dispose();
    translator.dispose();
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
});

test('ctx.files export/import, ctx.ui.confirm, ctx.ui.showToast, and ctx.security.redactText work end-to-end in Quick Settings', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  globalThis.__testDoc = doc;

  const mock = createV3MockContext({ initialMode: 'dark' });
  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: mock.v3Ctx,
    fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: mock.v3Ctx,
  });

  try {
    translator.start();
    ui.start();

    // 1. Shift+Click quick engine toggle emits host toast
    await ui.toggleEngineQuick();
    assert.equal(mock.toasts.length, 1);
    assert.match(mock.toasts[0].message, /로컬 LLM/);

    // 2. Open modal -> backup bar visible -> Export settings succeeds with toast & zero API key
    ui.openModal();
    const root = ui.getOpenModalRoot();
    assert.equal(root.querySelector('[data-testid="ko-qs-backup-bar"]').hidden, false);

    root.querySelector('[data-testid="ko-qs-export-settings"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.exportedFiles.length, 1);
    assert.equal(mock.exportedFiles[0].filename, SETTINGS_BACKUP_FILENAME);
    const parsedExport = JSON.parse(mock.exportedFiles[0].content);
    assert.equal(parsedExport.provider, 'local-llm');
    assert.equal('apiKey' in parsedExport.cloudApiConfig, false);
    assert.equal(mock.toasts.at(-1).variant, 'success');

    // 3. Export failure shows error feedback and error toast
    mock.setExportResult({ ok: false, reason: 'ERR_DISK_FULL' });
    root.querySelector('[data-testid="ko-qs-export-settings"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').getAttribute('data-kind'), 'err');
    assert.equal(mock.toasts.at(-1).variant, 'error');

    // 4. Import cancelled leaves settings untouched
    mock.setImportResult({ ok: false, cancelled: true });
    const prevSaves = mock.savedPayloads.length;
    root.querySelector('[data-testid="ko-qs-import-settings"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.savedPayloads.length, prevSaves);
    assert.match(root.querySelector('[data-testid="ko-qs-feedback"]').textContent, /취소/);

    // 4b. Import host read failure shows error feedback and error toast
    mock.setImportResult({ ok: false, reason: 'ERR_FILE_READ_FAILED' });
    root.querySelector('[data-testid="ko-qs-import-settings"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').getAttribute('data-kind'), 'err');
    assert.equal(mock.toasts.at(-1).variant, 'error');

    // 5. Import with plaintext secret key is blocked fail-closed
    mock.setImportResult({
      ok: true,
      name: 'bad.json',
      text: JSON.stringify({ ...parsedExport, cloudApiConfig: { ...parsedExport.cloudApiConfig, apiKey: 'sk-secret-12345678' } }),
    });
    root.querySelector('[data-testid="ko-qs-import-settings"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.savedPayloads.length, prevSaves);
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').getAttribute('data-kind'), 'err');
    assert.match(root.querySelector('[data-testid="ko-qs-feedback"]').textContent, /API 키/);

    // 6. Import valid JSON -> confirm denied -> not saved
    mock.setImportResult({
      ok: true,
      name: 'valid-backup.json',
      text: JSON.stringify({ ...parsedExport, provider: 'google-translate', showThinking: false }),
    });
    mock.setConfirmResult(false);
    root.querySelector('[data-testid="ko-qs-import-settings"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.confirms.length, 1);
    assert.equal(mock.savedPayloads.length, prevSaves);

    // 6b. Import valid JSON -> confirm approved -> host save failure shows error feedback & error toast
    mock.setConfirmResult(true);
    mock.setSaveOk(false);
    root.querySelector('[data-testid="ko-qs-import-settings"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.savedPayloads.length, prevSaves);
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').getAttribute('data-kind'), 'err');
    assert.equal(mock.toasts.at(-1).variant, 'error');
    assert.equal(ui.isModalOpen(), true);
    mock.setSaveOk(true);

    // 7. Import valid JSON -> confirm approved -> saved, toast emitted, modal closed
    mock.setConfirmResult(true);
    root.querySelector('[data-testid="ko-qs-import-settings"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.savedPayloads.length, prevSaves + 1);
    assert.equal(mock.savedPayloads.at(-1).provider, 'google-translate');
    assert.equal(mock.savedPayloads.at(-1).showThinking, false);
    assert.equal(ui.isModalOpen(), false);
    assert.equal(mock.toasts.at(-1).variant, 'success');

    // 8. Clear cache with confirm when cache > 0 (populate cache via real Thinking block scan)
    const thoughtHost = doc.createElement('div');
    thoughtHost.className = 'cursor-edit';
    const innerDiv = doc.createElement('div');
    const pEl = doc.createElement('p');
    pEl.textContent = 'Analyzing architecture details for cache verification.';
    innerDiv.appendChild(pEl);
    thoughtHost.appendChild(innerDiv);
    doc.body.appendChild(thoughtHost);
    translator.retranslateNow(false);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(translator.getStatus().cacheSize >= 1);
    ui.openModal();
    const root2 = ui.getOpenModalRoot();
    mock.setConfirmResult(false);
    root2.querySelector('[data-testid="ko-qs-clear-cache"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(translator.getStatus().cacheSize >= 1, 'declining confirm must preserve cache');

    mock.setConfirmResult(true);
    root2.querySelector('[data-testid="ko-qs-clear-cache"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(translator.getStatus().cacheSize, 0, 'approving confirm must clear cache');
    assert.match(mock.toasts.at(-1).message, /캐시/);

    // 9. Security redaction doubles up built-in + host ctx.security.redactText (including throwing redactor fallback)
    const dualRedacted = redactSensitiveText(
      'err sk-proj-1234567890 and ghp_abcdefghij123456 and AKIAIOSFODNN7EXAMPLE',
      mock.v3Ctx.security.redactText
    );
    assert.equal(dualRedacted.includes('sk-proj-'), false);
    assert.equal(dualRedacted.includes('ghp_abcdefghij'), false);
    assert.equal(dualRedacted.includes('AKIAIOSFODNN7EXAMPLE'), false);
    const throwingRedacted = redactSensitiveText('key sk-proj-1234567890 ok', () => {
      throw new Error('redactor crash');
    });
    assert.equal(throwingRedacted.includes('sk-proj-'), false);
    assert.equal(throwingRedacted, 'key [REDACTED] ok');

    // Toggle engine quick save failure emits error toast and opens modal
    ui.closeModal();
    mock.setSaveOk(false);
    await ui.toggleEngineQuick();
    assert.equal(mock.toasts.at(-1).variant, 'error');
    assert.equal(ui.isModalOpen(), true);
    mock.setSaveOk(true);
    ui.closeModal();

    const detailRedacted = await extractCloudApiErrorDetail(
      { text: async () => JSON.stringify({ error: { message: 'leaked ghp_abcdefghij123456' } }) },
      mock.v3Ctx.security.redactText
    );
    assert.equal(detailRedacted, '');
    assert.equal(detailRedacted.includes('ghp_abcdefghij'), false);

    // Feedback error redacts host-level secrets
    ui.closeModal();
    ui.openModal({ initialError: 'failed token ghp_abcdefghij123456' });
    const fbText = ui.getOpenModalRoot().querySelector('[data-testid="ko-qs-feedback"]').textContent;
    assert.equal(fbText.includes('ghp_abcdefghij'), false);
    assert.match(fbText, /\[HOST_REDACTED\]/);
  } finally {
    ui.dispose();
    translator.dispose();
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
});

test('corrupted settings recovery respects ctx.ui.confirm approval and cancellation', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  const doc = win.document;
  globalThis.__testDoc = doc;

  const mock = createV3MockContext({ settingsStatus: 'error', confirmResult: false });
  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: mock.v3Ctx,
    fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: mock.v3Ctx,
  });

  try {
    translator.start();
    ui.start();
    ui.openModal();
    const root = ui.getOpenModalRoot();

    // Cancel recovery -> not saved
    root.querySelector('[data-testid="ko-qs-recover"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.confirms.length, 1);
    assert.equal(mock.savedPayloads.length, 0);

    // Approve recovery -> resets to defaults & emits toast
    mock.setConfirmResult(true);
    root.querySelector('[data-testid="ko-qs-recover"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.savedPayloads.length, 1);
    assert.equal(mock.savedPayloads[0].enabled, true);
    assert.equal(mock.toasts.at(-1).variant, 'success');
  } finally {
    ui.dispose();
    translator.dispose();
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
});

test(
  'Real Extenra v3.9.3 SDK createTestHost verifies theme, files, toast/confirm, and security.redactText parity',
  { skip: resolveExtenraRoot() || process.env.CI === 'true' ? false : 'Sibling extenra repo not present locally' },
  async () => {
    const extenraRoot = resolveExtenraRoot();
    if (!extenraRoot) {
      assert.fail('Sibling extenra repository is required to run real Extenra SDK parity tests in CI');
    }
  const sdk = require(path.join(extenraRoot, 'packages', 'sdk', 'src', 'test-host.js'));
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'addon-manifest.v3.json'), 'utf8'));
  assert.equal(manifest.version, '4.1.0');
  assert.equal(manifest.permissions.ui.dialogs, true);

  const host = sdk.createTestHost({
    surface: 'desktop',
    hostVersion: '4.1.0',
    themeMode: 'light',
    initialSettings: {
      'ko-thought-translator': {
        schemaVersion: 1,
        enabled: true,
        translateThinking: true,
        showThinking: true,
        translateStaticUi: true,
        provider: 'google-translate',
      },
    },
  });

  let mountedCtx = null;
  await host.mountPlugin(manifest, (ctx) => {
    mountedCtx = ctx;
  });

  const adapted = createHostCapabilityAdapter(mountedCtx);
  assert.equal(adapted.theme.available, true);
  assert.equal(adapted.theme.getMode(), 'light');
  assert.match(adapted.theme.getTokenCss(), /--ag-/);
  assert.equal(adapted.files.available, true);
  assert.equal(adapted.uiFeedback.hasToast, true);
  assert.equal(adapted.uiFeedback.hasConfirm, true);
  assert.equal(adapted.security.available, true);
  const redacted = adapted.security.redactText('Authorization: Bearer supersecretvalue123456');
  assert.equal(redacted.includes('supersecretvalue123456'), false);

  const toastHandle = adapted.uiFeedback.showToast({ message: 'Extenra SDK 토스트 테스트', variant: 'info' });
  assert.ok(toastHandle && typeof toastHandle.dismiss === 'function');
  toastHandle.dismiss();

  assert.equal(adapted.remoteBridge.available, true);
  assert.equal(adapted.remoteBridge.canOpenDialog, true);
  assert.equal(adapted.externalNav.available, true);
  assert.equal(adapted.clipboard.available, true);
  assert.equal(adapted.getLayoutMode(), 'desktop');
  const safeStyle = adapted.createStyleElementSafe('.x { color: red; }');
  assert.ok(safeStyle && typeof safeStyle === 'object');

  assert.equal(host.disposePlugin('ko-thought-translator'), true);
});

test('remoteBridge, openExternal, clipboard, layoutMode, and createStyleElementSafe facades & Quick Settings UI integration', async () => {
  // 1. Missing / throwing / invalid URL boundary checks on facades
  const noBridge = createRemoteBridgeFacade(null);
  assert.equal(noBridge.available, false);
  assert.equal(noBridge.canOpenDialog, false);
  assert.deepEqual(noBridge.getState(), { available: false, connected: false, baseUrl: null });
  assert.equal(typeof noBridge.onChange(() => {}), 'function');
  assert.equal(noBridge.openDialog().reason, 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE');

  const noNav = createExternalNavFacade(null);
  assert.equal(noNav.available, false);
  assert.equal((await noNav.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_UNAVAILABLE');

  const noClip = createClipboardFacade(null);
  assert.equal(noClip.available, false);
  assert.equal((await noClip.writeText('abc')).reason, 'ERR_CLIPBOARD_UNAVAILABLE');

  assert.equal(readHostLayoutMode(null), 'desktop');
  assert.equal(readHostLayoutMode({ env: { layoutMode: 'mobile' } }), 'mobile');
  assert.equal(readHostLayoutMode({ env: { layoutMode: 'compact' } }), 'compact');
  assert.equal(readHostLayoutMode({ env: { layoutMode: 'unknown' } }), 'desktop');

  const throwingExtras = {
    env: {
      get layoutMode() { throw new Error('boom'); },
      getRemoteBridgeState() { throw new Error('boom'); },
      onRemoteBridgeChange() { throw new Error('boom'); },
      openExternal() { throw new Error('open boom'); },
    },
    ui: {
      openHostBridgeDialog() { throw new Error('dialog boom'); },
      createStyleElementSafe() { throw new Error('style boom'); },
    },
    clipboard: {
      writeText() { throw new Error('clip boom'); },
    },
  };
  assert.equal(readHostLayoutMode(throwingExtras), 'desktop');
  const badBridge = createRemoteBridgeFacade(throwingExtras);
  assert.deepEqual(badBridge.getState(), { available: false, connected: false, baseUrl: null });
  assert.equal(typeof badBridge.onChange(() => {}), 'function');
  assert.equal(typeof badBridge.onChange(null), 'function');
  assert.equal(badBridge.openDialog().reason, 'ERR_HOST_BRIDGE_DIALOG_FAILED');

  const badNav = createExternalNavFacade(throwingExtras);
  assert.equal((await badNav.openExternal('not-a-url')).reason, 'ERR_INVALID_EXTERNAL_URL');
  assert.equal((await badNav.openExternal('http://insecure.example')).reason, 'ERR_EXTERNAL_HTTPS_REQUIRED');
  assert.equal((await badNav.openExternal('javascript:alert(1)')).reason, 'ERR_EXTERNAL_HTTPS_REQUIRED');
  assert.equal((await badNav.openExternal('https://github.com/jaeseongs95/antigravity-ko-translator')).reason, 'ERR_OPEN_EXTERNAL_FAILED');

  const badClip = createClipboardFacade(throwingExtras);
  assert.equal((await badClip.writeText('hi')).reason, 'ERR_CLIPBOARD_WRITE_FAILED');

  // 2. End-to-end Quick Settings UI with Remote Web bridge status, openExternal release button, clipboard diagnostics, layoutMode, createStyleElementSafe
  const win = new Window({ url: 'https://antigravity.google.com/r/session-2' });
  const doc = win.document;
  globalThis.__testDoc = doc;

  const mock = createV3MockContext({ initialMode: 'dark' });
  const bridgeListeners = new Set();
  let bridgeState = { available: true, connected: false, baseUrl: null };
  let dialogOpenCount = 0;
  let dialogOk = true;
  const openedUrls = [];
  let openExternalOk = true;
  const copiedTexts = [];
  let clipboardOk = true;
  let safeStyleCalls = 0;

  mock.v3Ctx.env.surface = 'remote-web';
  mock.v3Ctx.env.layoutMode = 'mobile';
  mock.v3Ctx.env.getRemoteBridgeState = () => bridgeState;
  mock.v3Ctx.env.onRemoteBridgeChange = (cb) => {
    bridgeListeners.add(cb);
    return () => bridgeListeners.delete(cb);
  };
  mock.v3Ctx.env.openExternal = async (url) => {
    openedUrls.push(url);
    return openExternalOk ? { ok: true, reason: null } : { ok: false, reason: 'ERR_POPUP_BLOCKED' };
  };
  mock.v3Ctx.ui.openHostBridgeDialog = () => {
    dialogOpenCount += 1;
    return dialogOk ? { ok: true, reason: null } : { ok: false, reason: 'ERR_BRIDGE_UNAVAILABLE' };
  };
  mock.v3Ctx.ui.createStyleElementSafe = (cssText) => {
    safeStyleCalls += 1;
    const el = doc.createElement('style');
    el.textContent = cssText;
    el.setAttribute('data-host-safe-style', '1');
    return el;
  };
  mock.v3Ctx.clipboard = {
    async writeText(text) {
      copiedTexts.push(text);
      return clipboardOk ? { ok: true, reason: null } : { ok: false, reason: 'ERR_CLIPBOARD_DENIED' };
    },
  };
  mock.v3Ctx.updates = {
    getStatus: async () => ({
      ok: true,
      supported: true,
      updateAvailable: true,
      currentVersion: '3.10.0',
      latestVersion: '3.11.0',
      releaseUrl: 'https://github.com/jaeseongs95/antigravity-ko-translator/releases/tag/v3.11.0',
      reason: null,
    }),
    check: async () => ({ ok: true, supported: true, updateAvailable: false, currentVersion: '3.10.0', latestVersion: '3.10.0', reason: null }),
    requestUpdate: async () => ({ ok: true, supported: true, applied: false, reason: null }),
    onStatusChange: () => () => {},
  };

  const translator = createKoTranslator({
    win,
    doc,
    hostCapability: mock.v3Ctx,
    fetchFn: async () => ({ ok: true, json: async () => [[['번역']]] }),
  });
  const ui = createQuickSettingsUi({
    win,
    doc,
    translator,
    hostCapability: mock.v3Ctx,
  });

  try {
    translator.start();
    ui.start();
    ui.openModal();
    await new Promise((r) => setTimeout(r, 30));

    const root = ui.getOpenModalRoot();
    const card = root.querySelector('[data-testid="ko-qs-card"]');
    assert.equal(card.getAttribute('data-layout'), 'mobile');
    assert.ok(safeStyleCalls >= 2, 'must use host createStyleElementSafe for token and modal styles');
    assert.ok(root.querySelector('style[data-host-safe-style="1"]'));

    // Remote Bridge bar starts disconnected with connect button
    const bridgeBar = root.querySelector('[data-testid="ko-qs-bridge-bar"]');
    const bridgeStatus = root.querySelector('[data-testid="ko-qs-bridge-status"]');
    const bridgeBtn = root.querySelector('[data-testid="ko-qs-bridge-connect"]');
    assert.equal(bridgeBar.hidden, false);
    assert.equal(bridgeStatus.getAttribute('data-state'), 'disconnected');
    assert.equal(bridgeBtn.hidden, false);

    // Click connect -> opens host bridge dialog
    bridgeBtn.click();
    assert.equal(dialogOpenCount, 1);

    // Failed dialog open surfaces error toast & feedback
    dialogOk = false;
    bridgeBtn.click();
    assert.equal(mock.toasts.at(-1).variant, 'error');
    dialogOk = true;

    // Live bridge connected event updates bar and hides connect button
    bridgeState = { available: true, connected: true, baseUrl: 'http://127.0.0.1:4243' };
    for (const cb of Array.from(bridgeListeners)) cb(bridgeState);
    assert.equal(bridgeStatus.getAttribute('data-state'), 'connected');
    assert.equal(bridgeBtn.hidden, true);

    // Release notes button opens HTTPS releaseUrl via ctx.env.openExternal
    const releaseBtn = root.querySelector('[data-testid="ko-qs-update-release"]');
    assert.equal(releaseBtn.hidden, false);
    releaseBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(openedUrls.length, 1);
    assert.equal(openedUrls[0], 'https://github.com/jaeseongs95/antigravity-ko-translator/releases/tag/v3.11.0');

    // Failed openExternal emits error toast
    openExternalOk = false;
    releaseBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(mock.toasts.at(-1).variant, 'error');
    openExternalOk = true;

    // Copy diagnostics via ctx.clipboard.writeText (redacted JSON, zero secrets)
    const copyDiagBtn = root.querySelector('[data-testid="ko-qs-copy-diag"]');
    assert.equal(copyDiagBtn.hidden, false);
    copyDiagBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(copiedTexts.length, 1);
    const diagJson = JSON.parse(copiedTexts[0]);
    assert.equal(diagJson.pluginId, 'ko-thought-translator');
    assert.equal(diagJson.layoutMode, 'mobile');
    assert.equal(mock.toasts.at(-1).variant, 'success');

    // Clipboard failure shows error toast & feedback
    clipboardOk = false;
    copyDiagBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').getAttribute('data-kind'), 'err');
    assert.equal(mock.toasts.at(-1).variant, 'error');

    // Closing modal unsubscribes bridge listener cleanly
    ui.closeModal();
    assert.equal(bridgeListeners.size, 0);
  } finally {
    ui.dispose();
    translator.dispose();
    delete globalThis.__testDoc;
    win.happyDOM.close();
  }
});
