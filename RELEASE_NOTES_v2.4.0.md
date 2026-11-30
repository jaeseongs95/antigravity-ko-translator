## English

# v2.4.0 (2026-11-25)

This release introduces one-click public HTTPS modular Userscript distribution for Remote Web along with a Userscript-compatible cross-origin transport adapter.

## Highlights
- Published deterministic public HTTPS Userscript release assets (`ko-thought-translator.user.js` and `ko-thought-translator.meta.js`) for one-click Remote Web installation and automatic updates.
- Added a Userscript `GM_xmlhttpRequest` transport adapter so HTTPS translation requests work reliably under browser CSP and CORS restrictions on Remote Web.

## What's Changed

### Added
- Published public HTTPS Userscript assets built against the shared Remote Web host library, enabling clean coexistence with sibling modular Userscripts in a single Shadow DOM drawer.
- Added a Userscript cross-origin HTTP adapter supporting `GM_xmlhttpRequest` / `GM.xmlHttpRequest` with `AbortSignal` cancellation and anonymous (`credentials: 'omit'`) requests for `https:` endpoints, while retaining standard `fetch` for Desktop and local loopback endpoints.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web (`antigravity.google.com`)
- **Full Changelog**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v2.3.0...v2.4.0`

---

## 한국어

# v2.4.0 (2026-11-25)

원격 웹 사용자를 위한 공개 HTTPS 모듈형 Userscript 1클릭 배포와 브라우저 CSP/CORS 제약을 안전하게 처리하는 Userscript 전송 어댑터를 추가한 릴리즈입니다.

## 핵심 변경사항
- 사설 IP나 별도 서버 없이 모바일·PC 어디서나 1클릭으로 설치 및 자동 업데이트할 수 있는 공개 HTTPS Userscript(`ko-thought-translator.user.js`, `.meta.js`)를 배포합니다.
- 원격 웹 페이지의 CSP·CORS 환경에서도 안정적으로 동작하는 `GM_xmlhttpRequest` 기반 HTTPS 전송 어댑터를 추가했습니다.

## 상세 변경 내역

### 신규 기능
- 공용 원격 웹 호스트 라이브러리와 연동되어 다른 모듈형 Userscript와 단일 Shadow DOM 드로어에서 충돌 없이 공존하는 공개 HTTPS Userscript 에셋을 제공합니다.
- Userscript 샌드박스의 `https:` 번역 요청을 `GM_xmlhttpRequest`(`GM.xmlHttpRequest`)로 라우팅하면서 `AbortSignal` 취소와 익명 요청(`anonymous: true`)을 유지하고, 데스크톱 및 로컬 루프백 요청은 기존 `fetch`를 그대로 사용하는 어댑터를 추가했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹(`antigravity.google.com`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v2.3.0...v2.4.0`
