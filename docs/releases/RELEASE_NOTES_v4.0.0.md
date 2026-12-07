# v4.0.0 (2026-12-07)

**Extenra `v4.0.0`** 및 **Node.js `>= 24.0.0` (Active LTS)** 런타임 기준에 맞춰 최소 호스트·런타임 요구사항을 상향하고, CLI·빌드·패키징 진입점의 fail-fast 버전 가드, Node 24 네이티브 표준 API 현대화, Extenra `v4.0.0` 매니페스트 계약 정렬, 전 프로덕션 모듈 JSDoc 타입 계약 문서화를 완료한 메이저 릴리즈입니다.

## 핵심 변경사항
- **Node.js `>= 24.0.0` & Extenra `>= 4.0.0` 런타임 기준 상향**: 패키지 메타데이터(`engines.node`), 매니페스트 최소 호스트 버전(`compatibility.minHostVersion: "4.0.0"`), 2-OS CI 파이프라인(Node 24 + Extenra `v4.0.0` 불변 커밋 고정)을 Extenra `v4.0.0` 및 Electron 45 내장 런타임 기준과 일치시켰습니다.
- **Fail-Fast Node.js 최소 버전 런타임 가드 도입**: 모든 호스트 수명주기 CLI 및 빌드·Userscript·패키징·위생 검사 진입점에서 실행 전 Node.js 버전을 검사해 `24.0.0` 미만 환경에서 파일 변경 없이 `ERR_UNSUPPORTED_NODE_VERSION` 안내와 함께 즉시 중단합니다.
- **Node 24 네이티브 표준 API 현대화 및 전 모듈 JSDoc 계약 문서화**: 원샷 SHA-256 해싱(`crypto.hash`), 비예외 URL 파싱(`URL.parse`), 표준 `AbortSignal.any()` 취소 합성(덕-타이핑 모의 시그널 하위 호환 유지), 불변 정렬(`Array.prototype.toSorted`), `Object.hasOwn`, `node:` 내장 모듈 접두사를 일괄 적용하고, 추가 빌드·런타임 의존성 없이 전 프로덕션 모듈에 구조화된 JSDoc(`@typedef`/`@param`/`@returns`) 계약을 도입했습니다.
- **Extenra `v4.0.0` 매니페스트 검증 계약 및 문서 전면 동기화**: 예약 설정 브리지 파일명 목록(14종)과 진입점 경로 검증을 Extenra `v4.0.0`과 1:1 정렬하고, `README.md`·`SECURITY.md`·`SKILL.md`·`docs/` 전체를 `4.0.x` 지원 라인 기준으로 동기화했습니다.

## 업그레이드 안내 및 호환성 변경
- **최소 Node.js 버전 상향 (`>= 24.0.0`)**: CLI, 번들 빌드, Userscript 빌드, 릴리즈 패키징 스크립트는 이제 **Node.js 24.0.0 이상**이 필요합니다. Node.js 24 미만 환경에서는 `ERR_UNSUPPORTED_NODE_VERSION` 오류와 함께 실행이 중단됩니다.
- **최소 Extenra 호스트 버전 상향 (`>= 4.0.0`)**: `addon-manifest.v3.json`의 `compatibility.minHostVersion`이 `"4.0.0"`으로 상향되었습니다. 데스크톱 사용자는 먼저 Extenra를 `v4.0.0` 이상으로 업그레이드한 뒤 본 플러그인을 업데이트하고 신뢰 승인을 갱신해 주세요.
- **업그레이드 절차 (데스크톱)**:
  1. `node -v`로 Node.js `v24.0.0` 이상을 확인합니다.
  2. Extenra를 `v4.0.0` 이상으로 업그레이드(`addon-host --upgrade`)하고 호스트 앱을 재시작합니다.
  3. 빠른 설정 모달 업데이트 바 또는 Extenra **애드온 관리**에서 `v4.0.0`을 적용하고 새 `dist/renderer.js` SHA-256 신뢰 승인을 완료합니다.
  4. 원격 웹 번들도 운영하는 경우 `addon-host --build-remote --out-dir ~/.gemini/antigravity/remote-dist`로 재빌드합니다.
