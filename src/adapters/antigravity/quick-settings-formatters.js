'use strict';

/**
 * Pure status, error, update, and diagnostics formatters for Quick Settings UI
 * (Extenra v6.1.0 Tier-2 Declarative Closed Shadow DOM).
 *
 * Strictly zero DOM construction, zero raw error echoing (Fail-Closed Allowlist),
 * and full coverage of Extenra v6.1.0 diagnostic and contract codes.
 */

const {
  BUILTIN_PROVIDER_ID,
  LOCAL_LLM_FORMAT,
  HOST_SURFACE,
  UI_LAYOUT,
  SECRETS_PERSISTENCE_MODE,
  UI_FEEDBACK_KIND,
  createFrozenMembershipSet,
} = require('../../core/enums');
const { stripTrailingSlashes, safeParseUrl } = require('../translators/endpoint-validator');
const { formatCloudApiError } = require('../translators/cloud-api');
const {
  extractV3Context,
  createSecretsFacade,
  createThemeFacade,
  createFilesFacade,
  createUiFeedbackFacade,
  createSecurityFacade,
  createRemoteBridgeFacade,
  createExternalNavFacade,
  createClipboardFacade,
  readHostLayoutMode,
} = require('./host-capability-adapter');
const { isAllowedDiagnosticCode, sanitizeErrorLocal } = require('../../core/secret-redactor');

const STATUSBAR_ADDON_ID = 'ko-translator';
const QUICK_SETTINGS_MODAL_SLOT_ID = 'ko-translator.quick-settings-modal';
const QUICK_SETTINGS_TAB_ID = 'ko-translator.quick-settings';
const HOST_ACTION_IDS = Object.freeze({
  openQuickSettings: 'open-quick-settings',
  toggleEngine: 'toggle-engine',
});

// Retained as an empty frozen string for legacy import compatibility; Extenra v6.1.0 Tier-2
// Closed Shadow DOM owns overlay styling, WCAG AA dark/light tokens, and mobile responsive rules.
const MODAL_CSS = '';

const OFFICIAL_RELEASE_ORIGIN = 'https://github.com';
const OFFICIAL_RELEASE_PATH_PREFIX = '/jaeseongs95/antigravity-ko-translator/releases';
const RELEASE_URL_CONTROL_RE = /[\u0000-\u001f\u007f]/;

/**
 * Returns whether translation is actively enabled for either static UI or thinking blocks.
 *
 * @param {Record<string, unknown> | null | undefined} status
 * @returns {boolean}
 */
function isTranslationActiveStatus(status) {
  if (!status || !status.enabled) return false;
  return status.translateStaticUi !== false || status.translateThinking !== false;
}

/**
 * Derives the persisted toggle settings object from UI toggle values.
 *
 * @param {{ translateStaticUi?: boolean, translateThinking?: boolean, showThinking?: boolean }} toggles
 * @returns {{ enabled: boolean, translateStaticUi: boolean, translateThinking: boolean, showThinking: boolean }}
 */
function deriveToggleSaveState({ translateStaticUi, translateThinking, showThinking }) {
  const staticOn = Boolean(translateStaticUi);
  const thinkingOn = Boolean(translateThinking);
  const showThinkingOn = Boolean(showThinking);
  return {
    enabled: Boolean(staticOn || thinkingOn || !showThinkingOn),
    translateStaticUi: staticOn,
    translateThinking: thinkingOn,
    showThinking: showThinkingOn,
  };
}

function sanitizeUiErrorCode(errOrReason, fallbackCode, securityFacade = null) {
  const safeFallback = isAllowedDiagnosticCode(fallbackCode) ? fallbackCode : 'ERR_UNKNOWN';
  if (errOrReason === null || errOrReason === undefined || errOrReason === '') {
    return safeFallback;
  }
  if (securityFacade && typeof securityFacade.sanitizeError === 'function') {
    try {
      const sanitized = securityFacade.sanitizeError(errOrReason, { fallbackCode: safeFallback });
      if (sanitized && typeof sanitized === 'object' && isAllowedDiagnosticCode(sanitized.code)) {
        return '' + sanitized.code;
      }
    } catch {
      // Host sanitizer unavailable or threw; fall back to local Allowlist sanitizer.
    }
  }
  return '' + sanitizeErrorLocal(errOrReason, { fallbackCode: safeFallback }).code;
}

