# 아키텍처 결정 기록 (ADR)

[문서 목차](../../guide.md) · [아키텍처 및 신뢰 경계](../overview.md)

이 디렉터리는 **Antigravity 한국어 추론·UI 번역기**의 불변 아키텍처 결정 기록(Architecture Decision Records)을 보관합니다. 승인(`Accepted`)된 결정은 설계가 변경되어도 덮어쓰지 않으며, 새 ADR을 추가해 이전 결정을 대체(`Superseded by`)하는 방식으로 이력을 유지합니다.

| ID | 날짜 | 상태 | 제목 |
| --- | --- | --- | --- |
| [ADR-0001](0001-addon-manifest-v3-renderer-only.md) | 2026-11-28 | Superseded by ADR-0004 | 호스트 패치를 Extenra에 위임하는 렌더러 전용 `AddonManifest.v3` 아키텍처 |
| [ADR-0002](0002-host-secrets-isolation.md) | 2026-11-29 | Accepted | 외부 Cloud API용 쓰기 전용 호스트 시크릿 격리(`ctx.secrets` + `secretHeaders`) |
| [ADR-0003](0003-live-model-discovery.md) | 2026-11-29 | Accepted | 하드코딩 모델 프리셋 없는 라이브 벤더 `/models` 조회 |
| [ADR-0004](0004-addon-manifest-v4-modular-bundle.md) | 2026-12-16 | Accepted | `AddonManifest.v4` 네이티브 다중 파일 CJS 번들 및 런타임 의존성 0개 전환 |
| [ADR-0005](0005-extenra-v610-tier2-and-contracts.md) | 2026-12-28 | Accepted | Extenra v6.1.0 인터페이스 계약(`AnalyzerPolicyV1`·`TestHarnessV1`) 및 Tier-2 선언형 Closed Shadow DOM 빠른 설정 UI 전환 |
