/* 操作手柄：把屏幕拖动映射成世界空间的移动/旋转/缩放增量。
   纯数学逻辑（依赖传入的相机基向量），可 Node 单测。

   手柄类型：
     arrowX/arrowY/arrowZ   沿单轴平移
     planeXY/planeYZ/planeZX  沿平面平移
     ringX/ringY/ringZ      绕单轴旋转
     scaleX/Y/Z/uniform     缩放
     center                 中心点（无拖动）
*/
(function (root) {
  'use strict';

  const AXES = {
    x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1]
  };

  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function len(a) { return Math.hypot(a[0], a[1], a[2]); }
  function norm(a) { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

  /* 把世界向量投影到屏幕（相机给 right/up），返回屏幕方向 */
  function toScreenDir(worldDir, cam) {
    // cam: { right:[x,y,z], up:[x,y,z] }，单位向量
    return [dot(worldDir, cam.right), -dot(worldDir, cam.up)];
  }

  /* 沿轴拖动的比例：鼠标位移在屏幕上的轴方向分量 / 轴的屏幕长度平方 */
  function axisDragScale(axisName, cam) {
    const a = AXES[axisName];
    if (!a) throw new Error('未知轴：' + axisName);
    const s = toScreenDir(a, cam);
    const denom = s[0] * s[0] + s[1] * s[1];
    return { screen: s, denom, usable: denom > 0.02 };
  }

  /* 沿轴平移量：dx,dy 为鼠标位移（像素或归一化），worldPerPx 为缩放 */
  function moveAlongAxis(axisName, dx, dy, cam, worldPerPx) {
    const { screen, denom, usable } = axisDragScale(axisName, cam);
    if (!usable) return { delta: [0, 0, 0], usable: false };
    const t = (dx * screen[0] + dy * screen[1]) / denom;
    const a = AXES[axisName];
    const k = t * (worldPerPx == null ? 1 : worldPerPx);
    return { delta: [a[0] * k, a[1] * k, a[2] * k], usable: true, amount: k };
  }

  /* 沿平面平移：两个轴的合成 */
  function moveInPlane(planeName, dx, dy, cam, worldPerPx) {
    const map = { xy: ['x', 'y'], yz: ['y', 'z'], zx: ['z', 'x'] };
    const pair = map[planeName];
    if (!pair) throw new Error('未知平面：' + planeName);
    const r1 = moveAlongAxis(pair[0], dx, dy, cam, worldPerPx);
    const r2 = moveAlongAxis(pair[1], dx, dy, cam, worldPerPx);
    // 平面上更可靠的做法：把屏幕位移分解到两个轴的屏幕方向
    const a1 = AXES[pair[0]], a2 = AXES[pair[1]];
    const s1 = toScreenDir(a1, cam), s2 = toScreenDir(a2, cam);
    const det = s1[0] * s2[1] - s1[1] * s2[0];
    if (Math.abs(det) < 0.08) {
      return { delta: [0, 0, 0], usable: false };
    }
    const u = (dx * s2[1] - dy * s2[0]) / det;
    const v = (s1[0] * dy - s1[1] * dx) / det;
    const k = worldPerPx == null ? 1 : worldPerPx;
    return {
      delta: [a1[0] * u * k + a2[0] * v * k, a1[1] * u * k + a2[1] * v * k, a1[2] * u * k + a2[2] * v * k],
      usable: true, amount: Math.hypot(u, v) * k
    };
  }

  /* 绕轴旋转：以对象中心为轴的圆心，取鼠标绕圆心的角度变化 */
  function rotateAroundAxis(axisName, fromScreen, toScreen, centerScreen) {
    const a = [fromScreen[0] - centerScreen[0], fromScreen[1] - centerScreen[1]];
    const b = [toScreen[0] - centerScreen[0], toScreen[1] - centerScreen[1]];
    const la = Math.hypot(a[0], a[1]), lb = Math.hypot(b[0], b[1]);
    if (la < 4 || lb < 4) return { angle: 0, usable: false };
    const cosA = (a[0] * b[0] + a[1] * b[1]) / (la * lb);
    const sinA = (a[0] * b[1] - a[1] * b[0]) / (la * lb);
    let ang = Math.atan2(sinA, cosA);
    // 屏幕 y 向下，绕轴正向取反
    return { angle: -ang, usable: true, axis: axisName };
  }

  /* 缩放：鼠标到中心的距离比 */
  function scaleFromDrag(fromScreen, toScreen, centerScreen, opts) {
    const o = opts || {};
    const la = Math.hypot(fromScreen[0] - centerScreen[0], fromScreen[1] - centerScreen[1]);
    const lb = Math.hypot(toScreen[0] - centerScreen[0], toScreen[1] - centerScreen[1]);
    if (la < 5) return { factor: 1, usable: false };
    let f = lb / la;
    f = Math.max(o.min || 0.05, Math.min(o.max || 20, f));
    return { factor: f, usable: true };
  }

  /* 拖动时显示的实时尺寸文本 */
  function dragReadout(kind, value, unit) {
    const u = unit || 'mm';
    if (kind === 'move') {
      const sign = value >= 0 ? '+' : '';
      return sign + value.toFixed(1) + ' ' + u;
    }
    if (kind === 'rotate') {
      const deg = value * 180 / Math.PI;
      return (deg >= 0 ? '+' : '') + deg.toFixed(1) + '°';
    }
    if (kind === 'scale') {
      return '×' + value.toFixed(3);
    }
    return String(value);
  }

  /* 数值输入框解析：接受 "100"、"100mm"、"10cm"、"-5" */
  const UNIT_TO_MM = { mm: 1, cm: 10, m: 1000, in: 25.4, mil: 0.0254, um: 0.001 };

  function parseLength(text, fallbackUnit) {
    const s = String(text == null ? '' : text).trim().toLowerCase();
    if (!s) return null;
    const m = s.match(/^([-+]?\d*\.?\d+(?:e[-+]?\d+)?)\s*([a-z]*)$/);
    if (!m) return null;
    const v = parseFloat(m[1]);
    if (!Number.isFinite(v)) return null;
    const unit = m[2] || fallbackUnit || 'mm';
    const k = UNIT_TO_MM[unit];
    if (k === undefined) return null;
    return { value: v, unit: unit, mm: v * k };
  }

  /* 手柄可见性：轴几乎正对视线时隐藏该轴箭头 */
  function visibleHandles(cam) {
    const out = { arrows: [], planes: [], rings: [] };
    ['x', 'y', 'z'].forEach(ax => {
      const { usable } = axisDragScale(ax, cam);
      if (usable) out.arrows.push(ax);
      out.rings.push(ax);      // 环总是可见
    });
    [['xy', ['x', 'y']], ['yz', ['y', 'z']], ['zx', ['z', 'x']]].forEach(([name, pair]) => {
      const s1 = toScreenDir(AXES[pair[0]], cam);
      const s2 = toScreenDir(AXES[pair[1]], cam);
      const det = Math.abs(s1[0] * s2[1] - s1[1] * s2[0]);
      if (det > 0.25) out.planes.push(name);
    });
    return out;
  }

  const api = {
    AXES, toScreenDir, axisDragScale, moveAlongAxis, moveInPlane,
    rotateAroundAxis, scaleFromDrag, dragReadout, parseLength, visibleHandles
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.HandleKit = api;
})(typeof window === 'object' ? window : globalThis);
