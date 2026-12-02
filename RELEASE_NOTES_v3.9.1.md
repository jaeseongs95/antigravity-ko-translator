## English

# v3.9.1 (2026-12-02)

## Highlights
Aligns `antigravity-ko-translator` with **[Extenra `v3.9.3`](https://github.com/jaeseongs95/extenra/releases/tag/v3.9.3)** (`AddonManifest.v3`), raising the minimum host requirement to `Extenra >= 3.9.3` for conversation-view DOM isolation during message history loading and streaming, pinning CI verification to Extenra `v3.9.3`, and adding Korean static UI localization for the conversation history loading indicator.

## Upgrading & Breaking Changes
- **Minimum Extenra Host Version Raised (`3.9.2` → `3.9.3`)**: Upgrade Extenra via `addon-host --upgrade` (and rebuild connected Remote Web bundles via `addon-host --build-remote`) before installing or updating to `v3.9.1`.

## What's Changed

### Added
- **Conversation History Loading Indicator Localization**: Added `Loading older messages...` / `Loading older messages…` (`이전 메시지 불러오는 중...`) entries to the workbench static UI dictionary.

### Changed
- **Extenra `v3.9.3` Host Compatibility**: Raised `compatibility.minHostVersion` in `addon-manifest.v3.json` and `host/cli.js` to `3.9.3`, and updated `README`, `SECURITY`, `SKILL.md`, and `docs/` to the `Extenra >= 3.9.3` baseline.
- **CI SDK Pinning**: Updated the sibling `jaeseongs95/extenra` checkout in `.github/workflows/ci.yml` to Extenra `v3.9.3` (`a384decebf5fa6c3890c82fde9a316a383b000ec`).

### Testing
- Verified `dist/renderer.js` and the generated Remote Web Userscript against Extenra `v3.9.3` `@extenra/sdk` static AST analysis (`0` violations), strict `minHostVersion` (`3.9.3`) enforcement, Desktop/Remote Web `createTestHost` parity, Extenra `v3.9.3` conversation-view exclusion guard behavior, and `Loading older messages...` UI localization.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.9.3` (`AddonManifest.v3`)
- **Full Changelog**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.9.0...v3.9.1

---

## 한국어

# v3.9.1 (2026-12-02)

## 핵심 변경사항
**[Extenra `v3.9.3`](https://github.com/jaeseongs95/extenra/releases/tag/v3.9.3)** (`AddonManifest.v3`) 릴리즈의 대화 이력 로딩·스트리밍 중 대화 뷰 DOM 격리 패치에 맞춰 최소 호스트 요구 버전을 `Extenra 3.9.3 이상`으로 상향하고, CI 검증 호스트 핀을 Extenra `v3.9.3`으로 갱신했으며, 과거 메시지 로딩 표시(`Loading older messages...`)의 한국어 정적 UI 사전을 보강했습니다.

## 업그레이드 및 호환성 변경
- **최소 Extenra 호스트 버전 상향 (`3.9.2` → `3.9.3`)**: `v3.9.1` 설치·업데이트 전에 `addon-host --upgrade`로 Extenra를 업그레이드하고, 원격 웹 사용 환경에서는 `addon-host --build-remote`로 호스트 번들을 다시 빌드해 주세요.

## 상세 변경 내역

### 추가
- **과거 메시지 로딩 표시 한글화**: 고정 UI 사전에 `Loading older messages...` / `Loading older messages…` (`이전 메시지 불러오는 중...`) 항목을 추가했습니다.

### 변경 사항
- **Extenra `v3.9.3` 호스트 호환성 기준 정렬**: `addon-manifest.v3.json` 및 `host/cli.js`의 최소 호스트 버전을 `3.9.3`으로 상향하고 `README`, `SECURITY`, `SKILL.md`, `docs/` 전반을 `Extenra 3.9.3 이상` 기준으로 동기화했습니다.
- **CI 호스트 SDK 핀 갱신**: `.github/workflows/ci.yml`의 형제 `jaeseongs95/extenra` 체크아웃 커밋을 Extenra `v3.9.3` (`a384decebf5fa6c3890c82fde9a316a383b000ec`)로 고정했습니다.

### 테스트
- Extenra `v3.9.3` `@extenra/sdk` 정적 AST 스캐너(`dist/renderer.js` 및 원격 웹 Userscript 위반 `0건`), `minHostVersion` (`3.9.3`) 검증, 데스크톱·원격 웹 `createTestHost` 패리티, Extenra `v3.9.3` 대화 뷰 제외 가드 동작 및 `Loading older messages...` UI 번역을 검증했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.9.3 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.9.0...v3.9.1
