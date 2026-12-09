'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const endpointValidator = require('../../src/adapters/translators/endpoint-validator');
const cloudApi = require('../../src/adapters/translators/cloud-api');
const { createTranslationService } = require('../../src/core/translation-service');
const { createDisposableRegistry } = require('../../src/core/disposable-registry');
const tokenizer = require('../../src/core/text-tokenizer');
const localLlm = require('../../src/adapters/translators/local-llm');
const customProvider = require('../../src/adapters/translators/custom-provider');
const gmFetch = require('../../src/adapters/translators/gm-fetch');
const { createDictionaryCatalog } = require('../../src/core/dictionary-port');
const providerRegistry = require('../../src/core/provider-registry');
const defaultProviders = require('../../src/adapters/translators/default-providers');
const googleTranslate = require('../../src/adapters/translators/google-translate');

function makeJsonResponse(body, { ok = true, status = 200 } = {}) {
  const textVal = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok,
    status,
    async text() {
      return textVal;
    },
    async json() {
      return typeof body === 'string' ? JSON.parse(body) : body;
    },
  };
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    _map: map,
  };
}

/* ============================================================================
 * 1. src/adapters/translators/endpoint-validator.js
 * ============================================================================ */

test('endpoint-validator: string helpers and IPv4/IPv6 parsers', () => {
  assert.equal(endpointValidator.stripTrailingSlashes(''), '');
  assert.equal(endpointValidator.stripTrailingSlashes(null), '');
  assert.equal(endpointValidator.stripTrailingSlashes('https://example.com'), 'https://example.com');
  assert.equal(endpointValidator.stripTrailingSlashes('https://example.com///'), 'https://example.com');

  assert.equal(endpointValidator.stripBracketsAndTrailingDots(''), '');
  assert.equal(endpointValidator.stripBracketsAndTrailingDots('  [::1]  '), '::1');
  assert.equal(endpointValidator.stripBracketsAndTrailingDots('API.OpenAI.COM...'), 'api.openai.com');

  assert.equal(endpointValidator.parseIpv4Uint32('not-an-ip'), null);
  assert.equal(endpointValidator.parseIpv4Uint32('1.2.3'), null);
  assert.equal(endpointValidator.parseIpv4Uint32('0.0.0.0'), 0);
  assert.equal(endpointValidator.parseIpv4Uint32('127.0.0.1'), 0x7f000001);
  assert.equal(endpointValidator.parseIpv4Uint32('255.255.255.255'), 0xffffffff);

  assert.equal(endpointValidator.parseIpv6Groups(''), null);
  assert.equal(endpointValidator.parseIpv6Groups('127.0.0.1'), null);
  assert.equal(endpointValidator.parseIpv6Groups('gggg::1'), null);
  assert.deepEqual(endpointValidator.parseIpv6Groups('::1'), [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.deepEqual(endpointValidator.parseIpv6Groups('fe80::1%eth0'), [0xfe80, 0, 0, 0, 0, 0, 0, 1]);
});

test('endpoint-validator: extractEmbeddedIpv4FromIpv6, isForbiddenIpv4Uint32, isForbiddenIp', () => {
  // IPv4-mapped ::ffff:127.0.0.1
  assert.equal(
    endpointValidator.extractEmbeddedIpv4FromIpv6([0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001]),
    0x7f000001
  );
  // IPv4-compatible ::8.8.8.8 vs ::1
  assert.equal(
    endpointValidator.extractEmbeddedIpv4FromIpv6([0, 0, 0, 0, 0, 0, 0x0808, 0x0808]),
    0x08080808
  );
  assert.equal(endpointValidator.extractEmbeddedIpv4FromIpv6([0, 0, 0, 0, 0, 0, 0, 1]), null);
  // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
  assert.equal(
    endpointValidator.extractEmbeddedIpv4FromIpv6([0x0064, 0xff9b, 0, 0, 0, 0, 0x0a00, 0x0001]),
    0x0a000001
  );
  assert.equal(
    endpointValidator.extractEmbeddedIpv4FromIpv6([0x0064, 0xff9b, 0x0001, 0, 0, 0, 0x0a00, 0x0001]),
    0x0a000001
  );
  // 6to4 2002::/16
  assert.equal(
    endpointValidator.extractEmbeddedIpv4FromIpv6([0x2002, 0x0a00, 0x0001, 0, 0, 0, 0, 0]),
    0x0a000001
  );
  // Teredo 2001:0000::/32
  assert.equal(
    endpointValidator.extractEmbeddedIpv4FromIpv6([0x2001, 0x0000, 0, 0, 0, 0, 0xf5ff, 0xfffe]),
    0x0a000001
  );
  // Standard global unicast IPv6
  assert.equal(
    endpointValidator.extractEmbeddedIpv4FromIpv6([0x2606, 0x4700, 0, 0, 0, 0, 0, 1]),
    null
  );

  // isForbiddenIpv4Uint32: private, loopback, TEST-NET-1/2/3, and public unicast
  assert.equal(endpointValidator.isForbiddenIpv4Uint32(0x7f000001), true);
  assert.equal(endpointValidator.isForbiddenIpv4Uint32(0x0a000001), true);
  assert.equal(endpointValidator.isForbiddenIpv4Uint32(0xc0000201), true); // 192.0.2.1 TEST-NET-1
  assert.equal(endpointValidator.isForbiddenIpv4Uint32(0xc6336401), true); // 198.51.100.1 TEST-NET-2
  assert.equal(endpointValidator.isForbiddenIpv4Uint32(0xcb007101), true); // 203.0.113.1 TEST-NET-3
  assert.equal(endpointValidator.isForbiddenIpv4Uint32(0x08080808), false); // 8.8.8.8
  assert.equal(endpointValidator.isForbiddenIpv4Uint32(0xc0000301), false); // 192.0.3.1
  assert.equal(endpointValidator.isForbiddenIpv4Uint32(0xc6336501), false); // 198.51.101.1
  assert.equal(endpointValidator.isForbiddenIpv4Uint32(0xcb007201), false); // 203.0.114.1

  // isForbiddenIp across domain names, IPv4, and IPv6 special ranges
  assert.equal(endpointValidator.isForbiddenIp('api.openai.com'), false);
  assert.equal(endpointValidator.isForbiddenIp('10.0.0.1'), true);
  assert.equal(endpointValidator.isForbiddenIp('192.0.2.1'), true);
  assert.equal(endpointValidator.isForbiddenIp('198.51.100.2'), true);
  assert.equal(endpointValidator.isForbiddenIp('203.0.113.3'), true);
  assert.equal(endpointValidator.isForbiddenIp('8.8.8.8'), false);
  assert.equal(endpointValidator.isForbiddenIp('[::1]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[fe80::1]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[fc00::1]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[2001:db8::1]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[2001:0000:4136:e378:8000:63bf:3fff:fdd2]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[::ffff:127.0.0.1]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[::ffff:8.8.8.8]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[64:ff9b::10.0.0.1]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[64:ff9b::8.8.8.8]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[2002:0a00:0001::1]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[2002:0808:0808::1]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[64:ff9b:1::10.0.0.1]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[64:ff9b:1::8.8.8.8]'), true);
  assert.equal(endpointValidator.isForbiddenIp('[2606:4700:4700::1111]'), false);
});

test('endpoint-validator: validateTranslationEndpointUrl and loopback/https helpers', () => {
  assert.equal(endpointValidator.isCanonicalLoopbackHost('127.0.0.1'), true);
  assert.equal(endpointValidator.isCanonicalLoopbackHost('LOCALHOST.'), true);
  assert.equal(endpointValidator.isCanonicalLoopbackHost('[::1]'), true);
  assert.equal(endpointValidator.isCanonicalLoopbackHost('example.com'), false);

  assert.equal(endpointValidator.isHttpsNonLoopbackEndpoint('https://api.openai.com/v1'), true);
  assert.equal(endpointValidator.isHttpsNonLoopbackEndpoint('https://localhost:8443/v1'), false);
  assert.equal(endpointValidator.isHttpsNonLoopbackEndpoint('http://api.openai.com/v1'), false);
  assert.equal(endpointValidator.isHttpsNonLoopbackEndpoint('not-a-url'), false);

  assert.throws(() => endpointValidator.validateTranslationEndpointUrl(null), TypeError);
  assert.throws(() => endpointValidator.validateTranslationEndpointUrl('   '), TypeError);
  assert.throws(() => endpointValidator.validateTranslationEndpointUrl('not a url'), RangeError);
  assert.throws(() => endpointValidator.validateTranslationEndpointUrl('http://user:pass@127.0.0.1:11434'), RangeError);
  assert.throws(() => endpointValidator.validateTranslationEndpointUrl('http://:pass@127.0.0.1:11434'), RangeError);
  assert.throws(() => endpointValidator.validateTranslationEndpointUrl('http://127.0.0.1:11434/#frag'), RangeError);
  assert.throws(() => endpointValidator.validateTranslationEndpointUrl('ftp://127.0.0.1/file'), RangeError);
  assert.throws(() => endpointValidator.validateTranslationEndpointUrl('http://foo%25bar/'), RangeError);
  assert.throws(() => endpointValidator.validateTranslationEndpointUrl('http://.../'), RangeError);

  // Canonical loopbacks allowed without allowRemoteHttps
  assert.equal(endpointValidator.validateTranslationEndpointUrl('http://127.0.0.1:11434').hostname, '127.0.0.1');
  assert.equal(endpointValidator.validateTranslationEndpointUrl('http://localhost:11434').hostname, 'localhost');
  assert.equal(endpointValidator.validateTranslationEndpointUrl('http://[::1]:11434').hostname, '[::1]');

  // Remote rejection & acceptance
  assert.throws(() => endpointValidator.validateTranslationEndpointUrl('https://api.openai.com/v1'), RangeError);
  assert.throws(
    () => endpointValidator.validateTranslationEndpointUrl('http://api.openai.com/v1', { allowRemoteHttps: true }),
    RangeError
  );
  assert.throws(
    () => endpointValidator.validateTranslationEndpointUrl('https://sub.localhost/v1', { allowRemoteHttps: true }),
    RangeError
  );
  assert.throws(
    () => endpointValidator.validateTranslationEndpointUrl('https://printer.local/v1', { allowRemoteHttps: true }),
    RangeError
  );
  assert.throws(
    () => endpointValidator.validateTranslationEndpointUrl('https://metadata.internal/v1', { allowRemoteHttps: true }),
    RangeError
  );
  assert.throws(
    () => endpointValidator.validateTranslationEndpointUrl('https://169.254.169.254/latest', { allowRemoteHttps: true }),
    RangeError
  );
  assert.throws(
    () => endpointValidator.validateTranslationEndpointUrl('https://intranet/v1', { allowRemoteHttps: true }),
    RangeError
  );

  assert.equal(
    endpointValidator.validateTranslationEndpointUrl('https://8.8.8.8/v1', { allowRemoteHttps: true }).hostname,
    '8.8.8.8'
  );
  assert.equal(
    endpointValidator.validateTranslationEndpointUrl('https://api.openai.com/v1', { allowRemoteHttps: true }).hostname,
    'api.openai.com'
  );
});

/* ============================================================================
 * 2. src/adapters/translators/cloud-api.js
 * ============================================================================ */

test('cloud-api: preset normalization, config validation, and URL/request builders', () => {
  assert.equal(cloudApi.normalizeCloudPresetId(null), 'openai');
  assert.equal(cloudApi.normalizeCloudPresetId('CLAUDE'), 'anthropic');
  assert.equal(cloudApi.normalizeCloudPresetId('google-gemini'), 'gemini');
  assert.equal(cloudApi.normalizeCloudPresetId('deepseek'), 'openai-compat');
  assert.equal(cloudApi.normalizeCloudPresetId('unknown-preset'), 'openai');

  assert.equal(cloudApi.getCloudPreset('claude').id, 'anthropic');
  assert.equal(cloudApi.getCloudSecretKeyForPreset('gemini'), 'cloud_api_key_gemini');

  // validateCloudApiConfig edge cases
  const defaultValidated = cloudApi.validateCloudApiConfig(null);
  assert.equal(defaultValidated.preset, 'openai');
  assert.equal(defaultValidated.timeoutMs, 20000);

  assert.throws(
    () => cloudApi.validateCloudApiConfig({ preset: 'openai', baseUrl: 'https://api.openai.com/v1?api_key=abc' }),
    /ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN/
  );
  assert.throws(
    () => cloudApi.validateCloudApiConfig({ preset: 'openai', baseUrl: 'https://127.0.0.1:8443/v1' }),
    /ERR_CLOUD_API_HTTPS_REQUIRED/
  );
  assert.throws(
    () => cloudApi.validateCloudApiConfig({ preset: 'openai', model: '' }, { requireModel: true }),
    /ERR_CLOUD_API_MODEL_REQUIRED/
  );
  assert.throws(
    () => cloudApi.validateCloudApiConfig({ preset: 'openai', model: 'bad model!!' }),
    /ERR_CLOUD_API_INVALID_MODEL/
  );
  assert.equal(cloudApi.validateCloudApiConfig({ preset: 'openai', timeoutMs: 100 }).timeoutMs, 1000);
  assert.equal(cloudApi.validateCloudApiConfig({ preset: 'openai', timeoutMs: 999999 }).timeoutMs, 120000);

  // buildCloudApiUrl and buildCloudModelsUrl across all suffix variants
  const anthropicPlain = cloudApi.validateCloudApiConfig({ preset: 'anthropic', model: 'claude-sonnet-4-5' });
  assert.equal(cloudApi.buildCloudApiUrl(anthropicPlain), 'https://api.anthropic.com/v1/messages');
  assert.equal(cloudApi.buildCloudModelsUrl(anthropicPlain), 'https://api.anthropic.com/v1/models?limit=100&lifecycle[]=active');

  const anthropicFull = cloudApi.validateCloudApiConfig({
    preset: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1/messages/',
    model: 'claude-sonnet-4-5',
  });
  assert.equal(cloudApi.buildCloudApiUrl(anthropicFull), 'https://api.anthropic.com/v1/messages');
  assert.equal(cloudApi.buildCloudModelsUrl(anthropicFull), 'https://api.anthropic.com/v1/models?limit=100&lifecycle[]=active');

  const geminiPlain = cloudApi.validateCloudApiConfig({ preset: 'gemini', model: 'gemini-2.5-flash' });
  assert.equal(
    cloudApi.buildCloudApiUrl(geminiPlain),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
  );
  assert.equal(
    cloudApi.buildCloudModelsUrl(geminiPlain),
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100'
  );

  const geminiFull = cloudApi.validateCloudApiConfig({
    preset: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    model: 'gemini-2.5-flash',
  });
  assert.equal(
    cloudApi.buildCloudApiUrl(geminiFull),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'
  );
  assert.equal(
    cloudApi.buildCloudModelsUrl(geminiFull),
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100'
  );

  const openaiNoV1 = cloudApi.validateCloudApiConfig({
    preset: 'openai-compat',
    baseUrl: 'https://llm.example.com/api',
    model: 'deepseek/deepseek-chat',
  });
  assert.equal(cloudApi.buildCloudApiUrl(openaiNoV1), 'https://llm.example.com/api/v1/chat/completions');
  assert.equal(cloudApi.buildCloudModelsUrl(openaiNoV1), 'https://llm.example.com/api/v1/models');

  const openaiExplicitModels = cloudApi.validateCloudApiConfig({
    preset: 'openai-compat',
    baseUrl: 'https://llm.example.com/custom/models',
    model: 'deepseek/deepseek-chat',
  });
  assert.equal(cloudApi.buildCloudModelsUrl(openaiExplicitModels), 'https://llm.example.com/custom/models');

  const openaiFullChat = cloudApi.validateCloudApiConfig({
    preset: 'openai',
    baseUrl: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini',
  });
  assert.equal(cloudApi.buildCloudApiUrl(openaiFullChat), 'https://api.openai.com/v1/chat/completions');
  assert.equal(cloudApi.buildCloudModelsUrl(openaiFullChat), 'https://api.openai.com/v1/models');

  // buildCloudApiRequest
  assert.throws(() => cloudApi.buildCloudApiRequest(null, 'hi'), /ERR_CLOUD_API_MODEL_REQUIRED/);
  assert.throws(
    () => cloudApi.buildCloudApiRequest(cloudApi.validateCloudApiConfig({ preset: 'openai' }), 'hi'),
    /ERR_CLOUD_API_MODEL_REQUIRED/
  );

  const reqAnthropic = cloudApi.buildCloudApiRequest(anthropicPlain, 'Hello');
  assert.equal(reqAnthropic.headers['anthropic-version'], '2023-06-01');
  assert.equal(JSON.parse(reqAnthropic.body).temperature, undefined);

  const reqGeminiTemp = cloudApi.buildCloudApiRequest(geminiPlain, 'Hello', { omitTemperature: false });
  assert.equal(JSON.parse(reqGeminiTemp.body).generationConfig.temperature, 0);
  const reqGeminiNoTemp = cloudApi.buildCloudApiRequest(geminiPlain, 'Hello', { omitTemperature: true });
  assert.equal(JSON.parse(reqGeminiNoTemp.body).generationConfig.temperature, undefined);

  const reqLegacyOpenAi = cloudApi.buildCloudApiRequest(openaiFullChat, 'Hello');
  const parsedLegacy = JSON.parse(reqLegacyOpenAi.body);
  assert.equal(parsedLegacy.temperature, 0);
  assert.equal(parsedLegacy.max_completion_tokens, 1024);

  const reqModernOpenAi = cloudApi.buildCloudApiRequest(
    cloudApi.validateCloudApiConfig({ preset: 'openai', model: 'gpt-5-mini' }),
    'Hello'
  );
  assert.equal(JSON.parse(reqModernOpenAi.body).temperature, undefined);

  const reqCompat = cloudApi.buildCloudApiRequest(openaiNoV1, 'Hello');
  const parsedCompat = JSON.parse(reqCompat.body);
  assert.equal(parsedCompat.temperature, 0);
  assert.equal(parsedCompat.max_tokens, 1024);
});

test('cloud-api: response extraction, error detail parsing, formatting, and models parsing', async () => {
  // extractCloudApiResponseText
  assert.equal(cloudApi.extractCloudApiResponseText('openai', null), '');
  assert.equal(cloudApi.extractCloudApiResponseText('anthropic', { content: 'not-array' }), '');
  assert.equal(
    cloudApi.extractCloudApiResponseText('anthropic', {
      content: [null, { type: 'thinking', text: 'skip' }, { type: 'text', text: '안녕' }, { type: 'text', text: '세계' }],
    }),
    '안녕\n세계'
  );
  assert.equal(cloudApi.extractCloudApiResponseText('gemini', { candidates: [] }), '');
  assert.equal(
    cloudApi.extractCloudApiResponseText('gemini', {
      candidates: [{ content: { parts: [{ thought: true, text: 'skip' }, { text: '테스트' }] } }],
    }),
    '테스트'
  );
  assert.equal(
    cloudApi.extractCloudApiResponseText('openai', {
      choices: [{ message: { content: [{ text: '하나' }, { text: '둘' }] } }],
    }),
    '하나\n둘'
  );
  assert.equal(
    cloudApi.extractCloudApiResponseText('openai', { choices: [{ message: { content: 12345 } }] }),
    ''
  );
  assert.equal(cloudApi.extractCloudApiResponseText('openai', {}), '');

  // extractCloudApiErrorDetail (v4.1.0 Zero-Raw-Echo: returns ONLY allowlisted provider standard error codes)
  assert.equal(await cloudApi.extractCloudApiErrorDetail(null), '');
  assert.equal(
    await cloudApi.extractCloudApiErrorDetail({
      async text() {
        throw new Error('stream failure');
      },
    }),
    ''
  );
  assert.equal(await cloudApi.extractCloudApiErrorDetail(makeJsonResponse('   ')), '');
  assert.equal(
    await cloudApi.extractCloudApiErrorDetail(makeJsonResponse({ error: { message: 'Nested error sk-secret12345678' } })),
    ''
  );
  assert.equal(
    await cloudApi.extractCloudApiErrorDetail(
      makeJsonResponse({ error: { code: 'invalid_api_key', message: 'Nested error sk-secret12345678' } })
    ),
    'ERR_CLOUD_API_AUTH_FAILED'
  );
  assert.equal(
    await cloudApi.extractCloudApiErrorDetail(makeJsonResponse({ error: 'String error AIzaSy1234567890abcdef' })),
    ''
  );
  assert.equal(
    await cloudApi.extractCloudApiErrorDetail(makeJsonResponse({ message: 'Top message Bearer tok12345678' })),
    ''
  );
  assert.equal(await cloudApi.extractCloudApiErrorDetail(makeJsonResponse({})), '');
  const longPlain = 'A'.repeat(200);
  assert.equal(await cloudApi.extractCloudApiErrorDetail(makeJsonResponse(longPlain)), '');

  // isTemperatureUnsupportedError
  assert.equal(cloudApi.isTemperatureUnsupportedError(500, 'temperature unsupported'), false);
  assert.equal(cloudApi.isTemperatureUnsupportedError(400, 'temperature is not supported'), true);
  assert.equal(cloudApi.isTemperatureUnsupportedError(400, 'unrelated bad request'), false);

  // formatCloudApiError (v4.1.0 Zero-Raw-Echo: HTTP status + allowlisted provider code -> fixed Korean guidance)
  assert.match(cloudApi.formatCloudApiError(401, 'bad key'), /^API 인증 실패 \(HTTP 401\)/);
  assert.equal(cloudApi.formatCloudApiError(401, 'bad key').includes('bad key'), false);
  assert.match(cloudApi.formatCloudApiError(403), /API 인증 실패 \(HTTP 403\)/);
  assert.match(cloudApi.formatCloudApiError(429, 'slow down'), /^API 호출 한도 초과 \(HTTP 429\)/);
  assert.equal(cloudApi.formatCloudApiError(429, 'slow down').includes('slow down'), false);
  assert.match(cloudApi.formatCloudApiError(429, 'insufficient_quota'), /한도\/잔액 부족 \(HTTP 429\)/);
  assert.match(cloudApi.formatCloudApiError(502), /외부 API 서버 일시 오류 \(HTTP 502\)/);
  assert.match(cloudApi.formatCloudApiError(new Error('ERR_CLOUD_API_MODEL_REQUIRED')), /모델이 선택되지 않았습니다/);
  assert.match(cloudApi.formatCloudApiError('ERR_SECRET_NOT_FOUND:cloud_api_key_openai'), /API 키가 등록되지 않았습니다/);
  assert.match(cloudApi.formatCloudApiError('ERR_SECRETS_NOT_DECLARED'), /시크릿 저장소/);
  assert.match(cloudApi.formatCloudApiError('ERR_SECRETS_NET_BRIDGE_REQUIRED'), /시크릿 저장소/);
  assert.match(cloudApi.formatCloudApiError('ERR_NET_HOST_NOT_ALLOWED'), /허용 목록/);
  assert.equal(cloudApi.formatCloudApiError('custom msg'), '외부 API 요청에 실패했습니다 (ERR_CLOUD_API_REQUEST_FAILED)');
  assert.equal(cloudApi.formatCloudApiError(''), '외부 API 요청에 실패했습니다.');

  // parseCloudApiModelsResponse (inactive metadata + all protocols + sorting + fallback)
  const nowMs = Date.parse('2026-06-01T00:00:00Z');
  const geminiModels = cloudApi.parseCloudApiModelsResponse(
    'gemini',
    {
      models: [
        null,
        { name: 'models/gemini-old', deprecated: true },
        { name: 'models/gemini-inactive', active: false },
        { name: 'models/gemini-life', lifecycle: 'retired' },
        { name: 'models/gemini-status', status: 'deprecated' },
        { name: 'models/gemini-depat', deprecated_at: '2025-01-01' },
        { name: 'models/gemini-depat2', deprecatedAt: '2025-01-01' },
        { name: 'models/gemini-past-retire', retires_at: '2026-01-01T00:00:00Z' },
        { name: 'models/gemini-future-retire', sunset_date: '2027-01-01T00:00:00Z', displayName: 'Future' },
        { name: 'models/gemini-bad-date', shutdown_date: 'not-a-date' },
        { name: 'models/gemini-embed', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/gemini-desc', description: 'This is a legacy model' },
        { name: 'models/imagen-3', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-flash-001', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/gemini-2.5-pro-001', displayName: 'gemini-2.5-pro-001' },
      ],
    },
    { nowMs }
  );
  const geminiIds = geminiModels.map((m) => m.id);
  assert.ok(geminiIds.includes('gemini-2.5-flash'));
  assert.ok(!geminiIds.includes('gemini-2.5-flash-001'));
  assert.ok(geminiIds.includes('gemini-2.5-pro-001'));
  assert.ok(geminiIds.includes('gemini-future-retire'));
  assert.ok(geminiIds.includes('gemini-bad-date'));

  const anthropicModels = cloudApi.parseCloudApiModelsResponse(
    'anthropic',
    {
      data: [
        { id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5', created_at: '2025-10-01T00:00:00Z', lifecycle: 'active', status: 'active' },
        { id: 'claude-haiku-4-5', display_name: 'claude-haiku-4-5', created_at: '2025-10-01T00:00:00Z' },
        { id: 'claude-haiku-4-5', display_name: 'Duplicate' },
        { id: 'bad id!', display_name: 'Invalid' },
      ],
    },
    { nowMs }
  );
  assert.deepEqual(
    anthropicModels.map((m) => m.id),
    ['claude-haiku-4-5', 'claude-sonnet-4-5']
  );

  // OpenAI with only dated snapshots falls back to chatOnly, plus array root
  const openaiDatedOnly = cloudApi.parseCloudApiModelsResponse(
    'openai',
    [
      { id: 'gpt-4o-2024-11-20', created: 100, name: 'GPT-4o' },
      { id: 'gpt-4o-mini-2024-07-18', created: 200 },
      { id: 'whisper-1', created: 300 },
    ],
    { preset: 'openai', nowMs }
  );
  assert.deepEqual(
    openaiDatedOnly.map((m) => m.id),
    ['gpt-4o-mini-2024-07-18', 'gpt-4o-2024-11-20']
  );
});

test('cloud-api: fetchCloudApiModels, probeCloudApiConnection, and createCloudApiAdapter', async () => {
  // fetchCloudApiModels
  const noFetchRes = await cloudApi.fetchCloudApiModels({ config: { preset: 'openai' } });
  assert.equal(noFetchRes.ok, false);
  assert.equal(noFetchRes.reason, 'ERR_FETCH_UNAVAILABLE');

  const httpErrModels = await cloudApi.fetchCloudApiModels({
    config: { preset: 'anthropic' },
    fetchFn: async () => makeJsonResponse({ error: { message: 'invalid api key' } }, { ok: false, status: 401 }),
  });
  assert.equal(httpErrModels.ok, false);
  assert.equal(httpErrModels.status, 401);
  assert.match(httpErrModels.reason, /API 인증 실패/);

  const nullResModels = await cloudApi.fetchCloudApiModels({
    config: { preset: 'openai' },
    fetchFn: async () => null,
  });
  assert.equal(nullResModels.ok, false);
  assert.equal(nullResModels.status, 0);

  const emptyModels = await cloudApi.fetchCloudApiModels({
    config: { preset: 'openai' },
    fetchFn: async () => makeJsonResponse({ data: [] }),
  });
  assert.equal(emptyModels.ok, false);
  assert.match(emptyModels.reason, /비어 있습니다/);

  const throwModels = await cloudApi.fetchCloudApiModels({
    config: { preset: 'openai' },
    fetchFn: async () => {
      throw new Error('ERR_NET_HOST_NOT_ALLOWED');
    },
  });
  assert.equal(throwModels.ok, false);
  assert.match(throwModels.reason, /허용 목록/);

  const okModels = await cloudApi.fetchCloudApiModels({
    config: { preset: 'anthropic' },
    fetchFn: async (url, init) => {
      assert.equal(init.headers['anthropic-version'], '2023-06-01');
      return makeJsonResponse({ data: [{ id: 'claude-sonnet-4-5', display_name: 'Sonnet 4.5' }] });
    },
  });
  assert.equal(okModels.ok, true);
  assert.equal(okModels.models.length, 1);

  // probeCloudApiConnection
  const probeNoFetch = await cloudApi.probeCloudApiConnection({ config: { preset: 'openai', model: 'gpt-4o-mini' } });
  assert.equal(probeNoFetch.reason, 'ERR_FETCH_UNAVAILABLE');

  const probeNoModel = await cloudApi.probeCloudApiConnection({
    config: { preset: 'openai', model: '' },
    fetchFn: async () => makeJsonResponse({}),
  });
  assert.equal(probeNoModel.ok, false);
  assert.match(probeNoModel.reason, /모델이 선택되지 않았습니다/);

  // Probe temperature retry succeeds
  let probeCalls = 0;
  const probeRetryOk = await cloudApi.probeCloudApiConnection({
    config: { preset: 'openai', model: 'gpt-4o-mini' },
    fetchFn: async (_url, init) => {
      probeCalls += 1;
      const body = JSON.parse(init.body);
      if (probeCalls === 1) {
        assert.equal(body.temperature, 0);
        return makeJsonResponse({ error: { message: 'temperature is unsupported' } }, { ok: false, status: 400 });
      }
      assert.equal(body.temperature, undefined);
      return makeJsonResponse({ choices: [{ message: { content: '준비됨.' } }] });
    },
  });
  assert.equal(probeRetryOk.ok, true);
  assert.equal(probeRetryOk.sample, '준비됨.');

  // Probe temperature retry also fails
  let probeRetryFailCalls = 0;
  const probeRetryFail = await cloudApi.probeCloudApiConnection({
    config: { preset: 'openai', model: 'gpt-4o-mini' },
    fetchFn: async () => {
      probeRetryFailCalls += 1;
      if (probeRetryFailCalls === 1) {
        return makeJsonResponse({ error: { message: 'temperature is not supported' } }, { ok: false, status: 400 });
      }
      return makeJsonResponse({ error: { message: 'server boom' } }, { ok: false, status: 500 });
    },
  });
  assert.equal(probeRetryFail.ok, false);
  assert.equal(probeRetryFail.status, 500);

  // Probe non-temperature failure, null response, empty translation text, and thrown error
  const probeNullRes = await cloudApi.probeCloudApiConnection({
    config: { preset: 'gemini', model: 'gemini-2.5-flash' },
    fetchFn: async () => null,
  });
  assert.equal(probeNullRes.ok, false);

  const probeEmptyBody = await cloudApi.probeCloudApiConnection({
    config: { preset: 'anthropic', model: 'claude-sonnet-4-5' },
    fetchFn: async () => makeJsonResponse({ content: [] }),
  });
  assert.equal(probeEmptyBody.ok, false);
  assert.match(probeEmptyBody.reason, /비어 있습니다/);

  const probeThrow = await cloudApi.probeCloudApiConnection({
    config: { preset: 'openai', model: 'gpt-4o-mini' },
    fetchFn: async () => {
      throw new Error('ERR_SECRET_NOT_FOUND:cloud_api_key_openai');
    },
  });
  assert.equal(probeThrow.ok, false);
  assert.match(probeThrow.reason, /API 키가 등록되지 않았습니다/);

  // createCloudApiAdapter constructor validation & label getter
  assert.throws(() => cloudApi.createCloudApiAdapter({}), TypeError);
  assert.throws(
    () => cloudApi.createCloudApiAdapter({ cloudApiConfigPort: { getCloudApiConfig: () => ({}) }, fetchFn: null }),
    TypeError
  );

  let currentCfg = { preset: 'openai', model: 'gpt-4o-mini' };
  let shouldThrowCfg = false;
  let adapterFetch = async () => makeJsonResponse({ choices: [{ message: { content: '안녕하세요.' } }] });
  const adapter = cloudApi.createCloudApiAdapter({
    cloudApiConfigPort: {
      getCloudApiConfig() {
        if (shouldThrowCfg) throw new Error('broken cfg');
        return currentCfg;
      },
    },
    fetchFn: (url, init) => adapterFetch(url, init),
  });

  assert.equal(adapter.label, '외부 API (OpenAI · gpt-4o-mini)');
  currentCfg = { preset: 'openai', model: '' };
  assert.equal(adapter.label, '외부 API (OpenAI)');
  shouldThrowCfg = true;
  assert.equal(adapter.label, '외부 API (OpenAI · Claude · Gemini)');
  shouldThrowCfg = false;
  currentCfg = { preset: 'openai', model: 'gpt-4o-mini' };

  // Pre-aborted signal returns ''
  const abortedCtrl = new AbortController();
  abortedCtrl.abort();
  assert.equal(await adapter.translate('Check build', { signal: abortedCtrl.signal }), '');

  // Temperature unsupported retry succeeds + caches omitTemperature; placeholder retry recovers
  let callSeq = 0;
  adapterFetch = async (_url, init) => {
    callSeq += 1;
    const body = JSON.parse(init.body);
    if (callSeq === 1) {
      assert.equal(body.temperature, 0);
      return makeJsonResponse({ error: { message: 'temperature must be 1' } }, { ok: false, status: 400 });
    }
    assert.equal(body.temperature, undefined);
    if (callSeq === 2) {
      // Missing token ⟦C0⟧ / ⟦T0⟧ triggers quality retry
      return makeJsonResponse({ choices: [{ message: { content: '빌드 확인 중입니다.' } }] });
    }
    return makeJsonResponse({ choices: [{ message: { content: '⟦C0⟧와 ⟦T0⟧를 사용하여 확인합니다.' } }] });
  };
  const translated = await adapter.translate('Checking (using ⟦C0⟧) per ⟦T0⟧', {
    cleanText: 'Checking (using ⟦C0⟧) per config.json',
    savedTokens: ['config.json'],
  });
  assert.equal(translated, '⟦C0⟧와 ⟦T0⟧를 사용하여 확인합니다.');
  assert.equal(callSeq, 3);

  // Quality retry still invalid -> returns ''
  adapterFetch = async () => makeJsonResponse({ choices: [{ message: { content: 'Still English only' } }] });
  const invalidOut = await adapter.translate('Checking English output', { cleanText: 'Checking English output' });
  assert.equal(invalidOut, '');

  // Temperature unsupported retry fails on second attempt -> throws formatted error
  currentCfg = { preset: 'openai-compat', baseUrl: 'https://openrouter.ai/api/v1', model: 'meta/llama-3' };
  let failSeq = 0;
  adapterFetch = async () => {
    failSeq += 1;
    if (failSeq === 1) {
      return makeJsonResponse({ error: { message: 'temperature is deprecated' } }, { ok: false, status: 400 });
    }
    return makeJsonResponse({ error: { message: 'quota exceeded' } }, { ok: false, status: 429 });
  };
  await assert.rejects(() => adapter.translate('Check quota'), /API 호출 한도 초과/);

  // Non-temperature HTTP failure -> throws formatted error
  adapterFetch = async () => makeJsonResponse({ error: { message: 'bad gateway' } }, { ok: false, status: 502 });
  await assert.rejects(() => adapter.translate('Check gateway'), /외부 API 서버 일시 오류 \(HTTP 502\)/);

  // AbortError propagates unchanged
  adapterFetch = async () => {
    const err = new Error('aborted');
    err.name = 'AbortError';
    throw err;
  };
  await assert.rejects(
    () => adapter.translate('Check abort'),
    (err) => err && err.name === 'AbortError'
  );
});

/* ============================================================================
 * 3. src/core/translation-service.js
 * ============================================================================ */

test('translation-service: constructor validation, storage init, hydration, cache eviction, and flush', async () => {
  assert.throws(() => createTranslationService({}), TypeError);
  const reg = providerRegistry.createProviderRegistry();
  assert.throws(() => createTranslationService({ registry: reg, defaultProviderId: '___' }), RangeError);

  const storage = makeMemoryStorage();
  const google = {
    id: 'google-translate',
    label: 'Google',
    supportsRemote: true,
    maxConcurrency: 2,
    async translate(t) {
      return `번역:${t}`;
    },
  };
  reg.registerProvider(google);

  // Pre-seed storage with valid entry, invalid entry, and streaming prefix fragment
  storage.setItem(
    'test-cache',
    JSON.stringify({
      'google-translate\u0000Checking build': '빌드 확인',
      'google-translate\u0000Checking build config.': '빌드 설정을 확인합니다.',
      'google-translate\u0000Sentence done.': '문장이 완료되었습니다.',
      'google-translate\u0000Sentence done. More': '문장이 완료되었고 추가 내용이 있습니다.',
      'google-translate\u0000Invalid': 'English only invalid',
      'google-translate\u0000NotString': 42,
    })
  );

  const timers = [];
  const svc = createTranslationService({
    registry: reg,
    storage,
    defaultProviderId: 'google-translate',
    providerStorageKey: 'test-prov',
    cacheStorageKey: 'test-cache',
    maxCacheEntries: 2,
    saveDebounceMs: 50,
    setTimer(fn) {
      const id = { fn, cleared: false };
      timers.push(id);
      return id;
    },
    clearTimer(id) {
      if (id) id.cleared = true;
    },
    getProviderCacheVariant() {
      throw new Error('variant error');
    },
  });

  // No saved provider -> wrote default provider id to storage
  assert.equal(storage.getItem('test-prov'), 'google-translate');
  assert.equal(svc.getEffectiveProvider().id, 'google-translate');
  assert.equal(svc.getEffectiveProviderLabel(), 'Google');
  assert.equal(svc.getCacheSize(), 2); // bounded to maxCacheEntries=2
  assert.equal(svc.getPendingCustomProviderId(), null);

  // Corrupt cache JSON and array cache JSON are safely ignored on hydrateCache
  storage.setItem('test-cache', '{bad json');
  svc.hydrateCache();
  storage.setItem('test-cache', '["array"]');
  svc.hydrateCache();

  // Trigger scheduled cache save via translateText and fire timer
  const res = await svc.translateText('Running unit tests now');
  assert.equal(res, '번역:Running unit tests now');
  assert.ok(timers.length > 0);
  timers[timers.length - 1].fn();
  assert.ok(storage.getItem('test-cache').includes('Running unit tests now'));

  // getCachedSync edge cases: valid hit, non-string, blank, invalid entry purged
  assert.equal(svc.getCachedSync('Running unit tests now'), '번역:Running unit tests now');
  assert.equal(svc.getCachedSync(null), null);
  assert.equal(svc.getCachedSync('   '), null);
  svc.getMemCache().set('google-translate\u0000Bad cached', 'Only English');
  assert.equal(svc.getCachedSync('Bad cached'), null);
  assert.equal(svc.getMemCache().has('google-translate\u0000Bad cached'), false);

  // Additional translateText edge cases: non-string, already Korean, cache hit
  assert.equal(await svc.translateText(null), '');
  assert.equal(await svc.translateText('이미 한국어 문장입니다.'), '이미 한국어 문장입니다.');
  assert.equal(await svc.translateText('Running unit tests now'), '번역:Running unit tests now');

  svc.dispose();
  // flushCache is a no-op after dispose
  const beforeFlush = storage.getItem('test-cache');
  svc.flushCache();
  assert.equal(storage.getItem('test-cache'), beforeFlush);
  // Idempotent dispose
  svc.dispose();
});

test('translation-service: provider switching, remote sync, queue abort, inflight dedup, and errors', async () => {
  const reg = providerRegistry.createProviderRegistry();
  let deactivatedCount = 0;
  let resolveSlow = null;

  let googleTranslateCalls = 0;

  reg.registerProvider({
    id: 'google-translate',
    label: 'Google',
    supportsRemote: true,
    maxConcurrency: 1,
    onDeactivate() {
      deactivatedCount += 1;
      throw new Error('deactivate ignored');
    },
    async translate(t) {
      googleTranslateCalls += 1;
      if (t.includes('slow-first')) {
        return new Promise((resolve) => {
          resolveSlow = () => resolve('느린 첫 번역입니다.');
        });
      }
      if (t.includes('throw-err')) {
        throw new Error('provider boom');
      }
      return `한글 번역: ${t}`;
    },
  });
  reg.registerProvider({
    id: 'local-llm',
    label: 'Local LLM',
    supportsRemote: false,
    maxConcurrency: 1,
    async translate(t) {
      return `로컬: ${t}`;
    },
  });
  reg.registerProvider({
    id: 'cloud-api',
    label: 'Cloud API',
    supportsRemote: true,
    maxConcurrency: 2,
    async translate(t) {
      return `클라우드: ${t}`;
    },
  });

  const storage = makeMemoryStorage();
  const seenErrors = [];
  const svc = createTranslationService({
    registry: reg,
    storage,
    defaultProviderId: 'google-translate',
    isRemoteEnv: true,
    providerStorageKey: 'prov-key',
    cacheStorageKey: 'cache-key',
    onTranslationError(err, provId) {
      seenErrors.push([err.message, provId]);
      if (seenErrors.length === 1) throw new Error('callback error ignored');
    },
  });

  // Subscribe with non-function and throwing subscriber
  const noopOff = svc.subscribe('not-fn');
  noopOff();
  const snapshots = [];
  const offThrow = svc.subscribe(() => {
    throw new Error('sub error');
  });
  const offSnap = svc.subscribe((snap) => snapshots.push(snap));

  // Unknown provider throws
  assert.throws(() => svc.setProvider('nonexistent'), /Unknown translation provider/);

  // syncDesiredProviderFromExternal in remote env
  assert.equal(svc.syncDesiredProviderFromExternal('___'), false);
  // local-llm (!supportsRemote) when current desired is default -> allowed
  assert.equal(svc.syncDesiredProviderFromExternal('local-llm'), true);
  // Effective falls back to default in remote env
  assert.equal(svc.getEffectiveProviderId(), 'google-translate');

  // Switch to remote-capable non-default provider cloud-api
  svc.setProvider('cloud-api');
  assert.equal(svc.getEffectiveProviderId(), 'cloud-api');
  // Now syncing local-llm (!supportsRemote) is rejected because cloud-api supportsRemote & != default
  assert.equal(svc.syncDesiredProviderFromExternal('local-llm'), false);
  // Syncing same id returns false
  assert.equal(svc.syncDesiredProviderFromExternal('cloud-api'), false);

  // Syncing unregistered custom provider stores pendingSavedCustomProviderId
  storage.removeItem('prov-key');
  assert.equal(svc.syncDesiredProviderFromExternal('custom-late'), true);
  assert.equal(svc.getPendingCustomProviderId(), 'custom-late');
  assert.equal(storage.getItem('prov-key'), 'custom-late');
  // Fail-closed label falls back to desiredProviderId
  assert.equal(svc.getEffectiveProviderId(), null);
  assert.equal(svc.getEffectiveProviderLabel(), 'custom-late');
  assert.equal(await svc.translateText('Unregistered provider text'), 'Unregistered provider text');

  // Registering pending custom provider activates it via registry.onChange
  reg.registerProvider({
    id: 'custom-late',
    label: 'Late Custom',
    supportsRemote: true,
    maxConcurrency: 2,
    async translate(t) {
      return `커스텀: ${t}`;
    },
  });
  assert.equal(svc.getPendingCustomProviderId(), null);
  assert.equal(svc.getEffectiveProviderId(), 'custom-late');

  // Back to google-translate (maxConcurrency=1) to test inflight dedup, queue abort, abortAllPending, and epoch change
  svc.setProvider('google-translate');

  const beforeSlowCalls = googleTranslateCalls;
  const p1 = svc.translateText('slow-first English sentence');
  const p1Dup = svc.translateText('slow-first English sentence');

  // Queue second task with AbortController and abort it while still queued
  const ctrl = new AbortController();
  const pQueuedAbort = svc.translateText('queued abort target text', { signal: ctrl.signal });
  ctrl.abort();
  assert.equal(await pQueuedAbort, 'queued abort target text');

  // Queue third task and abortAllPending (cancels both queued and active in-flight requests)
  const pAbortAll = svc.translateText('queued for abortAllPending');
  svc.abortAllPending('CUSTOM_ABORT');
  assert.equal(await pAbortAll, 'queued for abortAllPending');
  assert.equal(googleTranslateCalls - beforeSlowCalls, 1);

  // Queue fourth task, then bump epoch before resolving slow-first
  const pEpochStale = svc.translateText('queued for epoch bump');
  svc.bumpEpoch();
  resolveSlow();
  assert.equal(await p1, 'slow-first English sentence');
  assert.equal(await p1Dup, 'slow-first English sentence');
  assert.equal(await pEpochStale, 'queued for epoch bump');

  // Provider error invokes onTranslationError (even if callback throws)
  assert.equal(await svc.translateText('please throw-err right now'), 'please throw-err right now');
  assert.ok(seenErrors.some(([m, id]) => m === 'provider boom' && id === 'google-translate'));

  // Unregister default provider when desired === default -> resolveEffectiveProvider returns null
  reg.unregisterProvider('google-translate');
  assert.equal(svc.getEffectiveProviderId(), null);
  assert.equal(svc.getCachedSync('anything'), null);

  offThrow();
  offSnap();
  assert.ok(snapshots.length > 0);
  assert.ok(deactivatedCount >= 1);
  svc.dispose();

  // Translate after dispose returns original text
  assert.equal(await svc.translateText('after dispose text'), 'after dispose text');
});

/* ============================================================================
 * 4. src/core/disposable-registry.js
 * ============================================================================ */

test('disposable-registry: cleanup, timers, events, property/descriptor/method/accessor/ctor hooks', () => {
  const reg = createDisposableRegistry();
  const log = [];

  reg.register('not-a-function');
  reg.registerCleanup(() => log.push('cleanup'));
  assert.equal(reg.size, 1);

  // Interval and timeout (including null/undefined and throwing clearFn)
  assert.equal(reg.registerInterval(null), null);
  assert.equal(reg.registerTimeout(undefined), undefined);
  reg.registerInterval(101, (id) => log.push(`clearInterval:${id}`));
  reg.registerInterval(102, () => {
    throw new Error('clearInterval boom');
  });
  reg.registerTimeout(201, (id) => log.push(`clearTimeout:${id}`));
  reg.registerTimeout(202, () => {
    throw new Error('clearTimeout boom');
  });

  // registerEvent: invalid target, valid target (with options & idempotent off), throwing removeEventListener, no removeEventListener
  const noopOff = reg.registerEvent(null, 'click', () => {});
  assert.equal(typeof noopOff, 'function');
  assert.doesNotThrow(() => noopOff());

  const listeners = [];
  const clickHandler = () => {};
  const clickOpts = { capture: true };
  const fakeTarget = {
    addEventListener(type, fn, opts) {
      listeners.push({ type, fn, opts });
    },
    removeEventListener(type, fn, opts) {
      log.push(`remove:${type}:${fn === clickHandler}:${opts === clickOpts}`);
    },
  };
  const offEvt = reg.registerEvent(fakeTarget, 'click', clickHandler, clickOpts);
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0].type, 'click');
  assert.equal(listeners[0].fn, clickHandler);
  assert.equal(listeners[0].opts, clickOpts);
  offEvt();
  offEvt(); // idempotent: removeEventListener must only run once
  assert.deepEqual(
    log.filter((entry) => entry.startsWith('remove:click:')),
    ['remove:click:true:true'],
    'offEvt() must call removeEventListener with original args exactly once'
  );

  let resizeAdded = 0;
  let resizeRemoveAttempted = 0;
  const throwingTarget = {
    addEventListener(type) {
      if (type === 'resize') resizeAdded += 1;
    },
    removeEventListener() {
      resizeRemoveAttempted += 1;
      throw new Error('remove boom');
    },
  };
  reg.registerEvent(throwingTarget, 'resize', () => {});
  assert.equal(resizeAdded, 1);

  let loadAdded = 0;
  reg.registerEvent(
    {
      addEventListener(type) {
        if (type === 'load') loadAdded += 1;
      },
    },
    'load',
    () => {}
  );
  assert.equal(loadAdded, 1);

  // registerPropertyValue & registerDescriptorOverride invalid & valid + restoreOwnProperty fallback
  reg.registerPropertyValue(null, 'x', 1)();
  reg.registerDescriptorOverride(null, 'x', { value: 1 })();
  reg.registerDescriptorOverride({}, 'x', null)();

  const propObj = { a: 1 };
  const restoreA = reg.registerPropertyValue(propObj, 'a', 99);
  const restoreB = reg.registerPropertyValue(propObj, 'b', 42);
  assert.equal(propObj.a, 99);
  assert.equal(propObj.b, 42);
  restoreA();
  restoreA();
  restoreB();
  assert.equal(propObj.a, 1);
  assert.equal('b' in propObj, false);

  const descObj = { v: 10 };
  const restoreDesc = reg.registerDescriptorOverride(descObj, 'v', { get: () => 20 });
  assert.equal(descObj.v, 20);
  restoreDesc();
  assert.equal(descObj.v, 10);

  // Proxy that throws on defineProperty during restore to exercise restoreOwnProperty catch fallback
  let failDefine = false;
  const backing = { k: 'orig' };
  const proxyTarget = new Proxy(backing, {
    defineProperty(t, p, d) {
      if (failDefine) throw new Error('defineProperty blocked');
      return Reflect.defineProperty(t, p, d);
    },
    set(t, p, v) {
      t[p] = v;
      return true;
    },
  });
  const restoreProxy = reg.registerPropertyValue(proxyTarget, 'k', 'override');
  assert.equal(proxyTarget.k, 'override');
  failDefine = true;
  restoreProxy();
  assert.equal(backing.k, 'orig');

  // registerMethodHook: invalid inputs, defineProperty fallback, active/inactive wrapper
  reg.registerMethodHook(null, 'fn', (orig) => orig)();
  reg.registerMethodHook({}, 'missing', (orig) => orig)();
  reg.registerMethodHook({ fn() {} }, 'fn', null)();

  const methodBacking = { greet: (n) => `hi ${n}` };
  let blockMethodDefine = true;
  const methodProxy = new Proxy(methodBacking, {
    defineProperty() {
      if (blockMethodDefine) throw new Error('no define');
      return true;
    },
    set(t, p, v) {
      t[p] = v;
      return true;
    },
  });
  const unhookMethod = reg.registerMethodHook(methodProxy, 'greet', (orig) => (n) => `hooked:${orig(n)}`);
  const capturedWrapped = methodProxy.greet;
  assert.equal(methodProxy.greet('kim'), 'hooked:hi kim');
  unhookMethod();
  unhookMethod();
  assert.equal(capturedWrapped('kim'), 'hi kim');

  // registerAccessorHook: invalid target, prototype chain lookup, data value fallback, missing get/set hooks
  reg.registerAccessorHook(null, 'x')();
  const proto = {};
  let protoStore = 'proto-init';
  Object.defineProperty(proto, 'val', {
    configurable: true,
    enumerable: true,
    get() {
      return protoStore;
    },
    set(v) {
      protoStore = v;
    },
  });
  const child = Object.create(proto);
  const unhookProtoAcc = reg.registerAccessorHook(child, 'val', {
    get(readOrig) {
      return `[${readOrig()}]`;
    },
    set(v, writeOrig) {
      writeOrig(`set:${v}`);
    },
  });
  assert.equal(child.val, '[proto-init]');
  child.val = 'next';
  assert.equal(protoStore, 'set:next');
  unhookProtoAcc();
  assert.equal(child.val, 'set:next');

  // Accessor hook on data property with no get/set hooks
  const dataObj = { count: 5 };
  const unhookDataAcc = reg.registerAccessorHook(dataObj, 'count', {});
  assert.equal(dataObj.count, 5);
  dataObj.count = 12;
  assert.equal(dataObj.count, 12);
  unhookDataAcc();
  assert.equal(dataObj.count, 5);

  // Accessor hook on nonexistent property (prototype walk returns undefined)
  const emptyObj = {};
  const unhookMissingAcc = reg.registerAccessorHook(emptyObj, 'fresh');
  assert.equal(emptyObj.fresh, undefined);
  emptyObj.fresh = 'abc';
  assert.equal(emptyObj.fresh, 'abc');
  unhookMissingAcc();
  assert.equal('fresh' in emptyObj, false);

  // registerConstructorHook: invalid inputs, construct + apply traps, unhook restore
  reg.registerConstructorHook(null, 'C', () => {})();
  reg.registerConstructorHook({}, 'C', () => {})();
  reg.registerConstructorHook({ C: function C() {} }, 'C', null)();

  function SampleCtor(x) {
    if (new.target) {
      this.x = x;
    } else {
      return `called:${x}`;
    }
  }
  const ctorHost = { SampleCtor };
  const unhookCtor = reg.registerConstructorHook(ctorHost, 'SampleCtor', () => ({
    construct(Target, args, newTarget) {
      const inst = Reflect.construct(Target, [args[0] * 2], newTarget);
      return inst;
    },
    apply(Target, thisArg, args) {
      return `trapped:${Reflect.apply(Target, thisArg, args)}`;
    },
  }));
  const proxyRef = ctorHost.SampleCtor;
  assert.equal(new ctorHost.SampleCtor(5).x, 10);
  assert.equal(ctorHost.SampleCtor(5), 'trapped:called:5');
  unhookCtor();
  unhookCtor();
  assert.equal(ctorHost.SampleCtor, SampleCtor);
  // Invoking stale proxy after unhook delegates directly
  assert.equal(new proxyRef(5).x, 5);
  assert.equal(proxyRef(5), 'called:5');

  // Function-form trapSpec and empty-object trapSpec
  const host2 = { SampleCtor };
  const unhookFnTrap = reg.registerConstructorHook(host2, 'SampleCtor', () => (Target, args, nt) =>
    Reflect.construct(Target, [args[0] + 1], nt)
  );
  assert.equal(new host2.SampleCtor(3).x, 4);
  unhookFnTrap();

  const host3 = { SampleCtor };
  const unhookEmptyTrap = reg.registerConstructorHook(host3, 'SampleCtor', () => ({}));
  assert.equal(new host3.SampleCtor(6).x, 6);
  assert.equal(host3.SampleCtor(6), 'called:6');
  unhookEmptyTrap();

  // Function targets (all 5 hook kinds) + throwing cleanup + non-deletable global key in disposeAll
  const fnTarget = function fnTarget() {};
  reg.registerPropertyValue(fnTarget, 'meta', 1);
  assert.equal(fnTarget.meta, 1);

  reg.registerDescriptorOverride(fnTarget, 'meta2', { value: 2 });
  assert.equal(fnTarget.meta2, 2);

  fnTarget.fn = () => 'a';
  reg.registerMethodHook(fnTarget, 'fn', (orig) => () => `wrapped:${orig()}`);
  assert.equal(fnTarget.fn(), 'wrapped:a');

  reg.registerAccessorHook(fnTarget, 'acc', {
    get(readOrig) {
      return `get:${readOrig()}`;
    },
    set(nextVal, writeOrig) {
      writeOrig(`set:${nextVal}`);
    },
  });
  fnTarget.acc = 'v';
  assert.equal(fnTarget.acc, 'get:set:v');

  fnTarget.C = function C() {
    this.kind = 'orig';
  };
  reg.registerConstructorHook(fnTarget, 'C', () => ({
    construct(Target, args, nt) {
      const inst = Reflect.construct(Target, args, nt);
      inst.hooked = true;
      return inst;
    },
  }));
  const hookedInst = new fnTarget.C();
  assert.equal(hookedInst.kind, 'orig');
  assert.equal(hookedInst.hooked, true);

  reg.registerCleanup(() => {
    throw new Error('cleanup throw ignored');
  });

  // Global keys + disposeAll(true) (including non-configurable global key & function-target global key)
  const gScope = { __kttTestKey: 123 };
  Object.defineProperty(gScope, '__kttLocked', { value: 1, configurable: false });
  fnTarget.fnGlobal = 'global-on-fn';
  reg.registerGlobalKey(gScope, '__kttTestKey');
  reg.registerGlobalKey(gScope, '__kttLocked');
  reg.registerGlobalKey(fnTarget, 'fnGlobal');

  reg.disposeAll(true);
  assert.equal('meta' in fnTarget, false, 'disposeAll must restore function-target property value');
  assert.equal('meta2' in fnTarget, false, 'disposeAll must restore function-target descriptor override');
  assert.equal(fnTarget.fn(), 'a', 'disposeAll must restore function-target method hook');
  assert.equal('acc' in fnTarget, false, 'disposeAll must restore function-target accessor hook');
  assert.equal(new fnTarget.C().hooked, undefined, 'disposeAll must restore function-target constructor hook');
  assert.equal('fnGlobal' in fnTarget, false, 'disposeAll(true) must delete registered function-target global key');
  assert.equal('__kttTestKey' in gScope, false);
  assert.equal(gScope.__kttLocked, 1, 'non-configurable global key must fail safely without aborting disposeAll');
  assert.equal(resizeRemoveAttempted, 1, 'disposeAll must invoke throwing removeEventListener once and continue');
  assert.equal(reg.size, 0);
  assert.ok(log.includes('cleanup'));
  assert.ok(log.includes('clearInterval:101'));
  assert.ok(log.includes('clearTimeout:201'));
});

/* ============================================================================
 * 5. src/core/text-tokenizer.js
 * ============================================================================ */

test('text-tokenizer: Korean particles, English/Hangul/digit jongseong, and validation', () => {
  // selectKoreanParticleByJongseong with null/undefined jongseong
  assert.equal(tokenizer.selectKoreanParticleByJongseong(null, '(과)와'), '와');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(null, '(을)를'), '를');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(undefined, '(이)가'), '가');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(undefined, '(은)는'), '는');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(null, '(으)로'), '로');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(null, '에서'), '에서');

  // selectKoreanParticleByJongseong with jongseong = 0, 1, 8
  assert.equal(tokenizer.selectKoreanParticleByJongseong(1, '와'), '과');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(0, '과'), '와');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(1, '를'), '을');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(0, '을'), '를');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(1, '가'), '이');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(0, '이'), '가');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(1, '는'), '은');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(0, '은'), '는');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(0, '으로'), '로');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(8, '으로'), '로');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(1, '로'), '으로');
  assert.equal(tokenizer.selectKoreanParticleByJongseong(1, '만'), '만');

  // resolveEnglishWordJongseong branches
  assert.equal(tokenizer.resolveEnglishWordJongseong(''), null);
  assert.equal(tokenizer.resolveEnglishWordJongseong('L'), 8);
  assert.equal(tokenizer.resolveEnglishWordJongseong('M'), 1);
  assert.equal(tokenizer.resolveEnglishWordJongseong('API'), 0); // short uppercase initialism
  assert.equal(tokenizer.resolveEnglishWordJongseong('URL'), 8);
  assert.equal(tokenizer.resolveEnglishWordJongseong('DOM'), 1);
  assert.equal(tokenizer.resolveEnglishWordJongseong('APP'), 1); // in word exception list -> ends with pp
  assert.equal(tokenizer.resolveEnglishWordJongseong('npm'), 1); // no vowels
  assert.equal(tokenizer.resolveEnglishWordJongseong('data'), 0);
  assert.equal(tokenizer.resolveEnglishWordJongseong('file'), 0);
  assert.equal(tokenizer.resolveEnglishWordJongseong('code'), 0);
  assert.equal(tokenizer.resolveEnglishWordJongseong('tool'), 8);
  assert.equal(tokenizer.resolveEnglishWordJongseong('json'), 1);
  assert.equal(tokenizer.resolveEnglishWordJongseong('string'), 1);
  assert.equal(tokenizer.resolveEnglishWordJongseong('check'), 1);
  assert.equal(tokenizer.resolveEnglishWordJongseong('break'), 0);
  assert.equal(tokenizer.resolveEnglishWordJongseong('spec'), 1);
  assert.equal(tokenizer.resolveEnglishWordJongseong('step'), 1);
  assert.equal(tokenizer.resolveEnglishWordJongseong('input'), 1);
  assert.equal(tokenizer.resolveEnglishWordJongseong('stub'), 1);
  assert.equal(tokenizer.resolveEnglishWordJongseong('build'), 0);

  // resolveLastHangulJongseong: empty, strip-only, Hangul, digits, English, symbol
  assert.equal(tokenizer.resolveLastHangulJongseong(''), null);
  assert.equal(tokenizer.resolveLastHangulJongseong('""   '), null);
  assert.equal(tokenizer.resolveLastHangulJongseong('"파일"'), 8);
  assert.equal(tokenizer.resolveLastHangulJongseong('"코드"'), 0);
  assert.equal(tokenizer.resolveLastHangulJongseong('v1'), 8);
  assert.equal(tokenizer.resolveLastHangulJongseong('v7'), 8);
  assert.equal(tokenizer.resolveLastHangulJongseong('v8'), 8);
  assert.equal(tokenizer.resolveLastHangulJongseong('v0'), 1);
  assert.equal(tokenizer.resolveLastHangulJongseong('v3'), 1);
  assert.equal(tokenizer.resolveLastHangulJongseong('v6'), 1);
  assert.equal(tokenizer.resolveLastHangulJongseong('v2'), 0);
  assert.equal(tokenizer.resolveLastHangulJongseong('config.json'), 1);
  assert.equal(tokenizer.resolveLastHangulJongseong('foo$'), null);

  // isAlreadyKoreanOrNonEnglish & isInvalidCachedOrTranslatedText
  assert.equal(tokenizer.isAlreadyKoreanOrNonEnglish(null), true);
  assert.equal(tokenizer.isAlreadyKoreanOrNonEnglish('   '), true);
  assert.equal(tokenizer.isAlreadyKoreanOrNonEnglish('SingleWord'), true);
  assert.equal(tokenizer.isAlreadyKoreanOrNonEnglish('한글이 충분히 포함된 test text'), true);
  assert.equal(tokenizer.isAlreadyKoreanOrNonEnglish('Checking the build configuration now'), false);

  assert.equal(tokenizer.isInvalidCachedOrTranslatedText(null, 'src'), true);
  assert.equal(tokenizer.isInvalidCachedOrTranslatedText('English only', 'src'), true);
  assert.equal(tokenizer.isInvalidCachedOrTranslatedText('한국어 漢字 포함', 'English source'), true);
  assert.equal(tokenizer.isInvalidCachedOrTranslatedText('한국어 漢字 포함', 'Source 漢字'), false);
  assert.equal(tokenizer.isInvalidCachedOrTranslatedText("한국어 's broken' 문장", 'English'), true);
  assert.equal(tokenizer.isInvalidCachedOrTranslatedText('한국어 ⟦T0⟧ 남음', 'English'), true);
  assert.equal(tokenizer.isInvalidCachedOrTranslatedText('한국어 토큰 누락', 'Check ⟦C0⟧ now'), true);
  assert.equal(tokenizer.isInvalidCachedOrTranslatedText('한국어 [C0] 유지', 'Check ⟦C0⟧ now'), false);

  // Protect / restore / fixQuotedKoreanParticles / markdown extraction
  const { protectedText, savedTokens } = tokenizer.protectIdentifiersInThoughtText(
    'Inspect `foo_bar` and "파일" in config.json'
  );
  assert.ok(savedTokens.length >= 3);
  assert.equal(tokenizer.fixQuotedKoreanParticles(''), '');
  assert.equal(tokenizer.fixQuotedKoreanParticles('"---"를 유지'), '"---"를 유지');
  assert.equal(
    tokenizer.restoreIdentifiersInThoughtText('⟦T0⟧와 ⟦T1⟧를 ⟦T2⟧으로 ⟦T99⟧', savedTokens),
    '`foo_bar`와 "파일"을 config.json으로 ⟦T99⟧'
  );
  assert.equal(tokenizer.restoreIdentifiersInThoughtText('', savedTokens), '');
  assert.equal(tokenizer.restoreIdentifiersInThoughtText('"코드"을 확인', null), '"코드"를 확인');

  assert.equal(tokenizer.normalizeMarkdownSegmentToTokenizedText('   '), '');
  const segs = tokenizer.extractTokenizedSegmentsFromMarkdown(
    '```js\nconst x = 1;\n```\n\n## Checking `app.js` **now**\n\n- Inspect __first__ item\n- Verify second item\n\n이미 한국어 문장입니다.'
  );
  assert.equal(segs.length, 3);
  assert.ok(segs[0].includes('⟦C0⟧'));
});

