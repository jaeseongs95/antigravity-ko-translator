'use strict';

/**
 * Isolated Settings Store for `~/.gemini/antigravity/ko_translator_settings.json`.
 *
 * - Fail-closed exclusive file lock on writes (never falls back to lockless overwrite).
 * - Atomic temp-file + rename persistence.
 * - Read-only `isPluginEnabled` check against `~/.gemini/config/config.json` (never writes to `config.json`).
 * - NEVER touches Antigravity host internal storage.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { resolveHostPaths, PLUGIN_ID } = require('./paths');
const {
  DEFAULT_PROVIDER_ID,
  PROVIDER_ALIAS_MAP,
  LOCAL_LLM_FORMAT,
  LOCAL_LLM_FORMAT_ALIAS,
  DANGEROUS_PROTO_KEYS,
  createFrozenMembershipSet,
  hasOwn,
} = require('../src/core/enums');
const {
  lstatNoFollow,
  lstatNoFollowBigInt,
  assertSafeLocalPath,
  assertNoSymlinkAncestors,
  ensureSafeDirectorySync,
} = require('../scripts/fs-safety');
const { DEFAULT_LLM_CONFIG, DEFAULT_CLOUD_API_CONFIG } = require('../src/adapters/translators/default-providers');
const {
  resolveKnownCloudPresetId,
  normalizeCloudPresetId,
  validateCloudApiConfig,
} = require('../src/adapters/translators/cloud-api');
const { stripTrailingSlashes, validateTranslationEndpointUrl } = require('../src/adapters/translators/endpoint-validator');
const { validateCustomProviderSpec } = require('../src/adapters/translators/custom-provider');
const {
  SECRET_HEADER_RE,
  SECRET_QUERY_RE,
  isPlainRecordObject,
  hasForbiddenSecretUrlParam,
  hasDangerousProtoKey,
  findForbiddenSecretHeaderKey,
  findForbiddenSecretKey,
  findForbiddenSecretKeyDeep,
} = require('../src/core/secret-redactor');

const activeLockReleases = new Map();

const DEFAULT_SETTINGS = Object.freeze({
  schemaVersion: 1,
  enabled: true,
  translateThinking: true,
  showThinking: true,
  translateStaticUi: true,
  provider: DEFAULT_PROVIDER_ID,
  llmConfig: DEFAULT_LLM_CONFIG,
  cloudApiConfig: DEFAULT_CLOUD_API_CONFIG,
  customProviders: Object.freeze([]),
});

const TRANSIENT_FS_ERROR_CODES = createFrozenMembershipSet(['EPERM', 'EBUSY', 'EACCES']);
const LOCK_OWNER_FILE = 'owner.token';
const RENAME_RETRY_DELAYS_MS = Object.freeze([30, 60, 120, 240]);
const DANGEROUS_JSON_KEYS = DANGEROUS_PROTO_KEYS;

function syncSleepMs(delayMs) {
  const ms = Math.max(0, Math.floor(Number(delayMs) || 0));
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_err) {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

function hasDangerousJsonKey(value) {
  return hasDangerousProtoKey(value);
}

function parseSafeJson(rawText) {
  let dangerous = false;
  const parsed = JSON.parse(rawText, (key, value) => {
    if (DANGEROUS_JSON_KEYS.has(key)) {
      dangerous = true;
    }
    return value;
  });
  if (dangerous || hasDangerousJsonKey(parsed)) {
    throw new Error('ERR_UNSAFE_JSON_PROTO_KEY');
  }
  return parsed;
}

function createSettingsError(code, message, options) {
  const err = options ? new Error(message || code, options) : new Error(message || code);
  err.code = code;
  return err;
}

function mapSettingsFsError(err) {
  const rawCode = err && typeof err.code === 'string' ? err.code : '';
  const msg = err && typeof err.message === 'string' ? err.message : '';
  if (rawCode.startsWith('ERR_RELEASE_')) {
    const mappedCode = rawCode.replace(/^ERR_RELEASE_/, 'ERR_SETTINGS_');
    const mappedMsg = msg.startsWith('ERR_RELEASE_') ? msg.replace(/^ERR_RELEASE_/, 'ERR_SETTINGS_') : mappedCode;
    return createSettingsError(mappedCode, mappedMsg, { cause: err });
  }
  if (msg.startsWith('ERR_RELEASE_')) {
    const mapped = msg.replace(/^ERR_RELEASE_/, 'ERR_SETTINGS_');
    const codeEnd = mapped.indexOf(':');
    return createSettingsError(codeEnd > 0 ? mapped.slice(0, codeEnd) : mapped, mapped, { cause: err });
  }
  return err;
}

function inspectSafeSettingsPath(rawPath, label = 'settings') {
  try {
    const resolved = assertSafeLocalPath(rawPath, { label });
    assertNoSymlinkAncestors(resolved);
    const stat = lstatNoFollow(resolved);
    return { resolved, stat };
  } catch (err) {
    throw mapSettingsFsError(err);
  }
}

function ensureSafeSettingsDirSync(rawDirPath, label = 'settingsDir') {
  try {
    return ensureSafeDirectorySync(rawDirPath, { label });
  } catch (err) {
    throw mapSettingsFsError(err);
  }
}

function writeLockOwnerToken(lockPath, token) {
  const ownerPath = path.join(lockPath, LOCK_OWNER_FILE);
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(ownerPath, flags, 0o600);
  try {
    fs.writeFileSync(fd, token, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function readLockOwnerToken(lockPath) {
  const ownerPath = path.join(lockPath, LOCK_OWNER_FILE);
  const ownerStat = lstatNoFollow(ownerPath);
  if (!ownerStat || ownerStat.isSymbolicLink() || !ownerStat.isFile()) return null;
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(ownerPath, flags);
  try {
    return fs.readFileSync(fd, 'utf8').trim();
  } finally {
    fs.closeSync(fd);
  }
}

function removeLockEntryStrict(lockPath, lockStat) {
  if (lockStat.isFile()) {
    fs.unlinkSync(lockPath);
  } else if (lockStat.isDirectory()) {
    fs.rmSync(lockPath, { recursive: true, force: false });
  } else {
    return false;
  }
  return true;
}

function releaseReclaimGuard(reclaimPath, reclaimToken) {
  if (!reclaimToken) return;
  try {
    const st = lstatNoFollow(reclaimPath);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
    if (readLockOwnerToken(reclaimPath) !== reclaimToken) return;
    const ownerPath = path.join(reclaimPath, LOCK_OWNER_FILE);
    fs.unlinkSync(ownerPath);
    fs.rmSync(reclaimPath, { recursive: true, force: false });
  } catch (_err) {
    // Best-effort reclaim guard release; never mask the primary lock operation outcome.
  }
}

function acquireReclaimGuard(reclaimPath, staleMs, { maxRetries = 8, retryDelayMs = 15 } = {}) {
  const reclaimStaleMs = Math.max(staleMs * 2, 4000);
  for (let i = 0; i <= maxRetries; i += 1) {
    try {
      const existing = lstatNoFollow(reclaimPath);
      if (existing) {
        if (existing.isSymbolicLink()) return null;
        if (Date.now() - existing.mtimeMs > reclaimStaleMs && existing.isDirectory()) {
          const tombstone = `${reclaimPath}.tomb.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
          try {
            fs.renameSync(reclaimPath, tombstone);
            fs.rmSync(tombstone, { recursive: true, force: false });
          } catch (_tombErr) {
            // Another process already moved or cleared the expired reclaim guard; retry.
          }
        } else {
          if (i < maxRetries) syncSleepMs(retryDelayMs * (i + 1));
          continue;
        }
      }
      fs.mkdirSync(reclaimPath, { mode: 0o700 });
      const reclaimToken = crypto.randomBytes(12).toString('hex');
      try {
        writeLockOwnerToken(reclaimPath, reclaimToken);
      } catch (writeErr) {
        try {
          fs.rmSync(reclaimPath, { recursive: true, force: false });
        } catch (_rmErr) {
          // Preserve writeErr as the primary failure after best-effort reclaim guard cleanup.
        }
        throw writeErr;
      }
      return reclaimToken;
    } catch (err) {
      const retryable =
        err &&
        (err.code === 'EEXIST' ||
          err.code === 'ENOENT' ||
          (typeof err.code === 'string' && TRANSIENT_FS_ERROR_CODES.has(err.code)));
      if (retryable && i < maxRetries) {
        syncSleepMs(retryDelayMs * (i + 1));
        continue;
      }
      return null;
    }
  }
  return null;
}

function finalizeAcquiredLock(lockPath, token) {
  const release = () => {
    releaseOwnedLockDir(lockPath, token);
  };
  activeLockReleases.set(token, { lockPath, release });
  return token;
}

function createLockDirWithOwner(lockPath) {
  fs.mkdirSync(lockPath, { mode: 0o700 });
  const token = crypto.randomBytes(12).toString('hex');
  try {
    writeLockOwnerToken(lockPath, token);
  } catch (writeErr) {
    try {
      fs.rmSync(lockPath, { recursive: true, force: false });
    } catch (_rmErr) {
      // Preserve writeErr as the primary failure after best-effort dir cleanup.
    }
    throw writeErr;
  }
  return token;
}

function removeLockDirWithRetry(lockPath, maxAttempts = 5) {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      fs.rmSync(lockPath, { recursive: true, force: false });
      return true;
    } catch (err) {
      if (err && err.code === 'ENOENT') return true;
      const retryable =
        err &&
        typeof err.code === 'string' &&
        (TRANSIENT_FS_ERROR_CODES.has(err.code) || err.code === 'ENOTEMPTY');
      if (retryable && attempt + 1 < maxAttempts) {
        syncSleepMs(15 * (attempt + 1));
        continue;
      }
      return false;
    }
  }
  return false;
}

function releaseOwnedLockDir(lockPath, token) {
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimToken = acquireReclaimGuard(reclaimPath, 15000, { maxRetries: 12, retryDelayMs: 15 });
  if (!reclaimToken) return false;
  try {
    const st = lstatNoFollow(lockPath);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return true;
    const stored = readLockOwnerToken(lockPath);
    if (stored !== token) return true;
    const ownerPath = path.join(lockPath, LOCK_OWNER_FILE);
    // Remove the directory recursively only after verifying ownership while holding the reclaim guard,
    // retrying transient Windows EBUSY/EPERM without leaving an ownerless orphan lock directory behind.
    if (removeLockDirWithRetry(lockPath)) {
      return true;
    }
    try {
      fs.unlinkSync(ownerPath);
    } catch (_unlinkErr) {
      // Owner file already absent or locked; fall through to final rm retry.
    }
    return removeLockDirWithRetry(lockPath, 3);
  } finally {
    releaseReclaimGuard(reclaimPath, reclaimToken);
  }
}

function tryReclaimStaleAndAcquire(lockPath, observedBigStat, effectiveStaleMs) {
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimToken = acquireReclaimGuard(reclaimPath, effectiveStaleMs);
  if (!reclaimToken) return null;
  try {
    const rechecked = lstatNoFollowBigInt(lockPath);
    if (rechecked) {
      if (rechecked.isSymbolicLink()) return null;
      const stillStale = Date.now() - Number(rechecked.mtimeMs) > effectiveStaleMs;
      if (!stillStale || rechecked.ino !== observedBigStat.ino || rechecked.dev !== observedBigStat.dev) {
        return null;
      }
      if (!removeLockEntryStrict(lockPath, rechecked)) return null;
    }
    const token = createLockDirWithOwner(lockPath);
    return finalizeAcquiredLock(lockPath, token);
  } finally {
    releaseReclaimGuard(reclaimPath, reclaimToken);
  }
}

function acquireExclusiveLock(lockPath, staleMs = 15000, { maxRetries = 4, retryDelayMs = 40 } = {}) {
  if (!lockPath) return null;
  const effectiveStaleMs = Math.max(Number(staleMs) || 15000, 2000);
  const attempts = Math.max(1, Number.isInteger(maxRetries) ? maxRetries + 1 : 5);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      ensureSafeSettingsDirSync(path.dirname(lockPath), 'lockDir');
      // Reject symlink/junction lockPath or sentinel target directly via lstat (no existsSync precheck to avoid dangling-symlink bypass).
      const sentinelStat = lstatNoFollow(`${lockPath}.target`);
      if (sentinelStat && (sentinelStat.isSymbolicLink() || sentinelStat.isDirectory())) {
        return null;
      }
      const lockStat = lstatNoFollowBigInt(lockPath);
      if (lockStat) {
        if (lockStat.isSymbolicLink()) return null;
        const isStale = Date.now() - Number(lockStat.mtimeMs) > effectiveStaleMs;
        if (!isStale) {
          if (attempt + 1 < attempts) {
            syncSleepMs(retryDelayMs * (attempt + 1));
            continue;
          }
          return null;
        }
        const reclaimedToken = tryReclaimStaleAndAcquire(lockPath, lockStat, effectiveStaleMs);
        if (reclaimedToken) return reclaimedToken;
        if (attempt + 1 < attempts) {
          syncSleepMs(retryDelayMs * (attempt + 1));
          continue;
        }
        return null;
      }
      // Atomic directory creation (POSIX & Windows NTFS) — fails with EEXIST if another process raced us.
      const token = createLockDirWithOwner(lockPath);
      return finalizeAcquiredLock(lockPath, token);
    } catch (err) {
      const code = err && typeof err.code === 'string' ? err.code : '';
      const isRetryable =
        err &&
        !code.startsWith('ERR_SETTINGS_') &&
        (code === 'EEXIST' || (code !== '' && TRANSIENT_FS_ERROR_CODES.has(code)));
      if (isRetryable && attempt + 1 < attempts) {
        syncSleepMs(retryDelayMs * (attempt + 1));
        continue;
      }
      return null;
    }
  }
  return null;
}

function releaseExclusiveLock(lockPath, token) {
  if (!token) return;
  const entry = activeLockReleases.get(token);
  if (!entry) return;
  if (lockPath && entry.lockPath !== lockPath) return;
  let released = false;
  try {
    released = Boolean(entry.release());
  } catch (_err) {
    // Best-effort lock release during finally teardown; never mask the primary operation result/error.
    released = false;
  }
  if (released) {
    activeLockReleases.delete(token);
  }
}

function writeFileAtomicSync(targetPath, content) {
  const { resolved, stat: existingStat } = inspectSafeSettingsPath(targetPath, 'settings');
  if (existingStat && !existingStat.isFile()) {
    throw createSettingsError('ERR_SETTINGS_NON_REGULAR_FILE', `ERR_SETTINGS_NON_REGULAR_FILE:${resolved}`);
  }
  ensureSafeSettingsDirSync(path.dirname(resolved), 'settingsDir');
  const tmpPath = `${resolved}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    const openFlags =
      fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW || 0);
    const fd = fs.openSync(tmpPath, openFlags, 0o600);
    try {
      fs.writeFileSync(fd, content, 'utf8');
    } finally {
      fs.closeSync(fd);
    }
    let lastRenameErr = null;
    for (let attempt = 0; attempt <= RENAME_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        const recheckStat = lstatNoFollow(resolved);
        if (recheckStat && (recheckStat.isSymbolicLink() || !recheckStat.isFile())) {
          throw createSettingsError('ERR_SETTINGS_SYMLINK_FORBIDDEN', `ERR_SETTINGS_SYMLINK_FORBIDDEN:${resolved}`);
        }
        fs.renameSync(tmpPath, resolved);
        lastRenameErr = null;
        break;
      } catch (err) {
        lastRenameErr = err;
        if (
          err &&
          typeof err.code === 'string' &&
          TRANSIENT_FS_ERROR_CODES.has(err.code) &&
          attempt < RENAME_RETRY_DELAYS_MS.length
        ) {
          syncSleepMs(RENAME_RETRY_DELAYS_MS[attempt]);
          continue;
        }
        throw err;
      }
    }
    if (lastRenameErr) throw lastRenameErr;
  } finally {
    const tmpStat = lstatNoFollow(tmpPath);
    if (tmpStat && !tmpStat.isSymbolicLink() && tmpStat.isFile()) {
      try {
        fs.unlinkSync(tmpPath);
      } catch (_err) {
        // Best-effort temp file cleanup inside finally block.
      }
    }
  }
}

const FORBIDDEN_PROVIDER_IDS = DANGEROUS_PROTO_KEYS;

function normalizeProviderId(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_PROVIDER_ID;
  if (typeof raw !== 'string') {
    throw new Error(`Invalid provider id type: ${typeof raw}`);
  }
  const s = raw.trim().toLowerCase();
  if (!s) return DEFAULT_PROVIDER_ID;
  if (FORBIDDEN_PROVIDER_IDS.has(s)) {
    throw new Error(`Forbidden provider id: ${raw}`);
  }
  if (hasOwn(PROVIDER_ALIAS_MAP, s)) return PROVIDER_ALIAS_MAP[s];
  if (/^[a-z0-9][a-z0-9._:-]{0,63}$/.test(s)) return s;
  throw new Error(`Invalid provider id: ${raw}`);
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function assertNoForbiddenSecretFields(obj, errorPrefix) {
  const hit = findForbiddenSecretKey(obj);
  if (hit) {
    throw new Error(`${errorPrefix}:${hit}`);
  }
}

function assertNoForbiddenSecretFieldsDeep(value, errorPrefix) {
  const hit = findForbiddenSecretKeyDeep(value);
  if (hit) {
    throw new Error(`${errorPrefix}:${hit}`);
  }
}

function sanitizeLlmConfig(raw, existing = DEFAULT_LLM_CONFIG, { strict = false } = {}) {
  const base = { ...DEFAULT_LLM_CONFIG, ...(existing || {}) };
  if (raw === undefined || raw === null) return base;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) throw new Error('INVALID_LLM_CONFIG');
    return base;
  }
  if (hasDangerousJsonKey(raw)) {
    if (strict) throw new Error('ERR_UNSAFE_JSON_PROTO_KEY');
    return base;
  }
  assertNoForbiddenSecretFields(raw, 'FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG');

  if (raw.allowRemoteHttps !== undefined && typeof raw.allowRemoteHttps !== 'boolean') {
    if (strict) throw new Error('INVALID_ALLOW_REMOTE_HTTPS');
  }
  const allowRemoteHttps =
    typeof raw.allowRemoteHttps === 'boolean' ? raw.allowRemoteHttps : Boolean(base.allowRemoteHttps);
  if (raw.baseUrl !== undefined) {
    if (typeof raw.baseUrl !== 'string' || !raw.baseUrl.trim() || CONTROL_CHAR_RE.test(raw.baseUrl)) {
      if (strict) throw new Error('INVALID_LLM_BASE_URL');
    }
  }
  const rawUrl =
    typeof raw.baseUrl === 'string' && raw.baseUrl.trim() && !CONTROL_CHAR_RE.test(raw.baseUrl)
      ? raw.baseUrl.trim()
      : base.baseUrl;
  if (hasForbiddenSecretUrlParam(rawUrl) || SECRET_QUERY_RE.test(rawUrl)) {
    throw new Error('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
  }
  const parsedUrl = validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps });

  if (raw.model !== undefined) {
    if (typeof raw.model !== 'string' || CONTROL_CHAR_RE.test(raw.model)) {
      if (strict) throw new Error('INVALID_LLM_MODEL');
    } else if (strict && (!raw.model.trim() || raw.model.trim().length > 128)) {
      throw new Error('INVALID_LLM_MODEL');
    }
  }
  const model =
    typeof raw.model === 'string' && raw.model.trim() && !CONTROL_CHAR_RE.test(raw.model)
      ? raw.model.trim().slice(0, 128)
      : base.model;

  let apiFormat = base.apiFormat === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT ? LOCAL_LLM_FORMAT.OPENAI : base.apiFormat;
  if (raw.apiFormat !== undefined) {
    if (typeof raw.apiFormat !== 'string') {
      if (strict) throw new Error('INVALID_API_FORMAT');
    } else {
      const rawFormat = raw.apiFormat.trim().toLowerCase();
      if (rawFormat === LOCAL_LLM_FORMAT.OPENAI || rawFormat === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT) {
        apiFormat = LOCAL_LLM_FORMAT.OPENAI;
      } else if (rawFormat === LOCAL_LLM_FORMAT.OLLAMA) {
        apiFormat = LOCAL_LLM_FORMAT.OLLAMA;
      } else if (strict) {
        throw new Error(`INVALID_API_FORMAT:${raw.apiFormat}`);
      }
    }
  }

  let timeoutMs = base.timeoutMs;
  if (raw.timeoutMs !== undefined) {
    if (typeof raw.timeoutMs === 'number' && Number.isFinite(raw.timeoutMs) && raw.timeoutMs >= 1000 && raw.timeoutMs <= 120000) {
      timeoutMs = Math.floor(raw.timeoutMs);
    } else if (strict) {
      throw new Error(`INVALID_TIMEOUT_MS:${raw.timeoutMs}`);
    }
  }

  return {
    baseUrl: stripTrailingSlashes(parsedUrl.href),
    model,
    apiFormat,
    allowRemoteHttps,
    timeoutMs,
  };
}

function sanitizeCloudApiConfig(raw, existing = DEFAULT_CLOUD_API_CONFIG, { strict = false } = {}) {
  const base = { ...DEFAULT_CLOUD_API_CONFIG, ...(existing || {}) };
  if (raw === undefined || raw === null) return base;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) throw new Error('INVALID_CLOUD_API_CONFIG');
    return base;
  }
  if (hasDangerousJsonKey(raw)) {
    if (strict) throw new Error('ERR_UNSAFE_JSON_PROTO_KEY');
    return base;
  }
  assertNoForbiddenSecretFields(raw, 'FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG');
  if (strict) {
    if (raw.preset !== undefined && (typeof raw.preset !== 'string' || !resolveKnownCloudPresetId(raw.preset))) {
      throw new Error('INVALID_CLOUD_API_PRESET');
    }
    if (raw.baseUrl !== undefined && (typeof raw.baseUrl !== 'string' || !raw.baseUrl.trim() || CONTROL_CHAR_RE.test(raw.baseUrl))) {
      throw new Error('INVALID_CLOUD_API_BASE_URL');
    }
    if (raw.model !== undefined && (typeof raw.model !== 'string' || CONTROL_CHAR_RE.test(raw.model))) {
      throw new Error('INVALID_CLOUD_API_MODEL');
    }
    if (
      raw.timeoutMs !== undefined &&
      (typeof raw.timeoutMs !== 'number' || !Number.isFinite(raw.timeoutMs) || raw.timeoutMs < 1000 || raw.timeoutMs > 120000)
    ) {
      throw new Error(`INVALID_CLOUD_API_TIMEOUT_MS:${raw.timeoutMs}`);
    }
  }
  try {
    const presetChanged =
      raw.preset !== undefined &&
      typeof raw.preset === 'string' &&
      normalizeCloudPresetId(raw.preset) !== normalizeCloudPresetId(base.preset);
    const merged = {
      ...base,
      ...raw,
      ...(presetChanged && raw.baseUrl === undefined ? { baseUrl: undefined } : {}),
    };
    const validated = validateCloudApiConfig(merged);
    return {
      preset: validated.preset,
      baseUrl: validated.baseUrl,
      model: validated.model,
      timeoutMs: validated.timeoutMs,
    };
  } catch (err) {
    if (strict) throw err;
    return base;
  }
}

function assertValidCustomProviderHeaders(headers) {
  if (headers === undefined) return;
  if (!isPlainRecordObject(headers)) {
    throw new Error('INVALID_CUSTOM_PROVIDER_SPEC');
  }
  const secretHdr = findForbiddenSecretHeaderKey(headers);
  if (secretHdr) {
    throw new Error(`FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS:${secretHdr}`);
  }
  for (const k of Object.keys(headers)) {
    if (SECRET_HEADER_RE.test(String(k || '').trim())) {
      throw new Error(`FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS:${k}`);
    }
  }
}

function sanitizeSingleCustomProvider(item, seen) {
  if (!isPlainRecordObject(item)) {
    throw new Error('INVALID_CUSTOM_PROVIDER_SPEC');
  }
  if (hasDangerousJsonKey(item)) {
    throw new Error('ERR_UNSAFE_JSON_PROTO_KEY');
  }
  assertNoForbiddenSecretFields(item, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER');
  assertNoForbiddenSecretFieldsDeep(item.bodyTemplate, 'FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY');
  assertValidCustomProviderHeaders(item.headers);
  if (item.allowRemoteHttps !== undefined && typeof item.allowRemoteHttps !== 'boolean') {
    throw new Error('INVALID_ALLOW_REMOTE_HTTPS');
  }
  const rawEndpoint = item.endpointUrl !== undefined ? item.endpointUrl : item.url;
  if (hasForbiddenSecretUrlParam(String(rawEndpoint || '')) || SECRET_QUERY_RE.test(String(rawEndpoint || ''))) {
    throw new Error('FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS');
  }
  const spec = validateCustomProviderSpec({
    ...item,
    endpointUrl: rawEndpoint,
    allowRemoteHttps: item.allowRemoteHttps === true,
  });
  if (seen.has(spec.id)) {
    throw new Error('DUPLICATE_CUSTOM_PROVIDER_ID');
  }
  seen.add(spec.id);
  return {
    id: spec.id,
    label: spec.label,
    endpointUrl: spec.endpointUrl,
    method: spec.method,
    headers: spec.headers,
    bodyTemplate: spec.bodyTemplate,
    responsePath: spec.responsePath,
    allowRemoteHttps: spec.allowRemoteHttps,
    maxConcurrency: spec.maxConcurrency,
    timeoutMs: spec.timeoutMs,
  };
}

function sanitizeCustomProviders(rawList, { strict = false } = {}) {
  if (!Array.isArray(rawList)) {
    if (strict) throw new Error('INVALID_CUSTOM_PROVIDERS_LIST');
    return [];
  }
  if (strict && rawList.length > 16) {
    throw new Error('TOO_MANY_CUSTOM_PROVIDERS');
  }
  const out = [];
  const seen = new Set();
  for (const item of rawList.slice(0, 16)) {
    try {
      out.push(sanitizeSingleCustomProvider(item, seen));
    } catch (err) {
      if (strict) throw err;
    }
  }
  return out;
}

/**
 * @typedef {object} TranslatorSettings
 * @property {1} schemaVersion
 * @property {boolean} enabled
 * @property {boolean} translateThinking
 * @property {boolean} showThinking
 * @property {boolean} translateStaticUi
 * @property {string} provider
 * @property {Record<string, unknown>} llmConfig
 * @property {Record<string, unknown>} cloudApiConfig
 * @property {Record<string, unknown>[]} customProviders
 */

