'use strict';

const { createFrozenMembershipSet } = require('./enums');

const PLACEHOLDER_TOKEN_REGEX = /(?:⟦|\[|【)\s*[CT]\d+\s*(?:⟧|\]|】)/gi;
const QUOTED_KO_AND_URL_REGEX =
  /"(?=[^"\n]{0,139}[가-힣])[^"\n]{1,140}"|“(?=[^”\n]{0,139}[가-힣])[^”\n]{1,140}”|(?<![A-Za-z0-9⟧])'(?=[^'\n]{0,79}[가-힣])[^'\n]{1,80}'(?![A-Za-z0-9])|\bhttps?:\/\/\S+/g;
const KNOWN_FILE_EXT_SET = createFrozenMembershipSet([
  'md',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'json',
  'jsonl',
  'py',
  'sh',
  'ps1',
  'yaml',
  'yml',
  'toml',
  'html',
  'css',
  'asar',
  'exe',
  'lock',
]);
const DOT_PATH_RUN_REGEX = /[A-Za-z0-9_.-]+/g;
const CLI_AND_IDENTIFIER_REGEX =
  /(?:--[a-z0-9-]+)|\b(?:[A-Z0-9]+-[A-Za-z0-9-]+|[a-z]+-[0-9][a-z0-9-]*)\b|\b[a-zA-Z0-9]+(?:_[a-zA-Z0-9]+)+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b/g;

function isAsciiWordCode(code) {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

/**
 * Replaces file-extension path tokens (e.g. `foo.bar.js`) in strict O(N) linear time
 * without regex backtracking on adversarial dot-separated strings.
 *
 * @param {string} text
 * @param {(match: string) => string} replaceFn
 * @returns {string}
 */
function replaceFileExtPathsLinear(text, replaceFn) {
  if (!text || text.indexOf('.') === -1) return text;
  return text.replace(DOT_PATH_RUN_REGEX, (run) => {
    if (run.indexOf('.') === -1) return run;
    return replaceFileExtPathsInRun(run, replaceFn);
  });
}

function replaceFileExtPathsInRun(run, replaceFn) {
  const n = run.length;
  let out = '';
  let cursor = 0;
  while (cursor < n) {
    let start = cursor;
    while (start < n && !isAsciiWordCode(run.charCodeAt(start))) {
      start += 1;
    }
    if (start >= n) break;
    const matchEnd = findRightmostFileExtEnd(run, start);
    if (matchEnd > start) {
      out += run.slice(cursor, start) + replaceFn(run.slice(start, matchEnd));
      cursor = matchEnd;
    } else {
      break;
    }
  }
  return cursor === 0 ? run : out + run.slice(cursor);
}

function findRightmostFileExtEnd(run, start) {
  const n = run.length;
  let bestEnd = -1;
  let i = start;
  while (i < n) {
    if (run.charCodeAt(i) === 46 && i > start) {
      let extEnd = i + 1;
      while (extEnd < n && isAsciiWordCode(run.charCodeAt(extEnd))) {
        extEnd += 1;
      }
      const extLen = extEnd - (i + 1);
      if (extLen >= 2 && extLen <= 5 && KNOWN_FILE_EXT_SET.has(run.slice(i + 1, extEnd))) {
        bestEnd = extEnd;
      }
      i = extEnd;
    } else {
      i += 1;
    }
  }
  return bestEnd;
}
const RESTORE_TOKEN_WITH_PARTICLE_REGEX =
  /(?:⟦|\[|【)\s*T(\d+)\s*(?:⟧|\]|】)(?:(\(으\)로|\(을\)를|\(이\)가|\(은\)는|\(과\)와|으로|로|와|과|를|을|가|이|는|은)(?=$|[\s.,;:!?)]))?/gi;
const QUOTED_KOREAN_PARTICLE_REGEX =
  /(?<![가-힣A-Za-z0-9_.-])([가-힣A-Za-z0-9_.-]+)(['"`”’⟧\]】]+)(\(으\)로|\(을\)를|\(이\)가|\(은\)는|\(과\)와|으로|로|와|과|를|을|가|이|는|은)(?=$|[\s.,;:!?)])/g;
const TRAILING_TOKEN_STRIP_CHARS = createFrozenMembershipSet(["'", '"', '`', '”', '’', '⟧', ']', '】', ')', '}', '/']);
const TWO_LATIN_LETTERS_RE = /[A-Za-z]{2}/;
const HANGUL_SYLLABLE_RE = /[가-힣]/;
const CJK_KANA_TEST_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const CJK_KANA_GLOBAL_RE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g;
const APOSTROPHE_CORRUPTION_RE = /'(?:s|m|re|ve|ll|d|t)\b[^'\n]+'/i;
const LEAKED_T_TOKEN_RE = /(?:⟦|\[|【)\s*T\d+\s*(?:⟧|\]|】)/i;
const SRC_CODE_TOKEN_NUM_RE = /⟦C(\d+)⟧/g;
const TRANS_CODE_TOKEN_NUM_RE = /(?:⟦|\[|【)\s*C(\d+)\s*(?:⟧|\]|】)/gi;
const EN_WORD_SCAN_RE = /[A-Za-z]{2,}/g;


function extractTokenizedSegmentsFromMarkdown(rawThinking) {
  const out = [];
  const blocks = String(rawThinking || '')
    .trim()
    .split(/\n\s*\n+/);
  for (const blk of blocks) {
    const trimmed = blk.trim();
    if (!trimmed || trimmed.startsWith('```')) continue;
    const lines = trimmed.split(/\r?\n/);
    const isList = lines.every((l) => /^\s*(?:[-*+]|\d+\.)\s+/.test(l));
    if (isList) {
      for (const line of lines) {
        const itemBody = line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '');
        const tok = normalizeMarkdownSegmentToTokenizedText(itemBody);
        if (tok && !isAlreadyKoreanOrNonEnglish(tok)) out.push(tok);
      }
    } else {
      const tok = normalizeMarkdownSegmentToTokenizedText(trimmed);
      if (tok && !isAlreadyKoreanOrNonEnglish(tok)) out.push(tok);
    }
  }
  return out;
}

function normalizeMarkdownSegmentToTokenizedText(seg) {
  let s = String(seg || '').trim();
  if (!s) return '';
  s = s.replace(/^#{1,6}\s+/, '');
  let codeIdx = 0;
  s = replaceInlineBacktickCodeSpans(s, () => `⟦C${codeIdx++}⟧`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
  s = s.replace(/__([^_]+)__/g, '$1');
  return s.trim();
}

/**
 * Restores `⟦T#⟧` placeholders in translated text and normalizes adjacent Korean postposition particles.
 *
 * @param {string} translatedText
 * @param {string[]} savedTokens
 * @returns {string}
 */
function restoreIdentifiersInThoughtText(translatedText, savedTokens) {
  if (!translatedText) return translatedText;
  const tokens = Array.isArray(savedTokens) ? savedTokens : [];
  const restored = tokens.length
    ? String(translatedText).replace(RESTORE_TOKEN_WITH_PARTICLE_REGEX, (full, num, particle) => {
        const idx = Number.parseInt(num, 10);
        if (tokens[idx] === undefined) return full;
        const tokenStr = tokens[idx];
        if (!particle) return tokenStr;
        const jong = resolveLastHangulJongseong(tokenStr);
        return tokenStr + selectKoreanParticleByJongseong(jong, particle);
      })
    : String(translatedText);
  return fixQuotedKoreanParticles(restored);
}

function fixQuotedKoreanParticles(text) {
  if (!text) return text;
  return String(text).replace(QUOTED_KOREAN_PARTICLE_REGEX, (full, innerToken, closingQuote, particle) => {
    const jong = resolveLastHangulJongseong(innerToken);
    if (jong === null) return full;
    return innerToken + closingQuote + selectKoreanParticleByJongseong(jong, particle);
  });
}

/**
 * Protects inline code spans, CLI flags, file paths, and identifiers using `⟦T#⟧` placeholders before translation.
 *
 * @param {string} text
 * @returns {{ protectedText: string, savedTokens: string[] }}
 */
function protectIdentifiersInThoughtText(text) {
  const savedTokens = [];
  const saveToken = (match) => {
    const idx = savedTokens.length;
    savedTokens.push(match);
    return `⟦T${idx}⟧`;
  };
  let cur = replaceInlineBacktickCodeSpans(String(text || ''), saveToken);
  if (cur.includes('"') || cur.includes('“') || cur.includes("'") || cur.includes('://')) {
    cur = cur.replace(QUOTED_KO_AND_URL_REGEX, saveToken);
  }
  cur = replaceFileExtPathsLinear(cur, saveToken);
  const protectedText = cur.replace(CLI_AND_IDENTIFIER_REGEX, saveToken);
  return { protectedText, savedTokens };
}

function isInvalidCachedOrTranslatedText(translated, sourceText) {
  if (!translated || typeof translated !== 'string') return true;
  const t = translated.trim();
  if (!t || !HANGUL_SYLLABLE_RE.test(t)) return true;
  const src = String(sourceText || '');
  if (CJK_KANA_TEST_RE.test(t)) {
    CJK_KANA_GLOBAL_RE.lastIndex = 0;
    let cm;
    while ((cm = CJK_KANA_GLOBAL_RE.exec(t)) !== null) {
      if (!src.includes(cm[0])) return true;
    }
  }
  if (APOSTROPHE_CORRUPTION_RE.test(t)) {
    return true;
  }
  if (LEAKED_T_TOKEN_RE.test(t)) {
    return true;
  }
  if (src.includes('⟦C')) {
    let foundNums = null;
    SRC_CODE_TOKEN_NUM_RE.lastIndex = 0;
    let sm;
    while ((sm = SRC_CODE_TOKEN_NUM_RE.exec(src)) !== null) {
      if (!foundNums) {
        foundNums = new Set();
        TRANS_CODE_TOKEN_NUM_RE.lastIndex = 0;
        let tm;
        while ((tm = TRANS_CODE_TOKEN_NUM_RE.exec(t)) !== null) {
          foundNums.add(tm[1]);
        }
      }
      if (!foundNums.has(sm[1])) return true;
    }
  }
  return false;
}

function isAlreadyKoreanOrNonEnglish(text) {
  if (!text || typeof text !== 'string') return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (!TWO_LATIN_LETTERS_RE.test(trimmed)) return true;

  let stripped = trimmed;
  if (stripped.includes('⟦') || stripped.includes('[') || stripped.includes('【')) {
    stripped = stripped.replace(PLACEHOLDER_TOKEN_REGEX, ' ');
  }
  if (stripped.includes('`')) {
    stripped = replaceInlineBacktickCodeSpans(stripped, () => ' ');
  }
  if (
    stripped.includes('"') ||
    stripped.includes('“') ||
    stripped.includes("'") ||
    stripped.includes('://')
  ) {
    stripped = stripped.replace(QUOTED_KO_AND_URL_REGEX, ' ');
  }
  if (stripped.includes('.')) {
    stripped = replaceFileExtPathsLinear(stripped, () => ' ');
  }
  stripped = stripped.replace(CLI_AND_IDENTIFIER_REGEX, ' ');

  let enWordCount = 0;
  let enCharCount = 0;
  EN_WORD_SCAN_RE.lastIndex = 0;
  let m;
  while ((m = EN_WORD_SCAN_RE.exec(stripped)) !== null) {
    enWordCount += 1;
    enCharCount += m[0].length;
  }
  if (enWordCount < 2) return true;

  let koCount = 0;
  for (let i = 0; i < stripped.length; i++) {
    const code = stripped.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7a3) {
      koCount += 1;
    }
  }
  if (koCount >= 2 && koCount >= enCharCount * 0.25) return true;
  return false;
}

function resolveLastHangulJongseong(tokenText) {
  if (!tokenText) return null;
  const raw = String(tokenText);
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (TRAILING_TOKEN_STRIP_CHARS.has(ch) || ch.trim() === '') {
      end -= 1;
    } else {
      break;
    }
  }
  const stripped = end === raw.length ? raw : raw.slice(0, end);
  if (!stripped) return null;
  const lastCh = stripped[stripped.length - 1];
  const code = lastCh.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    return (code - 0xac00) % 28;
  }
  if (lastCh >= '0' && lastCh <= '9') {
    if (lastCh === '1' || lastCh === '7' || lastCh === '8') return 8;
    if (lastCh === '0' || lastCh === '3' || lastCh === '6') return 1;
    return 0;
  }
  let alphaStart = stripped.length;
  while (alphaStart > 0) {
    const cc = stripped.charCodeAt(alphaStart - 1);
    if ((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122)) {
      alphaStart -= 1;
    } else {
      break;
    }
  }
  if (alphaStart < stripped.length) {
    return resolveEnglishWordJongseong(stripped.slice(alphaStart));
  }
  return null;
}

