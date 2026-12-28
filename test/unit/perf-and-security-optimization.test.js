'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const assert = require('node:assert/strict');
const { Window } = require('happy-dom');

const {
  MAX_LLM_RESPONSE_CHARS,
  isSuspiciouslyAmplifiedTranslation,
  sanitizeLlmOutput,
  extractFirstJsonValue,
  parseBatchTranslationResponse,
  validateBatchTranslationItems,
} = require('../../src/adapters/translators/llm-batch-protocol');
const {
  validateCloudApiConfig,
  buildCloudApiRequest,
  probeCloudApiConnection,
  createCloudApiAdapter,
} = require('../../src/adapters/translators/cloud-api');
const { createLocalLlmAdapter } = require('../../src/adapters/translators/local-llm');
const { createProviderRegistry } = require('../../src/core/provider-registry');
const { createTranslationService } = require('../../src/core/translation-service');
const { createAntigravityThinkingTranslator } = require('../../src/adapters/antigravity/thinking-translator');
const { createObserverScheduler } = require('../../src/runtime/observer-scheduler');

function createManualTimers() {
  let nextId = 1;
  const tasks = new Map();
  return {
    delays: [],
    setTimer(fn, ms) {
      const id = nextId++;
      this.delays.push(ms);
      tasks.set(id, { fn, ms });
      return id;
    },
    clearTimer(id) {
      tasks.delete(id);
    },
    size() {
      return tasks.size;
    },
    async flushAll() {
      const pending = Array.from(tasks.entries());
      tasks.clear();
      const results = [];
      for (const [, entry] of pending) {
        results.push(entry.fn());
      }
      await Promise.all(results);
    },
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('ThinkingTranslator streaming-safe slot preservation: never aborts unchanged in-flight paragraph while tail streams and uses adaptive debounce', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0096', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const timers = createManualTimers();
    const calls = [];
    const deferredByText = new Map();
    const signalsByText = new Map();

    const translationService = {
      getCachedSync: () => null,
      getCacheSize: () => 0,
      getEffectiveProviderId: () => 'cloud-api',
      clearCache: () => {},
      bumpEpoch: () => {},
      abortAllPending: () => {},
      translateText(text, { signal } = {}) {
        calls.push(text);
        const def = createDeferred();
        deferredByText.set(text, def);
        signalsByText.set(text, signal);
        return def.promise;
      },
    };

    const translator = createAntigravityThinkingTranslator({
      targetDoc: doc,
      catalog: null,
      translationService,
      setTimer: (fn, ms) => timers.setTimer(fn, ms),
      clearTimer: (id) => timers.clearTimer(id),
    });

    const edit = doc.createElement('div');
    edit.className = 'cursor-edit';
    edit.innerHTML = '<div><p>First finalized paragraph.</p><p>Streaming tail one</p></div>';
    doc.body.appendChild(edit);

    // 1) Initial render uses short 50ms debounce
    translator.processCursorEdit(edit);
    assert.equal(timers.delays[0], 50, 'Fresh container should use 50ms initial debounce');
    const firstBatchPromise = timers.flushAll();
    await Promise.resolve();

    assert.deepEqual(calls, ['First finalized paragraph.', 'Streaming tail one']);
    const p0Signal = signalsByText.get('First finalized paragraph.');
    const p1OldSignal = signalsByText.get('Streaming tail one');
    assert.equal(p0Signal.aborted, false);
    assert.equal(p1OldSignal.aborted, false);

    // 2) Tail paragraph mutates while P0 is STILL in-flight -> ONLY P1 aborts, P0 survives untouched!
    edit.querySelector('div').innerHTML =
      '<p>First finalized paragraph.</p><p>Streaming tail two with more tokens.</p>';
    translator.processCursorEdit(edit);
    assert.equal(timers.delays[1], 150, 'Actively streaming container should use 150ms debounce');
    assert.equal(p0Signal.aborted, false, 'Unchanged finalized P0 MUST NOT be aborted during tail streaming');
    assert.equal(p1OldSignal.aborted, true, 'Mutated tail P1 MUST be aborted');

    // Start second batch (should ONLY send P1, NEVER re-send P0!)
    const secondBatchPromise = timers.flushAll();
    await Promise.resolve();
    assert.deepEqual(calls, [
      'First finalized paragraph.',
      'Streaming tail one',
      'Streaming tail two with more tokens.',
    ]);

    // Resolve old aborted P1 -> must NOT corrupt DOM; resolve surviving P0 -> paints immediately!
    deferredByText.get('Streaming tail one').resolve('폐기된 꼬리 번역');
    deferredByText.get('First finalized paragraph.').resolve('첫 번째 확정 문단입니다.');
    await firstBatchPromise;

    const wrap = edit.querySelector('.agy-ko-thought-wrap');
    assert.equal(wrap.children[0].textContent, '첫 번째 확정 문단입니다.');
    assert.equal(wrap.textContent.includes('폐기된 꼬리 번역'), false);

    // Now resolve P1 -> container reaches full completion & sets __agyLastSnapshot
    deferredByText.get('Streaming tail two with more tokens.').resolve('토큰이 추가된 꼬리 문단입니다.');
    await secondBatchPromise;
    assert.equal(wrap.children[1].textContent, '토큰이 추가된 꼬리 문단입니다.');
    assert.equal(
      translator.getHostState(edit).lastSnapshot,
      'First finalized paragraph.\n\nStreaming tail two with more tokens.'
    );

    // 3) Surviving-only update: P0 in-flight, P1 becomes Korean-only (no new pending slots) -> completes cleanly
    edit.querySelector('div').innerHTML = '<p>Second turn paragraph.</p><p>Draft tail</p>';
    translator.processCursorEdit(edit);
    const turn2Promise = timers.flushAll();
    await Promise.resolve();
    const turn2P0Sig = signalsByText.get('Second turn paragraph.');
    edit.querySelector('div').innerHTML = '<p>Second turn paragraph.</p><p>이미 한국어 문단</p>';
    translator.processCursorEdit(edit);
    assert.equal(turn2P0Sig.aborted, false);
    assert.equal(timers.size(), 0, 'No new debounce timer needed when only surviving job remains');
    deferredByText.get('Draft tail').resolve('폐기');
    deferredByText.get('Second turn paragraph.').resolve('두 번째 턴 문단입니다.');
    await turn2Promise;
    assert.equal(edit.querySelector('.agy-ko-thought-wrap').children[0].textContent, '두 번째 턴 문단입니다.');
    assert.equal(translator.getHostState(edit).lastSnapshot, 'Second turn paragraph.\n\n이미 한국어 문단');

    // 4) Explicit host abortCtrl.abort() cancels both surviving and newly added slot jobs
    edit.querySelector('div').innerHTML = '<p>Keep slot A.</p><p>Tail slot B.</p>';
    translator.processCursorEdit(edit);
    const pA = timers.flushAll();
    await Promise.resolve();
    edit.querySelector('div').innerHTML = '<p>Keep slot A.</p><p>Tail slot B updated.</p>';
    translator.processCursorEdit(edit);
    const pB = timers.flushAll();
    await Promise.resolve();
    assert.ok(translator.getHostState(edit).abortCtrl);
    translator.getHostState(edit).abortCtrl.abort();
    assert.equal(signalsByText.get('Keep slot A.').aborted, true);
    assert.equal(signalsByText.get('Tail slot B updated.').aborted, true);
    deferredByText.get('Keep slot A.').resolve('중단A');
    deferredByText.get('Tail slot B.').resolve('중단B1');
    deferredByText.get('Tail slot B updated.').resolve('중단B2');
    await Promise.all([pA, pB]);
    assert.equal(edit.querySelector('.agy-ko-thought-wrap').textContent.includes('중단A'), false);
    assert.equal(edit.querySelector('.agy-ko-thought-wrap').textContent.includes('중단B2'), false);
  } finally {
    win.happyDOM.close();
  }
}));

