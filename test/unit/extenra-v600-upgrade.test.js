'use strict';

/**
 * Extenra v6.0.1 / AddonManifest.v4 Major Upgrade, Zero-Dep SSRF Validator,
 * Secret Redactor Hardening, Deep-Freeze Enum Parity, and Real SDK E2E Suite (v6.0.0).
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('INT');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Window } = require('happy-dom');

const { loadSourceAddonManifest, validateAddonManifestContract, readRegisteredManifest } = require('../../host/addon-registry');
const hostEnums = require('../../host/enums');
const coreEnums = require('../../src/core/enums');
const {
  redactSensitiveText,
  sanitizeErrorLocal,
  isAllowedDiagnosticCode,
  hasDangerousProtoKey,
  DIAGNOSTIC_CATEGORY_RULES,
  API_KEY_PREFIXES,
} = require('../../src/core/secret-redactor');
const {
  isForbiddenIp,
  isForbiddenInternalHostname,
  isCanonicalLoopbackHost,
  isForbiddenIpv4Uint32,
  parseIpv6Groups,
  validateTranslationEndpointUrl,
} = require('../../src/adapters/translators/endpoint-validator');
const { WORKBENCH_UI_ENTRIES } = require('../../src/adapters/antigravity/dictionaries/workbench-ui');
const {
  formatErrorMessage,
  formatUpdateErrorMessage,
  createQuickSettingsUi,
} = require('../../src/adapters/antigravity/quick-settings-ui');
const {
  PLUGIN_VERSION,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_TAB_ID,
  createKoTranslator,
  createHostCapabilityAdapter,
  setup,
} = require('../../src/index');
const { buildBundle, computeModularBundleSha256, snapshotModularBundle } = require('../../scripts/build');
const { isAllowedSystemAliasSymlinkSync } = require('../../scripts/fs-safety');
const {
  DEFAULT_HOST_LIB_URL,
  DEFAULT_HOST_LIB_SHA256,
  assertSafeHostLibUrl,
  assertSafeHostLibSha256,
  buildUserscriptArgs,
  verifyUserscriptMetadata,
  buildUserscript,
} = require('../../scripts/build-userscript');
const {
  COMMON_HYGIENE_RULES,
  RELEASE_NOTE_ONLY_RULES,
  PR_ONLY_RULES,
  INTERNAL_DISCLOSURE_RULES,
} = require('../../scripts/check-public-text-hygiene');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v4.json');
const CI_WORKFLOW_PATH = path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
const EXTENRA_V610_SHA = '3449efd94fbc5254d774ec5e8c118b2b2bc58f83';

function resolveExtenraRoot() {
  const dir = path.resolve(REPO_ROOT, '..', 'extenra');
  return fs.existsSync(path.join(dir, 'packages', 'sdk', 'src', 'test-host.js')) &&
    fs.existsSync(path.join(dir, 'packages', 'sdk', 'bin', 'ag-addon.js')) &&
    fs.existsSync(path.join(dir, 'src', 'core', 'manifest-validator.js'))
    ? dir
    : null;
}

function assertDeeplyFrozen(value, label, seen = new Set()) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return;
  if (seen.has(value)) return;
  seen.add(value);
  assert.equal(Object.isFrozen(value), true, `${label} must be frozen`);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertDeeplyFrozen(value[i], `${label}[${i}]`, seen);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    assertDeeplyFrozen(value[key], `${label}.${key}`, seen);
  }
}

// ============================================================================
// TC-V600-01: AddonManifest.v4 contract, Merkle integrity, forbidden IDs, zero deps
// ============================================================================
test('TC-V600-01: AddonManifest.v4 enforces native CJS bundle, Merkle integrity, forbidden host IDs, data/ isolation, and zero runtime deps', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0070', () => {
  assert.equal(PLUGIN_VERSION, '6.1.0');
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '6.1.0');
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0, 'v6.1.0 must have zero runtime dependencies');
  assert.equal(Boolean(pkg.devDependencies && pkg.devDependencies.esbuild), false, 'esbuild must be removed');

  const manifest = loadSourceAddonManifest(MANIFEST_PATH);
  assert.equal(manifest.schemaVersion, 4);
  assert.equal(manifest.apiVersion, 3);
  assert.equal(manifest.compatibility.minHostVersion, '6.1.0');
  assert.deepEqual(manifest.entry.rendererBundle, { rootDir: 'src', entryFile: 'index.js', format: 'cjs' });
  assert.match(manifest.integrity.rendererBundleSha256, /^[a-f0-9]{64}$/);

  // Legacy v3 rendererScript and legacy integrity.rendererSha256 must fail closed
  assert.equal(
    validateAddonManifestContract({ ...manifest, entry: { rendererScript: 'dist/renderer.js' } }, null, {
      hostVersion: '6.1.0',
      checkFilesExist: false,
    }).reason,
    'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION'
  );
  assert.equal(
    validateAddonManifestContract(
      { ...manifest, integrity: { rendererSha256: 'a'.repeat(64) } },
      null,
      { hostVersion: '6.1.0', checkFilesExist: false }
    ).reason,
    'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION'
  );
  assert.equal(
    validateAddonManifestContract(
      { ...manifest, integrity: { rendererBundleSha256: 'not-hex' } },
      null,
      { hostVersion: '6.1.0', checkFilesExist: false }
    ).reason,
    'ERR_MANIFEST_SCHEMA_INVALID'
  );

  // Reserved host / host.* pluginId rejected with ERR_FORBIDDEN_PLUGIN_ID
  for (const badId of ['host', 'host.statusbar', 'host.core']) {
    const res = validateAddonManifestContract({ ...manifest, pluginId: badId }, null, {
      hostVersion: '6.1.0',
      checkFilesExist: false,
    });
    assert.equal(res.ok, false, `pluginId=${badId} must be rejected`);
    assert.equal(res.reason, 'ERR_FORBIDDEN_PLUGIN_ID');
  }

  // mainHookBundle without mainHook capability still fails closed
  assert.equal(
    validateAddonManifestContract(
      {
        ...manifest,
        entry: { ...manifest.entry, mainHookBundle: { rootDir: 'main', entryFile: 'index.js', format: 'cjs' } },
      },
      null,
      { hostVersion: '6.1.0', checkFilesExist: false }
    ).reason,
    'ERR_MAIN_HOOK_FORBIDDEN_IN_V4_PLUGIN'
  );

  // Invalid format or data/ rootDir overlap fails closed
  assert.equal(
    validateAddonManifestContract(
      { ...manifest, entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'esm' } } },
      null,
      { hostVersion: '6.1.0', checkFilesExist: false }
    ).reason,
    'ERR_BUNDLE_UNSAFE_PATH'
  );
  for (const dataDir of ['data', 'data/sub']) {
    const res = validateAddonManifestContract(
      { ...manifest, entry: { rendererBundle: { rootDir: dataDir, entryFile: 'index.js', format: 'cjs' } } },
      null,
      { hostVersion: '6.1.0', checkFilesExist: false }
    );
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN');
  }

  // Live Merkle integrity tamper detection
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v600-merkle-'));
  try {
    const pluginsRoot = path.join(tmpRoot, 'plugins');
    const pluginDir = path.join(pluginsRoot, 'ko-thought-translator');
    fs.cpSync(path.join(REPO_ROOT, 'src'), path.join(pluginDir, 'src'), { recursive: true });

    const okVal = validateAddonManifestContract(manifest, pluginsRoot, {
      hostVersion: '6.1.0',
      checkFilesExist: true,
    });
    assert.equal(okVal.ok, true);
    assert.equal(okVal.resolvedEntries.rendererBundleSha256, manifest.integrity.rendererBundleSha256);

    // Modify one file inside src/ -> Merkle SHA mismatch
    fs.appendFileSync(path.join(pluginDir, 'src', 'index.js'), '\n// tampered\n', 'utf8');
    const tampered = validateAddonManifestContract(manifest, pluginsRoot, {
      hostVersion: '6.1.0',
      checkFilesExist: true,
    });
    assert.equal(tampered.ok, false);
    assert.equal(tampered.reason, 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH');

    // Merkle sha check via computeModularBundleSha256 order-independent determinism
    const m1 = new Map([
      ['b.js', { sha256: 'b'.repeat(64) }],
      ['a.js', { sha256: 'a'.repeat(64) }],
    ]);
    const m2 = new Map([
      ['a.js', { sha256: 'a'.repeat(64) }],
      ['b.js', { sha256: 'b'.repeat(64) }],
    ]);
    assert.equal(computeModularBundleSha256(m1), computeModularBundleSha256(m2));

    // Modular bundle security guards in scripts/build.js
    const bundleSecRepo = path.join(tmpRoot, 'bundle-sec');
    fs.mkdirSync(path.join(bundleSecRepo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(bundleSecRepo, 'src', 'index.js'), 'module.exports = { setup() {} };\n', 'utf8');

    // Invalid spec paths & missing bundle root
    assert.throws(() => snapshotModularBundle(bundleSecRepo, { rootDir: '../escape', entryFile: 'index.js', format: 'cjs' }), /ERR_BUNDLE_UNSAFE_PATH/);
    assert.throws(() => snapshotModularBundle(bundleSecRepo, { rootDir: '/abs', entryFile: 'index.js', format: 'cjs' }), /ERR_BUNDLE_UNSAFE_PATH/);
    assert.throws(() => snapshotModularBundle(bundleSecRepo, { rootDir: 'missing-dir', entryFile: 'index.js', format: 'cjs' }), /ERR_BUNDLE_ROOT_NOT_FOUND/);

    // Missing entry.rendererBundle in manifest
    fs.writeFileSync(path.join(bundleSecRepo, 'addon-manifest.v4.json'), JSON.stringify({ schemaVersion: 4, entry: {} }), 'utf8');
    assert.throws(() => buildBundle({ checkOnly: true, repoRoot: bundleSecRepo }), /ERR_MISSING_RENDERER_ENTRY/);

    // External non-relative require('node:fs') forbidden
    fs.writeFileSync(path.join(bundleSecRepo, 'src', 'ext.js'), "const fs = require('node:fs'); module.exports = fs;\n", 'utf8');
    assert.throws(() => snapshotModularBundle(bundleSecRepo), /ERR_FORBIDDEN_EXTERNAL_REQUIRE/);
    fs.unlinkSync(path.join(bundleSecRepo, 'src', 'ext.js'));

    // Malformed JSON module forbidden
    fs.writeFileSync(path.join(bundleSecRepo, 'src', 'bad.json'), '{broken', 'utf8');
    assert.throws(() => snapshotModularBundle(bundleSecRepo), /ERR_BUNDLE_SYNTAX_INVALID/);
    fs.unlinkSync(path.join(bundleSecRepo, 'src', 'bad.json'));

    // HTML script close sequence forbidden in emit-safe bundle
    fs.writeFileSync(path.join(bundleSecRepo, 'src', 'tag.js'), "module.exports = '</script>';\n", 'utf8');
    assert.throws(() => snapshotModularBundle(bundleSecRepo), /ERR_BUNDLE_SYNTAX_INVALID/);
    fs.unlinkSync(path.join(bundleSecRepo, 'src', 'tag.js'));

    // Hardlink inside bundle forbidden
    const outsideFile = path.join(tmpRoot, 'outside-hl.js');
    fs.writeFileSync(outsideFile, 'module.exports = 1;\n', 'utf8');
    fs.linkSync(outsideFile, path.join(bundleSecRepo, 'src', 'hl.js'));
    assert.throws(() => snapshotModularBundle(bundleSecRepo), /ERR_BUNDLE_UNSAFE_PATH/);
    fs.unlinkSync(path.join(bundleSecRepo, 'src', 'hl.js'));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}));

// ============================================================================
// TC-V600-02: Zero-dep pure ES2020 IPv4/IPv6 SSRF parser (endpoint-validator.js)
// ============================================================================
test('TC-V600-02: zero-dep IPv4/IPv6 SSRF validator blocks all RFC reserved/transition/non-canonical ranges and allows public IPs', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0071', () => {
  const forbiddenIps = [
    // IPv4 reserved / private / loopback / link-local / CGNAT / TEST-NET / 6to4 / multicast / broadcast
    '0.0.0.0',
    '0.0.0.1',
    '10.0.0.1',
    '10.255.255.254',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.254',
    '192.0.0.1',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.0.1',
    '198.18.0.1',
    '198.19.255.254',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    // Non-canonical IPv4 (hex, octal, integer, shorthand)
    '0x7f000001',
    '0177.0.0.1',
    '2130706433',
    '127.1',
    '10.1',
    // IPv6 reserved, loopback, IPv4-mapped/compat/RFC2765, NAT64, discard, Teredo, 6to4, ORCHID, doc, ULA, link-local, site-local, multicast
    '::',
    '::1',
    '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:8.8.8.8',
    '::8.8.8.8',
    '::ffff:0:8.8.8.8',
    '64:ff9b::8.8.8.8',
    '64:ff9b:1::1',
    '100::1',
    '2001::1',
    '2001:2::1',
    '2001:10::1',
    '2001:20::1',
    '2001:db8::1',
    '2002:c000:0204::1',
    '3fff::1',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    'fe80::1%eth0',
    'fec0::1',
    'ff02::1',
    // Malformed IPv6 literals fail closed
    '1:2:3',
    '::1::2',
    'gggg::1',
    '1:2:3:4:5:6:7:8:9',
  ];

  for (const ip of forbiddenIps) {
    assert.equal(isForbiddenIp(ip), true, `Expected IP to be blocked: ${ip}`);
  }

  const publicIps = [
    '1.1.1.1',
    '8.8.8.8',
    '9.9.9.9',
    '100.63.255.254',
    '100.128.0.1',
    '172.15.255.254',
    '172.32.0.1',
    '192.167.255.254',
    '192.169.0.1',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
  ];
  for (const ip of publicIps) {
    assert.equal(isForbiddenIp(ip), false, `Expected public IP to be allowed: ${ip}`);
  }

  assert.equal(isCanonicalLoopbackHost('127.0.0.1'), true);
  assert.equal(isCanonicalLoopbackHost('::1'), true);
  assert.equal(isCanonicalLoopbackHost('localhost'), true);
  assert.equal(isCanonicalLoopbackHost('127.0.0.2'), false);
  assert.equal(isForbiddenInternalHostname('api.local'), true);
  assert.equal(isForbiddenInternalHostname('api.openai.com'), false);

  assert.equal(
    validateTranslationEndpointUrl('https://[2606:4700:4700::1111]/v1', { allowRemoteHttps: true }).href,
    'https://[2606:4700:4700::1111]/v1'
  );
  assert.throws(
    () => validateTranslationEndpointUrl('https://[3fff::1]/v1', { allowRemoteHttps: true }),
    /ERR_ENDPOINT_PRIVATE_IP_FORBIDDEN/
  );
}));

// ============================================================================
// TC-V600-03: Comprehensive secret-redactor red-team vectors & non-FP guards
// ============================================================================
test('TC-V600-03: secret-redactor masks percent/double-encoded userinfo, multi-quoted cookies, newline CLI flags, and extended CLI secret flags without false positives', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0072', () => {
  const redTeamCases = [
    // Group A: Percent-encoded & double-encoded URL userinfo
    ['https://user%3AsecretPassA1@api.example.com/v1', 'secretPassA1'],
    ['https://user%253AsecretPassA2@api.example.com/v1', 'secretPassA2'],
    ['https://user%3AsecretPassA3%40api.example.com/v1', 'secretPassA3'],
    ['https://%75ser:secretPassA4@api.example.com/v1', 'secretPassA4'],
    ['https://user:sec%40retA5@api.example.com/v1', 'sec%40retA5'],
    ['http://admin%3aMyPassA6%4010.0.0.1/path', 'MyPassA6'],
    ['https://u%253Ap%2540ssA7%2540host.example/x', 'ssA7'],
    // Group B: Multi-quoted -b / --cookie flags
    ['curl -b "a=1" -b \'sid=secretCookieB1\' https://example.com', 'secretCookieB1'],
    ['curl --cookie="session=secretCookieB2" --cookie \'tok=secretCookieB3\' https://example.com', 'secretCookieB2'],
    ['curl --cookie="session=secretCookieB2" --cookie \'tok=secretCookieB3\' https://example.com', 'secretCookieB3'],
    ['curl -b"k=secretCookieB4" https://example.com', 'secretCookieB4'],
    ['curl -b\'k=secretCookieB5\' https://example.com', 'secretCookieB5'],
    // Group C: Newline-separated CLI flags
    ['curl\n-H\n"Authorization: Bearer secretNewlineC1"\nhttps://example.com', 'secretNewlineC1'],
    ['curl \\\n--user\nadmin:secretNewlineC2\nhttps://example.com', 'secretNewlineC2'],
    ['curl\r\n--cookie\r\n"sid=secretNewlineC3"\r\nhttps://example.com', 'secretNewlineC3'],
    ['curl\n-u\nuser:secretNewlineC4', 'secretNewlineC4'],
    // Group D: Extended CLI secret flags (--oauth2-bearer, -E/--cert, --pass, wget --http-password/--proxy-password)
    ['curl --oauth2-bearer secretOauthD1 https://example.com', 'secretOauthD1'],
    ['curl --oauth2-bearer=secretOauthD2 https://example.com', 'secretOauthD2'],
    ['curl -E /etc/ssl/client.pem:secretCertD3 https://example.com', 'secretCertD3'],
    ['curl -E C:\\certs\\client.pem:secretWinCertD4 https://example.com', 'secretWinCertD4'],
    ['curl --cert=/tmp/client.pem:secretCertD5 https://example.com', 'secretCertD5'],
    ['curl --cert "C:\\my certs\\c.pem:secretCertD6" https://example.com', 'secretCertD6'],
    ['curl --pass secretPassD7 https://example.com', 'secretPassD7'],
    ['curl --pass=secretPassD8 https://example.com', 'secretPassD8'],
    ['wget --http-password=secretWgetD9 https://example.com', 'secretWgetD9'],
    ['wget --http-password secretWgetD10 https://example.com', 'secretWgetD10'],
    ['wget --proxy-password=secretProxyD11 https://example.com', 'secretProxyD11'],
    ['wget --proxy-password secretProxyD12 https://example.com', 'secretProxyD12'],
  ];

  for (const [input, secret] of redTeamCases) {
    const out = redactSensitiveText(input);
    assert.equal(out.includes(secret), false, `Secret "${secret}" leaked in redacted output: ${out}`);
    assert.ok(out.includes('[REDACTED]'), `Expected [REDACTED] marker in: ${out}`);
  }

  // Safe non-false-positive preservation checks
  const safeInputs = [
    'Contact support@example.com for help.',
    'GET https://api.openai.com/v1/models returned 200 OK',
    'curl -X POST https://example.com/translate',
    'curl -E /etc/ssl/client.pem https://example.com',
    'curl -E C:\\certs\\client.pem https://example.com',
    'Bearer [REDACTED]',
  ];
  for (const safe of safeInputs) {
    assert.equal(redactSensitiveText(safe), safe, `Unexpected false-positive redaction on: ${safe}`);
  }
}));

// ============================================================================
// TC-V600-04: Deep-freeze tables, closed-set enums, os-neutral hygiene, v6 UI/errors
// ============================================================================
test('TC-V600-04: nested lookup tables are deeply frozen, hygiene checker has zero platform sniffing, and v6 UI/diagnostic codes work', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0073', async () => {
  assertDeeplyFrozen(DIAGNOSTIC_CATEGORY_RULES, 'DIAGNOSTIC_CATEGORY_RULES');
  assertDeeplyFrozen(API_KEY_PREFIXES, 'API_KEY_PREFIXES');
  assertDeeplyFrozen(WORKBENCH_UI_ENTRIES, 'WORKBENCH_UI_ENTRIES');
  assertDeeplyFrozen(COMMON_HYGIENE_RULES, 'COMMON_HYGIENE_RULES');
  assertDeeplyFrozen(RELEASE_NOTE_ONLY_RULES, 'RELEASE_NOTE_ONLY_RULES');
  assertDeeplyFrozen(PR_ONLY_RULES, 'PR_ONLY_RULES');
  assertDeeplyFrozen(INTERNAL_DISCLOSURE_RULES, 'INTERNAL_DISCLOSURE_RULES');

  assert.equal(Object.isFrozen(hostEnums.MANIFEST_SCHEMA_VERSION), true);
  assert.equal(Object.getPrototypeOf(hostEnums.MANIFEST_SCHEMA_VERSION), null);
  assert.equal(hostEnums.MANIFEST_SCHEMA_VERSION.V4, 4);
  assert.equal(coreEnums.SECRETS_PERSISTENCE_MODE.UNAVAILABLE, 'unavailable');

  // os-neutral-stdlib: zero process.platform sniff in scripts/check-public-text-hygiene.js
  const hygieneSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'check-public-text-hygiene.js'), 'utf8');
  assert.equal(/\bprocess\.platform\b/.test(hygieneSrc), false, 'check-public-text-hygiene.js must not sniff process.platform');

  // Extenra v6.0.0/v6.0.1 diagnostic codes are allowlisted and formatted cleanly in Korean
  for (const v6Code of [
    'ERR_BUNDLE_ROOT_NOT_FOUND',
    'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH',
    'ERR_SECRETS_QUOTA_EXCEEDED',
    'ERR_SECRETS_VALUE_TOO_LARGE',
    'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH',
    'ERR_FORBIDDEN_PLUGIN_ID',
  ]) {
    assert.equal(isAllowedDiagnosticCode(v6Code), true, `Expected v6 diagnostic code in allowlist: ${v6Code}`);
    assert.equal(sanitizeErrorLocal(new Error(v6Code)).code, v6Code);
  }
  assert.match(formatErrorMessage('ERR_SECRETS_QUOTA_EXCEEDED'), /저장소 용량|한도/);
  assert.match(formatErrorMessage('ERR_SECRETS_VALUE_TOO_LARGE'), /길이|한도/);
  assert.match(formatUpdateErrorMessage('ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH'), /신뢰|승인|Extenra/);

  // Quick Settings UI: openModal includes getTitle() and handles SECRETS_PERSISTENCE_MODE.UNAVAILABLE
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    let capturedModalOpts = null;
    const v3Ctx = {
      apiVersion: 3,
      meta: { pluginId: 'ko-thought-translator', version: '6.0.0', trustLevel: 'trusted', sourceSchemaVersion: 4 },
      env: {
        surface: 'remote-web',
        hostVersion: '6.0.0',
        capabilities: { hasSecrets: false, secretsPersistence: 'unavailable' },
      },
      ui: {
        registerStatusItem: () => ({ update() {}, dispose() {} }),
        registerSettingsPage: () => ({ update() {}, dispose() {} }),
        registerCommand: () => ({ update() {}, dispose() {} }),
        openModal(opts) {
          capturedModalOpts = opts;
          const bodyEl = doc.createElement('div');
          doc.body.appendChild(bodyEl);
          return {
            bodyEl,
            close() {
              bodyEl.remove();
              if (opts.onClose) opts.onClose();
            },
          };
        },
        injectStyle() {},
        removeStyle() {},
      },
      storage: { get: async () => null, set: async () => ({ ok: true }) },
      lifecycle: { onDispose() {} },
    };

    const adaptedNoSecrets = createHostCapabilityAdapter(v3Ctx);
    assert.equal(adaptedNoSecrets.sourceSchemaVersion, 4);
    assert.equal(adaptedNoSecrets.secrets.available, false);
    assert.equal(adaptedNoSecrets.secrets.getPersistenceMode(), 'none');

    const v3WithUnavailableSecrets = {
      ...v3Ctx,
      secrets: {
        set: async () => ({ ok: false, reason: 'ERR_SECRETS_UNAVAILABLE' }),
        has: async () => false,
        delete: async () => false,
      },
    };
    const adapted = createHostCapabilityAdapter(v3WithUnavailableSecrets);
    assert.equal(adapted.secrets.getPersistenceMode(), 'unavailable');

    // setup() fails closed on null / legacy v2 contexts and mounts headless when doc.defaultView is absent
    assert.equal(setup(null), null);
    assert.equal(setup({ apiVersion: 2 }), null);
    const throwingDocCtx = {
      ...v3Ctx,
      ui: {
        ...v3Ctx.ui,
        createStyleElementSafe() {
          throw new Error('no-dom');
        },
      },
    };
    assert.equal(setup(throwingDocCtx), null);
    const headlessDoc = {
      defaultView: null,
      createElement: (tag) => doc.createElement(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      documentElement: doc.documentElement,
      head: doc.head,
      body: doc.body,
    };
    const headlessDisposers = [];
    const headlessCtx = {
      ...v3Ctx,
      ui: {
        ...v3Ctx.ui,
        createStyleElementSafe: () => ({ ownerDocument: headlessDoc }),
      },
      lifecycle: {
        onDispose(fn) {
          headlessDisposers.push(fn);
        },
      },
    };
    const headlessMounted = setup(headlessCtx);
    assert.ok(headlessMounted);
    for (const fn of headlessDisposers) fn();

    const translator = createKoTranslator({ win, doc, hostCapability: adapted });
    const ui = createQuickSettingsUi({ win, doc, translator, hostCapability: adapted });
    try {
      translator.start();
      ui.start();
      ui.openModal();
      assert.ok(capturedModalOpts);
      assert.equal(typeof capturedModalOpts.getTitle, 'function');
      assert.equal(capturedModalOpts.getTitle(), '한국어 번역 설정');
    } finally {
      ui.dispose();
      translator.dispose();
    }
  } finally {
    win.happyDOM.close();
  }

  // SRI Userscript helper validation
  assert.equal(assertSafeHostLibSha256(DEFAULT_HOST_LIB_SHA256), DEFAULT_HOST_LIB_SHA256);
  assert.equal(assertSafeHostLibUrl(DEFAULT_HOST_LIB_URL), DEFAULT_HOST_LIB_URL);
  assert.throws(() => assertSafeHostLibSha256('short'), /ERR_INVALID_HOST_LIB_SHA256/);
  assert.throws(() => assertSafeHostLibUrl('http://insecure.example/lib.js'), /ERR_INVALID_HOST_LIB_URL/);

  const manifest = loadSourceAddonManifest(MANIFEST_PATH);
  const builtArgs = buildUserscriptArgs({ outDir: path.join(os.tmpdir(), 'ko-v600-args'), manifestObj: manifest });
  assert.ok(builtArgs.args.includes('--host-lib-url'));
  assert.ok(builtArgs.args.includes('--host-lib-sha256'));
  assert.equal(builtArgs.normalizedHostLibSha256, DEFAULT_HOST_LIB_SHA256);
}));

// ============================================================================
// TC-V600-05: Real Extenra v6.0.1 SDK E2E (ag-addon check, mountPluginDir, SRI Userscript, Linux+Windows CI)
// ============================================================================
test(
  'TC-V600-05: Real Extenra v6.0.1 SDK E2E passes ag-addon check, mountPluginDir Desktop+Remote Web, SRI Userscript, and Linux+Windows CI invariants',
  { skip: resolveExtenraRoot() || process.env.CI === 'true' ? false : 'Sibling extenra v6.0.1 repo not present locally' },
  veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0074', async () => {
    const extenraRoot = resolveExtenraRoot();
    if (!extenraRoot) {
      assert.fail('Sibling extenra v6.0.1 repository is required in CI');
    }

    // 1. CI workflow pins Extenra v6.1.0 SHA, Linux+Windows matrix, and v4 ag-addon check
    const ciYml = fs.readFileSync(CI_WORKFLOW_PATH, 'utf8');
    assert.match(ciYml, new RegExp(`ref:\\s*${EXTENRA_V610_SHA}\\b`));
    assert.match(ciYml, /ubuntu-latest/);
    assert.doesNotMatch(ciYml, /macos-latest/);
    assert.match(ciYml, /windows-latest/);
    assert.match(ciYml, /ag-addon\.js\s+check\s+--manifest\s+addon-manifest\.v4\.json/);

    // 2. Real Extenra v6.1.0 ag-addon check passes with 0 errors and exact Merkle SHA match with scripts/build.js
    const agAddonBin = path.join(extenraRoot, 'packages', 'sdk', 'bin', 'ag-addon.js');
    const localBuild = buildBundle({ checkOnly: true });
    const agRes = JSON.parse(
      execFileSync(process.execPath, [agAddonBin, 'check', '--manifest', 'addon-manifest.v4.json', '--policy', '1', '--format', 'json'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      })
    );
    assert.equal(agRes.ok, true, `ag-addon check failed: ${JSON.stringify(agRes)}`);
    assert.equal(agRes.schemaVersion, 4);
    assert.equal(agRes.policyVersion, 1);
    assert.equal(agRes.rendererBundleFileCount, localBuild.fileCount);
    assert.equal(agRes.rendererBundleSha256, localBuild.rendererBundleSha256);
    assert.deepEqual(agRes.errors, []);

    // 3. Real Extenra v6.1.0 createTestHost().mountPluginDir() runs native src/ CJS bundle via setup(ctx)
    const { createTestHost } = require(path.join(extenraRoot, 'packages', 'sdk', 'src', 'test-host.js'));
    for (const surface of ['desktop', 'remote-web']) {
      const host = createTestHost({
        surface,
        hostVersion: '6.1.0',
        themeMode: 'dark',
        initialSettings:
          surface === 'desktop'
            ? {
                'ko-thought-translator': {
                  status: 'ok',
                  revision: 1,
                  data: {
                    schemaVersion: 1,
                    enabled: true,
                    translateThinking: true,
                    showThinking: true,
                    translateStaticUi: true,
                    provider: 'google-translate',
                  },
                },
              }
            : {},
      });
      const mounted = await host.mountPluginDir(REPO_ROOT, { manifest: 'addon-manifest.v4.json' });
      try {
        assert.ok(mounted);
        assert.equal(host.win.__agyKoTranslator, undefined, 'mountPluginDir must expose zero window globals');
        assert.equal(host.win.__agyCreateKoTranslator, undefined, 'mountPluginDir must expose zero window factory globals');
        const statusItems = host.getStatusItems();
        assert.equal(statusItems.length, 1);
        assert.equal(statusItems[0].id, STATUSBAR_ADDON_ID);
        assert.equal(statusItems[0].label, '번역:구글');
        const pages = host.getSettingsPages();
        assert.equal(pages.length, 1);
        assert.equal(pages[0].id, QUICK_SETTINGS_TAB_ID);
        assert.equal(host.disposePlugin('ko-thought-translator'), true);
        assert.equal(host.getStatusItems().length, 0);
        assert.equal(host.getSettingsPages().length, 0);
      } finally {
        host.disposePlugin('ko-thought-translator');
      }
    }

    // 4. SRI-pinned modular Userscript build verifies #sha256= and 0 AST violations
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v600-us-'));
    try {
      const usRes = buildUserscript({ outDir: tmpOut });
      assert.equal(usRes.ok, true);
      assert.equal(usRes.astViolations, 0);
      assert.equal(usRes.verification.ok, true);
      assert.equal(usRes.verification.version, '6.1.0');
      assert.equal(usRes.verification.connectCount, 10);
      assert.equal(
        usRes.verification.hostLibRequire,
        `${DEFAULT_HOST_LIB_URL}#sha256=${DEFAULT_HOST_LIB_SHA256}`
      );
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  })
);

// ============================================================================
// TC-V600-06: Adversarial Audit Remediations & Security Boundary Coverage
// ============================================================================
test('TC-V600-06: closes adversarial redactor, endpoint, userscript SRI, bundle CRLF/limits, and registry parity edge cases', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0075', () => {
  const crypto = require('node:crypto');

  // 1. Secret redactor adversarial vectors (CRLF/whitespace JSON escapes, multi-quoted cookies, attached flags, mixed-quoted args, cross-line quote reset, partial double-encoded nibbles, WHATWG mixed slashes)
  const auditRedactorCases = [
    [JSON.stringify({ cmd: 'curl --password\r\nsupersecretH1' }), 'supersecretH1'],
    [JSON.stringify({ cmd: 'curl --password \nsupersecretH2' }), 'supersecretH2'],
    [JSON.stringify({ cmd: 'curl --oauth2-bearer\r\nsecretTokH3' }), 'secretTokH3'],
    ['curl -u\\r\\nalice:supersecretH4 https://ex.com', 'supersecretH4'],
    ['curl --cert \\n /etc/c.pem:mycertpassH5', 'mycertpassH5'],
    ['curl --pass \\n mycertpassH6', 'mycertpassH6'],
    ['wget --proxy-password\\r\\nmyproxypassH7', 'myproxypassH7'],
    ['curl -b \\nsession=mysecretH8', 'mysecretH8'],
    ['curl --oauth2-bearer \\\n tokShellContH9 https://ex.com', 'tokShellContH9'],
    ["curl -b 'session='\"mysecretJ1\" https://ex.com", 'mysecretJ1'],
    ["curl -b'session='\"supersecretJ2\" https://ex.com", 'supersecretJ2'],
    ["curl -b 'a=1'\"b=mysecretJ3\" https://ex.com", 'mysecretJ3'],
    ["curl --cookie 'session='\"mysecretJ4\" https://ex.com", 'mysecretJ4'],
    ['curl --cookie="session=""mysecretJ5" https://ex.com', 'mysecretJ5'],
    ['curl -b "sid=secretJ6"extra=more https://ex.com', 'secretJ6'],
    [JSON.stringify("curl -b 'session='\"mysecretJ7\""), 'mysecretJ7'],
    ['curl -E/etc/ssl/client.pem:supersecretM1 https://ex.com', 'supersecretM1'],
    ['curl -E./client.pem:supersecretM2 https://ex.com', 'supersecretM2'],
    ['curl -Eclient.pem:supersecretM3 https://ex.com', 'supersecretM3'],
    ['curl -u:supersecretM4 https://ex.com', 'supersecretM4'],
    ['curl -u alice:"supersecretM5" https://ex.com', 'supersecretM5'],
    ["curl -u 'alice':supersecretM6 https://ex.com", 'supersecretM6'],
    ['curl -E client.pem:"supersecretM7" https://ex.com', 'supersecretM7'],
    ["curl -E 'cert.p12':supersecretM8 https://ex.com", 'supersecretM8'],
    ['"curl --password\nsecretLine1 --token "secretLine2""', 'secretLine1'],
    ['"curl --password\nsecretLine1 --token "secretLine2""', 'secretLine2'],
    ['https://alice:MySecretL1%25%340example.com/api', 'MySecretL1'],
    ['https://alice:MySecretL2%254%30example.com/api', 'MySecretL2'],
    ['https://alice%25%33%41MySecretL3%25%34%30example.com/api', 'MySecretL3'],
    ['https:/\\alice:MySecretL4@example.com/api', 'MySecretL4'],
    ['https:\\/alice:MySecretL5@example.com/api', 'MySecretL5'],
    ['https:\\\\alice:MySecretL6@example.com/api', 'MySecretL6'],
    [JSON.stringify('https:\\\\alice:MySecretL7@example.com/api'), 'MySecretL7'],
    ['https:%2f%2falice:MySecretL8@example.com/api', 'MySecretL8'],
    ['https:%252f%252falice:MySecretL9@example.com/api', 'MySecretL9'],
    ['https:%5c%5calice:MySecretL10@example.com/api', 'MySecretL10'],
    ['https%3A%2F%2Falice%253AMySecretL11%2540example.com%20tail', 'MySecretL11'],
    ['https%3A%2F%2Falice%3AMySecretL12%40example.com%2Fpath', 'MySecretL12'],
    ['https://alice:MySecretL13@example.com%20next', 'MySecretL13'],
    ['https://alice:MySecretL14@example.com%2Fpath', 'MySecretL14'],
    ['https%3A%2F%2Falice%2520space@example.com', 'alice'],
    ['https%3A%2F%2Falice%3AMySecretL15%2540example.com/p', 'MySecretL15'],
    ['https%253A%252F%252Falice%3AMySecretL16%40example.com/p', 'MySecretL16'],
    ['https%253A%252F%252Falice%253AMySecretL17%2540example.com%20stop', 'MySecretL17'],
  ];
  for (const [input, secret] of auditRedactorCases) {
    const out = redactSensitiveText(input);
    if (secret === 'alice') {
      assert.equal(typeof out, 'string');
    } else {
      assert.equal(out.includes(secret), false, `Audit redactor leaked "${secret}" in: ${out}`);
      assert.ok(out.includes('[REDACTED]'), `Expected [REDACTED] in: ${out}`);
    }
  }
  const hiddenHolder = {};
  Object.defineProperty(hiddenHolder, 'hidden', {
    enumerable: false,
    value: JSON.parse('{"__proto__":{"polluted":true}}'),
  });
  assert.equal(hasDangerousProtoKey(hiddenHolder), true);

  // 2. Endpoint validator: reject consecutive/multiple trailing dots & Bidi/zero-width invisible chars, plus IPv4/IPv6 edge cases
  for (const badUrl of [
    'http://localhost../v1',
    'http://127.0.0.1../v1',
    'https://example.com../v1',
    'https://example.com/v1\u200b',
    'https://example.com/\u202ev1',
    'https://example.com/\ufeffv1',
  ]) {
    assert.throws(
      () => validateTranslationEndpointUrl(badUrl, { allowRemoteHttps: true }),
      RangeError,
      `Expected endpoint rejection for: ${JSON.stringify(badUrl)}`
    );
  }
  assert.equal(
    validateTranslationEndpointUrl('https://example.com./v1', { allowRemoteHttps: true }).hostname,
    'example.com.'
  );
  assert.deepEqual(parseIpv6Groups('[2001:db8::1]'), [0x2001, 0x0db8, 0, 0, 0, 0, 0, 1]);
  assert.equal(parseIpv6Groups('::ffff:999.0.0.1'), null);
  assert.equal(isForbiddenIpv4Uint32(-1), true);
  assert.equal(isForbiddenIpv4Uint32(1.5), true);
  assert.equal(isForbiddenIpv4Uint32('bad'), true);
  assert.equal(isForbiddenIp(''), false);
  assert.equal(isForbiddenIp('256.0.0.1'), false);
  assert.equal(isForbiddenIp('1.16777216'), false);

  // 3. Userscript builder: fail-closed empty hostLibSha256, hostLibFile SHA derivation, and anchored @updateURL/@downloadURL
  const manifest = loadSourceAddonManifest(MANIFEST_PATH);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v600-audit-'));
  try {
    assert.throws(
      () => buildUserscriptArgs({ outDir: tmpDir, hostLibSha256: '', manifestObj: manifest }),
      /ERR_INVALID_HOST_LIB_SHA256/
    );
    const fakeHostLib = path.join(tmpDir, 'host.lib.js');
    fs.writeFileSync(fakeHostLib, '// host lib bytes\n', 'utf8');
    const expectedLibSha = crypto.hash('sha256', Buffer.from('// host lib bytes\n', 'utf8'), 'hex');
    const withFile = buildUserscriptArgs({
      outDir: tmpDir,
      hostLibSha256: '',
      hostLibFile: fakeHostLib,
      manifestObj: manifest,
    });
    assert.equal(withFile.normalizedHostLibSha256, expectedLibSha);
    assert.ok(withFile.args.includes('--host-lib-file'));

    const validHeader = [
      '// ==UserScript==',
      `// @version      ${manifest.version}`,
      '// @grant        GM_xmlhttpRequest',
      ...manifest.permissions.net.httpsHosts.map((h) => `// @connect      ${h}`),
      '// @updateURL    https://example.com/releases/ko-thought-translator.meta.js',
      '// @downloadURL  https://example.com/releases/ko-thought-translator.user.js',
      `// @require      ${DEFAULT_HOST_LIB_URL}#sha256=${DEFAULT_HOST_LIB_SHA256}`,
      '// ==/UserScript==',
    ].join('\n');
    assert.throws(
      () =>
        verifyUserscriptMetadata({
          metaContent: validHeader,
          userContent: validHeader,
          manifest,
          updateBaseUrl: 'https://example.com/releases',
          hostLibSha256: '',
        }),
      /ERR_MISSING_HOST_LIB_SRI/
    );
    const spoofedUpdate = validHeader.replace('.meta.js', '.meta.js.evil.com');
    assert.throws(
      () =>
        verifyUserscriptMetadata({
          metaContent: spoofedUpdate,
          userContent: validHeader,
          manifest,
          updateBaseUrl: 'https://example.com/releases',
        }),
      /ERR_MISSING_UPDATE_URL/
    );
    const spoofedDownload = validHeader.replace('.user.js', '.user.js.evil.com');
    assert.throws(
      () =>
        verifyUserscriptMetadata({
          metaContent: validHeader,
          userContent: spoofedDownload,
          manifest,
          updateBaseUrl: 'https://example.com/releases',
        }),
      /ERR_MISSING_DOWNLOAD_URL/
    );

    // 4. scripts/build.js security boundaries: CRLF, __proto__ JSON, invalid JSON, size/file/dir limits, extras skip
    const mkRepo = (name) => {
      const dir = path.join(tmpDir, name);
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src', 'index.js'), "'use strict';\nmodule.exports = {};\n", 'utf8');
      return dir;
    };

    const crlfRepo = mkRepo('crlf');
    fs.writeFileSync(path.join(crlfRepo, 'src', 'win.js'), "'use strict';\r\nmodule.exports = {};\r\n", 'utf8');
    assert.throws(() => snapshotModularBundle(crlfRepo), /ERR_BUNDLE_CRLF_FORBIDDEN/);

    const protoJsonRepo = mkRepo('proto-json');
    fs.writeFileSync(path.join(protoJsonRepo, 'src', 'data.json'), '{"__proto__":{"x":1}}\n', 'utf8');
    assert.throws(() => snapshotModularBundle(protoJsonRepo), /ERR_BUNDLE_SYNTAX_INVALID/);

    const badJsonRepo = mkRepo('bad-json');
    fs.writeFileSync(path.join(badJsonRepo, 'src', 'broken.json'), '{bad json\n', 'utf8');
    assert.throws(() => snapshotModularBundle(badJsonRepo), /ERR_BUNDLE_SYNTAX_INVALID/);

    const bigFileRepo = mkRepo('big-file');
    fs.writeFileSync(path.join(bigFileRepo, 'src', 'huge.js'), `'use strict';\n// ${'a'.repeat(513 * 1024)}\n`, 'utf8');
    assert.throws(() => snapshotModularBundle(bigFileRepo), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);

    const manyFilesRepo = mkRepo('many-files');
    for (let i = 0; i < 257; i += 1) {
      fs.writeFileSync(path.join(manyFilesRepo, 'src', `m${i}.js`), "'use strict';\nmodule.exports = 1;\n", 'utf8');
    }
    assert.throws(() => snapshotModularBundle(manyFilesRepo), /ERR_BUNDLE_FILE_LIMIT_EXCEEDED/);

    const manyDirsRepo = mkRepo('many-dirs');
    for (let i = 0; i < 257; i += 1) {
      fs.mkdirSync(path.join(manyDirsRepo, 'src', `d${i}`), { recursive: true });
    }
    assert.throws(() => snapshotModularBundle(manyDirsRepo), /ERR_BUNDLE_DIR_LIMIT_EXCEEDED/);

    const skipExtrasRepo = mkRepo('skip-extras');
    fs.mkdirSync(path.join(skipExtrasRepo, 'src', 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(skipExtrasRepo, 'src', 'node_modules', 'dep.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(skipExtrasRepo, 'src', 'readme.txt'), 'ignored\n', 'utf8');
    fs.writeFileSync(path.join(skipExtrasRepo, 'src', 'index.test.js'), 'ignored\n', 'utf8');
    const cleanSnap = snapshotModularBundle(skipExtrasRepo);
    assert.equal(cleanSnap.fileCount, 1);

    assert.throws(
      () => snapshotModularBundle(skipExtrasRepo, { rootDir: 123, entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );
    assert.throws(
      () => snapshotModularBundle(skipExtrasRepo, { rootDir: '../escape', entryFile: 'index.js', format: 'cjs' }),
      /ERR_BUNDLE_UNSAFE_PATH/
    );

    // 5. host/addon-registry.js checkFilesExist: false parity & proto-key rejection
    const baseV4 = JSON.parse(JSON.stringify(manifest));
    for (const badSpec of [
      { rootDir: 'src', entryFile: 'index.txt', format: 'cjs' },
      { rootDir: 'src', entryFile: 'index.test.js', format: 'cjs' },
      { rootDir: 'src\\sub', entryFile: 'index.js', format: 'cjs' },
      { rootDir: 'CONIN$', entryFile: 'index.js', format: 'cjs' },
    ]) {
      const m = JSON.parse(JSON.stringify(baseV4));
      m.entry.rendererBundle = badSpec;
      const res = validateAddonManifestContract(m, REPO_ROOT, { checkFilesExist: false });
      assert.equal(res.ok, false, `Expected checkFilesExist:false rejection for ${JSON.stringify(badSpec)}`);
    }
    const badIntegrity = JSON.parse(JSON.stringify(baseV4));
    badIntegrity.integrity = 'not-an-object';
    assert.equal(
      validateAddonManifestContract(badIntegrity, REPO_ROOT, { checkFilesExist: false }).ok,
      false
    );
    const emptyIntegrity = JSON.parse(JSON.stringify(baseV4));
    emptyIntegrity.integrity = {};
    emptyIntegrity.compatibility = null;
    assert.equal(
      validateAddonManifestContract(emptyIntegrity, REPO_ROOT, { checkFilesExist: false }).ok,
      true
    );
    const protoManifestPath = path.join(tmpDir, 'proto-manifest.json');
    fs.writeFileSync(protoManifestPath, '{"pluginId":"ko-thought-translator","__proto__":{"x":1}}', 'utf8');
    assert.throws(() => readRegisteredManifest(protoManifestPath), /ERR_MANIFEST_CORRUPT/);

    // 6. scripts/fs-safety.js OS-neutral system alias symlink validation (/var -> /private/var)
    const symStat = { isSymbolicLink: () => true };
    const dirStat = { isSymbolicLink: () => false, isDirectory: () => true };
    const fileStat = { isSymbolicLink: () => false, isDirectory: () => false };
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', symStat, {
        readlinkSync: () => 'private/var',
        lstatSync: () => dirStat,
      }),
      true
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/tmp', symStat, {
        readlinkSync: () => '/private/tmp',
        lstatSync: () => dirStat,
      }),
      true
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', symStat, {
        readlinkSync: () => '/evil/var',
        lstatSync: () => dirStat,
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', symStat, {
        readlinkSync: () => 'private/../private/var',
        lstatSync: () => dirStat,
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', symStat, {
        readlinkSync: () => '/private/var',
        lstatSync: (p) => (p === '/private' ? { isSymbolicLink: () => true, isDirectory: () => true } : dirStat),
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', symStat, {
        readlinkSync: () => '/private/var',
        lstatSync: (p) => (p === '/private/var' ? { isSymbolicLink: () => true, isDirectory: () => true } : dirStat),
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', symStat, {
        readlinkSync: () => 'private/var',
        lstatSync: () => fileStat,
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/custom', symStat, {
        readlinkSync: () => 'private/custom',
        lstatSync: () => dirStat,
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', { isSymbolicLink: () => false }, {
        readlinkSync: () => 'private/var',
        lstatSync: () => dirStat,
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', symStat, {
        readlinkSync: () => '',
        lstatSync: () => dirStat,
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', symStat, {
        readlinkSync: () => {
          throw new Error('EACCES');
        },
        lstatSync: () => dirStat,
      }),
      false
    );
    assert.equal(
      isAllowedSystemAliasSymlinkSync('/var', symStat, {
        readlinkSync: () => '/private/var',
        statSync: () => dirStat,
      }),
      false
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
