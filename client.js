window.__ModuleLoader__.load({
  id: '@xiangyaoan/dsh-browser-pilot',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;

    const API = '/api/browser-pilot';
    const TAB_KIND = 'browser-pilot';
    const TAB_ID = '@xiangyaoan/dsh-browser-pilot';
    const NATIVE_CLIENT_ID = 'bp-' + ((globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
      ? globalThis.crypto.randomUUID()
      : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
    const NATIVE_BRIDGE = (() => {
      try {
        const carrier = globalThis.dshDesktop;
        return carrier && carrier.protocolVersion === 1 && carrier.browser && typeof carrier.browser.acquire === 'function'
          ? carrier.browser : null;
      } catch { return null; }
    })();
    const NATIVE_VIEW = Boolean(NATIVE_BRIDGE);
    // Electron's default UA advertises the DSH/Electron client identity. Some
    // websites branch their login-page variant (for example phone-code vs
    // password forms) on that token. Present the same Chromium UA as a normal
    // desktop Chrome for web compatibility; the isolated session is unchanged.
    const NATIVE_USER_AGENT = (() => {
      try {
        const raw = String(globalThis.navigator && globalThis.navigator.userAgent || '');
        const cleaned = raw
          .replace(/\s+@deepseek-ai\/\S+/g, '')
          .replace(/\s+Electron\/\S+/g, '')
          .replace(/\s{2,}/g, ' ')
          .trim();
        return cleaned || raw;
      } catch { return ''; }
    })();
    const ZH = typeof navigator !== 'undefined' && String(navigator.language || '').toLowerCase().startsWith('zh');
    const T = ZH ? {
      dockLabel: '浏览器', openTitle: '打开 Browser Pilot 实时浏览器画面',
      tabTitle: '浏览器实况',
      back: '后退', forward: '前进', reload: '刷新',
      address: '输入网址或搜索内容，按回车打开',
      live: '实时画面 · 仅供观看', loading: '正在加载页面…', connecting: '正在连接画面…',
      frameStalled: '画面更新中断，正在重试…', frameUnavailable: '暂时无法获取实时画面，正在重试…',
      idleTitle: '还没有打开网页',
      idleHint: '让我打开一个网址后，这里会实时显示浏览器画面，你可以看着我在网页里点击和输入。',
      stoppedTitle: '浏览器已停止', stoppedHint: '网页画面已断开。你可以在地址栏重新输入网址，或让我再次打开网页。',
      tryExample: '打开示例页', hostError: '无法连接 Browser Pilot 宿主，请确认插件仍在运行。',
      browserError: '浏览器出错', browserExited: '浏览器进程意外退出', pageCrashed: '网页进程崩溃',
      frameAlt: 'Browser Pilot 实时网页画面',
      watchHint: '这是实时画面，由 AI 操作；页内点击和输入请交给 AI 完成。',
      takeoverOff: '人工接管', takeoverOn: '接管中', takeoverStatus: '人工接管中 · 可直接操作',
      takeoverTitleOff: '开启人工接管后，可直接在画面里点击、滚动和输入，适合自己登录或完成验证。',
      takeoverTitleOn: '人工接管已开启：点击画面即可操作网页，直接键入文字。再次点击此按钮释放。',
      humanInputLabel: '人工接管输入区：点击画面操作网页，直接键入文字；登录信息只发送给当前浏览器页面。',
      inputFailed: '人工输入发送失败，请重试：',
      nativeStatus: '桌面原生视图 · 可直接点击和输入', nativeHint: 'DSH Desktop 原生 Electron 网页视图：可直接点击、滚动、输入，也可由 AI 操作。',
      nativeIdleHint: '在上方地址栏输入网址即可开始，也可以让我打开网页。你可以随时自己操作页面。',
      nativeInitFailed: '原生网页视图初始化失败：', nativeNoBridge: '当前界面没有桌面原生浏览器桥接，使用兼容截图视图。',
      nativeRetry: '重新连接原生视图',
    } : {
      dockLabel: 'Browser', openTitle: 'Open the Browser Pilot live browser view',
      tabTitle: 'Browser Pilot',
      back: 'Back', forward: 'Forward', reload: 'Reload',
      address: 'Type a URL or search, then press Enter',
      live: 'Live · watch only', loading: 'Loading page…', connecting: 'Connecting to view…',
      frameStalled: 'Live view interrupted, retrying…', frameUnavailable: 'Live view unavailable, retrying…',
      idleTitle: 'No page is open yet',
      idleHint: 'Ask me to open a website. Its real browser view will appear here live while you watch me click and type.',
      stoppedTitle: 'Browser stopped', stoppedHint: 'The live page disconnected. Enter a URL above to start again, or ask me to reopen it.',
      tryExample: 'Open example page', hostError: 'Cannot reach the Browser Pilot host. Check that the plugin is still running.',
      browserError: 'Browser error', browserExited: 'The browser process exited unexpectedly', pageCrashed: 'The page process crashed',
      frameAlt: 'Browser Pilot live page view',
      watchHint: 'This is a live view driven by the agent; ask the agent to click or type inside the page.',
      takeoverOff: 'Take over', takeoverOn: 'Takeover on', takeoverStatus: 'Human takeover · interactive',
      takeoverTitleOff: 'Turn on human takeover to click, scroll, and type directly in the live view for logins or verification.',
      takeoverTitleOn: 'Human takeover is on: click the page to interact and type directly. Click again to release.',
      humanInputLabel: 'Human takeover input: click the page to interact and type directly. Keystrokes go only to the current browser page.',
      inputFailed: 'Could not send human input, please retry: ',
      nativeStatus: 'Native desktop view · click and type directly', nativeHint: 'Native Electron web view in DSH Desktop: click, scroll, and type directly, or let the agent operate it.',
      nativeIdleHint: 'Type an address in the bar above to start, or ask me to open a page. You can operate the page yourself at any time.',
      nativeInitFailed: 'Could not initialize the native web view: ', nativeNoBridge: 'This interface has no desktop browser bridge; using the compatible screenshot view.',
      nativeRetry: 'Reconnect native view',
    };

    let autoOpenedSignature = '';
    let pluginCtx = null;

    async function apiJson(path, options) {
      const response = await fetch(API + path, Object.assign({ cache: 'no-store' }, options || {}));
      const text = await response.text();
      let data = null;
      if (text) { try { data = JSON.parse(text); } catch { /* not JSON */ } }
      if (!response.ok) {
        const error = new Error((data && data.error) || ('HTTP ' + response.status));
        error.status = response.status;
        throw error;
      }
      return data;
    }

    const CSS = `
.bp-root{display:flex;flex:1 1 auto;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-family:inherit}
.bp-toolbar{display:flex;flex:0 0 auto;align-items:center;gap:3px;height:42px;padding:0 8px;box-sizing:border-box;border-bottom:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base)}
.bp-iconbtn{display:inline-flex;flex:0 0 auto;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:8px;color:var(--dsw-alias-label-secondary);background:transparent;cursor:pointer}
.bp-iconbtn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}
.bp-iconbtn:disabled{opacity:.36;cursor:default}
.bp-address{position:relative;flex:1 1 auto;min-width:0;margin-left:3px}
.bp-address-icon{position:absolute;left:9px;top:50%;display:flex;color:var(--dsw-alias-label-secondary);transform:translateY(-50%);pointer-events:none}
.bp-address-input{width:100%;height:28px;box-sizing:border-box;padding:0 10px 0 29px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;outline:none}
.bp-address-input::placeholder{color:var(--dsw-alias-label-secondary);opacity:.8}
.bp-address-input:disabled{color:var(--dsw-alias-label-secondary);cursor:default}
.bp-address-input:focus{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 1px var(--dsw-alias-brand-primary)}
.bp-takeover{display:inline-flex;flex:0 0 auto;align-items:center;justify-content:center;height:28px;margin-left:3px;padding:0 10px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:8px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);font:inherit;font-size:12px;line-height:16px;white-space:nowrap;cursor:pointer}
.bp-takeover:hover:not(:disabled){color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.bp-takeover[aria-pressed="true"]{color:var(--dsw-alias-bg-base);background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.bp-takeover:disabled{opacity:.4;cursor:default}
.bp-stage{position:relative;display:flex;flex:1 1 auto;align-items:center;justify-content:center;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-layer-2)}
.bp-stage.bp-stage-takeover{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.bp-frame{display:block;width:100%;height:100%;object-fit:contain;background:var(--dsw-alias-bg-base);user-select:none;-webkit-user-drag:none}
.bp-native-host{display:flex;flex:1 1 auto;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;background:var(--dsw-alias-bg-base)}
.bp-native-view{display:flex;flex:1 1 auto;width:100%;height:100%;min-width:0;min-height:0;border:0;overflow:hidden;background:var(--dsw-alias-bg-base)}
.bp-human-input{position:absolute;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;outline:none;resize:none;overflow:hidden;opacity:0;color:transparent;background:transparent;caret-color:transparent;cursor:default;user-select:none}
.bp-loading{position:absolute;top:10px;left:50%;display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:999px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);font-size:11px;line-height:16px;white-space:nowrap;pointer-events:none;transform:translateX(-50%)}
.bp-spinner{width:10px;height:10px;border:1.5px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-brand-primary);border-radius:50%;animation:bp-spin .8s linear infinite}
@keyframes bp-spin{to{transform:rotate(360deg)}}
.bp-status{display:flex;flex:0 0 auto;align-items:center;gap:8px;height:28px;padding:0 10px;box-sizing:border-box;border-top:0.5px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);font-size:11px;line-height:16px}
.bp-status-title{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.bp-status-right{display:inline-flex;flex:0 1 auto;align-items:center;gap:5px;min-width:0;max-width:68%;white-space:nowrap}
.bp-status-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
.bp-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}
.bp-dot.bp-dot-live{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary) 18%,transparent)}
.bp-dot.bp-dot-error{background:var(--dsw-alias-state-error-primary)}
.bp-status-error{color:var(--dsw-alias-state-error-primary)}
.bp-empty{display:flex;flex:1 1 auto;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:0;padding:24px;box-sizing:border-box;overflow:auto;text-align:center;color:var(--dsw-alias-label-secondary)}
.bp-empty-icon{display:flex;align-items:center;justify-content:center;width:56px;height:56px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:16px;color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1)}
.bp-empty-title{font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}
.bp-empty-hint{max-width:270px;font-size:12px;line-height:19px}
.bp-primary-btn{display:inline-flex;align-items:center;justify-content:center;height:30px;margin-top:4px;padding:0 14px;border:0;border-radius:9px;color:var(--dsw-alias-bg-base);background:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;font-weight:500;cursor:pointer}
.bp-primary-btn:hover{filter:brightness(1.06)}
.bp-primary-btn:disabled{opacity:.55;cursor:default}
.bp-empty-error{margin-top:2px;max-width:280px;color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px;word-break:break-word}
.bp-dock-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 8px;border:0;border-radius:8px;color:var(--dsw-alias-label-secondary);background:transparent;font:inherit;font-size:12px;line-height:16px;white-space:nowrap;cursor:pointer}
.bp-dock-btn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}
.bp-dock-dot{width:6px;height:6px;margin-left:1px;border-radius:50%;background:var(--dsw-alias-state-success-primary)}
.bp-fallback-note{margin:0;padding:5px 10px;border-top:0.5px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-base);font-size:11px;line-height:16px}
.bp-idle-overlay{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:24px;box-sizing:border-box;text-align:center;pointer-events:none;background:var(--dsw-alias-bg-base)}
.bp-idle-title{font-size:14px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}
.bp-idle-hint{max-width:280px;font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary)}
@media (max-width:900px){.bp-dock-label{display:none}}
@media (prefers-reduced-motion:reduce){.bp-spinner{animation-duration:2.4s}}
`;

    function StyleTag() { return h('style', { key: 'bp-style' }, CSS); }

    function Svg({ size, children, fill }) {
      return h('svg', {
        width: size || 16, height: size || 16, viewBox: '0 0 24 24', fill: fill || 'none',
        stroke: fill ? 'none' : 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      }, children);
    }
    function BackIcon() { return h(Svg, null, h('path', { d: 'M19 12H5M11 18l-6-6 6-6' })); }
    function ForwardIcon() { return h(Svg, null, h('path', { d: 'M5 12h14M13 6l6 6-6 6' })); }
    function ReloadIcon() { return h(Svg, null, h('path', { d: 'M20 12a8 8 0 1 1-2.34-5.66M20 4v6h-6' })); }
    function LockIcon() { return h(Svg, { size: 13 }, h('rect', { x: 5, y: 10.5, width: 14, height: 9.5, rx: 2.5 }), h('path', { d: 'M8 10.5V8a4 4 0 0 1 8 0v2.5' })); }
    function UnlockIcon() { return h(Svg, { size: 13 }, h('rect', { x: 5, y: 10.5, width: 14, height: 9.5, rx: 2.5 }), h('path', { d: 'M8 10.5V8a4 4 0 0 1 7.5-2' })); }
    function SiteIcon({ url }) {
      return /^https:\/\//i.test(String(url || '')) ? h(LockIcon) : h(UnlockIcon);
    }
    function describeBrowserError(code) {
      if (code === 'BROWSER_PROCESS_EXITED') return T.browserExited;
      if (code === 'PAGE_CRASHED') return T.pageCrashed;
      return String(code);
    }
    const SPECIAL_KEYS = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);
    /** Map a pointer in the object-fit: contain screenshot to browser viewport CSS pixels. */
    function mapClientPoint(image, viewport, clientX, clientY) {
      if (!image || !viewport || !viewport.width || !viewport.height) return null;
      const rect = image.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const contentWidth = image.naturalWidth || viewport.width;
      const contentHeight = image.naturalHeight || viewport.height;
      const scale = Math.min(rect.width / contentWidth, rect.height / contentHeight);
      const shownWidth = contentWidth * scale;
      const shownHeight = contentHeight * scale;
      const originX = rect.left + (rect.width - shownWidth) / 2;
      const originY = rect.top + (rect.height - shownHeight) / 2;
      const x = (clientX - originX) / scale;
      const y = (clientY - originY) / scale;
      if (x < 0 || y < 0 || x > contentWidth || y > contentHeight) return null;
      return { x, y };
    }
    /** The same globe DSH's own sidebar browser uses, drawn in the current color. */
    function GlobeLineIcon({ size }) {
      return h(Svg, { size: size || 16 },
        h('circle', { cx: 12, cy: 12, r: 7.5 }),
        h('path', { d: 'M4.5 12h15' }),
        h('path', { d: 'M12 19.5c1.7 0 3-3.4 3-7.5s-1.3-7.5-3-7.5' }),
        h('path', { d: 'M12 19.5c-1.7 0-3-3.4-3-7.5s1.3-7.5 3-7.5' }));
    }
    function GlobeIcon({ size }) {
      return h(Svg, { size: size || 28, fill: 'none' },
        h('circle', { cx: 12, cy: 12, r: 9 }),
        h('path', { d: 'M3 12h18M12 3c2.8 2.7 4.1 5.7 4.1 9S14.8 18.3 12 21c-2.8-2.7-4.1-5.7-4.1-9S9.2 5.7 12 3z' }));
    }

    /** Header utility: one click opens the live browser tab; a new agent browser session opens it automatically. */
    function DockButton() {
      const [state, setState] = useState(null);
      const [diagnostic, setDiagnostic] = useState('');
      useEffect(() => {
        let alive = true;
        let timer = null;
        const tick = async () => {
          try {
            const next = await apiJson('/state');
            if (!alive) return;
            setState(next);
            const signature = String(next.instanceId || '') + ':' + String(next.generation || 0);
            if (next.active && next.generation > 0 && signature !== autoOpenedSignature) {
              try {
                pluginCtx.sidebarRight.openTab(TAB_KIND);
                autoOpenedSignature = signature;
                setDiagnostic('');
              } catch (error) { setDiagnostic(String(error && error.message || error)); /* no on-screen Session yet: retry on the next poll */ }
            }
          } catch (error) { if (alive) setDiagnostic(String(error && error.message || error)); }
          finally { if (alive) timer = setTimeout(tick, 650); }
        };
        tick();
        return () => { alive = false; if (timer) clearTimeout(timer); };
      }, []);
      useEffect(() => {
        if (!NATIVE_VIEW) return undefined;
        let alive = true;
        let timer = null;
        const announce = async () => {
          try {
            await apiJson('/native/announce', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clientId: NATIVE_CLIENT_ID }),
            });
          } catch { /* the host may still be activating */ }
          finally { if (alive) timer = setTimeout(announce, 4000); }
        };
        announce();
        return () => { alive = false; if (timer) clearTimeout(timer); };
      }, []);
      const open = () => {
        try {
          pluginCtx.sidebarRight.openTab(TAB_KIND);
          if (state && state.generation) autoOpenedSignature = String(state.instanceId || '') + ':' + String(state.generation);
          setDiagnostic('');
        } catch (error) { setDiagnostic(String(error && error.message || error)); }
      };
      const label = T.openTitle + (diagnostic ? ' [' + diagnostic + ']' : '');
      return h(React.Fragment, null,
        h(StyleTag),
        h('button', { type: 'button', className: 'bp-dock-btn', onClick: open, title: label, 'aria-label': label },
          h(GlobeLineIcon, { size: 16 }),
          h('span', { className: 'bp-dock-label' }, diagnostic ? T.dockLabel + ' !' : T.dockLabel),
          state && state.active ? h('span', { className: 'bp-dock-dot', 'aria-hidden': true }) : null));
    }

    function PilotPanel(props) {
      const [state, setState] = useState(null);
      const [frame, setFrame] = useState(null);
      const [frameDiag, setFrameDiag] = useState('');
      const [connError, setConnError] = useState('');
      const [actionError, setActionError] = useState('');
      const [editing, setEditing] = useState(false);
      const [draft, setDraft] = useState('');
      const [busy, setBusy] = useState(false);
      const [takeover, setTakeover] = useState(false);
      const [nativeReady, setNativeReady] = useState(false);
      const stageRef = useRef(null);
      const nativeHostRef = useRef(null);
      const webviewRef = useRef(null);
      const imgRef = useRef(null);
      const inputRef = useRef(null);
      const composingRef = useRef(false);
      const lastMoveRef = useRef(0);
      const inputChainRef = useRef(Promise.resolve());
      const stateRef = useRef(state);
      stateRef.current = state;
      const frameMissesRef = useRef(0);
      const seenSignatureRef = useRef('');
      const active = Boolean(state && state.active);
      const hasFrame = Boolean(frame);

      // Serialize input so clicks, key presses, and text arrive in the order the user made them.
      const queueInput = useCallback((payload) => {
        inputChainRef.current = inputChainRef.current
          .then(() => apiJson('/input', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
          }))
          .catch((error) => { setActionError(T.inputFailed + String(error && error.message || error)); });
      }, []);

      useEffect(() => {
        let alive = true;
        let timer = null;
        const tick = async () => {
          try {
            const next = await apiJson('/state');
            if (!alive) return;
            const signature = String(next.instanceId || '') + ':' + String(next.generation || 0);
            if (seenSignatureRef.current && seenSignatureRef.current !== signature) setActionError('');
            seenSignatureRef.current = signature;
            setState(next);
            setConnError('');
          } catch (error) {
            if (alive) setConnError(String(error && error.message || error));
          } finally {
            if (alive) timer = setTimeout(tick, 480);
          }
        };
        tick();
        return () => { alive = false; if (timer) clearTimeout(timer); };
      }, []);

      useEffect(() => {
        // Native mode mounts the webview whenever the panel is on screen, not
        // only after the agent opens a page. Without this the view only exists
        // after an agent `open`, so a user could never type an address first.
        if (!NATIVE_VIEW) { setNativeReady(false); return undefined; }
        const host = nativeHostRef.current;
        if (!host) { setNativeReady(false); return undefined; }
        const bridge = NATIVE_BRIDGE;
        const clientId = 'bp-view-' + ((globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
          ? globalThis.crypto.randomUUID()
          : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
        const scope = 'browser-pilot:' + (props && typeof props.sessionId === 'string' && props.sessionId ? props.sessionId : 'default');
        let stopped = false;
        let webview = null;
        let lease = null;
        let reportTimer = null;
        let pollAbort = null;
        let polling = false;
        let lastError = '';
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const postJson = (path, payload) => apiJson(path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });

        function currentState() {
          if (!webview) return { url: '', title: '', loading: false, canGoBack: false, canGoForward: false, error: lastError, viewport: { width: 0, height: 0 } };
          let url = '';
          let title = '';
          try { url = webview.getURL() || ''; title = webview.getTitle() || ''; } catch { /* mid-navigation */ }
          const bootstrap = url.startsWith('about:blank#');
          if (bootstrap) { url = ''; title = ''; }
          let loading = false;
          let canGoBack = false;
          let canGoForward = false;
          let width = 0;
          let height = 0;
          try { loading = !bootstrap && webview.isLoading(); } catch { /* ignore */ }
          try { canGoBack = !bootstrap && webview.canGoBack(); canGoForward = !bootstrap && webview.canGoForward(); } catch { /* ignore */ }
          try { const rect = webview.getBoundingClientRect(); width = Math.round(rect.width); height = Math.round(rect.height); } catch { /* ignore */ }
          return { url, title, loading, canGoBack, canGoForward, error: lastError, viewport: { width, height } };
        }

        function emitState(delay = 60) {
          if (stopped || !webview) return;
          if (reportTimer !== null) clearTimeout(reportTimer);
          reportTimer = setTimeout(() => {
            reportTimer = null;
            if (stopped || !webview) return;
            postJson('/native/state', { clientId, state: currentState() }).catch(() => {});
          }, delay);
        }

        // Never poll webview.isLoading() in a loop: keep UI-responsive with a
        // short grace period that ends early when a document finishes loading.
        function waitBrief(view, delay = 650) {
          return new Promise((resolve) => {
            let settled = false;
            let timer = null;
            const finish = () => {
              if (settled) return;
              settled = true;
              if (timer !== null) clearTimeout(timer);
              view.removeEventListener('did-stop-loading', finish);
              resolve();
            };
            view.addEventListener('did-stop-loading', finish);
            timer = setTimeout(finish, delay);
          });
        }

        async function insertText(view, text) {
          const ok = await view.executeJavaScript(
            `(() => { try { return document.execCommand('insertText', false, ${JSON.stringify(text)}); } catch { return false; } })()`,
            true,
          );
          if (ok) return;
          if (typeof view.insertText === 'function') { await view.insertText(text); return; }
          throw new Error('Could not insert text into the focused field.');
        }

        const ELECTRON_KEYS = {
          Enter: 'Enter', Tab: 'Tab', Escape: 'Esc', Backspace: 'Backspace', Delete: 'Delete',
          ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
          Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', ' ': 'Space',
        };
        async function sendKey(view, key) {
          const code = ELECTRON_KEYS[key] || key;
          try { view.focus(); } catch { /* ignore */ }
          view.sendInputEvent({ type: 'keyDown', keyCode: code });
          if (code.length === 1) view.sendInputEvent({ type: 'char', keyCode: code });
          view.sendInputEvent({ type: 'keyUp', keyCode: code });
        }

        async function runCommand(command) {
          const method = String(command.method || '');
          const params = command.params || {};
          if (!webview) throw new Error('The native web view is not ready.');
          switch (method) {
            case 'open': {
              lastError = '';
              // loadURL settles on did-finish-load or did-fail-load, which is
              // the real signal that the page is ready. Racing a short timer
              // used to give up on slow pages and then drop their late result,
              // leaving the Host thinking the view was still blank.
              try {
                await webview.loadURL(String(params.url));
              } catch (error) {
                // ERR_ABORTED (-3) is a navigation superseded by another one,
                // such as a redirect chain; it is not a failure to open.
                const code = error && error.errno !== undefined ? error.errno : error && error.code;
                if (code !== -3) {
                  lastError = String(error && error.message || error);
                  emitState(0);
                }
              }
              await sleep(200);
              if (lastError) throw new Error(lastError);
              return { ok: true, state: currentState() };
            }
            case 'snapshot': {
              const value = await webview.executeJavaScript(String(params.code), true);
              return { ok: true, value, state: currentState() };
            }
            case 'click': {
              let point;
              if (params.code) {
                point = await webview.executeJavaScript(String(params.code), true);
                if (!point || !point.ok) throw new Error((point && point.reason) || 'Could not locate the target element.');
              } else {
                point = { x: Number(params.x), y: Number(params.y), tag: params.tag || 'coordinates' };
              }
              const x = Math.round(Number(point.x));
              const y = Math.round(Number(point.y));
              if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Invalid click point.');
              try { webview.focus(); } catch { /* ignore */ }
              webview.sendInputEvent({ type: 'mouseMove', x, y });
              webview.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
              webview.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
              await sleep(320);
              await waitBrief(webview, 700);
              emitState(0);
              return { ok: true, value: { x: point.x, y: point.y, tag: point.tag || 'element' }, state: currentState() };
            }
            case 'type': {
              if (params.focusCode) {
                const focus = await webview.executeJavaScript(String(params.focusCode), true);
                if (!focus || !focus.ok) throw new Error((focus && focus.reason) || 'Could not focus the target field.');
              }
              if (params.text) await insertText(webview, String(params.text));
              if (params.submit) await sendKey(webview, 'Enter');
              await sleep(220);
              await waitBrief(webview, 700);
              emitState(0);
              return { ok: true, state: currentState() };
            }
            case 'key': {
              await sendKey(webview, String(params.key));
              await sleep(200);
              await waitBrief(webview, 600);
              emitState(0);
              return { ok: true, state: currentState() };
            }
            case 'scroll': {
              let point;
              if (params.code) {
                point = await webview.executeJavaScript(String(params.code), true);
                if (!point || !point.ok) throw new Error((point && point.reason) || 'Could not locate the scroll target.');
              } else {
                point = { x: Number(params.x), y: Number(params.y) };
              }
              const delta = Math.round(Number(params.deltaY) || 0);
              await webview.executeJavaScript(`(() => {
                const x = ${Math.round(Number(point.x))}, y = ${Math.round(Number(point.y))};
                let node = document.elementFromPoint(x, y);
                while (node && node !== document.body && node !== document.documentElement) {
                  const style = getComputedStyle(node);
                  if (/(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 2) {
                    node.scrollBy(0, ${delta});
                    return { kind: 'element', y: node.scrollTop };
                  }
                  node = node.parentElement;
                }
                window.scrollBy(0, ${delta});
                return { kind: 'window', y: window.scrollY };
              })()`, true);
              await sleep(260);
              emitState(0);
              return { ok: true, state: currentState() };
            }
            case 'eval': {
              const value = await webview.executeJavaScript(String(params.code), true);
              return { ok: true, value, state: currentState() };
            }
            case 'back':
            case 'forward': {
              const allowed = method === 'back' ? webview.canGoBack() : webview.canGoForward();
              if (!allowed) throw new Error(method === 'back' ? 'There is no earlier page in history.' : 'There is no later page in history.');
              lastError = '';
              if (method === 'back') webview.goBack(); else webview.goForward();
              await sleep(180);
              await waitBrief(webview, 800);
              emitState(0);
              return { ok: true, state: currentState() };
            }
            case 'reload': {
              lastError = '';
              webview.reload();
              await sleep(180);
              await waitBrief(webview, 800);
              emitState(0);
              return { ok: true, state: currentState() };
            }
            default:
              throw new Error('Unknown native command: ' + method);
          }
        }

        async function pollLoop() {
          while (!stopped) {
            pollAbort = new AbortController();
            try {
              const response = await fetch(API + '/native/poll?clientId=' + encodeURIComponent(clientId), { cache: 'no-store', signal: pollAbort.signal });
              if (stopped) return;
              if (!response.ok) throw new Error('HTTP ' + response.status);
              const data = await response.json();
              if (stopped) return;
              if (data && data.retired) return;
              const command = data && data.command;
              if (!command) continue;
              let result = null;
              let error = null;
              try { result = await runCommand(command); }
              catch (failure) { error = String(failure && failure.message || failure); lastError = error; emitState(0); }
              try { await postJson('/native/result', { clientId, id: command.id, result, error }); } catch { /* host may have reloaded */ }
            } catch (error) {
              if (stopped || error && error.name === 'AbortError') return;
              await sleep(350);
            }
          }
        }

        function onDomReady() {
          if (stopped || !webview) return;
          setNativeReady(true);
          emitState(0);
          if (!polling) { polling = true; pollLoop(); }
        }

        setActionError('');
        setNativeReady(false);
        (async () => {
          try {
            const reservation = await bridge.acquire(scope);
            if (stopped) { await bridge.release(reservation.lease).catch(() => {}); return; }
            lease = reservation.lease;
            const element = document.createElement('webview');
            element.className = 'bp-native-view';
            element.setAttribute('partition', reservation.partition);
            element.setAttribute('allowpopups', '');
            element.setAttribute('src', 'about:blank#' + reservation.lease);
            element.setAttribute('name', reservation.lease);
            if (NATIVE_USER_AGENT) element.setAttribute('useragent', NATIVE_USER_AGENT);
            element.setAttribute('data-browser-pilot-native', 'webview');
            element.setAttribute('aria-label', T.tabTitle);
            webview = element;
            webviewRef.current = element;
            element.addEventListener('dom-ready', onDomReady);
            element.addEventListener('did-start-loading', () => { if (!stopped) { lastError = ''; emitState(); } });
            element.addEventListener('did-stop-loading', () => { if (!stopped) emitState(); });
            element.addEventListener('did-start-navigation', (event) => { if (!stopped && event && event.isMainFrame) { lastError = ''; emitState(); } });
            element.addEventListener('did-navigate', () => { if (!stopped) { lastError = ''; emitState(); } });
            element.addEventListener('did-navigate-in-page', (event) => { if (!stopped && event && event.isMainFrame) emitState(); });
            element.addEventListener('page-title-updated', () => { if (!stopped) emitState(); });
            element.addEventListener('did-fail-load', (event) => {
              if (stopped || !event || !event.isMainFrame || event.errorCode === -3) return;
              lastError = event.errorDescription || ('ERR_' + event.errorCode);
              emitState(0);
            });
            element.addEventListener('render-process-gone', () => {
              if (stopped) return;
              lastError = '渲染进程已退出';
              emitState(0);
            });
            host.replaceChildren(element);
          } catch (error) {
            if (!stopped) setActionError(T.nativeInitFailed + String(error && error.message || error));
          }
        })();

        return () => {
          stopped = true;
          if (reportTimer !== null) clearTimeout(reportTimer);
          try { if (pollAbort) pollAbort.abort(); } catch { /* ignore */ }
          try { if (webview) webview.remove(); } catch { /* ignore */ }
          webviewRef.current = null;
          webview = null;
          setNativeReady(false);
          if (lease) { try { Promise.resolve(bridge.release(lease)).catch(() => {}); } catch { /* ignore */ } lease = null; }
          const generation = stateRef.current && Number.isFinite(stateRef.current.generation) ? stateRef.current.generation : 0;
          postJson('/native/disconnected', { clientId, generation }).catch(() => {});
        };
        // Mount once for the panel's lifetime. Keying this on `active` rebuilt
        // the webview whenever a page appeared or disappeared, so a command
        // could navigate one instance while a snapshot read a fresh blank one.
      }, []);

      useEffect(() => {
        if (NATIVE_VIEW) { setFrame(null); setFrameDiag(''); return undefined; }
        let alive = true;
        let timer = null;
        let objectUrl = null;
        let activeController = null;
        if (!active) { frameMissesRef.current = 0; setFrame(null); setFrameDiag(''); return undefined; }
        const tick = async () => {
          activeController = new AbortController();
          const abortTimer = setTimeout(() => activeController.abort(), 5000);
          try {
            const response = await fetch(API + '/screenshot?t=' + Date.now(), { cache: 'no-store', signal: activeController.signal });
            if (!alive) return;
            if (response.ok) {
              const blob = await response.blob();
              if (!alive || !blob.size) return;
              const nextUrl = URL.createObjectURL(blob);
              if (objectUrl) URL.revokeObjectURL(objectUrl);
              objectUrl = nextUrl;
              setFrame(nextUrl);
              setFrameDiag('');
              frameMissesRef.current = 0;
            } else if (response.status !== 204) {
              frameMissesRef.current += 1;
              setFrameDiag(objectUrl ? T.frameStalled : T.frameUnavailable);
            } else {
              frameMissesRef.current += 1;
              if (frameMissesRef.current >= 4) setFrameDiag(objectUrl ? T.frameStalled : T.frameUnavailable);
            }
          } catch (error) {
            if (alive) setFrameDiag(objectUrl ? T.frameStalled : T.frameUnavailable);
          } finally {
            clearTimeout(abortTimer);
            if (alive) timer = setTimeout(tick, 300);
          }
        };
        tick();
        return () => {
          alive = false;
          if (timer) clearTimeout(timer);
          try { activeController && activeController.abort(); } catch { /* ignore */ }
          if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
      }, [active]);

      useEffect(() => {
        if (!active && takeover) setTakeover(false);
      }, [active, takeover]);

      useEffect(() => {
        if (!takeover || !active || !hasFrame) return;
        const element = inputRef.current;
        if (!element) return;
        try { element.focus({ preventScroll: true }); } catch { /* ignore */ }
      }, [takeover, active, hasFrame]);

      useEffect(() => {
        if (!takeover || !active || !hasFrame) return undefined;
        const element = inputRef.current;
        if (!element) return undefined;
        const onWheel = (event) => {
          event.preventDefault();
          const point = mapClientPoint(imgRef.current, stateRef.current && stateRef.current.viewport, event.clientX, event.clientY);
          if (!point) return;
          queueInput({
            type: 'mouse', event: 'wheel', x: point.x, y: point.y,
            deltaX: Math.max(-1200, Math.min(1200, event.deltaX || 0)),
            deltaY: Math.max(-1200, Math.min(1200, event.deltaY || 0)),
          });
        };
        element.addEventListener('wheel', onWheel, { passive: false });
        return () => element.removeEventListener('wheel', onWheel);
      }, [takeover, active, hasFrame, queueInput]);

      useEffect(() => {
        if (NATIVE_VIEW) return undefined;
        const element = stageRef.current;
        if (!element || !active) return undefined;
        let disposed = false;
        let timer = null;
        let lastWidth = 0;
        let lastHeight = 0;
        const send = async () => {
          if (disposed) return;
          const rect = element.getBoundingClientRect();
          const width = Math.round(rect.width);
          const height = Math.round(rect.height);
          if (width < 40 || height < 40) return;
          if (Math.abs(width - lastWidth) < 2 && Math.abs(height - lastHeight) < 2) return;
          lastWidth = width;
          lastHeight = height;
          try {
            await apiJson('/viewport', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ width, height }),
            });
          } catch { /* the next resize or session will try again */ }
        };
        const schedule = () => { if (timer) clearTimeout(timer); timer = setTimeout(send, 140); };
        let observer = null;
        if (typeof ResizeObserver !== 'undefined') { observer = new ResizeObserver(schedule); observer.observe(element); }
        else window.addEventListener('resize', schedule);
        send();
        return () => {
          disposed = true;
          if (timer) clearTimeout(timer);
          if (observer) observer.disconnect(); else window.removeEventListener('resize', schedule);
        };
      }, [active]);

      const control = useCallback(async (body) => {
        setBusy(true);
        try {
          const result = await apiJson('/control', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          });
          if (result && result.state) setState(result.state);
          setConnError('');
          setActionError('');
          return result;
        } catch (error) {
          setActionError(String(error && error.message || error));
          return null;
        } finally { setBusy(false); }
      }, []);

      const go = useCallback(() => {
        const value = draft.trim();
        if (!value) return;
        setEditing(false);
        control({ action: 'go', value });
      }, [draft, control]);

      const eventPoint = (event) => mapClientPoint(
        imgRef.current, stateRef.current && stateRef.current.viewport, event.clientX, event.clientY,
      );
      const onHumanMouseDown = (event) => {
        if (!takeover || !active) return;
        const point = eventPoint(event);
        if (!point) return;
        event.preventDefault();
        try { event.currentTarget.focus({ preventScroll: true }); } catch { /* ignore */ }
        queueInput({ type: 'mouse', event: 'down', x: point.x, y: point.y, button: event.button, buttons: event.buttons, clickCount: event.detail || 1 });
      };
      const onHumanMouseUp = (event) => {
        if (!takeover || !active) return;
        const point = eventPoint(event);
        if (!point) return;
        event.preventDefault();
        queueInput({ type: 'mouse', event: 'up', x: point.x, y: point.y, button: event.button, buttons: event.buttons, clickCount: event.detail || 1 });
      };
      const onHumanMouseMove = (event) => {
        if (!takeover || !active || !event.buttons) return;
        const now = Date.now();
        if (now - lastMoveRef.current < 45) return;
        const point = eventPoint(event);
        if (!point) return;
        lastMoveRef.current = now;
        queueInput({ type: 'mouse', event: 'move', x: point.x, y: point.y, buttons: event.buttons });
      };
      const onHumanKeyDown = (event) => {
        if (!takeover || !active) return;
        if (composingRef.current || event.nativeEvent.isComposing || event.key === 'Process') return;
        if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta' || event.key === 'CapsLock') return;
        const modifiers = (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
        const command = event.ctrlKey || event.metaKey || event.altKey;
        // Let the textarea's native paste populate the input event; text is then sent with insertText.
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') return;
        if (command) {
          if (event.key.length > 1 && !SPECIAL_KEYS.has(event.key)) return;
          event.preventDefault();
          queueInput({ type: 'key', key: event.key.length === 1 ? event.key.toLowerCase() : event.key, modifiers });
          return;
        }
        if (SPECIAL_KEYS.has(event.key)) {
          event.preventDefault();
          queueInput({ type: 'key', key: event.key, modifiers });
        }
      };
      const onHumanInput = (event) => {
        if (!takeover) return;
        if (composingRef.current || event.nativeEvent.isComposing) return;
        const inputType = String(event.nativeEvent.inputType || '');
        if (inputType.includes('Composition')) { event.target.value = ''; return; }
        const pasted = inputType === 'insertFromPaste' || inputType === 'insertFromDrop';
        const text = pasted ? event.target.value : (typeof event.nativeEvent.data === 'string' ? event.nativeEvent.data : event.target.value);
        if (text) queueInput({ type: 'text', text });
        event.target.value = '';
      };
      const onHumanCompositionStart = () => { composingRef.current = true; };
      const onHumanCompositionEnd = (event) => {
        composingRef.current = false;
        const text = event.data || '';
        if (text) queueInput({ type: 'text', text });
        if (inputRef.current) inputRef.current.value = '';
      };
      const toggleTakeover = () => {
        if (!active || !hasFrame) return;
        setTakeover((previous) => {
          const next = !previous;
          if (!next) {
            composingRef.current = false;
            if (inputRef.current) { inputRef.current.value = ''; inputRef.current.blur(); }
          }
          return next;
        });
        setActionError('');
      };

      const hostError = connError;
      const browserError = state && state.error ? describeBrowserError(state.error) : '';
      const pageError = active && browserError ? T.browserError + ': ' + browserError : '';
      const stoppedError = !active && browserError ? browserError : '';
      const statusError = hostError || actionError || pageError || stoppedError;
      const statusProblem = statusError || (active && frameDiag ? frameDiag : '');
      const loading = Boolean(active && state && state.loading);
      const title = state && state.title ? state.title : '';
      const dotClass = 'bp-dot' + (statusProblem ? ' bp-dot-error' : (active && (NATIVE_VIEW ? nativeReady : (frame && !frameDiag)) ? ' bp-dot-live' : ''));
      let statusRight;
      if (hostError) statusRight = T.hostError;
      else if (actionError) statusRight = actionError;
      else if (pageError) statusRight = pageError;
      else if (stoppedError) statusRight = stoppedError;
      else if (loading) statusRight = T.loading;
      else if (active) statusRight = NATIVE_VIEW ? (nativeReady ? T.nativeStatus : T.connecting) : (takeover ? T.takeoverStatus : (frameDiag || (frame ? T.live : T.connecting)));
      else statusRight = '';
      const statusTitle = stoppedError ? T.stoppedTitle : (title || (active ? (loading ? T.loading : '') : T.idleTitle));
      const emptyTitle = stoppedError ? T.stoppedTitle : T.idleTitle;
      const emptyHint = stoppedError ? T.stoppedHint : T.idleHint;
      const emptyError = actionError || stoppedError || (connError ? T.hostError : '');

      return h('div', { className: 'bp-root' },
        h(StyleTag),
        h('div', { className: 'bp-toolbar' },
          h('button', { type: 'button', className: 'bp-iconbtn', title: T.back, 'aria-label': T.back, disabled: busy || !active || !(state && state.canGoBack), onClick: () => control({ action: 'back' }) }, h(BackIcon)),
          h('button', { type: 'button', className: 'bp-iconbtn', title: T.forward, 'aria-label': T.forward, disabled: busy || !active || !(state && state.canGoForward), onClick: () => control({ action: 'forward' }) }, h(ForwardIcon)),
          h('button', { type: 'button', className: 'bp-iconbtn', title: T.reload, 'aria-label': T.reload, disabled: busy || !active, onClick: () => control({ action: 'reload' }) }, h(ReloadIcon)),
          h('div', { className: 'bp-address' },
            h('span', { className: 'bp-address-icon' }, h(SiteIcon, { url: state && state.url })),
            h('input', {
              className: 'bp-address-input', type: 'text', spellCheck: false, autoComplete: 'off', 'aria-label': T.address,
              placeholder: T.address, value: editing ? draft : (state && state.url ? state.url : ''),
              onFocus: (event) => { setEditing(true); setDraft(state && state.url ? state.url : ''); event.target.select(); },
              onBlur: () => setEditing(false),
              onChange: (event) => setDraft(event.target.value),
              onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); go(); } else if (event.key === 'Escape') { setEditing(false); event.target.blur(); } },
            })),
          !NATIVE_VIEW ? h('button', {
            type: 'button', className: 'bp-takeover', 'aria-pressed': takeover,
            'aria-label': takeover ? T.takeoverTitleOn : T.takeoverTitleOff,
            title: takeover ? T.takeoverTitleOn : T.takeoverTitleOff,
            disabled: !active || !hasFrame, onClick: toggleTakeover,
          }, takeover ? T.takeoverOn : T.takeoverOff) : null),
        // Native mode always draws the stage so the webview stays mounted and a
        // user can navigate by hand; the idle hint overlays it instead of
        // replacing it. The screenshot mode keeps the old empty state.
        !NATIVE_VIEW && !active
          ? h('div', { className: 'bp-empty' },
              h('div', { className: 'bp-empty-icon' }, h(GlobeIcon, { size: 28 })),
              h('div', { className: 'bp-empty-title' }, emptyTitle),
              h('div', { className: 'bp-empty-hint' }, emptyHint),
              h('button', { type: 'button', className: 'bp-primary-btn', disabled: busy, onClick: () => control({ action: 'go', value: 'https://example.com' }) }, busy ? T.connecting : T.tryExample),
              emptyError ? h('div', { className: 'bp-empty-error' }, emptyError) : null)
          : h('div', { className: 'bp-stage' + (!NATIVE_VIEW && takeover ? ' bp-stage-takeover' : ''), ref: stageRef },
              NATIVE_VIEW ? h('div', { ref: nativeHostRef, className: 'bp-native-host' }) : null,
              NATIVE_VIEW && !active
                ? h('div', { className: 'bp-idle-overlay' },
                    h('div', { className: 'bp-idle-title' }, emptyTitle),
                    h('div', { className: 'bp-idle-hint' }, T.nativeIdleHint),
                    emptyError ? h('div', { className: 'bp-empty-error' }, emptyError) : null)
                : null,
              !NATIVE_VIEW && frame ? h('img', { ref: imgRef, className: 'bp-frame', src: frame, alt: title || T.frameAlt, title: takeover ? T.humanInputLabel : T.watchHint, draggable: false }) : null,
              !NATIVE_VIEW && frame && takeover ? h('textarea', {
                ref: inputRef, className: 'bp-human-input', rows: 1, wrap: 'off',
                'aria-label': T.humanInputLabel, spellCheck: false, autoComplete: 'off', autoCorrect: 'off', autoCapitalize: 'off',
                onMouseDown: onHumanMouseDown, onMouseUp: onHumanMouseUp, onMouseMove: onHumanMouseMove,
                onKeyDown: onHumanKeyDown, onInput: onHumanInput,
                onCompositionStart: onHumanCompositionStart, onCompositionEnd: onHumanCompositionEnd,
                onContextMenu: (event) => event.preventDefault(),
              }) : null,
              loading ? h('div', { className: 'bp-loading', role: 'status' }, h('span', { className: 'bp-spinner', 'aria-hidden': true }), T.loading) : null),
        h('div', { className: 'bp-status', role: 'status', 'aria-live': 'polite', title: statusProblem || title },
          h('span', { className: 'bp-status-title' }, statusTitle),
          h('span', { className: 'bp-status-right' },
            statusRight ? h('span', { className: 'bp-status-text' + (statusProblem ? ' bp-status-error' : '') }, statusRight) : null,
            h('span', { className: dotClass, 'aria-hidden': true }))),
        // On the Web UI (no desktop bridge) say why this is the screenshot
        // view instead of the native one, so the fallback is never a mystery.
        !NATIVE_VIEW
          ? h('p', { className: 'bp-fallback-note', title: T.nativeNoBridge }, T.nativeNoBridge)
          : null);
    }

    return {
      inject: ['slots', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        pluginCtx = ctx;
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID, kind: TAB_KIND, title: () => T.tabTitle, keepMounted: NATIVE_VIEW,
        }), 'browser-pilot.tab');
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: TAB_ID,
        }, PilotPanel)), 'browser-pilot.view');
        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities', id: 'browser-pilot', order: 40,
        }, DockButton)), 'browser-pilot.dock');
      },
    };
  },
});
