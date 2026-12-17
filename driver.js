// Browser Pilot driver: a small, dependency-free Chrome DevTools Protocol client.
// It launches an isolated headless Chrome/Edge instance, drives one page, and
// keeps the latest page state for the right-sidebar live view.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DEFAULT_VIEWPORT = { width: 960, height: 700 };
const MAX_TEXT = 4000;
const MAX_ELEMENTS = 70;

/** Candidate browser executables, in preference order. */
export function findBrowserExecutable() {
  const env = process.env;
  const candidates = [];
  if (env.BROWSER_PILOT_EXECUTABLE) candidates.push(env.BROWSER_PILOT_EXECUTABLE);
  if (process.platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) {
      candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
      candidates.push(path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
      candidates.push(path.join(root, 'Chromium', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
    candidates.push('/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']) {
      for (const dir of (env.PATH || '').split(path.delimiter)) {
        if (dir) candidates.push(path.join(dir, name));
      }
    }
  }
  for (const candidate of candidates) {
    try { if (candidate && existsSync(candidate)) return candidate; } catch { /* ignore */ }
  }
  throw new Error('Browser Pilot could not find Chrome, Edge, or Chromium. Set BROWSER_PILOT_EXECUTABLE to a browser executable.');
}

/** Turn what the user typed into an http(s) URL, using a search engine for plain queries. */
export function normalizeAddress(input) {
  let text = String(input ?? '').trim();
  if (!text) throw new Error('A URL or search query is required.');
  // Strip a single pair of wrapping angle brackets, as pasted from Markdown.
  if (text.startsWith('<') && text.endsWith('>')) text = text.slice(1, -1).trim();
  if (/^localhost(:\d+)?([/?#]|$)/i.test(text)) text = 'http://' + text;
  if (/^http:\/\//i.test(text) || /^https:\/\//i.test(text)) {
    let url;
    try { url = new URL(text); } catch { throw new Error('That does not look like a valid URL: ' + input); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http:// and https:// pages are supported.');
    return url.href;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) throw new Error('Only http:// and https:// pages are supported.');
  const looksLikeHost = /^[^\s/]+\.[^\s/]+/.test(text) || /^localhost(:\d+)?([/?#]|$)/i.test(text);
  if (looksLikeHost) {
    try { return new URL('https://' + text).href; } catch { /* fall through to search */ }
  }
  const engine = /[\u3400-\u9fff]/.test(text) ? 'https://www.baidu.com/s?wd=' : 'https://www.bing.com/search?q=';
  return engine + encodeURIComponent(text);
}

/** One WebSocket JSON-RPC connection to a page target. */
class PageConnection {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.ws = null;
  }

  async open() {
    await new Promise((resolve, reject) => {
      let settled = false;
      let ws;
      try { ws = new WebSocket(this.wsUrl); } catch (error) { reject(error); return; }
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch { /* ignore */ }
        reject(new Error('Browser Pilot timed out connecting to Chrome DevTools.'));
      }, 15000);
      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.addEventListener('message', (event) => this._onMessage(event));
        ws.addEventListener('close', () => this._onClose());
        ws.addEventListener('error', () => { /* close follows; pending calls are rejected there */ });
        resolve();
      }, { once: true });
      ws.addEventListener('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('Could not connect to the browser DevTools endpoint.'));
      }, { once: true });
    });
  }

  _onMessage(event) {
    let message;
    try {
      const raw = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
      message = JSON.parse(raw);
    } catch { return; }
    if (message.id !== undefined) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message || 'Chrome DevTools protocol error');
        error.code = message.error.code;
        entry.reject(error);
      } else {
        entry.resolve(message.result);
      }
      return;
    }
    if (message.method) {
      const handlers = this.listeners.get(message.method);
      if (!handlers) return;
      for (const handler of [...handlers]) {
        try { handler(message.params || {}); } catch { /* event listeners must not break the channel */ }
      }
    }
  }

  _onClose() {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) entry.reject(new Error('The browser connection was closed.'));
    this.pending.clear();
    const handlers = this.listeners.get('$close');
    if (handlers) for (const handler of [...handlers]) { try { handler(); } catch { /* ignore */ } }
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(handler);
    return () => this.listeners.get(method)?.delete(handler);
  }

  waitFor(method, timeout = 15000) {
    return new Promise((resolve) => {
      let done = false;
      let off = () => {};
      let timer = null;
      const finish = (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        off();
        resolve(value);
      };
      off = this.on(method, (params) => finish(params));
      timer = setTimeout(() => finish(null), timeout);
    });
  }

  send(method, params = {}, timeout = 30000) {
    if (this.closed || !this.ws) return Promise.reject(new Error('The browser connection is not open.'));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error('Browser operation timed out: ' + method));
      }, timeout);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.ws?.close(); } catch { /* ignore */ }
    for (const entry of this.pending.values()) entry.reject(new Error('The browser connection was closed.'));
    this.pending.clear();
  }
}

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
};

