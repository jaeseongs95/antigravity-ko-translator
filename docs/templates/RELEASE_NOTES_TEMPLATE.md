# Release Notes Template (`vX.Y.Z`)

> **Authoring Policy**:
> - Publish **both English and Korean** sections with 1:1 parity for version numbers, compatibility ranges, upgrade steps, and user-facing changes.
> - **Security Non-Disclosure**: NEVER include exploit paths, PoCs, bypass payloads, internal vulnerable file/line/function/key names, raw severity tags, static-analysis rule IDs, or internal audit/tracking IDs. Describe security improvements strictly from a high-level hardening perspective and recommend upgrading.
> - Follow **Keep a Changelog 1.1.0** categories, placing `Security` / `보안 강화` first whenever security hardening is included.

---

## English

# vX.Y.Z (YYYY-MM-DD)

One- or two-sentence summary explaining the purpose of this release and whether upgrading is recommended.

## Highlights
- Key user-facing improvement or capability 1.
- Key reliability or security hardening highlight 2.

## Upgrading & Breaking Changes
> Omit this section if there are no breaking changes or manual upgrade steps.
- **Required action**: Describe what users must update in configuration, CLI flags, or host version.
- **Compatibility**: Requires `Extenra >= 3.3.0`.

## What's Changed

### Security
- Hardened `<component/boundary>` validation and isolation to strengthen `<high-level safety guarantee>`. Users on versions prior to `vX.Y.Z` are advised to upgrade.

### Added
- Added `<user-visible feature>` allowing users to `<benefit>`.

### Changed
- Improved `<existing behavior>` for `<clear outcome>`.

### Deprecated
- `<option/feature>` is deprecated and will be removed in `vNEXT`; use `<replacement>` instead.

### Removed
- Removed `<deprecated feature/flag>`.

### Fixed
- Fixed an issue where `<user-visible symptom>` occurred when `<condition>`.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/vPREV...vX.Y.Z`

---

## 한국어

# vX.Y.Z (YYYY-MM-DD)

이번 릴리즈의 핵심 목적과 업그레이드 권장 여부를 1~2문장으로 요약합니다.

## 핵심 변경사항
- 사용자 관점의 주요 기능 추가 또는 개선 사항 1.
- 안정성 및 보안 강화 핵심 요약 2.

## 업그레이드 안내 및 호환성 변경
> 호환성 변경이나 수동 업그레이드 절차가 없다면 이 섹션을 생략합니다.
- **필수 조치**: 업그레이드 시 변경해야 할 설정, CLI 옵션 또는 설치 절차를 안내합니다.
- **호환성**: `Extenra 3.3.0 이상` 필요.

## 상세 변경 내역

### 보안 강화
- `<기능/경계 영역>`의 입력 검증과 격리 수준을 강화하여 `<고수준 보안 보장>`을 개선했습니다. `vX.Y.Z` 미만 버전을 사용 중인 경우 업그레이드를 권장합니다.

### 신규 기능
- `<사용자 체감 기능>`을 추가했습니다.

### 개선 및 변경
- `<기존 동작>`을 개선하여 `<개선 효과>`를 제공합니다.

### 지원 중단 예정
- `<기능/옵션>`은 향후 `vNEXT`에서 제거될 예정입니다. 대신 `<대체 방법>`을 사용해 주세요.

### 제거
- 기존 지원 중단 예정이었던 `<기능/옵션>`을 제거했습니다.

### 버그 수정
- `<조건>`에서 `<사용자 체감 증상>`이 발생하던 문제를 수정했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/vPREV...vX.Y.Z`
