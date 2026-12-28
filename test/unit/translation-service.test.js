'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');
const assert = require('node:assert/strict');
const { createProviderRegistry } = require('../../src/core/provider-registry');
const { createTranslationService } = require('../../src/core/translation-service');
const { createLocalLlmAdapter } = require('../../src/adapters/translators/local-llm');
const {
  validateCustomProviderSpec,
  createCustomProviderAdapter,
} = require('../../src/adapters/translators/custom-provider');
const {
  STORAGE_KEYS,
  createStoragePort,
} = require('../../src/adapters/antigravity/storage-port');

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

test('TranslationService (D-0026, D-0032, D-0033): lowercase normalization, remote effective resolution without clobbering desired/pending custom provider, and epoch invalidation', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0061', async () => {
  const registry = createProviderRegistry();
  let googleCalls = 0;
  let localCalls = 0;

  registry.registerProvider({
    id: 'google-translate',
    label: 'Google 번역',
    supportsRemote: true,
    maxConcurrency: 4,
    async translate(text) {
      googleCalls += 1;
      return `[구글] ${text}`;
    },
  });
  registry.registerProvider({
    id: 'local-llm',
    label: '로컬 LLM',
    supportsRemote: false,
    maxConcurrency: 2,
    async translate(text) {
      localCalls += 1;
      return `[로컬] ${text}`;
    },
  });

  // 1) Remote environment with saved `LOCAL-LLM` (uppercase) normalizes to `local-llm`,
  //    keeps desiredProviderId === 'local-llm', and resolves effectiveProviderId === 'google-translate'
  const remoteStorage = createMemStorage({ 'ko-thought-provider': 'LOCAL-LLM' });
  const remoteSvc = createTranslationService({
    registry,
    storage: remoteStorage,
    defaultProviderId: 'google-translate',
    isRemoteEnv: true,
    saveDebounceMs: 10,
  });

  assert.equal(remoteSvc.getDesiredProviderId(), 'local-llm');
  assert.equal(remoteSvc.getEffectiveProviderId(), 'google-translate');
  assert.equal(remoteStorage.getItem('ko-thought-provider'), 'LOCAL-LLM');

  const out1 = await remoteSvc.translateText('Checking workbench bootstrap sequence.');
  assert.equal(out1, '[구글] Checking workbench bootstrap sequence.');
  assert.equal(googleCalls, 1);
  assert.equal(localCalls, 0);
  remoteSvc.dispose();

  // 2) F2: Pending custom provider id saved before custom store hydrates is NOT overwritten by default
  //    AND effectiveProviderId MUST be null (fail-closed: zero silent leak to google-translate!)
  const customStorage = createMemStorage({ 'ko-thought-provider': 'DEEPL-PRO' });
  const pendingSvc = createTranslationService({
    registry,
    storage: customStorage,
    defaultProviderId: 'google-translate',
    isRemoteEnv: false,
  });
  assert.equal(pendingSvc.getDesiredProviderId(), 'deepl-pro');
  assert.equal(pendingSvc.getPendingCustomProviderId(), 'deepl-pro');
  assert.equal(pendingSvc.getEffectiveProviderId(), null);

  // While pending/unregistered, translateText returns original text without leaking to google-translate
  const prevGoogleCalls = googleCalls;
  const untouched = await pendingSvc.translateText('Sensitive pending custom provider text.');
  assert.equal(untouched, 'Sensitive pending custom provider text.');
  assert.equal(googleCalls, prevGoogleCalls);

  registry.registerProvider({
    id: 'deepl-pro',
    label: 'DeepL Pro',
    supportsRemote: true,
    maxConcurrency: 2,
    async translate(text) {
      return `[딥엘] ${text}`;
    },
  });

  assert.equal(pendingSvc.getPendingCustomProviderId(), null);
  assert.equal(pendingSvc.getDesiredProviderId(), 'deepl-pro');
  assert.equal(pendingSvc.getEffectiveProviderId(), 'deepl-pro');

  // 2b) F2: Per-provider cache scoping prevents Google cache from polluting Local LLM / Custom Provider
  pendingSvc.setProvider('google-translate');
  const googleTranslated = await pendingSvc.translateText('Shared thought line for cache scope check.');
  assert.equal(googleTranslated, '[구글] Shared thought line for cache scope check.');
  pendingSvc.setProvider('local-llm');
  assert.equal(pendingSvc.getCachedSync('Shared thought line for cache scope check.'), null);
  const localTranslated = await pendingSvc.translateText('Shared thought line for cache scope check.');
  assert.equal(localTranslated, '[로컬] Shared thought line for cache scope check.');

  // 3) Epoch bump (D-0033) discards in-flight translation from older epoch so stale result never pollutes cache
  let releaseSlow;
  registry.registerProvider({
    id: 'slow-prov',
    label: 'Slow Provider',
    supportsRemote: true,
    maxConcurrency: 2,
    translate(text) {
      return new Promise((resolve) => {
        releaseSlow = () => resolve(`[구세대 번역] ${text}`);
      });
    },
  });
  pendingSvc.setProvider('slow-prov');
  const inflight = pendingSvc.translateText('Verifying stale epoch protection.');
  await new Promise((r) => setTimeout(r, 10));
  pendingSvc.clearCache(); // bumps epoch!
  releaseSlow();
  const staleRes = await inflight;
  // Stale result must NOT enter memCache of the new epoch
  assert.equal(pendingSvc.getCachedSync('Verifying stale epoch protection.'), null);
  assert.ok(typeof staleRes === 'string');

  // 4) F5: When local-llm or custom provider fails, MUST NOT silently fall back to google-translate (zero data leakage)
  let leakGoogleCalls = 0;
  const isoReg = createProviderRegistry();
  isoReg.registerProvider({
    id: 'google-translate',
    label: 'Google',
    supportsRemote: true,
    async translate(t) {
      leakGoogleCalls += 1;
      return `[유출] ${t}`;
    },
  });
  isoReg.registerProvider({
    id: 'local-llm',
    label: 'Local LLM',
    supportsRemote: false,
    async translate() {
      throw new Error('ECONNREFUSED');
    },
  });
  const isoSvc = createTranslationService({
    registry: isoReg,
    storage: createMemStorage({ 'ko-thought-provider': 'local-llm' }),
    defaultProviderId: 'google-translate',
  });
  const fallbackResult = await isoSvc.translateText('Private internal secret thought.');
  assert.equal(fallbackResult, 'Private internal secret thought.');
  assert.equal(leakGoogleCalls, 0, 'F5: Failed local-llm must NEVER silently leak text to google-translate');
  isoSvc.dispose();

  pendingSvc.dispose();
}));

