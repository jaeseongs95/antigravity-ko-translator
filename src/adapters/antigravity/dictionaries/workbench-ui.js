'use strict';

const { deepFreeze } = require('../../../core/enums');
const WORKBENCH_UI_ENTRIES = deepFreeze(require('./workbench-ui-entries.json'));

const DYNAMIC_TOOL_VERB_PREFIXES = [
  ['reading ', '읽는 중'],
  ['read ', '읽음'],
  ['editing ', '수정 중'],
  ['edited ', '수정함'],
  ['creating ', '생성 중'],
  ['created ', '생성함'],
  ['deleting ', '삭제 중'],
  ['deleted ', '삭제함'],
  ['listing ', '목록 조회 중'],
  ['listed ', '목록 조회함'],
  ['searching for ', '검색 중'],
  ['searching ', '검색 중'],
  ['searched for ', '검색함'],
  ['searched ', '검색함'],
  ['analyzing ', '분석 중'],
  ['analyzed ', '분석함'],
  ['running ', '실행 중'],
  ['ran ', '실행함'],
  ['viewing ', '확인 중'],
  ['viewed ', '확인함'],
  ['fetching ', '가져오는 중'],
  ['fetched ', '가져옴'],
  ['exploring ', '탐색 중'],
  ['explored ', '탐색함'],
];

const DYNAMIC_TOOL_VERB_BY_FIRST_CHAR = new Map();
for (const pair of DYNAMIC_TOOL_VERB_PREFIXES) {
  const ch = pair[0][0];
  let list = DYNAMIC_TOOL_VERB_BY_FIRST_CHAR.get(ch);
  if (!list) {
    list = [];
    DYNAMIC_TOOL_VERB_BY_FIRST_CHAR.set(ch, list);
  }
  list.push(pair);
}

function normalizeHorizontalSpaces(str) {
  return String(str || '').trim().replace(/[ \t]+/g, ' ');
}

function matchAfterPrefix(norm, lower, prefixes) {
  if (typeof prefixes === 'string') {
    if (!lower.startsWith(prefixes)) return null;
    const rest = norm.slice(prefixes.length).trim();
    return rest || null;
  }
  for (let i = 0; i < prefixes.length; i++) {
    const p = prefixes[i];
    if (lower.startsWith(p)) {
      const rest = norm.slice(p.length).trim();
      if (rest) return rest;
    }
  }
  return null;
}

function matchBetween(norm, lower, prefixes, suffixes) {
  if (typeof prefixes === 'string' && typeof suffixes === 'string') {
    if (!lower.startsWith(prefixes) || !lower.endsWith(suffixes)) return null;
    if (norm.length <= prefixes.length + suffixes.length) return null;
    const inner = norm.slice(prefixes.length, norm.length - suffixes.length).trim();
    return inner || null;
  }
  const pList = Array.isArray(prefixes) ? prefixes : [prefixes];
  const sList = Array.isArray(suffixes) ? suffixes : [suffixes];
  for (let i = 0; i < pList.length; i++) {
    const p = pList[i];
    if (!lower.startsWith(p)) continue;
    for (let j = 0; j < sList.length; j++) {
      const s = sList[j];
      if (lower.endsWith(s) && norm.length > p.length + s.length) {
        const inner = norm.slice(p.length, norm.length - s.length).trim();
        if (inner) return inner;
      }
    }
  }
  return null;
}

function matchBulletTail(norm, lower, prefixLower) {
  if (!lower.startsWith(prefixLower)) return null;
  const after = norm.slice(prefixLower.length).trimStart();
  if (!after) return null;
  const first = after[0];
  if (first !== '\u00b7' && first !== '\u2022') return null;
  const rest = after.slice(1).trim();
  return rest || null;
}

function splitLastBullet(norm) {
  const idx = Math.max(norm.lastIndexOf('\u00b7'), norm.lastIndexOf('\u2022'));
  if (idx <= 0) return null;
  const left = norm.slice(0, idx).trim();
  const right = norm.slice(idx + 1).trim();
  if (!left || !right) return null;
  return [left, right];
}

const SEARCH_NO_MATCH_NOUN_MAP = {
  automations: '자동화',
  'scheduled tasks': '예약 작업',
  tasks: '작업',
  conversations: '대화',
  projects: '프로젝트',
  skills: '스킬',
  rules: '규칙',
  plugins: '플러그인',
  results: '결과',
};

const ADD_ITEM_NOUN_MAP = {
  automation: '자동화',
  'scheduled task': '예약 작업',
  task: '작업',
  project: '프로젝트',
  workspace: '작업공간',
};

/**
 * Formats an English duration token (e.g. `"12s"`, `"2m 30s"`) into localized Korean units.
 *
 * @param {string} rawDur
 * @returns {string}
 */
function formatDurationKo(rawDur) {
  if (!rawDur) return rawDur;
  let s = normalizeHorizontalSpaces(rawDur);
  if (s === '<1s' || s === '< 1s') return '1초 미만';
  s = s.replace(/(?<!\d)(\d+) ?w(?:eeks?|k)?\b/gi, '$1주');
  s = s.replace(/(?<!\d)(\d+) ?d(?:ays?)?\b/gi, '$1일');
  s = s.replace(/(?<!\d)(\d+) ?h(?:ours?|r)?\b/gi, '$1시간');
  s = s.replace(/(?<!\d)(\d+) ?m(?:in(?:ute)?s?)?\b/gi, '$1분');
  s = s.replace(/(?<!\d)(\d+) ?s(?:ec(?:ond)?s?)?\b/gi, '$1초');
  return s;
}

