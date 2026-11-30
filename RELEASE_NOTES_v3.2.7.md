# Antigravity Korean Thought & UI Translator v3.2.7

## English

### Highlights
- **Zero-Exclusion SonarQube Compliance (`I-0050`)**:
  - Removed both active filter/exclusion directives from `sonar-project.properties` so SonarQube scans all declared source (`src,host,scripts`) and test (`test`) paths without any exclusion or inclusion filtering.
  - Removed all 4 residual lint-suppression comments (`src/adapters/translators/gm-fetch.js`, `src/index.js`) so the repository maintains **0 suppression directives** across all tracked source files.
  - Added an automated quality-gate invariant test in `test/unit/architecture-boundaries.test.js` enforcing zero SonarQube exclusion/inclusion/ignore properties and zero lint-suppression comments.
- **Legacy Comment Cleanup (`I-0046`)**:
  - Updated remaining legacy host comment references in `test/unit/v3-sdk-parity.test.js` and `src/index.js` to match the current Extenra `AddonManifest.v3` / `@extenra/sdk` contract.

### Verification
- **SonarQube** (with zero exclusions/inclusions): **Quality Gate PASSED**, **0 open issues** (`A/A/A`), **98.4% coverage**, **0.0% duplication**.
- **Unit & Parity Tests**: **114/114 PASS, 0 skipped** across Ubuntu and Windows CI (including real Extenra SDK Desktop/Remote Web & Chromium Blink/V8 tests).

---

## 한국어

### 주요 변경사항
- **SonarQube 무제외(Zero-Exclusion) 정책 준수 (`I-0050`)**:
  - `sonar-project.properties`에서 제외/필터 지시어 2건을 완전히 제거해 `src,host,scripts` 및 `test` 전체를 예외 없이 스캔하도록 정렬했습니다.
  - 소스 파일 내 잔여 린트 억제 주석 4건(`src/adapters/translators/gm-fetch.js`, `src/index.js`)을 모두 제거해 저장소 전역 억제 지시어 **0건**을 달성했습니다.
  - `test/unit/architecture-boundaries.test.js`에 SonarQube 제외/필터 키 및 린트 억제 주석 재유입을 차단하는 자동 회귀 테스트를 추가했습니다.
- **잔여 구 호스트 주석 정리 (`I-0046`)**:
  - `test/unit/v3-sdk-parity.test.js` 및 `src/index.js`의 잔여 구 호스트 명칭/버전 주석을 현재 Extenra `AddonManifest.v3` / `@extenra/sdk` 기준으로 통일했습니다.

### 검증 결과
- **SonarQube** (제외/필터 지시어 0건): **Quality Gate PASSED**, 미해결 이슈 **0건** (`A/A/A`), 커버리지 **98.4%**, 중복 **0.0%**.
- **단위·호환성 테스트**: Ubuntu 및 Windows 2-OS CI **114/114 PASS, 0 skipped** (실제 Extenra SDK 및 Chromium Blink/V8 검증 포함).
