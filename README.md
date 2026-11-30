# Antigravity 2.0 Korean Thought & UI Translator (`v3.2.11`)

[한국어 README](./README.ko.md) | [Release Notes (`v3.2.11` EN/KO)](./RELEASE_NOTES_v3.2.11.md) | [Architecture](./docs/ARCHITECTURE.md) | [Test Matrix](./docs/TEST_CASES.md)

Clean-slate, renderer-only Korean localization plugin for **Antigravity 2.0 Desktop Native App & Remote Web (`antigravity.google.com/r/...`)**, built for **[Extenra](https://github.com/jaeseongs95/extenra) `v3.3.0+`** under the **`AddonManifest.v3`** API-First architecture (zero `mainHook`, zero `app.asar` direct patching, zero Sidecar `AUX_PANE`, Desktop & Remote Web parity via `AddonContextV3`).

### Highlights in v3.2.11
- **Security Hardening**: Unified built-in translation provider identifier reservation (including all built-in aliases), restricted local-loopback fallback routing strictly to Remote Web, hardened outbound credential-header validation, and added pre-persistence validation for custom provider settings in host storage.

### Highlights in v3.2.10
- **Security Hardening**: Bound official first-party Cloud API provider presets and isolated credentials strictly to their official HTTPS domains with automatic endpoint reset on preset switch, isolated UI attribute restoration state inside private in-memory references, enforced fail-closed Extenra network routing and strict Userscript redirect handling, tightened internal network address filtering, and pinned CI workflow permissions and revisions.

### Highlights in v3.2.9
- **End-to-End Runtime, DOM, Dictionary, Network & Bundle Optimization**:
  - **Bundle size -44.7%**: Enabled deterministic minification, reducing `dist/renderer.js` from `540.5 KB` to `~299 KB` with `0` Extenra AST violations.
  - **4.2× faster UI localization steady-state scans**: Cheap-first ordering, per-pass parent exclusion memoization, TreeWalker pruning, and pre-lookup attribute filtering.
  - **2.8×–4.9× faster dictionary matching & 10.7× faster plain-paragraph DOM tokenization**: Pure-Korean fast-reject, digit/first-character dispatch, O(1) tool-clause maps, zero-clone plain-paragraph fast path, and LRU promotion.
  - **Lower observer & network overhead**: Removed unused style/visibility attribute filters, eliminated redundant trigger scans, cached overlay stylesheet injection, and added cancellation-aware shared in-flight request deduplication.

### Highlights in v3.2.8
- **Test Reliability & Verification Improvements**: Strengthened behavioral invariant assertions across DOM mutation guards, in-flight translation cancellation, resource disposal, and real DOM CSS selector matching, and enforced fail-closed Headless Chromium end-to-end verification in CI.

### Highlights in v3.2.7
- **Code Quality Standards & Maintenance**: Configured uniform static analysis across all tracked source and test directories with automated boundary checks and aligned host-integration comments with Extenra `AddonManifest.v3`.

### Highlights in v3.2.6
- **Security Hardening & Code Quality Improvements**: Replaced dynamic script parsing during build validation with static bundler syntax checks, replaced complex text/pattern regular expressions with linear-time parsing helpers, improved asynchronous error handling, and expanded automated test coverage across all modules.

### Highlights in v3.2.5
- **Anthropic Claude 5+ & Adaptive Thinking Compatibility**: Omits the deprecated `temperature` parameter for Anthropic Messages API requests (and OpenAI-compatible `claude-*` models), raises thinking-capable `max_tokens` headroom (probe `512`, translate `2048`), filters internal Gemini reasoning segments, and adds an automatic HTTP 400 `temperature` fallback retry with per-model caching.

### Highlights in v3.2.4
- **Anthropic Live `/v1/models` Query Parameter Fix**: Fixes HTTP 400 when fetching Claude models by sending the official Anthropic array query parameter `GET /v1/models?limit=100&lifecycle[]=active`.

### Highlights in v3.2.3
- **Userscript Packaging & Version Consistency**: Adds `npm run build:userscript` emitting `@grant GM_xmlhttpRequest`, all 10 manifest `@connect` hosts, and `@updateURL`/`@downloadURL` (`0` AST violations), completes runtime version parity checks, and enables zero-skip Extenra SDK verification across Ubuntu and Windows CI.

### Highlights in v3.2.2
- **Maintenance, Documentation & Packaging Alignment**: Synchronized version metadata across package, manifest, runtime, CLI, and bundle outputs with automated drift checks, refreshed docs and plugin skills for `AddonManifest.v3` and Cloud API, removed legacy `addon-manifest.v2.json`, and expanded CI branch coverage.

### Highlights in v3.2.1
- **Zero Hardcoded Cloud Model Presets**: Removed `CLOUD_API_PRESETS` hardcoded model lists; until live models are fetched from a provider, the dropdown displays only the prompt + `직접 입력...` (and any already-saved model for that provider).
- **Actively-Served Text Models Only**: Filters OpenAI, Anthropic (`lifecycle=active`), Google Gemini (`generateContent`), and OpenAI-compatible `/models` responses to exclude retired, deprecated, voice/realtime, image/video, embedding, and duplicate snapshot models.

### Highlights in v3.2.0
- **Live Vendor Model `<select>` Box**: Fetches available models directly from **OpenAI**, **Anthropic**, **Google Gemini**, and **OpenAI-compatible** `/models` endpoints (via `ctx.secrets` + `secretHeaders`) into a clean dropdown with a `직접 입력...` custom option.
- **OpenAI `gpt-6-luna` / `gpt-5*` / `o1`–`o4` Compatibility & Diagnostics**: Uses `max_completion_tokens`, omits `temperature: 0` on reasoning-capable OpenAI models, surfaces sanitized HTTP 4xx/5xx server error details (`[REDACTED]`), and fixes button text wrapping.

### Highlights in v3.1.0
- **External Cloud API Translator (`cloud-api`)**: Supports **OpenAI**, **Anthropic (Claude)**, **Google Gemini**, and **OpenAI-compatible** HTTPS endpoints directly from the Quick Settings modal (`외부 API`).
- **Extenra v3.3.0 `ctx.secrets` + `net.fetch({ secretHeaders })` Integration**: API keys are stored strictly in the Extenra host secrets vault (Desktop OS encryption / Remote Bridge / standalone ephemeral session memory) and injected server-side by the host — never written to `ko_translator_settings.json` or `localStorage`.

### 1-Click Remote Web Install (Public HTTPS Userscript — Zero Private IP / Zero Home PC)
1. Install **Tampermonkey**, **Violentmonkey**, or **Userscripts (iOS/macOS Safari)** in your browser.
2. Click the public HTTPS release link to install with automatic updates and `@require` host runtime:
   - 👉 **[Install ko-thought-translator.user.js](https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download/ko-thought-translator.user.js)**
3. Open `https://antigravity.google.com` — the translator joins the unified Shadow-DOM Addons drawer and coexists cleanly with other modular Userscripts (such as `antigravity-statusbar.user.js`).

### Core Features
- **Real-time Thinking translation** with multi-backtick code/identifier/path preservation (`⟦C0⟧`/`⟦T0⟧`), Korean particle normalization, and Kana/Hanja/leaked-token guards.
- **Static English UI localization** with strict exclusions for code viewers, all 11 D-0042 diff/syntax selectors, terminals, inputs, assistant response bodies, and all host/sibling plugin UI slots (`[data-addon-host-ignore]`, `[data-addon-host-owner]`, `[data-addon-host-slot]`, `[data-addon-host-no-translate]`, `dom.isElementInsideIgnored()`).
- **In-App Statusbar Button + Integrated Settings Page / Commands + Centered Shadow DOM Quick Settings Modal**:
  - 3 built-in engines (**Google Translate**, **Local LLM**, **External Cloud API**) + custom HTTP providers.
  - 4 accessible `role="switch"` slide ON/OFF toggles, live cache count, Retranslate Now, Clear Cache, and corrupted-settings one-click recovery (zero `innerHTML`).
- **Hardened Zero-Interference `AddonManifest.v3` Architecture**:
  - **Zero `app.asar` access, zero `mainHook`, zero Sidecar, zero `hooks.json`**: `app.asar` patching and rollback belong exclusively to [Extenra](https://github.com/jaeseongs95/extenra).
  - **Zero HTML sinks & zero `eval`**: Passes Extenra Chrome Extension MV3 / Trusted Types Acorn AST verification (`0` violations).
  - **Cache-only `localStorage`, zero plaintext API keys, & zero World `998` globals**: Security-sensitive settings never come from `localStorage`, plaintext keys never touch `ko_translator_settings.json`, and `window.__agyKoTranslator` is never exposed under host execution.

## Architecture

```text
addon-manifest.v3.json     # Declarative AddonManifest.v3 contract (Desktop + Remote Web, minHostVersion 3.3.0)
src/
├── core/                  # Pure vendor- & DOM-independent domain (tokenizer, dictionary, cache, registry)
├── adapters/
│   ├── translators/       # google-translate, local-llm, cloud-api (ctx.secrets + live /models), custom-provider, endpoint-validator, gm-fetch
│   └── antigravity/       # Pure read-only DOM overlay, AddonContextV3 host-capability-adapter, 4-switch quick-settings-ui, cache-only storage-port
├── runtime/               # Vendor-neutral createTranslatorRuntime & observer-scheduler
└── index.js               # Single bundle entry -> dist/renderer.js (closure-scoped under AddonContextV3 / addonHost)
host/
├── addon-registry.js      # AddonManifest.v3 validator & addons.d registration (0 app.asar access)
├── config-store.js        # Fail-closed isolated ko_translator_settings.json store (rejects plaintext secrets)
├── paths.js & profiles/   # Profile-driven path resolution (World 998)
└── cli.js                 # Explicit zero-daemon CLI (--status, --install, --uninstall, --rollback)
```

## Installation & Commands

Install real copied files (no symlinks) into `~/.gemini/config/plugins/ko-thought-translator/`, ensure **Extenra `>= v3.3.0`**, register `addon-manifest.v3.json`, and approve SHA-256 trust pinning:

```bash
npm run build            # Build deterministic dist/renderer.js
npm test                 # Verify bundle determinism and run all 15 unit, Extenra SDK v3 parity & Chromium E2E suites
npm run status           # Read-only AddonManifest.v3 & settings status report
npm run install:addon    # Register addon-manifest.v3.json & initialize missing settings file
npm run uninstall:addon  # Unregister manifest and clean ko_translator_settings.json

# In Extenra (>= v3.3.0):
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v3.json
addon-host trust approve ko-thought-translator
addon-host --doctor
addon-host --profile remote-web --doctor
```
