'use strict';

/**
 * Pure `AddonManifest.v3` Registry & Diagnostics Adapter (Zero `app.asar` Access — Extenra v5.0.0+).
 *
 * Manages ONLY this plugin's declarative manifest in `<appDir>/addons.d/<pluginId>.json`
 * and reports read-only shared host loader presence (`addon-host-loader.js`).
 * Patching or rolling back `app.asar` is strictly owned by Extenra (`addon-host`).
 */

const fs = require('node:fs');
const path = require('node:path');

const { resolveHostPaths } = require('./paths');
const { ANTIGRAVITY_HOST_PROFILE } = require('./profiles/antigravity');
const {
  inspectSafeSettingsPath,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeFileAtomicSync,
} = require('./config-store');
const {
  lstatNoFollow,
  assertSafeLocalPath,
  assertNoSymlinkAncestors,
} = require('../scripts/fs-safety');

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HOST_PROFILE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SETTINGS_FILE_RE = /^[a-z0-9][a-z0-9._-]{1,63}\.json$/;
const GITHUB_SLUG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const UPDATE_ASSET_NAME_RE = /^[A-Za-z0-9._-]{1,128}$/;
const WINDOWS_DOS_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_SETTINGS_FILES = new Set([
  'trust-policy.json',
  'trusted-sources.json',
  'plugin-sources.json',
  'update-state.json',
  'remote-bridge.json',
  'remote-preferences.json',
  'host-preferences.json',
  'secrets-vault.json',
  'port-allocations.json',
  'host-cli.json',
  'config.json',
  'index.json',
  'build-manifest.json',
  'package.json',
]);
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/**
 * @typedef {object} ManifestValidationResult
 * @property {boolean} ok
 * @property {string} [reason]
 * @property {string} [pluginId]
 * @property {{ rendererScript: string | null }} [resolvedEntries]
 */

/**
 * Parses a strict SemVer 2.0.0 string into major, minor, patch, and optional prerelease identifiers.
 *
 * @param {string} ver
 * @returns {{ major: number, minor: number, patch: number, prerelease: string[] | null } | null}
 */
function parseSemver(ver) {
  if (typeof ver !== 'string') return null;
  const trimmed = ver.trim();
  const m = trimmed.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/);
  if (!m) return null;
  const prerelease = m[4] ? m[4].split('.') : null;
  if (prerelease && prerelease.some((id) => /^\d+$/.test(id) && id.length > 1 && id.startsWith('0'))) {
    return null;
  }
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), prerelease };
}

/**
 * Compares two SemVer 2.0.0 strings (`<0`, `0`, `>0`, or `null` when either input is invalid).
 *
 * @param {string} a
 * @param {string} b
 * @returns {number | null}
 */
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    if (ia === ib) continue;
    const na = /^\d+$/.test(ia);
    const nb = /^\d+$/.test(ib);
    if (na && nb) return Number(ia) - Number(ib);
    if (na) return -1;
    if (nb) return 1;
    return ia < ib ? -1 : 1;
  }
  return 0;
}

function isPathStrictlyInside(parentDir, candidatePath) {
  const rel = path.relative(parentDir, candidatePath);
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function isDirectChildOfDir(dirPath, candidatePath) {
  const rel = path.relative(path.resolve(dirPath), path.resolve(candidatePath));
  return Boolean(rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep));
}

const WINDOWS_RESERVED_ENTRY_BASE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function trimRightDotsAndSpaces(raw) {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === '.' || raw[end - 1] === ' ')) end -= 1;
  return end === raw.length ? raw : raw.slice(0, end);
}

function hasDisallowedEntrySegmentOrColon(relScript) {
  if (relScript.includes(':')) return true;
  for (const rawSeg of relScript.split(/[\\/]+/)) {
    const clean = trimRightDotsAndSpaces(rawSeg);
    const dotPos = clean.indexOf('.');
    const base = trimRightDotsAndSpaces(dotPos === -1 ? clean : clean.slice(0, dotPos));
    if (WINDOWS_RESERVED_ENTRY_BASE_RE.test(base)) return true;
  }
  return false;
}

