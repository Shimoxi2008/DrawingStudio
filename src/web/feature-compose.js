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
    { id: 'countersink', label: '锥形沉头', role: 'cut', defaults: { dia: 10, depth: 30, headDia: 18, angle: 90, x: 0, y: 0, z: 0, axis: 'y', through: true, blind: false } },
    { id: 'slot', label: '开口槽/台阶切', role: 'cut', defaults: { len: 40, width: 12, depth: 20, x: 0, y: 0, z: 0 } },
    { id: 'keyway', label: '键槽', role: 'cut', defaults: { len: 40, width: 8, depth: 4, shaftR: 20, x: 0, y: 0, z: 0 } },
    { id: 'fillet', label: '圆角（边近似）', role: 'cut', defaults: { r: 3, edge: 'top' } },
    { id: 'chamfer', label: '倒角（边近似）', role: 'cut', defaults: { size: 2, edge: 'top' } }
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
    /* 多特征支架样例：基体 + 立柱凸台 + 顶套 + 中心孔 + 两侧底座孔 + 顶圆角，不走固定模板 */
    const chain = createEmpty();
    chain.base = { kind: 'baseCylinder', params: { dia: 88, h: 14 } };
    chain.features = [
      { id: uid('boss'), kind: 'boss', label: '立柱', params: { dia: 38, h: 21, x: 0, y: 14 + 10.5, z: 0 }, note: '立柱 ø38×21' },
      { id: uid('boss'), kind: 'boss', label: '顶套', params: { dia: 52, h: 30, x: 0, y: 14 + 21 + 15, z: 0 }, note: '顶套 ø52×30', bindingText: '来自标注 ø52' },
      { id: uid('chamfer'), kind: 'chamfer', label: '顶套倒角', params: { size: 2, edge: 'top', dia: 52 }, note: '顶套顶外缘倒角 C2' },
      { id: uid('hole'), kind: 'hole', label: '中心通孔', params: { dia: 20, depth: 80, x: 0, y: 65, z: 0, axis: 'y', through: true }, note: '中心通孔 ø20', bindingText: '来自标注 ø20' },
      { id: uid('blind'), kind: 'blindHole', label: '侧面工艺盲孔', params: { dia: 6, depth: 8, x: 19, y: 24, z: 0, axis: 'x', through: false, blind: true }, note: '侧面盲孔 ø6×深8' },
      { id: uid('hole'), kind: 'hole', label: '底座孔前', params: { dia: 12, depth: 40, x: 0, y: 14, z: 32.5, axis: 'y', through: true }, note: '底座孔 ø12' },
      { id: uid('hole'), kind: 'hole', label: '底座孔后', params: { dia: 12, depth: 40, x: 0, y: 14, z: -32.5, axis: 'y', through: true }, note: '底座孔 ø12' },
      { id: uid('fillet'), kind: 'fillet', label: '底座顶圆角', params: { r: 2, edge: 'top', dia: 88 }, note: '底座顶外缘圆角 R2' }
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

  function estimateEnvelope(baseDesc, features) {
    let x = 0, y = 0, z = 0;
    const bp = baseDesc.params || {};
    if (baseDesc.baseType === 'box') {
      x = num(bp.sx != null ? bp.sx : bp.len, 100);
      y = num(bp.sy != null ? bp.sy : bp.h, 20);
      z = num(bp.sz != null ? bp.sz : bp.wid, 80);
    } else {
      x = z = num(bp.dia, 88);
      y = num(bp.h, 14);
    }
    (features || []).forEach(f => {
      const p = f.params || {};
      if (f.type === 'boss') {
        const dia = num(p.dia, 0);
        const h = num(p.h, 0);
        const py = Array.isArray(p.pos) ? num(p.pos[1], y / 2) : y / 2;
        x = Math.max(x, dia);
        z = Math.max(z, dia);
        y = Math.max(y, py + h / 2);
      } else if (f.type === 'frustum') {
        const d = Math.max(num(p.bottomDia, 0), num(p.topDia, 0));
        const h = num(p.h, 0);
        const py = Array.isArray(p.pos) ? num(p.pos[1], y / 2) : y / 2;
        x = Math.max(x, d);
        z = Math.max(z, d);
        y = Math.max(y, py + h / 2);
      }
    });
    return { x: x, y: y, z: z };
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
          type: blind ? 'blindHole' : 'hole', op: 'subtract',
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
        const blind = !!p.blind || p.through === false;
        const headDia = num(p.headDia, num(p.dia, 10) * 1.6);
        const headDepth = num(p.headDepth, 4);
        features.push({
          type: f.kind, op: 'subtract',
          params: {
            dia: num(p.dia, 10),
            depth: num(p.depth, 20),
            headDia: headDia,
            headDepth: headDepth,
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
      } else if (f.kind === 'countersink') {
        const blind = !!p.blind || p.through === false;
        features.push({
          type: 'countersink', op: 'subtract',
          params: {
            dia: num(p.dia, 10),
            depth: num(p.depth, 20),
            headDia: num(p.headDia, num(p.dia, 10) * 1.8),
            angle: num(p.angle, 90),
            headDepth: p.headDepth != null ? num(p.headDepth, 0) : undefined,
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
        const edge = p.edge || 'top';
        const hasPos = p.x != null || p.y != null || p.z != null;
        features.push({
          type: 'fillet', op: 'subtract',
          params: {
            radius: num(p.r != null ? p.r : p.radius, 3),
            r: num(p.r != null ? p.r : p.radius, 3),
            length: p.length != null ? num(p.length, 0) : undefined,
            edge: edge,
            dia: p.dia != null ? num(p.dia, 0) : undefined,
            pos: hasPos ? [num(p.x, 0), num(p.y, 0), num(p.z, 0)] : undefined,
            posExplicit: !!hasPos,
            relative: !hasPos
          },
          note: note,
          source: f.bindingText || null,
          limitNote: '非真实边拓扑：仅顶/底外缘与竖棱样例'
        });
      } else if (f.kind === 'chamfer') {
        const edge = p.edge || 'top';
        const hasPos = p.x != null || p.y != null || p.z != null;
        features.push({
          type: 'chamfer', op: 'subtract',
          params: {
            size: num(p.size, 2),
            length: p.length != null ? num(p.length, 0) : undefined,
            edge: edge,
            dia: p.dia != null ? num(p.dia, 0) : undefined,
            pos: hasPos ? [num(p.x, 0), num(p.y, 0), num(p.z, 0)] : undefined,
            posExplicit: !!hasPos,
            relative: !hasPos
          },
          note: note,
          source: f.bindingText || null,
          limitNote: '非真实边拓扑：仅顶/底外缘与竖棱样例'
        });
      }
    });

    const holeTypes = { hole: 1, blindHole: 1, counterbore: 1, countersinkCyl: 1, countersink: 1 };
    const holes = features.filter(f => holeTypes[f.type]).length;
    const envelope = estimateEnvelope(baseDesc, features);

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
        envelope: envelope,
        holes: holes,
        slack: { x: 2, y: 2, z: 2 },
        limits: features.filter(f => f.limitNote).map(f => f.limitNote)
          .filter((v, i, a) => a.indexOf(v) === i)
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
        if (f.kind === 'boss' || f.kind === 'hole' || f.kind === 'blindHole' || f.kind === 'counterbore' || f.kind === 'countersinkCyl' || f.kind === 'countersink') {
          if (annotation.kind === 'diameter' || annotation.kind === 'radius') {
            f.params = f.params || {};
            f.params.dia = annotation.kind === 'radius' ? annotation.value * 2 : annotation.value;
          } else if (annotation.kind === 'depth' || annotation.kind === 'length') {
            f.params = f.params || {};
            if ('depth' in (byId[f.kind].defaults || {})) f.params.depth = annotation.value;
            else if ('h' in (byId[f.kind].defaults || {})) f.params.h = annotation.value;
          }
        } else if (f.kind === 'fillet' && (annotation.kind === 'radius' || annotation.kind === 'diameter')) {
          f.params = f.params || {};
          f.params.r = annotation.kind === 'diameter' ? annotation.value / 2 : annotation.value;
        } else if (f.kind === 'chamfer' && Number.isFinite(annotation.value)) {
          f.params = f.params || {};
          f.params.size = annotation.value;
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
