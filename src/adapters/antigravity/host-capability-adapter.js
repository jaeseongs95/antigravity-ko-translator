'use strict';

const {
  DEFAULT_PROVIDER_ID,
  LOCAL_LLM_FORMAT,
  LOCAL_LLM_FORMAT_ALIAS,
  SNAPSHOT_STATUS,
  SECRETS_PERSISTENCE_MODE,
  TRUST_LEVEL,
  DANGEROUS_PROTO_KEYS,
  HOST_SURFACE,
  UI_THEME,
  UI_LAYOUT,
  DIAGNOSTIC_CATEGORY,
  deepFreeze,
  createFrozenMembershipSet,
  hasOwn,
} = require('../../core/enums');

const _reflectApply = Reflect.apply;
const _weakSetHas = WeakSet.prototype.has;
const _weakSetAdd = WeakSet.prototype.add;
const ADAPTED_HOST_CAPABILITIES = new WeakSet();

function isAdaptedHostCapability(candidate) {
  return Boolean(candidate && typeof candidate === 'object' && _reflectApply(_weakSetHas, ADAPTED_HOST_CAPABILITIES, [candidate]));
}

function copyOwnNullProto(obj) {
  if (!obj || typeof obj !== 'object') return Object.create(null);
  return { __proto__: null, ...obj };
}

function freezeSettingsDataDeep(data) {
  if (!data || typeof data !== 'object') return data;
  const cloned = {
    ...data,
    llmConfig: { ...(data.llmConfig || DEFAULT_LLM_CONFIG) },
    cloudApiConfig: { ...(data.cloudApiConfig || DEFAULT_CLOUD_API_CONFIG) },
    customProviders: Array.isArray(data.customProviders)
      ? data.customProviders.map((cp) => (cp && typeof cp === 'object' ? { ...cp, headers: cp.headers ? { ...cp.headers } : undefined } : cp))
      : [],
  };
  return deepFreeze(cloned);
}

/**
 * Antigravity Host Capability Adapter (Pure `AddonContextV3` — Extenra v6.1.0+ / AddonManifest.v4).
 *
 * Isolates Extenra `AddonContextV3` capability facades behind a normalized adapter so
 * vendor-neutral `src/runtime/bootstrap.js` and `quick-settings-ui.js` work identically across:
 * - Antigravity Desktop (Extenra v6.1.0+ `AddonContextV3`)
 * - Antigravity Remote Web (`AddonContextV3` via Userscript / extension / SDK test host)
 * - Standalone tests without a host capability handle (`null`)
 *
 * Legacy v1/v2 host capability handles are rejected fail-closed (`null`).
 */

const { DEFAULT_LLM_CONFIG, DEFAULT_CLOUD_API_CONFIG } = require('../translators/default-providers');
const {
  CLOUD_API_PRESETS,
  resolveKnownCloudPresetId,
  validateCloudApiConfig,
  getAllowedHostsForCloudSecretKey,
  normalizeCloudPresetId,
} = require('../translators/cloud-api');
const { validateCustomProviderSpec } = require('../translators/custom-provider');
const {
  SECRET_QUERY_RE,
  ENDPOINT_FIXED_MESSAGES,
  isPlainRecordObject,
  hasForbiddenSecretUrlParam,
  hasDangerousProtoKey,
  findForbiddenSecretHeaderKey,
  isForbiddenSecretFieldName,
  findForbiddenSecretKey,
  findForbiddenSecretKeyDeep,
  isAllowedDiagnosticCode,
  sanitizeDiagnosticObject,
  sanitizeErrorLocal,
} = require('../../core/secret-redactor');
const {
  stripTrailingSlashes,
  stripBracketsAndTrailingDots,
  isCanonicalLoopbackHost,
  isForbiddenIp,
  isForbiddenInternalHostname,
  isHttpsNonLoopbackEndpoint,
  safeParseUrl,
  validateTranslationEndpointUrl,
} = require('../translators/endpoint-validator');

const V3_SETTINGS_STORAGE_KEY = 'ko_translator_settings_v1';
const ALLOWED_NET_HTTPS_HOSTS = createFrozenMembershipSet([
  'translate.googleapis.com',
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'openrouter.ai',
  'api.deepseek.com',
  'api.groq.com',
  'api.x.ai',
  'api.mistral.ai',
  'api.together.xyz',
]);
const ALLOWED_NET_LOOPBACK_PORTS = createFrozenMembershipSet([11434]);
const FORBIDDEN_KEYS = DANGEROUS_PROTO_KEYS;
const SETTINGS_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const BOOLEAN_SETTING_KEYS = Object.freeze([
  'enabled',
  'translateThinking',
  'showThinking',
  'translateStaticUi',
]);
const ENDPOINT_FIXED_MESSAGE_SET = createFrozenMembershipSet(Object.values(ENDPOINT_FIXED_MESSAGES));
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const KNOWN_CLOUD_SECRET_KEYS = createFrozenMembershipSet(
  Object.values(CLOUD_API_PRESETS).map((preset) => preset.secretKey)
);

function isAddonContextV3(candidate) {
  return Boolean(
    candidate &&
      typeof candidate === 'object' &&
      candidate.apiVersion === 3 &&
      candidate.ui &&
      typeof candidate.ui === 'object' &&
      candidate.lifecycle &&
      typeof candidate.lifecycle === 'object'
  );
}

function extractV3Context(candidate) {
  if (isAddonContextV3(candidate)) return candidate;
  if (isAdaptedHostCapability(candidate) && isAddonContextV3(candidate.v3)) {
    return candidate.v3;
  }
  return null;
}

function sanitizeDeepPlain(rootValue) {
  let depth = 0;
  function walk(value) {
    if (depth > 8 || value === null || value === undefined) return value;
    const t = typeof value;
    if (t === 'string' || t === 'number' || t === 'boolean') return value;
    if (t !== 'object') return undefined;
    depth += 1;
    try {
      if (Array.isArray(value)) {
        return value.map((item) => walk(item));
      }
      const entries = [];
      for (const [k, v] of Object.entries(value)) {
        if (FORBIDDEN_KEYS.has(k)) continue;
        entries.push([k, walk(v)]);
      }
      return Object.fromEntries(entries);
    } finally {
      depth -= 1;
    }
  }
  return walk(rootValue);
}

function buildDefaultSettings() {
  return {
    schemaVersion: 1,
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: DEFAULT_PROVIDER_ID,
    llmConfig: { ...DEFAULT_LLM_CONFIG },
    cloudApiConfig: { ...DEFAULT_CLOUD_API_CONFIG },
    customProviders: [],
  };
}

function isValidTimeoutNumber(val) {
  return typeof val === 'number' && Number.isFinite(val) && val >= 1000 && val <= 120000;
}

function isInvalidRequiredUrlString(val) {
  return typeof val !== 'string' || !val.trim() || SETTINGS_CONTROL_CHAR_RE.test(val);
}

function resolveStrictLlmApiFormat(rawFormat, fallbackFormat) {
  if (rawFormat === undefined) {
    return {
      ok: true,
      value: fallbackFormat === LOCAL_LLM_FORMAT.OPENAI || fallbackFormat === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT ? LOCAL_LLM_FORMAT.OPENAI : LOCAL_LLM_FORMAT.OLLAMA,
    };
  }
  if (typeof rawFormat !== 'string') {
    return { ok: false, reason: 'INVALID_API_FORMAT' };
  }
  const fmt = rawFormat.trim().toLowerCase();
  if (fmt === LOCAL_LLM_FORMAT.OPENAI || fmt === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT) return { ok: true, value: LOCAL_LLM_FORMAT.OPENAI };
  if (fmt === LOCAL_LLM_FORMAT.OLLAMA) return { ok: true, value: LOCAL_LLM_FORMAT.OLLAMA };
  return { ok: false, reason: 'INVALID_API_FORMAT' };
}

