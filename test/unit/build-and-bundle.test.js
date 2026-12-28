'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('CLI');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  buildBundle,
  MANIFEST_REL_PATH,
} = require('../../scripts/build');
const { runModularBundleInSubprocess } = require('../helpers/run-modular-bundle');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('build:check confirms deterministic native multi-file src/ CJS bundle Merkle SHA-256 matches addon-manifest.v4.json and legacy dist/renderer.js & dist/main-hook.js are absent', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0001', () => {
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
}));

test('modular CJS bundle executes cleanly in isolated Node subprocess and exports setup, activate, createKoTranslator, and mountIfBrowser', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-CLI-0002', () => {
  const out = runModularBundleInSubprocess(`
    const exportsObj = require(process.argv[2]);
    process.stdout.write(JSON.stringify({
      setup: typeof exportsObj.setup,
      activate: typeof exportsObj.activate,
      same: exportsObj.activate === exportsObj.setup,
      createKoTranslator: typeof exportsObj.createKoTranslator,
      mountIfBrowser: typeof exportsObj.mountIfBrowser,
    }));
  `);
  const parsed = JSON.parse(out);
  assert.equal(parsed.setup, 'function');
  assert.equal(parsed.activate, 'function');
  assert.equal(parsed.same, true);
  assert.equal(parsed.createKoTranslator, 'function');
  assert.equal(parsed.mountIfBrowser, 'function');
}));