const ASCII_LETTER_RE = /[A-Za-z]/;
const DIGIT_UNIT_SHORT_RE = /^(\d+)\s*([smhdw])$/i;
const DIGIT_AGO_RE = /^(\d+)\s*(s(?:ec(?:ond)?s?)?|m(?:in(?:ute)?s?)?|h(?:ours?|r)?|d(?:ays?)?|w(?:eeks?|k)?|mo(?:nths?)?)\s+ago$/i;
const UPDATED_AGO_RE = /^Updated\s+(\d+)\s*(s(?:ec(?:ond)?s?)?|m(?:in(?:ute)?s?)?|h(?:ours?|r)?|d(?:ays?)?)\s+ago$/i;
const DIGIT_TOOLS_RE = /^(\d+)\s+tools?\s+(enabled|disabled|available)$/i;
const DIGIT_SERVERS_ENABLED_RE = /^(\d+)\s+servers?\s+enabled$/i;
const DIGIT_SUBAGENTS_TASKS_BLOCKED_RE = /^(\d+)\s+(subagents\/tasks|subagents?|tasks?)\s+running,\s*(\d+)\s+(?:subagents?\s+)?blocked$/i;
const DIGIT_SUBAGENTS_TASKS_RUNNING_RE = /^(\d+)\s+(subagents\/tasks|subagents?|tasks?)\s+running$/i;
const DIGIT_SUBAGENTS_BLOCKED_RE = /^(\d+)\s+subagents?\s+blocked$/i;
const DIGIT_BLOCKED_RE = /^(\d+)\s+blocked$/i;
const DIGIT_FILES_CHANGED_RE = /^(\d+)\s+files?\s+changed$/i;
const DIGIT_SIMPLE_COUNT_RE = /^(\d+)\s+(comments?|turns?|subagents?|chunks?|text resources?|images?|results?|questions?)$/i;
const PAREN_COUNT_RE = /^\((\d+)\s+(subagents?|steps?)\)$/i;

const TOOL_COUNT_FILES_RE = /^(Read|Edited|Created|Deleted|Explored|Searched|Analyzed)\s+(\d+)\s+files?$/i;
const TOOL_COUNT_COMMANDS_RE = /^Ran\s+(\d+)\s+commands?$/i;
const TOOL_COUNT_LISTED_RE = /^Listed\s+(\d+)\s+(?:files?|directories|folders?)$/i;

const TOOL_FILE_VERB_KO_MAP = Object.freeze({
  read: '읽음',
  edited: '수정함',
  created: '생성함',
  deleted: '삭제함',
  explored: '탐색함',
  searched: '검색함',
  analyzed: '분석함',
});

const TOOL_CLAUSE_EXACT_MAP = new Map([
  ['explored', '탐색함'],
  ['exploring', '탐색 중'],
  ['explored files', '파일 탐색'],
  ['explored file', '파일 탐색'],
  ['exploring files', '파일 탐색 중'],
  ['exploring file', '파일 탐색 중'],
  ['explored artifacts', '산출물 탐색'],
  ['explored artifact', '산출물 탐색'],
  ['exploring artifacts', '산출물 탐색 중'],
  ['exploring artifact', '산출물 탐색 중'],
  ['ran commands', '명령 실행'],
  ['ran command', '명령 실행'],
  ['running commands', '명령 실행 중'],
  ['running command', '명령 실행 중'],
  ['edited files', '파일 수정'],
  ['edited file', '파일 수정'],
  ['editing files', '파일 수정 중'],
  ['editing file', '파일 수정 중'],
  ['edited artifacts', '산출물 수정'],
  ['edited artifact', '산출물 수정'],
  ['editing artifacts', '산출물 수정 중'],
  ['editing artifact', '산출물 수정 중'],
  ['created files', '파일 생성'],
  ['created file', '파일 생성'],
  ['creating files', '파일 생성 중'],
  ['creating file', '파일 생성 중'],
  ['created artifacts', '산출물 생성'],
  ['created artifact', '산출물 생성'],
  ['creating artifacts', '산출물 생성 중'],
  ['creating artifact', '산출물 생성 중'],
  ['deleted files', '파일 삭제'],
  ['deleted file', '파일 삭제'],
  ['deleting files', '파일 삭제 중'],
  ['deleting file', '파일 삭제 중'],
  ['deleted artifacts', '산출물 삭제'],
  ['deleted artifact', '산출물 삭제'],
  ['deleting artifacts', '산출물 삭제 중'],
  ['deleting artifact', '산출물 삭제 중'],
  ['read files', '파일 읽기'],
  ['read file', '파일 읽기'],
  ['reading files', '파일 읽는 중'],
  ['reading file', '파일 읽는 중'],
  ['searched web', '웹 검색'],
  ['searching web', '웹 검색'],
  ['searched files', '파일 검색'],
  ['searching files', '파일 검색'],
  ['analyzed files', '파일 분석'],
  ['analyzing files', '파일 분석'],
]);

