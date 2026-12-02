# README 작성 템플릿 (한국어 번역 프로젝트 단독)

[문서 목차](../guide.md)

이 저장소는 한국어 번역·한글화 프로젝트이므로 영문 문서를 별도로 생성하지 않고 루트 `README.md`를 **한글 단독**으로 유지합니다. 상세 튜토리얼, 실전 가이드, 레퍼런스, 아키텍처 문서는 `docs/`로 분리합니다.

## 작성 규칙
- H1 제목에 패치 버전을 하드코딩하지 않고 상단 동적 GitHub Release 배지를 사용합니다.
- 상단 언어 전환 링크(`English | 한국어`)나 `README.ko.md` / `README.en.md` 파일을 두지 않습니다.
- 과거 릴리즈 노트를 README에 누적하지 않고 GitHub Releases 링크로 안내합니다.
- 모든 명령은 앞의 `$` 프롬프트 없이 복사-붙여넣기로 바로 실행할 수 있게 작성하고 `package.json`·`host/cli.js`와 1:1 일치시킵니다.
- 공개 보안 위생을 엄격히 지킵니다(실제 시크릿, 로컬 절대경로, 내부 대시보드 URL, 내부 감사 ID, 취약점 공격 세부 0건).

## 표준 뼈대 (`README.md`)

```markdown
# Antigravity 한국어 추론·UI 번역기

> 이 프로젝트가 어떤 문제를 해결하고 누구를 위한 도구인지 한 문장으로 요약합니다.

[![CI](https://img.shields.io/github/actions/workflow/status/jaeseongs95/antigravity-ko-translator/ci.yml?branch=main&style=flat-square)](https://github.com/jaeseongs95/antigravity-ko-translator/actions)
[![Release](https://img.shields.io/github/v/release/jaeseongs95/antigravity-ko-translator?style=flat-square)](https://github.com/jaeseongs95/antigravity-ko-translator/releases)
[![License](https://img.shields.io/github/license/jaeseongs95/antigravity-ko-translator?style=flat-square)](LICENSE)

## 주요 기능
## 사전 요구사항
## 설치
## 빠른 시작
## 주요 설정
## 보안 모델
## 문서 안내
## 개발 및 테스트
## 라이선스
```
