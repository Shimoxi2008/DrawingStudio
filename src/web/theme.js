/*!
 * theme.js — DrawingStudio 暗色模式（自包含，无依赖）
 * 版本 1.0.0
 *
 * 职责（three.js 侧由 app.js 的 window.__dsApplyTheme 负责）：
 *   1. 注入暗色 CSS（html[data-theme="dark"] 覆盖 token 与组件色）
 *   2. 顶栏 26px 主题按钮：跟随系统 → 浅色 → 深色 三态循环
 *   3. localStorage 记忆；auto 跟随 prefers-color-scheme
 *   4. 切换时调用 window.__dsApplyTheme('light'|'dark')（若存在）
 *   5. 图纸纸面（.viewsWrap / .dbox）保持浅色，只暗外围 UI
 *   6. 首屏防闪白：脚本一执行就设 html 背景 + color-scheme
 *
 * 用法：放在 <head> 末尾（越早越好，避免首帧白闪）
 *   <link rel="stylesheet" ...>（如有）
 *   <script src="theme.js"></script>
 * 放在 </body> 前也能工作，但首帧可能已经按浅色画过一次。
 *
 * 对外接口：window.Theme
 *   Theme.mode       'auto' | 'light' | 'dark'
 *   Theme.resolved   'light' | 'dark'
 *   Theme.set(mode)  设置并记忆
 *   Theme.cycle()    三态循环
 *   Theme.apply()    按当前 mode 重新应用（app.js 初始化完成后可调一次）
 */
