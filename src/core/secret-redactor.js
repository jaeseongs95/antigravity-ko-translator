'use strict';

const {
  DANGEROUS_PROTO_KEYS,
  DIAGNOSTIC_CATEGORY,
  ALLOWED_DIAGNOSTIC_CATEGORY_SET,
  AUTHORITY_STOP_KIND,
  AUTHORITY_DECODE_KIND,
  createFrozenMembershipSet,
  hasOwn,
} = require('./enums');

const _reflectApply = Reflect.apply;
const _regexpTest = RegExp.prototype.test;
const _regexpExec = RegExp.prototype.exec;
const _objFreeze = Object.freeze;
const _objGetOwnPropertyNames = Object.getOwnPropertyNames;
const _objGetPrototypeOf = Object.getPrototypeOf;
const _objToString = Object.prototype.toString;
const _arrayIsArray = Array.isArray;
const _weakMapGet = WeakMap.prototype.get;
const _weakMapSet = WeakMap.prototype.set;
const _mapGet = Map.prototype.get;
const _mapSet = Map.prototype.set;

function createPrimordialLookupMap(entries) {
  const map = new Map();
  for (const [k, v] of entries) {
    _reflectApply(_mapSet, map, [k, v]);
  }
  return map;
}

function getLookupMapValue(map, key) {
  return _reflectApply(_mapGet, map, [key]);
}

function testRegexSafe(re, str) {
  return _reflectApply(_regexpTest, re, [str]);
}

function execRegexSafe(re, str) {
  return _reflectApply(_regexpExec, re, [str]);
}

function readSafeOwnProp(obj, prop) {
  if (!obj || typeof obj !== 'object' || !hasOwn(obj, prop)) return undefined;
  try {
    switch (prop) {
      case 'diagnostic':
        return obj.diagnostic;
      case 'category':
        return obj.category;
      case 'retryable':
        return obj.retryable;
      case 'fallbackCode':
        return obj.fallbackCode;
      case 'maxSummaryLength':
        return obj.maxSummaryLength;
      case 'code':
        return obj.code;
      case 'reason':
        return obj.reason;
      case 'httpStatus':
        return obj.httpStatus;
      case 'status':
        return obj.status;
      case 'statusCode':
        return obj.statusCode;
      default:
        return undefined;
    }
  } catch (_err) {
    // Hostile/throwing property getter ignored fail-safe during diagnostic inspection.
    return undefined;
  }
}

/**
 * Shared canonical secret policy & linear-time secret redaction helpers
 * (Core Layer — zero DOM or vendor dependencies).
 *
 * Single source of truth for:
 * - The 9 canonical plaintext secret field names (+ hyphen/underscore variants) forbidden in persisted settings
 * - Forbidden secret HTTP header names (canonical + x-prefixed + cookie variants)
 * - Cycle/DAG-safe prototype-pollution key detection (`WeakMap` min-depth + `Object.getOwnPropertyNames`)
 * - Linear-time RFC 3986 URL userinfo credential redaction (`scheme://userinfo@authority`, multi-level percent-encoded
 *   URLs, RFC 3986 `sub-delims`, and long compound schemes with zero email false positives)
 * - Linear-time URL query/fragment/matrix/form secret parameter detection & redaction
 *   (?, &, #, ;, multi-level percent-encoded delimiters/keys, quoted bracket/array/dot keys, and quoted values)
 * - Linear-time redaction across multi-field JSON (single/double/mixed/escaped quotes with O(N) nested same-quote
 *   phase synchronization), JSON/hex-escaped whitespace (\n/\r/\t/\x0a/\u000a), CLI flags (--password=/-u/--user),
 *   RFC 9110 Authorization/Proxy-Authorization schemes (standard + multi-token/multi-quoted/param-list custom schemes),
 *   multi-cookie headers, early-delimiter API key prefixes, and unquoted secret headers.
 */

const TABLES = require('./secret-redactor-tables.json');

const CANONICAL_SECRET_KEY_NAMES = Object.freeze([...TABLES.canonicalSecretKeyNames]);

const FORBIDDEN_SECRET_KEY_SET = createFrozenMembershipSet(CANONICAL_SECRET_KEY_NAMES);

const SECRET_QUERY_PARAM_NAMES = Object.freeze([...CANONICAL_SECRET_KEY_NAMES, 'auth']);

const SECRET_HEADER_NAMES = Object.freeze([...TABLES.secretHeaderNames]);

const NORMALIZED_SECRET_FIELD_SET = createFrozenMembershipSet([
  ...CANONICAL_SECRET_KEY_NAMES,
  ...TABLES.extraNormalizedSecretFields,
]);

const NORMALIZED_SECRET_PARAM_SET = createFrozenMembershipSet([...NORMALIZED_SECRET_FIELD_SET, 'auth']);

const NORMALIZED_SECRET_HEADER_SET = createFrozenMembershipSet([
  ...NORMALIZED_SECRET_PARAM_SET,
  'cookie',
  'cookie2',
  'set_cookie',
]);

const COOKIE_HEADER_SET = createFrozenMembershipSet(['cookie', 'cookie2', 'set_cookie']);
const AUTH_HEADER_SET = createFrozenMembershipSet(['authorization', 'proxy_authorization', 'x_authorization']);
const SINGLE_DASH_CLI_SECRET_FLAGS = createFrozenMembershipSet([...TABLES.singleDashCliSecretFlags]);

const CLI_ONLY_SECRET_FLAGS = createFrozenMembershipSet([...TABLES.cliOnlySecretFlags]);

const SINGLE_TOKEN_AUTH_SCHEMES = createFrozenMembershipSet([...TABLES.singleTokenAuthSchemes]);

const PARAM_LIST_AUTH_SCHEMES = createFrozenMembershipSet([...TABLES.paramListAuthSchemes]);

const JSON_LITERAL_KEYWORDS = createFrozenMembershipSet(['null', 'true', 'false']);
const JSON_ESCAPE_WHITESPACE_CODES = createFrozenMembershipSet([110, 114, 116, 102, 98, 118]); // n, r, t, f, b, v

/**
 * Returns `true` when a value is a non-null, non-array plain record object (including `Object.create(null)`).
 *
 * @param {unknown} value
 * @returns {boolean}
 */

const REDACTED_MARKER = '[REDACTED]';
const PEM_BEGIN_MARKER = '-----BEGIN ';
const PEM_KEY_MARKER = 'PRIVATE KEY-----';
const PGP_KEY_MARKER = 'PRIVATE KEY BLOCK-----';
const PEM_END_MARKER = '-----END ';
const JWT_LINEAR_RE =
  /(^|[^A-Za-z0-9_-]|\\[nrt])(eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,})(?=$|[^A-Za-z0-9_-])/g;
const KNOWN_TOKEN_PREFIX_LINEAR_RE =
  /(^|[^A-Za-z0-9_]|\\[nrt])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/g;

const SECRET_QUERY_ALT = buildSortedAlternation(SECRET_QUERY_PARAM_NAMES);
const SECRET_HEADER_ALT = buildSortedAlternation([
  ...SECRET_HEADER_NAMES,
  ...CANONICAL_SECRET_KEY_NAMES,
  ...TABLES.extraSecretHeaderAltNames,
]);

const SECRET_HEADER_RE = new RegExp(`^(?:${SECRET_HEADER_ALT})$`, 'i');
const SECRET_QUERY_RE = new RegExp(`[?&#;](?:${SECRET_QUERY_ALT})=`, 'i');
const REDACT_SECRET_QUERY_RE = new RegExp(`([?&#;](?:${SECRET_QUERY_ALT})=)[^&\\s;#?"'<>\\\\]+`, 'gi');
const REDACT_SECRET_RE = new RegExp(
  `\\b(?:sk-[A-Za-z0-9._~+|%!*$^@/=:-]{8,}|AIza[A-Za-z0-9._~+|%!*$^@/=:-]{12,}|gsk_[A-Za-z0-9._~+|%!*$^@/=:-]{8,}|xai-[A-Za-z0-9._~+|%!*$^@/=:-]{8,}|(?:Bearer|Basic)[ \\t]+[A-Za-z0-9._~+|%!*$^@/=:-]{4,})`,
  'gi'
);

const EXTRA_TOKEN_CHAR_CODES = createFrozenMembershipSet([...TABLES.extraTokenCharCodes]);

const MAX_PERCENT_ENCODE_DEPTH = 12;
const MAX_BACKSLASH_ESCAPE_DEPTH = 8;

const URL_AUTHORITY_HARD_STOP_CODES = createFrozenMembershipSet([...TABLES.urlAuthorityHardStopCodes]);

const URL_USERINFO_SUBDELIM_CODES = createFrozenMembershipSet([...TABLES.urlUserinfoSubdelimCodes]);

const JSON_HEX_SLASH_X = createFrozenMembershipSet(['x2f', 'x5c']);
const JSON_HEX_SLASH_U = createFrozenMembershipSet(['u002f', 'u005c']);
const JSON_HEX_COLON_X = createFrozenMembershipSet(['x3a']);
const JSON_HEX_COLON_U = createFrozenMembershipSet(['u003a']);
const JSON_HEX_AT_X = createFrozenMembershipSet(['x40']);
const JSON_HEX_AT_U = createFrozenMembershipSet(['u0040']);

const URL_PARAM_STOP_CODES = createFrozenMembershipSet([...TABLES.urlParamStopCodes]);

const FORM_PARAM_BOUNDARY_CODES = createFrozenMembershipSet([...TABLES.formParamBoundaryCodes]);

const HEX_ESC_WHITESPACE_SET = createFrozenMembershipSet(['x0a', 'x0d', 'x09', 'x0b', 'x0c', 'x20']);
const UNICODE_ESC_WHITESPACE_SET = createFrozenMembershipSet(['u000a', 'u000d', 'u0009', 'u000b', 'u000c', 'u0020']);

const QUOTE_OPEN_CONTEXT_CODES = createFrozenMembershipSet([...TABLES.quoteOpenContextCodes]);

const CLOSING_LOOKAHEAD_CODES = createFrozenMembershipSet([...TABLES.closingLookaheadCodes]);

const NESTED_QUOTE_REJECT_NEXT_CODES = createFrozenMembershipSet([...TABLES.nestedQuoteRejectNextCodes]);

const CUSTOM_AUTH_PROSE_STOP_WORDS = createFrozenMembershipSet([...TABLES.customAuthProseStopWords]);

const CLI_OPTION_TOKEN_RE = /^-(?:[A-Za-z]|-[A-Za-z][A-Za-z0-9-]*)$/;

const API_KEY_PREFIXES = Object.freeze(
  TABLES.apiKeyPrefixes.map((item) => Object.freeze({ prefix: '' + item.prefix, minLen: Number(item.minLen) }))
);

// ============================================================================
// Fail-Closed Allowlist Error Sanitizer (Extenra v6.1.0 symmetric fallback)
// ============================================================================

const STRICT_DIAGNOSTIC_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const HTTP_STATUS_IN_CODE_RE = /_HTTP_([1-5][0-9]{2})$/;
const CLOUD_API_HTTP_CODE_RE = /^ERR_CLOUD_API_HTTP_[1-5][0-9]{2}$/;
const DEFAULT_FALLBACK_CODE = 'ERR_UNKNOWN';
const DEFAULT_MAX_SUMMARY_LENGTH = 160;
const MIN_SUMMARY_LENGTH = 32;
const MAX_SUMMARY_LENGTH = 240;

const ALLOWED_DIAGNOSTIC_CODE_SET = createFrozenMembershipSet([...TABLES.allowedDiagnosticCodes]);

const ENDPOINT_FIXED_MESSAGES = _objFreeze({ ...TABLES.endpointFixedMessages });

const ENDPOINT_FIXED_MESSAGE_CODE_LOOKUP = createPrimordialLookupMap(
  Object.values(ENDPOINT_FIXED_MESSAGES).map((msg) => [msg, 'ERR_ENDPOINT_MALFORMED_URL'])
);

const SYS_ERR_CODE_LOOKUP = createPrimordialLookupMap(Object.entries(TABLES.sysErrCodeMap));

const CATEGORY_DEFAULT_SUMMARY_MAP = createPrimordialLookupMap([
  [DIAGNOSTIC_CATEGORY.AUTH, 'Authentication is required or credentials were rejected.'],
  [DIAGNOSTIC_CATEGORY.NETWORK, 'Network request failed.'],
  [DIAGNOSTIC_CATEGORY.TIMEOUT, 'The operation timed out or was aborted.'],
  [DIAGNOSTIC_CATEGORY.VALIDATION, 'The request or input did not pass validation.'],
  [DIAGNOSTIC_CATEGORY.PERMISSION, 'The operation is not permitted by policy.'],
  [DIAGNOSTIC_CATEGORY.CONFLICT, 'A state or version conflict prevented completion.'],
  [DIAGNOSTIC_CATEGORY.FILESYSTEM, 'A filesystem operation failed.'],
  [DIAGNOSTIC_CATEGORY.UNAVAILABLE, 'The requested capability or service is unavailable.'],
  [DIAGNOSTIC_CATEGORY.RATE_LIMIT, 'Rate limit exceeded. Retry later.'],
  [DIAGNOSTIC_CATEGORY.INTERNAL, 'An unexpected error occurred.'],
]);

function getCategoryDefaultSummary(category) {
  return (
    getLookupMapValue(CATEGORY_DEFAULT_SUMMARY_MAP, category) ||
    getLookupMapValue(CATEGORY_DEFAULT_SUMMARY_MAP, DIAGNOSTIC_CATEGORY.INTERNAL)
  );
}

const DIAGNOSTIC_CATEGORY_SET = ALLOWED_DIAGNOSTIC_CATEGORY_SET;

const DIAGNOSTIC_CATEGORY_RULES = Object.freeze(
  TABLES.diagnosticCategoryRules.map((rule) =>
    Object.freeze({
      tokens: Object.freeze(rule.tokens.map((t) => String(t))),
      category: String(rule.category),
      retryable: Boolean(rule.retryable),
    })
  )
);


/**
 * Masks sensitive tokens, credentials, PEM private keys, JWTs, URL userinfo, secret query parameters,
 * and quoted/unquoted secret fields in linear time, preserving sentinel idempotency
 * and optionally chaining an Extenra host redactor.
 *
 * @param {unknown} text
 * @param {((masked: string) => string) | null} [hostRedactFn=null]
 * @returns {string}
 */
function safeToText(value) {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try {
    return String(value);
  } catch (_err) {
    // Null-prototype or hostile objects without primitive conversion cannot be coerced to string.
    return '';
  }
}

function redactSensitiveText(text, hostRedactFn = null) {
  const raw = safeToText(text);
  if (!raw) return '';
  const pemMasked = '' + redactPemBlocksLinear(raw);
  const userinfoMasked = '' + redactUrlUserinfoLinear(pemMasked);
  const opaqueJdbcMasked = '' + redactOpaqueJdbcUserinfoLinear(userinfoMasked);
  const queryMasked = '' + redactSecretUrlParamsLinear(opaqueJdbcMasked);
  const jsonMasked = '' + redactQuotedSecretFields(queryMasked);
  let base = '' + redactUnquotedSecretsLinear(jsonMasked);
  base = base.replace(JWT_LINEAR_RE, `$1${REDACTED_MARKER}`);
  base = base.replace(KNOWN_TOKEN_PREFIX_LINEAR_RE, `$1${REDACTED_MARKER}`);
  if (!base || typeof hostRedactFn !== 'function') return base;
  try {
    const out = hostRedactFn(base);
    return typeof out === 'string' ? out : base;
  } catch (_err) {
    // Host redactor callback failed; retain locally redacted output fail-safe.
    return base;
  }
}

/**
 * Local Fail-Closed Allowlist error sanitizer symmetric with Extenra v6.0.0+ `ctx.security.sanitizeError(err, opts?)`.
 * Never echoes raw error messages, credentials, URLs, or local paths.
 *
 * @param {unknown} err
 * @param {{ fallbackCode?: string, maxSummaryLength?: number }} [opts]
 * @returns {{ code: string, reason: string, category: string, httpStatus: number | null, retryable: boolean, safeSummary: string }}
 */