const SAVE_ERROR_MESSAGES = Object.freeze({
  ERR_HOST_SAVE_UNSUPPORTED: '호스트 런타임이 구버전입니다. addon-host 업그레이드 후 앱을 재시작해 주세요.',
  ERR_SETTINGS_SAVE_UNAVAILABLE: '호스트 런타임이 구버전입니다. addon-host 업그레이드 후 앱을 재시작해 주세요.',
  ERR_SETTINGS_BRIDGE_NOT_BOUND: '신뢰된 설정 브리지가 연결되지 않았습니다. addon-host 신뢰 승인을 확인해 주세요.',
  ERR_SETTINGS_BRIDGE_NOT_DECLARED: '신뢰된 설정 브리지가 연결되지 않았습니다. addon-host 신뢰 승인을 확인해 주세요.',
  ERR_DUPLICATE_SETTINGS_FILE: '설정 파일 이름이 다른 애드온과 충돌했습니다. Extenra 호스트 구성을 확인해 주세요.',
  ERR_DUPLICATE_CONFIG_SCOPE_WRITER: '동일 설정 범위에 쓰기 권한 애드온이 중복 등록되었습니다.',
  ERR_IPC_PREFIX_CONFLICT: 'IPC 채널 접두사가 다른 애드온과 충돌했습니다. Extenra 설정을 확인해 주세요.',
  ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN: '보안상 평문 시크릿이 포함된 설정은 저장할 수 없습니다.',
  ERR_SETTINGS_FILE_TOO_LARGE: '설정 파일 크기가 허용 한도를 초과했습니다.',
  ERR_SETTINGS_WRITE_FAILED: '설정 파일을 저장하지 못했습니다. 파일 잠금이나 권한을 확인해 주세요.',
  ERR_SECRETS_QUOTA_EXCEEDED: '시크릿 저장소 용량 한도를 초과했습니다. 사용하지 않는 API 키를 삭제해 주세요.',
  ERR_SECRETS_VALUE_TOO_LARGE: '입력한 API 키 길이가 시크릿 저장소 허용 한도를 초과했습니다.',
});

const SAVE_ERROR_MESSAGE_MAP = new Map(Object.entries(SAVE_ERROR_MESSAGES));

function formatErrorMessage(reasonOrRes, securityFacade = null) {
  const code = sanitizeUiErrorCode(reasonOrRes, 'ERR_SETTINGS_SAVE_FAILED', securityFacade);
  const mapped = SAVE_ERROR_MESSAGE_MAP.get(code);
  if (mapped) {
    return mapped;
  }
  return `저장 실패 (${code})`;
}

