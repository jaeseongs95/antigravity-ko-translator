## English

# v3.2.11 (2026-11-30)

This security hardening release strengthens provider identifier reservation, host network boundary enforcement, credential header validation, and client-side settings sanitization. All users on versions prior to `v3.2.11` are advised to upgrade.

## Highlights
- Enforced strict identifier reservation across all built-in translation engines and their aliases so custom configurations can never override or remove built-in providers.
- Hardened desktop loopback network policy enforcement and credential-header descriptor validation to fail closed under all unsupported configurations.
- Added pre-persistence validation for custom provider settings in host-managed storage.

## What's Changed

### Security
- Enforced unified identifier reservation across validation, host configuration storage, and runtime registration so custom provider definitions cannot collide with built-in providers or any built-in provider aliases.
- Restricted local-loopback fallback routing strictly to the Remote Web surface so desktop installations honor host loopback restrictions fail-closed.
- Strengthened outbound credential-header descriptor validation to reject malformed, incomplete, or unrecognized credential references fail-closed.
- Added pre-storage validation of custom provider entries in browser/host storage bridges so invalid or disallowed definitions are filtered out before persistence or hydration.

### Changed
- Consolidated built-in provider identifiers and alias mappings into a single shared definition and expanded automated security regression coverage.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.10...v3.2.11`

---

## 한국어

# v3.2.11 (2026-11-30)

내장 번역 프로바이더 식별자 예약 검증, 호스트 네트워크 경계 통제, 인증 헤더 검증, 호스트 스토리지 설정 사전 검증을 강화한 보안 하드닝 릴리즈입니다. `v3.2.11` 미만 버전을 사용 중인 모든 사용자에게 업그레이드를 권장합니다.

## 핵심 변경사항
- 사용자 정의 설정이 내장 번역 엔진이나 별칭을 덮어쓰거나 제거하지 못하도록 식별자 예약 검증을 전 계층에 일원화했습니다.
- 데스크톱 환경의 루프백 네트워크 정책과 인증 헤더 디스크립터 검증을 모든 비정상 구성에서 안전 차단(Fail-Closed)되도록 강화했습니다.
- 호스트 스토리지에 저장되는 사용자 정의 프로바이더 설정에 사전 검증을 추가했습니다.

## 상세 변경 내역

### 보안 강화
- 설정 검증, 호스트 설정 저장소, 런타임 등록 전 경로에서 내장 프로바이더 정식 ID와 모든 내장 별칭을 예약 보호해 사용자 정의 설정과의 충돌·덮어쓰기·삭제를 차단했습니다.
- 로컬 루프백 폴백 경로를 원격 웹 환경으로만 한정하여 데스크톱 호스트가 루프백 접근을 제한한 경우 즉시 차단되도록 강화했습니다.
- 외부 요청용 인증 헤더 디스크립터의 형식·키 유효성 검증을 강화해 비정상적이거나 등록되지 않은 자격증명 참조를 안전하게 거부합니다.
- 호스트 스토리지 저장·동기화 경로에 사용자 정의 프로바이더 사전 검증을 도입해 허용되지 않는 설정이 저장되거나 적용되지 않도록 차단했습니다.

### 개선 및 변경
- 내장 프로바이더 식별자 및 별칭 정의를 단일 모듈로 통합하고 관련 자동 보안 회귀 테스트를 확충했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.10...v3.2.11`
