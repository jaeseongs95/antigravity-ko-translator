## English

# v3.7.0 (2026-12-02)

## Highlights
Adds **multi-item batch API translation** for **External Cloud API** (Anthropic Claude, OpenAI, Google Gemini, OpenAI-compatible) and **Local LLM** (Ollama / OpenAI-compatible), coalescing concurrent Thinking paragraphs, bullet lists, and dynamic UI widgets into a single structured JSON API request to dramatically cut API call count, RPM pressure, repeated system-prompt input tokens, and end-to-end latency.

## What's Changed

### Added
- **Micro-Window Batch Coalescing & `translateTexts` Service API**: Automatically coalesces concurrent uncached translation requests within a bounded micro-window (`25ms`) into a single provider batch call (up to 8 items / 3,000 chars for External Cloud API, 6 items / 2,400 chars for Local LLM), while deduplicating identical concurrent texts, serving cache hits immediately, and routing single-item or oversized requests cleanly through the plain single-item path with zero JSON overhead.
- **Structured Batch Translation for External Cloud API & Local LLM**: Implemented `translateBatch` across Anthropic Messages, OpenAI Chat Completions, Google Gemini `generateContent`, OpenAI-compatible endpoints, and Local Ollama/OpenAI chat endpoints with a dedicated batch system prompt, conservative output token budgeting (`<= 4096`), HTTP 400 temperature-parameter auto-retry parity, and linear-time balanced JSON response extraction.

### Improved
- **Resilient Partial Fallback & Cancellation Semantics**: Valid items in a batch are cached and rendered immediately even if an individual slot misses a placeholder token or fails output validation—only failed slots fall back to single-item translation. Transport/rate-limit errors (`HTTP 401/403/429/5xx`) fail fast without amplifying into `N` retry calls. Ref-counted per-item `AbortSignal` handling keeps a shared batch alive until every waiter cancels, and epoch fencing prevents stale in-flight batches from polluting cache.

### Testing
- Added comprehensive unit and end-to-end tests verifying multi-paragraph/list Thinking blocks dispatch a single Claude API request instead of `N`, batch protocol parsing & token preservation across all 4 cloud protocols and Local LLM, chunking bounds, deduplication, partial fallback, rate-limit non-amplification, ref-counted abort, and epoch fencing.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.9.0` (`AddonManifest.v3`)
- **Full Changelog**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.6.0...v3.7.0

---

## 한국어

# v3.7.0 (2026-12-02)

## 핵심 변경사항
**외부 Cloud API**(Anthropic Claude · OpenAI · Google Gemini · OpenAI 호환) 및 **로컬 LLM**(Ollama · OpenAI 호환)에 **다건 배치(Batch) API 번역**을 도입했습니다. 동시에 발생하는 Thinking 문단·목록 항목·동적 UI 텍스트를 단건씩 개별 전송하지 않고 하나의 구조화 JSON 요청으로 묶어 전송하여 API 호출 횟수, RPM 한도 소진, 시스템 프롬프트 중복 토큰 및 전체 번역 지연을 크게 줄였습니다.

## 상세 변경 내역

### 신규 기능
- **마이크로 윈도우 배치 병합 및 `translateTexts` 서비스 API**: 짧은 병합 창(`25ms`) 내에 들어오는 미캐시 번역 요청을 자동으로 묶어 한 번의 배치 API 요청으로 전송합니다(외부 Cloud API 최대 8건 / 3,000자, 로컬 LLM 최대 6건 / 2,400자). 동시 중복 요청은 1건으로 병합하고, 캐시 히트는 즉시 반환하며, 단건 또는 상한 초과 장문은 JSON 오버헤드 없이 기존 단건 경로로 즉시 처리합니다.
- **외부 Cloud API · 로컬 LLM 배치 번역 프로토콜**: Anthropic Messages, OpenAI Chat Completions, Google Gemini `generateContent`, OpenAI 호환 API 및 로컬 Ollama/OpenAI 호환 어댑터 모두에 `translateBatch`를 구현했습니다. 배치 전용 시스템 프롬프트, 보수적 출력 토큰 상한(`<= 4096`), HTTP 400 `temperature` 자동 재시도, 선형 시간(O(N)) 균형 JSON 응답 추출기를 적용했습니다.

### 개선 및 안정성
- **부분 폴백 격리 및 정밀 취소·에포크 펜싱**: 배치 응답 중 일부 항목만 토큰 누락·품질 검증에 실패해도 정상 번역된 항목은 즉시 캐시·반영하고 실패한 슬롯만 단건 폴백합니다. `HTTP 401/403/429/5xx` 등 전송·한도 오류 시에는 `N`건 단건 재시도로 증폭하지 않고 즉시 오류를 보고합니다. 참조 카운트 기반 `AbortSignal`로 일부 호출자가 취소되어도 나머지 호출자의 배치를 유지하며, 전원 취소 시에만 상위 요청을 중단하고 에포크 변경 시 구세대 배치 결과의 캐시 오염을 차단합니다.

### 테스트
- 다중 문단·목록 Thinking 블록이 `N`회 대신 단 1회의 Claude API 요청으로 전송되는 E2E 검증과 함께 4종 클라우드 프로토콜·로컬 LLM 배치 파싱, 크기/문자 분할, 중복 제거, 부분 폴백, 429 비증폭, 참조 카운트 취소 및 에포크 펜싱 자동 테스트를 추가했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.9.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.6.0...v3.7.0
