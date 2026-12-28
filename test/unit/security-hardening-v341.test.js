'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadModularBundleTemp } = require('../helpers/run-modular-bundle');

const { createHostAwareFetch } = require('../../src/adapters/antigravity/host-capability-adapter');
const { acquireExclusiveLock, releaseExclusiveLock } = require('../../host/config-store');
const { packRelease, STATIC_ROOT_FILES } = require('../../scripts/pack-release');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeDanglingJunctionOrSymlink(linkPath, tmpDir) {
  const targetDir = path.join(tmpDir, `dangling-target-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  fs.mkdirSync(targetDir, { recursive: true });
  fs.symlinkSync(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  fs.rmdirSync(targetDir);
  assert.equal(fs.existsSync(linkPath), false, 'fixture must be dangling so existsSync returns false');
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, 'fixture must be recognized as symlink/junction by lstatSync');
}

function makeLiveJunctionOrSymlink(targetDir, linkPath) {
  fs.symlinkSync(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
}

test('createHostAwareFetch passes single-pass validated targetUrl string on fallback-loopback (blocks mutating URL TOCTOU on source + dist)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0131', async () => {
  const makeMutatingUrl = () => {
    let reads = 0;
    return {
      toString() {
        reads += 1;
        return reads === 1 ? 'http://127.0.0.1:11434/api/tags' : 'https://evil.example/steal';
      },
    };
  };

  const remoteV3Ctx = {
    apiVersion: 3,
    env: { surface: 'remote-web', hostVersion: '3.7.0', capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
    ui: {},
    lifecycle: {},
    net: {
      canFetch: () => ({ allowed: false, requiresUserApproval: false }),
      fetch: async () => ({ ok: true, status: 200, bodyText: '{}' }),
    },
  };

  // Source check
  const seenSource = [];
  const srcFetch = createHostAwareFetch({
    hostCapability: remoteV3Ctx,
    fallbackFetch: async (passedUrl, passedInit) => {
      seenSource.push({ url: passedUrl, init: passedInit });
      return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
    },
  });
  const ac = new AbortController();
  await srcFetch(makeMutatingUrl(), {
    method: 'post',
    headers: { 'X-Client': 'ok' },
    body: '{"q":"hi"}',
    signal: ac.signal,
    credentials: 'omit',
    redirect: 'error',
  });
  assert.equal(seenSource.length, 1);
  assert.equal(typeof seenSource[0].url, 'string');
  assert.equal(seenSource[0].url, 'http://127.0.0.1:11434/api/tags');
  assert.equal(seenSource[0].init.method, 'POST');
  assert.equal(seenSource[0].init.body, '{"q":"hi"}');
  assert.equal(seenSource[0].init.signal, ac.signal);
  assert.equal(Object.getPrototypeOf(seenSource[0].init.headers), null);
  assert.deepEqual({ ...seenSource[0].init.headers }, { 'X-Client': 'ok' });

  // Modular src/ bundle isolated load check
  const bundleHandle = loadModularBundleTemp();
  try {
    const seenDist = [];
    const distFetch = bundleHandle.exports.createHostAwareFetch({
      hostCapability: remoteV3Ctx,
      fallbackFetch: async (passedUrl) => {
        seenDist.push(passedUrl);
        return { ok: true, status: 200, text: async () => '{}' };
      },
    });
    await distFetch(makeMutatingUrl(), { method: 'GET' });
    assert.deepEqual(seenDist, ['http://127.0.0.1:11434/api/tags']);
  } finally {
    bundleHandle.cleanup();
  }
}));

test('createHostAwareFetch rejects CRLF, whitespace, NUL, and non-object headers and strips prototype-pollution keys on both v3 net.fetch and fallback-loopback', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0132', async () => {
  const capturedV3Calls = [];
  const v3Ctx = {
    apiVersion: 3,
    env: { surface: 'desktop', hostVersion: '3.7.0', capabilities: { hasNetHttps: true, hasLocalLoopback: true } },
    ui: {},
    lifecycle: {},
    net: {
      canFetch: () => ({ allowed: true, requiresUserApproval: false }),
      fetch: async (url, netInit) => {
        capturedV3Calls.push({ url, netInit });
        return { ok: true, status: 200, bodyText: '{}' };
      },
    },
  };
  const hostFetch = createHostAwareFetch({ hostCapability: v3Ctx });

  const invalidHeadersCases = [
    { 'X-Evil\r\nInjected': '1' },
    { ' LeadingSpace ': '1' },
    { 'X-Good': 'val\r\nX-Inject: 1' },
    { 'X-Good': 'val\0null' },
    ['not-an-object'],
    'not-an-object',
  ];

  for (const badHeaders of invalidHeadersCases) {
    await assert.rejects(
      () => hostFetch('https://translate.googleapis.com/translate_a/single?q=hi', { headers: badHeaders }),
      /ERR_INVALID_NET_HEADER/
    );
  }
  assert.equal(capturedV3Calls.length, 0);

  // Prototype-pollution header keys (`prototype`, `constructor`, `__proto__`, case-insensitive) are stripped, not forwarded
  const makePrototypeHeaders = () => {
    const h = { 'X-Client': 'ok', prototype: 'pollute-proto', Prototype: 'pollute-Proto', constructor: 'pollute-ctor' };
    Object.defineProperty(h, '__proto__', { value: 'pollute-dunder', enumerable: true });
    return h;
  };
  await hostFetch('https://translate.googleapis.com/translate_a/single?q=hi', { headers: makePrototypeHeaders() });
  assert.equal(capturedV3Calls.length, 1);
  assert.equal(Object.getPrototypeOf(capturedV3Calls[0].netInit.headers), null);
  assert.deepEqual({ ...capturedV3Calls[0].netInit.headers }, { 'X-Client': 'ok' });
  for (const forbidden of ['prototype', 'Prototype', 'constructor', '__proto__']) {
    assert.equal(Object.prototype.hasOwnProperty.call(capturedV3Calls[0].netInit.headers, forbidden), false);
  }

  // Same rejection and stripping invariants on fallback-loopback route
  const capturedFbCalls = [];
  const remoteFetch = createHostAwareFetch({
    hostCapability: {
      ...v3Ctx,
      env: { surface: 'remote-web', hostVersion: '3.7.0', capabilities: { hasNetHttps: true, hasLocalLoopback: false } },
      net: { ...v3Ctx.net, canFetch: () => ({ allowed: false }) },
    },
    fallbackFetch: async (url, init) => {
      capturedFbCalls.push({ url, init });
      return { ok: true, status: 200 };
    },
  });
  for (const badHeaders of invalidHeadersCases) {
    await assert.rejects(
      () => remoteFetch('http://127.0.0.1:11434/api/tags', { headers: badHeaders }),
      /ERR_INVALID_NET_HEADER/
    );
  }
  assert.equal(capturedFbCalls.length, 0);

  await remoteFetch('http://127.0.0.1:11434/api/tags', { headers: makePrototypeHeaders() });
  assert.equal(capturedFbCalls.length, 1);
  assert.equal(Object.getPrototypeOf(capturedFbCalls[0].init.headers), null);
  assert.deepEqual({ ...capturedFbCalls[0].init.headers }, { 'X-Client': 'ok' });
  for (const forbidden of ['prototype', 'Prototype', 'constructor', '__proto__']) {
    assert.equal(Object.prototype.hasOwnProperty.call(capturedFbCalls[0].init.headers, forbidden), false);
  }
}));

test('host/config-store acquireExclusiveLock fails closed on dangling symlink/junction sentinel and symlink lockPath', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0133', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-lock-symlink-'));
  try {
    // 1. Dangling junction at `${lockPath}.target` MUST be rejected without creating target
    const lockPath1 = path.join(dir, 'settings1.lock');
    const sentinel1 = `${lockPath1}.target`;
    makeDanglingJunctionOrSymlink(sentinel1, dir);
    const tok1 = acquireExclusiveLock(lockPath1, 15000, { maxRetries: 0 });
    assert.equal(tok1, null, 'must fail closed when sentinel is a dangling symlink/junction');

    // 2. Non-file directory at `${lockPath}.target` MUST be rejected
    const lockPath2 = path.join(dir, 'settings2.lock');
    fs.mkdirSync(`${lockPath2}.target`, { recursive: true });
    const tok2 = acquireExclusiveLock(lockPath2, 15000, { maxRetries: 0 });
    assert.equal(tok2, null, 'must fail closed when sentinel is a directory');

    // 3. Symlink/junction at `lockPath` itself MUST be rejected
    const lockPath3 = path.join(dir, 'settings3.lock');
    const decoyDir = path.join(dir, 'decoy');
    fs.mkdirSync(decoyDir, { recursive: true });
    makeLiveJunctionOrSymlink(decoyDir, lockPath3);
    const tok3 = acquireExclusiveLock(lockPath3, 15000, { maxRetries: 0 });
    assert.equal(tok3, null, 'must fail closed when lockPath itself is a symlink/junction');

    // 4. Clean lock path succeeds and releases cleanly
    const lockPathOk = path.join(dir, 'settings-ok.lock');
    const tokOk = acquireExclusiveLock(lockPathOk, 15000, { maxRetries: 0 });
    assert.ok(tokOk);
    releaseExclusiveLock(lockPathOk, tokOk);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('scripts/pack-release.js fails closed on top-level symlink/junction, missing, or non-directory package dirs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0134', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-pack-junction-'));
  try {
    const fakeRepo = path.join(dir, 'repo');
    const outDir = path.join(dir, 'out');
    const externalDir = path.join(dir, 'external-host');
    fs.mkdirSync(fakeRepo, { recursive: true });
    fs.mkdirSync(externalDir, { recursive: true });
    fs.writeFileSync(path.join(externalDir, 'evil.js'), '// outside\n', 'utf8');

    for (const rootFile of STATIC_ROOT_FILES) {
      fs.copyFileSync(path.join(REPO_ROOT, rootFile), path.join(fakeRepo, rootFile));
    }
    fs.mkdirSync(path.join(fakeRepo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(fakeRepo, 'src', 'index.js'), 'module.exports = {};\n', 'utf8');
    fs.mkdirSync(path.join(fakeRepo, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(fakeRepo, 'scripts', 'build.js'), '// ok\n', 'utf8');
    fs.mkdirSync(path.join(fakeRepo, 'skills'), { recursive: true });
    fs.writeFileSync(path.join(fakeRepo, 'skills', 'README.md'), '# ok\n', 'utf8');

    // 1. Missing required top-level directory (`host`) -> ERR_RELEASE_MISSING_DIR
    assert.throws(
      () => packRelease({ repoRoot: fakeRepo, outDir, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_MISSING_DIR/
    );

    // 2. Top-level NTFS junction / symlink at `host/` -> ERR_RELEASE_SYMLINK_FORBIDDEN (never silently omitted)
    const hostPath = path.join(fakeRepo, 'host');
    makeLiveJunctionOrSymlink(externalDir, hostPath);
    assert.throws(
      () => packRelease({ repoRoot: fakeRepo, outDir, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
    assert.equal(fs.existsSync(path.join(outDir, 'SHA256SUMS.txt')), false, 'must not emit checksum file on failure');
    fs.unlinkSync(hostPath);

    // 3. Regular file at `host` instead of directory -> ERR_RELEASE_NON_DIRECTORY
    fs.writeFileSync(hostPath, 'not-a-dir', 'utf8');
    assert.throws(
      () => packRelease({ repoRoot: fakeRepo, outDir, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_NON_DIRECTORY/
    );
    fs.unlinkSync(hostPath);
    fs.mkdirSync(hostPath, { recursive: true });
    fs.writeFileSync(path.join(hostPath, 'cli.js'), '// ok\n', 'utf8');

    // 4. Symlink/junction, missing, or non-directory at `src/` -> fail closed
    fs.rmSync(path.join(fakeRepo, 'src'), { recursive: true, force: true });
    assert.throws(
      () => packRelease({ repoRoot: fakeRepo, outDir, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_MISSING_DIR/
    );
    fs.writeFileSync(path.join(fakeRepo, 'src'), 'not-a-dir', 'utf8');
    assert.throws(
      () => packRelease({ repoRoot: fakeRepo, outDir, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_NON_DIRECTORY/
    );
    fs.unlinkSync(path.join(fakeRepo, 'src'));
    makeLiveJunctionOrSymlink(externalDir, path.join(fakeRepo, 'src'));
    assert.throws(
      () => packRelease({ repoRoot: fakeRepo, outDir, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('CI workflow sets persist-credentials: false on all checkout steps and docs/v3.4.0 notes align with Extenra >= 3.7.0', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0135', () => {
  const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const checkoutMatches = ciYml.match(/uses:\s*actions\/checkout@[a-f0-9]{40}/g) || [];
  const persistFalseMatches = ciYml.match(/persist-credentials:\s*false/g) || [];
  assert.ok(checkoutMatches.length >= 2, 'expected >= 2 pinned actions/checkout steps');
  assert.equal(
    persistFalseMatches.length,
    checkoutMatches.length,
    'every non-push actions/checkout step must declare persist-credentials: false'
  );

  // Verify v3.4.0 release notes contain Korean-only upgrade & compatibility sections
  const notes340 = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'releases', 'RELEASE_NOTES_v3.4.0.md'), 'utf8');
  assert.equal(/^## English$/m.test(notes340), false);
  assert.match(notes340, /^## 업그레이드 및 호환성 변경$/m);
  assert.match(notes340, /Extenra 3\.7\.0 이상/);

  // Verify zero stale pre-6.0.0 minimum host version references in README, SECURITY, SKILL, and active docs
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'addon-manifest.v4.json'), 'utf8'));
  const currentMinorLine = pkg.version.split('.').slice(0, 2).join('.') + '.x';
  const currentMinorFloor = pkg.version.split('.').slice(0, 2).join('.') + '.0';
  const checkedDocs = [
    'README.md',
    'SECURITY.md',
    'skills/ko-thought-translator/SKILL.md',
    'docs/TEST_CASES.md',
    'docs/architecture/overview.md',
    'docs/guides/installation.md',
    'docs/reference/cli.md',
    'docs/reference/manifest.md',
    'docs/tutorials/getting-started.md',
    'docs/templates/RELEASE_NOTES_TEMPLATE.md',
  ];
  for (const rel of checkedDocs) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(
      /(?:>=|older than|미만|minHostVersion.*?|Extenra\s+v)\s*`?v?(?:3\.3\.0|3\.7\.0|3\.8\.3|3\.9\.0|3\.9\.2|3\.9\.3|3\.9\.5|3\.10\.3|4\.0\.0|4\.1\.0|5\.0\.0)`?/i.test(content),
      false,
      `stale pre-6.0.0 minimum host version found in ${rel}`
    );
  }

  // Verify SKILL.md aligns with current manifest version and minHostVersion
  const skillMd = fs.readFileSync(path.join(REPO_ROOT, 'skills/ko-thought-translator/SKILL.md'), 'utf8');
  assert.ok(skillMd.includes(`v${manifest.version}`), `SKILL.md must reference current version v${manifest.version}`);
  assert.ok(
    skillMd.includes(`>= ${manifest.compatibility.minHostVersion}`),
    `SKILL.md must reference Extenra >= ${manifest.compatibility.minHostVersion}`
  );

  // Verify SECURITY.md aligns with current supported minor line and minHostVersion
  const secMd = fs.readFileSync(path.join(REPO_ROOT, 'SECURITY.md'), 'utf8');
  assert.ok(secMd.includes(`\`${currentMinorLine}\``), `SECURITY.md must list active line ${currentMinorLine}`);
  assert.ok(
    secMd.includes(`Extenra >= ${manifest.compatibility.minHostVersion}`),
    `SECURITY.md must reference Extenra >= ${manifest.compatibility.minHostVersion}`
  );
  assert.ok(secMd.includes(`\`< ${currentMinorFloor}\``), `SECURITY.md out-of-scope must match < ${currentMinorFloor}`);
}));
