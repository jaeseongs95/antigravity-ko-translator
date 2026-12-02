## English

# v3.9.0 (2026-12-02)

## Highlights
Aligns `antigravity-ko-translator` with **[Extenra `v3.9.2`](https://github.com/jaeseongs95/extenra/releases/tag/v3.9.2)** (`AddonManifest.v3`), raising the minimum host baseline to `Extenra >= 3.9.2`, pinning CI verification to Extenra `v3.9.2`, strengthening release path confinement parity, and verifying both Desktop and Remote Web bundles against the updated `@extenra/sdk` static analyzer and test host.

## Upgrading & Breaking Changes
- **Minimum Extenra Host Version Raised (`3.9.0` → `3.9.2`)**: Upgrade Extenra via `addon-host --upgrade` (and rebuild connected Remote Web bundles via `addon-host --build-remote`) before installing or updating to `v3.9.0`.

## What's Changed

### Changed
- **Extenra `v3.9.2` Host Compatibility**: Raised `compatibility.minHostVersion` in `addon-manifest.v3.json` and `host/cli.js` to `3.9.2`, and updated `README`, `SECURITY`, `SKILL.md`, and `docs/` to the `3.9.x` / `Extenra >= 3.9.2` baseline.
- **CI SDK Pinning**: Updated the sibling `jaeseongs95/extenra` checkout in `.github/workflows/ci.yml` to Extenra `v3.9.2` (`d9be4c85181cdb2ca4bc0aa72efd04e6835b6098`).

### Security
- **Path Normalization Parity**: Aligned local release packaging path validation with Extenra `v3.9.2` Win32 normalized network-share checks.

### Testing
- Verified `dist/renderer.js` and the generated Remote Web Userscript against the updated Extenra `v3.9.2` `@extenra/sdk` static AST analyzer (`0` violations) and `createTestHost({ initialPortAllocations })` frozen port-result and Remote Web port-listing parity across Desktop and Remote Web.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.9.2` (`AddonManifest.v3`)
- **Full Changelog**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.8.0...v3.9.0

---

## 한국어

# v3.9.0 (2026-12-02)

## 핵심 변경사항
**[Extenra `v3.9.2`](https://github.com/jaeseongs95/extenra/releases/tag/v3.9.2)** (`AddonManifest.v3`) 릴리즈에 맞춰 최소 호스트 요구 버전을 `Extenra 3.9.2 이상`으로 상향하고, CI 검증 호스트 핀을 Extenra `v3.9.2`로 갱신했으며, 패키징 경로 검증 정합성과 강화된 `@extenra/sdk` 정적 스캐너 및 데스크톱·원격 웹 포트 조회 패리티를 검증했습니다.

## 업그레이드 및 호환성 변경
- **최소 Extenra 호스트 버전 상향 (`3.9.0` → `3.9.2`)**: `v3.9.0` 설치·업데이트 전에 `addon-host --upgrade`로 Extenra를 업그레이드하고, 원격 웹 사용 환경에서는 `addon-host --build-remote`로 호스트 번들을 다시 빌드해 주세요.

## 상세 변경 내역

### 변경 사항
- **Extenra `v3.9.2` 호스트 호환성 기준 정렬**: `addon-manifest.v3.json` 및 `host/cli.js`의 최소 호스트 버전을 `3.9.2`로 상향하고 `README`, `SECURITY`, `SKILL.md`, `docs/` 전반을 `3.9.x` / `Extenra 3.9.2 이상` 기준으로 동기화했습니다.
- **CI 호스트 SDK 핀 갱신**: `.github/workflows/ci.yml`의 형제 `jaeseongs95/extenra` 체크아웃 커밋을 Extenra `v3.9.2` (`d9be4c85181cdb2ca4bc0aa72efd04e6835b6098`)로 고정했습니다.

### 보안 강화
- **경로 정규화 검증 정합성 강화**: 릴리즈 패키징 로컬 경로 검증에 Extenra `v3.9.2` 기준의 Win32 정규화 네트워크 공유 경로 차단을 동기화했습니다.

### 테스트
- 강화된 Extenra `v3.9.2` `@extenra/sdk` 정적 AST 스캐너(`dist/renderer.js` 및 원격 웹 Userscript 위반 `0건`)와 `createTestHost({ initialPortAllocations })` 기반 데스크톱·원격 웹 동결 포트 결과 및 포트 목록 조회 패리티를 검증했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.9.2 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.8.0...v3.9.0
