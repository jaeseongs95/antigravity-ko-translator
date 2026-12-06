#!/usr/bin/env node
'use strict';

/**
 * Automated Public-Text Security & Publishing Hygiene Checker.
 *
 * Scans public commit messages, Pull Request titles/bodies, and release notes
 * to block disclosure of internal audit/tracking IDs, vulnerable internal file/line/
 * function identifiers, bypass/exploit syntax, local workstation paths, internal URLs,
 * control characters, and unfinished PR verification placeholders.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { lstatNoFollow, readRegularFileNoSymlink } = require('./fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..');
const SAFE_GIT_REF_PART_RE = /^[A-Za-z0-9._/^~-]+$/;
const FIXED_GIT_CANDIDATES =
  process.platform === 'win32'
    ? Object.freeze([
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files\\Git\\bin\\git.exe',
        'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
      ])
    : Object.freeze(['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git']);

function resolveFixedGitBinary() {
  for (const candidate of FIXED_GIT_CANDIDATES) {
    const st = lstatNoFollow(candidate);
    if (st && st.isFile()) return candidate;
  }
  throw new Error('ERR_GIT_BINARY_NOT_FOUND');
}

const COMMON_HYGIENE_RULES = Object.freeze([
  { id: 'control-char', re: /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g },
  { id: 'internal-audit-id', re: /\b(?:[IDTS]-\d{4}|SEC-\d+|W\d+-\d+|Rev\d+-F\d+|TC-SEC-\d+|KO-BUG-\d+|KOTRANS-[A-Z]\d+)\b/gi },
  { id: 'internal-wave-ref', re: /\bWave\s+\d+\b|\bRule\s+[67]\b|\[(?:CRITICAL|HIGH|MEDIUM|LOW)\]/gi },
  { id: 'scanner-suppression', re: new RegExp('\\b(?:' + 'NO' + 'SONAR|eslint-' + 'disable|@SuppressWarnings|S(?:1523|1529|1848|2871|3358|3776|5852|6544|7773|8786|9383))\\b', 'gi') },
  { id: 'local-or-internal-infra', re: /[a-zA-Z]:\\(?:gemini|Users)\\|\b(?:sonar|ledger-mcp)\.[a-z0-9-]+\.[a-z]{2,}\b/gi },
  { id: 'exploit-or-bypass-syntax', re: /\b(?:ReDoS|XSS|SSRF|TOCTOU|PoC|vm\.Script)\b|raw\s+@\s*userinfo|non-canonical\s+slash|dangling\s+symlink|64:ff9b:1|169\.254\.169\.254|localhost\.localdomain|data-agy-orig-attr|cloud_api_key_|Blocking\s+Remediation|Security\s*\(D\s*[→>-]/gi },
]);

const INTERNAL_DISCLOSURE_RULES = Object.freeze([
  {
    id: 'internal-source-path',
    re: /\b(?:src|host|scripts)\/[A-Za-z0-9_./-]+\.js(?::\d+(?:-\d+)?)?\b/g,
  },
  {
    id: 'internal-module-name',
    re: /(?<!ko-translator-)\b(?:host-capability-adapter|config-store|addon-registry|secret-redactor|translation-service|endpoint-validator|custom-provider|settings-backup|quick-settings-ui|cloud-api|build-userscript|fs-safety)(?:\.js(?::\d+)?)?\b/g,
  },
  {
    id: 'internal-security-symbol',
    re: /\b(?:existsSync|lstatSync|lstatNoFollow|assertNoSymlinkAncestors|unlinkSync|readFileSync|writeFileAtomicSync|readJsonFileSafe|unregisterAddonManifest|validateV3SettingsWritePayload|prepareStrictV3SettingsWrite|sanitizeStoredSettings|sanitizeStoredCustomProviders|validateCustomProviderSpec|REDACT_SECRET_RE|REDACT_SECRET_QUERY_RE|SECRET_QUERY_RE|bumpEpoch|abortActiveInflightEntries|reportTranslationError|syncDesiredProviderFromExternal|openExternal|fallbackFetch|createV3StorageSettingsBridge|nativeSettingsBridge|applyHostSettingsSnapshot|mapSettingsFsError)\b/g,
  },
]);

const STRICT_RELEASE_MIN_VERSION = Object.freeze([3, 10, 1]);

function isVersionAtLeast(fileName, minTuple = STRICT_RELEASE_MIN_VERSION) {
  const m = /^RELEASE_NOTES_v(\d+)\.(\d+)\.(\d+)\.md$/.exec(fileName);
  if (!m) return true;
  const ver = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i += 1) {
    if (ver[i] !== minTuple[i]) return ver[i] > minTuple[i];
  }
  return true;
}

const PR_ONLY_RULES = Object.freeze([
  { id: 'unfinished-verification', re: /검증\s*진행|\b(?:WIP|TBD)\b/g },
]);

function getRulesForKind(kind) {
  if (kind === 'pr') {
    return [...COMMON_HYGIENE_RULES, ...INTERNAL_DISCLOSURE_RULES, ...PR_ONLY_RULES];
  }
  if (kind === 'commit' || kind === 'release-note') {
    return [...COMMON_HYGIENE_RULES, ...INTERNAL_DISCLOSURE_RULES];
  }
  return [...COMMON_HYGIENE_RULES];
}

function scanPublicText(text, { kind = 'release-note', source = 'input' } = {}) {
  const raw = String(text == null ? '' : text);
  const rules = getRulesForKind(kind);
  const violations = [];
  for (const rule of rules) {
    const matcher = new RegExp(rule.re.source, rule.re.flags);
    for (const match of raw.matchAll(matcher)) {
      const idx = match.index || 0;
      const line = raw.slice(0, idx).split(/\r?\n/).length;
      violations.push({
        source,
        kind,
        rule: rule.id,
        line,
        match: match[0],
      });
    }
  }
  return violations;
}

function assertSafeGitRange(range) {
  if (typeof range !== 'string' || !range.trim() || range.startsWith('-')) {
    throw new Error(`ERR_INVALID_GIT_RANGE:${String(range)}`);
  }
  const parts = range.split('..');
  if (parts.length > 2) {
    throw new Error(`ERR_INVALID_GIT_RANGE:${range}`);
  }
  for (const part of parts) {
    if (!part || part.startsWith('-') || !SAFE_GIT_REF_PART_RE.test(part)) {
      throw new Error(`ERR_INVALID_GIT_RANGE:${range}`);
    }
  }
  return range;
}

function scanCommitRange(range, { cwd = REPO_ROOT } = {}) {
  const safeRange = assertSafeGitRange(range);
  const gitBin = resolveFixedGitBinary();
  const out = execFileSync(gitBin, ['log', '--format=%H%x1f%B%x1e', safeRange], {
    cwd,
    encoding: 'utf8',
    shell: false,
  });
  const records = out.split('\u001e').filter((entry) => entry.trim().length > 0);
  const violations = [];
  for (const rec of records) {
    const sep = rec.indexOf('\u001f');
    const sha = sep >= 0 ? rec.slice(0, sep).trim() : 'unknown';
    const body = sep >= 0 ? rec.slice(sep + 1) : rec;
    violations.push(...scanPublicText(body, { kind: 'commit', source: `commit:${sha.slice(0, 12)}` }));
  }
  return { scanned: records.length, violations };
}

function scanReleaseNotesDir(repoRoot = REPO_ROOT) {
  const releasesDir = path.join(repoRoot, 'docs', 'releases');
  const fileNames = fs
    .readdirSync(releasesDir)
    .filter((name) => /^RELEASE_NOTES_v\d+\.\d+\.\d+\.md$/.test(name))
    .sort((a, b) => a.localeCompare(b));

  const violations = [];
  for (const name of fileNames) {
    const filePath = path.join(releasesDir, name);
    const rel = path.relative(repoRoot, filePath).replaceAll('\\', '/');
    const content = readRegularFileNoSymlink(filePath, { label: 'releaseNote' }).toString('utf8');
    const kind = isVersionAtLeast(name) ? 'release-note' : 'doc';
    violations.push(...scanPublicText(content, { kind, source: rel }));
  }
  return { scanned: fileNames.length, violations };
}

function parseCliArgs(argv) {
  const opts = {
    releaseNotes: false,
    files: [],
    envVars: [],
    commitRange: null,
    kind: 'release-note',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--release-notes') {
      opts.releaseNotes = true;
    } else if (arg === '--file' && argv[i + 1]) {
      opts.files.push(argv[++i]);
    } else if (arg === '--env-var' && argv[i + 1]) {
      opts.envVars.push(argv[++i]);
    } else if (arg === '--commit-range' && argv[i + 1]) {
      opts.commitRange = argv[++i];
    } else if (arg === '--kind' && argv[i + 1]) {
      opts.kind = argv[++i];
    }
  }
  return opts;
}

function runHygieneCheck(opts, { repoRoot = REPO_ROOT, env = process.env } = {}) {
  let scanned = 0;
  const violations = [];

  if (opts.releaseNotes) {
    const res = scanReleaseNotesDir(repoRoot);
    scanned += res.scanned;
    violations.push(...res.violations);
  }
  for (const filePath of opts.files) {
    const content = readRegularFileNoSymlink(filePath, { label: 'hygieneFile' }).toString('utf8');
    scanned += 1;
    violations.push(...scanPublicText(content, { kind: opts.kind, source: filePath }));
  }
  for (const envName of opts.envVars) {
    const val = env[envName];
    if (typeof val === 'string' && val.length > 0) {
      scanned += 1;
      violations.push(...scanPublicText(val, { kind: opts.kind, source: `env:${envName}` }));
    }
  }
  if (opts.commitRange) {
    const res = scanCommitRange(opts.commitRange, { cwd: repoRoot });
    scanned += res.scanned;
    violations.push(...res.violations);
  }

  return {
    ok: violations.length === 0,
    scanned,
    violationCount: violations.length,
    violations,
  };
}

if (require.main === module) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (!opts.releaseNotes && opts.files.length === 0 && opts.envVars.length === 0 && !opts.commitRange) {
      opts.releaseNotes = true;
    }
    const result = runHygieneCheck(opts);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (!result.ok) {
      process.exitCode = 1;
    }
  } catch (err) {
    process.stderr.write(`[hygiene-check] ${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  COMMON_HYGIENE_RULES,
  INTERNAL_DISCLOSURE_RULES,
  PR_ONLY_RULES,
  scanPublicText,
  assertSafeGitRange,
  scanCommitRange,
  scanReleaseNotesDir,
  parseCliArgs,
  runHygieneCheck,
};
