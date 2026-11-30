## English

# v3.2.2 (2026-11-30)

This maintenance release synchronizes version metadata across the repository, refreshes documentation for `AddonManifest.v3` and Cloud API support, removes unused legacy v2 manifest artifacts, and aligns CI branch triggers.

## Highlights
- Synchronized package, manifest, runtime, CLI, and bundle version metadata with automated drift checks.
- Refreshed English/Korean documentation, architecture guides, test matrices, and plugin skill instructions for `Extenra >= 3.3.0` and Cloud API translation.
- Removed the unused legacy `addon-manifest.v2.json` manifest and expanded automated CI coverage across development and release branches.

## What's Changed

### Changed
- Synchronized version metadata across package definitions, manifests, runtime entrypoints, CLI commands, and generated bundle banners, backed by an automated regression check.
- Updated `README.md`, `README.ko.md`, architecture docs, test matrices, and skill documentation to reflect `AddonManifest.v3`, Cloud API + `ctx.secrets`, and active-only live model listing.
- Expanded CI workflow branch triggers to run cross-platform Ubuntu and Windows test suites on all feature, fix, and release branches.

### Removed
- Removed the unreferenced legacy `addon-manifest.v2.json` file and outdated v2 host references.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.1...v3.2.2`

---

## 한국어

# v3.2.2 (2026-11-30)

저장소 전반의 버전 메타데이터 정합성을 통일하고, `AddonManifest.v3` 및 외부 Cloud API 기준에 맞춰 문서와 스킬을 최신화하며, 미사용 레거시 v2 매니페스트를 정리한 정비 릴리즈입니다.

## 핵심 변경사항
- 패키지, 매니페스트, 런타임, CLI, 빌드 번들의 버전 메타데이터를 단일 버전으로 통일하고 자동 불일치 검증을 추가했습니다.
- 영문/한글 README, 아키텍처 문서, 테스트 매트릭스 및 플러그인 스킬 문서를 `Extenra 3.3.0 이상` 및 외부 Cloud API 기준으로 최신화했습니다.
- 참조되지 않는 레거시 `addon-manifest.v2.json`을 제거하고 개발·수정·릴리즈 브랜치 전반에서 2-OS CI가 실행되도록 정렬했습니다.

## 상세 변경 내역

### 개선 및 변경
- 패키지, 매니페스트, 런타임, CLI 및 빌드 번들 배너의 버전을 일괄 동기화하고 자동 회귀 테스트를 추가했습니다.
- `README.md`, `README.ko.md`, 아키텍처 문서, 테스트 매트릭스 및 스킬 가이드를 `AddonManifest.v3`, Cloud API + `ctx.secrets`, 라이브 활성 모델 조회 기준으로 갱신했습니다.
- CI 워크플로 트리거를 기능·수정·릴리즈 브랜치 전체로 확장해 Ubuntu·Windows 테스트가 자동 실행되도록 개선했습니다.

### 제거
- 사용되지 않는 레거시 `addon-manifest.v2.json` 파일과 구 v2 호스트 주석을 제거했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.1...v3.2.2`
