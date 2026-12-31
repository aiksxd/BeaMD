<p align="center">
  <img alt="BeaMD — Markdown that stays rendered. Blocks that stay structured. A zero-dependency, native ESM block editor for the web." src=".github/assets/poster-hero.png" width="100%">
</p>

<p align="center">
  <img alt="Structured tables — drag a cell range, paste TSV, add rows; stored as plain GFM." src=".github/assets/poster-tables.png" width="32%">
  <img alt="Inline math — two states, one atom: rendered in the reading flow; click to edit the TeX in place with source and preview carets staying in sync." src=".github/assets/poster-math.png" width="32%">
  <img alt="Editable code fences — edit the language token in place, fold backticks to downgrade, copy in one click." src=".github/assets/poster-code.png" width="32%">
</p>

<p align="center">
  <a href="./README.zh-CN.md"><b>简体中文</b></a> ·
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="#api">API</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#roadmap">Roadmap</a> ·
  <a href="./CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="BeaMD is released under the MIT license." src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime%20dependencies-0-15803d.svg">
  <img alt="Native ESM, no build step" src="https://img.shields.io/badge/ESM-native-f59e0b.svg">
  <a href="./CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg"></a>
</p>

**BeaMD** is an open-source, zero-dependency, native-ESM Markdown editor built on a **block-based hybrid editing model**. Markdown stays rendered as you type: edit tables like a spreadsheet, work on KaTeX formulas with live preview and bidirectional caret sync, and embed the editor in any web app without a bundler, a WASM parser, or a framework.

It is designed as a modern replacement for Vditor IR without the DOM ↔ Markdown round-trip: plain text blocks stay `contenteditable`, while tables, block formulas, fenced code and embeds are structured widgets with their own keyboard model. The library is extracted from [BeaSense](#acknowledgements) as an independent MIT-licensed package.

## Features

BeaMD `0.2.0` supports:

- 💯 **Free and open source**: MIT licensed, no telemetry, zero runtime dependencies.
- 🧱 **Block-based hybrid editing**: text blocks (paragraph, heading, list, task, quote) use `contenteditable` with editable Markdown markers; tables, formulas, code, Excalidraw and raw HTML are structured blocks with stable IDs.
- 📊 **Spreadsheet-like tables**: row/column selection, insert/delete rows and columns, alignment, transpose, TSV paste, in-cell newlines, drag-to-select cells inside a table, and whole-card selection when dragged from body text.
- 🧮 **KaTeX formula workbench**: block `$$…$$` and inline `$…$` two-state editing, editable `$` / `$$` fences with automatic downgrade, templates/symbols/matrix builder, `\` command completion, `\tag` / `\label` / `\eqref` numbering, copy-TeX button, bidirectional source ↔ preview caret sync (including first click on a multiline preview).
- 💻 **Editable fenced code with highlight.js**: edit the full ```` ```lang ```` fence in place, change language by typing for live re-highlighting, delete backticks to downgrade to inline code or plain text, auto-sizing textarea, Tab indentation and copy button. Inject highlight.js via `renderers.hljs`; token colors follow a host `data-theme="dark"` ancestor.
- 🎯 **Careful caret & selection model**: two-stage `Ctrl/⌘+A` (current block, then whole document), boundary carets beside widgets, `Shift` block selection and two-step delete, `Shift+↑/↓` cross-block selection with a continuous highlight band, Markdown markers revealed in selected blocks, character-level drag selection with cross-line extension, and visual-line `↑/↓` navigation.
- ↩️ **Global undo / redo**: debounced coalescing (~500 ms) for continuous typing, independent structural steps, configurable history size, `Ctrl/⌘+Z`, `Ctrl/⌘+Shift+Z` and `Ctrl+Y`.
- 📝 **Round-trip fidelity**: parse → serialize is byte-for-byte for untouched content; unchanged blocks keep their original source slice, dirty blocks are rebuilt deterministically.
- 🎨 **Renderer injection & host theming**: KaTeX and highlight.js (plus future Excalidraw / mermaid renderers) are injected by the host via `renderers`; CSS variables inherit host tokens (`--surface`, `--txt`, `--brand`, …) with standalone fallbacks.
- 🧩 **Zero-build ESM distribution**: ships as plain ES modules and one CSS file; no bundler, wasm or runtime dependency. Icons come from Lucide (ISC/MIT, see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)).

## Quick start

> **Note:** `0.2.0` is the first standalone snapshot. It is not yet published to npm — import the package locally or copy `src/`, and use `npm install beamd` once it is published.

The host container needs a height — the editor fills its parent:

