# ADR-0002: Write-Only Host Secrets Isolation (`ctx.secrets` + `secretHeaders`) for External Cloud APIs

- **Status**: Accepted
- **Date**: 2026-11-29

## Context
Supporting external Cloud API translation providers (OpenAI, Anthropic, Google Gemini, and OpenAI-compatible services) requires user API keys. Storing plaintext API keys inside `ko_translator_settings.json` or browser `localStorage` would expose long-lived credentials to backup copies, renderer inspection, or cross-origin misconfiguration.

## Considered Options
1. **Extenra write-only `ctx.secrets` (`allowRead: false`) + host-injected `net.fetch({ secretHeaders })` with first-party host pinning** — Store keys exclusively in the Extenra host secrets vault, disallow renderer reads, inject auth headers in the host only for policy-approved HTTPS hosts, and pin official first-party presets to their official vendor hostnames.
2. **Encrypted blob inside `ko_translator_settings.json`** — Manage custom key derivation inside the plugin settings file.
3. **Plaintext API key in `ko_translator_settings.json` or `localStorage`** — Simplest setup, highest credential exposure risk.

## Decision Outcome
Chosen option: **Option 1 (`ctx.secrets` with `allowRead: false` and host-injected `secretHeaders`)**, because keeping secrets write-only inside Extenra's OS-backed vault eliminates plaintext key storage in plugin files and `localStorage`, while host-side URL allowlist checks and first-party origin pinning prevent credentials from being sent to unintended domains.

## Consequences
- **Positive**: Zero plaintext API keys in `ko_translator_settings.json` or `localStorage`; settings backups can be shared or archived without exposing credentials; error output redacts token patterns automatically.
- **Negative / Trade-offs**: Settings backups do not transfer API keys across machines; users re-enter API keys through Quick Settings on new hosts.
