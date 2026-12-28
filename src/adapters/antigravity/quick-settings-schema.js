'use strict';

/**
 * Pure Declarative Tier-2 UI Schema Builder for Quick Settings Modal & Settings Page
 * (Extenra v6.1.0 Closed Shadow DOM — `permissions.ui.canvas: false`).
 *
 * - Strictly 100% pure JSON `UiNode` tree (zero DOM APIs, zero HTML, zero CSS strings).
 * - Guaranteed <= 64 nodes (limit 256) and depth <= 4 (limit 12).
 * - Uses `inputType: 'password'` for write-only Cloud API keys so Extenra v6.1.0
 *   `TestHarnessV1` automatically masks secret values in read-only state DTOs.
 */

const { BUILTIN_PROVIDER_ID, LOCAL_LLM_FORMAT, UI_FEEDBACK_KIND } = require('../../core/enums');
const { CLOUD_API_PRESETS, BUILTIN_PROVIDER_IDS, PROVIDER_ALIAS_MAP, getCloudPreset } = require('../translators/default-providers');
const { hasOwn } = require('../../core/enums');

const CLOUD_CUSTOM_MODEL_VALUE = '__custom__';
const MAX_SEGMENTED_LABEL_CHARS = 16;
const MAX_ENGINE_DESC_ID_CHARS = 24;

