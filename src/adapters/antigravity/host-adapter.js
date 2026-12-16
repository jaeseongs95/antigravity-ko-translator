'use strict';

/**
 * Antigravity Desktop Host UI Adapter.
 *
 * Isolates all Antigravity-specific DOM selectors, overlay CSS, dictionaries,
 * storage keys, and DOM localization controllers behind the vendor-neutral
 * HostUiAdapter port consumed by `src/runtime/bootstrap.js`.
 */

const { DEFAULT_PROVIDER_ID, HOST_SURFACE, UI_THEME } = require('../../core/enums');
const { createAntigravityDictionaryCatalog } = require('./dictionaries');
const { createStoragePort, STORAGE_KEYS } = require('./storage-port');
const { createAntigravityUiLocalizer } = require('./ui-localizer');
const { createAntigravityTriggerController } = require('./trigger-controller');
const { createAntigravityThinkingTranslator } = require('./thinking-translator');
const {
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  createQuickSettingsUi,
} = require('./quick-settings-ui');
const {
  isAddonContextV3,
  extractV3Context,
  createHostAwareFetch,
  createHostCapabilityAdapter,
} = require('./host-capability-adapter');

const STYLE_ID = 'agy-ko-thought-localizer-style';
const REMOTE_WEB_HOST_PROFILE_ID = 'antigravity-remote-web';

const ANTIGRAVITY_SELECTORS = Object.freeze({
  noTranslateSubtree:
    '.agy-ko-thought-wrap, [data-addon-host-ignore], [data-addon-host-owner], [data-addon-host-slot], [data-addon-host-no-translate], [data-agy-no-translate="true"], [translate="no"]',
  triggerLabelClass: 'agy-ko-trigger-label',
  conversationViews:
    '[data-testid="conversation-view"], [data-testid="subagent-tab-conversation"], [data-testid="side-question-tab-conversation"]',
  conversationViewFallbackList: Object.freeze([
    '[data-testid="conversation-view"]',
    '[data-testid="subagent-tab-conversation"]',
    '[data-testid="side-question-tab-conversation"]',
  ]),
  conversationAnchorKey: 'conversation-view',
  mountedTurn:
    'button[data-testid="worked-for-collapsible"], button[data-testid="thinking-collapsible-trigger"], [data-testid="user-message-bubble"]',
  fastPassRoots:
    '[data-testid="conversation-view"], [data-testid="subagent-tab-conversation"], [data-testid="side-question-tab-conversation"], [data-testid="idle-status-text"], [data-testid="conversation-navigator"]',
  cascadeIdAttr: 'data-cascade-id',
  viewTestIdAttr: 'data-testid',
  primaryViewTestId: 'conversation-view',
  autoExpandedAttr: 'data-agy-auto-expanded',
  origLabelAttr: 'data-agy-orig-label',
  sessionSwitchingAttr: 'data-agy-session-switching',
  addedNoAnimationsAttr: 'data-agy-added-no-animations',
  markSessionSwitching(el) {
    if (el && typeof el.setAttribute === 'function') el.setAttribute('data-agy-session-switching', '1');
  },
  markAddedNoAnimations(el) {
    if (el && typeof el.setAttribute === 'function') el.setAttribute('data-agy-added-no-animations', '1');
  },
  noAnimationsClass: 'no-animations',
  appliedTextProp: '__agyKoApplied',
  programmaticClickProp: '__agyProgrammaticClick',
});

/**
 * Builds the minimal theme-aware overlay stylesheet for read-only Thinking translation blocks.
 *
 * @param {'dark' | 'light'} [themeMode='dark']
 * @returns {string}
 */
function buildMinimalOverlayCss(themeMode = UI_THEME.DARK) {
  const isLight = themeMode === UI_THEME.LIGHT;
  const colorScheme = isLight ? UI_THEME.LIGHT : UI_THEME.DARK;
  const codeBg = isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.08)';
  const quoteBorder = isLight ? 'rgba(37, 99, 235, 0.35)' : 'rgba(125, 168, 255, 0.4)';
  return `
.cursor-edit[data-agy-ko-ready="1"] > div:not(.agy-ko-thought-wrap),
[data-agy-ko-thought-host="1"][data-agy-ko-ready="1"] > div:not(.agy-ko-thought-wrap) {
  display: none !important;
}
.agy-ko-thought-wrap {
  display: block;
  color-scheme: ${colorScheme};
  color: var(--ag-text, inherit);
}
.agy-ko-thought-wrap code {
  background: var(--ag-surface-2, ${codeBg});
}
.agy-ko-thought-wrap blockquote {
  border-left-color: var(--ag-border, ${quoteBorder});
}
[data-agy-hide-thinking="1"] button[data-testid="thinking-collapsible-trigger"],
[data-agy-hide-thinking="1"] button[data-testid="thinking-collapsible-trigger"] + div {
  display: none !important;
}
`.trim();
}

function resolveUninitializedSettings(hostCapability) {
  if (!hostCapability) return null;
  const isRemoteSurface =
    hostCapability.surface === HOST_SURFACE.REMOTE_WEB ||
    (hostCapability.v3 && hostCapability.v3.env && hostCapability.v3.env.surface === HOST_SURFACE.REMOTE_WEB) ||
    hostCapability.hostProfileId === REMOTE_WEB_HOST_PROFILE_ID;
  if (!isRemoteSurface) {
    return null;
  }
  return {
    schemaVersion: 1,
    enabled: true,
    translateThinking: true,
    showThinking: true,
    translateStaticUi: true,
    provider: DEFAULT_PROVIDER_ID,
  };
}

/**
 * Creates the Antigravity-specific `HostUiAdapter` port consumed by the vendor-neutral runtime bootstrap.
 *
 * @returns {Record<string, unknown>}
 */
function createAntigravityHostAdapter() {
  return {
    id: 'antigravity-desktop',
    styleId: STYLE_ID,
    selectors: ANTIGRAVITY_SELECTORS,
    storageKeys: STORAGE_KEYS,
    buildOverlayCss: buildMinimalOverlayCss,
    resolveUninitializedSettings,
    createStoragePort,
    createDictionaryCatalog: createAntigravityDictionaryCatalog,
    createUiLocalizer: createAntigravityUiLocalizer,
    createTriggerController: createAntigravityTriggerController,
    createThinkingTranslator: createAntigravityThinkingTranslator,
  };
}

module.exports = {
  STYLE_ID,
  REMOTE_WEB_HOST_PROFILE_ID,
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  ANTIGRAVITY_SELECTORS,
  buildMinimalOverlayCss,
  resolveUninitializedSettings,
  createAntigravityHostAdapter,
  createQuickSettingsUi,
  isAddonContextV3,
  extractV3Context,
  createHostAwareFetch,
  createHostCapabilityAdapter,
};