test('TranslationService runs batch fallback items in bounded parallel concurrency and optimizes internal flushCache', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0097', async () => {
  const registry = createProviderRegistry();
  let activeFallback = 0;
  let peakFallback = 0;
  const fallbackDeferreds = [];

  registry.registerProvider({
    id: 'parallel-fallback',
    label: 'Parallel Fallback',
    supportsRemote: true,
    maxConcurrency: 4,
    maxBatchItems: 6,
    maxBatchChars: 3000,
    batchWindowMs: 10,
    async translateBatch() {
      return null; // Simulate parse mismatch -> triggers fallback for all 4 items
    },
    async translate(text) {
      activeFallback += 1;
      peakFallback = Math.max(peakFallback, activeFallback);
      const def = createDeferred();
      fallbackDeferreds.push({ text, def });
      try {
        return await def.promise;
      } finally {
        activeFallback -= 1;
      }
    },
  });

  const savedValues = [];
  const storage = {
    getItem: () => null,
    setItem: (_k, v) => savedValues.push(v),
    removeItem: () => {},
  };

  const svc = createTranslationService({
    registry,
    storage,
    defaultProviderId: 'parallel-fallback',
    providerStorageKey: null,
  });

  const batchPromise = svc.translateTexts([
    'Alpha request one.',
    'Beta request two.',
    'Gamma request three.',
    'Delta request four.',
  ]);

  // Wait until fallback workers are all actively in-flight
  for (let i = 0; i < 20 && fallbackDeferreds.length < 4; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(peakFallback, 4, 'All 4 fallback items should run concurrently up to maxConcurrency=4');
  for (const item of fallbackDeferreds) {
    item.def.resolve(`번역됨: ${item.text}`);
  }
  const results = await batchPromise;
  assert.deepEqual(results, [
    '번역됨: Alpha request one.',
    '번역됨: Beta request two.',
    '번역됨: Gamma request three.',
    '번역됨: Delta request four.',
  ]);
  svc.flushCache();
  assert.equal(savedValues.length >= 1, true);
  assert.equal(JSON.parse(savedValues[savedValues.length - 1])['parallel-fallback\u0000Alpha request one.'], '번역됨: Alpha request one.');
  svc.dispose();

  // External sharedMemCache still filters invalid entries on flushCache
  const extMap = new Map([
    ['parallel-fallback\u0000Good text.', '정상 번역입니다.'],
    ['parallel-fallback\u0000Bad text.', 'No Hangul English only'],
  ]);
  const extSaved = [];
  const extSvc = createTranslationService({
    registry,
    storage: { getItem: () => null, setItem: (_k, v) => extSaved.push(v), removeItem: () => {} },
    defaultProviderId: 'parallel-fallback',
    providerStorageKey: null,
    sharedMemCache: extMap,
  });
  extSvc.flushCache();
  const extParsed = JSON.parse(extSaved[0]);
  assert.equal(extParsed['parallel-fallback\u0000Good text.'], '정상 번역입니다.');
  assert.equal('parallel-fallback\u0000Bad text.' in extParsed, false);
  extSvc.dispose();
}));

