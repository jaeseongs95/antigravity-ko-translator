# Operations and Troubleshooting Guide

[한국어](operations.ko.md) · [Documentation Index](../guide.md)

This guide provides day-two operational procedures for upgrading, backing up settings, recovering corrupted settings, uninstalling or rolling back, and diagnosing runtime issues.

## Prerequisites
- Existing installation on Antigravity Desktop (`Extenra >= 3.8.3`) or Remote Web.
- Terminal access to the plugin directory and `addon-host`.

## Procedure 1: Upgrade to a New Version

### Option A: Trusted In-App Update with Host Approval (Desktop, Extenra >= 3.8.3)
1. Open the Quick Settings modal and click **업데이트 확인** in the update bar to check for newer releases.
2. When a newer verified release (`antigravity-ko-translator-v<version>.tar.gz` + `SHA256SUMS.txt`) is available, open Extenra Settings (**Addon Manager**) and explicitly approve and apply the update (`trusted` plugins require explicit host approval in Extenra `>= 3.8.2`).
3. Confirm the updated `dist/renderer.js` SHA-256 trust digest in Extenra Settings to activate the new version.

### Option B: Manual Upgrade from Source
1. Pull the target release tag or commit and rebuild the deterministic bundle:

```bash
git fetch --tags
git checkout vX.Y.Z
npm ci
npm run build
npm test
```

2. Mirror the updated files (no symlinks) into `~/.gemini/config/plugins/ko-thought-translator/` (see [Installation Guide](installation.md)).
3. Re-register and re-approve the updated SHA-256 digest in Extenra:

```bash
addon-host --register ~/.gemini/config/plugins/ko-thought-translator/addon-manifest.v3.json
addon-host trust approve ko-thought-translator
```

4. If serving Remote Web from Extenra, rebuild `remote-dist` and run `addon-host --profile remote-web --doctor`.
5. Restart Antigravity Desktop or refresh Remote Web.

## Procedure 2: Back Up and Restore Settings

Desktop settings live in `~/.gemini/antigravity/ko_translator_settings.json`. API keys are stored separately inside Extenra's secrets vault and are not part of this file.

1. Back up the JSON file before manual edits:

```bash
cp ~/.gemini/antigravity/ko_translator_settings.json ~/.gemini/antigravity/ko_translator_settings.json.bak
```

2. To restore, copy the backup back in place while Antigravity is closed, then validate with `npm run status`.

## Procedure 3: Recover Corrupted Settings

When `ko_translator_settings.json` fails JSON parsing or schema validation, the plugin fails closed (`enabled: false`, `provider: null`, zero external requests) instead of silently overwriting your file.

1. Inspect the exact error:

```bash
npm run status
```

2. Choose one recovery path:
   - **In-app recovery**: Open Quick Settings and click the corrupted-settings recovery button, which explicitly passes `allowCorruptedRecovery: true` to reset to safe defaults.
   - **Manual fix**: Repair the invalid JSON field in `~/.gemini/antigravity/ko_translator_settings.json` (see [Configuration Reference](../reference/configuration.md)) and re-run `npm run status`.

## Procedure 4: Clear Translation Cache

1. Open the Quick Settings modal from the status bar button.
2. Click **캐시 초기화** to purge cached Thinking translations from `localStorage`.
3. Click **지금 다시 번역** to translate visible Thinking blocks with fresh requests.

## Procedure 5: Uninstall or Roll Back

1. Remove this plugin's manifest registration and isolated settings file without touching Extenra or `app.asar`:

```bash
npm run uninstall:addon
```

Or run rollback (equivalent manifest/settings removal with an explicit reminder that `app.asar` rollback belongs to Extenra):

```bash
npm run rollback
```

2. Remove `~/.gemini/config/plugins/ko-thought-translator/` if you no longer need the plugin files.
3. To roll back Extenra's `app.asar` host patch itself, run `addon-host --rollback` in Extenra.

## Verification

After upgrades or recovery, run:

```bash
npm run status
addon-host --doctor
```

Confirm `settingsCorrupted: false`, `manifestRegistered: true`, and `healthy: true`.

## Troubleshooting

| Symptom / Error Code | Cause | Resolution |
| --- | --- | --- |
| `SETTINGS_LOCK_BUSY` | Another process holds the exclusive settings lock | Wait for concurrent writes to finish; stale locks expire after 15 seconds |
| `SETTINGS_FILE_CORRUPTED` | Malformed JSON, unsupported `schemaVersion`, or invalid field type | Run `npm run status` to view details and recover via Quick Settings or manual JSON fix |
| `ERR_UNSAFE_JSON_PROTO_KEY` | Settings file contains `__proto__`, `constructor`, or `prototype` keys | Remove the disallowed keys from `ko_translator_settings.json` |
| Plugin stays disabled on Desktop after fresh install | `ko_translator_settings.json` is missing (Desktop fails closed) | Run `npm run install:addon` to initialize default settings |
| Status bar shows `번역:꺼짐` | Master `enabled` switch is `false` or plugin disabled in `~/.gemini/config/config.json` | Enable in Quick Settings and check `pluginEnabled` in `npm run status` |
