#!/usr/bin/env node
'use strict';

/**
 * Zero-Dependency Modular CJS Renderer Bundle Verifier & Integrity Syncer
 * (`AddonManifest.v4` — Extenra v6.1.0+).
 *
 * Replaces monolithic `esbuild` bundling (`dist/renderer.js`) with native multi-file
 * `src/` modular CJS bundle verification:
 * - Walks `entry.rendererBundle.rootDir` (`src`) with no-follow symlink/junction/hardlink/
 *   case-collision/NFC/Windows-reserved guards and Extenra v6.1.0 size/count bounds.
 * - Parses every `.js`/`.cjs` module in-process with the vendored Acorn ESTree AST parser
 *   (zero subprocess spawns, zero dynamic code execution, zero TOCTOU), validates every `.json`
 *   module via `JSON.parse`, blocks raw `U+2028`/`U+2029`/`</script`/`<!--`/`-->`, and walks
 *   the ESTree AST to enforce static root-confined relative `require(...)` only while blocking
 *   dynamic `import(...)` and Node host-loader escapes (zero external runtime dependencies).
 * - Computes the exact Extenra `extenra-renderer-bundle-v1` domain-separated Merkle SHA-256
 *   and syncs (or `--check` verifies) `addon-manifest.v4.json` `integrity.rendererBundleSha256`.
 * - Fails closed if legacy monolithic `dist/renderer.js` lingers on disk.
 */

const { assertSupportedNodeVersion, assertCliMainNodeVersion } = require('../host/node-version-guard');
if (require.main === module) assertCliMainNodeVersion('[build]');

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const acorn = require('../vendor/acorn.cjs');
const { RENDERER_BUNDLE_FORMAT } = require('../host/enums');
const { createFrozenMembershipSet } = require('../src/core/enums');
const { hasDangerousProtoKey } = require('../src/core/secret-redactor');
const {
  WINDOWS_RESERVED_NAME_RE,
  hasControlChar,
  isEscapingRelativePath,
  lstatNoFollow,
  realpathNative,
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
const SKIP_DIR_NAMES = createFrozenMembershipSet(['node_modules', '.git']);
const ALLOWED_EXTS = createFrozenMembershipSet(['.js', '.cjs', '.json']);
const TEST_FILE_RE = /\.(?:test|spec)\.(?:js|cjs)$/i;
const FORBIDDEN_EMIT_SEQ_RE = /[\u2028\u2029]|<\/script|<!--|-->/i;

function createBundleError(code, detail, options) {
  const message = detail !== undefined && detail !== '' ? `${code}:${detail}` : code;
  const err = options ? new Error(message, options) : new Error(message);
  err.code = code;
  return err;
}

const FORBIDDEN_LOADER_IDENTS = createFrozenMembershipSet([
  'createRequire',
  'getBuiltinModule',
  '_load',
  '_linkedBinding',
  'dlopen',
]);
const FORBIDDEN_MEMBER_PROPS = createFrozenMembershipSet([
  'require',
  'createRequire',
  'getBuiltinModule',
  '_load',
  'binding',
  '_linkedBinding',
  'dlopen',
  'mainModule',
]);
const SENSITIVE_HOST_OBJECTS = createFrozenMembershipSet(['process', 'module']);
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
  if (!raw || raw !== raw.trim() || hasControlChar(raw)) return null;
  const normalizedInput = raw.replaceAll('\\', '/');
  if (normalizedInput.startsWith('/') || /^[A-Za-z]:/.test(normalizedInput)) {
    return null;
  }
  const clean = trimTrailingSlashes(path.posix.normalize(normalizedInput));
  if (!clean || clean === '.' || isEscapingRelativePath(clean, '/') || clean.includes('/../')) {
    return null;
  }
  const segs = clean.split('/');
  for (const seg of segs) {
    if (!seg || seg === '.' || seg === '..' || seg !== seg.normalize('NFC')) return null;
    if (seg.startsWith(' ') || /[. ]$/.test(seg) || seg.includes(':') || WINDOWS_RESERVED_NAME_RE.test(seg)) return null;
  }
  return clean;
}

