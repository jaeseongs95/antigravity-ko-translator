# 아키텍처 및 신뢰 경계

[문서 목차](../guide.md)

## 배경

**Antigravity 한국어 추론·UI 번역기**는 **[Extenra](https://github.com/jaeseongs95/extenra) `>= 6.1.0`** (`Node.js >= 24.0.0`) 의 순수 `AddonManifest.v4` · `AnalyzerPolicyV1` · Tier-2 선언형 UI 계약 위에서 실행되는 런타임 의존성 0개 헥사고날 순수 렌더러 플러그인(`capabilities: ["renderer"]`)입니다. 외부 번들러(`esbuild`)나 단일 생성 번들 없이 `src/` 네이티브 다중 파일 CJS 번들(`setup(ctx)`)과 `.json` 정적 데이터 모듈로 Antigravity 데스크톱과 원격 웹을 모두 지원하며, 호스트 패치·`trust-policy.json` v2 머클 SHA-256 신뢰 검증·Closed Shadow DOM UI 렌더링·시크릿 저장·구조화 진단은 Extenra에 위임합니다.

## 구성요소 개요

```mermaid
flowchart TB
  subgraph Host["Extenra 호스트 (>= 6.1.0)"]
    Registry["addons.d 레지스트리 및 trust-policy v2 머클 고정"]
    Secrets["ctx.secrets 금고 (allowRead: false)"]
    Net["net.fetch 허용목록 및 secretHeaders"]
    Bridge["settingsBridge (rejectSecrets) / ctx.storage"]
  end

  subgraph Renderer["src/ 네이티브 다중 파일 CJS 번들"]
    Index["컴포지션 루트 (src/index.js · setup/activate)"]
    Runtime["벤더 중립 런타임 (src/runtime/*)"]
    Core["순수 도메인 (src/core/*)\n토크나이저 · 사전 포트 · 프로바이더 레지스트리 · 번역 서비스 · 시크릿 마스킹"]
    UIA["Antigravity 어댑터 (src/adapters/antigravity/*)\n호스트 어댑터 · UI 로컬라이저 · JSON 사전 · Thinking 번역기 · 빠른 설정"]
    Trans["번역기 어댑터 (src/adapters/translators/*)\n구글 · 로컬 LLM · Cloud API · 배치 프로토콜 · 커스텀 · 순수 ES2020 엔드포인트 검증기"]
  end

  subgraph LocalCLI["명시적 무데몬 CLI (host/*)"]
    CLI["host/cli.js · addon-registry.js · config-store.js · enums.js"]
  end

  Registry --> Index
  Secrets --> Net
  Bridge <--> UIA
  Net <--> UIA
  Index --> Runtime
  Runtime --> Core
  Runtime --> UIA
  Runtime --> Trans
  CLI <--> Registry
  CLI <--> Bridge
```

## 헥사고날 계층 구조

| 계층 | 경로 | 책임 및 의존성 규칙 |
| --- | --- | --- |
| **핵심 도메인** | `src/core/{disposable-registry,dictionary-port,enums,provider-registry,secret-redactor,text-tokenizer,translation-service}.js`, `src/core/secret-redactor-tables.json` | 벤더·DOM 비종속 순수 도메인 로직: LIFO 리소스 해제(프로토타입 훅 0건), 동결 열거형, 사전 인터페이스, 프로토타입 안전 멤버십 세트, 프로바이더 정규화, 정적 JSON 룩업 기반 선형 시크릿 마스킹, 토큰 보호, 한국어 조사 정규화, 품질 가드, 캐시 에포크 무효화 및 배치 큐 조율. `window`·`document`·벤더 어댑터 참조 0건. |
| **번역기 어댑터** | `src/adapters/translators/{provider-constants,default-providers,google-translate,local-llm,cloud-api,llm-batch-protocol,custom-provider,endpoint-validator,gm-fetch}.js` | 내장 및 선언적 사용자 정의 HTTP 번역 프로바이더, 다건 배치 프롬프트·응답 파싱, 내장 ID·별칭 통합 예약 검증, 외부 의존성 없는 순수 ES2020 IPv4/IPv6 사설·예약 대역 네트워크 엔드포인트 정책 검증, 라이브 `/models` 활성 텍스트 모델 필터링, 벤더 파라미터 호환성, Userscript `GM_xmlhttpRequest` 전송. |
| **Antigravity UI·기능 어댑터** | `src/adapters/antigravity/{host-adapter,host-capability-adapter,ui-localizer,thinking-translator,trigger-controller,dom-tokenizer,quick-settings-ui,quick-settings-schema,quick-settings-formatters,settings-backup,storage-port,dictionaries/*}.js`, `dictionaries/workbench-ui-entries.json` | `AddonContextV3` 래퍼(`theme`, `files`, `uiFeedback`, `security`, `remoteBridge`, `externalNav`, `clipboard`, `layoutMode`, `createStyleElementSafe`, `updates`, `ports`), 읽기 전용 Thinking 오버레이, React 안전 트리거 라벨, 네이티브 JSON 정적 UI 사전, Shadow DOM 제외 판정, 캐시 전용 `localStorage` 포트, 원시 DOM·CSS 0건의 Tier-2 선언형 Closed Shadow DOM 빠른 설정 모달 및 설정 페이지(`inputType: 'password'` 쓰기 전용 API 키 마스킹, `application/json` 백업 내보내기), 설정 JSON 백업·복원·진단 복사, 원격 브리지 상태 바 및 `ctx.updates` 업데이트 바. |
| **벤더 중립 런타임** | `src/runtime/{bootstrap,observer-scheduler}.js`, `src/index.js` | 런타임 수명주기, `MutationObserver` 병합 스케줄링, 세션 전환 정리, 프로바이더 레지스트리 심층 방어 가드, 부수효과 없는 CJS 컴포지션 루트(`setup(ctx)` / `activate(ctx)`). |
| **호스트 CLI 및 빌드** | `addon-manifest.v4.json`, `plugin.json`, `host/{cli,enums,node-version-guard,addon-registry,config-store,paths,profiles/antigravity}.js`, `scripts/{build,build-userscript,pack-release,fs-safety,check-public-text-hygiene,ensure_ko_thought_patch}.js` | Node.js `>= 24.0.0` fail-fast 런타임 가드, `AddonManifest.v4` 계약·머클 해시 검증, 배타적 잠금·원자적 `ko_translator_settings.json` 저장소, 읽기 전용 상태 조회, `scripts/build.js` 네이티브 모듈 스냅샷·구문·머클 SHA-256 검증, 공개 텍스트 위생 검사, SRI 고정 Userscript 및 릴리즈 아카이브 패키징. |

## 신뢰 경계

- **호스트 vs. 플러그인 경계**: `app.asar` 패치, `trust-policy.json` v2 머클 SHA-256 신뢰 고정, 호스트 롤백은 전적으로 Extenra가 소유합니다. 플러그인은 `app.asar`에 접근하지 않고 `mainHook`을 포함하지 않으며, 모듈 로드 시 자동 실행 없이 Extenra가 호출하는 `setup(ctx)` 내에서만 실행되어 전역 변수(`window.__agyKoTranslator`)를 노출하지 않습니다.
- **자격증명 격리 경계**: 외부 Cloud API 키는 Extenra `ctx.secrets`(`allowRead: false`)에 쓰기 전용으로 격리 보관됩니다. 렌더러는 선언적 인증 헤더 디스크립터만 `net.fetch`에 전달하고, 호스트가 대상 HTTPS 호스트 정책을 검증한 뒤 자격증명을 주입합니다. 공식 1st-party 프리셋은 각 벤더 공식 오리진에 엄격히 고정됩니다.
- **네트워크 정책 경계**: 외부 번역 요청은 프로토콜, 사설·예약·전환 IPv4/IPv6 대역, 리다이렉트 금지 및 호스트 허용목록을 엄격히 강제합니다. 호스트 관리 모드에서 정책 거부 시 호스트 통제를 우회하지 않고 즉시 Fail-Closed로 차단하며, 로컬 루프백 통신은 `11434` 포트로 제한됩니다.
- **DOM 및 스토리지 경계**: `src/` 다중 파일 CJS 번들은 HTML Sink(`innerHTML`), `eval`, 원시 모달 DOM/CSS, 프로토타입/디스크립터 변조를 포함하지 않으며 Extenra v6.1.0 `AnalyzerPolicyV1`(`--policy 1`) 교차 모듈 정적 AST 검증을 진단 0건으로 통과합니다. UI 복원 상태는 메모리 내 비공개 참조로 격리되고, 설정 저장소는 배타적 파일 잠금·원자적 교체·엄격 스키마 검증을 적용하며, `localStorage`는 번역 캐시 용도로만 사용됩니다.

## 설계 트레이드오프

- **네이티브 다중 파일 `src/` CJS 번들 (`AddonManifest.v4`)**: 외부 번들러와 생성물 커밋을 제거하고 모듈 단위 투명성과 교차 모듈 정적 AST 검증을 확보하는 대신, `src/` 수정 후 `npm run build`로 `addon-manifest.v4.json`의 `integrity.rendererBundleSha256`을 동기화하고 Extenra `v6.0.0+`에서 `trust-policy.json` v2 승인을 완료해야 합니다.
- **데스크톱 Fail-Closed 기본값**: 설정 누락·손상 시 의도치 않은 외부 전송을 막는 대신, 최초 실행 전 `npm run install:addon` 또는 명시적 복구 절차가 필요합니다.
- **관련 설계 결정(ADR)**:
  - [ADR-0001: 렌더러 전용 `AddonManifest.v3` 아키텍처 (Superseded)](decisions/0001-addon-manifest-v3-renderer-only.md)
  - [ADR-0002: 외부 Cloud API용 쓰기 전용 호스트 시크릿 격리](decisions/0002-host-secrets-isolation.md)
  - [ADR-0003: 하드코딩 프리셋 없는 라이브 벤더 `/models` 조회](decisions/0003-live-model-discovery.md)
  - [ADR-0004: `AddonManifest.v4` 네이티브 다중 파일 CJS 번들 및 런타임 의존성 0개 전환](decisions/0004-addon-manifest-v4-modular-bundle.md)
  - [ADR-0005: Extenra v6.1.0 인터페이스 계약(`AnalyzerPolicyV1`·`TestHarnessV1`) 및 Tier-2 선언형 Closed Shadow DOM 빠른 설정 UI 전환](decisions/0005-extenra-v610-tier2-and-contracts.md)
