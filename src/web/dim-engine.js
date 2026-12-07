/* dim-engine.js — 工程图尺寸标注引擎（纯函数，SVG / DXF 共用）
   坐标系：mm，Y 向上（与 CAD 一致）。输出 SVG 时统一翻成纸面 Y 向下。
   类型：linear（水平/垂直/对齐）、diameter（ø 引线）、radius（R 引线）、
        leader（自由引线）、chain（链式，展开成多段 linear）。
   依赖：无。浏览器挂 window.DimEngine，Node 走 module.exports。 */
(function (root) {
  'use strict';

  const DEFAULTS = {
    textHeight: 3.5,   // 字高（mm）
    arrowLength: 3,    // 箭头长
    arrowWidth: 1,     // 箭头宽（半宽 0.5）
    lineWidth: 0.25,   // 线宽
    textGap: 1,        // 文字与尺寸线间距
    overshoot: 2,      // 尺寸线越过尺寸界线
    extend: 2,         // 尺寸界线越过尺寸线
    shelf: 3,          // 引线水平小台长度
    lead: 12,          // 引线长度
    pad: 0.6,          // 文字外框留白（避让用）
    color: '#1d2923'
  };

  const num = v => (Number.isFinite(+v) ? +v : 0);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  let seq = 0;
  const uid = () => 'd' + (++seq);

  function fmt(v) {
    const n = +v;
    if (!Number.isFinite(n)) return '—';
    const r = Math.round(n * 100) / 100;
    return String(r);
  }

  function angleOf(dx, dy, fallback) {
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return fallback || 0;
    const a = Math.atan2(dy, dx);
    return a < 0 ? a + Math.PI * 2 : a;   // 统一到 0..2π，避免 -0 产生 -π
  }

  /* ---------- 创建 ---------- */
  function createDim(type, params) {
    const p = Object.assign({}, params || {});
    const base = { id: p.id || uid(), type, params: p };
    switch (type) {
      case 'linear':
        if (![p.x1, p.y1, p.x2, p.y2].every(Number.isFinite)) throw new Error('linear 需要 x1/y1/x2/y2');
        if (Math.hypot(p.x2 - p.x1, p.y2 - p.y1) < 1e-6) throw new Error('linear 两点重合');
        return Object.assign(base, {
          orient: ['horizontal', 'vertical', 'aligned'].includes(p.orient) ? p.orient : 'horizontal',
          offset: num(p.offset)
        });
      case 'diameter':
        if (!(p.d > 0)) throw new Error('diameter 需要正直径 d');
        return Object.assign(base, { cx: num(p.cx), cy: num(p.cy), d: num(p.d), angle: Number.isFinite(p.angle) ? p.angle : Math.PI / 4 });
      case 'radius':
        if (!(p.r > 0)) throw new Error('radius 需要正半径 r');
        return Object.assign(base, { cx: num(p.cx), cy: num(p.cy), r: num(p.r), angle: Number.isFinite(p.angle) ? p.angle : Math.PI / 4 });
      case 'leader':
        if (!p.text) throw new Error('leader 需要 text');
        return Object.assign(base, {
          x: num(p.x), y: num(p.y),
          angle: Number.isFinite(p.angle) ? p.angle : Math.PI / 4,
          length: p.length > 0 ? num(p.length) : DEFAULTS.lead
        });
      case 'chain':
        if (!Array.isArray(p.points) || p.points.length < 2) throw new Error('chain 至少两个点');
        return Object.assign(base, {
          points: p.points.map(pt => ({ x: num(pt.x), y: num(pt.y) })),
          orient: p.orient === 'vertical' ? 'vertical' : 'horizontal',
          offset: num(p.offset)
        });
      default:
        throw new Error('未知标注类型：' + type);
    }
  }

  /* ---------- 拆成基础标注 ---------- */
  function expand(dim) {
    if (dim.type !== 'chain') return [dim];
    const out = [];
    for (let i = 0; i < dim.points.length - 1; i++) {
      const a = dim.points[i], b = dim.points[i + 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
      if (dim.orient === 'vertical' && Math.abs(b.y - a.y) < 1e-6) continue;
      if (dim.orient === 'horizontal' && Math.abs(b.x - a.x) < 1e-6) continue;
      out.push(createDim('linear', {
        x1: a.x, y1: a.y, x2: b.x, y2: b.y,
        orient: dim.orient, offset: dim.offset, text: dim.params.text
      }));
    }
    return out;
  }

  /* ---------- 单个标注 → 图元 ---------- */
  function linearGeom(d, o) {
    const p = d.params;
    const x1 = p.x1, y1 = p.y1, x2 = p.x2, y2 = p.y2;
    const off = d.offset || 0;
    let ux = 1, uy = 0, nx = 0, ny = 1;
    let a, b;                      // 尺寸线两端
    if (d.orient === 'horizontal') {
      const ly = y1 + off;
      a = { x: x1, y: ly }; b = { x: x2, y: ly };
    } else if (d.orient === 'vertical') {
      const lx = x1 + off;
      a = { x: lx, y: y1 }; b = { x: lx, y: y2 };
      ux = 0; uy = 1; nx = -1; ny = 0;
    } else {
      const L = Math.hypot(x2 - x1, y2 - y1) || 1;
      ux = (x2 - x1) / L; uy = (y2 - y1) / L;
      nx = -uy; ny = ux;
      a = { x: x1 + nx * off, y: y1 + ny * off };
      b = { x: x2 + nx * off, y: y2 + ny * off };
    }
    const measure = d.orient === 'horizontal' ? Math.abs(x2 - x1)
      : d.orient === 'vertical' ? Math.abs(y2 - y1)
        : Math.hypot(x2 - x1, y2 - y1);

    const entities = { lines: [], arrows: [], texts: [] };
    // 尺寸界线：从测量点连到尺寸线外伸
    [[x1, y1, a], [x2, y2, b]].forEach(([x, y, end]) => {
      entities.lines.push({ x1: x, y1: y, x2: end.x, y2: end.y, kind: 'ext' });
    });
    // 尺寸线（两端外伸）
    entities.lines.push({
      x1: a.x - ux * o.overshoot, y1: a.y - uy * o.overshoot,
      x2: b.x + ux * o.overshoot, y2: b.y + uy * o.overshoot, kind: 'dim'
    });
    // 箭头：指向外侧（尺寸界线方向）
    entities.arrows.push({ x: a.x, y: a.y, angle: angleOf(-ux, -uy) });
    entities.arrows.push({ x: b.x, y: b.y, angle: angleOf(ux, uy) });
    // 文字：尺寸线上方居中（yDown 时纸面 Y 向下，「上方」是减）
    const up = o.yDown ? -1 : 1;
    const mx = (a.x + b.x) / 2 + nx * (o.textGap + o.textHeight / 2);
    const my = (a.y + b.y) / 2 + ny * (o.textGap + o.textHeight / 2) * up;
    entities.texts.push({
      x: mx, y: my, text: p.text != null ? String(p.text) : fmt(measure),
      size: o.textHeight, anchor: 'middle', rotate: d.orient === 'vertical' ? 90 : 0, owner: d.id
    });
    return entities;
  }

  function leaderGeom(d, o, isRadius) {
    const p = d.params;
    const cx = isRadius ? d.cx : d.cx;
    const cy = isRadius ? d.cy : d.cy;
    const r = isRadius ? d.r : d.d / 2;
    const ang = d.angle;
    const ux = Math.cos(ang), uy = Math.sin(ang);
    const edge = { x: cx + ux * r, y: cy + uy * r };
    const len = p.lead > 0 ? num(p.lead) : o.lead;
    const elbow = { x: edge.x + ux * len, y: edge.y + uy * len };
    const dir = ux >= 0 ? 1 : -1;
    const shelfEnd = { x: elbow.x + dir * o.shelf, y: elbow.y };
    const text = p.text != null ? String(p.text) : (isRadius ? 'R' + fmt(r) : 'ø' + fmt(r * 2));
    const entities = {
      lines: [
        { x1: edge.x, y1: edge.y, x2: elbow.x, y2: elbow.y, kind: 'lead' },
        { x1: elbow.x, y1: elbow.y, x2: shelfEnd.x, y2: shelfEnd.y, kind: 'shelf' }
      ],
      arrows: [{ x: edge.x, y: edge.y, angle: angleOf(-ux, -uy) }],
      texts: [{
        x: shelfEnd.x + dir * (o.textGap * 0.5), y: shelfEnd.y + o.textHeight / 2,
        text, size: o.textHeight, anchor: dir > 0 ? 'start' : 'end', rotate: 0, owner: d.id
      }]
    };
    return entities;
  }

  function freeLeaderGeom(d, o) {
    const p = d.params;
    const ux = Math.cos(d.angle), uy = Math.sin(d.angle);
    const tip = { x: d.x, y: d.y };
    const knee = { x: tip.x + ux * d.length, y: tip.y + uy * d.length };
    const dir = ux >= 0 ? 1 : -1;
    const shelfEnd = { x: knee.x + dir * o.shelf, y: knee.y };
    return {
      lines: [
        { x1: tip.x, y1: tip.y, x2: knee.x, y2: knee.y, kind: 'lead' },
        { x1: knee.x, y1: knee.y, x2: shelfEnd.x, y2: shelfEnd.y, kind: 'shelf' }
      ],
      arrows: [{ x: tip.x, y: tip.y, angle: angleOf(-ux, -uy) }],
      texts: [{
        x: shelfEnd.x + dir * (o.textGap * 0.5), y: shelfEnd.y + o.textHeight / 2,
        text: String(p.text), size: o.textHeight, anchor: dir > 0 ? 'start' : 'end', rotate: 0, owner: d.id
      }]
    };
  }

  function geomOf(d, o) {
    if (d.type === 'linear') return linearGeom(d, o);
    if (d.type === 'diameter') return leaderGeom(d, o, false);
    if (d.type === 'radius') return leaderGeom(d, o, true);
    if (d.type === 'leader') return freeLeaderGeom(d, o);
    throw new Error('无法布局：' + d.type);
  }

  /* ---------- 文字外框与避让 ---------- */
  function textBox(t, o) {
    const w = String(t.text).length * t.size * 0.62;
    const h = t.size;
    const ax = t.anchor === 'start' ? 0 : t.anchor === 'end' ? -w : -w / 2;
    return { x: t.x + ax - o.pad, y: t.y - h + o.pad, w: w + o.pad * 2, h: h + o.pad * 2 };
  }
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  function avoid(texts, lines, o) {
    const placed = [];
    texts.forEach(t => {
      let moved = false;
      for (let tries = 0; tries < 6; tries++) {
        const box = textBox(t, o);
        if (!placed.some(p => overlaps(box, p))) { placed.push(box); break; }
        t.y += o.textHeight + o.textGap;          // 先往上让
        moved = true;
      }
      if (moved) {
        // 文字上移后，把它的引线小台一起抬到新高度
        const shelf = lines.find(l => l.kind === 'shelf' && Math.abs(l.y2 - (t.y - o.textHeight / 2 - o.textGap)) < o.textHeight + o.textGap + 1e-6);
        if (shelf) {
          const dy = t.y - o.textHeight / 2 - shelf.y2;
          shelf.y1 += dy; shelf.y2 += dy;
          const lead = lines.find(l => l.kind === 'lead' && Math.abs(l.y2 - (shelf.y1 - dy)) < 1e-6);
          if (lead) lead.y2 += dy;
        }
      }
    });
  }

  /* ---------- 布局 ---------- */
  function layout(dims, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const out = [];
    (dims || []).forEach(d => {
      expand(d).forEach(one => {
        const g = geomOf(one, o);
        out.push({ id: one.id, type: one.type, origin: d.id, ...g });
      });
    });
    const allTexts = [];
    const allLines = [];
    out.forEach(g => { allTexts.push(...g.texts); allLines.push(...g.lines); });
    avoid(allTexts, allLines, o);
    return out;
  }

  /* ---------- SVG ---------- */
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const n2 = v => (Math.round(v * 1000) / 1000);

  function toSvg(dims, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const scale = Number.isFinite(o.scale) && o.scale > 0 ? o.scale : 1;
    const ox = num(o.ox), oy = num(o.oy);
    const flip = o.flipY !== false;                 // 默认 Y 向上 → 纸面 Y 向下
    const X = x => n2(ox + x * scale);
    const Y = y => n2(flip ? oy - y * scale : oy + y * scale);
    const lw = n2((o.lineWidth || DEFAULTS.lineWidth));
    const family = o.fontFamily || "'Microsoft YaHei',Segoe UI,sans-serif";
    const layouted = Array.isArray(dims) && dims[0] && dims[0].lines ? dims : layout(dims, o);
    const parts = ['<g class="dim-layer" fill="' + o.color + '" stroke="' + o.color + '" stroke-width="' + lw + '" stroke-linecap="round">'];
    layouted.forEach(g => {
      g.lines.forEach(l => {
        parts.push('<line x1="' + X(l.x1) + '" y1="' + Y(l.y1) + '" x2="' + X(l.x2) + '" y2="' + Y(l.y2) + '" />');
      });
      g.arrows.forEach(a => {
        const len = o.arrowLength, half = o.arrowWidth / 2;
        const bx = a.x - Math.cos(a.angle) * len, by = a.y - Math.sin(a.angle) * len;
        const px = -Math.sin(a.angle) * half, py = Math.cos(a.angle) * half;
        const pts = [[a.x, a.y], [bx + px, by + py], [bx - px, by - py]]
          .map(([x, y]) => X(x) + ',' + Y(y)).join(' ');
        parts.push('<polygon points="' + pts + '" stroke="none" />');
      });
      g.texts.forEach(t => {
        const rot = t.rotate ? ' transform="rotate(' + (-t.rotate) + ' ' + X(t.x) + ' ' + Y(t.y) + ')"' : '';
        parts.push('<text x="' + X(t.x) + '" y="' + Y(t.y) + '" font-size="' + n2(t.size * scale) +
          '" text-anchor="' + t.anchor + '" stroke="none" font-family="' + family + '"' + rot + '>' +
          esc(t.text) + '</text>');
      });
    });
    parts.push('</g>');
    return parts.join('');
  }

  /* ---------- DXF（R2000 组码，单位 mm） ---------- */
  function dxfLine(l, o, layer) {
    return ['0', 'LINE', '8', layer,
      '10', n2(l.x1), '20', n2(l.y1), '30', 0,
      '11', n2(l.x2), '21', n2(l.y2), '31', 0].join('\r\n');
  }
  function dxfText(t, o, layer) {
    const h = n2(t.size);
    return ['0', 'TEXT', '8', layer,
      '10', n2(t.x), '20', n2(t.y), '30', 0,
      '40', h, '1', t.text,
      '50', n2(t.rotate || 0),
      '72', t.anchor === 'middle' ? 1 : t.anchor === 'end' ? 2 : 0,
      '11', n2(t.x), '21', n2(t.y), '31', 0,
      '73', 2].join('\r\n');
  }
  function dxfArrow(a, o, layer) {
    const len = o.arrowLength, half = o.arrowWidth / 2;
    const bx = a.x - Math.cos(a.angle) * len, by = a.y - Math.sin(a.angle) * len;
    const px = -Math.sin(a.angle) * half, py = Math.cos(a.angle) * half;
    return ['0', 'SOLID', '8', layer,
      '10', n2(a.x), '20', n2(a.y), '30', 0,
      '11', n2(bx + px), '21', n2(by + py), '31', 0,
      '12', n2(bx - px), '22', n2(by - py), '32', 0,
      '13', n2(a.x), '23', n2(a.y), '33', 0].join('\r\n');
  }

  function toDxf(dims, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const layer = o.layer || '标注';
    const layouted = Array.isArray(dims) && dims[0] && dims[0].lines ? dims : layout(dims, o);
    const out = [];
    layouted.forEach(g => {
      g.lines.forEach(l => out.push(dxfLine(l, o, layer)));
      g.arrows.forEach(a => out.push(dxfArrow(a, o, layer)));
      g.texts.forEach(t => out.push(dxfText(t, o, layer)));
    });
    return out.join('\r\n') + '\r\n';
  }

  /* ---------- 从包围盒推断基础标注 ---------- */
  function fromGeometry(box, opts) {
    const o = Object.assign({}, DEFAULTS, opts || {});
    const b = box || {};
    const w = Math.abs(num(b.width)), h = Math.abs(num(b.height));
    const x0 = num(b.x0), y0 = num(b.y0);
    const dims = [];
    if (w > 1e-6) dims.push(createDim('linear', {
      x1: x0, y1: y0, x2: x0 + w, y2: y0, orient: 'horizontal',
      offset: -(o.lead + o.textHeight), text: o.widthText
    }));
    if (h > 1e-6) dims.push(createDim('linear', {
      x1: x0, y1: y0, x2: x0, y2: y0 + h, orient: 'vertical',
      offset: -(o.lead + o.textHeight), text: o.heightText
    }));
    return dims;
  }

  /* ---------- 从线段里的整圆生成 ø 引线 ----------
     segments: [[x1,y1,x2,y2], …]（视图/纸面单位）
     opts.detect(lines) 由调用方提供整圆识别（如 DXF.circlesIn）；
     其余：minR / limit / maxCount / toWorld(px) / skip:[直径mm] / lead / angles */
  function holeLeaders(segments, opts) {
    const o = opts || {};
    if (typeof o.detect !== 'function' || !Array.isArray(segments) || !segments.length) return [];
    const minR = Number.isFinite(o.minR) ? o.minR : 6;
    const limit = Number.isFinite(o.limit) ? o.limit : Infinity;
    const maxCount = Number.isFinite(o.maxCount) ? o.maxCount : 3;
    const toWorld = typeof o.toWorld === 'function' ? o.toWorld : px => px;
    const lead = Number.isFinite(o.lead) ? o.lead : 24;
    const angles = Array.isArray(o.angles) && o.angles.length ? o.angles : [Math.PI * 0.75, Math.PI * 0.25, Math.PI * 0.5];
    const skip = new Set((o.skip || [])
      .filter(v => Number.isFinite(v))
      .map(v => Math.round(v * 10) / 10));
    const out = [];
    (o.detect(segments) || [])
      .filter(c => c && c.r >= minR && c.r <= limit)
      .sort((a, b) => b.r - a.r)
      .forEach(c => {
        if (out.length >= maxCount) return;
        const dia = Math.round(toWorld(c.r * 2) * 10) / 10;
        if (skip.has(dia)) return;
        skip.add(dia);
        out.push(createDim('diameter', {
          cx: c.cx, cy: c.cy, d: c.r * 2,
          angle: angles[out.length % angles.length],
          lead, text: 'ø' + fmt(dia)
        }));
      });
    return out;
  }

  const api = { DEFAULTS, createDim, expand, layout, toSvg, toDxf, fromGeometry, holeLeaders, textBox, fmt };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DimEngine = api;
})(typeof window === 'object' ? window : globalThis);
