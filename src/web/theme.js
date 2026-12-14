/*!
 * theme.js — DrawingStudio 主题（自包含，无依赖）
 * 版本 2.0.0
 *
 * 职责（three.js 侧由 app.js 的 window.__dsApplyTheme 负责）：
 *   1. 注入深色 CSS（html[data-theme="dark"] 覆盖 token 与组件色）
 *   2. 顶栏 28px 主题按钮：跟随系统 → 浅色 → 深色 三态循环
 *   3. localStorage 记忆；auto 跟随 prefers-color-scheme
 *   4. 切换时调用 window.__dsApplyTheme('light'|'dark')（若存在）
 *   5. 图纸纸面（.viewsWrap / .dbox）保持浅色，只暗外围 UI
 *   6. 首屏防闪白：脚本一执行就设 html 背景 + color-scheme
 *
 * 用法：放在 <head> 末尾（越早越好，避免首帧白闪）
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

  if (global.Theme && global.Theme.version === '2.0.0') return;

  var VERSION = '2.0.0';
  var KEY = 'ds.theme';
  var MODES = ['auto', 'light', 'dark'];
  var DARK_BG = '#13151A';
  var LIGHT_BG = '#F2EFE8';

  /* ---------------------------------------------------------------
     1. 深色 CSS
     深色下：外壳用石墨灰，强调色换成亮一档的蓝；纸面仍是浅色。
     --------------------------------------------------------------- */
  var CSS = [
    /* 首帧底色 & 原生控件配色 */
    'html{background:' + LIGHT_BG + '}',
    'html[data-theme="light"]{color-scheme:light;background:' + LIGHT_BG + '}',
    'html[data-theme="dark"]{color-scheme:dark;background:' + DARK_BG + '}',

    /* token */
    'html[data-theme="dark"]{',
    '  --bg:#13151A;',
    '  --panel:#1A1D23;',
    '  --control:#22262E;',
    '  --raised:#22262E;',
    '  --chip:#22262E;',
    '  --line:rgba(233,235,239,.08);',
    '  --line-2:rgba(233,235,239,.16);',
    '  --ink:#E9EBEF;',
    '  --ink-2:#A9AFBB;',
    '  --ink-3:#8E95A2;',
    '  --accent:#5B9BE8;',
    '  --accent-deep:#7DB3F2;',
    '  --sel-bg:rgba(91,155,232,.16);',
    '  --sel-line:rgba(91,155,232,.45);',
    '  --sel-ink:#BFD9F8;',
    '  --ok:#4CC38A;',
    '  --warn:#E2835E;',
    '  --warn-soft:#3A2620;',
    '  --sh-1:0 1px 2px rgba(0,0,0,.35);',
    '  --sh-2:0 8px 24px rgba(0,0,0,.45);',
    '  --sh-3:0 16px 40px rgba(0,0,0,.55);',
    '  --glow:rgba(91,155,232,.38);',
    '  --glow-soft:rgba(91,155,232,.16);',
    '}',

    /* 基础 */
    'html[data-theme="dark"] body{background:var(--bg);color:var(--ink)}',
    'html[data-theme="dark"] .logo svg{stroke:#5B9BE8}',
    'html[data-theme="dark"] .tabs button.on{background:#2C313B;box-shadow:0 1px 2px rgba(0,0,0,.4)}',

    /* 控件 */
    'html[data-theme="dark"] .btn:hover{border-color:var(--accent);color:var(--accent)}',
    'html[data-theme="dark"] .btn:disabled{background:#1A1D23;border-color:var(--line);color:var(--ink-3)}',
    'html[data-theme="dark"] .btn.primary,',
    'html[data-theme="dark"] .install-btn{background:#5B9BE8;border-color:#5B9BE8;color:#0D1117}',
    'html[data-theme="dark"] .btn.primary:hover,',
    'html[data-theme="dark"] .install-btn:hover{background:#7DB3F2;border-color:#7DB3F2;color:#0D1117}',
    'html[data-theme="dark"] .btn.primary:active{background:#4A87D0}',
    'html[data-theme="dark"] button:focus-visible,',
    'html[data-theme="dark"] input:focus-visible,',
    'html[data-theme="dark"] select:focus-visible,',
    'html[data-theme="dark"] .shape:focus-visible,',
    'html[data-theme="dark"] .obj:focus-visible{outline-color:#5B9BE8}',

    /* 三维画布外框：中性深灰，让零件成为唯一亮点 */
    'html[data-theme="dark"] .stage{background:#0E1014;border-color:var(--line)}',
    'html[data-theme="dark"] .vlabel{color:#7C8491}',

    /* 状态栏 / 面板 */
    'html[data-theme="dark"] .statusbar{background:var(--panel)}',
    'html[data-theme="dark"] .right{background:var(--panel);border-right-color:var(--line)}',
    /* 分区卡片：深色下 8% 白的描边太淡，卡片边界看不出来，提到 --line-2 */
    'html[data-theme="dark"] .sec{background:#14171C;border-color:var(--line-2)}',
    'html[data-theme="dark"] .sec h4{background:#1E2229;color:var(--ink)}',
    'html[data-theme="dark"] .sec:not(.collapsed) h4{background:#252A33;border-bottom-color:var(--line-2)}',
    'html[data-theme="dark"] .sec h4:hover{background:#2A303A}',

    /* 滑块 */
    'html[data-theme="dark"] input[type=range]::-webkit-slider-thumb{border-color:#1A1D23}',
    'html[data-theme="dark"] input[type=range]::-moz-range-thumb{border-color:#1A1D23}',

    /* 对象列表 / 形体库 / 分段控件 */
    'html[data-theme="dark"] .obj{background:var(--control);border-color:var(--line)}',
    'html[data-theme="dark"] .obj.on{background:var(--sel-bg);border-color:var(--sel-line)}',
    'html[data-theme="dark"] .shape{background:var(--control);border-color:var(--line-2)}',
    'html[data-theme="dark"] .shape:hover{background:#283040;color:var(--accent)}',
    'html[data-theme="dark"] .seg button{background:var(--control)}',

    /* 空状态卡 */
    'html[data-theme="dark"] .es-card{background:rgba(26,29,35,.94);border-color:var(--line-2)}',

    /* 图纸纸面：保持浅色纸（AutoCAD paper space 惯例）。
       在纸面容器内重定义 token，边框/说明文字自动回到浅色方案。 */
    'html[data-theme="dark"] .viewsWrap,',
    'html[data-theme="dark"] .dbox{',
    '  --line:rgba(26,25,23,.10);',
    '  --line-2:rgba(26,25,23,.18);',
    '  --ink:#1A1917;',
    '  --ink-2:#57524A;',
    '  --ink-3:#6E685C;',
    '  border-color:#3A3F4A;',
    '}',
    'html[data-theme="dark"] .viewsWrap{background:#FAF8F3}',
    'html[data-theme="dark"] .dbox{background:#FFFFFF}',
    'html[data-theme="dark"] .dp-sketch{background:#FFFFFF;border-color:#3A3F4A;color:#6E685C}',
    'html[data-theme="dark"] .dbox.is-active{background:#F4F7FC;border-color:#1D4F91;box-shadow:inset 0 0 0 1px #1D4F91}',
    'html[data-theme="dark"] .axis-k.ax-x{color:#FF8B73}',
    'html[data-theme="dark"] .axis-k.ax-y{color:#5DDB8F}',
    'html[data-theme="dark"] .axis-k.ax-z{color:#7DB3F2}',
    'html[data-theme="dark"] .task-cats{background:#14171C}',
    'html[data-theme="dark"] #clearBtn.primary{background:var(--warn);border-color:var(--warn);color:#1A120E}',
    'html[data-theme="dark"] .dbox .clr{background:#FFFFFF;color:#6E685C}',
    'html[data-theme="dark"] .dbox .clr:hover{color:#B4472A}',
    /* 图纸预览/就地编辑仍是纸面 */
    'html[data-theme="dark"] #sheetHost{background:#0E1014}',
    'html[data-theme="dark"] #tbInline{background:#FFFFFF;color:#1A1917}',

    /* 由视图建形右侧的三维预览（不是纸面） */
    'html[data-theme="dark"] .prevWrap{background:#0E1014;border-color:var(--line)}',

    /* 内联样式的浮层与代码块 */
    'html[data-theme="dark"] #boot{background:rgba(19,21,26,.92) !important}',
    'html[data-theme="dark"] #boot > div{color:#A9AFBB !important}',
    'html[data-theme="dark"] #boot > div > div{color:#E9EBEF !important}',
    'html[data-theme="dark"] #onboard{background:#1A1D23 !important;border-color:var(--line-2) !important;box-shadow:var(--sh-3) !important}',
    'html[data-theme="dark"] #shortcuts > div{background:#1A1D23 !important;border-color:var(--line-2) !important}',
    'html[data-theme="dark"] #dgpOverlay > div{background:#1A1D23 !important;border-color:var(--line-2) !important}',
    'html[data-theme="dark"] #nsPanel{background:#1A1D23 !important;border-color:var(--line-2) !important}',
    'html[data-theme="dark"] #aiPanel{background:#1A1D23 !important;border-color:var(--line-2) !important}',
    'html[data-theme="dark"] pre#repairReport,',
    'html[data-theme="dark"] pre#featureIO,',
    'html[data-theme="dark"] pre#dpPreview,',
    'html[data-theme="dark"] pre#dgpStatus{background:#22262E !important;border-color:var(--line) !important;color:#A9AFBB !important}',

    /* 提示条 */
    'html[data-theme="dark"] .toast{background:rgba(8,10,14,.94);color:#E9EBEF}'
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
    var old = document.getElementById('ds-theme-css');
    if (old) { old.textContent = CSS; return; }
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
      if (!meta.getAttribute('data-light')) meta.setAttribute('data-light', meta.getAttribute('content') || '#1D4F91');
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
    else if (mq.addListener) onSysChange = mq.addListener(onSysChange);
  }
})(typeof window !== 'undefined' ? window : this);