test('CloudApiAdapter optimizes reasoning_effort/thinkingConfig/JSON mode, raises maxConcurrency=4, and auto-caches HTTP 400 param fallbacks (bounded)', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0098', async () => {
  // 1) Request payload optimizations across OpenAI & Gemini models
  const gpt5BatchReq = buildCloudApiRequest(
    validateCloudApiConfig({ preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini' }),
    'Input JSON: ["Hi"]',
    { maxTokens: 1024, jsonMode: true }
  );
  const gpt5Body = JSON.parse(gpt5BatchReq.body);
  assert.equal(gpt5Body.reasoning_effort, 'minimal');
  assert.deepEqual(gpt5Body.response_format, { type: 'json_object' });

  const o3Req = buildCloudApiRequest(
    validateCloudApiConfig({ preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'o3-mini' }),
    'Hi',
    { maxTokens: 1024 }
  );
  assert.equal(JSON.parse(o3Req.body).reasoning_effort, 'low');

  const gpt4oReq = buildCloudApiRequest(
    validateCloudApiConfig({ preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' }),
    'Hi',
    { maxTokens: 512 }
  );
  assert.equal('reasoning_effort' in JSON.parse(gpt4oReq.body), false);

  const gemFlashBatchReq = buildCloudApiRequest(
    validateCloudApiConfig({
      preset: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.5-flash',
    }),
    'Input JSON: ["Hi"]',
    { maxTokens: 1024, jsonMode: true }
  );
  const gemFlashBody = JSON.parse(gemFlashBatchReq.body);
  assert.deepEqual(gemFlashBody.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  assert.equal(gemFlashBody.generationConfig.responseMimeType, 'application/json');

  const gemProReq = buildCloudApiRequest(
    validateCloudApiConfig({
      preset: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.5-pro',
    }),
    'Hi',
    { maxTokens: 1024 }
  );
  assert.deepEqual(JSON.parse(gemProReq.body).generationConfig.thinkingConfig, { thinkingBudget: 128 });

  // 2) HTTP 400 auto-fallback for reasoning_effort + response_format (both rejected in sequence -> 3rd attempt succeeds, cached!)
  const seenOpenAiPayloads = [];
  let currentCfg = {
    preset: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-5-strict',
    timeoutMs: 20000,
  };
  const adapter = createCloudApiAdapter({
    cloudApiConfigPort: { getCloudApiConfig: () => currentCfg },
    fetchFn: async (_url, init) => {
      const b = JSON.parse(init.body);
      seenOpenAiPayloads.push({
        hasEffort: 'reasoning_effort' in b,
        hasRespFmt: 'response_format' in b,
      });
      if ('reasoning_effort' in b) {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { message: 'Unsupported parameter: reasoning_effort' } }),
        };
      }
      if ('response_format' in b) {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { message: 'json_object response_format not supported' } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ translations: ['첫째입니다.', '둘째입니다.'] }) } }],
        }),
      };
    },
  });

  assert.equal(adapter.maxConcurrency, 4, 'CloudApiAdapter default maxConcurrency must be 4');
  const firstBatch = await adapter.translateBatch(['First item.', 'Second item.']);
  assert.deepEqual(firstBatch, ['첫째입니다.', '둘째입니다.']);
  assert.deepEqual(seenOpenAiPayloads, [
    { hasEffort: true, hasRespFmt: true },
    { hasEffort: false, hasRespFmt: true },
    { hasEffort: false, hasRespFmt: false },
  ]);

  // Second batch remembers BOTH omitted flags -> succeeds in 1 request with ZERO 400 retries!
  seenOpenAiPayloads.length = 0;
  const secondBatch = await adapter.translateBatch(['Third item.', 'Fourth item.']);
  assert.deepEqual(secondBatch, ['첫째입니다.', '둘째입니다.']);
  assert.deepEqual(seenOpenAiPayloads, [{ hasEffort: false, hasRespFmt: false }]);

  // 3) Bounded paramFallbackCache eviction (>64 models) & exhaustion error path
  for (let i = 0; i < 66; i++) {
    currentCfg = {
      preset: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: `gpt-5-evict-${i}`,
      timeoutMs: 20000,
    };
    const out = await adapter.translateBatch(['Item one.', 'Item two.']);
    assert.deepEqual(out, ['첫째입니다.', '둘째입니다.']);
  }

  // Probe HTTP 400 fallback for thinkingConfig & exhaustion failure
  let probeAttempts = 0;
  const gemProbe = await probeCloudApiConnection({
    config: {
      preset: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.5-flash',
      timeoutMs: 20000,
    },
    fetchFn: async (_url, init) => {
      probeAttempts += 1;
      const b = JSON.parse(init.body);
      if (b.generationConfig && 'thinkingConfig' in b.generationConfig) {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { message: 'thinkingBudget is not supported' } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ candidates: [{ content: { parts: [{ text: '준비 완료.' }] } }] }),
      };
    },
  });
  assert.equal(gemProbe.ok, true);
  assert.equal(probeAttempts, 2);

  // Exhaustion after 2 retries when 3rd response also fails
  const exhaustProbe = await probeCloudApiConnection({
    config: {
      preset: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: 'gemini-2.5-flash',
      timeoutMs: 20000,
    },
    fetchFn: async (_url, init) => {
      const b = JSON.parse(init.body);
      if (b.generationConfig && 'temperature' in b.generationConfig) {
        return { ok: false, status: 400, text: async () => 'temperature is unsupported' };
      }
      if (b.generationConfig && 'thinkingConfig' in b.generationConfig) {
        return { ok: false, status: 400, text: async () => 'thinkingConfig is unsupported' };
      }
      return { ok: false, status: 500, text: async () => 'Internal failure' };
    },
  });
  assert.equal(exhaustProbe.ok, false);
  assert.equal(exhaustProbe.status, 500);
}));

