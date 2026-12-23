'use strict';

const {
  BUILTIN_PROVIDER_ID,
  DEFAULT_PROVIDER_ID,
  LOCAL_LLM_FORMAT,
  LOCAL_LLM_FORMAT_ALIAS,
  HOST_SURFACE,
  UI_THEME,
  UI_LAYOUT,
  SECRETS_PERSISTENCE_MODE,
  UI_DATA_STATE,
  UI_TOAST_VARIANT,
  UI_FEEDBACK_KIND,
  DIAGNOSTIC_CATEGORY,
  hasOwn,
  createFrozenMembershipSet,
} = require('../../core/enums');

/**
 * Antigravity Statusbar Item & Quick Settings Modal / Settings Page (v6.0.0 — Pure `AddonContextV3` / `AddonManifest.v4`).
 *
 * - Primary host path (`AddonContextV3` on Extenra v6.0.0+):
 *   - Tier-1 `ctx.ui.registerStatusItem` (delegates to `host.statusbar` when installed,
 *     with automatic host fallback bar on Remote Web / standalone Desktop).
 *   - Tier-1 `ctx.ui.registerSettingsPage` (Desktop Settings + Remote Web Drawer unified).
 *   - Tier-1 `ctx.ui.registerCommand` (`open-quick-settings`, `toggle-engine`).
 *   - Tier-2/3 `ctx.ui.openModal` (host Top-Layer `<dialog>`, `PlacementEngine`, attribution badge,
 *     Escape LIFO, focus restoration, mobile bottom-sheet responsive).
 * - Standalone fallback: retains an isolated Top-Layer `<dialog>` fallback portal when mounted
 *   without a host context; legacy v1/v2 host APIs (`window.statusbarAddons`, `registerSettingsTab`,
 *   `registerAction`, legacy `openModal`) are removed in v5.0.0.
 * - Redesigned UX:
 *   - Merges duplicate "한국어 번역 사용" + "영문 고정 UI 한글화" into 1 clear slide ON/OFF switch
 *     (`영문 UI 한글화`), with `enabled` derived cleanly from active localization / thinking-hide state.
 *   - Converts all toggles (`영문 UI 한글화`, `Thinking(추론 과정) 한국어 번역`, `Thinking 블록 표시`,
 *     and Local LLM `원격 HTTPS 엔드포인트 허용`) to accessible `role="switch"` slide ON/OFF controls.
 * - Zero `innerHTML` usage; all nodes are constructed with `createElement` + `textContent`.
 */

const { stripTrailingSlashes, safeParseUrl, validateTranslationEndpointUrl } = require('../translators/endpoint-validator');
const {
  DEFAULT_LLM_CONFIG,
  DEFAULT_CLOUD_API_CONFIG,
  CLOUD_API_PRESETS,
  BUILTIN_PROVIDER_IDS,
  PROVIDER_ALIAS_MAP,
  getCloudPreset,
  getCloudSecretKeyForPreset,
} = require('../translators/default-providers');
const {
  validateCloudApiConfig,
  formatCloudApiError,
  fetchCloudApiModels,
  probeCloudApiConnection,
  redactSensitiveText,
} = require('../translators/cloud-api');
const {
  extractV3Context,
  createThemeFacade,
  createFilesFacade,
  createUiFeedbackFacade,
  createSecurityFacade,
  createRemoteBridgeFacade,
  createExternalNavFacade,
  createClipboardFacade,
  readHostLayoutMode,
} = require('./host-capability-adapter');
const {
  SETTINGS_BACKUP_MAX_BYTES,
  SETTINGS_BACKUP_FILENAME,
  buildExportableSettingsPayload,
  parseAndValidateImportedSettingsJson,
} = require('./settings-backup');
const {
  hasForbiddenSecretUrlParam,
  isAllowedDiagnosticCode,
  sanitizeDiagnosticObject,
  sanitizeErrorLocal,
} = require('../../core/secret-redactor');

const STATUSBAR_ADDON_ID = 'ko-translator';
const QUICK_SETTINGS_MODAL_SLOT_ID = 'ko-translator.quick-settings-modal';
const QUICK_SETTINGS_TAB_ID = 'ko-translator.quick-settings';
const HOST_ACTION_IDS = Object.freeze({
  openQuickSettings: 'open-quick-settings',
  toggleEngine: 'toggle-engine',
});

const MODAL_CSS = `
:host {
  all: initial;
  font-family: var(--ag-font, -apple-system, BlinkMacSystemFont, "Segoe UI", "Malgun Gothic", sans-serif);
  color-scheme: var(--ko-qs-color-scheme, dark);
}
.ko-qs-card {
  box-sizing: border-box;
  width: min(492px, calc(100vw - 32px));
  max-width: 100%;
  max-height: calc(100vh - 96px);
  max-height: var(--ag-overlay-max-height, calc(100dvh - 96px - env(safe-area-inset-bottom, 0px)));
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--ag-surface, #1a1e26);
  color: var(--ag-text, #e6ebf4);
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.14));
  border-radius: var(--ag-radius, 14px);
  box-shadow: var(--ag-shadow, 0 22px 60px rgba(0, 0, 0, 0.58));
  overflow: hidden;
  font-size: 13px;
  line-height: 1.45;
  word-break: keep-all;
  overflow-wrap: break-word;
  font-family: var(--ag-font, -apple-system, BlinkMacSystemFont, "Segoe UI", "Malgun Gothic", sans-serif);
}
@media (max-width: 380px) {
  .ko-qs-card {
    width: min(492px, calc(100vw - 16px));
  }
}
.ko-qs-card[data-embedded="true"] {
  width: 100%;
  max-height: none;
  background: transparent;
  border: none;
  border-radius: 0;
  box-shadow: none;
}
.ko-qs-card *, .ko-qs-card *::before, .ko-qs-card *::after {
  box-sizing: border-box;
}
.ko-qs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--ag-border, rgba(255, 255, 255, 0.08));
  background: rgba(255, 255, 255, 0.02);
  flex: 0 0 auto;
}
.ko-qs-inline-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 0 2px 0;
}
.ko-qs-inline-meta {
  font-size: 11.5px;
  color: var(--ag-text-muted, #97a3b8);
}
.ko-qs-title-wrap {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}
.ko-qs-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--ag-text, #f3f6fc);
}
.ko-qs-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(79, 140, 255, 0.18);
  color: #9ec0ff;
  border: 1px solid rgba(79, 140, 255, 0.35);
  white-space: nowrap;
}
.ko-qs-badge[data-state="off"] {
  background: rgba(148, 163, 184, 0.14);
  color: var(--ag-text-muted, #9ba5b8);
  border-color: rgba(148, 163, 184, 0.24);
}
.ko-qs-badge[data-state="error"] {
  background: rgba(242, 95, 92, 0.18);
  color: #ff9c9a;
  border-color: rgba(242, 95, 92, 0.4);
}
.ko-qs-close {
  appearance: none;
  border: 1px solid #718096;
  background: rgba(255, 255, 255, 0.04);
  color: var(--ag-text-muted, #cbd4e3);
  width: 32px;
  height: 32px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.ko-qs-card[data-layout="mobile"] .ko-qs-close {
  width: 44px;
  height: 44px;
}
@media (max-width: 460px) {
  .ko-qs-close {
    width: 44px;
    height: 44px;
  }
}
.ko-qs-close:hover {
  background: rgba(255, 255, 255, 0.12);
  color: var(--ag-text, #ffffff);
}
.ko-qs-body {
  padding: 14px 16px calc(14px + env(safe-area-inset-bottom, 0px));
  overflow-y: auto;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  scrollbar-width: thin;
  scrollbar-color: rgba(148, 163, 184, 0.32) transparent;
}
.ko-qs-body::-webkit-scrollbar {
  width: 6px;
}
.ko-qs-body::-webkit-scrollbar-track {
  background: transparent;
}
.ko-qs-body::-webkit-scrollbar-thumb {
  background: rgba(148, 163, 184, 0.32);
  border-radius: 999px;
}
.ko-qs-body::-webkit-scrollbar-thumb:hover {
  background: rgba(148, 163, 184, 0.5);
}
.ko-qs-card[data-embedded="true"] .ko-qs-body {
  padding: 2px 0 12px 0;
}
.ko-qs-banner {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(242, 95, 92, 0.14);
  border: 1px solid rgba(242, 95, 92, 0.36);
  color: #ffb8b6;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.ko-qs-banner > span {
  flex: 1 1 160px;
  min-width: 0;
  overflow-wrap: break-word;
}
.ko-qs-banner[hidden] {
  display: none;
}
.ko-qs-section-label {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--ag-text-muted, #97a3b8);
  margin: 0 0 6px 0;
}
.ko-qs-engine-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 460px) {
  .ko-qs-engine-grid {
    grid-template-columns: 1fr;
  }
}
.ko-qs-engine-btn {
  appearance: none;
  text-align: left;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid #718096;
  background: rgba(255, 255, 255, 0.03);
  color: var(--ag-text, #dce3f0);
  cursor: pointer;
  min-width: 0;
  max-width: 100%;
  display: flex;
  flex-direction: column;
  gap: 3px;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.ko-qs-engine-btn:hover {
  border-color: #93c5fd;
  background: rgba(79, 140, 255, 0.08);
}
.ko-qs-engine-btn[aria-checked="true"] {
  border-color: #60a5fa;
  background: rgba(79, 140, 255, 0.16);
  box-shadow: 0 0 0 1px rgba(96, 165, 250, 0.45) inset;
}
.ko-qs-engine-name {
  font-weight: 700;
  font-size: 13px;
  color: var(--ag-text, #f4f7fc);
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.ko-qs-engine-desc {
  font-size: 11px;
  color: var(--ag-text-muted, #9ba7bc);
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.ko-qs-hint {
  margin: 6px 0 0 0;
  font-size: 11px;
  color: var(--ag-text-muted, #8b97ad);
}
.ko-qs-llm-box {
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.1));
  background: rgba(255, 255, 255, 0.025);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ko-qs-llm-box[hidden],
.ko-qs-cloud-box[hidden] {
  display: none;
}
.ko-qs-cloud-box {
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.1));
  background: rgba(255, 255, 255, 0.025);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ko-qs-secret-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ko-qs-secret-row .ko-qs-input {
  flex: 1 1 auto;
  min-width: 0;
}
.ko-qs-model-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ko-qs-model-row .ko-qs-select {
  flex: 1 1 auto;
  min-width: 0;
}
.ko-qs-model-custom {
  margin-top: 6px;
}
.ko-qs-model-custom[hidden] {
  display: none;
}
.ko-qs-secret-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ko-qs-secret-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  border: 1px solid rgba(148, 163, 184, 0.28);
  background: rgba(148, 163, 184, 0.12);
  color: var(--ag-text-muted, #9ba7bc);
}
.ko-qs-secret-pill[data-state="saved"] {
  background: rgba(34, 197, 94, 0.14);
  border-color: rgba(34, 197, 94, 0.34);
  color: #7ee2a8;
}
.ko-qs-secret-pill[data-state="warn"] {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.34);
  color: #fbbf24;
}
.ko-qs-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 460px) {
  .ko-qs-grid-2 {
    grid-template-columns: 1fr;
  }
}
.ko-qs-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.ko-qs-field label {
  font-size: 11px;
  font-weight: 600;
  color: var(--ag-text-muted, #aab5c9);
}
.ko-qs-input, .ko-qs-select {
  width: 100%;
  min-width: 0;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid #718096;
  background: var(--ag-surface-alt, #12151b);
  color: var(--ag-text, #eef2fa);
  font-size: 12px;
  font-family: inherit;
}
.ko-qs-input:focus-visible,
.ko-qs-select:focus-visible,
.ko-qs-btn:focus-visible,
.ko-qs-engine-btn:focus-visible,
.ko-qs-close:focus-visible {
  outline: 2px solid var(--ag-accent, #6ba0ff);
  outline-offset: 1px;
}
.ko-qs-row-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.ko-qs-toggles {
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.09));
  background: rgba(255, 255, 255, 0.025);
  overflow: hidden;
}
.ko-qs-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 11px 13px;
  cursor: pointer;
  user-select: none;
  transition: background-color 120ms ease;
}
.ko-qs-toggles .ko-qs-toggle-row + .ko-qs-toggle-row {
  border-top: 1px solid var(--ag-border, rgba(255, 255, 255, 0.07));
}
.ko-qs-toggle-row:hover {
  background: rgba(255, 255, 255, 0.035);
}
.ko-qs-llm-box .ko-qs-toggle-row {
  padding: 6px 2px;
  border-radius: 8px;
}
.ko-qs-toggle-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.ko-qs-toggle-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ag-text, #e7ecf5);
}
.ko-qs-toggle-sub {
  font-size: 11px;
  line-height: 1.4;
  color: var(--ag-text-muted, #8c98ae);
  word-break: keep-all;
}
.ko-qs-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  width: 42px;
  height: 24px;
}
.ko-qs-switch-input {
  position: absolute;
  opacity: 0;
  width: 1px;
  height: 1px;
  margin: 0;
  pointer-events: none;
}
.ko-qs-switch-track {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 42px;
  height: 24px;
  padding: 2px;
  border-radius: 999px;
  background: #2d3748;
  border: 1px solid #8b9bb4;
  transition: background-color 160ms ease, border-color 160ms ease;
}
.ko-qs-switch-thumb {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: #e2e8f0;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.38);
  transform: translateX(0);
  transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1), background-color 160ms ease;
}
.ko-qs-switch-input:checked + .ko-qs-switch-track {
  background: #1d4ed8;
  border-color: #60a5fa;
}
.ko-qs-switch-input:checked + .ko-qs-switch-track .ko-qs-switch-thumb {
  background: #ffffff;
  transform: translateX(18px);
}
.ko-qs-switch-input:focus-visible + .ko-qs-switch-track {
  outline: 2px solid var(--ag-accent, #6ba0ff);
  outline-offset: 2px;
}
.ko-qs-switch-input:disabled + .ko-qs-switch-track {
  opacity: 0.45;
  cursor: not-allowed;
}
@media (prefers-reduced-motion: reduce) {
  .ko-qs-engine-btn,
  .ko-qs-toggle-row,
  .ko-qs-switch-track,
  .ko-qs-switch-thumb {
    transition: none;
  }
}
.ko-qs-actions-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.08));
  background: rgba(255, 255, 255, 0.02);
}
.ko-qs-cache-label {
  font-size: 12px;
  color: var(--ag-text-muted, #aeb9cc);
}
.ko-qs-btn-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.ko-qs-btn {
  appearance: none;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.14));
  background: rgba(255, 255, 255, 0.06);
  color: var(--ag-text, #e6ebf4);
  padding: 6px 11px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  font-family: inherit;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}
.ko-qs-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
}
.ko-qs-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.ko-qs-btn-primary {
  background: #1d4ed8;
  border-color: #2563eb;
  color: #ffffff;
}
.ko-qs-btn-primary:hover:not(:disabled) {
  background: #1e40af;
}
.ko-qs-btn-danger {
  border-color: rgba(242, 95, 92, 0.45);
  color: #ffadaa;
}
.ko-qs-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 12px 16px;
  border-top: 1px solid var(--ag-border, rgba(255, 255, 255, 0.08));
  background: rgba(255, 255, 255, 0.02);
}
.ko-qs-card[data-embedded="true"] .ko-qs-footer {
  padding: 12px 0 0 0;
  background: transparent;
}
.ko-qs-feedback {
  font-size: 11.5px;
  color: var(--ag-text-muted, #9ba7bc);
  min-height: 16px;
  flex: 1;
}
.ko-qs-feedback[data-kind="ok"] {
  color: #7ee2a8;
}
.ko-qs-feedback[data-kind="err"] {
  color: #ff9c9a;
}
.ko-qs-test-result {
  font-size: 11.5px;
  color: var(--ag-text-muted, #9ba7bc);
  min-width: 0;
  flex: 1 1 140px;
}
.ko-qs-test-result[data-kind="ok"] {
  color: #7ee2a8;
}
.ko-qs-test-result[data-kind="err"] {
  color: #ff9c9a;
}
.ko-qs-update-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.08));
  background: rgba(255, 255, 255, 0.02);
}
.ko-qs-update-bar[hidden] {
  display: none;
}
.ko-qs-update-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 180px;
}
.ko-qs-update-status {
  font-size: 12px;
  font-weight: 600;
  color: var(--ag-text-muted, #aeb9cc);
  word-break: keep-all;
}
.ko-qs-update-status[data-kind="ok"] {
  color: #7ee2a8;
}
.ko-qs-update-status[data-kind="info"] {
  color: #9ec0ff;
}
.ko-qs-update-status[data-kind="warn"] {
  color: #fbbf24;
}
.ko-qs-update-status[data-kind="err"] {
  color: #ff9c9a;
}
.ko-qs-update-sub {
  font-size: 11px;
  color: var(--ag-text-muted, #8c98ae);
  word-break: keep-all;
}
.ko-qs-update-sub[hidden] {
  display: none;
}
.ko-qs-backup-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.08));
  background: rgba(255, 255, 255, 0.02);
}
.ko-qs-backup-bar[hidden] {
  display: none;
}
.ko-qs-backup-label {
  font-size: 11.5px;
  color: var(--ag-text-muted, #97a3b8);
  flex: 1 1 160px;
  word-break: keep-all;
}
.ko-qs-bridge-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid var(--ag-border, rgba(255, 255, 255, 0.08));
  background: rgba(255, 255, 255, 0.02);
}
.ko-qs-bridge-bar[hidden] {
  display: none;
}
.ko-qs-bridge-status {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ag-text-muted, #aeb9cc);
  flex: 1 1 170px;
  word-break: keep-all;
}
.ko-qs-bridge-status[data-state="connected"] {
  color: #7ee2a8;
}
.ko-qs-bridge-status[data-state="disconnected"] {
  color: #fbbf24;
}
.ko-qs-card[data-layout="mobile"] .ko-qs-body,
.ko-qs-card[data-layout="compact"] .ko-qs-body {
  padding: 12px;
  gap: 10px;
}
.ko-qs-card[data-layout="mobile"] .ko-qs-actions-bar,
.ko-qs-card[data-layout="mobile"] .ko-qs-backup-bar,
.ko-qs-card[data-layout="mobile"] .ko-qs-update-bar,
.ko-qs-card[data-layout="mobile"] .ko-qs-bridge-bar {
  flex-direction: column;
  align-items: stretch;
}
.ko-qs-card[data-layout="mobile"] .ko-qs-btn-group {
  width: 100%;
  justify-content: flex-end;
  flex-wrap: wrap;
}
.ko-qs-card[data-layout="mobile"] .ko-qs-update-meta,
.ko-qs-card[data-layout="mobile"] .ko-qs-backup-label,
.ko-qs-card[data-layout="mobile"] .ko-qs-bridge-status {
  flex: 0 0 auto;
  width: 100%;
}
.ko-qs-card[data-theme="light"] {
  color-scheme: light;
  --ag-surface: #ffffff;
  --ag-surface-alt: #f8fafc;
  --ag-surface-2: rgba(15, 23, 42, 0.03);
  --ag-text: #0f172a;
  --ag-text-muted: #475569;
  --ag-border: #64748b;
  --ag-accent: #1d4ed8;
  background: var(--ag-surface, #ffffff);
  color: var(--ag-text, #0f172a);
  border-color: rgba(15, 23, 42, 0.24);
  box-shadow: var(--ag-shadow, 0 18px 44px rgba(15, 23, 42, 0.16));
}
.ko-qs-card[data-theme="light"][data-embedded="true"] {
  background: transparent;
  border: none;
  box-shadow: none;
}
.ko-qs-card[data-theme="light"] .ko-qs-header,
.ko-qs-card[data-theme="light"] .ko-qs-footer,
.ko-qs-card[data-theme="light"] .ko-qs-actions-bar,
.ko-qs-card[data-theme="light"] .ko-qs-update-bar,
.ko-qs-card[data-theme="light"] .ko-qs-backup-bar,
.ko-qs-card[data-theme="light"] .ko-qs-bridge-bar {
  background: var(--ag-surface-2, rgba(15, 23, 42, 0.03));
  border-color: rgba(15, 23, 42, 0.16);
}
.ko-qs-card[data-theme="light"] .ko-qs-title,
.ko-qs-card[data-theme="light"] .ko-qs-engine-name,
.ko-qs-card[data-theme="light"] .ko-qs-toggle-title {
  color: #0f172a;
}
.ko-qs-card[data-theme="light"] .ko-qs-engine-btn {
  background: rgba(15, 23, 42, 0.03);
  border-color: #64748b;
  color: #0f172a;
}
.ko-qs-card[data-theme="light"] .ko-qs-engine-btn:hover {
  border-color: #1d4ed8;
  background: rgba(29, 78, 216, 0.08);
}
.ko-qs-card[data-theme="light"] .ko-qs-engine-btn[aria-checked="true"] {
  border-color: #1d4ed8;
  background: rgba(29, 78, 216, 0.12);
  box-shadow: 0 0 0 1px rgba(29, 78, 216, 0.35) inset;
}
.ko-qs-card[data-theme="light"] .ko-qs-toggles,
.ko-qs-card[data-theme="light"] .ko-qs-llm-box,
.ko-qs-card[data-theme="light"] .ko-qs-cloud-box {
  background: rgba(15, 23, 42, 0.02);
  border-color: rgba(15, 23, 42, 0.16);
}
.ko-qs-card[data-theme="light"] .ko-qs-toggles .ko-qs-toggle-row + .ko-qs-toggle-row {
  border-top-color: rgba(15, 23, 42, 0.12);
}
.ko-qs-card[data-theme="light"] .ko-qs-switch-track {
  background: #e2e8f0;
  border-color: #475569;
}
.ko-qs-card[data-theme="light"] .ko-qs-switch-thumb {
  background: #475569;
}
.ko-qs-card[data-theme="light"] .ko-qs-switch-input:checked + .ko-qs-switch-track {
  background: #1d4ed8;
  border-color: #1e40af;
}
.ko-qs-card[data-theme="light"] .ko-qs-switch-input:checked + .ko-qs-switch-track .ko-qs-switch-thumb {
  background: #ffffff;
}
.ko-qs-card[data-theme="light"] .ko-qs-bridge-status[data-state="connected"] {
  color: #166534;
}
.ko-qs-card[data-theme="light"] .ko-qs-bridge-status[data-state="disconnected"] {
  color: #92400e;
}
.ko-qs-card[data-theme="light"] .ko-qs-badge {
  background: rgba(37, 99, 235, 0.12);
  color: #1d4ed8;
  border-color: rgba(37, 99, 235, 0.3);
}
.ko-qs-card[data-theme="light"] .ko-qs-badge[data-state="error"] {
  background: rgba(220, 38, 38, 0.12);
  color: #b91c1c;
  border-color: rgba(220, 38, 38, 0.35);
}
.ko-qs-card[data-theme="light"] .ko-qs-badge[data-state="off"] {
  background: rgba(15, 23, 42, 0.07);
  color: #334155;
  border-color: rgba(15, 23, 42, 0.24);
}
.ko-qs-card[data-theme="light"] .ko-qs-banner {
  background: rgba(220, 38, 38, 0.08);
  border-color: rgba(220, 38, 38, 0.35);
  color: #991b1b;
}
.ko-qs-card[data-theme="light"] .ko-qs-secret-pill {
  background: rgba(15, 23, 42, 0.06);
  border-color: rgba(15, 23, 42, 0.24);
  color: #334155;
}
.ko-qs-card[data-theme="light"] .ko-qs-secret-pill[data-state="saved"] {
  background: rgba(22, 163, 74, 0.10);
  border-color: rgba(22, 163, 74, 0.34);
  color: #166534;
}
.ko-qs-card[data-theme="light"] .ko-qs-secret-pill[data-state="warn"] {
  background: rgba(217, 119, 6, 0.12);
  border-color: rgba(217, 119, 6, 0.36);
  color: #92400e;
}
.ko-qs-card[data-theme="light"] .ko-qs-btn {
  background: rgba(15, 23, 42, 0.05);
  border-color: #64748b;
  color: var(--ag-text, #0f172a);
}
.ko-qs-card[data-theme="light"] .ko-qs-btn:hover:not(:disabled) {
  background: rgba(15, 23, 42, 0.1);
}
.ko-qs-card[data-theme="light"] .ko-qs-btn-primary {
  background: #1d4ed8;
  border-color: #1d4ed8;
  color: #ffffff;
}
.ko-qs-card[data-theme="light"] .ko-qs-btn-primary:hover:not(:disabled) {
  background: #1e40af;
}
.ko-qs-card[data-theme="light"] .ko-qs-btn-danger {
  background: rgba(220, 38, 38, 0.06);
  border-color: #b91c1c;
  color: #991b1b;
}
.ko-qs-card[data-theme="light"] .ko-qs-btn-danger:hover:not(:disabled) {
  background: rgba(220, 38, 38, 0.12);
}
.ko-qs-card[data-theme="light"] .ko-qs-close {
  background: rgba(15, 23, 42, 0.04);
  border-color: #64748b;
  color: #334155;
}
.ko-qs-card[data-theme="light"] .ko-qs-input,
.ko-qs-card[data-theme="light"] .ko-qs-select {
  background: var(--ag-surface-alt, #f8fafc);
  border-color: #64748b;
  color: var(--ag-text, #0f172a);
}
.ko-qs-card[data-theme="light"] .ko-qs-inline-meta,
.ko-qs-card[data-theme="light"] .ko-qs-section-label,
.ko-qs-card[data-theme="light"] .ko-qs-engine-desc,
.ko-qs-card[data-theme="light"] .ko-qs-hint,
.ko-qs-card[data-theme="light"] .ko-qs-field label,
.ko-qs-card[data-theme="light"] .ko-qs-toggle-sub,
.ko-qs-card[data-theme="light"] .ko-qs-cache-label,
.ko-qs-card[data-theme="light"] .ko-qs-backup-label,
.ko-qs-card[data-theme="light"] .ko-qs-update-sub,
.ko-qs-card[data-theme="light"] .ko-qs-feedback,
.ko-qs-card[data-theme="light"] .ko-qs-test-result {
  color: var(--ag-text-muted, #475569);
}
.ko-qs-card[data-theme="light"] .ko-qs-feedback[data-kind="ok"],
.ko-qs-card[data-theme="light"] .ko-qs-test-result[data-kind="ok"],
.ko-qs-card[data-theme="light"] .ko-qs-update-status[data-kind="ok"] {
  color: #166534;
}
.ko-qs-card[data-theme="light"] .ko-qs-feedback[data-kind="err"],
.ko-qs-card[data-theme="light"] .ko-qs-test-result[data-kind="err"],
.ko-qs-card[data-theme="light"] .ko-qs-update-status[data-kind="err"] {
  color: #b91c1c;
}
.ko-qs-card[data-theme="light"] .ko-qs-update-status[data-kind="info"] {
  color: #1d4ed8;
}
.ko-qs-card[data-theme="light"] .ko-qs-update-status[data-kind="warn"] {
  color: #92400e;
}
`;

