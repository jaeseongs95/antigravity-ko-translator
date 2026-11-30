## English

# v3.0.0 (2026-11-26)

This major release migrates the plugin to the `AddonManifest.v3` API-First contract for Desktop and Remote Web parity and redesigns the Quick Settings modal with accessible slide switches.

## Highlights
- Migrated to `AddonManifest.v3` (`addon-manifest.v3.json`) with declarative UI, storage, network, and DOM permissions across Desktop and Remote Web.
- Redesigned the Quick Settings modal by merging overlapping toggles into four clear accessible slide switches (`role="switch"`) aligned with host theme tokens.
- Published `AddonManifest.v3`-based public HTTPS modular Userscript assets (`ko-thought-translator.user.js` + `.meta.js`).

## Upgrading & Breaking Changes
- **Compatibility**: Requires `Extenra >= 3.0.0` (`AddonManifest.v3`) for full API-First host integration; backward compatibility with legacy v2 handles is retained during transition.
- **Settings UI**: The two previously overlapping UI localization toggles are consolidated into a single **영문 UI 한글화** slide switch.

## What's Changed

### Added
- Added `addon-manifest.v3.json` declaring explicit UI, storage, statusbar service, HTTPS/loopback network, and document-transform permissions for both `desktop` and `remote-web` surfaces.
- Added the `AddonContextV3` capability adapter supporting host status items, settings pages, commands, modal dialogs, style injection, managed network fetch, and lifecycle cleanup.
- Published deterministic `AddonManifest.v3` Userscript release assets for one-click Remote Web installation and automatic updates.

### Changed
- Consolidated overlapping checkboxes into four accessible native slide switches (`영문 UI 한글화`, `Thinking(추론 과정) 한국어 번역`, `Thinking 블록 표시`, and Local LLM remote HTTPS toggle) with host theme tokens and reduced-motion support.
- Prevented duplicate floating status bars during mixed host transitions and added automatic storage fallback when `settingsBridge` is not provided.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.0.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v2.4.0...v3.0.0`

---

## 한국어

# v3.0.0 (2026-11-26)

데스크톱과 원격 웹 양쪽을 통합 지원하는 `AddonManifest.v3` API-First 규격으로 공식 전환하고, 빠른 설정 팝업을 접근성 슬라이드 스위치 UI로 개편한 메이저 릴리즈입니다.

## 핵심 변경사항
- 데스크톱과 원격 웹을 단일 규격으로 지원하는 `AddonManifest.v3`(`addon-manifest.v3.json`) 선언형 권한 체계로 전환했습니다.
- 중복되던 설정 체크박스를 통합해 호스트 테마 토큰이 적용된 4개의 명확한 슬라이드 스위치(`role="switch"`)로 개편했습니다.
- `AddonManifest.v3` 기반의 공개 HTTPS 모듈형 Userscript(`ko-thought-translator.user.js` + `.meta.js`)를 배포합니다.

## 업그레이드 안내 및 호환성 변경
- **호환성**: `AddonManifest.v3` API-First 기능을 모두 사용하려면 `Extenra 3.0.0 이상`이 필요합니다(전환기 동안 기존 v2 호환 경로도 유지됩니다).
- **설정 UI 변경**: 의미가 겹치던 기존 두 개의 UI 번역 체크박스가 단일 **영문 UI 한글화** 슬라이드 스위치로 통합되었습니다.

## 상세 변경 내역

### 신규 기능
- 데스크톱(`desktop`)과 원격 웹(`remote-web`) 양 표면의 UI·스토리지·상태바·네트워크·DOM 권한을 명시한 `addon-manifest.v3.json`을 추가했습니다.
- 상태바 아이템, 통합 설정 페이지, 커맨드, 모달, 스타일 주입, 관리형 네트워크 및 생명주기 해제를 지원하는 `AddonContextV3` 어댑터를 도입했습니다.
- 원격 웹 1클릭 설치 및 자동 업데이트를 지원하는 `AddonManifest.v3` Userscript 릴리즈 에셋을 제공합니다.

### 개선 및 변경
- 빠른 설정 팝업의 모든 토글(`영문 UI 한글화`, `Thinking(추론 과정) 한국어 번역`, `Thinking 블록 표시`, 로컬 LLM 원격 HTTPS 허용)을 호스트 테마 토큰과 접근성 속성이 적용된 슬라이드 스위치로 통일했습니다.
- 전환기 중복 상태바 생성을 방지하고, `settingsBridge` 미제공 환경에서 호스트 스토리지 자동 폴백을 지원합니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.0.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v2.4.0...v3.0.0`
