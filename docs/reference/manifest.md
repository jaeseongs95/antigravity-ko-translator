# 매니페스트 레퍼런스 (`addon-manifest.v4.json`)

[문서 목차](../guide.md)

`addon-manifest.v4.json`의 정확한 계약 명세와 `host/addon-registry.js` 및 Extenra(`>= 6.1.0`)가 강제하는 검증 코드입니다.

## 식별 및 호환성 필드

| 필드 | 값 | 설명 |
| --- | --- | --- |
| `schemaVersion` | `4` | `AddonManifest.v4` 스키마 버전 |
| `apiVersion` | `3` | `AddonContextV3` 런타임 API 버전 |
| `pluginId` | `"ko-thought-translator"` | 고유 플러그인 식별자(`host` 및 `host.*` 예약 ID 금지) |
| `trustLevel` | `"trusted"` | `settingsBridge`, `document-transform`, 루프백 접근에 필요 |
| `compatibility.hostProfile` | `"antigravity-desktop"` | 기본 호스트 프로필 |
| `compatibility.hostProfiles` | `["antigravity-desktop", "antigravity-remote-web"]` | 지원 Extenra 호스트 프로필 목록 |
| `compatibility.surfaces` | `["desktop", "remote-web"]` | 지원 런타임 표면 |
| `compatibility.minHostVersion` | `"6.1.0"` | 최소 요구 Extenra SemVer |
| `capabilities` | `["renderer"]` | 순수 렌더러 전용(`mainHook` 금지) |
| `entry.rendererBundle` | `{ "rootDir": "src", "entryFile": "index.js", "format": "cjs" }` | 플러그인 디렉터리 내부로 격리된 네이티브 다중 파일 CJS 번들(`setup(ctx)` / `activate(ctx)`) |
| `integrity.rendererBundleSha256` | `<64자리 소문자 SHA-256>` | `extenra-renderer-bundle-v1` 도메인 머클 무결성 해시(`npm run build`로 동기화) |
| `update` | `{ "github": "jaeseongs95/antigravity-ko-translator", "checksumAsset": "SHA256SUMS.txt", "channel": "stable" }` | Extenra 신뢰 자동 업데이트용 GitHub Release 소스 메타데이터 |
| `loadOrder` | `200` | 결정적 마운트 순서 |

## 권한 매트릭스

| 권한 영역 | 선언 값 | 용도 |
| --- | --- | --- |
| `permissions.ui` | `toasts`, `dialogs`, `overlays`, `commands`, `statusItems`, `settingsPages`: `true`, `canvas`: `false` | 상태바 버튼, Tier-2 선언형 설정 페이지 및 Closed Shadow DOM 모달, 커맨드, 토스트·확인 다이얼로그(미사용 `canvas` 권한 최소 원칙 비활성화) |
| `permissions.storage` | `{ "maxBytes": 65536, "namespace": "ko-thought-translator" }` | 원격 웹 설정용 격리 호스트 스토리지 |
| `permissions.secrets` | `{ "maxKeys": 8, "maxBytes": 16384, "allowRead": false }` | 외부 Cloud API 키용 쓰기 전용 시크릿 금고 |
| `permissions.services.consume` | `["host.statusbar"]` | 공용 호스트 상태바 서비스 소비 |
| `permissions.net.httpsHosts` | `translate.googleapis.com`, `api.openai.com`, `api.anthropic.com`, `generativelanguage.googleapis.com`, `openrouter.ai`, `api.deepseek.com`, `api.groq.com`, `api.x.ai`, `api.mistral.ai`, `api.together.xyz` | 사전 선언된 공개 HTTPS 번역 호스트(Userscript `@connect`로도 동일 방출) |
| `permissions.net.userApprovedHttps` | `true` | 사용자 승인 커스텀 HTTPS 엔드포인트 허용 |
| `permissions.net.localLoopback` | `[11434]` | 로컬 LLM용 루프백 `11434` 포트만 허용 |
| `permissions.dom.documentTransform` | `true` | 읽기 전용 DOM 한글화 오버레이 허용 |

## `settingsBridge`, `uiSlots`, `isolation`

