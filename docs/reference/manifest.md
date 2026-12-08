# 매니페스트 레퍼런스 (`addon-manifest.v3.json`)

[문서 목차](../guide.md)

`addon-manifest.v3.json`의 정확한 계약 명세와 `host/addon-registry.js` 및 Extenra(`>= 5.0.0`)가 강제하는 검증 코드입니다.

## 식별 및 호환성 필드

| 필드 | 값 | 설명 |
| --- | --- | --- |
| `schemaVersion` | `3` | `AddonManifest.v3` 스키마 버전 |
| `apiVersion` | `3` | `AddonContextV3` 런타임 API 버전 |
| `pluginId` | `"ko-thought-translator"` | 고유 플러그인 식별자 |
| `trustLevel` | `"trusted"` | `settingsBridge`, `document-transform`, 루프백 접근에 필요 |
| `compatibility.hostProfile` | `"antigravity-desktop"` | 기본 호스트 프로필 |
| `compatibility.hostProfiles` | `["antigravity-desktop", "antigravity-remote-web"]` | 지원 Extenra 호스트 프로필 목록 |
| `compatibility.surfaces` | `["desktop", "remote-web"]` | 지원 런타임 표면 |
| `compatibility.minHostVersion` | `"5.0.0"` | 최소 요구 Extenra SemVer |
| `capabilities` | `["renderer"]` | 순수 렌더러 전용(`mainHook` 금지) |
| `entry.rendererScript` | `"dist/renderer.js"` | 플러그인 디렉터리 내부로 격리된 결정적 단일 번들 경로 |
| `update` | `{ "github": "jaeseongs95/antigravity-ko-translator", "checksumAsset": "SHA256SUMS.txt", "channel": "stable" }` | Extenra v5.0.0+ 신뢰 자동 업데이트용 GitHub Release 소스 메타데이터 |
| `loadOrder` | `200` | 결정적 마운트 순서 |

## 권한 매트릭스

| 권한 영역 | 선언 값 | 용도 |
| --- | --- | --- |
| `permissions.ui` | `toasts`, `dialogs`, `overlays`, `commands`, `statusItems`, `settingsPages`, `canvas`: `true` | 상태바 버튼, 설정 페이지, 커맨드, 토스트·확인 다이얼로그, Shadow DOM 모달 |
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
| `settingsBridge` | `{ "fileName": "ko_translator_settings.json", "maxBytes": 65536, "rejectSecrets": true }`(Extenra v5.0.0 기본 거부 정책 정렬, 평문 시크릿 호스트 거부 명시, 예약 파일명·DOS 장치명 거부) |
| `uiSlots[0]` | `slot: "document-transform"`, `slotId: "ko-translator.native-app"`, `scope: "native-host-only"`, `shadow: false`, `exclusive: false` |
| `uiSlots[1]` | `slot: "modal"`, `slotId: "ko-translator.quick-settings-modal"`, `scope: "addon-owned-slot"`, `shadow: true`, `exclusive: false` |
| `isolation` | `noTranslate: false`, `i18nSelfManaged: true`, `respectsNoTranslate: true`, `storageNamespace: "ko-thought-translator"`, `ipcChannelPrefix: "ko-translator:"` |

## 매니페스트 계약 검증 코드 (`host/addon-registry.js`)

| 사유 코드 | 발생 조건 |
| --- | --- |
| `MANIFEST_NOT_FOUND` | `addons.d/`에 등록된 매니페스트 파일이 존재하지 않음 |
| `ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION` | `schemaVersion`이 `3`(`AddonManifest.v3`)이 아님 |
| `ERR_INCOMPATIBLE_HOST_PROFILE` | 호스트 프로필이 `hostProfiles`에 없거나 `excludeHostProfiles`로 제외됨 |
| `ERR_INVALID_HOST_PROFILES` | `compatibility.hostProfiles`가 비어 있거나 형식이 잘못됨 |
| `ERR_HOST_VERSION_TOO_OLD` | 설치된 Extenra 버전이 `minHostVersion`(`5.0.0`) 미만임 |
| `ERR_INVALID_UPDATE_METADATA` | `update` 메타데이터에 잘못된 GitHub 저장소 슬러그, 안전하지 않은 파일명, 알 수 없는 키 또는 미지원 채널이 포함됨 |
| `ERR_ENTRY_ESCAPES_PLUGIN_DIR` | `entry.rendererScript`가 플러그인 디렉터리 외부 경로를 가리킴 |
| `ERR_MAIN_HOOK_FORBIDDEN_IN_V3_PLUGIN` | 매니페스트가 `mainHook` 기능 또는 `mainHookScript`를 선언함 |
| `ERR_RESTRICTED_SETTINGS_BRIDGE_FORBIDDEN` | `trustLevel: "restricted"`와 `settingsBridge`를 함께 선언함 |
| `ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN` | `trustLevel: "restricted"`와 `permissions.net.localLoopback`을 함께 선언함 |
| `ERR_INVALID_SETTINGS_BRIDGE` | 예약 파일명(예: `trust-policy.json`) 또는 Windows DOS 장치명(`nul.json`, `con.json`, `com1.json`, `lpt9.json`) 사용 |
| `ERR_INVALID_SETTINGS_BRIDGE_REJECT_SECRETS` | `settingsBridge.rejectSecrets` 값이 boolean이 아님 |
| `ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW` | `document-transform` 슬롯에 `shadow: true`를 선언함 |
| `ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED` | `document-transform` 슬롯에 `scope: "native-host-only"`가 없음 |
| `ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE` | `document-transform` 슬롯에 `isolation.respectsNoTranslate: true`가 없음 |
