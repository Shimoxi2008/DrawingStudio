/* ============================================================
   export-card.js — 导出结果卡（独立文件，直接引入即可）
   ------------------------------------------------------------
   用法：放在 app.js 之后
       <script src="export-card.js"></script>

   行为：
     - 右下角一张卡，同一时间只存在一张；新的导出替换内容。
     - 标题写「已导出 N 个文件 / 2 个成功 · 1 个失败 / 导出失败」，并带合计大小。
     - 每行：文件名 + 路径（中间省略）+ 大小 + 状态；失败行标红并可重试。
     - 底部：打开所在文件夹 / 复制全部路径 / 重试失败项。
     - 8 秒自动收起；鼠标移上来、键盘聚焦时不收起；ESC 关闭。

   API：
     window.ExportCard.configure({ openFolder, copyText, retry, toast, autoHideMs })
     window.ExportCard.show({ title, items: [{ name, size, path, ok, error }] })
     window.ExportCard.update(entry)
     window.ExportCard.close()
     window.ExportCard.isOpen()

   约定：
     - openFolder 收到的是「文件夹」路径（模块已从文件路径取 dirname）。
     - copyText / retry / toast 不注入时，对应按钮自动隐藏或静默降级，
       复制会退回 navigator.clipboard（可用时）。
     - retry(entry) 收到调用方 show 时传进来的原始条目对象；重试结果请用
       update(entry) 回填，卡片会自己改行和计数。
   ============================================================ */
