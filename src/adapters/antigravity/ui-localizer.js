'use strict';

const { createFrozenMembershipSet } = require('../../core/enums');
const { isAlreadyKoreanOrNonEnglish } = require('../../core/text-tokenizer');

// Use 100% standard CSS selectors only (avoid non-standard attribute-name wildcards).
const BASE_EXCLUDED_SELECTOR =
  'style, script, code, pre, kbd, samp, var, svg, math, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], ' +
  '.monaco-editor, .xterm, .cm-editor, .cm-content, .cm-line, .shiki, .code-block, .code-line, .line-content, .token, ' +
  '[class*="language-"], ' +
  '[data-line-number], [data-line], [data-line-start], [data-line-end], [data-start-line], [data-end-line], ' +
  '[data-diff-type], [data-diff-line], [data-file-uri], [data-active-file-uri], ' +
  '[data-current-line], [data-current-start-line], [data-current-end-line], ' +
  '[data-uri], [data-symbol-name], [data-variable-name], [data-repo-slug], [data-quotable-inline], [data-quotable], ' +
  '[data-testid="code-viewer"], [data-testid="diff-viewer"], [data-testid="file-viewer"], ' +
  '[data-testid="terminal-output"], [data-testid="command-output"], [data-testid="lsp-hover"], ' +
  '[data-addon-host-ignore], [data-addon-host-owner], [data-addon-host-slot], [data-addon-host-no-translate], [data-agy-no-translate="true"], [translate="no"], ' +
  '.agy-ko-settings-root, #agy-ko-translator-modal, .agy-ko-thought-wrap, ' +
  '[data-testid="model-selector-trigger"], [data-testid="permissions-preset-selector"], [data-testid="permissions-selector-trigger"], ' +
  'button[data-testid="thinking-collapsible-trigger"], button[data-testid="worked-for-collapsible"], button[data-testid="tool-group-collapsible"], ' +
  '[data-testid="side-question-answer"] button[aria-expanded], ' +
  '[data-testid="planner-response-text"], [data-testid="user-message-bubble"], ' +
  '[data-testid="side-question-followup-user"], [data-testid="browser-subagent-thinking"], ' +
  '.cursor-edit, [data-agy-ko-thought-host="1"]';

const TEXT_EXCLUDED_SELECTOR = 'textarea, ' + BASE_EXCLUDED_SELECTOR;

const STATIC_UI_SUBTREE_PRUNE_SELECTOR = TEXT_EXCLUDED_SELECTOR;

const ALLOWED_LOCALIZED_ATTRS = createFrozenMembershipSet(['placeholder', 'title', 'aria-label']);
const EXCLUDED_CODE_DATA_ATTR_PREFIX_REGEX =
  /^data-(?:line-|quotable|diff-|code-|token-|syntax-|file-path|file-uri|symbol-|lsp-)/i;
const ALWAYS_PRUNED_TAG_NAMES = createFrozenMembershipSet([
  'STYLE',
  'SCRIPT',
  'CODE',
  'PRE',
  'KBD',
  'SAMP',
  'VAR',
  'SVG',
  'MATH',
  'TEXTAREA',
]);

function hasExcludedCodeDataAttrPrefix(el, rootBoundary = null) {
  let cur = el;
  while (cur && cur.nodeType === 1) {
    const attrs = cur.attributes;
    if (attrs && typeof attrs.length === 'number') {
      for (let i = 0; i < attrs.length; i++) {
        const attrName = attrs[i] && attrs[i].name;
        if (
          attrName &&
          attrName.length >= 9 &&
          (attrName.charCodeAt(0) === 100 || attrName.charCodeAt(0) === 68) &&
          EXCLUDED_CODE_DATA_ATTR_PREFIX_REGEX.test(attrName)
        ) {
          return true;
        }
      }
    }
    if (cur === rootBoundary) break;
    cur = cur.parentElement;
  }
  return false;
}

