/* 内存管理：manifold 实体生命周期。
   问题背景：一个 solid 可能被多处引用（对象、历史快照、特征树缓存、剖切命令面），
   直接 delete 会导致后续访问崩溃，不 delete 则泄漏。
   方案：引用计数 + 显式所有权登记，释放走统一入口。

   纯逻辑，可 Node 单测（用带 delete() 的假对象模拟 manifold）。
*/
(function (root) {
  'use strict';

  function createRegistry() {
    return {
      // solid -> { refs: number, deleted: bool, tag: string, created: number }
      map: new WeakMap(),
      stats: { created: 0, released: 0, live: 0, leaked: 0 }
    };
  }

  function track(reg, solid, tag) {
    if (!solid) return null;
    let rec = reg.map.get(solid);
    if (!rec) {
      rec = { refs: 0, deleted: false, tag: tag || '', created: Date.now() };
      reg.map.set(solid, rec);
      reg.stats.created++;
      reg.stats.live++;
    }
    rec.refs++;
    return solid;
  }

  /* 释放一次引用；引用归零才真正 delete */
  function release(reg, solid) {
    if (!solid) return false;
    const rec = reg.map.get(solid);
    if (!rec) {
      // 未登记的实体：直接释放，但计入统计
      try { if (solid.delete) solid.delete(); } catch (e) {}
      reg.stats.released++;
      return true;
    }
    if (rec.deleted) return false;
    rec.refs--;
    if (rec.refs > 0) return false;
    rec.deleted = true;
    rec.refs = 0;
    try { if (solid.delete) solid.delete(); } catch (e) {}
    reg.stats.released++;
    reg.stats.live--;
    // 保留墓碑记录：再次 release 会命中 deleted 分支返回 false，
    // 不会掉进「未登记实体」分支重复删除。
    return true;
  }

  /* 强制释放（不论引用数），用于清理阶段 */
  function forceRelease(reg, solid) {
    if (!solid) return false;
    const rec = reg.map.get(solid);
    if (rec && rec.deleted) return false;
    try { if (solid.delete) solid.delete(); } catch (e) {}
    reg.stats.released++;
    if (rec) { rec.deleted = true; rec.refs = 0; reg.stats.live--; }
    return true;
  }

  function isLive(reg, solid) {
    const rec = reg.map.get(solid);
    return !!rec && !rec.deleted && rec.refs > 0;
  }

  /* 审计：给一组「应当仍被持有」的 solid，找出登记了但没人引用的（潜在泄漏） */
  function audit(reg, liveSolids) {
    const set = new Set(liveSolids);
    const orphans = [];
    // WeakMap 不可枚举，所以调用方需要传入所有已知 solid
    (liveSolids || []).forEach(s => {
      const rec = reg.map.get(s);
      if (!rec) return;                       // 未登记，跳过
      if (rec.refs <= 0 && !rec.deleted) orphans.push({ solid: s, tag: rec.tag });
    });
    return { orphans: orphans.length, stats: Object.assign({}, reg.stats) };
  }

  /* 从对象收集它持有的所有实体（base / owned / current） */
  function solidsOfObject(o) {
    const out = [];
    if (!o) return out;
    ['_baseSolid', '_ownedSolid', 'solid'].forEach(k => {
      const s = o[k];
      if (s && out.indexOf(s) < 0) out.push(s);
    });
    return out;
  }

  /* 释放一个对象持有的全部实体（去重，避免同一实体删两次） */
  function releaseObject(reg, o) {
    const list = solidsOfObject(o);
    let n = 0;
    list.forEach(s => { if (forceRelease(reg, s)) n++; });
    return n;
  }

  const api = { createRegistry, track, release, forceRelease, isLive, audit, solidsOfObject, releaseObject };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MemoryKit = api;
})(typeof window === 'object' ? window : globalThis);