test('Isolated StoragePort & LocalLlmAdapter: zero host nativeStorage access and loopback Ollama translation', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0062', async () => {
  let nativeStorageTouched = false;
  const fakeWin = {
    localStorage: createMemStorage(),
    nativeStorage: {
      async getItems() {
        nativeStorageTouched = true;
        return {};
      },
      async updateItems() {
        nativeStorageTouched = true;
      },
    },
  };

  const storage = createStoragePort({
    targetWin: fakeWin,
    initialSettings: {
      provider: 'local-llm',
      llmConfig: {
        baseUrl: 'http://127.0.0.1:11434',
        model: 'qwen2.5:7b',
        apiFormat: 'ollama',
        allowRemoteHttps: false,
        timeoutMs: 12000,
      },
    },
  });

  // v2.1.0 cache-only localStorage boundary: cache key persists, while security-sensitive provider key is ignored
  assert.equal(storage.setItem(STORAGE_KEYS.cache, '{"k":"v"}'), true);
  assert.equal(storage.getItem(STORAGE_KEYS.cache), '{"k":"v"}');
  assert.equal(storage.setItem(STORAGE_KEYS.provider, 'local-llm'), false);
  assert.equal(storage.getItem(STORAGE_KEYS.provider), null);
  assert.equal(storage.getInitialSettings().llmConfig.model, 'qwen2.5:7b');
  assert.equal(nativeStorageTouched, false, 'StoragePort must NEVER read or write host nativeStorage');

  const fetchCalls = [];
  const localLlmProvider = createLocalLlmAdapter({
    llmConfigPort: {
      getLlmConfig: () => storage.getInitialSettings().llmConfig,
    },
    async fetchFn(url, init) {
      fetchCalls.push({ url, body: JSON.parse(init.body) });
      return {
        ok: true,
        async json() {
          return { message: { content: '워크벤치 상태를 점검합니다.' } };
        },
      };
    },
  });

  const ko = await localLlmProvider.translate('Checking workbench status.');
  assert.equal(ko, '워크벤치 상태를 점검합니다.');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'http://127.0.0.1:11434/api/chat');
}));

