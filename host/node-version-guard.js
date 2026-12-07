'use strict';

/**
 * Node.js runtime minimum-version policy and fail-fast guard for `antigravity-ko-translator` v4+.
 * Zero external dependencies so CLI and release scripts fail fast on Node.js < 24.
 */

const MIN_NODE_MAJOR = 24;
const MIN_NODE_RANGE = '>=24.0.0';

/**
 * @typedef {object} NodeVersionCheckResult
 * @property {boolean} ok - Whether the detected Node.js version satisfies the minimum major requirement.
 * @property {number | null} major - Parsed major version number, or `null` when malformed.
 * @property {string} version - Raw version string inspected.
 * @property {number} minMajor - Required minimum Node.js major version.
 * @property {string | null} reason - Error code (`ERR_UNSUPPORTED_NODE_VERSION`) when unsupported, otherwise `null`.
 * @property {string | null} message - Human-readable diagnostic message when unsupported, otherwise `null`.
 */

/**
 * Parses the leading major version number from a Node.js version string (e.g. `"24.19.0"` or `"v24.19.0"`).
 *
 * @param {string} versionStr
 * @returns {number | null}
 */
function parseNodeMajor(versionStr) {
  if (typeof versionStr !== 'string') return null;
  const match = /^v?(\d+)\.\d+\.\d+(?:$|[-+])/.exec(versionStr.trim());
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(major) ? major : null;
}

/**
 * Evaluates whether a Node.js runtime version satisfies the minimum supported major version.
 *
 * @param {string} [versionStr=process.versions.node]
 * @param {number} [minMajor=MIN_NODE_MAJOR]
 * @returns {Readonly<NodeVersionCheckResult>}
 */
function checkNodeVersion(versionStr = process.versions.node, minMajor = MIN_NODE_MAJOR) {
  const normalized = typeof versionStr === 'string' ? versionStr.trim() : '';
  const major = parseNodeMajor(normalized);
  const validMinMajor = Number.isSafeInteger(minMajor) && minMajor >= 1;
  const effectiveMinMajor = validMinMajor ? minMajor : MIN_NODE_MAJOR;
  if (validMinMajor && major !== null && major >= effectiveMinMajor) {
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
 * Asserts that the current or provided Node.js version meets the minimum supported major version.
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

module.exports = {
  MIN_NODE_MAJOR,
  MIN_NODE_RANGE,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
};
