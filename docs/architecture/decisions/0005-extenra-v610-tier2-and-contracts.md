# ADR-0005: Extenra v6.1.0 인터페이스 계약(`AnalyzerPolicyV1`·`TestHarnessV1`) 및 Tier-2 선언형 Closed Shadow DOM 빠른 설정 UI 전환

[ADR 목록](README.md) · [아키텍처 및 신뢰 경계](../overview.md)

- **상태**: Accepted
- **날짜**: 2026-12-28

## 맥락

Extenra `v6.1.0`은 플러그인·호스트 간 공식 인터페이스 계약을 세 축으로 격상했습니다.

1. **`AnalyzerPolicyV1` (`policyVersion: 1`, `policyRevision: "1.0"`)**: 구조화 정적 분석 진단 계약(`ag-addon check --manifest addon-manifest.v4.json --policy 1 --format json`)을 도입해, 교차 모듈 번들 그래프 전체가 AST 분석 예산 및 호출 가능성 한도 내에서 진단 0건으로 수렴하도록 요구합니다.
2. **Tier-2 선언형 Closed Shadow DOM UI (`permissions.ui.canvas: false`)**: `ctx.ui.openModal`과 `ctx.ui.registerSettingsPage`가 원시 DOM/CSS 삽입 없이 순수 JSON `UiNode` 트리와 상태 객체를 전달받고, 호스트가 Closed Shadow DOM 내부에 렌더링하여 불투명 핸들(`element: null`, `bodyEl: null`, `getElementById: () => null`)만 반환합니다.
3. **`TestHarnessV1` (`testHarnessVersion: 1`) 및 격리 강화**: `inputType: 'password'` 필드의 읽기 전용 상태 자동 마스킹, 즉시 신뢰 철회(누수 0건), 확장 제어·비표시 문자 및 Windows 예약 장치명 경로 거부, 안전한 내보내기 MIME(`application/json`) 계약이 표준화되었습니다.

기존 빠른 설정 UI는 플러그인이 직접 `<dialog>`·Shadow DOM·`<style>` 노드를 생성하고 2,000줄 이상의 명령형 DOM 바인딩과 CSS 문자열을 유지해야 했습니다.

## 결정

1. **Tier-2 순수 선언형 빠른 설정 UI로 전면 전환**:
   - `quick-settings-schema.js`가 순수 JSON `UiNode` 트리(노드 수 ≤ 55, 깊이 ≤ 4, `inputType: 'password'` API 키 필드, 4개 토글 불변식)를 생성하고, `quick-settings-ui.js`는 `openModal({ tree, state, onChange, onAction, onClose })`, `registerSettingsPage({ getSchema, getState, onChange, onAction, onClose })`, `update(nextTree, nextState)`만 호출합니다.
   - 원시 모달 DOM 생성 및 인라인 CSS 문자열(`MODAL_CSS = ''`)을 완전히 제거해 `permissions.ui.canvas: false` 최소 권한 원칙을 유지합니다.
   - 설정 내보내기 MIME 타입을 `application/json`으로 고정합니다.
2. **`AnalyzerPolicyV1` 진단 0건 및 결정적 정적 분석 수렴 보장**:
   - 정적 데이터 테이블을 정적 JSON 모듈로 분리하고, 교차 모듈 경계에서 불변 객체·배열·DOM 핸들의 간접 변이 전파를 제거해 `--policy 1`과 원격 웹 Userscript 빌더 모두에서 진단 0건으로 통과합니다.
3. **최소 호스트 버전 `6.1.0` 및 SRI·경로 계약 동기화**:
   - `minHostVersion`과 플러그인 버전을 `6.1.0`으로 정렬하고, Userscript 원격 호스트 라이브러리 URL·SHA-256과 로컬 경로·매니페스트 검증기(`CLOCK$`, C1/Bidi/영폭 문자, 선행 공백·미정리 경로, `..foo` 오탐 방지)를 Extenra `v6.1.0`과 1:1 동기화합니다.

## 결과

- **장점**:
  - 빠른 설정 UI가 호스트 Closed Shadow DOM 테마·포커스 트랩·접근성 구현을 그대로 상속하며, 플러그인 측 원시 DOM/CSS 공격 면적이 0으로 축소됩니다.
  - `AnalyzerPolicyV1` 및 `TestHarnessV1` 기반으로 데스크톱·원격 웹 양쪽의 자동 회귀 검증 정확도가 향상됩니다.
  - 비밀번호 입력 필드의 쓰기 전용 격리와 신뢰 철회 시 잔존 아티팩트 0건이 호스트 계약으로 보장됩니다.
- **비용 및 제약**:
  - Extenra `v6.0.x` 이하 호스트와는 호환되지 않으므로 Extenra `v6.1.0` 이상으로의 호스트 업그레이드와 1회 `trust approve` 재승인이 필요합니다.
  - 호스트 오버레이 서비스가 없는 단독 단위 테스트를 위해 원시 DOM을 생성하지 않는 헤드리스 선언형 포털 폴백을 유지합니다.
