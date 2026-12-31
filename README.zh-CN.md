<p align="center">
  <img alt="BeaMD——Markdown 始终保持渲染，块结构始终清晰；开源、零运行时依赖、原生 ESM 的块级混合 Markdown 编辑器。" src=".github/assets/poster-hero.png" width="100%">
</p>

<p align="center">
  <img alt="电子表格级表格——拖动选中单元格区域、粘贴 TSV、增删行；仍存为纯 GFM。" src=".github/assets/poster-tables.png" width="32%">
  <img alt="行内公式——两态同一原子：在阅读流中直接渲染，点击即可就地编辑 TeX，源码光标与预览光标保持同步。" src=".github/assets/poster-math.png" width="32%">
  <img alt="可编辑代码围栏——就地编辑语言标记、删反引号自动降级、一键复制。" src=".github/assets/poster-code.png" width="32%">
</p>

<p align="center">
  <a href="./README.md"><b>English</b></a> ·
  <a href="#快速开始"><b>快速开始</b></a> ·
  <a href="#api">API</a> ·
  <a href="#架构">架构</a> ·
  <a href="#路线图">路线图</a> ·
  <a href="./CONTRIBUTING.md">参与贡献</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="BeaMD 使用 MIT 许可。" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="零运行时依赖" src="https://img.shields.io/badge/%E8%BF%90%E8%A1%8C%E6%97%B6%E4%BE%9D%E8%B5%96-0-15803d.svg">
  <img alt="原生 ESM，无构建步骤" src="https://img.shields.io/badge/ESM-%E5%8E%9F%E7%94%9F-f59e0b.svg">
  <a href="./CONTRIBUTING.md"><img alt="欢迎 PR" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg"></a>
</p>

**BeaMD** 是一个开源、零运行时依赖、原生 ESM 的 **块级混合 Markdown 编辑器**。写 Markdown 时内容始终以渲染态呈现：表格可以像电子表格一样操作，KaTeX 公式支持实时预览与源码/渲染双向光标同步；可以嵌入任何 Web 应用，不需要打包器、WASM 解析器或前端框架。

它面向「替代 Vditor IR」而设计，但抛弃了 DOM ↔ Markdown 整树往返：普通文本块使用 `contenteditable`，表格、块级公式、围栏代码与嵌入块则是拥有独立键盘模型的结构化容器。本库从 [BeaSense](#致谢) 中拆出，以 MIT 许可独立开源。

## 特性

BeaMD `0.2.0` 支持：

- 💯 **自由开源**：MIT 许可，无遥测，零运行时依赖。
- 🧱 **块级混合编辑**：段落、标题、列表、任务、引用等文本块使用 `contenteditable`，激活时行首 Markdown 标记可编辑；表格、公式、代码、Excalidraw、原始 HTML 是带稳定块 ID 的结构化容器。
- 📊 **电子表格级表格**：整行/整列选择、增删行列、对齐、转置、TSV 粘贴、单元格内换行、表内拖动选格，以及从正文拖入时整卡片参与选区。
- 🧮 **KaTeX 公式工作台**：块级 `$$…$$` 与行内 `$…$` 两态编辑；`$` / `$$` 围栏在编辑框内可删改并自动降级；模板 / 符号 / 矩阵生成器、`\` 命令补全、`\tag` / `\label` / `\eqref` 编号、复制 TeX 按钮；源码光标 ↔ 预览光标双向同步（包括首次点击多行公式预览直接按点击位置落点）。
- 💻 **可编辑围栏代码块 + highlight.js 联动**：直接编辑完整 ```` ```lang ```` 围栏并切换语言，实时重算高亮；删反引号自动降级为行内代码或普通文本；高度自适应、Tab 缩进、复制按钮。通过 `renderers.hljs` 注入 highlight.js，token 配色跟随宿主 `data-theme="dark"` 祖先节点。
- 🎯 **精细的光标与选区模型**：`Ctrl/⌘+A` 两段式全选（先当前块、再整篇）；独立容器左右边界光标、`Shift` 整块选中与两段式删除、`Shift+↑/↓` 跨块选区与连续高亮带、选中块展开 Markdown 标记、激活文本块内字符级拖选并可跨行跨块、按可视行 `↑/↓` 切行。
- ↩️ **全局撤销 / 重做**：连续输入约 500 ms 防抖合并为一步，结构性修改独立入栈；历史上限可配置；支持 `Ctrl/⌘+Z`、`Ctrl/⌘+Shift+Z`、`Ctrl+Y`。
- 📝 **往返保真**：解析 → 序列化对未修改内容逐字节一致；未触碰的块保留原始切片，脏块才确定性重建。
- 🎨 **渲染器注入与宿主主题**：KaTeX 与 highlight.js（以及未来的 Excalidraw / mermaid 渲染器）由宿主通过 `renderers` 注入；CSS 变量继承宿主令牌（`--surface`、`--txt`、`--brand` 等），并带独立演示回退色。
- 🧩 **零构建 ESM 分发**：直接以原生 ES 模块和单个 CSS 文件交付；无打包器、无 wasm、无运行时依赖。图标来自 Lucide（ISC/MIT，见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)）。

