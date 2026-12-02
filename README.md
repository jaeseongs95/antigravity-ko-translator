# Antigravity Korean Thought & UI Translator

**English** | [한국어](README.ko.md)

> Renderer-only Korean localization overlay for Antigravity 2.0 Desktop and Remote Web, built on Extenra (`AddonManifest.v3`) with real-time Thinking translation and strict host isolation.

[![CI](https://img.shields.io/github/actions/workflow/status/jaeseongs95/antigravity-ko-translator/ci.yml?branch=main&style=flat-square)](https://github.com/jaeseongs95/antigravity-ko-translator/actions)
[![Release](https://img.shields.io/github/v/release/jaeseongs95/antigravity-ko-translator?style=flat-square)](https://github.com/jaeseongs95/antigravity-ko-translator/releases)
[![License](https://img.shields.io/github/license/jaeseongs95/antigravity-ko-translator?style=flat-square)](LICENSE)

```mermaid
flowchart LR
  Host["Antigravity Desktop / Remote Web"] --> Extenra["Extenra Host (>= 3.9.3)\nAddonContextV3 · ctx.secrets · net.fetch"]
  Extenra --> Bundle["dist/renderer.js\nRead-Only DOM Overlay + Quick Settings"]
  Bundle --> Google["Google Translate (HTTPS)"]
  Bundle --> LocalLLM["Local LLM (Ollama / OpenAI Loopback)"]
  Bundle --> CloudAPI["External Cloud API\n(OpenAI · Anthropic · Gemini · Compatible)"]
```

## Features
- **Real-time Thinking translation**: Translates English reasoning blocks into Korean while preserving multi-backtick code spans, CLI flags, identifiers, and file paths, with Korean particle normalization and output quality guards.
- **Non-destructive static UI localization**: Localizes English workbench chrome while excluding code viewers, diff and syntax-highlighted lines, terminals, inputs, assistant response bodies, and host/sibling plugin slots across Shadow DOM boundaries.
- **Three built-in translation engines plus custom providers**: Switch between **Google Translate**, **Local LLM** (Ollama / OpenAI-compatible with multi-item batch translation), **External Cloud API** (OpenAI, Anthropic Claude, Google Gemini, OpenAI-compatible with live `/models` discovery and multi-item batch translation), or declarative custom HTTP providers from a centered Shadow DOM Quick Settings modal.
- **Zero-interference `AddonManifest.v3` isolation**: Runs as a pure renderer plugin (`capabilities: ["renderer"]`) with zero `app.asar` direct patching, zero `mainHook`, zero Sidecar processes, and host-managed credential isolation (`permissions.secrets.allowRead: false`).

## Prerequisites
- **OS**: Windows, macOS, or Linux
- **Remote Web (Userscript)**: Chromium, Firefox, or Safari with **Tampermonkey**, **Violentmonkey**, or **Userscripts (iOS/macOS Safari)**
- **Desktop Native App**: **Node.js `>= 20`** and **[Extenra](https://github.com/jaeseongs95/extenra) `>= 3.9.3`**

## Installation

### Remote Web (1-Click Public HTTPS Userscript)
1. Install **Tampermonkey**, **Violentmonkey**, or **Userscripts (Safari)** in your browser.
2. Open the public release Userscript link to install with automatic updates:
   - [Install `ko-thought-translator.user.js`](https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download/ko-thought-translator.user.js)
3. Open `https://antigravity.google.com`. The translator joins the unified Addons drawer alongside other modular Extenra Userscripts.

### Desktop Native App (Extenra Host)
Copy real files (no symlinks) into `~/.gemini/config/plugins/ko-thought-translator/`, register `addon-manifest.v3.json`, and approve SHA-256 trust pinning in Extenra:

```bash
git clone https://github.com/jaeseongs95/antigravity-ko-translator.git
cd antigravity-ko-translator
npm ci
npm run build
```

Copy the repository files into `~/.gemini/config/plugins/ko-thought-translator/`, then register and approve the plugin:

```bash
npm run install:addon
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v3.json
addon-host trust approve ko-thought-translator
```

See [Installation Guide](docs/guides/installation.md) for Windows PowerShell and macOS/Linux copy commands, Remote Web host bundle builds, and custom Userscript builds.

## Quickstart

Verify plugin registration and host health in under two minutes:

```bash
npm run status
addon-host --doctor
```

Expected `npm run status` output (excerpt):

```json
{
  "manifestSchema": "AddonManifest.v3",
  "pluginEnabled": true,
  "manifestRegistered": true,
  "addonHostInstalled": true,
  "addonHostCompatible": true,
  "settingsCorrupted": false
}
```

In Antigravity, click the status bar button (`번역:구글` / `번역:LLM` / `번역:API` / `번역:꺼짐`) to open the Quick Settings modal, or `Shift+Click` to toggle between Google Translate and Local LLM.

## Configuration

Desktop settings are stored atomically in `~/.gemini/antigravity/ko_translator_settings.json` via Extenra `settingsBridge`. Remote Web settings are stored in host storage (`ctx.storage`). API keys are never written to settings files or `localStorage`.

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | Master switch for Thinking and static UI localization |
| `translateThinking` | boolean | `true` | Translate Thinking blocks into Korean |
| `showThinking` | boolean | `true` | Keep Thinking containers visible in the UI |
| `translateStaticUi` | boolean | `true` | Localize static English workbench UI labels |
| `provider` | string | `"google-translate"` | Active engine: `google-translate`, `local-llm`, `cloud-api`, or custom ID |
| `llmConfig` | object | `http://127.0.0.1:11434` (`gemma3:4b`) | Local LLM endpoint, model, API format (`ollama` \| `openai`), and timeout |
| `cloudApiConfig` | object | `openai` (`https://api.openai.com/v1`) | External Cloud API preset, endpoint URL, model ID, and timeout |
| `customProviders` | array | `[]` | Up to 16 declarative custom HTTP translation providers |

For the complete schema, aliases, validation rules, and error codes, see [Configuration Reference](docs/reference/configuration.md).

## Security Model
- **Strict host boundary**: All `app.asar` patching, trust pinning, and rollback belong exclusively to Extenra (`addon-host`); this plugin executes only inside the renderer bundle (`dist/renderer.js`).
- **Write-only credential isolation**: External Cloud API keys live in Extenra `ctx.secrets` (`allowRead: false`) and are injected by the host via `net.fetch({ secretHeaders })` only for verified HTTPS hosts.
- **Fail-closed settings and network policy**: Corrupted settings or disallowed network targets fail closed without falling back to untrusted storage or unapproved transports; `localStorage` is reserved strictly for translation cache entries.
- **Zero HTML sinks and zero dynamic evaluation**: Built outputs avoid `innerHTML` and `eval`, passing Extenra MV3 / Trusted Types AST checks.

For full trust boundary analysis, see [Architecture and Trust Boundaries](docs/architecture/overview.md). For vulnerability reporting and supported versions, see [SECURITY.md](SECURITY.md).

## Documentation

| Document | Description |
| --- | --- |
| [Documentation Index](docs/guide.md) | Complete Diátaxis documentation map |
| [Getting Started Tutorial](docs/tutorials/getting-started.md) | First end-to-end setup and translation check |
| [Installation Guide](docs/guides/installation.md) | Desktop, Remote Web Userscript, and custom build installation |
| [Translation Engines Guide](docs/guides/translation-engines.md) | Configure Google Translate, Local LLM, Cloud API, and custom providers |
| [Operations Guide](docs/guides/operations.md) | Upgrades, backup, corrupted-settings recovery, rollback, and troubleshooting |
| [CLI Reference](docs/reference/cli.md) | `npm` scripts, `host/cli.js` flags, and Userscript builder options |
| [Configuration Reference](docs/reference/configuration.md) | Settings schema, defaults, constraints, and error codes |
| [Manifest Reference](docs/reference/manifest.md) | `addon-manifest.v3.json` permissions, UI slots, and isolation contract |
| [Architecture and Trust Boundaries](docs/architecture/overview.md) | Hexagonal layers, security boundaries, and ADRs |
| [Verification Matrix](docs/TEST_CASES.md) | Automated unit, Extenra SDK, policy, and Chromium E2E test suites |
| [Releases](https://github.com/jaeseongs95/antigravity-ko-translator/releases) | Version history and upgrade notes |

## Development

```bash
git clone https://github.com/jaeseongs95/antigravity-ko-translator.git
cd antigravity-ko-translator
npm ci
npm run build
npm test
```

To build reproducible Userscript release assets (requires a sibling `extenra` checkout):

```bash
npm run build:userscript -- --out-dir dist/userscript
```

## License

Licensed under the MIT License. See [LICENSE](LICENSE).