function sanitizeErrorLocal(err, opts) {
  const { fallbackCode, maxSummaryLength } = resolveSanitizeOptions(opts);
  const state = extractTargetDiagnosticState(err);
  let { code, httpStatus } = state;

  if (code && httpStatus === null) {
    const httpMatch = execRegexSafe(HTTP_STATUS_IN_CODE_RE, code);
    if (httpMatch) httpStatus = normalizeHttpStatus(Number(httpMatch[1]));
  }
  if (!code && httpStatus !== null && httpStatus >= 400) {
    code = classifyHttpStatusFallback(httpStatus).code;
  }

  const finalCode = code || fallbackCode;
  const inferred = inferDiagnosticCategory(finalCode);
  const category = state.explicitCategory || inferred.category;
  const retryable = state.explicitRetryable !== null ? state.explicitRetryable : inferred.retryable;
  const rawSummary = getCategoryDefaultSummary(category);
  const safeSummary = rawSummary.length > maxSummaryLength ? rawSummary.slice(0, maxSummaryLength) : rawSummary;

  return _objFreeze({
    code: finalCode,
    reason: finalCode,
    category,
    httpStatus,
    retryable,
    safeSummary,
  });
}

function extractTargetDiagnosticState(err) {
  const diagProp = readSafeOwnProp(err, 'diagnostic');
  const target = diagProp && typeof diagProp === 'object' ? diagProp : err;
  if (typeof target === 'string') {
    return { code: mapSysOrClosedCode(target), httpStatus: null, explicitCategory: null, explicitRetryable: null };
  }
  if (!target || typeof target !== 'object') {
    return { code: null, httpStatus: null, explicitCategory: null, explicitRetryable: null };
  }
  const catVal = readSafeOwnProp(target, 'category');
  const explicitCategory =
    typeof catVal === 'string' && DIAGNOSTIC_CATEGORY_SET.has(catVal) ? catVal : null;
  const retryVal = readSafeOwnProp(target, 'retryable');
  const explicitRetryable = typeof retryVal === 'boolean' ? retryVal : null;
  return {
    code: extractCodeFromObject(target),
    httpStatus: extractHttpStatusFromInput(target),
    explicitCategory,
    explicitRetryable,
  };
}

function resolveSanitizeOptions(opts) {
  const validOpts = opts && typeof opts === 'object' ? opts : null;
  const rawFallback = validOpts ? readSafeOwnProp(validOpts, 'fallbackCode') : undefined;
  const fallbackCode = isAllowedDiagnosticCode(rawFallback) ? rawFallback : DEFAULT_FALLBACK_CODE;
  const rawMaxLen = validOpts ? readSafeOwnProp(validOpts, 'maxSummaryLength') : undefined;
  const maxSummaryLength = Number.isInteger(rawMaxLen)
    ? Math.max(MIN_SUMMARY_LENGTH, Math.min(MAX_SUMMARY_LENGTH, rawMaxLen))
    : DEFAULT_MAX_SUMMARY_LENGTH;
  return { fallbackCode, maxSummaryLength };
}

function inferDiagnosticCategory(code) {
  const codeStr = typeof code === 'string' ? code : String(code || '');
  for (const rule of DIAGNOSTIC_CATEGORY_RULES) {
    for (let i = 0; i < rule.tokens.length; i += 1) {
      if (codeStr.indexOf(rule.tokens[i]) !== -1) {
        return { category: rule.category, retryable: rule.retryable };
      }
    }
  }
  return { category: DIAGNOSTIC_CATEGORY.INTERNAL, retryable: false };
}

function classifyHttpStatusFallback(status) {
  if (status === 401) return { code: 'ERR_AUTH_REQUIRED', category: DIAGNOSTIC_CATEGORY.AUTH, retryable: false };
  if (status === 403) return { code: 'ERR_PERMISSION_DENIED', category: DIAGNOSTIC_CATEGORY.PERMISSION, retryable: false };
  if (status === 408 || status === 504) return { code: 'ERR_TIMEOUT', category: DIAGNOSTIC_CATEGORY.TIMEOUT, retryable: true };
  if (status === 409 || status === 412) return { code: 'ERR_CONFLICT', category: DIAGNOSTIC_CATEGORY.CONFLICT, retryable: true };
  if (status === 429) return { code: 'ERR_RATE_LIMITED', category: DIAGNOSTIC_CATEGORY.RATE_LIMIT, retryable: true };
  if (status >= 400 && status < 500) return { code: 'ERR_INVALID_REQUEST', category: DIAGNOSTIC_CATEGORY.VALIDATION, retryable: false };
  return { code: 'ERR_SERVICE_UNAVAILABLE', category: DIAGNOSTIC_CATEGORY.UNAVAILABLE, retryable: true };
}

function extractCodeFromObject(obj) {
  const direct = extractCodeFromNamedFields(obj);
  if (direct) return direct;
  const isErrorLike =
    obj instanceof Error || _reflectApply(_objToString, obj, []) === '[object DOMException]';
  const errName = readSafeErrorProperty(obj, 'name', isErrorLike);
  if (errName === 'AbortError') return 'ERR_NET_ABORTED';
  if (errName === 'TimeoutError') return 'ERR_NET_TIMEOUT';
  const errMsg = readSafeErrorProperty(obj, 'message', isErrorLike);
  return errMsg ? mapSysOrClosedCode(errMsg) : null;
}

function readSafeErrorProperty(obj, prop, isErrorLike) {
  if (!isErrorLike && !hasOwn(obj, prop)) return null;
  try {
    const val = prop === 'name' ? obj.name : obj.message;
    return typeof val === 'string' ? val : null;
  } catch (_err) {
    // Hostile/throwing Error property getter ignored fail-safe.
    return null;
  }
}

function extractCodeFromNamedFields(obj) {
  for (const field of ['code', 'reason']) {
    const val = readSafeOwnProp(obj, field);
    if (typeof val === 'string') {
      const mapped = mapSysOrClosedCode(val);
      if (mapped) return mapped;
    }
  }
  return null;
}

function extractHttpStatusFromInput(obj) {
  for (const field of ['httpStatus', 'status', 'statusCode']) {
    const val = readSafeOwnProp(obj, field);
    if (val !== undefined) {
      const s = normalizeHttpStatus(val);
      if (s !== null) return s;
    }
  }
  return null;
}

function mapSysOrClosedCode(rawStr) {
  if (typeof rawStr !== 'string') return null;
  const trimmed = rawStr.trim();
  if (!trimmed) return null;
  const fixedMapped = getLookupMapValue(ENDPOINT_FIXED_MESSAGE_CODE_LOOKUP, trimmed);
  if (fixedMapped) {
    return fixedMapped;
  }
  const upper = trimmed.toUpperCase();
  const sysMapped = getLookupMapValue(SYS_ERR_CODE_LOOKUP, upper);
  if (sysMapped) {
    return sysMapped;
  }
  const base = extractBaseReasonCode(trimmed);
  return isAllowedMessageCode(base) ? base : null;
}

function isAllowedDiagnosticCode(code) {
  return isStrictDiagnosticCode(code) && isAllowedMessageCode(code);
}

function isAllowedMessageCode(code) {
  if (!code) return false;
  return ALLOWED_DIAGNOSTIC_CODE_SET.has(code) || testRegexSafe(CLOUD_API_HTTP_CODE_RE, code);
}

function normalizeHttpStatus(raw) {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : null;
}

function extractBaseReasonCode(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const colonIdx = trimmed.indexOf(':');
  const candidate = colonIdx > 0 ? trimmed.slice(0, colonIdx).trim() : trimmed;
  return testRegexSafe(STRICT_DIAGNOSTIC_CODE_RE, candidate) ? candidate : null;
}

function isStrictDiagnosticCode(code) {
  return typeof code === 'string' && testRegexSafe(STRICT_DIAGNOSTIC_CODE_RE, code);
}

function sanitizeDiagnosticObject(rawDiagnostic, defaultCategory = DIAGNOSTIC_CATEGORY.INTERNAL) {
  if (!rawDiagnostic || typeof rawDiagnostic !== 'object') {
    return null;
  }
  const code = readSafeOwnProp(rawDiagnostic, 'code');
  if (!isAllowedDiagnosticCode(code)) {
    return null;
  }
  const fallbackCategory = DIAGNOSTIC_CATEGORY_SET.has(defaultCategory)
    ? defaultCategory
    : DIAGNOSTIC_CATEGORY.INTERNAL;
  const rawCategory = readSafeOwnProp(rawDiagnostic, 'category');
  const category =
    typeof rawCategory === 'string' && DIAGNOSTIC_CATEGORY_SET.has(rawCategory)
      ? rawCategory
      : fallbackCategory;
  const httpStatus = normalizeHttpStatus(readSafeOwnProp(rawDiagnostic, 'httpStatus'));
  const retryable = Boolean(readSafeOwnProp(rawDiagnostic, 'retryable'));
  return _objFreeze({
    code,
    reason: code,
    category,
    httpStatus,
    retryable,
    safeSummary: getCategoryDefaultSummary(category),
  });
}

function normalizeTraversalStartDepth(initialDepth) {
  if (initialDepth === undefined) return 0;
  if (typeof initialDepth !== 'number' || !Number.isFinite(initialDepth)) return 33;
  return initialDepth < 0 ? 0 : Math.trunc(initialDepth);
}

function isHeadersInstance(value) {
  return typeof Headers === 'function' && value instanceof Headers;
}

/**
 * Detects forbidden secret field names recursively across objects, arrays, Map, and Headers.
 * Fail-Closed on depth > 32 to prevent deep-nesting bypasses and stack exhaustion.
 */
function findForbiddenSecretKeyDeep(rootValue, initialDepth = 0, seen = new WeakMap()) {
  if (!rootValue || typeof rootValue !== 'object') return null;
  const startDepth = normalizeTraversalStartDepth(initialDepth);
  if (startDepth > 32) return '__MAX_DEPTH_EXCEEDED__';
  let depthExceeded = false;
  const nodes = [rootValue];
  const depths = [startDepth];
  const keys = [null];
  while (nodes.length > 0) {
    const value = nodes.pop();
    const depth = depths.pop();
    const keyName = keys.pop();
    if (keyName !== null && isForbiddenSecretFieldName(keyName)) return keyName;
    if (!value || typeof value !== 'object') continue;
    if (depth > 32) {
      depthExceeded = true;
      continue;
    }
    const prevDepth = _reflectApply(_weakMapGet, seen, [value]);
    if (prevDepth !== undefined && prevDepth <= depth) continue;
    _reflectApply(_weakMapSet, seen, [value, depth]);
    const nextDepth = depth + 1;
    if (isHeadersInstance(value)) {
      let headerHit = null;
      value.forEach((_v, k) => {
        if (headerHit === null && isForbiddenSecretHeaderName(k)) {
          headerHit = k;
        }
      });
      if (headerHit !== null) return headerHit;
      continue;
    }
    if (value instanceof Map) {
      const mapEntries = [];
      value.forEach((v, k) => {
        mapEntries.push([k, v]);
      });
      for (let i = mapEntries.length - 1; i >= 0; i -= 1) {
        const [k, v] = mapEntries[i];
        const keyStr = typeof k === 'string' ? k : null;
        if (keyStr !== null && isForbiddenSecretFieldName(keyStr)) return keyStr;
        if (v && typeof v === 'object') {
          nodes.push(v);
          depths.push(nextDepth);
          keys.push(keyStr);
        }
      }
      continue;
    }
    const propNames = _objGetOwnPropertyNames(value);
    for (let i = propNames.length - 1; i >= 0; i -= 1) {
      const k = propNames[i];
      if (_arrayIsArray(value) && k === 'length') continue;
      if (isForbiddenSecretFieldName(k)) return k;
    }
    for (const [k, child] of Object.entries(value)) {
      if (child && typeof child === 'object') {
        nodes.push(child);
        depths.push(nextDepth);
        keys.push(k);
      }
    }
  }
  return depthExceeded ? '__MAX_DEPTH_EXCEEDED__' : null;
}

function findForbiddenSecretKey(obj) {
  if (!obj || typeof obj !== 'object' || _arrayIsArray(obj)) return null;
  for (const k of _objGetOwnPropertyNames(obj)) {
    if (isForbiddenSecretFieldName(k)) {
      return k;
    }
  }
  return null;
}

function hasDangerousProtoKey(rootValue, initialDepth = 0, seen = new WeakMap()) {
  if (!rootValue || typeof rootValue !== 'object') return false;
  const startDepth = normalizeTraversalStartDepth(initialDepth);
  if (startDepth > 32) return true;
  const nodes = [rootValue];
  const depths = [startDepth];
  while (nodes.length > 0) {
    const value = nodes.pop();
    const depth = depths.pop();
    if (!value || typeof value !== 'object') continue;
    if (depth > 32) return true;
    const prevDepth = _reflectApply(_weakMapGet, seen, [value]);
    if (prevDepth !== undefined && prevDepth <= depth) continue;
    _reflectApply(_weakMapSet, seen, [value, depth]);
    const nextDepth = depth + 1;
    if (value instanceof Map) {
      value.forEach((v, k) => {
        if (typeof k === 'string' && DANGEROUS_PROTO_KEYS.has(k)) {
          nodes.push(null);
          depths.push(999);
        } else if (v && typeof v === 'object') {
          nodes.push(v);
          depths.push(nextDepth);
        }
      });
      if (depths.length > 0 && depths[depths.length - 1] === 999) return true;
      continue;
    }
    const propNames = _objGetOwnPropertyNames(value);
    for (let i = 0; i < propNames.length; i += 1) {
      const k = propNames[i];
      if (DANGEROUS_PROTO_KEYS.has(k)) return true;
      if (_arrayIsArray(value) && k === 'length') continue;
      let child;
      try {
        child = value[k];
      } catch (_err) {
        child = undefined;
      }
      if (child && typeof child === 'object') {
        nodes.push(child);
        depths.push(nextDepth);
      }
    }
  }
  return false;
}

