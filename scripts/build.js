#!/usr/bin/env node
'use strict';

/**
 * Zero-Dependency Modular CJS Renderer Bundle Verifier & Integrity Syncer
 * (`AddonManifest.v4` — Extenra v6.0.0+).
 *
 * Replaces monolithic `esbuild` bundling (`dist/renderer.js`) with native multi-file
 * `src/` modular CJS bundle verification:
 * - Walks `entry.rendererBundle.rootDir` (`src`) with no-follow symlink/junction/hardlink/
 *   case-collision/NFC/Windows-reserved guards and Extenra v6.0.0 size/count bounds.
 * - Compiles every `.js`/`.cjs` module via `vm.compileFunction(['module','exports','require'])`,
 *   validates every `.json` module via `JSON.parse`, blocks raw `U+2028`/`U+2029`/`</script`/`<!--`/`-->`,
 *   and enforces relative-only `require(...)` (zero external runtime dependencies).
 * - Computes the exact Extenra `extenra-renderer-bundle-v1` domain-separated Merkle SHA-256
 *   and syncs (or `--check` verifies) `addon-manifest.v4.json` `integrity.rendererBundleSha256`.
 * - Fails closed if legacy monolithic `dist/renderer.js` lingers on disk.
 */

const { assertSupportedNodeVersion, assertCliMainNodeVersion } = require('../host/node-version-guard');
if (require.main === module) assertCliMainNodeVersion('[build]');

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { RENDERER_BUNDLE_FORMAT } = require('../host/enums');
const { hasDangerousProtoKey } = require('../src/core/secret-redactor');
const {
  WINDOWS_RESERVED_NAME_RE,
  lstatNoFollow,
  isStrictlyInsideDir,
  assertSafeLocalPath,
  assertNoSymlinkAncestors,
  assertSafeExistingDirectory,
  readRegularFileNoSymlink,
  writeRegularFileNoSymlink,
} = require('./fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..');
const MANIFEST_REL_PATH = 'addon-manifest.v4.json';
const LEGACY_BUNDLE_REL_PATH = 'dist/renderer.js';

