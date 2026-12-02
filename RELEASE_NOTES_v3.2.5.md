# v3.2.5 (2026-11-30)

Anthropic Claude 5+ 최신 모델의 `temperature` 파라미터 폐지로 인한 HTTP 400 오류를 해결하고, Adaptive Thinking 모델의 출력 여유 토큰 및 Gemini 응답 필터링을 개선한 릴리즈입니다.

## 핵심 변경사항
- Anthropic Messages API 및 OpenAI 호환 경로의 `claude-*` 모델 요청에서 폐지된 `temperature` 파라미터를 제거해 최신 Claude 모델 호환성을 복구했습니다.
- 추론(Thinking) 지원 클라우드 모델의 출력 토큰 여유를 확대하고, Gemini 내부 사고 블록이 번역 결과에 섞이지 않도록 필터링했습니다.
- 향후 다른 제공자·모델이 `temperature` 파라미터를 HTTP 400으로 거부할 경우 자동으로 제외하고 재시도(모델별 캐싱)하는 폴백을 추가했습니다.

## 상세 변경 내역

### 개선 및 변경
- 추론 지원 클라우드 모델의 출력 토큰 한도를 연결 테스트 `512`, 번역 `2048`로 상향해 Adaptive Thinking이 최종 한국어 번역을 잘라내지 않도록 개선했습니다.
- Gemini 응답에서 내부 사고 파트를 제외해 최종 번역 텍스트만 표시하도록 보강했습니다.

### 버그 수정
- Anthropic Claude 5+ / Opus 4.7+ 모델을 직접 또는 OpenAI 호환 게이트웨이로 호출할 때 발생하던 `temperature` 폐지 HTTP 400 오류를 수정했습니다.
- 제공자가 `temperature` 파라미터를 HTTP 400으로 거부할 때 파라미터를 제외하고 1회 자동 재시도하도록 수정했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.2.4...v3.2.5`
