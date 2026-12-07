/* preload.js — 渲染进程与主进程之间唯一的桥
   只暴露必要的只读信息，不开放任何 Node 能力。
*/
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  },
  // PDF 出图：渲染进程把图纸 SVG + 图幅毫米交给主进程打印落盘
  exportPdf: (payload) => ipcRenderer.invoke('sheet:pdf', payload),
  // 通用导出落盘：写入系统「下载」目录，避免 app:// 下 blob 下载变成新标签
  saveFile: (payload) => ipcRenderer.invoke('file:save', payload),
  // 导出结果卡：在文件管理器里打开所在文件夹
  openFolder: (dir) => ipcRenderer.invoke('shell:openFolder', dir),
  // 图纸识别：Key 只写入主进程，不向渲染进程提供读取接口
  readDrawing: (payload) => ipcRenderer.invoke('ai:readDrawing', payload),
  setAiKey: (key) => ipcRenderer.invoke('ai:setKey', { key }),
  hasAiKey: () => ipcRenderer.invoke('ai:hasKey')
});
