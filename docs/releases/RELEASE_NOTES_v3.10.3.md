# v3.10.3 (2026-12-03)

Extenra `v3.9.5` 최신 프레임워크 기능과 `AddonContextV3` 수명주기·DOM 감시·설정 페이지 계약을 전면 연동하고 CI·SDK 패리티 검증을 `v3.9.5` 기준으로 업그레이드한 마이너 유지보수 패치 릴리즈입니다. `Extenra 3.9.3` 이상 환경과 하위 호환되며, `Extenra 3.9.5` 호스트와 함께 사용할 때 최적의 보안 격리와 성능을 제공합니다.

## 핵심 변경사항
- **Extenra `ctx.lifecycle` 전면 연동**: 이벤트 리스너 등록을 `ctx.lifecycle.addManagedListener`로 통합 위임하고 `ctx.lifecycle.signal`을 번역 런타임 전체에 연결해 호스트 강제 언마운트·중단 시에도 진행 중인 번역 요청과 리스너가 누수 없이 즉시 해제됩니다.
- **Extenra `v3.9.5` DOM 변경 감시 옵션 채택**: `ctx.dom.observeMutations` 호출 시 상한 버퍼(`maxPendingRecords`), 유한 대기 플러시(`maxWaitMs`), 편집 영역 사전 제외(`ignoreEditable`), IME 조합 중 보류(`deferDuringComposition`) 옵션을 명시적으로 활성화했습니다.
- **설정 페이지 헤더 정합성 및 `v3.9.5` SDK·CI 패리티**: 한국어 전용 설정 페이지에 불필요한 호스트 전역 언어 전환 스위치를 비활성화(`showLocaleSwitch: false`)하고, CI 형제 SDK 검증을 Extenra `v3.9.5` 불변 커밋 SHA로 고정했습니다.

## 상세 변경 내역

### 보안 강화
- **Extenra `v3.9.5` 강화 SDK 정적 분석 및 CI 기준 상향**: CI의 형제 Extenra 호스트 SDK 검증을 `v3.9.5` 불변 커밋 SHA로 업그레이드해 강화된 AST/폴백 정적 검사 및 격리 월드 저장소 계약을 매 변경마다 자동 검증합니다.

### 개선 및 변경
- **호스트 관리 이벤트 리스너 위임 (`ctx.lifecycle.addManagedListener`)**: 빠른 설정 UI, 트리거 컨트롤러, DOM 감시 스케줄러의 이벤트 리스너가 Extenra `ctx.lifecycle.addManagedListener`를 우선 사용하도록 전환하고, 비호스트·구버전 환경에서는 표준 리스너로 안전하게 폴백합니다.
- **런타임 중단 신호 연동 (`ctx.lifecycle.signal`)**: 호스트가 플러그인 수명주기 신호를 중단할 때 진행 중인 번역 요청을 즉시 취소하고 DOM 원복·스타일 제거·리소스 정리를 일괄 수행하며, 이미 중단된 신호로 시작 요청이 들어올 경우 스캔을 실행하지 않고 안전하게 종료합니다.
- **Extenra `v3.9.5` `observeMutations` 옵션 명시 채택**: 문서 변경 감시 호출 시 `maxPendingRecords: 1000`, `maxWaitMs: 250`, `ignoreEditable: true`, `deferDuringComposition: true`를 명시해 연속 스트리밍·한글 IME 입력 환경에서의 응답성과 메모리 상한을 보장합니다.
- **설정 페이지 헤더 정리 (`showLocaleSwitch: false`)**: 한국어 전용 플러그인(`i18nSelfManaged: true`)의 Extenra 설정 탭 헤더에 동작하지 않는 전역 언어 전환 버튼이 노출되지 않도록 설정했습니다.

### 문서 및 테스트
- **Extenra `v3.9.5` 업그레이드 및 E2E 패리티 스위트 추가**: `addManagedListener` 위임·폴백, `lifecycle.signal` 중단 경로, `observeMutations` 옵션 전달, `showLocaleSwitch: false`, 실제 Extenra `v3.9.5` `createTestHost` 및 UTF-8 `storage-v3` 직렬화 저장 호환성 테스트를 추가했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.9.3 이상` (`Extenra 3.9.5` 권장, `AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.10.2...v3.10.3
