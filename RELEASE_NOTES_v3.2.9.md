## English

# v3.2.9 (2026-11-30)

This release delivers an end-to-end performance, memory, network, and bundle-size optimization pass across Desktop and Remote Web while preserving full behavioral and host compatibility.

## Highlights
- Reduced the shipped renderer bundle size by **~44.7%** (`540 KB` → `~299 KB`) through deterministic minification for faster startup and script parsing.
- Accelerated steady-state UI localization scans (**4.2×**), dictionary pattern matching (**2.8×–4.9×**), and plain-paragraph Thinking tokenization (**10.7×**).
- Added reference-counted, cancellation-aware in-flight request deduplication and faster cache hydration to cut duplicate upstream translation calls.

## What's Changed

### Changed
- Enabled deterministic bundle minification with preserved function names to shrink `dist/renderer.js` by ~44.7% with zero host AST policy violations.
- Optimized static UI scanning with fast-path skipping for already-translated or unmatched nodes, per-pass parent exclusion memoization, and tighter DOM traversal pruning.
- Reduced unnecessary DOM observer wakeups by removing unused style and visibility attribute filters, eliminating redundant trigger-button scans, and caching overlay stylesheet injection.
- Added a zero-clone fast path for plain paragraphs without inline code or links during Thinking block tokenization, and moved unchanged-snapshot checks earlier in the translation pipeline.
- Improved dictionary matching throughput using pure-Korean fast rejection, first-character/digit dispatch, O(1) tool-clause maps, precompiled patterns, and LRU cache promotion.
- Upgraded the translation service with cancellation-aware shared in-flight request deduplication, an O(1) queue structure, LRU cache promotion, and faster cache hydration.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.8...v3.2.9`

---

## 한국어

# v3.2.9 (2026-11-30)

기존 동작과 호스트 호환성을 그대로 유지하면서 데스크톱과 원격 웹 전 계층의 성능, 메모리 사용량, 네트워크 효율 및 번들 크기를 대폭 최적화한 릴리즈입니다.

## 핵심 변경사항
- 결정적 번들 경량화를 적용해 배포 번들 크기를 **약 44.7%** (`540 KB` → `~299 KB`) 절감하여 초기 로딩과 스크립트 파싱 속도를 개선했습니다.
- 정적 UI 로컬라이제이션 스캔(**4.2배**), 사전 패턴 매칭(**2.8~4.9배**), 일반 문단 Thinking 토크나이징(**10.7배**) 속도를 대폭 높였습니다.
- 취소 신호를 지원하는 공유 중복 요청 병합과 고속 캐시 복원을 도입해 불필요한 중복 번역 API 호출을 줄였습니다.

## 상세 변경 내역

### 개선 및 변경
- 결정적 번들 경량화를 적용해 Extenra AST 정책 위반 없이 `dist/renderer.js` 크기를 약 44.7% 축소했습니다.
- 이미 번역되었거나 대상 외인 노드의 선제 스킵, 스캔 패스 내 부모 제외 판정 메모이제이션, DOM 순회 가지치기로 정적 UI 스캔 성능을 높였습니다.
- 불필요한 스타일·가시성 속성 감시 필터를 제거하고, 중복 트리거 스캔과 오버레이 CSS 재주입을 없애 DOM 옵저버 부하를 줄였습니다.
- 인라인 코드나 링크가 없는 일반 문단에 대해 DOM 복제를 생략하는 고속 토크나이징 경로를 추가하고, 변경 없는 Thinking 스냅샷의 조기 탈출 시점을 앞당겼습니다.
- 순수 한글 즉시 탈출, 첫 글자·숫자 기반 분기 디스패치, O(1) 도구 구문 조회 맵, 사전 컴파일 패턴 및 LRU 캐시 승격으로 사전 매칭 효율을 개선했습니다.
- 동일 텍스트에 대한 동시 번역 요청을 1회로 병합하되 모든 대기자가 취소하면 즉시 상위 요청을 중단하는 공유 Inflight 처리, O(1) 큐 구조, LRU 승격 및 고속 캐시 복원을 적용했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.8...v3.2.9`
