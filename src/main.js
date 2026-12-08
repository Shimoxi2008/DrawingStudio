/* main.js — Electron 主进程
   ------------------------------------------------------------
   关键设计：
     1. 用自定义协议 app:// 加载页面，而不是 file://
        - file:// 下 Service Worker 无法注册、WASM 的 fetch 会受限
        - 自定义协议可以像 http 一样正常工作
     2. 禁用 nodeIntegration，开启 contextIsolation（安全默认）
     3. 记住窗口大小与位置，下次启动恢复
     4. 菜单精简成中文，去掉默认的英文调试项

   启动日志：写到 userData/startup.log，用于排查「双击没反应」
*/
const { app, BrowserWindow, protocol, net, shell, Menu, dialog, ipcMain, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

/* ============ 启动日志（先于一切） ============ */
/* 崩溃发生在很早阶段时 userData 可能还没初始化，所以先用 temp 目录兜底，
   ready 之后再切换到 userData。这样只要 main.js 被执行过就一定有痕迹。 */
const os = require('os');
let LOG_PATH = path.join(os.tmpdir(), 'drawing-studio-boot.log');
let logStream = null;

// 先同步写一行，证明 main.js 被执行了
try {
  fs.writeFileSync(LOG_PATH, '[boot] main.js loaded at ' + new Date().toISOString() + '\n');
} catch (e) { /* 完全无法写日志就只能靠 console */ }

function initLog() {
  try {
    logStream = fs.createWriteStream(LOG_PATH, { flags: 'a' });
    log('='.repeat(50));
    log('startup ' + new Date().toISOString());
    log('electron ' + process.versions.electron);
    log('chrome   ' + process.versions.chrome);
    log('node     ' + process.versions.node);
    log('platform ' + process.platform + ' ' + process.arch);
    log('appPath  ' + app.getAppPath());
    log('exePath  ' + process.execPath);
    log('isPackaged ' + app.isPackaged);
    try { log('userData ' + app.getPath('userData')); } catch (e) { /* ready 前可能失败 */ }
    log('done  ' + [...Array(40)].map(() => '-').join(''));
  } catch (e) {
    try {
      fs.appendFileSync(LOG_PATH, '\n[initLog failed] ' + e.message + '\n');
    } catch (e2) { /* 忽略 */ }
  }
}

let logBytes = 0;
const LOG_MAX = 1024 * 1024;   // 1MB 上限，超过就停写

function log(...args) {
  if (logBytes > LOG_MAX) return;
  const line = args.map(a => {
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch (e) { return String(a); }
  }).join(' ');
  try {
    logBytes += line.length + 1;
    if (logStream) logStream.write(line + '\n');
    else fs.appendFileSync(LOG_PATH, line + '\n');
  } catch (e) { /* 忽略 */ }
  // 不写 console：打包后 stdio 可能指向已断开的管道，
  // console.log 会抛 EPIPE，而 EPIPE 又触发 uncaughtException → 再 log → 死循环。
}

// 进程级异常也要记下来
process.on('uncaughtException', err => {
  // 这里要保持绝对安静：log 本身出问题时不能再次抛异常
  try { log('UNCAUGHT: ' + (err && (err.stack || err.message) || err)); } catch (e) {}
});
process.on('unhandledRejection', reason => {
  try { log('UNHANDLED REJECTION: ' + (reason && (reason.stack || reason.message) || reason)); } catch (e) {}
});
// 进程退出也要留痕迹
process.on('exit', code => {
  try {
    fs.appendFileSync(LOG_PATH, '[exit] code=' + code + ' at ' + new Date().toISOString() + '\n');
  } catch (e) { /* 忽略 */ }
});

initLog();

const WEB_ROOT = path.join(__dirname, 'web');
const PROTOCOL = 'app';
const isDev = !app.isPackaged;

/* ============ 沙箱兼容 ============
   本机实测结论：Chromium 沙箱在这个 Windows 环境下初始化失败，
   不带 --no-sandbox 时 Electron 会在窗口创建前静默退出（exit code -2147483645）。

   注意：appendSwitch 在 main.js 里调用**已经太晚** ——
   Chromium 在加载 main.js 之前就完成了沙箱初始化。
   实测：不传命令行参数 → 连 main.js 第一行日志都不写就退出。

   所以真正可靠的做法是在打包时把参数写进 exe 的启动配置，
   见 package.json 里的 launchArgs / 通过 .bat 或快捷方式传参。
   这里保留 appendSwitch 作为二次保险（对某些启动路径仍有效）。
*/
if (!app.commandLine.hasSwitch('no-sandbox')) {
  app.commandLine.appendSwitch('no-sandbox');
}
if (!app.commandLine.hasSwitch('disable-gpu-sandbox')) {
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}
log('sandbox switches applied (may be too late, see packaging notes)');

/* ============ 窗口尺寸持久化 ============ */
const stateFile = path.join(app.getPath('userData'), 'window-state.json');

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (s && Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch (e) { /* 首次启动或文件损坏 */ }
  return { width: 1440, height: 900, maximized: false };
}

function saveState(win) {
  try {
    const b = win.getNormalBounds();
    fs.writeFileSync(stateFile, JSON.stringify({
      x: b.x, y: b.y, width: b.width, height: b.height,
      maximized: win.isMaximized()
    }, null, 2));
  } catch (e) { /* 忽略 */ }
}

/* ============ 自定义协议注册（必须在 ready 之前） ============ */
log('registering protocol schemes...');
protocol.registerSchemesAsPrivileged([{
  scheme: PROTOCOL,
  privileges: {
    standard: true,
    secure: true,          // 让 SW 与 WASM 视为安全上下文
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true
  }
}]);

/* ============ 单实例锁：重复打开时聚焦已有窗口 ============ */
log('requesting single instance lock...');
const gotLock = app.requestSingleInstanceLock();
log('single instance lock: ' + gotLock);
if (!gotLock) {
  log('another instance running, quitting');
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

let mainWindow = null;

function createWindow() {
  log('createWindow() begin');
  const state = loadState();
  log('window state: ' + JSON.stringify(state));

  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 960,
    minHeight: 640,
    show: false,                       // 先隐藏，等渲染完再显示，避免白屏闪烁
    backgroundColor: '#eef1ee',
    title: '工程制图建模台',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webgl: true,
      spellcheck: false
    }
  });

  log('BrowserWindow constructed');
  if (state.maximized) mainWindow.maximize();

  // 加载首页
  log('loading URL: ' + `${PROTOCOL}://local/index.html?app=1`);
  mainWindow.loadURL(`${PROTOCOL}://local/index.html?app=1`).then(() => {
    log('loadURL resolved');
  }).catch(e => {
    log('loadURL FAILED: ' + e.message);
  });

  // 首帧就绪后再显示；但不能无限等 ——
  // 某些环境下 ready-to-show 可能不触发（GPU 初始化慢/渲染进程异常），
  // 那样窗口永远不出现，进程看起来"闪一下就没了"。
  let shown = false;
  const showNow = (why) => {
    if (shown || !mainWindow) return;
    shown = true;
    log('showing window (' + why + ')');
    try { mainWindow.show(); } catch (e) { log('show failed: ' + e.message); }
  };

  mainWindow.once('ready-to-show', () => showNow('ready-to-show'));

  // 兜底：1.5 秒还没显示就直接显示
  setTimeout(() => showNow('timeout fallback'), 1500);

  // 页面加载完成也显示一次
  mainWindow.webContents.on('did-finish-load', () => {
    log('did-finish-load');
    showNow('did-finish-load');
  });

  // 外链走系统浏览器，不在应用内打开
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`${PROTOCOL}://`)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  // 窗口关闭时保存尺寸
  mainWindow.on('close', () => {
    if (mainWindow) saveState(mainWindow);
  });

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    log('did-fail-load: code=' + code + ' desc=' + desc + ' url=' + url);
  });
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    log('render-process-gone: ' + JSON.stringify(details));
  });
  mainWindow.webContents.on('console-message', (_e, level, message) => {
    log('renderer console[' + level + ']: ' + message);
  });

  mainWindow.on('closed', () => { log('window closed'); mainWindow = null; });
}

