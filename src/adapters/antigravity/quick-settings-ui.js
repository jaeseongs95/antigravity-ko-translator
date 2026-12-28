'use strict';

/**
 * Antigravity Statusbar Item & Tier-2 Declarative Closed Shadow DOM Quick Settings Controller
 * (Extenra v6.1.0 — `AddonContextV3` / `AddonManifest.v4`, `permissions.ui.canvas: false`).
 *
 * - Strictly ZERO raw DOM construction (`createElement`, `attachShadow`, `<style>` = 0).
 * - Uses Tier-1 `ctx.ui.registerStatusItem`, `ctx.ui.registerSettingsPage` (declarative schema),
 *   and `ctx.ui.registerCommand` (`open-quick-settings`, `toggle-engine`).
 * - Uses Tier-2 `ctx.ui.openModal({ tree, state, onChange, onAction, onClose })` backed by
 *   Extenra v6.1.0 Closed Shadow DOM (`element: null`, `bodyEl: null`, `getElementById: () => null`).
 * - Cloud API keys use `inputType: 'password'` (write-only via `ctx.secrets`) so Extenra v6.1.0
 *   `TestHarnessV1` automatically masks secrets in read-only state snapshots.
 */

const {
  BUILTIN_PROVIDER_ID,
  DEFAULT_PROVIDER_ID,
  LOCAL_LLM_FORMAT,
  LOCAL_LLM_FORMAT_ALIAS,
  HOST_SURFACE,
  SECRETS_PERSISTENCE_MODE,
  UI_TOAST_VARIANT,
  UI_FEEDBACK_KIND,
  DIAGNOSTIC_CATEGORY,
} = require('../../core/enums');
const { stripTrailingSlashes, validateTranslationEndpointUrl } = require('../translators/endpoint-validator');
const {
  DEFAULT_LLM_CONFIG,
  DEFAULT_CLOUD_API_CONFIG,
  getCloudPreset,
  getCloudSecretKeyForPreset,
} = require('../translators/default-providers');
const {
  validateCloudApiConfig,
  fetchCloudApiModels,
  probeCloudApiConnection,
  redactSensitiveText,
} = require('../translators/cloud-api');
const {
  SETTINGS_BACKUP_MAX_BYTES,
  SETTINGS_BACKUP_FILENAME,
  buildExportableSettingsPayload,
  parseAndValidateImportedSettingsJson,
} = require('./settings-backup');
const {
  hasForbiddenSecretUrlParam,
  sanitizeDiagnosticObject,
} = require('../../core/secret-redactor');
const qsFormatters = require('./quick-settings-formatters');
const {
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  MODAL_CSS,
  HOST_APPROVAL_UPDATE_REASONS,
} = qsFormatters;
const {
  CLOUD_CUSTOM_MODEL_VALUE,
  MAX_SEGMENTED_LABEL_CHARS,
  QUICK_SETTINGS_NODE_IDS,
  QUICK_SETTINGS_ACTION_IDS,
  truncateDisplayLabel,
  buildCloudModelSelectOptions,
  buildQuickSettingsSchema,
} = require('./quick-settings-schema');

const MAX_FETCHED_MODELS_CACHE = 24;
const MAX_HOST_REGISTRATION_ERRORS = 50;
const SAFE_EXPORT_JSON_MIME = 'application/json';

function abortControllerSafe(ac) {
  if (!ac || typeof ac.abort !== 'function') return false;
  if (ac.signal && ac.signal.aborted) return true;
  try {
    ac.abort();
    return true;
  } catch (err) {
    return Boolean(err && err.name === 'AbortError');
  }
}

function computeStatusBadgeView(status) {
  const safe = status && typeof status === 'object' ? status : {};
  if (safe.lastError && !safe.enabled) {
    return { text: '설정 오류', variant: 'danger' };
  }
  if (!safe.enabled) {
    return { text: '꺼짐', variant: 'default' };
  }
  if (!qsFormatters.isTranslationActiveStatus(safe)) {
    return { text: '번역 꺼짐', variant: 'default' };
  }
  if (safe.provider === BUILTIN_PROVIDER_ID.LOCAL_LLM) {
    return { text: '활성 · 로컬 LLM', variant: 'success' };
  }
  if (safe.provider === BUILTIN_PROVIDER_ID.CLOUD_API) {
    return { text: '활성 · 외부 API', variant: 'success' };
  }
  if (safe.provider === BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE) {
    return { text: '활성 · 구글 번역', variant: 'success' };
  }
  const safeProvider = truncateDisplayLabel(safe.provider || '커스텀', MAX_SEGMENTED_LABEL_CHARS);
  return { text: `활성 · ${safeProvider}`, variant: 'success' };
}

function makeModelCacheKey(presetId, baseUrl) {
  return `${presetId}|${stripTrailingSlashes(String(baseUrl || '').trim())}`;
}

/**
 * Creates the Extenra v6.1.0 Tier-1/Tier-2 Declarative Quick Settings UI controller.
 *
 * @param {{ win?: (Window & typeof globalThis) | null, doc?: Document | null, translator: Record<string, Function>, hostCapability?: Record<string, unknown> | null, fetchFn?: Function | null }} [options]
 * @returns {Record<string, Function>}
 */
