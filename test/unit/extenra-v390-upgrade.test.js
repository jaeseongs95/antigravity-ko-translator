'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { validateAddonManifestContract, loadSourceAddonManifest } = require('../../host/addon-registry');
const { createHostCapabilityAdapter } = require('../../src/adapters/antigravity/host-capability-adapter');
const { buildUserscript } = require('../../scripts/build-userscript');
const { assertSafeLocalPath } = require('../../scripts/fs-safety');
const { WORKBENCH_UI_ENTRIES } = require('../../src/adapters/antigravity/dictionaries/workbench-ui');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v3.json');
const SIBLING_EXTENRA_ROOT = path.resolve(REPO_ROOT, '..', 'extenra');
const EXTENRA_AG_ADDON_PATH = path.join(SIBLING_EXTENRA_ROOT, 'packages', 'sdk', 'bin', 'ag-addon.js');
const EXTENRA_TEST_HOST_PATH = path.join(SIBLING_EXTENRA_ROOT, 'packages', 'sdk', 'src', 'test-host.js');
const EXTENRA_VALIDATOR_PATH = path.join(SIBLING_EXTENRA_ROOT, 'src', 'core', 'manifest-validator.js');
const EXTENRA_IGNORE_GUARD_PATH = path.join(SIBLING_EXTENRA_ROOT, 'src', 'runtime', 'renderer', 'ignore-guard.js');
const EXTENRA_PROFILE_PATH = path.join(SIBLING_EXTENRA_ROOT, 'src', 'profiles', 'antigravity.js');
const HAS_SIBLING_EXTENRA_V390 =
  fs.existsSync(EXTENRA_AG_ADDON_PATH) &&
  fs.existsSync(EXTENRA_TEST_HOST_PATH) &&
  fs.existsSync(EXTENRA_VALIDATOR_PATH) &&
  fs.existsSync(EXTENRA_IGNORE_GUARD_PATH) &&
  fs.existsSync(EXTENRA_PROFILE_PATH);

function makeMinimalV3Ctx(overrides = {}) {
  return {
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', displayName: 'Test', version: '3.6.0', trustLevel: 'trusted' },
    env: { surface: 'desktop', hostVersion: '3.9.0', capabilities: { hasLocalLoopback: true } },
    ui: {
      registerStatusItem: () => () => {},
      registerSettingsPage: () => () => {},
      registerCommand: () => () => {},
      openModal: () => ({ close() {} }),
      injectStyle: () => {},
      removeStyle: () => {},
    },
    storage: { get: async () => null, set: async () => {} },
    lifecycle: { onDispose: () => {} },
    ...overrides,
  };
}

test('host/addon-registry rejects Extenra v3.9.0 reserved settingsBridge filenames including port-allocations.json', () => {
  const base = loadSourceAddonManifest(MANIFEST_PATH);
  const reservedFiles = [
    'port-allocations.json',
    'remote-preferences.json',
    'host-preferences.json',
    'host-cli.json',
  ];
  for (const fileName of reservedFiles) {
    const res = validateAddonManifestContract(
      { ...base, settingsBridge: { fileName, maxBytes: 16384 } },
      null,
      { hostVersion: '5.0.0', checkFilesExist: false }
    );
    assert.equal(res.ok, false, `must reject reserved settingsBridge fileName: ${fileName}`);
    assert.equal(res.reason, 'ERR_INVALID_SETTINGS_BRIDGE');
  }
});

