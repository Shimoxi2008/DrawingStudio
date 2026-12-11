# ui-polish.css 逐条说明

> **历史文档。** 这份写的是某一轮 `ui-polish.css` 的逐条改动（当时的栏位叫「右栏」，内边距还是 16px）。
> 当前的设计规范以根目录 [`DESIGN.md`](../DESIGN.md) 为准；界面演进过程见 [`CHANGELOG.md`](../CHANGELOG.md)。


交付：`D:\OpenMausBot\workspaces\director\drawingstudio-review\app\web\ui-polish.css`（新建，6487 B，99 行，无 BOM，LF，19 条规则）
未改动：index.html、theme.js、app.js。

## 核对基准（我读到的版本）

| 文件 | 大小 | 修改时间 | SHA256 前 12 位 |
|---|---|---|---|
| index.html | 55936 | 2026-12-07 19:28:54 | C14A1095EC77 |
| theme.js | 13867 | 2026-12-07 15:00:22 | A5993C765E8D |
| app.js | 329593 | 2026-12-07 19:28:43 | CFA76ACEFA5B |

工作期间 index.html / app.js 被改过一次（19:28），上面的行号和结论以这一版为准。写完后复核：三个文件哈希未再变化，我只新增了 ui-polish.css。

## 为什么需要“权重设计”

theme.js 在运行时把暗色 CSS 注入到 `<head>` 末尾（`injectCss()`），位置在 `ui-polish.css` 之后。同权重下它会盖住补丁，所以：

- `#sheetHost`：theme.js 里是 `html[data-theme="dark"] #sheetHost`，我用 `html[data-theme="dark"] body #sheetHost`（多一级元素）取胜，不靠顺序、不用 !important。
- `.obj:hover`、`.hint`、`.row .u` 等：theme.js 没有同选择器，且补丁在 `<style>` 之后，后写者胜。
- 其余撞车的都用 `:not(.on)` / 属性选择器提高了权重。

## 逐条对照

### 6-1 深色下图纸预览的桌面

| 规则 | 影响界面 | 说明 |
|---|---|---|
| `html[data-theme="dark"] body #sheetHost{background:#121614}` | 三视图 → 图纸预览（`#sheetHost` 在 `.viewsWrap` 里，由 app.js 2946 行生成） | 原来 theme.js 给的是 `#DFE3DF`，深色下仍是浅灰桌面。纸面本身是 `drawing-sheet.js` 里的 `<rect fill="white">`，不受影响 |
| `… body #sheetHost svg{box-shadow:0 8px 24px rgba(0,0,0,.45)}` | 同上 | 白纸浮在深底上需要更强的投影；原规则是 `var(--sh-2)` |

冲突：无。`#sheetHost` 覆盖整个 `.viewsWrap`，所以预览打开时 `.viewsWrap` 自己的浅色底看不到。

### 6-2 对象列表悬停

| 规则 | 影响界面 |
|---|---|
| `.obj:not(.on):hover{border-color:#A9B6AE}` | 右栏「物体」列表，浅色 |
| `html[data-theme="dark"] .obj:not(.on):hover{border-color:#4A574F;background:#262E29}` | 同上，深色 |

与清单文字的差异：加了 `:not(.on)`。原因：`.obj.on`（选中态，绿框绿底）在 theme.js 里权重是 `[attr]+.obj+.on`，若悬停规则也命中选中行，深色下会把选中的绿底压成 `#262E29`，看不出哪一行被选中。`.obj:not(.on):hover` 权重更高（多一个伪类），语义也正是「只给未选中的行悬停反馈」。

### 6-3 段标题悬停

`.sec h4:hover{color:var(--ink)}` —— 右栏每个分区标题（可折叠）。`--ink` 在两套主题下分别是 `#1E2621` / `#E7EBE8`，一条规则覆盖两边；`::after` 的 ▾ 箭头仍用 `--ink-3`，保持次级。

### 6-4 仍会露白的硬编码（两处，都是 JS 内联样式）

**a) 右键菜单 `#objContextMenu`**（app.js 6658-6671 建单例，6690/6696/6699 写表头与分隔线）

问题：容器内联 `background:#fff`，菜单项文字内联 `color:var(--ink)`。深色下 = 白底 + `#E7EBE8` 浅字，基本读不出来；悬停时 app.js 还会把内联背景改成 `#f2f5f2`。

