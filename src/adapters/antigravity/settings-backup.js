'use strict';

/**
 * Settings Backup Export / Import Validator for Extenra `ctx.files` (`exportText` / `importText`).
 *
 * Security Invariants:
 * - Exported backups NEVER contain plaintext API keys, host secrets, or runtime-only metadata.
 * - Imported JSON is strictly fail-closed: rejects oversized payloads (> 65536 bytes),
 *   prototype-pollution keys (`__proto__`, `constructor`, `prototype`), invalid schemaVersion,
 *   non-boolean toggles, plaintext secret fields/headers/queries, invalid endpoints,
 *   reserved built-in provider aliases, duplicate custom provider IDs, and > 16 custom providers.
 */

const { DANGEROUS_PROTO_KEYS, LOCAL_LLM_FORMAT, LOCAL_LLM_FORMAT_ALIAS, createFrozenMembershipSet } = require('../../core/enums');
const { DEFAULT_PROVIDER_ID, BUILTIN_PROVIDER_IDS, PROVIDER_ALIAS_MAP } = require('../translators/provider-constants');
const { DEFAULT_LLM_CONFIG, DEFAULT_CLOUD_API_CONFIG } = require('../translators/default-providers');
const { resolveKnownCloudPresetId, validateCloudApiConfig } = require('../translators/cloud-api');
const { stripTrailingSlashes, validateTranslationEndpointUrl } = require('../translators/endpoint-validator');
const { validateCustomProviderSpec } = require('../translators/custom-provider');
const { normalizeProviderId } = require('../../core/provider-registry');
const {
  isPlainRecordObject,
  hasForbiddenSecretUrlParam,
  hasDangerousProtoKey,
  findForbiddenSecretHeaderKey,
  findForbiddenSecretKey,
  findForbiddenSecretKeyDeep,
} = require('../../core/secret-redactor');

const SETTINGS_BACKUP_MAX_BYTES = 65536;
const SETTINGS_BACKUP_FILENAME = 'ko-translator-settings-backup.json';
const DANGEROUS_JSON_KEYS = DANGEROUS_PROTO_KEYS;
const BUILTIN_PROVIDER_SET = createFrozenMembershipSet(BUILTIN_PROVIDER_IDS);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const BOOLEAN_SETTING_KEYS = Object.freeze([
  'enabled',
  'translateThinking',
  'showThinking',
  'translateStaticUi',
]);

let sharedTextEncoder = null;

function measureUtf8Bytes(str) {
  const s = String(str || '');
  if (!sharedTextEncoder && typeof TextEncoder === 'function') {
    sharedTextEncoder = new TextEncoder();
  }
  if (sharedTextEncoder) {
    return sharedTextEncoder.encode(s).length;
  }
  return typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function' ? Buffer.byteLength(s, 'utf8') : s.length * 3;
}

function hasDangerousJsonKey(value) {
  return hasDangerousProtoKey(value);
}

function parseSafeJsonStrict(rawText) {
  let dangerous = false;
  let parsed;
  try {
    parsed = JSON.parse(rawText, (key, value) => {
      if (DANGEROUS_JSON_KEYS.has(key)) {
        dangerous = true;
      }
      return value;
    });
  } catch (_err) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_JSON');
  }
  if (dangerous || hasDangerousJsonKey(parsed)) {
    throw new Error('ERR_UNSAFE_JSON_PROTO_KEY');
  }
  return parsed;
}

function assertNoForbiddenSecretKeys(obj, errorCode) {
  if (findForbiddenSecretKey(obj)) {
    throw new Error(errorCode);
  }
}

function assertNoForbiddenSecretKeysDeep(value, errorCode) {
  if (findForbiddenSecretKeyDeep(value)) {
    throw new Error(errorCode);
  }
}

