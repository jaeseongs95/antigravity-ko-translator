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
 * - Syntax-checks every `.js`/`.cjs` module out-of-process via `node --check --input-type=commonjs`
 *   (stdin, zero dynamic code execution, zero TOCTOU), validates every `.json` module via `JSON.parse`,
 *   blocks raw `U+2028`/`U+2029`/`</script`/`<!--`/`-->`, and lexically scans JS tokens to enforce
 *   static relative-only `require(...)` and ban dynamic `import(...)` (zero external runtime dependencies).
 * - Computes the exact Extenra `extenra-renderer-bundle-v1` domain-separated Merkle SHA-256
 *   and syncs (or `--check` verifies) `addon-manifest.v4.json` `integrity.rendererBundleSha256`.
 * - Fails closed if legacy monolithic `dist/renderer.js` lingers on disk.
 */

const { assertSupportedNodeVersion, assertCliMainNodeVersion } = require('../host/node-version-guard');
if (require.main === module) assertCliMainNodeVersion('[build]');

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { RENDERER_BUNDLE_FORMAT } = require('../host/enums');
const { createFrozenMembershipSet } = require('../src/core/enums');
const { hasDangerousProtoKey } = require('../src/core/secret-redactor');
const {
  WINDOWS_RESERVED_NAME_RE,
  hasControlChar,
  isEscapingRelativePath,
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
const SKIP_DIR_NAMES = createFrozenMembershipSet(['node_modules', '.git']);
const ALLOWED_EXTS = createFrozenMembershipSet(['.js', '.cjs', '.json']);
const TEST_FILE_RE = /\.(?:test|spec)\.(?:js|cjs)$/i;
const FORBIDDEN_EMIT_SEQ_RE = /[\u2028\u2029]|<\/script|<!--|-->/i;
const REGEX_PRECEDING_KEYWORDS = createFrozenMembershipSet([
  'return',
  'throw',
  'case',
  'delete',
  'void',
  'typeof',
  'yield',
  'await',
  'in',
  'instanceof',
  'of',
  'new',
  'else',
  'do',
]);
function createBundleError(code, detail, options) {
  const message = detail !== undefined && detail !== '' ? `${code}:${detail}` : code;
  const err = options ? new Error(message, options) : new Error(message);
  err.code = code;
  return err;
}

const REGEX_PRECEDING_PUNCT = createFrozenMembershipSet([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '=',
  '!',
  '&',
  '|',
  '^',
  '~',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
]);
const FORBIDDEN_COMPUTED_IMPORT_KEYS = createFrozenMembershipSet([
  'require',
  'createRequire',
  'getBuiltinModule',
]);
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

function isIdentStartCode(ch) {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95 || ch === 36;
}

function isIdentPartCode(ch) {
  return isIdentStartCode(ch) || (ch >= 48 && ch <= 57);
}

function isAsciiHexDigit(ch) {
  return (ch >= 48 && ch <= 57) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102);
}

function decodeJsUnicodeEscapeAt(text, pos) {
  const n = text.length;
  if (pos + 1 >= n || text.charCodeAt(pos) !== 92 || text.charCodeAt(pos + 1) !== 117) return null;
  if (pos + 2 < n && text.charCodeAt(pos + 2) === 123) {
    let end = pos + 3;
    while (end < n && isAsciiHexDigit(text.charCodeAt(end))) end += 1;
    if (end > pos + 3 && end < n && text.charCodeAt(end) === 125) {
      const cp = Number.parseInt(text.slice(pos + 3, end), 16);
      if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff) {
        return { ch: String.fromCodePoint(cp), end: end + 1 };
      }
    }
    return null;
  }
  if (pos + 6 <= n) {
    const hex = text.slice(pos + 2, pos + 6);
    if (/^[0-9A-Fa-f]{4}$/.test(hex)) {
      return { ch: String.fromCharCode(Number.parseInt(hex, 16)), end: pos + 6 };
    }
  }
  return null;
}

function readJsIdentifierWithEscapes(text, startPos) {
  const n = text.length;
  let i = startPos;
  let ident = '';
  let hadEscape = false;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (i === startPos ? isIdentStartCode(ch) : isIdentPartCode(ch)) {
      ident += text[i];
      i += 1;
      continue;
    }
    if (ch === 92) {
      const dec = decodeJsUnicodeEscapeAt(text, i);
      if (dec) {
        ident += dec.ch;
        hadEscape = true;
        i = dec.end;
        continue;
      }
    }
    break;
  }
  return { ident, hadEscape, end: i };
}

