#!/usr/bin/env node
'use strict';

/**
 * Automated Public-Text Security & Publishing Hygiene Checker.
 *
 * Scans public commit messages, Pull Request titles/bodies, release notes, and
 * public markdown documentation to block disclosure of internal audit/tracking IDs,
 * vulnerable internal file/line/function identifiers, bypass/exploit syntax,
 * local workstation paths, internal URLs, control characters, and unfinished PR
 * verification placeholders.
 */

const { assertSupportedNodeVersion, assertCliMainNodeVersion } = require('../host/node-version-guard');
if (require.main === module) assertCliMainNodeVersion('[hygiene-check]');

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { execFileSync, spawnSync } = require('node:child_process');
const { deepFreeze, createFrozenMembershipSet } = require('../src/core/enums');
const { lstatNoFollow, readRegularFileNoSymlink } = require('./fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..');
const SAFE_GIT_REF_PART_RE = /^[A-Za-z0-9._/^~-]+$/;
const SAFE_COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const ZERO_COMMIT_SHA_RE = /^0{40}$/;
const GENERIC_BARE_STEMS = createFrozenMembershipSet(['index', 'build', 'cli', 'paths', 'antigravity']);
const PUBLIC_ASSET_JS_NAMES = createFrozenMembershipSet(['ko-thought-translator.user.js', 'ko-thought-translator.meta.js']);
const HYGIENE_TEXT_KIND = Object.freeze({
  RELEASE_NOTE: 'release-note',
  PR: 'pr',
  COMMIT: 'commit',
  DOC: 'doc',
});
const ALLOWED_HYGIENE_KINDS = createFrozenMembershipSet(Object.values(HYGIENE_TEXT_KIND));

const GIT_EXE_NAMES = Object.freeze(['git', 'git.exe']);
let cachedGitResolutionKey = null;
let cachedGitExecutable = null;

function isRunnableGitCandidate(candidate) {
  const st = fs.statSync(candidate, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return false;
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
  } catch (_err) {
    // Non-executable file on PATH; skip and keep probing remaining PATH entries.
    return false;
  }
  const probe = spawnSync(candidate, ['--version'], {
    stdio: ['ignore', 'ignore', 'ignore'],
    shell: false,
    timeout: 3000,
  });
  return !probe.error && probe.status === 0;
}

function resolveGitExecutableFromPath() {
  const envPath = process.env.PATH || process.env.Path || '';
  if (envPath === cachedGitResolutionKey && cachedGitExecutable) {
    const st = fs.statSync(cachedGitExecutable, { throwIfNoEntry: false });
    if (st && st.isFile()) return cachedGitExecutable;
  }
  for (const rawDir of envPath.split(path.delimiter)) {
    const dir = rawDir.trim();
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const exeName of GIT_EXE_NAMES) {
      const candidate = path.join(dir, exeName);
      if (isRunnableGitCandidate(candidate)) {
        cachedGitResolutionKey = envPath;
        cachedGitExecutable = candidate;
        return candidate;
      }
    }
  }
  cachedGitResolutionKey = envPath;
  cachedGitExecutable = null;
  return null;
}

function execGit(args, cwd) {
  const gitPath = resolveGitExecutableFromPath();
  if (!gitPath) {
    throw new Error('ERR_GIT_BINARY_NOT_FOUND');
  }
  return execFileSync(gitPath, args, {
    cwd,
    encoding: 'utf8',
    shell: false,
  });
}

function escapeRegexLiteral(str) {
  return RegExp.escape(String(str));
}

function walkFilesByExt(dirPath, ext, out = []) {
  const st = lstatNoFollow(dirPath);
  if (!st || !st.isDirectory()) return out;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    const childPath = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      walkFilesByExt(childPath, ext, out);
    } else if (ent.isFile() && ent.name.endsWith(ext)) {
      out.push(childPath);
    }
  }
  return out;
}