const UPDATE_ERROR_MESSAGES = Object.freeze({
  ERR_UPDATE_DESKTOP_ONLY: '자동 업데이트는 Antigravity 데스크톱 앱에서만 지원됩니다.',
  ERR_UPDATE_SOURCE_UNBOUND: '업데이트 저장소가 연결되지 않았습니다. Extenra 설정에서 저장소를 연결해 주세요.',
  ERR_UNTRUSTED_ASSET_SOURCE: '신뢰된 GitHub 릴리즈 정책을 통과하지 못했습니다.',
  ERR_UNTRUSTED_NO_RELEASE: '신뢰된 GitHub 릴리즈 정책을 통과하지 못했습니다.',
  ERR_ASSET_CHECKSUM_MISMATCH: '릴리즈 파일 무결성(SHA-256) 검증에 실패했습니다.',
  ERR_ASSET_DIGEST_MISMATCH: '릴리즈 파일 무결성(SHA-256) 검증에 실패했습니다.',
  ERR_ASSET_CHECKSUM_MISSING: '릴리즈 체크섬(SHA256SUMS.txt)이 누락되어 업데이트가 차단되었습니다.',
  ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH: '모듈형 렌더러 번들 무결성(SHA-256) 검증에 실패했습니다.',
  ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH:
    '신뢰 정책 형식이 변경되었습니다. `addon-host trust approve ko-thought-translator`로 재승인해 주세요.',
  ERR_TRUST_POLICY_RENDERER_SHA_MISMATCH:
    '번들 무결성 해시가 신뢰 정책과 다릅니다. Extenra 설정에서 신뢰 승인을 갱신해 주세요.',
  ERR_TRUST_POLICY_NOT_APPROVED:
    '신뢰 정책 승인이 필요합니다. Extenra 설정 또는 `addon-host trust approve`로 승인해 주세요.',
  ERR_UPDATE_PLUGIN_ID_MISMATCH: '릴리즈 패키지의 플러그인 ID가 일치하지 않아 업데이트가 차단되었습니다.',
  ERR_UPDATE_DOWNGRADE_BLOCKED: '현재 버전보다 낮거나 같은 버전으로의 다운그레이드는 차단됩니다.',
  ERR_ALREADY_UP_TO_DATE: '이미 최신 버전입니다.',
  ERR_PLUGIN_UPDATE_BUSY: '다른 업데이트 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.',
  ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL:
    '신뢰(trusted) 플러그인 업데이트는 Extenra 설정 → 애드온 관리에서 직접 승인·적용해 주세요.',
  ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER:
    '새 버전에 권한 또는 호환성 범위 변경이 포함되어 Extenra 설정에서 직접 승인이 필요합니다.',
  ERR_UPDATE_USER_GESTURE_REQUIRED:
    '보안을 위해 버튼 클릭 등 직접 사용자 동작으로만 업데이트를 요청할 수 있습니다.',
  ERR_UPDATE_REQUEST_RATE_LIMITED:
    '업데이트 요청이 너무 잦습니다. 잠시(약 30초) 후 다시 시도해 주세요.',
  ERR_UPDATE_RATE_LIMITED:
    '업데이트 요청이 너무 잦습니다. 잠시(약 30초) 후 다시 시도해 주세요.',
  ERR_AUTO_UPDATE_DISABLED_BY_POLICY:
    '호스트 자동 업데이트 정책이 비활성화되어 있습니다. Extenra 설정에서 직접 업데이트해 주세요.',
  ERR_SELF_UPDATE_POLICY_DISABLED:
    '호스트 자동 업데이트 정책이 비활성화되어 있습니다. Extenra 설정에서 직접 업데이트해 주세요.',
});

const UPDATE_ERROR_MESSAGE_MAP = new Map(Object.entries(UPDATE_ERROR_MESSAGES));

const HOST_APPROVAL_UPDATE_REASONS = createFrozenMembershipSet([
  'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL',
  'ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER',
  'ERR_AUTO_UPDATE_DISABLED_BY_POLICY',
  'ERR_SELF_UPDATE_POLICY_DISABLED',
  'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH',
  'ERR_TRUST_POLICY_NOT_APPROVED',
]);

function formatUpdateErrorMessage(reasonOrRes, securityFacade = null) {
  const code = sanitizeUiErrorCode(reasonOrRes, 'ERR_PLUGIN_UPDATE_FAILED', securityFacade);
  const mapped = UPDATE_ERROR_MESSAGE_MAP.get(code);
  if (mapped) {
    return mapped;
  }
  return `업데이트 실패 (${code})`;
}