function skipJsWhitespaceAndComments(text, pos) {
  const n = text.length;
  let i = pos;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch <= 32) {
      i += 1;
      continue;
    }
    if (ch === 47 && i + 1 < n) {
      const next = text.charCodeAt(i + 1);
      if (next === 47) {
        i += 2;
        while (i < n && text.charCodeAt(i) !== 10 && text.charCodeAt(i) !== 13) i += 1;
        continue;
      }
      if (next === 42) {
        i += 2;
        while (i + 1 < n && !(text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47)) i += 1;
        i = Math.min(n, i + 2);
        continue;
      }
    }
    break;
  }
  return i;
}

function skipJsStringLiteral(text, startPos, quoteCode) {
  const n = text.length;
  let i = startPos + 1;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch === 92) {
      i += 2;
      continue;
    }
    if (ch === quoteCode) {
      return i + 1;
    }
    i += 1;
  }
  return n;
}

function readSimpleQuotedStringValue(text, startPos, quoteCode) {
  const n = text.length;
  let i = startPos + 1;
  let out = '';
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch === 92) {
      const dec = decodeJsUnicodeEscapeAt(text, i);
      if (dec) {
        out += dec.ch;
        i = dec.end;
        continue;
      }
      if (i + 1 < n) {
        out += text[i + 1];
        i += 2;
        continue;
      }
      return null;
    }
    if (ch === quoteCode) return out;
    out += text[i];
    i += 1;
  }
  return null;
}

function skipJsRegexLiteral(text, startPos) {
  const n = text.length;
  let i = startPos + 1;
  let inClass = false;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch === 92) {
      i += 2;
      continue;
    }
    if (ch === 91) {
      inClass = true;
    } else if (ch === 93) {
      inClass = false;
    } else if (ch === 47 && !inClass) {
      i += 1;
      while (i < n && isIdentPartCode(text.charCodeAt(i))) i += 1;
      return i;
    } else if (ch === 10 || ch === 13) {
      return startPos + 1;
    }
    i += 1;
  }
  return n;
}

function readStaticStringArgInCall(text, openParenPos) {
  const n = text.length;
  const argStart = skipJsWhitespaceAndComments(text, openParenPos + 1);
  if (argStart >= n) return null;
  const q = text.charCodeAt(argStart);
  if (q !== 34 && q !== 39) return null;
  let i = argStart + 1;
  let raw = '';
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch === 92 || ch === 10 || ch === 13) return null;
    if (ch === q) {
      const after = skipJsWhitespaceAndComments(text, i + 1);
      if (after >= n || text.charCodeAt(after) !== 41) return null;
      return raw;
    }
    raw += text[i];
    i += 1;
  }
  return null;
}

function validateRequireOrImportCall(text, relPosix, ident, prevToken, openParenPos) {
  if (prevToken === '.' || prevToken === '?.') {
    throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:member-${ident}`);
  }
  if (ident === 'import') {
    throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:dynamic-import`);
  }
  if (ident !== 'require') return;
  if (prevToken === 'function') return;
  // Allow object method shorthand like `require(x) { ... }`
  const closeCandidate = skipJsWhitespaceAndComments(text, openParenPos + 1);
  const spec = readStaticStringArgInCall(text, openParenPos);
  if (spec === null) {
    // Distinguish `require(a, b) {` method definition from dynamic require call
    let depth = 1;
    let k = closeCandidate;
    while (k < text.length && depth > 0) {
      const c = text.charCodeAt(k);
      if (c === 40) depth += 1;
      else if (c === 41) depth -= 1;
      else if (c === 34 || c === 39) {
        k = skipJsStringLiteral(text, k, c);
        continue;
      }
      k += 1;
    }
    const afterParen = skipJsWhitespaceAndComments(text, k);
    if (afterParen < text.length && text.charCodeAt(afterParen) === 123) return;
    throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:dynamic-require`);
  }
  if (!spec.startsWith('./') && !spec.startsWith('../')) {
    throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:${spec}`);
  }
}

function canRegexFollowToken(prevToken, prevKind) {
  if (prevKind === 'start') return true;
  if (prevKind === 'ident') return REGEX_PRECEDING_KEYWORDS.has(prevToken);
  if (prevKind === 'punct') return REGEX_PRECEDING_PUNCT.has(prevToken);
  return false;
}

