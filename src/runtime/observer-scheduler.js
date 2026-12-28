'use strict';

/**
 * Vendor-Neutral DOM MutationObserver & Periodic Scan Scheduler.
 *
 * All host-specific CSS selectors, attribute names, and element markers are
 * injected via `selectors` from the active HostUiAdapter port.
 */

const DEFAULT_SELECTORS = Object.freeze({
  noTranslateSubtree: '[data-ko-no-translate="true"]',
  triggerLabelClass: '',
  conversationViews: '',
  conversationViewFallbackList: Object.freeze([]),
  conversationAnchorKey: '',
  mountedTurn: '',
  fastPassRoots: '',
  cascadeIdAttr: '',
  viewTestIdAttr: 'data-testid',
  primaryViewTestId: '',
  autoExpandedAttr: '',
  origLabelAttr: '',
  sessionSwitchingAttr: 'data-ko-session-switching',
  addedNoAnimationsAttr: 'data-ko-added-no-animations',
  markSessionSwitching(el) {
    if (el && typeof el.setAttribute === 'function') el.setAttribute('data-ko-session-switching', '1');
  },
  markAddedNoAnimations(el) {
    if (el && typeof el.setAttribute === 'function') el.setAttribute('data-ko-added-no-animations', '1');
  },
  noAnimationsClass: 'ko-no-animations',
  appliedTextProp: '__koAppliedText',
  programmaticClickProp: '__koProgrammaticClick',
});

/**
 * Creates the vendor-neutral DOM MutationObserver, IME composition guard, and visibility-aware scan scheduler.
 *
 * @param {Record<string, unknown>} options
 * @returns {{ start: () => void, stop: () => void, dispose: () => void, scanAll: (root?: Node | null) => void, runFastPass: () => void, scheduleCoalescedScan: (delayMs?: number) => void, guardSessionSwitchTransitions: () => void, takeRecords: () => void, getObserver: () => MutationObserver | null, isRunning: () => boolean }}
 */
