'use strict';

const {
  isAlreadyKoreanOrNonEnglish,
  isInvalidCachedOrTranslatedText,
} = require('../../core/text-tokenizer');
const domTokenizer = require('./dom-tokenizer');

const BASE_NO_TRANSLATE_SELECTOR =
  '[data-addon-host-ignore], [data-addon-host-owner], [data-addon-host-slot], [data-addon-host-no-translate], [data-agy-no-translate="true"], [translate="no"]';

function buildEffectiveNoTranslateSelector(extraSelector, doc) {
  if (typeof extraSelector !== 'string' || !extraSelector.trim()) return BASE_NO_TRANSLATE_SELECTOR;
  if (doc && typeof doc.querySelector === 'function') {
    try {
      doc.querySelector(extraSelector.trim());
      return `${BASE_NO_TRANSLATE_SELECTOR}, ${extraSelector.trim()}`;
    } catch {
      return BASE_NO_TRANSLATE_SELECTOR;
    }
  }
  return `${BASE_NO_TRANSLATE_SELECTOR}, ${extraSelector.trim()}`;
}

/**
 * Creates the read-only Thinking block overlay translator preserving protected code spans and inline DOM nodes.
 *
 * @param {Record<string, unknown>} options
 * @returns {Record<string, Function>}
 */
