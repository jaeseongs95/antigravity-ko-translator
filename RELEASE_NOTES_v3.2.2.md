# Antigravity Korean Thought & UI Translator v3.2.2 Release Notes

> **Language**: English | [한국어](#한국어)

## English

### Maintenance & Consistency Fixes
- **Runtime, CLI & Manifest Version Parity (`I-0043`)**:
  - Synchronized version metadata across `package.json`, `package-lock.json`, `plugin.json`, `addon-manifest.v3.json`, `src/index.js` (`PLUGIN_VERSION`), `src/runtime/bootstrap.js`, `src/adapters/antigravity/host-capability-adapter.js`, `host/cli.js`, `scripts/build.js`, and the generated `dist/renderer.js` banner to `3.2.2`.
  - Added an automated regression test in `test/unit/addon-manifest.test.js` that fails CI if any package, manifest, runtime, capability adapter, CLI, build script, or built bundle version drifts.
- **Reproducible Userscript Builder & Header Parity (`F2`)**:
  - Added `scripts/build-userscript.js` (`npm run build:userscript`) to pass `--grant-xhr`, all 10 declared `permissions.net.httpsHosts` via `--connect`, and `--update-base-url` (`@updateURL` / `@downloadURL`) to Extenra's `--build-addon-userscript`, guarded by an automated test in `test/unit/v3-sdk-parity.test.js` (`0` AST violations).
- **Documentation, Skill & Legacy Residue Cleanup (`I-0044`, `I-0046`)**:
  - Updated `README.md`, `README.ko.md`, `docs/ARCHITECTURE.md`, `docs/TEST_CASES.md`, and `skills/ko-thought-translator/SKILL.md` to reflect `AddonManifest.v3`, Extenra `>= v3.3.0`, external Cloud API (`cloud-api`) + `ctx.secrets`, live vendor `/models` active-only filtering, and all 15 test suites.
  - Removed the unreferenced legacy `addon-manifest.v2.json` (enforced by `test/unit/architecture-boundaries.test.js`) and updated outdated `AddonManifest.v2` / legacy host header comments in `host/*` and `src/*`.
- **Git Flow & 0-Skip 2-OS CI Alignment (`I-0045`, `F6`)**:
  - Expanded `.github/workflows/ci.yml` `push.branches` to `[main, develop, 'feature/**', 'fix/**', 'release/**']` and checked out sibling `jaeseongs95/extenra` so every real Extenra SDK & Userscript test runs with **0 skipped** on both `ubuntu-latest` and `windows-latest`.

---

## 한국어

### 정비 및 정합성 수정
- **런타임·CLI·매니페스트 버전 정합성 통일 및 자동 회귀 테스트 추가 (`I-0043`)**:
  - `package.json`, `package-lock.json`, `plugin.json`, `addon-manifest.v3.json`, `src/index.js`(`PLUGIN_VERSION`), `src/runtime/bootstrap.js`, `src/adapters/antigravity/host-capability-adapter.js`, `host/cli.js`, `scripts/build.js`, 빌드 번들 `dist/renderer.js` 배너를 `3.2.2` 단일 버전으로 동기화했습니다.
  - `test/unit/addon-manifest.test.js`에 버전 불일치 방지 자동 회귀 테스트를 추가해 향후 버전 드리프트 재발을 차단했습니다.
- **재현 가능한 Userscript 빌더 및 헤더 계약 검증 추가 (`F2`)**:
  - `scripts/build-userscript.js`(`npm run build:userscript`)를 추가해 `addon-manifest.v3.json`의 10개 `permissions.net.httpsHosts` 전체(`--connect`), `--grant-xhr`(`@grant GM_xmlhttpRequest`), `--update-base-url`(`@updateURL`/`@downloadURL`)을 빠짐없이 주입하고 `test/unit/v3-sdk-parity.test.js`에서 자동 검증(`astViolations: 0`)합니다.
- **핵심 문서·스킬 전면 최신화 및 레거시 v2 잔존물 정리 (`I-0044`, `I-0046`)**:
  - `README.md`, `README.ko.md`, `docs/ARCHITECTURE.md`, `docs/TEST_CASES.md`, `skills/ko-thought-translator/SKILL.md`를 `AddonManifest.v3`, Extenra `>= v3.3.0`, `cloud-api` + `ctx.secrets`, 라이브 `/models` 활성 모델 필터링, 전체 15개 테스트 스위트 기준으로 최신화했습니다.
  - 미참조 레거시 `addon-manifest.v2.json`을 제거(`test/unit/architecture-boundaries.test.js`에 검증 추가)하고 `host/*`·`src/*` 상단의 구 `AddonManifest.v2`·구 호스트 명칭 주석을 정리했습니다.
- **Git Flow 브랜치 및 0-Skip 2-OS CI 정렬 (`I-0045`, `F6`)**:
  - `.github/workflows/ci.yml`의 `push.branches`에 `'fix/**'`, `'release/**'`를 추가하고 형제 저장소 `jaeseongs95/extenra`를 체크아웃해 Ubuntu·Windows 2-OS CI에서 실제 Extenra SDK·Userscript 테스트까지 스킵 0건으로 실행되도록 보강했습니다.
