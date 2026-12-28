'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UI');
const assert = require('node:assert/strict');
const { Window } = require('happy-dom');

const {
  createAntigravityDictionaryCatalog,
  translateStaticUiSync,
  formatDurationKo,
} = require('../../src/adapters/antigravity/dictionaries');
const {
  BASE_EXCLUDED_SELECTOR,
  hasExcludedCodeDataAttrPrefix,
  isExcludedByFontMonoInheritance,
  createAntigravityUiLocalizer,
} = require('../../src/adapters/antigravity/ui-localizer');
const { createAntigravityTriggerController } = require('../../src/adapters/antigravity/trigger-controller');

test('Workbench static UI dictionary translates exact and patterned phrases without companion-ui coupling', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0001', () => {
  const catalog = createAntigravityDictionaryCatalog();
  assert.equal(catalog.translateSync('Settings'), '설정');
  assert.equal(translateStaticUiSync('Thinking'), '생각하는 중');
  assert.equal(formatDurationKo('<1s'), '1초 미만');
  assert.equal(formatDurationKo('2w 3d 4h 5m 6s'), '2주 3일 4시간 5분 6초');
  assert.equal(translateStaticUiSync('Thought for 12s'), '12초 동안 생각함');
  assert.equal(translateStaticUiSync('Thinking for 3s'), '3초 동안 생각하는 중');
  assert.equal(translateStaticUiSync('Worked for 1m 20s'), '1분 20초 동안 작업함');
  assert.equal(translateStaticUiSync('Working for 45s'), '45초 동안 작업 중');

  // Dynamic tool verb clauses & permissions/UI linear pattern matchers
  assert.equal(translateStaticUiSync('Reading src/index.js'), '읽는 중: src/index.js');
  assert.equal(translateStaticUiSync('Searching for config'), '검색 중: config');
  assert.equal(translateStaticUiSync('Allow git push?'), 'git push 작업을 허용하시겠습니까?');
  assert.equal(translateStaticUiSync('Yes, allow this time'), '예, 이번에만 허용');
  assert.equal(
    translateStaticUiSync('Yes, and always allow access to /tmp in this conversation'),
    '예, 이 대화에서 /tmp 접근을 항상 허용'
  );
  assert.equal(
    translateStaticUiSync('Yes, and always allow access to /tmp in this project'),
    '예, 이 프로젝트에서 /tmp 접근을 항상 허용'
  );
  assert.equal(
    translateStaticUiSync('Yes, and always allow access to /tmp globally'),
    '예, 모든 작업에서 /tmp 접근을 항상 허용'
  );
  assert.equal(translateStaticUiSync('Yes, and always allow access to /tmp'), '예, /tmp 접근을 항상 허용');
  assert.equal(
    translateStaticUiSync('Yes, and always allow npm test in this conversation'),
    '예, 이 대화에서 npm test 실행을 항상 허용'
  );
  assert.equal(
    translateStaticUiSync('Yes, and always allow npm test in this project'),
    '예, 이 프로젝트에서 npm test 실행을 항상 허용'
  );
  assert.equal(
    translateStaticUiSync('Yes, and always allow npm test globally'),
    '예, 모든 작업에서 npm test 실행을 항상 허용'
  );
  assert.equal(
    translateStaticUiSync("Yes, and always allow 'npm test' when not in a project"),
    "예, 프로젝트 외부일 때 'npm test' 실행을 항상 허용합니다"
  );
  assert.equal(translateStaticUiSync('Yes, and always allow npm test'), '예, npm test 실행을 항상 허용');
  assert.equal(
    translateStaticUiSync('Always allow npm test in this conversation'),
    '이 대화에서 npm test 항상 허용'
  );
  assert.equal(translateStaticUiSync('Always allow npm test in this project'), '이 프로젝트에서 npm test 항상 허용');
  assert.equal(translateStaticUiSync('Always allow npm test'), 'npm test 항상 허용');
  assert.equal(
    translateStaticUiSync('Inherits your Global Permissions when working outside a workspace.'),
    '작업 시 전역 권한 설정을 그대로 상속합니다 (outside a workspace).'
  );
  assert.equal(translateStaticUiSync('Are you sure you want to delete foo?'), '정말 foo 항목을 삭제하시겠습니까?');
  assert.equal(translateStaticUiSync('Agents created by Alice'), 'Alice에서 생성한 에이전트');
  assert.equal(translateStaticUiSync('Message from Bob'), 'Bob의 메시지');
  assert.equal(translateStaticUiSync('Message to Bob'), 'Bob에게 보낸 메시지');
  assert.equal(translateStaticUiSync('Settings (Experimental)'), '설정 (실험적 기능)');
  assert.equal(translateStaticUiSync('(Recommended) Settings'), '(권장) 설정');
  assert.equal(translateStaticUiSync('Triggered build'), 'build 트리거됨');
  assert.equal(translateStaticUiSync('Set up GitHub'), 'GitHub 설정');
  assert.equal(translateStaticUiSync('Review permissions for plugin'), 'plugin 권한 검토');
  assert.equal(
    translateStaticUiSync('MyAgent needs a few details from you before it can run.'),
    'MyAgent 실행 전에 몇 가지 추가 정보가 필요합니다.'
  );
  assert.equal(
    translateStaticUiSync('On top of those defaults, MyAgent requests the access below.'),
    '기본 권한 외에 MyAgent에서 아래 접근 권한을 추가로 요청합니다.'
  );
  assert.equal(translateStaticUiSync('Enter Settings...'), '설정 입력...');
  assert.equal(
    translateStaticUiSync('Save rule to always allow npm test?'),
    'npm test 작업을 항상 허용하도록 규칙을 저장하시겠습니까?'
  );
  assert.equal(
    translateStaticUiSync("Yes, save rule for 'npm test' in this conversation"),
    "예, 이 대화에서 'npm test' 규칙을 저장합니다"
  );
  assert.equal(
    translateStaticUiSync("Yes, save rule for 'npm test' in this project"),
    "예, 이 프로젝트에서 'npm test' 규칙을 저장합니다"
  );
  assert.equal(
    translateStaticUiSync("Yes, save rule for 'npm test' when not in a project"),
    "예, 프로젝트 외부일 때 'npm test' 규칙을 저장합니다"
  );
  assert.equal(translateStaticUiSync("Yes, save rule for 'npm test' globally"), "예, 'npm test' 규칙을 전역으로 저장합니다");
  assert.equal(
    translateStaticUiSync('Conflicts with your configured Ask permission: shell'),
    '설정된 확인(Ask) 권한과 충돌합니다: shell'
  );
  assert.equal(translateStaticUiSync('Requires manual confirmation: delete'), '수동 확인이 필요합니다: delete');
  assert.equal(translateStaticUiSync('Settings, 3 grants'), '설정, 권한 3개');
  assert.equal(translateStaticUiSync('Error: timeout'), '오류: timeout');
  assert.equal(translateStaticUiSync('Connect GitHub'), 'GitHub 연결');
  assert.equal(
    translateStaticUiSync('Remove prod-1 from your instances?'),
    '인스턴스 목록에서 prod-1 항목을 제거하시겠습니까?'
  );
  assert.equal(translateStaticUiSync('Last active: just now'), '마지막 활동: 방금 전');
  assert.equal(translateStaticUiSync('Hi Alex, what can we get done today?'), '안녕하세요 Alex님, 오늘 어떤 작업을 도와드릴까요?');
  assert.equal(translateStaticUiSync('Select project, current: demo'), '프로젝트 선택, 현재: demo');
  assert.equal(translateStaticUiSync('Select model, current: claude'), '모델 선택, 현재: claude');
  assert.equal(translateStaticUiSync('5m timer: Timer has expired'), '5분 타이머: 타이머가 만료되었습니다');
  assert.equal(translateStaticUiSync('5m timer: Thinking'), '5분 타이머: 생각하는 중');
  assert.equal(translateStaticUiSync('npm test \u00b7 Exited with code 0'), 'npm test \u00b7 종료 코드 0');
  assert.equal(translateStaticUiSync('Using browser \u00b7 Thinking'), '브라우저 사용 중 \u00b7 생각하는 중');
  assert.equal(translateStaticUiSync('worker-1, 4 turns'), 'worker-1, 4개 턴');
  assert.equal(translateStaticUiSync('worker-1 \u00b7 4 turns'), 'worker-1 \u00b7 4개 턴');
  assert.equal(translateStaticUiSync('cron (every 5m): Cron trigger #2'), '크론 (5분마다): 크론 트리거 #2');
  assert.equal(translateStaticUiSync('cron (every 5m)'), '크론 (5분마다)');
  assert.equal(translateStaticUiSync('cron (0 9 * * *): Cron trigger #1'), '크론 (0 9 * * *): 크론 트리거 #1');
  assert.equal(translateStaticUiSync('cron (0 9 * * *)'), '크론 (0 9 * * *)');
  assert.equal(translateStaticUiSync('Wait for 10s'), '10초 대기');
  assert.equal(translateStaticUiSync('Compacting \u00b7 3s'), '컨텍스트 압축 중 \u00b7 3초');
  assert.equal(
    translateStaticUiSync('Agent permissions preset selector, current: Default'),
    '에이전트 권한 프리셋 선택기, 현재: 기본값'
  );
  assert.equal(translateStaticUiSync('Agent permissions preset: Settings, Thinking'), '에이전트 권한 프리셋: 설정, 생각하는 중');
  assert.equal(translateStaticUiSync('Reply to Alice...'), 'Alice에게 답장...');
  assert.equal(translateStaticUiSync('Open conversation abc'), '대화 abc 열기');
  assert.equal(translateStaticUiSync('Open the Translator plugin'), 'Translator 플러그인 열기');
}));

