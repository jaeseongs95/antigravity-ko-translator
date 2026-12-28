'use strict';

/**
 * Declarative Tier-2 `UiNode` inspection & mock overlay driver for unit tests
 * (Extenra v6.1.0 Closed Shadow DOM — `permissions.ui.canvas: false`).
 */

function walkUiNodes(node, visitor) {
  if (typeof visitor !== 'function') {
    const out = [];
    walkUiNodes(node, (n) => out.push(n));
    return out;
  }
  if (!node || typeof node !== 'object') return;
  visitor(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      walkUiNodes(child, visitor);
    }
  }
}

function findNodeById(tree, id) {
  let found = null;
  walkUiNodes(tree, (n) => {
    if (!found && n.id === id) found = n;
  });
  return found;
}

function findNodeByAction(tree, actionId) {
  let found = null;
  walkUiNodes(tree, (n) => {
    if (!found && n.actionId === actionId) found = n;
  });
  return found;
}

function findNodeByField(tree, field) {
  let found = null;
  walkUiNodes(tree, (n) => {
    if (!found && n.field === field) found = n;
  });
  return found;
}

function collectUiText(tree) {
  const parts = [];
  walkUiNodes(tree, (n) => {
    for (const k of ['text', 'label', 'title', 'subtitle', 'message', 'description', 'hint']) {
      if (typeof n[k] === 'string' && n[k]) parts.push(n[k]);
    }
  });
  return parts.join('\n');
}

function evalPredicate(cond, state) {
  if (!cond || typeof cond !== 'object') return true;
  const val = state && typeof state === 'object' ? state[cond.field] : undefined;
  if ('eq' in cond) return val === cond.eq;
  if ('neq' in cond) return val !== cond.neq;
  if (Array.isArray(cond.in)) return cond.in.includes(val);
  if (Array.isArray(cond.notIn)) return !cond.notIn.includes(val);
  if (cond.truthy) return Boolean(val);
  if (cond.falsy) return !val;
  return true;
}

function isNodeVisible(node, state) {
  if (!node) return false;
  if (node.hidden === true) return false;
  if (node.visibleWhen) return evalPredicate(node.visibleWhen, state);
  return true;
}

function isNodeDisabled(node, state) {
  if (!node) return true;
  if (node.disabled === true) return true;
  if (node.disabledWhen) return evalPredicate(node.disabledWhen, state);
  return false;
}

