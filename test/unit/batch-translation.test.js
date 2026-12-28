'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('INT');
const assert = require('node:assert/strict');
const { Window } = require('happy-dom');

const { createProviderRegistry } = require('../../src/core/provider-registry');
const { createTranslationService } = require('../../src/core/translation-service');
const { createCloudApiAdapter, DEFAULT_CLOUD_API_CONFIG } = require('../../src/adapters/translators/cloud-api');
const { createLocalLlmAdapter } = require('../../src/adapters/translators/local-llm');
const { createAntigravityDictionaryCatalog } = require('../../src/adapters/antigravity/dictionaries');
const { createAntigravityThinkingTranslator } = require('../../src/adapters/antigravity/thinking-translator');
const {
  LLM_BATCH_SYSTEM_PROMPT,
  normalizeLlmTranslationInput,
  buildBatchTranslationUserPrompt,
  extractFirstJsonValue,
  parseBatchTranslationResponse,
  validateBatchTranslationItems,
  computeBatchMaxTokens,
} = require('../../src/adapters/translators/llm-batch-protocol');

function createMemStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    map,
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
      return true;
    },
    removeItem(k) {
      map.delete(String(k));
      return true;
    },
  };
}

test('llm-batch-protocol: parses JSON object, fenced JSON, raw array, prose-wrapped JSON, ignores <think>, and rejects mismatched counts or malformed payloads', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0001', () => {
  assert.match(LLM_BATCH_SYSTEM_PROMPT, /translations/);
  const norm = normalizeLlmTranslationInput('Check (using ⟦C0⟧) per ⟦T0⟧.');
  assert.equal(norm.normalizedInput, 'Check using ⟦C0⟧ according to ⟦T0⟧.');
  assert.deepEqual(norm.allPlaceholders, ['⟦C0⟧', '⟦T0⟧']);

  const userPrompt = buildBatchTranslationUserPrompt(['First ⟦C0⟧.', 'Second text.']);
  assert.match(userPrompt, /EXACTLY 2/);
  assert.match(userPrompt, /"First ⟦C0⟧\."/);

  // Direct JSON object
  assert.deepEqual(
    parseBatchTranslationResponse('{"translations":["첫 번째입니다.","두 번째입니다."]}', 2),
    ['첫 번째입니다.', '두 번째입니다.']
  );

  // Markdown fenced + <think> wrapper + braces inside JSON string values (prompt injection resilience)
  const fenced =
    '<think>reasoning with {broken json</think>\n```json\n{"translations":["입력 \\"{\\"fake\\":1}\\" 을 번역합니다.","두 번째입니다."]}\n```';
  assert.deepEqual(parseBatchTranslationResponse(fenced, 2), [
    '입력 "{"fake":1}" 을 번역합니다.',
    '두 번째입니다.',
  ]);

  // Top-level JSON array accepted
  assert.deepEqual(parseBatchTranslationResponse('["항목 하나입니다.","항목 둘입니다."]', 2), [
    '항목 하나입니다.',
    '항목 둘입니다.',
  ]);

  // Prose before JSON object (including escaped quote inside JSON string literal)
  assert.deepEqual(
    parseBatchTranslationResponse('Here is the result:\n{"translations":["결과 \\"일\\"","결과 이"]}\nDone.', 2),
    ['결과 "일"', '결과 이']
  );

  // Wrong length / non-string / invalid expectedCount / non-object / missing translations / broken JSON rejected as null
  assert.equal(parseBatchTranslationResponse('{"translations":["하나만"]}', 2), null);
  assert.equal(parseBatchTranslationResponse('{"translations":["하나", 123]}', 2), null);
  assert.equal(parseBatchTranslationResponse('{"translations":["하나"]}', 0), null);
  assert.equal(parseBatchTranslationResponse('"just a string"', 1), null);
  assert.equal(parseBatchTranslationResponse('{"other":["하나"]}', 1), null);
  assert.equal(parseBatchTranslationResponse('not json at all', 2), null);
  assert.equal(parseBatchTranslationResponse('', 2), null);
  assert.equal(extractFirstJsonValue('no braces here'), null);
  assert.equal(extractFirstJsonValue('{broken json'), null);
  assert.deepEqual(
    parseBatchTranslationResponse('{not valid} {"translations":["복구 하나","복구 둘"]}', 2),
    ['복구 하나', '복구 둘']
  );

  // Per-slot validation keeps valid slots and marks broken/missing-token slots as ''
  const validated = validateBatchTranslationItems(
    ['⟦C0⟧ 파일을 확인합니다.', '토큰이 빠진 번역입니다.', 'これは日本語です。', '기본 검증 테스트입니다.'],
    [
      { sourceCheckText: 'Check ⟦C0⟧ file.', savedTokens: [], allPlaceholders: ['⟦C0⟧'] },
      { sourceCheckText: 'Update ⟦C0⟧ file.', savedTokens: [], allPlaceholders: ['⟦C0⟧'] },
      { sourceCheckText: 'Run tests now.', savedTokens: [], allPlaceholders: [] },
      undefined,
    ]
  );
  assert.deepEqual(validated, ['⟦C0⟧ 파일을 확인합니다.', '', '', '기본 검증 테스트입니다.']);

  // Conservative token budget cap <= 4096 + default call
  assert.equal(computeBatchMaxTokens(), 1024);
  assert.equal(computeBatchMaxTokens({ totalChars: 100, itemCount: 2, needsThinkingHeadroom: false }), 1024);
  assert.equal(computeBatchMaxTokens({ totalChars: 100, itemCount: 2, needsThinkingHeadroom: true }), 2048);
  assert.equal(computeBatchMaxTokens({ totalChars: 5000, itemCount: 10, needsThinkingHeadroom: true }), 4096);
  assert.equal(computeBatchMaxTokens({ totalChars: 5000, itemCount: 10, needsThinkingHeadroom: false }), 4096);

  // Provider registry default batch limits for providers implementing translateBatch without explicit caps
  const defaultReg = createProviderRegistry();
  const regBatchProv = defaultReg.registerProvider({
    id: 'default-batch-caps',
    label: 'Default Batch Caps',
    async translate(t) {
      return t;
    },
    async translateBatch(ts) {
      return ts;
    },
  });
  assert.equal(regBatchProv.maxBatchItems, 8);
  assert.equal(regBatchProv.maxBatchChars, 3000);
  assert.equal(regBatchProv.batchWindowMs, 25);
  const regSingleProv = defaultReg.registerProvider({
    id: 'single-only',
    label: 'Single Only',
    async translate(t) {
      return t;
    },
  });
  assert.equal(regSingleProv.maxBatchItems, 1);
  assert.equal(regSingleProv.translateBatch, null);
}));

