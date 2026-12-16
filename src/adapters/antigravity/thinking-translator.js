'use strict';

const {
  isAlreadyKoreanOrNonEnglish,
  isInvalidCachedOrTranslatedText,
} = require('../../core/text-tokenizer');
const {
  isWholeProtectedCodeBlock,
  tokenizeBlockElement,
  buildTranslatedBlockElement,
} = require('./dom-tokenizer');

const BASE_NO_TRANSLATE_SELECTOR =
  '[data-addon-host-ignore], [data-addon-host-owner], [data-addon-host-slot], [data-addon-host-no-translate], [data-agy-no-translate="true"], [translate="no"]';

function buildEffectiveNoTranslateSelector(extraSelector, doc) {
  if (typeof extraSelector !== 'string' || !extraSelector.trim()) return BASE_NO_TRANSLATE_SELECTOR;
  if (doc && typeof doc.querySelector === 'function') {
    try {
      doc.querySelector(extraSelector.trim());
      return `${BASE_NO_TRANSLATE_SELECTOR}, ${extraSelector.trim()}`;
    } catch (_err) {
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

  function abortControllerSafely(ctrl) {
    if (!ctrl || typeof ctrl.abort !== 'function') return;
    try {
      ctrl.abort();
    } catch (_err) {}
  }

  function clearHostSlotJobs(el) {
    const jobs = el ? slotJobsByHost.get(el) : null;
    if (jobs) {
      for (const job of jobs.values()) {
        abortControllerSafely(job.ctrl);
      }
      jobs.clear();
      slotJobsByHost.delete(el);
    }
  }

  function computeStreamingDebounceMs(hadPrevWrapChildren) {
    return hadPrevWrapChildren ? 150 : 50;
  }

  function areAllWrapSlotsTranslated(wrap, expectedCount) {
    if (!wrap || !wrap.children || wrap.children.length !== expectedCount) return false;
    for (let i = 0; i < wrap.children.length; i++) {
      if (wrap.children[i].__agySlotTranslated !== true) return false;
    }
    return true;
  }

  function translateStaticSync(raw) {
    return catalog && typeof catalog.translateSync === 'function' ? catalog.translateSync(raw) : null;
  }

  function tryTranslateBlockElementSync(origEl) {
    if (!origEl) return null;
    if (isWholeProtectedCodeBlock(origEl)) {
      return origEl.cloneNode(true);
    }
    if (origEl.tagName === 'UL' || origEl.tagName === 'OL') {
      const items = Array.from(origEl.querySelectorAll(':scope > li'));
      const syncItems = [];
      for (const li of items) {
        const sLi = tryTranslateBlockElementSync(li);
        if (!sLi) return null;
        syncItems.push(sLi);
      }
      const listClone = origEl.cloneNode(false);
      for (const sLi of syncItems) listClone.appendChild(sLi);
      return listClone;
    }

    const { tokenizedText, savedNodes, skipTranslation } = tokenizeBlockElement(origEl, doc);
    if (skipTranslation || !tokenizedText || isAlreadyKoreanOrNonEnglish(tokenizedText)) {
      return origEl.cloneNode(true);
    }
    const cached = translationService ? translationService.getCachedSync(tokenizedText) : null;
    if (cached !== null && !isInvalidCachedOrTranslatedText(cached, tokenizedText)) {
      return buildTranslatedBlockElement(origEl, savedNodes, cached, doc);
    }
    return null;
  }

  async function translateBlockElement(origEl, signal = null) {
    if (isWholeProtectedCodeBlock(origEl)) {
      return { node: origEl.cloneNode(true), translated: true };
    }
    const { tokenizedText, savedNodes, skipTranslation } = tokenizeBlockElement(origEl, doc);
    if (skipTranslation || !tokenizedText || isAlreadyKoreanOrNonEnglish(tokenizedText)) {
      return { node: origEl.cloneNode(true), translated: true };
    }
    const translatedText = await translationService.translateText(tokenizedText, { signal });
    const isTranslated =
      translatedText !== tokenizedText && !isInvalidCachedOrTranslatedText(translatedText, tokenizedText);
    return {
      node: buildTranslatedBlockElement(origEl, savedNodes, translatedText, doc),
      translated: isTranslated,
    };
  }

  function resetThoughtHost(el) {
    if (!el) return;
    clearHostSlotJobs(el);
    if (el.__agyAbortCtrl) {
      abortControllerSafely(el.__agyAbortCtrl);
      delete el.__agyAbortCtrl;
    }
    if (el.__agyStreamDebounce) {
      clearTimer(el.__agyStreamDebounce);
      delete el.__agyStreamDebounce;
    }
    delete el.__agyLastSnapshot;
    delete el.__agyPendingSnapshot;
    delete el.__agyNoEnglishSnapshot;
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
    doc.querySelectorAll('.cursor-edit').forEach(resetThoughtHost);
    doc.querySelectorAll('[data-agy-ko-thought-host="1"]').forEach(resetThoughtHost);
    doc.querySelectorAll('[data-testid="browser-subagent-thinking"] span').forEach((el) => {
      delete el.__agyDynamicSource;
      delete el.__agyTranslatingDynamic;
      if (el.firstChild && el.firstChild.__agyOrigValue !== undefined) {
        el.firstChild.nodeValue = el.firstChild.__agyOrigValue;
        delete el.firstChild.__agyOrigValue;
        delete el.firstChild.__agyKoApplied;
      }
    });
  }

  function isInsideNoTranslateSubtree(el) {
    if (!el) return false;
    if (typeof isHostIgnoredElement === 'function') {
      try {
        if (isHostIgnoredElement(el)) return true;
      } catch (_err) {}
    }
    if (typeof el.closest !== 'function') return false;
    return Boolean(el.closest(noTranslateSelector));
  }

  function processCursorEdit(cursorEdit, triggerBtn = null, { triggerAlreadyScanned = false } = {}) {
    if (!cursorEdit || !doc) return;
    if (isInsideNoTranslateSubtree(cursorEdit)) return;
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

    const rawSnapshot = (
      blockChildren.length > 0 ? snapshotParts.join('\n\n') : String(origContainer.textContent || '').trim()
    ).trim();
    if (!rawSnapshot) return;

    // Fast path: skip expensive language/code-block detection when the snapshot is unchanged.
    if (
      (cursorEdit.__agyLastSnapshot === rawSnapshot &&
        (cursorEdit.getAttribute('data-agy-ko-ready') === '1' ||
          cursorEdit.__agyNoEnglishSnapshot === rawSnapshot)) ||
      cursorEdit.__agyPendingSnapshot === rawSnapshot
    ) {
      if (!triggerAlreadyScanned && triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
      return;
    }

    const hasEnglishBlock =
      blockChildren.length > 0
        ? blockChildren.some((ch) => !isWholeProtectedCodeBlock(ch) && !isAlreadyKoreanOrNonEnglish(ch.textContent || ''))
        : !isWholeProtectedCodeBlock(origContainer) && !isAlreadyKoreanOrNonEnglish(rawSnapshot);

    if (!hasEnglishBlock) {
      resetThoughtHost(cursorEdit);
      cursorEdit.__agyLastSnapshot = rawSnapshot;
      cursorEdit.__agyNoEnglishSnapshot = rawSnapshot;
      if (triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
      return;
    }
    delete cursorEdit.__agyNoEnglishSnapshot;

    if (cursorEdit.__agyStreamDebounce) {
      clearTimer(cursorEdit.__agyStreamDebounce);
      delete cursorEdit.__agyStreamDebounce;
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
          /[가-힣]/.test(prevSlot.textContent || '')
        ) {
          prevSlot.__agySlotTranslated = true;
          return { orig: ch, slot: prevSlot, alreadyDone: true, alreadyInflight: false, src: chSrc, slotKey };
        }
        const syncNode = tryTranslateBlockElementSync(ch);
        if (syncNode) {
          syncNode.setAttribute('data-agy-src', chSrc);
          syncNode.__agySlotTranslated = true;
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
          prevSlot.__agySlotTranslated = false;
          return { orig: ch, slot: prevSlot, alreadyDone: false, alreadyInflight: true, src: chSrc, slotKey };
        }
        if (prevSlot && /[가-힣]/.test(prevSlot.textContent || '')) {
          prevSlot.__agySlotTranslated = false;
          return { orig: ch, slot: prevSlot, alreadyDone: false, alreadyInflight: false, src: chSrc, slotKey };
        }
        if (prevSlot && prevSlot.getAttribute('data-agy-src') === chSrc) {
          prevSlot.__agySlotTranslated = false;
          return { orig: ch, slot: prevSlot, alreadyDone: false, alreadyInflight: false, src: chSrc, slotKey };
        }
        const initialNode = ch.cloneNode(true);
        initialNode.setAttribute('data-agy-src', chSrc);
        initialNode.__agySlotTranslated = false;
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
        if (cursorEdit.__agyAbortCtrl) {
          abortControllerSafely(cursorEdit.__agyAbortCtrl);
          delete cursorEdit.__agyAbortCtrl;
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
          cursorEdit.__agyLastSnapshot = rawSnapshot;
          delete cursorEdit.__agyPendingSnapshot;
        } else {
          cursorEdit.__agyPendingSnapshot = rawSnapshot;
        }
        return;
      }

      cursorEdit.__agyPendingSnapshot = rawSnapshot;
      cursorEdit.__agyStreamDebounce = setTimer(async () => {
        delete cursorEdit.__agyStreamDebounce;
        if (isDisposed() || cursorEdit.__agyPendingSnapshot !== rawSnapshot) return;

        let jobs = slotJobsByHost.get(cursorEdit);
        if (!jobs) {
          jobs = new Map();
          slotJobsByHost.set(cursorEdit, jobs);
        }
        let hostAbortCtrl = cursorEdit.__agyAbortCtrl;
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
          cursorEdit.__agyAbortCtrl = hostAbortCtrl;
        }

        try {
          await Promise.all(
            pendingSlots.map(async ({ orig, slot, src, slotKey }) => {
              if (hostAbortCtrl.signal.aborted || cursorEdit.__agyPendingSnapshot !== rawSnapshot) {
                return;
              }
              const slotCtrl = new AbortController();
              const job = { ctrl: slotCtrl, slot, src };
              jobs.set(slotKey, job);
              try {
                if (orig.tagName === 'UL' || orig.tagName === 'OL') {
                  const listClone = orig.cloneNode(false);
                  const items = Array.from(orig.querySelectorAll(':scope > li'));
                  const itemResults = await Promise.all(
                    items.map((li) => translateBlockElement(li, slotCtrl.signal))
                  );
                  if (isDisposed() || slotCtrl.signal.aborted || hostAbortCtrl.signal.aborted) {
                    return;
                  }
                  let listTranslated = true;
                  for (const itemRes of itemResults) {
                    if (!itemRes.translated) listTranslated = false;
                    listClone.appendChild(itemRes.node);
                  }
                  listClone.setAttribute('data-agy-src', src);
                  listClone.__agySlotTranslated = listTranslated;
                  if (job.slot.parentNode === wrap) wrap.replaceChild(listClone, job.slot);
                } else {
                  const res = await translateBlockElement(orig, slotCtrl.signal);
                  if (isDisposed() || slotCtrl.signal.aborted || hostAbortCtrl.signal.aborted) {
                    return;
                  }
                  res.node.setAttribute('data-agy-src', src);
                  res.node.__agySlotTranslated = Boolean(res.translated);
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
            !cursorEdit.__agyStreamDebounce &&
            cursorEdit.__agyPendingSnapshot
          ) {
            const completedSnap = cursorEdit.__agyPendingSnapshot;
            delete cursorEdit.__agyPendingSnapshot;
            if (areAllWrapSlotsTranslated(wrap, wrap.children.length) && wrap.children.length > 0) {
              cursorEdit.__agyLastSnapshot = completedSnap;
            }
            cursorEdit.setAttribute('data-agy-ko-ready', '1');
            if (triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
          }
        } finally {
          if (jobs.size === 0) {
            if (slotJobsByHost.get(cursorEdit) === jobs) {
              slotJobsByHost.delete(cursorEdit);
            }
            if (cursorEdit.__agyAbortCtrl === hostAbortCtrl) {
              delete cursorEdit.__agyAbortCtrl;
            }
          }
          if (
            (hostAbortCtrl.signal.aborted || jobs.size === 0) &&
            cursorEdit.__agyPendingSnapshot === rawSnapshot &&
            cursorEdit.__agyLastSnapshot !== rawSnapshot
          ) {
            delete cursorEdit.__agyPendingSnapshot;
          }
        }
      }, debounceMs);
    } else {
      if (cursorEdit.__agyAbortCtrl) {
        abortControllerSafely(cursorEdit.__agyAbortCtrl);
        delete cursorEdit.__agyAbortCtrl;
      }
      clearHostSlotJobs(cursorEdit);

      const p = doc.createElement('p');
      p.textContent = rawSnapshot;
      const syncNode = tryTranslateBlockElementSync(p);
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
        cursorEdit.__agyLastSnapshot = rawSnapshot;
        delete cursorEdit.__agyPendingSnapshot;
        if (triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
        return;
      }

      if (wrap.children.length === 0) {
        wrap.appendChild(p.cloneNode(true));
      }
      cursorEdit.setAttribute('data-agy-ko-ready', '1');
      cursorEdit.__agyPendingSnapshot = rawSnapshot;

      cursorEdit.__agyStreamDebounce = setTimer(async () => {
        delete cursorEdit.__agyStreamDebounce;
        if (isDisposed() || cursorEdit.__agyPendingSnapshot !== rawSnapshot) return;
        const abortCtrl = new AbortController();
        cursorEdit.__agyAbortCtrl = abortCtrl;
        try {
          const res = await translateBlockElement(p, abortCtrl.signal);
          if (abortCtrl.signal.aborted || cursorEdit.__agyPendingSnapshot !== rawSnapshot) return;
          if (wrap.firstElementChild) {
            wrap.replaceChild(res.node, wrap.firstElementChild);
          } else {
            wrap.appendChild(res.node);
          }
          while (wrap.children.length > 1) {
            wrap.lastElementChild.remove();
          }
          delete cursorEdit.__agyPendingSnapshot;
          if (res.translated) {
            cursorEdit.__agyLastSnapshot = rawSnapshot;
          }
          cursorEdit.setAttribute('data-agy-ko-ready', '1');
          if (triggerBtn && triggerController) triggerController.processTriggerButton(triggerBtn);
        } finally {
          if (cursorEdit.__agyAbortCtrl === abortCtrl) {
            delete cursorEdit.__agyAbortCtrl;
          }
          if (cursorEdit.__agyPendingSnapshot === rawSnapshot && cursorEdit.__agyLastSnapshot !== rawSnapshot) {
            delete cursorEdit.__agyPendingSnapshot;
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
    for (const el of browserThoughtSpans) {
      if (isInsideNoTranslateSubtree(el)) continue;
      if (!el.childNodes || el.childNodes.length !== 1 || el.firstChild.nodeType !== 3) continue;
      const tn = el.firstChild;
      if (!translateEnabled) {
        delete el.__agyDynamicSource;
        delete el.__agyTranslatingDynamic;
        if (tn.__agyOrigValue !== undefined) {
          tn.nodeValue = tn.__agyOrigValue;
          delete tn.__agyOrigValue;
          delete tn.__agyKoApplied;
        }
        continue;
      }
      const liveVal = tn.nodeValue || '';
      const trimmed = liveVal.trim();
      if (!trimmed) continue;
      if (tn.__agyKoApplied && trimmed === tn.__agyKoApplied) continue;
      tn.__agyOrigValue = liveVal;
      if (isAlreadyKoreanOrNonEnglish(trimmed)) continue;

      const syncKo = translateStaticSync(trimmed);
      if (syncKo && syncKo !== trimmed) {
        tn.__agyKoApplied = syncKo;
        tn.nodeValue = syncKo;
        continue;
      }
      const cached = translationService ? translationService.getCachedSync(trimmed) : null;
      if (cached !== null) {
        tn.__agyKoApplied = cached;
        tn.nodeValue = cached;
        continue;
      }
      if (translationService && el.__agyDynamicSource !== trimmed && !el.__agyTranslatingDynamic) {
        el.__agyDynamicSource = trimmed;
        el.__agyTranslatingDynamic = true;
        translationService
          .translateText(trimmed)
          .then((ko) => {
            const wasTranslating = Boolean(el.__agyTranslatingDynamic);
            delete el.__agyTranslatingDynamic;
            if (isDisposed() || !wasTranslating || !ko || ko === trimmed || el.isConnected === false) {
              if (el.__agyDynamicSource === trimmed) delete el.__agyDynamicSource;
              return;
            }
            if (!el.firstChild || el.firstChild.nodeType !== 3 || String(el.firstChild.nodeValue || '').trim() !== trimmed) {
              if (el.__agyDynamicSource === trimmed) delete el.__agyDynamicSource;
              return;
            }
            el.firstChild.__agyOrigValue = el.firstChild.nodeValue;
            el.firstChild.__agyKoApplied = ko;
            el.firstChild.nodeValue = ko;
          })
          .catch(() => {
            delete el.__agyTranslatingDynamic;
            if (el.__agyDynamicSource === trimmed) delete el.__agyDynamicSource;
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
        if (el.__agyAbortCtrl) {
          abortControllerSafely(el.__agyAbortCtrl);
          delete el.__agyAbortCtrl;
        }
        if (el.__agyStreamDebounce) {
          clearTimer(el.__agyStreamDebounce);
          delete el.__agyStreamDebounce;
        }
        delete el.__agyLastSnapshot;
        delete el.__agyPendingSnapshot;
        delete el.__agyNoEnglishSnapshot;
        const wrap = el.querySelector && el.querySelector(':scope > .agy-ko-thought-wrap');
        if (wrap) {
          Array.from(wrap.children || []).forEach((ch) => {
            ch.removeAttribute('data-agy-src');
            delete ch.__agySlotTranslated;
          });
        }
      });
      doc.querySelectorAll('[data-testid="browser-subagent-thinking"] span').forEach((el) => {
        delete el.__agyDynamicSource;
        delete el.__agyTranslatingDynamic;
        if (el.firstChild && el.firstChild.__agyOrigValue !== undefined) {
          el.firstChild.nodeValue = el.firstChild.__agyOrigValue;
          delete el.firstChild.__agyKoApplied;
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
  };
}

module.exports = {
  createAntigravityThinkingTranslator,
};
