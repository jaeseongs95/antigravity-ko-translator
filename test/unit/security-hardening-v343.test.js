'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { packRelease, buildDeterministicTarGz } = require('../../scripts/pack-release');
const {
  resolveExtenraBinPath,
  buildUserscriptArgs,
  buildUserscript,
} = require('../../scripts/build-userscript');
const {
  assertSafeLocalPath,
  assertSafeExistingDirectory,
  assertSafeOutputFilePath,
  readRegularFileNoSymlink,
} = require('../../scripts/fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');

function makeLiveJunctionOrDirSymlink(targetDir, linkPath) {
  fs.symlinkSync(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
}

function makeDanglingJunctionOrDirSymlink(linkPath, tmpDir) {
  const missingTarget = path.join(tmpDir, `dangling-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  fs.mkdirSync(missingTarget, { recursive: true });
  fs.symlinkSync(missingTarget, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
  fs.rmdirSync(missingTarget);
  assert.equal(fs.existsSync(linkPath), false, 'fixture must be dangling so existsSync returns false');
  assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
}

function createFakeUserscriptExtenraBin(binPath, mode = 'ok') {
  const lines = [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    'const args = process.argv.slice(2);',
    "const outDir = args[args.indexOf('--out-dir') + 1];",
    "const baseUrl = args[args.indexOf('--update-base-url') + 1];",
    "const hostLibUrl = args.includes('--host-lib-url') ? args[args.indexOf('--host-lib-url') + 1] : '';",
    "const hostLibSha = args.includes('--host-lib-sha256') ? args[args.indexOf('--host-lib-sha256') + 1] : '';",
    "const requireUrl = hostLibUrl ? (hostLibSha ? `${hostLibUrl}#sha256=${hostLibSha}` : hostLibUrl) : '';",
    "const manifestPath = args[args.indexOf('--manifest') + 1];",
    "const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));",
    'const header = [',
    "  '// ==UserScript==',",
    "  `// @version      ${manifest.version}`,",
    "  requireUrl ? `// @require      ${requireUrl}` : null,",
    "  '// @grant        GM_xmlhttpRequest',",
    "  '// @connect      translate.googleapis.com',",
    "  `// @updateURL    ${baseUrl}/${manifest.pluginId}.meta.js`,",
    "  `// @downloadURL  ${baseUrl}/${manifest.pluginId}.user.js`,",
    "  '// ==/UserScript==',",
    "].filter(Boolean).join('\\n');",
  ];
  if (mode === 'escape-sibling') {
    lines.push(
      'const siblingDir = outDir + "-evil";',
      'fs.mkdirSync(siblingDir, { recursive: true });',
      'const metaPath = path.join(siblingDir, `${manifest.pluginId}.meta.js`);',
      'const userscriptPath = path.join(siblingDir, `${manifest.pluginId}.user.js`);',
      "fs.writeFileSync(metaPath, header, 'utf8');",
      "fs.writeFileSync(userscriptPath, header + '\\nconsole.log(1);\\n', 'utf8');",
      'console.log(JSON.stringify({ ok: true, astViolations: 0, metaPath, userscriptPath }));'
    );
  } else {
    lines.push(
      'const metaPath = path.join(outDir, `${manifest.pluginId}.meta.js`);',
      'const userscriptPath = path.join(outDir, `${manifest.pluginId}.user.js`);',
      "fs.writeFileSync(metaPath, header, 'utf8');",
      "fs.writeFileSync(userscriptPath, header + '\\nconsole.log(1);\\n', 'utf8');",
      'console.log(JSON.stringify({ ok: true, astViolations: 0, metaPath, userscriptPath }));'
    );
  }
  fs.writeFileSync(binPath, lines.join('\n') + '\n', 'utf8');
}

test('packRelease blocks symlink/NTFS junction write escapes on outDir, ancestor dirs, output files, and repoRoot', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0136', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v343-pack-sym-'));
  try {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    const tarballName = `antigravity-ko-translator-v${manifest.version}.tar.gz`;
    const outsideDir = path.join(dir, 'outside-target');
    fs.mkdirSync(outsideDir, { recursive: true });

    // 1. outDir itself is a live NTFS junction / dir symlink -> must fail closed with zero outside writes
    const outLink = path.join(dir, 'out-link');
    makeLiveJunctionOrDirSymlink(outsideDir, outLink);
    assert.throws(
      () => packRelease({ outDir: outLink, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
    assert.deepEqual(fs.readdirSync(outsideDir), [], 'must not write any file into junction target');

    // 2. Ancestor directory of outDir is a live NTFS junction / dir symlink
    const ancestorLink = path.join(dir, 'ancestor-link');
    makeLiveJunctionOrDirSymlink(outsideDir, ancestorLink);
    assert.throws(
      () => packRelease({ outDir: path.join(ancestorLink, 'nested', 'release'), includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
    assert.deepEqual(fs.readdirSync(outsideDir), [], 'must not create subdirs or files through ancestor junction');

    // 3. outDir itself is a dangling NTFS junction / dir symlink
    const danglingOut = path.join(dir, 'dangling-out');
    makeDanglingJunctionOrDirSymlink(danglingOut, dir);
    assert.throws(
      () => packRelease({ outDir: danglingOut, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );

    // 4. Pre-placed junction/symlink at tarball output file path inside a clean outDir
    const cleanOut1 = path.join(dir, 'clean-out-1');
    fs.mkdirSync(cleanOut1, { recursive: true });
    makeLiveJunctionOrDirSymlink(outsideDir, path.join(cleanOut1, tarballName));
    assert.throws(
      () => packRelease({ outDir: cleanOut1, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
    assert.equal(fs.existsSync(path.join(cleanOut1, 'SHA256SUMS.txt')), false);

    // 5. Pre-placed dangling junction/symlink at SHA256SUMS.txt output file path
    const cleanOut2 = path.join(dir, 'clean-out-2');
    fs.mkdirSync(cleanOut2, { recursive: true });
    makeDanglingJunctionOrDirSymlink(path.join(cleanOut2, 'SHA256SUMS.txt'), dir);
    assert.throws(
      () => packRelease({ outDir: cleanOut2, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );

    // 6. Regular file placed at outDir or ancestor path -> ERR_RELEASE_NON_DIRECTORY
    const fileAtOut = path.join(dir, 'file-as-out');
    fs.writeFileSync(fileAtOut, 'nope', 'utf8');
    assert.throws(
      () => packRelease({ outDir: fileAtOut, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_NON_DIRECTORY/
    );
    assert.throws(
      () => packRelease({ outDir: path.join(fileAtOut, 'child'), includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_NON_DIRECTORY/
    );

    // 7. Directory placed at output file path -> ERR_RELEASE_NON_REGULAR_OR_MISSING
    const cleanOut3 = path.join(dir, 'clean-out-3');
    fs.mkdirSync(path.join(cleanOut3, tarballName), { recursive: true });
    assert.throws(
      () => packRelease({ outDir: cleanOut3, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_NON_REGULAR_OR_MISSING/
    );

    // 8. repoRoot itself is a symlink/junction, missing, or non-directory -> fail closed
    const repoLink = path.join(dir, 'repo-link');
    makeLiveJunctionOrDirSymlink(REPO_ROOT, repoLink);
    assert.throws(
      () => packRelease({ repoRoot: repoLink, outDir: path.join(dir, 'ok-out'), includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
    assert.throws(
      () => packRelease({ repoRoot: path.join(dir, 'missing-repo'), outDir: path.join(dir, 'ok-out'), includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_MISSING_DIR/
    );
    assert.throws(
      () => packRelease({ repoRoot: fileAtOut, outDir: path.join(dir, 'ok-out'), includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_NON_DIRECTORY/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('buildUserscript blocks symlink/NTFS junction escapes on outDir, ancestor dirs, output files, inputs, and sibling outputs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0137', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v343-us-sym-'));
  try {
    const outsideDir = path.join(dir, 'outside');
    const safeInputs = path.join(dir, 'inputs');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(safeInputs, { recursive: true });

    const manifestPath = path.join(safeInputs, 'manifest.json');
    const manifest = {
      pluginId: 'ko-thought-translator',
      version: '3.4.3',
      permissions: { net: { httpsHosts: ['translate.googleapis.com'] } },
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    const okBin = path.join(safeInputs, 'ok-bin.js');
    createFakeUserscriptExtenraBin(okBin, 'ok');
    const escapeBin = path.join(safeInputs, 'escape-bin.js');
    createFakeUserscriptExtenraBin(escapeBin, 'escape-sibling');
    const baseUrl = 'https://example.com/releases';

    // 1. outDir itself is a live junction/symlink
    const outLink = path.join(dir, 'us-out-link');
    makeLiveJunctionOrDirSymlink(outsideDir, outLink);
    assert.throws(
      () => buildUserscript({ manifestPath, outDir: outLink, updateBaseUrl: baseUrl, extenraBinPath: okBin }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
    assert.deepEqual(fs.readdirSync(outsideDir), []);

    // 2. Ancestor dir of outDir is a live junction/symlink
    const ancestorLink = path.join(dir, 'us-ancestor-link');
    makeLiveJunctionOrDirSymlink(outsideDir, ancestorLink);
    assert.throws(
      () => buildUserscript({ manifestPath, outDir: path.join(ancestorLink, 'sub'), updateBaseUrl: baseUrl, extenraBinPath: okBin }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
    assert.deepEqual(fs.readdirSync(outsideDir), []);

    // 3. outDir is a dangling junction/symlink
    const danglingOut = path.join(dir, 'us-dangling-out');
    makeDanglingJunctionOrDirSymlink(danglingOut, dir);
    assert.throws(
      () => buildUserscript({ manifestPath, outDir: danglingOut, updateBaseUrl: baseUrl, extenraBinPath: okBin }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );

    // 4. Pre-placed junction at output userscript/meta file inside clean outDir
    const preOut1 = path.join(dir, 'us-pre-1');
    fs.mkdirSync(preOut1, { recursive: true });
    makeLiveJunctionOrDirSymlink(outsideDir, path.join(preOut1, 'ko-thought-translator.user.js'));
    assert.throws(
      () => buildUserscript({ manifestPath, outDir: preOut1, updateBaseUrl: baseUrl, extenraBinPath: okBin }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );

    const preOut2 = path.join(dir, 'us-pre-2');
    fs.mkdirSync(preOut2, { recursive: true });
    makeDanglingJunctionOrDirSymlink(path.join(preOut2, 'ko-thought-translator.meta.js'), dir);
    assert.throws(
      () => buildUserscript({ manifestPath, outDir: preOut2, updateBaseUrl: baseUrl, extenraBinPath: okBin }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );

    // 5. Symlink/junction ancestor on manifestPath or extenraBinPath
    const inputsLink = path.join(dir, 'inputs-link');
    makeLiveJunctionOrDirSymlink(safeInputs, inputsLink);
    assert.throws(
      () =>
        buildUserscript({
          manifestPath: path.join(inputsLink, 'manifest.json'),
          outDir: path.join(dir, 'clean-out-a'),
          updateBaseUrl: baseUrl,
          extenraBinPath: okBin,
        }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );
    assert.throws(
      () =>
        buildUserscript({
          manifestPath,
          outDir: path.join(dir, 'clean-out-b'),
          updateBaseUrl: baseUrl,
          extenraBinPath: path.join(inputsLink, 'ok-bin.js'),
        }),
      /ERR_RELEASE_SYMLINK_FORBIDDEN/
    );

    // 6. Sibling-prefix path escape returned by bin (`out-evil` vs `out`) must be rejected
    assert.throws(
      () =>
        buildUserscript({
          manifestPath,
          outDir: path.join(dir, 'out'),
          updateBaseUrl: baseUrl,
          extenraBinPath: escapeBin,
        }),
      /ERR_RELEASE_PATH_OUTSIDE_OUT_DIR/
    );

    // 7. Non-file (directory) or symlink extenraBinPath and unsafe manifest/output filenames fail closed
    assert.throws(
      () =>
        buildUserscript({
          manifestPath,
          outDir: path.join(dir, 'clean-out-c'),
          updateBaseUrl: baseUrl,
          extenraBinPath: safeInputs,
        }),
      /ERR_EXTENRA_BIN_NOT_FOUND/
    );
    assert.throws(() => assertSafeLocalPath('   '), /ERR_RELEASE_UNSAFE_PATH/);
    assert.throws(() => assertSafeExistingDirectory(okBin), /ERR_RELEASE_NON_DIRECTORY/);
    assert.throws(() => readRegularFileNoSymlink(path.join(okBin, 'child.txt')), /ERR_RELEASE_NON_DIRECTORY/);
    assert.throws(() => readRegularFileNoSymlink(safeInputs), /ERR_RELEASE_NON_REGULAR_OR_MISSING/);
    for (const badName of ['', '../escape.js', 'sub/file.js', 'trailing.', 'trailing ', 'NUL', 'a:ads.js']) {
      assert.throws(() => assertSafeOutputFilePath(safeInputs, badName), /ERR_RELEASE_UNSAFE_PATH/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('packRelease and buildUserscript reject Windows UNC, mixed-slash UNC, device paths, drive-relative, reserved names, ADS, and NUL', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0138', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v343-unc-'));
  try {
    const safeOut = path.join(dir, 'safe-out');
    const manifestObj = {
      pluginId: 'ko-thought-translator',
      version: '3.4.3',
      permissions: { net: { httpsHosts: ['translate.googleapis.com'] } },
    };

    const uncAndDevicePaths = [
      '\\\\evil.example\\share\\out',
      '//evil.example/share/out',
      '\\/evil.example/share/out',
      '/\\evil.example\\share\\out',
      '\\\\.\\pipe\\evil',
      '\\\\.\\PhysicalDrive0',
      '\\\\?\\C:\\temp\\out',
      '//?/C:/temp/out',
      '//./pipe/evil',
      'file://evil.example/share/out',
      'C:relative-out',
      path.join(dir, 'NUL'),
      path.join(dir, 'CON.txt'),
      path.join(dir, 'COM1'),
      path.join(dir, 'LPT9', 'sub'),
      path.join(dir, 'out:ads'),
      path.join(dir, 'bad\0out'),
    ];

    for (const badPath of uncAndDevicePaths) {
      assert.throws(
        () => packRelease({ outDir: badPath, includeUserscript: false, verifyBundle: false }),
        /ERR_RELEASE_UNSAFE_PATH/,
        `packRelease(outDir) must reject: ${JSON.stringify(badPath)}`
      );
      assert.throws(
        () => packRelease({ repoRoot: badPath, outDir: safeOut, includeUserscript: false, verifyBundle: false }),
        /ERR_RELEASE_UNSAFE_PATH/,
        `packRelease(repoRoot) must reject: ${JSON.stringify(badPath)}`
      );
      assert.throws(
        () => buildUserscriptArgs({ outDir: badPath, manifestObj }),
        /ERR_RELEASE_UNSAFE_PATH/,
        `buildUserscriptArgs(outDir) must reject: ${JSON.stringify(badPath)}`
      );
      assert.throws(
        () => buildUserscriptArgs({ manifestPath: badPath, outDir: safeOut, manifestObj }),
        /ERR_RELEASE_UNSAFE_PATH/,
        `buildUserscriptArgs(manifestPath) must reject: ${JSON.stringify(badPath)}`
      );
      assert.throws(
        () => buildUserscript({ outDir: badPath, manifestPath: MANIFEST_PATH }),
        /ERR_RELEASE_UNSAFE_PATH/,
        `buildUserscript(outDir) must reject: ${JSON.stringify(badPath)}`
      );
      assert.throws(
        () => resolveExtenraBinPath(badPath),
        /ERR_RELEASE_UNSAFE_PATH/,
        `resolveExtenraBinPath must reject: ${JSON.stringify(badPath)}`
      );
    }

    // Also verify missing outDir in buildUserscript fails with ERR_MISSING_OUT_DIR
    assert.throws(() => buildUserscript({ outDir: '' }), /ERR_MISSING_OUT_DIR/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('buildDeterministicTarGz and packRelease pin GZIP header OS byte (0x03) and MTIME (0) for cross-OS determinism', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0139', () => {
  const gz = buildDeterministicTarGz([
    { name: 'pkg/hello.txt', content: 'deterministic-content' },
    { name: 'pkg/empty.txt', content: '' },
  ]);
  assert.ok(Buffer.isBuffer(gz) && gz.length > 10);
  assert.equal(gz[0], 0x1f);
  assert.equal(gz[1], 0x8b);
  assert.equal(gz.readUInt32LE(4), 0, 'GZIP MTIME bytes 4..7 must be pinned to 0');
  assert.equal(gz[9], 0x03, 'GZIP OS byte (offset 9) must be pinned to 0x03 (Unix) across Windows/Linux/macOS');

  const inflated = zlib.gunzipSync(gz);
  assert.ok(inflated.toString('utf8').includes('deterministic-content'));

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v343-gzip-os-'));
  try {
    const packed = packRelease({ outDir, includeUserscript: false, verifyBundle: false });
    const tarGzBuf = fs.readFileSync(packed.tarballPath);
    assert.equal(tarGzBuf[0], 0x1f);
    assert.equal(tarGzBuf[1], 0x8b);
    assert.equal(tarGzBuf.readUInt32LE(4), 0);
    assert.equal(tarGzBuf[9], 0x03);
    const extracted = zlib.gunzipSync(tarGzBuf);
    assert.ok(extracted.length > 1024);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}));
