// 整合脚本：应用小剪的纯 CSS unified diff + 小文的文案替换表（带出现次数校验）。
// 用法: node integrate.js
const fs = require('fs');
const path = require('path');
const WEB = path.join(__dirname, '..', 'app', 'web');

function applyDiff(filePath, diffPath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  const diff = fs.readFileSync(diffPath, 'utf8').split(/\r?\n/);
  const hunks = [];
  let cur = null;
  for (const ln of diff) {
    if (ln.startsWith('@@')) {
      const m = ln.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      cur = { oldStart: +m[1], oldCount: m[2] === undefined ? 1 : +m[2], old: [], neu: [], oldSeen: 0 };
      hunks.push(cur);
    } else if (cur) {
      if (ln.startsWith('+')) { cur.neu.push(ln.slice(1)); }
      else if (cur.oldSeen < cur.oldCount) {
        if (ln.startsWith('-')) { cur.old.push(ln.slice(1)); cur.oldSeen++; }
        else if (ln.startsWith(' ')) { cur.old.push(ln.slice(1)); cur.neu.push(ln.slice(1)); cur.oldSeen++; }
        else if (ln === '') { cur.old.push(''); cur.neu.push(''); cur.oldSeen++; }
      }
    }
  }
  let offset = 0;
  for (const h of hunks) {
    const want = h.old;
    let idx = -1;
    const guess = h.oldStart - 1 + offset;
    for (let d = 0; d < lines.length && idx < 0; d++) {
      const cands = d === 0 ? [guess] : [guess - d, guess + d];
      for (const s of cands) {
        if (s < 0 || s + want.length > lines.length) continue;
        let ok = true;
        for (let i = 0; i < want.length; i++) if (lines[s + i] !== want[i]) { ok = false; break; }
        if (ok) { idx = s; break; }
      }
    }
    if (idx < 0) throw new Error('hunk @' + h.oldStart + ' not found: ' + JSON.stringify(want.slice(0, 2)));
    lines.splice(idx, want.length, ...h.neu);
    offset += h.neu.length - want.length;
  }
  fs.writeFileSync(filePath, lines.join(eol));
  return hunks.length;
}

function replace(filePath, pairs) {
  let src = fs.readFileSync(filePath, 'utf8');
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const report = [];
  for (let [oldS, newS, expect] of pairs) {
    oldS = oldS.split('\n').join(eol);
    newS = newS.split('\n').join(eol);
    const n = src.split(oldS).length - 1;
    if (n !== expect) throw new Error(path.basename(filePath) + ' count mismatch (' + n + ' != ' + expect + '): ' + JSON.stringify(oldS.slice(0, 60)));
    src = src.split(oldS).join(newS);
    report.push(expect + 'x ' + JSON.stringify(oldS.slice(0, 40)));
  }
  fs.writeFileSync(filePath, src);
  return report;
}

const nH = applyDiff(path.join(WEB, 'index.html'), path.join(__dirname, 'DrawingStudio-style-polish.patch'));
console.log('CSS hunks applied:', nH);

