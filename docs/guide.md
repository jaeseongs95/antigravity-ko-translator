# Documentation Index

[한국어](guide.ko.md) · [README](../README.md)

This index organizes all technical documentation for **Antigravity Korean Thought & UI Translator** by Diátaxis category so each page serves one clear purpose.

## Tutorials (Learn by doing)
- [Getting Started](tutorials/getting-started.md) — Install the plugin and verify your first Thinking and static UI translation end to end.

## How-to Guides (Solve a specific task)
- [Installation Guide](guides/installation.md) — Install on Antigravity Desktop (Extenra), install on Remote Web via Userscript, or build custom Userscript packages.
- [Configure Translation Engines](guides/translation-engines.md) — Switch between Google Translate, Local LLM (Ollama / OpenAI-compatible), External Cloud API, and custom HTTP providers.
- [Operations and Troubleshooting](guides/operations.md) — Upgrade safely, back up settings, recover corrupted settings, uninstall or roll back, and diagnose common errors.

## Reference (Exact technical facts)
- [CLI Reference](reference/cli.md) — `npm` scripts, `host/cli.js` flags, `scripts/build-userscript.js` options, JSON output schemas, and exit codes.
- [Configuration Reference](reference/configuration.md) — `ko_translator_settings.json` schema, provider aliases, Cloud API and custom provider constraints, and validation error codes.
- [Manifest Reference](reference/manifest.md) — `addon-manifest.v3.json` permissions, UI slots, isolation settings, and host contract validation codes.
- [Verification Matrix](TEST_CASES.md) — Automated unit, Extenra SDK parity, policy, and Headless Chromium E2E test suites.

## Explanation & Architecture (Understand why)
- [Core Concepts](architecture/concepts.md) — Read-only DOM overlay model, token-preserving translation pipeline, cache invalidation, and surface differences.
- [Architecture and Trust Boundaries](architecture/overview.md) — Hexagonal layer structure, component boundaries, security model, and design trade-offs.
- [Architecture Decision Records (ADR)](architecture/decisions/README.md) — Immutable design decisions for this plugin.
- [Security Policy](../SECURITY.md) — Supported versions, private vulnerability reporting, and coordinated disclosure.
