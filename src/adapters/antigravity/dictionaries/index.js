'use strict';

const { createDictionaryCatalog } = require('../../../core/dictionary-port');
const {
  WORKBENCH_UI_ENTRIES,
  formatDurationKo,
  translateToolClause,
  createWorkbenchPatternMatcher,
} = require('./workbench-ui');

/**
 * Creates the Antigravity workbench static UI dictionary catalog combining exact entries and pattern rules.
 *
 * @returns {import('../../../core/dictionary-port').DictionaryCatalog}
 */
function createAntigravityDictionaryCatalog() {
  let catalogRef = null;
  const lookupFn = (subText) => (catalogRef ? catalogRef.translateSync(subText) : null);
  const patternMatcher = createWorkbenchPatternMatcher(lookupFn);

  catalogRef = createDictionaryCatalog({
    exactEntries: [{ source: 'workbench-ui', entries: WORKBENCH_UI_ENTRIES }],
    patternMatcher,
    maxCacheSize: 512,
  });

  return catalogRef;
}

const defaultAntigravityCatalog = createAntigravityDictionaryCatalog();

/**
 * Synchronously translates a single Antigravity static UI label using the default catalog.
 *
 * @param {string} rawText
 * @returns {string | null}
 */
function translateStaticUiSync(rawText) {
  return defaultAntigravityCatalog.translateSync(rawText);
}

module.exports = Object.freeze({
  createAntigravityDictionaryCatalog,
  defaultAntigravityCatalog,
  translateStaticUiSync,
  formatDurationKo,
  translateToolClause,
});
