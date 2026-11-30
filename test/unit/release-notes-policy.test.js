'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const FORBIDDEN_DISCLOSURE_PATTERNS = [
  /\bI-00\d{2}\b/,
  /\bSEC-0\d\b/,
  /\bW6-0\d\b/,
  /\bWave\s+\d+\b/i,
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
