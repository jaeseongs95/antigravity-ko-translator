'use strict';

/**
 * Shared canonical secret policy & linear-time secret redaction helpers
 * (Core Layer — zero DOM or vendor dependencies).
 *
 * Single source of truth for:
 * - The 9 canonical plaintext secret field names (+ hyphen/underscore variants) forbidden in persisted settings
 * - Forbidden secret HTTP header names (canonical + x-prefixed + cookie variants)
 * - Cycle/DAG-safe prototype-pollution key detection (`WeakMap` min-depth + `Object.getOwnPropertyNames`)
 * - Linear-time RFC 3986 URL userinfo credential redaction (`scheme://userinfo@authority`)
 * - Linear-time URL query/fragment/matrix/form secret parameter detection & redaction
 *   (?, &, #, ;, %3B, %26, %3F, %23, %3D, double-encoded %25XX, percent/plus keys, bracket/array/dot keys)
 * - Linear-time redaction across multi-field JSON (single/double/mixed/escaped quotes with multi-depth quote tracking),
 *   JSON-escaped whitespace (\n/\r/\t/\u000a) & CLI flag (--password= / -password) boundaries,
 *   RFC 9110 Authorization/Proxy-Authorization schemes (Bearer/Basic/Token/ApiKey/Digest/OAuth/MAC/Hawk/VAPID/AWS/custom),
 *   multi-cookie headers, early-delimiter API key prefixes, and unquoted secret headers.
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

const COOKIE_HEADER_SET = new Set(['cookie', 'cookie2', 'set_cookie']);
const AUTH_HEADER_SET = new Set(['authorization', 'proxy_authorization', 'x_authorization']);
const SINGLE_DASH_CLI_SECRET_FLAGS = new Set([
  'password',
  'token',
  'secret',
  'apikey',
  'api_key',
  'accesstoken',
  'access_token',
  'auth_token',
  'authorization',
  'x_api_key',
]);
const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const SINGLE_TOKEN_AUTH_SCHEMES = new Set([
  'bearer',
  'basic',
  'token',
  'apikey',
  'api-key',
  'bot',
  'ssws',
  'negotiate',
  'ntlm',
  'aws',
  'dpop',
]);

const PARAM_LIST_AUTH_SCHEMES = new Set([
  'digest',
  'oauth',
  'mac',
  'hawk',
  'vapid',
  'signature',
  'hoba',
  'mutual',
  'scram-sha-256',
  'aws4-hmac-sha256',
  'sharedaccesssignature',
]);

const JSON_LITERAL_KEYWORDS = new Set(['null', 'true', 'false']);
const JSON_ESCAPE_WHITESPACE_CODES = new Set([110, 114, 116, 102, 98, 118]); // n, r, t, f, b, v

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

function isAsciiLetter(code) {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function isAsciiWordOrHyphenChar(code) {
  return (
    isAsciiLetter(code) ||
    (code >= 48 && code <= 57) ||
    code === 95 || // _
    code === 45 // -
  );
}

function isSchemeChar(code) {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 43 || code === 45 || code === 46;
}

function isAuthSchemeNameChar(code) {
  return isAsciiWordOrHyphenChar(code) || code === 46 || code === 43; // . +
}

function isQuotedSecretKeyChar(code) {
  return isAsciiWordOrHyphenChar(code) || code === 91 || code === 93 || code === 37 || code === 46;
}

function isUrlParamKeyChar(code) {
  return isQuotedSecretKeyChar(code) || code === 43; // +
}

const EXTRA_TOKEN_CHAR_CODES = new Set([
  46, // .
  126, // ~
  43, // +
  47, // /
  61, // =
  58, // :
  124, // |
  37, // %
  33, // !
  36, // $
  42, // *
  94, // ^
  64, // @
]);

function isTokenChar(code) {
  return isAsciiWordOrHyphenChar(code) || EXTRA_TOKEN_CHAR_CODES.has(code);
}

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
  const once = decodeUrlKeyOnce(raw);
  return once.indexOf('%') !== -1 ? decodeUrlKeyOnce(once) : once;
}

function normalizeSecretSegment(seg) {
  const trimmed = seg.trim().toLowerCase();
  return trimmed.indexOf('-') !== -1 ? trimmed.replaceAll('-', '_') : trimmed;
}

function isSecretParamSegment(seg) {
  if (!seg || seg.length < 3) return false;
  const norm = normalizeSecretSegment(seg);
  return Boolean(norm && NORMALIZED_SECRET_PARAM_SET.has(norm));
}

function hasSecretSubsegment(decoded, checkFn) {
  const n = decoded.length;
  let segStart = 0;
  for (let i = 0; i <= n; i += 1) {
    const code = i < n ? decoded.charCodeAt(i) : 46;
    if (code === 91 || code === 93 || code === 46) {
      if (i > segStart && checkFn(decoded.slice(segStart, i))) {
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

function isSecretJsonFieldKey(rawKey) {
  return isForbiddenSecretHeaderName(rawKey) || isSecretCompositeParamKey(rawKey);
}

function isHexPairAt(str, pos, hiCode, loUpper, loLower) {
  if (pos + 1 >= str.length || str.charCodeAt(pos) !== hiCode) return false;
  const c2 = str.charCodeAt(pos + 1);
  return c2 === loUpper || c2 === loLower;
}

function isPctHexPair(str, pos, hiCode, loUpper, loLower) {
  return pos + 2 < str.length && str.charCodeAt(pos) === 37 && isHexPairAt(str, pos + 1, hiCode, loUpper, loLower);
}

function isDoublePctHexPair(str, pos, hiCode, loUpper, loLower) {
  return (
    pos + 4 < str.length &&
    str.charCodeAt(pos) === 37 &&
    isHexPairAt(str, pos + 1, 50, 53, 53) &&
    isHexPairAt(str, pos + 3, hiCode, loUpper, loLower)
  );
}

function isEncodedDelimiterHexAt(str, hexPos) {
  return (
    isHexPairAt(str, hexPos, 51, 66, 98) || // 3B (;)
    isHexPairAt(str, hexPos, 50, 54, 54) || // 26 (&)
    isHexPairAt(str, hexPos, 51, 70, 102) || // 3F (?)
    isHexPairAt(str, hexPos, 50, 51, 51) // 23 (#)
  );
}

function getUrlParamDelimiterLength(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 38 || ch === 59 || ch === 35 || ch === 63) return 1;
  if (ch !== 37) return 0;
  if (isEncodedDelimiterHexAt(str, pos + 1)) return 3;
  if (isHexPairAt(str, pos + 1, 50, 53, 53) && isEncodedDelimiterHexAt(str, pos + 3)) return 5; // %25XX
  return 0;
}

function getUrlParamEqualsLength(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 61) return 1;
  if (ch !== 37) return 0;
  if (isHexPairAt(str, pos + 1, 51, 68, 100)) return 3; // %3D
  if (isHexPairAt(str, pos + 1, 50, 53, 53) && isHexPairAt(str, pos + 3, 51, 68, 100)) return 5; // %253D
  return 0;
}

const URL_AUTHORITY_STOP_CODES = new Set([
  34, // "
  35, // #
  38, // &
  39, // '
  40, // (
  41, // )
  44, // ,
  47, // /
  59, // ;
  60, // <
  62, // >
  63, // ?
  92, // \
  93, // ]
  96, // `
  123, // {
  125, // }
  127,
]);

function hasValidUrlSchemeBefore(str, colonPos) {
  if (colonPos < 2) return false;
  let start = colonPos;
  const minStart = Math.max(0, colonPos - 16);
  while (start > minStart && isSchemeChar(str.charCodeAt(start - 1))) {
    start -= 1;
  }
  if (start > 0 && isSchemeChar(str.charCodeAt(start - 1))) return false;
  const len = colonPos - start;
  if (len < 2 || !isAsciiLetter(str.charCodeAt(start))) return false;
  if (start > 0 && str.charCodeAt(start - 1) === 92 && len >= 3 && JSON_ESCAPE_WHITESPACE_CODES.has(str.charCodeAt(start))) {
    return isAsciiLetter(str.charCodeAt(start + 1));
  }
  return true;
}

function matchEscapedDoubleSlashAfterColon(str, pos) {
  const bs1 = countBackslashes(str, pos + 1);
  const slash1 = pos + 1 + bs1;
  if (slash1 >= str.length || str.charCodeAt(slash1) !== 47) return null;
  const bs2 = countBackslashes(str, slash1 + 1);
  const slash2 = slash1 + 1 + bs2;
  if (bs2 !== bs1 || slash2 >= str.length || str.charCodeAt(slash2) !== 47) return null;
  return { sepLen: slash2 + 1 - pos, encodedLevel: 0 };
}

function matchUrlSchemeSeparator(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 58) {
    return matchEscapedDoubleSlashAfterColon(str, pos);
  }
  if (ch !== 37) return null;
  if (
    isPctHexPair(str, pos, 51, 65, 97) && // %3A
    isPctHexPair(str, pos + 3, 50, 70, 102) && // %2F
    isPctHexPair(str, pos + 6, 50, 70, 102) // %2F
  ) {
    return { sepLen: 9, encodedLevel: 1 };
  }
  if (
    isDoublePctHexPair(str, pos, 51, 65, 97) && // %253A
    isDoublePctHexPair(str, pos + 5, 50, 70, 102) && // %252F
    isDoublePctHexPair(str, pos + 10, 50, 70, 102) // %252F
  ) {
    return { sepLen: 15, encodedLevel: 2 };
  }
  return null;
}

function isEncodedAuthorityStopHexAt(str, hexPos) {
  return (
    isHexPairAt(str, hexPos, 50, 70, 102) || // 2F (/)
    isHexPairAt(str, hexPos, 50, 48, 48) || // 20 (space)
    isHexPairAt(str, hexPos, 48, 57, 57) || // 09 (\t)
    isHexPairAt(str, hexPos, 48, 65, 97) || // 0A (\n)
    isHexPairAt(str, hexPos, 48, 68, 100) || // 0D (\r)
    isHexPairAt(str, hexPos, 50, 50, 50) || // 22 (")
    isHexPairAt(str, hexPos, 50, 55, 55) || // 27 (')
    isHexPairAt(str, hexPos, 53, 68, 100) // 5D (])
  );
}

function isEncodedAuthorityStop(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch <= 32 || URL_AUTHORITY_STOP_CODES.has(ch)) return true;
  if (ch !== 37) return false;
  if (getUrlParamDelimiterLength(str, pos) > 0 || isEncodedAuthorityStopHexAt(str, pos + 1)) return true;
  return isHexPairAt(str, pos + 1, 50, 53, 53) && isEncodedAuthorityStopHexAt(str, pos + 3);
}

function scanPlainAuthorityUserinfo(str, authStart) {
  const n = str.length;
  let p = authStart;
  let lastAt = -1;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (ch <= 32 || URL_AUTHORITY_STOP_CODES.has(ch)) break;
    if (ch === 64) lastAt = p;
    p += 1;
  }
  return { lastAt, nextPos: p };
}

function scanEncodedAuthorityUserinfo(str, authStart, encodedLevel) {
  const n = str.length;
  let p = authStart;
  let lastAt = -1;
  while (p < n && !isEncodedAuthorityStop(str, p)) {
    const ch = str.charCodeAt(p);
    if (ch === 64) {
      lastAt = p;
      p += 1;
      continue;
    }
    if (ch === 37 && isPctHexPair(str, p, 52, 48, 48)) {
      lastAt = p;
      p += 3;
      continue;
    }
    if (encodedLevel === 2 && ch === 37 && isDoublePctHexPair(str, p, 52, 48, 48)) {
      lastAt = p;
      p += 5;
      continue;
    }
    p += 1;
  }
  return { lastAt, nextPos: p };
}

function redactUrlUserinfoLinear(str) {
  const n = str.length;
  let out = '';
  let lastCopied = 0;
  let i = 0;

  while (i < n) {
    const ch = str.charCodeAt(i);
    if (ch !== 58 && ch !== 37) {
      i += 1;
      continue;
    }
    const sep = matchUrlSchemeSeparator(str, i);
    if (!sep || !hasValidUrlSchemeBefore(str, i)) {
      i += 1;
      continue;
    }
    const authStart = i + sep.sepLen;
    const { lastAt, nextPos } = sep.encodedLevel > 0
      ? scanEncodedAuthorityUserinfo(str, authStart, sep.encodedLevel)
      : scanPlainAuthorityUserinfo(str, authStart);
    if (lastAt > authStart && !str.startsWith('[REDACTED]', authStart)) {
      out += str.slice(lastCopied, authStart) + '[REDACTED]';
      lastCopied = lastAt;
    }
    i = Math.max(nextPos, authStart);
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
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

const URL_PARAM_STOP_CODES = new Set([
  127,
  38, // &
  59, // ;
  35, // #
  63, // ?
  34, // "
  39, // '
  60, // <
  62, // >
  92, // \
]);

const FORM_PARAM_BOUNDARY_CODES = new Set([
  9, // \t
  10, // \n
  13, // \r
  32, // space
  34, // "
  39, // '
  40, // (
  44, // ,
  58, // :
  61, // =
  91, // [
  123, // {
  124, // |
]);

function isUrlParamValueStop(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch <= 32 || URL_PARAM_STOP_CODES.has(ch)) return true;
  return ch === 37 && getUrlParamDelimiterLength(str, pos) > 0;
}

function isUrlParamKeyStop(str, pos) {
  const ch = str.charCodeAt(pos);
  if (!isUrlParamKeyChar(ch)) return true;
  return ch === 37 && (getUrlParamDelimiterLength(str, pos) > 0 || getUrlParamEqualsLength(str, pos) > 0);
}

function hasFormKeySpecialChar(rawKey) {
  for (let i = 0; i < rawKey.length; i += 1) {
    const ch = rawKey.charCodeAt(i);
    if (ch === 37 || ch === 91 || ch === 93 || ch === 46 || ch === 43) return true;
  }
  return false;
}

function isFormParamStartBoundary(str, pos) {
  if (pos === 0) return true;
  const prev = str.charCodeAt(pos - 1);
  if (FORM_PARAM_BOUNDARY_CODES.has(prev)) return true;
  if (pos >= 2 && str.charCodeAt(pos - 2) === 92 && JSON_ESCAPE_WHITESPACE_CODES.has(prev)) return true;
  if (pos >= 6 && str.charCodeAt(pos - 6) === 92) {
    const esc = str.slice(pos - 5, pos).toLowerCase();
    return esc === 'u000a' || esc === 'u000d' || esc === 'u0009' || esc === 'u0020';
  }
  return false;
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

function skipJsonSpaces(str, pos) {
  let p = pos;
  while (p < str.length) {
    const ch = str.charCodeAt(p);
    if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13) break;
    p += 1;
  }
  return p;
}

function scanUrlParamKeyAndEquals(str, rawStart) {
  const n = str.length;
  const keyStart = skipHorizontalSpaces(str, rawStart);
  let keyEnd = keyStart;
  while (keyEnd < n && !isUrlParamKeyStop(str, keyEnd)) {
    keyEnd += 1;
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

function scanUrlParamValueRange(str, eqEnd) {
  const n = str.length;
  const valStart = skipHorizontalSpaces(str, eqEnd);
  let valEnd = valStart;
  while (valEnd < n && !isUrlParamValueStop(str, valEnd)) {
    valEnd += 1;
  }
  return { valStart, valEnd };
}

function matchSecretUrlParamValue(str, head) {
  if (!isSecretCompositeParamKey(head.rawKey)) {
    return { hit: false, nextPos: head.eqEnd };
  }
  const { valStart, valEnd } = scanUrlParamValueRange(str, head.eqEnd);
  return valEnd > valStart ? { hit: true, valStart, valEnd } : { hit: false, nextPos: head.eqEnd };
}

function tryMatchUrlParamAt(str, i) {
  const sepLen = getUrlParamDelimiterLength(str, i);
  if (sepLen > 0) {
    const keyStart = i + sepLen;
    const head = scanUrlParamKeyAndEquals(str, keyStart);
    return head.matched ? matchSecretUrlParamValue(str, head) : { hit: false, nextPos: Math.max(head.keyEnd, keyStart) };
  }
  if (!isUrlParamKeyChar(str.charCodeAt(i)) || !isFormParamStartBoundary(str, i)) {
    return { hit: false, nextPos: i + 1 };
  }
  const head = scanUrlParamKeyAndEquals(str, i);
  if (!head.matched) {
    return { hit: false, nextPos: Math.max(head.keyEnd, i + 1) };
  }
  if (head.eqLen > 1 || hasFormKeySpecialChar(head.rawKey)) {
    return matchSecretUrlParamValue(str, head);
  }
  return { hit: false, nextPos: Math.max(head.eqEnd, i + 1) };
}

function redactSecretUrlParamsLinear(str) {
  const n = str.length;
  let out = '';
  let lastCopied = 0;
  let i = 0;

  while (i < n) {
    const step = tryMatchUrlParamAt(str, i);
    if (step.hit) {
      out += str.slice(lastCopied, step.valStart) + '[REDACTED]';
      lastCopied = step.valEnd;
      i = step.valEnd;
      continue;
    }
    i = step.nextPos;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
}

const QUOTE_OPEN_CONTEXT_CODES = new Set([
  9, // \t
  10, // \n
  13, // \r
  32, // space
  38, // &
  40, // (
  43, // +
  44, // ,
  58, // :
  59, // ;
  61, // =
  63, // ?
  91, // [
  123, // {
  124, // |
]);

const CLOSING_LOOKAHEAD_CODES = new Set([
  9, // \t
  10, // \n
  13, // \r
  32, // space
  38, // &
  41, // )
  43, // +
  44, // ,
  58, // :
  59, // ;
  63, // ?
  93, // ]
  124, // |
  125, // }
]);

function isOuterStructuralDelimiterAfter(str, pos) {
  const p = skipHorizontalSpaces(str, pos);
  if (p >= str.length) return true;
  const ch = str.charCodeAt(p);
  return ch === 44 || ch === 125 || ch === 93 || ch === 41 || ch === 58 || ch === 59 || ch === 10 || ch === 13;
}

function isClosingQuoteLookahead(str, pos) {
  if (pos >= str.length) return true;
  const ch = str.charCodeAt(pos);
  if (CLOSING_LOOKAHEAD_CODES.has(ch)) return true;
  return ch === 92 && pos + 1 < str.length && JSON_ESCAPE_WHITESPACE_CODES.has(str.charCodeAt(pos + 1));
}

function isContractionApostrophe(str, pos) {
  return pos > 0 && pos + 1 < str.length && isAsciiLetter(str.charCodeAt(pos - 1)) && isAsciiLetter(str.charCodeAt(pos + 1));
}

function canOpenQuoteAt(str, quotePos, quoteCode, bsRun = 0) {
  if (quoteCode === 39 && isContractionApostrophe(str, quotePos)) return false;
  const openStart = quotePos - bsRun;
  if (openStart <= 0 || QUOTE_OPEN_CONTEXT_CODES.has(str.charCodeAt(openStart - 1))) {
    return true;
  }
  if (isOuterStructuralDelimiterAfter(str, quotePos + 1)) return false;
  return !(isAsciiWordOrHyphenChar(str.charCodeAt(openStart - 1)) && isClosingQuoteLookahead(str, quotePos + 1));
}

function createQuoteTracker() {
  return { depths: Object.create(null), counts: Object.create(null) };
}

function resetQuoteTracker(tracker) {
  tracker.depths = Object.create(null);
  tracker.counts = Object.create(null);
}

function clearDeeperQuotes(tracker, minBs) {
  for (const key of Object.keys(tracker.depths)) {
    if (Number(key) > minBs) {
      delete tracker.depths[key];
      delete tracker.counts[key];
    }
  }
}

function resolveEffectiveQuoteDepth(bsRun) {
  let base = 1;
  while ((bsRun + 1) % (base * 2) === 0) {
    base *= 2;
  }
  return base - 1;
}

function isFollowedByAssignmentWord(str, pos) {
  if (pos >= str.length || !isAsciiWordOrHyphenChar(str.charCodeAt(pos))) return false;
  const wEnd = scanWordEnd(str, pos);
  if (wEnd >= str.length) return false;
  const sep = str.charCodeAt(wEnd);
  return sep === 61 || sep === 58;
}

function isMatchingEscapedCloseAt(str, afterBs, run, quoteCode, depthBs) {
  if (afterBs >= str.length || str.charCodeAt(afterBs) !== quoteCode) return -1;
  return resolveEffectiveQuoteDepth(run) === depthBs && isClosingQuoteLookahead(str, afterBs + 1) ? 1 : 0;
}

function hasBoundedNestedCloseQuote(str, start, quoteCode, depthBs) {
  const limit = Math.min(str.length, start + 64);
  let p = start;
  while (p < limit) {
    const ch = str.charCodeAt(p);
    if (ch === 10 || ch === 13 || ch === 61) return false;
    if (ch === quoteCode) {
      return depthBs === 0 && isClosingQuoteLookahead(str, p + 1);
    }
    if (ch !== 92) {
      p += 1;
      continue;
    }
    const run = countBackslashes(str, p);
    const match = isMatchingEscapedCloseAt(str, p + run, run, quoteCode, depthBs);
    if (match >= 0) return match === 1;
    p += run;
  }
  return false;
}

function isNestedSameQuoteOpen(str, quotePos, quoteCode, bsRun, depthBs) {
  const openStart = quotePos - bsRun;
  if (openStart <= 0) return false;
  const prev = str.charCodeAt(openStart - 1);
  if (prev !== 32 && prev !== 9) return false;
  if (isClosingQuoteLookahead(str, quotePos + 1)) return false;
  const next = str.charCodeAt(quotePos + 1);
  if (next === 34 || next === 39 || next === 92) return false;
  if (isFollowedByAssignmentWord(str, quotePos + 1)) return false;
  return hasBoundedNestedCloseQuote(str, quotePos + 1, quoteCode, depthBs);
}

function advanceQuoteTracker(tracker, str, quotePos, quoteCode, bsRun) {
  const depthBs = resolveEffectiveQuoteDepth(bsRun);
  if (depthBs > 0 && !tracker.depths[0]) return;
  const current = tracker.depths[depthBs] || 0;
  if (current === 0) {
    if (canOpenQuoteAt(str, quotePos, quoteCode, bsRun)) {
      tracker.depths[depthBs] = quoteCode;
      tracker.counts[depthBs] = 1;
    }
    return;
  }
  if (current !== quoteCode) return;
  if (isNestedSameQuoteOpen(str, quotePos, quoteCode, bsRun, depthBs)) {
    tracker.counts[depthBs] = (tracker.counts[depthBs] || 1) + 1;
    return;
  }
  const remaining = (tracker.counts[depthBs] || 1) - 1;
  if (remaining > 0) {
    tracker.counts[depthBs] = remaining;
    return;
  }
  delete tracker.depths[depthBs];
  delete tracker.counts[depthBs];
  clearDeeperQuotes(tracker, depthBs);
}

function isLikelyClosingQuote(str, quotePos, quoteCode, valBs, tracker) {
  if (isOuterStructuralDelimiterAfter(str, quotePos + 1)) return true;
  if (!tracker) return false;
  const depthBs = resolveEffectiveQuoteDepth(valBs);
  if ((tracker.depths[depthBs] || 0) === quoteCode) return true;
  const outerD0 = tracker.depths[0] || 0;
  return Boolean(
    valBs > 0 &&
      outerD0 !== 0 &&
      quotePos + 1 < str.length &&
      str.charCodeAt(quotePos + 1) === outerD0 &&
      isClosingQuoteLookahead(str, quotePos + 2)
  );
}

function countBackslashes(str, pos) {
  let p = pos;
  while (p < str.length && str.charCodeAt(p) === 92) {
    p += 1;
  }
  return p - pos;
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

function isPowerOfTwoPositive(num) {
  let v = num;
  while (v > 1 && v % 2 === 0) {
    v /= 2;
  }
  return v === 1;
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

function readSchemeWord(str, pos) {
  let end = pos;
  while (end < str.length && isAuthSchemeNameChar(str.charCodeAt(end))) {
    end += 1;
  }
  return end > pos ? { wordLower: str.slice(pos, end).toLowerCase(), end } : null;
}

function isPrecededByEquals(str, pos, minPos) {
  let prev = pos - 1;
  while (prev >= minPos && (str.charCodeAt(prev) === 32 || str.charCodeAt(prev) === 9)) {
    prev -= 1;
  }
  return prev >= minPos && str.charCodeAt(prev) === 61;
}

function isEscapedLineBreakAt(str, afterBs, bs, q) {
  if ((bs === 1 || bs === 2) && (q === 110 || q === 114)) return true;
  if (bs === 1 && q === 117) {
    const slice = str.slice(afterBs, afterBs + 5).toLowerCase();
    return slice === 'u000a' || slice === 'u000d';
  }
  return false;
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
  const quoted = scanEscapedQuotedValue(str, afterBs + 1, q, bs, tracker ? tracker.depths[0] || 0 : 0);
  return quoted.nextPos > p ? quoted.nextPos : afterBs + 1;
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
    const quoted = scanEscapedQuotedValuePlain(str, p + 1, ch, tracker ? tracker.depths[0] || 0 : 0);
    return quoted.nextPos > p + 1 ? quoted.nextPos : -1;
  }
  return p + 1;
}

function scanParamListAuthValue(str, startPos, tracker = null) {
  const n = str.length;
  let p = startPos;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (ch === 10 || ch === 13 || ch === 125) break;
    if (ch === 124 && p > startPos && str.charCodeAt(p - 1) === 32) {
      return p - 1;
    }
    const next = stepParamListQuote(str, p, startPos, tracker);
    if (next < 0) break;
    p = next;
  }
  while (p > startPos && (str.charCodeAt(p - 1) === 32 || str.charCodeAt(p - 1) === 9)) {
    p -= 1;
  }
  return p > startPos ? p : null;
}

function scanQuotedAt(str, pos, tracker = null) {
  const n = str.length;
  const valBs = countBackslashes(str, pos);
  const quotePos = pos + valBs;
  const quoteCode = quotePos < n ? str.charCodeAt(quotePos) : 0;
  if (quoteCode !== 34 && quoteCode !== 39) return null;
  if (isLikelyClosingQuote(str, quotePos, quoteCode, valBs, tracker)) return null;
  const contentStart = quotePos + 1;
  const outerQuoteCode = valBs === 0 && tracker ? tracker.depths[0] || 0 : 0;
  const { contentEnd, nextPos } = scanEscapedQuotedValue(str, contentStart, quoteCode, valBs, outerQuoteCode);
  return { contentStart, contentEnd, nextPos };
}

function scanTokenRun(str, pos) {
  let p = pos;
  while (p < str.length && isTokenChar(str.charCodeAt(p))) {
    p += 1;
  }
  return p;
}

function scanCustomAuthCredentials(str, afterSpaces, tracker) {
  if (str.startsWith('[REDACTED]', afterSpaces)) return null;
  const schemeQuoted = scanQuotedAt(str, afterSpaces, tracker);
  if (schemeQuoted) {
    return schemeQuoted.contentEnd > schemeQuoted.contentStart ? schemeQuoted.nextPos : null;
  }
  const firstEnd = scanTokenRun(str, afterSpaces);
  if (firstEnd === afterSpaces) return null;
  const nextNonSpace = skipHorizontalSpaces(str, firstEnd);
  const nextCh = nextNonSpace < str.length ? str.charCodeAt(nextNonSpace) : 0;
  if (str.slice(afterSpaces, firstEnd).indexOf('=') !== -1 || nextCh === 61 || nextCh === 44) {
    return scanParamListAuthValue(str, afterSpaces, tracker);
  }
  return firstEnd;
}

function scanSingleTokenAuthCredential(str, afterSpaces, tracker) {
  if (str.startsWith('[REDACTED]', afterSpaces)) return null;
  const schemeQuoted = scanQuotedAt(str, afterSpaces, tracker);
  if (schemeQuoted) {
    return schemeQuoted.contentEnd > schemeQuoted.contentStart ? schemeQuoted.nextPos : null;
  }
  const tokEnd = scanTokenRun(str, afterSpaces);
  return tokEnd > afterSpaces ? tokEnd : null;
}

function scanAuthSchemeValue(str, valStart, { isAuthHeader = false, tracker = null } = {}) {
  const schemeInfo = readSchemeWord(str, valStart);
  if (!schemeInfo) return null;
  const afterSpaces = skipHorizontalSpaces(str, schemeInfo.end);
  if (afterSpaces === schemeInfo.end) return null;
  if (PARAM_LIST_AUTH_SCHEMES.has(schemeInfo.wordLower)) {
    return scanParamListAuthValue(str, afterSpaces, tracker);
  }
  if (SINGLE_TOKEN_AUTH_SCHEMES.has(schemeInfo.wordLower)) {
    return scanSingleTokenAuthCredential(str, afterSpaces, tracker);
  }
  return isAuthHeader ? scanCustomAuthCredentials(str, afterSpaces, tracker) : null;
}

function scanUnquotedHeaderOrAuthValue(str, valStart, { isCookieHeader = false, isAuthHeader = false, tracker = null } = {}) {
  if (valStart >= str.length || str.startsWith('[REDACTED]', valStart)) return null;
  if (isCookieHeader) {
    return scanParamListAuthValue(str, valStart, tracker);
  }
  const directQuoted = scanQuotedAt(str, valStart, tracker);
  if (directQuoted) {
    return directQuoted.contentEnd > directQuoted.contentStart ? directQuoted.nextPos : null;
  }
  const schemeEnd = scanAuthSchemeValue(str, valStart, { isAuthHeader, tracker });
  if (schemeEnd !== null) return schemeEnd;

  const tokEnd = scanTokenRun(str, valStart);
  if (tokEnd === valStart) return null;
  if (JSON_LITERAL_KEYWORDS.has(str.slice(valStart, tokEnd).toLowerCase())) {
    return null;
  }
  return tokEnd;
}

function isMatchingKeyBackslashDepth(openBs, closeBs) {
  if (openBs < closeBs) return false;
  if (openBs === closeBs) return true;
  if (closeBs === 0) return openBs % 2 === 0;
  const mod = isPowerOfTwoPositive(closeBs + 1) ? closeBs + 1 : 2;
  return (openBs - closeBs) % mod === 0;
}

function readQuotedSecretKey(str, quotePos, openBs) {
  const n = str.length;
  const quoteCode = str.charCodeAt(quotePos);
  let keyEnd = quotePos + 1;
  const maxKeyEnd = Math.min(n, quotePos + 129);
  while (keyEnd < maxKeyEnd && isQuotedSecretKeyChar(str.charCodeAt(keyEnd))) {
    keyEnd += 1;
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
  const sepPos = skipHorizontalSpaces(str, keyCloseQuotePos + 1);
  if (sepPos >= n || (str.charCodeAt(sepPos) !== 58 && str.charCodeAt(sepPos) !== 61)) {
    return { nextPos: keyEnd };
  }
  return {
    keyName: rawKey.toLowerCase(),
    quoteCode,
    keyCloseBs,
    keyCloseQuotePos,
    valStart: skipHorizontalSpaces(str, sepPos + 1),
    valStartAfterNewline: skipJsonSpaces(str, sepPos + 1),
  };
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
  const outerQuoteCode = valBs === 0 && tracker ? tracker.depths[0] || 0 : 0;
  const { contentEnd, nextPos } = scanEscapedQuotedValue(str, contentStart, valQuoteCode, valBs, outerQuoteCode);
  if (contentEnd > contentStart) {
    return { replaceStart: contentStart, replaceEnd: contentEnd, nextPos };
  }
  return { replaceStart: -1, replaceEnd: -1, nextPos };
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

function stepScannerLineAndBackslash(ch, tracker, state) {
  if (ch === 10 || ch === 13) {
    state.bsRun = 0;
    resetQuoteTracker(tracker);
    return true;
  }
  if (ch === 92) {
    state.bsRun += 1;
    return true;
  }
  return false;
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
    if (stepScannerLineAndBackslash(ch, tracker, state)) {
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
    if (valMatch.replaceStart >= 0) {
      out += str.slice(lastCopied, valMatch.replaceStart) + '[REDACTED]';
      lastCopied = valMatch.replaceEnd;
    }
    i = valMatch.nextPos;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
}

const API_KEY_PREFIXES = Object.freeze([
  { prefix: 'sk-', minLen: 11 },
  { prefix: 'aiza', minLen: 16 },
  { prefix: 'gsk_', minLen: 12 },
  { prefix: 'xai-', minLen: 12 },
]);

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

function matchStandaloneBearerOrBasic(str, wordEnd, wordLower, tracker) {
  if (wordLower.length !== 6 && wordLower.length !== 5) return null;
  if (wordLower !== 'bearer' && wordLower !== 'basic') return null;
  const afterSpaces = skipHorizontalSpaces(str, wordEnd);
  if (afterSpaces === wordEnd || str.startsWith('[REDACTED]', afterSpaces)) return null;
  const quoted = scanQuotedAt(str, afterSpaces, tracker);
  if (quoted) {
    return quoted.contentEnd > quoted.contentStart ? quoted.nextPos : null;
  }
  const tokEnd = scanTokenRun(str, afterSpaces);
  return tokEnd - afterSpaces >= 4 ? tokEnd : null;
}

function isSpaceSeparatedCliSecretFlag(leadHyphens, norm, sepPos, wordEnd, sepCh) {
  if (sepPos <= wordEnd || sepCh === 45) return false;
  if (leadHyphens >= 2) return true;
  return leadHyphens === 1 && SINGLE_DASH_CLI_SECRET_FLAGS.has(norm);
}

function matchUnquotedHeaderAssignment(str, wordEnd, wordLower, tracker, leadHyphens = 0) {
  if (wordLower.length < 3 || wordLower.length > 24) return null;
  const norm = wordLower.indexOf('-') !== -1 ? wordLower.replaceAll('-', '_') : wordLower;
  if (!NORMALIZED_SECRET_HEADER_SET.has(norm) || norm === 'auth') return null;
  const sepPos = skipHorizontalSpaces(str, wordEnd);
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
    tracker,
  });
}

function pushHyphenTrimmedCandidate(out, start, lower) {
  out.push({ start, lower, leadHyphens: 0 });
  if (lower.charCodeAt(0) !== 45) return;
  let lead = 1;
  while (lead < lower.length && lower.charCodeAt(lead) === 45) {
    lead += 1;
  }
  if (lead < lower.length) {
    out.push({ start: start + lead, lower: lower.slice(lead), leadHyphens: lead });
  }
}

function buildUnquotedWordCandidates(str, wordStart, wordLower) {
  const candidates = [];
  pushHyphenTrimmedCandidate(candidates, wordStart, wordLower);
  if (wordStart > 0 && str.charCodeAt(wordStart - 1) === 92) {
    const first = wordLower.charCodeAt(0);
    if (wordLower.length > 1 && JSON_ESCAPE_WHITESPACE_CODES.has(first)) {
      pushHyphenTrimmedCandidate(candidates, wordStart + 1, wordLower.slice(1));
    } else if (
      wordLower.length > 5 &&
      (wordLower.startsWith('u000a') ||
        wordLower.startsWith('u000d') ||
        wordLower.startsWith('u0009') ||
        wordLower.startsWith('u0020'))
    ) {
      pushHyphenTrimmedCandidate(candidates, wordStart + 5, wordLower.slice(5));
    }
  }
  return candidates;
}

function matchUnquotedWordCandidates(str, wordEnd, candidates, tracker) {
  for (const cand of candidates) {
    const prefixHit = matchApiKeyPrefixToken(str, cand.start, cand.lower);
    if (prefixHit) return prefixHit;

    const headerEnd = matchUnquotedHeaderAssignment(str, wordEnd, cand.lower, tracker, cand.leadHyphens);
    if (headerEnd !== null) return { start: cand.start, end: headerEnd };

    const standaloneEnd = matchStandaloneBearerOrBasic(str, wordEnd, cand.lower, tracker);
    if (standaloneEnd !== null) return { start: cand.start, end: standaloneEnd };
  }
  return null;
}

function scanWordEnd(str, start) {
  let end = start + 1;
  while (end < str.length && isAsciiWordOrHyphenChar(str.charCodeAt(end))) {
    end += 1;
  }
  return end;
}

function isUnquotedWordStartAt(str, pos, ch) {
  return isAsciiWordOrHyphenChar(ch) && (pos === 0 || !isAsciiWordOrHyphenChar(str.charCodeAt(pos - 1)));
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
    if (stepScannerLineAndBackslash(ch, tracker, state)) {
      i += 1;
      continue;
    }
    if (ch === 34 || ch === 39) {
      advanceQuoteTracker(tracker, str, i, ch, state.bsRun);
      state.bsRun = 0;
      i += 1;
      continue;
    }
    state.bsRun = 0;
    if (!isUnquotedWordStartAt(str, i, ch)) {
      i += 1;
      continue;
    }
    const wordEnd = scanWordEnd(str, i);
    const wordLower = str.slice(i, wordEnd).toLowerCase();
    const hit = matchUnquotedWordCandidates(str, wordEnd, buildUnquotedWordCandidates(str, i, wordLower), tracker);
    if (hit) {
      out += str.slice(lastCopied, hit.start) + '[REDACTED]';
      lastCopied = hit.end;
      i = hit.end;
      continue;
    }
    i = wordEnd;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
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

/**
 * Masks sensitive tokens, credentials, URL userinfo, secret query parameters, and quoted/unquoted secret fields
 * in linear time, optionally chaining an Extenra host redactor.
 *
 * @param {unknown} text
 * @param {((masked: string) => string) | null} [hostRedactFn=null]
 * @returns {string}
 */
function redactSensitiveText(text, hostRedactFn = null) {
  const raw = String(text == null ? '' : text);
  if (!raw) return '';
  const userinfoMasked = redactUrlUserinfoLinear(raw);
  const queryMasked = redactSecretUrlParamsLinear(userinfoMasked);
  const jsonMasked = redactQuotedSecretFields(queryMasked);
  const base = redactUnquotedSecretsLinear(jsonMasked);
  if (!base || typeof hostRedactFn !== 'function') return base;
  try {
    const out = hostRedactFn(base);
    return typeof out === 'string' ? out : base;
  } catch (_err) {
    return base;
  }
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
  isPlainRecordObject,
  isForbiddenSecretFieldName,
  isForbiddenSecretHeaderName,
  findForbiddenSecretHeaderKey,
  hasForbiddenSecretUrlParam,
  hasDangerousProtoKey,
  findForbiddenSecretKey,
  findForbiddenSecretKeyDeep,
  redactQuotedSecretFields,
  redactSensitiveText,
};
