'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const FORBIDDEN_DISCLOSURE_PATTERNS = [
  /\bI-\d{4}\b/,
  /\bD-\d{4}\b/,
  /\bT-\d{4}\b/,
  /\bVER-\d{4}\b/,
  /\bSEC-\d+\b/,
  /\bW\d+-\d+\b/,
  /\bWave\s+\d+\b/i,
  /\bRev\d+-F\d+\b/i,
  /\bTC-SEC-\d+\b/i,
  new RegExp('\\bNO' + 'SONAR\\b', 'i'),
  /\bKO-BUG-\d+\b/i,
  /\bKOTRANS-[A-Z]\d+\b/i,
  /\bS(?:1523|1529|1848|2871|6544|7773|8786|9383)\b/,
  /\bvm\.Script\b/,
  /\bReDoS\b/i,
  /\bXSS\b/,
  /\bSSRF\b/,
  /data-agy-orig-attr/,
  /\bfallbackFetch\b/,
  /64:ff9b:1/,
  /localhost\.localdomain/i,
  /cloud_api_key_/,
  /Blocking Remediation/i,
  /\bRule\s+[67]\b/,
  /\[(HIGH|MEDIUM|LOW|CRITICAL)\]/,
  /Security\s*\(D\s*[→>-]/i,
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/,
];

const HANGUL_RE = /[가-힣]/;
const LANGUAGE_SWITCH_LINK_RE = /\[(?:English|한국어)\]\([^)]+\)/;