/* ============ 协议处理：把 app:// 映射到本地 web 目录 ============ */
function registerProtocol() {
  protocol.handle(PROTOCOL, async (request) => {
    const url = new URL(request.url);
    let pathname = decodeURIComponent(url.pathname);

    // app://local/ → index.html
    if (pathname === '/' || pathname === '') pathname = '/index.html';

    // 防目录穿越
    const target = path.normalize(path.join(WEB_ROOT, pathname));
    if (!target.startsWith(WEB_ROOT)) {
      return new Response('Forbidden', { status: 403 });
    }

    try {
      return await net.fetch(pathToFileURL(target).toString());
    } catch (e) {
      console.error('[protocol] 读取失败:', target, e.message);
      return new Response('Not Found', { status: 404 });
    }
  });
}

/* ============ 中文菜单 ============ */
function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        {
          label: '新建（清空）',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript("var b=document.getElementById('clearBtn');b.click();b.click();")
        },
        {
          label: '打开项目…',
          accelerator: 'CmdOrCtrl+O',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript("document.getElementById('loadProjectBtn').click()")
        },
        {
          label: '保存项目',
          accelerator: 'CmdOrCtrl+S',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript("document.getElementById('saveProjectBtn').click()")
        },
        { type: 'separator' },
        {
          label: '导入 STL / OBJ…',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript("document.getElementById('importMeshBtn').click()")
        },
        {
          label: '导出 STL',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript("document.getElementById('exportStlBtn').click()")
        },
        {
          label: '导出 OBJ',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript("document.getElementById('exportObjBtn').click()")
        },
        {
          label: '导出三视图 SVG',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript("document.getElementById('exportViewsBtn').click()")
        },
        {
          label: '导出 DXF',
          click: () => mainWindow && mainWindow.webContents.executeJavaScript("document.getElementById('exportDxfBtn').click()")
        },
        { type: 'separator' },
        {
          label: '重新加载',
          accelerator: 'CmdOrCtrl+R',
          click: () => mainWindow && mainWindow.reload()
        },
        { type: 'separator' },
        { label: '退出', accelerator: 'Alt+F4', role: 'quit' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '放大', role: 'zoomIn', accelerator: 'CmdOrCtrl+Plus' },
        { label: '缩小', role: 'zoomOut', accelerator: 'CmdOrCtrl+-' },
        { label: '实际大小', role: 'resetZoom', accelerator: 'CmdOrCtrl+0' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen', accelerator: 'F11' },
        { type: 'separator' },
        { label: '开发者工具', role: 'toggleDevTools', accelerator: 'F12' }
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于',
              message: '工程制图建模台',
              detail:
                '版本 ' + app.getVersion() + '\n\n' +
                '布尔建模 · 三视图自动投影 · 由视图建形\n\n' +
                '几何内核：manifold-3d (MIT)\n' +
                '渲染：Three.js (MIT)\n' +
                '标准依据：GB/T 14689 / 14692 / 17451 / 4458.4'
            });
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ============ 图纸导出 PDF（ipc: sheet:pdf） ============
   契约（渲染进程 → 主进程）：
     preload 暴露 window.desktop.exportPdf({ svg, w, h, sheet })
       → ipcRenderer.invoke('sheet:pdf', payload)
     svg   : 图纸 SVG 字符串（drawing-sheet.js 的 render 输出）
     w / h : 图幅毫米（横向，如 A4 = 297 / 210）
     sheet : 'A4' | 'A3' | 'A2' | 'A1'（只用于默认文件名）

   返回 Promise<{ ok:true, path, bytes, sheet, width, height }
                | { ok:false, error, canceled? }>

   为什么这么打：
     · 先 @page{size:Wmm Hmm;margin:0} 再用 preferCSSPageSize，
       Chromium 会按 CSS 页面盒出纸，不再叠加默认 A4 页边距——这是 1–2% 缩放差的主因。
     · pageSize 同时按微米显式给出，双保险：不同 Electron 版本对二者优先级有差异。
     · 纸面单位是毫米：SVG 以 mm 定尺寸，1mm CSS = 1mm 纸面，缩放比 1:1。
