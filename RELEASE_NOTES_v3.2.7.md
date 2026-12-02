# v3.2.7 (2026-11-30)

전체 소스 및 테스트 경로를 일관되게 정적 분석하도록 구성을 정비하고, 남아 있던 호스트 관련 주석을 현재 Extenra `AddonManifest.v3` 계약에 맞춰 정리한 정비 릴리즈입니다.

## 핵심 변경사항
- 모든 소스, 호스트 모듈, 빌드 스크립트 및 테스트 파일이 예외 없이 일관된 정적 분석 기준을 따르도록 구성하고 자동 회귀 검증을 추가했습니다.
- 남아 있던 구 호스트 명칭 주석을 현재 `Extenra` 및 `AddonManifest.v3` / `@extenra/sdk` 기준으로 통일했습니다.

## 상세 변경 내역

### 개선 및 변경
- 정적 분석 설정을 전체 소스·테스트 경로가 균일하게 검사되도록 정비하고, 아키텍처 경계 테스트로 기준 유지를 자동 검증합니다.
- 런타임 및 SDK 호환성 테스트에 남아 있던 구 호스트 명칭 주석을 `Extenra`·`AddonManifest.v3` 기준으로 정리했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.6...v3.2.7`
