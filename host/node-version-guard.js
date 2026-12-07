'use strict';

/**
 * Node.js runtime minimum-version policy and fail-fast guard for `antigravity-ko-translator` v4+.
 * Zero external dependencies and zero disk I/O so CLI and release scripts fail fast on Node.js < 24.0.0.
 */

const MIN_NODE_MAJOR = 24;
const MIN_NODE_RANGE = '>=24.0.0';
const SEMVER_CORE_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SEMVER_IDENT_RE = /^[0-9A-Za-z-]+$/;
const DIGITS_ONLY_RE = /^\d+$/;

/**
 * @typedef {object} ParsedSemver
 * @property {number} major
 * @property {number} minor
 * @property {number} patch
 * @property {string[] | null} prerelease
 * @property {string[] | null} build
 */

/**
 * @typedef {object} NodeVersionCheckResult
 * @property {boolean} ok - Whether the detected Node.js version satisfies `>= <minMajor>.0.0` (strict SemVer 2.0.0).
 * @property {number | null} major - Parsed major version number, or `null` when malformed.
 * @property {string} version - Raw version string inspected.
 * @property {number} minMajor - Required minimum Node.js major version.
 * @property {string | null} reason - Error code (`ERR_UNSUPPORTED_NODE_VERSION`) when unsupported, otherwise `null`.
 * @property {string | null} message - Human-readable diagnostic message when unsupported, otherwise `null`.
 */

function parseDotIdentifiers(raw, rejectNumericLeadingZero) {
  if (!raw) return null;
  const parts = raw.split('.');
  for (const part of parts) {
    if (!SEMVER_IDENT_RE.test(part)) return null;
    if (rejectNumericLeadingZero && DIGITS_ONLY_RE.test(part) && part.length > 1 && part.startsWith('0')) {
      return null;
    }
  }
  return parts;
}

/**
 * Parses a strict SemVer 2.0.0 version string (with optional leading `v`).
 * Rejects leading zeros (`024.0.0`, `24.00.0`), empty or malformed prerelease/build tags (`24.0.0-`, `24.0.0+!`),
 * and trailing garbage (`24.0.0garbage`).
 *
 * @param {string} versionStr
 * @returns {ParsedSemver | null}
 */
function parseStrictSemver(versionStr) {
  if (typeof versionStr !== 'string') return null;
  let s = versionStr.trim();
  if (s.startsWith('v')) s = s.slice(1);
  if (!s) return null;

  let build = null;
  const plusIdx = s.indexOf('+');
  if (plusIdx >= 0) {
    build = parseDotIdentifiers(s.slice(plusIdx + 1), false);
    if (!build) return null;
    s = s.slice(0, plusIdx);
  }

  let prerelease = null;
  const dashIdx = s.indexOf('-');
  if (dashIdx >= 0) {
    prerelease = parseDotIdentifiers(s.slice(dashIdx + 1), true);
    if (!prerelease) return null;
    s = s.slice(0, dashIdx);
  }

  const core = SEMVER_CORE_RE.exec(s);
  if (!core) return null;
  const major = Number.parseInt(core[1], 10);
  const minor = Number.parseInt(core[2], 10);
  const patch = Number.parseInt(core[3], 10);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return { major, minor, patch, prerelease, build };
}

/**
 * Parses the leading major version number from a strict SemVer 2.0.0 Node.js version string
 * (e.g. `"24.19.0"` or `"v24.19.0"`).
 *
 * @param {string} versionStr
 * @returns {number | null}
 */
function parseNodeMajor(versionStr) {
  const parsed = parseStrictSemver(versionStr);
  return parsed ? parsed.major : null;
}

function isAtLeastMinMajorRelease(parsed, minMajor) {
  if (!parsed) return false;
  if (parsed.major !== minMajor) return parsed.major > minMajor;
  if (parsed.minor > 0 || parsed.patch > 0) return true;
  return parsed.prerelease === null;
}

/**
 * Evaluates whether a Node.js runtime version strictly satisfies `>= <minMajor>.0.0` under SemVer 2.0.0.
 * Prereleases strictly below `<minMajor>.0.0` (e.g. `24.0.0-pre`, `24.0.0-rc.1`) and malformed versions fail closed.
 *
 * @param {string} [versionStr=process.versions.node]
 * @param {number} [minMajor=MIN_NODE_MAJOR]
 * @returns {Readonly<NodeVersionCheckResult>}
 */
function checkNodeVersion(versionStr = process.versions.node, minMajor = MIN_NODE_MAJOR) {
  const normalized = typeof versionStr === 'string' ? versionStr.trim() : '';
  const parsed = parseStrictSemver(normalized);
  const major = parsed ? parsed.major : null;
  const validMinMajor = Number.isSafeInteger(minMajor) && minMajor >= 1;
  const effectiveMinMajor = validMinMajor ? minMajor : MIN_NODE_MAJOR;
  if (validMinMajor && isAtLeastMinMajorRelease(parsed, effectiveMinMajor)) {
    return Object.freeze({
      ok: true,
      major,
      version: normalized,
      minMajor: effectiveMinMajor,
      reason: null,
      message: null,
    });
  }
  const display = normalized || 'unknown';
  return Object.freeze({
    ok: false,
    major,
    version: display,
    minMajor: effectiveMinMajor,
    reason: 'ERR_UNSUPPORTED_NODE_VERSION',
    message: `antigravity-ko-translator requires Node.js >= ${effectiveMinMajor}.0.0 (detected: ${display}). Please upgrade Node.js to v${effectiveMinMajor} LTS or newer.`,
  });
}

/**
 * Asserts that the current or provided Node.js version meets `>= <minMajor>.0.0`.
 * Throws an `Error` with `.code = 'ERR_UNSUPPORTED_NODE_VERSION'` when unsupported.
 *
 * @param {string} [versionStr=process.versions.node]
 * @param {number} [minMajor=MIN_NODE_MAJOR]
 * @returns {Readonly<NodeVersionCheckResult>}
 */
function assertSupportedNodeVersion(versionStr = process.versions.node, minMajor = MIN_NODE_MAJOR) {
  const result = checkNodeVersion(versionStr, minMajor);
  if (!result.ok) {
    const err = new Error(result.message);
    err.code = result.reason;
    throw err;
  }
  return result;
}

/**
 * Top-level CLI fail-fast guard intended to execute BEFORE any third-party `require()` or disk I/O
 * when an entrypoint script runs directly (`require.main === module`).
 *
 * @param {string} [prefix='[ko-thought-translator]']
 * @param {{ versionStr?: string, minMajor?: number, stderr?: { write: (s: string) => unknown }, exit?: (code: number) => void } | null} [options=null]
 * @returns {Readonly<NodeVersionCheckResult> | null}
 */
function assertCliMainNodeVersion(prefix = '[ko-thought-translator]', options = null) {
  const opts = options && typeof options === 'object' ? options : {};
  const {
    versionStr = process.versions.node,
    minMajor = MIN_NODE_MAJOR,
    stderr = process.stderr,
    exit = process.exit,
  } = opts;
  try {
    return assertSupportedNodeVersion(versionStr, minMajor);
  } catch (err) {
    const code = err && err.code ? `${err.code}: ` : '';
    const msg = err && err.message ? err.message : String(err);
    stderr.write(`${prefix} error: ${code}${msg}\n`);
    exit(1);
    return null;
  }
}

module.exports = {
  MIN_NODE_MAJOR,
  MIN_NODE_RANGE,
  parseStrictSemver,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
  assertCliMainNodeVersion,
};