const IMPORT_ERROR_MESSAGES = Object.freeze({
  ERR_SETTINGS_IMPORT_EMPTY: '가져온 설정 파일이 비어 있습니다.',
  ERR_SETTINGS_IMPORT_TOO_LARGE: '설정 파일 크기가 허용 한도(64KB)를 초과했습니다.',
  ERR_SETTINGS_IMPORT_INVALID_JSON: '올바른 JSON 형식의 설정 파일이 아닙니다.',
  ERR_UNSAFE_JSON_PROTO_KEY: '허용되지 않는 JSON 키가 포함되어 가져오기가 차단되었습니다.',
  UNSUPPORTED_SETTINGS_SCHEMA_VERSION: '지원하지 않는 설정 스키마 버전입니다(schemaVersion: 1만 지원).',
  FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_FIELD_IN_SETTINGS:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL: '로컬 LLM 주소에 비밀 쿼리 파라미터가 포함되어 가져오기가 차단되었습니다.',
  ERR_CLOUD_API_HTTPS_REQUIRED: '외부 API 주소는 공개 HTTPS 엔드포인트만 허용됩니다.',
  ERR_CLOUD_API_PRESET_HOST_MISMATCH: '공식 외부 API 프리셋 주소가 공식 호스트명과 일치하지 않습니다.',
  TOO_MANY_CUSTOM_PROVIDERS: '사용자 정의 프로바이더는 최대 16개까지 가져올 수 있습니다.',
  DUPLICATE_CUSTOM_PROVIDER_ID: '중복된 사용자 정의 프로바이더 ID가 포함되어 있습니다.',
  INVALID_BOOLEAN_SETTING: '설정 스위치 값이 올바른 불리언(true/false) 형식이 아닙니다.',
  INVALID_PROVIDER_ID: '알 수 없거나 지원하지 않는 번역 프로바이더 ID입니다.',
});

const IMPORT_ERROR_MESSAGE_MAP = new Map(Object.entries(IMPORT_ERROR_MESSAGES));

function formatImportErrorMessage(reasonOrRes, securityFacade = null) {
  const code = sanitizeUiErrorCode(reasonOrRes, 'ERR_SETTINGS_IMPORT_FAILED', securityFacade);
  const mapped = IMPORT_ERROR_MESSAGE_MAP.get(code);
  if (mapped) {
    return mapped;
  }
  return `설정 가져오기 실패 (${code})`;
}

const UI_INPUT_AND_PROBE_ERROR_MESSAGES = Object.freeze({
  FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL: '서버 주소에 비밀 쿼리 파라미터(key/token 등)를 넣을 수 없습니다.',
  ERR_INVALID_LLM_TIMEOUT_MS: '타임아웃은 1000~120000ms 범위여야 합니다.',
  ERR_CLOUD_API_MODEL_REQUIRED:
    '모델을 선택하거나 직접 입력해 주세요. (API 키 입력 후 [불러오기]로 현재 제공 모델을 조회할 수 있습니다)',
  ERR_CLOUD_API_INVALID_MODEL: '올바른 모델 ID 형식이 아닙니다.',
  ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN: '외부 API 주소에 비밀 쿼리 파라미터를 넣을 수 없습니다.',
  ERR_CLOUD_API_HTTPS_REQUIRED: '외부 API 주소는 공개 HTTPS 엔드포인트만 허용됩니다.',
  ERR_CLOUD_API_PRESET_HOST_MISMATCH: '선택한 API 프리셋의 공식 HTTPS 도메인과 입력된 주소가 일치하지 않습니다.',
  ERR_SECRET_HOST_MISMATCH: '선택한 API 프리셋의 공식 HTTPS 도메인과 입력된 주소가 일치하지 않습니다.',
  ERR_ENDPOINT_NON_HTTPS_FORBIDDEN: '원격 번역 서버는 원격 HTTPS 허용 옵션을 켠 HTTPS 주소만 사용할 수 있습니다.',
  ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN: '로컬·내부 호스트명은 원격 HTTPS 엔드포인트로 허용되지 않습니다.',
  ERR_ENDPOINT_PRIVATE_IP_FORBIDDEN: '사설·루프백·예약 IP 주소는 원격 HTTPS 엔드포인트로 허용되지 않습니다.',
  ERR_ENDPOINT_UNSUPPORTED_PROTOCOL: '지원하지 않는 프로토콜입니다. http:// 또는 https:// 주소만 허용됩니다.',
  ERR_ENDPOINT_MALFORMED_URL: '올바른 서버 주소 형식이 아닙니다.',
  ERR_NET_CONNECTION_REFUSED: '서버에 연결할 수 없습니다 (ECONNREFUSED)',
  ERR_NET_CONNECTION_RESET: '서버 연결이 초기화되었습니다 (ERR_NET_CONNECTION_RESET)',
  ERR_NET_DNS_RESOLUTION_FAILED: '서버 도메인을 찾을 수 없습니다 (ERR_NET_DNS_RESOLUTION_FAILED)',
  ERR_NET_TIMEOUT: '요청 시간이 초과되었습니다 (ETIMEDOUT)',
  ERR_TIMEOUT: '요청 시간이 초과되었습니다 (ERR_TIMEOUT)',
  ERR_NET_ABORTED: '요청이 취소되었습니다 (ERR_NET_ABORTED)',
  ERR_NET_HOST_NOT_ALLOWED: '호스트 네트워크 허용 목록에 없는 도메인입니다 (ERR_NET_HOST_NOT_ALLOWED)',
  ERR_NET_LOOPBACK_NOT_ALLOWED: '허용되지 않은 로컬 루프백 포트입니다 (ERR_NET_LOOPBACK_NOT_ALLOWED)',
  ERR_NET_PRIVATE_IP_BLOCKED: '사설·예약 IP 주소로의 연결이 차단되었습니다 (ERR_NET_PRIVATE_IP_BLOCKED)',
  ERR_NET_REQUEST_FAILED: '네트워크 요청에 실패했습니다 (ERR_NET_REQUEST_FAILED)',
});