function getLocalizedAttr(el, attr) {
  switch (attr) {
    case 'placeholder':
      return el.getAttribute('placeholder');
    case 'title':
      return el.getAttribute('title');
    case 'aria-label':
      return el.getAttribute('aria-label');
    default:
      return null;
  }
}

function setLocalizedAttr(el, attr, value) {
  switch (attr) {
    case 'placeholder':
      el.setAttribute('placeholder', value);
      break;
    case 'title':
      el.setAttribute('title', value);
      break;
    case 'aria-label':
      el.setAttribute('aria-label', value);
      break;
    default:
      break;
  }
}

const LOCALIZED_ATTR_NAMES = Object.freeze(['placeholder', 'title', 'aria-label']);

function isExcludedByFontMonoInheritance(el) {
  if (!el || typeof el.closest !== 'function') return false;
  const monoEl = el.closest('.font-mono');
  if (!monoEl) return false;
  const sansEl = el.closest('.font-sans');
  if (sansEl) {
    if (typeof sansEl.closest === 'function') {
      if (sansEl.closest('.font-mono') === monoEl) return false;
    } else if (isElementWithinAnchor(sansEl, monoEl) || (typeof monoEl.contains === 'function' && monoEl.contains(sansEl))) {
      return false;
    }
  }
  return true;
}

function isElementWithinAnchor(el, anchor) {
  if (!el || !anchor) return false;
  let cur = el;
  while (cur) {
    if (cur === anchor) return true;
    cur = cur.parentElement;
  }
  return false;
}

function mergeExcludedSelector(baseSelector, extraSelector, doc) {
  if (typeof extraSelector !== 'string' || !extraSelector.trim()) return baseSelector;
  const candidate = `${baseSelector}, ${extraSelector.trim()}`;
  if (doc && typeof doc.querySelector === 'function') {
    try {
      doc.querySelector(extraSelector.trim());
      return candidate;
    } catch {
      return baseSelector;
    }
  }
  return candidate;
}

/**
 * Creates the non-destructive static workbench UI localizer excluding code, diffs, editors, and host-ignored subtrees.
 *
 * @param {Record<string, unknown>} options
 * @returns {Record<string, Function>}
 */
