/* ============================================================
   command-palette.js — Ctrl+K 命令面板（独立文件，直接引入即可）
   ------------------------------------------------------------
   用法：放在 app.js 之后
       <script src="command-palette.js"></script>

   行为：
     Ctrl / Cmd + K   打开 / 关闭
     输入             中文子串，或拼音首字母（如 be → 布尔）
     ↑ ↓ / Tab        选择
     Enter            执行（等同点击该控件）
     Esc              关闭
     空格             仅当面板打开且搜索框为空时：重复上一条命令

   命令来源是现有 DOM（工具栏按钮、chips、面板折叠头、形体库/特征库），
   不读取 app.js 内部变量，因此不会和 app.js 的改动打架。
   ============================================================ */
(function () {
  'use strict';
  if (window.CommandPalette) return;   // 防止重复引入

  /* ---------- 常用字拼音首字母表（只覆盖界面命令用字） ---------- */
  var PY = {"一":"y","三":"s","上":"s","下":"x","两":"l","个":"g","中":"z","主":"z","之":"z","些":"x","交":"j","从":"c","令":"l","件":"j","伸":"s","体":"t","例":"l","侧":"c","保":"b","修":"x","俯":"f","倒":"d","偏":"p","像":"x","入":"r","六":"l","关":"g","出":"c","分":"f","切":"q","列":"l","删":"s","别":"b","制":"z","剖":"p","剪":"j","割":"g","加":"j","动":"d","助":"z","匹":"p","半":"b","原":"y","参":"c","变":"b","口":"k","可":"k","台":"t","后":"h","向":"x","命":"m","器":"q","四":"s","图":"t","圆":"y","在":"z","块":"k","垂":"c","型":"x","填":"t","复":"f","多":"d","头":"t","孔":"k","存":"c","安":"a","寸":"c","导":"d","尔":"e","尺":"c","局":"j","展":"z","工":"g","左":"z","差":"c","布":"b","带":"d","帮":"b","平":"p","并":"b","库":"k","应":"y","延":"y","建":"j","开":"k","强":"q","形":"x","征":"z","成":"c","所":"s","打":"d","扫":"s","择":"z","按":"a","挖":"w","换":"h","掉":"d","掠":"l","搜":"s","撤":"c","收":"s","改":"g","放":"f","数":"s","方":"f","旋":"x","智":"z","有":"y","束":"s","板":"b","查":"c","柱":"z","标":"b","栏":"l","样":"y","检":"j","棱":"l","楔":"x","槽":"c","模":"m","正":"z","步":"b","水":"s","沉":"c","没":"m","注":"z","测":"c","添":"t","清":"q","点":"d","照":"z","片":"p","物":"w","特":"t","球":"q","生":"s","用":"y","由":"y","的":"d","目":"m","直":"z","示":"s","移":"y","程":"c","空":"k","立":"l","筋":"j","算":"s","管":"g","素":"s","索":"s","约":"y","纸":"z","线":"x","续":"x","缩":"s","缺":"q","置":"z","能":"n","自":"z","草":"c","藏":"c","装":"z","要":"y","视":"s","览":"l","角":"j","记":"j","识":"s","负":"f","起":"q","跳":"t","转":"z","轴":"z","边":"b","过":"g","这":"z","选":"x","部":"b","配":"p","重":"c","量":"l","销":"x","锥":"z","键":"j","镜":"j","长":"c","闭":"b","阵":"z","阶":"j","除":"c","隐":"y","集":"j","面":"m","顶":"d","项":"x","预":"y","题":"t"};

  /* ---------- 命令来源 ---------- */
  var SOURCES = [
    { sel: '#taskCats button',            group: '建模任务' },
    { sel: '#barModel button',            group: '建模' },
    { sel: '#barViews button',            group: '三视图' },
    { sel: '#barFrom button',             group: '由视图建形' },
    { sel: '#barSketchOps button',        group: '草图运算' },
    { sel: '#chipsModel .chip',           group: '工具' },
    { sel: '#rightPanel .sec > h4',       group: '面板', hint: '展开/收起' },
    { sel: '#rightPanel .sec button',     group: '面板操作' },
    { sel: '#shapeLib .shape',            group: '形体库' },
    { sel: '#featureLib .shape',          group: '工程特征' }
  ];

  var MAX_ROWS = 12;

  /* ---------- 文本与可见性 ---------- */
  function textOf(el) {
    var t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    t = t.replace(/^[\d\s.、]+/, '');        // h4 前面的序号
    t = t.replace(/\s+\d+$/, '');            // “物体 0” 末尾的实时计数
    return t;
  }

  function labelOf(el) {
    var t = textOf(el);
    // ↶ ↷ 这类纯符号按钮用 title / aria-label 兜底
    var meaningful = /[\u4e00-\u9fffA-Za-z0-9]/.test(t.replace(/[↶↷★·—–\-+]/g, ''));
    if (!meaningful) {
      t = el.getAttribute('title') || el.getAttribute('aria-label') || t;
    }
    return t.replace(/\s+/g, ' ').trim();
  }

  /* 返回 { visible, collapsedSec }：
     页签里 display:none 的整块工具栏 → 不列；
     右面板折叠起来的 section → 仍然列出，执行前自动展开。 */
  function visibility(el) {
    if (!el.isConnected) return false;
    var node = el;
    while (node && node.nodeType === 1) {
      var cs = window.getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
      node = node.parentElement;
    }
    var r = el.getBoundingClientRect();
    return el.getClientRects().length > 0 && r.width >= 1 && r.height >= 1;
  }

  /* 首字母串：汉字查表，字母数字原样保留 */
  function initialsOf(text) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (/[\u4e00-\u9fff]/.test(ch)) out += (PY[ch] || '');
      else if (/[A-Za-z0-9]/.test(ch)) out += ch.toLowerCase();
    }
    return out;
  }

  /* ---------- 扫描 DOM ---------- */
  var commands = [];

  function build() {
    var out = [];
    var seenEl = new Set();
    var seenKey = new Set();

    // 折叠的 section 先临时展开再扫描，扫完立刻还原：
    // 这样既能列出折叠区里的命令，又不会把「自己就 display:none」的弹层算进来。
    var folded = [];
    var foldNodes = document.querySelectorAll('#rightPanel .sec.collapsed');
    Array.prototype.forEach.call(foldNodes, function (sec) {
      sec.classList.remove('collapsed');
      folded.push(sec);
    });
    /* 非当前分类是 display:none，扫描时临时打开，列完还原。执行时再切到对应分类。 */
    var parked = [];
    Array.prototype.forEach.call(document.querySelectorAll('#rightPanel .sec[data-cat]'), function (sec) {
      if (sec.style.display === 'none') {
        parked.push(sec);
        sec.style.display = 'block';
      }
    });
    if (folded.length) { void document.body.offsetHeight; }

    try {
      SOURCES.forEach(function (src) {
        var nodes = [];
        try { nodes = document.querySelectorAll(src.sel); } catch (e) { return; }
        Array.prototype.forEach.call(nodes, function (el) {
          if (seenEl.has(el)) return;
          seenEl.add(el);
          if (el.disabled) return;
          if (!visibility(el)) return;
          var label = labelOf(el);
          if (!label) return;
          var key = src.group + '|' + label;
          if (seenKey.has(key)) return;          // 同名同组只留一个
          seenKey.add(key);
          var sec = null;
          if (el.tagName !== 'H4') {
            for (var k = 0; k < folded.length; k++) {
              if (folded[k].contains(el)) { sec = folded[k]; break; }
            }
          }
          out.push({
            el: el,
            label: label,
            group: src.group,
            hint: src.hint || '',
            ini: initialsOf(label),
            collapsedSec: sec,
            order: out.length
          });
        });
      });
    } finally {
      folded.forEach(function (sec) { sec.classList.add('collapsed'); });
      parked.forEach(function (sec) { sec.style.display = 'none'; });
    }

    commands = out;
    return out;
  }

  /* ---------- 搜索 ---------- */
  function scoreOf(cmd, q) {
    if (!q) return 1;
    var label = cmd.label.toLowerCase();
    var ini = cmd.ini;
    var terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    var total = 0;
    for (var i = 0; i < terms.length; i++) {
      var t = terms[i];
      var best = 0;
      if (label === t) best = 140;
      else if (label.indexOf(t) === 0) best = 110;
      else if (label.indexOf(t) > 0) best = 80;
      if (!best && ini) {
        if (ini === t) best = 100;
        else if (ini.indexOf(t) === 0) best = 70;
        else if (ini.indexOf(t) > 0) best = 40;
      }
      if (!best) return 0;
      total += best;
    }
    return total - Math.min(20, cmd.label.length * 0.15);
  }

  function filter(q) {
    if (!q) return commands.slice();
    var scored = [];
    for (var i = 0; i < commands.length; i++) {
      var s = scoreOf(commands[i], q);
      if (s > 0) scored.push({ cmd: commands[i], s: s });
    }
    scored.sort(function (a, b) { return b.s - a.s || a.cmd.order - b.cmd.order; });
    return scored.map(function (x) { return x.cmd; });
  }

  /* ---------- 浮层 ---------- */
  var overlay = null, dialog = null, input = null, listEl = null, countEl = null;
  var items = [];        // 当前展示的命令
  var active = 0;
  var last = null;       // 上一条执行的命令
  var openState = false;

  function injectStyle() {
    if (document.getElementById('cpStyle')) return;
    var css = [
      '#cpOverlay{position:fixed;inset:0;z-index:95;display:flex;align-items:flex-start;justify-content:center;',
      'padding-top:12vh;background:rgba(20,18,14,.18);',
      'font-family:var(--font,"Noto Sans SC","Microsoft YaHei UI",system-ui,sans-serif)}',
      '#cpOverlay[hidden]{display:none}',
      '#cpDialog{width:480px;max-width:92vw;max-height:70vh;display:flex;flex-direction:column;overflow:hidden;',
      'background:var(--panel,#FAF8F3);border:1px solid var(--line-2,rgba(26,25,23,.16));border-radius:var(--r-pop,14px);',
      'box-shadow:var(--sh-3,0 16px 40px rgba(20,18,14,.12))}',
      '#cpHead{display:flex;align-items:center;gap:var(--sp-2,8px);padding:var(--sp-3,12px);border-bottom:1px solid var(--line,rgba(26,25,23,.08))}',
      '#cpHead svg{flex:0 0 auto;color:var(--ink-3,#6E685C)}',
      '#cpInput{flex:1;min-width:0;border:0!important;outline:0;background:transparent;box-shadow:none!important;',
      'padding:var(--sp-1,4px) 0!important;font:inherit;font-size:var(--fs-title,16px);color:var(--ink,#1A1917)}',
      '#cpInput::placeholder{color:var(--ink-3,#6E685C)}',
      '#cpEsc{flex:0 0 auto;font-size:var(--fs-aux,11px);color:var(--ink-3,#6E685C);border:1px solid var(--line-2,rgba(26,25,23,.16));',
      'border-bottom-width:2px;border-radius:var(--r-ctrl,8px);padding:0 var(--sp-2,8px);height:20px;line-height:18px;font-family:var(--mono,ui-monospace,monospace)}',
      '#cpList{overflow:auto;padding:var(--sp-2,8px);flex:1 1 auto}',
      '.cpRow{display:flex;align-items:center;gap:var(--sp-2,8px);padding:var(--sp-2,8px) var(--sp-3,12px);border-radius:var(--r-ctrl,8px);cursor:pointer;',
      'font-size:var(--fs-body,13px);color:var(--ink,#1A1917);user-select:none}',
      '.cpRow .cpLabel{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.cpRow .cpHint{flex:0 0 auto;font-size:var(--fs-aux,11px);color:var(--ink-3,#6E685C)}',
      '.cpRow .cpGrp{flex:0 0 auto;font-size:var(--fs-aux,11px);color:var(--ink-3,#6E685C);border:1px solid var(--line,rgba(26,25,23,.08));',
      'border-radius:var(--r-ctrl,8px);padding:0 var(--sp-2,8px);line-height:1.8}',
      '.cpRow.on{background:var(--sel-bg,#E4ECF8);box-shadow:inset 2px 0 0 var(--accent,#1D4F91)}',
      '.cpRow mark{background:transparent;color:var(--accent,#1D4F91);font-weight:500}',
      '.cpEmpty{padding:var(--sp-6,24px) var(--sp-3,12px);text-align:center;color:var(--ink-3,#6E685C);font-size:var(--fs-ctrl,12px)}',
      '#cpFoot{display:flex;align-items:center;gap:var(--sp-3,12px);padding:var(--sp-2,8px) var(--sp-3,12px);border-top:1px solid var(--line,rgba(26,25,23,.08));',
      'font-size:var(--fs-aux,11px);color:var(--ink-3,#6E685C)}',
      '#cpFoot kbd{margin-right:2px;min-width:18px;height:18px;line-height:16px;padding:0 4px;font-size:10px}',
      '#cpFoot .cpSp{flex:1 1 auto}'
    ].join('');
    var st = document.createElement('style');
    st.id = 'cpStyle';
    st.textContent = css;
    document.head.appendChild(st);
  }

  function buildDom() {
    if (overlay) return;
    injectStyle();
    overlay = document.createElement('div');
    overlay.id = 'cpOverlay';
    overlay.hidden = true;

    dialog = document.createElement('div');
    dialog.id = 'cpDialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', '命令面板');

    var head = document.createElement('div');
    head.id = 'cpHead';
    head.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>';

    input = document.createElement('input');
    input.id = 'cpInput';
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = '搜索命令（中文或拼音首字母，如 be → 布尔）';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'cpList');

    var esc = document.createElement('span');
    esc.id = 'cpEsc';
    esc.textContent = 'Esc';

    head.appendChild(input);
    head.appendChild(esc);

    listEl = document.createElement('div');
    listEl.id = 'cpList';
    listEl.setAttribute('role', 'listbox');

    var foot = document.createElement('div');
    foot.id = 'cpFoot';
    foot.innerHTML = '<span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>↵</kbd> 执行</span><span><kbd>空格</kbd> 重复上次</span>' +
      '<span class="cpSp"></span><span id="cpCount"></span>';
    countEl = foot.querySelector('#cpCount');

    dialog.appendChild(head);
    dialog.appendChild(listEl);
    dialog.appendChild(foot);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    // 点遮罩关闭；点对话框内部不关
    overlay.addEventListener('mousedown', function (e) {
      if (e.target === overlay) close();
    });
    input.addEventListener('input', function () { render(); });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* 把命中的子串标出来（只在中文/字母直接命中时标） */
  function markMatch(label, q) {
    var safe = escapeHtml(label);
    if (!q) return safe;
    var t = q.toLowerCase().split(/\s+/).filter(Boolean)[0] || '';
    if (!t || !/^[\u4e00-\u9fffa-z0-9]+$/i.test(t)) return safe;
    var idx = label.toLowerCase().indexOf(t);
    if (idx < 0) return safe;
    return escapeHtml(label.slice(0, idx)) + '<mark>' +
      escapeHtml(label.slice(idx, idx + t.length)) + '</mark>' +
      escapeHtml(label.slice(idx + t.length));
  }

  function render() {
    if (!listEl) return;
    var q = input.value.trim();
    var all = filter(q);
    items = all.slice(0, MAX_ROWS);             // 最多 12 条，超出继续输入收窄
    if (active >= items.length) active = 0;

    var html = '';
    for (var i = 0; i < items.length; i++) {
      var c = items[i];
      html += '<div class="cpRow' + (i === active ? ' on' : '') + '" data-i="' + i + '" role="option" ' +
        'aria-selected="' + (i === active ? 'true' : 'false') + '" id="cpOpt' + i + '">' +
        '<span class="cpLabel">' + markMatch(c.label, q) + '</span>' +
        (c.hint ? '<span class="cpHint">' + escapeHtml(c.hint) + '</span>' : '') +
        (c.group ? '<span class="cpGrp">' + escapeHtml(c.group) + '</span>' : '') +
        '</div>';
    }
    if (!items.length) html = '<div class="cpEmpty">没有匹配的命令</div>';
    listEl.innerHTML = html;

    if (countEl) {
      countEl.textContent = q ? (items.length + ' / ' + all.length + ' 条') : (commands.length + ' 条命令');
    }
    if (items[active]) {
      input.setAttribute('aria-activedescendant', 'cpOpt' + active);
      var row = listEl.querySelector('.cpRow[data-i="' + active + '"]');
      if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function open() {
    if (openState) return;
    buildDom();
    build();
    overlay.hidden = false;
    openState = true;
    active = 0;
    input.value = '';
    render();
    setTimeout(function () { try { input.focus(); } catch (e) {} }, 0);
  }

  function close() {
    if (!openState) return;
    openState = false;
    if (overlay) overlay.hidden = true;
    if (input) input.value = '';
  }

  function toggle() { openState ? close() : open(); }

  function move(delta) {
    if (!items.length) return;
    active = (active + delta + items.length) % items.length;
    render();
  }

  function run(cmd) {
    if (!cmd) return;
    last = cmd;
    close();
    setTimeout(function () {
      try {
        var sec = cmd.el.closest ? cmd.el.closest('.sec') : null;
        var wasHidden = !!(sec && sec.style.display === 'none');
        var wasCollapsed = !!(sec && sec.classList.contains('collapsed'));
        if (window.__dsRevealEl) window.__dsRevealEl(cmd.el);
        if (cmd.el.tagName === 'H4' && (wasHidden || wasCollapsed)) return;
        if (cmd.collapsedSec && cmd.collapsedSec.classList.contains('collapsed')) {
          var h = cmd.collapsedSec.querySelector('h4');
          if (h) h.click();
        }
        cmd.el.click();
      } catch (e) {
        if (window.console) console.error('[命令面板] 执行失败：', e);
      }
    }, 0);
  }

  function runActive() {
    if (items[active]) run(items[active]);
  }

  /* ---------- 键盘 ---------- */
  function onKey(e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      e.stopPropagation();
      toggle();
      return;
    }
    if (!openState) return;
    if (e.isComposing) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault(); e.stopPropagation(); move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault(); e.stopPropagation(); move(-1);
    } else if (e.key === 'Tab') {
      e.preventDefault(); e.stopPropagation(); move(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation(); runActive();
    } else if (e.key === ' ' || e.code === 'Space') {
      if (input && input.value === '') {
        e.preventDefault(); e.stopPropagation();
        if (last) run(last);
      }
    }
  }

  /* ---------- 鼠标 ---------- */
  function onClick(e) {
    var row = e.target.closest ? e.target.closest('.cpRow') : null;
    if (!row) return;
    var i = parseInt(row.getAttribute('data-i'), 10);
    if (isFinite(i) && items[i]) run(items[i]);
  }
  function onMove(e) {
    var row = e.target.closest ? e.target.closest('.cpRow') : null;
    if (!row) return;
    var i = parseInt(row.getAttribute('data-i'), 10);
    if (isFinite(i) && i !== active) { active = i; render(); }
  }

  function bind() {
    document.addEventListener('keydown', onKey, true);
    buildDom();
    listEl.addEventListener('click', onClick);
    listEl.addEventListener('mousemove', onMove);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }

  window.CommandPalette = {
    open: open,
    close: close,
    toggle: toggle,
    isOpen: function () { return openState; },
    refresh: build,
    getCommands: function () { return commands.slice(); },
    getLast: function () { return last; },
    runLabel: function (label) {           // 供自测/自动化用
      var hit = null;
      for (var i = 0; i < commands.length; i++) if (commands[i].label === label) { hit = commands[i]; break; }
      if (hit) run(hit);
      return !!hit;
    }
  };
})();
