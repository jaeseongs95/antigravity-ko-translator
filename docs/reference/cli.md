# CLI 레퍼런스

[문서 목차](../guide.md)

`package.json`의 npm 스크립트, 명시적 호스트 수명주기 CLI(`scripts/ensure_ko_thought_patch.js` → `host/cli.js`), 재현 가능한 SRI 고정 Userscript 빌더(`scripts/build-userscript.js`), 결정적 릴리즈 패키저(`scripts/pack-release.js`), 공개 텍스트 위생 검사기(`scripts/check-public-text-hygiene.js`)의 정확한 명령 계약입니다. 모든 Node.js CLI 및 빌드·패키징 스크립트는 **Node.js `>= 24.0.0`**을 요구하며, 미만 버전에서는 파일 변경 없이 `ERR_UNSUPPORTED_NODE_VERSION` 오류로 즉시 중단됩니다.

## npm 스크립트 (`package.json`)

| 스크립트 | 실행 명령 | 파일 변경 | 역할 |
| --- | --- | :---: | --- |
| `npm run build` | `node ./scripts/build.js` | 예 | `src/` 네이티브 다중 파일 CJS 번들 구문 검증 및 `addon-manifest.v4.json` `integrity.rendererBundleSha256` 동기화 |
| `npm run build:check` | `node ./scripts/build.js --check` | 아니오 | `src/` 머클 SHA-256이 `addon-manifest.v4.json`과 일치하고 구형 단일 번들이 부재한지 검증 |
| `npm run build:userscript` | `node ./scripts/build-userscript.js` | 예 | 인접 Extenra를 호출해 SRI 고정 `@require`가 포함된 `.user.js` 및 `.meta.js` 생성 |
| `npm run pack:release` | `node ./scripts/pack-release.js` | 예 | 결정적 `.tar.gz`, SRI 고정 Userscript 및 `SHA256SUMS.txt` 릴리즈 자산 패키징 |
| `npm run hygiene:check` | `node ./scripts/check-public-text-hygiene.js --release-notes --public-docs` | 아니오 | 릴리즈 노트 및 공개 마크다운 문서(`README.md`, `SECURITY.md`, `docs/**/*.md`)의 보안 위생·제어문자 검사 |
| `npm run test:unit` | `node --test test/unit/*.test.js` | 아니오 | 전체 단위·Extenra v6 SDK·정책·Chromium E2E 테스트 실행 |
| `npm run test:coverage` | `node --test --experimental-test-coverage ...` | 예 (`coverage/`) | 전체 테스트 실행 및 `coverage/lcov.info` 생성 |
| `npm test` | `node ./scripts/build.js --check && node --test test/unit/*.test.js` | 아니오 | 모듈 번들 무결성 검증 및 전체 테스트 스위트 실행 |
| `npm run sonar` | `sonar-scanner-npm` | 예 (`.scannerwork/`) | 정적 분석 스캐너 실행 |
| `npm run status` | `node ./scripts/ensure_ko_thought_patch.js --status` | 아니오 | 읽기 전용 JSON 상태 보고서 출력 |
| `npm run install:addon` | `node ./scripts/ensure_ko_thought_patch.js --install` | 예 | `addons.d/ko-thought-translator.json` 등록 및 누락 설정 초기화 |
| `npm run uninstall:addon` | `node ./scripts/ensure_ko_thought_patch.js --uninstall` | 예 | 매니페스트 등록 및 `ko_translator_settings.json` 제거 |
| `npm run rollback` | `node ./scripts/ensure_ko_thought_patch.js --rollback` | 예 | Extenra 호스트를 보존한 채 이 플러그인의 매니페스트·설정 제거 |

> `install:loader`와 `uninstall:loader`는 각각 `install:addon`과 `uninstall:addon`의 별칭입니다.

## 호스트 수명주기 CLI (`scripts/ensure_ko_thought_patch.js`)

백그라운드 데몬 없이 명시적으로 실행되며 `app.asar`를 절대 수정하지 않습니다.