test('CloudApiAdapter.translateBatch sends 1 HTTP request for multi-item batches across Anthropic, OpenAI, Gemini, and OpenAI-compat with HTTP 400 temperature retry', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0002', async () => {
  const requests = [];
  let currentCfg = {
    preset: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-5-5',
    timeoutMs: 20000,
  };

  let failFirstOpenAiTemp = true;
  const adapter = createCloudApiAdapter({
    cloudApiConfigPort: { getCloudApiConfig: () => currentCfg },
    async fetchFn(url, init) {
      const body = JSON.parse(init.body);
      requests.push({ url, init, body });

      if (currentCfg.preset === 'anthropic') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    translations: [
                      '⟦C0⟧ 설정을 점검합니다.',
                      '⟦T0⟧ 테스트를 실행합니다.',
                      '최종 결과를 확인합니다.',
                    ],
                  }),
                },
              ],
            };
          },
        };
      }

      if (currentCfg.preset === 'gemini') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              candidates: [
                {
                  content: {
                    parts: [
                      { thought: true, text: 'internal reasoning' },
                      {
                        text: '```json\n{"translations":["첫 번째 문단입니다.","두 번째 문단입니다."]}\n```',
                      },
                    ],
                  },
                },
              ],
            };
          },
        };
      }

      // OpenAI-compat temperature 400 auto-retry test
      if (currentCfg.preset === 'openai-compat' && failFirstOpenAiTemp) {
        failFirstOpenAiTemp = false;
        return {
          ok: false,
          status: 400,
          async text() {
            return JSON.stringify({ error: { message: 'temperature is not supported for this model' } });
          },
        };
      }

      return {
        ok: true,
        status: 200,
        async json() {
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    translations: ['첫 번째 배치 항목입니다.', '두 번째 배치 항목입니다.'],
                  }),
                },
              },
            ],
          };
        },
      };
    },
  });

  assert.equal(typeof adapter.translateBatch, 'function');
  assert.ok(adapter.maxBatchItems >= 4);
  assert.ok(adapter.maxBatchChars >= 2000);

  // 1) Anthropic Claude Sonnet 5.5 batch of 3 items -> 1 HTTP POST
  const anthOut = await adapter.translateBatch(
    ['Inspect ⟦C0⟧ config.', 'Run ⟦T0⟧ tests.', 'Verify final output.'],
    {
      items: [
        { cleanText: 'Inspect ⟦C0⟧ config.', savedTokens: [] },
        { cleanText: 'Run `npm test` tests.', savedTokens: ['`npm test`'] },
        { cleanText: 'Verify final output.', savedTokens: [] },
      ],
    }
  );
  assert.deepEqual(anthOut, [
    '⟦C0⟧ 설정을 점검합니다.',
    '⟦T0⟧ 테스트를 실행합니다.',
    '최종 결과를 확인합니다.',
  ]);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(requests[0].body.system, LLM_BATCH_SYSTEM_PROMPT);
  assert.equal(requests[0].body.temperature, undefined);
  assert.ok(requests[0].body.max_tokens >= 2048 && requests[0].body.max_tokens <= 4096);

  // 2) Gemini batch -> filters thought parts and parses fenced JSON
  currentCfg = {
    preset: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    timeoutMs: 20000,
  };
  const gemOut = await adapter.translateBatch(['First paragraph here.', 'Second paragraph here.']);
  assert.deepEqual(gemOut, ['첫 번째 문단입니다.', '두 번째 문단입니다.']);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.systemInstruction.parts[0].text, LLM_BATCH_SYSTEM_PROMPT);

  // 3) OpenAI-compat batch -> retries once without temperature on HTTP 400 temperature error
  currentCfg = {
    preset: 'openai-compat',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'vendor/custom-chat',
    timeoutMs: 20000,
  };
  const compatOut = await adapter.translateBatch(['First batch item.', 'Second batch item.']);
  assert.deepEqual(compatOut, ['첫 번째 배치 항목입니다.', '두 번째 배치 항목입니다.']);
  assert.equal(requests.length, 4);
  assert.equal(requests[2].body.temperature, 0);
  assert.equal(requests[3].body.temperature, undefined);

  // 4) OpenAI standard batch + edge cases (empty array, 1-item delegation, aborted signal)
  currentCfg = { ...DEFAULT_CLOUD_API_CONFIG, model: 'gpt-5-mini' };
  const openAiOut = await adapter.translateBatch(['First batch item.', 'Second batch item.']);
  assert.deepEqual(openAiOut, ['첫 번째 배치 항목입니다.', '두 번째 배치 항목입니다.']);
  assert.equal(requests.length, 5);
  assert.equal(requests[4].body.messages[0].content, LLM_BATCH_SYSTEM_PROMPT);

  assert.deepEqual(await adapter.translateBatch([]), []);
  const abortedAc = new AbortController();
  abortedAc.abort();
  assert.deepEqual(await adapter.translateBatch(['One.', 'Two.'], { signal: abortedAc.signal }), ['', '']);
  assert.equal(requests.length, 5);
  const singleDelegated = await adapter.translateBatch(['Single delegated text.']);
  assert.equal(singleDelegated.length, 1);
  assert.equal(requests.length, 6);
}));