function createAntigravityUiLocalizer({
  targetDoc,
  catalog,
  translationService = null,
  extraExcludedSelector = null,
  isHostIgnoredElement = null,
  queryAnchor = null,
  isDisposed = () => false,
} = {}) {
  const doc = targetDoc || (typeof document !== 'undefined' ? document : null);
  const effectiveBaseExcludedSelector = mergeExcludedSelector(BASE_EXCLUDED_SELECTOR, extraExcludedSelector, doc);
  const effectiveTextExcludedSelector = `textarea, ${effectiveBaseExcludedSelector}`;
  const effectiveSubtreePruneSelector = effectiveTextExcludedSelector;
  const hasCustomExtraSelector = effectiveBaseExcludedSelector !== BASE_EXCLUDED_SELECTOR;
  const originalAttrMapByElement = new WeakMap();
  const appliedAttrMapByElement = new WeakMap();
  const dynamicStateByElement = new WeakMap();
  const textNodeStateByNode = new WeakMap();

  function isIgnoredByHost(el) {
    if (typeof isHostIgnoredElement !== 'function' || !el) return false;
    try {
      return Boolean(isHostIgnoredElement(el));
    } catch {
      // Fail-closed: if the host ignore guard throws, skip mutating the element.
      return true;
    }
  }

  function translateSync(raw) {
    return catalog && typeof catalog.translateSync === 'function' ? catalog.translateSync(raw) : null;
  }

  function resolveActiveComposerAnchor() {
    if (typeof queryAnchor !== 'function') return null;
    try {
      return queryAnchor('active-composer') || null;
    } catch {
      return null;
    }
  }

  function isExcludedByContextRules(el, forAttributes, composerAnchor = null) {
    if (!forAttributes && typeof el.closest === 'function') {
      const monoEl = el.closest('.font-mono');
      if (monoEl) {
        const sansEl = el.closest('.font-sans');
        const overriddenBySans =
          sansEl &&
          (typeof sansEl.closest === 'function'
            ? sansEl.closest('.font-mono') === monoEl
            : isElementWithinAnchor(sansEl, monoEl));
        if (!overriddenBySans) {
          return true;
        }
      }
    }

    if (!forAttributes && el.closest('[data-testid="side-question-question"]')) {
      const txt = String(el.textContent || '').trim();
      if (
        el.tagName === 'SPAN' &&
        (txt === 'Side Question' ||
          txt === 'Side Question:' ||
          txt === '사이드 질문' ||
          txt === '사이드 질문:' ||
          txt === 'Help' ||
          txt === 'Help:' ||
          txt === '도움말' ||
          txt === '도움말:')
      ) {
        return false;
      }
      return true;
    }

    if (!forAttributes && el.closest('[data-testid="side-question-answer"]')) {
      if (
        el.closest(
          '[data-testid="side-question-tool-status"], [data-testid="side-question-waiting-status"], [data-testid="side-question-followup-thinking"]'
        )
      ) {
        return false;
      }
      const txt = String(el.textContent || '').trim();
      if (txt === 'Thinking...' || txt === '생각하는 중...') {
        return false;
      }
      return true;
    }

    // Preserve Lexical sibling <p> placeholder & queued-messages-card static labels.
    let inActiveComposer = Boolean(el.closest('[data-testid="agent-input-box"]'));
    if (!inActiveComposer && composerAnchor && isElementWithinAnchor(el, composerAnchor)) {
      inActiveComposer = true;
    }
    if (inActiveComposer) {
      const inQueuedCard = el.closest('[data-testid="queued-messages-card"]');
      if (inQueuedCard) {
        if (!forAttributes && el.classList && el.classList.contains('line-clamp-2')) {
          const txt = String(el.textContent || '').trim();
          if (
            txt !== 'Empty message' &&
            txt !== '빈 메시지' &&
            !/^\d+\s+comments?$/i.test(txt) &&
            !/^댓글\s+\d+개$/.test(txt)
          ) {
            return true;
          }
        }
        return false;
      }
      if (!forAttributes) {
        const txt = String(el.textContent || '').trim();
        if (
          el.tagName === 'P' &&
          !el.closest('[contenteditable="true"]') &&
          (txt.startsWith('Ask anything') ||
            txt.startsWith('Message subagent') ||
            txt.startsWith('무엇이든 물어보세요') ||
            txt.startsWith('서브에이전트에게 메시지 보내기'))
        ) {
          return false;
        }
        return true;
      }
    }

    let testId = typeof el.getAttribute === 'function' ? el.getAttribute('data-testid') : '';
    let closestTestIdEl = testId ? el : null;
    if (!testId) {
      closestTestIdEl = el.closest('[data-testid]');
      testId = closestTestIdEl && typeof closestTestIdEl.getAttribute === 'function'
        ? closestTestIdEl.getAttribute('data-testid') || ''
        : '';
    }

    if (testId === 'conversation-row-sidebar' || testId === 'conversation-row-history') {
      if (forAttributes && el.tagName === 'BUTTON') return false;
      if (!forAttributes && el.closest('[data-screenshot-volatile="true"]')) return false;
      return true;
    }
    if (testId === 'breadcrumb-segment') {
      return true;
    }
    if (testId === 'project-header') {
      const headerEl = closestTestIdEl || el.closest('[data-testid="project-header"]');
      const projLabel =
        (headerEl && typeof headerEl.getAttribute === 'function' && headerEl.getAttribute('data-project-label')) ||
        String(el.textContent || '').trim();
      const trimmedLabel = String(projLabel || '').trim();
      if (
        trimmedLabel === 'CLI Project' ||
        trimmedLabel === 'CLI 프로젝트' ||
        trimmedLabel === 'No Project' ||
        trimmedLabel === '프로젝트 없음' ||
        trimmedLabel === 'Not in Project' ||
        trimmedLabel === '프로젝트 미지정' ||
        trimmedLabel === 'Outside of Project' ||
        trimmedLabel === '프로젝트 외부' ||
        trimmedLabel === 'Untitled project' ||
        trimmedLabel === '이름 없는 프로젝트'
      ) {
        return false;
      }
      return true;
    }

    return false;
  }

  function isExcludedFromStaticUiLocalization(el, forAttributes = false, rootBoundary = null, composerAnchor = null) {
    if (!el || typeof el.closest !== 'function') return true;
    if (el.isContentEditable === true) return true;
    const selector = forAttributes ? effectiveBaseExcludedSelector : effectiveTextExcludedSelector;
    if (el.closest(selector)) {
      return true;
    }
    if (hasExcludedCodeDataAttrPrefix(el, rootBoundary)) {
      return true;
    }
    if (isExcludedByContextRules(el, forAttributes, composerAnchor)) {
      return true;
    }
    return isIgnoredByHost(el);
  }

  function localizeAttributesInRoot(rootNode, composerAnchor = undefined) {
    if (!rootNode || typeof rootNode.querySelectorAll !== 'function') return;
    const activeAnchor = composerAnchor === undefined ? resolveActiveComposerAnchor() : composerAnchor;
    const activeDoc = (rootNode && rootNode.ownerDocument) || doc;
    const els = rootNode.querySelectorAll('input[placeholder], textarea[placeholder], [title], [aria-label]');
    for (const el of els) {
      if ((activeDoc && el === activeDoc.activeElement) || el.isContentEditable === true) continue;
      const appliedMap = appliedAttrMapByElement.get(el) || null;
      let pendingPairs = null;
      for (const attr of LOCALIZED_ATTR_NAMES) {
        const val = getLocalizedAttr(el, attr);
        if (!val) continue;
        const trimmed = val.trim();
        if (!trimmed) continue;
        if (appliedMap && appliedMap.get(attr) === trimmed) continue;
        const ko = translateSync(trimmed);
        if (ko && ko !== trimmed) {
          if (!pendingPairs) pendingPairs = [];
          pendingPairs.push({ attr, val, trimmed, ko });
        }
      }
      if (!pendingPairs) continue;
      if (isExcludedFromStaticUiLocalization(el, true, rootNode, activeAnchor)) continue;

      let origMap = originalAttrMapByElement.get(el) || null;
      let origDirty = false;
      let nextAppliedMap = appliedMap;
      for (const entry of pendingPairs) {
        if (!ALLOWED_LOCALIZED_ATTRS.has(entry.attr)) continue;
        if (!origMap) {
          origMap = new Map();
          originalAttrMapByElement.set(el, origMap);
        }
        if (!nextAppliedMap) {
          nextAppliedMap = new Map();
          appliedAttrMapByElement.set(el, nextAppliedMap);
        }
        if (!origMap.has(entry.attr) || nextAppliedMap.get(entry.attr) !== entry.trimmed) {
          origMap.set(entry.attr, entry.val);
          origDirty = true;
        }
        nextAppliedMap.set(entry.attr, entry.ko);
        setLocalizedAttr(el, entry.attr, entry.ko);
      }
      if (origDirty && origMap) {
        el.setAttribute('data-agy-orig-attr', '1');
      }
    }
  }

  function localizeQuestionAndPermissionWidgets(rootNode, composerAnchor = undefined) {
    if (!rootNode || typeof rootNode.querySelectorAll !== 'function') return;
    const activeAnchor = composerAnchor === undefined ? resolveActiveComposerAnchor() : composerAnchor;
    const targets = rootNode.querySelectorAll(
      '[data-testid="ask-question-header-text"] p, ' +
        '[data-testid="ask-question-header-text"] span, ' +
        '[data-testid="ask-question-option-text"] p, ' +
        '[data-testid="ask-question-option-text"] span, ' +
        '[data-testid="ask-question-option-hover-card"] p, ' +
        '[data-testid="ask-question-option-hover-card"] span, ' +
        'p.text-xs.text-secondary-foreground.leading-relaxed'
    );
    for (const el of targets) {
      if (el.children && el.children.length > 0 && el.querySelector('p, div, ul, ol')) continue;
      if (isExcludedFromStaticUiLocalization(el, false, rootNode, activeAnchor)) continue;
      const raw = String(el.textContent || '').trim();
      if (!raw) continue;
      const syncKo = translateSync(raw);
      if (syncKo && syncKo !== raw) {
        if (el.childNodes && el.childNodes.length === 1 && el.firstChild.nodeType === 3) {
          const tn = el.firstChild;
          const prevState = textNodeStateByNode.get(tn);
          const origVal = prevState && prevState.applied === raw && prevState.orig !== undefined ? prevState.orig : '' + (tn.nodeValue || '');
          textNodeStateByNode.set(tn, { orig: origVal, applied: syncKo });
          tn.nodeValue = '' + syncKo;
        }
        continue;
      }
      const dynState = dynamicStateByElement.get(el);
      if (
        translationService &&
        typeof translationService.translateText === 'function' &&
        !isAlreadyKoreanOrNonEnglish(raw) &&
        el.childNodes &&
        el.childNodes.length === 1 &&
        el.firstChild.nodeType === 3 &&
        (!dynState || (dynState.source !== raw && !dynState.translating))
      ) {
        const activeState = { source: raw, translating: true };
        dynamicStateByElement.set(el, activeState);
        translationService
          .translateText(raw)
          .then((ko) => {
            const cur = dynamicStateByElement.get(el);
            const wasTranslating = Boolean(cur && cur.translating);
            if (cur) cur.translating = false;
            if (isDisposed() || !wasTranslating || !ko || ko === raw || el.isConnected === false) {
              if (cur && cur.source === raw) dynamicStateByElement.delete(el);
              return;
            }
            if (
              String(el.textContent || '').trim() !== raw ||
              !el.childNodes ||
              el.childNodes.length !== 1 ||
              el.firstChild.nodeType !== 3
            ) {
              if (cur && cur.source === raw) dynamicStateByElement.delete(el);
              return;
            }
            const tn = el.firstChild;
            const prevState = textNodeStateByNode.get(tn);
            const origVal = prevState && prevState.orig !== undefined ? prevState.orig : '' + (tn.nodeValue || '');
            textNodeStateByNode.set(tn, { orig: origVal, applied: ko });
            tn.nodeValue = '' + ko;
          })
          .catch(() => {
            const cur = dynamicStateByElement.get(el);
            if (cur) {
              cur.translating = false;
              if (cur.source === raw) dynamicStateByElement.delete(el);
            }
          });
      }
    }
  }

  function localizeStaticUiInRoot(rootNode, observer = null) {
    const activeDoc = (rootNode && rootNode.ownerDocument) || doc;
    if (!rootNode || !activeDoc || typeof activeDoc.createTreeWalker !== 'function') return;
    if (
      rootNode.nodeType === 1 &&
      (isIgnoredByHost(rootNode) ||
        rootNode.isContentEditable === true ||
        (typeof rootNode.getAttribute === 'function' &&
          (rootNode.getAttribute('data-agy-no-translate') === 'true' ||
            rootNode.getAttribute('translate') === 'no' ||
            rootNode.hasAttribute('data-addon-host-ignore') ||
            rootNode.hasAttribute('data-addon-host-owner') ||
            rootNode.hasAttribute('data-addon-host-slot') ||
            rootNode.hasAttribute('data-addon-host-no-translate'))) ||
        (typeof rootNode.matches === 'function' && rootNode.matches(effectiveBaseExcludedSelector)))
    ) {
      return;
    }

    const composerAnchor = resolveActiveComposerAnchor();
    localizeAttributesInRoot(rootNode, composerAnchor);

    const rootAncestorTextExcluded =
      rootNode.nodeType === 1 &&
      ((typeof rootNode.closest === 'function' && Boolean(rootNode.closest(effectiveTextExcludedSelector))) ||
        hasExcludedCodeDataAttrPrefix(rootNode, null));

    if (!rootAncestorTextExcluded) {
      const prunedPassedElements = new Set();
      if (rootNode.nodeType === 1) {
        prunedPassedElements.add(rootNode);
      }
      const parentExcludedCache = new Map();

      const walker = activeDoc.createTreeWalker(rootNode, 5, {
        acceptNode(node) {
          if (!node) return 2;
          if (node.nodeType === 1) {
            if (node !== rootNode) {
              const upperTagName = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
              if (upperTagName && ALWAYS_PRUNED_TAG_NAMES.has(upperTagName)) {
                return 2;
              }
              if (isIgnoredByHost(node) || node.isContentEditable === true) {
                return 2;
              }
              const attrs = node.attributes;
              const hasAttrs = !attrs || typeof attrs.length !== 'number' || attrs.length > 0;
              if ((hasAttrs || hasCustomExtraSelector) && typeof node.matches === 'function' && node.matches(effectiveSubtreePruneSelector)) {
                return 2;
              }
              if (hasAttrs && hasExcludedCodeDataAttrPrefix(node, node)) {
                return 2;
              }
              prunedPassedElements.add(node);
            }
            return 3;
          }
          return 1;
        },
      });

      const isParentExcludedFast = (parentEl) => {
        const cached = parentExcludedCache.get(parentEl);
        if (cached !== undefined) return cached;
        let excluded;
        if (prunedPassedElements.has(parentEl)) {
          excluded = typeof parentEl.closest !== 'function' ? true : isExcludedByContextRules(parentEl, false, composerAnchor);
        } else {
          excluded = isExcludedFromStaticUiLocalization(parentEl, false, rootNode, composerAnchor);
        }
        parentExcludedCache.set(parentEl, excluded);
        return excluded;
      };

      let textNode;
      while ((textNode = walker.nextNode())) {
        if (textNode.nodeType && textNode.nodeType !== 3) continue;
        const raw = typeof textNode.nodeValue === 'string' ? '' + textNode.nodeValue : '';
        if (!raw) continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;

        const tnState = textNodeStateByNode.get(textNode);
        const hasOrigNew = Boolean(tnState && tnState.orig && tnState.orig.trim() === 'New');
        if (
          !hasOrigNew &&
          tnState &&
          tnState.applied === trimmed &&
          !(trimmed.startsWith('(권장) ') && /[A-Za-z]/.test(trimmed[5] || ''))
        ) {
          continue;
        }

        const parentEl = textNode.parentElement;
        if (!parentEl) continue;
        if (
          (typeof parentEl.getAttribute === 'function' && parentEl.getAttribute('data-agy-orig-label') === '1') ||
          (parentEl.classList && parentEl.classList.contains('agy-ko-trigger-label'))
        ) {
          continue;
        }

        const newBtn = hasOrigNew || trimmed === 'New' ? parentEl.closest('button') : null;
        const btnText = newBtn ? String(newBtn.textContent || '').trim() : '';
        const isStandaloneNewBtn =
          Boolean(newBtn) &&
          !newBtn.closest('[role="menu"], [role="listbox"], [role="menuitem"]') &&
          (btnText === 'New' || btnText === '새로 만들기');

        if (hasOrigNew) {
          if (isParentExcludedFast(parentEl)) continue;
          if (!isStandaloneNewBtn) {
            textNode.nodeValue = '' + tnState.orig;
            textNodeStateByNode.delete(textNode);
            continue;
          }
          if (tnState.applied === trimmed) continue;
        }

        let syncKo = null;
        if (trimmed === 'New') {
          if (isParentExcludedFast(parentEl)) continue;
          syncKo = isStandaloneNewBtn ? '새로 만들기' : null;
        } else if (
          trimmed === 'Type' &&
          textNode.nextSibling &&
          textNode.nextSibling.nodeType === 1 &&
          (textNode.nextSibling.tagName === 'KBD' || textNode.nextSibling.tagName === 'CODE')
        ) {
          if (isParentExcludedFast(parentEl)) continue;
          // Contextual "Type <kbd>/<code>" -> "채팅창에" (never "유형").
          syncKo = '채팅창에';
        } else {
          const candidateKo = translateSync(trimmed);
          if (!candidateKo || candidateKo === trimmed) continue;
          if (isParentExcludedFast(parentEl)) continue;
          syncKo = candidateKo;
        }

        if (syncKo && syncKo !== trimmed) {
          const leading = raw.slice(0, raw.length - raw.trimStart().length);
          const trailing = raw.slice(raw.trimEnd().length);
          const nextVal = leading + syncKo + trailing;
          // Always update stored original when React replaced the text node in-place with new source text.
          const nextOrig = tnState && tnState.orig && tnState.applied === trimmed ? tnState.orig : raw;
          textNodeStateByNode.set(textNode, { orig: nextOrig, applied: syncKo });
          textNode.nodeValue = '' + nextVal;
        }
      }
    }

    localizeQuestionAndPermissionWidgets(rootNode, composerAnchor);
    if (observer && typeof observer.takeRecords === 'function') {
      observer.takeRecords();
    }
  }

  function restoreAllMutatedNodes() {
    if (!doc || !doc.body) return;
    try {
      const rootBody = doc.body;
      dynamicStateByElement.delete(rootBody);
      if (typeof doc.createTreeWalker === 'function') {
        const restoreWalker = doc.createTreeWalker(rootBody, 5);
        let rn;
        while ((rn = restoreWalker.nextNode())) {
          if (rn.nodeType === 1) {
            dynamicStateByElement.delete(rn);
            continue;
          }
          const rnState = textNodeStateByNode.get(rn);
          if (rnState && rnState.orig !== undefined) {
            const parentEl = rn.parentElement;
            rn.nodeValue = '' + rnState.orig;
            textNodeStateByNode.delete(rn);
            if (parentEl) {
              dynamicStateByElement.delete(parentEl);
            }
          }
        }
      }
      if (typeof doc.querySelectorAll === 'function') {
        doc.querySelectorAll('[data-agy-orig-attr]').forEach((el) => {
          try {
            const origMap = originalAttrMapByElement.get(el);
            if (!origMap || isIgnoredByHost(el)) return;
            for (const [k, v] of origMap.entries()) {
              if (ALLOWED_LOCALIZED_ATTRS.has(k) && typeof v === 'string') {
                setLocalizedAttr(el, k, v);
              }
            }
            originalAttrMapByElement.delete(el);
            appliedAttrMapByElement.delete(el);
            el.removeAttribute('data-agy-orig-attr');
          } catch {
            // Detached or read-only element during best-effort attribute restore.
          }
        });
      }
    } catch {
      // Best-effort full DOM restore during teardown.
    }
  }

  function getAppliedText(textNode) {
    const st = textNode ? textNodeStateByNode.get(textNode) : null;
    return st && typeof st.applied === 'string' ? st.applied : undefined;
  }

  return {
    isExcludedFromStaticUiLocalization,
    localizeAttributesInRoot,
    localizeQuestionAndPermissionWidgets,
    localizeStaticUiInRoot,
    restoreAllMutatedNodes,
    getAppliedText,
  };
}

module.exports = Object.freeze({
  BASE_EXCLUDED_SELECTOR,
  TEXT_EXCLUDED_SELECTOR,
  STATIC_UI_SUBTREE_PRUNE_SELECTOR,
  EXCLUDED_CODE_DATA_ATTR_PREFIX_REGEX,
  hasExcludedCodeDataAttrPrefix,
  isExcludedByFontMonoInheritance,
  createAntigravityUiLocalizer,
});
