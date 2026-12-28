'use strict';

/**
 * Real Headless Chromium (Blink CSS Engine + V8) End-to-End Verification.
 *
 * Verifies:
 * 1. Native modular `src/` bundle executes in Chromium:
 *    - Translates a real `.cursor-edit` Thinking block into `.agy-ko-thought-wrap` (`data-agy-ko-ready="1"`).
 *    - Localizes static UI (`Settings` -> `설정`, `Thinking` -> `생각하는 중`, `Thought for 5s` -> `5초 동안 생각함`).
 *    - Strictly excludes code/diff/syntax/monospace selectors AND lowercase `<svg>`/`<math>` under Blink's real CSS engine.
 * 2. Modular `src/` bundle under real Extenra v6.1.0 `ui-schema-renderer.js` (Closed Shadow DOM):
 *    - Registers statusbar button (`번역:구글`), opens Tier-2 Declarative Quick Settings Modal with official
 *      Extenra v6.1.0 `variant`/`tone`/`alert` live-region contracts, verifies zero horizontal overflow even with
 *      an 80-char spaceless custom provider label, switches to `local-llm`, persists via `settingsBridge.save`,
 *      updates button label to `번역:LLM`, and toggles back to `google-translate` via `Shift+click`.
 */

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('E2E');
const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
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

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
  });
}