const SHORT_UNIT_KO_MAP = Object.freeze({ s: '초', m: '분', h: '시간', d: '일', w: '주' });
const TOOLS_STATE_KO_MAP = Object.freeze({
  enabled: '활성화됨',
  disabled: '비활성화됨',
  available: '사용 가능',
});
const YES_ALLOW_ACCESS_PREFIXES = Object.freeze([
  'yes, and always allow access to ',
  'yes,and always allow access to ',
]);
const YES_ALLOW_PREFIXES = Object.freeze(['yes, and always allow ', 'yes,and always allow ']);

function mapTimeUnitKo(rawUnit) {
  const u = rawUnit.toLowerCase();
  if (u.startsWith('mo')) return '개월';
  const ch = u[0];
  return SHORT_UNIT_KO_MAP[ch] || rawUnit;
}

function mapRunningSubjectKo(rawSubject) {
  const s = rawSubject.toLowerCase();
  if (s === 'subagents/tasks') return '서브에이전트/작업';
  return s.startsWith('subagent') ? '서브에이전트' : '작업';
}

function translateToolClause(clause) {
  const c = clause.trim();
  const lower = c.toLowerCase();
  const exact = TOOL_CLAUSE_EXACT_MAP.get(lower);
  if (exact !== undefined) return exact;

  let m = TOOL_COUNT_FILES_RE.exec(c);
  if (m) return `파일 ${m[2]}개 ${TOOL_FILE_VERB_KO_MAP[m[1].toLowerCase()]}`;
  m = TOOL_COUNT_COMMANDS_RE.exec(c);
  if (m) return `명령 ${m[1]}개 실행함`;
  m = TOOL_COUNT_LISTED_RE.exec(c);
  if (m) return `항목 ${m[1]}개 목록 조회함`;

  const verbCandidates = DYNAMIC_TOOL_VERB_BY_FIRST_CHAR.get(lower[0]);
  if (!verbCandidates) return null;
  const normClause = normalizeHorizontalSpaces(c);
  const lowerClause = normClause.toLowerCase();
  for (let i = 0; i < verbCandidates.length; i++) {
    const [prefix, koVerb] = verbCandidates[i];
    const rest = matchAfterPrefix(normClause, lowerClause, prefix);
    if (rest) {
      return `${koVerb}: ${rest}`;
    }
  }
  return null;
}

function matchDigitLeadingPattern(t) {
  let m = DIGIT_UNIT_SHORT_RE.exec(t);
  if (m) return `${m[1]}${SHORT_UNIT_KO_MAP[m[2].toLowerCase()]}`;
  m = DIGIT_AGO_RE.exec(t);
  if (m) return `${m[1]}${mapTimeUnitKo(m[2])} 전`;
  m = DIGIT_SUBAGENTS_TASKS_BLOCKED_RE.exec(t);
  if (m) return `${mapRunningSubjectKo(m[2])} ${m[1]}개 실행 중, ${m[3]}개 차단됨`;
  m = DIGIT_SUBAGENTS_TASKS_RUNNING_RE.exec(t);
  if (m) return `${mapRunningSubjectKo(m[2])} ${m[1]}개 실행 중`;
  m = DIGIT_SUBAGENTS_BLOCKED_RE.exec(t);
  if (m) return `서브에이전트 ${m[1]}개 차단됨`;
  m = DIGIT_BLOCKED_RE.exec(t);
  if (m) return `${m[1]}개 차단됨`;
  m = DIGIT_TOOLS_RE.exec(t);
  if (m) return `도구 ${m[1]}개 ${TOOLS_STATE_KO_MAP[m[2].toLowerCase()]}`;
  m = DIGIT_SERVERS_ENABLED_RE.exec(t);
  if (m) return `서버 ${m[1]}개 활성화됨`;
  m = DIGIT_FILES_CHANGED_RE.exec(t);
  if (m) return `파일 ${m[1]}개 변경됨`;
  m = DIGIT_SIMPLE_COUNT_RE.exec(t);
  if (m) {
    const noun = m[2].toLowerCase();
    if (noun.startsWith('comment')) return `댓글 ${m[1]}개`;
    if (noun.startsWith('turn')) return `${m[1]}개 턴`;
    if (noun.startsWith('subagent')) return `서브에이전트 ${m[1]}개`;
    if (noun.startsWith('chunk')) return `청크 ${m[1]}개`;
    if (noun.startsWith('text resource')) return `텍스트 리소스 ${m[1]}개`;
    if (noun.startsWith('image')) return `이미지 ${m[1]}개`;
    if (noun.startsWith('result')) return `결과 ${m[1]}개`;
    if (noun.startsWith('question')) return `질문 ${m[1]}개`;
  }
  return null;
}

