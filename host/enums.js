'use strict';

/**
 * Host-Layer Closed-Set Manifest & CLI Enumerations.
 *
 * Kept strictly in `host/` so `src/core/enums.js` maintains zero DOM/host manifest leakage.
 *
 * @typedef {Readonly<Record<string, string | number>>} ClosedEnumMap
 */

/** @type {Readonly<{ V4: 4 }>} */
const MANIFEST_SCHEMA_VERSION = Object.freeze({
  __proto__: null,
  V4: 4,
});

const API_VERSION = Object.freeze({
  __proto__: null,
  V3: 3,
});

const RENDERER_BUNDLE_FORMAT = Object.freeze({
  __proto__: null,
  CJS: 'cjs',
});

const UPDATE_CHANNEL = Object.freeze({
  __proto__: null,
  STABLE: 'stable',
  PRERELEASE: 'prerelease',
});

const UI_SLOT_KIND = Object.freeze({
  __proto__: null,
  DOCUMENT_TRANSFORM: 'document-transform',
  MODAL: 'modal',
});

const UI_SLOT_SCOPE = Object.freeze({
  __proto__: null,
  NATIVE_HOST_ONLY: 'native-host-only',
  ADDON_OWNED_SLOT: 'addon-owned-slot',
});

const CLI_STATUS = Object.freeze({
  __proto__: null,
  FAILED: 'FAILED',
  INSTALLED: 'INSTALLED',
  HELP: 'HELP',
  UNINSTALLED: 'UNINSTALLED',
  MANIFEST_REMOVED_HOST_PRESERVED: 'MANIFEST_REMOVED_HOST_PRESERVED',
});

module.exports = {
  MANIFEST_SCHEMA_VERSION,
  API_VERSION,
  RENDERER_BUNDLE_FORMAT,
  UPDATE_CHANNEL,
  UI_SLOT_KIND,
  UI_SLOT_SCOPE,
  CLI_STATUS,
};