test('LocalLlmAdapter.translateBatch sends 1 chat request for Ollama and OpenAI-compat local endpoints', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0003', async () => {
  const calls = [];
  let apiFormat = 'ollama';
  const adapter = createLocalLlmAdapter({
    llmConfigPort: {
      getLlmConfig: () => ({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'gemma3:4b',
        apiFormat,
        allowRemoteHttps: false,
        timeoutMs: 15000,
      }),
    },
    async fetchFn(url, init) {
      const body = JSON.parse(init.body);
      calls.push({ url, body });
      if (apiFormat === 'ollama') {
        return {
          ok: true,
          async json() {
            return { message: { content: '{"translations":["로컬 첫 번째입니다.","로컬 두 번째입니다."]}' } };
          },
        };
      }
      return {
        ok: true,
        async json() {
          return {
            choices: [{ message: { content: '{"translations":["호환 첫 번째입니다.","호환 두 번째입니다."]}' } }],
          };
        },
      };
    },
  });

  const outOllama = await adapter.translateBatch(['Local first item.', 'Local second item.']);
  assert.deepEqual(outOllama, ['로컬 첫 번째입니다.', '로컬 두 번째입니다.']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(calls[0].body.messages[0].content, LLM_BATCH_SYSTEM_PROMPT);

  apiFormat = 'openai';
  const outOpenAi = await adapter.translateBatch(['Compat first item.', 'Compat second item.']);
  assert.deepEqual(outOpenAi, ['호환 첫 번째입니다.', '호환 두 번째입니다.']);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'http://127.0.0.1:11434/v1/chat/completions');

  assert.deepEqual(await adapter.translateBatch([]), []);
  const ac = new AbortController();
  ac.abort();
  assert.deepEqual(await adapter.translateBatch(['A.', 'B.'], { signal: ac.signal }), ['', '']);
  const singleOut = await adapter.translateBatch(['Local single item.']);
  assert.equal(singleOut.length, 1);
  assert.equal(calls.length, 3);

  // Non-JSON response returns null to trigger graceful single-item fallback
  const badJsonAdapter = createLocalLlmAdapter({
    llmConfigPort: {
      getLlmConfig: () => ({
        baseUrl: 'http://127.0.0.1:11434',
        model: 'gemma3:4b',
        apiFormat: 'ollama',
        allowRemoteHttps: false,
        timeoutMs: 15000,
      }),
    },
    async fetchFn() {
      return {
        ok: true,
        async json() {
          return { message: { content: 'plain text not json' } };
        },
      };
    },
  });
  assert.equal(await badJsonAdapter.translateBatch(['Alpha one.', 'Beta two.']), null);
}));

