// Host half of the native Desktop route: forwards Browser Pilot tool calls to
// the Electron <webview> owned by the right-sidebar Client plugin over a
// loopback long-poll command channel. No browser process is launched here.
import { randomUUID } from 'node:crypto';
import { normalizeAddress, normalizeKey, snapshotExpression, findCenterExpression, focusExpression } from './driver.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const POLL_TIMEOUT_MS = 8000;

function stateFields(state) {
  if (!state || typeof state !== 'object') return {};
  const picked = {};
  for (const key of ['url', 'title', 'error']) {
    if (typeof state[key] === 'string') picked[key] = state[key];
  }
  for (const key of ['loading', 'canGoBack', 'canGoForward']) {
    if (typeof state[key] === 'boolean') picked[key] = state[key];
  }
  if (state.viewport && Number.isFinite(state.viewport.width) && Number.isFinite(state.viewport.height)) {
    picked.viewport = { width: Math.max(0, Math.round(state.viewport.width)), height: Math.max(0, Math.round(state.viewport.height)) };
  }
  if (picked.url && picked.url.startsWith('about:blank#')) {
    picked.url = '';
    picked.title = '';
  }
  return picked;
}

export class NativePilotGateway {
  constructor() {
    this.instanceId = randomUUID();
    this.announced = false;
    this.clientId = null;
    this.clientReady = false;
    this.seq = 0;
    this.generation = 0;
    this.updatedAt = Date.now();
    this.state = {
      active: false, url: '', title: '', loading: false,
      canGoBack: false, canGoForward: false, lastAction: '', error: '',
      viewport: { width: 0, height: 0 }, updatedAt: this.updatedAt,
    };
    this.queue = [];
    this.pending = new Map();
    this.waiter = null;
    this.disposed = false;
    this.retiredClients = new Set();
    this.diagnostics = { polls: 0, results: 0, unknownResults: 0, timeouts: 0, replacedWaiters: 0, lastTimeout: '' };
  }

  isAvailable() { return this.announced && !this.disposed; }

  _mark(patch) {
    Object.assign(this.state, patch);
    this.updatedAt = Date.now();
    this.state.updatedAt = this.updatedAt;
  }

  _applyState(incoming) {
    const fields = stateFields(incoming);
    if (Object.keys(fields).length === 0) return;
    // The panel reports state for a mounted webview, so a report that carries
    // a real page (or an explicit loading flag) means the view exists. This is
    // what makes a page the user navigated to by hand controllable: `active`
    // tracks the webview, not whether the agent called `open` itself.
    if (typeof fields.url === 'string' && fields.url !== '') fields.active = true;
    else if (fields.loading === true) fields.active = true;
    this._mark(fields);
  }

  getState() {
    return {
      ...this.state,
      instanceId: this.instanceId,
      generation: this.generation,
      native: true,
      connected: Boolean(this.clientReady && this.clientId),
      frame: null,
      updatedAt: this.updatedAt,
    };
  }

  _result(action, message, extra = {}) {
    return {
      ok: true, action, message,
      url: this.state.url, title: this.state.title,
      instanceId: this.instanceId, generation: this.generation,
      viewport: { ...this.state.viewport }, native: true,
      ...extra,
    };
  }

  announce(clientId) {
    if (typeof clientId !== 'string' || !clientId || clientId.length > 200) throw new Error('A client identifier is required.');
    this.announced = true;
    this.announcerId = clientId;
    this.updatedAt = Date.now();
    return { ok: true, native: true, instanceId: this.instanceId };
  }

  _ensureAvailable() {
    if (!this.isAvailable()) throw new Error('Desktop native Browser Pilot view is not connected. Open the Browser Pilot tab in DSH Desktop first.');
  }

  _deliver(command) {
    const waiter = this.waiter;
    if (waiter) {
      this.waiter = null;
      waiter.finish({ command });
    } else {
      this.queue.push(command);
    }
  }