test('Release notes & template comply with Korean-only policy, Keep a Changelog 1.1.0 format, and strict security non-disclosure hygiene', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0119', () => {
  const templatePath = path.join(REPO_ROOT, 'docs', 'templates', 'RELEASE_NOTES_TEMPLATE.md');
  const templateContent = fs.readFileSync(templatePath, 'utf8');
  assert.equal(/^## English$/m.test(templateContent), false, 'RELEASE_NOTES_TEMPLATE.md must be Korean-only (no "## English" section)');
  assert.equal(/^## 한국어$/m.test(templateContent), false, 'RELEASE_NOTES_TEMPLATE.md must not wrap Korean body in "## 한국어"');
  assert.match(templateContent, /^# vX\.Y\.Z \(YYYY-MM-DD\)$/m);
  assert.match(templateContent, /^## 핵심 변경사항$/m);
  assert.match(templateContent, /^## 상세 변경 내역$/m);
  assert.match(templateContent, /전체 변경 비교/);
  assert.match(templateContent, HANGUL_RE);
  for (const re of FORBIDDEN_DISCLOSURE_PATTERNS) {
    assert.equal(re.test(templateContent), false, `Forbidden pattern ${re} found in RELEASE_NOTES_TEMPLATE.md`);
  }

  // Ensure no RELEASE_NOTES_v*.md files clutter repository root; all live under docs/releases/
  const rootReleaseFiles = fs
    .readdirSync(REPO_ROOT)
    .filter((name) => /^RELEASE_NOTES_v\d+\.\d+\.\d+\.md$/.test(name));
  assert.deepEqual(
    rootReleaseFiles,
    [],
    `Release notes must be stored under docs/releases/, found in root: ${rootReleaseFiles.join(', ')}`
  );

  const releasesDir = path.join(REPO_ROOT, 'docs', 'releases');
  const releaseFiles = fs
    .readdirSync(releasesDir)
    .filter((name) => /^RELEASE_NOTES_v\d+\.\d+\.\d+\.md$/.test(name))
    .sort();
  assert.ok(releaseFiles.length >= 18, `Expected >= 18 release notes files, found ${releaseFiles.length}`);

  for (const fileName of releaseFiles) {
    const content = fs.readFileSync(path.join(releasesDir, fileName), 'utf8');
    const verMatch = fileName.match(/^RELEASE_NOTES_(v\d+\.\d+\.\d+)\.md$/);
    const ver = verMatch[1];

    assert.equal(/^## English$/m.test(content), false, `${fileName} must be Korean-only (forbidden "## English")`);
    assert.equal(/^## 한국어$/m.test(content), false, `${fileName} must not wrap body in "## 한국어"`);
    assert.match(content, HANGUL_RE, `${fileName} must contain Korean prose`);
    const dateHeadings = content.match(new RegExp(`^# ${ver.replaceAll('.', '\\.')} \\(\\d{4}-\\d{2}-\\d{2}\\)$`, 'gm')) || [];
    assert.equal(dateHeadings.length, 1, `${fileName} must contain exactly one ISO 8601 dated "# ${ver} (YYYY-MM-DD)" heading`);
    assert.match(content, /^## 핵심 변경사항$/m, `${fileName} missing "## 핵심 변경사항"`);
    assert.match(content, /^## 상세 변경 내역$/m, `${fileName} missing "## 상세 변경 내역"`);
    assert.match(content, /https:\/\/github\.com\/jaeseongs95\/antigravity-ko-translator\/compare\/v[\d.]+\.\.\.v[\d.]+/, `${fileName} missing compare link`);

    // Enforce Keep a Changelog / security-first ordering: when a security subsection exists under "## 상세 변경 내역", it MUST be first.
    const detailIdx = content.indexOf('## 상세 변경 내역');
    const detailRest = content.slice(detailIdx);
    const nextH2Idx = detailRest.indexOf('\n## ', 1);
    const detailSection = nextH2Idx === -1 ? detailRest : detailRest.slice(0, nextH2Idx);
    const h3Headings = [...detailSection.matchAll(/^### .+$/gm)].map((m) => m[0]);
    const securityHeadingIdx = h3Headings.findIndex((h) => /^###\s+(?:보안|Security)/i.test(h));
    if (securityHeadingIdx !== -1) {
      assert.equal(
        securityHeadingIdx,
        0,
        `${fileName} must place security subsection first under "## 상세 변경 내역", found order: ${h3Headings.join(' | ')}`
      );
    }

    for (const re of FORBIDDEN_DISCLOSURE_PATTERNS) {
      assert.equal(re.test(content), false, `Forbidden security-disclosure pattern ${re} found in ${fileName}`);
    }
  }

  // Ensure root README.md does not leak forbidden security-defect details
  const readmeContent = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  for (const re of FORBIDDEN_DISCLOSURE_PATTERNS) {
    assert.equal(re.test(readmeContent), false, `Forbidden security-disclosure pattern ${re} found in README.md`);
  }
}));

function walkMarkdownFiles(dirPath, out = []) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

function stripFencedCodeBlocks(markdown) {
  const lines = markdown.split(/\r?\n/);
  const kept = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) kept.push(line);
  }
  assert.equal(inFence, false, 'Unclosed fenced code block detected');
  return kept.join('\n');
}

const PUBLIC_DOCS_EXTRA_HYGIENE_PATTERNS = [
  /[a-zA-Z]:\\gemini\\/i,
  /sonar\.jaeseong\.dev/i,
];

test('README, SECURITY, and docs/ suite satisfy Korean-only policy, Diataxis hub reachability, relative link integrity, and public hygiene', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0120', () => {
  // Forbidden bilingual duplicate files for Korean translation project
  for (const forbiddenRel of ['README.ko.md', 'README.en.md', 'SECURITY.ko.md', 'SECURITY.en.md']) {
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, forbiddenRel)),
      false,
      `Korean-only project must not contain duplicate file: ${forbiddenRel}`
    );
  }
  const docsFiles = walkMarkdownFiles(path.join(REPO_ROOT, 'docs'));
  for (const docPath of docsFiles) {
    const rel = path.relative(REPO_ROOT, docPath).replaceAll('\\', '/');
    assert.equal(/\.(?:ko|en)\.md$/i.test(rel), false, `Korean-only project must not contain language-suffixed doc: ${rel}`);
  }

  // README.md storefront checks: Korean-only, no hardcoded patch version in H1, no language switch bar, LICENSE & SECURITY links
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, HANGUL_RE, 'README.md must be written in Korean');
  assert.equal(/^# .*\bv\d+\.\d+\.\d+/m.test(readme), false, 'README.md H1 must not hardcode patch version');
  assert.equal(LANGUAGE_SWITCH_LINK_RE.test(stripFencedCodeBlocks(readme)), false, 'README.md must not contain EN/KO language switch link');
  assert.match(readme, /\[LICENSE\]\(LICENSE\)/);
  assert.match(readme, /\[SECURITY\.md\]\(SECURITY\.md\)/);

  // SECURITY.md policy checks: Korean-only, no language switch bar, public-issue warning, PVR URL, supported versions
  const sec = fs.readFileSync(path.join(REPO_ROOT, 'SECURITY.md'), 'utf8');
  assert.match(sec, HANGUL_RE, 'SECURITY.md must be written in Korean');
  assert.equal(LANGUAGE_SWITCH_LINK_RE.test(stripFencedCodeBlocks(sec)), false, 'SECURITY.md must not contain EN/KO language switch link');
  assert.match(sec, /공개 GitHub Issue/);
  assert.match(sec, /https:\/\/github\.com\/jaeseongs95\/antigravity-ko-translator\/security\/advisories\/new/);
  assert.match(sec, /^## 지원 버전$/m);

  // Diataxis Korean-only canonical docs under docs/
  const canonicalDocs = [
    'docs/guide.md',
    'docs/tutorials/getting-started.md',
    'docs/guides/installation.md',
    'docs/guides/translation-engines.md',
    'docs/guides/operations.md',
    'docs/reference/cli.md',
    'docs/reference/configuration.md',
    'docs/reference/manifest.md',
    'docs/architecture/concepts.md',
    'docs/architecture/overview.md',
    'docs/architecture/decisions/README.md',
    'docs/TEST_CASES.md',
    'docs/releases/README.md',
    'docs/templates/README_TEMPLATE.md',
    'docs/templates/RELEASE_NOTES_TEMPLATE.md',
  ];
  for (const rel of canonicalDocs) {
    const abs = path.join(REPO_ROOT, rel);
    assert.equal(fs.existsSync(abs), true, `Missing canonical Korean doc: ${rel}`);
    const content = fs.readFileSync(abs, 'utf8');
    const prose = stripFencedCodeBlocks(content);
    assert.match(prose, HANGUL_RE, `${rel} must be written in Korean`);
    assert.equal(LANGUAGE_SWITCH_LINK_RE.test(prose), false, `${rel} must not contain EN/KO language switch link`);
    if (rel === 'docs/guide.md') {
      assert.match(prose, /\[README\]\(\.\.\/README\.md\)/, 'docs/guide.md must link back to ../README.md');
    } else {
      assert.match(prose, /\[문서 목차\]\([^)]*guide\.md\)/, `${rel} must link back to docs/guide.md`);
    }
  }

  // Validate all markdown files in README + SECURITY + docs/ + skills/ for hygiene, closed fences, single H1, and valid relative links
  const allPublicDocs = [
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'SECURITY.md'),
    ...docsFiles,
    ...walkMarkdownFiles(path.join(REPO_ROOT, 'skills')),
  ];
  const mdLinkRe = /(?<!!)\[[^\]]+\]\(([^)]+)\)/g;
  const graph = new Map();

  for (const filePath of allPublicDocs) {
    const relLabel = path.relative(REPO_ROOT, filePath).replaceAll('\\', '/');
    const raw = fs.readFileSync(filePath, 'utf8');
    const prose = stripFencedCodeBlocks(raw);

    const h1Count = (prose.match(/^# /gm) || []).length;
    assert.equal(h1Count, 1, `${relLabel} must contain exactly one H1 heading, found ${h1Count}`);

    for (const re of [...FORBIDDEN_DISCLOSURE_PATTERNS, ...PUBLIC_DOCS_EXTRA_HYGIENE_PATTERNS]) {
      assert.equal(re.test(raw), false, `Forbidden public-hygiene pattern ${re} found in ${relLabel}`);
    }

    const targets = new Set();
    for (const match of prose.matchAll(mdLinkRe)) {
      const targetRaw = match[1].trim();
      if (!targetRaw || /^(?:https?:|mailto:|#)/i.test(targetRaw)) continue;
      const targetNoAnchor = targetRaw.split('#')[0];
      if (!targetNoAnchor) continue;
      const resolved = path.resolve(path.dirname(filePath), targetNoAnchor);
      assert.equal(fs.existsSync(resolved), true, `Broken relative link "${targetRaw}" in ${relLabel}`);
      targets.add(resolved);
    }
    graph.set(filePath, targets);
  }

  // Reachability from docs/guide.md (zero orphan docs under docs/, excluding legacy redirect pointer docs/ARCHITECTURE.md)
  const guidePath = path.join(REPO_ROOT, 'docs', 'guide.md');
  const visited = new Set([guidePath]);
  const queue = [guidePath];
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const next of graph.get(cur) || []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  const allowedRedirectOnly = new Set([path.join(REPO_ROOT, 'docs', 'ARCHITECTURE.md')]);
  for (const docPath of docsFiles) {
    if (allowedRedirectOnly.has(docPath)) continue;
    const rel = path.relative(REPO_ROOT, docPath).replaceAll('\\', '/');
    assert.equal(visited.has(docPath), true, `Orphan doc not reachable from docs/guide.md: ${rel}`);
  }
}));
