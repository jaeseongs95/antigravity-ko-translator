'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { Window } = require('happy-dom');

const { packRelease, STATIC_ROOT_FILES } = require('../../scripts/pack-release');
const { buildUserscriptArgs, buildUserscript } = require('../../scripts/build-userscript');
const { assertSafeLocalPath, readRegularFileInsideDir } = require('../../scripts/fs-safety');
const {
  formatUpdateErrorMessage,
  summarizePluginUpdateInfo,
  createQuickSettingsUi,
  MODAL_CSS,
} = require('../../src/adapters/antigravity/quick-settings-ui');
const { createHostCapabilityAdapter } = require('../../src/adapters/antigravity/host-capability-adapter');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v3.json');
const SIBLING_EXTENRA_ROOT = path.resolve(REPO_ROOT, '..', 'extenra');
const EXTENRA_AG_ADDON_PATH = path.join(SIBLING_EXTENRA_ROOT, 'packages', 'sdk', 'bin', 'ag-addon.js');
const EXTENRA_UPDATE_MANAGER_PATH = path.join(SIBLING_EXTENRA_ROOT, 'src', 'runtime', 'main', 'update-manager.js');
const HAS_SIBLING_EXTENRA_V383 =
  fs.existsSync(EXTENRA_AG_ADDON_PATH) && fs.existsSync(EXTENRA_UPDATE_MANAGER_PATH);

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createFakeUserscriptBin(binPath) {
  fs.writeFileSync(
    binPath,
    [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      'const args = process.argv.slice(2);',
      "const outDir = args[args.indexOf('--out-dir') + 1];",
      "const baseUrl = args[args.indexOf('--update-base-url') + 1];",
      "const manifestPath = args[args.indexOf('--manifest') + 1];",
      "const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));",
      'const header = [',
      "  '// ==UserScript==',",
      "  `// @version      ${manifest.version}`,",
      "  '// @grant        GM_xmlhttpRequest',",
      "  '// @connect      translate.googleapis.com',",
      "  `// @updateURL    ${baseUrl}/${manifest.pluginId}.meta.js`,",
      "  `// @downloadURL  ${baseUrl}/${manifest.pluginId}.user.js`,",
      "  '// ==/UserScript==',",
      "].join('\\n');",
      'const metaPath = path.join(outDir, `${manifest.pluginId}.meta.js`);',
      'const userscriptPath = path.join(outDir, `${manifest.pluginId}.user.js`);',
      "fs.writeFileSync(metaPath, header, 'utf8');",
      "fs.writeFileSync(userscriptPath, header + '\\nconsole.log(1);\\n', 'utf8');",
      'console.log(JSON.stringify({ ok: true, astViolations: 0, metaPath, userscriptPath }));',
    ].join('\n') + '\n',
    'utf8'
  );
}