const MAX_BUNDLE_FILES = 256;
const MAX_BUNDLE_DIRS = 256;
const MAX_SINGLE_FILE_BYTES = 512 * 1024;
const MAX_BUNDLE_TOTAL_BYTES = 8 * 1024 * 1024;
const SKIP_DIR_NAMES = Object.freeze(new Set(['node_modules', '.git']));
const ALLOWED_EXTS = Object.freeze(new Set(['.js', '.cjs', '.json']));
const TEST_FILE_RE = /\.(?:test|spec)\.(?:js|cjs)$/i;
const FORBIDDEN_EMIT_SEQ_RE = /[\u2028\u2029]|<\/script|<!--|-->/i;
const REQUIRE_CALL_RE = /\brequire\s*\(\s*(['"])([^'"\r\n]+)\1\s*\)/g;
const WRAPPER_PARAMS = Object.freeze(['module', 'exports', 'require']);
const DEFAULT_BUNDLE_SPEC = Object.freeze({
  rootDir: 'src',
  entryFile: 'index.js',
  format: RENDERER_BUNDLE_FORMAT.CJS,
});

function compareLex(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function trimTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function normalizePosixRel(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replaceAll('\\', '/');
  if (!trimmed || trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed) || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }
  const clean = trimTrailingSlashes(path.posix.normalize(trimmed));
  if (!clean || clean === '.' || clean === '..' || clean.startsWith('../') || clean.includes('/../')) {
    return null;
  }
  const segs = clean.split('/');
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..' || seg !== seg.normalize('NFC')) return null;
    if (/[. ]$/.test(seg) || seg.includes(':') || WINDOWS_RESERVED_NAME_RE.test(seg)) return null;
  }
  return clean;
}

/**
 * Computes the exact Extenra v6.0.0 `extenra-renderer-bundle-v1` domain-separated Merkle SHA-256.
 *
 * @param {Map<string, { buf: Buffer, sha256: string }>} files
 * @param {string} format
 * @param {string} entryKey
 * @returns {string}
 */
function computeModularBundleSha256(files, format, entryKey) {
  const sortedKeys = Array.from(files.keys()).toSorted(compareLex);
  const hasher = crypto.createHash('sha256');
  hasher.update('extenra-renderer-bundle-v1\n', 'utf8');
  hasher.update(`format:${String(format || RENDERER_BUNDLE_FORMAT.CJS)}\n`, 'utf8');
  hasher.update(`entry:${String(entryKey || '')}\n`, 'utf8');
  for (const key of sortedKeys) {
    hasher.update(key, 'utf8');
    hasher.update('\0', 'utf8');
    hasher.update(files.get(key).sha256, 'utf8');
    hasher.update('\n', 'utf8');
  }
  return hasher.digest('hex');
}

function validateModuleSegment(name, fullPath) {
  if (!name || name !== name.normalize('NFC') || /[. ]$/.test(name) || name.includes(':') || WINDOWS_RESERVED_NAME_RE.test(name)) {
    throw new Error(`ERR_BUNDLE_UNSAFE_PATH:${fullPath}`);
  }
}

function validateModuleContent(relPosix, buf) {
  const text = buf.toString('utf8');
  if (text.includes('\r\n')) {
    throw new Error(`ERR_BUNDLE_CRLF_FORBIDDEN:${relPosix}`);
  }
  if (relPosix.endsWith('.json')) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (_err) {
      throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${relPosix}`);
    }
    if (hasDangerousProtoKey(parsed)) {
      throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${relPosix}`);
    }
    return;
  }
  if (FORBIDDEN_EMIT_SEQ_RE.test(text)) {
    throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${relPosix}`);
  }
  try {
    vm.compileFunction(text, WRAPPER_PARAMS, { filename: relPosix });
  } catch (_err) {
    throw new Error(`ERR_BUNDLE_SYNTAX_INVALID:${relPosix}`);
  }
  const matcher = new RegExp(REQUIRE_CALL_RE.source, REQUIRE_CALL_RE.flags);
  for (const match of text.matchAll(matcher)) {
    const spec = match[2];
    if (!spec.startsWith('./') && !spec.startsWith('../')) {
      throw new Error(`ERR_FORBIDDEN_EXTERNAL_REQUIRE:${relPosix}:${spec}`);
    }
  }
}

function ingestBundleFile(full, name, relPosix, st, state) {
  if (!st.isFile() || (typeof st.nlink === 'number' && st.nlink > 1)) {
    throw new Error(`ERR_BUNDLE_UNSAFE_PATH:${full}`);
  }
  const ext = path.extname(name).toLowerCase();
  if (!ALLOWED_EXTS.has(ext) || TEST_FILE_RE.test(name)) return;

  state.fileCount += 1;
  if (state.fileCount > MAX_BUNDLE_FILES) {
    throw new Error('ERR_BUNDLE_FILE_LIMIT_EXCEEDED');
  }
  if (st.size > MAX_SINGLE_FILE_BYTES || state.totalBytes + st.size > MAX_BUNDLE_TOTAL_BYTES) {
    throw new Error(`ERR_BUNDLE_SIZE_LIMIT_EXCEEDED:${relPosix}`);
  }
  const buf = readRegularFileNoSymlink(full, { label: relPosix, rejectHardlinks: true });
  state.totalBytes += buf.length;
  if (buf.length > MAX_SINGLE_FILE_BYTES || state.totalBytes > MAX_BUNDLE_TOTAL_BYTES) {
    throw new Error(`ERR_BUNDLE_SIZE_LIMIT_EXCEEDED:${relPosix}`);
  }
  validateModuleContent(relPosix, buf);
  state.files.set(relPosix, {
    buf,
    sha256: crypto.hash('sha256', buf, 'hex'),
  });
}

function walkBundleDir(bundleRealRoot, curDir, state) {
  state.dirCount += 1;
  if (state.dirCount > MAX_BUNDLE_DIRS) {
    throw new Error('ERR_BUNDLE_DIR_LIMIT_EXCEEDED');
  }
  const names = fs.readdirSync(curDir).toSorted(compareLex);
  for (const name of names) {
    if (SKIP_DIR_NAMES.has(name.toLowerCase())) continue;
    const full = path.join(curDir, name);
    validateModuleSegment(name, full);
    const st = lstatNoFollow(full);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${full}`);
    }
    const relPosix = path.relative(bundleRealRoot, full).replaceAll('\\', '/');
    const relLower = relPosix.toLowerCase();
    if (state.seenLower.has(relLower)) {
      throw new Error(`ERR_RENDERER_BUNDLE_CASE_COLLISION:${relPosix}`);
    }
    state.seenLower.add(relLower);

    if (st.isDirectory()) {
      walkBundleDir(bundleRealRoot, full, state);
    } else {
      ingestBundleFile(full, name, relPosix, st, state);
    }
  }
}