  _command(method, params = {}, timeout = 30000) {
    this._ensureAvailable();
    if (this.clientId && !this.clientReady && timeout < 45000) {
      // Commands may still wait briefly for the panel to attach its webview.
    }
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const index = this.queue.findIndex((item) => item.id === id);
        if (index >= 0) this.queue.splice(index, 1);
        this.diagnostics.timeouts += 1;
        this.diagnostics.lastTimeout = method;
        reject(new Error(`Native browser operation timed out: ${method}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      this._deliver({ id, method, params });
    });
  }

  async poll(clientId, req, res) {
    this.diagnostics.polls += 1;
    if (!this.announced) this.announce(clientId);
    if (this.retiredClients.has(clientId)) { sendJson(res, 200, { retired: true, command: null }); return; }
    if (clientId !== this.clientId) {
      // A newly mounted native view takes ownership. Older loops are retired
      // on their next poll instead of fighting over commands after HMR.
      if (this.clientId) this.retiredClients.add(this.clientId);
      this.clientId = clientId;
      this.clientReady = true;
      this.updatedAt = Date.now();
    }
    if (clientId !== this.clientId) { sendJson(res, 200, { retired: true, command: null }); return; }
    if (this.queue.length > 0) {
      const command = this.queue.shift();
      sendJson(res, 200, { command });
      return;
    }
    if (this.waiter) {
      // A newer poll replaces a dropped connection's waiter.
      this.diagnostics.replacedWaiters += 1;
      const stale = this.waiter;
      this.waiter = null;
      stale.finish({ command: null });
    }
    await new Promise((resolve) => {
      let done = false;
      const waiter = {
        res, clientId, resolve,
        timer: null,
        finish: (payload) => {
          if (done) return;
          done = true;
          clearTimeout(waiter.timer);
          if (this.waiter === waiter) this.waiter = null;
          res.off('close', onClose);
          try { sendJson(res, 200, payload); } catch { /* client already gone */ }
          resolve();
        },
      };
      const onClose = () => {
        if (done) return;
        done = true;
        clearTimeout(waiter.timer);
        if (this.waiter === waiter) this.waiter = null;
        resolve();
      };
      res.on('close', onClose);
      waiter.timer = setTimeout(() => waiter.finish({ command: null }), POLL_TIMEOUT_MS);
      this.waiter = waiter;
    });
  }

  receiveState(clientId, nextState) {
    if (!this.announced || clientId !== this.clientId) return { ok: false };
    this.clientReady = true;
    this._applyState(nextState);
    return { ok: true };
  }

  receiveResult(clientId, id, result, error) {
    if (clientId !== this.clientId) return { ok: false, error: 'A different native browser client is now active.' };
    const entry = this.pending.get(id);
    if (!entry) {
      // The caller already timed out and dropped this id, but the page state
      // the panel reports is still true. Absorb it so a slow `open` does not
      // leave the Host believing the view is blank.
      this.diagnostics.unknownResults += 1;
      if (!error && result && result.state) this._applyState(result.state);
      return { ok: false, error: 'Unknown native command.', absorbed: Boolean(!error && result && result.state) };
    }
    this.diagnostics.results += 1;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (error) entry.reject(new Error(String(error)));
    else {
      if (result && result.state) this._applyState(result.state);
      entry.resolve(result || { ok: true });
    }
    return { ok: true };
  }

  disconnected(clientId, generation) {
    if (clientId !== this.clientId) return { ok: true };
    if (Number.isFinite(generation) && generation !== this.generation) return { ok: true, ignored: 'stale-view' };
    this.clientReady = false;
    if (this.waiter) {
      const waiter = this.waiter;
      this.waiter = null;
      waiter.finish({ command: null });
    }
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('The native Browser Pilot view was closed before the operation finished.'));
    }
    this.pending.clear();
    this.queue.length = 0;
    this._mark({ active: false, loading: false, lastAction: 'disconnected', error: '' });
    return { ok: true };
  }

  async open(address, { announce = true } = {}) {
    this._ensureAvailable();
    const url = normalizeAddress(address);
    if (announce) this.generation += 1;
    this._mark({
      url, title: '', loading: true, canGoBack: false, canGoForward: false,
      error: '', lastAction: 'open', updatedAt: Date.now(),
    });
    try {
      const result = await this._command('open', { url }, 45000);
      const state = this.getState();
      return this._result('open', `Opened ${state.title || state.url}\nURL: ${state.url}`, { generation: state.generation });
    } catch (error) {
      const message = String(error?.message || error);
      this._mark({ loading: false, error: message });
      throw new Error(`Could not open ${url}: ${message}`);
    }
  }

  async snapshot() {
    const result = await this._command('snapshot', { code: snapshotExpression() }, 20000);
    const snap = result?.value;
    if (!snap || typeof snap !== 'object') throw new Error('Could not read the page snapshot.');
    this._applyState(result.state);
    const lines = [];
    lines.push(`Title: ${snap.title || '(untitled)'}`);
    lines.push(`URL: ${snap.url}`);
    lines.push(`Viewport: ${snap.viewport.width}x${snap.viewport.height}; scroll (${snap.scroll.x}, ${snap.scroll.y}); readyState: ${snap.ready}`);
    lines.push(`Visible text${snap.textLength > snap.text.length ? ` (first ${snap.text.length} of ${snap.textLength} chars)` : ''}:`);
    lines.push(snap.text || '(no visible text)');
    lines.push(`Interactive elements (${snap.elements.length}${snap.elements.length >= 70 ? '+' : ''}):`);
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
    const hasPoint = x !== undefined && y !== undefined && Number.isFinite(Number(x)) && Number.isFinite(Number(y));
    let params;
    if (hasPoint) params = { x: Number(x), y: Number(y), tag: 'coordinates' };
    else {
      if (!selector && !text) throw new Error('click needs a selector (from snapshot), a text label, or both x and y coordinates.');
      params = { code: findCenterExpression({ selector: selector || null, text: text || null }) };
    }
    const result = await this._command('click', params, 20000);
    this._applyState(result.state);
    const point = result?.value || {};
    const tag = result?.value?.tag || (hasPoint ? 'coordinates' : 'element');
    const px = Math.round(result?.value?.x ?? Number(x));
    const py = Math.round(result?.value?.y ?? Number(y));
    if (!result?.ok) throw new Error(result?.reason || result?.error || 'Could not click the target.');
    return this._result('click', `Clicked ${tag === 'coordinates' ? 'at' : '<' + tag + '> at'} (${px}, ${py}).\nNow at: ${this.state.title || '(untitled)'} — ${this.state.url}`);
  }

  async type({ selector, text, clear, submit } = {}) {
    const value = String(text ?? '');
    if (!value && !submit) throw new Error('type needs text to enter.');
    const result = await this._command('type', {
      focusCode: selector ? focusExpression(selector, clear !== false) : null,
      text: value, submit: Boolean(submit),
    }, 20000);
    this._applyState(result.state);
    const where = selector ? ' into ' + selector : '';
    return this._result('type', `Typed ${value.length} character${value.length === 1 ? '' : 's'}${where}${submit ? ' and pressed Enter' : ''}.\nNow at: ${this.state.title || '(untitled)'} — ${this.state.url}`);
  }

  async key({ key } = {}) {
    const def = normalizeKey(key);
    const result = await this._command('key', { key: def.key }, 20000);
    this._applyState(result.state);
    return this._result('key', `Pressed ${key}.\nNow at: ${this.state.title || '(untitled)'} — ${this.state.url}`);
  }

  async scroll({ selector, x, y, deltaY } = {}) {
    const delta = Number(deltaY);
    if (!Number.isFinite(delta) || delta === 0) throw new Error('scroll needs a non-zero deltaY in pixels (positive scrolls down).');
    let params;
    if (selector) params = { code: findCenterExpression({ selector, text: null }), deltaY: Math.round(delta) };
    else {
      params = {
        x: Number.isFinite(Number(x)) ? Number(x) : this.state.viewport.width / 2,
        y: Number.isFinite(Number(y)) ? Number(y) : this.state.viewport.height / 2,
        deltaY: Math.round(delta),
      };
    }
    const result = await this._command('scroll', params, 20000);
    this._applyState(result.state);
    return this._result('scroll', `Scrolled by ${Math.round(delta)}px.\nNow viewing: ${this.state.title || this.state.url}\nURL: ${this.state.url}`);
  }

  async wait({ ms } = {}) {
    const delay = Math.max(0, Math.min(30000, Math.round(Number(ms) || 0)));
    await sleep(delay);
    const deadline = Date.now() + 10000;
    while (this.state.loading && Date.now() < deadline) await sleep(100);
    return this._result('wait', `Waited ${delay}ms. Current page: ${this.state.title || '(untitled)'} — ${this.state.url}`);
  }

  async evaluate(expression) {
    const source = String(expression ?? '').trim();
    if (!source) throw new Error('eval needs a JavaScript expression.');
    const result = await this._command('eval', { code: source }, 25000);
    this._applyState(result.state);
    const value = result?.value;
    let rendered;
    try { rendered = value === undefined ? 'undefined' : typeof value === 'string' ? value : JSON.stringify(value, null, 2); }
    catch { rendered = String(value); }
    if (rendered && rendered.length > 8000) rendered = rendered.slice(0, 8000) + '\n...(truncated)';
    return this._result('eval', 'Evaluation result:\n' + rendered, { value: value === undefined ? null : value });
  }

  async _history(command) {
    this._ensureAvailable();
    this._mark({ loading: true, lastAction: command, error: '' });
    try {
      const result = await this._command(command, {}, 20000);
      this._applyState(result.state);
    } catch (error) {
      this._mark({ loading: false, error: String(error?.message || error) });
      throw error;
    }
    return this._result(command, `${command === 'back' ? 'Went back' : 'Went forward'} to ${this.state.title || this.state.url}\nURL: ${this.state.url}`);
  }
  back() { return this._history('back'); }
  forward() { return this._history('forward'); }
  async reload() {
    this._ensureAvailable();
    this._mark({ loading: true, lastAction: 'reload', error: '' });
    try {
      const result = await this._command('reload', {}, 20000);
      this._applyState(result.state);
    } catch (error) {
      this._mark({ loading: false, error: String(error?.message || error) });
      throw error;
    }
    return this._result('reload', `Reloaded ${this.state.title || this.state.url}\nURL: ${this.state.url}`);
  }

  status() {
    const state = this.getState();
    if (!this.isAvailable()) {
      return this._result('status', 'Browser Pilot is not active. Open the Browser Pilot tab in the right sidebar, or call browser_pilot with action "open".');
    }
    const hasPage = state.url !== '' || state.title !== '';
    const head = hasPage
      ? `Browser Pilot is active in the desktop-native Electron view (no screenshot polling). The page is controllable whether the agent or the user navigated to it.`
      : `The native view is connected but shows no page yet (blank). Call browser_pilot with action "open", or type an address in the panel, to load one.`;
    return this._result('status', `${head}\nTitle: ${state.title || '(untitled)'}\nURL: ${state.url || '(blank)'}\nViewport: ${state.viewport.width}x${state.viewport.height}\nConnected: ${state.connected ? 'yes' : 'waiting for the right-sidebar view'}\nGeneration: ${state.generation}\nBridge: polls=${this.diagnostics.polls}, results=${this.diagnostics.results}, replaced=${this.diagnostics.replacedWaiters}, unknown=${this.diagnostics.unknownResults}, timeouts=${this.diagnostics.timeouts}${this.diagnostics.lastTimeout ? ' (last: ' + this.diagnostics.lastTimeout + ')' : ''}`, { native: true, hasPage });
  }

  close() {
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('The native browser view was closed.')); }
    this.pending.clear();
    this.queue.length = 0;
    this._mark({ active: false, loading: false, lastAction: 'close', error: '' });
    return this._result('close', 'Closed the Browser Pilot browser view. (Reopen with action "open".)');
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Browser Pilot was unloaded.')); }
    this.pending.clear();
    this.queue.length = 0;
    if (this.waiter) { const w = this.waiter; this.waiter = null; w.finish({ command: null }); }
    this.clientReady = false;
    this._mark({ active: false, loading: false });
  }
}

function sendJson(res, status, value) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store, max-age=0',
  });
  res.end(body);
}