## 快速开始

> **说明：** `0.2.0` 是首个独立快照，目前尚未发布到 npm —— 可先本地引入包或复制 `src/`；正式发布后即可使用 `npm install beamd`。

宿主容器需要有高度，编辑器会铺满父容器：

```html
<link rel="stylesheet" href="./beamd/src/mdeditor.css">
<div id="app" style="height: 100vh"></div>

<!-- 可选：按你的方式引入 KaTeX 与 highlight.js，并通过 renderers.katex / renderers.hljs 注入 -->
<link rel="stylesheet" href="/vendor/katex/katex.min.css">
<script src="/vendor/katex/katex.min.js"></script>
<script src="/vendor/highlight/highlight.min.js"></script>

<script type="module">
  import { createEditor } from './beamd/src/index.js';

  const editor = createEditor(document.getElementById('app'), {
    value: '# BeaMD\n\n含行内公式 $a^2+b^2=c^2$ 的段落。\n\n```js\nconst a = 1;\n```',
    renderers: { katex: window.katex, hljs: window.hljs }, // 可选；不传时回退为可读源码
    onChange: ({ md, source }) => console.log(source, md),
    onHistory: ({ canUndo, canRedo }) => console.log(canUndo, canRedo),
  });

  console.log(editor.value());
  // editor.destroy();
</script>
```

如果已本地安装或通过 `npm link` 链接为包：

```js
import { createEditor } from 'beamd';
import 'beamd/style.css';
```

BeaMD 刻意**不打包** KaTeX 与 highlight.js —— 由宿主注入应用已有的版本；未提供渲染器时，公式与代码块都以可读的等宽源码回退显示。宿主在 `<html>`（或 `.mde`）上设置 `data-theme="dark"` 时，代码高亮配色会自动切换。

## API

### `createEditor(hostEl, options)`

| 选项 | 类型 | 说明 |
| --- | --- | --- |
| `value` | `string` | 初始 Markdown 文档 |
| `mode` | `'edit' \| 'read'` | 初始模式（默认 `'edit'`） |
| `placeholder` | `string` | 空文档占位文字 |
| `renderers` | `{ katex?, hljs? }` | 渲染器注入（`katex` 需提供 `renderToString`；`hljs` 为带 `highlight`/`getLanguage` 的 highlight.js v11 实例） |
| `historyLimit` | `number` | 历史快照上限（默认 `120`） |
| `onInput(md)` | `function` | 用户输入时触发 |
| `onChange({ md, source })` | `function` | 任意模型变更时触发；`source` 标识变更来源 |
| `onBlur(md)` | `function` | 编辑器失焦时触发 |
| `onMode(mode)` | `function` | `setMode()` 切换后触发 |
| `onOutline(blocks)` | `function` | 接收 `[{ id, type, level, md }]` 块摘要 |
| `onHistory({ canUndo, canRedo, size, position })` | `function` | 历史栈变化时触发 |
| `onReady(handle)` | `function` | 实例就绪后触发一次 |

