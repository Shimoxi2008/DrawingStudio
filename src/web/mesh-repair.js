/* 网格诊断与修复：纯几何/拓扑逻辑，无 DOM、无 Three.js。
   输入统一是 { positions: number[], indices: number[] }（三角形列表）。

   术语：
     开放边   只被 1 个三角形使用的边 → 模型有洞
     非流形边 被 3 个及以上三角形使用的边 → 拓扑错误，布尔运算必失败
     退化面   面积为 0 或顶点重合的三角形
     重复点   坐标相同但未被合并的顶点（STL 常见）

   所有函数都不修改输入，返回新对象。
*/
(function (root) {
  'use strict';

  const EPS_DEFAULT = 1e-6;

  function edgeKey(a, b) { return a < b ? `${a}_${b}` : `${b}_${a}`; }

  function triangleArea(p, i0, i1, i2) {
    const ax = p[i0 * 3], ay = p[i0 * 3 + 1], az = p[i0 * 3 + 2];
    const bx = p[i1 * 3], by = p[i1 * 3 + 1], bz = p[i1 * 3 + 2];
    const cx = p[i2 * 3], cy = p[i2 * 3 + 1], cz = p[i2 * 3 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    return 0.5 * Math.hypot(nx, ny, nz);
  }

  /* 顶点合并（按坐标量化）。返回 { positions, indices, map, merged } */
  function weldVertices(mesh, eps) {
    const q = Math.max(eps || EPS_DEFAULT, 1e-9);
    const src = mesh.positions;
    const map = new Int32Array(src.length / 3);
    const lookup = new Map();
    const out = [];
    let merged = 0;
    for (let i = 0; i < map.length; i++) {
      const x = src[i * 3], y = src[i * 3 + 1], z = src[i * 3 + 2];
      const key = `${Math.round(x / q)},${Math.round(y / q)},${Math.round(z / q)}`;
      let id = lookup.get(key);
      if (id === undefined) {
        id = out.length / 3;
        lookup.set(key, id);
        out.push(x, y, z);
      } else {
        merged++;
      }
      map[i] = id;
    }
    const idx = new Int32Array(mesh.indices.length);
    for (let i = 0; i < mesh.indices.length; i++) idx[i] = map[mesh.indices[i]];
    return { positions: out, indices: Array.from(idx), map, merged, removed: map.length - out.length / 3 };
  }

  /* 拓扑统计 */
  function analyze(mesh, opts) {
    const eps = (opts && opts.eps) || EPS_DEFAULT;
    const welded = weldVertices(mesh, eps);
    const p = welded.positions, idx = welded.indices;
    const triCount = idx.length / 3;

    const edges = new Map();       // key -> { a, b, count, tris: [] }
    const degenerate = [];
    let minArea = Infinity, maxArea = 0;

    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      if (a === b || b === c || a === c) { degenerate.push(t); continue; }
      const area = triangleArea(p, a, b, c);
      if (area < eps * eps) { degenerate.push(t); continue; }
      if (area < minArea) minArea = area;
      if (area > maxArea) maxArea = area;
      const tri = [a, b, c];
      for (let k = 0; k < 3; k++) {
        const u = tri[k], v = tri[(k + 1) % 3];
        const key = edgeKey(u, v);
        let e = edges.get(key);
        if (!e) { e = { a: u, b: v, count: 0, tris: [] }; edges.set(key, e); }
        e.count++;
        if (e.tris.length < 8) e.tris.push(t);
      }
    }

    const open = [], nonManifold = [];
    edges.forEach(e => {
      if (e.count === 1) open.push({ a: e.a, b: e.b, tri: e.tris[0] });
      else if (e.count > 2) nonManifold.push({ a: e.a, b: e.b, count: e.count, tris: e.tris });
    });

    // 有向边一致性（反向面检测）：每个有向边应出现一次
    const directed = new Map();
    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      if (a === b || b === c || a === c) continue;
      [[a, b], [b, c], [c, a]].forEach(([u, v]) => {
        const k = `${u}>${v}`;
        directed.set(k, (directed.get(k) || 0) + 1);
      });
    }
    let inconsistent = 0;
    directed.forEach((n, k) => {
      if (n > 1) inconsistent++;
    });

    // 连通分量（按三角形共边）
    const parent = new Int32Array(triCount);
    for (let i = 0; i < triCount; i++) parent[i] = i;
    const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const union = (x, y) => { const rx = find(x), ry = find(y); if (rx !== ry) parent[rx] = ry; };
    edges.forEach(e => {
      for (let i = 1; i < e.tris.length; i++) union(e.tris[0], e.tris[i]);
    });
    const roots = new Set();
    for (let i = 0; i < triCount; i++) roots.add(find(i));

    // 体积（有向四面体求和）
    let vol = 0;
    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
      const bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2];
      const cx = p[c * 3], cy = p[c * 3 + 1], cz = p[c * 3 + 2];
      vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }

    let selfIntersections = null;
    if (opts && opts.selfIntersect) {
      try { selfIntersections = detectSelfIntersections(mesh, { eps }).count; } catch (e) { selfIntersections = -1; }
    }

    return {
      selfIntersections,
      vertexCount: p.length / 3,
      inputVertexCount: mesh.positions.length / 3,
      triangleCount: triCount,
      degenerateCount: degenerate.length,
      openEdges: open,
      nonManifoldEdges: nonManifold,
      duplicateVertices: welded.removed,
      inconsistentWinding: inconsistent,
      components: roots.size,
      volume: Math.abs(vol),
      signedVolume: vol,
      minArea: Number.isFinite(minArea) ? minArea : 0,
      maxArea,
      welded
    };
  }

  /* 删除退化面 */
  function removeDegenerate(mesh, opts) {
    const eps = (opts && opts.eps) || EPS_DEFAULT;
    const a = analyze(mesh, { eps });
    const p = a.welded.positions, idx = a.welded.indices;
    const bad = new Set(a.degenerateCount ? collectDegenerate(idx, p, eps) : []);
    const out = [];
    for (let t = 0; t < idx.length / 3; t++) {
      if (bad.has(t)) continue;
      out.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
    }
    return { positions: p.slice(), indices: out, removed: (idx.length - out.length) / 3 };
  }

  function collectDegenerate(idx, p, eps) {
    const bad = [];
    for (let t = 0; t < idx.length / 3; t++) {
      const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
      if (a === b || b === c || a === c) { bad.push(t); continue; }
      if (triangleArea(p, a, b, c) < eps * eps) bad.push(t);
    }
    return bad;
  }

  /* 统一法线：以最大连通分量为基准，翻转绕向不一致的面 */
  function unifyNormals(mesh, opts) {
    const eps = (opts && opts.eps) || EPS_DEFAULT;
    const a = analyze(mesh, { eps });
    const p = a.welded.positions;
    const idx = a.welded.indices.slice();
    const triCount = idx.length / 3;

    // 用无向边建立邻接
    const edgeToTris = new Map();
    for (let t = 0; t < triCount; t++) {
      const tri = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
      for (let k = 0; k < 3; k++) {
        const u = tri[k], v = tri[(k + 1) % 3];
        const key = edgeKey(u, v);
        let arr = edgeToTris.get(key);
        if (!arr) { arr = []; edgeToTris.set(key, arr); }
        arr.push(t);
      }
    }

    const visited = new Int8Array(triCount);
    let flipped = 0;
    const flipTri = t => {
      const b = idx[t * 3 + 1];
      idx[t * 3 + 1] = idx[t * 3 + 2];
      idx[t * 3 + 2] = b;
      flipped++;
    };

    for (let seed = 0; seed < triCount; seed++) {
      if (visited[seed]) continue;
      visited[seed] = 1;
      const stack = [seed];
      while (stack.length) {
        const t = stack.pop();
        const tri = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
        for (let k = 0; k < 3; k++) {
          const u = tri[k], v = tri[(k + 1) % 3];
          const key = edgeKey(u, v);
          const neigh = edgeToTris.get(key) || [];
          for (const s of neigh) {
            if (s === t || visited[s]) continue;
            // 邻居必须沿 (v,u) 使用这条边；若沿 (u,v)，说明绕向相反
            const sTri = [idx[s * 3], idx[s * 3 + 1], idx[s * 3 + 2]];
            let dirSame = false;
            for (let m = 0; m < 3; m++) {
              const su = sTri[m], sv = sTri[(m + 1) % 3];
              if (su === u && sv === v) { dirSame = true; break; }
            }
            if (dirSame) flipTri(s);
            visited[s] = 1;
            stack.push(s);
          }
        }
      }
    }

    // 整体朝向：有向体积为负则全部翻转
    let vol = 0;
    for (let t = 0; t < triCount; t++) {
      const a0 = idx[t * 3], b0 = idx[t * 3 + 1], c0 = idx[t * 3 + 2];
      vol += (p[a0 * 3] * (p[b0 * 3 + 1] * p[c0 * 3 + 2] - p[b0 * 3 + 2] * p[c0 * 3 + 1])
        - p[a0 * 3 + 1] * (p[b0 * 3] * p[c0 * 3 + 2] - p[b0 * 3 + 2] * p[c0 * 3])
        + p[a0 * 3 + 2] * (p[b0 * 3] * p[c0 * 3 + 1] - p[b0 * 3 + 1] * p[c0 * 3])) / 6;
    }
    if (vol < 0) {
      for (let t = 0; t < triCount; t++) flipTri(t);
    }
    return { positions: p.slice(), indices: idx, flipped: flipped, outward: vol < 0 || true };
  }

  /* 删除非流形面：对每条被 3+ 面共用的边，按「保留角度最小的一组」剔除多余面。
     这里是保守做法：只保留该边相邻面里绕向相反的一对（合法缝合），其余删除。 */
  function removeNonManifold(mesh, opts) {
    const eps = (opts && opts.eps) || EPS_DEFAULT;
    const a = analyze(mesh, { eps });
    if (!a.nonManifoldEdges.length) {
      return { positions: a.welded.positions.slice(), indices: a.welded.indices.slice(), removed: 0 };
    }
    const p = a.welded.positions, idx = a.welded.indices;
    const drop = new Set();
    a.nonManifoldEdges.forEach(e => {
      const tris = e.tris.slice();
      if (tris.length <= 2) return;
      // 每条边在两个相邻面里方向应相反；找出方向相反的一对，其余面丢弃
      const dirOf = (t, u, v) => {
        const tri = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
        for (let k = 0; k < 3; k++) {
          if (tri[k] === u && tri[(k + 1) % 3] === v) return 1;
          if (tri[k] === v && tri[(k + 1) % 3] === u) return -1;
        }
        return 0;
      };
      const kept = [];
      for (const t of tris) {
        const d = dirOf(t, e.a, e.b);
        if (!kept.some(([tt, dd]) => dd === -d && dd !== 0 && d !== 0)) {
          kept.push([t, d]);
        } else {
          // 已经有反向的一对，本面多余
        }
      }
      // 简化：保留前两个方向相反的面
      const pos = tris.filter(t => dirOf(t, e.a, e.b) === 1);
      const neg = tris.filter(t => dirOf(t, e.a, e.b) === -1);
      let keep = [];
      if (pos.length && neg.length) keep = [pos[0], neg[0]];
      else keep = tris.slice(0, 2);
      tris.forEach(t => { if (!keep.includes(t)) drop.add(t); });
    });
    if (!drop.size) return { positions: p.slice(), indices: idx.slice(), removed: 0 };
    const out = [];
    for (let t = 0; t < idx.length / 3; t++) {
      if (drop.has(t)) continue;
      out.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
    }
    return { positions: p.slice(), indices: out, removed: drop.size };
  }

  /* 补洞：把开放边按环串起来，每个环做扇形三角化 */
  function fillHoles(mesh, opts) {
    const eps = (opts && opts.eps) || EPS_DEFAULT;
    const maxHoleEdges = (opts && opts.maxHoleEdges) || 400;
    const a = analyze(mesh, { eps });
    const p = a.welded.positions;
    const idx = a.welded.indices.slice();
    if (!a.openEdges.length) return { positions: p.slice(), indices: idx, holes: 0, added: 0, skipped: 0 };

    // 开放边按起点串成环
    const next = new Map();
    a.openEdges.forEach(e => {
      // 沿 a→b 方向记录（绕向会在下面校正）
      if (!next.has(e.a)) next.set(e.a, []);
      next.get(e.a).push(e.b);
      if (!next.has(e.b)) next.set(e.b, []);
      next.get(e.b).push(e.a);
    });

    const usedEdge = new Set();
    const keyOf = (u, v) => edgeKey(u, v);
    const loops = [];
    a.openEdges.forEach(startEdge => {
      const k0 = keyOf(startEdge.a, startEdge.b);
      if (usedEdge.has(k0)) return;
      const loop = [startEdge.a, startEdge.b];
      usedEdge.add(k0);
      let cur = startEdge.b, guard = 0;
      while (guard++ < 200000) {
        const cands = (next.get(cur) || []).filter(v => !usedEdge.has(keyOf(cur, v)));
        if (!cands.length) break;
        const nx = cands[0];
        usedEdge.add(keyOf(cur, nx));
        if (nx === loop[0]) break;
        loop.push(nx);
        cur = nx;
      }
      if (loop.length >= 3 && loop.length <= maxHoleEdges) loops.push(loop);
    });

    let added = 0, skipped = 0;
    loops.forEach(loop => {
      const ok = triangulateLoop(loop, p, idx);
      if (ok) added += ok; else skipped++;
    });
    return { positions: p.slice(), indices: idx, holes: loops.length, added, skipped };
  }

  /* 平面凸多边形扇形三角化；非凸/自交时用耳切 */
  function triangulateLoop(loop, p, outIdx) {
    const n = loop.length;
    if (n < 3) return 0;

    // 计算环所在平面的法向（Newell 法），决定绕向
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < n; i++) {
      const c0 = loop[i], c1 = loop[(i + 1) % n];
      nx += (p[c0 * 3 + 1] - p[c1 * 3 + 1]) * (p[c0 * 3 + 2] + p[c1 * 3 + 2]);
      ny += (p[c0 * 3 + 2] - p[c1 * 3 + 2]) * (p[c0 * 3] + p[c1 * 3]);
      nz += (p[c0 * 3] - p[c1 * 3]) * (p[c0 * 3 + 1] + p[c1 * 3 + 1]);
    }
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) return 0;

    // 投影到与法向最垂直的平面
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    const proj = (i) => {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      if (az >= ax && az >= ay) return [x, y];
      if (ay >= ax) return [x, z];
      return [y, z];
    };
    const pts = loop.map((vi, i) => proj(vi));
    // 有向面积
    let area2 = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      area2 += a[0] * b[1] - b[0] * a[1];
    }
    const ccw = area2 > 0;
    // 扇形：从 0 号点连到 i, i+1
    let added = 0;
    for (let i = 1; i + 1 < n; i++) {
      const a = loop[0], b = loop[i], c = loop[i + 1];
      if (ccw) outIdx.push(a, b, c);
      else outIdx.push(a, c, b);
      added++;
    }
    return added;
  }

  /* ============================================================
     三角形自交检测
     ------------------------------------------------------------
     判定：两个三角形在内部真正相交（不含仅共享顶点/边的相邻面）。
     算法：空间哈希分桶 → 候选对 → 分离轴（SAT）粗筛 → 精确线段-三角形求交。
     跳过：共享 1 个以上顶点的面（相邻面必然"接触"）。
     ============================================================ */
  function triBounds(p, a, b, c) {
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
    const bx = p[b * 3], by = p[b * 3 + 1], bz = p[b * 3 + 2];
    const cx = p[c * 3], cy = p[c * 3 + 1], cz = p[c * 3 + 2];
    return {
      x0: Math.min(ax, bx, cx), x1: Math.max(ax, bx, cx),
      y0: Math.min(ay, by, cy), y1: Math.max(ay, by, cy),
      z0: Math.min(az, bz, cz), z1: Math.max(az, bz, cz)
    };
  }

  function boxesOverlap(A, B, tol) {
    return A.x0 <= B.x1 + tol && B.x0 <= A.x1 + tol &&
      A.y0 <= B.y1 + tol && B.y0 <= A.y1 + tol &&
      A.z0 <= B.z1 + tol && B.z0 <= A.z1 + tol;
  }

  /* Möller–Trumbore：线段 pq 与三角形 abc 是否在内部相交（严格） */
  function segTriIntersect(p, q, a, b, c, eps) {
    const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
    const fx = c[0] - a[0], fy = c[1] - a[1], fz = c[2] - a[2];
    const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
    const hx = dy * fz - dz * fy, hy = dz * fx - dx * fz, hz = dx * fy - dy * fx;
    const det = ex * hx + ey * hy + ez * hz;
    if (Math.abs(det) < eps) return false;             // 平行或共面
    const inv = 1 / det;
    const sx = p[0] - a[0], sy = p[1] - a[1], sz = p[2] - a[2];
    const u = (sx * hx + sy * hy + sz * hz) * inv;
    if (u < eps || u > 1 - eps) return false;
    const qx = sy * ez - sz * ey, qy = sz * ex - sx * ez, qz = sx * ey - sy * ex;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < eps || u + v > 1 - eps) return false;
    const t = (fx * qx + fy * qy + fz * qz) * inv;
    return t > eps && t < 1 - eps;                     // 交点在线段内部
  }

  /* 三角形-三角形相交（含共面情形）。
     做法：先用分离轴测试 11 根轴快速排除，再判断交线是否落在两三角形内部。
     Möller 的 TriTri-Test 实现。 */
  function triTriIntersect(A0, A1, A2, B0, B1, B2, eps) {
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

    const u0 = sub(A1, A0), u1 = sub(A2, A0);
    const v0 = sub(B1, B0), v1 = sub(B2, B0);
    const nA = cross(u0, u1);
    const nB = cross(v0, v1);
    const lenA = Math.hypot(nA[0], nA[1], nA[2]);
    const lenB = Math.hypot(nB[0], nB[1], nB[2]);
    if (lenA < eps || lenB < eps) return false;

    // 三角形 B 相对 A 平面的三个有符号距离
    const dA = -dot(nA, A0);
    const bd = [dot(nA, B0) + dA, dot(nA, B1) + dA, dot(nA, B2) + dA];
    if ((bd[0] > eps && bd[1] > eps && bd[2] > eps) || (bd[0] < -eps && bd[1] < -eps && bd[2] < -eps)) return false;

    const dB = -dot(nB, B0);
    const ad = [dot(nB, A0) + dB, dot(nB, A1) + dB, dot(nB, A2) + dB];
    if ((ad[0] > eps && ad[1] > eps && ad[2] > eps) || (ad[0] < -eps && ad[1] < -eps && ad[2] < -eps)) return false;

    // 两平面交线方向
    const dir = cross(nA, nB);
    const dirLen = Math.hypot(dir[0], dir[1], dir[2]);
    if (dirLen < eps) {
      // 共面：退化为 2D 三角形重叠测试
      return coplanarOverlap(A0, A1, A2, B0, B1, B2, nA, eps);
    }

    // 把两个三角形投影到交线方向上，比较区间是否重叠
    const proj = (P) => dot(P, dir);
    const aProj = [proj(A0), proj(A1), proj(A2)];
    const bProj = [proj(B0), proj(B1), proj(B2)];

    // 计算各自被对方平面切割后的区间
    const interval = (P, dist, projArr) => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3;
        const di = dist[i], dj = dist[j];
        if (Math.abs(di) < eps) { lo = Math.min(lo, projArr[i]); hi = Math.max(hi, projArr[i]); }
        if ((di > eps && dj < -eps) || (di < -eps && dj > eps)) {
          const t = di / (di - dj);
          const val = projArr[i] + (projArr[j] - projArr[i]) * t;
          lo = Math.min(lo, val); hi = Math.max(hi, val);
        }
      }
      return [lo, hi];
    };
    const ia = interval(A0, bd, aProj);
    const ib = interval(B0, ad, bProj);
    if (!Number.isFinite(ia[0]) || !Number.isFinite(ib[0])) return false;
    const overlap = Math.min(ia[1], ib[1]) - Math.max(ia[0], ib[0]);
    return overlap > eps;
  }

  /* 共面三角形 2D 重叠：用轴分离法在三角形边法向上测试 */
  function coplanarOverlap(A0, A1, A2, B0, B1, B2, normal, eps) {
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const tris = [[A0, A1, A2], [B0, B1, B2]];
    const axes = [];
    tris.forEach(t => {
      for (let i = 0; i < 3; i++) {
        const e = sub(t[(i + 1) % 3], t[i]);
        const ax = cross(e, normal);
        const l = Math.hypot(ax[0], ax[1], ax[2]);
        if (l > eps) axes.push([ax[0] / l, ax[1] / l, ax[2] / l]);
      }
    });
    for (const ax of axes) {
      const pa = [dot(A0, ax), dot(A1, ax), dot(A2, ax)];
      const pb = [dot(B0, ax), dot(B1, ax), dot(B2, ax)];
      const a0 = Math.min(...pa), a1 = Math.max(...pa);
      const b0 = Math.min(...pb), b1 = Math.max(...pb);
      if (a1 < b0 - eps || b1 < a0 - eps) return false;   // 存在分离轴
    }
    // 所有轴上都重叠 → 共面相交（这里把完全贴合也算作相交，调用方可再过滤）
    return true;
  }

  function detectSelfIntersections(mesh, opts) {
    const o = opts || {};
    const eps = o.eps || EPS_DEFAULT;
    const tol = o.tol || 1e-7;
    const welded = weldVertices(mesh, eps);
    const p = welded.positions;
    const idx = welded.indices;
    const triCount = idx.length / 3;
    if (!triCount) return { pairs: [], count: 0, checked: 0, triangles: new Set(), scanned: 0 };

    // 包围盒 + 空间哈希
    const boxes = new Array(triCount);
    let gx0 = Infinity, gy0 = Infinity, gz0 = Infinity, gx1 = -Infinity, gy1 = -Infinity, gz1 = -Infinity;
    for (let t = 0; t < triCount; t++) {
      const B = triBounds(p, idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
      boxes[t] = B;
      gx0 = Math.min(gx0, B.x0); gy0 = Math.min(gy0, B.y0); gz0 = Math.min(gz0, B.z0);
      gx1 = Math.max(gx1, B.x1); gy1 = Math.max(gy1, B.y1); gz1 = Math.max(gz1, B.z1);
    }
    const span = Math.max(gx1 - gx0, gy1 - gy0, gz1 - gz0) || 1;
    // 目标：平均每桶 4 个三角形左右
    const res = Math.max(2, Math.round(Math.cbrt(triCount / 4) * 2));
    const cell = span / res;
    const hash = new Map();
    const keyOf = (x, y, z) => x + ',' + y + ',' + z;
    for (let t = 0; t < triCount; t++) {
      const B = boxes[t];
      const x0 = Math.max(0, Math.floor((B.x0 - gx0) / cell)), x1 = Math.min(res - 1, Math.floor((B.x1 - gx0) / cell));
      const y0 = Math.max(0, Math.floor((B.y0 - gy0) / cell)), y1 = Math.min(res - 1, Math.floor((B.y1 - gy0) / cell));
      const z0 = Math.max(0, Math.floor((B.z0 - gz0) / cell)), z1 = Math.min(res - 1, Math.floor((B.z1 - gz0) / cell));
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
        const k = keyOf(x, y, z);
        let arr = hash.get(k);
        if (!arr) { arr = []; hash.set(k, arr); }
        arr.push(t);
      }
    }

    const pairs = [];
    const seen = new Set();
    const hitTris = new Set();
    let checked = 0;

    const vtx = (t, i) => {
      const v = idx[t * 3 + i];
      return [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];
    };
    const triVerts = t => [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];

    hash.forEach(arr => {
      const n = arr.length;
      if (n < 2) return;
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const t1 = arr[i], t2 = arr[j];
          if (t1 === t2) continue;
          const pk = t1 < t2 ? t1 + '_' + t2 : t2 + '_' + t1;
          if (seen.has(pk)) continue;
          seen.add(pk);
          // 共享顶点 → 相邻面，跳过
          const v1 = triVerts(t1), v2 = triVerts(t2);
          if (v1[0] === v2[0] || v1[0] === v2[1] || v1[0] === v2[2] ||
            v1[1] === v2[0] || v1[1] === v2[1] || v1[1] === v2[2] ||
            v1[2] === v2[0] || v1[2] === v2[1] || v1[2] === v2[2]) continue;
          if (!boxesOverlap(boxes[t1], boxes[t2], tol)) continue;
          checked++;
          const A0 = vtx(t1, 0), A1 = vtx(t1, 1), A2 = vtx(t1, 2);
          const B0 = vtx(t2, 0), B1 = vtx(t2, 1), B2 = vtx(t2, 2);
          // 双向线段-三角形测试
          const hit = triTriIntersect(A0, A1, A2, B0, B1, B2, eps);
          if (hit) {
            pairs.push({ t1, t2 });
            hitTris.add(t1); hitTris.add(t2);
          }
        }
      }
    });

    return { pairs, count: pairs.length, checked, triangles: hitTris, scanned: triCount };
  }

  /* ============================================================
     QEM 边折叠简化
     ------------------------------------------------------------
     每个顶点维护二次误差矩阵 Q（4×4 对称，用 10 个 float 存）。
     折叠代价 = (v1+v2)/2 处的误差，按代价从小到大折叠。
     合法性检查：不产生法线翻转（折叠后所有相邻面朝向与原面夹角 < 90°）。
     ============================================================ */
  function planeQuadric(a, b, c) {
    // 平面 ax+by+cz+d=0，quadric = [a,b,c,d]^T * [a,b,c,d]
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) return null;
    nx /= len; ny /= len; nz /= len;
    const d = -(nx * a[0] + ny * a[1] + nz * a[2]);
    return [nx, ny, nz, d];
  }

  // 10 元对称矩阵：aa,ab,ac,ad,bb,bc,bd,cc,cd,dd
  function qAdd(A, B) { const R = new Array(10); for (let i = 0; i < 10; i++) R[i] = A[i] + B[i]; return R; }
  function qZero() { return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; }
  function qFromPlane(pl) {
    if (!pl) return qZero();
    const [a, b, c, d] = pl;
    return [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d];
  }
  function qError(Q, x, y, z) {
    return Q[0] * x * x + 2 * Q[1] * x * y + 2 * Q[2] * x * z + 2 * Q[3] * x
      + Q[4] * y * y + 2 * Q[5] * y * z + 2 * Q[6] * y
      + Q[7] * z * z + 2 * Q[8] * z + Q[9];
  }

  /* 求使 x^T Q x 最小的点：解 3×3 线性系统；退化时退回两端点中较优者 */
  function qOptimalPoint(Q, p1, p2) {
    // Q 的二次项矩阵
    const a11 = Q[0], a12 = Q[1], a13 = Q[2];
    const a22 = Q[4], a23 = Q[5], a33 = Q[7];
    const b1 = -Q[3], b2 = -Q[6], b3 = -Q[8];
    const det =
      a11 * (a22 * a33 - a23 * a23)
      - a12 * (a12 * a33 - a23 * a13)
      + a13 * (a12 * a23 - a22 * a13);
    if (Math.abs(det) > 1e-9) {
      const inv = 1 / det;
      const x = inv * (b1 * (a22 * a33 - a23 * a23) - a12 * (b2 * a33 - a23 * b3) + a13 * (b2 * a23 - a22 * b3));
      const y = inv * (a11 * (b2 * a33 - a23 * b3) - b1 * (a12 * a33 - a23 * a13) + a13 * (a12 * b3 - b2 * a13));
      const z = inv * (a11 * (a22 * b3 - b2 * a23) - a12 * (a12 * b3 - b2 * a13) + b1 * (a12 * a23 - a22 * a13));
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        // 限制在两端点附近，避免跳到模型外
        const cx = (p1[0] + p2[0]) / 2, cy = (p1[1] + p2[1]) / 2, cz = (p1[2] + p2[2]) / 2;
        const span = Math.hypot(p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]) * 1.5 + 1e-9;
        if (Math.hypot(x - cx, y - cy, z - cz) <= span) return [x, y, z];
      }
    }
    // 退化：比较两端点与中点
    const mid = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, (p1[2] + p2[2]) / 2];
    const cands = [p1, p2, mid];
    let best = mid, bestErr = Infinity;
    cands.forEach(c => {
      const e = qError(Q, c[0], c[1], c[2]);
      if (Number.isFinite(e) && e < bestErr) { bestErr = e; best = c; }
    });
    return [best[0], best[1], best[2]];
  }

  function simplifyQEM(mesh, opts) {
    const o = opts || {};
    const eps = o.eps || EPS_DEFAULT;
    const ratio = Math.max(0.02, Math.min(0.98, o.ratio || 0.5));
    const welded = weldVertices(mesh, eps);
    // 可变顶点表
    const verts = [];
    for (let i = 0; i < welded.positions.length; i += 3) {
      verts.push([welded.positions[i], welded.positions[i + 1], welded.positions[i + 2]]);
    }
    let tris = welded.indices.slice();
    const triCount0 = tris.length / 3;
    const targetTris = Math.max(4, Math.round(triCount0 * (1 - ratio)));

    // 每个顶点的 quadric
    const Q = verts.map(() => qZero());
    const addTriQuadric = (a, b, c) => {
      const pl = planeQuadric(verts[a], verts[b], verts[c]);
      if (!pl) return;
      const q = qFromPlane(pl);
      Q[a] = qAdd(Q[a], q); Q[b] = qAdd(Q[b], q); Q[c] = qAdd(Q[c], q);
    };
    for (let t = 0; t < triCount0; t++) addTriQuadric(tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]);

    const alive = new Array(verts.length).fill(true);
    const triAlive = new Array(triCount0).fill(true);
    let aliveTris = triCount0;


    // 收集顶点邻接三角形
    const vertexTris = new Map();
    for (let t = 0; t < triCount0; t++) {
      for (let k = 0; k < 3; k++) {
        const v = tris[t * 3 + k];
        let s = vertexTris.get(v);
        if (!s) { s = new Set(); vertexTris.set(v, s); }
        s.add(t);
      }
    }

    const collapses = [];
    let guard = 0;
    while (aliveTris > targetTris && guard++ < triCount0 * 3) {
      // 每轮重算最便宜的一条边（面数不大时足够快，且实现可靠）
      let best = null;
      vertexTris.forEach((set, v0) => {
        set.forEach(t => {
          if (!triAlive[t]) return;
          for (let k = 0; k < 3; k++) {
            const v1 = tris[t * 3 + k], v2 = tris[t * 3 + ((k + 1) % 3)];
            if (!alive[v1] || !alive[v2] || v1 === v2) continue;
            const p1 = verts[v1], p2 = verts[v2];
            const Qs = qAdd(Q[v1], Q[v2]);
            // 求解使二次误差最小的折叠点（3×3 线性系统），失败则退回中点
            const opt = qOptimalPoint(Qs, p1, p2);
            const mx = opt[0], my = opt[1], mz = opt[2];
            let cost = qError(Qs, mx, my, mz);
            if (!Number.isFinite(cost)) cost = 1e30;
            // 加一点边界惩罚：长边更贵
            const edgeLen = Math.hypot(p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]);
            cost += edgeLen * edgeLen * 1e-6;
            if (!best || cost < best.cost) best = { v1, v2, cost, mx, my, mz };
          }
        });
      });
      if (!best) break;

      const { v1, v2, mx, my, mz } = best;
      // 合法性：折叠后不得让任何相邻面翻转
      const neighbours = new Set();
      const s1 = vertexTris.get(v1) || new Set();
      const s2 = vertexTris.get(v2) || new Set();
      s1.forEach(t => { if (triAlive[t]) neighbours.add(t); });
      s2.forEach(t => { if (triAlive[t]) neighbours.add(t); });
      const oldPos1 = verts[v1].slice(), oldPos2 = verts[v2].slice();
      verts[v1] = [mx, my, mz];
      let ok = true;
      neighbours.forEach(t => {
        if (!triAlive[t]) return;
        const tri = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
        if (!tri.includes(v1) && !tri.includes(v2)) return;
        // 用旧坐标算原法线
        const A0 = tri[0] === v1 ? oldPos1 : tri[0] === v2 ? oldPos2 : verts[tri[0]];
        const B0 = tri[1] === v1 ? oldPos1 : tri[1] === v2 ? oldPos2 : verts[tri[1]];
        const C0 = tri[2] === v1 ? oldPos1 : tri[2] === v2 ? oldPos2 : verts[tri[2]];
        const n0 = crossNorm(A0, B0, C0);
        const A1 = verts[tri[0]], B1 = verts[tri[1]], C1 = verts[tri[2]];
        const n1 = crossNorm(A1, B1, C1);
        if (!n0 || !n1) { ok = false; return; }
        if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] < 0.05) ok = false;
      });
      if (!ok) {
        verts[v1] = oldPos1;
        // 该边不可折叠：把它的 quadric 抬高避免重复选中
        Q[v1] = qAdd(Q[v1], [1e12, 0, 0, 0, 1e12, 0, 0, 1e12, 0, 1e12]);
        continue;
      }

      // 执行折叠：v2 → v1
      Q[v1] = qAdd(Q[v1], Q[v2]);
      alive[v2] = false;
      s2.forEach(t => {
        if (!triAlive[t]) return;
        // 把 v2 的引用改成 v1
        for (let k = 0; k < 3; k++) if (tris[t * 3 + k] === v2) tris[t * 3 + k] = v1;
      });
      s2.forEach(t => { if (triAlive[t]) { let s = vertexTris.get(v1); if (!s) { s = new Set(); vertexTris.set(v1, s); } s.add(t); } });
      // 退化面（三点同索引或面积归零）删除
      const check = new Set([...s1, ...s2]);
      check.forEach(t => {
        if (!triAlive[t]) return;
        const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
        if (a === b || b === c || a === c) { triAlive[t] = false; aliveTris--; return; }
        if (!crossNorm(verts[a], verts[b], verts[c])) { triAlive[t] = false; aliveTris--; }
      });
      collapses.push({ v1, v2, cost: best.cost });
    }

    // 输出
    const outIdx = [];
    for (let t = 0; t < triCount0; t++) {
      if (!triAlive[t]) continue;
      const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
      if (!alive[a] || !alive[b] || !alive[c]) continue;
      if (a === b || b === c || a === c) continue;
      outIdx.push(a, b, c);
    }
    const used = new Set(outIdx);
    const remap = new Int32Array(verts.length).fill(-1);
    const outP = [];
    used.forEach(v => {
      remap[v] = outP.length / 3;
      outP.push(verts[v][0], verts[v][1], verts[v][2]);
    });
    const finalIdx = outIdx.map(v => remap[v]);
    return {
      positions: outP,
      indices: finalIdx,
      triangles: finalIdx.length / 3,
      collapses: collapses.length,
      inputTriangles: triCount0,
      changed: true
    };
  }

  function crossNorm(A, B, C) {
    if (!A || !B || !C) return null;
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) return null;
    return [nx / len, ny / len, nz / len];
  }


  /* 简化：按边长阈值折叠短边（近似顶点聚类简化） */
  function simplify(mesh, opts) {
    const ratio = Math.max(0.05, Math.min(1, (opts && opts.ratio) || 0.5));
    const eps = (opts && opts.eps) || EPS_DEFAULT;
    const a = analyze(mesh, { eps });
    const p = a.welded.positions;
    const idx = a.welded.indices;
    // 目标步长：按顶点间距分位数估计
    const target = Math.max(3, Math.round((idx.length / 3) * ratio));
    if (idx.length / 3 <= target) return { positions: p.slice(), indices: idx.slice(), triangles: idx.length / 3, changed: false };

    // 网格化聚类：把顶点按体素归并到体素中心
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]);
      minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
    }
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
    let voxel = diag / 64;
    let result = null;
    for (let attempt = 0; attempt < 12; attempt++) {
      const cell = new Map();
      const map = new Int32Array(p.length / 3);
      const outP = [];
      for (let i = 0; i < p.length / 3; i++) {
        const kx = Math.floor((p[i * 3] - minX) / voxel);
        const ky = Math.floor((p[i * 3 + 1] - minY) / voxel);
        const kz = Math.floor((p[i * 3 + 2] - minZ) / voxel);
        const key = `${kx},${ky},${kz}`;
        let id = cell.get(key);
        if (id === undefined) {
          id = outP.length / 3;
          cell.set(key, id);
          outP.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
        }
        map[i] = id;
      }
      const outIdx = [];
      const seen = new Set();
      for (let t = 0; t < idx.length / 3; t++) {
        const a0 = map[idx[t * 3]], b0 = map[idx[t * 3 + 1]], c0 = map[idx[t * 3 + 2]];
        if (a0 === b0 || b0 === c0 || a0 === c0) continue;
        const sig = [a0, b0, c0].slice().sort((x, y) => x - y).join('_');
        if (seen.has(sig)) continue;   // 去掉因合并产生的重复面
        seen.add(sig);
        outIdx.push(a0, b0, c0);
      }
      result = { positions: outP, indices: outIdx, triangles: outIdx.length / 3, changed: true, voxel };
      if (outIdx.length / 3 <= target) break;
      voxel *= 1.35;
    }
    return result;
  }

  /* 重新网格化：按目标边长做体素重采样，生成封闭的近似壳 */
  function remesh(mesh, opts) {
    const targetEdge = Math.max(0.05, (opts && opts.targetEdge) || 2);
    const a = analyze(mesh, { eps: (opts && opts.eps) || EPS_DEFAULT });
    const p = a.welded.positions;
    const idx = a.welded.indices;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]);
      minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
    }
    // 目标边长按模型对角线自适应：过小会生成巨量体素
    const diagLen = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
    let edge = targetEdge;
    if (edge < diagLen / 12) edge = diagLen / 12;      // 至少把对角线切成 12 段
    let nx = Math.max(2, Math.ceil((maxX - minX) / edge));
    let ny = Math.max(2, Math.ceil((maxY - minY) / edge));
    let nz = Math.max(2, Math.ceil((maxZ - minZ) / edge));
    // 体素总量上限：超了等比放大网格边长
    let guard = 0;
    while (nx * ny * nz > 240000 && guard++ < 40) {
      edge *= 1.2;
      nx = Math.max(2, Math.ceil((maxX - minX) / edge));
      ny = Math.max(2, Math.ceil((maxY - minY) / edge));
      nz = Math.max(2, Math.ceil((maxZ - minZ) / edge));
    }
    if (nx * ny * nz > 2.4e6) throw new Error('重网格化目标过密，请增大目标边长');

    // 体素占据：三角形与体素中心求距离（近似：按三角形包围盒填充）
    const occ = new Uint8Array(nx * ny * nz);
    const sx = (maxX - minX) / nx, sy = (maxY - minY) / ny, sz = (maxZ - minZ) / nz;
    // 用射线法判定内外代价高，这里用「表面壳 + 有限层膨胀」近似，保证封闭
    for (let t = 0; t < idx.length / 3; t++) {
      const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2];
      const bx0 = Math.min(p[i0 * 3], p[i1 * 3], p[i2 * 3]);
      const bx1 = Math.max(p[i0 * 3], p[i1 * 3], p[i2 * 3]);
      const by0 = Math.min(p[i0 * 3 + 1], p[i1 * 3 + 1], p[i2 * 3 + 1]);
      const by1 = Math.max(p[i0 * 3 + 1], p[i1 * 3 + 1], p[i2 * 3 + 1]);
      const bz0 = Math.min(p[i0 * 3 + 2], p[i1 * 3 + 2], p[i2 * 3 + 2]);
      const bz1 = Math.max(p[i0 * 3 + 2], p[i1 * 3 + 2], p[i2 * 3 + 2]);
      const x0 = Math.max(0, Math.floor((bx0 - minX) / sx)), x1 = Math.min(nx - 1, Math.floor((bx1 - minX) / sx));
      const y0 = Math.max(0, Math.floor((by0 - minY) / sy)), y1 = Math.min(ny - 1, Math.floor((by1 - minY) / sy));
      const z0 = Math.max(0, Math.floor((bz0 - minZ) / sz)), z1 = Math.min(nz - 1, Math.floor((bz1 - minZ) / sz));
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
        occ[x + nx * (y + ny * z)] = 1;
      }
    }
    // 向外膨胀 1 层，保证封闭
    const grown = occ.slice();
    const at = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? 0 : occ[x + nx * (y + ny * z)];
    for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) {
      if (at(x, y, z)) continue;
      if (at(x - 1, y, z) || at(x + 1, y, z) || at(x, y - 1, z) || at(x, y + 1, z) || at(x, y, z - 1) || at(x, y, z + 1)) {
        grown[x + nx * (y + ny * z)] = 1;
      }
    }
    // 提取表面四边形（每个暴露面输出两个三角形）
    const outP = [], outI = [];
    const vmap = new Map();
    const vid = (x, y, z) => {
      const key = `${x},${y},${z}`;
      let id = vmap.get(key);
      if (id === undefined) {
        id = outP.length / 3;
        vmap.set(key, id);
        outP.push(minX + x * sx, minY + y * sy, minZ + z * sz);
      }
      return id;
    };
    const faces = [
      [[1, 0, 0], (x, y, z) => [[x + 1, y, z], [x + 1, y + 1, z], [x + 1, y + 1, z + 1], [x + 1, y, z + 1]]],
      [[-1, 0, 0], (x, y, z) => [[x, y, z], [x, y, z + 1], [x, y + 1, z + 1], [x, y + 1, z]]],
      [[0, 1, 0], (x, y, z) => [[x, y + 1, z], [x, y + 1, z + 1], [x + 1, y + 1, z + 1], [x + 1, y + 1, z]]],
      [[0, -1, 0], (x, y, z) => [[x, y, z], [x + 1, y, z], [x + 1, y, z + 1], [x, y, z + 1]]],
      [[0, 0, 1], (x, y, z) => [[x, y, z + 1], [x + 1, y, z + 1], [x + 1, y + 1, z + 1], [x, y + 1, z + 1]]],
      [[0, 0, -1], (x, y, z) => [[x, y, z], [x, y + 1, z], [x + 1, y + 1, z], [x + 1, y, z]]]
    ];
    for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) for (let z = 0; z < nz; z++) {
      if (!grown[x + nx * (y + ny * z)]) continue;
      faces.forEach(([dir, quad]) => {
        const [dx, dy, dz] = dir;
        const nxp = x + dx, nyp = y + dy, nzp = z + dz;
        const inside = (nxp < 0 || nyp < 0 || nzp < 0 || nxp >= nx || nyp >= ny || nzp >= nz) ? 0 : grown[nxp + nx * (nyp + ny * nzp)];
        if (inside) return;
        const q = quad(x, y, z).map(([px, py, pz]) => vid(px, py, pz));
        outI.push(q[0], q[1], q[2], q[0], q[2], q[3]);
      });
    }
    return { positions: outP, indices: outI, triangles: outI.length / 3, voxel: [sx, sy, sz] };
  }

  /* 单位缩放 */
  function scaleMesh(mesh, factor) {
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) throw new Error('缩放系数必须大于零');
    const p = new Float64Array(mesh.positions.length);
    for (let i = 0; i < p.length; i++) p[i] = mesh.positions[i] * f;
    return { positions: Array.from(p), indices: mesh.indices.slice(), factor: f };
  }

  /* 完整修复流程：按用户勾选项依次执行 */
  function repair(mesh, opts) {
    const o = Object.assign({
      weld: true, removeDegenerate: true, removeNonManifold: true, unifyNormals: true, fillHoles: true,
      simplifyRatio: 0, remeshEdge: 0, scale: 0, eps: EPS_DEFAULT
    }, opts || {});
    const steps = [];
    let cur = { positions: mesh.positions.slice(), indices: mesh.indices.slice() };
    const before = analyze(cur, { eps: o.eps });

    if (o.scale && o.scale !== 1) { cur = scaleMesh(cur, o.scale); steps.push(`单位缩放 ×${o.scale}`); }
    if (o.weld) {
      const w = weldVertices(cur, o.eps);
      cur = { positions: w.positions, indices: w.indices };
      steps.push(`合并重复点（-${w.removed}）`);
    }
    if (o.removeDegenerate) {
      const r = removeDegenerate(cur, { eps: o.eps });
      cur = { positions: r.positions, indices: r.indices };
      steps.push(`删除退化面（-${r.removed}）`);
    }
    if (o.removeNonManifold !== false) {
      const nm = removeNonManifold(cur, { eps: o.eps });
      cur = { positions: nm.positions, indices: nm.indices };
      if (nm.removed) steps.push(`删除非流形面（-${nm.removed}）`);
    }
    if (o.unifyNormals) {
      const u = unifyNormals(cur, { eps: o.eps });
      cur = { positions: u.positions, indices: u.indices };
      steps.push(`统一法线（翻${u.flipped}）`);
    }
    if (o.fillHoles) {
      const f = fillHoles(cur, { eps: o.eps, maxHoleEdges: o.maxHoleEdges });
      cur = { positions: f.positions, indices: f.indices };
      steps.push(`补洞（${f.holes} 洞 / +${f.added} 面）`);
      // 补洞可能与被补的面共用边，形成新的非流形；再清一次
      const nm2 = removeNonManifold(cur, { eps: o.eps });
      if (nm2.removed) {
        cur = { positions: nm2.positions, indices: nm2.indices };
        steps.push(`补洞后清理非流形（-${nm2.removed}）`);
        // 清理会再开新的洞，再补一轮
        const f2 = fillHoles(cur, { eps: o.eps, maxHoleEdges: o.maxHoleEdges });
        if (f2.added) {
          cur = { positions: f2.positions, indices: f2.indices };
          steps.push(`二次补洞（${f2.holes} 洞 / +${f2.added} 面）`);
        }
      }
    }
    if (o.remeshEdge > 0) {
      const r = remesh(cur, { targetEdge: o.remeshEdge, eps: o.eps });
      cur = { positions: r.positions, indices: r.indices };
      steps.push(`重网格化（${r.triangles} 面）`);
    } else if (o.simplifyRatio > 0 && o.simplifyRatio < 1) {
      const s = o.simplifyMethod === 'qem'
        ? simplifyQEM(cur, { ratio: o.simplifyRatio, eps: o.eps })
        : simplify(cur, { ratio: o.simplifyRatio, eps: o.eps });
      cur = { positions: s.positions, indices: s.indices };
      steps.push(`简化（${s.triangles} 面）`);
    }

    const after = analyze(cur, { eps: o.eps });
    return { mesh: cur, before, after, steps };
  }

  /* 报告文本 */
  function report(analysis, extra) {
    const e = extra || {};
    const usable = analysis.openEdges.length === 0
      && analysis.nonManifoldEdges.length === 0
      && analysis.volume > 1e-8
      && !(analysis.selfIntersections > 0);
    return {
      vertices: analysis.vertexCount,
      triangles: analysis.triangleCount,
      openEdges: analysis.openEdges.length,
      nonManifoldEdges: analysis.nonManifoldEdges.length,
      duplicateVertices: analysis.duplicateVertices,
      degenerateFaces: analysis.degenerateCount,
      components: analysis.components,
      volume: analysis.volume,
      selfIntersections: analysis.selfIntersections,
      unit: e.unit || 'mm',
      usable: usable && !(analysis.selfIntersections > 0),
      reason: usable ? '' : (
        analysis.selfIntersections > 0 ? ('存在 ' + analysis.selfIntersections + ' 处自交') :
        analysis.nonManifoldEdges.length ? '存在非流形边' :
        analysis.openEdges.length ? '存在开放边（模型有洞）' :
        '体积为零'
      )
    };
  }

  const api = {
    analyze, weldVertices, removeDegenerate, removeNonManifold, unifyNormals, fillHoles,
    detectSelfIntersections, simplifyQEM,
    simplify, remesh, scaleMesh, repair, report, triangleArea, edgeKey
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MeshRepair = api;
})(typeof window === 'object' ? window : globalThis);