function isTranslationActiveStatus(status) {
  if (!status || !status.enabled) return false;
  return status.translateStaticUi !== false || status.translateThinking !== false;
}

function deriveToggleSaveState({ translateStaticUi, translateThinking, showThinking }) {
  const staticOn = Boolean(translateStaticUi);
  const thinkingOn = Boolean(translateThinking);
  const showThinkingOn = Boolean(showThinking);
  return {
    enabled: Boolean(staticOn || thinkingOn || !showThinkingOn),
    translateStaticUi: staticOn,
    translateThinking: thinkingOn,
    showThinking: showThinkingOn,
  };
}

function sanitizeUiErrorCode(errOrReason, fallbackCode, securityFacade = null) {
  const safeFallback = isAllowedDiagnosticCode(fallbackCode) ? fallbackCode : 'ERR_UNKNOWN';
  if (errOrReason === null || errOrReason === undefined || errOrReason === '') {
    return safeFallback;
  }
  if (securityFacade && typeof securityFacade.sanitizeError === 'function') {
    try {
      const sanitized = securityFacade.sanitizeError(errOrReason, { fallbackCode: safeFallback });
      if (sanitized && typeof sanitized === 'object' && isAllowedDiagnosticCode(sanitized.code)) {
        return sanitized.code;
      }
    } catch (_err) {
      // Host sanitizer unavailable or threw; fall back to local Allowlist sanitizer.
    }
  }
  return sanitizeErrorLocal(errOrReason, { fallbackCode: safeFallback }).code;
}

const SAVE_ERROR_MESSAGES = Object.freeze({
  ERR_HOST_SAVE_UNSUPPORTED: '호스트 런타임이 구버전입니다. addon-host 업그레이드 후 앱을 재시작해 주세요.',
  ERR_SETTINGS_SAVE_UNAVAILABLE: '호스트 런타임이 구버전입니다. addon-host 업그레이드 후 앱을 재시작해 주세요.',
  ERR_SETTINGS_BRIDGE_NOT_BOUND: '신뢰된 설정 브리지가 연결되지 않았습니다. addon-host 신뢰 승인을 확인해 주세요.',
  ERR_SETTINGS_BRIDGE_NOT_DECLARED: '신뢰된 설정 브리지가 연결되지 않았습니다. addon-host 신뢰 승인을 확인해 주세요.',
  ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN: '보안상 평문 시크릿이 포함된 설정은 저장할 수 없습니다.',
  ERR_SETTINGS_FILE_TOO_LARGE: '설정 파일 크기가 허용 한도를 초과했습니다.',
  ERR_SETTINGS_WRITE_FAILED: '설정 파일을 저장하지 못했습니다. 파일 잠금이나 권한을 확인해 주세요.',
  ERR_SECRETS_QUOTA_EXCEEDED: '시크릿 저장소 용량 한도를 초과했습니다. 사용하지 않는 API 키를 삭제해 주세요.',
  ERR_SECRETS_VALUE_TOO_LARGE: '입력한 API 키 길이가 시크릿 저장소 허용 한도를 초과했습니다.',
});

const SAVE_ERROR_MESSAGE_MAP = new Map(Object.entries(SAVE_ERROR_MESSAGES));

function formatErrorMessage(reasonOrRes, securityFacade = null) {
  const code = sanitizeUiErrorCode(reasonOrRes, 'ERR_SETTINGS_SAVE_FAILED', securityFacade);
  const mapped = SAVE_ERROR_MESSAGE_MAP.get(code);
  if (mapped) {
    return mapped;
  }
  return `저장 실패 (${code})`;
}

const UPDATE_ERROR_MESSAGES = Object.freeze({
  ERR_UPDATE_DESKTOP_ONLY: '자동 업데이트는 Antigravity 데스크톱 앱에서만 지원됩니다.',
  ERR_UPDATE_SOURCE_UNBOUND: '업데이트 저장소가 연결되지 않았습니다. Extenra 설정에서 저장소를 연결해 주세요.',
  ERR_UNTRUSTED_ASSET_SOURCE: '신뢰된 GitHub 릴리즈 정책을 통과하지 못했습니다.',
  ERR_UNTRUSTED_NO_RELEASE: '신뢰된 GitHub 릴리즈 정책을 통과하지 못했습니다.',
  ERR_ASSET_CHECKSUM_MISMATCH: '릴리즈 파일 무결성(SHA-256) 검증에 실패했습니다.',
  ERR_ASSET_DIGEST_MISMATCH: '릴리즈 파일 무결성(SHA-256) 검증에 실패했습니다.',
  ERR_ASSET_CHECKSUM_MISSING: '릴리즈 체크섬(SHA256SUMS.txt)이 누락되어 업데이트가 차단되었습니다.',
  ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH: '모듈형 렌더러 번들 무결성(SHA-256) 검증에 실패했습니다.',
  ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH:
    '신뢰 정책 형식이 변경되었습니다. `addon-host trust approve ko-thought-translator`로 재승인해 주세요.',
  ERR_TRUST_POLICY_RENDERER_SHA_MISMATCH:
    '번들 무결성 해시가 신뢰 정책과 다릅니다. Extenra 설정에서 신뢰 승인을 갱신해 주세요.',
  ERR_TRUST_POLICY_NOT_APPROVED:
    '신뢰 정책 승인이 필요합니다. Extenra 설정 또는 `addon-host trust approve`로 승인해 주세요.',
  ERR_UPDATE_PLUGIN_ID_MISMATCH: '릴리즈 패키지의 플러그인 ID가 일치하지 않아 업데이트가 차단되었습니다.',
  ERR_UPDATE_DOWNGRADE_BLOCKED: '현재 버전보다 낮거나 같은 버전으로의 다운그레이드는 차단됩니다.',
  ERR_ALREADY_UP_TO_DATE: '이미 최신 버전입니다.',
  ERR_PLUGIN_UPDATE_BUSY: '다른 업데이트 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.',
  ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL:
    '신뢰(trusted) 플러그인 업데이트는 Extenra 설정 → 애드온 관리에서 직접 승인·적용해 주세요.',
  ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER:
    '새 버전에 권한 또는 호환성 범위 변경이 포함되어 Extenra 설정에서 직접 승인이 필요합니다.',
  ERR_UPDATE_USER_GESTURE_REQUIRED:
    '보안을 위해 버튼 클릭 등 직접 사용자 동작으로만 업데이트를 요청할 수 있습니다.',
  ERR_UPDATE_REQUEST_RATE_LIMITED:
    '업데이트 요청이 너무 잦습니다. 잠시(약 30초) 후 다시 시도해 주세요.',
  ERR_UPDATE_RATE_LIMITED:
    '업데이트 요청이 너무 잦습니다. 잠시(약 30초) 후 다시 시도해 주세요.',
  ERR_AUTO_UPDATE_DISABLED_BY_POLICY:
    '호스트 자동 업데이트 정책이 비활성화되어 있습니다. Extenra 설정에서 직접 업데이트해 주세요.',
  ERR_SELF_UPDATE_POLICY_DISABLED:
    '호스트 자동 업데이트 정책이 비활성화되어 있습니다. Extenra 설정에서 직접 업데이트해 주세요.',
});

const UPDATE_ERROR_MESSAGE_MAP = new Map(Object.entries(UPDATE_ERROR_MESSAGES));

const HOST_APPROVAL_UPDATE_REASONS = createFrozenMembershipSet([
  'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL',
  'ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER',
  'ERR_AUTO_UPDATE_DISABLED_BY_POLICY',
  'ERR_SELF_UPDATE_POLICY_DISABLED',
  'ERR_TRUST_POLICY_RENDERER_MODE_MISMATCH',
  'ERR_TRUST_POLICY_NOT_APPROVED',
]);

function formatUpdateErrorMessage(reasonOrRes, securityFacade = null) {
  const code = sanitizeUiErrorCode(reasonOrRes, 'ERR_PLUGIN_UPDATE_FAILED', securityFacade);
  const mapped = UPDATE_ERROR_MESSAGE_MAP.get(code);
  if (mapped) {
    return mapped;
  }
  return `업데이트 실패 (${code})`;
}

const IMPORT_ERROR_MESSAGES = Object.freeze({
  ERR_SETTINGS_IMPORT_EMPTY: '가져온 설정 파일이 비어 있습니다.',
  ERR_SETTINGS_IMPORT_TOO_LARGE: '설정 파일 크기가 허용 한도(64KB)를 초과했습니다.',
  ERR_SETTINGS_IMPORT_INVALID_JSON: '올바른 JSON 형식의 설정 파일이 아닙니다.',
  ERR_UNSAFE_JSON_PROTO_KEY: '허용되지 않는 JSON 키가 포함되어 가져오기가 차단되었습니다.',
  UNSUPPORTED_SETTINGS_SCHEMA_VERSION: '지원하지 않는 설정 스키마 버전입니다(schemaVersion: 1만 지원).',
  FORBIDDEN_SECRET_FIELD_IN_CLOUD_API_CONFIG:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_FIELD_IN_LLM_CONFIG:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_FIELD_IN_SETTINGS:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_FIELD_IN_CUSTOM_PROVIDER_BODY:
    '보안상 평문 API 키가 포함된 파일은 가져올 수 없습니다. API 키 필드를 제거해 주세요.',
  FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL: '로컬 LLM 주소에 비밀 쿼리 파라미터가 포함되어 가져오기가 차단되었습니다.',
  ERR_CLOUD_API_HTTPS_REQUIRED: '외부 API 주소는 공개 HTTPS 엔드포인트만 허용됩니다.',
  ERR_CLOUD_API_PRESET_HOST_MISMATCH: '공식 외부 API 프리셋 주소가 공식 호스트명과 일치하지 않습니다.',
  TOO_MANY_CUSTOM_PROVIDERS: '사용자 정의 프로바이더는 최대 16개까지 가져올 수 있습니다.',
  DUPLICATE_CUSTOM_PROVIDER_ID: '중복된 사용자 정의 프로바이더 ID가 포함되어 있습니다.',
  INVALID_BOOLEAN_SETTING: '설정 스위치 값이 올바른 불리언(true/false) 형식이 아닙니다.',
  INVALID_PROVIDER_ID: '알 수 없거나 지원하지 않는 번역 프로바이더 ID입니다.',
});

const IMPORT_ERROR_MESSAGE_MAP = new Map(Object.entries(IMPORT_ERROR_MESSAGES));

function formatImportErrorMessage(reasonOrRes, securityFacade = null) {
  const code = sanitizeUiErrorCode(reasonOrRes, 'ERR_SETTINGS_IMPORT_FAILED', securityFacade);
  const mapped = IMPORT_ERROR_MESSAGE_MAP.get(code);
  if (mapped) {
    return mapped;
  }
  return `설정 가져오기 실패 (${code})`;
}

const UI_INPUT_AND_PROBE_ERROR_MESSAGES = Object.freeze({
  FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL: '서버 주소에 비밀 쿼리 파라미터(key/token 등)를 넣을 수 없습니다.',
  ERR_INVALID_LLM_TIMEOUT_MS: '타임아웃은 1000~120000ms 범위여야 합니다.',
  ERR_CLOUD_API_MODEL_REQUIRED:
    '모델을 선택하거나 직접 입력해 주세요. (API 키 입력 후 [불러오기]로 현재 제공 모델을 조회할 수 있습니다)',
  ERR_CLOUD_API_INVALID_MODEL: '올바른 모델 ID 형식이 아닙니다.',
  ERR_CLOUD_API_SECRET_QUERY_FORBIDDEN: '외부 API 주소에 비밀 쿼리 파라미터를 넣을 수 없습니다.',
  ERR_CLOUD_API_HTTPS_REQUIRED: '외부 API 주소는 공개 HTTPS 엔드포인트만 허용됩니다.',
  ERR_CLOUD_API_PRESET_HOST_MISMATCH: '선택한 API 프리셋의 공식 HTTPS 도메인과 입력된 주소가 일치하지 않습니다.',
  ERR_SECRET_HOST_MISMATCH: '선택한 API 프리셋의 공식 HTTPS 도메인과 입력된 주소가 일치하지 않습니다.',
  ERR_ENDPOINT_NON_HTTPS_FORBIDDEN: '원격 번역 서버는 원격 HTTPS 허용 옵션을 켠 HTTPS 주소만 사용할 수 있습니다.',
  ERR_ENDPOINT_INTERNAL_HOST_FORBIDDEN: '로컬·내부 호스트명은 원격 HTTPS 엔드포인트로 허용되지 않습니다.',
  ERR_ENDPOINT_PRIVATE_IP_FORBIDDEN: '사설·루프백·예약 IP 주소는 원격 HTTPS 엔드포인트로 허용되지 않습니다.',
  ERR_ENDPOINT_UNSUPPORTED_PROTOCOL: '지원하지 않는 프로토콜입니다. http:// 또는 https:// 주소만 허용됩니다.',
  ERR_ENDPOINT_MALFORMED_URL: '올바른 서버 주소 형식이 아닙니다.',
  ERR_NET_CONNECTION_REFUSED: '서버에 연결할 수 없습니다 (ECONNREFUSED)',
  ERR_NET_CONNECTION_RESET: '서버 연결이 초기화되었습니다 (ERR_NET_CONNECTION_RESET)',
  ERR_NET_DNS_RESOLUTION_FAILED: '서버 도메인을 찾을 수 없습니다 (ERR_NET_DNS_RESOLUTION_FAILED)',
  ERR_NET_TIMEOUT: '요청 시간이 초과되었습니다 (ETIMEDOUT)',
  ERR_TIMEOUT: '요청 시간이 초과되었습니다 (ERR_TIMEOUT)',
  ERR_NET_ABORTED: '요청이 취소되었습니다 (ERR_NET_ABORTED)',
  ERR_NET_HOST_NOT_ALLOWED: '호스트 네트워크 허용 목록에 없는 도메인입니다 (ERR_NET_HOST_NOT_ALLOWED)',
  ERR_NET_LOOPBACK_NOT_ALLOWED: '허용되지 않은 로컬 루프백 포트입니다 (ERR_NET_LOOPBACK_NOT_ALLOWED)',
  ERR_NET_PRIVATE_IP_BLOCKED: '사설·예약 IP 주소로의 연결이 차단되었습니다 (ERR_NET_PRIVATE_IP_BLOCKED)',
  ERR_NET_REQUEST_FAILED: '네트워크 요청에 실패했습니다 (ERR_NET_REQUEST_FAILED)',
});

const UI_INPUT_AND_PROBE_ERROR_MESSAGE_MAP = new Map(Object.entries(UI_INPUT_AND_PROBE_ERROR_MESSAGES));

/**
 * Formats UI input validation or network probe errors using a strict Korean Allowlist + Fail-Closed code (Zero-Raw-Echo).
 *
 * @param {unknown} err
 * @param {{ sanitizeError?: Function } | null} [securityFacade=null]
 * @param {{ fallbackCode?: string, prefix?: string }} [options]
 * @returns {string}
 */
function formatUiInputOrProbeError(err, securityFacade = null, { fallbackCode = 'ERR_UNKNOWN', prefix = '' } = {}) {
  const code = sanitizeUiErrorCode(err, fallbackCode, securityFacade);
  const mapped = UI_INPUT_AND_PROBE_ERROR_MESSAGE_MAP.get(code);
  if (mapped) {
    return prefix ? `${prefix}: ${mapped}` : mapped;
  }
  return prefix ? `${prefix} (${code})` : `설정 오류 (${code})`;
}

