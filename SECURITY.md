# 보안 정책 (Security Policy)

> **보안 취약점은 절대 공개 GitHub Issue, Pull Request 또는 Discussion에 등록하지 마십시오.**

## 지원 버전

최신 메이저·마이너 릴리즈 라인(`6.1.x`)에 대해서만 보안 업데이트를 제공합니다. 이전 버전을 사용 중인 경우 [GitHub Releases](https://github.com/jaeseongs95/antigravity-ko-translator/releases)의 최신 버전으로 업그레이드하시기 바랍니다.

| 버전 | 보안 지원 여부 | 비고 |
| --- | :---: | --- |
| `6.1.x` | 지원 | 활성 `AddonManifest.v4` · `AnalyzerPolicyV1` · Tier-2 선언형 UI 릴리즈 라인 (`Extenra >= 6.1.0`, `Node.js >= 24.0.0`, 런타임 의존성 0개) |
| `6.0.x` | 미지원 | 최신 `6.1.x` 릴리즈로 업그레이드 권장 |
| `5.x` | 미지원 | 최신 `6.1.x` 릴리즈로 업그레이드 권장 |
| `4.x` | 미지원 | 최신 `6.1.x` 릴리즈로 업그레이드 권장 |
| `3.x` | 미지원 | 최신 `6.1.x` 릴리즈로 업그레이드 권장 |
| `< 3.0.0` | 미지원 | 지원 종료(EOL); 구형 매니페스트 라인 미지원 |

## 취약점 제보 방법

**보안 취약점이 의심되는 경우 공개 GitHub Issue, Pull Request 또는 Discussion에 절대 게시하지 마십시오.**

반드시 **GitHub 비공개 취약점 제보(Private Vulnerability Reporting, PVR)**를 이용해 주십시오:

1. 저장소의 **Security** 탭 → **Advisories** → **Report a vulnerability**로 이동합니다:
   - https://github.com/jaeseongs95/antigravity-ko-translator/security/advisories/new
2. 원활한 재현과 영향 평가를 위해 아래 정보를 함께 기재해 주세요:
   - 영향받는 플러그인 버전, 실행 표면(`desktop` 또는 `remote-web` / Userscript), 운영체제 및 Extenra 호스트 버전
   - 취약점 유형 및 예상 영향 범위에 대한 고수준 설명
   - 최소 재현 절차 및(가능한 경우) 권장 완화 방안

## 책임 있는 공개(Coordinated Disclosure) 절차

본 프로젝트는 패치 선행(Patch-First) 원칙에 따른 책임 있는 공개 절차를 따릅니다:

1. **접수 확인**: 제보 접수 후 **영업일 기준 5일 이내** 확인 회신을 목표로 합니다.
2. **비공개 검증 및 패치**: 미패치 세부 정보를 공개하지 않은 상태에서 비공개로 재현·수정·회귀 테스트를 완료하고 패치 릴리즈를 준비합니다.
3. **2계층 공개 안내**:
   - **공개 릴리즈 노트**: 패치 버전과 배포 산출물이 게시된 후 공격 청사진을 노출하지 않고 강화된 보안 보장과 업그레이드 권고(발급 시 GHSA/CVE 링크 포함)를 안내합니다.
   - **GitHub Security Advisory(GHSA)**: 해당 시 영향 버전 범위, 패치 버전, 심각도, 고수준 영향과 임시 완화책을 담은 GHSA를 게시하며, 제보자가 익명을 요청하지 않은 경우 크레딧을 표기합니다.

## 적용 범위

- **적용 대상**: 지원 버전의 `antigravity-ko-translator` 네이티브 모듈 소스(`src/`), 호스트 CLI 및 빌드·패키징 스크립트(`host/`, `scripts/`), `addon-manifest.v4.json`(머클 `integrity.rendererBundleSha256` 포함), 공식 릴리즈 아카이브(`.tar.gz` / `SHA256SUMS.txt`) 및 SRI 고정 Userscript 산출물(`ko-thought-translator.user.js` / `.meta.js`).
- **범위 외**:
  - 지원 종료 버전(`< 6.1.0`) 또는 사용자가 임의로 수정한 빌드
  - Extenra 호스트 런타임 자체의 결함([jaeseongs95/extenra](https://github.com/jaeseongs95/extenra/security/advisories/new)로 직접 제보)
  - 본 저장소 통제 범위 밖의 서드파티 번역 API 서비스, 로컬 LLM 서버 또는 브라우저 Userscript 매니저

아키텍처 신뢰 경계와 자격증명 격리 설계는 [아키텍처 및 신뢰 경계](docs/architecture/overview.md)를 참고하세요.