test('BASE_EXCLUDED_SELECTOR uses only 100% standard CSS selectors (no [data-line-*] wildcards)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0002', () => {
  assert.equal(BASE_EXCLUDED_SELECTOR.includes('[data-line-*]'), false);
  assert.equal(BASE_EXCLUDED_SELECTOR.includes('[data-quotable*]'), false);
}));

test('hasExcludedCodeDataAttrPrefix excludes arbitrary data-line-*, data-diff-*, data-file-uri code elements', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0003', () => {
  const codeLineEl = {
    nodeType: 1,
    attributes: [{ name: 'data-diff-type' }, { name: 'data-line-start' }],
    parentElement: null,
  };
  const tokenChild = {
    nodeType: 1,
    attributes: [{ name: 'class' }],
    parentElement: codeLineEl,
  };
  assert.equal(hasExcludedCodeDataAttrPrefix(tokenChild), true);

  const normalUiEl = {
    nodeType: 1,
    attributes: [{ name: 'data-testid' }],
    parentElement: null,
  };
  assert.equal(hasExcludedCodeDataAttrPrefix(normalUiEl), false);
}));

test('isExcludedByFontMonoInheritance excludes .font-mono unless overridden by inner .font-sans', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0004', () => {
  const monoParent = {
    contains: (x) => x === sansChild,
  };
  const sansChild = {};
  const monoEl = {
    closest: (sel) => (sel === '.font-mono' ? monoParent : null),
  };
  const sansInsideMono = {
    closest: (sel) => (sel === '.font-mono' ? monoParent : sel === '.font-sans' ? sansChild : null),
  };
  assert.equal(isExcludedByFontMonoInheritance(monoEl), true);
  assert.equal(isExcludedByFontMonoInheritance(sansInsideMono), false);
}));

