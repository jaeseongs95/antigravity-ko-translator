# Antigravity 2.0 한국어 번역기 (`v3.2.11` · Desktop & Remote Web)

[English README](./README.md) | [릴리스 노트 (`v3.2.11` 영문/국문)](./RELEASE_NOTES_v3.2.11.md) | [아키텍처](./docs/ARCHITECTURE.md) | [테스트 매트릭스](./docs/TEST_CASES.md)

공용 네이티브 애드온 호스트([Extenra](https://github.com/jaeseongs95/extenra) `>= v3.3.0`, `AddonManifest.v3` API-First) 위에서 **Antigravity 2.0 데스크톱 네이티브 앱 및 원격 웹(`antigravity.google.com/r/...`)** 양쪽을 지원하는 순수 렌더러 전용 한국어 번역 플러그인입니다(`mainHook`·`app.asar` 직접 패치·Sidecar `AUX_PANE`·`hooks.json` 0건).

### v3.2.11 주요 업데이트
- **보안 강화**: 내장 번역 프로바이더 식별자(모든 내장 별칭 포함) 예약 검증을 전 계층에 일원화하고, 로컬 루프백 폴백 경로를 원격 웹 표면으로 한정하며, 외부 인증 헤더 디스크립터 검증 및 호스트 스토리지 사용자 정의 프로바이더 사전 검증을 강화했습니다.

### v3.2.10 주요 업데이트
- **보안 강화**: 공식 1st-party Cloud API 제공자 프리셋과 호스트 시크릿 자격증명을 공식 HTTPS 도메인에 고정하고 프리셋 전환 시 URL을 자동 초기화하며, UI 속성 복원 상태를 메모리 내 비공개 참조로 격리하고, Extenra 호스트 네트워크 Fail-Closed 통제·Userscript 리다이렉트 엄격 차단·내부 네트워크 주소 필터링 강화 및 CI 워크플로 핀 고정을 적용했습니다.

### v3.2.9 주요 업데이트
- **플러그인 전 계층 성능·메모리·네트워크·번들 최적화**:
  - **번들 크기 44.7% 절감**: 결정적 번들 경량화 적용으로 `dist/renderer.js`를 `540.5 KB` → `~299 KB`로 축소(Extenra AST 위반 0건).
  - **정적 UI 스캔 4.2배 가속**: 이미 번역/미매칭 노드의 선제 스킵, 스캔 패스 내 부모 제외 판정 메모이제이션, DOM 순회 가지치기 및 속성 사전 조회 적용.
  - **사전 매칭 2.8~4.9배 · 일반 문단 토크나이징 10.7배 가속**: 순수 한글 즉시 탈출 가드, 숫자·첫 글자 분기 디스패치, O(1) 도구 구문 맵, 일반 문단 무복제 고속 경로 및 LRU 승격 적용.
  - **옵저버·네트워크·캐시 최적화**: 불필요한 스타일·가시성 감시 제거, 중복 트리거 스캔·스타일 재주입 제거, 취소 신호 지원 공유 Inflight 중복 요청 병합 및 고속 캐시 복원 적용.

### v3.2.8 주요 업데이트
- **테스트 신뢰도 및 행위 검증 강화**: DOM 감시 가드, 진행 중 번역 중단(abort), 리소스 해제(`dispose`) 및 실제 DOM CSS 셀렉터 매칭 검증을 강화하고 CI 환경에서 Headless Chromium E2E 테스트의 Fail-Closed 실행을 보장했습니다.

### v3.2.7 주요 업데이트
- **정적 분석 표준화 및 정비**: 전체 소스·테스트 경로를 균일하게 정적 분석하도록 구성을 정비하고 자동 경계 검증을 추가했으며, 호스트 관련 주석을 `Extenra` `AddonManifest.v3` 기준으로 통일했습니다.

### v3.2.6 주요 업데이트
- **보안 강화 및 코드 품질 개선**: 빌드 검증 단계의 동적 스크립트 평가를 정적 번들러 구문 검증으로 전환하고, 복잡한 텍스트·패턴 정규식을 선형 시간 파싱 헬퍼로 교체하며, 비동기 예외 처리 및 전 영역 단위 테스트 커버리지를 대폭 확충했습니다.

### v3.2.5 주요 업데이트
- **Anthropic Claude 5+ 및 Adaptive Thinking 호환**: Anthropic Messages API 및 OpenAI 호환 경로의 `claude-*` 모델에서 폐지된 `temperature` 파라미터를 제거하고, 추론 모델용 `max_tokens` 여유(연결 테스트 `512`, 번역 `2048`)를 확보했으며, Gemini 내부 사고 파트 필터링 및 HTTP 400 `temperature` 자동 재시도 폴백을 추가했습니다.

### v3.2.4 주요 업데이트
- **Anthropic 라이브 `/v1/models` 조회 수정**: Anthropic(Claude) 모델 목록 불러오기 시 공식 배열 파라미터 `GET /v1/models?limit=100&lifecycle[]=active`를 전송하도록 수정해 HTTP 400 오류를 해결했습니다.

### v3.2.3 주요 업데이트
- **Userscript 패키징 및 버전 정합성 강화**: `@grant GM_xmlhttpRequest`, 매니페스트 10개 `@connect` 호스트 전체, `@updateURL`/`@downloadURL`을 생성하는 `npm run build:userscript` 명령과 자동 계약 테스트를 추가하고, 전 계층 버전 정합성 검증 및 2-OS Extenra SDK 무스킵 CI를 확립했습니다.

### v3.2.2 주요 업데이트
- **정비, 문서 최신화 및 레거시 정리**: 패키지·매니페스트·런타임·CLI·번들 버전을 단일화하고 자동 회귀 테스트를 추가했으며, `AddonManifest.v3`·Cloud API 기준 문서 최신화, 미사용 레거시 `addon-manifest.v2.json` 제거 및 CI 브랜치 트리거 확장을 완료했습니다.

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
