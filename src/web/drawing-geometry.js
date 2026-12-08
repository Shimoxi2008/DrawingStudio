/* 图纸几何分析：从图片里找出「圆」和「轮廓」，用来判断某个标注标的是哪个特征。

   为什么需要它：
     纯数值推断无法区分「ø30 是支耳还是中心孔」。
     但如果知道这个 ø30 标注的引线落在图纸右侧的某个圆上，
     而那个圆比中间的圆更大——就能确定它是支耳。

   实现策略（不依赖深度学习）：
     1. 二值化 → 找黑色连通域
     2. 对较大的连通域拟合椭圆（工程图的圆在轴测投影下是椭圆）
     3. 输出圆心、长短轴、离心率
     4. 按位置和大小聚类成「特征」

   纯逻辑（可在浏览器 Canvas 或 Node + ImageData 上跑），不依赖 Three.js。
*/
(function (root) {
  'use strict';

  /* ---------- 图像基础 ---------- */
  function toGray(data, w, h) {
    const g = new Float32Array(w * h);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      g[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    return g;
  }

  function binarize(gray, threshold) {
    const t = threshold || 128;
    const b = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i++) b[i] = gray[i] < t ? 1 : 0;
    return b;
  }

  /* ---------- 连通域标记（迭代，避免递归爆栈） ---------- */
  function labelComponents(bin, w, h, minArea) {
    const labels = new Int32Array(w * h).fill(-1);
    const comps = [];
    const stack = new Int32Array(w * h);
    let cur = 0;

    for (let start = 0; start < bin.length; start++) {
      if (!bin[start] || labels[start] >= 0) continue;
      let sp = 0;
      stack[sp++] = start;
      labels[start] = cur;
      let area = 0;
      let minX = w, maxX = 0, minY = h, maxY = 0;

      while (sp > 0) {
        const p = stack[--sp];
        const x = p % w, y = (p / w) | 0;
        area++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        // 4 邻域
        if (x > 0 && bin[p - 1] && labels[p - 1] < 0) { labels[p - 1] = cur; stack[sp++] = p - 1; }
        if (x < w - 1 && bin[p + 1] && labels[p + 1] < 0) { labels[p + 1] = cur; stack[sp++] = p + 1; }
        if (y > 0 && bin[p - w] && labels[p - w] < 0) { labels[p - w] = cur; stack[sp++] = p - w; }
        if (y < h - 1 && bin[p + w] && labels[p + w] < 0) { labels[p + w] = cur; stack[sp++] = p + w; }
      }
      if (area >= (minArea || 20)) {
        comps.push({ id: cur, area, minX, maxX, minY, maxY, w: maxX - minX + 1, h: maxY - minY + 1 });
      }
      cur++;
    }
    return { labels, comps };
  }

  /* ---------- 椭圆拟合 ----------
     用图像矩求圆心和二阶矩，再推出长/短轴与方向。
     对工程图的圆/椭圆足够准，且 O(n) 很快。
  */
  function fitEllipse(bin, labels, comp, w) {
    let m00 = 0, mx = 0, my = 0;
    for (let y = comp.minY; y <= comp.maxY; y++) {
      for (let x = comp.minX; x <= comp.maxX; x++) {
        const p = y * w + x;
        if (labels[p] === comp.id) { m00++; mx += x; my += y; }
      }
    }
    if (m00 < 4) return null;
    const cx = mx / m00, cy = my / m00;

    let mu20 = 0, mu02 = 0, mu11 = 0;
    for (let y = comp.minY; y <= comp.maxY; y++) {
      for (let x = comp.minX; x <= comp.maxX; x++) {
        const p = y * w + x;
        if (labels[p] !== comp.id) continue;
        const dx = x - cx, dy = y - cy;
        mu20 += dx * dx;
        mu02 += dy * dy;
        mu11 += dx * dy;
      }
    }
    mu20 /= m00; mu02 /= m00; mu11 /= m00;

    // 二阶矩矩阵的特征值 → 半轴平方
    const trace = mu20 + mu02;
    const det = mu20 * mu02 - mu11 * mu11;
    const disc = Math.max(0, trace * trace / 4 - det);
    const l1 = trace / 2 + Math.sqrt(disc);
    const l2 = trace / 2 - Math.sqrt(disc);
    // 均匀填充椭圆的半轴 a = 2*sqrt(lambda)
    const a = 2 * Math.sqrt(Math.max(l1, 1e-6));
    const b = 2 * Math.sqrt(Math.max(l2, 1e-6));
    const angle = 0.5 * Math.atan2(2 * mu11, mu20 - mu02);

    // 填充率：检测是否"空心"（圆环 vs 实心圆）
    const bboxArea = comp.w * comp.h;
    const fill = m00 / Math.max(1, bboxArea);
    const ellipseArea = Math.PI * a * b;
    const solidity = m00 / Math.max(1, ellipseArea);

    return {
      cx, cy, a, b, angle,
      rx: Math.max(a, b), ry: Math.min(a, b),
      aspect: Math.max(a, b) / Math.max(1, Math.min(a, b)),
      fill, solidity,
      area: m00
    };
  }

  /* ---------- 找圆/椭圆特征 ---------- */
  /* 返回按半径排序的圆形特征列表 */
  function findCircles(gray, w, h, opts) {
    const o = opts || {};
    const bin = binarize(gray, o.threshold == null ? 128 : o.threshold);
    const minArea = o.minArea == null ? 60 : o.minArea;
    const { labels, comps } = labelComponents(bin, w, h, minArea);

    const circles = [];
    comps.forEach(c => {
      // 太细长的（直线、标注文字）跳过
      if (c.w < 8 || c.h < 5) return;
      const ar = c.w / c.h;
      if (ar < 0.45 || ar > 2.2) return;   // 圆/椭圆在合理宽高比内
      const e = fitEllipse(bin, labels, c, w);
      if (!e) return;
      // 工程图的圆：离心率不能太极端（轴测图椭圆短长轴比约 0.55~0.6）
      if (e.aspect > 2.4) return;
      // 空心环（圆周长/面积的比小）与实心都接受，但要排除文字
      if (e.area < minArea) return;
      circles.push({
        cx: Math.round(e.cx), cy: Math.round(e.cy),
        rx: +e.rx.toFixed(1), ry: +e.ry.toFixed(1),
        aspect: +e.aspect.toFixed(2),
        area: e.area,
        solidity: +e.solidity.toFixed(2),
        bbox: { x: c.minX, y: c.minY, w: c.w, h: c.h }
      });
    });

    circles.sort((p, q) => q.rx - p.rx);
    return circles;
  }

  /* ---------- 位置 → 特征推断 ----------
     给定一个标注的坐标，找出附近最可能的特征圆，
     再按「该圆在整体布局中的角色」判定参数。
  */
  function nearbyCircles(circles, x, y, maxDist) {
    const md = maxDist == null ? 160 : maxDist;
    return circles
      .map(c => ({ c, d: Math.hypot(c.cx - x, c.cy - y) }))
      .filter(o => o.d <= md)
      .sort((p, q) => p.d - q.d);
  }

  /* ---------- 整体布局分析 ----------
     根据圆的相对位置和大小，推断它们各自是什么特征。
     这是「透视能力」的替代：不是还原被挡部分，而是利用
     「同类特征在图中位置相似」的规律。
  */
  function classifyLayout(circles) {
    if (!circles.length) return { features: [], layout: null };

    const xs = circles.map(c => c.cx), ys = circles.map(c => c.cy);
    const medX = xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const W = maxX - minX || 1, H = maxY - minY || 1;

    const features = circles.map(c => {
      // 归一化位置：0=左/上，1=右/下
      // 归一化位置；当所有圆在同一行/列时，H/W 为 1，
      // 这时 ny 恒为 0 不具侧面含义，需要标记 hasSpread
      const nx = W > 4 ? (c.cx - minX) / W : 0.5;
      const ny = H > 4 ? (c.cy - minY) / H : 0.5;
      // 在图中越靠下，通常越接近底座
      const lowerHalf = H > 4 && ny > 0.55;
      const upperHalf = H > 4 && ny < 0.4;
      // 左右判定：先算整体 x 中位数，再看偏离幅度。
      // 这比「归一化 0..1 切三段」更稳，不会因为一个异常值把中央弄成左侧。
      const side = Math.abs(c.cx - medX) <= W * 0.18 ? 'center'
        : (c.cx > medX ? 'right' : 'left');
      return { circle: c, nx: +nx.toFixed(2), ny: +ny.toFixed(2), side, lowerHalf, upperHalf };
    });

    // 同侧（中心/左/右）按半径分组，帮助判断口径
    const bySide = { left: [], center: [], right: [] };
    features.forEach(f => bySide[f.side].push(f));

    return {
      features,
      layout: { count: circles.length, bounds: { minX, maxX, minY, maxY }, bySide }
    };
  }

  /* ---------- 把位置线索并入参数判定 ----------
     输入：
       - circles: findCircles 结果
       - mark: { x, y, value, kind } 用户在图上点选的标注
     输出：{ key, confidence, evidence } 或 null
  */
  function inferFromPosition(circles, mark) {
    if (!circles || !circles.length || !mark) return null;
    const near = nearbyCircles(circles, mark.x, mark.y, 220);
    // 附近没有圆：不能乱猜，但也不能返回 null——
    // 调用方需要知道「看到了标注，但没有位置线索」
    if (!near.length) {
      return { key: null, confidence: 0.15,
        evidence: '标注附近没有可识别的圆，位置线索不足' };
    }

    const layout = classifyLayout(circles);
    const target = near[0].c;
    const feat = layout.features.find(f => f.circle === target);
    const rank = circles.findIndex(c => c === target) + 1;   // 按半径降序的排名
    const total = circles.length;

    const value = mark.value;
    const kind = mark.kind || 'dia';

    // 只有直径类才有位置语义
    if (kind !== 'dia' && kind !== 'countedDia') {
      // 半径：靠下 + 靠边 → 底座圆角
      if (kind === 'radius' && feat) {
        if (feat.lowerHalf && feat.side === 'right') {
          return { key: 'earRadiusRight', confidence: 0.74,
            evidence: '标注靠近图纸下方右侧，符合右耳圆角' };
        }
        if (feat.lowerHalf && feat.side === 'left') {
          return { key: 'earRadius', confidence: 0.74,
            evidence: '标注靠近图纸下方左侧，符合左耳圆角' };
        }
        return { key: 'earRadius', confidence: 0.55,
          evidence: '半径标注（R' + value + '），位置未给出更多线索' };
      }
      return null;
    }

    // 直径：按「附近圆的角色」判断
    if (feat) {
      // 位于上方中央 + 是附近最大的 → 顶套
      if (feat.upperHalf && feat.side === 'center' && rank <= Math.ceil(total * 0.4)) {
        return { key: 'bossDia', confidence: 0.80,
          evidence: '标注上方中央、对应较大圆（第 ' + rank + ' 大），符合顶套外径' };
      }
      // 位于下方 + 最大 → 底座
      if (feat.lowerHalf && rank === 1) {
        return { key: 'baseDia', confidence: 0.84,
          evidence: '标注下方、对应最大圆，符合底座外径' };
      }
      // 位于右侧 → 支耳
      if (feat.side === 'right') {
        return { key: 'lugDia', confidence: 0.76,
          evidence: '标注在图纸右侧，符合支耳位置' };
      }
      // 位于下方 + 偏小 → 底座安装孔
      if (feat.lowerHalf && rank > Math.ceil(total * 0.5)) {
        return { key: 'baseHoleDia', confidence: 0.68,
          evidence: '标注下方、对应较小圆（第 ' + rank + ' 大），符合底座安装孔' };
      }
      // 中央 + 小 → 中心孔
      if (feat.side === 'center' && rank > Math.ceil(total * 0.5)) {
        return { key: 'boreDia', confidence: 0.70,
          evidence: '标注在中央、对应较小圆，符合中心通孔' };
      }
    }

    return { key: null, confidence: 0.3,
      evidence: '位置线索不足（附近有 ' + near.length + ' 个圆，最近距离 ' + Math.round(near[0].d) + 'px）' };
  }

  const api = {
    toGray, binarize, labelComponents, fitEllipse,
    findCircles, nearbyCircles, classifyLayout, inferFromPosition
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DrawingGeometry = api;
})(typeof window === 'object' ? window : globalThis);
