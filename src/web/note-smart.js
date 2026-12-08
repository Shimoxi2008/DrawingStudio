/* 智能标注识别：把工程图上的尺寸标注分类到具体参数。

   核心难点：纯数字（30、44、21、14、35、20、65）只凭数值无法判断归属，
   必须结合工程图惯例 + 上下文。本模块用多层证据：

     1. 符号证据（最强）：øNN → 直径类；RNN → 圆角；N×øNN → 等径孔组
     2. 数值排序（强）：同类型直径按大小分配（最大=底座，次大=顶套…）
     3. 工程惯例（中）：总高通常是最大的无符号数字；厚度常出现在零件端部
     4. 数量重复（中）：同一数值出现两次 → 对称特征（如两侧 R15）
     5. 用户确认（最终）：所有推断都给出置信度，让人一眼核验

   纯逻辑，无 DOM，可 Node 单测。
*/
(function (root) {
  'use strict';

  /* ---------- 1. 标注词法分析 ---------- */
  /* 把一段文字切成标注条目。支持：
       ø52  φ52  ⌀52  直径52
       R15  r15
       2×ø12  2-ø12  4xø8
       30  14.5
  */
  function tokenize(text) {
    const src = String(text || '').replace(/[，,；;]/g, ' ');
    const out = [];
    /* 同一标注重复出现是有价值的证据（对称特征如两侧 R15），
       所以不按 raw 去重，而是累计 count。 */
    const push = (item) => {
      const same = out.find(o => o.kind === item.kind && Math.abs(o.value - item.value) < 1e-9);
      if (same) { same.occurrences = (same.occurrences || 1) + 1; return; }
      out.push(item);
    };

    // 计数直径：2×ø12 / 2-ø12 / 4xø8
    const counted = /(\d+)\s*[×xX\-]\s*[øφ⌀ΦΦ]\s*(\d+(?:\.\d+)?)/g;
    let m;
    while ((m = counted.exec(src))) {
      push({ kind: 'countedDia', count: parseInt(m[1], 10), value: parseFloat(m[2]), raw: m[0] });
    }
    // 直径：ø52
    const dia = /[øφ⌀ΦΦ]\s*(\d+(?:\.\d+)?)/g;
    while ((m = dia.exec(src))) {
      // 跳过已被 countedDia 覆盖的位置
      const start = m.index;
      const overlap = out.some(o => o.kind === 'countedDia' && src.indexOf(o.raw) <= start && start < src.indexOf(o.raw) + o.raw.length);
      if (overlap) continue;
      push({ kind: 'dia', value: parseFloat(m[1]), raw: m[0] });
    }
    // 半径：R15
    const rad = /\bR\s*(\d+(?:\.\d+)?)/gi;
    while ((m = rad.exec(src))) {
      push({ kind: 'radius', value: parseFloat(m[1]), raw: m[0] });
    }
    // 剩余纯数字：先把已识别部分抹成空格，避免重复匹配与边界问题
    let rest = src;
    out.forEach(o => {
      rest = rest.split(o.raw).join(' '.repeat(o.raw.length));
    });
    const num = /(\d+(?:\.\d+)?)/g;
    while ((m = num.exec(rest))) {
      const v = parseFloat(m[1]);
      if (!Number.isFinite(v) || v <= 0) continue;
      push({ kind: 'length', value: v, raw: m[1] });
    }
    return out;
  }

  /* ---------- 2. 参数槽位定义 ---------- */
  /* 每个槽位描述它能接收什么类型的标注，以及优先级 */
  const SLOTS = [
    { key: 'baseDia', accepts: ['dia', 'countedDia'], weight: 100, note: '最大直径' },
    { key: 'bossDia', accepts: ['dia', 'countedDia'], weight: 90, note: '次大直径' },
    { key: 'postDia', accepts: ['dia', 'countedDia'], weight: 80, note: '第三直径' },
    { key: 'boreDia', accepts: ['dia', 'countedDia'], weight: 70, note: '中心孔' },
    { key: 'lugDia', accepts: ['dia', 'countedDia'], weight: 55, note: '支耳直径' },
    { key: 'sideHoleDia', accepts: ['dia', 'countedDia'], weight: 50, note: '侧孔' },
    { key: 'baseHoleDia', accepts: ['countedDia', 'dia'], weight: 60, note: '底座孔' },
    { key: 'earRadius', accepts: ['radius'], weight: 95, note: '左耳圆角' },
    { key: 'earRadiusRight', accepts: ['radius'], weight: 90, note: '右耳圆角' },
    { key: 'baseThk', accepts: ['length'], weight: 85, note: '最小长度之一' },
    { key: 'postHeight', accepts: ['length'], weight: 60, note: '中等长度' },
    { key: 'bossHeight', accepts: ['length'], weight: 65, note: '中等长度' },
    { key: 'lugHeight', accepts: ['length'], weight: 50, note: '中等长度' },
    { key: 'holeSpacing', accepts: ['length'], weight: 55, note: '孔中心距' },
    { key: 'lugOffset', accepts: ['length'], weight: 45, note: '支耳中心距' },
    { key: 'keywayWidth', accepts: ['length'], weight: 40, note: '键槽宽' },
    { key: 'keywayDepth', accepts: ['length'], weight: 35, note: '键槽深' },
    { key: 'slotWidth', accepts: ['length'], weight: 30, note: '开口槽宽' }
  ];

  const SLOT_MAP = {};
  SLOTS.forEach(s => { SLOT_MAP[s.key] = s; });

  /* ---------- 3. 智能分配 ---------- */
  /* 返回 { assignments: [{key, value, confidence, evidence, from}], unmatched: [] } */
  function assign(tokens, spec) {
    const specs = spec || {};
    const validKey = k => !specs || Object.keys(specs).length === 0 || !!specs[k];

    /* 3a. 直径类：按数值降序，贪心分配给直径类槽位 */
    const diaTokens = tokens.filter(t => t.kind === 'dia' || t.kind === 'countedDia')
      .slice().sort((a, b) => b.value - a.value);
    const diaSlots = SLOTS.filter(s => s.accepts.indexOf('dia') >= 0 && validKey(s.key))
      .slice().sort((a, b) => b.weight - a.weight);

    const assignments = [];
    const usedTokens = new Set();

    /* 计数直径优先匹配「底座孔」（2×ø12 是典型底座孔）*/
    diaTokens.forEach(t => {
      if (t.kind !== 'countedDia') return;
      const slot = diaSlots.find(s => s.key === 'baseHoleDia' && !assignments.some(a => a.key === 'baseHoleDia'));
      if (slot) {
        assignments.push({
          key: slot.key, value: t.value, confidence: 0.82,
          evidence: '数量 ' + t.count + ' × 直径 ' + t.value + '，符合底座安装孔特征',
          from: t.raw
        });
        usedTokens.add(t);
      }
    });

    /* 其余直径：先按大小确定「实体直径」，再处理「孔类直径」——
       纯按数值排序会出错：ø30 是支耳、ø20 是中心孔，30>20 会把它们排反。
       外径类（底座/顶套/立柱/支耳）吃大值；孔类（中心孔/侧孔）吃小值。 */
    const remaining = diaTokens.filter(t => !usedTokens.has(t));
    const freeDiaSlots = diaSlots.filter(s => !assignments.some(a => a.key === s.key));
    const SOLID_KEYS = ['baseDia', 'bossDia', 'postDia', 'lugDia'];
    const HOLE_KEYS = ['boreDia', 'sideHoleDia'];

    const solidSlots = freeDiaSlots.filter(s => SOLID_KEYS.indexOf(s.key) >= 0)
      .sort((a, b) => SOLID_KEYS.indexOf(a.key) - SOLID_KEYS.indexOf(b.key));
    const holeSlots = freeDiaSlots.filter(s => HOLE_KEYS.indexOf(s.key) >= 0)
      .sort((a, b) => HOLE_KEYS.indexOf(a.key) - HOLE_KEYS.indexOf(b.key));
    const sortedDia = remaining.slice().sort((a, b) => b.value - a.value);

    let si = 0;
    solidSlots.forEach(function (slot) {
      if (si >= sortedDia.length) return;
      const t = sortedDia[si++];
      const rank = SOLID_KEYS.indexOf(slot.key) + 1;
      let conf = rank <= 2 ? 0.86 - (rank - 1) * 0.06 : (rank === 3 ? 0.70 : 0.55);
      assignments.push({
        key: slot.key, value: t.value, confidence: conf,
        evidence: '外径 ' + t.value + '，按大小排第 ' + rank + '（' + slot.note + '）',
        from: t.raw
      });
      usedTokens.add(t);
    });

    // 剩下的小直径给孔类（从小到大，中心孔先拿较大的那个）
    const restDia = sortedDia.filter(function (t) { return !usedTokens.has(t); }).sort((a, b) => b.value - a.value);
    let hi = 0;
    holeSlots.forEach(function (slot) {
      if (hi >= restDia.length) return;
      const t = restDia[hi++];
      assignments.push({
        key: slot.key, value: t.value, confidence: slot.key === 'boreDia' ? 0.62 : 0.54,
        evidence: '孔类直径 ' + t.value + '（' + slot.note + '），请核对是否对应图纸',
        from: t.raw
      });
      usedTokens.add(t);
    });

    /* 3b. 半径：第一个给左耳；若出现第二个不同的 R，给右耳。
       同一个 R 重复出现仍是对称圆角，只占左耳，右耳保持「与左耳相同」。 */
    const radTokens = tokens.filter(t => t.kind === 'radius' && !usedTokens.has(t));
    if (radTokens.length && validKey('earRadius') && !assignments.some(a => a.key === 'earRadius')) {
      const t = radTokens[0];
      const distinct = radTokens.length;
      assignments.push({
        key: 'earRadius', value: t.value,
        confidence: distinct > 1 ? 0.9 : 0.85,
        evidence: distinct > 1
          ? '半径 ' + t.value + '，作为左耳（另有 R' + radTokens[1].value + '）'
          : ((t.occurrences || 1) > 1
            ? '半径 ' + t.value + ' 出现 ' + t.occurrences + ' 次，对称圆角'
            : '圆角半径 ' + t.value),
        from: t.raw
      });
      usedTokens.add(t);
      if (distinct > 1 && validKey('earRadiusRight') && !assignments.some(a => a.key === 'earRadiusRight')) {
        const t2 = radTokens[1];
        assignments.push({
          key: 'earRadiusRight', value: t2.value,
          confidence: 0.82,
          evidence: '第二个圆角 R' + t2.value + '，作为右耳',
          from: t2.raw
        });
        usedTokens.add(t2);
      }
    }

    /* 3c. 无符号长度：按工程惯例分配
       - 最大的无符号数通常标注「总高」，而总高是若干参数相加的结果，
         不应反填给某个参数 → 标记为未匹配并说明
       - 其余按「最小的是厚度」的直觉分配，但置信度一律偏低 */
    const lenTokens = tokens.filter(t => t.kind === 'length' && !usedTokens.has(t))
      .slice().sort((a, b) => b.value - a.value);
    const lenSlots = SLOTS.filter(s => s.accepts.indexOf('length') >= 0 && validKey(s.key))
      .slice().sort((a, b) => b.weight - a.weight);
    const freeLenSlots = lenSlots.filter(s => !assignments.some(a => a.key === s.key));

    /* 最大无符号数：当作「总高」排除（它由结构决定，不作为输入参数）*/
    let totalHeightGuess = null;
    if (lenTokens.length >= 6) {
      totalHeightGuess = lenTokens.shift();
      usedTokens.add(totalHeightGuess);
    }

    /* 其余从小到大分配给权重高的槽位（小的更可能是厚度）*/
    const bySmall = lenTokens.slice().sort((a, b) => a.value - b.value);
    bySmall.forEach(function (t, i) {
      const slot = freeLenSlots[i];
      if (!slot) { usedTokens.add(t); return; }
      let conf = 0.32;
      let evidence = '无符号尺寸 ' + t.value + '，需人工确认归属';
      if (slot.key === 'baseThk') {
        conf = 0.52;
        evidence = '最小的无符号尺寸之一（' + t.value + '），可能是底座厚度';
      } else if (slot.key === 'holeSpacing') {
        conf = 0.40;
        evidence = '可能是孔中心距（' + t.value + '）';
      } else if (slot.key === 'keywayWidth') {
        conf = 0.36;
        evidence = '可能是键槽宽度（' + t.value + '）';
      }
      assignments.push({ key: slot.key, value: t.value, confidence: conf, evidence: evidence, from: t.raw });
      usedTokens.add(t);
    });

    /* 把「总高推测」放进未匹配列表并注明，而不是硬塞给参数 */
    if (totalHeightGuess) {
      usedTokens.delete(totalHeightGuess);
    }


    /* 3d. 无法分配的标注 */
    const totalHVal = totalHeightGuess ? totalHeightGuess.value : null;
    const unmatched = tokens.filter(function (t) { return !usedTokens.has(t); }).map(function (t) {
      let reason;
      if (totalHVal !== null && Math.abs(t.value - totalHVal) < 1e-9) {
        reason = '可能是总高（由结构相加得出，不作为输入参数）';
      } else if (t.kind === 'length') {
        reason = '无符号数字，无法确定归属，请手工指定';
      } else {
        reason = '参数槽位已用尽';
      }
      return { kind: t.kind, value: t.value, raw: t.raw, reason: reason };
    });

    /* 排序：按置信度降序，方便用户从上往下核对 */
    assignments.sort((a, b) => b.confidence - a.confidence);
    return { assignments, unmatched };
  }

  /* ---------- 4. 一致性检查 ---------- */
  /* 检查分配结果是否与工程常识矛盾，返回警告列表 */
  function sanityCheck(assignments) {
    const get = k => { const a = assignments.find(x => x.key === k); return a ? a.value : null; };
    const warn = [];

    const baseDia = get('baseDia'), bossDia = get('bossDia'), postDia = get('postDia');
    const boreDia = get('boreDia'), baseThk = get('baseThk');

    if (baseDia && bossDia && bossDia > baseDia) {
      warn.push('顶套直径（' + bossDia + '）大于底座直径（' + baseDia + '），通常应相反');
    }
    if (postDia && bossDia && postDia > bossDia) {
      warn.push('立柱直径（' + postDia + '）大于顶套直径（' + bossDia + '），通常应相反');
    }
    if (boreDia && postDia && boreDia >= postDia) {
      warn.push('中心孔（' + boreDia + '）不小于立柱直径（' + postDia + '），会切穿立柱');
    }
    if (baseThk && baseDia && baseThk > baseDia * 0.5) {
      warn.push('底座厚度（' + baseThk + '）相对直径（' + baseDia + '）偏大，请确认');
    }
    return warn;
  }

  /* ---------- 5. 完整流程 ---------- */
  /* 把位置线索并入已有的数值分配结果：
       同一数值若位置线索给出了 key，且该 key 已被数值分配占用，
       则用位置线索覆盖（位置比大小排序更可靠）。 */
  function mergePositionHints(assignments, hints) {
    if (!hints || !hints.length) return { assignments: assignments, applied: [] };
    const applied = [];

    hints.forEach(function (h) {
      if (!h || !h.key || h.confidence == null) return;
      if (h.confidence < 0.5) return;

      const sameValue = assignments.find(function (a) {
        return Math.abs(a.value - h.value) < 1e-9;
      });

      // 情况一：这个数值已被分配给别的参数 → 位置线索优先，改判
      if (sameValue && sameValue.key !== h.key) {
        applied.push({
          from: sameValue.key, to: h.key, value: h.value,
          reason: '位置线索改判：' + h.evidence
        });
        // 目标参数上若已有别的值，旧值降级待核对
        const displaced = assignments.find(function (a) {
          return a !== sameValue && a.key === h.key && Math.abs(a.value - h.value) > 1e-9;
        });
        if (displaced) {
          // 降级为「待定候选」：不再占用参数名，
          // 否则同一参数会出现两条互相矛盾的记录
          displaced.pendingKey = displaced.key;
          displaced.key = null;
          displaced.confidence = Math.min(displaced.confidence, 0.3);
          displaced.evidence = '原数值推断 ' + displaced.value + '，已被位置线索取代，请核对归属';
          applied.push({
            from: h.key, to: null, value: displaced.value,
            reason: '原值 ' + displaced.value + ' 与位置线索冲突，降为待定候选'
          });
        }
        sameValue.key = h.key;
        sameValue.confidence = Math.max(sameValue.confidence, h.confidence);
        sameValue.evidence = h.evidence + '（位置线索优先）';
        return;
      }

      // 情况二：这个数值还没被分配 → 用位置线索建立
      if (!sameValue) {
        const occupant = assignments.find(function (a) { return a.key === h.key; });
        if (occupant && Math.abs(occupant.value - h.value) > 1e-9) {
          applied.push({
            from: occupant.key, to: h.key, value: h.value,
            reason: '位置线索指定 ' + h.key + ' = ' + h.value + '（原值 ' + occupant.value + ' 降级待核对）'
          });
          occupant.confidence = Math.min(occupant.confidence, 0.3);
          occupant.evidence = '原数值推断，已被位置线索取代，请核对';
        }
        assignments.push({
          key: h.key, value: h.value, confidence: h.confidence,
          evidence: h.evidence + '（位置线索）', from: 'position'
        });
        return;
      }
    });

    assignments.sort(function (a, b) { return b.confidence - a.confidence; });
    return { assignments: assignments, applied: applied };
  }

  function analyze(text, spec, positionHints) {
    const tokens = tokenize(text);
    const base = assign(tokens, spec);
    const merged = mergePositionHints(base.assignments, positionHints);
    const assignments = merged.assignments;
    const unmatched = base.unmatched.filter(function (u) {
      return !assignments.some(function (a) { return Math.abs(a.value - u.value) < 1e-9; });
    });
    const warnings = sanityCheck(assignments);
    const highConf = assignments.filter(function (a) { return a.confidence >= 0.7; }).length;
    return {
      tokens,
      assignments,
      unmatched,
      warnings,
      positionApplied: merged.applied,
      summary: {
        totalTokens: tokens.length,
        assigned: assignments.length,
        unmatched: unmatched.length,
        highConfidence: highConf,
        needsConfirm: assignments.length - highConf + unmatched.length
      }
    };
  }

  /* 把高置信度结果直接转成参数对象（供一键填入） */
  function toParams(result, threshold) {
    const th = threshold == null ? 0.7 : threshold;
    const out = {};
    (result.assignments || []).forEach(a => {
      if (a.confidence >= th) out[a.key] = a.value;
    });
    return out;
  }

  const api = { tokenize, assign, analyze, sanityCheck, toParams, mergePositionHints, SLOTS, SLOT_MAP };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NoteSmart = api;
})(typeof window === 'object' ? window : globalThis);
