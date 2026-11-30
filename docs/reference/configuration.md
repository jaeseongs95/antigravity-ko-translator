# Configuration Reference

[한국어](configuration.ko.md) · [Documentation Index](../guide.md)

Authoritative schema, defaults, provider aliases, constraints, and validation error codes for `~/.gemini/antigravity/ko_translator_settings.json` (Desktop) and Extenra `ctx.storage` (Remote Web).

## Top-Level Settings Schema

| Key | Type | Default | Constraints | Description |
| --- | --- | --- | --- | --- |
| `schemaVersion` | integer | `1` | Must be `1` | Settings schema version |
| `enabled` | boolean | `true` | Strict boolean | Master switch for all translation and UI localization |
| `translateThinking` | boolean | `true` | Strict boolean | Enable Thinking block translation |
| `showThinking` | boolean | `true` | Strict boolean | Keep Thinking blocks visible |
| `translateStaticUi` | boolean | `true` | Strict boolean | Enable static workbench UI localization |
| `provider` | string | `"google-translate"` | Built-in ID, alias, or `/^[a-z0-9][a-z0-9._:-]{0,63}$/` | Active translation provider |
| `llmConfig` | object | See `llmConfig` below | Validated object | Local LLM adapter configuration |
| `cloudApiConfig` | object | See `cloudApiConfig` below | Validated object; no secret fields | External Cloud API configuration |
| `customProviders` | array | `[]` | Max `16` items; unique non-reserved IDs | Declarative custom HTTP providers |

## Built-in Provider IDs and Reserved Aliases

Custom providers cannot register any canonical built-in ID or built-in alias below.

| Canonical ID | Reserved Aliases |
| --- | --- |
| `google-translate` | `google`, `gtx` |
| `local-llm` | `local`, `llm`, `ollama` |
| `cloud-api` | `cloud`, `api`, `openai`, `claude`, `anthropic`, `gemini` |

## `llmConfig` Object

| Key | Type | Default | Constraints | Description |
| --- | --- | --- | --- | --- |
| `baseUrl` | string | `"http://127.0.0.1:11434"` | Loopback HTTP by default; HTTPS requires `allowRemoteHttps: true`; secret query parameters forbidden | Model server base URL |
| `model` | string | `"gemma3:4b"` | Non-empty string, max `128` chars | Model identifier |
| `apiFormat` | string | `"ollama"` | `"ollama"`, `"openai"` (`"openai-compat"` normalized to `"openai"`) | Request/response protocol |
| `allowRemoteHttps` | boolean | `false` | Strict boolean | Permit non-loopback public HTTPS endpoint |
| `timeoutMs` | integer | `15000` | `1000..120000` | Request timeout in milliseconds |

## `cloudApiConfig` Object

API keys are never stored in `cloudApiConfig`; they are stored exclusively in Extenra `ctx.secrets` (`allowRead: false`) in provider-scoped vault slots.

| Key | Type | Default | Constraints | Description |
| --- | --- | --- | --- | --- |
| `preset` | string | `"openai"` | `openai`, `anthropic`, `gemini`, `openai-compat` (aliases normalized) | Vendor protocol preset |
| `baseUrl` | string | `"https://api.openai.com/v1"` | Public HTTPS non-loopback only; first-party presets pinned to official host | Endpoint base URL |
| `model` | string | `""` | `/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,127}$/` when non-empty | Selected model ID (populated via live `/models` or manual entry) |
| `timeoutMs` | integer | `20000` | `1000..120000` | Request timeout in milliseconds |

### Cloud API Presets

| Preset | Aliases | Default Base URL | Host Pinning | Auth Header |
| --- | --- | --- | --- | --- |
| `openai` | `gpt` | `https://api.openai.com/v1` | `api.openai.com` | `Authorization: Bearer <secret>` |
| `anthropic` | `claude` | `https://api.anthropic.com` | `api.anthropic.com` | `x-api-key: <secret>` |
| `gemini` | `google`, `google-gemini` | `https://generativelanguage.googleapis.com` | `generativelanguage.googleapis.com` | `x-goog-api-key: <secret>` |
| `openai-compat` | `compat`, `openrouter`, `deepseek`, `groq`, `custom` | `https://openrouter.ai/api/v1` | User-approved public HTTPS | `Authorization: Bearer <secret>` |

## `customProviders[]` Item Schema

| Key | Type | Required | Default | Constraints |
| --- | --- | :---: | --- | --- |
| `id` | string | Yes | — | Lowercase slug; cannot match built-in IDs or aliases; unique |
| `label` | string | No | `id` | Control chars stripped; max `80` chars |
| `endpointUrl` | string | Yes | — | Loopback HTTP or public HTTPS (`allowRemoteHttps: true`); no secret query params |
| `method` | string | No | `"POST"` | Must be `"POST"` |
| `headers` | object | No | `{}` | Valid RFC header names; credential, hop-by-hop, `Content-Type`, `Sec-*`, `Proxy-*` headers forbidden |
| `bodyTemplate` | JSON value | Yes | — | Max nesting depth `16`; supports `{{text}}`, `{{sourceLang}}`, `{{targetLang}}` |
| `responsePath` | string | Yes | — | Non-empty dot-separated path; `__proto__`, `prototype`, `constructor` forbidden |
| `allowRemoteHttps` | boolean | No | `false` | Permit public HTTPS endpoint |
| `maxConcurrency` | integer | No | `2` | Bounded positive integer |
| `timeoutMs` | integer | No | `15000` | `1000..120000` |

## Validation and Store Error Codes

| Code | Retryable | Meaning |
| --- | :---: | --- |
| `SETTINGS_LOCK_BUSY` | Yes | Exclusive lock on `ko_translator_settings.json` is held by another writer |
| `SETTINGS_FILE_CORRUPTED` | No | Settings file failed JSON parsing or strict schema validation |
| `ERR_UNSAFE_JSON_PROTO_KEY` | No | JSON input contains `__proto__`, `constructor`, or `prototype` |
| `UNSUPPORTED_SETTINGS_SCHEMA_VERSION` | No | `schemaVersion` is not `1` |
| `INVALID_BOOLEAN_SETTING` | No | One of the four boolean toggles received a non-boolean value |
| `FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG` | No | Plaintext secret field (`apiKey`, `secret`, `token`, etc.) supplied in `cloudApiConfig` |
| `FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS` | No | Credential header supplied inside `customProviders[].headers` |
| `FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS` | No | Secret-like query parameter found in `customProviders[].endpointUrl` |
| `FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL` | No | Secret-like query parameter found in `llmConfig.baseUrl` |
| `ERR_CLOUD_API_HTTPS_REQUIRED` | No | Cloud API URL is not a public non-loopback `https://` endpoint |
| `ERR_CLOUD_API_HOST_MISMATCH` | No | First-party Cloud API preset URL does not match its pinned official hostname |
| `TOO_MANY_CUSTOM_PROVIDERS` | No | `customProviders` contains more than `16` items |
| `DUPLICATE_CUSTOM_PROVIDER_ID` | No | Two `customProviders` entries share the same normalized `id` |
