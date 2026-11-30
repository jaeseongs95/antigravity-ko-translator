## English

# v2.1.0 (2026-11-23)

This release migrates the plugin to a renderer-only architecture backed by the host settings bridge, removing all main-process hooks and tightening runtime isolation. Users on earlier versions are advised to upgrade.

## Highlights
- Transitioned to a renderer-only `AddonManifest.v2` architecture with zero main-process hooks.
- Integrated host-managed settings snapshots (`settingsBridge`) with fail-closed behavior on missing or corrupted settings and resilience across local port rotations.
- Strengthened runtime isolation, host-ignored DOM protection, and custom provider input validation.

## Upgrading & Breaking Changes
- **Compatibility**: Requires Addon Host `>= 2.1.0` with `AddonManifest.v2` and `settingsBridge` support.
- **Removed**: Legacy v1 manifest and main-process hook entrypoints have been removed.

## What's Changed

### Security
- Confined `localStorage` strictly to translation text caching so security-sensitive settings are controlled solely by the host settings bridge.
- Stopped exposing mutable plugin globals on the shared renderer window when managed by the host.
- Strengthened custom provider configuration validation to reject credential headers and sensitive query parameters, and tightened local settings origin validation.
- Adopted host ignore checks across UI localization, trigger handling, and Thinking translation to protect host-owned UI regions.

### Changed
- Consumed read-only settings snapshots and live change subscriptions from the host settings bridge, failing closed when settings are missing or corrupted and persisting preferences across loopback port changes.

### Removed
- Removed legacy `addon-manifest.v1.json` and main-process hook artifacts.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux), Addon Host `>= 2.1.0`
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v1.2.39...v2.1.0`

---

## 한국어

# v2.1.0 (2026-11-23)

메인 프로세스 훅을 완전히 제거하고 호스트 설정 브리지 기반의 렌더러 전용 아키텍처로 전환하며 런타임 격리를 강화한 릴리즈입니다. 이전 버전 사용자에게 업그레이드를 권장합니다.

## 핵심 변경사항
- 메인 프로세스 훅이 전혀 없는 렌더러 전용 `AddonManifest.v2` 아키텍처로 전환했습니다.
- 호스트 관리 설정 브리지(`settingsBridge`)를 연동해 설정 누락·손상 시 안전 차단(Fail-Closed)하고 포트 변경 시에도 설정이 유지되도록 개선했습니다.
- 런타임 전역 격리, 호스트 UI 보호 및 사용자 정의 프로바이더 입력 검증을 강화했습니다.

## 업그레이드 안내 및 호환성 변경
- **호환성**: `AddonManifest.v2` 및 `settingsBridge`를 지원하는 애드온 호스트 `2.1.0 이상`이 필요합니다.
- **제거 사항**: 구 v1 매니페스트 및 메인 프로세스 훅 진입점이 제거되었습니다.

## 상세 변경 내역

### 보안 강화
- `localStorage` 사용 범위를 번역 캐시 전용으로 제한해 모든 주요 설정이 호스트 설정 브리지에서만 제어되도록 격리했습니다.
- 호스트 관리 환경에서 공유 렌더러 전역 객체에 변경 가능한 플러그인 핸들을 노출하지 않도록 차단했습니다.
- 사용자 정의 프로바이더 설정의 자격증명 헤더·민감 쿼리 파라미터 차단과 로컬 설정 요청 오리진 검증을 강화했습니다.
- 호스트 무시 영역 판별 인터페이스를 UI·트리거·Thinking 번역 경로 전반에 연동해 호스트 소유 영역을 보호했습니다.

### 개선 및 변경
- 호스트 설정 브리지의 읽기 전용 스냅샷 및 실시간 변경 구독을 적용해 설정 누락·손상 시 외부 요청 없이 안전 차단하고 로컬 포트 회전 시에도 설정을 유지합니다.

### 제거
- 구 `addon-manifest.v1.json` 및 메인 프로세스 훅 산출물을 제거했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux), 애드온 호스트 `2.1.0 이상`
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v1.2.39...v2.1.0`
