'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function walkJsFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsFiles(full));
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

test('Clean-Slate Zero-Interference & AddonManifest.v1: zero legacy patch, app.asar, Fiber, Angular, Worker, or watcher references', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0004', () => {
  const forbiddenPatterns = [
    /@electron\/asar/,
    /statusbar_autoinject/i,
    /agy-statusbar-code/i,
    /agy-ctx-statusbar/i,
    /agy-mcp-/i,
    /app_storage\.json/i,
    /__reactFiber\$/,
    /__reactContainer\$/,
    /ɵgetLContext/,
    /ga-remote-control/i,
    /default_GoogleAntigravity/,
    /__JETSKI_LS_CLIENT_DECORATOR__/,
    /__agyCapturedLsClient/,
    /AudioWorklet/,
    /--watch-storage/,
    /ko_thought_watcher\.pid/,
    /copyFileSync\([^)]*ASAR/i,
    /AGY_UI_EXTENSIONS_LOADER_V1/,
    /ui-extensions-loader\.js/,
  ];

  const files = [
    ...walkJsFiles(path.join(REPO_ROOT, 'src')),
    ...walkJsFiles(path.join(REPO_ROOT, 'host')),
  ];
  assert.ok(files.length > 0);

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    for (const re of forbiddenPatterns) {
      assert.equal(re.test(src), false, `Forbidden legacy/ASAR pattern ${re} found in ${rel}`);
    }
  }
}));

test('AddonManifest.v4 invariant: legacy host/dropin-loader.js, host/main-hook.js, dist/main-hook.js, dist/renderer.js, addon-manifest.v1/v2/v3.json, esbuild, ipaddr.js, and Sidecar AUX_PANE are removed', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0005', () => {
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'host', 'dropin-loader.js')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'host', 'main-hook.js')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'dist', 'main-hook.js')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'dist', 'renderer.js')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'addon-manifest.v1.json')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'addon-manifest.v2.json')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'addon-manifest.v3.json')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'sidecars')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'addon-manifest.v4.json')), true);
  const pluginJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  assert.equal(pluginJson.sidecars, undefined, 'plugin.json must not declare legacy Sidecar AUX_PANE');
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0, 'v6.0.0 must have zero runtime dependencies');
  assert.equal(Boolean(pkg.devDependencies && pkg.devDependencies.esbuild), false, 'v6.0.0 must not depend on esbuild');
}));

test('Hexagonal boundary: src/core/ has zero DOM, window, or vendor Antigravity dependencies', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0006', () => {
  const coreFiles = walkJsFiles(path.join(REPO_ROOT, 'src', 'core'));
  assert.ok(coreFiles.length >= 4);
  for (const file of coreFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    assert.equal(/\bdocument\b/.test(src), false, `DOM document reference leaked into ${rel}`);
    assert.equal(/adapters\/antigravity/.test(src), false, `Vendor adapter leaked into ${rel}`);
  }
}));

test('No hooks.json exists (zero per-turn PreInvocation/PostInvocation host hooks)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0007', () => {
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'hooks.json')), false);
}));

test('DIP boundary: src/runtime/ and host/addon-registry.js contain zero hardcoded vendor literals', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0008', () => {
  const runtimeFiles = walkJsFiles(path.join(REPO_ROOT, 'src', 'runtime'));
  assert.ok(runtimeFiles.length >= 2);
  const forbiddenRuntimePatterns = [
    /adapters\/antigravity/,
    /data-agy-/,
    /__agy[A-Z]/,
    /restoreOriginalCursorEdits/,
    /'local-llm'/,
    /'google-translate'/,
  ];
  for (const file of runtimeFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    for (const re of forbiddenRuntimePatterns) {
      assert.equal(re.test(src), false, `Vendor literal ${re} leaked into vendor-neutral runtime ${rel}`);
    }
  }

  const registrySrc = fs.readFileSync(path.join(REPO_ROOT, 'host', 'addon-registry.js'), 'utf8');
  const forbiddenRegistryPatterns = [
    /'AGY_STATUSBAR'/,
    /'AGY_KO_THOUGHT'/,
    /'antigravity-desktop'/,
    /'dist\/main\.js'/,
    /'dist\/utils\.js'/,
    /'dist\/preload\.js'/,
  ];
  for (const re of forbiddenRegistryPatterns) {
    assert.equal(re.test(registrySrc), false, `Hardcoded host literal ${re} leaked into host/addon-registry.js`);
  }
}));

test('Quality gate invariant (I-0050): sonar-project.properties has zero exclusion/inclusion/ignore directives and all JS files (src, host, scripts, test) have zero lint suppressions', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0009', () => {
  const sonarProps = fs.readFileSync(path.join(REPO_ROOT, 'sonar-project.properties'), 'utf8');
  for (const rawLine of sonarProps.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    const key = (eqIdx >= 0 ? line.slice(0, eqIdx) : line).trim().toLowerCase();
    assert.equal(
      key.includes('exclusion') || key.includes('inclusion') || key.includes('ignore'),
      false,
      `Forbidden SonarQube filter/exclusion directive found in sonar-project.properties: ${line}`
    );
  }

  const forbiddenMarkers = [
    ['NO', 'SONAR'].join(''),
    ['eslint', 'disable'].join('-'),
  ];
  const files = [
    ...walkJsFiles(path.join(REPO_ROOT, 'src')),
    ...walkJsFiles(path.join(REPO_ROOT, 'host')),
    ...walkJsFiles(path.join(REPO_ROOT, 'scripts')),
    ...walkJsFiles(path.join(REPO_ROOT, 'test')),
  ];
  assert.ok(files.length > 0);
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    for (const marker of forbiddenMarkers) {
      assert.equal(src.includes(marker), false, `Forbidden suppression marker "${marker}" found in ${rel}`);
    }
  }
}));

test('Dynamic code execution ban: src/, host/, scripts/, and test/ contain zero vm.*, eval(, Function constructors, or string timers', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0010', () => {
  const forbiddenExecPatterns = [
    /\brequire\s*\(\s*['"](?:node:)?vm['"]\s*\)/,
    /\bvm\.(?:compileFunction|runInContext|runInNewContext|runInThisContext|createContext|createScript)\b/,
    /\bnew\s+vm\.Script\b/,
    /(?<![.\w$])eval\s*\(/,
    /\bnew\s+(?:Async|Generator|AsyncGenerator)?Function\s*\(/,
    /\b(?:globalThis|window|self|global)\s*\[\s*['"]ev['"]\s*\+\s*['"]al['"]\s*\]/,
    /\bset(?:Timeout|Interval)\s*\(\s*['"`]/,
  ];
  const thisFile = path.resolve(__filename);
  const files = [
    ...walkJsFiles(path.join(REPO_ROOT, 'src')),
    ...walkJsFiles(path.join(REPO_ROOT, 'host')),
    ...walkJsFiles(path.join(REPO_ROOT, 'scripts')),
    ...walkJsFiles(path.join(REPO_ROOT, 'test')),
  ].filter((f) => path.resolve(f) !== thisFile);
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    for (const re of forbiddenExecPatterns) {
      assert.equal(re.test(src), false, `Forbidden dynamic code execution pattern ${re} found in ${rel}`);
    }
  }
}));
