# Antigravity 2.0 한국어 번역기 (`v3.2.11` · Desktop & Remote Web)

[English README](./README.md) | [릴리스 노트 (`v3.2.11` 영문/국문)](./RELEASE_NOTES_v3.2.11.md) | [아키텍처](./docs/ARCHITECTURE.md) | [테스트 매트릭스](./docs/TEST_CASES.md)

공용 네이티브 애드온 호스트([Extenra](https://github.com/jaeseongs95/extenra) `>= v3.3.0`, `AddonManifest.v3` API-First) 위에서 **Antigravity 2.0 데스크톱 네이티브 앱 및 원격 웹(`antigravity.google.com/r/...`)** 양쪽을 지원하는 순수 렌더러 전용 한국어 번역 플러그인입니다(`mainHook`·`app.asar` 직접 패치·Sidecar `AUX_PANE`·`hooks.json` 0건).

### v3.2.11 주요 업데이트
- **Wave 6 독립 보안재감사 결함 3건 전량 시정 (`I-0052` — MEDIUM 1 / LOW 2)**:
  - **W6-01 (MEDIUM — `SEC-05` 별칭 우회)**: `src/adapters/translators/provider-constants.js`로 빌트인 ID·별칭 단일 원천을 통합하고 `validateCustomProviderSpec()`·`host/config-store.js`·`src/runtime/bootstrap.js` 전 계층에서 11개 빌트인 별칭(`google`, `gtx`, `local`, `llm`, `ollama`, `cloud`, `api`, `openai`, `claude`, `anthropic`, `gemini`)의 커스텀 등록·섀도잉·선언적 삭제를 완전 차단했습니다.
  - **W6-02 (LOW)**: `host-capability-adapter.js`의 포트 11434 `fallback-loopback` 경로를 `v3Ctx.env.surface === 'remote-web'`로 한정해 Desktop에서 `hasLocalLoopback: false`일 때 즉시 `ERR_NET_LOOPBACK_NOT_ALLOWED`로 Fail-Closed 처리합니다.
  - **W6-03 (LOW)**: `areSecretHeadersAllowedForUrl()`의 비정상/미등록 `secretHeaders` 디스크립터를 Fail-Closed 차단하고, `v3Ctx.storage` 저장·구독 경로(`sanitizeStoredSettings()`)에 `validateCustomProviderSpec()` 기반 `customProviders` 사전 검증을 추가했습니다(**20스위트 / 126테스트, 0 skipped**).

### v3.2.10 주요 업데이트
- **독립 보안감사 결함 7건 전량 시정 (`I-0052` — HIGH 1 / MEDIUM 3 / LOW 3)**:
  - **SEC-01 (HIGH) — 1st-party Cloud API 프리셋·비밀키 공식 호스트 고정**: `openai`(`api.openai.com`), `anthropic`(`api.anthropic.com`), `gemini`(`generativelanguage.googleapis.com`) 프리셋 및 시크릿 키(`cloud_api_key_*`)를 공식 HTTPS 호스트명으로 강제 구속(`cloud-api.js`, `host-capability-adapter.js`)하고, 빠른 설정 UI에서 프리셋 전환 시 `cloudUrlInput`을 항상 새 프리셋 기본 URL로 초기화하며 호스트 불일치 시 자동 모델 조회(`autoLoadModels`)를 차단했습니다.
  - **SEC-02 (MEDIUM) — WeakMap 기반 DOM 속성 복원 격리**: `ui-localizer.js`의 `restoreAllMutatedNodes()`가 미검증 DOM `[data-agy-orig-attr]` JSON을 파싱하지 않고 클로저 `WeakMap` 소유 노드만 `['placeholder', 'title', 'aria-label']` 화이트리스트·문자열 검증·호스트 무시 영역 가드로 복원하도록 하드닝했습니다.
  - **SEC-03 (MEDIUM) — Extenra 네트워크 권한 Fail-Closed 및 `Content-Type` 덮어쓰기 차단**: 호스트 관리 모드(`v3Ctx.net`)에서 `ERR_NET_HOST_NOT_ALLOWED`/`ERR_NET_LOOPBACK_NOT_ALLOWED` 거부, 11434 외 임의 루프백 포트, 미승인 HTTPS 호스트의 `fallbackFetch` 우회를 전면 차단하고 `custom-provider.js`의 `Content-Type` 헤더 재정의를 금지했습니다.
  - **SEC-04 (MEDIUM) — Userscript `GM_xmlhttpRequest` 리다이렉트 SSRF 방어**: `gm-fetch.js`가 `redirect: 'error'`를 전달하고 `onload`에서 `3xx` 상태 코드 및 리다이렉트된 `res.finalUrl`을 `ERR_REDIRECT_DISALLOWED`로 거부합니다.
  - **SEC-05..07 (LOW) — 심층 방어 보강**: `custom-provider.js` 예약 ID에 `'cloud-api'` 추가, `.github/workflows/ci.yml`에 `permissions: contents: read` 및 모든 액션·`jaeseongs95/extenra` 40자리 커밋 SHA 고정, `endpoint-validator.js`에 RFC 8215 NAT64 `64:ff9b:1::/48` 및 `localhost.localdomain`(`*.localdomain`) 차단을 추가했습니다(**20스위트 / 123테스트, 0 skipped**).

### v3.2.9 주요 업데이트
- **플러그인 전 계층 성능·메모리·네트워크·번들 최적화**:
  - **번들 크기 44.7% 절감**: 결정적 `esbuild` minification(`keepNames: true`) 적용으로 `dist/renderer.js`를 `540.5 KB` → `~298.7 KB`로 축소(Extenra AST 위반 0건).
  - **정적 UI 스캔 4.2배 가속**: 이미 번역/미매칭 노드의 O(1) 선제 스킵, 스캔 패스 내 부모 제외 판정 메모이제이션, TreeWalker 태그·무속성 fast pruning, `localizeAttributesInRoot` 선제 사전 조회 적용.
  - **사전 패턴 매칭 미스 4.9배 · 히트 2.8배 가속**: 순수 한글 즉시 탈출 가드, 숫자·첫 글자 기반 분기 디스패치, `Map` O(1) 도구 구문 조회, 정규식 사전 컴파일 및 `dictionary-port` LRU 승격 적용.
  - **추론/DOM 토크나이징 10.7배 가속**: 일반 문단 zero-clone fast-path(`dom-tokenizer.js`), 동적 `new RegExp` 제거 및 기호 가드(`text-tokenizer.js`), 스냅샷 선제 스킵(`thinking-translator.js`).
  - **옵저버·네트워크·캐시 최적화**: 미사용 `'style'`/`'aria-hidden'` MutationObserver 감시 제거, `scanTriggerButtonsSync` 중복 호출 및 스타일 재주입 제거, `translation-service.js`의 `AbortSignal` 지원 참조 카운트 공유 Inflight 중복 요청 차단·O(1) 큐·LRU 캐시 승격·코드포인트 정렬 `hydrateCache` 적용(**19스위트 / 118테스트, 0 skipped**).

### v3.2.8 주요 업데이트
- **Rule 7 테스트 코드 목적 적합성 전면 보강 (`I-0051`)**: `observer-scheduler`·`thinking-translator`·`trigger-controller`·`ui-localizer`·`disposable-registry`·`host-capability-adapter`·`bootstrap`·`quick-settings-ui`·`dictionaries-and-ui`의 무단언 커버리지 패딩, 동어반복 단언, 부분문자열 가짜 목을 실제 행위 불변조건 검증으로 전면 교체하고, Chromium E2E 테스트에 `CI=true` fail-closed 가드를 추가했으며, `scripts/ensure_ko_thought_patch.js` CLI 테스트·비동기 안전 `withIsolatedHomeEnv`·런타임 폴백 버전 검증·`test/` 억제 마커 전수 스캔·`docs/TEST_CASES.md`(19스위트/115테스트) 현행화를 완료했습니다.

### v3.2.7 주요 업데이트
- **SonarQube 무제외(Zero-Exclusion) 정책 준수 및 회귀 방지 (`I-0050`, `I-0046`)**: `sonar-project.properties`의 제외/필터 지시어 2건과 소스 내 잔여 린트 억제 주석 4건(`src/adapters/translators/gm-fetch.js`, `src/index.js`)을 전량 제거하고, 잔여 구 호스트 주석(`test/unit/v3-sdk-parity.test.js`, `src/index.js`)을 정리했으며, `test/unit/architecture-boundaries.test.js`에 자동 불변성 테스트를 추가했습니다(**114/114 PASS, 0 skipped, SonarQube 0 이슈 · A/A/A · 커버리지 98.4%**).

### v3.2.6 주요 업데이트
- **SonarQube 정적 분석 108건 전량 해소 및 커버리지 98.2% 달성 (`I-0049`)**: Vulnerability 1건·Bug 6건·Code Smell 101건을 모두 0건으로 정리하고 4개 영역 집중 단위 테스트 스위트를 추가해(**113/113 PASS, 0 skipped**) **Security A · Reliability A · Maintainability A · Security Hotspots 0 · 전체 Coverage 98.2%(라인 99.6% / 분기 94.5% / 신규 99.7%) · Duplication 0.0% · Quality Gate PASSED**를 달성했습니다(`scripts/build.js` `vm.Script` 제거, Promise/정렬/비트연산 6건 수정, ReDoS `S8786` 정규식 99건 선형화, `sonar-project.properties` 및 `test:coverage`/`sonar` 스크립트 추가).

### v3.2.5 주요 업데이트
- **Anthropic Claude 5+ `temperature` 폐지 HTTP 400 수정 및 Adaptive Thinking 호환 (`I-0048`)**: Anthropic Messages API 및 OpenAI 호환 경로의 Claude 모델(`claude-sonnet-5-5`, Opus 4.7+/5.x 등)에서 폐지된 `temperature` 파라미터를 제거하고, Adaptive Thinking 기본 활성화에 맞춰 `max_tokens` 여유(연결 테스트 `512`, 번역 `2048`)를 확보했으며, Gemini `thought: true` 블록 필터링 및 범용 HTTP 400 `temperature` 자동 재시도(모델별 캐싱) 폴백을 추가했습니다.

### v3.2.4 주요 업데이트
- **Anthropic 라이브 `/v1/models` 조회 HTTP 400 수정 (`I-0047`)**: Anthropic(Claude) 모델 목록 불러오기 시 잘못된 `lifecycle=active` 대신 공식 배열 파라미터 `GET /v1/models?limit=100&lifecycle[]=active`를 전송하도록 수정해 HTTP 400(`the parameter name is 'lifecycle[]'`) 오류를 해결했습니다.

### v3.2.3 주요 업데이트
- **재현 가능한 Userscript 빌더 및 헤더 완전 복원 (`F2`)**: `scripts/build-userscript.js`(`npm run build:userscript`)를 추가해 `@grant GM_xmlhttpRequest`, `addon-manifest.v3.json`의 10개 `@connect` 호스트 전체, `@updateURL`/`@downloadURL`을 빠짐없이 생성(`astViolations: 0`)하고 자동 계약 테스트로 고정했습니다.
- **전 계층 버전 정합성 완결 (`I-0043` / `F3`)**: `src/adapters/antigravity/host-capability-adapter.js`와 `scripts/build.js`까지 `test/unit/addon-manifest.test.js` 버전 정합성 회귀 테스트에 포함했습니다.
- **0-Skip 2-OS Extenra SDK CI (`F6`)**: `.github/workflows/ci.yml`에 형제 `jaeseongs95/extenra` 체크아웃을 추가해 Ubuntu·Windows 양 OS에서 실제 Extenra SDK 및 Userscript 테스트까지 64/64 무스킵 통과를 보장합니다.

### v3.2.2 주요 업데이트
- **런타임·CLI·매니페스트 버전 단일화 및 자동 회귀 테스트 (`I-0043`)**: `package.json`, `package-lock.json`, `plugin.json`, `addon-manifest.v3.json`, `src/index.js`, `src/runtime/bootstrap.js`, `host/cli.js`, `dist/renderer.js` 배너를 `3.2.2`로 동기화하고 `test/unit/addon-manifest.test.js`에 버전 불일치 방지 테스트를 추가했습니다.
- **문서·스킬 전면 최신화 및 레거시 v2 정리 (`I-0044`, `I-0046`)**: `README.md`, `README.ko.md`, `docs/ARCHITECTURE.md`, `docs/TEST_CASES.md`, `skills/ko-thought-translator/SKILL.md`를 `AddonManifest.v3`·Extenra `>= v3.3.0`·`cloud-api`+`ctx.secrets`·전체 15개 테스트 스위트 기준으로 갱신하고 미참조 `addon-manifest.v2.json`을 제거했습니다.
- **Git Flow 및 CI 정합성 정렬 (`I-0045`)**: `.github/workflows/ci.yml`이 `main`, `develop`, `feature/**`, `fix/**`, `release/**` 브랜치 모두에서 Ubuntu·Windows 2-OS 테스트를 자동 실행하도록 확장했습니다.

### v3.2.1 주요 업데이트
- **하드코딩 모델 프리셋 전면 제거**: 제공자 전환 시 구버전 모델 ID를 임의로 채우던 `CLOUD_API_PRESETS`를 제거해, 라이브 조회 전에는 안내 문구와 `직접 입력...`(및 동일 제공자 기저장 모델)만 표시합니다.
- **현재 서비스 중인 텍스트 모델만 필터링**: OpenAI, Anthropic(`lifecycle=active`), Google Gemini(`generateContent`), OpenAI 호환 `/models` 응답에서 종료·비텍스트·음성·이미지·중복 날짜 스냅샷 모델을 제외합니다.

### v3.2.0 주요 업데이트
- **벤더 API 모델 목록 `<select>` 선택 박스 & 실시간 불러오기**: OpenAI, Anthropic, Google Gemini, OpenAI 호환 `/models` API에서 사용 가능한 모델 목록을 직접 불러와 드롭다운으로 선택할 수 있으며, `직접 입력...` 옵션도 함께 제공합니다.
- **OpenAI 최신·추론 모델(`gpt-6-luna`, `gpt-5*`, `o1`/`o3`/`o4`) 호환 및 오류 상세 표시**: `max_completion_tokens` 적용, 추론 모델 `temperature: 0` 생략, HTTP 4xx/5xx 서버 오류 사유 마스킹(`[REDACTED]`) 표시, `키 삭제` 버튼 줄바꿈 수정.

### v3.1.0 주요 업데이트
- **외부 API 번역 어댑터 (`cloud-api`) 추가**: 빠른 설정 모달의 3번째 엔진 카드(**외부 API**)에서 **OpenAI**, **Anthropic (Claude)**, **Google Gemini**, **OpenAI 호환** HTTPS API 키를 연결해 바로 번역할 수 있습니다.
- **Extenra v3.3.0 `ctx.secrets` + `net.fetch({ secretHeaders })` 보안 저장소 연동**: API 키를 평문 설정 파일(`ko_translator_settings.json`)이나 `localStorage`에 절대 저장하지 않고, Extenra 호스트 암호화 금고(Desktop OS 암호화 / Remote Bridge / 단독 실행 시 세션 메모리)에 보관하며 요청 시 호스트가 인증 헤더를 직접 주입합니다.

### 원격 웹 1클릭 공개 HTTPS Userscript 설치 (사설 IP·개인 PC 불필요)
1. 브라우저(PC Chrome/Edge/Firefox 또는 모바일 Safari Userscripts / Firefox / Edge Canary)에 **Tampermonkey**, **Violentmonkey**, 또는 **Userscripts(iOS Safari)** 를 설치합니다.
2. 아래 공개 HTTPS 링크를 클릭해 1클릭 설치합니다(공용 호스트 라이브러리 `@require` 및 자동 업데이트 포함):
   - 👉 **[ko-thought-translator.user.js 설치하기](https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download/ko-thought-translator.user.js)**
3. `https://antigravity.google.com`을 열면 우하단 통합 Addons 드로어에 자동 합류하며, `antigravity-statusbar.user.js` 등 다른 공개 HTTPS 애드온 Userscript와 단일 드로어에서 충돌 없이 공존합니다.

### 주요 기능
- **실시간 Thinking(추론 과정) 한국어 번역**: 다중 백틱 코드·식별자·파일 경로를 `⟦C0⟧`/`⟦T0⟧` 토큰으로 원형 보존하고 한국어 조사 교정 및 가나/한자/토큰 누출 차단을 적용합니다.
- **영문 고정 UI 한글화**: 코드 뷰어·D-0042 11개 diff/구문 강조 선택자·터미널·입력창·에이전트 본문 응답뿐 아니라 호스트·타 플러그인 UI 슬롯(`[data-addon-host-ignore]`, `[data-addon-host-owner]`, `[data-addon-host-slot]`, `[data-addon-host-no-translate]`, `dom.isElementInsideIgnored()`)을 Shadow DOM 경계까지 영구 제외하고 메뉴·버튼·설정 안내만 한글화합니다.
- **상태바 버튼 + 통합 설정 페이지/커맨드 + 정중앙 Shadow DOM 빠른 설정 모달**:
  - 3종 기본 엔진(**구글 번역**, **로컬 LLM**, **외부 API**) + 사용자 정의 HTTP 어댑터 지원.
  - 접근성(`role="switch"`)이 적용된 4개 슬라이드 ON/OFF 토글, 실시간 캐시 건수, 지금 다시 번역, 캐시 초기화, 손상 설정 원클릭 복구 제공(`innerHTML` 0건).
- **완전 격리·무간섭·Fail-Closed 설계 (`AddonManifest.v3`)**:
  - **`app.asar` 직접 패치 0% & `mainHook`·Sidecar·`hooks.json` 0건**: `app.asar` 패치·원복은 공용 호스트([Extenra](https://github.com/jaeseongs95/extenra))에 전임합니다.
  - **HTML Sink 0건 & `eval` 0건**: Extenra Chrome Extension MV3 / Trusted Types Acorn AST 보안 검증을 0건 위반으로 통과합니다.
  - **`localStorage` 캐시 전용·API 키 평문 저장 0건·World `998` 전역 비노출**: 보안 설정은 호스트 `settingsBridge`/`ctx.storage`에서만 읽고, API 키는 `ctx.secrets`로 격리하며, 호스트 실행 환경에서 `window.__agyKoTranslator`를 노출하지 않습니다.

## 아키텍처

- `addon-manifest.v3.json` — `AddonManifest.v3` API-First 다중 표면 선언 정본 (`desktop` + `remote-web`, `minHostVersion: "3.3.0"`)
- `src/core/` — 벤더·DOM 비종속 핵심 도메인 (`disposable-registry`, `dictionary-port`, `text-tokenizer`, `provider-registry`, `translation-service`)
- `src/adapters/translators/` — 번역기 어댑터 (`google-translate`, `local-llm`, `cloud-api`, `custom-provider`, `default-providers`, `endpoint-validator`, `gm-fetch`)
- `src/adapters/antigravity/` — 순수 읽기 전용 DOM 어댑터 (`dictionaries/`, `dom-tokenizer`, `thinking-translator`, `trigger-controller`, `ui-localizer`, `host-capability-adapter`, 슬라이드 스위치 `quick-settings-ui`, 캐시 전용 `storage-port`)
- `src/runtime/` — 벤더 중립 `createTranslatorRuntime` 및 `observer-scheduler`
- `host/` — `AddonManifest.v3` 검증 `addon-registry.js`, `config-store.js`, `paths.js`, `profiles/antigravity.js`, 무데몬 CLI (`--status`/`--install`/`--uninstall`/`--rollback`)
- `dist/renderer.js` — 결정적 단일 렌더러 번들 (`scripts/build.js`)

## 설치 및 명령어

심볼릭 링크 없이 실제 파일을 `~/.gemini/config/plugins/ko-thought-translator/`에 복사한 뒤, **Extenra `>= v3.3.0`**에서 v3 매니페스트 등록과 SHA-256 신뢰 승인을 진행합니다.

```bash
npm run build            # dist/renderer.js 단일 번들 빌드
npm test                 # 번들 무결성 확인 및 전체 15개 단위·Extenra SDK v3 패리티·Chromium E2E 시험 실행
npm run status           # AddonManifest.v3·설정 상태 읽기 전용 조회
npm run install:addon    # addons.d/ko-thought-translator.json 등록 및 누락 설정 초기화
npm run uninstall:addon  # 매니페스트 및 전용 설정 파일 제거

# Extenra (>= v3.3.0)에서 실행:
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v3.json
addon-host trust approve ko-thought-translator
addon-host --doctor
addon-host --profile remote-web --doctor
```