function validateRelScriptSyntax(relScript) {
  if (typeof relScript !== 'string' || !relScript.trim()) {
    return { ok: false, reason: 'ERR_EMPTY_ENTRY_SCRIPT' };
  }
  const trimmed = relScript.trim();
  const unsafePrefix =
    path.isAbsolute(relScript) ||
    relScript.startsWith('/') ||
    relScript.startsWith('\\') ||
    hasDisallowedEntrySegmentOrColon(relScript) ||
    /^[\\/]{2}/.test(relScript) ||
    /^[\\/]{2}/.test(trimmed) ||
    path.win32.normalize(trimmed).startsWith('\\\\') ||
    relScript.includes('\0');
  if (unsafePrefix) {
    return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
  }
  const normalized = path.normalize(relScript);
  if (normalized.startsWith('..') || normalized.includes(`..${path.sep}`)) {
    return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
  }
  return { ok: true, normalized };
}

function resolveStaticConfinedPaths(normalized, pluginDir, pluginsRootDir) {
  let resolvedRoot = null;
  if (pluginsRootDir !== null && pluginsRootDir !== undefined && pluginsRootDir !== '') {
    try {
      resolvedRoot = assertSafeLocalPath(String(pluginsRootDir), { label: 'pluginsRootDir' });
    } catch (_err) {
      return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPES_ROOT' };
    }
  }
  let resolvedPluginDir;
  let resolvedTarget;
  try {
    resolvedPluginDir = assertSafeLocalPath(String(pluginDir), { label: 'pluginDir' });
    resolvedTarget = assertSafeLocalPath(path.resolve(resolvedPluginDir, normalized), { label: 'entryScript' });
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
  }
  if (!isPathStrictlyInside(resolvedPluginDir, resolvedTarget)) {
    return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
  }
  if (resolvedRoot && !isPathStrictlyInside(resolvedRoot, resolvedPluginDir)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPES_ROOT' };
  }
  return { ok: true, resolvedRoot, resolvedPluginDir, resolvedTarget };
}

function verifyExistingEntryTarget(resolvedTarget) {
  let targetLstat = null;
  try {
    assertNoSymlinkAncestors(resolvedTarget);
    targetLstat = lstatNoFollow(resolvedTarget);
  } catch (err) {
    const msg = err && typeof err.message === 'string' ? err.message : '';
    const reason = msg.startsWith('ERR_RELEASE_SYMLINK_FORBIDDEN')
      ? 'ERR_ENTRY_ESCAPES_PLUGIN_DIR'
      : 'ERR_ENTRY_SCRIPT_NOT_FOUND';
    return { ok: false, reason, resolvedPath: resolvedTarget };
  }
  if (!targetLstat || !targetLstat.isFile()) {
    const reason = targetLstat && targetLstat.isSymbolicLink()
      ? 'ERR_ENTRY_ESCAPES_PLUGIN_DIR'
      : 'ERR_ENTRY_SCRIPT_NOT_FOUND';
    return { ok: false, reason, resolvedPath: resolvedTarget };
  }
  return { ok: true };
}

function verifyConfinedRealPaths(resolvedRoot, resolvedPluginDir, resolvedTarget) {
  try {
    if (resolvedRoot) assertNoSymlinkAncestors(resolvedRoot);
    assertNoSymlinkAncestors(resolvedPluginDir);
  } catch (_err) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
  }
  const targetCheck = verifyExistingEntryTarget(resolvedTarget);
  if (!targetCheck.ok) return targetCheck;
  try {
    const realBase = fs.realpathSync(resolvedPluginDir);
    if (resolvedRoot) {
      const rootStat = lstatNoFollow(resolvedRoot);
      if (rootStat && rootStat.isSymbolicLink()) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
      }
      if (rootStat && !isPathStrictlyInside(fs.realpathSync(resolvedRoot), realBase)) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
      }
    }
    const realTarget = fs.realpathSync(resolvedTarget);
    if (!isPathStrictlyInside(realBase, realTarget)) {
      return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
    }
    return { ok: true, resolvedPath: realTarget };
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_REALPATH_FAILED' };
  }
}

function resolveConfinedScript(relScript, pluginDir, pluginsRootDir, { checkFilesExist = true } = {}) {
  const syntax = validateRelScriptSyntax(relScript);
  if (!syntax.ok) return syntax;
  const confined = resolveStaticConfinedPaths(syntax.normalized, pluginDir, pluginsRootDir);
  if (!confined.ok) return confined;
  if (!checkFilesExist) {
    return { ok: true, resolvedPath: confined.resolvedTarget };
  }
  return verifyConfinedRealPaths(confined.resolvedRoot, confined.resolvedPluginDir, confined.resolvedTarget);
}

