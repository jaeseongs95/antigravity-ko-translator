# ADR-0003: Live Vendor `/models` Discovery Without Hardcoded Cloud Model Presets

- **Status**: Accepted
- **Date**: 2026-11-29

## Context
Cloud LLM vendors release new reasoning and general-purpose models frequently and deprecate older snapshots on short cycles. Hardcoding static model lists in plugin source caused stale or retired model IDs to fail out of the box and forced frequent patch releases solely to update dropdown options.

## Considered Options
1. **Live vendor `/models` discovery with active text-model filtering + manual entry fallback** — Remove hardcoded model arrays; fetch live model lists from OpenAI, Anthropic (`lifecycle[]=active`), Google Gemini (`generateContent`), and OpenAI-compatible `/models` endpoints on demand, filtering out deprecated, voice, realtime, image, video, and embedding entries while preserving manual entry (`직접 입력...`).
2. **Maintain hardcoded static model presets per vendor** — Update arrays manually on each plugin release.

## Decision Outcome
Chosen option: **Option 1 (Live `/models` discovery + manual entry)**, because querying vendor APIs directly guarantees users always see active text models supported by their account while avoiding stale hardcoded defaults.

## Consequences
- **Positive**: Zero hardcoded model drift, automatic compatibility with newly released models, and clean filtering of non-text or retired models.
- **Negative / Trade-offs**: Selecting a model via dropdown requires saving an API key and clicking **모델 불러오기** once (or entering a model ID manually).