test('host-capability-adapter exposes Extenra ports facade safely across unavailable, partial, throwing, and Pure V3 contexts (legacy V2 wrapper rejected)', async () => {
  // 1. Unavailable on older host without ctx.net.resolvePort
  const noPorts = createHostCapabilityAdapter(makeMinimalV3Ctx());
  assert.equal(noPorts.ports.available, false);
  assert.equal((await noPorts.ports.resolvePort('ollama')).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
  assert.equal((await noPorts.ports.allocatePort('ollama')).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
  assert.equal((await noPorts.ports.releasePort('ollama')).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
  assert.equal((await noPorts.ports.releasePort(null)).released, false);
  assert.deepEqual((await noPorts.ports.listPorts()).ports, []);
  assert.equal((await noPorts.ports.listPorts()).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');

  // 2. Partial ctx.net (resolvePort only, missing optional methods) + throwing resolvePort
  const partial = createHostCapabilityAdapter(
    makeMinimalV3Ctx({
      net: {
        resolvePort: () => Promise.reject(new Error('resolve-boom')),
      },
    })
  );
  assert.equal(partial.ports.available, true);
  assert.equal((await partial.ports.resolvePort(' local-llm ')).reason, 'ERR_PORT_RESOLVE_FAILED');
  assert.equal((await partial.ports.allocatePort('local-llm')).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
  assert.equal((await partial.ports.releasePort('local-llm')).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
  assert.equal((await partial.ports.listPorts()).reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');

  // 3. Throwing allocatePort / releasePort / listPorts fail closed
  const throwing = createHostCapabilityAdapter(
    makeMinimalV3Ctx({
      net: {
        resolvePort: async (t) => ({ ok: true, target: t, host: '127.0.0.1', port: 49152, reason: null }),
        allocatePort: () => Promise.reject(new Error('alloc-boom')),
        releasePort: () => Promise.reject(new Error('rel-boom')),
        listPorts: () => Promise.reject(new Error('list-boom')),
      },
    })
  );
  assert.equal((await throwing.ports.resolvePort(' local-llm ')).port, 49152);
  assert.equal((await throwing.ports.allocatePort('local-llm', { forceRotate: true })).reason, 'ERR_PORT_ALLOCATE_FAILED');
  assert.equal((await throwing.ports.releasePort('local-llm')).reason, 'ERR_PORT_RELEASE_FAILED');
  assert.equal((await throwing.ports.listPorts()).reason, 'ERR_PORT_LIST_FAILED');

  // 4. Pure V3 forwards whitelisted options and trims targets; legacy V2 wrapper fails closed in v5.0.0
  const calls = [];
  const portsV3Ctx = makeMinimalV3Ctx({
    net: {
      resolvePort: async (target) => {
        calls.push(['resolve', target]);
        return { ok: true, target, host: '127.0.0.1', port: 49200, reason: null };
      },
      allocatePort: async (target, opts) => {
        calls.push(['allocate', target, opts]);
        return { ok: true, target, host: '127.0.0.1', port: 49201, reason: null };
      },
      releasePort: async (target) => {
        calls.push(['release', target]);
        return { ok: true, target, released: true, reason: null };
      },
      listPorts: async () => {
        calls.push(['list']);
        return { ok: true, ports: [{ ok: true, target: 'local-llm', port: 49201, reason: null }], reason: null };
      },
    },
  });
  const pureV3Ports = createHostCapabilityAdapter(portsV3Ctx);
  assert.equal(pureV3Ports.ports.available, true);
  assert.equal((await pureV3Ports.ports.resolvePort(' local-llm ')).port, 49200);
  assert.equal((await pureV3Ports.ports.allocatePort('local-llm', { forceRotate: 1, extraUnsafe: true })).port, 49201);
  assert.equal((await pureV3Ports.ports.releasePort('local-llm')).released, true);
  assert.equal((await pureV3Ports.ports.listPorts()).ports.length, 1);
  assert.deepEqual(calls[1], ['allocate', 'local-llm', { forceRotate: true }]);
  assert.equal(
    createHostCapabilityAdapter({ hostProfileId: 'antigravity-desktop', v3: portsV3Ctx }),
    null,
    'v5.0.0 must reject legacy V2 wrapper handles fail-closed'
  );
});

test('workbench-ui dictionary localizes conversation history loading indicator strings', () => {
  const dict = new Map(WORKBENCH_UI_ENTRIES);
  assert.equal(dict.get('Loading older messages...'), '이전 메시지 불러오는 중...');
  assert.equal(dict.get('Loading older messages…'), '이전 메시지 불러오는 중...');
});

test(
  'Real Extenra v3.9.3 E2E: manifest validation, @extenra/sdk scanUnsafeSinksAst (0 violations), conversation-view isolation guard, fs-safety parity, and createTestHost dynamic port allocation parity',
  { skip: HAS_SIBLING_EXTENRA_V390 || process.env.CI === 'true' ? false : 'Sibling Extenra v3.9.3 repo not present locally' },
  async () => {
    const { scanUnsafeSinksAst } = require(EXTENRA_AG_ADDON_PATH);
    const { createTestHost } = require(EXTENRA_TEST_HOST_PATH);
    const { validateAddonManifest } = require(EXTENRA_VALIDATOR_PATH);
    const { isInsideSelectorList, matchesDomSelector } = require(EXTENRA_IGNORE_GUARD_PATH);
    const { ANTIGRAVITY_HOST_PROFILE } = require(EXTENRA_PROFILE_PATH);

    // 1. Live manifest passes Extenra v5.0.0 manifest validator with hostVersion 5.0.0 and rejects 4.1.0
    const manifest = loadSourceAddonManifest(MANIFEST_PATH);
    const tooOldRes = validateAddonManifest(manifest, {
      hostVersion: '4.1.0',
      hostProfileId: 'antigravity-desktop',
      checkFilesExist: false,
    });
    assert.equal(tooOldRes.ok, false, 'Extenra v4.1.0 must fail minHostVersion 5.0.0 check');
    assert.equal(tooOldRes.reason, 'ERR_INCOMPATIBLE_HOST_VERSION');

    const valRes = validateAddonManifest(manifest, {
      hostVersion: '5.0.0',
      hostProfileId: 'antigravity-desktop',
      checkFilesExist: false,
    });
    assert.equal(valRes.ok, true, `Extenra v5.0.0 manifest validation failed: ${JSON.stringify(valRes)}`);

    // 1a. Extenra v3.9.3 conversation-view exclusion guard (suffix selector $= and ancestor isolation)
    const convSelectors = ANTIGRAVITY_HOST_PROFILE.uiAnchors && ANTIGRAVITY_HOST_PROFILE.uiAnchors['conversation-view'];
    assert.ok(Array.isArray(convSelectors) && convSelectors.length > 0, 'Extenra v3.9.3 profile must expose uiAnchors[conversation-view]');
    const convContainer = {
      nodeType: 1,
      tagName: 'DIV',
      getAttribute: (name) => (name === 'data-testid' ? 'agent-tab-conversation' : null),
      parentElement: null,
    };
    const loadingMsgNode = {
      nodeType: 1,
      tagName: 'SPAN',
      getAttribute: () => null,
      parentElement: convContainer,
    };
    assert.equal(matchesDomSelector(convContainer, '[data-testid$="-tab-conversation"]'), true);
    assert.equal(isInsideSelectorList(loadingMsgNode, convSelectors), true);

    // 1b. Extenra v3.9.3 fs-safety parity: UNC, mixed-slash UNC, drive-relative, and reserved device names fail closed
    assert.throws(
      () => assertSafeLocalPath('\\\\server\\share\\file.js', { label: 'v392-unc' }),
      /ERR_RELEASE_UNSAFE_PATH:v392-unc:unc_or_device/
    );
    assert.throws(
      () => assertSafeLocalPath('\\/server/share/file.js', { label: 'v392-mixed-unc' }),
      /ERR_RELEASE_UNSAFE_PATH:v392-mixed-unc:unc_or_device/
    );
    assert.throws(
      () => assertSafeLocalPath('C:relative\\file.js', { label: 'v392-drive-rel' }),
      /ERR_RELEASE_UNSAFE_PATH:v392-drive-rel:drive_relative/
    );
    assert.throws(
      () => assertSafeLocalPath(path.join(REPO_ROOT, 'CON .txt'), { label: 'v392-reserved' }),
      /ERR_RELEASE_UNSAFE_PATH:v392-reserved:/
    );

    // 2. Extenra v3.9.3 AST static analysis reports 0 violations on dist/renderer.js and built userscript
    const distCode = fs.readFileSync(path.join(REPO_ROOT, 'dist', 'renderer.js'), 'utf8');
    const distAst = scanUnsafeSinksAst(distCode, 'dist/renderer.js');
    assert.equal(distAst.ok, true, `Extenra v3.9.3 AST violations in dist/renderer.js: ${JSON.stringify(distAst.violations)}`);
    assert.deepEqual(distAst.violations, []);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v393-e2e-'));
    try {
      const built = buildUserscript({ outDir: tmpDir });
      const userCode = fs.readFileSync(built.userscriptPath, 'utf8');
      const userAst = scanUnsafeSinksAst(userCode, 'ko-thought-translator.user.js');
      assert.equal(userAst.ok, true, `Extenra v3.9.3 AST violations in userscript: ${JSON.stringify(userAst.violations)}`);
      assert.deepEqual(userAst.violations, []);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 3. Real Extenra v3.9.3 createTestHost({ initialPortAllocations }) parity across Desktop & Remote Web
    const namedTargetManifest = {
      ...manifest,
      permissions: {
        ...manifest.permissions,
        net: {
          ...manifest.permissions.net,
          localLoopback: [11434, 'ko-companion'],
        },
      },
    };

    const desktopHost = createTestHost({
      surface: 'desktop',
      hostVersion: '5.0.0',
      initialPortAllocations: {
        'ko-thought-translator': { 'ko-companion': 49321 },
      },
    });
    let desktopAdapted = null;
    await desktopHost.mountPlugin(namedTargetManifest, (ctx) => {
      desktopAdapted = createHostCapabilityAdapter(ctx);
    });
    try {
      assert.equal(desktopAdapted.ports.available, true);
      const resolved = await desktopAdapted.ports.resolvePort('ko-companion');
      assert.equal(resolved.ok, true);
      assert.equal(resolved.port, 49321);
      assert.equal(resolved.origin, 'http://127.0.0.1:49321');
      assert.equal(Object.isFrozen(resolved), true, 'Extenra v3.9.3 port results must be frozen');
      assert.equal(Object.prototype.hasOwnProperty.call(resolved, 'leaseToken'), false, 'leaseToken must never be exposed to renderer');

      const listed = await desktopAdapted.ports.listPorts();
      assert.equal(listed.ok, true);
      assert.equal(Object.isFrozen(listed), true);
      assert.equal(Object.isFrozen(listed.ports), true);
      assert.equal(listed.ports.length, 1);

      const rotated = await desktopAdapted.ports.allocatePort('ko-companion', { forceRotate: true });
      assert.equal(rotated.ok, true);
      assert.notEqual(rotated.port, 49321);

      const released = await desktopAdapted.ports.releasePort('ko-companion');
      assert.equal(released.ok, true);
      assert.equal(released.released, true);
    } finally {
      if (typeof desktopHost.unmountAll === 'function') desktopHost.unmountAll();
    }

    const remoteHost = createTestHost({
      surface: 'remote-web',
      hostVersion: '5.0.0',
      remoteBridgeConnected: true,
      initialPortAllocations: {
        'ko-thought-translator': { 'ko-companion': 49322 },
      },
    });
    let remoteAdapted = null;
    await remoteHost.mountPlugin(namedTargetManifest, (ctx) => {
      remoteAdapted = createHostCapabilityAdapter(ctx);
    });
    try {
      assert.equal(remoteAdapted.ports.available, true);
      const resolved = await remoteAdapted.ports.resolvePort('ko-companion');
      assert.equal(resolved.ok, true);
      assert.equal(resolved.port, 49322);
      assert.equal(Object.isFrozen(resolved), true);

      const remoteListed = await remoteAdapted.ports.listPorts();
      assert.equal(remoteListed.ok, true);
      assert.equal(Object.isFrozen(remoteListed.ports), true);
      assert.equal(remoteListed.ports.length, 1);

      // Remote Web mutations remain strictly blocked (Desktop-only)
      const mutBlocked = await remoteAdapted.ports.allocatePort('ko-companion');
      assert.equal(mutBlocked.ok, false);
      assert.equal(mutBlocked.reason, 'ERR_PORT_MUTATION_DESKTOP_ONLY');
    } finally {
      if (typeof remoteHost.unmountAll === 'function') remoteHost.unmountAll();
    }
  }
);
