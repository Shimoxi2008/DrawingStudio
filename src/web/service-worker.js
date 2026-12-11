/* service-worker.js — 离线缓存
   策略：
     - 安装时预缓存「应用外壳」+ 两个大依赖（three / manifold WASM 打包版）
     - 运行中：缓存优先（这是纯本地工具，资源不会变），缺失再走网络
     - 升级：改 VERSION 即可让旧缓存整体失效
*/
const VERSION = 'v32';
const CACHE = 'drawing-studio-' + VERSION;

// 应用外壳 + 首屏必需资源
const CORE = [
  './',
  './index.html',
  './manifest.json',
  './app.js',
  './solid.js',
  './importer.js',
  './parametric.js',
  './drawing-sheet.js',
  './sketch-ops.js',
  './feature-mesh.js',
  './feature-tree.js',
  './mesh-repair.js',
  './selection.js',
  './handle-kit.js',
  './memory-kit.js',
  './project-file.js',
  './drawing-params.js',
  './note-smart.js',
  './drawing-geometry.js',
  './splash.js',
  './hlr.js',
  './dxf.js',
  './dxf-import.js',
  './theme.js',
  './ai.js',
  './command-palette.js',
  './icons.js',
  './tutorial.js',
  './douyin-export.js',
  './dim-engine.js',
  './export-card.js',
  './ui-polish.css',
  './motion.css',
  './motion.js',
  './vendor/three.min.js',
  './vendor/manifold.bundle.js',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png',
  './assets/apple-touch-icon.png',
  './assets/favicon-32.png',
  './assets/favicon-16.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(async cache => {
      // 逐个添加，单个失败不影响整体（比如某些图标缺失）
      for (const url of CORE) {
        try {
          await cache.add(new Request(url, { cache: 'reload' }));
        } catch (e) {
          console.warn('[SW] 预缓存失败:', url, e.message);
        }
      }
      // 新版本立即接管，不等待旧页面关闭
      await self.skipWaiting();
    })
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys.filter(k => k.startsWith('drawing-studio-') && k !== CACHE)
            .map(k => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;

  // 只处理 GET；POST 之类直接放行
  if (req.method !== 'GET') return;

  // 只处理同源；跨域（如 CDN）不插手
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cached = await caches.match(req, { ignoreSearch: false });
      if (cached) return cached;

      try {
        const res = await fetch(req);
        // 成功响应才缓存（避免把 404 存进来）
        if (res && res.ok && res.type === 'basic') {
          const cache = await caches.open(CACHE);
          cache.put(req, res.clone());
        }
        return res;
      } catch (err) {
        // 离线且没缓存：导航请求回退到首页
        if (req.mode === 'navigate') {
          const fallback = await caches.match('./index.html');
          if (fallback) return fallback;
        }
        throw err;
      }
    })()
  );
});

// 允许页面主动触发更新
self.addEventListener('message', e => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});
