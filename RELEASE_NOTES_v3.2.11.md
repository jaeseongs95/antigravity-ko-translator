# Release Notes — `v3.2.11` (Wave 6 Security Hardening Release · `I-0052`)

## English

### Security Fixes (`ANTIGRAVITY_KO_TRANSLATOR-I-0052` Wave 6 Re-Audit)
1. **[MEDIUM / W6-01 — `SEC-05` Alias Bypass] Blocked All 11 Built-In Provider Aliases from Shadowing or Deleting Built-In Providers**:
   - Extracted `BUILTIN_PROVIDER_IDS` and `PROVIDER_ALIAS_MAP` into a shared single source of truth (`src/adapters/translators/provider-constants.js`) imported by both `default-providers.js` and `custom-provider.js`.
   - Updated `validateCustomProviderSpec()` (`src/adapters/translators/custom-provider.js`) to resolve and reject all 11 built-in provider aliases (`google`, `gtx`, `local`, `llm`, `ollama`, `cloud`, `api`, `openai`, `claude`, `anthropic`, `gemini`) in addition to the 3 canonical built-in IDs (`google-translate`, `local-llm`, `cloud-api`).
   - Added defense-in-depth enforcement in `src/runtime/bootstrap.js` (`assertCustomProviderIdAllowed` in both `syncDeclarativeCustomProviders()` and `registerCustomProvider()`, plus built-in protection in declarative removal cleanup) so no custom provider or custom `providerBundle` can silently overwrite or delete a built-in provider.
2. **[LOW / W6-02] Fail-Closed Desktop Loopback Policy (`hasLocalLoopback: false`)**:
   - Restricted the `fallback-loopback` port-11434 route in `resolveHostManagedFetchRoute()` (`src/adapters/antigravity/host-capability-adapter.js`) strictly to `v3Ctx.env.surface === 'remote-web'`, ensuring Desktop (and any non-`remote-web` surface) fails closed with `ERR_NET_LOOPBACK_NOT_ALLOWED` when `hasLocalLoopback` is `false`.
3. **[LOW / W6-03] Fail-Closed `secretHeaders` Descriptor Validation & `v3Ctx.storage` `customProviders` Pre-Validation**:
   - Hardened `areSecretHeadersAllowedForUrl()` and `hasRequestedSecretHeaders()` (`src/adapters/antigravity/host-capability-adapter.js`) to fail closed (`ERR_SECRET_HOST_MISMATCH`) on non-object/array/empty `secretHeaders`, invalid header names, non-object descriptors, missing/untrimmed/unknown `secretKey`, or invalid/CRLF `prefix`.
   - Added `sanitizeStoredCustomProviders()` in `sanitizeStoredSettings()` so invalid, duplicate, alias-shadowing, secret-bearing, or SSRF `customProviders` entries are stripped before persisting to or hydrating from `v3Ctx.storage`.
4. **[Rule 7] Regression Test Coverage**:
   - Added end-to-end Wave 6 regression tests in `test/unit/security-audit-i0052.test.js` covering all 11 built-in aliases across `validateCustomProviderSpec`, `createCustomProviderAdapter`, `host/config-store.js`, and live `bootstrap.js` + `providerRegistry` translation/removal flows, plus `W6-02` and `W6-03` (**20 suites / 126 tests, 0 skipped**).

---

## 한국어

### 보안 결함 시정 (`ANTIGRAVITY_KO_TRANSLATOR-I-0052` Wave 6 재감사)
1. **[MEDIUM / W6-01 — `SEC-05` 별칭 우회] 빌트인 프로바이더 11개 별칭 섀도잉 및 삭제 완전 차단**:
   - `BUILTIN_PROVIDER_IDS`와 `PROVIDER_ALIAS_MAP`을 단일 원천 모듈(`src/adapters/translators/provider-constants.js`)로 분리해 `default-providers.js`와 `custom-provider.js`가 공유하도록 통합했습니다.
   - `validateCustomProviderSpec()`(`src/adapters/translators/custom-provider.js`)가 3개 정식 ID(`google-translate`, `local-llm`, `cloud-api`)뿐만 아니라 11개 빌트인 별칭(`google`, `gtx`, `local`, `llm`, `ollama`, `cloud`, `api`, `openai`, `claude`, `anthropic`, `gemini`) 및 대소문자/공백 변형까지 모두 거부하도록 수정했습니다.
   - `src/runtime/bootstrap.js`의 `syncDeclarativeCustomProviders()`, `registerCustomProvider()`, 선언적 제거 정리 루프에 `assertCustomProviderIdAllowed` 및 빌트인 보호 가드를 추가해 커스텀 프로바이더가 빌트인 프로바이더를 덮어쓰거나 삭제하지 못하도록 심층 방어를 적용했습니다.
2. **[LOW / W6-02] Desktop `hasLocalLoopback: false` 시 포트 11434 `fallbackFetch` 우회 차단**:
   - `src/adapters/antigravity/host-capability-adapter.js`의 `resolveHostManagedFetchRoute()`가 `v3Ctx.env.surface === 'remote-web'`인 경우에만 포트 11434 `fallback-loopback` 경로를 허용하도록 제한해, Desktop 등 비-원격웹 표면에서 호스트가 루프백을 차단(`hasLocalLoopback: false`)하면 즉시 `ERR_NET_LOOPBACK_NOT_ALLOWED`로 Fail-Closed 처리합니다.
3. **[LOW / W6-03] `secretHeaders` 비정상 디스크립터 Fail-Closed 및 `v3Ctx.storage` `customProviders` 사전 검증**:
   - `areSecretHeadersAllowedForUrl()` 및 `hasRequestedSecretHeaders()`에서 비객체/배열/빈 `secretHeaders`, 잘못된 헤더명, 비객체 디스크립터, 누락·공백·미등록 `secretKey`, 비정상/CRLF `prefix`를 모두 `ERR_SECRET_HOST_MISMATCH`로 Fail-Closed 차단하도록 강화했습니다.
   - `sanitizeStoredSettings()`에 `sanitizeStoredCustomProviders()`를 추가해 `v3Ctx.storage` 저장·구독 전에 `validateCustomProviderSpec()` 기반 사전 검증으로 별칭 충돌·시크릿 헤더/쿼리·SSRF·중복 항목을 제거합니다.
4. **[Rule 7] 회귀 테스트 보강**:
   - `test/unit/security-audit-i0052.test.js`에 11개 빌트인 별칭 전수 차단 및 `providerRegistry`/`bootstrap` 통합(선언적 등록·제거·명령적 등록·번역 경로) 테스트와 `W6-02`, `W6-03` 회귀 테스트를 추가했습니다(**20스위트 / 126테스트, 0 skipped**).