test('buildUserscript and packRelease block hardlinks (nlink > 1) and never overwrite outside target files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v350-hardlink-'));
  try {
    const outsideFile = path.join(dir, 'outside-secret.txt');
    const sentinel = 'ORIGINAL-OUTSIDE-CONTENT-MUST-NOT-CHANGE';
    fs.writeFileSync(outsideFile, sentinel, 'utf8');

    const safeInputs = path.join(dir, 'inputs');
    fs.mkdirSync(safeInputs, { recursive: true });
    const manifestPath = path.join(safeInputs, 'manifest.json');
    const manifest = {
      pluginId: 'ko-thought-translator',
      version: '3.5.0',
      permissions: { net: { httpsHosts: ['translate.googleapis.com'] } },
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    const okBin = path.join(safeInputs, 'ok-bin.js');
    createFakeUserscriptBin(okBin);

    // 1. Hardlink at .user.js inside outDir -> must fail closed and leave outsideFile untouched
    const outDir1 = path.join(dir, 'out-user-hardlink');
    fs.mkdirSync(outDir1, { recursive: true });
    fs.linkSync(outsideFile, path.join(outDir1, 'ko-thought-translator.user.js'));
    assert.throws(
      () =>
        buildUserscript({
          manifestPath,
          outDir: outDir1,
          updateBaseUrl: 'https://example.com/releases',
          extenraBinPath: okBin,
        }),
      /ERR_RELEASE_HARDLINK_FORBIDDEN/
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), sentinel, 'outside file must never be overwritten via user.js hardlink');

    // 2. Hardlink at .meta.js inside outDir -> must fail closed
    const outDir2 = path.join(dir, 'out-meta-hardlink');
    fs.mkdirSync(outDir2, { recursive: true });
    fs.linkSync(outsideFile, path.join(outDir2, 'ko-thought-translator.meta.js'));
    assert.throws(
      () =>
        buildUserscript({
          manifestPath,
          outDir: outDir2,
          updateBaseUrl: 'https://example.com/releases',
          extenraBinPath: okBin,
        }),
      /ERR_RELEASE_HARDLINK_FORBIDDEN/
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), sentinel, 'outside file must never be overwritten via meta.js hardlink');

    // 3. Hardlink at SHA256SUMS.txt or tarball inside packRelease outDir -> must fail closed
    const outDir3 = path.join(dir, 'out-pack-hardlink');
    fs.mkdirSync(outDir3, { recursive: true });
    fs.linkSync(outsideFile, path.join(outDir3, 'SHA256SUMS.txt'));
    assert.throws(
      () => packRelease({ outDir: outDir3, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_HARDLINK_FORBIDDEN/
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), sentinel, 'outside file must never be overwritten via SHA256SUMS hardlink');
    // 4. Staged output file hardlink inside readRegularFileInsideDir(rejectHardlinks: true) -> must fail closed
    const stageLink = path.join(dir, 'staged-hardlink.js');
    fs.linkSync(outsideFile, stageLink);
    assert.throws(
      () => readRegularFileInsideDir(dir, stageLink, { label: 'userscriptPath', rejectHardlinks: true }),
      /ERR_RELEASE_HARDLINK_FORBIDDEN/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('assertSafeLocalPath blocks Windows trailing dot/space segments, space-padded reserved device names, and UNC resolved roots', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v350-winpath-'));
  try {
    const manifestObj = {
      pluginId: 'ko-thought-translator',
      version: '3.5.0',
      permissions: { net: { httpsHosts: ['translate.googleapis.com'] } },
    };

    const unsafeVectors = [
      path.join(dir, 'CON '),
      path.join(dir, 'NUL '),
      path.join(dir, 'COM1 '),
      path.join(dir, 'AUX .txt'),
      path.join(dir, 'LPT2   .log'),
      path.join(dir, 'real-junc.'),
      path.join(dir, 'trailing-space '),
      path.join(dir, 'nested.', 'out'),
      path.join(dir, 'nested ', 'out'),
    ];

    for (const badPath of unsafeVectors) {
      assert.throws(
        () => assertSafeLocalPath(badPath, { label: 'outDir' }),
        /ERR_RELEASE_UNSAFE_PATH/,
        `assertSafeLocalPath must reject: ${JSON.stringify(badPath)}`
      );
      assert.throws(
        () => packRelease({ outDir: badPath, includeUserscript: false, verifyBundle: false }),
        /ERR_RELEASE_UNSAFE_PATH/,
        `packRelease must reject: ${JSON.stringify(badPath)}`
      );
      assert.throws(
        () => buildUserscriptArgs({ outDir: badPath, manifestObj }),
        /ERR_RELEASE_UNSAFE_PATH/,
        `buildUserscriptArgs must reject: ${JSON.stringify(badPath)}`
      );
    }

    // Post-resolve UNC root defense-in-depth (e.g., when process.cwd() is a Windows UNC share)
    assert.throws(
      () => assertSafeLocalPath('relative-out', { label: 'outDir', resolveFn: () => '\\\\unc-cwd\\share\\relative-out' }),
      /ERR_RELEASE_UNSAFE_PATH:outDir:unc_root/
    );
    assert.throws(
      () => assertSafeLocalPath('relative-out', { label: 'outDir', resolveFn: () => '//unc-cwd/share/relative-out' }),
      /ERR_RELEASE_UNSAFE_PATH:outDir:unc_root/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('packRelease normalizes CRLF text files to LF so Windows CRLF and clean LF checkouts yield bit-identical tar.gz', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v350-crlf-repro-'));
  try {
    const repoLf = path.join(dir, 'repo-lf');
    const repoCrlf = path.join(dir, 'repo-crlf');
    const outLf = path.join(dir, 'out-lf');
    const outCrlf = path.join(dir, 'out-crlf');

    const populateRepo = (targetRepo, lineEnding) => {
      fs.mkdirSync(path.join(targetRepo, 'dist'), { recursive: true });
      fs.mkdirSync(path.join(targetRepo, 'host'), { recursive: true });
      fs.mkdirSync(path.join(targetRepo, 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(targetRepo, 'skills', 'ko-thought-translator'), { recursive: true });
      fs.mkdirSync(path.join(targetRepo, 'src'), { recursive: true });

      for (const fileName of STATIC_ROOT_FILES) {
        const raw = fs.readFileSync(path.join(REPO_ROOT, fileName), 'utf8').replace(/\r\n/g, '\n');
        fs.writeFileSync(path.join(targetRepo, fileName), raw.replace(/\n/g, lineEnding), 'utf8');
      }
      const distSrc = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'renderer.js'), 'utf8').replace(/\r\n/g, '\n');
      fs.writeFileSync(path.join(targetRepo, 'dist', 'renderer.js'), distSrc.replace(/\n/g, lineEnding), 'utf8');
      fs.writeFileSync(path.join(targetRepo, 'host', 'cli.js'), `'use strict';${lineEnding}module.exports = {};${lineEnding}`, 'utf8');
      fs.writeFileSync(path.join(targetRepo, 'scripts', 'build.js'), `'use strict';${lineEnding}module.exports = {};${lineEnding}`, 'utf8');
      fs.writeFileSync(path.join(targetRepo, 'src', 'index.js'), `'use strict';${lineEnding}module.exports = {};${lineEnding}`, 'utf8');
      fs.writeFileSync(
        path.join(targetRepo, 'skills', 'ko-thought-translator', 'SKILL.md'),
        `# Skill${lineEnding}${lineEnding}Body line.${lineEnding}`,
        'utf8'
      );
    };

    populateRepo(repoLf, '\n');
    populateRepo(repoCrlf, '\r\n');

    const resLf = packRelease({ repoRoot: repoLf, outDir: outLf, includeUserscript: false, verifyBundle: false });
    const resCrlf = packRelease({ repoRoot: repoCrlf, outDir: outCrlf, includeUserscript: false, verifyBundle: false });

    assert.equal(resCrlf.tarballSha256, resLf.tarballSha256, 'CRLF and LF trees must produce bit-identical .tar.gz');
    assert.equal(resCrlf.checksumSha256, resLf.checksumSha256, 'SHA256SUMS.txt must be identical across CRLF/LF checkouts');

    const tarRaw = zlib.gunzipSync(fs.readFileSync(resCrlf.tarballPath)).toString('utf8');
    assert.equal(tarRaw.includes('\r\n'), false, 'packed text entries must be normalized to LF');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Extenra v3.8.3 UI & update contract: new error codes, trusted host-approval warn UX, and responsive --ag-overlay-max-height CSS', async () => {
  // 1. All Extenra v3.8.2/v3.8.3 update reason codes have dedicated Korean guidance (never raw fallback)
  const v383Codes = [
    ['ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL', /Extenra 설정/],
    ['ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER', /권한|호환성/],
    ['ERR_UPDATE_USER_GESTURE_REQUIRED', /사용자 동작|클릭/],
    ['ERR_UPDATE_REQUEST_RATE_LIMITED', /잠시|30초/],
    ['ERR_AUTO_UPDATE_DISABLED_BY_POLICY', /자동 업데이트 정책/],
    ['ERR_SELF_UPDATE_POLICY_DISABLED', /자동 업데이트 정책/],
    ['ERR_ASSET_CHECKSUM_MISSING', /체크섬|SHA256SUMS/],
    ['ERR_UPDATE_PLUGIN_ID_MISMATCH', /플러그인 ID/],
  ];
  for (const [code, expectedRe] of v383Codes) {
    const msg = formatUpdateErrorMessage(code);
    assert.equal(msg.startsWith('업데이트 실패 ('), false, `${code} must not fall back to generic error text`);
    assert.match(msg, expectedRe, `${code} message mismatch: ${msg}`);
  }

  // 2. summarizePluginUpdateInfo surfaces requiresHostApproval as warn
  const hostApprovalSummary = summarizePluginUpdateInfo(
    { ok: false, requiresHostApproval: true, latestVersion: '3.6.0', reason: 'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL' },
    '3.5.0'
  );
  assert.equal(hostApprovalSummary.kind, 'warn');
  assert.equal(hostApprovalSummary.showApply, false);

  // 3. MODAL_CSS integrates Extenra v3.8.0+ mobile responsive --ag-overlay-max-height & safe-area-inset-bottom
  assert.equal(typeof MODAL_CSS, 'string');
  assert.match(MODAL_CSS, /--ag-overlay-max-height/);
  assert.match(MODAL_CSS, /safe-area-inset-bottom/);

  // 4. Quick Settings modal handles ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL with warn guidance (not red error)
  const happyWin = new Window();
  try {
    const doc = happyWin.document;
    const v3Ctx = {
      apiVersion: 3,
      meta: { pluginId: 'ko-thought-translator', displayName: 'Test', version: '3.5.0', trustLevel: 'trusted' },
      env: { surface: 'desktop', hostVersion: '3.8.3', capabilities: {} },
      ui: {
        registerStatusItem: () => () => {},
        registerSettingsPage: () => () => {},
        registerCommand: () => () => {},
        openModal: ({ onClose } = {}) => {
          const bodyEl = doc.createElement('div');
          doc.body.appendChild(bodyEl);
          return {
            bodyEl,
            close() {
              if (bodyEl.parentNode) bodyEl.parentNode.removeChild(bodyEl);
              if (typeof onClose === 'function') onClose();
            },
          };
        },
        injectStyle: () => {},
        removeStyle: () => {},
      },
      storage: { get: async () => null, set: async () => {} },
      lifecycle: { onDispose: () => {} },
      updates: {
        getStatus: async () => ({
          ok: true,
          supported: true,
          currentVersion: '3.5.0',
          latestVersion: '3.6.0',
          updateAvailable: true,
        }),
        check: async () => ({
          ok: true,
          supported: true,
          currentVersion: '3.5.0',
          latestVersion: '3.6.0',
          updateAvailable: true,
        }),
        requestUpdate: async () => ({
          ok: false,
          supported: true,
          applied: false,
          requiresHostApproval: true,
          pluginId: 'ko-thought-translator',
          reason: 'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL',
        }),
        onStatusChange: () => () => {},
      },
    };

    const ui = createQuickSettingsUi({
      win: happyWin,
      doc,
      translator: {
        getStatus: () => ({
          version: '3.5.0',
          enabled: true,
          translateStaticUi: true,
          translateThinking: true,
          showThinking: true,
          provider: 'google-translate',
          cacheSize: 0,
          lastError: null,
        }),
        getConfigSnapshot: () => ({
          version: '3.5.0',
          enabled: true,
          translateStaticUi: true,
          translateThinking: true,
          showThinking: true,
          provider: 'google-translate',
          llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 15000, allowRemoteHttps: false },
          cloudApiConfig: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 15000 },
          customProviders: [],
          failClosed: false,
          settingsMissing: false,
          canSaveSettings: true,
        }),
        saveSettings: async () => ({ ok: true }),
        retranslateNow: () => {},
        subscribeStatus: () => () => {},
      },
      hostCapability: createHostCapabilityAdapter(v3Ctx),
    });
    ui.openModal();
    await flushMicrotasks();

    const root = ui.getOpenModalRoot();
    const statusEl = root.querySelector('[data-testid="ko-qs-update-status"]');
    const applyBtn = root.querySelector('[data-testid="ko-qs-update-apply"]');
    assert.equal(applyBtn.hidden, false);

    applyBtn.click();
    await flushMicrotasks();
    assert.equal(statusEl.getAttribute('data-kind'), 'warn');
    assert.match(statusEl.textContent, /Extenra 설정/);
    assert.equal(applyBtn.hidden, true);
    ui.dispose();
  } finally {
    happyWin.close();
  }
});

test(
  'Real Extenra v3.8.3 E2E: @extenra/sdk scanUnsafeSinksAst reports 0 violations on dist/renderer.js & userscript and update-manager enforces trusted host approval',
  { skip: HAS_SIBLING_EXTENRA_V383 || process.env.CI === 'true' ? false : 'Sibling Extenra v3.8.3 repo not present locally' },
  async () => {
    const { scanUnsafeSinksAst } = require(EXTENRA_AG_ADDON_PATH);
    const { createUpdateManager } = require(EXTENRA_UPDATE_MANAGER_PATH);

    // 1. Real Extenra v3.8.3 AST static analysis against dist/renderer.js
    const distCode = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'renderer.js'), 'utf8');
    const distAst = scanUnsafeSinksAst(distCode, 'dist/renderer.js');
    assert.equal(distAst.ok, true, `Extenra v3.8.3 AST violations in dist/renderer.js: ${JSON.stringify(distAst.violations)}`);
    assert.deepEqual(distAst.violations, []);

    // 2. Real Extenra v3.8.3 AST static analysis against freshly built userscript
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v383-ast-'));
    try {
      const built = buildUserscript({ outDir: tmpDir });
      const userCode = fs.readFileSync(built.userscriptPath, 'utf8');
      const userAst = scanUnsafeSinksAst(userCode, 'ko-thought-translator.user.js');
      assert.equal(userAst.ok, true, `Extenra v3.8.3 AST violations in userscript: ${JSON.stringify(userAst.violations)}`);
      assert.deepEqual(userAst.violations, []);

      // 3. Real Extenra v3.8.3 update-manager trusted self-update contract
      const addonsDir = path.join(tmpDir, 'addons.d');
      const hostDataDir = path.join(tmpDir, 'host-data');
      fs.mkdirSync(addonsDir, { recursive: true });
      fs.mkdirSync(hostDataDir, { recursive: true });
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      fs.writeFileSync(path.join(addonsDir, 'ko-thought-translator.json'), JSON.stringify(manifest, null, 2), 'utf8');
      fs.writeFileSync(
        path.join(hostDataDir, 'trusted-sources.json'),
        JSON.stringify({
          schemaVersion: 1,
          autoUpdate: { enabled: true, autoApplyRestrictedPlugins: false },
          allowedOwners: ['jaeseongs95'],
          allowedRepos: ['jaeseongs95/antigravity-ko-translator'],
        }),
        'utf8'
      );

      const mgr = createUpdateManager({
        hostVersion: '3.8.3',
        hostDataDir,
        addonsDir,
        pluginsRootDir: path.join(tmpDir, 'plugins'),
        disableScheduler: true,
      });
      try {
        const res = await mgr.requestPluginSelfUpdate('ko-thought-translator');
        assert.equal(res.ok, false);
        assert.equal(res.requiresHostApproval, true);
        assert.equal(res.reason, 'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL');
      } finally {
        mgr.dispose();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
);