function validateStrictLlmBaseUrl(rawBaseUrl, baseLlm, allowRemoteHttps) {
  if (rawBaseUrl !== undefined && isInvalidRequiredUrlString(rawBaseUrl)) {
    return { ok: false, reason: 'INVALID_LLM_BASE_URL' };
  }
  const effectiveBaseUrl =
    rawBaseUrl !== undefined ? rawBaseUrl.trim() : String(baseLlm.baseUrl || DEFAULT_LLM_CONFIG.baseUrl);
  if (hasForbiddenSecretUrlParam(effectiveBaseUrl) || SECRET_QUERY_RE.test(effectiveBaseUrl)) {
    return { ok: false, reason: 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL' };
  }
  try {
    const parsedUrl = validateTranslationEndpointUrl(effectiveBaseUrl, { allowRemoteHttps });
    return { ok: true, value: stripTrailingSlashes(parsedUrl.href) };
  } catch {
    return { ok: false, reason: 'INVALID_LLM_BASE_URL' };
  }
}

function validateStrictLlmConfigWrite(rawLlm, baseLlm) {
  const resolvedBaseLlm = baseLlm || { ...DEFAULT_LLM_CONFIG };
  if (!rawLlm || typeof rawLlm !== 'object' || Array.isArray(rawLlm)) {
    return { ok: false, reason: 'INVALID_LLM_CONFIG' };
  }
  if (findForbiddenSecretKeyDeep(rawLlm)) {
    return { ok: false, reason: 'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG' };
  }
  const rawAllowRemote = hasOwn(rawLlm, 'allowRemoteHttps') ? rawLlm.allowRemoteHttps : undefined;
  if (rawAllowRemote !== undefined && typeof rawAllowRemote !== 'boolean') {
    return { ok: false, reason: 'INVALID_ALLOW_REMOTE_HTTPS' };
  }
  const baseAllowRemote = hasOwn(resolvedBaseLlm, 'allowRemoteHttps') ? Boolean(resolvedBaseLlm.allowRemoteHttps) : false;
  const allowRemoteHttps = rawAllowRemote !== undefined ? rawAllowRemote : baseAllowRemote;

  const rawBaseUrl = hasOwn(rawLlm, 'baseUrl') ? rawLlm.baseUrl : undefined;
  const urlRes = validateStrictLlmBaseUrl(rawBaseUrl, resolvedBaseLlm, allowRemoteHttps);
  if (!urlRes.ok) return urlRes;

  const rawModel = hasOwn(rawLlm, 'model') ? rawLlm.model : undefined;
  if (
    rawModel !== undefined &&
    (typeof rawModel !== 'string' ||
      SETTINGS_CONTROL_CHAR_RE.test(rawModel) ||
      !rawModel.trim() ||
      rawModel.trim().length > 128)
  ) {
    return { ok: false, reason: 'INVALID_LLM_MODEL' };
  }
  const model =
    rawModel !== undefined ? rawModel.trim() : String(resolvedBaseLlm.model || DEFAULT_LLM_CONFIG.model);

  const rawApiFormat = hasOwn(rawLlm, 'apiFormat') ? rawLlm.apiFormat : undefined;
  const fmtRes = resolveStrictLlmApiFormat(rawApiFormat, resolvedBaseLlm.apiFormat);
  if (!fmtRes.ok) return fmtRes;

  const rawTimeout = hasOwn(rawLlm, 'timeoutMs') ? rawLlm.timeoutMs : undefined;
  if (rawTimeout !== undefined && !isValidTimeoutNumber(rawTimeout)) {
    return { ok: false, reason: 'INVALID_TIMEOUT_MS' };
  }
  const baseTimeout = Number(resolvedBaseLlm.timeoutMs);
  const fallbackTimeout = Number.isFinite(baseTimeout) ? Math.floor(baseTimeout) : DEFAULT_LLM_CONFIG.timeoutMs;
  const timeoutMs = rawTimeout !== undefined ? Math.floor(rawTimeout) : fallbackTimeout;

  return {
    ok: true,
    value: {
      baseUrl: urlRes.value,
      model,
      apiFormat: fmtRes.value,
      allowRemoteHttps,
      timeoutMs,
    },
  };
}

function validateStrictCloudApiRawFields(rawCloud) {
  if (!rawCloud || typeof rawCloud !== 'object' || Array.isArray(rawCloud)) {
    return 'INVALID_CLOUD_API_CONFIG';
  }
  if (findForbiddenSecretKeyDeep(rawCloud)) {
    return 'FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG';
  }
  if (rawCloud.preset !== undefined && (typeof rawCloud.preset !== 'string' || !resolveKnownCloudPresetId(rawCloud.preset))) {
    return 'INVALID_CLOUD_API_PRESET';
  }
  if (rawCloud.baseUrl !== undefined && isInvalidRequiredUrlString(rawCloud.baseUrl)) {
    return 'INVALID_CLOUD_API_BASE_URL';
  }
  if (
    rawCloud.baseUrl !== undefined &&
    (hasForbiddenSecretUrlParam(rawCloud.baseUrl) || SECRET_QUERY_RE.test(rawCloud.baseUrl))
  ) {
    return 'ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN';
  }
  if (
    rawCloud.model !== undefined &&
    (typeof rawCloud.model !== 'string' || SETTINGS_CONTROL_CHAR_RE.test(rawCloud.model))
  ) {
    return 'INVALID_CLOUD_API_MODEL';
  }
  if (rawCloud.timeoutMs !== undefined && !isValidTimeoutNumber(rawCloud.timeoutMs)) {
    return 'INVALID_CLOUD_API_TIMEOUT_MS';
  }
  return null;
}

function validateStrictCloudApiConfigWrite(rawCloud, baseCloud) {
  const resolvedBaseCloud = baseCloud || { ...DEFAULT_CLOUD_API_CONFIG };
  const fieldErr = validateStrictCloudApiRawFields(rawCloud);
  if (fieldErr) return { ok: false, reason: fieldErr };

  const presetChanged =
    rawCloud.preset !== undefined &&
    normalizeCloudPresetId(rawCloud.preset) !== normalizeCloudPresetId(resolvedBaseCloud.preset);
  const mergedCloud = {
    ...DEFAULT_CLOUD_API_CONFIG,
    ...resolvedBaseCloud,
    ...rawCloud,
    ...(presetChanged && rawCloud.baseUrl === undefined ? { baseUrl: undefined } : {}),
  };
  try {
    const v = validateCloudApiConfig(mergedCloud, { requireModel: false });
    return {
      ok: true,
      value: {
        preset: v.preset,
        baseUrl: v.baseUrl,
        model: v.model,
        timeoutMs: v.timeoutMs,
      },
    };
  } catch (err) {
    const msg = err && typeof err.message === 'string' ? '' + err.message : '';
    return {
      ok: false,
      reason: msg.startsWith('ERR_CLOUD_API_') ? msg : 'INVALID_CLOUD_API_BASE_URL',
    };
  }
}

function mapCustomProviderValidationError(err) {
  const msg = err && typeof err.message === 'string' ? ('' + err.message).trim() : '';
  const sanitized = sanitizeErrorLocal(err, { fallbackCode: 'INVALID_CUSTOM_PROVIDER_SPEC' });
  const code = sanitized.code;
  if (
    code === 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY' ||
    code === 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER' ||
    code === 'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS' ||
    code === 'FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS'
  ) {
    return code;
  }
  if (msg.includes('FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS')) {
    return 'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS';
  }
  if (msg.includes('FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS')) {
    return 'FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS';
  }
  if (
    code.startsWith('ERR_ENDPOINT_') ||
    code === 'ERR_INVALID_CUSTOM_PROVIDER_URL' ||
    ENDPOINT_FIXED_MESSAGE_SET.has(msg)
  ) {
    return 'ERR_INVALID_CUSTOM_PROVIDER_URL';
  }
  return 'INVALID_CUSTOM_PROVIDER_SPEC';
}

function hasForbiddenSecretHeaderKey(headers) {
  return Boolean(findForbiddenSecretHeaderKey(headers));
}

function checkStrictCustomProviderEndpoint(item) {
  const rawAllowRemote = hasOwn(item, 'allowRemoteHttps') ? item.allowRemoteHttps : undefined;
  if (rawAllowRemote !== undefined && typeof rawAllowRemote !== 'boolean') {
    return 'INVALID_ALLOW_REMOTE_HTTPS';
  }
  const rawEndpoint = hasOwn(item, 'endpointUrl') ? item.endpointUrl : hasOwn(item, 'url') ? item.url : undefined;
  if (typeof rawEndpoint === 'string' && SETTINGS_CONTROL_CHAR_RE.test(rawEndpoint)) {
    return 'ERR_INVALID_CUSTOM_PROVIDER_URL';
  }
  const epStr = String(rawEndpoint || '');
  if (hasForbiddenSecretUrlParam(epStr) || SECRET_QUERY_RE.test(epStr)) {
    return 'FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS';
  }
  return null;
}

function checkStrictCustomProviderPreconditions(item) {
  if (!isPlainRecordObject(item)) return 'INVALID_CUSTOM_PROVIDER_SPEC';
  if (hasDangerousProtoKey(item)) return 'ERR_UNSAFE_JSON_PROTO_KEY';
  if (findForbiddenSecretKey(item)) return 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER';
  if (findForbiddenSecretKeyDeep(item.bodyTemplate)) return 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY';
  if (item.headers !== undefined && !isPlainRecordObject(item.headers)) return 'INVALID_CUSTOM_PROVIDER_SPEC';
  if (hasForbiddenSecretHeaderKey(item.headers)) return 'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS';
  if (findForbiddenSecretKeyDeep(item)) return 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER';
  return checkStrictCustomProviderEndpoint(item);
}

function validateStrictCustomProviderItem(item, seen) {
  const preErr = checkStrictCustomProviderPreconditions(item);
  if (preErr) return { ok: false, reason: preErr };

  const rawEndpoint = item.endpointUrl !== undefined ? item.endpointUrl : item.url;
  let spec;
  try {
    spec = validateCustomProviderSpec({
      ...item,
      endpointUrl: rawEndpoint,
      allowRemoteHttps: item.allowRemoteHttps === true,
    });
  } catch (err) {
    return { ok: false, reason: mapCustomProviderValidationError(err) };
  }
  if (seen.has(spec.id)) {
    return { ok: false, reason: 'DUPLICATE_CUSTOM_PROVIDER_ID' };
  }
  seen.add(spec.id);
  return {
    ok: true,
    value: {
      id: spec.id,
      label: spec.label,
      endpointUrl: spec.endpointUrl,
      method: spec.method,
      headers: { ...spec.headers },
      bodyTemplate: spec.bodyTemplate,
      responsePath: spec.responsePath,
      allowRemoteHttps: spec.allowRemoteHttps,
      maxConcurrency: spec.maxConcurrency,
      timeoutMs: spec.timeoutMs,
    },
  };
}

function validateStrictCustomProvidersWrite(rawList) {
  if (!Array.isArray(rawList)) {
    return { ok: false, reason: 'INVALID_CUSTOM_PROVIDERS_LIST' };
  }
  if (rawList.length > 16) {
    return { ok: false, reason: 'TOO_MANY_CUSTOM_PROVIDERS' };
  }
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const itemRes = validateStrictCustomProviderItem(item, seen);
    if (!itemRes.ok) return itemRes;
    out.push(itemRes.value);
  }
  return { ok: true, value: out };
}

function validateStrictTopLevelMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return 'ERR_SETTINGS_MUST_BE_OBJECT';
  }
  if (hasDangerousProtoKey(raw)) {
    return 'ERR_UNSAFE_JSON_PROTO_KEY';
  }
  if (findForbiddenSecretKey(raw)) {
    return 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS';
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    return 'UNSUPPORTED_SETTINGS_SCHEMA_VERSION';
  }
  for (const boolKey of BOOLEAN_SETTING_KEYS) {
    if (raw[boolKey] !== undefined && typeof raw[boolKey] !== 'boolean') {
      return `INVALID_BOOLEAN_SETTING:${boolKey}`;
    }
  }
  if (raw.provider !== undefined) {
    if (typeof raw.provider !== 'string') {
      return 'INVALID_PROVIDER_ID';
    }
    const p = raw.provider.trim().toLowerCase();
    if (!p || FORBIDDEN_KEYS.has(p) || !PROVIDER_ID_RE.test(p)) {
      return 'INVALID_PROVIDER_ID';
    }
  }
  return null;
}

function buildSettingsWriteBase(base) {
  const baseLlm = { ...(base.llmConfig || DEFAULT_LLM_CONFIG) };
  const baseCloud = { ...(base.cloudApiConfig || DEFAULT_CLOUD_API_CONFIG) };
  return {
    schemaVersion: 1,
    enabled: base.enabled !== false,
    translateThinking: base.translateThinking !== false,
    showThinking: base.showThinking !== false,
    translateStaticUi: base.translateStaticUi !== false,
    provider: typeof base.provider === 'string' && base.provider.trim() ? base.provider.trim() : DEFAULT_PROVIDER_ID,
    llmConfig: {
      baseUrl: baseLlm.baseUrl,
      model: baseLlm.model,
      apiFormat: baseLlm.apiFormat,
      allowRemoteHttps: Boolean(baseLlm.allowRemoteHttps),
      timeoutMs: baseLlm.timeoutMs,
    },
    cloudApiConfig: {
      preset: baseCloud.preset,
      baseUrl: baseCloud.baseUrl,
      model: baseCloud.model,
      timeoutMs: baseCloud.timeoutMs,
    },
    customProviders: Array.isArray(base.customProviders) ? base.customProviders.slice() : [],
  };
}

