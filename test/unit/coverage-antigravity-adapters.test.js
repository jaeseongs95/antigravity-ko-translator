'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');
const assert = require('node:assert/strict');
const { Window } = require('happy-dom');

const {
  STORAGE_KEYS,
  createSafeLocalStorage,
  createStoragePort,
} = require('../../src/adapters/antigravity/storage-port');
const {
  isWholeProtectedCodeBlock,
  tokenizeBlockElement,
  buildTranslatedBlockElement,
} = require('../../src/adapters/antigravity/dom-tokenizer');
const {
  extractTriggerSpanRawText,
  createAntigravityTriggerController,
} = require('../../src/adapters/antigravity/trigger-controller');
const {
  isExcludedByFontMonoInheritance,
  createAntigravityUiLocalizer,
} = require('../../src/adapters/antigravity/ui-localizer');
const {
  createAntigravityThinkingTranslator,
} = require('../../src/adapters/antigravity/thinking-translator');
const {
  formatDurationKo,
  translateToolClause,
  createWorkbenchPatternMatcher,
} = require('../../src/adapters/antigravity/dictionaries/workbench-ui');
const {
  createAntigravityDictionaryCatalog,
} = require('../../src/adapters/antigravity/dictionaries');

function createManualTimerHarness() {
  let nextId = 1;
  const timers = new Map();
  return {
    setTimer(fn) {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    async flushAll() {
      const entries = Array.from(timers.entries());
      timers.clear();
      for (const [, fn] of entries) {
        await fn();
      }
    },
    size() {
      return timers.size;
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

// ============================================================================
// 1. storage-port.js
// ============================================================================

test('storage-port: createSafeLocalStorage uses native storage or in-memory fallback on missing/throwing localStorage', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0011', () => {
  const nativeStore = new Map();
  const goodWin = {
    localStorage: {
      getItem: (k) => (nativeStore.has(k) ? nativeStore.get(k) : null),
      setItem: (k, v) => nativeStore.set(k, String(v)),
      removeItem: (k) => nativeStore.delete(k),
    },
  };
  assert.equal(createSafeLocalStorage(goodWin), goodWin.localStorage);

  const throwingWin = {
    get localStorage() {
      throw new Error('SecurityError');
    },
  };
  const fallbackA = createSafeLocalStorage(throwingWin);
  assert.equal(fallbackA.getItem('missing'), null);
  fallbackA.setItem('k1', 123);
  assert.equal(fallbackA.getItem('k1'), '123');
  fallbackA.removeItem('k1');
  assert.equal(fallbackA.getItem('k1'), null);

  const fallbackB = createSafeLocalStorage(null);
  fallbackB.setItem('a', 'b');
  assert.equal(fallbackB.getItem('a'), 'b');
}));

test('storage-port: enforces cache-only boundary, JSON helpers, error handling, and initialSettings cloning', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0012', () => {
  const port = createStoragePort({
    targetWin: null,
    initialSettings: { enabled: true, provider: 'google-translate' },
  });

  // Non-cache keys are strictly blocked
  assert.equal(port.setItem(STORAGE_KEYS.provider, 'openai'), false);
  assert.equal(port.getItem(STORAGE_KEYS.provider), null);
  assert.equal(port.removeItem(STORAGE_KEYS.provider), false);
  assert.equal(port.getJson(STORAGE_KEYS.llmConfig, { empty: true }).empty, true);
  assert.equal(port.setJson(STORAGE_KEYS.llmConfig, { a: 1 }), false);

  // Cache key allowed for raw and JSON operations
  assert.equal(port.getJson(STORAGE_KEYS.cache, 'def'), 'def');
  assert.equal(port.setJson(STORAGE_KEYS.cache, { hello: '안녕' }), true);
  assert.deepEqual(port.getJson(STORAGE_KEYS.cache, null), { hello: '안녕' });

  // Invalid JSON returns fallback
  assert.equal(port.setItem(STORAGE_KEYS.cache, '{not-json'), true);
  assert.deepEqual(port.getJson(STORAGE_KEYS.cache, { fb: 1 }), { fb: 1 });

  // Circular JSON fails safely in setJson
  const circular = {};
  circular.self = circular;
  assert.equal(port.setJson(STORAGE_KEYS.cache, circular), false);

  assert.equal(port.removeItem(STORAGE_KEYS.cache), true);
  assert.equal(port.getItem(STORAGE_KEYS.cache), null);

  // initialSettings shallow copy vs null
  const initCopy = port.getInitialSettings();
  assert.deepEqual(initCopy, { enabled: true, provider: 'google-translate' });
  initCopy.enabled = false;
  assert.equal(port.getInitialSettings().enabled, true);

  const emptyPort = createStoragePort();
  assert.equal(emptyPort.getInitialSettings(), null);

  // Underlying storage throwing on every operation
  const brokenWin = {
    localStorage: {
      getItem() {
        throw new Error('quota/read fail');
      },
      setItem() {
        throw new Error('quota/write fail');
      },
      removeItem() {
        throw new Error('quota/remove fail');
      },
    },
  };
  const brokenPort = createStoragePort({ targetWin: brokenWin });
  assert.equal(brokenPort.getItem(STORAGE_KEYS.cache), null);
  assert.equal(brokenPort.setItem(STORAGE_KEYS.cache, 'v'), false);
  assert.equal(brokenPort.removeItem(STORAGE_KEYS.cache), false);
}));

// ============================================================================
// 2. dom-tokenizer.js
// ============================================================================

test('dom-tokenizer: covers wrapper code blocks, defensive guards, and placeholder restoration edge cases', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0013', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;

    // isWholeProtectedCodeBlock edge cases
    assert.equal(isWholeProtectedCodeBlock(null), false);
    assert.equal(isWholeProtectedCodeBlock(doc.createTextNode('hello')), false);
    assert.equal(isWholeProtectedCodeBlock({ nodeType: 1 }), false);

    const styleEl = doc.createElement('style');
    assert.equal(isWholeProtectedCodeBlock(styleEl), true);

    const diffDiv = doc.createElement('div');
    diffDiv.setAttribute('data-diff-line', '1');
    assert.equal(isWholeProtectedCodeBlock(diffDiv), true);

    // Wrapper div whose sole substantive child is <pre> (with ignored <style>) and no direct text
    const wrapperOnlyPre = doc.createElement('div');
    wrapperOnlyPre.appendChild(doc.createElement('style'));
    const pre = doc.createElement('pre');
    pre.textContent = 'const x = 1;';
    wrapperOnlyPre.appendChild(pre);
    assert.equal(isWholeProtectedCodeBlock(wrapperOnlyPre), true);

    // Wrapper div with <pre> PLUS direct text is NOT a whole protected code block
    const wrapperWithText = doc.createElement('div');
    wrapperWithText.appendChild(doc.createTextNode('Description: '));
    wrapperWithText.appendChild(doc.createElement('pre'));
    assert.equal(isWholeProtectedCodeBlock(wrapperWithText), false);

    // Elements whose matches()/querySelector() throw
    const throwingEl = {
      nodeType: 1,
      tagName: 'DIV',
      matches() {
        throw new Error('bad selector');
      },
      querySelector() {
        return null;
      },
      get children() {
        throw new Error('children boom');
      },
    };
    assert.equal(isWholeProtectedCodeBlock(throwingEl), false);

    // tokenizeBlockElement invalid inputs & whole code block
    assert.deepEqual(tokenizeBlockElement(null), {
      tokenizedText: '',
      savedNodes: [],
      skipTranslation: false,
    });
    assert.deepEqual(tokenizeBlockElement(wrapperOnlyPre, doc), {
      tokenizedText: '',
      savedNodes: [],
      skipTranslation: true,
    });

    // tokenizeBlockElement without targetDoc (uses ownerDocument) and nested <a><code>
    const p = doc.createElement('p');
    p.innerHTML = 'See <a href="#x"><code>foo</code></a> and <code>bar</code>.';
    const tok = tokenizeBlockElement(p);
    assert.equal(tok.skipTranslation, false);
    assert.equal(tok.savedNodes.length, 2);
    assert.equal(tok.tokenizedText, 'See ⟦C0⟧ and ⟦C1⟧.');

    // Fallback when clone lacks querySelectorAll
    const minimalBlock = {
      nodeType: 1,
      tagName: 'P',
      textContent: 'Plain text',
      cloneNode() {
        return { textContent: 'Plain text' };
      },
    };
    assert.deepEqual(tokenizeBlockElement(minimalBlock), {
      tokenizedText: 'Plain text',
      savedNodes: [],
      skipTranslation: false,
    });

    // buildTranslatedBlockElement: empty savedNodes, non-array savedNodes, consecutive & out-of-range placeholders
    const outNoNodes = buildTranslatedBlockElement(p, null, '', null);
    assert.equal(outNoNodes.textContent, '');

    const outConsecutiveAndOob = buildTranslatedBlockElement(
      p,
      tok.savedNodes,
      '⟦C0⟧⟦C1⟧은 그리고 ⟦C99⟧ 끝',
      doc
    );
    assert.equal(outConsecutiveAndOob.querySelectorAll('a').length, 1);
    assert.equal(outConsecutiveAndOob.querySelectorAll('code').length, 2);
    assert.ok(outConsecutiveAndOob.textContent.includes('⟦C99⟧'));

    // Restored node with empty textContent (no particle adjustment)
    const emptyCode = doc.createElement('code');
    const outEmptyCode = buildTranslatedBlockElement(p, [emptyCode], '⟦C0⟧은', doc);
    assert.equal(outEmptyCode.textContent, '은');

    // buildTranslatedBlockElement without targetDoc (uses origEl.ownerDocument) and empty tokenizeBlockElement
    const outOwnerDoc = buildTranslatedBlockElement(p, tok.savedNodes, '앞 ⟦C0⟧ 뒤');
    assert.equal(outOwnerDoc.querySelectorAll('a').length, 1);
    const emptyP = doc.createElement('p');
    assert.equal(tokenizeBlockElement(emptyP).tokenizedText, '');
  } finally {
    win.happyDOM.close();
  }
}));

