# Security Policy

**English** | [한국어](SECURITY.ko.md)

> **Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

## Supported Versions

Security updates are provided for the latest minor release line (`3.5.x`). Users on earlier versions should upgrade to the latest release in [GitHub Releases](https://github.com/jaeseongs95/antigravity-ko-translator/releases).

| Version | Supported | Notes |
| --- | :---: | --- |
| `3.5.x` | Yes | Active `AddonManifest.v3` release line (`Extenra >= 3.8.3`) |
| `3.4.x` | No | Upgrade to the latest `3.5.x` release |
| `3.0.x – 3.3.x` | No | Upgrade to the latest `3.5.x` release |
| `< 3.0.0` | No | End of life; legacy manifest lines are unsupported |

## Reporting a Vulnerability

**Do not open a public GitHub issue, pull request, or discussion for suspected security issues.**

Report vulnerabilities privately through **GitHub Private Vulnerability Reporting (PVR)**:

1. Open the repository's **Security** tab → **Advisories** → **Report a vulnerability**:
   - https://github.com/jaeseongs95/antigravity-ko-translator/security/advisories/new
2. Include relevant context to help maintainers reproduce and assess the report:
   - Affected plugin version(s), runtime surface (`desktop` or `remote-web` / Userscript), OS, and Extenra host version
   - High-level description of the vulnerability class and potential impact
   - Minimal steps to reproduce and any suggested mitigation

## Coordinated Disclosure Process

We follow a patch-first coordinated vulnerability disclosure workflow:

1. **Acknowledgement**: Maintainers aim to acknowledge receipt within **5 business days**.
2. **Private Investigation & Remediation**: We validate the report privately, develop a fix with regression tests, and prepare a patched release without disclosing unpatched details publicly.
3. **Two-Tier Public Disclosure**:
   - **Public Release Notes**: Once the patched version and release assets are published, release notes describe the security hardening at a high level and recommend upgrading (with GHSA/CVE links when issued), without exposing exploit blueprints.
   - **GitHub Security Advisory (GHSA)**: When applicable, we publish a GHSA documenting affected version ranges, patched versions, severity, high-level impact, and workarounds, crediting the reporter unless anonymity is requested.

## Scope

- **In scope**: `antigravity-ko-translator` source code (`src/`, `host/`, `scripts/`), `addon-manifest.v3.json`, built `dist/renderer.js`, and official release Userscript assets (`ko-thought-translator.user.js` / `.meta.js`) on supported versions.
- **Out of scope**:
  - Unsupported versions (`< 3.5.0`) or user-modified builds
  - Vulnerabilities residing strictly in the Extenra host runtime (report directly to [jaeseongs95/extenra](https://github.com/jaeseongs95/extenra/security/advisories/new))
  - Third-party translation API services, local LLM servers, or browser Userscript managers outside this repository's control

For architectural trust boundaries and credential isolation details, see [Architecture and Trust Boundaries](docs/architecture/overview.md).
