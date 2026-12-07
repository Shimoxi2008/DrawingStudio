/* ai.js — 图纸图片经千问 VL 读取标注，确认后填入参数表单 */
(function (root) {
  'use strict';

  const state = { result: null, busy: false, bound: false };
  const $ = id => document.getElementById(id);
  const text = (id, value) => { const el = $(id); if (el) el.textContent = value; };
  const show = (id, visible) => { const el = $(id); if (el) el.style.display = visible ? 'block' : 'none'; };
  const toast = message => {
    if (typeof root.__toast === 'function') root.__toast(message);
  };
  const escapeHtml = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function normalizeResult(raw) {
    const r = raw && raw.result ? raw.result : raw;
    if (!r || typeof r !== 'object') throw new Error('服务没有返回图纸识别结果');
    const dims = Array.isArray(r.dims) ? r.dims.map((d, index) => {
      const rawValue = d && d.value;
      const value = rawValue === null || rawValue === '' || rawValue === undefined ? NaN : Number(rawValue);
      let confidence = Number(d && d.confidence);
      if (!Number.isFinite(confidence)) confidence = 0;
      if (confidence > 1) confidence /= 100;
      confidence = Math.max(0, Math.min(1, confidence));
      return {
        text: String(d && d.text || ''),
        value: Number.isFinite(value) ? value : null,
        unit: String(d && d.unit || 'mm'),
        kind: String(d && d.kind || 'linear'),
        confidence,
        bbox: d && d.bbox,
        param: d && d.param ? String(d.param) : '',
        index
      };
    }) : [];
    const params = {};
    if (r.params && typeof r.params === 'object' && !Array.isArray(r.params)) {
      Object.keys(r.params).forEach(key => {
        const rawValue = r.params[key];
        const value = rawValue === null || rawValue === '' || rawValue === undefined ? NaN : Number(rawValue);
        if (Number.isFinite(value)) params[key] = value;
      });
    }
    return {
      views: Array.isArray(r.views) ? r.views : [],
      dims,
      suggestedTemplate: typeof r.suggestedTemplate === 'string' ? r.suggestedTemplate : '',
      params
    };
  }

  function errorMessage(result) {
    const code = result && result.error || 'unknown';
    const messages = {
      'no-key': '尚未设置 DashScope Key，请先点「设置密钥」保存后再识别',
      'encryption-unavailable': '系统无法加密保存 Key，请检查 Windows 登录状态后重试',
      'invalid-key': 'Key 为空或格式不正确，请重新设置',
      'invalid-image': '图片格式不支持，请选择 PNG、JPG 或 WebP 图纸',
      'image-too-large': '图片超过 10 MB，请压缩后再试',
      timeout: '识别超时，请检查网络后重试',
      network: '无法连接 DashScope，请检查网络或代理设置',
      'bad-response': '识别结果不是有效 JSON，请换一张更清晰的图纸重试'
    };
    if (messages[code]) return messages[code];
    if (code === 'http-401' || code === 'http-403') return 'DashScope Key 无效或没有权限，请重新设置';
    if (code === 'http-429') return 'DashScope 请求过于频繁或余额不足，请稍后重试';
    return '识别失败：' + String(result && result.message || code);
  }

  function openKeyDialog() {
    const dialog = $('aiKeyDialog');
    if (dialog) dialog.style.display = 'flex';
    const input = $('aiKeyInput');
    if (input) { input.value = ''; setTimeout(() => input.focus(), 0); }
    text('aiKeyStatus', root.desktop && root.desktop.hasAiKey ? '正在检查密钥状态…' : '浏览器预览没有密钥存储，请在桌面应用中使用');
    if (root.desktop && root.desktop.hasAiKey) {
      root.desktop.hasAiKey().then(has => {
        text('aiKeyStatus', has ? '已保存 Key；输入新 Key 可替换。' : '尚未保存 Key。');
      }).catch(() => text('aiKeyStatus', '无法读取密钥状态，仍可输入并保存。'));
    }
  }

  async function saveKey() {
    const input = $('aiKeyInput');
    const save = $('aiKeySave');
    const key = input ? input.value.trim() : '';
    if (!key) { text('aiKeyStatus', '请输入 DashScope API Key。'); return; }
    if (!root.desktop || !root.desktop.setAiKey) {
      text('aiKeyStatus', '当前是浏览器预览，请在桌面应用中保存 Key。');
      return;
    }
    save.disabled = true;
    text('aiKeyStatus', '正在加密保存…');
    try {
      const result = await root.desktop.setAiKey(key);
      if (!result || !result.ok) {
        text('aiKeyStatus', errorMessage(result));
        return;
      }
      input.value = '';
      text('aiKeyStatus', 'Key 已加密保存在本机，可用于图纸识别。');
      setTimeout(() => show('aiKeyDialog', false), 500);
      toast('DashScope Key 已保存');
    } catch (e) {
      text('aiKeyStatus', '保存失败：' + e.message);
    } finally {
      save.disabled = false;
    }
  }

  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.readAsDataURL(file);
    });
  }

  function renderResult(result) {
    const host = $('aiResult');
    if (!host) return;
    const dims = result.dims;
    const params = Object.keys(result.params);
    let html = '';
    if (result.suggestedTemplate) {
      const template = root.DrawingParams && root.DrawingParams.TEMPLATES[result.suggestedTemplate];
      html += '<div style="margin-bottom:6px">建议模板：<strong>'
        + escapeHtml(template ? template.name : result.suggestedTemplate) + '</strong></div>';
    }
    if (!dims.length) html += '<div class="hint">没有读到明确标注；请换清晰图片，或继续手工填参。</div>';
    html += dims.map(d => {
      const low = d.confidence < 0.75;
      const pct = Math.round(d.confidence * 100);
      return '<div style="display:flex;gap:6px;align-items:center;padding:4px 0;border-bottom:1px solid var(--line-2)">'
        + '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis" title="' + escapeHtml(d.kind) + '">'
        + escapeHtml(d.text || (d.value == null ? '未读值' : d.value + ' ' + d.unit)) + '</span>'
        + '<span style="white-space:nowrap;color:' + (low ? '#b4523a' : 'var(--ink-3)') + '">'
        + pct + '%' + (low ? ' · 需确认' : '') + '</span></div>';
    }).join('');
    if (params.length) {
      html += '<div class="hint" style="margin-top:6px">可填入 ' + params.length + ' 项：'
        + params.map(k => {
          const spec = root.DrawingParams && root.DrawingParams.SPECS[k];
          return escapeHtml((spec ? spec.label : k) + ' = ' + result.params[k] + ' mm');
        }).join('；') + '</div>';
    }
    host.innerHTML = html;
    const apply = $('aiApply');
    if (apply) apply.disabled = !params.length;
  }

  async function recognize(file) {
    if (!file || state.busy) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      show('aiPanel', true);
      text('aiStatus', errorMessage({ error: 'invalid-image' }));
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      show('aiPanel', true);
      text('aiStatus', errorMessage({ error: 'image-too-large' }));
      return;
    }
    if (!root.desktop || !root.desktop.readDrawing) {
      text('aiStatus', '浏览器预览没有桌面识别桥接，请在 Electron 应用中设置 Key 并识别。');
      show('aiPanel', true);
      return;
    }
    state.busy = true;
    state.result = null;
    show('aiPanel', true);
    const button = $('dpAiRead');
    if (button) { button.disabled = true; button.textContent = '识别中…'; }
    if ($('aiApply')) $('aiApply').disabled = true;
    if ($('aiResult')) $('aiResult').innerHTML = '';
    text('aiStatus', '正在上传所选图纸并由 qwen-vl-max 读取标注，请勿重复点击…');
    try {
      const imageBase64 = await readFile(file);
      const response = await root.desktop.readDrawing({ imageBase64 });
      if (!response || !response.ok) {
        text('aiStatus', errorMessage(response));
        if (response && (response.error === 'no-key' || response.error === 'invalid-key')) openKeyDialog();
        return;
      }
      state.result = normalizeResult(response.result);
      renderResult(state.result);
      text('aiStatus', '识别完成：' + state.result.dims.length + ' 条标注。请核对数值与低置信项，再填入参数。');
    } catch (e) {
      text('aiStatus', '识别失败：' + e.message);
    } finally {
      state.busy = false;
      if (button) { button.disabled = false; button.textContent = '识别图纸'; }
    }
  }

  function applyResult() {
    if (!state.result) return;
    const hook = root.__dsApplyDrawingRecognition;
    if (typeof hook !== 'function') {
      toast('参数表单尚未就绪，请稍后重试');
      return;
    }
    const result = hook(state.result);
    if (result && result.ok) {
      text('aiStatus', result.message);
      toast(result.message);
    } else {
      text('aiStatus', result && result.message || '没有可填入当前模板的参数');
    }
  }

  function bind() {
    if (state.bound || !$('dpAiRead')) return;
    state.bound = true;
    $('dpAiRead').onclick = () => $('dpAiFile').click();
    $('dpAiFile').onchange = event => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) recognize(file);
    };
    $('dpAiKey').onclick = openKeyDialog;
    $('aiKeyClose').onclick = () => show('aiKeyDialog', false);
    $('aiKeySave').onclick = saveKey;
    $('aiKeyInput').addEventListener('keydown', event => { if (event.key === 'Enter') saveKey(); });
    $('aiApply').onclick = applyResult;
    $('aiClose').onclick = () => show('aiPanel', false);
    show('aiKeyDialog', false);
    show('aiPanel', false);
  }

  root.DrawingAI = {
    normalizeResult,
    errorMessage,
    recognize,
    applyResult,
    current: () => state.result,
    bind
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})(window);