### 编辑器句柄

| 方法 / 属性 | 说明 |
| --- | --- |
| `value()` / `getValue()` | 取当前 Markdown |
| `setValue(md)` | 重新加载文档，不触发 `onChange` |
| `setMode('edit' \| 'read')` | 同实例、同 DOM 树切换阅读/编辑态 |
| `mode` | 当前模式 getter |
| `bodyEl()` / `scrollEl()` / `root` | 内容根 / 滚动容器 / 外层 DOM |
| `scrollRatio()` / `setScrollRatio(r, smooth)` | 读取或恢复滚动位置 |
| `focus()` | 聚焦首个文本块 |
| `undo()` / `redo()` / `canUndo()` / `canRedo()` | 撤销 / 重做控制 |
| `command(name, payload)` | 插入或转换块：`undo`、`redo`、`insertParagraph`、`insertTable`、`insertMathBlock`、`insertCodeBlock`、`insertExcalidraw`、`insertHr`（均提供可选 `*AtEnd` 变体） |
| `destroy()` | 移除 DOM 与全局监听 |

### 编程接口（纯数据层）

入口同时导出纯数据层，无需浏览器即可解析、变换和序列化文档：

`parseDoc`、`reparseBlock`、`serializeDoc`、`serializeBlock`、`parseInline`、`serializeInline`、`updateBlock`、`setBlockType`、`insertBlock`、`removeBlock`、`moveBlock`、`splitTextBlock`、`mergeWithPrevious`、`updateTable`、`updateMathBlock`、`updateExcalidrawScene`、`replaceDocFromMarkdown`、`createHistory`、`tableOps.*`、`BLOCK_TYPE_LABELS`、`INPUT_RULES`、`SLASH_COMMANDS` 等。

## 架构

```text
src/
  index.js                 对外入口（core + DOM + editor）
  mdeditor.css             编辑器样式；宿主令牌可覆盖主题
  core/                    纯数据层：解析、序列化、事务、历史、表格操作、输入规则与斜杠命令
  dom/                     编辑器装配、行内 DOM 视图、浮层、图标、复制按钮
  blocks/                  文本块、代码块、公式工作台、表格/Excalidraw 外壳
  features/                表格编辑器、公式光标映射、公式编号、符号表、命令补全
```

- **`core/` 不触碰 DOM**：确定性纯函数，可在纯 Node 环境下测试。
- **`dom/` 负责交互**：事件委托、选区模型、历史调度、模式切换与渲染器注入。
- **`blocks/` 与 `features/` 是功能模块**：结构化编辑器维护自身状态，统一经事务提交修改。
- **无构建步骤**：所有文件都是可直接运行的 ESM；`package.json` 暴露 `.`、`./style.css`、`./core/*` 与 `./features/*`。

## 快捷键与编辑约定