function matchYesPattern(t, norm, lower) {
  if (lower === 'yes, allow this time' || lower === 'yes,allow this time') return '예, 이번에만 허용';
  let s = matchBetween(norm, lower, YES_ALLOW_ACCESS_PREFIXES, ' in this conversation');
  if (s) return `예, 이 대화에서 ${s} 접근을 항상 허용`;
  s = matchBetween(norm, lower, YES_ALLOW_ACCESS_PREFIXES, ' in this project');
  if (s) return `예, 이 프로젝트에서 ${s} 접근을 항상 허용`;
  s = matchBetween(norm, lower, YES_ALLOW_ACCESS_PREFIXES, ' globally');
  if (s) return `예, 모든 작업에서 ${s} 접근을 항상 허용`;
  s = matchAfterPrefix(norm, lower, YES_ALLOW_ACCESS_PREFIXES);
  if (s) return `예, ${s} 접근을 항상 허용`;

  s = matchBetween(norm, lower, YES_ALLOW_PREFIXES, ' in this conversation');
  if (s) return `예, 이 대화에서 ${s} 실행을 항상 허용`;
  s = matchBetween(norm, lower, YES_ALLOW_PREFIXES, ' in this project');
  if (s) return `예, 이 프로젝트에서 ${s} 실행을 항상 허용`;
  s = matchBetween(norm, lower, YES_ALLOW_PREFIXES, ' globally');
  if (s) return `예, 모든 작업에서 ${s} 실행을 항상 허용`;
  s = matchBetween(norm, lower, "yes, and always allow '", "' when not in a project");
  if (s) return `예, 프로젝트 외부일 때 '${s}' 실행을 항상 허용합니다`;
  s = matchAfterPrefix(norm, lower, YES_ALLOW_PREFIXES);
  if (s) return `예, ${s} 실행을 항상 허용`;

  if (/^Yes,\s*execute a test run now to configure permissions\.?$/i.test(t)) {
    return '예, 지금 테스트 실행을 진행하여 권한을 설정합니다';
  }
  s = matchBetween(norm, lower, "yes, save rule for '", "' in this conversation");
  if (s) return `예, 이 대화에서 '${s}' 규칙을 저장합니다`;
  s = matchBetween(norm, lower, "yes, save rule for '", "' in this project");
  if (s) return `예, 이 프로젝트에서 '${s}' 규칙을 저장합니다`;
  s = matchBetween(norm, lower, "yes, save rule for '", "' when not in a project");
  if (s) return `예, 프로젝트 외부일 때 '${s}' 규칙을 저장합니다`;
  s = matchBetween(norm, lower, "yes, save rule for '", "' globally");
  if (s) return `예, '${s}' 규칙을 전역으로 저장합니다`;
  return null;
}

function matchAPattern(t, norm, lower, translateStaticUiSync) {
  let s = matchBetween(norm, lower, 'allow ', '?');
  if (s) return `${s} 작업을 허용하시겠습니까?`;
  s = matchBetween(norm, lower, 'always allow ', ' in this conversation');
  if (s) return `이 대화에서 ${s} 항상 허용`;
  s = matchBetween(norm, lower, 'always allow ', ' in this project');
  if (s) return `이 프로젝트에서 ${s} 항상 허용`;
  s = matchAfterPrefix(norm, lower, 'always allow ');
  if (s) return `${s} 항상 허용`;
  const m = /^Add\s+(automation|scheduled task|task|project|workspace)$/i.exec(t);
  if (m) {
    const koNoun = ADD_ITEM_NOUN_MAP[m[1].toLowerCase()] || m[1];
    return `${koNoun} 추가`;
  }
  s =
    matchBetween(norm, lower, 'are you sure you want to delete ', '?') ||
    matchAfterPrefix(norm, lower, 'are you sure you want to delete ');
  if (s) return `정말 ${s} 항목을 삭제하시겠습니까?`;
  s = matchAfterPrefix(norm, lower, 'agents created by ');
  if (s) return `${s}에서 생성한 에이전트`;
  s = matchAfterPrefix(norm, lower, [
    'agent permissions preset selector, current:',
    'agent permissions preset selector,current:',
  ]);
  if (s) {
    const inner = translateStaticUiSync(s) || s;
    return `에이전트 권한 프리셋 선택기, 현재: ${inner}`;
  }
  s = matchAfterPrefix(norm, lower, 'agent permissions preset:');
  if (s) {
    const commaIdx = s.indexOf(',');
    if (commaIdx > 0 && commaIdx < s.length - 1) {
      const left = s.slice(0, commaIdx).trim();
      const right = s.slice(commaIdx + 1).trim();
      if (left && right) {
        const p1 = translateStaticUiSync(left) || left;
        const p2 = translateStaticUiSync(right) || right;
        return `에이전트 권한 프리셋: ${p1}, ${p2}`;
      }
    }
  }
  return null;
}

