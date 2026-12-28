'use strict';

/**
 * Zero-Dependency RFC IPv4/IPv6 Parser & Translation Endpoint SSRF Validator.
 *
 * Aligned 1:1 with Extenra v6.0.0 `net-policy.js` and runs identically across:
 * - Node.js (Host Settings Store / Release & Userscript Builders)
 * - Browser / Isolated World 998 & Remote Web (native multi-file CJS `AddonManifest.v4` bundle)
 *
 * Zero external runtime dependencies: eliminates external `require()` sinks inside
 * Extenra v6.0.0's sealed modular renderer bundle loader.
 */

const { ENDPOINT_FIXED_MESSAGES } = require('../../core/secret-redactor');

const IPV4_STRICT_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/;
const IPV4_DECIMAL_PART_RE = /^\d+$/;
const IPV4_HEX_PART_RE = /^0[xX][0-9a-fA-F]+$/;
const IPV4_OCTAL_PART_RE = /^0[0-7]+$/;
const IPV6_GROUP_RE = /^[0-9a-f]{1,4}$/;
const URL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const URL_INVISIBLE_BIDI_CHAR_RE = /[\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/;
const STRICT_HTTP_SCHEME_PREFIX_RE = /^https?:\/\/[^/?#\\]/i;

const FORBIDDEN_INTERNAL_HOST_SUFFIXES = Object.freeze([
  '.localdomain',
  '.localhost',
  '.local',
  '.internal',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
  '.arpa',
  '.home.arpa',
]);

function stripTrailingChar(raw, chCode) {
  const str = String(raw || '');
  let end = str.length;
  while (end > 0 && str.charCodeAt(end - 1) === chCode) {
    end -= 1;
  }
  return end === str.length ? str : str.slice(0, end);
}

function stripTrailingSlashes(raw) {
  return stripTrailingChar(raw, 47);
}

function stripBracketsAndTrailingDots(rawHostname) {
  let host = String(rawHostname || '').trim();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  host = stripTrailingChar(host, 46);
  return host.toLowerCase();
}

function parseStrictIpv4Octets(host) {
  if (typeof host !== 'string' || !host) return null;
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!IPV4_STRICT_OCTET_RE.test(part)) return null;
    const val = Number(part);
    if (!Number.isInteger(val) || val < 0 || val > 255) return null;
    octets.push(val);
  }
  return octets;
}

function parseIpv4PartValue(part) {
  if (!part) return null;
  if (IPV4_HEX_PART_RE.test(part)) {
    const n = Number.parseInt(part.slice(2), 16);
    return Number.isSafeInteger(n) ? n : null;
  }
  if (IPV4_OCTAL_PART_RE.test(part)) {
    const n = Number.parseInt(part, 8);
    return Number.isSafeInteger(n) ? n : null;
  }
  if (IPV4_DECIMAL_PART_RE.test(part)) {
    if (part.length > 1 && part.charCodeAt(0) === 48) return null;
    const n = Number(part);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function parseLooseIpv4Uint32(host) {
  if (typeof host !== 'string' || !host) return null;
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const nums = [];
  for (const part of parts) {
    const v = parseIpv4PartValue(part);
    if (v === null || v < 0) return null;
    nums.push(v);
  }
  const lastIdx = nums.length - 1;
  const maxLast = 256 ** (5 - nums.length) - 1;
  if (nums[lastIdx] > maxLast) return null;
  let value = nums[lastIdx];
  for (let i = 0; i < lastIdx; i += 1) {
    if (nums[i] > 255) return null;
    value += nums[i] * (256 ** (3 - i));
  }
  return value >>> 0;
}

function parseIpv4Uint32(host) {
  const octets = parseStrictIpv4Octets(host);
  if (!octets) return null;
  return (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
}

function expandEmbeddedIpv4Tail(ip) {
  const lastColon = ip.lastIndexOf(':');
  if (lastColon === -1) return null;
  const tail = ip.slice(lastColon + 1);
  if (!tail.includes('.')) return ip;
  const v4 = parseStrictIpv4Octets(tail);
  if (!v4) return null;
  const hi = ((v4[0] << 8) | v4[1]).toString(16);
  const lo = ((v4[2] << 8) | v4[3]).toString(16);
  return `${ip.slice(0, lastColon)}:${hi}:${lo}`;
}

function splitIpv6Halves(ip) {
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if ((halves.length === 2 && missing < 1) || (halves.length === 1 && left.length !== 8)) {
    return null;
  }
  const groups = [...left];
  for (let i = 0; i < missing; i += 1) groups.push('0');
  for (const part of right) groups.push(part);
  return groups.length === 8 ? groups : null;
}

function parseIpv6Groups(host) {
  if (typeof host !== 'string' || !host || !host.includes(':')) return null;
  let clean = host.trim().toLowerCase();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    clean = clean.slice(1, -1);
  }
  const zoneIdx = clean.indexOf('%');
  if (zoneIdx !== -1) clean = clean.slice(0, zoneIdx);
  if (!clean || !clean.includes(':')) return null;

  const normalized = expandEmbeddedIpv4Tail(clean);
  if (!normalized) return null;
  const groups = splitIpv6Halves(normalized);
  if (!groups) return null;

  const nums = [];
  for (const group of groups) {
    if (!IPV6_GROUP_RE.test(group)) return null;
    nums.push(Number.parseInt(group, 16));
  }
  return nums;
}

function isForbiddenIpv4Octets(a, b, c) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return isForbiddenIpv4SpecialRange(a, b, c);
}

function isForbiddenIpv4SpecialRange(a, b, c) {
  if (a === 192) {
    return b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99);
  }
  if (a === 198) {
    return b === 18 || b === 19 || (b === 51 && c === 100);
  }
  return a === 203 && b === 0 && c === 113;
}