function formatCloudResultFailure(prefix, res, securityFacade = null) {
  const status = res && Number.isInteger(res.status) && res.status >= 100 && res.status <= 599 ? res.status : null;
  const providerCode = res && typeof res.providerCode === 'string' ? res.providerCode : '';
  if (res && res.code === 'ERR_CLOUD_API_EMPTY_MODELS') {
    return `${prefix} (사용 가능한 모델 목록이 비어 있습니다.)`;
  }
  if (res && res.code === 'ERR_CLOUD_API_EMPTY_RESPONSE') {
    return `${prefix} (응답 본문에 번역 텍스트가 비어 있습니다.)`;
  }
  if (status !== null) {
    return `${prefix} (${formatCloudApiError(status, providerCode)})`;
  }
  const code = sanitizeUiErrorCode(res, 'ERR_CLOUD_API_REQUEST_FAILED', securityFacade);
  return `${prefix} (${formatCloudApiError(code)})`;
}

function resolveThemeFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.theme &&
    typeof hostCapability.theme.available === 'boolean' &&
    typeof hostCapability.theme.getMode === 'function'
  ) {
    return hostCapability.theme;
  }
  return createThemeFacade(v3Ctx || hostCapability);
}

function resolveFilesFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.files &&
    typeof hostCapability.files.available === 'boolean' &&
    typeof hostCapability.files.exportText === 'function'
  ) {
    return hostCapability.files;
  }
  return createFilesFacade(v3Ctx || hostCapability);
}

function resolveUiFeedbackFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.uiFeedback &&
    typeof hostCapability.uiFeedback.hasToast === 'boolean' &&
    typeof hostCapability.uiFeedback.showToast === 'function'
  ) {
    return hostCapability.uiFeedback;
  }
  return createUiFeedbackFacade(v3Ctx || hostCapability);
}

function resolveSecurityFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.security &&
    typeof hostCapability.security.available === 'boolean' &&
    typeof hostCapability.security.redactText === 'function'
  ) {
    if (typeof hostCapability.security.sanitizeError === 'function') {
      return hostCapability.security;
    }
    return Object.freeze({
      available: hostCapability.security.available,
      hasSanitizeError: false,
      redactText: hostCapability.security.redactText,
      sanitizeError: (err, opts) => sanitizeErrorLocal(err, opts),
    });
  }
  return createSecurityFacade(v3Ctx || hostCapability);
}

function resolveRemoteBridgeFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.remoteBridge &&
    typeof hostCapability.remoteBridge.available === 'boolean' &&
    typeof hostCapability.remoteBridge.getState === 'function'
  ) {
    return hostCapability.remoteBridge;
  }
  return createRemoteBridgeFacade(v3Ctx || hostCapability);
}

function resolveExternalNavFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.externalNav &&
    typeof hostCapability.externalNav.available === 'boolean' &&
    typeof hostCapability.externalNav.openExternal === 'function'
  ) {
    return hostCapability.externalNav;
  }
  return createExternalNavFacade(v3Ctx || hostCapability);
}

function resolveClipboardFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.clipboard &&
    typeof hostCapability.clipboard.available === 'boolean' &&
    typeof hostCapability.clipboard.writeText === 'function'
  ) {
    return hostCapability.clipboard;
  }
  return createClipboardFacade(v3Ctx || hostCapability);
}

function resolveLayoutMode(hostCapability, v3Ctx) {
  if (hostCapability && typeof hostCapability.getLayoutMode === 'function') {
    try {
      const m = hostCapability.getLayoutMode();
      return m === UI_LAYOUT.MOBILE || m === UI_LAYOUT.COMPACT ? m : UI_LAYOUT.DESKTOP;
    } catch (_err) {
      return UI_LAYOUT.DESKTOP;
    }
  }
  return readHostLayoutMode(v3Ctx || hostCapability);
}

function buildRedactedDiagnosticsText(status, hostCapability, layoutMode, redactFn) {
  const safeStatus = status && typeof status === 'object' ? status : {};
  const payload = {
    pluginId: 'ko-thought-translator',
    version: safeStatus.version || (hostCapability && hostCapability.version) || 'unknown',
    surface: (hostCapability && hostCapability.surface) || safeStatus.hostId || HOST_SURFACE.UNKNOWN,
    hostVersion: (hostCapability && hostCapability.hostVersion) || null,
    layoutMode: layoutMode || UI_LAYOUT.DESKTOP,
    enabled: Boolean(safeStatus.enabled),
    provider: safeStatus.provider || null,
    translateThinking: Boolean(safeStatus.translateThinking),
    showThinking: Boolean(safeStatus.showThinking),
    translateStaticUi: Boolean(safeStatus.translateStaticUi),
    cacheSize: Number(safeStatus.cacheSize) || 0,
    lastError: safeStatus.lastError ? sanitizeErrorLocal(safeStatus.lastError, { fallbackCode: 'ERR_UNKNOWN' }).code : null,
  };
  return redactFn(JSON.stringify(payload, null, 2));
}