- **文本块**：`Enter` 新建普通段落（不继承上一行样式）；`Ctrl/⌘+Enter` 保留标题 / 列表 / 任务 / 引用样式；`Shift+Enter` 块内软换行；`Backspace` 合并前块或降级空块；段尾 `Delete` 合并后一段落。
- **带样式块**：激活时 `## `、`- `、`1. `、`- [ ] `、`> ` 作为可编辑标记出现在行首 —— 直接修改标记即可切换类型、级别或完成态。
- **独立容器**（表格、公式、代码、Excalidraw、HTML、分割线）：点击容器旁边落边界光标；`Shift+←/→` 整块选中；退格第一次只选中，再按一次才删除；`Shift+↑/↓` 扩展跨块选区。
- **全选与跨块选区**：`Ctrl/⌘+A` 第一次选中当前块（文本块保持可编辑并保留标记），再按一次选中整篇；`Escape` 取消。跨块选中时文本块展开可编辑 Markdown 标记（如 `## 标题`、`- [x] 任务`），公式等容器整块高亮；复制 / 剪切输出 Markdown，粘贴、键入、IME 提交、`Enter` 与 `Backspace` 都会替换选区。
- **导航与结构**：`Home/End` 按可视行首尾移动（带标记块跳过行首标记），`Ctrl/⌘+Home/End` 跳到文首 / 文尾，配合 `Shift` 可跨块扩展并保留首尾块未选中的文本；`↑/↓` 在可视行与块间移动，`←/→` 在块边界互相穿越；`Ctrl/⌘+←/→` 按词移动；`Alt+↑/↓` 移动当前块；列表 / 任务块 `Tab` / `Shift+Tab` 缩进，代码块内按行缩进 / 反缩进，普通段落 `Tab` 插入两个空格。
- **块级公式**：点击预览打开工作台；点击源码或渲染公式都能把光标映射到另一侧；顶部与右下角 `$$` 围栏同步，删成单个 `$` 自动降级为行内公式并保持行内编辑态。
- **行内公式 / 行内代码**：阅读态渲染为原子节点；点击进入包含 `$` 或反引号的完整源码编辑框 —— 预览在左、源码输入在右，进入时不会全选内部代码。
- **撤销 / 重做**：`Ctrl/⌘+Z` 撤销，`Ctrl/⌘+Shift+Z` 或 `Ctrl+Y` 重做；连续输入约 500 ms 合并为一步，结构性修改独立成步。

## 开发

```bash
npm test              # 纯 Node 单元测试（零依赖）
npm run test:e2e      # 浏览器冒烟测试（Playwright Core + 本机 Chrome/Chromium）
npm run test:all      # 两者都跑
```

`test:e2e` 使用 `playwright-core`（devDependency）。若本机未安装 Chromium，可执行 `npx playwright install chromium`，或把 `CHROME_PATH` 指向本机 Chrome 可执行文件。独立库包的源码快照通过同步校验脚本与 BeaSense 开发源码（`BeaSense-app/src/mdeditor`）保持一致。

README 海报由 HTML/CSS 排版合成：`.github/assets/poster.html` 内含四块画板，执行 `npm run poster` 会先用无头浏览器挂载真实编辑器、只截取关键区域到 `.github/assets/poster-shots/`，再用无头 Chrome/Chromium 渲染 PNG 到 `.github/assets/`。

## 路线图

| 状态 | 里程碑 |
| --- | --- |
| ✅ | **M1** —— core 数据层 + 块级混合 DOM 编辑闭环 |
| ✅ | **M2** —— 结构化表格编辑器、表格内外选区拆分 |
| ✅ | **M3** —— 公式工作台、编号 / 引用、双向光标同步、行内两态编辑 |
| 🚧 | **M4** —— Excalidraw 真实画布挂载与 `features/excalidraw-adapter.js`（当前为场景摘要占位） |
| 🚧 | **M5** —— mermaid 预览（宿主注入 highlight.js 的代码语法高亮已完成） |
| 🚧 | **M6** —— `EditorSurface` 宿主适配、BeaSense 迁移与 Vditor 移除 |

## 参与贡献

- 先阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 了解架构约束与测试命令。
- 发现缺陷或缺少功能？独立仓库发布后在其 Issues 中反馈，或附上聚焦的测试用例直接提交补丁。
- 保持 `src/` 中没有顶层第三方 import 和构建语法；渲染器必须保持可注入。

## 许可

BeaMD 以 [MIT License](./LICENSE) 开源。随源码分发的第三方素材与可选外部依赖见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 致谢

- 为 **BeaSense** 打造并从其拆分而来（`BeaSense-app/src/mdeditor`）。
- 块手柄图标路径来自 **Lucide Icons**（ISC / MIT）。
- 公式渲染面向 **KaTeX** 设计（MIT，由宿主注入，不随库打包）。
- 交互理念受 Vditor IR「渲染态即编辑态」启发，但以真实文档模型与结构化容器重新设计。