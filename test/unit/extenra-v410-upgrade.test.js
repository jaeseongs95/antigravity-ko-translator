'use strict';

/**
 * Extenra v4.1.0 Alignment, Structured Diagnostics (`ctx.security.sanitizeError`),
 * Zero-Raw-Echo Allowlist, `settingsBridge.rejectSecrets: true`, Endpoint Hardening,
 * and Release Packager Hardlink/Collision Regression Suite (Wave 2B — v4.1.0).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Window } = require('happy-dom');

const { validateAddonManifestContract, loadSourceAddonManifest } = require('../../host/addon-registry');
const {
  isStrictDiagnosticCode,
  extractBaseReasonCode,
  sanitizeErrorLocal,
  redactSensitiveText,
} = require('../../src/core/secret-redactor');
const {
  isForbiddenIp,
  isForbiddenInternalHostname,
  validateTranslationEndpointUrl,
} = require('../../src/adapters/translators/endpoint-validator');
const {
  extractCloudApiErrorDetail,
  normalizeCloudProviderErrorCode,
  formatCloudApiError,
  fetchCloudApiModels,
  probeCloudApiConnection,
  createCloudApiAdapter,
} = require('../../src/adapters/translators/cloud-api');
const {
  createSecurityFacade,
  createHostCapabilityAdapter,
  createHostAwareFetch,
} = require('../../src/adapters/antigravity/host-capability-adapter');
const {
  sanitizeUiErrorCode,
  formatErrorMessage,
  formatUpdateErrorMessage,
  formatImportErrorMessage,
  formatUiInputOrProbeError,
  createQuickSettingsUi,
} = require('../../src/adapters/antigravity/quick-settings-ui');
const {
  assertNoArchivePathCollisions,
  buildDeterministicTarGz,
  packRelease,
} = require('../../scripts/pack-release');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'addon-manifest.v3.json');

function resolveExtenraRoot() {
  const candidates = [
    path.resolve(REPO_ROOT, '..', 'extenra'),
    path.resolve(REPO_ROOT, '..', 'antigravity-addons'),
  ];
  return (
    candidates.find(
      (dir) =>
        fs.existsSync(path.join(dir, 'packages', 'sdk', 'src', 'test-host.js')) &&
        fs.existsSync(path.join(dir, 'packages', 'sdk', 'bin', 'ag-addon.js')) &&
        fs.existsSync(path.join(dir, 'src', 'core', 'diagnostic-normalizer.js'))
    ) || null
  );
}

// ============================================================================
// TC-V410-01: settingsBridge.rejectSecrets opt-in & addon-registry validation
// ============================================================================
test('TC-V410-01: addon-manifest.v3.json declares settingsBridge.rejectSecrets: true and addon-registry rejects non-boolean values', () => {
  const manifest = loadSourceAddonManifest(MANIFEST_PATH);
  assert.equal(manifest.version, '5.0.0');
  assert.equal(manifest.compatibility.minHostVersion, '5.0.0');
  assert.equal(manifest.settingsBridge.rejectSecrets, true);

  for (const okVal of [true, false, undefined]) {
    const sb = { fileName: 'ko_translator_settings.json', maxBytes: 65536 };
    if (okVal !== undefined) sb.rejectSecrets = okVal;
    const res = validateAddonManifestContract({ ...manifest, settingsBridge: sb }, null, {
      hostVersion: '5.0.0',
      checkFilesExist: false,
    });
    assert.equal(res.ok, true, `rejectSecrets=${String(okVal)} should be accepted`);
  }

  for (const badVal of ['true', 'false', 1, 0, null, {}, []]) {
    const res = validateAddonManifestContract(
      { ...manifest, settingsBridge: { fileName: 'ko_translator_settings.json', maxBytes: 65536, rejectSecrets: badVal } },
      null,
      { hostVersion: '5.0.0', checkFilesExist: false }
    );
    assert.equal(res.ok, false, `non-boolean rejectSecrets=${JSON.stringify(badVal)} must fail`);
    assert.equal(res.reason, 'ERR_INVALID_SETTINGS_BRIDGE_REJECT_SECRETS');
  }
});

// ============================================================================
// TC-V410-02: Security facade sanitizeError wiring, diagnostic consumption & fallback
// ============================================================================
test('TC-V410-02: createSecurityFacade wires ctx.security.sanitizeError, exposes hasStructuredDiagnostics, and createHostAwareFetch consumes res.diagnostic', async () => {
  // 1. Local Fail-Closed Allowlist sanitizer basics
  assert.equal(isStrictDiagnosticCode('ERR_NET_TIMEOUT'), true);
  assert.equal(isStrictDiagnosticCode('ERR_NET_HOST_NOT_ALLOWED:evil.example'), false);
  assert.equal(extractBaseReasonCode('ERR_NET_HOST_NOT_ALLOWED:evil.example'), 'ERR_NET_HOST_NOT_ALLOWED');
  assert.equal(extractBaseReasonCode('raw free text secret=sk-1234567890'), null);

  const localSys = sanitizeErrorLocal({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1 secret=LEAK' });
  assert.equal(localSys.code, 'ERR_NET_CONNECTION_REFUSED');
  assert.equal(localSys.reason, 'ERR_NET_CONNECTION_REFUSED');
  assert.equal(localSys.category, 'network');
  assert.equal(localSys.retryable, true);
  assert.equal(Object.isFrozen(localSys), true);
  assert.equal(localSys.safeSummary.includes('LEAK'), false);

  const localStatus = sanitizeErrorLocal({ status: 429, message: 'rate limited Bearer SECRET_TOKEN' });
  assert.equal(localStatus.code, 'ERR_RATE_LIMITED');
  assert.equal(localStatus.httpStatus, 429);
  assert.equal(localStatus.safeSummary.includes('SECRET_TOKEN'), false);

  // httpStatus / statusCode / 5xx fallback classification
  assert.equal(sanitizeErrorLocal({ httpStatus: 503 }).code, 'ERR_SERVICE_UNAVAILABLE');
  assert.equal(sanitizeErrorLocal({ statusCode: 409 }).code, 'ERR_CONFLICT');
  assert.equal(sanitizeErrorLocal({ statusCode: 400 }).code, 'ERR_INVALID_REQUEST');
  assert.equal(sanitizeErrorLocal({ statusCode: 401 }).code, 'ERR_AUTH_REQUIRED');
  assert.equal(sanitizeErrorLocal({ statusCode: 403 }).code, 'ERR_PERMISSION_DENIED');
  assert.equal(sanitizeErrorLocal({ statusCode: 504 }).code, 'ERR_TIMEOUT');
  assert.equal(sanitizeErrorLocal(null).code, 'ERR_UNKNOWN');

  // PEM private key block redaction (complete, truncated, non-private-key BEGIN preserved)
  const pemComplete = 'before -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAsecretkey\n-----END RSA PRIVATE KEY----- after';
  assert.equal(redactSensitiveText(pemComplete), 'before [REDACTED] after');
  const pemTrunc = 'before -----BEGIN PRIVATE KEY-----\nTRUNCATED_KEY_MATERIAL';
  assert.equal(redactSensitiveText(pemTrunc), 'before [REDACTED]');
  const pemCert = '-----BEGIN CERTIFICATE-----\nPUBLIC_CERT_BODY\n-----END CERTIFICATE-----';
  assert.equal(redactSensitiveText(pemCert), pemCert);

  // Sentinel idempotency (REDACTED, [REDACTED], bullet mask) verified unconditionally without sibling extenra
  assert.equal(redactSensitiveText('password="REDACTED"'), 'password="REDACTED"');
  assert.equal(redactSensitiveText('Bearer REDACTED'), 'Bearer REDACTED');
  assert.equal(redactSensitiveText('Authorization: Bearer [REDACTED]'), 'Authorization: Bearer [REDACTED]');
  assert.equal(redactSensitiveText('https://REDACTED:REDACTED@api.example.com/v1?api_key=REDACTED'), 'https://REDACTED:REDACTED@api.example.com/v1?api_key=REDACTED');
  assert.equal(redactSensitiveText('api_key=••••••••'), 'api_key=••••••••');

  // Real DOMException AbortError / TimeoutError & AbortController.signal.reason (prototype .name/.message getters)
  const abortCtrl = new AbortController();
  abortCtrl.abort();
  const abortedDiag = sanitizeErrorLocal(abortCtrl.signal.reason);
  assert.equal(abortedDiag.code, 'ERR_NET_ABORTED');
  assert.equal(abortedDiag.category, 'timeout');
  assert.equal(abortedDiag.retryable, true);
  assert.equal(sanitizeErrorLocal(new DOMException('timed out', 'TimeoutError')).code, 'ERR_NET_TIMEOUT');

  // Uppercase credentials / arbitrary UPPER_SNAKE strings MUST fail closed (never echoed as closed code)
  assert.equal(sanitizeErrorLocal('AKIAIOSFODNN7EXAMPLE').code, 'ERR_UNKNOWN');
  assert.equal(sanitizeErrorLocal('AKIAIOSFODNN7EXAMPLE:raw-secret').code, 'ERR_UNKNOWN');
  assert.equal(sanitizeErrorLocal({ reason: 'ASIA1234567890ABCDEF' }).code, 'ERR_UNKNOWN');
  assert.equal(sanitizeErrorLocal({ code: 'PROD_SECRET_TOKEN_2026' }).code, 'ERR_UNKNOWN');
  assert.equal(formatErrorMessage('AKIAIOSFODNN7EXAMPLE'), '저장 실패 (ERR_SETTINGS_SAVE_FAILED)');
  assert.equal(formatCloudApiError('AKIAIOSFODNN7EXAMPLE'), '외부 API 요청에 실패했습니다 (ERR_CLOUD_API_REQUEST_FAILED)');
  assert.equal(
    sanitizeErrorLocal(new RangeError('Endpoint URL must not contain userinfo credentials')).code,
    'ERR_ENDPOINT_MALFORMED_URL'
  );

  const localCodeHttp = sanitizeErrorLocal('ERR_CLOUD_API_HTTP_503');
  assert.equal(localCodeHttp.code, 'ERR_CLOUD_API_HTTP_503');
  assert.equal(localCodeHttp.httpStatus, 503);

  // 2. Host with sanitizeError only (e.g. restricted Userscript) -> available=true, hasSanitizeError=true
  const hostCalls = [];
  const hostOnlySanitize = createSecurityFacade({
    security: {
      sanitizeError(err, opts) {
        hostCalls.push({ err, opts });
        if (err && err.code === 'ERR_NET_TIMEOUT') {
          return Object.freeze({
            code: 'ERR_NET_TIMEOUT',
            reason: 'ERR_DIFFERENT_REASON',
            category: 'permission',
            httpStatus: 403,
            retryable: false,
            safeSummary: 'Blocked by host policy.',
          });
        }
        const fb = (opts && opts.fallbackCode) || 'ERR_UNKNOWN';
        return Object.freeze({
          code: fb,
          reason: fb,
          category: 'internal',
          httpStatus: null,
          retryable: false,
          safeSummary: 'Unexpected host error.',
        });
      },
    },
  });
  assert.equal(hostOnlySanitize.available, true);
  assert.equal(hostOnlySanitize.hasSanitizeError, true);
  const hostRes = hostOnlySanitize.sanitizeError({ code: 'ERR_NET_TIMEOUT' });
  assert.equal(hostRes.code, 'ERR_NET_TIMEOUT');
  assert.equal(hostRes.reason, 'ERR_NET_TIMEOUT');
  assert.equal(hostRes.httpStatus, 403);
  assert.equal(hostCalls.length, 1);

  // Plugin-local non-ERR_ closed codes & errno recover cleanly even when host returns custom opts.fallbackCode
  const pluginLocalRes = hostOnlySanitize.sanitizeError(new Error('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL'), {
    fallbackCode: 'ERR_INVALID_LLM_CONFIG',
  });
  assert.equal(pluginLocalRes.code, 'FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
  assert.match(
    formatUiInputOrProbeError(new Error('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL'), hostOnlySanitize, {
      fallbackCode: 'ERR_INVALID_LLM_CONFIG',
    }),
    /비밀 쿼리 파라미터/
  );
  assert.match(
    formatImportErrorMessage(new Error('FORBIDDEN_SECRET_FIELD_IN_SETTINGS'), hostOnlySanitize),
    /평문 API 키가 포함된 파일은 가져올 수 없습니다/
  );
  assert.match(
    formatUiInputOrProbeError(new Error('ECONNREFUSED'), hostOnlySanitize, {
      fallbackCode: 'ERR_NET_REQUEST_FAILED',
      prefix: '연결 실패',
    }),
    /ECONNREFUSED/
  );

  // Arbitrary raw exception stays ERR_UNKNOWN (Zero-Raw-Echo)
  const rawRes = hostOnlySanitize.sanitizeError(new Error('boom Authorization: Bearer sk-leak-999999999'));
  assert.equal(rawRes.code, 'ERR_UNKNOWN');
  assert.equal(rawRes.safeSummary.includes('sk-leak'), false);

  // 3. Throwing or malformed host sanitizeError falls back cleanly to local sanitizer
  const badHostSec = createSecurityFacade({
    security: {
      sanitizeError() {
        throw new Error('host sanitizer crashed');
      },
    },
  });
  assert.equal(badHostSec.sanitizeError({ name: 'AbortError' }).code, 'ERR_NET_ABORTED');

  const malformedHostSec = createSecurityFacade({
    security: {
      sanitizeError: () => ({ code: 'not valid!!' }),
    },
  });
  assert.equal(malformedHostSec.sanitizeError({ name: 'TimeoutError' }).code, 'ERR_NET_TIMEOUT');

  // Host returning un-allowlisted uppercase credential (e.g., AWS AKIA key) MUST be rejected fail-closed (B-3R)
  const leakyHostSec = createSecurityFacade({
    security: {
      sanitizeError: (raw) => ({
        code: typeof raw === 'string' ? raw : 'AKIAIOSFODNN7EXAMPLE',
        reason: typeof raw === 'string' ? raw : 'AKIAIOSFODNN7EXAMPLE',
        category: 'internal',
        httpStatus: null,
        retryable: false,
        safeSummary: 'Unexpected',
      }),
    },
  });
  assert.equal(leakyHostSec.sanitizeError('AKIAIOSFODNN7EXAMPLE').code, 'ERR_UNKNOWN');
  assert.equal(formatErrorMessage('AKIAIOSFODNN7EXAMPLE', leakyHostSec), '저장 실패 (ERR_SETTINGS_SAVE_FAILED)');
  assert.equal(formatImportErrorMessage('OTHER_ERR', leakyHostSec), '설정 가져오기 실패 (ERR_SETTINGS_IMPORT_FAILED)');

  // 4. Adapter exposes hasStructuredDiagnostics & hostAwareFetch consumes res.diagnostic
  const adapted = createHostCapabilityAdapter({
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator', version: '4.1.0', trustLevel: 'trusted' },
    env: {
      surface: 'desktop',
      hostVersion: '5.0.0',
      capabilities: { hasStructuredDiagnostics: true, hasNetHttps: true },
    },
    ui: {
      registerStatusItem: () => () => {},
      registerSettingsPage: () => () => {},
      registerCommand: () => () => {},
      openModal: () => ({ close() {} }),
      injectStyle: () => {},
      removeStyle: () => {},
    },
    storage: { get: async () => null, set: async () => {} },
    lifecycle: { onDispose: () => {} },
    net: {
      canFetch: () => ({ allowed: true }),
      fetch: async (url) => {
        if (url.includes('/abort')) {
          return {
            ok: false,
            status: 0,
            reason: 'ERR_NET_ABORTED',
            diagnostic: { code: 'ERR_NET_ABORTED', category: 'timeout', httpStatus: null, retryable: true, safeSummary: 'Aborted' },
          };
        }
        if (url.includes('/legacy')) {
          return {
            ok: false,
            status: 0,
            reason: 'ERR_NET_HOST_NOT_ALLOWED:legacy-leaked.example',
          };
        }
        return {
          ok: false,
          status: 0,
          reason: 'raw legacy failure evil-leaked.example',
          diagnostic: {
            code: 'ERR_NET_HOST_NOT_ALLOWED',
            category: 'permission',
            httpStatus: null,
            retryable: false,
            safeSummary: 'Target host is not allowed.',
          },
        };
      },
    },
  });
  assert.equal(adapted.hasStructuredDiagnostics, true);

  const hostFetch = createHostAwareFetch({ hostCapability: adapted });
  await assert.rejects(
    () => hostFetch('https://api.openai.com/v1/models'),
    (err) => {
      assert.equal(err.message, 'ERR_NET_HOST_NOT_ALLOWED');
      assert.equal(err.code, 'ERR_NET_HOST_NOT_ALLOWED');
      assert.equal(err.diagnostic && err.diagnostic.code, 'ERR_NET_HOST_NOT_ALLOWED');
      assert.equal(err.message.includes('evil-leaked.example'), false);
      return true;
    }
  );
  await assert.rejects(
    () => hostFetch('https://api.openai.com/legacy'),
    (err) => {
      assert.equal(err.message, 'ERR_NET_HOST_NOT_ALLOWED');
      assert.equal(err.code, 'ERR_NET_HOST_NOT_ALLOWED');
      assert.equal(err.message.includes('legacy-leaked.example'), false);
      return true;
    }
  );
  await assert.rejects(
    () => hostFetch('https://api.openai.com/abort'),
    (err) => err && err.name === 'AbortError'
  );

  // 5. External nav blocks new internal TLDs (.lan/.home/.corp/.intranet/.arpa/.home.arpa)
  const extCap = createHostCapabilityAdapter({
    apiVersion: 3,
    meta: { pluginId: 'ko-thought-translator' },
    env: { surface: 'desktop', openExternal: async () => ({ ok: true }) },
    ui: {
      registerStatusItem: () => () => {},
      registerSettingsPage: () => () => {},
      registerCommand: () => () => {},
      openModal: () => ({ close() {} }),
      injectStyle: () => {},
      removeStyle: () => {},
    },
    storage: { get: async () => null, set: async () => {} },
    lifecycle: { onDispose: () => {} },
  });
  for (const host of ['router.lan', 'nas.home', 'api.corp', 'wiki.intranet', 'home.arpa', 'printer.home.arpa']) {
    const res = await extCap.externalNav.openExternal(`https://${host}/docs`);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_EXTERNAL_PRIVATE_HOST_FORBIDDEN');
  }
});

// ============================================================================
// TC-V410-03: Cloud API Zero-Raw-Echo & provider standard error code Allowlist
// ============================================================================
test('TC-V410-03: cloud-api enforces Zero-Raw-Echo while mapping standard provider error codes and preserving HTTP 400 retry', async () => {
  assert.equal(normalizeCloudProviderErrorCode('invalid_api_key'), 'ERR_CLOUD_API_AUTH_FAILED');
  assert.equal(normalizeCloudProviderErrorCode('insufficient_quota'), 'ERR_CLOUD_API_QUOTA_EXCEEDED');
  assert.equal(normalizeCloudProviderErrorCode('rate_limit_error'), 'ERR_CLOUD_API_RATE_LIMITED');
  assert.equal(normalizeCloudProviderErrorCode('RESOURCE_EXHAUSTED'), 'ERR_CLOUD_API_RATE_LIMITED');
  assert.equal(normalizeCloudProviderErrorCode('model_not_found'), 'ERR_CLOUD_API_MODEL_NOT_FOUND');
  assert.equal(normalizeCloudProviderErrorCode('overloaded_error'), 'ERR_CLOUD_API_OVERLOADED');
  assert.equal(normalizeCloudProviderErrorCode('context_length_exceeded'), 'ERR_CLOUD_API_CONTEXT_TOO_LONG');
  assert.equal(normalizeCloudProviderErrorCode('arbitrary secret sk-12345'), '');

  // Provider standard codes map cleanly, while raw error messages are NEVER echoed
  const quotaDetail = await extractCloudApiErrorDetail({
    text: async () => JSON.stringify({ error: { code: 'insufficient_quota', message: 'Billing secret=TOP_SECRET_123' } }),
  });
  assert.equal(quotaDetail, 'ERR_CLOUD_API_QUOTA_EXCEEDED');
  const formattedQuota = formatCloudApiError(429, quotaDetail);
  assert.match(formattedQuota, /한도\/잔액 부족 \(HTTP 429\)/);
  assert.equal(formattedQuota.includes('TOP_SECRET_123'), false);

  assert.match(formatCloudApiError(404, 'model_not_found'), /선택한 모델을 찾을 수 없습니다 \(HTTP 404\)/);
  assert.match(formatCloudApiError(400, 'context_length_exceeded'), /요청 텍스트 길이 초과 \(HTTP 400\)/);
  assert.match(formatCloudApiError(529, 'overloaded_error'), /서버 일시 혼잡 \(HTTP 529\)/);
  assert.match(formatCloudApiError(404), /리소스 또는 모델을 찾을 수 없습니다 \(HTTP 404\)/);
  assert.match(formatCloudApiError(504), /요청 시간 초과 \(HTTP 504\)/);
  assert.match(formatCloudApiError(418), /외부 API HTTP 오류 \(418\)/);

  // HTTP 400 temperature unsupported retry STILL succeeds without echoing raw error text
  let calls = 0;
  const adapter = createCloudApiAdapter({
    cloudApiConfigPort: {
      getCloudApiConfig: () => ({
        preset: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        timeoutMs: 5000,
      }),
    },
    fetchFn: async (_url, init) => {
      calls += 1;
      const body = JSON.parse(init.body);
      if (calls === 1) {
        assert.equal(body.temperature, 0);
        return {
          ok: false,
          status: 400,
          text: async () =>
            JSON.stringify({
              error: { message: 'Unsupported value: temperature is not supported; leak sk-secret-abc12345' },
            }),
        };
      }
      assert.equal('temperature' in body, false);
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message: { content: '재시도 번역 성공' } }] }),
      };
    },
  });
  const translated = await adapter.translate('Retry test sentence.');
  assert.equal(translated, '재시도 번역 성공');
  assert.equal(calls, 2);

  // Fetch models failure with raw secret in body NEVER echoes body
  const modelsFail = await fetchCloudApiModels({
    config: { preset: 'anthropic', baseUrl: 'https://api.anthropic.com', model: '' },
    fetchFn: async () => ({
      ok: false,
      status: 529,
      text: async () => JSON.stringify({ error: { type: 'overloaded_error', message: 'secret_dump=RAW_ANTHROPIC_SECRET' } }),
    }),
  });
  assert.equal(modelsFail.ok, false);
  assert.equal(modelsFail.code, 'ERR_CLOUD_API_OVERLOADED');
  assert.equal(modelsFail.reason.includes('RAW_ANTHROPIC_SECRET'), false);
  assert.match(modelsFail.reason, /서버 일시 혼잡/);

  // Probe with unmapped raw HTTP 500 text NEVER echoes text
  const probeFail = await probeCloudApiConnection({
    config: { preset: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5-mini' },
    fetchFn: async () => ({
      ok: false,
      status: 500,
      text: async () => 'upstream crash: Bearer sk-live-SUPERSECRET99999',
    }),
  });
  assert.equal(probeFail.ok, false);
  assert.equal(probeFail.reason.includes('SUPERSECRET99999'), false);
  assert.equal(probeFail.reason.includes('upstream crash'), false);
  assert.match(probeFail.reason, /외부 API 서버 일시 오류 \(HTTP 500\)/);
});

// ============================================================================
// TC-V410-04: Endpoint validator closed codes + Zero-Raw-Echo + IPv6 ranges
// ============================================================================
test('TC-V410-04: endpoint-validator emits closed error codes with zero host/protocol interpolation and blocks IPv6 transition ranges', () => {
  assert.equal(isForbiddenInternalHostname('router.lan'), true);
  assert.equal(isForbiddenInternalHostname('home.arpa'), true);
  assert.equal(isForbiddenInternalHostname('api.openai.com'), false);

  // All 5 former dynamic echo sites emit strictly closed codes with zero host/protocol interpolation
  assert.throws(
    () => validateTranslationEndpointUrl('https://secret-host.example.com/v1', { allowRemoteHttps: false }),
    (err) => err instanceof RangeError && err.message === 'ERR_ENDPOINT_NON_HTTPS_FORBIDDEN'
  );
  assert.throws(
    () => validateTranslationEndpointUrl('http://secret-host.example.com/v1', { allowRemoteHttps: true }),
    (err) => err instanceof RangeError && err.message === 'ERR_ENDPOINT_NON_HTTPS_FORBIDDEN'
  );
  assert.throws(
    () => validateTranslationEndpointUrl('https://secret.corp/v1', { allowRemoteHttps: true }),
    (err) => err instanceof RangeError && err.message === 'ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN'
  );
  assert.throws(
    () => validateTranslationEndpointUrl('https://intranet-secret-host/v1', { allowRemoteHttps: true }),
    (err) => err instanceof RangeError && err.message === 'ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN'
  );
  assert.throws(
    () => validateTranslationEndpointUrl('https://10.20.30.40/v1', { allowRemoteHttps: true }),
    (err) => err instanceof RangeError && err.message === 'ERR_ENDPOINT_PRIVATE_IP_FORBIDDEN'
  );
  assert.throws(
    () => validateTranslationEndpointUrl('gopher://secret.example.com/1', { allowRemoteHttps: true }),
    (err) => err instanceof RangeError && err.message === 'ERR_ENDPOINT_UNSUPPORTED_PROTOCOL'
  );

  // IPv6 transition ranges unconditionally blocked (aligned with Extenra v4.1.0 net-policy.js)
  for (const blockedV6 of [
    '[::ffff:8.8.8.8]',
    '[::ffff:127.0.0.1]',
    '[64:ff9b::8.8.8.8]',
    '[64:ff9b::10.0.0.1]',
    '[64:ff9b:1::8.8.8.8]',
    '[2002:0808:0808::1]',
    '[2001:0000:4136:e378:8000:63bf:3fff:fdd2]',
    '[::8.8.8.8]',
    '[::ffff:0:8.8.8.8]',
  ]) {
    assert.equal(isForbiddenIp(blockedV6), true, `Expected ${blockedV6} to be blocked`);
    assert.throws(
      () => validateTranslationEndpointUrl(`https://${blockedV6}/v1`, { allowRemoteHttps: true }),
      /^RangeError: ERR_ENDPOINT_PRIVATE_IP_FORBIDDEN$/
    );
  }
  assert.equal(isForbiddenIp('[2606:4700:4700::1111]'), false);
});

// ============================================================================
// TC-V410-05: Quick Settings UI formatters & all 17 error sinks Zero-Raw-Echo
// ============================================================================
test('TC-V410-05: quick-settings-ui 3 formatters, formatUiInputOrProbeError, and all UI error sinks enforce Zero-Raw-Echo while preserving probe success output', async () => {
  const RAW_LEAK = 'RAW_SECRET_LEAK_sk-proj-999999999';

  // 1. 3 formatters fallback never echo raw text
  assert.equal(formatErrorMessage(`boom ${RAW_LEAK}`), '저장 실패 (ERR_SETTINGS_SAVE_FAILED)');
  assert.equal(
    formatErrorMessage('ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN'),
    '보안상 평문 시크릿이 포함된 설정은 저장할 수 없습니다.'
  );
  assert.equal(formatUpdateErrorMessage(`boom ${RAW_LEAK}`), '업데이트 실패 (ERR_PLUGIN_UPDATE_FAILED)');
  assert.equal(formatImportErrorMessage(`boom ${RAW_LEAK}`), '설정 가져오기 실패 (ERR_SETTINGS_IMPORT_FAILED)');

  // 2. formatUiInputOrProbeError maps known codes and fails closed on arbitrary text
  assert.match(formatUiInputOrProbeError(new Error('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL')), /비밀 쿼리 파라미터/);
  assert.match(formatUiInputOrProbeError(new Error('ERR_INVALID_LLM_TIMEOUT_MS')), /1000~120000ms/);
  assert.match(formatUiInputOrProbeError(new Error('ERR_CLOUD_API_MODEL_REQUIRED')), /모델을 선택하거나 직접 입력/);
  assert.match(formatUiInputOrProbeError(new Error('ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN')), /내부 호스트명/);
  assert.match(formatUiInputOrProbeError(new Error('ERR_ENDPOINT_PRIVATE_IP_FORBIDDEN')), /사설·루프백·예약 IP/);
  assert.match(formatUiInputOrProbeError(new Error('ERR_ENDPOINT_NON_HTTPS_FORBIDDEN')), /원격 HTTPS/);
  assert.match(formatUiInputOrProbeError(new Error('ERR_ENDPOINT_UNSUPPORTED_PROTOCOL')), /지원하지 않는 프로토콜/);
  assert.match(formatUiInputOrProbeError(new Error('ECONNREFUSED'), null, { prefix: '연결 실패' }), /ECONNREFUSED/);
  assert.equal(
    formatUiInputOrProbeError(new Error(RAW_LEAK), null, { fallbackCode: 'ERR_NET_REQUEST_FAILED', prefix: '연결 실패' }),
    '연결 실패: 네트워크 요청에 실패했습니다 (ERR_NET_REQUEST_FAILED)'
  );
  assert.equal(sanitizeUiErrorCode(new Error(RAW_LEAK), 'ERR_UNKNOWN'), 'ERR_UNKNOWN');

  // 3. Full DOM modal exercise across corrupted banner, LLM/Cloud connection failures, bridge/update/file/clipboard fails, and L3086 success sample
  const win = new Window({ url: 'https://antigravity.local/' });
  const doc = win.document;
  try {
    const toasts = [];
    let fetchHandler = async () => {
      throw new Error(`network fail ${RAW_LEAK}`);
    };
    const mockHostCap = createHostCapabilityAdapter({
      apiVersion: 3,
      meta: { pluginId: 'ko-thought-translator', version: '4.1.0', trustLevel: 'trusted' },
      env: {
        surface: 'remote-web',
        hostVersion: '5.0.0',
        capabilities: { hasStructuredDiagnostics: true, hasSecrets: true },
        getRemoteBridgeState: () => ({ available: true, connected: false, baseUrl: null }),
        onRemoteBridgeChange: () => () => {},
        openExternal: async () => ({ ok: false, reason: `raw open fail ${RAW_LEAK}` }),
      },
      security: {
        redactText: (s) => String(s).replace(/SAMPLE_SECRET_12345/g, '[HOST_MASKED]'),
        sanitizeError: (err, opts) => sanitizeErrorLocal(err, opts),
      },
      secrets: {
        getPersistenceMode: () => 'os-encrypted',
        has: async () => true,
        set: async () => ({ ok: false, reason: `raw vault fail ${RAW_LEAK}` }),
        delete: async () => true,
      },
      updates: {
        getStatus: async () => ({
          ok: true,
          supported: true,
          updateAvailable: true,
          latestVersion: '4.2.0',
          releaseUrl: 'https://github.com/jaeseongs95/antigravity-ko-translator/releases/tag/v4.2.0',
        }),
        check: async () => {
          throw new Error(`check boom ${RAW_LEAK}`);
        },
        requestUpdate: async () => ({ ok: false, supported: true, applied: false, reason: `apply boom ${RAW_LEAK}` }),
        onStatusChange: () => () => {},
      },
      files: {
        exportText: async () => ({ ok: false, reason: `export boom ${RAW_LEAK}` }),
        importText: async () => ({ ok: false, reason: `import boom ${RAW_LEAK}` }),
      },
      clipboard: {
        writeText: async () => ({ ok: false, reason: `clip boom ${RAW_LEAK}` }),
      },
      ui: {
        showToast: (t) => {
          toasts.push(t);
          return { id: 't', dismiss() {} };
        },
        openHostBridgeDialog: () => ({ ok: false, reason: `dialog boom ${RAW_LEAK}` }),
        registerStatusItem: () => () => {},
        registerSettingsPage: () => () => {},
        registerCommand: () => () => {},
        openModal: () => {
          const el = doc.createElement('div');
          doc.body.appendChild(el);
          return {
            element: el,
            bodyEl: el,
            close() {
              if (el.parentNode) el.parentNode.removeChild(el);
            },
          };
        },
        injectStyle: () => {},
        removeStyle: () => {},
      },
      storage: { get: async () => null, set: async () => {} },
      lifecycle: { onDispose: () => {} },
    });

    const translator = {
      getStatus: () => ({
        version: '4.1.0',
        enabled: false,
        translateThinking: true,
        showThinking: true,
        translateStaticUi: true,
        provider: 'local-llm',
        cacheSize: 0,
        lastError: `raw corrupt ${RAW_LEAK}`,
      }),
      getConfigSnapshot: () => ({
        schemaVersion: 1,
        enabled: false,
        translateThinking: true,
        showThinking: true,
        translateStaticUi: true,
        provider: 'local-llm',
        llmConfig: {
          baseUrl: 'http://127.0.0.1:11434',
          model: 'gemma3:4b',
          apiFormat: 'ollama',
          allowRemoteHttps: false,
          timeoutMs: 15000,
        },
        cloudApiConfig: {
          preset: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          model: 'gpt-5-mini',
          timeoutMs: 20000,
        },
        customProviders: [],
        cacheSize: 0,
        failClosed: true,
        settingsCorrupted: true,
        settingsMissing: false,
        lastError: `raw corrupt ${RAW_LEAK}`,
        canSaveSettings: true,
      }),
      saveSettings: async () => ({ ok: false, reason: `raw save fail ${RAW_LEAK}` }),
      retranslateNow: () => {},
      subscribeStatus: () => () => {},
    };

    const ui = createQuickSettingsUi({
      win,
      doc,
      translator,
      hostCapability: mockHostCap,
      fetchFn: (...args) => fetchHandler(...args),
    });
    ui.openModal();
    const root = ui.getOpenModalRoot();

    // L1978 corrupted banner must NEVER leak raw secret
    const banner = root.querySelector('[data-testid="ko-qs-corrupt-banner"]');
    assert.equal(banner.textContent.includes(RAW_LEAK), false);
    assert.match(banner.textContent, /SETTINGS_FILE_CORRUPTED/);

    // L2040 remote bridge dialog fail
    root.querySelector('[data-testid="ko-qs-bridge-connect"]').click();
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').textContent.includes(RAW_LEAK), false);
    assert.match(root.querySelector('[data-testid="ko-qs-feedback"]').textContent, /ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE/);

    // L3033 LLM test connection raw error throw -> Zero-Raw-Echo
    root.querySelector('[data-testid="ko-qs-llm-test"]').click();
    await new Promise((r) => setTimeout(r, 20));
    const llmResEl = root.querySelector('[data-testid="ko-qs-llm-test-result"]');
    assert.equal(llmResEl.textContent.includes(RAW_LEAK), false);
    assert.match(llmResEl.textContent, /ERR_NET_REQUEST_FAILED/);

    // L2975 save fail with raw secret -> Zero-Raw-Echo
    root.querySelector('[data-testid="ko-qs-save"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(root.querySelector('[data-testid="ko-qs-feedback"]').textContent.includes(RAW_LEAK), false);
    assert.match(root.querySelector('[data-testid="ko-qs-feedback"]').textContent, /ERR_SETTINGS_SAVE_FAILED/);

    // Switch to Cloud API -> test L2584 (models fail), L3090 (probe fail), AND L3086 (probe ok sample keeps redactUiText!)
    root.querySelector('[data-testid="ko-qs-engine-cloud-api"]').click();
    await new Promise((r) => setTimeout(r, 20));
    const cloudResEl = root.querySelector('[data-testid="ko-qs-cloud-test-result"]');

    root.querySelector('[data-testid="ko-qs-cloud-models-refresh"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(cloudResEl.textContent.includes(RAW_LEAK), false);
    assert.match(cloudResEl.textContent, /모델 목록 불러오기 실패/);

    root.querySelector('[data-testid="ko-qs-cloud-test"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(cloudResEl.textContent.includes(RAW_LEAK), false);
    assert.match(cloudResEl.textContent, /연결 실패/);

    // L3086: probe.ok sample output keeps redactUiText (NOT Zero-Raw-Echo)
    fetchHandler = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '준비됨 SAMPLE_SECRET_12345' } }] }),
    });
    root.querySelector('[data-testid="ko-qs-cloud-test"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.match(cloudResEl.textContent, /연결 성공 · 응답: 준비됨 \[HOST_MASKED\]/);

    // L1179, L1200, L1236 update bar + release link + export/import/clipboard raw failures
    root.querySelector('[data-testid="ko-qs-update-release"]').click();
    root.querySelector('[data-testid="ko-qs-update-check"]').click();
    await new Promise((r) => setTimeout(r, 20));
    root.querySelector('[data-testid="ko-qs-update-apply"]').click();
    root.querySelector('[data-testid="ko-qs-export-settings"]').click();
    root.querySelector('[data-testid="ko-qs-import-settings"]').click();
    root.querySelector('[data-testid="ko-qs-copy-diag"]').click();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(root.querySelector('[data-testid="ko-qs-update-status"]').textContent.includes(RAW_LEAK), false);
    for (const toast of toasts) {
      assert.equal(String(toast.message || '').includes(RAW_LEAK), false, `Toast leaked raw secret: ${toast.message}`);
    }
    ui.dispose();
  } finally {
    win.happyDOM.close();
  }
});

// ============================================================================
// TC-V410-06: scripts/pack-release.js rejectHardlinks & path collision guards
// ============================================================================
test('TC-V410-06: pack-release rejects hardlinks (nlink > 1) and case-insensitive / file-dir archive path collisions', () => {
  // 1. Path collision checks (exact duplicate, case-insensitive collision, file-vs-directory prefix collision)
  assert.doesNotThrow(() =>
    assertNoArchivePathCollisions([
      { name: 'pkg/a.js', content: '1' },
      { name: 'pkg/dir/b.js', content: '2' },
    ])
  );
  assert.throws(
    () => buildDeterministicTarGz([{ name: 'pkg/a.js', content: '1' }, { name: 'pkg/a.js', content: '2' }]),
    /ERR_RELEASE_PATH_COLLISION/
  );
  assert.throws(
    () => buildDeterministicTarGz([{ name: 'pkg/File.js', content: '1' }, { name: 'pkg/file.js', content: '2' }]),
    /ERR_RELEASE_PATH_COLLISION/
  );
  assert.throws(
    () => buildDeterministicTarGz([{ name: 'pkg/sub', content: '1' }, { name: 'pkg/sub/child.js', content: '2' }]),
    /ERR_RELEASE_PATH_COLLISION/
  );
  assert.throws(
    () => buildDeterministicTarGz([{ name: 'pkg/SUB/child.js', content: '1' }, { name: 'pkg/sub', content: '2' }]),
    /ERR_RELEASE_PATH_COLLISION/
  );

  // 2. Hardlink rejection inside repo directory during packRelease
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-v410-pack-hl-'));
  try {
    const fakeRepo = path.join(tmpBase, 'repo');
    const outDir = path.join(tmpBase, 'out');
    for (const d of ['dist', 'host', 'scripts', 'skills', 'src']) {
      fs.mkdirSync(path.join(fakeRepo, d), { recursive: true });
    }
    for (const f of ['LICENSE', 'README.md', 'addon-manifest.v3.json', 'package-lock.json', 'package.json', 'plugin.json']) {
      fs.copyFileSync(path.join(REPO_ROOT, f), path.join(fakeRepo, f));
    }
    fs.writeFileSync(path.join(fakeRepo, 'dist', 'renderer.js'), '// renderer\n', 'utf8');
    fs.writeFileSync(path.join(fakeRepo, 'host', 'a.js'), '// a\n', 'utf8');
    fs.writeFileSync(path.join(fakeRepo, 'scripts', 'b.js'), '// b\n', 'utf8');
    fs.writeFileSync(path.join(fakeRepo, 'skills', 'c.md'), '# c\n', 'utf8');
    const outsideTarget = path.join(tmpBase, 'outside-secret.js');
    fs.writeFileSync(outsideTarget, '// hardlinked\n', 'utf8');
    fs.linkSync(outsideTarget, path.join(fakeRepo, 'src', 'hardlinked.js'));

    assert.throws(
      () => packRelease({ repoRoot: fakeRepo, outDir, includeUserscript: false, verifyBundle: false }),
      /ERR_RELEASE_HARDLINK_FORBIDDEN/
    );
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

// ============================================================================
// TC-V410-07: Real Extenra v4.1.0 SDK & ag-addon check End-to-End Parity
// ============================================================================
test(
  'TC-V410-07: Real Extenra v5.0.0 SDK createTestHost verifies hasStructuredDiagnostics, ctx.security.sanitizeError, settingsBridge.rejectSecrets: true, and ag-addon check',
  { skip: resolveExtenraRoot() || process.env.CI === 'true' ? false : 'Sibling extenra v5.0.0 repo not present locally' },
  async () => {
    const extenraRoot = resolveExtenraRoot();
    if (!extenraRoot) {
      assert.fail('Sibling extenra repository is required to run SDK parity tests in CI');
    }
    const { createTestHost } = require(path.join(extenraRoot, 'packages', 'sdk', 'src', 'test-host.js'));
    const agAddonBin = path.join(extenraRoot, 'packages', 'sdk', 'bin', 'ag-addon.js');
    const manifest = loadSourceAddonManifest(MANIFEST_PATH);

    // 1. Real Extenra v4.1.0 ag-addon check detects addon-manifest.v3.json cleanly with 0 violations
    const agOut = execFileSync(process.execPath, [agAddonBin, 'check', '--manifest', 'addon-manifest.v3.json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.ok(typeof agOut === 'string');

    // 2. Real Extenra v4.1.0 createTestHost Desktop parity
    const host = createTestHost({
      surface: 'desktop',
      hostVersion: '5.0.0',
      themeMode: 'dark',
      initialSettings: {
        'ko-thought-translator': {
          status: 'ok',
          revision: 1,
          data: {
            schemaVersion: 1,
            enabled: true,
            translateThinking: true,
            showThinking: true,
            translateStaticUi: true,
            provider: 'google-translate',
          },
        },
      },
    });
    let mountedCtx = null;
    await host.mountPlugin(manifest, (ctx) => {
      mountedCtx = ctx;
    });
    try {
      assert.equal(mountedCtx.env.capabilities.hasStructuredDiagnostics, true);
      assert.equal(typeof mountedCtx.security.sanitizeError, 'function');

      const adapted = createHostCapabilityAdapter(mountedCtx);
      assert.equal(adapted.hasStructuredDiagnostics, true);
      assert.equal(adapted.security.hasSanitizeError, true);

      // ctx.security.sanitizeError Zero-Raw-Echo + reason === code
      const sanitized = adapted.security.sanitizeError(new Error('raw crash Authorization: Bearer sk-proj-LEAK999'));
      assert.equal(sanitized.code, 'ERR_UNKNOWN');
      assert.equal(sanitized.reason, 'ERR_UNKNOWN');
      assert.equal(sanitized.safeSummary.includes('LEAK999'), false);

      // Real Extenra v4.1.0 pureV3 boundary MUST reject un-allowlisted uppercase credentials (B-3R)
      assert.equal(adapted.security.sanitizeError('AKIAIOSFODNN7EXAMPLE').code, 'ERR_UNKNOWN');
      assert.equal(adapted.security.sanitizeError({ reason: 'ASIA1234567890ABCDEF' }).code, 'ERR_UNKNOWN');
      assert.equal(formatErrorMessage('AKIAIOSFODNN7EXAMPLE', adapted.security), '저장 실패 (ERR_SETTINGS_SAVE_FAILED)');
      assert.equal(
        formatErrorMessage({ reason: 'AKIAIOSFODNN7EXAMPLE' }, adapted.security),
        '저장 실패 (ERR_SETTINGS_SAVE_FAILED)'
      );
      assert.equal(
        formatImportErrorMessage('OTHER_ERR', adapted.security),
        '설정 가져오기 실패 (ERR_SETTINGS_IMPORT_FAILED)'
      );

      // Real Extenra v4.1.0 + custom fallbackCode preserves plugin-local validation/import/errno codes
      assert.match(
        formatUiInputOrProbeError(new Error('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL'), adapted.security, {
          fallbackCode: 'ERR_INVALID_LLM_CONFIG',
        }),
        /비밀 쿼리 파라미터/
      );
      assert.match(
        formatImportErrorMessage(new Error('FORBIDDEN_SECRET_FIELD_IN_SETTINGS'), adapted.security),
        /평문 API 키가 포함된 파일은 가져올 수 없습니다/
      );
      assert.match(
        formatImportErrorMessage(new Error('UNSUPPORTED_SETTINGS_SCHEMA_VERSION'), adapted.security),
        /지원하지 않는 설정 스키마 버전/
      );
      assert.match(
        formatImportErrorMessage(new Error('DUPLICATE_CUSTOM_PROVIDER_ID:foo'), adapted.security),
        /중복된 사용자 정의 프로바이더 ID/
      );
      assert.match(
        formatUiInputOrProbeError(new Error('ECONNREFUSED'), adapted.security, {
          fallbackCode: 'ERR_NET_REQUEST_FAILED',
          prefix: '연결 실패',
        }),
        /ECONNREFUSED/
      );
      assert.match(
        formatUiInputOrProbeError(
          new RangeError('Endpoint URL must not contain userinfo credentials'),
          adapted.security,
          { fallbackCode: 'ERR_INVALID_LLM_CONFIG' }
        ),
        /올바른 서버 주소 형식이 아닙니다/
      );

      // ctx.security.redactText & local redactSensitiveText sentinel idempotency
      assert.equal(adapted.security.redactText('Bearer [REDACTED]'), 'Bearer [REDACTED]');
      assert.equal(adapted.security.redactText('password="REDACTED"'), 'password="REDACTED"');
      assert.equal(redactSensitiveText('Bearer [REDACTED]'), 'Bearer [REDACTED]');
      assert.equal(redactSensitiveText('password="REDACTED"'), 'password="REDACTED"');

      // settingsBridge.rejectSecrets: true blocks plaintext secret on host boundary with diagnostic
      const secretReject = await mountedCtx.settingsBridge.save({
        schemaVersion: 1,
        enabled: true,
        apiKey: 'sk-proj-plaintext1234567890',
      });
      assert.equal(secretReject.ok, false);
      assert.equal(secretReject.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
      assert.equal(secretReject.diagnostic && secretReject.diagnostic.code, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
      assert.equal(Object.isFrozen(secretReject.diagnostic), true);
      assert.equal(
        formatErrorMessage(secretReject, adapted.security),
        '보안상 평문 시크릿이 포함된 설정은 저장할 수 없습니다.'
      );
    } finally {
      host.disposePlugin('ko-thought-translator');
    }
  }
);
