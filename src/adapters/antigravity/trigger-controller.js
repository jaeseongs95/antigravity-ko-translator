'use strict';

const { CSS_DISPLAY } = require('../../core/enums');

/**
 * Pure DOM Trigger Controller for Antigravity Thinking & Tool Collapsible Buttons.
 *
 * Strictly read-only with respect to host framework internals:
 * - ZERO React/Angular internal framework inspection.
 * - Never overwrites `origSpan.textContent` (preserves host React child text nodes).
 */

function extractTriggerSpanRawText(origSpan) {
  if (!origSpan) return '';
  const hasChildElements = origSpan.children ? origSpan.children.length > 0 : true;
  if (hasChildElements && typeof origSpan.querySelector === 'function' && origSpan.querySelector('[data-slot-out]')) {
    const clone = origSpan.cloneNode(true);
    if (typeof clone.querySelectorAll === 'function') {
      clone.querySelectorAll('[data-slot-out]').forEach((el) => el.remove());
    }
    return String(clone.textContent || '').trim();
  }
  return String(origSpan.textContent || '').trim();
}

function isElementInLatestTurn(btn, doc, followingMask, cachedLatestTurnEl = undefined, cachedUserBubbles = null) {
  if (!btn || !doc) return false;
  const latestTurnEl =
    cachedLatestTurnEl !== undefined
      ? cachedLatestTurnEl
      : typeof doc.querySelector === 'function'
        ? doc.querySelector('[data-turn-content="latest"]')
        : null;
  if (latestTurnEl && typeof latestTurnEl.contains === 'function') {
    return Boolean(latestTurnEl.contains(btn));
  }
  const mask =
    typeof followingMask === 'number'
      ? followingMask
      : followingMask && typeof followingMask.DOCUMENT_POSITION_FOLLOWING === 'number'
        ? followingMask.DOCUMENT_POSITION_FOLLOWING
        : 0;
  if (typeof btn.compareDocumentPosition === 'function' && mask > 0) {
    const userBubbles =
      Array.isArray(cachedUserBubbles)
        ? cachedUserBubbles
        : typeof doc.querySelectorAll === 'function'
          ? doc.querySelectorAll('[data-testid="user-message-bubble"]')
          : null;
    if (!userBubbles) return false;
    for (const ub of userBubbles) {
      if (ub && Math.floor(btn.compareDocumentPosition(ub) / mask) % 2 === 1) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function findDirectTriggerSpans(btn) {
  let origSpan = null;
  let koSpan = null;
  const children = btn.children;
  if (children && typeof children.length === 'number') {
    for (const ch of Array.from(children)) {
      if (!ch || ch.tagName !== 'SPAN') continue;
      const isKo = Boolean(ch.classList && ch.classList.contains('agy-ko-trigger-label'));
      if (isKo) {
        if (!koSpan) koSpan = ch;
      } else if (!origSpan) {
        origSpan = ch;
      }
      if (origSpan && koSpan) break;
    }
    if (origSpan || koSpan) return { origSpan, koSpan };
  }
  for (const s of Array.from(btn.querySelectorAll(':scope > span'))) {
    const isKo = Boolean(s.classList && s.classList.contains('agy-ko-trigger-label'));
    if (isKo) {
      if (!koSpan) koSpan = s;
    } else if (!origSpan) {
      origSpan = s;
    }
  }
  return { origSpan, koSpan };
}

const BASE_TRIGGER_NO_TRANSLATE_SELECTOR =
  '[data-addon-host-ignore], [data-addon-host-owner], [data-addon-host-slot], [data-addon-host-no-translate], [data-agy-no-translate="true"], [translate="no"]';

function buildTriggerNoTranslateSelector(extraSelector, doc) {
  if (typeof extraSelector !== 'string' || !extraSelector.trim()) return BASE_TRIGGER_NO_TRANSLATE_SELECTOR;
  if (doc && typeof doc.querySelector === 'function') {
    try {
      doc.querySelector(extraSelector.trim());
      return `${BASE_TRIGGER_NO_TRANSLATE_SELECTOR}, ${extraSelector.trim()}`;
    } catch {
      return BASE_TRIGGER_NO_TRANSLATE_SELECTOR;
    }
  }
  return `${BASE_TRIGGER_NO_TRANSLATE_SELECTOR}, ${extraSelector.trim()}`;
}

/**
 * Creates the React-safe Thinking trigger button controller that localizes sibling labels without mutating React text spans.
 *
 * @param {Record<string, unknown>} options
 * @returns {Record<string, Function>}
 */
function createAntigravityTriggerController({
  targetDoc,
  targetWin,
  catalog,
  extraExcludedSelector = null,
  isHostIgnoredElement = null,
  addManagedListener = null,
  getShowThinkingEnabled = () => true,
  isDisposed = () => false,
} = {}) {
  const doc = targetDoc || (typeof document !== 'undefined' ? document : null);
  const documentPositionFollowingMask = 4;
  const noTranslateSelector = buildTriggerNoTranslateSelector(extraExcludedSelector, doc);
  let clickListenerAttached = false;
  let detachClickListener = null;

  function isInsideNoTranslateSubtree(el) {
    if (!el) return false;
    if (typeof isHostIgnoredElement === 'function') {
      try {
        if (isHostIgnoredElement(el)) return true;
      } catch {
        // Fail-closed: if the host ignore guard throws, skip mutating this trigger.
        return true;
      }
    }
    if (typeof el.closest !== 'function') return false;
    return Boolean(el.closest(noTranslateSelector));
  }

  function translateSync(raw) {
    return catalog && typeof catalog.translateSync === 'function' ? catalog.translateSync(raw) : null;
  }

  function syncShowThinkingDomAttribute() {
    if (!doc || !doc.documentElement) return;
    const show = Boolean(getShowThinkingEnabled());
    if (show) {
      doc.documentElement.removeAttribute('data-agy-hide-thinking');
    } else {
      doc.documentElement.setAttribute('data-agy-hide-thinking', '1');
    }
  }

  const origLabelTextBySpan = new WeakMap();
  const lastRawTextByKoSpan = new WeakMap();
  const autoExpandedBtns = new WeakSet();
  const programmaticClickBtns = new WeakSet();
  const userCollapsedBtns = new WeakSet();

  function processTriggerButton(btn) {
    if (!btn || !doc || typeof btn.querySelectorAll !== 'function') return;
    if (isInsideNoTranslateSubtree(btn)) return;
    const { origSpan, koSpan: existingKoSpan } = findDirectTriggerSpans(btn);
    if (!origSpan) return;

    const liveText = extractTriggerSpanRawText(origSpan);
    const cachedOrig = origLabelTextBySpan.get(origSpan) || origSpan.__agyOrigLabelText || '';
    const rawText = liveText || String(cachedOrig).trim();
    if (!rawText) return;

    const expectedKoClass = (origSpan.className ? `${origSpan.className} ` : '') + 'agy-ko-trigger-label';
    if (
      existingKoSpan &&
      lastRawTextByKoSpan.get(existingKoSpan) === rawText &&
      existingKoSpan.className === expectedKoClass &&
      origSpan.getAttribute('data-agy-orig-label') === '1' &&
      (!origSpan.style || origSpan.style.display === CSS_DISPLAY.NONE)
    ) {
      return;
    }

    const koText = translateSync(rawText);
    if (!koText) return;

    origLabelTextBySpan.set(origSpan, rawText);
    if (origSpan.getAttribute('data-agy-orig-label') !== '1') {
      origSpan.setAttribute('data-agy-orig-label', '1');
    }
    if (origSpan.style && origSpan.style.display !== CSS_DISPLAY.NONE) {
      origSpan.style.display = CSS_DISPLAY.NONE;
    }

    let koSpan = existingKoSpan;
    if (!koSpan) {
      koSpan = doc.createElement('span');
      koSpan.className = expectedKoClass;
      if (typeof origSpan.insertAdjacentElement === 'function') {
        origSpan.insertAdjacentElement('afterend', koSpan);
      } else if (origSpan.parentNode) {
        origSpan.parentNode.insertBefore(koSpan, origSpan.nextSibling);
      }
    } else if (koSpan.className !== expectedKoClass) {
      koSpan.className = expectedKoClass;
    }

    if (lastRawTextByKoSpan.get(koSpan) !== rawText) {
      lastRawTextByKoSpan.set(koSpan, rawText);
      koSpan.textContent = koText;
    }
  }

  function expandIfNeeded(btn) {
    if (!btn || btn.getAttribute('aria-expanded') !== 'false' || userCollapsedBtns.has(btn) || btn.__agyUserCollapsed) {
      return false;
    }
    autoExpandedBtns.add(btn);
    btn.setAttribute('data-agy-auto-expanded', '1');
    programmaticClickBtns.add(btn);
    try {
      btn.click();
    } finally {
      programmaticClickBtns.delete(btn);
    }
    return true;
  }

  function collapseIfNeeded(btn) {
    if (!btn || btn.getAttribute('aria-expanded') !== 'true') {
      return false;
    }
    autoExpandedBtns.delete(btn);
    btn.removeAttribute('data-agy-auto-expanded');
    programmaticClickBtns.add(btn);
    try {
      btn.click();
    } finally {
      programmaticClickBtns.delete(btn);
    }
    return true;
  }

  function onTriggerClickCapture(e) {
    if (isDisposed() || !e || !e.target || typeof e.target.closest !== 'function') return;
    const btn = e.target.closest(
      'button[data-testid="thinking-collapsible-trigger"], button[data-testid="worked-for-collapsible"], button[data-testid="tool-group-collapsible"]'
    );
    if (!btn || programmaticClickBtns.has(btn) || btn.__agyProgrammaticClick || e.isTrusted === false) return;
    const expandedBefore = btn.getAttribute('aria-expanded');
    if (expandedBefore === 'true') {
      userCollapsedBtns.add(btn);
      btn.removeAttribute('data-agy-auto-expanded');
    } else if (expandedBefore === 'false') {
      userCollapsedBtns.delete(btn);
    }
  }

  function attachListeners() {
    if (!doc || clickListenerAttached || typeof doc.addEventListener !== 'function') return;
    if (typeof addManagedListener === 'function') {
      let managedUnsub = null;
      try {
        managedUnsub = addManagedListener(doc, 'click', onTriggerClickCapture, true);
      } catch {
        managedUnsub = null;
      }
      if (typeof managedUnsub === 'function') {
        detachClickListener = managedUnsub;
        clickListenerAttached = true;
        return;
      }
    }
    doc.addEventListener('click', onTriggerClickCapture, true);
    detachClickListener = () => {
      if (typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('click', onTriggerClickCapture, true);
      }
    };
    clickListenerAttached = true;
  }

  function detachListeners() {
    if (!clickListenerAttached) return;
    const cleanup = detachClickListener;
    detachClickListener = null;
    clickListenerAttached = false;
    if (typeof cleanup === 'function') {
      try {
        cleanup();
      } catch {
        // Fallback: remove direct listener if managed teardown threw on a torn-down document.
        if (doc && typeof doc.removeEventListener === 'function') {
          doc.removeEventListener('click', onTriggerClickCapture, true);
        }
      }
    }
  }

  function scanTriggerButtonsSync(forceCollapse = false) {
    if (isDisposed() || !doc || typeof doc.querySelectorAll !== 'function') return;
    syncShowThinkingDomAttribute();
    const showThinking = Boolean(getShowThinkingEnabled());

    const staticTriggerBtns = doc.querySelectorAll(
      'button[data-testid="worked-for-collapsible"], ' +
        'button[data-testid="tool-group-collapsible"], ' +
        '[data-testid="side-question-answer"] button[aria-expanded]'
    );
    for (const staticBtn of Array.from(staticTriggerBtns)) {
      processTriggerButton(staticBtn);
    }

    const thinkingBtns = Array.from(doc.querySelectorAll('button[data-testid="thinking-collapsible-trigger"]'));
    let activeLatestThinkingBtn = null;
    if (thinkingBtns.length > 0) {
      const latestTurnEl =
        typeof doc.querySelector === 'function' ? doc.querySelector('[data-turn-content="latest"]') : null;
      const userBubbles = latestTurnEl ? null : Array.from(doc.querySelectorAll('[data-testid="user-message-bubble"]'));
      for (const candidateBtn of thinkingBtns.slice().reverse()) {
        if (isElementInLatestTurn(candidateBtn, doc, documentPositionFollowingMask, latestTurnEl, userBubbles)) {
          activeLatestThinkingBtn = candidateBtn;
          break;
        }
      }
    }
    for (const btn of thinkingBtns) {
      processTriggerButton(btn);
      const isActiveLatestSegment = btn === activeLatestThinkingBtn;
      if (showThinking && !forceCollapse) {
        if (isActiveLatestSegment && btn.getAttribute('aria-expanded') === 'false' && !userCollapsedBtns.has(btn) && !btn.__agyUserCollapsed) {
          expandIfNeeded(btn);
        }
      } else if (!showThinking && btn.getAttribute('aria-expanded') === 'true') {
        collapseIfNeeded(btn);
      }
    }
  }

  function restoreTriggerButtons() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    doc.querySelectorAll('.agy-ko-trigger-label').forEach((el) => {
      lastRawTextByKoSpan.delete(el);
      el.remove();
    });
    doc.querySelectorAll('[data-agy-orig-label]').forEach((el) => {
      el.removeAttribute('data-agy-orig-label');
      if (el.style) el.style.display = '';
      origLabelTextBySpan.delete(el);
    });
    doc.querySelectorAll('[data-agy-auto-expanded]').forEach((el) => {
      el.removeAttribute('data-agy-auto-expanded');
      autoExpandedBtns.delete(el);
    });
    if (doc.documentElement) {
      doc.documentElement.removeAttribute('data-agy-hide-thinking');
    }
  }

  return {
    extractTriggerSpanRawText,
    syncShowThinkingDomAttribute,
    processTriggerButton,
    scanTriggerButtonsSync,
    attachListeners,
    detachListeners,
    restoreTriggerButtons,
  };
}

module.exports = Object.freeze({
  extractTriggerSpanRawText,
  createAntigravityTriggerController,
});
