# v2.3.0 (2026-11-24)

기존 Antigravity 데스크톱의 Fail-Closed 보안 원칙을 유지하면서 원격 웹(`antigravity-remote-web`)을 공식 지원하고, 호스트 설정 탭 및 호스트 UI 보호 장치를 추가한 릴리즈입니다.

## 핵심 변경사항
- 데스크톱(`antigravity-desktop`)과 원격 웹(`antigravity-remote-web`) 다중 프로필 호환성을 공식 지원합니다.
- 손상 설정 및 데스크톱 누락 설정의 Fail-Closed 보호를 유지하면서 원격 웹 최초 진입 시 안전 기본값으로 즉시 기동합니다.
- 상태바 플러그인이 없는 환경에서도 사용할 수 있도록 호스트 제어판 설정 탭과 빠른 액션(`open-quick-settings`, `toggle-engine`)을 등록했습니다.

## 업그레이드 안내 및 호환성 변경
- **호환성**: 애드온 호스트 `2.3.0 이상`이 필요합니다. 파일 업데이트 후 매니페스트 재등록 및 신뢰 승인을 완료하고 데스크톱을 재시작하거나 원격 웹 번들을 다시 빌드하세요.

## 상세 변경 내역

### 보안 강화
- 호스트 무시 판별 콜백에 더해 `[data-addon-host-ignore]` 제외 규칙을 다층 적용해 호스트 드로어 및 제어 UI가 번역되지 않도록 보호했습니다.
- 모든 프로필의 손상된 설정 스냅샷 및 데스크톱 누락 스냅샷에 대한 Fail-Closed 차단을 유지했습니다.

### 신규 기능
- 플러그인 매니페스트와 레지스트리 검증기에 다중 호스트 프로필(`antigravity-desktop`, `antigravity-remote-web`) 지원을 추가했습니다.
- 최초 기동 원격 웹 환경의 안전한 기본 설정 초기화를 추가했습니다.
- 호스트 설정 탭(`ko-translator.quick-settings`)과 호스트 액션(`open-quick-settings`, `toggle-engine`) 등록 및 종료 시 자동 해제를 추가했습니다.

### 개선 및 변경
- 패키지, 매니페스트, 런타임, 빌드 배너 및 CLI의 버전 메타데이터를 `2.3.0`으로 일괄 동기화했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, 애드온 호스트 `2.3.0 이상`
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v2.2.0...v2.3.0`