| 플래그 | 별칭 | 종료 코드 (정상 / 오류) | 동작 |
| --- | --- | :---: | --- |
| `--status` | *(인자 없을 때 기본값)* | `0` / `1` | 파일 변경 없이 JSON 상태 보고서 출력 |
| `--install` | `--register` | `0` / `1` | `<appDir>/addons.d/ko-thought-translator.json` 검증·등록, `<appDir>/ko_translator_settings.json` 부재 시 초기화 |
| `--uninstall` | `--unregister` | `0` / `1` | `<appDir>/addons.d/ko-thought-translator.json` 및 `<appDir>/ko_translator_settings.json` 삭제 |
| `--rollback` | — | `0` / `1` | `--uninstall`과 동일하게 플러그인 정리 후 `status: "MANIFEST_REMOVED_HOST_PRESERVED"` 반환 |
| `--help` | `-h` | `0` / `1` | CLI 사용법 요약 출력 후 파일 변경 없이 즉시 종료 |

### `--status` JSON 출력 필드

| 필드 | 자료형 | 의미 |
| --- | --- | --- |
| `version` | string | `package.json`의 플러그인 SemVer |
| `manifestSchema` | string | `"AddonManifest.v4"` (Extenra v6.1.0+ v4 전용) |
| `patchMarker` | string | 호스트 프로필 마커 |
| `pluginEnabled` | boolean | `~/.gemini/config/config.json` 읽기 전용 확인 결과(명시적 비활성 또는 손상 시 `false`) |
| `manifestRegistered` | boolean | 등록된 매니페스트가 계약 및 머클 해시 검증을 통과했는지 여부 |
| `manifestValidation` | object | `{ ok: boolean, reason?: string }` |
| `addonHostInstalled` | boolean | Extenra 로더 스크립트 존재 여부 |
| `addonHostVersion` | string \| null | 감지된 Extenra 호스트 버전 |
| `addonHostCompatible` | boolean | `addonHostVersion >= minHostVersion`(`6.1.0`) 충족 여부 |
| `asarLoaderInstalled` | boolean | `addonHostInstalled`와 동일한 호환성 별칭 |
| `settings` | object \| null | 유효할 때 파싱된 `ko_translator_settings.json` |
| `settingsCorrupted` | boolean | `ko_translator_settings.json` 엄격 검증 실패 여부 |
| `settingsError` | string \| null | `settingsCorrupted`가 `true`일 때의 검증 오류 메시지 |

## Userscript 빌더 (`scripts/build-userscript.js`)

`addon-manifest.v4.json`의 `permissions.net.httpsHosts`를 읽어 Extenra의 `addon-host --build-addon-userscript`를 `--grant-xhr`, 모든 `--connect` 호스트, 자동 업데이트 URL, 그리고 SRI(`#sha256=`) 고정 `--host-lib-url` / `--host-lib-sha256`와 함께 호출합니다.

| 플래그 | 필수 | 기본값 | 설명 |
| --- | :---: | --- | --- |
| `--out-dir <path>` | 아니오 | `dist/userscript` | `.user.js` 및 `.meta.js` 출력 디렉터리 |
| `--manifest <path>` | 아니오 | `addon-manifest.v4.json` | 원본 `AddonManifest.v4` 파일 경로 |
| `--update-base-url <url>` | 아니오 | `https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download` | `@updateURL` 및 `@downloadURL` 기본 URL |
| `--host-lib-url <url>` | 아니오 | `https://github.com/jaeseongs95/extenra/releases/download/v6.1.0/antigravity-remote-host.lib.js` | `@require` Extenra 원격 호스트 라이브러리 공개 HTTPS URL |
| `--host-lib-sha256 <hex>` | 아니오 | `v6.1.0` 공식 64자리 SHA-256 | `@require` SRI 고정용 `#sha256=` 해시 |
| `--host-lib-file <path>` | 아니오 | — | 로컬 호스트 라이브러리 파일에서 SHA-256을 직접 계산해 고정 |
| `--extenra-bin <path>` | 아니오 | `../extenra/bin/addon-host.js` | Extenra `addon-host.js` 실행 파일 경로 |

### Userscript 빌더 오류 코드