function isForbiddenIpv4Uint32(ip) {
  if (typeof ip !== 'number' || !Number.isInteger(ip) || ip < 0 || ip > 0xffffffff) {
    return true;
  }
  return isForbiddenIpv4Octets((ip >>> 24) & 0xff, (ip >>> 16) & 0xff, (ip >>> 8) & 0xff);
}

function extractEmbeddedIpv4FromIpv6(groups) {
  if (!Array.isArray(groups) || groups.length !== 8) return null;
  const low32 = (((groups[6] << 16) | groups[7]) >>> 0);
  const zeroLead5 =
    groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0;
  if (zeroLead5 && groups[5] === 0xffff) {
    return low32;
  }
  if (zeroLead5 && groups[5] === 0 && low32 > 1) {
    return low32;
  }
  if (
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    ((groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) || groups[2] === 0x0001)
  ) {
    return low32;
  }
  if (groups[0] === 0x2002) {
    return (((groups[1] << 16) | groups[2]) >>> 0);
  }
  if (groups[0] === 0x2001 && groups[1] === 0x0000) {
    return ((~low32) >>> 0);
  }
  return null;
}

function isForbiddenIpv62001Subrange(g1, g2) {
  if (g1 === 0x0000 || g1 === 0x0db8) return true;
  if (g1 === 0x0002 && g2 === 0x0000) return true;
  return (g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020;
}

function isForbiddenIpv6Prefix(g0, g1, g2) {
  // 0000::/8 (RFC 4291) includes ::/128, ::1, ::ffff:0:0/96, NAT64 64:ff9b::/96, and RFC 8215 64:ff9b:1::/48.
  // 5f00::/16 (RFC 9602) is reserved for Segment Routing over IPv6 (SRv6) SIDs.
  if ((g0 & 0xff00) === 0x0000 || (g0 & 0xfe00) === 0xfc00 || (g0 & 0xff00) === 0xff00) return true;
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;
  if (g0 === 0x2002 || g0 === 0x5f00) return true;
  if (g0 === 0x3fff && (g1 & 0xf000) === 0x0000) return true;
  return g0 === 0x2001 && isForbiddenIpv62001Subrange(g1, g2);
}

function isForbiddenIpv6Groups(groups) {
  if (!Array.isArray(groups) || groups.length !== 8) return true;
  if (isForbiddenIpv6Prefix(groups[0], groups[1], groups[2])) return true;
  // RFC 6666 Discard-Only 100::/64
  return groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0;
}

function isIpLiteral(host) {
  return parseLooseIpv4Uint32(host) !== null || parseIpv6Groups(host) !== null;
}

/**
 * Returns `true` when an IP literal is private, loopback, link-local, metadata, or otherwise disallowed for remote HTTPS endpoints.
 *
 * @param {string} rawHost
 * @returns {boolean}
 */
function isForbiddenIp(rawHost) {
  const host = stripBracketsAndTrailingDots(rawHost);
  if (!host) return false;
  const v4 = parseLooseIpv4Uint32(host);
  if (v4 !== null) {
    return isForbiddenIpv4Uint32(v4);
  }
  const v6 = parseIpv6Groups(host);
  if (v6 !== null) {
    return isForbiddenIpv6Groups(v6);
  }
  if (host.includes(':')) {
    return true;
  }
  return false;
}

function isCanonicalLoopbackHost(rawHost) {
  const host = stripBracketsAndTrailingDots(rawHost);
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function isHttpsNonLoopbackEndpoint(rawUrl) {
  try {
    const parsed = validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps: true });
    return parsed.protocol === 'https:' && !isCanonicalLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isForbiddenInternalHostname(cleanHost) {
  if (cleanHost === 'localdomain' || cleanHost === 'home.arpa') return true;
  return FORBIDDEN_INTERNAL_HOST_SUFFIXES.some((suffix) => cleanHost.endsWith(suffix));
}

/**
 * Non-throwing URL parser preferring `URL.parse()` with a `new URL()` fallback for older browser runtimes.
 *
 * @param {string} rawUrl
 * @returns {URL | null}
 */
function safeParseUrl(rawUrl) {
  if (typeof URL.parse === 'function') {
    return URL.parse(rawUrl);
  }
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function assertRemoteHttpsEndpointAllowed(parsed, cleanHost, allowRemoteHttps) {
  if (!allowRemoteHttps || parsed.protocol !== 'https:') {
    throw new RangeError('ERR_ENDPOINT_NON_HTTPS_FORBIDDEN');
  }
  if (isForbiddenInternalHostname(cleanHost)) {
    throw new RangeError('ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN');
  }
  if (isForbiddenIp(cleanHost)) {
    throw new RangeError('ERR_ENDPOINT_PRIVATE_IP_FORBIDDEN');
  }
  if (!isIpLiteral(cleanHost) && !cleanHost.includes('.')) {
    throw new RangeError('ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN');
  }
}

/**
 * Validates and parses a translation endpoint URL under loopback-by-default and fail-closed remote HTTPS rules.
 *
 * @param {string} rawUrl
 * @param {{ allowRemoteHttps?: boolean }} [options]
 * @returns {URL}
 */
function validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new TypeError(ENDPOINT_FIXED_MESSAGES.NON_EMPTY_STRING);
  }
  const safeRawUrl = '' + rawUrl;
  if (URL_CONTROL_CHAR_RE.test(safeRawUrl) || URL_INVISIBLE_BIDI_CHAR_RE.test(safeRawUrl) || safeRawUrl.includes('\\')) {
    throw new RangeError(ENDPOINT_FIXED_MESSAGES.CONTROL_OR_BACKSLASH);
  }
  const trimmed = safeRawUrl.trim();
  const parsed = safeParseUrl(trimmed);
  if (!parsed) {
    throw new RangeError(ENDPOINT_FIXED_MESSAGES.MALFORMED);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RangeError('ERR_ENDPOINT_UNSUPPORTED_PROTOCOL');
  }
  if (!STRICT_HTTP_SCHEME_PREFIX_RE.test(trimmed)) {
    throw new RangeError(ENDPOINT_FIXED_MESSAGES.CANONICAL_SCHEME);
  }
  const rawAuthority = trimmed.slice(trimmed.indexOf('://') + 3).split(/[/?#]/)[0];
  if (!rawAuthority || rawAuthority.includes('@') || parsed.username || parsed.password) {
    throw new RangeError(ENDPOINT_FIXED_MESSAGES.USERINFO_FORBIDDEN);
  }
  if (parsed.hash) {
    throw new RangeError(ENDPOINT_FIXED_MESSAGES.FRAGMENT_FORBIDDEN);
  }
  if (parsed.hostname.includes('%')) {
    throw new RangeError(ENDPOINT_FIXED_MESSAGES.IPV6_ZONE_FORBIDDEN);
  }
  if (parsed.hostname.includes('..')) {
    throw new RangeError(ENDPOINT_FIXED_MESSAGES.CONSECUTIVE_DOTS);
  }

  const rawHost = rawAuthority.startsWith('[')
    ? rawAuthority.slice(0, rawAuthority.indexOf(']') + 1)
    : rawAuthority.split(':')[0];
  const cleanHost = stripBracketsAndTrailingDots(parsed.hostname);
  if (!cleanHost) {
    throw new RangeError(ENDPOINT_FIXED_MESSAGES.EMPTY_HOSTNAME);
  }
  if (isCanonicalLoopbackHost(cleanHost) && isCanonicalLoopbackHost(rawHost)) {
    return parsed;
  }

  assertRemoteHttpsEndpointAllowed(parsed, cleanHost, allowRemoteHttps);
  return parsed;
}

module.exports = {
  stripTrailingSlashes,
  stripBracketsAndTrailingDots,
  parseIpv4Uint32,
  parseIpv6Groups,
  extractEmbeddedIpv4FromIpv6,
  isForbiddenIpv4Uint32,
  isForbiddenIp,
  isForbiddenInternalHostname,
  isCanonicalLoopbackHost,
  isHttpsNonLoopbackEndpoint,
  safeParseUrl,
  validateTranslationEndpointUrl,
};