async function withChromeCdpSession(chromeBin, fn) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ko-cdp-e2e-'));
  const child = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-sync',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let ws = null;
  try {
    const port = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const timer = setTimeout(() => reject(new Error(`Chrome CDP startup timeout: ${stderrBuf}`)), 15000);
      const onData = (chunk) => {
        stderrBuf += String(chunk);
        const match = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (match) {
          clearTimeout(timer);
          child.stderr.off('data', onData);
          resolve(Number(match[1]));
        }
      };
      child.stderr.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome exited prematurely (${code}): ${stderrBuf}`));
      });
    });

    let pageTarget = null;
    for (let i = 0; i < 30; i += 1) {
      const targets = await httpGetJson(`http://127.0.0.1:${port}/json/list`);
      pageTarget = Array.isArray(targets)
        ? targets.find((t) => t && t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string')
        : null;
      if (pageTarget) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!pageTarget) throw new Error('Chrome CDP page target not found');

    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', (ev) => reject(new Error(String(ev && ev.message || 'CDP WebSocket error'))), { once: true });
    });

    let nextId = 1;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
        else entry.resolve(msg.result);
      }
    });

    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject, method });
      ws.send(JSON.stringify({ id, method, params }));
    });

    const evalJson = async (expression) => {
      const res = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res && res.exceptionDetails) {
        const desc =
          (res.exceptionDetails.exception && res.exceptionDetails.exception.description) ||
          res.exceptionDetails.text ||
          'Runtime.evaluate exception';
        throw new Error(desc);
      }
      return res && res.result ? res.result.value : undefined;
    };

    const clickPoint = async (pt, modifiers = 0) => {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, modifiers });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1, modifiers });
    };

    await send('Page.enable');
    await send('Runtime.enable');
    return await fn({ send, evalJson, clickPoint });
  } finally {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.close();
    }
    if (!child.killed) {
      child.kill();
    }
    await new Promise((r) => {
      const timer = setTimeout(r, 1500);
      child.once('exit', () => { clearTimeout(timer); r(); });
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
        break;
      } catch (_err) {
        await new Promise((r) => setTimeout(r, 80));
      }
    }
  }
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
  'Real Chromium Blink CSS + V8: modular src/ bundle translates Thinking + UI while preserving code/diff selectors and lowercase <svg>/<math>',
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
    <svg><text id="svg-no-attr">File</text></svg>
    <math><mi id="math-no-attr">Run</mi></math>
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
          `Real Chromium Blink CSS must exclude protected code/diff element #d42-${i} from translation`
        );
      }
      assert.match(dumped, /id="svg-no-attr"[^>]*>File</, 'Real Chromium Blink DOM must preserve attribute-less <svg> text');
      assert.match(dumped, /id="math-no-attr"[^>]*>Run</, 'Real Chromium Blink DOM must preserve attribute-less <math> text');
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
          protectedSelectorsVerified: 11,
          svgMathPreserved: true,
        })
      );
    } finally {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close();
    }
  }));

  test(
    'Real Chromium + Extenra v6.1.0 Tier-2 Renderer: setup(ctx) statusbar, official variant/live-region/overflow contracts, saveSettings, and Shift+click toggle',
    { skip: CHROME_SKIP_REASON },
    veridgerCase('ANTIGRAVITY_KO_TRANSLATOR-TC-E2E-0002', async () => {
    assert.ok(
      CHROME_BIN,
      'Chrome/Chromium binary is required in CI (fail-closed: set CHROME_PATH or install chromium)'
    );
    const repoRoot = path.resolve(__dirname, '..', '..');
    const extenraKernelPath = path.resolve(repoRoot, '..', 'extenra', 'packages', 'sdk', 'dist', 'kernel-bundle.cjs');
    const extenraHarnessPath = path.resolve(repoRoot, '..', 'extenra', 'packages', 'sdk', 'dist', 'test-harness-browser.js');
    const hasExtenraKernel = fs.existsSync(extenraKernelPath) && fs.existsSync(extenraHarnessPath);
    if (IS_CI && !hasExtenraKernel) {
      assert.fail(`Extenra v6.1.0 kernel-bundle.cjs & test-harness-browser.js are required in CI at ${extenraKernelPath}`);
    }
    const extenraKernelSrc = hasExtenraKernel ? fs.readFileSync(extenraKernelPath, 'utf8') : null;
    const extenraHarnessSrc = hasExtenraKernel ? fs.readFileSync(extenraHarnessPath, 'utf8') : null;
    const manifestObj = JSON.parse(fs.readFileSync(path.join(repoRoot, 'addon-manifest.v4.json'), 'utf8'));
    const bundleSrc = emitModularBundleForBrowser().source;
    const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Quick Settings E2E</title><style>*, ::before, ::after { box-sizing: border-box; margin: 0; padding: 0; }</style></head>
<body>
  <pre id="e2e-result">PENDING</pre>
  <script>
    const __capturedClosedShadows = [];
    const __origAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = __origAttachShadow.call(this, init);
      if (init && init.mode === 'closed') {
        __capturedClosedShadows.push({ host: this, shadow: sr });
      }
      return sr;
    };
  </script>
  ${hasExtenraKernel ? '<script src="/extenra-kernel.js"></script><script src="/extenra-harness.js"></script>' : ''}
  <script>
    const saved = [];
    const longCustomLabel = '매우긴공백없는커스텀번역프로바이더라벨테스트0123456789ABCDEF0123456789ABCDEF0123456789';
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
        llmConfig: { baseUrl: 'http://127.0.0.1:11434', model: 'gemma3:4b', apiFormat: 'ollama', timeoutMs: 15000 },
        customProviders: [
          {
            id: 'custom-long',
            label: longCustomLabel,
            endpointUrl: 'http://127.0.0.1:11434/api/chat',
            method: 'POST',
            bodyTemplate: { text: '{{text}}' },
            responsePath: 'text'
          }
        ]
      }
    };
    let legacyStatusbarRegisterCalls = 0;
    window.statusbarAddons = {
      register() { legacyStatusbarRegisterCalls += 1; },
      unregister() {}
    };
    const MANIFEST = ${JSON.stringify(manifestObj)};
    const ALLOWED_VARIANTS = new Set(['default', 'primary', 'success', 'warning', 'danger']);
    const ALLOWED_TONES = new Set(['default', 'muted']);

    function collectSchemaContractViolations(node, out = []) {
      if (!node || typeof node !== 'object') return out;
      if (node.variant !== undefined && !ALLOWED_VARIANTS.has(node.variant)) {
        out.push({ id: node.id, attr: 'variant', value: node.variant });
      }
      if (node.tone !== undefined && !ALLOWED_TONES.has(node.tone)) {
        out.push({ id: node.id, attr: 'tone', value: node.tone });
      }
      if (Array.isArray(node.children)) {
        for (const ch of node.children) collectSchemaContractViolations(ch, out);
      }
      return out;
    }

    function findNodeById(node, id) {
      if (!node || typeof node !== 'object') return null;
      if (node.id === id) return node;
      if (Array.isArray(node.children)) {
        for (const ch of node.children) {
          const hit = findNodeById(ch, id);
          if (hit) return hit;
        }
      }
      return null;
    }

    let __realKernel = null;
    let __realHarness = null;
    let __hostToken = 'e2e-host-token-0123456789abcdef';
    let __fallbackSbMap = new Map();
    let __fallbackCapturedOpenModalOpts = null;
    let __fallbackOverlayCtrl = null;

    if (window.__extenraKernel && window.__extenraHarness) {
      __realKernel = window.__extenraKernel.createRendererKernel(document, window);
      const hostBridge = {
        docGenId: 1,
        profileId: 'antigravity-desktop',
        setPortalClaim: () => true,
        reportError: () => {},
        ping: () => true,
        saveSettings: async (pluginId, rawJson) => {
          const parsed = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
          saved.push(parsed);
          currentSnap = { status: 'ok', revision: saved.length + 1, data: JSON.parse(JSON.stringify(parsed)) };
          __realKernel.pushPluginSettings(pluginId, currentSnap, __hostToken);
          return { ok: true, reason: null, snapshot: currentSnap };
        },
        openExternal: async () => ({ ok: true }),
      };
      __realKernel.boot({
        docGenId: 1,
        hostToken: __hostToken,
        hostVersion: '6.1.0',
        hostProfileId: 'antigravity-desktop',
        surface: 'desktop',
        hostBridge,
      });
      __realHarness = window.__extenraHarness.createKernelTestHarness(__realKernel, __hostToken);
      const pluginMeta = {
        pluginId: MANIFEST.pluginId,
        displayName: MANIFEST.displayName,
        version: MANIFEST.version,
        sourceSchemaVersion: 4,
        trustLevel: 'trusted',
        hasSettingsBridge: true,
        hasConfigBridge: false,
        configScopes: [],
        permissions: MANIFEST.permissions,
        uiSlots: MANIFEST.uiSlots,
        isolation: MANIFEST.isolation,
      };
      window.__e2eHostCtx = __realKernel.createPluginHandle(pluginMeta, __hostToken, currentSnap);
    } else {
      const listeners = new Set();
      window.__e2eHostCtx = {
        apiVersion: 3,
        meta: { pluginId: MANIFEST.pluginId, displayName: MANIFEST.displayName, version: MANIFEST.version, trustLevel: 'trusted', sourceSchemaVersion: 4 },
        env: { surface: 'desktop', hostVersion: '6.1.0', capabilities: { hasSettingsBridge: true } },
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
            const entry = { id: spec.id, label: typeof spec.getLabel === 'function' ? spec.getLabel() : spec.label, onClick: spec.onClick, getLabel: spec.getLabel };
            __fallbackSbMap.set(spec.id, entry);
            return {
              id: spec.id,
              update(patch) { if (patch && typeof patch.label === 'string') entry.label = patch.label; else if (typeof entry.getLabel === 'function') entry.label = entry.getLabel(); },
              dispose() { __fallbackSbMap.delete(spec.id); }
            };
          },
          registerSettingsPage() { return { update() {}, dispose() {} }; },
          registerCommand() { return { update() {}, dispose() {} }; },
          openModal(opts = {}) {
            __fallbackCapturedOpenModalOpts = opts;
            let curTree = opts.tree;
            let curState = { ...(opts.state || {}) };
            __fallbackOverlayCtrl = { getTree: () => curTree, getState: () => curState, opts };
            return {
              overlayId: 'contract-modal',
              element: null,
              bodyEl: null,
              getElementById: () => null,
              update(nextTree, nextState) { if (nextTree) curTree = nextTree; if (nextState) curState = { ...nextState }; },
              close() { __fallbackOverlayCtrl = null; if (opts.onClose) opts.onClose(); }
            };
          }
        },
        lifecycle: { onDispose() {} }
      };
    }
  </script>
  <script src="/renderer-wrapped.js"></script>
  <script>
    (async () => {
      try {
      if (__realHarness) {
        const items0 = __realHarness.getStatusItems();
        const initialLabel = items0[0] && items0[0].label;
        const invokeRes = __realHarness.invokeStatusItem('ko-thought-translator', 'ko-translator');
        await new Promise((r) => setTimeout(r, 40));

        const overlays = __realHarness.getOverlays();
        const ov = overlays[0];
        const modalEntry = __capturedClosedShadows.find((entry) => entry.shadow && entry.shadow.querySelector('.ag-ui-shell'));
        const sr = modalEntry ? modalEntry.shadow : null;
        const shell = sr ? sr.querySelector('.ag-ui-shell') : null;
        const bodyEl = sr ? sr.querySelector('.ag-ui-body') : null;

        let realRendererMetrics = null;
        if (sr && shell && bodyEl) {
          // Verify narrow 320px reflow with 80-char spaceless custom provider label
          const prevW = shell.style.width;
          const prevMaxW = shell.style.maxWidth;
          shell.style.width = '304px';
          shell.style.maxWidth = '304px';
          await new Promise((r) => setTimeout(r, 20));
          const shellRect = shell.getBoundingClientRect();
          const segBtns = Array.from(sr.querySelectorAll('.ag-segmented-btn'));
          const maxBtnRight = segBtns.reduce((m, el) => Math.max(m, el.getBoundingClientRect().right), 0);
          const allVariantEls = Array.from(sr.querySelectorAll('[data-variant]'));
          const invalidVariantAttrs = allVariantEls
            .map((el) => el.getAttribute('data-variant'))
            .filter((v) => v && !ALLOWED_VARIANTS.has(v));
          const allToneEls = Array.from(sr.querySelectorAll('[data-tone]'));
          const invalidToneAttrs = allToneEls
            .map((el) => el.getAttribute('data-tone'))
            .filter((v) => v && !ALLOWED_TONES.has(v));
          const statusBadgeEl = sr.querySelector('[data-node-id="qs-status-badge"], .ag-badge');
          const alerts = Array.from(sr.querySelectorAll('.ag-alert'));
          const liveRoles = alerts.map((el) => el.getAttribute('role'));

          realRendererMetrics = {
            invokeOk: invokeRes && invokeRes.ok === true,
            shadowRootOpaque: modalEntry.host.shadowRoot === null,
            overlayElementOpaque: (ov && (ov.element ?? null)) === null && (ov && (ov.bodyEl ?? null)) === null,
            bodyOverflowPx: Math.max(0, bodyEl.scrollWidth - bodyEl.clientWidth),
            segOverflowPx: Math.max(0, Math.round(maxBtnRight - shellRect.right)),
            invalidVariantAttrs,
            invalidToneAttrs,
            statusBadgeVariantAttr: statusBadgeEl ? statusBadgeEl.getAttribute('data-variant') : null,
            alertLiveRegionCount: liveRoles.filter((r) => r === 'status' || r === 'alert').length,
          };
          shell.style.width = prevW;
          shell.style.maxWidth = prevMaxW;
          // Wait for Extenra placement-engine ResizeObserver + rAF sync to settle dialog position
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }

        const waitFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const findShadowTarget = (kind) => {
          if (!sr) return null;
          if (kind === 'local-llm') {
            return Array.from(sr.querySelectorAll('.ag-segmented-btn')).find((b) => b.textContent.trim() === '로컬 LLM') || null;
          }
          if (kind === 'model-input') {
            return Array.from(sr.querySelectorAll('input')).find((inp) => inp.value === 'gemma3:4b' || (inp.placeholder && inp.placeholder.includes('gemma3'))) || null;
          }
          if (kind === 'save-btn') {
            return Array.from(sr.querySelectorAll('button')).find((b) => b.textContent.trim() === '저장 및 적용') || null;
          }
          return null;
        };

        const isVisibleInShadow = (el) => {
          if (!el || el.closest('[hidden]')) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };

        window.__e2eCdp = {
          ready: true,
          initialLabel,
          legacyStatusbarRegisterCalls,
          realRendererMetrics,
          async getCenterPoint(kind) {
            const el = findShadowTarget(kind);
            if (!isVisibleInShadow(el)) return null;
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            await waitFrames();
            if (!isVisibleInShadow(el)) return null;
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          },
          selectModelInputAll() {
            const el = findShadowTarget('model-input');
            if (!isVisibleInShadow(el)) return false;
            el.focus();
            el.select();
            return true;
          },
          getModelInputValue() {
            const el = findShadowTarget('model-input');
            return el ? el.value : null;
          },
          getStatus() {
            const label = (__realHarness.getStatusItems()[0] || {}).label;
            return {
              savedCount: saved.length,
              firstSavedProvider: saved[0] && saved[0].provider,
              firstSavedModel: saved[0] && saved[0].llmConfig && saved[0].llmConfig.model,
              secondSavedProvider: saved[1] && saved[1].provider,
              label,
            };
          },
          async triggerShiftToggle() {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
            __realHarness.invokeStatusItem('ko-thought-translator', 'ko-translator', { shiftKey: true });
            await new Promise((r) => setTimeout(r, 80));
            window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', shiftKey: false }));
            return window.__e2eCdp.getStatus();
          },
        };
      } else {
        const btn0 = __fallbackSbMap.get('ko-translator');
        const initialLabel = btn0 ? btn0.label : null;
        btn0.onClick({ sessionId: 's1' });
        const tree = __fallbackOverlayCtrl ? __fallbackOverlayCtrl.getTree() : null;
        const schemaViolations = collectSchemaContractViolations(tree);
        const statusBadge = findNodeById(tree, 'qs-status-badge');
        __fallbackCapturedOpenModalOpts.onChange({ field: 'provider', value: 'local-llm' });
        __fallbackCapturedOpenModalOpts.onChange({ field: 'llmModel', value: 'gemma3:12b' });
        __fallbackCapturedOpenModalOpts.onAction({ actionId: 'save-settings' });
        await new Promise((r) => setTimeout(r, 80));
        const labelAfterModalSave = __fallbackSbMap.get('ko-translator').label;

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
        __fallbackSbMap.get('ko-translator').onClick({ sessionId: 's1' });
        await new Promise((r) => setTimeout(r, 80));
        window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', shiftKey: false }));
        const labelAfterShiftToggle = __fallbackSbMap.get('ko-translator').label;

        document.getElementById('e2e-result').textContent = JSON.stringify({
          mode: 'contract-fallback',
          legacyStatusbarRegisterCalls,
          initialLabel,
          schemaViolations,
          statusBadgeVariant: statusBadge && statusBadge.variant,
          savedCount: saved.length,
          firstSavedProvider: saved[0] && saved[0].provider,
          firstSavedModel: saved[0] && saved[0].llmConfig && saved[0].llmConfig.model,
          labelAfterModalSave,
          secondSavedProvider: saved[1] && saved[1].provider,
          labelAfterShiftToggle,
        });
      }
      } catch (e2eErr) {
        document.getElementById('e2e-result').textContent = JSON.stringify({ error: String(e2eErr && e2eErr.stack || e2eErr) });
      }
    })();
  </script>
