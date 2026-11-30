# Release Notes — `v3.2.10` (Security Hardening Release · `I-0052`)

## English

### Security Fixes (`ANTIGRAVITY_KO_TRANSLATOR-I-0052`)
1. **[HIGH / SEC-01] Cloud API 1st-Party Preset & Secret Key Hostname Binding**:
   - Bound 1st-party Cloud API presets (`openai` → `api.openai.com`, `anthropic` → `api.anthropic.com`, `gemini` → `generativelanguage.googleapis.com`) to their official HTTPS hostnames in `validateCloudApiConfig()` (`src/adapters/translators/cloud-api.js`), throwing `ERR_CLOUD_API_PRESET_HOST_MISMATCH` on mismatch.
   - Added defense-in-depth `secretHeaders` key-to-hostname enforcement in `src/adapters/antigravity/host-capability-adapter.js` (`ERR_SECRET_HOST_MISMATCH`) so 1st-party vault secrets (`cloud_api_key_openai`, `cloud_api_key_anthropic`, `cloud_api_key_gemini`) can never be transmitted to any other host, even another host-approved domain.
   - Hardened `src/adapters/antigravity/quick-settings-ui.js` to unconditionally reset `cloudUrlInput` to `nextPreset.baseUrl` on preset change and block `autoLoadModels` when the URL does not pass preset validation.
2. **[MEDIUM / SEC-02] Eliminated DOM Attribute Injection / XSS Gadget in `ui-localizer.js`**:
   - Replaced untrusted DOM `[data-agy-orig-attr]` JSON parsing in `localizeAttributesInRoot()` and `restoreAllMutatedNodes()` with a private closure `WeakMap`, strict `['placeholder', 'title', 'aria-label']` whitelist, string-type validation, and host-ignored element guard.
3. **[MEDIUM / SEC-03] Enforced Fail-Closed Extenra Network Policy & Custom-Provider `Content-Type` Immutability**:
   - Removed the fail-open `fallbackFetch` bypass on `ERR_NET_HOST_NOT_ALLOWED` / `ERR_NET_LOOPBACK_NOT_ALLOWED` in `src/adapters/antigravity/host-capability-adapter.js`, and blocked arbitrary loopback ports (non-11434) and unlisted HTTPS hosts from bypassing Extenra in host-managed mode.
   - Blocked `Content-Type` header overrides in `src/adapters/translators/custom-provider.js` (both at validation time and runtime header assembly).
4. **[MEDIUM / SEC-04] Enforced `redirect: 'error'` SSRF Defense in Userscript `gm-fetch.js`**:
   - Forwarded `redirect` to `GM_xmlhttpRequest` and rejected `3xx` status codes or redirected `res.finalUrl` values with `ERR_REDIRECT_DISALLOWED` when `redirect: 'error'` is requested.
5. **[LOW / SEC-05..07] Defense-in-Depth Hardening**:
   - Reserved `'cloud-api'` in `validateCustomProviderSpec()` to prevent built-in adapter shadowing.
   - Added `permissions: { contents: read }` and pinned all `actions/*` and `jaeseongs95/extenra` checkouts to 40-character commit SHAs in `.github/workflows/ci.yml`.
   - Blocked RFC 8215 local-use NAT64 `64:ff9b:1::/48` unconditionally and blocked `localhost.localdomain` / `*.localdomain` in `src/adapters/translators/endpoint-validator.js`.

---

## 한국어

### 보안 결함 시정 (`ANTIGRAVITY_KO_TRANSLATOR-I-0052`)
1. **[HIGH / SEC-01] Cloud API 1st-party 프리셋 및 비밀키 공식 도메인 고정**:
   - `openai`(`api.openai.com`), `anthropic`(`api.anthropic.com`), `gemini`(`generativelanguage.googleapis.com`) 프리셋이 타사 호스트를 허용하지 않도록 `validateCloudApiConfig()`에 호스트명 검증(`ERR_CLOUD_API_PRESET_HOST_MISMATCH`)을 추가했습니다.
   - `host-capability-adapter.js`에서도 1st-party 시크릿 키(`cloud_api_key_openai`, `cloud_api_key_anthropic`, `cloud_api_key_gemini`)가 공식 도메인 외 다른 호스트로 전송되지 않도록 `ERR_SECRET_HOST_MISMATCH` 심층 방어를 적용했습니다.
   - `quick-settings-ui.js`에서 프리셋 전환 시 `cloudUrlInput`을 항상 새 프리셋의 기본 URL로 초기화하고, 호스트 불일치 시 자동 모델 조회(`autoLoadModels`)를 차단했습니다.
2. **[MEDIUM / SEC-02] `ui-localizer.js` DOM 속성 인젝션/XSS 가젯 제거**:
   - 미검증 DOM `[data-agy-orig-attr]` JSON 파싱을 제거하고, 클로저 `WeakMap`에 원본 속성을 격리 보관하며 `['placeholder', 'title', 'aria-label']` 화이트리스트·문자열 검증·호스트 무시 영역 제외를 강제했습니다.
3. **[MEDIUM / SEC-03] Extenra 네트워크 권한 Fail-Closed 및 `Content-Type` 덮어쓰기 차단**:
   - `host-capability-adapter.js`의 `ERR_NET_HOST_NOT_ALLOWED` / `ERR_NET_LOOPBACK_NOT_ALLOWED` `fallbackFetch` 우회를 제거하고, 호스트 관리 모드에서 11434 외 임의 루프백 포트 및 미승인 HTTPS 호스트 요청을 즉시 Fail-Closed 차단합니다.
   - `custom-provider.js`에서 `Content-Type` 헤더 재정의를 금지하고 런타임에 `application/json`을 강제합니다.
4. **[MEDIUM / SEC-04] Userscript `gm-fetch.js` `redirect: 'error'` SSRF 방어 추가**:
   - `GM_xmlhttpRequest`에 `redirect` 옵션을 전달하고, `onload`에서 `3xx` 상태 코드 또는 변경된 `res.finalUrl`을 감지하면 `ERR_REDIRECT_DISALLOWED`로 거부합니다.
5. **[LOW / SEC-05..07] 심층 방어 보강**:
   - `custom-provider.js` 예약 ID에 `'cloud-api'`를 추가해 내장 어댑터 섀도잉을 차단했습니다.
   - `.github/workflows/ci.yml`에 `permissions: contents: read`를 명시하고 모든 액션 및 `jaeseongs95/extenra` 체크아웃을 40자리 커밋 SHA로 고정했습니다.
   - `endpoint-validator.js`에서 RFC 8215 로컬 NAT64 `64:ff9b:1::/48` 전체와 `localhost.localdomain`(`*.localdomain`)을 차단했습니다.
