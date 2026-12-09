#!/usr/bin/env node
'use strict';

/**
 * Reproducible Public HTTPS Modular Userscript Builder (`ko-thought-translator.user.js` + `.meta.js`).
 *
 * Reads all declared `permissions.net.httpsHosts` from `addon-manifest.v3.json` and invokes
 * Extenra's `addon-host --build-addon-userscript` with `--grant-xhr`, every declared `--connect` host,
 * and `--update-base-url` so published Userscript assets never lose CSP/CORS transport or auto-updates.
 */

const { assertSupportedNodeVersion, assertCliMainNodeVersion } = require('../host/node-version-guard');
if (require.main === module) assertCliMainNodeVersion('[build-userscript]');

const fs = require('node:fs');
const path = require('node:path');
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
} = require('../src/adapters/translators/endpoint-validator');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v3.json');
const DEFAULT_UPDATE_BASE_URL =
  'https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download';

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

const RFC_HOST_LABEL_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const CONTROL_OR_WHITESPACE_RE = /[\s\u0000-\u001f\u007f]/;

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

function assertSafeUpdateBaseUrl(rawUrl) {
  if (
    typeof rawUrl !== 'string' ||
    !rawUrl ||
    CONTROL_OR_WHITESPACE_RE.test(rawUrl) ||
    rawUrl.startsWith('-') ||
    rawUrl.includes('\\') ||
    !/^https:\/\/[^/?#\\]/i.test(rawUrl)
  ) {
    throw new Error(`ERR_INVALID_UPDATE_BASE_URL:${String(rawUrl)}`);
  }
  const rawAuthority = rawUrl.slice(8).split(/[/?#]/)[0];
  if (!rawAuthority || rawAuthority.includes('@')) {
    throw new Error(`ERR_INVALID_UPDATE_BASE_URL:${rawUrl}`);
  }
  const parsed = URL.parse(rawUrl);
  if (!parsed) {
    throw new Error(`ERR_INVALID_UPDATE_BASE_URL:${rawUrl}`);
  }
  if (
    parsed.protocol !== 'https:' ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    rawUrl.includes('#') ||
    parsed.search ||
    rawUrl.includes('?')
  ) {
    throw new Error(`ERR_INVALID_UPDATE_BASE_URL:${rawUrl}`);
  }
  try {
    assertSafeConnectHost(parsed.hostname);
  } catch (_err) {
    throw new Error(`ERR_INVALID_UPDATE_BASE_URL:${rawUrl}`);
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
    throw new Error(`ERR_INVALID_UPDATE_BASE_URL:${rawUrl}`);
  }
  return `${parsed.origin}${stripTrailingSlashes(parsed.pathname)}`;
}

function buildUserscriptArgs({
  manifestPath = DEFAULT_MANIFEST_PATH,
  outDir,
  updateBaseUrl = DEFAULT_UPDATE_BASE_URL,
  manifestObj = null,
} = {}) {
  if (!outDir || typeof outDir !== 'string') {
    throw new Error('ERR_MISSING_OUT_DIR');
  }
  const safeOutDir = assertSafeLocalPath(outDir, { label: 'outDir' });
  const safeManifestPath = assertSafeLocalPath(manifestPath, { label: 'manifestPath' });
  const manifest = manifestObj || JSON.parse(readRegularFileNoSymlink(safeManifestPath, { label: 'manifestPath' }).toString('utf8'));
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
  return { args, manifest, httpsHosts, normalizedUpdateBaseUrl };
}

function verifyUserscriptMetadata({
  metaContent,
  userContent,
  manifest,
  updateBaseUrl = DEFAULT_UPDATE_BASE_URL,
}) {
  const baseUrl = stripTrailingSlashes(updateBaseUrl);
  const expectedMetaUrl = `${baseUrl}/${manifest.pluginId}.meta.js`;
  const expectedUserUrl = `${baseUrl}/${manifest.pluginId}.user.js`;
  const httpsHosts =
    manifest && manifest.permissions && manifest.permissions.net && Array.isArray(manifest.permissions.net.httpsHosts)
      ? manifest.permissions.net.httpsHosts
      : [];

  for (const [label, content] of [
    ['meta.js', metaContent],
    ['user.js', userContent],
  ]) {
    if (typeof content !== 'string' || !content.includes('// ==UserScript==')) {
      throw new Error(`ERR_INVALID_USERSCRIPT_HEADER:${label}`);
    }
    if (!new RegExp(`^// @version\\s+${RegExp.escape(String(manifest.version))}$`, 'm').test(content)) {
      throw new Error(`ERR_USERSCRIPT_VERSION_MISMATCH:${label}`);
    }
    if (!/^\/\/ @grant\s+GM_xmlhttpRequest$/m.test(content)) {
      throw new Error(`ERR_MISSING_GRANT_GM_XHR:${label}`);
    }
    for (const host of httpsHosts) {
      const escapedHost = RegExp.escape(String(host));
      if (!new RegExp(`^// @connect\\s+${escapedHost}$`, 'm').test(content)) {
        throw new Error(`ERR_MISSING_CONNECT_HOST:${label}:${host}`);
      }
    }
    if (baseUrl) {
      if (!content.includes(`@updateURL    ${expectedMetaUrl}`) && !content.includes(`@updateURL ${expectedMetaUrl}`)) {
        throw new Error(`ERR_MISSING_UPDATE_URL:${label}`);
      }
      if (!content.includes(`@downloadURL  ${expectedUserUrl}`) && !content.includes(`@downloadURL ${expectedUserUrl}`)) {
        throw new Error(`ERR_MISSING_DOWNLOAD_URL:${label}`);
      }
    }
  }
  return {
    ok: true,
    version: manifest.version,
    connectCount: httpsHosts.length,
    updateUrl: expectedMetaUrl,
    downloadUrl: expectedUserUrl,
  };
}

/**
 * Builds verified modular `.user.js` and `.meta.js` Userscript assets via Extenra in an isolated staging directory.
 *
 * @param {{ manifestPath?: string, outDir: string, updateBaseUrl?: string, extenraBinPath?: string | null, nodeVersion?: string }} [options]
 * @returns {Record<string, unknown>}
 */
function buildUserscript({
  manifestPath = DEFAULT_MANIFEST_PATH,
  outDir,
  updateBaseUrl = DEFAULT_UPDATE_BASE_URL,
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

  const { manifest } = buildUserscriptArgs({ manifestPath, outDir, updateBaseUrl });
  const safeOutDir = ensureSafeDirectorySync(outDir, { label: 'outDir' });
  const metaFileName = `${manifest.pluginId}.meta.js`;
  const userFileName = `${manifest.pluginId}.user.js`;
  assertSafeOutputFilePath(safeOutDir, metaFileName);
  assertSafeOutputFilePath(safeOutDir, userFileName);

  // Build inside a fresh isolated staging subdirectory so external tooling can never overwrite pre-existing hardlinks/symlinks in outDir.
  const stageDir = fs.mkdtempSync(path.join(safeOutDir, '.userscript-stage-'));
  try {
    const { args, normalizedUpdateBaseUrl } = buildUserscriptArgs({
      manifestPath,
      outDir: stageDir,
      updateBaseUrl,
      manifestObj: manifest,
    });
    const stdout = execFileSync(process.execPath, [binPath, ...args], {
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
  resolveExtenraBinPath,
  assertSafeConnectHost,
  assertSafeUpdateBaseUrl,
  buildUserscriptArgs,
  verifyUserscriptMetadata,
  parseBuildUserscriptCliArgs,
  buildUserscript,
};
