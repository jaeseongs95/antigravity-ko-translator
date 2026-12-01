# Manifest Reference (`addon-manifest.v3.json`)

[한국어](manifest.ko.md) · [Documentation Index](../guide.md)

Exact contract specification for `addon-manifest.v3.json` and the validation rules enforced by `host/addon-registry.js` and Extenra (`>= 3.7.0`).

## Identity and Compatibility Fields

| Field | Value | Description |
| --- | --- | --- |
| `schemaVersion` | `3` | `AddonManifest.v3` schema version |
| `apiVersion` | `3` | `AddonContextV3` runtime API version |
| `pluginId` | `"ko-thought-translator"` | Unique plugin identifier |
| `trustLevel` | `"trusted"` | Required for `settingsBridge`, `document-transform`, and loopback access |
| `compatibility.hostProfile` | `"antigravity-desktop"` | Primary host profile |
| `compatibility.hostProfiles` | `["antigravity-desktop", "antigravity-remote-web"]` | Supported Extenra host profiles |
| `compatibility.surfaces` | `["desktop", "remote-web"]` | Supported runtime surfaces |
| `compatibility.minHostVersion` | `"3.7.0"` | Minimum Extenra SemVer |
| `capabilities` | `["renderer"]` | Renderer-only; `mainHook` is forbidden |
| `entry.rendererScript` | `"dist/renderer.js"` | Single deterministic bundle path confined inside plugin directory |
| `update` | `{ "github": "jaeseongs95/antigravity-ko-translator", "checksumAsset": "SHA256SUMS.txt", "channel": "stable" }` | Trusted GitHub Release source metadata for Extenra v3.7.0+ auto-updates |
| `loadOrder` | `200` | Deterministic mount order |

## Permissions Matrix

| Permission Scope | Declared Value | Purpose |
| --- | --- | --- |
| `permissions.ui` | `toasts`, `overlays`, `commands`, `statusItems`, `settingsPages`, `canvas`: `true`; `dialogs`: `false` | Status bar button, settings page, commands, and Shadow DOM modal |
| `permissions.storage` | `{ "maxBytes": 65536, "namespace": "ko-thought-translator" }` | Isolated host storage for Remote Web settings |
| `permissions.secrets` | `{ "maxKeys": 8, "maxBytes": 16384, "allowRead": false }` | Write-only secret vault for External Cloud API keys |
| `permissions.services.consume` | `["host.statusbar"]` | Consumes shared host status bar service |
| `permissions.net.httpsHosts` | `translate.googleapis.com`, `api.openai.com`, `api.anthropic.com`, `generativelanguage.googleapis.com`, `openrouter.ai`, `api.deepseek.com`, `api.groq.com`, `api.x.ai`, `api.mistral.ai`, `api.together.xyz` | Pre-declared public HTTPS translation hosts (also emitted as Userscript `@connect`) |
| `permissions.net.userApprovedHttps` | `true` | Allows user-approved custom HTTPS endpoints |
| `permissions.net.localLoopback` | `[11434]` | Permits local LLM loopback requests on port `11434` only |
| `permissions.dom.documentTransform` | `true` | Permits read-only DOM localization overlay |

## `settingsBridge`, `uiSlots`, and `isolation`

| Section | Contract |
| --- | --- |
| `settingsBridge` | `{ "fileName": "ko_translator_settings.json", "maxBytes": 65536 }` (reserved/DOS filenames rejected) |
| `uiSlots[0]` | `slot: "document-transform"`, `slotId: "ko-translator.native-app"`, `scope: "native-host-only"`, `shadow: false`, `exclusive: false` |
| `uiSlots[1]` | `slot: "modal"`, `slotId: "ko-translator.quick-settings-modal"`, `scope: "addon-owned-slot"`, `shadow: true`, `exclusive: false` |
| `isolation` | `noTranslate: false`, `i18nSelfManaged: true`, `respectsNoTranslate: true`, `storageNamespace: "ko-thought-translator"`, `ipcChannelPrefix: "ko-translator:"` |

## Manifest Contract Validation Codes (`host/addon-registry.js`)

| Reason Code | Condition |
| --- | --- |
| `MANIFEST_NOT_FOUND` | Registered manifest file does not exist in `addons.d/` |
| `ERR_INCOMPATIBLE_HOST_PROFILE` | Host profile is not listed in `hostProfiles` or is excluded via `excludeHostProfiles` |
| `ERR_INVALID_HOST_PROFILES` | `compatibility.hostProfiles` is empty or malformed |
| `ERR_HOST_VERSION_TOO_OLD` | Installed Extenra version is below `minHostVersion` (`3.7.0`) |
| `ERR_INVALID_UPDATE_METADATA` | `update` metadata contains an invalid GitHub slug, unsafe asset filename, unknown property, or unsupported channel |
| `ERR_ENTRY_ESCAPES_PLUGIN_DIR` | `entry.rendererScript` resolves outside the plugin directory |
| `ERR_MAIN_HOOK_FORBIDDEN_IN_V2_PLUGIN` | Manifest declares `mainHook` capability or `mainHookScript` |
| `ERR_RESTRICTED_SETTINGS_BRIDGE_FORBIDDEN` | `trustLevel: "restricted"` combined with `settingsBridge` |
| `ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN` | `trustLevel: "restricted"` combined with `permissions.net.localLoopback` |
| `ERR_INVALID_SETTINGS_BRIDGE` | Reserved filename (e.g., `trust-policy.json`) or Windows DOS device name (`nul.json`, `con.json`, `com1.json`, `lpt9.json`) |
| `ERR_DOCUMENT_TRANSFORM_CANNOT_USE_SHADOW` | `document-transform` slot declares `shadow: true` |
| `ERR_DOCUMENT_TRANSFORM_SCOPE_REQUIRED` | `document-transform` slot does not declare `scope: "native-host-only"` |
| `ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE` | `document-transform` slot lacks `isolation.respectsNoTranslate: true` |