test('Security hardening: oversized response DoS cap, prompt-injection amplification guard, prototype guard, and expanded secret redaction', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0099', async () => {
  // S1: Oversized response (> MAX_LLM_RESPONSE_CHARS) fails closed
  const oversized = '가'.repeat(MAX_LLM_RESPONSE_CHARS + 10);
  assert.equal(sanitizeLlmOutput(oversized), '');
  assert.equal(extractFirstJsonValue(`{"translations":["${oversized}"]}`), null);

  // S2: Prompt-injection output amplification guard
  assert.equal(isSuspiciouslyAmplifiedTranslation('정상 번역입니다.', 'Normal translation.'), false);
  const amplifiedRant = '프롬프트 인젝션으로 생성된 매우 긴 비정상 출력입니다. '.repeat(30);
  assert.equal(isSuspiciouslyAmplifiedTranslation(amplifiedRant, 'Check file.'), true);

  const batchValidated = validateBatchTranslationItems(
    [amplifiedRant, '정상 번역입니다.'],
    [
      { sourceCheckText: 'Check file.', savedTokens: [], allPlaceholders: [] },
      { sourceCheckText: 'Normal line.', savedTokens: [], allPlaceholders: [] },
    ]
  );
  assert.deepEqual(batchValidated, ['', '정상 번역입니다.']);

  // CloudApiAdapter single translate rejects amplified output even on retry
  const cloudAmpAdapter = createCloudApiAdapter({
    cloudApiConfigPort: {
      getCloudApiConfig: () => ({
        preset: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        model: 'claude-sonnet-5-5',
        timeoutMs: 20000,
      }),
    },
    fetchFn: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ content: [{ type: 'text', text: amplifiedRant }] }),
    }),
  });
  assert.equal(await cloudAmpAdapter.translate('Check file.'), '');

  // LocalLlmAdapter single translate rejects amplified output
  const localAmpAdapter = createLocalLlmAdapter({
    llmConfigPort: {
      getLlmConfig: () => ({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'gemma3:4b',
        apiFormat: 'ollama',
        timeoutMs: 15000,
      }),
    },
    fetchFn: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ message: { content: amplifiedRant } }),
    }),
  });
  assert.equal(await localAmpAdapter.translate('Check file.'), '');

  // S3: Prototype property guard on parsed JSON
  Object.prototype.translations = ['오염된 프로토타입'];
  try {
    assert.equal(parseBatchTranslationResponse('{}', 1), null);
  } finally {
    delete Object.prototype.translations;
  }

  // S5: Zero-Raw-Echo on Cloud API HTTP error responses (raw secret body is never echoed)
  const redactedProbe = await probeCloudApiConnection({
    config: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 },
    fetchFn: async () => ({
      ok: false,
      status: 401,
      text: async () =>
        JSON.stringify({
          error: {
            message: 'Rejected gsk_secret123456 xai-token987654 x-api-key: rawSecretVal99',
          },
        }),
    }),
  });
  assert.equal(redactedProbe.ok, false);
  assert.equal(redactedProbe.reason.includes('gsk_secret123456'), false);
  assert.equal(redactedProbe.reason.includes('xai-token987654'), false);
  assert.equal(redactedProbe.reason.includes('rawSecretVal99'), false);
  assert.equal(redactedProbe.reason.includes('Rejected'), false);
  assert.match(redactedProbe.reason, /API 인증 실패 \(HTTP 401\)/);
}));

