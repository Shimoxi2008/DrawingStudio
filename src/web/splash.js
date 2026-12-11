/* 启动动画：加载时播放 assets/splash/startup-h264.mp4，播完淡出。

   设计要点：
     - 不阻塞应用初始化：动画浮在界面上层，主程序照常启动
     - 播放失败不闪退：play() 被拒（自动播放策略、解码器未就绪）时，
       不立刻关闭动画，而是等 loadedmetadata / canplay / 超时再决定
     - 只播一次：localStorage 记录，之后不再播
     - 随时可跳过：2.6 秒后显示提示，点击或按键立即结束
     - prefers-reduced-motion 时不播
*/
(function (root) {
  'use strict';

  const SPLASH_KEY = 'drawingStudio.splashSeen';
  const VIDEO_SRC = 'assets/splash/startup.mp4';
  const SKIP_AFTER_MS = 2600;
  const HARD_STOP_MS = 11000;
  const NO_META_MS = 4000;     // 4 秒拿不到元数据就放弃（文件缺失/解码不支持）

  /* 每次启动都播。设为 false 则改为「只播一次」（用 localStorage 记录）。 */
  const PLAY_EVERY_TIME = false;

  function shouldPlay() {
    if (PLAY_EVERY_TIME) {
      // 仍然尊重系统的「减少动态效果」设置
      if (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
      return true;
    }
    try {
      if (localStorage.getItem(SPLASH_KEY) === '1') return false;
    } catch (e) { /* 隐私模式，允许播一次 */ }
    if (root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    return true;
  }

  function createOverlay() {
    const el = document.createElement('div');
    el.id = 'splashOverlay';
    el.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:200',
      'background:#0d1512', 'display:flex', 'align-items:center', 'justify-content:center',
      'opacity:1', 'transition:opacity .42s ease', 'overflow:hidden'
    ].join(';');

    const video = document.createElement('video');
    video.id = 'splashVideo';
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 0;
    video.playsInline = true;
    video.preload = 'auto';
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.style.cssText = 'max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;display:block';
    el.appendChild(video);

    const hint = document.createElement('div');
    hint.id = 'splashHint';
    hint.textContent = '点击跳过';
    hint.style.cssText = [
      'position:absolute', 'right:22px', 'bottom:18px',
      'color:rgba(255,255,255,.55)', 'font-size:var(--fs-ctrl, 12px)', 'font-family:inherit',
      'letter-spacing:.4px', 'opacity:0', 'transition:opacity .3s ease',
      'pointer-events:none', 'user-select:none'
    ].join(';');
    el.appendChild(hint);

    document.body.appendChild(el);
    return { el: el, video: video, hint: hint };
  }

  function finish(ctx, reason) {
    if (!ctx || ctx.done) return;
    ctx.done = true;
    ['hardStop', 'metaTimeout', 'skipTimer'].forEach(function (k) {
      if (ctx[k]) { clearTimeout(ctx[k]); ctx[k] = null; }
    });
    try {
      if (ctx.video) {
        ctx.video.pause();
        ctx.video.removeAttribute('src');
        ctx.video.load();
      }
    } catch (e) {}
    try {
      ctx.el.style.opacity = '0';
      ctx.el.style.pointerEvents = 'none';
      setTimeout(function () {
        if (ctx.el && ctx.el.parentNode) ctx.el.parentNode.removeChild(ctx.el);
      }, 460);
    } catch (e) {}
    try { localStorage.setItem(SPLASH_KEY, '1'); } catch (e) {}
    if (typeof ctx.onDone === 'function') {
      try { ctx.onDone(reason); } catch (e) {}
    }
  }

  /* 尝试播放；失败不退出，只记录。真正的结束由事件驱动。 */
  function tryPlay(ctx) {
    if (!ctx || ctx.done) return;
    const p = ctx.video.play();
    if (p && typeof p.then === 'function') {
      p.then(function () { ctx.playing = true; }).catch(function (e) {
        ctx.playError = e && e.name ? e.name : 'play-failed';
        // NotSupportedError / AbortError 常见于解码器未就绪或自动播放策略，
        // 不当成致命错误：继续等 canplay / ended，超时再兜底。
      });
    }
  }

  function play(opts) {
    const o = opts || {};
    if (!shouldPlay()) { if (o.onDone) o.onDone('skipped-cached'); return null; }
    if (!document.body) { if (o.onDone) o.onDone('no-body'); return null; }

    const ctx = createOverlay();
    ctx.onDone = o.onDone;
    ctx.done = false;

    // 绝对兜底：无论发生什么，11 秒后一定结束
    ctx.hardStop = setTimeout(function () { finish(ctx, 'hard-timeout'); }, HARD_STOP_MS);

    // 拿不到元数据（文件缺失/解码不支持）→ 4 秒后放弃
    ctx.metaTimeout = setTimeout(function () {
      if (!ctx.metaLoaded) finish(ctx, 'no-metadata');
    }, NO_META_MS);

    ctx.video.addEventListener('loadedmetadata', function () {
      ctx.metaLoaded = true;
      clearTimeout(ctx.metaTimeout);
      ctx.metaTimeout = null;
      tryPlay(ctx);
    });

    ctx.video.addEventListener('canplay', function () { tryPlay(ctx); });
    ctx.video.addEventListener('ended', function () { finish(ctx, 'ended'); });
    ctx.video.addEventListener('error', function () {
      ctx.videoError = ctx.video.error ? ctx.video.error.code : -1;
      finish(ctx, 'media-error');
    });

    // 设置源并立即尝试（有些环境不需要等 metadata）
    ctx.video.src = VIDEO_SRC;
    ctx.video.load();
    tryPlay(ctx);

    // 跳过提示
    ctx.skipTimer = setTimeout(function () {
      if (ctx.done || !ctx.hint) return;
      ctx.hint.style.opacity = '1';
      ctx.hint.style.pointerEvents = 'auto';
    }, SKIP_AFTER_MS);

    const skip = function () { finish(ctx, 'user-skip'); };
    ctx.el.addEventListener('click', skip);
    ctx.el.addEventListener('pointerdown', skip);
    const onKey = function (e) {
      if (ctx.done) { root.removeEventListener('keydown', onKey); return; }
      if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') { skip(); root.removeEventListener('keydown', onKey); }
    };
    root.addEventListener('keydown', onKey);

    return ctx;
  }

  function reset() { try { localStorage.removeItem(SPLASH_KEY); } catch (e) {} }

  const api = { play: play, reset: reset, shouldPlay: shouldPlay, VIDEO_SRC: VIDEO_SRC };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Splash = api;
})(typeof window === 'object' ? window : globalThis);
