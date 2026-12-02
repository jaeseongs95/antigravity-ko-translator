# ADR-0002: 외부 Cloud API용 쓰기 전용 호스트 시크릿 격리(`ctx.secrets` + `secretHeaders`)

[ADR 목록](README.md) · [문서 목차](../../guide.md)

- **상태**: Accepted
- **날짜**: 2026-11-29

## 배경
외부 Cloud API 번역 프로바이더(OpenAI, Anthropic, Google Gemini, OpenAI 호환 서비스)를 지원하려면 사용자 API 키가 필요합니다. 평문 API 키를 `ko_translator_settings.json`이나 브라우저 `localStorage`에 저장하면 백업 사본, 렌더러 검사, 오리진 설정 실수 시 장기 자격증명이 노출될 위험이 큽니다.

## 검토한 대안
1. **Extenra 쓰기 전용 `ctx.secrets`(`allowRead: false`) + 호스트 주입 `net.fetch({ secretHeaders })` 및 1st-party 호스트 고정** — API 키를 Extenra 호스트 시크릿 금고에만 보관하고 렌더러 읽기를 금지하며, 호스트가 정책 승인 HTTPS 호스트에 한해 인증 헤더를 주입하고 공식 1st-party 프리셋은 벤더 공식 호스트명으로 고정합니다.
2. **`ko_translator_settings.json` 내부 암호화 블롭** — 플러그인 설정 파일 내부에서 자체 키 파생을 관리합니다.
3. **`ko_translator_settings.json` 또는 `localStorage` 평문 저장** — 구현은 단순하지만 자격증명 노출 위험이 가장 높습니다.

## 결정 결과
**대안 1(`allowRead: false` 기반 `ctx.secrets` + 호스트 주입 `secretHeaders`)**을 채택합니다. Extenra의 OS 기반 시크릿 금고에 쓰기 전용으로 격리하면 플러그인 파일과 `localStorage`에서 평문 키를 완전히 배제할 수 있고, 호스트 측 URL 허용목록 검증과 1st-party 오리진 고정을 통해 의도하지 않은 도메인으로의 자격증명 전송을 방지합니다.

## 결과 및 트레이드오프
- **긍정적 영향**: `ko_translator_settings.json` 및 `localStorage` 내 평문 API 키 0건, 자격증명 유출 없이 설정 파일 백업·공유 가능, 오류 메시지 내 토큰 패턴 자동 마스킹.
- **트레이드오프**: 설정 파일 백업만으로는 다른 PC로 API 키가 이전되지 않으므로, 새 호스트에서는 빠른 설정 모달에서 API 키를 다시 입력해야 합니다.