| 코드 | 종료 | 의미 |
| --- | :---: | --- |
| `ERR_UNSUPPORTED_NODE_VERSION` | `1` | 실행 중인 Node.js 런타임이 최소 요구 버전(`>= 24.0.0`) 미만임 |
| `ERR_MISSING_OUT_DIR` | `1` | `--out-dir` 인자 누락 또는 빈 문자열 |
| `ERR_EMPTY_MANIFEST_HTTPS_HOSTS` | `1` | 매니페스트의 `permissions.net.httpsHosts`가 비어 있음 |
| `ERR_INVALID_CONNECT_HOST` | `1` | 매니페스트의 `permissions.net.httpsHosts` 호스트명이 안전한 도메인 형식을 위반함 |
| `ERR_INVALID_UPDATE_BASE_URL` | `1` | `--update-base-url`이 안전한 HTTPS URL 규격을 위반함 |
| `ERR_INVALID_HOST_LIB_URL` | `1` | `--host-lib-url`이 안전한 공개 HTTPS URL 규격을 위반함 |
| `ERR_INVALID_HOST_LIB_SHA256` | `1` | `--host-lib-sha256`이 64자리 16진수 SHA-256 형식이 아님 |
| `ERR_EXTENRA_BIN_NOT_FOUND` | `1` | Extenra `addon-host.js` 파일을 찾지 못함 |
| `ERR_USERSCRIPT_BUILD_FAILED` | `1` | Extenra 빌더 실패 또는 `astViolations`가 0이 아님 |
| `ERR_INVALID_USERSCRIPT_HEADER` | `1` | 생성 파일에 유효한 `==UserScript==` 헤더가 없음 |
| `ERR_USERSCRIPT_VERSION_MISMATCH` | `1` | `@version`이 매니페스트 `version`과 불일치 |
| `ERR_MISSING_HOST_LIB_SRI` | `1` | 생성 파일 `@require`에 기대한 `#sha256=` SRI 고정 해시가 누락됨 |
| `ERR_MISSING_GRANT_GM_XHR` | `1` | `@grant GM_xmlhttpRequest` 헤더 누락 |
| `ERR_MISSING_CONNECT_HOST` | `1` | 매니페스트 `httpsHosts` 중 `@connect` 누락 발생 |
| `ERR_MISSING_UPDATE_URL` / `ERR_MISSING_DOWNLOAD_URL` | `1` | 자동 업데이트 URL이 `--update-base-url`과 불일치 |

## 릴리즈 패키저 (`scripts/pack-release.js`)

Extenra `v6.1.0+` 신뢰 자동 업데이트 검증용 결정적 POSIX USTAR 아카이브(`antigravity-ko-translator-v<version>.tar.gz`), SRI 고정 Userscript(`.user.js`, `.meta.js`), 표준 소문자 `SHA256SUMS.txt`를 생성합니다.

| 플래그 | 필수 | 기본값 | 설명 |
| --- | :---: | --- | --- |
| `--out-dir <path>` | 아니오 | `dist/release` | 릴리즈 자산 출력 디렉터리 |
| `--skip-userscript` | 아니오 | *(미지정 시 포함)* | Userscript 자산 생성을 생략하고 `.tar.gz`와 `SHA256SUMS.txt`만 생성 |
| `--skip-bundle-check` | 아니오 | *(미지정 시 검증)* | 패키징 전 `src/` 머클 SHA-256 재검증 생략 |
| `--update-base-url <url>` | 아니오 | `https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download` | Userscript `@updateURL` / `@downloadURL` 기본 URL |
| `--host-lib-url <url>` | 아니오 | `v6.1.0` 공식 URL | Userscript `@require` 호스트 라이브러리 URL |
| `--host-lib-sha256 <hex>` | 아니오 | `v6.1.0` 공식 SHA-256 | Userscript `@require` SRI 고정 해시 |
| `--host-lib-file <path>` | 아니오 | — | 로컬 호스트 라이브러리 파일 기반 SRI 고정 |
| `--extenra-bin <path>` | 아니오 | `../extenra/bin/addon-host.js` | Userscript 빌드에 사용할 Extenra `addon-host.js` 경로 |

### 릴리즈 패키저 오류 코드

| 코드 | 종료 | 의미 |
| --- | :---: | --- |
| `ERR_UNSUPPORTED_NODE_VERSION` | `1` | 실행 중인 Node.js 런타임이 최소 요구 버전(`>= 24.0.0`) 미만임 |
| `ERR_MISSING_OUT_DIR` | `1` | `--out-dir` 인자 누락 또는 빈 문자열 |
| `ERR_RELEASE_VERSION_MISMATCH` | `1` | `package.json`과 `addon-manifest.v4.json`의 `version` 불일치 |
| `ERR_RELEASE_PLUGIN_ID_MISMATCH` | `1` | 매니페스트 `pluginId`가 `ko-thought-translator`가 아님 |
| `ERR_RELEASE_MANIFEST_INVALID` | `1` | 매니페스트 계약 검증 실패 |
| `ERR_LEGACY_RENDERER_BUNDLE_FORBIDDEN` | `1` | 구형 단일 번들 파일이 잔존함 |
| `ERR_RELEASE_MISSING_DIR` / `ERR_RELEASE_NON_DIRECTORY` | `1` | 필수 패키징 디렉터리(`host`, `scripts`, `skills`, `src`, `vendor`) 누락 또는 비디렉터리 |
| `ERR_RELEASE_SYMLINK_FORBIDDEN` | `1` | 패키징 대상 파일 또는 디렉터리에 심볼릭 링크·정션 포함 |
| `ERR_RELEASE_HARDLINK_FORBIDDEN` | `1` | 패키징 대상 파일에 다중 하드링크(`nlink > 1`) 포함 |
| `ERR_RELEASE_PATH_COLLISION` | `1` | 아카이브 엔트리 간 대소문자 무시 중복 또는 파일·디렉터리 접두사 경로 충돌 감지 |
| `ERR_RELEASE_UNSAFE_ENTRY_PATH` / `ERR_TAR_PATH_TOO_LONG` | `1` | 아카이브 엔트리 경로가 안전 규격 또는 USTAR 길이 제한 위반 |

