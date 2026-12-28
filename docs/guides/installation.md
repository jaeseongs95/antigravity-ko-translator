# 설치 가이드

[문서 목차](../guide.md)

이 가이드는 **Antigravity 한국어 추론·UI 번역기**를 Antigravity 데스크톱 앱에 설치하는 절차, 원격 웹 공개 HTTPS SRI 고정 Userscript 설치 절차, 사용자 정의 Userscript 패키지 빌드 절차를 다룹니다.

## 사전 요구사항
- **데스크톱**: Node.js `>= 24.0.0`, Extenra `>= 6.1.0`, `~/.gemini/config/plugins/` 및 `~/.gemini/antigravity/` 쓰기 권한.
- **원격 웹 (Userscript)**: Tampermonkey, Violentmonkey 또는 Userscripts(Safari)가 설치된 브라우저.
- **사용자 정의 Userscript 빌드**: Node.js `>= 24.0.0` 및 인접 경로의 [Extenra](https://github.com/jaeseongs95/extenra) `>= 6.1.0` 저장소.

## 절차 1: 데스크톱 네이티브 앱 (Extenra 호스트)

1. 저장소 루트에서 네이티브 `src/` 다중 파일 CJS 번들의 구문과 `addon-manifest.v4.json` 머클 SHA-256 무결성을 검증합니다(런타임·빌드 의존성 0개로 별도 `npm ci` 불필요; 개발용 의존성 없이 의존성 동기화가 필요하면 `npm ci --omit=dev` 사용).

```bash
npm run build
npm run build:check
```

2. 심볼릭 링크 없이 실제 파일로 플러그인 디렉터리를 미러링합니다(Extenra 신뢰 고정은 심볼릭 링크를 거부합니다).

Windows PowerShell:

```powershell
$dest = Join-Path $env:USERPROFILE '.gemini\config\plugins\ko-thought-translator'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
robocopy . $dest /MIR /XD .git node_modules coverage .scannerwork test
```

macOS 또는 Linux:

```bash
mkdir -p ~/.gemini/config/plugins/ko-thought-translator
rsync -a --delete --exclude='.git' --exclude='node_modules' --exclude='coverage' --exclude='.scannerwork' --exclude='test' ./ ~/.gemini/config/plugins/ko-thought-translator/
```

3. 매니페스트를 등록하고 누락된 설정 파일을 초기화합니다.

```bash
npm run install:addon
```

4. Extenra에 `AddonManifest.v4` 매니페스트를 등록하고 `trust-policy.json` v2 머클 SHA-256 신뢰 승인을 완료합니다.

```bash
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v4.json
addon-host trust approve ko-thought-translator
```

5. 동일 호스트에서 Extenra 원격 웹 번들도 함께 제공한다면 원격 웹 번들을 재빌드합니다.

```bash
node /path/to/extenra/bin/addon-host.js --build-remote --out-dir ~/.gemini/antigravity/remote-dist
```

## 절차 2: 원격 웹 (공개 HTTPS SRI 고정 Userscript)

1. 브라우저에 **Tampermonkey**, **Violentmonkey** 또는 **Userscripts(iOS/macOS Safari)** 를 설치합니다.
2. 최신 릴리즈의 Userscript URL을 브라우저에서 엽니다.
   - `https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download/ko-thought-translator.user.js`
3. Userscript 매니저에서 설치를 승인합니다. 헤더에는 SRI 해시(`#sha256=`)가 고정된 Extenra 원격 호스트 라이브러리 `@require`, `@grant GM_xmlhttpRequest`, 매니페스트의 10개 `@connect` 호스트, 자동 업데이트용 `@updateURL` / `@downloadURL`이 포함됩니다.
4. `https://antigravity.google.com`을 열어 통합 Addons 드로어에 번역기가 표시되는지 확인합니다.

## 절차 3: 사용자 정의 Userscript 패키지 빌드

1. 모듈 번들 머클 무결성이 최신 상태인지 확인합니다.

```bash
npm run build
```

2. Userscript 빌더 스크립트를 실행합니다(전체 플래그는 [CLI 레퍼런스](../reference/cli.md) 참고).

```bash
npm run build:userscript -- --out-dir dist/userscript
```

3. `dist/userscript/ko-thought-translator.user.js`와 `dist/userscript/ko-thought-translator.meta.js`가 `astViolations: 0` 및 `#sha256=` SRI 핀닝과 함께 생성되었는지 확인합니다.

## 검증

호스트 진단 명령으로 데스크톱과 원격 웹 프로필이 모두 정상인지 확인합니다.

```bash
npm run status
addon-host --doctor
addon-host --profile remote-web --doctor
```

출력에서 `manifestRegistered: true`, `addonHostCompatible: true`, `rejectedCount: 0`, `unapprovedTrustedAddons: []`, `healthy: true`를 확인합니다.

## 문제 해결

| 증상 / 오류 코드 | 원인 | 해결 방법 |
| --- | --- | --- |
| `ERR_UNSUPPORTED_NODE_VERSION` | 실행 중인 Node.js 런타임이 `24.0.0` 미만임 | Node.js `v24 LTS` 이상으로 업그레이드한 뒤 명령 재실행 |
| `ERR_HOST_VERSION_TOO_OLD` | 설치된 Extenra 호스트가 `6.1.0` 미만임 | Extenra `>= 6.1.0`으로 업그레이드한 뒤 `--register` 재실행 |
| `unapprovedTrustedAddons`에 `ko-thought-translator` 표시 | 이전 신뢰 승인 이후 `src/` 모듈 번들의 머클 SHA-256이 변경되었거나 `trust-policy.json` v2 재승인이 필요함 | `npm run build:check`로 해시 일치 확인 후 `addon-host trust approve ko-thought-translator` 실행 |
| `ERR_ENTRY_ESCAPES_PLUGIN_DIR` | 매니페스트 `entry.rendererBundle` 경로가 플러그인 디렉터리 밖을 가리키거나 심볼릭 링크를 사용함 | 심볼릭 링크 없이 실제 파일을 `~/.gemini/config/plugins/ko-thought-translator/`에 복사 |
| `ERR_EXTENRA_BIN_NOT_FOUND` | Userscript 빌드 시 인접 `extenra` 저장소를 찾지 못함 | `--extenra-bin /path/to/extenra/bin/addon-host.js` 플래그 지정 |