// ============================================================================
// 3. trigger-controller.js
// ============================================================================

test('trigger-controller: extractTriggerSpanRawText, extra selectors, host ignore, latest-turn fallback, expand/collapse, click capture, restore', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0014', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const catalog = createAntigravityDictionaryCatalog();

    // extractTriggerSpanRawText: null, plain, and [data-slot-out] stripping
    assert.equal(extractTriggerSpanRawText(null), '');
    const slotSpan = doc.createElement('span');
    slotSpan.innerHTML = 'Thought for 4s<span data-slot-out="1">noise</span>';
    assert.equal(extractTriggerSpanRawText(slotSpan), 'Thought for 4s');
    const emptySpan = doc.createElement('span');
    assert.equal(extractTriggerSpanRawText(emptySpan), '');

    // Build controller with invalid extraExcludedSelector (falls back cleanly) and no doc
    const noDocCtrl = createAntigravityTriggerController({
      targetDoc: null,
      targetWin: null,
      catalog: null,
      extraExcludedSelector: '.custom-ignore',
    });
    noDocCtrl.syncShowThinkingDomAttribute();
    noDocCtrl.processTriggerButton(null);
    noDocCtrl.attachListeners();
    noDocCtrl.detachListeners();
    noDocCtrl.scanTriggerButtonsSync();
    noDocCtrl.restoreTriggerButtons();

    const invalidSelCtrl = createAntigravityTriggerController({
      targetDoc: doc,
      targetWin: win,
      catalog,
      extraExcludedSelector: ':::invalid[[[',
    });
    const fallbackProtectedWrap = doc.createElement('div');
    fallbackProtectedWrap.setAttribute('data-agy-no-translate', 'true');
    const fallbackProtectedBtn = doc.createElement('button');
    fallbackProtectedBtn.innerHTML = '<span>Thought for 4s</span>';
    fallbackProtectedWrap.appendChild(fallbackProtectedBtn);
    const fallbackNormalBtn = doc.createElement('button');
    fallbackNormalBtn.innerHTML = '<span>Thought for 4s</span>';
    doc.body.appendChild(fallbackProtectedWrap);
    doc.body.appendChild(fallbackNormalBtn);
    invalidSelCtrl.processTriggerButton(fallbackProtectedBtn);
    invalidSelCtrl.processTriggerButton(fallbackNormalBtn);
    assert.equal(
      fallbackProtectedBtn.querySelector('.agy-ko-trigger-label'),
      null,
      'invalid extraExcludedSelector fallback must keep BASE_TRIGGER_NO_TRANSLATE_SELECTOR active'
    );
    assert.equal(
      fallbackNormalBtn.querySelector('.agy-ko-trigger-label').textContent,
      '4초 동안 생각함',
      'invalid extraExcludedSelector fallback must still translate non-excluded trigger buttons'
    );
    fallbackProtectedWrap.remove();
    fallbackNormalBtn.remove();

    // Main controller with valid extraExcludedSelector and throwing/matching isHostIgnoredElement
    let showThinking = true;
    let disposed = false;
    const hostIgnored = new Set();
    const throwingHostEl = doc.createElement('button');

    const ctrl = createAntigravityTriggerController({
      targetDoc: doc,
      targetWin: win,
      catalog,
      extraExcludedSelector: '.extra-skip',
      isHostIgnoredElement: (el) => {
        if (el === throwingHostEl) throw new Error('host check boom');
        return hostIgnored.has(el);
      },
      getShowThinkingEnabled: () => showThinking,
      isDisposed: () => disposed,
    });

    // Build DOM WITHOUT [data-turn-content="latest"] so user-message-bubble document-order fallback runs
    const oldTurnBtn = doc.createElement('button');
    oldTurnBtn.setAttribute('data-testid', 'thinking-collapsible-trigger');
    oldTurnBtn.setAttribute('aria-expanded', 'false');
    const oldSpan = doc.createElement('span');
    oldSpan.className = 'label-cls';
    oldSpan.textContent = 'Thought for 2s';
    oldTurnBtn.appendChild(oldSpan);

    const userBubble = doc.createElement('div');
    userBubble.setAttribute('data-testid', 'user-message-bubble');
    userBubble.textContent = 'Next question';

    const latestTurnBtn = doc.createElement('button');
    latestTurnBtn.setAttribute('data-testid', 'thinking-collapsible-trigger');
    latestTurnBtn.setAttribute('aria-expanded', 'false');
    const latestSpan = doc.createElement('span');
    latestSpan.textContent = 'Thought for 6s';
    latestTurnBtn.appendChild(latestSpan);
    latestTurnBtn.addEventListener('click', () => {
      const cur = latestTurnBtn.getAttribute('aria-expanded') === 'true';
      latestTurnBtn.setAttribute('aria-expanded', cur ? 'false' : 'true');
    });

    const workedBtn = doc.createElement('button');
    workedBtn.setAttribute('data-testid', 'worked-for-collapsible');
    const workedSpan = doc.createElement('span');
    workedSpan.textContent = 'Worked for 10s';
    workedBtn.appendChild(workedSpan);

    const toolGroupBtn = doc.createElement('button');
    toolGroupBtn.setAttribute('data-testid', 'tool-group-collapsible');
    const toolGroupSpan = doc.createElement('span');
    toolGroupSpan.textContent = 'Read 2 files';
    toolGroupBtn.appendChild(toolGroupSpan);

    const sqWrap = doc.createElement('div');
    sqWrap.setAttribute('data-testid', 'side-question-answer');
    const sqBtn = doc.createElement('button');
    sqBtn.setAttribute('aria-expanded', 'false');
    const sqSpan = doc.createElement('span');
    sqSpan.textContent = 'Thought for 1s';
    sqBtn.appendChild(sqSpan);
    sqWrap.appendChild(sqBtn);

    // Extra skipped & host ignored buttons
    const skippedBtn = doc.createElement('button');
    skippedBtn.className = 'extra-skip';
    const skippedSpan = doc.createElement('span');
    skippedSpan.textContent = 'Thought for 3s';
    skippedBtn.appendChild(skippedSpan);

    const hostIgnoredBtn = doc.createElement('button');
    hostIgnored.add(hostIgnoredBtn);
    const hostIgnoredSpan = doc.createElement('span');
    hostIgnoredSpan.textContent = 'Thought for 3s';
    hostIgnoredBtn.appendChild(hostIgnoredSpan);

    // Button whose origSpan lacks insertAdjacentElement -> tests parentNode.insertBefore branch
    const fallbackInsertBtn = doc.createElement('button');
    const fallbackSpan = doc.createElement('span');
    fallbackSpan.textContent = 'Thought for 8s';
    Object.defineProperty(fallbackSpan, 'insertAdjacentElement', { value: undefined });
    fallbackInsertBtn.appendChild(fallbackSpan);

    // Throwing host-check button with untranslatable text & cached __agyOrigLabelText
    const throwSpan = doc.createElement('span');
    throwSpan.textContent = '';
    throwSpan.__agyOrigLabelText = 'UntranslatableXYZ123';
    throwingHostEl.appendChild(throwSpan);

    doc.body.append(
      oldTurnBtn,
      userBubble,
      latestTurnBtn,
      workedBtn,
      toolGroupBtn,
      sqWrap,
      skippedBtn,
      hostIgnoredBtn,
      fallbackInsertBtn,
      throwingHostEl
    );

    ctrl.processTriggerButton(skippedBtn);
    assert.equal(skippedBtn.querySelector('.agy-ko-trigger-label'), null);
    ctrl.processTriggerButton(hostIgnoredBtn);
    assert.equal(hostIgnoredBtn.querySelector('.agy-ko-trigger-label'), null);
    ctrl.processTriggerButton(throwingHostEl);
    assert.equal(throwingHostEl.querySelector('.agy-ko-trigger-label'), null);
    ctrl.processTriggerButton(fallbackInsertBtn);
    assert.equal(fallbackInsertBtn.querySelector('.agy-ko-trigger-label').textContent, '8초 동안 생각함');

    // Update origSpan.className & text and re-process to cover className sync + text update
    fallbackSpan.className = 'updated-cls';
    fallbackSpan.textContent = 'Thought for 9s';
    ctrl.processTriggerButton(fallbackInsertBtn);
    const koFallback = fallbackInsertBtn.querySelector('.agy-ko-trigger-label');
    assert.equal(koFallback.className, 'updated-cls agy-ko-trigger-label');
    assert.equal(koFallback.textContent, '9초 동안 생각함');

    // Scan trigger buttons: expands latestTurnBtn (after userBubble), leaves oldTurnBtn collapsed
    ctrl.scanTriggerButtonsSync(false);
    assert.equal(oldTurnBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(latestTurnBtn.getAttribute('aria-expanded'), 'true');
    assert.equal(latestTurnBtn.getAttribute('data-agy-auto-expanded'), '1');
    assert.equal(workedBtn.querySelector('.agy-ko-trigger-label').textContent, '10초 동안 작업함');
    assert.equal(toolGroupBtn.querySelector('.agy-ko-trigger-label').textContent, '파일 2개 읽음');
    assert.equal(sqBtn.querySelector('.agy-ko-trigger-label').textContent, '1초 동안 생각함');

    // Now disable showThinking -> collapses latestTurnBtn and sets data-agy-hide-thinking="1"
    showThinking = false;
    ctrl.scanTriggerButtonsSync(false);
    assert.equal(latestTurnBtn.getAttribute('aria-expanded'), 'false');
    assert.equal(latestTurnBtn.getAttribute('data-agy-auto-expanded'), null);
    assert.equal(doc.documentElement.getAttribute('data-agy-hide-thinking'), '1');

    // Test attachListeners + onTriggerClickCapture (trusted user collapse & re-expand)
    showThinking = true;
    ctrl.scanTriggerButtonsSync(false);
    assert.equal(latestTurnBtn.getAttribute('aria-expanded'), 'true');

    let capturedListener = null;
    let addListenerCalls = 0;
    let removeListenerCalls = 0;
    const origAdd = doc.addEventListener.bind(doc);
    const origRemove = doc.removeEventListener.bind(doc);
    doc.addEventListener = (type, fn, capture) => {
      if (type === 'click') {
        addListenerCalls += 1;
        capturedListener = fn;
      }
      return origAdd(type, fn, capture);
    };
    doc.removeEventListener = (type, fn, capture) => {
      if (type === 'click') removeListenerCalls += 1;
      return origRemove(type, fn, capture);
    };

    ctrl.attachListeners();
    ctrl.attachListeners(); // idempotent
    assert.equal(addListenerCalls, 1);
    assert.equal(typeof capturedListener, 'function');

    // Ignored cases: untrusted, non-trigger target leave auto-expanded state untouched
    latestTurnBtn.setAttribute('data-agy-auto-expanded', '1');
    capturedListener({ target: latestSpan, isTrusted: false });
    assert.equal(latestTurnBtn.getAttribute('data-agy-auto-expanded'), '1');
    capturedListener({ target: doc.body, isTrusted: true });
    assert.equal(latestTurnBtn.getAttribute('data-agy-auto-expanded'), '1');

    // Trusted user click while expanded -> records user-collapse in private WeakSet & clears auto-expanded attr
    let latestClicks = 0;
    const origLatestClick = latestTurnBtn.click.bind(latestTurnBtn);
    latestTurnBtn.click = () => {
      latestClicks += 1;
      origLatestClick();
    };
    capturedListener({ target: latestSpan, isTrusted: true });
    assert.equal(latestTurnBtn.getAttribute('data-agy-auto-expanded'), null);
    // Subsequent scan must respect user-collapse and NOT auto-expand again
    latestTurnBtn.setAttribute('aria-expanded', 'false');
    ctrl.scanTriggerButtonsSync();
    assert.equal(latestClicks, 0, 'user-collapsed trigger must not be auto-expanded again');

    // Trusted user click while collapsed -> clears user-collapse state so subsequent scan can expand again
    capturedListener({ target: latestSpan, isTrusted: true });
    ctrl.scanTriggerButtonsSync();
    assert.equal(latestClicks, 1, 're-opened trigger must resume auto-expansion eligibility');

    // Disposed state must leave trigger button attributes and DOM unchanged
    latestTurnBtn.setAttribute('aria-expanded', 'true');
    latestTurnBtn.setAttribute('data-agy-auto-expanded', '1');
    const disposedBtn = doc.createElement('button');
    disposedBtn.setAttribute('data-testid', 'thinking-collapsible-trigger');
    disposedBtn.setAttribute('aria-expanded', 'false');
    disposedBtn.innerHTML = '<span>Thought for 7s</span>';
    doc.body.appendChild(disposedBtn);

    disposed = true;
    capturedListener({ target: latestSpan, isTrusted: true });
    assert.equal(latestTurnBtn.getAttribute('data-agy-auto-expanded'), '1', 'disposed listener must not remove auto-expanded attr');
    ctrl.scanTriggerButtonsSync();
    assert.equal(disposedBtn.querySelector('.agy-ko-trigger-label'), null, 'disposed scan must not translate trigger buttons');
    assert.equal(disposedBtn.getAttribute('aria-expanded'), 'false', 'disposed scan must not expand trigger buttons');
    disposedBtn.remove();

    ctrl.detachListeners();
    ctrl.detachListeners(); // idempotent
    assert.equal(removeListenerCalls, 1, 'detachListeners must remove click listener exactly once');

    // Restore trigger buttons cleans all markers, labels, and attributes
    latestTurnBtn.setAttribute('data-agy-auto-expanded', '1');
    doc.documentElement.setAttribute('data-agy-hide-thinking', '1');
    ctrl.restoreTriggerButtons();
    assert.equal(doc.querySelectorAll('.agy-ko-trigger-label').length, 0);
    assert.equal(doc.querySelectorAll('[data-agy-orig-label]').length, 0);
    assert.equal(doc.querySelectorAll('[data-agy-auto-expanded]').length, 0);
    assert.equal(doc.documentElement.getAttribute('data-agy-hide-thinking'), null);
    assert.equal(oldSpan.style.display, '');

    // Latest-turn fallback returning false when compareDocumentPosition is unavailable on user-bubble anchor
    const orphanBtn = doc.createElement('button');
    orphanBtn.setAttribute('data-testid', 'thinking-collapsible-trigger');
    orphanBtn.setAttribute('aria-expanded', 'false');
    orphanBtn.innerHTML = '<span>Thought for 2s</span>';
    const noCompareDoc = {
      createElement: doc.createElement.bind(doc),
      querySelector: () => null,
      querySelectorAll: (sel) =>
        sel.includes('user-message-bubble')
          ? [{}]
          : sel.includes('thinking-collapsible-trigger')
            ? [orphanBtn]
            : [],
    };
    const noNodeCtrl = createAntigravityTriggerController({
      targetDoc: noCompareDoc,
      targetWin: {},
      catalog,
    });
    noNodeCtrl.scanTriggerButtonsSync(false);
    assert.equal(orphanBtn.getAttribute('aria-expanded'), 'false');

    // Controller with null catalog and button without closest()
    const nullCatCtrl = createAntigravityTriggerController({
      targetDoc: doc,
      targetWin: win,
      catalog: null,
    });
    nullCatCtrl.processTriggerButton(latestTurnBtn);
    nullCatCtrl.processTriggerButton({ querySelectorAll: () => [] });
  } finally {
    win.happyDOM.close();
  }
}));