test('ObserverScheduler throttles default full-document scanAll to 120ms while keeping fastPass immediate', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-SEC-0100', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const timers = createManualTimers();
    let fastCalls = 0;
    let fullCalls = 0;

    const scheduler = createObserverScheduler({
      targetWin: win,
      targetDoc: doc,
      thinkingTranslator: {
        scanThoughtBlocks() {
          fastCalls += 1;
        },
      },
      onScanAll() {
        fullCalls += 1;
      },
      setTimeoutFn: (fn, ms) => timers.setTimer(fn, ms),
      clearTimeoutFn: (id) => timers.clearTimer(id),
      scanIntervalMs: 0,
    });

    scheduler.start();
    const fullBefore = fullCalls;
    const fastBefore = fastCalls;

    scheduler.scheduleCoalescedScan();
    assert.equal(timers.delays[timers.delays.length - 1], 120, 'Default full-document coalesced scan should throttle to 120ms');
    await Promise.resolve();
    assert.equal(fastCalls, fastBefore + 1, 'Fast pass should still execute immediately on microtask');
    assert.equal(fullCalls, fullBefore, 'Full document scan should wait for 120ms coalescing timer');

    await timers.flushAll();
    assert.equal(fullCalls, fullBefore + 1);
    scheduler.dispose();
  } finally {
    win.happyDOM.close();
  }
}));