test('TranslationService batch coalescing: groups concurrent calls, deduplicates duplicates, chunks by maxBatchItems/maxBatchChars, keeps 1-item on single path, and caches results', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0004', async () => {
  const registry = createProviderRegistry();
  const batchCalls = [];
  const singleCalls = [];

  registry.registerProvider({
    id: 'cloud-api',
    label: 'Cloud Mock',
    supportsRemote: true,
    maxConcurrency: 2,
    maxBatchItems: 3,
    maxBatchChars: 256,
    batchWindowMs: 15,
    async translate(text) {
      singleCalls.push(text);
      return `[단건] ${text}`;
    },
    async translateBatch(texts) {
      batchCalls.push(texts.slice());
      return texts.map((t, idx) => `[배치${idx}] ${t}`);
    },
  });

  const svc = createTranslationService({
    registry,
    storage: createMemStorage({ 'ko-thought-provider': 'cloud-api' }),
    defaultProviderId: 'cloud-api',
  });

  try {
    // 1) 4 concurrent calls with 1 duplicate -> 3 unique items -> exactly 1 batch call (maxBatchItems=3), 0 single calls!
    const res1 = await svc.translateTexts([
      'First thought block.',
      'Second thought block.',
      'First thought block.',
      'Third thought block.',
    ]);
    assert.deepEqual(res1, [
      '[배치0] First thought block.',
      '[배치1] Second thought block.',
      '[배치0] First thought block.',
      '[배치2] Third thought block.',
    ]);
    assert.equal(batchCalls.length, 1);
    assert.equal(batchCalls[0].length, 3);
    assert.equal(singleCalls.length, 0);

    // 2) Cached items resolve immediately without hitting provider again
    const cachedRes = await svc.translateTexts(['First thought block.', 'Second thought block.']);
    assert.deepEqual(cachedRes, ['[배치0] First thought block.', '[배치1] Second thought block.']);
    assert.equal(batchCalls.length, 1);

    // 3) Single uncached item routes to plain translate() (zero JSON batch overhead)
    const singleRes = await svc.translateText('Lonely single paragraph here.');
    assert.equal(singleRes, '[단건] Lonely single paragraph here.');
    assert.equal(singleCalls.length, 1);
    assert.equal(batchCalls.length, 1);

    // 4) Chunking by maxBatchChars (256): two 150-char items cannot fit in one 256-char batch
    const longA =
      'Checking alpha service configuration carefully across all modules and verifying every single invariant before starting the full pipeline run now.';
    const longB =
      'Checking beta service configuration carefully across all modules and verifying every single invariant before starting the full pipeline run next.';
    assert.ok(longA.length > 130 && longB.length > 130 && longA.length + longB.length > 256);
    const chunkedRes = await Promise.all([svc.translateText(longA), svc.translateText(longB)]);
    assert.equal(chunkedRes[0], `[단건] ${longA}`);
    assert.equal(chunkedRes[1], `[단건] ${longB}`);
    assert.equal(singleCalls.length, 3);

    // 5) Oversized single item (>= maxBatchChars 256) bypasses batch buffer directly to single path
    const oversized =
      'Inspecting an unusually long thought paragraph that intentionally exceeds the configured batch character budget so that it bypasses the batch coalescer cleanly without delaying or bloating concurrent requests across all modules and verification suites in this build.';
    assert.ok(oversized.length >= 256);
    assert.equal(await svc.translateText(oversized), `[단건] ${oversized}`);
    assert.equal(singleCalls.length, 4);

    // 6) translateTexts edge cases
    assert.deepEqual(await svc.translateTexts([]), []);
    assert.deepEqual(await svc.translateTexts(null), []);
  } finally {
    svc.dispose();
  }
}));

