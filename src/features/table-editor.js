/**
 * Structured GFM table block view.
 * Floating row/column handles and a corner menu provide selection and table
 * operations without a toolbar. Cells stay Markdown-editable inline; all
 * structural edits go through core/table-ops.js and ctx.updateTable.
 */

import { parseTSV } from '../core/table-text.js';
import { alignClass, fillRenderedCell } from '../blocks/table.js';
import * as T from '../core/table-ops.js';
import { openPopupMenu } from '../dom/overlay.js';

function colName(c){
  let s = '';
  let n = c + 1;
  while (n > 0){
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function makeButton(cls, text, title, dataset, ariaLabel){
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = cls;
  btn.textContent = text;
  if (title) btn.title = title;
  if (ariaLabel) btn.setAttribute('aria-label', ariaLabel);
  if (dataset){
    for (const k of Object.keys(dataset)){
      if (dataset[k] != null) btn.dataset[k] = String(dataset[k]);
    }
  }
  return btn;
}

export function buildTableBlockView(ctx, b){
  const wrap = document.createElement('div');
  wrap.className = 'blk blk-tableblock';
  wrap.dataset.id = b.id;
  wrap.dataset.blockType = 'table';
  wrap.appendChild(ctx.gutter(b));

  const hasRows = !!(b.rows && b.rows.length);
  const state = {
    sel: hasRows ? { r: 1, c: 0 } : { r: 0, c: 0 },
    anchor: hasRows ? { r: 1, c: 0 } : { r: 0, c: 0 },
    range: null,
    blockSel: null,
    editing: null,
    composing: false,
  };
  let toastTimer = 0;

  const tableObj = () => b;

  function totalRows(){ return 1 + ((b.rows && b.rows.length) || 0); }
  function cols(){ return Math.max(1, (b.header && b.header.length) || 0); }
  function getCell(r, c){ return T.getTableCell(tableObj(), r, c); }

  function clampSel(){
    state.sel.r = Math.max(0, Math.min(totalRows() - 1, state.sel.r));
    state.sel.c = Math.max(0, Math.min(cols() - 1, state.sel.c));
    if (state.anchor){
      state.anchor.r = Math.max(0, Math.min(totalRows() - 1, state.anchor.r));
      state.anchor.c = Math.max(0, Math.min(cols() - 1, state.anchor.c));
    }
    if (state.range){
      const r1 = Math.max(0, Math.min(totalRows() - 1, state.range.r1));
      const r2 = Math.max(0, Math.min(totalRows() - 1, state.range.r2));
      const c1 = Math.max(0, Math.min(cols() - 1, state.range.c1));
      const c2 = Math.max(0, Math.min(cols() - 1, state.range.c2));
      state.range = { r1: Math.min(r1, r2), r2: Math.max(r1, r2), c1: Math.min(c1, c2), c2: Math.max(c1, c2) };
    }
    if (state.blockSel){
      const max = state.blockSel.type === 'row' ? totalRows() - 1 : cols() - 1;
      if (state.blockSel.index < 0 || state.blockSel.index > max) state.blockSel = null;
    }
  }

  /* ---------------- DOM skeleton ---------------- */

  const box = document.createElement('div');
  box.className = 'tbl-box';

  const stage = document.createElement('div');
  stage.className = 'tbl-stage';
  const gridWrap = document.createElement('div');
  gridWrap.className = 'tbl-grid-wrap';
  gridWrap.tabIndex = -1;
  stage.appendChild(gridWrap);

  const toast = document.createElement('div');
  toast.className = 'tbl-toast';
  toast.setAttribute('aria-live', 'polite');

  box.appendChild(stage);
  box.appendChild(toast);
  wrap.appendChild(box);

  function showToast(text){
    toast.textContent = text;
    toast.classList.add('is-on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = 0;
      if (toast.isConnected) toast.classList.remove('is-on');
    }, 1600);
  }

  /* ---------------- Cell rendering ---------------- */

  // Render-maintained lookup tables replace repeated DOM queries on hot paths.
  let cellMap = new Map();
  let cellList = [];
  let rowHeadEls = [];
  let colHeadEls = [];

  function cellEntry(r, c){
    return cellMap.get(r + ':' + c) || null;
  }
  function cellDiv(r, c){
    const entry = cellEntry(r, c);
    return entry ? entry.d : null;
  }
  function fillRendered(d, md){
    fillRenderedCell(d, md, ctx.renderers, { resolveEqref: ctx.resolveEqref });
  }
  function makeCell(r, c, md, alignVal, tag){
    const td = document.createElement(tag);
    td.dataset.r = String(r);
    td.dataset.c = String(c);
    td.className = alignClass(alignVal);
    const d = document.createElement('div');
    d.className = 'tbl-cell';
    d.dataset.r = String(r);
    d.dataset.c = String(c);
    d.contentEditable = 'false';
    d.spellcheck = false;
    fillRendered(d, md);
    td.appendChild(d);
    const entry = { r, c, td, d };
    cellMap.set(r + ':' + c, entry);
    cellList.push(entry);
    return td;
  }

  function renderGrid(){
    clampSel();
    const tbl = document.createElement('table');
    tbl.className = 'tbl-grid';
    const align = b.align || [];
    const header = b.header || [];
    const rows = b.rows || [];
    cellMap = new Map();
    cellList = [];
    rowHeadEls = [];
    colHeadEls = [];

    const thead = document.createElement('thead');

    // Floating column labels (A, B, C…) plus append-column button.
    const trc = document.createElement('tr');
    trc.className = 'tbl-col-heads';
    const corner = document.createElement('th');
    corner.className = 'tbl-corner';
    corner.appendChild(makeButton('tbl-corner-btn', '⋯', '表格操作（对齐 / 复制 TSV / 转置）', { tblMenu: '1' }, '表格操作'));
    trc.appendChild(corner);
    for (let c = 0; c < cols(); c++){
      const ch = document.createElement('th');
      ch.className = 'tbl-colhead';
      ch.dataset.col = String(c);
      ch.appendChild(makeButton('tbl-hd-btn tbl-col-btn', colName(c), '选中整列 · 右键更多', { col: c }, colName(c) + ' 列'));
      colHeadEls.push(ch);
      trc.appendChild(ch);
    }
    const addCol = document.createElement('th');
    addCol.className = 'tbl-addcol';
    addCol.appendChild(makeButton('tbl-addcol-btn', '+', '在末尾添加列', { tblAdd: 'col' }, '添加列'));
    trc.appendChild(addCol);
    thead.appendChild(trc);

    // Header row (data r=0) and trailing row insert button.
    const trh = document.createElement('tr');
    trh.className = 'tbl-header-row';
    trh.dataset.row = '0';
    const rh0 = document.createElement('th');
    rh0.className = 'tbl-rowhead';
    rh0.dataset.row = '0';
    rh0.appendChild(makeButton('tbl-hd-btn tbl-row-btn', '1', '选中整行 · 右键更多', { row: 0 }, '整行'));
    rowHeadEls[0] = rh0;
    trh.appendChild(rh0);
    for (let c = 0; c < cols(); c++){
      trh.appendChild(makeCell(0, c, header[c] || '', align[c], 'th'));
    }
    const tail0 = document.createElement('th');
    tail0.className = 'tbl-rowtail';
    tail0.dataset.row = '0';
    tail0.appendChild(makeButton('tbl-tail-add', '+', '在下方插入行（Enter）', { row: 0 }, '在下方插入行'));
    trh.appendChild(tail0);
    thead.appendChild(trh);
    tbl.appendChild(thead);

    // Data rows and row insert buttons.
    const tbody = document.createElement('tbody');
    rows.forEach((row, ri) => {
      const r = ri + 1;
      const tr = document.createElement('tr');
      tr.dataset.row = String(r);
      const rh = document.createElement('th');
      rh.className = 'tbl-rowhead';
      rh.dataset.row = String(r);
      rh.appendChild(makeButton('tbl-hd-btn tbl-row-btn', String(r + 1), '选中整行 · 右键更多', { row: r }, '整行'));
      rowHeadEls[r] = rh;
      tr.appendChild(rh);
      for (let c = 0; c < cols(); c++){
        tr.appendChild(makeCell(r, c, row[c] || '', align[c], 'td'));
      }
      const tail = document.createElement('td');
      tail.className = 'tbl-rowtail';
      tail.dataset.row = String(r);
      tail.appendChild(makeButton('tbl-tail-add', '+', '在下方插入行（Enter）', { row: r }, '在下方插入行'));
      tr.appendChild(tail);
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);

    // Trailing full-width insert-row band.
    const tfoot = document.createElement('tfoot');
    const tra = document.createElement('tr');
    tra.className = 'tbl-addrow-row';
    const addRowTh = document.createElement('th');
    addRowTh.className = 'tbl-addrow';
    addRowTh.appendChild(makeButton('tbl-addrow-btn', '+', '在末尾添加行', { tblAdd: 'row' }, '添加行'));
    tra.appendChild(addRowTh);
    const band = document.createElement('td');
    band.className = 'tbl-addrow-band';
    band.colSpan = cols() + 1;
    tra.appendChild(band);
    tfoot.appendChild(tra);
    tbl.appendChild(tfoot);

    gridWrap.innerHTML = '';
    gridWrap.appendChild(tbl);
    paintSelection();
  }

  function paintSelection(){
    const range = state.range;
    const multi = !!range && (range.r1 !== range.r2 || range.c1 !== range.c2);
    const ed = state.editing;
    for (const { r, c, td, d } of cellList){
      const editing = !!ed && ed.r === r && ed.c === c;
      d.classList.toggle('is-editing', editing);
      const inRange = !!range && r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2;
      td.classList.toggle('is-range', inRange && multi && !editing);
      td.classList.toggle('is-sel', editing || (inRange && !multi));
    }
    for (const el of rowHeadEls){
      if (el) el.classList.toggle('is-sel', !!state.blockSel && state.blockSel.type === 'row' && state.blockSel.index === Number(el.dataset.row));
    }
    for (let c = 0; c < colHeadEls.length; c++){
      const el = colHeadEls[c];
      if (el) el.classList.toggle('is-sel', !!state.blockSel && state.blockSel.type === 'col' && state.blockSel.index === c);
    }
    gridWrap.classList.toggle('has-col-sel', !!(state.blockSel && state.blockSel.type === 'col'));
  }

  /* ---------------- Cell editing state ---------------- */

  function clearCaretTo(d, caret){
    try {
      const range = document.createRange();
      if (caret === 'start'){
        if (d.firstChild) range.setStart(d.firstChild, 0);
        else range.setStart(d, 0);
        range.collapse(true);
      } else {
        range.selectNodeContents(d);
        range.collapse(false);
      }
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e){/* Ignore. */}
  }

  function focusCell(r, c, caret){
    if (ctx.mode() !== 'edit') return;
    if (r < 0 || c < 0 || r >= totalRows() || c >= cols()) return;
    if (state.editing && (state.editing.r !== r || state.editing.c !== c)) blurCell();
    state.range = null;
    state.blockSel = null;
    state.sel = { r, c };
    state.anchor = { r, c };
    const d = cellDiv(r, c);
    if (!d){ state.editing = null; return; }
    const md = getCell(r, c);
    const display = String(md).replace(/\\\|/g, '|').replace(/<br\s*\/?>/gi, '\n');
    state.editing = { r, c, origMd: md, origDisplay: display };
    d.contentEditable = 'true';
    d.textContent = display;
    d.focus();
    clearCaretTo(d, caret || 'end');
    paintSelection();
  }

  function blurCell(silent){
    if (!state.editing) return;
    const { r, c, origMd, origDisplay } = state.editing;
    const d = cellDiv(r, c);
    let changedNow = false;
    if (d && d.isContentEditable){
      const raw = d.textContent || '';
      const changed = raw !== origDisplay;
      changedNow = changed;
      const md = changed ? raw.replace(/\r?\n/g, '<br>') : origMd;
      if (changed && md !== getCell(r, c)){
        ctx.updateTable(b, t => T.setTableCell(t, r, c, md));
      }
      d.contentEditable = 'false';
      d.classList.remove('is-editing');
      fillRendered(d, md);
    }
    state.editing = null;
    paintSelection();
    if (!silent && changedNow) ctx.commit(b, 'type');
  }

  function caretAtStart(d){
    const s = window.getSelection();
    if (!s.rangeCount) return false;
    const rg = s.getRangeAt(0);
    if (!rg.collapsed || !d.contains(rg.startContainer)) return false;
    const pre = document.createRange();
    pre.selectNodeContents(d);
    pre.setEnd(rg.startContainer, rg.startOffset);
    return pre.toString().length === 0;
  }
  function caretAtEnd(d){
    const s = window.getSelection();
    if (!s.rangeCount) return false;
    const rg = s.getRangeAt(0);
    if (!rg.collapsed || !d.contains(rg.endContainer)) return false;
    const post = document.createRange();
    post.setStart(rg.endContainer, rg.endOffset);
    post.setEnd(d, d.childNodes.length);
    return post.toString().length === 0;
  }

  /** Text before and after the caret in the active cell, used for vertical arrow checks. */
  function caretTextAround(d){
    const s = window.getSelection();
    if (!s.rangeCount) return { before: '', after: '' };
    const rg = s.getRangeAt(0);
    if (!d.contains(rg.startContainer)) return { before: '', after: '' };
    const pre = document.createRange();
    pre.selectNodeContents(d);
    pre.setEnd(rg.startContainer, rg.startOffset);
    const post = document.createRange();
    post.setStart(rg.endContainer, rg.endOffset);
    post.setEnd(d, d.childNodes.length);
    return { before: pre.toString(), after: post.toString() };
  }

  /** Insert a soft line break in the active cell (serialized as `<br>`). */
  function insertCellLineBreak(d){
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const rg = sel.getRangeAt(0);
    if (!d.contains(rg.startContainer) || !d.contains(rg.endContainer)) return false;
    rg.deleteContents();
    const tn = document.createTextNode('\n');
    rg.insertNode(tn);
    const after = document.createRange();
    after.setStart(tn, tn.nodeValue.length);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
    return true;
  }

  function syncEditingCell(d){
    if (!state.editing || !d) return;
    const { r, c } = state.editing;
    const value = (d.textContent || '').replace(/\r?\n/g, '<br>');
    ctx.updateTable(b, t => T.setTableCell(t, r, c, value));
    ctx.notifyUser();
    ctx.scheduleHistory('type');
  }

  /* ---------------- Selection and movement ---------------- */

  function updateRangeFromAnchor(r, c){
    const a = state.anchor || state.sel;
    state.blockSel = null;
    state.range = {
      r1: Math.min(a.r, r), r2: Math.max(a.r, r),
      c1: Math.min(a.c, c), c2: Math.max(a.c, c),
    };
    state.sel = { r, c };
    paintSelection();
  }

  function currentRect(){
    if (state.range) return state.range;
    return { r1: state.sel.r, c1: state.sel.c, r2: state.sel.r, c2: state.sel.c };
  }

  function moveCell(r, c, caret, allowAdd){
    const C = cols();
    if (c < 0){ r--; c = C - 1; }
    if (c >= C){ r++; c = 0; }
    if (r < 0){ r = 0; c = 0; }
    if (r >= totalRows()){
      if (!allowAdd) return;
      ctx.updateTable(b, t => T.insertTableRow(t, ((t.rows || []).length) + 1));
      renderGrid();
      ctx.commit(b, 'structure');
    }
    focusCell(r, c, caret || 'start');
  }

  function selectBlock(type, index){
    if (ctx.mode() !== 'edit') return;
    if (state.editing) blurCell();
    const R = totalRows(), C = cols();
    if (type === 'row'){
      const r = Math.max(0, Math.min(R - 1, index));
      state.sel = { r, c: 0 };
      state.anchor = { r, c: 0 };
      state.range = { r1: r, r2: r, c1: 0, c2: C - 1 };
      state.blockSel = { type: 'row', index: r };
    } else {
      const c = Math.max(0, Math.min(C - 1, index));
      state.sel = { r: 0, c };
      state.anchor = { r: 0, c };
      state.range = { r1: 0, r2: R - 1, c1: c, c2: c };
      state.blockSel = { type: 'col', index: c };
    }
    paintSelection();
    gridWrap.focus({ preventScroll: true });
  }

  /* ---------------- Structural operations ---------------- */

  function runStructure(updater, resolveSel){
    blurCell(true);
    ctx.flushHistory();
    ctx.updateTable(b, updater);
    state.range = null;
    state.blockSel = null;
    if (resolveSel){
      const ns = resolveSel(b);
      if (ns){ state.sel = { r: ns.r, c: ns.c }; state.anchor = { ...state.sel }; }
    }
    renderGrid();
    ctx.commit(b, 'structure');
    gridWrap.focus({ preventScroll: true });
  }

  function insertRowAt(at){
    const pos = Math.max(1, Math.min(totalRows(), at));
    runStructure(t => T.insertTableRow(t, pos), () => ({ r: pos, c: 0 }));
    focusCell(pos, 0, 'start');
  }

  function deleteRowAt(r){
    runStructure(t => T.deleteTableRow(t, r), (tb) => {
      const maxR = (tb.rows || []).length;
      return { r: Math.max(0, Math.min(r, maxR)), c: state.sel.c };
    });
  }

  function insertColAt(at){
    const pos = Math.max(0, Math.min(cols(), at));
    runStructure(t => T.insertTableCol(t, pos), () => ({ r: 0, c: pos }));
    focusCell(0, pos, 'start');
  }

  function deleteColAt(c){
    runStructure(t => T.deleteTableCol(t, c), (tb) => {
      const maxC = Math.max(0, (tb.header || []).length - 1);
      const maxR = (tb.rows || []).length;
      return { r: Math.min(state.sel.r, maxR), c: Math.max(0, Math.min(c, maxC)) };
    });
  }

  function applyAlign(al, c1, c2){
    if (ctx.mode() !== 'edit') return;
    blurCell(true);
    ctx.flushHistory();
    ctx.updateTable(b, t => {
      let out = t;
      for (let c = c1; c <= c2; c++) out = T.setTableAlign(out, c, al);
      return out;
    });
    state.blockSel = null;
    renderGrid();
    ctx.commit(b, 'structure');
    gridWrap.focus({ preventScroll: true });
  }

  function clearRect(rect){
    runStructure(t => T.clearTableRange(t, rect.r1, rect.c1, rect.r2, rect.c2), () => ({ r: state.sel.r, c: state.sel.c }));
  }

  function transpose(){
    runStructure(t => T.transposeTable(t), () => ({ r: 0, c: 0 }));
    showToast('已转置');
  }

  function applyTSV(text, startR, startC){
    const grid = parseTSV(text);
    if (!grid.length) return;
    blurCell(true);
    ctx.flushHistory();
    ctx.updateTable(b, t => T.pasteTableTSV(t, startR, startC, grid));
    state.range = null;
    state.blockSel = null;
    const rowsNew = totalRows(), colsNew = cols();
    state.sel = { r: Math.max(0, Math.min(rowsNew - 1, startR)), c: Math.max(0, Math.min(colsNew - 1, startC)) };
    state.anchor = { ...state.sel };
    renderGrid();
    ctx.commit(b, 'structure');
    showToast('已粘贴 ' + grid.length + '×' + Math.max(...grid.map(r => r.length)) + ' TSV');
  }

  function copyText(text, done){
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e){/* Ignore clipboard failures. */}
      ta.remove();
      done(true);
    };
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(() => done(true)).catch(() => fallback());
    } else fallback();
  }

  function copyRect(rect){
    const tsv = T.tableRangeToTSV(b, rect.r1, rect.c1, rect.r2, rect.c2);
    const nr = rect.r2 - rect.r1 + 1, nc = rect.c2 - rect.c1 + 1;
    copyText(tsv, () => showToast('已复制 ' + nr + '×' + nc + ' TSV'));
  }

  /* ---------------- Menu (corner ⋯ / context menu) ---------------- */

  function openTableMenu(anchorEl, title){
    const rect = currentRect();
    const items = [
      { label: '左对齐', badge: '⇤', run: () => applyAlign('left', rect.c1, rect.c2) },
      { label: '居中', badge: '≡', run: () => applyAlign('center', rect.c1, rect.c2) },
      { label: '右对齐', badge: '⇥', run: () => applyAlign('right', rect.c1, rect.c2) },
      { sep: true },
      { label: '复制所选 TSV', badge: '⧉', hint: (rect.r2 - rect.r1 + 1) + '×' + (rect.c2 - rect.c1 + 1), run: () => copyRect(rect) },
      { label: '清空所选', badge: '⌫', run: () => clearRect(rect) },
      { label: '转置表格', badge: '↔', run: () => transpose() },
    ];
    openPopupMenu({ anchorEl, title: title || '表格操作', items, className: 'mde-table-menu' });
  }

  function openRowMenu(r, anchorEl){
    const C = cols();
    const items = [];
    if (r > 0) items.push({ label: '在上方插入行', badge: '↑', run: () => insertRowAt(r) });
    items.push({ label: '在下方插入行', badge: '↓', run: () => insertRowAt(r + 1) });
    items.push({ label: '清空整行', badge: '⌫', run: () => clearRect({ r1: r, r2: r, c1: 0, c2: C - 1 }) });
    items.push({ sep: true });
    items.push({ label: '删除行', badge: '×', danger: true, run: () => deleteRowAt(r) });
    openPopupMenu({ anchorEl, title: r === 0 ? '表头行' : '第 ' + (r + 1) + ' 行', items, className: 'mde-table-menu' });
  }

  function openColMenu(c, anchorEl){
    const items = [
      { label: '在左侧插入列', badge: '←', run: () => insertColAt(c) },
      { label: '在右侧插入列', badge: '→', run: () => insertColAt(c + 1) },
      { sep: true },
      { label: '左对齐', badge: '⇤', run: () => applyAlign('left', c, c) },
      { label: '居中', badge: '≡', run: () => applyAlign('center', c, c) },
      { label: '右对齐', badge: '⇥', run: () => applyAlign('right', c, c) },
      { sep: true },
      { label: '清空整列', badge: '⌫', run: () => clearRect({ r1: 0, r2: totalRows() - 1, c1: c, c2: c }) },
      { label: '删除列', badge: '×', danger: true, run: () => deleteColAt(c) },
    ];
    openPopupMenu({ anchorEl, title: colName(c) + ' 列', items, className: 'mde-table-menu' });
  }

  /* ---------------- Events (bound to this block's root) ---------------- */

  // Inner drag selects a cell range; drags starting outside the table keep block-level card selection.
  let cellDrag = null;
  let suppressCellClick = false;
  let dragMoveHandler = null;
  let dragUpHandler = null;

  function detachCellDrag(){
    if (dragMoveHandler) window.removeEventListener('mousemove', dragMoveHandler);
    if (dragUpHandler) window.removeEventListener('mouseup', dragUpHandler);
    dragMoveHandler = dragUpHandler = null;
  }

  function cellAtPoint(x, y){
    let el = null;
    try { el = document.elementFromPoint ? document.elementFromPoint(x, y) : null; } catch (err){}
    const hit = el && el.closest && el.closest('td[data-r], th[data-r]');
    if (hit && gridWrap.contains(hit)) return { r: Number(hit.dataset.r), c: Number(hit.dataset.c) };
    // Clamp to the nearest cell while the pointer is outside the table edge.
    let best = null, bestD = Infinity;
    gridWrap.querySelectorAll('td[data-r], th[data-r]').forEach((td) => {
      const rc = td.getBoundingClientRect();
      const dx = x < rc.left ? rc.left - x : (x > rc.right ? x - rc.right : 0);
      const dy = y < rc.top ? rc.top - y : (y > rc.bottom ? y - rc.bottom : 0);
      const d = dx * dx + dy * dy;
      if (d < bestD){ bestD = d; best = td; }
    });
    return best ? { r: Number(best.dataset.r), c: Number(best.dataset.c) } : null;
  }

  let lastTouchAt = 0;
  let touchStart = null;
  let suppressClickUntil = 0;
  gridWrap.addEventListener('touchstart', (e) => {
    lastTouchAt = Date.now();
    const t = e.touches && e.touches.length === 1 ? e.touches[0] : null;
    touchStart = t ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  // Touch taps activate cells/buttons directly; letting the browser synthesize a click
  // first can blur an active text block and re-render the table, losing the target.
  gridWrap.addEventListener('touchend', (e) => {
    const st = touchStart;
    touchStart = null;
    if (ctx.mode() !== 'edit' || !st) return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    if (Math.abs(t.clientX - st.x) > 10 || Math.abs(t.clientY - st.y) > 10) return;
    suppressClickUntil = Date.now() + 700;
    if (e.cancelable) e.preventDefault();
    activateTarget(e.target, false);
  }, { passive: false });
  gridWrap.addEventListener('mousedown', (e) => {
    if (ctx.mode() !== 'edit') return;
    // Ignore the synthetic mouse event that follows a handled touch tap.
    if (Date.now() - lastTouchAt < 700) return;
    // Header cells are controls: prevent focus steal on mousedown and handle them in click.
    if (e.target.closest && e.target.closest('button, .tbl-corner, .tbl-rowhead, .tbl-colhead')){
      e.preventDefault();
      return;
    }
    const td = e.target.closest && e.target.closest('td[data-r], th[data-r]');
    if (!td || !gridWrap.contains(td)) return;
    const r = Number(td.dataset.r), c = Number(td.dataset.c);
    if (e.button != null && e.button !== 0) return;
    if (e.shiftKey){
      e.preventDefault();
      if (state.editing) blurCell();
      updateRangeFromAnchor(r, c);
      gridWrap.focus({ preventScroll: true });
      return;
    }
    const cell = cellDiv(r, c);
    const editingThis = state.editing && state.editing.r === r && state.editing.c === c && cell && e.target.closest && e.target.closest('.tbl-cell') === cell;
    // Keep native text selection while editing the active cell.
    if (editingThis) return;

    e.preventDefault();
    suppressCellClick = false;
    if (state.editing) blurCell();
    state.range = null;
    state.blockSel = null;
    state.sel = { r, c };
    state.anchor = { r, c };
    paintSelection();
    // Clear the document selection; table-internal selection paints cell backgrounds only.
    const docSel = window.getSelection();
    if (docSel && docSel.removeAllRanges){ try { docSel.removeAllRanges(); } catch (err){} }
    gridWrap.focus({ preventScroll: true });

    detachCellDrag();
    const drag = { anchor: { r, c }, startX: e.clientX, startY: e.clientY, moved: false };
    const onMove = (ev) => {
      if (!(ev.buttons & 1)){ onUp(ev); return; }
      if (!drag.moved){
        if (Math.abs(ev.clientX - drag.startX) < 4 && Math.abs(ev.clientY - drag.startY) < 4) return;
        drag.moved = true;
      }
      const hit = cellAtPoint(ev.clientX, ev.clientY);
      if (!hit) return;
      if (ev.cancelable) ev.preventDefault();
      updateRangeFromAnchor(hit.r, hit.c);
    };
    const onUp = () => {
      detachCellDrag();
      cellDrag = null;
      if (drag.moved){
        suppressCellClick = true;
        gridWrap.focus({ preventScroll: true });
      }
    };
    cellDrag = drag;
    dragMoveHandler = onMove;
    dragUpHandler = onUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });

  gridWrap.addEventListener('click', (e) => {
    if (ctx.mode() !== 'edit') return;
    if (Date.now() < suppressClickUntil){ suppressClickUntil = 0; e.preventDefault(); return; }
    const isBtn = !!(e.target.closest && e.target.closest('button'));
    if (suppressCellClick && !isBtn){
      suppressCellClick = false;
      e.preventDefault();
      return;
    }
    activateTarget(e.target, e.shiftKey);
  });

  function activateTarget(target, shiftKey){
    const btn = target.closest && target.closest('button');
    if (btn){
      if (btn.classList.contains('tbl-hd-btn') && btn.dataset.row != null){ selectBlock('row', Number(btn.dataset.row)); return; }
      if (btn.classList.contains('tbl-hd-btn') && btn.dataset.col != null){ selectBlock('col', Number(btn.dataset.col)); return; }
      if (btn.classList.contains('tbl-tail-add')){ insertRowAt(Number(btn.dataset.row) + 1); return; }
      if (btn.classList.contains('tbl-addrow-btn')){ insertRowAt(totalRows()); return; }
      if (btn.classList.contains('tbl-addcol-btn')){ insertColAt(cols()); return; }
      if (btn.classList.contains('tbl-corner-btn')){ openTableMenu(btn); return; }
      return;
    }
    // Whole-cell hit fallback applies only to row/column headers and the corner; + buttons hit themselves.
    const colCell = target.closest && target.closest('.tbl-colhead');
    if (colCell && colCell.dataset.col != null){ selectBlock('col', Number(colCell.dataset.col)); return; }
    const rowCell = target.closest && target.closest('.tbl-rowhead');
    if (rowCell && rowCell.dataset.row != null){ selectBlock('row', Number(rowCell.dataset.row)); return; }
    const cornerCell = target.closest && target.closest('.tbl-corner');
    if (cornerCell){ openTableMenu(cornerCell.querySelector('.tbl-corner-btn') || cornerCell); return; }
    // Single click edits a cell; skip if it ended a text drag, cross-block selection, or Shift extension.
    const cellEl = target.closest && target.closest('th[data-r], td[data-r]');
    if (cellEl && !shiftKey){
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && bodyHasSelection(sel)) return;
      const r = Number(cellEl.dataset.r), c = Number(cellEl.dataset.c);
      const d = cellDiv(r, c);
      if (state.editing && state.editing.r === r && state.editing.c === c && target.closest('.tbl-cell') === d) return;
      if (state.editing) blurCell();
      focusCell(r, c, 'end');
    }
  }

  function bodyHasSelection(sel){
    try {
      const root = wrap.closest('.mde-body') || document.body;
      return !!(sel.anchorNode && root.contains(sel.anchorNode) && sel.focusNode && root.contains(sel.focusNode));
    } catch (err){ return false; }
  }

  gridWrap.addEventListener('contextmenu', (e) => {
    if (ctx.mode() !== 'edit') return;
    const colhead = e.target.closest && e.target.closest('.tbl-colhead');
    if (colhead){
      e.preventDefault();
      const c = Number(colhead.dataset.col);
      selectBlock('col', c);
      openColMenu(c, colhead);
      return;
    }
    const rowhead = e.target.closest && e.target.closest('.tbl-rowhead');
    if (rowhead && rowhead.dataset.row != null){
      e.preventDefault();
      const r = Number(rowhead.dataset.row);
      selectBlock('row', r);
      openRowMenu(r, rowhead);
      return;
    }
    const cellEl = e.target.closest && e.target.closest('th[data-r], td[data-r]');
    if (!cellEl) return;
    e.preventDefault();
    const r = Number(cellEl.dataset.r), c = Number(cellEl.dataset.c);
    if (state.editing) blurCell();
    const rect = currentRect();
    const inside = !!state.range && r >= rect.r1 && r <= rect.r2 && c >= rect.c1 && c <= rect.c2;
    if (!inside){
      state.range = null;
      state.blockSel = null;
      state.sel = { r, c };
      state.anchor = { r, c };
      paintSelection();
    }
    gridWrap.focus({ preventScroll: true });
    openTableMenu(cellEl, r === 0 ? '表头 · ' + colName(c) + ' 列' : '第 ' + (r + 1) + ' 行 · ' + colName(c) + ' 列');
  });

  gridWrap.addEventListener('input', (e) => {
    if (ctx.mode() !== 'edit') return;
    const d = e.target.closest && e.target.closest('.tbl-cell');
    if (!d || !state.editing) return;
    if (e.isComposing || state.composing) return;
    syncEditingCell(d);
  });

  gridWrap.addEventListener('compositionstart', () => { state.composing = true; });
  gridWrap.addEventListener('compositionend', (e) => {
    state.composing = false;
    if (!state.editing) return;
    const d = e.target.closest && e.target.closest('.tbl-cell');
    if (!d) return;
    syncEditingCell(d);
  });

  gridWrap.addEventListener('focusout', (e) => {
    if (!state.editing) return;
    const t = e.target;
    if (!t.classList || !t.classList.contains('tbl-cell')) return;
    const cur = cellDiv(state.editing.r, state.editing.c);
    if (t === cur) blurCell();
  });

  gridWrap.addEventListener('paste', (e) => {
    if (ctx.mode() !== 'edit') return;
    const text = (e.clipboardData && e.clipboardData.getData) ? e.clipboardData.getData('text/plain') : '';
    if (!text) return;
    if (/[\t\r\n]/.test(text)){
      e.preventDefault();
      applyTSV(text, state.sel.r, state.sel.c);
    }
  });

  gridWrap.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (ctx.mode() !== 'edit') return;
    if ((e.ctrlKey || e.metaKey) || e.altKey) return; // Leave undo/copy to document-level or browser handling.

    const target = e.target;
    const d = target.closest && target.closest('.tbl-cell');

    if (state.editing && d){
      const { r, c } = state.editing;
      const cur = cellDiv(r, c);
      if (!cur) return;

      if (e.key === 'Tab'){
        e.preventDefault();
        blurCell();
        if (e.shiftKey){
          if (r === 0 && c === 0) { focusCell(0, 0, 'start'); return; }
          moveCell(r, c - 1, 'end', false);
        } else {
          moveCell(r, c + 1, 'start', true);
        }
        return;
      }
      if (e.key === 'Enter'){
        // Cell soft break: Markdown table rows cannot contain raw newlines, so serialize as `<br>`.
        e.preventDefault();
        if (insertCellLineBreak(cur)) syncEditingCell(cur);
        return;
      }
      if (e.key === 'Escape'){
        e.preventDefault();
        blurCell();
        cur.blur();
        gridWrap.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'ArrowUp'){
        if (caretTextAround(cur).before.includes('\n')) return; // Stay within the cell's previous soft line first.
        if (r === 0) return;
        e.preventDefault(); blurCell(); moveCell(r - 1, c, 'end', false); return;
      }
      if (e.key === 'ArrowDown'){
        if (caretTextAround(cur).after.includes('\n')) return; // Stay within the cell's next soft line first.
        if (r >= totalRows() - 1) return;
        e.preventDefault(); blurCell(); moveCell(r + 1, c, 'end', false); return;
      }
      if (e.key === 'ArrowLeft' && caretAtStart(cur)){
        e.preventDefault(); blurCell();
        if (c > 0) moveCell(r, c - 1, 'end', false);
        else if (r > 0) moveCell(r - 1, cols() - 1, 'end', false);
        return;
      }
      if (e.key === 'ArrowRight' && caretAtEnd(cur)){
        e.preventDefault(); blurCell();
        if (c < cols() - 1) moveCell(r, c + 1, 'start', false);
        else if (r < totalRows() - 1) moveCell(r + 1, 0, 'start', false);
        return;
      }
      if (e.key === 'Backspace' && caretAtStart(cur) && getCell(r, c) === '' && !state.range){
        e.preventDefault(); blurCell();
        if (c > 0) moveCell(r, c - 1, 'end', false);
        else if (r > 0) moveCell(r - 1, cols() - 1, 'end', false);
        else focusCell(r, c, 'start');
        return;
      }
      return;
    }

    // Non-editing mode: row/column selection, Enter insert at the trailing row/column, Delete clears cells.
    const isButton = target && target.closest && target.closest('button');
    if (!isButton && e.key === 'Enter' && state.blockSel){
      e.preventDefault();
      if (state.blockSel.type === 'row') insertRowAt(state.blockSel.index + 1);
      else insertColAt(state.blockSel.index + 1);
      return;
    }
    if (!isButton && e.key === 'Escape' && (state.range || state.blockSel)){
      e.preventDefault();
      state.range = null;
      state.blockSel = null;
      paintSelection();
      return;
    }
    if (!isButton && (e.key === 'Delete' || e.key === 'Backspace') && state.range){
      e.preventDefault();
      clearRect(state.range);
    }
  });

  renderGrid();
  return wrap;
}