*/
const SHEET_MM = { A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594] };
const MM_TO_MICRON = 1000;          // printToPDF 的 pageSize 单位是微米
const PDF_LOAD_TIMEOUT = 15000;     // 载入隐藏窗口超时，避免卡死

/* 只接受图纸 SVG：去掉脚本与内联事件，避免把任意 HTML 打进 PDF */
function sanitizeSheetSvg(svg) {
  return String(svg || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '');
}

function normalizeSheetPayload(payload) {
  const p = payload || {};
  const sheet = SHEET_MM[p.sheet] ? p.sheet : 'A4';
  const base = SHEET_MM[sheet];
  const num = (v, dflt) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 10 && n <= 2000 ? n : dflt;
  };
  return { sheet, w: num(p.w, base[0]), h: num(p.h, base[1]), svg: p.svg };
}

/* 打印用 HTML：一张纸一个 SVG，零边距，禁分页 */
function buildSheetHtml(svg, w, h) {
  const body = sanitizeSheetSvg(svg);
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>'
    + '@page{size:' + w + 'mm ' + h + 'mm;margin:0}'
    + 'html,body{margin:0;padding:0;background:#fff;width:' + w + 'mm;height:' + h + 'mm;overflow:hidden}'
    + 'svg{display:block;width:' + w + 'mm;height:' + h + 'mm}'
    + '*{-webkit-print-color-adjust:exact;print-color-adjust:exact}'
    + '</style></head><body>' + body + '</body></html>';
}

