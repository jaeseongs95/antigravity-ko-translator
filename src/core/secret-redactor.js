'use strict';

/**
 * Shared canonical secret policy & linear-time secret redaction helpers
 * (Core Layer — zero DOM or vendor dependencies).
 *
 * Single source of truth for:
 * - The 9 canonical plaintext secret field names (+ hyphen/underscore variants) forbidden in persisted settings
 * - Forbidden secret HTTP header names (canonical + x-prefixed + cookie variants)
 * - Cycle/DAG-safe prototype-pollution key detection (`WeakSet` + `Object.getOwnPropertyNames`)
 * - Linear-time URL query/fragment/matrix secret parameter detection & redaction (?, &, #, ;, %3B, %26, %3D,
 *   percent/plus-encoded keys, and bracket/array/dot nested keys)
 * - Linear-time redaction across multi-field JSON (single/double/mixed/escaped quotes),
 *   Bearer/Basic/Token/ApiKey/Digest/OAuth/AWS4 schemes, multi-cookie headers, and unquoted secret headers.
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
]);

const PARAM_LIST_AUTH_SCHEMES = new Set([
  'digest',
  'oauth',
  'aws4-hmac-sha256',
  'sharedaccesssignature',
]);

const JSON_LITERAL_KEYWORDS = new Set(['null', 'true', 'false']);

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

function isAsciiWordOrHyphenChar(code) {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 95 || // _
    code === 45 // -
  );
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
  return byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '\uFFFD';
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
  if (!headersObj || typeof headersObj !== 'object' || Array.isArray(headersObj)) {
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

function isPctHexPair(str, pos, hiCode, loUpper, loLower) {
  if (pos + 2 >= str.length || str.charCodeAt(pos) !== 37) return false;
  if (str.charCodeAt(pos + 1) !== hiCode) return false;
  const c2 = str.charCodeAt(pos + 2);
  return c2 === loUpper || c2 === loLower;
}

function isPctSemicolon(str, pos) {
  return isPctHexPair(str, pos, 51, 66, 98); // %3B / %3b
}

function isPctEquals(str, pos) {
  return isPctHexPair(str, pos, 51, 68, 100); // %3D / %3d
}

function isPctAmpersand(str, pos) {
  return isPctHexPair(str, pos, 50, 54, 54); // %26
}

function getUrlParamDelimiterLength(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 38 || ch === 59 || ch === 35 || ch === 63) return 1;
  if (ch === 37 && (isPctSemicolon(str, pos) || isPctAmpersand(str, pos))) return 3;
  return 0;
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
    const ch = str.charCodeAt(i);
    if (ch === 61 || (ch === 37 && isPctEquals(str, i))) {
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

function isUrlParamValueStop(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch <= 32 || URL_PARAM_STOP_CODES.has(ch)) return true;
  return ch === 37 && (isPctSemicolon(str, pos) || isPctAmpersand(str, pos));
}

function isUrlParamKeyStop(str, pos) {
  const ch = str.charCodeAt(pos);
  if (!isUrlParamKeyChar(ch)) return true;
  return ch === 37 && (isPctSemicolon(str, pos) || isPctAmpersand(str, pos) || isPctEquals(str, pos));
}

function getUrlParamEqualsLength(str, pos) {
  const ch = str.charCodeAt(pos);
  if (ch === 61) return 1;
  return ch === 37 && isPctEquals(str, pos) ? 3 : 0;
}

function scanUrlParamAssignment(str, keyStart) {
  const n = str.length;
  let keyEnd = keyStart;
  while (keyEnd < n && !isUrlParamKeyStop(str, keyEnd)) {
    keyEnd += 1;
  }
  if (keyEnd === keyStart || keyEnd >= n) return null;
  const eqLen = getUrlParamEqualsLength(str, keyEnd);
  if (eqLen === 0) return null;

  const valStart = keyEnd + eqLen;
  let valEnd = valStart;
  while (valEnd < n && !isUrlParamValueStop(str, valEnd)) {
    valEnd += 1;
  }
  return { rawKey: keyEnd - keyStart >= 3 ? str.slice(keyStart, keyEnd) : '', valStart, valEnd };
}

function redactSecretUrlParamsLinear(str) {
  const n = str.length;
  let out = '';
  let lastCopied = 0;
  let i = 0;

  while (i < n) {
    const sepLen = getUrlParamDelimiterLength(str, i);
    if (sepLen === 0) {
      i += 1;
      continue;
    }
    const keyStart = i + sepLen;
    const assigned = scanUrlParamAssignment(str, keyStart);
    if (!assigned) {
      i = keyStart;
      continue;
    }
    if (assigned.valEnd > assigned.valStart && isSecretCompositeParamKey(assigned.rawKey)) {
      out += str.slice(lastCopied, assigned.valStart) + '[REDACTED]';
      lastCopied = assigned.valEnd;
      i = assigned.valEnd;
      continue;
    }
    i = assigned.valStart;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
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

function isOuterStructuralDelimiterAfter(str, pos) {
  const p = skipHorizontalSpaces(str, pos);
  if (p >= str.length) return true;
  const ch = str.charCodeAt(p);
  return ch === 44 || ch === 125 || ch === 93 || ch === 41 || ch === 10 || ch === 13;
}

function countBackslashes(str, pos) {
  let p = pos;
  while (p < str.length && str.charCodeAt(p) === 92) {
    p += 1;
  }
  return p - pos;
}

function scanEscapedQuotedValuePlain(str, contentStart, quoteCode) {
  const n = str.length;
  const oppositeQuote = quoteCode === 39 ? 34 : 39;
  let p = contentStart;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (ch === 10 || ch === 13) return { contentEnd: p, nextPos: p };
    if (ch === oppositeQuote && isOuterStructuralDelimiterAfter(str, p + 1)) {
      return { contentEnd: p, nextPos: p };
    }
    if (ch === 92) {
      const next = p + 1 < n ? str.charCodeAt(p + 1) : 0;
      p += next !== 0 && next !== 10 && next !== 13 ? 2 : 1;
      continue;
    }
    if (ch === quoteCode) return { contentEnd: p, nextPos: p + 1 };
    p += 1;
  }
  return { contentEnd: n, nextPos: n };
}

function isClosingBackslashRun(runLen, valBs, stride) {
  if (runLen === valBs) return true;
  return stride > 0 && runLen > valBs && (runLen - valBs) % stride === 0;
}

function isPowerOfTwoPositive(num) {
  let v = num;
  while (v > 1 && v % 2 === 0) {
    v /= 2;
  }
  return v === 1;
}

function classifyEscapedQuoteRun(runLen, afterBs, valBs, stride) {
  if (isClosingBackslashRun(runLen, valBs, stride)) {
    return { done: true, contentEnd: afterBs - valBs, nextPos: afterBs + 1 };
  }
  if (stride > 0 && runLen % (valBs + 1) !== valBs) {
    return { done: true, contentEnd: afterBs, nextPos: afterBs };
  }
  return { done: false, nextPos: afterBs + 1 };
}

function scanEscapedQuotedValue(str, contentStart, quoteCode, valBs) {
  if (valBs === 0) {
    return scanEscapedQuotedValuePlain(str, contentStart, quoteCode);
  }
  const n = str.length;
  const stride = isPowerOfTwoPositive(valBs + 1) ? 2 * (valBs + 1) : 0;
  let p = contentStart;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (ch === 10 || ch === 13 || ch === quoteCode) return { contentEnd: p, nextPos: p };
    if (ch !== 92) {
      p += 1;
      continue;
    }
    const runLen = countBackslashes(str, p);
    const afterBs = p + runLen;
    if (afterBs < n && str.charCodeAt(afterBs) === quoteCode) {
      const outcome = classifyEscapedQuoteRun(runLen, afterBs, valBs, stride);
      if (outcome.done) return outcome;
      p = outcome.nextPos;
      continue;
    }
    p = afterBs;
  }
  return { contentEnd: n, nextPos: n };
}

function readSchemeWord(str, pos) {
  let end = pos;
  while (end < str.length && isAsciiWordOrHyphenChar(str.charCodeAt(end))) {
    end += 1;
  }
  return end > pos ? { wordLower: str.slice(pos, end).toLowerCase(), end } : null;
}

function stepParamListQuote(str, p, startPos) {
  const ch = str.charCodeAt(p);
  if (ch === 92) {
    const bs = countBackslashes(str, p);
    const afterBs = p + bs;
    const q = afterBs < str.length ? str.charCodeAt(afterBs) : 0;
    if (q === 34 || q === 39) {
      const quoted = scanEscapedQuotedValue(str, afterBs + 1, q, bs);
      return quoted.nextPos > p ? quoted.nextPos : afterBs + 1;
    }
    return afterBs;
  }
  if (ch === 34 || ch === 39) {
    if (p === startPos || str.charCodeAt(p - 1) !== 61) {
      return -1;
    }
    const quoted = scanEscapedQuotedValuePlain(str, p + 1, ch);
    return quoted.nextPos > p + 1 ? quoted.nextPos : -1;
  }
  return p + 1;
}

function scanParamListAuthValue(str, startPos) {
  const n = str.length;
  let p = startPos;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (ch === 10 || ch === 13 || ch === 125) break;
    if (ch === 124 && p > startPos && str.charCodeAt(p - 1) === 32) {
      return p - 1;
    }
    const next = stepParamListQuote(str, p, startPos);
    if (next < 0) break;
    p = next;
  }
  while (p > startPos && (str.charCodeAt(p - 1) === 32 || str.charCodeAt(p - 1) === 9)) {
    p -= 1;
  }
  return p > startPos ? p : null;
}

function scanQuotedAt(str, pos) {
  const n = str.length;
  const valBs = countBackslashes(str, pos);
  const quotePos = pos + valBs;
  const quoteCode = quotePos < n ? str.charCodeAt(quotePos) : 0;
  if (quoteCode !== 34 && quoteCode !== 39) return null;
  const contentStart = quotePos + 1;
  const { contentEnd, nextPos } = scanEscapedQuotedValue(str, contentStart, quoteCode, valBs);
  return { contentStart, contentEnd, nextPos };
}

function scanTokenRun(str, pos) {
  let p = pos;
  while (p < str.length && isTokenChar(str.charCodeAt(p))) {
    p += 1;
  }
  return p;
}

function scanAuthSchemeValue(str, valStart) {
  const schemeInfo = readSchemeWord(str, valStart);
  if (!schemeInfo) return null;
  const afterSpaces = skipHorizontalSpaces(str, schemeInfo.end);
  if (afterSpaces === schemeInfo.end) return null;
  if (PARAM_LIST_AUTH_SCHEMES.has(schemeInfo.wordLower)) {
    return scanParamListAuthValue(str, afterSpaces);
  }
  if (!SINGLE_TOKEN_AUTH_SCHEMES.has(schemeInfo.wordLower)) return null;
  if (str.startsWith('[REDACTED]', afterSpaces)) return null;
  const schemeQuoted = scanQuotedAt(str, afterSpaces);
  if (schemeQuoted) {
    return schemeQuoted.contentEnd > schemeQuoted.contentStart ? schemeQuoted.nextPos : null;
  }
  const tokEnd = scanTokenRun(str, afterSpaces);
  return tokEnd > afterSpaces ? tokEnd : null;
}

function scanUnquotedHeaderOrAuthValue(str, valStart, { isCookieHeader = false } = {}) {
  if (valStart >= str.length || str.startsWith('[REDACTED]', valStart)) return null;
  if (isCookieHeader) {
    return scanParamListAuthValue(str, valStart);
  }
  const directQuoted = scanQuotedAt(str, valStart);
  if (directQuoted) {
    return directQuoted.contentEnd > directQuoted.contentStart ? directQuoted.nextPos : null;
  }
  const schemeEnd = scanAuthSchemeValue(str, valStart);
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
  const mod = 2 * (closeBs + 1);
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
    return { nextPos: keyCloseQuotePos + 1 };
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

function tryMatchQuotedFieldValue(str, keyInfo, candidateStart) {
  const n = str.length;
  if (candidateStart >= n) return null;
  const valBs = countBackslashes(str, candidateStart);
  const valQuotePos = candidateStart + valBs;
  const valQuoteCode = valQuotePos < n ? str.charCodeAt(valQuotePos) : 0;
  if (valQuoteCode !== 34 && valQuoteCode !== 39) return null;
  if (valBs !== keyInfo.keyCloseBs) {
    return { replaceStart: -1, replaceEnd: -1, nextPos: keyInfo.keyCloseQuotePos + 1 };
  }
  if (valQuoteCode !== keyInfo.quoteCode && isOuterStructuralDelimiterAfter(str, valQuotePos + 1)) {
    return { replaceStart: -1, replaceEnd: -1, nextPos: keyInfo.keyCloseQuotePos + 1 };
  }
  const contentStart = valQuotePos + 1;
  const { contentEnd, nextPos } = scanEscapedQuotedValue(str, contentStart, valQuoteCode, valBs);
  if (contentEnd > contentStart) {
    return { replaceStart: contentStart, replaceEnd: contentEnd, nextPos };
  }
  return { replaceStart: -1, replaceEnd: -1, nextPos };
}

function matchSecretFieldValue(str, keyInfo) {
  const n = str.length;
  if (keyInfo.valStart >= n) return { replaceStart: -1, replaceEnd: -1, nextPos: n };

  const quotedMatch =
    tryMatchQuotedFieldValue(str, keyInfo, keyInfo.valStart) ||
    (keyInfo.valStartAfterNewline > keyInfo.valStart
      ? tryMatchQuotedFieldValue(str, keyInfo, keyInfo.valStartAfterNewline)
      : null);
  if (quotedMatch) return quotedMatch;

  if (isForbiddenSecretHeaderName(keyInfo.keyName)) {
    const isCookieHeader = COOKIE_HEADER_SET.has(normalizeSecretSegment(keyInfo.keyName));
    const unquotedEnd = scanUnquotedHeaderOrAuthValue(str, keyInfo.valStart, { isCookieHeader });
    if (unquotedEnd !== null) {
      return { replaceStart: keyInfo.valStart, replaceEnd: unquotedEnd, nextPos: unquotedEnd };
    }
  }
  return { replaceStart: -1, replaceEnd: -1, nextPos: keyInfo.valStart };
}

function redactQuotedSecretFields(str) {
  const n = str.length;
  let out = '';
  let lastCopied = 0;
  let bsRun = 0;
  let i = 0;

  while (i < n) {
    const ch = str.charCodeAt(i);
    if (ch === 92) {
      bsRun += 1;
      i += 1;
      continue;
    }
    if (ch !== 34 && ch !== 39) {
      bsRun = 0;
      i += 1;
      continue;
    }
    const keyInfo = readQuotedSecretKey(str, i, bsRun);
    bsRun = 0;
    if (!keyInfo.keyName) {
      i = keyInfo.nextPos;
      continue;
    }
    const valMatch = matchSecretFieldValue(str, keyInfo);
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
  if (wordLower.length < 11) return null;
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

function matchStandaloneBearerOrBasic(str, wordEnd, wordLower) {
  if (wordLower.length !== 6 && wordLower.length !== 5) return null;
  if (wordLower !== 'bearer' && wordLower !== 'basic') return null;
  const afterSpaces = skipHorizontalSpaces(str, wordEnd);
  if (afterSpaces === wordEnd || str.startsWith('[REDACTED]', afterSpaces)) return null;
  const quoted = scanQuotedAt(str, afterSpaces);
  if (quoted) {
    return quoted.contentEnd > quoted.contentStart ? quoted.nextPos : null;
  }
  const tokEnd = scanTokenRun(str, afterSpaces);
  return tokEnd - afterSpaces >= 4 ? tokEnd : null;
}

function matchUnquotedHeaderAssignment(str, wordEnd, wordLower) {
  if (wordLower.length < 3 || wordLower.length > 24) return null;
  const norm = wordLower.indexOf('-') !== -1 ? wordLower.replaceAll('-', '_') : wordLower;
  if (!NORMALIZED_SECRET_HEADER_SET.has(norm) || norm === 'auth') return null;
  const sepPos = skipHorizontalSpaces(str, wordEnd);
  if (sepPos >= str.length) return null;
  const sepCh = str.charCodeAt(sepPos);
  if (sepCh !== 58 && sepCh !== 61) return null;
  const valStart = skipHorizontalSpaces(str, sepPos + 1);
  return scanUnquotedHeaderOrAuthValue(str, valStart, { isCookieHeader: COOKIE_HEADER_SET.has(norm) });
}

function redactUnquotedSecretsLinear(str) {
  const n = str.length;
  let out = '';
  let lastCopied = 0;
  let i = 0;

  while (i < n) {
    const ch = str.charCodeAt(i);
    if (!isAsciiWordOrHyphenChar(ch) || (i > 0 && isAsciiWordOrHyphenChar(str.charCodeAt(i - 1)))) {
      i += 1;
      continue;
    }
    let wordEnd = i + 1;
    while (wordEnd < n && isAsciiWordOrHyphenChar(str.charCodeAt(wordEnd))) {
      wordEnd += 1;
    }
    const wordLower = str.slice(i, wordEnd).toLowerCase();

    const prefixHit = matchApiKeyPrefixToken(str, i, wordLower);
    if (prefixHit) {
      out += str.slice(lastCopied, prefixHit.start) + '[REDACTED]';
      lastCopied = prefixHit.end;
      i = prefixHit.end;
      continue;
    }

    const headerEnd = matchUnquotedHeaderAssignment(str, wordEnd, wordLower);
    if (headerEnd !== null) {
      out += str.slice(lastCopied, i) + '[REDACTED]';
      lastCopied = headerEnd;
      i = headerEnd;
      continue;
    }

    const standaloneEnd = matchStandaloneBearerOrBasic(str, wordEnd, wordLower);
    if (standaloneEnd !== null) {
      out += str.slice(lastCopied, i) + '[REDACTED]';
      lastCopied = standaloneEnd;
      i = standaloneEnd;
      continue;
    }

    i = wordEnd;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
}

function hasDangerousProtoKey(value, depth = 0, seen = new WeakSet()) {
  if (depth > 32 || !value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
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

function findForbiddenSecretKeyDeep(value, depth = 0, seen = new WeakSet()) {
  if (depth > 16 || !value || typeof value !== 'object') return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findForbiddenSecretKeyDeep(value[i], depth + 1, seen);
      if (hit) return hit;
    }
    return null;
  }
  for (const k of Object.keys(value)) {
    if (isForbiddenSecretFieldName(k)) {
      return k;
    }
    const hit = findForbiddenSecretKeyDeep(value[k], depth + 1, seen);
    if (hit) return hit;
  }
  return null;
}

function redactSensitiveText(text, hostRedactFn = null) {
  const raw = String(text == null ? '' : text);
  if (!raw) return '';
  const queryMasked = redactSecretUrlParamsLinear(raw);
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