/* ============================================================================
 * 6. src/adapters/translators/local-llm.js
 * ============================================================================ */

test('local-llm: sanitizeLlmOutput, buildChatUrl, adapter lifecycle, unload hint, and retry', async () => {
  assert.equal(
    localLlm.sanitizeLlmOutput('<think>hmm</think>Translate to Korean: 主 ⟦C0⟧が 완료'),
    '주요 ⟦C0⟧가 완료'
  );
  assert.equal(localLlm.sanitizeLlmOutput('"⟦C0⟧가 완료"'), '⟦C0⟧가 완료');
  assert.equal(localLlm.sanitizeLlmOutput("'⟦T0⟧は ⟦T1⟧を ⟦T2⟧の ⟦T3⟧に ⟦T4⟧で'"), '⟦T0⟧는 ⟦T1⟧를 ⟦T2⟧의 ⟦T3⟧에 ⟦T4⟧에서');

  assert.equal(localLlm.buildChatUrl('http://127.0.0.1:11434/v1/', 'ollama'), 'http://127.0.0.1:11434/api/chat');
  assert.equal(localLlm.buildChatUrl('http://127.0.0.1:11434/v1/', 'openai'), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(localLlm.buildChatUrl('http://127.0.0.1:8080', 'openai'), 'http://127.0.0.1:8080/v1/chat/completions');

  assert.throws(() => localLlm.createLocalLlmAdapter({}), TypeError);
  assert.throws(
    () => localLlm.createLocalLlmAdapter({ llmConfigPort: { getLlmConfig: () => ({}) }, fetchFn: null }),
    TypeError
  );

  let cfg = {
    baseUrl: 'http://127.0.0.1:11434',
    model: 'gemma3:4b',
    apiFormat: 'ollama',
    allowRemoteHttps: false,
    timeoutMs: 'invalid',
  };
  let throwCfg = false;
  let subCb = null;
  const fetchCalls = [];
  let fetchMode = 'ollama-ok';

  const adapter = localLlm.createLocalLlmAdapter({
    llmConfigPort: {
      getLlmConfig() {
        if (throwCfg) throw new Error('cfg error');
        return cfg;
      },
      subscribe(cb) {
        subCb = cb;
      },
    },
    fetchFn: async (url, init) => {
      fetchCalls.push({ url, init });
      if (url.endsWith('/api/generate')) {
        return makeJsonResponse({});
      }
      if (fetchMode === 'ollama-ok') {
        return makeJsonResponse({ message: { content: '로컬 올라마 번역입니다.' } });
      }
      if (fetchMode === 'openai-retry') {
        fetchMode = 'openai-ok';
        return makeJsonResponse({ choices: [{ message: { content: 'Still English' } }] });
      }
      if (fetchMode === 'openai-ok') {
        return makeJsonResponse({ choices: [{ message: { content: '오픈AI 호환 번역입니다.' } }] });
      }
      if (fetchMode === 'http-err') {
        return makeJsonResponse({}, { ok: false, status: 503 });
      }
      return null;
    },
  });

  // label & supportsRemote getters (normal, empty model, error fallback)
  assert.equal(adapter.label, '로컬 LLM (gemma3:4b)');
  assert.equal(adapter.supportsRemote, false);
  cfg.model = '';
  assert.equal(adapter.label, '로컬 LLM (gemma3:4b)');
  cfg.model = 'gemma3:4b';
  throwCfg = true;
  assert.equal(adapter.label, '로컬 LLM (Ollama / OpenAI 호환)');
  assert.equal(adapter.supportsRemote, false);
  throwCfg = false;

  // Aborted signal returns ''
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await adapter.translate('Check local', { signal: aborted.signal }), '');

  // Ollama loopback translate tracks lastActiveLoopbackOllama
  assert.equal(await adapter.translate('Checking local ollama translation.'), '로컬 올라마 번역입니다.');

  // Switching config to remote openai triggers unload hint via subscribe
  cfg = {
    baseUrl: 'https://llm.example.com/v1',
    model: 'qwen2.5:7b',
    apiFormat: 'openai-compat',
    allowRemoteHttps: true,
    timeoutMs: 5000,
  };
  assert.equal(adapter.supportsRemote, true);
  subCb();
  assert.ok(fetchCalls.some((c) => c.url === 'http://127.0.0.1:11434/api/generate'));

  // Subscribe ignores invalid config errors
  throwCfg = true;
  subCb();
  throwCfg = false;

  // OpenAI-compat translate with retry on invalid first response
  fetchMode = 'openai-retry';
  const openaiRes = await adapter.translate('Checking OpenAI format now', { cleanText: 'Checking OpenAI format now' });
  assert.equal(openaiRes, '오픈AI 호환 번역입니다.');

  // HTTP error and null response
  fetchMode = 'http-err';
  await assert.rejects(() => adapter.translate('Trigger 503'), /HTTP 503/);
  fetchMode = 'null';
  await assert.rejects(() => adapter.translate('Trigger null'), /HTTP ERR/);

  // Re-activate loopback ollama and verify onDeactivate unloads (even if fetch throws sync)
  cfg = { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', allowRemoteHttps: false };
  fetchMode = 'ollama-ok';
  await adapter.translate('Reactivate ollama');
  adapter.onDeactivate();
  adapter.onDeactivate(); // no-op second call
  assert.equal(fetchCalls.filter((c) => c.url.endsWith('/api/generate')).length, 2);
});

/* ============================================================================
 * 7. src/adapters/translators/custom-provider.js
 * ============================================================================ */

test('custom-provider: validation, template interpolation, response extraction, and adapter', async () => {
  // sanitizeHeaders
  assert.deepEqual(customProvider.sanitizeHeaders(undefined), Object.create(null));
  assert.throws(() => customProvider.sanitizeHeaders(null), /INVALID_CUSTOM_PROVIDER_SPEC/);
  assert.throws(() => customProvider.sanitizeHeaders([]), /INVALID_CUSTOM_PROVIDER_SPEC/);
  assert.throws(() => customProvider.sanitizeHeaders('Authorization: Bearer x'), /INVALID_CUSTOM_PROVIDER_SPEC/);
  assert.throws(() => customProvider.sanitizeHeaders(123), /INVALID_CUSTOM_PROVIDER_SPEC/);
  assert.throws(() => customProvider.sanitizeHeaders({ 'Bad Header': '1' }), RangeError);
  assert.throws(() => customProvider.sanitizeHeaders({ Authorization: 'Bearer x' }), RangeError);
  assert.throws(() => customProvider.sanitizeHeaders({ 'Sec-Fetch-Site': 'none' }), RangeError);
  assert.throws(() => customProvider.sanitizeHeaders({ 'Proxy-Custom': '1' }), RangeError);
  assert.throws(() => customProvider.sanitizeHeaders({ 'X-Test': 'ok\r\nBad: 1' }), RangeError);
  const okHeaders = customProvider.sanitizeHeaders({ 'X-Custom': 'abc', 'X-Empty': null });
  assert.equal(okHeaders['X-Custom'], 'abc');
  assert.equal(okHeaders['X-Empty'], '');

  // sanitizeBodyTemplate
  let deepObj = { leaf: 'ok' };
  for (let i = 0; i < 18; i++) deepObj = { next: deepObj };
  assert.throws(() => customProvider.sanitizeBodyTemplate(deepObj), RangeError);
  assert.throws(() => customProvider.sanitizeBodyTemplate({ bad: undefined }), TypeError);
  const protoCarrier = Object.defineProperty({ keep: [1, true, null] }, '__proto__', {
    value: 'drop',
    enumerable: true,
  });
  assert.throws(() => customProvider.sanitizeBodyTemplate(protoCarrier), /ERR_UNSAFE_JSON_PROTO_KEY/);
  assert.throws(() => customProvider.sanitizeBodyTemplate({ constructor: 'drop' }), /ERR_UNSAFE_JSON_PROTO_KEY/);
  assert.throws(() => customProvider.sanitizeBodyTemplate({ prototype: 'drop' }), /ERR_UNSAFE_JSON_PROTO_KEY/);
  const sanitizedTpl = customProvider.sanitizeBodyTemplate({ keep: [1, true, null] });
  assert.deepEqual(Object.keys(sanitizedTpl), ['keep']);

  // validateResponsePath
  assert.throws(() => customProvider.validateResponsePath(''), TypeError);
  assert.throws(() => customProvider.validateResponsePath(123), TypeError);
  assert.throws(() => customProvider.validateResponsePath('data..text'), RangeError);
  assert.throws(() => customProvider.validateResponsePath('data.__proto__.text'), RangeError);
  assert.equal(customProvider.validateResponsePath(' data . text '), 'data.text');

  // interpolateTemplateNode & extractResponseValue
  const interp = customProvider.interpolateTemplateNode(
    { arr: ['{{text}}', '{{sourceLang}}->{{targetLang}}', 42, false, null] },
    { text: 'Hello', sourceLang: 'en', targetLang: undefined }
  );
  assert.deepEqual(interp.arr, ['Hello', 'en->', 42, false, null]);
  assert.equal(customProvider.extractResponseValue({ a: null }, 'a.b'), '');
  assert.equal(customProvider.extractResponseValue({ a: {} }, 'a.toString'), '');
  assert.equal(customProvider.extractResponseValue({ a: { b: 123 } }, 'a.b'), '');
  assert.equal(customProvider.extractResponseValue({ a: { b: '  결과  ' } }, 'a.b'), '결과');

  // validateCustomProviderSpec errors
  assert.throws(() => customProvider.validateCustomProviderSpec(null), TypeError);
  assert.throws(() => customProvider.validateCustomProviderSpec([]), TypeError);
  assert.throws(() => customProvider.validateCustomProviderSpec({ id: '___' }), RangeError);
  assert.throws(() => customProvider.validateCustomProviderSpec({ id: 'google-translate' }), RangeError);
  assert.throws(() => customProvider.validateCustomProviderSpec({ id: 'local-llm' }), RangeError);
  assert.throws(
    () =>
      customProvider.validateCustomProviderSpec({
        id: 'my-tr',
        endpointUrl: 'http://127.0.0.1:9000/tr?token=secret',
        bodyTemplate: { q: '{{text}}' },
        responsePath: 'out',
      }),
    RangeError
  );
  assert.throws(
    () =>
      customProvider.validateCustomProviderSpec({
        id: 'my-tr',
        endpointUrl: 'http://127.0.0.1:9000/tr',
        method: 'GET',
        bodyTemplate: { q: '{{text}}' },
        responsePath: 'out',
      }),
    RangeError
  );
  assert.throws(
    () =>
      customProvider.validateCustomProviderSpec({
        id: 'my-tr',
        endpointUrl: 'http://127.0.0.1:9000/tr',
        bodyTemplate: 'not-object',
        responsePath: 'out',
      }),
    TypeError
  );

  // createCustomProviderAdapter
  assert.throws(
    () =>
      customProvider.createCustomProviderAdapter(
        { id: 'my-tr', endpointUrl: 'http://127.0.0.1:9000/tr', bodyTemplate: { q: '{{text}}' }, responsePath: 'out' },
        { fetchFn: null }
      ),
    TypeError
  );

  let mode = 'ok';
  const adapter = customProvider.createCustomProviderAdapter(
    {
      id: 'my-remote',
      label: '\u0000  ',
      endpointUrl: 'https://translate.example.com/api',
      allowRemoteHttps: true,
      headers: { 'X-App': 'ktt' },
      bodyTemplate: { q: '{{text}}', sl: '{{sourceLang}}', tl: '{{targetLang}}' },
      responsePath: 'result.text',
      maxConcurrency: 99,
      timeoutMs: 500,
    },
    {
      fetchFn: async () => {
        if (mode === 'ok') return makeJsonResponse({ result: { text: ' 사용자 번역 ' } });
        if (mode === '500') return makeJsonResponse({}, { ok: false, status: 500 });
        return null;
      },
    }
  );

  assert.equal(adapter.label, 'my-remote');
  assert.equal(adapter.supportsRemote, true);
  assert.equal(adapter.maxConcurrency, 8);
  assert.equal(adapter.spec.timeoutMs, 1000);

  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await adapter.translate('Hi', { signal: aborted.signal }), '');
  assert.equal(await adapter.translate('Hi'), '사용자 번역');

  mode = '500';
  await assert.rejects(() => adapter.translate('Hi'), /HTTP 500/);
  mode = 'null';
  await assert.rejects(() => adapter.translate('Hi'), /HTTP ERR/);
});

