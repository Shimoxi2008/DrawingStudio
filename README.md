# 工程制图建模台 DrawingStudio

一个跑在 Windows 桌面上的轻量 CAD 工具：**参数化建模 → 自动三视图 → 出图（DXF / PDF / SVG）**，针对“做零件、出工程图、顺手拍短视频”这一条工作流设计。

- 技术栈：Electron + three.js + manifold-3d（WASM 布尔内核），纯前端几何，无服务端依赖
- 单位全程 **mm**，坐标 **Y 向上**，尺寸说法固定为 **长 X / 宽 Z / 高 Y**
- 界面语言：简体中文

![新界面预览](screenshots/制图台新界面预览.png)

深色模式：

![深色模式](screenshots/制图台深色模式.png)

## 功能

| 模块 | 能力 |
|---|---|
| 建模 | 13 种形体（长方体、圆柱、圆台、圆锥、球、圆管、楔块、棱锥、六棱柱、多边形柱、旋转体、扫掠体、放样体）；布尔并/差/交；导入 STL / OBJ（可选 Y 向上 / Z 向上） |
| 工程特征 | 孔、沉孔（含顶面沉孔）、沉头孔、键槽、台阶、倒角、圆角、加强筋、锥台；参数化特征树，可镜像、剖切、重算后续节点 |
| 剖切 | 剖切平面 X/Y/Z + 位置滑块 + 保留正/负侧 + 45° 剖面线；半剖、局部剖、切块 |
| 三视图 | 自动投影三视图，标准尺寸样式（实心箭头、尺寸线、数字居中、回转体自动 ø），孔引线、整圆识别；A—A 剖切符号 |
| 图纸 | 整张 A4 图纸预览（图框 + 三视图 + 尺寸 + 标题栏），标题栏 8 格就地编辑，比例下拉 |
| 导出 | DXF（AutoCAD 2007，mm，1:1 A4）、PDF（真 1:1，字号 3.5mm）、SVG 整图、STL / OBJ |
| 抖音素材 | 36 帧 1080×1920 转台 ZIP、2160×3840 透明底等轴测 PNG、带三维预览的自动标注卡 |
| 识图 | 千问 VL 图纸识别（百炼 DashScope Key，Windows safeStorage 加密存储）→ 落到参数模板；也支持粘贴标注文字、在图纸上点选 |
| 项目文件 | `.drawing` v3：每个物体存一份网格（0.001mm 精度），导入件 / 布尔结果 / 剖切件保存后不丢；v2 自动迁移 |
| 其他 | 撤销/重做（含特征树）、自动恢复、明暗主题、命令面板 Ctrl+K、3 分钟上手教程、空状态引导卡 |

## 运行

源码即完整应用（`src/` 就是 Electron 的 `app/` 目录）。

```bash
cd src
npm install --save-dev electron
npx electron .
```

打包成安装版时，把 `src/` 整个作为 `resources/app` 或打成 `app.asar` 放进安装目录即可（本项目开发机上的安装位置为 `%LOCALAPPDATA%\Programs\DrawingStudio`）。

内置厂商库（`src/web/vendor/`）：three.js r-latest、manifold-3d bundle，均随仓库提供，无需联网安装。

## 目录

```
src/            Electron 主进程（main.js / preload.js）+ 前端（web/）
  web/app.js        应用主体：场景、选择、布尔、特征树、项目读写
  web/solid.js      几何内核封装（manifold-3d）
  web/dim-engine.js 尺寸标注引擎
  web/drawing-sheet.js  A4 图纸排版与标题栏
  web/dxf.js        DXF 导出（ARC / CIRCLE / DIMENSION / 图层）
  web/dxf-import.js DXF 导入
  web/douyin-export.js  抖音素材导出
  web/ai.js         千问 VL 识图
  web/feature-tree.js / sketch-ops.js / parametric.js  特征与参数化草图
docs/           使用说明、改进方案、UI 打磨说明、AI 识别 IPC 契约
test/           浏览器直接打开的回归测试页
patches/        合并队友补丁的整合脚本
screenshots/    界面与出图截图
```

## 版本

当前为 **v31**（应用版本号仍标 1.1.0，`vNN` 是构建序号）。改动明细见 [CHANGELOG.md](CHANGELOG.md)。

## 已知限制

- 三视图 HLR 仍在主线程计算，复杂模型出图会卡一下（计划移入 Worker）
- 抖音导出为一次性内存生成，大模型占内存（计划改流式落盘）
- 千问识图需要百炼账户有余额，欠费时只有报错提示
- 桌面窗口用自身关闭按钮关闭时进程可能不退出，需要结束进程后重开才会用上新版本

## 许可

MIT，见 [LICENSE](LICENSE)。内置的 three.js 与 manifold-3d 遵循各自许可证。

欢迎提 Issue 或 PR：说清现象、复现步骤和期望结果即可。