function jpegDimensions(buffer) {
  if (!buffer || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { offset += 2; continue; }
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) break;
    const isFrame = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
    if (isFrame) return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    offset += 2 + length;
  }
  return null;
}

export function normalizeKey(name) {
  const raw = String(name ?? '').trim();
  if (!raw) throw new Error('A key name is required (for example Enter, Tab, Escape, ArrowDown).');
  const lower = raw.toLowerCase();
  const aliases = {
    enter: 'Enter', return: 'Enter', tab: 'Tab', esc: 'Escape', escape: 'Escape',
    backspace: 'Backspace', delete: 'Delete', del: 'Delete',
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
    home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', space: 'Space', ' ': 'Space',
  };
  const canonical = KEY_DEFS[raw] ? raw : (aliases[lower] || null);
  if (canonical) return KEY_DEFS[canonical];
  if ([...raw].length === 1) {
    const ch = raw;
    const upper = ch.toUpperCase();
    const isDigit = /[0-9]/.test(ch);
    const isLetter = /[a-z]/i.test(ch);
    const vk = isDigit ? ch.charCodeAt(0) : isLetter ? upper.charCodeAt(0) : 0;
    return { key: ch, code: isDigit ? 'Digit' + ch : isLetter ? 'Key' + upper : '', vk, text: ch };
  }
  throw new Error('Unsupported key: ' + raw + '. Try Enter, Tab, Escape, Backspace, Delete, or an arrow key.');
}

export function snapshotExpression() {
  return `(() => {
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const isVisible = (el) => {
      if (!el || typeof el.getBoundingClientRect !== 'function') return false;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const st = getComputedStyle(el);
      if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) return false;
      return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    };
    const esc = (v) => CSS.escape(String(v));
    const cssPath = (el) => {
      const parts = [];
      let node = el;
      while (node && node.nodeType === 1 && parts.length < 8) {
        if (node.id) { parts.unshift('#' + esc(node.id)); break; }
        const tag = node.tagName.toLowerCase();
        let part = tag;
        const parent = node.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter(c => c.tagName === node.tagName);
          if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
        }
        parts.unshift(part);
        node = parent;
      }
      return parts.join(' > ');
    };
    const describe = (el) => {
      const tag = el.tagName.toLowerCase();
      const type = String(el.getAttribute('type') || (tag === 'input' ? 'text' : '')).toLowerCase();
      let name = norm(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('placeholder') || el.getAttribute('alt') || el.innerText || '');
      if (!name && tag === 'input' && ['submit', 'button', 'reset'].includes(type)) name = norm(el.value);
      if (name.length > 80) name = name.slice(0, 77) + '...';
      const item = { tag };
      if (tag === 'input' || tag === 'button' || tag === 'select') item.type = type || tag;
      if (el.disabled) item.disabled = true;
      if (name) item.name = name;
      if (tag === 'input' || tag === 'textarea') {
        if (type !== 'password' && type !== 'hidden') { const val = norm(el.value); if (val) item.value = val.slice(0, 60); }
        if (type === 'checkbox' || type === 'radio') item.checked = !!el.checked;
      }
      if (tag === 'a') { const href = el.getAttribute('href'); if (href) item.href = href.slice(0, 160); }
      item.selector = cssPath(el);
      return item;
    };
    const selectorList = 'a[href],button,input:not([type="hidden"]),textarea,select,summary,[role="button"],[role="link"],[role="textbox"],[role="searchbox"],[role="combobox"],[role="checkbox"],[role="radio"],[role="switch"],[role="tab"],[role="menuitem"],[contenteditable="true"],[onclick]';
    const seen = new Set();
    const elements = [];
    for (const el of document.querySelectorAll(selectorList)) {
      if (seen.has(el) || !isVisible(el)) continue;
      seen.add(el);
      if (elements.length >= ${MAX_ELEMENTS}) break;
      elements.push(describe(el));
    }
    const fullText = norm(document.body ? document.body.innerText : '');
    return {
      url: location.href, title: document.title || '', ready: document.readyState,
      viewport: { width: innerWidth, height: innerHeight }, scroll: { x: Math.round(scrollX), y: Math.round(scrollY) },
      text: fullText.slice(0, ${MAX_TEXT}), textLength: fullText.length, elements,
    };
  })()`;
}

export function findCenterExpression({ selector, text }) {
  return `(() => {
    const selector = ${JSON.stringify(selector ?? null)};
    const wanted = ${JSON.stringify(text ?? null)};
    const norm = (s) => String(s == null ? '' : s).replace(/\\s+/g, ' ').trim();
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const st = getComputedStyle(el);
      return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
    };
    let el = null;
    if (selector) {
      const list = Array.from(document.querySelectorAll(selector));
      el = list.find(visible) || list[0] || null;
      if (!el) return { ok: false, reason: 'No element matches selector: ' + selector };
    } else if (wanted != null) {
      const candidates = Array.from(document.querySelectorAll('a,button,[role="button"],[role="link"],[role="tab"],[role="menuitem"],summary,input[type="submit"],input[type="button"]')).filter(visible);
      const label = (e) => norm(e.innerText || e.value || e.getAttribute('aria-label') || e.getAttribute('title') || '');
      const target = norm(wanted);
      el = candidates.find(e => label(e) === target) || candidates.find(e => label(e).includes(target)) || null;
      if (!el) return { ok: false, reason: 'No visible clickable element has text: ' + wanted };
    } else {
      return { ok: false, reason: 'Element target missing' };
    }
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return { ok: false, reason: 'The target element has no visible box.' };
    return { ok: true, x: r.left + r.width / 2, y: r.top + r.height / 2, tag: el.tagName.toLowerCase() };
  })()`;
}