(function () {
  'use strict';
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.ExportCard) return;                       // 防止重复引入

  var STYLE_ID = 'dsExportCardStyle';
  var ROOT_ID = 'dsExportCard';
  var AUTOHIDE_MS = 8000;
  var MIN_RESUME_MS = 1200;                            // 移开鼠标后至少再留一会儿
  var NAME_MAX = 38;                                   // 显示宽度单位：一个汉字算 2
  var PATH_MAX = 50;

  var provider = { openFolder: null, copyText: null, retry: null, toast: null };
  var autoHideMs = AUTOHIDE_MS;

  var ui = null;
  var items = [];
  var sessionTitle = '';
  var open = false;
  var read = true;
  var merged = 0;
  var hideTimer = null;
  var hideAt = 0;
  var remaining = AUTOHIDE_MS;
  var hovering = false;
  var escBound = false;

  /* ---------------- 纯函数（测试直接可用） ---------------- */

  function toBytes(value) {
    var n = typeof value === 'number' ? value : parseFloat(value);
    return isFinite(n) && n >= 0 ? n : null;
  }

  function trimNum(n, digits) {
    var s = Number(n).toFixed(digits);
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }

  /* 1024 进制，1 位小数；1024 以下按 B，GB 以上最多两位 */
  function formatSize(bytes) {
    var n = toBytes(bytes);
    if (n === null) return '—';
    if (n < 1024) return Math.round(n) + ' B';
    var kb = n / 1024;
    if (kb < 1024) return (kb < 10 ? trimNum(kb, 1) : String(Math.round(kb))) + ' KB';
    var mb = kb / 1024;
    if (mb < 1024) return (mb < 100 ? trimNum(mb, 1) : String(Math.round(mb))) + ' MB';
    var gb = mb / 1024;
    return (gb < 10 ? trimNum(gb, 2) : String(Math.round(gb))) + ' GB';
  }

  /* 全角字符按 2 格算，省略号才排得均匀 */
  function charWidth(code) {
    if (code === 0) return 0;
    if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0;
    if ((code >= 0x1100 && code <= 0x115f) ||
        code === 0x2329 || code === 0x232a ||
        (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6) ||
        (code >= 0x20000 && code <= 0x3fffd)) return 2;
    return 1;
  }

  function textWidth(text) {
    var w = 0;
    for (var i = 0; i < text.length; i++) w += charWidth(text.charCodeAt(i));
    return w;
  }

  /* 中间省略：保留开头和结尾（结尾更值钱，文件名/末级目录看得见） */
  function middleEllipsis(text, maxUnits) {
    var s = String(text == null ? '' : text);
    var max = maxUnits > 0 ? maxUnits : NAME_MAX;
    if (textWidth(s) <= max) return s;
    var headBudget = Math.ceil((max - 1) * 0.55);
    var tailBudget = max - 1 - headBudget;
    var head = '', w = 0, i, cw;
    for (i = 0; i < s.length; i++) {
      cw = charWidth(s.charCodeAt(i));
      if (w + cw > headBudget) break;
      head += s.charAt(i); w += cw;
    }
    var tail = '', w2 = 0, j;
    for (j = s.length - 1; j >= 0 && j >= i; j--) {
      cw = charWidth(s.charCodeAt(j));
      if (w2 + cw > tailBudget) break;
      tail = s.charAt(j) + tail; w2 += cw;
    }
    if (head + tail === s) return s;
    return head + '…' + tail;
  }

  function baseName(path) {
    var s = String(path || '');
    var i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    return i >= 0 ? s.slice(i + 1) : s;
  }

  function dirName(path) {
    var s = String(path || '');
    var i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    return i > 0 ? s.slice(0, i) : '';
  }

  function errText(err) {
    if (!err) return '未知原因';
    if (typeof err === 'string') return err;
    return err.message || String(err);
  }

  function normalize(raw) {
    raw = raw || {};
    var path = raw.path ? String(raw.path) : '';
    return {
      name: String(raw.name || (path ? baseName(path) : '未命名文件')),
      size: raw.size,
      path: path,
      ok: raw.ok !== false,
      error: raw.error ? String(raw.error) : '',
      pending: !!raw.pending,
      ref: raw
    };
  }

  function summarize() {
    var ok = 0, fail = 0, bytes = 0, known = false;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (it.ok) ok++; else fail++;
      var n = toBytes(it.size);
      if (n !== null) { bytes += n; known = true; }
    }
    return { ok: ok, fail: fail, total: items.length, bytes: bytes, known: known };
  }

  function heading(s) {
    if (!items.length) return '没有导出文件';
    if (s.ok === 0) return '导出失败';
    if (s.fail === 0) return '已导出 ' + s.ok + ' 个文件';
    return s.ok + ' 个成功 · ' + s.fail + ' 个失败';
  }

  function titleText() {
    var s = summarize();
    var text = heading(s);
    // 全部失败时不报「合计」，没落盘的大小没有意义
    if (s.ok > 0 && s.known && s.bytes > 0) text += ' · 合计 ' + formatSize(s.bytes);
    return text;
  }

  function subText() {
    var s = summarize();
    if (merged > 0) return '另有 ' + merged + ' 个文件来自上一次导出';
    if (!items.length) return '';
    if (s.ok === 0) return '一个文件都没保存下来，修好原因后点「重试」';
    if (s.fail > 0) return '失败的文件可以点「重试」';
    return '';
  }

  /* ---------------- 样式（只注入一次） ---------------- */

  var CSS = [
    '#dsExportCard{position:fixed;right:16px;bottom:16px;z-index:129;',
    'width:min(392px,calc(100vw - 32px));max-height:min(46vh,420px);',
    'display:flex;flex-direction:column;overflow:hidden;',
    'background:var(--panel,#FAF8F3);color:var(--ink,#1A1917);',
    'border:1px solid var(--line-2,rgba(26,25,23,.16));border-radius:var(--r-pop,14px);',
    'box-shadow:var(--sh-3,0 16px 40px rgba(20,18,14,.12));',
    'font:12px/1.6 var(--font,"Noto Sans SC","Microsoft YaHei UI",system-ui,sans-serif);',
    'opacity:0;transform:translateY(8px);transition:opacity .2s cubic-bezier(.22,1,.36,1),transform .2s cubic-bezier(.22,1,.36,1)}',
    'html[data-theme="dark"] #dsExportCard{box-shadow:0 14px 36px rgba(0,0,0,.58)}',
    '#dsExportCard.on{opacity:1;transform:none}',
    '#dsExportCard .ds-xc-head{display:flex;align-items:flex-start;gap:var(--sp-2,8px);padding:var(--sp-3,12px) var(--sp-3,12px) var(--sp-2,8px);border-bottom:1px solid var(--line,rgba(26,25,23,.08))}',
    '#dsExportCard .ds-xc-dot{flex:none;width:8px;height:8px;border-radius:50%;margin-top:var(--sp-2,8px);background:var(--ok,#2E7D5B)}',
    '#dsExportCard .ds-xc-dot.is-warn{background:var(--warn,#B4472A)}',
    '#dsExportCard .ds-xc-txt{flex:1;min-width:0}',
    '#dsExportCard .ds-xc-kicker{font-size:var(--fs-aux,11px);color:var(--ink-3,#6E685C);letter-spacing:.02em;margin-bottom:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#dsExportCard .ds-xc-title{font-size:var(--fs-body,13px);font-weight:600;color:var(--ink,#1A1917);line-height:1.4}',
    '#dsExportCard .ds-xc-sub{font-size:var(--fs-aux,11px);color:var(--ink-3,#6E685C);margin-top:var(--sp-1,4px)}',
    '#dsExportCard .ds-xc-x{flex:none;width:22px;height:22px;padding:0;border:0;border-radius:var(--r-ctrl,8px);background:transparent;',
    'color:var(--ink-3,#6E685C);font:16px/22px system-ui,sans-serif;cursor:pointer}',
    '#dsExportCard .ds-xc-x:hover{background:rgba(127,127,127,.16);color:var(--ink,#1A1917)}',
    '#dsExportCard .ds-xc-list{overflow-y:auto;overscroll-behavior:contain}',
    '#dsExportCard .ds-xc-row{display:flex;align-items:center;gap:8px;padding:var(--sp-2,8px) var(--sp-3,12px);border-top:1px solid var(--line,rgba(26,25,23,.08))}',
    '#dsExportCard .ds-xc-row:first-child{border-top:0}',
    '#dsExportCard .ds-xc-row.is-fail{background:rgba(194,90,56,.075)}',
    '#dsExportCard .ds-xc-row-main{flex:1;min-width:0}',
    '#dsExportCard .ds-xc-name{display:block;font-weight:600;color:var(--ink,#1A1917);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#dsExportCard .ds-xc-row.is-fail .ds-xc-name{color:var(--warn,#B4472A)}',
    '#dsExportCard .ds-xc-path{display:block;font-size:var(--fs-aux,11px);color:var(--ink-3,#6E685C);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:var(--sp-1,4px)}',
    '#dsExportCard .ds-xc-meta{display:flex;align-items:baseline;gap:8px;font-size:var(--fs-aux,11px);color:var(--ink-3,#6E685C);margin-top:2px;min-width:0}',
    '#dsExportCard .ds-xc-size{flex:none;font-variant-numeric:tabular-nums}',
    '#dsExportCard .ds-xc-state{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#dsExportCard .ds-xc-state.is-ok{color:var(--ok,#2E7D5B)}',
    '#dsExportCard .ds-xc-row.is-fail .ds-xc-state{color:var(--warn,#B4472A)}',
    '#dsExportCard .ds-xc-mini{flex:none;height:22px;padding:0 8px;border:1px solid var(--line,rgba(26,25,23,.08));border-radius:var(--r-ctrl,8px);',
    'background:transparent;color:var(--ink-2,#57524A);font:inherit;font-size:var(--fs-aux,11px);line-height:20px;cursor:pointer;white-space:nowrap}',
    '#dsExportCard .ds-xc-mini:hover{border-color:var(--accent,#1D4F91);color:var(--accent,#1D4F91)}',
    '#dsExportCard .ds-xc-mini.is-retry{border-color:var(--warn,#B4472A);color:var(--warn,#B4472A)}',
    '#dsExportCard .ds-xc-mini.is-retry:hover{background:var(--warn-soft,#FBEDE7)}',
    '#dsExportCard .ds-xc-foot{display:flex;flex-wrap:wrap;gap:6px;padding:var(--sp-2,8px) var(--sp-3,12px);border-top:1px solid var(--line,rgba(26,25,23,.08))}',
    '#dsExportCard .ds-xc-list::-webkit-scrollbar{width:8px}',
    '#dsExportCard .ds-xc-list::-webkit-scrollbar-thumb{background:rgba(127,127,127,.28);border-radius:var(--r-ctrl,8px)}',
    '@media (prefers-reduced-motion:reduce){#dsExportCard{transition:none}}'
  ].join('');

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ---------------- DOM ---------------- */

  function node(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function build() {
    if (ui) return ui;
    injectStyle();

    var root = node('div', 'ds-xc');
    root.id = ROOT_ID;
    root.style.display = 'none';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', '导出结果');

    var head = node('div', 'ds-xc-head');
    var dot = node('span', 'ds-xc-dot');
    dot.setAttribute('aria-hidden', 'true');
    var txt = node('div', 'ds-xc-txt');
    var kicker = node('div', 'ds-xc-kicker');
    kicker.style.display = 'none';
    var title = node('div', 'ds-xc-title');
    title.setAttribute('data-role', 'title');
    var sub = node('div', 'ds-xc-sub');
    sub.setAttribute('data-role', 'summary');
    sub.style.display = 'none';
    txt.appendChild(kicker);
    txt.appendChild(title);
    txt.appendChild(sub);
    var closeBtn = node('button', 'ds-xc-x', '\u00d7');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.setAttribute('data-act', 'close');
    head.appendChild(dot);
    head.appendChild(txt);
    head.appendChild(closeBtn);

    var list = node('div', 'ds-xc-list');
    list.setAttribute('data-role', 'list');

    var foot = node('div', 'ds-xc-foot');
    var reveal = node('button', 'ds-xc-mini', '打开所在文件夹');
    reveal.type = 'button';
    reveal.setAttribute('data-act', 'reveal');
    var copyAll = node('button', 'ds-xc-mini', '复制全部路径');
    copyAll.type = 'button';
    copyAll.setAttribute('data-act', 'copyall');
    var retryAll = node('button', 'ds-xc-mini is-retry', '重试失败项');
    retryAll.type = 'button';
    retryAll.setAttribute('data-act', 'retryall');
    foot.appendChild(reveal);
    foot.appendChild(copyAll);
    foot.appendChild(retryAll);

    root.appendChild(head);
    root.appendChild(list);
    root.appendChild(foot);
    (document.body || document.documentElement).appendChild(root);

    root.addEventListener('click', onClick);
    root.addEventListener('mouseenter', onEnter);
    root.addEventListener('mouseleave', onLeave);
    root.addEventListener('focusin', onEnter);
    root.addEventListener('focusout', onFocusOut);
    if (!escBound) {
      document.addEventListener('keydown', onKey, false);
      escBound = true;
    }

    ui = {
      root: root, dot: dot, kicker: kicker, title: title, sub: sub,
      list: list, foot: foot, reveal: reveal, copyAll: copyAll, retryAll: retryAll
    };
    return ui;
  }

  function rowOf(it, index) {
    var row = node('div', 'ds-xc-row' + (it.ok ? '' : ' is-fail'));
    row.setAttribute('data-role', 'item');
    row.setAttribute('data-ok', it.ok ? '1' : '0');

    var main = node('div', 'ds-xc-row-main');
    var name = node('span', 'ds-xc-name', middleEllipsis(it.name, NAME_MAX));
    name.setAttribute('data-role', 'name');
    name.setAttribute('title', it.path || it.name);
    main.appendChild(name);

    if (it.path) {
      var path = node('span', 'ds-xc-path', middleEllipsis(it.path, PATH_MAX));
      path.setAttribute('data-role', 'path');
      path.setAttribute('title', it.path);
      main.appendChild(path);
    }

    var meta = node('div', 'ds-xc-meta');
    var size = node('span', 'ds-xc-size', formatSize(it.size));
    size.setAttribute('data-role', 'size');
    var state = node('span', 'ds-xc-state' + (it.ok ? ' is-ok' : ''),
      it.pending ? '重试中…' : (it.ok ? '已保存' : (it.error || '保存失败')));
    state.setAttribute('data-role', 'state');
    state.setAttribute('title', it.ok ? '已保存' : (it.error || '保存失败'));
    meta.appendChild(size);
    meta.appendChild(state);
    main.appendChild(meta);
    row.appendChild(main);

    if (!it.ok && provider.retry && !it.pending) {
      var retry = node('button', 'ds-xc-mini is-retry', '重试');
      retry.type = 'button';
      retry.setAttribute('data-act', 'retry');
      retry.setAttribute('data-idx', String(index));
      row.appendChild(retry);
    }
    if (it.path && canCopy()) {
      var copy = node('button', 'ds-xc-mini', '复制');
      copy.type = 'button';
      copy.setAttribute('data-act', 'copy');
      copy.setAttribute('data-idx', String(index));
      copy.title = '复制路径：' + it.path;
      row.appendChild(copy);
    }
    return row;
  }

  function render() {
    if (!ui) return;
    var s = summarize();

    ui.dot.className = 'ds-xc-dot' + (s.fail > 0 ? ' is-warn' : '');
    ui.kicker.textContent = sessionTitle || '';
    ui.kicker.style.display = sessionTitle ? '' : 'none';
    ui.title.textContent = titleText();
    var note = subText();
    ui.sub.textContent = note;
    ui.sub.style.display = note ? '' : 'none';

    ui.list.textContent = '';
    for (var i = 0; i < items.length; i++) ui.list.appendChild(rowOf(items[i], i));

    var anyPath = false;
    for (var k = 0; k < items.length; k++) { if (items[k].path) { anyPath = true; break; } }
    ui.reveal.style.display = (provider.openFolder && anyPath) ? '' : 'none';
    ui.copyAll.style.display = (canCopy() && anyPath) ? '' : 'none';
    ui.retryAll.style.display = (provider.retry && s.fail > 0) ? '' : 'none';
    ui.retryAll.textContent = '重试失败项（' + s.fail + '）';

    var hasAction = ui.reveal.style.display !== 'none' ||
      ui.copyAll.style.display !== 'none' ||
      ui.retryAll.style.display !== 'none';
    ui.foot.style.display = hasAction ? '' : 'none';
    if (ui.root.setAttribute) ui.root.setAttribute('data-merged', String(merged));
  }

  /* ---------------- 计时与开关 ---------------- */

  function clearTimer() {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
  }

  function armTimer(ms) {
    clearTimer();
    if (!(ms > 0)) return;
    hideAt = Date.now() + ms;
    hideTimer = setTimeout(function () {
      hideTimer = null;
      if (!open || hovering) return;
      close();
    }, ms);
  }

  function pauseTimer() {
    if (!open || !hideTimer) return;
    remaining = Math.max(0, hideAt - Date.now());
    clearTimer();
  }

  function resumeTimer() {
    if (!open || hovering) return;
    armTimer(Math.max(MIN_RESUME_MS, remaining));
  }

  function onEnter() {
    hovering = true;
    read = true;
    pauseTimer();
  }

  function onLeave() {
    hovering = false;
    resumeTimer();
  }

  function onFocusOut() {
    // 焦点在卡片内部移动也会触发 focusout，等一拍再判断是否真的离开
    var root = ui && ui.root;
    if (!root || !document.activeElement) { resumeTimer(); return; }
    setTimeout(function () {
      if (open && document.activeElement !== root && root.contains && !root.contains(document.activeElement)) resumeTimer();
    }, 0);
  }

  function onKey(ev) {
    if (!open) return;
    var key = ev && (ev.key != null ? ev.key : ev.keyCode);
    if (key === 'Escape' || key === 'Esc' || key === 27) {
      if (ev && ev.preventDefault) ev.preventDefault();
      close();
    }
  }

  /* ---------------- 动作 ---------------- */

  function canCopy() {
    if (typeof provider.copyText === 'function') return true;
    return typeof navigator !== 'undefined' && !!navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function';
  }

  function fallbackCopy(text) {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return false;
    return navigator.clipboard.writeText(text);
  }

  function notify(msg) {
    if (typeof provider.toast !== 'function') return;
    try { provider.toast(msg); } catch (_) { /* 提示失败不影响导出结果 */ }
  }

  function writeClipboard(text) {
    var result;
    try {
      result = typeof provider.copyText === 'function' ? provider.copyText(text) : fallbackCopy(text);
    } catch (err) {
      notify('复制失败：' + errText(err));
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(function () { notify('已复制路径'); },
        function (err) { notify('复制失败：' + errText(err)); });
      return;
    }
    if (result !== false) notify('已复制路径');
  }

  function copyOne(it) {
    if (!it || !it.path) return;
    writeClipboard(it.path);
  }

  function copyAllPaths() {
    var paths = [];
    for (var i = 0; i < items.length; i++) if (items[i].path) paths.push(items[i].path);
    if (!paths.length) return;
    writeClipboard(paths.join('\r\n'));
  }

  function revealFolder() {
    if (typeof provider.openFolder !== 'function') return;
    var file = '';
    for (var i = 0; i < items.length; i++) {
      if (items[i].path) { file = items[i].path; break; }
    }
    if (!file) return;
    var dir = dirName(file) || file;
    try {
      var r = provider.openFolder(dir);
      if (r && typeof r.then === 'function') {
        r.then(null, function (err) { notify('打开文件夹失败：' + errText(err)); });
      }
    } catch (err) {
      notify('打开文件夹失败：' + errText(err));
    }
  }

  function retryOne(it) {
    if (!it || typeof provider.retry !== 'function') return;
    it.pending = true;
    it.error = '';
    render();
    var payload = it.ref || { name: it.name, path: it.path, size: it.size };
    var result;
    try {
      result = provider.retry(payload);
    } catch (err) {
      it.pending = false;
      it.ok = false;
      it.error = errText(err);
      render();
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(function (out) {
        if (!open) return;
        // 重试函数直接 resolve 出结果对象时自动回填；返回 undefined 就等调用方 update()
        if (out && typeof out === 'object' && typeof out.ok === 'boolean') {
          it.pending = false;
          it.ok = out.ok;
          if (out.error != null) it.error = String(out.error);
          if (out.size != null) it.size = out.size;
          if (out.path != null) it.path = String(out.path);
          render();
        }
      }, function (err) {
        if (!open) return;
        it.pending = false;
        it.ok = false;
        it.error = errText(err);
        render();
      });
    }
  }

  function retryAllFailed() {
    var failed = [];
    for (var i = 0; i < items.length; i++) if (!items[i].ok) failed.push(items[i]);
    for (var k = 0; k < failed.length; k++) retryOne(failed[k]);
  }

  function onClick(ev) {
    var target = ev && ev.target;
    var el = target;
    var actionEl = null;
    while (el && el !== ui.root && el.nodeType === 1) {
      if (el.getAttribute && el.getAttribute('data-act')) { actionEl = el; break; }
      el = el.parentNode;
    }
    read = true;
    if (!actionEl) return;

    var act = actionEl.getAttribute('data-act');
    var idx = parseInt(actionEl.getAttribute('data-idx'), 10);

    if (act === 'close') { if (ev.preventDefault) ev.preventDefault(); close(); return; }
    if (act === 'copy') { copyOne(items[idx]); return; }
    if (act === 'copyall') { copyAllPaths(); return; }
    if (act === 'reveal') { revealFolder(); return; }
    if (act === 'retry') { pauseTimer(); retryOne(items[idx]); return; }
    if (act === 'retryall') { pauseTimer(); retryAllFailed(); return; }
  }

  /* ---------------- 对外 API ---------------- */

  function configure(next) {
    next = next || {};
    ['openFolder', 'copyText', 'retry', 'toast'].forEach(function (key) {
      if (typeof next[key] === 'function') provider[key] = next[key];
      else if (key in next && next[key] === null) provider[key] = null;
    });
    if (next.autoHideMs != null) {
      var ms = Number(next.autoHideMs);
      if (isFinite(ms) && ms >= 0) { autoHideMs = ms; remaining = ms; }
    }
    if (ui && open) render();          // 注入后按钮能立刻出现
    return api;
  }

  function show(options) {
    options = options || {};
    var incoming = options.items;
    if (!Array.isArray(incoming)) incoming = incoming ? [incoming] : [];

    var wasOpen = open;
    if (wasOpen && !read) merged += items.length;   // 上一张没被看过，计数并进来
    if (!wasOpen) merged = 0;
    read = false;
    // 鼠标本来就在卡片上时不重置 hovering，新内容也不该在光标下自己消失

    items = incoming.map(function (raw) {
      var it = normalize(raw);
      it.ref = raw;
      return it;
    });
    sessionTitle = options.title ? String(options.title) : '';

    build();
    open = true;
    ui.root.style.display = 'flex';
    ui.root.className = 'ds-xc';
    render();
    if (typeof ui.root.offsetHeight === 'number') { void ui.root.offsetHeight; }
    ui.root.className = 'ds-xc on';

    remaining = autoHideMs;
    if (!hovering) armTimer(autoHideMs);
    return api;
  }

  function update(entry) {
    if (!entry || !open) return false;
    var path = entry.path ? String(entry.path) : '';
    var name = entry.name ? String(entry.name) : (path ? baseName(path) : '');
    var found = -1;
    for (var i = 0; i < items.length; i++) {
      if (path && items[i].path === path) { found = i; break; }
      if (!path && name && items[i].name === name) { found = i; break; }
    }

    if (found < 0) {
      if (!name && !path) return false;
      var fresh = normalize(entry);
      fresh.ref = entry;
      items.push(fresh);
    } else {
      var it = items[found];
      if (entry.name != null) it.name = String(entry.name);
      if (entry.size != null) it.size = entry.size;
      if (entry.path != null) it.path = String(entry.path);
      if (entry.error != null) it.error = String(entry.error);
      if (entry.ok != null) { it.ok = !!entry.ok; it.pending = false; }
      if (entry.pending != null) it.pending = !!entry.pending;
      it.ref = entry;
    }
    render();
    return true;
  }

  function close() {
    if (!open) return api;             // 幂等
    open = false;
    hovering = false;
    read = true;
    clearTimer();
    if (ui) {
      ui.root.className = 'ds-xc';
      ui.root.style.display = 'none';
    }
    items = [];
    sessionTitle = '';
    merged = 0;
    return api;
  }

  function isOpen() { return open; }

  var api = {
    configure: configure,
    show: show,
    update: update,
    close: close,
    isOpen: isOpen,
    version: '1.0.0'
  };

  /* 仅供测试与排查，不参与界面 */
  api._internals = {
    formatSize: formatSize,
    middleEllipsis: middleEllipsis,
    textWidth: textWidth,
    dirName: dirName,
    baseName: baseName,
    AUTO_HIDE_MS: AUTOHIDE_MS
  };
  api._state = function () {
    return {
      open: open,
      read: read,
      merged: merged,
      title: sessionTitle,
      items: items.map(function (it) {
        return { name: it.name, size: it.size, path: it.path, ok: it.ok, error: it.error, pending: it.pending };
      })
    };
  };

  window.ExportCard = api;
  /* Node 自测可直接 require 到同一个对象；浏览器里这一段不执行 */
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
