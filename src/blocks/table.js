/* ======================================================
   BeaMD · blocks/table.js — GFM 表格块渲染辅助 / 只读预览
   ------------------------------------------------------
   features/table-editor.js 复用这里的 alignClass / fillRenderedCell
   做单元格对齐与行内渲染；本文件的 buildTableBlockView 保留为
   独立只读预览（演示/对照），文档编辑器路由到交互式表格块。
   ====================================================== */

import { parseInline } from '../core/inline-parser.js';
import { inlineToDOM } from '../dom/inline-view.js';

export function alignClass(align){
  if (align === 'center') return 'mde-align-center';
  if (align === 'right') return 'mde-align-right';
  return 'mde-align-left';
}

/** Render cell Markdown as inline semantic nodes (including `$math$` → KaTeX). */
export function fillRenderedCell(div, md, renderers, opts){
  div.innerHTML = '';
  div.appendChild(inlineToDOM(parseInline(md == null ? '' : String(md)), {
    markers: false,
    renderers,
    resolveEqref: opts && opts.resolveEqref,
  }));
  return div;
}

function fillCell(tag, md, align, renderers, resolveEqref){
  const cell = document.createElement(tag);
  cell.className = alignClass(align);
  fillRenderedCell(cell, md, renderers, { resolveEqref });
  return cell;
}

export function buildTableBlockView(ctx, b){
  const wrap = document.createElement('div');
  wrap.className = 'blk blk-tableblock';
  wrap.dataset.id = b.id;
  wrap.dataset.blockType = 'table';
  wrap.appendChild(ctx.gutter(b));

  const box = document.createElement('div');
  box.className = 'blk-table-wrap';
  const header = b.header || [];
  const align = b.align || [];
  const rows = b.rows || [];
  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const trh = document.createElement('tr');
  header.forEach((cell, c) => trh.appendChild(fillCell('th', cell, align[c], ctx.renderers, ctx.resolveEqref)));
  thead.appendChild(trh);
  table.appendChild(thead);
  const tbody = document.createElement('tbody');
  rows.forEach((row) => {
    const tr = document.createElement('tr');
    header.forEach((_, c) => tr.appendChild(fillCell('td', row[c], align[c], ctx.renderers, ctx.resolveEqref)));
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  box.appendChild(table);

  const foot = document.createElement('div');
  foot.className = 'blk-table-foot';
  const note = document.createElement('span');
  note.className = 'blk-table-note';
  note.textContent = '表格预览 · 结构化编辑器在 M2 接入';
  foot.appendChild(note);
  box.appendChild(foot);
  wrap.appendChild(box);
  return wrap;
}