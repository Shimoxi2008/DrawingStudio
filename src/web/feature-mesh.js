/* 工程特征与高级形体的网格构造 —— 纯几何，无 DOM。 */
(function (root) {
  'use strict';

  /* 由一堆三角形构成闭合实体所需的辅助：把 (a,b,c) 推到数组里 */
  function pushTri(pos, idx, a, b, c) {
    if (!a || !b || !c) return;
    const base = pos.length / 3;
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    idx.push(base, base + 1, base + 2);
  }

  /* 旋转体：profile = [[r,z],...]，绕 Z 轴旋转 segments 段。
     profile 必须构成闭合截面（首尾均贴轴或成环）。 */
  function revolveProfile(profile, segments) {
    const seg = Math.max(3, Math.round(segments || 48));
    const ring = profile.length;
    const pos = [], idx = [];
    // 顶点：每个剖面点绕轴转 seg 份（首尾相接，不重复末份）
    const vid = (i, k) => i * seg + (k % seg);

    for (let i = 0; i < ring; i++) {
      const r = Math.max(0, profile[i][0]);
      const z = profile[i][1];
      for (let k = 0; k < seg; k++) {
        const a = (k / seg) * Math.PI * 2;
        pos.push(r * Math.cos(a), r * Math.sin(a), z);
      }
    }
    for (let i = 0; i < ring; i++) {
      const i2 = (i + 1) % ring;
      for (let k = 0; k < seg; k++) {
        const a = vid(i, k), b = vid(i, k + 1), c = vid(i2, k + 1), d = vid(i2, k);
        // 退化四边形跳过（半径 0 处）
        if (a === b || c === d) continue;
        idx.push(a, b, c, a, c, d);
      }
    }
    return { positions: pos, indices: idx };
  }

  /* 扫掠体：矩形截面 (w × h) 沿路径扫掠。path = [[x,y,z],...]。
     每个路径点生成一圈 4 个角点，相邻两圈缝合；两端加封盖。 */
  function sweepProfile(opts) {
    const w = Math.max(0.5, opts.width || 20) / 2;
    const h = Math.max(0.5, opts.height || 20) / 2;
    const path = Array.isArray(opts.path) && opts.path.length >= 2
      ? opts.path
      : [[0, 0, -opts.length / 2 || -40], [0, 0, opts.length / 2 || 40]];
    const pos = [], idx = [];
    const rings = [];
    for (let i = 0; i < path.length; i++) {
      const p = path[i];
      const prev = path[Math.max(0, i - 1)];
      const next = path[Math.min(path.length - 1, i + 1)];
      // 前进方向
      let tx = next[0] - prev[0], ty = next[1] - prev[1], tz = next[2] - prev[2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      // 用一个稳定 up 求截面两轴
      let ux = 0, uy = 1, uz = 0;
      if (Math.abs(ty) > 0.95) { ux = 1; uy = 0; uz = 0; }
      let ax = uy * tz - uz * ty, ay = uz * tx - ux * tz, az = ux * ty - uy * tx;
      const al = Math.hypot(ax, ay, az) || 1;
      ax /= al; ay /= al; az /= al;
      let bx = ty * az - tz * ay, by = tz * ax - tx * az, bz = tx * ay - ty * ax;
      const bl = Math.hypot(bx, by, bz) || 1;
      bx /= bl; by /= bl; bz /= bl;
      const ring = [];
      const corners = [[-w, -h], [w, -h], [w, h], [-w, h]];
      corners.forEach(([cu, cv]) => {
        ring.push([p[0] + ax * cu + bx * cv, p[1] + ay * cu + by * cv, p[2] + az * cu + bz * cv]);
      });
      rings.push(ring);
    }
    // 缝合相邻环
    const baseOf = i => i * 4;
    for (let i = 0; i + 1 < rings.length; i++) {
      const A = baseOf(i), B = baseOf(i + 1);
      for (let k = 0; k < 4; k++) {
        const k2 = (k + 1) % 4;
        pushTri(pos, idx, rings[i][k], rings[i][k2], rings[i + 1][k2]);
        pushTri(pos, idx, rings[i][k], rings[i + 1][k2], rings[i + 1][k]);
      }
    }
    // 两个封盖
    const capStart = rings[0], capEnd = rings[rings.length - 1];
    pushTri(pos, idx, capStart[0], capStart[2], capStart[1]);
    pushTri(pos, idx, capStart[0], capStart[3], capStart[2]);
    pushTri(pos, idx, capEnd[0], capEnd[1], capEnd[2]);
    pushTri(pos, idx, capEnd[0], capEnd[2], capEnd[3]);
    return { positions: pos, indices: idx };
  }

  /* 放样体：两个 n 边形截面之间线性过渡，可选扭转与偏移。 */
  function loftSections(opts) {
    const n = Math.max(3, Math.min(64, Math.round(opts.sides || 4)));
    const h = Math.max(0.5, opts.h || 40);
    const r1 = Math.max(0.5, (opts.dia1 || 40) / 2);
    const r2 = Math.max(0.5, (opts.dia2 || 20) / 2);
    const twist = (opts.twist || 0) * Math.PI / 180;
    const offX = opts.offX || 0, offZ = opts.offZ || 0;
    const pos = [], idx = [];
    const ring = (r, z, t, ox, oz) => {
      const arr = [];
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + t;
        arr.push([ox + r * Math.cos(a), z, oz + r * Math.sin(a)]);
      }
      return arr;
    };
    const A = ring(r1, 0, 0, 0, 0);
    const B = ring(r2, h, twist, offX, offZ);
    A.forEach(p => pos.push(p[0], p[1], p[2]));
    B.forEach(p => pos.push(p[0], p[1], p[2]));
    for (let k = 0; k < n; k++) {
      const k2 = (k + 1) % n;
      idx.push(k, k2, n + k2, k, n + k2, n + k);
    }
    // 封盖用扇形
    for (let k = 1; k + 1 < n; k++) {
      idx.push(0, k + 1, k);
      idx.push(n, n + k, n + k + 1);
    }
    return { positions: pos, indices: idx };
  }

  const api = { revolveProfile, sweepProfile, loftSections, pushTri };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FeatureMesh = api;
})(typeof window === 'object' ? window : globalThis);
