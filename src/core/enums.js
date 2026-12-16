'use strict';

/**
 * Shared frozen null-prototype enumerations and ES2020/prototype-safe object primitives
 * (Core Layer — zero DOM dependencies).
 */

/**
 * Recursively freezes an object/array graph in place (cycle-safe) so nested lookup tables
 * and rule arrays cannot be mutated in a shared renderer Isolated World.
 *
 * @template T
 * @param {T} value
 * @param {WeakSet<object>} [seen]
 * @returns {T}
 */
function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
    return value;
  }
  if (seen.has(value)) return value;
  seen.add(value);
  const children = Array.isArray(value) ? value : Object.values(value);
  for (const child of children) {
    deepFreeze(child, seen);
  }
  return Object.freeze(value);
}

const BUILTIN_PROVIDER_ID = Object.freeze({
  __proto__: null,
  GOOGLE_TRANSLATE: 'google-translate',
  LOCAL_LLM: 'local-llm',
  CLOUD_API: 'cloud-api',
});

const DEFAULT_PROVIDER_ID = BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE;

const BUILTIN_PROVIDER_IDS = Object.freeze(Object.values(BUILTIN_PROVIDER_ID));

const PROVIDER_ALIAS_MAP = Object.freeze({
  __proto__: null,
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
  __proto__: null,
  OLLAMA: 'ollama',
  OPENAI: 'openai',
});

const LOCAL_LLM_FORMAT_ALIAS = Object.freeze({
  __proto__: null,
  OPENAI_COMPAT: 'openai-compat',
});

const CLOUD_API_PROTOCOL = Object.freeze({
  __proto__: null,
  OPENAI: 'openai',
  ANTHROPIC: 'anthropic',
  GEMINI: 'gemini',
});

const CLOUD_API_PRESET = Object.freeze({
  __proto__: null,
  OPENAI: 'openai',
  ANTHROPIC: 'anthropic',
  GEMINI: 'gemini',
  OPENAI_COMPAT: 'openai-compat',
});

const LLM_MESSAGE_ROLE = Object.freeze({
  __proto__: null,
  SYSTEM: 'system',
  USER: 'user',
});

const HOST_SURFACE = Object.freeze({
  __proto__: null,
  DESKTOP: 'desktop',
  REMOTE_WEB: 'remote-web',
  USERSCRIPT: 'userscript',
  UNKNOWN: 'unknown',
});

const UI_THEME = Object.freeze({
  __proto__: null,
  DARK: 'dark',
  LIGHT: 'light',
});

const UI_LAYOUT = Object.freeze({
  __proto__: null,
  DESKTOP: 'desktop',
  MOBILE: 'mobile',
  COMPACT: 'compact',
});

const SNAPSHOT_STATUS = Object.freeze({
  __proto__: null,
  OK: 'ok',
  ERROR: 'error',
  MISSING: 'missing',
});

const SECRETS_PERSISTENCE_MODE = Object.freeze({
  __proto__: null,
  OS_ENCRYPTED: 'os-encrypted',
  REMOTE_BRIDGE: 'remote-bridge',
  MEMORY: 'memory',
  SESSION_MEMORY: 'session-memory',
  NONE: 'none',
  UNAVAILABLE: 'unavailable',
});

const UI_DATA_STATE = Object.freeze({
  __proto__: null,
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

const UI_TOAST_VARIANT = Object.freeze({
  __proto__: null,
  INFO: 'info',
  SUCCESS: 'success',
  WARNING: 'warning',
  ERROR: 'error',
});

const UI_FEEDBACK_KIND = Object.freeze({
  __proto__: null,
  OK: 'ok',
  ERR: 'err',
  WARN: 'warn',
  INFO: 'info',
});

const CSS_DISPLAY = Object.freeze({
  __proto__: null,
  NONE: 'none',
});

const TRUST_LEVEL = Object.freeze({
  __proto__: null,
  TRUSTED: 'trusted',
  RESTRICTED: 'restricted',
});

const AUTHORITY_STOP_KIND = Object.freeze({
  __proto__: null,
  PATH: 'path',
  OTHER: 'other',
});

const AUTHORITY_DECODE_KIND = Object.freeze({
  __proto__: null,
  OPAQUE: 'opaque',
  TOKEN: 'token',
  STOP: 'stop',
});

const DANGEROUS_PROTO_KEY = Object.freeze({
  __proto__: null,
  PROTO: '__proto__',
  CONSTRUCTOR: 'constructor',
  PROTOTYPE: 'prototype',
});

const DANGEROUS_PROTO_KEYS = Object.freeze(new Set(Object.values(DANGEROUS_PROTO_KEY)));

const DIAGNOSTIC_CATEGORY = Object.freeze({
  __proto__: null,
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

module.exports = {
  deepFreeze,
  BUILTIN_PROVIDER_ID,
  DEFAULT_PROVIDER_ID,
  BUILTIN_PROVIDER_IDS,
  PROVIDER_ALIAS_MAP,
  LOCAL_LLM_FORMAT,
  LOCAL_LLM_FORMAT_ALIAS,
  CLOUD_API_PROTOCOL,
  CLOUD_API_PRESET,
  LLM_MESSAGE_ROLE,
  HOST_SURFACE,
  UI_THEME,
  UI_LAYOUT,
  SNAPSHOT_STATUS,
  SECRETS_PERSISTENCE_MODE,
  UI_DATA_STATE,
  UI_TOAST_VARIANT,
  UI_FEEDBACK_KIND,
  CSS_DISPLAY,
  TRUST_LEVEL,
  AUTHORITY_STOP_KIND,
  AUTHORITY_DECODE_KIND,
  DANGEROUS_PROTO_KEY,
  DANGEROUS_PROTO_KEYS,
  DIAGNOSTIC_CATEGORY,
  ALLOWED_DIAGNOSTIC_CATEGORY_SET,
  hasOwn,
};