const UI_INPUT_AND_PROBE_ERROR_MESSAGE_MAP = new Map(Object.entries(UI_INPUT_AND_PROBE_ERROR_MESSAGES));

function formatUiInputOrProbeError(err, securityFacade = null, { fallbackCode = 'ERR_UNKNOWN', prefix = '' } = {}) {
  const code = sanitizeUiErrorCode(err, fallbackCode, securityFacade);
  const mapped = UI_INPUT_AND_PROBE_ERROR_MESSAGE_MAP.get(code);
  if (mapped) {
    return prefix ? `${prefix}: ${mapped}` : mapped;
  }
  return prefix ? `${prefix} (${code})` : `설정 오류 (${code})`;
}

function formatCloudResultFailure(prefix, res, securityFacade = null) {
  const status = res && Number.isInteger(res.status) && res.status >= 100 && res.status <= 599 ? res.status : null;
  const providerCode = res && typeof res.providerCode === 'string' ? res.providerCode : '';
  if (res && res.code === 'ERR_CLOUD_API_EMPTY_MODELS') {
    return `${prefix} (사용 가능한 모델 목록이 비어 있습니다.)`;
  }
  if (res && res.code === 'ERR_CLOUD_API_EMPTY_RESPONSE') {
    return `${prefix} (응답 본문에 번역 텍스트가 비어 있습니다.)`;
  }
  if (status !== null) {
    return `${prefix} (${formatCloudApiError(status, providerCode)})`;
  }
  const code = sanitizeUiErrorCode(res, 'ERR_CLOUD_API_REQUEST_FAILED', securityFacade);
  return `${prefix} (${formatCloudApiError(code)})`;
}

function formatPersistenceLabel(mode) {
  if (mode === SECRETS_PERSISTENCE_MODE.OS_ENCRYPTED) return 'OS 암호화';
  if (mode === SECRETS_PERSISTENCE_MODE.REMOTE_BRIDGE) return '원격 브리지';
  if (mode === SECRETS_PERSISTENCE_MODE.SESSION_MEMORY || mode === SECRETS_PERSISTENCE_MODE.MEMORY) {
    return '세션 메모리';
  }
  if (mode === SECRETS_PERSISTENCE_MODE.UNAVAILABLE) return '사용 불가';
  return '미지원';
}

