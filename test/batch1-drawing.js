/* batch-1：图纸参数、左右耳、开口槽宽、侧孔轴向、DXF 左视与标注。 */
'use strict';

const assert = require('assert');
const DP = require('../src/web/drawing-params.js');
const NS = require('../src/web/note-smart.js');
const DXF = require('../src/web/dxf-import.js');

function rect(x0, y0, x1, y1) {
  const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  let s = '';
  for (let i = 0; i < 4; i++) {
    const a = pts[i], b = pts[(i + 1) % 4];
    s += '0\nLINE\n8\nOUTLINE\n10\n' + a[0] + '\n20\n' + a[1]
      + '\n11\n' + b[0] + '\n21\n' + b[1] + '\n';
  }
  return s;
}

function loopBox(loops) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  loops.forEach(l => l.forEach(p => {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
    minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
  }));
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
}

const d = DP.defaultsFor('bracket');
assert.strictEqual(d.keywayWidth, 0, '键槽宽默认 0');
assert.strictEqual(d.keywayDepth, 0, '键槽深默认 0');
assert.strictEqual(d.slotWidth, 0, '开口槽宽默认 0');
assert.strictEqual(d.earRadius, 15);
assert.strictEqual(d.earRadiusRight, 0);

const built = DP.build('bracket', Object.assign({ sideHoleAxis: 'z' }, d));
assert.strictEqual(built.ok, true, JSON.stringify(built.errors));
assert.ok(!built.features.some(f => f.type === 'keyway'), '默认不生成键槽');
assert.ok(!built.features.some(f => f.type === 'step'), '默认不生成开口槽');
const ears = built.features.filter(f => /^(左耳|右耳)/.test(f.note));
assert.strictEqual(ears.length, 2, '左右耳都要建出来');
assert.ok(ears.every(f => f.params.dia === 30), '右耳 0 时跟左耳 R15');
assert.ok(ears[0].params.pos[2] < 0 && ears[1].params.pos[2] > 0, '耳在孔距两侧');

const sides = built.features.filter(f => /侧面通孔/.test(f.note));
assert.strictEqual(sides.length, 2);
assert.ok(sides.every(f => f.params.axis === 'z' && f.params.relative === false), '侧孔沿 Z 水平');
assert.ok(sides.every(f => f.params.pos[0] === 0 && Math.abs(f.params.pos[2]) > 0));
assert.strictEqual(built.meta.holes, 5);
assert.ok(built.meta.envelope.z > d.baseDia, '耳部应把宽度撑出底座直径');
assert.strictEqual(built.features.filter(f => f.type === 'hole').length, built.meta.holes);

const slotted = DP.build('bracket', Object.assign({}, d, { slotWidth: 16, sideHoleAxis: 'x' }));
assert.strictEqual(slotted.ok, true, JSON.stringify(slotted.errors));
const slot = slotted.features.find(f => f.type === 'step');
assert.ok(slot, 'slotWidth>0 才有开口槽');
assert.strictEqual(slot.params.width, 16, '开口宽度由 slotWidth 决定');
const sideX = slotted.features.filter(f => /侧面通孔/.test(f.note));
assert.ok(sideX.every(f => f.params.axis === 'x' && Math.abs(f.params.pos[0]) > 0 && f.params.pos[2] === 0));

const twoR = DP.build('bracket', Object.assign({}, d, { earRadius: 15, earRadiusRight: 16 }));
const earD = twoR.features.filter(f => /^(左耳|右耳)/.test(f.note)).map(f => f.params.dia).sort((a, b) => a - b);
assert.deepStrictEqual(earD, [30, 32]);

const noEar = DP.build('bracket', Object.assign({}, d, { earRadius: 0 }));
assert.ok(!noEar.features.some(f => /^(左耳|右耳)/.test(f.note)), '耳半径 0 不建耳');

const halfKey = DP.build('bracket', Object.assign({}, d, { keywayWidth: 8, keywayDepth: 0 }));
assert.strictEqual(halfKey.ok, false);

