# Antigravity Korean Thought & UI Translator v3.2.4 Release Notes

> **Language**: English | [한국어](#한국어)

## English

### Bug Fixes
- **Anthropic Live `/v1/models` Query Parameter Fix (`I-0047`)**:
  - Updated `buildCloudModelsUrl()` in `src/adapters/translators/cloud-api.js` to send Anthropic's official array query parameter `GET /v1/models?limit=100&lifecycle[]=active` instead of bare `lifecycle=active`, resolving HTTP 400 (`the parameter name is 'lifecycle[]'`) when fetching Claude models.
  - Added regression assertions in `test/unit/cloud-api-adapter.test.js` verifying `lifecycle[]=active` and explicitly blocking bare `lifecycle=`.

---

## 한국어

### 결함 수정
- **Anthropic 라이브 `/v1/models` 쿼리 파라미터 HTTP 400 수정 (`I-0047`)**:
  - `src/adapters/translators/cloud-api.js`의 `buildCloudModelsUrl()`이 Anthropic 공식 배열 파라미터 `GET /v1/models?limit=100&lifecycle[]=active`를 전송하도록 수정해, Claude 모델 목록 `[불러오기]` 시 발생하던 HTTP 400(`the parameter name is 'lifecycle[]'`) 오류를 해결했습니다.
  - `test/unit/cloud-api-adapter.test.js`에 `lifecycle[]=active` 검증 및 bare `lifecycle=` 회귀 방지 단언을 추가했습니다.