test('createAntigravityUiLocalizer skips code-viewer/diff elements and localizes standard UI labels', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0005', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    doc.body.innerHTML = `
      <div data-diff-line="1"><span id="diff-label">Settings</span></div>
      <div data-testid="code-viewer"><span id="code-label">Thinking</span></div>
      <button id="std-settings">Settings</button>
      <span id="std-thinking">Thinking</span>
    `;
    const localizer = createAntigravityUiLocalizer({
      targetDoc: doc,
      catalog: createAntigravityDictionaryCatalog(),
    });
    const diffLabel = doc.getElementById('diff-label');
    const codeLabel = doc.getElementById('code-label');
    const stdSettings = doc.getElementById('std-settings');
    const stdThinking = doc.getElementById('std-thinking');

    assert.equal(localizer.isExcludedFromStaticUiLocalization(diffLabel), true);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(codeLabel), true);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(stdSettings), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(stdThinking), false);

    localizer.localizeStaticUiInRoot(doc.body);
    assert.equal(diffLabel.textContent, 'Settings', 'diff element must remain untranslated');
    assert.equal(codeLabel.textContent, 'Thinking', 'code-viewer element must remain untranslated');
    assert.equal(stdSettings.textContent, '설정', 'standard UI button label must be localized');
    assert.equal(stdThinking.textContent, '생각하는 중', 'standard UI span label must be localized');
  } finally {
    win.happyDOM.close();
  }
}));

test('F3 (D-0016/D-0023): trigger-controller does NOT force-expand previous completed turn Thinking when latest turn is text-only', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0006', () => {
  let prevBtnClicked = false;
  const latestUserBubble = {
    compareDocumentPosition: () => 0,
  };
  const prevThinkingBtn = {
    attrs: new Map([
      ['data-testid', 'thinking-collapsible-trigger'],
      ['aria-expanded', 'false'],
    ]),
    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    },
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
    },
    removeAttribute(k) {
      this.attrs.delete(k);
    },
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    compareDocumentPosition: (other) => (other === latestUserBubble ? 4 : 0),
    click() {
      prevBtnClicked = true;
    },
  };

  const doc = {
    documentElement: { setAttribute() {}, removeAttribute() {}, getAttribute: () => null },
    querySelectorAll(sel) {
      if (sel === '[data-testid="user-message-bubble"]') return [latestUserBubble];
      if (sel === 'button[data-testid="thinking-collapsible-trigger"]') return [prevThinkingBtn];
      return [];
    },
  };

  const ctrl = createAntigravityTriggerController({
    targetDoc: doc,
    targetWin: { Node: { DOCUMENT_POSITION_FOLLOWING: 4 } },
    catalog: createAntigravityDictionaryCatalog(),
    getShowThinkingEnabled: () => true,
  });

  ctrl.scanTriggerButtonsSync(false);
  assert.equal(prevBtnClicked, false, 'Previous turn Thinking button must NOT be force-expanded');
}));

test('F3 (D-0023): within [data-turn-content="latest"], ONLY the last Thinking segment expands (earlier completed segments stay collapsed)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0007', () => {
  const clicked = [];
  const makeBtn = (name) => ({
    name,
    attrs: new Map([
      ['data-testid', 'thinking-collapsible-trigger'],
      ['aria-expanded', 'false'],
    ]),
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; },
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    removeAttribute(k) { this.attrs.delete(k); },
    closest: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    click() {
      clicked.push(name);
      this.attrs.set('aria-expanded', 'true');
    },
  });

  const earlierSeg = makeBtn('seg-1-completed');
  const activeSeg = makeBtn('seg-2-active');
  const latestTurnEl = {
    contains: (el) => el === earlierSeg || el === activeSeg,
  };
  const doc = {
    documentElement: { setAttribute() {}, removeAttribute() {}, getAttribute: () => null },
    querySelector: (sel) => (sel === '[data-turn-content="latest"]' ? latestTurnEl : null),
    querySelectorAll: (sel) =>
      sel === 'button[data-testid="thinking-collapsible-trigger"]' ? [earlierSeg, activeSeg] : [],
  };

  const ctrl = createAntigravityTriggerController({
    targetDoc: doc,
    targetWin: { Node: { DOCUMENT_POSITION_FOLLOWING: 4 } },
    catalog: createAntigravityDictionaryCatalog(),
    getShowThinkingEnabled: () => true,
  });

  ctrl.scanTriggerButtonsSync(false);
  assert.deepEqual(clicked, ['seg-2-active'], 'D-0023: only the active last Thinking segment may expand');
}));

test('F1 (D-0042): ALL Antigravity 2.0 code/diff/syntax/monospace selectors are excluded from static UI localization', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0008', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const localizer = createAntigravityUiLocalizer({
      targetDoc: doc,
      catalog: createAntigravityDictionaryCatalog(),
    });

    // 1) Attribute-based code/diff exclusions (real DOM + hasExcludedCodeDataAttrPrefix)
    for (const attrName of ['data-diff-type', 'data-file-uri', 'data-line-number', 'data-line-tokens', 'data-line-start']) {
      const container = doc.createElement('div');
      container.setAttribute(attrName, '1');
      const span = doc.createElement('span');
      span.textContent = 'Settings';
      container.appendChild(span);
      doc.body.appendChild(container);
      assert.equal(
        localizer.isExcludedFromStaticUiLocalization(span),
        true,
        `Attribute [${attrName}] must be excluded from static UI localization`
      );
    }

    // 2) Selector-based code/syntax/editor/monospace exclusions (real CSS closest() engine, no substring fake)
    const classCases = ['code-block', 'code-line', 'line-content', 'token', 'cm-editor', 'shiki', 'font-mono'];
    const protectedSpans = [];
    for (const cls of classCases) {
      const container = doc.createElement('div');
      container.className = cls;
      const span = doc.createElement('span');
      span.textContent = 'Settings';
      container.appendChild(span);
      doc.body.appendChild(container);
      protectedSpans.push({ cls, span });
      assert.equal(
        localizer.isExcludedFromStaticUiLocalization(span),
        true,
        `Selector .${cls} must be excluded from static UI localization`
      );
    }

    // Control: similar-prefix non-matching class (.code-block-unrelated) must NOT be falsely excluded
    const controlContainer = doc.createElement('div');
    controlContainer.className = 'code-block-unrelated';
    const controlSpan = doc.createElement('span');
    controlSpan.textContent = 'Settings';
    controlContainer.appendChild(controlSpan);
    doc.body.appendChild(controlContainer);
    assert.equal(
      localizer.isExcludedFromStaticUiLocalization(controlSpan),
      false,
      'Non-matching class .code-block-unrelated must NOT be excluded'
    );

    // End-to-end localizeStaticUiInRoot verifies protected code elements stay untouched while control translates
    localizer.localizeStaticUiInRoot(doc.body);
    for (const { cls, span } of protectedSpans) {
      assert.equal(span.textContent, 'Settings', `Element inside .${cls} must remain untranslated`);
    }
    assert.equal(controlSpan.textContent, '설정', 'Control UI span must be translated');
  } finally {
    win.happyDOM.close();
  }
}));

test('Native-app-only opt-out: [translate="no"] and [data-agy-no-translate="true"] are always excluded without cross-plugin selector coupling', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0009', () => {
  assert.equal(BASE_EXCLUDED_SELECTOR.includes('[translate="no"]'), true);
  assert.equal(BASE_EXCLUDED_SELECTOR.includes('[data-agy-no-translate="true"]'), true);
  assert.equal(BASE_EXCLUDED_SELECTOR.includes('agy-ctx-'), false);
  assert.equal(BASE_EXCLUDED_SELECTOR.includes('agy-mcp-'), false);

  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const localizer = createAntigravityUiLocalizer({
      targetDoc: doc,
      catalog: createAntigravityDictionaryCatalog(),
    });
    const noTranslateAttrEl = doc.createElement('div');
    noTranslateAttrEl.setAttribute('translate', 'no');
    const noTranslateSpan = doc.createElement('span');
    noTranslateSpan.textContent = 'Settings';
    noTranslateAttrEl.appendChild(noTranslateSpan);

    const agyNoTranslateEl = doc.createElement('div');
    agyNoTranslateEl.setAttribute('data-agy-no-translate', 'true');
    const agyNoTranslateSpan = doc.createElement('span');
    agyNoTranslateSpan.textContent = 'Settings';
    agyNoTranslateEl.appendChild(agyNoTranslateSpan);

    const allowedBtn = doc.createElement('button');
    allowedBtn.textContent = 'Settings';

    doc.body.appendChild(noTranslateAttrEl);
    doc.body.appendChild(agyNoTranslateEl);
    doc.body.appendChild(allowedBtn);

    assert.equal(localizer.isExcludedFromStaticUiLocalization(noTranslateSpan), true, '[translate="no"] must be excluded');
    assert.equal(
      localizer.isExcludedFromStaticUiLocalization(agyNoTranslateSpan),
      true,
      '[data-agy-no-translate="true"] must be excluded'
    );
    assert.equal(localizer.isExcludedFromStaticUiLocalization(allowedBtn), false);

    localizer.localizeStaticUiInRoot(doc.body);
    assert.equal(noTranslateSpan.textContent, 'Settings');
    assert.equal(agyNoTranslateSpan.textContent, 'Settings');
    assert.equal(allowedBtn.textContent, '설정');
  } finally {
    win.happyDOM.close();
  }
}));

test('Optimization invariants (v3.2.9): observer attributeFilter omits style/aria-hidden, skipTriggerScan avoids duplicate trigger scans, and pattern matcher fast-reject & LRU hold', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UI-0010', () => {
  const { createObserverScheduler } = require('../../src/runtime/observer-scheduler');
  const { createAntigravityThinkingTranslator } = require('../../src/adapters/antigravity/thinking-translator');

  // 1. Observer attributeFilter strictly excludes noisy unused attributes ('style', 'aria-hidden')
  let observedOpts = null;
  class SpyObserver {
    observe(_root, opts) {
      observedOpts = opts;
    }
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const sched = createObserverScheduler({
      targetWin: {
        MutationObserver: SpyObserver,
        setTimeout: win.setTimeout.bind(win),
        clearTimeout: win.clearTimeout.bind(win),
        setInterval: win.setInterval.bind(win),
        clearInterval: win.clearInterval.bind(win),
      },
      targetDoc: doc,
      selectors: { cascadeIdAttr: 'data-cascade-id' },
      scanIntervalMs: 0,
    });
    sched.start();
    assert.ok(observedOpts && Array.isArray(observedOpts.attributeFilter));
    assert.equal(observedOpts.attributeFilter.includes('style'), false, 'unused style attribute must not be observed');
    assert.equal(observedOpts.attributeFilter.includes('aria-hidden'), false, 'unused aria-hidden must not be observed');
    assert.equal(observedOpts.attributeFilter.includes('aria-expanded'), true);
    assert.equal(observedOpts.attributeFilter.includes('class'), true);
    assert.equal(observedOpts.attributeFilter.includes('data-cascade-id'), true);
    sched.dispose();

    // 2. ThinkingTranslator honors skipTriggerScan option while keeping default behavior intact
    let triggerScanCalls = 0;
    const thinking = createAntigravityThinkingTranslator({
      targetDoc: doc,
      catalog: createAntigravityDictionaryCatalog(),
      triggerController: {
        scanTriggerButtonsSync() {
          triggerScanCalls += 1;
        },
        processTriggerButton() {},
      },
    });
    thinking.scanThoughtBlocks({ skipTriggerScan: true });
    assert.equal(triggerScanCalls, 0, 'skipTriggerScan:true must suppress duplicate trigger scan');
    thinking.scanThoughtBlocks();
    assert.equal(triggerScanCalls, 1, 'default scanThoughtBlocks() must invoke trigger scan');

    // 3. Dictionary fast-reject pure Korean & dispatch composite/digit/first-char patterns accurately
    const catalog = createAntigravityDictionaryCatalog();
    assert.equal(catalog.translateSync('이미 완전히 번역된 한국어 텍스트'), null);
    assert.equal(catalog.translateSync('(권장) Settings'), '(권장) 설정');
    assert.equal(catalog.translateSync('10m timer: Timer has expired'), '10분 타이머: 타이머가 만료되었습니다');
    assert.equal(catalog.translateSync('3 files changed'), '파일 3개 변경됨');
    assert.equal(catalog.translateSync('Agent Alpha · Exited with code 0'), 'Agent Alpha \u00b7 종료 코드 0');
    assert.equal(catalog.translateSync('Compacting · 12s'), '컨텍스트 압축 중 \u00b7 12초');
  } finally {
    win.happyDOM.close();
  }
}));
