'use strict';

/**
 * Cross-platform & Windows filesystem path, symlink/NTFS-junction, and hardlink safety helpers
 * shared by release packaging and userscript build scripts.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createFrozenMembershipSet } = require('../src/core/enums');

// Reject Windows reserved device names including space-padded and superscript variants (`CON `, `NUL `, `AUX .txt`, `CONIN$`, `CONOUT$`, `CLOCK$`, `COM¹`..`COM³`, `LPT¹`..`LPT³`).
const WINDOWS_RESERVED_NAME_RE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:[\s.]|$)/i;
// Standard POSIX/macOS OS-level root system alias symlinks (`/var -> /private/var`, `/tmp -> /private/tmp`, `/etc -> /private/etc`).
const SYSTEM_ALIAS_SYMLINK_DIRS = createFrozenMembershipSet(['/var', '/tmp', '/etc']);

function createFsSafetyError(code, detail, options) {
  const message = detail !== undefined && detail !== '' ? `${code}:${detail}` : code;
  const err = options ? new Error(message, options) : new Error(message);
  err.code = code;
  return err;
}

/**
 * Detects ASCII C0/DEL, C1 control characters, Unicode Bidi overrides/isolates, zero-width characters, and BOM
 * matching Extenra v6.1.0 path & manifest hardening.
 *
 * @param {string} s
 * @returns {boolean}
 */
function hasControlChar(s) {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      (code >= 0x200b && code <= 0x200f) ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069) ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Exact parent-escape check for `path.relative()` outputs without false-positively rejecting `..foo`.
 *
 * @param {string} rel
 * @param {string} [sep=path.sep]
 * @returns {boolean}
 */
function isEscapingRelativePath(rel, sep = path.sep) {
  if (rel === '..') return true;
  if (rel.startsWith('../') || rel.startsWith('..\\')) return true;
  return Boolean(sep && rel.startsWith(`..${sep}`));
}

/**
 * Returns `fs.lstatSync(filePath)` without following symlinks, or `null` when `ENOENT`.
 *
 * @param {string} filePath
 * @returns {import('node:fs').Stats | null}
 */
function lstatNoFollow(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Returns `fs.lstatSync(filePath, { bigint: true })` without following symlinks, or `null` when `ENOENT`.
 * Preserves full 64-bit NTFS file IDs (`ino`) without IEEE-754 precision loss.
 *
 * @param {string} filePath
 * @returns {import('node:fs').BigIntStats | null}
 */
function lstatNoFollowBigInt(filePath) {
  try {
    return fs.lstatSync(filePath, { bigint: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Resolves the canonical filesystem path using `fs.realpathSync.native` when available so
 * Windows 8.3 short paths (`PROGRA~1`, `RUNNER~1`) expand consistently with long paths.
 *
 * @param {string} targetPath
 * @returns {string}
 */
function realpathNative(targetPath) {
  if (typeof fs.realpathSync.native === 'function') {
    return fs.realpathSync.native(targetPath);
  }
  return fs.realpathSync(targetPath);
}

function isStrictlyInsideDir(baseDir, candidate) {
  const rel = path.relative(baseDir, candidate);
  return rel !== '' && !isEscapingRelativePath(rel, path.sep) && !path.isAbsolute(rel);
}

function assertSafePathSegments(segments, label, allowDotSegments) {
  for (const seg of segments) {
    if (allowDotSegments && (seg === '.' || seg === '..')) continue;
    if (
      WINDOWS_RESERVED_NAME_RE.test(seg) ||
      seg.includes(':') ||
      seg.startsWith(' ') ||
      /[. ]$/.test(seg) ||
      hasControlChar(seg)
    ) {
      throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `${label}:${seg}`);
    }
  }
}

/**
 * Validates that a local path contains no NUL/control/Bidi/zero-width chars, untrimmed whitespace,
 * UNC/device prefixes, drive-relative segments, or reserved Windows names.
 *
 * @param {string} rawPath
 * @param {{ label?: string, resolveFn?: (p: string) => string }} [options]
 * @returns {string}
 */
function assertSafeLocalPath(rawPath, { label = 'path', resolveFn = path.resolve } = {}) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `${label}:empty`);
  }
  if (rawPath.includes('\0')) {
    throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `${label}:nul`);
  }
  if (rawPath !== rawPath.trim()) {
    throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `${label}:untrimmed`);
  }
  if (hasControlChar(rawPath)) {
    throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `${label}:control_char`);
  }
  const trimmed = rawPath;
  // Reject Windows UNC (\\host\share), POSIX UNC (//host/share), mixed-slash UNC (\/host/share, /\host\share),
  // and Win32 device / extended-length namespaces (\\.\, \\?\, //./, //?/) before path.resolve().
  if (/^[\\/]{2}/.test(rawPath) || /^[\\/]{2}/.test(trimmed) || path.win32.normalize(trimmed).startsWith('\\\\')) {
    throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `${label}:unc_or_device`);
  }
  if (/^file:/i.test(trimmed)) {
    throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `${label}:file_uri`);
  }
  if (/^[A-Za-z]:(?![\\/])/.test(trimmed)) {
    throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `${label}:drive_relative`);
  }

  // Validate raw segments before path.resolve() so Windows trailing dots/spaces (`foo.`, `CON `) are rejected pre-normalization.
  const rawBody = rawPath.replace(/^[A-Za-z]:[\\/]?/, '');
  const rawSegments = rawBody.split(/[\\/]+/).filter(Boolean);
  assertSafePathSegments(rawSegments, label, true);

  const resolved = resolveFn(rawPath);
  const parsed = path.parse(resolved);
  // Defense-in-depth: also reject UNC paths/roots after path.resolve() across Windows and POSIX.
  if (/^[\\/]{2}/.test(resolved) || /^[\\/]{2}/.test(parsed.root)) {
    throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `${label}:unc_root`);
  }

  const rest = resolved.slice(parsed.root.length);
  const resolvedSegments = rest.split(/[\\/]+/).filter(Boolean);
  assertSafePathSegments(resolvedSegments, label, false);
  return resolved;
}

