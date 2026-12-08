/* 从图纸参数建模：把工程图的尺寸标注翻译成特征链。
   纯逻辑（无 DOM / 无 Three.js），可 Node 单测。

   设计原则：
     1. 用户填参数（人读图比 AI 准），软件负责把参数变成精确几何
     2. 输出是「基础形体 + 特征步骤」的描述，交给 FeatureTree 求值
     3. 每个参数都有范围校验，非法值明确报错而不是静默出错
     4. 单位统一 mm
*/
(function (root) {
  'use strict';

  /* ---------- 参数规格 ----------
     每项：key / label / unit / min / max / def / hint
  */
  const SPECS = {
    /* 底座 */
    baseDia: { label: '底座直径', unit: 'mm', min: 1, max: 2000, def: 88, hint: 'ø' },
    baseThk: { label: '底座厚度', unit: 'mm', min: 0.5, max: 500, def: 14 },
    earRadius: { label: '左耳圆角', unit: 'mm', min: 0, max: 500, def: 15, hint: 'R', note: '0 表示不做耳' },
    earRadiusRight: { label: '右耳圆角', unit: 'mm', min: 0, max: 500, def: 0, hint: 'R', note: '0 表示与左耳相同' },
    holeSpacing: { label: '孔中心距', unit: 'mm', min: 1, max: 2000, def: 65 },
    /* 中间柱与顶套 */
    postDia: { label: '立柱直径', unit: 'mm', min: 1, max: 1000, def: 38, hint: 'ø' },
    postHeight: { label: '立柱高度', unit: 'mm', min: 0.5, max: 1000, def: 21 },
    bossDia: { label: '顶套直径', unit: 'mm', min: 1, max: 1000, def: 52, hint: 'ø' },
    bossHeight: { label: '顶套高度', unit: 'mm', min: 0.5, max: 1000, def: 30 },
    /* 孔 */
    boreDia: { label: '中心通孔', unit: 'mm', min: 0, max: 500, def: 20, hint: 'ø' },
    sideHoleDia: { label: '侧面通孔', unit: 'mm', min: 0, max: 200, def: 14, hint: 'ø' },
    baseHoleDia: { label: '底座孔', unit: 'mm', min: 0, max: 200, def: 12, hint: '2×ø' },
    /* 支耳 */
    lugDia: { label: '支耳直径', unit: 'mm', min: 0, max: 500, def: 32, hint: 'ø' },
    lugHeight: { label: '支耳高度', unit: 'mm', min: 0, max: 500, def: 21 },
    lugOffset: { label: '支耳中心距', unit: 'mm', min: 0, max: 1000, def: 44, hint: '半径方向' },
    /* 键槽 */
    keywayWidth: { label: '键槽宽', unit: 'mm', min: 0, max: 200, def: 0, note: '0 表示不做键槽' },
    keywayDepth: { label: '键槽深', unit: 'mm', min: 0, max: 200, def: 0, note: '0 表示不做键槽' },
    /* 侧开口：宽度直接决定切口在 Z 向的开口，0 表示不切 */
    slotWidth: { label: '开口槽宽', unit: 'mm', min: 0, max: 300, def: 0, note: '0 表示不做开口槽' },
    /* 矩形法兰端盖（中心通孔复用上面的 boreDia，默认值由模板的 defaults 覆盖）
       尺寸默认值来自图纸识别（2026-12-07，置信度中等）：长 X / 宽 Z / 高 Y */
    plateLen: { label: '底板长', unit: 'mm', min: 2, max: 2000, def: 116, hint: 'X' },
    plateWid: { label: '底板宽', unit: 'mm', min: 2, max: 2000, def: 90, hint: 'Z' },
    plateThk: { label: '底板厚度', unit: 'mm', min: 0.5, max: 500, def: 12 },
    cornerR: { label: '四角圆角', unit: 'mm', min: 0, max: 500, def: 10, hint: 'R' },
    cornerHoleDia: { label: '角孔直径', unit: 'mm', min: 0, max: 500, def: 18, hint: '4×ø' },
    cornerSpanX: { label: '角孔距 X', unit: 'mm', min: 0, max: 2000, def: 86 },
    cornerSpanY: { label: '角孔距 Z', unit: 'mm', min: 0, max: 2000, def: 64 },
    bossOD: { label: '凸台直径', unit: 'mm', min: 1, max: 2000, def: 64, hint: 'ø' },
    bossH: { label: '凸台总高', unit: 'mm', min: 1, max: 1000, def: 30 },
    cboreDia: { label: '沉孔直径', unit: 'mm', min: 0, max: 500, def: 42, hint: 'ø' },
    cboreDepth: { label: '沉孔深', unit: 'mm', min: 0, max: 500, def: 5 },
    slotLen: { label: '顶面槽长', unit: 'mm', min: 0, max: 1000, def: 0 },
    slotW: { label: '顶面槽宽', unit: 'mm', min: 0, max: 500, def: 3 },
    slotD: { label: '顶面槽深', unit: 'mm', min: 0, max: 500, def: 1 },
    chamfer: { label: '顶倒角', unit: 'mm', min: 0, max: 200, def: 4, hint: 'C' },
    boltCount: { label: '螺栓孔数', unit: '个', min: 0, max: 24, def: 4, hint: '0 = 不打孔' },
    boltCircle: { label: '螺栓孔分布圆', unit: 'mm', min: 1, max: 2000, def: 60, hint: 'ø' },
    boltDia: { label: '螺栓孔直径', unit: 'mm', min: 0.5, max: 200, def: 8, hint: 'ø' }
  };

  const TEMPLATES = {
    bracket: {
      name: '支架（法兰立柱）',
      desc: '圆底座带左右耳、立柱、顶套和孔。键槽与开口槽默认关闭；侧面通孔沿水平方向',
      keys: ['baseDia', 'baseThk', 'earRadius', 'earRadiusRight', 'holeSpacing', 'postDia', 'postHeight',
        'bossDia', 'bossHeight', 'boreDia', 'sideHoleDia', 'baseHoleDia',
        'lugDia', 'lugHeight', 'lugOffset', 'keywayWidth', 'keywayDepth', 'slotWidth'],
      groups: [
        { id: 'base', title: '底座', keys: ['baseDia', 'baseThk', 'earRadius', 'earRadiusRight', 'holeSpacing'] },
        { id: 'post', title: '立柱', keys: ['postDia', 'postHeight'] },
        { id: 'boss', title: '顶套', keys: ['bossDia', 'bossHeight'] },
        { id: 'holes', title: '孔', keys: ['boreDia', 'sideHoleDia', 'baseHoleDia'], sideAxis: true },
        { id: 'lug', title: '支耳', keys: ['lugDia', 'lugHeight', 'lugOffset'] },
        { id: 'slots', title: '键槽 / 开口槽', keys: ['keywayWidth', 'keywayDepth', 'slotWidth'], optional: true }
      ]
    },
    flange: {
      name: '法兰盘',
      desc: '圆盘 + 中心孔 + 均布螺栓孔',
      keys: ['baseDia', 'baseThk', 'boreDia', 'boltCount', 'boltCircle', 'boltDia'],
      groups: [
        { id: 'base', title: '盘体', keys: ['baseDia', 'baseThk'] },
        { id: 'holes', title: '孔', keys: ['boreDia', 'boltCount', 'boltCircle', 'boltDia'] }
      ]
    },
    shaft: {
      name: '阶梯轴',
      desc: '两段圆柱，键槽默认关闭（宽和深都大于 0 才切）',
      keys: ['postDia', 'postHeight', 'bossDia', 'bossHeight', 'keywayWidth', 'keywayDepth'],
      // 这两个参数名沿用了支架模板，阶梯轴里是两段轴，界面按轴段叫
      labels: {
        postDia: '轴段1 直径', postHeight: '轴段1 长度',
        bossDia: '轴段2 直径', bossHeight: '轴段2 长度',
        keywayWidth: '键槽宽', keywayDepth: '键槽深'
      },
      groups: [
        { id: 'seg1', title: '轴段 1', keys: ['postDia', 'postHeight'] },
        { id: 'seg2', title: '轴段 2', keys: ['bossDia', 'bossHeight'] },
        { id: 'slots', title: '键槽', keys: ['keywayWidth', 'keywayDepth'], optional: true }
      ]
    },
    rectFlange: {
      name: '矩形法兰端盖',
      desc: '矩形底板（四角圆角）+ 四角孔 + 中心凸台，带贯穿通孔、顶部沉孔与凸台顶倒角。顶面槽填 0 则不做',
      keys: ['plateLen', 'plateWid', 'plateThk', 'cornerR', 'cornerHoleDia', 'cornerSpanX', 'cornerSpanY',
        'bossOD', 'bossH', 'boreDia', 'cboreDia', 'cboreDepth', 'slotLen', 'slotW', 'slotD', 'chamfer'],
      defaults: { boreDia: 40 },
      groups: [
        { id: 'base', title: '底板', keys: ['plateLen', 'plateWid', 'plateThk', 'cornerR'] },
        { id: 'boss', title: '凸台', keys: ['bossOD', 'bossH', 'chamfer'] },
        { id: 'holes', title: '孔', keys: ['boreDia', 'cboreDia', 'cboreDepth', 'cornerHoleDia', 'cornerSpanX', 'cornerSpanY'] },
        { id: 'slots', title: '顶面槽', keys: ['slotLen', 'slotW', 'slotD'], optional: true }
      ]
    },
    generic: {
      name: '通用特征组合',
      desc: '自由声明基体、凸台、孔、槽、圆角等特征链；多特征支架不必硬套固定模板。标注可绑定到具体特征。',
      keys: [],
      groups: [],
      mode: 'generic'
    }
  };

  /* ---------- 校验 ---------- */
  function validateParams(params, keys) {
    const errors = [];
    const clean = {};
    const list = keys || Object.keys(params || {});
    list.forEach(k => {
      const spec = SPECS[k];
      if (!spec) { errors.push({ key: k, message: '未知参数 ' + k }); return; }
      const raw = params[k];
      const v = typeof raw === 'string' ? parseFloat(raw) : raw;
      if (!Number.isFinite(v)) {
        errors.push({ key: k, message: spec.label + ' 必须是数字' });
        return;
      }
      if (v < spec.min || v > spec.max) {
        errors.push({ key: k, message: spec.label + ' 超出范围 [' + spec.min + ', ' + spec.max + ']' });
        return;
      }
      clean[k] = v;
    });
    return { ok: errors.length === 0, errors, params: clean };
  }

  /* 几何合理性检查：参数之间不能自相矛盾 */
  function checkGeometry(p) {
    const issues = [];
    if (p.boreDia > 0 && p.boreDia >= Math.min(p.bossDia, p.postDia)) {
      issues.push('中心通孔 ø' + p.boreDia + ' 必须小于立柱/顶套直径');
    }
    if (p.sideHoleDia > 0 && p.sideHoleDia >= p.postHeight) {
      issues.push('侧面通孔 ø' + p.sideHoleDia + ' 大于立柱高度，会切穿');
    }
    if (p.lugDia > 0 && p.lugOffset <= 0) {
      issues.push('有支耳时偏置必须大于 0');
    }
    if (p.baseHoleDia > 0 && p.holeSpacing <= 0) {
      issues.push('有底座孔时孔中心距必须大于 0');
    }
    // 耳部圆心落在安装孔上。孔要么在底座圆盘内，要么两侧耳半径都包得住孔径。
    if (p.baseHoleDia > 0 && p.holeSpacing > 0 && p.baseDia > 0) {
      const ears = earPlacement(p);
      const holeR = p.baseHoleDia / 2;
      const z = p.holeSpacing / 2;
      const inBase = z + holeR <= p.baseDia / 2 + 1e-6;
      const inEars = ears.leftR + 1e-6 >= holeR && ears.rightR + 1e-6 >= holeR;
      if (!inBase && !inEars) {
        issues.push('底座孔超出底座或耳部（孔距 ' + p.holeSpacing + '，孔径 ø' + p.baseHoleDia + '）');
      }
    }
    if ((p.keywayWidth > 0) !== (p.keywayDepth > 0)) {
      issues.push('键槽的宽和深要同时大于 0，填 0 表示不做键槽');
    }
    if (p.keywayWidth > 0 && p.bossDia > 0 && p.keywayWidth >= p.bossDia) {
      issues.push('键槽宽 ' + p.keywayWidth + ' 不小于顶套直径');
    }
    if (p.keywayDepth > 0 && p.postDia > 0 && p.keywayDepth >= p.postDia / 2) {
      issues.push('键槽过深，会切穿立柱');
    }
    if (p.slotWidth > 0 && p.bossDia > 0 && p.slotWidth >= p.bossDia) {
      issues.push('开口槽宽不小于顶套直径');
    }
    return issues;
  }

  /* 侧面通孔轴向：x/z 为水平，y 为竖直。缺省 z（前后方向钻通立柱）。 */
  function sideAxisOf(raw) {
    const a = String(raw && raw.sideHoleAxis || 'z').toLowerCase();
    return a === 'x' || a === 'y' || a === 'z' ? a : 'z';
  }

  /* 左右耳：右耳填 0 时跟左耳；左耳填 0 且右耳也是 0 则不建耳。
     耳心放在安装孔上（有孔距），否则贴在底座半径处。 */
  function earPlacement(p) {
    const leftR = p.earRadius > 0 ? p.earRadius : 0;
    const rightSpecified = p.earRadiusRight > 0;
    const rightR = rightSpecified ? p.earRadiusRight : leftR;
    const half = p.holeSpacing > 0 ? p.holeSpacing / 2 : (p.baseDia > 0 ? p.baseDia / 2 : 0);
    return {
      leftR: leftR,
      rightR: (leftR > 0 || rightSpecified) ? rightR : 0,
      zL: -half,
      zR: half
    };
  }

  function addCyl(box, x, y0, y1, z, r) {
    box.minX = Math.min(box.minX, x - r);
    box.maxX = Math.max(box.maxX, x + r);
    box.minZ = Math.min(box.minZ, z - r);
    box.maxZ = Math.max(box.maxZ, z + r);
    box.minY = Math.min(box.minY, y0);
    box.maxY = Math.max(box.maxY, y1);
  }

  function emptyBox() {
    return { minX: Infinity, maxX: -Infinity, minY: 0, maxY: 0, minZ: Infinity, maxZ: -Infinity };
  }

  function boxSize(box) {
    if (!Number.isFinite(box.minX)) return { x: 0, y: 0, z: 0 };
    return {
      x: box.maxX - box.minX,
      y: box.maxY - box.minY,
      z: box.maxZ - box.minZ
    };
  }

  /* 未切削前的外形包络（长 X / 高 Y / 宽 Z）。减料只会让实测小于等于它。 */
  function bracketEnvelope(p) {
    const box = emptyBox();
    addCyl(box, 0, 0, p.baseThk, 0, p.baseDia / 2);
    if (p.postDia > 0 && p.postHeight > 0) addCyl(box, 0, p.baseThk, p.baseThk + p.postHeight, 0, p.postDia / 2);
    if (p.bossDia > 0 && p.bossHeight > 0) {
      const y0 = p.baseThk + p.postHeight;
      addCyl(box, 0, y0, y0 + p.bossHeight, 0, p.bossDia / 2);
    }
    if (p.lugDia > 0 && p.lugHeight > 0 && p.lugOffset > 0) {
      addCyl(box, p.lugOffset, p.baseThk, p.baseThk + p.lugHeight, 0, p.lugDia / 2);
    }
    const ears = earPlacement(p);
    if (ears.leftR > 0) addCyl(box, 0, 0, p.baseThk, ears.zL, ears.leftR);
    if (ears.rightR > 0) addCyl(box, 0, 0, p.baseThk, ears.zR, ears.rightR);
    return boxSize(box);
  }

  function expectedHoles(template, p) {
    if (template === 'bracket') {
      let n = 0;
      if (p.boreDia > 0) n += 1;
      if (p.baseHoleDia > 0 && p.holeSpacing > 0) n += 2;
      if (p.sideHoleDia > 0 && p.postDia > 0 && p.postHeight > 0) n += 2;
      return n;
    }
    if (template === 'flange') {
      const n = Math.max(0, Math.min(24, Math.round(p.boltCount || 0)));
      return (p.boreDia > 0 ? 1 : 0) + n;
    }
    if (template === 'rectFlange') {
      let n = 0;
      if (p.boreDia > 0) n += 1;
      if (p.cboreDia > 0 && p.cboreDepth > 0) n += 1;
      if (p.cornerHoleDia > 0) n += 4;
      return n;
    }
    return 0;
  }

  function envelopeSlack(template, p) {
    const s = { x: 0, y: 0, z: 0 };
    if (template === 'bracket') {
      if (p.slotWidth > 0) s.x = p.bossDia || 0;
      if (p.keywayWidth > 0 && p.keywayDepth > 0) s.z = p.keywayDepth;
    } else if (template === 'shaft') {
      if (p.keywayWidth > 0 && p.keywayDepth > 0) s.z = p.keywayDepth;
    } else if (template === 'rectFlange') {
      if (p.slotW > 0 && p.slotD > 0) s.y = p.slotD;
    }
    return s;
  }

  function groupsFor(templateId) {
    const tpl = TEMPLATES[templateId];
    if (!tpl) return [];
    if (tpl.groups && tpl.groups.length) return tpl.groups;
    return [{ id: 'all', title: '参数', keys: tpl.keys.slice() }];
  }

  /* ---------- 生成特征链 ----------
     返回 { base:{baseType,params}, features:[{type,params,op,note}] , meta }
     features 里带 note 字段用于 UI 显示来源（对应图纸哪个标注）
  */
  function buildBracket(raw) {
    const v = validateParams(raw, TEMPLATES.bracket.keys);
    if (!v.ok) return { ok: false, errors: v.errors };
    const p = v.params;
    const geo = checkGeometry(p);
    if (geo.length) return { ok: false, errors: geo.map(m => ({ key: 'geometry', message: m })) };

    const features = [];
    const axis = sideAxisOf(raw);

    // 底座圆柱为主基体，左右耳是贴在安装孔上的圆盘（0 则不建）
    const base = { baseType: 'cylinder', params: { dia: p.baseDia, h: p.baseThk } };
    const ears = earPlacement(p);
    if (ears.leftR > 0) {
      features.push({
        type: 'boss', op: 'union',
        params: {
          dia: ears.leftR * 2, h: p.baseThk,
          pos: [0, p.baseThk / 2, ears.zL], posExplicit: true, relative: false
        },
        note: '左耳 R' + ears.leftR
      });
    }
    if (ears.rightR > 0) {
      features.push({
        type: 'boss', op: 'union',
        params: {
          dia: ears.rightR * 2, h: p.baseThk,
          pos: [0, p.baseThk / 2, ears.zR], posExplicit: true, relative: false
        },
        note: '右耳 R' + ears.rightR
      });
    }

    // 立柱叠在底座上
    if (p.postHeight > 0 && p.postDia > 0) {
      features.push({
        type: 'boss', op: 'union',
        // 工具体中心对齐：pos.y = 底面 + h/2
        params: { dia: p.postDia, h: p.postHeight, pos: [0, p.baseThk + p.postHeight / 2, 0], posExplicit: true },
        note: '立柱 ø' + p.postDia + '×' + p.postHeight,
        placement: { kind: 'stack', y: p.baseThk }
      });
    }

    // 顶套
    if (p.bossHeight > 0 && p.bossDia > 0) {
      const bossBottomPos = p.baseThk + p.postHeight;
      features.push({
        type: 'boss', op: 'union',
        params: { dia: p.bossDia, h: p.bossHeight, pos: [0, bossBottomPos + p.bossHeight / 2, 0], posExplicit: true },
        note: '顶套 ø' + p.bossDia + '×' + p.bossHeight,
        placement: { kind: 'stack', y: bossBottomPos }
      });
    }

    // 支耳
    if (p.lugDia > 0 && p.lugHeight > 0 && p.lugOffset > 0) {
      features.push({
        type: 'boss', op: 'union',
        params: {
          dia: p.lugDia, h: p.lugHeight,
          // 图纸上的 44 是支耳中心到主轴线的距离；
          // 但底座半径 44 已经到边缘，支耳再往外会超出包围盒。
          // 按图纸：支耳贴在底座侧边，中心 = 底座半径 - 支耳半径 + 偏置修正
          // 图纸：支耳中心在底座外圆上，即 X = 底座半径（52/2=44 ->
          // 实际图纸标的 44 就是这个半径方向距离）。
          pos: [p.lugOffset, p.baseThk + p.lugHeight / 2, 0],
          posExplicit: true
        },
        note: '支耳 ø' + p.lugDia + '×' + p.lugHeight + '，偏置 ' + p.lugOffset,
        placement: { kind: 'offset', x: p.lugOffset, y: p.baseThk }
      });
    }

    // 中心通孔（贯穿顶套）
    if (p.boreDia > 0) {
      const top = p.baseThk + p.postHeight + p.bossHeight;
      features.push({
        type: 'hole', op: 'subtract',
        params: { dia: p.boreDia, depth: top * 2 + 20, pos: [0, top, 0], posExplicit: true },
        note: '中心通孔 ø' + p.boreDia
      });
    }

    // 底座孔（两侧）
    if (p.baseHoleDia > 0 && p.holeSpacing > 0) {
      [-1, 1].forEach(sgn => {
        features.push({
          type: 'hole', op: 'subtract',
          params: {
            dia: p.baseHoleDia, depth: p.baseThk * 3 + 10,
            pos: [0, p.baseThk, sgn * p.holeSpacing / 2], posExplicit: true
          },
          note: '底座孔 ø' + p.baseHoleDia + '（' + (sgn < 0 ? '后' : '前') + '）'
        });
      });
    }

    // 侧面通孔：默认沿 Z 水平钻通立柱（前后），不再做成竖直的 Y 向圆柱。
    // relative:false 免得按竖直孔把深度拉成长条。
    if (p.sideHoleDia > 0 && p.postDia > 0 && p.postHeight > 0) {
      const y = p.baseThk + p.postHeight / 2;
      const depth = axis === 'y' ? p.postHeight * 3 + 10 : p.postDia * 2;
      [-1, 1].forEach(sgn => {
        const pos = axis === 'x'
          ? [sgn * (p.postDia / 2), y, 0]
          : axis === 'y'
            ? [sgn * (p.postDia / 2), p.baseThk + p.postHeight, 0]
            : [0, y, sgn * (p.postDia / 2)];
        features.push({
          type: 'hole', op: 'subtract',
          params: {
            dia: p.sideHoleDia, depth: depth, axis: axis,
            pos: pos, posExplicit: true, relative: false
          },
          note: '侧面通孔 ø' + p.sideHoleDia + '（' + (sgn < 0 ? '后' : '前') + '，沿 ' + axis.toUpperCase() + '）'
        });
      });
    }

    // 键槽（顶套上）
    if (p.keywayWidth > 0 && p.keywayDepth > 0) {
      // 键槽切在顶套外圆上，沿轴向居中：
      // y 取顶套高度中点，工具体才会真正切进材料
      const bossBottom = p.baseThk + p.postHeight;
      const bossMid = bossBottom + p.bossHeight / 2;
      features.push({
        type: 'keyway', op: 'subtract',
        params: {
          len: p.bossDia, width: p.keywayWidth, depth: p.keywayDepth,
          shaftR: p.bossDia / 2, pos: [0, bossMid, 0], posExplicit: true
        },
        note: '键槽 ' + p.keywayWidth + '×' + p.keywayDepth + '（顶套外圆）'
      });
    }

    // 开口槽：从顶套 +X 侧切进去。width 是世界 Z 向开口，必须等于 slotWidth。
    // step 工具体从 pos.y 向上长 depth，所以 pos.y 落在顶套底面稍下。
    if (p.slotWidth > 0 && p.bossDia > 0 && p.bossHeight > 0) {
      const bossBottom = p.baseThk + p.postHeight;
      features.push({
        type: 'step', op: 'subtract',
        params: {
          len: p.bossDia,
          width: p.slotWidth,
          depth: p.bossHeight + 2,
          pos: [p.bossDia * 0.35, bossBottom - 1, 0],
          posExplicit: true,
          relative: false
        },
        note: '开口槽宽 ' + p.slotWidth + '（顶套侧开口）'
      });
    }

    const env = bracketEnvelope(p);
    return {
      ok: true,
      base,
      features,
      meta: {
        template: 'bracket',
        noteCount: features.length,
        totalHeight: p.baseThk + p.postHeight + p.bossHeight,
        envelope: env,
        slack: envelopeSlack('bracket', p),
        holes: expectedHoles('bracket', p),
        sideHoleAxis: axis,
        summary: '支架 ø' + p.baseDia + '×' + (p.baseThk + p.postHeight + p.bossHeight)
          + ' · 外形 ' + trimNum(env.x) + '×' + trimNum(env.z) + '×' + trimNum(env.y)
      }
    };
  }

  function trimNum(v) {
    const n = Math.round(v * 10) / 10;
    return Math.abs(n - Math.round(n)) < 1e-6 ? String(Math.round(n)) : String(n);
  }

  function buildFlange(raw) {
    const v = validateParams(raw, ['baseDia', 'baseThk', 'boreDia', 'boltCount', 'boltCircle', 'boltDia']);
    if (!v.ok) return { ok: false, errors: v.errors };
    const p = v.params;
    // 螺栓孔参数现在是表单里的正式字段（以前写死 4×ø8 / ø60，用户改不了）
    const boltCount = Number.isFinite(p.boltCount) ? p.boltCount : 4;
    const boltCircle = Number.isFinite(p.boltCircle) ? p.boltCircle : 60;
    const boltDia = Number.isFinite(p.boltDia) ? p.boltDia : 8;
    if (boltCount > 0 && boltCircle / 2 + boltDia / 2 >= p.baseDia / 2) {
      return { ok: false, errors: [{ key: 'boltCircle', message: '螺栓孔分布圆太大，孔会超出法兰外圆' }] };
    }
    const features = [];
    if (p.boreDia > 0) {
      features.push({
        type: 'hole', op: 'subtract',
        params: { dia: p.boreDia, depth: p.baseThk * 3 + 10, pos: [0, p.baseThk, 0], posExplicit: true },
        note: '中心孔 ø' + p.boreDia
      });
    }
    const n = Math.max(0, Math.min(24, Math.round(boltCount)));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      features.push({
        type: 'hole', op: 'subtract',
        params: {
          dia: boltDia, depth: p.baseThk * 3 + 10,
          pos: [Math.cos(a) * boltCircle / 2, p.baseThk, Math.sin(a) * boltCircle / 2],
          posExplicit: true
        },
        note: '螺栓孔 ø' + boltDia + ' #' + (i + 1)
      });
    }
    return {
      ok: true,
      base: { baseType: 'cylinder', params: { dia: p.baseDia, h: p.baseThk } },
      features,
      meta: {
        template: 'flange',
        totalHeight: p.baseThk,
        envelope: { x: p.baseDia, y: p.baseThk, z: p.baseDia },
        slack: envelopeSlack('flange', p),
        holes: expectedHoles('flange', p),
        summary: '法兰 ø' + p.baseDia + '×' + p.baseThk + ' · ' + n + '×ø' + boltDia
          + ' · 外形 ' + trimNum(p.baseDia) + '×' + trimNum(p.baseDia) + '×' + trimNum(p.baseThk)
      }
    };
  }

  function buildShaft(raw) {
    const v = validateParams(raw, ['postDia', 'postHeight', 'bossDia', 'bossHeight', 'keywayWidth', 'keywayDepth']);
    if (!v.ok) return { ok: false, errors: v.errors };
    const p = v.params;
    if ((p.keywayWidth > 0) !== (p.keywayDepth > 0)) {
      return { ok: false, errors: [{ key: 'keywayWidth', message: '键槽的宽和深要同时大于 0，填 0 表示不做键槽' }] };
    }
    const features = [];
    // 第一段为主基体，第二段叠加
    if (p.bossHeight > 0) {
      features.push({
        type: 'boss', op: 'union',
        params: { dia: p.bossDia, h: p.bossHeight },
        note: '第二段 ø' + p.bossDia + '×' + p.bossHeight,
        placement: { kind: 'stack', y: p.postHeight }
      });
    }
    if (p.keywayWidth > 0 && p.keywayDepth > 0) {
      features.push({
        type: 'keyway', op: 'subtract',
        params: {
          len: p.postHeight, width: p.keywayWidth, depth: p.keywayDepth,
          shaftR: p.postDia / 2, pos: [0, p.postHeight / 2, 0], posExplicit: true
        },
        note: '键槽 ' + p.keywayWidth + '×' + p.keywayDepth
      });
    }
    const dx = Math.max(p.postDia, p.bossDia);
    const hy = p.postHeight + p.bossHeight;
    return {
      ok: true,
      base: { baseType: 'cylinder', params: { dia: p.postDia, h: p.postHeight } },
      features,
      meta: {
        template: 'shaft',
        totalHeight: hy,
        envelope: { x: dx, y: hy, z: dx },
        slack: envelopeSlack('shaft', p),
        holes: 0,
        summary: '轴 ø' + p.postDia + '+' + p.bossDia + ' · 外形 ' + trimNum(dx) + '×' + trimNum(dx) + '×' + trimNum(hy)
      }
    };
  }

  /* ---------- 矩形法兰端盖 ---------- */
  const RECT_CORNERS = [
    { sx: 1, sz: 1, name: '右前' }, { sx: -1, sz: 1, name: '左前' },
    { sx: -1, sz: -1, name: '左后' }, { sx: 1, sz: -1, name: '右后' }
  ];

  /* 四角孔是否切穿底板圆角。圆角圆弧只在「角点象限」内才是材料边界：
     在角点局部坐标里（u、v 都朝角点为正），圆弧圆心 a=(L/2-R, W/2-R)，孔心 h。
     孔到圆弧的最近点若落在圆弧段上（h 在角点象限内），间隙 = |d-R| - r；
     否则最近点是圆弧端点（在直边上），由直边方向的检查负责。 */
  function cornerHoleClearsRound(L, W, R, hu, hv, r) {
    const dx = hu - (L / 2 - R), dz = hv - (W / 2 - R);
    const d = Math.hypot(dx, dz);
    if (d < 1e-9) return -R - r;
    if (dx >= 0 && dz >= 0) return Math.abs(d - R) - r;
    return Infinity;
  }

  /* 几何合理性检查（矩形法兰端盖） */
  function checkRectFlangeGeometry(p) {
    const issues = [];
    const hb = p.bossH - p.plateThk;                // 凸台露出底板的高度
    const topDia = p.bossOD - 2 * p.chamfer;        // 倒角后的凸台顶面直径
    if (hb <= 0) issues.push('凸台总高 ' + p.bossH + ' 必须大于底板厚度 ' + p.plateThk);
    if (p.bossOD > p.plateLen || p.bossOD > p.plateWid) {
      issues.push('凸台 ø' + p.bossOD + ' 大于底板 ' + p.plateLen + '×' + p.plateWid);
    }
    if (p.cornerR >= Math.min(p.plateLen, p.plateWid) / 2) {
      issues.push('四角圆角 R' + p.cornerR + ' 过大，必须小于底板短边的一半');
    }
    if (p.chamfer > 0 && p.chamfer >= hb) {
      issues.push('顶倒角 C' + p.chamfer + ' 必须小于凸台露出高度 ' + hb);
    }
    if (p.boreDia >= topDia) {
      issues.push('中心通孔 ø' + p.boreDia + ' 必须小于凸台顶面直径 ø' + topDia);
    }
    if (p.cboreDia > 0 || p.cboreDepth > 0) {
      if (p.cboreDia <= 0 || p.cboreDepth <= 0) {
        issues.push('顶部沉孔的直径与深度必须同时大于 0');
      } else if (p.boreDia <= 0) {
        issues.push('有顶部沉孔时中心通孔必须大于 0');
      } else {
        if (p.cboreDia <= p.boreDia) issues.push('沉孔 ø' + p.cboreDia + ' 必须大于中心通孔 ø' + p.boreDia + '，否则沉孔无效');
        if (p.cboreDia >= topDia) issues.push('沉孔 ø' + p.cboreDia + ' 必须小于凸台顶面直径 ø' + topDia + '，否则顶面被切光');
        if (p.cboreDepth >= hb) issues.push('沉孔深 ' + p.cboreDepth + ' 必须小于凸台露出高度 ' + hb);
      }
    }
    if (p.cornerHoleDia > 0) {
      const r = p.cornerHoleDia / 2, hu = p.cornerSpanX / 2, hv = p.cornerSpanY / 2;
      if (hu + r > p.plateLen / 2) issues.push('四角孔超出底板长度方向（孔距 ' + p.cornerSpanX + ' + 孔 ø' + p.cornerHoleDia + '）');
      if (hv + r > p.plateWid / 2) issues.push('四角孔超出底板宽度方向（孔距 ' + p.cornerSpanY + ' + 孔 ø' + p.cornerHoleDia + '）');
      if (Math.hypot(hu, hv) < (p.bossOD + p.cornerHoleDia) / 2) issues.push('四角孔与中心凸台 ø' + p.bossOD + ' 相交');
      if (p.cornerR > 0 && cornerHoleClearsRound(p.plateLen, p.plateWid, p.cornerR, hu, hv, r) <= 0) {
        issues.push('四角孔切穿底板圆角 R' + p.cornerR + '，请缩小圆角或调整孔距');
      }
    }
    if (p.slotW > 0 || p.slotD > 0) {
      if (p.slotW <= 0 || p.slotD <= 0) {
        issues.push('顶面槽的宽与深必须同时大于 0');
      } else {
        if (p.slotD >= hb) issues.push('槽深 ' + p.slotD + ' 必须小于凸台露出高度 ' + hb);
        if (p.slotW >= topDia) issues.push('槽宽 ' + p.slotW + ' 必须小于凸台顶面直径 ø' + topDia);
        if (p.slotLen > p.bossOD) issues.push('槽长 ' + p.slotLen + ' 大于凸台直径 ø' + p.bossOD);
        const inner = p.cboreDia > 0 && p.cboreDepth > 0 ? p.cboreDia : p.boreDia;
        const len = p.slotLen > 0 ? p.slotLen : topDia;
        if (len <= inner) issues.push('槽长 ' + len + ' 不大于孔径 ø' + inner + '，槽全部落在孔内，切不到材料');
      }
    }
    return issues;
  }

  /* 生成特征链：底板 box → 四角圆角 → 凸台 + 顶倒角（union）→ 通孔 / 沉孔 / 四角孔 / 顶面槽（subtract）
     所有 union 放在 subtract 之前：圆角回填的圆盘会盖住角孔位置，必须先回填再钻孔。 */
  function buildRectFlange(raw) {
    const v = validateParams(raw, TEMPLATES.rectFlange.keys);
    if (!v.ok) return { ok: false, errors: v.errors };
    const p = v.params;
    const geo = checkRectFlangeGeometry(p);
    if (geo.length) return { ok: false, errors: geo.map(m => ({ key: 'geometry', message: m })) };

    const features = [];
    const L = p.plateLen, W = p.plateWid, T = p.plateThk;
    const hb = p.bossH - T;                         // 凸台露出底板的高度
    const topDia = p.bossOD - 2 * p.chamfer;
    const base = { baseType: 'box', params: { len: L, wid: W, h: T } };

    // 四角圆角：现有 fillet 工具是「挖凹口」（圆柱减方块），做不出外凸圆角；
    // 改为两步：切掉角上的 R×R 方块，再回填一个与两条直边相切的圆盘（露出四分之一即为圆角）。
    if (p.cornerR > 0) {
      const R = p.cornerR;
      RECT_CORNERS.forEach(c => {
        const tag = '底板圆角 R' + R + '（' + c.name + '）';
        features.push({
          type: 'step', op: 'subtract',
          params: { len: R, width: R, depth: T + 2, pos: [c.sx * (L / 2 - R / 2), -1, c.sz * (W / 2 - R / 2)] },
          note: tag + ' · 切角'
        });
        features.push({
          type: 'boss', op: 'union',
          params: { dia: 2 * R, h: T, pos: [c.sx * (L / 2 - R), T / 2, c.sz * (W / 2 - R)] },
          note: tag + ' · 回填'
        });
      });
    }

    // 中心凸台：有倒角时圆柱只做到倒角起点，顶部锥段单独一个节点
    const cylH = p.chamfer > 0 ? hb - p.chamfer : hb;
    features.push({
      type: 'boss', op: 'union',
      params: { dia: p.bossOD, h: cylH, pos: [0, T + cylH / 2, 0] },
      note: '中心凸台 ø' + p.bossOD + '，顶面高 ' + p.bossH + '（' + T + '+' + hb + '）'
    });
    if (p.chamfer > 0) {
      // 现有 chamfer 类型是切竖棱的直角楔形，做不出回转体顶边的环形倒角。
      // 用锥台特征叠一个 45° 锥段：底面 ø=凸台、顶面 ø=凸台−2C、高 C。
      features.push({
        type: 'frustum', op: 'union',
        params: {
          bottomDia: p.bossOD, topDia, h: p.chamfer,
          pos: [0, p.bossH - p.chamfer / 2, 0], relative: false
        },
        note: '凸台顶倒角 C' + p.chamfer + '（' + p.chamfer + '×45°）'
      });
    }

    // 中心通孔（贯穿）：工具体以 pos 为中心，深度给足才能穿到底
    if (p.boreDia > 0) {
      features.push({
        type: 'hole', op: 'subtract',
        params: { dia: p.boreDia, depth: p.bossH * 2 + 20, pos: [0, p.bossH, 0] },
        note: '中心通孔 ø' + p.boreDia + '（贯穿）'
      });
    }
    // 顶部沉孔：countersinkCyl 的柱形头部在工具体顶端。
    // 相对定位会把工具体以 pos 为中心对称加长，头部就被推出零件之外切不到东西；
    // 这里关掉相对定位自己算：工具体顶端 = 凸台顶面，直段向下穿透整个零件。
    if (p.cboreDia > 0 && p.cboreDepth > 0) {
      const cbDepth = p.bossH + 10;
      features.push({
        type: 'countersinkCyl', op: 'subtract',
        params: {
          dia: p.boreDia, headDia: p.cboreDia, headDepth: p.cboreDepth,
          depth: cbDepth, pos: [0, p.bossH - cbDepth / 2, 0], relative: false
        },
        note: '顶部沉孔 ø' + p.cboreDia + '×' + p.cboreDepth
      });
    }
    // 四角孔（矩形分布）
    if (p.cornerHoleDia > 0) {
      RECT_CORNERS.forEach(c => {
        features.push({
          type: 'hole', op: 'subtract',
          params: {
            dia: p.cornerHoleDia, depth: T * 3 + 10,
            pos: [c.sx * p.cornerSpanX / 2, T, c.sz * p.cornerSpanY / 2]
          },
          note: '四角孔 ø' + p.cornerHoleDia + '（' + c.name + '）'
        });
      });
    }
    // 顶面小槽：step 工具体从 pos.y 向上生长，pos 落在槽底，再多长 2mm 露出顶面
    if (p.slotW > 0 && p.slotD > 0) {
      const len = p.slotLen > 0 ? p.slotLen : topDia;
      features.push({
        type: 'step', op: 'subtract',
        params: { len: len, width: p.slotW, depth: p.slotD + 2, pos: [0, p.bossH - p.slotD, 0] },
        note: '顶面槽 ' + len + '×' + p.slotW + '×' + p.slotD + (p.slotLen > 0 ? '' : '（贯通顶面）')
      });
    }

    return {
      ok: true,
      base,
      features,
      meta: {
        template: 'rectFlange',
        noteCount: features.length,
        totalHeight: p.bossH,
        envelope: { x: L, y: p.bossH, z: W },
        slack: envelopeSlack('rectFlange', p),
        holes: expectedHoles('rectFlange', p),
        summary: '矩形法兰 ' + L + '×' + W + '×' + T + '，凸台 ø' + p.bossOD + '×' + p.bossH
          + ' · 外形 ' + trimNum(L) + '×' + trimNum(W) + '×' + trimNum(p.bossH)
      }
    };
  }

  const BUILDERS = { bracket: buildBracket, flange: buildFlange, shaft: buildShaft, rectFlange: buildRectFlange ,
    generic: buildGeneric
  };


  /* ---------- 通用特征组合 / 标注来源 ---------- */
  function formatSource(raw) {
    if (!raw) return '';
    if (typeof raw === 'string') return raw.indexOf('来自标注') === 0 ? raw : ('来自标注 ' + raw);
    if (raw.text) return formatSource(raw.text);
    if (raw.kind === 'diameter' && Number.isFinite(raw.value)) return '来自标注 ø' + raw.value;
    if (raw.kind === 'radius' && Number.isFinite(raw.value)) return '来自标注 R' + raw.value;
    if (Number.isFinite(raw.value)) return '来自标注 ' + raw.value;
    return '';
  }

  function applySourcesToBuild(result, sources) {
    if (!result || !result.ok || !sources) return result;
    result.paramSources = Object.assign({}, sources);
    (result.features || []).forEach(f => {
      if (f.sourceKey && sources[f.sourceKey]) f.source = formatSource(sources[f.sourceKey]);
      if (!f.source && f.note && sources._byNote && sources._byNote[f.note]) {
        f.source = formatSource(sources._byNote[f.note]);
      }
    });
    return result;
  }

  function buildGeneric(raw) {
    if (!root.FeatureCompose) {
      return { ok: false, errors: [{ key: 'generic', message: 'FeatureCompose 未加载' }] };
    }
    const chain = raw && raw.chain ? raw.chain : raw;
    const built = root.FeatureCompose.build(chain || root.FeatureCompose.createEmpty());
    if (!built.ok) return built;
    // 多特征链：保留各特征 source/bindingText，并保证 envelope/holes 可供 mm verify
    if (!built.meta) built.meta = {};
    if (!built.meta.envelope) {
      const bp = (built.base && built.base.params) || {};
      if (built.base && built.base.baseType === 'box') {
        built.meta.envelope = {
          x: bp.sx || bp.len || 100,
          y: bp.sy || bp.h || 20,
          z: bp.sz || bp.wid || 80
        };
      } else {
        built.meta.envelope = { x: bp.dia || 88, y: bp.h || 14, z: bp.dia || 88 };
      }
      built.meta.slack = built.meta.slack || { x: 2, y: 2, z: 2 };
    }
    if (built.meta.holes == null) {
      built.meta.holes = (built.features || []).filter(f =>
        f.type === 'hole' || f.type === 'blindHole' || f.type === 'counterbore'
        || f.type === 'countersinkCyl' || f.type === 'countersink').length;
    }
    (built.features || []).forEach(f => {
      if (!f.source && f.note && /^来自标注/.test(f.note)) f.source = f.note;
    });
    if (raw && raw.sources) applySourcesToBuild(built, raw.sources);
    return built;
  }

  function build(templateId, raw) {
    const fn = BUILDERS[templateId];
    if (!fn) return { ok: false, errors: [{ key: 'template', message: '未知模板 ' + templateId }] };
    try {
      const input = raw || {};
      if (templateId === 'generic') return fn(input);
      const result = fn(input);
      if (result && result.ok && input.sources) applySourcesToBuild(result, input.sources);
      // 把 sources 写进 features.note 旁的 source，供参数面板显示「来自标注 …」
      if (result && result.ok && input.sources) {
        result.features = (result.features || []).map(f => {
          const src = f.source || (input.sources[f.paramKey] ? formatSource(input.sources[f.paramKey]) : null);
          return src ? Object.assign({}, f, { source: src }) : f;
        });
      }
      return result;
    } catch (e) {
      return { ok: false, errors: [{ key: 'internal', message: e.message }] };
    }
  }

  function defaultsFor(templateId) {
    const tpl = TEMPLATES[templateId];
    if (!tpl) return {};
    const out = {};
    tpl.keys.forEach(k => { if (SPECS[k]) out[k] = SPECS[k].def; });
    if (tpl.defaults) Object.assign(out, tpl.defaults);   // 同一参数在不同模板里的默认值可以不同
    if (tpl.extra) Object.assign(out, tpl.extra);
    return out;
  }

  /* ---------- 图纸标注解析 ----------
     把 "ø52"、"R15"、"2×ø12" 这类工程符号解析成结构化尺寸。
     这是第二级（标注半自动提取）的基础。
  */
  function parseDrawingNotes(text) {
    const src = String(text || '');
    const out = [];
    // 直径：ø52 / φ52 / ⌀52 / 直径 52
    const diaRe = /(?:[øφ⌀Φ]|直径\s*[:=]?)\s*(\d+(?:\.\d+)?)/g;
    let m;
    while ((m = diaRe.exec(src))) {
      out.push({ kind: 'diameter', value: parseFloat(m[1]), raw: m[0] });
    }
    // 半径：R15
    const radRe = /\bR\s*(\d+(?:\.\d+)?)/g;
    while ((m = radRe.exec(src))) {
      out.push({ kind: 'radius', value: parseFloat(m[1]), raw: m[0] });
    }
    // 数量×直径：2×ø12 / 4-ø8
    const multRe = /(\d+)\s*[×x\-]\s*[øφ⌀Φ]\s*(\d+(?:\.\d+)?)/g;
    while ((m = multRe.exec(src))) {
      out.push({ kind: 'countedDiameter', count: parseInt(m[1], 10), value: parseFloat(m[2]), raw: m[0] });
    }
    // 纯数字（可能是长度）
    const numRe = /\b(\d+(?:\.\d+)?)\b(?!\s*(?:mm|°|%))/g;
    while ((m = numRe.exec(src))) {
      const v = parseFloat(m[1]);
      if (!out.some(o => o.value === v && o.raw === m[0])) {
        out.push({ kind: 'length', value: v, raw: m[0] });
      }
    }
    return out;
  }

  /* 把解析结果建议填入参数（尽力而为，不保证正确） */
  function suggestParams(notes, templateId) {
    const tpl = TEMPLATES[templateId] || TEMPLATES.bracket;
    const suggestions = {};
    const diameters = notes.filter(n => n.kind === 'diameter').map(n => n.value).sort((a, b) => b - a);
    const radii = notes.filter(n => n.kind === 'radius').map(n => n.value);
    if (diameters.length) {
      suggestions.baseDia = diameters[0];
      if (diameters.length > 1) suggestions.bossDia = diameters[1];
      if (diameters.length > 2) suggestions.postDia = diameters[2];
      if (diameters.length > 3) suggestions.boreDia = diameters[3];
    }
    if (radii.length) suggestions.earRadius = radii[0];
    if (radii.length > 1 && radii[1] !== radii[0]) suggestions.earRadiusRight = radii[1];
    return suggestions;
  }

  const api = {
    SPECS, TEMPLATES, validateParams, checkGeometry,
    build, buildBracket, buildFlange, buildShaft, buildRectFlange, buildGeneric,
    checkRectFlangeGeometry, formatSource, applySourcesToBuild,
    defaultsFor, parseDrawingNotes, suggestParams,
    groupsFor, earPlacement, expectedHoles, envelopeSlack, sideAxisOf
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DrawingParams = api;
})(typeof window === 'object' ? window : globalThis);
