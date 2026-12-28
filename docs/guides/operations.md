# 운영 및 장애 대응 가이드

[문서 목차](../guide.md)

이 가이드는 플러그인 업그레이드, 설정 백업·복구, 손상 설정 복구, 제거·롤백 및 런타임 장애 진단 절차를 안내합니다.

## 사전 요구사항
- Antigravity 데스크톱(`Node.js >= 24.0.0`, `Extenra >= 6.1.0`) 또는 원격 웹에 플러그인 설치 완료.
- 플러그인 디렉터리 및 `addon-host` 실행 터미널 접근 권한.

## 절차 1: 새 버전으로 업그레이드

> **`v5.x` / `v6.0.x`에서 `v6.1.0`으로 업그레이드하는 경우**: Extenra `v6.1.0+`로 먼저 업그레이드한 뒤 `addon-manifest.v4.json`을 재등록하고 `trust-policy.json` v2 기준의 머클 SHA-256 신뢰 승인(`addon-host trust approve ko-thought-translator`)을 1회 다시 실행해야 합니다.

### 방법 A: 호스트 명시 승인 기반 신뢰 업데이트 (데스크톱, Extenra >= 6.1.0)
1. 빠른 설정 모달 하단 업데이트 바에서 **업데이트 확인**을 클릭해 새 릴리즈 여부를 확인합니다.
2. 무결성이 검증된 새 릴리즈(`antigravity-ko-translator-v<version>.tar.gz` + `SHA256SUMS.txt`)가 감지되면 Extenra 설정 화면(**애드온 관리**)에서 업데이트를 명시적으로 승인·적용합니다(`trusted` 플러그인 업데이트는 호스트 승인이 필수입니다).
3. Extenra 설정 화면에서 새 `src/` 모듈 번들 머클 SHA-256(`rendererBundleSha256`) 신뢰 승인을 확인해 활성화합니다.

### 방법 B: 소스에서 수동 업그레이드
1. 대상 릴리즈 태그 또는 커밋을 체크아웃하고 네이티브 모듈 번들 무결성을 검증합니다(런타임·빌드 의존성 0개).

```bash
git fetch --tags
git checkout vX.Y.Z
npm run build
npm run build:check
```

*(선택 사항: 전체 자동화 테스트 `npm test`를 실행하려면 프라이빗 npm 레지스트리 설정 후 `npm ci`로 개발 의존성을 설치합니다.)*

2. 심볼릭 링크 없이 갱신된 실제 파일을 `~/.gemini/config/plugins/ko-thought-translator/`에 미러링합니다([설치 가이드](installation.md) 참고).
3. Extenra에서 `AddonManifest.v4` 재등록 및 새 머클 SHA-256 신뢰 승인을 실행합니다.

```bash
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v4.json
addon-host trust approve ko-thought-translator
```

4. Extenra 원격 웹 번들도 운영하는 경우 `remote-dist`를 재빌드하고 `addon-host --profile remote-web --doctor`를 확인합니다.
5. Antigravity 데스크톱을 재시작하거나 원격 웹을 새로고침합니다.

## 절차 2: 설정 백업 및 복구

### 방법 A: 빠른 설정 모달에서 내보내기·가져오기 (Extenra `ctx.files`)
1. 하단 상태바 버튼을 클릭해 빠른 설정 모달을 엽니다.
2. **설정 내보내기**를 클릭해 `ko-translator-settings-backup.json` 파일로 저장합니다(보안상 API 키는 내보내기에 포함되지 않습니다).
3. 백업 파일을 복원하려면 **설정 가져오기**를 클릭해 JSON 파일을 선택합니다. 플러그인은 스키마·평문 비밀키 부재·엔드포인트 정책을 검증한 뒤 호스트 확인 다이얼로그(`ctx.ui.confirm`) 승인을 거쳐 설정을 적용합니다.

### 방법 B: 데스크톱 파일 직접 백업 및 복구
데스크톱 설정 파일은 `~/.gemini/antigravity/ko_translator_settings.json`에 저장됩니다. API 키는 Extenra 시크릿 금고에 별도 보관되므로 이 파일에 포함되지 않습니다.

