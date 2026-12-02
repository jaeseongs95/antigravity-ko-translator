# v3.6.0 (2026-12-02)

## 핵심 변경사항
**Extenra `v3.9.0`** 최신 릴리즈에 맞춰 플러그인을 업그레이드했습니다. Extenra의 호스트 소유 동적 루프백 포트 할당 API(`ctx.net.resolvePort` / `allocatePort` / `releasePort` / `listPorts`)용 Fail-Closed 어댑터 파사드를 추가하고, 매니페스트 `settingsBridge` 예약 파일명 검증·CI·SDK 정적 검사·전체 문서를 `Extenra >= 3.9.0` 기준으로 동기화했습니다.

## 업그레이드 및 호환성 변경
- **최소 호스트 요구 버전 `Extenra >= 3.9.0` 상향**: `v3.6.0`으로 업그레이드하기 전에 데스크톱 Extenra 호스트를 최신 버전(`node ./bin/addon-host.js --upgrade`)으로 업그레이드하고, 원격 웹 번들을 사용하는 경우 `node ./bin/addon-host.js --build-remote --out-dir ./dist/remote`로 재생성해 주세요.

## 상세 변경 내역

### 보안 강화
- **매니페스트 예약 설정 파일명 검증 동기화**: 로컬 매니페스트 검증기의 `settingsBridge` 예약 파일명 목록을 Extenra `v3.9.0`과 일치시켜 호스트 소유 포트 할당·환경설정 파일 충돌을 사전에 차단했습니다.

### 신규 기능
- **Extenra `v3.9.0` 동적 루프백 포트 할당 API 파사드**: 순수 `AddonContextV3` 및 호환 래퍼 컨텍스트 모두에서 `ctx.net.resolvePort`, `allocatePort`, `releasePort`, `listPorts`를 안전하게 감싸는 Fail-Closed `ports` 파사드를 추가했습니다(허용 옵션 화이트리스트 및 미지원·예외 시 안전 폴백).

### 개선 및 변경
- **Extenra `v3.9.0` 계약·문서·CI 동기화**: 매니페스트 `minHostVersion`, CLI 진단, README, `SECURITY.md`/`SECURITY.ko.md`, 스킬 문서, 이중언어 기술 문서 및 GitHub Actions CI를 `Extenra >= 3.9.0` 기준으로 일괄 갱신했습니다.

### 테스트
- Extenra `v3.9.0` 예약 설정 파일명 차단, `ports` 파사드 예외·미지원·데스크톱/원격 웹 실기 E2E(`createTestHost({ initialPortAllocations })`), 매니페스트 스키마 검증, 그리고 `@extenra/sdk` 정적 AST 분석(`dist/renderer.js` 및 Userscript 모두 위반 0건) 자동 테스트를 추가했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.9.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.5.0...v3.6.0