(function (global) {
  'use strict';

  if (global.Theme && global.Theme.version) return;

  var VERSION = '1.0.0';
  var KEY = 'ds.theme';
  var MODES = ['auto', 'light', 'dark'];
  var DARK_BG = '#151917';
  var LIGHT_BG = '#ECEEEC';

  /* ---------------------------------------------------------------
     1. 暗色 CSS
     --------------------------------------------------------------- */
  var CSS = [
    /* 首帧底色 & 原生控件配色 */
    'html{background:' + LIGHT_BG + '}',
    'html[data-theme="light"]{color-scheme:light;background:' + LIGHT_BG + '}',
    'html[data-theme="dark"]{color-scheme:dark;background:' + DARK_BG + '}',

    /* token */
    'html[data-theme="dark"]{',
    '  --bg:#151917;',
    '  --panel:#1C211E;',
    '  --line:#2E3631;',
    '  --line-2:#3A453F;',
    '  --ink:#E7EBE8;',
    '  --ink-2:#A9B4AD;',
    '  --ink-3:#8B978F;',
    '  --green:#6FBF95;',
    '  --green-deep:#8ED0AE;',
    '  --orange:#E2835E;',
    '  --orange-soft:#3A2620;',
    '  --chip:#232925;',
    '  --sh-1:0 1px 2px rgba(0,0,0,.35);',
    '  --sh-2:0 4px 12px rgba(0,0,0,.45);',
    '  --sh-3:0 12px 32px rgba(0,0,0,.55);',
    '}',

    /* 基础 */
    'html[data-theme="dark"] body{background:var(--bg);color:var(--ink)}',
    'html[data-theme="dark"] .logo svg{stroke:#6FBF95}',
    'html[data-theme="dark"] .tabs{background:#232925}',
    'html[data-theme="dark"] .tabs button.on{background:#2E3631;color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.4)}',

    /* 控件 */
    'html[data-theme="dark"] select,',
    'html[data-theme="dark"] input[type=number],',
    'html[data-theme="dark"] input[type=text]{background:#232925;border-color:#3A453F;color:var(--ink)}',
    'html[data-theme="dark"] ::placeholder{color:#6F7B74}',
    'html[data-theme="dark"] .btn{background:#232925;border-color:#3A453F;color:var(--ink)}',
    'html[data-theme="dark"] .btn:hover{border-color:var(--green);color:var(--green)}',
    'html[data-theme="dark"] .btn:disabled{background:#1C211E;border-color:#2E3631;color:#6F7B74}',
    'html[data-theme="dark"] .btn.primary,',
    'html[data-theme="dark"] .install-btn{background:#6FBF95;border-color:#6FBF95;color:#0E1410}',
    'html[data-theme="dark"] .btn.primary:hover,',
    'html[data-theme="dark"] .install-btn:hover{background:#8ED0AE;border-color:#8ED0AE;color:#0E1410}',
    'html[data-theme="dark"] .btn.primary:active{background:#5FB187}',
    'html[data-theme="dark"] button:focus-visible,',
    'html[data-theme="dark"] input:focus-visible,',
    'html[data-theme="dark"] select:focus-visible,',
    'html[data-theme="dark"] .shape:focus-visible,',
    'html[data-theme="dark"] .obj:focus-visible{outline-color:#6FBF95}',

    /* chips */
    'html[data-theme="dark"] .chip{background:#232925;border-color:#3A453F;color:var(--ink-2)}',
    'html[data-theme="dark"] .chip.on{background:rgba(111,191,149,.14);border-color:rgba(111,191,149,.45);color:#BFE6D0}',
    'html[data-theme="dark"] .chip.warm{color:var(--orange);border-color:#5A3A2C}',
    'html[data-theme="dark"] .chip.warm.on{background:rgba(226,131,94,.15);border-color:rgba(226,131,94,.45);color:#F0B49B}',

    /* 三维画布外框 */
    'html[data-theme="dark"] .stage{',
    '  background:linear-gradient(180deg,#1B201D 0%,#121614 100%);',
    '  border-color:#2E3631;',
    '  box-shadow:inset 0 1px 0 rgba(255,255,255,.04),0 1px 2px rgba(0,0,0,.5)',
    '}',
    'html[data-theme="dark"] .vlabel{color:#77837C}',

    /* 状态栏 / 面板 */
    'html[data-theme="dark"] .statusbar{background:#1C211E;box-shadow:0 1px 2px rgba(0,0,0,.4)}',
    'html[data-theme="dark"] .right{background:var(--panel);border-left-color:var(--line)}',
    'html[data-theme="dark"] .sec{border-bottom-color:var(--line)}',

    /* 滑块 */
    'html[data-theme="dark"] input[type=range]::-webkit-slider-thumb{border-color:#1C211E}',
    'html[data-theme="dark"] input[type=range]::-moz-range-thumb{border-color:#1C211E}',

    /* 对象列表 / 形体库 / 分段控件 */
    'html[data-theme="dark"] .obj{background:#232925;border-color:var(--line)}',
    'html[data-theme="dark"] .obj.on{background:rgba(111,191,149,.12);border-color:rgba(111,191,149,.45)}',
    'html[data-theme="dark"] .shape{background:#232925;border-color:#3A453F}',
    'html[data-theme="dark"] .shape:hover{background:#28302B;color:var(--green)}',
    'html[data-theme="dark"] .seg button{background:#232925;color:var(--ink-2)}',
    'html[data-theme="dark"] .seg button.on{background:#6FBF95;color:#0E1410}',
    'html[data-theme="dark"] .seg button+button{border-left-color:var(--line)}',

    /* 空状态卡 */
    'html[data-theme="dark"] .es-card{background:rgba(28,33,30,.94);border-color:#3A453F}',

    /* 图纸纸面：保持浅色纸（AutoCAD paper space 惯例）。
       在纸面容器内重定义 token，边框/说明文字自动回到浅色方案。 */
    'html[data-theme="dark"] .viewsWrap,',
    'html[data-theme="dark"] .dbox{',
    '  --line:#E2E6E2;',
    '  --line-2:#D5DBD6;',
    '  --ink-2:#4A564E;',
    '  --ink-3:#6F7B74;',
    '  border-color:#3A453F;',
    '}',
    'html[data-theme="dark"] .viewsWrap{background:#FAFBF8}',
    'html[data-theme="dark"] .dbox{background:#FFFFFF}',
    'html[data-theme="dark"] .dbox .clr{background:#FFFFFF;color:#6F7B74}',
    'html[data-theme="dark"] .dbox .clr:hover{color:#C25A38}',
    /* 图纸预览/就地编辑仍是纸面 */
    'html[data-theme="dark"] #sheetHost{background:#DFE3DF}',
    'html[data-theme="dark"] #tbInline{background:#FFFFFF;color:#1E2621}',

    /* 由视图建形右侧的三维预览（不是纸面） */
    'html[data-theme="dark"] .prevWrap{background:#191E1B;border-color:#2E3631}',

    /* 内联样式的浮层与代码块 */
    'html[data-theme="dark"] #boot{background:rgba(21,25,23,.92) !important}',
    'html[data-theme="dark"] #boot > div{color:#A9B4AD !important}',
    'html[data-theme="dark"] #boot > div > div{color:#E7EBE8 !important}',
    'html[data-theme="dark"] #onboard{background:#1C211E !important;border-color:#2E3631 !important;box-shadow:0 8px 24px rgba(0,0,0,.55) !important}',
    'html[data-theme="dark"] #shortcuts > div{background:#1C211E !important}',
    'html[data-theme="dark"] #dgpOverlay > div{background:#1C211E !important}',
    'html[data-theme="dark"] #nsPanel{background:#1C211E !important;border-color:#2E3631 !important}',
    'html[data-theme="dark"] pre#repairReport,',
    'html[data-theme="dark"] pre#featureIO,',
    'html[data-theme="dark"] pre#dpPreview,',
    'html[data-theme="dark"] pre#dgpStatus{background:#232925 !important;border-color:#2E3631 !important;color:#A9B4AD !important}',
    'html[data-theme="dark"] #sketchHint{color:#A9B4AD !important}',

    /* 提示条 */
    'html[data-theme="dark"] .toast{background:rgba(8,11,9,.94);color:#E7EBE8}'
  ].join('\n');

  /* ---------------------------------------------------------------
     2. 状态
     --------------------------------------------------------------- */
  var state = { mode: 'auto', resolved: 'light', notified: '' };

  var mq = global.matchMedia ? global.matchMedia('(prefers-color-scheme: dark)') : null;

  function readMode() {
    try {
      var v = global.localStorage.getItem(KEY);
      return MODES.indexOf(v) >= 0 ? v : 'auto';
    } catch (e) { return 'auto'; }
  }

  function writeMode(m) {
    try { global.localStorage.setItem(KEY, m); } catch (e) { /* 隐私模式 */ }
  }

  function resolve(mode) {
    if (mode === 'dark' || mode === 'light') return mode;
    return (mq && mq.matches) ? 'dark' : 'light';
  }

  function injectCss() {
    if (document.getElementById('ds-theme-css')) return;
    var st = document.createElement('style');
    st.id = 'ds-theme-css';
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  function notify(resolved) {
    var fn = global.__dsApplyTheme;
    if (typeof fn === 'function') {
      try { fn(resolved); } catch (e) {
        if (global.console && console.warn) console.warn('[theme] __dsApplyTheme failed:', e);
      }
    }
    state.notified = resolved;
  }

  /* ---------------------------------------------------------------
     3. 应用
     --------------------------------------------------------------- */
  function apply(mode) {
    mode = MODES.indexOf(mode) >= 0 ? mode : 'auto';
    var resolved = resolve(mode);
    var root = document.documentElement;

    state.mode = mode;
    state.resolved = resolved;

    root.setAttribute('data-theme', resolved);
    root.setAttribute('data-theme-mode', mode);
    root.style.colorScheme = resolved;
    root.style.backgroundColor = resolved === 'dark' ? DARK_BG : LIGHT_BG;

    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      if (!meta.getAttribute('data-light')) meta.setAttribute('data-light', meta.getAttribute('content') || '#2C6448');
      meta.setAttribute('content', resolved === 'dark' ? DARK_BG : meta.getAttribute('data-light'));
    }

    notify(resolved);
    render();
    return resolved;
  }

  /* ---------------------------------------------------------------
     4. 顶栏按钮
     --------------------------------------------------------------- */
  var SVG_OPEN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';

  var GLYPH = {
    /* 跟随系统：显示器 */
    auto: SVG_OPEN +
      '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
    /* 浅色：太阳 */
    light: SVG_OPEN +
      '<circle cx="12" cy="12" r="4"/>' +
      '<path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>' +
      '</svg>',
    /* 深色：月亮 */
    dark: SVG_OPEN +
      '<path d="M20.5 14.3A8.5 8.5 0 1 1 9.7 3.5a6.7 6.7 0 0 0 10.8 10.8z"/></svg>'
  };

  var LABEL = {
    auto: '主题：跟随系统（点击切到浅色）',
    light: '主题：浅色（点击切到深色）',
    dark: '主题：深色（点击切到跟随系统）'
  };

  function render() {
    var btn = document.getElementById('themeToggle');
    if (!btn) return;
    if (btn.getAttribute('data-mode') !== state.mode) {
      btn.innerHTML = GLYPH[state.mode];
      btn.setAttribute('data-mode', state.mode);
    }
    btn.title = LABEL[state.mode];
    btn.setAttribute('aria-label', LABEL[state.mode]);
  }

  function mount() {
    if (document.getElementById('themeToggle')) { render(); return; }
    var topbar = document.querySelector('.topbar');
    if (!topbar) return;

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'themeToggle';
    btn.className = 'btn icon';
    btn.setAttribute('data-mode', '');
    btn.addEventListener('click', function () { api.cycle(); });

    var anchor = document.getElementById('installBtn');
    if (anchor && anchor.parentNode === topbar) topbar.insertBefore(btn, anchor);
    else topbar.appendChild(btn);

    render();
  }

  /* ---------------------------------------------------------------
     5. 对外接口
     --------------------------------------------------------------- */
  var api = {
    version: VERSION,
    KEY: KEY,
    get mode() { return state.mode; },
    get resolved() { return state.resolved; },

    set: function (mode) {
      if (MODES.indexOf(mode) < 0) return state.resolved;
      writeMode(mode);
      return apply(mode);
    },

    cycle: function () {
      var i = MODES.indexOf(state.mode);
      var next = MODES[(i + 1) % MODES.length];
      writeMode(next);
      return apply(next);
    },

    /* 供 app.js 初始化完成后重新同步一次 */
    apply: function () { return apply(state.mode); },

    mount: mount,
    render: render
  };

  global.Theme = api;

  /* ---------------------------------------------------------------
     6. 启动
     --------------------------------------------------------------- */
  injectCss();
  apply(readMode());

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { mount(); notify(state.resolved); });
  } else {
    mount();
  }

  /* app.js 的 three.js 侧可能晚于本脚本执行：load 后再同步一次 */
  global.addEventListener('load', function () { notify(state.resolved); }, { once: true });

  if (mq) {
    var onSysChange = function () { if (state.mode === 'auto') apply('auto'); };
    if (mq.addEventListener) mq.addEventListener('change', onSysChange);
    else if (mq.addListener) mq.addListener(onSysChange);
  }
})(typeof window !== 'undefined' ? window : this);
