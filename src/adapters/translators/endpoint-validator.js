'use strict';

/**
 * Translation Endpoint SSRF Validator backed by `ipaddr.js`.
 *
 * Runs identically in both Node.js (Host Settings Store / Sidecar) and Browser
 * (bundled into `dist/renderer.js` via `esbuild`).
 */

const ipaddr = require('ipaddr.js');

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

function parseIpv4Uint32(host) {
  if (!ipaddr.IPv4.isValidFourPartDecimal(host)) return null;
  const octets = ipaddr.IPv4.parse(host).octets;
  return (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
}

function parseIpv6Groups(host) {
  if (!host || !host.includes(':')) return null;
  const zoneIdx = host.indexOf('%');
  const clean = zoneIdx !== -1 ? host.slice(0, zoneIdx) : host;
  if (!ipaddr.IPv6.isValid(clean)) return null;
  return ipaddr.IPv6.parse(clean).parts.slice();
}

function isForbiddenIpv4Addr(v4) {
  if (!v4 || v4.kind() !== 'ipv4') return true;
  if (v4.range() !== 'unicast') return true;
  // Defense-in-depth for RFC 5737 TEST-NET-1/2/3 documentation ranges if not classified non-unicast
  const [b0, b1, b2] = v4.octets;
  if (b0 === 192 && b1 === 0 && b2 === 2) return true;
  if (b0 === 198 && b1 === 51 && b2 === 100) return true;
  if (b0 === 203 && b1 === 0 && b2 === 113) return true;
  return false;
}

function isForbiddenIpv4Uint32(ip) {
  const octets = [(ip >>> 24) & 0xff, (ip >>> 16) & 0xff, (ip >>> 8) & 0xff, ip & 0xff];
  return isForbiddenIpv4Addr(new ipaddr.IPv4(octets));
}

function extractEmbeddedIpv4FromIpv6(groups) {
  const low32 = (((groups[6] << 16) | groups[7]) >>> 0);
  // IPv4-mapped ::ffff:0:0/96
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return low32;
  }
  // IPv4-compatible ::w.x.y.z (excluding :: and ::1)
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0 &&
    low32 > 1
  ) {
    return low32;
  }
  // NAT64 Well-Known Prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    ((groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0) || groups[2] === 0x0001)
  ) {
    return low32;
  }
  // 6to4 2002::/16 -> embedded IPv4 in groups[1..2]
  if (groups[0] === 0x2002) {
    return (((groups[1] << 16) | groups[2]) >>> 0);
  }
  // Teredo 2001:0000::/32 -> obfuscated client IPv4 is bitwise NOT of low32
  if (groups[0] === 0x2001 && groups[1] === 0x0000) {
    return ((~low32) >>> 0);
  }
  return null;
}

function isForbiddenIpv6Addr(addr) {
  // RFC 8215 Local-Use IPv4/IPv6 Translation Prefix 64:ff9b:1::/48 is private/local-use only
  if (addr.parts[0] === 0x0064 && addr.parts[1] === 0xff9b && addr.parts[2] === 0x0001) {
    return true;
  }
  const range = addr.range();
  if (range !== 'unicast') {
    // Teredo (2001:0000::/32) and deprecated 6to4 (2002::/16, RFC 7526) are unconditionally blocked;
    // IPv4-mapped and NAT64 well-known prefix (64:ff9b::/96) are checked via embedded IPv4 below.
    if (range === 'ipv4Mapped' && addr.isIPv4MappedAddress()) {
      return isForbiddenIpv4Addr(addr.toIPv4Address());
    }
    if (range === 'rfc6052') {
      const embedded = extractEmbeddedIpv4FromIpv6(addr.parts);
      return embedded !== null && isForbiddenIpv4Uint32(embedded);
    }
    return true;
  }
  // Defense-in-depth for IPv4-compatible (::w.x.y.z)
  const embeddedV4 = extractEmbeddedIpv4FromIpv6(addr.parts);
  return embeddedV4 !== null && isForbiddenIpv4Uint32(embeddedV4);
}

