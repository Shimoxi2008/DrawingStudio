/* pwa.js — Service Worker 注册 + 安装提示
   ------------------------------------------------------------
   注意：file:// 下 Service Worker 无法注册（浏览器安全限制），
   这只影响「离线缓存」和「安装为应用」，页面本身双击照常能用。
*/
(function () {
  'use strict';

  /* 只有 http(s) 才值得注册 Service Worker。
     file:// 与 Electron 的 app:// 都不支持，注册会报错刷屏。 */
  const proto = location.protocol;
  const canSW = proto === 'http:' || proto === 'https:';

  /* ============ 1. 注册 Service Worker ============ */
  if ('serviceWorker' in navigator && canSW) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./service-worker.js', { scope: './' })
        .then(reg => {
          console.log('[PWA] Service Worker 已注册:', reg.scope);

          // 发现新版本：提示用户刷新
          reg.addEventListener('updatefound', () => {
            const sw = reg.installing;
            if (!sw) return;
            sw.addEventListener('statechange', () => {
              if (sw.state === 'installed' && navigator.serviceWorker.controller) {
                if (window.__toast) window.__toast('有新版本，刷新后生效');
              }
            });
          });
        })
        .catch(err => {
          console.warn('[PWA] Service Worker 注册失败:', err.message);
        });
    });
  } else if (!canSW) {
    console.log('[PWA] ' + proto + ' 协议不支持 Service Worker，跳过注册（页面本身不受影响）');
  }

  /* ============ 2. 安装按钮 ============ */
  const btn = document.getElementById('installBtn');
  let deferredPrompt = null;

  function showBtn() {
    if (btn) btn.style.display = '';
  }
  function hideBtn() {
    if (btn) btn.style.display = 'none';
  }

  // Chrome / Edge：捕获安装事件
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredPrompt = e;
    showBtn();
  });

  // 已安装（独立窗口运行）就藏掉按钮
  const standalone = window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
  if (standalone) hideBtn();

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    hideBtn();
    if (window.__toast) window.__toast('已安装，可从桌面或开始菜单启动');
  });

  if (btn) {
    btn.addEventListener('click', async () => {
      if (!deferredPrompt) {
        // 没有可用的安装提示：给出浏览器手动的路径
        const msg = canSW
          ? '在浏览器菜单里选「安装应用 / 添加到主屏幕」'
          : '桌面版已安装，无需再安装';
        if (window.__toast) window.__toast(msg);
        return;
      }
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      console.log('[PWA] 安装选择:', choice.outcome);
      if (choice.outcome === 'accepted') hideBtn();
      deferredPrompt = null;
    });
  }

  /* ============ 3. Safari 上的引导 ============ */
  // iOS Safari 不支持 beforeinstallprompt，只能提示用户手动「添加到主屏幕」
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const isSafari = /^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent);
  if (isIOS && isSafari && !standalone && btn) {
    btn.style.display = '';
    btn.addEventListener('click', () => {
      if (window.__toast) window.__toast('点底部分享按钮 → 添加到主屏幕');
    }, { once: false });
  }
})();