/* ============================================================================
 * 8. src/adapters/translators/gm-fetch.js
 * ============================================================================ */

test('gm-fetch: detectGmXhr and createUserscriptFetch full lifecycle', async () => {
  // detectGmXhr via globalScope and globalThis (restored in finally)
  const dummyXhr = () => {};
  assert.equal(typeof gmFetch.detectGmXhr({ GM_xmlhttpRequest: dummyXhr }), 'function');
  assert.equal(typeof gmFetch.detectGmXhr({ GM: { xmlHttpRequest: dummyXhr } }), 'function');
  assert.equal(gmFetch.detectGmXhr({}), null);

  const origGmXhr = globalThis.GM_xmlhttpRequest;
  const origGm = globalThis.GM;
  try {
    globalThis.GM_xmlhttpRequest = dummyXhr;
    assert.equal(gmFetch.detectGmXhr({}), dummyXhr);
    delete globalThis.GM_xmlhttpRequest;
    globalThis.GM = { xmlHttpRequest: dummyXhr };
    assert.equal(typeof gmFetch.detectGmXhr({}), 'function');
  } finally {
    if (origGmXhr === undefined) delete globalThis.GM_xmlhttpRequest;
    else globalThis.GM_xmlhttpRequest = origGmXhr;
    if (origGm === undefined) delete globalThis.GM;
    else globalThis.GM = origGm;
  }

  // Fallback when no gmXhr available
  const fb = async () => 'fallback-res';
  assert.strictEqual(gmFetch.createUserscriptFetch({ fallbackFetch: fb, globalScope: {} }), fb);

  // Non-HTTPS URL with and without fallbackFetch
  const fetchNoFallback = gmFetch.createUserscriptFetch({ fallbackFetch: null, gmXhr: () => {} });
  await assert.rejects(() => fetchNoFallback('http://127.0.0.1:11434'), /ERR_NON_HTTPS_WITHOUT_FALLBACK_FETCH/);

  const fetchWithFallback = gmFetch.createUserscriptFetch({ fallbackFetch: fb, gmXhr: () => {} });
  assert.equal(await fetchWithFallback('http://127.0.0.1:11434'), 'fallback-res');

  // Pre-aborted signal
  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    () => fetchNoFallback('https://example.com', { signal: preAborted.signal }),
    (err) => err && err.name === 'AbortError'
  );

  // onload (success, text(), json(), duplicate onload ignored, URL object input, credentials include)
  let capturedReq = null;
  const okFetch = gmFetch.createUserscriptFetch({
    fallbackFetch: null,
    gmXhr(req) {
      capturedReq = req;
      req.onload({ status: 200, statusText: 'OK', responseText: '{"ok":true}' });
      req.onload({ status: 500, statusText: 'ERR', responseText: '' }); // ignored after settled
      req.onerror({ error: 'ignored' });
      req.ontimeout();
      req.onabort();
    },
  });
  const okRes = await okFetch(new URL('https://example.com/api'), {
    method: 'post',
    headers: { 'X-A': '1' },
    body: '{"a":1}',
    credentials: 'include',
  });
  assert.equal(capturedReq.method, 'POST');
  assert.equal(capturedReq.anonymous, false);
  assert.equal(okRes.ok, true);
  assert.equal(await okRes.text(), '{"ok":true}');
  assert.deepEqual(await okRes.json(), { ok: true });

  // onload with empty/missing fields and null init
  const emptyFieldFetch = gmFetch.createUserscriptFetch({
    fallbackFetch: null,
    gmXhr(req) {
      req.onload({});
    },
  });
  const emptyRes = await emptyFieldFetch('https://example.com/empty', null);
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.status, 0);
  assert.equal(emptyRes.statusText, '');
  assert.equal(await emptyRes.text(), '');

  // onerror (with and without err.error), ontimeout, onabort, sync throw
  const errFetch1 = gmFetch.createUserscriptFetch({
    gmXhr(req) {
      req.onerror({ error: 'CUSTOM_NET_ERR' });
    },
  });
  await assert.rejects(() => errFetch1('https://example.com'), /GM_XHR_NETWORK_ERROR/);

  const errFetch2 = gmFetch.createUserscriptFetch({
    gmXhr(req) {
      req.onerror(null);
    },
  });
  await assert.rejects(() => errFetch2('https://example.com'), /GM_XHR_NETWORK_ERROR/);

  const timeoutFetch = gmFetch.createUserscriptFetch({
    gmXhr(req) {
      req.ontimeout();
    },
  });
  await assert.rejects(() => timeoutFetch('https://example.com'), /GM_XHR_TIMEOUT/);

  const abortCbFetch = gmFetch.createUserscriptFetch({
    gmXhr(req) {
      req.onabort();
    },
  });
  await assert.rejects(
    () => abortCbFetch('https://example.com'),
    (err) => err && err.name === 'AbortError'
  );

  const throwFetch = gmFetch.createUserscriptFetch({
    gmXhr() {
      throw new Error('SYNC_XHR_FAIL');
    },
  });
  await assert.rejects(() => throwFetch('https://example.com'), /GM_XHR_NETWORK_ERROR/);

  // Mid-flight AbortSignal aborts reqHandle (even when reqHandle.abort throws)
  let abortCalled = false;
  const ctrl = new AbortController();
  const midFlightFetch = gmFetch.createUserscriptFetch({
    gmXhr() {
      return {
        abort() {
          abortCalled = true;
          throw new Error('abort throw ignored');
        },
      };
    },
  });
  const pending = midFlightFetch('https://example.com', { signal: ctrl.signal });
  ctrl.abort();
  await assert.rejects(
    () => pending,
    (err) => err && err.name === 'AbortError'
  );
  assert.equal(abortCalled, true);
});