```html
<link rel="stylesheet" href="./beamd/src/mdeditor.css">
<div id="app" style="height: 100vh"></div>

<!-- Optional: load KaTeX and highlight.js however you prefer, then pass renderers.katex / renderers.hljs -->
<link rel="stylesheet" href="/vendor/katex/katex.min.css">
<script src="/vendor/katex/katex.min.js"></script>
<script src="/vendor/highlight/highlight.min.js"></script>

<script type="module">
  import { createEditor } from './beamd/src/index.js';

  const editor = createEditor(document.getElementById('app'), {
    value: '# BeaMD\n\nA paragraph with inline math $a^2+b^2=c^2$.\n\n```js\nconst a = 1;\n```',
    renderers: { katex: window.katex, hljs: window.hljs }, // optional; fall back to readable source
    onChange: ({ md, source }) => console.log(source, md),
    onHistory: ({ canUndo, canRedo }) => console.log(canUndo, canRedo),
  });

  console.log(editor.value());
  // editor.destroy();
</script>
```

If the package is installed locally (or linked with `npm link`):

```js
import { createEditor } from 'beamd';
import 'beamd/style.css';
```

KaTeX and highlight.js are deliberately **not** bundled — inject the builds your app already uses. Without a renderer, formulas and code blocks fall back to readable monospace source. Syntax colors switch automatically when a host sets `data-theme="dark"` on `<html>` (or on `.mde`).

## API

### `createEditor(hostEl, options)`

| Option | Type | Description |
| --- | --- | --- |
| `value` | `string` | Initial Markdown document |
| `mode` | `'edit' \| 'read'` | Initial mode (default `'edit'`) |
| `placeholder` | `string` | Empty-document placeholder |
| `renderers` | `{ katex?, hljs? }` | Renderer injection (`katex` needs `renderToString`; `hljs` is a highlight.js v11 instance with `highlight`/`getLanguage`) |
| `historyLimit` | `number` | Maximum undo snapshots (default `120`) |
| `onInput(md)` | `function` | Fired on user input |
| `onChange({ md, source })` | `function` | Fired on any model change; `source` identifies the origin |
| `onBlur(md)` | `function` | Fired when the editor loses focus |
| `onMode(mode)` | `function` | Fired after `setMode()` |
| `onOutline(blocks)` | `function` | Receives `[{ id, type, level, md }]` block summaries |
| `onHistory({ canUndo, canRedo, size, position })` | `function` | Fired when the history stack changes |
| `onReady(handle)` | `function` | Fired once the instance is ready |

### Editor handle

| Method / property | Description |
| --- | --- |
| `value()` / `getValue()` | Return current Markdown |
| `setValue(md)` | Replace document without firing `onChange` |
| `setMode('edit' \| 'read')` | Switch mode in place on the same DOM tree |
| `mode` | Current mode getter |
| `bodyEl()` / `scrollEl()` / `root` | Content root / scroll container / outer DOM |
| `scrollRatio()` / `setScrollRatio(r, smooth)` | Read or restore scroll position |
| `focus()` | Focus the first text block |
| `undo()` / `redo()` / `canUndo()` / `canRedo()` | History control |
| `command(name, payload)` | Insert or convert blocks: `undo`, `redo`, `insertParagraph`, `insertTable`, `insertMathBlock`, `insertCodeBlock`, `insertExcalidraw`, `insertHr` (each with optional `*AtEnd` variant) |
| `destroy()` | Remove DOM and global listeners |

### Programmatic core

The entry point also exports the pure data layer, so documents can be parsed, transformed and serialized without a browser:

`parseDoc`, `reparseBlock`, `serializeDoc`, `serializeBlock`, `parseInline`, `serializeInline`, `updateBlock`, `setBlockType`, `insertBlock`, `removeBlock`, `moveBlock`, `splitTextBlock`, `mergeWithPrevious`, `updateTable`, `updateMathBlock`, `updateExcalidrawScene`, `replaceDocFromMarkdown`, `createHistory`, `tableOps.*`, `BLOCK_TYPE_LABELS`, `INPUT_RULES`, `SLASH_COMMANDS` and more.

## Architecture

```text
src/
  index.js                 public entry (core + DOM + editor)
  mdeditor.css             editor styles; host tokens can override the theme
  core/                    pure data layer: parser, serializer, transactions, history,
                           table operations, input rules & slash commands
  dom/                     editor assembly, inline DOM view, overlays, icons, copy button
  blocks/                  text blocks, code block, math workbench, table/excalidraw shells
  features/                table editor, formula caret mapping, numbering, symbols, completion
```

