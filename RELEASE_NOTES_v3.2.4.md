## English

# v3.2.4 (2026-11-30)

This patch release fixes an HTTP 400 error when fetching the live model list from the Anthropic API.

## Highlights
- Fixed live Anthropic model discovery (`[불러오기]`) by sending the required `lifecycle[]=active` array query parameter.

## What's Changed

### Fixed
- Fixed an issue where fetching available Claude models failed with HTTP 400 because Anthropic's `/v1/models` endpoint requires the `lifecycle[]=active` array query parameter syntax.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.3...v3.2.4`

---

## 한국어

# v3.2.4 (2026-11-30)

Anthropic API에서 라이브 모델 목록을 불러올 때 발생하던 HTTP 400 오류를 수정한 패치 릴리즈입니다.

## 핵심 변경사항
- Anthropic 모델 목록 조회(`[불러오기]`) 시 공식 배열 쿼리 파라미터 `lifecycle[]=active`를 전송하도록 수정했습니다.

## 상세 변경 내역

### 버그 수정
- Anthropic `/v1/models` 엔드포인트 조회 시 배열 파라미터 형식(`lifecycle[]=active`) 불일치로 HTTP 400 오류가 발생하던 문제를 수정했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.3...v3.2.4`