function validateImportedLlmConfig(rawLlm) {
  const src = rawLlm === undefined ? DEFAULT_LLM_CONFIG : rawLlm;
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  assertNoForbiddenSecretKeysDeep(src, 'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG');
  const allowRemoteHttps = src.allowRemoteHttps === true;
  if (src.allowRemoteHttps !== undefined && typeof src.allowRemoteHttps !== 'boolean') {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  if (src.baseUrl !== undefined && (typeof src.baseUrl !== 'string' || !src.baseUrl.trim() || CONTROL_CHAR_RE.test(src.baseUrl))) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  const rawUrl = src.baseUrl === undefined ? DEFAULT_LLM_CONFIG.baseUrl : src.baseUrl.trim();
  if (hasForbiddenSecretUrlParam(rawUrl)) {
    throw new Error('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
  }
  const parsedUrl = validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps });
  if (src.apiFormat !== undefined && typeof src.apiFormat !== 'string') {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  const rawFormat = src.apiFormat === undefined ? LOCAL_LLM_FORMAT.OLLAMA : src.apiFormat.trim().toLowerCase();
  let apiFormat = LOCAL_LLM_FORMAT.OLLAMA;
  if (rawFormat === LOCAL_LLM_FORMAT.OPENAI || rawFormat === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT) {
    apiFormat = LOCAL_LLM_FORMAT.OPENAI;
  } else if (rawFormat !== LOCAL_LLM_FORMAT.OLLAMA) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  if (src.timeoutMs !== undefined && typeof src.timeoutMs !== 'number') {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  const rawTimeout = src.timeoutMs === undefined ? DEFAULT_LLM_CONFIG.timeoutMs : src.timeoutMs;
  if (!Number.isFinite(rawTimeout) || rawTimeout < 1000 || rawTimeout > 120000) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  if (src.model !== undefined && (typeof src.model !== 'string' || CONTROL_CHAR_RE.test(src.model))) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  const rawModel = src.model === undefined ? DEFAULT_LLM_CONFIG.model : src.model.trim();
  if (!rawModel || rawModel.length > 128) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  return {
    baseUrl: stripTrailingSlashes(parsedUrl.href),
    model: rawModel,
    apiFormat,
    allowRemoteHttps,
    timeoutMs: Math.floor(rawTimeout),
  };
}

function validateImportedCloudApiConfig(rawCloud) {
  const src = rawCloud === undefined ? DEFAULT_CLOUD_API_CONFIG : rawCloud;
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_CLOUD_CONFIG');
  }
  assertNoForbiddenSecretKeysDeep(src, 'FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG');
  if (src.preset !== undefined) {
    if (typeof src.preset !== 'string' || !resolveKnownCloudPresetId(src.preset)) {
      throw new Error('ERR_SETTINGS_IMPORT_INVALID_CLOUD_CONFIG');
    }
  }
  if (src.baseUrl !== undefined && (typeof src.baseUrl !== 'string' || !src.baseUrl.trim() || CONTROL_CHAR_RE.test(src.baseUrl))) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_CLOUD_CONFIG');
  }
  if (src.model !== undefined && (typeof src.model !== 'string' || CONTROL_CHAR_RE.test(src.model))) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_CLOUD_CONFIG');
  }
  if (
    src.timeoutMs !== undefined &&
    (typeof src.timeoutMs !== 'number' || !Number.isFinite(src.timeoutMs) || src.timeoutMs < 1000 || src.timeoutMs > 120000)
  ) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_CLOUD_CONFIG');
  }
  const validated = validateCloudApiConfig(src, { requireModel: false });
  return {
    preset: validated.preset,
    baseUrl: validated.baseUrl,
    model: validated.model,
    timeoutMs: validated.timeoutMs,
  };
}

