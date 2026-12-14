/*!
 * DrawingStudio 跟着做教程 · tutorial.js
 * 版本 1.2.0 · 自包含 IIFE，挂 window.Tutorial
 *
 * 设计约束：
 *  - 不读 app.js 任何内部变量，只通过真实 DOM 控件 id / 真实点击驱动；
 *  - 高亮是固定定位的描边环（box-shadow + 呼吸动画），不改目标元素样式、不占布局；
 *  - "要不要继续"优先用状态判定（勾选框、下拉、物体可见性），而不是"点没点"，
 *    这样同一台机器上连做三个项目、或中途已经手动做过，也不会卡住；
 *  - 重复 include 只安装一次；Escape 退出；首启只弹一次。
 * 引入方式：放在 app.js 之后 —— <script src="tutorial.js"></script>
 */
(function () {
  'use strict';

  if (window.Tutorial && window.Tutorial.__installed) return;

  var SEEN_KEY = 'drawingstudio.tutorial.seen';
  var VERSION = '1.2.0';

  /* =====================================================================
   * 小工具
   * ===================================================================*/
  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }

  function optionText(sel) {
    var e = $(sel);
    if (!e || e.selectedIndex < 0 || !e.options[e.selectedIndex]) return '';
    return e.options[e.selectedIndex].textContent || '';
  }
  function optionIndex(sel) {
    var e = $(sel);
    return e ? e.selectedIndex : -1;
  }
  /* 下拉里所有"名字里带 name"的 option 的序号（按列表顺序） */
  function nameIndexes(sel, name) {
    var e = $(sel);
    if (!e) return [];
    var out = [];
    for (var i = 0; i < e.options.length; i++) {
      if ((e.options[i].textContent || '').indexOf(name) >= 0) out.push(i);
    }
    return out;
  }
  function numVal(id) {
    var e = document.getElementById(id);
    return e ? parseFloat(e.value) : NaN;
  }
  function near(a, b, tol) { return isFinite(a) && Math.abs(a - b) <= (tol || 0.6); }

  function shapeByName(name) {
    var list = $$('#shapeLib .shape');
    for (var i = 0; i < list.length; i++) {
      if ((list[i].textContent || '').indexOf(name) >= 0) return list[i];
    }
    return null;
  }

  /* 物体列表里是否已经"全部藏起来"（或本来就没有物体） */
  function allHidden() {
    var items = $$('#objList .obj');
    if (!items.length) return true;
    for (var i = 0; i < items.length; i++) {
      if (items[i].className.indexOf('hidden') < 0) return false;
    }
    return true;
  }

  function keepToolIsOff() {
    var b = document.getElementById('keepTool');
    return !!b && b.checked === false;
  }

  /* =====================================================================
   * 步骤构造器
   * ===================================================================*/
  function clickStep(sel, opt) {
    opt = opt || {};
    return {
      target: function () {
        if (opt.text) return shapeByName(opt.text) || $(sel);
        return $(sel);
      },
      done: function (ev) {
        if (!ev || ev.type !== 'click') return false;
        var el = ev.target && ev.target.closest ? ev.target.closest(sel) : null;
        if (!el) return false;
        if (opt.text) return (el.textContent || '').indexOf(opt.text) >= 0;
        return true;
      }
    };
  }

  /* 状态型步骤：满足 check 才走；进入时已满足的用 skipIf 直接跳过 */
  function stateStep(targetFn, checkFn) {
    return { target: targetFn, check: checkFn, skipIf: checkFn };
  }

  /* =====================================================================
   * 三个项目
   * ===================================================================*/
  var PROJECTS = [
    {
      id: 'plate',
      name: '带孔板',
      tagline: '一块板 + 一根圆柱 = 一个通孔。布尔入门。',
      minutes: 3,
      steps: [
        {
          title: '先把台面清干净',
          body: '软件启动时会在画布中央放一个示例圆锥。点物体列表里每一项右边的眼睛图标把它藏起来（有几个点几个）。台面只剩要做的东西，才看得清。',
          target: function () { return $('#objList'); },
          check: allHidden,
          skipIf: allHidden
        },
        {
          title: '加一块板',
          body: '左侧「形体库」里的方块就是建模的起点。点一下「长方体」，画布中央会出现一块方料。',
          target: function () { return shapeByName('长方体'); },
          done: clickStep('#shapeLib .shape', { text: '长方体' }).done
        },
        {
          title: '把板定成 80×60×10',
          body: '在左侧「变换 → 目标尺寸」三个框里填：长 X = 80，宽 Z = 60，高 Y = 10（毫米）。填完点下面那个按钮，板就被精确缩放到这个尺寸。',
          target: function () {
            var row = $('#targetDimX');
            return [row ? row.closest('.row') : null, $('#applyTargetDimsBtn')];
          },
          done: clickStep('#applyTargetDimsBtn').done
        },
        {
          title: '再加一根圆柱当钻头',
          body: '还是在「形体库」，点「圆柱」。它现在和板重叠在一起——别急，下一步给它定尺寸。',
          target: function () { return shapeByName('圆柱'); },
          done: clickStep('#shapeLib .shape', { text: '圆柱' }).done
        },
        {
          title: '圆柱定成 ø20×20',
          body: '同样在「目标尺寸」里填：长 X = 20，宽 Z = 20，高 Y = 20。这就是要打的孔：直径 20、比板厚高一倍，保证打穿。点按钮应用。',
          target: function () {
            var row = $('#targetDimX');
            return [row ? row.closest('.row') : null, $('#applyTargetDimsBtn')];
          },
          done: clickStep('#applyTargetDimsBtn').done
        },
        {
          title: '告诉软件：板是被改的，圆柱是刀',
          body: '到左侧「布尔修改器」：目标物体选「长方体」（被留下的那块），工具物体选「圆柱」（切它的刀）。列表里物体多的时候，选最后加的那两条。',
          target: function () { return $('#secBool'); },
          check: function () {
            var boxes = nameIndexes('#boolTarget', '长方体');
            var cyls = nameIndexes('#boolTarget', '圆柱');
            if (!boxes.length || !cyls.length) return false;
            var wantT = boxes[boxes.length - 1];       // 最后加的长方体
            var wantU = cyls[cyls.length - 1];         // 最后加的圆柱
            if (wantT === wantU) return false;
            return optionIndex('#boolTarget') === wantT && optionIndex('#boolTool') === wantU;
          }
        },
        {
          title: '别把钻头留在孔里',
          body: '确认「保留工具物体」是取消勾选的状态。否则差集做完，那根圆柱还留在孔的位置上，看起来像孔没打通。',
          target: function () { return $('#keepTool'); },
          check: keepToolIsOff,
          skipIf: keepToolIsOff
        },
        {
          title: '做差集，孔就出来了',
          body: '运算方式选「差集 −」。点「应用布尔」：板减掉圆柱，一个 80×60×10 带 ø20 通孔的零件就完成了。',
          target: function () {
            return [$('#boolOps [data-op="subtract"]'), $('#applyBool')];
          },
          done: clickStep('#applyBool').done
        },
        {
          title: '看它变成三视图',
          body: '点顶部「三视图」。软件会把零件自动投影成主视、左视、俯视三张图，孔在每张图里都会自己画出来。',
          target: function () { return $('[data-tab="views"]'); },
          done: clickStep('[data-tab="views"]').done
        },
        {
          title: '导出给 CAD',
          body: '点「导出 DXF」。生成的文件能在 AutoCAD、中望、CAXA 里直接打开，交给加工那边。',
          target: function () { return $('#exportDxfBtn'); },
          done: clickStep('#exportDxfBtn').done,
          finishAfter: true
        }
      ]
    },

    {
      id: 'bracket',
      name: 'L 形支架',
      tagline: '两块长方体，一横一竖，并集成一个 L。',
      minutes: 3,
      steps: [
        {
          title: '先把台面清干净',
          body: '点物体列表里每一项右边的眼睛图标把已有物体都藏起来（有几个点几个）。台面干净，后面两块料才不会和它混在一起看。',
          target: function () { return $('#objList'); },
          check: allHidden,
          skipIf: allHidden
        },
        {
          title: '先做底板',
          body: '点「长方体」加第一块料。',
          target: function () { return shapeByName('长方体'); },
          done: clickStep('#shapeLib .shape', { text: '长方体' }).done
        },
        {
          title: '底板 120×60×10',
          body: '「目标尺寸」填：长 X = 120，宽 Z = 60，高 Y = 10。点应用。',
          target: function () {
            var row = $('#targetDimX');
            return [row ? row.closest('.row') : null, '#applyTargetDimsBtn'].map(function (x) {
              return typeof x === 'string' ? $(x) : x;
            });
          },
          done: clickStep('#applyTargetDimsBtn').done
        },
        {
          title: '再加一块当立柱',
          body: '再点一次「长方体」。新的一块会叠在底板上，下一步把它立起来。',
          target: function () { return shapeByName('长方体'); },
          done: clickStep('#shapeLib .shape', { text: '长方体' }).done
        },
        {
          title: '立柱 10×60×70',
          body: '「目标尺寸」填：长 X = 10，宽 Z = 60，高 Y = 70。点应用。',
          target: function () {
            var row = $('#targetDimX');
            return [row ? row.closest('.row') : null, $('#applyTargetDimsBtn')];
          },
          done: clickStep('#applyTargetDimsBtn').done
        },
        {
          title: '把它挪到左边缘',
          body: '在「变换 → 位置」填：X = -55，Y = 40，Z = 0，每填一个按回车。立柱会立在底板左端、往上长，形成一个 L。',
          target: function () {
            var row = document.getElementById('px');
            return row ? row.closest('.row') : null;
          },
          check: function () { return near(numVal('px'), -55) && near(numVal('py'), 40); }
        },
        {
          title: '选「并集」',
          body: '「布尔修改器」里把运算方式切成「并集 ∪」——两块料合成一个整体。',
          target: function () { return $('#boolOps'); },
          done: clickStep('#boolOps [data-op="union"]').done
        },
        {
          title: '目标选底板，工具选立柱',
          body: '目标物体和工具物体分别选这两块「长方体」——也就是列表里最后加的那两条。并集下谁当目标结果都一样，但养成习惯：目标是被留下的那块。',
          target: function () { return $('#secBool'); },
          check: function () {
            var b = nameIndexes('#boolTarget', '长方体');
            if (b.length < 2) return false;
            var a1 = b[b.length - 2], a2 = b[b.length - 1];
            var t = optionIndex('#boolTarget'), u = optionIndex('#boolTool');
            if (t === u) return false;
            return (t === a1 && u === a2) || (t === a2 && u === a1);
          }
        },
        {
          title: '合成',
          body: '点「应用布尔」。两块长方体变成一个 L 形支架，占一个物体。',
          target: function () { return $('#applyBool'); },
          done: clickStep('#applyBool').done
        },
        {
          title: '出三视图',
          body: '点顶部「三视图」，L 形的主视、左视、俯视一次画出来。',
          target: function () { return $('[data-tab="views"]'); },
          done: clickStep('[data-tab="views"]').done
        },
        {
          title: '导出 DXF',
          body: '点「导出 DXF」，图纸就能进 CAD 了。',
          target: function () { return $('#exportDxfBtn'); },
          done: clickStep('#exportDxfBtn').done,
          finishAfter: true
        }
      ]
    },

    {
      id: 'flange',
      name: '法兰盘',
      tagline: '大圆柱减小圆柱，一分钟得到一个带中心孔的法兰。',
      minutes: 3,
      steps: [
        {
          title: '先把台面清干净',
          body: '点物体列表里每一项右边的眼睛图标把已有物体都藏起来（有几个点几个）。这个项目要加两个圆，台面上多一个圆锥会看不清哪个是哪个。',
          target: function () { return $('#objList'); },
          check: allHidden,
          skipIf: allHidden
        },
        {
          title: '外圆：加一个圆柱',
          body: '点「形体库 → 圆柱」。这就是法兰的外圆毛坯。',
          target: function () { return shapeByName('圆柱'); },
          done: clickStep('#shapeLib .shape', { text: '圆柱' }).done
        },
        {
          title: '外圆 ø90 × 厚 12',
          body: '「目标尺寸」填：长 X = 90，宽 Z = 90，高 Y = 12。圆柱的 X、Z 就是直径。点应用。',
          target: function () {
            var row = $('#targetDimX');
            return [row ? row.closest('.row') : null, $('#applyTargetDimsBtn')];
          },
          done: clickStep('#applyTargetDimsBtn').done
        },
        {
          title: '内孔：再加一个圆柱',
          body: '再点一次「圆柱」。它会和外圆同心，正好当中心孔。',
          target: function () { return shapeByName('圆柱'); },
          done: clickStep('#shapeLib .shape', { text: '圆柱' }).done
        },
        {
          title: '内孔 ø30 × 厚 12',
          body: '「目标尺寸」填：长 X = 30，宽 Z = 30，高 Y = 12。和法兰同厚，刚好打穿。点应用。',
          target: function () {
            var row = $('#targetDimX');
            return [row ? row.closest('.row') : null, $('#applyTargetDimsBtn')];
          },
          done: clickStep('#applyTargetDimsBtn').done
        },
        {
          title: '目标选先加的那个圆柱',
          body: '两个物体都叫「圆柱」，只能靠位置分：目标物体选靠前的那条（先加的 ø90 外圆），工具物体选最后那条（后加的 ø30 内孔）。选反了会切出一个细圆环。',
          target: function () { return $('#secBool'); },
          check: function () {
            var c = nameIndexes('#boolTarget', '圆柱');
            if (c.length < 2) return false;
            var outer = c[c.length - 2], inner = c[c.length - 1];
            return optionIndex('#boolTarget') === outer && optionIndex('#boolTool') === inner;
          }
        },
        {
          title: '取消「保留工具物体」',
          body: '确认它是取消勾选的状态。不然内孔那根圆柱会留在孔里，看上去像没打通。',
          target: function () { return $('#keepTool'); },
          check: keepToolIsOff,
          skipIf: keepToolIsOff
        },
        {
          title: '差集，中心孔成型',
          body: '确认运算方式是「差集 −」，点「应用布尔」。法兰盘的中心孔就出来了。',
          target: function () {
            return [$('#boolOps [data-op="subtract"]'), $('#applyBool')];
          },
          done: clickStep('#applyBool').done
        },
        {
          title: '看三视图',
          body: '点顶部「三视图」。法兰的主视图会是一个带中心线的圆，左视图是带孔的矩形。',
          target: function () { return $('[data-tab="views"]'); },
          done: clickStep('[data-tab="views"]').done
        },
        {
          title: '导出 DXF',
          body: '点「导出 DXF」，这张法兰图就能进 CAD 或直接给加工。',
          target: function () { return $('#exportDxfBtn'); },
          done: clickStep('#exportDxfBtn').done,
          finishAfter: true
        }
      ]
    }
  ];

  /* =====================================================================
   * 样式
   * ===================================================================*/
  var CSS = [
    /* 高亮环：定位到当前这一步的控件上；发光用 --glow。
       位置由 rAF 跟随，不加过渡 —— 过渡 top/left/width/height 会在弱机器上抖 */
    '#tut-ring{position:fixed;pointer-events:none;z-index:80;border-radius:var(--r-box,12px);',
    'box-shadow:0 0 0 2px var(--accent,#1D4F91),0 0 0 6px var(--glow-soft,rgba(29,79,145,.13)),0 0 20px var(--glow,rgba(29,79,145,.30))}',
    '#tut-card{position:fixed;left:var(--sp-6,24px);bottom:80px;width:326px;background:var(--panel,#FAF8F3);border:1px solid var(--line-2,rgba(26,25,23,.16));',
    'border-radius:var(--r-pop,14px);box-shadow:var(--sh-3,0 16px 40px rgba(20,18,14,.12));z-index:82;padding:var(--sp-4,16px);',
    'font-family:var(--font,"Noto Sans SC","Microsoft YaHei UI",system-ui,sans-serif);color:var(--ink,#1A1917)}',
    '#tut-card .tut-kicker{font-size:var(--fs-aux,11px);letter-spacing:0;color:var(--ink-3,#6E685C);display:flex;align-items:center;gap:var(--sp-2,8px)}',
    '#tut-card .tut-kicker b{color:var(--accent,#1D4F91);font-weight:500}',
    '#tut-card h5{font-size:var(--fs-body,13px);margin:var(--sp-2,8px) 0 var(--sp-1,4px);font-weight:700}',
    '#tut-card p{font-size:var(--fs-ctrl,12px);line-height:1.7;color:var(--ink-2,#57524A);margin:0}',
    '#tut-card .tut-foot{display:flex;gap:var(--sp-2,8px);margin-top:var(--sp-3,12px)}',
    '#tut-card .tut-bar{height:4px;border-radius:2px;background:var(--line,rgba(26,25,23,.08));margin-top:var(--sp-3,12px);overflow:hidden}',
    '#tut-card .tut-bar i{display:block;height:100%;background:var(--accent,#1D4F91);transition:width .25s cubic-bezier(.22,1,.36,1)}',
    '.tut-btn{font:inherit;font-size:var(--fs-ctrl,12px);border:1px solid var(--line-2,rgba(26,25,23,.16));background:var(--control,#fff);color:var(--ink,#1A1917);',
    'border-radius:var(--r-ctrl,8px);height:28px;line-height:26px;padding:0 var(--sp-3,12px);cursor:pointer;',
    'transition:border-color .14s cubic-bezier(.22,1,.36,1),color .14s cubic-bezier(.22,1,.36,1),background-color .14s cubic-bezier(.22,1,.36,1)}',
    '.tut-btn:hover{border-color:var(--accent,#1D4F91);color:var(--accent,#1D4F91)}',
    '.tut-btn.primary{background:var(--accent,#1D4F91);border-color:var(--accent,#1D4F91);color:#fff}',
    '.tut-btn.primary:hover{background:var(--accent-deep,#163E73);color:#fff}',
    '#tut-mask{position:fixed;inset:0;background:rgba(20,18,14,.45);z-index:88;display:flex;',
    'align-items:center;justify-content:center;font-family:var(--font,"Noto Sans SC","Microsoft YaHei UI",system-ui,sans-serif)}',
    '#tut-choose{background:var(--panel,#FAF8F3);border-radius:var(--r-pop,14px);width:560px;max-width:92vw;max-height:88vh;overflow:auto;',
    'padding:var(--sp-6,24px);box-shadow:var(--sh-3,0 16px 40px rgba(20,18,14,.12))}',
    '#tut-choose h3{font-size:var(--fs-title,16px);font-weight:700;margin:0 0 var(--sp-1,4px)}',
    '#tut-choose .sub{font-size:var(--fs-ctrl,12px);color:var(--ink-3,#6E685C);margin:0 0 var(--sp-4,16px)}',
    '.tut-card-row{display:flex;gap:var(--sp-3,12px);align-items:flex-start;border:1px solid var(--line-2,rgba(26,25,23,.16));border-radius:var(--r-box,12px);',
    'padding:var(--sp-3,12px);margin-bottom:var(--sp-2,8px);cursor:pointer;',
    'transition:border-color .14s cubic-bezier(.22,1,.36,1),background-color .14s cubic-bezier(.22,1,.36,1),box-shadow .2s cubic-bezier(.22,1,.36,1)}',
    '.tut-card-row:hover{border-color:var(--accent,#1D4F91);background:var(--sel-bg,#E4ECF8);box-shadow:0 4px 16px var(--glow,rgba(29,79,145,.30))}',
    '.tut-card-row .n{width:28px;height:28px;border-radius:50%;background:var(--sel-bg,#E4ECF8);color:var(--sel-ink,#163E73);',
    'display:grid;place-items:center;font-size:var(--fs-ctrl,12px);font-weight:500;flex:0 0 auto}',
    '.tut-card-row .t{flex:1;min-width:0}',
    '.tut-card-row .t b{font-size:var(--fs-body,13px);font-weight:500}',
    '.tut-card-row .t span{display:block;font-size:var(--fs-aux,11px);color:var(--ink-2,#57524A);margin-top:var(--sp-1,4px)}',
    '.tut-card-row .m{font-size:var(--fs-aux,11px);color:var(--ink-3,#6E685C);white-space:nowrap;padding-top:2px}',
    '#tut-choose .close-row{display:flex;gap:var(--sp-2,8px);justify-content:flex-end;margin-top:var(--sp-2,8px)}'
  ].join('');

  /* =====================================================================
   * 状态
   * ===================================================================*/
  var state = {
    project: null,
    index: 0,
    running: false,
    ringEl: null,
    cardEl: null,
    maskEl: null,
    raf: 0,
    poll: 0,
    lastAdvance: 0
  };

  function ensureCss() {
    if (document.getElementById('tut-style')) return;
    var s = document.createElement('style');
    s.id = 'tut-style';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }

  /* =====================================================================
   * 描边环
   * ===================================================================*/
  function ensureRing() {
    if (state.ringEl && document.body.contains(state.ringEl)) return state.ringEl;
    var r = el('div');
    r.id = 'tut-ring';
    r.style.display = 'none';
    document.body.appendChild(r);
    state.ringEl = r;
    return r;
  }

  function rawTargets(step) {
    try {
      var t = typeof step.target === 'function' ? step.target() : null;
      if (!t) return [];
      return (Array.isArray(t) ? t : [t]).filter(Boolean);
    } catch (e) { return []; }
  }
  function revealStepTarget(step) {
    if (!step || !window.__dsRevealEl) return;
    rawTargets(step).forEach(function (el) {
      try { window.__dsRevealEl(el); } catch (e) {}
    });
  }
  function safeTarget(step) {
    try {
      var t = typeof step.target === 'function' ? step.target() : null;
      if (Array.isArray(t)) {
        for (var i = 0; i < t.length; i++) {
          var c = t[i];
          if (c && document.body.contains(c)) {
            var rr = c.getBoundingClientRect();
            if (rr.width || rr.height) return c;
          }
        }
        return null;
      }
      if (t && document.body.contains(t)) return t;
      return null;
    } catch (e) { return null; }
  }

  function placeRing() {
    var ring = state.ringEl;
    if (!ring) return;
    var step = currentStep();
    if (!step || !state.running) { ring.style.display = 'none'; return; }
    var t = safeTarget(step);
    if (!t) { ring.style.display = 'none'; return; }
    var r = t.getBoundingClientRect();
    if (!r.width && !r.height) { ring.style.display = 'none'; return; }
    ring.style.display = 'block';
    ring.style.left = (r.left - 3) + 'px';
    ring.style.top = (r.top - 3) + 'px';
    ring.style.width = (r.width + 6) + 'px';
    ring.style.height = (r.height + 6) + 'px';
    ring.style.borderRadius = Math.max(6, Math.min(12, r.height / 2)) + 'px';
  }

  function reveal(t) {
    if (!t) return;
    var r = t.getBoundingClientRect();
    var inView = r.top >= 0 && r.bottom <= (window.innerHeight || 0) && r.height > 0;
    if (!inView) {
      try { t.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }); }
      catch (e) { try { t.scrollIntoView(); } catch (e2) {} }
    }
  }

  /* =====================================================================
   * 卡片
   * ===================================================================*/
  function ensureCard() {
    if (state.cardEl && document.body.contains(state.cardEl)) return state.cardEl;
    var c = el('div');
    c.id = 'tut-card';
    c.innerHTML =
      '<div class="tut-kicker"><b id="tut-proj">教程</b><span id="tut-count"></span></div>' +
      '<h5 id="tut-title"></h5>' +
      '<p id="tut-body"></p>' +
      '<div class="tut-bar"><i id="tut-progress" style="width:0%"></i></div>' +
      '<div class="tut-foot">' +
      '<button class="tut-btn" id="tut-prev">上一步</button>' +
      '<button class="tut-btn" id="tut-skip">跳过教程</button>' +
      '</div>';
    document.body.appendChild(c);
    c.querySelector('#tut-skip').onclick = function () { stop(true); };
    c.querySelector('#tut-prev').onclick = function () { prev(); };
    state.cardEl = c;
    return c;
  }

  function renderStep() {
    var step = currentStep();
    if (!step) return;
    var c = ensureCard();
    c.style.display = 'block';
    c.querySelector('#tut-proj').textContent = state.project.name;
    c.querySelector('#tut-count').textContent = '第 ' + (state.index + 1) + ' / ' + state.project.steps.length + ' 步';
    c.querySelector('#tut-title').textContent = step.title;
    c.querySelector('#tut-body').textContent = step.body;
    c.querySelector('#tut-progress').style.width =
      Math.round((state.index / state.project.steps.length) * 100) + '%';
    var prevBtn = c.querySelector('#tut-prev');
    prevBtn.disabled = state.index === 0;
    prevBtn.style.opacity = state.index === 0 ? '.45' : '1';
  }

  function currentStep() {
    if (!state.project) return null;
    return state.project.steps[state.index] || null;
  }

  /* =====================================================================
   * 推进
   * ===================================================================*/
  function safeCheck(step) {
    try { return !!step.check(); } catch (e) { return false; }
  }

  function enterStep(i) {
    var p = state.project;
    if (!p) return;
    state.index = Math.max(0, Math.min(p.steps.length - 1, i));
    var step = currentStep();
    if (!step) return;

    /* 这一步在当下已经不需要做了（比如台面本来就是空的、勾选框本来就是关的）：
       直接跳过，避免"用户没有可做的动作"而卡住 */
    if (typeof step.skipIf === 'function' && step.skipIf()) {
      if (state.index < p.steps.length - 1) { enterStep(state.index + 1); return; }
      finish(); return;
    }

    revealStepTarget(step);
    var t = safeTarget(step);
    reveal(t);
    ensureRing();
    placeRing();
    renderStep();

    if (state.raf) cancelAnimationFrame(state.raf);
    var loop = function () {
      if (!state.running) return;
      placeRing();
      var s = currentStep();
      if (s) {
        var tt = safeTarget(s);
        if (!tt) {
          s._missing = true;
          if (!s._revealed) { s._revealed = true; revealStepTarget(s); }
        } else if (s._missing) {
          s._missing = false;
          reveal(tt);
          renderStep();
        }
      }
      state.raf = requestAnimationFrame(loop);
    };
    state.raf = requestAnimationFrame(loop);

    if (state.poll) clearInterval(state.poll);
    state.poll = setInterval(function () {
      var s = currentStep();
      if (!s || !s.check) return;
      if (safeCheck(s)) advance();
    }, 260);
  }

  function advance() {
    var now = Date.now();
    if (now - state.lastAdvance < 220) return;
    state.lastAdvance = now;

    var step = currentStep();
    if (!step) return;
    if (step.finishAfter) { finish(); return; }
    if (state.index >= state.project.steps.length - 1) { finish(); return; }
    enterStep(state.index + 1);
  }

  function prev() {
    if (!state.running || state.index === 0) return;
    enterStep(state.index - 1);
  }

  /* =====================================================================
   * 完成 / 停止
   * ===================================================================*/
  var PRAISE = {
    plate: '板减圆柱，孔就出来了——这就是布尔差集。',
    bracket: '两块料并成一个整体，L 形支架靠的是并集。',
    flange: '大圆减小圆，中心孔成型。法兰盘也就这么两步。'
  };

  function finish() {
    var p = state.project;
    if (!p) return;

    var tab = $('[data-tab="views"]');
    if (tab) { try { tab.click(); } catch (e) {} }

    showDone(p.name, PRAISE[p.id] || '');
    stop(false);
  }

  function showDone(name, line) {
    removeMask();
    var mask = el('div');
    mask.id = 'tut-mask';
    mask.innerHTML =
      '<div id="tut-choose" style="width:420px;text-align:center">' +
      '<div style="font-size:34px;line-height:1;margin-bottom:10px">🎉</div>' +
      '<h3>' + name + ' 做完了</h3>' +
      '<p class="sub" style="margin-top:8px">' + line +
      '<br>三视图已经帮你切过去了，可以填标题栏、导出 DXF 交给加工。</p>' +
      '<div class="close-row" style="justify-content:center;margin-top:16px">' +
      '<button class="tut-btn" id="tut-done-close">先看看</button>' +
      '<button class="tut-btn primary" id="tut-done-again">再做一个</button>' +
      '</div></div>';
    document.body.appendChild(mask);
    state.maskEl = mask;
    mask.querySelector('#tut-done-close').onclick = function () { removeMask(); };
    mask.querySelector('#tut-done-again').onclick = function () { removeMask(); openChooser(); };
    mask.onclick = function (e) { if (e.target === mask) removeMask(); };
  }

  function stop(mark) {
    state.running = false;
    if (state.raf) { cancelAnimationFrame(state.raf); state.raf = 0; }
    if (state.poll) { clearInterval(state.poll); state.poll = 0; }
    if (state.ringEl) state.ringEl.style.display = 'none';
    if (state.cardEl) state.cardEl.style.display = 'none';
    if (mark) markSeen();
    state.project = null;
    state.index = 0;
  }

  function markSeen() {
    try { localStorage.setItem(SEEN_KEY, '1'); } catch (e) {}
  }

  function removeMask() {
    if (state.maskEl && state.maskEl.parentNode) state.maskEl.parentNode.removeChild(state.maskEl);
    state.maskEl = null;
  }

  /* =====================================================================
   * 选择面板
   * ===================================================================*/
  function openChooser() {
    ensureCss();
    stop(false);
    removeMask();

    var mask = el('div');
    mask.id = 'tut-mask';
    var rows = PROJECTS.map(function (p, i) {
      return '<div class="tut-card-row" data-proj="' + p.id + '">' +
        '<div class="n">' + (i + 1) + '</div>' +
        '<div class="t"><b>' + p.name + '</b><span>' + p.tagline + '</span></div>' +
        '<div class="m">约 ' + p.minutes + ' 分钟</div>' +
        '</div>';
    }).join('');

    mask.innerHTML =
      '<div id="tut-choose">' +
      '<h3>跟着做，3 分钟出一个零件</h3>' +
      '<p class="sub">每一步都会把该点的按钮圈出来，点完自动进下一步。随时可以跳过。</p>' +
      rows +
      '<div class="close-row">' +
      '<button class="tut-btn" id="tut-shortcut">快捷键（F1）</button>' +
      '<button class="tut-btn" id="tut-close">以后再说</button>' +
      '</div></div>';

    document.body.appendChild(mask);
    state.maskEl = mask;

    Array.prototype.forEach.call(mask.querySelectorAll('.tut-card-row'), function (row) {
      row.onclick = function () {
        var id = row.getAttribute('data-proj');
        removeMask();
        start(id);
      };
    });
    mask.querySelector('#tut-close').onclick = function () { removeMask(); markSeen(); };
    mask.querySelector('#tut-shortcut').onclick = function () {
      removeMask(); markSeen();
      try { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', bubbles: true })); } catch (e) {}
    };
    mask.onclick = function (e) { if (e.target === mask) { removeMask(); markSeen(); } };
  }

  /* =====================================================================
   * 启动项目
   * ===================================================================*/
  function start(id) {
    ensureCss();
    var p = null;
    for (var i = 0; i < PROJECTS.length; i++) if (PROJECTS[i].id === id) p = PROJECTS[i];
    if (!p) return false;

    var modelTab = $('[data-tab="model"]');
    if (modelTab && !modelTab.classList.contains('on')) {
      try { modelTab.click(); } catch (e) {}
    }

    stop(false);
    state.project = p;
    state.index = 0;
    state.running = true;
    state.lastAdvance = 0;
    ensureRing();
    enterStep(0);
    return true;
  }

  /* =====================================================================
   * 事件
   * ===================================================================*/
  function onAny(ev) {
    if (!state.running) return;
    var step = currentStep();
    if (!step || typeof step.done !== 'function') return;
    var ok = false;
    try { ok = !!step.done(ev); } catch (e) { ok = false; }
    if (ok) { advance(); return; }
    /* 勾选框的 checked 在捕获阶段还没翻转，等一拍再判一次 */
    if (ev && (ev.type === 'click' || ev.type === 'change')) {
      setTimeout(function () {
        if (!state.running) return;
        var s = currentStep();
        if (!s || s !== step || typeof s.done !== 'function') return;
        var late = false;
        try { late = !!s.done({ type: 'change', target: ev.target }); } catch (e) {}
        if (late) advance();
      }, 0);
    }
  }

  document.addEventListener('click', onAny, true);
  document.addEventListener('change', onAny, true);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && state.maskEl) { removeMask(); markSeen(); }
  });

  window.addEventListener('resize', placeRing);
  document.addEventListener('scroll', placeRing, true);

  /* 「帮助」入口：捕获阶段接管，打开教程面板（不叠加原来那条 toast） */
  var CONFIG = { captureHelp: true };

  function hookHelp() {
    if (!CONFIG.captureHelp) return;
    document.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('#howBtn') : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      openChooser();
    }, true);
  }

  /* =====================================================================
   * 首次打开：等内核加载完、老引导卡收起，再弹
   * ===================================================================*/
  function seen() {
    try { return localStorage.getItem(SEEN_KEY) === '1'; } catch (e) { return true; }
  }

  function kernelReady() {
    var boot = document.getElementById('boot');
    return !boot || boot.style.display === 'none';
  }

  function onboardClear() {
    var ob = document.getElementById('onboard');
    if (!ob) return true;
    var d = ob.style.display;
    return d === 'none' || d === '';
  }

  function waitReady(fn, tries) {
    tries = tries == null ? 60 : tries;
    if ((kernelReady() && onboardClear()) || tries <= 0) { fn(); return; }
    setTimeout(function () { waitReady(fn, tries - 1); }, 500);
  }

  function boot() {
    ensureCss();
    ensureRing();
    hookHelp();
    /* 不再自动弹出「跟着做」；由界面「上手」入口打开。保留 SEEN_KEY，不破坏已看过记录。 */
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  /* =====================================================================
   * 对外接口
   * ===================================================================*/
  window.Tutorial = {
    __installed: true,
    version: VERSION,
    config: CONFIG,
    projects: PROJECTS.map(function (p) { return { id: p.id, name: p.name, steps: p.steps.length }; }),
    open: openChooser,
    start: start,
    stop: function () { stop(true); },
    next: function () { if (state.running) advance(); },
    reset: function () { try { localStorage.removeItem(SEEN_KEY); } catch (e) {} },
    current: function () {
      var s = currentStep();
      if (!s) return null;
      var t = safeTarget(s);
      return {
        project: state.project && state.project.id,
        index: state.index,
        total: state.project && state.project.steps.length,
        title: s.title,
        target: t,
        targetTag: t ? (t.tagName.toLowerCase() + (t.id ? '#' + t.id : '') +
          (t.className && typeof t.className === 'string' ? '.' + t.className.split(' ')[0] : '')) : null
      };
    }
  };
})();
