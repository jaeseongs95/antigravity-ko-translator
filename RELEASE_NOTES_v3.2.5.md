## English

# v3.2.5 (2026-11-30)

This release resolves HTTP 400 errors on Anthropic Claude 5+ models where `temperature` is deprecated, expands token headroom for adaptive-thinking models, and improves Gemini response filtering.

## Highlights
- Removed the deprecated `temperature` parameter from Anthropic Messages API requests (and OpenAI-compatible `claude-*` requests), restoring compatibility with frontier Claude models.
- Increased completion token budgets for thinking-capable cloud models and filtered internal Gemini thought segments from translated output.
- Added an automatic retry fallback with per-model caching whenever any cloud endpoint rejects `temperature` with HTTP 400.

## What's Changed

### Changed
- Raised output token headroom for thinking-capable cloud models (`512` for connection probes, `2048` for translations) so adaptive thinking does not truncate translated Korean output.
- Filtered internal reasoning segments from Gemini responses so only final translated text is rendered.

### Fixed
- Fixed HTTP 400 (`temperature` deprecated) errors when translating or testing connections with Anthropic Claude 5+ / Opus 4.7+ models directly or via OpenAI-compatible gateways.
- Added automatic single-retry omission of `temperature` (cached per endpoint and model) if a cloud provider rejects the parameter with HTTP 400.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.4...v3.2.5`

---

## 한국어

# v3.2.5 (2026-11-30)

Anthropic Claude 5+ 최신 모델의 `temperature` 파라미터 폐지로 인한 HTTP 400 오류를 해결하고, Adaptive Thinking 모델의 출력 여유 토큰 및 Gemini 응답 필터링을 개선한 릴리즈입니다.

## 핵심 변경사항
- Anthropic Messages API 및 OpenAI 호환 경로의 `claude-*` 모델 요청에서 폐지된 `temperature` 파라미터를 제거해 최신 Claude 모델 호환성을 복구했습니다.
- 추론(Thinking) 지원 클라우드 모델의 출력 토큰 여유를 확대하고, Gemini 내부 사고 블록이 번역 결과에 섞이지 않도록 필터링했습니다.
- 향후 다른 제공자·모델이 `temperature` 파라미터를 HTTP 400으로 거부할 경우 자동으로 제외하고 재시도(모델별 캐싱)하는 폴백을 추가했습니다.

## 상세 변경 내역

### 개선 및 변경
- 추론 지원 클라우드 모델의 출력 토큰 한도를 연결 테스트 `512`, 번역 `2048`로 상향해 Adaptive Thinking이 최종 한국어 번역을 잘라내지 않도록 개선했습니다.
- Gemini 응답에서 내부 사고 파트를 제외해 최종 번역 텍스트만 표시하도록 보강했습니다.

### 버그 수정
- Anthropic Claude 5+ / Opus 4.7+ 모델을 직접 또는 OpenAI 호환 게이트웨이로 호출할 때 발생하던 `temperature` 폐지 HTTP 400 오류를 수정했습니다.
- 제공자가 `temperature` 파라미터를 HTTP 400으로 거부할 때 파라미터를 제외하고 1회 자동 재시도하도록 수정했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.4...v3.2.5`
