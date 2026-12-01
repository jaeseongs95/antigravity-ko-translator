## English

# v3.3.0 (2026-12-01)

## Highlights
Adopts the new Extenra v3.5.0 host APIs across networking, durable storage, DOM observation, visibility scheduling, and Quick Settings UI while maintaining full backward compatibility with Extenra v3.3.0+ hosts.

## What's Changed

### Added
- **Extenra v3.5.0 Network Capability Integration**: Delegates outbound URL eligibility checks to `ctx.net.canFetch` (while preserving first-party secret host pinning and user-approved OpenAI-compatible HTTPS routing), forwards `AbortSignal` into `ctx.net.fetch`, converts resolved `ERR_NET_ABORTED` responses into `AbortError`, and uses response `.text()`/`.json()` helpers when available.
- **Durable Host Storage & Optimistic Concurrency**: Stores the ephemeral translation cache in durable host-backed `ctx.storage` (with an in-memory map and quota-guarded async sync reserving at least 16 KB for settings) whenever available, and uses `ctx.storage.compareAndSet` with single conflict-retry merge in the V3 storage settings fallback bridge.
- **Host-Managed DOM Observation, Anchors & Visibility Lifecycle**: Integrates `ctx.dom.getNoTranslateSelector`, `ctx.dom.observeMutations` (`debounceMs: 0`, `ignoreHostOwned: true`) with `pauseWhile`, `ctx.dom.queryAnchor` (`conversation-view` and `active-composer` fallbacks), `ctx.lifecycle.whenDomReady`, managed timers, and `ctx.lifecycle.onVisibilityChange` (pausing periodic scans only when the document is hidden, never on window blur).
- **Event-Driven Quick Settings & Statusbar Integration**: Replaces the 500 ms `host.statusbar` polling timer with `ctx.services.onDidChange('host.statusbar', ...)`, links in-flight connection tests and model fetches to `ctx.lifecycle.signal`, subscribes Quick Settings cards to `ctx.secrets.onDidChange`, and supplies dynamic `getLabel`/`surfaces`/`update` metadata for status items and commands while keeping Korean UI defaults intact.

### Changed
- Pinned the sibling Extenra host SDK checkout in GitHub Actions CI to Extenra v3.5.0 (`0556a16e9eb031efae58d7f94f58ba9d14c11389`).

**Full Changelog**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.12...v3.3.0

---

## 한국어

# v3.3.0 (2026-12-01)

## 핵심 변경사항
Extenra v3.3.0+ 하위 호환성을 유지하면서 Extenra v3.5.0 신규 호스트 API(네트워크 사전 검증·신호 전달, 영구 스토리지 쿼터/CAS, 호스트 DOM 감시·앵커·가시성 수명주기, 이벤트 기반 빠른 설정 UI)를 전면 반영했습니다.

## 상세 변경 내역

### 추가
- **Extenra v3.5.0 네트워크 API 연동**: `ctx.net.canFetch`로 URL 허용 여부를 위임하되 1st-party 시크릿 호스트 피닝 및 사용자 승인 OpenAI 호환 HTTPS 경로를 보존하고, `ctx.net.fetch`에 `AbortSignal`을 전달하며 `ERR_NET_ABORTED` 응답을 `AbortError`로 변환하고 `.text()`/`.json()` 헬퍼를 우선 활용합니다.
- **영구 호스트 스토리지 및 낙관적 동시성 제어**: 영구 호스트 스토리지가 활성화된 환경에서는 번역 캐시를 인메모리 맵 + `ctx.storage` 비동기 동기화로 전환하고 `getQuota()` 기반 최소 16KB 설정 여유 공간 가드를 적용했으며, V3 스토리지 설정 폴백 브리지에 `compareAndSet` 및 충돌 시 1회 재병합 재시도를 도입했습니다.
- **호스트 DOM 감시·앵커·가시성 수명주기 연동**: `ctx.dom.getNoTranslateSelector`, `ctx.dom.observeMutations`(`debounceMs: 0`, `ignoreHostOwned: true`) + `pauseWhile`, `ctx.dom.queryAnchor`(`conversation-view`, `active-composer` 폴백), `ctx.lifecycle.whenDomReady`, 관리형 타이머 및 `ctx.lifecycle.onVisibilityChange`(창 `blur`에서는 유지하고 문서가 실제로 숨겨졌을 때만 주기 스캔 일시 중지)를 연결했습니다.
- **이벤트 기반 빠른 설정 및 상태바 연동**: 500ms `host.statusbar` 폴링을 `ctx.services.onDidChange('host.statusbar', ...)` 구독으로 대체하고, 연결 테스트·모델 조회 요청에 `ctx.lifecycle.signal`을 연결했으며, 설정 카드 수명에 맞춰 `ctx.secrets.onDidChange`를 구독하고 상태바·커맨드에 `getLabel`/`surfaces`/`update`를 적용했습니다(한국어 기본 UI 유지).

### 변경
- GitHub Actions CI의 형제 Extenra 호스트 SDK 핀을 Extenra v3.5.0 (`0556a16e9eb031efae58d7f94f58ba9d14c11389`)으로 갱신했습니다.

**전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.12...v3.3.0
