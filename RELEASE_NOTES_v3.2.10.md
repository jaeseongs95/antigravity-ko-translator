## English

# v3.2.10 (2026-11-30)

This security hardening release strengthens Cloud API endpoint isolation, DOM restoration safety, host network boundary enforcement, Userscript redirect handling, and build pipeline integrity. All users on versions prior to `v3.2.10` are advised to upgrade.

## Highlights
- Bound official Cloud API provider presets and their isolated credentials strictly to each vendor's official HTTPS endpoints, with automatic endpoint resets when switching providers.
- Isolated UI attribute restoration state inside private in-memory references rather than reading serialized metadata back from shared DOM attributes.
- Enforced fail-closed host network routing, strict Userscript redirect handling, tighter internal network address filtering, and pinned CI workflow dependencies.

## What's Changed

### Security
- Bound official first-party Cloud API provider presets and vault-backed credentials strictly to their official HTTPS domains, automatically resetting endpoint fields when switching presets and blocking automatic model queries on mismatched endpoints.
- Replaced DOM-stored attribute restoration metadata with private in-memory element tracking restricted to a strict allowlist of display attributes and host-permitted elements.
- Enforced fail-closed network routing when managed by the Extenra host so denied or unapproved endpoints never fall back to direct browser requests, and prevented custom provider headers from overriding JSON request content types.
- Enforced strict no-redirect handling on Userscript cross-origin requests so redirected responses are rejected when redirects are disallowed.
- Reserved all built-in translation engine identifiers against custom provider collisions, tightened local/internal network address validation, and pinned CI workflow permissions and action revisions.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.3.0` (`AddonManifest.v3`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.9...v3.2.10`

---

## 한국어

# v3.2.10 (2026-11-30)

외부 Cloud API 엔드포인트·자격증명 격리, DOM 속성 복원 안전성, 호스트 네트워크 경계 통제, Userscript 리다이렉트 처리 및 빌드 파이프라인 무결성을 강화한 보안 하드닝 릴리즈입니다. `v3.2.10` 미만 버전을 사용 중인 모든 사용자에게 업그레이드를 권장합니다.

## 핵심 변경사항
- 공식 Cloud API 제공자 프리셋과 호스트 격리 자격증명을 각 벤더의 공식 HTTPS 도메인에만 바인딩하고, 제공자 전환 시 엔드포인트 주소를 자동으로 초기화합니다.
- UI 속성 복원 상태를 공유 DOM 속성 직렬화 대신 메모리 내 비공개 참조로 격리했습니다.
- 호스트 관리 네트워크의 Fail-Closed 통제, Userscript 리다이렉트 엄격 차단, 내부 네트워크 주소 필터링 강화 및 CI 워크플로 핀 고정을 적용했습니다.

## 상세 변경 내역

### 보안 강화
- 공식 1st-party Cloud API 프리셋과 호스트 시크릿 저장소 자격증명이 해당 공식 HTTPS 도메인으로만 전송되도록 검증을 강화하고, 프리셋 변경 시 URL 입력값을 기본 주소로 자동 초기화하며 불일치 시 자동 모델 조회를 차단했습니다.
- UI 속성 복원 원본 데이터를 DOM에서 역직렬화하지 않고 메모리 내 비공개 맵으로 관리하며, 허용된 표시 속성과 호스트 허용 영역에 한해 복원하도록 격리했습니다.
- Extenra 호스트 관리 모드에서 허용되지 않은 호스트나 루프백 포트가 직접 네트워크 폴백으로 우회되지 않도록 Fail-Closed 통제를 강제하고, 사용자 정의 프로바이더의 JSON 콘텐츠 타입 헤더 재정의를 차단했습니다.
- Userscript 환경의 크로스오리진 요청에서 리다이렉트 거부 옵션이 지정된 경우 리다이렉트 응답을 엄격히 차단하도록 보강했습니다.
- 내장 번역 엔진 식별자 예약 보호, 로컬·내부 네트워크 주소 검증 강화, CI 워크플로 최소 권한 선언 및 고정 리비전 핀 적용을 완료했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.9...v3.2.10`
