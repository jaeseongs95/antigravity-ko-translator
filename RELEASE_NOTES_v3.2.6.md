# Antigravity Korean Thought & UI Translator v3.2.6 Release Notes

> **Language**: English | [한국어](#한국어)

## English

### Code Quality & Security Hardening (`I-0049`)
- **SonarQube 0 Issues (108 → 0) & Triple-A Ratings**:
  - **Security (`D` → `A`, 0 Vulnerabilities, 0 Hotspots)**: Removed `node:vm` `new vm.Script(...)` syntax check in `scripts/build.js` in favor of `esbuild.transformSync(..., { loader: 'js', target: 'es2020' })` (`S1523`, `S1848`).
  - **Reliability (`D` → `A`, 0 Bugs)**:
    - `src/core/translation-service.js`: Added explicit `localeCompare` comparator on cache key sort (`S2871`) and explicit rejection/catch handling on queue drain Promises (`S9383`).
    - `src/adapters/antigravity/host-capability-adapter.js`: Replaced Promise truthiness check with explicit boolean `hasAbortSignal` (`S6544`).
    - `src/runtime/observer-scheduler.js`: Added `.catch(reportError)` + `void` to coalesced scan microtask Promise (`S9383`).
    - `src/adapters/antigravity/trigger-controller.js`: Replaced bitwise `&` flag test inside `if` condition with power-of-2 arithmetic mask check (`S1529`).
  - **Maintainability (`A`, 101 → 0 Code Smells)**:
    - Replaced all 99 super-linear `S8786` regular expressions across `workbench-ui.js`, `text-tokenizer.js`, `endpoint-validator.js`, `cloud-api.js`, `local-llm.js`, `quick-settings-ui.js`, `host-capability-adapter.js`, `ui-localizer.js`, `host/config-store.js`, and `scripts/build-userscript.js` with `O(n)` string/bounded helpers.
    - Updated `parseInt(..., 10)` → `Number.parseInt(..., 10)` in `dom-tokenizer.js` and `text-tokenizer.js` (`S7773`).
  - **Coverage & Tooling**:
    - Added `sonar-project.properties` (`sonar.verbose=false`, `sonar.log.level=INFO`), `.gitignore` (`coverage/`, `.scannerwork/`), and `npm run test:coverage` / `npm run sonar` scripts.
    - Added 4 dedicated coverage suites (`coverage-core-and-translators.test.js`, `coverage-host-and-scripts.test.js`, `coverage-antigravity-adapters.test.js`, `coverage-runtime-and-ui.test.js`) plus expanded `dictionaries-and-ui.test.js` (**113/113 tests passing, 0 skipped; 98.2% overall coverage [99.6% line / 94.5% branch / 99.7% new], 0.0% duplication, Quality Gate PASSED**).

---

## 한국어

### 코드 품질 및 보안 강화 (`I-0049`)
- **SonarQube 정적 분석 108건 → 0건 전량 해소 (A/A/A · Quality Gate PASSED)**:
  - **보안 (`D` → `A`, Vulnerability 0건 · Security Hotspots 0건)**: `scripts/build.js`의 `node:vm` `new vm.Script(...)` 구문 검사를 `esbuild.transformSync`로 교체 (`S1523`, `S1848`).
  - **신뢰성 (`D` → `A`, Bug 0건)**:
    - `src/core/translation-service.js`: `localeCompare` 정렬 비교 함수 지정 (`S2871`) 및 큐 처리 Promise 예외 처리 보강 (`S9383`).
    - `src/adapters/antigravity/host-capability-adapter.js`: 조건문 내 Promise 직접 평가를 명시적 boolean `hasAbortSignal`로 분리 (`S6544`).
    - `src/runtime/observer-scheduler.js`: 마이크로태스크 Promise에 `.catch(reportError)` 및 `void` 명시 (`S9383`).
    - `src/adapters/antigravity/trigger-controller.js`: `if` 조건문 내 비트 `&` 연산을 안전한 2의 거듭제곱 마스크 판별식으로 교체 (`S1529`).
  - **유지보수성 (`A`, Code Smell 101건 → 0건)**:
    - `workbench-ui.js`, `text-tokenizer.js`, `endpoint-validator.js`, `cloud-api.js`, `local-llm.js`, `quick-settings-ui.js`, `host-capability-adapter.js`, `ui-localizer.js`, `host/config-store.js`, `scripts/build-userscript.js`의 ReDoS 위험 정규식(`S8786`) 99건을 모두 선형 `O(n)` 문자열·유계 헬퍼로 전환.
    - `dom-tokenizer.js`, `text-tokenizer.js`의 `parseInt` 2건을 `Number.parseInt`로 통일 (`S7773`).
  - **커버리지 및 정적 분석 구성**:
    - `sonar-project.properties`(`sonar.verbose=false`, `sonar.log.level=INFO`), `.gitignore`(`coverage/`, `.scannerwork/`), `package.json`(`test:coverage`, `sonar`) 추가.
    - 4개 영역 집중 커버리지 테스트 스위트(`coverage-core-and-translators`, `coverage-host-and-scripts`, `coverage-antigravity-adapters`, `coverage-runtime-and-ui`) 및 `dictionaries-and-ui.test.js` 보강 (**113/113 PASS, 0 skipped; 전체 Coverage 98.2%[라인 99.6% / 분기 94.5% / 신규 99.7%], Duplication 0.0%, Quality Gate PASSED**).
