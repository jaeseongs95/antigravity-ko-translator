# Installation Guide

[한국어](installation.ko.md) · [Documentation Index](../guide.md)

This guide covers installing **Antigravity Korean Thought & UI Translator** on Antigravity Desktop, installing on Antigravity Remote Web via public HTTPS Userscript, and building custom Userscript packages.

## Prerequisites
- **Desktop**: Node.js `>= 20`, Extenra `>= 3.7.0`, and write permission to `~/.gemini/config/plugins/` and `~/.gemini/antigravity/`.
- **Remote Web (Userscript)**: A browser with Tampermonkey, Violentmonkey, or Userscripts (Safari).
- **Custom Userscript build**: Node.js `>= 20` and a local sibling checkout of [Extenra](https://github.com/jaeseongs95/extenra) `>= 3.7.0`.

## Procedure 1: Desktop Native App (Extenra Host)

1. Build the deterministic renderer bundle from the repository root:

```bash
npm ci
npm run build
npm run build:check
```

2. Mirror the plugin directory with real copied files (Extenra trust pinning rejects symlinks).

On Windows PowerShell:

```powershell
$dest = Join-Path $env:USERPROFILE '.gemini\config\plugins\ko-thought-translator'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
robocopy . $dest /MIR /XD .git node_modules coverage .scannerwork test
```

On macOS or Linux:

```bash
mkdir -p ~/.gemini/config/plugins/ko-thought-translator
rsync -a --delete --exclude='.git' --exclude='node_modules' --exclude='coverage' --exclude='.scannerwork' --exclude='test' ./ ~/.gemini/config/plugins/ko-thought-translator/
```

3. Register the manifest and initialize missing settings:

```bash
npm run install:addon
```

4. Register the `AddonManifest.v3` file with Extenra and approve SHA-256 trust:

```bash
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v3.json
addon-host trust approve ko-thought-translator
```

5. If you also serve Extenra Remote Web bundles from the same host, rebuild the remote bundle directory:

```bash
node /path/to/extenra/scripts/build-remote.js --out-dir ~/.gemini/antigravity/remote-dist
```

## Procedure 2: Remote Web (Public HTTPS Userscript)

1. Install **Tampermonkey**, **Violentmonkey**, or **Userscripts (iOS/macOS Safari)**.
2. Open the latest release Userscript asset in your browser:
   - `https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download/ko-thought-translator.user.js`
3. Confirm installation in your Userscript manager. The header declares `@grant GM_xmlhttpRequest`, all 10 manifest `@connect` hosts, and `@updateURL` / `@downloadURL` for automatic updates.
4. Open `https://antigravity.google.com` and verify the translator appears inside the unified Addons drawer.

## Procedure 3: Build a Custom Userscript Package

1. Ensure the built renderer bundle is up to date:

```bash
npm run build
```

2. Run the Userscript builder script (see [CLI Reference](../reference/cli.md) for all flags):

```bash
npm run build:userscript -- --out-dir dist/userscript
```

3. Confirm `dist/userscript/ko-thought-translator.user.js` and `dist/userscript/ko-thought-translator.meta.js` are emitted with `astViolations: 0`.

## Verification

Run host diagnostics to confirm both Desktop and Remote Web profiles are healthy:

```bash
npm run status
addon-host --doctor
addon-host --profile remote-web --doctor
```

Confirm `manifestRegistered: true`, `addonHostCompatible: true`, `rejectedCount: 0`, `unapprovedTrustedAddons: []`, and `healthy: true`.

## Troubleshooting

| Symptom / Error Code | Cause | Resolution |
| --- | --- | --- |
| `ERR_HOST_VERSION_TOO_OLD` | Installed Extenra host is older than `3.7.0` | Upgrade Extenra via `addon-host --upgrade` and rerun `--register` |
| `unapprovedTrustedAddons` contains `ko-thought-translator` | `dist/renderer.js` changed after previous trust approval | Run `addon-host trust approve ko-thought-translator` after confirming copied file hashes |
| `ERR_ENTRY_ESCAPES_PLUGIN_DIR` | Manifest entry points outside the plugin directory or uses a symlink | Copy real files into `~/.gemini/config/plugins/ko-thought-translator/` without symlinks |
| `ERR_EXTENRA_BIN_NOT_FOUND` | Sibling `extenra` repository not found during Userscript build | Pass `--extenra-bin /path/to/extenra/bin/addon-host.js` |