function copyValidatedTopLevelFields(raw, out) {
  if (raw.schemaVersion !== undefined) out.schemaVersion = 1;
  for (const boolKey of BOOLEAN_SETTING_KEYS) {
    if (raw[boolKey] !== undefined) out[boolKey] = raw[boolKey];
  }
  if (raw.provider !== undefined) {
    out.provider = raw.provider.trim().toLowerCase();
  }
}

function prepareStrictV3SettingsWrite(raw, fallbackBase = buildDefaultSettings(), { mergeWithBase = false } = {}) {
  const topErr = validateStrictTopLevelMeta(raw);
  if (topErr) return { ok: false, reason: topErr, data: null };

  const base = fallbackBase || buildDefaultSettings();
  const out = mergeWithBase ? buildSettingsWriteBase(base) : {};
  copyValidatedTopLevelFields(raw, out);

  if (raw.llmConfig !== undefined) {
    const llmRes = validateStrictLlmConfigWrite(raw.llmConfig, { ...(base.llmConfig || DEFAULT_LLM_CONFIG) });
    if (!llmRes.ok) return { ok: false, reason: llmRes.reason, data: null };
    out.llmConfig = llmRes.value;
  }
  if (raw.cloudApiConfig !== undefined) {
    const cloudRes = validateStrictCloudApiConfigWrite(raw.cloudApiConfig, { ...(base.cloudApiConfig || DEFAULT_CLOUD_API_CONFIG) });
    if (!cloudRes.ok) return { ok: false, reason: cloudRes.reason, data: null };
    out.cloudApiConfig = cloudRes.value;
  }
  if (raw.customProviders !== undefined) {
    const cpRes = validateStrictCustomProvidersWrite(raw.customProviders);
    if (!cpRes.ok) return { ok: false, reason: cpRes.reason, data: null };
    out.customProviders = cpRes.value;
  }
  if (findForbiddenSecretKeyDeep(raw)) {
    return { ok: false, reason: 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS', data: null };
  }
  return { ok: true, reason: null, data: out };
}

const ALLOWED_TOP_LEVEL_SETTINGS_KEYS = createFrozenMembershipSet([
  'schemaVersion',
  'enabled',
  'translateThinking',
  'showThinking',
  'translateStaticUi',
  'provider',
  'llmConfig',
  'cloudApiConfig',
  'customProviders',
]);

function isTrivialCleanTopLevelSnapshot(data) {
  if (data.llmConfig !== undefined || data.cloudApiConfig !== undefined || data.customProviders !== undefined) {
    return false;
  }
  for (const k of Object.keys(data)) {
    if (!ALLOWED_TOP_LEVEL_SETTINGS_KEYS.has(k)) return false;
  }
  return !(typeof data.provider === 'string' && data.provider !== data.provider.trim().toLowerCase());
}

function validateStrictHostSettingsSnapshot(rawSnap) {
  if (!rawSnap || typeof rawSnap !== 'object' || rawSnap.status !== SNAPSHOT_STATUS.OK) {
    return rawSnap;
  }
  const rev = typeof rawSnap.revision === 'number' ? rawSnap.revision : 0;
  if (!rawSnap.data || typeof rawSnap.data !== 'object' || Array.isArray(rawSnap.data)) {
    return Object.freeze({
      status: SNAPSHOT_STATUS.ERROR,
      revision: rev,
      data: null,
      reason: 'SETTINGS_FILE_CORRUPTED: ERR_SETTINGS_MUST_BE_OBJECT',
    });
  }
  const prepared = prepareStrictV3SettingsWrite(rawSnap.data, buildDefaultSettings(), { mergeWithBase: false });
  if (!prepared.ok || !prepared.data) {
    return Object.freeze({
      status: SNAPSHOT_STATUS.ERROR,
      revision: rev,
      data: null,
      reason: `SETTINGS_FILE_CORRUPTED: ${sanitizeErrorLocal(prepared.reason, { fallbackCode: 'ERR_SETTINGS_INVALID_JSON' }).code}`,
    });
  }
  if (isTrivialCleanTopLevelSnapshot(rawSnap.data)) {
    return rawSnap;
  }
  return Object.freeze({
    ...rawSnap,
    status: SNAPSHOT_STATUS.OK,
    revision: rev,
    data: freezeSettingsDataDeep(prepared.data),
    reason: null,
  });
}
function sanitizeStoredSettings(raw, fallback = buildDefaultSettings()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = sanitizeDeepPlain(raw);
  if (!clean || typeof clean !== 'object') return null;

  const baseLlm = { ...(fallback.llmConfig || DEFAULT_LLM_CONFIG) };
  const next = {
    ...fallback,
    llmConfig: {
      baseUrl: baseLlm.baseUrl,
      model: baseLlm.model,
      apiFormat: baseLlm.apiFormat,
      allowRemoteHttps: Boolean(baseLlm.allowRemoteHttps),
      timeoutMs: baseLlm.timeoutMs,
    },
    cloudApiConfig: { ...DEFAULT_CLOUD_API_CONFIG, ...(fallback.cloudApiConfig || {}) },
    customProviders: Array.isArray(fallback.customProviders) ? fallback.customProviders.slice() : [],
  };

  if (typeof clean.enabled === 'boolean') next.enabled = clean.enabled;
  if (typeof clean.translateThinking === 'boolean') next.translateThinking = clean.translateThinking;
  if (typeof clean.showThinking === 'boolean') next.showThinking = clean.showThinking;
  if (typeof clean.translateStaticUi === 'boolean') next.translateStaticUi = clean.translateStaticUi;
  if (typeof clean.provider === 'string' && clean.provider.trim()) {
    const p = clean.provider.trim().toLowerCase();
    if (!FORBIDDEN_KEYS.has(p) && /^[a-z0-9][a-z0-9._:-]{0,63}$/.test(p)) {
      next.provider = p;
    }
  }
  if (clean.llmConfig && typeof clean.llmConfig === 'object' && !Array.isArray(clean.llmConfig)) {
    const srcLlm = clean.llmConfig;
    let allowRemoteHttps = hasOwn(srcLlm, 'allowRemoteHttps')
      ? srcLlm.allowRemoteHttps === true
      : next.llmConfig.allowRemoteHttps === true;
    const candidateBaseUrl = hasOwn(srcLlm, 'baseUrl') ? srcLlm.baseUrl : next.llmConfig.baseUrl;
    let baseUrl;
    if (
      typeof candidateBaseUrl === 'string' &&
      candidateBaseUrl.trim() &&
      !SETTINGS_CONTROL_CHAR_RE.test(candidateBaseUrl) &&
      !hasForbiddenSecretUrlParam(candidateBaseUrl) &&
      !SECRET_QUERY_RE.test(candidateBaseUrl)
    ) {
      try {
        const parsed = validateTranslationEndpointUrl(candidateBaseUrl.trim(), { allowRemoteHttps });
        baseUrl = stripTrailingSlashes(parsed.href);
      } catch (_err) {
        baseUrl = DEFAULT_LLM_CONFIG.baseUrl;
        allowRemoteHttps = false;
      }
    } else {
      baseUrl = DEFAULT_LLM_CONFIG.baseUrl;
      allowRemoteHttps = false;
    }
    const rawCandidateFmt = hasOwn(srcLlm, 'apiFormat') ? srcLlm.apiFormat : next.llmConfig.apiFormat;
    const normFmt = typeof rawCandidateFmt === 'string' ? rawCandidateFmt.trim().toLowerCase() : '';
    const apiFormat =
      normFmt === LOCAL_LLM_FORMAT.OPENAI || normFmt === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT
        ? LOCAL_LLM_FORMAT.OPENAI
        : LOCAL_LLM_FORMAT.OLLAMA;
    const rawTimeout = Number(hasOwn(srcLlm, 'timeoutMs') ? srcLlm.timeoutMs : next.llmConfig.timeoutMs);
    const timeoutMs =
      Number.isFinite(rawTimeout) && rawTimeout >= 1000 && rawTimeout <= 120000
        ? Math.floor(rawTimeout)
        : DEFAULT_LLM_CONFIG.timeoutMs;
    const candidateModel = hasOwn(srcLlm, 'model') ? srcLlm.model : next.llmConfig.model;
    const model =
      typeof candidateModel === 'string' &&
      candidateModel.trim() &&
      !SETTINGS_CONTROL_CHAR_RE.test(candidateModel)
        ? candidateModel.trim().slice(0, 128)
        : DEFAULT_LLM_CONFIG.model;
    next.llmConfig = {
      baseUrl,
      model,
      apiFormat,
      allowRemoteHttps: Boolean(allowRemoteHttps),
      timeoutMs,
    };
  }
  if (clean.cloudApiConfig && typeof clean.cloudApiConfig === 'object' && !Array.isArray(clean.cloudApiConfig)) {
    const strippedCloud = Object.fromEntries(
      Object.entries(clean.cloudApiConfig).filter(([k]) => !isForbiddenSecretFieldName(k))
    );
    try {
      const presetChanged =
        strippedCloud.preset !== undefined &&
        normalizeCloudPresetId(strippedCloud.preset) !== normalizeCloudPresetId(next.cloudApiConfig.preset);
      const mergedCloud = {
        ...next.cloudApiConfig,
        ...strippedCloud,
        ...(presetChanged && strippedCloud.baseUrl === undefined ? { baseUrl: undefined } : {}),
      };
      const v = validateCloudApiConfig(mergedCloud);
      next.cloudApiConfig = {
        preset: v.preset,
        baseUrl: v.baseUrl,
        model: v.model,
        timeoutMs: v.timeoutMs,
      };
    } catch {
      next.cloudApiConfig = { ...DEFAULT_CLOUD_API_CONFIG };
    }
  }
  if (Array.isArray(clean.customProviders)) {
    next.customProviders = sanitizeStoredCustomProviders(clean.customProviders);
  }
  next.schemaVersion = 1;
  return next;
}

function sanitizeStoredCustomProviders(rawList) {
  const out = [];
  const seen = new Set();
  for (const item of rawList.slice(0, 16)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    try {
      const rawEndpoint = item.endpointUrl !== undefined ? item.endpointUrl : item.url;
      const spec = validateCustomProviderSpec({
        ...item,
        endpointUrl: rawEndpoint,
        allowRemoteHttps: item.allowRemoteHttps === true,
      });
      if (seen.has(spec.id)) continue;
      seen.add(spec.id);
      out.push({
        id: spec.id,
        label: spec.label,
        endpointUrl: spec.endpointUrl,
        method: spec.method,
        headers: { ...spec.headers },
        bodyTemplate: spec.bodyTemplate,
        responsePath: spec.responsePath,
        allowRemoteHttps: spec.allowRemoteHttps,
        maxConcurrency: spec.maxConcurrency,
        timeoutMs: spec.timeoutMs,
      });
    } catch {
      // Fail-closed: drop invalid or reserved custom provider entries before persisting to v3Ctx.storage
    }
  }
  return out;
}

function makeAbortError() {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

function isAllowedLoopbackPortUrl(parsed, rawUrl = '') {
  if (!parsed || parsed.protocol !== 'http:') return false;
  if (parsed.username || parsed.password || parsed.hash) return false;
  if (rawUrl) {
    if (SETTINGS_CONTROL_CHAR_RE.test(rawUrl) || hasForbiddenSecretUrlParam(rawUrl)) return false;
    const rawRest = rawUrl.trim().slice(7);
    const rawAuthority = rawRest.split(/[/?#]/)[0];
    if (rawAuthority.includes('@')) return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') return false;
  const port = parsed.port ? Number(parsed.port) : 80;
  return ALLOWED_NET_LOOPBACK_PORTS.has(port);
}

function listContainsStringSafe(list, target) {
  if (!Array.isArray(list)) return false;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === target) return true;
  }
  return false;
}

function snapshotSecretHeaders(rawSecretHeaders) {
  if (rawSecretHeaders === undefined || rawSecretHeaders === null) {
    return { requested: false, valid: true, snapshot: null };
  }
  if (typeof rawSecretHeaders !== 'object' || Array.isArray(rawSecretHeaders)) {
    return { requested: true, valid: false, snapshot: null };
  }
  const rawEntries = Object.entries(rawSecretHeaders);
  if (rawEntries.length === 0) {
    return { requested: false, valid: true, snapshot: null };
  }
  const entries = [];
  for (const [headerName, desc] of rawEntries) {
    if (!HEADER_NAME_RE.test(headerName) || FORBIDDEN_KEYS.has(headerName.toLowerCase())) {
      return { requested: true, valid: false, snapshot: null };
    }
    if (!desc || typeof desc !== 'object' || Array.isArray(desc)) {
      return { requested: true, valid: false, snapshot: null };
    }
    const rawSecretKey = hasOwn(desc, 'secretKey') ? desc.secretKey : undefined;
    if (typeof rawSecretKey !== 'string' || !KNOWN_CLOUD_SECRET_KEYS.has(rawSecretKey)) {
      return { requested: true, valid: false, snapshot: null };
    }
    const rawPrefix = hasOwn(desc, 'prefix') ? desc.prefix : undefined;
    if (rawPrefix !== undefined && (typeof rawPrefix !== 'string' || /[\r\n\0]/.test(rawPrefix))) {
      return { requested: true, valid: false, snapshot: null };
    }
    const entry = Object.create(null);
    entry.secretKey = rawSecretKey;
    if (rawPrefix !== undefined) {
      entry.prefix = rawPrefix;
    }
    entries.push([headerName, Object.freeze(entry)]);
  }
  const snapshot = { __proto__: null, ...Object.fromEntries(entries) };
  return { requested: true, valid: true, snapshot: Object.freeze(snapshot) };
}

function areSecretHeadersAllowedForUrl(parsed, rawUrl, secretState) {
  if (!parsed || parsed.protocol !== 'https:') return false;
  if (!isHttpsNonLoopbackEndpoint(rawUrl)) return false;
  if (!secretState || !secretState.requested || !secretState.valid || !secretState.snapshot) return false;
  const host = parsed.hostname.toLowerCase();
  for (const desc of Object.values(secretState.snapshot)) {
    const allowedHosts = getAllowedHostsForCloudSecretKey(desc.secretKey);
    if (allowedHosts) {
      if (!listContainsStringSafe(allowedHosts, host)) {
        return false;
      }
      if (parsed.port !== '' && parsed.port !== '443') {
        return false;
      }
    }
  }
  return true;
}

function shouldUseV3NetFetch(rawUrl, v3Ctx, init = null, preSnapshotted = null) {
  if (!v3Ctx || !v3Ctx.net || typeof v3Ctx.net.fetch !== 'function') return false;
  const caps = (v3Ctx.env && v3Ctx.env.capabilities) || {};
  const urlStr = String(rawUrl || '');
  const parsed = safeParseUrl(urlStr);
  if (!parsed) {
    return false;
  }
  const rawSecretInit =
    init && typeof init === 'object' && hasOwn(init, 'secretHeaders') ? init.secretHeaders : undefined;
  const secretState = preSnapshotted || snapshotSecretHeaders(rawSecretInit);
  if (secretState.requested) {
    if (!areSecretHeadersAllowedForUrl(parsed, urlStr, secretState)) {
      return false;
    }
    if (typeof v3Ctx.net.canFetch === 'function') {
      try {
        const check = v3Ctx.net.canFetch(urlStr);
        return Boolean(
          check &&
            (check.allowed || (check.requiresUserApproval && caps.hasNetHttps))
        );
      } catch (_err) {
        return false;
      }
    }
    return Boolean(caps.hasNetHttps);
  }
  if (typeof v3Ctx.net.canFetch === 'function') {
    try {
      const check = v3Ctx.net.canFetch(urlStr);
      if (parsed.protocol === 'https:') {
        const allowUserApproved = Boolean(init && typeof init === 'object' && init.userApprovedHttps === true);
        return Boolean(
          check &&
            caps.hasNetHttps &&
            (check.allowed ||
              (check.requiresUserApproval && allowUserApproved && isHttpsNonLoopbackEndpoint(urlStr)))
        );
      }
      if (parsed.protocol === 'http:') {
        return Boolean(check && check.allowed && caps.hasLocalLoopback && isAllowedLoopbackPortUrl(parsed, urlStr));
      }
      return false;
    } catch (_err) {
      return false;
    }
  }
  if (parsed.protocol === 'https:') {
    return Boolean(caps.hasNetHttps && ALLOWED_NET_HTTPS_HOSTS.has(parsed.hostname.toLowerCase()));
  }
  if (parsed.protocol === 'http:') {
    if (!caps.hasLocalLoopback) return false;
    return isAllowedLoopbackPortUrl(parsed, urlStr);
  }
  return false;
}

function resolveHostManagedFetchRoute(targetUrl, v3Ctx, secretState, init = null) {
  const parsedTarget = safeParseUrl(targetUrl);
  if (!parsedTarget) {
    throw new Error(secretState.requested ? 'ERR_SECRET_HOST_MISMATCH' : 'ERR_NET_HOST_NOT_ALLOWED');
  }
  if (secretState.requested) {
    if (!areSecretHeadersAllowedForUrl(parsedTarget, targetUrl, secretState)) {
      throw new Error('ERR_SECRET_HOST_MISMATCH');
    }
    if (!shouldUseV3NetFetch(targetUrl, v3Ctx, init, secretState)) {
      throw new Error('ERR_SECRETS_NET_BRIDGE_REQUIRED');
    }
    return 'v3';
  }
  if (shouldUseV3NetFetch(targetUrl, v3Ctx, init, secretState)) {
    return 'v3';
  }
  const env = v3Ctx && v3Ctx.env && typeof v3Ctx.env === 'object' ? v3Ctx.env : {};
  const caps = env.capabilities && typeof env.capabilities === 'object' ? env.capabilities : {};
  if (
    env.surface === HOST_SURFACE.REMOTE_WEB &&
    !caps.hasLocalLoopback &&
    isAllowedLoopbackPortUrl(parsedTarget, targetUrl)
  ) {
    return 'fallback-loopback';
  }
  throw new Error(parsedTarget.protocol === 'http:' ? 'ERR_NET_LOOPBACK_NOT_ALLOWED' : 'ERR_NET_HOST_NOT_ALLOWED');
}

function sanitizeRequestHeaders(rawHeaders) {
  if (rawHeaders === undefined || rawHeaders === null) return null;
  if (typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    throw new Error('ERR_INVALID_NET_HEADER');
  }
  const entries = [];
  for (const [k, rawVal] of Object.entries(rawHeaders)) {
    if (FORBIDDEN_KEYS.has(k.toLowerCase())) continue;
    if (!HEADER_NAME_RE.test(k)) {
      throw new Error('ERR_INVALID_NET_HEADER');
    }
    const strVal = rawVal === undefined || rawVal === null ? '' : String(rawVal);
    if (/[\r\n\0]/.test(strVal)) {
      throw new Error('ERR_INVALID_NET_HEADER');
    }
    entries.push([k, strVal]);
  }
  return { __proto__: null, ...Object.fromEntries(entries) };
}

function buildV3NetInit({ rawMethod, cleanHeaders, rawBody, rawTimeout, rawSignal, secretState }) {
  const netInit = Object.create(null);
  netInit.method = typeof rawMethod === 'string' && rawMethod.trim() ? rawMethod.trim().toUpperCase() : 'GET';
  if (cleanHeaders) {
    netInit.headers = cleanHeaders;
  }
  if (secretState.requested && secretState.snapshot) {
    netInit.secretHeaders = secretState.snapshot;
  }
  if (rawBody !== undefined && rawBody !== null) {
    netInit.body = String(rawBody);
  }
  const parsedTimeout = Number(rawTimeout);
  if (Number.isFinite(parsedTimeout) && parsedTimeout > 0) {
    netInit.timeoutMs = Math.floor(parsedTimeout);
  }
  if (rawSignal && typeof rawSignal === 'object') {
    netInit.signal = rawSignal;
  }
  return netInit;
}

function buildFallbackLoopbackInit({ rawMethod, cleanHeaders, rawBody, rawSignal, rawCredentials, rawRedirect }) {
  const out = Object.create(null);
  out.method = typeof rawMethod === 'string' && rawMethod.trim() ? rawMethod.trim().toUpperCase() : 'GET';
  if (cleanHeaders) {
    out.headers = cleanHeaders;
  }
  if (rawBody !== undefined && rawBody !== null) {
    out.body = String(rawBody);
  }
  if (rawSignal && typeof rawSignal === 'object') {
    out.signal = rawSignal;
  }
  if (typeof rawCredentials === 'string') {
    out.credentials = rawCredentials;
  }
  if (typeof rawRedirect === 'string') {
    out.redirect = rawRedirect;
  }
  return out;
}

/**
 * Creates a fail-closed host-aware `fetch` wrapper routing HTTPS and loopback requests through Extenra `ctx.net.fetch`
 * with strict secret-header hostname pinning and header sanitization.
 *
 * @param {{ hostCapability?: Record<string, unknown> | null, fallbackFetch?: Function | null }} [options]
 * @returns {(url: string | URL, init?: Record<string, unknown>) => Promise<{ ok: boolean, status: number, statusText: string, text: () => Promise<string>, json: () => Promise<unknown> }>}
 */
const fetchHelpers = {
  snapshotSecretHeaders,
  resolveHostManagedFetchRoute,
  sanitizeRequestHeaders,
  buildFallbackLoopbackInit,
  buildV3NetInit,
};

function createHostAwareFetch({ hostCapability = null, fallbackFetch = null } = {}) {
  const v3Ctx = isAddonContextV3(hostCapability)
    ? hostCapability
    : isAdaptedHostCapability(hostCapability) && isAddonContextV3(hostCapability.v3)
      ? hostCapability.v3
      : null;

  return async function hostAwareFetch(url, init = {}) {
    const opts = copyOwnNullProto(init);
    const targetUrl = typeof url === 'string' ? url : String(url || '');
    const secretState = fetchHelpers.snapshotSecretHeaders(opts.secretHeaders);
    if (!v3Ctx || !v3Ctx.net || typeof v3Ctx.net.fetch !== 'function') {
      if (secretState.requested) {
        throw new Error('ERR_SECRETS_NET_BRIDGE_REQUIRED');
      }
      if (typeof fallbackFetch === 'function') {
        return fallbackFetch(targetUrl, init && typeof init === 'object' ? { ...init } : init);
      }
      throw new Error('ERR_NET_FETCH_FALLBACK_UNAVAILABLE');
    }

    const route = fetchHelpers.resolveHostManagedFetchRoute(
      targetUrl,
      v3Ctx,
      secretState,
      opts.userApprovedHttps === true ? { userApprovedHttps: true } : null
    );
    if (route === 'fallback-loopback') {
      if (typeof fallbackFetch === 'function') {
        const fallbackHeaders = fetchHelpers.sanitizeRequestHeaders(opts.headers);
        return fallbackFetch(
          targetUrl,
          fetchHelpers.buildFallbackLoopbackInit({
            rawMethod: opts.method,
            cleanHeaders: fallbackHeaders,
            rawBody: opts.body,
            rawSignal: opts.signal,
            rawCredentials: opts.credentials,
            rawRedirect: opts.redirect,
          })
        );
      }
      throw new Error('ERR_NET_LOOPBACK_NOT_ALLOWED');
    }

    const signal = init && typeof init === 'object' && init.signal ? init.signal : null;
    if (signal && signal.aborted) {
      throw makeAbortError();
    }

    const cleanHeaders = fetchHelpers.sanitizeRequestHeaders(opts.headers);
    const forwardAc =
      signal && typeof AbortController === 'function' ? new AbortController() : null;
    if (forwardAc && signal && signal.aborted) {
      forwardAc.abort();
    }
    const netInit = fetchHelpers.buildV3NetInit({
      rawMethod: opts.method,
      cleanHeaders,
      rawBody: opts.body,
      rawTimeout: opts.timeoutMs,
      rawSignal: forwardAc ? forwardAc.signal : signal,
      secretState,
    });

    let aborted = false;
    let detachAbort = null;
    const hasAbortSignal = Boolean(signal && typeof signal.addEventListener === 'function');
    const abortPromise = hasAbortSignal
      ? new Promise((_resolve, reject) => {
          const onAbort = () => {
            aborted = true;
            if (forwardAc) {
              try {
                forwardAc.abort();
              } catch {
                // Best-effort abort forwarding
              }
            }
            reject(makeAbortError());
          };
          detachAbort = () => {
            if (typeof signal.removeEventListener === 'function') {
              try {
                signal.removeEventListener('abort', onAbort);
              } catch {
                // Best-effort abort listener cleanup
              }
            }
          };
          signal.addEventListener('abort', onAbort, { once: true });
        })
      : null;

    try {
      const fetchPromise = Promise.resolve(v3Ctx.net.fetch(targetUrl, netInit));
      const res = hasAbortSignal ? await Promise.race([fetchPromise, abortPromise]) : await fetchPromise;
      if (aborted) throw makeAbortError();

      if (
        res &&
        (res.aborted === true ||
          res.reason === 'ERR_NET_ABORTED' ||
          (res.diagnostic && res.diagnostic.code === 'ERR_NET_ABORTED'))
      ) {
        throw makeAbortError();
      }

      if (!res || (res.ok === false && !res.status && (res.diagnostic || res.reason))) {
        const diagCode =
          res && res.diagnostic && isAllowedDiagnosticCode(res.diagnostic.code) ? res.diagnostic.code : null;
        const errCode =
          diagCode ||
          (res && res.reason
            ? sanitizeErrorLocal(res.reason, { fallbackCode: 'ERR_NET_FETCH_FAILED' }).code
            : 'ERR_NET_FETCH_FAILED');
        const netErr = new Error(errCode);
        netErr.code = errCode;
        if (diagCode) {
          netErr.diagnostic = sanitizeDiagnosticObject(res.diagnostic, DIAGNOSTIC_CATEGORY.NETWORK);
        }
        throw netErr;
      }

      const status = typeof res.status === 'number' ? res.status : res.ok ? 200 : 0;
      const statusText = typeof res.statusText === 'string' ? res.statusText : '';
      const bodyText = typeof res.bodyText === 'string' ? res.bodyText : '';
      return {
        ok: Boolean(res.ok && status >= 200 && status < 300),
        status,
        statusText,
        async text() {
          if (typeof res.text === 'function') {
            return res.text();
          }
          return bodyText;
        },
        async json() {
          if (typeof res.json === 'function') {
            return res.json();
          }
          return JSON.parse(bodyText);
        },
      };
    } finally {
      if (typeof detachAbort === 'function') {
        detachAbort();
      }
    }
  };
}

function createV3StorageSettingsBridge(v3Ctx) {
  const listeners = new Set();
  let revision = 1;
  let saveSeq = 0;
  let disposed = false;
  let inSelfWrite = false;
  let writeQueue = Promise.resolve();
  let lastStoredValue = undefined;
  let currentData = buildDefaultSettings();

  function makeFrozenSnap(data, rev) {
    return Object.freeze({
      status: SNAPSHOT_STATUS.OK,
      revision: rev,
      data: freezeSettingsDataDeep(data),
      reason: null,
    });
  }

  let currentSnap = makeFrozenSnap(currentData, revision);

  function emitSnapshot(snap) {
    currentSnap = snap;
    for (const cb of Array.from(listeners)) {
      try {
        cb(snap);
      } catch (_err) {
        // Isolate throwing settings subscriber from sibling listeners
      }
    }
  }

  function isStorageConflictError(err) {
    if (!err || typeof err !== 'object') return false;
    return err.code === 'ERR_STORAGE_CONFLICT' || err.message === 'ERR_STORAGE_CONFLICT';
  }

  const storage = v3Ctx && v3Ctx.storage && typeof v3Ctx.storage.get === 'function' ? v3Ctx.storage : null;
  let storageUnsub = null;
  if (storage) {
    const seqAtStart = saveSeq;
    Promise.resolve()
      .then(() => storage.get(V3_SETTINGS_STORAGE_KEY))
      .then((stored) => {
        if (disposed || saveSeq !== seqAtStart) return;
        lastStoredValue = stored;
        if (!stored) return;
        const sanitized = sanitizeStoredSettings(stored, currentData);
        if (!sanitized) return;
        currentData = sanitized;
        revision += 1;
        emitSnapshot(makeFrozenSnap(currentData, revision));
      })
      .catch(() => {
        // Non-fatal initial storage hydration failure; keep in-memory defaults until explicit save or change event
      });

    if (typeof storage.onDidChange === 'function') {
      try {
        storageUnsub = storage.onDidChange((ev) => {
          if (disposed || !ev || ev.key !== V3_SETTINGS_STORAGE_KEY) return;
          lastStoredValue = ev.newValue;
          if (inSelfWrite || !ev.newValue) return;
          const sanitized = sanitizeStoredSettings(ev.newValue, currentData);
          if (!sanitized) return;
          currentData = sanitized;
          revision += 1;
          emitSnapshot(makeFrozenSnap(currentData, revision));
        });
      } catch (_err) {
        // Host storage adapter does not permit change subscription; rely on explicit saveSnapshots
      }
    }
  }

  async function persistMergedSettings(initialMerged, nextData) {
    if (!storage) return initialMerged;
    if (typeof storage.compareAndSet === 'function') {
      let expected = lastStoredValue;
      let candidate = initialMerged;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        inSelfWrite = true;
        try {
          await storage.compareAndSet(V3_SETTINGS_STORAGE_KEY, expected, candidate);
          lastStoredValue = candidate;
          return candidate;
        } catch (err) {
          if (!isStorageConflictError(err) || attempt === 3) {
            throw err;
          }
        } finally {
          inSelfWrite = false;
        }
        const latestRaw = await storage.get(V3_SETTINGS_STORAGE_KEY);
        expected = latestRaw;
        const latestBase = (latestRaw && sanitizeStoredSettings(latestRaw, currentData)) || currentData;
        const retried = prepareStrictV3SettingsWrite(nextData, latestBase, { mergeWithBase: true });
        if (!retried.ok || !retried.data) {
          throw new Error(retried.reason || 'ERR_SETTINGS_INVALID_JSON');
        }
        candidate = retried.data;
      }
    }
    if (typeof storage.set === 'function') {
      inSelfWrite = true;
      try {
        await storage.set(V3_SETTINGS_STORAGE_KEY, initialMerged);
        lastStoredValue = initialMerged;
      } finally {
        inSelfWrite = false;
      }
    }
    return initialMerged;
  }

  return {
    getSettings() {
      return currentSnap;
    },
    onSettingsChange(cb) {
      if (disposed || typeof cb !== 'function') return () => {};
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    saveSettings(nextData) {
      if (disposed) {
        return Promise.resolve(Object.freeze({ ok: false, reason: 'ERR_INSTANCE_DISPOSED', snapshot: null }));
      }
      const runSave = async () => {
        if (disposed) {
          return Object.freeze({ ok: false, reason: 'ERR_INSTANCE_DISPOSED', snapshot: null });
        }
        const prepared = prepareStrictV3SettingsWrite(nextData, currentData, { mergeWithBase: true });
        if (!prepared.ok || !prepared.data) {
          return Object.freeze({ ok: false, reason: prepared.reason || 'ERR_SETTINGS_INVALID_JSON', snapshot: null });
        }
        const initialMerged = prepared.data;
        saveSeq += 1;
        let persisted = initialMerged;
        try {
          persisted = await persistMergedSettings(initialMerged, nextData);
        } catch (err) {
          return Object.freeze({
            ok: false,
            reason:
              sanitizeErrorLocal(err, { fallbackCode: 'ERR_SETTINGS_WRITE_FAILED' }).code || 'ERR_SETTINGS_WRITE_FAILED',
            snapshot: null,
          });
        }
        if (disposed) {
          return Object.freeze({ ok: false, reason: 'ERR_INSTANCE_DISPOSED', snapshot: null });
        }
        currentData = persisted;
        revision += 1;
        const snap = makeFrozenSnap(currentData, revision);
        emitSnapshot(snap);
        return Object.freeze({ ok: true, reason: null, snapshot: snap });
      };
      const resultPromise = writeQueue.then(runSave, runSave);
      writeQueue = resultPromise.then(
        () => undefined,
        () => undefined
      );
      return resultPromise;
    },
    dispose() {
      disposed = true;
      listeners.clear();
      if (typeof storageUnsub === 'function') {
        try {
          storageUnsub();
        } catch (_err) {
          // Best-effort subscription teardown
        }
        storageUnsub = null;
      }
    },
  };
}

function createSecretsFacade(v3Ctx) {
  const s = v3Ctx && v3Ctx.secrets && typeof v3Ctx.secrets === 'object' ? v3Ctx.secrets : null;
  if (!s || typeof s.set !== 'function' || typeof s.has !== 'function' || typeof s.delete !== 'function') {
    return Object.freeze({
      available: false,
      getPersistenceMode: () => SECRETS_PERSISTENCE_MODE.NONE,
      set: async () => ({ ok: false, reason: 'ERR_SECRETS_UNAVAILABLE' }),
      has: async () => false,
      delete: async () => false,
      keys: async () => [],
      onDidChange: () => () => {},
    });
  }
  return Object.freeze({
    available: true,
    getPersistenceMode: () => {
      if (typeof s.getPersistenceMode === 'function') {
        try {
          return s.getPersistenceMode();
        } catch (_err) {
          // Fall back to declared capability metadata when host query throws
        }
      }
      return (v3Ctx.env && v3Ctx.env.capabilities && v3Ctx.env.capabilities.secretsPersistence) || SECRETS_PERSISTENCE_MODE.OS_ENCRYPTED;
    },
    set: async (key, value) => s.set(key, value),
    has: async (key) => s.has(key),
    delete: async (key) => s.delete(key),
    keys: async () => (typeof s.keys === 'function' ? s.keys() : []),
    onDidChange: (cb) => (typeof s.onDidChange === 'function' && typeof cb === 'function' ? s.onDidChange(cb) : () => {}),
  });
}

function createLifecycleFacade(v3Ctx) {
  const lc = v3Ctx && v3Ctx.lifecycle && typeof v3Ctx.lifecycle === 'object' ? v3Ctx.lifecycle : null;
  if (!lc) return null;
  return Object.freeze({
    signal: lc.signal && typeof lc.signal === 'object' ? lc.signal : null,
    isVisible: () => {
      try {
        return typeof lc.isVisible === 'boolean' ? lc.isVisible : true;
      } catch {
        return true;
      }
    },
    onVisibilityChange:
      typeof lc.onVisibilityChange === 'function' ? (cb) => lc.onVisibilityChange(cb) : null,
    whenDomReady:
      typeof lc.whenDomReady === 'function' ? () => lc.whenDomReady() : null,
    setTimeout:
      typeof lc.setTimeout === 'function'
        ? (fn, delayMs) => lc.setTimeout(() => { if (typeof fn === 'function') fn(); }, delayMs)
        : null,
    clearTimeout:
      typeof lc.clearTimeout === 'function' ? (id) => lc.clearTimeout(id) : null,
    setInterval:
      typeof lc.setInterval === 'function'
        ? (fn, intervalMs) => lc.setInterval(() => { if (typeof fn === 'function') fn(); }, intervalMs)
        : null,
    clearInterval:
      typeof lc.clearInterval === 'function' ? (id) => lc.clearInterval(id) : null,
    addManagedListener:
      typeof lc.addManagedListener === 'function' ? lc.addManagedListener : null,
  });
}

function createUpdatesFacade(v3Ctx) {
  const u = v3Ctx && v3Ctx.updates && typeof v3Ctx.updates === 'object' ? v3Ctx.updates : null;
  if (!u || typeof u.getStatus !== 'function') {
    return Object.freeze({
      available: false,
      getStatus: async () =>
        Object.freeze({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
      check: async () =>
        Object.freeze({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
      requestUpdate: async () =>
        Object.freeze({ ok: false, supported: false, applied: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
      onStatusChange: () => () => {},
    });
  }
  return Object.freeze({
    available: true,
    getStatus: () =>
      Promise.resolve()
        .then(() => u.getStatus())
        .catch((err) => ({
          ok: false,
          supported: false,
          updateAvailable: false,
          reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_UPDATE_STATUS_FAILED' }).code,
        })),
    check: () =>
      typeof u.check === 'function'
        ? Promise.resolve()
            .then(() => u.check())
            .catch((err) => ({
              ok: false,
              supported: true,
              updateAvailable: false,
              reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_UPDATE_CHECK_FAILED' }).code,
            }))
        : Promise.resolve({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    requestUpdate: () =>
      typeof u.requestUpdate === 'function'
        ? Promise.resolve()
            .then(() => u.requestUpdate())
            .catch((err) => ({
              ok: false,
              supported: true,
              applied: false,
              reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_PLUGIN_UPDATE_FAILED' }).code,
            }))
        : Promise.resolve({ ok: false, supported: false, applied: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    onStatusChange: (cb) => {
      if (typeof u.onStatusChange !== 'function' || typeof cb !== 'function') {
        return () => {};
      }
      try {
        const unsub = u.onStatusChange(cb);
        return typeof unsub === 'function' ? unsub : () => {};
      } catch {
        return () => {};
      }
    },
  });
}

function createPortsFacade(v3Ctx) {
  const netApi = v3Ctx && v3Ctx.net && typeof v3Ctx.net === 'object' ? v3Ctx.net : null;
  if (!netApi || typeof netApi.resolvePort !== 'function') {
    return Object.freeze({
      available: false,
      resolvePort: async (target) => ({
        ok: false,
        target: typeof target === 'string' ? target.trim() : '',
        reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE',
      }),
      allocatePort: async (target) => ({
        ok: false,
        target: typeof target === 'string' ? target.trim() : '',
        reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE',
      }),
      releasePort: async (target) => ({
        ok: false,
        target: typeof target === 'string' ? target.trim() : '',
        released: false,
        reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE',
      }),
      listPorts: async () => ({
        ok: false,
        ports: Object.freeze([]),
        reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE',
      }),
    });
  }
  return Object.freeze({
    available: true,
    resolvePort: (target) => {
      const cleanTarget = typeof target === 'string' ? target.trim() : '';
      return Promise.resolve()
        .then(() => netApi.resolvePort(cleanTarget))
        .catch((err) => ({
          ok: false,
          target: cleanTarget,
          reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_PORT_RESOLVE_FAILED' }).code,
        }));
    },
    allocatePort: (target, options = {}) => {
      const cleanTarget = typeof target === 'string' ? target.trim() : '';
      if (typeof netApi.allocatePort !== 'function') {
        return Promise.resolve({ ok: false, target: cleanTarget, reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' });
      }
      const forceRotate = Boolean(options && typeof options === 'object' && options.forceRotate);
      return Promise.resolve()
        .then(() => netApi.allocatePort(cleanTarget, { forceRotate }))
        .catch((err) => ({
          ok: false,
          target: cleanTarget,
          reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_PORT_ALLOCATE_FAILED' }).code,
        }));
    },
    releasePort: (target) => {
      const cleanTarget = typeof target === 'string' ? target.trim() : '';
      if (typeof netApi.releasePort !== 'function') {
        return Promise.resolve({ ok: false, target: cleanTarget, released: false, reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' });
      }
      return Promise.resolve()
        .then(() => netApi.releasePort(cleanTarget))
        .catch((err) => ({
          ok: false,
          target: cleanTarget,
          released: false,
          reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_PORT_RELEASE_FAILED' }).code,
        }));
    },
    listPorts: () => {
      if (typeof netApi.listPorts !== 'function') {
        return Promise.resolve({ ok: false, ports: Object.freeze([]), reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' });
      }
      return Promise.resolve()
        .then(() => netApi.listPorts())
        .catch((err) => ({
          ok: false,
          ports: Object.freeze([]),
          reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_PORT_LIST_FAILED' }).code,
        }));
    },
  });
}

function createThemeFacade(v3Ctx) {
  const t = v3Ctx && v3Ctx.theme && typeof v3Ctx.theme === 'object' ? v3Ctx.theme : null;
  if (!t || typeof t.getMode !== 'function') {
    return Object.freeze({
      available: false,
      getMode: () => UI_THEME.DARK,
      getTokens: () => Object.freeze({}),
      getTokenCss: () => '',
      onDidChange: () => () => {},
    });
  }
  return Object.freeze({
    available: true,
    getMode: () => {
      try {
        return t.getMode() === UI_THEME.LIGHT ? UI_THEME.LIGHT : UI_THEME.DARK;
      } catch {
        return UI_THEME.DARK;
      }
    },
    getTokens: () => {
      if (typeof t.getTokens !== 'function') return Object.freeze({});
      try {
        const raw = t.getTokens();
        return raw && typeof raw === 'object' ? Object.freeze({ ...raw }) : Object.freeze({});
      } catch {
        return Object.freeze({});
      }
    },
    getTokenCss: () => {
      if (typeof t.getTokenCss !== 'function') return '';
      try {
        const css = t.getTokenCss();
        return typeof css === 'string' ? css : '';
      } catch {
        return '';
      }
    },
    onDidChange: (cb) => {
      if (typeof t.onDidChange !== 'function' || typeof cb !== 'function') {
        return () => {};
      }
      try {
        const unsub = t.onDidChange((snap) => {
          const mode = snap && snap.mode === UI_THEME.LIGHT ? UI_THEME.LIGHT : UI_THEME.DARK;
          const tokens = snap && snap.tokens && typeof snap.tokens === 'object' ? Object.freeze({ ...snap.tokens }) : Object.freeze({});
          cb({ mode, tokens });
        });
        return typeof unsub === 'function' ? unsub : () => {};
      } catch {
        return () => {};
      }
    },
  });
}

function createFilesFacade(v3Ctx) {
  const f = v3Ctx && v3Ctx.files && typeof v3Ctx.files === 'object' ? v3Ctx.files : null;
  if (!f || typeof f.exportText !== 'function' || typeof f.importText !== 'function') {
    return Object.freeze({
      available: false,
      exportText: async () => Object.freeze({ ok: false, reason: 'ERR_FILES_UNAVAILABLE' }),
      importText: async () => Object.freeze({ ok: false, reason: 'ERR_FILES_UNAVAILABLE' }),
    });
  }
  return Object.freeze({
    available: true,
    exportText: (opts) =>
      Promise.resolve()
        .then(() => f.exportText(opts))
        .then((res) => (res && typeof res === 'object' ? res : { ok: false, reason: 'ERR_FILE_EXPORT_FAILED' }))
        .catch((err) => ({ ok: false, reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_FILE_EXPORT_FAILED' }).code })),
    importText: (opts) =>
      Promise.resolve()
        .then(() => f.importText(opts))
        .then((res) => (res && typeof res === 'object' ? res : { ok: false, reason: 'ERR_FILE_IMPORT_FAILED' }))
        .catch((err) => ({ ok: false, reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_FILE_IMPORT_FAILED' }).code })),
  });
}

function createUiFeedbackFacade(v3Ctx) {
  const ui = v3Ctx && v3Ctx.ui && typeof v3Ctx.ui === 'object' ? v3Ctx.ui : null;
  const hasToast = Boolean(ui && typeof ui.showToast === 'function');
  const hasConfirm = Boolean(ui && typeof ui.confirm === 'function');
  return Object.freeze({
    hasToast,
    hasConfirm,
    showToast: (opts) => {
      if (!hasToast) return { id: null, dismiss: () => {} };
      try {
        const handle = ui.showToast(opts);
        return handle && typeof handle === 'object' ? handle : { id: null, dismiss: () => {} };
      } catch {
        return { id: null, dismiss: () => {} };
      }
    },
    confirm: (opts) => {
      if (!hasConfirm) return Promise.resolve(true);
      return Promise.resolve()
        .then(() => ui.confirm(opts))
        .then((res) => res === true)
        .catch(() => false);
    },
  });
}

function normalizeHostSanitizedError(res, err, opts) {
  const sanitized = sanitizeDiagnosticObject(res, DIAGNOSTIC_CATEGORY.INTERNAL);
  if (!sanitized) {
    return sanitizeErrorLocal(err, opts);
  }
  return sanitized;
}

function runHostRedactText(sec, hasRedactText, text) {
  const str = String(text == null ? '' : text);
  if (!str || !hasRedactText) return str;
  try {
    const redacted = sec.redactText(str);
    return typeof redacted === 'string' ? redacted : str;
  } catch {
    return str;
  }
}

function isFallbackDiagnosticCode(code, expectedFallback) {
  return code === 'ERR_UNKNOWN' || code === expectedFallback;
}

function runHostSanitizeError(sec, hasSanitizeError, err, opts) {
  if (!hasSanitizeError) return sanitizeErrorLocal(err, opts);
  const expectedFallback =
    opts && typeof opts === 'object' && isAllowedDiagnosticCode(opts.fallbackCode) ? opts.fallbackCode : 'ERR_UNKNOWN';
  try {
    const normalized = normalizeHostSanitizedError(sec.sanitizeError(err, opts), err, opts);
    if (!isFallbackDiagnosticCode(normalized.code, expectedFallback)) return normalized;
    const local = sanitizeErrorLocal(err, opts);
    if (!isFallbackDiagnosticCode(local.code, expectedFallback)) return local;
    if (normalized.code === 'ERR_UNKNOWN' && expectedFallback !== 'ERR_UNKNOWN') return local;
    return normalized;
  } catch {
    return sanitizeErrorLocal(err, opts);
  }
}

function createSecurityFacade(v3Ctx) {
  const sec = v3Ctx && v3Ctx.security && typeof v3Ctx.security === 'object' ? v3Ctx.security : null;
  const hasRedactText = Boolean(sec && typeof sec.redactText === 'function');
  const hasSanitizeError = Boolean(sec && typeof sec.sanitizeError === 'function');

  return Object.freeze({
    available: hasRedactText || hasSanitizeError,
    hasSanitizeError,
    redactText: (text) => runHostRedactText(sec, hasRedactText, text),
    sanitizeError: (err, opts) => runHostSanitizeError(sec, hasSanitizeError, err, opts),
  });
}

function createRemoteBridgeFacade(v3Ctx) {
  const env = v3Ctx && v3Ctx.env && typeof v3Ctx.env === 'object' ? v3Ctx.env : null;
  const ui = v3Ctx && v3Ctx.ui && typeof v3Ctx.ui === 'object' ? v3Ctx.ui : null;
  const available = Boolean(env && typeof env.getRemoteBridgeState === 'function');
  const canOpenDialog = Boolean(ui && typeof ui.openHostBridgeDialog === 'function');
  const fallbackState = Object.freeze({ available: false, connected: false, baseUrl: null });
  return Object.freeze({
    available,
    canOpenDialog,
    getState: () => {
      if (!available) return fallbackState;
      try {
        const s = env.getRemoteBridgeState();
        if (!s || typeof s !== 'object') return fallbackState;
        return Object.freeze({
          available: Boolean(s.available),
          connected: Boolean(s.connected),
          baseUrl: typeof s.baseUrl === 'string' && s.baseUrl ? s.baseUrl : null,
        });
      } catch {
        return fallbackState;
      }
    },
    onChange: (cb) => {
      if (!env || typeof env.onRemoteBridgeChange !== 'function' || typeof cb !== 'function') {
        return () => {};
      }
      try {
        const unsub = env.onRemoteBridgeChange((s) => {
          cb(
            Object.freeze({
              available: Boolean(s && s.available),
              connected: Boolean(s && s.connected),
              baseUrl: s && typeof s.baseUrl === 'string' && s.baseUrl ? s.baseUrl : null,
            })
          );
        });
        return typeof unsub === 'function' ? unsub : () => {};
      } catch {
        return () => {};
      }
    },
    openDialog: () => {
      if (!canOpenDialog) return Object.freeze({ ok: false, reason: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE' });
      try {
        const res = ui.openHostBridgeDialog();
        return res && typeof res === 'object' ? res : Object.freeze({ ok: true, reason: null });
      } catch {
        return Object.freeze({ ok: false, reason: 'ERR_HOST_BRIDGE_DIALOG_FAILED' });
      }
    },
  });
}

const EXTERNAL_URL_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/;
const STRICT_EXTERNAL_HTTPS_PREFIX_RE = /^https:\/\/[^/?#\\]/i;

function hasRawAuthorityAtSign(rawHttpsUrl) {
  const rawAuthority = rawHttpsUrl.slice(8).split(/[/?#]/)[0];
  return rawAuthority.includes('@');
}

function isDisallowedExternalHostname(rawHostname) {
  if (!rawHostname || rawHostname.includes('%')) return true;
  const cleanHost = stripBracketsAndTrailingDots(rawHostname);
  if (!cleanHost) return true;
  if (isForbiddenInternalHostname(cleanHost)) {
    return true;
  }
  if (isCanonicalLoopbackHost(cleanHost) || isForbiddenIp(cleanHost)) {
    return true;
  }
  return !cleanHost.includes('.') && !cleanHost.includes(':');
}

function createExternalNavFacade(v3Ctx) {
  const env = v3Ctx && v3Ctx.env && typeof v3Ctx.env === 'object' ? v3Ctx.env : null;
  const available = Boolean(env && typeof env.openExternal === 'function');
  return Object.freeze({
    available,
    openExternal: (rawUrl) => {
      if (!available) return Promise.resolve({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' });
      const str = typeof rawUrl === 'string' ? rawUrl.trim() : '';
      if (!str || EXTERNAL_URL_CONTROL_RE.test(rawUrl) || str.includes('\\')) {
        return Promise.resolve({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' });
      }
      const parsed = safeParseUrl(str);
      if (!parsed) {
        return Promise.resolve({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' });
      }
      if (parsed.protocol !== 'https:') {
        return Promise.resolve({ ok: false, reason: 'ERR_EXTERNAL_HTTPS_REQUIRED' });
      }
      if (!STRICT_EXTERNAL_HTTPS_PREFIX_RE.test(str)) {
        return Promise.resolve({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' });
      }
      if (parsed.username || parsed.password || hasRawAuthorityAtSign(str)) {
        return Promise.resolve({ ok: false, reason: 'ERR_EXTERNAL_URL_USERINFO_FORBIDDEN' });
      }
      if (isDisallowedExternalHostname(parsed.hostname)) {
        return Promise.resolve({ ok: false, reason: 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN' });
      }
      return Promise.resolve()
        .then(() => env.openExternal(parsed.href))
        .then((res) => (res && typeof res === 'object' ? res : { ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' }))
        .catch((err) => ({
          ok: false,
          reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_OPEN_EXTERNAL_FAILED' }).code,
        }));
    },
  });
}

function createClipboardFacade(v3Ctx) {
  const cb = v3Ctx && v3Ctx.clipboard && typeof v3Ctx.clipboard === 'object' ? v3Ctx.clipboard : null;
  const available = Boolean(cb && typeof cb.writeText === 'function');
  return Object.freeze({
    available,
    writeText: (text) => {
      if (!available) return Promise.resolve({ ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' });
      return Promise.resolve()
        .then(() => cb.writeText(String(text == null ? '' : text)))
        .then((res) => (res && typeof res === 'object' ? res : { ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' }))
        .catch((err) => ({
          ok: false,
          reason: sanitizeErrorLocal(err, { fallbackCode: 'ERR_CLIPBOARD_WRITE_FAILED' }).code,
        }));
    },
  });
}

function readHostLayoutMode(v3Ctx) {
  try {
    const mode = v3Ctx && v3Ctx.env && typeof v3Ctx.env.layoutMode === 'string' ? v3Ctx.env.layoutMode : UI_LAYOUT.DESKTOP;
    return mode === UI_LAYOUT.MOBILE || mode === UI_LAYOUT.COMPACT ? mode : UI_LAYOUT.DESKTOP;
  } catch {
    return UI_LAYOUT.DESKTOP;
  }
}

function createStyleElementSafeFromV3(v3Ctx, cssText) {
  const ui = v3Ctx && v3Ctx.ui && typeof v3Ctx.ui === 'object' ? v3Ctx.ui : null;
  if (!ui || typeof ui.createStyleElementSafe !== 'function') return null;
  try {
    const el = ui.createStyleElementSafe(String(cssText || ''));
    return el && typeof el === 'object' ? el : null;
  } catch {
    return null;
  }
}

function createDomCapabilityMethods(v3Ctx) {
  const domApi = v3Ctx && v3Ctx.dom && typeof v3Ctx.dom === 'object' ? v3Ctx.dom : null;
  return {
    getNoTranslateSelector() {
      if (domApi && typeof domApi.getNoTranslateSelector === 'function') {
        try {
          return domApi.getNoTranslateSelector();
        } catch {
          // Optional host DOM helper failed; fall back to built-in exclusion selector
        }
      }
      return null;
    },
    observeMutations(targetOrSelector, callback, opts) {
      if (domApi && typeof domApi.observeMutations === 'function') {
        return domApi.observeMutations(targetOrSelector, callback, opts);
      }
      return null;
    },
    queryAnchor(anchorKey) {
      if (domApi && typeof domApi.queryAnchor === 'function') {
        try {
          return domApi.queryAnchor(anchorKey);
        } catch {
          // Optional host DOM anchor helper failed; fall back to default query strategy
        }
      }
      return null;
    },
    isElementInsideIgnored(nodeOrEvent, opts) {
      if (domApi && typeof domApi.isElementInsideIgnored === 'function') {
        return domApi.isElementInsideIgnored(nodeOrEvent, opts);
      }
      return false;
    },
  };
}

/**
 * Adapts a raw Extenra v6.0.0+ `AddonContextV3` handle into the plugin's normalized host capability facade.
 * Non-v3 / legacy v2 handles fail closed by returning `null`.
 *
 * @param {Record<string, unknown> | null} rawHostCapability
 * @returns {Record<string, unknown> | null}
 */
function createHostCapabilityAdapter(rawHostCapability) {
  if (!rawHostCapability || typeof rawHostCapability !== 'object') {
    return null;
  }
  if (isAdaptedHostCapability(rawHostCapability)) {
    return rawHostCapability;
  }
  const v3Ctx = extractV3Context(rawHostCapability);
  if (!v3Ctx) {
    return null;
  }
  const rawSecrets = v3Ctx.secrets;
  const rawLifecycle = v3Ctx.lifecycle;
  const rawUpdates = v3Ctx.updates;
  const rawNet = v3Ctx.net;
  const rawTheme = v3Ctx.theme;
  const rawFiles = v3Ctx.files;
  const rawUi = v3Ctx.ui;
  const rawSecurity = v3Ctx.security;
  const rawClipboard = v3Ctx.clipboard;
  const rawDom = v3Ctx.dom;
  const rawEnv = v3Ctx.env;
  const rawStorage = v3Ctx.storage;

  const v3Facades = {
    createSecretsFacade,
    createLifecycleFacade,
    createUpdatesFacade,
    createPortsFacade,
    createThemeFacade,
    createFilesFacade,
    createUiFeedbackFacade,
    createSecurityFacade,
    createRemoteBridgeFacade,
    createExternalNavFacade,
    createClipboardFacade,
    readHostLayoutMode,
    createStyleElementSafeFromV3,
    createDomCapabilityMethods,
    createV3StorageSettingsBridge,
  };

  const secretsFacade = v3Facades.createSecretsFacade({ secrets: rawSecrets, env: rawEnv });
  const lifecycleFacade = v3Facades.createLifecycleFacade({ lifecycle: rawLifecycle });
  const updatesFacade = v3Facades.createUpdatesFacade({ updates: rawUpdates });
  const portsFacade = v3Facades.createPortsFacade({ net: rawNet });
  const themeFacade = v3Facades.createThemeFacade({ theme: rawTheme });
  const filesFacade = v3Facades.createFilesFacade({ files: rawFiles });
  const uiFeedbackFacade = v3Facades.createUiFeedbackFacade({ ui: rawUi });
  const securityFacade = v3Facades.createSecurityFacade({ security: rawSecurity });
  const remoteBridgeFacade = v3Facades.createRemoteBridgeFacade({ env: rawEnv, ui: rawUi });
  const externalNavFacade = v3Facades.createExternalNavFacade({ env: rawEnv });
  const clipboardFacade = v3Facades.createClipboardFacade({ clipboard: rawClipboard });
  const getLayoutMode = () => v3Facades.readHostLayoutMode({ ui: rawUi, env: rawEnv });
  const hasHostSafeStyle = Boolean(rawUi && typeof rawUi.createStyleElementSafe === 'function');
  const createStyleElementSafe = (cssText) => v3Facades.createStyleElementSafeFromV3({ ui: rawUi }, cssText);
  const domMethods = v3Facades.createDomCapabilityMethods({ dom: rawDom });
  const hasStructuredDiagnostics = Boolean(
    rawEnv && rawEnv.capabilities && rawEnv.capabilities.hasStructuredDiagnostics === true
  );
  const hostVersion =
    rawEnv && typeof rawEnv.hostVersion === 'string' ? rawEnv.hostVersion : null;
  const hostStorage = rawStorage && typeof rawStorage === 'object' ? rawStorage : null;
  const surface =
    rawEnv && typeof rawEnv.surface === 'string' ? rawEnv.surface : HOST_SURFACE.DESKTOP;

  function wrapStrictHostSave(getSettingsFn, saveFn) {
    return async function strictSaveSettings(nextData) {
      let currentBase = buildDefaultSettings();
      if (typeof getSettingsFn === 'function') {
        let currentSnap;
        try {
          currentSnap = getSettingsFn();
        } catch {
          return Object.freeze({ ok: false, reason: 'ERR_SETTINGS_BRIDGE_READ_FAILED', snapshot: null });
        }
        if (currentSnap && currentSnap.data && typeof currentSnap.data === 'object') {
          currentBase = sanitizeStoredSettings(currentSnap.data, currentBase) || currentBase;
        }
      }
      const prepared = prepareStrictV3SettingsWrite(nextData, currentBase, { mergeWithBase: false });
      if (!prepared.ok) {
        return Object.freeze({ ok: false, reason: prepared.reason, snapshot: null });
      }
      return saveFn(prepared.data);
    };
  }

  // Pure AddonContextV3 (`schemaVersion: 4`, Extenra v6.0.0+)
  const nativeSettingsBridge =
    v3Ctx.settingsBridge &&
    typeof v3Ctx.settingsBridge.get === 'function' &&
    typeof v3Ctx.settingsBridge.save === 'function'
      ? v3Ctx.settingsBridge
      : null;

  const fallbackStorageBridge = nativeSettingsBridge ? null : createV3StorageSettingsBridge({ storage: rawStorage });
  if (fallbackStorageBridge && typeof v3Ctx.lifecycle.onDispose === 'function') {
    try {
      v3Ctx.lifecycle.onDispose(() => fallbackStorageBridge.dispose());
    } catch {
      // Best-effort lifecycle teardown registration for fallback storage bridge
    }
  }

  const adapted = {
    __isHostCapabilityAdapter: true,
    apiVersion: 3,
    isV3: true,
    isPureV3: true,
    v3: v3Ctx,
    surface,
    hostVersion,
    hasStructuredDiagnostics,
    pluginId: (v3Ctx.meta && v3Ctx.meta.pluginId) || 'ko-thought-translator',
    displayName: (v3Ctx.meta && v3Ctx.meta.displayName) || 'ko-thought-translator',
    version: (v3Ctx.meta && v3Ctx.meta.version) || '6.1.0',
    sourceSchemaVersion: (v3Ctx.meta && v3Ctx.meta.sourceSchemaVersion) || 4,
    trustLevel: (v3Ctx.meta && v3Ctx.meta.trustLevel) || TRUST_LEVEL.TRUSTED,
    hasSettingsBridge: true,
    secrets: secretsFacade,
    lifecycle: lifecycleFacade,
    updates: updatesFacade,
    ports: portsFacade,
    theme: themeFacade,
    files: filesFacade,
    uiFeedback: uiFeedbackFacade,
    security: securityFacade,
    remoteBridge: remoteBridgeFacade,
    externalNav: externalNavFacade,
    clipboard: clipboardFacade,
    getLayoutMode,
    hasHostSafeStyle,
    createStyleElementSafe,
    hostStorage,
    getSettings() {
      if (nativeSettingsBridge) {
        return validateStrictHostSettingsSnapshot(nativeSettingsBridge.get());
      }
      return fallbackStorageBridge.getSettings();
    },
    onSettingsChange(cb) {
      if (nativeSettingsBridge) {
        if (typeof nativeSettingsBridge.onChange !== 'function' || typeof cb !== 'function') {
          return () => {};
        }
        return nativeSettingsBridge.onChange((snap) => {
          cb(validateStrictHostSettingsSnapshot(snap));
        });
      }
      return fallbackStorageBridge.onSettingsChange(cb);
    },
    saveSettings: nativeSettingsBridge
      ? wrapStrictHostSave(
          typeof nativeSettingsBridge.get === 'function' ? () => nativeSettingsBridge.get() : null,
          (payload) => nativeSettingsBridge.save(payload)
        )
      : (nextData) => fallbackStorageBridge.saveSettings(nextData),
    injectStyle(styleId, cssText, opts) {
      return v3Ctx.ui.injectStyle(styleId, cssText, opts);
    },
    removeStyle(styleId) {
      return v3Ctx.ui.removeStyle(styleId);
    },
    getNoTranslateSelector: domMethods.getNoTranslateSelector,
    observeMutations: domMethods.observeMutations,
    queryAnchor: domMethods.queryAnchor,
    isElementInsideIgnored: domMethods.isElementInsideIgnored,
    onDispose(fn) {
      return v3Ctx.lifecycle.onDispose(fn);
    },
  };

  const frozenAdapted = Object.freeze(adapted);
  _reflectApply(_weakSetAdd, ADAPTED_HOST_CAPABILITIES, [frozenAdapted]);
  return frozenAdapted;
}

module.exports = Object.freeze({
  V3_SETTINGS_STORAGE_KEY,
  ALLOWED_NET_HTTPS_HOSTS,
  ALLOWED_NET_LOOPBACK_PORTS,
  isAddonContextV3,
  extractV3Context,
  shouldUseV3NetFetch,
  createHostAwareFetch,
  createSecretsFacade,
  createThemeFacade,
  createFilesFacade,
  createUiFeedbackFacade,
  createSecurityFacade,
  createRemoteBridgeFacade,
  createExternalNavFacade,
  createClipboardFacade,
  readHostLayoutMode,
  createHostCapabilityAdapter,
});
