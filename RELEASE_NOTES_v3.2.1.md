## English

# v3.2.1 (2026-11-27)

This release removes hardcoded stale model presets from the Cloud API settings UI and filters vendor `/models` responses so only actively served text-translation models are displayed.

## Highlights
- Removed all hardcoded preset model lists from the Cloud API model dropdown; live models are loaded directly from each vendor's API.
- Tightened model filtering across Anthropic, OpenAI, Google Gemini, and OpenAI-compatible endpoints to exclude deprecated, retired, and non-text models.

## What's Changed

### Removed
- Removed hardcoded placeholder model presets from the Cloud API selector so only live-fetched models, the currently saved model for that provider, or manual custom entry (`직접 입력...`) are shown.

### Fixed
- Filtered live model lists across Anthropic, OpenAI, Google Gemini, and OpenAI-compatible endpoints to show only currently served text-translation models, excluding deprecated/retired entries, audio/image/embedding/specialized models, and duplicate dated snapshots.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.0...v3.2.1`

---

## 한국어

# v3.2.1 (2026-11-27)

외부 Cloud API 설정의 하드코딩 구버전 모델 프리셋을 제거하고, 각 벤더의 라이브 `/models` API에서 현재 서비스 중인 텍스트 번역용 모델만 표시하도록 개선한 릴리즈입니다.

## 핵심 변경사항
- 하드코딩된 구버전 모델 프리셋 목록을 완전히 제거하고, 각 제공자의 실제 API에서 라이브 모델 목록을 불러오도록 변경했습니다.
- Anthropic, OpenAI, Google Gemini 및 OpenAI 호환 엔드포인트에서 종료·지원 중단·비텍스트 모델을 제외하고 활성 채팅 모델만 표시합니다.

## 상세 변경 내역

### 제거
- 외부 Cloud API 선택 박스에서 하드코딩된 모델 목록을 제거해 라이브 조회 결과, 현재 저장된 동일 제공자 모델 또는 `직접 입력...` 옵션만 표시합니다.

### 버그 수정
- Anthropic, OpenAI, Google Gemini, OpenAI 호환 API 모델 목록에서 지원 중단·종료 모델, 음성/이미지/임베딩/특수 모델 및 중복 날짜 스냅샷을 필터링해 현재 서비스 중인 표준 텍스트 모델만 노출하도록 수정했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.0...v3.2.1`
