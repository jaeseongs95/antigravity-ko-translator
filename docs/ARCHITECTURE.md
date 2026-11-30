# `antigravity-ko-translator` v3.2.3 — `AddonManifest.v3` API-First Architecture (`docs/ARCHITECTURE.md`)

## 1. Overview & Design Principles

`antigravity-ko-translator` `v3.2.3` is a **renderer-only** (`capabilities: ["renderer"]`) Korean Thinking & static UI localization plugin hosted by **[Extenra](https://github.com/jaeseongs95/extenra) (`>= v3.3.0`)** under the **`AddonManifest.v3`** API-First contract. It supports both **Antigravity Desktop (`antigravity-desktop`)** and **Antigravity Remote Web (`antigravity-remote-web`)** from a single deterministic browser bundle (`dist/renderer.js`) with zero `app.asar` direct patching, zero `mainHook`, zero Sidecar `AUX_PANE`, and zero `hooks.json`.

```text
+---------------------------------------------------------------------------------+
| Antigravity Desktop & Remote Web + Extenra (>= v3.3.0, AddonManifest.v3)        |
|                                                                                 |
|  1) Renderer Bundle — dist/renderer.js (esbuild IIFE, World 998 / Remote Web)   |
|     - Composition Root (`src/index.js`) closure-scoped under AddonContextV3 /   |
|       addonHost (ZERO mutable `window.__agyKoTranslator` in host mode)          |
|     - `host-capability-adapter.js`: wraps Extenra `AddonContextV3`              |
|       · `ui.registerStatusItem`, `ui.registerSettingsPage`, `ui.registerCommand`|
|       · `ui.openModal` (`ko-translator.quick-settings-modal`, `shadow: true`)   |
|       · `ctx.secrets` (`allowRead: false`) + `net.fetch({ secretHeaders })`     |
|       · `dom.isElementInsideIgnored()` across Shadow DOM                        |
|       · `settingsBridge` / `ctx.storage` + `lifecycle.onDispose`                |
|     - 3 Built-in Translation Engines + Custom HTTP Providers:                   |
|       · `google-translate` (HTTPS, Userscript `gm-fetch.js` CSP/CORS resilient) |
|       · `local-llm` (Ollama / OpenAI-compatible loopback 127.0.0.1:11434)       |
|       · `cloud-api` (OpenAI, Anthropic, Gemini, OpenAI-compatible + live        |
|         `/models` active-only discovery, zero hardcoded model presets)          |
|     - Read-Only DOM Overlay (`ui-localizer`, `thinking-translator`,             |
|       `trigger-controller`, `dom-tokenizer`) respecting all 11 D-0042 selectors |
|     - `localStorage` strictly confined to translation cache ONLY (`storage-port`)|
|                                                                                 |
|  2) Host Manifest Registry & Isolated Settings Store (`host/*`)                 |
|     - `addon-manifest.v3.json` (`schemaVersion: 3`, `apiVersion: 3`,            |
|       `minHostVersion: "3.3.0"`, `permissions.secrets.allowRead: false`)        |
|     - Fail-closed `proper-lockfile` + atomic rename `ko_translator_settings.json`|
|     - Plaintext API keys strictly rejected from `ko_translator_settings.json`   |
+---------------------------------------------------------------------------------+
```

## 2. Hexagonal Layer Structure

| Layer | Directory / Files | Responsibility |
| --- | --- | --- |
| **Core Domain** | `src/core/{disposable-registry,dictionary-port,provider-registry,text-tokenizer,translation-service}.js` | Pure vendor- and DOM-independent domain logic: LIFO disposal, dictionary port, provider normalization, multi-backtick/CLI/path token protection (`⟦C0⟧`/`⟦T0⟧`), Korean particle normalization, quality guards (Kana/Hanja/leaked token rejection), and cache epoch invalidation. |
| **Translator Adapters** | `src/adapters/translators/{google-translate,local-llm,cloud-api,custom-provider,default-providers,endpoint-validator,gm-fetch}.js` | Built-in and custom translation engines, `ipaddr.js` SSRF/loopback/HTTPS validation, Extenra `ctx.secrets` + `secretHeaders` cloud requests, live vendor `/models` fetching with active-only filtering, OpenAI reasoning compatibility (`max_completion_tokens`), and Userscript `GM_xmlhttpRequest` transport. |
| **Antigravity UI & Capability Adapters** | `src/adapters/antigravity/{host-adapter,host-capability-adapter,ui-localizer,thinking-translator,trigger-controller,dom-tokenizer,quick-settings-ui,storage-port,dictionaries/*}.js` | `AddonContextV3` capability adapter (with v2/standalone fallback), read-only Thinking overlay (`.cursor-edit` → `.agy-ko-thought-wrap`), React-preserving trigger labels, workbench static UI dictionary, D-0042 & Shadow DOM exclusion guards, cache-only `StoragePort`, and 4-switch Shadow DOM Quick Settings Modal (`role="switch"`, zero `innerHTML`). |
| **Vendor-Neutral Runtime** | `src/runtime/{bootstrap,observer-scheduler}.js`, `src/index.js` | Runtime lifecycle, `MutationObserver` coalescing, session-switch `.no-animations` cleanup, fail-closed Desktop missing/corrupted settings handling, and Remote Web first-boot default resolution. |
| **Host CLI & Build** | `addon-manifest.v3.json`, `plugin.json`, `host/{addon-registry,config-store,paths,cli,profiles/antigravity}.js`, `scripts/{build,ensure_ko_thought_patch}.js` | Manifest contract validation (path confinement, DOS device names, reserved filenames, `mainHook`/`restricted` guards), atomic locked settings store, read-only `--status` CLI, and deterministic `esbuild` single-bundle builder. |

## 3. Security, Isolation & Quality Invariants

1. **Zero `app.asar` Access, Zero `mainHook`, Zero Sidecar, Zero `hooks.json`**: Enforced continuously by `test/unit/architecture-boundaries.test.js`. All host patching belongs exclusively to Extenra (`addon-host`).
2. **Strict Hexagonal & DIP Boundaries**: `src/core/` has zero `document`, `window`, or vendor imports; `src/runtime/` and `host/addon-registry.js` contain zero hardcoded vendor literals.
3. **Zero-Plaintext API Keys (`ctx.secrets`)**: `addon-manifest.v3.json` declares `permissions.secrets: { maxKeys: 8, maxBytes: 16384, allowRead: false }`. Outbound cloud API calls use `net.fetch({ secretHeaders })` so plaintext keys never touch `ko_translator_settings.json`, `localStorage`, or renderer settings snapshots; error diagnostics redact secret token patterns (`[REDACTED]`).
4. **Zero-Sink & Shadow DOM Protection**: Zero `innerHTML` or `eval` usage (passes Extenra MV3 / Trusted Types Acorn AST checks). Code viewers, diff lines (all 11 D-0042 selectors), `data-line-*`/`data-diff-*`/`data-file-uri`, `.font-mono`, terminals, inputs, assistant bodies, `[data-addon-host-ignore]`, and `isElementInsideIgnored()` are strictly excluded from static UI localization.
5. **Fail-Closed Persistence & Deterministic Build**: Missing Desktop settings or corrupted settings on any surface fail closed (`enabled: false`, `provider: null`, 0 external calls). `npm run build:check` guarantees deterministic byte parity for `dist/renderer.js`, and `test/unit/addon-manifest.test.js` enforces version parity across manifests, runtime, CLI, and bundle banner.