/* ============================================================================
 * 9. src/core/dictionary-port.js
 * ============================================================================ */

test('dictionary-port: catalog validation, exact/pattern lookup, LRU eviction, and accessors', () => {
  assert.throws(() => createDictionaryCatalog({ exactEntries: 'not-array' }), TypeError);
  assert.throws(() => createDictionaryCatalog({ exactEntries: [123] }), TypeError);
  assert.throws(
    () => createDictionaryCatalog({ exactEntries: [{ source: 'grp', entries: [['only-one']] }] }),
    TypeError
  );
  assert.throws(() => createDictionaryCatalog({ patternMatcher: 'not-fn' }), TypeError);
  assert.throws(() => createDictionaryCatalog({ exactEntries: [['Key', 42]] }), TypeError);
  assert.throws(
    () =>
      createDictionaryCatalog({
        exactEntries: [
          ['Dup', '하나'],
          { source: 'second', entries: [['Dup', '둘']] },
        ],
      }),
    /Duplicate dictionary key "Dup" between default and second/
  );

  let patternCalls = 0;
  const catalog = createDictionaryCatalog({
    exactEntries: [
      ['Settings', '설정'],
      { entries: [['Cancel', '취소']] },
    ],
    patternMatcher(text) {
      patternCalls += 1;
      return text.startsWith('Step ') ? `단계 ${text.slice(5)}` : null;
    },
    maxCacheSize: 2,
  });

  assert.equal(catalog.size, 2);
  assert.equal(catalog.hasExact('Settings'), true);
  assert.equal(catalog.hasExact('Missing'), false);
  assert.equal(catalog.getExact('Settings'), '설정');
  assert.equal(catalog.getExact('Missing'), null);
  assert.deepEqual(catalog.entries(), [
    ['Settings', '설정'],
    ['Cancel', '취소'],
  ]);

  assert.equal(catalog.translateSync(null), null);
  assert.equal(catalog.translateSync('   '), null);
  assert.equal(catalog.translateSync('  Settings  '), '설정');

  // Pattern cache hit + LRU eviction (maxCacheSize=2) + clearPatternCache
  assert.equal(catalog.translateSync('Step 1'), '단계 1');
  assert.equal(catalog.translateSync('Step 1'), '단계 1');
  assert.equal(patternCalls, 1);
  assert.equal(catalog.translateSync('Step 2'), '단계 2');
  assert.equal(catalog.translateSync('Step 3'), '단계 3'); // evicts Step 1
  assert.equal(catalog.translateSync('Step 1'), '단계 1');
  assert.equal(patternCalls, 4);

  catalog.clearPatternCache();
  assert.equal(catalog.translateSync('NoMatch'), null);

  // Without patternMatcher
  const exactOnly = createDictionaryCatalog({ exactEntries: [['OK', '확인']], maxCacheSize: 0 });
  assert.equal(exactOnly.translateSync('Unknown'), null);
});

