/*!
 * motion.js — 工程制图建模台 · 动效层（配合 motion.css）
 * 版本 1.0.0
 *
 * 只做四件事，不改任何业务逻辑、不动 app.js：
 *   1 Spotlight        形体 / 物体行上的光晕跟随鼠标
 *   2 Scroll Reveal    右栏分区滚进视口时显现
 *   4 Magnetic Button  快捷条主按钮朝鼠标方向轻微吸附
 *   6 3D Tilt          空状态引导卡随鼠标位置轻微倾斜
 *   13 Stagger         列表 / 卡片组按 50ms 间隔依次入场
 *   （15 Spring / 16 Easing 纯 CSS，在 motion.css 里）
 *
 * 约定
 *   · 只写 CSS 变量、class 和 transform，不碰尺寸、不改 DOM 结构
 *   · 只对鼠标生效：触屏 / 笔不触发吸附与倾斜
 *   · prefers-reduced-motion 时整体不启用（CSS 侧另有降级规则）
 *   · 元素默认永远可见：JS 没跑到也不会把内容藏起来
 *
 * 对外接口：window.Motion = { enabled, version, replay(el) }
 */
(function (global) {
  'use strict';

  if (global.Motion && global.Motion.version) return;

  var VERSION = '1.0.0';
  var mq = global.matchMedia ? global.matchMedia('(prefers-reduced-motion: reduce)') : null;
  var enabled = !(mq && mq.matches);

  var STAGGER_MS = 50;      // 视频里的 0.05 秒
  var STAGGER_CAP = 12;     // 最多错开 12 档，总延迟封顶 600ms
  var MAGNET_PX = 5;        // 磁吸位移上限
  var TILT_DEG = 4;         // 倾斜上限；工具软件要克制

  /* ---------------------------------------------------------------
     工具
     --------------------------------------------------------------- */
  function qsa(sel, root) {
    try { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
    catch (e) { return []; }
  }

  /* 让入场动画重新播一遍：同一个 class 不会自己重跑 */
  function replay(el) {
    if (!el) return;
    el.classList.remove('fx-in');
    void el.offsetWidth;            // 强制回流，动画才会重新开始
    el.classList.add('fx-in');
  }

  /* 给一组元素排错峰序号并重播；已经排过序的容器用 count 变化判断要不要重播 */
  function stagger(items, force) {
    if (!enabled || !items || !items.length) return;
    for (var i = 0; i < items.length; i++) {
      var el = items[i];
      if (!force && el.getAttribute('data-fx-done') === '1') continue;
      el.style.setProperty('--fx-i', String(Math.min(i, STAGGER_CAP)));
      el.setAttribute('data-fx-done', '1');
      replay(el);
    }
  }

  /* ---------------------------------------------------------------
     13 Stagger —— 动态列表
     列表被整块重建时（app.js 里 innerHTML = '' 再 append），
     只在「行数变多」时重播，行数不变就静默，避免每次选中都闪一遍。
     --------------------------------------------------------------- */
  function watchList(id) {
    var box = document.getElementById(id);
    if (!box || !global.MutationObserver) return;
    var last = box.children.length;
    var obs = new MutationObserver(function () {
      var n = box.children.length;
      var grew = n > last;
      last = n;
      if (!grew) return;
      var items = Array.prototype.slice.call(box.children);
      for (var i = 0; i < items.length; i++) items[i].removeAttribute('data-fx-done');
      stagger(items, true);
    });
    obs.observe(box, { childList: true });
  }

  /* ---------------------------------------------------------------
     2 Scroll Reveal —— 右栏分区
     只有「首屏之外」的分区才加 .fx-reveal；可见的分区保持原样，
     所以脚本没跑到、或者面板本来就不滚动时，内容照样看得到。
     --------------------------------------------------------------- */
  function scrollReveal() {
    var scroller = document.getElementById('rightScroll');
    if (!scroller || !global.IntersectionObserver) return;
    var secs = qsa('.sec', scroller);
    if (!secs.length) return;

    var io = null;

    /* 只把「完全在面板可视区之外」的分区藏起来，滚到 72% 那条线时再显现。
       面板本来就短（多数分区折叠着）时谁也不藏，行为和没接动效一样。 */
    function scan() {
      var box = scroller.getBoundingClientRect();
      secs.forEach(function (sec) {
        if (sec.classList.contains('fx-reveal') || sec.classList.contains('fx-shown')) return;
        var r = sec.getBoundingClientRect();
        if (r.height === 0) return;                     // 当前页签隐藏的分区
        if (r.top < box.bottom - 8) return;             // 已经在可视区内：不处理
        sec.classList.add('fx-reveal');
        if (io) io.observe(sec);
      });
    }

    io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var sec = en.target;
        sec.classList.add('fx-shown');
        io.unobserve(sec);
        /* 分区里的卡片组顺势错峰入场 */
        var lib = sec.querySelector('.shapes');
        if (lib) stagger(Array.prototype.slice.call(lib.children), true);
        var list = sec.querySelector('#objList');
        if (list && list.children.length) {
          stagger(Array.prototype.slice.call(list.children), true);
        }
      });
    }, { root: scroller, threshold: 0.02, rootMargin: '0px 0px -28% 0px' });

    scan();
    /* 分区展开 / 折叠、切页签都会改内容高度和 display；
       滚动容器本身高度不变，所以要盯内部属性变化，合并到下一帧再扫 */
    if (global.MutationObserver) {
      var pending = 0;
      var rescan = function () {
        if (pending) return;
        pending = requestAnimationFrame(function () { pending = 0; scan(); });
      };
      new MutationObserver(rescan).observe(scroller, {
        subtree: true, attributes: true, attributeFilter: ['class', 'style']
      });
    }
    global.addEventListener('resize', scan);
  }

  /* ---------------------------------------------------------------
     1 Spotlight —— 光晕跟随鼠标
     位置写 CSS 变量（--fx-x / --fx-y），亮度由 CSS 的 opacity 过渡；
     每帧最多更新一次。范围：形体 / 特征 / 修复卡片、物体列表行、空状态卡。
     --------------------------------------------------------------- */
  function spotlight() {
    var current = null;
    var pending = null;
    var raf = 0;
    var SEL = '.shape,.obj,.es-card';

    function paint() {
      raf = 0;
      var e = pending;
      pending = null;
      if (!e) return;
      var t = e.target && e.target.closest ? e.target.closest(SEL) : null;
      if (current && current !== t) current.classList.remove('fx-spot-on');
      current = t;
      if (!t) return;
      var r = t.getBoundingClientRect();
      t.style.setProperty('--fx-x', (e.clientX - r.left).toFixed(1) + 'px');
      t.style.setProperty('--fx-y', (e.clientY - r.top).toFixed(1) + 'px');
      t.classList.add('fx-spot-on');
    }

    document.addEventListener('pointermove', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      pending = e;
      if (!raf) raf = requestAnimationFrame(paint);
    }, { passive: true });

    /* 列表重建后旧节点没了，清掉引用 */
    document.addEventListener('pointerover', function () {
      if (current && !document.body.contains(current)) current = null;
    }, { passive: true });
  }

  /* ---------------------------------------------------------------
     全局鼠标光晕 —— 一层很淡的光跟着指针走，整个界面都有「被照亮」的感觉
     固定定位、不拦事件，只动 transform（合成层，不触发重排）
     --------------------------------------------------------------- */
  function cursorGlow() {
    var el = document.createElement('div');
    el.id = 'fxCursorGlow';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
    var raf = 0, x = 0, y = 0;

    function paint() {
      raf = 0;
      el.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
      el.classList.add('fx-on');
    }

    // 纸面是「文档」：图纸页和三维画布上不铺光斑，光只在界面控件上走。
    // 但画布上浮着的卡片/按钮仍算控件，照常发光。
    var PAPER = '.viewsWrap,#stage,.dbox';
    var CONTROL = '.es-card,.btn,.card,.shape,.obj,button,select,input,textarea,a';
    var onPaper = false;

    document.addEventListener('pointermove', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      var t = e.target;
      var canClosest = !!(t && t.closest);
      var isCtrl = canClosest && t.closest(CONTROL);
      var paper = !!(canClosest && t.closest(PAPER)) && !isCtrl;
      if (paper !== onPaper) {
        onPaper = paper;
        el.classList.toggle('fx-on', !paper);
      }
      if (paper) return;
      x = e.clientX; y = e.clientY;
      if (!raf) raf = requestAnimationFrame(paint);
    }, { passive: true });

    document.addEventListener('pointerleave', function () { el.classList.remove('fx-on'); });
    document.addEventListener('pointerdown', function () { el.classList.add('fx-press'); });
    document.addEventListener('pointerup', function () { el.classList.remove('fx-press'); });
  }

  /* ---------------------------------------------------------------
     4 Magnetic Button —— 朝鼠标方向轻微吸附，移开后弹簧回位
     --------------------------------------------------------------- */
  function magnet(el) {
    if (!el) return;
    el.classList.add('fx-mag');
    el.addEventListener('pointermove', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
      var dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
      if (dx > 1) dx = 1; else if (dx < -1) dx = -1;
      if (dy > 1) dy = 1; else if (dy < -1) dy = -1;
      el.classList.add('fx-live');
      el.style.transform = 'translate(' + (dx * MAGNET_PX).toFixed(2) + 'px,' +
        (dy * MAGNET_PX).toFixed(2) + 'px)';
    });
    el.addEventListener('pointerleave', function () {
      el.classList.remove('fx-live');
      el.style.transform = '';
    });
  }

  /* ---------------------------------------------------------------
     6 3D Tilt —— 随鼠标位置轻微倾斜
     --------------------------------------------------------------- */
  function tilt(el) {
    if (!el) return;
    el.classList.add('fx-tilt');
    el.addEventListener('pointermove', function (e) {
      if (e.pointerType && e.pointerType !== 'mouse') return;
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
      var dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
      if (dx > 1) dx = 1; else if (dx < -1) dx = -1;
      if (dy > 1) dy = 1; else if (dy < -1) dy = -1;
      el.classList.add('fx-live');
      el.style.transform = 'perspective(900px) rotateX(' + (-dy * TILT_DEG).toFixed(2) + 'deg) ' +
        'rotateY(' + (dx * TILT_DEG).toFixed(2) + 'deg)';
    });
    el.addEventListener('pointerleave', function () {
      el.classList.remove('fx-live');
      el.style.transform = '';
    });
  }

  /* ---------------------------------------------------------------
     三视图四宫格：切到「三视图」页签时四个视图依次入场
     #viewsWrapHost 是 app.js 首次切页时才建的（ensureLayout），所以这里
     先等它出现，再盯它的 style 变化。
     --------------------------------------------------------------- */
  function watchViews() {
    if (!global.MutationObserver) return;
    var host = null;
    var attrObs = null;

    function attach(el) {
      if (host === el || !el) return;
      host = el;
      var wasShown = host.style.display !== 'none';
      if (attrObs) attrObs.disconnect();
      attrObs = new MutationObserver(function () {
        var shown = host.style.display !== 'none';
        if (shown === wasShown) return;
        wasShown = shown;
        if (shown) stagger(qsa('.vcell', host), true);
      });
      attrObs.observe(host, { attributes: true, attributeFilter: ['style'] });
      if (wasShown) stagger(qsa('.vcell', host), true);
    }

    var existing = document.getElementById('viewsWrapHost');
    if (existing) { attach(existing); return; }

    var left = document.querySelector('.left');
    if (!left) return;
    new MutationObserver(function () {
      var el = document.getElementById('viewsWrapHost');
      if (el) attach(el);
    }).observe(left, { childList: true, subtree: true });
  }

  /* ---------------------------------------------------------------
     启动
     --------------------------------------------------------------- */
  function init() {
    if (!enabled) return;

    spotlight();
    // cursorGlow removed: mouse-follow halo deleted per user request
    ['esAdd', 'esHelp', 'buildBtn', 'sheetPreviewBtn'].forEach(function (id) {
      magnet(document.getElementById(id));
    });
    tilt(document.querySelector('.es-card'));

    watchList('objList');
    watchList('dpForm');
    watchList('shapeLib');
    watchList('featureLib');
    watchList('repairLib');
    watchViews();
    scrollReveal();

    /* 首屏内已有的卡片组直接错峰入场 */
    ['shapeLib', 'featureLib', 'repairLib'].forEach(function (id) {
      var box = document.getElementById(id);
      if (!box) return;
      var r = box.getBoundingClientRect();
      var scroller = document.getElementById('rightScroll');
      if (!scroller) return;
      var s = scroller.getBoundingClientRect();
      if (r.top < s.bottom) stagger(Array.prototype.slice.call(box.children), true);
    });
  }

  var api = {
    version: VERSION,
    get enabled() { return enabled; },
    replay: replay,
    stagger: stagger,
    init: init
  };
  global.Motion = api;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : this);
