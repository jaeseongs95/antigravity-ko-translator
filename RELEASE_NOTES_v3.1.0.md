# v3.1.0 (2026-11-26)

Extenra `v3.3.0`의 호스트 격리 시크릿 저장소를 연동해 OpenAI, Anthropic Claude, Google Gemini 및 OpenAI 호환 HTTPS 외부 API 번역 엔진을 추가한 릴리즈입니다.

## 핵심 변경사항
- 3번째 내장 번역 엔진(**외부 API**)을 추가해 OpenAI, Anthropic Claude, Google Gemini 및 OpenAI 호환 HTTPS 제공자를 지원합니다.
- Extenra `v3.3.0` 호스트 시크릿 저장소를 연동해 API 키가 설정 파일이나 `localStorage`에 평문으로 저장되지 않도록 격리했습니다.
- 빠른 설정 UI에 외부 API 설정 카드, 키 저장 방식 배지, 키 삭제 및 연결 테스트 기능을 추가했습니다.

## 업그레이드 안내 및 호환성 변경
- **호환성**: 호스트 관리 외부 API 키 저장 기능을 사용하려면 `Extenra 3.3.0 이상`이 필요합니다.

## 상세 변경 내역

### 보안 강화
- API 키를 Extenra 호스트 시크릿 저장소(`allowRead: false`)에만 격리 보관하고 호스트가 직접 요청 헤더를 주입하도록 구현해, 설정 파일이나 `localStorage`의 평문 키 저장을 원천 차단했습니다.
- 모든 외부 Cloud API 엔드포인트에 엄격한 HTTPS 비-루프백 주소 검증을 적용했습니다.

### 신규 기능
- 코드·경로·식별자 토큰 원형 보존을 지원하는 OpenAI, Anthropic(Claude), Google Gemini, OpenAI 호환 HTTPS 외부 API 번역 엔진을 추가했습니다.
- 빠른 설정 UI에 **외부 API** 카드(프리셋·모델·HTTPS 주소·타임아웃·API 키 입력창·저장 모드 배지·`[키 삭제]`·`[연결 테스트]`)와 상태바 `번역:API` 표시를 추가했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.3.0 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: `https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.0.0...v3.1.0`
