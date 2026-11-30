## English

# v2.1.1 (2026-11-23)

This maintenance and hardening patch adds explicit corrupted-settings recovery in the settings UI, strengthens settings-panel request authentication and CSP protection, and enforces stricter host version and provider validation. Users on `v2.1.0` are advised to upgrade.

## Highlights
- Added explicit one-click recovery for corrupted settings files while preserving fail-closed behavior for automated partial writes.
- Strengthened local settings-panel authentication, Content Security Policy headers, and standalone fallback request handling.
- Added SemVer minimum-host checks, stricter filename validation, and fail-closed provider validation on host snapshots.

## What's Changed

### Security
- Enforced strict token authentication, per-response CSP script nonces, and unified request gating on the local settings panel.
- Tightened manifest filename validation and host-version compatibility checks across desktop platforms.
- Enforced fail-closed handling whenever a host settings snapshot omits or supplies an invalid provider identifier.

### Changed
- Added explicit corrupted-settings reset support for the settings UI alongside safer JSON parsing and bounded atomic file-lock retries.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux), Addon Host `>= 2.1.0`
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v2.1.0...v2.1.1`

---

## 한국어

# v2.1.1 (2026-11-23)

손상된 설정 파일의 명시적 UI 복구 기능을 추가하고, 로컬 설정 패널 인증·CSP 보호 및 호스트 버전·프로바이더 검증을 강화한 패치 릴리즈입니다. `v2.1.0` 사용자에게 업그레이드를 권장합니다.

## 핵심 변경사항
- 자동 부분 저장의 Fail-Closed 보호를 유지하면서 설정 UI에서 손상된 설정을 명시적으로 복구할 수 있도록 지원합니다.
- 로컬 설정 패널의 토큰 인증, Content Security Policy 헤더 및 폴백 요청 게이트를 강화했습니다.
- 최소 호스트 SemVer 호환성 검사, 파일명 검증 및 호스트 스냅샷 프로바이더 Fail-Closed 검증을 추가했습니다.

## 상세 변경 내역

### 보안 강화
- 로컬 설정 패널의 토큰 인증, 응답별 CSP 스크립트 nonce 및 통합 요청 검증 게이트를 강화했습니다.
- 크로스플랫폼 매니페스트 파일명 검증과 최소 호스트 버전 호환성 확인을 강화했습니다.
- 호스트 설정 스냅샷의 프로바이더 식별자가 누락되거나 비정상적인 경우 안전 차단(Fail-Closed)되도록 보강했습니다.

### 개선 및 변경
- 안전한 JSON 파싱과 제한된 원자적 파일 락 재시도를 적용하고, 설정 UI에서 손상 설정을 초기화 복구할 수 있도록 지원합니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux), 애드온 호스트 `2.1.0 이상`
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v2.1.0...v2.1.1`