// ============================================================================
// 4. ui-localizer.js
// ============================================================================

test('ui-localizer: covers exclusion rules (side-question, agent-input-box, conversation rows, breadcrumb, project-header, data-* prefix, extra selectors)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0015', () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const catalog = createAntigravityDictionaryCatalog();

    assert.equal(isExcludedByFontMonoInheritance(null), false);

    // mergeExcludedSelector: no doc, invalid selector, valid selector
    const noDocLocalizer = createAntigravityUiLocalizer({
      targetDoc: null,
      catalog: null,
      extraExcludedSelector: '.custom-ex',
    });
    noDocLocalizer.localizeAttributesInRoot(null);
    noDocLocalizer.localizeQuestionAndPermissionWidgets(null);
    noDocLocalizer.localizeStaticUiInRoot(null);
    noDocLocalizer.restoreAllMutatedNodes();

    const badSelLocalizer = createAntigravityUiLocalizer({
      targetDoc: doc,
      catalog,
      extraExcludedSelector: '[[[invalid',
    });
    const badSelCodeBlock = doc.createElement('div');
    badSelCodeBlock.className = 'code-block';
    const badSelCodeSpan = doc.createElement('span');
    badSelCodeSpan.textContent = 'Settings';
    badSelCodeBlock.appendChild(badSelCodeSpan);
    const badSelUiBtn = doc.createElement('button');
    badSelUiBtn.textContent = 'Settings';
    doc.body.appendChild(badSelCodeBlock);
    doc.body.appendChild(badSelUiBtn);
    assert.equal(
      badSelLocalizer.isExcludedFromStaticUiLocalization(badSelCodeSpan),
      true,
      'invalid extraExcludedSelector fallback must preserve BASE_EXCLUDED_SELECTOR (.code-block)'
    );
    assert.equal(
      badSelLocalizer.isExcludedFromStaticUiLocalization(badSelUiBtn),
      false,
      'invalid extraExcludedSelector fallback must allow normal UI elements'
    );
    badSelCodeBlock.remove();
    badSelUiBtn.remove();

    const throwingEl = doc.createElement('div');
    const localizer = createAntigravityUiLocalizer({
      targetDoc: doc,
      catalog,
      extraExcludedSelector: '.custom-skip',
      isHostIgnoredElement: (el) => {
        if (el === throwingEl) throw new Error('host err');
        return el.hasAttribute && el.hasAttribute('data-host-skip');
      },
    });

    assert.equal(localizer.isExcludedFromStaticUiLocalization(null), true);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(throwingEl), false);

    const hostSkipped = doc.createElement('div');
    hostSkipped.setAttribute('data-host-skip', '1');
    assert.equal(localizer.isExcludedFromStaticUiLocalization(hostSkipped), true);

    // side-question-question
    const sqQ = doc.createElement('div');
    sqQ.setAttribute('data-testid', 'side-question-question');
    const sqQSpanAllow = doc.createElement('span');
    sqQSpanAllow.textContent = 'Side Question:';
    const sqQSpanHelp = doc.createElement('span');
    sqQSpanHelp.textContent = '도움말';
    const sqQSpanUser = doc.createElement('span');
    sqQSpanUser.textContent = 'What does this function do?';
    sqQ.append(sqQSpanAllow, sqQSpanHelp, sqQSpanUser);
    doc.body.appendChild(sqQ);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(sqQSpanAllow), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(sqQSpanHelp), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(sqQSpanUser), true);

    // side-question-answer
    const sqA = doc.createElement('div');
    sqA.setAttribute('data-testid', 'side-question-answer');
    const sqStatusWrap = doc.createElement('div');
    sqStatusWrap.setAttribute('data-testid', 'side-question-tool-status');
    const sqStatusSpan = doc.createElement('span');
    sqStatusSpan.textContent = 'Running';
    sqStatusWrap.appendChild(sqStatusSpan);
    const sqThinking = doc.createElement('span');
    sqThinking.textContent = 'Thinking...';
    const sqBody = doc.createElement('p');
    sqBody.textContent = 'Here is the explanation.';
    sqA.append(sqStatusWrap, sqThinking, sqBody);
    doc.body.appendChild(sqA);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(sqStatusSpan), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(sqThinking), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(sqBody), true);

    // agent-input-box & queued-messages-card
    const inputBox = doc.createElement('div');
    inputBox.setAttribute('data-testid', 'agent-input-box');
    const queuedCard = doc.createElement('div');
    queuedCard.setAttribute('data-testid', 'queued-messages-card');
    const qHeader = doc.createElement('span');
    qHeader.textContent = 'Queued messages (2)';
    const qEmpty = doc.createElement('div');
    qEmpty.className = 'line-clamp-2';
    qEmpty.textContent = 'Empty message';
    const qComments = doc.createElement('div');
    qComments.className = 'line-clamp-2';
    qComments.textContent = '3 comments';
    const qUserText = doc.createElement('div');
    qUserText.className = 'line-clamp-2';
    qUserText.textContent = 'Please refactor auth.ts';
    queuedCard.append(qHeader, qEmpty, qComments, qUserText);

    const placeholderP = doc.createElement('p');
    placeholderP.textContent = 'Ask anything...';
    const otherP = doc.createElement('p');
    otherP.textContent = 'User drafted note';
    inputBox.append(queuedCard, placeholderP, otherP);
    doc.body.appendChild(inputBox);

    assert.equal(localizer.isExcludedFromStaticUiLocalization(qHeader), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(qEmpty), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(qComments), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(qUserText), true);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(placeholderP), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(otherP), true);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(otherP, true), false);

    // conversation-row-sidebar / history
    const convRow = doc.createElement('div');
    convRow.setAttribute('data-testid', 'conversation-row-sidebar');
    const convBtn = doc.createElement('button');
    convBtn.setAttribute('aria-label', 'Delete');
    const convVol = doc.createElement('span');
    convVol.setAttribute('data-screenshot-volatile', 'true');
    convVol.textContent = '2m ago';
    const convTitle = doc.createElement('span');
    convTitle.textContent = 'Fix login bug';
    convRow.append(convBtn, convVol, convTitle);
    doc.body.appendChild(convRow);

    assert.equal(localizer.isExcludedFromStaticUiLocalization(convBtn, true), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(convVol, false), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(convTitle, false), true);

    // breadcrumb-segment
    const crumb = doc.createElement('span');
    crumb.setAttribute('data-testid', 'breadcrumb-segment');
    crumb.textContent = 'Settings';
    doc.body.appendChild(crumb);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(crumb), true);

    // project-header: known static labels allowed, custom names excluded
    const projHeaderKnown = doc.createElement('div');
    projHeaderKnown.setAttribute('data-testid', 'project-header');
    projHeaderKnown.setAttribute('data-project-label', 'No Project');
    const projChild = doc.createElement('span');
    projChild.textContent = 'No Project';
    projHeaderKnown.appendChild(projChild);

    const projHeaderCustom = doc.createElement('div');
    projHeaderCustom.setAttribute('data-testid', 'project-header');
    projHeaderCustom.textContent = 'my-secret-repo';
    doc.body.append(projHeaderKnown, projHeaderCustom);

    assert.equal(localizer.isExcludedFromStaticUiLocalization(projHeaderKnown), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(projChild), false);
    assert.equal(localizer.isExcludedFromStaticUiLocalization(projHeaderCustom), true);
  } finally {
    win.happyDOM.close();
  }
}));