async function handleSheetPdf(_event, payload) {
  const t0 = Date.now();
  const { sheet, w, h, svg } = normalizeSheetPayload(payload);
  if (typeof svg !== 'string' || svg.indexOf('<svg') < 0) {
    return { ok: false, error: '图纸数据无效：缺少 SVG' };
  }

  const defaultName = '工程图纸-' + sheet + '.pdf';
  let savePath = '';
  try {
    let docs = '';
    try { docs = app.getPath('documents'); } catch (e) { docs = app.getPath('temp'); }
    const opts = {
      title: '导出图纸 PDF',
      defaultPath: path.join(docs, defaultName),
      filters: [{ name: 'PDF 图纸', extensions: ['pdf'] }]
    };
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const pick = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts);
    if (!pick || pick.canceled || !pick.filePath) {
      return { ok: false, error: '已取消', canceled: true };
    }
    savePath = pick.filePath;
  } catch (e) {
    log('sheet:pdf save dialog failed: ' + e.message);
    return { ok: false, error: '打开保存对话框失败：' + e.message };
  }

  const htmlPath = path.join(
    app.getPath('temp'),
    'ds-sheet-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.html'
  );
  let win = null;
  try {
    fs.writeFileSync(htmlPath, buildSheetHtml(svg, w, h), 'utf8');

    win = new BrowserWindow({
      show: false,
      width: 1200,
      height: 900,
      webPreferences: {
        sandbox: false,
        nodeIntegration: false,
        contextIsolation: true,
        javascript: false,          // 纯静态 SVG，不需要脚本
        backgroundThrottling: false
      }
    });

    await Promise.race([
      win.loadFile(htmlPath),
      new Promise((_, reject) => setTimeout(() => reject(new Error('载入图纸超时')), PDF_LOAD_TIMEOUT))
    ]);

    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,      // 以 @page 尺寸为准，压掉默认页边距
      scale: 1,
      pageSize: { width: Math.round(w * MM_TO_MICRON), height: Math.round(h * MM_TO_MICRON) },
      margins: { top: 0, bottom: 0, left: 0, right: 0 }
    });

    fs.writeFileSync(savePath, pdf);
    log('sheet:pdf ok ' + sheet + ' ' + w + 'x' + h + 'mm -> ' + savePath +
        ' (' + pdf.length + ' bytes, ' + (Date.now() - t0) + 'ms)');
    return { ok: true, path: savePath, bytes: pdf.length, sheet, width: w, height: h };
  } catch (e) {
    log('sheet:pdf FAILED: ' + (e && e.message));
    return { ok: false, error: (e && e.message) || '打印失败' };
  } finally {
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch (e) { /* 已销毁 */ }
    }
    try { fs.unlinkSync(htmlPath); } catch (e) { /* 临时文件已删 */ }
  }
}

ipcMain.handle('sheet:pdf', handleSheetPdf);

/* ============ 通用文件落盘 ============
   自定义 app:// 协议下，渲染进程用 a[download] + blob 导出会新开一个 blob 标签，
   并不会真正下载。所有导出（STL/OBJ/SVG/DXF/项目文件/抖音素材）统一走这里，
   写到系统「下载」目录，重名自动加序号。 */