function validateSingleImportedCustomProvider(item, seenIds) {
  if (isPlainRecordObject(item)) {
    assertNoForbiddenSecretKeys(item, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER');
    assertNoForbiddenSecretKeysDeep(item.bodyTemplate, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY');
    if (item.headers !== undefined && !isPlainRecordObject(item.headers)) {
      throw new Error('INVALID_CUSTOM_PROVIDER_SPEC');
    }
    if (findForbiddenSecretHeaderKey(item.headers)) {
      throw new Error('FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS');
    }
    assertNoForbiddenSecretKeysDeep(item, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER');
    const rawEp = item.endpointUrl !== undefined ? item.endpointUrl : item.url;
    if (hasForbiddenSecretUrlParam(String(rawEp || ''))) {
      throw new Error('FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS');
    }
  }
  const spec = validateCustomProviderSpec(item);
  if (seenIds.has(spec.id)) {
    throw new Error('DUPLICATE_CUSTOM_PROVIDER_ID');
  }
  seenIds.add(spec.id);
  return spec;
}

function validateImportedCustomProviders(rawList) {
  const list = rawList === undefined ? [] : rawList;
  if (!Array.isArray(list)) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_CUSTOM_PROVIDERS');
  }
  if (list.length > 16) {
    throw new Error('TOO_MANY_CUSTOM_PROVIDERS');
  }
  const seenIds = new Set();
  return list.map((item) => validateSingleImportedCustomProvider(item, seenIds));
}

function sanitizeExportableLlmConfig(rawLlm) {
  const llm = rawLlm && typeof rawLlm === 'object' && !Array.isArray(rawLlm) ? rawLlm : DEFAULT_LLM_CONFIG;
  let allowRemoteHttps = llm.allowRemoteHttps === true;
  let baseUrl = DEFAULT_LLM_CONFIG.baseUrl;
  if (
    typeof llm.baseUrl === 'string' &&
    llm.baseUrl.trim() &&
    !CONTROL_CHAR_RE.test(llm.baseUrl) &&
    !hasForbiddenSecretUrlParam(llm.baseUrl)
  ) {
    try {
      const parsed = validateTranslationEndpointUrl(llm.baseUrl.trim(), { allowRemoteHttps });
      baseUrl = stripTrailingSlashes(parsed.href);
    } catch (_err) {
      baseUrl = DEFAULT_LLM_CONFIG.baseUrl;
      allowRemoteHttps = false;
    }
  } else {
    allowRemoteHttps = false;
  }
  const model =
    typeof llm.model === 'string' &&
    llm.model.trim() &&
    !CONTROL_CHAR_RE.test(llm.model) &&
    llm.model.trim().length <= 128
      ? llm.model.trim()
      : DEFAULT_LLM_CONFIG.model;
  const apiFormat = llm.apiFormat === LOCAL_LLM_FORMAT.OPENAI || llm.apiFormat === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT ? LOCAL_LLM_FORMAT.OPENAI : LOCAL_LLM_FORMAT.OLLAMA;
  const rawTimeout = Number(llm.timeoutMs);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 1000 && rawTimeout <= 120000
      ? Math.floor(rawTimeout)
      : DEFAULT_LLM_CONFIG.timeoutMs;
  return { baseUrl, model, apiFormat, allowRemoteHttps, timeoutMs };
}

function sanitizeExportableCloudApiConfig(rawCloud) {
  const cloud = rawCloud && typeof rawCloud === 'object' && !Array.isArray(rawCloud) ? rawCloud : DEFAULT_CLOUD_API_CONFIG;
  if (
    (cloud.baseUrl !== undefined &&
      (typeof cloud.baseUrl !== 'string' ||
        CONTROL_CHAR_RE.test(cloud.baseUrl) ||
        hasForbiddenSecretUrlParam(cloud.baseUrl))) ||
    (cloud.model !== undefined && (typeof cloud.model !== 'string' || CONTROL_CHAR_RE.test(cloud.model)))
  ) {
    return { ...DEFAULT_CLOUD_API_CONFIG };
  }
  try {
    const v = validateCloudApiConfig(
      {
        preset: cloud.preset,
        baseUrl: cloud.baseUrl,
        model: cloud.model,
        timeoutMs: cloud.timeoutMs,
      },
      { requireModel: false }
    );
    return { preset: v.preset, baseUrl: v.baseUrl, model: v.model, timeoutMs: v.timeoutMs };
  } catch (_err) {
    return { ...DEFAULT_CLOUD_API_CONFIG };
  }
}

function isExportableCustomProviderSafe(item) {
  if (!isPlainRecordObject(item)) return false;
  if (item.headers !== undefined && !isPlainRecordObject(item.headers)) return false;
  return !(
    hasDangerousJsonKey(item) ||
    findForbiddenSecretKey(item) ||
    findForbiddenSecretKeyDeep(item.bodyTemplate) ||
    findForbiddenSecretHeaderKey(item.headers)
  );
}

function sanitizeSingleExportableCustomProvider(item, seen) {
  if (!isExportableCustomProviderSafe(item)) return null;
  const rawEp = item.endpointUrl !== undefined ? item.endpointUrl : item.url;
  if (typeof rawEp !== 'string' || CONTROL_CHAR_RE.test(rawEp) || hasForbiddenSecretUrlParam(rawEp)) {
    return null;
  }
  try {
    const spec = validateCustomProviderSpec({
      ...item,
      endpointUrl: rawEp,
      allowRemoteHttps: item.allowRemoteHttps === true,
    });
    if (seen.has(spec.id)) return null;
    seen.add(spec.id);
    return {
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
    };
  } catch (_err) {
    return null;
  }
}

function sanitizeExportableCustomProviders(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList.slice(0, 16)) {
    const safe = sanitizeSingleExportableCustomProvider(item, seen);
    if (safe) out.push(safe);
  }
  return out;
}

/**
 * Builds a sanitized, secret-free JSON backup payload suitable for export via Extenra `ctx.files.exportText`.
 *
 * @param {Record<string, unknown>} configSnapshot
 * @returns {Record<string, unknown>}
 */
function buildExportableSettingsPayload(configSnapshot) {
  const snap = configSnapshot && typeof configSnapshot === 'object' ? configSnapshot : {};
  const customProviders = sanitizeExportableCustomProviders(snap.customProviders);
  const customIdSet = new Set(customProviders.map((cp) => cp.id));
  const rawProv = typeof snap.provider === 'string' && !CONTROL_CHAR_RE.test(snap.provider) ? snap.provider.trim() : '';
  const normProv = normalizeProviderId(rawProv, PROVIDER_ALIAS_MAP);
  const provider =
    normProv && !DANGEROUS_JSON_KEYS.has(normProv) && (BUILTIN_PROVIDER_SET.has(normProv) || customIdSet.has(normProv))
      ? normProv
      : DEFAULT_PROVIDER_ID;

  return {
    schemaVersion: 1,
    enabled: snap.enabled !== false,
    translateThinking: snap.translateThinking !== false,
    showThinking: snap.showThinking !== false,
    translateStaticUi: snap.translateStaticUi !== false,
    provider,
    llmConfig: sanitizeExportableLlmConfig(snap.llmConfig),
    cloudApiConfig: sanitizeExportableCloudApiConfig(snap.cloudApiConfig),
    customProviders,
  };
}

/**
 * Strictly parses and validates an imported settings backup JSON string, throwing on secrets or schema violations
 * and returning the normalized flat settings object when valid.
 *
 * @param {string} rawText
 * @returns {{ schemaVersion: 1, enabled: boolean, translateThinking: boolean, showThinking: boolean, translateStaticUi: boolean, provider: string, llmConfig: Record<string, unknown>, cloudApiConfig: Record<string, unknown>, customProviders: Record<string, unknown>[] }}
 */
function parseAndValidateImportedSettingsJson(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new Error('ERR_SETTINGS_IMPORT_EMPTY');
  }
  if (measureUtf8Bytes(rawText) > SETTINGS_BACKUP_MAX_BYTES) {
    throw new Error('ERR_SETTINGS_IMPORT_TOO_LARGE');
  }
  const parsed = parseSafeJsonStrict(rawText);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_JSON');
  }
  assertNoForbiddenSecretKeys(parsed, 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS');
  if (parsed.schemaVersion !== 1) {
    throw new Error('UNSUPPORTED_SETTINGS_SCHEMA_VERSION');
  }
  for (const key of BOOLEAN_SETTING_KEYS) {
    if (typeof parsed[key] !== 'boolean') {
      throw new Error(`INVALID_BOOLEAN_SETTING:${key}`);
    }
  }
  const llmConfig = validateImportedLlmConfig(parsed.llmConfig);
  const cloudApiConfig = validateImportedCloudApiConfig(parsed.cloudApiConfig);
  const customProviders = validateImportedCustomProviders(parsed.customProviders);
  assertNoForbiddenSecretKeysDeep(parsed, 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS');

  const rawProvider = typeof parsed.provider === 'string' ? parsed.provider.trim() : '';
  const canonicalProvider = normalizeProviderId(rawProvider, PROVIDER_ALIAS_MAP);
  const customIdSet = new Set(customProviders.map((cp) => cp.id));
  if (!canonicalProvider || (!BUILTIN_PROVIDER_SET.has(canonicalProvider) && !customIdSet.has(canonicalProvider))) {
    throw new Error('INVALID_PROVIDER_ID');
  }

  return {
    schemaVersion: 1,
    enabled: parsed.enabled,
    translateThinking: parsed.translateThinking,
    showThinking: parsed.showThinking,
    translateStaticUi: parsed.translateStaticUi,
    provider: canonicalProvider,
    llmConfig,
    cloudApiConfig,
    customProviders,
  };
}

module.exports = {
  SETTINGS_BACKUP_MAX_BYTES,
  SETTINGS_BACKUP_FILENAME,
  buildExportableSettingsPayload,
  parseAndValidateImportedSettingsJson,
};