function redactUnquotedSecretsLinear(str) {
  const n = str.length;
  let out = '';
  let lastCopied = 0;
  const state = { bsRun: 0 };
  const tracker = createQuoteTracker();
  let i = 0;

  while (i < n) {
    const ch = str.charCodeAt(i);
    if (stepScannerTrackerControl(str, i, ch, tracker, state)) {
      i += 1;
      continue;
    }
    if (!isUnquotedWordStartAt(str, i, ch)) {
      i += 1;
      continue;
    }
    const wordEnd = scanWordEnd(str, i);
    const wordLower = str.slice(i, wordEnd).toLowerCase();
    const hit = matchUnquotedWordCandidates(str, wordEnd, buildUnquotedWordCandidates(str, i, wordLower), tracker);
    if (hit) {
      if (!isSentinelRedactedValue(str.slice(hit.start, hit.end))) {
        out += str.slice(lastCopied, hit.start) + REDACTED_MARKER;
        lastCopied = hit.end;
      }
      const nextIdx = hit.nextPos !== undefined ? hit.nextPos : hit.end;
      resetQuoteTrackerIfCrossedLine(str, i, nextIdx, tracker);
      i = nextIdx;
      continue;
    }
    i = wordEnd;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
}

function resetQuoteTrackerIfCrossedLine(str, startPos, endPos, tracker) {
  let lastNl = -1;
  for (let p = startPos; p < endPos; p += 1) {
    const c = str.charCodeAt(p);
    if (c === 10 || c === 13) lastNl = p;
  }
  if (lastNl >= 0) {
    resetQuoteTracker(tracker, lastNl + 1);
  }
}

function isUnquotedWordStartAt(str, pos, ch) {
  return isAsciiWordOrHyphenChar(ch) && (pos === 0 || !isAsciiWordOrHyphenChar(str.charCodeAt(pos - 1)));
}

function scanWordEnd(str, start) {
  let end = start + 1;
  while (end < str.length && isAsciiWordOrHyphenChar(str.charCodeAt(end))) {
    end += 1;
  }
  return end;
}

function matchUnquotedWordCandidates(str, wordEnd, candidates, tracker) {
  for (const cand of candidates) {
    const prefixHit = matchApiKeyPrefixToken(str, cand.start, '' + cand.lower);
    if (prefixHit) return prefixHit;

    const headerEnd = matchUnquotedHeaderAssignment(
      str,
      wordEnd,
      '' + cand.lower,
      tracker,
      cand.leadHyphens,
      cand.singleCliToken
    );
    if (headerEnd !== null) return { start: cand.start, end: headerEnd };

    const cliUserHit = matchCliBasicUserFlag(str, cand.start, wordEnd, '' + cand.lower, cand.leadHyphens, tracker);
    if (cliUserHit) return cliUserHit;

    const cliCertHit = matchCliCertPassFlag(str, cand.start, wordEnd, '' + cand.lower, cand.leadHyphens, tracker);
    if (cliCertHit) return cliCertHit;

    const cliCookieHit = matchCliCookieFlag(str, cand.start, wordEnd, '' + cand.lower, cand.leadHyphens, tracker);
    if (cliCookieHit) return cliCookieHit;

    const standaloneEnd = matchStandaloneBearerOrBasic(str, wordEnd, '' + cand.lower, tracker);
    if (standaloneEnd !== null) return { start: cand.start, end: standaloneEnd };
  }
  return null;
}

const CURL_CMD_WORD_RE = /(?:^|[\s"'`;&|(\\/])curl(?:\.exe)?(?=[\s"'`]|$)/i;
const HTTP_URL_IN_LINE_RE = /\bhttps?:\/\//i;
const CERT_FILE_EXT_RE = /\.(?:pem|p12|pfx|crt|cer|key|der)$/i;
const NON_CURL_ATTACHED_FLAG_STOPWORDS = createFrozenMembershipSet([
  'bundle', 'branch', 'build', 'base', 'bin', 'batch', 'background', 'backup', 'bind', 'border',
  'usage', 'url', 'urls', 'unit', 'units', 'update', 'updates', 'upgrade', 'upload', 'utf8', 'utc', 'uuid',
  'error', 'errors', 'env', 'exec', 'exit', 'export', 'ext', 'extra', 'exclude', 'enable', 'encoding', 'endpoint', 'entry', 'event',
]);

function isCurlCommandContext(str, flagPos, wordLower) {
  const minPos = Math.max(0, flagPos - 512);
  let lineStart = flagPos;
  while (lineStart > minPos) {
    const c = str.charCodeAt(lineStart - 1);
    if (c === 10 || c === 13) break;
    lineStart -= 1;
  }
  const beforeStr = str.slice(lineStart, flagPos);
  if (testRegexSafe(CURL_CMD_WORD_RE, beforeStr)) {
    return true;
  }
  if (wordLower && NON_CURL_ATTACHED_FLAG_STOPWORDS.has(wordLower)) {
    return false;
  }
  const maxPos = Math.min(str.length, flagPos + 512);
  let lineEnd = flagPos;
  while (lineEnd < maxPos) {
    const c = str.charCodeAt(lineEnd);
    if (c === 10 || c === 13) break;
    lineEnd += 1;
  }
  return testRegexSafe(HTTP_URL_IN_LINE_RE, str.slice(lineStart, lineEnd));
}

function matchCliCookieFlag(str, candStart, wordEnd, wordLower, leadHyphens, tracker) {
  if (leadHyphens !== 1 || str.charCodeAt(candStart) !== 98) return null;
  if (wordLower.length > 1) {
    if (str.charCodeAt(candStart + 1) === 61) {
      return matchCliCookieValueAt(str, candStart + 2, tracker);
    }
    if (!isCurlCommandContext(str, candStart, wordLower)) {
      return null;
    }
    const argEnd = scanCliCookieArg(str, candStart + 1, tracker);
    return argEnd > candStart + 2 ? extractCliCookieValueRange(str, candStart + 1, argEnd, argEnd) : null;
  }
  const sepPos = skipCliArgSpaces(str, wordEnd);
  if (sepPos >= str.length) return null;
  const sepCh = str.charCodeAt(sepPos);
  if (sepPos === wordEnd && sepCh !== 34 && sepCh !== 39) {
    if (sepCh === 61) {
      return matchCliCookieValueAt(str, sepPos + 1, tracker);
    }
    const argEnd = scanCliCookieArg(str, wordEnd, tracker);
    return argEnd > wordEnd + 1 ? extractCliCookieValueRange(str, wordEnd, argEnd, argEnd) : null;
  }
  if (sepCh === 45) return null;
  return matchCliCookieValueAt(str, sepPos, tracker);
}

function matchCliCookieValueAt(str, startPos, tracker) {
  const quoted = scanQuotedAt(str, startPos, tracker);
  if (quoted) {
    if (isCliCookieContinuationAt(str, quoted.nextPos, tracker)) {
      const argEnd = scanCliCookieArg(str, quoted.nextPos, tracker);
      return extractCliCookieValueRange(str, startPos, argEnd, argEnd);
    }
    return extractCliCookieValueRange(str, quoted.contentStart, quoted.contentEnd, quoted.nextPos);
  }
  const argEnd = scanCliCookieArg(str, startPos, tracker);
  return argEnd > startPos + 1 ? extractCliCookieValueRange(str, startPos, argEnd, argEnd) : null;
}

function extractCliCookieValueRange(str, start, end, nextPos) {
  const eqPos = findCharCodeInRange(str, start, end, 61);
  if (eqPos <= start || eqPos + 1 >= end) return null;
  if (
    str.startsWith('://', start) ||
    isSentinelRedactedValue(str.slice(eqPos + 1, end)) ||
    isSentinelRedactedValue(str.slice(start, end))
  ) {
    return null;
  }
  return { start, end, nextPos };
}

function matchCliCertPassFlag(str, candStart, wordEnd, wordLower, leadHyphens, tracker) {
  const opts = { skipWindowsDrive: true };
  if (leadHyphens === 1 && wordLower.length > 1 && str.charCodeAt(candStart) === 69) {
    if (!isCurlCommandContext(str, candStart, wordLower) && !testRegexSafe(CERT_FILE_EXT_RE, wordLower.slice(1))) {
      return null;
    }
    return scanCliColonSecretArg(str, candStart + 1, tracker, opts);
  }
  if (!isCliCertFlag(leadHyphens, wordLower, str.charCodeAt(candStart))) return null;
  const valStart = resolveCliFlagArgStart(str, wordEnd, leadHyphens, true);
  return valStart >= 0 ? scanCliColonSecretArg(str, valStart, tracker, opts) : null;
}

function matchCliBasicUserFlag(str, candStart, wordEnd, wordLower, leadHyphens, tracker) {
  const firstCh = str.charCodeAt(candStart);
  if (leadHyphens === 1 && wordLower.length > 1 && (firstCh === 117 || firstCh === 85)) {
    if (!isCurlCommandContext(str, candStart, wordLower)) {
      return null;
    }
    return scanCliColonSecretArg(str, candStart + 1, tracker);
  }
  if (!isCliBasicUserFlag(leadHyphens, wordLower, firstCh)) return null;
  const valStart = resolveCliFlagArgStart(str, wordEnd, leadHyphens, true);
  return valStart >= 0 ? scanCliColonSecretArg(str, valStart, tracker) : null;
}

function scanCliColonSecretArg(str, valStart, tracker, opts) {
  const isCert = Boolean(opts && opts.skipWindowsDrive);
  const quoted = scanQuotedAt(str, valStart, tracker);
  if (quoted) {
    const argEnd = scanCliColonArgEnd(str, quoted.nextPos, tracker, isCert);
    if (argEnd > quoted.nextPos) {
      return extractColonPasswordRange(str, valStart, argEnd, argEnd, opts);
    }
    return extractColonPasswordRange(str, quoted.contentStart, quoted.contentEnd, quoted.nextPos, opts);
  }
  const argEnd = scanCliColonArgEnd(str, valStart, tracker, isCert);
  return argEnd > valStart ? extractColonPasswordRange(str, valStart, argEnd, argEnd, opts) : null;
}

function scanCliColonArgEnd(str, startPos, tracker, isCert) {
  let p = startPos;
  const n = str.length;
  while (p < n) {
    const runEnd = isCert ? scanCliCertTokenRun(str, p) : scanTokenRun(str, p);
    if (runEnd > p) {
      p = runEnd;
      continue;
    }
    const quoted = scanQuotedAt(str, p, tracker);
    if (!quoted || quoted.nextPos <= p) break;
    p = quoted.nextPos;
  }
  return p;
}

function scanCliCertTokenRun(str, pos) {
  let p = pos;
  while (p < str.length) {
    const ch = str.charCodeAt(p);
    if (!isTokenChar(ch) && ch !== 92) break;
    p += 1;
  }
  return p;
}

function resolveCliFlagArgStart(str, wordEnd, leadHyphens, allowAttached = false) {
  const sepPos = skipCliArgSpaces(str, wordEnd);
  if (sepPos >= str.length) return -1;
  const sepCh = str.charCodeAt(sepPos);
  if (sepCh === 61) return skipHorizontalSpaces(str, sepPos + 1);
  if (sepPos > wordEnd && sepCh !== 45) return sepPos;
  if (leadHyphens === 1 && sepPos === wordEnd) {
    if (sepCh === 34 || sepCh === 39) return sepPos;
    if (allowAttached && (sepCh === 58 || sepCh === 47 || sepCh === 46 || sepCh === 92)) return sepPos;
  }
  return -1;
}

function extractColonPasswordRange(str, start, end, nextPos, { skipWindowsDrive = false } = {}) {
  let searchStart = start;
  if (
    skipWindowsDrive &&
    start + 2 < end &&
    isAsciiLetter(str.charCodeAt(start)) &&
    str.charCodeAt(start + 1) === 58 &&
    (str.charCodeAt(start + 2) === 92 || str.charCodeAt(start + 2) === 47)
  ) {
    searchStart = start + 2;
  }
  const colonPos = findCharCodeInRange(str, searchStart, end, 58);
  if (colonPos < searchStart || colonPos + 1 >= end) return null;
  if (str.startsWith('://', colonPos) || str.startsWith('[REDACTED]', colonPos + 1)) return null;
  return { start: colonPos + 1, end, nextPos };
}

function findCharCodeInRange(str, start, end, targetCode) {
  for (let p = start; p < end; p += 1) {
    if (str.charCodeAt(p) === targetCode) return p;
  }
  return -1;
}

function isCliCertFlag(leadHyphens, lower, rawFirstChar) {
  if (leadHyphens === 1) return lower === 'e' && rawFirstChar === 69;
  if (leadHyphens >= 2) return lower === 'cert' || lower === 'proxy-cert';
  return false;
}

function isCliBasicUserFlag(leadHyphens, lower, rawFirstChar) {
  if (leadHyphens === 1) return rawFirstChar === 117 || rawFirstChar === 85;
  if (leadHyphens >= 2) return lower === 'user' || lower === 'proxy-user';
  return false;
}

function buildUnquotedWordCandidates(str, wordStart, wordLower) {
  const candidates = [];
  const cliHeaderEquals = isPrecededByCliHeaderEquals(str, wordStart);
  pushHyphenTrimmedCandidate(candidates, wordStart, wordLower, cliHeaderEquals);
  if (wordStart > 0 && str.charCodeAt(wordStart - 1) === 92) {
    const prefixLen = getEscapedWhitespacePrefixLength(wordLower);
    if (prefixLen > 0) {
      pushHyphenTrimmedCandidate(candidates, wordStart + prefixLen, wordLower.slice(prefixLen));
    }
  }
  return candidates;
}

function getEscapedWhitespacePrefixLength(wordLower) {
  if (wordLower.length > 1 && JSON_ESCAPE_WHITESPACE_CODES.has(wordLower.charCodeAt(0))) {
    return 1;
  }
  if (wordLower.length > 3 && HEX_ESC_WHITESPACE_SET.has(wordLower.slice(0, 3))) {
    return 3;
  }
  if (wordLower.length > 5 && UNICODE_ESC_WHITESPACE_SET.has(wordLower.slice(0, 5))) {
    return 5;
  }
  return 0;
}

function pushHyphenTrimmedCandidate(out, start, lower, cliHeaderEquals = false) {
  out.push({ start, lower, leadHyphens: 0, singleCliToken: cliHeaderEquals });
  if (lower.charCodeAt(0) !== 45) return;
  let lead = 1;
  while (lead < lower.length && lower.charCodeAt(lead) === 45) {
    lead += 1;
  }
  if (lead < lower.length) {
    out.push({ start: start + lead, lower: lower.slice(lead), leadHyphens: lead, singleCliToken: true });
    if (lead === 1 && lower.charCodeAt(1) === 104 && lower.length > 4) {
      out.push({ start: start + 2, lower: lower.slice(2), leadHyphens: 0, singleCliToken: true });
    }
  }
}

function isPrecededByCliHeaderEquals(str, wordStart) {
  if (wordStart < 9 || str.charCodeAt(wordStart - 1) !== 61) return false;
  const prefix = str.slice(Math.max(0, wordStart - 16), wordStart - 1).toLowerCase();
  return prefix.endsWith('--header') || prefix.endsWith('--proxy-header');
}

function matchUnquotedHeaderAssignment(str, wordEnd, wordLower, tracker, leadHyphens = 0, singleCliToken = false) {
  if (wordLower.length < 3 || wordLower.length > 24) return null;
  const norm = wordLower.indexOf('-') !== -1 ? wordLower.replace(/-/g, '_') : wordLower;
  if (!isMatchingSecretHeaderOrCliFlag(norm, leadHyphens)) return null;
  const sepPos = leadHyphens > 0 ? skipCliArgSpaces(str, wordEnd) : skipHorizontalSpaces(str, wordEnd);
  if (sepPos >= str.length) return null;
  const sepCh = str.charCodeAt(sepPos);
  let valStart;
  if (sepCh === 58 || sepCh === 61) {
    valStart = skipHorizontalSpaces(str, sepPos + 1);
  } else if (isSpaceSeparatedCliSecretFlag(leadHyphens, norm, sepPos, wordEnd, sepCh)) {
    valStart = sepPos;
  } else {
    return null;
  }
  return scanUnquotedHeaderOrAuthValue(str, valStart, {
    isCookieHeader: COOKIE_HEADER_SET.has(norm),
    isAuthHeader: AUTH_HEADER_SET.has(norm),
    singleCliToken: singleCliToken || leadHyphens > 0,
    tracker,
  });
}

function isMatchingSecretHeaderOrCliFlag(norm, leadHyphens) {
  if (NORMALIZED_SECRET_HEADER_SET.has(norm) && norm !== 'auth') return true;
  return leadHyphens >= 1 && CLI_ONLY_SECRET_FLAGS.has(norm);
}

function isSpaceSeparatedCliSecretFlag(leadHyphens, norm, sepPos, wordEnd, sepCh) {
  if (sepPos <= wordEnd || sepCh === 45) return false;
  if (leadHyphens >= 2) return true;
  return leadHyphens === 1 && (SINGLE_DASH_CLI_SECRET_FLAGS.has(norm) || CLI_ONLY_SECRET_FLAGS.has(norm));
}

function matchStandaloneBearerOrBasic(str, wordEnd, wordLower, tracker) {
  if (wordLower.length !== 6 && wordLower.length !== 5) return null;
  if (wordLower !== 'bearer' && wordLower !== 'basic') return null;
  const afterSpaces = skipEscapedOrHorizontalSpaces(str, wordEnd);
  if (afterSpaces === wordEnd || str.startsWith(REDACTED_MARKER, afterSpaces)) return null;
  const quoted = scanQuotedAt(str, afterSpaces, tracker);
  if (quoted) {
    if (quoted.contentEnd <= quoted.contentStart || str.charCodeAt(quoted.contentStart) <= 32) return null;
    if (isSentinelRedactedValue(str.slice(quoted.contentStart, quoted.contentEnd))) return null;
    return quoted.nextPos;
  }
  const tokEnd = scanTokenRun(str, afterSpaces);
  if (tokEnd - afterSpaces < 4) return null;
  if (isSentinelRedactedValue(str.slice(afterSpaces, tokEnd))) return null;
  return tokEnd;
}

function matchApiKeyPrefixToken(str, wordStart, wordLower) {
  if (wordLower.length < 3) return null;
  for (const spec of API_KEY_PREFIXES) {
    let idx = wordLower.indexOf(spec.prefix);
    while (idx >= 0) {
      if (idx === 0 || wordLower.charCodeAt(idx - 1) === 45) {
        const start = wordStart + idx;
        const tokEnd = scanTokenRun(str, start);
        if (tokEnd - start >= spec.minLen) {
          return { start, end: tokEnd };
        }
      }
      idx = wordLower.indexOf(spec.prefix, idx + 1);
    }
  }
  return null;
}

function redactQuotedSecretFields(str) {
  const n = str.length;
  let out = '';
  let lastCopied = 0;
  const state = { bsRun: 0 };
  const tracker = createQuoteTracker();
  let i = 0;

  while (i < n) {
    const ch = str.charCodeAt(i);
    if (stepScannerLineAndBackslash(ch, tracker, state, i)) {
      i += 1;
      continue;
    }
    if (ch !== 34 && ch !== 39) {
      state.bsRun = 0;
      i += 1;
      continue;
    }
    const openBs = state.bsRun;
    state.bsRun = 0;
    const keyInfo = readQuotedSecretKey(str, i, openBs);
    if (!keyInfo.keyName) {
      advanceQuoteTracker(tracker, str, i, ch, openBs);
      i = keyInfo.nextPos;
      continue;
    }
    const valMatch = matchSecretFieldValue(str, keyInfo, tracker);
    if (valMatch.replaceStart >= 0 && !isSentinelRedactedValue(str.slice(valMatch.replaceStart, valMatch.replaceEnd))) {
      out += str.slice(lastCopied, valMatch.replaceStart) + REDACTED_MARKER;
      lastCopied = valMatch.replaceEnd;
    }
    i = valMatch.nextPos;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
}

function stepScannerLineAndBackslash(ch, tracker, state, pos) {
  if (ch === 10 || ch === 13) {
    state.bsRun = 0;
    resetQuoteTracker(tracker, pos + 1);
    return true;
  }
  if (ch === 92) {
    state.bsRun += 1;
    return true;
  }
  return false;
}

function matchSecretFieldValue(str, keyInfo, tracker) {
  const n = str.length;
  if (keyInfo.valStart >= n) return { replaceStart: -1, replaceEnd: -1, nextPos: n };

  const quotedMatch =
    tryMatchQuotedFieldValue(str, keyInfo, keyInfo.valStart, tracker) ||
    (keyInfo.valStartAfterNewline > keyInfo.valStart
      ? tryMatchQuotedFieldValue(str, keyInfo, keyInfo.valStartAfterNewline, tracker)
      : null);
  if (quotedMatch) return quotedMatch;

  if (isForbiddenSecretHeaderName(keyInfo.keyName)) {
    const norm = normalizeSecretSegment(keyInfo.keyName);
    const unquotedEnd = scanUnquotedHeaderOrAuthValue(str, keyInfo.valStart, {
      isCookieHeader: COOKIE_HEADER_SET.has(norm),
      isAuthHeader: AUTH_HEADER_SET.has(norm),
      tracker,
    });
    if (unquotedEnd !== null) {
      return { replaceStart: keyInfo.valStart, replaceEnd: unquotedEnd, nextPos: unquotedEnd };
    }
  }
  return { replaceStart: -1, replaceEnd: -1, nextPos: keyInfo.valStart };
}

function tryMatchQuotedFieldValue(str, keyInfo, candidateStart, tracker) {
  const n = str.length;
  if (candidateStart >= n) return null;
  const valBs = countBackslashes(str, candidateStart);
  const valQuotePos = candidateStart + valBs;
  const valQuoteCode = valQuotePos < n ? str.charCodeAt(valQuotePos) : 0;
  if (valQuoteCode !== 34 && valQuoteCode !== 39) return null;
  if (valBs !== keyInfo.keyCloseBs) {
    return { replaceStart: -1, replaceEnd: -1, nextPos: keyInfo.keyCloseQuotePos + 1 };
  }
  if (isLikelyClosingQuote(str, valQuotePos, valQuoteCode, valBs, tracker)) {
    return { replaceStart: -1, replaceEnd: -1, nextPos: keyInfo.keyCloseQuotePos + 1 };
  }
  const contentStart = valQuotePos + 1;
  const outerQuoteCode = valBs === 0 && tracker ? tracker.depths.get(0) || 0 : 0;
  const { contentEnd, nextPos } = scanEscapedQuotedValue(str, contentStart, valQuoteCode, valBs, outerQuoteCode);
  if (contentEnd > contentStart) {
    return { replaceStart: contentStart, replaceEnd: contentEnd, nextPos };
  }
  return { replaceStart: -1, replaceEnd: -1, nextPos };
}

function readQuotedSecretKey(str, quotePos, openBs) {
  const n = str.length;
  const quoteCode = str.charCodeAt(quotePos);
  let keyEnd = quotePos + 1;
  let bracketDepth = 0;
  const maxKeyEnd = Math.min(n, quotePos + 129);
  while (keyEnd < maxKeyEnd) {
    const { step, nextDepth } = stepQuotedKeyChar(str, keyEnd, quoteCode, openBs, bracketDepth);
    if (step === 0 || keyEnd + step > maxKeyEnd) break;
    bracketDepth = nextDepth;
    keyEnd += step;
  }
  if (keyEnd === quotePos + 1) {
    return { nextPos: quotePos + 1 };
  }
  const rawKey = str.slice(quotePos + 1, keyEnd);
  if (!isSecretJsonFieldKey(rawKey)) {
    return { nextPos: keyEnd };
  }
  const keyCloseBs = countBackslashes(str, keyEnd);
  const keyCloseQuotePos = keyEnd + keyCloseBs;
  if (
    !isMatchingKeyBackslashDepth(openBs, keyCloseBs) ||
    keyCloseQuotePos >= n ||
    str.charCodeAt(keyCloseQuotePos) !== quoteCode
  ) {
    return { nextPos: keyEnd };
  }
  const sepPos = skipCliArgSpaces(str, keyCloseQuotePos + 1);
  if (sepPos >= n || (str.charCodeAt(sepPos) !== 58 && str.charCodeAt(sepPos) !== 61)) {
    return { nextPos: keyEnd };
  }
  return {
    keyName: rawKey.toLowerCase(),
    quoteCode,
    keyCloseBs,
    keyCloseQuotePos,
    valStart: skipEscapedOrHorizontalSpaces(str, sepPos + 1),
    valStartAfterNewline: skipCliArgSpaces(str, sepPos + 1),
  };
}

function stepQuotedKeyChar(str, pos, quoteCode, openBs, bracketDepth) {
  const ch = str.charCodeAt(pos);
  if (ch === 91) return { step: 1, nextDepth: bracketDepth + 1 };
  if (ch === 93) return { step: 1, nextDepth: Math.max(0, bracketDepth - 1) };
  if (bracketDepth > 0) {
    const innerStep = stepBracketInnerChar(str, pos, quoteCode, openBs);
    if (innerStep > 0) return { step: innerStep, nextDepth: bracketDepth };
  }
  return isQuotedSecretKeyChar(ch) ? { step: 1, nextDepth: bracketDepth } : { step: 0, nextDepth: bracketDepth };
}

function isMatchingKeyBackslashDepth(openBs, closeBs) {
  if (openBs < closeBs) return false;
  if (openBs === closeBs) return true;
  if (closeBs === 0) return openBs % 2 === 0;
  const mod = isPowerOfTwoPositive(closeBs + 1) ? closeBs + 1 : 2;
  return (openBs - closeBs) % mod === 0;
}

function scanUnquotedHeaderOrAuthValue(
  str,
  valStart,
  { isCookieHeader = false, isAuthHeader = false, singleCliToken = false, tracker = null } = {}
) {
  if (valStart >= str.length || str.startsWith(REDACTED_MARKER, valStart)) return null;
  const quotedEnd = scanDirectQuotedHeaderValue(str, valStart, isCookieHeader, singleCliToken, tracker);
  if (quotedEnd !== 0) return quotedEnd > 0 ? quotedEnd : null;
  if (isCookieHeader) {
    return scanCookieHeaderOrCliValue(str, valStart, singleCliToken, tracker);
  }
  const schemeEnd = scanAuthSchemeValue(str, valStart, {
    isAuthHeader,
    tracker,
  });
  if (schemeEnd === -1) return null;
  if (schemeEnd !== null) return schemeEnd;
  return scanPlainFallbackToken(str, valStart);
}

function scanPlainFallbackToken(str, valStart) {
  const tokEnd = scanTokenRun(str, valStart);
  if (tokEnd === valStart) return null;
  const rawTok = str.slice(valStart, tokEnd);
  if (isSentinelRedactedValue(rawTok) || JSON_LITERAL_KEYWORDS.has(rawTok.toLowerCase())) {
    return null;
  }
  return tokEnd;
}

function scanDirectQuotedHeaderValue(str, valStart, isCookieHeader, singleCliToken, tracker) {
  const directQuoted = scanQuotedAt(str, valStart, tracker);
  if (!directQuoted || isDirectQuotedContinuationCookie(str, directQuoted.nextPos, isCookieHeader, singleCliToken, tracker)) {
    return 0;
  }
  if (directQuoted.contentEnd <= directQuoted.contentStart) return -1;
  if (isSentinelRedactedValue(str.slice(directQuoted.contentStart, directQuoted.contentEnd))) return -1;
  return directQuoted.nextPos;
}

function isDirectQuotedContinuationCookie(str, nextPos, isCookieHeader, singleCliToken, tracker) {
  if (!isCookieHeader || nextPos >= str.length) return false;
  if (str.charCodeAt(nextPos) === 61) return true;
  return singleCliToken && isCliCookieContinuationAt(str, nextPos, tracker);
}

function isCliCookieContinuationAt(str, nextPos, tracker) {
  if (nextPos >= str.length) return false;
  const nextCh = str.charCodeAt(nextPos);
  if (nextCh === 59) {
    const afterSemi = skipCliArgSpaces(str, nextPos + 1);
    return afterSemi > nextPos + 1 && isCookieOrQuotedCookiePairAt(str, afterSemi, tracker);
  }
  if (isCliCookieTokenChar(nextCh)) return true;
  if (nextCh === 34 || nextCh === 39 || nextCh === 92) {
    const nextQuoted = scanQuotedAt(str, nextPos, tracker);
    return Boolean(nextQuoted && nextQuoted.nextPos > nextPos);
  }
  return false;
}

function scanCookieHeaderOrCliValue(str, valStart, singleCliToken, tracker) {
  if (!singleCliToken) {
    return scanParamListAuthValue(str, valStart, tracker);
  }
  const cookieEnd = scanCliCookieArg(str, valStart, tracker);
  if (cookieEnd <= valStart) return null;
  return isSentinelRedactedValue(str.slice(valStart, cookieEnd)) ? null : cookieEnd;
}

function scanCliCookieArg(str, pos, tracker) {
  let p = pos;
  const n = str.length;
  while (p < n) {
    const runEnd = scanCliCookieRun(str, p);
    if (runEnd > p) {
      p = runEnd;
      if (p < n && str.charCodeAt(p - 1) === 61) {
        const quoted = scanQuotedAt(str, p, tracker);
        if (quoted && quoted.nextPos > p) {
          p = quoted.nextPos;
        }
      }
      if (p < n && str.charCodeAt(p - 1) === 59) {
        const afterSp = skipCliArgSpaces(str, p);
        if (afterSp > p && isCookieOrQuotedCookiePairAt(str, afterSp, tracker)) {
          p = afterSp;
        }
      }
      continue;
    }
    const quoted = scanQuotedAt(str, p, tracker);
    if (!quoted || quoted.nextPos <= p) break;
    p = quoted.nextPos;
  }
  return p;
}

function isCookieOrQuotedCookiePairAt(str, pos, tracker) {
  if (isCookiePairStartAt(str, pos)) return true;
  const q = scanQuotedAt(str, pos, tracker);
  return Boolean(q && q.contentEnd > q.contentStart && isCookiePairStartAt(str, q.contentStart));
}

function isCookiePairStartAt(str, pos) {
  const n = str.length;
  if (pos >= n || str.startsWith(REDACTED_MARKER, pos)) return false;
  const first = str.charCodeAt(pos);
  if (first === 45 || !isAsciiWordOrHyphenChar(first)) return false;
  let p = pos + 1;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (ch === 61) {
      return p + 1 < n;
    }
    if (!isAsciiWordOrHyphenChar(ch) && ch !== 46) return false;
    p += 1;
  }
  return false;
}

function scanCliCookieRun(str, pos) {
  let p = pos;
  while (p < str.length && isCliCookieTokenChar(str.charCodeAt(p))) {
    p += 1;
  }
  return p;
}

function isCliCookieTokenChar(code) {
  return isTokenChar(code) || code === 59;
}

function scanAuthSchemeValue(str, valStart, { isAuthHeader = false, tracker = null } = {}) {
  const schemeInfo = readSchemeWord(str, valStart);
  if (!schemeInfo) return null;
  const afterSpaces = skipEscapedOrHorizontalSpaces(str, schemeInfo.end);
  if (afterSpaces === schemeInfo.end) return null;
  if (PARAM_LIST_AUTH_SCHEMES.has(schemeInfo.wordLower)) {
    return scanParamListAuthValue(str, afterSpaces, tracker);
  }
  if (SINGLE_TOKEN_AUTH_SCHEMES.has(schemeInfo.wordLower)) {
    return scanSingleTokenAuthCredential(str, afterSpaces, tracker);
  }
  return isAuthHeader ? scanCustomAuthCredentials(str, afterSpaces, tracker) : null;
}

function scanSingleTokenAuthCredential(str, afterSpaces, tracker) {
  if (str.startsWith(REDACTED_MARKER, afterSpaces)) return -1;
  const schemeQuoted = scanQuotedAt(str, afterSpaces, tracker);
  if (schemeQuoted) {
    if (schemeQuoted.contentEnd <= schemeQuoted.contentStart) return null;
    if (isSentinelRedactedValue(str.slice(schemeQuoted.contentStart, schemeQuoted.contentEnd))) return -1;
    return schemeQuoted.nextPos;
  }
  const tokEnd = scanTokenRun(str, afterSpaces);
  if (tokEnd <= afterSpaces) return null;
  if (isSentinelRedactedValue(str.slice(afterSpaces, tokEnd))) return -1;
  return tokEnd;
}

function scanCustomAuthCredentials(str, afterSpaces, tracker) {
  if (str.startsWith(REDACTED_MARKER, afterSpaces)) return -1;
  let p = afterSpaces;
  let lastEnd = -1;

  while (p < str.length) {
    const partEnd = scanNextCustomAuthPart(str, p, tracker);
    if (partEnd < 0) break;
    lastEnd = partEnd;
    const step = resolveCustomAuthNextStep(str, p, partEnd, tracker);
    if (step.done) return step.end;
    p = step.nextPos;
  }
  return lastEnd > afterSpaces ? lastEnd : null;
}

function resolveCustomAuthNextStep(str, p, partEnd, tracker) {
  const nextNonSpace = skipHorizontalSpaces(str, partEnd);
  const nextCh = nextNonSpace < str.length ? str.charCodeAt(nextNonSpace) : 0;
  if (isCustomAuthParamListStart(str, p, str.slice(p, partEnd), nextCh)) {
    const paramEnd = scanParamListAuthValue(str, p, tracker);
    return { done: true, end: paramEnd !== null ? Math.max(paramEnd, partEnd) : partEnd };
  }
  if (nextCh === 44) {
    return { done: false, nextPos: skipHorizontalSpaces(str, nextNonSpace + 1) };
  }
  if (nextNonSpace === partEnd) {
    return { done: true, end: partEnd };
  }
  return { done: false, nextPos: nextNonSpace };
}

function isCustomAuthParamListStart(str, partStart, rawPart, nextCh) {
  const leadCh = str.charCodeAt(partStart);
  if (isQuoteCode(leadCh) || leadCh === 92) return false;
  if (nextCh === 61) return true;
  if (rawPart.indexOf('=') === -1) return false;
  return nextCh === 44 || isQuoteCode(nextCh) || nextCh === 92;
}

function scanNextCustomAuthPart(str, p, tracker) {
  if (isCustomAuthStopBoundary(str, p)) return -1;
  const quoted = scanQuotedAt(str, p, tracker);
  if (quoted) {
    return quoted.contentEnd > quoted.contentStart ? quoted.nextPos : -1;
  }
  const ch = str.charCodeAt(p);
  if (isQuoteCode(ch) || ch === 92) return -1;
  const tokEnd = scanTokenRun(str, p);
  if (tokEnd === p) return -1;
  if (isNextFieldBoundaryToken(str.slice(p, tokEnd))) return -1;
  return tokEnd;
}

function isNextFieldBoundaryToken(rawTok) {
  const token = String(rawTok || '');
  if (!token) return false;
  if (testRegexSafe(CLI_OPTION_TOKEN_RE, token)) return true;
  if (testRegexSafe(/:$|:\/\//, token)) return true;
  return CUSTOM_AUTH_PROSE_STOP_WORDS.has(token.toLowerCase());
}

function isCustomAuthStopBoundary(str, p) {
  if (p >= str.length || str.startsWith(REDACTED_MARKER, p)) return true;
  const ch = str.charCodeAt(p);
  if (ch === 10 || ch === 13 || ch === 125 || ch === 59) return true;
  if (ch === 124 && p > 0 && str.charCodeAt(p - 1) === 32) return true;
  if (ch === 92) {
    const bs = countBackslashes(str, p);
    const afterBs = p + bs;
    const q = afterBs < str.length ? str.charCodeAt(afterBs) : 0;
    return isEscapedLineBreakAt(str, afterBs, bs, q);
  }
  return false;
}

function scanTokenRun(str, pos) {
  let p = pos;
  while (p < str.length && isTokenChar(str.charCodeAt(p))) {
    p += 1;
  }
  return p;
}

function scanQuotedAt(str, pos, tracker = null) {
  const n = str.length;
  const valBs = countBackslashes(str, pos);
  const quotePos = pos + valBs;
  const quoteCode = quotePos < n ? str.charCodeAt(quotePos) : 0;
  if (quoteCode !== 34 && quoteCode !== 39) return null;
  if (isLikelyClosingQuote(str, quotePos, quoteCode, valBs, tracker)) return null;
  const contentStart = quotePos + 1;
  const outerQuoteCode = valBs === 0 && tracker ? tracker.depths.get(0) || 0 : 0;
  const { contentEnd, nextPos } = scanEscapedQuotedValue(str, contentStart, quoteCode, valBs, outerQuoteCode);
  return { contentStart, contentEnd, nextPos };
}

function scanParamListAuthValue(str, startPos, tracker = null) {
  const n = str.length;
  let p = startPos;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (isParamListStopChar(ch)) break;
    if (ch === 32 || ch === 9) {
      const afterWs = skipHorizontalSpaces(str, p + 1);
      if (afterWs >= n) {
        p = afterWs;
        break;
      }
      if (p > startPos) {
        if (str.charCodeAt(afterWs) === 124) {
          return p;
        }
        const tokEnd = scanTokenRun(str, afterWs);
        if (tokEnd > afterWs && isNextFieldBoundaryToken(str.slice(afterWs, tokEnd))) {
          break;
        }
        p = tokEnd > afterWs ? tokEnd : afterWs;
        continue;
      }
      p = afterWs;
      continue;
    }
    const next = stepParamListQuote(str, p, startPos, tracker);
    if (next < 0) break;
    p = next;
  }
  p = trimTrailingHorizontalSpaces(str, startPos, p);
  return p > startPos ? p : null;
}

function trimTrailingHorizontalSpaces(str, startPos, endPos) {
  let p = endPos;
  while (p > startPos && (str.charCodeAt(p - 1) === 32 || str.charCodeAt(p - 1) === 9)) {
    p -= 1;
  }
  return p;
}

function isParamListStopChar(ch) {
  return ch === 10 || ch === 13 || ch === 125;
}

function stepParamListQuote(str, p, startPos, tracker) {
  const ch = str.charCodeAt(p);
  if (ch === 92) {
    return stepParamListBackslash(str, p, startPos, tracker);
  }
  if (ch === 34 || ch === 39) {
    if (!isPrecededByEquals(str, p, startPos) || isLikelyClosingQuote(str, p, ch, 0, tracker)) {
      return -1;
    }
    const quoted = scanEscapedQuotedValuePlain(str, p + 1, ch, tracker ? tracker.depths.get(0) || 0 : 0);
    return quoted.nextPos > p + 1 ? quoted.nextPos : -1;
  }
  return p + 1;
}

function stepParamListBackslash(str, p, startPos, tracker) {
  const bs = countBackslashes(str, p);
  const afterBs = p + bs;
  const q = afterBs < str.length ? str.charCodeAt(afterBs) : 0;
  if (isEscapedLineBreakAt(str, afterBs, bs, q)) return -1;
  if (q !== 34 && q !== 39) return afterBs;
  if (!isPrecededByEquals(str, p, startPos) || isLikelyClosingQuote(str, afterBs, q, bs, tracker)) {
    return -1;
  }
  const quoted = scanEscapedQuotedValue(str, afterBs + 1, q, bs, tracker ? tracker.depths.get(0) || 0 : 0);
  return quoted.nextPos > p ? quoted.nextPos : afterBs + 1;
}

function isEscapedLineBreakAt(str, afterBs, bs, q) {
  if ((bs === 1 || bs === 2) && (q === 110 || q === 114)) return true;
  if (bs === 1 && (q === 120 || q === 88)) {
    const hexSlice = str.slice(afterBs, afterBs + 3).toLowerCase();
    return hexSlice === 'x0a' || hexSlice === 'x0d';
  }
  if (bs === 1 && q === 117) {
    const slice = str.slice(afterBs, afterBs + 5).toLowerCase();
    return slice === 'u000a' || slice === 'u000d';
  }
  return false;
}

function isPrecededByEquals(str, pos, minPos) {
  let prev = pos - 1;
  while (prev >= minPos && (str.charCodeAt(prev) === 32 || str.charCodeAt(prev) === 9)) {
    prev -= 1;
  }
  return prev >= minPos && str.charCodeAt(prev) === 61;
}

function readSchemeWord(str, pos) {
  let end = pos;
  while (end < str.length && isAuthSchemeNameChar(str.charCodeAt(end))) {
    end += 1;
  }
  return end > pos ? { wordLower: str.slice(pos, end).toLowerCase(), end } : null;
}

function scanEscapedQuotedValue(str, contentStart, quoteCode, valBs, outerQuoteCode = 0) {
  if (valBs === 0) {
    return scanEscapedQuotedValuePlain(str, contentStart, quoteCode, outerQuoteCode);
  }
  const n = str.length;
  const isPow2 = isPowerOfTwoPositive(valBs + 1);
  const stride = isPow2 ? 2 * (valBs + 1) : 2;
  let p = contentStart;
  while (p < n) {
    const step = stepEscapedQuotedChar(str, p, quoteCode, valBs, isPow2, stride);
    if (step.done) return { contentEnd: step.contentEnd, nextPos: step.nextPos };
    p = step.nextPos;
  }
  return { contentEnd: n, nextPos: n };
}

function stepEscapedQuotedChar(str, p, quoteCode, valBs, isPow2, stride) {
  const ch = str.charCodeAt(p);
  if (ch === 10 || ch === 13 || ch === quoteCode) return { done: true, contentEnd: p, nextPos: p };
  if (ch !== 92) return { done: false, nextPos: p + 1 };
  const runLen = countBackslashes(str, p);
  const afterBs = p + runLen;
  if (afterBs < str.length && str.charCodeAt(afterBs) === quoteCode) {
    return classifyEscapedQuoteRun(runLen, afterBs, valBs, isPow2, stride);
  }
  return { done: false, nextPos: afterBs };
}

function classifyEscapedQuoteRun(runLen, afterBs, valBs, isPow2, stride) {
  if (isPow2) {
    if (runLen === valBs || (runLen > valBs && (runLen - valBs) % stride === 0)) {
      return { done: true, contentEnd: afterBs - valBs, nextPos: afterBs + 1 };
    }
    if (runLen % (valBs + 1) !== valBs) {
      return { done: true, contentEnd: afterBs, nextPos: afterBs };
    }
    return { done: false, nextPos: afterBs + 1 };
  }
  if (runLen < valBs) {
    return { done: true, contentEnd: afterBs, nextPos: afterBs };
  }
  if ((runLen - valBs) % 2 === 0) {
    return { done: true, contentEnd: afterBs - valBs, nextPos: afterBs + 1 };
  }
  return { done: false, nextPos: afterBs + 1 };
}

function isPowerOfTwoPositive(num) {
  let v = num;
  while (v > 1 && v % 2 === 0) {
    v /= 2;
  }
  return v === 1;
}

function scanEscapedQuotedValuePlain(str, contentStart, quoteCode, outerQuoteCode = 0) {
  const n = str.length;
  const oppositeQuote = quoteCode === 39 ? 34 : 39;
  let p = contentStart;
  while (p < n) {
    const step = stepPlainQuotedChar(str, p, quoteCode, oppositeQuote, outerQuoteCode);
    if (step.done) return { contentEnd: step.contentEnd, nextPos: step.nextPos };
    p = step.nextPos;
  }
  return { contentEnd: n, nextPos: n };
}

function stepPlainQuotedChar(str, p, quoteCode, oppositeQuote, outerQuoteCode) {
  const ch = str.charCodeAt(p);
  if (ch === 10 || ch === 13) return { done: true, contentEnd: p, nextPos: p };
  if (outerQuoteCode === oppositeQuote && ch === oppositeQuote && isOuterStructuralDelimiterAfter(str, p + 1)) {
    return { done: true, contentEnd: p, nextPos: p };
  }
  if (ch === 92) {
    const next = p + 1 < str.length ? str.charCodeAt(p + 1) : 0;
    return { done: false, nextPos: p + (next !== 0 && next !== 10 && next !== 13 ? 2 : 1) };
  }
  if (ch === quoteCode) return { done: true, contentEnd: p, nextPos: p + 1 };
  return { done: false, nextPos: p + 1 };
}

function countBackslashes(str, pos) {
  let p = pos;
  while (p < str.length && str.charCodeAt(p) === 92) {
    p += 1;
  }
  return p - pos;
}

function isLikelyClosingQuote(str, quotePos, quoteCode, valBs, tracker) {
  if (quotePos + 1 >= str.length) return true;
  const nextCh = str.charCodeAt(quotePos + 1);
  if (nextCh === 10 || nextCh === 13) return true;
  if (!tracker) return isOuterStructuralDelimiterAfter(str, quotePos + 1);
  const depthBs = resolveEffectiveQuoteDepth(valBs);
  if ((tracker.depths.get(depthBs) || 0) === quoteCode) {
    return !isNestedSameQuoteOpen(tracker, str, quotePos, quoteCode, valBs, depthBs);
  }
  const outerD0 = tracker.depths.get(0) || 0;
  return Boolean(valBs > 0 && outerD0 !== 0 && nextCh === outerD0 && isClosingQuoteLookahead(str, quotePos + 2));
}

function advanceQuoteTracker(tracker, str, quotePos, quoteCode, bsRun) {
  const depthBs = resolveEffectiveQuoteDepth(bsRun);
  if (depthBs > 0 && !tracker.depths.get(0)) return;
  const current = tracker.depths.get(depthBs) || 0;
  if (current === 0) {
    if (canOpenQuoteAt(str, quotePos, quoteCode, bsRun, tracker, depthBs)) {
      tracker.depths.set(depthBs, quoteCode);
      tracker.counts.set(depthBs, 1);
    }
    return;
  }
  if (current !== quoteCode) return;
  if (isNestedSameQuoteOpen(tracker, str, quotePos, quoteCode, bsRun, depthBs)) {
    tracker.counts.set(depthBs, (tracker.counts.get(depthBs) || 1) + 1);
    return;
  }
  const remaining = (tracker.counts.get(depthBs) || 1) - 1;
  if (remaining > 0) {
    tracker.counts.set(depthBs, remaining);
    return;
  }
  tracker.depths.delete(depthBs);
  tracker.counts.delete(depthBs);
  clearDeeperQuotes(tracker, depthBs);
}

function isNestedSameQuoteOpen(tracker, str, quotePos, quoteCode, bsRun, depthBs) {
  const openStart = quotePos - bsRun;
  if (openStart <= 0 || !QUOTE_OPEN_CONTEXT_CODES.has(str.charCodeAt(openStart - 1))) return false;
  if (!isValidNestedQuoteContentStart(str, quotePos + 1)) return false;
  const entry = getLineQuoteEntry(tracker, str, quoteCode, depthBs);
  while (entry.cursor < entry.items.length && entry.items[entry.cursor] < quotePos) {
    entry.cursor += 1;
  }
  if (entry.cursor >= entry.items.length || entry.items[entry.cursor] !== quotePos) {
    return false;
  }
  return (
    entry.cursor + 2 < entry.items.length &&
    isClosingOrAdjacentOuterQuote(str, entry.items[entry.cursor + 1], quoteCode)
  );
}

function isClosingOrAdjacentOuterQuote(str, closePos, quoteCode) {
  if (isClosingQuoteLookahead(str, closePos + 1)) return true;
  return (
    closePos + 1 < str.length &&
    str.charCodeAt(closePos + 1) === quoteCode &&
    isClosingQuoteLookahead(str, closePos + 2)
  );
}

function isValidNestedQuoteContentStart(str, pos) {
  if (pos >= str.length) return false;
  const ch = str.charCodeAt(pos);
  if (ch <= 32 || NESTED_QUOTE_REJECT_NEXT_CODES.has(ch)) return false;
  if (ch === 58) {
    const afterColon = pos + 1 < str.length ? str.charCodeAt(pos + 1) : 0;
    return afterColon > 32 && !isQuoteCode(afterColon);
  }
  return true;
}

function getLineQuoteEntry(tracker, str, quoteCode, depthBs) {
  const key = `${quoteCode}:${depthBs}`;
  let entry = tracker.lineQuotes.get(key);
  if (!entry) {
    entry = buildLineQuoteEntry(str, tracker.lineStart, quoteCode, depthBs);
    tracker.lineQuotes.set(key, entry);
  }
  return entry;
}

function buildLineQuoteEntry(str, lineStart, quoteCode, depthBs) {
  const items = [];
  let p = lineStart;
  let bs = 0;
  while (p < str.length) {
    const ch = str.charCodeAt(p);
    if (ch === 10 || ch === 13) break;
    if (ch === 92) {
      bs += 1;
      p += 1;
      continue;
    }
    if (ch === quoteCode && resolveEffectiveQuoteDepth(bs) === depthBs) {
      items.push(p);
    }
    bs = 0;
    p += 1;
  }
  return { items, cursor: 0 };
}

function resolveEffectiveQuoteDepth(bsRun) {
  let base = 1;
  while ((bsRun + 1) % (base * 2) === 0) {
    base *= 2;
  }
  return base - 1;
}

function clearDeeperQuotes(tracker, minBs) {
  for (const key of Array.from(tracker.depths.keys())) {
    if (key > minBs) {
      tracker.depths.delete(key);
      tracker.counts.delete(key);
    }
  }
}

function resetQuoteTracker(tracker, nextLineStart = 0) {
  tracker.depths.clear();
  tracker.counts.clear();
  tracker.lineStart = nextLineStart;
  tracker.lineQuotes.clear();
}

function createQuoteTracker() {
  return {
    depths: new Map(),
    counts: new Map(),
    lineStart: 0,
    lineQuotes: new Map(),
  };
}

function canOpenQuoteAt(str, quotePos, quoteCode, bsRun = 0, tracker = null, depthBs = 0) {
  if (quoteCode === 39 && isContractionApostrophe(str, quotePos)) return false;
  const openStart = quotePos - bsRun;
  if (openStart <= 0) return true;
  const prev = str.charCodeAt(openStart - 1);
  if ((prev === 32 || prev === 9) && (quotePos + 1 >= str.length || str.charCodeAt(quotePos + 1) <= 32)) {
    return !hasOddRemainingLineQuotes(tracker, str, quotePos, quoteCode, depthBs);
  }
  if (QUOTE_OPEN_CONTEXT_CODES.has(prev)) {
    return true;
  }
  if (isOuterStructuralDelimiterAfter(str, quotePos + 1)) return false;
  return !(isAsciiWordOrHyphenChar(prev) && isClosingQuoteLookahead(str, quotePos + 1));
}

function hasOddRemainingLineQuotes(tracker, str, quotePos, quoteCode, depthBs) {
  if (!tracker) return true;
  const entry = getLineQuoteEntry(tracker, str, quoteCode, depthBs);
  while (entry.cursor < entry.items.length && entry.items[entry.cursor] < quotePos) {
    entry.cursor += 1;
  }
  if (entry.cursor >= entry.items.length || entry.items[entry.cursor] !== quotePos) {
    return true;
  }
  return (entry.items.length - entry.cursor) % 2 === 1;
}

function isContractionApostrophe(str, pos) {
  return pos > 0 && pos + 1 < str.length && isAsciiLetter(str.charCodeAt(pos - 1)) && isAsciiLetter(str.charCodeAt(pos + 1));
}

function isClosingQuoteLookahead(str, pos) {
  if (pos >= str.length) return true;
  const ch = str.charCodeAt(pos);
  if (CLOSING_LOOKAHEAD_CODES.has(ch)) return true;
  return ch === 92 && pos + 1 < str.length && JSON_ESCAPE_WHITESPACE_CODES.has(str.charCodeAt(pos + 1));
}

function isOuterStructuralDelimiterAfter(str, pos) {
  const p = skipHorizontalSpaces(str, pos);
  if (p >= str.length) return true;
  const ch = str.charCodeAt(p);
  return ch === 44 || ch === 125 || ch === 93 || ch === 41 || ch === 58 || ch === 59 || ch === 10 || ch === 13;
}

function redactSecretUrlParamsLinear(str) {
  if (str.indexOf('=') === -1 && str.indexOf('%') === -1) return str;
  const n = str.length;
  let out = '';
  let lastCopied = 0;
  const state = { bsRun: 0 };
  const tracker = createQuoteTracker();
  let i = 0;

  while (i < n) {
    const step = tryMatchUrlParamAt(str, i, tracker);
    if (step.hit) {
      if (!isSentinelRedactedValue(str.slice(step.valStart, step.valEnd))) {
        out += str.slice(lastCopied, step.valStart) + REDACTED_MARKER;
        lastCopied = step.valEnd;
      }
      state.bsRun = 0;
      i = step.nextPos;
      continue;
    }
    const nextPos = Math.max(step.nextPos, i + 1);
    advanceQuoteTrackerRange(tracker, state, str, i, nextPos);
    i = nextPos;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
}

function tryMatchUrlParamAt(str, i, tracker) {
  const sepLen = getUrlParamDelimiterLength(str, i);
  if (sepLen > 0) {
    const keyStart = i + sepLen;
    const head = scanUrlParamKeyAndEquals(str, keyStart);
    return head.matched ? matchSecretUrlParamValue(str, head, tracker) : { hit: false, nextPos: Math.max(head.keyEnd, keyStart) };
  }
  if (!isUrlParamKeyChar(str.charCodeAt(i)) || !isFormParamStartBoundary(str, i)) {
    return { hit: false, nextPos: i + 1 };
  }
  const head = scanUrlParamKeyAndEquals(str, i);
  if (!head.matched) {
    return { hit: false, nextPos: Math.max(head.keyEnd, i + 1) };
  }
  if (head.eqLen > 1 || hasFormKeySpecialChar(head.rawKey)) {
    return matchSecretUrlParamValue(str, head, tracker);
  }
  return { hit: false, nextPos: Math.max(head.eqEnd, i + 1) };
}

function matchSecretUrlParamValue(str, head, tracker) {
  if (!isSecretCompositeParamKey(head.rawKey)) {
    return { hit: false, nextPos: head.eqEnd };
  }
  const { valStart, valEnd, nextPos } = scanUrlParamValueRange(str, head.eqEnd, tracker);
  return valEnd > valStart ? { hit: true, valStart, valEnd, nextPos } : { hit: false, nextPos: Math.max(nextPos, head.eqEnd) };
}

function scanUrlParamValueRange(str, eqEnd, tracker = null) {
  const n = str.length;
  const valStart = skipHorizontalSpaces(str, eqEnd);
  const quoted = scanQuotedAt(str, valStart, tracker);
  if (quoted) {
    return { valStart: quoted.contentStart, valEnd: quoted.contentEnd, nextPos: quoted.nextPos };
  }
  let valEnd = valStart;
  while (valEnd < n && !isUrlParamValueStop(str, valEnd)) {
    valEnd += 1;
  }
  return { valStart, valEnd, nextPos: valEnd };
}

function scanUrlParamKeyAndEquals(str, rawStart) {
  const n = str.length;
  const keyStart = skipHorizontalSpaces(str, rawStart);
  let keyEnd = keyStart;
  let bracketDepth = 0;
  while (keyEnd < n) {
    const { step, nextDepth } = stepUrlParamKeyChar(str, keyEnd, bracketDepth);
    if (step === 0) break;
    bracketDepth = nextDepth;
    keyEnd += step;
  }
  if (keyEnd === keyStart || keyEnd >= n) {
    return { matched: false, keyEnd };
  }
  const eqPos = skipHorizontalSpaces(str, keyEnd);
  const eqLen = eqPos < n ? getUrlParamEqualsLength(str, eqPos) : 0;
  if (eqLen === 0) {
    return { matched: false, keyEnd };
  }
  return {
    matched: true,
    rawKey: keyEnd - keyStart >= 3 ? str.slice(keyStart, keyEnd) : '',
    keyEnd,
    eqLen,
    eqEnd: eqPos + eqLen,
  };
}

function stepUrlParamKeyChar(str, pos, bracketDepth) {
  const ch = str.charCodeAt(pos);
  if (ch === 91) return { step: 1, nextDepth: bracketDepth + 1 };
  if (ch === 93) return { step: 1, nextDepth: Math.max(0, bracketDepth - 1) };
  if (bracketDepth > 0) {
    const innerStep = stepBracketInnerChar(str, pos, 0, 0);
    if (innerStep > 0) return { step: innerStep, nextDepth: bracketDepth };
  }
  return isUrlParamKeyStop(str, pos) ? { step: 0, nextDepth: bracketDepth } : { step: 1, nextDepth: bracketDepth };
}

function stepBracketInnerChar(str, pos, outerQuoteCode, openBs) {
  const ch = str.charCodeAt(pos);
  if (ch === 32 || ch === 9) return 1;
  if (isQuoteCode(ch) && ch !== outerQuoteCode) return 1;
  if (ch !== 92) return 0;
  const run = countBackslashes(str, pos);
  const afterBs = pos + run;
  const q = afterBs < str.length ? str.charCodeAt(afterBs) : 0;
  if (!isQuoteCode(q)) return 0;
  return outerQuoteCode === 0 || q !== outerQuoteCode || run > openBs ? run + 1 : 0;
}

function skipJsonSpaces(str, pos) {
  let p = pos;
  while (p < str.length) {
    const ch = str.charCodeAt(p);
    if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13) break;
    p += 1;
  }
  return p;
}

function skipCliArgSpaces(str, pos) {
  let p = pos;
  const n = str.length;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      p += 1;
      continue;
    }
    const escLen = getEscapedCliSpaceLength(str, p);
    if (escLen > 0) {
      p += escLen;
      continue;
    }
    break;
  }
  return p;
}

function skipEscapedOrHorizontalSpaces(str, pos) {
  let p = pos;
  const n = str.length;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (ch === 32 || ch === 9) {
      p += 1;
      continue;
    }
    const escLen = getEscapedCliSpaceLength(str, p);
    if (escLen > 0) {
      p += escLen;
      continue;
    }
    break;
  }
  return p;
}

function getEscapedCliSpaceLength(str, pos) {
  const n = str.length;
  if (pos + 1 >= n || str.charCodeAt(pos) !== 92) return 0;
  const bs = countBackslashesBounded(str, pos, 5);
  if (bs < 1 || bs > 4) return 0;
  const escPos = pos + bs;
  if (escPos >= n) return 0;
  const next = str.charCodeAt(escPos);
  if (next === 10 || next === 13 || JSON_ESCAPE_WHITESPACE_CODES.has(next)) {
    return bs + 1;
  }
  if (escPos + 3 <= n && HEX_ESC_WHITESPACE_SET.has(str.slice(escPos, escPos + 3).toLowerCase())) {
    return bs + 3;
  }
  if (escPos + 5 <= n && UNICODE_ESC_WHITESPACE_SET.has(str.slice(escPos, escPos + 5).toLowerCase())) {
    return bs + 5;
  }
  return 0;
}

function skipHorizontalSpaces(str, pos) {
  let p = pos;
  while (p < str.length) {
    const ch = str.charCodeAt(p);
    if (ch !== 32 && ch !== 9) break;
    p += 1;
  }
  return p;
}

function isFormParamStartBoundary(str, pos) {
  if (pos === 0) return true;
  const prev = str.charCodeAt(pos - 1);
  if (FORM_PARAM_BOUNDARY_CODES.has(prev)) return true;
  return isEscapedWhitespaceBefore(str, pos, prev) || isPercentEncodedWhitespaceBefore(str, pos);
}

function isPercentEncodedWhitespaceBefore(str, pos) {
  if (pos < 3) return false;
  const hexPos = pos - 2;
  if (!isPercentWhitespaceHexAt(str, hexPos)) return false;
  let pctIdx = hexPos - 1;
  for (let lvl = 0; lvl < 3 && pctIdx >= 2; lvl += 1) {
    if (!isHexPairAt(str, pctIdx - 1, 50, 53, 53)) break;
    pctIdx -= 2;
  }
  return pctIdx >= 0 && str.charCodeAt(pctIdx) === 37;
}

function isPercentWhitespaceHexAt(str, hexPos) {
  return (
    isHexPairAt(str, hexPos, 48, 57, 57) || // 09 (\t)
    isHexPairAt(str, hexPos, 48, 65, 97) || // 0A (\n)
    isHexPairAt(str, hexPos, 48, 68, 100) || // 0D (\r)
    isHexPairAt(str, hexPos, 50, 48, 48) // 20 (space)
  );
}

function isEscapedWhitespaceBefore(str, pos, prev) {
  if (pos >= 2 && str.charCodeAt(pos - 2) === 92 && JSON_ESCAPE_WHITESPACE_CODES.has(prev)) {
    return true;
  }
  if (pos >= 4 && str.charCodeAt(pos - 4) === 92 && HEX_ESC_WHITESPACE_SET.has(str.slice(pos - 3, pos).toLowerCase())) {
    return true;
  }
  return (
    pos >= 6 &&
    str.charCodeAt(pos - 6) === 92 &&
    UNICODE_ESC_WHITESPACE_SET.has(str.slice(pos - 5, pos).toLowerCase())
  );
}

function hasFormKeySpecialChar(rawKey) {
  for (let i = 0; i < rawKey.length; i += 1) {
    const ch = rawKey.charCodeAt(i);
    if (ch === 37 || ch === 91 || ch === 93 || ch === 46 || ch === 43) return true;
  }
  return false;
}

function isUrlParamKeyStop(str, pos) {
  const ch = str.charCodeAt(pos);
  if (!isUrlParamKeyChar(ch)) return true;
  return ch === 37 && (getUrlParamDelimiterLength(str, pos) > 0 || getUrlParamEqualsLength(str, pos) > 0);
}

function isUrlParamValueStop(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch <= 32 || URL_PARAM_STOP_CODES.has(ch)) return true;
  return ch === 37 && getUrlParamDelimiterLength(str, pos) > 0;
}