test('ui-localizer: covers question/permission widgets (sync + async + error/dispose/disconnect), subtree pruning, and full restore', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0016', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const catalog = createAntigravityDictionaryCatalog();
    let disposed = false;

    const pendingResolvers = new Map();
    const translationService = {
      translateText(text) {
        if (text === 'Trigger failure text') {
          return Promise.reject(new Error('network down'));
        }
        if (text === 'Return identical text') {
          return Promise.resolve('Return identical text');
        }
        return new Promise((resolve) => {
          pendingResolvers.set(text, resolve);
        });
      },
    };

    const localizer = createAntigravityUiLocalizer({
      targetDoc: doc,
      catalog,
      translationService,
      isDisposed: () => disposed,
    });

    // Root excluded check (line 338-339)
    const excludedRoot = doc.createElement('div');
    excludedRoot.setAttribute('data-agy-no-translate', 'true');
    excludedRoot.innerHTML = '<span>Settings</span>';
    doc.body.appendChild(excludedRoot);
    localizer.localizeStaticUiInRoot(excludedRoot);
    assert.equal(excludedRoot.textContent, 'Settings');

    // Build main root with:
    // - attribute localization (placeholder + title)
    // - data-code-* subtree prune (line 355-356)
    // - ask-question widgets (sync, nested-block skip, empty skip, async success, async identical, async reject, async disconnect, async text-changed)
    const root = doc.createElement('div');
    root.innerHTML = `
      <input id="inp" placeholder="Search..." title="Settings" />
      <div data-code-custom="1"><span>Settings</span></div>
      <div data-testid="ask-question-header-text">
        <p id="q-sync">Settings</p>
        <p id="q-nested"><span><div>Nested</div></span></p>
        <p id="q-empty">   </p>
        <p id="q-async-ok">Choose your deployment target carefully.</p>
        <p id="q-async-same">Return identical text</p>
        <p id="q-async-fail">Trigger failure text</p>
        <p id="q-async-detach">Will be detached before resolve.</p>
        <p id="q-async-mutated">Will change text before resolve.</p>
        <p id="q-korean">이미 한국어 질문입니다.</p>
      </div>
    `;
    doc.body.appendChild(root);

    let takeRecordsCalled = 0;
    localizer.localizeStaticUiInRoot(root, {
      takeRecords() {
        takeRecordsCalled += 1;
        return [];
      },
    });
    assert.equal(takeRecordsCalled, 1);

    // Verify attribute translation & data-code-* subtree skipped
    const inp = doc.getElementById('inp');
    assert.equal(inp.getAttribute('title'), '설정');
    assert.ok(inp.getAttribute('data-agy-orig-attr'));
    assert.equal(root.querySelector('[data-code-custom] span').textContent, 'Settings');

    // Verify sync widget hit
    assert.equal(doc.getElementById('q-sync').textContent, '설정');

    // Mutate / detach before resolving async translations
    const detachEl = doc.getElementById('q-async-detach');
    detachEl.remove();
    const mutatedEl = doc.getElementById('q-async-mutated');
    mutatedEl.textContent = 'Changed live text';

    pendingResolvers.get('Choose your deployment target carefully.')('배포 대상을 신중하게 선택하세요.');
    pendingResolvers.get('Will be detached before resolve.')('분리된 번역');
    pendingResolvers.get('Will change text before resolve.')('변경된 번역');
    await flushMicrotasks();

    assert.equal(doc.getElementById('q-async-ok').textContent, '배포 대상을 신중하게 선택하세요.');
    assert.equal(doc.getElementById('q-async-same').textContent, 'Return identical text');
    assert.equal(doc.getElementById('q-async-same').__agyDynamicSource, undefined);
    assert.equal(doc.getElementById('q-async-fail').__agyDynamicSource, undefined);
    assert.equal(detachEl.textContent, 'Will be detached before resolve.');
    assert.equal(mutatedEl.textContent, 'Changed live text');

    // Restore all mutated nodes including [data-agy-orig-attr] (lines 466-472) and malformed JSON attr
    const badAttrEl = doc.createElement('div');
    badAttrEl.setAttribute('data-agy-orig-attr', '{broken');
    doc.body.appendChild(badAttrEl);

    localizer.restoreAllMutatedNodes();
    assert.equal(inp.getAttribute('title'), 'Settings');
    assert.equal(inp.getAttribute('data-agy-orig-attr'), null);
    assert.equal(doc.getElementById('q-sync').textContent, 'Settings');
    assert.equal(doc.getElementById('q-async-ok').textContent, 'Choose your deployment target carefully.');

    // Outer catch in restoreAllMutatedNodes when createTreeWalker throws
    const brokenDoc = {
      body: {},
      createTreeWalker() {
        throw new Error('walker boom');
      },
    };
    const brokenLocalizer = createAntigravityUiLocalizer({ targetDoc: brokenDoc, catalog });
    assert.doesNotThrow(() => brokenLocalizer.restoreAllMutatedNodes());

    // Verify isDisposed() guard discards late async dynamic widget translation
    const disposedQuestionWrap = doc.createElement('div');
    disposedQuestionWrap.setAttribute('data-testid', 'ask-question-header-text');
    const disposedQuestionP = doc.createElement('p');
    disposedQuestionP.textContent = 'Late translation after dispose.';
    disposedQuestionWrap.appendChild(disposedQuestionP);
    doc.body.appendChild(disposedQuestionWrap);
    localizer.localizeQuestionAndPermissionWidgets(disposedQuestionWrap);
    assert.equal(pendingResolvers.has('Late translation after dispose.'), true);
    disposed = true;
    pendingResolvers.get('Late translation after dispose.')('폐기 후 늦은 번역');
    await flushMicrotasks();
    assert.equal(
      disposedQuestionP.textContent,
      'Late translation after dispose.',
      'isDisposed() guard must prevent late async translation from mutating DOM'
    );
    assert.equal(disposedQuestionP.__agyDynamicSource, undefined);
    disposedQuestionWrap.remove();
  } finally {
    win.happyDOM.close();
  }
}));

