# v3.2.0 (2026-11-26)

빠른 설정 UI에 벤더 라이브 모델 목록 조회 기능을 추가하고, 최신 OpenAI 추론 모델 호환성과 API 오류 진단을 개선한 릴리즈입니다.

## 핵심 변경사항
- OpenAI, Anthropic, Google Gemini 및 OpenAI 호환 API의 라이브 모델 목록을 조회하는 `<select>` 박스와 `[불러오기]` 버튼(및 `직접 입력...`)을 추가했습니다.
- 최신 OpenAI 추론 및 채팅 모델(`max_completion_tokens` 및 추론 토큰 여유 예산) 호환성을 확보했습니다.
- HTTP 오류 시 민감 정보가 마스킹된 서버 오류 메시지를 표시하고 버튼 줄바꿈 UI 결함을 수정했습니다.

## 상세 변경 내역

### 보안 강화
- 빠른 설정 진단 UI에 외부 API 오류 메시지를 표시하기 전에 API 키·인증 토큰 패턴을 자동으로 `[REDACTED]` 마스킹하도록 적용했습니다.

### 신규 기능
- 외부 API 설정 카드에 벤더별 모델 선택 `<select>` 박스, Extenra `ctx.secrets` 기반 라이브 `[불러오기]`, 키 저장 시 자동 갱신 및 `직접 입력...` 옵션을 추가했습니다.

### 버그 수정
- 최신 OpenAI 모델(`gpt-5*`, `gpt-6-luna`, `o1`/`o3`/`o4`)에서 `max_completion_tokens` 사용, 추론 모델 `temperature: 0` 생략 및 출력 한도 상향으로 HTTP 400 오류를 해결했습니다.
- 빠른 설정 모달의 `키 삭제` 등 액션 버튼 텍스트가 두 줄로 줄바꿈되던 레이아웃 문제를 수정했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.1.0...v3.2.0`