function hasForbiddenSecretUrlParam(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  const first = findFirstUrlParamDelimiter(rawUrl);
  if (!first) return false;

  const n = rawUrl.length;
  let pos = first.pos + first.sepLen;
  while (pos < n) {
    const { end, sepLen } = findNextUrlParamDelimiter(rawUrl, pos);
    const rawKey = end > pos ? extractParamRawKey(rawUrl, pos, end) : null;
    if (rawKey && isSecretCompositeParamKey(rawKey)) {
      return true;
    }
    if (sepLen === 0) break;
    pos = end + sepLen;
  }
  return false;
}

function extractParamRawKey(str, segStart, segEnd) {
  for (let i = segStart; i < segEnd; i += 1) {
    if (getUrlParamEqualsLength(str, i) > 0) {
      return i - segStart >= 3 ? str.slice(segStart, i) : null;
    }
  }
  return null;
}

function findNextUrlParamDelimiter(str, fromPos) {
  const n = str.length;
  for (let i = fromPos; i < n; i += 1) {
    const sepLen = getUrlParamDelimiterLength(str, i);
    if (sepLen > 0) return { end: i, sepLen };
  }
  return { end: n, sepLen: 0 };
}

function findFirstUrlParamDelimiter(rawUrl) {
  const n = rawUrl.length;
  for (let i = 0; i < n; i += 1) {
    const len = getUrlParamDelimiterLength(rawUrl, i);
    if (len > 0) return { pos: i, sepLen: len };
  }
  return null;
}