test('TranslationService batch resilience: partial invalid slot falls back to single only for failed slot, parse mismatch falls back cleanly, and HTTP/429 error does NOT amplify into N single calls', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0005', async () => {
  const registry = createProviderRegistry();
  const errors = [];
  let mode = 'partial';
  let batchCount = 0;
  let singleCount = 0;

  registry.registerProvider({
    id: 'cloud-api',
    label: 'Cloud Resilience Mock',
    supportsRemote: true,
    maxConcurrency: 2,
    maxBatchItems: 6,
    maxBatchChars: 3000,
    batchWindowMs: 10,
    async translate(text) {
      singleCount += 1;
      return `[복구] ${text}`;
    },
    async translateBatch(texts) {
      batchCount += 1;
      if (mode === 'partial') {
        // Slot 1 returns '' (invalid/missing token), slots 0 and 2 are valid
        return [`[배치OK] ${texts[0]}`, '', `[배치OK] ${texts[2]}`];
      }
      if (mode === 'parse-null') {
        return null;
      }
      throw new Error('API 호출 한도 초과 (HTTP 429)');
    },
  });

  const svc = createTranslationService({
    registry,
    storage: createMemStorage({ 'ko-thought-provider': 'cloud-api' }),
    defaultProviderId: 'cloud-api',
    onTranslationError: (err, id) => errors.push({ msg: err.message, id }),
  });

  try {
    // 1) Partial failure: 2 valid slots cached from batch, ONLY slot 1 falls back to single translate()
    mode = 'partial';
    const rPartial = await svc.translateTexts([
      'Alpha item checking status.',
      'Beta item missing token.',
      'Gamma item verifying state.',
    ]);
    assert.deepEqual(rPartial, [
      '[배치OK] Alpha item checking status.',
      '[복구] Beta item missing token.',
      '[배치OK] Gamma item verifying state.',
    ]);
    assert.equal(batchCount, 1);
    assert.equal(singleCount, 1);

    // 2) JSON parse failure (returns null): falls back to single translate() for the items in the batch
    mode = 'parse-null';
    const rNull = await svc.translateTexts(['Delta item one.', 'Epsilon item two.']);
    assert.deepEqual(rNull, ['[복구] Delta item one.', '[복구] Epsilon item two.']);
    assert.equal(batchCount, 2);
    assert.equal(singleCount, 3);

    // 3) Transport/429 error: surfaces error ONCE and does NOT fan out N single calls!
    mode = 'http-429';
    const r429 = await svc.translateTexts(['Zeta rate limited.', 'Eta rate limited.', 'Theta rate limited.']);
    assert.deepEqual(r429, ['Zeta rate limited.', 'Eta rate limited.', 'Theta rate limited.']);
    assert.equal(batchCount, 3);
    assert.equal(singleCount, 3, 'HTTP 429 error MUST NOT amplify into single-item retry calls');
    assert.equal(errors.length, 1);
    assert.match(errors[0].msg, /429/);
  } finally {
    svc.dispose();
  }
}));

