## English

# v2.2.0 (2026-11-23)

This release introduces fast in-app translation engine switching via the Antigravity Statusbar and a centered Shadow DOM Quick Settings modal, while removing the legacy Sidecar settings pane.

## Highlights
- Added a live Statusbar button (`번역:구글` / `번역:LLM` / `번역:꺼짐`) with click-to-open Quick Settings and `Shift+click` instant engine toggling.
- Added a centered in-app Shadow DOM Quick Settings modal with endpoint validation, live Ollama connection testing, cache controls, and one-click corrupted-settings recovery.
- Completely removed the legacy Sidecar `AUX_PANE` settings panel.

## Upgrading & Breaking Changes
- **Compatibility**: Requires Addon Host `>= 2.2.0` (`settingsBridge.saveSettings()` support).
- **Removed**: The legacy Sidecar `AUX_PANE` settings panel has been removed in favor of the in-app Quick Settings modal.

## What's Changed

### Added
- Added Statusbar integration displaying the active translation engine with click to open Quick Settings and `Shift+click` to toggle between Google Translate and Local LLM.
- Added a centered in-app Shadow DOM Quick Settings modal built with safe DOM APIs (zero `innerHTML`) for engine selection, Local LLM configuration, live connection tests, translation toggles, retranslation, cache clearing, and corrupted-settings recovery.

### Removed
- Removed the legacy Sidecar `AUX_PANE` directory and manifest declaration.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux), Addon Host `>= 2.2.0`
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v2.1.1...v2.2.0`

---

## 한국어

# v2.2.0 (2026-11-23)

Antigravity 데스크톱 내부에서 상태바 버튼과 정중앙 Shadow DOM 빠른 설정 모달로 번역 엔진을 즉시 전환할 수 있도록 개편하고, 기존 Sidecar `AUX_PANE`을 완전히 제거한 릴리즈입니다.

## 핵심 변경사항
- 하단 상태바에 실시간 엔진 상태 버튼(`번역:구글` / `번역:LLM` / `번역:꺼짐`)을 추가해 클릭으로 설정 모달을 열고 `Shift+클릭`으로 즉시 엔진을 전환할 수 있습니다.
- 엔드포인트 검증, 실시간 로컬 LLM 연결 테스트, 캐시 관리 및 손상 설정 원클릭 복구를 지원하는 정중앙 Shadow DOM 빠른 설정 모달을 추가했습니다.
- 기존 Sidecar `AUX_PANE` 설정 패널을 완전히 제거했습니다.

## 업그레이드 안내 및 호환성 변경
- **호환성**: `settingsBridge.saveSettings()`를 지원하는 애드온 호스트 `2.2.0 이상`이 필요합니다.
- **제거 사항**: 기존 Sidecar `AUX_PANE` 설정 패널이 제거되고 인앱 빠른 설정 모달로 대체되었습니다.

## 상세 변경 내역

### 신규 기능
- 상태바 번역 엔진 표시 버튼 및 클릭(모달 열기) / `Shift+클릭`(구글 번역 ↔ 로컬 LLM 즉시 전환) 기능을 추가했습니다.
- 안전한 DOM API(`innerHTML` 미사용)로 구성된 인앱 Shadow DOM 빠른 설정 모달(엔진 선택, 로컬 LLM 설정·연결 테스트, 옵션 토글, 지금 다시 번역, 캐시 초기화, 손상 설정 복구)을 추가했습니다.

### 제거
- 기존 Sidecar `AUX_PANE` 파일과 `plugin.json`의 `sidecars` 선언을 제거했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux), 애드온 호스트 `2.2.0 이상`
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v2.1.1...v2.2.0`