| 规则 | 作用 |
|---|---|
| `background:var(--panel)!important;border-color:var(--line-2)!important;box-shadow:…` | 菜单跟随面板色 |
| `.ctx-item:hover{background:rgba(111,191,149,.16)!important}` | 压住 JS 的浅色悬停块；鼠标移开后 JS 写回 `transparent`，规则自动失效，不会常亮 |
| `.ctx-item[style*="b4523a"]{color:var(--orange)!important}` | 删除/清空两项的 `#b4523a` 在暗底上偏糊，换成主题橙 |
| `> div[style*="eef1ee"]{border-bottom-color:var(--line)!important}` | 表头那条 `#eef1ee` 亮线 |
| `> div[style*="height:1px"]{background:var(--line)!important}` | 分组分隔线 |

**b) 特征树行 `.ftRow`**（app.js 4473 行按状态内联 `#fff` / `#f6f7f5` / `#fdeeeb`）

| 规则 | 作用 |
|---|---|
| `.ftRow{background:var(--chip)!important}` | 正常行：`#232925`，浅字可读；描边仍用 app.js 内联的 `var(--line-2)`（深色下本来就对） |
| `.ftRow[style*="f6f7f5"]{background:var(--panel)!important}` | 停用行：再暗一层，配原有的 0.45 透明 + 删除线 |
| `.ftRow[style*="fdeeeb"]{background:var(--orange-soft)!important;border-color:#5A3A2C!important}` | 出错行：暗橙底。深色 token 里没有对应的浅粉/描边色，所以描边写死 |

副作用（需知情）：出错行不再是浅粉底，改成暗橙底；`ERR` 徽标与行下方错误文字仍是红字，信息不丢。属性选择器依赖 app.js 里那三个色值字符串，若以后改色，这几条会静默失效（影响仅限该状态仍是白/浅底），不会报错。

### 7 间距与可读性

| 规则 | 影响 | 说明 |
|---|---|---|
| `.hint{font-size:11.5px}` | 画布上方说明、`#sketchHint`、`#cutPlaneHint`、`#ftHint`、`#solverStatus` 等 | 带内联 `font-size` 的 `.hint`（工具栏 12px、`#aiStatus`/`#dgpNearHint` 10.5px、识别说明 10px）不受影响 |
| `.row .u{font-size:11.5px}` | 右栏 X/Y/Z、长 X/宽 Z/高 Y 单位 | 由 11 → 11.5，与标签字号一致；`min-width:18px` 不变 |
| `.row label{white-space:nowrap}` | 右栏所有 `.row`、`#tbPopover .row`、图纸参数表单 | 见下面“已知取舍” |
| `#dpDesc{font-size:11px!important}` | 右栏「照图纸建」说明行 | index.html 695 行内联 `font-size:10.5px`，不改源文件只能 !important |

已知取舍：图纸参数里最长的标签「支耳中心距」实测内容宽 58px，超过 52px 的标签盒，原来折成两行，现在不折、溢出 6px 到 8px 的列间距里 —— 不压住输入框，但确实更贴。若想让 5 字标签完全落格，需要把 `.row label` 加到 62px 左右（会再吃掉输入框 10px）或只对 `#dpForm` 放宽，属于布局决定，没替你做。

### 10 右栏快捷条

| 规则 | 作用 |
|---|---|
| `html[data-theme="dark"] #quickStart{box-shadow:0 1px 0 var(--line-2)!important}` | 内联 `box-shadow:0 1px 0 var(--line)`，深色下 `#2E3631` 压在 `#1C211E` 上几乎看不见；换 `--line-2` |
| `#quickStart .btn{height:26px;line-height:24px}` | 与 `.btn` 一致（当前本就一致；显式写死，防以后 `.btn` 改高度时掉队） |

背景没动：`#quickStart` 内联就是 `background:var(--panel)`，深色下与 `--panel` 面板同色，本来就一致。

## !important 清单（共 13 条声明，4 个地方，全部因为原值写在内联 style 里）

1. `#objContextMenu`：容器 3 条（背景/边框/阴影）+ 悬停 1 条 + 危险项 1 条 + 亮线 2 条 = 7 条 —— app.js 内联
2. `.ftRow`：基础 1 条 + 停用 1 条 + 出错 2 条 = 4 条 —— app.js 内联
3. `#dpDesc` 1 条 —— index.html 内联
4. `#quickStart` 分隔线 1 条 —— index.html 内联

