'use strict';

/** @typedef {'google-translate' | 'local-llm' | 'cloud-api'} BuiltinProviderId */

/** @type {BuiltinProviderId} */
const DEFAULT_PROVIDER_ID = 'google-translate';

/** @type {readonly BuiltinProviderId[]} */
const BUILTIN_PROVIDER_IDS = Object.freeze(['google-translate', 'local-llm', 'cloud-api']);

/** @type {Readonly<Record<string, BuiltinProviderId>>} */
const PROVIDER_ALIAS_MAP = Object.freeze({
  google: 'google-translate',
  gtx: 'google-translate',
  local: 'local-llm',
  llm: 'local-llm',
  ollama: 'local-llm',
  cloud: 'cloud-api',
  api: 'cloud-api',
  openai: 'cloud-api',
  claude: 'cloud-api',
  anthropic: 'cloud-api',
  gemini: 'cloud-api',
});

module.exports = {
  DEFAULT_PROVIDER_ID,
  BUILTIN_PROVIDER_IDS,
  PROVIDER_ALIAS_MAP,
};