test('CustomProviderAdapter (Rev6-F5 #2): Array bodyTemplate, single-pass {{text|sourceLang|targetLang}} ($& safe), and forbidden headers', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0063', async () => {
  // Forbidden & secret headers rejected case-insensitively
  for (const badHeader of [
    'Cookie',
    'HOST',
    'Sec-Fetch-Site',
    'Proxy-Authorization',
    'Origin',
    'Referer',
    'Authorization',
    'X-Api-Key',
    'X-Auth-Token',
  ]) {
    assert.throws(
      () =>
        validateCustomProviderSpec({
          id: 'bad-hdr',
          label: 'Bad',
          endpointUrl: 'https://api.example.com/v1',
          allowRemoteHttps: true,
          headers: { [badHeader]: 'evil' },
          bodyTemplate: { q: '{{text}}' },
          responsePath: 'data.text',
        }),
      /Forbidden HTTP header name/
    );
  }

  let capturedInit = null;
  const spec = validateCustomProviderSpec({
    id: 'array-gateway',
    label: 'Array Gateway',
    endpointUrl: 'https://api.example.com/translate',
    allowRemoteHttps: true,
    headers: { 'X-Client-App': 'ko-translator' },
    bodyTemplate: [
      {
        Text: '{{text}}',
        From: '{{sourceLang}}',
        To: '{{targetLang}}',
      },
    ],
    responsePath: '0.translations.0.text',
  });
  assert.equal(Array.isArray(spec.bodyTemplate), true);

  const adapter = createCustomProviderAdapter(spec, {
    async fetchFn(_url, init) {
      capturedInit = init;
      return {
        ok: true,
        async json() {
          return [{ translations: [{ text: '리터럴 {{targetLang}} 및 $& 보존 완료' }] }];
        },
      };
    },
  });

  // Input contains BOTH `$&` AND `{{targetLang}}` — single-pass interpolation MUST NOT double-expand `{{targetLang}}` to `'ko'`!
  const trickyInput = 'Check price $& and template literal {{targetLang}} now.';
  const result = await adapter.translate(trickyInput);
  assert.equal(result, '리터럴 {{targetLang}} 및 $& 보존 완료');

  const sentBody = JSON.parse(capturedInit.body);
  assert.deepEqual(sentBody, [
    {
      Text: 'Check price $& and template literal {{targetLang}} now.',
      From: 'en',
      To: 'ko',
    },
  ]);
}));

