# README Authoring Template (EN / KO)

This repository keeps `README.md` (English) and `README.ko.md` (Korean) in 1:1 parity as concise project storefronts while delegating detailed tutorials, how-to guides, references, and architecture documents to `docs/`.

## Authoring Rules
- Do not hardcode patch versions in the H1 title; use the dynamic GitHub Release badge.
- Do not dump historical release notes into the README; link to GitHub Releases.
- Keep all commands copy-pasteable (omit leading `$`) and aligned with `package.json` and `host/cli.js`.
- Keep public hygiene strict: zero secrets, zero local machine paths, zero internal tracking or audit IDs, and zero vulnerability exploit details.

## English Skeleton (`README.md`)

```markdown
# Antigravity Korean Thought & UI Translator

**English** | [한국어](README.ko.md)

> One-sentence value proposition.

[![CI](https://img.shields.io/github/actions/workflow/status/jaeseongs95/antigravity-ko-translator/ci.yml?branch=main&style=flat-square)](https://github.com/jaeseongs95/antigravity-ko-translator/actions)
[![Release](https://img.shields.io/github/v/release/jaeseongs95/antigravity-ko-translator?style=flat-square)](https://github.com/jaeseongs95/antigravity-ko-translator/releases)
[![License](https://img.shields.io/github/license/jaeseongs95/antigravity-ko-translator?style=flat-square)](LICENSE)

## Features
## Prerequisites
## Installation
## Quickstart
## Configuration
## Security Model
## Documentation
## Development
## License
```

## Korean Skeleton (`README.ko.md`)

```markdown
# Antigravity 한국어 추론·UI 번역기

[English](README.md) | **한국어**

> 한 문장 핵심 가치 요약.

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