function createDeclarativeOverlayController() {
  const openedModals = [];
  const settingsPages = new Map();

  function makeModalHandle(opts = {}) {
    let currentTree = opts.tree || null;
    let currentState = opts.state ? { ...opts.state } : {};
    let closed = false;
    const entry = {
      id: `decl-modal-${openedModals.length + 1}`,
      opts,
      get closed() {
        return closed;
      },
      getTree: () => currentTree,
      getState: () => ({ ...currentState }),
      findNode: (id) => findNodeById(currentTree, id),
      findAction: (actionId) => findNodeByAction(currentTree, actionId),
      findField: (field) => findNodeByField(currentTree, field),
      isVisible: (id) => isNodeVisible(findNodeById(currentTree, id), currentState),
      isDisabled: (id) => isNodeDisabled(findNodeById(currentTree, id), currentState),
      getAllText: () => collectUiText(currentTree),
      triggerChange(field, value) {
        currentState = { ...currentState, [field]: value };
        if (typeof opts.onChange === 'function') {
          return opts.onChange({ field, value, state: { ...currentState } });
        }
        return undefined;
      },
      triggerAction(actionId, payload) {
        if (typeof opts.onAction === 'function') {
          return opts.onAction({ actionId, payload, state: { ...currentState } });
        }
        return undefined;
      },
      close() {
        if (closed) return;
        closed = true;
        if (typeof opts.onClose === 'function') opts.onClose();
      },
      handle: Object.freeze({
        id: `decl-modal-${openedModals.length + 1}`,
        element: null,
        bodyEl: null,
        update(nextTree, nextState) {
          if (nextTree && typeof nextTree === 'object') currentTree = nextTree;
          if (nextState && typeof nextState === 'object') currentState = { ...currentState, ...nextState };
        },
        setState(nextState = {}) {
          currentState = { ...currentState, ...nextState };
        },
        getState: () => ({ ...currentState }),
        getElementById: () => null,
        close() {
          entry.close();
        },
      }),
    };
    openedModals.push(entry);
    return entry;
  }

  function registerSettingsPage(spec) {
    let currentTree = null;
    let currentState = {};
    const entry = {
      spec,
      open() {
        currentTree = typeof spec.getSchema === 'function' ? spec.getSchema() : spec.schema || null;
        currentState = typeof spec.getState === 'function' ? { ...spec.getState() } : { ...(spec.state || {}) };
        return entry;
      },
      refresh() {
        if (typeof spec.getSchema === 'function') currentTree = spec.getSchema();
        if (typeof spec.getState === 'function') currentState = { ...spec.getState() };
        return entry;
      },
      getTree: () => currentTree,
      getState: () => ({ ...currentState }),
      findNode: (id) => findNodeById(currentTree, id),
      findAction: (actionId) => findNodeByAction(currentTree, actionId),
      findField: (field) => findNodeByField(currentTree, field),
      isVisible: (id) => isNodeVisible(findNodeById(currentTree, id), currentState),
      isDisabled: (id) => isNodeDisabled(findNodeById(currentTree, id), currentState),
      getAllText: () => collectUiText(currentTree),
      triggerChange(field, value) {
        currentState = { ...currentState, [field]: value };
        if (typeof spec.onChange === 'function') {
          return spec.onChange({ field, value, state: { ...currentState } });
        }
        return undefined;
      },
      triggerAction(actionId, payload) {
        if (typeof spec.onAction === 'function') {
          return spec.onAction({ actionId, payload, state: { ...currentState } });
        }
        return undefined;
      },
      close() {
        if (typeof spec.onClose === 'function') spec.onClose();
      },
    };
    settingsPages.set(spec.id, entry);
    return {
      id: spec.id,
      open: () => entry.open(),
      update(nextTree, nextState) {
        if (nextTree && typeof nextTree === 'object') currentTree = nextTree;
        if (nextState && typeof nextState === 'object') currentState = { ...currentState, ...nextState };
      },
      setState(nextState = {}) {
        currentState = { ...currentState, ...nextState };
      },
      dispose() {
        settingsPages.delete(spec.id);
      },
    };
  }

  return {
    openedModals,
    settingsPages,
    openModal(opts = {}) {
      return makeModalHandle(opts).handle;
    },
    registerSettingsPage,
    getLatestModal() {
      return openedModals.length > 0 ? openedModals[openedModals.length - 1] : null;
    },
    getTree() {
      const m = openedModals.length > 0 ? openedModals[openedModals.length - 1] : null;
      return m ? m.getTree() : null;
    },
    getState() {
      const m = openedModals.length > 0 ? openedModals[openedModals.length - 1] : null;
      return m ? m.getState() : {};
    },
    getLastOpts() {
      const m = openedModals.length > 0 ? openedModals[openedModals.length - 1] : null;
      return m ? m.opts : null;
    },
    triggerChange(field, value) {
      const m = openedModals.length > 0 ? openedModals[openedModals.length - 1] : null;
      return m ? m.triggerChange(field, value) : undefined;
    },
    triggerAction(actionId, payload) {
      const m = openedModals.length > 0 ? openedModals[openedModals.length - 1] : null;
      return m ? m.triggerAction(actionId, payload) : undefined;
    },
    close() {
      const m = openedModals.length > 0 ? openedModals[openedModals.length - 1] : null;
      if (m) m.close();
    },
  };
}

module.exports = {
  walkUiNodes,
  findNodeById,
  findNodeByAction,
  findNodeByField,
  collectUiText,
  evalPredicate,
  isNodeVisible,
  isNodeDisabled,
  createDeclarativeOverlayController,
};