function resolveEnglishWordJongseong(word) {
  if (!word) return null;
  const isShortUpperInitialism =
    /^[A-Z]{1,3}$/.test(word) &&
    !/^(?:APP|MAP|TOP|POP|TIP|ZIP|PIP|GET|SET|LET|NET|GIT|DOT|BOT|CUT|PUT|CAT|BAT|HAT|RAT|SAT|FAT|MAT|PAT|TAB|JOB|WEB|SUB|DOC|MAC)$/.test(
      word
    );
  if (word.length === 1 || !/[AEIOUYaeiouy]/.test(word) || isShortUpperInitialism) {
    const lastUpper = word[word.length - 1].toUpperCase();
    if (lastUpper === 'L' || lastUpper === 'R') return 8;
    if (lastUpper === 'M' || lastUpper === 'N') return 1;
    return 0;
  }

  const lower = word.toLowerCase();
  if (/[aeiouwy]$/.test(lower)) return 0;
  if (lower.endsWith('e')) {
    if (lower.endsWith('le')) return 8;
    if (/[mn]e$/.test(lower) || lower === 'type') return 1;
    return 0;
  }
  if (lower.endsWith('l')) return 8;
  if (lower.endsWith('m') || lower.endsWith('n')) return 1;
  if (lower.endsWith('ng')) return 1;
  if (/(?:ck|[aiou]k)$/.test(lower) && !/(?:eak|oak)$/.test(lower)) return 1;
  if (/[aeiou]c$/.test(lower)) return 1;
  if (/(?:pp|[aeiou]p)$/.test(lower)) return 1;
  if (/(?:^|[^aeiou])[aeiou]t$/.test(lower) || /(?:out|cut|put)$/.test(lower)) return 1;
  if (/(?:bb|[aeiou]b)$/.test(lower)) return 1;
  return 0;
}