/**
 * Snapshots, validates, and Merkle-hashes a modular CJS `rendererBundle` directory.
 *
 * @param {string} [repoRoot=REPO_ROOT]
 * @param {{ rootDir?: string, entryFile?: string, format?: string }} [bundleSpec]
 * @returns {{ rootDir: string, entryKey: string, format: string, fileCount: number, totalBytes: number, bundleSha256: string, files: Map<string, { buf: Buffer, sha256: string }> }}
 */
function snapshotModularBundle(repoRoot = REPO_ROOT, bundleSpec = DEFAULT_BUNDLE_SPEC) {
  const safeRoot = assertSafeExistingDirectory(repoRoot, { label: 'repoRoot' });
  const rootPosix = normalizePosixRel(bundleSpec && bundleSpec.rootDir);
  const entryPosix = normalizePosixRel(bundleSpec && bundleSpec.entryFile);
  const format = bundleSpec && bundleSpec.format;
  if (!rootPosix || !entryPosix || format !== RENDERER_BUNDLE_FORMAT.CJS) {
    throw new Error('ERR_BUNDLE_UNSAFE_PATH');
  }
  const bundleDir = assertSafeLocalPath(path.join(safeRoot, rootPosix), { label: 'bundleRootDir' });
  if (!isStrictlyInsideDir(safeRoot, bundleDir)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${bundleDir}`);
  }
  assertNoSymlinkAncestors(bundleDir);
  const dirStat = lstatNoFollow(bundleDir);
  if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw new Error(`ERR_BUNDLE_ROOT_NOT_FOUND:${rootPosix}`);
  }
  const realRoot = fs.realpathSync(bundleDir);
  const realRepo = fs.realpathSync(safeRoot);
  if (!isStrictlyInsideDir(realRepo, realRoot)) {
    throw new Error(`ERR_BUNDLE_SYMLINK_ESCAPE:${bundleDir}`);
  }

  const state = {
    dirCount: 0,
    fileCount: 0,
    totalBytes: 0,
    seenLower: new Set(),
    files: new Map(),
  };
  walkBundleDir(realRoot, realRoot, state);

  if (!state.files.has(entryPosix)) {
    throw new Error(`ERR_BUNDLE_MODULE_NOT_FOUND:${entryPosix}`);
  }
  const bundleSha256 = computeModularBundleSha256(state.files, format, entryPosix);
  return {
    rootDir: rootPosix,
    entryKey: entryPosix,
    format,
    fileCount: state.fileCount,
    totalBytes: state.totalBytes,
    bundleSha256,
    files: state.files,
  };
}

/**
 * Emits a self-contained browser JS payload wrapping the modular `src/` CJS graph for
 * Chromium E2E testing without `esbuild` and without shipping monolithic `dist/renderer.js`.
 *
 * @param {string} [repoRoot=REPO_ROOT]
 * @param {{ rootDir?: string, entryFile?: string, format?: string }} [bundleSpec]
 * @returns {{ source: string, bundleSha256: string, fileCount: number, totalBytes: number }}
 */
function emitModularBundleForBrowser(repoRoot = REPO_ROOT, bundleSpec = DEFAULT_BUNDLE_SPEC) {
  const snap = snapshotModularBundle(repoRoot, bundleSpec);
  const sortedKeys = Array.from(snap.files.keys()).toSorted(compareLex);
  const registrations = [];
  for (const key of sortedKeys) {
    const raw = snap.files.get(key).buf.toString('utf8').replaceAll('\r\n', '\n');
    if (key.endsWith('.json')) {
      registrations.push(`  defineJson(${JSON.stringify(key)}, ${JSON.stringify(raw)});`);
    } else {
      registrations.push(`  defineJs(${JSON.stringify(key)}, function(module, exports, require) {\n${raw}\n  });`);
    }
  }
  const source = [
    "'use strict';",
    '(function __agyModularBrowserBootstrap(globalScope) {',
    '  const jsModules = new Map();',
    '  const jsonModules = new Map();',
    '  const cache = new Map();',
    '  function defineJs(k, fn) { jsModules.set(k, fn); }',
    '  function defineJson(k, raw) { jsonModules.set(k, raw); }',
    '  function resolveRel(fromKey, spec) {',
    '    if (typeof spec !== "string" || (!spec.startsWith("./") && !spec.startsWith("../"))) {',
    '      throw new Error("ERR_FORBIDDEN_EXTERNAL_REQUIRE:" + String(spec));',
    '    }',
    '    const baseSegs = fromKey.split("/").slice(0, -1);',
    '    for (const seg of spec.split("/")) {',
    '      if (!seg || seg === ".") continue;',
    '      if (seg === "..") { if (baseSegs.length === 0) throw new Error("ERR_REQUIRE_ESCAPES_PLUGIN_ROOT"); baseSegs.pop(); }',
    '      else baseSegs.push(seg);',
    '    }',
    '    const base = baseSegs.join("/");',
    '    const cands = [base, base + ".js", base + ".cjs", base + ".json", base + "/index.js", base + "/index.cjs", base + "/index.json"];',
    '    for (const c of cands) { if (jsModules.has(c) || jsonModules.has(c)) return c; }',
    '    throw new Error("ERR_BUNDLE_MODULE_NOT_FOUND:" + spec);',
    '  }',
    '  function loadMod(key) {',
    '    if (cache.has(key)) return cache.get(key).exports;',
    '    if (jsonModules.has(key)) {',
    '      const val = JSON.parse(jsonModules.get(key));',
    '      cache.set(key, { exports: val });',
    '      return val;',
    '    }',
    '    const fn = jsModules.get(key);',
    '    if (!fn) throw new Error("ERR_BUNDLE_MODULE_NOT_FOUND:" + key);',
    '    const mod = { exports: {} };',
    '    cache.set(key, mod);',
    '    fn(mod, mod.exports, function localRequire(spec) { return loadMod(resolveRel(key, spec)); });',
    '    return mod.exports;',
    '  }',
    ...registrations,
    `  const entryExports = loadMod(${JSON.stringify(snap.entryKey)});`,
    '  if (globalScope && typeof globalScope === "object") {',
    '    globalScope.__agyKoTranslatorBundleExports = entryExports;',
    '  }',
    '  if (typeof module !== "undefined" && module && module.exports) {',
    '    module.exports = entryExports;',
    '  }',
    '})(typeof globalThis !== "undefined" ? globalThis : window);',
    '',
  ].join('\n');
  return {
    source,
    bundleSha256: snap.bundleSha256,
    fileCount: snap.fileCount,
    totalBytes: snap.totalBytes,
  };
}

/**
 * Verifies the modular CJS renderer bundle and syncs or verifies `addon-manifest.v4.json`
 * `integrity.rendererBundleSha256` after enforcing the Node.js `>= 24.0.0` guard.
 *
 * @param {{ checkOnly?: boolean, repoRoot?: string, manifestRelPath?: string, nodeVersion?: string }} [options]
 * @returns {Record<string, unknown>}
 */
function buildBundle({
  checkOnly = false,
  repoRoot = REPO_ROOT,
  manifestRelPath = MANIFEST_REL_PATH,
  nodeVersion = undefined,
} = {}) {
  assertSupportedNodeVersion(nodeVersion);
  const safeRoot = assertSafeExistingDirectory(repoRoot, { label: 'repoRoot' });
  const legacyPath = path.join(safeRoot, LEGACY_BUNDLE_REL_PATH);
  if (lstatNoFollow(legacyPath)) {
    throw new Error(`ERR_LEGACY_RENDERER_BUNDLE_FORBIDDEN:${LEGACY_BUNDLE_REL_PATH}`);
  }
  const manifestPath = assertSafeLocalPath(path.join(safeRoot, manifestRelPath), { label: 'manifestPath' });
  if (!isStrictlyInsideDir(safeRoot, manifestPath)) {
    throw new Error(`ERR_RELEASE_PATH_OUTSIDE_OUT_DIR:${manifestPath}`);
  }
  const manifestRaw = readRegularFileNoSymlink(manifestPath, {
    label: 'manifestPath',
    rejectHardlinks: true,
  }).toString('utf8');
  const manifest = JSON.parse(manifestRaw);
  const bundleSpec = manifest && manifest.entry && manifest.entry.rendererBundle;
  if (!bundleSpec || typeof bundleSpec !== 'object') {
    throw new Error('ERR_MISSING_RENDERER_ENTRY');
  }
  const snap = snapshotModularBundle(safeRoot, bundleSpec);
  const declaredSha =
    manifest.integrity && typeof manifest.integrity.rendererBundleSha256 === 'string'
      ? manifest.integrity.rendererBundleSha256.trim().toLowerCase()
      : '';

  if (checkOnly) {
    if (declaredSha !== snap.bundleSha256) {
      throw new Error(
        `Stale integrity.rendererBundleSha256 in ${manifestRelPath}; expected ${snap.bundleSha256}, got ${declaredSha || '<missing>'}; run "npm run build"`
      );
    }
  } else if (declaredSha !== snap.bundleSha256) {
    manifest.integrity = {
      ...(manifest.integrity && typeof manifest.integrity === 'object' ? manifest.integrity : {}),
      rendererBundleSha256: snap.bundleSha256,
    };
    const nextRaw = JSON.stringify(manifest, null, 2) + '\n';
    writeRegularFileNoSymlink(path.dirname(manifestPath), path.basename(manifestPath), nextRaw, 'utf8');
  }

  return {
    ok: true,
    checkOnly: Boolean(checkOnly),
    manifestPath: manifestRelPath,
    output: snap.rootDir,
    rootDir: snap.rootDir,
    entryFile: snap.entryKey,
    format: snap.format,
    fileCount: snap.fileCount,
    bytes: snap.totalBytes,
    rendererBundleSha256: snap.bundleSha256,
    sha256: snap.bundleSha256,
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
  MANIFEST_REL_PATH,
  LEGACY_BUNDLE_REL_PATH,
  MAX_BUNDLE_FILES,
  MAX_BUNDLE_DIRS,
  MAX_SINGLE_FILE_BYTES,
  MAX_BUNDLE_TOTAL_BYTES,
  computeModularBundleSha256,
  snapshotModularBundle,
  emitModularBundleForBrowser,
  buildBundle,
};