function isSafeUpdateAssetName(raw) {
  if (typeof raw !== 'string') return false;
  if (!UPDATE_ASSET_NAME_RE.test(raw) || raw === '.' || raw === '..' || raw.includes('..') || /[. ]$/.test(raw)) {
    return false;
  }
  return !WINDOWS_DOS_DEVICE_RE.test(raw.toLowerCase());
}

function validateUpdateMetadata(update) {
  if (update === undefined) return { ok: true };
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    return { ok: false, reason: 'ERR_INVALID_UPDATE_METADATA' };
  }
  const allowedKeys = new Set(['github', 'assetName', 'checksumAsset', 'channel']);
  for (const key of Object.keys(update)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, reason: 'ERR_INVALID_UPDATE_METADATA' };
    }
  }
  if (update.github !== undefined) {
    if (typeof update.github !== 'string' || !GITHUB_SLUG_RE.test(update.github)) {
      return { ok: false, reason: 'ERR_INVALID_UPDATE_METADATA' };
    }
    const repoPart = update.github.split('/')[1];
    if (repoPart === '.' || repoPart === '..') {
      return { ok: false, reason: 'ERR_INVALID_UPDATE_METADATA' };
    }
  }
  if (update.assetName !== undefined && !isSafeUpdateAssetName(update.assetName)) {
    return { ok: false, reason: 'ERR_INVALID_UPDATE_METADATA' };
  }
  if (update.checksumAsset !== undefined && !isSafeUpdateAssetName(update.checksumAsset)) {
    return { ok: false, reason: 'ERR_INVALID_UPDATE_METADATA' };
  }
  if (update.channel !== undefined && update.channel !== 'stable' && update.channel !== 'prerelease') {
    return { ok: false, reason: 'ERR_INVALID_UPDATE_METADATA' };
  }
  return { ok: true };
}

function validateSettingsBridgeContract(manifest) {
  if (manifest.settingsBridge === undefined) {
    return null;
  }
  const sb = manifest.settingsBridge;
  if (
    !sb ||
    typeof sb !== 'object' ||
    Array.isArray(sb) ||
    typeof sb.fileName !== 'string' ||
    !SETTINGS_FILE_RE.test(sb.fileName) ||
    sb.fileName.includes('..') ||
    RESERVED_SETTINGS_FILES.has(sb.fileName.toLowerCase()) ||
    sb.fileName.toLowerCase().endsWith('.orig.json') ||
    WINDOWS_DOS_DEVICE_RE.test(sb.fileName.toLowerCase())
  ) {
    return { ok: false, reason: 'ERR_INVALID_SETTINGS_BRIDGE' };
  }
  if (
    sb.maxBytes !== undefined &&
    (!Number.isInteger(sb.maxBytes) || sb.maxBytes < 1024 || sb.maxBytes > 262144)
  ) {
    return { ok: false, reason: 'ERR_INVALID_SETTINGS_BRIDGE_MAX_BYTES' };
  }
  if (sb.rejectSecrets !== undefined && typeof sb.rejectSecrets !== 'boolean') {
    return { ok: false, reason: 'ERR_INVALID_SETTINGS_BRIDGE_REJECT_SECRETS' };
  }
  if (manifest.trustLevel !== 'trusted') {
    return { ok: false, reason: 'ERR_RESTRICTED_SETTINGS_BRIDGE_FORBIDDEN' };
  }
  return null;
}

/**
 * Validates an `AddonManifest.v3` object against Extenra v5.0.0+ security, confinement, and compatibility invariants.
 *
 * Rejects any manifest with `schemaVersion !== 3` (`ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION`).
 *
 * @param {Record<string, unknown>} manifest
 * @param {string | null} pluginsRootDir
 * @param {{ expectedHostProfileId?: string | null, compatibleHostProfiles?: string[] | null, hostVersion?: string | null, checkFilesExist?: boolean }} [options]
 * @returns {ManifestValidationResult}
 */