- **`core/` never touches the DOM**: it is deterministic and testable under plain Node.
- **`dom/` owns interaction**: event delegation, selection model, history scheduling, mode switching and renderer injection.
- **`blocks/` and `features/` are feature modules**: structured editors keep their own state and commit through transactions.
- **No build step**: every file is runnable ESM; `package.json` exposes `.`, `./style.css`, `./core/*` and `./features/*`.

## Keyboard & editing conventions

- **Text blocks**: `Enter` creates a plain paragraph without inheriting the previous style; `Ctrl/⌘+Enter` keeps the heading/list/task/quote style; `Shift+Enter` inserts a soft line break; `Backspace` merges or downgrades an empty block; `Delete` at a paragraph end merges the next paragraph.
- **Styled blocks**: when active, `## `, `- `, `1. `, `- [ ] ` and `> ` are editable markers at the start of the line — edit the marker to change type, level or check state.
- **Widgets** (table, formula, code, Excalidraw, HTML, rule): click beside the container to place a boundary caret; `Shift+←/→` selects the whole block; `Backspace` selects it first and deletes on the second press; `Shift+↑/↓` extends the cross-block selection.
- **Select-all & cross-block selection**: the first `Ctrl/⌘+A` selects the current block (text blocks stay editable with their markers), and a second press selects the whole document; `Escape` cancels. In a cross-block selection, text blocks expose editable Markdown markers (e.g. `## Heading`, `- [x] Task`) while widgets such as formula blocks highlight as a whole; copy / cut emit Markdown, and paste, typing, IME commits, `Enter` and `Backspace` all replace the selection.
- **Navigation & structure**: `Home/End` move to the visual line start/end (skipping leading markers on styled blocks); `Ctrl/⌘+Home/End` jump to the document start/end, and with `Shift` extend across blocks while preserving unselected edge text; `↑/↓` move across visual lines and blocks, `←/→` cross block boundaries; `Ctrl/⌘+←/→` move by word; `Alt+↑/↓` move the current block; `Tab` / `Shift+Tab` indent list/task blocks, indent or outdent selected code lines, and insert two spaces in a plain paragraph.
- **Block formulas**: click the preview to open the workbench; clicking either the source or the rendered formula maps the caret across; the top and bottom `$$` inputs stay in sync, and deleting one `$` downgrades to inline math in edit state.
- **Inline math / code**: rendered atom in read state; click to edit the full source including `$` or backticks — preview on the left, source input on the right, never select-all on entry.
- **Undo / redo**: `Ctrl/⌘+Z` undoes; `Ctrl/⌘+Shift+Z` or `Ctrl+Y` redoes; continuous typing coalesces into one step after ~500 ms, and structural changes get their own step.

## Development

```bash
npm test              # pure Node unit tests (zero dependencies)
npm run test:e2e      # browser smoke test (Playwright Core + local Chrome/Chromium)
npm run test:all      # both
```

`test:e2e` uses `playwright-core` (a devDependency). If no Chromium is installed, run `npx playwright install chromium` or point `CHROME_PATH` at a local Chrome executable. The standalone package snapshot is kept in sync with the BeaSense development source (`BeaSense-app/src/mdeditor`) via a sync-and-check script.

README posters are composed in HTML/CSS: `.github/assets/poster.html` holds the four boards. `npm run poster` mounts the real editor in a headless browser to capture only the key regions into `.github/assets/poster-shots/`, then renders the PNGs with headless Chrome/Chromium.

## Roadmap

| Status | Milestone |
| --- | --- |
| ✅ | **M1** — core data layer + block-based DOM editing loop |
| ✅ | **M2** — structured table editor, inside/outside selection split |
| ✅ | **M3** — formula workbench, numbering/references, bidirectional caret sync, inline two-state editing |
| 🚧 | **M4** — real Excalidraw mounting and `features/excalidraw-adapter.js` (currently a scene-summary placeholder) |
| 🚧 | **M5** — mermaid preview (host-injected highlight.js syntax highlighting is available) |
| 🚧 | **M6** — `EditorSurface` host adapter, BeaSense migration and Vditor removal |

## Contributing

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) for the architecture rules and test commands.
- Missing a feature or found a bug? Open an issue on the standalone repository once it is published, or send a patch with a focused test case.
- Keep `src/` free of top-level third-party imports and build-only syntax; renderers must stay injectable.

## License

BeaMD is released under the [MIT License](./LICENSE). Third-party assets and optional external dependencies are documented in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## Acknowledgements

- Built for and extracted from **BeaSense** (`BeaSense-app/src/mdeditor`).
- Block-handle icon paths from **Lucide Icons** (ISC / MIT).
- Formula rendering is designed for **KaTeX** (MIT, injected by the host and not bundled).
- Inspired by the "rendered-as-you-edit" philosophy of Vditor IR, re-architected around a real document model and structured widgets.