function redactUrlUserinfoLinear(str) {
  if (str.indexOf(':') === -1 && str.indexOf('%') === -1 && str.indexOf('\\') === -1) return str;
  const n = str.length;
  let out = '';
  let lastCopied = 0;
  const state = { bsRun: 0 };
  const tracker = createQuoteTracker();
  let i = 0;

  while (i < n) {
    const ch = str.charCodeAt(i);
    if (ch === 92 && state.bsRun === 0) {
      const escHit = matchUrlUserinfoAt(str, i, ch, tracker.depths.get(0) || 0);
      if (escHit) {
        if (escHit.lastAt > escHit.authStart && !isSentinelRedactedValue(str.slice(escHit.authStart, escHit.lastAt))) {
          out += str.slice(lastCopied, escHit.authStart) + REDACTED_MARKER;
          lastCopied = escHit.lastAt;
        }
        const syncFrom = escHit.lastAt > escHit.authStart ? escHit.lastAt : i + 1;
        advanceQuoteTrackerRange(tracker, state, str, syncFrom, escHit.targetPos);
        i = escHit.targetPos;
        continue;
      }
    }
    if (stepScannerTrackerControl(str, i, ch, tracker, state)) {
      i += 1;
      continue;
    }
    const hit = matchUrlUserinfoAt(str, i, ch, tracker.depths.get(0) || 0);
    if (!hit) {
      i += 1;
      continue;
    }
    if (hit.lastAt > hit.authStart && !isSentinelRedactedValue(str.slice(hit.authStart, hit.lastAt))) {
      out += str.slice(lastCopied, hit.authStart) + REDACTED_MARKER;
      lastCopied = hit.lastAt;
    }
    const syncFrom = hit.lastAt > hit.authStart ? hit.lastAt : i + 1;
    advanceQuoteTrackerRange(tracker, state, str, syncFrom, hit.targetPos);
    i = hit.targetPos;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
}

function matchUrlUserinfoAt(str, i, ch, enclosingQuote) {
  if (ch !== 58 && ch !== 37 && ch !== 92) return null;
  const sep = matchUrlSchemeSeparator(str, i);
  if (!sep || !hasValidUrlSchemeBefore(str, i)) return null;
  const authStart = i + sep.sepLen;
  const { lastAt, nextPos } = sep.encodedLevel > 0
    ? scanEncodedAuthorityUserinfo(str, authStart, sep.encodedLevel, enclosingQuote)
    : scanPlainAuthorityUserinfo(str, authStart, enclosingQuote);
  return { authStart, lastAt, targetPos: Math.max(nextPos, authStart) };
}

function advanceQuoteTrackerRange(tracker, state, str, fromPos, toPos) {
  for (let p = fromPos; p < toPos; p += 1) {
    stepScannerTrackerControl(str, p, str.charCodeAt(p), tracker, state);
  }
}

function stepScannerTrackerControl(str, i, ch, tracker, state) {
  if (stepScannerLineAndBackslash(ch, tracker, state, i)) return true;
  if (isQuoteCode(ch)) {
    advanceQuoteTracker(tracker, str, i, ch, state.bsRun);
    state.bsRun = 0;
    return true;
  }
  state.bsRun = 0;
  return false;
}

function scanEncodedAuthorityUserinfo(str, authStart, encodedLevel, enclosingQuote) {
  const n = str.length;
  const ctx = createAuthorityScanState();
  let p = authStart;
  while (p < n) {
    const step = stepEncodedAuthorityAt(ctx, str, p, encodedLevel, enclosingQuote);
    if (step === 0) break;
    p += step;
  }
  return { lastAt: shouldAcceptAuthorityUserinfo(str, authStart, ctx) ? ctx.lastAt : -1, nextPos: p };
}

function stepEncodedAuthorityAt(ctx, str, p, encodedLevel, enclosingQuote) {
  const ch = str.charCodeAt(p);
  if (ch !== 37) {
    if (ch === 38 || ch === 59 || ch === 44) return 0;
    return recordAuthorityToken(ctx, str, p, p + 1, ch, enclosingQuote) ? 0 : 1;
  }
  const dec = decodeEncodedAuthorityPercent(str, p, encodedLevel);
  if (dec.kind === AUTHORITY_DECODE_KIND.STOP) return 0;
  if (
    dec.kind === AUTHORITY_DECODE_KIND.TOKEN &&
    recordAuthorityToken(ctx, str, p, p + dec.step, dec.code, enclosingQuote)
  ) {
    return 0;
  }
  return dec.step;
}

function decodeEncodedAuthorityPercent(str, p, encodedLevel) {
  const unit = decodePercentUnitAt(str, p, Math.max(MAX_PERCENT_ENCODE_DEPTH, encodedLevel + 2));
  if (!unit) return { kind: AUTHORITY_DECODE_KIND.OPAQUE, step: 1, code: 0 };
  if (unit.depth > encodedLevel) {
    if (unit.byte === 64 || unit.byte === 58) {
      return { kind: AUTHORITY_DECODE_KIND.TOKEN, step: unit.step, code: unit.byte };
    }
    if (unit.byte <= 32) {
      return { kind: AUTHORITY_DECODE_KIND.STOP, step: 0, code: 0 };
    }
    return { kind: AUTHORITY_DECODE_KIND.OPAQUE, step: unit.step, code: 0 };
  }
  if (unit.depth === encodedLevel) {
    return { kind: AUTHORITY_DECODE_KIND.TOKEN, step: unit.step, code: unit.byte };
  }
  if (unit.byte <= 32 || URL_AUTHORITY_HARD_STOP_CODES.has(unit.byte) || URL_USERINFO_SUBDELIM_CODES.has(unit.byte)) {
    return { kind: AUTHORITY_DECODE_KIND.STOP, step: 0, code: 0 };
  }
  return unit.byte === 64 || unit.byte === 58
    ? { kind: AUTHORITY_DECODE_KIND.TOKEN, step: unit.step, code: unit.byte }
    : { kind: AUTHORITY_DECODE_KIND.OPAQUE, step: 1, code: 0 };
}

function countPercent25Prefix(str, pos, maxCount) {
  let count = 0;
  let p = pos + 1;
  while (count < maxCount && isHexPairAt(str, p, 50, 53, 53)) {
    count += 1;
    p += 2;
  }
  return count;
}

function scanPlainAuthorityUserinfo(str, authStart, enclosingQuote) {
  const n = str.length;
  const ctx = createAuthorityScanState();
  let p = authStart;
  while (p < n) {
    const step = stepPlainAuthorityAt(ctx, str, p, enclosingQuote);
    if (step === 0) break;
    p += step;
  }
  return { lastAt: shouldAcceptAuthorityUserinfo(str, authStart, ctx) ? ctx.lastAt : -1, nextPos: p };
}

function stepPlainAuthorityAt(ctx, str, p, enclosingQuote) {
  const ch = str.charCodeAt(p);
  if (ch === 92) {
    const atLen = matchJsonOrHexCodeAt(str, p, JSON_HEX_AT_X, JSON_HEX_AT_U);
    if (atLen > 0) {
      return recordAuthorityToken(ctx, str, p, p + atLen, 64, enclosingQuote) ? 0 : atLen;
    }
    const colonLen = matchJsonOrHexColonAt(str, p);
    if (colonLen > 0) {
      return recordAuthorityToken(ctx, str, p, p + colonLen, 58, enclosingQuote) ? 0 : colonLen;
    }
    return 0;
  }
  if (ch !== 37) {
    return recordAuthorityToken(ctx, str, p, p + 1, ch, enclosingQuote) ? 0 : 1;
  }
  const dec = decodePlainAuthorityPercent(str, p, ctx);
  if (dec.kind === AUTHORITY_DECODE_KIND.STOP) return 0;
  if (
    dec.kind === AUTHORITY_DECODE_KIND.TOKEN &&
    recordAuthorityToken(ctx, str, p, p + dec.step, dec.code, enclosingQuote)
  ) {
    return 0;
  }
  return dec.step;
}

function decodePlainAuthorityPercent(str, p, ctx) {
  const unit = decodePercentUnitAt(str, p, MAX_PERCENT_ENCODE_DEPTH);
  if (!unit) return { kind: AUTHORITY_DECODE_KIND.OPAQUE, step: 1, code: 0 };
  if (unit.byte === 64 || unit.byte === 58) {
    return { kind: AUTHORITY_DECODE_KIND.TOKEN, step: unit.step, code: unit.byte };
  }
  if (unit.byte <= 32) {
    return { kind: AUTHORITY_DECODE_KIND.STOP, step: 0, code: 0 };
  }
  if (isUrlPathStopCode(unit.byte) && ctx.lastAt >= 0) {
    return { kind: AUTHORITY_DECODE_KIND.TOKEN, step: unit.step, code: unit.byte };
  }
  return { kind: AUTHORITY_DECODE_KIND.OPAQUE, step: unit.step, code: 0 };
}

function decodePercentUnitAt(str, p, maxPct25) {
  const pct25Count = countPercent25Prefix(str, p, maxPct25);
  const hexPos = p + 1 + pct25Count * 2;
  const byte = decodeHexByteAt(str, hexPos);
  if (byte >= 0) {
    return { byte, step: hexPos + 2 - p, depth: pct25Count + 1 };
  }
  if (pct25Count >= 1) {
    const nib = decodeDoubleEncodedHexNibbles(str, hexPos);
    if (nib) {
      return { byte: nib.byte, step: hexPos + nib.extraStep - p, depth: pct25Count + 2 };
    }
  }
  return null;
}

function decodeDoubleEncodedHexNibbles(str, hexPos) {
  const hi = decodeOneEncodedOrLiteralHexNibble(str, hexPos);
  if (!hi) return null;
  const lo = decodeOneEncodedOrLiteralHexNibble(str, hexPos + hi.step);
  if (!lo || (hi.step === 1 && lo.step === 1)) return null;
  return { byte: hi.val * 16 + lo.val, extraStep: hi.step + lo.step };
}

function decodeOneEncodedOrLiteralHexNibble(str, pos) {
  if (pos >= str.length) return null;
  if (str.charCodeAt(pos) === 37) {
    const asciiCode = decodeHexByteAt(str, pos + 1);
    if (asciiCode < 0) return null;
    const nib = hexDigitValue(asciiCode);
    return nib >= 0 ? { val: nib, step: 3 } : null;
  }
  const nib = hexDigitValue(str.charCodeAt(pos));
  return nib >= 0 ? { val: nib, step: 1 } : null;
}

function shouldAcceptAuthorityUserinfo(str, authStart, ctx) {
  if (ctx.lastAt <= authStart) return false;
  if (ctx.firstSubdelimPos < 0) return true;
  const hasUrlHostContext = ctx.stopKind === AUTHORITY_STOP_KIND.PATH || ctx.hasPortAfterAt;
  if (ctx.firstColonPos < 0 || ctx.firstColonPos > ctx.lastAt) {
    return !isDomainOrLocalhostPrefix(str, authStart, ctx.firstSubdelimPos);
  }
  if (ctx.firstSubdelimPos < ctx.firstColonPos) {
    const looksLikeDomain = isDomainOrLocalhostPrefix(str, authStart, ctx.firstSubdelimPos);
    if (looksLikeDomain && (ctx.firstSubdelimCode === 41 || ctx.hasEqualsBeforeColon || !hasUrlHostContext)) {
      return false;
    }
    return true;
  }
  if (!isValidPortRange(str, ctx.firstColonEnd, ctx.firstSubdelimPos)) return true;
  if (!isDomainOrLocalhostPrefix(str, authStart, ctx.firstColonPos)) return true;
  if (ctx.firstSubdelimCode === 38 && ctx.hasEqualsBetweenSubdelimAndAt) return false;
  return hasUrlHostContext;
}

function recordAuthorityToken(ctx, str, pos, endPos, code, enclosingQuote) {
  if (isUrlPathStopCode(code)) {
    ctx.stopKind = AUTHORITY_STOP_KIND.PATH;
    return true;
  }
  if (code <= 32 || URL_AUTHORITY_HARD_STOP_CODES.has(code)) return true;
  if (code === 64) {
    ctx.lastAt = pos;
    ctx.hasPortAfterAt = false;
    ctx.hasEqualsBetweenSubdelimAndAt = ctx.seenEqualsSinceSubdelim;
    return false;
  }
  if (code === 58) {
    recordAuthorityColon(ctx, str, pos, endPos);
    return false;
  }
  if (code === 61 && ctx.firstSubdelimPos >= 0) {
    ctx.seenEqualsSinceSubdelim = true;
    return false;
  }
  if (!URL_USERINFO_SUBDELIM_CODES.has(code)) return false;
  if (ctx.lastAt >= 0 || (code === 39 && enclosingQuote === 39)) return true;
  if (ctx.firstSubdelimPos < 0) {
    ctx.firstSubdelimPos = pos;
    ctx.firstSubdelimCode = code;
  }
  return false;
}

function recordAuthorityColon(ctx, str, pos, endPos) {
  if (ctx.lastAt < 0 && ctx.firstColonPos < 0) {
    ctx.firstColonPos = pos;
    ctx.firstColonEnd = endPos;
    ctx.hasEqualsBeforeColon = ctx.seenEqualsSinceSubdelim;
  } else if (ctx.lastAt >= 0 && endPos < str.length) {
    const nextDigit = str.charCodeAt(endPos);
    if (nextDigit >= 48 && nextDigit <= 57) {
      ctx.hasPortAfterAt = true;
    }
  }
}

function isUrlPathStopCode(code) {
  return code === 47 || code === 63 || code === 35; // / ? #
}

function createAuthorityScanState() {
  return {
    lastAt: -1,
    firstColonPos: -1,
    firstColonEnd: -1,
    firstSubdelimPos: -1,
    firstSubdelimCode: 0,
    seenEqualsSinceSubdelim: false,
    hasEqualsBeforeColon: false,
    hasEqualsBetweenSubdelimAndAt: false,
    stopKind: AUTHORITY_STOP_KIND.OTHER,
    hasPortAfterAt: false,
  };
}

function isDomainOrLocalhostPrefix(str, start, end) {
  if (end <= start) return false;
  const part = str.slice(start, end).toLowerCase();
  return part === 'localhost' || part.indexOf('.') !== -1;
}

function isValidPortRange(str, start, end) {
  const len = end - start;
  if (len < 1 || len > 5) return false;
  let port = 0;
  for (let i = start; i < end; i += 1) {
    const c = str.charCodeAt(i);
    if (c < 48 || c > 57) return false;
    port = port * 10 + (c - 48);
  }
  return port >= 1 && port <= 65535;
}

function decodeHexByteAt(str, pos) {
  if (pos + 1 >= str.length) return -1;
  const hi = hexDigitValue(str.charCodeAt(pos));
  const lo = hexDigitValue(str.charCodeAt(pos + 1));
  return hi >= 0 && lo >= 0 ? hi * 16 + lo : -1;
}

function isValidHexPairAt(str, pos) {
  return pos + 1 < str.length && hexDigitValue(str.charCodeAt(pos)) >= 0 && hexDigitValue(str.charCodeAt(pos + 1)) >= 0;
}

function matchUrlSchemeSeparator(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 58) {
    return matchEscapedDoubleSlashAfterColon(str, pos, 1);
  }
  if (ch === 92) {
    const colonEscLen = matchJsonOrHexColonAt(str, pos);
    return colonEscLen > 0 ? matchEscapedDoubleSlashAfterColon(str, pos, colonEscLen) : null;
  }
  if (ch !== 37) return null;
  for (let level = 1; level <= MAX_PERCENT_ENCODE_DEPTH; level += 1) {
    const unit = 1 + level * 2;
    if (!isPctAtLevel(str, pos, level, 51, 65, 97)) continue; // :
    const isSlashes =
      isPctAtLevel(str, pos + unit, level, 50, 70, 102) && isPctAtLevel(str, pos + unit * 2, level, 50, 70, 102);
    const isBackslashes =
      isPctAtLevel(str, pos + unit, level, 53, 67, 99) && isPctAtLevel(str, pos + unit * 2, level, 53, 67, 99);
    if (isSlashes || isBackslashes) {
      return { sepLen: unit * 3, encodedLevel: level };
    }
    const mixed = matchEscapedDoubleSlashAfterColon(str, pos, unit);
    if (mixed) {
      return mixed;
    }
  }
  return null;
}