/**
 * Returns `true` when an IP literal is private, loopback, link-local, metadata, or otherwise disallowed for remote HTTPS endpoints.
 *
 * @param {string} rawHost
 * @returns {boolean}
 */
function isForbiddenIp(rawHost) {
  const host = stripBracketsAndTrailingDots(rawHost);
  if (!ipaddr.isValid(host)) return false;

  const addr = ipaddr.parse(host);
  return addr.kind() === 'ipv4' ? isForbiddenIpv4Addr(addr) : isForbiddenIpv6Addr(addr);
}

function isCanonicalLoopbackHost(rawHost) {
  const host = stripBracketsAndTrailingDots(rawHost);
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function isHttpsNonLoopbackEndpoint(rawUrl) {
  try {
    const parsed = validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps: true });
    return parsed.protocol === 'https:' && !isCanonicalLoopbackHost(parsed.hostname);
  } catch (_err) {
    return false;
  }
}

const URL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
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
  } catch (_err) {
    return null;
  }
}

function assertRemoteHttpsEndpointAllowed(parsed, cleanHost, allowRemoteHttps) {
  if (!allowRemoteHttps) {
    throw new RangeError(
      `Non-loopback endpoint "${cleanHost}" requires allowRemoteHttps: true (permitted loopback hosts: 127.0.0.1, localhost, ::1)`
    );
  }
  if (parsed.protocol !== 'https:') {
    throw new RangeError('Remote translation endpoints must use https:');
  }
  if (isForbiddenInternalHostname(cleanHost)) {
    throw new RangeError(`Forbidden local/internal hostname for remote HTTPS endpoint: "${cleanHost}"`);
  }
  if (isForbiddenIp(cleanHost)) {
    throw new RangeError(`Forbidden private, loopback, or reserved IP address: "${cleanHost}"`);
  }
  if (!ipaddr.isValid(cleanHost) && !cleanHost.includes('.')) {
    throw new RangeError(`Single-label internal hostname is forbidden for remote HTTPS endpoint: "${cleanHost}"`);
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
    throw new TypeError('Endpoint URL must be a non-empty string');
  }
  if (URL_CONTROL_CHAR_RE.test(rawUrl) || rawUrl.includes('\\')) {
    throw new RangeError('Endpoint URL must not contain control characters or backslashes');
  }
  const trimmed = rawUrl.trim();
  const parsed = safeParseUrl(trimmed);
  if (!parsed) {
    throw new RangeError('Malformed endpoint URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RangeError(`Unsupported endpoint scheme "${parsed.protocol}" (expected http: or https:)`);
  }
  if (!STRICT_HTTP_SCHEME_PREFIX_RE.test(trimmed)) {
    throw new RangeError('Endpoint URL must use canonical http:// or https:// followed by host');
  }
  const rawAuthority = trimmed.slice(trimmed.indexOf('://') + 3).split(/[/?#]/)[0];
  if (!rawAuthority || rawAuthority.includes('@') || parsed.username || parsed.password) {
    throw new RangeError('Endpoint URL must not contain userinfo credentials');
  }
  if (parsed.hash) {
    throw new RangeError('Endpoint URL must not contain a URL fragment (#)');
  }
  if (parsed.hostname.includes('%')) {
    throw new RangeError('IPv6 zone identifiers are forbidden in endpoint URLs');
  }

  const cleanHost = stripBracketsAndTrailingDots(parsed.hostname);
  if (!cleanHost) {
    throw new RangeError('Endpoint URL hostname is empty');
  }
  if (isCanonicalLoopbackHost(cleanHost)) {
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
  isCanonicalLoopbackHost,
  isHttpsNonLoopbackEndpoint,
  safeParseUrl,
  validateTranslationEndpointUrl,
};