- **원격 웹 공개 HTTPS Userscript**: `ko-thought-translator.user.js`는 기존과 동일하게 Tampermonkey / Violentmonkey / Safari Userscripts에서 자동 업데이트되며, `addon-manifest.v3.json`의 10개 `@connect` 호스트와 `@grant GM_xmlhttpRequest`를 그대로 유지합니다.

## 상세 변경 내역

### 보안 강화
- **Extenra `v4.0.0` 매니페스트 예약 파일명 및 진입 경로 검증 정렬**: 설정 브리지 예약 파일명 차단 목록을 Extenra `v4.0.0` 전체 예약 집합(14종)과 1:1 일치시키고, 매니페스트 진입 스크립트 경로 구문 검사 단계에서 콜론(`:`) 및 플랫폼 예약 장치 세그먼트를 사전 차단하도록 강화했습니다.
- **CI 공급망 및 정적 검증 기준 강화**: 2-OS CI 워크플로를 최신 40자리 불변 커밋 SHA로 고정된 체크아웃·Node 24 셋업 액션과 Extenra `v4.0.0` 불변 커밋 SHA로 갱신해, Acorn AST 및 무의존성 폴백 스캐너 양쪽에서 매 변경마다 위반 `0건`을 검증합니다.
- **보안 정책 지원 라인 갱신**: [SECURITY.md](https://github.com/jaeseongs95/antigravity-ko-translator/blob/v4.0.0/SECURITY.md)의 보안 지원 대상을 `4.0.x`(`Extenra >= 4.0.0`, `Node.js >= 24.0.0`)로 갱신했습니다.

### 신규 기능
- **Fail-Fast Node.js `>= 24.0.0` 런타임 가드**: 모든 CLI·빌드·패키징·위생 검사 진입점에 무의존성 최소 버전 검사 가드를 추가해 미지원 런타임에서 명확한 진단 코드(`ERR_UNSUPPORTED_NODE_VERSION`)와 안내 메시지를 반환합니다.
- **전 프로덕션 모듈 JSDoc 타입 계약 문서화**: 핵심 도메인, 런타임, 번역기·UI 어댑터, 호스트 CLI, 빌드·패키징 스크립트 전 계층에 `@typedef`·`@param`·`@returns` JSDoc 계약을 도입해 추가 의존성이나 번들 크기 증가 없이 IDE 자동완성과 계약 명확성을 높였습니다.

### 개선 및 변경
- **Node 24 및 최신 ECMAScript 표준 API 현대화**:
  - 번들·릴리즈 체크섬 계산에 Node 24 원샷 `crypto.hash('sha256', ...)`를 적용했습니다.
  - 엔드포인트·외부 링크·릴리즈 URL·Userscript 리다이렉트·빌드 옵션 URL 검증 전반을 비예외 반환 `URL.parse(...)` 기반으로 정리했습니다(브라우저 번들·Userscript 경로는 구형 브라우저 호환을 위해 `new URL(...)` 안전 폴백 포함).
  - 번역 요청 및 빠른 설정 연결 테스트의 타임아웃·외부 취소 신호 결합에 표준 `AbortSignal.any(...)`를 적용해 수동 리스너 정리 누수를 제거하면서 덕-타이핑 모의 시그널 호환성을 유지했습니다.
  - 결정적 아카이브·체크섬·캐시 정리 정렬을 `Array.prototype.toSorted(...)`로 전환하고, 고유 속성 검사를 `Object.hasOwn(...)`으로, 호스트 저장소 내장 모듈 참조를 `node:` 접두사로 통일했습니다.
- **문서·스킬·테스트 매트릭스 일괄 동기화**: `README.md`, `SECURITY.md`, `skills/ko-thought-translator/SKILL.md`, 튜토리얼·설치·운영 가이드, CLI·매니페스트 레퍼런스, 아키텍처 개요, 테스트 매트릭스를 `v4.0.0` / `Node.js >= 24.0.0` / `Extenra >= 4.0.0` 기준으로 동기화했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Node.js 24.0.0 이상`, `Extenra 4.0.0 이상` (`AddonManifest.v3`)
- **배포 산출물**: `antigravity-ko-translator-v4.0.0.tar.gz`, `ko-thought-translator.user.js`, `ko-thought-translator.meta.js`, `SHA256SUMS.txt`
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.10.8...v4.0.0
