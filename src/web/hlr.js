/* ============================================================
   hlr.js — 隐藏线消除（基于流形网格的索引拓扑）
   ------------------------------------------------------------
   相比上一版按位置量化去重的做法，这版直接利用 manifold 网格
   的索引：每个顶点是唯一 id，每条边由 (min,max) 索引对表示，
   流形保证每条边恰好两个面共享 → 边表天然正确，不会有断线。

   流程：
     1. 收集世界坐标三角面（含顶点 id）
     2. 建边表：edge → [faceA, faceB]
     3. 筛边：折角（二面角 > CREASE）或轮廓（两面朝向相反）
     4. 建深度缓冲（正交投影，逐像素最近深度）
     5. 逐边采样，比较深度 → 可见 / 隐藏
     6. 隐藏段若与可见段重合则丢弃（实线优先）
   ============================================================ */
(function (global) {
  'use strict';

  const CREASE = 12 * Math.PI / 180;   // 折角阈值
  const SIL_DOT = 0.02;                // 轮廓判定：法线与视线夹角接近 90°

  /* ---------- 把场景里的 mesh 汇总成三角面列表 ---------- */
  function collect(meshes) {
    const verts = [];       // [x,y,z] 扁平数组
    const tris = [];        // [i0,i1,i2]
    let base = 0;

    meshes.forEach(mesh => {
      if (!mesh || !mesh.visible) return;
      mesh.updateWorldMatrix(true, false);
      const g = mesh.geometry;
      const m = mesh.matrixWorld.elements;
      const pos = g.attributes.position;
      const idx = g.index;
      const count = idx ? idx.count : pos.count;

      // 顶点变换到世界坐标
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        verts.push(
          m[0] * x + m[4] * y + m[8] * z + m[12],
          m[1] * x + m[5] * y + m[9] * z + m[13],
          m[2] * x + m[6] * y + m[10] * z + m[14]
        );
      }
      // 三角面索引
      for (let i = 0; i < count; i += 3) {
        const a = idx ? idx.getX(i) : i;
        const b = idx ? idx.getX(i + 1) : i + 1;
        const c = idx ? idx.getX(i + 2) : i + 2;
        tris.push([base + a, base + b, base + c]);
      }
      base += pos.count;
    });

    return { verts, tris, nv: base };
  }

  /* ---------- 面法线 ---------- */
  function faceNormal(V, t) {
    const ax = V[t[0] * 3], ay = V[t[0] * 3 + 1], az = V[t[0] * 3 + 2];
    const bx = V[t[1] * 3], by = V[t[1] * 3 + 1], bz = V[t[1] * 3 + 2];
    const cx = V[t[2] * 3], cy = V[t[2] * 3 + 1], cz = V[t[2] * 3 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) return null;
    return [nx / len, ny / len, nz / len];
  }

  /* ---------- 建边表 ---------- */
  function buildEdges(V, tris, viewDir) {
    const normals = new Array(tris.length);
    for (let i = 0; i < tris.length; i++) normals[i] = faceNormal(V, tris[i]);

    // edgeKey -> { a, b, f: [面索引...] }
    const map = new Map();
    const push = (i0, i1, f) => {
      const a = Math.min(i0, i1), b = Math.max(i0, i1);
      const k = a * 4194304 + b;   // 顶点数 < 4M 时无碰撞
      let e = map.get(k);
      if (!e) { e = { a, b, f: [] }; map.set(k, e); }
      e.f.push(f);
    };
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      if (!normals[i]) continue;
      push(t[0], t[1], i);
      push(t[1], t[2], i);
      push(t[2], t[0], i);
    }

    const out = [];
    const [dx, dy, dz] = viewDir;
    map.forEach(e => {
      // 流形网格每条边恰好两面。若 >2 说明有重合面，取前两个
      const n0 = normals[e.f[0]];
      if (!n0) return;

      if (e.f.length < 2) {
        // 开放边（理论上不该有）。法线接近垂直于视线时当作轮廓保留
        if (Math.abs(n0[0] * dx + n0[1] * dy + n0[2] * dz) < SIL_DOT) {
          out.push({ a: e.a, b: e.b, silhouette: true });
        }
        return;
      }

      const n1 = normals[e.f[1]];
      if (!n1) return;

      const dot = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
      const ang = Math.acos(Math.max(-1, Math.min(1, dot)));
      if (ang > CREASE) {
        out.push({ a: e.a, b: e.b, silhouette: false });
        return;
      }
      // 轮廓：一面朝前、一面朝后
      const f0 = n0[0] * dx + n0[1] * dy + n0[2] * dz;
      const f1 = n1[0] * dx + n1[1] * dy + n1[2] * dz;
      if ((f0 > 0) !== (f1 > 0)) {
        out.push({ a: e.a, b: e.b, silhouette: true });
      }
    });
    return out;
  }

  /* ---------- 深度缓冲 ----------
     view: { axis, sign, hx, hy, flipH, flipV }
     axis = 深度轴；hx/hy = 屏幕横/纵对应的世界轴
  */
  function depthBuffer(V, tris, view, N, pad) {
    const ax = view.axis, hx = view.hx, hy = view.hy;
    // 求投影包围盒
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    let d0 = Infinity, d1 = -Infinity;
    const nv = V.length / 3;
    for (let i = 0; i < nv; i++) {
      const u = V[i * 3 + hx] * (view.flipH || 1);
      const v = V[i * 3 + hy] * (view.flipV || 1);
      const d = V[i * 3 + ax] * view.sign;
      if (u < u0) u0 = u; if (u > u1) u1 = u;
      if (v < v0) v0 = v; if (v > v1) v1 = v;
      if (d < d0) d0 = d; if (d > d1) d1 = d;
    }
    const su = Math.max(1e-6, u1 - u0), sv = Math.max(1e-6, v1 - v0);
    const span = Math.max(su, sv) + pad * 2;
    const cu = (u, v) => [
      ((u - u0 + pad) / span) * (N - 1),
      ((v - v0 + pad) / span) * (N - 1)
    ];

    const grid = new Float32Array(N * N).fill(Infinity);
    const depthOf = i => -V[i * 3 + ax] * view.sign;   // 越小越近

    for (let t = 0; t < tris.length; t++) {
      const T = tris[t];
      const P = T.map(i => {
        const [x, y] = cu(V[i * 3 + hx] * (view.flipH || 1), V[i * 3 + hy] * (view.flipV || 1));
        return { x, y, z: depthOf(i) };
      });
      const minX = Math.max(0, Math.floor(Math.min(P[0].x, P[1].x, P[2].x)));
      const maxX = Math.min(N - 1, Math.ceil(Math.max(P[0].x, P[1].x, P[2].x)));
      const minY = Math.max(0, Math.floor(Math.min(P[0].y, P[1].y, P[2].y)));
      const maxY = Math.min(N - 1, Math.ceil(Math.max(P[0].y, P[1].y, P[2].y)));
      if (maxX < minX || maxY < minY) continue;

      const den = (P[1].y - P[2].y) * (P[0].x - P[2].x) + (P[2].x - P[1].x) * (P[0].y - P[2].y);
      if (Math.abs(den) < 1e-12) continue;

      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5, py = y + 0.5;
          const l0 = ((P[1].y - P[2].y) * (px - P[2].x) + (P[2].x - P[1].x) * (py - P[2].y)) / den;
          const l1 = ((P[2].y - P[0].y) * (px - P[2].x) + (P[0].x - P[2].x) * (py - P[2].y)) / den;
          const l2 = 1 - l0 - l1;
          if (l0 < -0.003 || l1 < -0.003 || l2 < -0.003) continue;
          const z = l0 * P[0].z + l1 * P[1].z + l2 * P[2].z;
          const gi = y * N + x;
          if (z < grid[gi]) grid[gi] = z;
        }
      }
    }

    return {
      grid, N, span, u0, v0, pad, cu, depthOf,
      eps: span * 0.010,
      proj(i) {
        return cu(V[i * 3 + hx] * (view.flipH || 1), V[i * 3 + hy] * (view.flipV || 1));
      }
    };
  }

  /* ---------- 逐边分类 ---------- */
  function classify(V, edges, db, view) {
    const { grid, N, proj, depthOf, eps } = db;
    const SEG = 32;                 // 采样越密，可见/隐藏的分界越准
    const out = [];

    const lerp = (A, B, t) => [
      A[0] + (B[0] - A[0]) * t,
      A[1] + (B[1] - A[1]) * t,
      A[2] + (B[2] - A[2]) * t
    ];
    const projRaw = (p) => db.cu(
      p[view.hx] * (view.flipH || 1),
      p[view.hy] * (view.flipV || 1)
    );
    const hiddenAtP = (p, tol) => {
      const [x, y] = projRaw(p);
      const xi = Math.max(0, Math.min(N - 1, Math.round(x)));
      const yi = Math.max(0, Math.min(N - 1, Math.round(y)));
      let gz = -Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = xi + dx, ny = yi + dy;
          if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
          const z = grid[ny * N + nx];
          if (z !== Infinity && z > gz) gz = z;
        }
      }
      if (gz === -Infinity) return false;
      return gz < (-p[view.axis] * view.sign) - tol;
    };

    edges.forEach(e => {
      const A = [V[e.a * 3], V[e.a * 3 + 1], V[e.a * 3 + 2]];
      const B = [V[e.b * 3], V[e.b * 3 + 1], V[e.b * 3 + 2]];
      // 轮廓边（曲面转向线）通常是外轮廓，遮挡容差放宽到 4 倍：
      // 否则圆环顶面之类的边缘会被内表面误判成"被挡住"，线就淡掉了
      const tol = e.silhouette ? eps * 4 : eps * 1.6;

      const flags = [];
      for (let i = 0; i <= SEG; i++) {
        const p = lerp(A, B, i / SEG);
        flags.push(hiddenAtP(p, tol));
      }
      // 合并连续同状态段；很短的隐藏段（<2 个采样）直接并回可见，
      // 避免在可见线上打出零碎的虚线点
      let start = 0;
      const flush = (s0, s1, hid) => {
        if (s1 - s0 < 1) return;
        if (hid && (s1 - s0) <= 1) hid = false;
        out.push({
          a: lerp(A, B, s0 / SEG),
          b: lerp(A, B, s1 / SEG),
          hidden: hid
        });
      };
      for (let i = 1; i <= SEG; i++) {
        if (flags[i] !== flags[start]) {
          flush(start, i, flags[start]);
          start = i;
        }
      }
      flush(start, SEG, flags[start]);
    });

    return out.filter(s => {
      const d = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]);
      return d > 1e-7;
    });
  }

  /* ---------- 对外主入口 ---------- */
  const HLR = {
    CREASE,
    collect,
    buildEdges,
    depthBuffer,
    classify,

    /* 一次算完三视图
       meshes: THREE.Mesh[]
       views : { front: {...}, left: {...}, top: {...} }
       返回   : { front: segs[], left: segs[], top: segs[] }
    */
    run(meshes, views, opts = {}) {
      const N = opts.N || 640;
      const padRatio = opts.pad || 0.04;
      const { verts: V, tris } = collect(meshes);
      if (!tris.length) return null;

      const result = { _verts: V, _tris: tris };
      Object.keys(views).forEach(k => {
        const view = views[k];
        const dir = [0, 0, 0];
        dir[view.axis] = view.sign;
        const edges = buildEdges(V, tris, dir);
        // 深度缓冲用的投影包围盒要先算，pad 依赖它
        const bb = boundsOf(V, view);
        const pad = Math.max(bb.su, bb.sv) * padRatio;
        const db = depthBuffer(V, tris, view, N, pad);
        result[k] = { segs: classify(V, edges, db, view), db };
      });
      return result;
    },

    /* 投影包围盒（供尺寸标注与辅助线用） */
    boundsOf(V, view) {
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      const nv = V.length / 3;
      for (let i = 0; i < nv; i++) {
        const u = V[i * 3 + view.hx] * (view.flipH || 1);
        const v = V[i * 3 + view.hy] * (view.flipV || 1);
        if (u < u0) u0 = u; if (u > u1) u1 = u;
        if (v < v0) v0 = v; if (v > v1) v1 = v;
      }
      return { u0, u1, v0, v1, su: u1 - u0, sv: v1 - v0 };
    }
  };

  // 内部函数挂到局部名，供 run 使用（保持 HLR.boundsOf 与内部一致）
  const boundsOf = HLR.boundsOf.bind(HLR);

  global.HLR = HLR;
})(window);
