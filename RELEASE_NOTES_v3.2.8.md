## English

# v3.2.8 (2026-11-30)

This maintenance release strengthens automated behavioral test verification across DOM observation, translation cancellation, lifecycle disposal, and cross-platform CI execution.

## Highlights
- Strengthened automated behavioral assertions for DOM mutation guards, in-flight translation cancellation, resource cleanup, and CSS selector matching.
- Enforced strict fail-closed Headless Chromium end-to-end verification in CI environments so browser tests never skip silently.
- Expanded CLI, runtime version-fallback, and documentation test matrix coverage across Ubuntu and Windows CI.

## What's Changed

### Changed
- Strengthened unit and integration test suites to verify exact DOM scan counts, zero stale writes on translation abort, post-dispose immutability, real event-listener cleanup, and real DOM CSS selector matching.
- Enforced fail-closed Headless Chromium end-to-end test execution in CI pipelines.
- Added automated test coverage for the host installer CLI wrapper and runtime version-consistency fallbacks, and updated the test matrix documentation.

### Fixed
- Fixed async test environment isolation helpers so temporary home-directory overrides remain active until asynchronous callbacks complete.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.7...v3.2.8`

---

## 한국어

# v3.2.8 (2026-11-30)

DOM 감시, 번역 중단 처리, 리소스 해제 및 크로스플랫폼 CI 실행 전반의 자동화 행위 검증 신뢰도를 높인 정비 릴리즈입니다.

## 핵심 변경사항
- DOM 변경 감시 가드, 진행 중 번역 중단(abort), 리소스 해제(`dispose`) 및 실제 CSS 셀렉터 매칭에 대한 행위 기반 자동 검증을 강화했습니다.
- CI 환경에서 실제 Headless Chromium E2E 테스트가 누락 없이 실행되도록 Fail-Closed 검증을 적용했습니다.
- CLI 래퍼, 런타임 버전 정합성 폴백 및 테스트 매트릭스 문서를 Ubuntu·Windows CI 기준으로 현행화했습니다.

## 상세 변경 내역

### 개선 및 변경
- 단위·통합 테스트가 정확한 DOM 스캔 횟수, 번역 중단 시 DOM 미오염, 종료 후 상태 불변성, 실제 이벤트 리스너 해제 및 실제 DOM CSS 셀렉터 매칭을 검증하도록 강화했습니다.
- CI 파이프라인에서 Headless Chromium E2E 테스트가 무음 건너뛰기 없이 실행되도록 Fail-Closed 가드를 적용했습니다.
- 호스트 설치 CLI 래퍼와 런타임 버전 폴백 동작에 대한 단위 테스트를 추가하고 테스트 매트릭스 문서를 최신화했습니다.

### 버그 수정
- 비동기 테스트 환경 격리 유틸리티에서 비동기 콜백 완료 전에 임시 환경변수가 조기 복원되던 문제를 수정했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.7...v3.2.8`
