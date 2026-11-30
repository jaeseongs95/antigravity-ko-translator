# CLI Reference

[한국어](cli.ko.md) · [Documentation Index](../guide.md)

Exact command contracts for npm scripts, the explicit host lifecycle CLI (`host/cli.js` via `scripts/ensure_ko_thought_patch.js`), and the reproducible Userscript builder (`scripts/build-userscript.js`).

## npm Scripts (`package.json`)

| Script | Underlying Command | Mutates Files | Purpose |
| --- | --- | :---: | --- |
| `npm run build` | `node ./scripts/build.js` | Yes | Build deterministic single renderer bundle `dist/renderer.js` |
| `npm run build:check` | `node ./scripts/build.js --check` | No | Verify `dist/renderer.js` matches source byte-for-byte |
| `npm run build:userscript` | `node ./scripts/build-userscript.js` | Yes | Build Userscript `.user.js` and `.meta.js` assets via sibling Extenra |
| `npm run test:unit` | `node --test test/unit/*.test.js` | No | Execute all unit, SDK parity, policy, and Chromium E2E tests |
| `npm run test:coverage` | `node --test --experimental-test-coverage ...` | Yes (`coverage/`) | Run all tests and emit LCOV report to `coverage/lcov.info` |
| `npm test` | `node ./scripts/build.js --check && node --test test/unit/*.test.js` | No | Verify bundle determinism and execute the complete test suite |
| `npm run status` | `node ./scripts/ensure_ko_thought_patch.js --status` | No | Print read-only JSON status report |
| `npm run install:addon` | `node ./scripts/ensure_ko_thought_patch.js --install` | Yes | Register `addons.d/ko-thought-translator.json` and initialize missing settings |
| `npm run uninstall:addon` | `node ./scripts/ensure_ko_thought_patch.js --uninstall` | Yes | Remove manifest registration and `ko_translator_settings.json` |
| `npm run rollback` | `node ./scripts/ensure_ko_thought_patch.js --rollback` | Yes | Remove this plugin's manifest and settings while preserving Extenra host |

> `install:loader` and `uninstall:loader` remain as aliases of `install:addon` and `uninstall:addon`.

## Host Lifecycle CLI (`scripts/ensure_ko_thought_patch.js`)

The CLI runs explicitly without background daemons and never modifies `app.asar`.

| Flag | Alias | Exit Code (OK / Error) | Behavior |
| --- | --- | :---: | --- |
| `--status` | *(default when no args)* | `0` / `1` | Outputs JSON status report with zero file mutations |
| `--install` | `--register` | `0` / `1` | Validates and writes `<appDir>/addons.d/ko-thought-translator.json`; creates `<appDir>/ko_translator_settings.json` only if absent |
| `--uninstall` | `--unregister` | `0` / `1` | Deletes `<appDir>/addons.d/ko-thought-translator.json` and `<appDir>/ko_translator_settings.json` |
| `--rollback` | — | `0` / `1` | Same plugin cleanup as `--uninstall`, returning `status: "MANIFEST_REMOVED_HOST_PRESERVED"` |

### `--status` JSON Output Fields

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | string | Plugin SemVer from `package.json` |
| `manifestSchema` | string | `"AddonManifest.v3"` (or `"AddonManifest.v2"` if an older file is registered) |
| `patchMarker` | string | Host profile marker |
| `pluginEnabled` | boolean | Read-only result from `~/.gemini/config/config.json` (`false` if explicitly disabled or corrupted) |
| `manifestRegistered` | boolean | `true` when the registered manifest passes contract validation |
| `manifestValidation` | object | `{ ok: boolean, reason?: string }` |
| `addonHostInstalled` | boolean | Whether Extenra loader script is present |
| `addonHostVersion` | string \| null | Detected Extenra host version |
| `addonHostCompatible` | boolean | `true` when `addonHostVersion >= minHostVersion` (`3.3.0`) |
| `settings` | object \| null | Parsed `ko_translator_settings.json` when valid |
| `settingsCorrupted` | boolean | `true` if `ko_translator_settings.json` fails strict validation |
| `settingsError` | string \| null | Validation error message when `settingsCorrupted` is `true` |

## Userscript Builder (`scripts/build-userscript.js`)

Reads `permissions.net.httpsHosts` from `addon-manifest.v3.json` and invokes Extenra's `addon-host --build-addon-userscript` with `--grant-xhr`, all declared `--connect` hosts, and auto-update URLs.

| Flag | Required | Default | Description |
| --- | :---: | --- | --- |
| `--out-dir <path>` | No | `dist/userscript` | Output directory for `.user.js` and `.meta.js` |
| `--manifest <path>` | No | `addon-manifest.v3.json` | Source `AddonManifest.v3` file |
| `--update-base-url <url>` | No | `https://github.com/jaeseongs95/antigravity-ko-translator/releases/latest/download` | Base URL used for `@updateURL` and `@downloadURL` |
| `--extenra-bin <path>` | No | `../extenra/bin/addon-host.js` | Path to Extenra `addon-host.js` executable |

### Userscript Builder Error Codes

| Code | Exit | Meaning |
| --- | :---: | --- |
| `ERR_MISSING_OUT_DIR` | `1` | `--out-dir` argument missing or empty |
| `ERR_EMPTY_MANIFEST_HTTPS_HOSTS` | `1` | Manifest declares no `permissions.net.httpsHosts` entries |
| `ERR_EXTENRA_BIN_NOT_FOUND` | `1` | Extenra `addon-host.js` binary was not found |
| `ERR_USERSCRIPT_BUILD_FAILED` | `1` | Extenra builder returned failure or non-zero `astViolations` |
| `ERR_INVALID_USERSCRIPT_HEADER` | `1` | Generated file lacks a valid `==UserScript==` header |
| `ERR_USERSCRIPT_VERSION_MISMATCH` | `1` | `@version` does not match manifest `version` |
| `ERR_MISSING_GRANT_GM_XHR` | `1` | `@grant GM_xmlhttpRequest` header is missing |
| `ERR_MISSING_CONNECT_HOST` | `1` | One or more manifest `httpsHosts` entries are missing from `@connect` |
| `ERR_MISSING_UPDATE_URL` / `ERR_MISSING_DOWNLOAD_URL` | `1` | Auto-update header URLs do not match `--update-base-url` |