</body>
</html>`;

    const wrappedKernel = extenraKernelSrc
      ? `(function(){\nvar module = { exports: {} }; var exports = module.exports;\n${extenraKernelSrc}\nwindow.__extenraKernel = module.exports;\n})();\n`
      : '';
    const wrappedHarness = extenraHarnessSrc
      ? `(function(){\nvar module = { exports: {} }; var exports = module.exports;\n${extenraHarnessSrc}\nwindow.__extenraHarness = module.exports;\n})();\n`
      : '';
    const wrappedBundle = `(function(addonHost){\nvar module = { exports: {} }; var exports = module.exports;\n${bundleSrc}\nif (typeof module.exports.setup === 'function') { module.exports.setup(addonHost); }\n})(window.__e2eHostCtx);\n`;
    const server = http.createServer((req, res) => {
      if (req.url === '/extenra-kernel.js') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
        res.end(wrappedKernel);
        return;
      }
      if (req.url === '/extenra-harness.js') {
        res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' });
        res.end(wrappedHarness);
        return;
      }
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
      let result;
      if (hasExtenraKernel) {
        result = await withChromeCdpSession(CHROME_BIN, async ({ send, evalJson, clickPoint }) => {
          await send('Page.bringToFront');
          await send('Emulation.setDeviceMetricsOverride', {
            width: 1280,
            height: 900,
            deviceScaleFactor: 1,
            mobile: false,
          });
          await send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
          let readyState = null;
          for (let i = 0; i < 60; i += 1) {
            readyState = await evalJson(`(() => {
              if (window.__e2eCdp && window.__e2eCdp.ready) {
                return {
                  ready: true,
                  initialLabel: window.__e2eCdp.initialLabel,
                  legacyStatusbarRegisterCalls: window.__e2eCdp.legacyStatusbarRegisterCalls,
                  realRendererMetrics: window.__e2eCdp.realRendererMetrics,
                };
              }
              const pre = document.getElementById('e2e-result');
              if (pre && pre.textContent && pre.textContent !== 'PENDING') {
                try { return JSON.parse(pre.textContent); } catch (_e) { return { error: pre.textContent }; }
              }
              return null;
            })()`);
            if (readyState) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          assert.ok(readyState, 'Real Extenra kernel CDP page must become ready');
          assert.equal(readyState.error, undefined, `Chromium CDP threw: ${readyState.error}`);

          // Real trusted click on '로컬 LLM' segmented button
          const localPt = await evalJson(`window.__e2eCdp.getCenterPoint('local-llm')`);
          assert.ok(localPt, 'local-llm segmented button must be visible inside closed ShadowRoot');
          await clickPoint(localPt);

          // Wait until Ollama model input becomes genuinely visible (width > 0, not hidden)
          let modelPt = null;
          for (let i = 0; i < 40; i += 1) {
            modelPt = await evalJson(`window.__e2eCdp.getCenterPoint('model-input')`);
            if (modelPt) break;
            await new Promise((r) => setTimeout(r, 25));
          }
          assert.ok(modelPt, 'Ollama model input must become visible after trusted click on local-llm');
          await clickPoint(modelPt);
          const selected = await evalJson(`window.__e2eCdp.selectModelInputAll()`);
          assert.equal(selected, true, 'Ollama model input must accept focus and selection');
          await send('Input.insertText', { text: 'gemma3:12b' });
          await new Promise((r) => setTimeout(r, 40));
          const typedModel = await evalJson(`window.__e2eCdp.getModelInputValue()`);
          assert.equal(typedModel, 'gemma3:12b', 'Trusted Input.insertText must update Ollama model input value');

          // Real trusted click on '저장 및 적용' button
          const savePt = await evalJson(`window.__e2eCdp.getCenterPoint('save-btn')`);
          assert.ok(savePt, 'save-settings button must be visible inside closed ShadowRoot');
          await clickPoint(savePt);

          let afterSave = null;
          for (let i = 0; i < 50; i += 1) {
            afterSave = await evalJson(`window.__e2eCdp.getStatus()`);
            if (afterSave && afterSave.savedCount >= 1) break;
            await new Promise((r) => setTimeout(r, 40));
          }

          // Shift+click instant toggle back to google-translate
          const afterShift = await evalJson(`window.__e2eCdp.triggerShiftToggle()`);
          return {
            mode: 'real-extenra-kernel',
            legacyStatusbarRegisterCalls: readyState.legacyStatusbarRegisterCalls,
            initialLabel: readyState.initialLabel,
            realRendererMetrics: readyState.realRendererMetrics,
            savedCount: afterShift.savedCount,
            firstSavedProvider: afterShift.firstSavedProvider,
            firstSavedModel: afterShift.firstSavedModel,
            labelAfterModalSave: afterSave.label,
            secondSavedProvider: afterShift.secondSavedProvider,
            labelAfterShiftToggle: afterShift.label,
          };
        });
      } else {
        const dumped = await runChromeDumpDom(CHROME_BIN, `http://127.0.0.1:${port}/`);
        const m = dumped.match(/<pre id="e2e-result">([\s\S]*?)<\/pre>/);
        assert.ok(m, 'Chromium output must contain #e2e-result');
        result = JSON.parse(m[1].replace(/&quot;/g, '"'));
      }
      assert.equal(result.error, undefined, `Chromium E2E threw: ${result.error}`);
      assert.equal(result.legacyStatusbarRegisterCalls, 0, 'v6.1.0 must ignore legacy window.statusbarAddons');
      assert.equal(result.initialLabel, '번역:구글');
      if (hasExtenraKernel) {
        assert.equal(result.mode, 'real-extenra-kernel');
        assert.ok(result.realRendererMetrics, 'real Extenra v6.1.0 kernel renderer metrics expected');
        assert.equal(result.realRendererMetrics.invokeOk, true);
        assert.equal(result.realRendererMetrics.shadowRootOpaque, true);
        assert.equal(result.realRendererMetrics.overlayElementOpaque, true);
        assert.equal(result.realRendererMetrics.bodyOverflowPx, 0, '320px narrow container must have 0 horizontal overflow even with 80-char custom provider label');
        assert.equal(result.realRendererMetrics.segOverflowPx, 0, 'segmented buttons must stay inside modal shell at 320px');
        assert.deepEqual(result.realRendererMetrics.invalidVariantAttrs, [], 'zero invalid data-variant attributes allowed');
        assert.deepEqual(result.realRendererMetrics.invalidToneAttrs, [], 'zero invalid data-tone attributes allowed');
        assert.equal(result.realRendererMetrics.statusBadgeVariantAttr, 'success');
        assert.ok(result.realRendererMetrics.alertLiveRegionCount >= 2, 'status/test results must render as ARIA live regions');
      } else {
        assert.deepEqual(result.schemaViolations, []);
        assert.equal(result.statusBadgeVariant, 'success');
      }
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