/**
 * Returns `true` only for root-level OS system directory aliases (`/var`, `/tmp`, `/etc`)
 * whose literal symlink target is exactly `private<dirPath>` or `/private<dirPath>` (no `..`
 * traversal) and where both `/private` and `/private<dirPath>` are verified via `lstatSync`
 * to be non-symlink directories.
 *
 * @param {string} dirPath
 * @param {import('node:fs').Stats | null} st
 * @param {{ readlinkSync: typeof fs.readlinkSync, lstatSync?: typeof fs.lstatSync }} [fsImpl]
 * @returns {boolean}
 */
function isAllowedSystemAliasSymlinkSync(dirPath, st, fsImpl = fs) {
  if (!st || !st.isSymbolicLink() || !SYSTEM_ALIAS_SYMLINK_DIRS.has(dirPath)) return false;
  if (!fsImpl || typeof fsImpl !== 'object' || typeof fsImpl.readlinkSync !== 'function') return false;
  const lstatFn = typeof fsImpl.lstatSync === 'function' ? fsImpl.lstatSync.bind(fsImpl) : null;
  if (!lstatFn) return false;
  try {
    const linkTarget = fsImpl.readlinkSync(dirPath);
    if (typeof linkTarget !== 'string' || !linkTarget) return false;
    const expectedAbs = `/private${dirPath}`;
    const expectedRel = expectedAbs.slice(1);
    if (linkTarget !== expectedAbs && linkTarget !== expectedRel) return false;
    const privateStat = lstatFn('/private');
    if (!privateStat || privateStat.isSymbolicLink() || !privateStat.isDirectory()) return false;
    const targetStat = lstatFn(expectedAbs);
    return Boolean(targetStat && !targetStat.isSymbolicLink() && targetStat.isDirectory());
  } catch (_err) {
    // Fail closed: any readlink/lstat error rejects the symlink alias.
    return false;
  }
}

function assertNoSymlinkAncestors(resolvedPath) {
  const parsed = path.parse(resolvedPath);
  const segments = resolvedPath.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
  let cursor = parsed.root;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = path.join(cursor, segments[i]);
    const st = lstatNoFollow(cursor);
    if (!st) break;
    const isAncestor = i < segments.length - 1;
    if (st.isSymbolicLink()) {
      if (isAncestor && isAllowedSystemAliasSymlinkSync(cursor, st)) continue;
      throw createFsSafetyError('ERR_RELEASE_SYMLINK_FORBIDDEN', cursor);
    }
    if (isAncestor && !st.isDirectory()) {
      throw createFsSafetyError('ERR_RELEASE_NON_DIRECTORY', cursor);
    }
  }
  return resolvedPath;
}

function assertSafeExistingDirectory(rawDirPath, { label = 'dir' } = {}) {
  const resolved = assertSafeLocalPath(rawDirPath, { label });
  assertNoSymlinkAncestors(resolved);
  const st = lstatNoFollow(resolved);
  if (!st) {
    throw createFsSafetyError('ERR_RELEASE_MISSING_DIR', resolved);
  }
  if (!st.isDirectory()) {
    throw createFsSafetyError('ERR_RELEASE_NON_DIRECTORY', resolved);
  }
  return resolved;
}

