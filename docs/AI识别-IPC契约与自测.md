# DrawingStudio 图纸识别：IPC 契约与自测

日期：2026-12-07

## 改动文件

- `drawingstudio-review/app/main.js`：DashScope 调用、safeStorage 密钥存取、`ai:*` IPC。
- `drawingstudio-review/app/preload.js`：暴露三个窄接口，不提供 Key 读取能力。
- `drawingstudio-review/app/web/ai.js`：新增；选图、识别状态、结果列表、密钥弹层逻辑。
- `drawingstudio-review/app/web/index.html`：新增「识别图纸」「设置密钥」、结果区、密钥弹层，并在 `app.js` 后引入 `ai.js`。
- `drawingstudio-review/app/web/app.js`：新增 `window.__dsApplyDrawingRecognition(result)` 填入钩子，复用 `DrawingParams` 模板、范围校验、表单渲染与预览。

未改：`drawing-params.js`、`dxf.js`、`theme.js`、`icons.js`、`tutorial.js`，未打包应用。

## IPC 契约

### `desktop.readDrawing(payload)`

- preload → `ipcRenderer.invoke('ai:readDrawing', payload)`。
- 输入：`{ imageBase64: string, mimeType?: string }`。
- `imageBase64` 推荐传完整 data URL：`data:image/png|jpeg|webp;base64,...`；也接受纯 base64，此时用 `mimeType` 指定格式，默认 `image/png`。
- 图片上限 10 MB；请求超时 90 秒。
- 成功：

```js
{
  ok: true,
  result: {
    views: [],
    dims: [
      { text, value, unit, kind, confidence, bbox?, param? }
    ],
    suggestedTemplate: 'bracket' | 'flange' | 'shaft' | 'rectFlange' | '',
    params: { baseDia: 88, baseThk: 14 }
  }
}
```

- 失败：`{ ok:false, error:string, message?:string }`。
- 常见 `error`：`no-key`、`invalid-key`、`encryption-unavailable`、`invalid-image`、`image-too-large`、`http-401`、`http-403`、`http-429`、`timeout`、`network`、`bad-response`。
- 无 Key 时不发网络请求。
- 实际请求：`POST https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions`，`model: 'qwen-vl-max'`，`response_format: { type:'json_object' }`。

### `desktop.setAiKey(key)`

- preload → `ipcRenderer.invoke('ai:setKey', { key })`。
- 返回 `{ ok:true }` 或 `{ ok:false, error, message? }`。
- 主进程用 `safeStorage.encryptString` 加密，写入 `app.getPath('userData')/ai-key.bin`。
- 系统加密不可用时拒绝保存，不退化为明文。
- 页面保存成功后清空 password 输入框；Key 不回显、不写日志。

### `desktop.hasAiKey()`

- preload → `ipcRenderer.invoke('ai:hasKey')`。
- 返回 `Promise<boolean>`，只表示本机是否存在非空密文文件，不返回 Key 本身。

## 识别与填入行为

1. 用户在「从图纸参数建模」点「识别图纸」，选择 PNG/JPG/WebP。
2. `ai.js` 显示上传与识别状态；结果列出原始标注和 0–100% 置信度，低于 75% 标为「需确认」。
3. 用户点「填入参数」后才调用 app.js 钩子；识别本身不改表单。
4. 建议模板有效时切换模板，否则保留当前模板；只接受该模板拥有且在 `DrawingParams.SPECS` 范围内的数值。
5. 部分填入不会重置当前模板的其他人工输入；切换模板才使用该模板默认值。
6. 填入后刷新表单和预览，仍由用户核对并点「生成模型」。原人工填参、智能标注和图纸点选路径保留。

## 自测结果

### 语法

以下全部通过 `node --check`：

- `main.js`
- `preload.js`
- `web/ai.js`
- `web/app.js`

### 主进程模拟 IPC（Node + 模拟 Electron）

通过：

- 无 Key 返回 `no-key`，fetch 调用次数为 0。
- 系统加密不可用时返回 `encryption-unavailable`，不保存明文。
- 模拟加密保存后密文不含测试明文，`hasKey()` 为 `true`。
- 模拟 DashScope 成功响应：请求模型为 `qwen-vl-max`，启用 JSON object，结构化 `dims` 与 `params.baseDia=80` 正确返回。
- 测试仅使用临时目录和假 Key，结束后清理。

### 浏览器真实页面（本地 HTTP + Chromium）

加载真实 `index.html/app.js/drawing-params.js/ai.js`，仅将 `window.desktop` 替换为模拟桥。通过：

1. 无 Key 中文提示并自动打开密钥设置层。
2. 不支持的 GIF 在读取前拦截，不调用识别桥。
3. `null` / 空字符串尺寸和参数不会误变为 0。
4. 结果显示 `96%`，低置信 `62% · 需确认`。
5. 模拟结果将模板从支架切到法兰盘。
6. 「填入参数」实际写入 `baseDia=80`、`baseThk=12`、`boreDia=30`，预览同步为 `法兰 ø80×12`。
7. 后续只识别 `baseDia=90` 时，人工改过的 `baseThk=18` 保留。
8. 越界 `baseDia=0` 被拒绝，不覆盖现有值。
9. 重复 `DrawingAI.bind()` 不重复绑定。
10. 密钥弹层用假值验证：假值只传给 `setAiKey`，随后清空密码框并关闭弹层。
11. 截图走查：参数区、识别按钮、置信度列表与低置信提示可见，无明显布局挤压。

## 尚未验证

- 未使用真实 DashScope Key 调用云端；真实模型识别准确率、余额/限流与网络代理表现未验证。
- 未在 Electron 壳内实测 Windows `safeStorage` 加解密；该部分做了代码走查和模拟 IPC 测试。
- 未打包；`service-worker.js` 按分工未改，后续总包发布时应随资源更新缓存版本。

## 用户只需做的一步

打开桌面应用，在右侧「从图纸参数建模」→「设置密钥」中粘贴自己的 DashScope API Key，点「加密保存」。之后选图纸图片，点「识别图纸」，核对置信度与参数后点「填入参数」。
