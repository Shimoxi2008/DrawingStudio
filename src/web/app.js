/* ============================================================
   工程制图建模台 — app.js  (manifold 内核版)
   ------------------------------------------------------------
   数据模型：每个物体 = { solid(Manifold, 世界坐标), mesh(THREE.Mesh) }
   - solid 是权威几何，布尔/建形都在它上面做
   - mesh 只负责显示，由 solid 派生
   - 三视图由 HLR 直接从 mesh 索引拓扑算，不用位置去重
   ============================================================ */
(function () {
  'use strict';

  const V3 = THREE.Vector3;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const round = (v, p = 2) => Math.round(v * 10 ** p) / 10 ** p;
  const fmt = v => (Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(1));
  const uid = (() => { let n = 0; return () => 'o' + (++n); })();
  // 毫秒显示：headless / 虚拟时钟下 performance.now 可能不推进，别显示成 0 ms
  const msText = v => (v < 1 ? '<1 ms' : Math.round(v) + ' ms');

  /* ============================================================
     1. 场景
     ============================================================ */
  const canvas = document.getElementById('gl');
  const stage = document.getElementById('stage');

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0xe8e5de, 1);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xe8e5de, 520, 1100);
  const camera = new THREE.PerspectiveCamera(34, 1, 1, 5000);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xc4cdc8, 1.15));
  // 主光放在默认相机的对侧，接触阴影才落在看得见的一面（同侧时阴影被物体自己挡住）
  const key = new THREE.DirectionalLight(0xffffff, 1.9); key.position.set(-160, 320, -180); scene.add(key);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -280, right: 280, top: 280, bottom: -280, near: 10, far: 1200 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.0004;
  const fill = new THREE.DirectionalLight(0xffffff, 0.7); fill.position.set(200, 100, 240); scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 0.5); rim.position.set(60, -140, -160); scene.add(rim);

  let grid = new THREE.GridHelper(600, 24, 0xbdb8ac, 0xcfcabd);
  grid.material.transparent = true; grid.material.opacity = 0.55;
  scene.add(grid);

  // 只接收阴影的地面：给零件一条接触阴影，物体边界才读得出来
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400), new THREE.ShadowMaterial({ opacity: 0.18 }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -0.6;
  ground.receiveShadow = true; scene.add(ground);

  /* 零件是暖白的，跟纸面同族；旧调色板留下的浅绿偏色（0xf1f4f1 / 预览 0x6aa88a）已经发绿，一并归正。 */
  const MAT = new THREE.MeshStandardMaterial({ color: 0xf3f1eb, roughness: 0.58, metalness: 0.04 });
  /* 选中体只在浅色下靠这点自发光提亮；深色画布上原先的暖橙自发光会把整块零件
     染成棕色，所以自发光跟着强调色走，强度压到几乎看不见 —— 选中主要靠描边和手柄。 */
  const MAT_SEL = new THREE.MeshStandardMaterial({
    color: 0xfaf7f1, roughness: 0.7, metalness: 0.02,
    emissive: 0x1d4f91, emissiveIntensity: 0.05
  });

  /* ============================================================
     2. 轨道相机
     ============================================================ */
  const cam = { target: new V3(0, 32, 0), radius: 300, theta: Math.PI * 0.28, phi: Math.PI * 0.36 };
  function applyCam() {
    const { target, radius, theta, phi } = cam;
    camera.position.set(
      target.x + radius * Math.sin(phi) * Math.sin(theta),
      target.y + radius * Math.cos(phi),
      target.z + radius * Math.sin(phi) * Math.cos(theta)
    );
    camera.lookAt(target);
    drawAxisWidget();
  }
  let dragging = false, lastX = 0, lastY = 0;

  canvas.addEventListener('pointerdown', e => {
    if (e.button === 0) {
      // 先给剖切平面一次拾取机会，命中就进入平面拖动，不转动视角
      if (beginPlaneDrag(e)) { e.preventDefault(); return; }
      dragging = true; lastX = e.clientX; lastY = e.clientY; canvas.setPointerCapture(e.pointerId);
    }
  });
  canvas.addEventListener('lostpointercapture', () => { dragging = false; });
  window.addEventListener('blur', () => { dragging = false; endPlaneDrag(); });
  canvas.addEventListener('pointermove', e => {
    if (planeDrag) { movePlaneDrag(e); return; }
    if (!dragging) {
      // 悬停在剖切平面上时给出可拖动的光标提示
      if (cutState.showPlane && planeHelper) {
        canvas.style.cursor = pickCutPlane(e) ? 'grab' : '';
      } else if (canvas.style.cursor === 'grab') {
        canvas.style.cursor = '';
      }
      return;
    }
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;

    if (mode === 'model' && tool !== 'select' && activeId) {
      const o = getObj(activeId);
      if (!o) return;
      const s = cam.radius / 900;
      if (tool === 'move' || tool === 'moveY' || tool === 'moveDown') {
        const p = o.mesh.position;
        if (tool === 'moveY' || tool === 'moveDown') {
          // 两个控件都沿世界 Y 轴平移；向下模式反转拖动映射，保留可预测的方向控制。
          const sign = tool === 'moveDown' ? 1 : -1;
          p.y += sign * -dy * s * 1.6;
        } else {
          // 保留原有水平面移动，Shift 仍可临时加上垂直分量。
          p.x += (Math.cos(cam.theta) * dx - Math.sin(cam.theta) * dy) * s * 1.6;
          p.z += (-Math.sin(cam.theta) * dx - Math.cos(cam.theta) * dy) * s * 1.6;
          if (e.shiftKey) p.y += -dy * s * 1.6;
        }
        syncSolidTransform(o);
      } else if (tool === 'rotate') {
        o.mesh.rotation.y += dx * 0.008;
        o.mesh.rotation.x += dy * 0.008;
        syncSolidTransform(o);
      } else if (tool === 'scale') {
        o.mesh.scale.multiplyScalar(clamp(1 + (dx - dy) * 0.004, 0.96, 1.04));
        syncSolidTransform(o);
      }
      syncTransformUI(); refreshSelectionBox();
      return;
    }
    cam.theta -= dx * 0.0075;
    cam.phi = clamp(cam.phi - dy * 0.0075, 0.08, Math.PI - 0.08);
    applyCam();
  });
  const endDrag = () => { dragging = false; endPlaneDrag(); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    cam.radius = clamp(cam.radius * (1 + Math.sign(e.deltaY) * 0.11), 80, 1400);
    applyCam();
  }, { passive: false });

  /* ============================================================
     3. 对象模型
     ============================================================ */
  const objects = [];
  let activeId = null;
  const history = [], future = [];
  const MAX_HISTORY = 30;

  /* manifold 的校验结果是英文枚举，界面上一律说中文。
     没见过的枚举值不硬翻，落到「实体未校验」。 */
  const SOLID_STATUS = {
    NoError: '实体正常',
    NotManifold: '非流形',
    VertexOutOfBounds: '顶点越界',
    PropertiesWrongLength: '属性长度不符',
    MissingPositionProperties: '缺少位置属性',
    MergeVectorsDifferentLengths: '合并向量长度不一致',
    MergeIndexOutOfBounds: '合并索引越界',
    TransformWrongLength: '变换矩阵长度不符',
    RunIndexWrongLength: '走刀索引长度不符',
    FaceIDWrongLength: '面 ID 长度不符',
    InvalidConstruction: '构造失败'
  };
  function solidStatusText(stats) {
    if (!stats) return '实体未校验';
    return SOLID_STATUS[stats.status] || '实体未校验';
  }

  const SHAPES = [
    { key: 'box', name: '长方体', icon: '<rect x="4" y="4" width="16" height="16" rx="1"/>' },
    { key: 'cylinder', name: '圆柱', icon: '<ellipse cx="12" cy="6" rx="6" ry="2.4"/><path d="M6 6v12a6 2.4 0 0 0 12 0V6"/>' },
    { key: 'frustum', name: '圆台', icon: '<ellipse cx="12" cy="5.5" rx="4.6" ry="2"/><path d="M7.4 5.5 6 18a6 2.4 0 0 0 12 0l-1.4-12.5"/>' },
    { key: 'cone', name: '圆锥', icon: '<path d="M12 3 5.4 18a7 2.6 0 0 0 13.2 0z"/><ellipse cx="12" cy="18" rx="6.6" ry="2.4"/>' },
    { key: 'sphere', name: '球', icon: '<circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="8" ry="3"/>' },
    { key: 'tube', name: '圆管', icon: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.4"/>' },
    { key: 'wedge', name: '楔块', icon: '<path d="M4 19V7l16 12z"/><path d="M4 7l16 12"/>' },
    { key: 'pyramid', name: '棱锥', icon: '<path d="M12 3 4 19h16z"/><path d="M12 3v16"/>' },
    { key: 'hexPrism', name: '六棱柱', icon: '<path d="M8 4h8l4 8-4 8H8l-4-8z"/>' },
    { key: 'polyPrism', name: '多边形柱', icon: '<path d="M12 3l8 5v8l-8 5-8-5V8z"/>' },
    { key: 'revolve', name: '旋转体', icon: '<path d="M12 3v18"/><ellipse cx="12" cy="8" rx="7" ry="2.4"/><ellipse cx="12" cy="16" rx="4.4" ry="1.7"/>' },
    { key: 'sweep', name: '扫掠体', icon: '<path d="M4 18c4-10 12-10 16 0"/><rect x="3" y="16" width="4" height="4"/><rect x="17" y="16" width="4" height="4"/>' },
    { key: 'loft', name: '放样体', icon: '<rect x="7" y="3" width="10" height="4"/><rect x="4" y="17" width="16" height="4"/><path d="M7 7l-3 10M17 7l3 10"/>' }
  ];
  const DEFAULT_PARAMS = {
    box: { len: 56, h: 56, wid: 56 },
    cylinder: { dia: 56, h: 64 },
    frustum: { dia: 56, dia2: 30, h: 50 },
    cone: { dia: 56, h: 64 },
    sphere: { dia: 56 },
    tube: { dia: 56, h: 60, bore: 18 },
    wedge: { len: 60, wid: 40, h: 40 },
    pyramid: { dia: 60, h: 55, sides: 4 },
    hexPrism: { dia: 56, h: 50 },
    polyPrism: { dia: 56, h: 50, sides: 8 },
    revolve: { profile: [[22, 0], [22, 40], [12, 48], [8, 48], [8, 0]], segments: 64, dia: 44, h: 48 },
    sweep: { width: 22, height: 22, path: [[-30, 0, -30], [30, 0, -20], [30, 0, 20], [-30, 0, 30]] },
    loft: { sides: 4, dia1: 60, dia2: 28, h: 46, twist: 0, offX: 0, offZ: 0 }
  };
  const shapeName = k => (SHAPES.find(s => s.key === k) || {}).name || k;

  function describeParams(kind, p) {
    if (kind === 'box') return `${fmt(p.len)}×${fmt(p.wid)}×${fmt(p.h)}`;
    if (kind === 'sphere') return `ø${fmt(p.dia)}`;
    if (kind === 'frustum') return `ø${fmt(p.dia)}→${fmt(p.dia2)}×${fmt(p.h)}`;
    if (kind === 'tube') return `ø${fmt(p.dia)}/ø${fmt(p.bore)}×${fmt(p.h)}`;
    if (kind === 'wedge') return `${fmt(p.len)}×${fmt(p.wid)}×${fmt(p.h)}`;
    if (kind === 'pyramid') return `${p.sides || 4} 棱 · ø${fmt(p.dia)}×${fmt(p.h)}`;
    if (kind === 'hexPrism') return `六棱 · ø${fmt(p.dia)}×${fmt(p.h)}`;
    if (kind === 'polyPrism') return `${p.sides || 8} 棱 · ø${fmt(p.dia)}×${fmt(p.h)}`;
    if (kind === 'revolve') return `旋转体 · ${p.segments || 48} 段`;
    if (kind === 'sweep') return `扫掠 · ${fmt(p.width)}×${fmt(p.height)}`;
    if (kind === 'loft') return `放样 ${p.sides || 4} 棱 · ø${fmt(p.dia1)}→ø${fmt(p.dia2)}`;
    return `ø${fmt(p.dia)}×${fmt(p.h)}`;
  }

  /* 创建物体：Solid 造实体 → 派生 mesh */
  /* 用户动作反馈：普通按钮仅做短促机械音；默认关闭，首次手势后才启用 AudioContext。 */
  const soundToggle = document.getElementById('clickSound');
  let audioCtx = null;
  /* 点击音量：0–100，默认 65（原来的 0.018 相当于约 18，偏小） */
  const CLICK_VOLUME_DEFAULT = 65;
  function clickVolumeLevel() {
    try {
      const v = parseFloat(localStorage.getItem('drawingStudio.clickVolume'));
      if (Number.isFinite(v)) return Math.max(0, Math.min(100, v));
    } catch (_) {}
    return CLICK_VOLUME_DEFAULT;
  }
  /* 将 0–100 映射为实际增益。人耳对响度非线性，用平方曲线让低段更可控 */
  function clickGain(level) {
    const t = Math.max(0, Math.min(100, level)) / 100;
    return t * t;
  }
  function clickTone(kind = 'tap') {
    if (!soundToggle || !soundToggle.checked) return;
    try {
      audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
      // 浏览器默认挂起 AudioContext，首次点击必须先在用户手势里恢复，
      // 否则这一声会静默失败（默认开启却听不到声音）。
      if (audioCtx.state === 'suspended') {
        // resume() 是异步的：恢复成功后补播这一声，
        // 否则首次点击会因状态仍为 suspended 而丢音。
        const p = audioCtx.resume();
        if (p && typeof p.then === 'function') {
          p.then(() => { if (audioCtx.state === 'running') clickTone(kind); }).catch(() => {});
        }
        return;
      }
      if (audioCtx.state !== 'running') return;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const now = audioCtx.currentTime;
      osc.type = 'sine';
      const f0 = kind === 'success' ? 720 : kind === 'error' ? 210 : 480;
      osc.frequency.setValueAtTime(f0, now);
      osc.frequency.exponentialRampToValueAtTime(kind === 'success' ? 980 : f0 * 0.84, now + 0.045);

      const g = clickGain(clickVolumeLevel());
      // 基准倍数：tap 约 0.09，success 0.14，error 0.10（原来是 0.018 / 0.035）
      const peak = kind === 'success' ? 0.14 * g : kind === 'error' ? 0.10 * g : 0.09 * g;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + (kind === 'success' ? 0.11 : 0.055));
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(now); osc.stop(now + (kind === 'success' ? 0.12 : 0.06));
    } catch (_) { /* 音频仅为可选反馈，不影响主流程 */ }
  }
  /* 在第一次用户手势里提前创建并解锁 AudioContext，
     避免「首次点击没声音」。once 保证只跑一次。 */
  function primeAudio() {
    if (!soundToggle || !soundToggle.checked) return;
    try {
      audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') {
        const p = audioCtx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (_) {}
  }
  ['pointerdown', 'keydown', 'touchstart'].forEach(evt => {
    window.addEventListener(evt, primeAudio, { once: true, passive: true });
  });

  function bindFeedback() {
    document.addEventListener('click', e => {
      const el = e.target.closest('button,.shape,.obj,.chip,.seg button');
      if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
      if (el.id === 'clickSound') return;
      clickTone('tap');
    }, true);
  }
  bindFeedback();

  function addObject(kind, params, opts = {}) {
    if (!Solid.ready) { toast('几何内核还在加载…'); return null; }
    const made = Solid.make(kind, params);
    if (!made) { toast('造形失败'); return null; }

    const mesh = new THREE.Mesh(made.geometry, MAT);
    mesh.position.set(Number.isFinite(opts.x) ? opts.x : 0, Number.isFinite(opts.y) ? opts.y : 0, Number.isFinite(opts.z) ? opts.z : 0);

    const rec = {
      id: uid(), kind,
      name: opts.name || `${shapeName(kind)} ${describeParams(kind, params)}`,
      params: Object.assign({}, params),
      solid: made.solid,
      _baseSolid: made.solid,     // 变换的基准实体，缺了它 syncSolidTransform 会错
      mesh, visible: true, isResult: !!opts.isResult,
      // 特征树：基础形体 + 特征链；没有树的旧对象在首次操作时自动补建
      featureTree: FeatureTree.createTree(kind, params),
      treeCache: null
    };
    mesh.userData.rec = rec;
    // 登记到内存表，便于统一释放（不重复登记同一实体）
    if (typeof trackSolid === 'function' && made.solid) trackSolid(made.solid);
    objects.push(rec);
    scene.add(mesh);
    pushHistory();
    refreshAll();
    if (opts.select !== false) select(rec.id);
    return rec;
  }

  /* 物体变换同步到 solid（布尔要用世界坐标的实体）
     注意：这里不能再把异常吞掉。上一版的 try/catch 静默降级，
     导致矩阵传参出错时用户只看到「点了没反应」，问题被完全掩盖。
     现在失败要落到可见的地方。 */
  function syncSolidTransform(o) {
    if (!o || !o.solid) return false;
    if (!o._baseSolid) o._baseSolid = o.solid;
    const m = new THREE.Matrix4().compose(o.mesh.position, o.mesh.quaternion, o.mesh.scale);
    try {
      const next = Solid.transform(o._baseSolid, m);
      if (!next) throw new Error('变换结果为空');
      if (o._ownedSolid && o._ownedSolid !== o._baseSolid && o._ownedSolid !== next && o._ownedSolid.delete) o._ownedSolid.delete();
      o.solid = next;
      o._ownedSolid = next;
      return true;
    } catch (e) {
      o.solid = o._baseSolid;
      console.error('syncSolidTransform 失败:', e);
      toast('物体变换同步失败：' + e.message);
      return false;
    }
  }

  const getObj = id => objects.find(o => o.id === id);
  const activeObj = () => getObj(activeId);

  function removeObject(id) {
    const i = objects.findIndex(o => o.id === id);
    if (i < 0) return;
    const doomed = objects[i];
    scene.remove(doomed.mesh);
    doomed.mesh.geometry.dispose();
    if (typeof releaseObjectSolids === 'function') releaseObjectSolids(doomed);
    else if (doomed._ownedSolid && doomed._ownedSolid.delete) doomed._ownedSolid.delete();
    if (typeof invalidateSubObjects === 'function') invalidateSubObjects(id);
    objects.splice(i, 1);
    if (activeId === id) activeId = objects.length ? objects[objects.length - 1].id : null;
    pushHistory();
    refreshAll();
    toast('已删除「' + doomed.name + '」', { label: '撤销', fn: () => document.getElementById('undoBtn').click() });
  }

  function clearScene() {
    const n = objects.length;
    while (objects.length) {
      const o = objects.pop();
      scene.remove(o.mesh);
      o.mesh.geometry.dispose();
      if (typeof releaseObjectSolids === 'function') releaseObjectSolids(o);
      else if (o._ownedSolid && o._ownedSolid.delete) o._ownedSolid.delete();
    }
    if (typeof invalidateSubObjects === 'function') invalidateSubObjects();
    if (typeof clearHandles === 'function') clearHandles();
    if (typeof clearSubHighlight === 'function') clearSubHighlight();
    clearHatch();
    activeId = null;
    pushHistory();
    refreshAll();
    if (n > 0) toast('已清空 ' + n + ' 个物体', { label: '撤销', fn: () => document.getElementById('undoBtn').click() });
  }

  /* ---------- 选择框 ---------- */
  const selBox = new THREE.Group();
  scene.add(selBox);
  const selMat = new THREE.LineBasicMaterial({ color: 0xe0663d, transparent: true, opacity: 0.95 });
  const bboxMat = new THREE.LineDashedMaterial({ color: 0x8fa096, transparent: true, opacity: 0.4, dashSize: 3, gapSize: 2 });
  const handleMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const handleEdge = new THREE.LineBasicMaterial({ color: 0xc25a38 });
  const hoverBox = new THREE.Group();
  scene.add(hoverBox);
  const hoverMat = new THREE.LineBasicMaterial({ color: 0x9fb3a6, transparent: true, opacity: 0.6 });
  let hoverId = null;

  function outlineOf(o, mat) {
    o.mesh.updateWorldMatrix(true, false);
    const ls = new THREE.LineSegments(new THREE.EdgesGeometry(o.mesh.geometry, 28), mat);
    ls.applyMatrix4(o.mesh.matrixWorld);
    return ls;
  }
  function clearGroup(g) {
    g.traverse(n => { if (n.geometry) n.geometry.dispose(); });
    g.clear();
  }
  function refreshHoverOutline() {
    clearGroup(hoverBox);
    if (!hoverId || hoverId === activeId) return;
    const o = getObj(hoverId);
    if (o && o.visible) hoverBox.add(outlineOf(o, hoverMat));
  }

  function refreshSelectionBox() {
    if (typeof handleState !== 'undefined' && handleState.group && activeId) {
      const _h = getObj(activeId);
      if (_h) { _h.mesh.updateWorldMatrix(true, false); handleState.group.position.setFromMatrixPosition(_h.mesh.matrixWorld); }
    }
    clearGroup(selBox);
    const o = activeObj();
    if (!o || !o.visible) { refreshHoverOutline(); return; }
    o.mesh.updateWorldMatrix(true, false);
    const geo = o.mesh.geometry;
    geo.computeBoundingBox();
    // 选中=沿零件边缘的细轮廓，不再套橙色包围盒笼子
    selBox.add(outlineOf(o, selMat));
    const bb = geo.boundingBox.clone().applyMatrix4(o.mesh.matrixWorld);
    const { min, max } = bb;
    const corners = [
      [min.x, min.y, min.z], [max.x, min.y, min.z], [max.x, min.y, max.z], [min.x, min.y, max.z],
      [min.x, max.y, min.z], [max.x, max.y, min.z], [max.x, max.y, max.z], [min.x, max.y, max.z]
    ];
    // 虚线包围盒+手柄只在做变换时出现，选择态保持干净
    if (typeof tool !== 'undefined' && tool !== 'select') {
      const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
      const pts = [];
      edges.forEach(([a, b]) => pts.push(new V3(...corners[a]), new V3(...corners[b])));
      const dashed = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), bboxMat);
      dashed.computeLineDistances();
      selBox.add(dashed);
      const size = Math.max(2.5, cam.radius * 0.008);
      const hg = new THREE.BoxGeometry(size, size, size);
      corners.forEach(c => {
        const m = new THREE.Mesh(hg, handleMat);
        m.position.set(...c);
        selBox.add(m);
      });
    }

    const L = max.x - min.x, H = max.y - min.y, W = max.z - min.z;
    document.getElementById('statusDims').textContent =
      `长 ${fmt(round(L, 1))} · 宽 ${fmt(round(W, 1))} · 高 ${fmt(round(H, 1))} mm`;
    const q=document.getElementById('modelQualityReport');
    if(q){const stats=o.solid?Solid.stats(o.solid):null;const st=solidStatusText(stats);q.innerHTML=`<div>外包尺寸 ${fmt(round(L,1))}×${fmt(round(W,1))}×${fmt(round(H,1))} mm · ${(stats?.tri||countFaces(o.mesh)).toLocaleString()} 面 · 体积 ${Math.round(stats?.volume||0)} mm³</div><div>${st}</div>`;}
    const base=o._baseSize || {x:geo.boundingBox.max.x-geo.boundingBox.min.x,y:geo.boundingBox.max.y-geo.boundingBox.min.y,z:geo.boundingBox.max.z-geo.boundingBox.min.z};
    o._baseSize=base;
    [['targetDimX',base.x*o.mesh.scale.x],['targetDimY',base.y*o.mesh.scale.y],['targetDimZ',base.z*o.mesh.scale.z]].forEach(([id,v])=>{const input=document.getElementById(id);if(input&&document.activeElement!==input)input.value=round(v,2);});
    refreshHoverOutline();
  }

  /* ============================================================
     4. 拾取
     ============================================================ */
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  /* 统一的屏幕拾取：click 与右键菜单共用同一套逻辑 */
  function pickObjectAt(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    ndc.x = ((clientX - r.left) / r.width) * 2 - 1;
    ndc.y = -((clientY - r.top) / r.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(objects.filter(function (o) { return o.visible; }).map(function (o) { return o.mesh; }), false)[0];
    return hit ? hit.object.userData.rec : null;
  }

  canvas.addEventListener('click', e => {
    if (mode !== 'model') return;
    if (boolPick) { handleBoolPick(e); return; }
    if (tool !== 'select' && tool !== 'move' && tool !== 'moveY' && tool !== 'rotate' && tool !== 'scale') return;
    const rec = pickObjectAt(e.clientX, e.clientY);
    if (rec) select(rec.id);
  });

  function select(id) {
    activeId = id;
    objects.forEach(o => { o.mesh.material = o.id === id ? MAT_SEL : MAT; });
    if (typeof selection !== 'undefined' && selection.mode === 'object' && id) {
      selection = SelectionKit.pick(SelectionKit.clear(selection), id);
    }
    if (typeof buildHandles === 'function') buildHandles(getObj(id));
    refreshSelectionBox();
    refreshObjectList();
    syncTransformUI();
    syncBoolSelects();
    syncEmptySidebar();
  }

  /* ============================================================
     5. 导入 / 导出（STL、OBJ、图像轮廓）
     ============================================================ */
  const MAX_IMPORT_BYTES = 128 * 1024 * 1024;
  const IMPORT_MESH_LIMIT = 80000;

  function normalizeGeometry(g, centerX = true, ground = true, zUp = false, unitScale = 1) {
    if (!Number.isFinite(unitScale) || unitScale <= 0 || unitScale > 1e6) throw new Error('模型单位比例无效');
    if (Math.abs(unitScale - 1) > 1e-12) g.scale(unitScale, unitScale, unitScale);
    g.computeBoundingBox();
    const bb = g.boundingBox;
    if (!bb || !Number.isFinite(bb.min.x) || !Number.isFinite(bb.max.x)) throw new Error('网格包围盒无效');
    const size = bb.getSize(new THREE.Vector3());
    if (size.x < 1e-7 || size.y < 1e-7 || size.z < 1e-7) throw new Error('模型有零尺寸轴，无法作为实体导入');
    const maxDim = Math.max(size.x, size.y, size.z);
    if (maxDim > 1000000) throw new Error('模型尺寸异常，请检查文件单位');
    if (maxDim < 1e-6) throw new Error('模型体积接近零');
    if (zUp) {
      // 常见 STL/OpenSCAD Z-up → 应用内部 Y-up；旋转后重新计算包围盒。
      g.applyMatrix4(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
      g.computeBoundingBox();
    }
    let c = g.boundingBox.getCenter(new THREE.Vector3());
    g.translate(centerX ? -c.x : 0, ground ? -g.boundingBox.min.y : -c.y, -c.z);
    g.computeVertexNormals(); g.computeBoundingBox(); g.computeBoundingSphere();
    return { size: g.boundingBox.getSize(new THREE.Vector3()), maxDim };
  }

  async function importMeshFile(file) {
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) { toast('文件超过 128 MB；请先简化模型'); clickTone('error'); return; }
    const ext = file.name.split('.').pop().toLowerCase();
    if (!['stl', 'obj', 'glb'].includes(ext)) { toast('支持 STL、OBJ 和 GLB 2.0 文件'); clickTone('error'); return; }
    const status = document.getElementById('statusMain');
    const prevStatus = status.textContent;
    status.textContent = `正在读取 ${file.name}…`;
    try {
      let raw;
      if (ext === 'stl') raw = ModelImporter.parseSTL(await file.arrayBuffer());
      else if (ext === 'glb') raw = await ModelImporter.parseGLB(await file.arrayBuffer());
      else raw = ModelImporter.parseOBJ(await file.text());
      // 导入前先诊断：把拓扑问题讲清楚，而不是一句「网格无效」
      let precheck = null;
      try { precheck = MeshRepair.analyze({ positions: raw.positions, indices: raw.indices }); } catch (e) {}
      let solid = null, importError = null;
      try { solid = Solid.fromMesh(raw.positions, raw.indices); }
      catch (e) { importError = e; }
      let geo, smoothGeo;
      let geometryOwnedByRecord = false;
      try {
        geo = Solid.toGeometry(solid);
        const unitScale = Number.isFinite(raw.unitScale) && raw.unitScale > 0 ? raw.unitScale : 1;
        const { size } = normalizeGeometry(geo, true, true, document.getElementById('modelUpAxis').value === 'z', unitScale);
        if (geo.index.count / 3 > IMPORT_MESH_LIMIT) throw new Error(`导入后为 ${Math.round(geo.index.count / 3).toLocaleString()} 面，当前建议不超过 ${IMPORT_MESH_LIMIT.toLocaleString()} 面；请在网格工具中简化后导入`);
        smoothGeo = Solid.smoothGeometry(geo, 38);
        const normalizedSolid = Solid.fromMesh(geo.attributes.position.array, geo.index.array);
        if (solid && solid.delete) solid.delete();
        solid = normalizedSolid;
        const stats = Solid.stats(solid);
        if (!stats || !stats.tri || stats.volume <= 1e-8) throw new Error('模型没有有效体积');
        const rec = {
          id: uid(), kind: 'import', name: file.name.replace(/\.[^.]+$/, ''), params: {},
          solid, _baseSolid: solid, mesh: new THREE.Mesh(smoothGeo, MAT), visible: true, isResult: true,
          sourceFormat: raw.format, importStats: stats, importedSize: size.toArray(), importedUnit: raw.unit || '未标注（按模型单位处理）', importedUnitExplicit: !!raw.unitExplicit, importedDimensions: raw.dimensions || []
        };
        rec.mesh.userData.rec = rec;
        objects.push(rec); scene.add(rec.mesh);
        geometryOwnedByRecord = true;
        pushHistory(); select(rec.id); refreshAll();
        status.textContent = `已导入 ${raw.format} · ${stats.tri.toLocaleString()} 面`;
        toast(`已导入 ${raw.format} · ${stats.tri.toLocaleString()} 面 · 长 ${fmt(size.x)} × 宽 ${fmt(size.z)} × 高 ${fmt(size.y)} mm · 单位 ${raw.unit || '未标注'}`);
        clickTone('success');
      } catch (err) {
        if (solid && solid.delete) solid.delete();
        if (geo && !geometryOwnedByRecord && geo.dispose) geo.dispose();
        if (smoothGeo && !geometryOwnedByRecord && smoothGeo !== geo && smoothGeo.dispose) smoothGeo.dispose();
        throw err;
      }
    } catch (err) {
      status.textContent = prevStatus;
      console.error('模型导入失败:', err);
      // 拓扑类失败：把诊断结果写进修复面板，并给出可执行的下一步
      const reason = err && err.message ? err.message : '文件格式或网格拓扑无效';
      const topologyHint = /manifold|non-manifold|NotManifold|topolog|not closed|开放|自交/i.test(reason);
      if (precheck) {
        const rep = MeshRepair.report(precheck, { unit: raw && raw.unit ? raw.unit : 'mm' });
        const panel = document.getElementById('repairReport');
        if (panel) {
          panel.textContent = fmtReport(rep,
            '导入被拒绝：' + reason + ' / 可点「自动修复」重建拓扑后再导入。');
        }
        const sec = document.getElementById('secRepair');
        if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'nearest' });
        if (topologyHint && rep.openEdges === 0 && rep.nonManifoldEdges === 0) {
          // 拓扑看起来正常但仍失败，多半是自交或极小面
          toast('导入失败：' + reason + '（拓扑检查未见开放边，可能是自交或极小面，可在修复面板重网格化）');
        } else {
          toast('导入失败：' + reason + ' · 开放边 ' + rep.openEdges + ' · 非流形 ' + rep.nonManifoldEdges + '（见修复面板）');
        }
        clickTone('error');
        return;
      }
      toast('导入失败：' + reason);
      clickTone('error');
    }
  }


  function anchorDownload(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  }
  /* 导出结果卡：同一批（300ms 内）的文件合成一张卡，单文件就是一张卡 */
  const exportBatch = { items: [], timer: null };
  function queueExportCard(entry) {
    if (!window.ExportCard) return;
    exportBatch.items.push(entry);
    clearTimeout(exportBatch.timer);
    exportBatch.timer = setTimeout(function () {
      const items = exportBatch.items.splice(0);
      if (!items.length) return;
      try {
        window.ExportCard.show({
          title: items.length > 1 ? '导出 ' + items.length + ' 个文件' : '导出',
          items
        });
      } catch (e) { /* 卡片失败不影响导出本身 */ }
    }, 300);
  }

  /* 桌面端统一写进「下载」目录：app:// 下 a[download] 会新开 blob 标签而不是下载 */
  function downloadBlob(name, blob) {
    if (window.desktop && typeof window.desktop.saveFile === 'function' && blob && blob.arrayBuffer) {
      return blob.arrayBuffer()
        .then(buf => window.desktop.saveFile({ name, data: buf }))
        .then(res => {
          if (res && res.ok) {
            queueExportCard({ name, size: blob.size, path: res.path, ok: true, rerun: () => downloadBlob(name, blob) });
            if (!window.ExportCard) toast('已保存到「下载」：' + name);
          } else {
            const why = (res && res.error) || '未知原因';
            queueExportCard({ name, size: blob.size, ok: false, error: why, rerun: () => downloadBlob(name, blob) });
            if (!window.ExportCard) toast('保存失败：' + why + '（' + name + '）');
          }
          return res;
        })
        .catch(() => { anchorDownload(name, blob); });
    }
    anchorDownload(name, blob);
  }

  function exportSTL(rec) {
    if (!rec) { toast('先选中一个物体'); return; }
    syncSolidTransform(rec);
    const { numProp, vertProperties, triVerts } = Solid.meshOf(rec.solid);
    const count = triVerts.length / 3;
    const buffer = new ArrayBuffer(84 + count * 50);
    const dv = new DataView(buffer);
    const head = new TextEncoder().encode('工程制图建模台 STL export');
    new Uint8Array(buffer, 0, head.length).set(head);
    dv.setUint32(80, count, true);
    const p = (i, k) => vertProperties[i * numProp + k];
    let off = 84;
    for (let i = 0; i < triVerts.length; i += 3) {
      const ids = [triVerts[i], triVerts[i + 1], triVerts[i + 2]];
      const ax=p(ids[0],0), ay=p(ids[0],1), az=p(ids[0],2), bx=p(ids[1],0), by=p(ids[1],1), bz=p(ids[1],2), cx=p(ids[2],0), cy=p(ids[2],1), cz=p(ids[2],2);
      let nx=(by-ay)*(cz-az)-(bz-az)*(cy-ay), ny=(bz-az)*(cx-ax)-(bx-ax)*(cz-az), nz=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
      const nl=Math.hypot(nx,ny,nz)||1; nx/=nl; ny/=nl; nz/=nl;
      [nx,ny,nz,...ids.flatMap(id=>[p(id,0),p(id,1),p(id,2)])].forEach(v=>{dv.setFloat32(off,v,true);off+=4;});
      dv.setUint16(off,0,true); off+=2;
    }
    downloadBlob((rec.name || 'model').replace(/[\\/:*?"<>|]/g,'_')+'.stl', new Blob([buffer],{type:'model/stl'}));
    toast(`已导出 STL · ${count.toLocaleString()} 面`); clickTone('success');
  }

  function exportOBJ(rec) {
    if (!rec) { toast('先选中一个物体'); return; }
    syncSolidTransform(rec);
    const { numProp, vertProperties, triVerts } = Solid.meshOf(rec.solid);
    let text = '# 工程制图建模台 OBJ export\n';
    for (let i = 0; i < vertProperties.length; i += numProp) text += `v ${vertProperties[i]} ${vertProperties[i+1]} ${vertProperties[i+2]}\n`;
    for (let i = 0; i < triVerts.length; i += 3) text += `f ${triVerts[i]+1} ${triVerts[i+1]+1} ${triVerts[i+2]+1}\n`;
    downloadBlob((rec.name || 'model').replace(/[\\/:*?"<>|]/g,'_')+'.obj', new Blob([text],{type:'text/plain'}));
    toast(`已导出 OBJ · ${(triVerts.length/3).toLocaleString()} 面`); clickTone('success');
  }

  document.getElementById('importMeshBtn').onclick = () => document.getElementById('modelFileInput').click();
  const toggleSound = document.getElementById('clickSound');
  // 默认开启：只有用户明确关过（存了 'off'）才保持关闭
  try {
    const savedSound = localStorage.getItem('drawingStudio.clickSound');
    toggleSound.checked = savedSound !== 'off';
  } catch (_) { toggleSound.checked = true; }
  toggleSound.addEventListener('change', () => {
    try { localStorage.setItem('drawingStudio.clickSound', toggleSound.checked ? 'on' : 'off'); } catch (_) {}
    if (toggleSound.checked) clickTone('tap');
  });
  /* 音量滑块：拖动时即时响一下，方便试听 */
  const volumeSlider = document.getElementById('clickVolume');
  if (volumeSlider) {
    try {
      const saved = localStorage.getItem('drawingStudio.clickVolume');
      if (saved !== null && Number.isFinite(parseFloat(saved))) volumeSlider.value = saved;
      else volumeSlider.value = String(CLICK_VOLUME_DEFAULT);
    } catch (_) {}
    volumeSlider.addEventListener('input', () => {
      try { localStorage.setItem('drawingStudio.clickVolume', volumeSlider.value); } catch (_) {}
    });
    volumeSlider.addEventListener('change', () => { clickTone('tap'); });
  }
    document.getElementById('modelFileInput').addEventListener('change', e => { importMeshFile(e.target.files[0]); e.target.value=''; });
  document.getElementById('exportStlBtn').onclick = () => exportSTL(activeObj());
  document.getElementById('exportObjBtn').onclick = () => exportOBJ(activeObj());

  /* 抖音素材导出：模块负责逐帧渲染与打包，这里提供当前场景、标题栏文案与特征树。 */
  const douyinBtn = document.getElementById('douyinExportBtn');
  if (douyinBtn && window.DouyinExport) {
    window.DouyinExport.configure({
      toast: msg => toast(msg),
      download: (name, blob) => downloadBlob(name, blob),
      getContext: () => {
        const live = objects.filter(o => o.visible && o.mesh && o.mesh.geometry);
        if (!live.length) throw new Error('当前没有可见模型，请先添加或显示一个物体');
        const active = activeObj() || live[0];
        let features = [];
        try {
          const d = FeatureTree.describe(ensureTree(active));
          features.push(active.name || '基础形体');
          d.features.filter(f => f.enabled).forEach(f => {
            features.push(FeatureTree.typeLabel(f.type) + ' ' + featureSummary(f.type, f.params));
          });
        } catch (e) {}
        if (!features.length && Array.isArray(active.importedDimensions)) {
          features = active.importedDimensions.map(String);
        }
        features = features.map(s => String(s || '').trim()).filter(Boolean);
        if (!features.length && active.solid) {
          const st = Solid.stats(active.solid);
          const bb = active.mesh.geometry.boundingBox;
          if (bb) {
            const size = bb.getSize(new THREE.Vector3());
            features.push('外形 ' + fmt(size.x) + ' × ' + fmt(size.z) + ' × ' + fmt(size.y) + ' mm');
          }
          if (st) features.push('体积 ' + Math.round(st.volume).toLocaleString() + ' mm³');
        }
        return {
          meshes: live.map(o => o.mesh),
          title: drawingState.title || active.name || '工程零件',
          material: drawingState.material || '',
          features: features.slice(0, 12)
        };
      }
    });
    douyinBtn.onclick = () => {
      try { window.DouyinExport.open(); }
      catch (err) { toast('抖音素材导出打不开：' + (err && err.message || err)); clickTone('error'); }
    };
  } else if (douyinBtn) {
    douyinBtn.style.display = 'none';
  }

  function inspectModel() {
    const live=objects.filter(o=>o.visible); if(!live.length){toast('当前没有可检查的模型');return;}
    const lines=live.map(o=>{const g=o.mesh.geometry;g.computeBoundingBox();const b=g.boundingBox;const size=b.getSize(new THREE.Vector3());const st=o.solid?Solid.stats(o.solid):null;o.mesh.updateWorldMatrix(true,false);const edgeCount=new Set();const idx=g.index; if(idx)for(let i=0;i<idx.count;i+=3){const a=idx.getX(i),bb=idx.getX(i+1),c=idx.getX(i+2);[[a,bb],[bb,c],[c,a]].forEach(([u,v])=>edgeCount.add(Math.min(u,v)+':'+Math.max(u,v)));} return `${o.name}: 长 ${fmt(size.x)} × 宽 ${fmt(size.z)} × 高 ${fmt(size.y)} mm · ${(st?.tri||0).toLocaleString()} 面 · 体积 ${Math.round(st?.volume||0)} mm³ · ${st?.status||'无实体'} · ${o.importedUnit||''}`;});
    const report=document.getElementById('modelQualityReport'); if(report) report.textContent=lines.join(' | ');
    toast(lines.join(' | '));
  }
  document.getElementById('saveProjectBtn').onclick = saveProject;
  document.getElementById('loadProjectBtn').onclick = () => document.getElementById('projectFileInput').click();
  document.getElementById('projectFileInput').onchange = e => { const f = e.target.files[0]; if (f) loadProjectFile(f); e.target.value=''; };
  document.getElementById('inspectModelBtn').onclick = inspectModel;
  function measureAndSetTargetSize() {
    const o=activeObj(); if(!o){toast('先选中一个物体');return;}
    const ids=['targetDimX','targetDimY','targetDimZ'];
    const raw=ids.map(id=>document.getElementById(id).value.trim());
    if(raw.every(v=>!v)){inspectModel();return;}
    if(raw.some(v=>!v)){toast('请填写 长 X、宽 Z、高 Y 三个目标尺寸，或全部留空只查看');clickTone('error');return;}
    const vals=raw.map(Number);
    if(vals.some(v=>!Number.isFinite(v)||v<=0)){toast('目标尺寸必须是大于零的毫米值');clickTone('error');return;}
    const g=o.mesh.geometry;g.computeBoundingBox();const size=g.boundingBox.getSize(new THREE.Vector3());
    const base=o._baseSize||{x:size.x*o.mesh.scale.x,y:size.y*o.mesh.scale.y,z:size.z*o.mesh.scale.z};o._baseSize=base;
    const oldScale=o.mesh.scale.clone();
    o.mesh.scale.set(vals[0]/base.x,vals[1]/base.y,vals[2]/base.z);
    if(!syncSolidTransform(o)){o.mesh.scale.copy(oldScale);return;}
    o.targetDimensions=vals.slice();
    pushHistory();refreshAll();
    toast(`目标尺寸已应用 · 长 ${fmt(vals[0])} × 宽 ${fmt(vals[2])} × 高 ${fmt(vals[1])} mm`);clickTone('success');
  }
  document.getElementById('measureModelBtn').onclick=measureAndSetTargetSize;
  document.getElementById('applyTargetDimsBtn').onclick=measureAndSetTargetSize;

  /* ============================================================
     5b. 面板
     ============================================================ */
  function refreshAll() {
    markViewsDirty("all");
    refreshObjectList();
    objects.forEach(o => { o.mesh.castShadow = true; o.mesh.receiveShadow = true; });
    refreshSelectionBox();
    syncTransformUI();
    syncBoolSelects();
    if (typeof syncCutTarget === 'function') syncCutTarget();
    if (typeof updateCutRange === 'function') updateCutRange();
    if (typeof syncFeatureTarget === 'function') syncFeatureTarget();
    if (typeof syncRepairTarget === 'function') syncRepairTarget();
    if (typeof renderFeatureTree === 'function') renderFeatureTree();
    document.getElementById('objCount').textContent = objects.length;
    document.getElementById('statusMain').textContent =
      objects.length ? `就绪 · ${objects.length} 物体` : '空模型 · 从形体库添加';
    if (mode === 'views') renderViews();
    if (mode === 'from') renderPreview3D();
    const es = document.getElementById('emptyState');
    if (es) es.style.display = (objects.length === 0 && mode === 'model') ? 'grid' : 'none';
    syncEmptySidebar();
    if (mode === 'views' && sheetPreviewOn) renderSheetPreview();
  }

  function countFaces(mesh) {
    const g = mesh.geometry;
    return Math.round((g.index ? g.index.count : g.attributes.position.count) / 3);
  }

  function refreshObjectList() {
    const box = document.getElementById('objList');
    box.innerHTML = '';
    if (!objects.length) { box.innerHTML = '<div class="empty">还没有物体</div>'; return; }
    objects.forEach((o, i) => {
      const el = document.createElement('div');
      el.className = 'obj' + (o.id === activeId ? ' on' : '') + (o.visible === false ? ' hidden' : '');
      el.innerHTML = `
        <div class="idx">${String(i + 1).padStart(2, '0')}</div>
        <div class="meta">
          <div class="nm">${escapeHtml(o.name)}</div>
          <div class="sub">${o.isResult ? '布尔结果' : shapeName(o.kind)} · ${countFaces(o.mesh)} 面</div>
        </div>
        <div class="eye" title="显示/隐藏" data-eye="${o.visible ? 'on' : 'off'}"></div>`;
      el.onclick = ev => {
        if (ev.target.closest('.eye')) {
          o.visible = !o.visible;
          o.mesh.visible = o.visible;
          refreshAll();
        } else select(o.id);
      };
      box.appendChild(el);
    });
  }

  function syncTransformUI() {
    const o = activeObj();
    const trBox = document.getElementById('trBox'), trEmpty = document.getElementById('trEmpty');
    const trExtras = document.getElementById('trExtras');
    if (!o) {
      trBox.style.display = 'none';
      trEmpty.style.display = 'block';
      if (trExtras) trExtras.style.display = 'none';
      return;
    }
    trBox.style.display = 'block';
    trEmpty.style.display = 'none';
    if (trExtras) trExtras.style.display = 'block';
    const p = o.mesh.position, r = o.mesh.rotation, s = o.mesh.scale;
    const g = o.mesh.geometry; g.computeBoundingBox();
    const bb = g.boundingBox;
    const dims = [
      (bb.max.x - bb.min.x) * s.x,
      (bb.max.y - bb.min.y) * s.y,
      (bb.max.z - bb.min.z) * s.z
    ];
    setV('px', round(p.x, 1)); setV('py', round(p.y, 1)); setV('pz', round(p.z, 1));
    setV('rx', round(THREE.MathUtils.radToDeg(r.x), 1));
    setV('ry', round(THREE.MathUtils.radToDeg(r.y), 1));
    setV('rz', round(THREE.MathUtils.radToDeg(r.z), 1));
    setV('sx', round(dims[0], 1)); setV('sy', round(dims[1], 1)); setV('sz', round(dims[2], 1));
    document.getElementById('statusDims').textContent =
      `长 ${fmt(round(dims[0], 1))} · 宽 ${fmt(round(dims[2], 1))} · 高 ${fmt(round(dims[1], 1))} mm`;
  }
  function setV(id, v) {
    const el = document.getElementById(id);
    if (document.activeElement !== el) el.value = v;
  }

  ['px', 'py', 'pz'].forEach((id, i) => {
    document.getElementById(id).oninput = () => {
      const o = activeObj(); if (!o) return;
      o.mesh.position[['x', 'y', 'z'][i]] = parseFloat(document.getElementById(id).value) || 0;
      syncSolidTransform(o); refreshSelectionBox();
    };
  });
  ['rx', 'ry', 'rz'].forEach((id, i) => {
    document.getElementById(id).oninput = () => {
      const o = activeObj(); if (!o) return;
      o.mesh.rotation[['x', 'y', 'z'][i]] = THREE.MathUtils.degToRad(parseFloat(document.getElementById(id).value) || 0);
      syncSolidTransform(o); refreshSelectionBox();
    };
  });
  ['sx', 'sy', 'sz'].forEach((id, i) => {
    document.getElementById(id).oninput = () => {
      const o = activeObj(); if (!o) return;
      o.mesh.geometry.computeBoundingBox();
      const bb = o.mesh.geometry.boundingBox;
      const base = ['x', 'y', 'z'].map(k => Math.max(1e-3, bb.max[k] - bb.min[k]));
      const want = parseFloat(document.getElementById(id).value) || base[i];
      o.mesh.scale[['x', 'y', 'z'][i]] = want / base[i];
      syncSolidTransform(o); refreshSelectionBox();
    };
  });

  /* ============================================================
     6. 布尔
     ============================================================ */
  function syncBoolSelects() {
    const t = document.getElementById('boolTarget'), u = document.getElementById('boolTool');
    const opts = objects.map((o, i) =>
      `<option value="${o.id}">${String(i + 1).padStart(2, '0')} ${o.name}</option>`).join('');
    t.innerHTML = opts || '<option value="">（无物体）</option>';
    u.innerHTML = opts || '<option value="">（无物体）</option>';
    if (activeId) t.value = activeId;
    const others = objects.filter(o => o.id !== (activeId || ''));
    if (others.length) u.value = others[0].id;
  }
  let boolOp = 'subtract';
  document.getElementById('boolOps').onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    document.querySelectorAll('#boolOps button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    boolOp = b.dataset.op;
  };

  /* 布尔核心：两个实体在世界坐标做运算，结果回落为新的局部实体 */
  function doBoolean(aObj, bObj, op) {
    if (!aObj.solid || !bObj.solid) throw new Error('没有实体（可能只是导入的空壳网格），先到左侧「模型修复」检查一下');
    // 同一实体自布尔无意义：manifold 的 a.add(a) 连续调用会让 WASM 直接 abort()
    if (aObj === bObj) return null;
    if (!syncSolidTransform(aObj) || !syncSolidTransform(bObj)) throw new Error('物体变换未同步，操作已取消');
    const r = Solid.boolean(aObj.solid, bObj.solid, op);
    if (!r) return null;
    return { solid: r, geometry: Solid.toGeometry(r) };
  }

  document.getElementById('applyBool').onclick = () => {
    const tId = document.getElementById('boolTarget').value;
    const uId = document.getElementById('boolTool').value;
    const keep = document.getElementById('keepTool').checked;
    if (!tId || !uId || tId === uId) { failToast('目标和工具不能是同一个物体', [getObj(tId)]); return; }
    const A = getObj(tId), B = getObj(uId);
    if (!A || !B) return;

    const t0 = performance.now();
    let res;
    try { res = doBoolean(A, B, boolOp); }
    catch (err) { failToast('布尔无法执行：' + err.message, [A, B]); return; }
    if (!res) { failToast('这次运算没有产生实体：两个物体可能没有重叠，或工具完全在目标内部', [A, B]); return; }

    const name = {
      union: `${A.name} ∪ ${B.name}`,
      subtract: `${A.name} − ${B.name}`,
      intersect: `${A.name} ∩ ${B.name}`
    }[boolOp];

    const mesh = new THREE.Mesh(res.geometry, MAT);
    const rec = {
      id: uid(), kind: 'csg', name, params: {},
      solid: res.solid, mesh, visible: true, isResult: true
    };
    mesh.userData.rec = rec;
    objects.push(rec);
    scene.add(mesh);

    A.visible = false; A.mesh.visible = false;
    if (!keep) { B.visible = false; B.mesh.visible = false; }

    pushHistory();
    select(rec.id);
    refreshAll();
    clearFailureMark();
    toast(`布尔完成 · ${countFaces(mesh)} 面 · ${msText(performance.now() - t0)}`);
  };

  /* ============================================================
     6b. 切割 · 剖视
     ------------------------------------------------------------
     工程制图里「剖视图」的做法：
       1. 用剖切平面把零件切开（剖切面宜通过孔轴线或对称面）
       2. 移去观察者与切面之间的部分，剩下部分投影
       3. 切到的实体截面画 45° 细实线（剖面线），间距 2–4mm
       4. 用剖切符号（粗短画 + 箭头 + 字母）标注，如 A—A

     这里实现三个能力：
       · 平面剖切：沿 X/Y/Z 任一切开，保留一侧
       · 剖面线：自动从网格里提取切面三角形，贴 45° 剖面纹理
       · 切块：挖掉一个长方体区域（对应切口、让位槽）
     ============================================================ */

  /* 剖面线间距：GB/T 4457.5 规定金属材料 2–4mm，
     小件按 3mm，大件按比例放大，避免条纹糊成一片。 */
  function hatchSpacing(size) {
    const s = size || 60;
    return Math.max(2.5, Math.min(8, s / 16));
  }

  /* ---------- 剖面线材质 ----------
     用 ShaderMaterial 按世界坐标算 45° 条纹，
     保证同一零件各处剖面线方向、间距完全一致（符合制图规范）。
  */
  function makeHatchMaterial(normal, spacing) {
    return new THREE.ShaderMaterial({
      uniforms: {
        uNormal: { value: new THREE.Vector3(normal[0], normal[1], normal[2]) },
        uSpacing: { value: spacing },
        uColor: { value: new THREE.Color(0x33473c) },
        uBg: { value: new THREE.Color(0xfafbf9) }
      },
      vertexShader: `
        varying vec3 vW;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vW = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: `
        precision highp float;
        varying vec3 vW;
        uniform vec3 uNormal;
        uniform float uSpacing;
        uniform vec3 uColor;
        uniform vec3 uBg;

        void main() {
          vec3 n = normalize(uNormal);
          // 在切平面内建一组正交基
          vec3 ref = abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
          vec3 u = normalize(cross(n, ref));
          vec3 v = normalize(cross(n, u));

          // 45° 方向：两个基向量等权相加。f 的梯度模为 1，
          // 所以 mod(f, spacing) 的条纹垂直间距就等于 spacing（毫米）。
          float f = (dot(vW, u) + dot(vW, v)) * 0.70710678;
          float m = mod(f, uSpacing);

          // 到最近一条剖面线中心的距离（线位于 m=0 和 m=spacing 处）
          float dm = min(m, uSpacing - m);

          // 制图规范：剖面线是细实线，线宽约 0.25mm
          // 取间距的 9%，配合屏幕空间导数做抗锯齿
          float halfW = uSpacing * 0.045;
          float aa = max(fwidth(f), 1e-4);
          float line = 1.0 - smoothstep(halfW - aa, halfW + aa, dm);

          gl_FragColor = vec4(mix(uBg, uColor, line), 1.0);
        }`,
      side: THREE.DoubleSide,
      // 剖面图形与切面完全共面，必须偏移一点避免 z-fighting
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
  }

  /* ---------- 切割状态 ---------- */
  const cutState = {
    axis: 'x',
    offset: 0,
    keep: 'positive',
    hatch: true,
    showPlane: false
  };

  // 剖切平面预览（半透明面）
  let planeHelper = null;
  let hatchMeshes = [];   // 已渲染的剖面线面片

  /* ---------- 目标下拉 ---------- */
  function syncCutTarget() {
    const sel = document.getElementById('cutTarget');
    if (!sel) return;
    const prev = sel.value;
    const opts = objects.map((o, i) =>
      `<option value="${o.id}">${String(i + 1).padStart(2, '0')} ${o.name}</option>`).join('');
    sel.innerHTML = opts || '<option value="">（无物体）</option>';
    // 优先保持原选择，其次跟随当前选中物体
    if (prev && objects.some(o => o.id === prev)) sel.value = prev;
    else if (activeId) sel.value = activeId;
  }

  /* ---------- 按模型尺寸调整滑块范围 ---------- */
  function updateCutRange() {
    const sel = document.getElementById('cutTarget');
    const range = document.getElementById('cutOffset');
    const num = document.getElementById('cutOffsetNum');
    if (!sel || !range) return;
    const o = getObj(sel.value);
    if (!o) return;

    o.mesh.updateWorldMatrix(true, false);
    const g = o.mesh.geometry;
    g.computeBoundingBox();
    const bb = g.boundingBox.clone().applyMatrix4(o.mesh.matrixWorld);

    // 滑块范围跟当前轴的包围盒对齐，留一点余量
    const axisKey = { x: 'x', y: 'y', z: 'z' }[cutState.axis];
    const lo = Math.floor(bb.min[axisKey] - 2);
    const hi = Math.ceil(bb.max[axisKey] + 2);
    range.min = lo;
    range.max = hi;
    if (num) { num.min = lo; num.max = hi; }

    // 当前值不在范围内就拉到中间
    let v = parseFloat(range.value);
    if (!isFinite(v) || v < lo || v > hi) {
      v = (bb.min[axisKey] + bb.max[axisKey]) / 2;
      range.value = v;
      if (num) num.value = v.toFixed(1);
      cutState.offset = v;
    }
  }

  /* ---------- 剖切平面预览（网格复用，拖动时只改 transform） ---------- */
  function disposePlaneHelper() {
    if (!planeHelper) return;
    scene.remove(planeHelper);
    if (planeHelper.geometry) planeHelper.geometry.dispose();
    if (planeHelper.material) planeHelper.material.dispose();
    planeHelper = null;
  }
  function updatePlaneHelper(bb) {
    if (!cutState.showPlane || !bb) { disposePlaneHelper(); return; }

    const size = Math.max(
      bb.max.x - bb.min.x,
      bb.max.y - bb.min.y,
      bb.max.z - bb.min.z
    ) * 1.6 + 20;

    if (!planeHelper) {
      const geo = new THREE.PlaneGeometry(1, 1);
      const mat = new THREE.MeshBasicMaterial({
        color: 0x4a8fc8, transparent: true, opacity: 0.14,
        side: THREE.DoubleSide, depthWrite: false
      });
      planeHelper = new THREE.Mesh(geo, mat);
      planeHelper.userData.isCutPlane = true;
      planeHelper.renderOrder = 3;
      scene.add(planeHelper);
    }
    if (planeHelper.userData.size !== size) {
      planeHelper.scale.set(size, size, 1);
      planeHelper.userData.size = size;
    }
    planeHelper.rotation.set(0, 0, 0);
    const c = bb.getCenter(new THREE.Vector3());
    const o = cutState.offset;
    if (cutState.axis === 'x') { planeHelper.position.set(o, c.y, c.z); planeHelper.rotation.y = Math.PI / 2; }
    if (cutState.axis === 'y') { planeHelper.position.set(c.x, o, c.z); planeHelper.rotation.x = -Math.PI / 2; }
    if (cutState.axis === 'z') { planeHelper.position.set(c.x, c.y, o); }
  }

  /* ---------- 用鼠标拖动剖切平面 ---------- */
  let planeDrag = null;

  function cutAxisVector() {
    return cutState.axis === 'x' ? new THREE.Vector3(1, 0, 0)
      : cutState.axis === 'y' ? new THREE.Vector3(0, 1, 0)
        : new THREE.Vector3(0, 0, 1);
  }
  function worldToScreen(v) {
    const p = v.clone().project(camera);
    const r = canvas.getBoundingClientRect();
    return { x: (p.x * 0.5 + 0.5) * r.width, y: (-p.y * 0.5 + 0.5) * r.height };
  }
  function setNdcFromEvent(e) {
    const r = canvas.getBoundingClientRect();
    ndc.x = ((e.clientX - r.left) / r.width) * 2 - 1;
    ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
  }
  function pickCutPlane(e) {
    if (!planeHelper || !cutState.showPlane) return null;
    setNdcFromEvent(e);
    return raycaster.intersectObject(planeHelper, false)[0] || null;
  }
  function beginPlaneDrag(e) {
    const hit = pickCutPlane(e);
    if (!hit) return false;
    // 把轴方向投影到屏幕，得到「鼠标移动多少像素 = 沿轴移动多少毫米」
    const axis = cutAxisVector();
    const origin = planeHelper.position.clone();
    const p0 = worldToScreen(origin);
    const p1 = worldToScreen(origin.clone().add(axis));
    const sx = p1.x - p0.x, sy = p1.y - p0.y;
    const denom = sx * sx + sy * sy;
    if (denom < 0.6) {
      toast('当前剖切轴几乎对着视线，拖动不稳定；请换一个剖切轴或转动视角');
      return false;
    }
    const rangeEl = document.getElementById('cutOffset');
    planeDrag = {
      axis, sx, sy, denom,
      startOffset: cutState.offset,
      startX: e.clientX, startY: e.clientY,
      lo: rangeEl ? parseFloat(rangeEl.min) : -1000,
      hi: rangeEl ? parseFloat(rangeEl.max) : 1000
    };
    canvas.style.cursor = 'grabbing';
    if (planeHelper.material) planeHelper.material.opacity = 0.26;
    return true;
  }
  function movePlaneDrag(e) {
    if (!planeDrag) return;
    const dx = e.clientX - planeDrag.startX;
    const dy = e.clientY - planeDrag.startY;
    const world = (dx * planeDrag.sx + dy * planeDrag.sy) / planeDrag.denom;
    let v = planeDrag.startOffset + world;
    const lo = Number.isFinite(planeDrag.lo) ? planeDrag.lo : -1e6;
    const hi = Number.isFinite(planeDrag.hi) ? planeDrag.hi : 1e6;
    v = clamp(v, lo, hi);
    cutState.offset = v;
    const rangeEl = document.getElementById('cutOffset');
    const numEl = document.getElementById('cutOffsetNum');
    if (rangeEl) rangeEl.value = v;
    if (numEl) numEl.value = v.toFixed(1);
    refreshCutPreview();
    const readout = document.getElementById('cutPlaneReadout');
    if (readout) readout.textContent = `⊥${cutState.axis.toUpperCase()} @ ${v.toFixed(1)} mm`;
  }
  function endPlaneDrag() {
    if (!planeDrag) return;
    const axisName = cutState.axis.toUpperCase();
    const v = cutState.offset;
    planeDrag = null;
    canvas.style.cursor = '';
    if (planeHelper && planeHelper.material) planeHelper.material.opacity = 0.14;
    toast(`剖切位置已移到 ⊥${axisName} @ ${v.toFixed(1)} mm · 点「应用剖切」生效`);
  }

  /* ---------- 清理旧的剖面线面片 ---------- */
  function clearHatch() {
    hatchMeshes.forEach(m => {
      scene.remove(m);
      if (m.geometry) m.geometry.dispose();
      if (m.material) m.material.dispose();
    });
    hatchMeshes = [];
  }

  /* ---------- 给切面贴剖面线 ---------- */
  function buildHatch(solid, normal, offset, sizeHint, clearPrevious = true) {
    if (clearPrevious) clearHatch();
    const collected = [];   // 收集切面几何，供三视图打剖面线用
    if (!cutState.hatch) return { count: 0, faces: collected };

    const tri = Solid.cutFaceTriangles(solid, normal, offset, 0.05);
    if (!tri || !tri.indices.length) return { count: 0, faces: collected };

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(tri.positions, 3));
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(tri.indices), 1));
    g.computeVertexNormals();

    const spacing = hatchSpacing(sizeHint);
    const mat = makeHatchMaterial(normal, spacing);

    const mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = 2;
    scene.add(mesh);
    hatchMeshes.push(mesh);

    collected.push({ normal: normal.slice(), tri, spacing });
    return { count: tri.indices.length / 3, faces: collected };
  }

  /* ---------- 执行平面剖切 ---------- */
  document.getElementById('applyCut').onclick = () => {
    const sel = document.getElementById('cutTarget');
    const id = sel.value;
    const o = getObj(id);
    if (!o) { toast('先选中一个物体'); return; }
    if (!Solid.ready) { toast('几何内核还在加载…'); return; }
    if (!o.solid) { failToast('这个物体没有实体数据', [o]); return; }

    const t0 = performance.now();
    if (!syncSolidTransform(o)) return;

    let pair;
    clearHatch();
    try {
      pair = Solid.splitByPlane(o.solid, cutState.axis, cutState.offset);
    } catch (e) {
      failToast('剖切失败：' + e.message, [o]);
      return;
    }
    if (!pair || !pair.positive || !pair.negative) { failToast('剖切结果为空：把剖切面往零件内部挪一点', [o]); return; }

    const axisName = { x: 'X', y: 'Y', z: 'Z' }[cutState.axis];
    const records = [];
    const positive = cutState.keep === 'positive';
    const selectedPair = [
      { solid: pair.positive, sign: '正侧', keep: positive },
      { solid: pair.negative, sign: '负侧', keep: !positive }
    ].filter(x => x.solid && !(x.solid.isEmpty && x.solid.isEmpty()));
    if (selectedPair.length < 2) {
      selectedPair.forEach(x => { if (x.solid && x.solid.delete) x.solid.delete(); });
      clearHatch();
      failToast('剖切面未将模型分成两块；请将位置移入实体内部', [o]);
      return;
    }

    try {
      selectedPair.forEach((part, idx) => {
        const geo = Solid.toGeometry(part.solid);
        geo.computeBoundingBox();
        const st = Solid.stats(part.solid);
        const rec = {
          id: uid(), kind: 'cut',
          name: `${o.name} 剖切${part.sign}(⊥${axisName}@${fmt(round(cutState.offset, 1))})`,
          params: {}, solid: part.solid, visible: true, isResult: true,
          sectionMeta:{axis:cutState.axis,offset:cutState.offset,keep:part.keep,side:part.sign,bounds:{min:{x:geo.boundingBox.min.x,y:geo.boundingBox.min.y,z:geo.boundingBox.min.z},max:{x:geo.boundingBox.max.x,y:geo.boundingBox.max.y,z:geo.boundingBox.max.z}}}
        };
        rec._baseSolid = part.solid;
        rec.mesh = new THREE.Mesh(geo, MAT);
        rec.mesh.userData.rec = rec;
        objects.push(rec); scene.add(rec.mesh);
        const normal = part.sign === '正侧' ? pair.normal : pair.normal.map(v => -v);
        const offset = part.sign === '正侧' ? pair.offset : -pair.offset;
        const hres = buildHatch(part.solid, normal, offset,
          Math.max(geo.boundingBox.max.x - geo.boundingBox.min.x,
            geo.boundingBox.max.y - geo.boundingBox.min.y,
            geo.boundingBox.max.z - geo.boundingBox.min.z), false);
        rec._cutFaces = hres.faces;
        rec.cutStats = st;
        records.push(rec);
      });
    } catch (e) {
      records.forEach(r => { scene.remove(r.mesh); r.mesh.geometry.dispose(); const i=objects.indexOf(r); if(i>=0)objects.splice(i,1); });
      selectedPair.forEach(p => { if (p.solid && p.solid.delete) p.solid.delete(); });
      clearHatch();
      failToast('生成剖切两侧失败：' + e.message, [o]);
      return;
    }

    // 剖切后原件不保留：两个互补结果成为当前模型，只显示这两件。
    scene.remove(o.mesh);
    if (o.mesh.geometry) o.mesh.geometry.dispose();
    const oldIndex = objects.indexOf(o);
    if (oldIndex >= 0) objects.splice(oldIndex, 1);
    if (o._ownedSolid && o._ownedSolid.delete) o._ownedSolid.delete();
    activeId = records[0].id;
    pushHistory();
    select(activeId);
    refreshAll();

    // 基准实体仍由历史快照持有；临时变换实体已在移除原件时释放。
    
    const triCount = records.reduce((sum, r) => sum + (r.cutStats?.tri || 0), 0);
    clearFailureMark();
    toast(`剖切体已生成 · 原件已移除，Ctrl+Z 可撤销 · ${triCount} 面`);
    clickTone('success');
  };

  /* ---------- 执行方块切割 ---------- */
  document.getElementById('applyBoxCut').onclick = () => {
    const sel = document.getElementById('cutTarget');
    const id = sel.value;
    const o = getObj(id);
    if (!o) { toast('先选中一个物体'); return; }
    if (!Solid.ready) { toast('几何内核还在加载…'); return; }

    const num = (eid, d) => {
      const v = parseFloat(document.getElementById(eid).value);
      return isFinite(v) ? v : d;
    };
    const p = {
      len: Math.max(1, num('boxLen', 30)),
      wid: Math.max(1, num('boxWid', 30)),
      h: Math.max(1, num('boxH', 40)),
      x: num('boxX', 0), y: num('boxY', 30), z: num('boxZ', 0)
    };

    const t0 = performance.now();
    if (!syncSolidTransform(o)) return;

    let out;
    try { out = Solid.cutByBox(o.solid, p); }
    catch (e) { failToast('切块失败：' + e.message, [o]); return; }
    if (!out) { failToast('切块结果为空：调整位置让方块与零件相交', [o]); return; }

    const geo = Solid.toGeometry(out);
    const st = Solid.stats(out);

    const rec = {
      id: uid(), kind: 'cut',
      name: `${o.name} 切块(${fmt(p.len)}×${fmt(p.wid)}×${fmt(p.h)})`,
      params: {}, solid: out, visible: true, isResult: true
    };
    rec._baseSolid = out;
    const mesh = new THREE.Mesh(geo, MAT);
    rec.mesh = mesh;
    mesh.userData.rec = rec;
    objects.push(rec);
    scene.add(mesh);

    o.visible = false;
    o.mesh.visible = false;

    /* 切块产生的每个切口都要打剖面线。
       方块有 6 个面，逐面检查实体上是否真有贴合该平面的三角形，
       有就说明这个面确实切到了材料。 */
    clearHatch();
    rec._cutFaces = [];
    if (cutState.hatch) {
      const half = { x: p.len / 2, y: p.h / 2, z: p.wid / 2 };
      const plan = [
        { n: [1, 0, 0], off: p.x + half.x },
        { n: [-1, 0, 0], off: -(p.x - half.x) },
        { n: [0, 1, 0], off: p.y + half.y },
        { n: [0, -1, 0], off: -(p.y - half.y) },
        { n: [0, 0, 1], off: p.z + half.z },
        { n: [0, 0, -1], off: -(p.z - half.z) }
      ];
      const sizeHint = Math.max(p.len, p.wid, p.h);
      plan.forEach(pl => {
        const tri = Solid.cutFaceTriangles(out, pl.n, pl.off, 0.05);
        if (!tri || !tri.indices.length) return;
        const g2 = new THREE.BufferGeometry();
        g2.setAttribute('position', new THREE.Float32BufferAttribute(tri.positions, 3));
        g2.setIndex(new THREE.BufferAttribute(new Uint32Array(tri.indices), 1));
        g2.computeVertexNormals();
        const spacing = hatchSpacing(sizeHint);
        const hm = new THREE.Mesh(g2, makeHatchMaterial(pl.n, spacing));
        hm.renderOrder = 2;
        scene.add(hm);
        hatchMeshes.push(hm);
        rec._cutFaces.push({ normal: pl.n.slice(), tri, spacing });
      });
    }

    pushHistory();
    select(rec.id);
    refreshAll();
    clearFailureMark();
    toast(`切块完成 · ${st.tri} 面 · 体积 ${Math.round(st.volume)} mm³ · ${msText(performance.now() - t0)}`);
  };

  /* ---------- 半剖 / 局部剖：保留单件并露出内部 ---------- */
  function buildSectionResult(o, planes, label, meta) {
    const t0 = performance.now();
    let out;
    try { out = Solid.subtractRegion(o.solid, planes); }
    catch (e) { failToast(`${label}失败：${e.message}`, [o]); return null; }
    if (!out) { failToast(`${label}结果为空：把剖切面移入实体内部`, [o]); return null; }

    const geo = Solid.toGeometry(out);
    geo.computeBoundingBox();
    const st = Solid.stats(out);
    const rec = {
      id: uid(), kind: 'cut',
      name: `${o.name} ${label}(${meta.summary})`,
      params: {}, solid: out, visible: true, isResult: true,
      sectionKind: meta.kind,
      sectionMeta: {
        axis: meta.axis, offset: meta.offset, keep: meta.keep, kind: meta.kind,
        bounds: {
          min: { x: geo.boundingBox.min.x, y: geo.boundingBox.min.y, z: geo.boundingBox.min.z },
          max: { x: geo.boundingBox.max.x, y: geo.boundingBox.max.y, z: geo.boundingBox.max.z }
        }
      }
    };
    rec._baseSolid = out;
    rec.mesh = new THREE.Mesh(geo, MAT);
    rec.mesh.userData.rec = rec;

    clearHatch();
    rec._cutFaces = [];
    if (cutState.hatch) {
      const sizeHint = Math.max(
        geo.boundingBox.max.x - geo.boundingBox.min.x,
        geo.boundingBox.max.y - geo.boundingBox.min.y,
        geo.boundingBox.max.z - geo.boundingBox.min.z);
      const spacing = hatchSpacing(sizeHint);
      // 每个半空间边界面都可能在实体上留下剖面，逐面提取。
      planes.forEach(pl => {
        const base = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[pl.axis];
        const sign = pl.keep === 'negative' ? -1 : 1;
        const n = base.map(v => v * sign);
        const off = pl.offset * sign;
        const tri = Solid.cutFaceTriangles(out, n, off, 0.06);
        if (!tri || !tri.indices.length) return;
        const g2 = new THREE.BufferGeometry();
        g2.setAttribute('position', new THREE.Float32BufferAttribute(tri.positions, 3));
        g2.setIndex(new THREE.BufferAttribute(new Uint32Array(tri.indices), 1));
        g2.computeVertexNormals();
        const hm = new THREE.Mesh(g2, makeHatchMaterial(n, spacing));
        hm.renderOrder = 2;
        scene.add(hm);
        hatchMeshes.push(hm);
        rec._cutFaces.push({ normal: n.slice(), tri, spacing });
      });
    }

    objects.push(rec);
    scene.add(rec.mesh);
    o.visible = false;
    o.mesh.visible = false;

    pushHistory();
    select(rec.id);
    refreshAll();
    clearFailureMark();
    toast(`${label}完成 · ${st.tri} 面 · 体积 ${Math.round(st.volume)} mm³ · ${msText(performance.now() - t0)}`);
    clickTone('success');
    return rec;
  }

  document.getElementById('applyHalfCut').onclick = () => {
    const sel = document.getElementById('cutTarget');
    const o = getObj(sel.value);
    if (!o) { toast('先选中一个物体'); return; }
    if (!Solid.ready) { toast('几何内核还在加载…'); return; }
    if (!syncSolidTransform(o)) return;

    // 半剖：以剖切面为界切掉一侧，再沿观察深度方向切掉近侧 —— 得到四分之一剖。
    // 前视方向为 -Z，所以深度轴取 Z 负侧；若剖切轴本身是 Z，则改用 X 正侧避免退化。
    const depthAxis = cutState.axis === 'z' ? 'x' : 'z';
    const depthKeep = depthAxis === 'z' ? 'negative' : 'positive';
    const planes = [
      { axis: cutState.axis, offset: cutState.offset, keep: cutState.keep },
      { axis: depthAxis, offset: 0, keep: depthKeep }
    ];
    // 深度面取零件在该轴的中点，保证剖到对称中面。
    const bb = o.solid.boundingBox();
    const idx = { x: 0, y: 1, z: 2 }[depthAxis];
    planes[1].offset = (bb.min[idx] + bb.max[idx]) / 2;

    buildSectionResult(o, planes, '半剖', {
      kind: 'half', axis: cutState.axis, offset: cutState.offset, keep: cutState.keep,
      summary: `⊥${cutState.axis.toUpperCase()}@${fmt(round(cutState.offset, 1))}`
    });
  };

  document.getElementById('applyLocalCut').onclick = () => {
    const sel = document.getElementById('cutTarget');
    const o = getObj(sel.value);
    if (!o) { toast('先选中一个物体'); return; }
    if (!Solid.ready) { toast('几何内核还在加载…'); return; }
    if (!syncSolidTransform(o)) return;

    const num = (id, d) => { const v = parseFloat(document.getElementById(id).value); return Number.isFinite(v) ? v : d; };
    const len = Math.max(1, num('localLen', 20));
    const wid = Math.max(1, num('localWid', 20));
    const depth = Math.max(0.5, num('localH', 15));

    const bb = o.solid.boundingBox();
    const cx = (bb.min[0] + bb.max[0]) / 2;
    const cz = (bb.min[2] + bb.max[2]) / 2;
    const top = bb.max[1];
    // 局部剖：从顶面向下挖一个开口，露出内部；不是整块穿透。
    const planes = [
      { axis: 'x', offset: cx - len / 2, keep: 'positive' },
      { axis: 'x', offset: cx + len / 2, keep: 'negative' },
      { axis: 'z', offset: cz - wid / 2, keep: 'positive' },
      { axis: 'z', offset: cz + wid / 2, keep: 'negative' },
      { axis: 'y', offset: top - depth, keep: 'positive' }
    ];

    buildSectionResult(o, planes, '局部剖', {
      kind: 'local', axis: 'y', offset: top - depth, keep: 'negative',
      summary: `${fmt(len)}×${fmt(wid)}×${fmt(depth)}`
    });
  };

  /* ---------- 切割面板交互 ---------- */
  (function bindCutUI() {
    const axisBox = document.getElementById('cutAxis');
    if (axisBox) {
      axisBox.onclick = e => {
        const b = e.target.closest('button');
        if (!b) return;
        axisBox.querySelectorAll('button').forEach(x => x.classList.remove('on'));
        b.classList.add('on');
        cutState.axis = b.dataset.axis;
        updateCutRange();
        refreshCutPreview();
      };
    }

    const keepBox = document.getElementById('cutKeep');
    if (keepBox) {
      keepBox.onclick = e => {
        const b = e.target.closest('button');
        if (!b) return;
        keepBox.querySelectorAll('button').forEach(x => x.classList.remove('on'));
        b.classList.add('on');
        cutState.keep = b.dataset.keep;
      };
    }

    const range = document.getElementById('cutOffset');
    const num = document.getElementById('cutOffsetNum');
    if (range) {
      range.oninput = () => {
        cutState.offset = parseFloat(range.value);
        if (num) num.value = cutState.offset.toFixed(1);
        refreshCutPreview();
      };
      range.onchange = () => { cutState.offset = parseFloat(range.value); refreshCutPreview(); };
    }
    if (num) {
      num.oninput = () => {
        const v = parseFloat(num.value);
        if (!isFinite(v)) return;
        cutState.offset = v;
        if (range) range.value = v;
        refreshCutPreview();
      };
    }

    const hatchBox = document.getElementById('cutHatch');
    if (hatchBox) {
      hatchBox.onchange = () => {
        cutState.hatch = hatchBox.checked;
        if (!hatchBox.checked) clearHatch();
      };
    }

    const planeBox = document.getElementById('cutShowPlane');
    if (planeBox) {
      planeBox.onchange = () => {
        cutState.showPlane = planeBox.checked;
        syncPlaneReadout();
        refreshCutPreview();
      };
    }

    const target = document.getElementById('cutTarget');
    if (target) {
      target.onchange = () => { updateCutRange(); refreshCutPreview(); };
    }
  })();

  /* ---------- 剖切平面读数 ---------- */
  function syncPlaneReadout() {
    const out = document.getElementById('cutPlaneReadout');
    const hint = document.getElementById('cutPlaneHint');
    if (hint) hint.style.display = cutState.showPlane ? 'block' : 'none';
    if (!out) return;
    out.textContent = cutState.showPlane
      ? `当前剖切面：⊥${cutState.axis.toUpperCase()} @ ${Number(cutState.offset).toFixed(1)} mm`
      : '';
  }

  /* ---------- 刷新剖切平面预览 ---------- */
  function refreshCutPreview() {
    syncPlaneReadout();
    if (!cutState.showPlane) { updatePlaneHelper(null); return; }
    const sel = document.getElementById('cutTarget');
    const o = sel && getObj(sel.value);
    if (!o) { updatePlaneHelper(null); return; }
    o.mesh.updateWorldMatrix(true, false);
    const g = o.mesh.geometry;
    g.computeBoundingBox();
    updatePlaneHelper(g.boundingBox.clone().applyMatrix4(o.mesh.matrixWorld));
  }

  /* ============================================================
     7. 撤销 / 重做
     ============================================================ */
  /* 快照必须持有独立克隆：删除/清空对象会强制释放实体，
     共享引用会让撤销拿到已释放的内核指针（BindingError）。 */
  function cloneSolidForHistory(src) {
    if (!src) return null;
    const c = Solid.transform(src, new THREE.Matrix4());
    return c ? trackSolid(c) : null;
  }
  function snapshot() {
    return objects.map(o => ({
      id: o.id, kind: o.kind, name: o.name,
      params: Object.assign({}, o.params),
      visible: o.visible, isResult: o.isResult,
      pos: o.mesh.position.toArray(),
      rot: [o.mesh.rotation.x, o.mesh.rotation.y, o.mesh.rotation.z],
      scale: o.mesh.scale.toArray(),
      geo: o.mesh.geometry.clone(),
      solid: cloneSolidForHistory(o._baseSolid || o.solid),
      sourceFormat: o.sourceFormat, importStats: o.importStats, importedSize: o.importedSize,
      importedUnit: o.importedUnit, importedUnitExplicit: o.importedUnitExplicit, importedDimensions:o.importedDimensions,
      sourceImage: o.sourceImage, imageAssumptions: o.imageAssumptions,
      detectedDimensions:o.detectedDimensions, dimensionSource:o.dimensionSource,
      targetDimensions:o.targetDimensions, smoothGeometry: o.smoothGeometry,
      cutFaces: o._cutFaces || null, sectionMeta:o.sectionMeta||null,
      // 特征树也进历史，否则撤销后退回一个没有树的基体
      featureTree: o.featureTree ? FeatureTree.serialize(o.featureTree) : null,
      // 连每步的体积/面数一起存，撤销后特征树不会显示成「—」
      treeSteps: o.treeSteps ? o.treeSteps.map(s => Object.assign({}, s)) : null,
      active: o.id === activeId
    }));
  }
  function disposeSnapshot(snap) {
    (snap || []).forEach(s => {
      if (s.geo && s.geo.dispose) s.geo.dispose();
      if (s.solid) MemoryKit.release(memReg, s.solid);
    });
  }
  function restore(snap) {
    while (objects.length) {
      const o = objects.pop();
      scene.remove(o.mesh);
      o.mesh.geometry.dispose();
      if (typeof releaseObjectSolids === 'function') releaseObjectSolids(o);
      else if (o._ownedSolid && o._ownedSolid.delete) o._ownedSolid.delete();
    }
    clearHatch();
    snap.forEach(s => {
      const mesh = new THREE.Mesh(s.geo.clone(), MAT);
      mesh.position.fromArray(s.pos);
      mesh.rotation.set(s.rot[0], s.rot[1], s.rot[2]);
      mesh.scale.fromArray(s.scale);
      // 从快照再克隆一份给活对象，快照保留自己的克隆供再次撤销/重做
      const sol = cloneSolidForHistory(s.solid);
      const rec = {
        id: s.id, kind: s.kind, name: s.name, params: s.params,
        solid: sol, mesh, visible: s.visible, isResult: s.isResult,
        sourceFormat: s.sourceFormat, importStats: s.importStats, importedSize: s.importedSize,
        importedUnit: s.importedUnit, importedUnitExplicit: s.importedUnitExplicit, importedDimensions:s.importedDimensions,
        sourceImage: s.sourceImage, imageAssumptions: s.imageAssumptions,
        detectedDimensions:s.detectedDimensions, dimensionSource:s.dimensionSource,
        targetDimensions:s.targetDimensions, smoothGeometry:s.smoothGeometry,
        _cutFaces: s.cutFaces, sectionMeta:s.sectionMeta
      };
      rec._baseSolid = sol;
      if (s.featureTree) {
        try {
          rec.featureTree = FeatureTree.deserialize(s.featureTree);
          rec.treeCache = null;
        } catch (e) { console.warn('撤销：特征树还原失败', e); }
      }
      if (s.treeSteps) rec.treeSteps = s.treeSteps.map(x => Object.assign({}, x));
      mesh.userData.rec = rec;
      objects.push(rec);
      scene.add(mesh);
      if (rec._cutFaces && rec._cutFaces.length && cutState.hatch) {
        rec._cutFaces.forEach(f => {
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.Float32BufferAttribute(f.tri.positions, 3));
          g.setIndex(new THREE.BufferAttribute(new Uint32Array(f.tri.indices), 1));
          g.computeVertexNormals();
          const hm = new THREE.Mesh(g, makeHatchMaterial(f.normal, f.spacing));
          hm.renderOrder = 2; scene.add(hm); hatchMeshes.push(hm);
        });
      }
    });
    const act = snap.find(s => s.active);
    select(act ? act.id : (objects.length ? objects[objects.length - 1].id : null));
    refreshAll();
  }
  function pushHistory() {
    history.push(snapshot());
    while (history.length > MAX_HISTORY) disposeSnapshot(history.shift());
    future.forEach(disposeSnapshot);
    future.length = 0;
    updateUndoBtns();
  }
  function updateUndoBtns() {
    document.getElementById('undoBtn').disabled = history.length < 2;
    document.getElementById('redoBtn').disabled = future.length === 0;
  }
  document.getElementById('undoBtn').onclick = () => {
    if (history.length < 2) return;
    const current = history.pop();
    future.push(current);
    restore(history[history.length - 1]);
    // current 进重做栈，实体克隆必须保留；只丢弃几何副本（restore 会再克隆）
    current.forEach(s => { if (s.geo && s.geo.dispose) s.geo.dispose(); });
    updateUndoBtns();
  };
  document.getElementById('redoBtn').onclick = () => {
    if (!future.length) return;
    const n = future.pop();
    history.push(n);
    restore(n);
    updateUndoBtns();
  };

  /* 撤销/重做快捷键：输入框里不抢键（否则退格、Ctrl+Z 编辑文字会失效） */
  window.addEventListener('keydown', function (e) {
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = String(e.key || '').toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    const t = e.target;
    const tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) {
      if (!(t && t.id === 'sketchLenInput')) return;
    }
    const onFrom = !!(document.getElementById('barFrom') && document.getElementById('barFrom').style.display !== 'none');
    if (key === 'y' || (key === 'z' && e.shiftKey)) {
      e.preventDefault();
      // 由视图建形页：只重做草图，绝不重做三维模型
      if (onFrom) {
        if (typeof window.__dsRedoSketch === 'function') window.__dsRedoSketch();
        return;
      }
      if (!future.length) return;
      const n = future.pop();
      history.push(n);
      restore(n);
      updateUndoBtns();
      toast('已重做');
    } else {
      e.preventDefault();
      // 由视图建形页：只撤回草图，绝不撤三维模型
      if (onFrom) {
        if (typeof window.__dsUndoSketch === 'function') window.__dsUndoSketch();
        return;
      }
      if (history.length < 2) return;
      const current = history.pop();
      future.push(current);
      restore(history[history.length - 1]);
      current.forEach(s => { if (s.geo && s.geo.dispose) s.geo.dispose(); });
      updateUndoBtns();
      toast('已撤销');
    }
  });

  /* ============================================================
     8. 三视图
     ============================================================ */
  const VIEWS = {
    front: { name: '主视图：从前向后', axis: 2, sign: -1, hx: 0, hy: 1 },
    left: { name: '左视图：从左向右', axis: 0, sign: 1, hx: 2, hy: 1, flipH: -1 },
    top: { name: '俯视图：从上向下', axis: 1, sign: 1, hx: 0, hy: 2, flipV: -1 }
  };
  function getProjectionViews(){ return VIEWS; }
  let viewOpts = { dashed: true, aux: true, solid3d: true, dims: true, mergeHidden: true, sectionMarks:true, centerlines:true };
  const drawingState = {
    projection:'first', sheet:'A4', frame:true, title:'工程制图', scale:'fit',
    drawingNo:'', material:'', drawnBy:'', date:'', checkedBy:'', sheetIndex:'1/1',
    frontDir:'-z', side:'left', mirror:false, slotAssign:null
  };
  let lastRender = null;

  /* 图纸工具栏是静态 DOM，启动即绑定；不再等到首次切到三视图才生效。 */
  let drawingToolbarBound = false;
  function bindDrawingToolbar() {
    if (drawingToolbarBound) return;
    const exportBtn = document.getElementById('exportViewsBtn');
    if (!exportBtn) return;
    drawingToolbarBound = true;
    exportBtn.onclick = exportViewsSVG;
    const dxfBtn = document.getElementById('exportDxfBtn');
    if (dxfBtn) dxfBtn.onclick = exportDXF;
    const projection = document.getElementById('projectionMode');
    const sheet = document.getElementById('sheetSize');
    const frame = document.getElementById('sheetFrame');
    const title = document.getElementById('drawingTitle');
    const scale = document.getElementById('drawingScale');
    if (projection) projection.onchange = () => { drawingState.projection = projection.value; applyDrawingLayout(); renderViews(); };
    if (sheet) sheet.onchange = () => { drawingState.sheet = sheet.value; };
    if (frame) frame.onchange = () => { drawingState.frame = frame.checked; };
    if (title) title.oninput = () => { drawingState.title = title.value; };
    if (scale) scale.oninput = () => { drawingState.scale = scale.value.trim() || 'fit'; };
    [['drawingNo','drawingNo'],['drawingMaterial','material'],['drawingBy','drawnBy'],['drawingDate','date'],['drawingCheck','checkedBy']]
      .forEach(([id, key]) => {
        const el = document.getElementById(id);
        if (el) el.oninput = () => { drawingState[key] = el.value; };
      });

    const frontDirEl = document.getElementById('frontDir');
    if (frontDirEl) frontDirEl.onchange = () => {
      drawingState.frontDir = frontDirEl.value;
      applyDrawingLayout(); renderViews();
      toast(`主视图方向：${frontDirEl.selectedOptions[0].textContent}`);
    };
    const sideEl = document.getElementById('sideView');
    if (sideEl) sideEl.onchange = () => {
      drawingState.side = sideEl.value;
      applyDrawingLayout(); renderViews();
      toast(`侧视图：${sideEl.selectedOptions[0].textContent}`);
    };
    const mirrorEl = document.getElementById('mirrorProj');
    if (mirrorEl) mirrorEl.onchange = () => {
      drawingState.mirror = mirrorEl.checked;
      applyDrawingLayout(); renderViews();
      toast(drawingState.mirror ? '已启用镜像投影' : '已恢复正投影');
    };
    const layoutEl = document.getElementById('layoutMode');
    if (layoutEl) layoutEl.onchange = () => {
      const v = layoutEl.value;
      if (v === 'custom') {
        drawingState.slotAssign = currentSlotCells().map(c => c.view);
        layoutEl.value = 'custom';
        toast('自定义布局：在左侧「图纸设置」里指定每个格子放哪个视图');
      } else {
        drawingState.projection = v;
        drawingState.slotAssign = null;
        const pm = document.getElementById('projectionMode');
        if (pm) pm.value = v;
      }
      syncLayoutControls();
      applyDrawingLayout(); renderViews();
    };
  }

  /* ---------- 空状态引导 / 标题栏弹层 / 图纸预览就地编辑 ---------- */
  let sheetPreviewOn = false;
  function bindEmptyState() {
    const add = document.getElementById('esAdd');
    const imp = document.getElementById('esImport');
    const drw = document.getElementById('esDrawing');
    if (add) add.onclick = () => openSection('secLib');
    if (imp) imp.onclick = () => { const b = document.getElementById('importMeshBtn'); if (b) b.click(); };
    if (drw) drw.onclick = () => openSection('secDrawing');
    const esSample = document.getElementById('esSample');
    if (esSample && window.ProjectFile && typeof ProjectFile.sampleProjects === 'function') {
      const group = document.createElement('optgroup');
      group.label = '示例项目';
      ProjectFile.sampleProjects().forEach(p => {
        const opt = document.createElement('option');
        opt.value = 'proj:' + p.id;
        opt.textContent = p.name;
        group.appendChild(opt);
      });
      esSample.appendChild(group);
    }
    if (esSample) esSample.onchange = () => {
      const v = esSample.value;
      esSample.value = '';
      if (!v) return;
      if (v.indexOf('proj:') === 0) { loadSample(v.slice(5)); return; }
      const sel = document.getElementById('sampleSel');
      if (!sel) return;
      sel.value = v;
      sel.dispatchEvent(new Event('change'));
    };
  }
  const TB_FIELDS = [['tbTitle', 'title'], ['tbNo', 'drawingNo'], ['tbMaterial', 'material'], ['tbBy', 'drawnBy'], ['tbDate', 'date'], ['tbCheck', 'checkedBy'], ['tbIndex', 'sheetIndex']];
  const TB_SCALES = ['fit', '1:1', '1:2', '1:5', '1:10', '2:1', '5:1'];
  let lastResolvedSheetScale = null;
  function syncTbPopover() {
    TB_FIELDS.forEach(([id, key]) => {
      const el = document.getElementById(id);
      if (!el) return;
      if (key === 'title') el.value = drawingState.title || '工程制图';
      else el.value = drawingState[key] || '';
    });
    const sc = document.getElementById('tbScale');
    if (sc) {
      let v = drawingState.scale;
      if ((!v || v === 'fit') && lastResolvedSheetScale && TB_SCALES.indexOf(lastResolvedSheetScale) >= 0) v = lastResolvedSheetScale;
      sc.value = TB_SCALES.indexOf(v) >= 0 ? v : 'fit';
    }
  }
  function anchorPopover(pop, anchor) {
    if (!pop || !anchor) return;
    const r = anchor.getBoundingClientRect();
    const pad = 8;
    const pw = pop.offsetWidth || 300;
    const ph = pop.offsetHeight || 240;
    let left = r.left;
    let top = r.bottom + 6;
    if (left + pw > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - pw - pad);
    if (left < pad) left = pad;
    if (top + ph > window.innerHeight - pad) top = Math.max(pad, r.top - ph - 6);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
    pop.style.right = 'auto';
  }
  function closeUiPopovers() {
    const prefs = document.getElementById('prefsPopover');
    const tb = document.getElementById('tbPopover');
    if (prefs) prefs.style.display = 'none';
    if (tb) tb.style.display = 'none';
    document.querySelectorAll('details.bar-more[open]').forEach(d => { d.open = false; });
  }
  /* 工具栏为了保持单行用了 overflow-y:hidden，「更多」下拉若仍用 absolute 会被裁掉，看起来像没反应。打开时改用 fixed，按按钮位置摆到视口里。 */
  const FROM_PARAM_NAME = { sketch: '草图', dims: '尺寸与约束', opts: '草图选项', edit: '修形', array: '阵列' };
  function showFromParam(id, drill) {
    const det = document.getElementById('barFromMore');
    if (!det) return;
    const key = FROM_PARAM_NAME[id] ? id : 'sketch';
    det.dataset.fp = key;
    det.querySelectorAll('[data-fp-pane]').forEach(p => {
      if (p.dataset.fpPane === key) p.removeAttribute('hidden');
      else p.setAttribute('hidden', '');
    });
    det.querySelectorAll('[data-fp]').forEach(b => b.classList.toggle('on', b.dataset.fp === key));
    if (drill && det.classList.contains('is-narrow')) det.classList.add('is-drill');
    const title = document.getElementById('fromParamTitle');
    const paneTitle = document.getElementById('fromPaneTitle');
    const label = FROM_PARAM_NAME[key];
    const drilled = det.classList.contains('is-narrow') && det.classList.contains('is-drill');
    if (title) title.textContent = drilled ? label : '更多工具';
    if (paneTitle) paneTitle.textContent = label;
  }
  function bindFromParam() {
    const det = document.getElementById('barFromMore');
    if (!det || det.dataset.bound) return;
    det.dataset.bound = '1';
    det.querySelectorAll('[data-fp]').forEach(b => {
      b.addEventListener('click', () => showFromParam(b.dataset.fp, true));
    });
    const back = document.getElementById('fromParamBack');
    if (back) back.onclick = () => {
      det.classList.remove('is-drill');
      const title = document.getElementById('fromParamTitle');
      if (title) title.textContent = '更多工具';
    };
    const close = document.getElementById('fromParamClose');
    if (close) close.onclick = () => { det.open = false; };
    showFromParam(det.dataset.fp || 'sketch', false);
  }
  function placeFromParam(details, menu, summary) {
    const sketch = document.querySelector('.drawcol');
    const sketchRight = sketch ? sketch.getBoundingClientRect().right : 0;
    const wideLeft = window.innerWidth - 420 - 16;
    const narrow = window.innerWidth < 1280 || wideLeft < sketchRight + 16;
    details.classList.toggle('is-narrow', narrow);
    if (!narrow) details.classList.remove('is-drill');
    const w = narrow ? 340 : 420;
    menu.style.position = 'fixed';
    menu.style.width = w + 'px';
    menu.style.maxWidth = w + 'px';
    menu.style.right = 'auto';
    menu.style.overflow = 'hidden';
    menu.style.display = 'flex';
    const r = summary.getBoundingClientRect();
    const top = Math.round(r.bottom + 6);
    const maxH = Math.max(220, window.innerHeight - top - 40);
    menu.style.maxHeight = maxH + 'px';
    menu.style.overflowY = 'hidden';
    let left = window.innerWidth - w - 16;
    if (left < 12) left = 12;
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = top + 'px';
    const pane = menu.querySelector('.from-param-pane');
    if (pane) pane.style.maxHeight = Math.max(160, maxH - 48) + 'px';
    showFromParam(details.dataset.fp || 'sketch', false);
  }
  function placeBarMoreMenu(details) {
    const menu = details && details.querySelector('.bar-more-menu');
    const summary = details && details.querySelector('summary');
    if (!menu || !summary) return;
    if (!details.open) {
      menu.style.position = '';
      menu.style.left = '';
      menu.style.top = '';
      menu.style.right = '';
      menu.style.maxHeight = '';
      menu.style.overflowY = '';
      menu.style.width = '';
      menu.style.maxWidth = '';
      menu.style.display = '';
      menu.style.overflow = '';
      return;
    }
    if (details.classList.contains('from-more')) {
      placeFromParam(details, menu, summary);
      return;
    }
    menu.style.position = 'fixed';
    menu.style.right = 'auto';
    const pad = 8;
    menu.style.maxHeight = Math.max(120, window.innerHeight - pad * 2) + 'px';
    menu.style.overflowY = 'auto';
    const r = summary.getBoundingClientRect();
    const mw = menu.offsetWidth || 200;
    const mh = menu.offsetHeight || 240;
    let left = r.right - mw;
    if (left < pad) left = pad;
    if (left + mw > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - mw - pad);
    let top = r.bottom + 4;
    if (top + mh > window.innerHeight - pad) {
      const above = r.top - mh - 4;
      top = above >= pad ? above : Math.max(pad, window.innerHeight - mh - pad);
    }
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';
  }
  function placeOpenBarMoreMenus() {
    document.querySelectorAll('details.bar-more[open]').forEach(placeBarMoreMenu);
  }
  document.querySelectorAll('details.bar-more').forEach(d => {
    d.addEventListener('toggle', () => placeBarMoreMenu(d));
  });
  bindFromParam();
  window.addEventListener('resize', placeOpenBarMoreMenus);
  document.addEventListener('scroll', placeOpenBarMoreMenus, true);
  function renderSheetIfOn() { if (sheetPreviewOn) renderSheetPreview(); }
  function bindTitlePopover() {
    const pop = document.getElementById('tbPopover');
    const open = document.getElementById('titleBlockBtn');
    const close = document.getElementById('tbClose');
    if (open) open.onclick = () => {
      const on = pop.style.display === 'block';
      closeUiPopovers();
      if (!on) { syncTbPopover(); pop.style.display = 'block'; anchorPopover(pop, open); }
    };
    if (close) close.onclick = () => { pop.style.display = 'none'; };
    TB_FIELDS.forEach(([id, key]) => { const el = document.getElementById(id); if (el) el.oninput = () => { drawingState[key] = el.value; renderSheetIfOn(); }; });
    const sc = document.getElementById('tbScale');
    if (sc) sc.onchange = () => { drawingState.scale = sc.value; renderSheetIfOn(); };
  }
  function buildSheetViews() {
    const views = {};
    for (const k of ['front', 'side', 'top']) {
      const svg = document.querySelector(`[data-vcell="${k}"] svg`);
      if (svg && lastRender && lastRender.res[k]) views[k] = { content: svg.innerHTML, span: lastRender.res[k].db.span };
    }
    const sections = [];
    let letter = 65;
    objects.forEach(o => {
      if (!o.visible || !o.sectionMeta) return;
      if (letter > 90) return;
      sections.push(Object.assign({ label: String.fromCharCode(letter++) }, o.sectionMeta));
    });
    return { views, sections };
  }
  function renderSheetPreview() {
    const sh = document.getElementById('sheetHost');
    if (!sh || !sheetPreviewOn) return;
    if (!objects.some(o => o.visible)) { sh.innerHTML = '<div style="padding:40px;text-align:center;color:var(--ink-3)">还没有物体，先加一个形体再看图纸</div>'; return; }
    try {
      const { views, sections } = buildSheetViews();
      const meta = DrawingSheet.renderEx(drawingState, views, sections);
      lastResolvedSheetScale = meta && meta.scale ? meta.scale : lastResolvedSheetScale;
      sh.innerHTML = meta.svg;
    } catch (e) {
      sh.innerHTML = '<div style="padding:40px;text-align:center;color:var(--orange)">' + e.message + '</div>';
    }
  }
  function bindSheetPreview() {
    const btn = document.getElementById('sheetPreviewBtn');
    if (btn) btn.onclick = () => {
      sheetPreviewOn = !sheetPreviewOn;
      const sh = document.getElementById('sheetHost');
      const vg = document.querySelector('#viewsWrapHost .vgrid');
      if (sh) {
        sh.classList.toggle('is-on', sheetPreviewOn);
        sh.style.display = sheetPreviewOn ? 'flex' : 'none';
      }
      if (vg) vg.style.display = sheetPreviewOn ? 'none' : 'grid';
      btn.classList.toggle('on', sheetPreviewOn);
      if (sheetPreviewOn) { renderViews(); renderSheetPreview(); }
    };
    document.addEventListener('click', e => {
      const r = e.target.closest ? e.target.closest('[data-tb-field]') : null;
      if (!r) return;
      openTbInline(r, r.getAttribute('data-tb-field'));
    });
    const inp = document.getElementById('tbInline');
    if (inp) {
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter') commitTbInline();
        else if (e.key === 'Escape') inp.style.display = 'none';
      });
      inp.addEventListener('blur', commitTbInline);
    }
  }
  function openTbInline(rectEl, key) {
    const inp = document.getElementById('tbInline');
    if (!inp) return;
    const b = rectEl.getBoundingClientRect();
    inp.style.left = b.left + 'px';
    inp.style.top = b.top + 'px';
    inp.style.width = Math.max(80, b.width) + 'px';
    inp.style.height = Math.max(20, b.height) + 'px';
    inp.value = drawingState[key] || '';
    inp.dataset.key = key;
    inp.style.display = 'block';
    inp.focus();
    inp.select();
  }
  function commitTbInline() {
    const inp = document.getElementById('tbInline');
    if (!inp || inp.style.display === 'none') return;
    const key = inp.dataset.key;
    let v = inp.value.trim();
    if (key === 'scale') {
      if (v === '') v = 'fit';
      try { DrawingSheet.normalize(Object.assign({}, drawingState, { scale: v })); }
      catch (err) { toast(err.message); inp.style.display = 'none'; return; }
    }
    drawingState[key] = v;
    inp.style.display = 'none';
    syncTbPopover();
    renderSheetPreview();
  }

  function bindHover() {
    const cv = document.getElementById('gl');
    if (!cv) return;
    cv.addEventListener('pointermove', e => {
      const rec = pickObjectAt(e.clientX, e.clientY);
      const id = rec ? rec.id : null;
      if (id !== hoverId) { hoverId = id; refreshHoverOutline(); }
    });
    cv.addEventListener('pointerleave', () => { hoverId = null; refreshHoverOutline(); });
  }

  /* ---------- 布尔画布拾取：点 A → 点 B → 浮条选运算 ---------- */
  let boolPick = null;
  function boolPickStatus(t) { const s = document.getElementById('statusMain'); if (s) s.textContent = t; }
  function exitBoolPick() {
    boolPick = null;
    const f = document.getElementById('boolFloat');
    if (f) f.classList.remove('on');
    boolPickStatus(objects.length ? `就绪 · ${objects.length} 物体` : '空模型 · 从形体库添加');
  }
  function handleBoolPick(e) {
    const rec = pickObjectAt(e.clientX, e.clientY);
    if (!rec) return;
    if (boolPick.stage === 'A') {
      boolPick.aId = rec.id; boolPick.stage = 'B';
      select(rec.id);
      boolPickStatus('布尔拾取：再点用来切的物体 B（Esc 取消）');
    } else if (rec.id !== boolPick.aId) {
      boolPick.bId = rec.id;
      showBoolFloat(rec);
    }
  }
  function showBoolFloat(rec) {
    const f = document.getElementById('boolFloat');
    if (!f) return;
    const r = canvas.getBoundingClientRect();
    const v = rec.mesh.position.clone().project(camera);
    const x = r.left + (v.x + 1) / 2 * r.width, y = r.top + (1 - v.y) / 2 * r.height;
    f.style.left = Math.max(8, Math.min(window.innerWidth - 280, x)) + 'px';
    f.style.top = Math.max(8, y - 40) + 'px';
    f.classList.add('on');
    boolPickStatus('布尔拾取：选运算（∪/−/∩），Esc 取消');
  }
  function bindBoolPick() {
    const btn = document.getElementById('boolPickBtn');
    const f = document.getElementById('boolFloat');
    if (btn) btn.onclick = () => {
      if (boolPick) { exitBoolPick(); return; }
      boolPick = { stage: 'A', aId: null, bId: null };
      boolPickStatus('布尔拾取：先点被修改的物体 A（Esc 取消）');
    };
    if (f) {
      f.querySelectorAll('[data-bop]').forEach(b => {
        b.onclick = () => {
          if (!boolPick || !boolPick.aId || !boolPick.bId) return;
          const t = document.getElementById('boolTarget');
          const u = document.getElementById('boolTool');
          const op = document.querySelector('#boolOps button[data-op="' + b.dataset.bop + '"]');
          if (t) t.value = boolPick.aId;
          if (u) u.value = boolPick.bId;
          if (op) op.click();
          const apply = document.getElementById('applyBool');
          exitBoolPick();
          if (apply) apply.click();
        };
      });
      const sw = document.getElementById('boolSwap');
      if (sw) sw.onclick = () => {
        if (!boolPick) return;
        const a = boolPick.aId; boolPick.aId = boolPick.bId; boolPick.bId = a;
        const rec = getObj(boolPick.bId);
        if (rec) showBoolFloat(rec);
      };
      const cc = document.getElementById('boolCancel');
      if (cc) cc.onclick = exitBoolPick;
    }
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && boolPick) exitBoolPick(); });
  }

  /* ---------- 主题钩子（供 theme.js 调 three.js 侧） ---------- */
  window.__dsApplyTheme = function (mode) {
    const dark = mode === 'dark';
    renderer.setClearColor(dark ? 0x0e1014 : 0xe8e5de, 1);
    if (scene.fog) scene.fog.color.setHex(dark ? 0x0e1014 : 0xe8e5de);
    /* 深色：零件提亮一档、更实；保持冷灰蓝，不染棕 */
    MAT.color.setHex(dark ? 0x7a8494 : 0xf2f0ea);
    MAT.roughness = dark ? 0.48 : 0.58;
    MAT.metalness = dark ? 0.08 : 0.04;
    MAT_SEL.color.setHex(dark ? 0x93a0b4 : 0xfdf6f0);
    MAT_SEL.roughness = dark ? 0.52 : 0.7;
    MAT_SEL.metalness = dark ? 0.06 : 0.02;
    selMat.color.setHex(dark ? 0xe2835e : 0xb4472a);
    hoverMat.color.setHex(dark ? 0x5b9be8 : 0x8fa6c4);
    bboxMat.color.setHex(dark ? 0x7a8494 : 0x8a857a);
    handleMat.color.setHex(dark ? 0xe9ebef : 0xffffff);
    handleEdge.color.setHex(dark ? 0xe2835e : 0x1d4f91);
    ground.material.opacity = dark ? 0.4 : 0.16;
    scene.remove(grid);
    grid.geometry.dispose();
    grid.material.dispose();
    grid = new THREE.GridHelper(600, 24, dark ? 0x333945 : 0xbdb8ac, dark ? 0x262b34 : 0xcfcabd);
    grid.material.transparent = true;
    grid.material.opacity = dark ? 0.5 : 0.55;
    scene.add(grid);
    drawAxisWidget();
    refreshSelectionBox();
  };

  /* ---------- PDF 出图 / DXF 导入接线 ---------- */
  function bindExportImport() {
    const pdf = document.getElementById('exportPdfBtn');
    if (pdf) pdf.onclick = () => {
      if (!objects.some(o => o.visible)) { toast('请先添加模型'); return; }
      try {
        ensureLayout();
        renderViews();
        if (!lastRender) throw new Error('三视图尚未生成');
        const { views, sections } = buildSheetViews();
        const svg = DrawingSheet.render(drawingState, views, sections);
        const wh = DrawingSheet.papers[drawingState.sheet] || [420, 297];
        if (window.desktop && window.desktop.exportPdf) {
          window.desktop.exportPdf({ svg, w: wh[0], h: wh[1], sheet: drawingState.sheet }).then(r => {
            if (r && r.ok) toast('PDF 已保存：' + r.path);
            else toast('PDF 导出失败：' + ((r && r.error) || '未知'));
          });
        } else toast('PDF 导出仅在桌面版可用');
      } catch (e) { toast('出图失败：' + e.message); }
    };
    const dxfIn = document.getElementById('importDxfBtn');
    const dxfFile = document.getElementById('dxfFileInput');
    if (dxfIn && dxfFile) dxfIn.onclick = () => dxfFile.click();
    function showDxfConfirm(r) {
      const host = document.getElementById('fromWrapHost');
      if (!host) return;
      let bar = document.getElementById('dxfConfirmBar');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'dxfConfirmBar';
        host.appendChild(bar);
      }
      const names = { front: '主视', left: '左视', top: '俯视' };
      const counts = ['front', 'left', 'top'].map(k => {
        const n = (sketch[k] || []).length;
        return names[k] + ' ' + n + ' 条';
      }).join(' · ');
      const dims = (r.dimensions || []).filter(d => d && (d.text || d.value != null));
      const dimText = dims.map(d => d.text || String(d.value)).filter(Boolean).slice(0, 16).join(' ');
      const warn = (r.warnings || []).filter(Boolean).join('；');
      const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      bar.innerHTML = '<div style="margin-bottom:6px"><strong>DXF 已放入草图，尚未建形。</strong> ' + esc(counts)
        + (warn ? '<br><span class="hint">' + esc(warn) + '</span>' : '')
        + (dimText ? '<br>标注：' + esc(dimText) + '</div>' : '</div>')
        + '<div style="display:flex;gap:var(--sp-2);flex-wrap:wrap">'
        + '<button class="btn primary" type="button" id="dxfBuildBtn">确认建形</button>'
        + (dimText ? '<button class="btn" type="button" id="dxfNotesBtn">标注送到照图纸建</button>' : '')
        + '<button class="btn" type="button" id="dxfDismissBtn">先看草图</button></div>';
      const build = document.getElementById('dxfBuildBtn');
      if (build) build.onclick = () => {
        bar.remove();
        buildFromViews();
      };
      const dismiss = document.getElementById('dxfDismissBtn');
      if (dismiss) dismiss.onclick = () => bar.remove();
      const notes = document.getElementById('dxfNotesBtn');
      if (notes) notes.onclick = () => {
        const inp = document.getElementById('nsInput');
        if (inp) inp.value = dimText;
        // DIMENSION 驱动尺寸 → 参数来源表（供「来自标注 …」显示）
        drawingForm.sources = drawingForm.sources || {};
        dims.forEach(d => {
          if (!d || d.value == null) return;
          const parsed = DrawingParams.parseDrawingNotes(d.text || String(d.value));
          const ann = parsed[0] || { kind: d.kind || 'length', value: d.value, text: d.text || String(d.value) };
          // 粗映射：直径从大到小填到常见键
          if (ann.kind === 'diameter') {
            const keys = ['baseDia', 'bossDia', 'bossOD', 'postDia', 'boreDia', 'baseHoleDia'];
            const key = keys.find(k => drawingForm.sources[k] == null);
            if (key) drawingForm.sources[key] = DrawingParams.formatSource(ann);
          } else if (ann.kind === 'radius') {
            if (!drawingForm.sources.earRadius) drawingForm.sources.earRadius = DrawingParams.formatSource(ann);
            else if (!drawingForm.sources.earRadiusRight) drawingForm.sources.earRadiusRight = DrawingParams.formatSource(ann);
          } else if (ann.kind === 'height' && !drawingForm.sources.bossHeight) {
            drawingForm.sources.bossHeight = DrawingParams.formatSource(ann);
          }
        });
        if (typeof focusDrawingStep === 'function') focusDrawingStep(1);
        else {
          const ok = expandPanelSec('secDrawing');
          if (ok) setMode('model');
        }
        if (typeof openNoteScan === 'function') openNoteScan();
        toast('标注已写入「照图纸建」；DIMENSION 已记入参数来源');
      };
      toast('DXF 已导入左/主/俯视。核对草图后点「确认建形」');
    }

    if (dxfFile) dxfFile.onchange = async () => {
      const f = dxfFile.files[0];
      dxfFile.value = '';
      if (!f) return;
      if (!window.DxfImport) { toast('DXF 导入模块未加载'); return; }
      const text = await f.text();
      const r = window.DxfImport.parse(text);
      if (!r || !r.views) { toast('DXF 解析失败'); return; }
      const has = ['front', 'left', 'top'].some(k => r.views[k] && r.views[k].length);
      if (!has) {
        toast((r.warnings && r.warnings.length) ? r.warnings.join('；') : 'DXF 里没有闭合轮廓');
        return;
      }
      ['front', 'left', 'top'].forEach(k => {
        sketch[k] = (r.views[k] || []).map(loop => loop.map(p => p.slice()));
        if (parametric.views) parametric.views[k] = [];
      });
      parametric.constraints = [];
      parametric.dimensions = [];
      if (window.ParametricSketch) {
        ['front', 'left', 'top'].forEach(k => {
          sketch[k].forEach((loop, i) => ParametricSketch.attachLoop(parametric, k, loop, i, detectSketchGeometry(loop)));
        });
        // DXF DIMENSION → 草图驱动尺寸（圆直径优先）
        const driving = (r.dimensions || []).filter(d => d && d.driving && Number.isFinite(d.value));
        driving.forEach(d => {
          if (d.kind !== 'diameter' && d.kind !== 'radius') return;
          const loops = Object.values(parametric.views).flat().filter(l => l.geometry && l.geometry.type === 'circle');
          if (!loops.length) return;
          const targetR = d.kind === 'diameter' ? d.value / 2 : d.value;
          let best = null, bestErr = Infinity;
          loops.forEach(l => {
            const err = Math.abs(l.geometry.radius - targetR);
            if (err < bestErr) { bestErr = err; best = l; }
          });
          if (!best || bestErr > Math.max(2, targetR * 0.25)) return;
          const refs = [ParametricSketch.loopRef(best)];
          const dim = ParametricSketch.addDimension(parametric, d.kind, refs, d.value, { mode: 'symmetric', symmetric: 0 }, { status: 'driving' });
          ParametricSketch.addConstraint(parametric, d.kind, refs, d.value, { source: dim.id });
        });
        try { ParametricSketch.solve(parametric, {}); } catch (e) {}
        Object.values(parametric.views).flat().forEach(loop => {
          if (sketch[loop.view] && sketch[loop.view][loop.legacyIndex]) ParametricSketch.syncLoop(loop, sketch[loop.view][loop.legacyIndex]);
        });
      }
      if (typeof releaseSketchScaleLock === 'function') releaseSketchScaleLock();
      if (typeof clearExtrudeCache === 'function') clearExtrudeCache();
      setMode('from');
      if (typeof initSketch === 'function') initSketch();
      ['front', 'left', 'top'].forEach(k => {
        const svg = document.querySelector(`[data-dbox="${k}"] svg`);
        if (svg) redrawSketch(svg, k);
      });
      if (typeof updateSketchHint === 'function') updateSketchHint();
      showDxfConfirm(r);
    };
  }

  /* ---------- 偏好弹层：音效/音量/示例从工具栏收纳 ---------- */
  function bindPrefs() {
    const pop = document.getElementById('prefsPopover');
    const body = document.getElementById('prefsBody');
    const btn = document.getElementById('prefsBtn');
    const close = document.getElementById('prefsClose');
    if (!pop || !body || !btn) return;
    // 运行时节点（示例项目下拉）稍后才创建，延后一帧再收纳；移动 DOM 不丢已绑定的监听
    setTimeout(() => {
      const sound = document.getElementById('clickSound');
      const soundLabel = sound ? sound.closest('label') : null;
      const vol = document.getElementById('clickVolume');
      const sample = document.getElementById('sampleSel');
      const sampleProj = document.getElementById('sampleProjectSel');
      [soundLabel, vol, sample, sampleProj].forEach(el => { if (el) body.appendChild(el); });
      body.querySelectorAll('select').forEach(s => { s.style.width = '100%'; });
      if (vol) vol.style.width = '120px';
    }, 0);
    btn.onclick = () => {
      const on = pop.style.display === 'block';
      closeUiPopovers();
      if (!on) {
        pop.style.display = 'block';
        // 锚到芯片行下方，避免盖住「下移 / 旋转」等第二行工具
        const chips = document.getElementById('chipsModel');
        const r = (chips && chips.offsetParent ? chips : btn).getBoundingClientRect();
        const pad = 8;
        const pw = pop.offsetWidth || 300;
        let left = btn.getBoundingClientRect().left;
        let top = r.bottom + 6;
        if (left + pw > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - pw - pad);
        if (top + (pop.offsetHeight || 240) > window.innerHeight - pad) {
          top = Math.max(pad, btn.getBoundingClientRect().top - (pop.offsetHeight || 240) - 6);
        }
        pop.style.left = left + 'px';
        pop.style.top = top + 'px';
        pop.style.right = 'auto';
      }
    };
    if (close) close.onclick = () => { pop.style.display = 'none'; };
  }

  /* ---------- 左面板：手风琴 + 上下文显隐 + 宽度可拖 ----------
     同一时刻只允许一块分区展开：点开一块就把其余收起来。
     原来允许同时展开好几块，面板一长就分不清内容属于哪块标题。 */
  const SEC_KEY = 'ds.collapsedSecs';

  function panelSecs() {
    return Array.from(document.querySelectorAll('#rightPanel .sec')).filter(s => s.id);
  }
  function savePanelSecs() {
    try {
      localStorage.setItem(SEC_KEY, JSON.stringify(
        panelSecs().filter(s => s.classList.contains('collapsed')).map(s => s.id)));
    } catch (e) {}
  }
  /* 只收起当前模式下看得见的那几块：#secViewOpts 属于图纸页，
     不该把建模页展开着的分区一起收掉。 */
  function expandPanelSec(id) {
    let target = null;
    panelSecs().forEach(s => {
      if (s.offsetParent === null && s.id !== id) return;
      const open = s.id === id;
      s.classList.toggle('collapsed', !open);
      if (open) target = s;
    });
    savePanelSecs();
    return target;
  }

  /* 阶段 0 归属（只搬入口，不复制控件）：
     物体 ← 物体列表、变换
     创建 ← 形体库、从图纸参数建模（识别/密钥仍在该分区）
     修改 ← 布尔修改器、切割剖视、工程特征、模型修复
     上手 ← 帮助（更多）与空状态文字入口
     三视图投影三项 ← 工具栏左；图纸预览/导出 ← 工具栏右；视图显示/图纸设置 ← 左栏
     由三视图建形 ← 工具栏最右。画布布尔与布尔修改器都保留。 */

  const SEC_CAT = {
    secObj: 'object', secTransform: 'object',
    secLib: 'create', secDrawing: 'create',
    secBool: 'modify', secCut: 'modify', secFeature: 'modify', secRepair: 'modify'
  };
  let taskCat = 'create';
  let taskCatUserSet = false;
  let sceneEpoch = null;
  let relaxTransformOnSelect = true;

  function noteSceneShape() {
    const empty = objects.length === 0;
    const epoch = empty ? 'empty' : 'filled';
    const prev = sceneEpoch;
    sceneEpoch = epoch;
    if (prev === null || prev !== epoch) {
      taskCatUserSet = false;
      taskCat = empty ? 'create' : 'object';
      return prev === null ? 'init' : 'transition';
    }
    return 'same';
  }

  function applyWorkspaceChrome() {
    const panel = document.getElementById('rightPanel');
    if (panel) panel.classList.add('ws-ready');
    const isModel = mode === 'model';
    const isViews = mode === 'views';
    const head = document.getElementById('panelHead');
    if (head) head.hidden = !isModel;
    document.querySelectorAll('#taskCats button').forEach(b => {
      const on = isModel && b.dataset.cat === taskCat;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('#rightPanel .sec[data-cat]').forEach(sec => {
      sec.style.display = (isModel && sec.dataset.cat === taskCat) ? 'block' : 'none';
    });
    ['secViewOpts', 'secSheet'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = isViews ? 'block' : 'none';
    });
  }

  function applyTaskCat(cat, pin) {
    if (cat === 'object' || cat === 'create' || cat === 'modify') taskCat = cat;
    if (pin) taskCatUserSet = true;
    applyWorkspaceChrome();
  }

  function compactEmptySections() {
    ['secLib', 'secDrawing', 'secTransform'].forEach(id => {
      const sec = document.getElementById(id);
      if (!sec || sec.dataset.userOpen === '1') return;
      sec.classList.add('collapsed');
    });
    savePanelSecs();
  }

  /* 空画布默认「创建」且变换收起。分类只在初始化、空↔有模型时改默认。
     用户手动选过的分类，普通重绘不抢回去。 */
  function syncEmptySidebar() {
    const panel = document.getElementById('rightPanel');
    const empty = objects.length === 0;
    const change = noteSceneShape();
    if (panel) panel.classList.toggle('scene-empty', empty);
    const tr = document.getElementById('secTransform');
    if (empty) {
      if (change === 'init' || change === 'transition') compactEmptySections();
      else if (tr && tr.dataset.userOpen !== '1' && !tr.classList.contains('collapsed') && taskCat !== 'object') {
        tr.classList.add('collapsed');
        savePanelSecs();
      }
      if (tr) relaxTransformOnSelect = tr.dataset.userOpen !== '1';
      applyWorkspaceChrome();
      return;
    }
    applyWorkspaceChrome();
    if (!tr || !relaxTransformOnSelect || !activeId) return;
    if (change !== 'transition' && taskCat !== 'object') return;
    relaxTransformOnSelect = false;
    if (!tr.classList.contains('collapsed')) return;
    const otherOpen = panelSecs().some(s => s !== tr && s.offsetParent !== null && !s.classList.contains('collapsed'));
    if (!otherOpen) expandPanelSec('secTransform');
  }

  function openSection(id) {
    const cat = SEC_CAT[id];
    if (cat) applyTaskCat(cat, true);
    if (typeof mode !== 'undefined' && mode !== 'model' && typeof setMode === 'function') setMode('model');
    const sec = document.getElementById(id);
    if (sec) sec.dataset.userOpen = '1';
    const opened = expandPanelSec(id);
    if (!opened) return;
    try { opened.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { opened.scrollIntoView(); }
  }

  function revealEl(el) {
    if (!el || !el.closest) return;
    const sec = el.closest('#rightPanel .sec');
    if (sec && sec.id && SEC_CAT[sec.id]) {
      applyTaskCat(SEC_CAT[sec.id], true);
      if (mode !== 'model') setMode('model');
      applyWorkspaceChrome();
      if (sec.classList.contains('collapsed')) expandPanelSec(sec.id);
    } else if (sec && (sec.id === 'secViewOpts' || sec.id === 'secSheet')) {
      if (mode !== 'views') setMode('views');
      applyWorkspaceChrome();
      if (sec.classList.contains('collapsed')) expandPanelSec(sec.id);
    }
    const bar = el.closest('#barModel,#barViews,#barFrom');
    if (bar) {
      const want = bar.id === 'barViews' ? 'views' : bar.id === 'barFrom' ? 'from' : 'model';
      if (mode !== want) setMode(want);
    }
    const pane = el.closest('[data-fp-pane]');
    if (pane && typeof showFromParam === 'function') showFromParam(pane.dataset.fpPane, true);
    const det = el.closest('details.bar-more');
    if (det && !det.open) det.open = true;
  }
  window.__dsRevealEl = revealEl;

  function bindPanel() {
    const KEY = SEC_KEY;
    let collapsed = null;
    try { collapsed = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { collapsed = null; }
    if (!Array.isArray(collapsed)) {
      collapsed = ['secTransform', 'secObj', 'secBool', 'secCut', 'secRepair', 'secFeature', 'secDrawing', 'secLib'];
    }
    const secs = panelSecs();
    secs.forEach(sec => {
      if (collapsed.indexOf(sec.id) >= 0) sec.classList.add('collapsed');
    });
    /* 老存档里可能同时展开着好几块，进来先收敛成一块（保留最上面那块） */
    const openNow = secs.filter(s => !s.classList.contains('collapsed'));
    if (openNow.length !== 1) {
      const keep = openNow.length ? openNow[0].id : '';
      secs.forEach(s => s.classList.toggle('collapsed', s.id !== keep));
    }
    savePanelSecs();
    /* 事件委托：#secViewOpts 是 ensureLayout 之后才插进来的，逐块绑会漏掉它 */
    const host = document.getElementById('rightPanel');
    if (host && !host.dataset.accBound) {
      host.dataset.accBound = '1';
      host.addEventListener('click', ev => {
        const h = ev.target.closest ? ev.target.closest('.sec > h4') : null;
        if (!h) return;
        const sec = h.parentElement;
        if (!sec || !sec.classList.contains('sec') || !sec.id) return;
        if (sec.classList.contains('collapsed')) {
          if (sec.id === 'secTransform') sec.dataset.userOpen = '1';
          expandPanelSec(sec.id);
          return;
        }
        /* 只剩这一块可见时不许收（三视图页就只有「视图选项」一块），否则面板变空白且无标题可点回来 */
        const others = panelSecs().filter(s => s !== sec && s.offsetParent !== null);
        if (!others.length) return;
        sec.classList.add('collapsed');
        if (sec.id === 'secTransform') delete sec.dataset.userOpen;
        savePanelSecs();
      });
    }
    const cats = document.getElementById('taskCats');
    if (cats && !cats.dataset.bound) {
      cats.dataset.bound = '1';
      cats.addEventListener('click', ev => {
        const b = ev.target.closest('button');
        if (!b || !b.dataset.cat) return;
        applyTaskCat(b.dataset.cat, true);
      });
    }
    const grip = document.getElementById('panelGrip');
    const right = document.getElementById('rightPanel');
    const WKEY = 'ds.panelWidth';
    let w = parseInt(localStorage.getItem(WKEY) || '308', 10);
    if (!(w >= 308 && w <= 420)) w = 308;
    const setW = v => { right.style.width = v + 'px'; right.style.flex = '0 0 ' + v + 'px'; };
    setW(w);
    if (grip && right) {
      grip.addEventListener('pointerdown', e => {
        e.preventDefault();
        grip.classList.add('drag');
        grip.setPointerCapture(e.pointerId);
        const move = ev => {
          // 面板在左：宽度 = 指针到窗口左边的距离
          const rect = document.querySelector('.app').getBoundingClientRect();
          let nw = Math.round(ev.clientX - rect.left);
          nw = Math.max(308, Math.min(420, nw));
          setW(nw);
        };
        const up = () => {
          grip.classList.remove('drag');
          grip.removeEventListener('pointermove', move);
          grip.removeEventListener('pointerup', up);
          const cur = parseInt(right.style.width, 10) || 308;
          try { localStorage.setItem(WKEY, String(cur)); } catch (e) {}
          if (typeof resize === 'function') resize();
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up);
      });
      grip.addEventListener('dblclick', () => {
        setW(308);
        try { localStorage.setItem(WKEY, '308'); } catch (e) {}
        if (typeof resize === 'function') resize();
      });
    }
  }

  /* 左侧「视图选项」里的四个槽位选择器，仅自定义布局时可见。 */
  function syncLayoutControls() {
    const box = document.getElementById('slotAssignBox');
    if (!box) return;
    const custom = document.getElementById('layoutMode')?.value === 'custom';
    box.style.display = custom ? 'block' : 'none';
    if (!custom) return;
    const cells = currentSlotCells();
    const names = DrawingSheet.SLOT_NAMES;
    const text = { front:'主视图', side:'侧视图', top:'俯视图', preview:'立体对照' };
    for (let i = 0; i < 4; i++) {
      const sel = document.getElementById('slotSel' + i);
      if (!sel) continue;
      sel.innerHTML = names.map(n => `<option value="${n}">${text[n]}</option>`).join('');
      sel.value = cells[i] ? cells[i].view : 'front';
    }
  }

  function buildSlotAssignUI() {
    if (document.getElementById('slotAssignBox')) return;
    const box = document.createElement('div');
    box.id = 'slotAssignBox';
    box.style.cssText = 'display:none;margin-top:8px;padding-top:8px;border-top:1px dashed var(--line-2)';
    const cellLabel = ['左上', '右上', '左下', '右下'];
    box.innerHTML = '<div style="font-size:var(--fs-aux);color:var(--ink-3);margin-bottom:var(--sp-1)">自定义布局：格子 → 视图</div>' +
      cellLabel.map((lab, i) =>
        `<div class="row" style="margin-bottom:var(--sp-1)"><label style="width:38px">${lab}</label>` +
        `<select id="slotSel${i}" style="flex:1"></select></div>`).join('');
    const host = document.getElementById('sheetOpts') || document.getElementById('viewsOpts') || document.getElementById('rightPanel');
    if (host) host.appendChild(box);
    for (let i = 0; i < 4; i++) {
      const sel = document.getElementById('slotSel' + i);
      if (!sel) continue;
      sel.onchange = () => {
        const current = currentSlotCells().map(c => c.view);
        current[i] = sel.value;
        drawingState.slotAssign = current;
        syncLayoutControls();
        applyDrawingLayout();
        renderViews();
      };
    }
  }
  bindDrawingToolbar();
  bindEmptyState();
  bindTitlePopover();
  bindSheetPreview();
  bindPanel();
  bindHover();
  bindPrefs();
  bindBoolPick();
  bindHandleInput();
  bindExportImport();

  /* 当前投影设置解析出的三视图（含标签与描述）。 */
  function resolveViewSet(){
    return DrawingSheet.resolveViews({
      frontDir:drawingState.frontDir,
      side:drawingState.side,
      mirror:drawingState.mirror
    });
  }
  function currentSlotCells(){
    return DrawingSheet.layoutSlots(drawingState.projection, drawingState.slotAssign);
  }
  function applyDrawingLayout(){
    const cells=currentSlotCells();
    const triad=resolveViewSet();
    const sideRole = triad.side.name==='left' ? '左视图' : triad.side.name==='right' ? '右视图' : '侧视图';
    const capOf={
      front:`主视图 · ${triad.front.desc}`,
      side:`${sideRole} · ${triad.side.desc}`,
      top:`俯视图 · ${triad.top.desc}`,
      preview:'立体对照 · 轴测'
    };
    cells.forEach(c=>{
      const el=c.view==='preview'
        ? document.getElementById('previewCell')
        : document.querySelector(`[data-vcell="${c.view}"]`);
      if(!el) return;
      el.style.gridArea=(c.row+1)+' / '+(c.col+1);
      const cap=el.querySelector('.vcap');
      if(cap) cap.textContent=capOf[c.view]||'未分配';
    });
    const projectionSelect=document.getElementById('projectionMode');
    if(projectionSelect)projectionSelect.value=drawingState.projection;
    const sheetSelect=document.getElementById('sheetSize');
    if(sheetSelect)sheetSelect.value=drawingState.sheet;
    const fd=document.getElementById('frontDir');if(fd)fd.value=drawingState.frontDir;
    const sd=document.getElementById('sideView');if(sd)sd.value=drawingState.side;
    const mf=document.getElementById('mirrorProj');if(mf)mf.checked=!!drawingState.mirror;
    const lm=document.getElementById('layoutMode');
    if(lm) lm.value = drawingState.slotAssign ? 'custom' : drawingState.projection;
  }
  function exportViewsSVG(){
    if(!objects.some(o=>o.visible)){toast('请先添加模型');return;}
    try{
      ensureLayout();
      renderViews();if(!lastRender)throw new Error('三视图尚未生成');
      const { views, sections } = buildSheetViews();
      const xml=DrawingSheet.render(drawingState,views,sections);
      downloadBlob('工程图纸-'+drawingState.sheet+'.svg',new Blob([xml],{type:'image/svg+xml;charset=utf-8'}));
      toast('工程图纸已导出');clickTone('success');
    }catch(e){toast('出图失败：'+e.message);clickTone('error');}
  }

  /* ---------- 导出 DXF ----------
     把当前三视图按图纸毫米坐标写进 DXF：轮廓、虚线、中心线、总体尺寸，
     外加图框和标题栏。CAD 里打开就是 1:1 的图，可以直接改。 */
  function collectDxfViews() {
    if (!lastRender) return null;
    const out = {};
    const markers = collectCenterMarkers();
    ['front', 'side', 'top'].forEach(key => {
      const r = lastRender.res[key], view = lastRender.viewSet[key];
      if (!r || !view) return;
      const { span, pad, cu, N } = r.db;
      const segs = viewOpts.mergeHidden ? mergeCoincident(r.segs) : r.segs;
      const uv = p => {
        const [gx, gy] = cu(p[view.hx] * (view.flipH || 1), p[view.hy] * (view.flipV || 1));
        return [span * gx / (N - 1) - pad, span * gy / (N - 1) - pad];
      };
      const lines = [], hidden = [];
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      segs.forEach(s => {
        const a = uv(s.a), b = uv(s.b);
        if (!Number.isFinite(a[0]) || !Number.isFinite(b[0])) return;
        minU = Math.min(minU, a[0], b[0]); maxU = Math.max(maxU, a[0], b[0]);
        minV = Math.min(minV, a[1], b[1]); maxV = Math.max(maxV, a[1], b[1]);
        (s.hidden ? hidden : lines).push([a[0], a[1], b[0], b[1]]);
      });
      if (!(maxU > minU)) return;
      const sx = x => x - minU, sy = y => y - minV;
      const { diaH, diaV } = diameterFlags(view);
      out[key] = {
        w: maxU - minU,
        h: maxV - minV,
        lines: lines.map(l => [sx(l[0]), sy(l[1]), sx(l[2]), sy(l[3])]),
        hidden: hidden.map(l => [sx(l[0]), sy(l[1]), sx(l[2]), sy(l[3])]),
        centers: markers.map(p => uv(p))
          .filter(c => c[0] >= minU && c[0] <= maxU && c[1] >= minV && c[1] <= maxV)
          .map(c => [sx(c[0]), sy(c[1])]),
        dimH: { value: maxU - minU, dia: diaH },
        dimV: { value: maxV - minV, dia: diaV }
      };
    });
    return out;
  }

  function exportDXF() {
    if (!objects.some(o => o.visible)) { toast('请先添加模型'); return; }
    if (typeof DXF === 'undefined') { toast('DXF 模块未加载，请重新打开程序'); return; }
    try {
      ensureLayout();
      renderViews();
      const views = collectDxfViews();
      if (!views || !Object.keys(views).length) throw new Error('三视图尚未生成');
      const triad = resolveViewSet();
      const labels = {
        front: '主视图',
        side: triad.side.name === 'right' ? '右视图' : '左视图',
        top: '俯视图'
      };
      Object.keys(labels).forEach(k => { if (views[k]) views[k].label = labels[k]; });
      const cells = currentSlotCells()
        .filter(c => c.view !== 'preview' && c.view !== 'left')
        .map(c => ({ view: c.view, row: c.row, col: c.col }));
      const text = DXF.build(Object.assign({}, drawingState, {
        cells, views, labels, dims: viewOpts.dims,
        ratio: DrawingSheet.scaleRatio(drawingState.scale)
      }));
      const name = String(drawingState.title || '三视图').replace(/[\\/:*?"<>|]/g, '_');
      downloadBlob(`${name}-${drawingState.sheet}.dxf`,
        new Blob([text], { type: 'application/dxf;charset=utf-8' }));
      toast('DXF 已导出 · ' + cells.length + ' 个视图，可在 CAD 中打开');
      clickTone('success');
    } catch (e) { toast('导出 DXF 失败：' + e.message); clickTone('error'); }
  }

  /* 回转特征轴线：只有已知轴线的形体才画中心线，避免把包围盒中心当成对称中心。 */
  const ROTATIONAL_KINDS = ['cylinder', 'frustum', 'tube', 'sphere', 'cone'];

  /* 回转体：先判出零件轴线，只有直径方向才加 ø。
     轴线朝向观察者的（球、立着的圆柱看俯视）两个方向都是直径。 */
  function diameterFlags(view) {
    const live = objects.filter(o => o.visible && o.mesh);
    const single = live.length === 1 ? live[0] : null;
    if (!single || !ROTATIONAL_KINDS.includes(single.kind)) return { diaH: false, diaV: false };
    if (single.kind === 'sphere') return { diaH: true, diaV: true };
    const bb = new THREE.Box3().setFromObject(single.mesh);
    const sz = bb.getSize(new THREE.Vector3());
    const axisName = (sz.y >= sz.x && sz.y >= sz.z) ? 1 : (sz.x >= sz.z ? 0 : 2);
    if (axisName === view.hx) return { diaH: false, diaV: true };
    if (axisName === view.hy) return { diaH: true, diaV: false };
    return { diaH: true, diaV: true };
  }
  function collectCenterMarkers() {
    const out = [];
    objects.forEach(o => {
      if (!o.visible || !o.mesh) return;
      if (!ROTATIONAL_KINDS.includes(o.kind)) return;
      const g = o.mesh.geometry;
      if (!g) return;
      if (!g.boundingBox) g.computeBoundingBox();
      if (!g.boundingBox) return;
      const c = g.boundingBox.getCenter(new THREE.Vector3());
      o.mesh.updateWorldMatrix(true, false);
      c.applyMatrix4(o.mesh.matrixWorld);
      out.push(c);
    });
    return out;
  }

  /* ---------- 性能：视图脏标记与 HLR 分级 ---------- */
  const viewPerf = {
    dirty: { front: true, side: true, top: true },
    quality: 720,          // HLR 栅格分辨率（低=快，高=细）
    autoLowQuality: true,  // 面数多时自动降精度
    lastMs: 0,
    skipped: 0
  };

  function markViewsDirty(which) {
    if (!which || which === "all") { viewPerf.dirty.front = viewPerf.dirty.side = viewPerf.dirty.top = true; return; }
    (Array.isArray(which) ? which : [which]).forEach(k => { if (k in viewPerf.dirty) viewPerf.dirty[k] = true; });
  }

  function needsRender() {
    return viewPerf.dirty.front || viewPerf.dirty.side || viewPerf.dirty.top;
  }

  /* 根据总面数选择 HLR 精度：面越多栅格越小，保住响应速度 */
  function chooseQuality(triCount) {
    const base = Number(document.getElementById("hlrQuality") && document.getElementById("hlrQuality").value) || 0;
    if (base > 0) return base;
    if (!viewPerf.autoLowQuality) return 720;
    if (triCount > 120000) return 320;
    if (triCount > 40000) return 480;
    if (triCount > 12000) return 600;
    return 720;
  }

  /* 几何指纹：几何/变换/可见集合/投影方向/精度都没变时，HLR 结果可以直接复用，
     只改「虚线/尺寸/中心线」这类显示开关就不用再算一遍。 */
  function viewsSignature(meshes, viewSet, quality) {
    const parts = [];
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i];
      const g = m.geometry;
      m.updateWorldMatrix(true, false);
      let wm = '';
      for (let k = 0; k < 16; k++) wm += (k ? ',' : '') + m.matrixWorld.elements[k].toFixed(3);
      parts.push((g.uuid || '') + ':' + (g.index ? g.index.count : 0) + ':' + wm);
    }
    ['front', 'side', 'top'].forEach(function (k) {
      const v = viewSet[k] || {};
      parts.push(k + ':' + v.axis + ':' + v.sign + ':' + (v.flipH || 1) + ':' + (v.flipV || 1));
    });
    parts.push('N:' + quality, 'n:' + meshes.length);
    return parts.join('|');
  }

  function renderViews() {
    const meshes = objects.filter(o => o.visible).map(o => o.mesh);
    const triad = resolveViewSet();
    const viewSet = { front: triad.front, side: triad.side, top: triad.top };
    const cellOrder = ['front', 'side', 'top'];
    const boxes = {};

    if (!meshes.length) {
      cellOrder.forEach(k => {
        const svg = document.querySelector(`[data-vcell="${k}"] svg`);
        if (svg) svg.innerHTML = `<text x="150" y="150" text-anchor="middle" fill="#8A857A" font-size="12">还没有物体</text>`;
      });
      lastRender = null;
      return;
    }

    const t0 = performance.now();
    // HLR.run 内部会在深度栅格上做逐像素填充，务必在调用前后同一帧内取时间
    let res = null, err = null;
    let reused = false;
    try {
      const triTotal = meshes.reduce(function (n, m) { return n + (m.geometry.index ? m.geometry.index.count / 3 : 0); }, 0);
      const quality = chooseQuality(triTotal);
      const sig = viewsSignature(meshes, viewSet, quality);
      if (lastRender && lastRender.sig === sig) {
        res = lastRender.res;
        reused = true;
      } else {
        res = HLR.run(meshes, viewSet, { N: quality, pad: 0.05 });
        viewPerf.lastN = quality;
      }
      viewPerf.sig = sig;
    } catch (e) {
      err = e;
    }
    const elapsed = reused ? 0 : (performance.now() - t0);
    if (err) {
      document.getElementById('statusMain').textContent = '三视图计算失败：' + err.message;
      console.error(err);
      return;
    }
    lastRender = { res, ms: elapsed, tris: res._tris.length, viewSet, triad, sig: viewPerf.sig, reused };

    // 收集所有可见物体上的剖面（切面三角形），供各视图填剖面线
    const cutFaces = [];
    objects.forEach(o => {
      if (!o.visible || !o._cutFaces) return;
      o._cutFaces.forEach(f => cutFaces.push(f));
    });
    const centerMarkers = collectCenterMarkers();

    cellOrder.forEach(k => {
      const svg = document.querySelector(`[data-vcell="${k}"] svg`);
      if (!svg) return;
      svg.innerHTML = '';
      const out = res[k];
      if (!out) return;
      const segs = viewOpts.mergeHidden
        ? mergeCoincident(out.segs)
        : out.segs;
      boxes[k] = paintCell(svg, segs, out.db, viewSet[k], k, cutFaces, centerMarkers);
    });

    renderSolidPreview();
    document.getElementById('statusMain').textContent =
      `三视图已更新 · ${lastRender.tris} 面 · ` + (lastRender.reused ? '几何未变，复用上一轮投影' : msText(lastRender.ms));
    requestAnimationFrame(() => drawAuxGuides(boxes));
    viewPerf.dirty.front = viewPerf.dirty.side = viewPerf.dirty.top = false;
  }

  /* 可见线优先：隐藏段若被可见线覆盖则丢弃 */
  function mergeCoincident(segs) {
    const vis = [];
    segs.forEach(s => { if (!s.hidden) vis.push(s); });
    if (!vis.length) return segs.filter(s => !s.hidden);

    const cellSize = 0.35;
    const buckets = new Map();
    const bucketKey = (x, y, z) => `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)},${Math.floor(z / cellSize)}`;
    vis.forEach(s => {
      const min = [0,1,2].map(i => Math.floor(Math.min(s.a[i], s.b[i]) / cellSize));
      const max = [0,1,2].map(i => Math.floor(Math.max(s.a[i], s.b[i]) / cellSize));
      const steps = Math.max(max[0]-min[0], max[1]-min[1], max[2]-min[2], 1);
      for(let j=0;j<=steps;j++){
        const t=j/steps, x=s.a[0]+(s.b[0]-s.a[0])*t, y=s.a[1]+(s.b[1]-s.a[1])*t, z=s.a[2]+(s.b[2]-s.a[2])*t;
        const k=bucketKey(x,y,z); if(!buckets.has(k))buckets.set(k,[]); buckets.get(k).push(s);
      }
    });
    const near = (p, tol) => {
      const bx=Math.floor(p[0]/cellSize),by=Math.floor(p[1]/cellSize),bz=Math.floor(p[2]/cellSize),seen=new Set();
      for(let x=bx-1;x<=bx+1;x++)for(let y=by-1;y<=by+1;y++)for(let z=bz-1;z<=bz+1;z++){
        for(const s of buckets.get(`${x},${y},${z}`)||[]){
          if(seen.has(s))continue;seen.add(s);
          const ab=[s.b[0]-s.a[0],s.b[1]-s.a[1],s.b[2]-s.a[2]],ap=[p[0]-s.a[0],p[1]-s.a[1],p[2]-s.a[2]];
          const L2=ab[0]**2+ab[1]**2+ab[2]**2;if(L2<1e-12)continue;
          const t=Math.max(0,Math.min(1,(ap[0]*ab[0]+ap[1]*ab[1]+ap[2]*ab[2])/L2));
          const d=Math.hypot(p[0]-(s.a[0]+ab[0]*t),p[1]-(s.a[1]+ab[1]*t),p[2]-(s.a[2]+ab[2]*t));
          if(d<tol)return true;
        }
      }
      return false;
    };

    const out = [];
    segs.forEach(s => {
      if (!s.hidden) { out.push(s); return; }
      let cover = 0;
      const N = 5;
      for (let i = 0; i <= N; i++) {
        const t = i / N;
        const p = [
          s.a[0] + (s.b[0] - s.a[0]) * t,
          s.a[1] + (s.b[1] - s.a[1]) * t,
          s.a[2] + (s.b[2] - s.a[2]) * t
        ];
        if (near(p, 0.35)) cover++;
      }
      if (cover <= 1) out.push(s);
    });
    return out;
  }

  function paintCell(svg, segs, db, view, key, cutFaces, centerMarkers) {
    const VB = 300;
    const { span, u0, v0, pad, cu } = db;
    svg.setAttribute('viewBox', `0 0 ${VB} ${VB}`);

    /* 绘图区：开了尺寸就把图形收进 252×252，四周留给尺寸线和数字。
       GB/T 4458.4 要求尺寸尽量注在视图轮廓之外，原来贴着视图边缘画，
       竖排尺寸的数字会被 viewBox 裁掉。 */
    const plot = viewOpts.dims
      ? { x: 10, y: 10, size: 252 }
      : { x: 4, y: 4, size: 292 };

    // 世界投影坐标 → SVG 像素
    const toPx = (p) => {
      const [gx, gy] = cu(
        p[view.hx] * (view.flipH || 1),
        p[view.hy] * (view.flipV || 1)
      );
      return [
        plot.x + (gx / (db.N - 1)) * plot.size,
        plot.y + plot.size - (gy / (db.N - 1)) * plot.size
      ];
    };

    /* ---------- 剖面线填充 ----------
       工程制图规定：剖切面切到的实体截面必须画 45° 剖面线。
       只有「正对观察者」的切面才填（法线与视线平行）；
       侧对着的切面在视图里退化成一条线，不填。
    */
    let hatchSvg = '';
    if (cutFaces && cutFaces.length) {
      const ax = view.axis;
      const faces = cutFaces.filter(f => Math.abs(f.normal[ax]) > 0.99);
      if (faces.length) {
        let d = '';
        let spacingMM = 3;
        faces.forEach(f => {
          if (f.spacing) spacingMM = f.spacing;
          const pos = f.tri.positions, idx = f.tri.indices;
          for (let t = 0; t < idx.length; t += 3) {
            const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
            const p0 = toPx([pos[a], pos[a + 1], pos[a + 2]]);
            const p1 = toPx([pos[b], pos[b + 1], pos[b + 2]]);
            const p2 = toPx([pos[c], pos[c + 1], pos[c + 2]]);
            d += `M${p0[0].toFixed(2)},${p0[1].toFixed(2)}` +
                 `L${p1[0].toFixed(2)},${p1[1].toFixed(2)}` +
                 `L${p2[0].toFixed(2)},${p2[1].toFixed(2)}Z`;
          }
        });
        if (d) {
          const pxPerMM = plot.size / span;
          const sp = Math.max(2, spacingMM * pxPerMM);
          const idp = 'hp' + key, idc = 'hc' + key;
          hatchSvg =
            `<defs>` +
            `<pattern id="${idp}" width="${sp.toFixed(2)}" height="${sp.toFixed(2)}" ` +
            `patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
            `<line x1="0" y1="0" x2="0" y2="${sp.toFixed(2)}" stroke="#1A1917" ` +
            `stroke-width="${Math.max(0.45, sp * 0.10).toFixed(2)}"/></pattern>` +
            `<clipPath id="${idc}"><path d="${d}"/></clipPath>` +
            `</defs>` +
            `<rect x="0" y="0" width="${VB}" height="${VB}" fill="url(#${idp})" clip-path="url(#${idc})"/>`;
        }
      }
    }

    let vis = '', hid = '';
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const pxLines = [];

    segs.forEach(s => {
      const [x1, y1] = toPx(s.a);
      const [x2, y2] = toPx(s.b);
      if (Math.hypot(x2 - x1, y2 - y1) < 0.30) return;
      const d = `M${x1.toFixed(2)},${y1.toFixed(2)} L${x2.toFixed(2)},${y2.toFixed(2)}`;
      if (s.hidden) hid += `<path d="${d}"/>`;
      else {
        vis += `<path d="${d}"/>`;
        pxLines.push([x1, y1, x2, y2]);
        minX = Math.min(minX, x1, x2); maxX = Math.max(maxX, x1, x2);
        minY = Math.min(minY, y1, y2); maxY = Math.max(maxY, y1, y2);
      }
    });

    // 先铺剖面线（在底层），再画轮廓线，符合制图的图层顺序
    let html = hatchSvg + `<g fill="none" stroke="#1A1917" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${vis}</g>`;
    if (viewOpts.dashed && hid) {
      html += `<g fill="none" stroke="#8A857A" stroke-width="1.05" stroke-dasharray="5 3.5" stroke-linecap="round">${hid}</g>`;
    }

    // 中心线：细点画线，仅在已知回转特征轴线处绘制，不用包围盒中心冒充。
    if (viewOpts.centerlines && centerMarkers && centerMarkers.length) {
      let cl = '';
      centerMarkers.forEach(p => {
        const [px, py] = toPx([p.x, p.y, p.z]);
        if (!Number.isFinite(px) || !Number.isFinite(py)) return;
        if (px < -10 || px > VB + 10 || py < -10 || py > VB + 10) return;
        cl += `<path d="M${(px - 9).toFixed(2)},${py.toFixed(2)}H${(px + 9).toFixed(2)} M${px.toFixed(2)},${(py - 9).toFixed(2)}V${(py + 9).toFixed(2)}"/>`;
      });
      if (cl) html += `<g fill="none" stroke="#7A7568" stroke-width="0.55" stroke-dasharray="4 1.4 0.7 1.4" data-centerlines="1">${cl}</g>`;
    }

    /* ---------- 尺寸标注（GB/T 4458.4） ----------
       只写数值，不写「长 / 高 / 宽」；
       尺寸线两端实心箭头，尺寸界线离开轮廓并超出尺寸线 2 单位；
       单个回转体在直径方向补 ø。 */
    if (viewOpts.dims && maxX > minX) {
      const worldW = span * (maxX - minX) / plot.size;
      const worldH = span * (maxY - minY) / plot.size;
      const dimCol = '#1A1917';
      const ARROW = 4.4;

      // 箭头：tip 落在尺寸线端点，底边垂直于尺寸线
      const arrowHead = (x, y, dx, dy) => {
        const nx = -dy, ny = dx;
        return `<path d="M${x.toFixed(2)},${y.toFixed(2)}`
          + ` L${(x - dx * ARROW + nx * 1.5).toFixed(2)},${(y - dy * ARROW + ny * 1.5).toFixed(2)}`
          + ` L${(x - dx * ARROW - nx * 1.5).toFixed(2)},${(y - dy * ARROW - ny * 1.5).toFixed(2)} Z"/>`;
      };
      const textOf = (w, isDia) => (isDia ? 'ø' : '') + fmt(round(Math.abs(w), 1));

      /* 回转体：只有直径方向才加 ø */
      const { diaH, diaV } = diameterFlags(view);

      const dimY = plot.y + plot.size + 20;      // 横向尺寸线：视图下方
      const dimX = plot.x + plot.size + 16;      // 竖向尺寸线：视图右侧

      if (window.DimEngine) {
        /* 统一走标注引擎：视图坐标即纸面像素，flipY 关掉，字号/箭头按视图比例放大 */
        const dims = [
          DimEngine.createDim('linear', {
            x1: minX, y1: maxY, x2: maxX, y2: maxY, orient: 'horizontal',
            offset: dimY - maxY, text: textOf(worldW, diaH)
          }),
          DimEngine.createDim('linear', {
            x1: maxX, y1: minY, x2: maxX, y2: maxY, orient: 'vertical',
            offset: dimX - maxX, text: textOf(worldH, diaV)
          })
        ];
        /* 可见整圆补 ø 引线：与 DXF 导出同一套圆判定；按直径去重、最多 3 个，
           已由总体尺寸标过的直径不重复标。 */
        try {
          if (typeof DXF !== 'undefined' && DXF.circlesIn && pxLines.length) {
            const pxPerMM = plot.size / span;
            const skip = [];
            if (diaH) skip.push(worldW);
            if (diaV) skip.push(worldH);
            dims.push.apply(dims, DimEngine.holeLeaders(pxLines, {
              detect: lines => DXF.circlesIn(lines, { tol: 0.02 }),
              minR: 6,
              limit: Math.min(maxX - minX, maxY - minY) * 0.45,
              maxCount: 3,
              toWorld: px => px / pxPerMM,
              skip, lead: 24
            }));
          }
        } catch (e) { /* 圆识别失败不影响总体尺寸 */ }

        html += DimEngine.toSvg(dims, {
          scale: 1, flipY: false, yDown: true, ox: 0, oy: 0,
          textHeight: 10, lineWidth: 0.6, color: dimCol,
          arrowLength: ARROW, arrowWidth: 3, textGap: 1, overshoot: 2,
          fontFamily: 'Segoe UI,sans-serif'
        });
      } else {
      html += `<g data-dim="h" stroke="${dimCol}" stroke-width=".6" fill="${dimCol}">`
        + `<path d="M${minX.toFixed(2)},${(maxY + 3).toFixed(2)} L${minX.toFixed(2)},${(dimY + 4).toFixed(2)}"/>`
        + `<path d="M${maxX.toFixed(2)},${(maxY + 3).toFixed(2)} L${maxX.toFixed(2)},${(dimY + 4).toFixed(2)}"/>`
        + `<path d="M${minX.toFixed(2)},${dimY} L${maxX.toFixed(2)},${dimY}" fill="none"/>`
        + arrowHead(minX, dimY, -1, 0) + arrowHead(maxX, dimY, 1, 0)
        + `</g>`
        + `<text x="${((minX + maxX) / 2).toFixed(2)}" y="${(dimY - 4).toFixed(2)}" text-anchor="middle"`
        + ` font-size="10" fill="${dimCol}" font-family="JetBrains Mono,Cascadia Mono,Consolas,monospace">${textOf(worldW, diaH)}</text>`;

      html += `<g data-dim="v" stroke="${dimCol}" stroke-width=".6" fill="${dimCol}">`
        + `<path d="M${(maxX + 3).toFixed(2)},${minY.toFixed(2)} L${(dimX + 4).toFixed(2)},${minY.toFixed(2)}"/>`
        + `<path d="M${(maxX + 3).toFixed(2)},${maxY.toFixed(2)} L${(dimX + 4).toFixed(2)},${maxY.toFixed(2)}"/>`
        + `<path d="M${dimX},${minY.toFixed(2)} L${dimX},${maxY.toFixed(2)}" fill="none"/>`
        + arrowHead(dimX, minY, 0, -1) + arrowHead(dimX, maxY, 0, 1)
        + `</g>`
        + `<text x="${(dimX - 4).toFixed(2)}" y="${((minY + maxY) / 2).toFixed(2)}" text-anchor="middle"`
        + ` transform="rotate(-90 ${(dimX - 4).toFixed(2)} ${((minY + maxY) / 2).toFixed(2)})"`
        + ` font-size="10" fill="${dimCol}" font-family="JetBrains Mono,Cascadia Mono,Consolas,monospace">${textOf(worldH, diaV)}</text>`;
      }
    }

    /* ---------- 剖切符号 A—A ----------
       剖切平面在哪个视图里退化成线，就画在哪个视图：
       ⊥X、⊥Y 画在主视图，⊥Z 画在侧视图。 */
    if (viewOpts.sectionMarks) {
      const secs = [];
      objects.forEach(o => { if (o.visible && o.sectionMeta) secs.push(o.sectionMeta); });
      let letter = 65;
      secs.forEach(meta => {
        if (letter > 90) return;
        const label = String.fromCharCode(letter++);
        const axisIdx = meta.axis === 'y' ? 1 : meta.axis === 'z' ? 2 : 0;
        if (key !== (axisIdx === 2 ? 'side' : 'front')) return;
        const off = Number(meta.offset) || 0;
        const vertical = axisIdx === view.hx;
        const sign = meta.keep === 'negative' ? -1 : 1;
        const col = '#B4472A';
        let g = '';
        if (vertical) {
          const s = view.flipH || 1;
          const gx = ((off * s - u0 + pad) / span) * (db.N - 1);
          const px = plot.x + (gx / (db.N - 1)) * plot.size;
          if (!Number.isFinite(px)) return;
          const y0 = plot.y, y1 = plot.y + plot.size, d = sign * s;
          g += `<path d="M${px.toFixed(2)},${y0} V${(y0 + 13).toFixed(2)} M${px.toFixed(2)},${(y1 - 13).toFixed(2)} V${y1}"/>`;
          g += `<path d="M${px.toFixed(2)},${(y0 + 13).toFixed(2)} l${(d * 9).toFixed(2)} 4.5" fill="none"/>`;
          g += `<path d="M${px.toFixed(2)},${(y1 - 13).toFixed(2)} l${(d * 9).toFixed(2)} -4.5" fill="none"/>`;
          g += `<text x="${(px + d * 11).toFixed(2)}" y="${(y0 + 18).toFixed(2)}" text-anchor="middle" font-size="9" stroke="none" fill="${col}" font-family="JetBrains Mono,Cascadia Mono,Consolas,monospace">${label}</text>`;
          g += `<text x="${(px + d * 11).toFixed(2)}" y="${(y1 - 6).toFixed(2)}" text-anchor="middle" font-size="9" stroke="none" fill="${col}" font-family="JetBrains Mono,Cascadia Mono,Consolas,monospace">${label}</text>`;
        } else {
          const s = view.flipV || 1;
          const gy = ((off * s - v0 + pad) / span) * (db.N - 1);
          const py = plot.y + plot.size - (gy / (db.N - 1)) * plot.size;
          if (!Number.isFinite(py)) return;
          const x0 = plot.x, x1 = plot.x + plot.size, d = -sign * s;
          g += `<path d="M${x0},${py.toFixed(2)} H${(x0 + 13).toFixed(2)} M${(x1 - 13).toFixed(2)},${py.toFixed(2)} H${x1}"/>`;
          g += `<path d="M${(x0 + 13).toFixed(2)},${py.toFixed(2)} l4.5 ${(d * 9).toFixed(2)}" fill="none"/>`;
          g += `<path d="M${(x1 - 13).toFixed(2)},${py.toFixed(2)} l-4.5 ${(d * 9).toFixed(2)}" fill="none"/>`;
          g += `<text x="${(x0 + 17).toFixed(2)}" y="${(py + d * 9 + 3).toFixed(2)}" font-size="9" stroke="none" fill="${col}" font-family="JetBrains Mono,Cascadia Mono,Consolas,monospace">${label}</text>`;
          g += `<text x="${(x1 - 6).toFixed(2)}" y="${(py + d * 9 + 3).toFixed(2)}" text-anchor="end" font-size="9" stroke="none" fill="${col}" font-family="JetBrains Mono,Cascadia Mono,Consolas,monospace">${label}</text>`;
        }
        html += `<g data-section="${label}" stroke="${col}" stroke-width="2.2" fill="none" stroke-linecap="round">${g}</g>`;
      });
    }

    svg.innerHTML = html;
    return { minX, maxX, minY, maxY };
  }

  /* 轴测取景。透视相机看向包围球球心。
     球与视锥相切的距离是 R / sin(半角)。原先用未归一化的 (0.62, 0.5, 0.7)×3.1R，
     实际只有约 3.29R，30° 垂直视场要约 3.86R 才贴边，近端底边会被视口裁掉。 */
  function frameIsoCamera(cam, sphere, w, h) {
    const dir = new THREE.Vector3(0.62, 0.5, 0.7).normalize();
    const aspect = Math.max(0.25, w / Math.max(1, h));
    const vHalf = (cam.fov * Math.PI / 180) / 2;
    const hHalf = Math.atan(Math.tan(vHalf) * aspect);
    const limit = Math.min(vHalf, hHalf);
    const radius = Math.max(1, sphere.radius);
    const dist = (radius / Math.sin(limit)) * 1.16;
    cam.aspect = aspect;
    cam.near = Math.max(0.05, dist - radius * 4);
    cam.far = dist + radius * 8;
    cam.position.copy(sphere.center).addScaledVector(dir, dist);
    cam.lookAt(sphere.center);
    cam.updateProjectionMatrix();
  }

  /* ---------- 立体对照 ---------- */
  let prevRenderer = null;
  function renderSolidPreview() {
    const cell = document.getElementById('previewCell');
    if (!cell) return;
    cell.querySelectorAll('canvas, .ph').forEach(el => el.remove());
    if (!viewOpts.solid3d) {
      const ph = document.createElement('div');
      ph.className = 'ph';
      ph.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;font-size:var(--fs-aux);color:var(--ink-3)';
      ph.textContent = '立体对照已关闭';
      cell.appendChild(ph);
      return;
    }
    const live = objects.filter(o => o.visible);
    if (!live.length) return;

    const cv = document.createElement('canvas');
    cv.style.cssText = 'position:absolute;top:0;left:0;display:block';
    cell.appendChild(cv);
    const w = Math.max(80, cell.clientWidth), h = Math.max(80, cell.clientHeight);

    const r = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: false, preserveDrawingBuffer: true });
    // 与浅色同一套清晰度：固定 2x 像素比，避免暗色主题下发糊
    r.setPixelRatio(2);
    r.setSize(w, h, true);
    r.setClearColor(0xfaf8f3, 1);
    if (r.outputColorSpace !== undefined) r.outputColorSpace = THREE.SRGBColorSpace;

    const sc = new THREE.Scene();
    sc.add(new THREE.HemisphereLight(0xffffff, 0xe8ebe4, 1.55));
    const dl = new THREE.DirectionalLight(0xffffff, 2.05); dl.position.set(1, 2, 1.4); sc.add(dl);
    const dl2 = new THREE.DirectionalLight(0xffffff, .75); dl2.position.set(-1, .6, -1); sc.add(dl2);
    const dl3 = new THREE.DirectionalLight(0xffffff, .35); dl3.position.set(0.2, -1, 0.4); sc.add(dl3);

    const grp = new THREE.Group();
    live.forEach(o => {
      const geo = o.mesh.geometry.clone();
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
        color: 0xfbfcfa, roughness: .72, metalness: 0.02, flatShading: false
      }));
      m.applyMatrix4(o.mesh.matrixWorld);
      grp.add(m);
      // 清晰轮廓线（不改零件固有色）
      try {
        const edges = new THREE.EdgesGeometry(geo, 20);
        const line = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x2a2a28, transparent: true, opacity: 0.55 }));
        line.applyMatrix4(o.mesh.matrixWorld);
        grp.add(line);
      } catch (e) {}
    });
    sc.add(grp);

    const bb = new THREE.Box3().setFromObject(grp);
    const sp = bb.getBoundingSphere(new THREE.Sphere());
    const c = new THREE.PerspectiveCamera(30, w / h, 1, 8000);
    frameIsoCamera(c, sp, w, h);
    r.render(sc, c);

    if (prevRenderer && prevRenderer !== r) { try { prevRenderer.dispose(); } catch (e) {} }
    prevRenderer = r;
  }

  /* ---------- 投影辅助线 ---------- */
  function drawAuxGuides(boxes) {
    const host = document.getElementById('viewsWrapHost');
    if (!host) return;
    let svg = host.querySelector('.auxOverlay');
    if (!svg) {
      svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'auxOverlay');
      svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
      host.appendChild(svg);
    }
    svg.innerHTML = '';
    if (!viewOpts.aux) return;

    const hr = host.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${hr.width} ${hr.height}`);

    const toLocal = (k, x, y) => {
      const el = host.querySelector(`[data-vcell="${k}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [r.left - hr.left + (x / 300) * r.width, r.top - hr.top + (y / 300) * r.height];
    };

    const cells = currentSlotCells();
    const cellOf = n => cells.find(c => c.view === n) || { row: 0, col: 0 };
    const cf = cellOf('front'), ct = cellOf('top'), cs = cellOf('side');
    const topBelow = ct.row > cf.row;
    const sideRight = cs.col > cf.col;

    let h = `<g stroke="#C9C4B8" stroke-width=".8" stroke-dasharray="4 4" opacity=".9">`;
    if (boxes.front && boxes.top) {
      const fy = topBelow ? 300 : 0;
      const ty = topBelow ? 0 : 300;
      [boxes.front.minX, boxes.front.maxX].forEach(x => {
        const a = toLocal('front', x, fy), b = toLocal('top', x, ty);
        if (a && b) h += `<path d="M${a[0]},${a[1] + 5} L${b[0]},${b[1] - 5}"/>`;
      });
    }
    if (boxes.front && boxes.side) {
      const fx = sideRight ? 300 : 0;
      const sx = sideRight ? 0 : 300;
      [boxes.front.minY, boxes.front.maxY].forEach(y => {
        const a = toLocal('front', fx, y), b = toLocal('side', sx, y);
        if (a && b) h += `<path d="M${a[0] + 5},${a[1]} L${b[0] - 5},${b[1]}"/>`;
      });
    }
    h += `</g>`;

    if (boxes.front && boxes.top) {
      const fy = topBelow ? 300 : 0, ty = topBelow ? 0 : 300;
      const a = toLocal('front', (boxes.front.minX + boxes.front.maxX) / 2, fy);
      const b = toLocal('top', (boxes.front.minX + boxes.front.maxX) / 2, ty);
      // 标签压进主视图格内：落在两格分隔线上会被两个 SVG 各裁掉一半
      if (a && b) h += `<text x="${a[0] + 8}" y="${a[1] - 7}" font-size="11.5" fill="#3F3A32" font-weight="500" font-family="JetBrains Mono,Cascadia Mono,Consolas,monospace">长对正</text>`;
    }
    if (boxes.front && boxes.side) {
      const fx = sideRight ? 300 : 0, sx = sideRight ? 0 : 300;
      const a = toLocal('front', fx, (boxes.front.minY + boxes.front.maxY) / 2);
      const b = toLocal('side', sx, (boxes.front.minY + boxes.front.maxY) / 2);
      if (a && b) h += `<text x="${a[0] - 36}" y="${a[1] - 7}" font-size="11.5" fill="#3F3A32" font-weight="500" font-family="JetBrains Mono,Cascadia Mono,Consolas,monospace">高平齐</text>`;
    }
    svg.innerHTML = h;
  }

  /* ============================================================
     9. 模式切换
     ============================================================ */
  let mode = 'model';
  let tool = 'select';

  document.getElementById('tabs').onclick = e => {
    const b = e.target.closest('button');
    if (b) setMode(b.dataset.tab);
  };

  function setMode(m) {
    mode = m;
    const ti = document.getElementById('tbInline');
    if (ti) ti.style.display = 'none';
    if (typeof closeUiPopovers === 'function') closeUiPopovers();
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === m));
    document.querySelector('.app')?.classList.toggle('from-mode', m === 'from');

    const isModel = m === 'model';
    document.getElementById('barModel').style.display = isModel ? 'flex' : 'none';
    document.getElementById('barViews').style.display = m === 'views' ? 'flex' : 'none';
    document.getElementById('barFrom').style.display = m === 'from' ? 'flex' : 'none';
    const opsBar = document.getElementById('barSketchOps');
    if (opsBar) opsBar.style.display = 'none';
    document.getElementById('hintModel').style.display = isModel ? 'block' : 'none';
    const importHint = document.getElementById('importHint');
    if (importHint) importHint.style.display = isModel ? 'block' : 'none';
    document.getElementById('chipsModel').style.display = isModel ? 'flex' : 'none';

    const stageEl = document.getElementById('stage');
    const statusEl = document.querySelector('.statusbar');
    stageEl.style.display = isModel ? 'block' : 'none';
    statusEl.style.display = 'flex';

    ensureLayout();
    applyWorkspaceChrome();
    if (typeof placeSolverEcho === 'function') placeSolverEcho();
    document.getElementById('viewsWrapHost').style.display = m === 'views' ? 'flex' : 'none';
    document.getElementById('fromWrapHost').style.display = m === 'from' ? 'flex' : 'none';

    if (m === 'views') requestAnimationFrame(() => requestAnimationFrame(()=>{applyDrawingLayout();renderViews();}));
    if (m === 'from') {
      initSketch();
      requestAnimationFrame(() => { if (typeof resize === 'function') resize(); });
    }
    if (isModel) {
      resize(); applyCam();
      // 回到建模时把状态栏切回模型信息，不要停留在「三视图已更新」
      const sm = document.getElementById('statusMain');
      if (sm) sm.textContent = objects.length ? `就绪 · ${objects.length} 物体` : '空模型 · 从形体库添加';
    } else if (m === 'from') {
      const sm = document.getElementById('statusMain');
      if (sm) sm.textContent = '草图';
      if (typeof resize === 'function') requestAnimationFrame(() => resize());
    } else if (typeof resize === 'function') {
      requestAnimationFrame(() => resize());
    }
  }

  /* ============================================================
     10. 布局
     ============================================================ */
  let layoutReady = false;
  function ensureLayout() {
    if (layoutReady) return;
    const left = document.querySelector('.left');

    const vw = document.createElement('div');
    vw.className = 'viewsWrap';
    vw.id = 'viewsWrapHost';
    vw.style.display = 'none';
    vw.innerHTML = `
      <div class="vgrid">
        <div class="vcell" data-vcell="front"><div class="vcap">主视图 · 从前向后</div><svg></svg></div>
        <div class="vcell" data-vcell="side"><div class="vcap">侧视图</div><svg></svg></div>
        <div class="vcell" data-vcell="top"><div class="vcap">俯视图 · 从上向下</div><svg></svg></div>
        <div class="vcell" id="previewCell"><div class="vcap">立体对照 · 轴测</div></div>
      </div>
      <div id="sheetHost"></div>`;

    const fw = document.createElement('div');
    fw.className = 'fromWrap';
    fw.id = 'fromWrapHost';
    fw.style.display = 'none';
    fw.innerHTML = `
      <div class="sketch-narrow-bar" id="sketchNarrowBar">
        <div class="sketch-view-switch" role="tablist" aria-label="草图视图">
          <button type="button" role="tab" data-sketch-view="front" class="on" aria-selected="true">主视图<span class="ink-dot" hidden></span></button>
          <button type="button" role="tab" data-sketch-view="left" aria-selected="false">左视图<span class="ink-dot" hidden></span></button>
          <button type="button" role="tab" data-sketch-view="top" aria-selected="false">俯视图<span class="ink-dot" hidden></span></button>
        </div>
        <button type="button" class="btn" id="sketchPreviewToggle" aria-pressed="false">三维预览</button>
      </div>
      <div class="drawcol">
        <div class="dbox is-active is-shown" data-dbox="front">
          <div class="cap">主视图 · 从前向后</div><div class="clr" data-clr="front">清除</div><svg></svg>
        </div>
        <div class="dbox" data-dbox="left">
          <div class="cap">左视图 · 从左向右</div><div class="clr" data-clr="left">清除</div><svg></svg>
        </div>
        <div class="dbox" data-dbox="top">
          <div class="cap">俯视图 · 从上向下</div><div class="clr" data-clr="top">清除</div><svg></svg>
        </div>
      </div>
      <div class="prevWrap" id="prevWrap"></div>`;

    left.appendChild(vw);
    left.appendChild(fw);
    const sb = left.querySelector('.statusbar');
    if (sb) left.appendChild(sb);
    layoutReady = true;

    const sec = document.createElement('section');
    sec.className = 'sec';
    sec.id = 'secViewOpts';
    sec.innerHTML = `<h4><span class="n">★</span>视图显示</h4>
      <label class="check"><input type="checkbox" id="optDashed" checked>虚线（被遮挡的内腔棱线）</label>
      <label class="check"><input type="checkbox" id="optAux" checked>投影辅助（长对正 / 高平齐）</label>
      <label class="check"><input type="checkbox" id="optSolid" checked>立体对照</label>
      <label class="check"><input type="checkbox" id="optDims" checked>尺寸</label>
      <label class="check"><input type="checkbox" id="optMerge" checked>实线优先（重合处不画虚线）</label>
      <label class="check"><input type="checkbox" id="optSectionMarks" checked>剖切符号 A—A</label>
      <label class="check"><input type="checkbox" id="optCenterlines" checked>中心线（回转特征轴线）</label>`;
    const scrollHost = document.getElementById('rightScroll') || document.getElementById('rightPanel');
    const sheet = document.getElementById('secSheet');
    if (sheet && sheet.parentNode === scrollHost) scrollHost.insertBefore(sec, sheet);
    else scrollHost.insertBefore(sec, scrollHost.firstChild);
    sec.style.display = (mode === 'views') ? 'block' : 'none';

    document.getElementById('optDashed').onchange = e => { viewOpts.dashed = e.target.checked; renderViews(); };
    document.getElementById('optAux').onchange = e => { viewOpts.aux = e.target.checked; renderViews(); };
    document.getElementById('optSolid').onchange = e => { viewOpts.solid3d = e.target.checked; renderViews(); };
    document.getElementById('optDims').onchange = e => { viewOpts.dims = e.target.checked; renderViews(); };
    document.getElementById('optMerge').onchange = e => { viewOpts.mergeHidden = e.target.checked; renderViews(); };
    document.getElementById('optSectionMarks').onchange=e=>{viewOpts.sectionMarks=e.target.checked;renderViews();};
    document.getElementById('optCenterlines').onchange=e=>{viewOpts.centerlines=e.target.checked;renderViews();};
    buildSlotAssignUI();
    syncLayoutControls();
    bindDrawingToolbar();
    applyDrawingLayout();
    if (window.Icons && typeof window.Icons.inject === 'function') window.Icons.inject();
  }

  /* ============================================================
     11. 由视图建形  （支持带孔视图）
     ------------------------------------------------------------
     每个视图是一组闭合轮廓 loops[]。轮廓之间按偶奇规则嵌套：
       最外层 = 实体区域
       它里面的 = 孔
       孔里面的 = 又变回实体
     这正好对应工程图的画法：外轮廓 + 内部孔的闭合线框。

     拉伸时用 CrossSection 的 EvenOdd 填充规则，一次把
     「带孔的端面」生成出来，再 extrude 成带孔实体。
     三向拉伸求交后，通过孔轴线的方向就自然被打通。

     建完会做一次反向验证：把结果重新投影成三视图，
     和用户画的轮廓叠加比对，差异处标红。
     ============================================================ */

  // 每个视图：loops 数组，每个 loop 是 [[x,y],...]（SVG 坐标 0..100）
  const sketch = { front: [], left: [], top: [] };
  const parametric = ParametricSketch.createModel();
  let drawing = { key: null, pts: [] };
  let activeSketchLoopId = null, activeSketchVertexId = null, activeSketchEdgeRef = null, constraintsVisible = true;
  let drawingTool='polyline', dragVertex=null, dragSnapshot=null;
  let circleMode = 'center';
  let sketchHover = null, sketchAim = null, sketchLen = null;
  let sketchViewFocus = 'front', sketchPreviewOpen = false;
  let sketchClickStamp = { t: 0, x: 0, y: 0, added: false };
  let sketchRedrawRaf = 0, sketchPreviewKey = null, sketchKeysBound = false;
  const sketchHistory = [];
  const sketchFuture = [];
  const SKETCH_HISTORY_MAX = 40;
  function isFromModeActive() {
    const bar = document.getElementById('barFrom');
    return !!(bar && bar.style.display !== 'none');
  }
  function syncSketchUndoRedoBtns() {
    const u = document.getElementById('sketchUndoBtn');
    if (u) u.disabled = sketchHistory.length === 0;
  }
  function cloneSketchState() {
    return {
      sketch: { front: sketch.front.map(l => l.map(p => p.slice())), left: sketch.left.map(l => l.map(p => p.slice())), top: sketch.top.map(l => l.map(p => p.slice())) },
      parametric: JSON.parse(JSON.stringify({ views: parametric.views, constraints: parametric.constraints, dimensions: parametric.dimensions, dependency: parametric.dependency, schemaVersion: parametric.schemaVersion, revision: parametric.revision })),
      drawing: { key: drawing.key, pts: (drawing.pts || []).map(p => p.slice()), arc: (drawing.arc || []).map(p => p.slice()), pending: !!drawing.pending, chained: !!drawing.chained },
      activeSketchLoopId, activeSketchVertexId, activeSketchEdgeRef: activeSketchEdgeRef ? Object.assign({}, activeSketchEdgeRef) : null
    };
  }
  function pushSketchHistory() {
    try {
      sketchHistory.push(cloneSketchState());
      if (sketchHistory.length > SKETCH_HISTORY_MAX) sketchHistory.shift();
      sketchFuture.length = 0;
      syncSketchUndoRedoBtns();
    } catch (e) { console.warn('sketch history push failed', e); }
  }
  function restoreSketchState(snap) {
    sketch.front = snap.sketch.front; sketch.left = snap.sketch.left; sketch.top = snap.sketch.top;
    parametric.views = snap.parametric.views || { front: [], left: [], top: [] };
    parametric.constraints = snap.parametric.constraints || [];
    parametric.dimensions = snap.parametric.dimensions || [];
    parametric.dependency = snap.parametric.dependency || { edges: [] };
    parametric.schemaVersion = snap.parametric.schemaVersion || 1;
    parametric.revision = snap.parametric.revision || 0;
    drawing = snap.drawing || { key: null, pts: [] };
    clearSketchLen();
    sketchHover = null;
    activeSketchLoopId = snap.activeSketchLoopId || null;
    activeSketchVertexId = snap.activeSketchVertexId || null;
    activeSketchEdgeRef = snap.activeSketchEdgeRef || null;
    ['front', 'left', 'top'].forEach(k => {
      const svg = document.querySelector('[data-dbox="' + k + '"] svg');
      if (svg) redrawSketch(svg, k);
    });
    updateSketchHint(); updateSolverStatus();
    syncSketchUndoRedoBtns();
  }
  function undoSketchStep() {
    if (!sketchHistory.length) {
      toast('没有可撤回的草图步骤');
      return false;
    }
    sketchFuture.push(cloneSketchState());
    if (sketchFuture.length > SKETCH_HISTORY_MAX) sketchFuture.shift();
    const snap = sketchHistory.pop();
    restoreSketchState(snap);
    toast('已撤回草图步骤');
    return true;
  }
  function redoSketchStep() {
    if (!sketchFuture.length) {
      toast('没有可重做的草图步骤');
      return false;
    }
    sketchHistory.push(cloneSketchState());
    if (sketchHistory.length > SKETCH_HISTORY_MAX) sketchHistory.shift();
    const snap = sketchFuture.pop();
    restoreSketchState(snap);
    toast('已重做草图步骤');
    return true;
  }
  window.__dsUndoSketch = undoSketchStep;
  window.__dsRedoSketch = redoSketchStep;
  window.__dsSketchHistory = sketchHistory;
  window.__dsSketchFuture = sketchFuture;
  window.__dsIsFromMode = isFromModeActive;

  const VIEW_LABEL = { front: '主视图', left: '左视图', top: '俯视图' };
  let incrementalMetrics = { lastDirtyMs:0, lastFullMs:0, dirtyLoops:0, totalLoops:0 };
  /* 比例尺锁定：三视图必须共用同一比例才不会错位，但若每次重建都按当前包围盒
     重算，任何视图的微小改动都会缩放所有视图，增量缓存全部失效。
     因此首次构建后锁定比例；仅当坐标将溢出安全范围时才重新求解。 */
  let sketchScaleLock = 0;
  function releaseSketchScaleLock() { sketchScaleLock = 0; }

  /* ---------- 草图绘制：预览、吸附反馈、Esc、长度输入 ---------- */
  const SKETCH_TOOL_NAME = {
    polyline: '折线', line: '直线', arc: '圆弧', rectangle: '矩形',
    centerRect: '中心矩形', circle: '圆', polygon: '正多边形'
  };
  const SKETCH_SNAP_NAME = { vertex: '端点', 'axis-h': '水平', 'axis-v': '垂直', grid: '网格' };
  const SKETCH_NARROW_MQ = '(max-width: 760px)';

  function sketchDrawActive() {
    if (!drawing || !drawing.key) return false;
    if (drawing.pts && drawing.pts.length) return true;
    if (drawing.arc && drawing.arc.length) return true;
    return !!drawing.pending;
  }
  function svgEsc(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function pointAtLength(ax, ay, bx, by, len) {
    const dx = bx - ax, dy = by - ay;
    const d = Math.hypot(dx, dy);
    if (!(d > 1e-6)) return [ax + len, ay];
    return [ax + dx / d * len, ay + dy / d * len];
  }
  function currentAnchor() {
    if (!drawing || !drawing.key) return null;
    if (drawingTool === 'arc') {
      const a = drawing.arc || [];
      return a.length ? a[a.length - 1] : null;
    }
    if (drawing.pts && drawing.pts.length) return drawing.pts[drawing.pts.length - 1];
    return null;
  }
  function constrainPoint(anchor, aim, len) {
    if (!anchor || !aim || !len || !(len.value > 0)) return null;
    const ax = anchor[0], ay = anchor[1];
    if ((drawingTool === 'rectangle' || drawingTool === 'centerRect') && len.value2 > 0) {
      const sx = aim.x >= ax ? 1 : -1;
      const sy = aim.y >= ay ? 1 : -1;
      return { x: ax + sx * len.value, y: ay + sy * len.value2, locked: true };
    }
    const p = pointAtLength(ax, ay, aim.x, aim.y, len.value);
    return { x: p[0], y: p[1], locked: true };
  }
  function sketchLenLabel() {
    if (drawingTool === 'circle') return circleMode === 'diameter' ? '直径' : '半径';
    if (drawingTool === 'rectangle' || drawingTool === 'centerRect') return '宽,高';
    return '长度';
  }
  function clearSketchLen() {
    sketchLen = null;
    const box = document.getElementById('sketchLenFloat');
    const inp = document.getElementById('sketchLenInput');
    if (box) { box.classList.remove('is-on'); box.hidden = true; }
    if (inp) inp.value = '';
  }
  function setSketchLenFromText(text) {
    const cleaned = String(text || '').replace(/[^\d., ]/g, '');
    const parts = cleaned.split(/[, ]+/).map(s => s.trim()).filter(Boolean);
    const nums = parts.map(Number).filter(n => Number.isFinite(n));
    sketchLen = {
      text: cleaned,
      value: nums.length && nums[0] > 0 ? nums[0] : null,
      value2: nums.length > 1 && nums[1] > 0 ? nums[1] : null
    };
    const box = document.getElementById('sketchLenFloat');
    const inp = document.getElementById('sketchLenInput');
    const lab = document.getElementById('sketchLenLabel');
    if (lab) lab.textContent = sketchLenLabel();
    if (inp && document.activeElement !== inp && inp.value !== cleaned) inp.value = cleaned;
    if (inp && document.activeElement === inp && inp.value !== cleaned) {
      const pos = inp.selectionStart;
      inp.value = cleaned;
      try { inp.setSelectionRange(pos, pos); } catch (e) {}
    }
    if (box) { box.hidden = false; box.classList.add('is-on'); }
    placeSketchLenFloat();
  }
  function placeSketchLenFloat() {
    const box = document.getElementById('sketchLenFloat');
    if (!box || box.hidden) return;
    const src = sketchHover || sketchAim;
    if (!src || !src.clientX) return;
    const w = box.offsetWidth || 140;
    const h = box.offsetHeight || 28;
    let left = src.clientX + 16;
    let top = src.clientY + 18;
    if (left + w > window.innerWidth - 8) left = src.clientX - w - 12;
    if (top + h > window.innerHeight - 8) top = src.clientY - h - 12;
    box.style.left = Math.max(8, left) + 'px';
    box.style.top = Math.max(8, top) + 'px';
  }
  function readSketchPointer(box, clientX, clientY, k) {
    const pt = sketchSvgPoint(box, clientX, clientY);
    if (!pt) return null;
    let x = pt[0], y = pt[1];
    if (x < -2 || y < -2 || x > 102 || y > 102) return null;
    if (!snapEnabled()) return { x, y, type: 'free' };
    const vertices = [];
    Object.values(parametric.views).forEach(loops => {
      (loops || []).forEach(l => (l.vertices || []).forEach(v => vertices.push([v.x, v.y])));
    });
    if (drawing && drawing.key === k && drawing.pts) drawing.pts.forEach(p => vertices.push(p));
    const last = drawing && drawing.key === k && drawing.pts && drawing.pts.length ? drawing.pts[drawing.pts.length - 1] : null;
    const snap = SketchOps.snapPoint(x, y, { vertices, last, tolerance: 3.2, grid: 5 });
    return { x: snap.x, y: snap.y, type: snap.type || 'free' };
  }
  function aimedPointer(k) {
    if (sketchHover && sketchHover.key === k) return sketchHover;
    if (sketchAim && sketchAim.key === k) return sketchAim;
    return null;
  }
  function previewCursor(k) {
    const src = sketchHover && sketchHover.key === k ? sketchHover : null;
    if (!src) return null;
    const anchor = drawing && drawing.key === k ? currentAnchor() : null;
    const locked = anchor ? constrainPoint(anchor, src, sketchLen) : null;
    if (locked) return locked;
    return { x: src.x, y: src.y, locked: false };
  }
  function scheduleSketchPreview(k) {
    sketchPreviewKey = k;
    if (sketchRedrawRaf) return;
    sketchRedrawRaf = requestAnimationFrame(() => {
      sketchRedrawRaf = 0;
      const key = sketchPreviewKey;
      const svg = key && document.querySelector('[data-dbox="' + key + '"] svg');
      if (svg) redrawSketch(svg, key);
      updateSketchCmd();
      placeSketchLenFloat();
    });
  }
  function sketchPhase() {
    const on = sketchDrawActive();
    if (drawingTool === 'line') return on ? '点选终点' : '点选起点';
    if (drawingTool === 'polyline') return on ? '下一点' : '点选起点';
    if (drawingTool === 'arc') {
      const n = (drawing.arc || []).length;
      return n <= 0 ? '第一点' : n === 1 ? '第二点' : '第三点';
    }
    if (drawingTool === 'rectangle') return drawing.pending ? '对角点' : '第一角';
    if (drawingTool === 'centerRect') return drawing.pending ? '点选中心' : '点选角点';
    if (drawingTool === 'polygon') return drawing.pending ? '对角方向' : '第一点';
    if (drawingTool === 'circle') {
      if (circleMode === 'diameter') return drawing.pending ? '直径另一端' : '直径一端';
      return drawing.pending ? '点选半径' : '点选圆心';
    }
    return '点选起点';
  }
  function updateSketchCmd() {
    const el = document.getElementById('sketchCmd');
    if (!el) return;
    const name = SKETCH_TOOL_NAME[drawingTool] || '草图';
    let text = name + ' · ' + sketchPhase();
    const snapName = sketchHover && SKETCH_SNAP_NAME[sketchHover.type];
    if (snapName) text += ' · ' + snapName + '吸附';
    if (sketchLen && sketchLen.text) text += ' · ' + sketchLenLabel() + ' ' + sketchLen.text;
    el.textContent = text;
    el.title = 'Esc 取消这一笔 · Enter 确认长度或结束折线 · 点起点闭合';
  }
  function syncCircleModeUi() {
    const el = document.getElementById('circleMode');
    if (!el) return;
    el.classList.toggle('is-on', drawingTool === 'circle');
    if (el.value !== circleMode) el.value = circleMode;
  }
  function syncSketchViewDots() {
    document.querySelectorAll('[data-sketch-view]').forEach(b => {
      const key = b.dataset.sketchView;
      const dot = b.querySelector('.ink-dot');
      const n = sketch[key] ? sketch[key].length : 0;
      if (dot) dot.hidden = n === 0;
      b.title = (VIEW_LABEL[key] || key) + (n ? ' · 已有 ' + n + ' 条' : ' · 空');
    });
  }
  function applySketchFrame() {
    const wrap = document.getElementById('fromWrapHost');
    if (!wrap) return;
    const narrow = window.matchMedia(SKETCH_NARROW_MQ).matches;
    wrap.classList.toggle('is-narrow', narrow);
    wrap.classList.toggle('is-preview-open', !!(narrow && sketchPreviewOpen));
    ['front', 'left', 'top'].forEach(key => {
      const box = document.querySelector('[data-dbox="' + key + '"]');
      if (!box) return;
      const shown = !narrow || key === sketchViewFocus;
      box.classList.toggle('is-shown', shown);
      if (narrow && shown) box.classList.add('is-active');
    });
    document.querySelectorAll('[data-sketch-view]').forEach(b => {
      const on = b.dataset.sketchView === sketchViewFocus;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    syncSketchViewDots();
    const tog = document.getElementById('sketchPreviewToggle');
    if (tog) {
      const open = narrow && sketchPreviewOpen;
      tog.textContent = open ? '返回草图' : '三维预览';
      tog.setAttribute('aria-pressed', open ? 'true' : 'false');
      tog.title = open ? '返回当前草图' : '展开三维预览';
    }
  }
  function focusSketchView(key) {
    if (!key) return;
    sketchViewFocus = key;
    sketchPreviewOpen = false;
    document.querySelectorAll('[data-dbox]').forEach(n => n.classList.toggle('is-active', n.dataset.dbox === key));
    applySketchFrame();
  }
  function setSketchPreview(open) {
    sketchPreviewOpen = !!open;
    applySketchFrame();
    if (sketchPreviewOpen && window.matchMedia(SKETCH_NARROW_MQ).matches) {
      requestAnimationFrame(() => requestAnimationFrame(() => renderPreview3D()));
    }
  }
  function cancelSketchDraw() {
    const had = sketchDrawActive() || !!(sketchLen && sketchLen.text);
    drawing = { key: null, pts: [], arc: [] };
    clearSketchLen();
    sketchHover = null;
    ['front', 'left', 'top'].forEach(key => {
      const svg = document.querySelector('[data-dbox="' + key + '"] svg');
      if (svg) redrawSketch(svg, key);
    });
    updateSketchCmd();
    if (had) toast('已取消当前绘制');
  }
  function finishOpenChain(k) {
    const pts = (drawing.pts || []).slice();
    const svg = document.querySelector('[data-dbox="' + k + '"] svg');
    if (pts.length < 2) {
      drawing = { key: null, pts: [] };
      clearSketchLen();
      if (svg) redrawSketch(svg, k);
      updateSketchCmd();
      return;
    }
    pushSketchHistory();
    clearSketchLen();
    drawing = { key: null, pts: [] };
    let n = 0;
    for (let i = 1; i < pts.length; i++) {
      const before = sketch[k].length;
      commitOpenSegment(k, pts[i - 1], pts[i], { silent: true });
      if (sketch[k].length > before) n++;
    }
    updateSketchCmd();
    toast(n ? (VIEW_LABEL[k] + ' · 已结束折线（' + n + ' 段）') : '线段过短');
  }
  function arcLoopFrom3(three) {
    const info = SketchOps.arcFrom3Points(three[0], three[1], three[2]);
    if (!info) return null;
    const cx = info.center[0], cy = info.center[1];
    const ang = p2 => Math.atan2(p2[1] - cy, p2[0] - cx);
    let aStart = ang(three[0]);
    let sweep = ang(three[2]) - aStart;
    while (sweep > Math.PI) sweep -= Math.PI * 2;
    while (sweep < -Math.PI) sweep += Math.PI * 2;
    let midOff = ang(three[1]) - aStart;
    while (midOff > Math.PI) midOff -= Math.PI * 2;
    while (midOff < -Math.PI) midOff += Math.PI * 2;
    if (Math.sign(midOff) !== Math.sign(sweep) || Math.abs(midOff) > Math.abs(sweep)) {
      sweep = sweep > 0 ? sweep - Math.PI * 2 : sweep + Math.PI * 2;
    }
    return SketchOps.arcPoints(cx, cy, info.r, aStart, aStart + sweep, 16);
  }
  function buildTwoPointLoop(p0, x, y) {
    if (drawingTool === 'rectangle') return [[p0[0], p0[1]], [x, p0[1]], [x, y], [p0[0], y]];
    if (drawingTool === 'centerRect') return [[p0[0], p0[1]], [x * 2 - p0[0], p0[1]], [x * 2 - p0[0], y * 2 - p0[1]], [p0[0], y * 2 - p0[1]]];
    if (drawingTool === 'circle') {
      if (circleMode === 'diameter') return circlePts((p0[0] + x) / 2, (p0[1] + y) / 2, Math.hypot(x - p0[0], y - p0[1]) / 2, 48);
      return circlePts(p0[0], p0[1], Math.hypot(x - p0[0], y - p0[1]), 48);
    }
    const n = 6;
    const cx = (p0[0] + x) / 2, cy = (p0[1] + y) / 2, rad = Math.hypot(x - p0[0], y - p0[1]) / 2;
    return circlePts(cx, cy, rad, n);
  }
  function twoPointTooSmall(p0, x, y) {
    if (drawingTool === 'circle') {
      const r = circleMode === 'diameter' ? Math.hypot(x - p0[0], y - p0[1]) / 2 : Math.hypot(x - p0[0], y - p0[1]);
      return r < 0.6;
    }
    if (drawingTool === 'polygon') return Math.hypot(x - p0[0], y - p0[1]) < 1.2;
    return Math.abs(x - p0[0]) < 0.6 || Math.abs(y - p0[1]) < 0.6;
  }
  function overlayBlocksSketchKeys() {
    if (window.CommandPalette && typeof CommandPalette.isOpen === 'function' && CommandPalette.isOpen()) return true;
    const ids = ['shortcuts', 'dgpOverlay', 'aiKeyDialog', 'onboard'];
    for (let i = 0; i < ids.length; i++) {
      const el = document.getElementById(ids[i]);
      if (el && el.style.display && el.style.display !== 'none') return true;
    }
    if (document.getElementById('tut-mask') || document.getElementById('splashOverlay')) return true;
    return false;
  }
  function confirmSketchEnter() {
    const k = drawing.key;
    if (!k) return;
    const svg = document.querySelector('[data-dbox="' + k + '"] svg');
    const aim = aimedPointer(k);
    const anchor = currentAnchor();
    if (sketchLen && sketchLen.value > 0 && anchor && aim && drawing.key === k) {
      const p = constrainPoint(anchor, aim, sketchLen);
      if (p) {
        clearSketchLen();
        placeSketchPoint(k, p.x, p.y, svg);
        return;
      }
    }
    if (drawingTool === 'polyline' && drawing.pts && drawing.pts.length >= 2) {
      finishOpenChain(k);
      return;
    }
    if (drawingTool === 'line' && drawing.pts && drawing.pts.length) {
      drawing = { key: null, pts: [] };
      clearSketchLen();
      if (svg) redrawSketch(svg, k);
      updateSketchCmd();
      toast('直线已结束');
      return;
    }
    if (sketchLen && sketchLen.value > 0) toast('移动指针确定方向，再按 Enter');
  }
  function onSketchKey(e) {
    if (mode !== 'from') return;
    const t = e.target;
    const tag = t && t.tagName ? t.tagName.toUpperCase() : '';
    const ours = !!(t && t.id === 'sketchLenInput');
    if (!ours && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable))) return;
    if (e.ctrlKey || e.metaKey || e.altKey) {
      if (ours && (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        e.stopPropagation();
        const key = String(e.key || '').toLowerCase();
        if (key === 'y' || (key === 'z' && e.shiftKey)) {
          if (typeof window.__dsRedoSketch === 'function') window.__dsRedoSketch();
        } else if (typeof window.__dsUndoSketch === 'function') window.__dsUndoSketch();
      }
      return;
    }
    if (overlayBlocksSketchKeys()) return;
    if (e.key === 'Escape') {
      if (!sketchDrawActive() && !(sketchLen && sketchLen.text)) return;
      e.preventDefault();
      e.stopPropagation();
      cancelSketchDraw();
      return;
    }
    if (e.key === 'Enter') {
      if (!sketchDrawActive()) return;
      e.preventDefault();
      e.stopPropagation();
      confirmSketchEnter();
      return;
    }
    if (e.key === 'Backspace') {
      if (ours) return;
      if (!sketchLen) return;
      e.preventDefault();
      const next = sketchLen.text.slice(0, -1);
      if (!next) clearSketchLen();
      else setSketchLenFromText(next);
      if (drawing.key) scheduleSketchPreview(drawing.key);
      else updateSketchCmd();
      return;
    }
    if (/^[0-9]$/.test(e.key) || e.key === '.' || e.key === ',' || e.key === ' ') {
      if (!sketchDrawActive()) return;
      if (ours) return;
      e.preventDefault();
      setSketchLenFromText((sketchLen && sketchLen.text ? sketchLen.text : '') + e.key);
      const inp = document.getElementById('sketchLenInput');
      if (inp) inp.focus();
      if (drawing.key) scheduleSketchPreview(drawing.key);
    }
  }
  function bindSketchKeys() {
    if (sketchKeysBound) return;
    sketchKeysBound = true;
    window.addEventListener('keydown', onSketchKey, true);
    const inp = document.getElementById('sketchLenInput');
    if (inp) inp.addEventListener('input', () => {
      setSketchLenFromText(inp.value);
      if (drawing.key) scheduleSketchPreview(drawing.key);
      else updateSketchCmd();
    });
  }
  function snapMarkSvg(x, y, type) {
    const c = '#1D4F91';
    let mark = '';
    if (type === 'vertex') {
      mark = `<rect x="${x - 1.35}" y="${y - 1.35}" width="2.7" height="2.7" fill="none" stroke="${c}" stroke-width=".45" pointer-events="none"/>`;
    } else {
      mark = `<path d="M${x - 1.5} ${y}H${x + 1.5}M${x} ${y - 1.5}V${y + 1.5}" fill="none" stroke="${c}" stroke-width=".4" pointer-events="none"/>`;
    }
    const name = SKETCH_SNAP_NAME[type] || '';
    if (name) mark += `<text x="${x + 2.1}" y="${y - 1.8}" font-size="3" fill="${c}" pointer-events="none">${name}</text>`;
    return mark;
  }
  function previewSizeText(ax, ay, x, y) {
    if (drawingTool === 'circle' && circleMode !== 'diameter') return 'R' + Math.hypot(x - ax, y - ay).toFixed(1);
    if (drawingTool === 'circle') return 'ø' + Math.hypot(x - ax, y - ay).toFixed(1);
    if (drawingTool === 'rectangle') return Math.abs(x - ax).toFixed(1) + '×' + Math.abs(y - ay).toFixed(1);
    if (drawingTool === 'centerRect') return (Math.abs(x - ax) * 2).toFixed(1) + '×' + (Math.abs(y - ay) * 2).toFixed(1);
    return Math.hypot(x - ax, y - ay).toFixed(1);
  }
  function sketchPreviewSvg(k) {
    const hover = sketchHover && sketchHover.key === k ? sketchHover : null;
    let h = '';
    if (hover && hover.type && hover.type !== 'free') h += snapMarkSvg(hover.x, hover.y, hover.type);
    if (!drawing || drawing.key !== k) return h;
    const cur = previewCursor(k);
    if (!cur) return h;
    const x = cur.x, y = cur.y;
    const dash = 'stroke="#1D4F91" stroke-width=".55" fill="none" stroke-dasharray="1.6 .9" stroke-linecap="round" pointer-events="none"';
    const tag = (ax, ay) => {
      const label = previewSizeText(ax, ay, x, y);
      const mx = (ax + x) / 2, my = (ay + y) / 2;
      const dx = x - ax, dy = y - ay;
      const d = Math.hypot(dx, dy) || 1;
      const ox = -dy / d * 3.4, oy = dx / d * 3.4;
      return `<text x="${mx + ox}" y="${my + oy}" font-size="3.1" fill="#1D4F91" text-anchor="middle" pointer-events="none">${svgEsc(label)}</text>`;
    };
    if ((drawingTool === 'line' || drawingTool === 'polyline') && drawing.pts && drawing.pts.length) {
      const a = drawing.pts[drawing.pts.length - 1];
      h += `<line x1="${a[0]}" y1="${a[1]}" x2="${x}" y2="${y}" ${dash}/>`;
      if (!(hover && hover.type && hover.type !== 'free' && !cur.locked)) {
        h += `<circle cx="${x}" cy="${y}" r=".7" fill="#1D4F91" pointer-events="none"/>`;
      }
      if (Math.hypot(x - a[0], y - a[1]) > 0.8) h += tag(a[0], a[1]);
    } else if ((drawingTool === 'rectangle' || drawingTool === 'centerRect' || drawingTool === 'circle' || drawingTool === 'polygon') && drawing.pending && drawing.pts && drawing.pts.length) {
      const p0 = drawing.pts[0];
      if (drawingTool === 'circle') {
        if (circleMode === 'diameter') {
          const cx = (p0[0] + x) / 2, cy = (p0[1] + y) / 2, r = Math.hypot(x - p0[0], y - p0[1]) / 2;
          h += `<circle cx="${cx}" cy="${cy}" r="${Math.max(r, 0)}" ${dash}/>`;
        } else {
          h += `<circle cx="${p0[0]}" cy="${p0[1]}" r="${Math.max(Math.hypot(x - p0[0], y - p0[1]), 0)}" ${dash}/>`;
        }
        h += `<line x1="${p0[0]}" y1="${p0[1]}" x2="${x}" y2="${y}" ${dash}/>`;
        h += tag(p0[0], p0[1]);
      } else {
        const loop = buildTwoPointLoop(p0, x, y);
        if (loop && loop.length) h += `<polygon points="${loop.map(p => p.join(',')).join(' ')}" ${dash}/>`;
        h += tag(p0[0], p0[1]);
      }
    } else if (drawingTool === 'arc' && drawing.arc && drawing.arc.length) {
      if (drawing.arc.length === 1) {
        const a = drawing.arc[0];
        h += `<line x1="${a[0]}" y1="${a[1]}" x2="${x}" y2="${y}" ${dash}/>`;
      } else {
        const pts = arcLoopFrom3([drawing.arc[0], drawing.arc[1], [x, y]]);
        if (pts && pts.length) h += `<polyline points="${pts.map(p => p.join(',')).join(' ')}" ${dash}/>`;
        else h += `<polyline points="${drawing.arc[0].join(',')} ${drawing.arc[1].join(',')} ${x},${y}" ${dash}/>`;
      }
    } else if (drawingTool === 'arc' && drawing.pts && drawing.pts.length) {
      const a = drawing.pts[drawing.pts.length - 1];
      h += `<line x1="${a[0]}" y1="${a[1]}" x2="${x}" y2="${y}" ${dash}/>`;
    }
    return h;
  }
  function placeSketchPoint(k, x, y, svg) {
    const nowTool = drawingTool;
    if (nowTool === 'line') {
      if (drawing.key !== k) drawing = { key: k, pts: [] };
      const pts = drawing.pts;
      if (pts.length && Math.hypot(x - pts[pts.length - 1][0], y - pts[pts.length - 1][1]) < 1.6) {
        drawing = { key: null, pts: [] };
        clearSketchLen();
        redrawSketch(svg, k);
        updateSketchCmd();
        toast('直线已结束');
        return false;
      }
      if (pts.length >= 3 && Math.hypot(x - pts[0][0], y - pts[0][1]) < 4.5) {
        pushSketchHistory();
        commitLoop(k, pts);
        clearSketchLen();
        return false;
      }
      if (pts.length === 0 || drawing.chained) pushSketchHistory();
      drawing.chained = false;
      pts.push([x, y]);
      clearSketchLen();
      if (pts.length < 2) { redrawSketch(svg, k); updateSketchCmd(); return true; }
      const a = pts[pts.length - 2], b = pts[pts.length - 1];
      commitOpenSegment(k, a, b);
      drawing = { key: k, pts: [b.slice()], chained: true };
      redrawSketch(svg, k);
      updateSketchCmd();
      return false;
    }
    if (nowTool === 'arc') {
      if (drawing.key !== k) drawing = { key: k, pts: [], arc: [] };
      drawing.arc = drawing.arc || [];
      drawing.arc.push([x, y]);
      clearSketchLen();
      if (drawing.arc.length < 3) { redrawSketch(svg, k); updateSketchCmd(); return true; }
      const three = drawing.arc.slice();
      drawing.arc = [];
      const arcPts = arcLoopFrom3(three);
      if (!arcPts) { toast('三点共线，无法成弧；改用折线'); clickTone('error'); redrawSketch(svg, k); updateSketchCmd(); return false; }
      drawing.pts = drawing.pts && drawing.pts.length ? drawing.pts.concat(arcPts.slice(1)) : arcPts.slice();
      redrawSketch(svg, k);
      updateSketchCmd();
      return false;
    }
    if (nowTool !== 'polyline') {
      if (nowTool === 'rectangle' || nowTool === 'centerRect' || nowTool === 'circle' || nowTool === 'polygon') {
        if (!drawing.pending || drawing.key !== k) {
          drawing = { key: k, pts: [[x, y]], pending: true };
          clearSketchLen();
          redrawSketch(svg, k);
          updateSketchCmd();
          return true;
        }
        const p0 = drawing.pts[0];
        if (twoPointTooSmall(p0, x, y)) {
          toast(nowTool === 'circle' ? '圆太小' : '图形太小');
          return false;
        }
        const loop = buildTwoPointLoop(p0, x, y);
        pushSketchHistory();
        clearSketchLen();
        drawing = { key: null, pts: [] };
        commitLoop(k, loop);
        return false;
      }
    }
    if (drawing.key !== k) drawing = { key: k, pts: [] };
    const pts = drawing.pts;
    if (pts.length >= 3 && Math.hypot(x - pts[0][0], y - pts[0][1]) < 4.5) {
      pushSketchHistory();
      clearSketchLen();
      commitLoop(k, pts);
      return false;
    }
    pts.push([x, y]);
    clearSketchLen();
    redrawSketch(svg, k);
    updateSketchCmd();
    return true;
  }
  function onSketchBoxClick(box, e) {
    const k = box.dataset.dbox;
    const svg = box.querySelector('svg');
    document.querySelectorAll('[data-dbox]').forEach(n => n.classList.toggle('is-active', n === box));
    if (!window.matchMedia(SKETCH_NARROW_MQ).matches) sketchViewFocus = k;
    if (e.target.classList && e.target.classList.contains('clr')) return;
    const hit = readSketchPointer(box, e.clientX, e.clientY, k);
    if (!hit) return;
    sketchHover = { key: k, x: hit.x, y: hit.y, type: hit.type, clientX: e.clientX, clientY: e.clientY };
    sketchAim = sketchHover;
    const now = performance.now();
    const dbl = (now - sketchClickStamp.t) < 340 && Math.hypot(hit.x - sketchClickStamp.x, hit.y - sketchClickStamp.y) < 3;
    if (dbl) {
      const added = sketchClickStamp.added;
      sketchClickStamp = { t: 0, x: 0, y: 0, added: false };
      if (drawingTool === 'polyline' && drawing.key === k) {
        if (added && drawing.pts && drawing.pts.length) drawing.pts.pop();
        if (drawing.pts && drawing.pts.length >= 2) finishOpenChain(k);
        else {
          drawing = { key: null, pts: [] };
          clearSketchLen();
          redrawSketch(svg, k);
          updateSketchCmd();
        }
        return;
      }
      if (drawingTool === 'line') {
        if (drawing.key === k && added && drawing.pts && drawing.pts.length === 1 && !drawing.chained) {
          drawing = { key: null, pts: [] };
          clearSketchLen();
          redrawSketch(svg, k);
          updateSketchCmd();
        }
        return;
      }
      if ((drawingTool === 'rectangle' || drawingTool === 'centerRect' || drawingTool === 'circle' || drawingTool === 'polygon') && drawing.pending && drawing.key === k) {
        cancelSketchDraw();
        return;
      }
      if (drawingTool === 'arc' && drawing.key === k && added && drawing.arc && drawing.arc.length) {
        drawing.arc.pop();
        redrawSketch(svg, k);
        updateSketchCmd();
        return;
      }
      return;
    }
    const vertexEl = e.target.closest ? e.target.closest('[data-vertex-id]') : null;
    const edgeEl = e.target.closest ? e.target.closest('[data-edge-id]') : null;
    if (!sketchDrawActive() && vertexEl) {
      sketchClickStamp = { t: now, x: hit.x, y: hit.y, added: false };
      activeSketchVertexId = vertexEl.dataset.vertexId;
      activeSketchLoopId = vertexEl.dataset.loopId;
      activeSketchEdgeRef = null;
      updateSolverStatus();
      redrawSketch(svg, k);
      return;
    }
    if (!sketchDrawActive() && edgeEl) {
      sketchClickStamp = { t: now, x: hit.x, y: hit.y, added: false };
      activeSketchEdgeRef = { view: k, loopId: edgeEl.dataset.loopId, id: edgeEl.dataset.edgeId, a: edgeEl.dataset.a, b: edgeEl.dataset.b, kind: 'edge' };
      activeSketchLoopId = edgeEl.dataset.loopId;
      activeSketchVertexId = null;
      updateSolverStatus();
      redrawSketch(svg, k);
      return;
    }
    let x = hit.x, y = hit.y;
    if (drawing.key === k && sketchLen && sketchLen.value > 0 && currentAnchor()) {
      const p = constrainPoint(currentAnchor(), { x, y }, sketchLen);
      if (p) { x = p.x; y = p.y; }
    }
    const added = placeSketchPoint(k, x, y, svg);
    sketchClickStamp = { t: now, x: hit.x, y: hit.y, added: !!added };
  }


  /* ---------- 点在多边形内（射线法） ---------- */
  function pointInPoly(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1];
      const xj = poly[j][0], yj = poly[j][1];
      if (((yi > p[1]) !== (yj > p[1])) &&
        (p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  /* ---------- 判定每个 loop 是实体还是孔（按嵌套深度，偶实奇孔） ---------- */
  function classifyLoops(loops) {
    return loops.map((loop, i) => {
      // 取一个代表点（用顶点，够用且快）
      const probe = loop[0];
      let depth = 0;
      loops.forEach((other, j) => {
        if (i === j) return;
        if (pointInPoly(probe, other)) depth++;
      });
      return { loop, depth, isHole: depth % 2 === 1 };
    });
  }

  /* ---------- 多边形有向面积 ---------- */
  function signedArea(poly) {
    let a = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      a += (poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1]);
    }
    return a / 2;
  }

  function initSketch() {
    bindSketchKeys();
    document.querySelectorAll('[data-sketch-view]').forEach(b => {
      b.onclick = () => focusSketchView(b.dataset.sketchView);
    });
    const previewToggle = document.getElementById('sketchPreviewToggle');
    if (previewToggle) previewToggle.onclick = () => setSketchPreview(!sketchPreviewOpen);
    syncCircleModeUi();
    applySketchFrame();
    document.querySelectorAll('[data-dbox]').forEach(box => {
      const k = box.dataset.dbox;
      const svg = box.querySelector('svg');
      redrawSketch(svg, k);

      box.onclick = e => onSketchBoxClick(box, e);

      box.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        const edgeEl = e.target.closest('[data-edge-id]');
        const vertexElRc = e.target.closest('[data-vertex-id]');
        if (edgeEl) {
          activeSketchEdgeRef = { view: k, loopId: edgeEl.dataset.loopId, id: edgeEl.dataset.edgeId, a: edgeEl.dataset.a, b: edgeEl.dataset.b, kind: 'edge' };
          activeSketchLoopId = edgeEl.dataset.loopId;
          activeSketchVertexId = null;
          redrawSketch(svg, k); updateSolverStatus();
          toast('已选中线段');
          return;
        }
        if (vertexElRc) {
          activeSketchVertexId = vertexElRc.dataset.vertexId;
          activeSketchLoopId = vertexElRc.dataset.loopId;
          activeSketchEdgeRef = null;
          redrawSketch(svg, k); updateSolverStatus();
          toast('已选中顶点');
        }
      });
      box.onpointerdown = e => {
        const vertexEl=e.target.closest('[data-vertex-id]');
        if(!vertexEl || !e.shiftKey) return;
        const loop=selectedStableLoop();if(!loop||loop.id!==vertexEl.dataset.loopId)return;
        const v=loop.vertices.find(x=>x.id===vertexEl.dataset.vertexId);if(!v)return;
        dragVertex={loop,vertex:v,view:k,legacyIndex:loop.legacyIndex};dragSnapshot=loop.vertices.map(p=>({id:p.id,x:p.x,y:p.y}));box.setPointerCapture(e.pointerId);e.preventDefault();
      };
      box.onpointermove = e => {
        if (dragVertex && dragVertex.view === k) {
          const pt = sketchSvgPoint(box, e.clientX, e.clientY);
          if (!pt) return;
          dragVertex.vertex.x = Math.max(0, Math.min(100, pt[0]));
          dragVertex.vertex.y = Math.max(0, Math.min(100, pt[1]));
          sketch[k][dragVertex.legacyIndex] = dragVertex.loop.vertices.map(p => [p.x, p.y]);
          redrawSketch(svg, k);
          return;
        }
        const hit = readSketchPointer(box, e.clientX, e.clientY, k);
        if (!hit) return;
        sketchHover = { key: k, x: hit.x, y: hit.y, type: hit.type, clientX: e.clientX, clientY: e.clientY };
        sketchAim = sketchHover;
        scheduleSketchPreview(k);
      };
      box.onpointerleave = () => {
        if (dragVertex && dragVertex.view === k) return;
        if (sketchHover && sketchHover.key === k) {
          sketchAim = sketchHover;
          sketchHover = null;
          redrawSketch(svg, k);
          updateSketchCmd();
        }
      };
      box.onpointerup = e => {
        if(!dragVertex||dragVertex.view!==k)return;
        const changed=dragVertex,before=dragSnapshot;dragVertex=null;dragSnapshot=null;
        const t0=performance.now(),result=ParametricSketch.solve(parametric,{loopIds:[changed.loop.id]});
        if(!result.ok){changed.loop.vertices.forEach((v,i)=>{v.x=before[i].x;v.y=before[i].y;});sketch[k][changed.legacyIndex]=changed.loop.vertices.map(v=>[v.x,v.y]);updateSolverStatus(result);toast(`点位编辑冲突：${result.conflicts.join(', ')}；已恢复上次有效几何`);}
        else {ParametricSketch.syncLoop(changed.loop,sketch[k][changed.legacyIndex]);const dirty=ParametricSketch.markDirty(parametric,changed.loop.id);incrementalMetrics.lastDirtyMs=performance.now()-t0;incrementalMetrics.dirtyLoops=dirty.loops.size;incrementalMetrics.totalLoops=Object.values(parametric.views).flat().length;updateSolverStatus(result);toast(`仅重算 ${dirty.loops.size} 条受影响轮廓 · 增量 ${incrementalMetrics.lastDirtyMs.toFixed(2)}ms / 全量估算 ${(incrementalMetrics.totalLoops*0.08).toFixed(2)}ms`);}
        redrawSketch(svg,k);updateSketchHint();scheduleAutoRebuild();
      };
      box.ondblclick = e => {
        e.preventDefault();
        e.stopPropagation();
      };
    });

    document.querySelectorAll('[data-clr]').forEach(el => {
      el.onclick = ev => {
        ev.stopPropagation();
        const k = el.dataset.clr;
        sketch[k] = [];
        parametric.views[k]=[]; parametric.constraints=parametric.constraints.filter(c=>!c.refs.some(r=>r.view===k)); parametric.dimensions=parametric.dimensions.filter(d=>!d.refs.some(r=>r.view===k));
        if (drawing.key === k) { drawing = { key: null, pts: [] }; clearSketchLen(); }
        redrawSketch(document.querySelector(`[data-dbox="${k}"] svg`), k);
        updateSketchHint();
      };
    });

    renderPreview3D();
    updateSketchHint();

    const q = new URLSearchParams(location.search);
    const demo = q.get('demo');
    if (demo === 'hole') {
      // 带孔板：两视图外框高度一致、孔心同位 → 交集是干净的带孔板
      sketch.front = [
        [[22, 84], [78, 84], [78, 16], [22, 16]],
        circlePts(50, 50, 15, 32)
      ];
      sketch.left = [
        [[32, 84], [68, 84], [68, 16], [32, 16]],
        circlePts(50, 50, 15, 32)
      ];
      parametric.views.front=[];parametric.views.left=[];
      sketch.front.forEach((l,i)=>ParametricSketch.attachLoop(parametric,'front',l,i));
      sketch.left.forEach((l,i)=>ParametricSketch.attachLoop(parametric,'left',l,i));
    } else if (demo) {
      // 阶梯块：单一轮廓
      sketch.front = [[[30, 80], [44, 80], [44, 48], [56, 48], [56, 36], [44, 36], [44, 30], [30, 30]]];
      sketch.left = [[[28, 80], [62, 80], [62, 30], [28, 30]]];
      parametric.views.front=[];parametric.views.left=[];
      sketch.front.forEach((l,i)=>ParametricSketch.attachLoop(parametric,'front',l,i));
      sketch.left.forEach((l,i)=>ParametricSketch.attachLoop(parametric,'left',l,i));
    }
    if (demo) {
      ['front', 'left'].forEach(k =>
        redrawSketch(document.querySelector(`[data-dbox="${k}"] svg`), k));
      updateSketchHint();
      if (q.get('autobuild')) setTimeout(buildFromViews, 400);
    }
  }

  function circlePts(cx, cy, r, n) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return out;
  }

  function detectSketchGeometry(loop){
    if(loop.length<12)return null;
    const cx=loop.reduce((s,p)=>s+p[0],0)/loop.length,cy=loop.reduce((s,p)=>s+p[1],0)/loop.length;
    const rr=loop.map(p=>Math.hypot(p[0]-cx,p[1]-cy)),r=rr.reduce((a,b)=>a+b,0)/rr.length;
    const err=Math.sqrt(rr.reduce((a,b)=>a+(b-r)**2,0)/rr.length);
    return r>0&&err/r<0.025?{type:'circle',center:{x:cx,y:cy},radius:r}:null;
  }
  function commitOpenSegment(k, a, b, opts) {
    const seg = [
      [+Number(a[0]).toFixed(2), +Number(a[1]).toFixed(2)],
      [+Number(b[0]).toFixed(2), +Number(b[1]).toFixed(2)]
    ];
    if (Math.hypot(seg[1][0] - seg[0][0], seg[1][1] - seg[0][1]) < 0.6) {
      if (!opts || !opts.silent) toast('线段过短');
      return;
    }
    sketch[k].push(seg);
    const stableLoop = ParametricSketch.attachLoop(parametric, k, seg, sketch[k].length - 1, null);
    if (stableLoop) stableLoop.closed = false;
    redrawSketch(document.querySelector('[data-dbox="' + k + '"] svg'), k);
    updateSketchHint(); updateSolverStatus();
    if (!opts || !opts.silent) toast(VIEW_LABEL[k] + ' · 已加入直线');
  }

  function commitLoop(k, pts) {
    // 去掉过近的点
    const clean = [];
    pts.forEach(p => {
      if (!clean.length || Math.hypot(p[0] - clean[clean.length - 1][0], p[1] - clean[clean.length - 1][1]) > 0.6) {
        clean.push([+p[0].toFixed(2), +p[1].toFixed(2)]);
      }
    });
    if (clean.length < 3) { drawing = { key: null, pts: [] }; return; }

    const info = classifyLoops([...sketch[k], clean]);
    const added = info[info.length - 1];
    const geometryMeta=detectSketchGeometry(clean);
    sketch[k].push(clean);
    const stableLoop=ParametricSketch.attachLoop(parametric,k,clean,sketch[k].length-1,geometryMeta);
    // Closed polygons get solver-ready horizontal/vertical constraints on exact axis-aligned edges.
    for(let i=0;i<stableLoop.vertices.length;i++){
      const a=stableLoop.vertices[i],b=stableLoop.vertices[(i+1)%stableLoop.vertices.length];
      const edge=ParametricSketch.edgeRef(stableLoop,a,b);
      if(Math.abs(a.y-b.y)<0.02) ParametricSketch.addConstraint(parametric,'horizontal',[edge],null,{source:'auto'});
      else if(Math.abs(a.x-b.x)<0.02) ParametricSketch.addConstraint(parametric,'vertical',[edge],null,{source:'auto'});
    }
    drawing = { key: null, pts: [] };
    const dirty=ParametricSketch.markDirty(parametric,stableLoop.id); incrementalMetrics.lastDirtyMs=dirty.elapsedMs; incrementalMetrics.dirtyLoops=dirty.loops.size; incrementalMetrics.totalLoops=Object.values(parametric.views).flat().length;
    redrawSketch(document.querySelector(`[data-dbox="${k}"] svg`), k);
    updateSketchHint();updateSolverStatus();
    toast(`${VIEW_LABEL[k]} · 已加入${added.isHole ? '孔' : '实体轮廓'}（${clean.length} 点）`);
  }

  function updateSolverStatus(result=null) {
    const el=document.getElementById('solverStatus');if(!el)return;
    const loops=Object.values(parametric.views).flat();const vertices=loops.reduce((n,l)=>n+l.vertices.length,0);
    const constraints=parametric.constraints.length;const dof=result?.dof??Math.max(0,vertices*2-constraints);
    el.textContent=result&&!result.ok?`求解冲突 ${result.conflicts.length} · 已保留上次有效几何`: `自由度 ${dof} · 约束 ${constraints}`;
    placeSolverEcho();
  }
  function placeSolverEcho() {
    const el = document.getElementById('solverStatus');
    const echo = document.getElementById('solverEcho');
    const narrow = window.innerWidth < 1280;
    if (el) el.classList.toggle('is-parked', mode === 'from' && narrow);
    if (!echo) return;
    if (mode === 'from' && narrow && el) {
      echo.hidden = false;
      echo.textContent = el.textContent;
    } else echo.hidden = true;
  }

  function selectedStableLoop() {
    return Object.values(parametric.views).flat().find(l=>l.id===activeSketchLoopId)||null;
  }
  async function addSelectedDimension() {
    const loop=selectedStableLoop();if(!loop){toast('先点选草图轮廓或边线');return;}
    if(loop.geometry&&loop.geometry.type==='circle'){
      return addCircleDim('diameter');
    }
    const mode=document.getElementById('dimensionType').value;
    const edge=activeSketchEdgeRef&&ParametricSketch.resolveEdge(parametric,activeSketchEdgeRef);
    if(!edge){toast('请先点选边线；若是圆，可直接点「直径 / 半径」');return;}
    const measured=Math.hypot(edge.b.x-edge.a.x,edge.b.y-edge.a.y);
    const valueText=await askText('线长（mm）', measured.toFixed(2), { numeric: true });if(valueText===null)return;
    const target=Number(valueText);if(!Number.isFinite(target)||target<=0){toast('尺寸必须为大于零的数值');return;}
    const refs=[activeSketchEdgeRef];
    const dim=ParametricSketch.addDimension(parametric,'length',refs,target,{mode:'symmetric',symmetric:0},{status:mode==='locked'?'locked':mode});
    if(mode!=='reference'){
      ParametricSketch.addConstraint(parametric,'fixedLength',refs,target,{locked:mode==='locked',source:dim.id});
      const result=ParametricSketch.solve(parametric,{loopIds:[loop.id]});
      if(!result.ok){parametric.constraints=parametric.constraints.filter(c=>c.source!==dim.id);parametric.dimensions=parametric.dimensions.filter(d=>d.id!==dim.id);updateSolverStatus(result);toast(`尺寸约束冲突：${result.conflicts.join(', ')}`);return;}
      ParametricSketch.syncLoop(loop,sketch[loop.view][loop.legacyIndex]);
      const dirty=ParametricSketch.markDirty(parametric,loop.id);incrementalMetrics.lastDirtyMs=dirty.elapsedMs;incrementalMetrics.dirtyLoops=dirty.loops.size;incrementalMetrics.totalLoops=Object.values(parametric.views).flat().length;incrementalMetrics.lastFullMs=incrementalMetrics.totalLoops*0.08;
    }
    ParametricSketch.evaluateDimensions(parametric);redrawSketch(document.querySelector(`[data-dbox="${loop.view}"] svg`),loop.view);updateSolverStatus();toast(`${mode==='reference'?'参考':'驱动'}线长 ${target.toFixed(2)} mm`);
  }

  let concentricPickA = null;
  async function addCircleDim(kind) {
    const loop=selectedStableLoop();
    if(!loop||!loop.geometry||loop.geometry.type!=='circle'){toast('请先点选一个圆轮廓');return;}
    const mode=document.getElementById('dimensionType').value;
    const r=loop.geometry.radius;
    const measured=kind==='diameter'?r*2:r;
    const label=kind==='diameter'?'直径 ø（mm）':'半径 R（mm）';
    const valueText=await askText(label, measured.toFixed(2), { numeric: true });if(valueText===null)return;
    const target=Number(valueText);if(!Number.isFinite(target)||target<=0){toast('尺寸必须为大于零的数值');return;}
    const refs=[ParametricSketch.loopRef(loop)];
    const dim=ParametricSketch.addDimension(parametric,kind,refs,target,{mode:'symmetric',symmetric:0},{status:mode==='locked'?'locked':mode});
    if(mode!=='reference'){
      ParametricSketch.addConstraint(parametric,kind,refs,target,{locked:mode==='locked',source:dim.id});
      const result=ParametricSketch.solve(parametric,{loopIds:[loop.id]});
      if(!result.ok){parametric.constraints=parametric.constraints.filter(c=>c.source!==dim.id);parametric.dimensions=parametric.dimensions.filter(d=>d.id!==dim.id);updateSolverStatus(result);toast(`圆尺寸约束冲突：${result.conflicts.join(', ')}`);return;}
      ParametricSketch.syncLoop(loop,sketch[loop.view][loop.legacyIndex]);
      const dirty=ParametricSketch.markDirty(parametric,loop.id);incrementalMetrics.lastDirtyMs=dirty.elapsedMs;incrementalMetrics.dirtyLoops=dirty.loops.size;incrementalMetrics.totalLoops=Object.values(parametric.views).flat().length;
    }
    ParametricSketch.evaluateDimensions(parametric);redrawSketch(document.querySelector(`[data-dbox="${loop.view}"] svg`),loop.view);updateSolverStatus();
    toast(`${mode==='reference'?'参考':'驱动'}${kind==='diameter'?'直径 ø':'半径 R'}${target.toFixed(2)} mm`);
  }
  function applyConcentricConstraint() {
    const loop=selectedStableLoop();
    if(!loop||!loop.geometry||loop.geometry.type!=='circle'){toast('请先点选一个圆');return;}
    if(!concentricPickA||concentricPickA.id===loop.id){
      concentricPickA=loop;
      toast('已选第一圆，再点选另一圆后再次点「同心」');
      return;
    }
    if(concentricPickA.view!==loop.view){toast('同心约束需在同一视图内');concentricPickA=null;return;}
    const a=concentricPickA; concentricPickA=null;
    const beforeA=a.vertices.map(v=>[v.x,v.y]);
    const beforeB=loop.vertices.map(v=>[v.x,v.y]);
    const refs=[ParametricSketch.loopRef(a),ParametricSketch.loopRef(loop)];
    const created=ParametricSketch.addConstraint(parametric,'concentric',refs,null,{source:'manual'});
    const result=ParametricSketch.solve(parametric,{loopIds:[a.id,loop.id]});
    if(!result.ok){
      a.vertices.forEach((v,i)=>{v.x=beforeA[i][0];v.y=beforeA[i][1];});
      loop.vertices.forEach((v,i)=>{v.x=beforeB[i][0];v.y=beforeB[i][1];});
      parametric.constraints=parametric.constraints.filter(c=>c.id!==created.id);
      updateSolverStatus(result);toast('同心约束冲突，已回滚');return;
    }
    ParametricSketch.syncLoop(a,sketch[a.view][a.legacyIndex]);
    ParametricSketch.syncLoop(loop,sketch[loop.view][loop.legacyIndex]);
    redrawSketch(document.querySelector(`[data-dbox="${loop.view}"] svg`),loop.view);
    updateSolverStatus(result);toast('同心约束已应用');
  }
  function linkFrontLeftHeightDims() {
    const dims=parametric.dimensions||[];
    const vert=dims.filter(d=>d.type==='verticalDistance'||d.type==='length');
    const byView={front:[],left:[]};
    vert.forEach(d=>{
      const view=(d.refs&&d.refs[0]&&d.refs[0].view)||null;
      if(view==='front'||view==='left') byView[view].push(d);
    });
    if(!byView.front.length||!byView.left.length){
      const mk=view=>{
        const loops=(parametric.views[view]||[]).slice().sort((a,b)=>b.vertices.length-a.vertices.length);
        if(!loops.length) return null;
        const vs=loops[0].vertices; if(vs.length<2) return null;
        let lo=vs[0],hi=vs[0];
        vs.forEach(v=>{if(v.y<lo.y)lo=v; if(v.y>hi.y)hi=v;});
        const refs=[ParametricSketch.pointRef(loops[0],lo),ParametricSketch.pointRef(loops[0],hi)];
        const val=Math.abs(hi.y-lo.y);
        return ParametricSketch.addDimension(parametric,'verticalDistance',refs,val,{mode:'symmetric',symmetric:0},{status:'driving'});
      };
      const df=byView.front[0]||mk('front');
      const dl=byView.left[0]||mk('left');
      if(!df||!dl){toast('主视/左视缺少可用轮廓，无法联动高度');return;}
      byView.front=[df]; byView.left=[dl];
    }
    const master=byView.front[0];
    const val=master.value;
    byView.left.forEach(d=>{
      try{ ParametricSketch.setDimensionValue(parametric,d.id,val); }catch(e){}
      d._linkedWith=master.id; master._linkedWith=d.id;
    });
    const result=ParametricSketch.solve(parametric,{});
    ['front','left'].forEach(k=>{
      (parametric.views[k]||[]).forEach(loop=>{
        if(sketch[k]&&sketch[k][loop.legacyIndex]) ParametricSketch.syncLoop(loop,sketch[k][loop.legacyIndex]);
        const svg=document.querySelector(`[data-dbox="${k}"] svg`); if(svg) redrawSketch(svg,k);
      });
    });
    updateSolverStatus(result);
    toast('已联动主视/左视高度尺寸 → ' + Number(val).toFixed(2) + ' mm');
  }
  function applyEdgeConstraint(type) {
    const loop=selectedStableLoop();if(!loop||!activeSketchEdgeRef){toast('先点选草图边线');return;}
    const before=loop.vertices.map(v=>[v.x,v.y]);
    const perfMode=document.getElementById('solverPerfMode')?.value||'incremental';
    const created=ParametricSketch.addConstraint(parametric,type,[activeSketchEdgeRef],null,{source:'manual'});
    const result=ParametricSketch.solve(parametric,{loopIds:perfMode==='full'?[]:[loop.id]});
    if(!result.ok){loop.vertices.forEach((v,i)=>{v.x=before[i][0];v.y=before[i][1];});parametric.constraints=parametric.constraints.filter(c=>c.id!==created.id);updateSolverStatus(result);toast(`约束冲突：${result.conflicts.length} 项（${result.conflicts.join(', ')}），几何已回滚`);return;}
    ParametricSketch.syncLoop(loop,sketch[loop.view][loop.legacyIndex]);
    const start=performance.now();incrementalMetrics.dirtyLoops=1;incrementalMetrics.totalLoops=Object.values(parametric.views).flat().length;incrementalMetrics.lastDirtyMs=performance.now()-start;incrementalMetrics.lastFullMs=incrementalMetrics.totalLoops*0.08;
    redrawSketch(document.querySelector(`[data-dbox="${loop.view}"] svg`),loop.view);updateSketchHint();updateSolverStatus(result);toast(`${type==='horizontal'?'水平':'垂直'}约束已应用 · DOF ${result.dof} · 增量 ${incrementalMetrics.lastDirtyMs.toFixed(2)}ms / 全量估算 ${incrementalMetrics.lastFullMs.toFixed(2)}ms`);
  }
  function deleteSketchSelection() {
    if(activeSketchVertexId){
      const loop=selectedStableLoop();if(!loop)return;
      const i=loop.vertices.findIndex(v=>v.id===activeSketchVertexId);if(i<0)return;
      if(loop.vertices.length<=3){toast('闭合轮廓至少保留三个顶点');return;}
      loop.vertices.splice(i,1);const arr=sketch[loop.view][loop.legacyIndex];arr.splice(i,1);activeSketchVertexId=null;
      const start=performance.now();const result=ParametricSketch.solve(parametric,{loopIds:[loop.id]});incrementalMetrics.lastDirtyMs=performance.now()-start;incrementalMetrics.dirtyLoops=1;incrementalMetrics.totalLoops=Object.values(parametric.views).flat().length;
      redrawSketch(document.querySelector(`[data-dbox="${loop.view}"] svg`),loop.view);updateSketchHint();updateSolverStatus(result);toast(`仅更新轮廓 ${loop.id} · ${incrementalMetrics.lastDirtyMs.toFixed(2)}ms`);return;
    }
    const loop=selectedStableLoop();if(!loop){toast('先点选草图顶点或边');return;}
    sketch[loop.view].splice(loop.legacyIndex,1);parametric.views[loop.view]=parametric.views[loop.view].filter(l=>l.id!==loop.id);
    parametric.constraints=parametric.constraints.filter(c=>!c.refs.some(r=>r.loopId===loop.id));parametric.dimensions=parametric.dimensions.filter(d=>!d.refs.some(r=>r.loopId===loop.id));
    activeSketchLoopId=null;activeSketchEdgeRef=null;redrawSketch(document.querySelector(`[data-dbox="${loop.view}"] svg`),loop.view);updateSketchHint();updateSolverStatus();toast('已删除草图轮廓');
  }
  /* ---------- 草图运算 ---------- */
  function snapEnabled() {
    const el = document.getElementById('sketchSnap');
    return !el || el.checked;
  }
  function selectedLoopContext() {
    const loop = selectedStableLoop();
    if (!loop) return null;
    const arr = sketch[loop.view] && sketch[loop.view][loop.legacyIndex];
    if (!arr) return null;
    return { loop, arr, view: loop.view, legacyIndex: loop.legacyIndex };
  }
  function refResolves(ref) {
    if (!ref) return false;
    if (ref.kind === 'point') return !!ParametricSketch.resolvePoint(parametric, ref);
    if (ref.kind === 'edge') return !!ParametricSketch.resolveEdge(parametric, ref);
    if (ref.kind === 'loop') return !!(parametric.views[ref.view] || []).find(l => l.id === ref.loopId);
    return true;
  }
  function pruneDanglingRefs() {
    const before = parametric.constraints.length + parametric.dimensions.length;
    parametric.constraints = parametric.constraints.filter(c => (c.refs || []).every(refResolves));
    parametric.dimensions = parametric.dimensions.filter(d => (d.refs || []).every(refResolves));
    return before - (parametric.constraints.length + parametric.dimensions.length);
  }
  function pushLoopPoints(ctx, pts) {
    const record = ctx.loop;
    const oldByPos = new Map();
    record.vertices.forEach(v => oldByPos.set(`${v.x.toFixed(2)},${v.y.toFixed(2)}`, v));
    const next = pts.map(([x, y]) => {
      const hit = oldByPos.get(`${x.toFixed(2)},${y.toFixed(2)}`);
      if (hit) { hit.x = x; hit.y = y; return hit; }
      return { id: `v-${Date.now().toString(36)}-${(Math.random() * 1e6 | 0).toString(36)}`, x, y };
    });
    if (next.length < 3) return false;
    record.vertices = next;
    ctx.arr.length = 0;
    next.forEach(v => ctx.arr.push([v.x, v.y]));
    return true;
  }
  function afterSketchMutation(ctx, label, pruned) {
    redrawSketch(document.querySelector(`[data-dbox="${ctx.view}"] svg`), ctx.view);
    updateSketchHint();
    updateSolverStatus();
    scheduleAutoRebuild();
    const tail = pruned ? ` · 移除 ${pruned} 条失效约束/尺寸` : '';
    toast(`${label}完成 · ${ctx.loop.vertices.length} 点${tail}`);
  }
  function applyVertexOp(label, makePoints, valueId) {
    const ctx = selectedLoopContext();
    if (!ctx) { toast('先在草图中点选轮廓'); return; }
    const idx = ctx.loop.vertices.findIndex(v => v.id === activeSketchVertexId);
    if (idx < 0) { toast('请先点选一个顶点'); return; }
    const v = Number(document.getElementById(valueId).value);
    if (!Number.isFinite(v) || v <= 0) { toast('请输入大于零的数值'); clickTone('error'); return; }
    const next = makePoints(ctx.arr, idx, v);
    if (!next) { toast(`${label}失败：顶点处几何条件不足`); clickTone('error'); return; }
    if (!pushLoopPoints(ctx, next)) { toast(`${label}失败：结果少于三个顶点`); clickTone('error'); return; }
    afterSketchMutation(ctx, label, pruneDanglingRefs());
  }
  function applyEdgeOp(label, makePoints, valueId) {
    const ctx = selectedLoopContext();
    if (!ctx || !activeSketchEdgeRef) { toast('请先点选一条边'); return; }
    const a = ctx.loop.vertices.findIndex(v => v.id === activeSketchEdgeRef.a);
    if (a < 0) { toast('选中边已失效，请重新选择'); return; }
    const v = valueId ? Number(document.getElementById(valueId).value) : 0;
    if (valueId && (!Number.isFinite(v) || v <= 0)) { toast('请输入大于零的数值'); clickTone('error'); return; }
    const next = makePoints(ctx.arr, a, v);
    if (!next) { toast(`${label}失败：该边无法处理`); clickTone('error'); return; }
    if (!pushLoopPoints(ctx, next)) { toast(`${label}失败：结果少于三个顶点`); clickTone('error'); return; }
    activeSketchEdgeRef = null;
    afterSketchMutation(ctx, label, pruneDanglingRefs());
  }
  function addSketchLoop(view, pts, label) {
    const clean = SketchOps.dedupe(pts, 0.3);
    if (!clean) { toast(`${label}失败：结果退化`); clickTone('error'); return null; }
    sketch[view].push(clean);
    const rec = ParametricSketch.attachLoop(parametric, view, clean, sketch[view].length - 1, detectSketchGeometry(clean));
    redrawSketch(document.querySelector(`[data-dbox="${view}"] svg`), view);
    updateSketchHint();
    scheduleAutoRebuild();
    return rec;
  }

  document.getElementById('applyChamferBtn').onclick = () =>
    applyVertexOp('倒角', (loop, i, d) => SketchOps.chamferLoop(loop, i, d), 'opChamfer');
  document.getElementById('applyFilletBtn').onclick = () =>
    applyVertexOp('圆角', (loop, i, r) => SketchOps.filletLoop(loop, i, r, 10), 'opFillet');
  document.getElementById('applyTrimBtn').onclick = () =>
    applyEdgeOp('修剪', (loop, i) => SketchOps.trimEdge(loop, i), null);
  document.getElementById('applyExtendBtn').onclick = () =>
    applyEdgeOp('延伸', (loop, i, d) => SketchOps.extendEdge(loop, i, d), 'opExtend');

  document.getElementById('applyOffsetBtn').onclick = () => {
    const ctx = selectedLoopContext();
    if (!ctx) { toast('先点选轮廓'); return; }
    const d = Number(document.getElementById('opOffset').value);
    if (!Number.isFinite(d) || d === 0) { toast('偏移量不能为零'); clickTone('error'); return; }
    const out = SketchOps.offsetLoop(ctx.arr, d);
    if (!out) { toast('偏移失败：距离过大导致轮廓退化'); clickTone('error'); return; }
    addSketchLoop(ctx.view, out, '偏移');
    toast(`偏移完成 · ${d > 0 ? '向外' : '向内'} ${Math.abs(d)}`);
  };

  document.getElementById('applyMirrorBtn').onclick = () => {
    const ctx = selectedLoopContext();
    if (!ctx) { toast('先点选轮廓'); return; }
    const xs = ctx.arr.map(p => p[0]);
    const axisX = 50; // 视图中心竖直线
    const mirrored = SketchOps.mirrorLoop(ctx.arr, 'v', axisX);
    addSketchLoop(ctx.view, mirrored, '镜像');
    toast(`镜像完成 · 关于 x=${axisX} 竖直中线`);
  };

  document.getElementById('applyArrayBtn').onclick = () => {
    const ctx = selectedLoopContext();
    if (!ctx) { toast('先点选轮廓'); return; }
    const mode = document.getElementById('arrayMode').value;
    const count = Math.max(2, Math.min(24, Math.floor(Number(document.getElementById('opArrayCount').value) || 3)));
    const spacing = Number(document.getElementById('opArraySpacing').value) || 20;
    let opts;
    if (mode === 'circular') {
      const c = SketchOps.centroid(ctx.arr);
      opts = { mode: 'circular', count, cx: c[0], cy: c[1], sweep: Math.PI * 2 };
    } else {
      opts = { mode: 'linear', count, dx: spacing, dy: 0 };
    }
    const copies = SketchOps.arrayLoop(ctx.arr, opts);
    let added = 0;
    copies.forEach((loop, i) => {
      if (i === 0) return; // 第 0 份与本体重合
      if (addSketchLoop(ctx.view, loop, '阵列')) added++;
    });
    if (!added) { toast('阵列未产生新轮廓'); return; }
    toast(`阵列完成 · ${mode === 'circular' ? '圆周' : '线性'} ${added} 份`);
  };

  /* ---------- 自动增量重建 ---------- */
  let autoRebuildTimer = null;
  function scheduleAutoRebuild() {
    const box = document.getElementById('autoRebuild');
    if (!box || !box.checked) return;
    clearTimeout(autoRebuildTimer);
    autoRebuildTimer = setTimeout(() => {
      try { buildFromViews({ incremental: true, silent: true }); }
      catch (e) { console.warn('自动更新模型失败', e); }
    }, 260);
  }

  function updateSketchHint() {
    const el = document.getElementById('sketchHint');
    if (!el) return;
    const parts = ['front', 'left', 'top'].map(k => {
      const n = sketch[k].length;
      if (!n) return null;
      const cls = classifyLoops(sketch[k]);
      const holes = cls.filter(c => c.isHole).length;
      return `${VIEW_LABEL[k]} ${n} 条轮廓${holes ? `（含 ${holes} 孔）` : ''}`;
    }).filter(Boolean);
    el.textContent = parts.length
      ? parts.join(' · ') + ` · DOF ${Math.max(0,Object.values(parametric.views).flat().reduce((n,l)=>n+l.vertices.length*2,0)-parametric.constraints.length)} · 增量 ${incrementalMetrics.lastDirtyMs.toFixed(2)}ms / 全量估算 ${(incrementalMetrics.totalLoops*0.08).toFixed(2)}ms`
      : '在左侧三个框里点击绘制封闭轮廓；Shift+拖动顶点局部编辑。闭合轮廓自动保留稳定 ID。';
    syncSketchViewDots();
    updateSketchCmd();
  }

  /* 草图 SVG 用 meet 保持圆是圆。鼠标要按同样的留白换算，不能再按外框宽高各拉一次。 */
  function sketchSvgPoint(box, clientX, clientY) {
    const svg = box.querySelector('svg') || box;
    const r = svg.getBoundingClientRect();
    const s = Math.min(r.width / 100, r.height / 100);
    if (!(s > 0)) return null;
    const ox = (r.width - 100 * s) / 2;
    const oy = (r.height - 100 * s) / 2;
    return [(clientX - r.left - ox) / s, (clientY - r.top - oy) / s];
  }

  function redrawSketch(svg, k) {
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    let h = `<defs><pattern id="g${k}" width="8" height="8" patternUnits="userSpaceOnUse">
      <path d="M8 0H0V8" fill="none" stroke="#E6E2D8" stroke-width=".4"/></pattern></defs>
      <rect width="100" height="100" fill="url(#g${k})"/>`;

    // 已提交的轮廓：实体用绿、孔用橙
    const cls = classifyLoops(sketch[k]);
    cls.forEach((c,loopIndex) => {
      const col = c.isHole ? '#B4472A' : '#1D4F91';
      const fill = c.isHole ? 'rgba(192,96,58,.06)' : 'rgba(47,106,79,.07)';
      const record=parametric.views[k].find(l=>l.legacyIndex===loopIndex);
      const points=record?record.vertices:c.loop.map(([x,y],i)=>({id:`legacy-${loopIndex}-${i}`,x,y}));
      const isOpenSeg = (c.loop.length < 3) || (record && record.closed === false);
      if (isOpenSeg) {
        h += `<line x1="${c.loop[0][0]}" y1="${c.loop[0][1]}" x2="${c.loop[1][0]}" y2="${c.loop[1][1]}" stroke="${col}" stroke-width=".7" stroke-linecap="round"/>`;
      } else {
        h += `<polygon points="${c.loop.map(p => p.join(',')).join(' ')}" fill="${fill}" stroke="${col}" stroke-width=".55" stroke-linejoin="round"/>`;
      }
      points.forEach((p,i)=>{
        if(isOpenSeg && i>=points.length-1) return; const q=points[isOpenSeg?i+1:(i+1)%points.length], edge=record?ParametricSketch.edgeRef(record,p,q):{id:`e-${i}`,a:p.id,b:q.id};
        const active=activeSketchEdgeRef&&activeSketchEdgeRef.id===edge.id;
        // 选中边：宽底衬 + 亮橙描边，右键/点选一眼可辨
        if(active){
          h += `<line x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}" stroke="#FFB070" stroke-width="7" stroke-linecap="round" opacity=".55" pointer-events="none"/>`;
          h += `<line x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}" stroke="#FF6A00" stroke-width="3.6" stroke-linecap="round" data-edge-id="${edge.id}" data-loop-id="${record?.id||''}" data-a="${p.id}" data-b="${q.id}"/>`;
        } else {
          h += `<line x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}" stroke="transparent" stroke-width="3" data-edge-id="${edge.id}" data-loop-id="${record?.id||''}" data-a="${p.id}" data-b="${q.id}"/>`;
        }
        h += `<circle cx="${p.x}" cy="${p.y}" r="${activeSketchVertexId===p.id?1.6:.75}" fill="${activeSketchVertexId===p.id?'#FF6A00':col}" data-vertex-id="${p.id}" data-loop-id="${record?.id||''}"/>`;
      });
    });
    if(constraintsVisible){
      parametric.constraints.filter(c=>c.refs.some(r=>r.view===k)).forEach((c,i)=>{const y=96-i*4;h+=`<text x="3" y="${y}" font-size="3.2" font-weight="600" fill="#1D4F91">${c.type==='horizontal'?'H':c.type==='vertical'?'V':c.type}</text>`;});
      parametric.dimensions.filter(d=>d.refs.some(r=>r.view===k)).forEach(d=>{const text=`${d.status==='reference'?'(':''}${Number(d.actual??d.value).toFixed(2)}${d.status==='reference'?')':''}`;const color=d.outOfTolerance?'#c02020':d.status==='reference'?'#7d8f82':'#26332c';h+=`<text x="50" y="96" text-anchor="middle" font-size="4" fill="${color}" data-dimension-id="${d.id}">${text}</text>`;});
    }

    // 正在画的（已落点）。下一段预览另画成蓝图蓝虚线。
    if (drawing.key === k && drawing.pts && drawing.pts.length) {
      const d = drawing.pts.map((p, i) => (i ? 'L' : 'M') + p[0] + ',' + p[1]).join(' ');
      h += `<path d="${d}" fill="none" stroke="#B4472A" stroke-width=".6" stroke-dasharray="1.4 .9" pointer-events="none"/>`;
      drawing.pts.forEach(p => { h += `<circle cx="${p[0]}" cy="${p[1]}" r=".8" fill="#B4472A" pointer-events="none"/>`; });
      if (drawing.pts.length >= 3) {
        h += `<circle cx="${drawing.pts[0][0]}" cy="${drawing.pts[0][1]}" r="2.2"
          fill="none" stroke="#B4472A" stroke-width=".55" stroke-dasharray="1 .8" pointer-events="none"/>`;
      }
    }
    if (drawing.key === k && drawing.arc && drawing.arc.length) {
      drawing.arc.forEach(p => { h += `<circle cx="${p[0]}" cy="${p[1]}" r=".8" fill="#B4472A" pointer-events="none"/>`; });
    }
    h += sketchPreviewSvg(k);
    svg.innerHTML = h;
  }

  let sketchPrevRenderer = null;
  function renderPreview3D() {
    const host = document.getElementById('prevWrap');
    if (!host) return;
    const live = objects.filter(o => o.visible);
    if (!live.length) {
      host.innerHTML = '<div class="empty" style="position:absolute;inset:0;display:grid;place-items:center;text-align:center;padding:var(--sp-6);line-height:1.7">画完三个视图后点<br>「由三视图建形」<br>即可在这里看到立体</div>';
      return;
    }
    host.innerHTML = '<canvas></canvas>';
    const cv = host.querySelector('canvas');
    // 关键：不要让 CSS 拉伸 canvas。渲染尺寸和显示尺寸必须一致，
    // 否则宽高比被 CSS 硬拉，物体看起来会被放大/压扁。
    cv.style.cssText = 'display:block;position:absolute;top:0;left:0';
    const w = Math.max(80, host.clientWidth);
    const h = Math.max(80, host.clientHeight);
    if (sketchPrevRenderer) { try { sketchPrevRenderer.dispose(); } catch (e) {} }
    const r = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: false, preserveDrawingBuffer: true });
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.setSize(w, h, true);   // true = 同时更新 canvas 的 CSS 尺寸
    r.setClearColor(0xfaf8f3, 1);

    const sc = new THREE.Scene();
    sc.add(new THREE.HemisphereLight(0xffffff, 0xd5ded3, 1.35));
    const dl = new THREE.DirectionalLight(0xffffff, 1.7); dl.position.set(1, 2, 1.4); sc.add(dl);
    const dl2 = new THREE.DirectionalLight(0xffffff, .55); dl2.position.set(-1, .6, -1); sc.add(dl2);

    const grp = new THREE.Group();
    live.forEach(o => {
      const m = new THREE.Mesh(o.mesh.geometry.clone(), new THREE.MeshStandardMaterial({
        color: 0xfbfcfa, roughness: .82, metalness: 0
      }));
      m.applyMatrix4(o.mesh.matrixWorld);
      grp.add(m);
    });
    sc.add(grp);
    const bb = new THREE.Box3().setFromObject(grp);
    const sp = bb.getBoundingSphere(new THREE.Sphere());
    const c = new THREE.PerspectiveCamera(30, w / h, 1, 8000);
    frameIsoCamera(c, sp, w, h);
    r.render(sc, c);
    sketchPrevRenderer = r;
  }

  /* 三视图比例归一：三框各自 0..100，必须换算成同一把尺 */
  /* ---------- 归一化：所有视图共用一把尺 ----------
     返回 { polys: {front:[loops], left:[loops], top:[loops]}, scale }
     每个视图的 loops 已按「外→内」排序，坐标换成形体坐标系（Y 向上）。
  */
  function normalizeSketch() {
    // 先求所有轮廓（含孔）的总体范围，作为统一缩放基准
    let maxSpan = 1;
    const boxes = {};
    ['front', 'left', 'top'].forEach(k => {
      const loops = (sketch[k] || []).filter(loop => loop && loop.length >= 3);
      if (!loops.length) return;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      loops.forEach(loop => loop.forEach(p => {
        if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
      }));
      boxes[k] = { minX, maxX, minY, maxY };
      maxSpan = Math.max(maxSpan, maxX - minX, maxY - minY);
    });

    let s = sketchScaleLock > 0 ? sketchScaleLock : 70 / maxSpan;
    if (sketchScaleLock > 0) {
      // 溢出保护：锁定比例下若有坐标超出安全盒，放弃锁定重新求解
      const limit = 300;
      let worst = 0;
      ['front', 'left', 'top'].forEach(k => {
        const b = boxes[k]; if (!b) return;
        const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
        worst = Math.max(worst, Math.abs(b.minX - cx) * s, Math.abs(b.maxX - cx) * s,
          Math.abs(b.minY - cy) * s, Math.abs(b.maxY - cy) * s);
      });
      if (worst > limit) { sketchScaleLock = 0; s = 70 / maxSpan; }
    }
    if (!sketchScaleLock) sketchScaleLock = s;
    const out = {};
    ['front', 'left', 'top'].forEach(k => {
      const loops = (sketch[k] || []).filter(loop => loop && loop.length >= 3);
      if (!loops.length || !boxes[k]) return;
      const b = boxes[k];
      const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;

      // 按嵌套深度排序：浅的（外轮廓）在前，深的（孔）在后
      const cls = classifyLoops(loops).map(c => {
        const pts = c.loop.map(p => [(p[0] - cx) * s, -(p[1] - cy) * s]);
        return { pts, depth: c.depth, isHole: c.isHole, area: Math.abs(signedArea(pts)) };
      }).sort((a, b2) => a.depth - b2.depth || b2.area - a.area);

      out[k] = cls.map(c => c.pts);
    });
    return { polys: out, scale: s };
  }

  /* ============================================================
     11c. 建形策略
     ------------------------------------------------------------
     实测结论（用带孔板验证过）：
       两个视图都带孔、直接求交 → genus 2，两个方向的孔都打通，体积接近理论值
       只保留主视图孔 + 其余视图切外形 → genus 0，孔被封死

     所以正确做法就是「各视图都带孔、直接求交」：
       主视图的孔沿 Z 贯通、左视图的孔沿 X 贯通，
       求交后两个方向都保留 —— 这正是三角投影的语义。

     唯一需要注意：拉伸跨度必须远大于形体尺寸，
     否则交互方向会被另一视图的边界截断（曾把圆孔打成槽）。
     ============================================================ */
  function planBuild(norm) {
    const info = ['front', 'left', 'top'].map(k => {
      const loops = norm.polys[k] || [];
      if (!loops.length) return null;
      const cls = classifyLoops(sketch[k] || []);
      const holes = cls.filter(c => c.isHole).length;
      return { k, loops, holes };
    }).filter(Boolean);
    if (!info.length) return null;
    // 按 主 > 左 > 俯 的顺序求交，结果稳定
    const order = { front: 0, left: 1, top: 2 };
    info.sort((a, b) => order[a.k] - order[b.k]);
    return { info };
  }

  /* 按视图缓存拉伸体：只有该视图轮廓变化时才重新拉伸，其余直接复用。
     manifold 布尔不消耗输入实体，因此缓存可以被多次求交复用。 */
  const extrudeCache = { front: null, left: null, top: null, sig: { front: '', left: '', top: '' } };
  /* 前缀求交缓存：按 front → ∩left → ∩top 的固定顺序保存中间结果。
     只改动最后一个视图时，前面的求交结果可直接复用。 */
  const stageCache = { solids: [null, null, null], sig: ['', '', ''] };
  let lastBuildStats = { extrudeMs: 0, intersectMs: 0, reused: 0, total: 0, incremental: false };

  function clearExtrudeCache() {
    for (const k of ['front', 'left', 'top']) {
      try { if (extrudeCache[k] && extrudeCache[k].delete) extrudeCache[k].delete(); } catch (e) {}
      extrudeCache[k] = null; extrudeCache.sig[k] = '';
    }
    for (let i = 0; i < stageCache.solids.length; i++) {
      try { if (stageCache.solids[i] && stageCache.solids[i].delete) stageCache.solids[i].delete(); } catch (e) {}
      stageCache.solids[i] = null; stageCache.sig[i] = '';
    }
  }
  function cachedExtrude(view, loops, span) {
    const sig = JSON.stringify(loops) + '@' + span;
    if (extrudeCache[view] && extrudeCache.sig[view] === sig) {
      return { solid: extrudeCache[view], reused: true };
    }
    try { if (extrudeCache[view] && extrudeCache[view].delete) extrudeCache[view].delete(); } catch (e) {}
    const made = Solid.fromPolygon(loops, view, span);
    extrudeCache[view] = made; extrudeCache.sig[view] = sig;
    return { solid: made, reused: false };
  }

  function buildFromViews(opts = {}) {
    if (!Solid.ready) { toast('几何内核还在加载…'); return null; }
    if (typeof SketchOps === 'undefined') { toast('草图模块未加载'); return null; }
    const incremental = !!opts.incremental;
    const silent = !!opts.silent;

    const norm = normalizeSketch();
    const plan = planBuild(norm);
    if (!plan) { if (!silent) toast('先在左侧视图里画出封闭轮廓'); return null; }

    const t0 = performance.now();
    const perfMode=document.getElementById('solverPerfMode')?.value||'incremental';
    const dirtyInfo=perfMode==='incremental'&&activeSketchLoopId?ParametricSketch.markDirty(parametric,activeSketchLoopId):null;
    const fullStart=performance.now();

    // 拉伸跨度：必须远大于形体尺寸。
    // 实测：跨度不够时，别的视图的孔会在拉伸方向上被截断，
    // 两个孔无法真正交叉（曾只得到 genus 1 而不是 genus 3）。
    // 取所有视图最大尺寸的 10 倍，保证每个方向的穿孔都远超其余方向的厚度。
    const allSpan = (() => {
      let mn = Infinity, mx = -Infinity;
      plan.info.forEach(i => i.loops.forEach(loop => loop.forEach(p => {
        mn = Math.min(mn, p[0], p[1]);
        mx = Math.max(mx, p[0], p[1]);
      })));
      return mx - mn;
    })();
    // 规范化后的草图坐标被压到约 ±70 的单位盒内，跨度取固定值即可远大于几何，
    // 同时保证跨次构建稳定 —— 否则 SPAN 抖动会让所有视图的缓存签名一起失效。
    const SPAN = Math.max(1200, allSpan * 10);
    // 调试落点：这几项对不上就说明加载了旧代码
    document.body.dataset.span = String(SPAN);
    document.body.dataset.plan = plan.info.map(i => `${i.k}:${i.loops.length}L/${i.holes}H`).join(',');

    if (!incremental) clearExtrudeCache();

    let solid = null;
    const usedHoles = [];
    const stats = { extrudeMs: 0, intersectMs: 0, reused: 0, total: plan.info.length, incremental };
    try {
      // 各视图都带孔，依次求交 —— 每个方向的孔都沿自己的拉伸轴贯通，
      // 求交后多方向的孔同时保留（实测 genus 与理论一致）
      for (const item of plan.info) {
        const te = performance.now();
        const got = cachedExtrude(item.k, item.loops, SPAN);
        const s = got.solid;
        stats.extrudeMs += performance.now() - te;
        if (got.reused) stats.reused++;
        if (!s) {
          if (!silent) toast(`${VIEW_LABEL[item.k]} 拉伸失败：轮廓可能自交或面积为 0`);
          return null;
        }
        if (item.holes) usedHoles.push(`${VIEW_LABEL[item.k]} ${item.holes} 孔`);
        const ti = performance.now();
        const stageIdx = stats.stageIndex = (stats.stageIndex || 0) + 1;
        const prefixSig = (stats.prefixSig || '') + '|' + item.k + ':' + extrudeCache.sig[item.k];
        stats.prefixSig = prefixSig;
        // 只有第一段是纯拉伸，不单独缓存；后续段按签名复用前缀求交结果
        if (stageIdx > 1 && stageCache.solids[stageIdx - 1] && stageCache.sig[stageIdx - 1] === prefixSig) {
          solid = stageCache.solids[stageIdx - 1];
          stats.reusedStages = (stats.reusedStages || 0) + 1;
        } else {
          const built = solid ? Solid.boolean(solid, s, 'intersect') : s;
          if (solid) stats.intersectCount = (stats.intersectCount || 0) + 1;
          if (stageIdx > 1) {
            if (stageCache.solids[stageIdx - 1] && stageCache.solids[stageIdx - 1].delete) stageCache.solids[stageIdx - 1].delete();
            stageCache.solids[stageIdx - 1] = built;
            stageCache.sig[stageIdx - 1] = prefixSig;
          }
          solid = built;
        }
        stats.intersectMs += performance.now() - ti;
        if (!solid) { if (!silent) toast('求交结果为空：检查各视图轮廓是否对得上'); return null; }
      }
    } catch (e) {
      if (!silent) toast('建形失败：' + e.message);
      return null;
    }
    if (!solid) { if (!silent) toast('结果为空：检查孔是否完全落在外轮廓内'); return null; }
    lastBuildStats = stats;

    // 还原归一化比例：normalizeSketch 把草图压到 ~70 单位盒，建形后必须乘回 1/scale，
    // 否则零件尺寸与草图标注（mm）对不上。只缩放最终实体，缓存中间体保持归一化供复用。
    const restore = 1 / (norm.scale || 1);
    if (Math.abs(restore - 1) > 1e-9) {
      const scaled = Solid.transform(solid, new THREE.Matrix4().makeScale(restore, restore, restore));
      if (scaled) solid = scaled;
    }

    const geo = Solid.toGeometry(solid);
    const mesh = new THREE.Mesh(geo, MAT);
    const rec = {
      id: uid(), kind: 'csg',
      name: `由视图建形 · ${plan.info.length} 视图${usedHoles.length ? ' · ' + usedHoles.join(' ') : ''}`,
      params: {}, solid, mesh, visible: true, isResult: true
    };
    rec._baseSolid = solid;
    rec._sketchSnapshot = {
      front: (sketch.front || []).map(l => l.map(p2 => p2.slice())),
      left: (sketch.left || []).map(l => l.map(p2 => p2.slice())),
      top: (sketch.top || []).map(l => l.map(p2 => p2.slice())),
      scale: norm.scale
    };
    mesh.userData.rec = rec;
    objects.push(rec);
    scene.add(mesh);

    geo.computeBoundingBox();
    mesh.position.y = -geo.boundingBox.min.y;
    syncSolidTransform(rec);

    pushHistory();
    select(rec.id);
    refreshAll();

    const st = Solid.stats(solid);
    const t = msText(performance.now() - t0);
    incrementalMetrics.lastFullMs=performance.now()-fullStart;
    incrementalMetrics.lastExtrudeMs=stats.extrudeMs;
    incrementalMetrics.lastIntersectMs=stats.intersectMs;
    incrementalMetrics.reusedViews=stats.reused;
    incrementalMetrics.lastDirtyMs=dirtyInfo?dirtyInfo.elapsedMs:incrementalMetrics.lastDirtyMs;
    incrementalMetrics.dirtyLoops=dirtyInfo?dirtyInfo.loops.size:incrementalMetrics.totalLoops;
    incrementalMetrics.totalLoops=Object.values(parametric.views).flat().length;
    const reuseNote=stats.reused?` · 复用 ${stats.reused}/${stats.total} 视图拉伸`:` · 全量拉伸 ${stats.total} 视图`;
    if(!silent) toast(`建形完成 · ${st.tri} 面 · ${st.genus} 通孔 · ${t}${reuseNote}`);
    document.body.dataset.buildstats=JSON.stringify({extrude:+stats.extrudeMs.toFixed(2),intersect:+stats.intersectMs.toFixed(2),reused:stats.reused,total:stats.total,reusedStages:stats.reusedStages||0,intersectCount:stats.intersectCount||0,incremental});
    updateSolverStatus();
    setTimeout(() => verifyBuild(rec, st), 60);
    return rec;
  }

  /* ============================================================
     11b. 回投影比对
     ------------------------------------------------------------
     把建出来的实体重新投影成三视图，和用户画的三条轮廓叠加。
     凡是「投影里没有、但用户画了」或「投影里有、但用户没画」的地方，
     就是求交失败的位置 —— 这是三向拉伸法唯一可靠的验收方式。
     ============================================================ */
  function verifyBuild(rec, st) {
    const host = document.getElementById('fromWrapHost');
    if (!host) return;

    // 用结果实体单独跑一次 HLR
    rec.mesh.updateWorldMatrix(true, false);
    let res = null;
    try {
      res = HLR.run([rec.mesh], getProjectionViews(), { N: 640, pad: 0.04 });
    } catch (e) {
      toast('回投影失败：' + e.message);
      return;
    }
    if (!res) return;

    // 在三个 dbox 上叠加投影线
    const snap = rec._sketchSnapshot;
    const report = [];

    ['front', 'left', 'top'].forEach(k => {
      const box = document.querySelector(`[data-dbox="${k}"]`);
      if (!box) return;
      const svg = box.querySelector('svg');
      const out = res[k];
      const loops = snap[k] || [];
      if (!out || !loops.length) return;

      const view = VIEWS[k];
      // 草图 1 单位 = 1 mm（建形时缩放会抵消）。投影按真实毫米对齐到草图中心，
      // 不再把投影拉满草图包围盒，否则圆会被拉变形、尺寸差也被盖住。
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      const verts = [];
      loops.forEach(l => l.forEach(p => {
        if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
        verts.push(p);
      }));
      const wb = (res._verts && HLR.boundsOf) ? HLR.boundsOf(res._verts, view) : null;
      const projW = wb ? wb.su : 0;
      const projH = wb ? wb.sv : 0;
      const sketchW = maxX - minX;
      const sketchH = maxY - minY;
      const scx = (minX + maxX) / 2, scy = (minY + maxY) / 2;
      const pcx = wb ? (wb.u0 + wb.u1) / 2 : 0;
      const pcy = wb ? (wb.v0 + wb.v1) / 2 : 0;
      const mapPt = (p) => {
        const u = p[view.hx] * (view.flipH || 1);
        const v = p[view.hy] * (view.flipV || 1);
        return [scx + (u - pcx), scy - (v - pcy)];
      };

      const mapped = [];
      let ghost = '';
      out.segs.forEach(s => {
        const a = mapPt(s.a), b = mapPt(s.b);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) return;
        mapped.push([a, b]);
        ghost += `<path d="M${a[0].toFixed(2)},${a[1].toFixed(2)} L${b[0].toFixed(2)},${b[1].toFixed(2)}"/>`;
      });

      let contour = 0;
      verts.forEach(p => {
        let best = Infinity;
        for (let i = 0; i < mapped.length; i++) {
          const d = pointSegDist(p, mapped[i][0], mapped[i][1]);
          if (d < best) best = d;
        }
        if (best < Infinity && best > contour) contour = best;
      });
      const dW = Math.abs(projW - sketchW);
      const dH = Math.abs(projH - sketchH);
      const dev = Math.max(contour, dW, dH);
      report.push({ k, dev, dW, dH, contour });

      const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      overlay.setAttribute('class', 'ghost');
      overlay.innerHTML = `<g fill="none" stroke="#1D4F91" stroke-width=".32" opacity=".85">${ghost}</g>`;
      svg.appendChild(overlay);
    });

    const worst = report.reduce((m, r) => Math.max(m, r.dev || 0), 0);
    const bits = report.map(r => `${VIEW_LABEL[r.k] || r.k} ${r.dev.toFixed(1)} mm（宽差 ${r.dW.toFixed(1)} / 高差 ${r.dH.toFixed(1)}）`);

    // 底部状态
    const el = document.getElementById('sketchHint');
    if (el) {
      el.innerHTML = `<span style="color:#1D4F91">✓ 建形完成</span> · ${st.tri} 面 · 体积 ${Math.round(st.volume)} mm³` +
        (st.genus ? ` · ${st.genus} 个通孔` : ' · 无通孔') +
        ` · 回投影最大偏差 <b>${worst.toFixed(2)} mm</b>` +
        (bits.length ? ` · ${bits.join(' · ')}` : '');
    }
    let reuseInfo='';
    try{
      const bs=JSON.parse(document.body.dataset.buildstats||'{}');
      if(bs&&bs.total) reuseInfo=` · ${bs.reused?`复用 ${bs.reused}/${bs.total} 视图拉伸`:`全量拉伸 ${bs.total} 视图`} · ${bs.extrude.toFixed(2)}ms`;
    }catch(e){}
    toast(`回投影最大偏差 ${worst.toFixed(2)} mm · 体积 ${Math.round(st.volume)} mm³ · ${st.genus} 个通孔${reuseInfo}`);
  }

  function pointSegDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
  }

  document.getElementById('buildBtn').onclick = buildFromViews;
  document.getElementById('addSketchDimensionBtn').onclick = addSelectedDimension;
  const diaBtn=document.getElementById('addCircleDiameterBtn'); if(diaBtn) diaBtn.onclick=()=>addCircleDim('diameter');
  const radBtn=document.getElementById('addCircleRadiusBtn'); if(radBtn) radBtn.onclick=()=>addCircleDim('radius');
  const concBtn=document.getElementById('constrainConcentricBtn'); if(concBtn) concBtn.onclick=applyConcentricConstraint;
  const linkH=document.getElementById('linkViewHeightBtn'); if(linkH) linkH.onclick=linkFrontLeftHeightDims;
  document.getElementById('constrainHorizontalBtn').onclick = () => applyEdgeConstraint('horizontal');
  document.getElementById('constrainVerticalBtn').onclick = () => applyEdgeConstraint('vertical');
  document.getElementById('toggleConstraintsBtn').onclick = e => { constraintsVisible=!constraintsVisible; e.currentTarget.textContent=constraintsVisible?'隐藏约束':'显示约束'; ['front','left','top'].forEach(k=>redrawSketch(document.querySelector(`[data-dbox="${k}"] svg`),k)); };
  document.getElementById('deleteSketchElementBtn').onclick = () => { pushSketchHistory(); deleteSketchSelection(); };
  const sketchUndoBtn = document.getElementById('sketchUndoBtn');
  if (sketchUndoBtn) { sketchUndoBtn.disabled = sketchHistory.length === 0; sketchUndoBtn.onclick = undoSketchStep; }
  document.getElementById('sketchTool').onchange=e=>{
    drawingTool=e.target.value;
    drawing={key:null,pts:[],arc:[]};
    clearSketchLen();
    syncCircleModeUi();
    ['front','left','top'].forEach(k=>{
      const svg=document.querySelector('[data-dbox="'+k+'"] svg');
      if(svg) redrawSketch(svg,k);
    });
    updateSketchCmd();
    toast(`草图工具：${e.target.selectedOptions[0].text}`);
  };
  const circleModeSel=document.getElementById('circleMode');
  if(circleModeSel) circleModeSel.onchange=e=>{
    circleMode=e.target.value==='diameter'?'diameter':'center';
    updateSketchCmd();
    if(drawing.key){
      const svg=document.querySelector('[data-dbox="'+drawing.key+'"] svg');
      if(svg) redrawSketch(svg, drawing.key);
    }
  };

  document.getElementById('coneBtn').onclick = () => {
    // 带孔板：主视图给出板的长×高和孔径，左视图给出宽和同位置的孔
    // 两个视图的外框高度一致（80..20），孔心高度也一致，交集就是干净的一块带孔板
    sketch.front = [
      [[22, 84], [78, 84], [78, 16], [22, 16]],
      circlePts(50, 50, 15, 32)
    ];
    parametric.views.front=[];parametric.constraints=[];parametric.dimensions=[];
    sketch.front.forEach((l,i)=>ParametricSketch.attachLoop(parametric,'front',l,i));
    sketch.left = [
      [[32, 84], [68, 84], [68, 16], [32, 16]],
      circlePts(50, 50, 15, 32)
    ];
    parametric.views.left=[];sketch.left.forEach((l,i)=>ParametricSketch.attachLoop(parametric,'left',l,i));
    ['front', 'left'].forEach(k =>
      redrawSketch(document.querySelector(`[data-dbox="${k}"] svg`), k));
    updateSketchHint();
    toast('已填入带孔板示例：φ 通孔，主视图与左视图孔位对应');
  };
  document.getElementById('clearDraw').onclick = () => {
    pushSketchHistory();
    sketch.front = []; sketch.left = []; sketch.top = [];
    parametric.views={front:[],left:[],top:[]};parametric.constraints=[];parametric.dimensions=[];parametric.dependency={edges:[]};
    activeSketchLoopId=null;activeSketchVertexId=null;activeSketchEdgeRef=null;
    clearExtrudeCache();
    releaseSketchScaleLock();
    drawing = { key: null, pts: [] };
    ['front', 'left', 'top'].forEach(k =>
      redrawSketch(document.querySelector(`[data-dbox="${k}"] svg`), k));
    updateSketchHint();
    toast('草图已清空');
  };

  /* ============================================================
     12. 形体库 / 工具栏
     ============================================================ */
  const lib = document.getElementById('shapeLib');
  SHAPES.forEach(s => {
    const b = document.createElement('div');
    b.className = 'shape';
    b.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${s.icon}</svg><span>${s.name}</span>`;
    b.onclick = () => {
      const p = Object.assign({}, DEFAULT_PARAMS[s.key]);
      const rec = addObject(s.key, p);
      if (rec) toast(`已加入${s.name} ${describeParams(s.key, p)}`);
    };
    lib.appendChild(b);
  });

  /* ---------- 工程特征面板 ---------- */
  const FEATURES = [
    { key: 'hole', name: '孔', op: 'subtract' },
    { key: 'countersinkCyl', name: '沉孔', op: 'subtract' },
    { key: 'counterbore', name: '沉头孔', op: 'subtract' },
    { key: 'keyway', name: '键槽', op: 'subtract' },
    { key: 'step', name: '台阶', op: 'subtract' },
    { key: 'chamfer', name: '倒角', op: 'subtract' },
    { key: 'fillet', name: '圆角', op: 'subtract' },
    { key: 'rib', name: '加强筋', op: 'union' }
  ];

  function syncFeatureTarget() {
    const sel = document.getElementById('featureTarget');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = objects.map((o, i) =>
      `<option value="${o.id}">${String(i + 1).padStart(2, '0')} ${o.name}</option>`).join('') || '<option value="">（无物体）</option>';
    if (prev && objects.some(o => o.id === prev)) sel.value = prev;
    else if (activeId) sel.value = activeId;
  }

  function featureParams(kind) {
    const num = (id, d) => { const v = parseFloat(document.getElementById(id).value); return Number.isFinite(v) ? v : d; };
    // 位置三项留空时交给相对定位；填了才当作显式坐标。
    const raw = id => { const el = document.getElementById(id); return el && el.value.trim() !== '' ? parseFloat(el.value) : NaN; };
    const px = raw('ftX'), py = raw('ftY'), pz = raw('ftZ');
    const hasXZ = Number.isFinite(px) && Number.isFinite(pz);
    const pos = hasXZ ? [px, Number.isFinite(py) ? py : NaN, pz] : undefined;
    const dia = num('ftDia', 12);
    const depth = num('ftDepth', 60);
    const headDia = num('ftHeadDia', 22);
    const headDepth = num('ftHeadDepth', 8);
    const edge = num('ftEdge', 4);
    const lenInput = num('ftLen', 30);
    const axisEl = document.getElementById('ftAxis');
    const axisRaw = axisEl && axisEl.value ? axisEl.value : 'y';
    const axis = axisRaw === 'x' || axisRaw === 'z' ? axisRaw : 'y';

    // 只带该特征真正用到的参数，避免不同特征互相污染
    switch (kind) {
      case 'hole':
        return { dia, depth, axis, pos };
      case 'counterbore':
      case 'countersinkCyl':
        return { dia, depth, headDia, headDepth, axis, pos };
      case 'keyway':
        return { len: lenInput, width: Math.max(1, edge), depth: Math.max(1, edge * 1.5), shaftR: dia, pos };
      case 'step':
        return { len: lenInput, width: Math.max(1, edge * 4), depth: Math.max(1, edge * 2), pos };
      case 'chamfer':
        return { size: Math.max(0.5, edge), length: lenInput, pos };
      case 'fillet':
        return { radius: Math.max(0.5, edge), length: lenInput, pos };
      case 'rib':
        return { len: lenInput, h: Math.max(1, edge * 4), thickness: Math.max(1, edge), pos };
      default:
        return { dia, depth, headDia, headDepth, size: edge, radius: edge, length: lenInput, len: lenInput, pos };
    }
  }

  /* ---------- 模型修复 ---------- */
  const repairState = { last: null, overlay: null };

  function syncRepairTarget() {
    const sel = document.getElementById('repairTarget');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = objects.map(function (o, i) {
      return '<option value="' + o.id + '">' + String(i + 1).padStart(2, '0') + ' ' + o.name + '</option>';
    }).join('') || '<option value="">（无物体）</option>';
    if (prev && objects.some(function (o) { return o.id === prev; })) sel.value = prev;
    else if (activeId) sel.value = activeId;
  }

  /* 从对象的 solid 取网格数据（用于诊断） */
  function meshOfObject(o) {
    if (o && o.brokenMesh) return { positions: o.brokenMesh.positions.slice(), indices: o.brokenMesh.indices.slice() };
    if (!o || !o.solid) return null;
    const m = Solid.meshOf(o.solid);
    const nv = m.vertProperties.length / m.numProp;
    const pos = new Array(nv * 3);
    for (let i = 0; i < nv; i++) {
      pos[i * 3] = m.vertProperties[i * m.numProp];
      pos[i * 3 + 1] = m.vertProperties[i * m.numProp + 1];
      pos[i * 3 + 2] = m.vertProperties[i * m.numProp + 2];
    }
    return { positions: pos, indices: Array.from(m.triVerts) };
  }

  function fmtReport(rep, extra) {
    const lines = [];
    lines.push('顶点：' + rep.vertices.toLocaleString());
    lines.push('三角面：' + rep.triangles.toLocaleString());
    lines.push('开放边：' + rep.openEdges);
    lines.push('非流形边：' + rep.nonManifoldEdges);
    if (rep.duplicateVertices) lines.push('重复点：' + rep.duplicateVertices);
    if (rep.degenerateFaces) lines.push('退化面：' + rep.degenerateFaces);
    if (rep.components > 1) lines.push('连通块：' + rep.components);
    if (rep.selfIntersections !== null && rep.selfIntersections !== undefined) {
      lines.push('自交：' + (rep.selfIntersections < 0 ? '检查超时' : rep.selfIntersections));
    }
    lines.push('体积：' + rep.volume.toFixed(1) + ' mm³');
    lines.push('单位：' + rep.unit);
    lines.push('状态：' + (rep.usable ? '可用于布尔' : rep.reason));
    if (extra) lines.push('—');
    if (extra) lines.push(extra);
    return lines.join('\n');
  }

  function runCheck() {
    const sel = document.getElementById('repairTarget');
    const o = sel && getObj(sel.value);
    if (!o) { toast('先选中一个物体'); return; }
    const mesh = meshOfObject(o);
    if (!mesh) { toast('这个物体没有网格数据'); return; }
    const wantSelfInt = !!(document.getElementById('repShowSelfInt') && document.getElementById('repShowSelfInt').checked);
    const analysis = MeshRepair.analyze(mesh, { selfIntersect: wantSelfInt });
    if (wantSelfInt) {
      const si = MeshRepair.detectSelfIntersections(mesh);
      analysis.selfIntersections = si.count;
      repairState.selfIntPairs = si.pairs;
    } else {
      repairState.selfIntPairs = null;
    }
    const rep = MeshRepair.report(analysis, { unit: 'mm' });
    repairState.last = { objectId: o.id, mesh, analysis, report: rep };
    const out = document.getElementById('repairReport');
    if (out) out.textContent = fmtReport(rep);
    drawRepairOverlay(o, analysis);
    toast('检查完成 · ' + (rep.usable ? '拓扑完好，可用于布尔' : rep.reason));
  }

  function runAutoRepair() {
    const sel = document.getElementById('repairTarget');
    const o = sel && getObj(sel.value);
    if (!o) { toast('先选中一个物体'); return; }
    const mesh = meshOfObject(o);
    if (!mesh) { toast('这个物体没有网格数据'); return; }

    const scaleSel = document.getElementById('repUnit');
    const scale = scaleSel ? parseFloat(scaleSel.value) : 1;
    const simp = parseFloat(document.getElementById('repSimplify').value) || 0;
    const remeshEdge = parseFloat(document.getElementById('repRemesh').value) || 0;

    const t0 = performance.now();
    let res;
    try {
      res = MeshRepair.repair(mesh, {
        weld: true, removeDegenerate: true, removeNonManifold: true,
        unifyNormals: true, fillHoles: true,
        scale: Number.isFinite(scale) ? scale : 1,
        simplifyRatio: simp > 0 ? simp : 0,
        simplifyMethod: (document.getElementById('repSimplifyMethod') || {}).value || 'qem',
        remeshEdge: remeshEdge > 0 ? remeshEdge : 0
      });
    } catch (e) {
      failToast('修复失败：' + e.message, [o]);
      return;
    }

    // 用修复后的网格重建实体
    let solid;
    try {
      solid = Solid.fromMesh(res.mesh.positions, res.mesh.indices);
      if (!solid) throw new Error('修复后的网格仍无法生成实体');
    } catch (e) {
      const rep = MeshRepair.report(res.after, { unit: 'mm' });
      const out = document.getElementById('repairReport');
      if (out) out.textContent = fmtReport(rep, '修复步骤：' + res.steps.join(' / '));
      try { drawRepairOverlay(o, res.after); } catch (_) {}
      failToast('修复后仍不可用：' + e.message + '（开放边 ' + res.after.openEdges.length + '）', [o]);
      return;
    }

    const old = o._baseSolid;
    const oldOwned = o._ownedSolid;
    o.solid = solid;
    o._baseSolid = solid;
    o._ownedSolid = null;
    try { if (oldOwned && oldOwned !== old && oldOwned.delete) oldOwned.delete(); } catch (e) {}
    try { if (old && old !== solid && old.delete) old.delete(); } catch (e) {}

    const geo = Solid.toGeometry(solid);
    o.mesh.geometry.dispose();
    o.mesh.geometry = geo;

    delete o.brokenMesh;
    const rep = MeshRepair.report(res.after, { unit: 'mm' });
    repairState.last = { objectId: o.id, mesh: res.mesh, analysis: res.after, report: rep };
    const out = document.getElementById('repairReport');
    if (out) out.textContent = fmtReport(rep, '修复步骤：' + res.steps.join(' / '));
    clearRepairOverlay();
    pushHistory();
    refreshAll();
    clearFailureMark();
    const ms = Math.round(performance.now() - t0);
    toast('修复完成 · ' + res.steps.length + ' 步 · ' + res.after.triangleCount.toLocaleString() + ' 面 · ' + ms + 'ms');
    clickTone('success');
  }

  /* 在视图上叠出开放边 / 非流形边 */
  function clearRepairOverlay() {
    if (repairState.overlay) {
      scene.remove(repairState.overlay);
      repairState.overlay.traverse(function (c) {
        if (c.geometry) c.geometry.dispose();
        if (c.material) c.material.dispose();
      });
      repairState.overlay = null;
    }
  }

  function drawRepairOverlay(o, analysis) {
    clearRepairOverlay();
    const showOpen = document.getElementById('repShowOpen');
    const showNM = document.getElementById('repShowNonManifold');
    const wantOpen = !showOpen || showOpen.checked;
    const wantNM = !showNM || showNM.checked;
    if ((!wantOpen || !analysis.openEdges.length) && (!wantNM || !analysis.nonManifoldEdges.length)) return;

    const p = analysis.welded.positions;
    const group = new THREE.Group();
    group.userData.isRepairOverlay = true;

    const build = function (edges, color) {
      if (!edges.length) return;
      const segs = [];
      edges.forEach(function (e) {
        segs.push(p[e.a * 3], p[e.a * 3 + 1], p[e.a * 3 + 2]);
        segs.push(p[e.b * 3], p[e.b * 3 + 1], p[e.b * 3 + 2]);
      });
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
      const mat = new THREE.LineBasicMaterial({ color: color, linewidth: 2 });
      group.add(new THREE.LineSegments(g, mat));
    };
    if (wantOpen) build(analysis.openEdges, 0xd9534f);
    if (wantNM) build(analysis.nonManifoldEdges, 0xb07cd6);
    // 自交面：把涉及的三角形边描成橙色
    const showSI = document.getElementById('repShowSelfInt');
    if (showSI && showSI.checked && repairState.selfIntPairs && repairState.selfIntPairs.length) {
      const tris = new Set();
      repairState.selfIntPairs.slice(0, 400).forEach(function (pair) { tris.add(pair.t1); tris.add(pair.t2); });
      const segs = [];
      tris.forEach(function (t) {
        for (let k = 0; k < 3; k++) {
          const a = analysis.welded.indices[t * 3 + k];
          const b = analysis.welded.indices[t * 3 + ((k + 1) % 3)];
          segs.push(p[a * 3], p[a * 3 + 1], p[a * 3 + 2], p[b * 3], p[b * 3 + 1], p[b * 3 + 2]);
        }
      });
      if (segs.length) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
        group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xe8973a })));
      }
    }

    o.mesh.updateWorldMatrix(true, false);
    group.applyMatrix4(o.mesh.matrixWorld);
    scene.add(group);
    repairState.overlay = group;
  }

  /* 单项修复按钮 */
  function repairSingle(action) {
    const sel = document.getElementById('repairTarget');
    const o = sel && getObj(sel.value);
    if (!o) { toast('先选中一个物体'); return; }
    const mesh = meshOfObject(o);
    if (!mesh) { toast('这个物体没有网格数据'); return; }

    let out = null, label = '';
    try {
      if (action === 'weld') {
        const w = MeshRepair.weldVertices(mesh, 1e-6);
        out = { positions: w.positions, indices: w.indices };
        label = '合并重复点 -' + w.removed;
      } else if (action === 'degenerate') {
        const r = MeshRepair.removeDegenerate(mesh);
        out = { positions: r.positions, indices: r.indices };
        label = '删除退化面 -' + r.removed;
      } else if (action === 'normals') {
        const u = MeshRepair.unifyNormals(mesh);
        out = { positions: u.positions, indices: u.indices };
        label = '统一法线 翻' + u.flipped;
      } else if (action === 'nonmanifold') {
        const r = MeshRepair.removeNonManifold(mesh);
        out = { positions: r.positions, indices: r.indices };
        label = '删除非流形面 -' + r.removed;
      } else if (action === 'holes') {
        const f = MeshRepair.fillHoles(mesh);
        out = { positions: f.positions, indices: f.indices };
        label = '补洞 ' + f.holes + ' 处 +' + f.added + ' 面';
      } else if (action === 'simplify') {
        const ratio = Math.max(0.1, parseFloat(document.getElementById('repSimplify').value) || 0.5);
        const method = (document.getElementById('repSimplifyMethod') || {}).value || 'qem';
        const r = method === 'qem'
          ? MeshRepair.simplifyQEM(mesh, { ratio: ratio })
          : MeshRepair.simplify(mesh, { ratio: ratio });
        out = { positions: r.positions, indices: r.indices };
        label = (method === 'qem' ? 'QEM 简化' : '体素简化') + ' → ' + r.triangles + ' 面';
      } else if (action === 'remesh') {
        const edge = Math.max(0.5, parseFloat(document.getElementById('repRemesh').value) || 2);
        const r = MeshRepair.remesh(mesh, { targetEdge: edge });
        out = { positions: r.positions, indices: r.indices };
        label = '重网格化 → ' + r.triangles + ' 面';
      }
    } catch (e) {
      failToast('修复失败：' + e.message, [o]);
      return;
    }
    if (!out) { toast('该操作没有可处理的内容'); return; }

    let solid = null;
    try { solid = Solid.fromMesh(out.positions, out.indices); }
    catch (e) {
      // 单项操作（如只合并点）可能仍不封闭：保留新网格供后续继续修，
      // 不要丢掉已经做过的修改。
      o.brokenMesh = { positions: out.positions.slice(), indices: out.indices.slice() };
      const check = MeshRepair.analyze(out);
      const rep = MeshRepair.report(check, { unit: 'mm' });
      const panel = document.getElementById('repairReport');
      if (panel) panel.textContent = fmtReport(rep, '已应用：' + label + ' / 仍未封闭，请继续补洞或自动修复');
      try { drawRepairOverlay(o, check); } catch (_) {}
      failToast(label + ' · 仍未封闭（开放边 ' + rep.openEdges + '，非流形 ' + rep.nonManifoldEdges + '）', [o]);
      return;
    }
    if (!solid) { toast('结果为空'); clickTone('error'); return; }

    const oldBase = o._baseSolid, oldOwned = o._ownedSolid;
    o.solid = solid;
    o._baseSolid = solid;
    o._ownedSolid = null;
    try { if (oldOwned && oldOwned !== oldBase && oldOwned.delete) oldOwned.delete(); } catch (e) {}
    try { if (oldBase && oldBase !== solid && oldBase.delete) oldBase.delete(); } catch (e) {}
    const geo = Solid.toGeometry(solid);
    o.mesh.geometry.dispose();
    o.mesh.geometry = geo;
    delete o.brokenMesh;

    pushHistory();
    refreshAll();
    runCheck();
    toast(label);
    clickTone('success');
  }

  /* 修复面板按钮 */
  (function bindRepairPanel() {
    const lib = document.getElementById('repairLib');
    const ACTIONS = [
      { key: 'holes', name: '自动补洞' },
      { key: 'weld', name: '合并重复点' },
      { key: 'degenerate', name: '删除退化面' },
      { key: 'nonmanifold', name: '删非流形面' },
      { key: 'normals', name: '统一法线' },
      { key: 'remesh', name: '重新网格化' },
      { key: 'simplify', name: '简化面数' }
    ];
    if (lib) {
      ACTIONS.forEach(function (a) {
        const b = document.createElement('div');
        b.className = 'shape';
        b.innerHTML = '<span>' + a.name + '</span>';
        b.onclick = function () { repairSingle(a.key); };
        lib.appendChild(b);
      });
    }
    const check = document.getElementById('repairCheck');
    if (check) check.onclick = function () { runCheck(); };
    const auto = document.getElementById('repairAuto');
    if (auto) auto.onclick = function () { runAutoRepair(); };
    const open = document.getElementById('repShowOpen');
    if (open) open.onchange = function () {
      if (repairState.last) {
        const o = getObj(repairState.last.objectId);
        if (o) drawRepairOverlay(o, repairState.last.analysis);
      }
    };
    const si2 = document.getElementById('repShowSelfInt');
    if (si2) si2.onchange = function () { runCheck(); };
    const nm = document.getElementById('repShowNonManifold');
    if (nm) nm.onchange = function () {
      if (repairState.last) {
        const o = getObj(repairState.last.objectId);
        if (o) drawRepairOverlay(o, repairState.last.analysis);
      }
    };
  })();

  /* ---------- 特征树：kernel 适配层 ---------- */
  function ensureTree(o) {
    if (!o.featureTree) {
      o.featureTree = FeatureTree.createTree(o.kind, o.params || {});
      o.treeCache = null;
    }
    return o.featureTree;
  }

  const treeKernel = {
    makeBase(kind, params) {
      const made = Solid.make(kind, params);
      return made ? made.solid : null;
    },
    applyFeatureNode(solid, node) {
      if (node.type === 'mirror') {
        return Solid.mirror(solid, node.params.axis || 'x', node.params.planePos || 0);
      }
      if (node.type === 'cut') {
        const p = node.params || {};
        const res = Solid.cutByPlane(solid, p.axis || 'x', p.offset || 0, p.keep || 'positive');
        return res ? res.solid : null;
      }
      if (node.type === 'mirrorBody') {
        const mirrored = Solid.mirror(solid, node.params.axis || 'x', node.params.planePos || 0);
        if (!mirrored) return null;
        try { return Solid.boolean(solid, mirrored, 'union'); }
        finally { try { mirrored.delete(); } catch (e) {} }
      }
      const p = Object.assign({}, node.params || {});
      p.op = node.op || FeatureTree.opOf(node.type);
      return Solid.applyFeature(solid, node.type, p);
    },
    cloneSolid(solid) {
      return Solid.transform(solid, new THREE.Matrix4());
    },
    stats(solid) { return Solid.stats(solid); },
    freeSolid(solid) { try { if (solid && solid.delete) solid.delete(); } catch (e) {} }
  };

  function rebuildTree(o, opts) {
    opts = opts || {};
    const tree = ensureTree(o);
    const res = FeatureTree.evaluate(tree, treeKernel, { cache: o.treeCache, reuse: opts.reuse !== false });
    o.treeCache = res.cache;
    o.treeSteps = res.steps;
    if (!res.solid) {
      if (!opts.silent) toast('特征树求值失败');
      clickTone('error');
      renderFeatureTree();
      return null;
    }
    const oldBase = o._baseSolid;
    const oldOwned = o._ownedSolid;
    o._baseSolid = res.solid;
    o._ownedSolid = null;
    o.solid = res.solid;
    try { if (oldOwned && oldOwned !== oldBase && oldOwned.delete) oldOwned.delete(); } catch (e) {}
    try { if (oldBase && oldBase !== res.solid && oldBase.delete) oldBase.delete(); } catch (e) {}
    try {
      const geo = Solid.toGeometry(res.solid);
      o.mesh.geometry.dispose();
      o.mesh.geometry = geo;
    } catch (e) { console.warn('tree geometry update failed', e); }
    renderFeatureTree();
    refreshSelectionBox();
    return res;
  }

  function escapeHtml(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function featureSummary(type, p) {
    p = p || {};
    const n = function (v) { return Number.isFinite(v) ? Math.round(v * 100) / 100 : '—'; };
    const edgeTag = function () {
      const e = p.edge ? String(p.edge) : '';
      return e && e !== 'vertical' ? (' · ' + e) : '';
    };
    switch (type) {
      case 'hole': return 'ø' + n(p.dia) + ' 深 ' + n(p.depth) + (p.blind || p.through === false ? '（盲）' : '');
      case 'blindHole': return 'ø' + n(p.dia) + ' 深 ' + n(p.depth) + '（盲孔）';
      case 'counterbore': return 'ø' + n(p.dia) + ' / 沉头 ø' + n(p.headDia) + '×' + n(p.headDepth) + (p.blind || p.through === false ? '（盲）' : '');
      case 'countersinkCyl': return 'ø' + n(p.dia) + ' / 沉孔 ø' + n(p.headDia) + '×' + n(p.headDepth) + (p.blind || p.through === false ? '（盲）' : '');
      case 'countersink': return 'ø' + n(p.dia) + ' / 锥头 ø' + n(p.headDia) + ' ∠' + n(p.angle || 90) + (p.blind || p.through === false ? '（盲）' : '');
      case 'keyway': return n(p.len) + '×' + n(p.width) + '×' + n(p.depth);
      case 'step': return n(p.len) + '×' + n(p.width) + '×' + n(p.depth);
      case 'chamfer': return 'C' + n(p.size) + (Number.isFinite(p.length) ? (' × 长' + n(p.length)) : '') + edgeTag();
      case 'fillet': return 'R' + n(p.radius != null ? p.radius : p.r) + (Number.isFinite(p.length) ? (' × 长' + n(p.length)) : '') + edgeTag();
      case 'rib': return n(p.len) + '×' + n(p.h) + '×' + n(p.thickness);
      case 'boss': return 'ø' + n(p.dia) + ' × 高' + n(p.h);
      case 'frustum': return 'ø' + n(p.bottomDia) + ' → ø' + n(p.topDia) + ' × 高' + n(p.h);
      case 'cut': return '⊥' + String(p.axis || 'x').toUpperCase() + ' @ ' + n(p.offset) + ' 保留' + (p.keep === 'negative' ? '负侧' : '正侧');
      case 'mirror': return '关于 ' + String(p.axis || 'x').toUpperCase() + ' 镜像';
      case 'mirrorBody': return '镜像体 ⊥' + String(p.axis || 'x').toUpperCase();
      default:
        // import / 未知类型没有标准参数，退回安全描述，避免读未定义字段
        if (!p || Object.keys(p).length === 0) return '';
        try { return describeParams(type, p); } catch (e) { return ''; }
    }
  }

  function renderFeatureTree() {
    const box = document.getElementById('featureTreeBox');
    if (!box) return;
    const sel = document.getElementById('featureTarget');
    const o = (sel && getObj(sel.value)) || activeObj();
    if (!o) {
      box.innerHTML = '<div class="hint" style="margin:2px 0">先选中一个物体</div>';
      return;
    }
    const tree = ensureTree(o);
    const steps = o.treeSteps || [];
    const stepOf = function (id) { return steps.find(function (s) { return s.id === id; }); };

    function rowHtml(node, isBase) {
      const st = stepOf(node.id);
      const off = node.enabled === false;
      const bad = !isBase && st && st.ok === false;
      const badge = isBase ? 'BASE' : (bad ? 'ERR' : off ? 'OFF' : (st && st.reused ? 'CACHE' : 'OK'));
      const summary = isBase
        ? node.baseType + ' ' + featureSummary(node.baseType, node.params)
        : FeatureTree.typeLabel(node.type) + ' ' + featureSummary(node.type, node.params);
      const vol = st && st.stats ? Math.round(st.stats.volume) : '—';
      let html = '<div class="ftRow' + (bad ? ' is-bad' : off ? ' is-off' : '') + '" data-node="' + node.id + '">';
      html += '<span class="ftBadge">' + badge + '</span>';
      html += '<span class="ftSum" title="' + escapeHtml(summary) + '">' + escapeHtml(summary) + '</span>';
      html += '<span class="ftVol">' + vol + '</span>';
      if (isBase) {
        html += '<span style="width:104px"></span>';
      } else {
        html += '<button class="btn" data-act="toggle" data-id="' + node.id + '" title="启用/禁用">' + (off ? '开' : '关') + '</button>';
        html += '<button class="btn" data-act="up" data-id="' + node.id + '" title="上移" aria-label="上移"></button>';
        html += '<button class="btn" data-act="down" data-id="' + node.id + '" title="下移" aria-label="下移"></button>';
        html += '<button class="btn" data-act="del" data-id="' + node.id + '" title="删除" aria-label="删除"></button>';
      }
      html += '</div>';
      return html;
    }

    let html = rowHtml(tree.base, true);
    tree.features.forEach(function (f) { html += rowHtml(f, false); });
    const errStep = steps.find(function (s) { return s.ok === false; });
    if (errStep) html += '<div class="hint" style="color:#B4472A;margin-top:4px">' + escapeHtml(errStep.label) + '：' + escapeHtml(errStep.error || '') + '</div>';
    const okSteps = steps.filter(function (s) { return s.ok; });
    const last = okSteps[okSteps.length - 1];
    if (last && last.stats) html += '<div class="hint" style="margin-top:4px">末步输出：' + last.stats.tri + ' 面 · ' + Math.round(last.stats.volume) + ' mm³</div>';
    box.innerHTML = html;

    box.querySelectorAll('button[data-act]').forEach(function (b) {
      b.onclick = function (ev) {
        ev.stopPropagation();
        const id = b.dataset.id, act = b.dataset.act;
        const t = ensureTree(o);
        if (act === 'toggle') {
          const node = t.features.find(function (f) { return f.id === id; });
          // 显式翻转：不要依赖按钮上渲染出来的文字，避免重绘后状态错位
          if (node) FeatureTree.setEnabled(t, id, node.enabled === false);
        } else if (act === 'up') FeatureTree.moveFeature(t, id, -1);
        else if (act === 'down') FeatureTree.moveFeature(t, id, 1);
        else if (act === 'del') FeatureTree.removeFeature(t, id);
        rebuildTree(o, { silent: true });
        pushHistory();
        refreshAll();
      };
    });
    box.querySelectorAll('.ftRow[data-node]').forEach(function (row) {
      row.onclick = function () { showFeatureIO(row.dataset.node); };
      row.ondblclick = function (ev) {
        ev.preventDefault();
        if (openDrawingFormForObject(o)) return;
        toast('该物体没有可回填的图纸参数，请用「照图纸建」重新建模');
      };
      row.title = (row.title ? row.title + ' · ' : '') + '双击回到参数表单';
    });
  }

  function showFeatureIO(nodeId) {
    const sel = document.getElementById('featureTarget');
    const o = (sel && getObj(sel.value)) || activeObj();
    if (!o) return;
    const tree = ensureTree(o);
    const io = document.getElementById('featureIO');
    if (!io) return;
    const steps = o.treeSteps || [];
    if (nodeId === tree.base.id) {
      const st = Solid.stats(o._baseSolid || o.solid);
      io.textContent = '基础形体 · ' + tree.base.baseType + ' ' + featureSummary(tree.base.baseType, tree.base.params)
        + '\n输入：无\n输出：' + (st ? st.tri + ' 面 / ' + Math.round(st.volume) + ' mm³' : '—');
      return;
    }
    const idx = tree.features.findIndex(function (f) { return f.id === nodeId; });
    if (idx < 0) { io.textContent = ''; return; }
    const node = tree.features[idx];
    const before = steps.filter(function (s) { return s.index < idx && s.ok !== false; });
    const inStep = before[before.length - 1];
    const outStep = steps.find(function (s) { return s.index === idx; });
    const fmt = function (s) { return s && s.stats ? s.stats.tri + ' 面 / ' + Math.round(s.stats.volume) + ' mm³' : '—'; };
    io.textContent =
      FeatureTree.typeLabel(node.type) + '（第 ' + (idx + 1) + ' 步）\n'
      + '参数：' + JSON.stringify(node.params) + '\n'
      + '输入：' + fmt(inStep) + '\n'
      + '输出：' + fmt(outStep) + '\n'
      + '状态：' + (node.enabled === false ? '已禁用' : (outStep && outStep.reused ? '缓存命中' : '已执行'))
      + (outStep && outStep.ms != null ? ' · ' + outStep.ms.toFixed(2) + 'ms' : '');
  }

  function applyFeatureTo(kind, op) {
    const sel = document.getElementById('featureTarget');
    const o = sel && getObj(sel.value);
    if (!o) { toast('先选中一个物体'); return; }
    if (!Solid.ready) { toast('几何内核还在加载…'); return; }
    if (syncSolidTransform(o) === false) return;

    const p = featureParams(kind);
    const tree = ensureTree(o);
    const t0 = performance.now();
    const node = FeatureTree.addFeature(tree, kind, p);
    node.op = op || FeatureTree.opOf(kind);
    const res = rebuildTree(o);
    if (!res) {
      FeatureTree.removeFeature(tree, node.id);
      rebuildTree(o, { silent: true });
      toast('特征结果为空：把位置移到实体内部');
      clickTone('error');
      return;
    }
    pushHistory();
    refreshAll();
    syncFeatureTarget();
    renderFeatureTree();
    const st = Solid.stats(o.solid);
    const label = (FEATURES.find(function (f) { return f.key === kind; }) || {}).name || kind;
    if (res.errorStep >= 0) {
      // 求值停在了某一步：模型还停在上一个成功状态，别再报"已加入"
      const failed = (res.steps || [])[res.errorStep] || {};
      const reason = failed.error || '几何计算失败';
      toast(label + ' 未生效：' + reason + '（已留在特征树里，可改参数或删掉重加）');
      clickTone('error');
      return;
    }
    const extra = res.reusedCount ? (' · 复用 ' + res.reusedCount + ' 步') : '';
    toast(label + '已加入特征树 · ' + st.tri + ' 面 · 体积 ' + Math.round(st.volume) + ' mm³ · ' + msText(performance.now() - t0) + extra);
    clickTone('success');
  }

  function addTreeStep(kind) {
    const sel = document.getElementById('featureTarget');
    const o = (sel && getObj(sel.value)) || activeObj();
    if (!o) { toast('先选中一个物体'); return; }
    const tree = ensureTree(o);
    let params;
    if (kind === 'mirror') params = { axis: cutState.axis === 'y' ? 'x' : cutState.axis, planePos: 0 };
    else if (kind === 'cut') params = { axis: cutState.axis, offset: cutState.offset, keep: cutState.keep };
    else if (kind === 'mirrorBody') params = { axis: cutState.axis === 'y' ? 'x' : cutState.axis, planePos: 0 };
    else return;
    FeatureTree.addFeature(tree, kind, params);
    const res = rebuildTree(o);
    if (res) {
      pushHistory();
      refreshAll();
      renderFeatureTree();
      toast(FeatureTree.typeLabel(kind) + '已加入特征树');
    }
  }

  /* 「重算后续」按钮：清缓存强制全量重算 */
  function forceFullRebuild() {
    const sel = document.getElementById('featureTarget');
    const o = sel && getObj(sel.value);
    if (!o) { toast('先选中一个物体'); return; }
    o.treeCache = null;
    const t0 = performance.now();
    const res = rebuildTree(o, { reuse: false, silent: true });
    if (res) {
      refreshAll();
      toast('已全量重算 · ' + res.steps.length + ' 步 · ' + msText(performance.now() - t0));
    }
  }

  const FT_HINTS = {
    hole: { labels: { ftlDia: '孔径', ftlDepth: '孔深' }, rows: ['dia', 'axis', 'pos'], preview: p => '将沿 ' + String(p.axis || 'y').toUpperCase() + ' 切除 ø' + p.dia + ' 深 ' + p.depth },
    counterbore: { labels: { ftlDia: '孔径', ftlDepth: '深度', ftlHeadDia: '沉头径', ftlHeadDepth: '沉头深' }, rows: ['dia', 'axis', 'head', 'pos'], preview: p => '将沿 ' + String(p.axis || 'y').toUpperCase() + ' 切除 ø' + p.dia + ' / 沉头 ø' + p.headDia + '×' + p.headDepth },
    countersinkCyl: { labels: { ftlDia: '孔径', ftlDepth: '深度', ftlHeadDia: '沉孔径', ftlHeadDepth: '沉孔深' }, rows: ['dia', 'axis', 'head', 'pos'], preview: p => '将沿 ' + String(p.axis || 'y').toUpperCase() + ' 切除 ø' + p.dia + ' / 沉孔 ø' + p.headDia + '×' + p.headDepth },
    keyway: { labels: { ftlDia: '轴直径', ftlDepth: '（自动）', ftlEdge: '槽宽', ftlLen: '槽长' }, rows: ['dia', 'edge', 'pos'], preview: p => '将切槽 长' + p.len + ' × 宽' + p.width },
    step: { labels: { ftlEdge: '台阶宽', ftlLen: '台阶长' }, rows: ['edge', 'pos'], preview: p => '将切台阶 ' + p.len + ' × ' + p.width + ' × ' + p.depth },
    chamfer: { labels: { ftlEdge: '倒角 C', ftlLen: '长度' }, rows: ['edge', 'pos'], preview: p => '将切 C' + p.size + ' 倒角，长 ' + p.length },
    fillet: { labels: { ftlEdge: '圆角 R', ftlLen: '长度' }, rows: ['edge', 'pos'], preview: p => '将切 R' + p.radius + ' 圆角，长 ' + p.length },
    rib: { labels: { ftlEdge: '筋厚', ftlLen: '筋长' }, rows: ['edge', 'pos'], preview: p => '将加筋 长' + p.len + ' × 厚' + p.thickness }
  };
  const FT_BASE_LABELS = { ftlDia: '孔径', ftlDepth: '深', ftlHeadDia: '沉径', ftlHeadDepth: '沉深', ftlEdge: '边半径', ftlLen: '长' };

  function hintFeature(kind) {
    const hint = FT_HINTS[kind];
    const hintEl = document.getElementById('ftHint');
    if (!hint) return;
    Object.keys(FT_BASE_LABELS).forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = (hint.labels && hint.labels[id]) || FT_BASE_LABELS[id];
    });
    document.querySelectorAll('#secFeature [data-ftrow]').forEach(row => {
      const keys = (row.getAttribute('data-ftrow') || '').split(' ');
      const hot = keys.some(k => hint.rows.indexOf(k) >= 0);
      row.classList.toggle('ftDim', !hot);
    });
    if (hintEl) {
      try { hintEl.textContent = hint.preview(featureParams(kind)) + '（点击下方按钮应用）'; }
      catch (e) { hintEl.textContent = ''; }
    }
  }

  function clearFeatureHint() {
    Object.keys(FT_BASE_LABELS).forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = FT_BASE_LABELS[id];
    });
    document.querySelectorAll('#secFeature [data-ftrow]').forEach(row => row.classList.remove('ftDim'));
    const hintEl = document.getElementById('ftHint');
    if (hintEl) hintEl.textContent = '把鼠标放到特征上，这里会说明会切掉什么';
  }

  const featureLib = document.getElementById('featureLib');
  if (featureLib) {
    FEATURES.forEach(f => {
      const b = document.createElement('div');
      b.className = 'shape';
      b.innerHTML = `<span>${f.name}</span>`;
      b.onclick = () => applyFeatureTo(f.key, f.op);
      b.addEventListener('pointerenter', () => hintFeature(f.key));
      b.addEventListener('pointerleave', clearFeatureHint);
      b.addEventListener('focus', () => hintFeature(f.key));
      b.addEventListener('blur', clearFeatureHint);
      featureLib.appendChild(b);
    });
  }

  (function bindTreeButtons(){
    const m = document.getElementById('treeAddMirror');
    if (m) m.onclick = function(){ addTreeStep('mirror'); };
    const c = document.getElementById('treeAddCut');
    if (c) c.onclick = function(){ addTreeStep('cut'); };
    const r = document.getElementById('treeRebuild');
    if (r) r.onclick = function(){ forceFullRebuild(); };
  })();

  // 清空是破坏性操作：第一次点进入 3 秒确认态，再点一次才执行；执行后可在提示里撤销
  let clearArmTimer = null;
  document.getElementById('clearBtn').onclick = () => {
    const btn = document.getElementById('clearBtn');
    const disarm = () => { btn.dataset.armed = ''; btn.textContent = '清空模型'; btn.classList.remove('primary'); };
    if (!objects.length) { toast('模型已经是空的'); return; }
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.textContent = '确认清空 ' + objects.length + ' 个物体？';
      btn.classList.add('primary');
      clearTimeout(clearArmTimer);
      clearArmTimer = setTimeout(disarm, 3000);
      return;
    }
    clearTimeout(clearArmTimer);
    disarm();
    clearScene();
  };
  document.getElementById('dupBtn').onclick = () => {
    const o = activeObj();
    if (!o) return;
    const geo = o.mesh.geometry.clone();
    const clone = new THREE.Mesh(geo, MAT);
    clone.position.copy(o.mesh.position).add(new V3(20, 0, 0));
    clone.rotation.copy(o.mesh.rotation);
    clone.scale.copy(o.mesh.scale);
    // 副本必须持有独立实体克隆：共享指针会在删除/撤销释放时把原件一起弄坏
    const dupSol = o.solid ? trackSolid(Solid.transform(o.solid, new THREE.Matrix4())) : null;
    const dupBase = (o._baseSolid && o._baseSolid !== o.solid)
      ? trackSolid(Solid.transform(o._baseSolid, new THREE.Matrix4()))
      : dupSol;
    const rec = {
      id: uid(), kind: o.kind, name: o.name + ' 副本',
      params: Object.assign({}, o.params), solid: dupSol, mesh: clone,
      visible: true, isResult: o.isResult
    };
    rec._baseSolid = dupBase;
    clone.userData.rec = rec;
    objects.push(rec);
    scene.add(clone);
    pushHistory();
    select(rec.id);
    refreshAll();
  };
  document.getElementById('delBtn').onclick = () => { if (activeId) removeObject(activeId); };
  document.getElementById('howBtn').onclick = () => {
    toast('拖动旋转视角 · 滚轮缩放 · 点击选中物体 · 左侧「形体库」加形体 · 「布尔」做并/差/交 · 按 F1 看全部快捷键');
  };

  document.getElementById('chipsModel').onclick = e => {
    const b = e.target.closest('.chip');
    if (!b) return;
    if (b.dataset.tool) {
      setTool(b.dataset.tool);
      document.getElementById('hintModel').textContent = {
        select: '拖动旋转视角 · 点击选中物体 · G 平面移动 / Y 正向上下移动 / U 反向上下移动 / S 缩放 / R 旋转 · 1 主视图 / 2 左视图 / 3 俯视图',
        move: '在画布上拖动沿水平面移动物体 · 按住 Shift 可上下移动',
        moveY: '在画布上上下拖动，沿世界 Y 轴移动物体（上拖为正向）',
        moveDown: '在画布上上下拖动，沿世界 Y 轴反向移动物体（下拖为正向）',
        rotate: '拖动旋转物体',
        scale: '左右拖动缩放物体'
      }[tool];
    }
    if (b.dataset.cam) {
      const c = b.dataset.cam;
      if (c === 'iso') { cam.theta = Math.PI * 0.28; cam.phi = Math.PI * 0.36; }
      if (c === 'front') { cam.theta = 0; cam.phi = Math.PI / 2; }
      if (c === 'left') { cam.theta = -Math.PI / 2; cam.phi = Math.PI / 2; }
      if (c === 'top') { cam.theta = 0; cam.phi = 0.09; }
      applyCam();
    }
  };
  function setTool(t) {
    tool = t;
    document.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('on', x.dataset.tool === t));
    canvas.style.cursor = t === 'select' ? 'default' : (t === 'moveY' || t === 'moveDown') ? 'ns-resize' : 'move';
  }

  window.addEventListener('keydown', e => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.target.isContentEditable) return;
    // 修饰键组合留给撤销/重做等，勿把 Ctrl+Y 切成「Y 轴移动」
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'g' || e.key === 'G') setTool('move');
    if (e.key === 'y' || e.key === 'Y') setTool('moveY');
    if (e.key === 'u' || e.key === 'U') setTool('moveDown');
    if (e.key === 's' || e.key === 'S') setTool('scale');
    if (e.key === 'r' || e.key === 'R') setTool('rotate');
    if (e.key === 'v' || e.key === 'V') setTool('select');
    if (e.key === '1') { cam.theta = 0; cam.phi = Math.PI / 2; applyCam(); }
    if (e.key === '2') { cam.theta = -Math.PI / 2; cam.phi = Math.PI / 2; applyCam(); }
    if (e.key === '3') { cam.theta = 0; cam.phi = 0.09; applyCam(); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && activeId && mode === 'model') removeObject(activeId);
  });

  /* ============================================================
     13. 示例
     ============================================================ */
  /* 载入内置示例项目（带特征树） */
  (function bindSampleProjects(){
    const host = document.getElementById('barModel');
    if (!host) return;
    const sel = document.createElement('select');
    sel.id = 'sampleProjectSel';
    sel.title = '载入内置示例项目';
    sel.innerHTML = '<option value="">示例项目…</option>' + ProjectFile.sampleProjects().map(function (p) {
      return '<option value="' + p.id + '">' + p.name + '</option>';
    }).join('');
    sel.onchange = function () { if (sel.value) { loadSample(sel.value); sel.value = ''; } };
    const sampleSel = document.getElementById('sampleSel');
    if (sampleSel && sampleSel.parentNode) sampleSel.parentNode.insertBefore(sel, sampleSel.nextSibling);
  })();

  /* 错误恢复：从自动备份载入 */
  (function bindRecover(){
    const host = document.getElementById('barModel');
    if (!host) return;
    const btn = document.createElement('button');
    btn.id = 'recoverBtn';
    btn.className = 'btn';
    btn.textContent = '恢复备份';
    btn.title = '从上次自动备份恢复项目';
    btn.onclick = recoverFromBackup;
    host.appendChild(btn);
  })();

  document.getElementById('sampleSel').onchange = e => {
    const v = e.target.value;
    e.target.value = '';
    if (!v) return;
    clearSceneSilent();

    const plan = {
      cone: [
        ['cone', { dia: 56, h: 64 }],
        ['cylinder', { dia: 18, h: 40 }],
        ['box', { len: 26, h: 40, wid: 40 }, 8, 0]
      ],
      block: [
        ['box', { len: 60, h: 40, wid: 60 }],
        ['cylinder', { dia: 24, h: 70 }]
      ],
      bracket: [
        ['box', { len: 70, h: 16, wid: 50 }],
        ['box', { len: 16, h: 56, wid: 50 }, -27]
      ],
      frustum: [
        ['frustum', { dia: 56, dia2: 30, h: 50 }],
        ['cylinder', { dia: 16, h: 70 }]
      ]
    }[v];
    if (!plan) return;

    plan.forEach(([kind, params, x, z]) => {
      addObject(kind, params, { select: false, x: x || 0, z: z || 0 });
    });

    setTimeout(() => {
      try {
        // 先固定待并列表：循环体里 objects.push(rec) 会让 objects 变长，
        // 以 objects.length 为界永远循环不完；而且第 2 轮起 objects[i] 就是
        // 上一轮的结果 acc，变成实体和自己求并集，manifold 随后 abort()。
        const queue = objects.slice();
        let acc = queue[0];
        for (let i = 1; i < queue.length; i++) {
          const op = (v === 'bracket') ? 'union' : 'subtract';
          const r = doBoolean(acc, queue[i], op);
          if (!r) continue;
          const mesh = new THREE.Mesh(r.geometry, MAT);
          const rec = {
            id: uid(), kind: 'csg', name: `${v} 结果`, params: {},
            solid: r.solid, mesh, visible: true, isResult: true
          };
          rec._baseSolid = r.solid;
          mesh.userData.rec = rec;
          objects.push(rec);
          scene.add(mesh);
          acc.visible = false; acc.mesh.visible = false;
          queue[i].visible = false; queue[i].mesh.visible = false;
          acc = rec;
        }
        // 示例只留最终结果：被吃掉的源物体与中间结果移出场景
        for (let k = objects.length - 1; k >= 0; k--) {
          const o = objects[k];
          if (o === acc) continue;
          objects.splice(k, 1);
          scene.remove(o.mesh);
          o.mesh.geometry.dispose();
          if (o._ownedSolid && o._ownedSolid.delete) o._ownedSolid.delete();
        }
        activeId = acc.id;
        select(acc.id);
        refreshAll();
        toast(`示例已载入：${acc.name} · ${countFaces(acc.mesh)} 面`);
      } catch (err) {
        toast('示例构建失败：' + err.message);
      }
    }, 50);
  };

  function clearSceneSilent() {
    while (objects.length) {
      const o = objects.pop();
      scene.remove(o.mesh);
      o.mesh.geometry.dispose();
      if (o._ownedSolid && o._ownedSolid.delete) o._ownedSolid.delete();
      
    }
    clearHatch();
    activeId = null;
  }

  /* ============================================================
     14. 视图辅助
     ============================================================ */
  const axisWidget = document.getElementById('axisWidget');
  function drawAxisWidget() {
    const cx = 20, cy = 26, L = 12;
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    /* 三轴分开：X 红、Y 绿、Z 蓝。深色画布上用亮一档，避免蓝字沉进底色。 */
    const axisColor = dark
      ? { x: '#FF8B73', y: '#5DDB8F', z: '#7DB3F2' }
      : { x: '#C4472E', y: '#1F7A46', z: '#1D4F91' };
    const dirs = [
      { v: new V3(1, 0, 0), c: axisColor.x, t: 'X' },
      { v: new V3(0, 1, 0), c: axisColor.y, t: 'Y' },
      { v: new V3(0, 0, 1), c: axisColor.z, t: 'Z' }
    ];
    const rot = new THREE.Matrix4().extractRotation(camera.matrixWorldInverse);
    let h = '';
    dirs.forEach(d => {
      const p = d.v.clone().applyMatrix4(rot).multiplyScalar(-1);
      h += `<line x1="${cx}" y1="${cy}" x2="${cx + p.x * L}" y2="${cy - p.y * L}"
        stroke="${d.c}" stroke-width="1.4" stroke-linecap="round"/>`;
      h += `<text x="${cx + p.x * (L + 6)}" y="${cy - p.y * (L + 6) + 3}" font-size="8"
        fill="${d.c}" text-anchor="middle" font-family="JetBrains Mono,Cascadia Mono,Consolas,monospace">${d.t}</text>`;
    });
    axisWidget.innerHTML = h;
  }

  let toastTimer = null;
  function askText(title, value, opts) {
    return new Promise(function (resolve) {
      const o = opts || {};
      const mask = document.createElement('div');
      mask.id = 'askMask';
      mask.style.cssText = 'position:fixed;inset:0;z-index:120;background:rgba(12,20,16,.42);display:flex;align-items:center;justify-content:center';
      const box = document.createElement('div');
      box.style.cssText = 'width:340px;max-width:92vw;background:var(--panel);color:var(--ink);border:1px solid var(--line-2);border-radius:10px;padding:16px;box-shadow:0 18px 44px rgba(0,0,0,.28)';
      const label = document.createElement('div');
      label.textContent = title;
      label.style.cssText = 'font-size:13px;margin-bottom:8px';
      const input = document.createElement('input');
      input.type = o.numeric ? 'number' : 'text';
      input.value = value == null ? '' : String(value);
      input.style.cssText = 'width:100%;height:30px;padding:0 8px;border:1px solid var(--line-2);border-radius:6px;background:var(--panel);color:var(--ink);font:13px/1.4 inherit';
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:12px';
      const cancel = document.createElement('button');
      cancel.className = 'btn'; cancel.textContent = '取消'; cancel.type = 'button';
      const ok = document.createElement('button');
      ok.className = 'btn primary'; ok.textContent = '确定'; ok.type = 'button';
      row.append(cancel, ok);
      box.append(label, input, row);
      mask.appendChild(box);
      document.body.appendChild(mask);
      const done = function (v) {
        document.removeEventListener('keydown', onKey, true);
        mask.remove();
        resolve(v);
      };
      const onKey = function (e) {
        if (e.key === 'Escape') { e.stopPropagation(); done(null); }
        else if (e.key === 'Enter') { e.stopPropagation(); done(input.value); }
      };
      document.addEventListener('keydown', onKey, true);
      cancel.onclick = function () { done(null); };
      ok.onclick = function () { done(input.value); };
      setTimeout(function () { input.focus(); input.select(); }, 30);
    });
  }

  function toast(msg, action) {
    /* 提示改到状态栏，避免黑条挡画布网格 */
    const sm = document.getElementById('statusMain');
    const actHost = document.getElementById('statusActions');
    const text = String(msg == null ? '' : msg);
    const prev = sm ? sm.textContent : '';
    if (sm) {
      sm.textContent = text;
      sm.title = text;
    }
    if (actHost) {
      actHost.innerHTML = '';
      const actions = (Array.isArray(action) ? action : (action ? [action] : [])).filter(Boolean);
      actions.forEach(act => {
        const b = document.createElement('button');
        b.className = 'btn';
        b.type = 'button';
        b.textContent = act.label;
        b.onclick = () => {
          clearTimeout(toastTimer);
          actHost.innerHTML = '';
          if (sm && sm.textContent === text) { sm.textContent = prev; sm.title = prev; }
          act.fn();
        };
        actHost.appendChild(b);
      });
    }
    clearTimeout(toastTimer);
    const actions = (Array.isArray(action) ? action : (action ? [action] : [])).filter(Boolean);
    toastTimer = setTimeout(() => {
      if (actHost) actHost.innerHTML = '';
      if (sm && sm.textContent === text) {
        sm.textContent = prev;
        sm.title = prev;
      }
    }, actions.length ? 7000 : 3200);
  }
  // 外部模块（pwa.js 等）也要能弹提示
  window.__toast = toast;

  /* 导出结果卡：把「打开文件夹 / 复制路径 / 重试」接到桌面能力上 */
  if (window.ExportCard) {
    window.ExportCard.configure({
      toast,
      copyText: function (text) {
        if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
        return Promise.reject(new Error('剪贴板不可用'));
      },
      openFolder: function (dir) {
        if (window.desktop && typeof window.desktop.openFolder === 'function') return window.desktop.openFolder(dir);
        return Promise.reject(new Error('桌面端未提供打开文件夹'));
      },
      retry: function (entry) {
        if (entry && typeof entry.rerun === 'function') return entry.rerun();
        return undefined;
      }
    });
  }

  /* ---------- 失败可修高亮 ----------
     布尔/剖切/修复失败或结果为空时：
       1. 把参与运算的物体用红色线框标在画布上（穿透显示，不会被零件挡住）
       2. toast 里给「检查开放边」「模型修复」两个一键动作，直接跳到左侧修复面板
     线框 9 秒后自动消失，任何一次成功运算也会清掉。 */
  const failMark = { group: null, timer: null };

  function clearFailureMark() {
    if (failMark.timer) { clearTimeout(failMark.timer); failMark.timer = null; }
    if (!failMark.group) return;
    scene.remove(failMark.group);
    failMark.group.traverse(n => {
      if (n.geometry) n.geometry.dispose();
      if (n.material) n.material.dispose();
    });
    failMark.group = null;
  }

  function markFailureObjects(objs) {
    clearFailureMark();
    const group = new THREE.Group();
    (objs || []).forEach(o => {
      if (!o || !o.mesh || !o.mesh.visible) return;
      o.mesh.updateWorldMatrix(true, false);
      const bb = new THREE.Box3().setFromObject(o.mesh);
      if (!isFinite(bb.min.x) || !isFinite(bb.max.x)) return;
      bb.expandByScalar(Math.max(0.6, (bb.max.x - bb.min.x) * 0.015));
      const helper = new THREE.Box3Helper(bb, 0xd9534f);
      helper.material.depthTest = false;      // 穿透：零件再大也看得见红框
      helper.material.transparent = true;
      helper.material.opacity = 0.95;
      helper.renderOrder = 9;
      group.add(helper);
    });
    if (!group.children.length) return;
    scene.add(group);
    failMark.group = group;
    failMark.timer = setTimeout(clearFailureMark, 9000);
  }

  /* 挑最可能坏的那个物体：优先开放边/非流形；大网格跳过体检避免卡顿 */
  function worstObject(objs) {
    const list = (objs || []).filter(o => o && o.mesh);
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      let mesh = null;
      try { mesh = meshOfObject(o); } catch (e) { mesh = null; }
      if (!mesh) return o;
      if (mesh.indices.length / 3 > 80000) continue;
      try {
        const a = MeshRepair.analyze(mesh);
        if (a.openEdges.length || a.nonManifoldEdges.length) return o;
      } catch (e) { return o; }
    }
    return list[0] || null;
  }

  /* 展开「模型修复」并选中物体；withCheck=true 时直接跑一次检查（画开放边） */
  function focusRepairObject(o, withCheck) {
    const sec = document.getElementById('secRepair');
    if (sec && sec.classList.contains('collapsed')) {
      const h = sec.querySelector('h4');
      if (h) h.click();
    }
    if (!o) return;
    if (typeof syncRepairTarget === 'function') syncRepairTarget();
    const sel = document.getElementById('repairTarget');
    if (sel && Array.prototype.some.call(sel.options, op => op.value === o.id)) sel.value = o.id;
    if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'nearest' });
    if (withCheck && typeof runCheck === 'function') runCheck();
  }

  /* 统一的失败出口：红框 + 两个可点动作 */
  function failToast(msg, objs, opts) {
    markFailureObjects(objs);
    const target = worstObject(objs);
    const actions = [];
    if (target) {
      actions.push({ label: '检查开放边', fn: () => focusRepairObject(target, true) });
      actions.push({ label: '模型修复', fn: () => focusRepairObject(target, false) });
    }
    if (opts && opts.actions) Array.prototype.push.apply(actions, opts.actions);
    toast(msg, actions);
    clickTone('error');
  }

  /* ============================================================
     15. 循环
     ============================================================ */
  function resize() {
    const r = stage.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height;
    camera.updateProjectionMatrix();
  }
  function syncChipsToolsOverflow() {
    const sc = document.getElementById('chipsTools');
    const nudge = document.getElementById('chipsNudge');
    if (!sc) return;
    const more = sc.scrollWidth - sc.clientWidth - sc.scrollLeft > 4;
    sc.classList.toggle('can-scroll-right', more);
    if (nudge) {
      if (more) nudge.removeAttribute('hidden');
      else nudge.setAttribute('hidden', '');
    }
  }
  const chipsToolsEl = document.getElementById('chipsTools');
  const chipsNudgeEl = document.getElementById('chipsNudge');
  if (chipsToolsEl) chipsToolsEl.addEventListener('scroll', syncChipsToolsOverflow, { passive: true });
  if (chipsNudgeEl && chipsToolsEl) {
    chipsNudgeEl.onclick = () => {
      chipsToolsEl.scrollBy({ left: 140, behavior: 'smooth' });
      setTimeout(syncChipsToolsOverflow, 220);
    };
  }
  window.addEventListener('resize', () => {
    resize(); syncChipsToolsOverflow(); placeSolverEcho(); placeOpenBarMoreMenus();
    if (mode === 'views') renderViews();
    if (mode === 'from') {
      applySketchFrame();
      if (sketchPreviewOpen && window.matchMedia(SKETCH_NARROW_MQ).matches) renderPreview3D();
    }
  });
  requestAnimationFrame(syncChipsToolsOverflow);

  (function loop() {
    if (mode === 'model') renderer.render(scene, camera);
    requestAnimationFrame(loop);
  })();

  /* 调试/自动化入口：只读导出关键状态，便于回归脚本断言。 */
  /* ============================================================
     选择系统 · 操作手柄 · 引导 · 项目文件 · 内存管理
     ============================================================ */

  /* ---------- 内存登记 ---------- */
  const memReg = MemoryKit.createRegistry();

  function trackSolid(s) { return MemoryKit.track(memReg, s, 'object'); }
  function releaseObjectSolids(o) {
    const n = MemoryKit.releaseObject(memReg, o);
    if (o) { o.solid = null; o._baseSolid = null; o._ownedSolid = null; }
    return n;
  }
  window.__dsMemory = function () {
    return { stats: Object.assign({}, memReg.stats) };
  };
  /* 回归用：把物体中心投影到屏幕坐标，供自动化点击 */
  window.__dsIds = function () { return objects.map(o => o.id); };
  window.__dsProject = function (id) {
    const o = getObj(id);
    if (!o) return null;
    const r = canvas.getBoundingClientRect();
    const v = o.mesh.position.clone().project(camera);
    return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height };
  };

  /* ---------- 选择状态 ---------- */
  let selection = SelectionKit.createSelection();
  const selHistory = SelectionKit.createHistory(40);
  let selFilterKinds = null;
  let boxSel = null;              // 框选中的矩形 {x0,y0,x1,y1}
  let subObjectCache = new Map(); // objectId -> { elements, projected }

  function currentFilter() {
    const kindSel = document.getElementById('selFilterSel');
    const mode = kindSel ? kindSel.value : 'all';
    const opts = { visibleOnly: false, skipLocked: false, kinds: null };
    if (mode === 'visible') opts.visibleOnly = true;
    else if (mode !== 'all') opts.kinds = [mode];
    return SelectionKit.makeFilter(opts);
  }

  function applySelectionVisual() {
    // 选择高亮：整体选中用材质，子对象用额外线段
    objects.forEach(o => {
      const isPrimary = selection.mode === SelectionKit.MODE.OBJECT && o.id === activeId;
      o.mesh.material = isPrimary ? MAT_SEL : MAT;
    });
    drawSubObjectHighlight();
  }

  /* 子对象高亮：面用三角形填充、边用线、点用小方块 */
  let subHighlight = null;
  function clearSubHighlight() {
    if (subHighlight) {
      scene.remove(subHighlight);
      subHighlight.traverse(c => { if (c.geometry) c.geometry.dispose(); if (c.material) c.material.dispose(); });
      subHighlight = null;
    }
  }
  function drawSubObjectHighlight() {
    clearSubHighlight();
    if (selection.mode === SelectionKit.MODE.OBJECT) return;
    if (!selection.items.length) return;
    const group = new THREE.Group();

    selection.items.forEach(item => {
      const o = getObj(item.meshId);
      if (!o || !o.mesh) return;
      const cached = subObjectCache.get(item.meshId);
      if (!cached) return;
      const el = cached.elements;
      const pos = o.mesh.geometry.attributes.position.array;
      const idx = o.mesh.geometry.index ? o.mesh.geometry.index.array : null;

      if (selection.mode === SelectionKit.MODE.FACE && el.faces[item.index]) {
        const f = el.faces[item.index];
        const segs = [];
        const vp = el.verts;
        for (let k = 0; k < 3; k++) {
          const a = vp[f.verts[k]].position, b = vp[f.verts[(k + 1) % 3]].position;
          segs.push(a[0], a[1], a[2], b[0], b[1], b[2]);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
        group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x2f6a4f })));
      } else if (selection.mode === SelectionKit.MODE.EDGE && el.edges[item.index]) {
        const e = el.edges[item.index];
        const a = el.verts[e.a].position, b = el.verts[e.b].position;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([a[0], a[1], a[2], b[0], b[1], b[2]], 3));
        group.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x2f6a4f, linewidth: 2 })));
      } else if (selection.mode === SelectionKit.MODE.VERTEX && el.verts[item.index]) {
        const v = el.verts[item.index].position;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute([v[0], v[1], v[2]], 3));
        group.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0x2f6a4f, size: 8, sizeAttenuation: false })));
      }
    });

    objects.forEach(o => { if (o.mesh) { o.mesh.updateWorldMatrix(true, false); } });
    // 子对象坐标已是世界坐标（geometry 顶点经过 matrixWorld 归一化），直接加入场景
    scene.add(group);
    subHighlight = group;
  }

  /* 从对象构建可拾取元素（缓存） */
  function elementsOfObject(o) {
    if (!o || !o.mesh) return null;
    const key = o.id;
    let c = subObjectCache.get(key);
    if (c) return c;
    try {
      const geo = o.mesh.geometry;
      const posArr = geo.attributes.position.array;
      const idxArr = geo.index ? Array.from(geo.index.array) : Array.from({ length: posArr.length / 3 }, (_, i) => i);
      const mesh = { positions: Array.from(posArr), indices: idxArr };
      const elements = SelectionKit.buildElements(mesh);
      c = { elements, mesh };
      subObjectCache.set(key, c);
      return c;
    } catch (e) { return null; }
  }

  function invalidateSubObjects(id) {
    if (id) subObjectCache.delete(id); else subObjectCache.clear();
  }

  /* 屏幕投影函数（用相机） */
  function makeProjector(canvasEl) {
    const rect = canvasEl.getBoundingClientRect();
    const v = new THREE.Vector3();
    return function (worldPos) {
      v.set(worldPos[0], worldPos[1], worldPos[2]).project(camera);
      return [(v.x * 0.5 + 0.5) * rect.width, (-v.y * 0.5 + 0.5) * rect.height];
    };
  }

  /* 子对象拾取：返回命中元素 */
  function pickSubObject(e) {
    const mode = selection.mode;
    if (mode === SelectionKit.MODE.OBJECT) return null;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const project = makeProjector(canvas);
    const filter = currentFilter();

    let best = null, bestD = 12;
    objects.forEach(o => {
      if (!SelectionKit.passes({ visible: o.visible, kind: o.kind, locked: o.locked }, filter)) return;
      const c = elementsOfObject(o);
      if (!c) return;
      const proj = SelectionKit.projectElements(c.elements, project, o.id);
      const pool = mode === SelectionKit.MODE.FACE ? proj.faces
        : mode === SelectionKit.MODE.EDGE ? proj.edges : proj.verts;
      const hit = SelectionKit.pickNearest(pool, px, py, bestD);
      if (hit) {
        const d = Math.hypot(hit.screen[0] - px, hit.screen[1] - py);
        if (d < bestD) { bestD = d; best = hit; }
      }
    });
    return best;
  }

  /* ---------- 选择事件 ---------- */
  function commitSelection(next) {
    selection = next;
    SelectionKit.push(selHistory, selection);
    if (selection.mode === SelectionKit.MODE.OBJECT) {
      const primary = selection.primary;
      activeId = primary && primary.id ? primary.id : null;
    }
    applySelectionVisual();
    refreshObjectList();
    syncTransformUI();
    updateSelectionStatus();
  }

  function updateSelectionStatus() {
    const el = document.getElementById('statusMain');
    if (!el) return;
    const n = selection.items.length;
    if (selection.mode === SelectionKit.MODE.OBJECT) return;  // 保持原有状态文本
    if (!n) { el.textContent = '未选择' + (selection.mode === 'face' ? '面' : selection.mode === 'edge' ? '边' : '点'); return; }
    el.textContent = '已选 ' + n + ' 个' + (selection.mode === 'face' ? '面' : selection.mode === 'edge' ? '边' : '点');
  }

  /* 绑定选择模式与过滤器控件 */
  (function bindSelectionControls() {
    const modeSel = document.getElementById('selModeSel');
    if (modeSel) modeSel.onchange = () => {
      selection = SelectionKit.setMode(selection, modeSel.value);
      SelectionKit.push(selHistory, selection);
      invalidateSubObjects();
      applySelectionVisual();
      updateSelectionStatus();
      const seg = document.getElementById('selModeSeg');
      if (seg) seg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.sel === modeSel.value));
      toast('选择模式：' + modeSel.selectedOptions[0].textContent);
    };
    const seg = document.getElementById('selModeSeg');
    if (seg && !seg.dataset.bound) {
      seg.dataset.bound = '1';
      seg.addEventListener('click', ev => {
        const b = ev.target.closest('button');
        if (!b || !modeSel) return;
        modeSel.value = b.dataset.sel;
        modeSel.dispatchEvent(new Event('change'));
      });
    }
    const filterSel = document.getElementById('selFilterSel');
    if (filterSel) filterSel.onchange = () => {
      toast('过滤器：' + filterSel.selectedOptions[0].textContent);
    };
  })();

  /* 用 Ctrl/Shift 修饰键 + 子对象拾取改写 canvas click */
  const origCanvasClick = canvas.onclick;
  canvas.addEventListener('click', e => {
    if (mode !== 'model') return;
    const sub = pickSubObject(e);
    if (sub) {
      e.stopPropagation();
      const additive = e.ctrlKey || e.metaKey;
      const toggle = e.altKey;
      const next = SelectionKit.pick(selection, sub, { additive, toggle });
      // Shift 连选：在同类元素序列中选范围
      if (e.shiftKey && selection.primary && selection.items.length) {
        const c = elementsOfObject(getObj(sub.meshId));
        if (c) {
          const pool = sub.kind === 'face' ? c.elements.faces.map((f, i) => ({ kind: 'face', meshId: sub.meshId, index: i }))
            : sub.kind === 'edge' ? c.elements.edges.map((x, i) => ({ kind: 'edge', meshId: sub.meshId, index: i }))
              : c.elements.verts.map((x, i) => ({ kind: 'vertex', meshId: sub.meshId, index: i }));
          commitSelection(SelectionKit.rangeSelect(selection, pool, selection.primary, sub));
          return;
        }
      }
      commitSelection(next);
      return;
    }
    // 没命中子对象：整体选择
    if (selection.mode !== SelectionKit.MODE.OBJECT) {
      commitSelection(SelectionKit.clear(selection));
      return;
    }
  }, true);

  /* 框选：在空白处按下拖动绘制矩形 */
  (function bindBoxSelect() {
    let start = null;
    const overlay = document.createElement('div');
    overlay.id = 'boxSelRect';
    overlay.style.cssText = 'position:fixed;border:1px solid var(--accent);background:rgba(29,79,145,.08);background:color-mix(in srgb, var(--accent) 8%, transparent);pointer-events:none;display:none;z-index:40';
    document.body.appendChild(overlay);

    canvas.addEventListener('pointerdown', e => {
      if (mode !== 'model' || e.button !== 0) return;
      if (tool !== 'select') return;
      // 只在没命中子对象时启动框选
      const sub = pickSubObject(e);
      if (sub) return;
      start = { x: e.clientX, y: e.clientY };
    }, true);

    window.addEventListener('pointermove', e => {
      if (!start) return;
      const dx = Math.abs(e.clientX - start.x), dy = Math.abs(e.clientY - start.y);
      if (dx < 4 && dy < 4) return;
      const x0 = Math.min(start.x, e.clientX), y0 = Math.min(start.y, e.clientY);
      overlay.style.display = 'block';
      overlay.style.left = x0 + 'px';
      overlay.style.top = y0 + 'px';
      overlay.style.width = dx + 'px';
      overlay.style.height = dy + 'px';
      boxSel = { x0, y0, x1: Math.max(start.x, e.clientX), y1: Math.max(start.y, e.clientY) };
    });

    window.addEventListener('pointerup', e => {
      const box = boxSel;
      start = null; boxSel = null;
      overlay.style.display = 'none';
      if (!box) return;
      if (Math.abs(box.x1 - box.x0) < 5 && Math.abs(box.y1 - box.y0) < 5) return;

      const rect = canvas.getBoundingClientRect();
      const local = { x0: box.x0 - rect.left, y0: box.y0 - rect.top, x1: box.x1 - rect.left, y1: box.y1 - rect.top };
      const additive = e.ctrlKey || e.metaKey;

      if (selection.mode === SelectionKit.MODE.OBJECT) {
        const filter = currentFilter();
        const picked = objects.filter(o => {
          if (!SelectionKit.passes({ visible: o.visible, kind: o.kind, locked: o.locked }, filter)) return false;
          o.mesh.updateWorldMatrix(true, false);
          const v = new THREE.Vector3().setFromMatrixPosition(o.mesh.matrixWorld).project(camera);
          const px = (v.x * 0.5 + 0.5) * rect.width, py = (-v.y * 0.5 + 0.5) * rect.height;
          return px >= local.x0 && px <= local.x1 && py >= local.y0 && py <= local.y1;
        });
        if (!picked.length) return;
        let next = additive ? selection : SelectionKit.clear(selection);
        picked.forEach(o => { next = SelectionKit.pick(next, o.id, { additive: true }); });
        commitSelection(next);
        toast('框选 ' + picked.length + ' 个物体');
      } else {
        const project = makeProjector(canvas);
        let next = additive ? selection : SelectionKit.clear(selection);
        let count = 0;
        objects.forEach(o => {
          if (!o.visible) return;
          const c = elementsOfObject(o);
          if (!c) return;
          const proj = SelectionKit.projectElements(c.elements, project, o.id);
          const pool = selection.mode === SelectionKit.MODE.FACE ? proj.faces
            : selection.mode === SelectionKit.MODE.EDGE ? proj.edges : proj.verts;
          const hits = SelectionKit.pickRect(pool, local, { mode: e.shiftKey ? 'window' : 'crossing' });
          hits.forEach(h => { next = SelectionKit.pick(next, h, { additive: true }); count++; });
        });
        commitSelection(next);
        toast('框选 ' + count + ' 个' + (selection.mode === 'face' ? '面' : selection.mode === 'edge' ? '边' : '点'));
      }
    });
  })();

  /* 选择历史：Alt+←/→ 回退前进 */
  window.addEventListener('keydown', e => {
    if (!e.altKey) return;
    if (e.key === 'ArrowLeft') {
      const s = SelectionKit.undo(selHistory);
      if (s) { selection = s; applySelectionVisual(); updateSelectionStatus(); }
      e.preventDefault();
    } else if (e.key === 'ArrowRight') {
      const s = SelectionKit.redo(selHistory);
      if (s) { selection = s; applySelectionVisual(); updateSelectionStatus(); }
      e.preventDefault();
    }
  });

  /* ---------- 操作手柄 ---------- */
  const handleState = { group: null, dragging: null, readout: null };

  function clearHandles() {
    if (!handleState.group) return;
    scene.remove(handleState.group);
    handleState.group.traverse(c => {
      if (c.geometry) c.geometry.dispose();
      if (c.material) c.material.dispose();
    });
    handleState.group = null;
  }

  function cameraBasis() {
    const m = camera.matrixWorld.elements;
    return { right: [m[0], m[1], m[2]], up: [m[4], m[5], m[6]], back: [m[8], m[9], m[10]] };
  }

  function buildHandles(o) {
    clearHandles();
    const on = document.getElementById('handlesOn');
    if (on && !on.checked) return;
    if (!o || tool !== 'select') return;

    const group = new THREE.Group();
    o.mesh.updateWorldMatrix(true, false);
    const center = new THREE.Vector3().setFromMatrixPosition(o.mesh.matrixWorld);
    group.position.copy(center);

    const bb = new THREE.Box3().setFromObject(o.mesh);
    const size = bb.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z) || 40;
    const armLen = span * 0.75 + 8;

    const colors = { x: 0xd9534f, y: 0x4f9d69, z: 0x4a7fc8 };
    const cam = cameraBasis();
    const vis = HandleKit.visibleHandles(cam);

    // 移动箭头
    vis.arrows.forEach(ax => {
      const dir = HandleKit.AXES[ax];
      const geo = new THREE.CylinderGeometry(span * 0.012 + 0.6, span * 0.012 + 0.6, armLen, 8);
      const mat = new THREE.MeshBasicMaterial({ color: colors[ax] });
      const shaft = new THREE.Mesh(geo, mat);
      const v = new THREE.Vector3(dir[0], dir[1], dir[2]);
      shaft.position.copy(v.clone().multiplyScalar(armLen / 2));
      shaft.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.clone().normalize());
      shaft.userData.handle = { kind: 'arrow', axis: ax };
      group.add(shaft);

      const cone = new THREE.Mesh(new THREE.ConeGeometry(span * 0.035 + 1.6, span * 0.1 + 3, 10), mat);
      cone.position.copy(v.clone().multiplyScalar(armLen));
      cone.quaternion.copy(shaft.quaternion);
      cone.userData.handle = { kind: 'arrow', axis: ax };
      group.add(cone);
    });

    // 平面方块
    vis.planes.forEach(name => {
      const pair = { xy: ['x', 'y'], yz: ['y', 'z'], zx: ['z', 'x'] }[name];
      if (!pair) return;
      const a = HandleKit.AXES[pair[0]], b = HandleKit.AXES[pair[1]];
      const s = span * 0.28;
      const geo = new THREE.PlaneGeometry(s, s);
      const mat = new THREE.MeshBasicMaterial({ color: 0x8aa89a, transparent: true, opacity: 0.42, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geo, mat);
      const mid = [(a[0] + b[0]) * 0.36 * armLen, (a[1] + b[1]) * 0.36 * armLen, (a[2] + b[2]) * 0.36 * armLen];
      mesh.position.set(mid[0], mid[1], mid[2]);
      const n = new THREE.Vector3(a[0], a[1], a[2]).cross(new THREE.Vector3(b[0], b[1], b[2])).normalize();
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      mesh.userData.handle = { kind: 'plane', plane: name };
      group.add(mesh);
    });

    // 旋转环
    vis.rings.forEach(ax => {
      const dir = HandleKit.AXES[ax];
      const r = armLen * 0.94;
      const geo = new THREE.TorusGeometry(r, span * 0.006 + 0.4, 6, 48);
      const mat = new THREE.MeshBasicMaterial({ color: colors[ax], transparent: true, opacity: 0.62 });
      const ring = new THREE.Mesh(geo, mat);
      const v = new THREE.Vector3(dir[0], dir[1], dir[2]);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), v);
      ring.userData.handle = { kind: 'ring', axis: ax, radius: r };
      group.add(ring);
    });

    // 中心点
    const cg = new THREE.SphereGeometry(span * 0.022 + 0.8, 12, 10);
    const cm = new THREE.MeshBasicMaterial({ color: 0x2f6a4f });
    const centerDot = new THREE.Mesh(cg, cm);
    centerDot.userData.handle = { kind: 'center' };
    group.add(centerDot);

    scene.add(group);
    handleState.group = group;
  }

  /* 手柄拾取与拖动 */
  function pickHandle(e) {
    if (!handleState.group) return null;
    const rect = canvas.getBoundingClientRect();
    ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(handleState.group.children, false);
    return hits.length ? hits[0].object.userData.handle : null;
  }

  function beginHandleDrag(e) {
    const h = pickHandle(e);
    if (!h) return false;
    const o = activeObj();
    if (!o) return false;
    const cam = cameraBasis();
    const worldPerPx = (cam.radius || 200) / 600;
    const objCenter = new THREE.Vector3().setFromMatrixPosition(o.mesh.matrixWorld).project(camera);
    const rect = canvas.getBoundingClientRect();
    const centerScreen = [(objCenter.x * 0.5 + 0.5) * rect.width, (-objCenter.y * 0.5 + 0.5) * rect.height];

    handleState.dragging = {
      handle: h, object: o, cam, worldPerPx,
      startX: e.clientX, startY: e.clientY,
      startPos: o.mesh.position.clone(),
      startRot: [o.mesh.rotation.x, o.mesh.rotation.y, o.mesh.rotation.z],
      startScale: o.mesh.scale.clone(),
      centerScreen,
      startScreen: [e.clientX - rect.left, e.clientY - rect.top]
    };
    showHandleReadout(e);
    return true;
  }

  function showHandleReadout(e, text) {
    let el = document.getElementById('handleReadout');
    if (!el) {
      el = document.createElement('div');
      el.id = 'handleReadout';
      el.style.cssText = 'position:fixed;padding:var(--sp-1) var(--sp-2);background:var(--ink);color:#fff;font-size:var(--fs-aux);border-radius:var(--r-ctrl);pointer-events:none;z-index:50;display:none;font-variant-numeric:tabular-nums';
      document.body.appendChild(el);
    }
    if (!text) { el.style.display = 'none'; return; }
    el.textContent = text;
    el.style.display = 'block';
    el.style.left = (e.clientX + 14) + 'px';
    el.style.top = (e.clientY - 26) + 'px';
  }

  function moveHandleDrag(e) {
    const d = handleState.dragging;
    if (!d) return;
    const o = d.object;
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    const k = d.handle.kind;

    if (k === 'arrow') {
      const r = HandleKit.moveAlongAxis(d.handle.axis, dx, dy, d.cam, d.worldPerPx);
      o.mesh.position.copy(d.startPos).add(new THREE.Vector3(r.delta[0], r.delta[1], r.delta[2]));
      showHandleReadout(e, HandleKit.dragReadout('move', r.amount || 0));
    } else if (k === 'plane') {
      const r = HandleKit.moveInPlane(d.handle.plane, dx, dy, d.cam, d.worldPerPx);
      o.mesh.position.copy(d.startPos).add(new THREE.Vector3(r.delta[0], r.delta[1], r.delta[2]));
      showHandleReadout(e, HandleKit.dragReadout('move', r.amount || 0));
    } else if (k === 'ring') {
      const rect = canvas.getBoundingClientRect();
      const to = [e.clientX - rect.left, e.clientY - rect.top];
      const r = HandleKit.rotateAroundAxis(d.handle.axis, d.startScreen, to, d.centerScreen);
      if (r.usable) {
        const ax = d.handle.axis;
        o.mesh.rotation.set(d.startRot[0], d.startRot[1], d.startRot[2]);
        const axisVec = new THREE.Vector3(...HandleKit.AXES[ax]);
        o.mesh.rotateOnWorldAxis(axisVec, r.angle);
        showHandleReadout(e, HandleKit.dragReadout('rotate', r.angle));
      }
    } else if (k === 'center') {
      o.mesh.position.copy(d.startPos);
    }
    refreshSelectionBox();
    syncTransformUI();
  }

  function endHandleDrag() {
    if (!handleState.dragging) return;
    const d = handleState.dragging;
    const o = d.object;
    handleState.dragging = null;
    showHandleReadout(null);
    // 只是点了一下手柄、没有拖动：不写历史、不重建手柄。
    // 否则双击的第二下会落在刚重建的 group 上，矩阵还没刷新就拾取不到，
    // 「双击手柄输数」会时灵时不灵（实测同步连发两次点击必现）。
    const moved =
      o.mesh.position.distanceToSquared(d.startPos) > 1e-12 ||
      Math.abs(o.mesh.rotation.x - d.startRot[0]) > 1e-9 ||
      Math.abs(o.mesh.rotation.y - d.startRot[1]) > 1e-9 ||
      Math.abs(o.mesh.rotation.z - d.startRot[2]) > 1e-9 ||
      o.mesh.scale.distanceToSquared(d.startScale) > 1e-12;
    if (!moved) return;
    syncSolidTransform(o);
    invalidateSubObjects(o.id);
    pushHistory();
    refreshAll();
    buildHandles(o);
  }

  /* 双击手柄 → 浮输入框 → 精确输数（arrow=沿轴移动 mm，ring=绕轴旋转 °） */
  let handleInputCtx = null;
  function bindHandleInput() {
    let inp = document.getElementById('handleInput');
    if (!inp) {
      inp = document.createElement('input');
      inp.id = 'handleInput';
      inp.type = 'text';
      inp.style.cssText = 'position:fixed;z-index:93;display:none;height:28px;line-height:26px;font-size:var(--fs-ctrl);padding:0 var(--sp-2);border:1px solid var(--accent);border-radius:var(--r-ctrl);background:var(--control);color:var(--ink);box-shadow:var(--sh-2);width:112px';
      document.body.appendChild(inp);
    }
    canvas.addEventListener('dblclick', e => {
      if (mode !== 'model') return;
      const h = pickHandle(e);
      const o = activeObj();
      if (!h || !o) return;
      if (h.kind !== 'arrow' && h.kind !== 'ring') { toast('该手柄请拖动操作'); return; }
      handleInputCtx = { handle: h, object: o };
      inp.value = '';
      inp.placeholder = h.kind === 'arrow' ? `沿 ${h.axis.toUpperCase()} 移动 mm` : `绕 ${h.axis.toUpperCase()} 旋转 °`;
      inp.style.left = (e.clientX + 12) + 'px';
      inp.style.top = (e.clientY - 30) + 'px';
      inp.style.display = 'block';
      inp.focus();
    });
    inp.addEventListener('keydown', e => {
      if (e.key === 'Escape') { inp.style.display = 'none'; handleInputCtx = null; return; }
      if (e.key !== 'Enter') return;
      const ctx = handleInputCtx;
      inp.style.display = 'none';
      handleInputCtx = null;
      if (!ctx) return;
      const parsed = HandleKit.parseLength(inp.value, ctx.handle.kind === 'ring' ? 'mm' : 'mm');
      const num = parseFloat(inp.value);
      if (!Number.isFinite(num)) { toast('请输入数字'); return; }
      const o = ctx.object;
      const ax = ctx.handle.axis;
      const axisVec = new THREE.Vector3(...HandleKit.AXES[ax]);
      if (ctx.handle.kind === 'arrow') {
        const mm = parsed ? parsed.mm : num;
        o.mesh.position.add(axisVec.clone().multiplyScalar(mm));
      } else {
        o.mesh.rotateOnWorldAxis(axisVec, num * Math.PI / 180);
      }
      syncSolidTransform(o);
      invalidateSubObjects(o.id);
      pushHistory();
      refreshAll();
      buildHandles(o);
    });
    inp.addEventListener('blur', () => { inp.style.display = 'none'; handleInputCtx = null; });
  }

  /* 把手柄接入指针事件（优先于相机旋转） */
  canvas.addEventListener('pointerdown', e => {
    if (mode !== 'model' || e.button !== 0) return;
    if (beginHandleDrag(e)) { e.stopPropagation(); e.preventDefault(); handleState.active = true; }
  }, true);
  window.addEventListener('pointermove', e => {
    if (handleState.dragging) { moveHandleDrag(e); e.stopPropagation(); }
  }, true);
  window.addEventListener('pointerup', e => {
    if (handleState.dragging) { endHandleDrag(); }
  }, true);

  /* 手柄开关与选中时显示 */
  (function bindHandles() {
    const box = document.getElementById('handlesOn');
    if (box) box.onchange = () => {
      if (box.checked) buildHandles(activeObj());
      else clearHandles();
    };
  })();

  /* ---------- 新手引导 ---------- */
  const ONBOARD_KEY = 'drawing-studio:onboarded';
  const onboardSteps = [
    { title: '添加模型', body: '在左侧「形体库」点一个形体（比如长方体），它会出现在画布中央。' },
    { title: '修改尺寸', body: '选中模型后，左侧「变换 → 目标尺寸」填入长宽高，点「按目标尺寸缩放」即可精确改尺寸。' },
    { title: '查看工程投影', body: '点顶部「三视图」，可切换第一/第三角法、图幅、剖切符号，并「导出三视图」为 SVG 图纸。' }
  ];
  let onboardIndex = 0;

  function renderOnboard() {
    const body = document.getElementById('obBody');
    const step = document.getElementById('obStep');
    const panel = document.getElementById('onboard');
    if (!body || !panel) return;
    panel.style.display = 'block';
    const s = onboardSteps[onboardIndex];
    body.innerHTML = '<strong>' + s.title + '</strong><br>' + s.body;
    if (step) step.textContent = (onboardIndex + 1) + ' / ' + onboardSteps.length;
    const prev = document.getElementById('obPrev');
    if (prev) prev.disabled = onboardIndex === 0;
    const next = document.getElementById('obNext');
    if (next) next.textContent = onboardIndex === onboardSteps.length - 1 ? '完成' : '下一步';
  }

  function finishOnboard() {
    const panel = document.getElementById('onboard');
    if (panel) panel.style.display = 'none';
    try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e) {}
  }

  (function bindOnboard() {
    const next = document.getElementById('obNext');
    if (next) next.onclick = () => {
      if (onboardIndex >= onboardSteps.length - 1) { finishOnboard(); return; }
      onboardIndex++; renderOnboard();
    };
    const prev = document.getElementById('obPrev');
    if (prev) prev.onclick = () => { if (onboardIndex > 0) { onboardIndex--; renderOnboard(); } };
    const skip = document.getElementById('obSkip');
    if (skip) skip.onclick = finishOnboard;
    let seen = false;
    try { seen = localStorage.getItem(ONBOARD_KEY) === '1'; } catch (e) {}
    // 首启只留教程选课这一套（tutorial.js），三步卡改成「上手」按钮按需打开
    const help = document.getElementById('esHelp');
    if (help) help.onclick = function () {
      if (window.Tutorial && typeof Tutorial.open === 'function') Tutorial.open();
      else renderOnboard();
    };
})();

  /* ---------- 快捷键面板 ---------- */
  const SHORTCUTS = [
    ['1 / 2 / 3', '主视图 / 左视图 / 俯视图'],
    ['S / G / R', '缩放 / 移动 / 旋转工具'],
    ['滚轮', '缩放视角'],
    ['拖动空白', '旋转视角'],
    ['Ctrl+点击', '加选（多选）'],
    ['Shift+点击', '连选（同类元素范围）'],
    ['Alt+点击', '切换选中'],
    ['Alt+← / →', '选择历史后退 / 前进'],
    ['拖框', '框选（Shift 反选为全包含）'],
    ['Ctrl+Z / Ctrl+Y', '撤销 / 重做（由视图建形页只动草图）'],
    ['Enter', '草图：确认长度或半径，或结束折线'],
    ['F1 或 ?', '打开本快捷键面板'],
    ['Esc', '取消当前操作（草图只取消正在画的这一笔）']
  ];

  function toggleShortcuts(force) {
    const el = document.getElementById('shortcuts');
    if (!el) return;
    const show = force === undefined ? el.style.display !== 'flex' : force;
    if (show) {
      const body = document.getElementById('shortcutsBody');
      if (body) body.innerHTML = SHORTCUTS.map(([k, v]) =>
        '<div class="sc-row"><kbd>' + k + '</kbd><span>' + v + '</span></div>').join('');
      el.style.display = 'flex';
    } else el.style.display = 'none';
  }

  (function bindShortcuts() {
    const close = document.getElementById('shortcutsClose');
    if (close) close.onclick = () => toggleShortcuts(false);
    const el = document.getElementById('shortcuts');
    if (el) el.onclick = e => { if (e.target === el) toggleShortcuts(false); };
    window.addEventListener('keydown', e => {
      if (e.key === 'F1' || (e.key === '?' && e.shiftKey)) { toggleShortcuts(); e.preventDefault(); }
      if (e.key === 'Escape') toggleShortcuts(false);
    });
  })();

  /* ---------- 项目文件 ---------- */
  const PROJECT_EXT = '.drawing';
  const storage = (function () {
    try { localStorage.setItem('__t', '1'); localStorage.removeItem('__t'); return localStorage; }
    catch (e) { return { getItem: () => null, setItem: () => { }, removeItem: () => { } }; }
  })();

  /* 网格局部坐标序列化：位置保留 0.001mm 精度，索引原样。
     无特征树的对象（导入件/布尔/剖切结果）靠它存盘不丢；有树的对象存一份兜底。 */
  function serializeObjectMesh(o) {
    const g = o.mesh && o.mesh.geometry;
    if (!g || !g.attributes || !g.attributes.position) return null;
    const pos = g.attributes.position.array;
    const positions = new Array(pos.length);
    for (let i = 0; i < pos.length; i++) positions[i] = Math.round(pos[i] * 1000) / 1000;
    const indices = g.index ? Array.from(g.index.array) : Array.from({ length: pos.length / 3 }, (_, i) => i);
    return { positions, indices };
  }
  function solidFromSavedMesh(m) {
    if (!m || !Array.isArray(m.positions) || !Array.isArray(m.indices)) return null;
    try {
      // 容差取量化步长的一半，把量化后重合的顶点焊在一起
      const sol = Solid.fromMesh(m.positions, m.indices, 5e-4);
      return sol ? { solid: sol, geometry: Solid.toGeometry(sol) } : null;
    } catch (e) {
      console.warn('网格恢复失败：', e);
      return null;
    }
  }

  function collectProjectState() {
    return {
      appVersion: '1.0.0',
      objects: objects.map(o => ({
        id: o.id, kind: o.kind, name: o.name, params: o.params || {},
        visible: o.visible !== false, locked: !!o.locked, isResult: !!o.isResult,
        transform: {
          position: o.mesh.position.toArray(),
          rotation: [o.mesh.rotation.x, o.mesh.rotation.y, o.mesh.rotation.z],
          scale: o.mesh.scale.toArray()
        },
        featureTree: o.featureTree ? FeatureTree.serialize(o.featureTree) : null,
        drawingMeta: o.drawingMeta ? JSON.parse(JSON.stringify(o.drawingMeta)) : null,
        mesh: serializeObjectMesh(o),
        source: o.sourceFormat ? { format: o.sourceFormat, importedAt: new Date().toISOString() } : { format: 'manual', importedAt: null },
        sections: o.sectionMeta ? [o.sectionMeta] : [],
        meshMemento: o.brokenMesh ? { positions: o.brokenMesh.positions.length, triangles: o.brokenMesh.indices.length / 3 } : null
      })),
      drawingState: Object.assign({}, drawingState),
      viewOpts: Object.assign({}, viewOpts),
      activeId,
      units: { length: 'mm', scale: 1 }
    };
  }

  async function saveProject() {
    try {
      const doc = ProjectFile.build(collectProjectState());
      doc.readOnly = false;
      const issues = ProjectFile.validate(doc);
      if (issues.length) { toast('保存前校验失败：' + issues[0]); clickTone('error'); return; }
      // Electron 不实现 window.prompt，改用应用内输入框
      const name = ((await askText('项目名称', drawingState.title || '未命名项目')) || '').trim();
      if (!name) return;
      // 网格数组很大，紧凑序列化避免逐行缩进把文件撑大数倍
      const blob = new Blob([JSON.stringify(doc)], { type: 'application/json' });
      downloadBlob(name + PROJECT_EXT, blob);
      ProjectFile.writeBackup(storage, doc);
      ProjectFile.rememberRecent(storage, { path: name + PROJECT_EXT, name: name, objects: doc.objects.length });
      toast('已保存 ' + name + PROJECT_EXT + ' · ' + doc.objects.length + ' 个对象');
      clickTone('success');
    } catch (e) {
      toast('保存失败：' + e.message);
      clickTone('error');
    }
  }

  async function loadProjectFile(file) {
    try {
      const text = await file.text();
      const raw = JSON.parse(text);
      const doc = ProjectFile.migrate(raw);
      const issues = ProjectFile.validate(doc);
      if (issues.length) throw new Error('项目结构有问题：' + issues[0]);
      if (ProjectFile.isReadOnly(doc)) {
        toast('该项目为只读模式，将载入但不会覆盖原文件');
      }
      clearScene();
      invalidateSubObjects();
      // 重建对象：有特征树先按参数重算；没有树或重算失败时用存盘网格恢复
      for (const od of doc.objects) {
        let made = null;
        const base = od.featureTree && od.featureTree.base;
        if (base) made = Solid.make(base.baseType, base.params || {});
        if (!made) made = solidFromSavedMesh(od.mesh);
        if (!made) continue;
        const rec = {
          id: od.id, kind: od.kind, name: od.name, params: od.params || {},
          solid: made.solid, _baseSolid: made.solid,
          mesh: new THREE.Mesh(made.geometry, MAT),
          visible: od.visible !== false, isResult: !!od.isResult,
          drawingMeta: od.drawingMeta || null
        };
        if (od.source && od.source.format && od.source.format !== 'manual') rec.sourceFormat = od.source.format;
        if (od.sections && od.sections[0]) rec.sectionMeta = od.sections[0];
        rec.mesh.userData.rec = rec;
        if (od.transform) {
          rec.mesh.position.fromArray(od.transform.position || [0, 0, 0]);
          rec.mesh.rotation.set(...(od.transform.rotation || [0, 0, 0]));
          rec.mesh.scale.fromArray(od.transform.scale || [1, 1, 1]);
        }
        if (od.featureTree) {
          rec.featureTree = FeatureTree.deserialize(od.featureTree);
          rec.treeCache = null;
        }
        trackSolid(rec._baseSolid);
        objects.push(rec);
        scene.add(rec.mesh);
        // 有特征树的对象需要重算；失败则退回存盘网格，保证几何不丢
        if (rec.featureTree && rec.featureTree.features.length) {
          try { rebuildTree(rec, { silent: true }); } catch (e) {
            console.warn('特征树重建失败', e);
            const fb = solidFromSavedMesh(od.mesh);
            if (fb) {
              rec.solid = fb.solid; rec._baseSolid = fb.solid;
              rec.mesh.geometry.dispose();
              rec.mesh.geometry = fb.geometry;
            }
          }
        }
      }
      if (doc.drawingState) Object.assign(drawingState, doc.drawingState);
      if (doc.viewOpts) Object.assign(viewOpts, doc.viewOpts);
      applyDrawingLayout();
      activeId = doc.activeId || (objects.length ? objects[0].id : null);
      pushHistory();
      refreshAll();
      ProjectFile.rememberRecent(storage, { path: file.name, name: file.name.replace(/\.drawing$/, ''), objects: doc.objects.length });
      toast('已载入 ' + file.name + ' · ' + doc.objects.length + ' 个对象');
      clickTone('success');
    } catch (e) {
      toast('载入失败：' + e.message);
      clickTone('error');
    }
  }

  /* 示例项目 */
  function loadSample(sampleId) {
    const s = ProjectFile.sampleProjects().find(x => x.id === sampleId);
    if (!s) return;
    try {
      const spec = s.build();
      clearScene();
      const made = Solid.make(spec.base.baseType, spec.base.params);
      if (!made) { toast('示例造形失败'); return; }
      const rec = {
        id: uid(), kind: spec.base.baseType, name: s.name, params: spec.base.params,
        solid: made.solid, _baseSolid: made.solid,
        mesh: new THREE.Mesh(made.geometry, MAT), visible: true, isResult: false
      };
      rec.mesh.userData.rec = rec;
      rec.featureTree = FeatureTree.createTree(spec.base.baseType, spec.base.params);
      spec.features.forEach(f => FeatureTree.addFeature(rec.featureTree, f.type, f.params));
      trackSolid(rec._baseSolid);
      objects.push(rec); scene.add(rec.mesh);
      select(rec.id);
      rebuildTree(rec, { silent: true });
      pushHistory();
      refreshAll();
      toast('已载入示例：' + s.name);
      clickTone('success');
    } catch (e) { toast('示例载入失败：' + e.message); }
  }

  /* 自动备份 + 恢复 */
  function maybeRecoverBackup() {
    const bk = ProjectFile.readBackup(storage);
    if (!bk || !bk.doc || !bk.doc.objects || !bk.doc.objects.length) return;
    toast('检测到上次未保存的项目（' + bk.doc.objects.length + ' 个对象），可在「错误恢复」里载入');
  }

  function recoverFromBackup() {
    const bk = ProjectFile.readBackup(storage);
    if (!bk || !bk.doc) { toast('没有可恢复的备份'); return; }
    try {
      const doc = ProjectFile.migrate(bk.doc);
      const fakeFile = { name: '备份恢复.drawing', text: () => Promise.resolve(JSON.stringify(doc)) };
      loadProjectFile(fakeFile);
    } catch (e) { toast('恢复失败：' + e.message); }
  }


  /* ============================================================
     从图纸参数建模
     ------------------------------------------------------------
     用户把图纸上的尺寸标注填进表单，软件生成精确几何。
     比全自动图像识别可靠：人读图准，软件负责把参数变成几何。
     ============================================================ */
  const drawingForm = { template: 'bracket', values: {}, groupsOpen: {}, sourceObjId: null, sources: {}, genericChain: null };
  let drawingLivePreview = null; // 半透明三维预览，不进 objects 列表
  const MAT_DRAW_PREVIEW = new THREE.MeshStandardMaterial({
    color: 0x1d4f91, roughness: 0.55, metalness: 0.02, transparent: true, opacity: 0.34, depthWrite: false
  });

  function initDrawingForm() {
    drawingForm.values = DrawingParams.defaultsFor(drawingForm.template);
    drawingForm.values.sideHoleAxis = 'z';
    renderDrawingForm();
  }

  function dpUnitText(spec, val) {
    if (spec && spec.min === 0 && !(Number(val) > 0)) return '关';
    return (spec && spec.unit) || 'mm';
  }

  function syncGenericBar() {
    const bar = document.getElementById('dpGenericBar');
    const isGen = drawingForm.template === 'generic';
    if (bar) bar.style.display = isGen ? 'flex' : 'none';
    const sel = document.getElementById('dpAddFeatureKind');
    if (sel && window.FeatureCompose && !sel.dataset.ready) {
      sel.innerHTML = FeatureCompose.kinds().filter(k => k.role !== 'base').map(k =>
        '<option value="' + k.id + '">' + k.label + '</option>').join('');
      sel.dataset.ready = '1';
    }
  }

  function ensureGenericChain() {
    if (!window.FeatureCompose) return null;
    if (!drawingForm.genericChain) drawingForm.genericChain = FeatureCompose.createEmpty();
    return drawingForm.genericChain;
  }

  function renderGenericForm(host) {
    const chain = ensureGenericChain();
    if (!chain) { host.innerHTML = '<div class="hint">FeatureCompose 未加载</div>'; return; }
    const base = chain.base || { kind: 'baseCylinder', params: { dia: 88, h: 14 } };
    let html = '';
    html += '<div class="dp-fold" data-group="base"><button type="button" class="dp-hd">基体</button><div class="dp-body">';
    html += '<div class="row"><label style="font-size:var(--fs-aux)">类型</label>'
      + '<select data-gc-base-kind style="flex:1;font-size:var(--fs-ctrl)">'
      + '<option value="baseCylinder"' + (base.kind === 'baseCylinder' ? ' selected' : '') + '>圆柱基体</option>'
      + '<option value="baseBox"' + (base.kind === 'baseBox' ? ' selected' : '') + '>方体基体</option>'
      + '</select></div>';
    const bp = base.params || {};
    if (base.kind === 'baseBox') {
      [['sx','长 X'],['sy','高 Y'],['sz','宽 Z']].forEach(([k,lab]) => {
        html += '<div class="row"><label style="font-size:var(--fs-aux)">' + lab + '</label>'
          + '<input type="number" data-gc-base="' + k + '" value="' + (bp[k] != null ? bp[k] : 0) + '" step="0.5" style="flex:1;font-size:var(--fs-ctrl)"></div>';
      });
    } else {
      html += '<div class="row"><label style="font-size:var(--fs-aux)">ø 直径</label>'
        + '<input type="number" data-gc-base="dia" value="' + (bp.dia != null ? bp.dia : 88) + '" step="0.5" style="flex:1;font-size:var(--fs-ctrl)"></div>';
      html += '<div class="row"><label style="font-size:var(--fs-aux)">高度</label>'
        + '<input type="number" data-gc-base="h" value="' + (bp.h != null ? bp.h : 14) + '" step="0.5" style="flex:1;font-size:var(--fs-ctrl)"></div>';
    }
    if (base.bindingText) html += '<div class="dp-note" style="color:#2a6">' + base.bindingText + '</div>';
    html += '</div></div>';

    (chain.features || []).forEach((f, idx) => {
      const meta = FeatureCompose.byId[f.kind] || { label: f.kind, defaults: {} };
      const params = Object.assign({}, meta.defaults || {}, f.params || {});
      html += '<div class="dp-fold" data-group="f' + idx + '"><button type="button" class="dp-hd">'
        + (f.label || meta.label) + '<span style="color:var(--ink-3);font-weight:400">#' + (idx + 1) + '</span></button><div class="dp-body">';
      if (f.bindingText || f.note) {
        html += '<div class="dp-note" style="color:#2a">' + (f.bindingText || ('来源：' + f.note)) + '</div>';
      }
      Object.keys(params).forEach(k => {
        if (typeof params[k] === 'boolean') {
          html += '<div class="row"><label style="font-size:var(--fs-aux)">' + k + '</label>'
            + '<select data-gc-f="' + idx + '" data-gc-k="' + k + '" style="flex:1;font-size:var(--fs-ctrl)">'
            + '<option value="true"' + (params[k] ? ' selected' : '') + '>是</option>'
            + '<option value="false"' + (!params[k] ? ' selected' : '') + '>否</option></select></div>';
        } else {
          html += '<div class="row"><label style="font-size:var(--fs-aux)">' + k + '</label>'
            + '<input type="number" data-gc-f="' + idx + '" data-gc-k="' + k + '" value="' + params[k] + '" step="0.5" style="flex:1;font-size:var(--fs-ctrl)"></div>';
        }
      });
      html += '<div style="display:flex;gap:var(--sp-2);margin-top:var(--sp-1)">'
        + '<button type="button" class="btn" data-gc-bind="' + idx + '" style="font-size:11px;flex:1">绑定标注</button>'
        + '<button type="button" class="btn" data-gc-del="' + idx + '" style="font-size:11px">删除</button></div>';
      html += '</div></div>';
    });
    host.innerHTML = html;

    host.querySelectorAll('.dp-hd').forEach(btn => {
      btn.addEventListener('click', () => btn.parentElement.classList.toggle('collapsed'));
    });
    host.querySelectorAll('[data-gc-base-kind]').forEach(sel => {
      sel.addEventListener('change', () => {
        chain.base.kind = sel.value;
        chain.base.params = Object.assign({}, FeatureCompose.byId[sel.value].defaults);
        renderDrawingForm(); scheduleDrawPreview();
      });
    });
    host.querySelectorAll('[data-gc-base]').forEach(inp => {
      inp.addEventListener('input', () => {
        chain.base.params = chain.base.params || {};
        chain.base.params[inp.dataset.gcBase] = parseFloat(inp.value);
        scheduleDrawPreview();
      });
    });
    host.querySelectorAll('input[data-gc-f]').forEach(inp => {
      inp.addEventListener('input', () => {
        const f = chain.features[Number(inp.dataset.gcF)];
        if (!f) return;
        f.params = f.params || {};
        f.params[inp.dataset.gcK] = parseFloat(inp.value);
        scheduleDrawPreview();
      });
    });
    host.querySelectorAll('select[data-gc-f]').forEach(sel => {
      sel.addEventListener('change', () => {
        const f = chain.features[Number(sel.dataset.gcF)];
        if (!f) return;
        f.params = f.params || {};
        f.params[sel.dataset.gcK] = sel.value === 'true';
        scheduleDrawPreview();
      });
    });
    host.querySelectorAll('[data-gc-del]').forEach(btn => {
      btn.addEventListener('click', () => {
        chain.features.splice(Number(btn.dataset.gcDel), 1);
        renderDrawingForm(); scheduleDrawPreview();
      });
    });
    host.querySelectorAll('[data-gc-bind]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const f = chain.features[Number(btn.dataset.gcBind)];
        if (!f) return;
        const raw = await askText('标注原文（如 ø52 / R15 / 30）', f.bindingText ? f.bindingText.replace(/^来自标注\s*/, '') : 'ø52');
        if (raw === null) return;
        const notes = DrawingParams.parseDrawingNotes(raw);
        const ann = notes[0] || { text: raw, value: parseFloat(raw), kind: 'length' };
        FeatureCompose.bindAnnotation(chain, { featureId: f.id }, ann);
        // 同步到参数来源表，供固定模板路径也能显示
        drawingForm.sources = drawingForm.sources || {};
        drawingForm.sources[f.id] = DrawingParams.formatSource(ann);
        renderDrawingForm(); scheduleDrawPreview();
        toast('已绑定 ' + (f.bindingText || ''));
      });
    });
  }


  function drawingBuildInput() {
    if (drawingForm.template === 'generic') {
      return { chain: ensureGenericChain(), sources: drawingForm.sources };
    }
    return Object.assign({}, drawingForm.values, { sources: drawingForm.sources });
  }

  function renderDrawingForm() {
    const host = document.getElementById('dpForm');
    if (!host) return;
    const tpl = DrawingParams.TEMPLATES[drawingForm.template];
    if (!tpl) return;
    syncGenericBar();
    if (drawingForm.template === 'generic') {
      renderGenericForm(host);
      return;
    }
    const openNow = {};
    host.querySelectorAll('.dp-fold').forEach(el => {
      openNow[el.dataset.group] = !el.classList.contains('collapsed');
    });
    Object.assign(drawingForm.groupsOpen, openNow);
    const groups = (DrawingParams.groupsFor ? DrawingParams.groupsFor(drawingForm.template) : null)
      || [{ id: 'all', title: '参数', keys: tpl.keys }];
    let html = '';
    groups.forEach(group => {
      const known = drawingForm.groupsOpen[group.id];
      const allOff = group.optional && group.keys.every(k => !(Number(drawingForm.values[k]) > 0));
      const collapsed = known === false || (known !== true && !!group.optional && allOff);
      html += '<div class="dp-fold' + (collapsed ? ' collapsed' : '') + '" data-group="' + group.id + '">';
      html += '<button type="button" class="dp-hd">' + group.title
        + (group.optional && allOff ? '<span style="color:var(--ink-3);font-weight:400">关</span>' : '<span></span>')
        + '</button><div class="dp-body">';
      if (group.optional) {
        html += '<div class="dp-note">填 0 表示不做这个特征。</div>';
      }
      group.keys.forEach(k => {
        const spec = DrawingParams.SPECS[k];
        if (!spec) return;
        const val = drawingForm.values[k] !== undefined ? drawingForm.values[k] : spec.def;
        const hint = spec.hint ? spec.hint + ' ' : '';
        const label = (tpl.labels && tpl.labels[k]) || spec.label;
        const title = spec.note || '';
        const src = drawingForm.sources && drawingForm.sources[k];
        const srcText = src ? (typeof src === 'string' ? src : (DrawingParams.formatSource ? DrawingParams.formatSource(src) : '')) : '';
        html += '<div class="row">'
          + '<label style="font-size:var(--fs-aux)" title="' + title + '">' + hint + label + '</label>'
          + '<input type="number" data-dp="' + k + '" value="' + val + '" step="0.5" '
          + 'min="' + spec.min + '" max="' + spec.max + '" title="' + title + '" style="flex:1;font-size:var(--fs-ctrl)">'
          + '<span class="u" data-dp-unit="' + k + '" style="width:22px;font-size:var(--fs-aux)">' + dpUnitText(spec, val) + '</span>'
          + '</div>';
        if (srcText) {
          html += '<div class="dp-note" style="margin:0 0 var(--sp-2) 84px;color:#2a6;font-size:var(--fs-aux)">' + srcText + '</div>';
        }
      });
      if (group.sideAxis) {
        const ax = drawingForm.values.sideHoleAxis || 'z';
        html += '<div class="row">'
          + '<label style="font-size:var(--fs-aux)">侧孔轴向</label>'
          + '<select data-dp-axis="sideHoleAxis" style="flex:1;font-size:var(--fs-ctrl)" title="侧面通孔的钻入方向，X/Z 为水平">'
          + '<option value="z"' + (ax === 'z' ? ' selected' : '') + '>Z 水平（前后）</option>'
          + '<option value="x"' + (ax === 'x' ? ' selected' : '') + '>X 水平（左右）</option>'
          + '<option value="y"' + (ax === 'y' ? ' selected' : '') + '>Y 竖直</option>'
          + '</select></div>';
      }
      html += '</div></div>';
    });
    host.innerHTML = html;
    host.querySelectorAll('.dp-hd').forEach(btn => {
      btn.addEventListener('click', () => {
        const fold = btn.parentElement;
        fold.classList.toggle('collapsed');
        drawingForm.groupsOpen[fold.dataset.group] = !fold.classList.contains('collapsed');
      });
    });
    host.querySelectorAll('input[data-dp]').forEach(inp => {
      inp.addEventListener('input', () => {
        const key = inp.dataset.dp;
        drawingForm.values[key] = parseFloat(inp.value);
        const spec = DrawingParams.SPECS[key];
        const unit = inp.parentElement.querySelector('[data-dp-unit]');
        if (unit) unit.textContent = dpUnitText(spec, drawingForm.values[key]);
        scheduleDrawPreview();
      });
    });
    host.querySelectorAll('select[data-dp-axis]').forEach(sel => {
      sel.addEventListener('change', () => {
        drawingForm.values[sel.dataset.dpAxis] = sel.value;
        scheduleDrawPreview();
      });
    });
  }

  function showDpStep(n) {
    const step = n < 1 ? 1 : n > 3 ? 3 : n;
    [1, 2, 3].forEach(i => {
      const el = document.getElementById('dpStep' + i);
      if (el) el.style.display = i === step ? 'block' : 'none';
      const tab = document.querySelector('#dpSteps [data-dp-step="' + i + '"]');
      if (tab) tab.classList.toggle('on', i === step);
    });
    if (step === 3) drawPreview();
  }

  function focusDrawingStep(n) {
    openSection('secDrawing');
    showDpStep(n);
  }

  function clearDrawingLivePreview() {
    if (!drawingLivePreview) return;
    try {
      scene.remove(drawingLivePreview.mesh);
      if (drawingLivePreview.mesh && drawingLivePreview.mesh.geometry) drawingLivePreview.mesh.geometry.dispose();
      if (typeof releaseObjectSolids === 'function') releaseObjectSolids(drawingLivePreview);
      else {
        if (drawingLivePreview.solid && drawingLivePreview.solid.delete) drawingLivePreview.solid.delete();
        if (drawingLivePreview._baseSolid && drawingLivePreview._baseSolid.delete && drawingLivePreview._baseSolid !== drawingLivePreview.solid) drawingLivePreview._baseSolid.delete();
      }
    } catch (e) { console.warn('清理图纸预览失败', e); }
    drawingLivePreview = null;
  }
  function syncGenerateButtons() {
    const gen = document.getElementById('dpGenerate');
    const neu = document.getElementById('dpGenerateNew');
    const has = !!(drawingForm.sourceObjId && getObj(drawingForm.sourceObjId));
    if (gen) gen.textContent = has ? '更新此模型' : '生成模型';
    if (neu) neu.style.display = has ? '' : 'none';
  }
  function openDrawingFormForObject(o) {
    if (!o) return false;
    const meta = o.drawingMeta;
    if (meta && meta.template && DrawingParams.TEMPLATES[meta.template]) {
      drawingForm.template = meta.template;
      drawingForm.values = Object.assign(DrawingParams.defaultsFor(meta.template), meta.values || {});
      drawingForm.sources = Object.assign({}, meta.sources || {});
      drawingForm.genericChain = meta.genericChain ? JSON.parse(JSON.stringify(meta.genericChain)) : (meta.template === 'generic' && window.FeatureCompose ? FeatureCompose.createEmpty() : null);
      drawingForm.sourceObjId = o.id;
    } else if (o.featureTree && o.featureTree.base) {
      // 无图纸元数据时，至少带回基体参数，模板保持当前
      Object.assign(drawingForm.values, o.featureTree.base.params || o.params || {});
      drawingForm.sourceObjId = o.id;
    } else {
      return false;
    }
    const tplSel = document.getElementById('dpTemplate');
    if (tplSel) tplSel.value = drawingForm.template;
    renderDrawingForm();
    syncGenerateButtons();
    focusDrawingStep(2);
    scheduleDrawPreview();
    toast('已载入「' + o.name + '」参数，可继续修改');
    return true;
  }
  let dpPreviewTimer = null;
  function scheduleDrawPreview() {
    clearTimeout(dpPreviewTimer);
    dpPreviewTimer = setTimeout(drawPreview, 320);
  }

  /* 实时预览：文字概况 + 半透明三维预览（复用特征树缓存） */
  function drawPreview() {
    const out = document.getElementById('dpPreview');
    if (!out) return;
    const r = DrawingParams.build(drawingForm.template, drawingBuildInput());
    if (!r.ok) {
      out.style.color = '#B4472A';
      out.textContent = r.errors.map(e => e.message).join('\n');
      clearDrawingLivePreview();
      return;
    }
    out.style.color = 'var(--ink-2)';
    const env = r.meta.envelope;
    const lines = [r.meta.summary];
    if (env) {
      lines.push('外形 ' + trimMm(env.x) + ' × ' + trimMm(env.z) + ' × ' + trimMm(env.y) + ' mm（长×宽×高）');
    }
    lines.push('特征 ' + r.features.length + ' 个'
      + (r.meta.holes != null ? ' · 孔 ' + r.meta.holes + ' 个' : '')
      + (r.meta.totalHeight != null ? ' · 总高 ' + r.meta.totalHeight + ' mm' : ''));
    if (drawingForm.template === 'bracket' && Number(drawingForm.values.sideHoleDia) > 0) {
      const ax = drawingForm.values.sideHoleAxis || 'z';
      lines.push('侧面通孔沿 ' + ax.toUpperCase() + (ax === 'y' ? '（竖直）' : '（水平）'));
    }
    // 三维预览
    if (!Solid.ready) {
      lines.push('几何内核加载中，三维预览稍后出现…');
      out.textContent = lines.join('\n');
      return;
    }
    try {
      if (!drawingLivePreview) {
        const made0 = Solid.make(r.base.baseType, r.base.params);
        if (!made0) throw new Error('预览基体失败');
        drawingLivePreview = {
          id: 'drawing-live-preview',
          kind: r.base.baseType,
          name: '图纸预览',
          params: r.base.params,
          solid: made0.solid,
          _baseSolid: made0.solid,
          mesh: new THREE.Mesh(made0.geometry, MAT_DRAW_PREVIEW),
          visible: true,
          isResult: false,
          featureTree: FeatureTree.createTree(r.base.baseType, r.base.params),
          treeCache: null,
          _preview: true
        };
        drawingLivePreview.mesh.userData.rec = drawingLivePreview;
        drawingLivePreview.mesh.raycast = function () {}; // 不参与点选
        scene.add(drawingLivePreview.mesh);
        if (typeof trackSolid === 'function') trackSolid(drawingLivePreview._baseSolid);
      }
      // 刷新树参数
      drawingLivePreview.featureTree = FeatureTree.createTree(r.base.baseType, r.base.params);
      r.features.forEach(f => {
        const node = FeatureTree.addFeature(drawingLivePreview.featureTree, f.type, Object.assign({}, f.params));
        node.op = f.op;
        node.label = f.note || node.label;
      });
      drawingLivePreview.kind = r.base.baseType;
      drawingLivePreview.params = r.base.params;
      const res = rebuildTree(drawingLivePreview, { silent: true, reuse: true });
      if (!res) {
        lines.push('三维预览暂不可用（特征求值失败）');
      } else {
        const st = Solid.stats(drawingLivePreview.solid);
        lines.push('三维预览已更新 · ' + st.tri + ' 面 · 体积 ' + Math.round(st.volume) + ' mm³');
        try { if (mode === 'model') renderer.render(scene, camera); } catch (e) {}
      }
    } catch (e) {
      console.warn('图纸三维预览失败', e);
      lines.push('三维预览失败：' + (e && e.message ? e.message : e));
      clearDrawingLivePreview();
    }
    out.textContent = lines.join('\n');
  }

  function trimMm(v) {
    if (!Number.isFinite(v)) return '—';
    const n = Math.round(v * 10) / 10;
    return Math.abs(n - Math.round(n)) < 1e-6 ? String(Math.round(n)) : n.toFixed(1);
  }

  /* 生成后对照参数包络和孔数。偏差写进预览和提示，不单靠肉眼看模型。 */
  function sanityAgainstParams(built, solid) {
    const bb = solid && solid.boundingBox ? solid.boundingBox() : null;
    if (!bb || !built.meta || !built.meta.envelope) return { msg: '', warn: false };
    const m = {
      x: bb.max[0] - bb.min[0],
      y: bb.max[1] - bb.min[1],
      z: bb.max[2] - bb.min[2]
    };
    const e = built.meta.envelope;
    const slack = built.meta.slack || { x: 0, y: 0, z: 0 };
    const tol = 1.2;
    const worst = Math.max(Math.abs(m.x - e.x), Math.abs(m.y - e.y), Math.abs(m.z - e.z));
    let warn = m.x > e.x + tol || m.x < e.x - (slack.x || 0) - tol
      || m.y > e.y + tol || m.y < e.y - (slack.y || 0) - tol
      || m.z > e.z + tol || m.z < e.z - (slack.z || 0) - tol;
    const holes = built.features.filter(f => f.type === 'hole' || f.type === 'blindHole' || f.type === 'countersinkCyl' || f.type === 'counterbore' || f.type === 'countersink').length;
    const expect = built.meta.holes;
    if (expect != null && holes !== expect) warn = true;
    let genus = null;
    try { genus = solid.genus ? solid.genus() : null; } catch (err) { genus = null; }
    if ((expect || 0) > 0 && genus === 0) warn = true;
    let msg = '实测 ' + trimMm(m.x) + '×' + trimMm(m.z) + '×' + trimMm(m.y)
      + ' mm，参数 ' + trimMm(e.x) + '×' + trimMm(e.z) + '×' + trimMm(e.y)
      + ' mm，最大偏差 ' + worst.toFixed(2) + ' mm'
      + ' · 孔 ' + holes + ' 个';
    if (expect != null) msg += '（参数 ' + expect + ' 个）';
    if (genus != null) msg += ' · 拓扑通孔 ' + genus;
    if ((expect || 0) > 0 && genus === 0) msg += '。孔没有切到材料';
    else if (expect != null && holes !== expect) msg += '。孔数和参数不一致';
    else if (warn) msg += '。外形和参数不一致';
    return { msg, warn, worst };
  }

  /* 一键生成 / 更新：造基体 + 特征链；默认替换同源物体 */
  function generateFromDrawing(opts) {
    opts = opts || {};
    const forceNew = !!opts.forceNew;
    const r = DrawingParams.build(drawingForm.template, drawingBuildInput());
    if (!r.ok) {
      toast('参数有问题：' + r.errors[0].message);
      clickTone('error');
      return null;
    }
    if (!Solid.ready) { toast('几何内核还在加载…'); return null; }

    const t0 = performance.now();
    const made = Solid.make(r.base.baseType, r.base.params);
    if (!made) { toast('基体造形失败'); clickTone('error'); return null; }

    const target = (!forceNew && drawingForm.sourceObjId) ? getObj(drawingForm.sourceObjId) : null;
    const tplName = DrawingParams.TEMPLATES[drawingForm.template].name;
    const drawingMeta = {
      template: drawingForm.template,
      values: Object.assign({}, drawingForm.values),
      updatedAt: Date.now(),
      sources: Object.assign({}, drawingForm.sources || {}),
      genericChain: drawingForm.template === 'generic' ? JSON.parse(JSON.stringify(drawingForm.genericChain || null)) : null
    };

    let rec = target;
    if (rec) {
      // 更新此模型：替换几何与特征树，保留 id/名称习惯
      try {
        if (typeof releaseObjectSolids === 'function') releaseObjectSolids(rec);
        if (rec.mesh && rec.mesh.geometry) rec.mesh.geometry.dispose();
      } catch (e) { console.warn(e); }
      rec.kind = r.base.baseType;
      rec.params = r.base.params;
      rec.solid = made.solid;
      rec._baseSolid = made.solid;
      rec.mesh.geometry = made.geometry;
      rec.mesh.material = MAT;
      rec.drawingMeta = drawingMeta;
      if (!String(rec.name || '').includes('图纸建模')) rec.name = '图纸建模 · ' + tplName;
      rec.featureTree = FeatureTree.createTree(r.base.baseType, r.base.params);
      rec.treeCache = null;
      rec.treeSteps = [];
    } else {
      rec = {
        id: uid(), kind: r.base.baseType,
        name: '图纸建模 · ' + tplName,
        params: r.base.params,
        solid: made.solid, _baseSolid: made.solid,
        mesh: new THREE.Mesh(made.geometry, MAT),
        visible: true, isResult: false,
        drawingMeta: drawingMeta
      };
      rec.mesh.userData.rec = rec;
      rec.featureTree = FeatureTree.createTree(r.base.baseType, r.base.params);
      objects.push(rec);
      scene.add(rec.mesh);
    }

    r.features.forEach(f => {
      const params = Object.assign({}, f.params);
      const node = FeatureTree.addFeature(rec.featureTree, f.type, params);
      node.op = f.op;
      node.label = f.source || f.note || node.label;
      if (f.source) node.source = f.source;
    });

    trackSolid(rec._baseSolid);
    select(rec.id);

    const res = rebuildTree(rec, { silent: true });
    if (!res) {
      if (!target) {
        FeatureTree.removeFeature(rec.featureTree, rec.featureTree.features.slice(-1)[0]?.id);
        // 新物体失败则移除（静默，避免二次 toast）
        const i = objects.findIndex(o => o.id === rec.id);
        if (i >= 0) {
          scene.remove(rec.mesh);
          if (rec.mesh.geometry) rec.mesh.geometry.dispose();
          objects.splice(i, 1);
        }
      }
      toast('生成失败：特征结果为空，请检查参数');
      clickTone('error');
      return null;
    }

    drawingForm.sourceObjId = rec.id;
    clearDrawingLivePreview();
    syncGenerateButtons();
    pushHistory();
    refreshAll();
    const st = Solid.stats(rec.solid);
    const check = sanityAgainstParams(r, rec.solid);
    const preview = document.getElementById('dpPreview');
    const verb = target ? '已更新。' : '已生成。';
    if (preview && check.msg) {
      preview.style.color = check.warn ? '#B4472A' : 'var(--ink-2)';
      preview.textContent = (check.warn ? '请核对：' : verb) + check.msg;
    }
    toast((check.warn ? '请核对：' : (target ? '已更新 ' : '已生成 '))
      + tplName
      + ' · ' + st.tri + ' 面 · 体积 ' + Math.round(st.volume) + ' mm³ · '
      + (check.msg || msText(performance.now() - t0)));
    clickTone(check.warn ? 'error' : 'success');
    return rec;
  }

  /* 从图片提取标注（尽力而为） */
  async function extractNotesFromImage(file) {
    const out = document.getElementById('dpNotes');
    if (!out || !file) return;
    out.textContent = '正在识别…';
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = URL.createObjectURL(file);
      });
      const det = await ModelImporter.detectImageDimensions(img);
      URL.revokeObjectURL(img.src);
      if (!det.supported) {
        out.textContent = '当前环境不支持文字识别，请手工填写参数。';
        return;
      }
      const notes = DrawingParams.parseDrawingNotes(det.text || '');
      if (!notes.length) {
        out.textContent = '未识别到尺寸标注，请手工填写。';
        return;
      }
      const lines = notes.slice(0, 20).map(n => {
        if (n.kind === 'countedDiameter') return n.count + '×ø' + n.value;
        if (n.kind === 'diameter') return 'ø' + n.value;
        if (n.kind === 'radius') return 'R' + n.value;
        return String(n.value);
      });
      out.textContent = '识别到：' + lines.join('、');
      // 建议值（不自动覆盖，让用户确认）
      const sug = DrawingParams.suggestParams(notes, drawingForm.template);
      const sugText = Object.keys(sug).map(k => {
        const spec = DrawingParams.SPECS[k];
        return (spec ? spec.label : k) + '→' + sug[k];
      }).join('，');
      if (sugText) {
        out.textContent += '\n建议：' + sugText + '（点「应用建议」填入）';
        out.dataset.suggest = JSON.stringify(sug);
        const btn = document.getElementById('dpApplySug');
        if (btn) btn.style.display = 'inline-block';
      }
    } catch (e) {
      out.textContent = '识别失败：' + e.message;
    }
  }

  (function bindDrawingParams() {
    const sec = document.getElementById('secDrawing');
    if (!sec) return;

    const tplSel = document.getElementById('dpTemplate');
    if (tplSel) {
      tplSel.innerHTML = Object.keys(DrawingParams.TEMPLATES)
        .map(k => '<option value="' + k + '">' + DrawingParams.TEMPLATES[k].name + '</option>').join('');
      tplSel.onchange = () => {
        drawingForm.template = tplSel.value;
        drawingForm.values = DrawingParams.defaultsFor(tplSel.value);
        drawingForm.values.sideHoleAxis = 'z';
        drawingForm.groupsOpen = {};
        if (tplSel.value === 'generic') {
          drawingForm.genericChain = window.FeatureCompose ? FeatureCompose.createEmpty() : null;
        }
        renderDrawingForm();
        drawPreview();
        const desc = document.getElementById('dpDesc');
        if (desc) desc.textContent = DrawingParams.TEMPLATES[tplSel.value].desc;
      };
    }

    const addFeat = document.getElementById('dpAddFeature');
    if (addFeat) addFeat.onclick = () => {
      if (drawingForm.template !== 'generic') { toast('请先选择「通用特征组合」模板'); return; }
      const chain = ensureGenericChain();
      if (!chain) return;
      const kind = (document.getElementById('dpAddFeatureKind') || {}).value || 'boss';
      const meta = FeatureCompose.byId[kind];
      chain.features.push({
        id: 'f' + Date.now().toString(36),
        kind: kind,
        label: meta ? meta.label : kind,
        params: Object.assign({}, meta && meta.defaults || {})
      });
      renderDrawingForm(); scheduleDrawPreview();
    };
    const sampleBtn = document.getElementById('dpSampleBracket');
    if (sampleBtn) sampleBtn.onclick = () => {
      if (!window.FeatureCompose) return;
      drawingForm.template = 'generic';
      drawingForm.genericChain = FeatureCompose.sampleBracket();
      if (tplSel) tplSel.value = 'generic';
      const desc = document.getElementById('dpDesc');
      if (desc) desc.textContent = DrawingParams.TEMPLATES.generic.desc;
      renderDrawingForm(); scheduleDrawPreview();
      toast('已载入多特征支架样例（通用特征链）');
    };

    document.querySelectorAll('#dpSteps [data-dp-step]').forEach(btn => {
      btn.addEventListener('click', () => showDpStep(parseInt(btn.dataset.dpStep, 10)));
    });
    const toParams = document.getElementById('dpToParams');
    if (toParams) toParams.onclick = () => showDpStep(2);
    const toPreview = document.getElementById('dpToPreview');
    if (toPreview) toPreview.onclick = () => showDpStep(3);
    const backNotes = document.getElementById('dpBackNotes');
    if (backNotes) backNotes.onclick = () => showDpStep(1);
    const backParams = document.getElementById('dpBackParams');
    if (backParams) backParams.onclick = () => showDpStep(2);

    const gen = document.getElementById('dpGenerate');
    if (gen) gen.onclick = () => generateFromDrawing({ forceNew: false });
    const genNew = document.getElementById('dpGenerateNew');
    if (genNew) genNew.onclick = () => generateFromDrawing({ forceNew: true });
    syncGenerateButtons();

    const reset = document.getElementById('dpReset');
    if (reset) reset.onclick = () => {
      drawingForm.values = DrawingParams.defaultsFor(drawingForm.template);
      drawingForm.values.sideHoleAxis = 'z';
      drawingForm.sources = {};
      if (drawingForm.template === 'generic' && window.FeatureCompose) {
        drawingForm.genericChain = FeatureCompose.createEmpty();
      }
      renderDrawingForm();
      drawPreview();
    };

    const fileInput = document.getElementById('dpImageInput');
    const pick = document.getElementById('dpPickImage');
    if (pick && fileInput) {
      pick.onclick = () => fileInput.click();
      fileInput.onchange = e => {
        const f = e.target.files[0];
        if (f) extractNotesFromImage(f);
        e.target.value = '';
      };
    }

    const applySug = document.getElementById('dpApplySug');
    if (applySug) applySug.onclick = () => {
      const notes = document.getElementById('dpNotes');
      if (!notes || !notes.dataset.suggest) return;
      try {
        const sug = JSON.parse(notes.dataset.suggest);
        Object.keys(sug).forEach(k => {
          if (DrawingParams.SPECS[k]) drawingForm.values[k] = sug[k];
        });
        renderDrawingForm();
        drawPreview();
        focusDrawingStep(2);
        toast('已填入建议值，请核对后生成');
      } catch (e) {}
    };

    /* 千问 VL 只提供候选参数；最终仍走本表单的规格与范围校验。 */
    window.__dsApplyDrawingRecognition = function (result) {
      if (!result || !result.params || typeof result.params !== 'object') {
        return { ok: false, message: '识别结果中没有可填入的参数' };
      }
      const suggested = DrawingParams.TEMPLATES[result.suggestedTemplate]
        ? result.suggestedTemplate : drawingForm.template;
      const acceptedFor = template => {
        const tpl = DrawingParams.TEMPLATES[template];
        const accepted = {};
        let rejected = 0;
        Object.keys(result.params).forEach(key => {
          const spec = DrawingParams.SPECS[key];
          const value = Number(result.params[key]);
          if (!tpl || !tpl.keys.includes(key) || !spec || !Number.isFinite(value)
            || value < spec.min || value > spec.max) {
            rejected++;
            return;
          }
          accepted[key] = value;
        });
        return { accepted, rejected };
      };
      let template = suggested;
      let picked = acceptedFor(template);
      if (!Object.keys(picked.accepted).length && template !== drawingForm.template) {
        template = drawingForm.template;
        picked = acceptedFor(template);
      }
      const keys = Object.keys(picked.accepted);
      if (!keys.length) {
        return { ok: false, message: '识别参数不属于当前模板或超出允许范围，未改动表单' };
      }
      if (template !== drawingForm.template) {
        drawingForm.template = template;
        drawingForm.values = DrawingParams.defaultsFor(template);
        drawingForm.values.sideHoleAxis = drawingForm.values.sideHoleAxis || 'z';
        if (tplSel) tplSel.value = template;
        const desc = document.getElementById('dpDesc');
        if (desc) desc.textContent = DrawingParams.TEMPLATES[template].desc;
      }
      Object.assign(drawingForm.values, picked.accepted);
      drawingForm.sources = drawingForm.sources || {};
      keys.forEach(k => {
        const v = picked.accepted[k];
        const spec = DrawingParams.SPECS[k];
        const hint = (spec && spec.hint) || '';
        const text = hint.indexOf('ø') >= 0 || hint.indexOf('R') >= 0 ? (hint.trim() + v) : String(v);
        drawingForm.sources[k] = DrawingParams.formatSource({ text: text, value: v });
      });
      if (Array.isArray(result.dims)) {
        result.dims.forEach(d => {
          if (!d || !d.paramKey) return;
          drawingForm.sources[d.paramKey] = DrawingParams.formatSource(d);
        });
      }
      renderDrawingForm();
      drawPreview();
      focusDrawingStep(2);
      const suffix = picked.rejected ? '；' + picked.rejected + ' 项未采用' : '';
      return {
        ok: true,
        message: '已填入 ' + keys.length + ' 项到「' + DrawingParams.TEMPLATES[template].name + '」'
          + suffix + '，请核对后生成模型'
      };
    };

    initDrawingForm();
    showDpStep(1);
    const desc0 = document.getElementById('dpDesc');
    if (desc0 && DrawingParams.TEMPLATES[drawingForm.template]) {
      desc0.textContent = DrawingParams.TEMPLATES[drawingForm.template].desc;
    }
    drawPreview();
  })();

  /* ---------- 智能标注识别 UI ----------
     流程：粘贴/输入图上全部标注 → 一键分析 → 按置信度分组展示 → 勾选采用

     为什么不是「框选自动 OCR」：
       浏览器原生 TextDetector 在正式版 Chrome/Edge 中不可用（实测 undefined）。
       与其做一个识别率低、还要人手改错字的 OCR，不如把力气花在
       「这些数字分别属于哪个参数」——那才是真正费神的环节。
  */
  const noteScan = { result: null };

  function openNoteScan() {
    const box = document.getElementById('nsPanel');
    if (!box) return;
    box.style.display = 'block';
    const inp = document.getElementById('nsInput');
    if (inp) inp.focus();
  }

  function closeNoteScan() {
    const box = document.getElementById('nsPanel');
    if (box) box.style.display = 'none';
  }

  /* 运行分析并渲染结果 */
  /* 运行分析（从输入框取文字） */
  function runNoteScan() {
    const inp = document.getElementById('nsInput');
    if (!inp) return;
    const text = inp.value.trim();
    if (!text) {
      const out = document.getElementById('nsResult');
      if (out) out.innerHTML = '<div class="hint">请先粘贴或输入图纸上的尺寸标注</div>';
      return;
    }
    const r = NoteSmart.analyze(text, DrawingParams.SPECS);
    noteScan.result = r;
    renderNoteScanResult(r);
  }

  /* 渲染分析结果（供输入框分析和图纸点选共用） */
  function renderNoteScanResult(r) {
    const out = document.getElementById('nsResult');
    if (!out) return;

    if (!r.assignments.length && !r.unmatched.length) {
      out.innerHTML = '<div class="hint">没有识别到任何尺寸，请检查格式（如 ø52 / R15 / 2×ø12 / 30）</div>';
      return;
    }

    const high = r.assignments.filter(a => a.confidence >= 0.7);
    const mid = r.assignments.filter(a => a.confidence >= 0.45 && a.confidence < 0.7);
    const low = r.assignments.filter(a => a.confidence < 0.45);

    const row = (a, checked) => {
      const spec = DrawingParams.SPECS[a.key];
      const label = spec ? spec.label : (a.key || '待定');
      const pct = Math.round(a.confidence * 100);
      const color = a.confidence >= 0.7 ? '#1D4F91' : a.confidence >= 0.45 ? '#8A5A00' : '#6E685C';
      const fromPos = a.from === 'position' || (a.evidence && a.evidence.indexOf('位置线索') >= 0);
      return '<label style="display:flex;align-items:center;gap:var(--sp-2);padding:var(--sp-1) var(--sp-2);border-radius:var(--r-ctrl);border:1px solid var(--line-2);margin-bottom:3px;cursor:pointer">'
        + '<input type="checkbox" data-ns-key="' + (a.key || '') + '" data-ns-val="' + a.value + '" ' + (checked ? 'checked' : '') + ' style="flex:0 0 auto">'
        + '<span style="font-size:var(--fs-aux);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + a.evidence + '">'
        + (fromPos ? '◎ ' : '') + label + '</span>'
        + '<span style="font-size:12px;font-weight:600;min-width:42px;text-align:right">' + a.value + '</span>'
        + '<span style="font-size:10px;color:' + color + ';min-width:32px;text-align:right">' + pct + '%</span>'
        + '</label>';
    };

    let html = '<div style="display:flex;align-items:center;gap:8px;margin:6px 0 4px;flex-wrap:wrap">'
      + '<span style="font-size:11px;color:var(--ink-3)">共 ' + r.summary.totalTokens + ' 条</span>'
      + '<span style="font-size:11px;color:#1D4F91">高置信 ' + r.summary.highConfidence + '</span>'
      + '<span style="font-size:11px;color:#8A5A00">待确认 ' + r.summary.needsConfirm + '</span>';
    if (r.positionApplied && r.positionApplied.length) {
      html += '<span style="font-size:11px;color:#1D4F91">位置改判 ' + r.positionApplied.length + '</span>';
    }
    html += '</div>';

    /* 位置线索改判记录 */
    if (r.positionApplied && r.positionApplied.length) {
      html += '<div style="margin:4px 0 6px;padding:var(--sp-1) var(--sp-2);background:var(--sel-bg);border:1px solid var(--sel-line);border-radius:var(--r-ctrl);font-size:var(--fs-aux);color:#1D4F91;line-height:1.6">';
      html += r.positionApplied.map(p => '◎ ' + p.reason).join('<br>');
      html += '</div>';
    }

    if (high.length) {
      html += '<div style="font-size:var(--fs-aux);color:#1D4F91;margin:var(--sp-2) 0 var(--sp-1)">✓ 高置信（已勾选）</div>';
      html += high.map(a => row(a, true)).join('');
    }
    if (mid.length) {
      html += '<div style="font-size:var(--fs-aux);color:#8A5A00;margin:var(--sp-2) 0 var(--sp-1)">? 需确认</div>';
      html += mid.map(a => row(a, false)).join('');
    }
    if (low.length) {
      const realLow = low.filter(a => a.key);
      if (realLow.length) {
        html += '<div style="font-size:var(--fs-aux);color:var(--ink-3);margin:var(--sp-2) 0 var(--sp-1)">· 低置信（请对照图纸）</div>';
        html += realLow.map(a => row(a, false)).join('');
      }
    }
    if (r.unmatched.length) {
      html += '<div style="font-size:var(--fs-aux);color:var(--ink-3);margin:var(--sp-2) 0 var(--sp-1)">未分配</div>';
      html += r.unmatched.map(u =>
        '<div style="padding:var(--sp-1) var(--sp-2);font-size:11px;color:var(--ink-3);border:1px dashed var(--line-2);border-radius:var(--r-ctrl);margin-bottom:3px">'
        + u.raw + ' — ' + u.reason + '</div>').join('');
    }
    if (r.warnings.length) {
      html += '<div style="margin:var(--sp-2) 0 var(--sp-1);padding:6px 8px;background:var(--warn-soft);border:1px solid rgba(180,71,42,.35);border-radius:var(--r-ctrl);font-size:11px;color:#B4472A">'
        + r.warnings.map(w => '⚠ ' + w).join('<br>') + '</div>';
    }

    out.innerHTML = html;
    out.querySelectorAll('input[data-ns-key]').forEach(cb => {
      cb.addEventListener('change', updateNsApplyLabel);
    });
    updateNsApplyLabel();
  }

  /* ---------- 图纸点选：在图上点标注 → 附近圆 → 自动归属 ----------
     流程：
       1. 用户选图纸图片
       2. 软件分析圆特征（drawing-geometry）
       3. 用户在图上点某个标注的位置，输入数值
       4. 用「附近是哪个圆」判定归属，置信度高于纯数值推断
  */
  const drawingPick = { image: null, circles: [], scale: 1, pending: [] };

  function openDrawingPick() {
    const host = document.getElementById('dgpOverlay');
    if (!host) return;
    host.style.display = 'flex';
    const out = document.getElementById('dgpStatus');
    if (out) out.textContent = '请选择图纸图片';
    const list = document.getElementById('dgpList');
    if (list) list.innerHTML = '';
    drawingPick.pending = [];
  }

  function closeDrawingPick() {
    const host = document.getElementById('dgpOverlay');
    if (host) host.style.display = 'none';
  }

  /* 载入图片并分析圆 */
  async function loadDrawingImage(file) {
    const status = document.getElementById('dgpStatus');
    const canvas = document.getElementById('dgpCanvas');
    if (!file || !canvas) return;
    if (status) status.textContent = '正在分析图形…';

    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = URL.createObjectURL(file);
    });
    drawingPick.image = img;

    // 缩放到合适显示尺寸
    const maxW = Math.min(900, window.innerWidth - 120);
    const maxH = window.innerHeight - 320;
    const s = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight, 1);
    drawingPick.scale = s;
    canvas.width = Math.round(img.naturalWidth * s);
    canvas.height = Math.round(img.naturalHeight * s);
    canvas.style.width = canvas.width + 'px';
    canvas.style.height = canvas.height + 'px';
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    // 分析圆（用缩略后的尺寸，速度更快）
    try {
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const gray = DrawingGeometry.toGray(data.data, canvas.width, canvas.height);
      drawingPick.circles = DrawingGeometry.findCircles(gray, canvas.width, canvas.height, {
        threshold: 128, minArea: 60
      });
      // 在画布上标出检测到的圆，便于用户确认分析是否正确
      ctx.save();
      ctx.strokeStyle = 'rgba(47,106,79,.55)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 3]);
      drawingPick.circles.forEach(c => {
        ctx.beginPath();
        ctx.ellipse(c.cx, c.cy, c.rx, c.ry, 0, 0, Math.PI * 2);
        ctx.stroke();
      });
      ctx.restore();
      if (status) {
        status.textContent = '分析完成：检测到 ' + drawingPick.circles.length + ' 个圆/椭圆（绿色虚线圈）。'
          + '在图上点标注位置，然后输入数值。';
      }
    } catch (e) {
      drawingPick.circles = [];
      if (status) status.textContent = '图形分析失败：' + e.message + '（仍可手动点选，只是无法用位置判断）';
    }
    const list = document.getElementById('dgpList');
    if (list) list.innerHTML = '';
    drawingPick.pending = [];
  }

  /* 画布点击：记录位置，弹出小输入框 */
  function onDrawingClick(e) {
    const canvas = document.getElementById('dgpCanvas');
    if (!canvas || !drawingPick.image) return;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;

    // 标记点击点
    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.strokeStyle = '#B4472A';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.moveTo(x - 11, y); ctx.lineTo(x + 11, y);
    ctx.moveTo(x, y - 11); ctx.lineTo(x, y + 11);
    ctx.stroke();
    ctx.restore();

    const inp = document.getElementById('dgpValue');
    const box = document.getElementById('dgpInputBox');
    if (inp) { inp.value = ''; inp.focus(); }
    if (box) box.style.display = 'block';
    drawingPick.clickPoint = { x, y };
    updateDrawingHint();
  }

  /* 根据点击位置显示「附近有什么」 */
  function updateDrawingHint() {
    const hint = document.getElementById('dgpNearHint');
    if (!hint) return;
    const pt = drawingPick.clickPoint;
    if (!pt) { hint.textContent = ''; return; }
    const near = DrawingGeometry.nearbyCircles(drawingPick.circles, pt.x, pt.y, 240);
    if (!near.length) {
      hint.textContent = '附近没有检测到圆，这个标注会被当作无位置线索处理。';
      return;
    }
    const closest = near[0];
    const rank = drawingPick.circles.indexOf(closest.c) + 1;
    const total = drawingPick.circles.length;
    hint.textContent = '最近圆：距离 ' + Math.round(closest.d) + 'px，半径 ' + closest.c.rx
      + '，是所有圆中第 ' + rank + ' 大（共 ' + total + ' 个）。';
  }

  /* 确认一个标注 */
  function confirmDrawingMark() {
    const inp = document.getElementById('dgpValue');
    const pt = drawingPick.clickPoint;
    if (!pt) { toast('请先在图上点一个标注位置'); return; }
    const raw = (inp && inp.value || '').trim();
    if (!raw) { toast('请输入该标注的数值'); return; }

    const dim = NoteSmart.tokenize(raw);
    const tok = dim[0];
    if (!tok) { toast('无法解析「' + raw + '」，请检查格式'); return; }

    const inf = DrawingGeometry.inferFromPosition(drawingPick.circles, {
      x: pt.x, y: pt.y, value: tok.value, kind: tok.kind
    });

    const item = {
      raw: raw, value: tok.value, kind: tok.kind,
      position: pt,
      key: inf ? inf.key : null,
      confidence: inf ? inf.confidence : 0,
      evidence: inf ? inf.evidence : '无位置线索'
    };
    drawingPick.pending.push(item);
    renderDrawingMarks();

    if (inp) inp.value = '';
    const box = document.getElementById('dgpInputBox');
    if (box) box.style.display = 'none';
    drawingPick.clickPoint = null;
  }

  function renderDrawingMarks() {
    const list = document.getElementById('dgpList');
    if (!list) return;
    if (!drawingPick.pending.length) {
      list.innerHTML = '<div class="hint" style="font-size:var(--fs-aux)">还没有标记。在图上点位置 → 输入数值 → 点「加入」</div>';
      return;
    }
    list.innerHTML = '<div style="font-size:var(--fs-aux);color:var(--ink-3);margin-bottom:var(--sp-1)">已标记 ' + drawingPick.pending.length + ' 条</div>'
      + drawingPick.pending.map((m, i) => {
        const spec = m.key ? DrawingParams.SPECS[m.key] : null;
        const label = spec ? spec.label : (m.key || '未判定');
        const pct = Math.round(m.confidence * 100);
        const color = m.confidence >= 0.7 ? '#1D4F91' : m.confidence >= 0.5 ? '#8A5A00' : '#6E685C';
        return '<div style="display:flex;align-items:center;gap:var(--sp-2);padding:var(--sp-1) var(--sp-2);border:1px solid var(--line-2);border-radius:var(--r-ctrl);margin-bottom:3px;font-size:var(--fs-aux)">'
          + '<span style="flex:0 0 auto;color:var(--ink-3);font-size:var(--fs-aux)">' + m.raw + '</span>'
          + '<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + m.evidence + '">→ ' + label + '</span>'
          + '<span style="color:' + color + ';font-size:var(--fs-aux)">' + pct + '%</span>'
          + '<button class="btn dgp-del" data-idx="' + i + '" style="padding:0 5px;font-size:10px">×</button>'
          + '</div>';
      }).join('');

    list.querySelectorAll('.dgp-del').forEach(b => {
      b.onclick = () => {
        drawingPick.pending.splice(parseInt(b.dataset.idx, 10), 1);
        renderDrawingMarks();
      };
    });
  }

  /* 把标记应用为位置线索，跑智能识别 */
  function applyDrawingMarks() {
    if (!drawingPick.pending.length) { toast('还没有标记任何标注'); return; }
    const hints = drawingPick.pending
      .filter(m => m.key && m.confidence >= 0.5)
      .map(m => ({ key: m.key, value: m.value, confidence: m.confidence, evidence: m.evidence }));
    if (!hints.length) {
      toast('这些标记都没有可靠的位置判定，请换位置重试');
      clickTone('error');
      return;
    }

    // 把图上标注的原始文字拼起来，交给 note-smart（位置线索会覆盖错误的值分配）
    const text = drawingPick.pending.map(m => m.raw).join(' ');
    const r = NoteSmart.analyze(text, DrawingParams.SPECS, hints);
    noteScan.result = r;

    // 渲染到智能识别面板
    const inp = document.getElementById('nsInput');
    if (inp) inp.value = text;
    const panel = document.getElementById('nsPanel');
    if (panel) panel.style.display = 'block';
    renderNoteScanResult(r);

    closeDrawingPick();
    toast('已用位置线索识别 ' + hints.length + ' 条，请核对后填入');
    clickTone('success');
  }

  function bindDrawingPick() {
    const open = document.getElementById('dpPickOnImage');
    if (open) open.onclick = openDrawingPick;
    const close = document.getElementById('dgpClose');
    if (close) close.onclick = closeDrawingPick;

    const fileInp = document.getElementById('dgpFile');
    const pickBtn = document.getElementById('dgpPickFile');
    if (pickBtn && fileInp) {
      pickBtn.onclick = () => fileInp.click();
      fileInp.onchange = async e => {
        const f = e.target.files[0];
        e.target.value = '';
        if (f) {
          try { await loadDrawingImage(f); }
          catch (err) { toast('图片加载失败：' + err.message); }
        }
      };
    }

    const canvas = document.getElementById('dgpCanvas');
    if (canvas) {
      canvas.addEventListener('click', onDrawingClick);
    } else {
      console.warn('[dgp] canvas not found at bind time; retrying after DOMContentLoaded');
      document.addEventListener('DOMContentLoaded', function () {
        const c2 = document.getElementById('dgpCanvas');
        if (c2) c2.addEventListener('click', onDrawingClick);
      });
    }

    const ok = document.getElementById('dgpConfirm');
    if (ok) ok.onclick = confirmDrawingMark;
    const val = document.getElementById('dgpValue');
    if (val) val.addEventListener('keydown', e => { if (e.key === 'Enter') confirmDrawingMark(); });
    const apply = document.getElementById('dgpApply');
    if (apply) apply.onclick = applyDrawingMarks;
  }

  /* ---------- 右键菜单 ----------
     在模型上右键 → 删除/隐藏/复制/模型检查；空白处右键 → 全局操作 */
  const ctxMenu = { el: null, targetId: null };

  function ensureContextMenu() {
    if (ctxMenu.el) return ctxMenu.el;
    const el = document.createElement('div');
    el.id = 'objContextMenu';
    el.style.cssText = [
      'position:fixed', 'z-index:90', 'display:none',
      'background:var(--panel)', 'border:1px solid var(--line-2)', 'border-radius:var(--r-box)',
      'box-shadow:var(--sh-3)', 'padding:var(--sp-1)',
      'min-width:140px', 'font-size:var(--fs-ctrl)'
    ].join(';');
    document.body.appendChild(el);
    ctxMenu.el = el;
    return el;
  }

  function hideContextMenu() {
    if (ctxMenu.el) ctxMenu.el.style.display = 'none';
    ctxMenu.targetId = null;
  }

  function ctxItem(id, label, danger) {
    return '<div class="ctx-item' + (danger ? ' is-danger' : '') + '" data-act="' + id + '">' + label + '</div>';
  }

  function showObjectContextMenu(rec, clientX, clientY) {
    const el = ensureContextMenu();
    ctxMenu.targetId = rec ? rec.id : null;
    const o = rec ? getObj(rec.id) : null;

    let html = '';
    if (o) {
      html += '<div class="ctx-head">' + String(o.name || '模型') + '</div>';
      html += ctxItem('delete', '删除', true);
      html += ctxItem('hide', o.visible === false ? '显示' : '隐藏');
      html += ctxItem('dup', '复制一份');
      html += ctxItem('inspect', '模型检查');
      html += '<div class="ctx-sep"></div>';
      html += ctxItem('clear', '清空所有模型', true);
    } else {
      html += '<div class="ctx-head">空白处</div>';
      html += ctxItem('fitview', '全部适配视窗');
      html += ctxItem('clear', '清空所有模型', true);
    }
    el.innerHTML = html;

    el.style.left = '-9999px';
    el.style.top = '-9999px';
    el.style.display = 'block';
    const rc = el.getBoundingClientRect();
    let x = clientX, y = clientY;
    if (x + rc.width > window.innerWidth - 6) x = window.innerWidth - rc.width - 6;
    if (y + rc.height > window.innerHeight - 6) y = window.innerHeight - rc.height - 6;
    el.style.left = Math.max(4, x) + 'px';
    el.style.top = Math.max(4, y) + 'px';

    el.querySelectorAll('.ctx-item').forEach(function (item) {
      item.onclick = function (ev) {
        ev.stopPropagation();
        runContextAction(item.dataset.act);
      };
    });
  }

  function runContextAction(act) {
    const id = ctxMenu.targetId;
    hideContextMenu();
    const o = id ? getObj(id) : null;

    if (act === 'delete') {
      if (!o) return;
      const name = o.name || '模型';
      removeObject(id);
      toast('已删除「' + name + '」');
      clickTone('success');
    } else if (act === 'hide') {
      if (!o) return;
      o.visible = o.visible === false;
      o.mesh.visible = o.visible;
      if (!o.visible && o._cutFaces && typeof clearHatch === 'function') clearHatch();
      pushHistory();
      refreshAll();
      toast(o.visible ? '已显示「' + o.name + '」' : '已隐藏「' + o.name + '」');
    } else if (act === 'dup') {
      if (!o) return;
      const btn = document.getElementById('dupBtn');
      if (btn) { select(id); btn.click(); toast('已复制一份'); }
    } else if (act === 'inspect') {
      if (!o) return;
      select(id);
      const b = document.getElementById('inspectModelBtn');
      if (b) b.click();
    } else if (act === 'fitview') {
      if (!objects.length) { toast('当前没有模型'); return; }
      const box = new THREE.Box3();
      objects.forEach(function (ob) { if (ob.visible && ob.mesh) box.expandByObject(ob.mesh); });
      if (!isFinite(box.min.x)) { toast('无法计算范围'); return; }
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      cam.target = sphere.center.clone();
      cam.radius = clamp(Math.max(80, sphere.radius * 3.2), 80, 1400);
      applyCam();
      toast('已适配视窗');
    } else if (act === 'clear') {
      if (!objects.length) { toast('当前没有模型'); return; }
      clearScene();
    }
  }

  canvas.addEventListener('contextmenu', function (e) {
    if (mode !== 'model') return;
    e.preventDefault();
    const rec = pickObjectAt(e.clientX, e.clientY);
    if (rec) {
      select(rec.id);
      showObjectContextMenu(rec, e.clientX, e.clientY);
    } else {
      showObjectContextMenu(null, e.clientX, e.clientY);
    }
  });

  window.addEventListener('pointerdown', function (e) {
    if (!ctxMenu.el || ctxMenu.el.style.display === 'none') return;
    if (ctxMenu.el.contains(e.target)) return;
    hideContextMenu();
  }, true);
  window.addEventListener('wheel', hideContextMenu, { passive: true });
  window.addEventListener('blur', hideContextMenu);
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') hideContextMenu();
  });


  /* 更新「填入所选」按钮的计数 */
  function updateNsApplyLabel() {
    const btn = document.getElementById('nsApply');
    if (!btn) return;
    const n = document.querySelectorAll('#nsResult input[data-ns-key]:checked').length;
    btn.textContent = n ? '填入 ' + n + ' 项' : '填入所选';
    btn.disabled = n === 0;
  }

  /* 把勾选项写入参数表单 */
  function applyNoteScan() {
    const boxes = document.querySelectorAll('#nsResult input[data-ns-key]:checked');
    if (!boxes.length) { toast('没有勾选任何项'); return; }
    let count = 0;
    drawingForm.sources = drawingForm.sources || {};
    boxes.forEach(function (cb) {
      const key = cb.dataset.nsKey;
      const val = parseFloat(cb.dataset.nsVal);
      if (!key || !Number.isFinite(val)) return;
      if (!DrawingParams.SPECS[key]) return;
      drawingForm.values[key] = val;
      const spec = DrawingParams.SPECS[key];
      const hint = (spec && spec.hint) || '';
      const raw = (hint.indexOf('ø') >= 0 || /ø|φ|⌀/.test(hint)) ? ('ø' + val)
        : (hint.indexOf('R') >= 0 ? ('R' + val) : String(val));
      drawingForm.sources[key] = DrawingParams.formatSource({ text: raw, value: val });
      count++;
    });
    renderDrawingForm();
    drawPreview();
    focusDrawingStep(2);
    toast('已填入 ' + count + ' 项参数，请核对后到第 3 步生成');
    clickTone('success');
    closeNoteScan();
  }

  /* 绑定智能识别面板的事件 */
  function bindNoteScan() {
    const open = document.getElementById('dpSmartScan');
    if (open) open.onclick = function () { openNoteScan(); };
    const close = document.getElementById('nsClose');
    if (close) close.onclick = closeNoteScan;
    const run = document.getElementById('nsRun');
    if (run) run.onclick = runNoteScan;
    const apply = document.getElementById('nsApply');
    if (apply) apply.onclick = applyNoteScan;
    const inp = document.getElementById('nsInput');
    if (inp) inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) runNoteScan();
    });
    const sample = document.getElementById('nsSample');
    if (sample) sample.onclick = function () {
      const el = document.getElementById('nsInput');
      if (el) {
        el.value = '\u00f880 \u00f852 \u00f838 \u00f830 \u00f820 \u00f814 2\u00d7\u00f812 R15 14 21 30 44 16 10 35 65';
        runNoteScan();
      }
    };
  }


  /* ---------- 等待 DOM 就绪后再绑定 ----------
     app.js 在 <body> 末尾之前执行，而部分面板（如 dgpOverlay）
     写在其后。不等待就绪会让 getElementById 拿到 null，
     绑定被 if (el) 静默跳过，表现为「按钮全没反应」。 */
  function runUiBindings() {
    try { bindNoteScan(); } catch (e) { console.warn('[bind] noteScan:', e); }
    try { bindDrawingPick(); } catch (e) { console.warn('[bind] drawingPick:', e); }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', runUiBindings);
  } else {
    runUiBindings();
  }

  window.__dsDebug = {
    selectionApi: () => SelectionKit,
    handleApi: () => HandleKit,
    projectFileApi: () => ProjectFile,
    drawingParamsApi: () => DrawingParams,
    showObjectContextMenu, hideContextMenu, runContextAction, pickObjectAt, ctxMenu,
    renderNoteScanResult,
    drawingGeometryApi: () => DrawingGeometry,
    openDrawingPick, closeDrawingPick, loadDrawingImage, drawingPick, applyDrawingMarks,
    confirmDrawingMark, onDrawingClick, updateDrawingHint,
    applyNoteScan, clearScene, select, refreshAll,
    generateFromDrawing,
    drawingForm,
    memoryApi: () => MemoryKit,
    selection: () => selection,
    setSelectionMode: m => { selection = SelectionKit.setMode(selection, m); applySelectionVisual(); updateSelectionStatus(); },
    commitSelection,
    elementsOf: id => elementsOfObject(getObj(id)),
    handleGroup: () => handleState.group,
    saveProject, loadProjectFile, loadSample, recoverFromBackup, collectProjectState,
    trackSolid, releaseObjectSolids,
    objects: () => objects.map(o => ({ id: o.id, kind: o.kind, name: o.name, visible: o.visible })),
    rawObjects: () => objects.map(o => ({ id: o.id, kind: o.kind, name: o.name, solid: o.solid })),
    getObj: id => objects.find(o => o.id === id) || null,
    rebuildTree,
    addTreeStep,
    forceFullRebuild,
    featureTreeApi: () => FeatureTree,
    memoryRepairApi: () => MeshRepair,
    runCheck,
    runAutoRepair,
    meshOfObject,
    repairOverlay: () => repairState.overlay,
    repairPairs: () => (repairState.selfIntPairs || []).length,
    /* 调试用：不经过 fromMesh 校验，直接塞入一个「破损」网格对象，
       用于验证修复面板（正常流程里破损网格会被 import 拒绝）。 */
    addBrokenMesh: (name, positions, indices) => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
      geo.computeVertexNormals();
      // 用占位 solid：修复前不参与布尔，只用于承载网格
      const solid = Solid.make('box', { len: 1, wid: 1, h: 1 }).solid;
      const mesh = new THREE.Mesh(geo, MAT);
      const rec = { id: uid(), kind: 'import', name: name || '破损件', params: {}, solid, _baseSolid: solid, mesh, visible: true, isResult: true };
      rec.brokenMesh = { positions: positions.slice(), indices: indices.slice() };
      mesh.userData.rec = rec;
      objects.push(rec);
      scene.add(mesh);
      refreshAll();
      select(rec.id);
      return rec;
    },
    addRawMesh: (name, solid) => {
      const geo = Solid.toGeometry(solid);
      const mesh = new THREE.Mesh(geo, MAT);
      const rec = { id: uid(), kind: 'import', name: name || '导入件', params: {}, solid, _baseSolid: solid, mesh, visible: true, isResult: true };
      mesh.userData.rec = rec;
      objects.push(rec);
      scene.add(mesh);
      refreshAll();
      select(rec.id);
      return rec;
    },
    viewOpts,
    drawingState,
    collectCenterMarkers,
    renderViews,
    exportViewsSVG,
    exportDXF,
    collectDxfViews,
    diameterFlags,
    lastRender: () => lastRender,
    buildFromViews,
    sketch,
    cutState,
    refreshCutPreview,
    planeInfo: () => planeHelper ? {
      pos: planeHelper.position.toArray(),
      screen: worldToScreen(planeHelper.position),
      visible: planeHelper.visible
    } : null,
    cacheState: () => ({
      sig: Object.assign({}, extrudeCache.sig),
      has: { front: !!extrudeCache.front, left: !!extrudeCache.left, top: !!extrudeCache.top },
      stageSig: stageCache.sig.slice(),
      stageHas: stageCache.solids.map(s => !!s)
    }),
    normalizeSignature: () => {
      const n = normalizeSketch();
      return { front: JSON.stringify(n.polys.front || []), left: JSON.stringify(n.polys.left || []), top: JSON.stringify(n.polys.top || []), scale: n.scale };
    }
  };

  /* ============================================================
     16. 启动
     ============================================================ */
  resize();
  applyCam();
  refreshAll();

  const boot = document.getElementById('boot');
  (async () => {
    const ok = await Solid.init();
    if (boot) boot.style.display = 'none';
    if (!ok) {
      document.getElementById('statusMain').textContent = '几何内核加载失败：' + (Solid.error || '');
      toast('几何内核加载失败');
      return;
    }
    document.getElementById('statusMain').textContent = '内核就绪 · manifold WASM';

    const q = new URLSearchParams(location.search);
    if (!q.get('autobuild') && !q.get('sample')) {
      /* 启动不再硬塞一个圆锥：有上次保存的备份就接着上次的工程，没有就停在空画布（空状态卡有三个入口） */
      let restored = false;
      try {
        const bk = ProjectFile.readBackup(storage);
        if (bk && bk.doc && Array.isArray(bk.doc.objects) && bk.doc.objects.length) {
          const doc = ProjectFile.migrate(bk.doc);
          if (!ProjectFile.validate(doc).length) {
            await loadProjectFile({ name: '上次编辑.drawing', text: () => Promise.resolve(JSON.stringify(doc)) });
            restored = true;
          }
        }
      } catch (e) { console.warn('自动恢复备份失败', e); }
      if (!restored) toast('空白画布：左侧「创建」里加形体，或用「从图纸参数建模」照图纸建');
    }
    const m0 = q.get('mode');
    if (m0 === 'views' || m0 === 'from') setMode(m0);
    if (q.get('sample')) {
      const sel = document.getElementById('sampleSel');
      sel.value = q.get('sample');
      sel.onchange({ target: sel });
    }
  })();

  /* ---------- 启动后的收尾：备份提示、手柄、选中高亮 ----------
     这几步必须在 IIFE 内部调用：放到外面会拿不到 objects/activeObj，
     异常被 catch 吞掉，表现为「有备份却从不提示」。 */
  setTimeout(function () {
    // 备份恢复已经在上面按「有备份就静默载入」处理过，这里不再重复提示
    if (!objects.length) {
      try { maybeRecoverBackup(); } catch (e) { console.warn('[boot] backup:', e); }
    }
    try { if (objects.length) buildHandles(activeObj()); } catch (e) { console.warn('[boot] handles:', e); }
    try { applySelectionVisual(); } catch (e) { console.warn('[boot] selection:', e); }
  }, 1200);

})();