/**
 * Checks read-only whether this plugin is enabled in `~/.gemini/config/config.json` (fail-closed on corruption).
 *
 * @param {string} [configJsonPath]
 * @param {string} [pluginId=PLUGIN_ID]
 * @returns {boolean}
 */
function isPluginEnabled(configJsonPath, pluginId = PLUGIN_ID) {
  const target = configJsonPath || resolveHostPaths(process.env).CONFIG_JSON_PATH;
  const effectivePluginId = pluginId || PLUGIN_ID;
  try {
    if (!target) return true;
    const { resolved, stat } = inspectSafeSettingsPath(target, 'config');
    if (!stat) return true;
    if (!stat.isFile()) return false;
    const cfg = parseSafeJson(fs.readFileSync(resolved, 'utf8'));
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return false;
    const plugins = Object.prototype.hasOwnProperty.call(cfg, 'plugins') ? cfg.plugins : null;
    const entry =
      plugins && typeof plugins === 'object' && !Array.isArray(plugins) && Object.prototype.hasOwnProperty.call(plugins, effectivePluginId)
        ? plugins[effectivePluginId]
        : null;
    if (entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'enabled') && entry.enabled === false) return false;
    return true;
  } catch (_err) {
    // Fail-closed when an existing config.json is corrupted or traversed via symlink/junction.
    return false;
  }
}