Object.keys(DP.TEMPLATES).forEach(id => {
  const tpl = DP.TEMPLATES[id];
  const seen = [];
  DP.groupsFor(id).forEach(g => g.keys.forEach(k => seen.push(k)));
  assert.deepStrictEqual(seen.slice().sort(), tpl.keys.slice().sort(), id + ' 分组要盖住全部参数');
});

const notes = NS.analyze('R15 R16', DP.SPECS);
const er = notes.assignments.find(a => a.key === 'earRadius');
const err = notes.assignments.find(a => a.key === 'earRadiusRight');
assert.ok(er && er.value === 15);
assert.ok(err && err.value === 16, '两个圆角要分成左右耳');
const sug = DP.suggestParams(DP.parseDrawingNotes('R15 R16'), 'bracket');
assert.strictEqual(sug.earRadius, 15);
assert.strictEqual(sug.earRadiusRight, 16);

const W = 297, H = 210, margin = 10, footer = 58;
const cellW = (W - margin * 2) / 2, cellH = (H - margin * 2 - footer) / 2;
const C = {
  front: [margin + cellW / 2, H - margin - cellH / 2],
  side: [margin + cellW * 1.5, H - margin - cellH / 2],
  top: [margin + cellW / 2, H - margin - cellH * 1.5]
};
const fcx = C.front[0], fcy = C.front[1];
const front = rect(fcx - 30, fcy - 25, fcx + 30, fcy + 25);
const side = rect(C.side[0] - 20, fcy - 25, C.side[0] + 20, fcy - 25 + 30);
const top = rect(fcx - 30, C.top[1] - 20, fcx + 30, C.top[1] + 20);
const circle = '0\nCIRCLE\n8\nOUTLINE\n10\n' + fcx + '\n20\n' + fcy + '\n40\n8\n';
const dim = '0\nDIMENSION\n8\nDIM\n1\nø52\n10\n12\n20\n12\n42\n52\n';
const dxf = '0\nSECTION\n2\nENTITIES\n' + front + side + top + circle + dim + '0\nENDSEC\n0\nEOF\n';
const parsed = DXF.parse(dxf);
assert.ok(parsed.views.left && parsed.views.left.length, '侧视图必须进 left，不能丢在 side');
assert.ok(!parsed.views.side, '不要再输出 side 键');
assert.ok(parsed.views.front && parsed.views.front.length >= 2);
assert.ok(parsed.views.top && parsed.views.top.length);
const fb = loopBox(parsed.views.front.filter(l => loopBox([l]).w > 20));
const lb = loopBox(parsed.views.left);
const tb = loopBox(parsed.views.top);
assert.ok(Math.abs(fb.w - tb.w) < 0.05, '主视与俯视长对正，宽度应一致 ' + fb.w + ' vs ' + tb.w);
assert.ok(Math.abs(fb.maxY - lb.maxY) < 0.05, '主视与左视底边高平齐 ' + fb.maxY + ' vs ' + lb.maxY);
assert.ok(Math.abs(lb.h / fb.h - 0.6) < 0.02, '左视高度按共享原点，不应被单独撑满 ' + lb.h + '/' + fb.h);
const circ = parsed.views.front.map(l => loopBox([l])).find(b => b.w < 40 && Math.abs(b.w - b.h) < 0.05);
assert.ok(circ, '主视里应有圆');
assert.ok(Math.abs(circ.w - circ.h) < 0.05, '圆在草图坐标里仍是圆 ' + circ.w + ' ' + circ.h);
const dimHit = parsed.dimensions.find(d => d.type === 'DIMENSION');
assert.ok(dimHit && dimHit.value === 52 && /52/.test(dimHit.text), JSON.stringify(parsed.dimensions));

console.log('batch1 ok', {
  envelope: built.meta.envelope,
  holes: built.meta.holes,
  dxf: parsed.warnings
});