function matchEncodedDoubleSlashAfterColon(str, pos) {
  for (let level = 1; level <= MAX_PERCENT_ENCODE_DEPTH; level += 1) {
    const unit = 1 + level * 2;
    const isSlashes =
      isPctAtLevel(str, pos + 1, level, 50, 70, 102) && isPctAtLevel(str, pos + 1 + unit, level, 50, 70, 102);
    const isBackslashes =
      isPctAtLevel(str, pos + 1, level, 53, 67, 99) && isPctAtLevel(str, pos + 1 + unit, level, 53, 67, 99);
    if (isSlashes || isBackslashes) {
      return { sepLen: 1 + unit * 2, encodedLevel: level };
    }
  }
  return null;
}

function matchEscapedDoubleSlashAfterColon(str, pos, colonLen = 1) {
  const afterColon = pos + colonLen;
  const bs1 = countBackslashes(str, afterColon);
  const slash1 = afterColon + bs1;
  if (slash1 < str.length && str.charCodeAt(slash1) === 47) {
    const res = matchSlashAfterColon(str, afterColon - 1, bs1, slash1);
    return res ? { sepLen: colonLen + res.sepLen - 1, encodedLevel: res.encodedLevel } : null;
  }
  const s1 = matchSingleEscapedSlashOrPctAt(str, afterColon);
  if (s1 > 0) {
    const s2 = matchSingleEscapedSlashOrPctAt(str, afterColon + s1);
    if (s2 > 0) return { sepLen: colonLen + s1 + s2, encodedLevel: 0 };
  }
  if ((bs1 === 2 || bs1 === 4) && slash1 < str.length) {
    return { sepLen: colonLen + bs1, encodedLevel: 0 };
  }
  if (bs1 === 0 && afterColon < str.length && str.charCodeAt(afterColon) === 37) {
    const enc = matchEncodedDoubleSlashAfterColon(str, afterColon - 1);
    return enc ? { sepLen: colonLen + enc.sepLen - 1, encodedLevel: enc.encodedLevel } : null;
  }
  return null;
}