function createQuickSettingsUi({
  win = typeof window !== 'undefined' ? window : null,
  doc = null,
  translator,
  hostCapability = null,
  fetchFn = null,
} = {}) {
  const targetWin = win;
  const targetDoc = doc || (targetWin && targetWin.document) || null;
  if (!targetWin || !targetDoc || !translator) {
    throw new Error('createQuickSettingsUi requires win, doc, and translator');
  }

  const rawV3Candidate =
    hostCapability && typeof hostCapability === 'object'
      ? hostCapability.v3 && typeof hostCapability.v3 === 'object'
        ? hostCapability.v3
        : hostCapability
      : null;
  const v3Ctx =
    rawV3Candidate &&
    typeof rawV3Candidate === 'object' &&
    rawV3Candidate.apiVersion === 3 &&
    rawV3Candidate.ui &&
    typeof rawV3Candidate.ui === 'object' &&
    rawV3Candidate.lifecycle &&
    typeof rawV3Candidate.lifecycle === 'object'
      ? rawV3Candidate
      : null;

  const effectiveFetch =
    typeof fetchFn === 'function'
      ? fetchFn
      : typeof targetWin.fetch === 'function'
        ? (url, init) => targetWin.fetch(url, init)
        : typeof fetch === 'function'
          ? (url, init) => fetch(url, init)
          : null;

  const hostLifecycle =
    (hostCapability && hostCapability.lifecycle && typeof hostCapability.lifecycle === 'object'
      ? hostCapability.lifecycle
      : null) ||
    (v3Ctx && v3Ctx.lifecycle && typeof v3Ctx.lifecycle === 'object' ? v3Ctx.lifecycle : null);

  function managedSetTimeout(fn, delayMs) {
    if (hostLifecycle && typeof hostLifecycle.setTimeout === 'function') {
      return hostLifecycle.setTimeout(() => {
        if (typeof fn === 'function') fn();
      }, delayMs);
    }
    if (typeof targetWin.setTimeout === 'function') {
      return targetWin.setTimeout(() => {
        if (typeof fn === 'function') fn();
      }, delayMs);
    }
    return setTimeout(() => {
      if (typeof fn === 'function') fn();
    }, delayMs);
  }

  function managedClearTimeout(id) {
    if (id === null || id === undefined) return;
    if (hostLifecycle && typeof hostLifecycle.clearTimeout === 'function') {
      try {
        hostLifecycle.clearTimeout(id);
        return;
      } catch {
        // Fall through to window timer cleanup.
      }
    }
    try {
      if (typeof targetWin.clearTimeout === 'function') {
        targetWin.clearTimeout(id);
      } else {
        clearTimeout(id);
      }
    } catch {
      // Best-effort timer teardown.
    }
  }

  function createLinkedAbortController(timeoutMs) {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    if (!ac) {
      return { signal: undefined, abort() {}, cleanup() {} };
    }
    const lifecycleSignal =
      hostLifecycle && hostLifecycle.signal && typeof hostLifecycle.signal === 'object'
        ? hostLifecycle.signal
        : null;
    const { signal, onExternalAbort } = qsFormatters.composeAbortWithExternalSignal(ac, lifecycleSignal);
    const timer = managedSetTimeout(() => {
      abortControllerSafe(ac);
    }, timeoutMs);
    return {
      signal,
      abort() {
        abortControllerSafe(ac);
      },
      cleanup() {
        managedClearTimeout(timer);
        if (onExternalAbort && lifecycleSignal && typeof lifecycleSignal.removeEventListener === 'function') {
          try {
            lifecycleSignal.removeEventListener('abort', onExternalAbort);
          } catch (err) {
            recordHostRegistrationError('lifecycle.removeAbortListener', err);
          }
        }
      },
    };
  }

  const uiFeedback = qsFormatters.resolveUiFeedbackFacade(hostCapability, v3Ctx ? { ui: v3Ctx.ui } : null);
  const securityFacade = qsFormatters.resolveSecurityFacade(
    hostCapability,
    v3Ctx ? { security: v3Ctx.security } : null
  );
  const filesFacade = qsFormatters.resolveFilesFacade(hostCapability, v3Ctx ? { files: v3Ctx.files } : null);
  const remoteBridgeFacade = qsFormatters.resolveRemoteBridgeFacade(
    hostCapability,
    v3Ctx ? { env: v3Ctx.env, ui: v3Ctx.ui } : null
  );
  const externalNavFacade = qsFormatters.resolveExternalNavFacade(
    hostCapability,
    v3Ctx ? { env: v3Ctx.env } : null
  );
  const clipboardFacade = qsFormatters.resolveClipboardFacade(
    hostCapability,
    v3Ctx ? { clipboard: v3Ctx.clipboard } : null
  );
  const updatesFacade = qsFormatters.resolveUpdatesFacade(
    hostCapability,
    v3Ctx ? { updates: v3Ctx.updates } : null
  );
  const secretsFacade = qsFormatters.resolveSecretsFacade(
    hostCapability,
    v3Ctx ? { secrets: v3Ctx.secrets, env: v3Ctx.env } : null
  );

  function redactUiText(raw) {
    return '' + redactSensitiveText(raw, securityFacade.available ? securityFacade.redactText : null);
  }

  function getToggleEngineCommandLabel() {
    try {
      const cfg = translator.getConfigSnapshot();
      const targetName =
        cfg && (cfg.provider === BUILTIN_PROVIDER_ID.LOCAL_LLM || cfg.provider === BUILTIN_PROVIDER_ID.CLOUD_API)
          ? '구글 번역'
          : '로컬 LLM';
      return `번역 엔진 전환 (→ ${targetName})`;
    } catch {
      return '번역 엔진 전환 (구글 ↔ 로컬 LLM)';
    }
  }

  let started = false;
  let disposed = false;
  let v3StatusItemHandle = null;
  let v3ToggleCommandHandle = null;
  let v3SettingsPageHandle = null;
  let shiftKeyDown = false;
  let lastPointerShift = false;
  let saveInProgress = false;
  let unsubStatus = null;

  let activePortal = null;
  let activeSurface = null; // 'modal' | 'settings-page' | null
  let activeSession = null;
  const sessionCleanups = [];
  const fetchedModelsCache = new Map();
  let activeModelFetchAbort = null;
  let activeCloudTestAbort = null;
  let lastUpdateInfo = null;
  let modelFetchToken = null;
  let llmTestToken = null;
  let cloudTestToken = null;
  let deleteToken = null;
  let keyStatusToken = null;
  let updateSeq = 0;
  const cleanupListeners = [];
  const hostRegistrations = [];
  const hostRegistrationErrors = [];

  function recordHostRegistrationError(area, err) {
    const code = qsFormatters.sanitizeUiErrorCode(err, 'ERR_HOST_REGISTRATION_FAILED', securityFacade);
    if (hostRegistrationErrors.length >= MAX_HOST_REGISTRATION_ERRORS) {
      hostRegistrationErrors.shift();
    }
    hostRegistrationErrors.push(Object.freeze({ area, code }));
  }

  function registerListenerOnTarget(isDocument, type, fn, opts) {
    const target = isDocument ? targetDoc : targetWin;
    if (!target) return;
    if (hostLifecycle && typeof hostLifecycle.addManagedListener === 'function') {
      try {
        const unsub = hostLifecycle.addManagedListener(target, type, fn, opts);
        if (typeof unsub === 'function') {
          cleanupListeners.push(unsub);
          return;
        }
        if (unsub && typeof unsub.dispose === 'function') {
          cleanupListeners.push(() => unsub.dispose());
          return;
        }
      } catch {
        // Fall back to direct target listener registration if managed wrapper rejects mock targets
      }
    }
    if (typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn, opts);
    cleanupListeners.push(() => {
      try {
        if (typeof target.removeEventListener === 'function') {
          target.removeEventListener(type, fn, opts);
        }
      } catch (err) {
        recordHostRegistrationError(`removeEventListener.${type}`, err);
      }
    });
  }

  function teardownActiveSession() {
    const sess = activeSession;
    activeSession = null;
    modelFetchToken = {};
    cloudTestToken = {};
    llmTestToken = {};
    deleteToken = {};
    keyStatusToken = {};
    updateSeq += 1;
    lastUpdateInfo = null;
    fetchedModelsCache.clear();
    if (activeModelFetchAbort) {
      activeModelFetchAbort.abort();
      activeModelFetchAbort = null;
    }
    if (activeCloudTestAbort) {
      activeCloudTestAbort.abort();
      activeCloudTestAbort = null;
    }
    while (sessionCleanups.length > 0) {
      const fn = sessionCleanups.pop();
      try {
        if (typeof fn === 'function') fn();
      } catch (err) {
        recordHostRegistrationError('sessionCleanup', err);
      }
    }
    if (!sess) return;
    sess.closed = true;
    sess.form.cloudApiKeyDraft = '';
  }

  function buildSessionSchemaAndState(sess) {
    const st = translator.getStatus();
    const badge = computeStatusBadgeView(st);
    const f = sess.form;
    const vm = {
      statusBadgeVariant: badge.variant,
      statusBadgeText: badge.text,
      cacheSummaryText: `번역 캐시 ${Number(st && st.cacheSize) || 0}건`,
      errorBannerText: sess.errorBannerText,
      bridgeConnected: sess.bridgeConnected,
      bridgeStatusText: sess.bridgeStatusText,
      provider: f.provider,
      customProviders: sess.customProviders,
      llmTestKind: sess.llmTestKind,
      llmTestText: sess.llmTestText,
      cloudPreset: f.cloudPreset,
      cloudModel: f.cloudModel,
      cloudModelSelection: f.cloudModelSelection,
      cloudModelOptions: sess.cloudModelOptions,
      cloudKeyStatusVariant: sess.cloudKeyStatusVariant,
      cloudKeyStatusText: sess.cloudKeyStatusText,
      cloudModelsLoading: sess.cloudModelsLoading,
      cloudTestKind: sess.cloudTestKind,
      cloudTestText: sess.cloudTestText,
      updateStatusKind: sess.updateStatusKind,
      updateStatusText: sess.updateStatusText,
      updateHostHintText: sess.updateHostHintText,
      feedbackKind: sess.feedbackKind,
      feedbackText: sess.feedbackText,
    };

    const state = {
      hasErrorBanner: Boolean(sess.hasErrorBanner),
      busySaveOrRecover: Boolean(saveInProgress || sess.recovering),
      showRemoteBridge: Boolean(sess.showRemoteBridge),
      showBridgeConnectBtn: Boolean(sess.showBridgeConnectBtn),
      provider: '' + (f.provider || DEFAULT_PROVIDER_ID),
      llmApiFormat: '' + (f.llmApiFormat === LOCAL_LLM_FORMAT.OPENAI ? 'openai' : 'ollama'),
      llmBaseUrl: '' + (f.llmBaseUrl || ''),
      llmModel: '' + (f.llmModel || ''),
      llmTimeoutMs: '' + (f.llmTimeoutMs || '15000'),
      llmAllowRemoteHttps: Boolean(f.llmAllowRemoteHttps),
      llmTesting: Boolean(sess.llmTesting),
      cloudPreset: '' + (f.cloudPreset || 'openai'),
      cloudBaseUrl: '' + (f.cloudBaseUrl || ''),
      cloudKeyDeleteDisabled: Boolean(!secretsFacade.available || !sess.cloudKeyExists || sess.cloudKeyDeleting),
      cloudApiKeyDraft: '' + (f.cloudApiKeyDraft || ''),
      secretsUnavailable: Boolean(!secretsFacade.available),
      cloudModelSelection: '' + (f.cloudModelSelection || ''),
      cloudModel: '' + (f.cloudModel || ''),
      cloudModelsBtnDisabled: Boolean(!secretsFacade.available || sess.cloudModelsLoading),
      cloudTimeoutMs: '' + (f.cloudTimeoutMs || '20000'),
      cloudTestBtnDisabled: Boolean(!secretsFacade.available || sess.cloudTesting),
      translateStaticUi: Boolean(f.translateStaticUi),
      translateThinking: Boolean(f.translateThinking),
      showThinking: Boolean(f.showThinking),
      showUpdatesBar: Boolean(sess.showUpdatesBar),
      hasUpdateHostHint: Boolean(sess.updateHostHintText),
      hasReleaseUrl: Boolean(sess.activeReleaseUrl && externalNavFacade.available),
      updateReleaseOpening: Boolean(sess.updateReleaseOpening),
      updateBusy: Boolean(sess.updateBusy),
      showUpdateApply: Boolean(sess.showUpdateApply),
      clearingCache: Boolean(sess.clearingCache),
      showBackupOrDiag: Boolean(filesFacade.available || clipboardFacade.available),
      filesAvailable: Boolean(filesFacade.available),
      exporting: Boolean(sess.exporting),
      busySaveOrImport: Boolean(saveInProgress || sess.importing),
      clipboardAvailable: Boolean(clipboardFacade.available),
      copyingDiag: Boolean(sess.copyingDiag),
      hasFeedback: Boolean(sess.feedbackText),
      saveInProgress: Boolean(saveInProgress),
      isModalSurface: activeSurface !== 'settings-page',
    };

    const tree = buildQuickSettingsSchema(vm);
    return { tree, state };
  }

  function pushSessionUpdate(sess) {
    if (!sess || sess.closed || disposed || sess !== activeSession) return;
    const { tree, state } = buildSessionSchemaAndState(sess);
    try {
      if (activeSurface === 'modal' && activePortal && typeof activePortal.update === 'function') {
        activePortal.update(tree, state);
      } else if (activeSurface === 'settings-page' && v3SettingsPageHandle && typeof v3SettingsPageHandle.update === 'function') {
        v3SettingsPageHandle.update(tree, state);
      }
    } catch {
      // Best-effort UI patch when host surface is tearing down.
    }
  }

  function setCloudTest(sess, text, kind) {
    if (!sess || sess.closed) return;
    sess.cloudTestText = '' + (text || '');
    sess.cloudTestKind = '' + (kind || 'info');
  }

  function setLlmTest(sess, text, kind) {
    if (!sess || sess.closed) return;
    sess.llmTestText = '' + (text || '');
    sess.llmTestKind = '' + (kind || 'info');
  }

  function setUpdateMsg(sess, text, kind) {
    if (!sess || sess.closed) return;
    sess.updateStatusText = '' + (text || '');
    sess.updateStatusKind = '' + (kind || 'info');
  }

  function setSessionFeedback(sess, message, kind = 'info') {
    if (!sess || sess.closed) return;
    sess.feedbackText = redactUiText(message);
    sess.feedbackKind = '' + kind;
    pushSessionUpdate(sess);
  }

  function getCachedModelsLru(key) {
    if (!fetchedModelsCache.has(key)) return null;
    const val = fetchedModelsCache.get(key);
    fetchedModelsCache.delete(key);
    fetchedModelsCache.set(key, val);
    return val;
  }

  function setCachedModelsLru(key, models) {
    if (fetchedModelsCache.has(key)) {
      fetchedModelsCache.delete(key);
    } else if (fetchedModelsCache.size >= MAX_FETCHED_MODELS_CACHE) {
      const oldestKey = fetchedModelsCache.keys().next().value;
      if (oldestKey !== undefined) fetchedModelsCache.delete(oldestKey);
    }
    fetchedModelsCache.set(key, models);
  }

  function applyCloudModelOptions(sess, models, desiredModel, { preserveCustomMode = false } = {}) {
    const options = buildCloudModelSelectOptions(models, desiredModel, preserveCustomMode);
    sess.cloudModelOptions = options;
    const targetModel = String(desiredModel || '').trim();
    const realOptions = options.filter((o) => o.value && o.value !== CLOUD_CUSTOM_MODEL_VALUE && !o.disabled);
    if (preserveCustomMode) {
      sess.form.cloudModelSelection = CLOUD_CUSTOM_MODEL_VALUE;
    } else if (realOptions.length === 0) {
      sess.form.cloudModelSelection = '';
      sess.form.cloudModel = '';
    } else {
      const hasTarget = Boolean(targetModel && realOptions.some((o) => o.value === targetModel));
      const activeId = hasTarget ? targetModel : realOptions[0].value;
      sess.form.cloudModelSelection = activeId;
      sess.form.cloudModel = activeId;
    }
  }

  function readValidatedLlmInput(sess) {
    const rawUrl = String(sess.form.llmBaseUrl || '').trim();
    const allowRemoteHttps = Boolean(sess.form.llmAllowRemoteHttps);
    if (hasForbiddenSecretUrlParam(rawUrl)) {
      throw new Error('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
    }
    const parsedUrl = validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps });
    const rawTimeout = Number(sess.form.llmTimeoutMs);
    if (!Number.isFinite(rawTimeout) || rawTimeout < 1000 || rawTimeout > 120000) {
      throw new Error('ERR_INVALID_LLM_TIMEOUT_MS');
    }
    const model = String(sess.form.llmModel || '').trim().slice(0, 128) || 'gemma3:4b';
    const apiFormat = sess.form.llmApiFormat === LOCAL_LLM_FORMAT.OPENAI ? 'openai' : 'ollama';
    return {
      baseUrl: stripTrailingSlashes(parsedUrl.href),
      model,
      apiFormat,
      allowRemoteHttps,
      timeoutMs: Math.floor(rawTimeout),
    };
  }

  function readValidatedCloudInput(sess) {
    const modelValue = String(sess.form.cloudModel || '').trim();
    if (!modelValue) {
      throw new Error('ERR_CLOUD_API_MODEL_REQUIRED');
    }
    const validated = validateCloudApiConfig(
      {
        preset: sess.form.cloudPreset,
        baseUrl: String(sess.form.cloudBaseUrl || '').trim(),
        model: modelValue,
        timeoutMs: Number(sess.form.cloudTimeoutMs),
      },
      { requireModel: true }
    );
    return {
      preset: validated.preset,
      baseUrl: validated.baseUrl,
      model: validated.model,
      timeoutMs: validated.timeoutMs,
    };
  }

  async function persistPendingCloudSecretIfEntered(sess) {
    const targetPresetId = sess.form.cloudPreset;
    const rawKey = String(sess.form.cloudApiKeyDraft || '').trim();
    if (!rawKey) return { saved: false, ok: true };
    if (!secretsFacade.available) {
      return { saved: false, ok: false, reason: 'ERR_SECRETS_UNAVAILABLE' };
    }
    const secretKey = getCloudSecretKeyForPreset(targetPresetId);
    let res;
    try {
      res = await secretsFacade.set(secretKey, rawKey);
    } catch (err) {
      const secCode = qsFormatters.sanitizeUiErrorCode(err, 'ERR_SECRETS_SAVE_FAILED', securityFacade);
      return {
        saved: false,
        ok: false,
        reason: secCode,
        diagnostic: sanitizeDiagnosticObject(null, DIAGNOSTIC_CATEGORY.AUTH),
      };
    }
    if (!res || res.ok !== true) {
      const secCode = qsFormatters.sanitizeUiErrorCode(res, 'ERR_SECRETS_SAVE_FAILED', securityFacade);
      return {
        saved: false,
        ok: false,
        reason: secCode,
        diagnostic: sanitizeDiagnosticObject(
          res && typeof res === 'object' ? res.diagnostic : null,
          DIAGNOSTIC_CATEGORY.AUTH
        ),
      };
    }
    if (!disposed && !sess.closed && sess.form.cloudPreset === targetPresetId && String(sess.form.cloudApiKeyDraft || '').trim() === rawKey) {
      sess.form.cloudApiKeyDraft = '';
    }
    if (!disposed && !sess.closed && sess.form.cloudPreset === targetPresetId) {
      await refreshCloudKeyStatus(sess, { autoLoadModels: false });
    }
    return { saved: true, ok: true };
  }

  async function loadVendorCloudModels(sess, { silent = false } = {}) {
    const reqToken = {};
    modelFetchToken = reqToken;
    if (activeModelFetchAbort) {
      activeModelFetchAbort.abort();
      activeModelFetchAbort = null;
    }
    let reqCtrl = null;
    try {
      if (!secretsFacade.available) {
        if (!silent) {
          setCloudTest(sess, 'Extenra v6.1.0 이상 호스트의 시크릿 저장소가 필요합니다.', 'err');
        }
        return false;
      }
      if (!effectiveFetch) {
        if (!silent) {
          setCloudTest(sess, 'fetch API를 사용할 수 없습니다.', 'err');
        }
        return false;
      }
      const activePresetId = '' + sess.form.cloudPreset;
      const presetObj = getCloudPreset(activePresetId);
      const presetBaseUrl = '' + presetObj.baseUrl;
      const activeBaseUrl = '' + (String(sess.form.cloudBaseUrl || '').trim() || presetBaseUrl);
      const normalizedActiveBaseUrl = stripTrailingSlashes(activeBaseUrl);
      const cacheKey = makeModelCacheKey(activePresetId, activeBaseUrl);
      if (!silent) {
        const secretSave = await persistPendingCloudSecretIfEntered(sess);
        if (reqToken !== modelFetchToken || disposed || sess.closed) return false;
        if (!secretSave.ok) {
          setCloudTest(sess, qsFormatters.formatErrorMessage(secretSave, securityFacade), 'err');
          return false;
        }
      }
      let hasKey = false;
      try {
        hasKey = Boolean(await secretsFacade.has(getCloudSecretKeyForPreset(activePresetId)));
      } catch (err) {
        if (reqToken !== modelFetchToken || disposed || sess.closed) return false;
        if (!silent) {
          setCloudTest(
            sess,
            qsFormatters.formatUiInputOrProbeError(err, securityFacade, {
              fallbackCode: 'ERR_SECRETS_READ_FAILED',
              prefix: 'API 키 확인 실패',
            }),
            'err'
          );
        }
        return false;
      }
      if (reqToken !== modelFetchToken || disposed || sess.closed) return false;
      if (!hasKey) {
        if (!silent) {
          setCloudTest(sess, 'API 키를 입력한 뒤 [불러오기]를 눌러 주세요.', 'err');
        }
        return false;
      }

      sess.cloudModelsLoading = true;
      if (!silent) {
        setCloudTest(sess, 'API 제공자에서 모델 목록을 불러오는 중...', 'info');
      }
      pushSessionUpdate(sess);

      reqCtrl = createLinkedAbortController(10000);
      activeModelFetchAbort = reqCtrl;
      const res = await fetchCloudApiModels({
        config: {
          preset: activePresetId,
          baseUrl: activeBaseUrl,
          model: String(sess.form.cloudModel || '').trim(),
          timeoutMs: Number(sess.form.cloudTimeoutMs) || 20000,
        },
        fetchFn: effectiveFetch,
        signal: reqCtrl.signal,
      });
      const currentBaseUrl = stripTrailingSlashes(String(sess.form.cloudBaseUrl || '').trim() || presetBaseUrl);
      if (
        reqToken !== modelFetchToken ||
        disposed ||
        sess.closed ||
        sess.form.cloudPreset !== activePresetId ||
        currentBaseUrl !== normalizedActiveBaseUrl
      ) {
        return false;
      }
      if (res.ok && Array.isArray(res.models) && res.models.length > 0) {
        setCachedModelsLru(cacheKey, res.models);
        const preserveCustom = sess.form.cloudModelSelection === CLOUD_CUSTOM_MODEL_VALUE;
        applyCloudModelOptions(sess, res.models, sess.form.cloudModel, { preserveCustomMode: preserveCustom });
        if (!silent) {
          setCloudTest(sess, `모델 목록 ${res.models.length}개를 불러왔습니다.`, 'ok');
        }
        return true;
      }
      if (!silent) {
        setCloudTest(sess, qsFormatters.formatCloudResultFailure('모델 목록 불러오기 실패', res, securityFacade), 'err');
      }
      return false;
    } catch (err) {
      if (reqToken === modelFetchToken && !disposed && !sess.closed && !silent) {
        setCloudTest(
          sess,
          qsFormatters.formatUiInputOrProbeError(err, securityFacade, {
            fallbackCode: 'ERR_CLOUD_API_REQUEST_FAILED',
            prefix: '모델 목록 불러오기 실패',
          }),
          'err'
        );
      }
      return false;
    } finally {
      if (reqCtrl) {
        reqCtrl.cleanup();
        if (activeModelFetchAbort === reqCtrl) {
          activeModelFetchAbort = null;
        }
      }
      if (reqToken === modelFetchToken && !disposed && !sess.closed) {
        sess.cloudModelsLoading = false;
        pushSessionUpdate(sess);
      }
    }
  }

  async function refreshCloudKeyStatus(sess, { autoLoadModels = true } = {}) {
    const reqToken = {};
    keyStatusToken = reqToken;
    if (!secretsFacade.available) {
      sess.cloudKeyExists = false;
      sess.cloudKeyStatusText = 'Extenra v6.1.0+ 필요';
      sess.cloudKeyStatusVariant = 'warning';
      pushSessionUpdate(sess);
      return false;
    }
    const activePresetId = sess.form.cloudPreset;
    const secretKey = getCloudSecretKeyForPreset(activePresetId);
    try {
      const exists = Boolean(await secretsFacade.has(secretKey));
      if (reqToken !== keyStatusToken || disposed || sess.closed) return exists;
      const mode = secretsFacade.getPersistenceMode();
      sess.cloudKeyExists = exists;
      if (exists) {
        sess.cloudKeyStatusText = `저장됨 · ${qsFormatters.formatPersistenceLabel(mode)}`;
        sess.cloudKeyStatusVariant =
          mode === SECRETS_PERSISTENCE_MODE.SESSION_MEMORY || mode === SECRETS_PERSISTENCE_MODE.MEMORY
            ? 'warning'
            : 'success';
        pushSessionUpdate(sess);
        const presetObj = getCloudPreset(activePresetId);
        const presetBaseUrl = '' + presetObj.baseUrl;
        const activeBaseUrl = '' + (String(sess.form.cloudBaseUrl || '').trim() || presetBaseUrl);
        let presetUrlValid = true;
        try {
          validateCloudApiConfig({ preset: activePresetId, baseUrl: activeBaseUrl }, { requireModel: false });
        } catch {
          presetUrlValid = false;
        }
        const cacheKey = makeModelCacheKey(activePresetId, activeBaseUrl);
        if (
          presetUrlValid &&
          autoLoadModels &&
          sess.form.provider === BUILTIN_PROVIDER_ID.CLOUD_API &&
          !fetchedModelsCache.has(cacheKey)
        ) {
          void loadVendorCloudModels(sess, { silent: true });
        }
      } else {
        sess.cloudKeyStatusText = `미등록 · ${qsFormatters.formatPersistenceLabel(mode)}`;
        sess.cloudKeyStatusVariant = 'default';
        pushSessionUpdate(sess);
      }
      return exists;
    } catch {
      if (reqToken === keyStatusToken && !disposed && !sess.closed) {
        sess.cloudKeyExists = false;
        sess.cloudKeyStatusText = '확인 실패';
        sess.cloudKeyStatusVariant = 'warning';
        pushSessionUpdate(sess);
      }
      return false;
    }
  }

  function applyRemoteBridgeState(sess, bridgeState) {
    const isRemoteSurface =
      (hostCapability && hostCapability.surface === HOST_SURFACE.REMOTE_WEB) ||
      (v3Ctx && v3Ctx.env && v3Ctx.env.surface === HOST_SURFACE.REMOTE_WEB);
    if (!bridgeState || (!bridgeState.available && !isRemoteSurface)) {
      sess.showRemoteBridge = false;
      sess.showBridgeConnectBtn = false;
      return;
    }
    sess.showRemoteBridge = true;
    sess.bridgeConnected = Boolean(bridgeState.connected);
    if (bridgeState.connected) {
      sess.bridgeStatusText = '원격 호스트 브리지 연결됨 · 로컬 LLM·시크릿 연동 활성';
      sess.showBridgeConnectBtn = false;
    } else {
      sess.bridgeStatusText = '원격 호스트 브리지 미연결 · 로컬 LLM/시크릿 사용 시 연결 필요';
      sess.showBridgeConnectBtn = Boolean(remoteBridgeFacade.canOpenDialog);
    }
  }

  function composeUpdateHostHintText(sess, hostInfo) {
    const parts = [];
    const hostHint = qsFormatters.formatUpdateHostHint(hostInfo);
    if (hostHint) parts.push(hostHint);
    if (sess.updateSubscriptionHint) parts.push(sess.updateSubscriptionHint);
    return parts.join(' ');
  }

  function applyUpdateStatus(sess, info, reqSeq = null) {
    if (disposed || sess.closed) return;
    if (reqSeq !== null && reqSeq !== updateSeq) return;
    const infoCode = info ? qsFormatters.sanitizeUiErrorCode(info, 'ERR_UNKNOWN', securityFacade) : null;
    if (!info || info.supported === false || infoCode === 'ERR_UPDATE_DESKTOP_ONLY') {
      sess.showUpdatesBar = false;
      pushSessionUpdate(sess);
      return;
    }
    lastUpdateInfo = info;
    sess.showUpdatesBar = true;
    const view = qsFormatters.summarizePluginUpdateInfo(info, sess.currentVersion, securityFacade);
    setUpdateMsg(sess, view.text, view.kind);
    sess.showUpdateApply = Boolean(view.showApply);
    sess.activeReleaseUrl = qsFormatters.sanitizeOfficialReleaseUrl(info.releaseUrl);
    sess.updateHostHintText = composeUpdateHostHintText(sess, info.host || null);
    pushSessionUpdate(sess);
  }

  function syncSessionFromConfigSnapshot(sess) {
    if (!sess || sess.closed) return;
    const cfg = translator.getConfigSnapshot();
    const llmCfg = { ...DEFAULT_LLM_CONFIG, ...(cfg.llmConfig || {}) };
    const cloudCfg = { ...DEFAULT_CLOUD_API_CONFIG, ...(cfg.cloudApiConfig || {}) };
    const nextPreset = getCloudPreset(cloudCfg.preset);
    const nextPresetId = '' + nextPreset.id;
    const nextPresetBaseUrl = '' + nextPreset.baseUrl;
    let nextBaseUrl = '' + String(cloudCfg.baseUrl || nextPresetBaseUrl);
    try {
      nextBaseUrl =
        '' + validateCloudApiConfig({ preset: nextPresetId, baseUrl: nextBaseUrl }, { requireModel: false }).baseUrl;
    } catch {
      nextBaseUrl = nextPresetBaseUrl;
    }
    const savedPresetModel = String(cloudCfg.model || '').trim();
    sess.baseCloudApiConfig = {
      preset: '' + (cloudCfg.preset || 'openai'),
      baseUrl: '' + nextBaseUrl,
      model: '' + savedPresetModel,
      timeoutMs: Number(cloudCfg.timeoutMs) || 20000,
    };
    sess.customProviders = Array.isArray(cfg.customProviders) ? cfg.customProviders.slice() : [];
    sess.savedPresetId = '' + nextPreset.id;
    sess.savedPresetModel = '' + savedPresetModel;
    sess.hasErrorBanner = Boolean(cfg.failClosed);
    sess.errorBannerText = cfg.settingsMissing
      ? '설정 파일이 없어 안전 차단 상태입니다. 저장하면 기본 설정으로 복구됩니다.'
      : `설정 오류(${qsFormatters.sanitizeUiErrorCode(cfg.lastError, 'SETTINGS_FILE_CORRUPTED', securityFacade)})로 안전 차단 상태입니다.`;
    sess.form.provider = '' + (cfg.provider || DEFAULT_PROVIDER_ID);
    sess.form.llmApiFormat =
      llmCfg.apiFormat === LOCAL_LLM_FORMAT.OPENAI || llmCfg.apiFormat === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT
        ? 'openai'
        : 'ollama';
    sess.form.llmBaseUrl = '' + String(llmCfg.baseUrl || 'http://127.0.0.1:11434');
    sess.form.llmModel = '' + String(llmCfg.model || 'gemma3:4b');
    sess.form.llmTimeoutMs = '' + String(Number(llmCfg.timeoutMs) || 15000);
    sess.form.llmAllowRemoteHttps = Boolean(llmCfg.allowRemoteHttps);
    sess.form.cloudPreset = '' + nextPreset.id;
    sess.form.cloudBaseUrl = '' + nextBaseUrl;
    sess.form.cloudTimeoutMs = '' + String(Number(cloudCfg.timeoutMs) || 20000);
    sess.form.cloudApiKeyDraft = '';
    sess.form.translateStaticUi = cfg.failClosed ? true : Boolean(cfg.enabled && cfg.translateStaticUi);
    sess.form.translateThinking = cfg.failClosed ? true : Boolean(cfg.enabled && cfg.translateThinking);
    sess.form.showThinking = Boolean(cfg.showThinking);
    const cachedList = getCachedModelsLru(makeModelCacheKey(nextPresetId, nextBaseUrl)) || [];
    applyCloudModelOptions(sess, cachedList, savedPresetModel);
  }

  function createSession({ initialError = null } = {}) {
    teardownActiveSession();
    const cfg = translator.getConfigSnapshot();
    const st = translator.getStatus();
    const llmCfg = { ...DEFAULT_LLM_CONFIG, ...(cfg.llmConfig || {}) };
    const cloudCfg = { ...DEFAULT_CLOUD_API_CONFIG, ...(cfg.cloudApiConfig || {}) };
    const initPreset = getCloudPreset(cloudCfg.preset);
    const initPresetId = '' + initPreset.id;
    const initPresetBaseUrl = '' + initPreset.baseUrl;
    let initBaseUrl = '' + String(cloudCfg.baseUrl || initPresetBaseUrl);
    try {
      initBaseUrl = '' + validateCloudApiConfig({ preset: initPresetId, baseUrl: initBaseUrl }, { requireModel: false }).baseUrl;
    } catch {
      initBaseUrl = initPresetBaseUrl;
    }
    const savedPresetModel = String(cloudCfg.model || '').trim();
    const layoutMode = qsFormatters.resolveLayoutMode(
      hostCapability,
      v3Ctx ? { env: v3Ctx.env, ui: v3Ctx.ui } : null
    );

    const sess = {
      closed: false,
      layoutMode: '' + layoutMode,
      currentVersion: (st && st.version) || (hostCapability && hostCapability.version) || null,
      baseCloudApiConfig: {
        preset: '' + (cloudCfg.preset || 'openai'),
        baseUrl: '' + initBaseUrl,
        model: '' + savedPresetModel,
        timeoutMs: Number(cloudCfg.timeoutMs) || 20000,
      },
      customProviders: Array.isArray(cfg.customProviders) ? cfg.customProviders.slice() : [],
      savedPresetId: '' + initPreset.id,
      savedPresetModel: '' + savedPresetModel,
      hasErrorBanner: Boolean(cfg.failClosed),
      errorBannerText: cfg.settingsMissing
        ? '설정 파일이 없어 안전 차단 상태입니다. 저장하면 기본 설정으로 복구됩니다.'
        : `설정 오류(${qsFormatters.sanitizeUiErrorCode(cfg.lastError, 'SETTINGS_FILE_CORRUPTED', securityFacade)})로 안전 차단 상태입니다.`,
      showRemoteBridge: false,
      bridgeConnected: false,
      bridgeStatusText: '원격 호스트 브리지 미연결',
      showBridgeConnectBtn: false,
      llmTesting: false,
      llmTestKind: 'info',
      llmTestText: '로컬 LLM 서버 응답을 테스트할 수 있습니다.',
      cloudKeyExists: false,
      cloudKeyDeleting: false,
      cloudKeyStatusVariant: secretsFacade.available ? 'default' : 'warning',
      cloudKeyStatusText: secretsFacade.available ? '확인 중...' : 'Extenra v6.1.0+ 필요',
      cloudModelsLoading: false,
      cloudModelOptions: [],
      cloudTesting: false,
      cloudTestKind: 'info',
      cloudTestText: secretsFacade.available
        ? 'API 키는 호스트 암호화 금고에 저장되며 번역 요청 시 호스트가 헤더를 주입합니다.'
        : '외부 API 키 저장을 위해 Extenra v6.1.0 이상 호스트가 필요합니다.',
      showUpdatesBar: false,
      updateStatusKind: 'ok',
      updateStatusText: '최신 버전',
      updateSubscriptionHint: '',
      updateHostHintText: '',
      activeReleaseUrl: null,
      updateReleaseOpening: false,
      updateBusy: false,
      showUpdateApply: false,
      recovering: false,
      importing: false,
      exporting: false,
      clearingCache: false,
      copyingDiag: false,
      feedbackKind: 'info',
      feedbackText: '',
      form: {
        provider: '' + (cfg.provider || DEFAULT_PROVIDER_ID),
        llmApiFormat:
          llmCfg.apiFormat === LOCAL_LLM_FORMAT.OPENAI || llmCfg.apiFormat === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT
            ? 'openai'
            : 'ollama',
        llmBaseUrl: '' + String(llmCfg.baseUrl || 'http://127.0.0.1:11434'),
        llmModel: '' + String(llmCfg.model || 'gemma3:4b'),
        llmTimeoutMs: '' + String(Number(llmCfg.timeoutMs) || 15000),
        llmAllowRemoteHttps: Boolean(llmCfg.allowRemoteHttps),
        cloudPreset: '' + initPreset.id,
        cloudBaseUrl: '' + initBaseUrl,
        cloudModelSelection: '' + savedPresetModel,
        cloudModel: '' + savedPresetModel,
        cloudTimeoutMs: '' + String(Number(cloudCfg.timeoutMs) || 20000),
        cloudApiKeyDraft: '',
        translateStaticUi: cfg.failClosed ? true : Boolean(cfg.enabled && cfg.translateStaticUi),
        translateThinking: cfg.failClosed ? true : Boolean(cfg.enabled && cfg.translateThinking),
        showThinking: Boolean(cfg.showThinking),
      },
    };

    applyCloudModelOptions(sess, [], savedPresetModel);

    if (initialError) {
      sess.feedbackText = redactUiText(initialError);
      sess.feedbackKind = 'err';
    } else if (!cfg.canSaveSettings) {
      sess.feedbackText = redactUiText(qsFormatters.formatErrorMessage('ERR_HOST_SAVE_UNSUPPORTED', securityFacade));
      sess.feedbackKind = 'err';
    }

    if (remoteBridgeFacade.available) {
      applyRemoteBridgeState(sess, remoteBridgeFacade.getState());
      const unsubBridge = remoteBridgeFacade.onChange((nextState) => {
        if (disposed || sess.closed) return;
        applyRemoteBridgeState(sess, nextState);
        pushSessionUpdate(sess);
      });
      if (typeof unsubBridge === 'function') {
        sessionCleanups.push(unsubBridge);
      }
    }

    if (secretsFacade.available && typeof secretsFacade.onDidChange === 'function') {
      try {
        const unsubSecrets = secretsFacade.onDidChange((ev) => {
          if (disposed || sess.closed) return;
          const activeSecretKey = getCloudSecretKeyForPreset(sess.form.cloudPreset);
          if (!ev || !ev.key || ev.key === activeSecretKey) {
            void refreshCloudKeyStatus(sess, { autoLoadModels: false });
          }
        });
        if (typeof unsubSecrets === 'function') {
          sessionCleanups.push(unsubSecrets);
        }
      } catch (err) {
        recordHostRegistrationError('secrets.onDidChange', err);
      }
    }

    if (updatesFacade && updatesFacade.available) {
      if (typeof updatesFacade.onStatusChange === 'function') {
        try {
          const unsubUpdates = updatesFacade.onStatusChange((ev) => {
            if (disposed || sess.closed || !ev || typeof ev !== 'object') return;
            const evSeq = ++updateSeq;
            if (ev.plugin && typeof ev.plugin === 'object') {
              applyUpdateStatus(
                sess,
                {
                  ...(lastUpdateInfo || {}),
                  ...ev.plugin,
                  supported: ev.plugin.supported !== false,
                  host: ev.host || (lastUpdateInfo && lastUpdateInfo.host) || null,
                },
                evSeq
              );
            } else if (ev.host && typeof ev.host === 'object' && sess.showUpdatesBar) {
              sess.updateHostHintText = composeUpdateHostHintText(sess, ev.host);
              pushSessionUpdate(sess);
            }
          });
          if (typeof unsubUpdates === 'function') {
            sessionCleanups.push(unsubUpdates);
          }
        } catch (err) {
          recordHostRegistrationError('updates.onStatusChange', err);
          sess.updateSubscriptionHint =
            '실시간 업데이트 알림 구독에 실패했습니다. [업데이트 확인] 버튼으로 수동 확인해 주세요.';
          sess.updateHostHintText = sess.updateSubscriptionHint;
        }
      }
      const initUpdateSeq = ++updateSeq;
      Promise.resolve()
        .then(() => updatesFacade.getStatus())
        .then((initialStatus) => applyUpdateStatus(sess, initialStatus, initUpdateSeq))
        .catch((err) => {
          if (disposed || sess.closed || initUpdateSeq !== updateSeq) return;
          applyUpdateStatus(
            sess,
            {
              ok: false,
              supported: true,
              updateAvailable: false,
              reason: qsFormatters.sanitizeUiErrorCode(err, 'ERR_UPDATE_STATUS_FAILED', securityFacade),
            },
            initUpdateSeq
          );
        });
    }

    activeSession = sess;
    void refreshCloudKeyStatus(sess, { autoLoadModels: true });
    return sess;
  }

  function closeActiveSurface() {
    if (activeSurface === 'modal') {
      closeModal();
      return;
    }
    if (activeSurface === 'settings-page' && activeSession && !activeSession.closed) {
      syncSessionFromConfigSnapshot(activeSession);
      setSessionFeedback(activeSession, '변경 사항을 되돌렸습니다.', UI_FEEDBACK_KIND.INFO);
      void refreshCloudKeyStatus(activeSession, { autoLoadModels: false });
    }
  }

  async function handleSave(sess, { resetToDefaults = false } = {}) {
    if (saveInProgress || disposed || sess.closed) return;
    saveInProgress = true;
    pushSessionUpdate(sess);
    try {
      let patch;
      let secretSavedBeforeSettings = false;
      if (resetToDefaults) {
        patch = {
          enabled: true,
          translateThinking: true,
          showThinking: true,
          translateStaticUi: true,
          provider: DEFAULT_PROVIDER_ID,
          llmConfig: { ...DEFAULT_LLM_CONFIG },
          cloudApiConfig: { ...DEFAULT_CLOUD_API_CONFIG },
        };
      } else {
        let nextLlmConfig;
        try {
          nextLlmConfig = readValidatedLlmInput(sess);
        } catch (err) {
          setSessionFeedback(
            sess,
            qsFormatters.formatUiInputOrProbeError(err, securityFacade, { fallbackCode: 'ERR_INVALID_LLM_CONFIG' }),
            UI_FEEDBACK_KIND.ERR
          );
          return;
        }
        let nextCloudConfig = { ...DEFAULT_CLOUD_API_CONFIG, ...(sess.baseCloudApiConfig || {}) };
        if (sess.form.provider === BUILTIN_PROVIDER_ID.CLOUD_API) {
          try {
            nextCloudConfig = readValidatedCloudInput(sess);
          } catch (err) {
            setSessionFeedback(
              sess,
              qsFormatters.formatUiInputOrProbeError(err, securityFacade, { fallbackCode: 'ERR_INVALID_CLOUD_CONFIG' }),
              UI_FEEDBACK_KIND.ERR
            );
            return;
          }
          setSessionFeedback(sess, 'API 키를 안전하게 저장하는 중...', UI_FEEDBACK_KIND.INFO);
          const secretRes = await persistPendingCloudSecretIfEntered(sess);
          if (disposed || sess.closed) return;
          if (!secretRes.ok) {
            setSessionFeedback(sess, qsFormatters.formatErrorMessage(secretRes, securityFacade), UI_FEEDBACK_KIND.ERR);
            return;
          }
          secretSavedBeforeSettings = secretRes.saved === true;
        }
        const derivedToggles = qsFormatters.deriveToggleSaveState({
          translateStaticUi: sess.form.translateStaticUi,
          translateThinking: sess.form.translateThinking,
          showThinking: sess.form.showThinking,
        });
        patch = {
          ...derivedToggles,
          provider: sess.form.provider,
          llmConfig: nextLlmConfig,
          cloudApiConfig: nextCloudConfig,
        };
      }

      if (disposed || sess.closed) return;
      setSessionFeedback(sess, '설정을 저장하는 중...', UI_FEEDBACK_KIND.INFO);
      let res;
      try {
        res = await translator.saveSettings(patch);
      } catch (err) {
        if (!disposed && !sess.closed) {
          const saveErrCode = qsFormatters.sanitizeUiErrorCode(err, 'ERR_SETTINGS_SAVE_FAILED', securityFacade);
          const partialMsg = secretSavedBeforeSettings
            ? `API 키는 저장되었으나 설정 저장에 실패했습니다 (${saveErrCode}). 다시 [저장 및 적용]을 눌러 재시도해 주세요.`
            : qsFormatters.formatErrorMessage(err, securityFacade);
          setSessionFeedback(sess, partialMsg, UI_FEEDBACK_KIND.ERR);
        }
        return;
      }
      if (!res || res.ok !== true) {
        if (!disposed && !sess.closed) {
          const baseErrMsg = qsFormatters.formatErrorMessage(res, securityFacade);
          const msg = secretSavedBeforeSettings
            ? `API 키는 안전하게 저장되었으나 설정 저장에 실패했습니다. (${baseErrMsg}) 다시 [저장 및 적용]을 눌러 재시도해 주세요.`
            : baseErrMsg;
          setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
        }
        return;
      }
      if (disposed || sess.closed) return;
      sess.hasErrorBanner = false;
      if (activeSurface !== 'modal') {
        syncSessionFromConfigSnapshot(sess);
      }
      setSessionFeedback(sess, '저장 및 적용 완료', UI_FEEDBACK_KIND.OK);
      uiFeedback.showToast({
        message: resetToDefaults ? '설정을 안전한 기본값으로 복구했습니다.' : '한국어 번역 설정을 저장했습니다.',
        variant: UI_TOAST_VARIANT.SUCCESS,
        durationMs: 2400,
      });
      if (activeSurface === 'modal') {
        closeModal();
      }
    } catch (err) {
      if (!disposed && !sess.closed) {
        setSessionFeedback(sess, qsFormatters.formatErrorMessage(err, securityFacade), UI_FEEDBACK_KIND.ERR);
      }
    } finally {
      saveInProgress = false;
      pushSessionUpdate(sess);
    }
  }

  async function handleTestLlm(sess) {
    if (sess.llmTesting || disposed || sess.closed) return;
    if (!effectiveFetch) {
      setLlmTest(sess, 'fetch API를 사용할 수 없습니다.', 'err');
      pushSessionUpdate(sess);
      return;
    }
    let nextLlm;
    try {
      nextLlm = readValidatedLlmInput(sess);
    } catch (err) {
      setLlmTest(sess, qsFormatters.formatUiInputOrProbeError(err, securityFacade, { fallbackCode: 'ERR_INVALID_LLM_CONFIG' }), 'err');
      pushSessionUpdate(sess);
      return;
    }
    sess.llmTesting = true;
    setLlmTest(sess, '연결 확인 중...', 'info');
    pushSessionUpdate(sess);
    const reqToken = {};
    llmTestToken = reqToken;
    const reqCtrl = createLinkedAbortController(5000);
    try {
      const probeUrl = qsFormatters.buildProbeUrl(nextLlm.baseUrl, nextLlm.apiFormat);
      const res = await effectiveFetch(probeUrl, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        signal: reqCtrl.signal,
      });
      if (reqToken !== llmTestToken || disposed || sess.closed) return;
      if (!res || !res.ok) {
        const validStatus =
          res && Number.isInteger(res.status) && res.status >= 100 && res.status <= 599 ? res.status : null;
        setLlmTest(
          sess,
          validStatus
            ? `연결 실패 (HTTP ${validStatus})`
            : `연결 실패 (${qsFormatters.sanitizeUiErrorCode(res, 'ERR_NET_REQUEST_FAILED', securityFacade)})`,
          'err'
        );
        return;
      }
      let modelCount = null;
      if (typeof res.json === 'function') {
        let data;
        try {
          data = await res.json();
        } catch {
          if (reqToken !== llmTestToken || disposed || sess.closed) return;
          setLlmTest(sess, '연결 실패 (ERR_LLM_INVALID_RESPONSE: JSON 응답이 아닙니다)', 'err');
          return;
        }
        if (reqToken !== llmTestToken || disposed || sess.closed) return;
        if (!data || typeof data !== 'object') {
          setLlmTest(sess, '연결 실패 (ERR_LLM_INVALID_RESPONSE: 응답 형식이 올바르지 않습니다)', 'err');
          return;
        }
        if (Array.isArray(data.models)) modelCount = data.models.length;
        else if (Array.isArray(data.data)) modelCount = data.data.length;
      }
      if (reqToken !== llmTestToken || disposed || sess.closed) return;
      setLlmTest(sess, modelCount !== null ? `연결 성공 · 모델 ${modelCount}개 확인` : '연결 성공', 'ok');
    } catch (err) {
      if (reqToken !== llmTestToken || disposed || sess.closed) return;
      setLlmTest(
        sess,
        qsFormatters.formatUiInputOrProbeError(err, securityFacade, {
          fallbackCode: 'ERR_NET_REQUEST_FAILED',
          prefix: '연결 실패',
        }),
        'err'
      );
    } finally {
      reqCtrl.cleanup();
      if (reqToken === llmTestToken && !disposed && !sess.closed) {
        sess.llmTesting = false;
        pushSessionUpdate(sess);
      }
    }
  }

  async function handleTestCloud(sess) {
    if (sess.cloudTesting || disposed || sess.closed) return;
    if (!secretsFacade.available) {
      setCloudTest(sess, 'Extenra v6.1.0 이상 호스트의 시크릿 저장소가 필요합니다.', 'err');
      pushSessionUpdate(sess);
      return;
    }
    if (!effectiveFetch) {
      setCloudTest(sess, 'fetch API를 사용할 수 없습니다.', 'err');
      pushSessionUpdate(sess);
      return;
    }
    let nextCloud;
    try {
      nextCloud = readValidatedCloudInput(sess);
    } catch (err) {
      setCloudTest(sess, qsFormatters.formatUiInputOrProbeError(err, securityFacade, { fallbackCode: 'ERR_INVALID_CLOUD_CONFIG' }), 'err');
      pushSessionUpdate(sess);
      return;
    }
    sess.cloudTesting = true;
    setCloudTest(sess, 'API 연결 및 키 확인 중...', 'info');
    pushSessionUpdate(sess);
    const reqToken = {};
    cloudTestToken = reqToken;
    try {
      const secretSave = await persistPendingCloudSecretIfEntered(sess);
      if (reqToken !== cloudTestToken || disposed || sess.closed) return;
      if (!secretSave.ok) {
        setCloudTest(sess, qsFormatters.formatErrorMessage(secretSave, securityFacade), 'err');
        return;
      }
      const hasKey = await secretsFacade.has(getCloudSecretKeyForPreset(nextCloud.preset));
      if (reqToken !== cloudTestToken || disposed || sess.closed) return;
      if (!hasKey) {
        setCloudTest(sess, 'API 키가 등록되지 않았습니다. 키를 입력한 뒤 다시 테스트해 주세요.', 'err');
        return;
      }
      const reqCtrl = createLinkedAbortController(10000);
      activeCloudTestAbort = reqCtrl;
      try {
        const probe = await probeCloudApiConnection({
          config: nextCloud,
          fetchFn: effectiveFetch,
          signal: reqCtrl.signal,
        });
        if (reqToken !== cloudTestToken || disposed || sess.closed) return;
        if (probe.ok) {
          setCloudTest(sess, probe.sample ? redactUiText(`연결 성공 · 응답: ${probe.sample}`) : '연결 성공', 'ok');
        } else {
          setCloudTest(sess, qsFormatters.formatCloudResultFailure('연결 실패', probe, securityFacade), 'err');
        }
      } finally {
        reqCtrl.cleanup();
        if (activeCloudTestAbort === reqCtrl) {
          activeCloudTestAbort = null;
        }
      }
    } catch (err) {
      if (reqToken === cloudTestToken && !disposed && !sess.closed) {
        setCloudTest(
          sess,
          qsFormatters.formatUiInputOrProbeError(err, securityFacade, {
            fallbackCode: 'ERR_CLOUD_API_REQUEST_FAILED',
            prefix: '연결 실패',
          }),
          'err'
        );
      }
    } finally {
      if (reqToken === cloudTestToken && !disposed && !sess.closed) {
        sess.cloudTesting = false;
        pushSessionUpdate(sess);
      }
    }
  }

  async function handleDeleteCloudKey(sess) {
    if (!secretsFacade.available || sess.cloudKeyDeleting || disposed || sess.closed) return;
    const reqToken = {};
    deleteToken = reqToken;
    const activePresetId = '' + sess.form.cloudPreset;
    const presetBaseUrl = '' + getCloudPreset(activePresetId).baseUrl;
    const activeCacheKey = makeModelCacheKey(activePresetId, String(sess.form.cloudBaseUrl || '').trim() || presetBaseUrl);
    const secretKey = getCloudSecretKeyForPreset(activePresetId);
    sess.cloudKeyDeleting = true;
    pushSessionUpdate(sess);
    try {
      const delRes = await secretsFacade.delete(secretKey);
      const deleted = delRes === true || (Boolean(delRes) && typeof delRes === 'object' && delRes.ok === true);
      if (deleted) {
        fetchedModelsCache.delete(activeCacheKey);
      }
      if (reqToken !== deleteToken || disposed || sess.closed || sess.form.cloudPreset !== activePresetId) return;
      if (!deleted) {
        setCloudTest(sess, 'API 키 삭제에 실패했습니다. 다시 시도해 주세요.', 'err');
        return;
      }
      applyCloudModelOptions(sess, [], activePresetId === sess.savedPresetId ? sess.savedPresetModel : '');
      sess.form.cloudApiKeyDraft = '';
      setCloudTest(sess, '저장된 API 키를 삭제했습니다.', 'info');
    } catch (err) {
      if (reqToken === deleteToken && !disposed && !sess.closed && sess.form.cloudPreset === activePresetId) {
        const delCode = qsFormatters.sanitizeUiErrorCode(err, 'ERR_SECRETS_DELETE_FAILED', securityFacade);
        setCloudTest(sess, `API 키 삭제에 실패했습니다 (${delCode}).`, 'err');
      }
    } finally {
      if (reqToken === deleteToken && !disposed && !sess.closed && sess.form.cloudPreset === activePresetId) {
        sess.cloudKeyDeleting = false;
        await refreshCloudKeyStatus(sess, { autoLoadModels: false });
      }
    }
  }

  async function handleRecoverWithConfirm(sess) {
    if (saveInProgress || sess.recovering || disposed || sess.closed) return;
    sess.recovering = true;
    pushSessionUpdate(sess);
    try {
      if (uiFeedback.hasConfirm) {
        const approved = await uiFeedback.confirm({
          title: '손상된 설정 복구',
          message: '손상된 설정 파일을 안전한 기본값(구글 번역)으로 초기화할까요?',
          variant: UI_TOAST_VARIANT.WARNING,
          confirmLabel: '기본값으로 복구',
          cancelLabel: '취소',
        });
        if (disposed || sess.closed) return;
        if (!approved) {
          setSessionFeedback(sess, '설정 복구를 취소했습니다.', UI_FEEDBACK_KIND.INFO);
          return;
        }
      }
      if (saveInProgress) return;
      await handleSave(sess, { resetToDefaults: true });
    } catch (err) {
      if (!disposed && !sess.closed) {
        setSessionFeedback(sess, qsFormatters.formatErrorMessage(err, securityFacade), UI_FEEDBACK_KIND.ERR);
      }
    } finally {
      sess.recovering = false;
      pushSessionUpdate(sess);
    }
  }

  async function handleExportSettings(sess) {
    if (!filesFacade.available || sess.exporting || disposed || sess.closed) return;
    sess.exporting = true;
    pushSessionUpdate(sess);
    try {
      const payload = buildExportableSettingsPayload(translator.getConfigSnapshot());
      const res = await filesFacade.exportText({
        filename: SETTINGS_BACKUP_FILENAME,
        content: JSON.stringify(payload, null, 2) + '\n',
        mimeType: SAFE_EXPORT_JSON_MIME,
      });
      if (disposed || sess.closed) return;
      if (!res || res.ok !== true) {
        const exportCode = qsFormatters.sanitizeUiErrorCode(res, 'ERR_FILE_EXPORT_FAILED', securityFacade);
        const msg = `설정 내보내기 실패 (${exportCode})`;
        setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
        uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
        return;
      }
      const okMsg = '설정을 JSON 파일로 내보냈습니다. (API 키 제외)';
      setSessionFeedback(sess, okMsg, UI_FEEDBACK_KIND.OK);
      uiFeedback.showToast({ message: okMsg, variant: UI_TOAST_VARIANT.SUCCESS, durationMs: 2600 });
    } catch (err) {
      if (!disposed && !sess.closed) {
        const exportCode = qsFormatters.sanitizeUiErrorCode(err, 'ERR_FILE_EXPORT_FAILED', securityFacade);
        const msg = `설정 내보내기 실패 (${exportCode})`;
        setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
        uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
      }
    } finally {
      sess.exporting = false;
      pushSessionUpdate(sess);
    }
  }

  async function handleImportSettings(sess) {
    if (!filesFacade.available || saveInProgress || sess.importing || disposed || sess.closed) return;
    sess.importing = true;
    pushSessionUpdate(sess);
    try {
      const imported = await filesFacade.importText({
        accept: '.json,application/json',
        maxBytes: SETTINGS_BACKUP_MAX_BYTES,
      });
      if (disposed || sess.closed) return;
      if (imported && imported.cancelled === true) {
        setSessionFeedback(sess, '설정 가져오기를 취소했습니다.', UI_FEEDBACK_KIND.INFO);
        return;
      }
      if (!imported || imported.ok !== true || typeof imported.text !== 'string') {
        const msg = qsFormatters.formatImportErrorMessage(imported, securityFacade);
        setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
        uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
        return;
      }
      let validated;
      try {
        validated = parseAndValidateImportedSettingsJson(imported.text);
      } catch (err) {
        const msg = qsFormatters.formatImportErrorMessage(err, securityFacade);
        setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
        uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
        return;
      }
      if (uiFeedback.hasConfirm) {
        const fileNameLabel =
          typeof imported.name === 'string' && imported.name.trim() ? imported.name.trim() : SETTINGS_BACKUP_FILENAME;
        const approved = await uiFeedback.confirm({
          title: '설정 파일 가져오기',
          message: `${fileNameLabel} 설정을 적용할까요? 기존 설정을 덮어씁니다.`,
          details: [
            `활성 번역 엔진: ${validated.provider}`,
            `사용자 정의 프로바이더: ${validated.customProviders.length}개`,
            '보안상 API 키는 가져오지 않으며 기존 시크릿 금고가 유지됩니다.',
          ],
          confirmLabel: '적용',
          cancelLabel: '취소',
        });
        if (disposed || sess.closed) return;
        if (!approved) {
          setSessionFeedback(sess, '설정 가져오기를 취소했습니다.', UI_FEEDBACK_KIND.INFO);
          return;
        }
      }
      if (saveInProgress) {
        setSessionFeedback(sess, '다른 설정 저장 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.', UI_FEEDBACK_KIND.INFO);
        return;
      }
      saveInProgress = true;
      pushSessionUpdate(sess);
      try {
        const saveRes = await translator.saveSettings(validated);
        if (disposed || sess.closed) return;
        if (!saveRes || saveRes.ok !== true) {
          const msg = qsFormatters.formatErrorMessage(saveRes, securityFacade);
          setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
          uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
          return;
        }
        sess.hasErrorBanner = false;
        if (activeSurface !== 'modal') {
          syncSessionFromConfigSnapshot(sess);
        }
        const okMsg = '가져온 설정을 적용했습니다.';
        setSessionFeedback(sess, okMsg, UI_FEEDBACK_KIND.OK);
        uiFeedback.showToast({ message: okMsg, variant: UI_TOAST_VARIANT.SUCCESS, durationMs: 2600 });
        if (activeSurface === 'modal') {
          closeModal();
        }
      } catch (err) {
        if (!disposed && !sess.closed) {
          const msg = qsFormatters.formatErrorMessage(err, securityFacade);
          setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
          uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
        }
      } finally {
        saveInProgress = false;
        pushSessionUpdate(sess);
      }
    } catch (err) {
      if (!disposed && !sess.closed) {
        const msg = qsFormatters.formatImportErrorMessage(err, securityFacade);
        setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
        uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
      }
    } finally {
      sess.importing = false;
      pushSessionUpdate(sess);
    }
  }

  async function handleCopyDiagnostics(sess) {
    if (!clipboardFacade.available || sess.copyingDiag || disposed || sess.closed) return;
    sess.copyingDiag = true;
    pushSessionUpdate(sess);
    try {
      const text = qsFormatters.buildRedactedDiagnosticsText(translator.getStatus(), hostCapability, sess.layoutMode, (s) => redactUiText(s));
      const res = await clipboardFacade.writeText(text);
      if (disposed || sess.closed) return;
      if (!res || res.ok !== true) {
        const clipCode = qsFormatters.sanitizeUiErrorCode(res, 'ERR_CLIPBOARD_WRITE_FAILED', securityFacade);
        const msg = `진단 복사 실패 (${clipCode})`;
        setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
        uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
        return;
      }
      const okMsg = '진단 정보를 클립보드에 복사했습니다.';
      setSessionFeedback(sess, okMsg, UI_FEEDBACK_KIND.OK);
      uiFeedback.showToast({ message: okMsg, variant: UI_TOAST_VARIANT.SUCCESS, durationMs: 2200 });
    } catch (err) {
      if (!disposed && !sess.closed) {
        const clipCode = qsFormatters.sanitizeUiErrorCode(err, 'ERR_CLIPBOARD_WRITE_FAILED', securityFacade);
        const msg = `진단 복사 실패 (${clipCode})`;
        setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
        uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
      }
    } finally {
      sess.copyingDiag = false;
      pushSessionUpdate(sess);
    }
  }

  function runClearCacheNow(sess) {
    const statusAfterClear = translator.retranslateNow(true);
    if (statusAfterClear && statusAfterClear.disposed) {
      setSessionFeedback(sess, '번역기 런타임이 종료되어 캐시를 초기화하지 못했습니다.', UI_FEEDBACK_KIND.ERR);
      return;
    }
    if (statusAfterClear && statusAfterClear.lastError) {
      const errCode = qsFormatters.sanitizeUiErrorCode(statusAfterClear.lastError, 'ERR_UNKNOWN', securityFacade);
      const errMsg = `캐시 초기화 후 재번역 중 오류가 발생했습니다 (${errCode}).`;
      setSessionFeedback(sess, errMsg, UI_FEEDBACK_KIND.ERR);
      uiFeedback.showToast({ message: errMsg, variant: UI_TOAST_VARIANT.ERROR, durationMs: 2600 });
      return;
    }
    const msg = '번역 캐시를 초기화했습니다.';
    setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.OK);
    uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.INFO, durationMs: 2200 });
  }

  async function handleClearCache(sess) {
    if (sess.clearingCache || disposed || sess.closed) return;
    const currentCacheSize = Number(translator.getStatus().cacheSize) || 0;
    if (uiFeedback.hasConfirm && currentCacheSize > 0) {
      sess.clearingCache = true;
      pushSessionUpdate(sess);
      try {
        const approved = await uiFeedback.confirm({
          title: '번역 캐시 초기화',
          message: `저장된 번역 캐시 ${currentCacheSize}건을 모두 삭제하고 다시 번역할까요?`,
          variant: UI_TOAST_VARIANT.WARNING,
          confirmLabel: '초기화',
          cancelLabel: '취소',
        });
        if (disposed || sess.closed) return;
        if (!approved) {
          setSessionFeedback(sess, '캐시 초기화를 취소했습니다.', UI_FEEDBACK_KIND.INFO);
          return;
        }
        runClearCacheNow(sess);
      } catch (err) {
        if (!disposed && !sess.closed) {
          const errCode = qsFormatters.sanitizeUiErrorCode(err, 'ERR_UNKNOWN', securityFacade);
          setSessionFeedback(sess, `캐시 초기화 중 오류가 발생했습니다 (${errCode}).`, UI_FEEDBACK_KIND.ERR);
        }
      } finally {
        sess.clearingCache = false;
        pushSessionUpdate(sess);
      }
      return;
    }
    runClearCacheNow(sess);
  }

  async function handleCheckUpdate(sess) {
    if (sess.updateBusy || disposed || sess.closed || !updatesFacade.available) return;
    const reqSeq = ++updateSeq;
    sess.updateBusy = true;
    setUpdateMsg(sess, '업데이트를 확인하는 중...', 'info');
    pushSessionUpdate(sess);
    try {
      const res = await updatesFacade.check();
      applyUpdateStatus(sess, res, reqSeq);
    } catch (err) {
      if (!disposed && !sess.closed && reqSeq === updateSeq) {
        const errCode = qsFormatters.sanitizeUiErrorCode(err, 'ERR_UPDATE_CHECK_FAILED', securityFacade);
        setUpdateMsg(
          sess,
          qsFormatters.formatUpdateErrorMessage(errCode === 'ERR_UNKNOWN' ? 'ERR_UPDATE_CHECK_FAILED' : errCode, securityFacade),
          'err'
        );
      }
    } finally {
      sess.updateBusy = false;
      pushSessionUpdate(sess);
    }
  }

  async function handleApplyUpdate(sess) {
    if (sess.updateBusy || disposed || sess.closed || !updatesFacade.available) return;
    const reqSeq = ++updateSeq;
    sess.updateBusy = true;
    setUpdateMsg(sess, '업데이트를 검증·적용하는 중...', 'info');
    pushSessionUpdate(sess);
    try {
      const res = await updatesFacade.requestUpdate();
      if (disposed || sess.closed || reqSeq !== updateSeq) return;
      const updateCode = res ? qsFormatters.sanitizeUiErrorCode(res, 'ERR_PLUGIN_UPDATE_FAILED', securityFacade) : null;
      if (!res || res.supported === false || updateCode === 'ERR_UPDATE_DESKTOP_ONLY') {
        sess.showUpdatesBar = false;
        return;
      }
      if (res.ok && res.applied) {
        const nextVer = res.version ? `v${res.version}` : '';
        sess.showUpdateApply = false;
        if (res.requiresTrustApproval) {
          setUpdateMsg(sess, `${nextVer ? `${nextVer} ` : ''}설치 완료 · Extenra 설정 화면에서 신뢰 승인 후 적용됩니다.`, 'warn');
        } else {
          setUpdateMsg(sess, `${nextVer ? `${nextVer} ` : ''}업데이트 적용 완료`, 'ok');
        }
      } else {
        const needsHostApproval = Boolean(res.requiresHostApproval) || HOST_APPROVAL_UPDATE_REASONS.has(updateCode);
        const msg = qsFormatters.formatUpdateErrorMessage(res, securityFacade);
        if (updateCode === 'ERR_ALREADY_UP_TO_DATE') {
          setUpdateMsg(sess, msg, 'ok');
          sess.showUpdateApply = false;
        } else if (needsHostApproval) {
          setUpdateMsg(sess, msg, 'warn');
          sess.showUpdateApply = false;
        } else {
          setUpdateMsg(sess, msg, 'err');
        }
      }
    } catch (err) {
      if (!disposed && !sess.closed && reqSeq === updateSeq) {
        const errCode = qsFormatters.sanitizeUiErrorCode(err, 'ERR_PLUGIN_UPDATE_FAILED', securityFacade);
        setUpdateMsg(
          sess,
          qsFormatters.formatUpdateErrorMessage(errCode === 'ERR_UNKNOWN' ? 'ERR_PLUGIN_UPDATE_FAILED' : errCode, securityFacade),
          'err'
        );
      }
    } finally {
      sess.updateBusy = false;
      pushSessionUpdate(sess);
    }
  }

  async function handleOpenRelease(sess) {
    if (!sess.activeReleaseUrl || !externalNavFacade.available || sess.updateReleaseOpening || disposed || sess.closed) {
      return;
    }
    sess.updateReleaseOpening = true;
    pushSessionUpdate(sess);
    try {
      const res = await externalNavFacade.openExternal(sess.activeReleaseUrl);
      if (disposed || sess.closed) return;
      if (!res || res.ok !== true) {
        const navCode = qsFormatters.sanitizeUiErrorCode(res, 'ERR_OPEN_EXTERNAL_FAILED', securityFacade);
        uiFeedback.showToast({
          message: `릴리즈 페이지를 열지 못했습니다 (${navCode})`,
          variant: UI_TOAST_VARIANT.ERROR,
        });
      }
    } catch (err) {
      if (!disposed && !sess.closed) {
        const navCode = qsFormatters.sanitizeUiErrorCode(err, 'ERR_OPEN_EXTERNAL_FAILED', securityFacade);
        uiFeedback.showToast({
          message: `릴리즈 페이지를 열지 못했습니다 (${navCode})`,
          variant: UI_TOAST_VARIANT.ERROR,
        });
      }
    } finally {
      sess.updateReleaseOpening = false;
      pushSessionUpdate(sess);
    }
  }

  function handleSchemaChange(ev) {
    const sess = activeSession;
    if (!sess || sess.closed || disposed || !ev || typeof ev !== 'object') return;
    const field = typeof ev.field === 'string' ? ev.field : '';
    const value = ev.value;
    switch (field) {
      case 'provider':
        sess.form.provider = '' + String(value || DEFAULT_PROVIDER_ID);
        pushSessionUpdate(sess);
        if (sess.form.provider === BUILTIN_PROVIDER_ID.CLOUD_API) {
          void refreshCloudKeyStatus(sess, { autoLoadModels: true });
        }
        break;
      case 'llmApiFormat':
        sess.form.llmApiFormat = value === LOCAL_LLM_FORMAT.OPENAI ? 'openai' : 'ollama';
        break;
      case 'llmBaseUrl':
        sess.form.llmBaseUrl = '' + (value || '');
        break;
      case 'llmModel':
        sess.form.llmModel = '' + (value || '');
        break;
      case 'llmTimeoutMs':
        sess.form.llmTimeoutMs = '' + (value === undefined || value === null ? '' : value);
        break;
      case 'llmAllowRemoteHttps':
        sess.form.llmAllowRemoteHttps = Boolean(value);
        break;
      case 'cloudPreset': {
        modelFetchToken = {};
        cloudTestToken = {};
        deleteToken = {};
        if (activeModelFetchAbort) {
          activeModelFetchAbort.abort();
          activeModelFetchAbort = null;
        }
        if (activeCloudTestAbort) {
          activeCloudTestAbort.abort();
          activeCloudTestAbort = null;
        }
        const nextPreset = getCloudPreset(String(value || 'openai'));
        const nextPresetId = '' + nextPreset.id;
        const nextPresetBaseUrl = '' + nextPreset.baseUrl;
        sess.form.cloudPreset = nextPresetId;
        sess.form.cloudBaseUrl = nextPresetBaseUrl;
        sess.form.cloudApiKeyDraft = '';
        sess.cloudModelsLoading = false;
        sess.cloudTesting = false;
        sess.cloudKeyDeleting = false;
        sess.cloudTestKind = 'info';
        sess.cloudTestText = secretsFacade.available
          ? 'API 키는 호스트 암호화 금고에 저장되며 번역 요청 시 호스트가 헤더를 주입합니다.'
          : '외부 API 키 저장을 위해 Extenra v6.1.0 이상 호스트가 필요합니다.';
        const cacheKey = makeModelCacheKey(nextPresetId, nextPresetBaseUrl);
        const cachedList = getCachedModelsLru(cacheKey) || [];
        const nextDesiredModel = nextPresetId === sess.savedPresetId ? sess.savedPresetModel : '';
        applyCloudModelOptions(sess, cachedList, nextDesiredModel);
        pushSessionUpdate(sess);
        void refreshCloudKeyStatus(sess, { autoLoadModels: true });
        break;
      }
      case 'cloudBaseUrl':
        sess.form.cloudBaseUrl = '' + (value || '');
        break;
      case 'cloudApiKeyDraft':
        sess.form.cloudApiKeyDraft = '' + (value || '');
        break;
      case 'cloudModelSelection': {
        const sel = '' + (value || '');
        sess.form.cloudModelSelection = sel;
        if (sel && sel !== CLOUD_CUSTOM_MODEL_VALUE) {
          sess.form.cloudModel = sel;
        }
        pushSessionUpdate(sess);
        break;
      }
      case 'cloudModel':
        sess.form.cloudModel = '' + (value || '');
        break;
      case 'cloudTimeoutMs':
        sess.form.cloudTimeoutMs = '' + (value === undefined || value === null ? '' : value);
        break;
      case 'translateStaticUi':
        sess.form.translateStaticUi = Boolean(value);
        break;
      case 'translateThinking':
        sess.form.translateThinking = Boolean(value);
        break;
      case 'showThinking':
        sess.form.showThinking = Boolean(value);
        break;
      default:
        break;
    }
  }

  function handleSchemaAction(ev) {
    const sess = activeSession;
    if (!sess || sess.closed || disposed || !ev || typeof ev !== 'object') return;
    const actionId = typeof ev.actionId === 'string' ? ev.actionId : '';
    switch (actionId) {
      case QUICK_SETTINGS_ACTION_IDS.saveSettings:
        void handleSave(sess, { resetToDefaults: false });
        break;
      case QUICK_SETTINGS_ACTION_IDS.closeModal:
        closeActiveSurface();
        break;
      case QUICK_SETTINGS_ACTION_IDS.recoverDefaults:
        void handleRecoverWithConfirm(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.openHostBridge: {
        const res = remoteBridgeFacade.openDialog();
        if (!res || res.ok !== true) {
          const dialogCode = qsFormatters.sanitizeUiErrorCode(res, 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE', securityFacade);
          const msg = `호스트 브리지 창을 열지 못했습니다 (${dialogCode})`;
          setSessionFeedback(sess, msg, UI_FEEDBACK_KIND.ERR);
          uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
        }
        break;
      }
      case QUICK_SETTINGS_ACTION_IDS.testLlm:
        void handleTestLlm(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.testCloud:
        void handleTestCloud(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.fetchCloudModels:
        void loadVendorCloudModels(sess, { silent: false });
        break;
      case QUICK_SETTINGS_ACTION_IDS.deleteCloudKey:
        void handleDeleteCloudKey(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.openRelease:
        void handleOpenRelease(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.checkUpdate:
        void handleCheckUpdate(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.applyUpdate:
        void handleApplyUpdate(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.retranslate: {
        const ret = translator.retranslateNow(false);
        if (ret && typeof ret === 'object' && (ret.disposed === true || ret.lastError)) {
          const errCode = qsFormatters.sanitizeUiErrorCode(
            ret.lastError || 'ERR_INSTANCE_DISPOSED',
            'ERR_INSTANCE_DISPOSED',
            securityFacade
          );
          setSessionFeedback(sess, `다시 번역하지 못했습니다 (${errCode}).`, UI_FEEDBACK_KIND.ERR);
          return;
        }
        setSessionFeedback(sess, '현재 화면의 Thinking 블록을 다시 번역합니다.', UI_FEEDBACK_KIND.OK);
        break;
      }
      case QUICK_SETTINGS_ACTION_IDS.clearCache:
        void handleClearCache(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.exportSettings:
        void handleExportSettings(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.importSettings:
        void handleImportSettings(sess);
        break;
      case QUICK_SETTINGS_ACTION_IDS.copyDiagnostics:
        void handleCopyDiagnostics(sess);
        break;
      default:
        break;
    }
  }

  function handleSurfaceClosed(surfaceKind) {
    if (activeSurface !== surfaceKind) return;
    activeSurface = null;
    if (surfaceKind === 'modal') {
      activePortal = null;
    }
    teardownActiveSession();
  }

  function closeModal() {
    const portal = activePortal;
    if (activeSurface === 'modal') {
      activeSurface = null;
    }
    activePortal = null;
    teardownActiveSession();
    if (!portal) return false;
    try {
      if (typeof portal.close === 'function') portal.close();
    } catch (err) {
      recordHostRegistrationError('closeModal', err);
    }
    return true;
  }

  function openModal({ initialError = null } = {}) {
    if (disposed) return false;
    closeModal();
    const sess = createSession({ initialError });
    activeSurface = 'modal';
    const { tree, state } = buildSessionSchemaAndState(sess);

    if (v3Ctx && v3Ctx.ui && typeof v3Ctx.ui.openModal === 'function') {
      try {
        const handle = v3Ctx.ui.openModal({
          title: '한국어 번역 설정',
          getTitle: () => '한국어 번역 설정',
          showLocaleSwitch: false,
          placement: { zone: 'surface-center', width: 516 },
          tree,
          state,
          onChange: (ev) => handleSchemaChange(ev),
          onAction: (ev) => handleSchemaAction(ev),
          onClose: () => handleSurfaceClosed('modal'),
        });
        if (handle && typeof handle.close === 'function') {
          activePortal = handle;
          return true;
        }
        recordHostRegistrationError('openModal', new Error('ERR_HOST_MODAL_INVALID_HANDLE'));
      } catch (err) {
        recordHostRegistrationError('openModal', err);
      }
      activeSurface = null;
      teardownActiveSession();
      uiFeedback.showToast({
        message: '설정 창을 열지 못했습니다. Extenra 설정 화면에서 한국어 번역 설정을 이용해 주세요.',
        variant: UI_TOAST_VARIANT.ERROR,
      });
      return false;
    }

    // Headless fallback portal when invoked in unit tests without a host overlay service (zero raw DOM).
    let headlessState = state;
    let headlessTree = tree;
    let headlessClosed = false;
    activePortal = Object.freeze({
      overlayId: 'headless-quick-settings-modal',
      element: null,
      bodyEl: null,
      update(nextTree, nextState) {
        if (headlessClosed) return;
        if (nextTree) headlessTree = nextTree;
        if (nextState) headlessState = nextState;
      },
      getTree: () => headlessTree,
      getState: () => ({ ...headlessState }),
      getElementById: () => null,
      triggerChange(field, value) {
        if (headlessClosed) return;
        headlessState = { ...headlessState, [field]: value };
        handleSchemaChange({ field, value, state: headlessState });
      },
      triggerAction: (actionId, payload) => handleSchemaAction({ actionId, payload, state: headlessState }),
      close() {
        if (headlessClosed) return false;
        headlessClosed = true;
        handleSurfaceClosed('modal');
        return true;
      },
    });
    return true;
  }

  function toggleModal() {
    if (activePortal) {
      closeModal();
      return false;
    }
    return openModal();
  }

  function handleStatusClick(evOrCtx, maybeEv) {
    if (disposed) return;
    const shiftPressed = Boolean(
      (maybeEv && maybeEv.shiftKey) || (evOrCtx && evOrCtx.shiftKey) || shiftKeyDown || lastPointerShift
    );
    lastPointerShift = false;
    if (shiftPressed) {
      void toggleEngineQuick();
    } else {
      toggleModal();
    }
  }

  function syncStatusbarButton() {
    if (disposed) return false;
    if (!v3Ctx || !v3Ctx.ui || typeof v3Ctx.ui.registerStatusItem !== 'function') {
      return false;
    }
    const meta = qsFormatters.computeStatusbarMeta(translator.getStatus());
    try {
      if (v3StatusItemHandle && typeof v3StatusItemHandle.update === 'function') {
        v3StatusItemHandle.update({
          label: meta.label,
          getLabel: () => qsFormatters.computeStatusbarMeta(translator.getStatus()).label,
          tooltip: meta.title,
          priority: meta.order,
        });
      } else {
        v3StatusItemHandle = v3Ctx.ui.registerStatusItem({
          id: STATUSBAR_ADDON_ID,
          label: meta.label,
          getLabel: () => qsFormatters.computeStatusbarMeta(translator.getStatus()).label,
          surfaces: [HOST_SURFACE.DESKTOP, HOST_SURFACE.REMOTE_WEB],
          tooltip: meta.title,
          align: 'right',
          priority: meta.order,
          onClick: (evOrCtx, maybeEv) => handleStatusClick(evOrCtx, maybeEv),
        });
      }
      return true;
    } catch (err) {
      recordHostRegistrationError('registerStatusItem', err);
      return false;
    }
  }

  async function toggleEngineQuick() {
    if (disposed || saveInProgress) return null;
    saveInProgress = true;
    if (activeSession) pushSessionUpdate(activeSession);
    try {
      const cfg = translator.getConfigSnapshot();
      const nextProvider =
        cfg.provider === BUILTIN_PROVIDER_ID.LOCAL_LLM || cfg.provider === BUILTIN_PROVIDER_ID.CLOUD_API
          ? BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE
          : BUILTIN_PROVIDER_ID.LOCAL_LLM;
      const patch = {
        enabled: true,
        provider: nextProvider,
      };
      if (!cfg.translateStaticUi && !cfg.translateThinking) {
        patch.translateStaticUi = true;
      }
      const res = await translator.saveSettings(patch);
      if (disposed) return res;
      if (!res || res.ok !== true) {
        const errMsg = qsFormatters.formatErrorMessage(res, securityFacade);
        uiFeedback.showToast({ message: errMsg, variant: UI_TOAST_VARIANT.ERROR });
        openModal({ initialError: errMsg });
      } else {
        uiFeedback.showToast({
          message:
            nextProvider === BUILTIN_PROVIDER_ID.LOCAL_LLM
              ? '번역 엔진 전환: 로컬 LLM'
              : '번역 엔진 전환: 구글 번역',
          variant: UI_TOAST_VARIANT.INFO,
          durationMs: 2200,
        });
      }
      return res;
    } catch (err) {
      if (!disposed) {
        const errMsg = qsFormatters.formatErrorMessage(err, securityFacade);
        uiFeedback.showToast({ message: errMsg, variant: UI_TOAST_VARIANT.ERROR });
        openModal({ initialError: errMsg });
      }
      return {
        ok: false,
        reason: qsFormatters.sanitizeUiErrorCode(err, 'ERR_SETTINGS_SAVE_FAILED', securityFacade),
      };
    } finally {
      saveInProgress = false;
      if (activeSession) pushSessionUpdate(activeSession);
    }
  }

  function start() {
    if (started || disposed) return;
    started = true;

    registerListenerOnTarget(
      false,
      'keydown',
      (ev) => {
        if (ev && ev.key === 'Shift') shiftKeyDown = true;
      },
      true
    );
    registerListenerOnTarget(
      false,
      'keyup',
      (ev) => {
        if (ev && ev.key === 'Shift') shiftKeyDown = false;
      },
      true
    );
    registerListenerOnTarget(
      false,
      'blur',
      () => {
        shiftKeyDown = false;
        lastPointerShift = false;
      },
      false
    );
    registerListenerOnTarget(
      true,
      'pointerdown',
      (ev) => {
        lastPointerShift = Boolean(ev && ev.shiftKey);
      },
      true
    );

    if (typeof translator.subscribeStatus === 'function') {
      unsubStatus = translator.subscribeStatus(() => {
        if (disposed) return;
        syncStatusbarButton();
        if (v3ToggleCommandHandle && typeof v3ToggleCommandHandle.update === 'function') {
          try {
            v3ToggleCommandHandle.update({
              label: getToggleEngineCommandLabel(),
              getLabel: getToggleEngineCommandLabel,
            });
          } catch (err) {
            recordHostRegistrationError('toggleCommand.update', err);
          }
        }
        if (activeSession) {
          pushSessionUpdate(activeSession);
        }
      });
    }

    // Tier-1 Declarative Unified Settings Page (`AddonContextV3`, Closed Shadow DOM)
    if (v3Ctx && v3Ctx.ui && typeof v3Ctx.ui.registerSettingsPage === 'function') {
      try {
        const pageReg = v3Ctx.ui.registerSettingsPage({
          id: QUICK_SETTINGS_TAB_ID,
          title: '한국어 번역 설정',
          getTitle: () => '한국어 번역 설정',
          showLocaleSwitch: false,
          order: 20,
          width: 516,
          getSchema() {
            if (activeSurface === 'modal') {
              closeModal();
            }
            const sess = createSession();
            activeSurface = 'settings-page';
            return buildSessionSchemaAndState(sess).tree;
          },
          getState() {
            let sess = activeSession;
            if (!sess || sess.closed) {
              if (activeSurface === 'modal') {
                closeModal();
              }
              sess = createSession();
              activeSurface = 'settings-page';
            }
            return buildSessionSchemaAndState(sess).state;
          },
          onChange: (ev) => handleSchemaChange(ev),
          onAction: (ev) => handleSchemaAction(ev),
          onClose: () => handleSurfaceClosed('settings-page'),
        });
        if (pageReg) {
          v3SettingsPageHandle = pageReg;
          hostRegistrations.push(pageReg);
        }
      } catch (err) {
        recordHostRegistrationError('registerSettingsPage', err);
      }
    }

    // Tier-1 Commands (`AddonContextV3`)
    if (v3Ctx && v3Ctx.ui && typeof v3Ctx.ui.registerCommand === 'function') {
      try {
        const openReg = v3Ctx.ui.registerCommand(HOST_ACTION_IDS.openQuickSettings, {
          label: '한국어 번역 설정 열기',
          getLabel: () => '한국어 번역 설정 열기',
          run: () => openModal(),
        });
        if (openReg) hostRegistrations.push(openReg);
      } catch (err) {
        recordHostRegistrationError('registerCommand.openQuickSettings', err);
      }
      try {
        const toggleReg = v3Ctx.ui.registerCommand(HOST_ACTION_IDS.toggleEngine, {
          label: getToggleEngineCommandLabel(),
          getLabel: getToggleEngineCommandLabel,
          run: () => toggleEngineQuick(),
        });
        if (toggleReg) {
          v3ToggleCommandHandle = toggleReg;
          hostRegistrations.push(toggleReg);
        }
      } catch (err) {
        recordHostRegistrationError('registerCommand.toggleEngine', err);
      }
    }

    if (v3Ctx && v3Ctx.services && typeof v3Ctx.services.onDidChange === 'function') {
      try {
        const unsubService = v3Ctx.services.onDidChange('host.statusbar', () => {
          if (!disposed) {
            syncStatusbarButton();
          }
        });
        if (typeof unsubService === 'function') {
          hostRegistrations.push(unsubService);
        }
      } catch (err) {
        recordHostRegistrationError('services.onDidChange', err);
      }
    }

    syncStatusbarButton();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    started = false;
    closeModal();
    teardownActiveSession();
    v3ToggleCommandHandle = null;
    v3SettingsPageHandle = null;
    if (typeof unsubStatus === 'function') {
      try {
        unsubStatus();
      } catch (err) {
        recordHostRegistrationError('dispose.unsubStatus', err);
      }
      unsubStatus = null;
    }
    if (v3StatusItemHandle && typeof v3StatusItemHandle.dispose === 'function') {
      try {
        v3StatusItemHandle.dispose();
      } catch (err) {
        recordHostRegistrationError('dispose.statusItem', err);
      }
      v3StatusItemHandle = null;
    }
    while (hostRegistrations.length > 0) {
      const reg = hostRegistrations.pop();
      try {
        if (typeof reg === 'function') {
          reg();
        } else if (reg && typeof reg.dispose === 'function') {
          reg.dispose();
        } else if (reg && typeof reg.unregister === 'function') {
          reg.unregister();
        }
      } catch (err) {
        recordHostRegistrationError('dispose.hostRegistration', err);
      }
    }
    while (cleanupListeners.length > 0) {
      const fn = cleanupListeners.pop();
      try {
        fn();
      } catch (err) {
        recordHostRegistrationError('dispose.listener', err);
      }
    }
  }

  return {
    start,
    dispose,
    openModal,
    closeModal,
    toggleModal,
    toggleEngineQuick,
    syncStatusbarButton,
    isModalOpen: () => Boolean(activePortal),
    getOpenModalRoot: () => null,
    getActiveOverlayHandle: () => activePortal,
    getHostRegistrationErrors: () => hostRegistrationErrors.slice(),
  };
}

module.exports = Object.freeze({
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  MODAL_CSS,
  CLOUD_CUSTOM_MODEL_VALUE,
  QUICK_SETTINGS_NODE_IDS,
  QUICK_SETTINGS_ACTION_IDS,
  isTranslationActiveStatus: qsFormatters.isTranslationActiveStatus,
  deriveToggleSaveState: qsFormatters.deriveToggleSaveState,
  computeStatusbarMeta: qsFormatters.computeStatusbarMeta,
  buildProbeUrl: qsFormatters.buildProbeUrl,
  sanitizeUiErrorCode: qsFormatters.sanitizeUiErrorCode,
  formatErrorMessage: qsFormatters.formatErrorMessage,
  formatImportErrorMessage: qsFormatters.formatImportErrorMessage,
  formatUpdateErrorMessage: qsFormatters.formatUpdateErrorMessage,
  formatUiInputOrProbeError: qsFormatters.formatUiInputOrProbeError,
  summarizePluginUpdateInfo: qsFormatters.summarizePluginUpdateInfo,
  buildQuickSettingsSchema,
  createQuickSettingsUi,
});
