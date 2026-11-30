# Architecture Decision Records (ADR)

[Documentation Index](../../guide.md) · [문서 목차](../../guide.ko.md) · [Architecture Overview](../overview.md)

This directory stores immutable Architecture Decision Records for **Antigravity Korean Thought & UI Translator**. Accepted records are not rewritten on architectural changes; newer decisions supersede earlier ones with explicit links.

| ID | Date | Status | Title |
| --- | --- | --- | --- |
| [ADR-0001](0001-addon-manifest-v3-renderer-only.md) | 2026-11-28 | Accepted | Renderer-Only `AddonManifest.v3` Architecture Delegating Host Patching to Extenra |
| [ADR-0002](0002-host-secrets-isolation.md) | 2026-11-29 | Accepted | Write-Only Host Secrets Isolation (`ctx.secrets` + `secretHeaders`) for External Cloud APIs |
| [ADR-0003](0003-live-model-discovery.md) | 2026-11-29 | Accepted | Live Vendor `/models` Discovery Without Hardcoded Cloud Model Presets |
