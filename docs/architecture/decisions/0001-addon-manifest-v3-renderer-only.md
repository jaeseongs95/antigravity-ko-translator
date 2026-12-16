# ADR-0001: 호스트 패치를 Extenra에 위임하는 렌더러 전용 `AddonManifest.v3` 아키텍처

[ADR 목록](README.md) · [문서 목차](../../guide.md)

- **상태**: Superseded by [ADR-0004](0004-addon-manifest-v4-modular-bundle.md)
- **날짜**: 2026-11-28

## 배경
초기 Antigravity 플러그인은 `app.asar`를 직접 패치하거나, 개별 메인 프로세스 훅을 배포하거나, 설정 패널을 위해 별도 Sidecar 프로세스를 실행했습니다. 플러그인마다 직접 호스트 패치를 유지하면 다중 플러그인 간 충돌 위험이 커지고 롤백 로직이 중복되며, Antigravity 데스크톱과 원격 웹 간 단일 번들 공유가 어려워집니다.

## 검토한 대안
1. **Extenra 위에서 동작하는 렌더러 전용 `AddonManifest.v3` 플러그인** — 선언적 권한, UI 슬롯, `settingsBridge`를 명시한 결정적 단일 렌더러 번들(`dist/renderer.js`)만 제공하고, 모든 `app.asar` 패치·SHA-256 신뢰 고정·롤백은 Extenra에 위임합니다.
2. **플러그인 자체 `app.asar` 패처 + Sidecar UI** — 플러그인별로 독자 패처와 Sidecar 프로세스를 계속 유지합니다.
3. **데스크톱 전용 네이티브 훅 + 원격 웹 별도 포크** — 데스크톱과 원격 웹용 구현을 이중으로 분기 유지합니다.

## 결정 결과
**대안 1(Extenra 위 렌더러 전용 `AddonManifest.v3` 플러그인)**을 채택합니다. 호스트 수명주기와 플러그인 렌더링을 분리하면 인접 플러그인과의 간섭이 사라지고, 단일 번들로 데스크톱과 원격 웹 동등성을 보장하며, Extenra가 MV3 / Trusted Types AST 검사와 SHA-256 신뢰 고정을 중앙에서 일관되게 강제할 수 있습니다.

## 결과 및 트레이드오프
- **긍정적 영향**: `app.asar` 직접 접근 0건, `mainHook` 0건, Sidecar 프로세스 0건, 결정적 SHA-256 무결성 검증, 데스크톱 및 원격 웹(공개 HTTPS Userscript 포함) 단일 번들 지원.
- **트레이드오프**: 데스크톱 설치 환경에서는 호환 Extenra 호스트와 번들 갱신 시 명시적 신뢰 승인(`addon-host trust approve ko-thought-translator`) 절차가 필요합니다.
