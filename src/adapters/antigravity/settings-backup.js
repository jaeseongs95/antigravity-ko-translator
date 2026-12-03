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

const { DEFAULT_PROVIDER_ID, BUILTIN_PROVIDER_IDS, PROVIDER_ALIAS_MAP } = require('../translators/provider-constants');
const { DEFAULT_LLM_CONFIG, DEFAULT_CLOUD_API_CONFIG } = require('../translators/default-providers');
const { resolveKnownCloudPresetId, validateCloudApiConfig } = require('../translators/cloud-api');
const { stripTrailingSlashes, validateTranslationEndpointUrl } = require('../translators/endpoint-validator');
const { validateCustomProviderSpec } = require('../translators/custom-provider');
const { normalizeProviderId } = require('../../core/provider-registry');

const SETTINGS_BACKUP_MAX_BYTES = 65536;
const SETTINGS_BACKUP_FILENAME = 'ko-translator-settings-backup.json';
const DANGEROUS_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BUILTIN_PROVIDER_SET = new Set(BUILTIN_PROVIDER_IDS);
const SECRET_QUERY_RE = /[?&](?:key|api_key|apikey|token|access_token|secret|auth)=/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_CLOUD_SECRET_KEYS = new Set([
  'apikey',
  'api_key',
  'key',
  'secret',
  'token',
  'accesstoken',
  'access_token',
  'authorization',
  'password',
]);
const BOOLEAN_SETTING_KEYS = Object.freeze([
  'enabled',
  'translateThinking',
  'showThinking',
  'translateStaticUi',
]);

function measureUtf8Bytes(str) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(str).length;
  }
  return str.length * 3;
}

function hasDangerousJsonKey(value) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => hasDangerousJsonKey(item));
  for (const key of Object.keys(value)) {
    if (DANGEROUS_JSON_KEYS.has(key)) return true;
    if (hasDangerousJsonKey(value[key])) return true;
  }
  return false;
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
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_CLOUD_SECRET_KEYS.has(String(key).toLowerCase())) {
      throw new Error(errorCode);
    }
  }
}

function assertNoForbiddenSecretKeysDeep(value, errorCode, depth = 0) {
  if (depth > 16 || !value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenSecretKeysDeep(value[i], errorCode, depth + 1);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_CLOUD_SECRET_KEYS.has(String(key).toLowerCase())) {
      throw new Error(errorCode);
    }
    assertNoForbiddenSecretKeysDeep(value[key], errorCode, depth + 1);
  }
}

function validateImportedLlmConfig(rawLlm) {
  const src = rawLlm === undefined ? DEFAULT_LLM_CONFIG : rawLlm;
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  assertNoForbiddenSecretKeys(src, 'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG');
  const allowRemoteHttps = src.allowRemoteHttps === true;
  if (src.allowRemoteHttps !== undefined && typeof src.allowRemoteHttps !== 'boolean') {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  if (src.baseUrl !== undefined && (typeof src.baseUrl !== 'string' || !src.baseUrl.trim() || CONTROL_CHAR_RE.test(src.baseUrl))) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  const rawUrl = src.baseUrl === undefined ? DEFAULT_LLM_CONFIG.baseUrl : src.baseUrl.trim();
  if (SECRET_QUERY_RE.test(rawUrl)) {
    throw new Error('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
  }
  const parsedUrl = validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps });
  if (src.apiFormat !== undefined && typeof src.apiFormat !== 'string') {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG');
  }
  const rawFormat = src.apiFormat === undefined ? 'ollama' : src.apiFormat.trim().toLowerCase();
  let apiFormat = 'ollama';
  if (rawFormat === 'openai' || rawFormat === 'openai-compat') {
    apiFormat = 'openai';
  } else if (rawFormat !== 'ollama') {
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
  assertNoForbiddenSecretKeys(src, 'FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG');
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

function validateImportedCustomProviders(rawList) {
  const list = rawList === undefined ? [] : rawList;
  if (!Array.isArray(list)) {
    throw new Error('ERR_SETTINGS_IMPORT_INVALID_CUSTOM_PROVIDERS');
  }
  if (list.length > 16) {
    throw new Error('TOO_MANY_CUSTOM_PROVIDERS');
  }
  const seenIds = new Set();
  const validated = [];
  for (const item of list) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      assertNoForbiddenSecretKeys(item, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER');
      assertNoForbiddenSecretKeysDeep(item.bodyTemplate, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY');
    }
    const spec = validateCustomProviderSpec(item);
    if (seenIds.has(spec.id)) {
      throw new Error(`DUPLICATE_CUSTOM_PROVIDER_ID:${spec.id}`);
    }
    seenIds.add(spec.id);
    validated.push(spec);
  }
  return validated;
}

function buildExportableSettingsPayload(configSnapshot) {
  const snap = configSnapshot && typeof configSnapshot === 'object' ? configSnapshot : {};
  const llm = snap.llmConfig && typeof snap.llmConfig === 'object' ? snap.llmConfig : DEFAULT_LLM_CONFIG;
  const cloud = snap.cloudApiConfig && typeof snap.cloudApiConfig === 'object' ? snap.cloudApiConfig : DEFAULT_CLOUD_API_CONFIG;
  const customProviders = Array.isArray(snap.customProviders)
    ? snap.customProviders.filter((cp) => cp && typeof cp === 'object').map((cp) => ({ ...cp }))
    : [];

  return {
    schemaVersion: 1,
    enabled: snap.enabled !== false,
    translateThinking: snap.translateThinking !== false,
    showThinking: snap.showThinking !== false,
    translateStaticUi: snap.translateStaticUi !== false,
    provider: typeof snap.provider === 'string' && snap.provider.trim() ? snap.provider.trim() : DEFAULT_PROVIDER_ID,
    llmConfig: {
      baseUrl: typeof llm.baseUrl === 'string' ? llm.baseUrl : DEFAULT_LLM_CONFIG.baseUrl,
      model: typeof llm.model === 'string' ? llm.model : DEFAULT_LLM_CONFIG.model,
      apiFormat: llm.apiFormat === 'openai' ? 'openai' : 'ollama',
      allowRemoteHttps: Boolean(llm.allowRemoteHttps),
      timeoutMs: Number.isFinite(Number(llm.timeoutMs)) ? Math.floor(Number(llm.timeoutMs)) : DEFAULT_LLM_CONFIG.timeoutMs,
    },
    cloudApiConfig: {
      preset: typeof cloud.preset === 'string' ? cloud.preset : DEFAULT_CLOUD_API_CONFIG.preset,
      baseUrl: typeof cloud.baseUrl === 'string' ? cloud.baseUrl : DEFAULT_CLOUD_API_CONFIG.baseUrl,
      model: typeof cloud.model === 'string' ? cloud.model : '',
      timeoutMs: Number.isFinite(Number(cloud.timeoutMs)) ? Math.floor(Number(cloud.timeoutMs)) : DEFAULT_CLOUD_API_CONFIG.timeoutMs,
    },
    customProviders,
  };
}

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

  const rawProvider = typeof parsed.provider === 'string' ? parsed.provider.trim() : '';
  const canonicalProvider = normalizeProviderId(rawProvider, PROVIDER_ALIAS_MAP);
  const customIdSet = new Set(customProviders.map((cp) => cp.id));
  if (!canonicalProvider || (!BUILTIN_PROVIDER_SET.has(canonicalProvider) && !customIdSet.has(canonicalProvider))) {
    throw new Error(`INVALID_PROVIDER_ID:${rawProvider || 'empty'}`);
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