function validateAddonManifestContract(
  manifest,
  pluginsRootDir,
  { expectedHostProfileId = null, compatibleHostProfiles = null, hostVersion = null, checkFilesExist = true } = {}
) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: 'INVALID_MANIFEST_OBJECT' };
  }
  if (manifest.schemaVersion !== 3) {
    return { ok: false, reason: 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION' };
  }
  if (manifest.apiVersion !== undefined && manifest.apiVersion !== 3) {
    return { ok: false, reason: 'ERR_INVALID_API_VERSION' };
  }
  if (
    typeof manifest.pluginId !== 'string' ||
    !PLUGIN_ID_RE.test(manifest.pluginId) ||
    FORBIDDEN_IDS.has(manifest.pluginId) ||
    WINDOWS_DOS_DEVICE_RE.test(manifest.pluginId)
  ) {
    return { ok: false, reason: 'ERR_INVALID_PLUGIN_ID' };
  }
  if (typeof manifest.displayName !== 'string' || !manifest.displayName.trim()) {
    return { ok: false, reason: 'ERR_MISSING_DISPLAY_NAME' };
  }
  if (typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
    return { ok: false, reason: 'ERR_INVALID_VERSION' };
  }
  if (manifest.trustLevel !== undefined && manifest.trustLevel !== 'trusted' && manifest.trustLevel !== 'restricted') {
    return { ok: false, reason: 'ERR_INVALID_TRUST_LEVEL' };
  }
  if (manifest.compatibility && typeof manifest.compatibility === 'object') {
    const compat = manifest.compatibility;
    if (compat.hostProfiles !== undefined) {
      if (
        !Array.isArray(compat.hostProfiles) ||
        compat.hostProfiles.length === 0 ||
        compat.hostProfiles.some((p) => typeof p !== 'string' || !HOST_PROFILE_ID_RE.test(p) || FORBIDDEN_IDS.has(p))
      ) {
        return { ok: false, reason: 'ERR_INVALID_HOST_PROFILES' };
      }
    }
    if (compat.excludeHostProfiles !== undefined) {
      if (
        !Array.isArray(compat.excludeHostProfiles) ||
        compat.excludeHostProfiles.some((p) => typeof p !== 'string' || !HOST_PROFILE_ID_RE.test(p) || FORBIDDEN_IDS.has(p))
      ) {
        return { ok: false, reason: 'ERR_INVALID_EXCLUDE_HOST_PROFILES' };
      }
    }
    if (expectedHostProfileId) {
      if (Array.isArray(compat.excludeHostProfiles) && compat.excludeHostProfiles.includes(expectedHostProfileId)) {
        return { ok: false, reason: 'ERR_INCOMPATIBLE_HOST_PROFILE' };
      }
      if (Array.isArray(compat.hostProfiles) && compat.hostProfiles.length > 0) {
        if (!compat.hostProfiles.includes(expectedHostProfileId)) {
          return { ok: false, reason: 'ERR_INCOMPATIBLE_HOST_PROFILE' };
        }
      } else if (compat.hostProfile && compat.hostProfile !== expectedHostProfileId) {
        const acceptedCompat =
          Array.isArray(compatibleHostProfiles) && compatibleHostProfiles.includes(compat.hostProfile);
        if (!acceptedCompat) {
          return { ok: false, reason: 'ERR_INCOMPATIBLE_HOST_PROFILE' };
        }
      }
    }
  }
  if (manifest.compatibility && manifest.compatibility.minHostVersion !== undefined) {
    const minVer = manifest.compatibility.minHostVersion;
    if (typeof minVer !== 'string' || !parseSemver(minVer)) {
      return { ok: false, reason: 'ERR_INVALID_MIN_HOST_VERSION' };
    }
    if (hostVersion !== null && hostVersion !== undefined) {
      const cmp = compareSemver(hostVersion, minVer);
      if (cmp === null || cmp < 0) {
        return { ok: false, reason: 'ERR_HOST_VERSION_TOO_OLD' };
      }
    }
  }

  const caps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  if (caps.length === 0) {
    return { ok: false, reason: 'ERR_MISSING_CAPABILITIES' };
  }
  const capSet = new Set(caps);
  const entry = manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : null;
  if (!entry) {
    return { ok: false, reason: 'ERR_MISSING_ENTRY' };
  }
  if (capSet.has('mainHook') || entry.mainHookScript) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_FORBIDDEN_IN_V3_PLUGIN' };
  }
  if (capSet.has('renderer') && !entry.rendererScript) {
    return { ok: false, reason: 'ERR_MISSING_RENDERER_ENTRY' };
  }
  if (!capSet.has('renderer') && entry.rendererScript) {
    return { ok: false, reason: 'ERR_UNDECLARED_RENDERER_CAPABILITY' };
  }

  const settingsBridgeErr = validateSettingsBridgeContract(manifest);
  if (settingsBridgeErr) {
    return settingsBridgeErr;
  }

  if (!manifest.isolation || typeof manifest.isolation !== 'object') {
    return { ok: false, reason: 'ERR_MISSING_ISOLATION' };
  }
  if (typeof manifest.isolation.noTranslate !== 'boolean' || typeof manifest.isolation.i18nSelfManaged !== 'boolean') {
    return { ok: false, reason: 'ERR_INVALID_ISOLATION' };
  }

  const slots = Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [];
  for (const s of slots) {
    if (!s || typeof s !== 'object' || !s.slot || !s.slotId) {
      return { ok: false, reason: 'ERR_INVALID_UI_SLOT' };
    }
    if (s.slot === 'document-transform') {
      if (s.shadow === true) {
        return { ok: false, reason: 'ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW' };
      }
      if (s.scope !== 'native-host-only') {
        return { ok: false, reason: 'ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED' };
      }
      if (manifest.isolation.respectsNoTranslate === false) {
        return { ok: false, reason: 'ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE' };
      }
      if (manifest.trustLevel !== 'trusted') {
        return { ok: false, reason: 'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN' };
      }
    }
  }

  if (manifest.permissions !== undefined) {
    const perms = manifest.permissions;
    if (!perms || typeof perms !== 'object' || Array.isArray(perms)) {
      return { ok: false, reason: 'ERR_INVALID_PERMISSIONS' };
    }
    if (perms.dom && perms.dom.documentTransform === true) {
      if (manifest.isolation && manifest.isolation.respectsNoTranslate === false) {
        return { ok: false, reason: 'ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE' };
      }
      if (manifest.trustLevel !== 'trusted') {
        return { ok: false, reason: 'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN' };
      }
    }
    if (perms.net && typeof perms.net === 'object') {
      if (Array.isArray(perms.net.localLoopback) && perms.net.localLoopback.length > 0 && manifest.trustLevel !== 'trusted') {
        return { ok: false, reason: 'ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN' };
      }
    }
    if (perms.secrets !== undefined && perms.secrets !== null) {
      if (manifest.trustLevel !== 'trusted') {
        return { ok: false, reason: 'ERR_RESTRICTED_SECRETS_FORBIDDEN' };
      }
    }
  }

  const updateCheck = validateUpdateMetadata(manifest.update);
  if (!updateCheck.ok) {
    return updateCheck;
  }

  const pluginDir = pluginsRootDir
    ? path.join(pluginsRootDir, manifest.pluginId)
    : path.join('plugins', manifest.pluginId);
  const resolvedEntries = { rendererScript: null };

  if (entry.rendererScript) {
    const res = resolveConfinedScript(entry.rendererScript, pluginDir, pluginsRootDir, {
      checkFilesExist: Boolean(checkFilesExist && pluginsRootDir),
    });
    if (!res.ok) return res;
    resolvedEntries.rendererScript = res.resolvedPath;
  }

  return {
    ok: true,
    pluginId: manifest.pluginId,
    resolvedEntries,
  };
}