function resolveUpdatesFacade(hostCapability, v3Ctx) {
  if (
    hostCapability &&
    hostCapability.updates &&
    typeof hostCapability.updates === 'object' &&
    typeof hostCapability.updates.available === 'boolean'
  ) {
    return hostCapability.updates;
  }
  const u = (v3Ctx && v3Ctx.updates) || (hostCapability && hostCapability.updates);
  if (u && typeof u.getStatus === 'function') {
    return {
      available: true,
      getStatus: () => Promise.resolve().then(() => u.getStatus()),
      check: () =>
        typeof u.check === 'function'
          ? Promise.resolve().then(() => u.check())
          : Promise.resolve({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
      requestUpdate: () =>
        typeof u.requestUpdate === 'function'
          ? Promise.resolve().then(() => u.requestUpdate())
          : Promise.resolve({ ok: false, supported: false, applied: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
      onStatusChange: (cb) =>
        typeof u.onStatusChange === 'function' && typeof cb === 'function'
          ? u.onStatusChange(cb)
          : () => {},
    };
  }
  return {
    available: false,
    getStatus: async () => ({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    check: async () => ({ ok: false, supported: false, updateAvailable: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    requestUpdate: async () => ({ ok: false, supported: false, applied: false, reason: 'ERR_UPDATE_UNAVAILABLE' }),
    onStatusChange: () => () => {},
  };
}

function summarizePluginUpdateInfo(info, fallbackVersion, securityFacade = null) {
  const curVer = (info && info.currentVersion) || fallbackVersion || '';
  const latestVer = (info && info.latestVersion) || curVer;
  const verTag = curVer ? `v${curVer}` : '';
  if (info && info.pendingTrustApproval) {
    return {
      text: `플러그인 ${latestVer ? `v${latestVer}` : verTag} · Extenra 설정 화면에서 신뢰 승인 필요`,
      kind: UI_FEEDBACK_KIND.WARN,
      showApply: false,
    };
  }
  if (info && info.updateAvailable && latestVer) {
    return {
      text: `새 버전 v${latestVer} 사용 가능 (현재 ${verTag || '설치됨'})`,
      kind: UI_FEEDBACK_KIND.INFO,
      showApply: true,
    };
  }
  const infoCode =
    info && (info.diagnostic || info.reason) ? sanitizeUiErrorCode(info, 'ERR_PLUGIN_UPDATE_FAILED', securityFacade) : null;
  if (info && (info.requiresHostApproval || (infoCode && HOST_APPROVAL_UPDATE_REASONS.has(infoCode)))) {
    return {
      text: formatUpdateErrorMessage(infoCode || 'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL', securityFacade),
      kind: UI_FEEDBACK_KIND.WARN,
      showApply: false,
    };
  }
  if (info && info.ok === false && infoCode) {
    return {
      text: formatUpdateErrorMessage(info, securityFacade),
      kind: UI_FEEDBACK_KIND.ERR,
      showApply: false,
    };
  }
  return {
    text: verTag ? `플러그인 ${verTag} · 최신 버전` : '최신 버전',
    kind: UI_FEEDBACK_KIND.OK,
    showApply: false,
  };
}

function wireUpdatesBar({
  targetDoc,
  body,
  updatesFacade,
  externalNavFacade = null,
  uiFeedback = null,
  securityFacade = null,
  currentVersion,
  isCardClosed,
  activeCardCleanups,
}) {
  const updateBar = targetDoc.createElement('div');
  updateBar.className = 'ko-qs-update-bar';
  updateBar.setAttribute('data-testid', 'ko-qs-update-bar');
  updateBar.hidden = true;

  const metaCol = targetDoc.createElement('div');
  metaCol.className = 'ko-qs-update-meta';
  const statusEl = targetDoc.createElement('span');
  statusEl.className = 'ko-qs-update-status';
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  statusEl.setAttribute('data-testid', 'ko-qs-update-status');
  const hostHintEl = targetDoc.createElement('span');
  hostHintEl.className = 'ko-qs-update-sub';
  hostHintEl.setAttribute('data-testid', 'ko-qs-update-host-hint');
  hostHintEl.hidden = true;
  metaCol.appendChild(statusEl);
  metaCol.appendChild(hostHintEl);

  const btnGroup = targetDoc.createElement('div');
  btnGroup.className = 'ko-qs-btn-group';
  const releaseBtn = targetDoc.createElement('button');
  releaseBtn.type = 'button';
  releaseBtn.className = 'ko-qs-btn';
  releaseBtn.setAttribute('data-testid', 'ko-qs-update-release');
  releaseBtn.textContent = '릴리즈 보기';
  releaseBtn.hidden = true;
  const checkBtn = targetDoc.createElement('button');
  checkBtn.type = 'button';
  checkBtn.className = 'ko-qs-btn';
  checkBtn.setAttribute('data-testid', 'ko-qs-update-check');
  checkBtn.textContent = '업데이트 확인';
  const applyBtn = targetDoc.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'ko-qs-btn ko-qs-btn-primary';
  applyBtn.setAttribute('data-testid', 'ko-qs-update-apply');
  applyBtn.textContent = '업데이트 적용';
  applyBtn.hidden = true;

  btnGroup.appendChild(releaseBtn);
  btnGroup.appendChild(checkBtn);
  btnGroup.appendChild(applyBtn);
  updateBar.appendChild(metaCol);
  updateBar.appendChild(btnGroup);
  body.appendChild(updateBar);

  if (!updatesFacade || !updatesFacade.available) {
    return;
  }

  let busy = false;
  let lastInfo = null;
  let activeReleaseUrl = null;

  function renderHostHint(hostInfo) {
    if (hostInfo && hostInfo.restartRequired) {
      const staged = hostInfo.stagedVersion ? ` v${hostInfo.stagedVersion}` : '';
      hostHintEl.textContent = `Extenra 호스트${staged} 업데이트가 준비되었습니다. 앱을 재시작해 주세요.`;
      hostHintEl.hidden = false;
      return;
    }
    if (hostInfo && hostInfo.updateAvailable && hostInfo.latestVersion) {
      hostHintEl.textContent = `Extenra 호스트 v${hostInfo.latestVersion} 업데이트 가능 (Extenra 설정에서 적용)`;
      hostHintEl.hidden = false;
      return;
    }
    hostHintEl.textContent = '';
    hostHintEl.hidden = true;
  }

  const OFFICIAL_RELEASE_ORIGIN = 'https://github.com';
  const OFFICIAL_RELEASE_PATH_PREFIX = '/jaeseongs95/antigravity-ko-translator/releases';
  const RELEASE_URL_CONTROL_RE = /[\u0000-\u001f\u007f]/;

  function sanitizeOfficialReleaseUrl(rawUrl) {
    const str = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!str || RELEASE_URL_CONTROL_RE.test(str) || str.includes('\\')) return null;
    const schemeIdx = str.indexOf('://');
    if (schemeIdx < 0) return null;
    const rawAuthority = str.slice(schemeIdx + 3).split(/[/?#]/)[0];
    if (!rawAuthority || rawAuthority.includes('@')) return null;
    const parsed = safeParseUrl(str);
    if (!parsed) {
      return null;
    }
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port !== '' ||
      parsed.origin !== OFFICIAL_RELEASE_ORIGIN
    ) {
      return null;
    }
    const pathname = parsed.pathname;
    if (pathname !== OFFICIAL_RELEASE_PATH_PREFIX && !pathname.startsWith(`${OFFICIAL_RELEASE_PATH_PREFIX}/`)) {
      return null;
    }
    return parsed.href;
  }

  function applyStatus(info) {
    if (isCardClosed()) return;
    const infoCode = info ? sanitizeUiErrorCode(info, 'ERR_UNKNOWN', securityFacade) : null;
    if (!info || info.supported === false || infoCode === 'ERR_UPDATE_DESKTOP_ONLY') {
      updateBar.hidden = true;
      return;
    }
    lastInfo = info;
    updateBar.hidden = false;
    const view = summarizePluginUpdateInfo(info, currentVersion, securityFacade);
    statusEl.textContent = view.text;
    statusEl.setAttribute('data-kind', view.kind);
    applyBtn.hidden = !view.showApply;
    activeReleaseUrl = sanitizeOfficialReleaseUrl(info.releaseUrl);
    releaseBtn.hidden = !(activeReleaseUrl && externalNavFacade && externalNavFacade.available);
    renderHostHint(info.host || null);
  }

  releaseBtn.addEventListener('click', async () => {
    if (!activeReleaseUrl || !externalNavFacade || !externalNavFacade.available) return;
    releaseBtn.disabled = true;
    try {
      const res = await externalNavFacade.openExternal(activeReleaseUrl);
      if (isCardClosed()) return;
      if ((!res || res.ok !== true) && uiFeedback && typeof uiFeedback.showToast === 'function') {
        const navCode = sanitizeUiErrorCode(res, 'ERR_OPEN_EXTERNAL_FAILED', securityFacade);
        uiFeedback.showToast({
          message: `릴리즈 페이지를 열지 못했습니다 (${navCode})`,
          variant: UI_TOAST_VARIANT.ERROR,
        });
      }
    } finally {
      releaseBtn.disabled = false;
    }
  });

  checkBtn.addEventListener('click', async () => {
    if (busy || isCardClosed()) return;
    busy = true;
    checkBtn.disabled = true;
    applyBtn.disabled = true;
    statusEl.textContent = '업데이트를 확인하는 중...';
    statusEl.setAttribute('data-kind', UI_FEEDBACK_KIND.INFO);
    try {
      const res = await updatesFacade.check();
      applyStatus(res);
    } catch (err) {
      if (!isCardClosed()) {
        const errCode = sanitizeUiErrorCode(err, 'ERR_UPDATE_CHECK_FAILED', securityFacade);
        statusEl.textContent = formatUpdateErrorMessage(
          errCode === 'ERR_UNKNOWN' ? 'ERR_UPDATE_CHECK_FAILED' : errCode,
          securityFacade
        );
        statusEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
      }
    } finally {
      busy = false;
      checkBtn.disabled = false;
      applyBtn.disabled = false;
    }
  });

  applyBtn.addEventListener('click', async () => {
    if (busy || isCardClosed()) return;
    busy = true;
    checkBtn.disabled = true;
    applyBtn.disabled = true;
    statusEl.textContent = '업데이트를 검증·적용하는 중...';
    statusEl.setAttribute('data-kind', UI_FEEDBACK_KIND.INFO);
    try {
      const res = await updatesFacade.requestUpdate();
      if (isCardClosed()) return;
      const updateCode = res ? sanitizeUiErrorCode(res, 'ERR_PLUGIN_UPDATE_FAILED', securityFacade) : null;
      if (!res || res.supported === false || updateCode === 'ERR_UPDATE_DESKTOP_ONLY') {
        updateBar.hidden = true;
        return;
      }
      if (res.ok && res.applied) {
        const nextVer = res.version ? `v${res.version}` : '';
        applyBtn.hidden = true;
        if (res.requiresTrustApproval) {
          statusEl.textContent = `${nextVer ? `${nextVer} ` : ''}설치 완료 · Extenra 설정 화면에서 신뢰 승인 후 적용됩니다.`;
          statusEl.setAttribute('data-kind', UI_FEEDBACK_KIND.WARN);
        } else {
          statusEl.textContent = `${nextVer ? `${nextVer} ` : ''}업데이트 적용 완료`;
          statusEl.setAttribute('data-kind', UI_FEEDBACK_KIND.OK);
        }
      } else {
        const needsHostApproval = Boolean(res.requiresHostApproval) || HOST_APPROVAL_UPDATE_REASONS.has(updateCode);
        statusEl.textContent = formatUpdateErrorMessage(res, securityFacade);
        if (updateCode === 'ERR_ALREADY_UP_TO_DATE') {
          statusEl.setAttribute('data-kind', UI_FEEDBACK_KIND.OK);
          applyBtn.hidden = true;
        } else if (needsHostApproval) {
          statusEl.setAttribute('data-kind', UI_FEEDBACK_KIND.WARN);
          applyBtn.hidden = true;
        } else {
          statusEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        }
      }
    } catch (err) {
      if (!isCardClosed()) {
        const errCode = sanitizeUiErrorCode(err, 'ERR_PLUGIN_UPDATE_FAILED', securityFacade);
        statusEl.textContent = formatUpdateErrorMessage(
          errCode === 'ERR_UNKNOWN' ? 'ERR_PLUGIN_UPDATE_FAILED' : errCode,
          securityFacade
        );
        statusEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
      }
    } finally {
      busy = false;
      checkBtn.disabled = false;
      applyBtn.disabled = false;
    }
  });

  if (typeof updatesFacade.onStatusChange === 'function') {
    try {
      const unsubUpdates = updatesFacade.onStatusChange((ev) => {
        if (isCardClosed() || !ev || typeof ev !== 'object') return;
        if (ev.plugin && typeof ev.plugin === 'object') {
          applyStatus({
            ...(lastInfo || {}),
            ...ev.plugin,
            supported: ev.plugin.supported !== false,
            host: ev.host || (lastInfo && lastInfo.host) || null,
          });
        } else if (ev.host && typeof ev.host === 'object' && !updateBar.hidden) {
          renderHostHint(ev.host);
        }
      });
      if (typeof unsubUpdates === 'function') {
        activeCardCleanups.push(unsubUpdates);
      }
    } catch (_err) {
      if (!isCardClosed()) {
        hostHintEl.textContent = '실시간 업데이트 알림 구독에 실패했습니다. [업데이트 확인] 버튼으로 수동 확인해 주세요.';
        hostHintEl.hidden = false;
      }
    }
  }

  Promise.resolve(updatesFacade.getStatus())
    .then((initialStatus) => applyStatus(initialStatus))
    .catch((err) => {
      if (isCardClosed()) return;
      applyStatus({
        ok: false,
        supported: true,
        updateAvailable: false,
        reason: sanitizeUiErrorCode(err, 'ERR_UPDATE_STATUS_FAILED', securityFacade),
      });
    });
}

function computeStatusbarMeta(status) {
  const active = isTranslationActiveStatus(status);
  const provider = status && typeof status.provider === 'string' ? status.provider : null;
  let label;
  let engineName;
  if (!active) {
    label = '번역:꺼짐';
    engineName = '꺼짐';
  } else if (provider === BUILTIN_PROVIDER_ID.LOCAL_LLM) {
    label = '번역:LLM';
    engineName = '로컬 LLM';
  } else if (provider === BUILTIN_PROVIDER_ID.CLOUD_API) {
    label = '번역:API';
    engineName = '외부 API';
  } else if (provider === BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE) {
    label = '번역:구글';
    engineName = '구글 번역';
  } else {
    const shortId = String(provider || '커스텀').slice(0, 14);
    label = `번역:${shortId}`;
    engineName = provider || '커스텀';
  }
  const title = active
    ? `한국어 번역기 (${engineName}) · 클릭: 빠른 설정 · Shift+클릭: 구글↔로컬 LLM 즉시 전환`
    : '한국어 번역기 (꺼짐) · 클릭: 빠른 설정 · Shift+클릭: 켜기 및 엔진 전환';
  return {
    id: STATUSBAR_ADDON_ID,
    label,
    title,
    description: '구글 번역 / 로컬 LLM 전환 및 번역 옵션 관리',
    order: 20,
    defaultEnabled: true,
  };
}

function buildProbeUrl(baseUrl, apiFormat) {
  const cleanBase = stripTrailingSlashes(baseUrl);
  if (apiFormat === LOCAL_LLM_FORMAT.OPENAI) {
    return /\/v1$/i.test(cleanBase) ? `${cleanBase}/models` : `${cleanBase}/v1/models`;
  }
  return `${cleanBase.replace(/\/v1$/i, '')}/api/tags`;
}

/**
 * Composes an internal `AbortController` with an optional external `AbortSignal` using native `AbortSignal.any()`
 * while retaining listener-based fallback for duck-typed mock signals.
 *
 * @param {AbortController} ac
 * @param {AbortSignal | { aborted?: boolean, addEventListener?: Function, removeEventListener?: Function } | null} externalSignal
 * @returns {{ signal: AbortSignal, onExternalAbort: (() => void) | null }}
 */
function composeAbortWithExternalSignal(ac, externalSignal) {
  if (!externalSignal) {
    return { signal: ac.signal, onExternalAbort: null };
  }
  if (externalSignal.aborted) {
    try {
      ac.abort();
    } catch (_err) {
      // AbortController already aborted or unsupported in minimal host shim.
    }
    return { signal: ac.signal, onExternalAbort: null };
  }
  if (
    typeof AbortSignal === 'function' &&
    typeof AbortSignal.any === 'function' &&
    externalSignal instanceof AbortSignal
  ) {
    try {
      return { signal: AbortSignal.any([ac.signal, externalSignal]), onExternalAbort: null };
    } catch (_err) {
      // Fall through to listener-based abort composition when host signal is non-native.
    }
  }
  if (typeof externalSignal.addEventListener === 'function') {
    const onExternalAbort = () => {
      try {
        ac.abort();
      } catch (_err) {
        // Best-effort abort propagation during external signal teardown.
      }
    };
    try {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      return { signal: ac.signal, onExternalAbort };
    } catch (_err) {
      // External signal rejected listener registration; proceed with internal signal only.
    }
  }
  return { signal: ac.signal, onExternalAbort: null };
}

/**
 * Creates the status-bar entry, Extenra Settings Page, host commands, and Shadow DOM Quick Settings modal controller.
 *
 * @param {{ win?: (Window & typeof globalThis) | null, doc?: Document | null, translator: Record<string, Function>, hostCapability?: Record<string, unknown> | null, fetchFn?: Function | null }} [options]
 * @returns {Record<string, Function>}
 */
function createQuickSettingsUi({
  win = typeof window !== 'undefined' ? window : null,
  doc = null,
  translator,
  hostCapability = null,
  fetchFn = null,
} = {}) {
  const targetWin = win;
  const targetDoc = doc || (targetWin && targetWin.document) || null;
  if (!targetWin || !targetDoc || !translator) {
    throw new Error('createQuickSettingsUi requires win, doc, and translator');
  }

  const v3Ctx = extractV3Context(hostCapability);

  const effectiveFetch =
    typeof fetchFn === 'function'
      ? fetchFn
      : typeof targetWin.fetch === 'function'
        ? targetWin.fetch.bind(targetWin)
        : typeof fetch === 'function'
          ? fetch.bind(globalThis)
          : null;

  const hostLifecycle =
    (hostCapability && hostCapability.lifecycle && typeof hostCapability.lifecycle === 'object'
      ? hostCapability.lifecycle
      : null) ||
    (v3Ctx && v3Ctx.lifecycle && typeof v3Ctx.lifecycle === 'object' ? v3Ctx.lifecycle : null);

  function managedSetTimeout(fn, delayMs) {
    if (hostLifecycle && typeof hostLifecycle.setTimeout === 'function') {
      return hostLifecycle.setTimeout(() => {
        if (typeof fn === 'function') fn();
      }, delayMs);
    }
    return (targetWin.setTimeout || setTimeout)(() => {
      if (typeof fn === 'function') fn();
    }, delayMs);
  }

  function managedClearTimeout(id) {
    if (id === null || id === undefined) return;
    if (hostLifecycle && typeof hostLifecycle.clearTimeout === 'function') {
      try {
        hostLifecycle.clearTimeout(id);
        return;
      } catch (_err) {
        // Fall back to window clearTimeout if host timer handle expired or failed.
      }
    }
    try {
      (targetWin.clearTimeout || clearTimeout)(id);
    } catch (_err) {
      // Best-effort timer teardown on closed/destroyed host window.
    }
  }

  function createLinkedAbortController(timeoutMs) {
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    if (!ac) {
      return { signal: undefined, abort() {}, cleanup() {} };
    }
    const lifecycleSignal =
      hostLifecycle && hostLifecycle.signal && typeof hostLifecycle.signal === 'object'
        ? hostLifecycle.signal
        : null;
    const { signal, onExternalAbort } = composeAbortWithExternalSignal(ac, lifecycleSignal);
    const timer = managedSetTimeout(() => {
      try {
        ac.abort();
      } catch (_err) {
        // Best-effort timeout abort; request may already be settled.
      }
    }, timeoutMs);
    return {
      signal,
      abort() {
        try {
          ac.abort();
        } catch (_err) {
          // Best-effort cancellation on preset switch or card close.
        }
      },
      cleanup() {
        managedClearTimeout(timer);
        if (onExternalAbort && lifecycleSignal && typeof lifecycleSignal.removeEventListener === 'function') {
          try {
            lifecycleSignal.removeEventListener('abort', onExternalAbort);
          } catch (_err) {
            // Best-effort abort listener detach during teardown.
          }
        }
      },
    };
  }

  const uiFeedback = resolveUiFeedbackFacade(hostCapability, v3Ctx);
  const securityFacade = resolveSecurityFacade(hostCapability, v3Ctx);
  const themeFacade = resolveThemeFacade(hostCapability, v3Ctx);
  const filesFacade = resolveFilesFacade(hostCapability, v3Ctx);
  const remoteBridgeFacade = resolveRemoteBridgeFacade(hostCapability, v3Ctx);
  const externalNavFacade = resolveExternalNavFacade(hostCapability, v3Ctx);
  const clipboardFacade = resolveClipboardFacade(hostCapability, v3Ctx);

  function createSafeStyleElement(cssText) {
    const strCss = String(cssText || '');
    const adapterEnforced = Boolean(
      hostCapability &&
        typeof hostCapability.createStyleElementSafe === 'function' &&
        (hostCapability.__isHostCapabilityAdapter ? hostCapability.hasHostSafeStyle === true : true)
    );
    const v3Enforced = Boolean(v3Ctx && v3Ctx.ui && typeof v3Ctx.ui.createStyleElementSafe === 'function');
    if (adapterEnforced || v3Enforced) {
      let safeEl = null;
      if (adapterEnforced) {
        try {
          safeEl = hostCapability.createStyleElementSafe(strCss);
        } catch (_err) {
          safeEl = null;
        }
      } else {
        try {
          safeEl = v3Ctx.ui.createStyleElementSafe(strCss);
        } catch (_err) {
          safeEl = null;
        }
      }
      if (safeEl && typeof safeEl === 'object') {
        return safeEl;
      }
      // Fail-closed: when the host provides createStyleElementSafe and rejects CSS (e.g. ERR_UNSAFE_CSS_CONSTRUCT),
      // NEVER fall back to injecting unvalidated raw CSS text into a raw <style> element.
      const emptyStyleEl = targetDoc.createElement('style');
      emptyStyleEl.textContent = '';
      return emptyStyleEl;
    }
    const el = targetDoc.createElement('style');
    el.textContent = strCss;
    return el;
  }

  function redactUiText(raw) {
    return redactSensitiveText(raw, securityFacade.available ? securityFacade.redactText : null);
  }

  function getToggleEngineCommandLabel() {
    try {
      const cfg = translator.getConfigSnapshot();
      const targetName =
        cfg && (cfg.provider === BUILTIN_PROVIDER_ID.LOCAL_LLM || cfg.provider === BUILTIN_PROVIDER_ID.CLOUD_API) ? '구글 번역' : '로컬 LLM';
      return `번역 엔진 전환 (→ ${targetName})`;
    } catch (_err) {
      return '번역 엔진 전환 (구글 ↔ 로컬 LLM)';
    }
  }

  let started = false;
  let disposed = false;
  let v3StatusItemHandle = null;
  let v3ToggleCommandHandle = null;
  let shiftKeyDown = false;
  let lastPointerShift = false;
  let saveInProgress = false;
  let syncActiveCardActionButtons = null;
  let unsubStatus = null;

  let activePortal = null;
  let modalOpenerEl = null;
  let activeModalHandles = null;
  let activeCardCleanups = [];
  const cleanupListeners = [];
  const hostRegistrations = [];
  const hostRegistrationErrors = [];

  function recordHostRegistrationError(area, err) {
    const code = sanitizeUiErrorCode(err, 'ERR_HOST_REGISTRATION_FAILED', securityFacade);
    hostRegistrationErrors.push(Object.freeze({ area, code }));
  }

  function cleanupActiveCard() {
    while (activeCardCleanups.length > 0) {
      const fn = activeCardCleanups.pop();
      try {
        if (typeof fn === 'function') fn();
      } catch (_err) {
        // Best-effort card cleanup so remaining listeners/subscriptions still run.
      }
    }
  }

  function addTrackedListener(target, type, fn, opts) {
    if (!target || typeof target.addEventListener !== 'function') return;
    if (hostLifecycle && typeof hostLifecycle.addManagedListener === 'function') {
      try {
        const unsub = hostLifecycle.addManagedListener(target, type, fn, opts);
        if (typeof unsub === 'function') {
          cleanupListeners.push(unsub);
          return;
        }
      } catch (_err) {
        // Fall back to direct DOM listener registration when host helper rejects.
      }
    }
    target.addEventListener(type, fn, opts);
    cleanupListeners.push(() => {
      try {
        if (typeof target.removeEventListener === 'function') {
          target.removeEventListener(type, fn, opts);
        }
      } catch (_err) {
        // Best-effort DOM listener detach during teardown.
      }
    });
  }

  function handleStatusClick(evOrCtx, maybeEv) {
    if (disposed) return;
    const shiftPressed = Boolean(
      (maybeEv && maybeEv.shiftKey) || (evOrCtx && evOrCtx.shiftKey) || shiftKeyDown || lastPointerShift
    );
    lastPointerShift = false;
    if (shiftPressed) {
      void toggleEngineQuick();
    } else {
      toggleModal();
    }
  }

  function syncStatusbarButton() {
    if (disposed) return false;
    if (!v3Ctx || !v3Ctx.ui || typeof v3Ctx.ui.registerStatusItem !== 'function') {
      return false;
    }
    const meta = computeStatusbarMeta(translator.getStatus());
    try {
      if (v3StatusItemHandle && typeof v3StatusItemHandle.update === 'function') {
        v3StatusItemHandle.update({
          label: meta.label,
          getLabel: () => computeStatusbarMeta(translator.getStatus()).label,
          tooltip: meta.title,
          priority: meta.order,
        });
      } else {
        v3StatusItemHandle = v3Ctx.ui.registerStatusItem({
          id: STATUSBAR_ADDON_ID,
          label: meta.label,
          getLabel: () => computeStatusbarMeta(translator.getStatus()).label,
          surfaces: [HOST_SURFACE.DESKTOP, HOST_SURFACE.REMOTE_WEB],
          tooltip: meta.title,
          align: 'right',
          priority: meta.order,
          onClick: (evOrCtx, maybeEv) => handleStatusClick(evOrCtx, maybeEv),
        });
      }
      return true;
    } catch (err) {
      recordHostRegistrationError('registerStatusItem', err);
      return false;
    }
  }

  async function toggleEngineQuick() {
    if (disposed || saveInProgress) return null;
    saveInProgress = true;
    if (typeof syncActiveCardActionButtons === 'function') {
      syncActiveCardActionButtons();
    }
    try {
      const cfg = translator.getConfigSnapshot();
      const nextProvider = cfg.provider === BUILTIN_PROVIDER_ID.LOCAL_LLM || cfg.provider === BUILTIN_PROVIDER_ID.CLOUD_API ? BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE : BUILTIN_PROVIDER_ID.LOCAL_LLM;
      const patch = {
        enabled: true,
        provider: nextProvider,
      };
      if (!cfg.translateStaticUi && !cfg.translateThinking) {
        patch.translateStaticUi = true;
      }
      const res = await translator.saveSettings(patch);
      if (!res || res.ok !== true) {
        const errMsg = formatErrorMessage(res, securityFacade);
        uiFeedback.showToast({ message: errMsg, variant: UI_TOAST_VARIANT.ERROR });
        openModal({ initialError: errMsg });
      } else {
        uiFeedback.showToast({
          message: nextProvider === BUILTIN_PROVIDER_ID.LOCAL_LLM ? '번역 엔진 전환: 로컬 LLM' : '번역 엔진 전환: 구글 번역',
          variant: UI_TOAST_VARIANT.INFO,
          durationMs: 2200,
        });
      }
      return res;
    } finally {
      saveInProgress = false;
      if (typeof syncActiveCardActionButtons === 'function') {
        syncActiveCardActionButtons();
      }
    }
  }

  function createFallbackPortal(onClose) {
    const dlg = targetDoc.createElement('dialog');
    dlg.setAttribute('data-addon-host-modal-dialog', '1');
    dlg.setAttribute('data-addon-host-owner', 'ko-thought-translator');
    dlg.setAttribute('data-addon-host-slot', QUICK_SETTINGS_MODAL_SLOT_ID);
    const dialogTitleId = 'ko-qs-modal-title';
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', dialogTitleId);
    dlg.setAttribute('translate', 'no');
    dlg.setAttribute('data-addon-host-no-translate', 'true');

    const srTitle = targetDoc.createElement('span');
    srTitle.id = dialogTitleId;
    srTitle.textContent = '한국어 번역 설정';
    if (srTitle.style) {
      srTitle.style.position = 'absolute';
      srTitle.style.width = '1px';
      srTitle.style.height = '1px';
      srTitle.style.padding = '0';
      srTitle.style.margin = '-1px';
      srTitle.style.overflow = 'hidden';
      srTitle.style.clipPath = 'inset(50%)';
      srTitle.style.whiteSpace = 'nowrap';
      srTitle.style.border = '0';
    }
    dlg.appendChild(srTitle);

    let bodyEl;
    const shadowHost = targetDoc.createElement('div');
    shadowHost.className = 'addon-host-modal-shadow-host';
    dlg.appendChild(shadowHost);
    if (typeof shadowHost.attachShadow === 'function') {
      const sr = shadowHost.attachShadow({ mode: 'open' });
      const inner = targetDoc.createElement('div');
      inner.className = 'addon-host-slot-root';
      sr.appendChild(inner);
      bodyEl = inner;
    } else {
      bodyEl = shadowHost;
    }

    const hostBody = targetDoc.body || targetDoc.documentElement;
    hostBody.appendChild(dlg);
    if (typeof dlg.showModal === 'function') {
      try {
        dlg.showModal();
      } catch (_err) {
        // Fallback dialog still mounts inline if showModal is unsupported by the test DOM.
      }
    }

    let closed = false;
    const FOCUSABLE_SELECTOR =
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
    const getFocusableInModal = () => {
      if (!bodyEl || typeof bodyEl.querySelectorAll !== 'function') return [];
      return Array.from(bodyEl.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
        if (!el || el.hidden) return false;
        if (typeof el.closest === 'function' && el.closest('[hidden]')) return false;
        return typeof el.focus === 'function';
      });
    };
    const trapTabFocus = (ev) => {
      const items = getFocusableInModal();
      if (items.length === 0) return;
      const rootNode = typeof bodyEl.getRootNode === 'function' ? bodyEl.getRootNode() : null;
      const activeEl =
        (rootNode && rootNode.activeElement) || (targetDoc && targetDoc.activeElement) || null;
      const idx = items.indexOf(activeEl);
      const first = items[0];
      const last = items[items.length - 1];
      if (ev.shiftKey) {
        if (idx <= 0) {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          last.focus();
        }
      } else if (idx === -1 || idx >= items.length - 1) {
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        first.focus();
      }
    };
    const onKeyDown = (ev) => {
      if (!ev) return;
      if (ev.key === 'Tab') {
        trapTabFocus(ev);
        return;
      }
      if (ev.key !== 'Escape' || ev.isComposing || ev.keyCode === 229) return;
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      close();
    };
    const onDialogClose = () => {
      close();
    };
    const onDialogCancel = (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      close();
    };
    if (typeof dlg.addEventListener === 'function') {
      dlg.addEventListener('close', onDialogClose);
      dlg.addEventListener('cancel', onDialogCancel);
    }
    if (typeof targetWin.addEventListener === 'function') {
      targetWin.addEventListener('keydown', onKeyDown, true);
    }

    function close() {
      if (closed) return;
      closed = true;
      if (typeof dlg.removeEventListener === 'function') {
        try {
          dlg.removeEventListener('close', onDialogClose);
          dlg.removeEventListener('cancel', onDialogCancel);
        } catch (_err) {
          // Best-effort dialog listener detach during close.
        }
      }
      if (typeof targetWin.removeEventListener === 'function') {
        try {
          targetWin.removeEventListener('keydown', onKeyDown, true);
        } catch (_err) {
          // Best-effort keydown listener detach during close.
        }
      }
      if (typeof dlg.close === 'function' && dlg.open) {
        try {
          dlg.close();
        } catch (_err) {
          // Best-effort native dialog close during teardown.
        }
      }
      if (dlg.parentNode && typeof dlg.parentNode.removeChild === 'function') {
        try {
          dlg.parentNode.removeChild(dlg);
        } catch (_err) {
          // Best-effort DOM removal if dialog was already detached.
        }
      }
      if (typeof onClose === 'function') {
        try {
          onClose();
        } catch (_err) {
          // Isolate caller onClose callback failure during portal close.
        }
      }
    }

    return Object.freeze({
      id: 'fallback-quick-settings-modal',
      element: dlg,
      bodyEl,
      close,
    });
  }

  function updateModalLiveHeader(status) {
    if (!activeModalHandles) return;
    const { badgeEl, cacheLabelEl } = activeModalHandles;
    if (badgeEl) {
      if (status.lastError && !status.enabled) {
        badgeEl.textContent = '설정 오류';
        badgeEl.setAttribute('data-state', UI_DATA_STATE.ERROR);
      } else if (!status.enabled) {
        badgeEl.textContent = '꺼짐';
        badgeEl.setAttribute('data-state', UI_DATA_STATE.OFF);
      } else if (!isTranslationActiveStatus(status)) {
        badgeEl.textContent = '번역 꺼짐';
        badgeEl.setAttribute('data-state', UI_DATA_STATE.OFF);
      } else if (status.provider === BUILTIN_PROVIDER_ID.LOCAL_LLM) {
        badgeEl.textContent = '활성 · 로컬 LLM';
        badgeEl.setAttribute('data-state', UI_DATA_STATE.ON);
      } else if (status.provider === BUILTIN_PROVIDER_ID.CLOUD_API) {
        badgeEl.textContent = '활성 · 외부 API';
        badgeEl.setAttribute('data-state', UI_DATA_STATE.ON);
      } else if (status.provider === BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE) {
        badgeEl.textContent = '활성 · 구글 번역';
        badgeEl.setAttribute('data-state', UI_DATA_STATE.ON);
      } else {
        badgeEl.textContent = `활성 · ${status.provider || '커스텀'}`;
        badgeEl.setAttribute('data-state', UI_DATA_STATE.ON);
      }
    }
    if (cacheLabelEl) {
      cacheLabelEl.textContent = `번역 캐시: ${Number(status.cacheSize) || 0}건`;
    }
  }

  function restoreModalOpenerFocus() {
    const opener = modalOpenerEl;
    modalOpenerEl = null;
    if (opener && opener.isConnected !== false && typeof opener.focus === 'function') {
      try {
        opener.focus();
      } catch (_err) {
        // Opener may be detached or non-focusable after close.
      }
    }
  }

  function closeModal() {
    cleanupActiveCard();
    if (!activePortal) return false;
    const p = activePortal;
    activePortal = null;
    activeModalHandles = null;
    try {
      p.close();
    } catch (_err) {
      // Best-effort portal teardown; still restore focus below.
    }
    restoreModalOpenerFocus();
    return true;
  }

  function createSlideSwitchControl(testId, checked) {
    const wrap = targetDoc.createElement('span');
    wrap.className = 'ko-qs-switch';
    const input = targetDoc.createElement('input');
    input.type = 'checkbox';
    input.className = 'ko-qs-switch-input';
    input.setAttribute('role', 'switch');
    input.setAttribute('data-testid', testId);
    input.checked = Boolean(checked);
    input.setAttribute('aria-checked', input.checked ? 'true' : 'false');
    input.addEventListener('change', () => {
      input.setAttribute('aria-checked', input.checked ? 'true' : 'false');
    });

    const track = targetDoc.createElement('span');
    track.className = 'ko-qs-switch-track';
    track.setAttribute('aria-hidden', 'true');
    const thumb = targetDoc.createElement('span');
    thumb.className = 'ko-qs-switch-thumb';
    track.appendChild(thumb);

    wrap.appendChild(input);
    wrap.appendChild(track);
    return { wrap, input };
  }

  function mountSettingsCard(mountRoot, { embedded = false, onClose = () => closeModal(), initialError = null } = {}) {
    cleanupActiveCard();
    let cardClosed = false;
    activeCardCleanups.push(() => {
      cardClosed = true;
    });
    let tokenStyleEl = null;
    const styleEl = createSafeStyleElement(MODAL_CSS);
    mountRoot.appendChild(styleEl);

    const cfg = translator.getConfigSnapshot();
    const status = translator.getStatus();
    let selectedProvider = cfg.provider || DEFAULT_PROVIDER_ID;
    let importing = false;
    let recovering = false;
    let clearingCache = false;
    const layoutMode = resolveLayoutMode(hostCapability, v3Ctx);

    const card = targetDoc.createElement('div');
    card.className = 'ko-qs-card';
    card.setAttribute('data-testid', 'ko-qs-card');
    card.setAttribute('data-layout', layoutMode);
    if (embedded) {
      card.setAttribute('data-embedded', 'true');
    }

    function applyThemeToCard(mode, tokenCss = null) {
      const safeMode = mode === UI_THEME.LIGHT ? UI_THEME.LIGHT : UI_THEME.DARK;
      card.setAttribute('data-theme', safeMode);
      if (mountRoot && mountRoot.style && typeof mountRoot.style.setProperty === 'function') {
        try {
          mountRoot.style.setProperty('--ko-qs-color-scheme', safeMode);
        } catch (_err) {
          // Host style proxy may forbid custom property writes on read-only shadow roots.
        }
      }
      const nextTokenCss = typeof tokenCss === 'string' ? tokenCss : themeFacade.getTokenCss();
      const safeTokenCss = typeof nextTokenCss === 'string' ? nextTokenCss : '';
      const nextTokenStyleEl = createSafeStyleElement(safeTokenCss);
      nextTokenStyleEl.setAttribute('data-ko-theme-tokens', '1');
      if (tokenStyleEl && tokenStyleEl.parentNode === mountRoot && typeof mountRoot.replaceChild === 'function') {
        mountRoot.replaceChild(nextTokenStyleEl, tokenStyleEl);
      } else if (typeof mountRoot.insertBefore === 'function' && styleEl && styleEl.parentNode === mountRoot) {
        mountRoot.insertBefore(nextTokenStyleEl, styleEl);
      } else {
        mountRoot.appendChild(nextTokenStyleEl);
      }
      tokenStyleEl = nextTokenStyleEl;
    }
    applyThemeToCard(themeFacade.getMode(), themeFacade.getTokenCss());
    if (themeFacade.available) {
      const unsubTheme = themeFacade.onDidChange((snap) => {
        if (disposed) return;
        applyThemeToCard(snap && snap.mode === UI_THEME.LIGHT ? UI_THEME.LIGHT : UI_THEME.DARK, themeFacade.getTokenCss());
      });
      if (typeof unsubTheme === 'function') {
        activeCardCleanups.push(unsubTheme);
      }
    }

    const badgeEl = targetDoc.createElement('span');
    badgeEl.className = 'ko-qs-badge';
    badgeEl.setAttribute('data-testid', 'ko-qs-status-badge');

    let closeBtn = null;
    if (!embedded) {
      const header = targetDoc.createElement('div');
      header.className = 'ko-qs-header';
      const titleWrap = targetDoc.createElement('div');
      titleWrap.className = 'ko-qs-title-wrap';
      const titleEl = targetDoc.createElement('h2');
      titleEl.className = 'ko-qs-title';
      titleEl.textContent = '한국어 번역 설정';
      titleWrap.appendChild(titleEl);
      titleWrap.appendChild(badgeEl);

      closeBtn = targetDoc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ko-qs-close';
      closeBtn.setAttribute('aria-label', '닫기');
      closeBtn.setAttribute('data-testid', 'ko-qs-close');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', () => onClose());
      header.appendChild(titleWrap);
      header.appendChild(closeBtn);
      card.appendChild(header);
    }

    // Body
    const body = targetDoc.createElement('div');
    body.className = 'ko-qs-body';

    if (embedded) {
      const statusRow = targetDoc.createElement('div');
      statusRow.className = 'ko-qs-inline-status';
      const metaLabel = targetDoc.createElement('span');
      metaLabel.className = 'ko-qs-inline-meta';
      metaLabel.textContent = '현재 상태';
      statusRow.appendChild(metaLabel);
      statusRow.appendChild(badgeEl);
      body.appendChild(statusRow);
    }

    // Corrupted/Missing Banner
    const banner = targetDoc.createElement('div');
    banner.className = 'ko-qs-banner';
    banner.setAttribute('data-testid', 'ko-qs-corrupt-banner');
    banner.hidden = !cfg.failClosed;
    const bannerText = targetDoc.createElement('span');
    bannerText.textContent = cfg.settingsMissing
      ? '설정 파일이 없어 안전 차단 상태입니다. 저장하면 기본 설정으로 복구됩니다.'
      : `설정 오류(${sanitizeUiErrorCode(cfg.lastError, 'SETTINGS_FILE_CORRUPTED', securityFacade)})로 안전 차단 상태입니다.`;
    const recoverBtn = targetDoc.createElement('button');
    recoverBtn.type = 'button';
    recoverBtn.className = 'ko-qs-btn ko-qs-btn-danger';
    recoverBtn.setAttribute('data-testid', 'ko-qs-recover');
    recoverBtn.textContent = '기본값 복구';
    banner.appendChild(bannerText);
    banner.appendChild(recoverBtn);
    body.appendChild(banner);

    // Remote Host Bridge Status Bar (`ctx.env.getRemoteBridgeState` / `onRemoteBridgeChange` + `ctx.ui.openHostBridgeDialog`)
    const bridgeBar = targetDoc.createElement('div');
    bridgeBar.className = 'ko-qs-bridge-bar';
    bridgeBar.setAttribute('data-testid', 'ko-qs-bridge-bar');
    bridgeBar.hidden = true;
    const bridgeStatusEl = targetDoc.createElement('span');
    bridgeStatusEl.className = 'ko-qs-bridge-status';
    bridgeStatusEl.setAttribute('role', 'status');
    bridgeStatusEl.setAttribute('aria-live', 'polite');
    bridgeStatusEl.setAttribute('data-testid', 'ko-qs-bridge-status');
    const bridgeConnectBtn = targetDoc.createElement('button');
    bridgeConnectBtn.type = 'button';
    bridgeConnectBtn.className = 'ko-qs-btn';
    bridgeConnectBtn.setAttribute('data-testid', 'ko-qs-bridge-connect');
    bridgeConnectBtn.textContent = '브리지 연결';
    bridgeConnectBtn.hidden = true;
    bridgeBar.appendChild(bridgeStatusEl);
    bridgeBar.appendChild(bridgeConnectBtn);
    body.appendChild(bridgeBar);

    const isRemoteSurface =
      (hostCapability && hostCapability.surface === HOST_SURFACE.REMOTE_WEB) ||
      (v3Ctx && v3Ctx.env && v3Ctx.env.surface === HOST_SURFACE.REMOTE_WEB);
    function renderRemoteBridgeState(bridgeState) {
      if (!bridgeState || (!bridgeState.available && !isRemoteSurface)) {
        bridgeBar.hidden = true;
        return;
      }
      bridgeBar.hidden = false;
      if (bridgeState.connected) {
        bridgeStatusEl.textContent = '원격 호스트 브리지 연결됨 · 로컬 LLM·시크릿 연동 활성';
        bridgeStatusEl.setAttribute('data-state', UI_DATA_STATE.CONNECTED);
        bridgeConnectBtn.hidden = true;
      } else {
        bridgeStatusEl.textContent = '원격 호스트 브리지 미연결 · 로컬 LLM/시크릿 사용 시 연결 필요';
        bridgeStatusEl.setAttribute('data-state', UI_DATA_STATE.DISCONNECTED);
        bridgeConnectBtn.hidden = !remoteBridgeFacade.canOpenDialog;
      }
    }
    if (remoteBridgeFacade.available) {
      renderRemoteBridgeState(remoteBridgeFacade.getState());
      const unsubBridge = remoteBridgeFacade.onChange((nextState) => {
        if (disposed || cardClosed) return;
        renderRemoteBridgeState(nextState);
      });
      if (typeof unsubBridge === 'function') {
        activeCardCleanups.push(unsubBridge);
      }
    }
    bridgeConnectBtn.addEventListener('click', () => {
      const res = remoteBridgeFacade.openDialog();
      if (!res || res.ok !== true) {
        const dialogCode = sanitizeUiErrorCode(res, 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE', securityFacade);
        const msg = `호스트 브리지 창을 열지 못했습니다 (${dialogCode})`;
        setFeedback(msg, UI_FEEDBACK_KIND.ERR);
        uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
      }
    });

    // Engine selector
    const engineWrap = targetDoc.createElement('div');
    const engineLabel = targetDoc.createElement('div');
    engineLabel.className = 'ko-qs-section-label';
    engineLabel.textContent = '번역 엔진';
    const engineGrid = targetDoc.createElement('div');
    engineGrid.className = 'ko-qs-engine-grid';
    engineGrid.setAttribute('role', 'radiogroup');
    engineGrid.setAttribute('aria-label', '번역 엔진 선택');

    const engineOptions = [
      { id: BUILTIN_PROVIDER_ID.GOOGLE_TRANSLATE, name: '구글 번역', desc: '빠른 응답 · 별도 서버 불필요' },
      { id: BUILTIN_PROVIDER_ID.LOCAL_LLM, name: '로컬 LLM', desc: 'Ollama / OpenAI 호환 로컬 모델' },
      { id: BUILTIN_PROVIDER_ID.CLOUD_API, name: '외부 API', desc: 'OpenAI · Claude · Gemini' },
    ];
    for (const cp of cfg.customProviders || []) {
      const normCpId = cp && typeof cp.id === 'string' ? cp.id.trim().toLowerCase() : '';
      if (
        normCpId &&
        !BUILTIN_PROVIDER_IDS.includes(normCpId) &&
        !hasOwn(PROVIDER_ALIAS_MAP, normCpId)
      ) {
        engineOptions.push({ id: normCpId, name: cp.label || normCpId, desc: '사용자 지정 HTTP 번역기' });
      }
    }

    const engineButtons = new Map();
    const llmBox = targetDoc.createElement('div');
    const cloudBox = targetDoc.createElement('div');

    function syncSelectedEngineUi() {
      for (const [id, btn] of engineButtons.entries()) {
        const isSelected = id === selectedProvider;
        btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');
        btn.tabIndex = isSelected ? 0 : -1;
      }
      llmBox.hidden = selectedProvider !== BUILTIN_PROVIDER_ID.LOCAL_LLM;
      cloudBox.hidden = selectedProvider !== BUILTIN_PROVIDER_ID.CLOUD_API;
    }

    function selectEngineByIndex(idx) {
      if (!engineOptions.length) return;
      const wrapped = ((idx % engineOptions.length) + engineOptions.length) % engineOptions.length;
      const nextOpt = engineOptions[wrapped];
      selectedProvider = nextOpt.id;
      syncSelectedEngineUi();
      const nextBtn = engineButtons.get(nextOpt.id);
      if (nextBtn && typeof nextBtn.focus === 'function') {
        try {
          nextBtn.focus();
        } catch (_err) {
          // Ignore focus failures in non-interactive DOM environments.
        }
      }
      if (nextOpt.id === BUILTIN_PROVIDER_ID.CLOUD_API) {
        void refreshCloudKeyStatus({ autoLoadModels: true });
      }
    }

    for (const opt of engineOptions) {
      const btn = targetDoc.createElement('button');
      btn.type = 'button';
      btn.className = 'ko-qs-engine-btn';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('data-testid', `ko-qs-engine-${opt.id}`);
      const nameSpan = targetDoc.createElement('span');
      nameSpan.className = 'ko-qs-engine-name';
      nameSpan.textContent = opt.name;
      const descSpan = targetDoc.createElement('span');
      descSpan.className = 'ko-qs-engine-desc';
      descSpan.textContent = opt.desc;
      btn.appendChild(nameSpan);
      btn.appendChild(descSpan);
      const optIdx = engineButtons.size;
      btn.addEventListener('click', () => {
        selectedProvider = opt.id;
        syncSelectedEngineUi();
        if (opt.id === BUILTIN_PROVIDER_ID.CLOUD_API) {
          void refreshCloudKeyStatus({ autoLoadModels: true });
        }
      });
      btn.addEventListener('keydown', (ev) => {
        if (!ev) return;
        let nextIdx;
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') nextIdx = optIdx + 1;
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') nextIdx = optIdx - 1;
        else if (ev.key === 'Home') nextIdx = 0;
        else if (ev.key === 'End') nextIdx = engineOptions.length - 1;
        else return;
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        selectEngineByIndex(nextIdx);
      });
      engineButtons.set(opt.id, btn);
      engineGrid.appendChild(btn);
    }

    const engineHint = targetDoc.createElement('p');
    engineHint.className = 'ko-qs-hint';
    engineHint.textContent = '팁: 하단 상태바 버튼을 Shift+클릭하면 구글 번역 ↔ 로컬 LLM을 즉시 전환합니다.';
    engineWrap.appendChild(engineLabel);
    engineWrap.appendChild(engineGrid);
    engineWrap.appendChild(engineHint);
    body.appendChild(engineWrap);

    // Local LLM Config Box
    llmBox.className = 'ko-qs-llm-box';
    llmBox.setAttribute('data-testid', 'ko-qs-llm-section');
    const llmCfg = { ...DEFAULT_LLM_CONFIG, ...(cfg.llmConfig || {}) };

    const llmHeader = targetDoc.createElement('div');
    llmHeader.className = 'ko-qs-section-label';
    llmHeader.textContent = '로컬 LLM 연결 설정';
    llmBox.appendChild(llmHeader);

    const llmRow1 = targetDoc.createElement('div');
    llmRow1.className = 'ko-qs-grid-2';

    const formatField = targetDoc.createElement('div');
    formatField.className = 'ko-qs-field';
    const formatLbl = targetDoc.createElement('label');
    formatLbl.textContent = 'API 형식';
    formatLbl.htmlFor = 'ko-qs-llm-format-input';
    const formatSelect = targetDoc.createElement('select');
    formatSelect.id = 'ko-qs-llm-format-input';
    formatSelect.className = 'ko-qs-select';
    formatSelect.setAttribute('data-testid', 'ko-qs-llm-format');
    for (const [val, text] of [
      [LOCAL_LLM_FORMAT.OLLAMA, 'Ollama (/api/chat)'],
      [LOCAL_LLM_FORMAT.OPENAI, 'OpenAI 호환 (/v1/chat/completions)'],
    ]) {
      const o = targetDoc.createElement('option');
      o.value = val;
      o.textContent = text;
      formatSelect.appendChild(o);
    }
    formatSelect.value = llmCfg.apiFormat === LOCAL_LLM_FORMAT.OPENAI || llmCfg.apiFormat === LOCAL_LLM_FORMAT_ALIAS.OPENAI_COMPAT ? LOCAL_LLM_FORMAT.OPENAI : LOCAL_LLM_FORMAT.OLLAMA;
    formatField.appendChild(formatLbl);
    formatField.appendChild(formatSelect);

    const modelField = targetDoc.createElement('div');
    modelField.className = 'ko-qs-field';
    const modelLbl = targetDoc.createElement('label');
    modelLbl.textContent = '모델명';
    modelLbl.htmlFor = 'ko-qs-llm-model-input';
    const modelInput = targetDoc.createElement('input');
    modelInput.id = 'ko-qs-llm-model-input';
    modelInput.type = 'text';
    modelInput.className = 'ko-qs-input';
    modelInput.setAttribute('spellcheck', 'false');
    modelInput.setAttribute('data-testid', 'ko-qs-llm-model');
    modelInput.value = String(llmCfg.model || 'gemma3:4b');
    modelInput.placeholder = 'gemma3:4b';
    modelField.appendChild(modelLbl);
    modelField.appendChild(modelInput);

    llmRow1.appendChild(formatField);
    llmRow1.appendChild(modelField);
    llmBox.appendChild(llmRow1);

    const llmRow2 = targetDoc.createElement('div');
    llmRow2.className = 'ko-qs-grid-2';

    const urlField = targetDoc.createElement('div');
    urlField.className = 'ko-qs-field';
    const urlLbl = targetDoc.createElement('label');
    urlLbl.textContent = '서버 주소 (기본: 127.0.0.1)';
    urlLbl.htmlFor = 'ko-qs-llm-url-input';
    const urlInput = targetDoc.createElement('input');
    urlInput.id = 'ko-qs-llm-url-input';
    urlInput.type = 'text';
    urlInput.className = 'ko-qs-input';
    urlInput.setAttribute('spellcheck', 'false');
    urlInput.setAttribute('data-testid', 'ko-qs-llm-url');
    urlInput.value = String(llmCfg.baseUrl || 'http://127.0.0.1:11434');
    urlInput.placeholder = 'http://127.0.0.1:11434';
    urlField.appendChild(urlLbl);
    urlField.appendChild(urlInput);

    const timeoutField = targetDoc.createElement('div');
    timeoutField.className = 'ko-qs-field';
    const timeoutLbl = targetDoc.createElement('label');
    timeoutLbl.textContent = '타임아웃 (ms)';
    timeoutLbl.htmlFor = 'ko-qs-llm-timeout-input';
    const timeoutInput = targetDoc.createElement('input');
    timeoutInput.id = 'ko-qs-llm-timeout-input';
    timeoutInput.type = 'number';
    timeoutInput.min = '1000';
    timeoutInput.max = '120000';
    timeoutInput.step = '1000';
    timeoutInput.className = 'ko-qs-input';
    timeoutInput.setAttribute('data-testid', 'ko-qs-llm-timeout');
    timeoutInput.value = String(Number(llmCfg.timeoutMs) || 15000);
    timeoutField.appendChild(timeoutLbl);
    timeoutField.appendChild(timeoutInput);

    llmRow2.appendChild(urlField);
    llmRow2.appendChild(timeoutField);
    llmBox.appendChild(llmRow2);

    const remoteRow = targetDoc.createElement('label');
    remoteRow.className = 'ko-qs-toggle-row';
    const remoteTxtWrap = targetDoc.createElement('div');
    remoteTxtWrap.className = 'ko-qs-toggle-text';
    const remoteTitle = targetDoc.createElement('span');
    remoteTitle.className = 'ko-qs-toggle-title';
    remoteTitle.textContent = '원격 HTTPS 엔드포인트 허용';
    const remoteSub = targetDoc.createElement('span');
    remoteSub.className = 'ko-qs-toggle-sub';
    remoteSub.textContent = '기본 꺼짐 · 기본적으로 127.0.0.1 / localhost만 허용합니다.';
    remoteTxtWrap.appendChild(remoteTitle);
    remoteTxtWrap.appendChild(remoteSub);
    const { wrap: remoteSwitchWrap, input: remoteChk } = createSlideSwitchControl(
      'ko-qs-llm-remote',
      Boolean(llmCfg.allowRemoteHttps)
    );
    remoteChk.id = 'ko-qs-llm-remote-input';
    remoteRow.htmlFor = 'ko-qs-llm-remote-input';
    remoteRow.appendChild(remoteTxtWrap);
    remoteRow.appendChild(remoteSwitchWrap);
    llmBox.appendChild(remoteRow);

    const testRow = targetDoc.createElement('div');
    testRow.className = 'ko-qs-row-between';
    const testResultEl = targetDoc.createElement('span');
    testResultEl.className = 'ko-qs-test-result';
    testResultEl.setAttribute('data-testid', 'ko-qs-llm-test-result');
    testResultEl.textContent = '로컬 모델 서버 응답을 확인할 수 있습니다.';
    const testBtn = targetDoc.createElement('button');
    testBtn.type = 'button';
    testBtn.className = 'ko-qs-btn';
    testBtn.setAttribute('data-testid', 'ko-qs-llm-test');
    testBtn.textContent = '연결 테스트';
    testRow.appendChild(testResultEl);
    testRow.appendChild(testBtn);
    llmBox.appendChild(testRow);

    body.appendChild(llmBox);

    // External Cloud API Config Box (Extenra v6.0.0+ ctx.secrets + net.fetch secretHeaders)
    cloudBox.className = 'ko-qs-cloud-box';
    cloudBox.setAttribute('data-testid', 'ko-qs-cloud-section');
    const cloudCfg = { ...DEFAULT_CLOUD_API_CONFIG, ...(cfg.cloudApiConfig || {}) };
    const secretsFacade =
      hostCapability && hostCapability.secrets && typeof hostCapability.secrets === 'object'
        ? hostCapability.secrets
        : v3Ctx && v3Ctx.secrets
          ? {
              available: true,
              getPersistenceMode: () =>
                typeof v3Ctx.secrets.getPersistenceMode === 'function'
                  ? v3Ctx.secrets.getPersistenceMode()
                  : SECRETS_PERSISTENCE_MODE.OS_ENCRYPTED,
              set: (k, v) => Promise.resolve(v3Ctx.secrets.set(k, v)),
              has: (k) => Promise.resolve(v3Ctx.secrets.has(k)),
              delete: (k) => Promise.resolve(v3Ctx.secrets.delete(k)),
              onDidChange: (cb) =>
                typeof v3Ctx.secrets.onDidChange === 'function' && typeof cb === 'function'
                  ? v3Ctx.secrets.onDidChange(cb)
                  : () => {},
            }
          : {
              available: false,
              getPersistenceMode: () => SECRETS_PERSISTENCE_MODE.NONE,
              set: async () => ({ ok: false, reason: 'ERR_SECRETS_UNAVAILABLE' }),
              has: async () => false,
              delete: async () => false,
              onDidChange: () => () => {},
            };

    const cloudHeader = targetDoc.createElement('div');
    cloudHeader.className = 'ko-qs-section-label';
    cloudHeader.textContent = '외부 API 연결 설정 (Extenra 암호화 시크릿)';
    cloudBox.appendChild(cloudHeader);

    const cloudRow1 = targetDoc.createElement('div');
    cloudRow1.className = 'ko-qs-grid-2';

    const presetField = targetDoc.createElement('div');
    presetField.className = 'ko-qs-field';
    const presetLbl = targetDoc.createElement('label');
    presetLbl.textContent = 'API 제공자';
    presetLbl.htmlFor = 'ko-qs-cloud-preset-input';
    const presetSelect = targetDoc.createElement('select');
    presetSelect.id = 'ko-qs-cloud-preset-input';
    presetSelect.className = 'ko-qs-select';
    presetSelect.setAttribute('data-testid', 'ko-qs-cloud-preset');
    for (const key of Object.keys(CLOUD_API_PRESETS)) {
      const pDef = CLOUD_API_PRESETS[key];
      const o = targetDoc.createElement('option');
      o.value = pDef.id;
      o.textContent = pDef.label;
      presetSelect.appendChild(o);
    }
    const initPreset = getCloudPreset(cloudCfg.preset);
    presetSelect.value = initPreset.id;
    presetField.appendChild(presetLbl);
    presetField.appendChild(presetSelect);

    const cloudModelField = targetDoc.createElement('div');
    cloudModelField.className = 'ko-qs-field';
    const cloudModelLbl = targetDoc.createElement('label');
    cloudModelLbl.textContent = '모델';
    cloudModelLbl.htmlFor = 'ko-qs-cloud-model-select-input';
    const cloudModelRow = targetDoc.createElement('div');
    cloudModelRow.className = 'ko-qs-model-row';
    const cloudModelSelect = targetDoc.createElement('select');
    cloudModelSelect.className = 'ko-qs-select';
    cloudModelSelect.setAttribute('aria-label', '외부 API 모델 선택');
    cloudModelSelect.id = 'ko-qs-cloud-model-select-input';
    cloudModelSelect.setAttribute('data-testid', 'ko-qs-cloud-model-select');
    const cloudModelRefreshBtn = targetDoc.createElement('button');
    cloudModelRefreshBtn.type = 'button';
    cloudModelRefreshBtn.className = 'ko-qs-btn';
    cloudModelRefreshBtn.setAttribute('data-testid', 'ko-qs-cloud-models-refresh');
    cloudModelRefreshBtn.setAttribute('title', '선택한 API 제공자에서 사용 가능한 모델 목록을 불러옵니다');
    cloudModelRefreshBtn.textContent = '불러오기';
    cloudModelRefreshBtn.disabled = !secretsFacade.available;
    cloudModelRow.appendChild(cloudModelSelect);
    cloudModelRow.appendChild(cloudModelRefreshBtn);

    const cloudModelInput = targetDoc.createElement('input');
    cloudModelInput.type = 'text';
    cloudModelInput.className = 'ko-qs-input ko-qs-model-custom';
    cloudModelInput.setAttribute('spellcheck', 'false');
    cloudModelInput.id = 'ko-qs-cloud-model-input';
    cloudModelInput.setAttribute('aria-label', '외부 API 모델 ID 직접 입력');
    cloudModelInput.setAttribute('data-testid', 'ko-qs-cloud-model');
    cloudModelInput.value = String(cloudCfg.model || '').trim();
    cloudModelInput.placeholder = '모델 ID 직접 입력 (예: API [불러오기] 결과)';
    cloudModelInput.hidden = true;

    cloudModelField.appendChild(cloudModelLbl);
    cloudModelField.appendChild(cloudModelRow);
    cloudModelField.appendChild(cloudModelInput);

    const CLOUD_CUSTOM_MODEL_VALUE = '__custom__';
    const MAX_FETCHED_MODELS_CACHE = 24;
    const fetchedModelsCache = new Map();
    const savedPresetId = initPreset.id;
    const savedPresetModel = String(cloudCfg.model || '').trim();
    let modelFetchSeq = 0;
    let llmTestSeq = 0;
    let cloudTestSeq = 0;
    let deleteSeq = 0;
    let activeModelFetchAbort = null;
    let activeCloudTestAbort = null;

    function makeModelCacheKey(presetId, baseUrl) {
      return `${presetId}|${stripTrailingSlashes(String(baseUrl || '').trim())}`;
    }

    function getCachedModelsLru(key) {
      if (!fetchedModelsCache.has(key)) return null;
      const val = fetchedModelsCache.get(key);
      fetchedModelsCache.delete(key);
      fetchedModelsCache.set(key, val);
      return val;
    }

    function setCachedModelsLru(key, models) {
      if (fetchedModelsCache.has(key)) {
        fetchedModelsCache.delete(key);
      } else if (fetchedModelsCache.size >= MAX_FETCHED_MODELS_CACHE) {
        const oldestKey = fetchedModelsCache.keys().next().value;
        if (oldestKey !== undefined) fetchedModelsCache.delete(oldestKey);
      }
      fetchedModelsCache.set(key, models);
    }

    activeCardCleanups.push(() => {
      modelFetchSeq += 1;
      cloudTestSeq += 1;
      deleteSeq += 1;
      if (activeModelFetchAbort) {
        activeModelFetchAbort.abort();
        activeModelFetchAbort = null;
      }
      if (activeCloudTestAbort) {
        activeCloudTestAbort.abort();
        activeCloudTestAbort = null;
      }
    });

    function populateCloudModelSelect(models, desiredModel, { preserveCustomMode = false } = {}) {
      const list = Array.isArray(models) ? models : [];
      const seen = new Set();
      const normalized = [];
      for (const item of list) {
        const id = typeof item === 'string' ? item : item && item.id ? String(item.id) : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        normalized.push({ id, label: typeof item === 'object' && item && item.label ? String(item.label) : id });
      }
      const targetModel = String(desiredModel || '').trim();
      if (targetModel && !preserveCustomMode && !seen.has(targetModel)) {
        normalized.unshift({ id: targetModel, label: targetModel });
        seen.add(targetModel);
      }

      while (cloudModelSelect.firstChild) {
        cloudModelSelect.removeChild(cloudModelSelect.firstChild);
      }
      if (normalized.length === 0) {
        const placeholderOpt = targetDoc.createElement('option');
        placeholderOpt.value = '';
        placeholderOpt.textContent = 'API 키 입력 후 [불러오기]로 조회';
        placeholderOpt.disabled = true;
        cloudModelSelect.appendChild(placeholderOpt);
      } else {
        for (const item of normalized) {
          const opt = targetDoc.createElement('option');
          opt.value = item.id;
          opt.textContent = item.label;
          cloudModelSelect.appendChild(opt);
        }
      }
      const customOpt = targetDoc.createElement('option');
      customOpt.value = CLOUD_CUSTOM_MODEL_VALUE;
      customOpt.textContent = '직접 입력...';
      cloudModelSelect.appendChild(customOpt);

      if (preserveCustomMode) {
        cloudModelSelect.value = CLOUD_CUSTOM_MODEL_VALUE;
        cloudModelInput.hidden = false;
      } else if (normalized.length === 0) {
        cloudModelSelect.value = '';
        cloudModelInput.value = '';
        cloudModelInput.hidden = true;
      } else {
        const activeId = targetModel && seen.has(targetModel) ? targetModel : normalized[0].id;
        cloudModelSelect.value = activeId;
        cloudModelInput.value = activeId;
        cloudModelInput.hidden = true;
      }
    }

    populateCloudModelSelect([], savedPresetModel);

    cloudModelSelect.addEventListener('change', () => {
      if (cloudModelSelect.value === CLOUD_CUSTOM_MODEL_VALUE) {
        cloudModelInput.hidden = false;
        if (typeof cloudModelInput.focus === 'function') {
          try {
            cloudModelInput.focus();
          } catch (_e) {
            // Focus optional in minimal DOM stubs.
          }
        }
      } else if (cloudModelSelect.value) {
        cloudModelInput.value = cloudModelSelect.value;
        cloudModelInput.hidden = true;
      }
    });

    cloudRow1.appendChild(presetField);
    cloudRow1.appendChild(cloudModelField);
    cloudBox.appendChild(cloudRow1);

    const cloudRow2 = targetDoc.createElement('div');
    cloudRow2.className = 'ko-qs-grid-2';

    const cloudUrlField = targetDoc.createElement('div');
    cloudUrlField.className = 'ko-qs-field';
    const cloudUrlLbl = targetDoc.createElement('label');
    cloudUrlLbl.textContent = 'HTTPS API 주소';
    cloudUrlLbl.htmlFor = 'ko-qs-cloud-url-input';
    const cloudUrlInput = targetDoc.createElement('input');
    cloudUrlInput.id = 'ko-qs-cloud-url-input';
    cloudUrlInput.type = 'url';
    cloudUrlInput.className = 'ko-qs-input';
    cloudUrlInput.setAttribute('spellcheck', 'false');
    cloudUrlInput.setAttribute('data-testid', 'ko-qs-cloud-url');
    let initBaseUrl = String(cloudCfg.baseUrl || initPreset.baseUrl);
    try {
      initBaseUrl = validateCloudApiConfig(
        { preset: initPreset.id, baseUrl: initBaseUrl },
        { requireModel: false }
      ).baseUrl;
    } catch (_err) {
      initBaseUrl = initPreset.baseUrl;
    }
    cloudUrlInput.value = initBaseUrl;
    cloudUrlInput.placeholder = initPreset.baseUrl;
    cloudUrlField.appendChild(cloudUrlLbl);
    cloudUrlField.appendChild(cloudUrlInput);

    const cloudTimeoutField = targetDoc.createElement('div');
    cloudTimeoutField.className = 'ko-qs-field';
    const cloudTimeoutLbl = targetDoc.createElement('label');
    cloudTimeoutLbl.textContent = '타임아웃 (ms)';
    cloudTimeoutLbl.htmlFor = 'ko-qs-cloud-timeout-input';
    const cloudTimeoutInput = targetDoc.createElement('input');
    cloudTimeoutInput.id = 'ko-qs-cloud-timeout-input';
    cloudTimeoutInput.type = 'number';
    cloudTimeoutInput.min = '1000';
    cloudTimeoutInput.max = '120000';
    cloudTimeoutInput.step = '1000';
    cloudTimeoutInput.className = 'ko-qs-input';
    cloudTimeoutInput.setAttribute('data-testid', 'ko-qs-cloud-timeout');
    cloudTimeoutInput.value = String(Number(cloudCfg.timeoutMs) || 20000);
    cloudTimeoutField.appendChild(cloudTimeoutLbl);
    cloudTimeoutField.appendChild(cloudTimeoutInput);

    cloudRow2.appendChild(cloudUrlField);
    cloudRow2.appendChild(cloudTimeoutField);
    cloudBox.appendChild(cloudRow2);

    const apiKeyField = targetDoc.createElement('div');
    apiKeyField.className = 'ko-qs-field';
    const apiKeyMeta = targetDoc.createElement('div');
    apiKeyMeta.className = 'ko-qs-secret-meta';
    const apiKeyLbl = targetDoc.createElement('label');
    apiKeyLbl.textContent = 'API 키 (설정 JSON에 저장되지 않음)';
    apiKeyLbl.htmlFor = 'ko-qs-cloud-apikey-input';
    const apiKeyStatusPill = targetDoc.createElement('span');
    apiKeyStatusPill.className = 'ko-qs-secret-pill';
    apiKeyStatusPill.setAttribute('data-testid', 'ko-qs-cloud-key-status');
    apiKeyStatusPill.textContent = secretsFacade.available ? '확인 중...' : 'Extenra v6.0.0+ 필요';
    apiKeyMeta.appendChild(apiKeyLbl);
    apiKeyMeta.appendChild(apiKeyStatusPill);

    const apiKeyRow = targetDoc.createElement('div');
    apiKeyRow.className = 'ko-qs-secret-row';
    const apiKeyInput = targetDoc.createElement('input');
    apiKeyInput.type = 'password';
    apiKeyInput.autocomplete = 'off';
    apiKeyInput.setAttribute('spellcheck', 'false');
    apiKeyInput.className = 'ko-qs-input';
    apiKeyInput.id = 'ko-qs-cloud-apikey-input';
    apiKeyInput.setAttribute('data-testid', 'ko-qs-cloud-apikey');
    apiKeyInput.placeholder = `${initPreset.keyPlaceholder} (새 키 입력 시에만 갱신)`;
    apiKeyInput.disabled = !secretsFacade.available;

    const apiKeyDelBtn = targetDoc.createElement('button');
    apiKeyDelBtn.type = 'button';
    apiKeyDelBtn.className = 'ko-qs-btn ko-qs-btn-danger';
    apiKeyDelBtn.setAttribute('data-testid', 'ko-qs-cloud-key-delete');
    apiKeyDelBtn.textContent = '키 삭제';
    apiKeyDelBtn.disabled = true;

    apiKeyRow.appendChild(apiKeyInput);
    apiKeyRow.appendChild(apiKeyDelBtn);
    apiKeyField.appendChild(apiKeyMeta);
    apiKeyField.appendChild(apiKeyRow);
    cloudBox.appendChild(apiKeyField);

    const cloudTestRow = targetDoc.createElement('div');
    cloudTestRow.className = 'ko-qs-row-between';
    const cloudTestResultEl = targetDoc.createElement('span');
    cloudTestResultEl.className = 'ko-qs-test-result';
    cloudTestResultEl.setAttribute('data-testid', 'ko-qs-cloud-test-result');
    cloudTestResultEl.textContent = secretsFacade.available
      ? 'API 키는 호스트 암호화 금고에 저장되며 번역 요청 시 호스트가 헤더를 주입합니다.'
      : '외부 API 키 저장을 위해 Extenra v6.0.0 이상 호스트가 필요합니다.';
    const cloudTestBtn = targetDoc.createElement('button');
    cloudTestBtn.type = 'button';
    cloudTestBtn.className = 'ko-qs-btn';
    cloudTestBtn.setAttribute('data-testid', 'ko-qs-cloud-test');
    cloudTestBtn.textContent = '연결 테스트';
    cloudTestBtn.disabled = !secretsFacade.available;
    cloudTestRow.appendChild(cloudTestResultEl);
    cloudTestRow.appendChild(cloudTestBtn);
    cloudBox.appendChild(cloudTestRow);

    body.appendChild(cloudBox);

    function formatPersistenceLabel(mode) {
      if (mode === SECRETS_PERSISTENCE_MODE.OS_ENCRYPTED) return 'OS 암호화';
      if (mode === SECRETS_PERSISTENCE_MODE.REMOTE_BRIDGE) return '원격 브리지';
      if (mode === SECRETS_PERSISTENCE_MODE.SESSION_MEMORY) return '세션 메모리';
      if (mode === SECRETS_PERSISTENCE_MODE.UNAVAILABLE) return '사용 불가';
      return '미지원';
    }

    async function loadVendorCloudModels({ silent = false } = {}) {
      const seq = ++modelFetchSeq;
      if (activeModelFetchAbort) {
        activeModelFetchAbort.abort();
        activeModelFetchAbort = null;
      }
      if (!secretsFacade.available) {
        if (!silent) {
          cloudTestResultEl.textContent = 'Extenra v6.0.0 이상 호스트의 시크릿 저장소가 필요합니다.';
          cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        }
        return false;
      }
      if (!effectiveFetch) {
        if (!silent) {
          cloudTestResultEl.textContent = 'fetch API를 사용할 수 없습니다.';
          cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        }
        return false;
      }
      const activePresetId = presetSelect.value;
      const activeBaseUrl = String(cloudUrlInput.value || '').trim() || getCloudPreset(activePresetId).baseUrl;
      const cacheKey = makeModelCacheKey(activePresetId, activeBaseUrl);
      if (!silent) {
        const secretSave = await persistPendingCloudSecretIfEntered();
        if (seq !== modelFetchSeq) return false;
        if (!secretSave.ok) {
          cloudTestResultEl.textContent = formatErrorMessage(secretSave, securityFacade);
          cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
          return false;
        }
      }
      const hasKey = await secretsFacade.has(getCloudSecretKeyForPreset(activePresetId));
      if (seq !== modelFetchSeq) return false;
      if (!hasKey) {
        if (!silent) {
          cloudTestResultEl.textContent = 'API 키를 입력한 뒤 [불러오기]를 눌러 주세요.';
          cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        }
        return false;
      }

      cloudModelRefreshBtn.disabled = true;
      if (!silent) {
        cloudModelRefreshBtn.textContent = '불러오는 중...';
        cloudTestResultEl.textContent = 'API 제공자에서 모델 목록을 불러오는 중...';
        cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.INFO);
      }
      const reqCtrl = createLinkedAbortController(10000);
      activeModelFetchAbort = reqCtrl;
      try {
        const res = await fetchCloudApiModels({
          config: {
            preset: activePresetId,
            baseUrl: activeBaseUrl,
            model: String(cloudModelInput.value || '').trim(),
            timeoutMs: Number(cloudTimeoutInput.value) || 20000,
          },
          fetchFn: effectiveFetch,
          signal: reqCtrl.signal,
        });
        if (seq !== modelFetchSeq || disposed || cardClosed || presetSelect.value !== activePresetId) return false;
        if (res.ok && Array.isArray(res.models) && res.models.length > 0) {
          setCachedModelsLru(cacheKey, res.models);
          const preserveCustom = cloudModelSelect.value === CLOUD_CUSTOM_MODEL_VALUE;
          populateCloudModelSelect(res.models, cloudModelInput.value, { preserveCustomMode: preserveCustom });
          if (!silent) {
            cloudTestResultEl.textContent = `모델 목록 ${res.models.length}개를 불러왔습니다.`;
            cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.OK);
          }
          return true;
        }
        if (!silent) {
          cloudTestResultEl.textContent = formatCloudResultFailure('모델 목록 불러오기 실패', res, securityFacade);
          cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        }
        return false;
      } finally {
        reqCtrl.cleanup();
        if (activeModelFetchAbort === reqCtrl) {
          activeModelFetchAbort = null;
        }
        if (seq === modelFetchSeq && !disposed && !cardClosed) {
          cloudModelRefreshBtn.textContent = '불러오기';
          cloudModelRefreshBtn.disabled = !secretsFacade.available;
        }
      }
    }

    cloudModelRefreshBtn.addEventListener('click', () => {
      void loadVendorCloudModels({ silent: false });
    });

    let keyStatusSeq = 0;
    async function refreshCloudKeyStatus({ autoLoadModels = true } = {}) {
      const seq = ++keyStatusSeq;
      if (!secretsFacade.available) {
        apiKeyStatusPill.textContent = 'Extenra v6.0.0+ 필요';
        apiKeyStatusPill.setAttribute('data-state', UI_DATA_STATE.WARN);
        apiKeyDelBtn.disabled = true;
        return false;
      }
      const activePresetId = presetSelect.value;
      const secretKey = getCloudSecretKeyForPreset(activePresetId);
      try {
        const exists = await secretsFacade.has(secretKey);
        if (seq !== keyStatusSeq) return exists;
        const mode = secretsFacade.getPersistenceMode();
        if (exists) {
          apiKeyStatusPill.textContent = `저장됨 · ${formatPersistenceLabel(mode)}`;
          apiKeyStatusPill.setAttribute('data-state', mode === SECRETS_PERSISTENCE_MODE.SESSION_MEMORY ? UI_DATA_STATE.WARN : UI_DATA_STATE.SAVED);
          apiKeyDelBtn.disabled = false;
          const activeBaseUrl = String(cloudUrlInput.value || '').trim() || getCloudPreset(activePresetId).baseUrl;
          let presetUrlValid = true;
          try {
            validateCloudApiConfig({ preset: activePresetId, baseUrl: activeBaseUrl }, { requireModel: false });
          } catch (_err) {
            presetUrlValid = false;
          }
          const cacheKey = makeModelCacheKey(activePresetId, activeBaseUrl);
          if (presetUrlValid && autoLoadModels && selectedProvider === BUILTIN_PROVIDER_ID.CLOUD_API && !fetchedModelsCache.has(cacheKey)) {
            void loadVendorCloudModels({ silent: true });
          }
        } else {
          apiKeyStatusPill.textContent = `미등록 · ${formatPersistenceLabel(mode)}`;
          apiKeyStatusPill.setAttribute('data-state', UI_DATA_STATE.NONE);
          apiKeyDelBtn.disabled = true;
        }
        return exists;
      } catch (_err) {
        if (seq === keyStatusSeq) {
          apiKeyStatusPill.textContent = '확인 실패';
          apiKeyStatusPill.setAttribute('data-state', UI_DATA_STATE.WARN);
          apiKeyDelBtn.disabled = true;
        }
        return false;
      }
    }

    presetSelect.addEventListener('change', () => {
      modelFetchSeq += 1;
      cloudTestSeq += 1;
      deleteSeq += 1;
      if (activeModelFetchAbort) {
        activeModelFetchAbort.abort();
        activeModelFetchAbort = null;
      }
      if (activeCloudTestAbort) {
        activeCloudTestAbort.abort();
        activeCloudTestAbort = null;
      }
      cloudModelRefreshBtn.textContent = '불러오기';
      cloudModelRefreshBtn.disabled = !secretsFacade.available;
      cloudTestBtn.disabled = !secretsFacade.available;
      cloudTestResultEl.textContent = secretsFacade.available
        ? 'API 키는 호스트 암호화 금고에 저장되며 번역 요청 시 호스트가 헤더를 주입합니다.'
        : '외부 API 키 저장을 위해 Extenra v6.0.0 이상 호스트가 필요합니다.';
      cloudTestResultEl.removeAttribute('data-kind');
      const nextPreset = getCloudPreset(presetSelect.value);
      cloudUrlInput.value = nextPreset.baseUrl;
      cloudUrlInput.placeholder = nextPreset.baseUrl;
      const cacheKey = makeModelCacheKey(nextPreset.id, nextPreset.baseUrl);
      const cachedList = getCachedModelsLru(cacheKey) || [];
      const nextDesiredModel = nextPreset.id === savedPresetId ? savedPresetModel : '';
      populateCloudModelSelect(cachedList, nextDesiredModel);
      apiKeyInput.placeholder = `${nextPreset.keyPlaceholder} (새 키 입력 시에만 갱신)`;
      apiKeyInput.value = '';
      void refreshCloudKeyStatus();
    });

    apiKeyDelBtn.addEventListener('click', async () => {
      if (!secretsFacade.available) return;
      const delSeq = ++deleteSeq;
      const activePresetId = presetSelect.value;
      const activeCacheKey = makeModelCacheKey(activePresetId, String(cloudUrlInput.value || '').trim());
      const secretKey = getCloudSecretKeyForPreset(activePresetId);
      apiKeyDelBtn.disabled = true;
      try {
        const delRes = await secretsFacade.delete(secretKey);
        const deleted = delRes === true || (Boolean(delRes) && typeof delRes === 'object' && delRes.ok === true);
        if (deleted) {
          fetchedModelsCache.delete(activeCacheKey);
        }
        if (delSeq !== deleteSeq || disposed || cardClosed || presetSelect.value !== activePresetId) return;
        if (!deleted) {
          cloudTestResultEl.textContent = 'API 키 삭제에 실패했습니다. 다시 시도해 주세요.';
          cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
          return;
        }
        populateCloudModelSelect([], activePresetId === savedPresetId ? savedPresetModel : '');
        apiKeyInput.value = '';
        cloudTestResultEl.textContent = '저장된 API 키를 삭제했습니다.';
        cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.INFO);
      } finally {
        if (delSeq === deleteSeq && !disposed && !cardClosed && presetSelect.value === activePresetId) {
          await refreshCloudKeyStatus({ autoLoadModels: false });
        }
      }
    });

    // Translation Options (3 clear, non-redundant slide ON/OFF switches)
    const optionsSection = targetDoc.createElement('div');
    const optionsLabel = targetDoc.createElement('div');
    optionsLabel.className = 'ko-qs-section-label';
    optionsLabel.textContent = '번역 옵션';
    const togglesWrap = targetDoc.createElement('div');
    togglesWrap.className = 'ko-qs-toggles';
    togglesWrap.setAttribute('data-testid', 'ko-qs-toggles');

    function makeSwitchRow(testId, title, sub, checked) {
      const row = targetDoc.createElement('label');
      row.className = 'ko-qs-toggle-row';
      const txt = targetDoc.createElement('div');
      txt.className = 'ko-qs-toggle-text';
      const t = targetDoc.createElement('span');
      t.className = 'ko-qs-toggle-title';
      t.textContent = title;
      const s = targetDoc.createElement('span');
      s.className = 'ko-qs-toggle-sub';
      s.textContent = sub;
      txt.appendChild(t);
      txt.appendChild(s);
      const { wrap: switchWrap, input } = createSlideSwitchControl(testId, checked);
      input.id = `${testId}-input`;
      row.htmlFor = input.id;
      row.appendChild(txt);
      row.appendChild(switchWrap);
      togglesWrap.appendChild(row);
      return input;
    }

    const staticUiChk = makeSwitchRow(
      'ko-qs-opt-static-ui',
      '영문 UI 한글화',
      '코드·diff·터미널·타 플러그인을 제외한 UI를 한글화하며, 끄면 원문으로 복구합니다.',
      cfg.failClosed ? true : Boolean(cfg.enabled && cfg.translateStaticUi)
    );
    staticUiChk.setAttribute('data-merged-enabled', 'true');

    const thinkingChk = makeSwitchRow(
      'ko-qs-opt-thinking',
      'Thinking(추론 과정) 한국어 번역',
      '추론 과정을 한국어로 번역하며, 코드·파일 경로·식별자는 원형을 보존합니다.',
      cfg.failClosed ? true : Boolean(cfg.enabled && cfg.translateThinking)
    );

    const showThinkingChk = makeSwitchRow(
      'ko-qs-opt-show-thinking',
      'Thinking 블록 표시',
      '끄면 작업 내역은 유지하고 추론 블록만 화면에서 숨깁니다.',
      Boolean(cfg.showThinking)
    );

    optionsSection.appendChild(optionsLabel);
    optionsSection.appendChild(togglesWrap);
    body.appendChild(optionsSection);

    // Cache & Instant Actions Bar
    const actionsBar = targetDoc.createElement('div');
    actionsBar.className = 'ko-qs-actions-bar';
    const cacheLabelEl = targetDoc.createElement('span');
    cacheLabelEl.className = 'ko-qs-cache-label';
    cacheLabelEl.setAttribute('data-testid', 'ko-qs-cache-count');
    const actionBtns = targetDoc.createElement('div');
    actionBtns.className = 'ko-qs-btn-group';
    const retranslateBtn = targetDoc.createElement('button');
    retranslateBtn.type = 'button';
    retranslateBtn.className = 'ko-qs-btn';
    retranslateBtn.setAttribute('data-testid', 'ko-qs-retranslate');
    retranslateBtn.textContent = '지금 다시 번역';
    const clearCacheBtn = targetDoc.createElement('button');
    clearCacheBtn.type = 'button';
    clearCacheBtn.className = 'ko-qs-btn';
    clearCacheBtn.setAttribute('data-testid', 'ko-qs-clear-cache');
    clearCacheBtn.textContent = '캐시 초기화';
    actionBtns.appendChild(retranslateBtn);
    actionBtns.appendChild(clearCacheBtn);
    actionsBar.appendChild(cacheLabelEl);
    actionsBar.appendChild(actionBtns);
    body.appendChild(actionsBar);

    // Settings Backup & Diagnostics Bar (Extenra `ctx.files` + `ctx.clipboard`)
    const backupBar = targetDoc.createElement('div');
    backupBar.className = 'ko-qs-backup-bar';
    backupBar.setAttribute('data-testid', 'ko-qs-backup-bar');
    backupBar.hidden = !(filesFacade.available || clipboardFacade.available);
    const backupLabelEl = targetDoc.createElement('span');
    backupLabelEl.className = 'ko-qs-backup-label';
    backupLabelEl.textContent = filesFacade.available
      ? '설정 백업 · API 키는 보안상 제외됩니다'
      : '진단 정보 · 민감 정보는 자동 마스킹됩니다';
    const backupBtns = targetDoc.createElement('div');
    backupBtns.className = 'ko-qs-btn-group';
    const exportBtn = targetDoc.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'ko-qs-btn';
    exportBtn.setAttribute('data-testid', 'ko-qs-export-settings');
    exportBtn.textContent = '설정 내보내기';
    exportBtn.hidden = !filesFacade.available;
    const importBtn = targetDoc.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'ko-qs-btn';
    importBtn.setAttribute('data-testid', 'ko-qs-import-settings');
    importBtn.textContent = '설정 가져오기';
    importBtn.hidden = !filesFacade.available;
    const copyDiagBtn = targetDoc.createElement('button');
    copyDiagBtn.type = 'button';
    copyDiagBtn.className = 'ko-qs-btn';
    copyDiagBtn.setAttribute('data-testid', 'ko-qs-copy-diag');
    copyDiagBtn.textContent = '진단 복사';
    copyDiagBtn.hidden = !clipboardFacade.available;
    backupBtns.appendChild(exportBtn);
    backupBtns.appendChild(importBtn);
    backupBtns.appendChild(copyDiagBtn);
    backupBar.appendChild(backupLabelEl);
    backupBar.appendChild(backupBtns);
    body.appendChild(backupBar);

    const updatesFacade = resolveUpdatesFacade(hostCapability, v3Ctx);
    wireUpdatesBar({
      targetDoc,
      body,
      updatesFacade,
      externalNavFacade,
      uiFeedback,
      securityFacade,
      currentVersion: (status && status.version) || (hostCapability && hostCapability.version) || null,
      isCardClosed: () => disposed || cardClosed,
      activeCardCleanups,
    });

    card.appendChild(body);

    // Footer
    const footer = targetDoc.createElement('div');
    footer.className = 'ko-qs-footer';
    const feedbackEl = targetDoc.createElement('span');
    feedbackEl.className = 'ko-qs-feedback';
    feedbackEl.setAttribute('role', 'status');
    feedbackEl.setAttribute('aria-live', 'polite');
    feedbackEl.setAttribute('data-testid', 'ko-qs-feedback');

    const footerBtns = targetDoc.createElement('div');
    footerBtns.className = 'ko-qs-btn-group';
    const cancelBtn = targetDoc.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'ko-qs-btn';
    cancelBtn.setAttribute('data-testid', 'ko-qs-cancel');
    cancelBtn.textContent = '취소';
    const saveBtn = targetDoc.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'ko-qs-btn ko-qs-btn-primary';
    saveBtn.setAttribute('data-testid', 'ko-qs-save');
    saveBtn.textContent = '저장 및 적용';

    footerBtns.appendChild(cancelBtn);
    footerBtns.appendChild(saveBtn);
    footer.appendChild(feedbackEl);
    footer.appendChild(footerBtns);
    card.appendChild(footer);

    mountRoot.appendChild(card);

    function setFeedback(message, kind = UI_FEEDBACK_KIND.INFO) {
      feedbackEl.textContent = redactUiText(message);
      feedbackEl.setAttribute('data-kind', kind);
    }

    function readValidatedLlmInput() {
      const rawUrl = String(urlInput.value || '').trim();
      const allowRemoteHttps = Boolean(remoteChk.checked);
      if (hasForbiddenSecretUrlParam(rawUrl)) {
        throw new Error('FORBIDDEN_SECRET_QUERY_IN_LLM_BASE_URL');
      }
      const parsedUrl = validateTranslationEndpointUrl(rawUrl, { allowRemoteHttps });
      const rawTimeout = Number(timeoutInput.value);
      if (!Number.isFinite(rawTimeout) || rawTimeout < 1000 || rawTimeout > 120000) {
        throw new Error('ERR_INVALID_LLM_TIMEOUT_MS');
      }
      const model = String(modelInput.value || '').trim().slice(0, 128) || 'gemma3:4b';
      const apiFormat = formatSelect.value === LOCAL_LLM_FORMAT.OPENAI ? LOCAL_LLM_FORMAT.OPENAI : LOCAL_LLM_FORMAT.OLLAMA;
      return {
        baseUrl: stripTrailingSlashes(parsedUrl.href),
        model,
        apiFormat,
        allowRemoteHttps,
        timeoutMs: Math.floor(rawTimeout),
      };
    }

    function readValidatedCloudInput() {
      const modelValue = String(cloudModelInput.value || '').trim();
      if (!modelValue) {
        throw new Error('ERR_CLOUD_API_MODEL_REQUIRED');
      }
      const validated = validateCloudApiConfig(
        {
          preset: presetSelect.value,
          baseUrl: String(cloudUrlInput.value || '').trim(),
          model: modelValue,
          timeoutMs: Number(cloudTimeoutInput.value),
        },
        { requireModel: true }
      );
      return {
        preset: validated.preset,
        baseUrl: validated.baseUrl,
        model: validated.model,
        timeoutMs: validated.timeoutMs,
      };
    }

    async function persistPendingCloudSecretIfEntered() {
      const targetPresetId = presetSelect.value;
      const rawKey = String(apiKeyInput.value || '').trim();
      if (!rawKey) return { saved: false, ok: true };
      if (!secretsFacade.available) {
        return { saved: false, ok: false, reason: 'ERR_SECRETS_UNAVAILABLE' };
      }
      const secretKey = getCloudSecretKeyForPreset(targetPresetId);
      const res = await secretsFacade.set(secretKey, rawKey);
      if (!res || res.ok !== true) {
        const secCode = sanitizeUiErrorCode(res, 'ERR_SECRETS_SAVE_FAILED', securityFacade);
        return {
          saved: false,
          ok: false,
          reason: secCode,
          diagnostic: sanitizeDiagnosticObject(res && typeof res === 'object' ? res.diagnostic : null, DIAGNOSTIC_CATEGORY.AUTH),
        };
      }
      if (!disposed && !cardClosed && presetSelect.value === targetPresetId && String(apiKeyInput.value || '').trim() === rawKey) {
        apiKeyInput.value = '';
      }
      if (!disposed && !cardClosed && presetSelect.value === targetPresetId) {
        await refreshCloudKeyStatus({ autoLoadModels: false });
      }
      return { saved: true, ok: true };
    }

    function syncActionButtonsDisabled() {
      saveBtn.disabled = saveInProgress;
      recoverBtn.disabled = saveInProgress || recovering;
      if (importBtn) {
        importBtn.disabled = saveInProgress || importing;
      }
      if (clearCacheBtn) {
        clearCacheBtn.disabled = clearingCache;
      }
    }
    syncActiveCardActionButtons = syncActionButtonsDisabled;
    activeCardCleanups.push(() => {
      if (syncActiveCardActionButtons === syncActionButtonsDisabled) {
        syncActiveCardActionButtons = null;
      }
    });
    syncActionButtonsDisabled();

    async function handleSave({ resetToDefaults = false } = {}) {
      if (saveInProgress) return;
      saveInProgress = true;
      syncActionButtonsDisabled();
      try {
        let patch;
        let secretSavedBeforeSettings = false;
        if (resetToDefaults) {
          patch = {
            enabled: true,
            translateThinking: true,
            showThinking: true,
            translateStaticUi: true,
            provider: DEFAULT_PROVIDER_ID,
            llmConfig: { ...DEFAULT_LLM_CONFIG },
            cloudApiConfig: { ...DEFAULT_CLOUD_API_CONFIG },
          };
        } else {
          let nextLlmConfig;
          try {
            nextLlmConfig = readValidatedLlmInput();
          } catch (err) {
            setFeedback(
              formatUiInputOrProbeError(err, securityFacade, { fallbackCode: 'ERR_INVALID_LLM_CONFIG' }),
              UI_FEEDBACK_KIND.ERR
            );
            return;
          }
          let nextCloudConfig = { ...DEFAULT_CLOUD_API_CONFIG, ...(cfg.cloudApiConfig || {}) };
          if (selectedProvider === BUILTIN_PROVIDER_ID.CLOUD_API) {
            try {
              nextCloudConfig = readValidatedCloudInput();
            } catch (err) {
              setFeedback(
                formatUiInputOrProbeError(err, securityFacade, { fallbackCode: 'ERR_INVALID_CLOUD_CONFIG' }),
                UI_FEEDBACK_KIND.ERR
              );
              return;
            }
            setFeedback('API 키를 안전하게 저장하는 중...', UI_FEEDBACK_KIND.INFO);
            const secretRes = await persistPendingCloudSecretIfEntered();
            if (!secretRes.ok) {
              if (!disposed && !cardClosed) {
                setFeedback(formatErrorMessage(secretRes, securityFacade), UI_FEEDBACK_KIND.ERR);
              }
              return;
            }
            secretSavedBeforeSettings = secretRes.saved === true;
          }
          const derivedToggles = deriveToggleSaveState({
            translateStaticUi: staticUiChk.checked,
            translateThinking: thinkingChk.checked,
            showThinking: showThinkingChk.checked,
          });
          patch = {
            ...derivedToggles,
            provider: selectedProvider,
            llmConfig: nextLlmConfig,
            cloudApiConfig: nextCloudConfig,
          };
        }

        if (!disposed && !cardClosed) {
          setFeedback('설정을 저장하는 중...', UI_FEEDBACK_KIND.INFO);
        }
        let res;
        try {
          res = await translator.saveSettings(patch);
        } catch (err) {
          if (!disposed && !cardClosed) {
            const saveErrCode = sanitizeUiErrorCode(err, 'ERR_SETTINGS_SAVE_FAILED', securityFacade);
            const partialMsg = secretSavedBeforeSettings
              ? `API 키는 저장되었으나 설정 저장에 실패했습니다 (${saveErrCode}). 다시 [저장 및 적용]을 눌러 재시도해 주세요.`
              : formatErrorMessage(err, securityFacade);
            setFeedback(partialMsg, UI_FEEDBACK_KIND.ERR);
          }
          return;
        }
        if (!res || res.ok !== true) {
          if (!disposed && !cardClosed) {
            const baseErrMsg = formatErrorMessage(res, securityFacade);
            const msg = secretSavedBeforeSettings
              ? `API 키는 안전하게 저장되었으나 설정 저장에 실패했습니다. (${baseErrMsg}) 다시 [저장 및 적용]을 눌러 재시도해 주세요.`
              : baseErrMsg;
            setFeedback(msg, UI_FEEDBACK_KIND.ERR);
          }
          return;
        }
        if (disposed || cardClosed) return;
        banner.hidden = true;
        setFeedback('저장 및 적용 완료', UI_FEEDBACK_KIND.OK);
        uiFeedback.showToast({
          message: resetToDefaults ? '설정을 안전한 기본값으로 복구했습니다.' : '한국어 번역 설정을 저장했습니다.',
          variant: UI_TOAST_VARIANT.SUCCESS,
          durationMs: 2400,
        });
        onClose();
      } finally {
        saveInProgress = false;
        syncActionButtonsDisabled();
      }
    }

    async function handleTestConnection() {
      if (!effectiveFetch) {
        testResultEl.textContent = 'fetch API를 사용할 수 없습니다.';
        testResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        return;
      }
      let nextLlm;
      try {
        nextLlm = readValidatedLlmInput();
      } catch (err) {
        testResultEl.textContent = formatUiInputOrProbeError(err, securityFacade, {
          fallbackCode: 'ERR_INVALID_LLM_CONFIG',
        });
        testResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        return;
      }
      testBtn.disabled = true;
      testResultEl.textContent = '연결 확인 중...';
      testResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.INFO);
      const seq = ++llmTestSeq;
      const reqCtrl = createLinkedAbortController(5000);
      try {
        const probeUrl = buildProbeUrl(nextLlm.baseUrl, nextLlm.apiFormat);
        const res = await effectiveFetch(probeUrl, {
          method: 'GET',
          credentials: 'omit',
          redirect: 'error',
          signal: reqCtrl.signal,
        });
        if (seq !== llmTestSeq || disposed || cardClosed) return;
        if (!res || !res.ok) {
          const validStatus = res && Number.isInteger(res.status) && res.status >= 100 && res.status <= 599 ? res.status : null;
          testResultEl.textContent = validStatus
            ? `연결 실패 (HTTP ${validStatus})`
            : `연결 실패 (${sanitizeUiErrorCode(res, 'ERR_NET_REQUEST_FAILED', securityFacade)})`;
          testResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
          return;
        }
        let modelCount = null;
        try {
          const data = await res.json();
          if (seq !== llmTestSeq || disposed || cardClosed) return;
          if (data && Array.isArray(data.models)) modelCount = data.models.length;
          else if (data && Array.isArray(data.data)) modelCount = data.data.length;
        } catch (_jsonErr) {
          // Optional model-count JSON body may be empty or non-JSON; HTTP 2xx probe already succeeded.
        }
        if (seq !== llmTestSeq || disposed || cardClosed) return;
        testResultEl.textContent =
          modelCount !== null ? `연결 성공 · 모델 ${modelCount}개 확인` : '연결 성공';
        testResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.OK);
      } catch (err) {
        if (seq !== llmTestSeq || disposed || cardClosed) return;
        testResultEl.textContent = formatUiInputOrProbeError(err, securityFacade, {
          fallbackCode: 'ERR_NET_REQUEST_FAILED',
          prefix: '연결 실패',
        });
        testResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
      } finally {
        reqCtrl.cleanup();
        if (seq === llmTestSeq && !disposed && !cardClosed) {
          testBtn.disabled = false;
        }
      }
    }

    async function handleTestCloudConnection() {
      if (!secretsFacade.available) {
        cloudTestResultEl.textContent = 'Extenra v6.0.0 이상 호스트의 시크릿 저장소가 필요합니다.';
        cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        return;
      }
      if (!effectiveFetch) {
        cloudTestResultEl.textContent = 'fetch API를 사용할 수 없습니다.';
        cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        return;
      }
      let nextCloud;
      try {
        nextCloud = readValidatedCloudInput();
      } catch (err) {
        cloudTestResultEl.textContent = formatUiInputOrProbeError(err, securityFacade, {
          fallbackCode: 'ERR_INVALID_CLOUD_CONFIG',
        });
        cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
        return;
      }
      cloudTestBtn.disabled = true;
      cloudTestResultEl.textContent = 'API 연결 및 키 확인 중...';
      cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.INFO);
      const seq = ++cloudTestSeq;
      try {
        const secretSave = await persistPendingCloudSecretIfEntered();
        if (seq !== cloudTestSeq || disposed || cardClosed) return;
        if (!secretSave.ok) {
          cloudTestResultEl.textContent = formatErrorMessage(secretSave, securityFacade);
          cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
          return;
        }
        const hasKey = await secretsFacade.has(getCloudSecretKeyForPreset(nextCloud.preset));
        if (seq !== cloudTestSeq || disposed || cardClosed) return;
        if (!hasKey) {
          cloudTestResultEl.textContent = 'API 키가 등록되지 않았습니다. 키를 입력한 뒤 다시 테스트해 주세요.';
          cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
          return;
        }
        const reqCtrl = createLinkedAbortController(10000);
        activeCloudTestAbort = reqCtrl;
        try {
          const probe = await probeCloudApiConnection({
            config: nextCloud,
            fetchFn: effectiveFetch,
            signal: reqCtrl.signal,
          });
          if (seq !== cloudTestSeq || disposed || cardClosed) return;
          if (probe.ok) {
            cloudTestResultEl.textContent = probe.sample
              ? redactUiText(`연결 성공 · 응답: ${probe.sample}`)
              : '연결 성공';
            cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.OK);
          } else {
            cloudTestResultEl.textContent = formatCloudResultFailure('연결 실패', probe, securityFacade);
            cloudTestResultEl.setAttribute('data-kind', UI_FEEDBACK_KIND.ERR);
          }
        } finally {
          reqCtrl.cleanup();
          if (activeCloudTestAbort === reqCtrl) {
            activeCloudTestAbort = null;
          }
        }
      } finally {
        if (seq === cloudTestSeq && !disposed && !cardClosed) {
          cloudTestBtn.disabled = !secretsFacade.available;
        }
      }
    }

    async function handleExportSettings() {
      if (!filesFacade.available) return;
      exportBtn.disabled = true;
      try {
        const payload = buildExportableSettingsPayload(translator.getConfigSnapshot());
        const res = await filesFacade.exportText({
          filename: SETTINGS_BACKUP_FILENAME,
          content: JSON.stringify(payload, null, 2) + '\n',
          mimeType: 'application/json;charset=utf-8',
        });
        if (disposed || cardClosed) return;
        if (!res || res.ok !== true) {
          const exportCode = sanitizeUiErrorCode(res, 'ERR_FILE_EXPORT_FAILED', securityFacade);
          const msg = `설정 내보내기 실패 (${exportCode})`;
          setFeedback(msg, UI_FEEDBACK_KIND.ERR);
          uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
          return;
        }
        const okMsg = '설정을 JSON 파일로 내보냈습니다. (API 키 제외)';
        setFeedback(okMsg, UI_FEEDBACK_KIND.OK);
        uiFeedback.showToast({ message: okMsg, variant: UI_TOAST_VARIANT.SUCCESS, durationMs: 2600 });
      } finally {
        if (!disposed && !cardClosed) {
          exportBtn.disabled = false;
        }
      }
    }

    async function handleImportSettings() {
      if (!filesFacade.available || saveInProgress || importing) return;
      importing = true;
      syncActionButtonsDisabled();
      try {
        const imported = await filesFacade.importText({
          accept: '.json,application/json',
          maxBytes: SETTINGS_BACKUP_MAX_BYTES,
        });
        if (disposed || cardClosed) return;
        if (imported && imported.cancelled === true) {
          setFeedback('설정 가져오기를 취소했습니다.', UI_FEEDBACK_KIND.INFO);
          return;
        }
        if (!imported || imported.ok !== true || typeof imported.text !== 'string') {
          const msg = formatImportErrorMessage(imported, securityFacade);
          setFeedback(msg, UI_FEEDBACK_KIND.ERR);
          uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
          return;
        }
        let validated;
        try {
          validated = parseAndValidateImportedSettingsJson(imported.text);
        } catch (err) {
          const msg = formatImportErrorMessage(err, securityFacade);
          setFeedback(msg, UI_FEEDBACK_KIND.ERR);
          uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
          return;
        }
        if (uiFeedback.hasConfirm) {
          const fileNameLabel = typeof imported.name === 'string' && imported.name.trim() ? imported.name.trim() : SETTINGS_BACKUP_FILENAME;
          const approved = await uiFeedback.confirm({
            title: '설정 파일 가져오기',
            message: `${fileNameLabel} 설정을 적용할까요? 기존 설정을 덮어씁니다.`,
            details: [
              `활성 번역 엔진: ${validated.provider}`,
              `사용자 정의 프로바이더: ${validated.customProviders.length}개`,
              '보안상 API 키는 가져오지 않으며 기존 시크릿 금고가 유지됩니다.',
            ],
            confirmLabel: '적용',
            cancelLabel: '취소',
          });
          if (disposed || cardClosed) return;
          if (!approved) {
            setFeedback('설정 가져오기를 취소했습니다.', UI_FEEDBACK_KIND.INFO);
            return;
          }
        }
        if (saveInProgress) {
          setFeedback('다른 설정 저장 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.', UI_FEEDBACK_KIND.INFO);
          return;
        }
        saveInProgress = true;
        syncActionButtonsDisabled();
        try {
          const saveRes = await translator.saveSettings(validated);
          if (disposed || cardClosed) return;
          if (!saveRes || saveRes.ok !== true) {
            const msg = formatErrorMessage(saveRes, securityFacade);
            setFeedback(msg, UI_FEEDBACK_KIND.ERR);
            uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
            return;
          }
          banner.hidden = true;
          const okMsg = '가져온 설정을 적용했습니다.';
          setFeedback(okMsg, UI_FEEDBACK_KIND.OK);
          uiFeedback.showToast({ message: okMsg, variant: UI_TOAST_VARIANT.SUCCESS, durationMs: 2600 });
          onClose();
        } finally {
          saveInProgress = false;
          syncActionButtonsDisabled();
        }
      } finally {
        importing = false;
        syncActionButtonsDisabled();
      }
    }

    async function handleRecoverWithConfirm() {
      if (saveInProgress || recovering) return;
      recovering = true;
      syncActionButtonsDisabled();
      try {
        if (uiFeedback.hasConfirm) {
          const approved = await uiFeedback.confirm({
            title: '손상된 설정 복구',
            message: '손상된 설정 파일을 안전한 기본값(구글 번역)으로 초기화할까요?',
            variant: UI_TOAST_VARIANT.WARNING,
            confirmLabel: '기본값으로 복구',
            cancelLabel: '취소',
          });
          if (disposed || cardClosed) return;
          if (!approved) {
            setFeedback('설정 복구를 취소했습니다.', UI_FEEDBACK_KIND.INFO);
            return;
          }
        }
        if (saveInProgress) return;
        await handleSave({ resetToDefaults: true });
      } finally {
        recovering = false;
        syncActionButtonsDisabled();
      }
    }

    function runClearCacheNow() {
      const statusAfterClear = translator.retranslateNow(true);
      if (statusAfterClear && statusAfterClear.disposed) {
        setFeedback('번역기 런타임이 종료되어 캐시를 초기화하지 못했습니다.', UI_FEEDBACK_KIND.ERR);
        return;
      }
      if (statusAfterClear && statusAfterClear.lastError) {
        const errCode = sanitizeUiErrorCode(statusAfterClear.lastError, 'ERR_UNKNOWN', securityFacade);
        const errMsg = `캐시 초기화 후 재번역 중 오류가 발생했습니다 (${errCode}).`;
        setFeedback(errMsg, UI_FEEDBACK_KIND.ERR);
        uiFeedback.showToast({ message: errMsg, variant: UI_TOAST_VARIANT.ERROR, durationMs: 2600 });
        return;
      }
      const msg = '번역 캐시를 초기화했습니다.';
      setFeedback(msg, UI_FEEDBACK_KIND.OK);
      uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.INFO, durationMs: 2200 });
    }

    function handleClearCacheClick() {
      if (clearingCache) return;
      const currentCacheSize = Number(translator.getStatus().cacheSize) || 0;
      if (uiFeedback.hasConfirm && currentCacheSize > 0) {
        clearingCache = true;
        syncActionButtonsDisabled();
        void Promise.resolve()
          .then(() =>
            uiFeedback.confirm({
              title: '번역 캐시 초기화',
              message: `저장된 번역 캐시 ${currentCacheSize}건을 모두 삭제하고 다시 번역할까요?`,
              variant: UI_TOAST_VARIANT.WARNING,
              confirmLabel: '초기화',
              cancelLabel: '취소',
            })
          )
          .then((approved) => {
            if (disposed || cardClosed) return;
            if (!approved) {
              setFeedback('캐시 초기화를 취소했습니다.', UI_FEEDBACK_KIND.INFO);
              return;
            }
            runClearCacheNow();
          })
          .finally(() => {
            clearingCache = false;
            syncActionButtonsDisabled();
          });
        return;
      }
      runClearCacheNow();
    }

    cancelBtn.addEventListener('click', () => onClose());
    saveBtn.addEventListener('click', () => {
      void handleSave({ resetToDefaults: false });
    });
    recoverBtn.addEventListener('click', () => {
      void handleRecoverWithConfirm();
    });
    testBtn.addEventListener('click', () => {
      void handleTestConnection();
    });
    cloudTestBtn.addEventListener('click', () => {
      void handleTestCloudConnection();
    });
    async function handleCopyDiagnostics() {
      if (!clipboardFacade.available) return;
      copyDiagBtn.disabled = true;
      try {
        const text = buildRedactedDiagnosticsText(translator.getStatus(), hostCapability, layoutMode, redactUiText);
        const res = await clipboardFacade.writeText(text);
        if (disposed || cardClosed) return;
        if (!res || res.ok !== true) {
          const clipCode = sanitizeUiErrorCode(res, 'ERR_CLIPBOARD_WRITE_FAILED', securityFacade);
          const msg = `진단 복사 실패 (${clipCode})`;
          setFeedback(msg, UI_FEEDBACK_KIND.ERR);
          uiFeedback.showToast({ message: msg, variant: UI_TOAST_VARIANT.ERROR });
          return;
        }
        const okMsg = '진단 정보를 클립보드에 복사했습니다.';
        setFeedback(okMsg, UI_FEEDBACK_KIND.OK);
        uiFeedback.showToast({ message: okMsg, variant: UI_TOAST_VARIANT.SUCCESS, durationMs: 2200 });
      } finally {
        copyDiagBtn.disabled = false;
      }
    }

    exportBtn.addEventListener('click', () => {
      void handleExportSettings();
    });
    importBtn.addEventListener('click', () => {
      void handleImportSettings();
    });
    copyDiagBtn.addEventListener('click', () => {
      void handleCopyDiagnostics();
    });
    retranslateBtn.addEventListener('click', () => {
      const ret = translator.retranslateNow(false);
      if (ret && typeof ret === 'object' && (ret.disposed === true || ret.lastError)) {
        const errCode = sanitizeUiErrorCode(ret.lastError || 'ERR_INSTANCE_DISPOSED', 'ERR_INSTANCE_DISPOSED', securityFacade);
        setFeedback(`다시 번역하지 못했습니다 (${errCode}).`, UI_FEEDBACK_KIND.ERR);
        return;
      }
      setFeedback('현재 화면의 Thinking 블록을 다시 번역합니다.', UI_FEEDBACK_KIND.OK);
    });
    clearCacheBtn.addEventListener('click', () => {
      handleClearCacheClick();
    });

    // IME-safe Enter submit inside text inputs
    for (const inp of [urlInput, modelInput, timeoutInput, cloudUrlInput, cloudModelInput, cloudTimeoutInput, apiKeyInput]) {
      let isImeComposing = false;
      inp.addEventListener('compositionstart', () => {
        isImeComposing = true;
      });
      inp.addEventListener('compositionend', () => {
        isImeComposing = false;
      });
      inp.addEventListener('keydown', (ev) => {
        if (!ev || ev.key !== 'Enter' || isImeComposing || ev.isComposing || ev.keyCode === 229) return;
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        void handleSave({ resetToDefaults: false });
      });
    }

    activeModalHandles = {
      mountRoot,
      badgeEl,
      cacheLabelEl,
      setFeedback,
    };

    if (secretsFacade.available && typeof secretsFacade.onDidChange === 'function') {
      try {
        const unsubSecrets = secretsFacade.onDidChange((ev) => {
          if (disposed || !activeModalHandles) return;
          const activeSecretKey = getCloudSecretKeyForPreset(presetSelect.value);
          if (!ev || !ev.key || ev.key === activeSecretKey) {
            void refreshCloudKeyStatus({ autoLoadModels: false });
          }
        });
        if (typeof unsubSecrets === 'function') {
          activeCardCleanups.push(unsubSecrets);
        }
      } catch (err) {
        recordHostRegistrationError('secrets.onDidChange', err);
      }
    }

    syncSelectedEngineUi();
    void refreshCloudKeyStatus();
    updateModalLiveHeader(status);
    if (initialError) {
      setFeedback(initialError, UI_FEEDBACK_KIND.ERR);
    } else if (!cfg.canSaveSettings) {
      setFeedback(formatErrorMessage('ERR_HOST_SAVE_UNSUPPORTED'), UI_FEEDBACK_KIND.ERR);
    }

    const activeEngineBtn = engineButtons.get(selectedProvider) || closeBtn || saveBtn;
    if (activeEngineBtn && typeof activeEngineBtn.focus === 'function') {
      try {
        activeEngineBtn.focus();
      } catch (_err) {
        // Focus optional in headless or detached card mounts.
      }
    }

    return activeModalHandles;
  }

  function openModal({ initialError = null } = {}) {
    if (disposed) return null;
    if (activePortal) {
      if (initialError && activeModalHandles && activeModalHandles.setFeedback) {
        activeModalHandles.setFeedback(initialError, UI_FEEDBACK_KIND.ERR);
      }
      return activePortal;
    }

    modalOpenerEl = targetDoc && targetDoc.activeElement ? targetDoc.activeElement : null;

    const onPortalClosed = () => {
      cleanupActiveCard();
      activePortal = null;
      activeModalHandles = null;
      restoreModalOpenerFocus();
    };

    const useV3Overlay = Boolean(v3Ctx && v3Ctx.ui && typeof v3Ctx.ui.openModal === 'function');
    let portal;
    if (useV3Overlay) {
      portal = v3Ctx.ui.openModal({
        title: '한국어 번역 설정',
        getTitle: () => '한국어 번역 설정',
        placement: { zone: 'surface-center', width: 516 },
        onClose: onPortalClosed,
      });
    } else {
      portal = createFallbackPortal(onPortalClosed);
    }

    activePortal = portal;

    if (!useV3Overlay) {
      if (portal.element && portal.element.style) {
        const st = portal.element.style;
        st.position = 'fixed';
        st.inset = '0';
        st.top = '36px';
        st.top = 'max(env(titlebar-area-height, 36px), 36px)';
        st.right = '0';
        st.bottom = '0';
        st.left = '0';
        st.margin = 'auto';
        st.marginTop = 'auto';
        st.marginRight = 'auto';
        st.marginBottom = 'auto';
        st.marginLeft = 'auto';
        st.width = 'fit-content';
        st.height = 'fit-content';
        st.padding = '0';
        st.border = 'none';
        st.background = 'transparent';
        st.maxWidth = 'calc(100vw - 24px)';
        st.maxHeight = 'calc(100vh - 56px)';
        st.overflow = 'visible';
        st.color = 'inherit';
      }
      if (portal.element && typeof portal.element.addEventListener === 'function') {
        portal.element.addEventListener('click', (ev) => {
          if (ev && ev.target === portal.element) {
            closeModal();
          }
        });
      }
    }

    const mountRoot = portal.bodyEl || portal.element;
    mountSettingsCard(mountRoot, {
      embedded: useV3Overlay,
      onClose: () => closeModal(),
      initialError,
    });

    return portal;
  }

  function toggleModal() {
    if (activePortal) {
      closeModal();
      return null;
    }
    return openModal();
  }

  function start() {
    if (disposed || started) return;
    started = true;

    addTrackedListener(
      targetWin,
      'keydown',
      (ev) => {
        if (ev && (ev.isComposing || ev.keyCode === 229)) return;
        if (ev && (ev.key === 'Shift' || ev.shiftKey)) {
          shiftKeyDown = true;
        }
      },
      true
    );
    addTrackedListener(
      targetWin,
      'keyup',
      (ev) => {
        if (ev && (ev.key === 'Shift' || !ev.shiftKey)) {
          shiftKeyDown = false;
        }
      },
      true
    );
    addTrackedListener(
      targetWin,
      'blur',
      () => {
        shiftKeyDown = false;
        lastPointerShift = false;
      },
      false
    );
    addTrackedListener(
      targetDoc,
      'pointerdown',
      (ev) => {
        lastPointerShift = Boolean(ev && ev.shiftKey);
      },
      true
    );
    addTrackedListener(
      targetDoc,
      'mousedown',
      (ev) => {
        lastPointerShift = Boolean(ev && ev.shiftKey);
      },
      true
    );

    if (typeof translator.subscribeStatus === 'function') {
      unsubStatus = translator.subscribeStatus((st) => {
        if (disposed) return;
        syncStatusbarButton();
        if (v3ToggleCommandHandle && typeof v3ToggleCommandHandle.update === 'function') {
          try {
            v3ToggleCommandHandle.update({
              label: getToggleEngineCommandLabel(),
              getLabel: getToggleEngineCommandLabel,
            });
          } catch (_err) {
            // Host command update is best-effort during status broadcasts.
          }
        }
        updateModalLiveHeader(st);
      });
    }

    // Tier-1 Unified Settings Page (`AddonContextV3`)
    if (v3Ctx && v3Ctx.ui && typeof v3Ctx.ui.registerSettingsPage === 'function') {
      try {
        const pageReg = v3Ctx.ui.registerSettingsPage({
          id: QUICK_SETTINGS_TAB_ID,
          title: '한국어 번역 설정',
          showLocaleSwitch: false,
          order: 20,
          width: 516,
          render(canvasRoot, handle) {
            if (activePortal && activePortal !== handle) {
              closeModal();
            }
            activePortal = handle;
            mountSettingsCard(canvasRoot, {
              embedded: true,
              onClose: () => {
                if (handle && typeof handle.close === 'function') {
                  handle.close();
                } else {
                  closeModal();
                }
              },
            });
          },
          onClose() {
            cleanupActiveCard();
            activePortal = null;
            activeModalHandles = null;
          },
        });
        if (pageReg) hostRegistrations.push(pageReg);
      } catch (err) {
        recordHostRegistrationError('registerSettingsPage', err);
      }
    }

    // Tier-1 Commands (`AddonContextV3`)
    if (v3Ctx && v3Ctx.ui && typeof v3Ctx.ui.registerCommand === 'function') {
      try {
        const openReg = v3Ctx.ui.registerCommand(HOST_ACTION_IDS.openQuickSettings, {
          label: '한국어 번역 설정 열기',
          getLabel: () => '한국어 번역 설정 열기',
          run: () => openModal(),
        });
        if (openReg) hostRegistrations.push(openReg);
      } catch (err) {
        recordHostRegistrationError('registerCommand.openQuickSettings', err);
      }
      try {
        const toggleReg = v3Ctx.ui.registerCommand(HOST_ACTION_IDS.toggleEngine, {
          label: getToggleEngineCommandLabel(),
          getLabel: getToggleEngineCommandLabel,
          run: () => toggleEngineQuick(),
        });
        if (toggleReg) {
          v3ToggleCommandHandle = toggleReg;
          hostRegistrations.push(toggleReg);
        }
      } catch (err) {
        recordHostRegistrationError('registerCommand.toggleEngine', err);
      }
    }

    if (v3Ctx && v3Ctx.services && typeof v3Ctx.services.onDidChange === 'function') {
      try {
        const unsubService = v3Ctx.services.onDidChange('host.statusbar', () => {
          if (!disposed) {
            syncStatusbarButton();
          }
        });
        if (typeof unsubService === 'function') {
          hostRegistrations.push(unsubService);
        }
      } catch (err) {
        recordHostRegistrationError('services.onDidChange', err);
      }
    }

    syncStatusbarButton();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    started = false;
    closeModal();
    cleanupActiveCard();
    v3ToggleCommandHandle = null;
    if (typeof unsubStatus === 'function') {
      try {
        unsubStatus();
      } catch (_err) {
        // Best-effort status unsubscribe during dispose.
      }
      unsubStatus = null;
    }
    if (v3StatusItemHandle && typeof v3StatusItemHandle.dispose === 'function') {
      try {
        v3StatusItemHandle.dispose();
      } catch (_err) {
        // Best-effort status item handle disposal during teardown.
      }
      v3StatusItemHandle = null;
    }
    while (hostRegistrations.length > 0) {
      const reg = hostRegistrations.pop();
      try {
        if (typeof reg === 'function') {
          reg();
        } else if (reg && typeof reg.dispose === 'function') {
          reg.dispose();
        } else if (reg && typeof reg.unregister === 'function') {
          reg.unregister();
        }
      } catch (_err) {
        // Best-effort host registration cleanup so remaining disposables still run.
      }
    }
    while (cleanupListeners.length > 0) {
      const fn = cleanupListeners.pop();
      try {
        fn();
      } catch (_err) {
        // Best-effort listener cleanup during dispose.
      }
    }
  }

  return {
    start,
    dispose,
    openModal,
    closeModal,
    toggleModal,
    toggleEngineQuick,
    syncStatusbarButton,
    isModalOpen: () => Boolean(activePortal),
    getOpenModalRoot: () => (activeModalHandles ? activeModalHandles.mountRoot : null),
    getHostRegistrationErrors: () => hostRegistrationErrors.slice(),
  };
}

module.exports = {
  STATUSBAR_ADDON_ID,
  QUICK_SETTINGS_MODAL_SLOT_ID,
  QUICK_SETTINGS_TAB_ID,
  HOST_ACTION_IDS,
  MODAL_CSS,
  isTranslationActiveStatus,
  deriveToggleSaveState,
  computeStatusbarMeta,
  buildProbeUrl,
  sanitizeUiErrorCode,
  formatErrorMessage,
  formatImportErrorMessage,
  formatUpdateErrorMessage,
  formatUiInputOrProbeError,
  summarizePluginUpdateInfo,
  createQuickSettingsUi,
};
