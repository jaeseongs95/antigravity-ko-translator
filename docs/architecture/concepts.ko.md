# 핵심 개념

[English](concepts.md) · [문서 목차](../guide.ko.md)

이 문서는 **Antigravity 한국어 추론·UI 번역기**의 핵심 개념인 비파괴 읽기 전용 DOM 오버레이 모델, 토큰 보존 번역 파이프라인, 캐시 무효화 및 실행 표면 간 차이를 설명합니다.

## 읽기 전용 DOM 오버레이 모델

이 플러그인은 Antigravity 애플리케이션 상태를 읽기 전용으로 취급합니다. React Fiber, Angular 내부 상태, Language Server 통신 또는 Electron 메인 프로세스에 개입하지 않습니다.

- **Thinking 번역**: 추론 컨테이너에 영문 문단이 렌더링되면 원본 DOM 구조를 훼손하지 않고 형제 오버레이 컨테이너(`.agy-ko-thought-wrap`)에 한국어 번역문을 표시합니다. 호스트 업데이트나 플러그인 해제 시 원형이 그대로 유지됩니다.
- **정적 UI 한글화**: 워크벤치 고정 라벨은 결정적 사전과 패턴 매처로 한글화합니다. 원본 텍스트와 속성 복원 정보는 메모리 내 비공개 참조에 격리되어 비활성화 또는 해제 시 깨끗하게 원복됩니다.
- **영구 제외 구역**: 코드 뷰어, diff·구문 강조 줄, 고정폭 블록, 터미널, 사용자 입력창, 에이전트 본문 응답, `[translate="no"]`, `[data-agy-no-translate="true"]`, 그리고 Shadow DOM 경계 너머의 호스트·타 플러그인 슬롯(`dom.isElementInsideIgnored()`)은 번역에서 영구 제외됩니다.

## 토큰 보존 번역 파이프라인

기술 추론 문장은 영문 설명과 코드 스팬, CLI 플래그, 식별자, 파일 경로가 섞여 있습니다. 원문을 그대로 번역기에 보내면 식별자와 기호가 손상됩니다.

```mermaid
flowchart LR
  Source["원문 문단"] --> Tokenize["DOM·텍스트 토크나이저\n코드·플래그·경로 보호"]
  Tokenize --> Translate["선택된 번역 프로바이더\n(구글 / 로컬 LLM / Cloud API / 커스텀)"]
  Translate --> Guard["출력 품질 가드\n조사 교정 · 토큰 누출 검사"]
  Guard --> Restore["토큰 복원 및 오버레이 렌더링"]
```

1. **토크나이징**: 다중 백틱 코드 스팬, 인라인 `<code>` 요소, CLI 플래그, 파일 경로를 번호가 매겨진 센티넬 토큰(`⟦C0⟧`, `⟦T0⟧`)으로 치환합니다. 마크업이 없는 일반 문단은 무복제 고속 경로를 사용합니다.
2. **중복 요청 병합**: 동일한 진행 중(in-flight) 요청은 취소 신호를 지원하는 공유 Promise로 병합해 잦은 DOM 변이에도 중복 네트워크 호출을 방지합니다.
3. **품질 검증 및 조사 정규화**: 번역 결과에서 센티넬 토큰 누출이나 비정상 문자 혼입을 검사하고, 복원된 영문·코드 토큰 뒤의 한국어 조사를 교정하며, 검증 실패 출력은 캐시하지 않고 거부합니다.

## 캐시 에포크 무효화 및 저장소 분리

- **캐시 전용 `localStorage`**: 브라우저 `localStorage`에는 프로바이더와 설정 변형 키로 구분된 LRU 번역 캐시만 저장합니다. 보안에 민감한 설정은 `localStorage`에서 절대 읽지 않습니다.
- **에포크 무효화**: 프로바이더 전환, 로컬 LLM·Cloud API 파라미터 변경, 또는 **캐시 초기화** 시 번역 에포크를 증가시키고 진행 중인 이전 요청을 중단해 오래된 번역이 새 설정을 덮어쓰지 못하게 합니다.

## 데스크톱과 원격 웹 실행 표면 비교

| 항목 | Antigravity 데스크톱 (`antigravity-desktop`) | Antigravity 원격 웹 (`antigravity-remote-web`) |
| --- | --- | --- |
| 설정 영속성 | `settingsBridge` 기반 원자적 잠금 파일(`ko_translator_settings.json`) | 호스트 관리 스토리지(`ctx.storage`) |
| 최초 기동 시 설정 누락 | Fail-Closed(`enabled: false`, 외부 호출 0건) | 최초 기동에 한해 안전 기본값(`google-translate`)으로 시작 |
| 손상된 설정 | 명시적 복구 전까지 Fail-Closed | 명시적 복구 전까지 Fail-Closed |
| 자격증명 금고 | Extenra OS 암호화 시크릿 금고(`ctx.secrets`) | Extenra Remote Bridge 또는 단독 실행 시 임시 세션 메모리 |
| 로컬 루프백 (`11434`) | Extenra 호스트 정책(`localLoopback: [11434]`)으로 통제 | 구성 시 원격 웹 루프백 경로 허용 |
