# Getting Started with Antigravity Korean Thought & UI Translator

[한국어](getting-started.ko.md) · [Documentation Index](../guide.md)

In this tutorial, you install the plugin on Antigravity Desktop with Extenra, register and approve the manifest, and verify your first real-time Thinking and UI translation.

## Prerequisites
- Antigravity 2.0 Desktop installed
- Node.js `>= 20`
- [Extenra](https://github.com/jaeseongs95/extenra) `>= 3.9.3` installed and active on the host

## Step 1: Clone and build the renderer bundle

```bash
git clone https://github.com/jaeseongs95/antigravity-ko-translator.git
cd antigravity-ko-translator
npm ci
npm run build
```

## Step 2: Copy plugin files into the host plugins directory

Copy real files (do not use symlinks) into `~/.gemini/config/plugins/ko-thought-translator/`.

On macOS or Linux:

```bash
mkdir -p ~/.gemini/config/plugins/ko-thought-translator
cp -R addon-manifest.v3.json plugin.json package.json dist host src scripts skills ~/.gemini/config/plugins/ko-thought-translator/
```

On Windows PowerShell:

```powershell
$dest = Join-Path $env:USERPROFILE '.gemini\config\plugins\ko-thought-translator'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item -Recurse -Force addon-manifest.v3.json, plugin.json, package.json, dist, host, src, scripts, skills $dest
```

## Step 3: Register the manifest and approve SHA-256 trust

Run the plugin registration command, then register and approve the manifest in Extenra:

```bash
npm run install:addon
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v3.json
addon-host trust approve ko-thought-translator
```

## Step 4: Verify installation health

Run both the plugin status check and Extenra doctor check:

```bash
npm run status
addon-host --doctor
```

Expected `npm run status` output confirms registration and host compatibility:

```json
{
  "manifestSchema": "AddonManifest.v3",
  "pluginEnabled": true,
  "manifestRegistered": true,
  "addonHostInstalled": true,
  "addonHostCompatible": true,
  "settingsCorrupted": false
}
```

## Step 5: Verify live translation in Antigravity

1. Restart Antigravity 2.0 Desktop.
2. Confirm the status bar displays the translator indicator (`번역:구글`).
3. Click the status bar button to open the centered Quick Settings modal.
4. Confirm all four toggles (`전체 번역`, `Thinking 번역`, `Thinking 표시`, `UI 한글화`) are enabled.
5. Send a prompt that produces a Thinking block and confirm the Korean translation appears below the reasoning text while code blocks remain unmodified.

## Next steps
- Read [Core Concepts](../architecture/concepts.md) to understand how read-only overlays protect code and host UI.
- Follow [Configure Translation Engines](../guides/translation-engines.md) to connect a Local LLM or an External Cloud API.
- Use [CLI Reference](../reference/cli.md) and [Configuration Reference](../reference/configuration.md) when automating deployments.
