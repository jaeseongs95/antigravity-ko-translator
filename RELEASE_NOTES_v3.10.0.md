# v3.10.0 (2026-12-02)

Extenra `v3.9.3` (`AddonContextV3`)의 핵심 호스트 API 9종(`ctx.theme`, `ctx.files`, `ctx.ui.showToast`/`confirm`/`openHostBridgeDialog`/`createStyleElementSafe`, `ctx.security.redactText`, `ctx.env` 원격 브리지·`openExternal`·`layoutMode`, `ctx.clipboard.writeText`)을 런타임과 빠른 설정 UI 전반에 실질적으로 채택하고, 한국어 번역 프로젝트 문서 표준에 맞춰 전체 문서를 한글 단독 Diátaxis 구조로 개편한 기능 릴리즈입니다.

## 핵심 변경사항
- **실시간 호스트 테마 및 반응형 레이아웃 (`ctx.theme`, `ctx.env.layoutMode`, `createStyleElementSafe`)**: Antigravity 라이트·다크 전환과 디자인 토큰 변경 시 Thinking 오버레이와 빠른 설정 모달이 즉시 동기화되며, 모바일·컴팩트 레이아웃 최적화 및 Trusted Types/CSP 안전 스타일 생성을 적용했습니다.
- **앱 내 설정 백업·복원 및 진단 복사 (`ctx.files`, `ctx.clipboard.writeText`)**: 빠른 설정 모달에서 설정 JSON을 내보내고(`ko-translator-settings-backup.json`, API 키 자동 제외) 엄격한 스키마·보안 검증을 거쳐 가져올 수 있으며, 마스킹된 진단 상태 요약을 원클릭으로 복사할 수 있습니다.
- **원격 호스트 브리지 상태 바 및 릴리즈 링크 (`getRemoteBridgeState`/`onRemoteBridgeChange`, `openHostBridgeDialog`, `openExternal`)**: 원격 웹 환경에서 호스트 브리지 연결 상태를 실시간 표시하고 미연결 시 1클릭 연결 창을 열며, 업데이트 바에서 새 버전의 GitHub 릴리즈 노트를 안전하게 열 수 있습니다.
- **네이티브 알림·확인 UI 및 이중 시크릿 마스킹 (`showToast`/`confirm`, `ctx.security.redactText`)**: 엔진 전환·저장·백업·복원 결과를 토스트로 알리고 파괴적 작업 전 확인 다이얼로그를 표시하며, 모든 오류·상태 표시 경로에 내장 마스킹과 Extenra 공용 레댁터를 이중 적용했습니다.

## 업그레이드 안내 및 호환성 변경
- **매니페스트 권한 업데이트**: 호스트 네이티브 확인 다이얼로그(`ctx.ui.confirm`) 연동을 위해 `addon-manifest.v3.json`의 `permissions.ui.dialogs`가 `true`로 선언되었습니다. 데스크톱 환경에서는 업그레이드 후 Extenra 설정 화면에서 신뢰 승인을 갱신해 주세요.
- **호환성**: `Extenra 3.9.3 이상` (`AddonManifest.v3`) 필요.

## 상세 변경 내역

### 보안 강화
- **이중 시크릿 마스킹 연동**: 빠른 설정 피드백, 연결 테스트 오류, 진단 복사 출력, 런타임 상태 오류 표시 전반에 Extenra 공용 `ctx.security.redactText`와 내장 마스킹을 이중 적용해 자격증명 노출 가능성을 줄였습니다.
- **설정 가져오기 Fail-Closed 검증 및 HTTPS 외부 열기 검증**: 가져오는 JSON 파일에 크기 상한(64KB), 스키마 버전, 불리언 타입, 평문 API 키 및 비밀 쿼리 차단, 엔드포인트 정책, 사용자 정의 프로바이더 수량·중복·예약 ID 검증을 강제하고, 외부 릴리즈 링크 열기 시 `https:` 스킴만 허용합니다.
- **CSP/Trusted Types 안전 스타일 생성**: 빠른 설정 모달의 `<style>` 주입에 `ctx.ui.createStyleElementSafe`를 우선 사용합니다.

### 신규 기능
- **`ctx.theme` · `ctx.env.layoutMode` 연동**: `bootstrap.js` 오버레이 CSS와 `quick-settings-ui.js` 라이트/다크·모바일 반응형 스타일 및 호스트 토큰 CSS를 실시간 동기화합니다.
- **`ctx.files` 설정 내보내기·가져오기 및 `ctx.clipboard.writeText` 진단 복사**: API 키를 제외한 순수 설정 JSON 백업·복원 및 마스킹된 진단 요약 복사를 지원합니다.
- **원격 호스트 브리지 상태 바 & `openExternal` 릴리즈 보기**: 원격 웹에서 호스트 브리지 실시간 상태 확인·1클릭 연결과 업데이트 바의 GitHub 릴리즈 페이지 바로 열기를 추가했습니다.
- **`ctx.ui.showToast` / `ctx.ui.confirm` 연동**: 엔진 빠른 전환·저장·캐시 초기화·백업·진단 복사 결과 토스트와 파괴적 작업 확인 다이얼로그를 추가했습니다.

### 개선 및 변경
- **문서 전면 개편 (한국어 단독 Diátaxis 구조)**: `README.md`, `SECURITY.md`, `docs/` 전체, ADR, 템플릿, 릴리즈 노트를 한국어 번역 프로젝트 표준에 맞춰 중복 `*.ko.md` 없는 한글 단독 구조로 단일화하고 CLI·테스트 매트릭스를 실제 코드와 1:1 동기화했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.9.3 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.9.1...v3.10.0
