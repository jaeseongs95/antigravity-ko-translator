# v3.4.0 (2026-12-01)

## 핵심 변경사항
Extenra v3.7.0 신뢰 자산 자동 업데이트 규격(`AddonManifest.v3.update` 메타데이터, 결정적 `.tar.gz` + `SHA256SUMS.txt` 릴리즈 패키저, 빠른 설정 데스크톱 전용 `ctx.updates` 업데이트 바)을 연동하고 원격 웹 환경 가드 및 무결성 검증을 적용했습니다.

## 업그레이드 및 호환성 변경
- **최소 Extenra 호스트 버전 상향 (`3.3.0` → `3.7.0`)**: `AddonManifest.v3.update` 메타데이터 선언에 따라 `Extenra 3.7.0 이상`이 필요합니다. 기존 Extenra `3.3.0`~`3.6.0` 사용자는 `v3.4.0` 업그레이드 전에 먼저 호스트를 업그레이드(`addon-host --upgrade`)해 주세요.

## 상세 변경 내역

### 추가
- **결정적 릴리즈 아카이브 및 체크섬 패키저 (`npm run pack:release`)**: Extenra v3.7.0 `strict` 신뢰 자산 검증과 호환되는 결정적 POSIX USTAR `antigravity-ko-translator-v<version>.tar.gz` 아카이브, Userscript(`ko-thought-translator.user.js`, `.meta.js`), 그리고 표준 소문자 `SHA256SUMS.txt`를 일괄 생성하는 `scripts/pack-release.js`를 추가했습니다.
- **`AddonManifest.v3.update` 메타데이터 및 계약 검증**: `addon-manifest.v3.json`에 `update` 메타데이터(`github: "jaeseongs95/antigravity-ko-translator"`, `checksumAsset: "SHA256SUMS.txt"`, `channel: "stable"`)를 선언하고 `host/addon-registry.js`에 안전성 검증을 추가했습니다.
- **데스크톱 전용 `ctx.updates` 빠른 설정 업데이트 바**: `host-capability-adapter.js`에 `ctx.updates`(`getStatus`, `check`, `requestUpdate`, `onStatusChange`) 파사드를 추가하고, `quick-settings-ui.js`에 데스크톱 전용 업데이트 확인·적용 UI(신뢰 재승인 안내 및 호스트 재시작 안내 포함)를 연동했습니다. 원격 웹(`ERR_UPDATE_DESKTOP_ONLY`) 및 미지원 호스트에서는 자동으로 숨겨집니다.

### 변경
- `AddonManifest.v3.update` 스키마 및 `ctx.updates` 계약에 맞춰 `addon-manifest.v3.json`의 `compatibility.minHostVersion`과 `host/cli.js` 최소 호스트 버전을 `3.7.0`으로 상향했습니다.
- GitHub Actions CI의 형제 Extenra 호스트 SDK 핀을 Extenra v3.7.0 (`84c569c564498630d1e263a639edf7eaabbfc821`)으로 갱신했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.7.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.3.0...v3.4.0
