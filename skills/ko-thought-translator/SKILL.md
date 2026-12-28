---
name: ko-thought-translator
description: Antigravity 2.0 데스크톱 네이티브 앱 및 원격 웹(Extenra v6.1.0+, AddonManifest.v4) 한국어 Thinking 번역 및 영문 고정 UI 한글화 플러그인 관리·진단 스킬입니다.
---

# Antigravity 2.0 한국어 번역기 (Desktop & Remote Web · v6.1.0 · AddonManifest.v4)

## 역할 및 안전 경계

- **단일 책임**: Antigravity 데스크톱 네이티브 앱(`antigravity-desktop`) 및 원격 웹(`antigravity-remote-web`, Extenra `>= 6.1.0`, Node.js `>= 24.0.0`)의 영문 `Thinking` 블록과 고정 UI 텍스트를 순수 읽기 전용 DOM 오버레이로 한국어 표시합니다.
- **네이티브 모듈 번들 · 호스트 불간섭**: `esbuild`와 단일 `dist/renderer.js` 없이 `src/` 네이티브 다중 파일 CJS 번들(`entry.rendererBundle`, `setup(ctx)`)과 런타임 의존성 0개 구조로 동작합니다. `mainHook`과 `app.asar` 직접 패치, Sidecar `AUX_PANE`, `hooks.json`이 전혀 없는 순수 렌더러 전용(`capabilities: ["renderer"]`) 플러그인이며, `lsClient`, Protobuf, `React Fiber`, `Angular`, `Worker`, `AudioWorklet`, `iframe`에 개입하지 않고 호스트 `app_storage.json`이나 `config.json`을 수정하지 않습니다.
- **신뢰 경계 및 `ctx.secrets` / `settingsBridge`**:
  - Extenra `AddonContextV3`의 `settingsBridge` / `ctx.storage`를 통해 데스크톱은 `~/.gemini/antigravity/ko_translator_settings.json`, 원격 웹은 호스트 브리지/스토리지에 설정을 저장·구독합니다.
  - 외부 API 키는 `permissions.secrets: { maxKeys: 8, maxBytes: 16384, allowRead: false }` 계약으로 Extenra 호스트 시크릿 저장소(Desktop OS 암호화 / Remote Bridge / 단독 실행 시 세션 메모리)에만 격리 보관되고 `net.fetch({ secretHeaders })`로 주입됩니다. `ko_translator_settings.json`과 `localStorage`에는 평문 API 키를 절대 저장하지 않습니다.
  - `localStorage`는 번역 캐시(`STORAGE_KEYS.cache`) 전용이며 보안 설정 권한을 갖지 않습니다. 데스크톱 설정 누락 및 전 표면 손상 설정은 Fail-Closed를 유지하며, 원격 웹 최초 기동(`getSettings() === null`)만 안전 기본값(`google-translate`)으로 시작합니다.
- **코드·diff 및 호스트 UI 보호**: 표준 CSS 선택자, 11개 구문 강조 선택자, 코드 데이터 속성 접두사 제외 규칙, `.font-mono`, `[data-addon-host-ignore]`, `dom.isElementInsideIgnored()`로 코드 블록, diff 뷰어, 터미널, 입력창, 에이전트 본문 응답 및 호스트 드로어·타 플러그인 Shadow DOM을 번역에서 제외합니다.

## 번역 엔진 · 상태바 · 빠른 설정 모달 UX

- **3종 내장 엔진 + 사용자 정의 HTTP 어댑터**:
  - **구글 번역 (`google-translate`)**: Userscript 환경에서는 `GM_xmlhttpRequest`로 네트워크 요청을 안전하게 처리합니다.
  - **로컬 LLM (`local-llm`)**: Ollama / OpenAI 호환 로컬 루프백(`127.0.0.1:11434`) 및 선택적 원격 HTTPS 엔드포인트 지원.
  - **외부 API (`cloud-api`)**: OpenAI, Anthropic(Claude), Google Gemini, OpenAI 호환 HTTPS 엔드포인트 지원. 하드코딩 프리셋 없이 각 벤더 `/models` API에서 현재 서비스 중인 텍스트 모델만 라이브 조회하며, OpenAI 추론 모델(`max_completion_tokens`, `temperature: 0` 생략)과 비밀 토큰 마스킹 오류 진단을 제공합니다.
- **진입점 및 조작**:
  - 하단 상태바 버튼(`번역:구글` / `번역:LLM` / `번역:API` / `번역:꺼짐`), Extenra 통합 설정 페이지(`ko-translator.quick-settings`), 호스트 커맨드(`open-quick-settings`, `toggle-engine`) 제공.
  - **일반 클릭**: Extenra Closed Shadow DOM에서 렌더링되는 Tier-2 선언형 4-토글 빠른 설정 모달(`ko-translator.quick-settings-modal`, 원시 DOM·CSS 0건, API 키 `inputType: 'password'` 마스킹) 열기.
  - **`Shift+클릭`**: 구글 번역 ↔ 로컬 LLM 즉시 전환.

## 설치 및 명시적 CLI 명령

- 실제 파일 설치 경로(심볼릭 링크 금지): `~/.gemini/config/plugins/ko-thought-translator/`
- 호스트·런타임 요구 버전: **Node.js `>= 24.0.0`**, **Extenra `>= 6.1.0`** (`AddonManifest.v4` / `AddonContextV3` / `AnalyzerPolicyV1` 전용, `integrity.rendererBundleSha256` 머클 무결성 검증, `trust-policy.json` v2 승인, `settingsBridge.rejectSecrets` 기본 거부 정렬, 구조화 오류 진단 `ctx.security.sanitizeError`, 신뢰 업데이트 `manifest.update` + `ctx.updates` 연동)
- Extenra 매니페스트 등록 및 머클 SHA-256 신뢰 승인(최초 설치·수동 업데이트 후 1회, 데스크톱 `v6.1.0+`에서는 빠른 설정 모달에서 최신 버전 확인 후 Extenra 설정 화면에서 직접 업데이트 승인·적용):
  - `addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v4.json`
  - `addon-host trust approve ko-thought-translator`
- 플러그인 CLI 명령:
  - 상태 확인 (읽기 전용): `node ./scripts/ensure_ko_thought_patch.js --status`
  - 매니페스트 등록 및 누락 설정 초기화: `node ./scripts/ensure_ko_thought_patch.js --install`
  - 매니페스트·설정 제거: `node ./scripts/ensure_ko_thought_patch.js --uninstall`
  - 매니페스트·설정 원복 (공유 호스트 보존): `node ./scripts/ensure_ko_thought_patch.js --rollback`
