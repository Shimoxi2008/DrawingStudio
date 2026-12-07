/* douyin-export.js — 当前模型 → 36 帧竖屏转台 ZIP + 透明 4K PNG + 标注卡 */
(function (root) {
  'use strict';

  const FRAME_COUNT = 36;
  const FRAME_SIZE = [1080, 1920];
  const UHD_SIZE = [2160, 3840];
  let provider = root.__dsDouyinExportProvider || null;
  let busy = false;
  let dialog = null;

  const $ = id => document.getElementById(id);
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const safeName = value => String(value || '工程零件').trim().replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) || '工程零件';
  const fmt = value => {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return Math.abs(n - Math.round(n)) < 0.005 ? String(Math.round(n)) : n.toFixed(2);
  };
  const notify = message => {
    if (provider && typeof provider.toast === 'function') provider.toast(message);
    else if (typeof root.__toast === 'function') root.__toast(message);
  };

  function canvasBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG 编码失败，可能是显存不足')), 'image/png');
    });
  }

  function download(name, blob) {
    if (provider && typeof provider.download === 'function') {
      provider.download(name, blob);
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function progress(message) {
    const el = $('dyExportProgress');
    if (el) el.textContent = message;
    const bar = $('dyExportBar');
    if (bar) {
      const match = /转台 (\d+) \/ 36/.exec(message);
      const pct = match ? Number(match[1]) / FRAME_COUNT * 82 : (/打包/.test(message) ? 88 : (/透明/.test(message) ? 93 : (/标注卡|完成/.test(message) ? 100 : 0)));
      bar.style.width = pct + '%';
    }
  }

  /* CRC32 与 ZIP 本地/中央目录均按 PKZIP 规范小端写入；不压缩，PNG 本身已压缩。 */
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  function dosTime(date) {
    const d = date || new Date();
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
      date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
  }

  async function createZip(files) {
    const encoder = new TextEncoder();
    const stamp = dosTime(new Date());
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const file of files) {
      const name = encoder.encode(file.name);
      const data = new Uint8Array(await file.blob.arrayBuffer());
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length);
      const lh = new DataView(local.buffer);
      lh.setUint32(0, 0x04034b50, true);
      lh.setUint16(4, 20, true);
      lh.setUint16(6, 0x0800, true);
      lh.setUint16(8, 0, true);
      lh.setUint16(10, stamp.time, true);
      lh.setUint16(12, stamp.date, true);
      lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true);
      lh.setUint32(22, data.length, true);
      lh.setUint16(26, name.length, true);
      lh.setUint16(28, 0, true);
      local.set(name, 30);
      localParts.push(local, data);

      const central = new Uint8Array(46 + name.length);
      const ch = new DataView(central.buffer);
      ch.setUint32(0, 0x02014b50, true);
      ch.setUint16(4, 20, true);
      ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true);
      ch.setUint16(10, 0, true);
      ch.setUint16(12, stamp.time, true);
      ch.setUint16(14, stamp.date, true);
      ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true);
      ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);   // 本地头偏移是 4 字节：帧超过 64KB 后必须写满 32 位
      central.set(name, 46);
      centralParts.push(central);
      offset += local.length + data.length;
    }
    const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
    const end = new Uint8Array(22);
    const eh = new DataView(end.buffer);
    eh.setUint32(0, 0x06054b50, true);
    eh.setUint16(8, files.length, true);
    eh.setUint16(10, files.length, true);
    eh.setUint32(12, centralSize, true);
    eh.setUint32(16, offset, true);
    return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
  }

  function prepareScene(context) {
    if (!root.THREE) throw new Error('THREE 渲染器未加载');
    if (!context || !Array.isArray(context.meshes) || !context.meshes.length) {
      throw new Error('没有可见模型，请先添加或显示一个物体');
    }
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x89968e, 1.4));
    const key = new THREE.DirectionalLight(0xffffff, 2.1);
    key.position.set(1.5, 2.4, 1.8);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xdce9ff, 0.75);
    fill.position.set(-1.8, 0.7, -1.4);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 0.65);
    rim.position.set(0.3, 1.1, -2);
    scene.add(rim);

    const group = new THREE.Group();
    const material = new THREE.MeshStandardMaterial({ color: 0xf2f3ef, roughness: 0.55, metalness: 0.08 });
    context.meshes.forEach(source => {
      if (!source || !source.geometry) return;
      source.updateWorldMatrix(true, false);
      const mesh = new THREE.Mesh(source.geometry.clone(), material);
      mesh.applyMatrix4(source.matrixWorld);
      group.add(mesh);
    });
    if (!group.children.length) throw new Error('可见物体没有可渲染的网格');
    scene.add(group);
    const box = new THREE.Box3().setFromObject(group);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    if (!Number.isFinite(sphere.radius) || sphere.radius <= 0) throw new Error('模型包围盒无效，无法确定相机位置');
    return { scene, group, material, box, sphere };
  }

  function disposeScene(prepared) {
    prepared.group.children.forEach(mesh => { if (mesh.geometry) mesh.geometry.dispose(); });
    prepared.material.dispose();
  }

  function placeCamera(camera, sphere, angle) {
    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
    const distance = sphere.radius / Math.sin(Math.min(vFov, hFov) / 2) * 1.08;
    const elevation = 0.43;
    const flat = Math.cos(elevation) * distance;
    camera.position.set(
      sphere.center.x + Math.cos(angle) * flat,
      sphere.center.y + Math.sin(elevation) * distance,
      sphere.center.z + Math.sin(angle) * flat
    );
    camera.near = Math.max(0.05, distance - sphere.radius * 3);
    camera.far = distance + sphere.radius * 5 + 1000;
    camera.lookAt(sphere.center);
    camera.updateProjectionMatrix();
  }

  function makeRenderer() {
    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({
      canvas, antialias: true, alpha: true, preserveDrawingBuffer: true
    });
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    return renderer;
  }

  async function renderTurntable(renderer, prepared) {
    renderer.setSize(FRAME_SIZE[0], FRAME_SIZE[1], false);
    renderer.setClearColor(0x111a18, 1);
    const camera = new THREE.PerspectiveCamera(32, FRAME_SIZE[0] / FRAME_SIZE[1], 0.1, 10000);
    const frames = [];
    for (let i = 0; i < FRAME_COUNT; i++) {
      const angle = Math.PI / 4 + i / FRAME_COUNT * Math.PI * 2;
      placeCamera(camera, prepared.sphere, angle);
      renderer.render(prepared.scene, camera);
      if (renderer.getContext().isContextLost()) throw new Error('WebGL 上下文丢失，请关闭其他大型模型后重试');
      const blob = await canvasBlob(renderer.domElement);
      frames.push({ name: 'frame_' + String(i).padStart(3, '0') + '.png', blob });
      progress('正在渲染转台 ' + (i + 1) + ' / ' + FRAME_COUNT);
      await nextFrame();
    }
    return frames;
  }

  async function renderTransparent(renderer, prepared) {
    progress('正在生成透明底 4K 等轴测图…');
    renderer.setSize(UHD_SIZE[0], UHD_SIZE[1], false);
    renderer.setClearColor(0x000000, 0);
    const camera = new THREE.PerspectiveCamera(32, UHD_SIZE[0] / UHD_SIZE[1], 0.1, 10000);
    placeCamera(camera, prepared.sphere, Math.PI / 4);
    renderer.render(prepared.scene, camera);
    const blob = await canvasBlob(renderer.domElement);
    await nextFrame();
    return blob;
  }

  async function renderPreview(renderer, prepared) {
    /* 标注卡里的三维图用横向画幅，物体在卡面上占比更大 */
    const size = [1800, 1300];
    renderer.setSize(size[0], size[1], false);
    renderer.setClearColor(0x000000, 0);
    const camera = new THREE.PerspectiveCamera(32, size[0] / size[1], 0.1, 10000);
    placeCamera(camera, prepared.sphere, Math.PI / 4);
    renderer.render(prepared.scene, camera);
    const blob = await canvasBlob(renderer.domElement);
    await nextFrame();
    return blob;
  }

  function loadImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('预览图解码失败')); };
      img.src = url;
    });
  }

  function wrapText(ctx, value, maxWidth, maxLines) {
    const lines = [];
    let line = '';
    for (const ch of Array.from(String(value || ''))) {
      if (ch === '\n') {
        if (line) lines.push(line);
        line = '';
        continue;
      }
      const candidate = line + ch;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = ch;
        if (lines.length >= maxLines) break;
      } else line = candidate;
    }
    if (lines.length < maxLines && line) lines.push(line);
    if (lines.length === maxLines && ctx.measureText(lines[lines.length - 1]).width > maxWidth) {
      lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + '…';
    }
    return lines;
  }

  function renderAnnotationCard(data, size) {
    const canvas = document.createElement('canvas');
    canvas.width = UHD_SIZE[0];
    canvas.height = UHD_SIZE[1];
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前环境无法创建标注卡画布');
    const dark = data.theme === 'dark';
    const bg = dark ? '#111a18' : '#f7f8f5';
    const ink = dark ? '#f4f6f2' : '#1d2923';
    const sub = dark ? '#a9b8af' : '#627068';
    const accent = dark ? '#81c69f' : '#2c6448';
    const line = dark ? '#35453e' : '#d5ded7';
    const font = '"Microsoft YaHei UI","Microsoft YaHei","Segoe UI",sans-serif';
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = accent;
    ctx.fillRect(150, 160, 130, 12);

    ctx.font = '500 38px ' + font;
    ctx.fillStyle = sub;
    ctx.fillText('ENGINEERING NOTES  /  工程制图', 150, 260);

    ctx.font = '700 112px ' + font;
    ctx.fillStyle = ink;
    wrapText(ctx, data.title, 1860, 2).forEach((value, i) => ctx.fillText(value, 150, 440 + i * 140));

    ctx.font = '400 48px ' + font;
    ctx.fillStyle = sub;
    ctx.fillText('材料  /  ' + (data.material || '未填写'), 150, 760);
    ctx.strokeStyle = line;
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(150, 850); ctx.lineTo(2010, 850); ctx.stroke();

    ctx.font = '600 42px ' + font;
    ctx.fillStyle = accent;
    ctx.fillText('整体尺寸  /  mm', 150, 970);
    const dims = [
      ['长（X）', fmt(size.x)],
      ['宽（Z）', fmt(size.z)],
      ['高（Y）', fmt(size.y)]
    ];
    dims.forEach((item, i) => {
      const x = 150 + i * 640;
      ctx.fillStyle = dark ? '#1b2923' : '#ffffff';
      ctx.fillRect(x, 1040, 580, 300);
      ctx.strokeStyle = line;
      ctx.strokeRect(x, 1040, 580, 300);
      ctx.font = '400 38px ' + font;
      ctx.fillStyle = sub;
      ctx.fillText(item[0], x + 42, 1120);
      ctx.font = '600 88px ' + font;
      ctx.fillStyle = ink;
      ctx.fillText(item[1], x + 42, 1260);
    });

    /* 有三维预览图时把画面放在尺寸和特征之间，避免竖屏卡片中间大片空白 */
    const preview = data.preview && data.preview.width ? data.preview : null;
    let featureTop = 1510;
    if (preview) {
      const box = { x: 150, y: 1410, w: 1860, h: 1360 };
      const scale = Math.min(box.w / preview.width, box.h / preview.height);
      const w = preview.width * scale;
      const h = preview.height * scale;
      const x = box.x + (box.w - w) / 2;
      const y = box.y + (box.h - h) / 2;
      ctx.drawImage(preview, x, y, w, h);
      ctx.strokeStyle = line;
      ctx.lineWidth = 3;
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      featureTop = 2920;
    }

    ctx.font = '600 42px ' + font;
    ctx.fillStyle = accent;
    ctx.fillText('关键特征与标注', 150, featureTop);
    ctx.font = '400 48px ' + font;
    let y = featureTop + 110;
    const bottom = 3380;
    const step = preview ? 74 : 82;
    const sourceLines = String(data.features || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
    if (!sourceLines.length) sourceLines.push('暂无特征树标注，请以实际模型为准');
    for (const source of sourceLines) {
      const lines = wrapText(ctx, source, 1740, 2);
      for (const value of lines) {
        if (y > bottom) break;
        ctx.fillStyle = accent;
        ctx.fillRect(154, y - 29, 12, 12);
        ctx.fillStyle = ink;
        ctx.fillText(value, 200, y);
        y += step;
      }
      y += preview ? 22 : 28;
      if (y > bottom) break;
    }

    ctx.strokeStyle = line;
    ctx.beginPath(); ctx.moveTo(150, 3550); ctx.lineTo(2010, 3550); ctx.stroke();
    ctx.font = '400 34px ' + font;
    ctx.fillStyle = sub;
    ctx.fillText('工程制图建模台  ·  尺寸单位：mm  ·  请结合工程图核对', 150, 3650);
    return canvasBlob(canvas);
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.createElement('div');
    dialog.id = 'dyExportDialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', '导出抖音素材');
    dialog.style.cssText = 'position:fixed;inset:0;z-index:96;display:none;align-items:center;justify-content:center;background:rgba(15,25,20,.46);padding:18px';
    dialog.innerHTML = '<div style="width:500px;max-width:96vw;max-height:92vh;overflow:auto;background:var(--panel,#fff);color:var(--ink);border:1px solid var(--line-2);border-radius:12px;padding:18px;box-shadow:0 16px 44px rgba(0,0,0,.24)">'
      + '<div style="display:flex;align-items:center;margin-bottom:12px"><strong style="font-size:15px;flex:1">导出抖音素材</strong><button type="button" class="btn" id="dyExportClose">关闭</button></div>'
      + '<div class="hint" style="padding:0 0 12px;line-height:1.6">36 帧 1080×1920 转台 ZIP + 2160×3840 透明底等轴测 PNG + 自动标注卡 PNG。逐帧渲染，请保持本窗口开启。</div>'
      + '<label style="display:block;font-size:12px;margin:8px 0 4px">标题</label><input id="dyExportTitle" type="text" maxlength="60" style="width:100%">'
      + '<label style="display:block;font-size:12px;margin:10px 0 4px">材料</label><input id="dyExportMaterial" type="text" maxlength="40" placeholder="如 6061 铝合金" style="width:100%">'
      + '<label style="display:block;font-size:12px;margin:10px 0 4px">关键尺寸 / 特征文案（每行一条）</label><textarea id="dyExportFeatures" rows="7" style="width:100%;resize:vertical;border:1px solid var(--line-2);border-radius:6px;background:var(--panel,#fff);color:var(--ink);padding:8px;font:12px/1.6 inherit"></textarea>'
      + '<div class="row" style="margin-top:10px"><label for="dyExportTheme" style="width:70px">标注卡底色</label><select id="dyExportTheme" style="flex:1"><option value="light">白底</option><option value="dark">深色</option></select></div>'
      + '<div style="height:5px;background:var(--line);border-radius:4px;overflow:hidden;margin-top:12px"><div id="dyExportBar" style="height:100%;width:0;background:var(--green);transition:width .15s"></div></div>'
      + '<div id="dyExportProgress" role="status" style="font-size:11.5px;color:var(--ink-2);min-height:38px;padding:7px 0;line-height:1.5">可修改上面的文案，再开始导出。</div>'
      + '<button type="button" class="btn primary" id="dyExportStart" style="width:100%;height:34px">开始导出 3 个文件</button>'
      + '</div>';
    document.body.appendChild(dialog);
    $('dyExportClose').onclick = () => { if (!busy) dialog.style.display = 'none'; };
    $('dyExportStart').onclick = () => exportAll();
    return dialog;
  }

  function open() {
    if (!provider || typeof provider.getContext !== 'function') throw new Error('抖音导出尚未接入当前场景');
    const context = provider.getContext();
    ensureDialog();
    $('dyExportTitle').value = context.title || '工程零件';
    $('dyExportMaterial').value = context.material || '';
    $('dyExportFeatures').value = Array.isArray(context.features) ? context.features.filter(Boolean).join('\n') : '';
    $('dyExportProgress').textContent = '已读取当前模型与特征树，可修改文案后导出。';
    $('dyExportBar').style.width = '0';
    dialog.style.display = 'flex';
  }

  async function exportAll(overrides) {
    if (busy) return { ok: false, error: '正在导出，请等待本次完成' };
    if (!provider || typeof provider.getContext !== 'function') return { ok: false, error: '导出模块尚未接入场景' };
    busy = true;
    let renderer = null;
    let prepared = null;
    const start = $('dyExportStart');
    if (start) { start.disabled = true; start.textContent = '正在导出…'; }
    try {
      const context = provider.getContext();
      const data = Object.assign({
        title: $('dyExportTitle') ? $('dyExportTitle').value.trim() : context.title,
        material: $('dyExportMaterial') ? $('dyExportMaterial').value.trim() : context.material,
        features: $('dyExportFeatures') ? $('dyExportFeatures').value : (context.features || []).join('\n'),
        theme: $('dyExportTheme') ? $('dyExportTheme').value : 'light'
      }, overrides || {});
      if (!data.title) data.title = '工程零件';
      prepared = prepareScene(context);
      renderer = makeRenderer();
      const frames = await renderTurntable(renderer, prepared);
      progress('正在打包 36 帧 ZIP…');
      const zip = await createZip(frames);
      await nextFrame();
      const transparent = await renderTransparent(renderer, prepared);
      progress('正在绘制自动标注卡…');
      let preview = null;
      try { preview = await loadImage(await renderPreview(renderer, prepared)); } catch (e) {}
      const card = await renderAnnotationCard(
        Object.assign({}, data, { preview }),
        prepared.box.getSize(new THREE.Vector3())
      );
      const name = safeName(data.title);
      download(name + '-抖音转台36帧.zip', zip);
      await nextFrame();
      download(name + '-透明等轴测-2160x3840.png', transparent);
      await nextFrame();
      download(name + '-自动标注卡.png', card);
      progress('完成：36 帧 ZIP、透明 4K PNG、标注卡 PNG 已交给下载。');
      notify('抖音素材已生成：36 帧 ZIP + 透明 4K PNG + 标注卡');
      return {
        ok: true,
        frameCount: frames.length,
        frameSize: FRAME_SIZE.slice(),
        transparentSize: UHD_SIZE.slice(),
        cardSize: UHD_SIZE.slice(),
        zipBytes: zip.size,
        transparentBytes: transparent.size,
        cardBytes: card.size,
        downloads: 3
      };
    } catch (error) {
      const message = error && error.message || String(error);
      progress('导出失败：' + message);
      notify('抖音素材导出失败：' + message);
      return { ok: false, error: message };
    } finally {
      busy = false;
      if (renderer) { try { renderer.dispose(); } catch (e) {} }
      if (prepared) disposeScene(prepared);
      if (start) { start.disabled = false; start.textContent = '开始导出 3 个文件'; }
    }
  }

  root.DouyinExport = {
    configure(value) { provider = value; },
    open,
    exportAll,
    createZip,
    renderAnnotationCard,
    isBusy: () => busy,
    FRAME_COUNT,
    FRAME_SIZE,
    UHD_SIZE
  };
})(window);