function matchSingleEscapedSlashOrPctAt(str, pos) {
  if (pos >= str.length) return 0;
  const ch = str.charCodeAt(pos);
  if (ch === 47) return 1;
  if (ch === 92) return matchJsonOrHexSlashAt(str, pos);
  if (ch === 37) {
    const unit = decodePercentUnitAt(str, pos, MAX_PERCENT_ENCODE_DEPTH);
    if (unit && (unit.byte === 47 || unit.byte === 92)) return unit.step;
  }
  return 0;
}

function matchJsonOrHexColonAt(str, pos) {
  return matchJsonOrHexCodeAt(str, pos, JSON_HEX_COLON_X, JSON_HEX_COLON_U);
}

function matchJsonOrHexSlashAt(str, pos) {
  return matchJsonOrHexCodeAt(str, pos, JSON_HEX_SLASH_X, JSON_HEX_SLASH_U);
}

function matchJsonOrHexCodeAt(str, pos, xCodes, uCodes) {
  const n = str.length;
  if (pos >= n || str.charCodeAt(pos) !== 92) return 0;
  const bs = countBackslashesBounded(str, pos, MAX_BACKSLASH_ESCAPE_DEPTH + 1);
  if (bs < 1 || bs > MAX_BACKSLASH_ESCAPE_DEPTH) return 0;
  const escPos = pos + bs;
  if (escPos + 3 <= n) {
    const x3 = str.slice(escPos, escPos + 3).toLowerCase();
    if (xCodes.has(x3)) return bs + 3;
  }
  if (escPos + 5 <= n) {
    const u5 = str.slice(escPos, escPos + 5).toLowerCase();
    if (uCodes.has(u5)) return bs + 5;
  }
  return 0;
}

function countBackslashesBounded(str, pos, maxCount) {
  let p = pos;
  const limit = Math.min(str.length, pos + maxCount);
  while (p < limit && str.charCodeAt(p) === 92) {
    p += 1;
  }
  return p - pos;
}

function matchSlashAfterColon(str, pos, bs1, slash1) {
  const bs2 = countBackslashes(str, slash1 + 1);
  const slash2 = slash1 + 1 + bs2;
  if (bs2 === bs1 && slash2 < str.length && str.charCodeAt(slash2) === 47) {
    return { sepLen: slash2 + 1 - pos, encodedLevel: 0 };
  }
  if (bs1 === 0 && (bs2 === 1 || bs2 === 2) && slash2 < str.length) {
    return { sepLen: slash2 - pos, encodedLevel: 0 };
  }
  if ((bs1 === 1 || bs1 === 2) && bs2 === 0 && slash1 + 1 < str.length) {
    return { sepLen: slash1 + 1 - pos, encodedLevel: 0 };
  }
  return null;
}