| 섹션 | 계약 |
| --- | --- |
| `settingsBridge` | `{ "fileName": "ko_translator_settings.json", "maxBytes": 65536, "rejectSecrets": true }`(평문 시크릿 호스트 거부 명시, 예약 파일명·DOS 장치명 거부) |
| `uiSlots[0]` | `slot: "document-transform"`, `slotId: "ko-translator.native-app"`, `scope: "native-host-only"`, `shadow: false`, `exclusive: false` |
| `uiSlots[1]` | `slot: "modal"`, `slotId: "ko-translator.quick-settings-modal"`, `scope: "addon-owned-slot"`, `shadow: true`, `exclusive: false` |
| `isolation` | `noTranslate: false`, `i18nSelfManaged: true`, `respectsNoTranslate: true`, `storageNamespace: "ko-thought-translator"`, `ipcChannelPrefix: "ko-translator:"` |

## 매니페스트 계약 검증 코드 (`host/addon-registry.js`)

| 사유 코드 | 발생 조건 |
| --- | --- |
| `MANIFEST_NOT_FOUND` | `addons.d/`에 등록된 매니페스트 파일이 존재하지 않음 |
| `ERR_MANIFEST_CORRUPT` | 매니페스트 파일이 존재하지만 JSON 파싱 또는 기본 구조·안전성 검증에 실패함 |
| `ERR_INVALID_MANIFEST_PATH` | 매니페스트 파일 경로가 비어 있거나 안전하지 않음 |
| `ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION` | `schemaVersion`이 `4`(`AddonManifest.v4`)가 아니거나 구형 `entry.rendererScript`·`integrity.rendererSha256`을 사용함 |
| `ERR_MANIFEST_SCHEMA_INVALID` | `integrity` 객체 또는 `integrity.rendererBundleSha256` 64자리 SHA-256 형식이 잘못됨 |
| `ERR_INVALID_API_VERSION` | `apiVersion`이 `3`이 아님 |
| `ERR_INVALID_PLUGIN_ID` | `pluginId`가 형식 규칙을 위반하거나 예약된 DOS 장치명임 |
| `ERR_FORBIDDEN_PLUGIN_ID` | `pluginId`가 예약된 호스트 네임스페이스(`host` 또는 `host.*`)를 사용함 |
| `ERR_MISSING_DISPLAY_NAME` | `displayName`이 비어 있거나 문자열이 아님 |
| `ERR_INVALID_VERSION` | `version`이 유효한 SemVer 문자열이 아님 |
| `ERR_INVALID_TRUST_LEVEL` | `trustLevel`이 허용된 값(`trusted`, `restricted`)이 아님 |
| `ERR_INVALID_HOST_PROFILES` | `compatibility.hostProfiles`가 비어 있거나 형식이 잘못됨 |
| `ERR_INVALID_EXCLUDE_HOST_PROFILES` | `compatibility.excludeHostProfiles` 형식이 잘못됨 |
| `ERR_INCOMPATIBLE_HOST_PROFILE` | 호스트 프로필이 `hostProfiles`에 없거나 `excludeHostProfiles`로 제외됨 |
| `ERR_INVALID_MIN_HOST_VERSION` | `compatibility.minHostVersion`이 유효한 SemVer가 아님 |
| `ERR_HOST_VERSION_TOO_OLD` | 설치된 Extenra 버전이 `minHostVersion`(`6.1.0`) 미만임 |
| `ERR_MISSING_CAPABILITIES` | `capabilities` 배열이 없거나 비어 있음 |
| `ERR_UNDECLARED_RENDERER_CAPABILITY` | `entry.rendererBundle`을 사용하면서 `capabilities`에 `"renderer"`가 없음 |
| `ERR_MAIN_HOOK_FORBIDDEN_IN_V4_PLUGIN` | 매니페스트가 `mainHook` 기능, `mainHookScript` 또는 `mainHookBundle`을 선언함 |
| `ERR_MISSING_ENTRY` | `entry` 객체가 누락됨 |
| `ERR_MISSING_RENDERER_ENTRY` | `entry.rendererBundle` 객체가 누락됨 |
| `ERR_EMPTY_ENTRY_SCRIPT` | `entry.rendererBundle.rootDir` 또는 `entryFile`이 비어 있음 |
| `ERR_BUNDLE_UNSAFE_PATH` | `entry.rendererBundle.format`이 `"cjs"`가 아니거나 번들 경로가 안전하지 않음 |
| `ERR_RENDERER_BUNDLE_OVERLAP_FORBIDDEN` | `entry.rendererBundle.rootDir`이 플러그인 데이터 디렉터리(`data/`)와 겹침 |
| `ERR_ENTRY_ESCAPES_PLUGIN_DIR` | `entry.rendererBundle` 경로가 플러그인 디렉터리 외부를 가리키거나 예약 경로임 |
| `ERR_ENTRY_SCRIPT_NOT_FOUND` | `entry.rendererBundle` 루트 디렉터리 또는 `entryFile`이 존재하지 않음 |
| `ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH` | 실제 `src/` 머클 SHA-256이 `integrity.rendererBundleSha256`과 불일치함 |
| `ERR_BUNDLE_SNAPSHOT_FAILED` | 모듈 번들 스냅샷 생성 및 무결성 검증 중 예기치 않은 오류가 발생함 |
| `ERR_PLUGIN_DIR_ESCAPES_ROOT` | 플러그인 디렉터리가 허용된 루트 디렉터리 외부를 가리킴 |
| `ERR_PLUGIN_DIR_SYMLINK_ESCAPE` | 플러그인 디렉터리 또는 상위 경로에 심볼릭 링크/NTFS 정션 이탈이 감지됨 |
| `ERR_RELEASE_SYMLINK_FORBIDDEN` | 등록 또는 번들 검사 대상 경로에 심볼릭 링크가 포함됨 |
| `ERR_MISSING_ISOLATION` | `isolation` 객체가 누락됨 |
| `ERR_INVALID_ISOLATION` | `isolation` 필드 타입 또는 네임스페이스/접두사 계약이 잘못됨 |
| `ERR_INVALID_PERMISSIONS` | `permissions` 객체 또는 하위 권한 선언이 스키마를 위반함 |
| `ERR_INVALID_UI_SLOT` | `uiSlots` 항목의 `slot`, `slotId`, `scope`, `shadow` 선언이 잘못됨 |
| `ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW` | `document-transform` 슬롯에 `shadow: true`를 선언함 |
| `ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED` | `document-transform` 슬롯에 `scope: "native-host-only"`가 없음 |
| `ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE` | `document-transform` 슬롯에 `isolation.respectsNoTranslate: true`가 없음 |
| `ERR_RESTRICTED_DOCUMENT_TRANSFORM_FORBIDDEN` | `trustLevel: "restricted"`와 `document-transform` 권한을 함께 선언함 |
| `ERR_RESTRICTED_SETTINGS_BRIDGE_FORBIDDEN` | `trustLevel: "restricted"`와 `settingsBridge`를 함께 선언함 |
| `ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN` | `trustLevel: "restricted"`와 `permissions.net.localLoopback`을 함께 선언함 |
| `ERR_RESTRICTED_SECRETS_FORBIDDEN` | `trustLevel: "restricted"`와 `permissions.secrets`를 함께 선언함 |
| `ERR_INVALID_SETTINGS_BRIDGE` | 예약 파일명(예: `trust-policy.json`) 또는 Windows DOS 장치명(`nul.json`, `con.json`, `com1.json`, `lpt9.json`) 사용 |
| `ERR_INVALID_SETTINGS_BRIDGE_MAX_BYTES` | `settingsBridge.maxBytes`가 허용 범위를 벗어남 |
| `ERR_INVALID_SETTINGS_BRIDGE_REJECT_SECRETS` | `settingsBridge.rejectSecrets` 값이 boolean이 아님 |
| `ERR_INVALID_UPDATE_METADATA` | `update` 메타데이터에 잘못된 GitHub 저장소 슬러그, 안전하지 않은 파일명, 알 수 없는 키 또는 미지원 채널이 포함됨 |
| `ERR_ADDONS_LOCK_BUSY` | `addons.d/` 등록 잠금을 획득하지 못함 |
| `ERR_SETTINGS_NON_DIRECTORY` | 등록 디렉터리 경로의 조상 항목이 디렉터리가 아님 |
| `ERR_SETTINGS_NON_REGULAR_FILE` | 매니페스트 또는 등록 대상 파일이 일반 파일이 아님 |
