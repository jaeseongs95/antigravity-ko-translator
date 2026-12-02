# v3.10.0 (2026-12-02)

Extenra `v3.9.3` (`AddonContextV3`)의 핵심 호스트 API 4종(`ctx.theme`, `ctx.files`, `ctx.ui.showToast`/`confirm`, `ctx.security.redactText`)을 런타임과 빠른 설정 UI 전반에 실질적으로 채택하고, 한국어 번역 프로젝트 문서 표준에 맞춰 전체 문서를 한글 단독 Diátaxis 구조로 개편한 기능 릴리즈입니다.

## 핵심 변경사항
- **실시간 호스트 테마 동기화 (`ctx.theme`)**: Antigravity 라이트·다크 모드 전환과 디자인 토큰 변경 시 Thinking 오버레이 스타일과 빠른 설정 모달이 즉시 동기화됩니다.
- **앱 내 설정 백업·복원 (`ctx.files`)**: 빠른 설정 모달에서 설정 JSON을 내보내고(`ko-translator-settings-backup.json`, API 키 자동 제외) 엄격한 스키마·보안 검증을 거쳐 가져올 수 있습니다.
- **호스트 네이티브 알림·확인 UI (`ctx.ui.showToast` / `ctx.ui.confirm`)**: `Shift+클릭` 엔진 전환, 설정 저장, 백업·복원 결과를 토스트로 알리고, 캐시 초기화·손상 설정 복구·설정 가져오기 적용 전 호스트 확인 창으로 실수를 방지합니다.
- **이중 시크릿 마스킹 (`ctx.security.redactText`)**: 번역 오류와 상태 표시 경로에 플러그인 자체 마스킹과 Extenra 공용 레댁터를 함께 적용합니다.

## 업그레이드 안내 및 호환성 변경
- **매니페스트 권한 업데이트**: 호스트 네이티브 확인 다이얼로그(`ctx.ui.confirm`) 연동을 위해 `addon-manifest.v3.json`의 `permissions.ui.dialogs`가 `true`로 선언되었습니다. 데스크톱 환경에서는 업그레이드 후 Extenra 설정 화면에서 신뢰 승인을 갱신해 주세요.
- **호환성**: `Extenra 3.9.3 이상` (`AddonManifest.v3`) 필요.

## 상세 변경 내역

### 보안 강화
- **이중 시크릿 마스킹 연동**: 빠른 설정 피드백, 연결 테스트 오류, 런타임 상태 오류 표시 전반에 Extenra 공용 `ctx.security.redactText`와 내장 마스킹을 이중 적용해 자격증명 노출 가능성을 줄였습니다.
- **설정 가져오기 Fail-Closed 검증**: 가져오는 JSON 파일에 크기 상한(64KB), 스키마 버전, 불리언 타입, 평문 API 키 및 비밀 쿼리 차단, 엔드포인트 정책, 사용자 정의 프로바이더 수량·중복·예약 ID 검증을 강제해 잘못된 파일이 기존 설정을 덮어쓰지 않도록 차단했습니다.

### 신규 기능
- **`ctx.theme` 실시간 테마 연동**: `host-capability-adapter`의 `theme` 파사드를 통해 `bootstrap.js` 오버레이 CSS와 `quick-settings-ui.js` 라이트/다크 모달 스타일 및 호스트 토큰 CSS를 실시간 갱신합니다.
- **`ctx.files` 설정 내보내기·가져오기**: 빠른 설정 모달에 백업·복원 바를 추가해 API 키를 제외한 순수 설정 JSON 내보내기 및 검증 기반 가져오기를 지원합니다.
- **`ctx.ui.showToast` / `ctx.ui.confirm` 연동**: 엔진 빠른 전환·저장·캐시 초기화·백업 결과 토스트와 파괴적 작업 확인 다이얼로그를 추가했습니다.

### 개선 및 변경
- **문서 전면 개편 (한국어 단독 Diátaxis 구조)**: `README.md`, `SECURITY.md`, `docs/` 전체, ADR, 템플릿, 릴리즈 노트를 한국어 번역 프로젝트 표준에 맞춰 중복 `*.ko.md` 없는 한글 단독 구조로 단일화하고 CLI·테스트 매트릭스를 실제 코드와 1:1 동기화했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.9.3 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.9.1...v3.10.0