function readJsonFileSafe(filePath) {
  if (!filePath) return null;
  const { resolved, stat } = inspectSafeSettingsPath(filePath, 'manifest');
  if (!stat || !stat.isFile()) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch (_err) {
    return null;
  }
}

function loadSourceAddonManifest(sourceManifestPath) {
  const parsed = readJsonFileSafe(sourceManifestPath);
  if (!parsed) {
    throw new Error(`SOURCE_MANIFEST_UNREADABLE:${sourceManifestPath}`);
  }
  return parsed;
}

function readRegisteredManifest(manifestPath) {
  return readJsonFileSafe(manifestPath);
}

function isAddonHostLoaderPresent(loaderScriptPath) {
  if (!loaderScriptPath) return false;
  try {
    const { stat } = inspectSafeSettingsPath(loaderScriptPath, 'loader');
    return Boolean(stat && stat.isFile());
  } catch (_err) {
    return false;
  }
}

function readInstalledAddonHostVersion(loaderScriptPath) {
  if (!loaderScriptPath) return null;
  let src = '';
  try {
    const { resolved, stat } = inspectSafeSettingsPath(loaderScriptPath, 'loader');
    if (!stat || !stat.isFile()) return null;
    src = fs.readFileSync(resolved, 'utf8');
  } catch (_err) {
    return null;
  }
  const cfgMatch = src.match(/const\s+HOST_CFG\s*=\s*(\{[\s\S]*?\});/);
  if (cfgMatch && cfgMatch[1]) {
    try {
      const parsed = JSON.parse(cfgMatch[1]);
      if (parsed && typeof parsed.hostVersion === 'string' && parseSemver(parsed.hostVersion)) {
        return parsed.hostVersion.trim();
      }
    } catch (_parseErr) {}
  }
  const verMatch = src.match(/"hostVersion"\s*:\s*"([^"]+)"/);
  if (verMatch && verMatch[1] && parseSemver(verMatch[1])) {
    return verMatch[1].trim();
  }
  return null;
}

