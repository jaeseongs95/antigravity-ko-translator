'use strict';

const fs = require('node:fs');

/**
 * Creates a directory symlink using OS-neutral capability detection:
 * attempts `'dir'` first and falls back to `'junction'` only when the runtime
 * denies unprivileged directory symlinks (`EPERM`/`EACCES`), failing fast on
 * any unexpected filesystem error.
 *
 * @param {string} targetDir
 * @param {string} linkPath
 * @returns {'dir' | 'junction'}
 */
function createPortableDirLinkSync(targetDir, linkPath) {
  try {
    fs.symlinkSync(targetDir, linkPath, 'dir');
    return 'dir';
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
      fs.symlinkSync(targetDir, linkPath, 'junction');
      return 'junction';
    }
    throw err;
  }
}

/**
 * Attempts to create a file symlink via capability detection. Returns `true`
 * if created, or `false` when unprivileged file symlinks are denied (`EPERM`/`EACCES`).
 *
 * @param {string} targetFile
 * @param {string} linkPath
 * @returns {boolean}
 */
function tryCreatePortableFileLinkSync(targetFile, linkPath) {
  try {
    fs.symlinkSync(targetFile, linkPath, 'file');
    return true;
  } catch (err) {
    if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
      return false;
    }
    throw err;
  }
}

module.exports = Object.freeze({
  createPortableDirLinkSync,
  tryCreatePortableFileLinkSync,
});
