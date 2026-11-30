## English

# v3.2.6 (2026-11-30)

This hardening and quality release improves text-processing safety, build-time syntax verification, asynchronous error handling, and automated test coverage across all runtime modules. Users on versions prior to `v3.2.6` are advised to upgrade.

## Highlights
- Improved text and endpoint pattern-processing safety by replacing complex regular expressions with deterministic, linear-time parsing helpers.
- Replaced dynamic script-compilation checks in the build pipeline with static bundler syntax validation.
- Hardened asynchronous error handling, deterministic cache ordering, and expanded unit test coverage across core, adapter, host, and UI modules.

## What's Changed

### Security
- Replaced dynamic script evaluation during build-time bundle validation with static syntax checking via the bundler toolchain.
- Replaced complex text, UI-dictionary, and endpoint matching patterns with linear-time string parsing helpers to prevent excessive backtracking on long or unusual inputs.

### Changed
- Improved asynchronous promise error handling, abort-signal checks, flag checks, and explicit string comparison ordering across translation, scheduling, and UI components.
- Standardized integer parsing across DOM and text tokenizers.
- Added automated code-coverage reporting scripts and expanded unit test coverage across core, translator adapters, host storage/CLI, and runtime UI modules.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.5...v3.2.6`

---

## 한국어

# v3.2.6 (2026-11-30)

텍스트·패턴 처리 안전성, 빌드 시 구문 검증 방식, 비동기 예외 처리 및 전 계층 단위 테스트 커버리지를 전면 강화한 보안·품질 개선 릴리즈입니다. `v3.2.6` 미만 버전을 사용 중인 사용자에게 업그레이드를 권장합니다.

## 핵심 변경사항
- 복잡한 패턴 매칭 로직을 선형 시간 문자열 파싱 헬퍼로 전환해 긴 입력이나 예외적 입력에서도 안정적인 처리 성능을 보장합니다.
- 빌드 검증 단계의 동적 스크립트 구문 검사를 정적 번들러 구문 검증으로 전환했습니다.
- 비동기 예외 처리, 결정적 정렬 기준 및 전 계층 단위 테스트 커버리지를 대폭 보강했습니다.

## 상세 변경 내역

### 보안 강화
- 빌드 시 번들 무결성 확인 과정에서 동적 스크립트 평가 대신 번들러 기반 정적 구문 검증을 사용하도록 개선했습니다.
- 사전·토크나이저·엔드포인트 처리 전반의 복잡한 정규식 패턴을 선형 시간 문자열 헬퍼로 교체해 과도한 백트래킹 위험을 제거했습니다.

### 개선 및 변경
- 번역 서비스, 옵저버 스케줄러, 호스트 어댑터 및 트리거 제어 전반의 비동기 Promise 예외 처리, 취소 신호 판별, 플래그 검사 및 명시적 문자열 정렬을 개선했습니다.
- DOM 및 텍스트 토크나이저의 정수 파싱 호출을 표준화했습니다.
- 코드 커버리지 측정 스크립트와 코어·어댑터·호스트·UI 전 영역의 단위 테스트 스위트를 확충했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.5...v3.2.6`