function isCallAfterIdent(text, afterIdent) {
  const n = text.length;
  if (afterIdent < n && text.charCodeAt(afterIdent) === 40) {
    return { isCall: true, openParenPos: afterIdent };
  }
  if (afterIdent + 1 < n && text.charCodeAt(afterIdent) === 63 && text.charCodeAt(afterIdent + 1) === 46) {
    const afterOpt = skipJsWhitespaceAndComments(text, afterIdent + 2);
    if (afterOpt < n && text.charCodeAt(afterOpt) === 40) {
      return { isCall: true, openParenPos: afterOpt };
    }
  }
  return { isCall: false, openParenPos: -1 };
}

function checkComputedBracketKey(text, startPos, quoteCode, relPosix) {
  const keyVal = readSimpleQuotedStringValue(text, startPos, quoteCode);
  if (keyVal !== null && FORBIDDEN_COMPUTED_IMPORT_KEYS.has(keyVal)) {
    throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:bracket-${keyVal}`);
  }
}

function scanForbiddenModuleImports(text, relPosix, startPos = 0, braceDepthStack = null) {
  const n = text.length;
  let i = startPos;
  let prevToken = '';
  let prevKind = 'start';
  while (i < n) {
    const next = skipJsWhitespaceAndComments(text, i);
    if (next >= n) return n;
    i = next;
    const ch = text.charCodeAt(i);
    if (braceDepthStack && ch === 123) {
      braceDepthStack[braceDepthStack.length - 1] += 1;
      prevToken = '{';
      prevKind = 'punct';
      i += 1;
      continue;
    }
    if (braceDepthStack && ch === 125) {
      if (braceDepthStack[braceDepthStack.length - 1] === 0) {
        return i + 1;
      }
      braceDepthStack[braceDepthStack.length - 1] -= 1;
      prevToken = '}';
      prevKind = 'punct';
      i += 1;
      continue;
    }
    if (ch === 34 || ch === 39) {
      if (prevToken === '[') {
        checkComputedBracketKey(text, i, ch, relPosix);
      }
      i = skipJsStringLiteral(text, i, ch);
      prevToken = '""';
      prevKind = 'literal';
      continue;
    }
    if (ch === 96) {
      if (prevToken === '[') {
        const simpleTpl = readSimpleQuotedStringValue(text, i, 96);
        if (simpleTpl !== null && !simpleTpl.includes('${') && FORBIDDEN_COMPUTED_IMPORT_KEYS.has(simpleTpl)) {
          throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:bracket-${simpleTpl}`);
        }
      }
      i = scanTemplateLiteral(text, relPosix, i + 1);
      prevToken = '``';
      prevKind = 'literal';
      continue;
    }
    if (ch === 47 && canRegexFollowToken(prevToken, prevKind)) {
      i = skipJsRegexLiteral(text, i);
      prevToken = '//';
      prevKind = 'literal';
      continue;
    }
    if (isIdentStartCode(ch) || (ch === 92 && decodeJsUnicodeEscapeAt(text, i))) {
      const idInfo = readJsIdentifierWithEscapes(text, i);
      const { ident, hadEscape, end } = idInfo;
      const isMember = prevToken === '.' || prevToken === '?.';
      if (ident === 'require' || ident === 'createRequire' || ident === 'getBuiltinModule') {
        if (hadEscape) {
          throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:escaped-${ident}`);
        }
        if (isMember) {
          throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:member-${ident}`);
        }
        const afterIdent = skipJsWhitespaceAndComments(text, end);
        const callInfo = isCallAfterIdent(text, afterIdent);
        if (ident === 'require') {
          if (callInfo.isCall) {
            validateRequireOrImportCall(text, relPosix, ident, prevToken, callInfo.openParenPos);
          } else if (prevToken !== 'function') {
            throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:require-escape`);
          }
        }
      } else if (ident === 'import' && !isMember) {
        const afterIdent = skipJsWhitespaceAndComments(text, end);
        const callInfo = isCallAfterIdent(text, afterIdent);
        if (hadEscape || callInfo.isCall) {
          throw createBundleError('ERR_FORBIDDEN_EXTERNAL_REQUIRE', `${relPosix}:dynamic-import`);
        }
      }
      prevToken = ident;
      prevKind = isMember ? 'member-ident' : 'ident';
      i = end;
      continue;
    }
    if ((ch === 43 || ch === 45) && i + 1 < n && text.charCodeAt(i + 1) === ch) {
      prevToken = ch === 43 ? '++' : '--';
      prevKind = 'update';
      i += 2;
      continue;
    }
    if (ch === 63 && i + 1 < n && text.charCodeAt(i + 1) === 46 && (i + 2 >= n || text.charCodeAt(i + 2) < 48 || text.charCodeAt(i + 2) > 57)) {
      prevToken = '?.';
      prevKind = 'punct';
      i += 2;
      continue;
    }
    prevToken = text[i];
    prevKind = ch >= 48 && ch <= 57 ? 'literal' : 'punct';
    i += 1;
  }
  return i;
}

function scanTemplateLiteral(text, relPosix, startPos) {
  const n = text.length;
  let i = startPos;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch === 92) {
      i += 2;
      continue;
    }
    if (ch === 96) {
      return i + 1;
    }
    if (ch === 36 && i + 1 < n && text.charCodeAt(i + 1) === 123) {
      i = scanForbiddenModuleImports(text, relPosix, i + 2, [0]);
      continue;
    }
    i += 1;
  }
  return n;
}

const PARALLEL_SYNTAX_CHECK_SCRIPT = [
  'const { spawn } = require("node:child_process");',
  'let raw = "";',
  'process.stdin.setEncoding("utf8");',
  'process.stdin.on("data", (d) => { raw += d; });',
  'process.stdin.on("end", async () => {',
  '  const items = JSON.parse(raw);',
  '  const concurrency = Math.min(8, Math.max(1, items.length));',
  '  let nextIdx = 0;',
  '  const failed = [];',
  '  async function worker() {',
  '    while (nextIdx < items.length) {',
  '      const item = items[nextIdx++];',
  '      const ok = await new Promise((resolve) => {',
  '        const cp = spawn(process.execPath, ["--check", "--input-type=commonjs"], { stdio: ["pipe", "ignore", "ignore"], shell: false });',
  '        cp.on("error", () => resolve(false));',
  '        cp.on("close", (code) => resolve(code === 0));',
  '        cp.stdin.end(Buffer.from(item.b64, "base64"));',
  '      });',
  '      if (!ok) failed.push(item.rel);',
  '    }',
  '  }',
  '  await Promise.all(Array.from({ length: concurrency }, () => worker()));',
  '  if (failed.length > 0) {',
  '    process.stdout.write(failed[0]);',
  '    process.exit(1);',
  '  }',
  '});',
].join('\n');

function validateJsBatchViaNodeCheck(jsEntries) {
  if (jsEntries.length === 0) return;
  const payload = JSON.stringify(jsEntries.map((entry) => ({ rel: entry.relPosix, b64: entry.buf.toString('base64') })));
  try {
    execFileSync(process.execPath, ['-e', PARALLEL_SYNTAX_CHECK_SCRIPT], {
      input: payload,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      maxBuffer: 1024 * 1024,
    });
  } catch (err) {
    const failedRel = err && err.stdout ? String(err.stdout).trim() : '';
    throw createBundleError('ERR_BUNDLE_SYNTAX_INVALID', failedRel || jsEntries[0].relPosix, { cause: err });
  }
}

function validateModuleContent(relPosix, buf, pendingJsChecks = null) {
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
  if (pendingJsChecks) {
    pendingJsChecks.push({ relPosix, buf });
  } else {
    validateJsBatchViaNodeCheck([{ relPosix, buf }]);
  }
  scanForbiddenModuleImports(text, relPosix);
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
  validateModuleContent(relPosix, buf, state.pendingJsChecks);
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
  const realRoot = fs.realpathSync(bundleDir);
  const realRepo = fs.realpathSync(safeRoot);
  if (!isStrictlyInsideDir(realRepo, realRoot)) {
    throw createBundleError('ERR_BUNDLE_SYMLINK_ESCAPE', bundleDir);
  }

  const state = {
    dirCount: 0,
    fileCount: 0,
    totalBytes: 0,
    seenLower: new Set(),
    files: new Map(),
    pendingJsChecks: [],
  };
  walkBundleDir(realRoot, realRoot, state);
  validateJsBatchViaNodeCheck(state.pendingJsChecks);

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