/**
 * Selects the grammatically correct Korean postposition particle based on final consonant index (`jong`: `0` = none, `8` = rieul, `1..27` = consonant, or `null`/`undefined`).
 *
 * @param {number | null | undefined} jong
 * @param {string} particle
 * @returns {string}
 */
function selectKoreanParticleByJongseong(jong, particle) {
  if (jong === null || jong === undefined) {
    switch (particle) {
      case '(과)와':
        return '와';
      case '(을)를':
        return '를';
      case '(이)가':
        return '가';
      case '(은)는':
        return '는';
      case '(으)로':
        return '로';
      default:
        return particle;
    }
  }
  const hasJong = jong !== 0;
  const isRieul = jong === 8;
  switch (particle) {
    case '와':
    case '과':
    case '(과)와':
      return hasJong ? '과' : '와';
    case '를':
    case '을':
    case '(을)를':
      return hasJong ? '을' : '를';
    case '가':
    case '이':
    case '(이)가':
      return hasJong ? '이' : '가';
    case '는':
    case '은':
    case '(은)는':
      return hasJong ? '은' : '는';
    case '로':
    case '으로':
    case '(으)로':
      return !hasJong || isRieul ? '로' : '으로';
    default:
      return particle;
  }
}

/**
 * Replaces single-line inline backtick code spans in strict O(N) linear time without regex backtracking.
 *
 * @param {string} text
 * @param {(match: string) => string} replaceFn
 * @returns {string}
 */
