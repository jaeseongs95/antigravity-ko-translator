'use strict';

/**
 * Real Headless Chromium (Blink CSS Engine + V8) End-to-End Verification.
 *
 * Verifies:
 * 1. Real built `dist/renderer.js` executes in Chromium:
 *    - Translates a real `.cursor-edit` Thinking block into `.agy-ko-thought-wrap` (`data-agy-ko-ready="1"`).
 *    - Localizes static UI (`Settings` -> `설정`, `Thinking` -> `생각하는 중`, `Thought for 5s` -> `5초 동안 생각함`).
 *    - Strictly EXCLUDES ALL 11 D-0042 code/diff/syntax/monospace selectors under Blink's real CSS engine.
 * 2. Built `dist/renderer.js` under simulated `addonHost` + `window.statusbarAddons`:
 *    - Registers statusbar button (`번역:구글`), opens Shadow DOM Quick Settings Modal via `addonHost.openModal`,
 *      switches to `local-llm`, persists via `addonHost.saveSettings`, updates button label to `번역:LLM`,
 *      and toggles back to `google-translate` via `Shift+click`.
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('E2E');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { emitModularBundleForBrowser } = require('../../scripts/build');

function findChromiumBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function execChromeDumpDomOnce(chromeBin, url) {
  return new Promise((resolve, reject) => {
    execFile(
      chromeBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--dump-dom',
        '--virtual-time-budget=2500',
        url,
      ],
      { encoding: 'utf8', timeout: 25000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(new Error(`${err.message}\n${stderr || ''}`));
        else resolve(stdout);
      }
    );
  });
}

async function runChromeDumpDom(chromeBin, url) {
  const first = await execChromeDumpDomOnce(chromeBin, url);
  if (first && first.trim()) return first;
  return execChromeDumpDomOnce(chromeBin, url);
}

const CHROME_BIN = findChromiumBinary();
const IS_CI = process.env.CI === 'true';
// Rule 7 fail-closed guard: NEVER silently skip real Chromium E2E tests in CI
const CHROME_SKIP_REASON = CHROME_BIN
  ? false
  : IS_CI
    ? false
    : 'Chrome/Chromium binary not available in this local environment';

test(
  'Defect-1+F2 (Real Chromium Blink CSS + V8): modular src/ bundle translates Thinking + UI while preserving ALL 11 D-0042 selectors',
  { skip: CHROME_SKIP_REASON },
  veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-E2E-0001', async () => {
    assert.ok(
      CHROME_BIN,
      'Chrome/Chromium binary is required in CI (fail-closed: set CHROME_PATH or install chromium)'
    );
    const bundleSrc = `(function(){\nvar module = { exports: {} }; var exports = module.exports;\n${emitModularBundleForBrowser().source}\nif (typeof module.exports.mountIfBrowser === 'function') { module.exports.mountIfBrowser(); }\n})();\n`;
    const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Workbench E2E</title></head>
<body>
  <div data-testid="conversation-view">
    <button id="ui-settings">Settings</button>
    <span id="ui-thinking">Thinking</span>
    <button id="ui-trigger" data-testid="thinking-collapsible-trigger" aria-expanded="true"><span>Thought for 5s</span></button>
    <div id="thought-block" class="cursor-edit">
      <div class="leading-relaxed"><p>Inspecting the renderer bundle carefully.</p></div>
    </div>

    <div class="code-block"><span id="d42-1">Change</span></div>
    <div class="code-line"><span id="d42-2">Change</span></div>
    <div class="line-content"><span id="d42-3">Change</span></div>
    <span class="token" id="d42-4">Change</span>
    <div data-diff-type="add"><span id="d42-5">Change</span></div>
    <div data-file-uri="file:///App.java"><span id="d42-6">Change</span></div>
    <div data-line-number="42"><span id="d42-7">Change</span></div>
    <div data-line-tokens="1"><span id="d42-8">Change</span></div>
    <div class="cm-editor"><span id="d42-9">Change</span></div>
    <div class="shiki"><span id="d42-10">Change</span></div>
    <div class="font-mono"><span id="d42-11">Change</span></div>
    <div data-addon-host-owner="antigravity-statusbar" data-addon-host-slot="antigravity-statusbar.root"><span id="peer-addon-1">Settings</span></div>
  </div>
  <script>
    window.fetch = async function () {
      return {
        ok: true,
        async json() {
          return [[['렌더러 번들을 주의 깊게 점검하는 중입니다.', 'Inspecting the renderer bundle carefully.']]];
        },
      };
    };
  </script>
  <script src="/renderer.js"></script>
</body>
</html>`;

    const server = http.createServer((req, res) => {
      if (req.url === '/renderer.js') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
        res.end(bundleSrc);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address();
      const dumped = await runChromeDumpDom(CHROME_BIN, `http://127.0.0.1:${port}/workbench.html`);

      assert.match(dumped, /<button id="ui-settings">설정<\/button>/);
      assert.match(dumped, /<span id="ui-thinking">생각하는 중<\/span>/);
      assert.match(dumped, /data-agy-orig-label="1"/);
      assert.match(dumped, /class="agy-ko-trigger-label">5초 동안 생각함<\/span>/);
      assert.match(dumped, /id="thought-block"[^>]*data-agy-ko-ready="1"/);
      assert.match(dumped, /agy-ko-thought-wrap[\s\S]*렌더러 번들을 주의 깊게 점검하는 중입니다\./);

      for (let i = 1; i <= 11; i++) {
        assert.match(
          dumped,
          new RegExp(`id="d42-${i}"[^>]*>Change<`),
          `Real Chromium Blink CSS must exclude D-0042 element #d42-${i} from translation`
        );
      }
      assert.match(
        dumped,
        /id="peer-addon-1"[^>]*>Settings</,
        'Real Chromium Blink CSS must exclude sibling addon slot [data-addon-host-owner] from translation'
      );
      console.log(
        JSON.stringify({
          chromiumWorkbenchVerified: true,
          chromeBin: path.basename(CHROME_BIN),
          thinkingTranslated: true,
          d42SelectorsVerified: 11,
        })
      );
    } finally {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close();
    }
  }));

  test(
    'Defect-1+F2 (Real Chromium): Modular src/ bundle setup(ctx) statusbar button, Tier-2 Declarative Closed Shadow DOM quick modal saveSettings, and Shift+click instant toggle',
    { skip: CHROME_SKIP_REASON },
    veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-E2E-0002', async () => {
    assert.ok(
      CHROME_BIN,
      'Chrome/Chromium binary is required in CI (fail-closed: set CHROME_PATH or install chromium)'
    );
    const bundleSrc = emitModularBundleForBrowser().source;
    const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Quick Settings E2E</title><style>*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; }</style></head>
<body>
  <pre id="e2e-result">PENDING</pre>
  <script>
    const saved = [];
    const listeners = new Set();
    let currentSnap = {
      status: 'ok',
      revision: 1,
      data: {
        schemaVersion: 1,
        enabled: true,
        translateThinking: true,
        showThinking: true,
        translateStaticUi: true,
        provider: 'google-translate',
        llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 15000 }
      }
    };
    const sbMap = new Map();
    let legacyStatusbarRegisterCalls = 0;
    window.statusbarAddons = {
      register() { legacyStatusbarRegisterCalls += 1; },
      unregister() {}
    };
    let activeHostModal = null;
    function renderDeclarativeNode(node, state, onChange, onAction) {
      if (!node || typeof node !== 'object') return document.createTextNode('');
      const el = document.createElement('div');
      if (node.id) el.setAttribute('data-node-id', node.id);
      if (node.type === 'toggle') {
        const inp = document.createElement('input');
        inp.type = 'checkbox';
        inp.setAttribute('role', 'switch');
        inp.checked = Boolean(state[node.field]);
        inp.setAttribute('data-field', node.field);
        inp.addEventListener('change', () => onChange({ field: node.field, value: inp.checked, state }));
        el.appendChild(inp);
      } else if (node.type === 'segmented') {
        for (const opt of node.options || []) {
          const btn = document.createElement('button');
          btn.setAttribute('data-field', node.field);
          btn.setAttribute('data-value', opt.value);
          btn.textContent = opt.label;
          btn.addEventListener('click', () => onChange({ field: node.field, value: opt.value, state }));
          el.appendChild(btn);
        }
      } else if (node.type === 'input') {
        const inp = document.createElement('input');
        inp.type = node.inputType || 'text';
        inp.value = String(state[node.field] ?? '');
        inp.setAttribute('data-field', node.field);
        inp.addEventListener('input', () => onChange({ field: node.field, value: inp.value, state }));
        el.appendChild(inp);
      } else if (node.type === 'button') {
        const btn = document.createElement('button');
        btn.setAttribute('data-action-id', node.actionId);
        btn.textContent = node.label || '';
        btn.addEventListener('click', () => onAction({ actionId: node.actionId, state }));
        el.appendChild(btn);
      } else if (Array.isArray(node.children)) {
        for (const child of node.children) {
          el.appendChild(renderDeclarativeNode(child, state, onChange, onAction));
        }
      }
      return el;
    }
    window.__mockAddonHost = {
      apiVersion: 3,
      meta: {
        pluginId: 'ko-thought-translator',
        displayName: 'ko-thought-translator',
        version: '6.1.0',
        trustLevel: 'trusted',
        sourceSchemaVersion: 4
      },
      env: {
        surface: 'desktop',
        hostVersion: '6.1.0',
        capabilities: { hasSettingsBridge: true }
      },
      settingsBridge: {
        get: () => currentSnap,
        onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
        async save(nextData) {
          saved.push(nextData);
          currentSnap = { status: 'ok', revision: saved.length + 1, data: JSON.parse(JSON.stringify(nextData)) };
          for (const cb of listeners) cb(currentSnap);
          return { ok: true, reason: null, snapshot: currentSnap };
        }
      },
      ui: {
        registerStatusItem(spec) {
          const entry = {
            id: spec.id,
            label: typeof spec.getLabel === 'function' ? spec.getLabel() : spec.label,
            onClick: spec.onClick,
            getLabel: spec.getLabel
          };
          sbMap.set(spec.id, entry);
          return {
            id: spec.id,
            update(patch) {
              if (patch && typeof patch.label === 'string') entry.label = patch.label;
              else if (typeof entry.getLabel === 'function') entry.label = entry.getLabel();
            },
            dispose() {
              sbMap.delete(spec.id);
            }
          };
        },
        registerSettingsPage() { return { update() {}, dispose() {} }; },
        registerCommand() { return { update() {}, dispose() {} }; },
        openModal(opts = {}) {
          const dlg = document.createElement('dialog');
          dlg.setAttribute('data-addon-host-modal-dialog', '1');
          dlg.setAttribute('data-addon-host-placement', (opts.placement && opts.placement.zone) || 'surface-center');
          const modalWidth = opts.placement && Number.isFinite(opts.placement.width) ? opts.placement.width : 516;
          dlg.style.position = 'fixed';
          dlg.style.inset = '36px 0 0 0';
          dlg.style.margin = 'auto';
          dlg.style.width = 'min(' + modalWidth + 'px, calc(100vw - 24px))';
          dlg.style.height = 'fit-content';
          dlg.style.maxWidth = 'calc(100vw - 24px)';
          dlg.style.maxHeight = 'calc(100vh - 56px)';
          dlg.style.overflow = 'auto';
          dlg.style.padding = '16px';
          dlg.style.border = 'none';
          const host = document.createElement('div');
          dlg.appendChild(host);
          const closedSr = host.attachShadow({ mode: 'closed' });
          let curTree = opts.tree;
          let curState = { ...(opts.state || {}) };
          function paint() {
            closedSr.replaceChildren(renderDeclarativeNode(curTree, curState, opts.onChange, opts.onAction));
          }
          paint();
          document.body.appendChild(dlg);
          dlg.showModal();
          activeHostModal = { dlg, closedSr, getTree: () => curTree, getState: () => curState };
          return {
            overlayId: 'e2e-modal',
            element: null,
            bodyEl: null,
            getElementById: () => null,
            update(nextTree, nextState) {
              if (nextTree) curTree = nextTree;
              if (nextState) curState = { ...nextState };
              paint();
            },
            close() {
              if (dlg.open) dlg.close();
              dlg.remove();
              activeHostModal = null;
              if (opts.onClose) opts.onClose();
            }
          };
        },
        injectStyle() {},
        removeStyle() {}
      },
      lifecycle: { onDispose() {} }
    };
  </script>
  <script src="/renderer-wrapped.js"></script>
  <script>
    (async () => {
      const btn0 = sbMap.get('ko-translator');
      const initialLabel = btn0 ? btn0.label : null;
      btn0.onClick({ sessionId: 's1' });
      const dlg = document.querySelector('dialog[data-addon-host-modal-dialog="1"]');
      const closedSr = activeHostModal && activeHostModal.closedSr;
      const hostShadowExposed = Boolean(dlg && dlg.firstElementChild && dlg.firstElementChild.shadowRoot);
      const modalOpened = Boolean(dlg && closedSr);
      const switchCount = closedSr ? closedSr.querySelectorAll('input[role="switch"]').length : 0;
      const legacyCheckboxCount = closedSr ? closedSr.querySelectorAll('.ko-qs-checkbox').length : -1;
      const hasDuplicateEnabledSwitch = Boolean(closedSr && closedSr.querySelector('[data-field="enabled"]'));
      const modalRect = dlg ? dlg.getBoundingClientRect() : null;
      const modalCenterOffsetX = modalRect ? Math.abs((modalRect.left + modalRect.width / 2) - window.innerWidth / 2) : 9999;
      const modalCenterOffsetY = modalRect
        ? Math.abs((modalRect.top + modalRect.height / 2) - (36 + (window.innerHeight - 36) / 2))
        : 9999;
      const modalLeft = modalRect ? Math.round(modalRect.left) : -1;
      const modalTop = modalRect ? Math.round(modalRect.top) : -1;
      closedSr.querySelector('button[data-field="provider"][data-value="local-llm"]').click();
      const modelInp = closedSr.querySelector('input[data-field="llmModel"]');
      modelInp.value = 'gemma3:12b';
      modelInp.dispatchEvent(new Event('input'));
      closedSr.querySelector('button[data-action-id="save-settings"]').click();
      await new Promise((r) => setTimeout(r, 80));
      const labelAfterModalSave = sbMap.get('ko-translator').label;

      // Shift+click instant toggle without passing MouseEvent to onClick
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
      sbMap.get('ko-translator').onClick({ sessionId: 's1' });
      await new Promise((r) => setTimeout(r, 80));
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', shiftKey: false }));
      const labelAfterShiftToggle = sbMap.get('ko-translator').label;

      document.getElementById('e2e-result').textContent = JSON.stringify({
        legacyStatusbarRegisterCalls,
        initialLabel,
        modalOpened,
        hostShadowExposed,
        switchCount,
        legacyCheckboxCount,
        hasDuplicateEnabledSwitch,
        modalLeft,
        modalTop,
        modalCenterOffsetX: Math.round(modalCenterOffsetX * 10) / 10,
        modalCenterOffsetY: Math.round(modalCenterOffsetY * 10) / 10,
        savedCount: saved.length,
        firstSavedProvider: saved[0] && saved[0].provider,
        firstSavedModel: saved[0] && saved[0].llmConfig && saved[0].llmConfig.model,
        labelAfterModalSave,
        secondSavedProvider: saved[1] && saved[1].provider,
        labelAfterShiftToggle,
      });
    })();
  </script>
</body>
</html>`;

    const wrappedBundle = `(function(addonHost){\nvar module = { exports: {} }; var exports = module.exports;\n${bundleSrc}\nif (typeof module.exports.setup === 'function') { module.exports.setup(addonHost); }\n})(window.__mockAddonHost);\n`;
    const server = http.createServer((req, res) => {
      if (req.url === '/renderer-wrapped.js') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
        res.end(wrappedBundle);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address();
      const dumped = await runChromeDumpDom(CHROME_BIN, `http://127.0.0.1:${port}/`);
      const m = dumped.match(/<pre id="e2e-result">([\s\S]*?)<\/pre>/);
      assert.ok(m, 'Chromium output must contain #e2e-result');
      const result = JSON.parse(m[1].replace(/&quot;/g, '"'));
      assert.equal(result.legacyStatusbarRegisterCalls, 0, 'v6.1.0 must ignore legacy window.statusbarAddons');
      assert.equal(result.initialLabel, '번역:구글');
      assert.equal(result.modalOpened, true);
      assert.equal(result.hostShadowExposed, false, 'Closed Shadow DOM must keep shadowRoot opaque (null)');
      assert.equal(result.switchCount, 4, 'All 4 popup toggles must render as role="switch" slide switches');
      assert.equal(result.legacyCheckboxCount, 0, 'Zero legacy checkboxes may remain in the popup');
      assert.equal(result.hasDuplicateEnabledSwitch, false, 'Duplicate enabled checkbox must remain merged');
      assert.ok(result.modalLeft > 100, `modal must be horizontally centered, got left=${result.modalLeft}`);
      assert.ok(result.modalTop >= 36, `modal must stay below 36px titlebar, got top=${result.modalTop}`);
      assert.ok(result.modalCenterOffsetX <= 2, `horizontal center offset too large: ${result.modalCenterOffsetX}`);
      assert.ok(result.modalCenterOffsetY <= 2, `vertical center offset too large: ${result.modalCenterOffsetY}`);
      assert.equal(result.savedCount, 2);
      assert.equal(result.firstSavedProvider, 'local-llm');
      assert.equal(result.firstSavedModel, 'gemma3:12b');
      assert.equal(result.labelAfterModalSave, '번역:LLM');
      assert.equal(result.secondSavedProvider, 'google-translate');
      assert.equal(result.labelAfterShiftToggle, '번역:구글');
      console.log(
        JSON.stringify({
          chromiumQuickSettingsVerified: true,
          chromeBin: path.basename(CHROME_BIN),
          ...result,
        })
      );
    } finally {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close();
    }
  }));