export function focusExpression(selector, clear) {
  return `(() => {
    const selector = ${JSON.stringify(selector)};
    const shouldClear = ${JSON.stringify(!!clear)};
    const el = document.querySelector(selector);
    if (!el) return { ok: false, reason: 'No element matches selector: ' + selector };
    el.scrollIntoView({ block: 'center', inline: 'nearest' });
    try { el.focus({ preventScroll: true }); } catch { el.focus(); }
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      if (shouldClear && !el.disabled && !el.readOnly) {
        const proto = tag === 'input' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        try { if (setter) setter.call(el, ''); else el.value = ''; } catch { el.value = ''; }
        try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch { /* ignore */ }
      }
      try { if (shouldClear && typeof el.select === 'function') el.select(); } catch { /* ignore */ }
      try { el.focus({ preventScroll: true }); } catch { /* ignore */ }
      return { ok: true, tag, type: el.type || '' };
    }
    if (el.isContentEditable) {
      if (shouldClear) {
        try { const range = document.createRange(); range.selectNodeContents(el); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range); } catch { /* ignore */ }
      }
      return { ok: true, tag, type: 'contenteditable' };
    }
    return { ok: false, reason: 'The element is not a text field: ' + tag };
  })()`;
}

export class BrowserPilot {
  constructor({ logger = null } = {}) {
    this.logger = logger;
    this.instanceId = randomUUID();
    this.page = null;
    this.child = null;
    this.profileDir = null;
    this.viewport = { ...DEFAULT_VIEWPORT };
    this.generation = 0;
    this.mainFrameId = null;
    this.launching = null;
    this.disposed = false;
    this._lastCapture = null;
    this._captureInFlight = null;
    this.state = {
      active: false, generation: 0, url: '', title: '', loading: false,
      canGoBack: false, canGoForward: false, lastAction: '', error: '',
      updatedAt: Date.now(), viewport: { ...this.viewport },
    };
  }

  getState() {
    return {
      ...this.state,
      instanceId: this.instanceId,
      active: Boolean(this.page && !this.page.closed && this.child && this.child.exitCode === null),
      viewport: { ...this.viewport },
      frame: this._lastCapture ? { ...this._lastCapture } : null,
    };
  }

  _mark(extra = {}) {
    this.state.updatedAt = Date.now();
    Object.assign(this.state, extra);
    this.state.viewport = { ...this.viewport };
  }

  _result(action, message, extra = {}) {
    return {
      ok: true, action, message,
      url: this.state.url, title: this.state.title,
      instanceId: this.instanceId, generation: this.state.generation, viewport: { ...this.viewport },
      ...extra,
    };
  }