/**
 * Registers the validated source addon manifest into `<appDir>/addons.d/<pluginId>.json` under an exclusive lock.
 *
 * @param {Partial<import('./paths').HostPathMap> | null} [pathOverrides=null]
 * @param {import('./profiles/antigravity').AntigravityHostProfile} [profile=ANTIGRAVITY_HOST_PROFILE]
 * @returns {{ ok: boolean, reason?: string, manifestPath?: string, manifest: Record<string, unknown>, manifestValidation?: ManifestValidationResult }}
 */
function registerAddonManifest(pathOverrides = null, profile = ANTIGRAVITY_HOST_PROFILE) {
  const activeProfile = profile || ANTIGRAVITY_HOST_PROFILE;
  const p = { ...resolveHostPaths(process.env, activeProfile), ...(pathOverrides || {}) };
  const manifest = loadSourceAddonManifest(p.SOURCE_MANIFEST_PATH);

  const lockToken = acquireExclusiveLock(p.ADDONS_LOCK_PATH, 30000);
  if (!lockToken) {
    return { ok: false, reason: 'ERR_ADDONS_LOCK_BUSY', manifest };
  }
  try {
    const validation = validateAddonManifestContract(manifest, p.PLUGINS_ROOT_DIR, {
      expectedHostProfileId: activeProfile.id,
      checkFilesExist: true,
    });
    if (!validation.ok) {
      return { ok: false, reason: validation.reason, manifest, manifestValidation: validation };
    }
    if (!isDirectChildOfDir(p.ADDONS_DIR, p.MANIFEST_PATH)) {
      return { ok: false, reason: 'ERR_INVALID_MANIFEST_PATH', manifest };
    }
    writeFileAtomicSync(p.MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n');
    return {
      ok: true,
      manifestPath: p.MANIFEST_PATH,
      manifest,
      manifestValidation: validation,
    };
  } finally {
    releaseExclusiveLock(p.ADDONS_LOCK_PATH, lockToken);
  }
}

/**
 * Unregisters this plugin's manifest from `<appDir>/addons.d/` without touching shared host files.
 *
 * @param {Partial<import('./paths').HostPathMap> | null} [pathOverrides=null]
 * @param {import('./profiles/antigravity').AntigravityHostProfile} [profile=ANTIGRAVITY_HOST_PROFILE]
 * @returns {boolean}
 */
function unregisterAddonManifest(pathOverrides = null, profile = ANTIGRAVITY_HOST_PROFILE) {
  const activeProfile = profile || ANTIGRAVITY_HOST_PROFILE;
  const p = { ...resolveHostPaths(process.env, activeProfile), ...(pathOverrides || {}) };
  if (!isDirectChildOfDir(p.ADDONS_DIR, p.MANIFEST_PATH)) {
    throw new Error('ERR_INVALID_MANIFEST_PATH');
  }
  const { stat: addonsDirStat } = inspectSafeSettingsPath(p.ADDONS_DIR, 'addonsDir');
  if (addonsDirStat && !addonsDirStat.isDirectory()) {
    throw new Error(`ERR_SETTINGS_NON_DIRECTORY:${p.ADDONS_DIR}`);
  }
  inspectSafeSettingsPath(p.MANIFEST_PATH, 'manifest');
  const lockToken = acquireExclusiveLock(p.ADDONS_LOCK_PATH, 30000);
  if (!lockToken) {
    throw new Error('ERR_ADDONS_LOCK_BUSY');
  }
  try {
    const { resolved, stat } = inspectSafeSettingsPath(p.MANIFEST_PATH, 'manifest');
    if (!stat) return false;
    if (!stat.isFile()) {
      throw new Error(`ERR_SETTINGS_NON_REGULAR_FILE:${resolved}`);
    }
    fs.unlinkSync(resolved);
    return true;
  } finally {
    releaseExclusiveLock(p.ADDONS_LOCK_PATH, lockToken);
  }
}

module.exports = {
  PLUGIN_ID_RE,
  FORBIDDEN_IDS,
  WINDOWS_DOS_DEVICE_RE,
  parseSemver,
  compareSemver,
  validateAddonManifestContract,
  loadSourceAddonManifest,
  readRegisteredManifest,
  isAddonHostLoaderPresent,
  readInstalledAddonHostVersion,
  registerAddonManifest,
  unregisterAddonManifest,
};