/* ============================================================================
 * 10. src/core/provider-registry.js
 * ============================================================================ */

test('provider-registry: normalization, registration validation, getters, unregister, and listeners', () => {
  assert.equal(providerRegistry.normalizeProviderId(null), null);
  assert.equal(providerRegistry.normalizeProviderId('  '), null);
  assert.equal(providerRegistry.normalizeProviderId('__proto__'), null);
  assert.equal(providerRegistry.normalizeProviderId('bad id!'), null);
  assert.equal(providerRegistry.normalizeProviderId('alias1', { alias1: 'constructor' }), null);
  assert.equal(providerRegistry.normalizeProviderId('alias2', { alias2: 'bad id!' }), null);
  assert.equal(providerRegistry.normalizeProviderId('Alias3', { alias3: 'my-prov' }), 'my-prov');

  const reg = providerRegistry.createProviderRegistry({ aliasMap: { g: 'google-translate' } });
  assert.throws(() => reg.registerProvider(null), TypeError);
  assert.throws(() => reg.registerProvider({ id: 'bad id!' }), RangeError);
  assert.throws(() => reg.registerProvider({ id: 'valid-id' }), TypeError);

  const events = [];
  reg.onChange('not-fn')();
  const offBad = reg.onChange(() => {
    throw new Error('listener boom');
  });
  const offGood = reg.onChange((ev) => events.push(ev));

  const rec = reg.registerProvider({
    id: 'google-translate',
    label: '   ',
    description: 123,
    maxConcurrency: 'bad',
    async translate(t) {
      return t;
    },
  });
  assert.equal(rec.label, 'google-translate');
  assert.equal(rec.description, '');
  assert.equal(rec.supportsRemote, false);
  assert.equal(rec.maxConcurrency, 2);
  assert.equal(rec.onDeactivate, null);

  const rec2 = reg.registerProvider({
    id: 'custom-one',
    label: '  Custom One  ',
    description: 'desc',
    supportsRemote: true,
    maxConcurrency: 20,
    onDeactivate() {},
    async translate(t) {
      return t;
    },
  });
  assert.equal(rec2.label, 'Custom One');
  assert.equal(rec2.description, 'desc');
  assert.equal(rec2.supportsRemote, true);
  assert.equal(rec2.maxConcurrency, 8);
  assert.equal(typeof rec2.onDeactivate, 'function');

  assert.equal(reg.listProviders().length, 2);
  assert.deepEqual(reg.listProviderIds(), ['google-translate', 'custom-one']);
  assert.equal(reg.unregisterProvider('missing-id'), false);
  assert.equal(reg.unregisterProvider('g'), true);
  assert.equal(reg.hasProvider('google-translate'), false);
  assert.equal(reg.getProvider('___'), null);

  offBad();
  offGood();
  assert.equal(events.length, 3);
});