async function handleSaveFile(_event, payload) {
  const p = payload || {};
  const raw = String(p.name || '导出文件');
  const safe = raw.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || '导出文件';
  try {
    const dir = app.getPath('downloads');
    await fs.promises.mkdir(dir, { recursive: true });
    const ext = path.extname(safe);
    const base = path.basename(safe, ext);
    let target = path.join(dir, safe);
    for (let i = 1; fs.existsSync(target) && i < 1000; i++) {
      target = path.join(dir, base + ' (' + i + ')' + ext);
    }
    const buf = Buffer.isBuffer(p.data) ? p.data : Buffer.from(p.data || []);
    await fs.promises.writeFile(target, buf);
    log('file:save ' + target + ' (' + buf.length + ' bytes)');
    return { ok: true, path: target, bytes: buf.length };
  } catch (err) {
    log('file:save FAILED: ' + (err && err.message));
    return { ok: false, error: (err && err.message) || '保存失败' };
  }
}
ipcMain.handle('file:save', handleSaveFile);

/* 在系统文件管理器里打开导出所在文件夹（只接受绝对路径的已存在目录） */
ipcMain.handle('shell:openFolder', async (_event, dir) => {
  try {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) return { ok: false, error: '路径无效' };
    const stat = fs.statSync(dir);
    if (!stat.isDirectory()) return { ok: false, error: '不是文件夹' };
    const err = await shell.openPath(dir);
    return err ? { ok: false, error: err } : { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || '打开失败' };
  }
});

/* ============ 千问 VL 图纸识别 ============
   Key 只以 safeStorage 密文落在 userData/ai-key.bin；preload 不提供读取 Key 的通道。
   readDrawing({ imageBase64 }) 中 imageBase64 是 PNG/JPEG/WebP data URL。
*/
const AI_ENDPOINT = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const AI_IMAGE_LIMIT = 10 * 1024 * 1024;
const AI_TIMEOUT = 90000;
const AI_PROMPT = `你是机械工程图标注读取器。只读取图片中明确印刷或书写可见的尺寸标注数字与符号（ø/Φ、R、×、°），不要猜测、推算或补全未标注尺寸，不要根据图形像素比例估尺寸。
只返回一个 JSON 对象，不要 Markdown、解释或代码围栏，结构如下：
{"views":[{"type":"front|top|left|right|section|axonometric|other","bbox":[0,0,1,1]}],"dims":[{"text":"原始标注，如 2×ø12","value":12,"unit":"mm|deg","kind":"diameter|radius|linear|angle|count","confidence":0.0,"bbox":[0,0,1,1],"param":"可确定的参数键或空字符串"}],"suggestedTemplate":"bracket|flange|shaft|rectFlange|空字符串","params":{}}
bbox 可省略；若提供，使用相对整图的 [x1,y1,x2,y2]，数值 0 到 1。confidence 为 0 到 1，模糊、遮挡、归属不确定时必须降低，低于 0.75 会提示人工确认。
params 只能包含这些键：baseDia,baseThk,earRadius,earRadiusRight,holeSpacing,postDia,postHeight,bossDia,bossHeight,boreDia,sideHoleDia,baseHoleDia,lugDia,lugHeight,lugOffset,keywayWidth,keywayDepth,slotWidth,boltCount,boltCircle,boltDia,plateLen,plateWid,plateThk,cornerR,cornerHoleDia,cornerSpanX,cornerSpanY,bossOD,bossH,cboreDia,cboreDepth,slotLen,slotW,slotD,chamfer。键槽、开口槽、顶面槽未标注时不要写入，或写 0。出现两个不同的圆角半径时，较小或左侧的写入 earRadius，另一个写入 earRadiusRight。
仅当标注与零件特征的关系明确时才把数值写入 params，并在对应 dim.param 使用同一个键；2×ø12 的 value 是 12，数量留在 text 和 kind 中。角度单位用 deg，其余尺寸默认 mm。关系不确定时保留在 dims 供人查看，但不要放进 params。没有合适模板时 suggestedTemplate 为空字符串。`;

function aiKeyPath() {
  return path.join(app.getPath('userData'), 'ai-key.bin');
}

function normalizeAiImage(payload) {
  const p = payload || {};
  let data = typeof p.imageBase64 === 'string' ? p.imageBase64.trim() : '';
  if (!data) return { error: 'invalid-image' };
  if (!data.startsWith('data:')) {
    const mime = typeof p.mimeType === 'string' ? p.mimeType : 'image/png';
    data = 'data:' + mime + ';base64,' + data;
  }
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/.exec(data);
  if (!match) return { error: 'invalid-image' };
  const base64 = match[2].replace(/\s/g, '');
  const bytes = Math.floor(base64.length * 3 / 4);
  if (!bytes || bytes > AI_IMAGE_LIMIT) return { error: bytes ? 'image-too-large' : 'invalid-image' };
  return { dataUrl: 'data:' + (match[1] === 'image/jpg' ? 'image/jpeg' : match[1]) + ';base64,' + base64 };
}

