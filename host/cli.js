'use strict';

/**
 * Explicit, Zero-Daemon Addon CLI for `ko-thought-translator` (AddonManifest.v4).
 *
 * Zero `app.asar` mutation: `app.asar` install/rollback belongs solely to
 * Extenra (`>= v6.1.0`). This CLI manages ONLY this plugin's
 * manifest registration in `<appDir>/addons.d/ko-thought-translator.json` and isolated settings.
 *
 * Commands:
 *   --status     Read-only JSON status report (0 file mutations)
 *   --install    Register `addons.d/ko-thought-translator.json` (AddonManifest.v4) and initialize missing settings
 *   --uninstall  Unregister manifest & clean `ko_translator_settings.json`
 *   --rollback   Unregister this plugin's manifest & settings (delegates `app.asar` rollback to Extenra addon-host)
 *   --help, -h   Print CLI usage summary and exit 0
 */

const { assertSupportedNodeVersion, assertCliMainNodeVersion } = require('./node-version-guard');
if (require.main === module) assertCliMainNodeVersion('[ko-thought-translator]');
const { CLI_STATUS } = require('./enums');
const { resolveHostPaths } = require('./paths');
const { ANTIGRAVITY_HOST_PROFILE } = require('./profiles/antigravity');
const {
  inspectSafeSettingsPath,
  isPluginEnabled,
  readTranslatorSettings,
  saveTranslatorSettings,
  removeTranslatorSettings,
} = require('./config-store');
const {
  compareSemver,
  readRegisteredManifest,
  validateAddonManifestContract,
  isAddonHostLoaderPresent,
  readInstalledAddonHostVersion,
  registerAddonManifest,
  unregisterAddonManifest,
} = require('./addon-registry');

let cachedPkgVersion = null;
function getPkgVersion() {
  if (!cachedPkgVersion) {
    cachedPkgVersion = require('../package.json').version || '6.1.0';
  }
  return cachedPkgVersion;
}
const MIN_REQUIRED_HOST_VERSION = '6.1.0';
const MANIFEST_SCHEMA_LABEL = 'AddonManifest.v4';
const HOST_INSTALL_HINT =
  'Install/upgrade Extenra (>= v6.1.0) via `addon-host --upgrade` and approve trust-policy v2 via `addon-host trust approve ko-thought-translator` (using real copied plugin files, zero symlinks).';
const TRUST_APPROVE_HINT =
  'Run `addon-host trust approve ko-thought-translator` after installing/updating real copied files in `~/.gemini/config/plugins/ko-thought-translator/` (required once for Extenra v6 trust-policy v2 modular bundle pinning).';

function evaluateHostCompatibility(loaderScriptPath, minVersion = MIN_REQUIRED_HOST_VERSION) {
  const addonHostInstalled = isAddonHostLoaderPresent(loaderScriptPath);
  const addonHostVersion = addonHostInstalled ? readInstalledAddonHostVersion(loaderScriptPath) : null;
  const cmp = addonHostVersion ? compareSemver(addonHostVersion, minVersion) : null;
  const addonHostCompatible = Boolean(addonHostInstalled && cmp !== null && cmp >= 0);
  return { addonHostInstalled, addonHostVersion, addonHostCompatible };
}

/**
 * @typedef {object} HostStatusReport
 * @property {string} version
 * @property {'AddonManifest.v4'} manifestSchema
 * @property {string} patchMarker
 * @property {boolean} pluginEnabled
 * @property {boolean} manifestRegistered
 * @property {import('./addon-registry').ManifestValidationResult} manifestValidation
 * @property {boolean} addonHostInstalled
 * @property {string | null} addonHostVersion
 * @property {boolean} addonHostCompatible
 * @property {boolean} asarLoaderInstalled
 * @property {Record<string, unknown> | null} settings
 * @property {boolean} settingsCorrupted
 * @property {string | null} settingsError
 */

/**
 * Builds a read-only JSON diagnostics report without mutating any host or plugin files.
 *
 * @param {Partial<import('./paths').HostPathMap> | null} [pathOverrides=null]
 * @param {import('./profiles/antigravity').AntigravityHostProfile} [profile=ANTIGRAVITY_HOST_PROFILE]
 * @returns {HostStatusReport}
 */
function buildStatusReport(pathOverrides = null, profile = ANTIGRAVITY_HOST_PROFILE) {
  const activeProfile = profile || ANTIGRAVITY_HOST_PROFILE;
  const p = { ...resolveHostPaths(process.env, activeProfile), ...(pathOverrides || {}) };
  let manifest = null;
  let manifestReadError = null;
  try {
    manifest = readRegisteredManifest(p.MANIFEST_PATH);
  } catch (err) {
    manifestReadError =
      (err && typeof err.code === 'string' && err.code) || (err && err.message ? err.message : 'ERR_MANIFEST_CORRUPT');
  }
  const { addonHostInstalled, addonHostVersion, addonHostCompatible } = evaluateHostCompatibility(
    p.LOADER_SCRIPT_PATH,
    (manifest && manifest.compatibility && manifest.compatibility.minHostVersion) || MIN_REQUIRED_HOST_VERSION
  );
  const manifestValidation = manifest
    ? validateAddonManifestContract(manifest, p.PLUGINS_ROOT_DIR, {
        expectedHostProfileId: activeProfile.id,
        hostVersion: addonHostVersion,
        checkFilesExist: true,
      })
    : { ok: false, reason: manifestReadError || 'MANIFEST_NOT_FOUND' };

  let settings = null;
  let settingsCorrupted = false;
  let settingsError = null;
  try {
    settings = readTranslatorSettings(p, { strict: true });
  } catch (err) {
    settingsCorrupted = true;
    settingsError = err && err.message ? err.message : 'SETTINGS_FILE_CORRUPTED';
  }
  return {
    version: getPkgVersion(),
    manifestSchema: MANIFEST_SCHEMA_LABEL,
    patchMarker: activeProfile.patchMarker,
    pluginEnabled: isPluginEnabled(p.CONFIG_JSON_PATH, activeProfile.pluginId),
    manifestRegistered: Boolean(manifestValidation.ok),
    manifestValidation,
    addonHostInstalled,
    addonHostVersion,
    addonHostCompatible,
    asarLoaderInstalled: addonHostInstalled,
    settings,
    settingsCorrupted,
    settingsError,
  };
}

