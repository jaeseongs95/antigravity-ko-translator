## English

# v3.4.3 (2026-12-01)

## Highlights
Hardens release packaging and Userscript build path validation, standardizes cross-OS deterministic archive headers, and expands automated documentation hygiene checks to bundled skill documentation.

## What's Changed

### Security
- Enforced strict local filesystem path validation and boundary checks across release packaging and Userscript build workflows before creating output directories or writing generated release assets.

### Changed
- Standardized archive compression metadata headers so generated `.tar.gz` release archives are byte-for-byte reproducible across Windows, macOS, and Linux builds.
- Cleaned up bundled skill documentation metadata to conform to public release hygiene standards.

### Testing
- Added automated regression tests covering safe output directory/file boundaries, cross-OS deterministic archive headers, and public hygiene verification for bundled skill documentation.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.7.0` (`AddonManifest.v3`)
- **Full Changelog**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.4.2...v3.4.3

---

## 한국어

# v3.4.3 (2026-12-01)

## 핵심 변경사항
릴리즈 패키징 및 Userscript 빌드 경로 검증을 강화하고, 운영체제 간 바이트 단위 재현성이 보장되도록 압축 아카이브 헤더를 표준화했으며, 배포 포함 스킬 문서까지 공개 문서 위생 자동 검증 범위를 확대했습니다.

## 상세 변경 내역

### 보안 강화
- 릴리즈 패키징과 Userscript 빌드 전 과정에서 출력 디렉터리 생성 및 산출물 기록 전에 로컬 파일시스템 경로와 출력 경계를 엄격하게 검증하도록 강화했습니다.

### 개선 및 변경
- Windows, macOS, Linux 어디서 빌드하더라도 `.tar.gz` 릴리즈 아카이브가 바이트 단위로 동일하게 재현되도록 압축 헤더 메타데이터를 표준화했습니다.
- 배포 패키지에 포함되는 스킬 문서의 공개 위생 표기를 정비했습니다.

### 테스트
- 출력 디렉터리·파일 안전 경계 검증, 크로스 OS 결정적 압축 아카이브 검증, 배포 포함 스킬 문서 공개 위생 정책 검증을 자동 회귀 테스트로 보강했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.7.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.4.2...v3.4.3
