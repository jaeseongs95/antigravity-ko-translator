# 문서 목차

[README](../README.md)

이 목차는 **Antigravity 한국어 추론·UI 번역기**의 모든 기술 문서를 Diátaxis 4분면으로 분류해 각 문서가 하나의 목적에 집중하도록 구성합니다.

## 튜토리얼 (따라 하며 배우기)
- [시작하기](tutorials/getting-started.md) — 설치부터 첫 Thinking 번역 및 정적 UI 한글화 확인까지 단계별 실습.

## 실전 가이드 (특정 과업 해결)
- [설치 가이드](guides/installation.md) — 데스크톱(Extenra), 원격 웹 Userscript 설치 및 사용자 정의 Userscript 패키지 빌드.
- [번역 엔진 설정 가이드](guides/translation-engines.md) — 구글 번역, 로컬 LLM(Ollama / OpenAI 호환), 외부 Cloud API, 사용자 정의 HTTP 프로바이더 연결.
- [운영 및 장애 대응 가이드](guides/operations.md) — 업그레이드, 설정 백업, 손상 설정 복구, 제거·롤백 및 오류 진단.

## 레퍼런스 (정확한 기술 명세)
- [CLI 레퍼런스](reference/cli.md) — `npm` 스크립트, `host/cli.js` 플래그, `scripts/build-userscript.js`·`scripts/pack-release.js` 옵션, JSON 출력 및 종료 코드.
- [설정 레퍼런스](reference/configuration.md) — `ko_translator_settings.json` 스키마, 프로바이더 별칭, Cloud API·사용자 정의 프로바이더 제약 및 검증 오류 코드.
- [매니페스트 레퍼런스](reference/manifest.md) — `addon-manifest.v4.json` 권한, 네이티브 모듈 번들, UI 슬롯, 격리 설정 및 호스트 계약 검증 코드.
- [검증 테스트 매트릭스](TEST_CASES.md) — 단위·Extenra SDK 패리티·정책·Headless Chromium E2E 자동화 테스트 스위트.
- [릴리즈 노트 아카이브](releases/README.md) — 버전별 한국어 릴리즈 노트 및 업그레이드 안내 모음.

## 개념 및 아키텍처 (설계 배경 이해)
- [핵심 개념](architecture/concepts.md) — 읽기 전용 DOM 오버레이 모델, 토큰 보존·다건 배치 번역 파이프라인, 캐시 무효화 및 실행 표면 차이.
- [아키텍처 및 신뢰 경계](architecture/overview.md) — 헥사고날 계층 구조, 구성요소 경계, 보안 모델 및 설계 트레이드오프.
- [아키텍처 결정 기록(ADR)](architecture/decisions/README.md) — 주요 설계 결정의 불변 이력.
- [보안 정책](../SECURITY.md) — 지원 버전, 비공개 취약점 제보 및 책임 있는 공개 절차.

## 문서 작성 템플릿
- [README 작성 템플릿](templates/README_TEMPLATE.md) — 한국어 번역 프로젝트용 한글 단독 `README.md` 작성 기준과 뼈대.
- [릴리즈 노트 작성 템플릿](templates/RELEASE_NOTES_TEMPLATE.md) — 한국어 단독 Keep a Changelog 1.1.0 릴리즈 노트 템플릿과 보안 비노출 기준.