// ============================================================================
// 5. thinking-translator.js
// ============================================================================

test('thinking-translator: covers sync/async block lists, plain-text containers, aborts, side-question & browser-subagent thoughts, and retranslate/restore', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0017', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const catalog = createAntigravityDictionaryCatalog();
    const timers = createManualTimerHarness();

    // Constructor edge cases: no doc + extraExcludedSelector, invalid extraExcludedSelector
    const noDocTranslator = createAntigravityThinkingTranslator({
      targetDoc: null,
      catalog: null,
      translationService: null,
      extraExcludedSelector: '.extra-no-tr',
    });
    assert.equal(noDocTranslator.tryTranslateBlockElementSync(null), null);
    noDocTranslator.restoreOriginalCursorEdits();
    noDocTranslator.scanThoughtBlocks();
    assert.deepEqual(noDocTranslator.retranslateVisibleThoughts(true), {
      clearedCache: true,
      cacheSize: 0,
      provider: '',
    });

    const invalidSelCache = new Map([['Cached fallback thought.', '캐시된 폴백 추론.']]);
    const invalidSelTranslator = createAntigravityThinkingTranslator({
      targetDoc: doc,
      catalog,
      translationService: {
        getCachedSync: (txt) => (invalidSelCache.has(txt) ? invalidSelCache.get(txt) : null),
      },
      extraExcludedSelector: ':::bad[[[',
    });
    const invalidProtectedWrap = doc.createElement('div');
    invalidProtectedWrap.setAttribute('data-agy-no-translate', 'true');
    const invalidProtectedEdit = doc.createElement('div');
    invalidProtectedEdit.className = 'cursor-edit';
    invalidProtectedEdit.innerHTML = '<div><p>Cached fallback thought.</p></div>';
    invalidProtectedWrap.appendChild(invalidProtectedEdit);
    const invalidAllowedEdit = doc.createElement('div');
    invalidAllowedEdit.className = 'cursor-edit';
    invalidAllowedEdit.innerHTML = '<div><p>Cached fallback thought.</p></div>';
    doc.body.appendChild(invalidProtectedWrap);
    doc.body.appendChild(invalidAllowedEdit);
    invalidSelTranslator.processCursorEdit(invalidProtectedEdit);
    invalidSelTranslator.processCursorEdit(invalidAllowedEdit);
    assert.equal(
      invalidProtectedEdit.getAttribute('data-agy-ko-ready'),
      null,
      'invalid extraExcludedSelector fallback must preserve [data-agy-no-translate="true"] exclusion'
    );
    assert.equal(
      invalidAllowedEdit.querySelector('.agy-ko-thought-wrap p').textContent,
      '캐시된 폴백 추론.',
      'invalid extraExcludedSelector fallback must still translate non-excluded cursor-edit blocks'
    );
    invalidProtectedWrap.remove();
    invalidAllowedEdit.remove();

    // Full stateful mock translationService
    const cache = new Map([
      ['Cached item one.', '캐시된 항목 1.'],
      ['Cached plain text.', '캐시된 일반 텍스트.'],
      ['Checking browser DOM...', '브라우저 DOM 확인 중...'],
    ]);
    let epoch = 1;
    let abortedAllReason = null;
    let clearedCount = 0;
    let pretranslateCalls = 0;
    let resetPretranslateCalls = 0;
    let translateEnabled = true;
    let disposed = false;

    const deferredMap = new Map();
    const translationService = {
      getCachedSync: (txt) => (cache.has(txt) ? cache.get(txt) : null),
      getCacheSize: () => cache.size,
      getEffectiveProviderId: () => 'google-translate',
      clearCache: () => {
        clearedCount += 1;
        cache.clear();
      },
      bumpEpoch: () => {
        epoch += 1;
      },
      abortAllPending: (reason) => {
        abortedAllReason = reason;
      },
      translateText(txt, { signal } = {}) {
        if (txt === 'Fail async translation.') {
          return Promise.reject(new Error('translate error'));
        }
        if (txt === 'Unchanged English line.') {
          return Promise.resolve('Unchanged English line.');
        }
        if (txt === 'Deferred list item.') {
          return new Promise((resolve) => {
            deferredMap.set(txt, { resolve, signal });
          });
        }
        if (txt === 'Deferred plain text.') {
          return new Promise((resolve) => {
            deferredMap.set(txt, { resolve, signal });
          });
        }
        if (txt === 'Deferred paragraph.') {
          return new Promise((resolve) => {
            deferredMap.set(txt, { resolve, signal });
          });
        }
        return Promise.resolve(`번역: ${txt}`);
      },
    };

    const triggerCalls = [];
    let scanTriggerCalls = 0;
    const triggerController = {
      processTriggerButton: (btn) => triggerCalls.push(btn),
      scanTriggerButtonsSync: () => {
        scanTriggerCalls += 1;
      },
    };

    const ignoredSet = new Set();
    const throwingIgnoreEl = doc.createElement('div');

    const translator = createAntigravityThinkingTranslator({
      targetDoc: doc,
      catalog,
      translationService,
      triggerController,
      extraExcludedSelector: '.custom-no-translate',
      isHostIgnoredElement: (el) => {
        if (el === throwingIgnoreEl) throw new Error('ignore boom');
        return ignoredSet.has(el);
      },
      getTranslateThinkingEnabled: () => translateEnabled,
      onTriggerPretranslate: () => {
        pretranslateCalls += 1;
      },
      isDisposed: () => disposed,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    // 1) tryTranslateBlockElementSync & translateBlockElement direct coverage
    const preEl = doc.createElement('pre');
    preEl.textContent = 'const a = 1;';
    assert.equal(translator.tryTranslateBlockElementSync(preEl).tagName, 'PRE');
    assert.deepEqual((await translator.translateBlockElement(preEl)).translated, true);

    const koP = doc.createElement('p');
    koP.textContent = '이미 한국어 문장입니다.';
    assert.equal(translator.tryTranslateBlockElementSync(koP).textContent, '이미 한국어 문장입니다.');
    assert.equal((await translator.translateBlockElement(koP)).translated, true);

    const ulSync = doc.createElement('ul');
    ulSync.innerHTML = '<li>Cached item one.</li><li>이미 한국어</li>';
    const ulSyncOut = translator.tryTranslateBlockElementSync(ulSync);
    assert.ok(ulSyncOut);
    assert.equal(ulSyncOut.children[0].textContent, '캐시된 항목 1.');

    const ulMiss = doc.createElement('ul');
    ulMiss.innerHTML = '<li>Cached item one.</li><li>Uncached English item.</li>';
    assert.equal(translator.tryTranslateBlockElementSync(ulMiss), null);

    // 2) processCursorEdit: ignored, throwing ignore, missing origContainer, empty snapshot, Korean-only
    const ignoredEdit = doc.createElement('div');
    ignoredSet.add(ignoredEdit);
    translator.processCursorEdit(ignoredEdit);
    translator.processCursorEdit(throwingIgnoreEl); // no child DIV -> returns cleanly

    const koOnlyEdit = doc.createElement('div');
    koOnlyEdit.className = 'cursor-edit';
    koOnlyEdit.innerHTML = '<div><p>한국어만 있는 생각 블록</p></div>';
    doc.body.appendChild(koOnlyEdit);
    const dummyBtn = doc.createElement('button');
    translator.processCursorEdit(koOnlyEdit, dummyBtn);
    assert.equal(translator.getHostState(koOnlyEdit).lastSnapshot, '한국어만 있는 생각 블록');

    // 3) Block-children mode: sync all-cached, streaming reuse, shrinking, UL async, abort mid-flight
    const blockEdit = doc.createElement('div');
    blockEdit.className = 'cursor-edit';
    blockEdit.innerHTML = '<div><p>Cached item one.</p><pre>code()</pre></div>';
    doc.body.appendChild(blockEdit);

    // All slots sync-translatable -> immediate completion without timer
    translator.processCursorEdit(blockEdit, dummyBtn);
    assert.equal(timers.size(), 0);
    assert.equal(blockEdit.getAttribute('data-agy-ko-ready'), '1');
    assert.equal(blockEdit.querySelector('.agy-ko-thought-wrap p').textContent, '캐시된 항목 1.');

    // Duplicate snapshot returns early
    translator.processCursorEdit(blockEdit, dummyBtn);

    // Update blockChildren: slot 0 stays cached/done (prevSlot Hangul + matching src),
    // slot 1 is UL with async items, slot 2 is paragraph with unchanged translation, slot 3 extra to later shrink
    blockEdit.querySelector('div').innerHTML =
      '<p>Cached item one.</p><ul><li>First list item.</li><li>Second list item.</li></ul><p>Unchanged English line.</p><p>Extra line.</p>';
    translator.processCursorEdit(blockEdit, dummyBtn);
    assert.equal(timers.size(), 1);
    await timers.flushAll();
    const wrapChildren = blockEdit.querySelector('.agy-ko-thought-wrap').children;
    assert.equal(wrapChildren.length, 4);
    assert.equal(wrapChildren[1].tagName, 'UL');
    assert.equal(wrapChildren[1].children[0].textContent, '번역: First list item.');
    // Because slot 2 returned identical text (allTranslated = false), lastSnapshot was not set
    assert.equal(translator.getHostState(blockEdit).lastSnapshot, 'Cached item one.\n\ncode()');

    // Now shrink to 2 slots and update slot 2 to reuse matching non-Hangul prevSlot or replace non-matching prevSlot
    blockEdit.querySelector('div').innerHTML = '<p>Unchanged English line.</p><p>Deferred paragraph.</p>';
    // Pre-populate wrap[0] with same data-agy-src (non-Hangul) and wrap[1] with different non-Hangul src
    const wrapEl = blockEdit.querySelector('.agy-ko-thought-wrap');
    wrapEl.children[0].textContent = 'Unchanged English line.';
    wrapEl.children[0].setAttribute('data-agy-src', 'Unchanged English line.');
    wrapEl.children[1].textContent = 'Old English';
    wrapEl.children[1].setAttribute('data-agy-src', 'Old English');

    translator.processCursorEdit(blockEdit, dummyBtn);
    assert.equal(wrapEl.children.length, 2);

    // Trigger timer -> starts Deferred paragraph async translation, then interrupt with new snapshot + throwing abort
    const prevSnapshotBeforeAbort = translator.getHostState(blockEdit).lastSnapshot;
    const flushPromise = timers.flushAll();
    await flushMicrotasks();
    const origAbort = translator.getHostState(blockEdit).abortCtrl.abort.bind(translator.getHostState(blockEdit).abortCtrl);
    translator.getHostState(blockEdit).abortCtrl.abort = () => {
      origAbort();
      throw new Error('abort throw');
    };
    blockEdit.querySelector('div').innerHTML = '<ul><li>Deferred list item.</li></ul>';
    translator.processCursorEdit(blockEdit, dummyBtn);
    assert.equal(translator.getHostState(blockEdit).pendingSnapshot, 'Deferred list item.');
    // Resolve old deferred paragraph after abort -> stale result MUST NOT leak into DOM or update lastSnapshot
    deferredMap.get('Deferred paragraph.').resolve('늦은 번역');
    await flushPromise;
    assert.equal(
      blockEdit.querySelector('.agy-ko-thought-wrap').textContent.includes('늦은 번역'),
      false,
      'aborted paragraph translation must NOT be applied to DOM'
    );
    assert.equal(
      translator.getHostState(blockEdit).lastSnapshot,
      prevSnapshotBeforeAbort,
      'aborted paragraph translation must NOT overwrite lastSnapshot'
    );
    assert.equal(
      translator.getHostState(blockEdit).pendingSnapshot,
      'Deferred list item.',
      'stale paragraph finally block must NOT clobber newer pendingSnapshot'
    );

    // Now start UL deferred item and abort mid-flight -> stale list translation MUST NOT leak into DOM or lastSnapshot
    const flushUlPromise = timers.flushAll();
    await flushMicrotasks();
    translator.getHostState(blockEdit).abortCtrl.abort();
    deferredMap.get('Deferred list item.').resolve('늦은 리스트 번역');
    await flushUlPromise;
    assert.equal(
      blockEdit.querySelector('.agy-ko-thought-wrap').textContent.includes('늦은 리스트 번역'),
      false,
      'aborted UL list translation must NOT be applied to DOM'
    );
    assert.equal(
      translator.getHostState(blockEdit).lastSnapshot,
      prevSnapshotBeforeAbort,
      'aborted UL list translation must NOT update lastSnapshot'
    );
    assert.equal(translator.getHostState(blockEdit).abortCtrl, undefined);
    assert.equal(translator.getHostState(blockEdit).pendingSnapshot, undefined);

    // 4) Plain-text container mode (blockChildren.length === 0): sync cached & async & abort
    const plainEdit = doc.createElement('div');
    plainEdit.className = 'cursor-edit';
    plainEdit.innerHTML = '<div>Cached plain text.</div>';
    doc.body.appendChild(plainEdit);
    translator.processCursorEdit(plainEdit, dummyBtn);
    assert.equal(plainEdit.querySelector('.agy-ko-thought-wrap p').textContent, '캐시된 일반 텍스트.');

    // Replace existing wrap child & trim extra wrap children on sync hit
    const plainWrap = plainEdit.querySelector('.agy-ko-thought-wrap');
    plainWrap.appendChild(doc.createElement('p'));
    translator.getHostState(plainEdit).lastSnapshot = '';
    translator.processCursorEdit(plainEdit, dummyBtn);
    assert.equal(plainWrap.children.length, 1);

    // Async plain-text translation (both empty wrap and non-empty wrap)
    const plainAsync = doc.createElement('div');
    plainAsync.className = 'cursor-edit';
    plainAsync.innerHTML = '<div>Fresh plain thought text.</div>';
    doc.body.appendChild(plainAsync);
    translator.processCursorEdit(plainAsync, dummyBtn);
    assert.equal(timers.size(), 1);
    await timers.flushAll();
    assert.equal(plainAsync.querySelector('.agy-ko-thought-wrap p').textContent, '번역: Fresh plain thought text.');

    // Async plain-text with abort mid-flight -> aborted translation MUST NOT mutate DOM or lastSnapshot
    const plainSnapBeforeAbort = translator.getHostState(plainAsync).lastSnapshot;
    assert.equal(plainSnapBeforeAbort, 'Fresh plain thought text.');
    plainAsync.querySelector('div').textContent = 'Deferred plain text.';
    plainAsync.querySelector('.agy-ko-thought-wrap').innerHTML = '';
    translator.processCursorEdit(plainAsync, dummyBtn);
    const plainFlush = timers.flushAll();
    await flushMicrotasks();
    translator.getHostState(plainAsync).abortCtrl.abort();
    deferredMap.get('Deferred plain text.').resolve('중단된 평문 번역');
    await plainFlush;
    assert.equal(
      plainAsync.querySelector('.agy-ko-thought-wrap').textContent.includes('중단된 평문 번역'),
      false,
      'aborted plain-text translation must NOT be written to DOM'
    );
    assert.equal(
      translator.getHostState(plainAsync).lastSnapshot,
      plainSnapBeforeAbort,
      'aborted plain-text translation must NOT overwrite lastSnapshot'
    );
    assert.equal(translator.getHostState(plainAsync).abortCtrl, undefined);
    assert.equal(translator.getHostState(plainAsync).pendingSnapshot, undefined);

    // 5) Disabled mode resets active thought host
    translateEnabled = false;
    translator.processCursorEdit(plainEdit, dummyBtn);
    assert.equal(plainEdit.getAttribute('data-agy-ko-ready'), null);
    assert.equal(plainEdit.querySelector('.agy-ko-thought-wrap'), null);
    translateEnabled = true;

    // 6) Side-question panels (all 3 host discovery strategies) + browser-subagent-thinking spans
    const sqContainer = doc.createElement('div');
    sqContainer.setAttribute('data-testid', 'side-question-answer');
    sqContainer.innerHTML = `
      <button aria-expanded="true"><span>Thought for 2s</span></button>
      <span id="not-a-div">skip</span>

      <button aria-expanded="true"><span>Thought for 3s</span></button>
      <div id="panel-cursor"><div class="cursor-edit"><div><p>Cached item one.</p></div></div></div>

      <button aria-expanded="true"><span>Thought for 4s</span></button>
      <div id="panel-border"><div class="border-l pl-2"><div><p>Cached item one.</p></div></div></div>

      <button aria-expanded="true"><span>Thought for 5s</span></button>
      <div id="panel-direct"><div><p>Cached item one.</p></div></div>
    `;

    const browserThinking = doc.createElement('div');
    browserThinking.setAttribute('data-testid', 'browser-subagent-thinking');
    browserThinking.innerHTML = `
      <span class="custom-no-translate">Ignored text</span>
      <span><b>Nested element</b></span>
      <span>   </span>
      <span id="bs-ko">이미 한국어</span>
      <span id="bs-static">Thought for 5s</span>
      <span id="bs-cached">Checking browser DOM...</span>
      <span id="bs-async-ok">Clicking submit button</span>
      <span id="bs-async-same">Unchanged English line.</span>
      <span id="bs-async-fail">Fail async translation.</span>
    `;

    const relativeWrap = doc.createElement('div');
    relativeWrap.className = 'relative';
    relativeWrap.innerHTML = `
      <button data-testid="thinking-collapsible-trigger"><span>Thought for 1s</span></button>
      <div class="cursor-edit"><div><p>Cached item one.</p></div></div>
    `;

    doc.body.append(sqContainer, browserThinking, relativeWrap);

    translator.scanThoughtBlocks();
    await flushMicrotasks();

    assert.ok(scanTriggerCalls >= 1);
    assert.ok(pretranslateCalls >= 1);
    assert.equal(doc.querySelector('#panel-border .border-l').getAttribute('data-agy-ko-thought-host'), '1');
    assert.equal(doc.getElementById('panel-direct').getAttribute('data-agy-ko-thought-host'), '1');
    assert.equal(doc.getElementById('bs-static').textContent, '5초 동안 생각함');
    assert.equal(doc.getElementById('bs-cached').textContent, '브라우저 DOM 확인 중...');
    assert.equal(doc.getElementById('bs-async-ok').textContent, '번역: Clicking submit button');
    assert.equal(doc.getElementById('bs-async-fail').__agyDynamicSource, undefined);

    // Second scan skips already-applied spans
    translator.scanThoughtBlocks();

    // Disable translateEnabled -> restores browser-subagent-thinking spans
    translateEnabled = false;
    translator.scanThoughtBlocks();
    assert.equal(doc.getElementById('bs-static').textContent, 'Thought for 5s');
    assert.equal(doc.getElementById('bs-async-ok').textContent, 'Clicking submit button');
    translateEnabled = true;

    // Re-apply then test retranslateVisibleThoughts(false) & retranslateVisibleThoughts(true)
    translator.scanThoughtBlocks();
    await flushMicrotasks();
    // Attach fake active abortCtrl (throwing) and timer on a cursor-edit to test cleanup inside retranslate
    const relEdit = relativeWrap.querySelector('.cursor-edit');
    translator.getHostState(relEdit).abortCtrl = {
      abort() {
        throw new Error('retranslate abort err');
      },
    };
    translator.getHostState(relEdit).streamDebounce = timers.setTimer(() => {});

    const resKeep = translator.retranslateVisibleThoughts(false);
    assert.equal(resKeep.clearedCache, false);
    assert.equal(resKeep.provider, 'google-translate');
    assert.ok(epoch >= 2);

    const resClear = translator.retranslateVisibleThoughts(true, () => {
      resetPretranslateCalls += 1;
    });
    assert.equal(resClear.clearedCache, true);
    assert.equal(resClear.cacheSize, 0);
    assert.equal(clearedCount, 1);
    assert.equal(resetPretranslateCalls, 1);

    // restoreOriginalCursorEdits aborts pending, clears active timers/abortCtrls, and restores browser spans
    translator.getHostState(relEdit).abortCtrl = {
      abort() {
        throw new Error('restore abort err');
      },
    };
    translator.getHostState(relEdit).streamDebounce = timers.setTimer(() => {});
    translator.restoreOriginalCursorEdits();
    assert.equal(abortedAllReason, 'TRANSLATE_THINKING_DISABLED');
    assert.equal(doc.getElementById('bs-static').textContent, 'Thought for 5s');
    assert.equal(relEdit.querySelector('.agy-ko-thought-wrap'), null);

    // Verify isDisposed() guard prevents queued debounce timer from translating or updating DOM
    const disposedEdit = doc.createElement('div');
    disposedEdit.className = 'cursor-edit';
    disposedEdit.innerHTML = '<div><p>Queued thought before dispose.</p></div>';
    doc.body.appendChild(disposedEdit);
    translator.processCursorEdit(disposedEdit);
    assert.ok(translator.getHostState(disposedEdit).streamDebounce, 'processCursorEdit must arm debounce timer before dispose');
    disposed = true;
    await timers.flushAll();
    assert.equal(
      disposedEdit.querySelector('.agy-ko-thought-wrap').textContent.includes('번역:'),
      false,
      'isDisposed() guard must prevent debounce callback from translating into DOM'
    );
    assert.equal(
      translator.getHostState(disposedEdit).lastSnapshot,
      undefined,
      'isDisposed() guard must not mark disposed thought as translated'
    );
    disposedEdit.remove();
  } finally {
    win.happyDOM.close();
  }
}));

