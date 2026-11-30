# Core Concepts

[한국어](concepts.ko.md) · [Documentation Index](../guide.md)

This document explains the conceptual model behind **Antigravity Korean Thought & UI Translator**: how non-destructive DOM overlays work, how code and identifiers survive translation, and how Desktop and Remote Web surfaces differ.

## Read-Only DOM Overlay Model

The translator treats Antigravity's application state as read-only. It never hooks React Fiber, Angular internals, Language Server transports, or Electron main processes.

- **Thinking translation**: When a reasoning container renders English paragraphs, the adapter injects a sibling overlay container (`.agy-ko-thought-wrap`) holding the Korean output while keeping the original DOM structure intact so host updates and clean unmounts continue without corruption.
- **Static UI localization**: Workbench labels are localized via a deterministic dictionary and pattern matcher. Original text and attribute restoration state remain isolated in private in-memory references so disabling or disposing the plugin restores original labels cleanly.
- **Permanent exclusion zones**: Code viewers, diff and syntax-highlighted lines, monospace blocks, terminals, user input fields, assistant response bodies, `[translate="no"]`, `[data-agy-no-translate="true"]`, and any element inside host-ignored or sibling-addon slots (`dom.isElementInsideIgnored()`) are skipped permanently.

## Token-Preserving Translation Pipeline

Technical reasoning mixes English prose with code spans, CLI flags, symbols, and file paths. Sending raw text to an external translator corrupts identifiers and punctuation.

```mermaid
flowchart LR
  Source["Source Paragraph"] --> Tokenize["DOM & Text Tokenizer\nProtect Code / Flags / Paths"]
  Tokenize --> Translate["Selected Provider\n(Google / Local LLM / Cloud API / Custom)"]
  Translate --> Guard["Output Quality Guard\nParticle Fix · Leak Check"]
  Guard --> Restore["Restore Tokens & Render Overlay"]
```

1. **Tokenization**: Multi-backtick Markdown code spans, inline `<code>` elements, CLI flags, and file paths are replaced with numbered sentinel tokens (`⟦C0⟧`, `⟦T0⟧`). Plain paragraphs without markup take a zero-clone fast path.
2. **Deduplicated translation**: Identical in-flight requests share a cancellation-aware promise so rapid DOM mutations do not trigger duplicate network calls.
3. **Quality validation and particle normalization**: Output is checked for leaked sentinel tokens or unexpected non-Korean script artifacts, Korean postpositions following restored Latin/code tokens are normalized, and invalid outputs are rejected rather than cached.

## Cache Epoch Invalidation and Storage Separation

- **Cache-only `localStorage`**: Browser `localStorage` holds only the bounded LRU translation cache keyed by provider and configuration variant. Security-sensitive settings are never read from `localStorage`.
- **Epoch invalidation**: Switching providers, editing Local LLM or Cloud API parameters, or clicking **캐시 초기화** increments the translation epoch and aborts stale in-flight work so outdated translations never overwrite newer settings.

## Desktop vs. Remote Web Surfaces

| Aspect | Antigravity Desktop (`antigravity-desktop`) | Antigravity Remote Web (`antigravity-remote-web`) |
| --- | --- | --- |
| Settings persistence | Atomic locked `ko_translator_settings.json` via `settingsBridge` | Host-managed `ctx.storage` |
| Missing settings on boot | Fails closed (`enabled: false`, zero external calls) | Initializes with safe default (`google-translate`) on first boot |
| Corrupted settings | Fails closed until explicit recovery | Fails closed until explicit recovery |
| Credential vault | Extenra OS-encrypted secrets vault (`ctx.secrets`) | Extenra Remote Bridge or ephemeral standalone session memory |
| Local loopback (`11434`) | Managed by Extenra host policy (`localLoopback: [11434]`) | Permitted through Remote Web loopback bridge when configured |
