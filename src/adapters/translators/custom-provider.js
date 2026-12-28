'use strict';

const { DANGEROUS_PROTO_KEY, DANGEROUS_PROTO_KEYS, createFrozenMembershipSet, hasOwn } = require('../../core/enums');

const { normalizeProviderId } = require('../../core/provider-registry');
const { BUILTIN_PROVIDER_IDS, PROVIDER_ALIAS_MAP } = require('./provider-constants');
const {
  isCanonicalLoopbackHost,
  validateTranslationEndpointUrl,
} = require('./endpoint-validator');
const { createLinkedAbort } = require('./google-translate');
const {
  normalizeLlmTranslationInput,
  isValidLlmTranslationCandidate,
} = require('./llm-batch-protocol');
const {
  SECRET_HEADER_RE,
  isPlainRecordObject,
  isForbiddenSecretFieldName,
  isForbiddenSecretHeaderName,
  hasDangerousProtoKey,
  hasForbiddenSecretUrlParam,
} = require('../../core/secret-redactor');

const HEADER_NAME_REGEX = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const FORBIDDEN_HEADER_NAMES = createFrozenMembershipSet([
  DANGEROUS_PROTO_KEY.PROTO,
  DANGEROUS_PROTO_KEY.PROTOTYPE,
  DANGEROUS_PROTO_KEY.CONSTRUCTOR,
  'host',
  'cookie',
  'cookie2',
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'x-auth-token',
  'x-access-token',
  'x-secret',
  'content-type',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'origin',
  'referer',
]);
const FORBIDDEN_PATH_SEGMENTS = DANGEROUS_PROTO_KEYS;
const SINGLE_PASS_TEMPLATE_VAR_REGEX = /\{\{(text|sourceLang|targetLang)\}\}/g;


/**
 * Creates a declarative POST translation provider adapter from a validated `CustomProviderSpec`.
 *
 * @param {Record<string, unknown>} rawSpec
 * @param {{ fetchFn?: Function | null, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout, aliasMap?: Record<string, string>, reservedIds?: readonly string[] }} [options]
 * @returns {import('../../core/provider-registry').TranslationProvider}
 */
function createCustomProviderAdapter(rawSpec, {
  fetchFn = typeof fetch === 'function' ? (url, init) => fetch(url, init) : null,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  aliasMap = PROVIDER_ALIAS_MAP,
  reservedIds = BUILTIN_PROVIDER_IDS,
} = {}) {
  if (typeof fetchFn !== 'function') {
    throw new TypeError('fetchFn is required for CustomProviderAdapter');
  }
  const spec = validateCustomProviderSpec(rawSpec, { aliasMap, reservedIds });
  const parsedUrl = new URL(spec.endpointUrl);
  const supportsRemote = Boolean(
    spec.allowRemoteHttps &&
      parsedUrl.protocol === 'https:' &&
      !isCanonicalLoopbackHost(parsedUrl.hostname)
  );

  return {
    id: spec.id,
    label: spec.label,
    description: `사용자 정의 POST 번역 어댑터 (${parsedUrl.host})`,
    supportsRemote,
    maxConcurrency: spec.maxConcurrency,
    spec,
    async translate(text, ctx = {}) {
      const signal = ctx && ctx.signal ? ctx.signal : undefined;
      if (signal && signal.aborted) return '';

      const vars = {
        text: String(text || ''),
        sourceLang: (ctx && ctx.sourceLang) || 'en',
        targetLang: (ctx && ctx.targetLang) || 'ko',
      };
      const requestBody = interpolateTemplateNode(spec.bodyTemplate, vars);
      const headerEntries = [];
      if (spec.headers && typeof spec.headers === 'object') {
        for (const [k, v] of Object.entries(spec.headers)) {
          headerEntries.push([k, v]);
        }
      }
      headerEntries.push(['Content-Type', 'application/json']);
      const reqHeaders = { __proto__: null, ...Object.fromEntries(headerEntries) };

      const linked = createLinkedAbort(signal, spec.timeoutMs, setTimer, clearTimer);
      try {
        const res = await fetchFn(spec.endpointUrl, {
          method: 'POST',
          headers: reqHeaders,
          credentials: 'omit',
          redirect: 'error',
          userApprovedHttps: spec.allowRemoteHttps === true,
          body: JSON.stringify(requestBody),
          signal: linked.signal,
        });
        if (!res || !res.ok) {
          const httpErr = new Error(`HTTP ${res ? res.status : 'ERR'}`);
          if (res && Number.isInteger(Number(res.status))) {
            httpErr.httpStatus = Number(res.status);
          }
          throw httpErr;
        }
        const json = await res.json();
        const candidate = extractResponseValue(json, spec.responsePath);
        const { allPlaceholders } = normalizeLlmTranslationInput(text);
        const savedTokens = Array.isArray(ctx && ctx.savedTokens) ? ctx.savedTokens : [];
        const sourceCheckText =
          ctx && typeof ctx.cleanText === 'string' && ctx.cleanText ? ctx.cleanText : String(text || '');
        return isValidLlmTranslationCandidate(candidate, { allPlaceholders, savedTokens, sourceCheckText })
          ? candidate
          : '';
      } finally {
        linked.cleanup();
      }
    },
  };
}