/* ============================================================================
 * 11. src/adapters/translators/default-providers.js
 * ============================================================================ */

test('default-providers: bundle creation, signatures, cache variants, and retranslate check', () => {
  const bundle = defaultProviders.createDefaultProviderBundle();
  const fetchFn = async () => makeJsonResponse({});
  const llmConfigPort = { getLlmConfig: () => defaultProviders.DEFAULT_LLM_CONFIG };
  const cloudApiConfigPort = { getCloudApiConfig: () => defaultProviders.DEFAULT_CLOUD_API_CONFIG };

  const withoutCloud = bundle.createBuiltinProviders({ fetchFn, llmConfigPort });
  assert.deepEqual(
    withoutCloud.map((p) => p.id),
    ['google-translate', 'local-llm']
  );

  const withCloud = bundle.createBuiltinProviders({ fetchFn, llmConfigPort, cloudApiConfigPort });
  assert.deepEqual(
    withCloud.map((p) => p.id),
    ['google-translate', 'local-llm', 'cloud-api']
  );

  const custom = bundle.createCustomProvider(
    { id: 'my-c', endpointUrl: 'http://127.0.0.1:9000/tr', bodyTemplate: { q: '{{text}}' }, responsePath: 'text' },
    { fetchFn }
  );
  assert.equal(custom.id, 'my-c');

  assert.equal(bundle.getRuntimeConfigSignature(null), '');
  assert.equal(bundle.getRuntimeConfigSignature({}), '|||false|');
  assert.equal(
    bundle.getRuntimeConfigSignature({ apiFormat: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'm', allowRemoteHttps: true, timeoutMs: 5000 }),
    'ollama|http://127.0.0.1:11434|m|true|5000'
  );

  assert.equal(bundle.getCloudApiConfigSignature(null), '');
  assert.equal(bundle.getCloudApiConfigSignature({}), '|||');
  assert.equal(
    bundle.getCloudApiConfigSignature({ preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 20000 }),
    'openai|https://api.openai.com/v1|gpt-4o-mini|20000'
  );

  assert.equal(bundle.getProviderCacheVariant('local-llm', { apiFormat: 'ollama', baseUrl: 'u', model: 'm', timeoutMs: 1 }, null), 'ollama|u|m|1');
  assert.equal(bundle.getProviderCacheVariant('local-llm', {}, null), '|||');
  assert.equal(
    bundle.getProviderCacheVariant('cloud-api', null, { preset: 'gemini', baseUrl: 'g', model: 'm2', timeoutMs: 2 }),
    'gemini|g|m2|2'
  );
  assert.equal(bundle.getProviderCacheVariant('cloud-api', null, {}), '|||');
  assert.equal(bundle.getProviderCacheVariant('google-translate', {}, {}), '');

  assert.equal(bundle.shouldRetranslateOnConfigChange('local-llm'), true);
  assert.equal(bundle.shouldRetranslateOnConfigChange('cloud-api'), true);
  assert.equal(bundle.shouldRetranslateOnConfigChange('google-translate'), false);
});

