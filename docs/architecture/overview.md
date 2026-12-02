# Architecture and Trust Boundaries

[한국어](overview.ko.md) · [Documentation Index](../guide.md)

## Context

**Antigravity Korean Thought & UI Translator** is structured as a hexagonal, renderer-only plugin (`capabilities: ["renderer"]`) running on **[Extenra](https://github.com/jaeseongs95/extenra) `>= 3.8.3`** under the `AddonManifest.v3` contract. A single deterministic browser bundle (`dist/renderer.js`) serves both Antigravity Desktop and Antigravity Remote Web while delegating host patching, trust verification, and secret storage to Extenra.

## Component Overview

```mermaid
flowchart TB
  subgraph Host["Extenra Host (>= 3.8.3)"]
    Registry["addons.d Registry & Trust Pinning"]
    Secrets["ctx.secrets Vault (allowRead: false)"]
    Net["net.fetch Allowlist & secretHeaders"]
    Bridge["settingsBridge / ctx.storage"]
  end

  subgraph Renderer["dist/renderer.js (Single Deterministic Bundle)"]
    Index["Composition Root (src/index.js)"]
    Runtime["Vendor-Neutral Runtime (src/runtime/*)"]
    Core["Pure Domain (src/core/*)\nTokenizer · DictionaryPort · ProviderRegistry · TranslationService"]
    UIA["Antigravity Adapters (src/adapters/antigravity/*)\nCapability Adapter · UI Localizer · Thinking Translator · Quick Settings"]
    Trans["Translator Adapters (src/adapters/translators/*)\nGoogle · Local LLM · Cloud API · Custom · Endpoint Validator"]
  end

  subgraph LocalCLI["Explicit Zero-Daemon CLI (host/*)"]
    CLI["host/cli.js · addon-registry.js · config-store.js"]
  end

  Registry --> Index
  Secrets --> Net
  Bridge <--> UIA
  Net <--> UIA
  Index --> Runtime
  Runtime --> Core
  Runtime --> UIA
  Runtime --> Trans
  CLI <--> Registry
  CLI <--> Bridge
```

## Hexagonal Layer Structure

| Layer | Paths | Responsibilities and Dependency Rule |
| --- | --- | --- |
| **Core Domain** | `src/core/{disposable-registry,dictionary-port,provider-registry,text-tokenizer,translation-service}.js` | Pure vendor- and DOM-independent domain logic: LIFO disposal, dictionary interface, provider normalization, token protection, Korean particle normalization, quality guards, and cache epoch invalidation. Zero imports of `window`, `document`, or vendor adapters. |
| **Translator Adapters** | `src/adapters/translators/{provider-constants,default-providers,google-translate,local-llm,cloud-api,custom-provider,endpoint-validator,gm-fetch}.js` | Built-in and declarative custom HTTP translation providers, unified built-in ID/alias reservation, network endpoint policy validation, live `/models` active-text filtering, vendor parameter compatibility, and Userscript `GM_xmlhttpRequest` transport. |
| **Antigravity UI & Capability Adapters** | `src/adapters/antigravity/{host-adapter,host-capability-adapter,ui-localizer,thinking-translator,trigger-controller,dom-tokenizer,quick-settings-ui,storage-port,dictionaries/*}.js` | `AddonContextV3` wrapper, read-only Thinking overlays, React-safe trigger labels, static UI dictionary, Shadow DOM exclusion checks, cache-only `localStorage` port, and accessible 4-switch Shadow DOM Quick Settings modal. |
| **Vendor-Neutral Runtime** | `src/runtime/{bootstrap,observer-scheduler}.js`, `src/index.js` | Runtime lifecycle, `MutationObserver` coalescing, session-switch cleanup, defense-in-depth provider registry guards, and closure-scoped entry mounting. |
| **Host CLI & Build** | `addon-manifest.v3.json`, `plugin.json`, `host/*`, `scripts/{build,build-userscript,ensure_ko_thought_patch}.js` | Manifest contract validation, atomic locked `ko_translator_settings.json` store, read-only status inspection, deterministic `esbuild` bundle generation, and reproducible Userscript packaging. |

## Trust Boundaries

- **Host vs. Plugin Boundary**: Extenra owns `app.asar` patching, SHA-256 trust pinning, and rollback. The plugin never touches `app.asar`, never ships a `mainHook`, and never exposes mutable globals (`window.__agyKoTranslator`) under host execution.
- **Credential Isolation Boundary**: External Cloud API keys are stored write-only inside Extenra `ctx.secrets` (`allowRead: false`). The renderer passes declarative credential header descriptors to `net.fetch`, and the host injects credentials only after validating that the destination HTTPS host matches the policy. Official first-party presets pin their credentials strictly to their official vendor origins.
- **Network Policy Boundary**: Outbound translation endpoints enforce strict protocol, address, redirect, and host allowlist rules. In host-managed mode, policy rejections fail closed without bypassing host network controls. Local loopback traffic is bounded to port `11434`.
- **DOM and Storage Boundary**: Built output contains zero HTML sinks (`innerHTML`) and zero `eval` calls. UI restoration state is stored privately in memory, settings persistence uses exclusive file locks and atomic renames with strict schema validation, and `localStorage` is confined exclusively to translation cache data.

## Design Trade-offs

- **Single deterministic bundle (`dist/renderer.js`)**: Simplifies Extenra SHA-256 trust pinning and Desktop/Remote Web parity, at the cost of requiring `npm run build` and `npm run build:check` whenever renderer source changes.
- **Fail-closed Desktop defaults**: Prevents unintended external traffic if settings are missing or damaged, at the cost of requiring `npm run install:addon` or explicit in-app recovery before translation runs.
- **Related decisions**:
  - [ADR-0001: Renderer-Only `AddonManifest.v3` Architecture](decisions/0001-addon-manifest-v3-renderer-only.md)
  - [ADR-0002: Write-Only Host Secrets Isolation for Cloud APIs](decisions/0002-host-secrets-isolation.md)
  - [ADR-0003: Live Vendor `/models` Discovery Without Hardcoded Presets](decisions/0003-live-model-discovery.md)