test('thinking-translator: covers rapid debounce replacement, sync mid-batch abort, plain-text wrap append/trim, disposed timers, and mutated browser span', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0018', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const timers = createManualTimerHarness();
    let disposed = false;
    let activeAbortHost = null;
    let activeAbortTranslator = null;
    const deferred = new Map();
    const calledTexts = [];

    const translationService = {
      getCachedSync: () => null,
      getCacheSize: () => 0,
      getEffectiveProviderId: () => 'google-translate',
      clearCache: () => {},
      bumpEpoch: () => {},
      abortAllPending: () => {},
      translateText(txt) {
        calledTexts.push(txt);
        if (txt === 'Abort immediately on slot one.') {
          if (activeAbortHost && activeAbortTranslator && activeAbortTranslator.getHostState(activeAbortHost)?.abortCtrl) {
            activeAbortTranslator.getHostState(activeAbortHost).abortCtrl.abort();
          }
          return Promise.resolve('중단됨');
        }
        if (txt === 'Plain append target.' || txt === 'Plain trim target.' || txt === 'Mutated browser span text') {
          return new Promise((resolve) => {
            deferred.set(txt, resolve);
          });
        }
        return Promise.resolve(`번역: ${txt}`);
      },
    };

    // Null catalog & null translationService edge cases
    const bareTranslator = createAntigravityThinkingTranslator({
      targetDoc: doc,
      catalog: null,
      translationService: null,
    });
    const engP = doc.createElement('p');
    engP.textContent = 'Uncached English paragraph.';
    assert.equal(bareTranslator.tryTranslateBlockElementSync(engP), null);
    bareTranslator.processCursorEdit(null);
    bareTranslator.processCursorEdit({ children: [] }); // no closest(), no origContainer

    const emptyEdit = doc.createElement('div');
    emptyEdit.innerHTML = '<div>   </div>';
    bareTranslator.processCursorEdit(emptyEdit); // empty rawSnapshot

    const translator = createAntigravityThinkingTranslator({
      targetDoc: doc,
      catalog: null,
      translationService,
      isDisposed: () => disposed,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });

    // 1) Rapid snapshot update while __agyStreamDebounce is still pending (lines 204-207)
    const rapidEdit = doc.createElement('div');
    rapidEdit.className = 'cursor-edit';
    rapidEdit.innerHTML = '<div><p>First rapid snapshot.</p></div>';
    doc.body.appendChild(rapidEdit);
    translator.processCursorEdit(rapidEdit);
    assert.ok(translator.getHostState(rapidEdit).streamDebounce);
    rapidEdit.querySelector('div').innerHTML =
      '<p>Abort immediately on slot one.</p><p>Second slot skipped by abort.</p>';
    translator.processCursorEdit(rapidEdit);
    activeAbortHost = rapidEdit;
    activeAbortTranslator = translator;
    await timers.flushAll(); // slot 0 aborts synchronously -> slot 1 hits lines 280-282!
    activeAbortHost = null;
    activeAbortTranslator = null;
    assert.equal(
      calledTexts.includes('First rapid snapshot.'),
      false,
      'superseded rapid debounce snapshot must NOT invoke translateText'
    );
    assert.equal(
      calledTexts.includes('Second slot skipped by abort.'),
      false,
      'subsequent slot after synchronous mid-batch abort must NOT invoke translateText'
    );
    assert.equal(
      rapidEdit.querySelector('.agy-ko-thought-wrap').textContent.includes('중단됨'),
      false,
      'aborted slot 0 translation must NOT be written into DOM'
    );
    assert.equal(
      translator.getHostState(rapidEdit).lastSnapshot,
      undefined,
      'aborted batch must NOT update lastSnapshot'
    );
    assert.equal(translator.getHostState(rapidEdit).abortCtrl, undefined);
    assert.equal(translator.getHostState(rapidEdit).pendingSnapshot, undefined);

    // 2) Plain-text wrap empty at resolve time (lines 366-367) and extra children trimmed (lines 369-370)
    const plainAppendEdit = doc.createElement('div');
    plainAppendEdit.className = 'cursor-edit';
    plainAppendEdit.innerHTML = '<div>Plain append target.</div>';
    doc.body.appendChild(plainAppendEdit);
    translator.processCursorEdit(plainAppendEdit);
    const pAppendFlush = timers.flushAll();
    await flushMicrotasks();
    // Empty the wrap while in-flight so wrap.appendChild(res.node) runs
    plainAppendEdit.querySelector('.agy-ko-thought-wrap').innerHTML = '';
    deferred.get('Plain append target.')('평문 추가 완료');
    await pAppendFlush;
    assert.equal(plainAppendEdit.querySelector('.agy-ko-thought-wrap p').textContent, '평문 추가 완료');

    const plainTrimEdit = doc.createElement('div');
    plainTrimEdit.className = 'cursor-edit';
    plainTrimEdit.innerHTML = '<div>Plain trim target.</div>';
    doc.body.appendChild(plainTrimEdit);
    translator.processCursorEdit(plainTrimEdit);
    const pTrimFlush = timers.flushAll();
    await flushMicrotasks();
    // Add extra child to wrap while in-flight so while (wrap.children.length > 1) runs
    const extraWrapChild = doc.createElement('p');
    extraWrapChild.textContent = 'stale';
    plainTrimEdit.querySelector('.agy-ko-thought-wrap').appendChild(extraWrapChild);
    deferred.get('Plain trim target.')('평문 정리 완료');
    await pTrimFlush;
    assert.equal(plainTrimEdit.querySelector('.agy-ko-thought-wrap').children.length, 1);
    assert.equal(plainTrimEdit.querySelector('.agy-ko-thought-wrap p').textContent, '평문 정리 완료');

    // 3) Browser-subagent span text mutated while async translation is in-flight (lines 471-474)
    const bsWrap = doc.createElement('div');
    bsWrap.setAttribute('data-testid', 'browser-subagent-thinking');
    const bsSpan = doc.createElement('span');
    bsSpan.textContent = 'Mutated browser span text';
    bsWrap.appendChild(bsSpan);
    doc.body.appendChild(bsWrap);
    translator.scanThoughtBlocks();
    bsSpan.textContent = 'Live text changed mid-flight';
    deferred.get('Mutated browser span text')('늦은 브라우저 번역');
    await flushMicrotasks();
    assert.equal(bsSpan.textContent, 'Live text changed mid-flight');
    assert.equal(bsSpan.__agyDynamicSource, undefined);

    // 4) Timers firing after disposed === true (both block-children line 271 and plain-text line 357)
    const blockDisposed = doc.createElement('div');
    blockDisposed.className = 'cursor-edit';
    blockDisposed.innerHTML = '<div><p>Will dispose before timer.</p></div>';
    const plainDisposed = doc.createElement('div');
    plainDisposed.className = 'cursor-edit';
    plainDisposed.innerHTML = '<div>Plain will dispose before timer.</div>';
    doc.body.append(blockDisposed, plainDisposed);
    translator.processCursorEdit(blockDisposed);
    translator.processCursorEdit(plainDisposed);
    disposed = true;
    await timers.flushAll();
    assert.equal(translator.getHostState(blockDisposed)?.lastSnapshot, undefined);
    assert.equal(translator.getHostState(plainDisposed)?.lastSnapshot, undefined);
  } finally {
    win.happyDOM.close();
  }
}));