function matchCPattern(t, norm, lower) {
  let s = matchAfterPrefix(norm, lower, 'conflicts with your configured ask permission:');
  if (s) return `설정된 확인(Ask) 권한과 충돌합니다: ${s}`;
  s = matchAfterPrefix(norm, lower, 'connect ');
  if (s) return `${s} 연결`;
  if (lower.startsWith('cron')) {
    const openIdx = norm.indexOf('(');
    const closeIdx = openIdx > 0 ? norm.indexOf(')', openIdx + 1) : -1;
    if (openIdx > 0 && closeIdx > openIdx + 1 && lower.slice(0, openIdx).trim() === 'cron') {
      const expr = norm.slice(openIdx + 1, closeIdx).trim();
      const everyPart = expr.toLowerCase().startsWith('every ') ? expr.slice(6).trim() : null;
      const tail = norm.slice(closeIdx + 1).trim();
      if (!tail) {
        return everyPart ? `크론 (${formatDurationKo(everyPart)}마다)` : `크론 (${expr})`;
      }
      const trigM = /^:\s*Cron trigger\s+#(\d+)$/i.exec(tail);
      if (trigM) {
        return everyPart
          ? `크론 (${formatDurationKo(everyPart)}마다): 크론 트리거 #${trigM[1]}`
          : `크론 (${expr}): 크론 트리거 #${trigM[1]}`;
      }
    }
    const cm = /^Cron trigger\s+#(\d+)$/i.exec(t);
    if (cm) return `크론 트리거 #${cm[1]}`;
  }
  s = matchBulletTail(norm, lower, 'compacting');
  if (s) return `컨텍스트 압축 중 \u00b7 ${formatDurationKo(s)}`;
  let m = /^Checkpoint\s+#(\d+)\s*\(Steps\s+(\d+)\s*([\u2013-])\s*(\d+)\)\s*\(Intent Only\)$/i.exec(t);
  if (m) return `체크포인트 #${m[1]} (단계 ${m[2]}${m[3]}${m[4]}) (의도만 요약)`;
  m = /^Checkpoint\s+#(\d+)\s*\(Steps\s+(\d+)\s*([\u2013-])\s*(\d+)\)$/i.exec(t);
  if (m) return `체크포인트 #${m[1]} (단계 ${m[2]}${m[3]}${m[4]})`;
  m = /^Checkpoint\s+#(\d+)\s*\(Intent Only\)$/i.exec(t);
  if (m) return `체크포인트 #${m[1]} (의도만 요약)`;
  m = /^Checkpoint\s+#(\d+)$/i.exec(t);
  if (m) return `체크포인트 #${m[1]}`;
  m = /^Chunk\s+(\d+)$/i.exec(t);
  if (m) return `청크 ${m[1]}`;
  m = /^Conversation\s+([0-9a-f-]{6,}|#\d+|\d+)$/i.exec(t);
  if (m) return `대화 ${m[1]}`;
  return null;
}

function matchTPattern(t, norm, lower, translateStaticUiSync) {
  let s = matchAfterPrefix(norm, lower, 'triggered ');
  if (s) return `${translateStaticUiSync(s) || s} 트리거됨`;
  s = matchAfterPrefix(norm, lower, 'thought for ');
  if (s) return `${formatDurationKo(s)} 동안 생각함`;
  s = matchAfterPrefix(norm, lower, 'thinking for ');
  if (s) return `${formatDurationKo(s)} 동안 생각하는 중`;
  let m = /^Thinking\s*\((\d+)s\)\s*(?:…|\.\.\.)?$/i.exec(t);
  if (m) return `생각하는 중 (${m[1]}초)…`;
  m = /^Turn\s+(\d+)\s+of\s+(\d+)$/i.exec(t);
  if (m) return `전체 ${m[2]}개 중 ${m[1]}번째 턴`;
  m = /^Turns\s+(\d+)\s*([\u2013-])\s*(\d+)$/i.exec(t);
  if (m) return `${m[1]}${m[2]}${m[3]}번째 턴`;
  m = /^Turn\s+(\d+)$/i.exec(t);
  if (m) return `${m[1]}번째 턴`;
  m = /^This\s+(project|workspace|conversation)\s+overrides your global permission settings\.$/i.exec(t);
  if (m) {
    const scopeKo =
      m[1].toLowerCase() === 'project'
        ? '프로젝트는'
        : m[1].toLowerCase() === 'workspace'
          ? '작업공간은'
          : '대화는';
    return `이 ${scopeKo} 전역 권한 설정보다 우선 적용됩니다.`;
  }
  return null;
}

function matchSPattern(t, norm, lower, translateStaticUiSync) {
  let m = /^See all \((\d+)\)$/i.exec(t);
  if (m) return `모두 보기 (${m[1]}개)`;
  let s = matchAfterPrefix(norm, lower, 'set up ');
  if (s) return `${s} 설정`;
  s = matchBetween(norm, lower, 'save rule to always allow ', '?');
  if (s) return `${s} 작업을 항상 허용하도록 규칙을 저장하시겠습니까?`;
  s = matchAfterPrefix(norm, lower, ['select project, current:', 'select project,current:']);
  if (s) return `프로젝트 선택, 현재: ${translateStaticUiSync(s) || s}`;
  s = matchAfterPrefix(norm, lower, ['select model, current:', 'select model,current:']);
  if (s) return `모델 선택, 현재: ${translateStaticUiSync(s) || s}`;
  m = /^Starting\s+(\d+)\s+subagents?$/i.exec(t);
  if (m) return `서브에이전트 ${m[1]}개 시작 중`;
  m = /^Started\s+(\d+)\s+subagents?$/i.exec(t);
  if (m) return `서브에이전트 ${m[1]}개 시작됨`;
  m = /^Show\s+(\d+)\s+more$/i.exec(t);
  if (m) return `${m[1]}개 더 보기`;
  return null;
}

function matchMPattern(t, norm, lower) {
  let s = matchAfterPrefix(norm, lower, 'message from ');
  if (s) return `${s}의 메시지`;
  s = matchAfterPrefix(norm, lower, 'message to ');
  if (s) return `${s}에게 보낸 메시지`;
  let m = /^Model unavailable,\s*retrying in\s+(\d+)s\s*\(attempt\s+(\d+)\/(\d+)\)$/i.exec(t);
  if (m) return `모델 응답 지연, ${m[1]}초 후 재시도 중 (${m[2]}/${m[3]}차 시도)`;
  m = /^Model unavailable,\s*retrying in\s+(\d+)s$/i.exec(t);
  if (m) return `모델 응답 지연, ${m[1]}초 후 재시도 중`;
  m = /^Model unavailable,\s*retrying\s*\(attempt\s+(\d+)\/(\d+)\)$/i.exec(t);
  if (m) return `모델 응답 지연, 재시도 중 (${m[1]}/${m[2]}차 시도)`;
  return null;
}

function matchOPattern(t, norm, lower) {
  const m =
    /^Once enabled,\s*['"]([^'"]+)['"]\s*will run in a project that inherits global permissions and presets,\s*and all other non-approved commands will be auto-denied\.\s*Would you like me to execute a test run now to configure its permissions properly so it can proceed successfully\?$/i.exec(
      t
    );
  if (m) {
    return `활성화하면 '${m[1]}' 자동화는 전역 권한 및 프리셋을 상속하는 프로젝트에서 실행되며, 승인되지 않은 다른 모든 명령은 자동 거부됩니다. 원활하게 실행될 수 있도록 지금 테스트 실행을 진행하여 권한을 설정하시겠습니까?`;
  }
  let s = matchBetween(
    norm,
    lower,
    ['on top of those defaults, ', 'on top of those defaults,'],
    ' requests the access below.'
  );
  if (s) return `기본 권한 외에 ${s}에서 아래 접근 권한을 추가로 요청합니다.`;
  s = matchAfterPrefix(norm, lower, 'open conversation ');
  if (s) return `대화 ${s} 열기`;
  s = matchBetween(norm, lower, 'open the ', ' plugin');
  if (s) return `${s} 플러그인 열기`;
  return null;
}

function matchNPattern(t, lower) {
  if (lower === 'now') return '방금';
  let m = /^No,\s*I'll review permissions and enable\s*['"]([^'"]+)['"]\s*in the Automations dashboard\.?$/i.exec(t);
  if (m) return `아니요, 자동화 대시보드에서 직접 권한을 검토하고 '${m[1]}' 자동화를 활성화하겠습니다`;
  m = /^No\s+(automations|scheduled tasks|tasks|conversations|projects|skills|rules|plugins|results)\s+matching your search\.?$/i.exec(
    t
  );
  if (m) {
    const koNoun = SEARCH_NO_MATCH_NOUN_MAP[m[1].toLowerCase()] || m[1];
    return `검색과 일치하는 ${koNoun} 항목이 없습니다`;
  }
  m = /^No\s+(automations|scheduled tasks|tasks|conversations|projects|skills|rules|plugins)\s+configured\.?$/i.exec(t);
  if (m) {
    const koNoun = SEARCH_NO_MATCH_NOUN_MAP[m[1].toLowerCase()] || m[1];
    return `설정된 ${koNoun} 항목이 없습니다.`;
  }
  return null;
}

