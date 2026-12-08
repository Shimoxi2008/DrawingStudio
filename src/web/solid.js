/* ============================================================
   solid.js — 实体几何层（manifold-3d WASM 封装）
   ------------------------------------------------------------
   为什么换成 manifold：
   原 csg.js 是 BSP 多边形布尔，会在切割处留下 T 形接点，
   同一条棱在两侧三角形的坐标有细微差异 → 三视图按位置去重时
   认不出共享边，导致断线、毛刺、虚线判断错乱。
   manifold 保证输出是流形网格：每条边恰好被两个三角面共享，
   索引天然表达拓扑，三视图直接按索引取边，结果干净。

   对外接口：
     Solid.init()                  → Promise，加载 WASM
     Solid.ready                    → bool
     Solid.make(kind, params)       → { solid, geometry }  (局部坐标，底面贴 y=0)
     Solid.boolean(a, b, op)        → solid
     Solid.fromPolygon(poly, axis)  → solid   (2D 轮廓沿轴拉伸并裁剪)
     Solid.toGeometry(solid, mat4)  → THREE.BufferGeometry
     Solid.meshOf(solid)            → { numProp, vertProperties, triVerts }
   ============================================================ */
(function (global) {
  'use strict';

  let api = null;          // ManifoldToplevel
  let M = null;            // Manifold 构造器
  let CS = null;           // CrossSection 构造器
  // 高级形体（旋转/扫掠/放样）走网格构造，浏览器里是 window.FeatureMesh。
  // 必须惰性取：solid.js 可能先于 feature-mesh.js 加载，这里求值会拿到 null。
  function FM() {
    if (typeof window === 'object' && window.FeatureMesh) return window.FeatureMesh;
    if (typeof require === 'function') return require('./feature-mesh.js');
    return null;
  }

  /* 把 {positions, indices} 网格转成 manifold 实体（Y-up 已是同一坐标系）。 */
  function meshToSolid(mesh) {
    if (!mesh || !mesh.positions || !mesh.indices || mesh.indices.length < 3) return null;
    return Solid.fromMesh(mesh.positions, mesh.indices, 1e-4);
  }

  /* ---------- 轴向约定 ----------
     两套坐标系必须分开处理，混用会整体错位：

     【A】基础形体（cube / cylinder / cone …）
        manifold 沿用 OpenSCAD 的 Z-up：圆柱/圆锥的高沿 +Z，顶点在 +Z。
        THREE 要 Y-up，所以做 rotX(-90)：
          rotX(-90): (x, y, z) → (x, z, -y)
        验证：Z 上的高度 → 正确落到 +Y；Y 上的宽度 → 落到 -Z。
        底面 z=-h/2 → y=-h/2，顶点 z=+h/2 → y=+h/2，方向正确。

     【B】由轮廓拉伸（fromPolygon）
        轮廓是自己给的 2D 点，直接按 THREE 的 Y-up 语义构造即可，
        不需要也不应该套 toYUp —— 否则高度会被甩到 Z 上。

     实测确认：用 rotX(+90) 会把圆锥尖端推到 y=0、底面推到 y=64（上下颠倒）。
  */
  const UP_FIX = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

  /* 接受以下任一形式，统一产出长度 16 的数字数组：
       - THREE.Matrix4（读 .elements）
       - Float32Array / Float64Array / Array（16 个元素）
       - 类数组对象 { 0..15 }
     embind 的 Mat4 重载对类型敏感，必须保证是普通 Array、且每项是 number。
  */
  function mat4ToArray(src) {
    let e;
    if (src && src.elements) e = src.elements;        // THREE.Matrix4
    else if (src) e = src;                             // 已经是数组/类型化数组
    else throw new Error('mat4ToArray: 参数为空');

    const len = e.length !== undefined ? e.length : 16;
    if (len < 16) throw new Error('mat4ToArray: 需要 16 个元素，实际 ' + len);

    const out = new Array(16);
    for (let i = 0; i < 16; i++) out[i] = +e[i];
    return out;
  }

  // 仅用于基础形体：manifold Z-up → THREE Y-up
  function toYUp(solid) {
    if (!solid) return null;
    return solid.transform(mat4ToArray(UP_FIX));
  }

  /* 孔类工具体在 toYUp 之后轴线沿 Y。绕原点转到 X 或 Z，再由调用方平移到 pos。
     x：水平，沿长度；z：水平，沿宽度；y 或缺省：竖直。 */
  function orientHoleAxis(tool, axis) {
    const a = String(axis || 'y').toLowerCase();
    if (a === 'x') return tool.transform(mat4ToArray(new THREE.Matrix4().makeRotationZ(-Math.PI / 2)));
    if (a === 'z') return tool.transform(mat4ToArray(new THREE.Matrix4().makeRotationX(Math.PI / 2)));
    return tool;
  }

  const Solid = {
    ready: false,
    error: null,

    /* ---------- 初始化 ---------- */
    async init() {
      if (Solid.ready) return true;
      if (!global.ManifoldModule) {
        Solid.error = 'manifold.bundle.js 未加载';
        return false;
      }
      try {
        const wasm = await global.ManifoldModule();
        wasm.setup();
        api = wasm;
        M = wasm.Manifold;
        CS = wasm.CrossSection;
        // 圆的细分数：48 段在 ø56 下弦高误差 < 0.04mm，够制图用
        if (wasm.setCircularSegments) wasm.setCircularSegments(48);
        if (wasm.setMinCircularAngle) wasm.setMinCircularAngle(10);
        Solid.ready = true;
        return true;
      } catch (e) {
        Solid.error = e.message;
        return false;
      }
    },

    /* ---------- 基础形体 ----------
       在 manifold 的 Z-up 空间里造：X=长, Y=宽, Z=高
    */
    make(kind, p) {
      if (!Solid.ready) return null;
      let s;
      switch (kind) {
        case 'box':
          s = M.cube([p.len, p.wid, p.h], true);
          break;
        case 'cylinder':
          s = M.cylinder(p.h, p.dia / 2, p.dia / 2, 48, true);
          break;
        case 'cone':
          s = M.cylinder(p.h, p.dia / 2, 0, 48, true);
          break;
        case 'frustum':
          s = M.cylinder(p.h, p.dia / 2, p.dia2 / 2, 48, true);
          break;
        case 'sphere':
          s = M.sphere(p.dia / 2, 32);
          break;
        case 'tube': {
          const outer = M.cylinder(p.h, p.dia / 2, p.dia / 2, 48, true);
          const inner = M.cylinder(p.h * 1.4, p.bore / 2, p.bore / 2, 48, true);
          s = outer.subtract(inner);
          break;
        }

        /* ---------- 新增基础形体 ---------- */
        case 'wedge': {
          // 楔块：直角三角形沿宽度方向拉伸
          const tri = new CS([[[0, 0], [p.len, 0], [0, p.h]]]);
          s = M.extrude(tri, p.wid, 0, 0, [1, 1], true);
          s = s.transform(mat4ToArray(new THREE.Matrix4().makeRotationX(-Math.PI / 2)));
          // 旋转后 X=长, Y=高, Z=宽 —— 再把 Z 归到中间
          s = s.translate([-p.len / 2, 0, 0]);
          break;
        }
        case 'pyramid': {
          // 棱锥：n 边形底面收到一点
          s = M.cylinder(p.h, p.dia / 2, 0, Math.max(3, p.sides || 4), true);
          break;
        }
        case 'hexPrism':
          s = M.cylinder(p.h, p.dia / 2, p.dia / 2, 6, true);
          break;
        case 'polyPrism': {
          const n = Math.max(3, Math.min(64, Math.round(p.sides || 6)));
          s = M.cylinder(p.h, p.dia / 2, p.dia / 2, n, true);
          break;
        }
        case 'revolve': {
          // 旋转体：把 (r,z) 剖面绕 Z 轴旋转。剖面由两点半径/高度定义成梯形环。
          const pts = Array.isArray(p.profile) && p.profile.length >= 3 ? p.profile
            : [[p.r1 || p.dia / 2, 0], [p.r2 || p.dia2 / 2, p.h], [p.dia2 / 2 * 0.55, p.h], [p.r1 * 0.55, 0]];
          s = meshToSolid(FM().revolveProfile(pts, p.segments || 48));
          break;
        }
        case 'sweep': {
          // 扫掠体：矩形截面沿路径折线扫掠（用逐段凸包并集近似）
          s = meshToSolid(FM().sweepProfile(p));
          break;
        }
        case 'loft': {
          // 放样体：两个不同截面的多边形之间线性过渡
          s = meshToSolid(FM().loftSections(p));
          break;
        }
        default:
          return null;
      }
      if (!s || (s.status && s.status() !== 'NoError')) return null;

      // 转成 Y-up
      s = toYUp(s);

      // 底面贴 y = 0
      const bb = s.boundingBox();
      const shift = -bb.min[1];
      if (Math.abs(shift) > 1e-9) s = s.translate([0, shift, 0]);

      return { solid: s, geometry: Solid.toGeometry(s) };
    },

    /* ---------- 工程特征 ----------
       每个特征都返回「工具体」，由调用方对该目标做 subtract / union。
       工具体在 manifold 的 Z-up 空间构造，随后统一 toYUp + 贴底对齐。
       特征参数里的 pos 是工具体中心（Y-up 世界坐标）。
    */
    featureSolid(kind, p) {
      if (!Solid.ready) return null;
      const pos = Array.isArray(p.pos) ? p.pos : [0, 0, 0];
      let tool = null;

      const cyl = (dia, h, seg) => M.cylinder(Math.max(0.1, h), Math.max(0.05, dia / 2), Math.max(0.05, dia / 2), seg || 40, true);

      switch (kind) {
        /* 通孔 / 盲孔：圆柱；blind 由 applyFeature 控制是否加长打穿 */
        case 'blindHole':
        case 'hole': {
          tool = cyl(p.dia, p.depth, 40);
          break;
        }
        /* 沉头孔：直孔 + 顶部锥形扩口（顶面在 +Z 方向）
           manifold 的 cylinder 第二个半径在底端：底部小孔、顶部大孔才是正锥。 */
        case 'counterbore': {
          const body = cyl(p.dia, p.depth, 40);
          const headH = Math.min(p.headDepth, p.depth * 0.5);
          const head = M.cylinder(headH, p.dia / 2, p.headDia / 2, 40, true);
          tool = body.add(head.translate([0, 0, p.depth / 2 - headH / 2]));
          break;
        }
        /* 沉孔（柱形沉孔）：直孔 + 顶部等径大孔 */
        case 'countersinkCyl': {
          const body = cyl(p.dia, p.depth, 40);
          const headH = Math.min(p.headDepth, p.depth * 0.5);
          const bore = cyl(p.headDia, headH, 40);
          tool = body.add(bore.translate([0, 0, p.depth / 2 - headH / 2]));
          break;
        }
        /* 锥形沉头：直孔 + 锥头（角度默认 90°）；无 headDepth 时按角度推算 */
        case 'countersink': {
          const body = cyl(p.dia, p.depth, 40);
          const headDia = Math.max(p.dia || 1, p.headDia || (p.dia || 10) * 1.8);
          let headH = p.headDepth;
          if (!(headH > 0)) {
            const ang = Math.max(20, Math.min(160, p.angle || 90)) * Math.PI / 180;
            headH = ((headDia - (p.dia || 10)) / 2) / Math.tan(ang / 2);
          }
          headH = Math.max(0.2, Math.min(headH, p.depth * 0.8));
          const head = M.cylinder(headH, p.dia / 2, headDia / 2, 40, true);
          tool = body.add(head.translate([0, 0, p.depth / 2 - headH / 2]));
          break;
        }
        /* 锥台（回转体）：底径/顶径/高，作为 union 工具体。
           用于凸台顶倒角、台阶轴等「先叠锥段」的场合。 */
        case 'frustum': {
          const h = Math.max(0.1, p.h || 10);
          const d1 = Math.max(0.1, p.bottomDia || p.dia || 10);
          const d2 = Math.max(0.1, p.topDia == null ? d1 : p.topDia);
          tool = M.cylinder(h, d1 / 2, d2 / 2, 48, true);
          break;
        }
        /* 叠加圆柱体（立柱/顶套/支耳）：作为 union 工具体 */
        case 'boss': {
          const h = Math.max(0.5, p.h || 20);
          const dia = Math.max(0.5, p.dia || 20);
          tool = M.cylinder(h, dia / 2, dia / 2, 48, true);
          break;
        }
        /* 键槽：长方体槽，从圆柱外圆切入（manifold Z 为高度） */
        case 'keyway': {
          const L = Math.max(0.5, p.len || 20);
          const W = Math.max(0.5, p.width || 8);
          const D = Math.max(0.5, p.depth || 5);
          const R = Math.max(0.5, p.shaftR || 20);
          // 槽底到 R-D：立方体中心在 (R - D/2)
          tool = M.cube([L, W, D], true)
            .translate([0, R - D / 2, 0]);
          break;
        }
        /* 台阶：从顶面切掉一层。
           manifold: X=长, Y=宽(→world -Z), Z=高(→world Y)。
           要找「长 L、深（world Z 方向）W、高 D」的块：cube 取 [L, W, D]。 */
        case 'step': {
          const L = Math.max(0.5, p.len || 20);
          const W = Math.max(0.5, p.width || 10);
          const D = Math.max(0.5, p.depth || 10);
          // 中心对齐，高度方向让底面贴 0 上方：整体上移 D/2
          tool = M.cube([L, W, D], true).translate([0, 0, D / 2]);
          break;
        }
        /* 加强筋：三角形肋板 */
        case 'rib': {
          const L = Math.max(0.5, p.len || 30);
          const H = Math.max(0.5, p.h || 30);
          const T = Math.max(0.5, p.thickness || 8);
          const tri = new CS([[[0, 0], [L, 0], [0, H]]]);
          tool = M.extrude(tri, T, 0, 0, [1, 1], true)
            .transform(mat4ToArray(new THREE.Matrix4().makeRotationX(-Math.PI / 2)));
          break;
        }
        /* 边倒角：
           edge=vertical → 竖棱 45° 楔形切削；
           edge=top/bottom → 回转体外缘环带楔（大圆柱减锥台），视觉可信的环形倒角余料。 */
        case 'chamfer': {
          const c = Math.max(0.1, p.size);
          const edge = String(p.edge || 'vertical').toLowerCase();
          if (edge === 'top' || edge === 'bottom') {
            const dia = Math.max(c * 4, p.dia || p.outerDia || 40);
            const R = dia / 2;
            const outer = M.cylinder(c, R + 0.05, R + 0.05, 48, true);
            const keep = M.cylinder(c, R, Math.max(0.05, R - c), 48, true);
            tool = outer.subtract(keep);
            if (edge === 'bottom') {
              tool = tool.transform(mat4ToArray(new THREE.Matrix4().makeRotationX(Math.PI)));
            }
          } else {
            const H = Math.max(0.2, p.length || 10);
            const tri = new CS([[[0, 0], [c, 0], [0, c]]]);
            tool = M.extrude(tri, H, 0, 0, [1, 1], true);
          }
          break;
        }
        /* 边圆角：
           edge=vertical → 竖棱「方减圆」余料；
           edge=top/bottom → r×r 环带减 1/4 圆环（revolve 扇形；失败则退锥台近似）。 */
        case 'fillet': {
          const r = Math.max(0.1, (p.radius != null ? p.radius : p.r) || 1);
          const edge = String(p.edge || 'vertical').toLowerCase();
          if (edge === 'top' || edge === 'bottom') {
            const dia = Math.max(r * 4, p.dia || p.outerDia || 40);
            const R = dia / 2;
            const outer = M.cylinder(r, R + 0.02, R + 0.02, 48, true);
            const innerR = Math.max(0.05, R - r);
            const inner = M.cylinder(r + 0.04, innerR, innerR, 48, true);
            const band = outer.subtract(inner);
            let core = null;
            try {
              if (typeof M.revolve === 'function' && CS) {
                const cx = R - r;
                const cy = -r / 2;
                const segs = 14;
                const pts = [[cx, cy]];
                for (let i = 0; i <= segs; i++) {
                  const a = (i / segs) * (Math.PI / 2);
                  pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
                }
                const section = new CS([pts]);
                core = M.revolve(section, 48);
              }
            } catch (e) { core = null; }
            if (core && !(core.status && core.status() !== 'NoError')) {
              tool = band.subtract(core);
              try { if (core.delete) core.delete(); } catch (e) {}
            } else {
              const keep = M.cylinder(r, R, Math.max(0.05, R - r), 48, true);
              tool = outer.subtract(keep);
            }
            if (edge === 'bottom') {
              tool = tool.transform(mat4ToArray(new THREE.Matrix4().makeRotationX(Math.PI)));
            }
          } else {
            const H = Math.max(0.2, p.length || 10);
            // 方块朝 +X/+Y 展开（toYUp 后即世界 +X/-Z），圆盘圆心在 (r,r)
            const boxTool = M.cube([r, r, H], true).translate([r / 2, r / 2, 0]);
            const cylTool = M.cylinder(H, r, r, 32, true).translate([r, r, 0]);
            tool = boxTool.subtract(cylTool);
          }
          break;
        }
        default:
          return null;
      }
      if (!tool) return null;
      if (tool.status && tool.status() !== 'NoError') return null;

      // 工具体在 manifold 的 Z-up 空间里构造（高度沿 Z，与 make() 一致），
      // 这里统一转成 Y-up 世界坐标，再平移到 pos —— 与 make() 的处理完全相同。
      tool = toYUp(tool);
      if (kind === 'hole' || kind === 'blindHole' || kind === 'counterbore' || kind === 'countersinkCyl' || kind === 'countersink') {
        tool = orientHoleAxis(tool, p.axis);
      }
      tool = tool.translate([pos[0], pos[1], pos[2]]);
      return tool;
    },

    /* 对目标实体施加特征：op = 'subtract' | 'union'
       relative=true 时，把特征定位到目标包围盒的合理位置（默认值即可用）。 */
    applyFeature(solid, kind, p) {
      if (!Solid.ready || !solid) return null;
      const params = Object.assign({}, p || {});
      const bb = solid.boundingBox();
      const size = [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]];
      const cen = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2];
      // pos 允许只给 XZ，Y 用 NaN 占位表示「自动贴顶面」
      const explicit = Array.isArray(params.pos);
      const pos = explicit ? params.pos.slice() : [cen[0], cen[1], cen[2]];
      params.posExplicit = explicit;

      // 相对定位：默认把特征贴到包围盒的对应位置
      if (params.relative !== false) {
        if (kind === 'hole' || kind === 'blindHole' || kind === 'counterbore' || kind === 'countersinkCyl' || kind === 'countersink') {
          const axis = String(params.axis || 'y').toLowerCase();
          params.axis = axis === 'x' || axis === 'z' ? axis : 'y';
          // blind / through:false：不得自动把 depth 拉长打穿
          const autoThrough = params.through !== false && !params.blind && kind !== 'blindHole';
          if (params.axis === 'y') {
            if (!Number.isFinite(pos[0])) pos[0] = cen[0];
            if (!Number.isFinite(pos[2])) pos[2] = cen[2];
            // 没给 pos、或给了 pos 但 Y 留空：从顶面往下钻。
            // 工具体以 pos 为中心，因此深度定下来后要把中心下移 depth/2，
            // 否则孔会从顶面往下只切一半，甚至整个浮在零件上方。
            const fromTop = params.posExplicit ? !Number.isFinite(pos[1]) : true;
            if (fromTop) {
              if (autoThrough) params.depth = Math.max(params.depth || 0, size[1] + 4);
              pos[1] = bb.max[1] - params.depth / 2;
            } else {
              // 显式给了中心：通孔才加长；盲孔保持给定 depth
              const need = (bb.max[1] - pos[1]) * 2 + size[1] + 4;
              if (autoThrough) params.depth = Math.max(params.depth || 0, need);
            }
          } else {
            // 水平孔：沿 X 或 Z 钻通，不要再按竖直孔去加长 Y 向深度。
            const ax = params.axis === 'x' ? 0 : 2;
            [0, 1, 2].forEach(i => { if (!Number.isFinite(pos[i])) pos[i] = cen[i]; });
            if (!params.posExplicit) {
              if (autoThrough) params.depth = Math.max(params.depth || 0, size[ax] + 4);
              pos[ax] = bb.max[ax] - params.depth / 2;
            } else {
              if (autoThrough) params.depth = Math.max(params.depth || 0, size[ax] + 4);
            }
          }
        } else if (kind === 'keyway') {
          if (!params.posExplicit) {
            pos[0] = cen[0];
            pos[1] = bb.max[1] - (params.width || 8) / 2;
            pos[2] = cen[2];
            params.shaftR = size[1];
          }
        } else if (kind === 'step') {
          if (!params.posExplicit) {
            params.len = params.len || size[0] * 0.5;
            params.width = params.width || size[2];
            params.depth = params.depth || size[1] * 0.4;
            pos[0] = bb.max[0] - params.len / 2;
            // 工具体内部会把块上移 D/2，因此这里交底面高度
            pos[1] = bb.max[1] - params.depth;
            pos[2] = cen[2];
          }
        } else if (kind === 'chamfer' || kind === 'fillet') {
          if (kind === 'fillet' && params.radius == null && params.r != null) params.radius = params.r;
          const edge = String(params.edge || 'vertical').toLowerCase();
          const cut = kind === 'fillet'
            ? Math.max(0.1, params.radius != null ? params.radius : (params.r || 3))
            : Math.max(0.1, params.size || 2);
          if (edge === 'top' || edge === 'bottom') {
            // 回转体外缘：用包围盒 XY 较大边估外径，环带贴顶/底
            const od = Math.max(size[0], size[2]);
            params.dia = params.dia || params.outerDia || od;
            params.outerDia = params.dia;
            params.length = params.length || cut;
            if (!params.posExplicit) {
              pos[0] = cen[0];
              pos[2] = cen[2];
              pos[1] = edge === 'top' ? (bb.max[1] - cut / 2) : (bb.min[1] + cut / 2);
            }
          } else if (!params.posExplicit) {
            params.length = params.length || size[1];
            // 剖面在 +X/+Y 展开，toYUp 后 Y→-Z；切口落在 (minX, maxZ) 竖棱内侧
            pos[0] = bb.min[0];
            pos[1] = cen[1];
            pos[2] = bb.max[2];
          }
        } else if (kind === 'rib') {
          if (!params.posExplicit) {
            params.len = params.len || size[0] * 0.6;
            params.h = params.h || size[1] * 0.7;
            params.thickness = params.thickness || Math.max(2, size[2] * 0.2);
            pos[0] = cen[0];
            pos[1] = bb.min[1];
            pos[2] = cen[2];
          }
        }
      }
      params.pos = pos;

      const tool = Solid.featureSolid(kind, params);
      if (!tool) return null;
      try {
        return Solid.boolean(solid, tool, params.op || 'subtract');
      } finally {
        try { if (tool.delete) tool.delete(); } catch (e) {}
      }
    },

    /* ---------- 布尔 ---------- */
    boolean(a, b, op) {
      if (!Solid.ready || !a || !b) return null;
      let r;
      if (op === 'union') r = a.add(b);
      else if (op === 'subtract') r = a.subtract(b);
      else r = a.intersect(b);
      if (!r || (r.status && r.status() !== 'NoError')) {
        throw new Error('manifold ' + op + ' 失败：' + (r ? r.status() : 'null'));
      }
      if (r.isEmpty && r.isEmpty()) return null;
      return r;
    },

    /* ---------- 由轮廓拉伸（支持带孔） ----------
       loops: [[[u,v],...], ...]  第 0 条按外轮廓处理，其余按 EvenOdd 规则参与。
              调用方应已按嵌套深度排好（外→内）。
       axis : 'front'|'left'|'top'
       span : 拉伸长度

       用 CrossSection 的 EvenOdd 填充规则：嵌套层数奇数处为孔。
       这样「外矩形 + 内部圆」一次就生成带孔端面，extrude 后是带孔实体。

       输出落在 THREE 的 Y-up 世界坐标：
         front: (u,v) → (x, y)，沿 Z 拉伸
         left : (u,v) → (z, y)，沿 X 拉伸
         top  : (u,v) → (x, z)，沿 Y 拉伸
    */
    fromPolygon(loops, axis, span) {
      if (!Solid.ready || !loops || !loops.length) return null;
      const clean = loops.filter(p => p && p.length >= 3);
      if (!clean.length) return null;

      // CrossSection 构造器接受 polygons 数组；fillRule 用 EvenOdd 才能把内环当孔
      let cs;
      try {
        cs = new CS(clean.map(p => p.map(q => [q[0], q[1]])), 'EvenOdd');
      } catch (e) {
        // 回退：逐条并按 NonZero，至少能出实体
        cs = new CS(clean.map(p => p.map(q => [q[0], q[1]])));
      }
      if (!cs || cs.area() < 1e-6) return null;

      // manifold 里：轮廓在 XY 平面，沿 Z 居中拉伸
      let s = M.extrude(cs, span, 0, 0, [1, 1], true);
      // 此时：X=u, Y=v, Z=拉伸方向

      if (axis === 'front') {
        // 要 X=u, Y=v, Z=拉伸 → 原样
      } else if (axis === 'left') {
        // 要 X=拉伸, Y=v, Z=u
        // 绕 Y -90°：(x,y,z) → (-z, y, x)
        s = s.transform(mat4ToArray(new THREE.Matrix4().makeRotationY(-Math.PI / 2)));
      } else if (axis === 'top') {
        // 要 X=u, Y=拉伸, Z=v
        // 绕 X -90°：(x,y,z) → (x, z, -y)
        s = s.transform(mat4ToArray(new THREE.Matrix4().makeRotationX(-Math.PI / 2)));
      }
      return s;
    },

    /* ---------- 平面切割（剖视图的几何基础） ----------
       工程制图里「剖视图」就是把零件用剖切平面切开，移去观察者与切面之间的部分，
       把剩下的部分投影。所以这里只保留切面一侧的实体。

       参数：
         axis   : 'x' | 'y' | 'z'   剖切平面法线方向
         offset : 沿该轴的平面位置
         keep   : 'positive' | 'negative'  保留法线正向/反向一侧

       返回 { solid, normal, offset, cutPolys }
         cutPolys 是切面上的 2D 多边形（用于打剖面线、画剖切符号）
    */
    cutByPlane(solid, axis, offset, keep = 'positive') {
      if (!Solid.ready || !solid) return null;
      const N = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[axis];
      if (!N) return null;

      let parts;
      try {
        parts = solid.splitByPlane(N, offset);
      } catch (e) {
        return null;
      }
      if (!parts || parts.length < 2) return null;

      // splitByPlane 返回 [正侧, 负侧]（法线指向的一侧在前）
      const pos = parts[0], neg = parts[1];
      const kept = keep === 'positive' ? pos : neg;
      const dropped = keep === 'positive' ? neg : pos;

      // 释放不要的那半，避免 WASM 堆泄漏
      try { if (dropped && dropped.delete) dropped.delete(); } catch (e) {}

      if (!kept || (kept.isEmpty && kept.isEmpty())) {
        try { if (kept && kept.delete) kept.delete(); } catch (e) {}
        return null;
      }

      return {
        solid: kept,
        normal: N,
        offset,
        keep,
        // 切面三角形稍后从 mesh 里按平面距离提取，这里不重复算
        cutPolys: null
      };
    },

    /* ---------- 平面剖切，保留互补两侧 ----------
       返回 [positive, negative]，调用方负责释放未采用的实体。
    */
    splitByPlane(solid, axis, offset) {
      if (!Solid.ready || !solid) return null;
      const normal = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[axis];
      if (!normal) throw new Error('切割轴无效');
      if (!Number.isFinite(offset)) throw new Error('切割位置必须是有效数值');
      let parts;
      try { parts = solid.splitByPlane(normal, offset); }
      catch (e) { throw new Error('manifold 平面剖切失败：' + e.message); }
      if (!parts || parts.length < 2) return null;
      const positive = parts[0], negative = parts[1];
      if (!positive || !negative || (positive.isEmpty && positive.isEmpty()) || (negative.isEmpty && negative.isEmpty())) {
        if (positive && positive.delete) positive.delete();
        if (negative && negative.delete) negative.delete();
        return null;
      }
      return { positive, negative, normal, offset };
    },

    /* ---------- 减去半空间交集（半剖 / 阶梯剖 / 局部剖的几何基础） ----------
       planes: [{ axis:'x'|'y'|'z', offset:number, keep:'positive'|'negative' }]
       被移除的区域 = 所有半空间的交集。半剖传入两个平面（剖切面 + 近侧深度面），
       得到一个四分之一剖；局部剖传入三个以上平面即可挖出局部缺口。
    */
    subtractRegion(solid, planes) {
      if (!Solid.ready || !solid) return null;
      if (!Array.isArray(planes) || !planes.length) throw new Error('至少需要一个半空间平面');
      const bb = solid.boundingBox();
      if (!bb || !bb.min || !bb.max) throw new Error('实体包围盒无效');
      const pad = Math.max(20, (bb.max[0] - bb.min[0] + bb.max[1] - bb.min[1] + bb.max[2] - bb.min[2]) * 0.25);
      const size = [0, 1, 2].map(i => Math.max(1e-3, bb.max[i] - bb.min[i] + pad * 2));
      const center = [0, 1, 2].map(i => (bb.min[i] + bb.max[i]) / 2);

      let region = M.cube(size, true).translate(center);
      try {
        for (const p of planes) {
          const base = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[p.axis];
          if (!base) throw new Error('半空间轴无效：' + p.axis);
          if (!Number.isFinite(p.offset)) throw new Error('半空间位置必须是有效数值');
          const sign = p.keep === 'negative' ? -1 : 1;
          const normal = base.map(v => v * sign);
          const offset = p.offset * sign;
          const trimmed = region.trimByPlane(normal, offset);
          if (region && region !== trimmed && region.delete) region.delete();
          region = trimmed;
          if (!region || (region.isEmpty && region.isEmpty())) throw new Error('半空间交集为空，平面位置超出实体');
        }
        const out = solid.subtract(region);
        if (!out || (out.isEmpty && out.isEmpty())) throw new Error('去除区域后结果为空');
        return out;
      } finally {
        try { if (region && region.delete) region.delete(); } catch (e) {}
      }
    },

    /* ---------- 方块切割（挖掉一块） ----------
       工程上对应「切口」「让位槽」这类局部去除。
       params: { len, wid, h, x, y, z }  尺寸 + 中心位置
    */
    cutByBox(solid, p) {
      if (!Solid.ready || !solid) return null;
      // 在 manifold 的 Z-up 空间造方块，再转成 Y-up
      let box = M.cube([p.len, p.wid, p.h], true);
      box = toYUp(box);
      box = box.translate([p.x || 0, p.y || 0, p.z || 0]);

      let out;
      try {
        out = solid.subtract(box);
      } catch (e) {
        return null;
      }
      try { if (box.delete) box.delete(); } catch (e) {}
      if (!out || (out.isEmpty && out.isEmpty())) return null;
      return out;
    },

    /* ---------- 取切面三角形 ----------
       从实体的网格里挑出所有贴合切平面的三角形。
       这些三角形正好构成剖视图里的「剖面」（要打 45° 剖面线的那个面）。

       判定：三角形三个顶点到平面的有符号距离都接近 0。
    */
    cutFaceTriangles(solid, normal, offset, eps = 1e-3) {
      if (!solid) return null;
      const { numProp, vertProperties, triVerts } = Solid.meshOf(solid);
      const nv = vertProperties.length / numProp;
      const pos = [];
      const idx = [];

      const dist = i => {
        const x = vertProperties[i * numProp];
        const y = vertProperties[i * numProp + 1];
        const z = vertProperties[i * numProp + 2];
        return x * normal[0] + y * normal[1] + z * normal[2] - offset;
      };

      const onPlane = new Uint8Array(nv);
      for (let i = 0; i < nv; i++) onPlane[i] = Math.abs(dist(i)) < eps ? 1 : 0;

      const map = new Map();
      const pushVert = i => {
        if (map.has(i)) return map.get(i);
        const k = pos.length / 3;
        pos.push(
          vertProperties[i * numProp],
          vertProperties[i * numProp + 1],
          vertProperties[i * numProp + 2]
        );
        map.set(i, k);
        return k;
      };

      for (let t = 0; t < triVerts.length; t += 3) {
        const a = triVerts[t], b = triVerts[t + 1], c = triVerts[t + 2];
        if (onPlane[a] && onPlane[b] && onPlane[c]) {
          idx.push(pushVert(a), pushVert(b), pushVert(c));
        }
      }

      if (!idx.length) return null;
      return { positions: pos, indices: idx };
    },

    /* ---------- 从三角网格构造实体 ----------
       STL/OBJ 导入使用。先焊接重复顶点、检查封闭性、统一面绕序，
       再交给 manifold 验证流形；开放/自交网格会带具体原因返回。
    */
    fromMesh(positions, indices, tolerance = 1e-5) {
      if (!Solid.ready) throw new Error('几何内核还在加载');
      if (!positions || positions.length < 9 || positions.length % 3 !== 0)
        throw new Error('网格顶点数据为空或格式错误');
      if (!indices || indices.length < 3 || indices.length % 3 !== 0)
        throw new Error('网格三角面数据为空或格式错误');
      if (indices.length / 3 > 300000) throw new Error('模型超过 30 万三角面，请先在 CAD 软件中简化');

      const vertices = [];
      const welded = new Map();
      if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1) throw new Error('焊接容差超出有效范围');
      const weldMap = new Uint32Array(positions.length / 3);
      const q = Math.max(tolerance, 1e-8);
      for (let i = 0; i < weldMap.length; i++) {
        const x = +positions[i * 3], y = +positions[i * 3 + 1], z = +positions[i * 3 + 2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
          throw new Error('模型包含无效坐标');
        const key = `${Math.round(x / q)},${Math.round(y / q)},${Math.round(z / q)}`;
        let id = welded.get(key);
        if (id === undefined) {
          id = vertices.length / 3;
          welded.set(key, id);
          vertices.push(x, y, z);
        }
        weldMap[i] = id;
      }

      const faces = [];
      for (let i = 0; i < indices.length; i += 3) {
        let a = weldMap[indices[i]], b = weldMap[indices[i + 1]], c = weldMap[indices[i + 2]];
        if (!Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c) || a >= vertices.length / 3 || b >= vertices.length / 3 || c >= vertices.length / 3)
          throw new Error('三角面引用了越界顶点');
        if (a === b || b === c || c === a) continue;
        const ax = vertices[a * 3], ay = vertices[a * 3 + 1], az = vertices[a * 3 + 2];
        const bx = vertices[b * 3], by = vertices[b * 3 + 1], bz = vertices[b * 3 + 2];
        const cx = vertices[c * 3], cy = vertices[c * 3 + 1], cz = vertices[c * 3 + 2];
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        const area2 = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
        if (area2 < 1e-12) continue;
        faces.push([a, b, c]);
      }
      if (!faces.length) throw new Error('网格没有有效三角面');

      const edgeMap = new Map();
      faces.forEach((f, fi) => {
        for (let e = 0; e < 3; e++) {
          const a = f[e], b = f[(e + 1) % 3];
          const lo = Math.min(a, b), hi = Math.max(a, b), key = `${lo}:${hi}`;
          let list = edgeMap.get(key);
          if (!list) edgeMap.set(key, list = []);
          list.push({ face: fi, forward: a === lo });
        }
      });

      const neighbors = Array.from({ length: faces.length }, () => []);
      let boundaryEdges = 0, nonManifoldEdges = 0;
      edgeMap.forEach(list => {
        if (list.length === 1) { boundaryEdges++; return; }
        if (list.length !== 2) { nonManifoldEdges++; return; }
        const [a, b] = list;
        neighbors[a.face].push([b.face, a.forward === b.forward ? 1 : 0]);
        neighbors[b.face].push([a.face, a.forward === b.forward ? 1 : 0]);
      });
      if (boundaryEdges || nonManifoldEdges) {
        const reasons = [];
        if (boundaryEdges) reasons.push(`${boundaryEdges} 条开放边`);
        if (nonManifoldEdges) reasons.push(`${nonManifoldEdges} 条非流形边`);
        throw new Error('模型必须是封闭实体：' + reasons.join('，') + '。可先在网格修复工具中补洞/修复非流形');
      }

      const flip = new Int8Array(faces.length);
      flip.fill(-1);
      const components = [];
      for (let seed = 0; seed < faces.length; seed++) {
        if (flip[seed] !== -1) continue;
        const comp = [], queue = [seed];
        flip[seed] = 0;
        for (let qi = 0; qi < queue.length; qi++) {
          const fi = queue[qi]; comp.push(fi);
          for (const [ni, xor] of neighbors[fi]) {
            const wanted = flip[fi] ^ xor;
            if (flip[ni] === -1) { flip[ni] = wanted; queue.push(ni); }
            else if (flip[ni] !== wanted) throw new Error('网格不可定向：检查自交面或重复面');
          }
        }
        components.push(comp);
      }
      faces.forEach((f, i) => { if (flip[i]) { const t = f[1]; f[1] = f[2]; f[2] = t; } });

      // 统一绕序但保留各封闭壳体的相对方向：内腔壳通常以负有向体积表示。
      // 若整个文件整体反绕，再一次性翻转所有面，避免把内腔误变成实心填充。
      const componentVolumes = components.map(comp => {
        let volume6 = 0;
        comp.forEach(fi => {
          const f = faces[fi];
          const ax = vertices[f[0] * 3], ay = vertices[f[0] * 3 + 1], az = vertices[f[0] * 3 + 2];
          const bx = vertices[f[1] * 3], by = vertices[f[1] * 3 + 1], bz = vertices[f[1] * 3 + 2];
          const cx = vertices[f[2] * 3], cy = vertices[f[2] * 3 + 1], cz = vertices[f[2] * 3 + 2];
          volume6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
        });
        if (Math.abs(volume6) < 1e-10) throw new Error('网格体积接近零，检查模型是否退化');
        return volume6;
      });
      const totalVolume6 = componentVolumes.reduce((a, b) => a + b, 0);
      if (Math.abs(totalVolume6) < 1e-10) throw new Error('网格总有向体积接近零，检查壳体方向');
      if (totalVolume6 < 0) faces.forEach(f => { const t = f[1]; f[1] = f[2]; f[2] = t; });

      const flatFaces = new Uint32Array(faces.length * 3);
      faces.forEach((f, i) => { flatFaces[i * 3] = f[0]; flatFaces[i * 3 + 1] = f[1]; flatFaces[i * 3 + 2] = f[2]; });
      const faceID = new Uint32Array(faces.length);
      for (let i = 0; i < faceID.length; i++) faceID[i] = i;
      const meshData = new api.Mesh({
        numProp: 3,
        vertProperties: new Float32Array(vertices),
        triVerts: flatFaces,
        runIndex: new Uint32Array([0, flatFaces.length]),
        runOriginalID: new Int32Array([0]),
        faceID,
        runTransform: new Float32Array(0),
        runFlags: new Uint8Array([0]),
        tolerance: q
      });
      let solid;
      try { solid = M.ofMesh(meshData); }
      finally { if (meshData.delete) meshData.delete(); }
      if (!solid || (solid.status && solid.status() !== 'NoError')) {
        if (solid && solid.delete) solid.delete();
        throw new Error('manifold 几何校验失败');
      }
      return solid;
    },

    /* ---------- 变换 ----------
       solid 应用一个 THREE.Matrix4（列主序可直接给 manifold）
    */
    transform(solid, m4) {
      if (!Solid.ready || !solid) return null;
      return solid.transform(mat4ToArray(m4));
    },

    /* ---------- 特征树用的原语 ---------- */

    /* 镜像：axis='x'|'y'|'z'，planePos 为镜像平面在该轴上的位置（默认 0=过原点） */
    mirror(solid, axis, planePos = 0) {
      if (!Solid.ready || !solid) return null;
      const m = new THREE.Matrix4();
      const idx = { x: 0, y: 1, z: 2 }[axis];
      if (idx === undefined) throw new Error('镜像轴无效：' + axis);
      m.elements[0] = idx === 0 ? -1 : 1;
      m.elements[5] = idx === 1 ? -1 : 1;
      m.elements[10] = idx === 2 ? -1 : 1;
      let out = Solid.transform(solid, m);
      // 镜像后法向反向，需要把绕向翻回来才能保持实体有效
      if (out && out.status && out.status() !== 'NoError') {
        throw new Error('镜像失败：' + out.status());
      }
      if (planePos && Number.isFinite(planePos)) {
        const t = [0, 0, 0];
        t[idx] = planePos * 2;
        out = out.translate(t);
      }
      return out;
    },

    /* 按布尔种类作用：union / subtract / intersect */
    applyOp(base, tool, op) {
      if (!Solid.ready || !base || !tool) return null;
      return Solid.boolean(base, tool, op || 'subtract');
    },

    /* ---------- 输出 ---------- */
    meshOf(solid) {
      const mesh = solid.getMesh();
      return {
        numProp: mesh.numProp,
        vertProperties: mesh.vertProperties,
        triVerts: mesh.triVerts
      };
    },

    toGeometry(solid, options = {}) {
      const { numProp, vertProperties, triVerts } = Solid.meshOf(solid);
      const nv = vertProperties.length / numProp;
      const pos = new Float32Array(nv * 3);
      for (let i = 0; i < nv; i++) {
        pos[i * 3] = vertProperties[i * numProp];
        pos[i * 3 + 1] = vertProperties[i * numProp + 1];
        pos[i * 3 + 2] = vertProperties[i * numProp + 2];
      }
      const index = new Uint32Array(triVerts);
      if (options.smooth === true) return buildSmoothGeometry(pos, index, options.smoothAngle);
      let g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(new THREE.BufferAttribute(index, 1));
      g.computeVertexNormals();
      g.computeBoundingBox();
      g.computeBoundingSphere();
      return g;
    },

    /* Smooth shading only: preserves vertex positions, triangle count and solid topology. */
    smoothGeometry(geometry, angleDeg = 35) {
      const position=geometry.attributes.position;
      const index=geometry.index ? new Uint32Array(geometry.index.array) : Uint32Array.from({length:position.count},(_,i)=>i);
      const positions=new Float32Array(position.count*3);
      for(let i=0;i<position.count;i++){positions[i*3]=position.getX(i);positions[i*3+1]=position.getY(i);positions[i*3+2]=position.getZ(i);}
      return buildSmoothGeometry(positions,index,angleDeg);
    },

    /* ---------- 诊断 ---------- */
    stats(solid) {
      if (!solid) return null;
      return {
        tri: solid.numTri(),
        vert: solid.numVert(),
        genus: solid.genus(),
        volume: +solid.volume().toFixed(2),
        status: solid.status()
      };
    }
  };

  function clampNumber(v, lo, hi, fallback) {
    return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
  }

  function buildSmoothGeometry(posArray, indexArray, angleDeg) {
    const thresholdAngle=THREE.MathUtils.degToRad(clampNumber(angleDeg,1,89,35));
    const vertexCount=posArray.length/3, faceCount=indexArray.length/3;
    if(!faceCount) throw new Error('平滑网格没有三角面');
    const faceNormals=new Array(faceCount), vertexFaces=Array.from({length:vertexCount},()=>[]);
    for(let f=0;f<faceCount;f++){
      const a=indexArray[f*3],b=indexArray[f*3+1],c=indexArray[f*3+2];
      const A=new THREE.Vector3(posArray[a*3],posArray[a*3+1],posArray[a*3+2]);
      const B=new THREE.Vector3(posArray[b*3],posArray[b*3+1],posArray[b*3+2]);
      const C=new THREE.Vector3(posArray[c*3],posArray[c*3+1],posArray[c*3+2]);
      const n=B.sub(A).cross(C.sub(A)).normalize(); faceNormals[f]=n;
      vertexFaces[a].push(f);vertexFaces[b].push(f);vertexFaces[c].push(f);
    }
    const cos=Math.cos(thresholdAngle), outPos=[], outNorm=[], outIndex=[], groups=new Map();
    for(let f=0;f<faceCount;f++){
      const n=faceNormals[f];
      for(let j=0;j<3;j++){
        const old=indexArray[f*3+j], key=old+':'+f;
        let newId=groups.get(key);
        if(newId===undefined){
          const sum=new THREE.Vector3();
          for(const nf of vertexFaces[old]) if(faceNormals[nf].dot(n)>=cos) sum.add(faceNormals[nf]);
          newId=outPos.length/3;groups.set(key,newId);
          outPos.push(posArray[old*3],posArray[old*3+1],posArray[old*3+2]);
          sum.normalize();outNorm.push(sum.x,sum.y,sum.z);
        }
        outIndex.push(newId);
      }
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(outPos,3));
    g.setAttribute('normal',new THREE.Float32BufferAttribute(outNorm,3));
    g.setIndex(outIndex);
    g.computeBoundingBox();g.computeBoundingSphere();
    return g;
  }

  /* ---------- 小工具：旋转矩阵（THREE.Matrix4，列主序） ---------- */
  function rotY(deg) {
    return new THREE.Matrix4().makeRotationY(THREE.MathUtils.degToRad(deg));
  }
  function rotX(deg) {
    return new THREE.Matrix4().makeRotationX(THREE.MathUtils.degToRad(deg));
  }

  global.Solid = Solid;
})(window);
