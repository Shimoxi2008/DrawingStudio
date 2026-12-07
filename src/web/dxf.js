/* ============================================================
   dxf.js — 三视图 → DXF（AutoCAD 2007 / AC1021，UTF-8，单位 mm）
   ------------------------------------------------------------
   纯函数模块：不依赖 THREE、不碰 DOM，可以直接在 Node 里断言。

   相比上一版（全部是 LINE + 炸开的尺寸线）：
     · 圆弧拟合：把 48 段折线还原成 ARC / CIRCLE（整圆输出 CIRCLE）
     · 尺寸：真 DIMENSION 实体 + DIMSTYLE(DS-STD) + 匿名块 *D1/*D2…
       支持 对齐(1) / 直径(3) / 半径(4) 三种；数字 3.5、箭头 2.5、
       界线超出 2（GB/T 4458.4）
     · 图层：FRAME/OUTLINE/HIDDEN/CENTER/DIM/TITLE，虚线与中心线用真线型
     · 圆孔：可见整圆自动补直径标注（可关，见 opts.autoDims）

   坐标一律用图纸毫米，Y 向上；导入 CAD 后就是 1:1 的图。
   ============================================================ */
(function (root) {
  'use strict';

  const PAPERS = { A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594] };

  /* 对外仍保持 [[name, color], …]，内部再查线型 */
  const LAYERS = [
    ['FRAME', 7], ['OUTLINE', 7], ['HIDDEN', 8],
    ['CENTER', 4], ['DIM', 2], ['TITLE', 7]
  ];
  const LINETYPE_OF = { HIDDEN: 'DASHED', CENTER: 'CENTER' };
  const DIMSTYLE = 'DS-STD';
  const DIM_TXT = 3.5, DIM_ASZ = 2.5;

  const f = v => (Math.round(v * 1000) / 1000).toFixed(3);
  const esc = s => String(s == null ? '' : s).replace(/[\r\n]+/g, ' ');
  const rad = d => d * Math.PI / 180;
  const deg = r => r * 180 / Math.PI;
  const num = v => {
    const r = Math.round(v * 10) / 10;
    return Math.abs(r - Math.round(r)) < 1e-9 ? String(Math.round(r)) : r.toFixed(1);
  };

  /* ============================================================
     1. 实体
     ============================================================ */
  function eLine(layer, x1, y1, x2, y2, color) {
    return '0\nLINE\n100\nAcDbEntity\n8\n' + layer + '\n'
      + (color ? '62\n' + color + '\n' : '')
      + '100\nAcDbLine\n'
      + '10\n' + f(x1) + '\n20\n' + f(y1) + '\n30\n0.0\n'
      + '11\n' + f(x2) + '\n21\n' + f(y2) + '\n31\n0.0\n';
  }

  function eArc(layer, cx, cy, r, a0, a1) {
    return '0\nARC\n100\nAcDbEntity\n8\n' + layer + '\n100\nAcDbCircle\n'
      + '10\n' + f(cx) + '\n20\n' + f(cy) + '\n30\n0.0\n'
      + '40\n' + f(r) + '\n'
      + '100\nAcDbArc\n50\n' + f(a0) + '\n51\n' + f(a1) + '\n';
  }

  function eCircle(layer, cx, cy, r) {
    return '0\nCIRCLE\n100\nAcDbEntity\n8\n' + layer + '\n100\nAcDbCircle\n'
      + '10\n' + f(cx) + '\n20\n' + f(cy) + '\n30\n0.0\n'
      + '40\n' + f(r) + '\n';
  }

  function eText(layer, x, y, h, str, rot, align, valign) {
    const a = align === 'right' ? 2 : align === 'left' ? 0 : 1;
    const v = valign === 'middle' ? 2 : valign === 'top' ? 3 : 0;
    return '0\nTEXT\n100\nAcDbEntity\n8\n' + layer + '\n'
      + '100\nAcDbText\n'
      + '10\n' + f(x) + '\n20\n' + f(y) + '\n30\n0.0\n'
      + '40\n' + f(h) + '\n1\n' + esc(str) + '\n'
      + '50\n' + f(rot || 0) + '\n'
      + '72\n' + a + '\n'
      + '73\n' + v + '\n'
      + '11\n' + f(x) + '\n21\n' + f(y) + '\n31\n0.0\n';
  }

  function eRect(layer, x, y, w, h) {
    return eLine(layer, x, y, x + w, y) + eLine(layer, x + w, y, x + w, y + h)
      + eLine(layer, x + w, y + h, x, y + h) + eLine(layer, x, y + h, x, y);
  }

  /* 实心箭头：tip 在箭尖，dir 指向箭身（尺寸线内） */
  function eSolid(layer, p1, p2, p3) {
    return '0\nSOLID\n100\nAcDbEntity\n8\n' + layer + '\n100\nAcDbTrace\n'
      + '10\n' + f(p1[0]) + '\n20\n' + f(p1[1]) + '\n30\n0.0\n'
      + '11\n' + f(p2[0]) + '\n21\n' + f(p2[1]) + '\n31\n0.0\n'
      + '12\n' + f(p3[0]) + '\n22\n' + f(p3[1]) + '\n32\n0.0\n'
      + '13\n' + f(p3[0]) + '\n23\n' + f(p3[1]) + '\n33\n0.0\n';
  }

  function arrowSolid(tip, dir, size) {
    const s = size || DIM_ASZ;
    const bx = tip[0] + dir[0] * s, by = tip[1] + dir[1] * s;
    const nx = -dir[1], ny = dir[0], hw = s * 0.34;
    return eSolid('DIM', tip, [bx + nx * hw, by + ny * hw], [bx - nx * hw, by - ny * hw]);
  }

  /* ============================================================
     2. 表（线型 / 图层 / 文字样式 / 标注样式）
     ============================================================ */
  function ltypeTable() {
    let s = '0\nTABLE\n2\nLTYPE\n70\n3\n';
    s += '0\nLTYPE\n2\nCONTINUOUS\n70\n0\n3\nSolid line\n72\n65\n73\n0\n40\n0.0\n';
    s += '0\nLTYPE\n2\nDASHED\n70\n0\n3\nDashed __ __ __\n72\n65\n73\n2\n40\n6.0\n'
      + '49\n4.0\n74\n0\n49\n-2.0\n74\n0\n';
    /* 点画线：长划 12 / 空 3 / 点 0.5 / 空 3，总长 18.5 */
    s += '0\nLTYPE\n2\nCENTER\n70\n0\n3\nCenter ____ _ ____\n72\n65\n73\n4\n40\n18.5\n'
      + '49\n12.0\n74\n0\n49\n-3.0\n74\n0\n49\n0.5\n74\n0\n49\n-3.0\n74\n0\n';
    s += '0\nENDTAB\n';
    return s;
  }

  function layerTable() {
    let s = '0\nTABLE\n2\nLAYER\n70\n' + LAYERS.length + '\n';
    LAYERS.forEach(([name, color]) => {
      s += '0\nLAYER\n2\n' + name + '\n70\n0\n62\n' + color + '\n6\n'
        + (LINETYPE_OF[name] || 'CONTINUOUS') + '\n';
    });
    s += '0\nENDTAB\n';
    return s;
  }

  function styleTable() {
    return '0\nTABLE\n2\nSTYLE\n70\n1\n'
      + '0\nSTYLE\n2\nStandard\n70\n0\n40\n0.0\n41\n1.0\n50\n0.0\n71\n0\n42\n2.5\n3\ntxt\n4\n\n'
      + '0\nENDTAB\n';
  }

  function dimstyleTable() {
    let s = '0\nTABLE\n2\nDIMSTYLE\n70\n1\n';
    s += '0\nDIMSTYLE\n2\n' + DIMSTYLE + '\n70\n0\n';
    s += '3\n\n4\n\n';              // DIMPOST / DIMAPOST
    s += '40\n1.0\n';               // DIMSCALE
    s += '41\n' + f(DIM_ASZ) + '\n';// DIMASZ
    s += '42\n0.8\n';               // DIMEXO
    s += '43\n3.75\n';              // DIMDLI
    s += '44\n2.0\n';               // DIMEXE
    s += '45\n0.0\n46\n0.0\n47\n0.0\n48\n0.0\n';
    s += '140\n' + f(DIM_TXT) + '\n'; // DIMTXT
    s += '141\n2.5\n142\n0.0\n143\n1.0\n144\n1.0\n145\n0.0\n146\n1.0\n147\n0.8\n148\n0.0\n';
    s += '71\n0\n72\n0\n73\n0\n74\n0\n75\n0\n76\n0\n77\n1\n78\n8\n79\n0\n';
    s += '170\n0\n171\n2\n172\n0\n173\n0\n174\n0\n175\n0\n';
    s += '176\n2\n177\n2\n178\n2\n179\n1\n';
    s += '271\n1\n272\n1\n273\n2\n274\n0\n275\n0\n276\n0\n277\n0\n278\n0\n279\n0\n';
    s += '280\n0\n281\n0\n282\n0\n283\n0\n284\n0\n285\n0\n286\n0\n287\n3\n288\n0\n289\n0\n';
    s += '0\nENDTAB\n';
    return s;
  }

  function tables() {
    return '0\nSECTION\n2\nTABLES\n'
      + ltypeTable() + layerTable() + styleTable() + dimstyleTable()
      + '0\nENDSEC\n';
  }

  /* ============================================================
     3. 标注（DIMENSION + 匿名块）
     ============================================================ */
  let dimSeq = 0;
  let dimBlocks = [];
  let dimSeen = new Set();

  function blockDef(name, ents) {
    return '0\nBLOCK\n8\n0\n2\n' + name + '\n70\n0\n'
      + '10\n0.0\n20\n0.0\n30\n0.0\n3\n' + name + '\n1\n\n'
      + ents + '0\nENDBLK\n8\n0\n';
  }

  function dimCommon(typeCode, name, defPt, textPt, text, measure) {
    return '0\nDIMENSION\n100\nAcDbEntity\n8\nDIM\n100\nAcDbDimension\n'
      + '2\n' + name + '\n'
      + '10\n' + f(defPt[0]) + '\n20\n' + f(defPt[1]) + '\n30\n0.0\n'
      + '11\n' + f(textPt[0]) + '\n21\n' + f(textPt[1]) + '\n31\n0.0\n'
      + '70\n' + (typeCode + 32) + '\n'
      + '1\n' + esc(text) + '\n'
      + '42\n' + f(measure) + '\n'
      + '3\n' + DIMSTYLE + '\n';
  }

  /* 对齐标注：p1/p2 为尺寸界线原点，dimPt 为尺寸线上一点 */
  function dimAligned(p1, p2, dimPt, text, measure) {
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    const L = Math.hypot(dx, dy) || 1;
    const d = [dx / L, dy / L], n = [-d[1], d[0]];
    const off = (dimPt[0] - p1[0]) * n[0] + (dimPt[1] - p1[1]) * n[1];
    const t1 = [p1[0] + n[0] * off, p1[1] + n[1] * off];
    const t2 = [p2[0] + n[0] * off, p2[1] + n[1] * off];
    const gap = 0.8, ext = 2.0;

    let ents = '';
    ents += eLine('DIM', p1[0] + n[0] * gap, p1[1] + n[1] * gap, t1[0] + n[0] * ext, t1[1] + n[1] * ext);
    ents += eLine('DIM', p2[0] + n[0] * gap, p2[1] + n[1] * gap, t2[0] + n[0] * ext, t2[1] + n[1] * ext);
    ents += eLine('DIM', t1[0], t1[1], t2[0], t2[1]);
    ents += arrowSolid(t1, d, DIM_ASZ);
    ents += arrowSolid(t2, [-d[0], -d[1]], DIM_ASZ);

    const mid = [(t1[0] + t2[0]) / 2 + n[0] * 1.2, (t1[1] + t2[1]) / 2 + n[1] * 1.2];
    let rot = deg(Math.atan2(dy, dx));
    if (rot > 90 || rot < -90) rot += 180;      // 文字不翻面
    ents += eText('DIM', mid[0], mid[1], DIM_TXT, text, rot, 'center', 'middle');

    const name = '*D' + (++dimSeq);
    dimBlocks.push(blockDef(name, ents));

    return dimCommon(1, name, dimPt, mid, text, measure)
      + '100\nAcDbAlignedDimension\n'
      + '13\n' + f(p1[0]) + '\n23\n' + f(p1[1]) + '\n33\n0.0\n'
      + '14\n' + f(p2[0]) + '\n24\n' + f(p2[1]) + '\n34\n0.0\n'
      + '50\n' + f(deg(Math.atan2(dy, dx))) + '\n';
  }

  /* 直径标注：过圆心、角度 angleDeg */
  function dimDiameter(cx, cy, r, angleDeg, text, measure) {
    const a = rad(angleDeg);
    const d = [Math.cos(a), Math.sin(a)];
    const p1 = [cx + d[0] * r, cy + d[1] * r];
    const p2 = [cx - d[0] * r, cy - d[1] * r];

    let ents = '';
    ents += eLine('DIM', p1[0], p1[1], p2[0], p2[1]);
    ents += arrowSolid(p1, [-d[0], -d[1]], DIM_ASZ);
    ents += arrowSolid(p2, d, DIM_ASZ);

    const mid = [cx - d[1] * 1.4, cy + d[0] * 1.4];
    let rot = deg(a);
    if (rot > 90 || rot < -90) rot += 180;
    ents += eText('DIM', mid[0], mid[1], DIM_TXT, text, rot, 'center', 'middle');

    const name = '*D' + (++dimSeq);
    dimBlocks.push(blockDef(name, ents));

    return dimCommon(3, name, p1, mid, text, measure)
      + '100\nAcDbDiametricDimension\n'
      + '15\n' + f(p2[0]) + '\n25\n' + f(p2[1]) + '\n35\n0.0\n'
      + '40\n0.0\n';
  }

  /* 半径标注：圆心 + 角度 */
  function dimRadius(cx, cy, r, angleDeg, text, measure) {
    const a = rad(angleDeg);
    const d = [Math.cos(a), Math.sin(a)];
    const p = [cx + d[0] * r, cy + d[1] * r];

    let ents = '';
    ents += eLine('DIM', cx, cy, p[0], p[1]);
    ents += arrowSolid(p, d, DIM_ASZ);

    const mid = [cx + d[0] * (r + 2.5), cy + d[1] * (r + 2.5)];
    let rot = deg(a);
    if (rot > 90 || rot < -90) rot += 180;
    ents += eText('DIM', mid[0], mid[1], DIM_TXT, text, rot, 'center', 'middle');

    const name = '*D' + (++dimSeq);
    dimBlocks.push(blockDef(name, ents));

    return dimCommon(4, name, [cx, cy], mid, text, measure)
      + '100\nAcDbRadialDimension\n'
      + '15\n' + f(p[0]) + '\n25\n' + f(p[1]) + '\n35\n0.0\n'
      + '40\n' + f(2.5) + '\n';
  }

  /* ============================================================
     4. 折线 → 圆弧拟合
     ============================================================ */
  const JOIN_TOL = 0.0025;          // 端点合并 2.5 µm

  const keyOf = (x, y) => Math.round(x / JOIN_TOL) + ',' + Math.round(y / JOIN_TOL);
  const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  /* 把一堆独立线段按端点接成折线；拐弯处优先接“最顺”的那条 */
  function chainSegments(segs, tol) {
    const T = Number.isFinite(tol) && tol > 0 ? tol : JOIN_TOL;
    const keyOf = (x, y) => Math.round(x / T) + ',' + Math.round(y / T);
    const n = segs.length;
    if (!n) return [];
    const at = new Map();
    const add = (k, i) => { let a = at.get(k); if (!a) { a = []; at.set(k, a); } a.push(i); };
    for (let i = 0; i < n; i++) {
      add(keyOf(segs[i][0], segs[i][1]), i);
      add(keyOf(segs[i][2], segs[i][3]), i);
    }
    const used = new Uint8Array(n);
    const angle = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
    const diff = (a, b) => {
      let d = a - b;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      return Math.abs(d);
    };
    const otherEnd = (s, pt) => keyOf(s[0], s[1]) === keyOf(pt[0], pt[1])
      ? [s[2], s[3]] : [s[0], s[1]];

    const chains = [];
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const s = segs[i];
      const pts = [[s[0], s[1]], [s[2], s[3]]];

      /* 向前接 */
      for (let guard = 0; guard < n; guard++) {
        const end = pts[pts.length - 1];
        const cands = (at.get(keyOf(end[0], end[1])) || []).filter(j => !used[j]);
        if (!cands.length) break;
        const base = angle(pts[pts.length - 2], end);
        let best = -1, bestA = 45 * Math.PI / 180;
        cands.forEach(j => {
          const o = otherEnd(segs[j], end);
          const a = diff(angle(end, o), base);
          if (a < bestA) { bestA = a; best = j; }
        });
        if (best < 0) break;
        used[best] = 1;
        pts.push(otherEnd(segs[best], end));
      }

      /* 向后接 */
      for (let guard = 0; guard < n; guard++) {
        const start = pts[0];
        const cands = (at.get(keyOf(start[0], start[1])) || []).filter(j => !used[j]);
        if (!cands.length) break;
        const base = angle(pts[1], start);
        let best = -1, bestA = 45 * Math.PI / 180;
        cands.forEach(j => {
          const o = otherEnd(segs[j], start);
          const a = diff(angle(start, o), base);
          if (a < bestA) { bestA = a; best = j; }
        });
        if (best < 0) break;
        used[best] = 1;
        pts.unshift(otherEnd(segs[best], start));
      }

      /* 去掉重合点 */
      const clean = [pts[0]];
      for (let k = 1; k < pts.length; k++) {
        if (dist2(clean[clean.length - 1], pts[k]) > T * 0.5) clean.push(pts[k]);
      }
      if (clean.length < 2) continue;
      const closed = clean.length > 2 && dist2(clean[0], clean[clean.length - 1]) <= T * 2;
      if (closed) clean.pop();
      chains.push({ pts: clean, closed });
    }
    return chains;
  }

  /* Kåsa 圆拟合；退化（近似直线）返回 null */
  function fitCircle(pts) {
    const n = pts.length;
    if (n < 5) return null;
    let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
    for (let i = 0; i < n; i++) {
      const x = pts[i][0], y = pts[i][1], z = x * x + y * y;
      sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
      sxz += x * z; syz += y * z; sz += z;
    }
    const a11 = sxx, a12 = sxy, a13 = sx;
    const a22 = syy, a23 = sy;
    const a33 = n;
    const det3 = a11 * (a22 * a33 - a23 * a23)
      - a12 * (a12 * a33 - a23 * a13)
      + a13 * (a12 * a23 - a22 * a13);
    if (Math.abs(det3) < 1e-9) return null;

    const b1 = sxz, b2 = syz, b3 = sz;
    const detX = b1 * (a22 * a33 - a23 * a23)
      - a12 * (b2 * a33 - a23 * b3)
      + a13 * (b2 * a23 - a22 * b3);
    const detY = a11 * (b2 * a33 - a23 * b3)
      - b1 * (a12 * a33 - a23 * a13)
      + a13 * (a12 * b3 - b2 * a13);
    const detC = a11 * (a22 * b3 - b2 * a23)
      - a12 * (a12 * b3 - b2 * a13)
      + b1 * (a12 * a23 - a22 * a13);

    const A = detX / det3, B = detY / det3, C = detC / det3;
    const cx = A / 2, cy = B / 2;
    const r2 = C + cx * cx + cy * cy;
    if (!(r2 > 0)) return null;
    const r = Math.sqrt(r2);

    let maxErr = 0;
    for (let i = 0; i < n; i++) {
      maxErr = Math.max(maxErr, Math.abs(Math.hypot(pts[i][0] - cx, pts[i][1] - cy) - r));
    }
    if (maxErr > Math.max(0.01, r * 0.004)) return null;
    return { cx, cy, r, err: maxErr };
  }

  function angleCoverage(pts, cx, cy) {
    const angs = pts.map(p => Math.atan2(p[1] - cy, p[0] - cx)).sort((a, b) => a - b);
    let maxGap = angs[0] + 2 * Math.PI - angs[angs.length - 1];
    for (let i = 1; i < angs.length; i++) maxGap = Math.max(maxGap, angs[i] - angs[i - 1]);
    return 2 * Math.PI - maxGap;     // 覆盖的圆心角
  }

  /* 一串点 → 圆弧/直线序列 */
  function classifyChain(chain) {
    const pts = chain.pts;
    const out = [];        // {type:'line',a,b} | {type:'arc',cx,cy,r,a0,a1} | {type:'circle',cx,cy,r}
    const n = pts.length;
    if (n < 2) return out;

    if (chain.closed && n >= 8) {
      const fit = fitCircle(pts);
      if (fit && angleCoverage(pts, fit.cx, fit.cy) > Math.PI * 1.9) {
        out.push({ type: 'circle', cx: fit.cx, cy: fit.cy, r: fit.r });
        return out;
      }
    }

    const segsPts = chain.closed ? pts.concat([pts[0]]) : pts;
    const m = segsPts.length;
    const turnAt = k => {
      if (k <= 0 || k >= m - 1) return Math.PI;
      const a = segsPts[k - 1], b = segsPts[k], c = segsPts[k + 1];
      const l1 = dist2(a, b), l2 = dist2(b, c);
      if (l1 < JOIN_TOL || l2 < JOIN_TOL) return Math.PI;
      const u = [(b[0] - a[0]) / l1, (b[1] - a[1]) / l1];
      const v = [(c[0] - b[0]) / l2, (c[1] - b[1]) / l2];
      return Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
    };

    const SMOOTH = 12 * Math.PI / 180;
    let i = 0;
    while (i < m - 1) {
      let j = i + 1;
      while (j < m - 1 && turnAt(j) < SMOOTH) j++;

      /* 一段近似直线：合并成一条线，少一些冗余 LINE */
      let straight = true;
      for (let k = i + 1; k < j; k++) if (turnAt(k) > 0.5 * Math.PI / 180) { straight = false; break; }

      if (straight && j - i >= 2) {
        out.push({ type: 'line', a: segsPts[i], b: segsPts[j] });
        i = j;
        continue;
      }

      if (j - i + 1 >= 6) {
        const run = segsPts.slice(i, j + 1);
        const fit = fitCircle(run);
        if (fit) {
          let sweep = 0;
          const angs = run.map(p => Math.atan2(p[1] - fit.cy, p[0] - fit.cx));
          for (let k = 1; k < angs.length; k++) {
            let d = angs[k] - angs[k - 1];
            while (d > Math.PI) d -= 2 * Math.PI;
            while (d < -Math.PI) d += 2 * Math.PI;
            sweep += d;
          }
          if (Math.abs(sweep) > 12 * Math.PI / 180) {
            let a0 = deg(Math.atan2(run[0][1] - fit.cy, run[0][0] - fit.cx));
            let a1 = deg(Math.atan2(run[run.length - 1][1] - fit.cy, run[run.length - 1][0] - fit.cx));
            if (sweep < 0) { const t = a0; a0 = a1; a1 = t; }   // DXF 圆弧总是逆时针
            const norm = a => ((a % 360) + 360) % 360;
            out.push({ type: 'arc', cx: fit.cx, cy: fit.cy, r: fit.r, a0: norm(a0), a1: norm(a1) });
            i = j;
            continue;
          }
        }
      }

      out.push({ type: 'line', a: segsPts[i], b: segsPts[i + 1] });
      i++;
    }
    return out;
  }

  /* ============================================================
     5. 一个视图：几何 + 尺寸
     ============================================================ */
  function viewEntities(v, cell, scale, dimOn, opts) {
    const cx = cell.x + cell.w / 2;
    const cy = cell.y + cell.h / 2;
    const X = x => cx + (x - v.w / 2) * scale;
    const Y = y => cy + (y - v.h / 2) * scale;

    let s = '';
    const circles = [];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const grow = (x, y) => {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    };

    const emitSet = (lines, layer) => {
      const chains = chainSegments(lines || []);
      chains.forEach(ch => {
        classifyChain(ch).forEach(it => {
          if (it.type === 'circle') {
            const c = { cx: X(it.cx), cy: Y(it.cy), r: it.r * scale, rModel: it.r, layer };
            s += eCircle(layer, c.cx, c.cy, c.r);
            if (layer === 'OUTLINE') circles.push(c);
            grow(c.cx - c.r, c.cy - c.r); grow(c.cx + c.r, c.cy + c.r);
          } else if (it.type === 'arc') {
            s += eArc(layer, X(it.cx), Y(it.cy), it.r * scale, it.a0, it.a1);
            /* 包围盒按端点粗算，尺寸线只需要大致范围 */
            [it.a0, it.a1].forEach(a => grow(X(it.cx) + Math.cos(rad(a)) * it.r * scale,
              Y(it.cy) + Math.sin(rad(a)) * it.r * scale));
          } else {
            const ax = X(it.a[0]), ay = Y(it.a[1]), bx = X(it.b[0]), by = Y(it.b[1]);
            s += eLine(layer, ax, ay, bx, by);
            grow(ax, ay); grow(bx, by);
          }
        });
      });
    };

    emitSet(v.lines, 'OUTLINE');
    emitSet(v.hidden, 'HIDDEN');

    (v.centers || []).forEach(c => {
      const px = X(c[0]), py = Y(c[1]), arm = 3.2;
      s += eLine('CENTER', px - arm, py, px + arm, py);
      s += eLine('CENTER', px, py - arm, px, py + arm);
    });

    if (!(maxX > minX)) { maxX = X(v.w); minX = X(0); maxY = Y(v.h); minY = Y(0); }

    const bboxW = maxX - minX, bboxH = maxY - minY;
    const midX = (minX + maxX) / 2, midY = (minY + maxY) / 2;

    if (dimOn) {
      const off = 8;

      /* 横向总长 / 直径 */
      if (v.dimH && Number.isFinite(v.dimH.value)) {
        if (v.dimH.dia) {
          s += dimDiameter(midX, midY, Math.max(bboxW, bboxH) / 2, 30,
            'ø' + num(v.dimH.value), v.dimH.value);
        } else {
          const dimY = minY - off;
          s += dimAligned([minX, minY], [maxX, minY], [midX, dimY],
            num(v.dimH.value), v.dimH.value);
        }
      }

      /* 竖向总高 / 直径 */
      if (v.dimV && Number.isFinite(v.dimV.value)) {
        if (v.dimV.dia) {
          s += dimDiameter(midX, midY, Math.max(bboxW, bboxH) / 2, 60,
            'ø' + num(v.dimV.value), v.dimV.value);
        } else {
          const dimX = maxX + off;
          s += dimAligned([maxX, minY], [maxX, maxY], [dimX, midY],
            num(v.dimV.value), v.dimV.value);
        }
      }

      /* 可见整圆：自动补直径（同一尺寸只标一次，最多 3 个）
         文字和测量值用模型半径，绘制半径才乘比例——否则 1:2 图会把 ø20 标成 ø10 */
      if (opts.autoDims !== false && circles.length) {
        const seen = dimSeen;
        let added = 0;
        circles
          .filter(c => c.rModel >= 1 && c.r < Math.min(bboxW, bboxH) * 0.45)
          .sort((a, b) => b.rModel - a.rModel)
          .forEach(c => {
            if (added >= 3) return;
            const dia = c.rModel * 2;
            const key = Math.round(dia * 10) / 10;
            if (seen.has(key)) return;
            seen.add(key);
            added++;
            const ang = [35, 145, 215][added - 1] || 35;
            s += dimDiameter(c.cx, c.cy, c.r, ang, 'ø' + num(dia), dia);
          });
      }
    }

    if (v.label) s += eText('TITLE', cell.x + 4, cell.y + cell.h - 5, 3.2, v.label, 0);
    return s;
  }

  /* ============================================================
     6. 标题栏
     ============================================================ */
  function titleBlock(state, W, H) {
    const bw = 180, bh = 56, bx = W - 10 - bw, by = 10;
    const row = bh / 4, col1 = 90, col2 = 45;
    let s = eRect('TITLE', bx, by, bw, bh);
    for (let i = 1; i < 4; i++) s += eLine('TITLE', bx, by + i * row, bx + bw, by + i * row);
    s += eLine('TITLE', bx + col1, by, bx + col1, by + bh);
    s += eLine('TITLE', bx + col1 + col2, by, bx + col1 + col2, by + bh);

    const cell = (col, rowIdx, label, value) => {
      const x = bx + [0, col1, col1 + col2][col];
      const y = by + bh - rowIdx * row;
      return eText('TITLE', x + 2.4, y - row + 3.0, 2.6, label, 0, 'left')
        + eText('TITLE', x + (col === 0 ? col1 : col2) - 3, y - row + 3.4, 3.4, value, 0, 'right');
    };
    s += cell(0, 0, '零件名称', state.title || '工程制图');
    s += cell(0, 1, '材料', state.material || '—');
    s += cell(0, 2, '制图', state.drawnBy || '—');
    s += cell(0, 3, '审核', state.checkedBy || '—');
    s += cell(1, 0, '图号', state.drawingNo || '—');
    s += cell(1, 1, '比例', state.scale === 'fit' ? '适合图幅' : (state.scale || '1:1'));
    s += cell(1, 2, '日期', state.date || '—');
    s += cell(1, 3, '张次', state.sheetIndex || '1/1');

    s += eText('TITLE', bx + col1 + col2 + 3, by + bh - row * 0.65, 3.2, state.sheet || 'A4', 0);
    s += eText('TITLE', bx + col1 + col2 + 3, by + bh - row * 1.65, 3.0,
      state.projection === 'third' ? '第三角法' : '第一角法', 0);
    s += eText('TITLE', bx + col1 + col2 + 3, by + bh - row * 2.65, 3.0, '单位 mm', 0);
    return s;
  }

  /* ============================================================
     7. 主入口
     opts = {
       sheet:'A4', projection:'first', frame:true,
       title:'…', drawingNo:'…', material:'…', scale:'fit',
       drawnBy:'…', date:'…', checkedBy:'…', sheetIndex:'1/1',
       cells:[{view:'front',row:0,col:0}, …],
       views:{ front:{lines,hidden,centers,w,h,dimH:{value,dia},dimV:{…}}, … },
       labels:{front:'主视图', …},
       dims:true, autoDims:true
     }
     ============================================================ */
  function build(opts) {
    opts = opts || {};
    const paper = PAPERS[opts.sheet] || PAPERS.A4;
    const W = paper[0], H = paper[1];
    const margin = 10, titleH = 58;
    const cellW = (W - margin * 2) / 2;
    const y0 = margin + titleH;
    const cellH = (H - margin - y0) / 2;
    const cells = Array.isArray(opts.cells) && opts.cells.length
      ? opts.cells
      : [{ view: 'front', row: 0, col: 0 }, { view: 'side', row: 0, col: 1 }, { view: 'top', row: 1, col: 0 }];

    /* 三视图统一比例，才能长对正 / 高平齐 */
    let scale = Infinity;
    cells.forEach(c => {
      const v = (opts.views || {})[c.view];
      if (!v || !(v.w > 0) || !(v.h > 0)) return;
      scale = Math.min(scale, (cellW - 26) / v.w, (cellH - 22) / v.h);
    });
    if (!Number.isFinite(scale) || scale <= 0) scale = 1;
    /* 图纸选了明确比例时按它画（与 PDF/预览同一比例），放不下才退回适配 */
    if (Number.isFinite(opts.ratio) && opts.ratio > 0) scale = Math.min(opts.ratio, scale);

    dimSeq = 0;
    dimBlocks = [];
    dimSeen = new Set();

    let s = '0\nSECTION\n2\nHEADER\n';
    s += '9\n$ACADVER\n1\nAC1021\n';
    s += '9\n$INSUNITS\n70\n4\n';          // 4 = 毫米
    s += '9\n$MEASUREMENT\n70\n1\n';       // 公制
    s += '9\n$LTSCALE\n40\n1.0\n';
    s += '9\n$DIMSTYLE\n2\n' + DIMSTYLE + '\n';
    s += '9\n$EXTMIN\n10\n0.0\n20\n0.0\n30\n0.0\n';
    s += '9\n$EXTMAX\n10\n' + f(W) + '\n20\n' + f(H) + '\n30\n0.0\n';
    s += '0\nENDSEC\n';
    s += tables();

    let ents = '';
    if (opts.frame !== false) {
      ents += eRect('FRAME', 5, 5, W - 10, H - 10);
    }

    cells.forEach(c => {
      const v = (opts.views || {})[c.view];
      if (!v) return;
      const cell = {
        x: margin + c.col * cellW,
        y: y0 + (1 - c.row) * cellH,
        w: cellW,
        h: cellH
      };
      ents += viewEntities(v, cell, scale, opts.dims !== false, opts);
      if (v.label) ents += eText('TITLE', cell.x + 4, cell.y + cell.h - 5, 3.2, v.label, 0);
    });

    ents += titleBlock(opts, W, H);

    /* 标注的匿名块放在 BLOCKS 段 */
    let blocks = '';
    if (dimBlocks.length) {
      blocks = '0\nSECTION\n2\nBLOCKS\n' + dimBlocks.join('') + '0\nENDSEC\n';
    }

    s += blocks;
    s += '0\nSECTION\n2\nENTITIES\n' + ents + '0\nENDSEC\n0\nEOF\n';
    return s;
  }

  /* 从线段数组里找出整圆（与 DXF 自动补直径用同一套判定）。
     lines: [[x1,y1,x2,y2], …]，返回 [{cx,cy,r}]，坐标与传入线段同一空间。 */
  function circlesIn(lines, opts) {
    const out = [];
    chainSegments(lines || [], opts && opts.tol).forEach(ch => {
      classifyChain(ch).forEach(it => {
        if (it.type === 'circle') out.push({ cx: it.cx, cy: it.cy, r: it.r });
      });
    });
    return out;
  }

  const api = { build, PAPERS, LAYERS, DIMSTYLE, circlesIn, _eLine: eLine, _eText: eText };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DXF = api;
})(typeof window === 'object' ? window : globalThis);
