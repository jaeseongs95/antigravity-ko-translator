'use strict';

/**
 * Pure `AddonManifest.v4` Registry & Diagnostics Adapter (Zero `app.asar` Access — Extenra v6.1.0+).
 *
 * Manages ONLY this plugin's declarative manifest in `<appDir>/addons.d/<pluginId>.json`
 * and reports read-only shared host loader presence (`addon-host-loader.js`).
 * Patching or rolling back `app.asar` is strictly owned by Extenra (`addon-host`).
 */

const fs = require('node:fs');
const path = require('node:path');

const { resolveHostPaths } = require('./paths');
const { DANGEROUS_PROTO_KEYS, TRUST_LEVEL, createFrozenMembershipSet } = require('../src/core/enums');
const { hasDangerousProtoKey } = require('../src/core/secret-redactor');
const {
  MANIFEST_SCHEMA_VERSION,
  API_VERSION,
  RENDERER_BUNDLE_FORMAT,
  UPDATE_CHANNEL,
  UI_SLOT_KIND,
  UI_SLOT_SCOPE,
} = require('./enums');
const { parseStrictSemver } = require('./node-version-guard');
const {
  inspectSafeSettingsPath,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeFileAtomicSync,
} = require('./config-store');
const {
  hasControlChar,
  isEscapingRelativePath,
  lstatNoFollow,
  realpathNative,
  assertSafeLocalPath,
  assertNoSymlinkAncestors,
} = require('../scripts/fs-safety');
const { snapshotModularBundle } = require('../scripts/build');

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HOST_PROFILE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const SETTINGS_FILE_RE = /^[a-z0-9][a-z0-9._-]{1,63}\.json$/;
const GITHUB_SLUG_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const UPDATE_ASSET_NAME_RE = /^[A-Za-z0-9._-]{1,128}$/;
const HEX_SHA256_RE = /^[a-f0-9]{64}$/;
const WINDOWS_DOS_DEVICE_RE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\.|$)/i;
const WINDOWS_RESERVED_ENTRY_BASE_RE =
  /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[0-9\u00b9\u00b2\u00b3]|LPT[0-9\u00b9\u00b2\u00b3])$/i;
