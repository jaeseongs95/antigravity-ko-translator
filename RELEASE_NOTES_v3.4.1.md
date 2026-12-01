## English

# v3.4.1 (2026-12-01)

## Highlights
Hardens request normalization, local file-locking, release archive packaging, and CI checkout hygiene, and aligns minimum Extenra host version documentation (`>= 3.7.0`) across all README, documentation, and release note files.

## What's Changed

### Security
- Hardened outbound network request handling to enforce single-pass validated URL strings and strict header name/value validation across all request paths.
- Hardened local exclusive lock handling and temporary file cleanup with direct link-safe metadata inspection and atomic sentinel creation.
- Hardened release archive packaging to fail closed if any required package directory is missing, non-directory, or a symbolic link / junction.
- Disabled persistent checkout credentials across non-push GitHub Actions CI checkout steps.

### Documentation
- Added explicit minimum host version upgrade guidance (`Extenra >= 3.7.0`) to `RELEASE_NOTES_v3.4.0.md` and aligned minimum Extenra version references across `README.md`, `README.ko.md`, and `docs/`.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.7.0` (`AddonManifest.v3`)
- **Full Changelog**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.4.0...v3.4.1

---

## 한국어

# v3.4.1 (2026-12-01)

## 핵심 변경사항
네트워크 요청 정규화·로컬 파일 잠금·릴리즈 아카이브 패키징·CI 체크아웃 보안을 강화하고, `README`·`docs/`·릴리즈 노트 전반의 최소 Extenra 호스트 버전 안내(`3.7.0 이상`)를 일관되게 정렬했습니다.

## 상세 변경 내역

### 보안
- 모든 네트워크 요청 경로에서 단일 검증된 URL 문자열과 엄격한 요청 헤더 이름·값 검증을 일관 적용했습니다.
- 로컬 배타적 잠금 처리 및 임시 파일 정리에 링크 안전 메타데이터 직접 검증과 원자적 센티널 생성을 적용했습니다.
- 릴리즈 아카이브 패키징 시 필수 디렉터리가 누락되었거나 심볼릭 링크·정션·비디렉터리인 경우 즉시 실패하도록 강화했습니다.
- 푸시하지 않는 GitHub Actions CI 체크아웃 단계에서 자격 증명 잔류를 비활성화했습니다.

### 문서
- `RELEASE_NOTES_v3.4.0.md`에 최소 호스트 버전 업그레이드 안내(`Extenra 3.7.0 이상`)를 보완하고 `README.md`, `README.ko.md`, `docs/` 전반의 최소 Extenra 버전 표기를 일괄 정렬했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.7.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.4.0...v3.4.1