除这 13 条外没有任何 !important；没有 `!important` 用在布局或结构性属性上（只有 `#dpDesc` 那一条是字号）。

## 实测（本地复现页，不是应用窗口）

为了验证加载顺序和权重，在 `D:\OpenMausBot\workspaces\director\ui-check\` 建了一个临时复现页：原样复制 index.html 的 `<style>` 块 → 接 `ui-polish.css` → 最后加载 `theme.js`（就是接入后的真实顺序），再放上右栏、右键菜单、特征树行的真实内联写法。截图 `ui-check\dark-check.png`。该目录不属于交付物，可整目录删除。

Chromium 里读到的计算值：

| 检查项 | 深色实测 | 浅色实测 |
|---|---|---|
| `#sheetHost` 背景 | `rgb(18,22,20)` = #121614 ✓（theme.js 的 #DFE3DF 没抢到） | `rgb(232,235,232)` 原值 ✓ |
| 纸面投影 | `0 8px 24px rgba(0,0,0,.45)` ✓ | 原 `var(--sh-2)` ✓ |
| 右键菜单 | 底 `#1C211E`、边 `#3A453F`、危险项 `#E2835E`、分隔线 `#2E3631` ✓ | 全为原值 #fff / #d5dcd3 / #b4523a ✓ |
| 菜单悬停 | `rgba(111,191,149,.16)`；故意内联写入 `#f2f5f2` 后仍是绿调，!important 确实压得住 ✓ | — |
| 特征树三行 | `#232925` / `#1C211E` / `#3A2620` ✓ | 原三色不变 ✓ |
| 物体悬停 | 边 `#4A574F`、底 `#262E29`；选中行仍是 `rgba(111,191,149,.12)` ✓ | 边 `#A9B6AE`；选中行仍 `#8fb69e` ✓ |
| 分区标题悬停 | `#E7EBE8` ✓ | `#1E2621`（同一 token）✓ |
| `.hint` / `.u` | 11.5px ✓ | 11.5px ✓ |
| `#dpDesc` | 11px ✓（内联 10.5 被压住） | 11px ✓ |
| 快捷条按钮 | 26px / 行高 24px ✓ | 同 |

顺带证实了上面那条观察：三个按钮 125 + 125 + 46 + 两处 6px 间距 = 308，正好铺满面板，所以「上手」贴着右边缘 —— 因为 `#quickStart` 内联 `padding:8px 0`。

## 风险自评

- **低**：整份文件是纯覆盖，删除即回退；没有 JS、没有 `display`/`position`/尺寸改动、没有 `@import`。
- **中**：`.row label{white-space:nowrap}` 的溢出（实测「支耳中心距」内容宽 58px、标签盒 52px，多出 6px 落进 8px 列间距，不压输入框），以及 `.u` 字号 +0.5px 使每行输入框合计再窄约 3px（308px 面板里仍能显示 6 位数字）。
- **中**：三条 `.ftRow[style*="…"]` 与两条 `#objContextMenu > div[style*="…"]` 依赖 JS 里的色值字符串；属于“失效即退化”，不会误伤其它元素。
- **未验证**：没有在真实的 Electron 窗口里跑（`app/web` 正在被改）。复现页复刻了 DOM、内联样式和脚本顺序，但真实页面里的动态渲染（特征树行、菜单重建）只按源码写法模拟。

## 建议的接入后自检（30 秒）

1. 深色：图纸预览 —— 桌面应是 `#121614`，白纸投影明显。
2. 深色：右键物体 —— 菜单深底浅字，悬停绿调；删除/清空呈橙色。
3. 深色：特征树有 2 个以上特征 —— 行是深灰，不再是白块。
4. 浅色 + 深色：鼠标扫过物体列表与分区标题 —— 有反馈但不刺眼。
5. 右栏拖到最窄（约 240px）：图纸参数的标签不折行。
6. 右栏顶部快捷条：深色下滚动时底部有一条可见的 1px 分隔线。

## 一并留给总监的两个观察（没改）

- `#quickStart` 内联 `padding:8px 0`，所以按钮贴到面板左右边，而下面各 `.sec` 是 `padding:13px 15px`。想让它缩进对齐，得改内联样式（或加一条 `padding:8px 15px!important`）；属于布局，等你定。
- `#quickStart` 的 `margin:-2px 0 6px` 让首行内容和面板顶边只差 2px，滚动时第一条分区标题会紧贴这条快捷条。
