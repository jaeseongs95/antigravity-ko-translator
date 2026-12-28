# Antigravity 한국어 추론·UI 번역기

> 공용 네이티브 애드온 호스트 Extenra(`AddonManifest.v4`, `>= 6.1.0`) 위에서 Antigravity 2.0 데스크톱 앱과 원격 웹의 영문 Thinking(추론 과정)과 고정 UI를 비파괴 읽기 전용 오버레이로 한국어 번역하는 런타임 의존성 0개 순수 렌더러 플러그인입니다.

[![CI](https://img.shields.io/github/actions/workflow/status/jaeseongs95/antigravity-ko-translator/ci.yml?branch=main&style=flat-square)](https://github.com/jaeseongs95/antigravity-ko-translator/actions)
[![Release](https://img.shields.io/github/v/release/jaeseongs95/antigravity-ko-translator?style=flat-square)](https://github.com/jaeseongs95/antigravity-ko-translator/releases)
[![License](https://img.shields.io/github/license/jaeseongs95/antigravity-ko-translator?style=flat-square)](LICENSE)

```mermaid
flowchart LR
  Host["Antigravity 데스크톱 / 원격 웹"] --> Extenra["Extenra 호스트 (>= 6.1.0)\nAddonManifest.v4 · AddonContextV3 · Closed Shadow DOM UI · ctx.secrets · net.fetch"]
  Extenra --> Bundle["src/ 네이티브 다중 파일 CJS 번들\n읽기 전용 DOM 오버레이 + Tier-2 선언형 빠른 설정 모달"]
  Bundle --> Google["구글 번역 (HTTPS)"]
  Bundle --> LocalLLM["로컬 LLM (Ollama / OpenAI 루프백)"]
  Bundle --> CloudAPI["외부 Cloud API\n(OpenAI · Anthropic · Gemini · 호환 API)"]
```

## 주요 기능
- **실시간 Thinking(추론 과정) 번역**: 다중 백틱 코드 스팬, CLI 플래그, 식별자, 파일 경로를 원형 보존하면서 영문 추론 블록을 한국어로 번역하며, 한국어 조사 정규화와 출력 품질 가드를 적용합니다.
- **비파괴 정적 UI 한글화**: 코드 뷰어, diff·구문 강조 영역, 터미널, 입력창, 에이전트 본문 응답 및 Shadow DOM 경계 너머의 호스트·타 플러그인 슬롯을 영구 제외하고 영문 고정 UI 요소만 한글화합니다.
- **3종 내장 번역 엔진 + 사용자 정의 프로바이더**: Extenra Closed Shadow DOM에서 렌더링되는 Tier-2 선언형 빠른 설정 모달(`permissions.ui.canvas: false`, 원시 DOM·CSS 0건)에서 **구글 번역**, **로컬 LLM**(Ollama / OpenAI 호환 · 다건 배치 번역 지원), **외부 Cloud API**(OpenAI, Anthropic Claude, Google Gemini, OpenAI 호환 라이브 `/models` 조회 및 다건 배치 번역 지원), 선언적 사용자 정의 HTTP 프로바이더를 전환합니다.
- **런타임 의존성 0개 · 무간섭 `AddonManifest.v4` 네이티브 모듈 번들**: 외부 런타임 npm 패키지 및 별도 번들러(`esbuild`·단일 `dist/renderer.js`) 없이 `src/` 네이티브 다중 파일 CJS 모듈과 `.json` 사전 모듈을 Extenra v6 호스트가 직접 검증·적재하며, `app.asar` 직접 패치·`mainHook`·Sidecar 프로세스 없이 순수 렌더러(`capabilities: ["renderer"]`)로 동작합니다.

## 사전 요구사항
- **운영체제**: Windows, macOS 또는 Linux
- **원격 웹 (Userscript)**: **Tampermonkey**, **Violentmonkey** 또는 **Userscripts(iOS/macOS Safari)** 가 설치된 브라우저
- **데스크톱 네이티브 앱**: **Node.js `>= 24.0.0`** 및 **[Extenra](https://github.com/jaeseongs95/extenra) `>= 6.1.0`**

## 설치

### 원격 웹 (1클릭 공개 HTTPS SRI 고정 Userscript)
1. 브라우저에 **Tampermonkey**, **Violentmonkey** 또는 **Userscripts(Safari)** 를 설치합니다.
2. 아래 공개 릴리즈 Userscript 링크를 열어 SRI(`#sha256=`) 고정 `@require`와 자동 업데이트가 포함된 스크립트를 설치합니다.
   - [`ko-thought-translator.user.js` 설치하기](https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download/ko-thought-translator.user.js)
3. `https://antigravity.google.com`을 열면 번역기가 통합 Addons 드로어에 자동 합류하며 다른 모듈형 Extenra Userscript와 충돌 없이 공존합니다.

### 데스크톱 네이티브 앱 (Extenra 호스트)
심볼릭 링크 없이 실제 파일을 `~/.gemini/config/plugins/ko-thought-translator/`에 복사한 뒤, `addon-manifest.v4.json`을 등록하고 Extenra `trust-policy.json` v2 기준의 머클 SHA-256 신뢰 승인을 완료합니다.

> **v5.x / v6.0.x에서 업그레이드하는 경우**: Extenra `v6.1.0+`는 `AddonManifest.v4`·`AnalyzerPolicyV1`·Tier-2 선언형 Closed Shadow DOM UI 및 `trust-policy.json` v2(`rendererBundleSha256`)를 적용하므로, 매니페스트 등록을 갱신하고 `addon-host trust approve ko-thought-translator`로 신뢰 승인을 완료해야 합니다.

> 런타임 및 빌드 의존성이 **0개**이므로 별도 `npm ci` 없이 바로 `npm run build`와 `npm run install:addon`을 실행할 수 있습니다.

```bash
git clone https://github.com/jaeseongs95/antigravity-ko-translator.git
cd antigravity-ko-translator
npm run build
```

저장소 파일을 `~/.gemini/config/plugins/ko-thought-translator/`에 복사한 뒤 등록 및 신뢰 승인을 실행합니다.

```bash
npm run install:addon
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v4.json
addon-host trust approve ko-thought-translator
```

Windows PowerShell 및 macOS/Linux 복사 명령, 원격 웹 호스트 번들 빌드, 사용자 정의 Userscript 빌드는 [설치 가이드](docs/guides/installation.md)를 참고하세요.

## 빠른 시작

2분 이내에 플러그인 등록 상태와 호스트 건강 상태를 검증합니다.

```bash
npm run status
addon-host --doctor
```

`npm run status` 정상 출력 예시(일부):

```json
{
  "manifestSchema": "AddonManifest.v4",
  "pluginEnabled": true,
  "manifestRegistered": true,
  "addonHostInstalled": true,
  "addonHostCompatible": true,
  "settingsCorrupted": false
}
```

Antigravity 화면 하단 상태바 버튼(`번역:구글` / `번역:LLM` / `번역:API` / `번역:꺼짐`)을 클릭하면 빠른 설정 모달이 열리고, `Shift+클릭`으로 구글 번역과 로컬 LLM을 즉시 전환합니다.

## 주요 설정

데스크톱 설정은 Extenra `settingsBridge`를 통해 `~/.gemini/antigravity/ko_translator_settings.json`에 원자적으로 저장되며, 원격 웹 설정은 호스트 스토리지(`ctx.storage`)에 저장됩니다. API 키는 설정 파일이나 `localStorage`에 절대 기록되지 않습니다.

| 키 | 자료형 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | Thinking 번역 및 정적 UI 한글화 마스터 스위치 |
| `translateThinking` | boolean | `true` | Thinking 블록 한국어 번역 활성화 여부 |
| `showThinking` | boolean | `true` | UI 내 Thinking 영역 표시 유지 여부 |
| `translateStaticUi` | boolean | `true` | 영문 고정 워크벤치 UI 라벨 한글화 여부 |
| `provider` | string | `"google-translate"` | 활성 번역 엔진 (`google-translate`, `local-llm`, `cloud-api` 또는 사용자 정의 ID) |
| `llmConfig` | object | `http://127.0.0.1:11434` (`gemma3:4b`) | 로컬 LLM 엔드포인트, 모델, API 형식(`ollama` \| `openai`), 타임아웃 |
| `cloudApiConfig` | object | `openai` (`https://api.openai.com/v1`) | 외부 Cloud API 프리셋, 엔드포인트 URL, 모델 ID, 타임아웃 |
| `customProviders` | array | `[]` | 최대 16개의 선언적 사용자 정의 HTTP 번역 프로바이더 |

전체 스키마, 별칭, 검증 제약, 오류 코드는 [설정 레퍼런스](docs/reference/configuration.md)를 참고하세요.

## 보안 모델
- **엄격한 호스트 경계 및 머클 무결성**: `app.asar` 패치, `trust-policy.json` v2 머클 SHA-256 신뢰 고정(`integrity.rendererBundleSha256`), 롤백은 전적으로 Extenra(`addon-host`)가 담당하며, 이 플러그인은 `src/` 네이티브 CJS 번들(`setup(ctx)`) 내부에서만 실행됩니다.
- **쓰기 전용 자격증명 격리**: 외부 Cloud API 키는 Extenra `ctx.secrets`(`allowRead: false`)에 보관되며, 검증된 HTTPS 호스트 요청 시에만 호스트가 `net.fetch({ secretHeaders })`로 주입합니다.
- **Fail-Closed 설정·네트워크 및 SRI 핀닝**: 손상된 설정이나 미허용 네트워크 대상은 비신뢰 저장소나 미승인 전송 경로로 우회하지 않고 즉시 차단되며, `localStorage`는 번역 캐시 전용으로만 사용됩니다. 원격 웹 Userscript의 `@require` 호스트 라이브러리는 `#sha256=` SRI 해시로 고정됩니다.
- **`AnalyzerPolicyV1` 정적 검증 통과(진단 0건) · 런타임 의존성 0개**: 전체 `src/` 다중 파일 그래프는 HTML Sink·동적 평가·원시 모달 DOM/CSS·프로토타입 변조 없이 Extenra v6.1.0 `@extenra/sdk` 교차 모듈 `AnalyzerPolicyV1`(`--policy 1`) 정적 분석을 진단 0건으로 통과하며, 외부 런타임 의존성 없이 순수 ES2020로 구현되어 있습니다.

신뢰 경계와 아키텍처 상세 해설은 [아키텍처 및 신뢰 경계](docs/architecture/overview.md)를, 취약점 비공개 제보 및 지원 버전 정책은 [SECURITY.md](SECURITY.md)를 참고하세요.

## 문서 안내

| 문서 | 설명 |
| --- | --- |
| [문서 목차](docs/guide.md) | Diátaxis 4분면 기반 전체 기술 문서 안내 |
| [시작하기 튜토리얼](docs/tutorials/getting-started.md) | 설치부터 첫 번역 확인까지 단계별 실습 |
| [설치 가이드](docs/guides/installation.md) | 데스크톱, 원격 웹 Userscript 및 사용자 정의 빌드 설치 |
| [번역 엔진 설정 가이드](docs/guides/translation-engines.md) | 구글 번역, 로컬 LLM, 외부 Cloud API, 사용자 정의 프로바이더 설정 |
| [운영 및 장애 대응 가이드](docs/guides/operations.md) | 업그레이드, 백업, 손상 설정 복구, 롤백 및 장애 대응 |
| [CLI 레퍼런스](docs/reference/cli.md) | `npm` 스크립트, `host/cli.js` 플래그, Userscript·릴리즈 빌더 옵션 |
| [설정 레퍼런스](docs/reference/configuration.md) | 설정 스키마, 기본값, 제약 조건 및 오류 코드 |
| [매니페스트 레퍼런스](docs/reference/manifest.md) | `addon-manifest.v4.json` 권한, 네이티브 모듈 번들, UI 슬롯 및 격리 계약 |
| [아키텍처 및 신뢰 경계](docs/architecture/overview.md) | 헥사고날 계층, 보안 경계 및 ADR |
| [검증 테스트 매트릭스](docs/TEST_CASES.md) | 자동화된 단위·Extenra SDK·정책·Chromium E2E 테스트 스위트 |
| [릴리즈 노트 아카이브](docs/releases/README.md) | 버전별 변경 내역 및 업그레이드 안내 ([GitHub Releases](https://github.com/jaeseongs95/antigravity-ko-translator/releases)) |

## 개발 및 테스트

번들 무결성 검증(`npm run build` / `npm run build:check`)과 호스트 CLI(`npm run status` / `npm run install:addon`)는 외부 npm 패키지 없이 즉시 실행됩니다. 전체 자동화 테스트(`npm test`) 실행 시에는 비공개 npm 레지스트리에 배포된 테스트 어댑터 등 개발 의존성(`devDependencies`) 설치가 필요합니다.

```bash
git clone https://github.com/jaeseongs95/antigravity-ko-translator.git
cd antigravity-ko-translator
npm run build
# 전체 테스트 실행 시(프라이빗 npm 레지스트리 설정 필요):
npm ci
npm test
```

재현 가능한 SRI 고정 Userscript 릴리즈 자산을 빌드하려면(인접 경로에 `extenra` 체크아웃 필요):

```bash
npm run build:userscript -- --out-dir dist/userscript
```

## 라이선스

MIT 라이선스를 따릅니다. 자세한 내용은 [LICENSE](LICENSE)를 확인하세요.