function readAiKey() {
  if (!fs.existsSync(aiKeyPath())) return { error: 'no-key' };
  if (!safeStorage.isEncryptionAvailable()) return { error: 'encryption-unavailable' };
  try {
    const encrypted = fs.readFileSync(aiKeyPath());
    if (!encrypted.length) return { error: 'no-key' };
    return { key: safeStorage.decryptString(encrypted).trim() };
  } catch (e) {
    log('ai:readDrawing key decrypt failed: ' + e.message);
    return { error: 'invalid-key', message: '本机保存的 Key 无法解密，请重新设置' };
  }
}

async function handleAiSetKey(_event, payload) {
  const key = typeof payload === 'string' ? payload.trim() : String(payload && payload.key || '').trim();
  if (key.length < 8 || key.length > 512 || /\s/.test(key)) {
    return { ok: false, error: 'invalid-key' };
  }
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, error: 'encryption-unavailable' };
  try {
    fs.writeFileSync(aiKeyPath(), safeStorage.encryptString(key));
    return { ok: true };
  } catch (e) {
    log('ai:setKey failed: ' + e.message);
    return { ok: false, error: 'save-failed', message: e.message };
  }
}

function parseAiContent(content) {
  let value = content;
  if (Array.isArray(value)) {
    value = value.map(part => typeof part === 'string' ? part : part && part.text || '').join('');
  }
  if (typeof value !== 'string') throw new Error('响应缺少文本内容');
  const clean = value.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const parsed = JSON.parse(clean);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('响应不是 JSON 对象');
  return parsed;
}

async function handleAiReadDrawing(_event, payload) {
  const image = normalizeAiImage(payload);
  if (image.error) return { ok: false, error: image.error };
  const stored = readAiKey();
  if (stored.error) return { ok: false, error: stored.error, message: stored.message };
  if (!stored.key) return { ok: false, error: 'no-key' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT);
  try {
    const response = await fetch(AI_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + stored.key
      },
      body: JSON.stringify({
        model: 'qwen-vl-max',
        messages: [{
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: image.dataUrl } },
            { type: 'text', text: AI_PROMPT }
          ]
        }],
        response_format: { type: 'json_object' },
        temperature: 0
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      let message = '';
      try {
        const body = await response.json();
        message = body && body.error && body.error.message || '';
      } catch (e) { /* HTTP 状态已足够分类 */ }
      log('ai:readDrawing HTTP ' + response.status);
      return {
        ok: false,
        error: 'http-' + response.status,
        message: message ? String(message).slice(0, 300) : 'DashScope 返回 HTTP ' + response.status
      };
    }
    const body = await response.json();
    const content = body && body.choices && body.choices[0] && body.choices[0].message
      && body.choices[0].message.content;
    let result;
    try {
      result = parseAiContent(content);
    } catch (e) {
      return { ok: false, error: 'bad-response', message: e.message };
    }
    if (body.usage) {
      log('ai:readDrawing ok; tokens=' + JSON.stringify(body.usage));
    }
    return { ok: true, result };
  } catch (e) {
    const timeout = e && e.name === 'AbortError';
    log('ai:readDrawing request failed: ' + (timeout ? 'timeout' : e.message));
    return {
      ok: false,
      error: timeout ? 'timeout' : 'network',
      message: timeout ? '请求超过 90 秒' : e.message
    };
  } finally {
    clearTimeout(timer);
  }
}

ipcMain.handle('ai:setKey', handleAiSetKey);
ipcMain.handle('ai:hasKey', async () => {
  try { return fs.existsSync(aiKeyPath()) && fs.statSync(aiKeyPath()).size > 0; }
  catch (e) { return false; }
});
ipcMain.handle('ai:readDrawing', handleAiReadDrawing);

/* ============ 生命周期 ============ */
log('waiting for app ready...');
app.whenReady().then(() => {
  log('app ready');
  registerProtocol();
  log('protocol registered');
  buildMenu();
  log('menu built');
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/* 便于脱离 Electron 做单元测试（正常运行时不会被用到） */
if (typeof module === 'object' && module.exports) {
  module.exports = {
    __sheetPdf: { handleSheetPdf, buildSheetHtml, sanitizeSheetSvg, normalizeSheetPayload, SHEET_MM }
  };
}
