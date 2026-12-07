/* 选择系统：子对象（面/边/顶点）拾取、框选、过滤器、选择历史。
   纯逻辑，无 DOM / 无 Three.js，便于 Node 单测。

   坐标约定：屏幕坐标由调用方提供（已转成视图内的 0..1 归一化或像素），
   本模块只负责几何判定与选择集运算。
*/
(function (root) {
  'use strict';

  /* ---------- 选择模式 ---------- */
  const MODE = { OBJECT: 'object', FACE: 'face', EDGE: 'edge', VERTEX: 'vertex' };

  /* ---------- 选择集 ---------- */
  function createSelection() {
    return { mode: MODE.OBJECT, items: [], primary: null };
  }

  function keyOf(mode, item) {
    if (mode === MODE.OBJECT) return 'o:' + item;
    return `${mode}:${item.meshId}:${item.index}`;
  }

  function has(sel, item) {
    const k = keyOf(sel.mode, item);
    return sel.items.some(x => keyOf(sel.mode, x) === k);
  }

  /* 加入选择；additive=false 时先清空。返回新选择集（不修改输入）。 */
  function pick(sel, item, opts) {
    const o = opts || {};
    const next = { mode: sel.mode, items: sel.items.slice(), primary: item };
    const k = keyOf(sel.mode, item);
    if (o.toggle) {
      const i = next.items.findIndex(x => keyOf(sel.mode, x) === k);
      if (i >= 0) {
        next.items.splice(i, 1);
        next.primary = next.items.length ? next.items[next.items.length - 1] : null;
      } else {
        next.items.push(item);
      }
      return next;
    }
    if (o.additive) {
      if (!next.items.some(x => keyOf(sel.mode, x) === k)) next.items.push(item);
      return next;
    }
    next.items = [item];
    return next;
  }

  /* 范围选择：在已有选择的基础上，把 [fromIndex..toIndex] 全选进来（Shift 连选） */
  function rangeSelect(sel, all, fromItem, toItem, opts) {
    const o = opts || {};
    const idxOf = it => all.findIndex(a => keyOf(sel.mode, a) === keyOf(sel.mode, it));
    const a = idxOf(fromItem), b = idxOf(toItem);
    if (a < 0 || b < 0) return pick(sel, toItem, o);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const slice = all.slice(lo, hi + 1);
    const next = { mode: sel.mode, items: o.additive ? sel.items.slice() : [], primary: toItem };
    slice.forEach(it => {
      if (!next.items.some(x => keyOf(sel.mode, x) === keyOf(sel.mode, it))) next.items.push(it);
    });
    return next;
  }

  function clear(sel) { return { mode: sel.mode, items: [], primary: null }; }

  function setMode(sel, mode) {
    return { mode: mode, items: [], primary: null };
  }

  /* ---------- 过滤器 ---------- */
  /* filters: { kinds:Set|null, visibleOnly:bool, lockedExcept:Set|null } */
  function makeFilter(opts) {
    const o = opts || {};
    return {
      kinds: o.kinds && o.kinds.length ? new Set(o.kinds) : null,
      visibleOnly: !!o.visibleOnly,
      skipLocked: !!o.skipLocked
    };
  }

  function passes(obj, filter) {
    if (!filter) return true;
    if (filter.visibleOnly && !obj.visible) return false;
    if (filter.skipLocked && obj.locked) return false;
    if (filter.kinds && !filter.kinds.has(obj.kind)) return false;
    return true;
  }

  /* ---------- 屏幕空间拾取 ---------- */
  /* 点选：在候选集合里找距离最近的（屏幕距离小于 tol） */
  function pickNearest(candidates, px, py, tol) {
    let best = null, bestD = tol == null ? Infinity : tol;
    candidates.forEach(c => {
      if (!c.screen) return;
      const d = Math.hypot(c.screen[0] - px, c.screen[1] - py);
      if (d < bestD) { bestD = d; best = c; }   // 严格小于：并列时保留靠前的元素
    });
    return best;
  }

  /* 框选：矩形与元素的屏幕包围盒相交即选中（crossing），
     或要求完全包含（window）。 */
  function pickRect(candidates, rect, opts) {
    const o = opts || {};
    const crossing = o.mode !== 'window';
    const x0 = Math.min(rect.x0, rect.x1), x1 = Math.max(rect.x0, rect.x1);
    const y0 = Math.min(rect.y0, rect.y1), y1 = Math.max(rect.y0, rect.y1);
    const out = [];
    candidates.forEach(c => {
      const b = c.bbox;
      if (!b) return;
      const inside = b.x0 >= x0 && b.x1 <= x1 && b.y0 >= y0 && b.y1 <= y1;
      const intersect = !(b.x1 < x0 || b.x0 > x1 || b.y1 < y0 || b.y0 > y1);
      if (crossing ? intersect : inside) out.push(c);
    });
    return out;
  }

  /* ---------- 选择历史 ---------- */
  function createHistory(limit) {
    return { stack: [], limit: limit || 30, index: -1 };
  }
  function push(h, sel) {
    // 去掉与当前相同的连续记录，避免 Ctrl 抖动塞满
    const sig = sel.mode + '|' + sel.items.map(i => keyOf(sel.mode, i)).sort().join(',');
    if (h.index >= 0) {
      const cur = h.stack[h.index];
      if (cur && cur.sig === sig) return h;
    }
    h.stack = h.stack.slice(0, h.index + 1);
    h.stack.push({ sel: { mode: sel.mode, items: sel.items.slice(), primary: sel.primary }, sig });
    if (h.stack.length > h.limit) h.stack.shift();
    h.index = h.stack.length - 1;
    return h;
  }
  function undo(h) {
    if (h.index <= 0) return null;
    h.index--;
    return h.stack[h.index].sel;
  }
  function redo(h) {
    if (h.index < 0 || h.index >= h.stack.length - 1) return null;
    h.index++;
    return h.stack[h.index].sel;
  }

  /* ---------- 从网格生成可拾取元素 ---------- */
  /* 为网格生成边与顶点的唯一列表（顶点按坐标焊接） */
  function buildElements(mesh, opts) {
    const o = opts || {};
    const eps = o.eps || 1e-6;
    const pos = mesh.positions, idx = mesh.indices;
    const weld = new Map();
    const remap = new Int32Array(pos.length / 3);
    const verts = [];
    for (let i = 0; i < remap.length; i++) {
      const k = `${Math.round(pos[i * 3] / eps)},${Math.round(pos[i * 3 + 1] / eps)},${Math.round(pos[i * 3 + 2] / eps)}`;
      let id = weld.get(k);
      if (id === undefined) {
        id = verts.length;
        weld.set(k, id);
        verts.push({ index: id, position: [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], faces: [] });
      }
      remap[i] = id;
    }
    const edges = new Map();
    const faces = [];
    for (let t = 0; t < idx.length / 3; t++) {
      const a = remap[idx[t * 3]], b = remap[idx[t * 3 + 1]], c = remap[idx[t * 3 + 2]];
      if (a === b || b === c || a === c) continue;
      const f = { index: faces.length, verts: [a, b, c] };
      faces.push(f);
      verts[a].faces.push(f.index); verts[b].faces.push(f.index); verts[c].faces.push(f.index);
      [[a, b], [b, c], [c, a]].forEach(([u, v]) => {
        const k = u < v ? `${u}_${v}` : `${v}_${u}`;
        let e = edges.get(k);
        if (!e) { e = { index: edges.size, a: Math.min(u, v), b: Math.max(u, v), faces: [] }; edges.set(k, e); }
        e.faces.push(f.index);
      });
    }
    return { verts, edges: Array.from(edges.values()), faces };
  }

  /* 把元素顶点投影到屏幕（由调用方提供 project 函数） */
  function projectElements(elements, project, meshId) {
    const cache = new Map();
    const pv = i => {
      let s = cache.get(i);
      if (!s) { s = project(elements.verts[i].position); cache.set(i, s); }
      return s;
    };
    const faces = elements.faces.map(f => {
      const pts = f.verts.map(pv);
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return {
        kind: 'face', meshId, index: f.index,
        screen: [(xs[0] + xs[1] + xs[2]) / 3, (ys[0] + ys[1] + ys[2]) / 3],
        bbox: { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
      };
    });
    const edgesOut = elements.edges.map(e => {
      const p0 = pv(e.a), p1 = pv(e.b);
      return {
        kind: 'edge', meshId, index: e.index,
        screen: [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2],
        bbox: { x0: Math.min(p0[0], p1[0]), x1: Math.max(p0[0], p1[0]), y0: Math.min(p0[1], p1[1]), y1: Math.max(p0[1], p1[1]) },
        endpoints: [p0, p1]
      };
    });
    const vertsOut = elements.verts.map(v => {
      const p = pv(v.index);
      return {
        kind: 'vertex', meshId, index: v.index,
        screen: [p[0], p[1]],
        bbox: { x0: p[0] - 3, x1: p[0] + 3, y0: p[1] - 3, y1: p[1] + 3 }
      };
    });
    return { faces, edges: edgesOut, verts: vertsOut };
  }

  /* ---------- 穿透选择 ---------- */
  /* candidates 已按深度排序（近→远）。穿透模式返回全部命中，否则只取最近。 */
  function resolvePierce(hits, pierce) {
    if (!hits || !hits.length) return null;
    if (pierce) return hits.slice();
    return [hits[0]];
  }

  const api = {
    MODE, createSelection, keyOf, has, pick, rangeSelect, clear, setMode,
    makeFilter, passes, pickNearest, pickRect,
    createHistory, push, undo, redo,
    buildElements, projectElements, resolvePierce
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SelectionKit = api;
})(typeof window === 'object' ? window : globalThis);
