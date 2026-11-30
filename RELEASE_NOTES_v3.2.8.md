# Antigravity Korean Thought & UI Translator v3.2.8

## English

### Highlights (`I-0051` Rule 7 Test Suitability Remediation)
- **Blocking Remediation (7/7)**:
  1. **`observer-scheduler` MutationObserver Guards**: Isolated ignored targets, `__koAppliedText` infinite-loop guards, disabled mode, and post-`stop()` `fullScanTimer` execution into dedicated assertions verifying exact scan counts (`0` vs `+2`).
  2. **`thinking-translator` Abort Invariants**: Added behavioral assertions across all 4 abort scenarios (paragraph supersede, UL mid-flight abort, plain-text mid-flight abort, synchronous mid-batch abort) verifying zero stale DOM writes, skipped subsequent slots, and preserved `__agyLastSnapshot`.
  3. **Eliminated Tautologies & Verified Post-Dispose / Fallback Invariants**: Replaced `disposed = true; assert.equal(disposed, true)` with real `isDisposed()` async/debounce rejection assertions; verified `trigger-controller` post-dispose immutability & idempotent `detachListeners()`; verified invalid `extraExcludedSelector` preserves base exclusions while translating normal targets.
  4. **`DisposableRegistry` Real `registerEvent` & Function-Target Hooks**: Verified real event dispatch before dispose, `removeEventListener` argument parity + non-delivery after dispose, idempotent `off()`, and all 5 function-target hook lifecycles.
  5. **`host-capability-adapter`, `bootstrap`, & `quick-settings-ui` Behavioral Guards**: Verified storage key isolation before valid updates, post-dispose `onChangeCb`/`scanAll()` blocking, live setting toggles, and settings page portal closing behavior.
  6. **Real DOM CSS Selector Testing in `dictionaries-and-ui.test.js`**: Replaced `targetDoc: null` and substring `closest()` mocks with real `happy-dom` CSS selector matching, non-matching control classes (`.code-block-unrelated`), and end-to-end `localizeStaticUiInRoot` assertions.
  7. **CI Fail-Closed Chromium E2E Guard**: Enforced `process.env.CI === 'true'` fail-closed behavior in `test/unit/desktop-dom-chromium.test.js` so missing Chromium in CI fails instead of silently skipping.
- **Non-Blocking Remediation (4/4)**:
  - Made `withIsolatedHomeEnv` Promise-aware so `async` callbacks stay isolated until settlement.
  - Updated `docs/TEST_CASES.md` to all **19 suites / 115 tests**; cleaned deleted `host/main-hook.js` label and expanded `architecture-boundaries.test.js` suppression scanning to include `test/`.
  - Added CLI & re-export unit tests for `scripts/ensure_ko_thought_patch.js`.
  - Replaced source regex greps in `test/unit/addon-manifest.test.js` with real runtime fallback-version execution checks for `bootstrap.js`, `host-capability-adapter.js`, `host/cli.js`, and `scripts/build.js`.

### Verification
- **Unit & Parity Tests**: **115/115 PASS, 0 skipped** across Ubuntu and Windows CI.
- **Mutation Spot-Checks**: **5/5 killed** (`registerEvent -> noop`, `observer-scheduler` loop & `stop()` guards, `thinking-translator` abort guards, Chromium `CI=true` fail-closed).
- **SonarQube** (zero exclusions/inclusions): **Quality Gate PASSED**, **0 open issues** (`A/A/A`), **98.5% coverage** (`99.8%` line / `94.9%` branch / `100.0%` new), **0.0% duplication**.

---

## 한국어

### 주요 변경사항 (`I-0051` Rule 7 테스트 목적 적합성 시정)
- **Blocking 7건 전량 해소**:
  1. **`observer-scheduler` MutationObserver 가드 격리 검증**: 무시 대상·`__koAppliedText` 무한루프 방지·비활성·`stop()` 이후 `fullScanTimer` 차단 가드를 트리거 배치와 분리해 스캔 횟수(`0` vs `+2`)로 검증했습니다.
  2. **`thinking-translator` 4개 abort 불변조건 단언**: 문단 교체·UL 중단·평문 중단·동기 mid-batch 중단 시나리오 전체에서 중단된 번역 DOM 미반영·후속 슬롯 미호출·`__agyLastSnapshot` 미갱신을 단언했습니다.
  3. **동어반복 제거 및 `dispose()`/폴백 검증**: `disposed = true; assert.equal(disposed, true)` 2건을 실제 `isDisposed()` 비동기·디바운스 차단 검증으로 교체하고, `trigger-controller` `dispose()` 후 상태 불변 및 잘못된 `extraExcludedSelector` 폴백 시 기본 제외 셀렉터 유지를 검증했습니다.
  4. **`DisposableRegistry` `registerEvent` 및 함수 타겟 5종 훅 검증**: 실제 이벤트 수신·`disposeAll` 후 `removeEventListener` 호출/미수신·`off()` 멱등성·함수 타겟 5종 훅 등록/복원을 단언했습니다.
  5. **`host-capability-adapter`·`bootstrap`·`quick-settings-ui` 격리/폐기 검증**: 타 스토리지 키 격리, `dispose()` 이후 `onChangeCb`/`scanAll()` 차단, 설정 토글 DOM 반영, 설정 페이지 포탈 닫힘을 단언했습니다.
  6. **`dictionaries-and-ui.test.js` 실제 DOM·CSS 엔진 검증**: `targetDoc: null` 및 부분문자열 `closest()` 가짜 목을 실제 `happy-dom` CSS 셀렉터 매칭·대조군(`.code-block-unrelated`)·`localizeStaticUiInRoot` 실행 검증으로 교체했습니다.
  7. **Chromium E2E CI Fail-Closed 가드**: `test/unit/desktop-dom-chromium.test.js`에 `process.env.CI === 'true'` fail-closed 가드를 추가해 CI에서 Chrome 부재 시 무음 스킵 대신 명시적 실패하도록 강화했습니다.
- **Non-blocking 4건 전량 해소**:
  - `withIsolatedHomeEnv`가 `async`/Promise 콜백 종료 후 환경변수를 복원하도록 수정했습니다.
  - `docs/TEST_CASES.md`를 실제 **19개 스위트 / 115개 테스트**로 현행화하고, `architecture-boundaries.test.js`의 삭제된 `host/main-hook.js` 표기 정리 및 `test/` 디렉터리 억제 마커 전수 스캔을 추가했습니다.
  - `scripts/ensure_ko_thought_patch.js` 재수출 및 CLI 실행(`--status`/오류 종료) 테스트를 추가했습니다.
  - `test/unit/addon-manifest.test.js`의 소스 정규식 그렙을 `bootstrap.js`·`host-capability-adapter.js`·`host/cli.js`·`scripts/build.js` 실제 런타임 폴백 실행 검증으로 교체했습니다.

### 검증 결과
- **단위·호환성 테스트**: Ubuntu·Windows 2-OS CI **115/115 PASS, 0 skipped**.
- **돌연변이 스팟체크**: **5/5 KILLED** (`registerEvent` 무력화, `observer-scheduler` 무한루프/`stop()` 가드 삭제, `thinking-translator` abort 가드 삭제, Chromium `CI=true` Chrome 부재).
- **SonarQube** (제외/필터 지시어 0건): **Quality Gate PASSED**, 미해결 이슈 **0건** (`A/A/A`), 커버리지 **98.5%** (라인 `99.8%` / 분기 `94.9%` / 신규 `100.0%`), 중복 **0.0%**.