/**
 * Validates and freezes a declarative custom HTTP translation provider specification.
 *
 * @param {Record<string, unknown>} rawSpec
 * @param {{ aliasMap?: Record<string, string>, reservedIds?: readonly string[] }} [options]
 * @returns {Readonly<Record<string, unknown>>}
 */
function validateCustomProviderSpec(
  rawSpec,
  { aliasMap = PROVIDER_ALIAS_MAP, reservedIds = BUILTIN_PROVIDER_IDS } = {}
) {
  const { id, label } = validateCustomProviderMeta(rawSpec, { aliasMap, reservedIds });
  if (rawSpec.allowRemoteHttps !== undefined && typeof rawSpec.allowRemoteHttps !== 'boolean') {
    throw new TypeError('allowRemoteHttps must be a boolean');
  }
  const allowRemoteHttps = rawSpec.allowRemoteHttps === true;
  if (hasForbiddenSecretUrlParam(String(rawSpec.endpointUrl || ''))) {
    throw new RangeError(
      'FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS: Forbidden secret query parameter in custom provider endpointUrl'
    );
  }
  const parsedUrl = validateTranslationEndpointUrl(rawSpec.endpointUrl, { allowRemoteHttps });
  if (rawSpec.method !== undefined && typeof rawSpec.method !== 'string') {
    throw new RangeError('Unsupported custom provider HTTP method (only POST is allowed)');
  }
  const method = rawSpec.method === undefined ? 'POST' : rawSpec.method.toUpperCase();
  if (method !== 'POST') {
    throw new RangeError(`Unsupported custom provider HTTP method "${method}" (only POST is allowed)`);
  }
  const headers = sanitizeHeaders(rawSpec.headers);
  if (rawSpec.bodyTemplate === null || rawSpec.bodyTemplate === undefined || typeof rawSpec.bodyTemplate !== 'object') {
    throw new TypeError('bodyTemplate must be a JSON object or array');
  }
  return Object.freeze({
    id,
    label,
    endpointUrl: parsedUrl.href,
    method: 'POST',
    headers,
    bodyTemplate: sanitizeBodyTemplate(rawSpec.bodyTemplate),
    responsePath: validateResponsePath(rawSpec.responsePath),
    allowRemoteHttps,
    maxConcurrency: clampBoundedInt(rawSpec.maxConcurrency, 1, 8, 2),
    timeoutMs: clampBoundedInt(rawSpec.timeoutMs, 1000, 120000, 15000),
  });
}

function validateCustomProviderMeta(rawSpec, { aliasMap, reservedIds }) {
  if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) {
    throw new TypeError('CustomProviderSpec must be an object');
  }
  if (hasDangerousProtoKey(rawSpec)) {
    throw new RangeError('ERR_UNSAFE_JSON_PROTO_KEY');
  }
  for (const k of Object.keys(rawSpec)) {
    if (isForbiddenSecretFieldName(k)) {
      throw new RangeError(`FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER:${k}`);
    }
  }
  const rawNormalizedId = normalizeProviderId(rawSpec.id);
  if (!rawNormalizedId) {
    throw new RangeError(`Invalid custom provider id: "${String(rawSpec.id)}"`);
  }
  const canonicalId = normalizeProviderId(rawSpec.id, aliasMap);
  if (!canonicalId || isReservedProviderId(rawNormalizedId, canonicalId, aliasMap, reservedIds)) {
    throw new RangeError(`Custom provider id "${rawNormalizedId}" conflicts with built-in provider`);
  }
  return { id: canonicalId, label: sanitizeLabel(rawSpec.label, canonicalId) };
}

function clampBoundedInt(rawVal, min, max, fallback) {
  const num = Number(rawVal);
  return Number.isFinite(num) ? Math.min(max, Math.max(min, Math.trunc(num))) : fallback;
}

function isReservedProviderId(rawNormalizedId, canonicalId, aliasMap, reservedIds) {
  const reservedSet = new Set(reservedIds);
  if (reservedSet.has(rawNormalizedId) || reservedSet.has(canonicalId)) {
    return true;
  }
  return Boolean(aliasMap && hasOwn(aliasMap, rawNormalizedId));
}

function extractResponseValue(rootObj, responsePath) {
  const segments = ('' + responsePath).split('.');
  let cur = rootObj;
  for (const seg of segments) {
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      return '';
    }
    if (FORBIDDEN_PATH_SEGMENTS.has(seg) || !hasOwn(cur, seg)) {
      return '';
    }
    const found = Object.entries(cur).find(([k]) => k === seg);
    if (!found) return '';
    cur = found[1];
  }
  return typeof cur === 'string' ? cur.trim() : '';
}

