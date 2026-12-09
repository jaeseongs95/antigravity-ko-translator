#!/usr/bin/env node
'use strict';

/**
 * Deterministic Bundle Builder powered by `esbuild`:
 * - `dist/renderer.js` — self-contained browser IIFE for Isolated World 998 & Remote Web (`AddonManifest.v3`, renderer-only).
 */

const { assertSupportedNodeVersion, assertCliMainNodeVersion } = require('../host/node-version-guard');
if (require.main === module) assertCliMainNodeVersion('[build]');

const path = require('node:path');
const crypto = require('node:crypto');
const esbuild = require('esbuild');
const {
  lstatNoFollow,
  isStrictlyInsideDir,
  assertSafeLocalPath,
  assertNoSymlinkAncestors,
  assertSafeExistingDirectory,
  ensureSafeDirectorySync,
  readRegularFileNoSymlink,
  readRegularFileInsideDir,
  writeRegularFileNoSymlink,
} = require('./fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');
const ENTRY_FILE = path.join(SRC_ROOT, 'index.js');
const OUTPUT_BUNDLE_REL_PATH = 'dist/renderer.js';

function getPluginVersion(repoRoot = REPO_ROOT) {
  const safeRoot = assertSafeExistingDirectory(repoRoot, { label: 'repoRoot' });
  const pkgPath = assertSafeLocalPath(path.join(safeRoot, 'package.json'), { label: 'packageJson' });
  if (!isStrictlyInsideDir(safeRoot, pkgPath)) {
    throw new Error(`ERR_RELEASE_PATH_OUTSIDE_OUT_DIR:${pkgPath}`);
  }
  const targetPkgPath = lstatNoFollow(pkgPath) ? pkgPath : path.join(REPO_ROOT, 'package.json');
  return (
    JSON.parse(readRegularFileNoSymlink(targetPkgPath, { label: 'packageJson' }).toString('utf8')).version || '5.0.0'
  );
}

/**
 * @typedef {object} BundleBuildResult
 * @property {boolean} ok
 * @property {boolean} checkOnly
 * @property {string} output
 * @property {number} bytes
 * @property {string} sha256
 */

/**
 * Compiles `src/index.js` into a deterministic browser IIFE renderer bundle via `esbuild`.
 *
 * @param {string} [entryAbs=ENTRY_FILE]
 * @returns {string}
 */
function generateBundleSource(entryAbs = ENTRY_FILE, repoRoot = REPO_ROOT) {
  const result = esbuild.buildSync({
    entryPoints: [entryAbs],
    bundle: true,
    nodePaths: [path.join(REPO_ROOT, 'node_modules')],
    platform: 'browser',
    target: ['es2020'],
    format: 'iife',
    globalName: '__agyKoTranslatorBundleExports',
    write: false,
    minify: true,
    keepNames: true,
    charset: 'utf8',
    legalComments: 'none',
    logLevel: 'silent',
    banner: {
      js: `// === Antigravity Korean Thought & UI Translator v${getPluginVersion(repoRoot)} (AddonManifest.v3 API-First Desktop & Remote Web — Generated Bundle) ===`,
    },
    footer: {
      js: 'if (typeof module !== "undefined" && module && module.exports) { module.exports = __agyKoTranslatorBundleExports; }',
    },
  });

  if (!result || !Array.isArray(result.outputFiles) || result.outputFiles.length === 0) {
    throw new Error('esbuild produced no renderer output files');
  }

  const bundleSource = result.outputFiles[0].text.replaceAll('\r\n', '\n');
  esbuild.transformSync(bundleSource, { loader: 'js', target: 'es2020' });
  return bundleSource;
}

function writeOrCheckArtifact(relPath, sourceText, checkOnly, repoRoot = REPO_ROOT) {
  const safeRepoRoot = assertSafeExistingDirectory(repoRoot, { label: 'repoRoot' });
  const outPath = assertSafeLocalPath(path.join(safeRepoRoot, relPath), { label: 'bundleOutPath' });
  if (!isStrictlyInsideDir(safeRepoRoot, outPath)) {
    throw new Error(`ERR_RELEASE_PATH_OUTSIDE_OUT_DIR:${outPath}`);
  }
  const outDir = path.dirname(outPath);
  const fileName = path.basename(outPath);
  const sha256 = crypto.hash('sha256', sourceText, 'hex');

  if (checkOnly) {
    assertNoSymlinkAncestors(outPath);
    const st = lstatNoFollow(outPath);
    if (!st) {
      throw new Error(`Missing built bundle: ${relPath}`);
    }
    const { content } = readRegularFileInsideDir(outDir, outPath, {
      label: 'bundleOut',
      rejectHardlinks: true,
    });
    const existing = content.toString('utf8').replaceAll('\r\n', '\n');
    if (existing !== sourceText) {
      throw new Error(`Stale bundle detected at ${relPath}; run "npm run build"`);
    }
  } else {
    const safeOutDir = ensureSafeDirectorySync(outDir, { label: 'bundleOutDir' });
    writeRegularFileNoSymlink(safeOutDir, fileName, sourceText, 'utf8');
  }
  return {
    output: relPath,
    bytes: Buffer.byteLength(sourceText, 'utf8'),
    sha256,
  };
}

/**
 * Builds or byte-verifies `dist/renderer.js` after enforcing the Node.js `>= 24.0.0` guard.
 *
 * @param {{ checkOnly?: boolean, repoRoot?: string, entryAbs?: string, nodeVersion?: string }} [options]
 * @returns {BundleBuildResult}
 */
function buildBundle({ checkOnly = false, repoRoot = REPO_ROOT, entryAbs = null, nodeVersion = undefined } = {}) {
  assertSupportedNodeVersion(nodeVersion);
  const safeRoot = assertSafeExistingDirectory(repoRoot, { label: 'repoRoot' });
  const candidateEntry = entryAbs || path.join(safeRoot, 'src', 'index.js');
  const resolvedEntry = entryAbs || (lstatNoFollow(candidateEntry) ? candidateEntry : ENTRY_FILE);
  const rendererInfo = writeOrCheckArtifact(
    OUTPUT_BUNDLE_REL_PATH,
    generateBundleSource(resolvedEntry, safeRoot),
    checkOnly,
    safeRoot
  );
  return {
    ok: true,
    checkOnly: Boolean(checkOnly),
    output: rendererInfo.output,
    bytes: rendererInfo.bytes,
    sha256: rendererInfo.sha256,
  };
}

if (require.main === module) {
  const checkOnly = process.argv.includes('--check');
  try {
    const res = buildBundle({ checkOnly });
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } catch (err) {
    process.stderr.write(`[build] ${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  OUTPUT_BUNDLE_REL_PATH,
  writeOrCheckArtifact,
  generateBundleSource,
  buildBundle,
};
