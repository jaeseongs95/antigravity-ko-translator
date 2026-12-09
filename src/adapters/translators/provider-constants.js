'use strict';

/**
 * @fileoverview Built-in translator provider identifiers and alias map re-exported from core enums.
 */

const {
  BUILTIN_PROVIDER_ID,
  DEFAULT_PROVIDER_ID,
  BUILTIN_PROVIDER_IDS,
  PROVIDER_ALIAS_MAP,
} = require('../../core/enums');

/** @type {Readonly<Record<string, string>>} */
const BUILTIN_PROVIDER_ID_EXPORT = BUILTIN_PROVIDER_ID;

/** @type {string} */
const DEFAULT_PROVIDER_ID_EXPORT = DEFAULT_PROVIDER_ID;

/** @type {readonly string[]} */
const BUILTIN_PROVIDER_IDS_EXPORT = BUILTIN_PROVIDER_IDS;

/** @type {Readonly<Record<string, string>>} */
const PROVIDER_ALIAS_MAP_EXPORT = PROVIDER_ALIAS_MAP;

module.exports = {
  BUILTIN_PROVIDER_ID: BUILTIN_PROVIDER_ID_EXPORT,
  DEFAULT_PROVIDER_ID: DEFAULT_PROVIDER_ID_EXPORT,
  BUILTIN_PROVIDER_IDS: BUILTIN_PROVIDER_IDS_EXPORT,
  PROVIDER_ALIAS_MAP: PROVIDER_ALIAS_MAP_EXPORT,
};
