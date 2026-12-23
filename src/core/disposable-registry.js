'use strict';

/**
 * Pure Read-Only LIFO Disposable Registry (Extenra v6.0.0 — Zero Prototype/Descriptor Mutation).
 *
 * Tracks cleanup callbacks, timers, intervals, and DOM event listeners for deterministic
 * leak-free teardown on plugin disposal.
 */

/**
 * @typedef {object} DisposableRegistry
 * @property {(fn: Function) => Function} register
 * @property {(fn: Function) => Function} registerCleanup
 * @property {(id: unknown, clearFn?: Function) => unknown} registerInterval
 * @property {(id: unknown, clearFn?: Function) => unknown} registerTimeout
 * @property {(target: EventTarget | null, type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => () => void} registerEvent
 * @property {(fullRestore?: boolean) => Error[]} disposeAll
 * @property {number} size
 */

/**
 * Creates a LIFO disposable registry tracking event listeners, timers, and cleanup callbacks for leak-free teardown.
 *
 * @returns {DisposableRegistry}
 */
function createDisposableRegistry() {
  const stack = [];

  function register(fn) {
    if (typeof fn === 'function') {
      stack.push(fn);
    }
    return fn;
  }

  function registerCleanup(fn) {
    return register(fn);
  }

  function registerInterval(id, clearFn = clearInterval) {
    if (id !== null && id !== undefined) {
      stack.push(() => {
        try {
          clearFn(id);
        } catch (_err) {
          // Best-effort timer teardown so remaining disposables still run.
        }
      });
    }
    return id;
  }

  function registerTimeout(id, clearFn = clearTimeout) {
    if (id !== null && id !== undefined) {
      stack.push(() => {
        try {
          clearFn(id);
        } catch (_err) {
          // Best-effort timer teardown so remaining disposables still run.
        }
      });
    }
    return id;
  }

  function registerEvent(target, type, listener, options) {
    if (!target || typeof target.addEventListener !== 'function' || typeof listener !== 'function') {
      return () => {};
    }
    target.addEventListener(type, listener, options);
    let active = true;
    const off = () => {
      if (!active) return;
      active = false;
      try {
        if (typeof target.removeEventListener === 'function') {
          target.removeEventListener(type, listener, options);
        }
      } catch (_err) {
        // Best-effort listener detach on potentially destroyed DOM targets.
      }
    };
    stack.push(off);
    return off;
  }

  function disposeAll(fullRestore = false) {
    const full = Boolean(fullRestore);
    const errors = [];
    while (stack.length > 0) {
      const fn = stack.pop();
      try {
        fn(full);
      } catch (err) {
        errors.push(err);
      }
    }
    return errors;
  }

  return {
    register,
    registerCleanup,
    registerInterval,
    registerTimeout,
    registerEvent,
    disposeAll,
    get size() {
      return stack.length;
    },
  };
}

module.exports = {
  createDisposableRegistry,
};
