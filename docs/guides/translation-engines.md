# Configure Translation Engines

[한국어](translation-engines.ko.md) · [Documentation Index](../guide.md)

This guide explains how to configure the three built-in translation engines (**Google Translate**, **Local LLM**, **External Cloud API**) and declarative **Custom HTTP Providers** in an installed plugin.

## Prerequisites
- Plugin installed and approved on Antigravity Desktop or Remote Web (see [Installation Guide](installation.md)).
- For Local LLM: a running Ollama or OpenAI-compatible server on `http://127.0.0.1:11434` (or an approved HTTPS endpoint).
- For External Cloud API: an API key from OpenAI, Anthropic, Google Gemini, or an OpenAI-compatible provider.

## Procedure 1: Switch engines via Quick Settings

1. Click the status bar button (`번역:구글`, `번역:LLM`, `번역:API`, or `번역:꺼짐`) to open the centered Quick Settings modal.
2. Select one of the engine cards: **구글 번역**, **로컬 LLM**, or **외부 API**.
3. Save the settings. The translator invalidates cached translations for the previous provider and re-translates visible Thinking blocks.
4. For a one-step toggle between Google Translate and Local LLM, use `Shift+Click` on the status bar button or invoke the `toggle-engine` host command.

## Procedure 2: Connect a Local LLM (Ollama or OpenAI-compatible)

1. Start your local model server (for example, `ollama serve` on `http://127.0.0.1:11434`) and pull a translation-capable model such as `gemma3:4b`.
2. Open Quick Settings and select **로컬 LLM**.
3. Set **API Format** to `ollama` or `openai`, set **Base URL** (`http://127.0.0.1:11434`), and enter the **Model** name.
4. Click **연결 테스트** to verify connectivity before saving.
5. To use a remote HTTPS LLM server instead of loopback, enable `allowRemoteHttps: true` in `llmConfig` and approve the HTTPS host in Extenra.

## Procedure 3: Connect an External Cloud API

1. Open Quick Settings and select **외부 API**.
2. Choose a provider preset:
   - **OpenAI**: fixed to `https://api.openai.com/v1`
   - **Anthropic (Claude)**: fixed to `https://api.anthropic.com`
   - **Google Gemini**: fixed to `https://generativelanguage.googleapis.com`
   - **OpenAI 호환**: customizable public HTTPS endpoint (default `https://openrouter.ai/api/v1`)
3. Paste your API key and save it into the Extenra host secrets vault (`ctx.secrets`, write-only). The key is never stored in `ko_translator_settings.json` or `localStorage`.
4. Click **모델 불러오기** to fetch actively served text models directly from the provider's `/models` endpoint, or pick `직접 입력...` to enter a model ID manually.
5. Click **연결 테스트**, then save settings.

> Switching between official first-party presets automatically resets the endpoint URL to that provider's official HTTPS origin so credentials remain isolated per vendor.

## Procedure 4: Register a Declarative Custom HTTP Provider

1. Add an entry to the `customProviders` array in `~/.gemini/antigravity/ko_translator_settings.json` (up to 16 entries).
2. Use a unique `id` that does not collide with built-in provider IDs or aliases (see [Configuration Reference](../reference/configuration.md)).
3. Specify `endpointUrl` (loopback HTTP by default, or HTTPS with `allowRemoteHttps: true`), `method: "POST"`, `bodyTemplate` using `{{text}}`, `{{sourceLang}}`, and `{{targetLang}}`, and a dot-separated `responsePath`. Do not place credentials in `headers` or URL query strings.
4. Set `"provider"` to your custom provider's `id` and verify with `npm run status`.

Example `customProviders` entry:

```json
{
  "id": "my-local-translator",
  "label": "Local Translator Service",
  "endpointUrl": "http://127.0.0.1:11434/translate",
  "method": "POST",
  "bodyTemplate": {
    "text": "{{text}}",
    "source": "{{sourceLang}}",
    "target": "{{targetLang}}"
  },
  "responsePath": "data.translatedText",
  "allowRemoteHttps": false,
  "maxConcurrency": 2,
  "timeoutMs": 15000
}
```

## Verification

1. Run `npm run status` on Desktop and confirm `settingsCorrupted: false` and the expected `settings.provider` value.
2. Open a Thinking block in Antigravity or click **지금 다시 번역** in Quick Settings and confirm translated Korean output appears without error banners.

## Troubleshooting

| Symptom / Error Code | Cause | Resolution |
| --- | --- | --- |
| `ERR_CLOUD_API_HTTPS_REQUIRED` | Cloud API base URL uses HTTP or a loopback/private address | Use a public `https://` endpoint |
| `ERR_CLOUD_API_HOST_MISMATCH` | Official first-party preset points to a non-official hostname | Reset the URL to the official preset origin or choose `openai-compat` |
| `ERR_NET_HOST_NOT_ALLOWED` | Target HTTPS host is not in `addon-manifest.v3.json` `httpsHosts` or user-approved hosts | Approve the host in Extenra or use a pre-declared provider host |
| `ERR_NET_LOOPBACK_NOT_ALLOWED` | Local loopback port other than `11434` or disallowed surface policy | Bind local LLM to `127.0.0.1:11434` and verify Extenra host loopback capability |
| `FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG` | Plaintext API key field written into `ko_translator_settings.json` | Remove the plaintext key from JSON and store it via Quick Settings (`ctx.secrets`) |