test('TranslationService (v3.2.9): shared inflight dedup with AbortSignal, ref-counted upstream abort, LRU cache promotion, and O(1) queue compaction', veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-UNIT-0064', async () => {
  const registry = createProviderRegistry();
  let translateCalls = 0;
  let lastUpstreamSignal = null;
  let resolveCurrent = null;
  let notifyStarted = null;
  const waitForNextCall = () =>
    new Promise((resolve) => {
      notifyStarted = resolve;
    });

  registry.registerProvider({
    id: 'mock-shared',
    label: 'Mock Shared',
    supportsRemote: true,
    maxConcurrency: 1,
    translate(text, ctx) {
      translateCalls += 1;
      lastUpstreamSignal = ctx.signal;
      return new Promise((resolve) => {
        resolveCurrent = (val) => resolve(val);
        if (ctx.signal) {
          ctx.signal.addEventListener('abort', () => resolve(''), { once: true });
        }
        if (notifyStarted) {
          const fn = notifyStarted;
          notifyStarted = null;
          fn();
        }
      });
    },
  });

  const memStore = new Map();
  const storage = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => memStore.set(k, v),
    removeItem: (k) => memStore.delete(k),
  };

  const svc = createTranslationService({
    registry,
    storage,
    defaultProviderId: 'mock-shared',
    maxCacheEntries: 4,
    saveDebounceMs: 5000,
  });

  try {
    // 1. Two concurrent callers with separate AbortSignals share 1 upstream call.
    //    Aborting only ctrlA immediately resolves caller A with source text while keeping upstream alive for caller B.
    const ctrlA = new AbortController();
    const ctrlB = new AbortController();
    const sentence = 'Inspecting shared inflight request deduplication behavior.';
    const started1 = waitForNextCall();
    const pA = svc.translateText(sentence, { signal: ctrlA.signal });
    const pB = svc.translateText(sentence, { signal: ctrlB.signal });
    await started1;
    assert.equal(translateCalls, 1, 'identical concurrent signal requests must deduplicate to 1 provider call');

    ctrlA.abort();
    const resA = await pA;
    assert.equal(resA, sentence, 'aborted caller A must resolve to original text immediately');
    assert.equal(lastUpstreamSignal.aborted, false, 'upstream must remain alive while caller B is still waiting');

    resolveCurrent('공유 인플라이트 중복 제거 동작을 점검합니다.');
    const resB = await pB;
    assert.equal(resB, '공유 인플라이트 중복 제거 동작을 점검합니다.');
    assert.equal(svc.getCachedSync(sentence), '공유 인플라이트 중복 제거 동작을 점검합니다.');

    // 2. When ALL waiters abort, upstream signal MUST abort too.
    const ctrlC = new AbortController();
    const ctrlD = new AbortController();
    const sentence2 = 'Verifying upstream abort propagation when all waiters cancel.';
    const started2 = waitForNextCall();
    const pC = svc.translateText(sentence2, { signal: ctrlC.signal });
    const pD = svc.translateText(sentence2, { signal: ctrlD.signal });
    await started2;
    assert.equal(translateCalls, 2);
    ctrlC.abort();
    assert.equal(lastUpstreamSignal.aborted, false, 'upstream stays active while second waiter remains');
    ctrlD.abort();
    assert.equal(lastUpstreamSignal.aborted, true, 'upstream MUST abort when final waiter cancels');
    assert.equal(await pC, sentence2);
    assert.equal(await pD, sentence2);

    // 3. LRU cache promotion: hitting oldest entry protects it from eviction when capacity (4) overflows.
    svc.clearCache();
    const cache = svc.getMemCache();
    const keys = [
      'First cached sentence for LRU test.',
      'Second cached sentence for LRU test.',
      'Third cached sentence for LRU test.',
      'Fourth cached sentence for LRU test.',
    ];
    for (let i = 0; i < keys.length; i++) {
      cache.set(`mock-shared\u0000${keys[i]}`, `번역된 캐시 문장 ${i + 1}번입니다.`);
    }
    assert.equal(svc.getCachedSync(keys[0]), '번역된 캐시 문장 1번입니다.');

    const fifth = 'Fifth sentence triggering LRU eviction check.';
    const started3 = waitForNextCall();
    const pFifth = svc.translateText(fifth);
    await started3;
    resolveCurrent('LRU 축출을 유발하는 다섯 번째 문장입니다.');
    await pFifth;

    assert.equal(svc.getCacheSize(), 4);
    assert.equal(svc.getCachedSync(keys[0]), '번역된 캐시 문장 1번입니다.', 'recently hit entry must survive LRU eviction');
    assert.equal(svc.getCachedSync(keys[1]), null, 'least-recently-used entry must be evicted first');
  } finally {
    svc.dispose();
  }
}));
