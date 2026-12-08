/* 特征树：把「对象列表」升级成可回溯、可禁用、可调序、可重算的特征历史。
   纯逻辑（无 DOM、无 Three.js），便于 Node 单测。

   节点形状：
     { id, type, label, params, enabled, error }
     type: 'base' | 'hole' | 'blindHole' | 'counterbore' | 'countersinkCyl' | 'countersink' | 'keyway'
           'step' | 'chamfer' | 'fillet' | 'rib' | 'cut' | 'mirror' | 'mirrorBody'
     base 之外都用「输入 = 上一步输出」的线性链；
     'mirrorBody' 是独立镜像体（并到结果上），因此需要一个 op。

   求值约定：
     - 从 base 开始，逐个把启用的节点作用到当前实体上；
     - 任何节点出错 → 该节点标记 error，其后的节点不再执行（结果停在出错前）；
     - 前缀缓存：key = 从 base 到该节点的「类型+参数+启用状态+操作」指纹链，
       参数没变的节点不会重算，改第 i 个节点只重算 i 之后的部分。

   —— 缓存 / 克隆 / 释放的所有权规则（重要）——
     * 缓存里的实体（cache.entries[*].solid）是「只读快照」：求值过程只读它算 stats，
       或 cloneSolid 出一份工作副本；命中时绝不写回、绝不当工作链的实体使用。
     * 谁克隆谁释放：
         - 工作副本由 evaluate 自己持有；它被下一步替换后立即 freeSolid；
         - 最终返回给调用方的 solid 归调用方所有（app.js 在 rebuildTree 里释放旧的）；
         - 缓存快照只由 cache 淘汰（cache 失效）时 freeSolid，并且在淘汰时立即删除条目；
         - 禁用节点产生的「别名条目」共享上一个键的实体，标记 shared，淘汰时跳过释放，
           避免同一指针被释放两次（曾导致 BindingError）。
     * 只有 kernel.cloneSolid 存在时才启用复用；否则不缓存、不释放，退化为全量重算，
       以免缓存实体和工作实体混成同一指针。

   性能相关：
     - 每个节点把自身指纹缓存在不可枚举的 _fp 上（参数对象被整体替换时自动重算）；
     - 前缀键用 64 位滚动哈希增量拼接（O(1) 追加），不再每步从 base 重拼；
     - 命中前缀不再逐步克隆：一次求值最多为「最深命中点」克隆 1 份工作副本。
     - stats 默认全量（tri/vert/genus/volume/status），与旧行为一致；
       传 { stats: 'lite' } 且 kernel 提供 statsLite(solid) 时只取廉价指标，
       结果上标 statsFull:false，volume/genus 为 null。
*/
(function (root) {
  'use strict';

  let seq = 0;
  const uid = () => `n${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  const TYPE_LABEL = {
    base: '基础形体',
    hole: '孔',
    blindHole: '盲孔',
    counterbore: '沉头孔',
    countersinkCyl: '沉孔',
    countersink: '锥形沉头',
    keyway: '键槽',
    step: '台阶',
    chamfer: '倒角',
    fillet: '圆角',
    rib: '加强筋',
    boss: '叠加圆柱',
    frustum: '锥台',
    cut: '剖切',
    mirror: '镜像',
    mirrorBody: '镜像体'
  };

  const TYPE_OP = {
    base: null,
    hole: 'subtract',
    blindHole: 'subtract',
    counterbore: 'subtract',
    countersinkCyl: 'subtract',
    countersink: 'subtract',
    keyway: 'subtract',
    step: 'subtract',
    chamfer: 'subtract',
    fillet: 'subtract',
    rib: 'union',
    boss: 'union',
    frustum: 'union',
    cut: 'replace',
    mirror: 'replace',
    mirrorBody: 'union'
  };

  const CACHE_LIMIT = 24;

  function createTree(baseType, baseParams) {
    const base = {
      id: uid(),
      type: 'base',
      label: TYPE_LABEL.base,
      baseType: baseType || 'box',
      params: Object.assign({}, baseParams || {}),
      enabled: true,
      error: null
    };
    return { version: 1, base, features: [] };
  }

  function typeLabel(t) { return TYPE_LABEL[t] || t; }
  function opOf(t) { return TYPE_OP[t] || 'subtract'; }

  /* 一个节点的指纹：类型 + 参数 + 启用状态（及其操作种类） */
  function nodeFingerprint(node) {
    if (!node) return 'null';
    const p = node.params || {};
    const keys = Object.keys(p).sort();
    const body = keys.map(k => {
      const v = p[k];
      if (Array.isArray(v)) return `${k}:[${v.map(n => typeof n === 'number' ? +n.toFixed(6) : String(n)).join(',')}]`;
      if (v && typeof v === 'object') return `${k}:${JSON.stringify(v)}`;
      return `${k}:${typeof v === 'number' ? +v.toFixed(6) : String(v)}`;
    }).join(';');
    return `${node.type}${node.enabled === false ? '!' : ''}#${node.baseType || ''}@${node.op || ''}#${body}`;
  }

  /* 不可枚举地挂内部字段，避免被 JSON.stringify(tree) / 项目文件带出去 */
  function hide(obj, key, value) {
    Object.defineProperty(obj, key, {
      value, writable: true, configurable: true, enumerable: false
    });
  }

  /* 节点自身指纹的缓存。参数被整体替换（updateFeature / 反序列化）时自动失效；
     若调用方原地改 params 字段，需要先调用 invalidateFingerprint(node)。 */
  function fingerprintOf(node) {
    if (!node) return 'null';
    const enabled = node.enabled !== false;
    if (node._fp !== undefined &&
        node._fpParams === node.params &&
        node._fpType === node.type &&
        node._fpEnabled === enabled &&
        node._fpOp === (node.op || '') &&
        node._fpBase === (node.baseType || '')) {
      return node._fp;
    }
    const fp = nodeFingerprint(node);
    hide(node, '_fpParams', node.params);
    hide(node, '_fpType', node.type);
    hide(node, '_fpEnabled', enabled);
    hide(node, '_fpOp', node.op || '');
    hide(node, '_fpBase', node.baseType || '');
    hide(node, '_fp', fp);
    return fp;
  }

  function invalidateFingerprint(node) {
    if (!node) return;
    node._fp = undefined;
    node._fpParams = undefined;
  }

  /* 64 位滚动哈希：每一步只把「上一个状态 + 本节点指纹」混一次，O(1) 追加。
     键里带深度，避免不同长度的链撞键。 */
  const KEY_SEED_A = 0x811c9dc5;
  const KEY_SEED_B = 0x1b873593;

  function mix32(str, seed) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function chainStep(state, fp) {
    const a = mix32(fp, (state.a ^ 0x9e3779b9) >>> 0);
    const b = (mix32(fp, (state.b + 0x7f4a7c15) >>> 0) ^ a) >>> 0;
    return { a, b, depth: state.depth + 1 };
  }

  function keyOf(state) {
    return 'p' + state.depth + '~' + state.a.toString(36) + '.' + state.b.toString(36);
  }

  function keyChain(tree) {
    const features = tree.features || [];
    const keys = new Array(features.length + 1);
    let st = { a: KEY_SEED_A, b: KEY_SEED_B, depth: 0 };
    st = chainStep(st, fingerprintOf(tree.base));
    keys[0] = keyOf(st);
    for (let i = 0; i < features.length; i++) {
      st = chainStep(st, fingerprintOf(features[i]));
      keys[i + 1] = keyOf(st);
    }
    return keys;
  }

  /* 从 base 到第 upto 个节点（不含）的累积指纹，作为缓存键。
     保留给外部/测试使用；evaluate 内部用 keyChain 一次算完整条链。 */
  function prefixKey(tree, upto) {
    let st = { a: KEY_SEED_A, b: KEY_SEED_B, depth: 0 };
    st = chainStep(st, fingerprintOf(tree.base));
    const features = tree.features || [];
    const n = Math.max(0, Math.min(upto | 0, features.length));
    for (let i = 0; i < n; i++) st = chainStep(st, fingerprintOf(features[i]));
    return keyOf(st);
  }

  /* 增删改 */
  function addFeature(tree, type, params, extra) {
    const node = Object.assign({
      id: uid(),
      type,
      label: typeLabel(type),
      params: Object.assign({}, params || {}),
      enabled: true,
      error: null
    }, extra || {});
    tree.features.push(node);
    return node;
  }

  function removeFeature(tree, id) {
    const i = tree.features.findIndex(f => f.id === id);
    if (i < 0) return false;
    tree.features.splice(i, 1);
    return true;
  }

  function updateFeature(tree, id, patch) {
    const f = tree.features.find(x => x.id === id);
    if (!f) return null;
    if (patch.params) f.params = Object.assign({}, f.params, patch.params);
    if (patch.enabled !== undefined) f.enabled = !!patch.enabled;
    if (patch.label !== undefined) f.label = String(patch.label);
    if (patch.op !== undefined) f.op = patch.op;
    invalidateFingerprint(f);
    return f;
  }

  function setEnabled(tree, id, on) {
    const f = tree.features.find(x => x.id === id);
    if (!f) return false;
    f.enabled = !!on;
    invalidateFingerprint(f);
    return true;
  }

  /* 上下移动；返回是否真的移动了 */
  function moveFeature(tree, id, delta) {
    const i = tree.features.findIndex(x => x.id === id);
    if (i < 0) return false;
    const j = i + (delta > 0 ? 1 : -1);
    if (j < 0 || j >= tree.features.length) return false;
    const t = tree.features[i];
    tree.features[i] = tree.features[j];
    tree.features[j] = t;
    return true;
  }

  /* 指移动到指定位置 */
  function reorderFeature(tree, id, targetIndex) {
    const i = tree.features.findIndex(x => x.id === id);
    if (i < 0) return false;
    const j = Math.max(0, Math.min(tree.features.length - 1, targetIndex));
    if (i === j) return false;
    const [n] = tree.features.splice(i, 1);
    tree.features.splice(j, 0, n);
    return true;
  }

  function newCache() {
    return {
      entries: new Map(),
      order: [],
      counters: { hits: 0, misses: 0, clones: 0, frees: 0, evictions: 0, stores: 0 }
    };
  }

  function touchOrder(cache, key) {
    if (cache.order.indexOf(key) < 0) cache.order.push(key);
  }

  /* 求值
     kernel 需要提供：
       makeBase(baseType, params) -> solid | null
       applyFeatureNode(solid, node) -> solid | null
       cloneSolid(solid) -> solid           （提供才会启用缓存复用）
       stats(solid, {full}) -> {tri,volume,...}
       statsLite(solid) -> {tri,vert,status}  （可选，配合 stats:'lite'）
       freeSolid(solid)                     （可选，释放）
     返回 { solid, steps[], ms, reusedCount, errorStep, cache,
            hits, misses, clones, cacheEntries, statsFull }
  */
  function evaluate(tree, kernel, opts) {
    const options = Object.assign({
      cache: null, reuse: true, stats: 'full', freeIntermediates: true, maxCache: CACHE_LIMIT
    }, opts || {});

    const steps = [];
    const t0 = (typeof performance === 'object' ? performance.now() : Date.now());
    const now = () => (typeof performance === 'object' ? performance.now() : Date.now());

    const cache = options.cache || newCache();
    if (!cache.entries) cache.entries = new Map();
    if (!cache.order) cache.order = [];
    if (!cache.counters) cache.counters = { hits: 0, misses: 0, clones: 0, frees: 0, evictions: 0, stores: 0 };
    const counters = cache.counters;

    const canClone = typeof kernel.cloneSolid === 'function';
    const canFree = typeof kernel.freeSolid === 'function';
    const useCache = !!options.reuse && canClone;
    const lite = options.stats === 'lite';

    let clones = 0;
    let misses = 0;
    const cloneSolid = (s) => { clones++; counters.clones++; return kernel.cloneSolid(s); };
    const freeSolid = (s) => {
      if (!s || !canFree) return;
      try { kernel.freeSolid(s); counters.frees++; } catch (_) { /* 已释放的指针不再抛给上层 */ }
    };

    const features = tree.features || [];
    const n = features.length;

    /* 一次算出整条键链（每步 O(1) 追加） */
    const keys = keyChain(tree);

    function readStats(solid, full) {
      if (!solid) return null;
      if (!full && typeof kernel.statsLite === 'function') {
        const s = kernel.statsLite(solid) || null;
        if (s) {
          if (s.volume === undefined) s.volume = null;
          if (s.genus === undefined) s.genus = null;
        }
        return s;
      }
      if (typeof kernel.stats !== 'function') return null;
      return kernel.stats(solid, { full: !!full });
    }

    /* 写入缓存条目；同名旧条目（例如「重算后续」用 reuse:false 覆盖）先释放，
       否则那份旧快照就再也没人释放了。别名条目不拥有实体，不在这里释放。 */
    function putEntry(key, snap) {
      const old = cache.entries.get(key);
      if (old && old.solid && !old.shared && old.solid !== snap) freeSolid(old.solid);
      cache.entries.set(key, { solid: snap, fingerprint: key, shared: false });
      counters.stores++;
      touchOrder(cache, key);
    }

    /* 1) 连续命中深度：keys[0..depth-1] 都有可用快照 */
    let depth = 0;
    if (useCache) {
      while (depth <= n) {
        const e = cache.entries.get(keys[depth]);
        if (!e || !e.solid) break;
        depth++;
      }
    }
    counters.hits += depth;

    /* 2) 得到工作实体：命中就从最深命中点克隆 1 份，否则重建 base */
    let solid = null;
    let errorStep = -1;
    let baseReused = depth > 0;

    if (depth > 0) {
      solid = cloneSolid(cache.entries.get(keys[depth - 1]).solid);
    } else {
      misses++;
      solid = kernel.makeBase(tree.base.baseType, tree.base.params);
      if (solid && canClone) {
        putEntry(keys[0], cloneSolid(solid));    // 缓存只读副本
      }
    }

    if (!solid) {
      steps.push({ index: -1, id: tree.base.id, type: 'base', label: TYPE_LABEL.base, ok: false, error: '基础形体创建失败', ms: 0, stats: null });
      return {
        solid: null, steps, ms: now() - t0, reusedCount: 0, errorStep: -1, cache,
        hits: depth, misses, clones, cacheEntries: cache.entries.size, statsFull: true
      };
    }

    const baseStats = readStats(depth > 0 ? cache.entries.get(keys[0]).solid : solid, !lite);
    steps.push({
      index: -1, id: tree.base.id, type: 'base', label: TYPE_LABEL.base,
      ok: true, error: null, ms: 0, stats: baseStats, reused: baseReused
    });

    /* 3) features */
    for (let i = 0; i < n; i++) {
      const node = features[i];
      const key = keys[i + 1];
      const hitEntry = (useCache && i + 1 <= depth - 1) ? cache.entries.get(key) : null;

      if (node.enabled === false) {
        // 禁用节点不改变实体：缓存里给它留一个「别名条目」，指向上一个键的快照，
        // 不克隆、不拥有，淘汰时跳过释放。重算时把别名重新指到本次的新快照，
        // 避免它继续指向已被 putEntry 释放的旧指针。
        let entry = cache.entries.get(key);
        const cached = useCache && !!entry && (i + 1 <= depth - 1);
        const prevEntry = cache.entries.get(keys[i]);
        if (canClone && prevEntry && prevEntry.solid) {
          if (!entry || entry.solid !== prevEntry.solid) {
            cache.entries.set(key, { solid: prevEntry.solid, fingerprint: key, shared: true });
            counters.stores++;
            touchOrder(cache, key);
          }
        }
        const stepSolid = (canClone && prevEntry && prevEntry.solid) ? prevEntry.solid : solid;
        steps.push({
          index: i, id: node.id, type: node.type, label: node.label, ok: true, skipped: true,
          error: null, ms: 0, reused: cached,
          stats: readStats(stepSolid, !lite)
        });
        continue;
      }

      if (hitEntry && hitEntry.solid) {
        node.error = null;
        steps.push({
          index: i, id: node.id, type: node.type, label: node.label, ok: true,
          error: null, ms: 0, reused: true, stats: readStats(hitEntry.solid, !lite)
        });
        continue;
      }

      const t1 = now();
      let next = null;
      try {
        next = kernel.applyFeatureNode(solid, node);
      } catch (e) {
        next = null;
        node.error = e && e.message ? e.message : String(e);
      }
      const ms = now() - t1;
      misses++;

      if (!next) {
        // 出错：记录错误，停在出错前；当前实体原样返回
        node.error = node.error || '特征计算结果为空';
        steps.push({
          index: i, id: node.id, type: node.type, label: node.label, ok: false,
          error: node.error, ms, stats: readStats(solid, !lite)
        });
        errorStep = i;
        break;
      }

      node.error = null;
      if (canClone) {
        putEntry(key, cloneSolid(next));          // 缓存只读副本，命中时不再回写
      }

      const prev = solid;
      solid = next;
      // 工作副本用完即释放；缓存快照与返回给调用方的实体不在此列
      if (options.freeIntermediates !== false && prev && prev !== solid) freeSolid(prev);

      steps.push({
        index: i, id: node.id, type: node.type, label: node.label, ok: true,
        error: null, ms, reused: false, stats: readStats(solid, !lite)
      });
    }

    /* 4) 淘汰掉不在本次链上的旧快照（缓存实体只在这里释放） */
    if (cache.order.length > options.maxCache) {
      const keep = new Set(keys);
      const nextOrder = [];
      for (let k = 0; k < cache.order.length; k++) {
        const orderKey = cache.order[k];
        if (keep.has(orderKey)) { nextOrder.push(orderKey); continue; }
        const e = cache.entries.get(orderKey);
        if (!e) continue;
        cache.entries.delete(orderKey);
        counters.evictions++;
        if (e.solid && !e.shared) freeSolid(e.solid);
      }
      cache.order = nextOrder;
    }

    const reusedCount = steps.filter(s => s.reused).length;   // 含 base
    const statsFull = steps.every(s => !s.stats || typeof s.stats.volume === 'number');
    return {
      solid, steps, ms: now() - t0, reusedCount, errorStep, cache,
      hits: depth, misses, clones, cacheEntries: cache.entries.size, statsFull
    };
  }

  /* 序列化：保存到项目文件 */
  function serialize(tree) {
    return {
      version: 1,
      base: {
        id: tree.base.id, type: 'base', baseType: tree.base.baseType,
        params: JSON.parse(JSON.stringify(tree.base.params)), enabled: true
      },
      features: tree.features.map(f => ({
        id: f.id, type: f.type, label: f.label,
        params: JSON.parse(JSON.stringify(f.params)),
        enabled: f.enabled !== false,
        op: f.op
      }))
    };
  }

  function deserialize(raw) {
    if (!raw || !raw.base) return null;
    const tree = {
      version: 1,
      base: {
        id: raw.base.id || uid(),
        type: 'base',
        label: TYPE_LABEL.base,
        baseType: raw.base.baseType || 'box',
        params: Object.assign({}, raw.base.params || {}),
        enabled: true,
        error: null
      },
      features: (raw.features || []).map(f => ({
        id: f.id || uid(),
        type: f.type,
        label: f.label || typeLabel(f.type),
        params: Object.assign({}, f.params || {}),
        enabled: f.enabled !== false,
        op: f.op,
        error: null
      }))
    };
    return tree;
  }

  /* 给 UI 用的扁平视图 */
  function describe(tree) {
    return {
      base: {
        id: tree.base.id, type: 'base', label: tree.base.label,
        summary: tree.base.baseType, params: tree.base.params, enabled: true
      },
      features: tree.features.map((f, i) => ({
        index: i, id: f.id, type: f.type, label: f.label,
        enabled: f.enabled !== false, error: f.error, params: f.params, op: f.op
      }))
    };
  }

  const api = {
    TYPE_LABEL, TYPE_OP, createTree, typeLabel, opOf,
    nodeFingerprint, prefixKey, invalidateFingerprint,
    addFeature, removeFeature, updateFeature, setEnabled,
    moveFeature, reorderFeature, evaluate, serialize, deserialize, describe
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FeatureTree = api;
})(typeof window === 'object' ? window : globalThis);
