'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  buildBundle,
  emitModularBundleForBrowser,
  MANIFEST_REL_PATH,
} = require('../../scripts/build');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('build:check confirms deterministic native multi-file src/ CJS bundle Merkle SHA-256 matches addon-manifest.v4.json and legacy dist/renderer.js & dist/main-hook.js are absent', () => {
  const res = buildBundle({ checkOnly: true });
  assert.equal(res.ok, true);
  assert.equal(res.manifestPath, MANIFEST_REL_PATH);
  assert.equal(res.output, 'src');
  assert.equal(res.rootDir, 'src');
  assert.equal(res.entryFile, 'index.js');
  assert.equal(res.format, 'cjs');
  assert.ok(res.fileCount >= 30);
  assert.ok(res.bytes > 10000);
  assert.match(res.sha256, /^[a-f0-9]{64}$/);
  assert.equal(res.sha256, res.rendererBundleSha256);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'dist', 'renderer.js')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'dist', 'main-hook.js')), false);
});

test('modular CJS bundle executes cleanly in isolated VM and exports setup, activate, createKoTranslator, and mountIfBrowser', () => {
  const { source } = emitModularBundleForBrowser();
  const mod = { exports: {} };
  const ctx = vm.createContext({
    module: mod,
    exports: mod.exports,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    AbortController,
  });
  vm.runInContext(source, ctx, { filename: 'src/index.js' });
  assert.equal(typeof mod.exports.setup, 'function');
  assert.equal(typeof mod.exports.activate, 'function');
  assert.equal(mod.exports.activate, mod.exports.setup);
  assert.equal(typeof mod.exports.createKoTranslator, 'function');
  assert.equal(typeof mod.exports.mountIfBrowser, 'function');
});