1. 수동 편집 전 설정 파일을 백업합니다.

```bash
cp ~/.gemini/antigravity/ko_translator_settings.json ~/.gemini/antigravity/ko_translator_settings.json.bak
```

2. 복구 시에는 Antigravity를 종료한 뒤 백업 파일을 원래 경로로 덮어쓰고 `npm run status`로 검증합니다.

## 절차 3: 손상된 설정 복구

`ko_translator_settings.json`이 JSON 구문 오류나 스키마 검증 실패를 일으키면, 플러그인은 파일을 임의로 덮어쓰지 않고 Fail-Closed(`enabled: false`, `provider: null`, 외부 요청 0건) 상태로 멈춥니다.

1. 정확한 오류 원인을 확인합니다.

```bash
npm run status
```

2. 다음 두 가지 복구 경로 중 하나를 선택합니다.
   - **앱 내 원클릭 복구**: 빠른 설정 모달을 열고 손상 설정 복구 버튼을 클릭합니다(`allowCorruptedRecovery: true`로 안전 기본값 초기화).
   - **수동 수정**: `~/.gemini/antigravity/ko_translator_settings.json`의 잘못된 필드를 수정한 뒤([설정 레퍼런스](../reference/configuration.md) 참고) `npm run status`를 다시 실행합니다.

## 절차 4: 번역 캐시 초기화

1. 상태바 버튼에서 빠른 설정 모달을 엽니다.
2. **캐시 초기화**를 클릭해 영속 스토리지(`ctx.storage` / 폴백 `localStorage`)에 저장된 Thinking 번역 캐시를 비웁니다.
3. **지금 다시 번역**을 클릭해 화면의 Thinking 블록을 새로 번역합니다.

## 절차 5: 제거 및 롤백

1. Extenra나 `app.asar`에 손대지 않고 이 플러그인의 매니페스트 등록과 전용 설정 파일만 제거합니다.

```bash
npm run uninstall:addon
```

또는 롤백 명령을 실행합니다(동일하게 이 플러그인의 매니페스트·설정만 제거하며, `app.asar` 롤백은 Extenra에 위임됨을 안내).

```bash
npm run rollback
```

2. 플러그인 파일 자체가 더 이상 필요 없으면 `~/.gemini/config/plugins/ko-thought-translator/` 디렉터리를 삭제합니다.
3. Extenra의 `app.asar` 호스트 패치 자체를 원복하려면 Extenra에서 `addon-host --rollback`을 실행합니다.

## 검증

업그레이드 또는 복구 후 아래 명령을 실행합니다.

```bash
npm run status
addon-host --doctor
```

출력에서 `settingsCorrupted: false`, `manifestRegistered: true`, `healthy: true`를 확인합니다.

## 문제 해결

| 증상 / 오류 코드 | 원인 | 해결 방법 |
| --- | --- | --- |
| `SETTINGS_LOCK_BUSY` | 다른 프로세스가 설정 파일 배타적 잠금을 보유 중임 | 동시 쓰기 완료를 기다림(유휴 잠금은 15초 후 만료) |
| `SETTINGS_FILE_CORRUPTED` | 손상된 JSON, 미지원 `schemaVersion` 또는 잘못된 필드 자료형 | `npm run status`로 상세 확인 후 빠른 설정 복구 또는 JSON 수동 수정 |
| `ERR_UNSAFE_JSON_PROTO_KEY` | 설정 파일에 `__proto__`, `constructor`, `prototype` 키가 포함됨 | `ko_translator_settings.json`에서 해당 키 제거 |
| 신규 데스크톱 설치 후 번역기가 비활성 유지 | `ko_translator_settings.json` 누락(데스크톱 Fail-Closed 동작) | `npm run install:addon` 실행으로 기본 설정 초기화 |
| 상태바에 `번역:꺼짐` 표시 | 마스터 `enabled`가 `false`이거나 `~/.gemini/config/config.json`에서 비활성화됨 | 빠른 설정에서 활성화하고 `npm run status`의 `pluginEnabled` 확인 |
