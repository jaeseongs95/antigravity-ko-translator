## English

# v3.2.12 (2026-12-01)

## Highlights
Hardens credential-header handling with single-pass immutable snapshots, strengthens built-in translation provider protection in the registry and Quick Settings UI, adds a bilingual Diátaxis documentation suite with `SECURITY.md`, and completes full bilingual release-note policy alignment. All users are advised to upgrade.

## What's Changed

### Security
- Enforced strict raw header-name validation and single-pass immutable snapshots for outbound credential-header descriptors so validated host bindings remain invariant through transport dispatch.
- Added registry-level protection for built-in translation providers and filtered built-in provider aliases from custom provider engine lists in the Quick Settings UI.
- Added bilingual security policy documentation (`SECURITY.md` / `SECURITY.ko.md`) with GitHub Private Vulnerability Reporting guidance.

### Documentation
- Rewrote `README.md` and `README.ko.md` as concise bilingual storefronts and added a full English/Korean Diátaxis documentation suite (`docs/guide.md`, tutorials, how-to guides, CLI/configuration/manifest references, architecture overviews, and ADRs).
- Expanded automated public documentation policy checks across release notes, README files, `SECURITY.md`, and `docs/`.

**Full Changelog**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.11...v3.2.12

---

## 한국어

# v3.2.12 (2026-12-01)

## 핵심 변경사항
외부 인증 헤더 디스크립터에 단일 패스 불변 스냅샷을 적용하고, 프로바이더 레지스트리와 빠른 설정 UI의 내장 프로바이더 보호를 강화했으며, 영문·한글 Diátaxis 기술 문서 체계와 `SECURITY.md` 보안 정책 문서를 추가했습니다. 모든 사용자의 업그레이드를 권장합니다.

## 상세 변경 내역

### 보안 강화
- 외부 인증 헤더 디스크립터의 원시 헤더명 엄격 검증과 단일 패스 불변 스냅샷을 적용해 검증된 호스트 구속 조건이 전송 시점까지 변하지 않도록 보장했습니다.
- 프로바이더 레지스트리 수준에서 내장 번역 프로바이더 보호를 추가하고, 빠른 설정 UI의 사용자 정의 엔진 목록에서 내장 별칭을 제외했습니다.
- GitHub 비공개 취약점 제보(PVR) 안내를 포함한 영문·한글 보안 정책 문서(`SECURITY.md` / `SECURITY.ko.md`)를 추가했습니다.

### 문서
- `README.md`와 `README.ko.md`를 간결한 이중언어 허브로 재작성하고, Diátaxis 기반 영문·한글 기술 문서 체계(`docs/guide.ko.md`, 튜토리얼, 실전 가이드, CLI·설정·매니페스트 레퍼런스, 아키텍처 개요 및 ADR)를 구축했습니다.
- 릴리즈 노트, README, `SECURITY.md`, `docs/` 전반에 대한 자동 공개 문서 정책 검증을 확장했습니다.

**전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.11...v3.2.12
