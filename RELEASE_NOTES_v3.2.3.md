## English

# v3.2.3 (2026-11-30)

This release restores complete Userscript metadata headers for Remote Web distribution, completes version-metadata parity across all runtime modules, and enables full cross-platform Extenra SDK verification in CI.

## Highlights
- Added a reproducible Userscript build command (`npm run build:userscript`) that emits `@grant GM_xmlhttpRequest`, all 10 manifest `@connect` hosts, and automatic update URLs (`@updateURL` / `@downloadURL`).
- Synchronized residual runtime fallback version metadata and expanded automated version-parity tests across package, manifest, CLI, runtime, and bundle outputs.
- Enabled zero-skip Extenra SDK parity verification across Ubuntu and Windows CI.

## What's Changed

### Added
- Added `npm run build:userscript` to generate deterministic `ko-thought-translator.user.js` and `ko-thought-translator.meta.js` release assets with full `@grant`, `@connect`, and auto-update headers, verified by an automated contract test.

### Changed
- Enabled sibling Extenra SDK checkout in CI so Desktop and Remote Web parity tests run with zero skipped tests on both Ubuntu and Windows.
- Updated remaining legacy host naming comments to match `Extenra v3.3.0+` and `AddonManifest.v3`.

### Fixed
- Fixed a residual fallback version string in the host capability adapter so all package, manifest, CLI, runtime, and bundle version identifiers report `3.2.3` consistently.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.2...v3.2.3`

---

## 한국어

# v3.2.3 (2026-11-30)

원격 웹 배포용 Userscript 메타데이터 헤더를 완전히 복원하고, 전 계층 버전 메타데이터 정합성과 2-OS Extenra SDK 무스킵 CI 검증을 확립한 릴리즈입니다.

## 핵심 변경사항
- 재현 가능한 Userscript 빌드 명령(`npm run build:userscript`)을 추가해 `@grant GM_xmlhttpRequest`, 매니페스트 10개 `@connect` 호스트 전체, 자동 업데이트 URL(`@updateURL`/`@downloadURL`)이 빠짐없이 포함되도록 보장합니다.
- 호스트 어댑터의 잔여 폴백 버전 표기를 수정하고 패키지·매니페스트·CLI·런타임·번들 전반의 버전 일치 검증을 확장했습니다.
- Ubuntu 및 Windows CI에서 실제 Extenra SDK 호환성 테스트가 스킵 없이 실행되도록 정비했습니다.

## 상세 변경 내역

### 신규 기능
- `@grant`, `@connect` 및 자동 업데이트 메타데이터가 모두 포함된 결정적 `ko-thought-translator.user.js` 및 `.meta.js`를 생성하는 `npm run build:userscript` 명령과 자동 헤더 계약 테스트를 추가했습니다.

### 개선 및 변경
- CI 파이프라인에서 Extenra SDK를 함께 체크아웃해 Ubuntu·Windows 양 OS에서 데스크톱 및 원격 웹 패리티 테스트를 스킵 0건으로 실행합니다.
- 남아 있던 구 호스트 명칭 주석을 `Extenra v3.3.0+` 및 `AddonManifest.v3` 기준으로 정리했습니다.

### 버그 수정
- 호스트 기능 어댑터에 남아 있던 이전 폴백 버전 표기를 `3.2.3`으로 통일했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.2...v3.2.3`
