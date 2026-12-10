'use strict';

/**
 * Shared frozen enumerations and ES2020/prototype-safe object primitives (Core Layer — zero DOM dependencies).
 */

const BUILTIN_PROVIDER_ID = Object.freeze({
  GOOGLE_TRANSLATE: 'google-translate',
  LOCAL_LLM: 'local-llm',
  CLOUD_API: 'cloud-api',
});

const DEFAULT_PROVIDER_ID = BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE;

const BUILTIN_PROVIDER_IDS = Object.freeze(Object.values(BUILTIN_PROVIDER_ID));

const PROVIDER_ALIAS_MAP = Object.freeze({
  google: BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE,
  gtx: BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE,
  local: BUILTIN_PROVIDER_ID.LOCAL_LLM,
  llm: BUILTIN_PROVIDER_ID.LOCAL_LLM,
  ollama: BUILTIN_PROVIDER_ID.LOCAL_LLM,
  cloud: BUILTIN_PROVIDER_ID.CLOUD_API,
  api: BUILTIN_PROVIDER_ID.CLOUD_API,
  openai: BUILTIN_PROVIDER_ID.CLOUD_API,
  claude: BUILTIN_PROVIDER_ID.CLOUD_API,
  anthropic: BUILTIN_PROVIDER_ID.CLOUD_API,
  gemini: BUILTIN_PROVIDER_ID.CLOUD_API,
});

const LOCAL_LLM_FORMAT = Object.freeze({
  OLLAMA: 'ollama',
  OPENAI: 'openai',
});

const LOCAL_LLM_FORMAT_ALIAS = Object.freeze({
  OPENAI_COMPAT: 'openai-compat',
});

const CLOUD_API_PROTOCOL = Object.freeze({
  OPENAI: 'openai',
  ANTHROPIC: 'anthropic',
  GEMINI: 'gemini',
});

const CLOUD_API_PRESET = Object.freeze({
  OPENAI: 'openai',
  ANTHROPIC: 'anthropic',
  GEMINI: 'gemini',
  OPENAI_COMPAT: 'openai-compat',
});

const HOST_SURFACE = Object.freeze({
  DESKTOP: 'desktop',
  REMOTE_WEB: 'remote-web',
  USERSCRIPT: 'userscript',
  UNKNOWN: 'unknown',
});

const UI_THEME = Object.freeze({
  DARK: 'dark',
  LIGHT: 'light',
});

const UI_LAYOUT = Object.freeze({
  DESKTOP: 'desktop',
  MOBILE: 'mobile',
  COMPACT: 'compact',
});

const SNAPSHOT_STATUS = Object.freeze({
  OK: 'ok',
  ERROR: 'error',
  MISSING: 'missing',
});

const SECRETS_PERSISTENCE_MODE = Object.freeze({
  OS_ENCRYPTED: 'os-encrypted',
  REMOTE_BRIDGE: 'remote-bridge',
  MEMORY: 'memory',
  SESSION_MEMORY: 'session-memory',
  NONE: 'none',
});

const UI_DATA_STATE = Object.freeze({
  ON: 'on',
  OFF: 'off',
  OK: 'ok',
  SAVED: 'saved',
  WARN: 'warn',
  ERROR: 'error',
  NONE: 'none',
  CONNECTED: 'connected',
  DISCONNECTED: 'disconnected',
});

const DANGEROUS_PROTO_KEY = Object.freeze({
  PROTO: '__proto__',
  CONSTRUCTOR: 'constructor',
  PROTOTYPE: 'prototype',
});

const DANGEROUS_PROTO_KEYS = Object.freeze(new Set(Object.values(DANGEROUS_PROTO_KEY)));

const DIAGNOSTIC_CATEGORY = Object.freeze({
  AUTH: 'auth',
  NETWORK: 'network',
  TIMEOUT: 'timeout',
  VALIDATION: 'validation',
  PERMISSION: 'permission',
  CONFLICT: 'conflict',
  FILESYSTEM: 'filesystem',
  UNAVAILABLE: 'unavailable',
  RATE_LIMIT: 'rate_limit',
  INTERNAL: 'internal',
});

const ALLOWED_DIAGNOSTIC_CATEGORY_SET = Object.freeze(new Set(Object.values(DIAGNOSTIC_CATEGORY)));

/**
 * ES2020-compatible own-property check (does not require ES2022 `Object.hasOwn`).
 *
 * @param {unknown} obj
 * @param {PropertyKey} key
 * @returns {boolean}
 */
function hasOwn(obj, key) {
  return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Defines a data property on `target` using a null-prototype descriptor so `Object.prototype.get/set`
 * pollution in an Isolated World cannot trigger descriptor validation `TypeError`s or setter hijacks.
 *
 * @param {object} target
 * @param {PropertyKey} key
 * @param {unknown} value
 * @param {{ enumerable?: boolean, writable?: boolean, configurable?: boolean }} [flags]
 * @returns {object}
 */
function defineNullDataProperty(target, key, value, { enumerable = true, writable = true, configurable = true } = {}) {
  const desc = Object.create(null);
  desc.value = value;
  desc.enumerable = enumerable;
  desc.writable = writable;
  desc.configurable = configurable;
  Object.defineProperty(target, key, desc);
  return target;
}

module.exports = {
  BUILTIN_PROVIDER_ID,
  DEFAULT_PROVIDER_ID,
  BUILTIN_PROVIDER_IDS,
  PROVIDER_ALIAS_MAP,
  LOCAL_LLM_FORMAT,
  LOCAL_LLM_FORMAT_ALIAS,
  CLOUD_API_PROTOCOL,
  CLOUD_API_PRESET,
  HOST_SURFACE,
  UI_THEME,
  UI_LAYOUT,
  SNAPSHOT_STATUS,
  SECRETS_PERSISTENCE_MODE,
  UI_DATA_STATE,
  DANGEROUS_PROTO_KEY,
  DANGEROUS_PROTO_KEYS,
  DIAGNOSTIC_CATEGORY,
  ALLOWED_DIAGNOSTIC_CATEGORY_SET,
  hasOwn,
  defineNullDataProperty,
};