function interpolateTemplateNode(rootNode, vars) {
  const textVal = String(vars && vars.text !== undefined && vars.text !== null ? vars.text : '');
  const sourceLangVal = String(vars && vars.sourceLang !== undefined && vars.sourceLang !== null ? vars.sourceLang : '');
  const targetLangVal = String(vars && vars.targetLang !== undefined && vars.targetLang !== null ? vars.targetLang : '');
  function resolveTemplateVar(_full, key) {
    switch (key) {
      case 'text':
        return textVal;
      case 'sourceLang':
        return sourceLangVal;
      case 'targetLang':
        return targetLangVal;
      default:
        return '';
    }
  }
  function walk(node) {
    if (typeof node === 'string') {
      const safeStr = '' + node;
      return '' + safeStr.replace(SINGLE_PASS_TEMPLATE_VAR_REGEX, resolveTemplateVar);
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }
    if (node && typeof node === 'object') {
      const entries = [];
      for (const [k, v] of Object.entries(node)) {
        if (FORBIDDEN_PATH_SEGMENTS.has(k)) continue;
        entries.push([k, walk(v)]);
      }
      return Object.fromEntries(entries);
    }
    return node;
  }
  return walk(rootNode);
}

function validateResponsePath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new TypeError('responsePath must be a non-empty dot-separated path');
  }
  const segments = rawPath
    .trim()
    .split('.')
    .map((s) => s.trim());
  if (segments.length === 0 || segments.some((s) => !s || FORBIDDEN_PATH_SEGMENTS.has(s))) {
    throw new RangeError(`Invalid or forbidden segment in responsePath: "${rawPath}"`);
  }
  return segments.join('.');
}

function sanitizeBodyTemplate(rootVal) {
  let depth = 0;
  function walk(val) {
    if (depth > 16) {
      throw new RangeError('bodyTemplate exceeds maximum nesting depth (16)');
    }
    if (val === null || typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      return val;
    }
    depth += 1;
    try {
      if (Array.isArray(val)) {
        return Object.freeze(val.map((item) => walk(item)));
      }
      if (typeof val === 'object') {
        if (!isPlainRecordObject(val)) {
          throw new TypeError('Unsupported non-plain object in bodyTemplate');
        }
        for (const k of Object.getOwnPropertyNames(val)) {
          if (FORBIDDEN_PATH_SEGMENTS.has(k)) {
            throw new RangeError(`ERR_UNSAFE_JSON_PROTO_KEY:${k}`);
          }
        }
        const entries = [];
        for (const [k, child] of Object.entries(val)) {
          if (isForbiddenSecretFieldName(k)) {
            throw new RangeError(`FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY:${k}`);
          }
          entries.push([k, walk(child)]);
        }
        return Object.freeze({ __proto__: null, ...Object.fromEntries(entries) });
      }
      throw new TypeError(`Unsupported value type in bodyTemplate: ${typeof val}`);
    } finally {
      depth -= 1;
    }
  }
  return walk(rootVal);
}

function sanitizeHeaders(rawHeaders) {
  if (rawHeaders === undefined) {
    return Object.freeze(Object.create(null));
  }
  if (!isPlainRecordObject(rawHeaders)) {
    throw new TypeError('INVALID_CUSTOM_PROVIDER_SPEC: headers must be a plain object');
  }
  if (hasDangerousProtoKey(rawHeaders)) {
    throw new RangeError('ERR_UNSAFE_JSON_PROTO_KEY');
  }
  const entries = [];
  for (const [rawName, rawVal] of Object.entries(rawHeaders)) {
    const [name, val] = validateSingleCustomHeaderEntry(rawName, rawVal);
    entries.push([name, val]);
  }
  return Object.freeze({ __proto__: null, ...Object.fromEntries(entries) });
}

function validateSingleCustomHeaderEntry(rawName, rawVal) {
  const name = String(rawName || '').trim();
  if (!name || !HEADER_NAME_REGEX.test(name)) {
    throw new RangeError(`Invalid HTTP header name: "${rawName}"`);
  }
  const lower = name.toLowerCase();
  if (isForbiddenSecretHeaderName(lower) || SECRET_HEADER_RE.test(lower)) {
    throw new RangeError(`Forbidden HTTP header name (FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS): "${name}"`);
  }
  if (FORBIDDEN_HEADER_NAMES.has(lower) || lower.startsWith('sec-') || lower.startsWith('proxy-')) {
    throw new RangeError(`Forbidden HTTP header name: "${name}"`);
  }
  const val = String(rawVal ?? '');
  if (/[\u0000-\u001f\u007f]/.test(val)) {
    throw new RangeError(`Header "${name}" contains forbidden CR/LF/NUL control characters`);
  }
  return [name, val];
}

function sanitizeLabel(rawLabel, fallbackId) {
  const cleaned = String(rawLabel || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
  if (!cleaned) return fallbackId;
  return cleaned.slice(0, 80);
}

module.exports = {
  FORBIDDEN_HEADER_NAMES,
  sanitizeHeaders,
  sanitizeBodyTemplate,
  validateResponsePath,
  interpolateTemplateNode,
  extractResponseValue,
  validateCustomProviderSpec,
  createCustomProviderAdapter,
};
