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
