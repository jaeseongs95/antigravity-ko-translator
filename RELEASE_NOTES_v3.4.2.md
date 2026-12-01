## English

# v3.4.2 (2026-12-01)

## Highlights
Hardens single-pass URL normalization across the Userscript fetch fallback path and aligns `SECURITY.md`, `SECURITY.ko.md`, and skill documentation with the active `3.4.x` release line (`Extenra >= 3.7.0`).

## What's Changed

### Security
- Enforced single-pass normalized URL strings on the non-HTTPS Userscript fetch fallback path so all transport paths consume the same validated URL string.

### Documentation
- Updated `SECURITY.md` and `SECURITY.ko.md` supported version tables and scope to the active `3.4.x` line (`Extenra >= 3.7.0`).
- Updated `skills/ko-thought-translator/SKILL.md` to match the current release metadata, `Extenra >= 3.7.0` requirement, and trusted auto-update workflow.

### Testing
- Expanded automated unit tests to verify single-pass URL normalization on the Userscript fallback path, exact header sanitization behavior across host fetch routes, and continuous drift checks for `SECURITY.md`, `SECURITY.ko.md`, and `SKILL.md`.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.7.0` (`AddonManifest.v3`)
- **Full Changelog**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.4.1...v3.4.2

---

## 한국어

# v3.4.2 (2026-12-01)

## 핵심 변경사항
Userscript 폴백 요청 경로에서도 단일 패스 정규화 URL 문자열을 일관 전달하도록 보강하고, `SECURITY.md`, `SECURITY.ko.md`, 스킬 문서를 현행 `3.4.x` 지원 라인(`Extenra 3.7.0 이상`)에 맞춰 최신화했습니다.

## 상세 변경 내역

### 보안
- Userscript 비-HTTPS 폴백 요청 경로에서도 검증을 통과한 단일 정규화 URL 문자열을 그대로 전달하도록 보강해 모든 전송 경로의 URL 일관성을 강화했습니다.

### 문서
- `SECURITY.md` 및 `SECURITY.ko.md`의 보안 지원 버전 표와 적용 범위를 현행 `3.4.x` 릴리즈 라인(`Extenra 3.7.0 이상`)으로 갱신했습니다.
- `skills/ko-thought-translator/SKILL.md`의 버전 표기, `Extenra 3.7.0 이상` 최소 요구 사항 및 신뢰 자동 업데이트 안내를 최신 계약과 일치시켰습니다.

### 테스트
- Userscript 폴백 경로의 단일 URL 정규화 검증, 호스트 요청 경로의 헤더 정제·거부 계약 검증, `SECURITY.md`·`SECURITY.ko.md`·`SKILL.md` 버전 드리프트 자동 점검을 단위 테스트에 보강했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.7.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.4.1...v3.4.2
