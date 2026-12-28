# Antigravity 한국어 추론·UI 번역기 시작하기

[문서 목차](../guide.md)

이 튜토리얼에서는 Extenra가 설치된 Antigravity 데스크톱 환경에 플러그인을 설치하고, `AddonManifest.v4` 매니페스트 등록과 머클 SHA-256 신뢰 승인을 마친 뒤 첫 실시간 Thinking 번역과 UI 한글화를 확인합니다.

## 사전 요구사항
- Antigravity 2.0 데스크톱 앱 설치 완료
- Node.js `>= 24.0.0`
- [Extenra](https://github.com/jaeseongs95/extenra) `>= 6.1.0` 설치 및 활성화 완료

## 1단계: 저장소 복제 및 모듈 번들 무결성 동기화

런타임 및 빌드 의존성이 없으므로 별도 패키지 설치(`npm ci`) 없이 바로 실행합니다.

```bash
git clone https://github.com/jaeseongs95/antigravity-ko-translator.git
cd antigravity-ko-translator
npm run build
```

## 2단계: 호스트 플러그인 디렉터리에 실제 파일 복사

심볼릭 링크를 사용하지 말고 실제 파일을 `~/.gemini/config/plugins/ko-thought-translator/`에 복사합니다.

macOS 또는 Linux:

```bash
mkdir -p ~/.gemini/config/plugins/ko-thought-translator
cp -R addon-manifest.v4.json plugin.json package.json package-lock.json host src scripts skills vendor ~/.gemini/config/plugins/ko-thought-translator/
```

Windows PowerShell:

```powershell
$dest = Join-Path $env:USERPROFILE '.gemini\config\plugins\ko-thought-translator'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Recurse -Force addon-manifest.v4.json, plugin.json, package.json, package-lock.json, host, src, scripts, skills, vendor $dest
```

## 3단계: 매니페스트 등록 및 머클 SHA-256 신뢰 승인

플러그인 등록 명령을 실행한 뒤 Extenra에서 `AddonManifest.v4` 등록과 `trust-policy.json` v2 신뢰 승인을 진행합니다.

```bash
npm run install:addon
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v4.json
addon-host trust approve ko-thought-translator
```

## 4단계: 설치 상태 검증

플러그인 상태 조회와 Extenra 진단 명령을 모두 실행합니다.

```bash
npm run status
addon-host --doctor
```

정상 설치 시 `npm run status` 출력은 다음 값을 포함합니다.

```json
{
  "manifestSchema": "AddonManifest.v4",
  "pluginEnabled": true,
  "manifestRegistered": true,
  "addonHostInstalled": true,
  "addonHostCompatible": true,
  "settingsCorrupted": false
}
```

## 5단계: Antigravity에서 실시간 번역 확인

1. Antigravity 2.0 데스크톱 앱을 재시작합니다.
2. 하단 상태바에 번역기 표시기(`번역:구글`)가 나타나는지 확인합니다.
3. 상태바 버튼을 클릭해 정중앙 빠른 설정 모달을 엽니다.
4. 3개 기본 스위치(`영문 UI 한글화`, `Thinking(추론 과정) 한국어 번역`, `Thinking 블록 표시`)가 원하는 상태인지 확인합니다(로컬 LLM 선택 시 `원격 HTTPS 엔드포인트 허용` 스위치 추가 표시).
5. Thinking 블록을 생성하는 프롬프트를 입력하고, 코드 블록은 원형 그대로 유지되면서 추론 텍스트 아래에 한국어 번역이 표시되는지 확인합니다.

## 다음 단계
- [핵심 개념](../architecture/concepts.md)에서 읽기 전용 오버레이가 코드와 호스트 UI를 보호하는 방식을 살펴봅니다.
- [번역 엔진 설정 가이드](../guides/translation-engines.md)를 따라 로컬 LLM이나 외부 Cloud API를 연결합니다.
- 자동화 및 상세 옵션은 [CLI 레퍼런스](../reference/cli.md)와 [설정 레퍼런스](../reference/configuration.md)를 참고합니다.
