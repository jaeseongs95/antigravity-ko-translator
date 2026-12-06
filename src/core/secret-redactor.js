'use strict';

/**
 * Shared canonical secret policy & linear-time secret redaction helpers
 * (Core Layer — zero DOM or vendor dependencies).
 *
 * Single source of truth for:
 * - The 9 canonical plaintext secret field names forbidden in persisted settings
 * - URL query/fragment secret parameter detection & redaction (? / & / #)
 * - Secret HTTP header names & linear-time redaction across plain, single/multi-escaped,
 *   and truncated JSON/header/token payloads (including RFC 6750 b64token chars and short values).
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

const SECRET_HEADER_NAME_SET = new Set(SECRET_HEADER_NAMES);
const SECRET_JSON_FIELD_NAME_SET = new Set([...CANONICAL_SECRET_KEY_NAMES, ...SECRET_HEADER_NAMES]);

function buildSortedAlternation(names) {
  return names
    .slice()
    .sort((a, b) => b.length - a.length)
    .join('|');
}

const SECRET_QUERY_ALT = buildSortedAlternation(SECRET_QUERY_PARAM_NAMES);
const SECRET_HEADER_ALT = buildSortedAlternation(SECRET_HEADER_NAMES);

const SECRET_HEADER_RE = new RegExp(`^(?:${SECRET_HEADER_ALT}|cookie)$`, 'i');
const SECRET_QUERY_RE = new RegExp(`[?&#](?:${SECRET_QUERY_ALT})=`, 'i');
const REDACT_SECRET_QUERY_RE = new RegExp(`([?&#](?:${SECRET_QUERY_ALT})=)[^&\\s#"'<>\\\\]+`, 'gi');

const REDACT_HEADER_VALUE_PAT =
  '(?:\\\\"(?:[^"\\\\\\r\\n]|\\\\(?!")){1,}(?:\\\\")?|"[^"\\r\\n]+"?|\'[^\'\\r\\n]+\'?|[A-Za-z0-9._~+/=:-]+)';

const REDACT_SECRET_RE = new RegExp(
  `(?:\\b(?:sk-[A-Za-z0-9._~+/=:-]{8,}|AIza[A-Za-z0-9._~+/=:-]{12,}|gsk_[A-Za-z0-9._~+/=:-]{8,}|xai-[A-Za-z0-9._~+/=:-]{8,}|(?:Bearer|Basic)[ \\t]+(?:\\\\"(?:[^"\\\\\\r\\n]|\\\\(?!")){1,}(?:\\\\")?|"[^"\\r\\n]+"?|'[^'\\r\\n]+'?|[A-Za-z0-9._~+/=:-]{4,}))|\\b(?:${SECRET_HEADER_ALT})\\b[ \\t]*[:=][ \\t]*(?:(?:Bearer|Basic)[ \\t]+${REDACT_HEADER_VALUE_PAT}|${REDACT_HEADER_VALUE_PAT}))`,
  'gi'
);

const JSON_LITERAL_KEYWORDS = new Set(['null', 'true', 'false']);

function isAsciiKeyChar(code) {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 45
  );
}

function isTokenChar(code) {
  return (
    isAsciiKeyChar(code) ||
    code === 46 || // .
    code === 126 || // ~
    code === 43 || // +
    code === 47 || // /
    code === 61 || // =
    code === 58 // :
  );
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

function countBackslashes(str, pos) {
  let p = pos;
  while (p < str.length && str.charCodeAt(p) === 92) {
    p += 1;
  }
  return p - pos;
}

function scanEscapedQuotedValuePlain(str, contentStart, quoteCode) {
  const n = str.length;
  let p = contentStart;
  while (p < n) {
    const ch = str.charCodeAt(p);
    if (ch === 10 || ch === 13) return { contentEnd: p, nextPos: p };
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
    if (ch === 92) {
      const runLen = countBackslashes(str, p);
      const afterBs = p + runLen;
      if (afterBs < n && str.charCodeAt(afterBs) === quoteCode) {
        if (isClosingBackslashRun(runLen, valBs, stride)) {
          return { contentEnd: afterBs - valBs, nextPos: afterBs + 1 };
        }
        if (stride > 0 && runLen % (valBs + 1) !== valBs) {
          return { contentEnd: p, nextPos: p };
        }
      }
      p = afterBs;
      continue;
    }
    p += 1;
  }
  return { contentEnd: n, nextPos: n };
}

function scanUnquotedHeaderValue(str, valStart) {
  const n = str.length;
  let p = valStart;
  const restLower = str.slice(p, p + 7).toLowerCase();
  if (restLower.startsWith('bearer ') || restLower.startsWith('bearer\t')) {
    p = skipHorizontalSpaces(str, p + 6);
  } else if (restLower.startsWith('basic ') || restLower.startsWith('basic\t')) {
    p = skipHorizontalSpaces(str, p + 5);
  }
  const tokStart = p;
  while (p < n && isTokenChar(str.charCodeAt(p))) {
    p += 1;
  }
  if (p === tokStart) return null;
  if (tokStart === valStart && JSON_LITERAL_KEYWORDS.has(str.slice(valStart, p).toLowerCase())) {
    return null;
  }
  return p;
}

function readQuotedSecretKey(str, quotePos, openBs) {
  const n = str.length;
  const quoteCode = str.charCodeAt(quotePos);
  let keyEnd = quotePos + 1;
  const maxKeyEnd = Math.min(n, quotePos + 33);
  while (keyEnd < maxKeyEnd && isAsciiKeyChar(str.charCodeAt(keyEnd))) {
    keyEnd += 1;
  }
  if (keyEnd === quotePos + 1) {
    return { nextPos: quotePos + 1 };
  }
  const keyName = str.slice(quotePos + 1, keyEnd).toLowerCase();
  if (!SECRET_JSON_FIELD_NAME_SET.has(keyName)) {
    return { nextPos: keyEnd };
  }
  const keyCloseBs = countBackslashes(str, keyEnd);
  const keyCloseQuotePos = keyEnd + keyCloseBs;
  if (keyCloseBs > openBs || keyCloseQuotePos >= n || str.charCodeAt(keyCloseQuotePos) !== quoteCode) {
    return { nextPos: keyEnd };
  }
  const sepPos = skipHorizontalSpaces(str, keyCloseQuotePos + 1);
  if (sepPos >= n || (str.charCodeAt(sepPos) !== 58 && str.charCodeAt(sepPos) !== 61)) {
    return { nextPos: keyCloseQuotePos + 1 };
  }
  return {
    keyName,
    keyCloseBs,
    valStart: skipHorizontalSpaces(str, sepPos + 1),
  };
}

function matchSecretFieldValue(str, keyName, keyCloseBs, valStart) {
  const n = str.length;
  if (valStart >= n) return { replaceStart: -1, replaceEnd: -1, nextPos: n };
  const valBs = countBackslashes(str, valStart);
  const valQuotePos = valStart + valBs;
  const valQuoteCode = valQuotePos < n ? str.charCodeAt(valQuotePos) : 0;
  if ((valQuoteCode === 34 || valQuoteCode === 39) && (valBs === keyCloseBs || valBs === 0)) {
    const contentStart = valQuotePos + 1;
    const { contentEnd, nextPos } = scanEscapedQuotedValue(str, contentStart, valQuoteCode, valBs);
    if (contentEnd > contentStart) {
      return { replaceStart: contentStart, replaceEnd: contentEnd, nextPos };
    }
    return { replaceStart: -1, replaceEnd: -1, nextPos };
  }
  if (SECRET_HEADER_NAME_SET.has(keyName)) {
    const unquotedEnd = scanUnquotedHeaderValue(str, valStart);
    if (unquotedEnd !== null) {
      return { replaceStart: valStart, replaceEnd: unquotedEnd, nextPos: unquotedEnd };
    }
  }
  return { replaceStart: -1, replaceEnd: -1, nextPos: valStart };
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
    const valMatch = matchSecretFieldValue(str, keyInfo.keyName, keyInfo.keyCloseBs, keyInfo.valStart);
    if (valMatch.replaceStart >= 0) {
      out += str.slice(lastCopied, valMatch.replaceStart) + '[REDACTED]';
      lastCopied = valMatch.replaceEnd;
    }
    i = valMatch.nextPos;
  }

  return lastCopied === 0 ? str : out + str.slice(lastCopied);
}

function findForbiddenSecretKey(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_SECRET_KEY_SET.has(String(k).toLowerCase())) {
      return k;
    }
  }
  return null;
}

function findForbiddenSecretKeyDeep(value, depth = 0) {
  if (depth > 16 || !value || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findForbiddenSecretKeyDeep(value[i], depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const k of Object.keys(value)) {
    if (FORBIDDEN_SECRET_KEY_SET.has(String(k).toLowerCase())) {
      return k;
    }
    const hit = findForbiddenSecretKeyDeep(value[k], depth + 1);
    if (hit) return hit;
  }
  return null;
}

function redactSensitiveText(text, hostRedactFn = null) {
  const raw = String(text == null ? '' : text);
  if (!raw) return '';
  const queryMasked = raw.replace(REDACT_SECRET_QUERY_RE, '$1[REDACTED]');
  const jsonMasked = redactQuotedSecretFields(queryMasked);
  const base = jsonMasked.replace(REDACT_SECRET_RE, '[REDACTED]');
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
  findForbiddenSecretKey,
  findForbiddenSecretKeyDeep,
  redactQuotedSecretFields,
  redactSensitiveText,
};