function ensureSafeDirectorySync(rawDirPath, { label = 'outDir' } = {}) {
  const resolved = assertSafeLocalPath(rawDirPath, { label });
  const parsed = path.parse(resolved);
  const segments = resolved.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
  let cursor = parsed.root;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = path.join(cursor, segments[i]);
    let st = lstatNoFollow(cursor);
    if (!st) {
      fs.mkdirSync(cursor);
      st = lstatNoFollow(cursor);
    }
    const isAncestor = i < segments.length - 1;
    if (st && st.isSymbolicLink() && isAncestor && isAllowedSystemAliasSymlinkSync(cursor, st)) {
      continue;
    }
    if (!st || st.isSymbolicLink()) {
      throw createFsSafetyError('ERR_RELEASE_SYMLINK_FORBIDDEN', cursor);
    }
    if (!st.isDirectory()) {
      throw createFsSafetyError('ERR_RELEASE_NON_DIRECTORY', cursor);
    }
  }
  return resolved;
}

function assertSafeOutputFilePath(safeDir, fileName) {
  if (
    typeof fileName !== 'string' ||
    !fileName ||
    /[\\/]/.test(fileName) ||
    fileName === '.' ||
    fileName === '..'
  ) {
    throw createFsSafetyError('ERR_RELEASE_UNSAFE_PATH', `fileName:${fileName}`);
  }
  assertSafePathSegments([fileName], 'fileName', false);
  const targetPath = path.join(safeDir, fileName);
  const st = lstatNoFollow(targetPath);
  if (st && st.isSymbolicLink()) {
    throw createFsSafetyError('ERR_RELEASE_SYMLINK_FORBIDDEN', targetPath);
  }
  if (st && !st.isFile()) {
    throw createFsSafetyError('ERR_RELEASE_NON_REGULAR_OR_MISSING', targetPath);
  }
  if (st && typeof st.nlink === 'number' && st.nlink > 1) {
    throw createFsSafetyError('ERR_RELEASE_HARDLINK_FORBIDDEN', targetPath);
  }
  return targetPath;
}

function resolveVerifiedRegularFile(rawFilePath, { label = 'file', rejectHardlinks = false } = {}) {
  const resolved = assertSafeLocalPath(rawFilePath, { label });
  assertNoSymlinkAncestors(resolved);
  const st = lstatNoFollow(resolved);
  if (!st || !st.isFile()) {
    throw createFsSafetyError('ERR_RELEASE_NON_REGULAR_OR_MISSING', resolved);
  }
  if (rejectHardlinks && typeof st.nlink === 'number' && st.nlink > 1) {
    throw createFsSafetyError('ERR_RELEASE_HARDLINK_FORBIDDEN', resolved);
  }
  return resolved;
}

function readRegularFileNoSymlink(rawFilePath, opts = {}) {
  return fs.readFileSync(resolveVerifiedRegularFile(rawFilePath, opts));
}

function readRegularFileInsideDir(safeDir, rawFilePath, opts = {}) {
  const resolved = resolveVerifiedRegularFile(rawFilePath, opts);
  const canonicalDir = realpathNative(safeDir);
  const canonicalFile = realpathNative(resolved);
  if (!isStrictlyInsideDir(canonicalDir, canonicalFile)) {
    throw createFsSafetyError('ERR_RELEASE_PATH_OUTSIDE_OUT_DIR', resolved);
  }
  return {
    resolvedPath: resolved,
    content: fs.readFileSync(resolved),
  };
}

/**
 * Atomically writes a regular file inside `safeDir` using `O_CREAT | O_EXCL | O_NOFOLLOW` while blocking symlinks and hardlinks.
 *
 * @param {string} safeDir
 * @param {string} fileName
 * @param {Buffer | string} content
 * @param {BufferEncoding} [encoding]
 * @returns {string}
 */
function writeRegularFileNoSymlink(safeDir, fileName, content, encoding) {
  assertSafeExistingDirectory(safeDir, { label: 'outDir' });
  const targetPath = assertSafeOutputFilePath(safeDir, fileName);
  const tmpName = `.${fileName}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(safeDir, tmpName);
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(tmpPath, flags, 0o644);
  let fdClosed = false;
  try {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), encoding || 'utf8');
    fs.writeFileSync(fd, buf);
    fs.closeSync(fd);
    fdClosed = true;
    assertSafeOutputFilePath(safeDir, fileName);
    fs.renameSync(tmpPath, targetPath);
    return targetPath;
  } catch (err) {
    if (!fdClosed) {
      try {
        fs.closeSync(fd);
      } catch (_closeErr) {
        // Preserve primary error after best-effort descriptor close.
      }
    }
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch (_rmErr) {
      // Preserve primary error if temp cleanup also fails.
    }
    throw err;
  }
}

module.exports = Object.freeze({
  WINDOWS_RESERVED_NAME_RE,
  hasControlChar,
  isEscapingRelativePath,
  lstatNoFollow,
  lstatNoFollowBigInt,
  realpathNative,
  isAllowedSystemAliasSymlinkSync,
  isStrictlyInsideDir,
  assertSafeLocalPath,
  assertNoSymlinkAncestors,
  assertSafeExistingDirectory,
  ensureSafeDirectorySync,
  assertSafeOutputFilePath,
  readRegularFileNoSymlink,
  readRegularFileInsideDir,
  writeRegularFileNoSymlink,
});