function collectProductionJsModuleStems(repoRoot = REPO_ROOT) {
  const stems = new Set();
  for (const dirName of ['src', 'host', 'scripts']) {
    for (const ext of ['.js', '.cjs']) {
      const files = walkFilesByExt(path.join(repoRoot, dirName), ext);
      for (const filePath of files) {
        stems.add(path.basename(filePath, ext));
      }
    }
  }
  return Array.from(stems).sort((a, b) => b.length - a.length || a.localeCompare(b));
}

function buildInternalModuleRegex(repoRoot = REPO_ROOT) {
  const allStems = collectProductionJsModuleStems(repoRoot);
  const dotJsAlternatives = allStems.map((s) => `${escapeRegexLiteral(s)}\\.(?:js|cjs)(?::\\d+(?:-\\d+)?)?`);
  const bareAlternatives = allStems
    .filter((s) => !GENERIC_BARE_STEMS.has(s))
    .map((s) => escapeRegexLiteral(s));
  const combined = [...dotJsAlternatives, ...bareAlternatives].join('|');
  return new RegExp(`(?<!ko-translator-)\\b(?:${combined})\\b`, 'gi');
}

const COMMON_HYGIENE_RULES = deepFreeze([
  { id: 'control-char', re: /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g },
  { id: 'internal-audit-id', re: /\b(?:[IDTS]\s*-\s*\d{4}|VER\s*-\s*\d{4}|i\d{4}|SEC\s*-\s*\d+|W\d+\s*-\s*\d+|Rev\d+\s*-\s*F\d+|TC-SEC-\d+|KO-BUG-\d+|KOTRANS-[A-Z]\d+)\b/gi },
  { id: 'internal-wave-ref', re: /\bWave\s+\d+\b|\bRule\s+[67]\b|\bR\d+(?:\s*:\s*|\s+|[-_])(?:(?:audit|review|round|pass|passed|fail|failed|fix|fixed|remediation|gate|verify|verified|verification|check|finding|findings|defect|defects|wave|reopen|reopened|resolved|done)\b|(?:감사|검수|라운드|통과|실패|수정|조치))|\[(?:CRITICAL|HIGH|MEDIUM|LOW)\]/gi },
  { id: 'scanner-suppression', re: new RegExp('\\b(?:' + 'NO' + 'SONAR|eslint-' + 'disable|@SuppressWarnings|S(?:1523|1529|1848|2871|3358|3776|4036|5852|6544|7773|8786|9383))\\b', 'gi') },
  { id: 'local-or-internal-infra', re: /[a-zA-Z]:[\\/](?:gemini|Users|nexus|sonar)[\\/]|\b(?:sonar|ledger-mcp|nexus)\.(?:(?:[a-z0-9-]+\.)*[a-z]{2,}|local|internal)\b/gi },
  { id: 'exploit-or-bypass-syntax', re: /\b(?:ReDoS|XSS|SSRF|TOCTOU|PoC|vm\.Script|vm\.compileFunction)\b|raw\s+@\s*userinfo|non-canonical\s+slash|dangling\s+symlink|64:ff9b:1|169\.254\.169\.254|localhost\.localdomain|data-agy-orig-attr|cloud_api_key_|Blocking\s+Remediation|Security\s*\(D\s*[→>-]/gi },
]);

let cachedInternalDisclosureRules = null;
let cachedDocDisclosureRules = null;

function getDocDisclosureRules() {
  if (!cachedDocDisclosureRules) {
    cachedDocDisclosureRules = deepFreeze([
      {
        id: 'internal-file-line',
        re: /\b[A-Za-z0-9_.-]+\.(?:js|cjs):\d+(?:-\d+)?\b/g,
      },
      {
        id: 'internal-security-symbol',
        re: /\b(?:existsSync|lstatSync|lstatNoFollow|assertNoSymlinkAncestors|assertSafeLocalPath|unlinkSync|readFileSync|writeFileAtomicSync|readJsonFileSafe|unregisterAddonManifest|resolveConfinedScript|writeOrCheckArtifact|validateV3SettingsWritePayload|prepareStrictV3SettingsWrite|validateStrictHostSettingsSnapshot|sanitizeStoredSettings|sanitizeStoredCustomProviders|validateCustomProviderSpec|sanitizeBodyTemplate|sanitizeHeaders|hasDangerousJsonKey|hasDangerousProtoKey|hasForbiddenSecretUrlParam|isForbiddenSecretHeaderName|findForbiddenSecretHeaderKey|REDACT_SECRET_RE|REDACT_SECRET_QUERY_RE|SECRET_QUERY_RE|redactQuotedSecretFields|redactUnquotedSecretsLinear|redactSecretUrlParamsLinear|bumpEpoch|abortActiveInflightEntries|reportTranslationError|syncDesiredProviderFromExternal|openExternal|fallbackFetch|createV3StorageSettingsBridge|nativeSettingsBridge|applyHostSettingsSnapshot|mapSettingsFsError|createFrozenMembershipSet|scanForbiddenModuleImports|resolveGitExecutableFromPath|releaseOwnedLockDir|acquireExclusiveLock|ENDPOINT_FIXED_MESSAGE_CODES|owner\.token)\b/g,
      },
      {
        id: 'bypass-vector-detail',
        re: /(?:^|[\s(`"',])(?:\.(?:lan|home|corp|intranet|home\.arpa|in-addr\.arpa|arpa))(?=[\s)`"',./;]|$)|\b(?:2002::\/16|2001::\/32|64:ff9b(?::1)?::\/(?:48|96)|::ffff:0:0\/96|169\.254\.0\.0\/16)\b|::ffff:127\.0\.0\.1|\b(?:0177\.0\.0\.1|0x7f000001|2130706433)\b|\\(?:x(?:0[9abc]|20|2f|3a|40|5c)|u00(?:0[9abc]|20|2f|3a|40|5c))|%25(?:25)+[0-9a-f]{2}|\b(?:quoted\s+bracket\s+keys?|multi-level\s+percent-encoded|percent-encoded\s+(?:delimiters?|userinfo)|hex\s+whitespace\s+escapes?|sub-delims|CLI\s+basic-auth\s+flags?)\b|(?:^|[\s(`"',])(?:-U[^\s:`"',]+:|-[bB]=[^\s`"',]+)/gi,
      },
    ]);
  }
  return cachedDocDisclosureRules;
}

function getInternalDisclosureRules() {
  if (!cachedInternalDisclosureRules) {
    cachedInternalDisclosureRules = deepFreeze([
      {
        id: 'internal-source-path',
        re: /\b(?:src|host|scripts)\/[A-Za-z0-9_./-]+\.(?:js|cjs)(?::\d+(?:-\d+)?)?\b/g,
      },
      {
        id: 'internal-file-line',
        re: /\b[A-Za-z0-9_.-]+\.(?:js|cjs):\d+(?:-\d+)?\b/g,
      },
      {
        id: 'internal-module-name',
        re: buildInternalModuleRegex(REPO_ROOT),
      },
      ...getDocDisclosureRules(),
    ]);
  }
  return cachedInternalDisclosureRules;
}

const RELEASE_NOTE_ONLY_RULES = deepFreeze([
  { id: 'internal-scanner-brand', re: /\bSonar(?:Qube|Cloud)\b/gi },
  { id: 'raw-audit-severity', re: /\b(?:CRITICAL|HIGH)\b/g },
  {
    id: 'raw-audit-severity-phrase',
    re: /\b(?:critical|high)\s+(?:security\s+|보안\s+)?(?:(?:bypass|vulnerability|vulnerabilities|finding|findings|defect|defects|flaw|flaws|severity|audit|leak|leaks)\b|(?:취약점|결함|우회|유출|심각도))/gi,
  },
]);

const PR_ONLY_RULES = deepFreeze([
  { id: 'unfinished-verification', re: /검증\s*진행|\b(?:WIP|TBD)\b/g },
]);

function getRulesForKind(kind) {
  if (kind === HYGIENE_TEXT_KIND.PR) {
    return [...COMMON_HYGIENE_RULES, ...getInternalDisclosureRules(), ...PR_ONLY_RULES];
  }
  if (kind === HYGIENE_TEXT_KIND.RELEASE_NOTE) {
    return [...COMMON_HYGIENE_RULES, ...getInternalDisclosureRules(), ...RELEASE_NOTE_ONLY_RULES];
  }
  if (kind === HYGIENE_TEXT_KIND.COMMIT) {
    return [...COMMON_HYGIENE_RULES, ...getInternalDisclosureRules()];
  }
  if (kind === HYGIENE_TEXT_KIND.DOC) {
    return [...COMMON_HYGIENE_RULES, ...getDocDisclosureRules()];
  }
  return [...COMMON_HYGIENE_RULES];
}

/**
 * @typedef {object} HygieneViolation
 * @property {string} source
 * @property {string} kind
 * @property {string} rule
 * @property {number} line
 * @property {string} match
 */

/**
 * Scans a public text string against security hygiene and non-disclosure rules for the given document kind.
 *
 * @param {string} text
 * @param {{ kind?: 'release-note' | 'pr' | 'commit' | 'doc', source?: string }} [options]
 * @returns {HygieneViolation[]}
 */
function scanPublicText(text, { kind = HYGIENE_TEXT_KIND.RELEASE_NOTE, source = 'input' } = {}) {
  const raw = String(text == null ? '' : text);
  const rules = getRulesForKind(kind);
  const violations = [];
  for (const rule of rules) {
    const matcher = new RegExp(rule.re.source, rule.re.flags);
    for (const match of raw.matchAll(matcher)) {
      if (PUBLIC_ASSET_JS_NAMES.has(match[0])) continue;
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

function assertSafeCommitSha(sha) {
  if (typeof sha !== 'string' || !SAFE_COMMIT_SHA_RE.test(sha.trim())) {
    throw new Error(`ERR_INVALID_COMMIT_SHA:${String(sha)}`);
  }
  return sha.trim();
}

function parseGitLogRecords(out) {
  const records = out.split('\u001e').filter((entry) => entry.trim().length > 0);
  const violations = [];
  for (const rec of records) {
    const sep = rec.indexOf('\u001f');
    const sha = sep >= 0 ? rec.slice(0, sep).trim() : 'unknown';
    const body = sep >= 0 ? rec.slice(sep + 1) : rec;
    violations.push(...scanPublicText(body, { kind: HYGIENE_TEXT_KIND.COMMIT, source: `commit:${sha.slice(0, 12)}` }));
  }
  return { scanned: records.length, violations };
}

function scanCommitRange(range, { cwd = REPO_ROOT } = {}) {
  const safeRange = assertSafeGitRange(range);
  const out = execGit(['log', '--format=%H%x1f%B%x1e', safeRange], cwd);
  return parseGitLogRecords(out);
}

function scanPushRange(beforeSha, afterSha, { cwd = REPO_ROOT } = {}) {
  const safeBefore = assertSafeCommitSha(beforeSha);
  const safeAfter = assertSafeCommitSha(afterSha);
  if (!ZERO_COMMIT_SHA_RE.test(safeBefore)) {
    try {
      return scanCommitRange(`${safeBefore}..${safeAfter}`, { cwd });
    } catch (err) {
      if (err && err.message === 'ERR_GIT_BINARY_NOT_FOUND') throw err;
      // Unreachable orphaned beforeSha (e.g., force-push rebase): fall back to branch/single scan.
    }
  }
  try {
    const branchOut = execGit(['log', '--format=%H%x1f%B%x1e', `origin/main..${safeAfter}`], cwd);
    const parsed = parseGitLogRecords(branchOut);
    if (parsed.scanned > 0) return parsed;
  } catch (err) {
    if (err && err.message === 'ERR_GIT_BINARY_NOT_FOUND') throw err;
    // Fallback to single commit scan when origin/main is absent in isolated repos.
  }
  const singleOut = execGit(['log', '-n', '1', '--format=%H%x1f%B%x1e', safeAfter], cwd);
  return parseGitLogRecords(singleOut);
}

function scanReleaseNotesDir(repoRoot = REPO_ROOT) {
  const releasesDir = path.join(repoRoot, 'docs', 'releases');
  const fileNames = fs
    .readdirSync(releasesDir)
    .filter((name) => /^RELEASE_NOTES_v\d+\.\d+\.\d+\.md$/.test(name))
    .toSorted((a, b) => a.localeCompare(b));

  const violations = [];
  for (const name of fileNames) {
    const filePath = path.join(releasesDir, name);
    const rel = path.relative(repoRoot, filePath).replaceAll('\\', '/');
    const content = readRegularFileNoSymlink(filePath, { label: 'releaseNote' }).toString('utf8');
    const kind = HYGIENE_TEXT_KIND.RELEASE_NOTE;
    violations.push(...scanPublicText(content, { kind, source: rel }));
  }
  return { scanned: fileNames.length, violations };
}

function scanPublicDocs(repoRoot = REPO_ROOT) {
  const targets = [];
  for (const rootDoc of ['README.md', 'SECURITY.md']) {
    const full = path.join(repoRoot, rootDoc);
    const st = lstatNoFollow(full);
    if (st && st.isFile()) targets.push(full);
  }
  const docsFiles = walkFilesByExt(path.join(repoRoot, 'docs'), '.md').filter(
    (filePath) => !/^RELEASE_NOTES_v\d+\.\d+\.\d+\.md$/.test(path.basename(filePath))
  );
  targets.push(...docsFiles);
  targets.push(...walkFilesByExt(path.join(repoRoot, 'skills'), '.md'));

  const violations = [];
  for (const filePath of targets) {
    const rel = path.relative(repoRoot, filePath).replaceAll('\\', '/');
    const content = readRegularFileNoSymlink(filePath, { label: 'publicDoc' }).toString('utf8');
    violations.push(...scanPublicText(content, { kind: HYGIENE_TEXT_KIND.DOC, source: rel }));
  }
  return { scanned: targets.length, violations };
}

function assertNonEmptyOptionValue(val, flag) {
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`ERR_INVALID_CLI_ARG:${flag}`);
  }
  return val;
}

function parseCliArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: Array.isArray(argv) ? argv : [],
      strict: true,
      allowPositionals: true,
      options: {
        'release-notes': { type: 'boolean', default: false },
        'public-docs': { type: 'boolean', default: false },
        file: { type: 'string', multiple: true, default: [] },
        'env-var': { type: 'string', multiple: true, default: [] },
        'commit-range': { type: 'string' },
        'before-sha': { type: 'string' },
        'after-sha': { type: 'string' },
        kind: { type: 'string', default: HYGIENE_TEXT_KIND.RELEASE_NOTE },
      },
    });
  } catch (err) {
    const msg = err && err.message ? err.message : '';
    const flagMatch = /'(--?[A-Za-z0-9_-]+)'/.exec(msg);
    const flag = flagMatch ? flagMatch[1] : 'unknown';
    if (err && err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      throw new Error(`ERR_UNKNOWN_CLI_ARG:${flag}`, { cause: err });
    }
    throw new Error(`ERR_INVALID_CLI_ARG:${flag}`, { cause: err });
  }
  if (parsed.positionals.length > 0) {
    throw new Error(`ERR_UNKNOWN_CLI_ARG:${parsed.positionals[0]}`);
  }
  const { values } = parsed;
  const files = (values.file || []).map((v) => assertNonEmptyOptionValue(v, '--file'));
  const envVars = (values['env-var'] || []).map((v) => assertNonEmptyOptionValue(v, '--env-var'));
  const commitRange =
    values['commit-range'] !== undefined ? assertNonEmptyOptionValue(values['commit-range'], '--commit-range') : null;
  const beforeSha =
    values['before-sha'] !== undefined ? assertNonEmptyOptionValue(values['before-sha'], '--before-sha') : null;
  const afterSha =
    values['after-sha'] !== undefined ? assertNonEmptyOptionValue(values['after-sha'], '--after-sha') : null;
  const kind = assertNonEmptyOptionValue(values.kind, '--kind');

  const opts = {
    releaseNotes: Boolean(values['release-notes']),
    publicDocs: Boolean(values['public-docs']),
    files,
    envVars,
    commitRange,
    beforeSha,
    afterSha,
    kind,
  };
  if (!ALLOWED_HYGIENE_KINDS.has(opts.kind)) {
    throw new Error(`ERR_INVALID_HYGIENE_KIND:${opts.kind}`);
  }
  if (Boolean(opts.beforeSha) !== Boolean(opts.afterSha)) {
    throw new Error('ERR_INCOMPLETE_PUSH_SHA_PAIR');
  }
  return opts;
}

function scanFilesAndEnv(opts, env) {
  let scanned = 0;
  const violations = [];
  const kind = opts.kind || HYGIENE_TEXT_KIND.RELEASE_NOTE;
  for (const filePath of Array.isArray(opts.files) ? opts.files : []) {
    const content = readRegularFileNoSymlink(filePath, { label: 'hygieneFile' }).toString('utf8');
    scanned += 1;
    violations.push(...scanPublicText(content, { kind, source: filePath }));
  }
  for (const envName of Array.isArray(opts.envVars) ? opts.envVars : []) {
    const val = env[envName];
    if (typeof val === 'string' && val.length > 0) {
      scanned += 1;
      violations.push(...scanPublicText(val, { kind, source: `env:${envName}` }));
    }
  }
  return { scanned, violations };
}

/**
 * Runs the configured public-text hygiene scan across release notes, public docs, files, env vars, or git commit ranges.
 *
 * @param {{ releaseNotes?: boolean, publicDocs?: boolean, files?: string[], envVars?: string[], commitRange?: string | null, beforeSha?: string | null, afterSha?: string | null, kind?: 'release-note' | 'pr' | 'commit' | 'doc' }} opts
 * @param {{ repoRoot?: string, env?: NodeJS.ProcessEnv, nodeVersion?: string }} [context]
 * @returns {{ ok: boolean, scanned: number, violationCount: number, violations: HygieneViolation[] }}
 */
function runHygieneCheck(opts, { repoRoot = REPO_ROOT, env = process.env, nodeVersion = undefined } = {}) {
  assertSupportedNodeVersion(nodeVersion);
  let scanned = 0;
  const violations = [];

  const appendResult = (res) => {
    scanned += res.scanned;
    violations.push(...res.violations);
  };
  if (opts.releaseNotes) appendResult(scanReleaseNotesDir(repoRoot));
  if (opts.publicDocs) appendResult(scanPublicDocs(repoRoot));
  appendResult(scanFilesAndEnv(opts, env));
  if (opts.commitRange) appendResult(scanCommitRange(opts.commitRange, { cwd: repoRoot }));
  if (opts.beforeSha && opts.afterSha) appendResult(scanPushRange(opts.beforeSha, opts.afterSha, { cwd: repoRoot }));

  return {
    ok: violations.length === 0,
    scanned,
    violationCount: violations.length,
    violations,
  };
}

if (require.main === module) {
  try {
    assertSupportedNodeVersion();
    const opts = parseCliArgs(process.argv.slice(2));
    if (
      !opts.releaseNotes &&
      !opts.publicDocs &&
      opts.files.length === 0 &&
      opts.envVars.length === 0 &&
      !opts.commitRange &&
      !(opts.beforeSha && opts.afterSha)
    ) {
      opts.releaseNotes = true;
      opts.publicDocs = true;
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
  HYGIENE_TEXT_KIND,
  COMMON_HYGIENE_RULES,
  get INTERNAL_DISCLOSURE_RULES() {
    return getInternalDisclosureRules();
  },
  RELEASE_NOTE_ONLY_RULES,
  PR_ONLY_RULES,
  collectProductionJsModuleStems,
  scanPublicText,
  assertSafeGitRange,
  assertSafeCommitSha,
  scanCommitRange,
  scanPushRange,
  scanReleaseNotesDir,
  scanPublicDocs,
  parseCliArgs,
  runHygieneCheck,
};
