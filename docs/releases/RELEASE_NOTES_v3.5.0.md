# v3.5.0 (2026-12-02)

## 핵심 변경사항
**Extenra `v3.8.3`** 최신 릴리즈에 맞춰 데스크톱 및 모바일 우선 원격 웹 호환성을 전면 업그레이드했습니다. 반응형 모바일 모달 크기 대응, 원격 워크스페이스 iframe 위임 지원, 한국어 IME 입력 조합 보호, `trusted` 플러그인 호스트 명시 승인 업데이트 UX, 그리고 크로스 OS LF 정규화 비트 재현 패키징을 포함합니다.

## 업그레이드 및 호환성 변경
- **최소 호스트 요구 버전 `Extenra >= 3.8.3` 상향**: `v3.5.0`으로 업그레이드하기 전에 데스크톱 Extenra 호스트를 최신 버전(`node ./bin/addon-host.js --upgrade`)으로 먼저 업그레이드해 주세요.
- **신뢰(`trusted`) 플러그인 업데이트 호스트 명시 승인(`Extenra >= 3.8.2`)**: Extenra `v3.8.2` 이상부터 `trusted` 플러그인 업데이트는 백그라운드 자동 적용 대신 **Extenra 설정 → 애드온 관리**에서 사용자의 명시적 승인을 거칩니다. 빠른 설정 모달에서 최신 버전 확인 후 호스트 승인이 필요한 경우 오류 대신 명확한 안내 배너로 이동 경로를 표시합니다.

## 상세 변경 내역

### 보안 강화
- 릴리즈 패키징 및 Userscript 빌드 과정을 격리 스테이징 디렉터리와 원자적 쓰기 경로로 강화하고, 로컬 파일시스템 경계·비정상 링크 대상·모호한 Windows 경로 표기를 더욱 엄격하게 차단하도록 개선했습니다.

### 신규 기능
- **Extenra v3.8.x 업데이트 정책 UX 대응**: `trusted` 플러그인 호스트 승인 안내, 권한 확장 승인 요청, 사용자 동작 필수, 요청 속도 제한, 정책 비활성화, 체크섬 누락, 플러그인 ID 불일치 등 Extenra `v3.8.2`~`v3.8.3`의 모든 업데이트 응답에 맞춤형 한국어 안내 및 경고 상태를 적용했습니다.
- **원격 웹 워크스페이스 Iframe 지원**: 데스크톱 iframe 격리는 그대로 유지하면서 Extenra `v3.8.0+` 호스트 관리 원격 웹 서브프레임 환경에서 번역기가 정상 마운트되도록 지원했습니다.
- **한국어 IME 조합 및 편집 영역 보호**: 한글 IME 조합 중(`compositionstart`/`compositionend`/`compositioncancel`/`blur`) DOM 감시 스캔을 안전하게 지연하고, 편집 가능한 영역 변경을 무시하며 활성 입력창 및 모든 `contenteditable` 변형을 고정 UI 치환에서 제외했습니다.

### 개선 및 변경
- **모바일 우선 반응형 모달**: 빠른 설정 모달이 Extenra `v3.8.0+`의 `--ag-overlay-max-height` 뷰포트 높이와 `env(safe-area-inset-bottom)` 하단 안전 영역, 좁은 화면 제목 줄바꿈을 준수하도록 개선했습니다.
- **크로스 OS 비트 동일 릴리즈 아카이브**: 패키징 시 텍스트 파일 줄바꿈을 LF로 정규화하고 저장소 `.gitattributes`를 추가해 Windows, macOS, Linux 어디서 빌드해도 동일한 `.tar.gz` 체크섬을 재현합니다.
- **문서·매니페스트·CI 동기화**: 매니페스트, CLI, README, `SECURITY.md`/`SECURITY.ko.md`, 스킬 문서, 운영·설치 가이드 및 CI를 `Extenra >= 3.8.3` 기준으로 일괄 동기화했습니다.

### 테스트
- Extenra `v3.8.3` SDK 정적 분석기(`dist/renderer.js` 및 Userscript 모두 위반 0건), 실 Extenra `v3.8.3` 업데이트 관리자 호스트 승인 계약, IME 조합 지연, 원격 웹 서브프레임 마운트, 격리 스테이징 안전성, CRLF/LF 비트 동일 아카이브 재현성 자동 테스트를 추가했습니다.

## 호환성 및 전체 변경 이력
- **지원 환경**: Antigravity 2.0 데스크톱 (Windows / macOS / Linux) 및 원격 웹, `Extenra 3.8.3 이상` (`AddonManifest.v3`)
- **전체 변경 비교**: https://github.com/jaeseongs95/antigravity-ko-translator/compare/v3.4.3...v3.5.0
