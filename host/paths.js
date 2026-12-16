'use strict';

/**
 * Profile-Driven Host Filesystem Path Resolver (AddonManifest.v4).
 *
 * Resolves plugin manifest, modular CJS renderer bundle root/entry, shared `addons.d` registry,
 * and isolated plugin settings paths without ever referencing `app.asar` or `mainHook`.
 */

const os = require('node:os');
const path = require('node:path');

const { ANTIGRAVITY_HOST_PROFILE } = require('./profiles/antigravity');

const PLUGIN_ID = ANTIGRAVITY_HOST_PROFILE.pluginId;
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const SOURCE_MANIFEST_PATH = path.join(PLUGIN_ROOT, 'addon-manifest.v4.json');
const RENDERER_BUNDLE_ROOT_DIR = path.join(PLUGIN_ROOT, 'src');
const RENDERER_BUNDLE_PATH = path.join(RENDERER_BUNDLE_ROOT_DIR, 'index.js');

/**
 * @typedef {object} HostPathMap
 * @property {string} HOST_PROFILE_ID
 * @property {string} PLUGIN_ID
 * @property {string} PLUGIN_ROOT
 * @property {string} SOURCE_MANIFEST_PATH
 * @property {string} RENDERER_BUNDLE_ROOT_DIR
 * @property {string} RENDERER_BUNDLE_PATH
 * @property {string} HOME_DIR
 * @property {string} LOCAL_APPDATA
 * @property {string} GEMINI_DIR
 * @property {string} AGY_DIR
 * @property {string} CONFIG_DIR
 * @property {string} PLUGINS_ROOT_DIR
 * @property {string} CONFIG_JSON_PATH
 * @property {string} ADDONS_DIR
 * @property {string} MANIFEST_PATH
 * @property {string} ADDONS_LOCK_PATH
 * @property {string} LOADER_SCRIPT_PATH
 * @property {string} SETTINGS_PATH
 * @property {string} SETTINGS_LOCK_PATH
 */

/**
 * Resolves all host registry, plugin directory, loader, and isolated settings paths for the given profile.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @param {Record<string, unknown>} [profile=ANTIGRAVITY_HOST_PROFILE]
 * @returns {HostPathMap}
 */
function resolveHostPaths(env = process.env, profile = ANTIGRAVITY_HOST_PROFILE) {
  const activeProfile = profile || ANTIGRAVITY_HOST_PROFILE;
  const HOME_DIR = (env && (env.USERPROFILE || env.HOME)) || os.homedir();
  const LOCAL_APPDATA = (env && env.LOCALAPPDATA) || path.join(HOME_DIR, 'AppData', 'Local');
  const GEMINI_DIR = path.join(HOME_DIR, ...activeProfile.configRootSegments);
  const AGY_DIR = path.join(HOME_DIR, ...activeProfile.appDirSegments);
  const CONFIG_DIR = path.join(HOME_DIR, ...activeProfile.configDirSegments);
  const PLUGINS_ROOT_DIR = path.join(CONFIG_DIR, 'plugins');
  const CONFIG_JSON_PATH = path.join(CONFIG_DIR, 'config.json');

  const ADDONS_DIR = path.join(AGY_DIR, activeProfile.addonsDirName || 'addons.d');
  const MANIFEST_PATH = path.join(ADDONS_DIR, `${activeProfile.pluginId}.json`);
  const ADDONS_LOCK_PATH = path.join(AGY_DIR, activeProfile.addonsLockName || 'addon-host-addons.lock');
  const LOADER_SCRIPT_PATH = path.join(AGY_DIR, activeProfile.loaderScriptName || 'addon-host-loader.js');
  const SETTINGS_PATH = path.join(AGY_DIR, activeProfile.settingsFileName);
  const SETTINGS_LOCK_PATH = path.join(AGY_DIR, activeProfile.settingsLockName);

  return {
    HOST_PROFILE_ID: activeProfile.id,
    PLUGIN_ID: activeProfile.pluginId,
    PLUGIN_ROOT,
    SOURCE_MANIFEST_PATH,
    RENDERER_BUNDLE_ROOT_DIR,
    RENDERER_BUNDLE_PATH,
    HOME_DIR,
    LOCAL_APPDATA,
    GEMINI_DIR,
    AGY_DIR,
    CONFIG_DIR,
    PLUGINS_ROOT_DIR,
    CONFIG_JSON_PATH,
    ADDONS_DIR,
    MANIFEST_PATH,
    ADDONS_LOCK_PATH,
    LOADER_SCRIPT_PATH,
    SETTINGS_PATH,
    SETTINGS_LOCK_PATH,
  };
}

module.exports = {
  PLUGIN_ID,
  PLUGIN_ROOT,
  SOURCE_MANIFEST_PATH,
  RENDERER_BUNDLE_ROOT_DIR,
  RENDERER_BUNDLE_PATH,
  resolveHostPaths,
};
