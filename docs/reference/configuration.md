# 설정 레퍼런스

[문서 목차](../guide.md)

`~/.gemini/antigravity/ko_translator_settings.json`(데스크톱) 및 Extenra `ctx.storage`(원격 웹)의 정본 스키마, 기본값, 프로바이더 별칭, 제약 조건 및 검증 오류 코드입니다.

## 최상위 설정 스키마

| 키 | 자료형 | 기본값 | 제약 조건 | 설명 |
| --- | --- | --- | --- | --- |
| `schemaVersion` | integer | `1` | 반드시 `1` | 설정 스키마 버전 |
| `enabled` | boolean | `true` | 엄격 boolean | 전체 번역 및 UI 한글화 마스터 스위치 |
| `translateThinking` | boolean | `true` | 엄격 boolean | Thinking 블록 번역 활성화 여부 |
| `showThinking` | boolean | `true` | 엄격 boolean | Thinking 영역 표시 유지 여부 |
| `translateStaticUi` | boolean | `true` | 엄격 boolean | 영문 고정 워크벤치 UI 한글화 활성화 여부 |
| `provider` | string | `"google-translate"` | 내장 ID·별칭 또는 `/^[a-z0-9][a-z0-9._:-]{0,63}$/` | 활성 번역 프로바이더 |
| `llmConfig` | object | 아래 `llmConfig` 참고 | 검증된 객체, 허용 5필드만 직렬화, 비밀 필드 금지 | 로컬 LLM 어댑터 설정 |
| `cloudApiConfig` | object | 아래 `cloudApiConfig` 참고 | 검증된 객체, 허용 4필드만 직렬화, 비밀 필드 금지 | 외부 Cloud API 설정 |
| `customProviders` | array | `[]` | 최대 `16`개, 고유·비예약 ID | 선언적 사용자 정의 HTTP 프로바이더 목록 |

## 내장 프로바이더 ID 및 예약 별칭

사용자 정의 프로바이더는 아래 정식 내장 ID 및 별칭을 등록할 수 없습니다.

| 정식 ID | 예약 별칭 |
| --- | --- |
| `google-translate` | `google`, `gtx` |
| `local-llm` | `local`, `llm`, `ollama` |
| `cloud-api` | `cloud`, `api`, `openai`, `claude`, `anthropic`, `gemini` |

## `llmConfig` 객체

| 키 | 자료형 | 기본값 | 제약 조건 | 설명 |
| --- | --- | --- | --- | --- |
| `baseUrl` | string | `"http://127.0.0.1:11434"` | 기본 루프백 HTTP; HTTPS는 `allowRemoteHttps: true` 필요; 제어문자 및 비밀 쿼리·프래그먼트 금지 | 모델 서버 기본 URL |
| `model` | string | `"gemma3:4b"` | 비어 있지 않은 문자열, 제어문자 금지, 최대 `128`자 | 모델 식별자 |
| `apiFormat` | string | `"ollama"` | `"ollama"`, `"openai"`(`"openai-compat"`은 `"openai"`로 정규화) | 요청/응답 프로토콜 |
| `allowRemoteHttps` | boolean | `false` | 엄격 boolean | 비루프백 공개 HTTPS 엔드포인트 허용 여부 |
| `timeoutMs` | integer | `15000` | `1000..120000` | 요청 타임아웃(밀리초) |

## `cloudApiConfig` 객체

API 키는 `cloudApiConfig`에 저장되지 않으며, Extenra `ctx.secrets`(`allowRead: false`)의 제공자별 격리 금고 슬롯에만 보관됩니다.

| 키 | 자료형 | 기본값 | 제약 조건 | 설명 |
| --- | --- | --- | --- | --- |
| `preset` | string | `"openai"` | `openai`, `anthropic`, `gemini`, `openai-compat`(별칭 정규화) | 벤더 프로토콜 프리셋 |
| `baseUrl` | string | `"https://api.openai.com/v1"` | 공개 비루프백 HTTPS 전용; 1st-party 프리셋은 공식 호스트 고정; 제어문자 및 비밀 쿼리·프래그먼트 금지 | 엔드포인트 기본 URL |
| `model` | string | `""` | 비어 있지 않을 때 `/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,127}$/`, 제어문자 금지 | 선택된 모델 ID(라이브 `/models` 조회 또는 직접 입력) |
| `timeoutMs` | integer | `20000` | `1000..120000` | 요청 타임아웃(밀리초) |