test('TranslationService batch cancellation & epoch fencing: aborting 1 of 2 callers keeps batch alive, aborting all cancels upstream signal, and epoch bump discards stale batch results', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0006', async () => {
  const registry = createProviderRegistry();
  let lastBatchSignal = null;
  let releaseBatch = null;
  let batchStarts = 0;

  registry.registerProvider({
    id: 'cloud-api',
    label: 'Cloud Cancel Mock',
    supportsRemote: true,
    maxConcurrency: 2,
    maxBatchItems: 6,
    maxBatchChars: 3000,
    batchWindowMs: 10,
    async translate(t) {
      return `[단건] ${t}`;
    },
    translateBatch(texts, ctx) {
      batchStarts += 1;
      lastBatchSignal = ctx.signal;
      return new Promise((resolve) => {
        releaseBatch = () => resolve(texts.map((t) => `[배치완료] ${t}`));
        if (ctx.signal) {
          ctx.signal.addEventListener('abort', () => resolve(texts.map(() => '')), { once: true });
        }
      });
    },
  });

  const svc = createTranslationService({
    registry,
    storage: createMemStorage({ 'ko-thought-provider': 'cloud-api' }),
    defaultProviderId: 'cloud-api',
  });

  try {
    // 1) Aborting 1 of 2 callers in the same batch MUST NOT abort upstream batch signal
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = svc.translateText('Cancel test item one.', { signal: ac1.signal });
    const p2 = svc.translateText('Cancel test item two.', { signal: ac2.signal });

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(batchStarts, 1);
    assert.equal(lastBatchSignal.aborted, false);

    ac1.abort();
    assert.equal(await p1, 'Cancel test item one.');
    assert.equal(lastBatchSignal.aborted, false, 'Upstream batch must remain alive while caller 2 is active');

    releaseBatch();
    assert.equal(await p2, '[배치완료] Cancel test item two.');
    assert.equal(svc.getCachedSync('Cancel test item one.'), null, 'Aborted item must NOT be cached');
    assert.equal(svc.getCachedSync('Cancel test item two.'), '[배치완료] Cancel test item two.');

    // 2) Aborting ALL callers cancels upstream batch signal immediately
    const ac3 = new AbortController();
    const ac4 = new AbortController();
    const p3 = svc.translateText('Abort all item three.', { signal: ac3.signal });
    const p4 = svc.translateText('Abort all item four.', { signal: ac4.signal });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(batchStarts, 2);
    ac3.abort();
    assert.equal(lastBatchSignal.aborted, false);
    ac4.abort();
    assert.equal(lastBatchSignal.aborted, true, 'Upstream batch signal must abort when all callers abort');
    assert.deepEqual(await Promise.all([p3, p4]), ['Abort all item three.', 'Abort all item four.']);

    // 3) Epoch bump while in-flight prevents stale batch results from polluting cache
    const p5 = svc.translateText('Epoch fence item five.');
    const p6 = svc.translateText('Epoch fence item six.');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(batchStarts, 3);
    svc.bumpEpoch();
    releaseBatch();
    await Promise.all([p5, p6]);
    assert.equal(svc.getCachedSync('Epoch fence item five.'), null);
    assert.equal(svc.getCachedSync('Epoch fence item six.'), null);

    // 4) Epoch bump while items are still buffered in pendingBatch resolves them immediately with 0 API calls
    const pBuf1 = svc.translateText('Buffered epoch item seven.');
    const pBuf2 = svc.translateText('Buffered epoch item eight.');
    svc.bumpEpoch();
    assert.deepEqual(await Promise.all([pBuf1, pBuf2]), ['Buffered epoch item seven.', 'Buffered epoch item eight.']);
    assert.equal(batchStarts, 3);

    // 5) Aborting all buffered items before batchWindowMs fires makes 0 API calls
    const acBuf1 = new AbortController();
    const acBuf2 = new AbortController();
    const pAb1 = svc.translateText('Buffered abort item nine.', { signal: acBuf1.signal });
    const pAb2 = svc.translateText('Buffered abort item ten.', { signal: acBuf2.signal });
    acBuf1.abort();
    acBuf2.abort();
    assert.deepEqual(await Promise.all([pAb1, pAb2]), ['Buffered abort item nine.', 'Buffered abort item ten.']);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(batchStarts, 3);

    // 6) Queued batch degraded to 1 active item routes cleanly to single-item translate()
    let releaseBlocker = null;
    let singleFallbackCalls = 0;
    const seqReg = createProviderRegistry();
    seqReg.registerProvider({
      id: 'seq-batch',
      label: 'Seq Batch',
      supportsRemote: true,
      maxConcurrency: 1,
      maxBatchItems: 2,
      maxBatchChars: 3000,
      batchWindowMs: 5,
      async translate(t) {
        singleFallbackCalls += 1;
        if (t.includes('throw-single')) throw new Error('single boom');
        return `[단건전환] ${t}`;
      },
      translateBatch(texts) {
        return new Promise((resolve) => {
          releaseBlocker = () => resolve(texts.map((t) => `[선행] ${t}`));
        });
      },
    });
    const seqErrors = [];
    const seqSvc = createTranslationService({
      registry: seqReg,
      storage: createMemStorage({ 'ko-thought-provider': 'seq-batch' }),
      defaultProviderId: 'seq-batch',
      onTranslationError: (err) => seqErrors.push(err.message),
    });
    try {
      // Fill concurrency slot 1 with first full batch of 2
      const b1 = Promise.all([seqSvc.translateText('Blocker alpha one.'), seqSvc.translateText('Blocker beta two.')]);
      // Queue second full batch of 2, then abort 1 of its items while queued
      const acQ = new AbortController();
      const q1 = seqSvc.translateText('Queued abort gamma.', { signal: acQ.signal });
      const q2 = seqSvc.translateText('Queued survivor delta.');
      acQ.abort();
      assert.equal(await q1, 'Queued abort gamma.');
      // Release first batch so queued batch starts with only 1 live item -> routes to translate()
      await new Promise((r) => setTimeout(r, 15));
      releaseBlocker();
      await b1;
      assert.equal(await q2, '[단건전환] Queued survivor delta.');
      assert.equal(singleFallbackCalls, 1);

      // Single-item error path inside runSingleItemTranslation reports error and returns original text
      const errOut = await seqSvc.translateText('Trigger throw-single error path.');
      assert.equal(errOut, 'Trigger throw-single error path.');
      assert.equal(seqErrors.length, 1);
      assert.match(seqErrors[0], /single boom/);
    } finally {
      seqSvc.dispose();
    }
  } finally {
    svc.dispose();
  }
}));