## 공개 텍스트 위생 검사기 (`scripts/check-public-text-hygiene.js`)

공개 커밋 메시지, Pull Request 제목·본문, 릴리즈 노트, 공개 마크다운 문서에 내부 감사 식별자, 내부 프로덕션 모듈·심볼·라인 표기, 제어문자, 로컬 워크스테이션 경로, 미완료 검증 표기가 포함되었는지 검사하고 JSON 요약(`{ ok, scanned, violationCount, violations }`)을 출력합니다. 위반이 1건 이상이거나 인자가 잘못되면 종료 코드 `1`을 반환하고, 위반이 `0`건이면 종료 코드 `0`을 반환합니다.

| 플래그 | 필수 | 기본값 | 설명 |
| --- | :---: | --- | --- |
| `--release-notes` | 아니오 | *(단독 실행 시 기본 포함)* | `docs/releases/RELEASE_NOTES_v*.md` 전체 검사 |
| `--public-docs` | 아니오 | *(단독 실행 시 기본 포함)* | `README.md`, `SECURITY.md` 및 `docs/**/*.md` 공개 문서 검사 |
| `--file <path>` | 아니오 | — | 지정한 로컬 텍스트 파일을 `--kind` 규칙으로 검사(반복 지정 가능) |
| `--env-var <name>` | 아니오 | — | 지정한 환경변수 문자열 값을 `--kind` 규칙으로 검사(반복 지정 가능) |
| `--commit-range <range>` | 아니오 | — | `git log <range>` 범위 내 커밋 메시지를 `commit` 규칙으로 검사 |
| `--before-sha <sha>` | 아니오 | — | `--after-sha`와 함께 지정해 CI `push` 이벤트 커밋 범위 검사(신규 브랜치 0-SHA 포함) |
| `--after-sha <sha>` | 아니오 | — | `--before-sha`와 함께 지정할 대상 40자리 커밋 SHA |
| `--kind <kind>` | 아니오 | `release-note` | `--file`·`--env-var`에 적용할 검사 프로필 (`release-note` \| `pr` \| `commit` \| `doc`) |

### 위생 검사기 오류 코드

| 코드 | 종료 | 의미 |
| --- | :---: | --- |
| `ERR_UNSUPPORTED_NODE_VERSION` | `1` | 실행 중인 Node.js 런타임이 최소 요구 버전(`>= 24.0.0`) 미만임 |
| `ERR_INVALID_CLI_ARG` | `1` | 값이 필요한 CLI 플래그의 인자가 누락되었거나 비어 있음 |
| `ERR_UNKNOWN_CLI_ARG` | `1` | 지원하지 않는 CLI 플래그가 전달됨 |
| `ERR_INVALID_HYGIENE_KIND` | `1` | `--kind` 값이 허용된 프로필(`release-note`, `pr`, `commit`, `doc`)이 아님 |
| `ERR_INCOMPLETE_PUSH_SHA_PAIR` | `1` | `--before-sha`와 `--after-sha` 중 하나만 단독 지정됨 |
| `ERR_INVALID_GIT_RANGE` | `1` | `--commit-range` 인자가 허용된 Git 참조 범위 형식을 위반함 |
| `ERR_INVALID_COMMIT_SHA` | `1` | `--before-sha` 또는 `--after-sha`가 유효한 40자리 16진수 SHA가 아님 |
| `ERR_GIT_BINARY_NOT_FOUND` | `1` | `PATH` 환경변수에서 실행 가능한 `git` 바이너리를 찾지 못함 |
