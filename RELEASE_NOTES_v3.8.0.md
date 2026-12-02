## English

# v3.8.0 (2026-12-02)

## Highlights
Eliminates structural streaming bottlenecks, reduces Cloud LLM API response latency, and strengthens runtime security bounds across the translation pipeline.

## What's Changed

### Performance
- **Streaming-Safe Slot Preservation & Adaptive Debounce**: Unchanged finalized Thinking paragraphs now remain in-flight and render immediately upon completion even while subsequent paragraphs are actively streaming, eliminating repeated mid-stream cancellations and redundant API calls. Initial rendering uses a faster `50ms` debounce while active streaming coalesces at `150ms`.
- **Higher Cloud API Parallelism & Bounded Parallel Fallback**: Increased External Cloud API default concurrency (`2` → `4`) for multi-batch conversations and parallelized batch fallback slots within bounded concurrency instead of serializing them one by one.
- **Lower Cloud LLM Reasoning & Payload Overhead**: Added compact JSON batch inputs, structured JSON response mode for official OpenAI and Gemini batch requests, and minimal reasoning/thinking budgets for supported reasoning models, backed by an automatic bounded HTTP 400 parameter fallback cache for full forward compatibility.
- **Reduced Main-Thread Scan & Cache Overhead**: Throttled full-document mutation scans to `120ms` while keeping fast-pass conversation scanning immediate, removed redundant regex re-validation over already-validated internal cache entries on flush, and reused a shared `TextEncoder` for durable storage quota trimming.

### Security
- **Bounded Response & Output Safeguards**: Enforced a strict maximum LLM response size cap, rejected abnormally amplified translation outputs before DOM rendering or cache persistence, guarded structured response parsing against inherited prototype properties, bounded internal parameter fallback caches, and expanded secret redaction patterns in sanitized error messages.

### Testing
- Added regression tests covering streaming-safe slot preservation, adaptive debounce, bounded parallel batch fallback, Cloud API reasoning/JSON-mode parameter fallbacks, coalesced DOM scan throttling, and response-size/amplification/redaction security guards.

## Compatibility & Full Changelog
- **Supported Environments**: Antigravity 2.0 Desktop (Windows / macOS / Linux) & Remote Web, `Extenra >= 3.9.0` (`AddonManifest.v3`)
- **Full Changelog**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.7.0...v3.8.0

---

## 한국어

# v3.8.0 (2026-12-02)

## 핵심 변경사항
실시간 스트리밍 중 발생하는 구조적 번역 지연 병목을 해소하고, 외부 Cloud LLM API 호출 지연을 줄이며, 번역 파이프라인의 보안 방어 한도를 강화했습니다.

## 상세 변경 내역

### 성능 최적화
- **스트리밍 중 확정 문단 보존 및 적응형 디바운스**: 뒤쪽 Thinking 문단이 계속 스트리밍되더라도 이미 내용이 확정되어 API 응답을 기다리는 앞 문단의 번역을 취소하지 않고 완료 즉시 화면에 반영합니다. 초기 렌더는 `50ms`로 빠르게 시작하고, 스트리밍 갱신 구간은 `150ms`로 병합해 불필요한 재요청을 없앴습니다.
- **외부 Cloud API 동시성 확대 및 배치 폴백 병렬화**: 외부 Cloud API 기본 동시 요청 상한을 `2`에서 `4`로 확대하고, 배치 부분 폴백 항목을 순차 실행 대신 유한 동시성으로 병렬 처리하도록 개선했습니다.
- **Cloud LLM 추론 지연 및 요청 페이로드 최적화**: 배치 입력 JSON을 간결화하고, 공식 OpenAI·Gemini 배치 요청에 구조화 JSON 출력 모드와 지원 추론 모델의 최소 추론 예산을 적용했습니다. 미지원 파라미터에 대한 HTTP 400 자동 폴백 캐시(유한 상한)로 모델 호환성을 유지합니다.
- **메인 스레드 DOM 스캔 및 캐시 저장 경량화**: 대화 영역 빠른 스캔은 즉시 유지하면서 전체 문서 스캔 주기를 `120ms`로 병합하고, 캐시 저장 시 이미 검증된 내부 항목의 중복 정규식 재검증을 제거했으며, 영속 저장소 용량 계산에서 공용 `TextEncoder`를 재사용합니다.

### 보안 강화
- **응답·출력 크기 및 프로토타입·시크릿 보호 강화**: 비정상 대용량 LLM 응답 상한을 적용하고, 원문 대비 과도하게 증폭된 번역 출력은 DOM 반영·캐시 저장 전에 차단합니다. 배치 JSON 파싱의 프로토타입 속성 검증, 내부 파라미터 캐시 상한 적용, 오류 메시지 내 시크릿 마스킹 패턴 확장을 함께 반영했습니다.

### 테스트
- 스트리밍 중 미변경 슬롯 보존, 적응형 디바운스, 배치 폴백 병렬화, Cloud API 추론/JSON 모드 자동 폴백, 전체 DOM 스캔 스로틀 및 응답 크기·출력 증폭·시크릿 마스킹 보안 회귀 테스트를 추가했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.9.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.7.0...v3.8.0
