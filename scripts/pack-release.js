#!/usr/bin/env node
'use strict';

/**
 * Deterministic Release Packager for `antigravity-ko-translator`
 * (Extenra v6.1.0+ `AddonManifest.v4` Modular Bundle + Trusted Auto-Update).
 *
 * Produces all GitHub Release assets ready for Extenra strict trusted-asset verification:
 *   1. `antigravity-ko-translator-v<version>.tar.gz` — deterministic POSIX USTAR archive
 *      (zero external tar binary) containing `addon-manifest.v4.json`, `package.json`,
 *      `plugin.json`, `host/`, `scripts/`, `skills/`, `src/` (native modular CJS bundle,
 *      zero `dist/renderer.js`), `vendor/`, and `README.md`.
 *   2. Optional SRI-pinned Userscript assets (`ko-thought-translator.user.js` + `.meta.js`)
 *      when built via `scripts/build-userscript.js` (default enabled unless `--skip-userscript`).
 *   3. `SHA256SUMS.txt` — canonical lowercase SHA-256 manifest matching every generated release asset.
 */

const { assertSupportedNodeVersion, assertCliMainNodeVersion } = require('../host/node-version-guard');
if (require.main === module) assertCliMainNodeVersion('[pack-release]');

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const { buildBundle, MANIFEST_REL_PATH } = require('./build');
const {
  buildUserscript,
  DEFAULT_UPDATE_BASE_URL,
  DEFAULT_HOST_LIB_URL,
  DEFAULT_HOST_LIB_SHA256,
} = require('./build-userscript');
const { validateAddonManifestContract } = require('../host/addon-registry');
const {
  WINDOWS_RESERVED_NAME_RE,
  hasControlChar,
  lstatNoFollow,
  assertSafeLocalPath,
  assertSafeExistingDirectory,
  ensureSafeDirectorySync,
  assertSafeOutputFilePath,
  readRegularFileNoSymlink,
  writeRegularFileNoSymlink,
} = require('./fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..');
const RELEASE_ARCHIVE_PREFIX = 'antigravity-ko-translator';
const STATIC_ROOT_FILES = Object.freeze([
  'LICENSE',
  'README.md',
  MANIFEST_REL_PATH,
  'package-lock.json',
  'package.json',
  'plugin.json',
]);
const STATIC_DIRS = Object.freeze(['host', 'scripts', 'skills', 'src', 'vendor']);

/**
 * Computes a lowercase hexadecimal SHA-256 digest using Node 24's one-shot `crypto.hash`.
 *
 * @param {Buffer | string} buffer
 * @returns {string}
 */
function sha256Hex(buffer) {
  return crypto.hash('sha256', buffer, 'hex');
}

function assertSafeRelativeEntryPath(relPath) {
  const raw = String(relPath || '');
  const clean = raw.replaceAll('\\', '/');
  if (
    !clean ||
    clean !== clean.trim() ||
    clean.startsWith('/') ||
    /^[A-Za-z]:/.test(clean) ||
    hasControlChar(clean)
  ) {
    throw new Error(`ERR_RELEASE_UNSAFE_ENTRY_PATH:${clean}`);
  }
  const segs = clean.split('/');
  if (
    segs.some(
      (s) =>
        !s ||
        s === '.' ||
        s === '..' ||
        s.startsWith(' ') ||
        WINDOWS_RESERVED_NAME_RE.test(s) ||
        s.includes(':') ||
        /[. ]$/.test(s)
    )
  ) {
    throw new Error(`ERR_RELEASE_UNSAFE_ENTRY_PATH:${clean}`);
  }
  return clean;
}