// ============================================================================
// 6. dictionaries/workbench-ui.js
// ============================================================================

test('workbench-ui: covers formatDurationKo, translateToolClause, and all workbench pattern matcher branches', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0019', () => {
  const catalog = createAntigravityDictionaryCatalog();
  const match = createWorkbenchPatternMatcher((s) => catalog.translateSync(s));

  // formatDurationKo edge cases
  assert.equal(formatDurationKo(''), '');
  assert.equal(formatDurationKo(null), null);
  assert.equal(formatDurationKo('< 1s'), '1초 미만');
  assert.equal(formatDurationKo('1wk 2days 3hr 4min 5sec'), '1주 2일 3시간 4분 5초');

  // translateToolClause — every static & numeric clause
  const toolClauseCases = [
    ['Explored', '탐색함'],
    ['Exploring', '탐색 중'],
    ['Explored files', '파일 탐색'],
    ['Explored file', '파일 탐색'],
    ['Exploring files', '파일 탐색 중'],
    ['Explored artifacts', '산출물 탐색'],
    ['Exploring artifact', '산출물 탐색 중'],
    ['Ran commands', '명령 실행'],
    ['Running command', '명령 실행 중'],
    ['Edited files', '파일 수정'],
    ['Editing file', '파일 수정 중'],
    ['Edited artifacts', '산출물 수정'],
    ['Editing artifact', '산출물 수정 중'],
    ['Created files', '파일 생성'],
    ['Creating file', '파일 생성 중'],
    ['Created artifacts', '산출물 생성'],
    ['Creating artifact', '산출물 생성 중'],
    ['Deleted files', '파일 삭제'],
    ['Deleting file', '파일 삭제 중'],
    ['Deleted artifacts', '산출물 삭제'],
    ['Deleting artifact', '산출물 삭제 중'],
    ['Read files', '파일 읽기'],
    ['Reading file', '파일 읽는 중'],
    ['Searched web', '웹 검색'],
    ['Searching web', '웹 검색'],
    ['Searched files', '파일 검색'],
    ['Searching files', '파일 검색'],
    ['Analyzed files', '파일 분석'],
    ['Analyzing files', '파일 분석'],
    ['Read 3 files', '파일 3개 읽음'],
    ['Edited 2 files', '파일 2개 수정함'],
    ['Created 1 file', '파일 1개 생성함'],
    ['Deleted 4 files', '파일 4개 삭제함'],
    ['Ran 5 commands', '명령 5개 실행함'],
    ['Explored 6 files', '파일 6개 탐색함'],
    ['Searched 7 files', '파일 7개 검색함'],
    ['Analyzed 8 files', '파일 8개 분석함'],
    ['Listed 9 directories', '항목 9개 목록 조회함'],
    ['Reading app.js', '읽는 중: app.js'],
  ];
  for (const [input, expected] of toolClauseCases) {
    assert.equal(translateToolClause(input), expected, `translateToolClause("${input}")`);
  }
  assert.equal(translateToolClause('Unknown tool phrase'), null);

  // createWorkbenchPatternMatcher — every uncovered line & branch
  const patternCases = [
    [
      'Controls whether terminal commands require your approval before running. Additional text.',
      '터미널 명령어 실행 전 사용자 승인 필요 여부를 제어합니다.\n\n참고: 이 설정 변경은 새로 보내는 메시지부터 적용되며, 진행 중인 응답에는 이전 설정값이 사용됩니다.',
    ],
    ['Yes,allow this time', '예, 이번에만 허용'],
    [
      "Once enabled, 'DailySync' will run in a project that inherits global permissions and presets, and all other non-approved commands will be auto-denied. Would you like me to execute a test run now to configure its permissions properly so it can proceed successfully?",
      "활성화하면 'DailySync' 자동화는 전역 권한 및 프리셋을 상속하는 프로젝트에서 실행되며, 승인되지 않은 다른 모든 명령은 자동 거부됩니다. 원활하게 실행될 수 있도록 지금 테스트 실행을 진행하여 권한을 설정하시겠습니까?",
    ],
    [
      "No, I'll review permissions and enable 'DailySync' in the Automations dashboard.",
      "아니요, 자동화 대시보드에서 직접 권한을 검토하고 'DailySync' 자동화를 활성화하겠습니다",
    ],
    [
      'Yes, execute a test run now to configure permissions.',
      '예, 지금 테스트 실행을 진행하여 권한을 설정합니다',
    ],
    ['No automations matching your search.', '검색과 일치하는 자동화 항목이 없습니다'],
    ['No scheduled tasks configured.', '설정된 예약 작업 항목이 없습니다.'],
    ['Add automation', '자동화 추가'],
    ['Add workspace', '작업공간 추가'],
    ['See all (12)', '모두 보기 (12개)'],
    ['2 subagents running', '서브에이전트 2개 실행 중'],
    ['3 tasks running', '작업 3개 실행 중'],
    ['Enable automation', '자동화 활성화'],
    ['Enable scheduled task', '예약 작업 활성화'],
    ['Delete automation', '자동화 삭제'],
    ['Delete scheduled task', '예약 작업 삭제'],
    ['5 tools enabled', '도구 5개 활성화됨'],
    ['2 tools disabled', '도구 2개 비활성화됨'],
    ['10 tools available', '도구 10개 사용 가능'],
    ['3 servers enabled', '서버 3개 활성화됨'],
    ['Now', '방금'],
    ['Just now', '방금'],
    ['Updated just now', '방금 업데이트됨'],
    ['Updated 5s ago', '5초 전 업데이트됨'],
    ['Updated 3m ago', '3분 전 업데이트됨'],
    ['Updated 2h ago', '2시간 전 업데이트됨'],
    ['Updated 1d ago', '1일 전 업데이트됨'],
    ['Version 3.2.6', '버전 3.2.6'],
    ['5s', '5초'],
    ['10m', '10분'],
    ['2h', '2시간'],
    ['3d', '3일'],
    ['1w', '1주'],
    ['5s ago', '5초 전'],
    ['10m ago', '10분 전'],
    ['2h ago', '2시간 전'],
    ['3d ago', '3일 전'],
    ['1w ago', '1주 전'],
    ['2mo ago', '2개월 전'],
    ['4 files changed', '파일 4개 변경됨'],
    ['Load older messages, showing 20 of 100', '이전 메시지 불러오기 (100개 중 20개 표시)'],
    ['Queued messages (3)', '대기 중인 메시지 (3개)'],
    ['4 comments', '댓글 4개'],
    ['Exited with code 0', '종료 코드 0'],
    ['2 subagents/tasks running, 1 blocked', '서브에이전트/작업 2개 실행 중, 1개 차단됨'],
    ['2 subagents running, 1 blocked', '서브에이전트 2개 실행 중, 1개 차단됨'],
    ['3 tasks running, 1 blocked', '작업 3개 실행 중, 1개 차단됨'],
    ['4 subagents/tasks running', '서브에이전트/작업 4개 실행 중'],
    ['2 subagents blocked', '서브에이전트 2개 차단됨'],
    ['1 blocked', '1개 차단됨'],
    ['Using browser · Thinking (5s)...', '브라우저 사용 중 · 생각하는 중 (5초)…'],
    ['Thinking (12s)...', '생각하는 중 (12초)…'],
    ['Turn 2 of 5', '전체 5개 중 2번째 턴'],
    ['Turns 1-3', '1-3번째 턴'],
    ['Turn 4', '4번째 턴'],
    ['6 turns', '6개 턴'],
    ['Cron trigger #7', '크론 트리거 #7'],
    ['Starting 2 subagents', '서브에이전트 2개 시작 중'],
    ['Started 3 subagents', '서브에이전트 3개 시작됨'],
    ['(4 subagents)', '(서브에이전트 4개)'],
    ['5 subagents', '서브에이전트 5개'],
    ['Model unavailable, retrying in 10s (attempt 2/5)', '모델 응답 지연, 10초 후 재시도 중 (2/5차 시도)'],
    ['Model unavailable, retrying in 10s', '모델 응답 지연, 10초 후 재시도 중'],
    ['Model unavailable, retrying (attempt 2/5)', '모델 응답 지연, 재시도 중 (2/5차 시도)'],
    ['Checkpoint #1 (Steps 1-4) (Intent Only)', '체크포인트 #1 (단계 1-4) (의도만 요약)'],
    ['Checkpoint #2 (Steps 1-4)', '체크포인트 #2 (단계 1-4)'],
    ['Checkpoint #3 (Intent Only)', '체크포인트 #3 (의도만 요약)'],
    ['Checkpoint #4', '체크포인트 #4'],
    ['Waiting for command completion (up to 30 seconds)', '명령 완료 대기 중 (최대 30초)'],
    ['3 chunks', '청크 3개'],
    ['Chunk 2', '청크 2'],
    ['4 text resources', '텍스트 리소스 4개'],
    ['2 images', '이미지 2개'],
    ['8 results', '결과 8개'],
    ['Show 5 more', '5개 더 보기'],
    ['Generation Steps (6)', '생성 단계 (6개)'],
    ['(3 steps)', '(3단계)'],
    ['2 questions', '질문 2개'],
    ['This project overrides your global permission settings.', '이 프로젝트는 전역 권한 설정보다 우선 적용됩니다.'],
    ['This workspace overrides your global permission settings.', '이 작업공간은 전역 권한 설정보다 우선 적용됩니다.'],
    ['This conversation overrides your global permission settings.', '이 대화는 전역 권한 설정보다 우선 적용됩니다.'],
    ['Conversation #42', '대화 #42'],
    ['Explored 2 files, Ran 1 command', '파일 2개 탐색함, 명령 1개 실행함'],
  ];

  for (const [input, expected] of patternCases) {
    assert.equal(match(input), expected, `match("${input}")`);
  }

  // Edge cases for matchBulletTail & splitLastBullet & normalizeHorizontalSpaces
  assert.equal(match(''), null);
  assert.equal(match('Using browser'), null);
  assert.equal(match('Using browser foo'), null);
  assert.equal(match('Using browser ·   '), null);
  assert.equal(match('foo ·   '), null);
}));