function matchEPattern(t, norm, lower, translateStaticUiSync) {
  let m = /^Enable\s+(automation|scheduled task)$/i.exec(t);
  if (m) return `${m[1].toLowerCase() === 'automation' ? '자동화' : '예약 작업'} 활성화`;
  let s = matchBetween(norm, lower, 'enter ', '...');
  if (s) return `${translateStaticUiSync(s) || s} 입력...`;
  s = matchAfterPrefix(norm, lower, 'error:');
  if (s) return `오류: ${s}`;
  m = /^Exited with code\s+(-?\d+)$/i.exec(t);
  if (m) return `종료 코드 ${m[1]}`;
  return null;
}

function matchRPattern(norm, lower) {
  let s = matchAfterPrefix(norm, lower, 'review permissions for ');
  if (s) return `${s} 권한 검토`;
  s = matchAfterPrefix(norm, lower, 'requires manual confirmation:');
  if (s) return `수동 확인이 필요합니다: ${s}`;
  s = matchBetween(norm, lower, 'remove ', ' from your instances?');
  if (s) return `인스턴스 목록에서 ${s} 항목을 제거하시겠습니까?`;
  s = matchBetween(norm, lower, 'reply to ', '...');
  if (s) return `${s}에게 답장...`;
  return null;
}

function matchUPattern(t, norm, lower, translateStaticUiSync) {
  if (lower === 'updated just now') return '방금 업데이트됨';
  let m = UPDATED_AGO_RE.exec(t);
  if (m) return `${m[1]}${mapTimeUnitKo(m[2])} 전 업데이트됨`;
  m = /^Using browser\s*[\u00b7\u2022]\s*Thinking\s*\((\d+)s\)\s*(?:…|\.\.\.)?$/i.exec(t);
  if (m) return `브라우저 사용 중 \u00b7 생각하는 중 (${m[1]}초)…`;
  const s = matchBulletTail(norm, lower, 'using browser');
  if (s) return `브라우저 사용 중 \u00b7 ${translateStaticUiSync(s) || s}`;
  return null;
}

