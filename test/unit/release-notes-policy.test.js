'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const FORBIDDEN_DISCLOSURE_PATTERNS = [
  /\bI-00\d{2}\b/,
  /\bD-00\d{2}\b/,
  /\bT-00\d{2}\b/,
  /\bSEC-0\d\b/,
  /\bW6-0\d\b/,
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

test('Release notes & template comply with bilingual EN/KO parity, Keep a Changelog 1.1.0 format, and strict security non-disclosure policy', () => {
  const templatePath = path.join(REPO_ROOT, 'docs', 'templates', 'RELEASE_NOTES_TEMPLATE.md');
  const templateContent = fs.readFileSync(templatePath, 'utf8');
  assert.match(templateContent, /^## English$/m);
  assert.match(templateContent, /^## 한국어$/m);
  assert.match(templateContent, /^# vX\.Y\.Z \(YYYY-MM-DD\)$/m);
  assert.match(templateContent, /^## Highlights$/m);
  assert.match(templateContent, /^## 핵심 변경사항$/m);
  assert.match(templateContent, /^## What's Changed$/m);
  assert.match(templateContent, /^## 상세 변경 내역$/m);
  assert.match(templateContent, /Full Changelog/);
  assert.match(templateContent, /전체 변경 비교/);
  for (const re of FORBIDDEN_DISCLOSURE_PATTERNS) {
    assert.equal(re.test(templateContent), false, `Forbidden pattern ${re} found in RELEASE_NOTES_TEMPLATE.md`);
  }

  const releaseFiles = fs
    .readdirSync(REPO_ROOT)
    .filter((name) => /^RELEASE_NOTES_v\d+\.\d+\.\d+\.md$/.test(name))
    .sort();
  assert.ok(releaseFiles.length >= 18, `Expected >= 18 release notes files, found ${releaseFiles.length}`);

  for (const fileName of releaseFiles) {
    const content = fs.readFileSync(path.join(REPO_ROOT, fileName), 'utf8');
    const verMatch = fileName.match(/^RELEASE_NOTES_(v\d+\.\d+\.\d+)\.md$/);
    const ver = verMatch[1];

    assert.match(content, /^## English$/m, `${fileName} missing "## English" section`);
    assert.match(content, /^## 한국어$/m, `${fileName} missing "## 한국어" section`);
    const dateHeadings = content.match(new RegExp(`^# ${ver.replaceAll('.', '\\.')} \\(\\d{4}-\\d{2}-\\d{2}\\)$`, 'gm')) || [];
    assert.equal(dateHeadings.length, 2, `${fileName} must contain ISO 8601 dated "# ${ver} (YYYY-MM-DD)" in both EN and KO`);
    assert.match(content, /^## Highlights$/m, `${fileName} missing "## Highlights"`);
    assert.match(content, /^## 핵심 변경사항$/m, `${fileName} missing "## 핵심 변경사항"`);
    assert.match(content, /^## What's Changed$/m, `${fileName} missing "## What's Changed"`);
    assert.match(content, /^## 상세 변경 내역$/m, `${fileName} missing "## 상세 변경 내역"`);
    assert.match(content, /https:\/\/github\.com\/jaeseongs95\/antigravity-ko-translator\/compare\/v[\d.]+\.\.\.v[\d.]+/, `${fileName} missing Full Changelog compare link`);

    for (const re of FORBIDDEN_DISCLOSURE_PATTERNS) {
      assert.equal(re.test(content), false, `Forbidden security-disclosure pattern ${re} found in ${fileName}`);
    }
  }

  // Also ensure public README.md and README.ko.md do not leak forbidden security-defect details
  for (const readmeName of ['README.md', 'README.ko.md']) {
    const readmeContent = fs.readFileSync(path.join(REPO_ROOT, readmeName), 'utf8');
    for (const re of FORBIDDEN_DISCLOSURE_PATTERNS) {
      assert.equal(re.test(readmeContent), false, `Forbidden security-disclosure pattern ${re} found in ${readmeName}`);
    }
  }
});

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

test('README and docs/ suite satisfy bilingual EN/KO parity, relative link integrity, Diataxis hub reachability, and public hygiene', () => {
  const readmeEn = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const readmeKo = fs.readFileSync(path.join(REPO_ROOT, 'README.ko.md'), 'utf8');

  // README storefront checks: no hardcoded patch version in H1, mutual EN/KO links, LICENSE link
  assert.equal(/^# .*\bv\d+\.\d+\.\d+/m.test(readmeEn), false, 'README.md H1 must not hardcode patch version');
  assert.equal(/^# .*\bv\d+\.\d+\.\d+/m.test(readmeKo), false, 'README.ko.md H1 must not hardcode patch version');
  assert.match(readmeEn, /\[한국어\]\(README\.ko\.md\)/);
  assert.match(readmeKo, /\[English\]\(README\.md\)/);
  assert.match(readmeEn, /\[LICENSE\]\(LICENSE\)/);
  assert.match(readmeKo, /\[LICENSE\]\(LICENSE\)/);
  assert.match(readmeEn, /\[SECURITY\.md\]\(SECURITY\.md\)/);
  assert.match(readmeKo, /\[SECURITY\.ko\.md\]\(SECURITY\.ko\.md\)/);

  // SECURITY.md & SECURITY.ko.md policy checks
  const secEn = fs.readFileSync(path.join(REPO_ROOT, 'SECURITY.md'), 'utf8');
  const secKo = fs.readFileSync(path.join(REPO_ROOT, 'SECURITY.ko.md'), 'utf8');
  assert.match(secEn, /\[한국어\]\(SECURITY\.ko\.md\)/);
  assert.match(secKo, /\[English\]\(SECURITY\.md\)/);
  assert.match(secEn, /do not report security vulnerabilities through public GitHub issues/i);
  assert.match(secKo, /공개 GitHub Issue/);
  assert.match(secEn, /https:\/\/github\.com\/jaeseongs95\/antigravity-ko-translator\/security\/advisories\/new/);
  assert.match(secKo, /https:\/\/github\.com\/jaeseongs95\/antigravity-ko-translator\/security\/advisories\/new/);
  assert.match(secEn, /^## Supported Versions$/m);
  assert.match(secKo, /^## 지원 버전$/m);

  // Bilingual 1:1 Diataxis pairs under docs/
  const bilingualDocBases = [
    'docs/guide',
    'docs/tutorials/getting-started',
    'docs/guides/installation',
    'docs/guides/translation-engines',
    'docs/guides/operations',
    'docs/reference/cli',
    'docs/reference/configuration',
    'docs/reference/manifest',
    'docs/architecture/concepts',
    'docs/architecture/overview',
  ];
  for (const base of bilingualDocBases) {
    const enPath = path.join(REPO_ROOT, `${base}.md`);
    const koPath = path.join(REPO_ROOT, `${base}.ko.md`);
    assert.equal(fs.existsSync(enPath), true, `Missing English doc: ${base}.md`);
    assert.equal(fs.existsSync(koPath), true, `Missing Korean doc: ${base}.ko.md`);
    const enName = path.basename(enPath);
    const koName = path.basename(koPath);
    assert.match(fs.readFileSync(enPath, 'utf8'), new RegExp(`\\(${koName.replaceAll('.', '\\.')}\\)`), `${base}.md missing Korean switch link`);
    assert.match(fs.readFileSync(koPath, 'utf8'), new RegExp(`\\(${enName.replaceAll('.', '\\.')}\\)`), `${base}.ko.md missing English switch link`);
  }

  // Validate all markdown files in README + SECURITY + docs/ + skills/ for hygiene, closed fences, and valid relative links
  const allPublicDocs = [
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'README.ko.md'),
    path.join(REPO_ROOT, 'SECURITY.md'),
    path.join(REPO_ROOT, 'SECURITY.ko.md'),
    ...walkMarkdownFiles(path.join(REPO_ROOT, 'docs')),
    ...walkMarkdownFiles(path.join(REPO_ROOT, 'skills')),
  ];
  const mdLinkRe = /(?<!!)\[[^\]]+\]\(([^)]+)\)/g;

  for (const filePath of allPublicDocs) {
    const relLabel = path.relative(REPO_ROOT, filePath).replaceAll('\\', '/');
    const raw = fs.readFileSync(filePath, 'utf8');
    const prose = stripFencedCodeBlocks(raw);

    for (const re of [...FORBIDDEN_DISCLOSURE_PATTERNS, ...PUBLIC_DOCS_EXTRA_HYGIENE_PATTERNS]) {
      assert.equal(re.test(raw), false, `Forbidden public-hygiene pattern ${re} found in ${relLabel}`);
    }

    const isKoDoc = filePath.endsWith('.ko.md');
    for (const match of prose.matchAll(mdLinkRe)) {
      const targetRaw = match[1].trim();
      if (!targetRaw || /^(?:https?:|mailto:|#)/i.test(targetRaw)) continue;
      const targetNoAnchor = targetRaw.split('#')[0];
      if (!targetNoAnchor) continue;
      const resolved = path.resolve(path.dirname(filePath), targetNoAnchor);
      assert.equal(fs.existsSync(resolved), true, `Broken relative link "${targetRaw}" in ${relLabel}`);

      // In *.ko.md files, internal links to docs with a Korean counterpart must point to *.ko.md (except the explicit top language switch)
      if (isKoDoc && targetNoAnchor.endsWith('.md') && !targetNoAnchor.endsWith('.ko.md')) {
        const koCounterpart = resolved.replace(/\.md$/, '.ko.md');
        const isLanguageSwitch = path.resolve(path.dirname(filePath), path.basename(filePath).replace(/\.ko\.md$/, '.md')) === resolved;
        if (!isLanguageSwitch && fs.existsSync(koCounterpart)) {
          assert.fail(`Korean doc ${relLabel} links to English "${targetRaw}" instead of Korean counterpart`);
        }
      }
    }
  }
});