function truncateDisplayLabel(raw, maxChars) {
  const str = String(raw || '').trim();
  if (!str) return '';
  const chars = Array.from(str);
  if (chars.length <= maxChars) return str;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

const QUICK_SETTINGS_NODE_IDS = Object.freeze({
  root: 'qs-root',
  statusRow: 'qs-status-row',
  statusBadge: 'qs-status-badge',
  cacheSummary: 'qs-cache-summary',
  errorSection: 'qs-error-section',
  errorBanner: 'qs-error-banner',
  recoverBtn: 'qs-recover-btn',
  bridgeSection: 'qs-bridge-section',
  bridgeStatus: 'qs-bridge-status',
  bridgeConnectBtn: 'qs-bridge-connect-btn',
  engineSection: 'qs-engine-section',
  engineSegmented: 'qs-engine-segmented',
  engineDesc: 'qs-engine-desc',
  llmSection: 'qs-llm-section',
  llmFormat: 'qs-llm-format',
  llmBaseUrl: 'qs-llm-url',
  llmModel: 'qs-llm-model',
  llmTimeout: 'qs-llm-timeout',
  llmAllowRemote: 'qs-llm-allow-remote',
  llmTestResult: 'qs-llm-test-result',
  llmTestBtn: 'qs-llm-test-btn',
  cloudSection: 'qs-cloud-section',
  cloudPreset: 'qs-cloud-preset',
  cloudBaseUrl: 'qs-cloud-url',
  cloudKeyStatus: 'qs-cloud-key-status',
  cloudKeyDeleteBtn: 'qs-cloud-key-delete',
  cloudApiKey: 'qs-cloud-api-key',
  cloudModelSelect: 'qs-cloud-model-select',
  cloudModelRefreshBtn: 'qs-cloud-models-refresh',
  cloudModelCustom: 'qs-cloud-model-custom',
  cloudTimeout: 'qs-cloud-timeout',
  cloudTestResult: 'qs-cloud-test-result',
  cloudTestBtn: 'qs-cloud-test-btn',
  optionsSection: 'qs-options-section',
  toggleStaticUi: 'qs-toggle-static-ui',
  toggleThinking: 'qs-toggle-thinking',
  toggleShowThinking: 'qs-toggle-show-thinking',
  updatesSection: 'qs-updates-section',
  updateStatus: 'qs-update-status',
  updateHostHint: 'qs-update-host-hint',
  updateReleaseBtn: 'qs-update-release',
  updateCheckBtn: 'qs-update-check',
  updateApplyBtn: 'qs-update-apply',
  toolsSection: 'qs-tools-section',
  retranslateBtn: 'qs-retranslate-btn',
  clearCacheBtn: 'qs-clear-cache-btn',
  exportBtn: 'qs-export-btn',
  importBtn: 'qs-import-btn',
  copyDiagBtn: 'qs-copy-diag-btn',
  footerDivider: 'qs-footer-divider',
  feedbackAlert: 'qs-feedback-alert',
  cancelBtn: 'qs-cancel-btn',
  saveBtn: 'qs-save-btn',
});

const QUICK_SETTINGS_ACTION_IDS = Object.freeze({
  saveSettings: 'save-settings',
  closeModal: 'close-modal',
  recoverDefaults: 'recover-defaults',
  openHostBridge: 'open-host-bridge',
  testLlm: 'test-llm',
  testCloud: 'test-cloud',
  fetchCloudModels: 'fetch-cloud-models',
  deleteCloudKey: 'delete-cloud-key',
  openRelease: 'open-release',
  checkUpdate: 'check-update',
  applyUpdate: 'apply-update',
  retranslate: 'retranslate',
  clearCache: 'clear-cache',
  exportSettings: 'export-settings',
  importSettings: 'import-settings',
  copyDiagnostics: 'copy-diagnostics',
});

function feedbackKindToVariant(kind) {
  if (kind === UI_FEEDBACK_KIND.OK) return 'success';
  if (kind === UI_FEEDBACK_KIND.ERR) return 'danger';
  if (kind === UI_FEEDBACK_KIND.WARN) return 'warning';
  return 'default';
}

function normalizeUiBadgeVariant(variant, fallback = 'default') {
  if (variant === 'success' || variant === 'warning' || variant === 'danger' || variant === 'default') {
    return variant;
  }
  if (variant === 'ok') return 'success';
  if (variant === 'warn') return 'warning';
  return fallback;
}

function buildEngineOptions(customProviders) {
  const options = [
    { value: BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE, label: '구글 번역' },
    { value: BUILTIN_PROVIDER_ID.LOCAL_LLM, label: '로컬 LLM' },
    { value: BUILTIN_PROVIDER_ID.CLOUD_API, label: '외부 API' },
  ];
  for (const cp of Array.isArray(customProviders) ? customProviders : []) {
    const normCpId = cp && typeof cp.id === 'string' ? cp.id.trim().toLowerCase() : '';
    if (
      normCpId &&
      !BUILTIN_PROVIDER_IDS.includes(normCpId) &&
      !hasOwn(PROVIDER_ALIAS_MAP, normCpId)
    ) {
      const rawLabel = typeof cp.label === 'string' && cp.label.trim() ? cp.label.trim() : normCpId;
      options.push({ value: normCpId, label: truncateDisplayLabel(rawLabel, MAX_SEGMENTED_LABEL_CHARS) });
    }
  }
  return options;
}

function describeEngine(providerId) {
  if (providerId === BUILTIN_PROVIDER_ID.LOCAL_LLM) {
    return 'Ollama 또는 OpenAI 호환 로컬 서버를 사용해 오프라인으로 번역합니다.';
  }
  if (providerId === BUILTIN_PROVIDER_ID.CLOUD_API) {
    return 'OpenAI · Claude · Gemini 등 외부 API를 호스트 암호화 시크릿 금고(ctx.secrets)로 안전하게 연동합니다.';
  }
  if (providerId === BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE) {
    return '별도 서버나 API 키 없이 빠르게 한국어로 번역합니다.';
  }
  const safeId = truncateDisplayLabel(providerId || '커스텀', MAX_ENGINE_DESC_ID_CHARS);
  return `사용자 지정 HTTP 번역 프로바이더(${safeId})를 사용합니다.`;
}

function buildCloudPresetOptions() {
  return Object.values(CLOUD_API_PRESETS).map((p) => ({
    value: p.id,
    label: p.label,
  }));
}

function buildCloudModelSelectOptions(models, desiredModel, preserveCustomMode) {
  const list = Array.isArray(models) ? models : [];
  const seen = new Set();
  const normalized = [];
  for (const item of list) {
    const id = typeof item === 'string' ? item : item && item.id ? String(item.id) : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    normalized.push({
      value: id,
      label: typeof item === 'object' && item && item.label ? String(item.label) : id,
    });
  }
  const targetModel = String(desiredModel || '').trim();
  if (targetModel && !preserveCustomMode && !seen.has(targetModel)) {
    normalized.unshift({ value: targetModel, label: targetModel });
    seen.add(targetModel);
  }
  if (normalized.length === 0) {
    normalized.push({
      value: '',
      label: 'API 키 입력 후 [불러오기]로 조회',
      disabled: true,
    });
  }
  normalized.push({
    value: CLOUD_CUSTOM_MODEL_VALUE,
    label: '직접 입력...',
  });
  return normalized;
}

/**
 * Builds the declarative Tier-2 `UiNode` tree for Quick Settings from the current view model.
 *
 * @param {Record<string, unknown>} viewModel
 * @returns {Record<string, unknown>}
 */
function buildQuickSettingsSchema(viewModel) {
  const vm = viewModel && typeof viewModel === 'object' ? viewModel : {};
  const preset = getCloudPreset(vm.cloudPreset);
  const engineOptions = buildEngineOptions(vm.customProviders);
  const cloudPresetOptions = buildCloudPresetOptions();
  const cloudModelOptions = Array.isArray(vm.cloudModelOptions) && vm.cloudModelOptions.length > 0
    ? vm.cloudModelOptions
    : buildCloudModelSelectOptions([], vm.cloudModel, vm.cloudModelSelection === CLOUD_CUSTOM_MODEL_VALUE);

  const N = QUICK_SETTINGS_NODE_IDS;
  const A = QUICK_SETTINGS_ACTION_IDS;

  return {
    type: 'stack',
    id: N.root,
    children: [
      {
        type: 'row',
        id: N.statusRow,
        children: [
          {
            type: 'badge',
            id: N.statusBadge,
            variant: normalizeUiBadgeVariant(vm.statusBadgeVariant, 'success'),
            text: vm.statusBadgeText || '번역 활성',
          },
          {
            type: 'text',
            id: N.cacheSummary,
            tone: 'muted',
            text: vm.cacheSummaryText || '번역 캐시 0건',
          },
        ],
      },
      {
        type: 'section',
        id: N.errorSection,
        title: '설정 복구 필요',
        visibleWhen: { field: 'hasErrorBanner', eq: true },
        children: [
          {
            type: 'alert',
            id: N.errorBanner,
            variant: 'danger',
            text: vm.errorBannerText || '설정 파일 오류로 번역이 중단되었습니다.',
          },
          {
            type: 'button',
            id: N.recoverBtn,
            label: '기본값으로 복구',
            variant: 'danger',
            actionId: A.recoverDefaults,
            disabledWhen: { field: 'busySaveOrRecover', eq: true },
          },
        ],
      },
      {
        type: 'section',
        id: N.bridgeSection,
        title: '원격 호스트 브리지',
        visibleWhen: { field: 'showRemoteBridge', eq: true },
        children: [
          {
            type: 'row',
            id: 'qs-bridge-row',
            children: [
              {
                type: 'badge',
                id: N.bridgeStatus,
                variant: vm.bridgeConnected ? 'success' : 'warning',
                text: vm.bridgeStatusText || '원격 호스트 브리지 미연결',
              },
              {
                type: 'button',
                id: N.bridgeConnectBtn,
                label: '브리지 연결',
                actionId: A.openHostBridge,
                visibleWhen: { field: 'showBridgeConnectBtn', eq: true },
              },
            ],
          },
        ],
      },
      {
        type: 'section',
        id: N.engineSection,
        title: '번역 엔진',
        children: [
          {
            type: 'segmented',
            id: N.engineSegmented,
            field: 'provider',
            label: '번역 엔진 선택',
            options: engineOptions,
          },
          {
            type: 'text',
            id: N.engineDesc,
            tone: 'muted',
            text: describeEngine(vm.provider),
          },
        ],
      },
      {
        type: 'section',
        id: N.llmSection,
        title: '로컬 LLM 설정',
        visibleWhen: { field: 'provider', eq: BUILTIN_PROVIDER_ID.LOCAL_LLM },
        children: [
          {
            type: 'select',
            id: N.llmFormat,
            field: 'llmApiFormat',
            label: 'API 형식',
            options: [
              { value: LOCAL_LLM_FORMAT.OLLAMA, label: 'Ollama (/api/chat)' },
              { value: LOCAL_LLM_FORMAT.OPENAI, label: 'OpenAI 호환 (/v1/chat/completions)' },
            ],
          },
          {
            type: 'input',
            id: N.llmBaseUrl,
            field: 'llmBaseUrl',
            label: '서버 주소',
            inputType: 'url',
            placeholder: 'http://127.0.0.1:11434',
            submitActionId: A.saveSettings,
          },
          {
            type: 'input',
            id: N.llmModel,
            field: 'llmModel',
            label: '모델 이름',
            inputType: 'text',
            placeholder: 'gemma3:4b',
            submitActionId: A.saveSettings,
          },
          {
            type: 'input',
            id: N.llmTimeout,
            field: 'llmTimeoutMs',
            label: '타임아웃 (ms)',
            inputType: 'number',
            placeholder: '15000',
            submitActionId: A.saveSettings,
          },
          {
            type: 'toggle',
            id: N.llmAllowRemote,
            field: 'llmAllowRemoteHttps',
            label: '원격 HTTPS 엔드포인트 허용 (사설·내부 IP 자동 차단)',
          },
          {
            type: 'alert',
            id: N.llmTestResult,
            variant: feedbackKindToVariant(vm.llmTestKind),
            text: vm.llmTestText || '로컬 LLM 서버 응답을 테스트할 수 있습니다.',
          },
          {
            type: 'row',
            id: 'qs-llm-test-row',
            children: [
              {
                type: 'button',
                id: N.llmTestBtn,
                label: '연결 테스트',
                actionId: A.testLlm,
                disabledWhen: { field: 'llmTesting', eq: true },
              },
            ],
          },
        ],
      },
      {
        type: 'section',
        id: N.cloudSection,
        title: '외부 API 설정 (호스트 암호화 금고)',
        visibleWhen: { field: 'provider', eq: BUILTIN_PROVIDER_ID.CLOUD_API },
        children: [
          {
            type: 'select',
            id: N.cloudPreset,
            field: 'cloudPreset',
            label: 'API 제공자',
            options: cloudPresetOptions,
          },
          {
            type: 'input',
            id: N.cloudBaseUrl,
            field: 'cloudBaseUrl',
            label: 'HTTPS 엔드포인트',
            inputType: 'url',
            placeholder: preset.baseUrl,
            submitActionId: A.saveSettings,
          },
          {
            type: 'row',
            id: 'qs-cloud-key-row',
            children: [
              {
                type: 'badge',
                id: N.cloudKeyStatus,
                variant: normalizeUiBadgeVariant(vm.cloudKeyStatusVariant, 'default'),
                text: vm.cloudKeyStatusText || '확인 중...',
              },
              {
                type: 'button',
                id: N.cloudKeyDeleteBtn,
                label: '키 삭제',
                variant: 'danger',
                actionId: A.deleteCloudKey,
                disabledWhen: { field: 'cloudKeyDeleteDisabled', eq: true },
              },
            ],
          },
          {
            type: 'input',
            id: N.cloudApiKey,
            field: 'cloudApiKeyDraft',
            label: 'API 키 (쓰기 전용 · 호스트 암호화 금고)',
            inputType: 'password',
            placeholder: `${preset.keyPlaceholder} (새 키 입력 시에만 갱신)`,
            submitActionId: A.saveSettings,
            disabledWhen: { field: 'secretsUnavailable', eq: true },
          },
          {
            type: 'select',
            id: N.cloudModelSelect,
            field: 'cloudModelSelection',
            label: '모델 선택',
            options: cloudModelOptions,
          },
          {
            type: 'row',
            id: 'qs-cloud-model-row',
            children: [
              {
                type: 'button',
                id: N.cloudModelRefreshBtn,
                label: vm.cloudModelsLoading ? '불러오는 중...' : '불러오기',
                actionId: A.fetchCloudModels,
                disabledWhen: { field: 'cloudModelsBtnDisabled', eq: true },
              },
            ],
          },
          {
            type: 'input',
            id: N.cloudModelCustom,
            field: 'cloudModel',
            label: '직접 모델 ID 입력',
            inputType: 'text',
            placeholder: '예: gpt-5-mini, claude-sonnet-4-5',
            visibleWhen: { field: 'cloudModelSelection', eq: CLOUD_CUSTOM_MODEL_VALUE },
            submitActionId: A.saveSettings,
          },
          {
            type: 'input',
            id: N.cloudTimeout,
            field: 'cloudTimeoutMs',
            label: '타임아웃 (ms)',
            inputType: 'number',
            placeholder: '20000',
            submitActionId: A.saveSettings,
          },
          {
            type: 'alert',
            id: N.cloudTestResult,
            variant: feedbackKindToVariant(vm.cloudTestKind),
            text:
              vm.cloudTestText ||
              'API 키는 호스트 암호화 금고에 저장되며 번역 요청 시 호스트가 헤더를 주입합니다.',
          },
          {
            type: 'row',
            id: 'qs-cloud-test-row',
            children: [
              {
                type: 'button',
                id: N.cloudTestBtn,
                label: '연결 테스트',
                actionId: A.testCloud,
                disabledWhen: { field: 'cloudTestBtnDisabled', eq: true },
              },
            ],
          },
        ],
      },
      {
        type: 'section',
        id: N.optionsSection,
        title: '번역 옵션',
        children: [
          {
            type: 'toggle',
            id: N.toggleStaticUi,
            field: 'translateStaticUi',
            label: '영문 UI 한글화',
          },
          {
            type: 'toggle',
            id: N.toggleThinking,
            field: 'translateThinking',
            label: 'Thinking(추론 과정) 한국어 번역',
          },
          {
            type: 'toggle',
            id: N.toggleShowThinking,
            field: 'showThinking',
            label: 'Thinking 블록 표시',
          },
        ],
      },
      {
        type: 'section',
        id: N.updatesSection,
        title: '업데이트',
        visibleWhen: { field: 'showUpdatesBar', eq: true },
        children: [
          {
            type: 'alert',
            id: N.updateStatus,
            variant: feedbackKindToVariant(vm.updateStatusKind),
            text: vm.updateStatusText || '최신 버전',
          },
          {
            type: 'text',
            id: N.updateHostHint,
            tone: 'muted',
            visibleWhen: { field: 'hasUpdateHostHint', eq: true },
            text: vm.updateHostHintText || '',
          },
          {
            type: 'row',
            id: 'qs-update-actions',
            children: [
              {
                type: 'button',
                id: N.updateReleaseBtn,
                label: '릴리즈 보기',
                actionId: A.openRelease,
                visibleWhen: { field: 'hasReleaseUrl', eq: true },
                disabledWhen: { field: 'updateReleaseOpening', eq: true },
              },
              {
                type: 'button',
                id: N.updateCheckBtn,
                label: '업데이트 확인',
                actionId: A.checkUpdate,
                disabledWhen: { field: 'updateBusy', eq: true },
              },
              {
                type: 'button',
                id: N.updateApplyBtn,
                label: '업데이트 적용',
                variant: 'primary',
                actionId: A.applyUpdate,
                visibleWhen: { field: 'showUpdateApply', eq: true },
                disabledWhen: { field: 'updateBusy', eq: true },
              },
            ],
          },
        ],
      },
      {
        type: 'section',
        id: N.toolsSection,
        title: '도구 및 백업',
        children: [
          {
            type: 'row',
            id: 'qs-tools-row',
            children: [
              {
                type: 'button',
                id: N.retranslateBtn,
                label: '다시 번역',
                actionId: A.retranslate,
              },
              {
                type: 'button',
                id: N.clearCacheBtn,
                label: '캐시 초기화',
                variant: 'danger',
                actionId: A.clearCache,
                disabledWhen: { field: 'clearingCache', eq: true },
              },
            ],
          },
          {
            type: 'row',
            id: 'qs-backup-row',
            visibleWhen: { field: 'showBackupOrDiag', eq: true },
            children: [
              {
                type: 'button',
                id: N.exportBtn,
                label: '설정 내보내기',
                actionId: A.exportSettings,
                visibleWhen: { field: 'filesAvailable', eq: true },
                disabledWhen: { field: 'exporting', eq: true },
              },
              {
                type: 'button',
                id: N.importBtn,
                label: '설정 가져오기',
                actionId: A.importSettings,
                visibleWhen: { field: 'filesAvailable', eq: true },
                disabledWhen: { field: 'busySaveOrImport', eq: true },
              },
              {
                type: 'button',
                id: N.copyDiagBtn,
                label: '진단 복사',
                actionId: A.copyDiagnostics,
                visibleWhen: { field: 'clipboardAvailable', eq: true },
                disabledWhen: { field: 'copyingDiag', eq: true },
              },
            ],
          },
        ],
      },
      {
        type: 'divider',
        id: N.footerDivider,
      },
      {
        type: 'alert',
        id: N.feedbackAlert,
        visibleWhen: { field: 'hasFeedback', eq: true },
        variant: feedbackKindToVariant(vm.feedbackKind),
        text: vm.feedbackText || '',
      },
      {
        type: 'row',
        id: 'qs-footer-actions',
        children: [
          {
            type: 'button',
            id: N.cancelBtn,
            label: '취소',
            variant: 'default',
            actionId: A.closeModal,
            visibleWhen: { field: 'isModalSurface', eq: true },
          },
          {
            type: 'button',
            id: N.saveBtn,
            label: '저장 및 적용',
            variant: 'primary',
            actionId: A.saveSettings,
            disabledWhen: { field: 'saveInProgress', eq: true },
          },
        ],
      },
    ],
  };
}

module.exports = Object.freeze({
  CLOUD_CUSTOM_MODEL_VALUE,
  MAX_SEGMENTED_LABEL_CHARS,
  QUICK_SETTINGS_NODE_IDS,
  QUICK_SETTINGS_ACTION_IDS,
  truncateDisplayLabel,
  feedbackKindToVariant,
  normalizeUiBadgeVariant,
  buildEngineOptions,
  describeEngine,
  buildCloudPresetOptions,
  buildCloudModelSelectOptions,
  buildQuickSettingsSchema,
});