const htmlPairs = [
  ['.row .u{font-size:11px;color:var(--ink-3);width:20px}', '.row .u{font-size:11px;color:var(--ink-3);width:auto;min-width:18px;white-space:nowrap;flex:0 0 auto}', 1],
  ['          <input type="number" id="sx" step="1"><span class="u">长</span>\n          <input type="number" id="sy" step="1"><span class="u">高</span>\n          <input type="number" id="sz" step="1"><span class="u">宽</span>',
   '          <input type="number" id="sx" step="1" title="长（X 轴）"><span class="u">长 X</span>\n          <input type="number" id="sz" step="1" title="宽（Z 轴）"><span class="u">宽 Z</span>\n          <input type="number" id="sy" step="1" title="高（Y 轴）"><span class="u">高 Y</span>', 1],
  ['aria-label="目标尺寸 X 毫米" placeholder="X mm"', 'aria-label="目标尺寸 长（X 轴）毫米" placeholder="长 X mm"', 1],
  ['aria-label="目标尺寸 Y 毫米" placeholder="Y mm"', 'aria-label="目标尺寸 高（Y 轴）毫米" placeholder="高 Y mm"', 1],
  ['aria-label="目标尺寸 Z 毫米" placeholder="Z mm"', 'aria-label="目标尺寸 宽（Z 轴）毫米" placeholder="宽 Z mm"', 1],
  ['>应用剖切（生成两件）</button>', '>生成剖切体（生成两件，原件移除，可撤销）</button>', 1],
  ['<button class="btn" id="howBtn">怎么用</button>', '<button class="btn" id="howBtn">帮助</button>', 1],
  ['<div class="row" style="margin-top:8px"><label>目标尺寸</label>', '<div class="row" style="margin-top:8px" title="长 X / 宽 Z / 高 Y，单位 mm"><label>目标尺寸</label>', 1],
];
const jsPairs = [
  ["if (!rec) { toast('先选一个模型'); return; }", "if (!rec) { toast('先选中一个物体'); return; }", 2],
  ["if(!o){toast('先选择一个模型');return;}", "if(!o){toast('先选中一个物体');return;}", 1],
  ['请填写 X、Y、Z 三个目标尺寸，或全部留空只查看', '请填写 长 X、宽 Z、高 Y 三个目标尺寸，或全部留空只查看', 1],
  ['目标尺寸已应用 · ${fmt(vals[0])}×${fmt(vals[1])}×${fmt(vals[2])} mm', '目标尺寸已应用 · 长 ${fmt(vals[0])} × 宽 ${fmt(vals[2])} × 高 ${fmt(vals[1])} mm', 1],
  ["throw new Error('缺少实体数据')", "throw new Error('没有实体（可能只是导入的空壳网格），先到右侧「模型修复」检查一下')", 1],
  ["toast('请选择两个不同的物体')", "toast('目标和工具不能是同一个物体')", 1],
  ["toast('布尔失败：' + err.message)", "toast('布尔无法执行：' + err.message)", 1],
  ["toast('运算结果为空')", "toast('这次运算没有产生实体：两个物体可能没有重叠')", 1],
  ["toast('先选一个目标物体')", "toast('先选中一个物体')", 4],
  ['先选一个物体', '先选中一个物体', 4],
  ["toast('先选一个作用对象')", "toast('先选中一个物体')", 1],
  ["toast('先选一个对象')", "toast('先选中一个物体')", 2],
  ['toast(`剖切完成 · 生成两件 · ${triCount} 面 · ${msText(performance.now() - t0)}`);', 'toast(`剖切体已生成 · 原件已移除，Ctrl+Z 可撤销 · ${triCount} 面`);', 1],
  ["toast('拖动旋转 · 滚轮缩放 · 点选物体 · 形体库添加 · 布尔做差集/并集/交集');", "toast('拖动旋转视角 · 滚轮缩放 · 点击选中物体 · 右侧「形体库」加形体 · 「布尔」做并/差/交 · 按 F1 看全部快捷键');", 1],
  ['面 · ${fmt(size.x)}×${fmt(size.z)}×${fmt(size.y)} mm · 单位', '面 · 长 ${fmt(size.x)} × 宽 ${fmt(size.z)} × 高 ${fmt(size.y)} mm · 单位', 1],
  [': ${fmt(size.x)}×${fmt(size.z)}×${fmt(size.y)} mm · ', ': 长 ${fmt(size.x)} × 宽 ${fmt(size.z)} × 高 ${fmt(size.y)} mm · ', 1],
];
console.log('index.html replacements:', replace(path.join(WEB, 'index.html'), htmlPairs).length);
console.log('app.js replacements:', replace(path.join(WEB, 'app.js'), jsPairs).length);
console.log('INTEGRATE-OK');