function matchWPattern(t, norm, lower) {
  let s = matchAfterPrefix(norm, lower, 'worked for ');
  if (s) return `${formatDurationKo(s)} 동안 작업함`;
  s = matchAfterPrefix(norm, lower, 'working for ');
  if (s) return `${formatDurationKo(s)} 동안 작업 중`;
  s = matchAfterPrefix(norm, lower, 'wait for ');
  if (s) return `${formatDurationKo(s)} 대기`;
  const m = /^Waiting for command completion\s*\(up to\s+(\d+)\s+seconds?\)$/i.exec(t);
  if (m) return `명령 완료 대기 중 (최대 ${m[1]}초)`;
  return null;
}

function matchParenPattern(t, norm, lower, translateStaticUiSync) {
  const s = matchAfterPrefix(norm, lower, ['(recommended)', '(권장)']);
  if (s) return `(권장) ${translateStaticUiSync(s) || s}`;
  const m = PAREN_COUNT_RE.exec(t);
  if (m) {
    return m[2].toLowerCase().startsWith('subagent') ? `(서브에이전트 ${m[1]}개)` : `(${m[1]}단계)`;
  }
  return null;
}

function matchOtherPrefixPattern(firstChar, t, norm, lower, translateStaticUiSync) {
  if (firstChar === 'i') {
    const s = matchBetween(norm, lower, 'inherits your global permissions when working ', '.');
    return s ? `작업 시 전역 권한 설정을 그대로 상속합니다 (${s}).` : null;
  }
  if (firstChar === 'd') {
    const m = /^Delete\s+(automation|scheduled task)$/i.exec(t);
    return m ? `${m[1].toLowerCase() === 'automation' ? '자동화' : '예약 작업'} 삭제` : null;
  }
  if (firstChar === 'j') {
    return lower === 'just now' ? '방금' : null;
  }
  if (firstChar === 'l') {
    const s = matchAfterPrefix(norm, lower, ['last active:', 'last active ']);
    if (s) return `마지막 활동: ${translateStaticUiSync(s) || s}`;
    const m = /^Load older messages,\s*showing\s+(\d+)\s+of\s+(\d+)$/i.exec(t);
    return m ? `이전 메시지 불러오기 (${m[2]}개 중 ${m[1]}개 표시)` : null;
  }
  if (firstChar === 'v') {
    const m = /^Version\s+([0-9A-Za-z._-]+)$/i.exec(t);
    return m ? `버전 ${m[1]}` : null;
  }
  if (firstChar === 'h') {
    const s = matchBetween(norm, lower, 'hi ', [', what can we get done today?', ',what can we get done today?']);
    return s ? `안녕하세요 ${s}님, 오늘 어떤 작업을 도와드릴까요?` : null;
  }
  if (firstChar === 'q') {
    const m = /^Queued messages\s*\((\d+)\)$/i.exec(t);
    return m ? `대기 중인 메시지 (${m[1]}개)` : null;
  }
  if (firstChar === 'g') {
    const m = /^Generation Steps\s*\((\d+)\)$/i.exec(t);
    return m ? `생성 단계 (${m[1]}개)` : null;
  }
  return null;
}

function matchByFirstChar(firstChar, t, norm, lower, translateStaticUiSync) {
  switch (firstChar) {
    case 'y':
      return matchYesPattern(t, norm, lower);
    case 'a':
      return matchAPattern(t, norm, lower, translateStaticUiSync);
    case 'c':
      return matchCPattern(t, norm, lower);
    case 't':
      return matchTPattern(t, norm, lower, translateStaticUiSync);
    case 's':
      return matchSPattern(t, norm, lower, translateStaticUiSync);
    case 'm':
      return matchMPattern(t, norm, lower);
    case 'o':
      return matchOPattern(t, norm, lower);
    case 'n':
      return matchNPattern(t, lower);
    case 'e':
      return matchEPattern(t, norm, lower, translateStaticUiSync);
    case 'r':
      return matchRPattern(norm, lower);
    case 'u':
      return matchUPattern(t, norm, lower, translateStaticUiSync);
    case 'w':
      return matchWPattern(t, norm, lower);
    case '(':
      return matchParenPattern(t, norm, lower, translateStaticUiSync);
    default:
      return matchOtherPrefixPattern(firstChar, t, norm, lower, translateStaticUiSync);
  }
}