/**
 * Reads and validates `ko_translator_settings.json` with fail-closed strict mode support.
 *
 * @param {Partial<import('./paths').HostPathMap> | null} [pathOverrides=null]
 * @param {{ strict?: boolean }} [options]
 * @returns {TranslatorSettings}
 */
function readTranslatorSettings(pathOverrides = null, { strict = false } = {}) {
  const p = { ...resolveHostPaths(process.env), ...(pathOverrides || {}) };
  try {
    const { resolved, stat } = inspectSafeSettingsPath(p.SETTINGS_PATH, 'settings');
    if (!stat) {
      return {
        ...DEFAULT_SETTINGS,
        llmConfig: { ...DEFAULT_LLM_CONFIG },
        cloudApiConfig: { ...DEFAULT_CLOUD_API_CONFIG },
        customProviders: [],
      };
    }
    if (!stat.isFile()) {
      throw createSettingsError('SETTINGS_FILE_CORRUPTED', 'SETTINGS_FILE_CORRUPTED');
    }
    const parsed = parseSafeJson(fs.readFileSync(resolved, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw createSettingsError('SETTINGS_FILE_CORRUPTED', 'SETTINGS_FILE_CORRUPTED');
    }
    if (parsed.schemaVersion !== undefined && parsed.schemaVersion !== 1) {
      throw new Error(`UNSUPPORTED_SETTINGS_SCHEMA_VERSION:${parsed.schemaVersion}`);
    }
    if (strict) {
      assertNoForbiddenSecretFields(parsed, 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS');
      if (parsed.provider !== undefined && (typeof parsed.provider !== 'string' || !parsed.provider.trim())) {
        throw new Error('INVALID_PROVIDER_ID');
      }
      for (const boolKey of ['enabled', 'translateThinking', 'showThinking', 'translateStaticUi']) {
        if (parsed[boolKey] !== undefined && typeof parsed[boolKey] !== 'boolean') {
          throw new Error(`INVALID_BOOLEAN_SETTING:${boolKey}`);
        }
      }
    }
    return {
      schemaVersion: 1,
      enabled: parsed.enabled !== false,
      translateThinking: parsed.translateThinking !== false,
      showThinking: parsed.showThinking !== false,
      translateStaticUi: parsed.translateStaticUi !== false,
      provider: normalizeProviderId(parsed.provider),
      llmConfig: sanitizeLlmConfig(parsed.llmConfig, DEFAULT_LLM_CONFIG, { strict }),
      cloudApiConfig: sanitizeCloudApiConfig(parsed.cloudApiConfig, DEFAULT_CLOUD_API_CONFIG, { strict }),
      customProviders:
        parsed.customProviders === undefined
          ? []
          : sanitizeCustomProviders(parsed.customProviders, { strict }),
    };
  } catch (err) {
    if (strict) {
      throw createSettingsError(
        'SETTINGS_FILE_CORRUPTED',
        `SETTINGS_FILE_CORRUPTED: ${err && err.message ? err.message : String(err)}`,
        { cause: err }
      );
    }
    return {
      ...DEFAULT_SETTINGS,
      llmConfig: { ...DEFAULT_LLM_CONFIG },
      cloudApiConfig: { ...DEFAULT_CLOUD_API_CONFIG },
      customProviders: [],
    };
  }
}

/**
 * Atomically merges and persists a validated settings patch under an exclusive file lock.
 *
 * @param {Record<string, unknown>} patch
 * @param {Partial<import('./paths').HostPathMap> | null} [pathOverrides=null]
 * @param {{ allowCorruptedRecovery?: boolean }} [options]
 * @returns {TranslatorSettings}
 */
function saveTranslatorSettings(patch, pathOverrides = null, { allowCorruptedRecovery = false } = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('INVALID_SETTINGS_PATCH');
  }
  if (hasDangerousJsonKey(patch)) {
    throw new Error('ERR_UNSAFE_JSON_PROTO_KEY');
  }
  assertNoForbiddenSecretFields(patch, 'FORBIDDEN_SECRET_FIELD_IN_SETTINGS');
  if (patch.schemaVersion !== undefined && patch.schemaVersion !== 1) {
    throw new Error(`UNSUPPORTED_SETTINGS_SCHEMA_VERSION:${patch.schemaVersion}`);
  }
  if (patch.provider !== undefined && (typeof patch.provider !== 'string' || !patch.provider.trim())) {
    throw new Error('INVALID_PROVIDER_ID');
  }
  const p = { ...resolveHostPaths(process.env), ...(pathOverrides || {}) };
  inspectSafeSettingsPath(p.SETTINGS_PATH, 'settings');
  const lockToken = acquireExclusiveLock(p.SETTINGS_LOCK_PATH);
  if (!lockToken) {
    throw new Error('SETTINGS_LOCK_BUSY');
  }
  try {
    let current;
    try {
      current = readTranslatorSettings(p, { strict: true });
    } catch (readErr) {
      if (allowCorruptedRecovery && readErr && readErr.code === 'SETTINGS_FILE_CORRUPTED') {
        current = {
          ...DEFAULT_SETTINGS,
          llmConfig: { ...DEFAULT_LLM_CONFIG },
          cloudApiConfig: { ...DEFAULT_CLOUD_API_CONFIG },
          customProviders: [],
        };
      } else {
        throw readErr;
      }
    }
    for (const boolKey of ['enabled', 'translateThinking', 'showThinking', 'translateStaticUi']) {
      if (patch[boolKey] !== undefined && typeof patch[boolKey] !== 'boolean') {
        throw new Error(`INVALID_BOOLEAN_SETTING:${boolKey}`);
      }
    }
    const next = {
      schemaVersion: 1,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : current.enabled !== false,
      translateThinking:
        typeof patch.translateThinking === 'boolean' ? patch.translateThinking : current.translateThinking,
      showThinking: typeof patch.showThinking === 'boolean' ? patch.showThinking : current.showThinking,
      translateStaticUi:
        typeof patch.translateStaticUi === 'boolean' ? patch.translateStaticUi : current.translateStaticUi,
      provider: patch.provider !== undefined ? normalizeProviderId(patch.provider) : current.provider,
      llmConfig:
        patch.llmConfig !== undefined
          ? sanitizeLlmConfig(patch.llmConfig, current.llmConfig, { strict: true })
          : current.llmConfig,
      cloudApiConfig:
        patch.cloudApiConfig !== undefined
          ? sanitizeCloudApiConfig(patch.cloudApiConfig, current.cloudApiConfig, { strict: true })
          : current.cloudApiConfig,
      customProviders:
        patch.customProviders !== undefined
          ? sanitizeCustomProviders(patch.customProviders, { strict: true })
          : current.customProviders,
    };
    writeFileAtomicSync(p.SETTINGS_PATH, JSON.stringify(next, null, 2) + '\n');
    return next;
  } finally {
    releaseExclusiveLock(p.SETTINGS_LOCK_PATH, lockToken);
  }
}

/**
 * Removes `ko_translator_settings.json` under an exclusive file lock if present.
 *
 * @param {Partial<import('./paths').HostPathMap> | null} [pathOverrides=null]
 * @returns {boolean}
 */
function removeTranslatorSettings(pathOverrides = null) {
  const p = { ...resolveHostPaths(process.env), ...(pathOverrides || {}) };
  inspectSafeSettingsPath(p.SETTINGS_PATH, 'settings');
  const lockToken = acquireExclusiveLock(p.SETTINGS_LOCK_PATH);
  if (!lockToken) {
    throw new Error('SETTINGS_LOCK_BUSY');
  }
  try {
    const { resolved, stat } = inspectSafeSettingsPath(p.SETTINGS_PATH, 'settings');
    if (stat) {
      if (!stat.isFile()) {
        throw createSettingsError('ERR_SETTINGS_NON_REGULAR_FILE', `ERR_SETTINGS_NON_REGULAR_FILE:${resolved}`);
      }
      fs.unlinkSync(resolved);
      return true;
    }
    return false;
  } finally {
    releaseExclusiveLock(p.SETTINGS_LOCK_PATH, lockToken);
  }
}

module.exports = {
  DEFAULT_LLM_CONFIG,
  DEFAULT_CLOUD_API_CONFIG,
  DEFAULT_SETTINGS,
  inspectSafeSettingsPath,
  acquireExclusiveLock,
  releaseExclusiveLock,
  writeFileAtomicSync,
  normalizeProviderId,
  sanitizeLlmConfig,
  sanitizeCloudApiConfig,
  sanitizeCustomProviders,
  isPluginEnabled,
  readTranslatorSettings,
  saveTranslatorSettings,
  removeTranslatorSettings,
};
