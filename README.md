# Antigravity 2.0 Korean Thought & UI Translator (`v3.2.11`)

[한국어 README](./README.ko.md) | [Release Notes (`v3.2.11` EN/KO)](./RELEASE_NOTES_v3.2.11.md) | [Architecture](./docs/ARCHITECTURE.md) | [Test Matrix](./docs/TEST_CASES.md)

Clean-slate, renderer-only Korean localization plugin for **Antigravity 2.0 Desktop Native App & Remote Web (`antigravity.google.com/r/...`)**, built for **[Extenra](https://github.com/jaeseongs95/extenra) `v3.3.0+`** under the **`AddonManifest.v3`** API-First architecture (zero `mainHook`, zero `app.asar` direct patching, zero Sidecar `AUX_PANE`, Desktop & Remote Web parity via `AddonContextV3`).

### Highlights in v3.2.11
- **Wave 6 Security Re-Audit Remediation (`I-0052` — MEDIUM 1 / LOW 2)**:
  - **W6-01 (MEDIUM — `SEC-05` Alias Bypass)**: Unified `BUILTIN_PROVIDER_IDS` and `PROVIDER_ALIAS_MAP` in `src/adapters/translators/provider-constants.js` and blocked all 11 built-in aliases (`google`, `gtx`, `local`, `llm`, `ollama`, `cloud`, `api`, `openai`, `claude`, `anthropic`, `gemini`) across `validateCustomProviderSpec()`, `host/config-store.js`, and `src/runtime/bootstrap.js` so custom providers can never shadow or delete built-in providers.
  - **W6-02 (LOW)**: Scoped port-11434 `fallback-loopback` routing in `host-capability-adapter.js` strictly to `v3Ctx.env.surface === 'remote-web'`, failing closed (`ERR_NET_LOOPBACK_NOT_ALLOWED`) whenever Desktop disables `hasLocalLoopback`.
  - **W6-03 (LOW)**: Hardened `areSecretHeadersAllowedForUrl()` to fail closed on malformed/unknown `secretHeaders` descriptors and added `validateCustomProviderSpec()` pre-validation for `customProviders` in `v3Ctx.storage` (`sanitizeStoredSettings()`) (**20 suites / 126 tests, 0 skipped**).

### Highlights in v3.2.10
- **Security Audit Remediation (`I-0052` — HIGH 1 / MEDIUM 3 / LOW 3)**:
  - **SEC-01 (HIGH) — 1st-Party Cloud API Preset & Secret Host Binding**: Bound `openai` (`api.openai.com`), `anthropic` (`api.anthropic.com`), and `gemini` (`generativelanguage.googleapis.com`) presets and vault secret keys (`cloud_api_key_*`) to their official HTTPS hostnames in both `cloud-api.js` and `host-capability-adapter.js`, unconditionally reset `cloudUrlInput` on preset switch in `quick-settings-ui.js`, and blocked `autoLoadModels` on host mismatch.
  - **SEC-02 (MEDIUM) — WeakMap-Owned Attribute Restoration**: Replaced untrusted DOM `[data-agy-orig-attr]` JSON parsing in `ui-localizer.js` with a private closure `WeakMap` plus `['placeholder', 'title', 'aria-label']` whitelist, string validation, and host-ignored guard.
  - **SEC-03 (MEDIUM) — Fail-Closed Extenra Network Policy & Custom-Provider Header Guard**: Removed fail-open `fallbackFetch` bypass on `ERR_NET_HOST_NOT_ALLOWED` / `ERR_NET_LOOPBACK_NOT_ALLOWED`, blocked arbitrary loopback ports and unlisted HTTPS hosts in host-managed mode, and forbade `Content-Type` overrides in `custom-provider.js`.
  - **SEC-04 (MEDIUM) — Userscript `GM_xmlhttpRequest` Redirect SSRF Guard**: Forwarded `redirect: 'error'` in `gm-fetch.js` and rejected `3xx` statuses or redirected `res.finalUrl` responses with `ERR_REDIRECT_DISALLOWED`.
  - **SEC-05..07 (LOW) — Defense-in-Depth Hardening**: Reserved `'cloud-api'` in `validateCustomProviderSpec()`, added `permissions: { contents: read }` and 40-char commit SHA pinning to `.github/workflows/ci.yml`, and blocked RFC 8215 NAT64 `64:ff9b:1::/48` plus `localhost.localdomain` / `*.localdomain` in `endpoint-validator.js` (**20 suites / 123 tests, 0 skipped**).

### Highlights in v3.2.9
- **End-to-End Runtime, DOM, Dictionary, Network & Bundle Optimization**:
  - **Bundle size -44.7%**: Enabled deterministic `esbuild` minification (`keepNames: true`), reducing `dist/renderer.js` from `540.5 KB` to `~298.7 KB` with `0` Extenra AST violations.
  - **4.2× faster UI localization steady-state scans**: Cheap-first ordering, per-pass parent exclusion memoization, TreeWalker tag/no-attribute fast pruning, and `localizeAttributesInRoot` pre-lookup skipping.
  - **4.9× faster pattern-miss / 2.8× faster pattern-hit dictionary matching**: Pure-Korean fast-reject guard, digit/first-character dispatch, `Map` O(1) tool-clause lookup, precompiled regex constants, and LRU promotion in `dictionary-port`.
  - **10.7× faster plain-paragraph DOM tokenization**: Zero-clone fast-path in `dom-tokenizer.js`, zero-`new RegExp` / symbol-guarded `text-tokenizer.js`, and snapshot-first early exit in `thinking-translator.js`.
  - **Lower observer & network overhead**: Removed unused `'style'`/`'aria-hidden'` from `MutationObserver.attributeFilter`, eliminated duplicate `scanTriggerButtonsSync` calls across `observer-scheduler`/`bootstrap`/`thinking-translator`, cached `ensureStyleElement`, and added reference-counted `AbortSignal`-aware shared inflight deduplication, O(1) queue compaction, LRU cache promotion, and codepoint-sorted `hydrateCache` in `translation-service.js` (**19 suites / 118 tests, 0 skipped**).

### Highlights in v3.2.8
- **Rule 7 Test Rigor & Behavioral Verification Hardening (`I-0051`)**: Replaced all coverage-padding, tautological assertions, substring mocks, and silent CI skip paths with strict behavioral invariant tests across `observer-scheduler`, `thinking-translator`, `trigger-controller`, `ui-localizer`, `disposable-registry`, `host-capability-adapter`, `bootstrap`, `quick-settings-ui`, `desktop-dom-chromium`, `addon-manifest`, `architecture-boundaries`, and `scripts/ensure_ko_thought_patch.js`, plus updated `docs/TEST_CASES.md` to all **19 suites / 115 tests (0 skipped, 5/5 mutation spot-checks killed, SonarQube 0 issues / A/A/A / 98.5% coverage)**.

### Highlights in v3.2.7
- **Zero-Exclusion SonarQube Policy & Guard Test (`I-0050`, `I-0046`)**: Removed all exclusion/inclusion filter directives from `sonar-project.properties`, removed all 4 residual lint-suppression comments (`src/adapters/translators/gm-fetch.js`, `src/index.js`), updated remaining legacy host comment references (`test/unit/v3-sdk-parity.test.js`, `src/index.js`), and added an automated invariant test in `test/unit/architecture-boundaries.test.js` (**114/114 tests PASS, 0 skipped, SonarQube 0 issues / A/A/A / 98.4% coverage**).

### Highlights in v3.2.6
- **SonarQube Zero-Issue Hardening & 98.2% Coverage (`I-0049`)**: Eliminated all 108 SonarQube findings (**0 Vulnerabilities / A, 0 Bugs / A, 0 Security Hotspots / A, 0 Code Smells / A, 98.2% overall coverage [99.6% line / 94.5% branch / 99.7% new], 0.0% duplication, Quality Gate PASSED**): removed `node:vm` from `scripts/build.js`, fixed all 6 Promise/sort/bitwise bugs, replaced all 99 super-linear `S8786` regular expressions with linear `O(n)` string/bounded helpers, added 4 dedicated unit coverage suites (**113/113 tests, 0 skipped**), and added `sonar-project.properties` (`sonar.verbose=false`, `sonar.log.level=INFO`) + `npm run test:coverage` / `npm run sonar`.

### Highlights in v3.2.5
- **Anthropic Claude 5+ `temperature` Deprecation & Adaptive Thinking Compatibility (`I-0048`)**: Omits the deprecated `temperature` parameter for Anthropic Messages API requests (and OpenAI-compatible `claude-*` models), raises thinking-capable `max_tokens` headroom (probe `512`, translate `2048`), filters Gemini `thought: true` response parts, and adds a defense-in-depth HTTP 400 `temperature` fallback retry with per-model caching across all cloud providers.

### Highlights in v3.2.4
- **Anthropic Live `/v1/models` Query Parameter Fix (`I-0047`)**: Fixes HTTP 400 (`the parameter name is 'lifecycle[]'`) when fetching Claude models by sending the official Anthropic array query parameter `GET /v1/models?limit=100&lifecycle[]=active` instead of bare `lifecycle=active`.

### Highlights in v3.2.3
- **Reproducible Userscript Builder & Full Header Parity (`F2`)**: Adds `scripts/build-userscript.js` (`npm run build:userscript`) emitting `@grant GM_xmlhttpRequest`, all 10 declared `permissions.net.httpsHosts` via `@connect`, and `@updateURL`/`@downloadURL` (`astViolations: 0`), enforced by `test/unit/v3-sdk-parity.test.js`.
- **Full Runtime/Capability Version Parity (`I-0043` / `F3`)**: Synchronizes `src/adapters/antigravity/host-capability-adapter.js` and `scripts/build.js` into the automated version parity test (`test/unit/addon-manifest.test.js`).
- **0-Skip 2-OS Extenra SDK CI (`F6`)**: Checks out sibling `jaeseongs95/extenra` in `.github/workflows/ci.yml` so all 64 tests (including real Extenra v3.3.0+ SDK Desktop/Remote Web & Userscript contract tests) pass with **0 skipped** on both Ubuntu and Windows.

### Highlights in v3.2.2
- **Single-Source Version Parity & Guard (`I-0043`)**: Synchronized `package.json`, `package-lock.json`, `plugin.json`, `addon-manifest.v3.json`, `src/index.js`, `src/runtime/bootstrap.js`, `host/cli.js`, and the `dist/renderer.js` banner to `3.2.2` with an automated regression test in `test/unit/addon-manifest.test.js`.
- **Docs, Skill & Legacy v2 Cleanup (`I-0044`, `I-0046`)**: Brought `README.md`, `README.ko.md`, `docs/ARCHITECTURE.md`, `docs/TEST_CASES.md`, and `skills/ko-thought-translator/SKILL.md` up to date with `AddonManifest.v3`, Extenra `>= v3.3.0`, `cloud-api` + `ctx.secrets`, and all 15 test suites; removed unreferenced `addon-manifest.v2.json`.
- **Git Flow & CI Alignment (`I-0045`)**: Expanded `.github/workflows/ci.yml` to run Ubuntu + Windows CI across `main`, `develop`, `feature/**`, `fix/**`, and `release/**`.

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
