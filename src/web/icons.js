/*!
 * icons.js — DrawingStudio 工具栏图标注入（自包含，无依赖）
 * 版本 1.1.0
 *
 * 用途：给建模 / 三视图 / 由视图建形 / 草图运算四条工具栏和 chip 工具条加图标，
 *       不改 HTML、不改 app.js、不引外部资源。
 *       线性图标为 Lucide 风格路径（Lucide 为 ISC 许可），工程符号自绘。
 *
 * 用法：放在 app.js 之后
 *   <script src="icons.js"></script>
 *
 * 行为：
 *   - 命令栏按钮 = 图标 + 文字（16px，24 viewBox，stroke 1.5，currentColor）
 *   - #undoBtn / #redoBtn = 纯图标（原字符移除，title 保留）
 *   - chip 工具条：工具切换用纯图标；立体/主视/左视/俯视保留文字
 *   - #applyArrayBtn 的图标随 #arrayMode 在线性/圆周之间切换
 *   - 重复调用不会重复注入；app.js 改写按钮文字后会自动补回图标
 *   - 只挂 window.Icons，不读取 app.js 内部变量
 */
(function (global) {
  'use strict';

  if (global.Icons && global.Icons.version) return;

  var VERSION = '1.3.0';
  var SIZE = 16;
  var STROKE = 1.5;

  /* chip 工具条：true = 工具切换只显示图标 */
  var CHIP_ICON_ONLY = true;
  /* 这四个视角图标在 16px 下太像，保留文字区分 */
  var CHIP_KEEP_TEXT = { iso: 1, front: 1, left: 1, top: 1 };

  /* ---------------------------------------------------------------
     图标体：24×24，只写内部元素；根 svg 统一 fill:none / stroke:currentColor
     --------------------------------------------------------------- */
  var BODY = {

    /* ---- 补齐：原先用字符当图标的几处 ---- */
    settings:
      '<circle cx="12" cy="12" r="3"/>' +
      '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',

    swap:
      '<path d="M7 4v16"/><path d="m3 8 4-4 4 4"/>' +
      '<path d="M17 20V4"/><path d="m21 16-4 4-4-4"/>',

    arrowUp:
      '<path d="M12 20V5"/><path d="m5.5 11.5 6.5-6.5 6.5 6.5"/>',

    arrowDown:
      '<path d="M12 4v15"/><path d="m5.5 12.5 6.5 6.5 6.5-6.5"/>',

    close:
      '<path d="M6 6l12 12"/><path d="M18 6 6 18"/>',

    /* ---- 通用线性图标 ---- */
    import:
      '<path d="M12 3v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/>' +
      '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
    export:
      '<path d="M12 14V3"/><path d="m7.5 7.5 4.5-4.5 4.5 4.5"/>' +
      '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',

    save:
      '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>' +
      '<path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',

    folder:
      '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>' +
      '<path d="M3 10h18"/>',

    search:
      '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',

    trash:
      '<path d="M3 6h18"/>' +
      '<path d="M8 6V4.5A1.5 1.5 0 0 1 9.5 3h5A1.5 1.5 0 0 1 16 4.5V6"/>' +
      '<path d="m18.5 6-1 14a2 2 0 0 1-2 1.8h-7A2 2 0 0 1 6.5 20L5.5 6"/>' +
      '<path d="M10 10.5v7"/><path d="M14 10.5v7"/>',

    help:
      '<circle cx="12" cy="12" r="9"/>' +
      '<path d="M9.6 9.3a2.5 2.5 0 1 1 3.6 2.4c-.75.4-1.2 1.1-1.2 1.9v.4"/>' +
      '<path d="M12 17.2h.01"/>',

    undo:
      '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',

    redo:
      '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',

    restore:
      '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 3.5v5h5"/>',

    table:
      '<path d="M3 4h18v16H3z"/><path d="M3 9h18"/>' +
      '<path d="M9 9v11"/><path d="M15 9v11"/>',

    eye:
      '<path d="M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/>' +
      '<circle cx="12" cy="12" r="3"/>',

    eyeoff:
      '<path d="M10.6 6.2A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3 3.6"/>' +
      '<path d="M6.2 7.7A17 17 0 0 0 2.5 12S6 18 12 18a9.7 9.7 0 0 0 4.1-.9"/>' +
      '<path d="M3 3l18 18"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',

    file:
      '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/>' +
      '<path d="M14 3v5h5"/>',

    bulb:
      '<path d="M9.5 18h5"/><path d="M10.5 21.5h3"/>' +
      '<path d="M12 2.5a6.5 6.5 0 0 0-3.8 11.8V17h7.6v-2.7A6.5 6.5 0 0 0 12 2.5z"/>',

    ruler:
      '<path d="M3.5 16.5 16.5 3.5l4 4-13 13z"/>' +
      '<path d="m7 13 2 2"/><path d="m10 10 2 2"/><path d="m13 7 2 2"/>',

    constrainH:
      '<path d="M3 12h18"/><path d="m7 8-4 4 4 4"/><path d="m17 8 4 4-4 4"/>',

    constrainV:
      '<path d="M12 3v18"/><path d="m8 7 4-4 4 4"/><path d="m8 17 4 4 4-4"/>',

    pointer:
      '<path d="m4 4 7.07 17 2.51-7.39L21 11.07z"/>',

    move:
      '<path d="M12 2.5v19"/><path d="M2.5 12h19"/>' +
      '<path d="m8 6.5 4-4 4 4"/><path d="m8 17.5 4 4 4-4"/>' +
      '<path d="m6.5 8-4 4 4 4"/><path d="m17.5 8 4 4-4 4"/>',

    moveY:
      '<path d="M8 3.5 12 8l4-4.5"/><path d="M12 8v13"/>' +
      '<path d="m8 17 4 4 4-4"/>',

    moveDown:
      '<path d="M12 3v13"/><path d="m7 11 5 5 5-5"/><path d="M5 21h14"/>',

    rotate:
      '<path d="M21 12a9 9 0 1 1-9-9c2.5 0 4.8 1 6.4 2.6L21 8"/>' +
      '<path d="M21 3v5h-5"/>',

    scale:
      '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/>' +
      '<path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',

    /* ---- 视图立方体：填充当前视向的那一面 ---- */
    cube:
      '<path d="M12 2.8 20.8 7v10L12 21.2 3.2 17V7z"/>' +
      '<path d="m3.2 7 8.8 4.6L20.8 7"/><path d="M12 11.6v9.6"/>',

    cubeFront:
      '<path d="M3.2 7 12 11.6v9.6L3.2 17z" fill="currentColor" fill-opacity=".5" stroke="none"/>' +
      '<path d="M12 2.8 20.8 7v10L12 21.2 3.2 17V7z"/>' +
      '<path d="m3.2 7 8.8 4.6L20.8 7"/><path d="M12 11.6v9.6"/>',

    cubeLeft:
      '<path d="M20.8 7 12 11.6v9.6l8.8-4.2z" fill="currentColor" fill-opacity=".5" stroke="none"/>' +
      '<path d="M12 2.8 20.8 7v10L12 21.2 3.2 17V7z"/>' +
      '<path d="m3.2 7 8.8 4.6L20.8 7"/><path d="M12 11.6v9.6"/>',

    cubeTop:
      '<path d="M12 2.8 20.8 7 12 11.6 3.2 7z" fill="currentColor" fill-opacity=".5" stroke="none"/>' +
      '<path d="M12 2.8 20.8 7v10L12 21.2 3.2 17V7z"/>' +
      '<path d="m3.2 7 8.8 4.6L20.8 7"/><path d="M12 11.6v9.6"/>',

    /* ---- 工程符号（自绘） ---- */
    /* 布尔：并集 = 两圆整组填充后描边，重叠处不变深 */
    union:
      '<g opacity=".18" fill="currentColor" stroke="none">' +
      '<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/></g>' +
      '<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/>',

    /* 布尔：差集 = 左圆减去右圆（月牙），右圆虚线表示被移除 */
    subtract:
      '<path d="M12 8C8.6 8.2 5.4 9.7 4.4 11.2C3.9 11.9 3.9 12.1 4.4 12.8' +
      'C5.4 14.3 8.6 15.8 12 16C10.1 15 9.9 13.1 9.9 12C9.9 10.9 10.1 9 12 8Z" ' +
      'fill="currentColor" fill-opacity=".18"/>' +
      '<circle cx="15" cy="12" r="5" stroke-dasharray="2 2" opacity=".5"/>',

    /* 布尔：交集 = 两圆重叠的透镜 */
    intersect:
      '<path d="M12 8C13.9 9 14.1 10.9 14.1 12S13.9 15 12 16' +
      'C10.1 15 9.9 13.1 9.9 12S10.1 9 12 8Z" ' +
      'fill="currentColor" fill-opacity=".35"/>' +
      '<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/>',

    /* 剖切：方框 + 45° 切面 + 剖面线 */
    section:
      '<path d="M4 4.5h16v15H4z"/><path d="M4 19.5 19.5 4"/>' +
      '<path d="m9 19.5 3-3"/><path d="m13 19.5 3-3"/><path d="m17 19.5 3-3"/>',

    /* 三视图：第一角布局（主视左上、俯视其下、左视其右） */
    threeview:
      '<path d="M3 3.5h8v6H3z"/><path d="M3 13.5h8v7H3z"/><path d="M15 3.5h6v6h-6z"/>',

    /* 尺寸测量：尺寸界线 + 双向箭头尺寸线 */
    dimension:
      '<path d="M3.5 6v8"/><path d="M20.5 6v8"/><path d="M3.5 10h17"/>' +
      '<path d="m7 7.5-3.5 2.5L7 12.5"/><path d="m17 7.5 3.5 2.5-3.5 2.5"/>',

    /* 修复：三角网格 + 虚线破损边 */
    repair:
      '<path d="M12 3.5 3.2 19.5"/><path d="M12 3.5l8.8 16"/>' +
      '<path d="M3.2 19.5h17.6" stroke-dasharray="2.5 2.5"/>' +
      '<path d="M12 3.5v16"/>',

    /* 由视图建形：二维视图 → 箭头 → 实体 */
    fromviews:
      '<path d="M2.5 7.5h7v9h-7z"/>' +
      '<path d="M11.5 12h3"/><path d="m12.5 10 2 2-2 2"/>' +
      '<path d="M19 8.1 22.7 9.9v4.2L19 15.9l-3.7-1.8V9.9z"/>' +
      '<path d="m15.3 9.9 3.7 1.9 3.7-1.9"/><path d="M19 11.8v4.1"/>',

    /* ---- 草图运算 ---- */
    /* 倒角：方板右上角切掉一大块（直线切边） */
    chamfer:
      '<path d="M4 4h8l8 8v8H4z"/>',

    /* 圆角：同一块角改成大圆弧 */
    fillet:
      '<path d="M4 4h8a8 8 0 0 1 8 8v8H4z"/>',

    /* 修剪：剪刀 */
    trim:
      '<circle cx="6.5" cy="6.5" r="2.5"/><circle cx="6.5" cy="17.5" r="2.5"/>' +
      '<path d="M8.4 8.4 19 19"/><path d="M19 5 8.4 15.6"/>',

    /* 延伸：越过边界继续画 */
    extend:
      '<path d="M3 12h9"/>' +
      '<path d="M13 5v14" stroke-dasharray="2 2" opacity=".55"/>' +
      '<path d="M14.5 12h5"/><path d="m17 9 3 3-3 3"/>',

    /* 偏移：两条平行的 L 轮廓 */
    offset:
      '<path d="M4 20V8h12"/><path d="M8 20V12h12"/>',

    /* 镜像：以虚线为中轴的两个三角 */
    mirror:
      '<path d="M9 4 3 12l6 8z"/><path d="M15 4l6 8-6 8z"/>' +
      '<path d="M12 2v20" stroke-dasharray="2 2.5" opacity=".55"/>',

    /* 阵列：线性 3×2 */
    arrayLinear:
      '<rect x="3.6" y="6.9" width="3.6" height="3.6"/>' +
      '<rect x="10.2" y="6.9" width="3.6" height="3.6"/>' +
      '<rect x="16.8" y="6.9" width="3.6" height="3.6"/>' +
      '<rect x="3.6" y="13.5" width="3.6" height="3.6"/>' +
      '<rect x="10.2" y="13.5" width="3.6" height="3.6"/>' +
      '<rect x="16.8" y="13.5" width="3.6" height="3.6"/>',

    /* 阵列：圆周 6 等分 */
    arrayCircular:
      '<circle cx="12" cy="12" r="7.4" stroke-dasharray="2 2" opacity=".5"/>' +
      '<circle cx="19.4" cy="12" r="1.9" fill="currentColor" stroke="none"/>' +
      '<circle cx="15.7" cy="18.41" r="1.9" fill="currentColor" stroke="none"/>' +
      '<circle cx="8.3" cy="18.41" r="1.9" fill="currentColor" stroke="none"/>' +
      '<circle cx="4.6" cy="12" r="1.9" fill="currentColor" stroke="none"/>' +
      '<circle cx="8.3" cy="5.59" r="1.9" fill="currentColor" stroke="none"/>' +
      '<circle cx="15.7" cy="5.59" r="1.9" fill="currentColor" stroke="none"/>',

    /* ---- 左栏分区标题 ---- */
    /* 工程特征：一块板 + 一个孔 + 孔中心的点划线（制图里就是这样标孔的） */
    feature:
      '<path d="M4.6 5.1A1.6 1.6 0 0 1 6.2 3.5h11.6a1.6 1.6 0 0 1 1.6 1.6v13.8a1.6 1.6 0 0 1-1.6 1.6H6.2a1.6 1.6 0 0 1-1.6-1.6z"/>' +
      '<circle cx="12" cy="12" r="3.2"/>' +
      '<path d="M12 6.2v2.5" stroke-dasharray="1.4 1.4"/>' +
      '<path d="M12 15.3v2.5" stroke-dasharray="1.4 1.4"/>',

    /* 形体库：四个格子，方 / 圆 / 三角 / 方，读作「一堆基本体」 */
    shapes:
      '<rect x="3.6" y="3.6" width="7" height="7" rx="1.2"/>' +
      '<circle cx="17" cy="7.1" r="3.5"/>' +
      '<path d="M7.1 13.6 10.7 20.4H3.5z"/>' +
      '<rect x="13.6" y="13.6" width="7" height="7" rx="1.2"/>',

    /* 修复：扳手。repair 那个是警告三角，读作「出错了」，不是「去修」 */
    wrench:
      '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>'
  };

  /* 按钮 id → 图标名 */
  var BY_ID = {
    /* 建模 */
    importMeshBtn: 'import',
    exportStlBtn: 'export',
    exportObjBtn: 'export',
    saveProjectBtn: 'save',
    loadProjectBtn: 'folder',
    inspectModelBtn: 'search',
    measureModelBtn: 'dimension',
    undoBtn: 'undo',
    redoBtn: 'redo',
    clearBtn: 'trash',
    howBtn: 'help',
    prefsBtn: 'settings',          /* 偏好与示例 */
    boolSwap: 'swap',              /* 布尔浮条：交换 A/B */
    recoverBtn: 'restore',          /* app.js 运行时追加的「恢复备份」 */

    /* 三视图 */
    titleBlockBtn: 'table',
    sheetPreviewBtn: 'eye',
    exportViewsBtn: 'threeview',
    exportDxfBtn: 'file',

    /* 由视图建形 */
    buildBtn: 'fromviews',
    clearDraw: 'trash',
    coneBtn: 'bulb',
    addSketchDimensionBtn: 'ruler',
    sketchUndoBtn: 'undo',
    constrainHorizontalBtn: 'constrainH',
    constrainVerticalBtn: 'constrainV',
    toggleConstraintsBtn: 'eyeoff',
    deleteSketchElementBtn: 'trash',

    /* 草图运算（由视图建形页第二条工具栏） */
    applyChamferBtn: 'chamfer',
    applyFilletBtn: 'fillet',
    applyTrimBtn: 'trim',
    applyExtendBtn: 'extend',
    applyOffsetBtn: 'offset',
    applyMirrorBtn: 'mirror',
    applyArrayBtn: 'arrayLinear'      /* 实际按 #arrayMode 当前值取线性/圆周 */
  };

  /* 纯图标按钮（文字以 title / aria-label 保留） */
  var ICON_ONLY = { undoBtn: 1, redoBtn: 1, prefsBtn: 1, boolSwap: 1 };

  /* chip 按钮 → 图标名 */
  var BY_TOOL = {
    select: 'pointer',
    move: 'move',
    moveY: 'moveY',
    moveDown: 'moveDown',
    rotate: 'rotate',
    scale: 'scale'
  };
  var BY_CAM = {
    iso: 'cube',
    front: 'cubeFront',
    left: 'cubeLeft',
    top: 'cubeTop'
  };

  var BARS = ['barModel', 'barViews', 'barFrom', 'barSketchOps', 'chipsModel'];
  var NS = 'http://www.w3.org/2000/svg';

  /* 阵列按钮的图标随 #arrayMode 走 */
  function arrayIconName() {
    var sel = document.getElementById('arrayMode');
    return sel && sel.value === 'circular' ? 'arrayCircular' : 'arrayLinear';
  }

  function iconFor(id) {
    return id === 'applyArrayBtn' ? arrayIconName() : BY_ID[id];
  }

  function makeSvg(name) {
    var body = BODY[name];
    if (!body) return null;
    var s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('width', String(SIZE));
    s.setAttribute('height', String(SIZE));
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', String(STROKE));
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('focusable', 'false');
    s.setAttribute('data-icon', name);
    s.style.cssText =
      'display:inline-block;vertical-align:-2px;margin-right:5px;flex:0 0 auto;pointer-events:none';
    s.innerHTML = body;
    return s;
  }

  function labelOf(el) {
    return (el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /* 给一个按钮注入图标；已注入返回 false */
  function apply(el, name, iconOnly) {
    if (!el || el.nodeType !== 1 || !BODY[name]) return false;
    if (el.querySelector('svg[data-icon]')) return false;
    /* 已经有别家 svg（比如安装按钮）就不碰 */
    if (el.querySelector('svg')) return false;

    var text = labelOf(el);
    var s = makeSvg(name);
    if (!s) return false;

    if (iconOnly) {
      if (text || el.title) {
        var lbl = el.title || text;
        if (!el.title) el.title = text;
        if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', lbl);
      }
      el.textContent = '';
      s.style.marginRight = '0';
      el.appendChild(s);
      el.style.display = 'inline-flex';
      el.style.alignItems = 'center';
      el.style.justifyContent = 'center';
    } else {
      el.insertBefore(s, el.firstChild);
    }

    el.setAttribute('data-icon-name', name);
    return true;
  }

  /* 给一个已注入图标的按钮换图标（特征树里的 ↑ ↓ × 这类动态按钮） */
  function setIcon(el, name) {
    if (!el || !BODY[name]) return false;
    var old = el.querySelector('svg[data-icon]');
    if (!old) return false;
    if (old.getAttribute('data-icon') === name) return true;
    var s = makeSvg(name);
    if (!s) return false;
    if (old.parentNode) old.parentNode.replaceChild(s, old);
    el.setAttribute('data-icon-name', name);
    return true;
  }

  /* 特征树行的四个小按钮：id 是运行时生成的，靠 data-act 找 */
  var TREE_ACTS = { up: 'arrowUp', down: 'arrowDown', del: 'close' };
  function injectTreeIcons(root) {
    var host = root || document;
    var btns = host.querySelectorAll ? host.querySelectorAll('.ftRow button[data-act]') : [];
    var n = 0;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var name = TREE_ACTS[b.getAttribute('data-act')];
      if (!name) continue;
      if (b.querySelector('svg[data-icon]')) { n++; continue; }
      var s = makeSvg(name);
      if (!s) continue;
      s.style.marginRight = '0';
      b.textContent = '';
      b.appendChild(s);
      b.setAttribute('data-icon-name', name);
      b.style.display = 'inline-flex';
      b.style.alignItems = 'center';
      b.style.justifyContent = 'center';
      n++;
    }
    return n;
  }

  /* 物体列表的「显示/隐藏」眼睛 */
  function injectEyeIcons(root) {
    var host = root || document;
    var eyes = host.querySelectorAll ? host.querySelectorAll('.obj .eye') : [];
    var n = 0;
    for (var i = 0; i < eyes.length; i++) {
      var e = eyes[i];
      var name = e.getAttribute('data-eye') === 'off' ? 'eyeoff' : 'eye';
      var old = e.querySelector('svg[data-icon]');
      if (old) { if (old.getAttribute('data-icon') === name) { n++; continue; } }
      var s = makeSvg(name);
      if (!s) continue;
      s.style.marginRight = '0';
      e.textContent = '';
      e.appendChild(s);
      e.setAttribute('data-icon-name', name);
      n++;
    }
    return n;
  }

  /* 左栏八块分区的图标：一块一个，展开时转强调色。
     原来八块标题只有文字，折叠起来全是同样的一行字，只能靠读字认功能。 */
  var SEC_ICONS = {
    secTransform: 'move',
    secObj: 'cube',
    secBool: 'union',
    secCut: 'section',
    secRepair: 'wrench',
    secFeature: 'feature',
    secDrawing: 'file',
    secLib: 'shapes',
    secViewOpts: 'threeview',
    secSheet: 'table'
  };

  function injectSecIcons(root) {
    var host = root || document;
    var secs = host.querySelectorAll ? host.querySelectorAll('#rightPanel .sec') : [];
    var n = 0;
    for (var i = 0; i < secs.length; i++) {
      var h = secs[i].querySelector('h4');
      if (!h) continue;
      var name = SEC_ICONS[secs[i].id];
      if (!name) continue;
      var wrap = h.querySelector('.secIco');
      if (wrap && wrap.getAttribute('data-icon-name') === name) { n++; continue; }
      if (!wrap) {
        wrap = document.createElement('span');
        wrap.className = 'secIco';
        wrap.setAttribute('aria-hidden', 'true');
        h.insertBefore(wrap, h.firstChild);
      } else {
        wrap.innerHTML = '';
      }
      var s = makeSvg(name);
      if (!s) continue;
      s.style.marginRight = '0';
      wrap.appendChild(s);
      wrap.setAttribute('data-icon-name', name);
      n++;
    }
    return n;
  }

  function injectAll() {
    var n = 0, el;
    for (var id in BY_ID) {
      if (!Object.prototype.hasOwnProperty.call(BY_ID, id)) continue;
      el = document.getElementById(id);
      if (el && el.tagName === 'BUTTON' && apply(el, iconFor(id), !!ICON_ONLY[id])) n++;
    }

    var chips = document.querySelectorAll('#chipsModel .chip');
    for (var i = 0; i < chips.length; i++) {
      el = chips[i];
      if (el.dataset.tool && BY_TOOL[el.dataset.tool]) {
        if (apply(el, BY_TOOL[el.dataset.tool], CHIP_ICON_ONLY)) n++;
      } else if (el.dataset.cam && BY_CAM[el.dataset.cam]) {
        var only = CHIP_ICON_ONLY && !CHIP_KEEP_TEXT[el.dataset.cam];
        if (apply(el, BY_CAM[el.dataset.cam], only)) n++;
      }
    }

    n += injectTreeIcons();
    n += injectEyeIcons();
    n += injectSecIcons();
    return n;
  }

  /* 把按钮里已有的图标换成另一个，保留文字与 id */
  function swapIcon(el, name) {
    if (!el || !BODY[name]) return false;
    var old = el.querySelector('svg[data-icon]');
    if (!old) return false;
    if (old.getAttribute('data-icon') === name) return true;
    var s = makeSvg(name);
    if (!s) return false;
    if (old.parentNode) old.parentNode.replaceChild(s, old);
    el.setAttribute('data-icon-name', name);
    return true;
  }

  /* 阵列方式切换时同步换图标 */
  function bindArrayMode() {
    var sel = document.getElementById('arrayMode');
    if (!sel || sel.getAttribute('data-icons-bound')) return;
    sel.setAttribute('data-icons-bound', '1');
    sel.addEventListener('change', function () {
      swapIcon(document.getElementById('applyArrayBtn'), arrayIconName());
    });
  }

  /* app.js 会改写个别按钮的文字（清空模型 / 隐藏约束 / 运行时追加按钮），
     也会整块重建物体列表和特征树，图标被冲掉时补回。 */
  var observer = null;
  function watch() {
    if (observer || !global.MutationObserver) return;
    var pending = false;
    observer = new MutationObserver(function () {
      if (pending) return;
      pending = true;
      setTimeout(function () { pending = false; injectAll(); }, 0);
    });
    for (var i = 0; i < BARS.length; i++) {
      var el = document.getElementById(BARS[i]);
      if (el) observer.observe(el, { childList: true, subtree: true });
    }
    /* 动态列表：物体列表 / 特征树 / 形体库 / 特征库 / 修复库 */
    ['objList', 'featureTreeBox', 'shapeLib', 'featureLib', 'repairLib'].forEach(function (id) {
      var box = document.getElementById(id);
      if (box) observer.observe(box, { childList: true, subtree: true });
    });
  }

  function boot() {
    injectAll();
    bindArrayMode();
    watch();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  global.Icons = {
    version: VERSION,
    icons: Object.keys(BODY),
    inject: injectAll,
    refresh: injectAll,
    setIcon: setIcon,
    get: function (name) { var s = makeSvg(name); return s && s.outerHTML; }
  };
})(typeof window !== 'undefined' ? window : this);
