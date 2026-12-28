#!/usr/bin/env node
'use strict';

/**
 * Reproducible Public HTTPS SRI-Pinned Modular Userscript Builder
 * (`ko-thought-translator.user.js` + `.meta.js` — Extenra v6.1.0+ / `AddonManifest.v4`).
 *
 * Reads all declared `permissions.net.httpsHosts` from `addon-manifest.v4.json` and invokes
 * Extenra's `addon-host --build-addon-userscript` with `--grant-xhr`, every declared `--connect` host,
 * `--update-base-url`, and SRI-pinned `--host-lib-url` + `--host-lib-sha256` (`#sha256=<64-hex>`)
 * so published Userscript assets never lose CSP/CORS transport, supply-chain integrity, or auto-updates.
 */

const { assertSupportedNodeVersion, assertCliMainNodeVersion } = require('../host/node-version-guard');
if (require.main === module) assertCliMainNodeVersion('[build-userscript]');

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const {
  lstatNoFollow,
  assertSafeLocalPath,
  assertNoSymlinkAncestors,
  ensureSafeDirectorySync,
  assertSafeOutputFilePath,
  readRegularFileNoSymlink,
  readRegularFileInsideDir,
  writeRegularFileNoSymlink,
} = require('./fs-safety');
const {
  stripBracketsAndTrailingDots,
  isCanonicalLoopbackHost,
  isForbiddenInternalHostname,
  isForbiddenIp,
  safeParseUrl,
} = require('../src/adapters/translators/endpoint-validator');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');
const DEFAULT_UPDATE_BASE_URL =
  'https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download';
const DEFAULT_HOST_LIB_URL =
  'https://github.com/jaeseongs95/extenra/releases/download/v6.1.0/antigravity-remote-host.lib.js';
const DEFAULT_HOST_LIB_SHA256 =
  '5ae561fcc73a8e09ac5b8e0307d59f648c54e0865bd7c4740b04bd549d3d7a44';

const RFC_HOST_LABEL_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const CONTROL_OR_WHITESPACE_RE = /[\s\u0000-\u001f\u007f]/;
const HEX_SHA256_RE = /^[a-f0-9]{64}$/i;

/**
 * Resolves the sibling Extenra `bin/addon-host.js` binary path or validates a caller-provided override.
 *
 * @param {string | null} [customBinPath=null]
 * @returns {string}
 */
function resolveExtenraBinPath(customBinPath = null) {
  if (customBinPath) {
    return assertSafeLocalPath(customBinPath, { label: 'extenraBinPath' });
  }
  const candidates = [path.resolve(REPO_ROOT, '..', 'extenra', 'bin', 'addon-host.js')];
  for (const candidate of candidates) {
    const st = lstatNoFollow(candidate);
    if (st && !st.isSymbolicLink() && st.isFile()) return candidate;
  }
  return candidates[0];
}

