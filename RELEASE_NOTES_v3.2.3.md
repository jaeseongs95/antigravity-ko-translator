# Antigravity Korean Thought & UI Translator v3.2.3 Release Notes

> **Language**: English | [한국어](#한국어)

## English

### Highlights
- **Fixed Public HTTPS Userscript Release Assets (`F2`)**:
  - Introduces `scripts/build-userscript.js` (`npm run build:userscript`) to build `ko-thought-translator.user.js` and `ko-thought-translator.meta.js` with `--grant-xhr` (`@grant GM_xmlhttpRequest`), all 10 declared `permissions.net.httpsHosts` via `@connect`, and automatic update metadata (`@updateURL` / `@downloadURL`) with `0` Acorn AST violations.
  - Adds an automated Userscript build & header contract test in `test/unit/v3-sdk-parity.test.js` so Userscript headers can never silently lose `GM_xmlhttpRequest`, `@connect`, or auto-update URLs again.
- **Complete Version Metadata Parity (`I-0043` / `F3`)**:
  - Fixes residual fallback version `'3.2.0'` in `src/adapters/antigravity/host-capability-adapter.js` and expands `test/unit/addon-manifest.test.js` to guard `package.json`, `package-lock.json`, `plugin.json`, `addon-manifest.v3.json`, `src/index.js`, `src/runtime/bootstrap.js`, `src/adapters/antigravity/host-capability-adapter.js`, `host/cli.js`, `scripts/build.js`, and `dist/renderer.js` banner parity.
- **0-Skip 2-OS Extenra SDK CI (`F6`) & Legacy Comment Cleanup (`F5`)**:
  - Updates `.github/workflows/ci.yml` to check out sibling `jaeseongs95/extenra` and enforces fail-closed `CI=true` execution across `ubuntu-latest` and `windows-latest` (**64/64 tests, 0 skipped**).
  - Cleans remaining legacy host comments in `src/index.js` and `src/adapters/antigravity/host-capability-adapter.js`.

---

## 한국어

### 주요 변경 사항
- **공개 HTTPS Userscript 릴리스 에셋 헤더 완전 복원 (`F2`)**:
  - `scripts/build-userscript.js`(`npm run build:userscript`)를 도입해 `--grant-xhr`(`@grant GM_xmlhttpRequest`), `addon-manifest.v3.json`의 10개 `permissions.net.httpsHosts` 전체(`@connect`), 자동 업데이트 메타데이터(`@updateURL`/`@downloadURL`)가 모두 포함된 `ko-thought-translator.user.js` + `.meta.js`를 생성(`astViolations: 0`)합니다.
  - `test/unit/v3-sdk-parity.test.js`에 Userscript 빌드·헤더 계약 자동 테스트를 추가해 향후 헤더 누락 재발을 차단했습니다.
- **전 계층 버전 메타데이터 정합성 완결 (`I-0043` / `F3`)**:
  - `src/adapters/antigravity/host-capability-adapter.js` 잔여 `'3.2.0'`을 해소하고 `test/unit/addon-manifest.test.js` 회귀 테스트 범위를 `host-capability-adapter.js`(소스+런타임 폴백)와 `scripts/build.js`까지 확대해 전 항목을 `3.2.3`으로 동기화했습니다.
- **0-Skip 2-OS Extenra SDK CI (`F6`) 및 잔여 주석 정리 (`F5`)**:
  - `.github/workflows/ci.yml`에서 형제 `jaeseongs95/extenra`를 체크아웃하고 `CI=true` 무스킵 Fail-Closed를 적용해 Ubuntu·Windows 양 OS에서 **64/64 전체 통과(스킵 0건)**를 달성했습니다.
  - `src/index.js` 및 `src/adapters/antigravity/host-capability-adapter.js`의 잔여 구 호스트 명칭 주석을 `Extenra v3.3.0+`·`AddonManifest.v3` 기준으로 정리했습니다.