function createAntigravityThinkingTranslator({
  targetDoc,
  catalog,
  translationService,
  triggerController,
  extraExcludedSelector = null,
  isHostIgnoredElement = null,
  getTranslateThinkingEnabled = () => true,
  onTriggerPretranslate = null,
  isDisposed = () => false,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const doc = targetDoc || (typeof document !== 'undefined' ? document : null);
  const noTranslateSelector = buildEffectiveNoTranslateSelector(extraExcludedSelector, doc);
  const slotJobsByHost = new WeakMap();
  const hostStateByEl = new WeakMap();
  const slotTranslatedByEl = new WeakMap();
  const dynamicStateByEl = new WeakMap();
  const textNodeStateByNode = new WeakMap();

  function getOrCreateHostState(el) {
    let st = hostStateByEl.get(el);
    if (!st) {
      st = {
        abortCtrl: undefined,
        streamDebounce: undefined,
        lastSnapshot: undefined,
        pendingSnapshot: undefined,
        noEnglishSnapshot: undefined,
      };
      hostStateByEl.set(el, st);
    }
    return st;
  }

  function getHostState(el) {
    if (!el) return null;
    return hostStateByEl.get(el) || null;
  }

  function abortControllerSafely(ctrl) {
    if (!ctrl || typeof ctrl.abort !== 'function') return false;
    if (ctrl.signal && ctrl.signal.aborted) return true;
    try {
      ctrl.abort();
      return true;
    } catch (err) {
      return Boolean(err && err.name === 'AbortError');
    }
  }

  function clearHostSlotJobs(el) {
    const jobs = el ? slotJobsByHost.get(el) : null;
    if (jobs) {
      for (const job of jobs.values()) {
        if (job && job.ctrl) {
          abortControllerSafely(job.ctrl);
        }
      }
      jobs.clear();
    }
  }

  function computeStreamingDebounceMs(hadPrevWrapChildren) {
    return hadPrevWrapChildren ? 150 : 50;
  }

  function areAllWrapSlotsTranslated(wrap, expectedCount) {
    if (!wrap || !wrap.children || wrap.children.length !== expectedCount) return false;
    for (let i = 0; i < wrap.children.length; i++) {
      if (slotTranslatedByEl.get(wrap.children[i]) !== true) return false;
    }
    return true;
  }

  function translateStaticSync(raw) {
    return catalog && typeof catalog.translateSync === 'function' ? catalog.translateSync(raw) : null;
  }

  function tryTranslateLeafBlockSync({ el: origEl }) {
    if (!origEl) return null;
    if (domTokenizer.isWholeProtectedCodeBlock(origEl)) {
      return origEl.cloneNode(true);
    }
    const { tokenizedText, savedNodes, skipTranslation } = domTokenizer.tokenizeBlockElement(origEl);
    if (skipTranslation || !tokenizedText || isAlreadyKoreanOrNonEnglish(tokenizedText)) {
      return origEl.cloneNode(true);
    }
    const cached = translationService ? translationService.getCachedSync(tokenizedText) : null;
    if (cached !== null && !isInvalidCachedOrTranslatedText(cached, tokenizedText)) {
      return domTokenizer.buildTranslatedBlockElement(origEl, savedNodes, cached);
    }
    return null;
  }

  function tryTranslateBlockElementSync(elOrOpts) {
    const origEl =
      elOrOpts && typeof elOrOpts === 'object' && 'el' in elOrOpts && elOrOpts.nodeType === undefined
        ? elOrOpts.el
        : elOrOpts;
    if (!origEl) return null;
    if (domTokenizer.isWholeProtectedCodeBlock(origEl)) {
      return origEl.cloneNode(true);
    }
    if (origEl.tagName === 'UL' || origEl.tagName === 'OL') {
      const rawItems = origEl.querySelectorAll(':scope > li');
      const syncItems = [];
      for (let i = 0; i < rawItems.length; i += 1) {
        const sLi = blockSyncOps.tryTranslateLeafBlockSync({ el: rawItems[i] });
        if (!sLi) return null;
        syncItems.push(sLi);
      }
      const listClone = origEl.cloneNode(false);
      for (let i = 0; i < syncItems.length; i += 1) {
        listClone.appendChild(syncItems[i]);
      }
      return listClone;
    }
    return blockSyncOps.tryTranslateLeafBlockSync({ el: origEl });
  }

  const blockSyncOps = {
    tryTranslateLeafBlockSync,
    tryTranslateBlockElementSync,
    translateBlockElement,
  };

  async function translateBlockElement(elOrOpts, maybeSignal = null) {
    const isOpts = Boolean(elOrOpts && typeof elOrOpts === 'object' && 'el' in elOrOpts && elOrOpts.nodeType === undefined);
    const origEl = isOpts ? elOrOpts.el : elOrOpts;
    const signal = isOpts ? elOrOpts.signal || null : maybeSignal;
    if (domTokenizer.isWholeProtectedCodeBlock(origEl)) {
      return { node: origEl.cloneNode(true), translated: true };
    }
    const { tokenizedText, savedNodes, skipTranslation } = domTokenizer.tokenizeBlockElement(origEl);
    if (skipTranslation || !tokenizedText || isAlreadyKoreanOrNonEnglish(tokenizedText)) {
      return { node: origEl.cloneNode(true), translated: true };
    }
    const translatedText = await translationService.translateText(tokenizedText, { signal });
    const isTranslated =
      translatedText !== tokenizedText && !isInvalidCachedOrTranslatedText(translatedText, tokenizedText);
    return {
      node: domTokenizer.buildTranslatedBlockElement(origEl, savedNodes, translatedText),
      translated: isTranslated,
    };
  }

  function resetThoughtHost(el) {
    if (!el) return;
    clearHostSlotJobs(el);
    const st = hostStateByEl.get(el);
    if (st) {
      const abortCtrl = st.abortCtrl;
      if (abortCtrl) {
        st.abortCtrl = undefined;
        abortControllerSafely(abortCtrl);
      }
      const debounceId = st.streamDebounce;
      if (debounceId) {
        st.streamDebounce = undefined;
        clearTimer(debounceId);
      }
      st.lastSnapshot = undefined;
      st.pendingSnapshot = undefined;
      st.noEnglishSnapshot = undefined;
    }
    const wrap = el.querySelector && el.querySelector(':scope > .agy-ko-thought-wrap');
    if (wrap) wrap.remove();
    if (typeof el.removeAttribute === 'function') {
      el.removeAttribute('data-agy-ko-ready');
    }
  }

  function restoreOriginalCursorEdits() {
    if (translationService && typeof translationService.abortAllPending === 'function') {
      translationService.abortAllPending('TRANSLATE_THINKING_DISABLED');
    }
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    for (const el of Array.from(doc.querySelectorAll('.cursor-edit'))) {
      resetThoughtHost(el);
    }
    for (const el of Array.from(doc.querySelectorAll('[data-agy-ko-thought-host="1"]'))) {
      resetThoughtHost(el);
    }
    for (const el of Array.from(doc.querySelectorAll('[data-testid="browser-subagent-thinking"] span'))) {
      dynamicStateByEl.delete(el);
      if (el.firstChild) {
        const tnState = textNodeStateByNode.get(el.firstChild);
        if (tnState && tnState.orig !== undefined) {
          el.firstChild.nodeValue = '' + tnState.orig;
          textNodeStateByNode.delete(el.firstChild);
        }
      }
    }
  }

  function matchesNoTranslateSelector(el) {
    return Boolean(el && typeof el.closest === 'function' && el.closest(noTranslateSelector));
  }

  function isIgnoredByHostApi(el) {
    if (!el || typeof isHostIgnoredElement !== 'function') return false;
    try {
      return Boolean(isHostIgnoredElement(el));
    } catch {
      // Fail-closed: if the host ignore predicate throws, do not mutate the element.
      return true;
    }
  }

  function processCursorEdit(cursorEdit, triggerBtn = null, { triggerAlreadyScanned = false } = {}) {
    if (!cursorEdit || !doc) return;
    if (matchesNoTranslateSelector(cursorEdit) || isIgnoredByHostApi(cursorEdit)) return;
    if (!getTranslateThinkingEnabled()) {
      if (
        cursorEdit.getAttribute('data-agy-ko-ready') === '1' ||
        (cursorEdit.querySelector && cursorEdit.querySelector(':scope > .agy-ko-thought-wrap'))
      ) {
        resetThoughtHost(cursorEdit);
      }
      if (!triggerAlreadyScanned && triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
      return;
    }

    let origContainer = null;
    const hostChildren = cursorEdit.children || [];
    for (let i = 0; i < hostChildren.length; i++) {
      const ch = hostChildren[i];
      if (ch && ch.tagName === 'DIV' && (!ch.classList || !ch.classList.contains('agy-ko-thought-wrap'))) {
        origContainer = ch;
        break;
      }
    }
    if (!origContainer) return;

    const blockChildren = [];
    const snapshotParts = [];
    const containerChildren = origContainer.children || [];
    for (let i = 0; i < containerChildren.length; i++) {
      const el = containerChildren[i];
      if (!el || el.tagName === 'STYLE' || el.tagName === 'SCRIPT') continue;
      blockChildren.push(el);
      const part = String(el.textContent || '').trim();
      if (part) snapshotParts.push(part);
    }

    const rawSnapshot = '' + (
      blockChildren.length > 0 ? snapshotParts.join('\n\n') : String(origContainer.textContent || '').trim()
    ).trim();
    if (!rawSnapshot) return;

    // Fast path: skip expensive language/code-block detection when the snapshot is unchanged.
    const hostState = getOrCreateHostState(cursorEdit);
    if (
      (hostState.lastSnapshot === rawSnapshot &&
        (cursorEdit.getAttribute('data-agy-ko-ready') === '1' ||
          hostState.noEnglishSnapshot === rawSnapshot)) ||
      hostState.pendingSnapshot === rawSnapshot
    ) {
      if (!triggerAlreadyScanned && triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
      return;
    }

    const hasEnglishBlock =
      blockChildren.length > 0
        ? blockChildren.some((ch) => !domTokenizer.isWholeProtectedCodeBlock(ch) && !isAlreadyKoreanOrNonEnglish(ch.textContent || ''))
        : !domTokenizer.isWholeProtectedCodeBlock(origContainer) && !isAlreadyKoreanOrNonEnglish(rawSnapshot);

    if (!hasEnglishBlock) {
      resetThoughtHost(cursorEdit);
      hostState.lastSnapshot = rawSnapshot;
      hostState.noEnglishSnapshot = rawSnapshot;
      if (triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
      return;
    }
    hostState.noEnglishSnapshot = undefined;

    if (hostState.streamDebounce) {
      clearTimer(hostState.streamDebounce);
      hostState.streamDebounce = undefined;
    }

    let wrap = cursorEdit.querySelector(':scope > .agy-ko-thought-wrap');
    if (!wrap) {
      wrap = doc.createElement('div');
      wrap.className = (origContainer.className ? origContainer.className + ' ' : '') + 'agy-ko-thought-wrap';
      cursorEdit.appendChild(wrap);
    }

    const prevWrapChildren = Array.from(wrap.children || []);
    const debounceMs = computeStreamingDebounceMs(prevWrapChildren.length > 0);

    if (blockChildren.length > 0) {
      const prevJobs = slotJobsByHost.get(cursorEdit) || null;
      const slots = blockChildren.map((ch, idx) => {
        const chSrc = String(ch.textContent || '').trim();
        const slotKey = `${idx}\u0000${chSrc}`;
        const prevSlot = prevWrapChildren[idx];
        if (
          prevSlot &&
          prevSlot.getAttribute('data-agy-src') === chSrc &&
          (/[가-힣]/.test(prevSlot.textContent || '') || domTokenizer.isWholeProtectedCodeBlock(ch))
        ) {
          slotTranslatedByEl.set(prevSlot, true);
          return { orig: ch, slot: prevSlot, alreadyDone: true, alreadyInflight: false, src: chSrc, slotKey };
        }
        const syncNode = blockSyncOps.tryTranslateBlockElementSync({ el: ch });
        if (syncNode) {
          syncNode.setAttribute('data-agy-src', chSrc);
          slotTranslatedByEl.set(syncNode, true);
          if (!prevSlot) {
            wrap.appendChild(syncNode);
          } else if (prevSlot !== syncNode) {
            wrap.replaceChild(syncNode, prevSlot);
          }
          return { orig: ch, slot: syncNode, alreadyDone: true, alreadyInflight: false, src: chSrc, slotKey };
        }
        const existingJob = prevJobs && prevJobs.get(slotKey);
        if (existingJob && !existingJob.ctrl.signal.aborted && prevSlot && prevSlot.parentNode === wrap) {
          existingJob.slot = prevSlot;
          slotTranslatedByEl.set(prevSlot, false);
          return { orig: ch, slot: prevSlot, alreadyDone: false, alreadyInflight: true, src: chSrc, slotKey };
        }
        if (prevSlot && /[가-힣]/.test(prevSlot.textContent || '')) {
          slotTranslatedByEl.set(prevSlot, false);
          return { orig: ch, slot: prevSlot, alreadyDone: false, alreadyInflight: false, src: chSrc, slotKey };
        }
        if (prevSlot && prevSlot.getAttribute('data-agy-src') === chSrc) {
          slotTranslatedByEl.set(prevSlot, false);
          return { orig: ch, slot: prevSlot, alreadyDone: false, alreadyInflight: false, src: chSrc, slotKey };
        }
        const initialNode = ch.cloneNode(true);
        initialNode.setAttribute('data-agy-src', chSrc);
        slotTranslatedByEl.set(initialNode, false);
        if (!prevSlot) {
          wrap.appendChild(initialNode);
        } else {
          wrap.replaceChild(initialNode, prevSlot);
        }
        return { orig: ch, slot: initialNode, alreadyDone: false, alreadyInflight: false, src: chSrc, slotKey };
      });

      while (wrap.children.length > slots.length) {
        wrap.lastElementChild.remove();
      }
      cursorEdit.setAttribute('data-agy-ko-ready', '1');
      if (triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);

      const survivingKeys = new Set();
      for (const s of slots) {
        if (s.alreadyInflight) survivingKeys.add(s.slotKey);
      }

      if (survivingKeys.size === 0) {
        if (hostState.abortCtrl) {
          abortControllerSafely(hostState.abortCtrl);
          hostState.abortCtrl = undefined;
        }
        clearHostSlotJobs(cursorEdit);
      } else if (prevJobs) {
        for (const [key, job] of Array.from(prevJobs.entries())) {
          if (!survivingKeys.has(key)) {
            abortControllerSafely(job.ctrl);
            prevJobs.delete(key);
          }
        }
      }

      const pendingSlots = slots.filter((s) => !s.alreadyDone && !s.alreadyInflight);
      if (pendingSlots.length === 0) {
        if (survivingKeys.size === 0) {
          hostState.lastSnapshot = rawSnapshot;
          hostState.pendingSnapshot = undefined;
        } else {
          hostState.pendingSnapshot = rawSnapshot;
        }
        return;
      }

      hostState.pendingSnapshot = rawSnapshot;
      hostState.streamDebounce = setTimer(async () => {
        hostState.streamDebounce = undefined;
        if (isDisposed() || hostState.pendingSnapshot !== rawSnapshot) return;

        let jobs = slotJobsByHost.get(cursorEdit);
        if (!jobs) {
          jobs = new Map();
          slotJobsByHost.set(cursorEdit, jobs);
        }
        let hostAbortCtrl = hostState.abortCtrl;
        if (!hostAbortCtrl || (hostAbortCtrl.signal && hostAbortCtrl.signal.aborted)) {
          hostAbortCtrl = new AbortController();
          const trackedJobs = jobs;
          hostAbortCtrl.signal.addEventListener(
            'abort',
            () => {
              for (const activeJob of trackedJobs.values()) {
                abortControllerSafely(activeJob.ctrl);
              }
            },
            { once: true }
          );
          hostState.abortCtrl = hostAbortCtrl;
        }

        try {
          await Promise.all(
            pendingSlots.map(async ({ orig, slot, src, slotKey }) => {
              if (hostAbortCtrl.signal.aborted || hostState.pendingSnapshot !== rawSnapshot) {
                return;
              }
              const slotCtrl = new AbortController();
              const job = { ctrl: slotCtrl, slot, src };
              jobs.set(slotKey, job);
              try {
                if (orig.tagName === 'UL' || orig.tagName === 'OL') {
                  const listClone = orig.cloneNode(false);
                  const rawLiList = orig.querySelectorAll(':scope > li');
                  const itemPromises = [];
                  for (let i = 0; i < rawLiList.length; i += 1) {
                    itemPromises.push(blockSyncOps.translateBlockElement({ el: rawLiList[i], signal: slotCtrl.signal }));
                  }
                  const itemResults = await Promise.all(itemPromises);
                  if (isDisposed() || slotCtrl.signal.aborted || hostAbortCtrl.signal.aborted) {
                    return;
                  }
                  let listTranslated = true;
                  for (const itemRes of itemResults) {
                    if (!itemRes.translated) listTranslated = false;
                    listClone.appendChild(itemRes.node);
                  }
                  listClone.setAttribute('data-agy-src', src);
                  slotTranslatedByEl.set(listClone, listTranslated);
                  if (job.slot.parentNode === wrap) wrap.replaceChild(listClone, job.slot);
                } else {
                  const res = await blockSyncOps.translateBlockElement({ el: orig, signal: slotCtrl.signal });
                  if (isDisposed() || slotCtrl.signal.aborted || hostAbortCtrl.signal.aborted) {
                    return;
                  }
                  res.node.setAttribute('data-agy-src', src);
                  slotTranslatedByEl.set(res.node, Boolean(res.translated));
                  if (job.slot.parentNode === wrap) wrap.replaceChild(res.node, job.slot);
                }
              } finally {
                if (jobs.get(slotKey) === job) {
                  jobs.delete(slotKey);
                }
              }
            })
          );

          if (
            !isDisposed() &&
            !hostAbortCtrl.signal.aborted &&
            jobs.size === 0 &&
            !hostState.streamDebounce &&
            hostState.pendingSnapshot
          ) {
            const completedSnap = hostState.pendingSnapshot;
            hostState.pendingSnapshot = undefined;
            if (areAllWrapSlotsTranslated(wrap, wrap.children.length) && wrap.children.length > 0) {
              hostState.lastSnapshot = '' + completedSnap;
            }
            cursorEdit.setAttribute('data-agy-ko-ready', '1');
            if (triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
          }
        } finally {
          if (jobs.size === 0) {
            if (slotJobsByHost.get(cursorEdit) === jobs) {
              slotJobsByHost.delete(cursorEdit);
            }
            if (hostState.abortCtrl === hostAbortCtrl) {
              hostState.abortCtrl = undefined;
            }
          }
          if (
            (hostAbortCtrl.signal.aborted || jobs.size === 0) &&
            hostState.pendingSnapshot === rawSnapshot &&
            hostState.lastSnapshot !== rawSnapshot
          ) {
            hostState.pendingSnapshot = undefined;
          }
        }
      }, debounceMs);
    } else {
      if (hostState.abortCtrl) {
        abortControllerSafely(hostState.abortCtrl);
        hostState.abortCtrl = undefined;
      }
      clearHostSlotJobs(cursorEdit);

      const p = doc.createElement('p');
      p.textContent = rawSnapshot;
      const syncNode = blockSyncOps.tryTranslateBlockElementSync({ el: p });
      if (syncNode) {
        if (wrap.firstElementChild) {
          wrap.replaceChild(syncNode, wrap.firstElementChild);
        } else {
          wrap.appendChild(syncNode);
        }
        while (wrap.children.length > 1) {
          wrap.lastElementChild.remove();
        }
        cursorEdit.setAttribute('data-agy-ko-ready', '1');
        hostState.lastSnapshot = rawSnapshot;
        hostState.pendingSnapshot = undefined;
        if (triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
        return;
      }

      if (wrap.children.length === 0) {
        wrap.appendChild(p.cloneNode(true));
      }
      cursorEdit.setAttribute('data-agy-ko-ready', '1');
      hostState.pendingSnapshot = rawSnapshot;

      hostState.streamDebounce = setTimer(async () => {
        hostState.streamDebounce = undefined;
        if (isDisposed() || hostState.pendingSnapshot !== rawSnapshot) return;
        const abortCtrl = new AbortController();
        hostState.abortCtrl = abortCtrl;
        try {
          const res = await blockSyncOps.translateBlockElement({ el: p, signal: abortCtrl.signal });
          if (abortCtrl.signal.aborted || hostState.pendingSnapshot !== rawSnapshot) return;
          if (wrap.firstElementChild) {
            wrap.replaceChild(res.node, wrap.firstElementChild);
          } else {
            wrap.appendChild(res.node);
          }
          while (wrap.children.length > 1) {
            wrap.lastElementChild.remove();
          }
          hostState.pendingSnapshot = undefined;
          if (res.translated) {
            hostState.lastSnapshot = rawSnapshot;
          }
          cursorEdit.setAttribute('data-agy-ko-ready', '1');
          if (triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
        } finally {
          if (hostState.abortCtrl === abortCtrl) {
            hostState.abortCtrl = undefined;
          }
          if (hostState.pendingSnapshot === rawSnapshot && hostState.lastSnapshot !== rawSnapshot) {
            hostState.pendingSnapshot = undefined;
          }
        }
      }, debounceMs);
    }
  }

  function scanSideQuestionAndBrowserSubagentThoughts() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    const sqBtns = doc.querySelectorAll('[data-testid="side-question-answer"] button[aria-expanded]');
    for (const btn of sqBtns) {
      if (triggerController) triggerController.processTriggerButton(btn);
      const panel = btn.nextElementSibling;
      if (!panel || panel.tagName !== 'DIV') continue;
      let hostEl = panel.querySelector ? panel.querySelector('.cursor-edit') : null;
      if (!hostEl && typeof panel.querySelectorAll === 'function') {
        hostEl = Array.from(panel.querySelectorAll('div')).find(
          (d) =>
            String(d.className || '').includes('border-l') &&
            Array.from(d.children || []).some(
              (c) => c.tagName === 'DIV' && (!c.classList || !c.classList.contains('agy-ko-thought-wrap'))
            )
        );
      }
      if (
        !hostEl &&
        Array.from(panel.children || []).some(
          (c) => c.tagName === 'DIV' && (!c.classList || !c.classList.contains('agy-ko-thought-wrap'))
        )
      ) {
        hostEl = panel;
      }
      if (hostEl) {
        if (!hostEl.classList || !hostEl.classList.contains('cursor-edit')) {
          if (typeof hostEl.setAttribute === 'function') {
            hostEl.setAttribute('data-agy-ko-thought-host', '1');
          }
        }
        processCursorEdit(hostEl, btn);
      }
    }

    const browserThoughtSpans = doc.querySelectorAll('[data-testid="browser-subagent-thinking"] span');
    const translateEnabled = Boolean(getTranslateThinkingEnabled());
    for (let i = 0; i < browserThoughtSpans.length; i += 1) {
      const el = browserThoughtSpans[i];
      if (matchesNoTranslateSelector(el)) continue;
      if (isIgnoredByHostApi(browserThoughtSpans[i])) continue;
      if (!el.childNodes || el.childNodes.length !== 1 || el.firstChild.nodeType !== 3) continue;
      const tn = el.firstChild;
      if (!translateEnabled) {
        dynamicStateByEl.delete(el);
        const tnState = textNodeStateByNode.get(tn);
        if (tnState && tnState.orig !== undefined) {
          tn.nodeValue = '' + tnState.orig;
          textNodeStateByNode.delete(tn);
        }
        continue;
      }
      const liveVal = '' + (tn.nodeValue || '');
      const trimmed = liveVal.trim();
      if (!trimmed) continue;
      const prevTnState = textNodeStateByNode.get(tn);
      if (prevTnState && prevTnState.applied && trimmed === prevTnState.applied) continue;
      textNodeStateByNode.set(tn, { orig: liveVal, applied: undefined });
      if (isAlreadyKoreanOrNonEnglish(trimmed)) continue;

      const syncKo = translateStaticSync(trimmed);
      if (syncKo && syncKo !== trimmed) {
        textNodeStateByNode.set(tn, { orig: liveVal, applied: syncKo });
        tn.nodeValue = '' + syncKo;
        continue;
      }
      const cached = translationService ? translationService.getCachedSync(trimmed) : null;
      if (cached !== null) {
        textNodeStateByNode.set(tn, { orig: liveVal, applied: cached });
        tn.nodeValue = '' + cached;
        continue;
      }
      const dynState = dynamicStateByEl.get(el);
      if (translationService && (!dynState || (dynState.source !== trimmed && !dynState.translating))) {
        dynamicStateByEl.set(el, { source: trimmed, translating: true });
        translationService
          .translateText(trimmed)
          .then((ko) => {
            const cur = dynamicStateByEl.get(el);
            const wasTranslating = Boolean(cur && cur.translating);
            if (cur) cur.translating = false;
            if (isDisposed() || !wasTranslating || !ko || ko === trimmed || el.isConnected === false) {
              if (cur && cur.source === trimmed) dynamicStateByEl.delete(el);
              return;
            }
            if (!el.firstChild || el.firstChild.nodeType !== 3 || String(el.firstChild.nodeValue || '').trim() !== trimmed) {
              if (cur && cur.source === trimmed) dynamicStateByEl.delete(el);
              return;
            }
            textNodeStateByNode.set(el.firstChild, { orig: '' + (el.firstChild.nodeValue || ''), applied: ko });
            el.firstChild.nodeValue = '' + ko;
          })
          .catch(() => {
            const cur = dynamicStateByEl.get(el);
            if (cur) {
              cur.translating = false;
              if (cur.source === trimmed) dynamicStateByEl.delete(el);
            }
          });
      }
    }
  }

  function scanThoughtBlocks(options = null) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    const skipTriggerScan = Boolean(options && typeof options === 'object' && options.skipTriggerScan);
    if (!skipTriggerScan && triggerController) {
      triggerController.scanTriggerButtonsSync();
    }
    const allCursorEdits = doc.querySelectorAll('.cursor-edit');
    const triggerAlreadyScanned = Boolean(triggerController);
    for (const cursorEdit of allCursorEdits) {
      const container =
        (typeof cursorEdit.closest === 'function' && cursorEdit.closest('.relative')) || cursorEdit.parentElement;
      const btn = container
        ? container.querySelector('button[data-testid="thinking-collapsible-trigger"]')
        : null;
      processCursorEdit(cursorEdit, btn, { triggerAlreadyScanned });
    }
    scanSideQuestionAndBrowserSubagentThoughts();
    if (typeof onTriggerPretranslate === 'function') {
      onTriggerPretranslate();
    }
  }

  function retranslateVisibleThoughts(clearCache = false, onResetPretranslate = null) {
    if (clearCache) {
      if (translationService) translationService.clearCache();
      if (typeof onResetPretranslate === 'function') onResetPretranslate();
    } else if (translationService) {
      translationService.bumpEpoch();
    }
    if (doc && typeof doc.querySelectorAll === 'function') {
      doc.querySelectorAll('.cursor-edit, [data-agy-ko-thought-host="1"]').forEach((el) => {
        clearHostSlotJobs(el);
        const st = hostStateByEl.get(el);
        if (st) {
          if (st.abortCtrl) {
            abortControllerSafely(st.abortCtrl);
            st.abortCtrl = undefined;
          }
          if (st.streamDebounce) {
            clearTimer(st.streamDebounce);
            st.streamDebounce = undefined;
          }
          st.lastSnapshot = undefined;
          st.pendingSnapshot = undefined;
          st.noEnglishSnapshot = undefined;
        }
        const wrap = el.querySelector && el.querySelector(':scope > .agy-ko-thought-wrap');
        if (wrap) {
          Array.from(wrap.children || []).forEach((ch) => {
            ch.removeAttribute('data-agy-src');
            slotTranslatedByEl.delete(ch);
          });
        }
      });
      doc.querySelectorAll('[data-testid="browser-subagent-thinking"] span').forEach((el) => {
        dynamicStateByEl.delete(el);
        if (el.firstChild) {
          const tnState = textNodeStateByNode.get(el.firstChild);
          if (tnState && tnState.orig !== undefined) {
            el.firstChild.nodeValue = '' + tnState.orig;
            textNodeStateByNode.set(el.firstChild, { orig: tnState.orig, applied: undefined });
          }
        }
      });
    }
    scanThoughtBlocks();
    return {
      clearedCache: Boolean(clearCache),
      cacheSize: translationService ? translationService.getCacheSize() : 0,
      provider: translationService ? translationService.getEffectiveProviderId() : '',
    };
  }

  return {
    tryTranslateBlockElementSync,
    translateBlockElement,
    processCursorEdit,
    scanThoughtBlocks,
    retranslateVisibleThoughts,
    restoreAll: restoreOriginalCursorEdits,
    restoreOriginalCursorEdits,
    getHostState,
  };
}

module.exports = Object.freeze({
  createAntigravityThinkingTranslator,
});