function matchSuffixOrCompositePattern(t, norm, lower, translateStaticUiSync) {
  if (lower.endsWith(' (experimental)')) {
    const s = matchBetween(norm, lower, '', ' (experimental)');
    if (s) return `${translateStaticUiSync(s) || s} (실험적 기능)`;
  }
  if (lower.endsWith(' needs a few details from you before it can run.')) {
    const s = matchBetween(norm, lower, '', ' needs a few details from you before it can run.');
    if (s) return `${s} 실행 전에 몇 가지 추가 정보가 필요합니다.`;
  }
  if (lower.endsWith(' grant') || lower.endsWith(' grants')) {
    const commaIdx = norm.lastIndexOf(',');
    if (commaIdx > 0) {
      const gm = /^(\d+)\s+grants?$/i.exec(norm.slice(commaIdx + 1).trim());
      if (gm) {
        const left = norm.slice(0, commaIdx).trim();
        return `${translateStaticUiSync(left) || left}, 권한 ${gm[1]}개`;
      }
    }
  }
  const timerIdx = lower.indexOf(' timer:');
  if (timerIdx > 0) {
    const timerDur = norm.slice(0, timerIdx).trim();
    const timerRest = norm.slice(timerIdx + ' timer:'.length).trim();
    if (timerDur && timerRest) {
      if (timerRest.toLowerCase() === 'timer has expired') {
        return `${formatDurationKo(timerDur)} 타이머: 타이머가 만료되었습니다`;
      }
      return `${formatDurationKo(timerDur)} 타이머: ${translateStaticUiSync(timerRest) || timerRest}`;
    }
  }
  const bulletPair = splitLastBullet(norm);
  if (bulletPair) {
    const exitM = /^Exited with code\s+(-?\d+)$/i.exec(bulletPair[1]);
    if (exitM) return `${bulletPair[0]} \u00b7 종료 코드 ${exitM[1]}`;
  }
  if (lower.endsWith(' turn') || lower.endsWith(' turns')) {
    const commaIdx = norm.lastIndexOf(',');
    if (commaIdx > 0) {
      const tm = /^(\d+)\s+turns?$/i.exec(norm.slice(commaIdx + 1).trim());
      if (tm) return `${norm.slice(0, commaIdx).trim()}, ${tm[1]}개 턴`;
    }
    if (bulletPair) {
      const tm = /^(\d+)\s+turns?$/i.exec(bulletPair[1]);
      if (tm) return `${bulletPair[0]} \u00b7 ${tm[1]}개 턴`;
    }
  }
  if (t.includes(',')) {
    const parts = t.split(',');
    const translatedParts = new Array(parts.length);
    let allMatched = true;
    for (let i = 0; i < parts.length; i++) {
      const tp = translateToolClause(parts[i].trim());
      if (tp === null) {
        allMatched = false;
        break;
      }
      translatedParts[i] = tp;
    }
    if (allMatched) return translatedParts.join(', ');
  }
  return translateToolClause(t);
}

const MAX_PATTERN_RECURSION_DEPTH = 4;
const MAX_PATTERN_INPUT_LENGTH = 2048;

/**
 * Creates a dynamic workbench UI pattern matcher delegating sub-clause lookups to `translateStaticUiSync`.
 *
 * @param {(text: string) => string | null} translateStaticUiSync
 * @returns {(text: string) => string | null}
 */
function createWorkbenchPatternMatcher(translateStaticUiSync) {
  let recursionDepth = 0;

  function safeTranslateSubClause(subText) {
    if (
      typeof translateStaticUiSync !== 'function' ||
      typeof subText !== 'string' ||
      subText.length === 0 ||
      subText.length > MAX_PATTERN_INPUT_LENGTH ||
      recursionDepth >= MAX_PATTERN_RECURSION_DEPTH
    ) {
      return null;
    }
    return translateStaticUiSync(subText);
  }

  return function matchStaticUiPatternUncached(t) {
    if (typeof t !== 'string' || t.length === 0 || t.length > MAX_PATTERN_INPUT_LENGTH) {
      return null;
    }
    if (recursionDepth >= MAX_PATTERN_RECURSION_DEPTH) {
      return null;
    }
    // Fast-reject pure Korean/numeric/symbol strings that cannot match any English pattern.
    if (!ASCII_LETTER_RE.test(t) && !t.startsWith('(권장)')) {
      return null;
    }
    if (t.startsWith('Controls whether terminal commands require your approval before running.')) {
      return '터미널 명령어 실행 전 사용자 승인 필요 여부를 제어합니다.\n\n참고: 이 설정 변경은 새로 보내는 메시지부터 적용되며, 진행 중인 응답에는 이전 설정값이 사용됩니다.';
    }

    recursionDepth += 1;
    try {
      const norm = normalizeHorizontalSpaces(t);
      const lower = norm.toLowerCase();
      const firstCode = lower.charCodeAt(0);
      if (firstCode >= 48 && firstCode <= 57) {
        const digitHit = matchDigitLeadingPattern(t);
        if (digitHit !== null) return digitHit;
      } else {
        const prefixHit = matchByFirstChar(lower[0], t, norm, lower, safeTranslateSubClause);
        if (prefixHit !== null) return prefixHit;
      }

      return matchSuffixOrCompositePattern(t, norm, lower, safeTranslateSubClause);
    } finally {
      recursionDepth -= 1;
    }
  };
}

module.exports = Object.freeze({
  WORKBENCH_UI_ENTRIES,
  MAX_PATTERN_RECURSION_DEPTH,
  MAX_PATTERN_INPUT_LENGTH,
  formatDurationKo,
  translateToolClause,
  createWorkbenchPatternMatcher,
});
