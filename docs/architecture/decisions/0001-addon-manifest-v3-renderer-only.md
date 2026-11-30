# ADR-0001: Renderer-Only `AddonManifest.v3` Architecture Delegating Host Patching to Extenra

- **Status**: Accepted
- **Date**: 2026-11-28

## Context
Earlier iterations of Antigravity plugins patched `app.asar` directly, shipped custom main-process hooks, or ran separate sidecar processes for settings panels. Maintaining direct host patches inside each plugin created conflict risks across multiple plugins, duplicated rollback logic, and prevented sharing a single bundle between Antigravity Desktop and Antigravity Remote Web.

## Considered Options
1. **Renderer-only `AddonManifest.v3` plugin on Extenra (`>= 3.3.0`)** — Ship a single deterministic renderer bundle (`dist/renderer.js`) declaring declarative permissions, UI slots, and `settingsBridge`; delegate all `app.asar` patching, SHA-256 trust pinning, and rollback to Extenra.
2. **Plugin-owned `app.asar` patcher + Sidecar UI** — Keep custom patching and sidecar processes per plugin.
3. **Desktop-only native hook + separate Remote Web fork** — Maintain two divergent implementations for Desktop and Remote Web.

## Decision Outcome
Chosen option: **Option 1 (Renderer-only `AddonManifest.v3` plugin on Extenra)**, because separating host lifecycle from plugin rendering guarantees zero interference across sibling plugins, enables Desktop and Remote Web parity from one bundle, and allows Extenra to enforce MV3 / Trusted Types AST checks and SHA-256 trust pinning centrally.

## Consequences
- **Positive**: Zero `app.asar` access, zero `mainHook`, zero sidecar processes, deterministic SHA-256 verification, and single-bundle support for Desktop and Remote Web (including public HTTPS Userscript packaging).
- **Negative / Trade-offs**: Desktop installations require Extenra `>= 3.3.0` and an explicit `addon-host trust approve ko-thought-translator` step after each bundle update.