### Cloud API 프리셋

| 프리셋 | 별칭 | 기본 Base URL | 호스트 고정 | 인증 헤더 |
| --- | --- | --- | --- | --- |
| `openai` | `gpt` | `https://api.openai.com/v1` | `api.openai.com` | `Authorization: Bearer <secret>` |
| `anthropic` | `claude` | `https://api.anthropic.com` | `api.anthropic.com` | `x-api-key: <secret>` |
| `gemini` | `google`, `google-gemini` | `https://generativelanguage.googleapis.com` | `generativelanguage.googleapis.com` | `x-goog-api-key: <secret>` |
| `openai-compat` | `compat`, `openrouter`, `deepseek`, `groq`, `custom` | `https://openrouter.ai/api/v1` | 사용자 승인 공개 HTTPS | `Authorization: Bearer <secret>` |

## `customProviders[]` 항목 스키마

| 키 | 자료형 | 필수 | 기본값 | 제약 조건 |
| --- | --- | :---: | --- | --- |
| `id` | string | 예 | — | 소문자 식별자; 내장 ID·별칭과 중복 불가; 배열 내 고유 |
| `label` | string | 아니오 | `id` | 제어 문자 제거, 최대 `80`자 |
| `endpointUrl` | string | 예 | — | 루프백 HTTP 또는 공개 HTTPS(`allowRemoteHttps: true`); 제어문자 및 비밀 쿼리·프래그먼트 금지 |
| `method` | string | 아니오 | `"POST"` | 반드시 `"POST"` |
| `headers` | object | 아니오 | `{}` | 생략 시 `{}`; 지정 시 일반 객체만 허용(배열·`null`·원시값 및 프로토타입 오염 키 거부); 유효한 RFC 헤더명; 인증·쿠키·정본 비밀 키(`apiKey`, `token`, `password`, `secret` 등)·홉별·`Content-Type`·`Sec-*`·`Proxy-*` 헤더 금지 |
| `bodyTemplate` | JSON 값 | 예 | — | 최대 중첩 깊이 `16`; `__proto__`, `constructor`, `prototype` 키 및 평문 비밀 필드(`apiKey`, `secret`, `token`, `password` 등) 중첩 포함 금지; `{{text}}`, `{{sourceLang}}`, `{{targetLang}}` 지원 |
| `responsePath` | string | 예 | — | 비어 있지 않은 점(`.`) 구분 경로; `__proto__`, `prototype`, `constructor` 금지 |
| `allowRemoteHttps` | boolean | 아니오 | `false` | 엄격 boolean; 공개 HTTPS 엔드포인트 허용 여부 |
| `maxConcurrency` | integer | 아니오 | `2` | 제한된 양의 정수 |
| `timeoutMs` | integer | 아니오 | `15000` | `1000..120000` |

## 검증 및 저장소 오류 코드

