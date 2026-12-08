/* feature-compose.js — 通用特征组合：基体 + 凸台/孔/槽/圆角… 特征链
   纯逻辑（无 DOM），与 DrawingParams.build 输出同形，可交给 FeatureTree 求值。
   固定模板仍可用；多特征支架不必硬套 4 个模板。 */
(function (root) {
  'use strict';

  const FEATURE_KINDS = [
    { id: 'baseCylinder', label: '圆柱基体', role: 'base', defaults: { dia: 88, h: 14 } },
    { id: 'baseBox', label: '方体基体', role: 'base', defaults: { sx: 100, sy: 20, sz: 80 } },
    { id: 'boss', label: '凸台（圆柱叠加）', role: 'add', defaults: { dia: 52, h: 30, x: 0, y: 0, z: 0, through: false } },
    { id: 'hole', label: '通孔', role: 'cut', defaults: { dia: 20, depth: 40, x: 0, y: 0, z: 0, axis: 'y', through: true, blind: false } },
    { id: 'blindHole', label: '盲孔', role: 'cut', defaults: { dia: 12, depth: 10, x: 0, y: 0, z: 0, axis: 'y', through: false, blind: true } },
    { id: 'counterbore', label: '沉头孔', role: 'cut', defaults: { dia: 10, depth: 30, headDia: 18, headDepth: 5, x: 0, y: 0, z: 0, axis: 'y', through: true, blind: false } },
    { id: 'countersinkCyl', label: '沉孔（柱形）', role: 'cut', defaults: { dia: 10, depth: 30, headDia: 16, headDepth: 4, x: 0, y: 0, z: 0, axis: 'y', through: true, blind: false } },
    { id: 'slot', label: '开口槽/台阶切', role: 'cut', defaults: { len: 40, width: 12, depth: 20, x: 0, y: 0, z: 0 } },
    { id: 'keyway', label: '键槽', role: 'cut', defaults: { len: 40, width: 8, depth: 4, shaftR: 20, x: 0, y: 0, z: 0 } },
    { id: 'fillet', label: '圆角（近似切削）', role: 'cut', defaults: { r: 3, edge: 'top' } },
    { id: 'chamfer', label: '倒角（近似切削）', role: 'cut', defaults: { size: 2, edge: 'top' } }
  ];

  const byId = Object.fromEntries(FEATURE_KINDS.map(k => [k.id, k]));

  function uid(prefix) {
    return (prefix || 'f') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function createEmpty() {
    return {
      version: 1,
      mode: 'generic',
      base: { kind: 'baseCylinder', params: Object.assign({}, byId.baseCylinder.defaults) },
      features: [],
      bindings: [] /* { featureId|paramPath, annotationId, text, value } */
    };
  }

  function sampleBracket() {
    /* 多特征支架样例：基体 + 立柱凸台 + 顶套 + 中心孔 + 两侧底座孔，不走固定模板 */
    const chain = createEmpty();
    chain.base = { kind: 'baseCylinder', params: { dia: 88, h: 14 } };
    chain.features = [
      { id: uid('boss'), kind: 'boss', label: '立柱', params: { dia: 38, h: 21, x: 0, y: 14 + 10.5, z: 0 }, note: '立柱 ø38×21' },
      { id: uid('boss'), kind: 'boss', label: '顶套', params: { dia: 52, h: 30, x: 0, y: 14 + 21 + 15, z: 0 }, note: '顶套 ø52×30', bindingText: '来自标注 ø52' },
      { id: uid('hole'), kind: 'hole', label: '中心通孔', params: { dia: 20, depth: 80, x: 0, y: 65, z: 0, axis: 'y', through: true }, note: '中心通孔 ø20', bindingText: '来自标注 ø20' },
      { id: uid('hole'), kind: 'hole', label: '底座孔前', params: { dia: 12, depth: 40, x: 0, y: 14, z: 32.5, axis: 'y', through: true }, note: '底座孔 ø12' },
      { id: uid('hole'), kind: 'hole', label: '底座孔后', params: { dia: 12, depth: 40, x: 0, y: 14, z: -32.5, axis: 'y', through: true }, note: '底座孔 ø12' }
    ];
    return chain;
  }

  function num(v, fallback) {
    const n = typeof v === 'string' ? parseFloat(v) : v;
    return Number.isFinite(n) ? n : fallback;
  }

  function validateChain(chain) {
    const errors = [];
    if (!chain || !chain.base) errors.push({ key: 'base', message: '缺少基体' });
    else {
      const kind = chain.base.kind;
      if (!byId[kind] || byId[kind].role !== 'base') errors.push({ key: 'base', message: '基体类型无效' });
      const p = chain.base.params || {};
      if (kind === 'baseCylinder' && (!(num(p.dia, 0) > 0) || !(num(p.h, 0) > 0))) {
        errors.push({ key: 'base', message: '圆柱基体直径与高度必须大于 0' });
      }
      if (kind === 'baseBox' && (!(num(p.sx, 0) > 0) || !(num(p.sy, 0) > 0) || !(num(p.sz, 0) > 0))) {
        errors.push({ key: 'base', message: '方体基体三边必须大于 0' });
      }
    }
    (chain.features || []).forEach((f, i) => {
      if (!f || !byId[f.kind]) errors.push({ key: 'f' + i, message: '未知特征 #' + (i + 1) });
    });
    return errors;
  }

  function sourceNote(f) {
    if (f.bindingText) return f.bindingText;
    if (f.note) return f.note;
    const meta = byId[f.kind];
    return (meta && meta.label) || f.kind;
  }

  function build(chain) {
    const errors = validateChain(chain);
    if (errors.length) return { ok: false, errors };
    const features = [];
    const base = chain.base;
    let baseDesc;
    if (base.kind === 'baseBox') {
      const p = base.params;
      baseDesc = { baseType: 'box', params: { sx: num(p.sx, 100), sy: num(p.sy, 20), sz: num(p.sz, 80) } };
    } else {
      const p = base.params;
      baseDesc = { baseType: 'cylinder', params: { dia: num(p.dia, 88), h: num(p.h, 14) } };
    }

    (chain.features || []).forEach(f => {
      const p = Object.assign({}, (byId[f.kind] && byId[f.kind].defaults) || {}, f.params || {});
      const note = sourceNote(f);
      if (f.kind === 'boss') {
        features.push({
          type: 'boss', op: 'union',
          params: {
            dia: num(p.dia, 20), h: num(p.h, 10),
            pos: [num(p.x, 0), num(p.y, 0), num(p.z, 0)],
            posExplicit: true, relative: false
          },
          note: note,
          source: f.bindingText || null
        });
      } else if (f.kind === 'hole' || f.kind === 'blindHole') {
        const blind = f.kind === 'blindHole' || !!p.blind || p.through === false;
        features.push({
          type: 'hole', op: 'subtract',
          params: {
            dia: num(p.dia, 10),
            depth: num(p.depth, 20),
            axis: p.axis || 'y',
            pos: [num(p.x, 0), num(p.y, 0), num(p.z, 0)],
            posExplicit: true,
            relative: false,
            through: !blind,
            blind: !!blind
          },
          note: note,
          source: f.bindingText || null
        });
      } else if (f.kind === 'counterbore' || f.kind === 'countersinkCyl') {
        features.push({
          type: f.kind, op: 'subtract',
          params: {
            dia: num(p.dia, 10),
            depth: num(p.depth, 20),
            headDia: num(p.headDia, num(p.dia, 10) * 1.6),
            headDepth: num(p.headDepth, 4),
            axis: p.axis || 'y',
            pos: [num(p.x, 0), num(p.y, 0), num(p.z, 0)],
            posExplicit: true,
            relative: false,
            through: p.through !== false,
            blind: !!p.blind
          },
          note: note,
          source: f.bindingText || null
        });
      } else if (f.kind === 'slot') {
        features.push({
          type: 'step', op: 'subtract',
          params: {
            len: num(p.len, 40), width: num(p.width, 12), depth: num(p.depth, 20),
            pos: [num(p.x, 0), num(p.y, 0), num(p.z, 0)],
            posExplicit: true, relative: false
          },
          note: note,
          source: f.bindingText || null
        });
      } else if (f.kind === 'keyway') {
        features.push({
          type: 'keyway', op: 'subtract',
          params: {
            len: num(p.len, 40), width: num(p.width, 8), depth: num(p.depth, 4),
            shaftR: num(p.shaftR, 20),
            pos: [num(p.x, 0), num(p.y, 0), num(p.z, 0)],
            posExplicit: true
          },
          note: note,
          source: f.bindingText || null
        });
      } else if (f.kind === 'fillet') {
        features.push({
          type: 'fillet', op: 'subtract',
          params: { r: num(p.r, 3), edge: p.edge || 'top' },
          note: note,
          source: f.bindingText || null,
          uiOnlyHint: '圆角完整拓扑尚未接内核，当前为近似切削钩子'
        });
      } else if (f.kind === 'chamfer') {
        features.push({
          type: 'chamfer', op: 'subtract',
          params: { size: num(p.size, 2), edge: p.edge || 'top' },
          note: note,
          source: f.bindingText || null,
          uiOnlyHint: '倒角完整拓扑尚未接内核，当前为近似切削钩子'
        });
      }
    });

    const summary = '通用特征链 · 基体 '
      + ((byId[base.kind] && byId[base.kind].label) || base.kind)
      + ' · ' + features.length + ' 个特征';

    return {
      ok: true,
      base: baseDesc,
      features,
      meta: {
        template: 'generic',
        mode: 'generic',
        noteCount: features.length,
        summary: summary,
        unfinished: features.filter(f => f.uiOnlyHint).map(f => f.uiOnlyHint)
      }
    };
  }

  function bindAnnotation(chain, target, annotation) {
    /* target: { featureId } 或 { paramPath: 'base.params.dia' } */
    if (!chain || !annotation) return null;
    const text = annotation.text || (annotation.kind === 'diameter' ? ('ø' + annotation.value)
      : annotation.kind === 'radius' ? ('R' + annotation.value)
        : String(annotation.value != null ? annotation.value : ''));
    const bindingText = text ? ('来自标注 ' + text) : '来自标注';
    const rec = {
      id: uid('bind'),
      annotationId: annotation.id || null,
      text: bindingText,
      value: annotation.value,
      kind: annotation.kind || null
    };
    if (target.featureId) {
      const f = (chain.features || []).find(x => x.id === target.featureId);
      if (!f) return null;
      f.bindingText = bindingText;
      if (Number.isFinite(annotation.value)) {
        if (f.kind === 'boss' || f.kind === 'hole' || f.kind === 'blindHole' || f.kind === 'counterbore' || f.kind === 'countersinkCyl') {
          if (annotation.kind === 'diameter' || annotation.kind === 'radius') {
            f.params = f.params || {};
            f.params.dia = annotation.kind === 'radius' ? annotation.value * 2 : annotation.value;
          } else if (annotation.kind === 'depth' || annotation.kind === 'length') {
            f.params = f.params || {};
            if ('depth' in (byId[f.kind].defaults || {})) f.params.depth = annotation.value;
            else if ('h' in (byId[f.kind].defaults || {})) f.params.h = annotation.value;
          }
        }
      }
      rec.featureId = f.id;
    } else if (target.paramPath === 'base.params.dia' && chain.base) {
      chain.base.params = chain.base.params || {};
      if (Number.isFinite(annotation.value)) {
        chain.base.params.dia = annotation.kind === 'radius' ? annotation.value * 2 : annotation.value;
      }
      chain.base.bindingText = bindingText;
      rec.paramPath = target.paramPath;
    }
    chain.bindings = (chain.bindings || []).filter(b => b.featureId !== rec.featureId || b.paramPath !== rec.paramPath);
    chain.bindings.push(rec);
    return rec;
  }

  function kinds() { return FEATURE_KINDS.slice(); }

  const api = {
    FEATURE_KINDS, kinds, createEmpty, sampleBracket, validateChain, build, bindAnnotation, byId
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FeatureCompose = api;
})(typeof window === 'object' ? window : globalThis);