function summarizePluginUpdateInfo(info, fallbackVersion, securityFacade = null) {
  const curVer = (info && info.currentVersion) || fallbackVersion || '';
  const latestVer = (info && info.latestVersion) || curVer;
  const verTag = curVer ? `v${curVer}` : '';
  if (info && info.pendingTrustApproval) {
    return {
      text: `플러그인 ${latestVer ? `v${latestVer}` : verTag} · Extenra 설정 화면에서 신뢰 승인 필요`,
      kind: 'warn',
      showApply: false,
    };
  }
  if (info && info.updateAvailable && latestVer) {
    return {
      text: `새 버전 v${latestVer} 사용 가능 (현재 ${verTag || '설치됨'})`,
      kind: 'info',
      showApply: true,
    };
  }
  const infoCode =
    info && (info.diagnostic || info.reason) ? sanitizeUiErrorCode(info, 'ERR_PLUGIN_UPDATE_FAILED', securityFacade) : null;
  if (info && (info.requiresHostApproval || (infoCode && HOST_APPROVAL_UPDATE_REASONS.has(infoCode)))) {
    return {
      text: formatUpdateErrorMessage(infoCode || 'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL', securityFacade),
      kind: 'warn',
      showApply: false,
    };
  }
  if (info && info.ok === false && infoCode) {
    return {
      text: formatUpdateErrorMessage(info, securityFacade),
      kind: 'err',
      showApply: false,
    };
  }
  return {
    text: verTag ? `플러그인 ${verTag} · 최신 버전` : '최신 버전',
    kind: 'ok',
    showApply: false,
  };
}

function formatUpdateHostHint(hostInfo) {
  if (hostInfo && hostInfo.restartRequired) {
    const staged = hostInfo.stagedVersion ? ` v${hostInfo.stagedVersion}` : '';
    return `Extenra 호스트${staged} 업데이트가 준비되었습니다. 앱을 재시작해 주세요.`;
  }
  if (hostInfo && hostInfo.updateAvailable && hostInfo.latestVersion) {
    return `Extenra 호스트 v${hostInfo.latestVersion} 업데이트 가능 (Extenra 설정에서 적용)`;
  }
  return '';
}

function sanitizeOfficialReleaseUrl(rawUrl) {
  const str = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!str || RELEASE_URL_CONTROL_RE.test(str) || str.includes('\\')) return null;
  const schemeIdx = str.indexOf('://');
  if (schemeIdx < 0) return null;
  const rawAuthority = str.slice(schemeIdx + 3).split(/[/?#]/)[0];
  if (!rawAuthority || rawAuthority.includes('@')) return null;
  const parsed = safeParseUrl(str);
  if (!parsed) return null;
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.port !== '' ||
    parsed.origin !== OFFICIAL_RELEASE_ORIGIN
  ) {
    return null;
  }
  const pathname = parsed.pathname;
  if (pathname !== OFFICIAL_RELEASE_PATH_PREFIX && !pathname.startsWith(`${OFFICIAL_RELEASE_PATH_PREFIX}/`)) {
    return null;
  }
  return parsed.href;
}

function computeStatusbarMeta(status) {
  const active = isTranslationActiveStatus(status);
  const provider = status && typeof status.provider === 'string' ? status.provider : null;
  let label;
  let engineName;
  if (!active) {
    label = '번역:꺼짐';
    engineName = '꺼짐';
  } else if (provider === BUILTIN_PROVIDER_ID.LOCAL_LLM) {
    label = '번역:LLM';
    engineName = '로컬 LLM';
  } else if (provider === BUILTIN_PROVIDER_ID.CLOUD_API) {
    label = '번역:API';
    engineName = '외부 API';
  } else if (provider === BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE) {
    label = '번역:구글';
    engineName = '구글 번역';
  } else {
    const shortId = String(provider || '커스텀').slice(0, 14);
    label = `번역:${shortId}`;
    engineName = provider || '커스텀';
  }
  const title = active
    ? `한국어 번역기 (${engineName}) · 클릭: 빠른 설정 · Shift+클릭: 구글↔로컬 LLM 즉시 전환`
    : '한국어 번역기 (꺼짐) · 클릭: 빠른 설정 · Shift+클릭: 켜기 및 엔진 전환';
  return {
    id: STATUSBAR_ADDON_ID,
    label,
    title,
    description: '구글 번역 / 로컬 LLM 전환 및 번역 옵션 관리',
    order: 20,
    defaultEnabled: true,
  };
}

