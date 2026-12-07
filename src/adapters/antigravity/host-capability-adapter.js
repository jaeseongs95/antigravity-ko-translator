'use strict';

/**
 * Antigravity Host Capability Adapter (AddonContextV3 Primary + V2 Compat — AddonManifest.v3).
 *
 * Isolates all `AddonContextV3` vs. legacy v2 `addonHost` differences behind a clean
 * capability facade so vendor-neutral `src/runtime/bootstrap.js` and `quick-settings-ui.js`
 * work identically across:
 * - Antigravity Desktop (Extenra v3.3.0+ `AddonContextV3` & v2 compat)
 * - Antigravity Remote Web (`AddonContextV3` via Userscript / extension / SDK test host)
 * - Standalone tests without a host capability handle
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
  FORBIDDEN_SECRET_KEY_SET,
  SECRET_QUERY_RE,
  isPlainRecordObject,
  hasForbiddenSecretUrlParam,
  hasDangerousProtoKey,
  findForbiddenSecretHeaderKey,
  findForbiddenSecretKey,
  findForbiddenSecretKeyDeep,
  isAllowedDiagnosticCode,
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
const ALLOWED_NET_HTTPS_HOSTS = new Set([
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
const ALLOWED_NET_LOOPBACK_PORTS = new Set([11434]);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SETTINGS_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const BOOLEAN_SETTING_KEYS = Object.freeze([
  'enabled',
  'translateThinking',
  'showThinking',
  'translateStaticUi',
]);
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const CUSTOM_URL_ERROR_RE = /(?:endpointUrl|URL|protocol|loopback|HTTPS|hostname|IP|userinfo|control char)/i;
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const KNOWN_CLOUD_SECRET_KEYS = new Set(Object.values(CLOUD_API_PRESETS).map((preset) => preset.secretKey));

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
  if (candidate && typeof candidate === 'object' && isAddonContextV3(candidate.v3)) {
    return candidate.v3;
  }
  return null;
}

function sanitizeDeepPlain(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeepPlain(item, depth + 1));
  }
  if (t === 'object') {
    const out = {};
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = sanitizeDeepPlain(value[k], depth + 1);
    }
    return out;
  }
  return undefined;
}

function buildDefaultSettings() {
  return {
    schemaVersion: 1,
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: 'google-translate',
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
      value: fallbackFormat === 'openai' || fallbackFormat === 'openai-compat' ? 'openai' : 'ollama',
    };
  }
  if (typeof rawFormat !== 'string') {
    return { ok: false, reason: 'INVALID_API_FORMAT' };
  }
  const fmt = rawFormat.trim().toLowerCase();
  if (fmt === 'openai' || fmt === 'openai-compat') return { ok: true, value: 'openai' };
  if (fmt === 'ollama') return { ok: true, value: 'ollama' };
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
  } catch (_err) {
    return { ok: false, reason: 'INVALID_LLM_BASE_URL' };
  }
}

function validateStrictLlmConfigWrite(rawLlm, baseLlm = DEFAULT_LLM_CONFIG) {
  if (!rawLlm || typeof rawLlm !== 'object' || Array.isArray(rawLlm)) {
    return { ok: false, reason: 'INVALID_LLM_CONFIG' };
  }
  if (findForbiddenSecretKey(rawLlm)) {
    return { ok: false, reason: 'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG' };
  }
  if (rawLlm.allowRemoteHttps !== undefined && typeof rawLlm.allowRemoteHttps !== 'boolean') {
    return { ok: false, reason: 'INVALID_ALLOW_REMOTE_HTTPS' };
  }
  const allowRemoteHttps =
    rawLlm.allowRemoteHttps !== undefined ? rawLlm.allowRemoteHttps : Boolean(baseLlm.allowRemoteHttps);

  const urlRes = validateStrictLlmBaseUrl(rawLlm.baseUrl, baseLlm, allowRemoteHttps);
  if (!urlRes.ok) return urlRes;

  if (
    rawLlm.model !== undefined &&
    (typeof rawLlm.model !== 'string' ||
      SETTINGS_CONTROL_CHAR_RE.test(rawLlm.model) ||
      !rawLlm.model.trim() ||
      rawLlm.model.trim().length > 128)
  ) {
    return { ok: false, reason: 'INVALID_LLM_MODEL' };
  }
  const model =
    rawLlm.model !== undefined ? rawLlm.model.trim() : String(baseLlm.model || DEFAULT_LLM_CONFIG.model);

  const fmtRes = resolveStrictLlmApiFormat(rawLlm.apiFormat, baseLlm.apiFormat);
  if (!fmtRes.ok) return fmtRes;

  if (rawLlm.timeoutMs !== undefined && !isValidTimeoutNumber(rawLlm.timeoutMs)) {
    return { ok: false, reason: 'INVALID_TIMEOUT_MS' };
  }
  const baseTimeout = Number(baseLlm.timeoutMs);
  const fallbackTimeout = Number.isFinite(baseTimeout) ? Math.floor(baseTimeout) : DEFAULT_LLM_CONFIG.timeoutMs;
  const timeoutMs = rawLlm.timeoutMs !== undefined ? Math.floor(rawLlm.timeoutMs) : fallbackTimeout;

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
  if (findForbiddenSecretKey(rawCloud)) {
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

function validateStrictCloudApiConfigWrite(rawCloud, baseCloud = DEFAULT_CLOUD_API_CONFIG) {
  const fieldErr = validateStrictCloudApiRawFields(rawCloud);
  if (fieldErr) return { ok: false, reason: fieldErr };

  const presetChanged =
    rawCloud.preset !== undefined &&
    normalizeCloudPresetId(rawCloud.preset) !== normalizeCloudPresetId(baseCloud.preset);
  const mergedCloud = {
    ...DEFAULT_CLOUD_API_CONFIG,
    ...baseCloud,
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
    const msg = err && typeof err.message === 'string' ? err.message : '';
    return {
      ok: false,
      reason: msg.startsWith('ERR_CLOUD_API_') ? msg : 'INVALID_CLOUD_API_BASE_URL',
    };
  }
}

function mapCustomProviderValidationError(err) {
  const msg = err && typeof err.message === 'string' ? err.message : '';
  if (msg.startsWith('FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY')) {
    return 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY';
  }
  if (msg.startsWith('FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER')) {
    return 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER';
  }
  if (msg.includes('FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS')) {
    return 'FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS';
  }
  if (msg.includes('FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS')) {
    return 'FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS';
  }
  if (CUSTOM_URL_ERROR_RE.test(msg)) {
    return 'ERR_INVALID_CUSTOM_PROVIDER_URL';
  }
  return 'INVALID_CUSTOM_PROVIDER_SPEC';
}

function hasForbiddenSecretHeaderKey(headers) {
  return Boolean(findForbiddenSecretHeaderKey(headers));
}

function checkStrictCustomProviderEndpoint(item) {
  if (item.allowRemoteHttps !== undefined && typeof item.allowRemoteHttps !== 'boolean') {
    return 'INVALID_ALLOW_REMOTE_HTTPS';
  }
  const rawEndpoint = item.endpointUrl !== undefined ? item.endpointUrl : item.url;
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
      return `INVALID_PROVIDER_ID:${String(raw.provider)}`;
    }
    const p = raw.provider.trim().toLowerCase();
    if (!p || FORBIDDEN_KEYS.has(p) || !PROVIDER_ID_RE.test(p)) {
      return `INVALID_PROVIDER_ID:${raw.provider}`;
    }
  }
  return null;
}

function buildSettingsWriteBase(base) {
  const baseLlm = base.llmConfig || DEFAULT_LLM_CONFIG;
  const baseCloud = base.cloudApiConfig || DEFAULT_CLOUD_API_CONFIG;
  return {
    schemaVersion: 1,
    enabled: base.enabled !== false,
    translateThinking: base.translateThinking !== false,
    showThinking: base.showThinking !== false,
    translateStaticUi: base.translateStaticUi !== false,
    provider: typeof base.provider === 'string' && base.provider.trim() ? base.provider.trim() : 'google-translate',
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
    const llmRes = validateStrictLlmConfigWrite(raw.llmConfig, base.llmConfig || DEFAULT_LLM_CONFIG);
    if (!llmRes.ok) return { ok: false, reason: llmRes.reason, data: null };
    out.llmConfig = llmRes.value;
  }
  if (raw.cloudApiConfig !== undefined) {
    const cloudRes = validateStrictCloudApiConfigWrite(raw.cloudApiConfig, base.cloudApiConfig || DEFAULT_CLOUD_API_CONFIG);
    if (!cloudRes.ok) return { ok: false, reason: cloudRes.reason, data: null };
    out.cloudApiConfig = cloudRes.value;
  }
  if (raw.customProviders !== undefined) {
    const cpRes = validateStrictCustomProvidersWrite(raw.customProviders);
    if (!cpRes.ok) return { ok: false, reason: cpRes.reason, data: null };
    out.customProviders = cpRes.value;
  }
  return { ok: true, reason: null, data: out };
}

const ALLOWED_TOP_LEVEL_SETTINGS_KEYS = new Set([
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
  if (typeof data.provider === 'string' && data.provider !== data.provider.trim().toLowerCase()) {
    return false;
  }
  return true;
}

function validateStrictHostSettingsSnapshot(rawSnap, { allowInvalidProviderPassThrough = false } = {}) {
  if (!rawSnap || typeof rawSnap !== 'object' || rawSnap.status !== 'ok') {
    return rawSnap;
  }
  const rev = typeof rawSnap.revision === 'number' ? rawSnap.revision : 0;
  if (!rawSnap.data || typeof rawSnap.data !== 'object' || Array.isArray(rawSnap.data)) {
    return Object.freeze({
      status: 'error',
      revision: rev,
      data: null,
      reason: 'SETTINGS_FILE_CORRUPTED: ERR_SETTINGS_MUST_BE_OBJECT',
    });
  }
  let prepared = prepareStrictV3SettingsWrite(rawSnap.data, buildDefaultSettings(), { mergeWithBase: false });
  if (
    !prepared.ok &&
    allowInvalidProviderPassThrough &&
    typeof prepared.reason === 'string' &&
    prepared.reason.startsWith('INVALID_PROVIDER_ID:')
  ) {
    const withoutProvider = { ...rawSnap.data };
    delete withoutProvider.provider;
    const restCheck = prepareStrictV3SettingsWrite(withoutProvider, buildDefaultSettings(), { mergeWithBase: false });
    if (restCheck.ok) {
      return rawSnap;
    }
    prepared = restCheck;
  }
  if (!prepared.ok || !prepared.data) {
    return Object.freeze({
      status: 'error',
      revision: rev,
      data: null,
      reason: `SETTINGS_FILE_CORRUPTED: ${prepared.reason || 'ERR_SETTINGS_INVALID_JSON'}`,
    });
  }
  if (isTrivialCleanTopLevelSnapshot(rawSnap.data)) {
    return rawSnap;
  }
  return Object.freeze({
    ...rawSnap,
    status: 'ok',
    revision: rev,
    data: Object.freeze(prepared.data),
    reason: null,
  });
}
function sanitizeStoredSettings(raw, fallback = buildDefaultSettings()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = sanitizeDeepPlain(raw);
  if (!clean || typeof clean !== 'object') return null;

  const baseLlm = fallback.llmConfig || DEFAULT_LLM_CONFIG;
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
    let allowRemoteHttps =
      srcLlm.allowRemoteHttps !== undefined ? srcLlm.allowRemoteHttps === true : next.llmConfig.allowRemoteHttps === true;
    const candidateBaseUrl = srcLlm.baseUrl !== undefined ? srcLlm.baseUrl : next.llmConfig.baseUrl;
    let baseUrl = DEFAULT_LLM_CONFIG.baseUrl;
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
    const candidateApiFormat = srcLlm.apiFormat !== undefined ? srcLlm.apiFormat : next.llmConfig.apiFormat;
    const apiFormat =
      candidateApiFormat === 'openai' || candidateApiFormat === 'openai-compat' ? 'openai' : 'ollama';
    const rawTimeout = Number(srcLlm.timeoutMs !== undefined ? srcLlm.timeoutMs : next.llmConfig.timeoutMs);
    const timeoutMs =
      Number.isFinite(rawTimeout) && rawTimeout >= 1000 && rawTimeout <= 120000
        ? Math.floor(rawTimeout)
        : DEFAULT_LLM_CONFIG.timeoutMs;
    const candidateModel = srcLlm.model !== undefined ? srcLlm.model : next.llmConfig.model;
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
    const strippedCloud = {};
    for (const k of Object.keys(clean.cloudApiConfig)) {
      if (FORBIDDEN_SECRET_KEY_SET.has(String(k).toLowerCase())) continue;
      strippedCloud[k] = clean.cloudApiConfig[k];
    }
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
    } catch (_err) {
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
    } catch (_err) {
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

function isAllowedLoopbackPortUrl(parsed) {
  if (!parsed || parsed.protocol !== 'http:') return false;
  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') return false;
  const port = parsed.port ? Number(parsed.port) : 80;
  return ALLOWED_NET_LOOPBACK_PORTS.has(port);
}

function snapshotSecretHeaders(rawSecretHeaders) {
  if (rawSecretHeaders === undefined || rawSecretHeaders === null) {
    return { requested: false, valid: true, snapshot: null };
  }
  if (typeof rawSecretHeaders !== 'object' || Array.isArray(rawSecretHeaders)) {
    return { requested: true, valid: false, snapshot: null };
  }
  const keys = Object.keys(rawSecretHeaders);
  if (keys.length === 0) {
    return { requested: false, valid: true, snapshot: null };
  }
  const snapshot = {};
  for (const headerName of keys) {
    if (!HEADER_NAME_RE.test(headerName) || FORBIDDEN_KEYS.has(headerName.toLowerCase())) {
      return { requested: true, valid: false, snapshot: null };
    }
    const desc = rawSecretHeaders[headerName];
    if (!desc || typeof desc !== 'object' || Array.isArray(desc)) {
      return { requested: true, valid: false, snapshot: null };
    }
    const rawSecretKey = desc.secretKey;
    if (typeof rawSecretKey !== 'string' || !KNOWN_CLOUD_SECRET_KEYS.has(rawSecretKey)) {
      return { requested: true, valid: false, snapshot: null };
    }
    const rawPrefix = desc.prefix;
    if (rawPrefix !== undefined && (typeof rawPrefix !== 'string' || /[\r\n\0]/.test(rawPrefix))) {
      return { requested: true, valid: false, snapshot: null };
    }
    Object.defineProperty(snapshot, headerName, {
      value: Object.freeze(
        rawPrefix === undefined ? { secretKey: rawSecretKey } : { secretKey: rawSecretKey, prefix: rawPrefix }
      ),
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
  return { requested: true, valid: true, snapshot: Object.freeze(snapshot) };
}

function areSecretHeadersAllowedForUrl(parsed, rawUrl, secretState) {
  if (!parsed || parsed.protocol !== 'https:') return false;
  if (!isHttpsNonLoopbackEndpoint(rawUrl)) return false;
  if (!secretState || !secretState.requested || !secretState.valid || !secretState.snapshot) return false;
  const host = parsed.hostname.toLowerCase();
  for (const desc of Object.values(secretState.snapshot)) {
    const allowedHosts = getAllowedHostsForCloudSecretKey(desc.secretKey);
    if (allowedHosts && !allowedHosts.includes(host)) {
      return false;
    }
  }
  return true;
}

function shouldUseV3NetFetch(rawUrl, v3Ctx, init = null, preSnapshotted = null) {
  if (!v3Ctx || !v3Ctx.net || typeof v3Ctx.net.fetch !== 'function') return false;
  const caps = (v3Ctx.env && v3Ctx.env.capabilities) || {};
  const parsed = safeParseUrl(String(rawUrl || ''));
  if (!parsed) {
    return false;
  }
  const secretState =
    preSnapshotted || snapshotSecretHeaders(init && typeof init === 'object' ? init.secretHeaders : undefined);
  if (secretState.requested) {
    if (!areSecretHeadersAllowedForUrl(parsed, rawUrl, secretState)) {
      return false;
    }
    if (typeof v3Ctx.net.canFetch === 'function') {
      try {
        const check = v3Ctx.net.canFetch(String(rawUrl || ''));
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
      const check = v3Ctx.net.canFetch(String(rawUrl || ''));
      if (parsed.protocol === 'https:') {
        return Boolean(check && check.allowed && caps.hasNetHttps);
      }
      if (parsed.protocol === 'http:') {
        return Boolean(check && check.allowed && caps.hasLocalLoopback && isAllowedLoopbackPortUrl(parsed));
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
    return isAllowedLoopbackPortUrl(parsed);
  }
  return false;
}

function resolveHostManagedFetchRoute(targetUrl, v3Ctx, secretState) {
  const parsedTarget = safeParseUrl(targetUrl);
  if (!parsedTarget) {
    throw new Error(secretState.requested ? 'ERR_SECRET_HOST_MISMATCH' : 'ERR_NET_HOST_NOT_ALLOWED');
  }
  if (secretState.requested) {
    if (!areSecretHeadersAllowedForUrl(parsedTarget, targetUrl, secretState)) {
      throw new Error('ERR_SECRET_HOST_MISMATCH');
    }
    if (!shouldUseV3NetFetch(targetUrl, v3Ctx, null, secretState)) {
      throw new Error('ERR_SECRETS_NET_BRIDGE_REQUIRED');
    }
    return 'v3';
  }
  if (shouldUseV3NetFetch(targetUrl, v3Ctx, null, secretState)) {
    return 'v3';
  }
  const env = v3Ctx && v3Ctx.env && typeof v3Ctx.env === 'object' ? v3Ctx.env : {};
  const caps = env.capabilities && typeof env.capabilities === 'object' ? env.capabilities : {};
  if (env.surface === 'remote-web' && !caps.hasLocalLoopback && isAllowedLoopbackPortUrl(parsedTarget)) {
    return 'fallback-loopback';
  }
  throw new Error(parsedTarget.protocol === 'http:' ? 'ERR_NET_LOOPBACK_NOT_ALLOWED' : 'ERR_NET_HOST_NOT_ALLOWED');
}

function sanitizeRequestHeaders(rawHeaders) {
  if (rawHeaders === undefined || rawHeaders === null) return null;
  if (typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
    throw new Error('ERR_INVALID_NET_HEADER');
  }
  const cleanHeaders = {};
  for (const k of Object.keys(rawHeaders)) {
    if (FORBIDDEN_KEYS.has(k.toLowerCase())) continue;
    if (!HEADER_NAME_RE.test(k)) {
      throw new Error('ERR_INVALID_NET_HEADER');
    }
    const rawVal = rawHeaders[k];
    const strVal = rawVal === undefined || rawVal === null ? '' : String(rawVal);
    if (/[\r\n\0]/.test(strVal)) {
      throw new Error('ERR_INVALID_NET_HEADER');
    }
    Object.defineProperty(cleanHeaders, k, {
      value: strVal,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return cleanHeaders;
}

function buildV3NetInit(opts, secretState) {
  const rawMethod = opts.method;
  const netInit = {
    method: typeof rawMethod === 'string' && rawMethod.trim() ? rawMethod.trim().toUpperCase() : 'GET',
  };
  const cleanHeaders = sanitizeRequestHeaders(opts.headers);
  if (cleanHeaders) {
    netInit.headers = cleanHeaders;
  }
  if (secretState.requested && secretState.snapshot) {
    netInit.secretHeaders = secretState.snapshot;
  }
  const rawBody = opts.body;
  if (rawBody !== undefined && rawBody !== null) {
    netInit.body = String(rawBody);
  }
  const rawTimeout = Number(opts.timeoutMs);
  if (Number.isFinite(rawTimeout) && rawTimeout > 0) {
    netInit.timeoutMs = Math.floor(rawTimeout);
  }
  if (opts.signal && typeof opts.signal === 'object') {
    netInit.signal = opts.signal;
  }
  return netInit;
}

function buildFallbackLoopbackInit(opts) {
  const rawMethod = opts.method;
  const out = {
    method: typeof rawMethod === 'string' && rawMethod.trim() ? rawMethod.trim().toUpperCase() : 'GET',
  };
  const cleanHeaders = sanitizeRequestHeaders(opts.headers);
  if (cleanHeaders) {
    out.headers = cleanHeaders;
  }
  if (opts.body !== undefined && opts.body !== null) {
    out.body = String(opts.body);
  }
  if (opts.signal && typeof opts.signal === 'object') {
    out.signal = opts.signal;
  }
  if (typeof opts.credentials === 'string') {
    out.credentials = opts.credentials;
  }
  if (typeof opts.redirect === 'string') {
    out.redirect = opts.redirect;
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
function createHostAwareFetch({ hostCapability = null, fallbackFetch = null } = {}) {
  const v3Ctx = extractV3Context(hostCapability);

  return async function hostAwareFetch(url, init = {}) {
    const opts = init && typeof init === 'object' ? init : {};
    const targetUrl = typeof url === 'string' ? url : String(url || '');
    const secretState = snapshotSecretHeaders(opts.secretHeaders);
    if (!v3Ctx || !v3Ctx.net || typeof v3Ctx.net.fetch !== 'function') {
      if (secretState.requested) {
        throw new Error('ERR_SECRETS_NET_BRIDGE_REQUIRED');
      }
      if (typeof fallbackFetch === 'function') {
        return fallbackFetch(targetUrl, init);
      }
      throw new Error('ERR_NET_FETCH_FALLBACK_UNAVAILABLE');
    }

    const route = resolveHostManagedFetchRoute(targetUrl, v3Ctx, secretState);
    if (route === 'fallback-loopback') {
      if (typeof fallbackFetch === 'function') {
        return fallbackFetch(targetUrl, buildFallbackLoopbackInit(opts));
      }
      throw new Error('ERR_NET_LOOPBACK_NOT_ALLOWED');
    }

    const signal = opts.signal || null;
    if (signal && signal.aborted) {
      throw makeAbortError();
    }

    const netInit = buildV3NetInit(opts, secretState);

    let aborted = false;
    let onAbort = null;
    const hasAbortSignal = Boolean(signal && typeof signal.addEventListener === 'function');
    const abortPromise = hasAbortSignal
      ? new Promise((_resolve, reject) => {
          onAbort = () => {
            aborted = true;
            reject(makeAbortError());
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
        if (res && res.diagnostic && typeof res.diagnostic === 'object') {
          netErr.diagnostic = res.diagnostic;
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
      if (signal && onAbort && typeof signal.removeEventListener === 'function') {
        try {
          signal.removeEventListener('abort', onAbort);
        } catch (_err) {}
      }
    }
  };
}

function createV3StorageSettingsBridge(v3Ctx) {
  const listeners = new Set();
  let revision = 1;
  let saveSeq = 0;
  let lastStoredValue = undefined;
  let currentData = buildDefaultSettings();
  let currentSnap = Object.freeze({
    status: 'ok',
    revision,
    data: Object.freeze({ ...currentData, llmConfig: Object.freeze({ ...currentData.llmConfig }) }),
    reason: null,
  });

  function makeFrozenSnap(data, rev) {
    return Object.freeze({
      status: 'ok',
      revision: rev,
      data: Object.freeze({
        ...data,
        llmConfig: Object.freeze({ ...(data.llmConfig || DEFAULT_LLM_CONFIG) }),
        cloudApiConfig: Object.freeze({ ...(data.cloudApiConfig || DEFAULT_CLOUD_API_CONFIG) }),
        customProviders: Object.freeze(Array.isArray(data.customProviders) ? data.customProviders.slice() : []),
      }),
      reason: null,
    });
  }

  function emitSnapshot(snap) {
    currentSnap = snap;
    for (const cb of Array.from(listeners)) {
      try {
        cb(snap);
      } catch (_err) {}
    }
  }

  const storage = v3Ctx && v3Ctx.storage && typeof v3Ctx.storage.get === 'function' ? v3Ctx.storage : null;
  let storageUnsub = null;
  if (storage) {
    const seqAtStart = saveSeq;
    Promise.resolve(storage.get(V3_SETTINGS_STORAGE_KEY))
      .then((stored) => {
        if (saveSeq !== seqAtStart) return;
        lastStoredValue = stored;
        if (!stored) return;
        const sanitized = sanitizeStoredSettings(stored, currentData);
        if (!sanitized) return;
        currentData = sanitized;
        revision += 1;
        emitSnapshot(makeFrozenSnap(currentData, revision));
      })
      .catch(() => {});

    if (typeof storage.onDidChange === 'function') {
      try {
        storageUnsub = storage.onDidChange((ev) => {
          if (!ev || ev.key !== V3_SETTINGS_STORAGE_KEY) return;
          lastStoredValue = ev.newValue;
          if (!ev.newValue) return;
          const sanitized = sanitizeStoredSettings(ev.newValue, currentData);
          if (!sanitized) return;
          currentData = sanitized;
          revision += 1;
          emitSnapshot(makeFrozenSnap(currentData, revision));
        });
      } catch (_err) {}
    }
  }

  async function persistMergedSettings(initialMerged, nextData) {
    if (!storage) return initialMerged;
    if (typeof storage.compareAndSet === 'function') {
      try {
        await storage.compareAndSet(V3_SETTINGS_STORAGE_KEY, lastStoredValue, initialMerged);
        lastStoredValue = initialMerged;
        return initialMerged;
      } catch (err) {
        if (!err || err.message !== 'ERR_STORAGE_CONFLICT') {
          throw err;
        }
        const latestRaw = await storage.get(V3_SETTINGS_STORAGE_KEY);
        const latestBase = (latestRaw && sanitizeStoredSettings(latestRaw, currentData)) || currentData;
        const retried = prepareStrictV3SettingsWrite(nextData, latestBase, { mergeWithBase: true });
        if (!retried.ok || !retried.data) {
          throw new Error(retried.reason || 'ERR_SETTINGS_INVALID_JSON');
        }
        await storage.compareAndSet(V3_SETTINGS_STORAGE_KEY, latestRaw, retried.data);
        lastStoredValue = retried.data;
        return retried.data;
      }
    }
    if (typeof storage.set === 'function') {
      await storage.set(V3_SETTINGS_STORAGE_KEY, initialMerged);
      lastStoredValue = initialMerged;
    }
    return initialMerged;
  }

  return {
    getSettings() {
      return currentSnap;
    },
    onSettingsChange(cb) {
      if (typeof cb !== 'function') return () => {};
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    async saveSettings(nextData) {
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
          reason: (err && err.message) || 'ERR_SETTINGS_WRITE_FAILED',
          snapshot: null,
        });
      }
      currentData = persisted;
      revision += 1;
      const snap = makeFrozenSnap(currentData, revision);
      emitSnapshot(snap);
      return Object.freeze({ ok: true, reason: null, snapshot: snap });
    },
    dispose() {
      listeners.clear();
      if (typeof storageUnsub === 'function') {
        try {
          storageUnsub();
        } catch (_err) {}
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
      getPersistenceMode: () => 'none',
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
        } catch (_err) {}
      }
      return (v3Ctx.env && v3Ctx.env.capabilities && v3Ctx.env.capabilities.secretsPersistence) || 'os-encrypted';
    },
    set: (key, value) => Promise.resolve(s.set(key, value)),
    has: (key) => Promise.resolve(s.has(key)),
    delete: (key) => Promise.resolve(s.delete(key)),
    keys: () => (typeof s.keys === 'function' ? Promise.resolve(s.keys()) : Promise.resolve([])),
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
      } catch (_err) {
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
      typeof lc.addManagedListener === 'function'
        ? (target, type, listener, opts) => lc.addManagedListener(target, type, listener, opts)
        : null,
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
        .catch(() => ({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_STATUS_FAILED' })),
    check: () =>
      typeof u.check === 'function'
        ? Promise.resolve()
            .then(() => u.check())
            .catch(() => ({ ok: false, supported: true, updateAvailable: false, reason: 'ERR_UPDATE_CHECK_FAILED' }))
        : Promise.resolve({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    requestUpdate: () =>
      typeof u.requestUpdate === 'function'
        ? Promise.resolve()
            .then(() => u.requestUpdate())
            .catch(() => ({ ok: false, supported: true, applied: false, reason: 'ERR_PLUGIN_UPDATE_FAILED' }))
        : Promise.resolve({ ok: false, supported: false, applied: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    onStatusChange: (cb) => {
      if (typeof u.onStatusChange !== 'function' || typeof cb !== 'function') {
        return () => {};
      }
      try {
        const unsub = u.onStatusChange(cb);
        return typeof unsub === 'function' ? unsub : () => {};
      } catch (_err) {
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
        .catch(() => ({ ok: false, target: cleanTarget, reason: 'ERR_PORT_RESOLVE_FAILED' }));
    },
    allocatePort: (target, options = {}) => {
      const cleanTarget = typeof target === 'string' ? target.trim() : '';
      if (typeof netApi.allocatePort !== 'function') {
        return Promise.resolve({ ok: false, target: cleanTarget, reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' });
      }
      const forceRotate = Boolean(options && typeof options === 'object' && options.forceRotate);
      return Promise.resolve()
        .then(() => netApi.allocatePort(cleanTarget, { forceRotate }))
        .catch(() => ({ ok: false, target: cleanTarget, reason: 'ERR_PORT_ALLOCATE_FAILED' }));
    },
    releasePort: (target) => {
      const cleanTarget = typeof target === 'string' ? target.trim() : '';
      if (typeof netApi.releasePort !== 'function') {
        return Promise.resolve({ ok: false, target: cleanTarget, released: false, reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' });
      }
      return Promise.resolve()
        .then(() => netApi.releasePort(cleanTarget))
        .catch(() => ({ ok: false, target: cleanTarget, released: false, reason: 'ERR_PORT_RELEASE_FAILED' }));
    },
    listPorts: () => {
      if (typeof netApi.listPorts !== 'function') {
        return Promise.resolve({ ok: false, ports: Object.freeze([]), reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' });
      }
      return Promise.resolve()
        .then(() => netApi.listPorts())
        .catch(() => ({ ok: false, ports: Object.freeze([]), reason: 'ERR_PORT_LIST_FAILED' }));
    },
  });
}

function createThemeFacade(v3Ctx) {
  const t = v3Ctx && v3Ctx.theme && typeof v3Ctx.theme === 'object' ? v3Ctx.theme : null;
  if (!t || typeof t.getMode !== 'function') {
    return Object.freeze({
      available: false,
      getMode: () => 'dark',
      getTokens: () => Object.freeze({}),
      getTokenCss: () => '',
      onDidChange: () => () => {},
    });
  }
  return Object.freeze({
    available: true,
    getMode: () => {
      try {
        return t.getMode() === 'light' ? 'light' : 'dark';
      } catch (_err) {
        return 'dark';
      }
    },
    getTokens: () => {
      if (typeof t.getTokens !== 'function') return Object.freeze({});
      try {
        const raw = t.getTokens();
        return raw && typeof raw === 'object' ? Object.freeze({ ...raw }) : Object.freeze({});
      } catch (_err) {
        return Object.freeze({});
      }
    },
    getTokenCss: () => {
      if (typeof t.getTokenCss !== 'function') return '';
      try {
        const css = t.getTokenCss();
        return typeof css === 'string' ? css : '';
      } catch (_err) {
        return '';
      }
    },
    onDidChange: (cb) => {
      if (typeof t.onDidChange !== 'function' || typeof cb !== 'function') {
        return () => {};
      }
      try {
        const unsub = t.onDidChange((snap) => {
          const mode = snap && snap.mode === 'light' ? 'light' : 'dark';
          const tokens = snap && snap.tokens && typeof snap.tokens === 'object' ? Object.freeze({ ...snap.tokens }) : Object.freeze({});
          cb({ mode, tokens });
        });
        return typeof unsub === 'function' ? unsub : () => {};
      } catch (_err) {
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
        .catch(() => ({ ok: false, reason: 'ERR_FILE_EXPORT_FAILED' })),
    importText: (opts) =>
      Promise.resolve()
        .then(() => f.importText(opts))
        .then((res) => (res && typeof res === 'object' ? res : { ok: false, reason: 'ERR_FILE_IMPORT_FAILED' }))
        .catch(() => ({ ok: false, reason: 'ERR_FILE_IMPORT_FAILED' })),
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
      } catch (_err) {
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
  if (!res || typeof res !== 'object' || !isAllowedDiagnosticCode(res.code)) {
    return sanitizeErrorLocal(err, opts);
  }
  const code = res.code;
  return Object.freeze({
    code,
    reason: code,
    category: typeof res.category === 'string' && res.category ? res.category : 'internal',
    httpStatus: typeof res.httpStatus === 'number' ? res.httpStatus : null,
    retryable: Boolean(res.retryable),
    safeSummary: typeof res.safeSummary === 'string' ? res.safeSummary : '',
  });
}

function runHostRedactText(sec, hasRedactText, text) {
  const str = String(text == null ? '' : text);
  if (!str || !hasRedactText) return str;
  try {
    const redacted = sec.redactText(str);
    return typeof redacted === 'string' ? redacted : str;
  } catch (_err) {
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
    return !isFallbackDiagnosticCode(local.code, expectedFallback) ? local : normalized;
  } catch (_err) {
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
      } catch (_err) {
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
      } catch (_err) {
        return () => {};
      }
    },
    openDialog: () => {
      if (!canOpenDialog) return Object.freeze({ ok: false, reason: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE' });
      try {
        const res = ui.openHostBridgeDialog();
        return res && typeof res === 'object' ? res : Object.freeze({ ok: true, reason: null });
      } catch (_err) {
        return Object.freeze({ ok: false, reason: 'ERR_HOST_BRIDGE_DIALOG_FAILED' });
      }
    },
  });
}

const EXTERNAL_URL_CONTROL_RE = /[\u0000-\u001f\u007f]/;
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
  if (!cleanHost.includes('.') && !cleanHost.includes(':')) {
    return true;
  }
  return false;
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
        .catch(() => ({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' }));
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
        .catch(() => ({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' }));
    },
  });
}

function readHostLayoutMode(v3Ctx) {
  try {
    const mode = v3Ctx && v3Ctx.env && typeof v3Ctx.env.layoutMode === 'string' ? v3Ctx.env.layoutMode : 'desktop';
    return mode === 'mobile' || mode === 'compact' ? mode : 'desktop';
  } catch (_err) {
    return 'desktop';
  }
}

function createStyleElementSafeFromV3(v3Ctx, cssText) {
  const ui = v3Ctx && v3Ctx.ui && typeof v3Ctx.ui === 'object' ? v3Ctx.ui : null;
  if (!ui || typeof ui.createStyleElementSafe !== 'function') return null;
  try {
    const el = ui.createStyleElementSafe(String(cssText || ''));
    return el && typeof el === 'object' ? el : null;
  } catch (_err) {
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
        } catch (_err) {}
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
        } catch (_err) {}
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
 * Adapts a raw Extenra `AddonContextV3` or legacy capability handle into the plugin's normalized host capability facade.
 *
 * @param {Record<string, unknown> | null} rawHostCapability
 * @returns {Record<string, unknown> | null}
 */