| 코드 | 재시도 가능 | 의미 |
| --- | :---: | --- |
| `SETTINGS_LOCK_BUSY` | 예 | 다른 프로세스가 `ko_translator_settings.json` 배타적 잠금을 보유 중임 |
| `SETTINGS_FILE_CORRUPTED` | 아니오 | 설정 파일이 JSON 파싱 또는 엄격 스키마 검증에 실패함 |
| `ERR_SETTINGS_SYMLINK_FORBIDDEN` | 아니오 | 설정 파일 또는 조상 디렉터리에 심볼릭 링크·NTFS 정션이 감지되어 차단됨 |
| `ERR_SETTINGS_NON_REGULAR_FILE` | 아니오 | 설정 대상 경로가 일반 파일이 아님(예: 디렉터리 또는 특수 파일) |
| `ERR_SETTINGS_NON_DIRECTORY` | 아니오 | 설정 경로의 조상 항목이 디렉터리가 아님 |
| `ERR_SETTINGS_UNSAFE_PATH` | 아니오 | 설정 경로가 비어 있거나 UNC·장치 경로·제어문자·예약 장치명 등 안전하지 않은 형식임 |
| `ERR_SETTINGS_MUST_BE_OBJECT` | 아니오 | V3 설정 저장 입력이 일반 객체가 아님(`null`, 배열, 원시값 등) |
| `ERR_SETTINGS_INVALID_JSON` | 아니오 | V3 설정 직렬화·병합 과정에서 유효한 설정 객체를 구성할 수 없음 |
| `ERR_SETTINGS_BRIDGE_READ_FAILED` | 예 | V3 설정 브리지에서 설정 스냅샷을 읽는 중 호스트 읽기 오류가 발생함 |
| `ERR_SETTINGS_WRITE_FAILED` | 예 | V3 설정 스토리지 쓰기 작업이 호스트 계층에서 실패함 |
| `ERR_INSTANCE_DISPOSED` | 아니오 | 이미 정리(`dispose`)된 호스트 어댑터 인스턴스에서 설정 저장을 시도함 |
| `ERR_NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN` | 아니오 | Cloud API 등 HTTPS 전용 엔드포인트에서 표준 포트(`443`) 이외의 포트가 지정됨 |
| `ERR_SETTINGS_IMPORT_EMPTY` | 아니오 | 설정 백업 가져오기 입력 텍스트가 비어 있음 |
| `ERR_SETTINGS_IMPORT_TOO_LARGE` | 아니오 | 설정 백업 JSON 크기가 최대 한도(`65536`바이트)를 초과함 |
| `ERR_SETTINGS_IMPORT_INVALID_JSON` | 아니오 | 설정 백업 문자열이 유효한 JSON 객체가 아님 |
| `ERR_SETTINGS_IMPORT_INVALID_LLM_CONFIG` | 아니오 | 설정 백업의 `llmConfig` 필드가 스키마·범위·형식 제약을 위반함 |
| `ERR_SETTINGS_IMPORT_INVALID_CLOUD_CONFIG` | 아니오 | 설정 백업의 `cloudApiConfig` 필드가 스키마·프리셋·범위 제약을 위반함 |
| `ERR_SETTINGS_IMPORT_INVALID_CUSTOM_PROVIDERS` | 아니오 | 설정 백업의 `customProviders` 필드가 배열이 아님 |
| `ERR_UNSAFE_JSON_PROTO_KEY` | 아니오 | JSON 입력에 `__proto__`, `constructor`, `prototype` 키가 포함됨 |
| `UNSUPPORTED_SETTINGS_SCHEMA_VERSION` | 아니오 | `schemaVersion`이 `1`이 아님 |
| `INVALID_SETTINGS_PATCH` | 아니오 | 설정 저장 패치 인자가 일반 객체가 아님 |
| `INVALID_BOOLEAN_SETTING` | 아니오 | 4개 불리언 토글 중 하나에 비불리언 값이 전달됨 |
| `INVALID_PROVIDER_ID` | 아니오 | `provider` 식별자가 형식을 위반하거나 내장·등록된 사용자 정의 프로바이더와 일치하지 않음 |
| `FORBIDDEN_SECRET_FIELD_IN_SETTINGS` | 아니오 | 설정 최상위 객체에 평문 비밀 필드(`apiKey`, `secret`, `token`, `password` 등 28종(Extenra 호스트 계약 정렬, 대소문자·구분자 정규화 및 중첩 깊이 32 초과 Fail-Closed 포함))가 포함됨 |
| `FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG` | 아니오 | `llmConfig`에 평문 비밀 필드(`apiKey`, `secret`, `token`, `password` 등 28종(Extenra 호스트 계약 정렬, 대소문자·구분자 정규화 및 중첩 깊이 32 초과 Fail-Closed 포함))가 포함됨 |
| `FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG` | 아니오 | `cloudApiConfig`에 평문 비밀 필드(`apiKey`, `secret`, `token`, `password` 등 28종(Extenra 호스트 계약 정렬, 대소문자·구분자 정규화 및 중첩 깊이 32 초과 Fail-Closed 포함))가 포함됨 |
| `FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER` | 아니오 | `customProviders[]` 항목 최상위에 평문 비밀 필드(`apiKey`, `secret`, `token`, `password` 등 28종(Extenra 호스트 계약 정렬, 대소문자·구분자 정규화 및 중첩 깊이 32 초과 Fail-Closed 포함))가 포함됨 |
| `FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY` | 아니오 | `customProviders[].bodyTemplate` 내부(중첩 객체·배열 포함)에 평문 비밀 필드가 포함됨 |
| `FORBIDDEN_SECRET_HEADER_IN_HOST_SETTINGS` | 아니오 | `customProviders[].headers`에 인증·쿠키 또는 정본 비밀 키 이름 헤더가 포함됨 |
| `FORBIDDEN_SECRET_QUERY_IN_HOST_SETTINGS` | 아니오 | `customProviders[].endpointUrl`에 비밀 형태 쿼리·프래그먼트 파라미터가 포함됨 |
| `FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL` | 아니오 | `llmConfig.baseUrl`에 비밀 형태 쿼리·프래그먼트 파라미터가 포함됨 |
| `INVALID_LLM_CONFIG` | 아니오 | `llmConfig`가 일반 객체가 아님 |
| `INVALID_ALLOW_REMOTE_HTTPS` | 아니오 | `llmConfig.allowRemoteHttps` 또는 `customProviders[].allowRemoteHttps`가 boolean이 아님 |
| `INVALID_LLM_BASE_URL` | 아니오 | `llmConfig.baseUrl`이 비문자열·빈 문자열·제어문자 포함이거나 허용된 엔드포인트 URL 규약을 위반함 |
| `INVALID_LLM_MODEL` | 아니오 | `llmConfig.model`이 비문자열·빈 문자열·128자 초과이거나 제어문자를 포함함 |
| `INVALID_API_FORMAT` | 아니오 | `llmConfig.apiFormat`이 `"ollama"`, `"openai"`, `"openai-compat"` 이외의 값임 |
| `INVALID_TIMEOUT_MS` | 아니오 | `llmConfig.timeoutMs`가 `1000..120000` 범위의 유한 숫자가 아님 |
| `INVALID_CLOUD_API_CONFIG` | 아니오 | `cloudApiConfig`가 일반 객체가 아님 |
| `INVALID_CLOUD_API_PRESET` | 아니오 | `cloudApiConfig.preset`이 비문자열이거나 등록되지 않은 프리셋임 |
| `INVALID_CLOUD_API_BASE_URL` | 아니오 | `cloudApiConfig.baseUrl`이 비문자열·빈 문자열·제어문자 포함이거나 유효하지 않은 URL임 |
| `INVALID_CLOUD_API_MODEL` | 아니오 | `cloudApiConfig.model`이 비문자열이거나 제어문자를 포함함 |
| `INVALID_CLOUD_API_TIMEOUT_MS` | 아니오 | `cloudApiConfig.timeoutMs`가 `1000..120000` 범위의 유한 숫자가 아님 |
| `ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN` | 아니오 | `cloudApiConfig.baseUrl`에 비밀 형태 쿼리·프래그먼트 파라미터가 포함됨 |
| `ERR_CLOUD_API_HTTPS_REQUIRED` | 아니오 | Cloud API URL이 공개 비루프백 `https://` 엔드포인트가 아님 |
| `ERR_CLOUD_API_PRESET_HOST_MISMATCH` | 아니오 | 공식 1st-party Cloud API 프리셋 URL이 고정된 공식 호스트명과 불일치함 |
| `ERR_CLOUD_API_MODEL_REQUIRED` | 아니오 | 모델이 필수인 Cloud API 요청·프로브에서 `cloudApiConfig.model`이 비어 있음 |
| `ERR_CLOUD_API_INVALID_MODEL` | 아니오 | `cloudApiConfig.model`이 허용된 모델 식별자 패턴을 위반함 |
| `INVALID_CUSTOM_PROVIDERS_LIST` | 아니오 | `customProviders`가 배열이 아님 |
| `INVALID_CUSTOM_PROVIDER_SPEC` | 아니오 | `customProviders[]` 항목이 필수 필드·메서드·헤더·템플릿·응답 경로 계약을 위반함 |
| `ERR_INVALID_CUSTOM_PROVIDER_URL` | 아니오 | `customProviders[].endpointUrl`이 제어문자를 포함하거나 엔드포인트 URL 정책을 위반함 |
| `TOO_MANY_CUSTOM_PROVIDERS` | 아니오 | `customProviders` 항목이 `16`개를 초과함 |
| `DUPLICATE_CUSTOM_PROVIDER_ID` | 아니오 | 둘 이상의 `customProviders` 항목이 동일한 정규화 `id`를 사용함 |