function buildProbeUrl(baseUrl, apiFormat) {
  const cleanBase = stripTrailingSlashes(baseUrl);
  if (apiFormat === LOCAL_LLM_FORMAT.OPENAI) {
    return /\/v1$/i.test(cleanBase) ? `${cleanBase}/models` : `${cleanBase}/v1/models`;
  }
  return `${cleanBase.replace(/\/v1$/i, '')}/api/tags`;
}

function buildRedactedDiagnosticsText(status, hostCapability, layoutMode, redactFn) {
  const safeStatus = status && typeof status === 'object' ? status : {};
  const payload = {
    pluginId: 'ko-thought-translator',
    version: safeStatus.version || (hostCapability && hostCapability.version) || 'unknown',
    surface: (hostCapability && hostCapability.surface) || safeStatus.hostId || HOST_SURFACE.UNKNOWN,
    hostVersion: (hostCapability && hostCapability.hostVersion) || null,
    layoutMode: layoutMode || UI_LAYOUT.DESKTOP,
    enabled: Boolean(safeStatus.enabled),
    provider: safeStatus.provider || null,
    translateThinking: Boolean(safeStatus.translateThinking),
    showThinking: Boolean(safeStatus.showThinking),
    translateStaticUi: Boolean(safeStatus.translateStaticUi),
    cacheSize: Number(safeStatus.cacheSize) || 0,
    lastError: safeStatus.lastError ? sanitizeErrorLocal(safeStatus.lastError, { fallbackCode: 'ERR_UNKNOWN' }).code : null,
  };
  return redactFn(JSON.stringify(payload, null, 2));
}

function resolveThemeFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.theme &&
    typeof hostCapability.theme.available === 'boolean' &&
    typeof hostCapability.theme.getMode === 'function'
  ) {
    return hostCapability.theme;
  }
  return createThemeFacade(v3Ctx || hostCapability);
}

function resolveFilesFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.files &&
    typeof hostCapability.files.available === 'boolean' &&
    typeof hostCapability.files.exportText === 'function'
  ) {
    return hostCapability.files;
  }
  return createFilesFacade(v3Ctx || hostCapability);
}

function resolveUiFeedbackFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.uiFeedback &&
    typeof hostCapability.uiFeedback.hasToast === 'boolean' &&
    typeof hostCapability.uiFeedback.showToast === 'function'
  ) {
    return hostCapability.uiFeedback;
  }
  return createUiFeedbackFacade(v3Ctx || hostCapability);
}

function resolveSecurityFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.security &&
    typeof hostCapability.security.available === 'boolean' &&
    typeof hostCapability.security.redactText === 'function'
  ) {
    if (typeof hostCapability.security.sanitizeError === 'function') {
      return hostCapability.security;
    }
    return Object.freeze({
      available: hostCapability.security.available,
      hasSanitizeError: false,
      redactText: hostCapability.security.redactText,
      sanitizeError: (err, opts) => sanitizeErrorLocal(err, opts),
    });
  }
  return createSecurityFacade(v3Ctx || hostCapability);
}

function resolveRemoteBridgeFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.remoteBridge &&
    typeof hostCapability.remoteBridge.available === 'boolean' &&
    typeof hostCapability.remoteBridge.getState === 'function'
  ) {
    return hostCapability.remoteBridge;
  }
  return createRemoteBridgeFacade(v3Ctx || hostCapability);
}

function resolveExternalNavFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.externalNav &&
    typeof hostCapability.externalNav.available === 'boolean' &&
    typeof hostCapability.externalNav.openExternal === 'function'
  ) {
    return hostCapability.externalNav;
  }
  return createExternalNavFacade(v3Ctx || hostCapability);
}

function resolveClipboardFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.clipboard &&
    typeof hostCapability.clipboard.available === 'boolean' &&
    typeof hostCapability.clipboard.writeText === 'function'
  ) {
    return hostCapability.clipboard;
  }
  return createClipboardFacade(v3Ctx || hostCapability);
}

function resolveLayoutMode(hostCapability, v3Ctx) {
  if (hostCapability && typeof hostCapability.getLayoutMode === 'function') {
    try {
      const m = hostCapability.getLayoutMode();
      return m === UI_LAYOUT.MOBILE || m === UI_LAYOUT.COMPACT ? m : UI_LAYOUT.DESKTOP;
    } catch {
      return UI_LAYOUT.DESKTOP;
    }
  }
  return readHostLayoutMode(v3Ctx || hostCapability);
}

function resolveUpdatesFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.updates &&
    typeof hostCapability.updates === 'object' &&
    typeof hostCapability.updates.available === 'boolean'
  ) {
    return hostCapability.updates;
  }
  const u = (v3Ctx && v3Ctx.updates) || (hostCapability && hostCapability.updates);
  if (u && typeof u.getStatus === 'function') {
    return {
      available: true,
      getStatus: () => Promise.resolve().then(() => u.getStatus()),
      check: () =>
        typeof u.check === 'function'
          ? Promise.resolve().then(() => u.check())
          : Promise.resolve({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
      requestUpdate: () =>
        typeof u.requestUpdate === 'function'
          ? Promise.resolve().then(() => u.requestUpdate())
          : Promise.resolve({ ok: false, supported: false, applied: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
      onStatusChange: (cb) =>
        typeof u.onStatusChange === 'function' && typeof cb === 'function' ? u.onStatusChange(cb) : () => {},
    };
  }
  return {
    available: false,
    getStatus: async () => ({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    check: async () => ({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    requestUpdate: async () => ({ ok: false, supported: false, applied: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    onStatusChange: () => () => {},
  };
}

function resolveSecretsFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.secrets &&
    typeof hostCapability.secrets.available === 'boolean' &&
    typeof hostCapability.secrets.set === 'function'
  ) {
    return hostCapability.secrets;
  }
  return createSecretsFacade(v3Ctx || hostCapability);
}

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

function composeAbortWithExternalSignal(ac, externalSignal) {
  if (!externalSignal) {
    return { signal: ac.signal, onExternalAbort: null };
  }
  if (externalSignal.aborted) {
    abortControllerSafe(ac);
    return { signal: ac.signal, onExternalAbort: null };
  }
  if (typeof externalSignal.addEventListener === 'function') {
    const onExternalAbort = () => {
      abortControllerSafe(ac);
    };
    try {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      return { signal: ac.signal, onExternalAbort };
    } catch (err) {
      return {
        signal: ac.signal,
        onExternalAbort: null,
        subscribeErrorCode: sanitizeUiErrorCode(err, 'ERR_LIFECYCLE_ABORT_SUBSCRIBE_FAILED'),
      };
    }
  }
  return { signal: ac.signal, onExternalAbort: null };
}

module.exports = Object.freeze({
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  MODAL_CSS,
  isTranslationActiveStatus,
  deriveToggleSaveState,
  sanitizeUiErrorCode,
  formatErrorMessage,
  formatUpdateErrorMessage,
  HOST_APPROVAL_UPDATE_REASONS,
  formatImportErrorMessage,
  formatUiInputOrProbeError,
  formatCloudResultFailure,
  formatPersistenceLabel,
  summarizePluginUpdateInfo,
  formatUpdateHostHint,
  sanitizeOfficialReleaseUrl,
  computeStatusbarMeta,
  buildProbeUrl,
  buildRedactedDiagnosticsText,
  resolveThemeFacade,
  resolveFilesFacade,
  resolveUiFeedbackFacade,
  resolveSecurityFacade,
  resolveRemoteBridgeFacade,
  resolveExternalNavFacade,
  resolveClipboardFacade,
  resolveLayoutMode,
  resolveUpdatesFacade,
  resolveSecretsFacade,
  composeAbortWithExternalSignal,
  extractV3Context,
});