function hasValidUrlSchemeBefore(str, colonPos) {
  if (colonPos < 2) return false;
  let start = colonPos;
  const minStart = Math.max(0, colonPos - 72);
  while (start > minStart && isSchemeChar(str.charCodeAt(start - 1))) {
    start -= 1;
  }
  if (start > 0 && isSchemeChar(str.charCodeAt(start - 1))) return false;
  start = trimLeadingPercentDelimiter(str, start, colonPos);
  while (start < colonPos && !isAsciiLetter(str.charCodeAt(start))) {
    start += 1;
  }
  const len = colonPos - start;
  if (len < 2 || len > 64 || !isAsciiLetter(str.charCodeAt(start))) return false;
  if (start > 0 && str.charCodeAt(start - 1) === 92 && len >= 3 && JSON_ESCAPE_WHITESPACE_CODES.has(str.charCodeAt(start))) {
    return isAsciiLetter(str.charCodeAt(start + 1));
  }
  return true;
}

function trimLeadingPercentDelimiter(str, start, colonPos) {
  if (start <= 0 || str.charCodeAt(start - 1) !== 37) return start;
  const hexPos = getEncodedHexOffset(str, start - 1, MAX_PERCENT_ENCODE_DEPTH);
  if (hexPos + 2 > colonPos || !isValidHexPairAt(str, hexPos)) return start;
  const byte = hexDigitValue(str.charCodeAt(hexPos)) * 16 + hexDigitValue(str.charCodeAt(hexPos + 1));
  const isAlphaNum = isAsciiLetter(byte) || (byte >= 48 && byte <= 57);
  return isAlphaNum ? start : hexPos + 2;
}

const JDBC_ORACLE_THIN_PREFIX = 'jdbc:oracle:thin:';

function redactOpaqueJdbcUserinfoLinear(str) {
  if (str.length < JDBC_ORACLE_THIN_PREFIX.length + 3 || str.indexOf('@') === -1) return str;
  const lower = str.toLowerCase();
  let pos = lower.indexOf(JDBC_ORACLE_THIN_PREFIX);
  if (pos === -1) return str;
  let out = '';
  let lastCopied = 0;
  const n = str.length;
  while (pos !== -1) {
    const authStart = pos + JDBC_ORACLE_THIN_PREFIX.length;
    if (authStart < n && str.charCodeAt(authStart) !== 47 && str.charCodeAt(authStart) !== 64) {
      let p = authStart;
      let atPos = -1;
      while (p < n) {
        const ch = str.charCodeAt(p);
        if (ch === 64) {
          atPos = p;
          break;
        }
        if (ch <= 32 || ch === 34 || ch === 39 || ch === 59 || ch === 60 || ch === 62 || ch === 63 || ch === 35 || ch === 40 || ch === 41 || ch === 91 || ch === 93 || ch === 123 || ch === 125) {
          break;
        }
        p += 1;
      }
      if (atPos > authStart && !isSentinelRedactedValue(str.slice(authStart, atPos))) {
        out += str.slice(lastCopied, authStart) + REDACTED_MARKER;
        lastCopied = atPos;
      }
      pos = lower.indexOf(JDBC_ORACLE_THIN_PREFIX, Math.max(authStart, p));
    } else {
      pos = lower.indexOf(JDBC_ORACLE_THIN_PREFIX, authStart);
    }
  }
  return lastCopied === 0 ? str : out + str.slice(lastCopied);
}

function getUrlParamEqualsLength(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 61) return 1;
  if (ch !== 37) return 0;
  const hexPos = getEncodedHexOffset(str, pos, MAX_PERCENT_ENCODE_DEPTH);
  return hexPos > pos && isHexPairAt(str, hexPos, 51, 68, 100) ? hexPos + 2 - pos : 0;
}

function getUrlParamDelimiterLength(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 38 || ch === 59 || ch === 35 || ch === 63) return 1;
  if (ch !== 37) return 0;
  const hexPos = getEncodedHexOffset(str, pos, MAX_PERCENT_ENCODE_DEPTH);
  return hexPos > pos && isEncodedDelimiterHexAt(str, hexPos) ? hexPos + 2 - pos : 0;
}

function getEncodedHexOffset(str, pos, maxExtraLevels = MAX_PERCENT_ENCODE_DEPTH) {
  if (str.charCodeAt(pos) !== 37) return -1;
  let hexPos = pos + 1;
  for (let lvl = 0; lvl < maxExtraLevels; lvl += 1) {
    if (!isHexPairAt(str, hexPos, 50, 53, 53)) break; // not '25'
    hexPos += 2;
  }
  return hexPos;
}

function isEncodedDelimiterHexAt(str, hexPos) {
  return (
    isHexPairAt(str, hexPos, 51, 66, 98) || // 3B (;)
    isHexPairAt(str, hexPos, 50, 54, 54) || // 26 (&)
    isHexPairAt(str, hexPos, 51, 70, 102) || // 3F (?)
    isHexPairAt(str, hexPos, 50, 51, 51) || // 23 (#)
    isHexPairAt(str, hexPos, 48, 57, 57) || // 09 (\t)
    isHexPairAt(str, hexPos, 48, 65, 97) || // 0A (\n)
    isHexPairAt(str, hexPos, 48, 68, 100) // 0D (\r)
  );
}

function isPctAtLevel(str, pos, level, hiCode, loUpper, loLower) {
  const totalLen = 1 + level * 2;
  if (pos + totalLen > str.length || str.charCodeAt(pos) !== 37) return false;
  let hexPos = pos + 1;
  for (let i = 1; i < level; i += 1) {
    if (!isHexPairAt(str, hexPos, 50, 53, 53)) return false;
    hexPos += 2;
  }
  return isHexPairAt(str, hexPos, hiCode, loUpper, loLower);
}

function isHexPairAt(str, pos, hiCode, loUpper, loLower) {
  if (pos + 1 >= str.length || str.charCodeAt(pos) !== hiCode) return false;
  const c2 = str.charCodeAt(pos + 1);
  return c2 === loUpper || c2 === loLower;
}

function isSecretJsonFieldKey(rawKey) {
  return isForbiddenSecretHeaderName(rawKey) || isSecretCompositeParamKey(rawKey);
}

function findForbiddenSecretHeaderKey(headersObj) {
  if (!headersObj || typeof headersObj !== 'object') {
    return null;
  }
  if (isHeadersInstance(headersObj)) {
    let hit = null;
    headersObj.forEach((_v, k) => {
      if (hit === null && isForbiddenSecretHeaderName(k)) {
        hit = k;
      }
    });
    return hit;
  }
  if (headersObj instanceof Map) {
    let hit = null;
    headersObj.forEach((_v, k) => {
      if (hit === null && typeof k === 'string' && isForbiddenSecretHeaderName(k)) {
        hit = k;
      }
    });
    return hit;
  }
  if (!isPlainRecordObject(headersObj)) {
    return null;
  }
  for (const k of _objGetOwnPropertyNames(headersObj)) {
    if (isForbiddenSecretHeaderName(k)) {
      return k;
    }
  }
  return null;
}

function isForbiddenSecretHeaderName(rawName) {
  if (typeof rawName !== 'string') return false;
  const norm = normalizeSecretSegment(rawName);
  return Boolean(norm && NORMALIZED_SECRET_HEADER_SET.has(norm));
}

function isForbiddenSecretFieldName(rawName) {
  if (typeof rawName !== 'string') return false;
  const norm = normalizeSecretSegment(rawName);
  return Boolean(norm && NORMALIZED_SECRET_FIELD_SET.has(norm));
}

function isSecretCompositeParamKey(rawKey) {
  if (typeof rawKey !== 'string' || rawKey.length < 3) return false;
  const decoded = decodeUrlKeyBounded(rawKey).trim();
  if (decoded.length < 3) return false;
  return isSecretParamSegment(decoded) || hasSecretSubsegment(decoded, isSecretParamSegment);
}

function hasSecretSubsegment(decoded, checkFn) {
  const n = decoded.length;
  let segStart = 0;
  for (let i = 0; i <= n; i += 1) {
    const code = i < n ? decoded.charCodeAt(i) : 91;
    if (code === 91 || code === 93) {
      if (i > segStart && hasSecretDotSegment(decoded.slice(segStart, i), checkFn)) {
        return true;
      }
      segStart = i + 1;
    }
  }
  return false;
}

function hasSecretDotSegment(piece, checkFn) {
  const unquoted = stripSegmentQuotes(piece);
  if (!unquoted) return false;
  if (checkFn(unquoted)) return true;
  if (unquoted.indexOf('.') === -1) return false;
  const parts = unquoted.split('.');
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i] && checkFn(parts[i])) return true;
  }
  return false;
}

function isSecretParamSegment(seg) {
  if (!seg || seg.length < 3) return false;
  const norm = normalizeSecretSegment(seg);
  return Boolean(norm && NORMALIZED_SECRET_PARAM_SET.has(norm));
}

function normalizeSecretSegment(seg) {
  const trimmed = stripSegmentQuotes(seg).toLowerCase();
  return trimmed.indexOf('-') !== -1 ? trimmed.replace(/-/g, '_') : trimmed;
}

function stripSegmentQuotes(seg) {
  let s = seg.trim();
  while (s.length >= 2) {
    const bs = countBackslashes(s, 0);
    if (bs >= s.length) break;
    const q = s.charCodeAt(bs);
    const closePos = s.length - 1;
    if (!isQuoteCode(q) || closePos <= bs || s.charCodeAt(closePos) !== q) break;
    if (countTrailingBackslashes(s, closePos) < bs) break;
    s = s.slice(bs + 1, closePos - bs).trim();
  }
  return s;
}

function countTrailingBackslashes(str, pos) {
  let p = pos - 1;
  while (p >= 0 && str.charCodeAt(p) === 92) {
    p -= 1;
  }
  return pos - 1 - p;
}

function isQuoteCode(code) {
  return code === 34 || code === 39;
}

function decodeUrlKeyBounded(raw) {
  let cur = raw;
  for (let pass = 0; pass < MAX_PERCENT_ENCODE_DEPTH; pass += 1) {
    if (cur.indexOf('%') === -1 && (pass > 0 || cur.indexOf('+') === -1)) break;
    const next = decodeUrlKeyOnce(cur);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

function decodeUrlKeyOnce(raw) {
  if (!raw || (raw.indexOf('%') === -1 && raw.indexOf('+') === -1)) {
    return raw;
  }
  const n = raw.length;
  let out = '';
  let i = 0;
  while (i < n) {
    const ch = raw.charCodeAt(i);
    if (ch === 43) {
      out += ' ';
      i += 1;
      continue;
    }
    const decodedPct = ch === 37 ? tryDecodePercentByte(raw, i) : null;
    if (decodedPct !== null) {
      out += decodedPct;
      i += 3;
      continue;
    }
    out += raw[i];
    i += 1;
  }
  return out;
}

function tryDecodePercentByte(raw, pos) {
  if (pos + 2 >= raw.length) return null;
  const hi = hexDigitValue(raw.charCodeAt(pos + 1));
  const lo = hexDigitValue(raw.charCodeAt(pos + 2));
  if (hi < 0 || lo < 0) return null;
  const byte = hi * 16 + lo;
  if ((byte >= 9 && byte <= 13) || (byte >= 32 && byte <= 126)) {
    return String.fromCharCode(byte);
  }
  return byte < 32 || byte === 127 ? ' ' : '\uFFFD';
}

function hexDigitValue(code) {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function isTokenChar(code) {
  return isAsciiWordOrHyphenChar(code) || EXTRA_TOKEN_CHAR_CODES.has(code);
}

function isUrlParamKeyChar(code) {
  return isQuotedSecretKeyChar(code) || code === 43; // +
}

function isQuotedSecretKeyChar(code) {
  return isAsciiWordOrHyphenChar(code) || code === 91 || code === 93 || code === 37 || code === 46;
}

function isAuthSchemeNameChar(code) {
  return isAsciiWordOrHyphenChar(code) || code === 46 || code === 43; // . +
}

function isSchemeChar(code) {
  return (
    isAsciiLetter(code) ||
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 45 ||
    code === 46 ||
    code === 95
  );
}

function isAsciiWordOrHyphenChar(code) {
  return (
    isAsciiLetter(code) ||
    (code >= 48 && code <= 57) ||
    code === 95 || // _
    code === 45 // -
  );
}

function isAsciiLetter(code) {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function buildSortedAlternation(names) {
  return names
    .slice()
    .sort((a, b) => b.length - a.length)
    .join('|');
}

function isPlainRecordObject(value) {
  if (!value || typeof value !== 'object' || _arrayIsArray(value)) return false;
  const proto = _objGetPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function redactPemBlocksLinear(text) {
  let pos = text.indexOf(PEM_BEGIN_MARKER);
  if (pos === -1) return text;
  let out = '';
  let cursor = 0;
  let nextPem = -2;
  let nextPgp = -2;
  while (pos !== -1) {
    if (nextPem !== -1 && nextPem < pos) {
      nextPem = text.indexOf(PEM_KEY_MARKER, pos);
    }
    if (nextPgp !== -1 && nextPgp < pos) {
      nextPgp = text.indexOf(PGP_KEY_MARKER, pos);
    }
    if (nextPem === -1 && nextPgp === -1) {
      break;
    }
    let headerEnd = -1;
    let markerLen = 0;
    if (nextPem !== -1 && (nextPgp === -1 || nextPem <= nextPgp)) {
      headerEnd = nextPem;
      markerLen = PEM_KEY_MARKER.length;
    } else {
      headerEnd = nextPgp;
      markerLen = PGP_KEY_MARKER.length;
    }
    if (headerEnd - pos > 64) {
      pos = text.indexOf(PEM_BEGIN_MARKER, pos + PEM_BEGIN_MARKER.length);
      continue;
    }
    const endMarkerPos = text.indexOf(PEM_END_MARKER, headerEnd + markerLen);
    const endClose = endMarkerPos !== -1 ? text.indexOf('-----', endMarkerPos + PEM_END_MARKER.length) : -1;
    out += text.slice(cursor, pos) + REDACTED_MARKER;
    if (endClose === -1) {
      cursor = text.length;
      break;
    }
    cursor = endClose + 5;
    pos = text.indexOf(PEM_BEGIN_MARKER, cursor);
  }
  return cursor < text.length ? out + text.slice(cursor) : out;
}

function isSentinelRedactedValue(raw) {
  if (!raw) return false;
  if (
    raw === 'REDACTED' ||
    raw === REDACTED_MARKER ||
    raw === 'REDACTED:REDACTED' ||
    raw === '[REDACTED]:[REDACTED]'
  ) {
    return true;
  }
  if (raw.length < 4) return false;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) !== 0x2022) return false;
  }
  return true;
}

module.exports = Object.freeze({
  CANONICAL_SECRET_KEY_NAMES,
  FORBIDDEN_SECRET_KEY_SET,
  SECRET_QUERY_PARAM_NAMES,
  SECRET_HEADER_NAMES,
  ENDPOINT_FIXED_MESSAGES,
  get SECRET_HEADER_RE() {
    return new RegExp(SECRET_HEADER_RE.source, SECRET_HEADER_RE.flags);
  },
  get SECRET_QUERY_RE() {
    return new RegExp(SECRET_QUERY_RE.source, SECRET_QUERY_RE.flags);
  },
  get REDACT_SECRET_QUERY_RE() {
    return new RegExp(REDACT_SECRET_QUERY_RE.source, REDACT_SECRET_QUERY_RE.flags);
  },
  get REDACT_SECRET_RE() {
    return new RegExp(REDACT_SECRET_RE.source, REDACT_SECRET_RE.flags);
  },
  get STRICT_DIAGNOSTIC_CODE_RE() {
    return new RegExp(STRICT_DIAGNOSTIC_CODE_RE.source, STRICT_DIAGNOSTIC_CODE_RE.flags);
  },
  ALLOWED_DIAGNOSTIC_CODE_SET,
  DANGEROUS_PROTO_KEYS,
  isPlainRecordObject,
  isForbiddenSecretFieldName,
  isForbiddenSecretHeaderName,
  findForbiddenSecretHeaderKey,
  hasForbiddenSecretUrlParam,
  hasDangerousProtoKey,
  findForbiddenSecretKey,
  findForbiddenSecretKeyDeep,
  isStrictDiagnosticCode,
  isAllowedDiagnosticCode,
  sanitizeDiagnosticObject,
  extractBaseReasonCode,
  sanitizeErrorLocal,
  redactQuotedSecretFields,
  redactSensitiveText,
});