test('End-to-end ThinkingTranslator + TranslationService + CloudApiAdapter: multi-paragraph & list Thinking block sends 1 single Claude API call instead of 5', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-INT-0007', async () => {
  const win = new Window({ url: 'http://127.0.0.1:4242/' });
  try {
    const doc = win.document;
    const block = doc.createElement('div');
    block.className = 'cursor-edit';
    const inner = doc.createElement('div');

    const p1 = doc.createElement('p');
    p1.innerHTML = 'Inspecting <code>cloud-api.js</code> request flow.';
    const p2 = doc.createElement('p');
    p2.textContent = 'Planning batch translation architecture carefully.';
    const ul = doc.createElement('ul');
    for (const txt of [
      'Collect all pending blocks together.',
      'Send a single structured JSON payload.',
      'Validate every token and cache results.',
    ]) {
      const li = doc.createElement('li');
      li.textContent = txt;
      ul.appendChild(li);
    }
    inner.appendChild(p1);
    inner.appendChild(p2);
    inner.appendChild(ul);
    block.appendChild(inner);
    doc.body.appendChild(block);

    const httpCalls = [];
    const cloudAdapter = createCloudApiAdapter({
      cloudApiConfigPort: {
        getCloudApiConfig: () => ({
          preset: 'anthropic',
          baseUrl: 'https://api.anthropic.com',
          model: 'claude-sonnet-5-5',
          timeoutMs: 20000,
        }),
      },
      async fetchFn(url, init) {
        const body = JSON.parse(init.body);
        httpCalls.push({ url, body });
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    translations: [
                      '⟦C0⟧ 요청 흐름을 점검합니다.',
                      '배치 번역 아키텍처를 신중하게 설계합니다.',
                      '대기 중인 모든 블록을 함께 수집합니다.',
                      '단일 구조화 JSON 페이로드를 전송합니다.',
                      '모든 토큰을 검증하고 결과를 캐시합니다.',
                    ],
                  }),
                },
              ],
            };
          },
        };
      },
    });

    const registry = createProviderRegistry();
    registry.registerProvider(cloudAdapter);
    const service = createTranslationService({
      registry,
      storage: createMemStorage({ 'ko-thought-provider': 'cloud-api' }),
      defaultProviderId: 'cloud-api',
    });

    const translator = createAntigravityThinkingTranslator({
      targetDoc: doc,
      catalog: createAntigravityDictionaryCatalog(),
      translationService: service,
      getTranslateThinkingEnabled: () => true,
      isDisposed: () => false,
    });

    translator.scanThoughtBlocks();
    await new Promise((resolve) => setTimeout(resolve, 260));

    assert.equal(httpCalls.length, 1, 'All 5 paragraphs + list items MUST be sent in 1 single API call');
    assert.equal(httpCalls[0].url, 'https://api.anthropic.com/v1/messages');

    const wrap = block.querySelector('.agy-ko-thought-wrap');
    assert.ok(wrap);
    assert.match(wrap.textContent, /cloud-api\.js/);
    assert.match(wrap.textContent, /요청 흐름을 점검합니다/);
    assert.match(wrap.textContent, /배치 번역 아키텍처를 신중하게 설계합니다/);
    assert.match(wrap.textContent, /단일 구조화 JSON 페이로드를 전송합니다/);
    assert.equal(wrap.querySelectorAll('li').length, 3);

    service.dispose();
  } finally {
    win.happyDOM.close();
  }
}));