function stripTrailingSlashes(raw) {
  const str = String(raw || '');
  let end = str.length;
  while (end > 0 && str.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === str.length ? str : str.slice(0, end);
}

function assertSafeConnectHost(rawHost) {
  if (
    typeof rawHost !== 'string' ||
    !rawHost ||
    rawHost.length > 253 ||
    CONTROL_OR_WHITESPACE_RE.test(rawHost) ||
    rawHost.startsWith('-') ||
    rawHost.startsWith('.') ||
    rawHost.endsWith('.')
  ) {
    throw new Error(`ERR_INVALID_CONNECT_HOST:${String(rawHost)}`);
  }
  const labels = rawHost.split('.');
  if (labels.some((label) => !RFC_HOST_LABEL_RE.test(label))) {
    throw new Error(`ERR_INVALID_CONNECT_HOST:${rawHost}`);
  }
  return rawHost;
}

function validateHttpsPublicUrl(rawUrl) {
  if (
    typeof rawUrl !== 'string' ||
    !rawUrl ||
    CONTROL_OR_WHITESPACE_RE.test(rawUrl) ||
    rawUrl.startsWith('-') ||
    rawUrl.includes('\\') ||
    !/^https:\/\/[^/?#\\]/i.test(rawUrl)
  ) {
    return null;
  }
  const rawAuthority = rawUrl.slice(8).split(/[/?#]/)[0];
  if (!rawAuthority || rawAuthority.includes('@')) {
    return null;
  }
  const parsed = safeParseUrl(rawUrl);
  if (
    !parsed ||
    parsed.protocol !== 'https:' ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    rawUrl.includes('#') ||
    parsed.search ||
    rawUrl.includes('?')
  ) {
    return null;
  }
  try {
    assertSafeConnectHost(parsed.hostname);
  } catch (_err) {
    return null;
  }
  const cleanHost = stripBracketsAndTrailingDots(parsed.hostname);
  if (
    !cleanHost ||
    cleanHost.includes('%') ||
    isForbiddenInternalHostname(cleanHost) ||
    isCanonicalLoopbackHost(cleanHost) ||
    isForbiddenIp(cleanHost) ||
    !cleanHost.includes('.')
  ) {
    return null;
  }
  return `${parsed.origin}${stripTrailingSlashes(parsed.pathname)}`;
}

function assertSafeUpdateBaseUrl(rawUrl) {
  const normalized = validateHttpsPublicUrl(rawUrl);
  if (!normalized) {
    throw new Error(`ERR_INVALID_UPDATE_BASE_URL:${String(rawUrl)}`);
  }
  return normalized;
}

function assertSafeHostLibUrl(rawUrl) {
  const normalized = validateHttpsPublicUrl(rawUrl);
  if (!normalized) {
    throw new Error(`ERR_INVALID_HOST_LIB_URL:${String(rawUrl)}`);
  }
  return normalized;
}

function assertSafeHostLibSha256(rawSha) {
  if (typeof rawSha !== 'string' || !HEX_SHA256_RE.test(rawSha.trim())) {
    throw new Error(`ERR_INVALID_HOST_LIB_SHA256:${String(rawSha)}`);
  }
  return rawSha.trim().toLowerCase();
}

function appendHostLibArgs(args, hostLibUrl, hostLibSha256, hostLibFile) {
  let normalizedHostLibUrl = '';
  if (hostLibUrl !== null && hostLibUrl !== undefined && hostLibUrl !== '') {
    normalizedHostLibUrl = assertSafeHostLibUrl(hostLibUrl);
    args.push('--host-lib-url', normalizedHostLibUrl);
  }
  let normalizedHostLibSha256 = '';
  if (hostLibSha256 !== null && hostLibSha256 !== undefined && hostLibSha256 !== '') {
    normalizedHostLibSha256 = assertSafeHostLibSha256(hostLibSha256);
    args.push('--host-lib-sha256', normalizedHostLibSha256);
  }
  if (hostLibFile !== null && hostLibFile !== undefined && hostLibFile !== '') {
    const safeLibFile = assertSafeLocalPath(hostLibFile, { label: 'hostLibFile' });
    args.push('--host-lib-file', safeLibFile);
    if (!normalizedHostLibSha256) {
      const libBuf = readRegularFileNoSymlink(safeLibFile, { label: 'hostLibFile', rejectHardlinks: true });
      normalizedHostLibSha256 = crypto.hash('sha256', libBuf, 'hex');
    }
  }
  if (normalizedHostLibUrl && !normalizedHostLibSha256) {
    throw new Error(`ERR_INVALID_HOST_LIB_SHA256:${String(hostLibSha256)}`);
  }
  return { normalizedHostLibUrl, normalizedHostLibSha256 };
}

function buildUserscriptArgs({
  manifestPath = DEFAULT_MANIFEST_PATH,
  outDir,
  updateBaseUrl = DEFAULT_UPDATE_BASE_URL,
  hostLibUrl = DEFAULT_HOST_LIB_URL,
  hostLibSha256 = DEFAULT_HOST_LIB_SHA256,
  hostLibFile = null,
  manifestObj = null,
} = {}) {
  if (!outDir || typeof outDir !== 'string') {
    throw new Error('ERR_MISSING_OUT_DIR');
  }
  const safeOutDir = assertSafeLocalPath(outDir, { label: 'outDir' });
  const safeManifestPath = assertSafeLocalPath(manifestPath, { label: 'manifestPath' });
  const manifest =
    manifestObj ||
    JSON.parse(
      readRegularFileNoSymlink(safeManifestPath, { label: 'manifestPath', rejectHardlinks: true }).toString('utf8')
    );
  const rawHosts =
    manifest && manifest.permissions && manifest.permissions.net && Array.isArray(manifest.permissions.net.httpsHosts)
      ? manifest.permissions.net.httpsHosts
      : [];
  if (rawHosts.length === 0) {
    throw new Error('ERR_EMPTY_MANIFEST_HTTPS_HOSTS');
  }
  const httpsHosts = rawHosts.map((host) => assertSafeConnectHost(host));

  const args = [
    '--build-addon-userscript',
    '--manifest',
    safeManifestPath,
    '--out-dir',
    safeOutDir,
    '--grant-xhr',
  ];
  for (const host of httpsHosts) {
    args.push('--connect', host);
  }
  let normalizedUpdateBaseUrl = '';
  if (updateBaseUrl !== null && updateBaseUrl !== undefined && updateBaseUrl !== '') {
    normalizedUpdateBaseUrl = assertSafeUpdateBaseUrl(updateBaseUrl);
    args.push('--update-base-url', normalizedUpdateBaseUrl);
  }
  const { normalizedHostLibUrl, normalizedHostLibSha256 } = appendHostLibArgs(
    args,
    hostLibUrl,
    hostLibSha256,
    hostLibFile
  );
  return {
    args,
    manifest,
    httpsHosts,
    normalizedUpdateBaseUrl,
    normalizedHostLibUrl,
    normalizedHostLibSha256,
  };
}

function verifyUserscriptUrlsAndSri(label, content, expectations) {
  if (expectations.baseUrl) {
    const escapedMeta = RegExp.escape(expectations.expectedMetaUrl);
    if (!new RegExp(`^// @updateURL\\s+${escapedMeta}$`, 'm').test(content)) {
      throw new Error(`ERR_MISSING_UPDATE_URL:${label}`);
    }
    const escapedUser = RegExp.escape(expectations.expectedUserUrl);
    if (!new RegExp(`^// @downloadURL\\s+${escapedUser}$`, 'm').test(content)) {
      throw new Error(`ERR_MISSING_DOWNLOAD_URL:${label}`);
    }
  }
  if (expectations.expectedRequire) {
    const escapedReq = RegExp.escape(expectations.expectedRequire);
    if (!new RegExp(`^// @require\\s+${escapedReq}$`, 'm').test(content)) {
      throw new Error(`ERR_MISSING_HOST_LIB_SRI:${label}`);
    }
  }
}

function extractStrictUserscriptHeaderBlock(label, content) {
  if (typeof content !== 'string') {
    throw new Error(`ERR_INVALID_USERSCRIPT_HEADER:${label}`);
  }
  const normalized = content.replace(/\r\n/g, '\n');
  const openMatches = Array.from(normalized.matchAll(/^\/\/ ==UserScript==$/gm));
  const closeMatches = Array.from(normalized.matchAll(/^\/\/ ==\/UserScript==$/gm));
  if (openMatches.length !== 1 || closeMatches.length !== 1) {
    throw new Error(`ERR_INVALID_USERSCRIPT_HEADER:${label}`);
  }
  const openIdx = openMatches[0].index;
  const closeIdx = closeMatches[0].index;
  if (openIdx !== 0 || closeIdx <= openIdx) {
    throw new Error(`ERR_INVALID_USERSCRIPT_HEADER:${label}`);
  }
  return normalized.slice(openIdx, closeIdx + '// ==/UserScript=='.length);
}

function verifySingleUserscriptHeader(label, content, expectations) {
  const headerBlock = extractStrictUserscriptHeaderBlock(label, content);
  if (!new RegExp(`^// @version\\s+${RegExp.escape(String(expectations.version))}$`, 'm').test(headerBlock)) {
    throw new Error(`ERR_USERSCRIPT_VERSION_MISMATCH:${label}`);
  }
  if (!/^\/\/ @grant\s+GM_xmlhttpRequest$/m.test(headerBlock)) {
    throw new Error(`ERR_MISSING_GRANT_GM_XHR:${label}`);
  }
  for (const host of expectations.httpsHosts) {
    const escapedHost = RegExp.escape(String(host));
    if (!new RegExp(`^// @connect\\s+${escapedHost}$`, 'm').test(headerBlock)) {
      throw new Error(`ERR_MISSING_CONNECT_HOST:${label}:${host}`);
    }
  }
  verifyUserscriptUrlsAndSri(label, headerBlock, expectations);
}

function verifyUserscriptMetadata({
  metaContent,
  userContent,
  manifest,
  updateBaseUrl = DEFAULT_UPDATE_BASE_URL,
  hostLibUrl = DEFAULT_HOST_LIB_URL,
  hostLibSha256 = DEFAULT_HOST_LIB_SHA256,
}) {
  const baseUrl = stripTrailingSlashes(updateBaseUrl);
  const expectedMetaUrl = `${baseUrl}/${manifest.pluginId}.meta.js`;
  const expectedUserUrl = `${baseUrl}/${manifest.pluginId}.user.js`;
  if (hostLibUrl && (!hostLibSha256 || !HEX_SHA256_RE.test(String(hostLibSha256).trim()))) {
    throw new Error('ERR_MISSING_HOST_LIB_SRI:hostLibSha256');
  }
  const expectedRequire =
    hostLibUrl && hostLibSha256 ? `${stripTrailingSlashes(hostLibUrl)}#sha256=${hostLibSha256.trim().toLowerCase()}` : '';
  const httpsHosts =
    manifest && manifest.permissions && manifest.permissions.net && Array.isArray(manifest.permissions.net.httpsHosts)
      ? manifest.permissions.net.httpsHosts
      : [];
  const expectations = {
    version: manifest.version,
    httpsHosts,
    baseUrl,
    expectedMetaUrl,
    expectedUserUrl,
    expectedRequire,
  };

  verifySingleUserscriptHeader('meta.js', metaContent, expectations);
  verifySingleUserscriptHeader('user.js', userContent, expectations);
  return {
    ok: true,
    version: manifest.version,
    connectCount: httpsHosts.length,
    updateUrl: expectedMetaUrl,
    downloadUrl: expectedUserUrl,
    hostLibRequire: expectedRequire,
  };
}

/**
 * Builds verified SRI-pinned modular `.user.js` and `.meta.js` Userscript assets via Extenra in an isolated staging directory.
 *
 * @param {{ manifestPath?: string, outDir: string, updateBaseUrl?: string, hostLibUrl?: string, hostLibSha256?: string, hostLibFile?: string | null, extenraBinPath?: string | null, nodeVersion?: string }} [options]
 * @returns {Record<string, unknown>}
 */
function buildUserscript({
  manifestPath = DEFAULT_MANIFEST_PATH,
  outDir,
  updateBaseUrl = DEFAULT_UPDATE_BASE_URL,
  hostLibUrl = DEFAULT_HOST_LIB_URL,
  hostLibSha256 = DEFAULT_HOST_LIB_SHA256,
  hostLibFile = null,
  extenraBinPath = null,
  nodeVersion = undefined,
} = {}) {
  assertSupportedNodeVersion(nodeVersion);
  if (!outDir || typeof outDir !== 'string') {
    throw new Error('ERR_MISSING_OUT_DIR');
  }
  assertSafeLocalPath(outDir, { label: 'outDir' });
  const binPath = resolveExtenraBinPath(extenraBinPath);
  assertNoSymlinkAncestors(binPath);
  const binStat = lstatNoFollow(binPath);
  if (!binStat || !binStat.isFile()) {
    throw new Error(`ERR_EXTENRA_BIN_NOT_FOUND:${binPath}`);
  }

  const prepared = buildUserscriptArgs({
    manifestPath,
    outDir,
    updateBaseUrl,
    hostLibUrl,
    hostLibSha256,
    hostLibFile,
  });
  const { manifest, normalizedUpdateBaseUrl, normalizedHostLibUrl, normalizedHostLibSha256 } = prepared;
  const safeOutDir = ensureSafeDirectorySync(outDir, { label: 'outDir' });
  const metaFileName = `${manifest.pluginId}.meta.js`;
  const userFileName = `${manifest.pluginId}.user.js`;
  assertSafeOutputFilePath(safeOutDir, metaFileName);
  assertSafeOutputFilePath(safeOutDir, userFileName);

  // Build inside a fresh isolated staging subdirectory so external tooling can never overwrite pre-existing hardlinks/symlinks in outDir.
  const stageDir = fs.mkdtempSync(path.join(safeOutDir, '.userscript-stage-'));
  try {
    const stageArgs = prepared.args.slice();
    const outDirFlagIdx = stageArgs.indexOf('--out-dir');
    if (outDirFlagIdx >= 0 && outDirFlagIdx + 1 < stageArgs.length) {
      stageArgs[outDirFlagIdx + 1] = stageDir;
    }
    const stdout = execFileSync(process.execPath, [binPath, ...stageArgs], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const result = JSON.parse(stdout.trim());
    if (!result || result.ok !== true || result.astViolations !== 0) {
      throw new Error(`ERR_USERSCRIPT_BUILD_FAILED:${stdout}`);
    }

    const metaRead = readRegularFileInsideDir(stageDir, result.metaPath, { label: 'metaPath', rejectHardlinks: true });
    const userRead = readRegularFileInsideDir(stageDir, result.userscriptPath, {
      label: 'userscriptPath',
      rejectHardlinks: true,
    });
    const metaContent = metaRead.content.toString('utf8');
    const userContent = userRead.content.toString('utf8');
    const verification = verifyUserscriptMetadata({
      metaContent,
      userContent,
      manifest,
      updateBaseUrl: normalizedUpdateBaseUrl,
      hostLibUrl: normalizedHostLibUrl,
      hostLibSha256: normalizedHostLibSha256,
    });

    const finalMetaPath = writeRegularFileNoSymlink(safeOutDir, metaFileName, metaContent, 'utf8');
    const finalUserPath = writeRegularFileNoSymlink(safeOutDir, userFileName, userContent, 'utf8');
    return {
      ...result,
      outDir: safeOutDir,
      metaPath: finalMetaPath,
      userscriptPath: finalUserPath,
      verification,
    };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function parseBuildUserscriptCliArgs(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      'out-dir': { type: 'string' },
      manifest: { type: 'string' },
      'update-base-url': { type: 'string' },
      'host-lib-url': { type: 'string' },
      'host-lib-sha256': { type: 'string' },
      'host-lib-file': { type: 'string' },
      'extenra-bin': { type: 'string' },
    },
  });
  if (positionals.length > 0) {
    throw new Error(`ERR_UNKNOWN_CLI_ARG:${positionals[0]}`);
  }
  return {
    outDir: values['out-dir'] || path.join(REPO_ROOT, 'dist', 'userscript'),
    manifestPath: values.manifest || DEFAULT_MANIFEST_PATH,
    updateBaseUrl: values['update-base-url'] !== undefined ? values['update-base-url'] : DEFAULT_UPDATE_BASE_URL,
    hostLibUrl: values['host-lib-url'] !== undefined ? values['host-lib-url'] : DEFAULT_HOST_LIB_URL,
    hostLibSha256: values['host-lib-sha256'] !== undefined ? values['host-lib-sha256'] : DEFAULT_HOST_LIB_SHA256,
    hostLibFile: values['host-lib-file'] || null,
    extenraBinPath: values['extenra-bin'] || null,
  };
}

if (require.main === module) {
  try {
    const cliOpts = parseBuildUserscriptCliArgs(process.argv.slice(2));
    const out = buildUserscript(cliOpts);
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } catch (err) {
    process.stderr.write(`[build-userscript] ${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_MANIFEST_PATH,
  DEFAULT_UPDATE_BASE_URL,
  DEFAULT_HOST_LIB_URL,
  DEFAULT_HOST_LIB_SHA256,
  resolveExtenraBinPath,
  assertSafeConnectHost,
  assertSafeUpdateBaseUrl,
  assertSafeHostLibUrl,
  assertSafeHostLibSha256,
  buildUserscriptArgs,
  verifyUserscriptMetadata,
  parseBuildUserscriptCliArgs,
  buildUserscript,
};
