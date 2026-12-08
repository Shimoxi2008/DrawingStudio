/* ============================================================
   dxf-import.js — DXF → 草图轮廓（供「由视图建形」）
   ------------------------------------------------------------
   自包含 IIFE，挂 window.DxfImport。读 LINE / ARC / CIRCLE /
   LWPOLYLINE（含 bulge），把开放段按端点链成闭合轮廓，整圆/闭合
   多段线直接成环；按图纸三视图分区（主/侧/俯）归类，孔按嵌套识别；
   输出与 app.js sketch[k] 同约定（每视图居中、y 向下）的 loops。
   块 / 样条 / 图纸空间不支持，进 warnings。
   ============================================================ */
(function (root) {
  'use strict';

  const TOL = 0.05;

  /* 解析 DXF 组码为实体列表 */
  function parseEntities(text) {
    const lines = String(text).split(/\r?\n/);
    const ents = [];
    let cur = null;
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = parseInt(lines[i].trim(), 10);
      const val = lines[i + 1].trim();
      if (code === 0) {
        if (cur) ents.push(cur);
        cur = { type: val, layer: '0', pts: [], bulges: [] };
        if (val === 'EOF') { cur = null; break; }
        continue;
      }
      if (!cur) continue;
      if (code === 8) cur.layer = val;
      else if (code === 10) {
        const x = parseFloat(val);
        // DIMENSION / 文字有多组 10/20，第一组才是定义点；轮廓实体通常只有一组
        if (cur.type === 'DIMENSION' || cur.type === 'TEXT' || cur.type === 'MTEXT') {
          if (cur.x == null) cur.x = x;
        } else cur.x = x;
      }
      else if (code === 20) {
        const y = parseFloat(val);
        if (cur.type === 'DIMENSION' || cur.type === 'TEXT' || cur.type === 'MTEXT') {
          if (cur.y == null) cur.y = y;
        } else cur.y = y;
      }
      else if (code === 1) cur.text = val;
      else if (code === 3) cur.text3 = (cur.text3 || '') + val;
      else if (code === 11) cur.x2 = parseFloat(val);
      else if (code === 21) cur.y2 = parseFloat(val);
      else if (code === 40) cur.r = parseFloat(val);
      else if (code === 50) cur.a0 = parseFloat(val);
      else if (code === 51) cur.a1 = parseFloat(val);
      else if (code === 42) {
        if (cur.type === 'DIMENSION') cur.measure = parseFloat(val);
        else cur.bulges.push(parseFloat(val));
      }
      else if (code === 70) cur.flags = parseInt(val, 10);
      else if (code === 90) cur.n = parseInt(val, 10);
    }
    if (cur) ents.push(cur);
    return ents;
  }

  /* LWPOLYLINE 的 10/20 是重复组码，上面只留最后一对；重新扫一遍取全部顶点 */
  function polyVertices(text, entIndex) {
    // 简化：重新按实体块扫
    return null;
  }

  function arcPoints(cx, cy, r, a0, a1, seg) {
    let sweep = a1 - a0;
    while (sweep < 0) sweep += 360;
    if (sweep > 360) sweep = 360;
    const n = Math.max(2, Math.ceil(sweep / (360 / (seg || 32))));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const a = (a0 + sweep * i / n) * Math.PI / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }

  function circlePoints(cx, cy, r, seg) {
    const pts = [];
    const n = seg || 48;
    for (let i = 0; i < n; i++) {
      const a = 2 * Math.PI * i / n;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }

  /* 把实体转成 开放链(open) 或 闭合环(closed) */
  function toChains(ents, warnings) {
    const open = [], closed = [];
    // 重新扫 LWPOLYLINE 顶点（组码 10/20 重复）
    const blocks = String(ents._raw || '').split(/\n0\n/);
    ents.forEach(e => {
      if (e.type === 'LINE') {
        if (Number.isFinite(e.x) && Number.isFinite(e.x2)) open.push([[e.x, e.y], [e.x2, e.y2]]);
      } else if (e.type === 'ARC') {
        if (Number.isFinite(e.r)) open.push(arcPoints(e.x, e.y, e.r, e.a0 || 0, e.a1 == null ? 360 : e.a1));
      } else if (e.type === 'CIRCLE') {
        if (Number.isFinite(e.r)) closed.push(circlePoints(e.x, e.y, e.r));
      } else if (e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') {
        const v = e._verts || [];
        if (v.length >= 2) {
          if (e.flags & 1) closed.push(v);
          else open.push(v);
        }
      } else if (e.type === 'SPLINE' || e.type === 'INSERT' || e.type === 'BLOCK') {
        warnings.push('不支持 ' + e.type + '，已跳过');
      }
    });
    return { open, closed };
  }

  /* 端点链合：把开放链首尾相接成闭合环 */
  function chainOpen(open, closed) {
    const near = (a, b) => Math.abs(a[0] - b[0]) < TOL && Math.abs(a[1] - b[1]) < TOL;
    const chains = open.map(c => c.slice());
    let guard = 0;
    while (guard++ < 10000) {
      let merged = false;
      for (let i = 0; i < chains.length && !merged; i++) {
        const a = chains[i];
        if (a.length < 2) continue;
        if (near(a[0], a[a.length - 1])) { closed.push(a); chains.splice(i, 1); merged = true; break; }
        for (let j = 0; j < chains.length && !merged; j++) {
          if (i === j) continue;
          const b = chains[j];
          if (b.length < 2) continue;
          if (near(a[a.length - 1], b[0])) { chains[i] = a.concat(b.slice(1)); chains.splice(j, 1); merged = true; }
          else if (near(a[a.length - 1], b[b.length - 1])) { chains[i] = a.concat(b.slice(0, -1).reverse()); chains.splice(j, 1); merged = true; }
          else if (near(a[0], b[b.length - 1])) { chains[i] = b.concat(a.slice(1)); chains.splice(j, 1); merged = true; }
          else if (near(a[0], b[0])) { chains[i] = b.slice().reverse().concat(a.slice(1)); chains.splice(j, 1); merged = true; }
        }
      }
      if (!merged) break;
    }
    chains.forEach(c => { if (c.length >= 3 && near(c[0], c[c.length - 1])) closed.push(c); });
    return closed;
  }

  function bbox(loops) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    loops.forEach(l => l.forEach(p => {
      minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
      minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
    }));
    return { minX, maxX, minY, maxY };
  }
  function centroid(loop) {
    let x = 0, y = 0;
    loop.forEach(p => { x += p[0]; y += p[1]; });
    return [x / loop.length, y / loop.length];
  }
  function pointIn(loop, p) {
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const a = loop[i], b = loop[j];
      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
  }

  function parse(text) {
    const warnings = [];
    const ents = parseEntities(text);
    ents._raw = text;
    // 补 LWPOLYLINE 顶点
    const rawBlocks = String(text).split(/\r?\n0\r?\n/);
    let vi = 0;
    rawBlocks.forEach(b => {
      const ls = b.split(/\r?\n/);
      const type = ls[0].trim();
      if (type === 'LWPOLYLINE' || type === 'POLYLINE') {
        const verts = [];
        for (let i = 0; i + 1 < ls.length; i += 2) {
          const c = parseInt(ls[i].trim(), 10);
          if (c === 10) {
            const x = parseFloat(ls[i + 1]);
            // 找配对 20
            for (let j = i + 2; j + 1 < ls.length; j += 2) {
              if (parseInt(ls[j].trim(), 10) === 20) { verts.push([x, parseFloat(ls[j + 1])]); break; }
            }
          }
        }
        // 匹配到 ents 中同类型第 vi 个
        const match = ents.filter(e => e.type === type)[vi];
        if (match) match._verts = verts;
        vi++;
      }
    });
    // 只取轮廓层（OUTLINE）与无图层约定的可见实体；忽略 DIM/FRAME/TITLE/CENTER/HIDDEN
    const contourEnts = ents.filter(e => ['LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE', 'POLYLINE'].includes(e.type)
      && ['OUTLINE', '0', ''].includes(e.layer));
    if (!contourEnts.length) {
      // 回退：不限图层
      contourEnts.push(...ents.filter(e => ['LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE', 'POLYLINE'].includes(e.type)));
      warnings.push('未找到 OUTLINE 图层，已按全部轮廓实体导入');
    }
    const { open, closed } = toChains(contourEnts, warnings);
    const loops = chainOpen(open, closed.slice());
    if (!loops.length) return { views: {}, units: 'mm', warnings: warnings.concat('未读到闭合轮廓'), dimensions: collectDimensions(ents) };

    // 探测图幅（FRAME 矩形）否则 A4
    let W = 297, H = 210;
    const frame = ents.filter(e => e.type === 'LWPOLYLINE' && e.layer === 'FRAME');
    if (frame.length && frame[0]._verts && frame[0]._verts.length >= 4) {
      const b = bbox([frame[0]._verts]);
      W = b.maxX - b.minX; H = b.maxY - b.minY;
    }
    const margin = 10, footer = 58;
    const cellW = (W - margin * 2) / 2, cellH = (H - margin * 2 - footer) / 2;
    const centers = {
      front: [margin + cellW / 2, H - margin - cellH / 2],
      side: [margin + cellW * 1.5, H - margin - cellH / 2],
      top: [margin + cellW / 2, H - margin - cellH * 1.5]
    };
    const groups = { front: [], side: [], top: [] };
    loops.forEach(l => {
      const c = centroid(l);
      let best = 'front', bd = Infinity;
      for (const k of ['front', 'side', 'top']) {
        const d = (c[0] - centers[k][0]) ** 2 + (c[1] - centers[k][1]) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      groups[best].push(l);
    });
    // 三视图共用一把尺，并保住投影关系：
    //   主视与俯视共用 X 原点（长对正）
    //   主视与侧视共用 Y 原点（高平齐）
    // 不再按各视图自己的包围盒单独居中，否则侧视图会被写成 side 且和主视错开。
    // 草图键是 left，不是 side。
    const views = layoutViews(groups);
    const dimensions = collectDimensions(ents);
    const found = ['front', 'left', 'top'].filter(k => views[k] && views[k].length);
    if (found.length) {
      const name = { front: '主视', left: '左视', top: '俯视' };
      warnings.push('读到 ' + found.map(k => name[k]).join('、'));
    }
    if (groups.side && groups.side.length && !(views.left && views.left.length)) {
      warnings.push('侧视图未能写入左视');
    }
    if (dimensions.length) warnings.push('标注 ' + dimensions.length + ' 条');
    return { views, units: 'mm', warnings, dimensions };
  }

  function shiftLoops(loops, ox, oy) {
    return loops.map(l => l.map(p => [p[0] - ox, p[1] - oy]));
  }

  function layoutViews(groups) {
    const bb = {};
    ['front', 'side', 'top'].forEach(k => {
      if (groups[k] && groups[k].length) bb[k] = bbox(groups[k]);
    });
    const midX = b => (b.minX + b.maxX) / 2;
    const midY = b => (b.minY + b.maxY) / 2;
    const refCx = bb.front ? midX(bb.front) : (bb.top ? midX(bb.top) : 0);
    const refCy = bb.front ? midY(bb.front) : (bb.side ? midY(bb.side) : 0);
    const local = { front: [], side: [], top: [] };
    if (bb.front) local.front = shiftLoops(groups.front, refCx, refCy);
    if (bb.side) local.side = shiftLoops(groups.side, midX(bb.side), refCy);
    if (bb.top) local.top = shiftLoops(groups.top, refCx, midY(bb.top));

    let span = 0;
    ['front', 'side', 'top'].forEach(k => {
      local[k].forEach(l => l.forEach(p => {
        span = Math.max(span, Math.abs(p[0]) * 2, Math.abs(p[1]) * 2);
      }));
    });
    if (!(span > 0)) return {};
    const scale = 78 / span;
    const views = {};
    const keyOf = { front: 'front', side: 'left', top: 'top' };
    // 孔心投影对齐：各视图中「内环」相对外环的偏移，按主视孔心对齐左右视，
    // 避免仅按外轮廓包围盒中心对齐时孔心错位。
    function loopCentroid(loop) {
      let x = 0, y = 0;
      loop.forEach(p => { x += p[0]; y += p[1]; });
      return [x / loop.length, y / loop.length];
    }
    function nestInfo(loops) {
      if (!loops.length) return null;
      // 面积最大者当外环
      const areas = loops.map((l, i) => {
        let a = 0;
        for (let k = 0, j = l.length - 1; k < l.length; j = k++) a += l[j][0] * l[k][1] - l[k][0] * l[j][1];
        return { i, area: Math.abs(a / 2), c: loopCentroid(l) };
      }).sort((a, b) => b.area - a.area);
      const outer = areas[0];
      const holes = areas.slice(1).filter(x => x.area < outer.area * 0.85);
      return { outer, holes };
    }
    const infoF = nestInfo(local.front);
    const infoS = nestInfo(local.side);
    if (infoF && infoS && infoF.holes.length && infoS.holes.length) {
      // 主视孔心相对外环的 dy 应对齐左视孔心相对外环的 dy（高平齐的孔心）
      const fh = infoF.holes[0].c, fo = infoF.outer.c;
      const sh = infoS.holes[0].c, so = infoS.outer.c;
      const dyF = fh[1] - fo[1];
      const dyS = sh[1] - so[1];
      const corr = dyF - dyS;
      if (Math.abs(corr) > 1e-6) {
        local.side = local.side.map(l => l.map(p => [p[0], p[1] + corr]));
      }
    }
    const infoT = nestInfo(local.top);
    if (infoF && infoT && infoF.holes.length && infoT.holes.length) {
      const fh = infoF.holes[0].c, fo = infoF.outer.c;
      const th = infoT.holes[0].c, to = infoT.outer.c;
      const dxF = fh[0] - fo[0];
      const dxT = th[0] - to[0];
      const corr = dxF - dxT;
      if (Math.abs(corr) > 1e-6) {
        local.top = local.top.map(l => l.map(p => [p[0] + corr, p[1]]));
      }
    }

    Object.keys(keyOf).forEach(k => {
      if (!local[k].length) return;
      views[keyOf[k]] = local[k].map(l => l.map(p => [
        +(50 + p[0] * scale).toFixed(4),
        +(50 - p[1] * scale).toFixed(4)
      ]));
    });
    return views;
  }

  function cleanDimText(text3, text) {
    let s = String(text3 || '') + String(text || '');
    s = s.replace(/\\P/g, ' ').replace(/\\~/g, ' ').replace(/[{}]/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  function looseNumber(text) {
    const m = String(text || '').match(/(\d+(?:\.\d+)?)/);
    return m ? parseFloat(m[1]) : null;
  }

  function classifyDimText(text, value) {
    const s = String(text || '');
    if (/[øφ⌀Φ]|直径/.test(s)) return { kind: 'diameter', value: value };
    if (/\bR\s*\d/i.test(s) || /^R/i.test(s.trim())) return { kind: 'radius', value: value };
    if (/高|厚|H\b/i.test(s)) return { kind: 'height', value: value };
    if (/宽|W\b/i.test(s)) return { kind: 'width', value: value };
    if (/长|L\b/i.test(s)) return { kind: 'length', value: value };
    return { kind: 'length', value: value };
  }

  function collectDimensions(ents) {
    const out = [];
    let seq = 0;
    ents.forEach(e => {
      if (!e || (e.type !== 'DIMENSION' && e.type !== 'TEXT' && e.type !== 'MTEXT')) return;
      if (e.layer === 'TITLE' || e.layer === 'FRAME') return;
      const text = cleanDimText(e.text3, e.text);
      const value = Number.isFinite(e.measure) ? e.measure : looseNumber(text);
      if (e.type !== 'DIMENSION' && !text) return;
      if (e.type !== 'DIMENSION' && text.length > 48) return;
      if (!text && value == null) return;
      const cls = classifyDimText(text, value);
      out.push({
        id: 'dxf-dim-' + (++seq),
        type: e.type,
        entity: e.type,
        text: text,
        value: cls.value,
        kind: cls.kind,
        driving: e.type === 'DIMENSION' && Number.isFinite(cls.value),
        x: Number.isFinite(e.x) ? e.x : null,
        y: Number.isFinite(e.y) ? e.y : null,
        x2: Number.isFinite(e.x2) ? e.x2 : null,
        y2: Number.isFinite(e.y2) ? e.y2 : null
      });
    });
    return out;
  }

  const api = { parse, collectDimensions, classifyDimText };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DxfImport = api;
})(typeof window === 'object' ? window : globalThis);