  async _evaluate(expression, { timeout = 15000, awaitPromise = false, userGesture = false } = {}) {
    if (!this.page || this.page.closed) throw new Error('No browser page is open. Call browser_pilot with action "open" first.');
    const result = await this.page.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise, userGesture, includeCommandLineAPI: false,
    }, timeout);
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      const text = details.exception?.description || details.text || 'Page script failed.';
      throw new Error('Page script error: ' + text);
    }
    return result.result?.value;
  }

  async ensureBrowser() {
    if (this.disposed) throw new Error('Browser Pilot has been disposed.');
    if (this.page && !this.page.closed) return this.page;
    if (this.launching) return this.launching;
    this.launching = this._launch().finally(() => { this.launching = null; });
    return this.launching;
  }

  async _launch() {
    const executable = findBrowserExecutable();
    const profileDir = mkdtempSync(path.join(tmpdir(), 'dsh-browser-pilot-'));
    this.profileDir = profileDir;
    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      '--remote-allow-origins=*',
      '--user-data-dir=' + profileDir,
      '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-sync',
      '--disable-extensions', '--disable-default-apps', '--disable-popup-blocking',
      '--disable-blink-features=AutomationControlled',
      '--disable-features=Translate,MediaRouter,OptimizationHints,msEdgeTranslate',
      '--window-size=' + this.viewport.width + ',' + this.viewport.height,
      '--lang=zh-CN',
      'about:blank',
    ];
    let child;
    let spawnError = null;
    const childEnv = { ...process.env };
    // The test harness may run this driver with Electron's Node switch set;
    // never pass Electron-only switches on to the Chrome process it starts.
    for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'ELECTRON_ENABLE_LOGGING']) delete childEnv[key];
    try {
      child = spawn(executable, args, { stdio: 'ignore', windowsHide: true, env: childEnv });
    } catch (error) {
      this.profileDir = null;
      try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
      throw new Error('Could not start the browser: ' + (error?.message || error));
    }
    child.once('error', (error) => { spawnError = error; });
    child.once('exit', (code, signal) => this._onChildExit(child, code, signal));
    this.child = child;
    this._lastCapture = null;
    this._captureInFlight = null;
    this._mark({ loading: false, error: '' });

    const cleanupFailedLaunch = async (message) => {
      if (this.child === child) this.child = null;
      try { if (child.exitCode === null) child.kill(); } catch { /* ignore */ }
      try { this.page?.close(); } catch { /* ignore */ }
      this.page = null;
      this._mark({ active: false, loading: false });
      await sleep(250);
      try { rmSync(profileDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 }); } catch { /* ignore */ }
      if (this.profileDir === profileDir) this.profileDir = null;
      throw new Error(message);
    };

    const portFile = path.join(profileDir, 'DevToolsActivePort');
    let content = '';
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (this.child !== child || child.exitCode !== null || spawnError) {
        return cleanupFailedLaunch('The browser process exited before it was ready' + (spawnError ? ': ' + spawnError.message : ` (exit code ${child.exitCode}).`));
      }
      try { content = readFileSync(portFile, 'utf8').trim(); } catch { /* not written yet */ }
      if (content) break;
      await sleep(80);
    }
    if (!content) return cleanupFailedLaunch('The browser took too long to start (timed out waiting for Chrome DevTools).');
    const port = Number(content.split(/\r?\n/)[0]);
    if (!Number.isInteger(port) || port <= 0) return cleanupFailedLaunch('Chrome returned an invalid debugging port.');

    let targets = null;
    for (let i = 0; i < 80; i++) {
      if (this.child !== child || child.exitCode !== null) return cleanupFailedLaunch('The browser process exited while connecting.');
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`);
        if (response.ok) { targets = await response.json(); if (Array.isArray(targets) && targets.some((t) => t.type === 'page')) break; }
      } catch { /* endpoint not ready */ }
      await sleep(100);
    }
    let target = Array.isArray(targets) ? targets.find((t) => t.type === 'page') : undefined;
    if (!target) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
        target = await response.json();
      } catch { /* fall through */ }
    }
    if (!target?.webSocketDebuggerUrl) return cleanupFailedLaunch('Chrome started but exposed no page target.');

    let page = null;
    try {
      page = new PageConnection(target.webSocketDebuggerUrl);
      await page.open();
      await page.send('Page.enable');
      await page.send('Runtime.enable');
      await page.send('Network.enable');
      try {
        const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
        const userAgent = String(version['User-Agent'] || '').replace(/HeadlessChrome\//g, 'Chrome/');
        if (userAgent) await page.send('Network.setUserAgentOverride', { userAgent });
      } catch { /* a custom UA is optional */ }
      await page.send('Emulation.setDeviceMetricsOverride', {
        width: this.viewport.width, height: this.viewport.height,
        deviceScaleFactor: 1, mobile: false,
        screenWidth: this.viewport.width, screenHeight: this.viewport.height,
      });
      try {
        const tree = await page.send('Page.getFrameTree');
        this.mainFrameId = tree.frameTree?.frame?.id || null;
      } catch { this.mainFrameId = null; }
      this.page = page;
      this._attachPageEvents(page);
      this._mark({ active: true, generation: this.generation, lastAction: 'launch', updatedAt: Date.now() });
      return page;
    } catch (error) {
      try { page?.close(); } catch { /* ignore */ }
      return cleanupFailedLaunch('Could not prepare the browser page: ' + (error?.message || error));
    }
  }

  _attachPageEvents(page) {
    page.on('$close', () => {
      if (this.page !== page) return;
      if (this.disposed) return;
      // A closed DevTools socket means the page is gone; drop it so a later call can relaunch.
      this.page = null;
      this._mark({ active: false, loading: false });
    });
    page.on('Page.frameNavigated', ({ frame }) => {
      if (!frame || frame.parentId) return;
      if (this.mainFrameId && frame.id !== this.mainFrameId) return;
      this.mainFrameId = frame.id;
      this._mark({ url: frame.url || this.state.url, loading: Boolean(frame.loaderId), error: '' });
    });
    page.on('Page.navigatedWithinDocument', ({ url }) => {
      if (url) this._mark({ url });
    });
    page.on('Page.frameStartedLoading', ({ frameId }) => {
      if (this.mainFrameId && frameId !== this.mainFrameId) return;
      this._mark({ loading: true, error: '' });
    });
    page.on('Page.frameStoppedLoading', ({ frameId }) => {
      if (this.mainFrameId && frameId !== this.mainFrameId) return;
      this._mark({ loading: false });
      if (this.page === page) this.refreshMeta().catch(() => {});
    });
    page.on('Page.documentTitleChanged', ({ title }) => {
      if (typeof title === 'string') this._mark({ title });
    });
    page.on('Page.javascriptDialogOpening', ({ type }) => {
      // Automatic dismissal keeps the debugger responsive. Simple alerts are accepted.
      const accept = type === 'alert' || type === 'beforeunload';
      page.send('Page.handleJavaScriptDialog', { accept }).catch(() => {});
    });
    page.on('Inspector.targetCrashed', () => {
      if (this.page === page) this._mark({ error: 'PAGE_CRASHED', loading: false });
    });
  }

  _onChildExit(child, code, signal) {
    if (this.child !== child) return;
    this.child = null;
    if (this.page) {
      const page = this.page;
      this.page = null;
      try { page.close(); } catch { /* ignore */ }
    }
    const wasDisposed = this.disposed;
    this._mark({ active: false, loading: false, error: wasDisposed ? '' : 'BROWSER_PROCESS_EXITED' });
    const dir = this.profileDir;
    this.profileDir = null;
    if (dir) {
      const timer = setTimeout(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 120 }); } catch { /* ignore */ } }, 500);
      timer.unref?.();
    }
  }

  async refreshMeta() {
    if (!this.page || this.page.closed) return this.getState();
    try {
      // A renderer swap after navigation can drop the viewport override; restore it.
      const dimensions = await this._evaluate(`({ width: innerWidth, height: innerHeight })`, { timeout: 3000 });
      if (dimensions && (Math.abs(dimensions.width - this.viewport.width) > 1 || Math.abs(dimensions.height - this.viewport.height) > 1)) {
        await this.page.send('Emulation.setDeviceMetricsOverride', {
          width: this.viewport.width, height: this.viewport.height,
          deviceScaleFactor: 1, mobile: false,
          screenWidth: this.viewport.width, screenHeight: this.viewport.height,
        }).catch(() => {});
        await sleep(120);
      }
      const meta = await this._evaluate(`(() => ({ url: location.href, title: document.title || '', ready: document.readyState }))()`, { timeout: 5000 });
      if (meta && typeof meta === 'object') {
        if (meta.url && meta.url !== 'about:blank') this.state.url = meta.url;
        if (typeof meta.title === 'string') this.state.title = meta.title;
      }
      try {
        const history = await this.page.send('Page.getNavigationHistory', {}, 5000);
        if (history && typeof history.currentIndex === 'number') {
          this.state.canGoBack = history.currentIndex > 0;
          this.state.canGoForward = history.currentIndex < history.entries.length - 1;
        }
      } catch { /* history is optional */ }
    } catch { /* the page may be mid-navigation */ }
    this.state.updatedAt = Date.now();
    this.state.viewport = { ...this.viewport };
    return this.getState();
  }

  captureScreenshot() {
    const page = this.page;
    if (!page || page.closed) return Promise.resolve(null);
    // Coalesce concurrent viewers onto one capture. A single stuck capture must
    // not build an unbounded queue of pending DevTools commands.
    if (this._captureInFlight) return this._captureInFlight;
    const capture = (async () => {
      try {
        const shot = await page.send('Page.captureScreenshot', {
          format: 'jpeg', quality: 70, fromSurface: true, captureBeyondViewport: false,
        }, 6000);
        if (!shot?.data) return null;
        const frame = Buffer.from(shot.data, 'base64');
        const size = jpegDimensions(frame) || {};
        this._lastCapture = { bytes: frame.length, width: size.width || 0, height: size.height || 0, updatedAt: Date.now(), error: '' };
        return frame;
      } catch (error) {
        this._lastCapture = { bytes: 0, updatedAt: Date.now(), error: String(error?.message || error).slice(0, 160) };
        return null;
      } finally {
        if (this._captureInFlight === capture) this._captureInFlight = null;
      }
    })();
    this._captureInFlight = capture;
    return capture;
  }

  async setViewport(width, height) {
    const w = Math.min(1920, Math.max(320, Math.round(Number(width) || 0)));
    const h = Math.min(1600, Math.max(240, Math.round(Number(height) || 0)));
    if (!Number.isFinite(w) || !Number.isFinite(h)) return this.getState();
    if (w === this.viewport.width && h === this.viewport.height) return this.getState();
    this.viewport = { width: w, height: h };
    this.state.viewport = { ...this.viewport };
    this.state.updatedAt = Date.now();
    if (this.page && !this.page.closed) {
      try {
        await this.page.send('Emulation.setDeviceMetricsOverride', {
          width: w, height: h, deviceScaleFactor: 1, mobile: false, screenWidth: w, screenHeight: h,
        });
        await sleep(80);
        await this.refreshMeta();
      } catch { /* the UI will request a fresh screenshot anyway */ }
    }
    return this.getState();
  }

  async _waitForLoad(page, timeout = 20000) {
    // Page.navigate/reload normally emit loadEventFired for the main frame.
    await page.waitFor('Page.loadEventFired', timeout);
    await sleep(220);
  }

  async _navigateTo(url) {
    const page = this.page;
    if (!page || page.closed) throw new Error('No browser page is available.');
    this._mark({ loading: true, url, title: '', canGoBack: false, canGoForward: false, error: '', lastAction: 'open' });
    const waiter = page.waitFor('Page.loadEventFired', 20000);
    let result;
    try {
      result = await page.send('Page.navigate', { url }, 30000);
    } catch (error) {
      this._mark({ loading: false, error: String(error?.message || error) });
      throw new Error('Could not open ' + url + ': ' + (error?.message || error));
    }
    if (result?.errorText) {
      this._mark({ loading: false, error: result.errorText });
      throw new Error('Could not open ' + url + ': ' + result.errorText);
    }
    await waiter;
    await sleep(220);
    this._mark({ loading: false, lastAction: 'open' });
    await this.refreshMeta();
  }

  async open(address, { announce = true } = {}) {
    if (this.disposed) throw new Error('Browser Pilot has been disposed.');
    const url = normalizeAddress(address);
    await this.ensureBrowser();
    if (announce) this.generation += 1;
    this.state.generation = this.generation;
    await this._navigateTo(url);
    this.state.generation = this.generation;
    const title = this.state.title || this.state.url;
    return this._result('open', `Opened ${title}\nURL: ${this.state.url}`, { generation: this.state.generation });
  }

  async _historyMove(action, delta) {
    await this.ensureBrowser();
    const page = this.page;
    let history;
    try { history = await page.send('Page.getNavigationHistory'); }
    catch (error) { throw new Error('Could not read browser history: ' + (error?.message || error)); }
    const index = history.currentIndex + delta;
    if (index < 0 || index >= history.entries.length) {
      return this._result(action, delta < 0 ? 'There is no earlier page in history.' : 'There is no later page in history.');
    }
    const waiter = page.waitFor('Page.loadEventFired', 8000);
    this._mark({ loading: true, lastAction: action, error: '' });
    await page.send('Page.navigateToHistoryEntry', { entryId: history.entries[index].id });
    await waiter;
    await sleep(230);
    this._mark({ loading: false, lastAction: action });
    await this.refreshMeta();
    return this._result(action, `Went ${delta < 0 ? 'back' : 'forward'} to ${this.state.title || this.state.url}\nURL: ${this.state.url}`);
  }

  back() { return this._historyMove('back', -1); }
  forward() { return this._historyMove('forward', 1); }

  async reload() {
    await this.ensureBrowser();
    const page = this.page;
    const waiter = page.waitFor('Page.loadEventFired', 20000);
    this._mark({ loading: true, lastAction: 'reload', error: '' });
    try { await page.send('Page.reload', { ignoreCache: false }, 20000); }
    catch (error) { this._mark({ loading: false, error: String(error?.message || error) }); throw error; }
    await waiter;
    await sleep(230);
    this._mark({ loading: false, lastAction: 'reload' });
    await this.refreshMeta();
    return this._result('reload', `Reloaded ${this.state.title || this.state.url}\nURL: ${this.state.url}`);
  }

  async snapshot() {
    await this.ensureBrowser();
    // Give an in-flight main-frame navigation a moment to finish.
    if (this.state.loading) await this.page.waitFor('Page.loadEventFired', 10000);
    const snap = await this._evaluate(snapshotExpression(), { timeout: 15000 });
    if (!snap || typeof snap !== 'object') throw new Error('Could not read the page snapshot.');
    this.state.url = snap.url || this.state.url;
    this.state.title = snap.title || this.state.title;
    this.state.updatedAt = Date.now();
    const lines = [];
    lines.push(`Title: ${snap.title || '(untitled)'}`);
    lines.push(`URL: ${snap.url}`);
    lines.push(`Viewport: ${snap.viewport.width}x${snap.viewport.height}; scroll (${snap.scroll.x}, ${snap.scroll.y}); readyState: ${snap.ready}`);
    lines.push(`Visible text${snap.textLength > snap.text.length ? ` (first ${snap.text.length} of ${snap.textLength} chars)` : ''}:`);
    lines.push(snap.text || '(no visible text)');
    lines.push(`Interactive elements (${snap.elements.length}${snap.elements.length >= MAX_ELEMENTS ? '+' : ''}):`);
    for (let i = 0; i < snap.elements.length; i++) {
      const el = snap.elements[i];
      const parts = [`[${i}] <${el.tag}${el.type ? ' type="' + el.type + '"' : ''}>`];
      if (el.name) parts.push('"' + el.name + '"');
      if (el.value !== undefined) parts.push('value="' + el.value + '"');
      if (el.checked !== undefined) parts.push(el.checked ? '[checked]' : '[unchecked]');
      if (el.href) parts.push('href=' + el.href);
      if (el.disabled) parts.push('[disabled]');
      parts.push('selector: ' + el.selector);
      lines.push(parts.join(' | '));
    }
    return this._result('snapshot', lines.join('\n'), { snapshot: snap });
  }

  async click({ selector, text, x, y } = {}) {
    await this.ensureBrowser();
    let point;
    if (Number.isFinite(Number(x)) && Number.isFinite(Number(y)) && x !== undefined && y !== undefined) {
      point = { ok: true, x: Number(x), y: Number(y), tag: 'coordinates' };
    } else {
      if (!selector && !text) throw new Error('click needs a selector (from snapshot), a text label, or both x and y coordinates.');
      point = await this._evaluate(findCenterExpression({ selector: selector || null, text: text || null }));
      if (!point?.ok) throw new Error(point?.reason || 'Could not locate the target element.');
    }
    const px = Math.round(point.x), py = Math.round(point.y);
    const vp = this.viewport;
    if (px < 0 || py < 0 || px >= vp.width || py >= vp.height) {
      throw new Error(`The click point (${px}, ${py}) is outside the ${vp.width}x${vp.height} viewport. Scroll the target into view or use its selector.`);
    }
    const page = this.page;
    this._mark({ lastAction: 'click', updatedAt: Date.now() });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px, y: py, button: 'none' });
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', buttons: 1, clickCount: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py, button: 'left', buttons: 0, clickCount: 1 });
    await this._settleAfterInteraction();
    return this._result('click', `Clicked ${point.tag === 'coordinates' ? 'at' : '<' + point.tag + '> at'} (${px}, ${py}).\nNow at: ${this.state.title || '(untitled)'} — ${this.state.url}`);
  }

  async _settleAfterInteraction() {
    const page = this.page;
    if (!page) return;
    await sleep(320);
    if (this.state.loading) {
      await page.waitFor('Page.loadEventFired', 12000);
      await sleep(220);
      this.state.loading = false;
    }
    await sleep(180);
    await this.refreshMeta();
  }

  async type({ selector, text, clear, submit } = {}) {
    await this.ensureBrowser();
    const value = String(text ?? '');
    if (!value && !submit) throw new Error('type needs text to enter.');
    if (selector) {
      const focus = await this._evaluate(focusExpression(selector, clear !== false));
      if (!focus?.ok) throw new Error(focus?.reason || 'Could not focus the target field.');
    }
    const page = this.page;
    this._mark({ lastAction: 'type', updatedAt: Date.now() });
    if (value) {
      await page.send('Input.insertText', { text: value });
      await sleep(120);
    }
    if (submit) {
      await this._pressKey(page, normalizeKey('Enter'));
    }
    await this._settleAfterInteraction();
    const where = selector ? ' into ' + selector : '';
    return this._result('type', `Typed ${value.length} character${value.length === 1 ? '' : 's'}${where}${submit ? ' and pressed Enter' : ''}.\nNow at: ${this.state.title || '(untitled)'} — ${this.state.url}`);
  }

  async _pressKey(page, def, modifiers = 0) {
    const base = { key: def.key, code: def.code || '', windowsVirtualKeyCode: def.vk || 0, nativeVirtualKeyCode: def.vk || 0, modifiers };
    // Ctrl/Meta/Alt combinations are shortcuts, not text insertion.
    const insertsText = Boolean(def.text) && (modifiers & 7) === 0;
    if (insertsText) {
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: def.text, unmodifiedText: def.text });
    } else {
      await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    }
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  async key({ key } = {}) {
    await this.ensureBrowser();
    const def = normalizeKey(key);
    const page = this.page;
    this._mark({ lastAction: 'key', updatedAt: Date.now() });
    await this._pressKey(page, def);
    await this._settleAfterInteraction();
    return this._result('key', `Pressed ${key}.\nNow at: ${this.state.title || '(untitled)'} — ${this.state.url}`);
  }

  /**
   * Forward input from the human-controlled right-sidebar view to the page.
   * Keystrokes and clipboard contents are never stored or logged here.
   */
  async humanInput(event) {
    if (!this.page || this.page.closed) throw new Error('The browser is not active.');
    const page = this.page;
    const type = String(event?.type || '');
    if (type === 'mouse') {
      const kind = String(event.event || '');
      const x = Number(event.x);
      const y = Number(event.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Mouse input needs numeric x and y coordinates.');
      if (x < 0 || y < 0 || x > this.viewport.width || y > this.viewport.height) throw new Error('Mouse input is outside the browser viewport.');
      const buttons = Number.isInteger(event.buttons) ? event.buttons & 7 : 0;
      if (kind === 'move') {
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons, pointerType: 'mouse' });
        return { ok: true };
      }
      if (kind === 'down' || kind === 'up') {
        const button = ['left', 'middle', 'right'][Number(event.button) || 0] || 'left';
        const clickCount = Math.min(3, Math.max(1, Math.trunc(Number(event.clickCount) || 1)));
        await page.send('Input.dispatchMouseEvent', {
          type: kind === 'down' ? 'mousePressed' : 'mouseReleased', x, y, button, buttons, clickCount, pointerType: 'mouse',
        });
        return { ok: true };
      }
      if (kind === 'wheel') {
        const deltaX = Math.max(-1600, Math.min(1600, Number(event.deltaX) || 0));
        const deltaY = Math.max(-1600, Math.min(1600, Number(event.deltaY) || 0));
        await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY, pointerType: 'mouse' });
        return { ok: true };
      }
      throw new Error('Unknown mouse input event.');
    }
    if (type === 'text') {
      const text = String(event.text ?? '');
      if (!text) return { ok: true };
      if (text.length > 4096) throw new Error('Text input is too long.');
      await page.send('Input.insertText', { text });
      return { ok: true };
    }
    if (type === 'key') {
      const def = normalizeKey(event.key);
      const modifiers = Number.isInteger(event.modifiers) ? event.modifiers & 15 : 0;
      await this._pressKey(page, def, modifiers);
      return { ok: true };
    }
    throw new Error('Unknown human input type.');
  }

  async scroll({ selector, x, y, deltaY } = {}) {
    await this.ensureBrowser();
    const delta = Number(deltaY);
    if (!Number.isFinite(delta) || delta === 0) throw new Error('scroll needs a non-zero deltaY in pixels (positive scrolls down).');
    let px, py;
    if (selector) {
      const point = await this._evaluate(findCenterExpression({ selector, text: null }));
      if (!point?.ok) throw new Error(point?.reason || 'Could not locate the element to scroll.');
      px = point.x; py = point.y;
    } else {
      px = Number.isFinite(Number(x)) ? Number(x) : this.viewport.width / 2;
      py = Number.isFinite(Number(y)) ? Number(y) : this.viewport.height / 2;
    }
    const page = this.page;
    this._mark({ lastAction: 'scroll', updatedAt: Date.now() });
    // Split very large wheel deltas into steps Chrome will accept.
    let remaining = Math.round(delta);
    while (remaining !== 0) {
      const step = Math.max(-900, Math.min(900, remaining));
      await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: Math.round(px), y: Math.round(py), deltaX: 0, deltaY: step, pointerType: 'mouse' });
      remaining -= step;
      await sleep(60);
    }
    await sleep(350);
    await this.refreshMeta();
    return this._result('scroll', `Scrolled by ${Math.round(delta)}px.\nNow viewing: ${this.state.title || this.state.url}\nURL: ${this.state.url}`);
  }

  async wait({ ms } = {}) {
    await this.ensureBrowser();
    const delay = Math.max(0, Math.min(30000, Math.round(Number(ms) || 0)));
    await sleep(delay);
    if (this.state.loading) await this.page.waitFor('Page.loadEventFired', 10000);
    await this.refreshMeta();
    return this._result('wait', `Waited ${delay}ms. Current page: ${this.state.title || '(untitled)'} — ${this.state.url}`);
  }

  async status() {
    if (this.page && !this.page.closed) await this.captureScreenshot().catch(() => null);
    const state = this.getState();
    if (!state.active) {
      return this._result('status', 'Browser Pilot is not active. Call browser_pilot with action "open" to launch the live browser.');
    }
    const frame = state.frame;
    const dimensions = frame && frame.width && frame.height ? ` ${frame.width}x${frame.height}` : '';
    const frameText = frame && frame.bytes > 0
      ? `Live view frame captured (${frame.bytes} bytes${dimensions} at ${new Date(frame.updatedAt).toISOString()}).`
      : `No live view frame captured yet${frame && frame.error ? ' (' + frame.error + ')' : ''}.`;
    return this._result('status', `Browser Pilot is active.\nTitle: ${state.title || '(untitled)'}\nURL: ${state.url}\nViewport: ${state.viewport.width}x${state.viewport.height}\n${frameText}\nGeneration: ${state.generation}`, { frame: frame || null });
  }

  async evaluate(expression) {
    await this.ensureBrowser();
    const source = String(expression ?? '').trim();
    if (!source) throw new Error('eval needs a JavaScript expression.');
    const value = await this._evaluate(source, { timeout: 20000, awaitPromise: true, userGesture: true });
    await this.refreshMeta();
    let rendered;
    try { rendered = value === undefined ? 'undefined' : typeof value === 'string' ? value : JSON.stringify(value, null, 2); }
    catch { rendered = String(value); }
    if (rendered && rendered.length > 8000) rendered = rendered.slice(0, 8000) + '\n...(truncated)';
    return this._result('eval', 'Evaluation result:\n' + rendered, { value: value === undefined ? null : value });
  }

  async close() {
    this._shutdownBrowser();
    return this._result('close', 'Closed the Browser Pilot browser window.');
  }

  _shutdownBrowser() {
    const page = this.page;
    this.page = null;
    try { page?.close(); } catch { /* ignore */ }
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) { try { child.kill(); } catch { /* ignore */ } }
    this._mark({ active: false, loading: false, lastAction: 'close', error: '', updatedAt: Date.now() });
    const dir = this.profileDir;
    this.profileDir = null;
    if (dir) {
      const timer = setTimeout(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 }); } catch { /* ignore */ } }, 800);
      timer.unref?.();
    }
    this._captureInFlight = null;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this._shutdownBrowser();
  }
}
