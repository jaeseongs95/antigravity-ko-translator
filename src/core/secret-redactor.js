'use strict';

/**
 * Shared canonical secret policy validators, Fail-Closed Allowlist error sanitizer,
 * and lightweight linear-time fallback redactor (Core Layer — zero DOM or vendor dependencies).
 *
 * v5.0.0 architecture (Extenra v5.0.0 `ctx.security.sanitizeError` + Zero-Raw-Echo):
 * - Structural & policy validators (100% preserved): 9 canonical plaintext secret field names,
 *   forbidden secret HTTP header names, cycle/DAG-safe prototype-pollution key detection,
 *   and percent-encoded / composite URL secret query/fragment/matrix parameter detection.
 * - Fail-Closed Allowlist error sanitizer (`sanitizeErrorLocal`): zero raw text echo fallback
 *   symmetric with Extenra v5.0.0 `ctx.security.sanitizeError` (`reason === code`).
 * - Lightweight O(N) best-effort fallback redactor (`redactSensitiveText` / `redactQuotedSecretFields`):
 *   sentinel-idempotent (`REDACTED`, `[REDACTED]`, `••••••••`) for diagnostics & standalone mode.
 */

const CANONICAL_SECRET_KEY_NAMES = Object.freeze([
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

const FORBIDDEN_SECRET_KEY_SET = Object.freeze(new Set(CANONICAL_SECRET_KEY_NAMES));

const SECRET_QUERY_PARAM_NAMES = Object.freeze([...CANONICAL_SECRET_KEY_NAMES, 'auth']);

const SECRET_HEADER_NAMES = Object.freeze([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'x-auth-token',
  'x-access-token',
  'x-secret',
]);

const NORMALIZED_SECRET_FIELD_SET = Object.freeze(
  new Set([
    ...CANONICAL_SECRET_KEY_NAMES,
    'auth_token',
    'authtoken',
    'api_token',
    'apitoken',
    'proxy_authorization',
    'x_api_key',
    'x_apikey',
    'x_goog_api_key',
    'x_goog_apikey',
    'x_auth_token',
    'x_authtoken',
    'x_access_token',
    'x_accesstoken',
    'x_authorization',
    'x_secret',
    'x_token',
    'x_key',
    'x_password',
    'x_api_token',
  ])
);

const NORMALIZED_SECRET_PARAM_SET = Object.freeze(new Set([...NORMALIZED_SECRET_FIELD_SET, 'auth']));

const NORMALIZED_SECRET_HEADER_SET = Object.freeze(
  new Set([...NORMALIZED_SECRET_PARAM_SET, 'cookie', 'cookie2', 'set_cookie'])
);

const DANGEROUS_PROTO_KEYS = Object.freeze(new Set(['__proto__', 'constructor', 'prototype']));

const STRICT_DIAGNOSTIC_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const HTTP_STATUS_IN_CODE_RE = /_HTTP_([1-5][0-9]{2})$/;
const DEFAULT_FALLBACK_CODE = 'ERR_UNKNOWN';
const DEFAULT_MAX_SUMMARY_LENGTH = 160;
const MIN_SUMMARY_LENGTH = 32;
const MAX_SUMMARY_LENGTH = 240;

const ALLOWED_LOCAL_MESSAGE_CODE_PREFIXES = Object.freeze([
  'ERR_',
  'FORBIDDEN_',
  'INVALID_',
  'DUPLICATE_',
  'TOO_MANY_',
  'UNSUPPORTED_',
]);

const EXACT_LOCAL_MESSAGE_CODES = Object.freeze(
  new Set([
    'SETTINGS_FILE_CORRUPTED',
    'SETTINGS_LOCK_BUSY',
    'MANIFEST_NOT_FOUND',
    'MISSING_PROVIDER_ID',
    'SOURCE_MANIFEST_UNREADABLE',
    'HOST_LIFECYCLE_ABORTED',
    'ABORTED',
    'DISPOSED',
  ])
);

const ENDPOINT_FIXED_MESSAGE_CODES = Object.freeze({
  'Endpoint URL must be a non-empty string': 'ERR_ENDPOINT_MALFORMED_URL',
  'Endpoint URL must not contain control characters or backslashes': 'ERR_ENDPOINT_MALFORMED_URL',
  'Malformed endpoint URL': 'ERR_ENDPOINT_MALFORMED_URL',
  'Endpoint URL must use canonical http:// or https:// followed by host': 'ERR_ENDPOINT_MALFORMED_URL',
  'Endpoint URL must not contain userinfo credentials': 'ERR_ENDPOINT_MALFORMED_URL',
  'Endpoint URL must not contain a URL fragment (#)': 'ERR_ENDPOINT_MALFORMED_URL',
  'IPv6 zone identifiers are forbidden in endpoint URLs': 'ERR_ENDPOINT_MALFORMED_URL',
  'Endpoint URL hostname is empty': 'ERR_ENDPOINT_MALFORMED_URL',
});

const SYS_ERR_CODE_MAP = Object.freeze({
  ECONNREFUSED: 'ERR_NET_CONNECTION_REFUSED',
  ECONNRESET: 'ERR_NET_CONNECTION_RESET',
  ENOTFOUND: 'ERR_NET_DNS_RESOLUTION_FAILED',
  EAI_AGAIN: 'ERR_NET_DNS_RESOLUTION_FAILED',
  ETIMEDOUT: 'ERR_NET_TIMEOUT',
  EHOSTUNREACH: 'ERR_NET_REQUEST_FAILED',
  ENETUNREACH: 'ERR_NET_REQUEST_FAILED',
  EPIPE: 'ERR_NET_REQUEST_FAILED',
  ABORT_ERR: 'ERR_NET_ABORTED',
  ENOENT: 'ERR_FS_NOT_FOUND',
  EACCES: 'ERR_FS_PERMISSION_DENIED',
  EPERM: 'ERR_FS_PERMISSION_DENIED',
  EEXIST: 'ERR_FS_ALREADY_EXISTS',
  ENOSPC: 'ERR_FS_NO_SPACE',
  EMFILE: 'ERR_FS_TOO_MANY_OPEN_FILES',
});

const CATEGORY_DEFAULT_SUMMARY = Object.freeze({
  auth: 'Authentication is required or credentials were rejected.',
  network: 'Network request failed.',
  timeout: 'The operation timed out or was aborted.',
  validation: 'The request or input did not pass validation.',
  permission: 'The operation is not permitted by policy.',
  conflict: 'A state or version conflict prevented completion.',
  filesystem: 'A filesystem operation failed.',
  unavailable: 'The requested capability or service is unavailable.',
  rate_limit: 'Rate limit exceeded. Retry later.',
  internal: 'An unexpected error occurred.',
});

const DIAGNOSTIC_CATEGORY_SET = Object.freeze(new Set(Object.keys(CATEGORY_DEFAULT_SUMMARY)));

/**
 * Returns `true` when a value is a non-null, non-array plain record object (including `Object.create(null)`).
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function isPlainRecordObject(value) {
  return Boolean(value) && typeof value === 'object' && Object.prototype.toString.call(value) === '[object Object]';
}

function buildSortedAlternation(names) {
  return names
    .slice()
    .sort((a, b) => b.length - a.length)
    .join('|');
}

const SECRET_QUERY_ALT = buildSortedAlternation(SECRET_QUERY_PARAM_NAMES);
const SECRET_HEADER_ALT = buildSortedAlternation([
  ...SECRET_HEADER_NAMES,
  ...CANONICAL_SECRET_KEY_NAMES,
  'access-token',
  'auth-token',
  'x-apikey',
  'x-accesstoken',
  'x-authtoken',
  'x-goog-apikey',
  'x-authorization',
  'x-token',
  'x-key',
  'x-password',
  'x-api-token',
  'cookie',
  'cookie2',
  'set-cookie',
]);

const SECRET_HEADER_RE = new RegExp(`^(?:${SECRET_HEADER_ALT})$`, 'i');
const SECRET_QUERY_RE = new RegExp(`[?&#;](?:${SECRET_QUERY_ALT})=`, 'i');
const REDACT_SECRET_QUERY_RE = new RegExp(`([?&#;](?:${SECRET_QUERY_ALT})=)[^&\\s;#?"'<>\\\\]+`, 'gi');
const REDACT_SECRET_RE = new RegExp(
  `\\b(?:sk-[A-Za-z0-9._~+|%!*$^@/=:-]{8,}|AIza[A-Za-z0-9._~+|%!*$^@/=:-]{12,}|gsk_[A-Za-z0-9._~+|%!*$^@/=:-]{8,}|xai-[A-Za-z0-9._~+|%!*$^@/=:-]{8,}|(?:Bearer|Basic)[ \\t]+[A-Za-z0-9._~+|%!*$^@/=:-]{4,})`,
  'gi'
);

// ============================================================================
// Structural & Policy Validators (100% preserved)
// ============================================================================

function hexDigitValue(code) {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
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

function decodeUrlKeyBounded(raw) {
  let cur = raw;
  for (let pass = 0; pass < 4; pass += 1) {
    if (cur.indexOf('%') === -1 && (pass > 0 || cur.indexOf('+') === -1)) break;
    const next = decodeUrlKeyOnce(cur);
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

function isQuoteCode(code) {
  return code === 34 || code === 39;
}

function countBackslashes(str, pos) {
  let p = pos;
  while (p < str.length && str.charCodeAt(p) === 92) {
    p += 1;
  }
  return p - pos;
}

function countTrailingBackslashes(str, pos) {
  let p = pos - 1;
  while (p >= 0 && str.charCodeAt(p) === 92) {
    p -= 1;
  }
  return pos - 1 - p;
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

function normalizeSecretSegment(seg) {
  const trimmed = stripSegmentQuotes(seg).toLowerCase();
  return trimmed.indexOf('-') !== -1 ? trimmed.replaceAll('-', '_') : trimmed;
}

function isSecretParamSegment(seg) {
  if (!seg || seg.length < 3) return false;
  const norm = normalizeSecretSegment(seg);
  return Boolean(norm && NORMALIZED_SECRET_PARAM_SET.has(norm));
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

function isSecretCompositeParamKey(rawKey) {
  if (typeof rawKey !== 'string' || rawKey.length < 3) return false;
  const decoded = decodeUrlKeyBounded(rawKey).trim();
  if (decoded.length < 3) return false;
  return isSecretParamSegment(decoded) || hasSecretSubsegment(decoded, isSecretParamSegment);
}

function isForbiddenSecretFieldName(rawName) {
  if (typeof rawName !== 'string') return false;
  const norm = normalizeSecretSegment(rawName);
  return Boolean(norm && NORMALIZED_SECRET_FIELD_SET.has(norm));
}

function isForbiddenSecretHeaderName(rawName) {
  if (typeof rawName !== 'string') return false;
  const norm = normalizeSecretSegment(rawName);
  return Boolean(norm && NORMALIZED_SECRET_HEADER_SET.has(norm));
}

function findForbiddenSecretHeaderKey(headersObj) {
  if (!isPlainRecordObject(headersObj)) {
    return null;
  }
  for (const k of Object.keys(headersObj)) {
    if (isForbiddenSecretHeaderName(k)) {
      return k;
    }
  }
  return null;
}

function isHexPairAt(str, pos, hiCode, loUpper, loLower) {
  if (pos + 1 >= str.length || str.charCodeAt(pos) !== hiCode) return false;
  const c2 = str.charCodeAt(pos + 1);
  return c2 === loUpper || c2 === loLower;
}

function isEncodedDelimiterHexAt(str, hexPos) {
  return (
    isHexPairAt(str, hexPos, 51, 66, 98) || // 3B (;)
    isHexPairAt(str, hexPos, 50, 54, 54) || // 26 (&)
    isHexPairAt(str, hexPos, 51, 70, 102) || // 3F (?)
    isHexPairAt(str, hexPos, 50, 51, 51) // 23 (#)
  );
}

function getEncodedHexOffset(str, pos, maxExtraLevels = 3) {
  if (str.charCodeAt(pos) !== 37) return -1;
  let hexPos = pos + 1;
  for (let lvl = 0; lvl < maxExtraLevels; lvl += 1) {
    if (!isHexPairAt(str, hexPos, 50, 53, 53)) break;
    hexPos += 2;
  }
  return hexPos;
}

function getUrlParamDelimiterLength(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 38 || ch === 59 || ch === 35 || ch === 63) return 1;
  if (ch !== 37) return 0;
  const hexPos = getEncodedHexOffset(str, pos, 3);
  return hexPos > pos && isEncodedDelimiterHexAt(str, hexPos) ? hexPos + 2 - pos : 0;
}

function getUrlParamEqualsLength(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 61) return 1;
  if (ch !== 37) return 0;
  const hexPos = getEncodedHexOffset(str, pos, 3);
  return hexPos > pos && isHexPairAt(str, hexPos, 51, 68, 100) ? hexPos + 2 - pos : 0;
}

function findFirstUrlParamDelimiter(rawUrl) {
  const n = rawUrl.length;
  for (let i = 0; i < n; i += 1) {
    const len = getUrlParamDelimiterLength(rawUrl, i);
    if (len > 0) return { pos: i, sepLen: len };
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

function extractParamRawKey(str, segStart, segEnd) {
  for (let i = segStart; i < segEnd; i += 1) {
    if (getUrlParamEqualsLength(str, i) > 0) {
      return i - segStart >= 3 ? str.slice(segStart, i) : null;
    }
  }
  return null;
}

/**
 * Returns `true` when a URL contains any plaintext or percent-encoded secret query/fragment/matrix parameter.
 *
 * @param {string} rawUrl
 * @returns {boolean}
 */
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

/**
 * Recursively detects forbidden prototype-pollution property names (`__proto__`, `constructor`, `prototype`).
 *
 * @param {unknown} value
 * @param {number} [depth=0]
 * @param {WeakMap<object, number>} [seen]
 * @returns {boolean}
 */
function hasDangerousProtoKey(value, depth = 0, seen = new WeakMap()) {
  if (depth > 32 || !value || typeof value !== 'object') return false;
  const prevDepth = seen.get(value);
  if (prevDepth !== undefined && prevDepth <= depth) return false;
  seen.set(value, depth);
  if (Array.isArray(value)) {
    return value.some((item) => hasDangerousProtoKey(item, depth + 1, seen));
  }
  for (const k of Object.getOwnPropertyNames(value)) {
    if (DANGEROUS_PROTO_KEYS.has(k) || hasDangerousProtoKey(value[k], depth + 1, seen)) {
      return true;
    }
  }
  return false;
}

function findForbiddenSecretKey(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  for (const k of Object.keys(obj)) {
    if (isForbiddenSecretFieldName(k)) {
      return k;
    }
  }
  return null;
}

function findForbiddenSecretInArray(arr, depth, seen) {
  for (let i = 0; i < arr.length; i += 1) {
    const hit = findForbiddenSecretKeyDeep(arr[i], depth + 1, seen);
    if (hit) return hit;
  }
  return null;
}

/**
 * Recursively searches an object/array graph for forbidden plaintext secret key names.
 *
 * @param {unknown} value
 * @param {number} [depth=0]
 * @param {WeakMap<object, number>} [seen]
 * @returns {string | null}
 */
function findForbiddenSecretKeyDeep(value, depth = 0, seen = new WeakMap()) {
  if (depth > 16 || !value || typeof value !== 'object') return null;
  const prevDepth = seen.get(value);
  if (prevDepth !== undefined && prevDepth <= depth) return null;
  seen.set(value, depth);
  if (Array.isArray(value)) {
    return findForbiddenSecretInArray(value, depth, seen);
  }
  for (const k of Object.keys(value)) {
    if (isForbiddenSecretFieldName(k)) return k;
    const hit = findForbiddenSecretKeyDeep(value[k], depth + 1, seen);
    if (hit) return hit;
  }
  return null;
}

// ============================================================================
// Fail-Closed Allowlist Error Sanitizer (Extenra v5.0.0 symmetric fallback)
// ============================================================================

/**
 * Checks whether a value is a strict closed diagnostic code (`/^[A-Z][A-Z0-9_]{1,63}$/`).
 *
 * @param {unknown} code
 * @returns {boolean}
 */
function isStrictDiagnosticCode(code) {
  return typeof code === 'string' && STRICT_DIAGNOSTIC_CODE_RE.test(code);
}

/**
 * Extracts a strict closed base reason code, stripping any dynamic `:suffix` payload.
 *
 * @param {unknown} raw
 * @returns {string | null}
 */
function extractBaseReasonCode(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const colonIdx = trimmed.indexOf(':');
  const candidate = colonIdx > 0 ? trimmed.slice(0, colonIdx).trim() : trimmed;
  return STRICT_DIAGNOSTIC_CODE_RE.test(candidate) ? candidate : null;
}

function normalizeHttpStatus(raw) {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : null;
}

function mapSysOrClosedCode(rawStr) {
  if (typeof rawStr !== 'string') return null;
  const trimmed = rawStr.trim();
  if (!trimmed) return null;
  if (Object.hasOwn(ENDPOINT_FIXED_MESSAGE_CODES, trimmed)) {
    return ENDPOINT_FIXED_MESSAGE_CODES[trimmed];
  }
  const upper = trimmed.toUpperCase();
  if (Object.hasOwn(SYS_ERR_CODE_MAP, upper)) {
    return SYS_ERR_CODE_MAP[upper];
  }
  const base = extractBaseReasonCode(trimmed);
  return isAllowedMessageCode(base) ? base : null;
}

function isAllowedMessageCode(code) {
  if (!code) return false;
  if (EXACT_LOCAL_MESSAGE_CODES.has(code)) return true;
  return ALLOWED_LOCAL_MESSAGE_CODE_PREFIXES.some((prefix) => code.startsWith(prefix));
}

/**
 * Checks whether a value is both a strict closed diagnostic code AND belongs to the allowlisted code namespaces/catalog.
 *
 * @param {unknown} code
 * @returns {boolean}
 */
function isAllowedDiagnosticCode(code) {
  return isStrictDiagnosticCode(code) && isAllowedMessageCode(code);
}

function extractCodeFromMessage(rawMsg) {
  return mapSysOrClosedCode(rawMsg);
}

function extractHttpStatusFromInput(obj) {
  if (Object.hasOwn(obj, 'httpStatus')) {
    const s = normalizeHttpStatus(obj.httpStatus);
    if (s !== null) return s;
  }
  if (Object.hasOwn(obj, 'status')) {
    const s = normalizeHttpStatus(obj.status);
    if (s !== null) return s;
  }
  if (Object.hasOwn(obj, 'statusCode')) {
    return normalizeHttpStatus(obj.statusCode);
  }
  return null;
}

const DIAGNOSTIC_CATEGORY_RULES = Object.freeze([
  { tokens: ['TIMEOUT', 'ABORTED'], category: 'timeout', retryable: true },
  { tokens: ['RATE_LIMIT', 'QUOTA'], category: 'rate_limit', retryable: true },
  { tokens: ['AUTH', 'SECRET_NOT_FOUND'], category: 'auth', retryable: false },
  { tokens: ['FORBIDDEN', 'DENIED', 'NOT_ALLOWED', 'NOT_DECLARED'], category: 'permission', retryable: false },
  { tokens: ['INVALID', 'MALFORMED', 'CORRUPTED', 'REQUIRED', 'TOO_LARGE'], category: 'validation', retryable: false },
  { tokens: ['UNAVAILABLE', 'NOT_FOUND', 'OVERLOADED', 'DESKTOP_ONLY'], category: 'unavailable', retryable: true },
  { tokens: ['ERR_FS_', 'WRITE_FAILED', 'READ_FAILED'], category: 'filesystem', retryable: true },
  { tokens: ['ERR_NET_', 'REQUEST_FAILED'], category: 'network', retryable: true },
]);

function extractCodeFromNamedFields(obj) {
  for (const field of ['code', 'reason']) {
    if (Object.hasOwn(obj, field) && typeof obj[field] === 'string') {
      const mapped = mapSysOrClosedCode(obj[field]);
      if (mapped) return mapped;
    }
  }
  return null;
}

function readSafeErrorProperty(obj, prop, isErrorLike) {
  if (!isErrorLike && !Object.hasOwn(obj, prop)) return null;
  try {
    return typeof obj[prop] === 'string' ? obj[prop] : null;
  } catch (_err) {
    return null;
  }
}

function extractCodeFromObject(obj) {
  const direct = extractCodeFromNamedFields(obj);
  if (direct) return direct;
  const isErrorLike = obj instanceof Error || (typeof DOMException === 'function' && obj instanceof DOMException);
  const errName = readSafeErrorProperty(obj, 'name', isErrorLike);
  if (errName === 'AbortError') return 'ERR_NET_ABORTED';
  if (errName === 'TimeoutError') return 'ERR_NET_TIMEOUT';
  const errMsg = readSafeErrorProperty(obj, 'message', isErrorLike);
  return errMsg ? extractCodeFromMessage(errMsg) : null;
}

function classifyHttpStatusFallback(status) {
  if (status === 401) return { code: 'ERR_AUTH_REQUIRED', category: 'auth', retryable: false };
  if (status === 403) return { code: 'ERR_PERMISSION_DENIED', category: 'permission', retryable: false };
  if (status === 408 || status === 504) return { code: 'ERR_TIMEOUT', category: 'timeout', retryable: true };
  if (status === 409 || status === 412) return { code: 'ERR_CONFLICT', category: 'conflict', retryable: true };
  if (status === 429) return { code: 'ERR_RATE_LIMITED', category: 'rate_limit', retryable: true };
  if (status >= 400 && status < 500) return { code: 'ERR_INVALID_REQUEST', category: 'validation', retryable: false };
  return { code: 'ERR_SERVICE_UNAVAILABLE', category: 'unavailable', retryable: true };
}

function inferDiagnosticCategory(code) {
  for (const rule of DIAGNOSTIC_CATEGORY_RULES) {
    if (rule.tokens.some((tok) => code.includes(tok))) {
      return { category: rule.category, retryable: rule.retryable };
    }
  }
  return { category: 'internal', retryable: false };
}

function resolveSanitizeOptions(opts) {
  const validOpts = opts && typeof opts === 'object' ? opts : null;
  const fallbackCode = validOpts && isAllowedDiagnosticCode(validOpts.fallbackCode) ? validOpts.fallbackCode : DEFAULT_FALLBACK_CODE;
  const maxSummaryLength =
    validOpts && Number.isInteger(validOpts.maxSummaryLength)
      ? Math.max(MIN_SUMMARY_LENGTH, Math.min(MAX_SUMMARY_LENGTH, validOpts.maxSummaryLength))
      : DEFAULT_MAX_SUMMARY_LENGTH;
  return { fallbackCode, maxSummaryLength };
}

function extractTargetDiagnosticState(err) {
  const target =
    err && typeof err === 'object' && Object.hasOwn(err, 'diagnostic') && err.diagnostic && typeof err.diagnostic === 'object'
      ? err.diagnostic
      : err;
  if (typeof target === 'string') {
    return { code: mapSysOrClosedCode(target), httpStatus: null, explicitCategory: null, explicitRetryable: null };
  }
  if (!target || typeof target !== 'object') {
    return { code: null, httpStatus: null, explicitCategory: null, explicitRetryable: null };
  }
  const explicitCategory =
    Object.hasOwn(target, 'category') && DIAGNOSTIC_CATEGORY_SET.has(target.category) ? target.category : null;
  const explicitRetryable =
    Object.hasOwn(target, 'retryable') && typeof target.retryable === 'boolean' ? target.retryable : null;
  return {
    code: extractCodeFromObject(target),
    httpStatus: extractHttpStatusFromInput(target),
    explicitCategory,
    explicitRetryable,
  };
}

/**
 * Local Fail-Closed Allowlist error sanitizer symmetric with Extenra v5.0.0 `ctx.security.sanitizeError(err, opts?)`.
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
    const httpMatch = HTTP_STATUS_IN_CODE_RE.exec(code);
    if (httpMatch) httpStatus = normalizeHttpStatus(Number(httpMatch[1]));
  }
  if (!code && httpStatus !== null && httpStatus >= 400) {
    code = classifyHttpStatusFallback(httpStatus).code;
  }

  const finalCode = code || fallbackCode;
  const inferred = inferDiagnosticCategory(finalCode);
  const category = state.explicitCategory || inferred.category;
  const retryable = state.explicitRetryable !== null ? state.explicitRetryable : inferred.retryable;
  const rawSummary = CATEGORY_DEFAULT_SUMMARY[category] || CATEGORY_DEFAULT_SUMMARY.internal;
  const safeSummary = rawSummary.length > maxSummaryLength ? rawSummary.slice(0, maxSummaryLength) : rawSummary;

  return Object.freeze({
    code: finalCode,
    reason: finalCode,
    category,
    httpStatus,
    retryable,
    safeSummary,
  });
}

// ============================================================================
// Lightweight Linear O(N) Best-Effort Redactor (Diagnostics & Standalone Fallback)
// ============================================================================

const REDACTED_MARKER = '[REDACTED]';
const PEM_BEGIN_MARKER = '-----BEGIN ';
const PEM_KEY_MARKER = 'PRIVATE KEY-----';
const PEM_END_MARKER = '-----END ';
const PURE_STRUCTURAL_PUNCT_RE = /^[\s:,{}\[\]]+$/;
const NON_SECRET_LITERALS = new Set(['null', 'true', 'false', 'undefined', 'bearer', 'basic']);

const AUTH_COOKIE_HEADER_RE =
  /(^|[^A-Za-z0-9_-]|\\[nrt])(authorization|proxy-authorization|cookie)([ \t]*:[ \t]*)([^\r\n"'{}\\|]{1,512})/gi;
const BEARER_SCHEME_LINEAR_RE =
  /(^|[^A-Za-z0-9_-]|\\[nrt])(Bearer|Basic)([ \t]+)(?:"([^"\s\r\n]{1,512})"|'([^'\s\r\n]{1,512})'|(\[REDACTED\]|[^\s"',;}\])\\]{4,512}))/gi;
const QUERY_SECRET_LINEAR_RE = new RegExp(
  `([?&#;]|%3[fF]|%26|%3[bB]|%23)(${SECRET_QUERY_ALT}|(?:x(?:[_-]|%5[fF]|%2[dD]))?api(?:[_-]|%5[fF]|%2[dD])?key|auth(?:[_-]|%5[fF]|%2[dD])?token|api(?:[_-]|%5[fF]|%2[dD])?token|access(?:[_-]|%5[fF]|%2[dD])?token|refresh(?:[_-]|%5[fF]|%2[dD])?token|client(?:[_-]|%5[fF]|%2[dD])?secret)(=|%3[dD])((?:(?!%26|%3[bB]|%23|%3[fF])[^?&#;\\s"'<>\\\\]){1,512})`,
  'gi'
);
const QUOTED_KEY_ASSIGN_RE = /(\\{0,4})(["'])([A-Za-z][A-Za-z0-9_-]{1,31})\1\2([ \t]*[:=][ \t\r\n]{0,16})/g;
const QUOTED_VALUE_SCHEME_RE = /^(Bearer|Basic)([ \t]+)([^\s"',;}\]\r\n\\]{1,512})/i;
const KV_SECRET_NAME_ALT =
  `${SECRET_HEADER_ALT}|x-apikey|apikey|x-token|x-key|x-password|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret|password|secret|token`;
const UNQUOTED_KV_SECRET_RE = new RegExp(
  `(^|[^A-Za-z0-9_-]|--|\\\\[nrt])(${KV_SECRET_NAME_ALT})([ \\t]*[:=][ \\t]*)(?:"(?![ \\t]+[A-Za-z0-9_.-]{1,64}[=:]")([^"\\r\\n]{1,512})"|'(?![ \\t]+[A-Za-z0-9_.-]{1,64}[=:]')([^'\\r\\n]{1,512})'|(\\[REDACTED\\]|[^\\s&;,"'<>}\\]\\)\\r\\n\\\\|]{1,512}))`,
  'gi'
);
const JWT_LINEAR_RE = /(^|[^A-Za-z0-9_-]|\\[nrt])(eyJ[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{4,512})\b/g;
const KNOWN_TOKEN_PREFIX_LINEAR_RE =
  /(^|[^A-Za-z0-9_]|\\[nrt])(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9._~+|%!*$^@/=:-]{8,160}|AIza[A-Za-z0-9._~+|%!*$^@/=:-]{12,128}|gsk_[A-Za-z0-9._~+|%!*$^@/=:-]{8,128}|xai-[A-Za-z0-9._~+|%!*$^@/=:-]{8,128}|gh[pousr]_[A-Za-z0-9]{20,100}|github_pat_[A-Za-z0-9_]{20,120}|xox[baprs]-[A-Za-z0-9-]{10,128}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/g;

function isSentinelRedactedValue(raw) {
  if (!raw) return false;
  if (raw === 'REDACTED' || raw === REDACTED_MARKER || raw === 'REDACTED:REDACTED' || raw === '[REDACTED]:[REDACTED]') {
    return true;
  }
  if (raw.length < 4) return false;
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) !== 0x2022) return false;
  }
  return true;
}

function redactPemBlocksLinear(text) {
  let pos = text.indexOf(PEM_BEGIN_MARKER);
  if (pos === -1) return text;
  let out = '';
  let cursor = 0;
  while (pos !== -1) {
    const headerEnd = text.indexOf(PEM_KEY_MARKER, pos);
    if (headerEnd === -1 || headerEnd - pos > 64) {
      pos = text.indexOf(PEM_BEGIN_MARKER, pos + PEM_BEGIN_MARKER.length);
      continue;
    }
    const endMarkerPos = text.indexOf(PEM_END_MARKER, headerEnd + PEM_KEY_MARKER.length);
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

function isUrlAuthorityStop(code) {
  return (
    code <= 0x20 ||
    code === 0x22 ||
    code === 0x27 ||
    code === 0x2f ||
    code === 0x3f ||
    code === 0x23 ||
    code === 0x5c ||
    code === 0x3c ||
    code === 0x3e ||
    code === 0x29 ||
    code === 0x5d ||
    code === 0x7d
  );
}

function redactUrlUserinfoLinear(text) {
  let schemeIdx = text.indexOf('://');
  if (schemeIdx === -1) return text;
  let out = '';
  let cursor = 0;
  while (schemeIdx !== -1) {
    const authStart = schemeIdx + 3;
    let authEnd = authStart;
    let atIdx = -1;
    while (authEnd < text.length && !isUrlAuthorityStop(text.charCodeAt(authEnd))) {
      if (text.charCodeAt(authEnd) === 0x40) atIdx = authEnd;
      authEnd += 1;
    }
    if (atIdx > authStart) {
      const userinfo = text.slice(authStart, atIdx);
      if (!isSentinelRedactedValue(userinfo)) {
        out += text.slice(cursor, authStart) + REDACTED_MARKER;
        cursor = atIdx;
      }
    }
    schemeIdx = text.indexOf('://', authEnd);
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

function findQuotedValueEnd(text, contentStart, quoteCode, expectedBs) {
  const limit = Math.min(text.length, contentStart + 512);
  let i = contentStart;
  while (i < limit) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) return { contentEnd: i, nextPos: i };
    if (c === quoteCode) {
      const bsCount = countTrailingBackslashes(text, i);
      if (bsCount === expectedBs) {
        return { contentEnd: i - expectedBs, nextPos: i + 1 };
      }
    }
    i += 1;
  }
  return { contentEnd: limit, nextPos: limit };
}

function matchQuotedFieldValue(text, valPos, keyBs) {
  const bsCount = Math.min(4, countBackslashes(text, valPos));
  const quoteIdx = valPos + bsCount;
  if (quoteIdx < text.length && isQuoteCode(text.charCodeAt(quoteIdx))) {
    if (keyBs > 0 && bsCount < keyBs) return null;
    const contentStart = quoteIdx + 1;
    const { contentEnd, nextPos } = findQuotedValueEnd(text, contentStart, text.charCodeAt(quoteIdx), bsCount);
    if (contentEnd <= contentStart) return null;
    const inner = text.slice(contentStart, contentEnd);
    if (PURE_STRUCTURAL_PUNCT_RE.test(inner) || isSentinelRedactedValue(inner)) return null;
    return { start: contentStart, end: contentEnd, nextPos };
  }
  const schemeMatch = QUOTED_VALUE_SCHEME_RE.exec(text.slice(valPos, valPos + 540));
  if (!schemeMatch || isSentinelRedactedValue(schemeMatch[3])) return null;
  const tokStart = valPos + schemeMatch[1].length + schemeMatch[2].length;
  const tokEnd = tokStart + schemeMatch[3].length;
  return { start: tokStart, end: tokEnd, nextPos: tokEnd };
}

/**
 * Masks quoted and JSON-escaped secret key-value fields in linear time.
 *
 * @param {string} str
 * @returns {string}
 */
function redactQuotedSecretFields(str) {
  const text = String(str == null ? '' : str);
  if (!text || (text.indexOf('"') === -1 && text.indexOf("'") === -1)) return text;
  QUOTED_KEY_ASSIGN_RE.lastIndex = 0;
  let out = '';
  let lastCopied = 0;
  let match = QUOTED_KEY_ASSIGN_RE.exec(text);
  while (match !== null) {
    if (isForbiddenSecretHeaderName(match[3])) {
      const valPos = match.index + match[0].length;
      const hit = matchQuotedFieldValue(text, valPos, match[1].length);
      if (hit) {
        out += text.slice(lastCopied, hit.start) + REDACTED_MARKER;
        lastCopied = hit.end;
        QUOTED_KEY_ASSIGN_RE.lastIndex = hit.nextPos;
      }
    }
    match = QUOTED_KEY_ASSIGN_RE.exec(text);
  }
  return lastCopied === 0 ? text : out + text.slice(lastCopied);
}

function isAlreadyRedactedSchemeValue(val) {
  const lower = val.toLowerCase();
  if (!lower.startsWith('bearer ') && !lower.startsWith('basic ')) return false;
  const rest = val.slice(val.indexOf(' ') + 1).trim();
  const unquoted =
    (rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"))
      ? rest.slice(1, -1)
      : rest;
  return isSentinelRedactedValue(unquoted);
}

function redactAuthOrCookieHeader(full, prefix, headerName, sep, rawVal) {
  const val = rawVal.trim();
  if (!val || isSentinelRedactedValue(val) || isAlreadyRedactedSchemeValue(val)) return full;
  if (val.includes(REDACTED_MARKER)) {
    const lowerVal = val.toLowerCase();
    if (lowerVal.startsWith('bearer ') || lowerVal.startsWith('basic ')) return full;
  }
  const lowerVal = val.toLowerCase();
  if (lowerVal.startsWith('bearer ') || lowerVal.startsWith('basic ')) {
    const scheme = val.slice(0, val.indexOf(' '));
    return `${prefix}${headerName}${sep}${scheme} ${REDACTED_MARKER}`;
  }
  return `${prefix}${headerName}${sep}${REDACTED_MARKER}`;
}

function redactKvSecretMatch(full, prefix, key, sep, dq, sq, bare) {
  if (dq !== undefined) {
    if (PURE_STRUCTURAL_PUNCT_RE.test(dq) || isSentinelRedactedValue(dq)) return full;
    return `${prefix}${key}${sep}"${REDACTED_MARKER}"`;
  }
  if (sq !== undefined) {
    if (PURE_STRUCTURAL_PUNCT_RE.test(sq) || isSentinelRedactedValue(sq)) return full;
    return `${prefix}${key}${sep}'${REDACTED_MARKER}'`;
  }
  if (!bare || isSentinelRedactedValue(bare) || NON_SECRET_LITERALS.has(bare.toLowerCase())) return full;
  return `${prefix}${key}${sep}${REDACTED_MARKER}`;
}

function redactBearerSchemeMatch(full, prefix, scheme, ws, dq, sq, bare) {
  const val = dq || sq || bare || '';
  if (PURE_STRUCTURAL_PUNCT_RE.test(val) || isSentinelRedactedValue(val)) return full;
  if (dq) return `${prefix}${scheme}${ws}"${REDACTED_MARKER}"`;
  if (sq) return `${prefix}${scheme}${ws}'${REDACTED_MARKER}'`;
  return `${prefix}${scheme}${ws}${REDACTED_MARKER}`;
}

function redactQuerySecretMatch(full, delim, key, eq, val) {
  return isSentinelRedactedValue(val) ? full : `${delim}${key}${eq}${REDACTED_MARKER}`;
}

function applyOptionalHostRedactor(out, hostRedactFn) {
  if (typeof hostRedactFn !== 'function') return out;
  try {
    const hostOut = hostRedactFn(out);
    return typeof hostOut === 'string' ? hostOut : out;
  } catch (_err) {
    return out;
  }
}

/**
 * Lightweight O(N) best-effort fallback redactor for diagnostics and standalone mode.
 * Preserves `'REDACTED'`, `'[REDACTED]'`, and bullet mask sentinel idempotency,
 * optionally chaining an Extenra host redactor.
 *
 * @param {unknown} text
 * @param {((masked: string) => string) | null} [hostRedactFn=null]
 * @returns {string}
 */
function redactSensitiveText(text, hostRedactFn = null) {
  if (text === null || text === undefined) return '';
  let out = String(text);
  if (!out) return '';

  out = redactPemBlocksLinear(out);
  out = redactUrlUserinfoLinear(out);
  out = out.replace(QUERY_SECRET_LINEAR_RE, redactQuerySecretMatch);
  out = redactQuotedSecretFields(out);
  out = out.replace(BEARER_SCHEME_LINEAR_RE, redactBearerSchemeMatch);
  out = out.replace(AUTH_COOKIE_HEADER_RE, redactAuthOrCookieHeader);
  out = out.replace(UNQUOTED_KV_SECRET_RE, redactKvSecretMatch);
  out = out.replace(JWT_LINEAR_RE, `$1${REDACTED_MARKER}`);
  out = out.replace(KNOWN_TOKEN_PREFIX_LINEAR_RE, `$1${REDACTED_MARKER}`);

  return applyOptionalHostRedactor(out, hostRedactFn);
}

module.exports = {
  CANONICAL_SECRET_KEY_NAMES,
  FORBIDDEN_SECRET_KEY_SET,
  SECRET_QUERY_PARAM_NAMES,
  SECRET_HEADER_NAMES,
  SECRET_HEADER_RE,
  SECRET_QUERY_RE,
  REDACT_SECRET_QUERY_RE,
  REDACT_SECRET_RE,
  STRICT_DIAGNOSTIC_CODE_RE,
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
  extractBaseReasonCode,
  sanitizeErrorLocal,
  redactQuotedSecretFields,
  redactSensitiveText,
};
