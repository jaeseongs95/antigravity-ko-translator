'use strict';

/**
 * Isolated subprocess loader for the native multi-file CJS modular bundle (`emitModularBundleForBrowser`).
 * Uses a temporary directory and `node` child process (`require()` on a real `.cjs` file) — zero
 * dynamic code evaluation and zero `Function` constructor usage.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { emitModularBundleForBrowser } = require('../../scripts/build');

/**
 * Runs a static CommonJS runner script alongside the emitted modular bundle inside a fresh Node.js subprocess.
 *
 * @param {string} runnerSource - Valid CommonJS script receiving `bundlePath` via `process.argv[2]`.
 * @param {{ input?: string, timeoutMs?: number }} [options]
 * @returns {string} UTF-8 stdout emitted by the runner.
 */
function runModularBundleInSubprocess(runnerSource, { input = '', timeoutMs = 30000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-bundle-'));
  const repoRoot = path.resolve(__dirname, '..', '..');
  try {
    const bundlePath = path.join(dir, 'bundle.cjs');
    const runnerPath = path.join(dir, 'runner.cjs');
    fs.writeFileSync(bundlePath, emitModularBundleForBrowser().source, 'utf8');
    fs.writeFileSync(runnerPath, runnerSource, 'utf8');
    const nodeModulesPath = path.join(repoRoot, 'node_modules');
    const existingNodePath = process.env.NODE_PATH || '';
    const nodePath = existingNodePath ? `${nodeModulesPath}${path.delimiter}${existingNodePath}` : nodeModulesPath;
    return execFileSync(process.execPath, [runnerPath, bundlePath], {
      cwd: repoRoot,
      env: { ...process.env, NODE_PATH: nodePath },
      input,
      encoding: 'utf8',
      shell: false,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Loads the emitted modular bundle directly via `require()` in the current process after isolating `require.cache`.
 *
 * @returns {{ exports: Record<string, unknown>, cleanup: () => void }}
 */
function loadModularBundleTemp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ko-bundle-'));
  const bundlePath = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(bundlePath, emitModularBundleForBrowser().source, 'utf8');
  const resolved = require.resolve(bundlePath);
  const exports = require(resolved);
  return {
    exports,
    cleanup() {
      delete require.cache[resolved];
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

module.exports = {
  runModularBundleInSubprocess,
  loadModularBundleTemp,
};