function runInstallCommand(p, activeProfile) {
  const reg = registerAddonManifest(p, activeProfile);
  if (!reg.ok) {
    const out = {
      status: CLI_STATUS.FAILED,
      error: reg.reason || 'INVALID_MANIFEST',
      manifest: reg.manifest || null,
      manifestValidation: reg.manifestValidation || { ok: false, reason: reg.reason },
    };
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    process.exitCode = 1;
    return out;
  }
  let settingsInitialized = false;
  if (p.SETTINGS_PATH) {
    const { stat: settingsStat } = inspectSafeSettingsPath(p.SETTINGS_PATH, 'settings');
    if (!settingsStat) {
      saveTranslatorSettings({}, p);
      settingsInitialized = true;
    }
  }
  const minHostVer =
    (reg.manifest && reg.manifest.compatibility && reg.manifest.compatibility.minHostVersion) ||
    MIN_REQUIRED_HOST_VERSION;
  const { addonHostInstalled, addonHostVersion, addonHostCompatible } = evaluateHostCompatibility(
    p.LOADER_SCRIPT_PATH,
    minHostVer
  );
  const out = {
    status: CLI_STATUS.INSTALLED,
    manifestPath: reg.manifestPath,
    manifest: reg.manifest,
    manifestValidation: reg.manifestValidation,
    settingsInitialized,
    addonHostInstalled,
    addonHostVersion,
    addonHostCompatible,
    trustApproveHint: TRUST_APPROVE_HINT,
    ...(addonHostCompatible ? {} : { hostInstallHint: HOST_INSTALL_HINT }),
  };
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  return out;
}

const CLI_USAGE =
  'Usage: node ./scripts/ensure_ko_thought_patch.js [--status|--install|--uninstall|--rollback|--help]\n';
const ALLOWED_CLI_COMMANDS = new Set([
  '--help',
  '-h',
  '--status',
  '--install',
  '--register',
  '--uninstall',
  '--unregister',
  '--rollback',
]);

function resolveSingleCliCommand(argv) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.length === 0) return '--status';
  for (const arg of args) {
    if (!ALLOWED_CLI_COMMANDS.has(arg)) {
      throw new Error(`Unsupported CLI arguments: ${args.join(' ')}`);
    }
  }
  const normalized = Array.from(
    new Set(
      args.map((arg) => {
        if (arg === '-h') return '--help';
        if (arg === '--register') return '--install';
        if (arg === '--unregister') return '--uninstall';
        return arg;
      })
    )
  );
  if (normalized.length > 1) {
    throw new Error(`Conflicting CLI arguments: ${args.join(' ')}`);
  }
  return normalized[0];
}

/**
 * Executes an explicit plugin lifecycle CLI command (`--status`, `--install`, `--uninstall`, `--rollback`, `--help`, `-h`)
 * after asserting the Node.js `>= 24.0.0` runtime requirement.
 *
 * @param {string[]} [argv=process.argv.slice(2)]
 * @param {Partial<import('./paths').HostPathMap> | null} [pathOverrides=null]
 * @param {import('./profiles/antigravity').AntigravityHostProfile} [profile=ANTIGRAVITY_HOST_PROFILE]
 * @param {{ nodeVersion?: string } | null} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function runCli(
  argv = process.argv.slice(2),
  pathOverrides = null,
  profile = ANTIGRAVITY_HOST_PROFILE,
  options = {}
) {
  assertSupportedNodeVersion(options ? options.nodeVersion : undefined);
  const cmd = resolveSingleCliCommand(argv);
  if (cmd === '--help') {
    process.stdout.write(CLI_USAGE);
    return { status: CLI_STATUS.HELP, usage: CLI_USAGE };
  }
  const activeProfile = profile || ANTIGRAVITY_HOST_PROFILE;
  const p = { ...resolveHostPaths(process.env, activeProfile), ...(pathOverrides || {}) };

  if (cmd === '--status') {
    const report = buildStatusReport(p, activeProfile);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return report;
  }

  if (cmd === '--install') {
    return runInstallCommand(p, activeProfile);
  }

  if (cmd === '--uninstall') {
    const manifestRemoved = unregisterAddonManifest(p, activeProfile);
    const settingsRemoved = removeTranslatorSettings(p);
    const out = { status: CLI_STATUS.UNINSTALLED, manifestRemoved, settingsRemoved };
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return out;
  }

  if (cmd === '--rollback') {
    const manifestRemoved = unregisterAddonManifest(p, activeProfile);
    const settingsRemoved = removeTranslatorSettings(p);
    const out = {
      status: CLI_STATUS.MANIFEST_REMOVED_HOST_PRESERVED,
      manifestRemoved,
      settingsRemoved,
      note: 'To roll back app.asar itself, run `addon-host --rollback` in Extenra.',
    };
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return out;
  }

  throw new Error(`Unsupported CLI arguments: ${argv.join(' ')}`);
}

if (require.main === module) {
  runCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`[ko-thought-translator] error: ${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  MIN_REQUIRED_HOST_VERSION,
  MANIFEST_SCHEMA_LABEL,
  buildStatusReport,
  runCli,
};
