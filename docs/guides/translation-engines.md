# 번역 엔진 설정 가이드

[문서 목차](../guide.md)

이 가이드는 설치된 플러그인에서 3종 내장 번역 엔진(**구글 번역**, **로컬 LLM**, **외부 Cloud API**)과 선언적 **사용자 정의 HTTP 프로바이더**를 설정하는 방법을 안내합니다.

## 사전 요구사항
- Antigravity 데스크톱 또는 원격 웹에 플러그인 설치 및 승인 완료([설치 가이드](installation.md) 참고).
- 로컬 LLM 사용 시: `http://127.0.0.1:11434`에서 실행 중인 Ollama 또는 OpenAI 호환 서버(또는 승인된 HTTPS 엔드포인트).
- 외부 Cloud API 사용 시: OpenAI, Anthropic, Google Gemini 또는 OpenAI 호환 제공자의 API 키.

## 절차 1: 빠른 설정 모달에서 엔진 전환

1. 하단 상태바 버튼(`번역:구글`, `번역:LLM`, `번역:API` 또는 `번역:꺼짐`)을 클릭해 정중앙 빠른 설정 모달을 엽니다.
2. 엔진 카드 중 **구글 번역**, **로컬 LLM**, **외부 API** 중 하나를 선택합니다.
3. 설정을 저장합니다. 이전 프로바이더의 캐시가 무효화되고 화면의 Thinking 블록이 새 엔진으로 다시 번역됩니다.
4. 구글 번역과 로컬 LLM을 한 번에 전환하려면 상태바 버튼을 `Shift+클릭`하거나 호스트 커맨드 `toggle-engine`을 실행합니다.

## 절차 2: 로컬 LLM 연결 (Ollama 또는 OpenAI 호환)

1. 로컬 모델 서버(예: `http://127.0.0.1:11434`의 `ollama serve`)를 실행하고 `gemma3:4b` 같은 번역 가능 모델을 준비합니다.
2. 빠른 설정 모달에서 **로컬 LLM**을 선택합니다.
3. **API 형식**을 `ollama` 또는 `openai`로 선택하고, **기본 URL**(`http://127.0.0.1:11434`)과 **모델명**을 입력합니다.
4. 저장 전에 **연결 테스트**를 클릭해 응답을 확인합니다.
5. 루프백 대신 원격 HTTPS LLM 서버를 사용하려면 `llmConfig`에 `allowRemoteHttps: true`를 설정하고 Extenra에서 해당 HTTPS 호스트를 승인합니다.

> 로컬 LLM과 외부 Cloud API 어댑터는 여러 문단을 묶어 처리하는 다건 배치 번역(`translateBatch`)을 지원하며, 응답 형식이 어긋나면 단건 번역으로 자동 폴백합니다.

## 절차 3: 외부 Cloud API 연결

1. 빠른 설정 모달에서 **외부 API**를 선택합니다.
2. 제공자 프리셋을 선택합니다.
   - **OpenAI**: `https://api.openai.com/v1` 고정
   - **Anthropic (Claude)**: `https://api.anthropic.com` 고정
   - **Google Gemini**: `https://generativelanguage.googleapis.com` 고정
   - **OpenAI 호환**: 공개 HTTPS 엔드포인트 직접 지정 가능(기본값 `https://openrouter.ai/api/v1`)
3. API 키를 입력해 Extenra 호스트 시크릿 금고(`ctx.secrets`, 쓰기 전용)에 저장합니다. 키는 `ko_translator_settings.json`이나 `localStorage`에 기록되지 않습니다.
4. **모델 불러오기**를 클릭해 제공자의 `/models` API에서 서비스 중인 텍스트 모델 목록을 직접 조회하거나, `직접 입력...`으로 모델 ID를 입력합니다.
5. **연결 테스트**를 통과한 뒤 설정을 저장합니다.

> 공식 1st-party 프리셋 간 전환 시 엔드포인트 URL이 해당 제공자의 공식 HTTPS 오리진으로 자동 초기화되어 벤더별 자격증명 격리를 유지합니다.

## 절차 4: 선언적 사용자 정의 HTTP 프로바이더 등록

1. `~/.gemini/antigravity/ko_translator_settings.json`의 `customProviders` 배열에 항목을 추가합니다(최대 16개).
2. 내장 프로바이더 ID 및 별칭과 충돌하지 않는 고유한 `id`를 지정합니다(예약 ID 목록은 [설정 레퍼런스](../reference/configuration.md) 참고).
3. `endpointUrl`(기본 루프백 HTTP, 원격은 `allowRemoteHttps: true` + HTTPS), `method: "POST"`, `{{text}}`·`{{sourceLang}}`·`{{targetLang}}` 변수를 사용하는 `bodyTemplate`, 점(`.`) 구분 `responsePath`를 지정합니다. 인증 헤더나 URL 쿼리 문자열에는 비밀 값을 넣지 않습니다.
4. `"provider"` 값을 추가한 사용자 정의 `id`로 지정하고 `npm run status`로 검증합니다.

`customProviders` 설정 예시:

```json
{
  "id": "my-local-translator",
  "label": "Local Translator Service",
  "endpointUrl": "http://127.0.0.1:11434/translate",
  "method": "POST",
  "bodyTemplate": {
    "text": "{{text}}",
    "source": "{{sourceLang}}",
    "target": "{{targetLang}}"
  },
  "responsePath": "data.translatedText",
  "allowRemoteHttps": false,
  "maxConcurrency": 2,
  "timeoutMs": 15000
}
```

## 검증

1. 데스크톱에서 `npm run status`를 실행해 `settingsCorrupted: false`와 의도한 `settings.provider` 값을 확인합니다.
2. Antigravity에서 Thinking 블록을 열거나 빠른 설정 모달의 **지금 다시 번역**을 눌러 오류 없이 한국어 번역이 표시되는지 확인합니다.

## 문제 해결

| 증상 / 오류 코드 | 원인 | 해결 방법 |
| --- | --- | --- |
| `ERR_CLOUD_API_HTTPS_REQUIRED` | Cloud API URL이 HTTP이거나 루프백·사설 주소임 | 공개 `https://` 엔드포인트 사용 |
| `ERR_CLOUD_API_PRESET_HOST_MISMATCH` | 공식 1st-party 프리셋에 비공식 호스트명이 지정됨 | 공식 프리셋 오리진으로 초기화하거나 `openai-compat` 선택 |
| `ERR_NET_HOST_NOT_ALLOWED` | 대상 HTTPS 호스트가 `addon-manifest.v3.json` `httpsHosts` 또는 사용자 승인 목록에 없음 | Extenra에서 해당 호스트를 승인하거나 사전 선언된 제공자 호스트 사용 |
| `ERR_NET_LOOPBACK_NOT_ALLOWED` | `11434` 외 포트이거나 실행 표면에서 루프백이 허용되지 않음 | 로컬 LLM을 `127.0.0.1:11434`에 바인딩하고 Extenra 루프백 권한 확인 |
| `FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG` | `ko_translator_settings.json`에 평문 API 키 필드가 기록됨 | JSON에서 평문 키 필드를 제거하고 빠른 설정 모달(`ctx.secrets`)로 저장 |