function replaceInlineBacktickCodeSpans(text, replaceFn) {
  const raw = String(text || '');
  if (!raw || raw.indexOf('`') === -1) return raw;
  if (raw.indexOf('\n') === -1) {
    return replaceInlineBacktickCodeSpansInLine(raw, replaceFn);
  }
  return raw
    .split('\n')
    .map((line) => replaceInlineBacktickCodeSpansInLine(line, replaceFn))
    .join('\n');
}

function replaceInlineBacktickCodeSpansInLine(line, replaceFn) {
  if (!line || line.indexOf('`') === -1) return line;
  const runs = collectBacktickRuns(line);
  if (runs.length < 2) return line;

  const nextEndByLen = new Map();
  const closeEndByStart = new Map();
  for (const run of runs.slice().reverse()) {
    const closeEnd = nextEndByLen.get(run.len);
    if (closeEnd !== undefined) {
      closeEndByStart.set(run.start, closeEnd);
    }
    nextEndByLen.set(run.len, run.end);
  }

  let out = '';
  let cursor = 0;
  for (const openRun of runs) {
    if (openRun.start < cursor) continue;
    const closeEnd = closeEndByStart.get(openRun.start);
    if (closeEnd !== undefined) {
      out += line.slice(cursor, openRun.start);
      out += replaceFn(line.slice(openRun.start, closeEnd));
      cursor = closeEnd;
    }
  }
  return cursor === 0 ? line : out + line.slice(cursor);
}

function collectBacktickRuns(line) {
  const n = line.length;
  const runs = [];
  let i = 0;
  while (i < n) {
    if (line.charCodeAt(i) === 96) {
      const start = i;
      while (i < n && line.charCodeAt(i) === 96) {
        i += 1;
      }
      runs.push({ start, end: i, len: i - start });
    } else {
      i += 1;
    }
  }
  return runs;
}

module.exports = {
  replaceInlineBacktickCodeSpans,
  selectKoreanParticleByJongseong,
  resolveEnglishWordJongseong,
  resolveLastHangulJongseong,
  isAlreadyKoreanOrNonEnglish,
  isInvalidCachedOrTranslatedText,
  protectIdentifiersInThoughtText,
  fixQuotedKoreanParticles,
  restoreIdentifiersInThoughtText,
  normalizeMarkdownSegmentToTokenizedText,
  extractTokenizedSegmentsFromMarkdown,
};