function createHostCapabilityAdapter(rawHostCapability) {
  if (!rawHostCapability || typeof rawHostCapability !== 'object') {
    return null;
  }
  if (rawHostCapability.__isHostCapabilityAdapter === true) {
    return rawHostCapability;
  }

  const v3Ctx = extractV3Context(rawHostCapability);
  const pureV3 = isAddonContextV3(rawHostCapability);
  const secretsFacade = createSecretsFacade(v3Ctx);
  const lifecycleFacade = createLifecycleFacade(v3Ctx);
  const updatesFacade = createUpdatesFacade(v3Ctx);
  const portsFacade = createPortsFacade(v3Ctx);
  const themeFacade = createThemeFacade(v3Ctx);
  const filesFacade = createFilesFacade(v3Ctx);
  const uiFeedbackFacade = createUiFeedbackFacade(v3Ctx);
  const securityFacade = createSecurityFacade(v3Ctx);
  const remoteBridgeFacade = createRemoteBridgeFacade(v3Ctx);
  const externalNavFacade = createExternalNavFacade(v3Ctx);
  const clipboardFacade = createClipboardFacade(v3Ctx);
  const getLayoutMode = () => readHostLayoutMode(v3Ctx);
  const hasHostSafeStyle = Boolean(v3Ctx && v3Ctx.ui && typeof v3Ctx.ui.createStyleElementSafe === 'function');
  const createStyleElementSafe = (cssText) => createStyleElementSafeFromV3(v3Ctx, cssText);
  const domMethods = createDomCapabilityMethods(v3Ctx);
  const hasStructuredDiagnostics = Boolean(
    v3Ctx && v3Ctx.env && v3Ctx.env.capabilities && v3Ctx.env.capabilities.hasStructuredDiagnostics === true
  );
  const hostVersion =
    v3Ctx && v3Ctx.env && typeof v3Ctx.env.hostVersion === 'string'
      ? v3Ctx.env.hostVersion
      : typeof rawHostCapability.hostVersion === 'string'
        ? rawHostCapability.hostVersion
        : null;
  const hostStorage = v3Ctx && v3Ctx.storage && typeof v3Ctx.storage === 'object' ? v3Ctx.storage : null;
  const surface =
    v3Ctx && v3Ctx.env && typeof v3Ctx.env.surface === 'string'
      ? v3Ctx.env.surface
      : rawHostCapability.hostProfileId === 'antigravity-remote-web'
        ? 'remote-web'
        : 'desktop';

  function wrapStrictHostSave(getSettingsFn, saveFn) {
    return async function strictSaveSettings(nextData) {
      let currentBase = buildDefaultSettings();
      try {
        const currentSnap = typeof getSettingsFn === 'function' ? getSettingsFn() : null;
        if (currentSnap && currentSnap.data && typeof currentSnap.data === 'object') {
          currentBase = sanitizeStoredSettings(currentSnap.data, currentBase) || currentBase;
        }
      } catch (_err) {}
      const prepared = prepareStrictV3SettingsWrite(nextData, currentBase, { mergeWithBase: false });
      if (!prepared.ok) {
        return Object.freeze({ ok: false, reason: prepared.reason, snapshot: null });
      }
      return saveFn(prepared.data);
    };
  }

  if (!pureV3) {
    // V2 handle (or v2CompatAdapter with optional `.v3` bridge, or unit test mock)
    const wrappedV2GetSettings =
      typeof rawHostCapability.getSettings === 'function'
        ? () =>
            validateStrictHostSettingsSnapshot(rawHostCapability.getSettings(), {
              allowInvalidProviderPassThrough: true,
            })
        : rawHostCapability.getSettings;
    const wrappedV2OnSettingsChange =
      typeof rawHostCapability.onSettingsChange === 'function'
        ? (cb) => {
            if (typeof cb !== 'function') return () => {};
            return rawHostCapability.onSettingsChange((snap) => {
              cb(
                validateStrictHostSettingsSnapshot(snap, {
                  allowInvalidProviderPassThrough: true,
                })
              );
            });
          }
        : rawHostCapability.onSettingsChange;
    const wrappedV2SaveSettings =
      typeof rawHostCapability.saveSettings === 'function'
        ? wrapStrictHostSave(
            typeof rawHostCapability.getSettings === 'function' ? () => rawHostCapability.getSettings() : null,
            (payload) => rawHostCapability.saveSettings(payload)
          )
        : rawHostCapability.saveSettings;
    return Object.freeze({
      ...rawHostCapability,
      ...(typeof rawHostCapability.getSettings === 'function' ? { getSettings: wrappedV2GetSettings } : {}),
      ...(typeof rawHostCapability.onSettingsChange === 'function'
        ? { onSettingsChange: wrappedV2OnSettingsChange }
        : {}),
      ...(typeof rawHostCapability.saveSettings === 'function' ? { saveSettings: wrappedV2SaveSettings } : {}),
      __isHostCapabilityAdapter: true,
      v3: v3Ctx,
      surface,
      hostVersion,
      hasStructuredDiagnostics:
        typeof rawHostCapability.hasStructuredDiagnostics === 'boolean'
          ? rawHostCapability.hasStructuredDiagnostics
          : hasStructuredDiagnostics,
      isV3: Boolean(v3Ctx),
      isPureV3: false,
      secrets: rawHostCapability.secrets || secretsFacade,
      lifecycle: rawHostCapability.lifecycle || lifecycleFacade,
      updates: rawHostCapability.updates || updatesFacade,
      ports: rawHostCapability.ports || portsFacade,
      theme: rawHostCapability.theme || themeFacade,
      files: rawHostCapability.files || filesFacade,
      uiFeedback: rawHostCapability.uiFeedback || uiFeedbackFacade,
      security:
        rawHostCapability.security &&
        typeof rawHostCapability.security.available === 'boolean' &&
        typeof rawHostCapability.security.sanitizeError === 'function'
          ? rawHostCapability.security
          : securityFacade,
      remoteBridge: rawHostCapability.remoteBridge || remoteBridgeFacade,
      externalNav: rawHostCapability.externalNav || externalNavFacade,
      clipboard: rawHostCapability.clipboard || clipboardFacade,
      getLayoutMode:
        typeof rawHostCapability.getLayoutMode === 'function' ? rawHostCapability.getLayoutMode : getLayoutMode,
      hasHostSafeStyle:
        typeof rawHostCapability.hasHostSafeStyle === 'boolean'
          ? rawHostCapability.hasHostSafeStyle
          : Boolean(typeof rawHostCapability.createStyleElementSafe === 'function' || hasHostSafeStyle),
      createStyleElementSafe:
        typeof rawHostCapability.createStyleElementSafe === 'function'
          ? rawHostCapability.createStyleElementSafe
          : createStyleElementSafe,
      hostStorage: rawHostCapability.hostStorage || hostStorage,
      getNoTranslateSelector:
        typeof rawHostCapability.getNoTranslateSelector === 'function'
          ? rawHostCapability.getNoTranslateSelector
          : domMethods.getNoTranslateSelector,
      observeMutations:
        typeof rawHostCapability.observeMutations === 'function'
          ? rawHostCapability.observeMutations
          : domMethods.observeMutations,
      queryAnchor:
        typeof rawHostCapability.queryAnchor === 'function'
          ? rawHostCapability.queryAnchor
          : domMethods.queryAnchor,
      isElementInsideIgnored:
        typeof rawHostCapability.isElementInsideIgnored === 'function'
          ? rawHostCapability.isElementInsideIgnored
          : domMethods.isElementInsideIgnored,
    });
  }

  // Pure AddonContextV3 (`schemaVersion: 3`)
  const nativeSettingsBridge =
    rawHostCapability.settingsBridge &&
    typeof rawHostCapability.settingsBridge.get === 'function' &&
    typeof rawHostCapability.settingsBridge.save === 'function'
      ? rawHostCapability.settingsBridge
      : null;

  const fallbackStorageBridge = nativeSettingsBridge ? null : createV3StorageSettingsBridge(rawHostCapability);
  if (fallbackStorageBridge && typeof rawHostCapability.lifecycle.onDispose === 'function') {
    try {
      rawHostCapability.lifecycle.onDispose(() => fallbackStorageBridge.dispose());
    } catch (_err) {}
  }

  const adapted = {
    __isHostCapabilityAdapter: true,
    apiVersion: 3,
    isV3: true,
    isPureV3: true,
    v3: rawHostCapability,
    surface,
    hostVersion,
    hasStructuredDiagnostics,
    pluginId: (rawHostCapability.meta && rawHostCapability.meta.pluginId) || 'ko-thought-translator',
    displayName: (rawHostCapability.meta && rawHostCapability.meta.displayName) || 'ko-thought-translator',
    version: (rawHostCapability.meta && rawHostCapability.meta.version) || '4.1.0',
    trustLevel: (rawHostCapability.meta && rawHostCapability.meta.trustLevel) || 'trusted',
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
      return rawHostCapability.ui.injectStyle(styleId, cssText, opts);
    },
    removeStyle(styleId) {
      return rawHostCapability.ui.removeStyle(styleId);
    },
    getNoTranslateSelector: domMethods.getNoTranslateSelector,
    observeMutations: domMethods.observeMutations,
    queryAnchor: domMethods.queryAnchor,
    isElementInsideIgnored: domMethods.isElementInsideIgnored,
    onDispose(fn) {
      return rawHostCapability.lifecycle.onDispose(fn);
    },
  };

  return Object.freeze(adapted);
}

module.exports = {
  V3_SETTINGS_STORAGE_KEY,
  ALLOWED_NET_HTTPS_HOSTS,
  ALLOWED_NET_LOOPBACK_PORTS,
  isAddonContextV3,
  extractV3Context,
  shouldUseV3NetFetch,
  createHostAwareFetch,
  createThemeFacade,
  createFilesFacade,
  createUiFeedbackFacade,
  createSecurityFacade,
  createRemoteBridgeFacade,
  createExternalNavFacade,
  createClipboardFacade,
  readHostLayoutMode,
  createHostCapabilityAdapter,
};