/* ============================================================================
 * 12. src/adapters/translators/google-translate.js
 * ============================================================================ */

test('google-translate: createLinkedAbort and createGoogleTranslateAdapter edge cases', async () => {
  // createLinkedAbort with pre-aborted signal, live signal, and timer firing
  const preAborted = new AbortController();
  preAborted.abort();
  const linkedPre = googleTranslate.createLinkedAbort(preAborted.signal, 1000);
  assert.equal(linkedPre.signal.aborted, true);
  linkedPre.cleanup();

  let timerFn = null;
  let cleared = false;
  const liveCtrl = new AbortController();
  const linkedLive = googleTranslate.createLinkedAbort(
    liveCtrl.signal,
    500,
    (fn) => {
      timerFn = fn;
      return 7;
    },
    (id) => {
      if (id === 7) cleared = true;
    }
  );
  assert.equal(linkedLive.signal.aborted, false);
  timerFn();
  assert.equal(linkedLive.signal.aborted, true);
  linkedLive.cleanup();
  assert.equal(cleared, true);

  // Plain signal-like object without addEventListener/removeEventListener
  const linkedPlain = googleTranslate.createLinkedAbort({ aborted: false }, 1000);
  assert.equal(linkedPlain.signal.aborted, false);
  linkedPlain.cleanup();

  // Adapter validation & translate branches
  assert.throws(() => googleTranslate.createGoogleTranslateAdapter({ fetchFn: null }), TypeError);

  let mode = 'ok';
  const urls = [];
  const adapter = googleTranslate.createGoogleTranslateAdapter({
    endpointUrl: 'https://translate.googleapis.com/translate_a/single?foo=1',
    fetchFn: async (url) => {
      urls.push(url);
      if (mode === 'ok') return makeJsonResponse([[['안녕 ', 'Hello '], ['세계', 'World'], [123], null]]);
      if (mode === 'malformed') return makeJsonResponse({ not: 'array' });
      if (mode === 'http-429') return makeJsonResponse({}, { ok: false, status: 429 });
      return null;
    },
  });

  assert.equal(await adapter.translate('Hello', { signal: preAborted.signal }), '');
  assert.equal(await adapter.translate('Hello World', { sourceLang: 'en', targetLang: 'ko' }), '안녕 세계');
  assert.ok(urls[0].includes('?foo=1&client=gtx'));

  mode = 'malformed';
  assert.equal(await adapter.translate('Hello'), '');

  mode = 'http-429';
  await assert.rejects(() => adapter.translate('Hello'), /HTTP 429/);

  mode = 'null';
  await assert.rejects(() => adapter.translate('Hello'), /HTTP ERR/);
});