function createObserverScheduler({
  targetWin,
  targetDoc,
  disposables = null,
  uiLocalizer = null,
  triggerController = null,
  thinkingTranslator = null,
  selectors = null,
  isHostIgnoredElement = null,
  observeMutations = null,
  whenDomReady = null,
  queryAnchor = null,
  isVisible = null,
  onVisibilityChange = null,
  setTimeoutFn = null,
  clearTimeoutFn = null,
  setIntervalFn = null,
  clearIntervalFn = null,
  addManagedListener = null,
  isEnabled = () => true,
  isTranslateThinkingEnabled = () => true,
  isTranslateStaticUiEnabled = () => true,
  onEnsureStyle = null,
  onScanAll = null,
  onError = null,
  periodicIntervalMs = 2500,
  scanIntervalMs = null,
} = {}) {
  const win = targetWin || (typeof window !== 'undefined' ? window : null);
  const doc = targetDoc || (typeof document !== 'undefined' ? document : null);
  const sel = { ...DEFAULT_SELECTORS, ...(selectors && typeof selectors === 'object' ? selectors : {}) };
  const effectiveIntervalMs =
    typeof scanIntervalMs === 'number' && Number.isFinite(scanIntervalMs) ? scanIntervalMs : periodicIntervalMs;

  const setTimer =
    typeof setTimeoutFn === 'function'
      ? setTimeoutFn
      : win && typeof win.setTimeout === 'function'
        ? (fn, ms) => win.setTimeout(() => fn(), ms)
        : setTimeout;
  const clearTimer =
    typeof clearTimeoutFn === 'function'
      ? clearTimeoutFn
      : win && typeof win.clearTimeout === 'function'
        ? (id) => win.clearTimeout(id)
        : clearTimeout;
  const setPeriodic =
    typeof setIntervalFn === 'function'
      ? setIntervalFn
      : win && typeof win.setInterval === 'function'
        ? (fn, ms) => win.setInterval(() => fn(), ms)
        : setInterval;
  const clearPeriodic =
    typeof clearIntervalFn === 'function'
      ? clearIntervalFn
      : win && typeof win.clearInterval === 'function'
        ? (id) => win.clearInterval(id)
        : clearInterval;

  let disposed = false;
  let running = false;
  let waitingForDomReady = false;
  let cancelDomReady = null;
  let inFastScan = false;
  let fastScanMicrotaskScheduled = false;
  let fullScanTimer = null;
  let periodicTimer = null;
  let unsubVisibility = null;
  let lastObservedCascadeId = null;
  let sessionSwitchFreezeTimer = null;
  let sessionSwitchFreezeUntil = 0;
  let observer = null;
  let hostManagedObserver = false;
  let imeComposing = false;
  let pendingScanAfterIme = false;
  let imeListenersAttached = false;
  let imeListenerCleanups = [];

  function reportError(err) {
    if (typeof onError === 'function') {
      try {
        onError(err);
      } catch (_reportErr) {
        // Isolate error-reporter failures so scheduler teardown/recovery continues.
      }
    }
  }

  function drainObserverRecords() {
    if (observer && typeof observer.takeRecords === 'function') {
      try {
        observer.takeRecords();
      } catch (_err) {
        // Best-effort record drain when observer handle is already disconnected.
      }
    }
  }

  function runWithPausedObserver(fn) {
    if (observer && typeof observer.pauseWhile === 'function') {
      return observer.pauseWhile(fn);
    }
    try {
      return fn();
    } finally {
      drainObserverRecords();
    }
  }

  function queryConversationViews() {
    if (!doc) return [];
    const views =
      sel.conversationViews && typeof doc.querySelectorAll === 'function'
        ? Array.from(doc.querySelectorAll(sel.conversationViews))
        : [];
    if (views.length === 0 && typeof doc.querySelector === 'function' && Array.isArray(sel.conversationViewFallbackList)) {
      for (const fallbackSelector of sel.conversationViewFallbackList) {
        const single = doc.querySelector(fallbackSelector);
        if (single) {
          views.push(single);
          break;
        }
      }
    }
    if (views.length === 0 && typeof queryAnchor === 'function' && sel.conversationAnchorKey) {
      try {
        const anchored = queryAnchor(sel.conversationAnchorKey);
        if (anchored) {
          views.push(anchored);
        }
      } catch (err) {
        reportError(err);
      }
    }
    return views;
  }

  function guardSessionSwitchTransitions() {
    try {
      if (!doc || !sel.conversationViews || !sel.cascadeIdAttr) return;
      const views = queryConversationViews();
      if (views.length === 0) return;

      const hasMountedTurnElement = (viewEl) =>
        Boolean(
          sel.mountedTurn &&
            viewEl &&
            typeof viewEl.querySelector === 'function' &&
            viewEl.querySelector(sel.mountedTurn)
        );

      let switched = false;
      for (const convView of views) {
        if (!convView || typeof convView.getAttribute !== 'function') continue;
        const currentCascadeId = convView.getAttribute(sel.cascadeIdAttr) || null;
        if (!currentCascadeId) continue;
        const testId = sel.viewTestIdAttr ? convView.getAttribute(sel.viewTestIdAttr) || '' : '';
        const isPrimaryConv = Boolean(sel.primaryViewTestId && testId === sel.primaryViewTestId);
        const prevElementCascadeId = convView.__koLastObservedCascadeId ?? null;
        if (currentCascadeId !== prevElementCascadeId) {
          convView.__koLastObservedCascadeId = currentCascadeId;
          if (
            prevElementCascadeId !== null ||
            (isPrimaryConv && lastObservedCascadeId !== null && currentCascadeId !== lastObservedCascadeId)
          ) {
            switched = true;
          }
        }
        if (isPrimaryConv && currentCascadeId !== lastObservedCascadeId) {
          if (lastObservedCascadeId !== null) switched = true;
          lastObservedCascadeId = currentCascadeId;
        }
      }

      const armFreezeTimer = (targetViews, durationMs) => {
        for (const v of targetViews) {
          if (!v) continue;
          if (typeof v.setAttribute === 'function' && v.getAttribute(sel.sessionSwitchingAttr) !== '1') {
            if (typeof sel.markSessionSwitching === 'function') {
              sel.markSessionSwitching(v);
            } else {
              DEFAULT_SELECTORS.markSessionSwitching(v);
            }
          }
          if (v.classList && typeof v.classList.contains === 'function' && typeof v.classList.add === 'function') {
            if (!v.classList.contains(sel.noAnimationsClass)) {
              v.classList.add(sel.noAnimationsClass);
              if (typeof v.setAttribute === 'function') {
                if (typeof sel.markAddedNoAnimations === 'function') {
                  sel.markAddedNoAnimations(v);
                } else {
                  DEFAULT_SELECTORS.markAddedNoAnimations(v);
                }
              }
            }
          }
        }
        const now = Date.now();
        const requestedUntil = now + durationMs;
        if (sessionSwitchFreezeTimer && sessionSwitchFreezeUntil > requestedUntil) {
          return;
        }
        sessionSwitchFreezeUntil = Math.max(sessionSwitchFreezeUntil, requestedUntil);
        const remainingMs = Math.max(durationMs, sessionSwitchFreezeUntil - now);
        if (sessionSwitchFreezeTimer) clearTimer(sessionSwitchFreezeTimer);
        sessionSwitchFreezeTimer = setTimer(() => {
          sessionSwitchFreezeTimer = null;
          sessionSwitchFreezeUntil = 0;
          try {
            const liveViews = queryConversationViews();
            const viewsToClear = liveViews.length > 0 ? liveViews : targetViews;
            for (const v of viewsToClear) {
              if (!v) continue;
              if (typeof v.removeAttribute === 'function') {
                v.removeAttribute(sel.sessionSwitchingAttr);
              }
              if (
                typeof v.getAttribute === 'function' &&
                v.getAttribute(sel.addedNoAnimationsAttr) === '1'
              ) {
                if (v.classList && typeof v.classList.remove === 'function') {
                  v.classList.remove(sel.noAnimationsClass);
                }
                if (typeof v.removeAttribute === 'function') {
                  v.removeAttribute(sel.addedNoAnimationsAttr);
                }
              }
            }
            drainObserverRecords();
          } catch (err) {
            reportError(err);
          }
        }, remainingMs);
      };

      if (switched) {
        for (const v of views) {
          if (!v) continue;
          const cid = v.getAttribute ? v.getAttribute(sel.cascadeIdAttr) : null;
          if (hasMountedTurnElement(v)) {
            v.__koTrajectoryMountedForCascade = cid;
            v.__koAwaitingAsyncTrajectoryForCascade = null;
          } else {
            v.__koTrajectoryMountedForCascade = null;
            v.__koAwaitingAsyncTrajectoryForCascade = cid;
          }
        }
        armFreezeTimer(views, 650);
      } else {
        for (const v of views) {
          if (!v || typeof v.querySelector !== 'function') continue;
          const cid = v.getAttribute ? v.getAttribute(sel.cascadeIdAttr) : null;
          if (cid && v.__koTrajectoryMountedForCascade !== cid && hasMountedTurnElement(v)) {
            const wasSwitching =
              v.__koAwaitingAsyncTrajectoryForCascade === cid ||
              v.getAttribute(sel.sessionSwitchingAttr) === '1' ||
              Boolean(sessionSwitchFreezeTimer);
            v.__koTrajectoryMountedForCascade = cid;
            v.__koAwaitingAsyncTrajectoryForCascade = null;
            if (wasSwitching) {
              armFreezeTimer(views, 250);
            }
          }
        }
      }
    } catch (err) {
      reportError(err);
    }
  }

  function runFastPass() {
    if (disposed || !running || inFastScan || !doc || !isEnabled()) return;
    if (imeComposing) {
      pendingScanAfterIme = true;
      return;
    }
    guardSessionSwitchTransitions();
    inFastScan = true;
    try {
      runWithPausedObserver(() => {
        if (typeof onEnsureStyle === 'function') {
          onEnsureStyle();
        }
        if (triggerController) {
          triggerController.scanTriggerButtonsSync(false);
        }
        if (uiLocalizer && isTranslateStaticUiEnabled()) {
          if (sel.fastPassRoots && typeof doc.querySelectorAll === 'function') {
            const roots = Array.from(doc.querySelectorAll(sel.fastPassRoots));
            if (roots.length > 0) {
              roots.forEach((convEl) => uiLocalizer.localizeStaticUiInRoot(convEl, observer));
            } else {
              const fallbackViews = queryConversationViews();
              fallbackViews.forEach((convEl) => uiLocalizer.localizeStaticUiInRoot(convEl, observer));
            }
          } else {
            const fallbackViews = queryConversationViews();
            if (fallbackViews.length > 0) {
              fallbackViews.forEach((convEl) => uiLocalizer.localizeStaticUiInRoot(convEl, observer));
            }
          }
        }
        if (thinkingTranslator && isTranslateThinkingEnabled()) {
          thinkingTranslator.scanThoughtBlocks({ skipTriggerScan: Boolean(triggerController) });
        }
      });
    } catch (err) {
      reportError(err);
    } finally {
      inFastScan = false;
    }
  }

  function scanAll() {
    if (disposed || !doc || !isEnabled()) return;
    if (imeComposing) {
      pendingScanAfterIme = true;
      return;
    }
    try {
      runWithPausedObserver(() => {
        if (typeof onScanAll === 'function') {
          onScanAll(observer);
        } else {
          if (typeof onEnsureStyle === 'function') onEnsureStyle();
          if (triggerController) triggerController.scanTriggerButtonsSync(false);
          const root = doc.body || doc.documentElement;
          if (root && uiLocalizer && isTranslateStaticUiEnabled()) {
            uiLocalizer.localizeStaticUiInRoot(root, observer);
          }
          if (thinkingTranslator && isTranslateThinkingEnabled()) {
            thinkingTranslator.scanThoughtBlocks({ skipTriggerScan: Boolean(triggerController) });
          }
        }
      });
    } catch (err) {
      reportError(err);
    }
  }

  function scheduleCoalescedScan(delayMs = 120) {
    if (disposed || !running || !isEnabled()) return;
    if (!fastScanMicrotaskScheduled) {
      fastScanMicrotaskScheduled = true;
      void Promise.resolve()
        .then(() => {
          fastScanMicrotaskScheduled = false;
          if (!disposed && running) {
            runFastPass();
          }
        })
        .catch((err) => {
          reportError(err);
        });
    }
    if (!fullScanTimer) {
      const waitMs = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 120;
      fullScanTimer = setTimer(() => {
        fullScanTimer = null;
        if (disposed || !running || !doc || !isEnabled()) return;
        scanAll();
      }, waitMs);
    }
  }

  function isEditableNode(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return false;
    if (el.isContentEditable === true) return true;
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (tag === 'TEXTAREA' || tag === 'INPUT') return true;
    if (typeof el.closest === 'function') {
      try {
        if (el.closest('textarea, input, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')) {
          return true;
        }
      } catch (_err) {
        // Fail-closed: if editable ancestry cannot be queried, treat node as editable to avoid mutating user input.
        return true;
      }
    }
    return false;
  }

  const onCompositionStart = () => {
    imeComposing = true;
  };

  const onCompositionEnd = () => {
    if (!imeComposing) return;
    imeComposing = false;
    if (pendingScanAfterIme && running && !disposed && isEnabled()) {
      pendingScanAfterIme = false;
      scheduleCoalescedScan(50);
    }
  };

  function attachImeListener(type, fn) {
    if (typeof addManagedListener === 'function') {
      try {
        const unsub = addManagedListener(doc, type, fn, true);
        if (typeof unsub === 'function') {
          imeListenerCleanups.push(unsub);
          return;
        }
      } catch (err) {
        reportError(err);
      }
    }
    doc.addEventListener(type, fn, true);
    imeListenerCleanups.push(() => {
      try {
        if (typeof doc.removeEventListener === 'function') {
          doc.removeEventListener(type, fn, true);
        }
      } catch (err) {
        reportError(err);
      }
    });
  }

  function attachImeListeners() {
    if (imeListenersAttached || !doc || typeof doc.addEventListener !== 'function') return;
    try {
      attachImeListener('compositionstart', onCompositionStart);
      attachImeListener('compositionend', onCompositionEnd);
      attachImeListener('compositioncancel', onCompositionEnd);
      attachImeListener('blur', onCompositionEnd);
      imeListenersAttached = true;
    } catch (err) {
      reportError(err);
    }
  }

  function detachImeListeners() {
    while (imeListenerCleanups.length > 0) {
      const cleanup = imeListenerCleanups.pop();
      try {
        cleanup();
      } catch (err) {
        reportError(err);
      }
    }
    imeListenersAttached = false;
    imeComposing = false;
    pendingScanAfterIme = false;
  }

  function isIgnoredSubtree(el) {
    if (!el) return false;
    if (typeof isHostIgnoredElement === 'function') {
      try {
        if (isHostIgnoredElement(el)) return true;
      } catch (err) {
        reportError(err);
        // Fail-closed: if host ignore boundary cannot be verified, treat subtree as ignored to protect host DOM.
        return true;
      }
    }
    if (typeof el.closest !== 'function' || !sel.noTranslateSubtree) return false;
    return Boolean(el.closest(sel.noTranslateSubtree));
  }

  function isTriggerLabelElement(el) {
    return Boolean(sel.triggerLabelClass && el && el.classList && el.classList.contains(sel.triggerLabelClass));
  }

  function handleMutations(mutations) {
    if (disposed || !running || !isEnabled()) return;
    if (imeComposing) {
      pendingScanAfterIme = true;
      return;
    }
    for (const m of mutations) {
      if (!m || !m.target) continue;
      if (m.type === 'attributes') {
        const isCascadeId = Boolean(sel.cascadeIdAttr && m.attributeName === sel.cascadeIdAttr);
        const isAriaExpanded = m.attributeName === 'aria-expanded';
        const isOrigLabelClass = Boolean(
          m.attributeName === 'class' &&
            sel.origLabelAttr &&
            typeof m.target.getAttribute === 'function' &&
            m.target.getAttribute(sel.origLabelAttr) === '1'
        );
        if (!isCascadeId && !isAriaExpanded && !isOrigLabelClass) {
          continue;
        }
        if (typeof m.target.closest !== 'function' || isEditableNode(m.target) || isIgnoredSubtree(m.target)) {
          continue;
        }
        if (isCascadeId) {
          guardSessionSwitchTransitions();
          scheduleCoalescedScan();
          return;
        }
        if (isAriaExpanded) {
          if (
            m.target[sel.programmaticClickProp] ||
            (sel.autoExpandedAttr &&
              typeof m.target.getAttribute === 'function' &&
              m.target.getAttribute(sel.autoExpandedAttr) === '1' &&
              m.target.getAttribute('aria-expanded') === 'true')
          ) {
            continue;
          }
          scheduleCoalescedScan();
          return;
        }
        scheduleCoalescedScan();
        return;
      }
      if (isEditableNode(m.target)) {
        continue;
      }
      if (
        m.type === 'childList' &&
        ((m.addedNodes && m.addedNodes.length > 0) || (m.removedNodes && m.removedNodes.length > 0))
      ) {
        const tEl = m.target.nodeType === 1 ? m.target : m.target.parentElement;
        if (tEl && (isIgnoredSubtree(tEl) || isTriggerLabelElement(tEl))) {
          continue;
        }
        scheduleCoalescedScan();
        return;
      }
      if (m.type === 'characterData') {
        const parentEl = m.target.parentElement;
        const appliedText =
          uiLocalizer && typeof uiLocalizer.getAppliedText === 'function'
            ? uiLocalizer.getAppliedText(m.target)
            : m.target[sel.appliedTextProp];
        if (
          parentEl &&
          !isTriggerLabelElement(parentEl) &&
          !isIgnoredSubtree(parentEl) &&
          appliedText !== String(m.target.nodeValue || '').trim()
        ) {
          scheduleCoalescedScan();
          return;
        }
      }
    }
  }

  function createMutationObserver() {
    const ObsCtor = (win && win.MutationObserver) || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
    if (typeof ObsCtor !== 'function') return null;
    return new ObsCtor(handleMutations);
  }

  function startPeriodicScan() {
    if (disposed || !running || periodicTimer || effectiveIntervalMs <= 0) return;
    periodicTimer = setPeriodic(() => scanAll(), effectiveIntervalMs);
  }

  function stopPeriodicScan() {
    if (periodicTimer) {
      clearPeriodic(periodicTimer);
      periodicTimer = null;
    }
  }

  function checkIsDocumentVisible() {
    if (typeof isVisible === 'function') {
      try {
        return Boolean(isVisible());
      } catch (err) {
        reportError(err);
      }
    }
    return doc ? !doc.hidden : true;
  }

  function detachPendingDomReady() {
    waitingForDomReady = false;
    if (cancelDomReady) {
      const off = cancelDomReady;
      cancelDomReady = null;
      try {
        off();
      } catch (err) {
        reportError(err);
      }
    }
  }

  function start() {
    if (disposed || running || !doc || !isEnabled()) return;
    const root = doc.body || doc.documentElement;
    if (!root || doc.readyState === 'loading') {
      if (waitingForDomReady) return;
      waitingForDomReady = true;
      if (typeof whenDomReady === 'function') {
        let cancelled = false;
        cancelDomReady = () => {
          cancelled = true;
        };
        Promise.resolve(whenDomReady())
          .then((ready) => {
            const wasWaiting = waitingForDomReady && !cancelled;
            waitingForDomReady = false;
            cancelDomReady = null;
            if (ready && wasWaiting && !disposed && !running && isEnabled()) {
              start();
            }
          })
          .catch((err) => {
            waitingForDomReady = false;
            cancelDomReady = null;
            reportError(err);
          });
      } else if (disposables && typeof disposables.registerEvent === 'function') {
        const onDomReady = () => {
          waitingForDomReady = false;
          cancelDomReady = null;
          if (!disposed && !running && isEnabled()) {
            start();
          }
        };
        const off = disposables.registerEvent(win, 'DOMContentLoaded', onDomReady, { once: true });
        cancelDomReady = off;
      } else if (win && typeof win.addEventListener === 'function') {
        const onDomReady = () => {
          waitingForDomReady = false;
          cancelDomReady = null;
          if (!disposed && !running && isEnabled()) {
            start();
          }
        };
        win.addEventListener('DOMContentLoaded', onDomReady, { once: true });
        const off = () => {
          if (typeof win.removeEventListener === 'function') {
            win.removeEventListener('DOMContentLoaded', onDomReady);
          }
        };
        cancelDomReady = off;
        if (disposables && typeof disposables.register === 'function') {
          disposables.register(off);
        }
      } else {
        waitingForDomReady = false;
      }
      return;
    }
    detachPendingDomReady();
    running = true;
    attachImeListeners();
    const attributeFilter = ['aria-expanded', 'class'];
    if (sel.cascadeIdAttr && !attributeFilter.includes(sel.cascadeIdAttr)) {
      attributeFilter.push(sel.cascadeIdAttr);
    }
    const obsOpts = {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter,
      debounceMs: 0,
      maxPendingRecords: 1000,
      maxWaitMs: 250,
      ignoreHostOwned: true,
      ignoreEditable: true,
      deferDuringComposition: true,
    };
    if (typeof observeMutations === 'function') {
      try {
        const hostHandle = observeMutations(root, handleMutations, obsOpts);
        if (hostHandle && typeof hostHandle === 'object') {
          observer = hostHandle;
          hostManagedObserver = true;
        }
      } catch (err) {
        reportError(err);
        observer = null;
        hostManagedObserver = false;
      }
    }
    if (!observer) {
      const nativeObserver = createMutationObserver();
      hostManagedObserver = false;
      if (nativeObserver && typeof nativeObserver.observe === 'function') {
        nativeObserver.observe(root, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter,
        });
      }
      observer = nativeObserver;
    }
    if (typeof onVisibilityChange === 'function' && !unsubVisibility) {
      try {
        const unsub = onVisibilityChange((ev) => {
          if (disposed || !running || !ev) return;
          // Never pause periodic scans on window blur; pause ONLY when document is actually hidden (visible === false).
          if (ev.reason === 'blur') return;
          if (ev.visible === false) {
            stopPeriodicScan();
          } else if (ev.visible === true) {
            startPeriodicScan();
          }
        });
        if (typeof unsub === 'function') {
          unsubVisibility = unsub;
        }
      } catch (err) {
        reportError(err);
      }
    }
    scanAll();
    if (checkIsDocumentVisible()) {
      startPeriodicScan();
    }
  }

  function clearSessionSwitchGuards() {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    try {
      const views = doc.querySelectorAll(
        `[${sel.sessionSwitchingAttr}], [${sel.addedNoAnimationsAttr}]`
      );
      for (const v of views) {
        if (!v) continue;
        if (typeof v.removeAttribute === 'function') {
          v.removeAttribute(sel.sessionSwitchingAttr);
        }
        if (
          typeof v.getAttribute === 'function' &&
          v.getAttribute(sel.addedNoAnimationsAttr) === '1'
        ) {
          if (v.classList && typeof v.classList.remove === 'function') {
            v.classList.remove(sel.noAnimationsClass);
          }
          if (typeof v.removeAttribute === 'function') {
            v.removeAttribute(sel.addedNoAnimationsAttr);
          }
        }
      }
    } catch (err) {
      reportError(err);
    }
  }

  function stop() {
    running = false;
    detachPendingDomReady();
    detachImeListeners();
    if (fullScanTimer) {
      clearTimer(fullScanTimer);
      fullScanTimer = null;
    }
    if (sessionSwitchFreezeTimer) {
      clearTimer(sessionSwitchFreezeTimer);
      sessionSwitchFreezeTimer = null;
      sessionSwitchFreezeUntil = 0;
    }
    clearSessionSwitchGuards();
    stopPeriodicScan();
    if (typeof unsubVisibility === 'function') {
      try {
        unsubVisibility();
      } catch (err) {
        reportError(err);
      }
      unsubVisibility = null;
    }
    if (observer && typeof observer.disconnect === 'function') {
      try {
        observer.disconnect();
      } catch (err) {
        reportError(err);
      }
    }
    observer = null;
    hostManagedObserver = false;
  }

  function dispose() {
    disposed = true;
    stop();
  }

  return {
    start,
    stop,
    dispose,
    scanAll,
    runFastPass,
    scheduleCoalescedScan,
    guardSessionSwitchTransitions,
    takeRecords: drainObserverRecords,
    getObserver: () => observer,
    isRunning: () => running,
  };
}

module.exports = {
  DEFAULT_SELECTORS,
  createObserverScheduler,
};