/**
 * Computes the exact Extenra v6.1.0 `extenra-renderer-bundle-v1` domain-separated Merkle SHA-256.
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
  if (
    !name ||
    name !== name.normalize('NFC') ||
    name.startsWith(' ') ||
    /[. ]$/.test(name) ||
    name.includes(':') ||
    hasControlChar(name) ||
    WINDOWS_RESERVED_NAME_RE.test(name)
  ) {
    throw createBundleError('ERR_BUNDLE_UNSAFE_PATH', fullPath);
  }
}

function evalStaticStringExpr(node, depth = 0) {
  if (!node || depth > 16) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = evalStaticStringExpr(node.left, depth + 1);
    const right = evalStaticStringExpr(node.right, depth + 1);
    if (left !== null && right !== null) return left + right;
  }
  return null;
}

function isSensitiveHostObjectNode(node) {
  if (!node) return false;
  if (node.type === 'Identifier') {
    return SENSITIVE_HOST_OBJECTS.has(node.name);
  }
  if (node.type === 'MemberExpression') {
    if (!node.computed && node.property && node.property.type === 'Identifier') {
      if (SENSITIVE_HOST_OBJECTS.has(node.property.name) || node.property.name === 'constructor') {
        return true;
      }
    } else if (node.computed) {
      const key = evalStaticStringExpr(node.property);
      if (key && (SENSITIVE_HOST_OBJECTS.has(key) || key === 'constructor')) {
        return true;
      }
    }
    return isSensitiveHostObjectNode(node.object);
  }
  if (node.type === 'ChainExpression') {
    return isSensitiveHostObjectNode(node.expression);
  }
  return false;
}

function assertConfinedRelativeRequireSpec(relPosix, spec) {
  if (typeof spec !== 'string' || (!spec.startsWith('./') && !spec.startsWith('../'))) {
    throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:${String(spec)}`);
  }
  if (spec.includes('\\') || hasControlChar(spec)) {
    throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:${spec}`);
  }
  const baseSegs = relPosix.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (baseSegs.length === 0) {
        throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:escapes-root:${spec}`);
      }
      baseSegs.pop();
    } else {
      baseSegs.push(seg);
    }
  }
}

function checkAstNode(node, parent, grandParent, text, relPosix) {
  switch (node.type) {
    case 'ImportExpression':
      throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:dynamic-import`);
    case 'MetaProperty':
      if (node.meta && node.meta.name === 'import') {
        throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:import-meta`);
      }
      return;
    case 'NewExpression':
      if (node.callee && node.callee.type === 'Identifier' && node.callee.name === 'Function') {
        throw createBundleError('ERR_BUNDLE_UNSAFE_CONSTRUCT', `${relPosix}:new-Function`);
      }
      return;
    case 'CallExpression':
      if (node.callee && node.callee.type === 'Identifier') {
        if (node.callee.name === 'eval' || node.callee.name === 'Function') {
          throw createBundleError('ERR_BUNDLE_UNSAFE_CONSTRUCT', `${relPosix}:${node.callee.name}`);
        }
        if (node.callee.name === 'require') {
          if (node.optional) {
            throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:optional-require`);
          }
          if (text.slice(node.callee.start, node.callee.end) !== 'require') {
            throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:escaped-require`);
          }
          if (
            node.arguments.length !== 1 ||
            node.arguments[0].type !== 'Literal' ||
            typeof node.arguments[0].value !== 'string'
          ) {
            throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:dynamic-require`);
          }
          assertConfinedRelativeRequireSpec(relPosix, node.arguments[0].value);
        }
      }
      return;
    case 'MemberExpression': {
      const sensitiveObj = isSensitiveHostObjectNode(node.object);
      if (!node.computed && node.property && node.property.type === 'Identifier') {
        const propName = node.property.name;
        if (FORBIDDEN_MEMBER_PROPS.has(propName)) {
          throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:member-${propName}`);
        }
        if (propName === 'constructor' && sensitiveObj) {
          throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:member-constructor`);
        }
      } else if (node.computed) {
        const staticKey = evalStaticStringExpr(node.property);
        if (staticKey !== null) {
          if (FORBIDDEN_MEMBER_PROPS.has(staticKey)) {
            throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:bracket-${staticKey}`);
          }
          if (staticKey === 'constructor' && sensitiveObj) {
            throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:bracket-constructor`);
          }
        } else if (sensitiveObj) {
          throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:dynamic-host-member`);
        }
      }
      return;
    }
    case 'ObjectPattern':
      for (const prop of node.properties) {
        if (!prop || prop.type !== 'Property') continue;
        let keyName = null;
        if (!prop.computed && prop.key && prop.key.type === 'Identifier') {
          keyName = prop.key.name;
        } else {
          keyName = evalStaticStringExpr(prop.key);
        }
        if (keyName && (FORBIDDEN_MEMBER_PROPS.has(keyName) || keyName === 'process')) {
          throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:destructure-${keyName}`);
        }
      }
      return;
    case 'Identifier': {
      const name = node.name;
      if (FORBIDDEN_LOADER_IDENTS.has(name)) {
        throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:${name}`);
      }
      if (name === 'require') {
        const isDirectCallCallee =
          parent && parent.type === 'CallExpression' && parent.callee === node && !parent.optional;
        const isStaticObjectPropKey =
          parent &&
          parent.type === 'Property' &&
          parent.key === node &&
          !parent.computed &&
          !parent.shorthand &&
          (!grandParent || grandParent.type !== 'ObjectPattern');
        const isClassMethodKey =
          parent && parent.type === 'MethodDefinition' && parent.key === node && !parent.computed;
        const isFunctionDeclId = parent && parent.type === 'FunctionDeclaration' && parent.id === node;
        if (!isDirectCallCallee && !isStaticObjectPropKey && !isClassMethodKey && !isFunctionDeclId) {
          throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:require-escape`);
        }
      }
      return;
    }
    default:
      return;
  }
}

function parseAndScanJsModuleAst(text, relPosix) {
  let ast;
  try {
    ast = acorn.parse(text, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
    });
  } catch (err) {
    throw createBundleError('ERR_BUNDLE_SYNTAX_INVALID', relPosix, { cause: err });
  }

  const stack = [{ node: ast, parent: null, grandParent: null }];
  while (stack.length > 0) {
    const frame = stack.pop();
    const { node, parent, grandParent } = frame;
    if (!node || typeof node !== 'object' || typeof node.type !== 'string') continue;
    checkAstNode(node, parent, grandParent, text, relPosix);
    for (const key of Object.keys(node)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'raw') continue;
      const child = node[key];
      if (!child || typeof child !== 'object') continue;
      if (Array.isArray(child)) {
        for (let i = child.length - 1; i >= 0; i -= 1) {
          const elem = child[i];
          if (elem && typeof elem === 'object' && typeof elem.type === 'string') {
            stack.push({ node: elem, parent: node, grandParent: parent });
          }
        }
      } else if (typeof child.type === 'string') {
        stack.push({ node: child, parent: node, grandParent: parent });
      }
    }
  }
}

function validateModuleContent(relPosix, buf) {
  const text = buf.toString('utf8');
  if (text.includes('\r\n')) {
    throw createBundleError('ERR_BUNDLE_CRLF_FORBIDDEN', relPosix);
  }
  if (relPosix.endsWith('.json')) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw createBundleError('ERR_BUNDLE_SYNTAX_INVALID', relPosix, { cause: err });
    }
    if (hasDangerousProtoKey(parsed)) {
      throw createBundleError('ERR_BUNDLE_SYNTAX_INVALID', relPosix);
    }
    return;
  }
  if (FORBIDDEN_EMIT_SEQ_RE.test(text)) {
    throw createBundleError('ERR_BUNDLE_SYNTAX_INVALID', relPosix);
  }
  parseAndScanJsModuleAst(text, relPosix);
}

function ingestBundleFile(full, name, relPosix, st, state) {
  if (!st.isFile() || (typeof st.nlink === 'number' && st.nlink > 1)) {
    throw createBundleError('ERR_BUNDLE_UNSAFE_PATH', full);
  }
  const ext = path.extname(name).toLowerCase();
  if (!ALLOWED_EXTS.has(ext) || TEST_FILE_RE.test(name)) return;

  state.fileCount += 1;
  if (state.fileCount > MAX_BUNDLE_FILES) {
    throw createBundleError('ERR_BUNDLE_FILE_LIMIT_EXCEEDED');
  }
  if (st.size > MAX_SINGLE_FILE_BYTES || state.totalBytes + st.size > MAX_BUNDLE_TOTAL_BYTES) {
    throw createBundleError('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED', relPosix);
  }
  const buf = readRegularFileNoSymlink(full, { label: relPosix, rejectHardlinks: true });
  state.totalBytes += buf.length;
  if (buf.length > MAX_SINGLE_FILE_BYTES || state.totalBytes > MAX_BUNDLE_TOTAL_BYTES) {
    throw createBundleError('ERR_BUNDLE_SIZE_LIMIT_EXCEEDED', relPosix);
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
    throw createBundleError('ERR_BUNDLE_DIR_LIMIT_EXCEEDED');
  }
  const names = fs.readdirSync(curDir).toSorted(compareLex);
  for (const name of names) {
    if (SKIP_DIR_NAMES.has(name.toLowerCase())) continue;
    const full = path.join(curDir, name);
    validateModuleSegment(name, full);
    const st = lstatNoFollow(full);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      throw createBundleError('ERR_BUNDLE_SYMLINK_ESCAPE', full);
    }
    const relPosix = path.relative(bundleRealRoot, full).replaceAll('\\', '/');
    const relLower = relPosix.toLowerCase();
    if (state.seenLower.has(relLower)) {
      throw createBundleError('ERR_RENDERER_BUNDLE_CASE_COLLISION', relPosix);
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
    throw createBundleError('ERR_BUNDLE_UNSAFE_PATH');
  }
  const bundleDir = assertSafeLocalPath(path.join(safeRoot, rootPosix), { label: 'bundleRootDir' });
  if (!isStrictlyInsideDir(safeRoot, bundleDir)) {
    throw createBundleError('ERR_BUNDLE_SYMLINK_ESCAPE', bundleDir);
  }
  assertNoSymlinkAncestors(bundleDir);
  const dirStat = lstatNoFollow(bundleDir);
  if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw createBundleError('ERR_BUNDLE_ROOT_NOT_FOUND', rootPosix);
  }
  const realRoot = realpathNative(bundleDir);
  const realRepo = realpathNative(safeRoot);
  if (!isStrictlyInsideDir(realRepo, realRoot)) {
    throw createBundleError('ERR_BUNDLE_SYMLINK_ESCAPE', bundleDir);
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
    throw createBundleError('ERR_BUNDLE_MODULE_NOT_FOUND', entryPosix);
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

module.exports = Object.freeze({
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
});