const BUNDLE_ENTRY_EXT_RE = /\.(?:js|cjs)$/i;
const BUNDLE_TEST_FILE_RE = /\.(?:test|spec)\.(?:js|cjs)$/i;
const FORBIDDEN_IDS = DANGEROUS_PROTO_KEYS;
const RESERVED_SETTINGS_FILES = createFrozenMembershipSet([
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

/**
 * @typedef {object} ManifestValidationResult
 * @property {boolean} ok
 * @property {string} [reason]
 * @property {string} [pluginId]
 * @property {{ rendererBundleRoot: string | null, rendererBundleEntry: string | null, rendererBundleSha256: string | null }} [resolvedEntries]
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
  if (!trimmed || trimmed.startsWith('v') || trimmed.startsWith('V')) return null;
  const parsed = parseStrictSemver(trimmed);
  if (!parsed) return null;
  return { major: parsed.major, minor: parsed.minor, patch: parsed.patch, prerelease: parsed.prerelease };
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
  return Boolean(rel && !isEscapingRelativePath(rel, path.sep) && !path.isAbsolute(rel));
}

function isDirectChildOfDir(dirPath, candidatePath) {
  const rel = path.relative(path.resolve(dirPath), path.resolve(candidatePath));
  return Boolean(rel && !isEscapingRelativePath(rel, path.sep) && !path.isAbsolute(rel) && !rel.includes(path.sep));
}

function trimRightDotsAndSpaces(raw) {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === '.' || raw[end - 1] === ' ')) end -= 1;
  return end === raw.length ? raw : raw.slice(0, end);
}

function hasDisallowedEntrySegmentOrColon(relPath) {
  if (relPath.includes(':') || relPath.includes('\\') || hasControlChar(relPath)) return true;
  for (const rawSeg of relPath.split('/')) {
    if (!rawSeg || rawSeg !== rawSeg.normalize('NFC') || rawSeg.startsWith(' ') || /[. ]$/.test(rawSeg)) return true;
    const dotPos = rawSeg.indexOf('.');
    const base = trimRightDotsAndSpaces(dotPos === -1 ? rawSeg : rawSeg.slice(0, dotPos));
    if (WINDOWS_RESERVED_ENTRY_BASE_RE.test(base)) return true;
  }
  return false;
}

function validateRelPathSyntax(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    return { ok: false, reason: 'ERR_EMPTY_ENTRY_SCRIPT' };
  }
  if (relPath !== relPath.trim() || hasControlChar(relPath)) {
    return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
  }
  const trimmed = relPath;
  const unsafePrefix =
    path.isAbsolute(relPath) ||
    relPath.startsWith('/') ||
    relPath.startsWith('\\') ||
    hasDisallowedEntrySegmentOrColon(relPath) ||
    /^[\\/]{2}/.test(relPath) ||
    /^[\\/]{2}/.test(trimmed) ||
    path.win32.normalize(trimmed).startsWith('\\\\') ||
    relPath.includes('\0');
  if (unsafePrefix) {
    return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
  }
  const normalized = path.normalize(relPath);
  if (
    normalized === '.' ||
    isEscapingRelativePath(normalized, path.sep) ||
    normalized.includes(`..${path.sep}`)
  ) {
    return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
  }
  return { ok: true, normalized };
}

function validateBundleSpecPaths(bundleSpec) {
  if (!bundleSpec || typeof bundleSpec !== 'object' || Array.isArray(bundleSpec)) {
    return { ok: false, reason: 'ERR_MISSING_RENDERER_ENTRY' };
  }
  if (bundleSpec.format !== RENDERER_BUNDLE_FORMAT.CJS) {
    return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
  }
  const rootSyn = validateRelPathSyntax(bundleSpec.rootDir);
  if (!rootSyn.ok) return rootSyn;
  const entrySyn = validateRelPathSyntax(bundleSpec.entryFile);
  if (!entrySyn.ok) return entrySyn;
  const entryPosix = entrySyn.normalized.replaceAll('\\', '/');
  if (!BUNDLE_ENTRY_EXT_RE.test(entryPosix) || BUNDLE_TEST_FILE_RE.test(entryPosix)) {
    return { ok: false, reason: 'ERR_BUNDLE_UNSAFE_PATH' };
  }
  const rootPosix = rootSyn.normalized.replaceAll('\\', '/').toLowerCase();
  if (rootPosix === 'data' || rootPosix.startsWith('data/')) {
    return { ok: false, reason: 'ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN' };
  }
  return { ok: true, rootNormalized: rootSyn.normalized, entryNormalized: entrySyn.normalized };
}

function resolveSafePluginBundlePaths(pluginDir, pluginsRootDir, rootNormalized, entryNormalized) {
  let resolvedRoot = null;
  if (pluginsRootDir !== null && pluginsRootDir !== undefined && pluginsRootDir !== '') {
    try {
      resolvedRoot = assertSafeLocalPath(String(pluginsRootDir), { label: 'pluginsRootDir' });
    } catch (_err) {
      return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPES_ROOT' };
    }
  }
  let resolvedPluginDir;
  let resolvedBundleRoot;
  let resolvedBundleEntry;
  try {
    resolvedPluginDir = assertSafeLocalPath(String(pluginDir), { label: 'pluginDir' });
    resolvedBundleRoot = assertSafeLocalPath(path.resolve(resolvedPluginDir, rootNormalized), { label: 'bundleRoot' });
    resolvedBundleEntry = assertSafeLocalPath(path.resolve(resolvedBundleRoot, entryNormalized), { label: 'bundleEntry' });
  } catch (_err) {
    return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
  }
  if (!isPathStrictlyInside(resolvedPluginDir, resolvedBundleRoot) || !isPathStrictlyInside(resolvedBundleRoot, resolvedBundleEntry)) {
    return { ok: false, reason: 'ERR_ENTRY_ESCAPES_PLUGIN_DIR' };
  }
  if (resolvedRoot && !isPathStrictlyInside(resolvedRoot, resolvedPluginDir)) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_ESCAPES_ROOT' };
  }
  return { ok: true, resolvedRoot, resolvedPluginDir, resolvedBundleRoot, resolvedBundleEntry };
}

function checkPluginDirNoSymlinkEscape(resolvedRoot, resolvedPluginDir) {
  try {
    if (resolvedRoot) assertNoSymlinkAncestors(resolvedRoot);
    assertNoSymlinkAncestors(resolvedPluginDir);
    if (!resolvedRoot) return null;
    const rootStat = lstatNoFollow(resolvedRoot);
    if (rootStat && rootStat.isSymbolicLink()) return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
    if (rootStat && !isPathStrictlyInside(realpathNative(resolvedRoot), realpathNative(resolvedPluginDir))) {
      return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
    }
    return null;
  } catch (_err) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_SYMLINK_ESCAPE' };
  }
}

function mapBundleSnapshotError(err) {
  let code = err && typeof err.code === 'string' && err.code.startsWith('ERR_') ? err.code : '';
  if (!code) {
    const raw = err && typeof err.message === 'string' ? err.message : '';
    const colon = raw.indexOf(':');
    code = colon > 0 ? raw.slice(0, colon) : raw;
  }
  if (code === 'ERR_BUNDLE_SYMLINK_ESCAPE') return 'ERR_ENTRY_ESCAPES_PLUGIN_DIR';
  if (code === 'ERR_BUNDLE_ROOT_NOT_FOUND' || code === 'ERR_BUNDLE_MODULE_NOT_FOUND') {
    return 'ERR_ENTRY_SCRIPT_NOT_FOUND';
  }
  return code || 'ERR_BUNDLE_SNAPSHOT_FAILED';
}

function resolveConfinedBundleSpec(bundleSpec, pluginDir, pluginsRootDir, { checkFilesExist = true, expectedSha = null } = {}) {
  const syntaxRes = validateBundleSpecPaths(bundleSpec);
  if (!syntaxRes.ok) return syntaxRes;

  const pathRes = resolveSafePluginBundlePaths(pluginDir, pluginsRootDir, syntaxRes.rootNormalized, syntaxRes.entryNormalized);
  if (!pathRes.ok) return pathRes;

  if (!checkFilesExist) {
    return {
      ok: true,
      rendererBundleRoot: pathRes.resolvedBundleRoot,
      rendererBundleEntry: pathRes.resolvedBundleEntry,
      rendererBundleSha256: expectedSha,
    };
  }

  const symlinkErr = checkPluginDirNoSymlinkEscape(pathRes.resolvedRoot, pathRes.resolvedPluginDir);
  if (symlinkErr) return symlinkErr;

  let snap;
  try {
    snap = snapshotModularBundle(pathRes.resolvedPluginDir, bundleSpec);
  } catch (err) {
    return { ok: false, reason: mapBundleSnapshotError(err) };
  }
  if (expectedSha && snap.bundleSha256 !== expectedSha) {
    return { ok: false, reason: 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH' };
  }
  return {
    ok: true,
    rendererBundleRoot: realpathNative(pathRes.resolvedBundleRoot),
    rendererBundleEntry: realpathNative(pathRes.resolvedBundleEntry),
    rendererBundleSha256: snap.bundleSha256,
  };
}

function isSafeUpdateAssetName(raw) {
  if (typeof raw !== 'string') return false;
  if (
    raw !== raw.trim() ||
    hasControlChar(raw) ||
    raw.startsWith(' ') ||
    !UPDATE_ASSET_NAME_RE.test(raw) ||
    raw === '.' ||
    raw === '..' ||
    raw.includes('..') ||
    /[. ]$/.test(raw)
  ) {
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
  if (
    update.channel !== undefined &&
    update.channel !== UPDATE_CHANNEL.STABLE &&
    update.channel !== UPDATE_CHANNEL.PRERELEASE
  ) {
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
  if (manifest.trustLevel !== TRUST_LEVEL.TRUSTED) {
    return { ok: false, reason: 'ERR_RESTRICTED_SETTINGS_BRIDGE_FORBIDDEN' };
  }
  return null;
}

function validateIntegrityContract(manifest) {
  if (manifest.integrity === undefined) {
    return { ok: true, expectedSha: null };
  }
  const integrity = manifest.integrity;
  if (!integrity || typeof integrity !== 'object' || Array.isArray(integrity)) {
    return { ok: false, reason: 'ERR_MANIFEST_SCHEMA_INVALID' };
  }
  if (integrity.rendererSha256 !== undefined) {
    return { ok: false, reason: 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION' };
  }
  if (integrity.rendererBundleSha256 !== undefined) {
    const rawSha = integrity.rendererBundleSha256;
    if (typeof rawSha !== 'string' || !HEX_SHA256_RE.test(rawSha.trim().toLowerCase())) {
      return { ok: false, reason: 'ERR_MANIFEST_SCHEMA_INVALID' };
    }
    return { ok: true, expectedSha: rawSha.trim().toLowerCase() };
  }
  return { ok: true, expectedSha: null };
}

function validateCompatibilityContract(manifest, expectedHostProfileId, compatibleHostProfiles, hostVersion) {
  if (!manifest.compatibility || typeof manifest.compatibility !== 'object') {
    return null;
  }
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
  if (compat.minHostVersion !== undefined) {
    const minVer = compat.minHostVersion;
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
  return null;
}

function validateUiSlotsAndPermissions(manifest) {
  const slots = Array.isArray(manifest.uiSlots) ? manifest.uiSlots : [];
  for (const s of slots) {
    if (!s || typeof s !== 'object' || !s.slot || !s.slotId) {
      return { ok: false, reason: 'ERR_INVALID_UI_SLOT' };
    }
    if (s.slot === UI_SLOT_KIND.DOCUMENT_TRANSFORM) {
      if (s.shadow === true) return { ok: false, reason: 'ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW' };
      if (s.scope !== UI_SLOT_SCOPE.NATIVE_HOST_ONLY) return { ok: false, reason: 'ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED' };
      if (manifest.isolation.respectsNoTranslate === false) {
        return { ok: false, reason: 'ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE' };
      }
      if (manifest.trustLevel !== TRUST_LEVEL.TRUSTED) {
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
      if (manifest.trustLevel !== TRUST_LEVEL.TRUSTED) {
        return { ok: false, reason: 'ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN' };
      }
    }
    if (perms.net && typeof perms.net === 'object') {
      if (Array.isArray(perms.net.localLoopback) && perms.net.localLoopback.length > 0 && manifest.trustLevel !== TRUST_LEVEL.TRUSTED) {
        return { ok: false, reason: 'ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN' };
      }
    }
    if (perms.secrets !== undefined && perms.secrets !== null && manifest.trustLevel !== TRUST_LEVEL.TRUSTED) {
      return { ok: false, reason: 'ERR_RESTRICTED_SECRETS_FORBIDDEN' };
    }
  }
  return null;
}

function validateManifestIdentity(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, reason: 'INVALID_MANIFEST_OBJECT' };
  }
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION.V4) {
    return { ok: false, reason: 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION' };
  }
  if (manifest.apiVersion !== undefined && manifest.apiVersion !== API_VERSION.V3) {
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
  if (manifest.pluginId === 'host' || manifest.pluginId.startsWith('host.')) {
    return { ok: false, reason: 'ERR_FORBIDDEN_PLUGIN_ID' };
  }
  if (typeof manifest.displayName !== 'string' || !manifest.displayName.trim()) {
    return { ok: false, reason: 'ERR_MISSING_DISPLAY_NAME' };
  }
  if (typeof manifest.version !== 'string' || !parseSemver(manifest.version)) {
    return { ok: false, reason: 'ERR_INVALID_VERSION' };
  }
  if (
    manifest.trustLevel !== undefined &&
    manifest.trustLevel !== TRUST_LEVEL.TRUSTED &&
    manifest.trustLevel !== TRUST_LEVEL.RESTRICTED
  ) {
    return { ok: false, reason: 'ERR_INVALID_TRUST_LEVEL' };
  }
  return null;
}

/**
 * Validates an `AddonManifest.v4` object against Extenra v6.0.0+ modular bundle security,
 * confinement, integrity, and compatibility invariants.
 *
 * Rejects any manifest with `schemaVersion !== 4` or legacy `entry.rendererScript` fail-closed.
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
  const idErr = validateManifestIdentity(manifest);
  if (idErr) return idErr;

  const compatErr = validateCompatibilityContract(manifest, expectedHostProfileId, compatibleHostProfiles, hostVersion);
  if (compatErr) return compatErr;

  const caps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  if (caps.length === 0) return { ok: false, reason: 'ERR_MISSING_CAPABILITIES' };
  const capSet = new Set(caps);
  const entry = manifest.entry && typeof manifest.entry === 'object' ? manifest.entry : null;
  if (!entry) return { ok: false, reason: 'ERR_MISSING_ENTRY' };
  if (entry.rendererScript !== undefined) return { ok: false, reason: 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION' };
  if (capSet.has('mainHook') || entry.mainHookScript || entry.mainHookBundle) {
    return { ok: false, reason: 'ERR_MAIN_HOOK_FORBIDDEN_IN_V4_PLUGIN' };
  }
  if (capSet.has('renderer') && !entry.rendererBundle) return { ok: false, reason: 'ERR_MISSING_RENDERER_ENTRY' };
  if (!capSet.has('renderer') && entry.rendererBundle) {
    return { ok: false, reason: 'ERR_UNDECLARED_RENDERER_CAPABILITY' };
  }

  const integrityCheck = validateIntegrityContract(manifest);
  if (!integrityCheck.ok) return integrityCheck;

  const settingsBridgeErr = validateSettingsBridgeContract(manifest);
  if (settingsBridgeErr) return settingsBridgeErr;

  if (!manifest.isolation || typeof manifest.isolation !== 'object') {
    return { ok: false, reason: 'ERR_MISSING_ISOLATION' };
  }
  if (typeof manifest.isolation.noTranslate !== 'boolean' || typeof manifest.isolation.i18nSelfManaged !== 'boolean') {
    return { ok: false, reason: 'ERR_INVALID_ISOLATION' };
  }

  const uiPermErr = validateUiSlotsAndPermissions(manifest);
  if (uiPermErr) return uiPermErr;

  const updateCheck = validateUpdateMetadata(manifest.update);
  if (!updateCheck.ok) return updateCheck;

  const pluginDir = pluginsRootDir
    ? path.join(pluginsRootDir, manifest.pluginId)
    : path.join('plugins', manifest.pluginId);
  const resolvedEntries = { rendererBundleRoot: null, rendererBundleEntry: null, rendererBundleSha256: null };

  if (entry.rendererBundle) {
    const res = resolveConfinedBundleSpec(entry.rendererBundle, pluginDir, pluginsRootDir, {
      checkFilesExist: Boolean(checkFilesExist && pluginsRootDir),
      expectedSha: integrityCheck.expectedSha,
    });
    if (!res.ok) return res;
    resolvedEntries.rendererBundleRoot = res.rendererBundleRoot;
    resolvedEntries.rendererBundleEntry = res.rendererBundleEntry;
    resolvedEntries.rendererBundleSha256 = res.rendererBundleSha256;
  }

  return {
    ok: true,
    pluginId: manifest.pluginId,
    resolvedEntries,
  };
}

function readJsonFileStrictOrNull(filePath) {
  if (!filePath) return null;
  const { resolved, stat } = inspectSafeSettingsPath(filePath, 'manifest');
  if (!stat) return null;
  if (!stat.isFile()) {
    const nonFileErr = new Error(`ERR_MANIFEST_CORRUPT:${resolved}`);
    nonFileErr.code = 'ERR_MANIFEST_CORRUPT';
    throw nonFileErr;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    const parseErr = new Error(`ERR_MANIFEST_CORRUPT:${resolved}`, { cause: err });
    parseErr.code = 'ERR_MANIFEST_CORRUPT';
    throw parseErr;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || hasDangerousProtoKey(parsed)) {
    const shapeErr = new Error(`ERR_MANIFEST_CORRUPT:${resolved}`);
    shapeErr.code = 'ERR_MANIFEST_CORRUPT';
    throw shapeErr;
  }
  return parsed;
}

function loadSourceAddonManifest(sourceManifestPath) {
  let parsed;
  try {
    parsed = readJsonFileStrictOrNull(sourceManifestPath);
  } catch (err) {
    if (err && typeof err.message === 'string' && /^ERR_(?:SETTINGS|RELEASE)_/.test(err.message)) {
      throw err;
    }
    const wrapped = new Error(`SOURCE_MANIFEST_UNREADABLE:${sourceManifestPath}`, { cause: err });
    wrapped.code = err && err.code ? err.code : 'ERR_MANIFEST_CORRUPT';
    throw wrapped;
  }
  if (!parsed) {
    const missingErr = new Error(`SOURCE_MANIFEST_UNREADABLE:${sourceManifestPath}`);
    missingErr.code = 'MANIFEST_NOT_FOUND';
    throw missingErr;
  }
  return parsed;
}

function readRegisteredManifest(manifestPath) {
  return readJsonFileStrictOrNull(manifestPath);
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
    } catch (_parseErr) {
      // HOST_CFG object literal may contain non-JSON syntax; fall through to hostVersion regex match.
    }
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
 * @param {Record<string, unknown> | null} [profile=null]
 * @returns {{ ok: boolean, reason?: string, manifestPath?: string, manifest: Record<string, unknown>, manifestValidation?: ManifestValidationResult }}
 */
function registerAddonManifest(pathOverrides = null, profile = null) {
  const activeProfile = profile && typeof profile === 'object' ? profile : undefined;
  const p = { ...resolveHostPaths(process.env, activeProfile), ...(pathOverrides || {}) };
  const expectedHostProfileId =
    (activeProfile && typeof activeProfile.id === 'string' && activeProfile.id) ||
    (typeof p.HOST_PROFILE_ID === 'string' && p.HOST_PROFILE_ID) ||
    undefined;
  const manifest = loadSourceAddonManifest(p.SOURCE_MANIFEST_PATH);

  const lockToken = acquireExclusiveLock(p.ADDONS_LOCK_PATH, 30000);
  if (!lockToken) {
    return { ok: false, reason: 'ERR_ADDONS_LOCK_BUSY', manifest };
  }
  try {
    const validation = validateAddonManifestContract(manifest, p.PLUGINS_ROOT_DIR, {
      expectedHostProfileId,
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
 * @param {Record<string, unknown> | null} [profile=null]
 * @returns {boolean}
 */
function unregisterAddonManifest(pathOverrides = null, profile = null) {
  const activeProfile = profile && typeof profile === 'object' ? profile : undefined;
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