function writeUstarHeader({ name, size = 0, typeflag = '0', mode = '0000644' }) {
  let tarName = name;
  let tarPrefix = '';
  if (Buffer.byteLength(tarName, 'utf8') > 100) {
    let splitIdx = -1;
    for (let idx = tarName.indexOf('/'); idx !== -1; idx = tarName.indexOf('/', idx + 1)) {
      if (idx === 0 || idx === tarName.length - 1) continue;
      const candPrefix = tarName.slice(0, idx);
      const candName = tarName.slice(idx + 1);
      if (Buffer.byteLength(candPrefix, 'utf8') <= 155 && Buffer.byteLength(candName, 'utf8') <= 100) {
        splitIdx = idx;
      }
    }
    if (splitIdx > 0) {
      tarPrefix = tarName.slice(0, splitIdx);
      tarName = tarName.slice(splitIdx + 1);
    } else {
      throw new Error(`ERR_TAR_PATH_TOO_LONG:${name}`);
    }
  }
  const hdr = Buffer.alloc(512, 0);
  hdr.write(tarName, 0, 100, 'utf8');
  hdr.write(`${mode}\0`, 100, 'ascii');
  hdr.write('0000000\0', 108, 'ascii');
  hdr.write('0000000\0', 116, 'ascii');
  hdr.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  hdr.write('00000000000\0', 136, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr.write(typeflag, 156, 'ascii');
  hdr.write('ustar\0', 257, 'ascii');
  hdr.write('00', 263, 'ascii');
  if (tarPrefix) {
    hdr.write(tarPrefix, 345, 155, 'utf8');
  }
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += hdr[i];
  hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return hdr;
}

function compareLex(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function assertNoArchivePathCollisions(entries) {
  const seenLower = new Set();
  const dirPrefixes = new Set();
  const normalized = [];

  for (const ent of entries) {
    const cleanName = assertSafeRelativeEntryPath(ent && ent.name);
    const lower = cleanName.toLowerCase();
    if (seenLower.has(lower)) {
      throw new Error(`ERR_RELEASE_PATH_COLLISION:${cleanName}`);
    }
    seenLower.add(lower);
    normalized.push({ cleanName, lower });

    let slashIdx = lower.indexOf('/');
    while (slashIdx !== -1) {
      dirPrefixes.add(lower.slice(0, slashIdx));
      slashIdx = lower.indexOf('/', slashIdx + 1);
    }
  }

  for (const item of normalized) {
    if (dirPrefixes.has(item.lower)) {
      throw new Error(`ERR_RELEASE_PATH_COLLISION:${item.cleanName}`);
    }
  }
}

/**
 * Builds a cross-OS deterministic POSIX USTAR `.tar.gz` buffer with pinned GZIP MTIME and OS header bytes.
 *
 * @param {Array<{ name: string, content?: Buffer | string }>} entries
 * @returns {Buffer}
 */
function buildDeterministicTarGz(entries) {
  assertNoArchivePathCollisions(entries);
  const chunks = [];
  const normalized = entries.map((ent) => ({
    name: assertSafeRelativeEntryPath(ent.name),
    content: ent.content,
  }));
  const sorted = normalized.toSorted((a, b) => compareLex(a.name, b.name));
  for (const ent of sorted) {
    const data = ent.content
      ? Buffer.isBuffer(ent.content)
        ? ent.content
        : Buffer.from(ent.content, 'utf8')
      : Buffer.alloc(0);
    chunks.push(writeUstarHeader({ name: ent.name, size: data.length, typeflag: '0' }));
    if (data.length > 0) {
      chunks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) {
        chunks.push(Buffer.alloc(512 - rem, 0));
      }
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  const gz = zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
  // RFC 1952: pin GZIP header MTIME (bytes 4..7 = 0) and OS byte (byte 9 = 0x03 Unix) for cross-OS determinism.
  if (gz.length >= 10 && gz[0] === 0x1f && gz[1] === 0x8b) {
    gz[4] = 0;
    gz[5] = 0;
    gz[6] = 0;
    gz[7] = 0;
    gz[9] = 0x03;
  }
  return gz;
}

function normalizePackagedFileContent(buf) {
  if (!Buffer.isBuffer(buf) || buf.includes(0)) return buf;
  const text = buf.toString('utf8');
  if (!text.includes('\r\n')) return buf;
  return Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8');
}

function walkReleaseDirectory(baseRoot, curDir, rootPrefix, out) {
  const names = fs.readdirSync(curDir).toSorted(compareLex);
  for (const name of names) {
    const full = path.join(curDir, name);
    const st = lstatNoFollow(full);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      throw new Error(`ERR_RELEASE_SYMLINK_FORBIDDEN:${full}`);
    }
    if (st.isDirectory()) {
      walkReleaseDirectory(baseRoot, full, rootPrefix, out);
    } else if (st.isFile()) {
      if (typeof st.nlink === 'number' && st.nlink > 1) {
        throw new Error(`ERR_RELEASE_HARDLINK_FORBIDDEN:${full}`);
      }
      const rel = assertSafeRelativeEntryPath(path.relative(baseRoot, full));
      out.push({
        name: `${rootPrefix}/${rel}`,
        content: normalizePackagedFileContent(
          readRegularFileNoSymlink(full, { label: rel, rejectHardlinks: true })
        ),
      });
    }
  }
}

function collectDirectoryEntries(baseRoot, relDir, rootPrefix, out) {
  const startDir = path.join(baseRoot, relDir);
  const startStat = lstatNoFollow(startDir);
  if (!startStat) {
    throw new Error(`ERR_RELEASE_MISSING_DIR:${startDir}`);
  }
  if (startStat.isSymbolicLink()) {
    throw new Error(`ERR_RELEASE_SYMLINK_FORBIDDEN:${startDir}`);
  }
  if (!startStat.isDirectory()) {
    throw new Error(`ERR_RELEASE_NON_DIRECTORY:${startDir}`);
  }
  walkReleaseDirectory(baseRoot, startDir, rootPrefix, out);
}

function collectReleaseEntries(repoRoot, rootPrefix) {
  const entries = [];
  for (const fileName of STATIC_ROOT_FILES) {
    const rel = assertSafeRelativeEntryPath(fileName);
    entries.push({
      name: `${rootPrefix}/${rel}`,
      content: normalizePackagedFileContent(
        readRegularFileNoSymlink(path.join(repoRoot, fileName), { rejectHardlinks: true })
      ),
    });
  }
  for (const relDir of STATIC_DIRS) {
    collectDirectoryEntries(repoRoot, relDir, rootPrefix, entries);
  }
  assertNoArchivePathCollisions(entries);
  return entries;
}

function formatSha256Sums(assetList) {
  const sorted = assetList.toSorted((a, b) => compareLex(a.fileName, b.fileName));
  return sorted.map((a) => `${a.sha256}  ${a.fileName}`).join('\n') + '\n';
}

/**
 * Packages the deterministic `.tar.gz` archive, optional SRI-pinned Userscript files, and `SHA256SUMS.txt` into `outDir`.
 *
 * @param {{ repoRoot?: string, outDir: string, includeUserscript?: boolean, verifyBundle?: boolean, updateBaseUrl?: string, hostLibUrl?: string, hostLibSha256?: string, hostLibFile?: string | null, extenraBinPath?: string | null, nodeVersion?: string }} [options]
 * @returns {Record<string, unknown>}
 */
function packRelease({
  repoRoot = REPO_ROOT,
  outDir,
  includeUserscript = true,
  verifyBundle = true,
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
  const resolvedRoot = assertSafeExistingDirectory(repoRoot, { label: 'repoRoot' });
  assertSafeLocalPath(outDir, { label: 'outDir' });
  if (extenraBinPath !== null && extenraBinPath !== undefined) {
    assertSafeLocalPath(extenraBinPath, { label: 'extenraBinPath' });
  }

  let bundleVerification = null;
  if (verifyBundle) {
    bundleVerification = buildBundle({
      checkOnly: true,
      repoRoot: resolvedRoot,
      nodeVersion,
    });
  }

  const pkg = JSON.parse(
    readRegularFileNoSymlink(path.join(resolvedRoot, 'package.json'), { rejectHardlinks: true }).toString('utf8')
  );
  const manifest = JSON.parse(
    readRegularFileNoSymlink(path.join(resolvedRoot, MANIFEST_REL_PATH), { rejectHardlinks: true }).toString('utf8')
  );
  const version = String(pkg.version || '').trim();
  if (!version || manifest.version !== version) {
    throw new Error(`ERR_RELEASE_VERSION_MISMATCH:${version}!=${manifest.version}`);
  }
  if (manifest.pluginId !== 'ko-thought-translator') {
    throw new Error(`ERR_RELEASE_PLUGIN_ID_MISMATCH:${manifest.pluginId}`);
  }
  const manifestCheck = validateAddonManifestContract(manifest, null, { checkFilesExist: false });
  if (!manifestCheck.ok) {
    throw new Error(`ERR_RELEASE_MANIFEST_INVALID:${manifestCheck.reason}`);
  }

  const resolvedOutDir = ensureSafeDirectorySync(outDir, { label: 'outDir' });

  const rootPrefix = `${RELEASE_ARCHIVE_PREFIX}-v${version}`;
  const tarballName = `${rootPrefix}.tar.gz`;
  assertSafeOutputFilePath(resolvedOutDir, tarballName);
  assertSafeOutputFilePath(resolvedOutDir, 'SHA256SUMS.txt');

  const assets = [];
  let userscriptResult = null;
  if (includeUserscript) {
    userscriptResult = buildUserscript({
      manifestPath: path.join(resolvedRoot, MANIFEST_REL_PATH),
      outDir: resolvedOutDir,
      updateBaseUrl,
      hostLibUrl,
      hostLibSha256,
      hostLibFile,
      extenraBinPath,
      nodeVersion,
    });
    for (const p of [userscriptResult.userscriptPath, userscriptResult.metaPath]) {
      const buf = readRegularFileNoSymlink(p, { rejectHardlinks: true });
      assets.push({
        fileName: path.basename(p),
        filePath: p,
        bytes: buf.length,
        sha256: sha256Hex(buf),
      });
    }
  }

  const entries = collectReleaseEntries(resolvedRoot, rootPrefix);
  const tarGzBuf = buildDeterministicTarGz(entries);
  const tarballPath = writeRegularFileNoSymlink(resolvedOutDir, tarballName, tarGzBuf);

  const tarAsset = {
    fileName: tarballName,
    filePath: tarballPath,
    bytes: tarGzBuf.length,
    sha256: sha256Hex(tarGzBuf),
  };
  assets.unshift(tarAsset);

  const checksumContent = formatSha256Sums(assets);
  const checksumPath = writeRegularFileNoSymlink(resolvedOutDir, 'SHA256SUMS.txt', checksumContent, 'utf8');

  return {
    ok: true,
    version,
    pluginId: manifest.pluginId,
    outDir: resolvedOutDir,
    entryCount: entries.length,
    rendererBundleSha256: bundleVerification ? bundleVerification.rendererBundleSha256 : null,
    tarballName,
    tarballPath,
    tarballSha256: tarAsset.sha256,
    checksumPath,
    checksumSha256: sha256Hex(Buffer.from(checksumContent, 'utf8')),
    assets,
    userscript: userscriptResult,
  };
}

function parsePackReleaseCliArgs(argv = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      'out-dir': { type: 'string' },
      'skip-userscript': { type: 'boolean', default: false },
      'skip-bundle-check': { type: 'boolean', default: false },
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
    outDir: values['out-dir'] || path.join(REPO_ROOT, 'dist', 'release'),
    includeUserscript: !values['skip-userscript'],
    verifyBundle: !values['skip-bundle-check'],
    updateBaseUrl: values['update-base-url'] !== undefined ? values['update-base-url'] : DEFAULT_UPDATE_BASE_URL,
    hostLibUrl: values['host-lib-url'] !== undefined ? values['host-lib-url'] : DEFAULT_HOST_LIB_URL,
    hostLibSha256: values['host-lib-sha256'] !== undefined ? values['host-lib-sha256'] : DEFAULT_HOST_LIB_SHA256,
    hostLibFile: values['host-lib-file'] || null,
    extenraBinPath: values['extenra-bin'] || null,
  };
}

if (require.main === module) {
  try {
    const cliOpts = parsePackReleaseCliArgs(process.argv.slice(2));
    const res = packRelease(cliOpts);
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } catch (err) {
    process.stderr.write(`[pack-release] ${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  RELEASE_ARCHIVE_PREFIX,
  STATIC_ROOT_FILES,
  STATIC_DIRS,
  sha256Hex,
  assertSafeRelativeEntryPath,
  assertNoArchivePathCollisions,
  buildDeterministicTarGz,
  collectReleaseEntries,
  formatSha256Sums,
  parsePackReleaseCliArgs,
  packRelease,
};
