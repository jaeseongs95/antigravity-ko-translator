# Antigravity Korean Thought & UI Translator v3.2.5 Release Notes

> **Language**: English | [한국어](#한국어)

## English

### Bug Fixes
- **Anthropic Claude 5+ Deprecated `temperature` HTTP 400 Fix (`I-0048`)**:
  - Removed the `temperature: 0` field from Anthropic Messages API payloads in `src/adapters/translators/cloud-api.js` (and from `openai-compat` payloads targeting `claude-*` models such as OpenRouter `anthropic/claude-sonnet-5-5`), resolving HTTP 400 (`` `temperature` is deprecated for this model. ``) on frontier Claude models (Opus 4.7+, Sonnet 5+, Haiku 5+).
  - Raised `max_tokens` headroom for thinking-capable cloud providers (Anthropic, Gemini, and modern OpenAI reasoning models) to `512` for connection probes and `2048` for translations so adaptive thinking tokens do not starve the final Korean text block.
  - Filtered Gemini `thought: true` parts in `extractCloudApiResponseText()` to prevent internal reasoning text from leaking into translated output.
  - Added a defense-in-depth HTTP 400 `temperature` rejection fallback in `probeCloudApiConnection()` and `createCloudApiAdapter()` that automatically retries once without `temperature` and caches the omission per `(protocol, baseUrl, model)` for subsequent calls.
  - Added regression unit tests in `test/unit/cloud-api-adapter.test.js` covering strict Claude 5.5 payloads, thinking + text blocks, OpenAI-compat Claude models, Gemini thought filtering, and HTTP 400 fallback caching.

---

## 한국어

### 결함 수정
- **Anthropic Claude 5+ `temperature` 폐지 HTTP 400 오류 수정 및 범용 호환성 강화 (`I-0048`)**:
  - `src/adapters/translators/cloud-api.js`의 Anthropic Messages API 요청(및 OpenRouter 등 OpenAI 호환 경로의 `claude-*` 모델)에서 폐지된 `temperature: 0` 파라미터를 제거해, `claude-sonnet-5-5`·Opus 4.7+/5.x 등 최신 Claude 모델에서 발생하던 HTTP 400(`` `temperature` is deprecated for this model. ``) 오류를 해결했습니다.
  - Adaptive Thinking이 기본 활성화된 최신 모델(Anthropic, Gemini, 최신 OpenAI 추론 모델)에서 사고 토큰이 출력 한도를 소진하지 않도록 `max_tokens` 여유를 연결 테스트 `512`, 번역 `2048`로 상향했습니다.
  - `extractCloudApiResponseText()`에서 Gemini의 `thought: true` 사고 파트를 제외해 번역 본문 오염을 방지했습니다.
  - 타 제공자/향후 신규 모델이 `temperature` 미지원 HTTP 400을 반환할 경우 자동으로 `temperature`를 제외하고 1회 재시도(어댑터 내 모델별 캐싱)하는 방어적 폴백을 추가했습니다.
  - `test/unit/cloud-api-adapter.test.js`에 Claude 5.5 계약·사고+텍스트 블록 파싱·OpenAI 호환 Claude·Gemini thought 필터링·HTTP 400 폴백 캐싱 회귀 테스트를 추가했습니다.
