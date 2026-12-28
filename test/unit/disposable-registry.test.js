'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');
const assert = require('node:assert/strict');
const { createDisposableRegistry } = require('../../src/core/disposable-registry');

test('DisposableRegistry: LIFO register/registerCleanup, timers, intervals, and error isolation', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0047', () => {
  const reg = createDisposableRegistry();
  const order = [];
  const clearedIntervals = [];
  const clearedTimeouts = [];

  reg.register((full) => order.push(`first:${full}`));
  reg.register(null);
  reg.registerCleanup(() => {
    order.push('throwing');
    throw new Error('boom');
  });
  reg.registerInterval(101, (id) => clearedIntervals.push(id));
  reg.registerInterval(null);
  reg.registerTimeout(202, (id) => clearedTimeouts.push(id));
  reg.registerTimeout(undefined);
  reg.registerInterval(303, () => {
    throw new Error('clearInterval boom');
  });
  reg.registerTimeout(404, () => {
    throw new Error('clearTimeout boom');
  });

  assert.equal(reg.size, 6);
  reg.disposeAll(true);
  assert.equal(reg.size, 0);
  assert.deepEqual(clearedTimeouts, [202]);
  assert.deepEqual(clearedIntervals, [101]);
  assert.deepEqual(order, ['throwing', 'first:true']);
}));

test('DisposableRegistry: registerEvent detaches cleanly once and handles invalid/throwing targets', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0048', () => {
  const reg = createDisposableRegistry();
  const eventLog = [];
  const activeListeners = [];
  const removedCalls = [];
  const evtOpts = { capture: true };
  const evtTarget = {
    addEventListener(type, fn, opts) {
      activeListeners.push({ type, fn, opts });
    },
    removeEventListener(type, fn, opts) {
      removedCalls.push({ type, fn, opts });
      const idx = activeListeners.findIndex((item) => item.type === type && item.fn === fn && item.opts === opts);
      if (idx >= 0) activeListeners.splice(idx, 1);
    },
    dispatch(type, payload) {
      for (const item of [...activeListeners]) {
        if (item.type === type) item.fn(payload);
      }
    },
  };

  // Invalid inputs return inert no-op disposer
  const noop1 = reg.registerEvent(null, 'click', () => {});
  const noop2 = reg.registerEvent(evtTarget, 'click', 'not-a-fn');
  noop1();
  noop2();

  const onClick = (payload) => eventLog.push(payload);
  const off = reg.registerEvent(evtTarget, 'click', onClick, evtOpts);
  assert.equal(activeListeners.length, 1);
  evtTarget.dispatch('click', 'before-dispose');
  assert.deepEqual(eventLog, ['before-dispose']);

  // Calling off() explicitly is idempotent and prevents duplicate removeEventListener on disposeAll
  off();
  off();
  assert.equal(removedCalls.length, 1);
  assert.equal(activeListeners.length, 0);

  // Register a second listener and verify disposeAll removes it
  const onKey = (payload) => eventLog.push(`key:${payload}`);
  reg.registerEvent(evtTarget, 'keydown', onKey, false);
  const throwingTarget = {
    addEventListener() {},
    removeEventListener() {
      throw new Error('detach failed');
    },
  };
  reg.registerEvent(throwingTarget, 'blur', () => {});

  reg.disposeAll(false);
  assert.equal(removedCalls.length, 2);
  assert.equal(removedCalls[1].type, 'keydown');
  assert.equal(removedCalls[1].fn, onKey);
  evtTarget.dispatch('keydown', 'after-dispose');
  assert.deepEqual(eventLog, ['before-dispose']);
}));

test('DisposableRegistry (v6.0.0 AST hygiene): legacy prototype/descriptor monkey-patching hooks are completely removed', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0049', () => {
  const reg = createDisposableRegistry();
  for (const legacyMethod of [
    'registerPropertyValue',
    'registerDescriptorOverride',
    'registerMethodHook',
    'registerAccessorHook',
    'registerConstructorHook',
    'registerGlobalKey',
  ]) {
    assert.equal(reg[legacyMethod], undefined, `${legacyMethod} must remain removed in v6.0.0`);
  }
}));
