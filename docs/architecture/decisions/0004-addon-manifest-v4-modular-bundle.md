# ADR-0004: `AddonManifest.v4` 네이티브 다중 파일 CJS 번들 및 런타임 의존성 0개 전환

[ADR 목록](README.md) · [문서 목차](../../guide.md)

- **상태**: Accepted (Supersedes [ADR-0001](0001-addon-manifest-v3-renderer-only.md))
- **날짜**: 2026-12-16

## 배경
[ADR-0001](0001-addon-manifest-v3-renderer-only.md)에서 채택한 `AddonManifest.v3` 구조는 `esbuild`로 모든 소스를 단일 파일 `dist/renderer.js`로 번들링한 뒤 단일 파일 SHA-256으로 신뢰 고정을 수행했습니다. 그러나 Extenra `v6.0.0` / `v6.0.1`은 단일 파일 `entry.rendererScript`를 폐기하고 `AddonManifest.v4`의 `entry.rendererBundle`(`{ rootDir, entryFile, format: "cjs" }`)과 머클 SHA-256(`integrity.rendererBundleSha256`), 교차 모듈 정적 AST 분석, `trust-policy.json` v2, SRI 고정 Userscript `@require`를 표준 계약으로 승격했습니다. 또한 단일 번들링 산출물을 저장소에 함께 커밋·동기화할 때 발생하는 리뷰 노이즈와 `esbuild`·외부 IP 파서 런타임 의존성 관리 부담을 제거할 필요가 있었습니다.

## 검토한 대안
1. **`AddonManifest.v4` 네이티브 다중 파일 `src/` CJS 번들 + 런타임 의존성 0개** — `esbuild`와 `dist/renderer.js` 및 외부 런타임 의존성을 모두 제거하고, `src/` 다중 파일 CJS 모듈 그래프(`index.js` 진입점 `setup(ctx)` / `activate(ctx)`)와 정적 `.json` 사전 모듈을 Extenra v6 호스트가 직접 검증·적재하도록 전환합니다. `scripts/build.js`는 결정적 머클 SHA-256(`extenra-renderer-bundle-v1`) 계산·동기화 및 구문 검증 역할을 맡습니다.
2. **외부 번들러로 단일 파일을 계속 생성해 `entry.rendererBundle`에 1개 파일로 감싸기** — `AddonManifest.v4` 형식은 맞추지만, `esbuild` 의존성과 생성물 커밋 부담이 그대로 남고 모듈 단위 투명성과 교차 모듈 정적 분석 이점을 포기하게 됩니다.
3. **`AddonManifest.v3` 유지 및 Extenra v5 고정** — Extenra `v6.0.0+` 호스트에서 적재 자체가 거부되어 업그레이드 경로가 단절됩니다.

## 결정 결과
**대안 1(`AddonManifest.v4` 네이티브 다중 파일 `src/` CJS 번들 + 런타임 의존성 0개)**을 채택합니다.
- 매니페스트를 `addon-manifest.v4.json`(`schemaVersion: 4`, `apiVersion: 3`, `minHostVersion: "6.0.0"`)으로 승격하고 구형 `addon-manifest.v3.json` 및 `dist/renderer.js`를 완전히 제거합니다.
- 엔트리포인트 `src/index.js`에서 모듈 적재 시 전역 자동 마운트 부수효과를 제거하고 Extenra v6 호스트가 호출하는 명시적 `setup(ctx)` / `activate(ctx)`를 내보냅니다.
- 외부 런타임 의존성을 순수 ES2020 구현으로 대체하여 프로덕션 런타임 의존성 0개(`package.json` `dependencies: {}`)를 달성합니다.
- 원격 웹 Userscript는 Extenra `v6.0.1` 공식 호스트 라이브러리를 `#sha256=` SRI 해시로 고정하여 공급망 무결성을 강화합니다.

## 결과 및 트레이드오프
- **긍정적 영향**: `esbuild` 및 외부 런타임 의존성 0개(공급망 공격면 최소화), 생성물 번들 커밋 제거, 31개 모듈 전체에 대한 Extenra v6 교차 모듈 정적 AST 검증(`errors: []`) 및 머클 SHA-256 무결성 검증, 원격 웹 SRI 고정.
- **트레이드오프**: Extenra `v5.x` 이하 호스트와 하위 호환되지 않으며(`minHostVersion: "6.0.0"`), `v5.x` 사용자가 업그레이드할 때 `addon-manifest.v4.json` 재등록 및 `trust-policy.json` v2 기반 1회 신뢰 재승인(`addon-host trust approve ko-thought-translator`)이 필요합니다.
