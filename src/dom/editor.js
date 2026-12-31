/**
 * Editor assembly and interaction layer.
 * Owns the single `.mde` tree, delegated events, block DOM cache, cross-block
 * selection, inline editors, history/outline sync, and host callbacks.
 */

import { mkBlock, cloneDoc, TEXT_BLOCK_TYPES, nextId } from '../core/model.js';
import { parseDoc, reparseBlock } from '../core/block-parser.js';
import { serializeDoc, serializeBlockContent } from '../core/serializer.js';
import { parseInline, serializeInline } from '../core/inline-parser.js';
import { createHistory, COALESCE_KINDS } from '../core/history.js';
import * as tx from '../core/transaction.js';
import { createTable } from '../core/table-ops.js';
import { matchInputRule, filterSlashCommands, BLOCK_TYPE_LABELS } from '../core/registry.js';
import {
  inlineToDOM, renderMathHTML, serializeInlineDOM, serializeFragment, visibleOffsetAt, visibleLength,
  setCaretVisibleOffset, domPointAtVisibleOffset, isCaretAtStart, isCaretAtEnd, splitAtCaret, visibleLengthFromMd, applyEqrefDisplay,
  formatMathError,
} from './inline-view.js';
import { openPopupMenu, closePopup } from './overlay.js';
import { blockIconSVG, blockIconLabel } from './block-icons.js';
import { buildCaretTex, mapPreviewClickToCaret } from '../features/math-caret.js';
import { buildTextBlockView, buildHrBlockView, applyQuoteChrome, quoteDepth, blockMarkerText } from '../blocks/text-blocks.js';
import { buildCodeBlockView, autosizeCode, refreshCodeHighlight } from '../blocks/code.js';
import { buildMathBlockView } from '../blocks/math.js';
import { buildTableBlockView } from '../features/table-editor.js';
import { buildExcalidrawBlockView } from '../blocks/excalidraw.js';
import {
  parseMathMeta, numericTagValue, nextFormulaNumber, addFormulaTag, addFormulaLabel, removeFormulaTags,
  planRenumberTags, buildMathIndex, resolveEqref as resolveEqrefLabel, nextLabelName,
} from '../features/math-numbering.js';

const SLASH_TEXT_FIELDS = {
  heading1: { type: 'heading', level: 1 },
  heading2: { type: 'heading', level: 2 },
  heading3: { type: 'heading', level: 3 },
  paragraph: { type: 'paragraph' },
  'unordered-list': { type: 'list', marker: '-', ordered: false, indent: 0 },
  'ordered-list': { type: 'list', marker: '1.', ordered: true, indent: 0 },
  task: { type: 'task', marker: '-', checked: false, indent: 0 },
  quote: { type: 'quote' },
};

function emptyScene(){
  return {
    type: 'excalidraw',
    version: 2,
    source: 'BeaSense',
    elements: [],
    appState: { viewBackgroundColor: '#ffffff', gridSize: 20 },
    files: {},
  };
}

function makeDiv(cls){
  const d = document.createElement('div');
  if (cls) d.className = cls;
  return d;
}

/**
 * createEditor(hostEl, options) → handle
 * options: value, mode('edit'|'read'), placeholder, renderers:{katex},
 *          onInput(md), onChange({md,source}), onBlur(md), onMode(mode),
 *          onOutline(blocks), onReady(handle), historyLimit
 */
export function createEditor(hostEl, options){
  if (!hostEl) throw new Error('createEditor: hostEl required');
  const opts = options || {};
  const doc = parseDoc(opts.value == null ? '' : String(opts.value));
  const domToken = 'mde-' + Math.random().toString(36).slice(2, 10);
  const state = {
    mode: opts.mode === 'read' ? 'read' : 'edit',
    activeId: null,
    slash: null,
    composing: false,
    histTimer: 0,
    destroyed: false,
    renderers: opts.renderers || {},
    // Edge caret beside standalone containers: { blockId, side:'before'|'after', selected:boolean }
    edge: null,
  };
  let edgeCaretEl = null;
  let lastContextBlockId = null;

  const root = makeDiv('mde');
  root.dataset.domToken = domToken;
  if (state.mode === 'read') root.classList.add('is-read');
  const scroll = makeDiv('mde-scroll');
  const bodyEl = makeDiv('mde-body');
  bodyEl.setAttribute('role', 'textbox');
  bodyEl.setAttribute('aria-multiline', 'true');
  bodyEl.setAttribute('aria-label', 'Markdown 编辑器');
  bodyEl.tabIndex = -1;
  bodyEl.dataset.placeholder = opts.placeholder || '开始输入…';
  scroll.appendChild(bodyEl);
  root.appendChild(scroll);
  hostEl.appendChild(root);

  const history = createHistory({
    limit: opts.historyLimit || 120,
    capture: () => cloneDoc(doc),
    restore: (snap) => {
      // Clone snapshots so undo/redo restores never mutate stored history entries.
      const copy = cloneDoc(snap);
      doc.blocks = copy.blocks;
      doc.trailing = copy.trailing;
      doc.meta = copy.meta || {};
      state.activeId = null;
      renderAll();
    },
    key: (snap) => serializeDoc(snap),
  });

  /* ---------------- Queries and notifications ---------------- */

  const getValue = () => serializeDoc(doc);
  const isActive = (b) => state.activeId === b.id && state.mode === 'edit';

  // Block DOM cache: avoids repeated attribute queries during keyboard and pointer flows.
  const blockElCache = new Map();
  function getBlockEl(id){
    if (!id) return null;
    const cached = blockElCache.get(id);
    if (cached && bodyEl.contains(cached)) return cached;
    if (cached) blockElCache.delete(id);
    const el = bodyEl.querySelector('.blk[data-id="' + id + '"]');
    if (el) blockElCache.set(id, el);
    return el;
  }

  // Math index cache: rebuilt only after the document or a block DOM changes.
  let mathIndexCache = null;
  function getMathIndex(){
    if (!mathIndexCache) mathIndexCache = buildMathIndex(doc.blocks);
    return mathIndexCache;
  }
  function invalidateMathIndex(){ mathIndexCache = null; }

  /* ---------------- Container edge caret and whole-block selection ---------------- */

  function containerBoxOf(blkEl){
    if (!blkEl) return null;
    return blkEl.querySelector(':scope > .tbl-box, :scope > .blk-math, :scope > .blk-code-wrap, :scope > .blk-ex-wrap, :scope > .blk-raw, :scope > .blk-hr') || blkEl;
  }

  function ensureEdgeCaretEl(){
    if (!edgeCaretEl){
      edgeCaretEl = document.createElement('div');
      edgeCaretEl.className = 'mde-edge-caret';
      edgeCaretEl.tabIndex = -1;
      edgeCaretEl.contentEditable = 'true';
      edgeCaretEl.spellcheck = false;
      edgeCaretEl.setAttribute('role', 'presentation');
      edgeCaretEl.setAttribute('aria-hidden', 'true');
      edgeCaretEl.setAttribute('data-gramm', 'false');
      edgeCaretEl.hidden = true;
      edgeCaretEl.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); edgeCaretEl.focus({ preventScroll: true }); });
      // Typing at a container boundary (including IME) creates a paragraph on that side and routes input into it.
      edgeCaretEl.addEventListener('input', () => {
        if (!state.edge){ edgeCaretEl.textContent = ''; return; }
        const text = String(edgeCaretEl.textContent || '').replace(/[\u200b\r\n]+/g, ' ').slice(0, 4096);
        edgeCaretEl.textContent = '';
        if (!text) return;
        if (state.edge.selected) deleteEdgeBlock(text);
        else {
          const idx = tx.blockIndex(doc, state.edge.blockId);
          if (idx < 0) return;
          createParagraphAt(state.edge.side === 'before' ? idx : idx + 1, text);
        }
      });
    }
    if (edgeCaretEl.parentNode !== bodyEl) bodyEl.appendChild(edgeCaretEl);
    return edgeCaretEl;
  }

  function clearEdgeCaret(){
    if (state.edge){
      const old = getBlockEl(state.edge.blockId);
      if (old) old.classList.remove('is-block-selected');
      state.edge = null;
    }
    if (edgeCaretEl){
      edgeCaretEl.textContent = '';
      edgeCaretEl.hidden = true;
      edgeCaretEl.classList.remove('is-selected');
      edgeCaretEl.style.opacity = '';
      edgeCaretEl.style.pointerEvents = '';
      if (document.activeElement === edgeCaretEl) edgeCaretEl.blur();
    }
  }

  function positionEdgeCaret(){
    if (!state.edge) return;
    const blkEl = getBlockEl(state.edge.blockId);
    if (!blkEl){ clearEdgeCaret(); return; }
    const box = containerBoxOf(blkEl);
    const r = box.getBoundingClientRect();
    const br = bodyEl.getBoundingClientRect();
    const h = Math.max(18, Math.round(r.height));
    const top = r.top - br.top + (r.height - h) / 2;
    const left = state.edge.side === 'before' ? (r.left - br.left - 3) : (r.right - br.left + 1);
    if (edgeCaretEl){
      edgeCaretEl.style.left = Math.round(left) + 'px';
      edgeCaretEl.style.top = Math.round(top) + 'px';
      edgeCaretEl.style.height = h + 'px';
    }
  }

  function setEdgeCaret(blockId, side, opts){
    if (state.mode !== 'edit') return false;
    const b = tx.findBlock(doc, blockId);
    if (!b || TEXT_BLOCK_TYPES.has(b.type)) return false;
    if (state.activeId) blurActive(true);
    closeSlash();
    const prev = state.edge && getBlockEl(state.edge.blockId);
    if (prev) prev.classList.remove('is-block-selected');
    const selected = !!(opts && opts.selected);
    lastContextBlockId = blockId;
    state.edge = { blockId, side: side === 'before' ? 'before' : 'after', selected };
    const el = ensureEdgeCaretEl();
    el.textContent = '';
    const blkEl = getBlockEl(blockId);
    if (!blkEl){ state.edge = null; el.hidden = true; return false; }
    el.hidden = false;
    el.classList.toggle('is-selected', selected);
    el.style.opacity = selected ? '0' : '';
    el.style.pointerEvents = selected ? 'none' : '';
    blkEl.classList.toggle('is-block-selected', selected);
    positionEdgeCaret();
    try { el.focus({ preventScroll: true }); } catch (err){ el.focus(); }
    return true;
  }

  function setEdgeSelected(selected){
    if (!state.edge) return;
    state.edge.selected = !!selected;
    const blkEl = getBlockEl(state.edge.blockId);
    if (blkEl) blkEl.classList.toggle('is-block-selected', !!selected);
    if (edgeCaretEl){
      edgeCaretEl.classList.toggle('is-selected', !!selected);
      edgeCaretEl.style.opacity = selected ? '0' : '';
      edgeCaretEl.style.pointerEvents = selected ? 'none' : '';
    }
  }

  function createParagraphAt(at, typed){
    const md = typed == null || typed === '' ? '' : serializeInline([{ type: 'text', text: String(typed) }]);
    const nb = mkBlock('paragraph', { md, inlines: md ? parseInline(md) : [] });
    tx.insertBlock(doc, Math.max(0, Math.min(doc.blocks.length, at)), nb);
    renderAll();
    state.activeId = nb.id;
    const nw = replaceBlockDom(nb);
    if (nw){
      const textEl = nw.querySelector('.blk-text');
      if (textEl){
        textEl.contentEditable = 'true';
        textEl.focus();
        setCaretVisibleOffset(textEl, visibleLength(textEl));
      }
    }
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
    return nb;
  }

  /** Delete the container at the active boundary/selection; non-empty `typed` replaces it with a paragraph. */
  function deleteEdgeBlock(typed){
    if (!state.edge) return false;
    const b = tx.findBlock(doc, state.edge.blockId);
    if (!b) return false;
    const idx = tx.blockIndex(doc, b.id);
    flushPendingType();
    tx.removeBlockAt(doc, idx);
    closeSlash();
    if (typed != null){
      createParagraphAt(idx, typed);
      return true;
    }
    if (!doc.blocks.length){
      const nb = mkBlock('paragraph', { md: '', inlines: [] });
      tx.insertBlock(doc, 0, nb);
      renderAll();
      pushHistoryNow('structure');
      emit('user');
      refreshOutline();
      activateBlock(nb.id, 0);
      return true;
    }
    const prev = idx - 1 >= 0 ? doc.blocks[idx - 1] : null;
    const next = doc.blocks[idx] || null;
    renderAll();
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
    if (prev && TEXT_BLOCK_TYPES.has(prev.type)) activateBlock(prev.id, null);
    else if (next && TEXT_BLOCK_TYPES.has(next.type)) activateBlock(next.id, 0);
    else if (prev) setEdgeCaret(prev.id, 'after');
    else if (next) setEdgeCaret(next.id, 'before');
    return true;
  }

  function moveEdgeVertically(dir){
    if (!state.edge) return;
    const idx = tx.blockIndex(doc, state.edge.blockId);
    if (idx < 0) return;
    const j = idx + dir;
    if (j < 0 || j >= doc.blocks.length) return;
    const nb = doc.blocks[j];
    if (TEXT_BLOCK_TYPES.has(nb.type)) activateBlock(nb.id, dir > 0 ? 0 : null);
    else setEdgeCaret(nb.id, dir > 0 ? 'before' : 'after');
  }

  function handleEdgeKeyDown(e){
    if (!state.edge) return;
    const edge = state.edge;
    const key = e.key;
    if (e.isComposing || e.keyCode === 229){ e.preventDefault(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === 'Home' || key === 'End')){
      e.preventDefault();
      if (e.shiftKey){
        const blocks = doc.blocks;
        if (blocks.length){
          const toEnd = key === 'End';
          const target = toEnd ? blocks[blocks.length - 1] : blocks[0];
          const ep = docEdgeEndpoint(target, toEnd);
          if (ep){
            keyboardSel = {
              anchor: { kind: 'boundary', blockId: edge.blockId, side: edge.side },
              focus: ep,
              focusBlockId: target.id,
            };
            applyKeyboardSelection();
          }
        }
      } else {
        keyboardSel = null;
        moveToDocEdge(key === 'End');
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return; // Leave undo/redo to the global handler.
    const shift = e.shiftKey;
    if (shift && (key === 'ArrowLeft' || key === 'ArrowRight')){
      e.preventDefault();
      if (!edge.selected && ((edge.side === 'after' && key === 'ArrowLeft') || (edge.side === 'before' && key === 'ArrowRight'))){
        setEdgeSelected(true);
      }
      return;
    }
    if (key === 'Escape'){
      e.preventDefault();
      if (edge.selected) setEdgeSelected(false);
      else { clearEdgeCaret(); try { bodyEl.focus({ preventScroll: true }); } catch (err){} }
      return;
    }
    if (key === 'Backspace' || key === 'Delete'){
      e.preventDefault();
      e.stopPropagation();
      if (edge.selected){ deleteEdgeBlock(null); return; }
      const idx = tx.blockIndex(doc, edge.blockId);
      if (key === 'Backspace'){
        // Backspace from the container's right edge selects the whole container first; a second press deletes it.
        if (edge.side === 'after'){ setEdgeSelected(true); return; }
        const prev = idx > 0 ? doc.blocks[idx - 1] : null;
        if (!prev) return;
        if (TEXT_BLOCK_TYPES.has(prev.type)) activateBlock(prev.id, null);
        else setEdgeCaret(prev.id, 'after');
      } else {
        // Delete from the container's left edge follows the same select-then-delete behavior.
        if (edge.side === 'before'){ setEdgeSelected(true); return; }
        const next = idx >= 0 && idx < doc.blocks.length - 1 ? doc.blocks[idx + 1] : null;
        if (!next) return;
        if (TEXT_BLOCK_TYPES.has(next.type)) activateBlock(next.id, 0);
        else setEdgeCaret(next.id, 'before');
      }
      return;
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight'){
      e.preventDefault();
      const idx = tx.blockIndex(doc, edge.blockId);
      if (edge.selected){
        setEdgeSelected(false);
        if (key === 'ArrowLeft'){
          setEdgeCaret(edge.blockId, 'before');
        } else {
          const next = idx >= 0 && idx < doc.blocks.length - 1 ? doc.blocks[idx + 1] : null;
          if (next){
            if (TEXT_BLOCK_TYPES.has(next.type)) activateBlock(next.id, 0);
            else setEdgeCaret(next.id, 'before');
          } else setEdgeCaret(edge.blockId, 'after');
        }
        return;
      }
      if (key === 'ArrowRight'){
        if (edge.side === 'before'){ setEdgeCaret(edge.blockId, 'after'); return; }
        const next = idx >= 0 && idx < doc.blocks.length - 1 ? doc.blocks[idx + 1] : null;
        if (!next) return;
        if (TEXT_BLOCK_TYPES.has(next.type)) activateBlock(next.id, 0);
        else setEdgeCaret(next.id, 'before');
      } else {
        if (edge.side === 'after'){ setEdgeCaret(edge.blockId, 'before'); return; }
        const prev = idx > 0 ? doc.blocks[idx - 1] : null;
        if (!prev) return;
        if (TEXT_BLOCK_TYPES.has(prev.type)) activateBlock(prev.id, null);
        else setEdgeCaret(prev.id, 'after');
      }
      return;
    }
    if (key === 'ArrowUp' || key === 'ArrowDown'){
      e.preventDefault();
      const dir = key === 'ArrowDown' ? 1 : -1;
      if (shift && !edge.selected && !e.ctrlKey && !e.metaKey && !e.altKey){
        const nb = neighborBlockAny(edge.blockId, dir);
        if (nb){
          keyboardSel = { anchor: { kind: 'boundary', blockId: edge.blockId, side: edge.side }, focusBlockId: nb.id };
          applyKeyboardSelection();
        }
        return;
      }
      if (!edge.selected) moveEdgeVertically(dir);
      return;
    }
    if (key === 'Enter'){
      e.preventDefault();
      if (edge.selected) deleteEdgeBlock('');
      else {
        const idx = tx.blockIndex(doc, edge.blockId);
        createParagraphAt(edge.side === 'before' ? idx : idx + 1, '');
      }
      return;
    }
    // Printable input is handled by the contenteditable input event (IME-compatible).
  }

  function emit(source){
    if (state.destroyed) return;
    const md = getValue();
    if (source === 'user' && typeof opts.onInput === 'function') opts.onInput(md);
    if (typeof opts.onChange === 'function') opts.onChange({ md, source });
  }

  function refreshOutline(){
    if (typeof opts.onOutline === 'function'){
      try { opts.onOutline(doc.blocks.map(b => ({ id: b.id, type: b.type, level: b.level || 1, md: b.md || b.tex || '' }))); } catch (e){/* Host callback errors must not break editing. */}
    }
  }

  function refreshEmpty(){
    bodyEl.classList.toggle('is-empty', !doc.blocks.length);
  }

  function orderedNumberFor(b){
    if (b.type !== 'list' || !b.ordered) return 0;
    let n = 1;
    const idx = tx.blockIndex(doc, b.id);
    for (let i = idx - 1; i >= 0; i--){
      const p = doc.blocks[i];
      if (p.type === 'list' && p.ordered && (p.indent || 0) === (b.indent || 0)) n++;
      else break;
    }
    return n;
  }

  /* ---------------- History ---------------- */

  function notifyHistory(){
    if (state.destroyed) return;
    if (typeof opts.onHistory === 'function'){
      try {
        opts.onHistory({
          canUndo: history.canUndo(),
          canRedo: history.canRedo(),
          size: history.size(),
          position: history.position(),
        });
      } catch (e){/* Host callback errors must not break editing. */ }
    }
  }

  function flushPendingType(){
    if (state.histTimer){
      clearTimeout(state.histTimer);
      state.histTimer = 0;
      history.push('type');
      notifyHistory();
    }
  }

  function pushHistoryNow(kind){
    if (state.destroyed) return;
    flushPendingType();
    history.push(kind || 'structure');
    notifyHistory();
  }

  /** Coalesce continuous typing into one step after 500ms idle; each keystroke resets the timer. */
  function scheduleHistory(kind){
    if (state.destroyed) return;
    if (state.histTimer) clearTimeout(state.histTimer);
    const delay = kind === 'type' ? Math.max(0, (COALESCE_KINDS.type || 600) - 100) : 0;
    state.histTimer = setTimeout(() => {
      state.histTimer = 0;
      if (!state.destroyed){
        history.push(kind || 'type');
        notifyHistory();
      }
    }, delay);
  }

  /* ---------------- Block construction ---------------- */

  function buildGutter(b){
    const g = makeDiv('blk-gutter');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'blk-handle';
    const typeLabel = blockIconLabel(b);
    btn.title = '块操作 · ' + typeLabel;
    btn.setAttribute('aria-label', '块操作 · ' + typeLabel);
    btn.innerHTML = blockIconSVG(b);
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openBlockMenu(b, btn);
    });
    g.appendChild(btn);
    return g;
  }

  /* ---------------- Equation numbering and label refs ---------------- */

  function resolveEqref(label){
    return resolveEqrefLabel(getMathIndex(), label);
  }

  function refreshEqrefs(){
    const idx = getMathIndex();
    bodyEl.querySelectorAll('.mde-eqref').forEach((el) => {
      const label = el.dataset.label || '';
      applyEqrefDisplay(el, label, resolveEqrefLabel(idx, label));
    });
  }

  function copyText(text){
    const fallback = () => {
      try {
        const t = document.createElement('textarea');
        t.value = text;
        t.setAttribute('readonly', '');
        t.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(t);
        t.select();
        const ok = document.execCommand && document.execCommand('copy');
        t.remove();
        return !!ok;
      } catch (e){ return false; }
    };
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).catch(() => fallback());
      return true;
    }
    return fallback();
  }

  function jumpToFormula(label){
    const idx = getMathIndex();
    const r = resolveEqrefLabel(idx, label);
    if ((r.state !== 'ok' && r.state !== 'unnumbered') || !r.blockId) return false;
    if (state.activeId) blurActive(false);
    closeSlash();
    const target = getBlockEl(r.blockId);
    if (!target) return false;
    if (target.scrollIntoView) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.remove('is-ref-target');
    void target.offsetWidth;
    target.classList.add('is-ref-target');
    setTimeout(() => {
      if (target.isConnected) target.classList.remove('is-ref-target');
    }, 1250);
    return true;
  }

  /** Rewrite a math block's TeX and refresh its DOM, refs, history, and output. */
  function applyMathTex(b, tex){
    const cur = tx.findBlock(doc, b.id);
    if (!cur || cur.type !== 'math-block') return false;
    const next = tex == null ? '' : String(tex);
    if ((cur.tex || '') === next) return false;
    if (state.activeId) blurActive(true);
    tx.updateMathBlock(doc, cur.id, next, cur.multiline);
    replaceBlockDom(cur);
    refreshEqrefs();
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
    return true;
  }

  function renumberAllMath(){
    const updates = planRenumberTags(doc.blocks);
    if (!updates.length) return 0;
    if (state.activeId) blurActive(true);
    const byId = new Map(updates.map(u => [u.blockId, u.tex]));
    for (const b of doc.blocks){
      if (b.type === 'math-block' && byId.has(b.id)){
        tx.updateMathBlock(doc, b.id, byId.get(b.id), b.multiline);
      }
    }
    for (const u of updates){
      const cur = tx.findBlock(doc, u.blockId);
      if (cur) replaceBlockDom(cur);
    }
    refreshEqrefs();
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
    return updates.length;
  }

  function openMathNumberMenu(b, clientX, clientY){
    const cur = tx.findBlock(doc, b.id);
    if (!cur || cur.type !== 'math-block') return;
    if (state.mode !== 'edit') return;
    if (state.activeId) blurActive(false);
    closeSlash();
    const tex = cur.tex || '';
    const meta = parseMathMeta(tex);
    const numericTags = meta.tags.filter(t => numericTagValue(t.value) != null);
    const hasConflict = /\\(?:notag|nonumber)\b/.test(tex);
    const items = [];

    if (!meta.tags.length){
      const nextNo = nextFormulaNumber(doc.blocks);
      items.push({
        label: hasConflict ? '生成编号并移除冲突标记' : '生成编号',
        badge: '#',
        hint: '(' + nextNo + ')',
        run: () => applyMathTex(cur, addFormulaTag(cur.tex || '', nextNo)),
      });
    } else {
      items.push({
        label: '移除编号',
        badge: '×',
        hint: '(' + meta.tags[0].value.trim() + ')',
        run: () => applyMathTex(cur, removeFormulaTags(cur.tex || '')),
      });
    }

    const labelNames = [];
    for (const lab of meta.labels){
      if (lab.name && !labelNames.includes(lab.name)) labelNames.push(lab.name);
    }
    if (labelNames.length){
      for (const name of labelNames){
        items.push({
          label: '复制 \\eqref{' + name + '}',
          badge: '⧉',
          run: () => copyText('\\eqref{' + name + '}'),
        });
      }
    } else {
      const auto = nextLabelName(doc.blocks);
      items.push({
        label: '添加标签',
        badge: '#',
        hint: '\\label{' + auto + '}',
        run: () => applyMathTex(cur, addFormulaLabel(cur.tex || '', auto)),
      });
    }

    // Document-wide renumbering is offered when any numeric \tag exists.
    let numberedFormulas = 0;
    for (const blk of doc.blocks){
      if (blk.type !== 'math-block') continue;
      if (parseMathMeta(blk.tex).tags.some(t => numericTagValue(t.value) != null)) numberedFormulas++;
    }
    if (numberedFormulas){
      items.push({ sep: true });
      items.push({
        label: '重排全文编号',
        badge: '↕',
        hint: '1..' + numberedFormulas,
        run: () => renumberAllMath(),
      });
    }

    openPopupMenu({
      rect: { left: clientX, right: clientX, top: clientY - 2, bottom: clientY - 2 },
      title: '公式',
      className: 'mde-math-menu',
      items,
    });
  }

  function onBodyContextMenu(e){
    if (state.mode !== 'edit') return;
    const target = e.target;
    if (!target || !target.closest) return;
    if (target.closest('textarea, input, .blk-math-suggest')) return;
    const blkEl = target.closest('.blk-mathblock');
    if (!blkEl) return;
    if (blkEl.querySelector('.blk-math-edit')) return;
    const b = tx.findBlock(doc, blkEl.dataset.id);
    if (!b || b.type !== 'math-block') return;
    e.preventDefault();
    e.stopPropagation();
    openMathNumberMenu(b, e.clientX, e.clientY);
  }

  const ctx = {
    get renderers(){ return state.renderers; },
    mode: () => state.mode,
    active: (b) => isActive(b),
    gutter: buildGutter,
    resolveEqref,
    refreshEqrefs,
    commit: (b, kind) => {
      emit('user');
      pushHistoryNow(kind || 'structure');
      refreshOutline();
    },
    updateMath: (b, tex, multiline) => {
      invalidateMathIndex();
      return tx.updateMathBlock(doc, b.id, tex, multiline);
    },
    updateTable: (b, updater) => tx.updateTable(doc, b.id, updater),
    convertMathToInline: (b, tex) => {
      flushPendingType();
      const clean = String(tex == null ? '' : tex).trim().replace(/\s*\n\s*/g, ' ');
      const md = clean ? '$' + clean + '$' : '';
      replaceBlockFields(b, { type: 'paragraph', md, inlines: parseInline(md) });
      state.activeId = b.id;
      rerenderActive(b, 'end');
      pushHistoryNow('structure');
      emit('user');
      refreshOutline();
      // After a block math fence drops to `$`, immediately open inline math editing.
      if (clean){
        const blkEl = getBlockEl(b.id);
        const textEl = blkEl && blkEl.querySelector('.blk-text');
        const wrap = textEl && textEl.querySelector('.mnode');
        if (textEl && wrap) openInlineMath(b, textEl, wrap, null);
      }
    },
    // Code fence downgrade: inline-code paragraph or plain paragraph.
    degradeCode: (b, mode) => {
      flushPendingType();
      // Collapse trailing newlines to a space so downgraded paragraphs contain no raw line breaks.
      const code = (b.code == null ? '' : String(b.code)).replace(/\r?\n/g, ' ').replace(/\s+$/, '');
      const md = mode === 'inline'
        ? serializeInline([{ type: 'code-inline', code }])
        : serializeInline([{ type: 'text', text: code }]);
      replaceBlockFields(b, { type: 'paragraph', md, inlines: parseInline(md) });
      state.activeId = b.id;
      rerenderActive(b, 'end');
      pushHistoryNow('structure');
      emit('user');
      refreshOutline();
    },
    // Empty math fence becomes a plain paragraph keeping the raw TeX text.
    convertMathToPlain: (b, tex) => {
      flushPendingType();
      const md = serializeInline([{ type: 'text', text: String(tex == null ? '' : tex) }]);
      replaceBlockFields(b, { type: 'paragraph', md, inlines: parseInline(md) });
      state.activeId = b.id;
      rerenderActive(b, 'end');
      pushHistoryNow('structure');
      emit('user');
      refreshOutline();
    },
    scheduleHistory: (kind) => scheduleHistory(kind),
    notifyUser: () => emit('user'),
    pushHistory: (kind) => pushHistoryNow(kind),
    flushHistory: () => flushPendingType(),
    undo: () => undo(),
    redo: () => redo(),
    handleSelectAll: (ev) => handleSelectAllShortcut(ev),
  };

  function buildRawBlockView(b){
    const wrap = makeDiv('blk blk-htmlblock');
    wrap.dataset.id = b.id;
    wrap.dataset.blockType = b.type;
    wrap.appendChild(buildGutter(b));
    const pre = document.createElement('pre');
    pre.className = 'blk-raw';
    pre.textContent = b.md == null ? (b.source && b.source.raw) || '' : String(b.md);
    wrap.appendChild(pre);
    return wrap;
  }

  function buildBlockEl(b){
    let el;
    if (TEXT_BLOCK_TYPES.has(b.type)) el = buildTextBlockView(ctx, b, orderedNumberFor(b));
    else {
      switch (b.type){
        case 'code': el = buildCodeBlockView(ctx, b); break;
        case 'math-block': el = buildMathBlockView(ctx, b); break;
        case 'table': el = buildTableBlockView(ctx, b); break;
        case 'excalidraw': el = buildExcalidrawBlockView(ctx, b); break;
        case 'hr': el = buildHrBlockView(ctx, b); break;
        default: el = buildRawBlockView(b); break;
      }
    }
    if (b && b.id) blockElCache.set(b.id, el);
    return el;
  }

  /** Nest consecutive quote blocks by depth so outer quote lines wrap inner and following outer lines. */
  function buildQuoteGroup(blocks){
    const group = document.createElement('div');
    group.className = 'blk-quote-group';
    const layers = [];
    for (const b of blocks){
      const depth = quoteDepth(b);
      while (layers.length > depth) layers.pop();
      while (layers.length < depth){
        const lvl = layers.length + 1;
        const layer = document.createElement('div');
        layer.className = 'blk-quote-layer ' + (lvl % 2 === 1 ? 'blk-quote-layer-a' : 'blk-quote-layer-b');
        layer.dataset.quoteDepth = String(lvl);
        if (layers.length) layers[layers.length - 1].appendChild(layer);
        else group.appendChild(layer);
        layers.push(layer);
      }
      layers[depth - 1].appendChild(buildBlockEl(b));
    }
    return group;
  }

  function renderAll(){
    setProgramBodyEditable(false);
    blockElCache.clear();
    invalidateMathIndex();
    const frag = document.createDocumentFragment();
    let i = 0;
    while (i < doc.blocks.length){
      const b = doc.blocks[i];
      if (b.type === 'quote'){
        let j = i + 1;
        while (j < doc.blocks.length && doc.blocks[j].type === 'quote') j++;
        frag.appendChild(buildQuoteGroup(doc.blocks.slice(i, j)));
        i = j;
        continue;
      }
      frag.appendChild(buildBlockEl(b));
      i++;
    }
    bodyEl.innerHTML = '';
    selectedEditIds = new Set();
    pendingTextClick = null;
    keyboardSel = null;
    dragSel = null;
    mouseDrag = null;
    selBandEl = null;
    if (state.edge){
      state.edge = null;
    }
    if (edgeCaretEl){
      edgeCaretEl.textContent = '';
      edgeCaretEl.hidden = true;
      edgeCaretEl.classList.remove('is-selected');
      edgeCaretEl.style.opacity = '';
      edgeCaretEl.style.pointerEvents = '';
    }
    bodyEl.appendChild(frag);
    if (edgeCaretEl) bodyEl.appendChild(edgeCaretEl);
    refreshEmpty();
    refreshOutline();
  }

  function replaceBlockDom(b){
    const old = getBlockEl(b.id);
    if (!old) return null;
    invalidateMathIndex();
    // Quote depth changes require rebuilding the surrounding quote groups.
    if (b.type === 'quote' || old.closest('.blk-quote-group')){
      renderAll();
      return getBlockEl(b.id);
    }
    const nw = buildBlockEl(b);
    old.replaceWith(nw);
    blockElCache.set(b.id, nw);
    return nw;
  }

  function rerenderBlockById(id){
    const b = tx.findBlock(doc, id);
    if (!b) return null;
    return replaceBlockDom(b);
  }

  function focusBlockEl(id, visOffset){
    const blkEl = getBlockEl(id);
    if (!blkEl) return false;
    const textEl = blkEl.querySelector('.blk-text');
    if (!textEl) return false;
    textEl.contentEditable = 'true';
    textEl.focus();
    const off = typeof visOffset === 'number' ? visOffset : visibleLength(textEl);
    setCaretVisibleOffset(textEl, off);
    return true;
  }

  function rerenderActive(b, caret){
    const nw = replaceBlockDom(b);
    if (!nw || state.activeId !== b.id) return null;
    const textEl = nw.querySelector('.blk-text');
    if (!textEl) return nw;
    textEl.contentEditable = 'true';
    textEl.focus();
    if (caret === 'start') setCaretVisibleOffset(textEl, 0);
    else if (caret === 'end') setCaretVisibleOffset(textEl, visibleLength(textEl));
    else if (typeof caret === 'number') setCaretVisibleOffset(textEl, caret);
    return nw;
  }

  /* ---------------- Block conversion helpers ---------------- */

  /** Keep id/source (including trailing newline and leading blank-line conventions), replace type and fields. */
  function replaceBlockFields(b, fields){
    const id = b.id;
    const src = b.source || { start: -1, end: -1, raw: '', leading: '' };
    for (const k of Object.keys(b)) delete b[k];
    b.id = id;
    b.source = src;
    b.dirty = true;
    Object.assign(b, fields);
    return b;
  }

  function neighborTextBlock(id, dir){
    const blocks = doc.blocks;
    let i = tx.blockIndex(doc, id);
    if (i < 0) return null;
    for (i += dir; i >= 0 && i < blocks.length; i += dir){
      if (TEXT_BLOCK_TYPES.has(blocks[i].type)) return blocks[i];
    }
    return null;
  }

  /** Adjacent block of any type (including table/math/code containers) for vertical arrow navigation. */
  function neighborBlockAny(id, dir){
    const blocks = doc.blocks;
    let i = tx.blockIndex(doc, id);
    if (i < 0) return null;
    i += dir;
    return i >= 0 && i < blocks.length ? blocks[i] : null;
  }

  function moveToAdjacentBlock(id, dir){
    const nb = neighborBlockAny(id, dir);
    if (!nb) return false;
    if (TEXT_BLOCK_TYPES.has(nb.type)){
      activateBlock(nb.id, dir > 0 ? 0 : null);
    } else {
      setEdgeCaret(nb.id, dir > 0 ? 'before' : 'after');
    }
    return true;
  }

  /** Whether the collapsed caret is on the first/last visual line of the text block (soft wraps included). */
  function caretVisualLineInfo(textEl){
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!r.collapsed) return null;
    let rects = [];
    try {
      const rr = document.createRange();
      rr.selectNodeContents(textEl);
      rects = Array.from(rr.getClientRects()).filter(x => x.width > 0 || x.height > 0);
    } catch (e){ rects = []; }
    if (!rects.length) return { atFirst: true, atLast: true };
    let top = Infinity, bottom = -Infinity;
    for (const x of rects){
      if (x.top < top) top = x.top;
      if (x.bottom > bottom) bottom = x.bottom;
    }
    let cr = null;
    try { cr = r.getBoundingClientRect(); } catch (e){ cr = null; }
    if (!cr || (cr.width === 0 && cr.height === 0)){
      // Empty block or DOM boundary: treat as start/end caret position.
      return { atFirst: true, atLast: true };
    }
    const tol = Math.min(6, Math.max(2, (cr.height || 18) * 0.45));
    return {
      atFirst: cr.top <= top + tol,
      atLast: cr.bottom >= bottom - tol,
    };
  }

  /* ---------------- Activation and blur ---------------- */

  function commitActiveDom(){
    if (!state.activeId) return null;
    const b = tx.findBlock(doc, state.activeId);
    if (!b) return null;
    const wrapEl = getBlockEl(state.activeId);
    const textEl = wrapEl && wrapEl.querySelector('.blk-text');
    if (textEl){
      const md = serializeInlineDOM(textEl);
      if (md !== b.md){
        b.md = md;
        b.inlines = parseInline(md);
        b.dirty = true;
      }
    }
    return b;
  }

  function blurActive(silent){
    keyboardSel = null;
    setProgramBodyEditable(false);
    if (!state.activeId) return;
    const b = commitActiveDom();
    state.activeId = null;
    if (b) replaceBlockDom(b);
    if (!silent){
      emit('user');
      if (typeof opts.onBlur === 'function') opts.onBlur(getValue());
      pushHistoryNow('type');
      refreshOutline();
    }
  }

  function activateBlock(id, caret){
    if (state.mode !== 'edit') return false;
    setProgramBodyEditable(false);
    const b = tx.findBlock(doc, id);
    if (!b || !TEXT_BLOCK_TYPES.has(b.type)) return false;
    if (state.edge) clearEdgeCaret();
    if (state.activeId === id){
      const curText = getBlockEl(id) && getBlockEl(id).querySelector('.blk-text');
      return focusBlockEl(id, typeof caret === 'number' ? caret : (curText ? visibleLength(curText) : 0));
    }
    closeSlash();
    blurActive(true);
    state.activeId = id;
    lastContextBlockId = id;
    const nw = replaceBlockDom(b);
    if (!nw) return false;
    const textEl = nw.querySelector('.blk-text');
    if (!textEl) return false;
    const off = typeof caret === 'number' ? caret : visibleLength(textEl);
    return focusBlockEl(id, off);
  }

  /* ---------------- Cross-block selection: every selected block enters edit chrome ---------------- */
  let selectedEditIds = new Set();
  let pendingTextClick = null;
  // Keyboard Shift+↑/↓ selection: anchor is fixed, focusBlockId is the moving end (null collapses to anchor).
  // Anchor endpoints may be a text visible offset or a container before/after boundary.
  let keyboardSel = null;
  // Drag within an active contenteditable switches to a programmatic selection once it leaves the block;
  // native contenteditable selection is otherwise trapped inside the host block.
  let mouseDrag = null;
  let dragSel = null;
  let selBandEl = null;
  // Temporary editing host for body-focused program selections so IME/insertText beforeinput fires.
  let programBodyEditable = false;

  function setProgramBodyEditable(on){
    const want = !!on && state.mode === 'edit';
    if (programBodyEditable === want) return;
    programBodyEditable = want;
    if (want){
      bodyEl.setAttribute('contenteditable', 'true');
      bodyEl.querySelectorAll('.blk-text').forEach(el => { el.setAttribute('contenteditable', 'false'); });
    } else {
      bodyEl.removeAttribute('contenteditable');
    }
  }

  function setSelectedEditChrome(el, on){
    if (!el) return;
    if (on) el.classList.add('is-selected-edit');
    else el.classList.remove('is-selected-edit');
    if (el.dataset.blockType === 'code' && el.isConnected){
      try { el.dispatchEvent(new CustomEvent('bmd-select-edit', { detail: { on: !!on }, bubbles: false })); } catch (e){}
    }
  }

  function ensureSelBand(){
    if (selBandEl && selBandEl.isConnected) return selBandEl;
    selBandEl = bodyEl.querySelector(':scope > .mde-sel-band');
    if (!selBandEl){
      selBandEl = document.createElement('div');
      selBandEl.className = 'mde-sel-band';
      selBandEl.setAttribute('aria-hidden', 'true');
      selBandEl.hidden = true;
      bodyEl.appendChild(selBandEl);
    }
    return selBandEl;
  }

  function hideSelBand(){
    const band = (selBandEl && selBandEl.isConnected) ? selBandEl : bodyEl.querySelector(':scope > .mde-sel-band');
    if (band) band.hidden = true;
  }

  /** Continuous selection band from the top of the first selected block to the bottom of the last. */
  function updateSelBand(els){
    if (!els || !els.length){ hideSelBand(); return; }
    const rects = els.map(el => el.getBoundingClientRect()).filter(r => r.width > 0 || r.height > 0);
    if (!rects.length){ hideSelBand(); return; }
    let top = Infinity, bottom = -Infinity;
    for (const r of rects){
      if (r.top < top) top = r.top;
      if (r.bottom > bottom) bottom = r.bottom;
    }
    const bodyRect = bodyEl.getBoundingClientRect();
    const band = ensureSelBand();
    band.style.top = (top - bodyRect.top) + 'px';
    band.style.height = Math.max(0, bottom - top) + 'px';
    band.hidden = false;
  }

  function clearSelectedEdit(){
    hideSelBand();
    setProgramBodyEditable(false);
    if (!selectedEditIds.size) return;
    for (const id of selectedEditIds){
      const el = getBlockEl(id);
      if (!el) continue;
      const textEl = el.querySelector('.blk-text');
      if (textEl) textEl.removeAttribute('data-edit-mk');
      setSelectedEditChrome(el, false);
    }
    selectedEditIds = new Set();
  }

  function endpointToDomPoint(ep){
    if (!ep) return null;
    const b = tx.findBlock(doc, ep.blockId);
    if (!b) return null;
    if (ep.kind === 'text'){
      const el = getBlockEl(b.id);
      const textEl = el && el.querySelector('.blk-text');
      if (!textEl) return null;
      return domPointAtVisibleOffset(textEl, Math.max(0, Math.min(ep.offset | 0, visibleLength(textEl))));
    }
    if (ep.kind === 'boundary'){
      const el = getBlockEl(b.id);
      if (!el || !el.parentNode) return null;
      const parent = el.parentNode;
      const idx = Array.prototype.indexOf.call(parent.childNodes, el);
      if (idx < 0) return null;
      return { node: parent, offset: Math.max(0, Math.min(parent.childNodes.length, idx + (ep.side === 'after' ? 1 : 0))) };
    }
    return null;
  }

  /** Focus endpoint relative to anchor block; containers resolve to before/after boundaries. */
  function focusEndpointForSelection(anchorIdx, focusBlock){
    const focusIdx = tx.blockIndex(doc, focusBlock.id);
    if (focusIdx < 0 || focusIdx === anchorIdx) return null;
    const blkEl = getBlockEl(focusBlock.id);
    if (!blkEl) return null;
    if (TEXT_BLOCK_TYPES.has(focusBlock.type)){
      const textEl = blkEl.querySelector('.blk-text');
      if (textEl) return { kind: 'text', blockId: focusBlock.id, offset: focusIdx > anchorIdx ? visibleLength(textEl) : 0 };
    }
    return { kind: 'boundary', blockId: focusBlock.id, side: focusIdx > anchorIdx ? 'after' : 'before' };
  }

  function applyKeyboardSelection(){
    if (!keyboardSel) return false;
    const anchorPoint = endpointToDomPoint(keyboardSel.anchor);
    if (!anchorPoint) return false;
    const anchorIdx = tx.blockIndex(doc, keyboardSel.anchor.blockId);
    let focusPoint = anchorPoint;
    let focusBlock = null;
    if (keyboardSel.focus){
      focusBlock = tx.findBlock(doc, keyboardSel.focus.blockId);
      const fp = endpointToDomPoint(keyboardSel.focus);
      if (fp) focusPoint = fp;
    } else if (keyboardSel.focusBlockId){
      focusBlock = tx.findBlock(doc, keyboardSel.focusBlockId);
      if (focusBlock){
        const ep = focusEndpointForSelection(anchorIdx, focusBlock);
        const fp = ep ? endpointToDomPoint(ep) : null;
        if (fp) focusPoint = fp;
      }
    }
    const sel = window.getSelection();
    if (!sel) return false;
    try {
      if (typeof sel.setBaseAndExtent === 'function'){
        sel.setBaseAndExtent(anchorPoint.node, anchorPoint.offset, focusPoint.node, focusPoint.offset);
      } else {
        const r = document.createRange();
        r.setStart(anchorPoint.node, anchorPoint.offset);
        r.setEnd(focusPoint.node, focusPoint.offset);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    } catch (e){ return false; }
    syncSelectedBlocks();
    if (focusBlock && !keyboardSel.selectAll){
      const fel = getBlockEl(focusBlock.id);
      if (fel && typeof fel.scrollIntoView === 'function'){
        try { fel.scrollIntoView({ block: 'nearest' }); } catch (e){}
      }
    }
    return true;
  }

  function extendKeyboardSelection(dir){
    if (!keyboardSel) return false;
    const anchorIdx = tx.blockIndex(doc, keyboardSel.anchor.blockId);
    if (anchorIdx < 0) return false;
    const len = doc.blocks.length;
    let focusIdx = keyboardSel.focusBlockId ? tx.blockIndex(doc, keyboardSel.focusBlockId) : anchorIdx;
    if (focusIdx < 0) focusIdx = anchorIdx;
    let nextIdx;
    if (!keyboardSel.focusBlockId){
      nextIdx = anchorIdx + dir;
    } else if (focusIdx > anchorIdx){
      nextIdx = focusIdx + dir;
      if (nextIdx <= anchorIdx) nextIdx = null;
    } else if (focusIdx < anchorIdx){
      nextIdx = focusIdx + dir;
      if (nextIdx >= anchorIdx) nextIdx = null;
    } else {
      nextIdx = anchorIdx + dir;
    }
    if (nextIdx === null){
      keyboardSel.focusBlockId = null;
      delete keyboardSel.focus;
      applyKeyboardSelection();
      return true;
    }
    if (nextIdx < 0 || nextIdx >= len) return false;
    keyboardSel.focusBlockId = doc.blocks[nextIdx].id;
    delete keyboardSel.focus;
    return applyKeyboardSelection();
  }

  /** Shift+↑/↓ from a text block's first/last visual line extends the selection focus into the adjacent block. */
  function beginKeyboardVerticalFromText(b, textEl, dir){
    const nb = neighborBlockAny(b.id, dir);
    if (!nb) return false;
    const sel = window.getSelection();
    const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    let offset = visibleLength(textEl);
    if (r && r.collapsed && textEl.contains(r.startContainer)){
      offset = visibleOffsetAt(textEl, r.startContainer, r.startOffset);
    }
    keyboardSel = { anchor: { kind: 'text', blockId: b.id, offset }, focusBlockId: nb.id };
    return applyKeyboardSelection();
  }

  function clearKeyboardSel(){
    if (!keyboardSel) return;
    keyboardSel = null;
  }

  /* ---------------- Select-all, programmatic selection editing, doc-edge keys ---------------- */

  function contextBlockForShortcut(){
    const ae = document.activeElement;
    if (ae && ae.closest && bodyEl.contains(ae)){
      const blk = ae.closest('.blk');
      if (blk && blk.dataset.id){
        const b = tx.findBlock(doc, blk.dataset.id);
        if (b) return b;
      }
    }
    if (state.edge){
      const b = tx.findBlock(doc, state.edge.blockId);
      if (b) return b;
    }
    const sel = window.getSelection();
    if (sel && sel.anchorNode){
      const node = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
      const blk = node && node.closest && node.closest('.blk');
      if (blk && bodyEl.contains(blk) && blk.dataset.id){
        const b = tx.findBlock(doc, blk.dataset.id);
        if (b) return b;
      }
    }
    if (state.activeId){
      const b = tx.findBlock(doc, state.activeId);
      if (b) return b;
    }
    if (lastContextBlockId){
      const b = tx.findBlock(doc, lastContextBlockId);
      if (b) return b;
    }
    return null;
  }

  function selectionEndpoints(){
    if (keyboardSel){
      return { anchor: keyboardSel.anchor, focus: keyboardSel.focus || null, focusBlockId: keyboardSel.focusBlockId || null };
    }
    if (dragSel){
      return { anchor: dragSel.anchor, focus: dragSel.focus || null, focusBlockId: null };
    }
    return null;
  }

  function selectionSpan(){
    const ep = selectionEndpoints();
    if (!ep || !ep.anchor) return null;
    const a = tx.blockIndex(doc, ep.anchor.blockId);
    if (a < 0) return null;
    const focusBlockId = ep.focus ? ep.focus.blockId : ep.focusBlockId;
    const f = focusBlockId ? tx.blockIndex(doc, focusBlockId) : a;
    const fIdx = f >= 0 ? f : a;
    return { start: Math.min(a, fIdx), end: Math.max(a, fIdx) };
  }

  function isSingleTextStage1Selection(){
    if (!keyboardSel || !keyboardSel.selectAll || keyboardSel.selectAll.stage !== 1) return false;
    const span = selectionSpan();
    if (!span || span.start !== span.end) return false;
    const b = doc.blocks[span.start];
    return !!(b && TEXT_BLOCK_TYPES.has(b.type));
  }

  function caretVisibleOffsetIn(textEl){
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!textEl.contains(r.startContainer)) return null;
    try { return visibleOffsetAt(textEl, r.startContainer, r.startOffset); } catch (e){ return null; }
  }

  function focusBlockForProgramSelection(b){
    if (b && TEXT_BLOCK_TYPES.has(b.type)){
      if (state.activeId !== b.id){
        if (state.edge) clearEdgeCaret();
        activateBlock(b.id, null);
      } else {
        const ae = document.activeElement;
        const curText = getBlockEl(b.id) && getBlockEl(b.id).querySelector('.blk-text');
        if (ae && ae !== curText && ae !== bodyEl && ae.blur){ try { ae.blur(); } catch (e){} }
        if (state.edge) clearEdgeCaret();
      }
      const textEl = getBlockEl(b.id) && getBlockEl(b.id).querySelector('.blk-text');
      if (textEl) textEl.focus({ preventScroll: true });
      return;
    }
    if (state.edge) clearEdgeCaret();
    if (state.activeId) blurActive(true);
    const ae = document.activeElement;
    if (ae && ae !== bodyEl && bodyEl.contains(ae) && ae.blur){ try { ae.blur(); } catch (e){} }
    closeSlash();
    setProgramBodyEditable(true);
    try { bodyEl.focus({ preventScroll: true }); } catch (e){}
  }

  function selectWholeBlock(b){
    if (!b) return false;
    if (state.mode !== 'edit') return false;
    lastContextBlockId = b.id;
    if (TEXT_BLOCK_TYPES.has(b.type)){
      // Keep the text selection inside the contenteditable host so native typing/IME replaces it directly.
      focusBlockForProgramSelection(b);
      const textEl = getBlockEl(b.id) && getBlockEl(b.id).querySelector('.blk-text');
      if (!textEl) return false;
      const len = visibleLength(textEl);
      keyboardSel = {
        anchor: { kind: 'text', blockId: b.id, offset: 0 },
        focus: { kind: 'text', blockId: b.id, offset: len },
        focusBlockId: b.id,
        selectAll: { stage: 1, blockId: b.id },
      };
      return applyKeyboardSelection();
    }
    // Blurring commits code/table/math edits; the block stays selected in rendered chrome.
    if (state.activeId) blurActive(true);
    focusBlockForProgramSelection(null);
    const blkEl = getBlockEl(b.id);
    if (!blkEl) return false;
    keyboardSel = {
      anchor: { kind: 'boundary', blockId: b.id, side: 'before' },
      focus: { kind: 'boundary', blockId: b.id, side: 'after' },
      focusBlockId: b.id,
      selectAll: { stage: 1, blockId: b.id },
    };
    return applyKeyboardSelection();
  }

  function docEdgeEndpoint(block, atEnd){
    const toEnd = typeof atEnd === 'string' ? atEnd === 'after' : !!atEnd;
    const side = toEnd ? 'after' : 'before';
    if (TEXT_BLOCK_TYPES.has(block.type)){
      const textEl = getBlockEl(block.id) && getBlockEl(block.id).querySelector('.blk-text');
      if (textEl){
        return { kind: 'text', blockId: block.id, offset: toEnd ? visibleLength(textEl) : 0 };
      }
    }
    return { kind: 'boundary', blockId: block.id, side };
  }

  function selectWholeDoc(){
    if (state.mode !== 'edit' || !doc.blocks.length) return false;
    const first = doc.blocks[0];
    const last = doc.blocks[doc.blocks.length - 1];
    if (state.edge) clearEdgeCaret();
    // Commit and deactivate the active text block before leaf focus moves to bodyEl;
    // otherwise its deferred focusout handler would call blurActive() and clear the document selection.
    if (state.activeId) blurActive(true);
    const ae = document.activeElement;
    if (ae && ae !== bodyEl && bodyEl.contains(ae) && ae.blur){ try { ae.blur(); } catch (e){} }
    closeSlash();
    setProgramBodyEditable(true);
    try { bodyEl.focus({ preventScroll: true }); } catch (e){}
    keyboardSel = {
      anchor: docEdgeEndpoint(first, 'before'),
      focus: docEdgeEndpoint(last, 'after'),
      focusBlockId: last.id,
      selectAll: { stage: 2 },
    };
    return applyKeyboardSelection();
  }

  function handleSelectAllShortcut(e){
    if (state.destroyed || state.mode !== 'edit') return false;
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
    if ((e.key || '').toLowerCase() !== 'a') return false;
    e.preventDefault();
    e.stopPropagation();
    if (!doc.blocks.length) return true;
    if (keyboardSel && keyboardSel.selectAll){
      if (keyboardSel.selectAll.stage === 1){ selectWholeDoc(); return true; }
      selectWholeDoc();
      return true;
    }
    const edgeSelected = !!(state.edge && state.edge.selected);
    const target = contextBlockForShortcut();
    if (edgeSelected){ selectWholeDoc(); return true; }
    if (target){ selectWholeBlock(target); return true; }
    return selectWholeDoc();
  }

  function serializeSelectionMarkdown(span){
    if (!span) return '';
    if (span.start === 0 && span.end === doc.blocks.length - 1){
      return serializeDoc(doc).replace(/\n$/, '');
    }
    const parts = [];
    for (let i = span.start; i <= span.end; i++) parts.push(serializeBlockContent(doc.blocks[i]));
    return parts.join('\n\n');
  }

  function focusAfterProgramEdit(insertAt, insertedBlocks){
    if (insertedBlocks && insertedBlocks.length){
      let lastText = null;
      for (const nb of insertedBlocks){ if (nb && TEXT_BLOCK_TYPES.has(nb.type)) lastText = nb; }
      if (lastText){ activateBlock(lastText.id, null); return; }
    }
    const blocks = doc.blocks;
    if (!blocks.length) return;
    const idx = Math.max(0, Math.min(insertAt, blocks.length - 1));
    const next = blocks[idx];
    if (next && TEXT_BLOCK_TYPES.has(next.type)){ activateBlock(next.id, 0); return; }
    if (next){ setEdgeCaret(next.id, 'before'); return; }
    const prev = idx > 0 ? blocks[idx - 1] : null;
    if (prev && TEXT_BLOCK_TYPES.has(prev.type)){ activateBlock(prev.id, null); return; }
    if (prev) setEdgeCaret(prev.id, 'after');
    else { try { bodyEl.focus({ preventScroll: true }); } catch (e){} }
  }

  function replaceProgramSelectionBlocks(newBlocks){
    const span = selectionSpan();
    if (!span) return false;
    flushPendingType();
    closeSlash();
    if (state.edge) clearEdgeCaret();
    const insertAt = span.start;
    for (let i = span.end; i >= span.start; i--) tx.removeBlockAt(doc, i);
    let inserted = Array.isArray(newBlocks) ? newBlocks.filter(Boolean) : [];
    if (inserted.length){
      inserted.forEach((nb, k) => tx.insertBlock(doc, insertAt + k, nb));
    } else if (!doc.blocks.length){
      const nb = mkBlock('paragraph', { md: '', inlines: [] });
      tx.insertBlock(doc, 0, nb);
      inserted = [nb];
    }
    state.activeId = null;
    keyboardSel = null;
    dragSel = null;
    mouseDrag = null;
    renderAll();
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
    focusAfterProgramEdit(insertAt, inserted);
    return true;
  }

  function setTextBlockContent(b, text){
    const raw = text == null ? '' : String(text);
    const md = raw ? serializeInline([{ type: 'text', text: raw }]) : '';
    return setTextBlockMarkdown(b, md, md ? 'end' : 'start');
  }

  /** Replace a text block's Markdown payload in place, preserving its block type and metadata. */
  function setTextBlockMarkdown(b, md, caret){
    const nextMd = md == null ? '' : String(md);
    flushPendingType();
    closeSlash();
    if (state.edge) clearEdgeCaret();
    const changed = (b.md || '') !== nextMd || !!b.dirty;
    tx.updateBlock(doc, b.id, { md: nextMd });
    state.activeId = b.id;
    lastContextBlockId = b.id;
    keyboardSel = null;
    dragSel = null;
    mouseDrag = null;
    rerenderActive(b, caret === undefined ? (nextMd ? 'end' : 'start') : caret);
    if (changed){
      pushHistoryNow('structure');
      emit('user');
      refreshOutline();
    }
    return true;
  }

  function blockVisibleLen(b){
    if (!b) return 0;
    if (!TEXT_BLOCK_TYPES.has(b.type)) return 1;
    const el = getBlockEl(b.id);
    const textEl = el && el.querySelector('.blk-text');
    return textEl ? visibleLength(textEl) : visibleLengthFromMd(b.md || '');
  }

  function inlineNodeVisibleLen(n){
    if (!n) return 0;
    if (n.type === 'text') return (n.text || '').length;
    if (n.type === 'math-inline' || n.type === 'code-inline' || n.type === 'eqref') return 1;
    if (n.type === 'image') return (n.alt || 'image').length;
    if (n.type === 'html-inline') return (n.raw || '').length;
    if (n.type === 'br') return 0;
    if (Array.isArray(n.children)) return n.children.reduce((sum, c) => sum + inlineNodeVisibleLen(c), 0);
    return (n.raw || '').length;
  }

  function inlineNodesVisibleLength(nodes){
    return (nodes || []).reduce((sum, n) => sum + inlineNodeVisibleLen(n), 0);
  }

  function sliceInlineNodes(nodes, from, to){
    const out = [];
    let pos = 0;
    for (const n of nodes || []){
      const len = inlineNodeVisibleLen(n);
      if (len === 0){
        if (pos >= from && pos <= to) out.push(n);
        continue;
      }
      const s = Math.max(from, pos);
      const e = Math.min(to, pos + len);
      if (e > s){
        const rs = s - pos;
        const re = e - pos;
        if (rs === 0 && re === len){
          out.push(n);
        } else if (n.type === 'text'){
          out.push({ type: 'text', text: String(n.text || '').slice(rs, re) });
        } else if (Array.isArray(n.children)){
          const children = sliceInlineNodes(n.children, rs, re);
          if (children.length){
            const copy = { ...n, children };
            delete copy.raw;
            out.push(copy);
          }
        } else {
          out.push(n);
        }
      }
      pos += len;
      if (pos >= to) break;
    }
    return out;
  }

  /** Serialize a visible-character slice of a text block's inline Markdown. */
  function sliceInlineMarkdown(md, from, to){
    const nodes = parseInline(md == null ? '' : String(md));
    const total = inlineNodesVisibleLength(nodes);
    const a = Math.max(0, Math.min(from | 0, total));
    const b = Math.max(a, Math.min(to | 0, total));
    if (a === 0 && b === total) return serializeInline(nodes);
    if (a >= b) return '';
    return serializeInline(sliceInlineNodes(nodes, a, b));
  }

  function endpointBlockPosition(ep, idx){
    const b = doc.blocks[idx];
    if (!b) return 0;
    const len = blockVisibleLen(b);
    if (ep.kind === 'text' && TEXT_BLOCK_TYPES.has(b.type)){
      return Math.max(0, Math.min(ep.offset | 0, len));
    }
    if (ep.kind === 'boundary') return ep.side === 'after' ? len : 0;
    return ep.kind === 'text' ? len : 0;
  }

  /** Ordered range across blocks with visible offsets on text boundary blocks. */
  function resolvedProgramRange(){
    const ep = selectionEndpoints();
    if (!ep || !ep.anchor) return null;
    const aIdx = tx.blockIndex(doc, ep.anchor.blockId);
    if (aIdx < 0) return null;
    let focusEp = ep.focus || null;
    if (!focusEp && ep.focusBlockId){
      const fb = tx.findBlock(doc, ep.focusBlockId);
      if (fb) focusEp = focusEndpointForSelection(aIdx, fb);
    }
    if (!focusEp) focusEp = ep.anchor;
    const fIdx = tx.blockIndex(doc, focusEp.blockId);
    if (fIdx < 0) return null;
    const aOff = endpointBlockPosition(ep.anchor, aIdx);
    const fOff = endpointBlockPosition(focusEp, fIdx);
    let startIdx, endIdx, startOff, endOff;
    if (aIdx < fIdx || (aIdx === fIdx && aOff <= fOff)){
      startIdx = aIdx; startOff = aOff; endIdx = fIdx; endOff = fOff;
    } else {
      startIdx = fIdx; startOff = fOff; endIdx = aIdx; endOff = aOff;
    }
    return { startIdx, endIdx, startOff, endOff };
  }

  function programRangeHasPartialEdge(rng){
    if (!rng) return false;
    const startB = doc.blocks[rng.startIdx];
    const endB = doc.blocks[rng.endIdx];
    if (startB && TEXT_BLOCK_TYPES.has(startB.type) && rng.startOff > 0) return true;
    if (endB && TEXT_BLOCK_TYPES.has(endB.type) && rng.endOff < blockVisibleLen(endB)) return true;
    return false;
  }

  /**
   * Mutate the current programmatic range while preserving unselected prefix/suffix text
   * on boundary blocks. kind: 'delete' | 'text' | 'md' | 'paragraph'.
   */
  function mutateProgramSelection(kind, payloadText){
    const rng = resolvedProgramRange();
    if (!rng) return replaceProgramSelectionBlocks([]);
    const { startIdx, endIdx, startOff, endOff } = rng;
    flushPendingType();
    closeSlash();
    if (state.edge) clearEdgeCaret();

    const startB = doc.blocks[startIdx];
    const endB = doc.blocks[endIdx];
    if (!startB || !endB) return false;
    const startText = TEXT_BLOCK_TYPES.has(startB.type);
    const endText = TEXT_BLOCK_TYPES.has(endB.type);
    const startLen = blockVisibleLen(startB);
    const endLen = blockVisibleLen(endB);
    const sOff = Math.max(0, Math.min(startOff, startLen));
    const eOff = Math.max(0, Math.min(endOff, endLen));

    let payloadMd = '';
    let payloadVis = 0;
    if (kind === 'text'){
      const raw = payloadText == null ? '' : String(payloadText);
      payloadMd = raw ? serializeInline([{ type: 'text', text: raw }]) : '';
      payloadVis = raw.length;
    } else if (kind === 'md'){
      payloadMd = payloadText == null ? '' : String(payloadText);
      payloadVis = visibleLengthFromMd(payloadMd);
    }

    if (startIdx === endIdx && startText){
      const prefix = sOff > 0 ? sliceInlineMarkdown(startB.md || '', 0, sOff) : '';
      const suffix = eOff < startLen ? sliceInlineMarkdown(startB.md || '', eOff, startLen) : '';
      const nextMd = prefix + payloadMd + suffix;
      return setTextBlockMarkdown(startB, nextMd, sOff + payloadVis);
    }

    const prefixMd = startText && sOff > 0 ? sliceInlineMarkdown(startB.md || '', 0, sOff) : '';
    const suffixMd = endText && eOff < endLen ? sliceInlineMarkdown(endB.md || '', eOff, endLen) : '';
    const hasPrefix = startText && sOff > 0;
    const hasSuffix = endText && eOff < endLen;

    if (kind === 'paragraph'){
      const newBlocks = [];
      let caretId = null;
      if (hasPrefix){
        tx.updateBlock(doc, startB.id, { md: prefixMd });
        newBlocks.push(startB);
      } else {
        const emptyFirst = mkBlock('paragraph', { md: '', inlines: [] });
        newBlocks.push(emptyFirst);
      }
      const firstIsSurvivingPrefix = hasPrefix;
      if (hasSuffix){
        const nb = mkBlock('paragraph', { md: suffixMd, inlines: parseInline(suffixMd) });
        newBlocks.push(nb);
        if (!hasPrefix || firstIsSurvivingPrefix) caretId = nb.id;
      } else if (!hasPrefix){
        caretId = newBlocks[0].id;
      } else {
        const nb = mkBlock('paragraph', { md: '', inlines: [] });
        newBlocks.push(nb);
        caretId = nb.id;
      }
      const insertAt = startIdx;
      for (let i = endIdx; i >= startIdx; i--) tx.removeBlockAt(doc, i);
      newBlocks.forEach((nb, k) => { if (nb.id) tx.insertBlock(doc, insertAt + k, nb); });
      state.activeId = null;
      keyboardSel = null; dragSel = null; mouseDrag = null;
      renderAll();
      pushHistoryNow('structure');
      emit('user');
      refreshOutline();
      if (caretId) activateBlock(caretId, 0);
      else focusAfterProgramEdit(insertAt, newBlocks);
      return true;
    }

    const newBlocks = [];
    let focusId = null;
    let focusOff = 0;
    if (hasPrefix){
      const nextMd = prefixMd + payloadMd + suffixMd;
      tx.updateBlock(doc, startB.id, { md: nextMd });
      startB.dirty = true;
      newBlocks.push(startB);
      focusId = startB.id;
      focusOff = sOff + payloadVis;
    } else if (hasSuffix){
      const nextMd = payloadMd + suffixMd;
      tx.updateBlock(doc, endB.id, { md: nextMd });
      endB.dirty = true;
      newBlocks.push(endB);
      focusId = endB.id;
      focusOff = payloadVis;
    } else if (payloadMd !== ''){
      const nb = mkBlock('paragraph', { md: payloadMd, inlines: parseInline(payloadMd) });
      newBlocks.push(nb);
      focusId = nb.id;
      focusOff = payloadVis;
    }

    const insertAt = startIdx;
    for (let i = endIdx; i >= startIdx; i--) tx.removeBlockAt(doc, i);
    newBlocks.forEach((nb, k) => tx.insertBlock(doc, insertAt + k, nb));
    if (!doc.blocks.length){
      const nb = mkBlock('paragraph', { md: '', inlines: [] });
      tx.insertBlock(doc, 0, nb);
    }
    state.activeId = null;
    keyboardSel = null;
    dragSel = null;
    mouseDrag = null;
    renderAll();
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
    if (focusId && tx.findBlock(doc, focusId)){
      activateBlock(focusId, Math.max(0, focusOff));
    } else {
      focusAfterProgramEdit(insertAt, newBlocks);
    }
    return true;
  }

  function deleteProgramSelection(){
    if (isSingleTextStage1Selection()){
      const span = selectionSpan();
      const b = span ? doc.blocks[span.start] : null;
      if (b) return setTextBlockContent(b, '');
    }
    return mutateProgramSelection('delete', '');
  }

  function replaceProgramSelectionWithText(text){
    if (isSingleTextStage1Selection()){
      const span = selectionSpan();
      const b = span ? doc.blocks[span.start] : null;
      if (b) return setTextBlockContent(b, text);
    }
    const raw = text == null ? '' : String(text);
    return mutateProgramSelection('text', raw);
  }

  function replaceProgramSelectionWithParagraph(){
    return mutateProgramSelection('paragraph', '');
  }

  function pasteProgramSelection(text){
    const src = text == null ? '' : String(text);
    if (!src) return false;
    const parsed = parseDoc(src);
    const blocks = parsed && parsed.blocks ? parsed.blocks : [];
    if (!blocks.length) return replaceProgramSelectionBlocks([]);
    for (const nb of blocks) nb.dirty = true;
    if (isSingleTextStage1Selection() && blocks.length === 1 && TEXT_BLOCK_TYPES.has(blocks[0].type)){
      return setTextBlockContent(doc.blocks[selectionSpan().start], blocks[0].md || '');
    }
    const rng = resolvedProgramRange();
    if (programRangeHasPartialEdge(rng) && blocks.length === 1 && TEXT_BLOCK_TYPES.has(blocks[0].type)){
      return mutateProgramSelection('md', blocks[0].md || '');
    }
    return replaceProgramSelectionBlocks(blocks);
  }

  function collapseProgramSelection(toStart){
    const span = selectionSpan();
    keyboardSel = null;
    dragSel = null;
    mouseDrag = null;
    if (state.edge) clearEdgeCaret();
    clearSelectedEdit();
    if (!span) return false;
    const idx = toStart ? span.start : span.end;
    const b = doc.blocks[idx];
    if (!b) return false;
    if (TEXT_BLOCK_TYPES.has(b.type)) return activateBlock(b.id, toStart ? 0 : null);
    try { bodyEl.focus({ preventScroll: true }); } catch (e){}
    return setEdgeCaret(b.id, toStart ? 'before' : 'after');
  }

  function moveToDocEdge(toEnd){
    const blocks = doc.blocks;
    if (!blocks.length) return false;
    const b = toEnd ? blocks[blocks.length - 1] : blocks[0];
    if (TEXT_BLOCK_TYPES.has(b.type)) return activateBlock(b.id, toEnd ? null : 0);
    return setEdgeCaret(b.id, toEnd ? 'after' : 'before');
  }

  function beginDocEdgeSelection(b, textEl, toEnd){
    const blocks = doc.blocks;
    if (!blocks.length) return false;
    const sel = window.getSelection();
    const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    let off = 0;
    if (r && textEl.contains(r.startContainer)){
      off = visibleOffsetAt(textEl, r.startContainer, r.startOffset);
    }
    const target = toEnd ? blocks[blocks.length - 1] : blocks[0];
    const ep = docEdgeEndpoint(target, toEnd);
    if (!ep) return false;
    keyboardSel = {
      anchor: { kind: 'text', blockId: b.id, offset: off },
      focus: ep,
      focusBlockId: target.id,
    };
    return applyKeyboardSelection();
  }

  function extendProgramSelectionToDocEdge(toEnd){
    if (!keyboardSel) return false;
    const blocks = doc.blocks;
    if (!blocks.length) return false;
    const target = toEnd ? blocks[blocks.length - 1] : blocks[0];
    const ep = docEdgeEndpoint(target, toEnd);
    if (!ep) return false;
    keyboardSel.focus = ep;
    keyboardSel.focusBlockId = target.id;
    delete keyboardSel.selectAll;
    return applyKeyboardSelection();
  }

  function handleProgramSelectionKeyDown(e){
    if (!keyboardSel) return false;
    const mod = e.ctrlKey || e.metaKey;
    const alt = e.altKey;
    if (!mod && !alt && !e.isComposing){
      if (e.key === 'Backspace' || e.key === 'Delete'){
        e.preventDefault(); e.stopPropagation();
        deleteProgramSelection();
        return true;
      }
      if (e.key === 'Enter'){
        e.preventDefault(); e.stopPropagation();
        replaceProgramSelectionWithParagraph();
        return true;
      }
      if (e.key === 'Escape'){
        e.preventDefault(); e.stopPropagation();
        collapseProgramSelection(true);
        return true;
      }
      // Inside a single text block's select-all range, arrows/Home/End behave like a normal text editor.
      if (isSingleTextStage1Selection() && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Home' || e.key === 'End')){
        const span = selectionSpan();
        const b = span ? doc.blocks[span.start] : null;
        const textEl = b && getBlockEl(b.id) && getBlockEl(b.id).querySelector('.blk-text');
        if (textEl){
          const shrinkNative = e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End');
          if (shrinkNative){
            keyboardSel = null; dragSel = null; clearSelectedEdit();
            return false;
          }
          if (!e.shiftKey){
            e.preventDefault(); e.stopPropagation();
            keyboardSel = null; dragSel = null; clearSelectedEdit();
            const sideEnd = e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'End';
            setCaretVisibleOffset(textEl, sideEnd ? visibleLength(textEl) : 0);
            return true;
          }
        }
      }
      if (e.key === 'Tab'){
        e.preventDefault(); e.stopPropagation();
        if (!e.shiftKey && isSingleTextStage1Selection()) replaceProgramSelectionWithText('  ');
        return true;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight'){
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) extendKeyboardSelection(e.key === 'ArrowLeft' ? -1 : 1);
        else collapseProgramSelection(e.key === 'ArrowLeft');
        return true;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown'){
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) extendKeyboardSelection(e.key === 'ArrowDown' ? 1 : -1);
        else collapseProgramSelection(e.key === 'ArrowUp');
        return true;
      }
      if (e.key === 'Home' || e.key === 'End'){
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) extendProgramSelectionToDocEdge(e.key === 'End');
        else collapseProgramSelection(e.key === 'Home');
        return true;
      }
      if (e.key && e.key.length === 1){
        e.preventDefault(); e.stopPropagation();
        replaceProgramSelectionWithText(e.key);
        return true;
      }
    }
    if (mod && !alt && !e.shiftKey && (e.key === 'Home' || e.key === 'End')){
      e.preventDefault(); e.stopPropagation();
      keyboardSel = null;
      dragSel = null;
      clearSelectedEdit();
      if (state.edge) clearEdgeCaret();
      moveToDocEdge(e.key === 'End');
      return true;
    }
    return false;
  }

  /** Mark every block intersecting a multi-block selection with `is-selected-edit`:
      text blocks expose Markdown markers; code shows the fence+lang; math highlights without opening TeX. */
  function syncSelectedBlocks(){
    if (state.destroyed) return;
    if (state.mode !== 'edit'){ clearSelectedEdit(); return; }
    const sel = window.getSelection();
    const programSel = !!(keyboardSel || dragSel);
    if (!sel || !sel.rangeCount || sel.isCollapsed || (!String(sel) && !programSel)){
      if (!mouseDrag) dragSel = null;
      clearSelectedEdit();
      return;
    }
    // Ignore selections outside the editor body (for example drags into the page title).
    if (!sel.anchorNode || !sel.focusNode || !bodyEl.contains(sel.anchorNode) || !bodyEl.contains(sel.focusNode)){
      clearSelectedEdit();
      return;
    }
    const r = sel.getRangeAt(0);
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA') && !bodyEl.contains(ae)){
      clearSelectedEdit();
      return;
    }
    // Selections inside inputs (code textarea, table cell, inline math input) do not trigger block chrome;
      // programmatic keyboard/pointer cross-block selections still highlight blocks even while an input has focus.
    if (!programSel && ae && (ae.classList.contains('blk-code-ta') || ae.classList.contains('imath-ta') || ae.classList.contains('icode-ta'))){
      clearSelectedEdit();
      return;
    }
    const blockById = new Map();
    for (const b of doc.blocks) blockById.set(b.id, b);
    const nextEls = [];
    for (const el of bodyEl.querySelectorAll('.blk')){
      let hit = false;
      try { hit = r.intersectsNode(el); } catch (e){ hit = false; }
      if (hit) nextEls.push(el);
    }
    const nextIds = new Set(nextEls.map(el => el.dataset.id).filter(Boolean));
    // Clear chrome on blocks no longer intersecting the selection.
    for (const id of selectedEditIds){
      if (nextIds.has(id)) continue;
      const el = getBlockEl(id);
      if (!el) continue;
      const textEl = el.querySelector('.blk-text');
      if (textEl) textEl.removeAttribute('data-edit-mk');
      setSelectedEditChrome(el, false);
    }
    for (const el of nextEls){
      const id = el.dataset.id;
      const b = id ? blockById.get(id) : null;
      if (!b) continue;
      const textEl = el.querySelector('.blk-text');
      if (TEXT_BLOCK_TYPES.has(b.type)){
        const mk = blockMarkerText(b);
        if (textEl && mk) textEl.setAttribute('data-edit-mk', mk);
        else if (textEl) textEl.removeAttribute('data-edit-mk');
      } else if (textEl){
        textEl.removeAttribute('data-edit-mk');
      }
      const wasOn = selectedEditIds.has(id);
      if (!wasOn) setSelectedEditChrome(el, true);
      else el.classList.add('is-selected-edit');
    }
    selectedEditIds = nextIds;
    updateSelBand(nextEls);
  }

  function onSelectionChange(){
    syncSelectedBlocks();
  }

  function pointVisibleOffset(textEl, x, y){
    try {
      const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
      if (r && textEl.contains(r.startContainer)){
        return Math.max(0, Math.min(visibleLength(textEl), visibleOffsetAt(textEl, r.startContainer, r.startOffset)));
      }
    } catch (e){/* Fall back to estimation. */}
    return null;
  }

  function blockElAtClientPoint(x, y){
    let hit = null;
    try { hit = document.elementFromPoint ? document.elementFromPoint(x, y) : null; } catch (e){}
    let blkEl = hit && hit.closest ? hit.closest('.blk') : null;
    if (blkEl && bodyEl.contains(blkEl)) return blkEl;
    let best = null, bestScore = Infinity;
    for (const el of bodyEl.querySelectorAll('.blk')){
      const r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      const dy = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
      const dx = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
      const score = dy * 10000 + dx;
      if (score < bestScore){ bestScore = score; best = el; }
    }
    return best;
  }

  function dragFocusEndpointAt(anchorId, x, y){
    const blkEl = blockElAtClientPoint(x, y);
    if (!blkEl) return null;
    const b = tx.findBlock(doc, blkEl.dataset.id);
    if (!b) return null;
    const anchorIdx = tx.blockIndex(doc, anchorId);
    const focusIdx = tx.blockIndex(doc, b.id);
    if (anchorIdx < 0 || focusIdx < 0) return null;
    if (TEXT_BLOCK_TYPES.has(b.type)){
      const textEl = blkEl.querySelector('.blk-text');
      if (textEl){
        const len = visibleLength(textEl);
        const tr = textEl.getBoundingClientRect();
        let off = null;
        if (x >= tr.left - 4 && x <= tr.right + 4 && y >= tr.top - 2 && y <= tr.bottom + 2){
          off = pointVisibleOffset(textEl, x, y);
        }
        if (off == null){
          const midY = tr.top + tr.height / 2;
          if (y < midY) off = 0;
          else if (y > midY) off = len;
          else off = x < tr.left + tr.width / 2 ? 0 : len;
        }
        return { kind: 'text', blockId: b.id, offset: Math.max(0, Math.min(len, off)) };
      }
    }
    // Standalone containers (table/math/code) are included whole via before/after boundaries.
    return { kind: 'boundary', blockId: b.id, side: focusIdx >= anchorIdx ? 'after' : 'before' };
  }

  function setCaretVisibleOffset(textEl, off){
    const pt = domPointAtVisibleOffset(textEl, Math.max(0, Math.min(off, visibleLength(textEl))));
    const sel = window.getSelection();
    if (!pt || !sel) return;
    try {
      if (typeof sel.setBaseAndExtent === 'function') sel.setBaseAndExtent(pt.node, pt.offset, pt.node, pt.offset);
      else {
        const r = document.createRange();
        r.setStart(pt.node, pt.offset);
        r.collapse(true);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    } catch (e){/* Ignore. */}
  }

  function applyDragSelection(){
    if (!dragSel) return false;
    const anchorPoint = endpointToDomPoint(dragSel.anchor);
    const focusPoint = endpointToDomPoint(dragSel.focus);
    if (!anchorPoint || !focusPoint) return false;
    const sel = window.getSelection();
    if (!sel) return false;
    try {
      if (typeof sel.setBaseAndExtent === 'function'){
        sel.setBaseAndExtent(anchorPoint.node, anchorPoint.offset, focusPoint.node, focusPoint.offset);
      } else {
        const r = document.createRange();
        r.setStart(anchorPoint.node, anchorPoint.offset);
        r.setEnd(focusPoint.node, focusPoint.offset);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    } catch (e){ return false; }
    syncSelectedBlocks();
    return true;
  }

  function onWindowMouseMove(e){
    if (state.mode !== 'edit' || !mouseDrag) return;
    if (!(e.buttons & 1)){
      mouseDrag = null;
      dragSel = null;
      return;
    }
    if (!mouseDrag.started){
      if (Math.abs(e.clientX - mouseDrag.startX) < 3 && Math.abs(e.clientY - mouseDrag.startY) < 3) return;
      // Inside the active block, drag uses a programmatic Range from pointer-down:
      // native contenteditable selection cannot leave the host and overwrites our cross-block selection on mousemove.
      mouseDrag.started = true;
      dragSel = {
        anchor: { kind: 'text', blockId: mouseDrag.anchorId, offset: mouseDrag.anchorOffset },
        focus: { kind: 'text', blockId: mouseDrag.anchorId, offset: mouseDrag.anchorOffset },
      };
    }
    const focus = dragFocusEndpointAt(mouseDrag.anchorId, e.clientX, e.clientY);
    if (!focus) return;
    dragSel.focus = focus;
    if (e.cancelable) e.preventDefault();
    applyDragSelection();
  }

  function onWindowMouseUp(e){
    if (mouseDrag){
      const md = mouseDrag;
      mouseDrag = null;
      if (md.started){
        // Selection is already set cross-block; keep dragSel for highlight sync until the next click/collapse.
        syncSelectedBlocks();
        return;
      }
    }
    if (state.mode !== 'edit' || !pendingTextClick) return;
    const p = pendingTextClick;
    pendingTextClick = null;
    const sel = window.getSelection();
    if (sel && sel.rangeCount && !sel.isCollapsed && String(sel).length > 0){
      // Cross-block drag keeps the native selection; only intersecting blocks gain edit chrome.
      syncSelectedBlocks();
      return;
    }
    const blkEl = getBlockEl(p.id);
    const b = tx.findBlock(doc, p.id);
    if (!blkEl || !b) return;
    let visOffset = null;
    try {
      const textEl0 = blkEl.querySelector('.blk-text');
      const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(p.x, p.y) : null;
      if (r && textEl0 && textEl0.contains(r.startContainer)){
        visOffset = visibleOffsetAt(textEl0, r.startContainer, r.startOffset);
      }
    } catch (err){/* Fall back to block end. */}
    activateBlock(p.id, visOffset);
  }

  /* ---------------- Slash commands ---------------- */

  function closeSlash(){
    state.slash = null;
    closePopup();
  }

  function applySlash(b, cid){
    closeSlash();
    const textFields = SLASH_TEXT_FIELDS[cid];
    if (textFields){
      replaceBlockFields(b, { ...textFields, md: '', inlines: [] });
      state.activeId = b.id;
      rerenderActive(b, 'start');
      pushHistoryNow('structure');
      emit('user');
      return;
    }
    if (cid === 'math-block'){
      replaceBlockFields(b, { type: 'math-block', tex: '', multiline: true });
      state.activeId = null;
      const nw = replaceBlockDom(b);
      pushHistoryNow('structure');
      emit('user');
      const card = nw && nw.querySelector('.blk-math');
      if (card) card.click();
      return;
    }
    if (cid === 'code'){
      replaceBlockFields(b, { type: 'code', lang: '', code: '', inlines: [] });
      state.activeId = null;
      const nw = replaceBlockDom(b);
      const ta = nw && nw.querySelector('.blk-code-ta');
      if (ta) ta.focus();
      pushHistoryNow('structure');
      emit('user');
      return;
    }
    if (cid === 'table'){
      replaceBlockFields(b, { type: 'table', ...createTable(3, 2) });
      state.activeId = null;
      replaceBlockDom(b);
      pushHistoryNow('structure');
      emit('user');
      return;
    }
    if (cid === 'excalidraw'){
      replaceBlockFields(b, { type: 'excalidraw', lang: 'excalidraw', rawBody: '', scene: emptyScene(), sceneError: null });
      state.activeId = null;
      replaceBlockDom(b);
      pushHistoryNow('structure');
      emit('user');
      return;
    }
    if (cid === 'hr'){
      const idx = tx.blockIndex(doc, b.id);
      replaceBlockFields(b, { type: 'hr', md: '---' });
      state.activeId = null;
      const nb = mkBlock('paragraph', { md: '', inlines: [] });
      tx.insertBlock(doc, idx + 1, nb);
      state.activeId = nb.id;
      renderAll();
      focusBlockEl(nb.id, 0);
      pushHistoryNow('structure');
      emit('user');
    }
  }

  function openSlashFor(b, textEl){
    const md = b.md || '';
    if (b.type !== 'paragraph' || !md.startsWith('/')){ closeSlash(); return; }
    const q = md.slice(1);
    const list = filterSlashCommands(q);
    if (!list.length){ closeSlash(); return; }
    if (state.slash && state.slash.menu && state.slash.query === q && state.slash.blockId === b.id) return;
    const items = list.map(c => ({ label: c.label, hint: c.hint, badge: c.badge, cid: c.id }));
    const rect = textEl.getBoundingClientRect();
    const menu = openPopupMenu({
      rect,
      title: '插入块 · 继续输入筛选',
      className: 'mde-slash',
      items,
      onPick: (it) => applySlash(b, it.cid),
    });
    state.slash = { blockId: b.id, menu, query: q };
  }

  /* ---------------- Block handle menu ---------------- */

  function openBlockMenu(b, anchorEl){
    const rect = anchorEl.getBoundingClientRect();
    if (state.activeId) blurActive(false);
    closeSlash();
    // The block object stays valid while the menu is open (blurActive never deletes blocks).
    const idx = tx.blockIndex(doc, b.id);
    if (idx < 0) return;
    const items = [];
    if (idx > 0) items.push({
      label: '上移', badge: '↑',
      run: () => {
        tx.moveBlock(doc, idx, idx - 1);
        state.activeId = null;
        renderAll();
        pushHistoryNow('structure');
        emit('user');
      },
    });
    if (idx < doc.blocks.length - 1) items.push({
      label: '下移', badge: '↓',
      run: () => {
        tx.moveBlock(doc, idx, idx + 1);
        state.activeId = null;
        renderAll();
        pushHistoryNow('structure');
        emit('user');
      },
    });
    items.push({
      label: '下方插入段落', badge: '+',
      run: () => {
        const nb = mkBlock('paragraph', { md: '', inlines: [] });
        tx.insertBlock(doc, idx + 1, nb);
        state.activeId = nb.id;
        renderAll();
        focusBlockEl(nb.id, 0);
        pushHistoryNow('structure');
        emit('user');
      },
    });
    items.push({
      label: '复制块', badge: '⧉',
      run: () => {
        const copy = JSON.parse(JSON.stringify(b));
        copy.id = nextId();
        copy.dirty = true;
        copy.source = { start: -1, end: -1, raw: '', leading: '' };
        tx.insertBlock(doc, idx + 1, copy);
        state.activeId = null;
        renderAll();
        pushHistoryNow('structure');
        emit('user');
      },
    });
    items.push({ sep: true });
    items.push({
      label: '删除块', badge: '×', danger: true,
      run: () => {
        if (state.activeId === b.id) state.activeId = null;
        tx.removeBlock(doc, b.id);
        state.activeId = null;
        renderAll();
        pushHistoryNow('structure');
        emit('user');
      },
    });
    openPopupMenu({ rect, title: BLOCK_TYPE_LABELS[b.type] || b.type, items });
  }

  /* ---------------- Text sync and input rules ---------------- */

  function directMarkerSpan(textEl){
    for (const ch of textEl.childNodes){
      if (ch.nodeType === 1 && ch.classList && ch.classList.contains('blk-mk')) return ch;
    }
    return null;
  }

  /** Parse a leading block-level Markdown marker in the active block; returns normalized type and matchLen. */
  function parseBlockMarker(raw){
    const s = String(raw == null ? '' : raw).replace(/\u00a0/g, ' ');
    if (!s) return null;
    let m;
    // Tasks: `- [ ]` / `- [x]`; partial input such as `- [` stays in the marker until complete.
    m = /^([-*+])[ \t]+\[([^\]]*)\](?:[ \t]+|$)/.exec(s);
    if (m && /^[ xX]?$/.test(m[2])){
      return { type: 'task', marker: m[1], checked: /[xX]/.test(m[2]), matchLen: m[0].length };
    }
    m = /^([-*+])[ \t]+\[[ xX]?\]?[ \t]*$/.exec(s);
    if (m){
      return { type: 'task', marker: m[1], checked: /[xX]/.test(s), matchLen: s.length };
    }
    m = /^(#{1,6})(?:[ \t]+|$)/.exec(s);
    if (m) return { type: 'heading', level: m[1].length, matchLen: m[0].length };
    m = /^(\d+)([.)]?)(?:[ \t]+|$)/.exec(s);
    if (m) return { type: 'list', ordered: true, marker: m[1] + (m[2] || '.'), matchLen: m[0].length };
    m = /^([-*+])(?:[ \t]+|$)/.exec(s);
    if (m) return { type: 'list', ordered: false, marker: m[1], matchLen: m[0].length };
    m = /^((?:>[ \t]?)+)/.exec(s);
    if (m){
      const depth = Math.max(1, (m[0].match(/>/g) || []).length);
      return { type: 'quote', depth, matchLen: m[0].length };
    }
    return null;
  }

  function markerStateMatches(b, parsed){
    if (!parsed) return b.type === 'paragraph';
    if (b.type !== parsed.type) return false;
    if (parsed.type === 'heading') return (b.level || 1) === parsed.level;
    if (parsed.type === 'list') return !!b.ordered === !!parsed.ordered && (b.marker || '-') === parsed.marker;
    if (parsed.type === 'task') return (b.marker || '-') === parsed.marker && !!b.checked === !!parsed.checked;
    if (parsed.type === 'quote') return Math.max(1, b.depth || 1) === (parsed.depth || 1);
    return true;
  }

  function applyMarkerToBlock(b, parsed){
    const oldIndent = b.indent || 0;
    for (const k of ['level', 'checked', 'ordered', 'marker', 'indent', 'depth']) delete b[k];
    if (!parsed){
      b.type = 'paragraph';
      b.dirty = true;
      return;
    }
    b.type = parsed.type;
    if (parsed.type === 'heading') b.level = parsed.level;
    else if (parsed.type === 'list'){
      b.marker = parsed.marker;
      b.ordered = !!parsed.ordered;
      if (oldIndent) b.indent = oldIndent;
    } else if (parsed.type === 'task'){
      b.marker = parsed.marker;
      b.checked = !!parsed.checked;
      if (oldIndent) b.indent = oldIndent;
    } else if (parsed.type === 'quote'){
      b.depth = Math.max(1, parsed.depth || 1);
    }
    b.dirty = true;
  }

  function updateTextBlockChrome(wrapEl, b){
    for (const cls of Array.from(wrapEl.classList)){
      if (/^blk-(heading|paragraph|list|task|quote)$/.test(cls)) wrapEl.classList.remove(cls);
    }
    wrapEl.classList.add('blk-' + b.type);
    wrapEl.dataset.blockType = b.type;
    applyQuoteChrome(wrapEl, b);
    for (const lvl of [1, 2, 3, 4, 5, 6]) wrapEl.classList.remove('blk-h' + lvl);
    if (b.type === 'heading') wrapEl.classList.add('blk-h' + Math.max(1, Math.min(6, b.level || 1)));
    wrapEl.classList.toggle('is-done', b.type === 'task' && !!b.checked);
    const hostLi = wrapEl.querySelector('.blk-li');
    if (hostLi && (b.type === 'list' || b.type === 'task')){
      hostLi.className = 'blk-li' + (b.type === 'task' ? ' blk-task' : '');
    }
    const cb = wrapEl.querySelector('input[data-role="task-check"]');
    if (cb) cb.checked = !!b.checked;
  }

  function snapshotTextCaret(textEl){
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return { place: 'content', offset: visibleLength(textEl) };
    const r = sel.getRangeAt(0);
    if (!textEl.contains(r.startContainer)) return { place: 'content', offset: visibleLength(textEl) };
    const mk = directMarkerSpan(textEl);
    if (mk && mk.contains(r.startContainer)){
      const pre = document.createRange();
      pre.selectNodeContents(mk);
      try { pre.setEnd(r.startContainer, r.startOffset); } catch (err){/* Ignore out-of-range points. */}
      return { place: 'marker', markerOffset: pre.toString().length };
    }
    return { place: 'content', offset: visibleOffsetAt(textEl, r.startContainer, r.startOffset) };
  }

  function setCaretMarkerOffset(mk, offset){
    const r = document.createRange();
    const tn = mk.firstChild;
    if (tn && tn.nodeType === 3){
      r.setStart(tn, Math.max(0, Math.min(offset, tn.nodeValue.length)));
    } else {
      r.selectNodeContents(mk);
      r.collapse(false);
    }
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function applyCaretToTextEl(textEl, caret){
    if (!caret){ setCaretVisibleOffset(textEl, 0); return; }
    if (caret.place === 'marker'){
      const mk = directMarkerSpan(textEl);
      if (mk){
        const len = (mk.textContent || '').length;
        // With the caret after the whole marker, continue typing at the start of the body text.
        if (caret.markerOffset >= len) setCaretVisibleOffset(textEl, 0);
        else setCaretMarkerOffset(mk, Math.max(0, caret.markerOffset));
      } else {
        setCaretVisibleOffset(textEl, 0);
      }
      return;
    }
    setCaretVisibleOffset(textEl, Math.max(0, caret.offset || 0));
  }

  function prependContentText(textEl, text){
    if (!text) return;
    const tn = document.createTextNode(text);
    const mk = directMarkerSpan(textEl);
    if (mk) textEl.insertBefore(tn, mk.nextSibling);
    else textEl.insertBefore(tn, textEl.firstChild);
  }

  /**
   * Typing over a fully selected marker can unwrap `.blk-mk` into plain text or
   * wrap it in <font>/<span>; re-detect the marker from leading text, consume its
   * characters, and re-wrap as `.blk-mk` so it is not treated as body content.
   */
  function recoverLeadingMarker(textEl){
    const lead = { text: '' };
    const collect = (node) => {
      for (const ch of node.childNodes){
        if (lead.text.length > 32) break;
        if (ch.nodeType === 3){ lead.text += ch.nodeValue || ''; continue; }
        if (ch.nodeType !== 1) continue;
        if (ch.classList.contains('blk-mk') || ch.classList.contains('mnode') || ch.tagName === 'BR') break;
        collect(ch);
      }
    };
    collect(textEl);
    if (!lead.text) return null;
    const parsed = parseBlockMarker(lead.text);
    if (!parsed) return null;

    let left = parsed.matchLen;
    const consume = (node) => {
      for (const ch of Array.from(node.childNodes)){
        if (left <= 0) break;
        if (ch.nodeType === 3){
          const v = ch.nodeValue || '';
          if (v.length <= left){ left -= v.length; ch.remove(); }
          else { ch.nodeValue = v.slice(left); left = 0; }
          continue;
        }
        if (ch.nodeType !== 1) continue;
        if (ch.classList.contains('mnode') || ch.tagName === 'BR') break;
        consume(ch);
        if (!ch.childNodes.length) ch.remove();
      }
    };
    consume(textEl);
    if (left > 0) return null;

    const mk = document.createElement('span');
    mk.className = 'blk-mk';
    mk.dataset.blockMk = '1';
    mk.textContent = lead.text.slice(0, parsed.matchLen);
    textEl.insertBefore(mk, textEl.firstChild);
    return { parsed, mk };
  }

  function rerenderTextBlockWithCaret(b, caret){
    const nw = replaceBlockDom(b);
    if (!nw) return null;
    const nt = nw.querySelector('.blk-text');
    if (nt){
      nt.contentEditable = 'true';
      nt.focus();
      applyCaretToTextEl(nt, caret);
    }
    return nw;
  }

  /**
   * Active text block starts with an editable `.blk-mk` marker:
   * update type/level/checked state from the live marker text and merge extra
   * characters into the body. Same-kind changes update in place; cross-kind
   * changes rebuild DOM and restore the caret.
   */
  function handleBlockMarkerInput(b, textEl){
    let mk = directMarkerSpan(textEl);
    const rawCaret = snapshotTextCaret(textEl);
    let caret = rawCaret;
    let domChanged = false;

    if (!mk){
      if (b.type === 'paragraph') return textEl;
      // Typing over the whole marker may strip the marker span; re-detect from leading text.
      const rec = recoverLeadingMarker(textEl);
      if (!rec){
        applyMarkerToBlock(b, null);
        b.md = serializeInlineDOM(textEl);
        b.inlines = parseInline(b.md);
        b.dirty = true;
        const keep = rawCaret.place === 'content'
          ? { place: 'content', offset: rawCaret.offset }
          : { place: 'content', offset: 0 };
        const nw = rerenderTextBlockWithCaret(b, keep);
        return (nw && nw.querySelector('.blk-text')) || textEl;
      }
      mk = rec.mk;
      const off = rawCaret.place === 'content' ? rawCaret.offset : 0;
      caret = off > rec.parsed.matchLen
        ? { place: 'content', offset: off - rec.parsed.matchLen }
        : { place: 'marker', markerOffset: off };
      domChanged = true;
    }

    const raw = (mk.textContent || '').replace(/\u00a0/g, ' ');
    const parsed = parseBlockMarker(raw);

    if (!parsed){
      // Marker no longer matches: move leftover text into the body and revert to paragraph.
      prependContentText(textEl, raw);
      mk.remove();
      if (caret.place === 'marker'){
        caret = { place: 'content', offset: Math.min(caret.markerOffset, raw.length) };
      } else {
        caret = { place: 'content', offset: caret.offset + raw.length };
      }
      applyMarkerToBlock(b, null);
      b.md = serializeInlineDOM(textEl);
      b.inlines = parseInline(b.md);
      b.dirty = true;
      const nw = rerenderTextBlockWithCaret(b, caret);
      return (nw && nw.querySelector('.blk-text')) || textEl;
    }

    if (parsed.matchLen < raw.length){
      const excess = raw.slice(parsed.matchLen);
      mk.textContent = raw.slice(0, parsed.matchLen);
      prependContentText(textEl, excess);
      if (caret.place === 'marker'){
        caret = caret.markerOffset > parsed.matchLen
          ? { place: 'content', offset: caret.markerOffset - parsed.matchLen }
          : { place: 'marker', markerOffset: caret.markerOffset };
      } else {
        caret = { place: 'content', offset: caret.offset + excess.length };
      }
      domChanged = true;
    }

    const changesModel = !markerStateMatches(b, parsed);
    const domFamilySame = b.type === parsed.type ||
      ((b.type === 'list' || b.type === 'task') && (parsed.type === 'list' || parsed.type === 'task'));

    if (domFamilySame){
      if (changesModel){
        const prevQuoteDepth = b.type === 'quote' ? quoteDepth(b) : 0;
        applyMarkerToBlock(b, parsed);
        if (b.type === 'quote' && quoteDepth(b) !== prevQuoteDepth){
          // Quote depth changed: rebuild quote layers so outer lines wrap inner blocks.
          b.md = serializeInlineDOM(textEl);
          b.inlines = parseInline(b.md);
          b.dirty = true;
          renderAll();
          const ntEl = getBlockEl(b.id) && getBlockEl(b.id).querySelector('.blk-text');
          if (ntEl){
            ntEl.contentEditable = 'true';
            ntEl.focus();
            applyCaretToTextEl(ntEl, caret);
            return ntEl;
          }
          return textEl;
        }
        const wrapEl = textEl.closest('.blk');
        if (wrapEl) updateTextBlockChrome(wrapEl, b);
      }
      if (domChanged){
        b.md = serializeInlineDOM(textEl);
        b.inlines = parseInline(b.md);
        b.dirty = true;
        applyCaretToTextEl(textEl, caret);
      }
      return textEl;
    }

    applyMarkerToBlock(b, parsed);
    b.md = serializeInlineDOM(textEl);
    b.inlines = parseInline(b.md);
    b.dirty = true;
    const nw = rerenderTextBlockWithCaret(b, caret);
    return (nw && nw.querySelector('.blk-text')) || textEl;
  }

  function syncActiveText(b, textEl){
    let textNow = textEl;
    if (state.mode === 'edit' && TEXT_BLOCK_TYPES.has(b.type)){
      textNow = handleBlockMarkerInput(b, textEl) || textEl;
    }
    b.md = serializeInlineDOM(textNow);
    b.inlines = parseInline(b.md);
    b.dirty = true;
    if (state.mode === 'edit'){
      if (b.type === 'paragraph' && b.md.startsWith('/')) openSlashFor(b, textNow);
      else if (state.slash && state.slash.blockId === b.id) closeSlash();
    }
    emit('user');
    scheduleHistory('type');
    refreshOutline();
  }

  /* ---------------- Inline math/code: read mode ↔ edit mode ---------------- */

  /** Parse inline math source (including `$` fences): returns inline / block / empty / invalid. */
  function parseInlineMathSource(raw){
    const v = raw == null ? '' : String(raw);
    const trimmed = v.trim();
    if (trimmed === '' || trimmed === '$' || trimmed === '$$'){
      return { kind: 'empty', tex: '' };
    }
    const lead = (/^\$+/.exec(v) || [''])[0].length;
    const trail = (/\$+$/.exec(v) || [''])[0].length;
    if (lead >= 2 || trail >= 2){
      const tex = v.replace(/^\$+/, '').replace(/\$+$/, '');
      return { kind: 'block', tex };
    }
    if (lead === 1 && trail === 1 && v.length >= 2){
      return { kind: 'inline', tex: v.slice(1, -1) };
    }
    const plain = v.replace(/^\$+/, '').replace(/\$+$/, '');
    return { kind: 'invalid', tex: plain, plain };
  }

  /** Parse inline code source (including backtick fences). */
  function parseCodeInlineSource(raw){
    const v = raw == null ? '' : String(raw);
    const lm = /^(`+)/.exec(v);
    const tm = /(`+)$/.exec(v);
    if (!lm || !tm) return { kind: 'invalid', plain: v.replace(/`/g, '') };
    const fence = lm[1];
    if (tm[1].length !== fence.length || v.length < fence.length * 2){
      return { kind: 'invalid', plain: v.replace(/`/g, '') };
    }
    return { kind: 'inline', fence, code: v.slice(fence.length, v.length - fence.length) };
  }

  function normalizeCodeContent(code){
    const s = String(code == null ? '' : code);
    if (s.length >= 2 && s[0] === ' ' && s[s.length - 1] === ' ' && /[^ ]/.test(s)) return s.slice(1, -1);
    return s;
  }

  function restoreCodeChildren(wrap, raw){
    const parsed = parseCodeInlineSource(raw);
    wrap.dataset.raw = raw;
    const code = document.createElement('code');
    code.textContent = parsed.kind === 'inline' ? normalizeCodeContent(parsed.code) : String(raw || '');
    wrap.replaceChildren(code);
  }

  function syncInlineLive(b, textEl){
    if (!textEl) return;
    b.md = serializeInlineDOM(textEl);
    b.inlines = parseInline(b.md);
    b.dirty = true;
    emit('user');
    scheduleHistory('type');
  }

  function visibleOffsetBefore(textEl, node){
    const pre = document.createRange();
    pre.selectNodeContents(textEl);
    pre.setEndBefore(node);
    const tmp = document.createElement('div');
    tmp.appendChild(pre.cloneContents());
    return visibleLength(tmp);
  }

  function restoreMnodeChildren(wrap, tex){
    wrap.dataset.tex = tex;
    const frag = inlineToDOM([{ type: 'math-inline', tex }], { markers: true, renderers: state.renderers });
    const fresh = frag.querySelector && frag.querySelector('.mnode');
    if (fresh) wrap.replaceChildren(...Array.from(fresh.childNodes));
  }

  function commitInlineModel(b, textEl){
    b.md = serializeInlineDOM(textEl);
    b.inlines = parseInline(b.md);
    b.dirty = true;
    emit('user');
    pushHistoryNow('structure');
    refreshOutline();
  }

  /** Promote inline math to a block: split surrounding text into before / math / after blocks. */
  function convertInlineMathToBlock(b, textEl, wrap, tex){
    if (!textEl || !wrap || !wrap.isConnected) return false;
    const pre = document.createRange();
    pre.selectNodeContents(textEl);
    pre.setEndBefore(wrap);
    const post = document.createRange();
    post.selectNodeContents(textEl);
    post.setStartAfter(wrap);
    const before = serializeFragment(pre.cloneContents()).trim();
    const after = serializeFragment(post.cloneContents()).trim();
    flushPendingType();
    const idx = tx.blockIndex(doc, b.id);
    if (idx < 0) return false;
    replaceBlockFields(b, { type: 'math-block', tex: String(tex == null ? '' : tex), multiline: true });
    if (before){
      const pb = mkBlock('paragraph', { md: before, inlines: parseInline(before) });
      tx.insertBlock(doc, idx, pb);
    }
    if (after){
      const ab = mkBlock('paragraph', { md: after, inlines: parseInline(after) });
      tx.insertBlock(doc, idx + 1 + (before ? 1 : 0), ab);
    }
    closeSlash();
    state.activeId = null;
    renderAll();
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
    const blkEl = getBlockEl(b.id);
    const card = blkEl && blkEl.querySelector('.blk-math');
    if (card) card.click();
    return true;
  }

  /** Switch an inline math node to `$source$` + live preview editing; fences live inside the same input. */
  function openInlineMath(b, textEl, wrap, clickPos){
    if (!wrap) return;
    if (wrap.classList.contains('is-editing')){
      const ex = wrap.__imath;
      if (ex && ex.input) ex.input.focus();
      return;
    }
    flushPendingType();
    closeSlash();
    const origTex = wrap.dataset.tex || '';
    const origRaw = '$' + origTex + '$';
    const st = { origTex, origRaw, done: false, timer: 0, input: null };
    wrap.__imath = st;
    wrap.classList.add('is-editing');
    wrap.classList.remove('has-error');
    wrap.innerHTML = '';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'imath-ta';
    input.spellcheck = false;
    input.value = origRaw;
    input.placeholder = '$TeX$';
    input.setAttribute('aria-label', '行内公式源码（含 $ 围栏）');

    const pv = document.createElement('span');
    pv.className = 'math-preview imath-pv';
    pv.dataset.display = '0';
    pv.dataset.tex = origTex;

    const err = document.createElement('span');
    err.className = 'imath-err';
    err.hidden = true;
    err.setAttribute('role', 'alert');

    wrap.appendChild(pv);
    wrap.appendChild(input);
    wrap.appendChild(err);
    st.input = input;

    const sizeInput = () => {
      input.style.width = Math.max(5, Math.min(48, input.value.length + 2)) + 'ch';
    };

    /* Render preview and syntax error in one KaTeX pass; caret marker is injected while focused. */
    function renderInlinePreview(){
      const parsed = parseInlineMathSource(input.value);
      const tex = parsed.tex != null ? parsed.tex : '';
      pv.dataset.tex = tex;
      const focused = document.activeElement === input;
      const k = state.renderers && state.renderers.katex;
      const canRender = !!(k && typeof k.renderToString === 'function');
      let html = '';
      let errMsg = '';
      if (focused && parsed.kind === 'inline' && canRender){
        const innerCaret = Math.max(0, Math.min(tex.length, (input.selectionStart == null ? input.value.length : input.selectionStart) - 1));
        const built = buildCaretTex(tex, innerCaret);
        if (built){
          try {
            html = k.renderToString(built.tex, { displayMode: false, throwOnError: true, strict: 'ignore', trust: true });
          } catch (e){ errMsg = formatMathError(e); }
        }
      }
      if (!html){
        let rendered = false;
        if (canRender){
          try {
            html = k.renderToString(tex, { displayMode: false, throwOnError: true, strict: 'ignore' });
            rendered = true;
            errMsg = '';
          } catch (e){
            if (parsed.kind === 'inline' && !errMsg) errMsg = formatMathError(e);
          }
        }
        if (!rendered) html = renderMathHTML(tex, false, state.renderers);
      }
      pv.innerHTML = html;
      if (parsed.kind !== 'inline') errMsg = '';
      err.textContent = errMsg;
      err.title = errMsg;
      err.hidden = !errMsg;
      wrap.classList.toggle('has-error', !!errMsg);
    }

    const onInlinePvDown = (ev) => {
      if (st.done) return;
      if (ev.button != null && ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      const parsed = parseInlineMathSource(input.value);
      const tex = parsed.tex != null ? parsed.tex : '';
      input.focus();
      if (parsed.kind === 'inline'){
        const off = mapPreviewClickToCaret(state.renderers && state.renderers.katex, pv, tex, ev.clientX, ev.clientY, false);
        if (off != null){
          const p = Math.max(1, Math.min(Math.max(1, input.value.length - 1), off + 1));
          input.setSelectionRange(p, p);
        }
      }
      renderInlinePreview();
    };
    pv.addEventListener('mousedown', onInlinePvDown);

    function promoteToBlock(parsed){
      if (st.done) return;
      st.done = true;
      if (st.timer){ clearTimeout(st.timer); st.timer = 0; }
      wrap.__imath = null;
      wrap.classList.remove('is-editing', 'has-error');
      const textElNow = (wrap.closest && wrap.closest('.blk-text')) || null;
      convertInlineMathToBlock(b, textElNow, wrap, parsed.tex || '');
    }

    function finish(mode, caretDir){
      if (st.done) return;
      st.done = true;
      if (st.timer){ clearTimeout(st.timer); st.timer = 0; }
      const connected = wrap.isConnected;
      const textElNow = (wrap.closest && wrap.closest('.blk-text')) || null;
      const startOff = connected && textElNow ? visibleOffsetBefore(textElNow, wrap) : 0;
      wrap.classList.remove('is-editing', 'has-error');
      wrap.__imath = null;
      if (!connected) return;

      if (mode === 'cancel'){
        wrap.dataset.tex = origTex;
        restoreMnodeChildren(wrap, origTex);
        if (textElNow && caretDir){
          textElNow.focus();
          setCaretVisibleOffset(textElNow, caretDir === 'before' ? startOff : startOff + 1);
        }
        return;
      }

      const parsed = parseInlineMathSource(input.value);
      if (parsed.kind === 'block'){
        convertInlineMathToBlock(b, textElNow, wrap, parsed.tex || '');
        return;
      }
      if (parsed.kind === 'empty'){
        wrap.remove();
        if (textElNow){
          textElNow.focus();
          setCaretVisibleOffset(textElNow, startOff);
          commitInlineModel(b, textElNow);
        }
        return;
      }
      if (parsed.kind === 'invalid'){
        const plain = parsed.plain || '';
        const tn = document.createTextNode(plain);
        wrap.replaceWith(tn);
        if (textElNow){
          textElNow.focus();
          setCaretVisibleOffset(textElNow, caretDir === 'before' ? startOff : startOff + plain.length);
          commitInlineModel(b, textElNow);
        }
        return;
      }

      const finalTex = parsed.tex;
      const wasChanged = finalTex !== origTex;
      wrap.dataset.tex = finalTex;
      restoreMnodeChildren(wrap, finalTex);
      if (textElNow && caretDir){
        textElNow.focus();
        setCaretVisibleOffset(textElNow, caretDir === 'before' ? startOff : startOff + 1);
      }
      if (wasChanged && textElNow) commitInlineModel(b, textElNow);
    }

    input.addEventListener('input', () => {
      if (st.done) return;
      const parsed = parseInlineMathSource(input.value);
      if (parsed.kind === 'block'){
        promoteToBlock(parsed);
        return;
      }
      wrap.dataset.tex = parsed.tex != null ? parsed.tex : '';
      sizeInput();
      renderInlinePreview();
    });
    input.addEventListener('click', () => { if (!st.done) renderInlinePreview(); });
    input.addEventListener('keyup', () => { if (!st.done) renderInlinePreview(); });
    input.addEventListener('select', () => { if (!st.done) renderInlinePreview(); });
    input.addEventListener('mouseup', () => { if (!st.done) renderInlinePreview(); });
    input.addEventListener('keydown', (ev) => {
      if (handleSelectAllShortcut(ev)) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter'){
        ev.preventDefault();
        ev.stopPropagation();
        finish('commit', 'after');
        return;
      }
      if (ev.key === 'Escape'){
        ev.preventDefault();
        ev.stopPropagation();
        finish('cancel', 'after');
        return;
      }
      if (ev.key === 'ArrowLeft' && input.selectionStart === 0 && input.selectionEnd === 0){
        ev.preventDefault();
        ev.stopPropagation();
        finish('commit', 'before');
        return;
      }
      if (ev.key === 'ArrowRight' && input.selectionStart === input.value.length && input.selectionEnd === input.value.length){
        ev.preventDefault();
        ev.stopPropagation();
        finish('commit', 'after');
        return;
      }
      ev.stopPropagation();
    });
    input.addEventListener('blur', () => {
      if (st.done) return;
      finish('commit', null);
    });

    sizeInput();
    input.focus();
    renderInlinePreview();
    // Place the caret at the clicked position when available, otherwise before the closing `$`; never select all.
    let initialCaret = Math.max(1, input.value.length - 1);
    let clickMapped = false;
    if (clickPos){
      const parsed0 = parseInlineMathSource(input.value);
      if (parsed0.kind === 'inline'){
        let cx = null, cy = null;
        if (typeof clickPos.fracX === 'number'){
          const pr = pv.getBoundingClientRect();
          if (pr.width > 0){ cx = pr.left + clickPos.fracX * pr.width; cy = pr.top + pr.height / 2; }
        } else if (typeof clickPos.x === 'number'){
          cx = clickPos.x; cy = clickPos.y;
        }
        if (cx != null){
          const off = mapPreviewClickToCaret(state.renderers && state.renderers.katex, pv, parsed0.tex || '', cx, cy, false);
          if (off != null){ initialCaret = Math.max(1, Math.min(input.value.length - 1, off + 1)); clickMapped = true; }
        }
      }
    }
    if (!clickMapped && clickPos && typeof clickPos.fracX === 'number'){
      // Fallback approximation by source length ratio when boundary measurement is unavailable.
      const inner = input.value.slice(1, -1);
      const approx = Math.round((inner.length) * clickPos.fracX);
      initialCaret = Math.max(1, Math.min(Math.max(1, input.value.length - 1), approx + 1));
    }
    input.setSelectionRange(initialCaret, initialCaret);
    renderInlinePreview();
  }

  /** Switch inline code to `` `code` `` editing with backtick fences inside the same input. */
  function openInlineCode(b, textEl, wrap){
    if (!wrap) return;
    if (wrap.classList.contains('is-editing')){
      const ex = wrap.__icode;
      if (ex && ex.input) ex.input.focus();
      return;
    }
    flushPendingType();
    closeSlash();
    const origRaw = wrap.dataset.raw || ('`' + (wrap.textContent || '') + '`');
    const st = { origRaw, done: false, input: null };
    wrap.__icode = st;
    wrap.classList.add('is-editing');
    wrap.innerHTML = '';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'icode-ta';
    input.spellcheck = false;
    input.value = origRaw;
    input.setAttribute('aria-label', '行内代码源码（含反引号）');
    wrap.appendChild(input);
    st.input = input;

    const sizeInput = () => {
      input.style.width = Math.max(4, Math.min(46, input.value.length + 2)) + 'ch';
    };

    function finish(mode, caretDir){
      if (st.done) return;
      st.done = true;
      const connected = wrap.isConnected;
      const textElNow = (wrap.closest && wrap.closest('.blk-text')) || null;
      const startOff = connected && textElNow ? visibleOffsetBefore(textElNow, wrap) : 0;
      wrap.classList.remove('is-editing', 'has-error');
      wrap.__icode = null;
      if (!connected) return;

      if (mode === 'cancel'){
        restoreCodeChildren(wrap, origRaw);
      } else {
        const parsed = parseCodeInlineSource(input.value);
        if (parsed.kind === 'inline'){
          wrap.dataset.raw = input.value;
          restoreCodeChildren(wrap, input.value);
          if (input.value !== origRaw && textElNow) commitInlineModel(b, textElNow);
        } else {
          const plain = parsed.kind === 'invalid' ? (parsed.plain || '') : input.value;
          const tn = document.createTextNode(plain);
          wrap.replaceWith(tn);
          if (textElNow){
            textElNow.focus();
            setCaretVisibleOffset(textElNow, caretDir === 'before' ? startOff : startOff + plain.length);
            commitInlineModel(b, textElNow);
          }
          return;
        }
      }
      if (textElNow && caretDir){
        textElNow.focus();
        setCaretVisibleOffset(textElNow, caretDir === 'before' ? startOff : startOff + 1);
      }
    }

    input.addEventListener('input', () => {
      if (st.done) return;
      const parsed = parseCodeInlineSource(input.value);
      if (parsed.kind === 'inline'){
        wrap.classList.remove('has-error');
        wrap.dataset.raw = input.value;
        const textElNow = wrap.closest && wrap.closest('.blk-text');
        if (textElNow) syncInlineLive(b, textElNow);
      } else {
        wrap.classList.add('has-error');
      }
      sizeInput();
    });
    input.addEventListener('keydown', (ev) => {
      if (handleSelectAllShortcut(ev)) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Enter'){
        ev.preventDefault();
        ev.stopPropagation();
        finish('commit', 'after');
        return;
      }
      if (ev.key === 'Escape'){
        ev.preventDefault();
        ev.stopPropagation();
        finish('cancel', 'after');
        return;
      }
      if (ev.key === 'ArrowLeft' && input.selectionStart === 0 && input.selectionEnd === 0){
        ev.preventDefault();
        ev.stopPropagation();
        finish('commit', 'before');
        return;
      }
      if (ev.key === 'ArrowRight' && input.selectionStart === input.value.length && input.selectionEnd === input.value.length){
        ev.preventDefault();
        ev.stopPropagation();
        finish('commit', 'after');
        return;
      }
      ev.stopPropagation();
    });
    input.addEventListener('blur', () => {
      if (st.done) return;
      finish('commit', null);
    });

    sizeInput();
    input.focus();
    const p = parseCodeInlineSource(origRaw);
    const from = p.kind === 'inline' ? p.fence.length : 0;
    const to = Math.max(from, origRaw.length - from);
    input.setSelectionRange(from, to);
  }

  /** Find the adjacent inline atom node (.mnode / .mde-eqref): dir=-1 before, dir=+1 after. */
  function mnodeAtCaretBoundary(textEl, dir){
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!r.collapsed || !textEl.contains(r.startContainer)) return null;
    const caretOff = visibleOffsetAt(textEl, r.startContainer, r.startOffset);
    const nodes = textEl.querySelectorAll('.mnode, .mde-eqref, .icode');
    for (const mn of nodes){
      if (mn.classList.contains('is-editing')) continue;
      const start = visibleOffsetBefore(textEl, mn);
      if (dir < 0 && caretOff === start + 1) return { node: mn, start, end: start + 1 };
      if (dir > 0 && caretOff === start) return { node: mn, start, end: start + 1 };
    }
    return null;
  }

  function deleteMnodeAtomically(b, textEl, hit){
    flushPendingType();
    hit.node.remove();
    setCaretVisibleOffset(textEl, hit.start);
    b.md = serializeInlineDOM(textEl);
    b.inlines = parseInline(b.md);
    b.dirty = true;
    emit('user');
    pushHistoryNow('structure');
    refreshOutline();
  }

  function syncCode(b, ta){
    b.code = ta.value;
    b.inlines = parseInline(b.code);
    b.dirty = true;
    autosizeCode(ta);
    refreshCodeHighlight(ta, b.lang, state.renderers);
    emit('user');
    scheduleHistory('type');
  }

  function applyInputRule(b, rule){
    if (rule.type === 'math-block'){
      replaceBlockFields(b, { type: 'math-block', tex: rule.extra.tex || '', multiline: true });
      state.activeId = null;
      const nw = replaceBlockDom(b);
      pushHistoryNow('structure');
      emit('user');
      const card = nw && nw.querySelector('.blk-math');
      if (card) card.click();
      return;
    }
    replaceBlockFields(b, { type: rule.type, ...rule.extra, md: '', inlines: [] });
    state.activeId = b.id;
    rerenderActive(b, 'start');
    pushHistoryNow('structure');
    emit('user');
  }

  function convertToParagraph(b, md){
    replaceBlockFields(b, { type: 'paragraph', md, inlines: parseInline(md) });
    state.activeId = b.id;
    rerenderActive(b, 'start');
    pushHistoryNow('structure');
    emit('user');
  }

  function handleEnter(b, textEl, inheritStyle){
    // Enter while editing an inline atom commits only that atom instead of converting/splitting the block.
    const editingInline = textEl.querySelector && textEl.querySelector('.mnode.is-editing, .icode.is-editing');
    if (editingInline){
      const inp = editingInline.querySelector('.imath-ta, .icode-ta');
      if (inp) inp.focus();
      return;
    }
    const parts = splitAtCaret(textEl);
    const full = serializeInlineDOM(textEl);
    b.md = full;
    if (b.type === 'paragraph' && parts.before.trim() === '$$' && !parts.after.trim()){
      replaceBlockFields(b, { type: 'math-block', tex: '', multiline: true });
      state.activeId = null;
      const nw = replaceBlockDom(b);
      pushHistoryNow('structure');
      emit('user');
      const card = nw && nw.querySelector('.blk-math');
      if (card) card.click();
      return;
    }
    // Enter on an empty list/task/quote line converts it to a paragraph; Ctrl/Cmd+Enter keeps the style.
    if (!inheritStyle && (b.type === 'list' || b.type === 'task' || b.type === 'quote') && !parts.before.trim() && !parts.after.trim()){
      convertToParagraph(b, '');
      return;
    }
    // Enter starts a plain paragraph; Ctrl/Cmd+Enter starts a paragraph with the same style.
    tx.splitTextBlock(doc, b.id, parts.before.length, { inheritStyle: !!inheritStyle });
    const nb = doc.blocks[tx.blockIndex(doc, b.id) + 1];
    if (!nb) return;
    state.activeId = nb.id;
    renderAll();
    focusBlockEl(nb.id, 0);
    pushHistoryNow('structure');
    emit('user');
  }

  function handleBackspace(b, textEl){
    if (b.type !== 'paragraph'){
      const md = serializeInlineDOM(textEl);
      convertToParagraph(b, md);
      return;
    }
    // Merge only with the immediately preceding text block, never across code/table atoms.
    const idx = tx.blockIndex(doc, b.id);
    const prev = idx > 0 ? doc.blocks[idx - 1] : null;
    if (!prev || !TEXT_BLOCK_TYPES.has(prev.type)) return;
    const curMd = serializeInlineDOM(textEl);
    b.md = curMd;
    b.inlines = parseInline(curMd);
    b.dirty = true;
    const merged = tx.mergeWithPrevious(doc, b.id);
    if (!merged) return;
    state.activeId = merged.id;
    renderAll();
    const blkEl = getBlockEl(merged.id);
    const textEl2 = blkEl && blkEl.querySelector('.blk-text');
    if (textEl2){
      textEl2.contentEditable = 'true';
      textEl2.focus();
      const total = visibleLength(textEl2);
      const curLen = visibleLengthFromMd(curMd);
      setCaretVisibleOffset(textEl2, Math.max(0, total - curLen));
    }
    pushHistoryNow('structure');
    emit('user');
  }

  /** Delete at the caret when it sits at the end of a text block: merge the next text block, never across containers. */
  function handleDeleteForward(b, textEl){
    const idx = tx.blockIndex(doc, b.id);
    const next = idx >= 0 && idx + 1 < doc.blocks.length ? doc.blocks[idx + 1] : null;
    if (!next || !TEXT_BLOCK_TYPES.has(next.type)) return;
    const caretOff = visibleLength(textEl);
    const curMd = serializeInlineDOM(textEl);
    b.md = curMd;
    b.inlines = parseInline(curMd);
    b.dirty = true;
    const merged = tx.mergeWithPrevious(doc, next.id);
    if (!merged) return;
    state.activeId = merged.id;
    renderAll();
    focusBlockEl(merged.id, caretOff);
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
  }

  /* ---------------- Event delegation ---------------- */

  /** Insert and focus an empty paragraph after the given block (index=-1 inserts at the document start). */
  function insertNormalParagraphAfter(index){
    if (state.activeId) blurActive(true);
    closeSlash();
    const nb = mkBlock('paragraph', { md: '', inlines: [] });
    tx.insertBlock(doc, index + 1, nb);
    state.activeId = nb.id;
    renderAll();
    focusBlockEl(nb.id, 0);
    emit('user');
    scheduleHistory('type');
    return nb;
  }

  /** Click in body/right blank space: text blocks go to line end; standalone containers open a paragraph on the right. */
  function handleBlankAreaClick(e){
    if (state.mode !== 'edit') return false;
    const els = Array.from(bodyEl.querySelectorAll(':scope > .blk'));
    if (!els.length){ insertNormalParagraphAfter(-1); return true; }
    const x = e.clientX, y = e.clientY;
    let hit = null;
    for (const el of els){
      const r = el.getBoundingClientRect();
      if (y >= r.top && y <= r.bottom){ hit = el; break; }
    }
    if (!hit){
      let best = null, bestBottom = -Infinity;
      for (const el of els){
        const r = el.getBoundingClientRect();
        if (r.bottom <= y && r.bottom > bestBottom){ best = el; bestBottom = r.bottom; }
      }
      const lastEl = els[els.length - 1];
      const lastR = lastEl.getBoundingClientRect();
      if (y >= lastR.bottom - 2) hit = lastEl;
      else if (best && y - bestBottom <= 56) hit = best;
      else return false;
    }
    const b = tx.findBlock(doc, hit.dataset.id);
    if (!b) return false;
    const idx = tx.blockIndex(doc, b.id);
    if (TEXT_BLOCK_TYPES.has(b.type)){
      activateBlock(b.id, null);
      return true;
    }
    // Standalone containers: clicking left/right/above/below whitespace places the edge caret instead of creating a line.
    const box = containerBoxOf(hit) || hit;
    const br = box.getBoundingClientRect();
    let side;
    if (x < br.left) side = 'before';
    else if (x > br.right) side = 'after';
    else if (y < br.top) side = 'before';
    else side = 'after';
    setEdgeCaret(b.id, side);
    return true;
  }

  function onScrollMouseDown(e){
    if (state.mode !== 'edit' || e.defaultPrevented) return;
    if (bodyEl.contains(e.target)) return;
    // Inner mousedown may replace DOM (inline math activation, cell editing), detaching e.target from body;
    // use the dispatch-fixed composedPath to tell inside-block clicks from blank-space clicks.
    const path = e.composedPath ? e.composedPath() : [];
    if (path.some(n => n && n.nodeType === 1 && n.classList && n.classList.contains('blk'))) return;
    const rect = scroll.getBoundingClientRect();
    if (e.clientX - rect.left >= scroll.clientWidth) return; // Ignore the scrollbar gutter.
    if (handleBlankAreaClick(e)) e.preventDefault();
  }

  function onBodyMouseDown(e){
    pendingTextClick = null;
    keyboardSel = null;
    dragSel = null;
    mouseDrag = null;
    setProgramBodyEditable(false);
    const target = e.target;
    // Child modules (table cells, etc.) may redraw DOM during mousedown, detaching e.target;
    // composedPath is fixed at dispatch time and still identifies the original block/region.
    const path = e.composedPath ? e.composedPath() : [];
    const pathHas = (sel) => path.some(n => n && n.nodeType === 1 && n.matches && n.matches(sel));
    const pathFind = (sel) => { for (const n of path){ if (n && n.nodeType === 1 && n.matches && n.matches(sel)) return n; } return null; };
    const refEl = pathFind('.mde-eqref') || (target.closest && target.closest('.mde-eqref'));
    if (refEl){
      e.preventDefault();
      e.stopPropagation();
      jumpToFormula(refEl.dataset.label || '');
      return;
    }
    if (edgeCaretEl && target === edgeCaretEl){
      e.preventDefault();
      edgeCaretEl.focus({ preventScroll: true });
      return;
    }
    if (pathHas('button, a, input, textarea, select') || (target.closest && target.closest('button, a, input, textarea, select'))){
      if (state.edge && !pathFind('.blk-gutter')) clearEdgeCaret();
      return;
    }
    if (state.edge) clearEdgeCaret();
    const blkEl = pathFind('.blk') || (target.closest && target.closest('.blk'));
    if (!blkEl){
      if (state.mode === 'edit'){
        e.preventDefault();
        handleBlankAreaClick(e);
      }
      return;
    }
    if (state.mode !== 'edit') return;
    const id = blkEl.dataset.id;
    lastContextBlockId = id;
    const b = tx.findBlock(doc, id);
    if (!b) return;
    if (!TEXT_BLOCK_TYPES.has(b.type)){
      // Clicking a container border/right whitespace opens a paragraph after it; inner controls keep their own behavior.
      const inner = pathHas('.tbl-box, .blk-code-wrap, .blk-math, .blk-ex-wrap, .blk-raw, .hr, .blk-hr, .blk-gutter') || (target.closest && target.closest('.tbl-box, .blk-code-wrap, .blk-math, .blk-ex-wrap, .blk-raw, .hr, .blk-hr, .blk-gutter'));
      if (!inner || target === blkEl){
        e.preventDefault();
        handleBlankAreaClick(e);
      }
      return;
    }
    const mn = pathFind('.mnode') || (target.closest && target.closest('.mnode'));
    if (mn){
      e.preventDefault();
      if (mn.classList.contains('is-editing')){
        const ex = mn.__imath;
        if (ex && ex.input) ex.input.focus();
        return;
      }
      bodyEl.querySelectorAll('.mnode.is-editing .imath-ta, .icode.is-editing .icode-ta').forEach(inp => inp.blur());
      // Record the horizontal click ratio in the rendered atom so activation can map it back to the source caret.
      const mr0 = mn.getBoundingClientRect();
      const clickPos = mr0.width > 0 ? { fracX: Math.max(0, Math.min(1, (e.clientX - mr0.left) / mr0.width)) } : null;
      if (state.activeId !== id){
        const oldText = blkEl.querySelector('.blk-text');
        const idx = oldText ? Array.from(oldText.querySelectorAll('.mnode')).indexOf(mn) : -1;
        activateBlock(id, null);
        const nwText = getBlockEl(id) && getBlockEl(id).querySelector('.blk-text');
        const targetMn = idx >= 0 && nwText ? nwText.querySelectorAll('.mnode')[idx] : null;
        if (nwText && targetMn) openInlineMath(b, nwText, targetMn, clickPos);
      } else {
        const textEl = blkEl.querySelector('.blk-text');
        if (textEl) openInlineMath(b, textEl, mn, clickPos);
      }
      return;
    }
    const ic = pathFind('.icode') || (target.closest && target.closest('.icode'));
    if (ic){
      e.preventDefault();
      if (ic.classList.contains('is-editing')){
        const ex = ic.__icode;
        if (ex && ex.input) ex.input.focus();
        return;
      }
      bodyEl.querySelectorAll('.mnode.is-editing .imath-ta, .icode.is-editing .icode-ta').forEach(inp => inp.blur());
      if (state.activeId !== id){
        const oldText = blkEl.querySelector('.blk-text');
        const idx = oldText ? Array.from(oldText.querySelectorAll('.icode')).indexOf(ic) : -1;
        activateBlock(id, null);
        const nwText = getBlockEl(id) && getBlockEl(id).querySelector('.blk-text');
        const targetIc = idx >= 0 && nwText ? nwText.querySelectorAll('.icode')[idx] : null;
        if (nwText && targetIc) openInlineCode(b, nwText, targetIc);
      } else {
        const textEl = blkEl.querySelector('.blk-text');
        if (textEl) openInlineCode(b, textEl, ic);
      }
      return;
    }
    if (state.activeId === id){
      // Drag in the active block: double/triple-click stays native word selection; marker area stays native;
      // other drags use programmatic selection so contenteditable does not trap the drag inside the block.
      if (target.closest && target.closest('.blk-mk')) return;
      if (e.detail >= 2) return;
      if (e.button != null && e.button !== 0) return;
      const textEl = blkEl.querySelector('.blk-text');
      if (!textEl) return;
      e.preventDefault();
      let off = pointVisibleOffset(textEl, e.clientX, e.clientY);
      if (off == null) off = visibleLength(textEl);
      textEl.focus({ preventScroll: true });
      setCaretVisibleOffset(textEl, off);
      mouseDrag = { anchorId: id, anchorOffset: off, textEl, startX: e.clientX, startY: e.clientY, started: false };
      syncSelectedBlocks();
      return;
    }
    // Inactive text block: let the browser start native selection (supports cross-block drag);
  // a collapsed click is handled on mouseup to activate the block at the click position.
    pendingTextClick = { id, x: e.clientX, y: e.clientY };
  }

  function onBodyInput(e){
    const t = e.target;
    const blkEl = t.closest && t.closest('.blk');
    if (!blkEl) return;
    const b = tx.findBlock(doc, blkEl.dataset.id);
    if (!b) return;
    if (t.classList && t.classList.contains('blk-code-ta')){
      syncCode(b, t);
      return;
    }
    if (t.classList && t.classList.contains('blk-text') && state.activeId === b.id){
      if (e.isComposing || state.composing) return;
      syncActiveText(b, t);
    }
  }

  /** Capture IME commits / insertText for body-focused program selections before the browser mutates block DOM. */
  function onBodyBeforeInput(e){
    if (state.mode !== 'edit' || state.destroyed || !keyboardSel) return;
    const t = e.target;
    if (!t || (t !== bodyEl && !bodyEl.contains(t))) return;
    if (t.classList && t.classList.contains('blk-text')) return;
    const type = e.inputType || '';
    if (type === 'insertText' || type === 'insertFromComposition'){
      if (typeof e.data === 'string' && e.data.length){
        e.preventDefault();
        replaceProgramSelectionWithText(e.data);
      }
      return;
    }
    if (type === 'insertParagraph' || type === 'insertLineBreak'){
      e.preventDefault();
      replaceProgramSelectionWithParagraph();
      return;
    }
    if (type === 'deleteContentBackward' || type === 'deleteContentForward' || type === 'deleteByCut'){
      e.preventDefault();
      deleteProgramSelection();
    }
  }

  function onBodyCompositionStart(){
    state.composing = true;
  }

  function onBodyCompositionEnd(e){
    state.composing = false;
    const t = e.target;
    if (keyboardSel && t === bodyEl && programBodyEditable){
      if (typeof e.data === 'string' && e.data.length){
        replaceProgramSelectionWithText(e.data);
      }
      return;
    }
    const blkEl = t.closest && t.closest('.blk');
    if (!blkEl) return;
    const b = tx.findBlock(doc, blkEl.dataset.id);
    if (b && t.classList && t.classList.contains('blk-text') && state.activeId === b.id){
      syncActiveText(b, t);
    }
  }

  const LIST_INDENT_STEP = 2;
  const LIST_INDENT_MAX = 12;

  /** Home on a marker-bearing block's first visual line lands after the marker, not before it. */
  function rangeStartsOnFirstLine(textEl){
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return true;
    const r = sel.getRangeAt(0);
    if (r.collapsed){
      const info = caretVisualLineInfo(textEl);
      return !info || info.atFirst;
    }
    let rects = [];
    try {
      const all = document.createRange();
      all.selectNodeContents(textEl);
      rects = Array.from(all.getClientRects()).filter(x => x.width > 0 || x.height > 0);
    } catch (e){ return true; }
    if (!rects.length) return true;
    let top = Infinity;
    for (const x of rects){ if (x.top < top) top = x.top; }
    let rr = null;
    try { rr = r.getBoundingClientRect(); } catch (e){ rr = null; }
    if (!rr) return true;
    const tol = Math.min(6, Math.max(2, (rr.height || 18) * 0.45));
    return rr.top <= top + tol;
  }

  function extendSelectionToVisibleOffset(textEl, offset){
    const pt = domPointAtVisibleOffset(textEl, Math.max(0, Math.min(offset, visibleLength(textEl))));
    const sel = window.getSelection();
    if (!pt || !sel) return;
    try {
      if (sel.rangeCount && !sel.isCollapsed){
        sel.setBaseAndExtent(sel.anchorNode, sel.anchorOffset, pt.node, pt.offset);
      } else if (sel.rangeCount){
        sel.setBaseAndExtent(sel.focusNode, sel.focusOffset, pt.node, pt.offset);
      } else {
        sel.setBaseAndExtent(pt.node, pt.offset, pt.node, pt.offset);
      }
    } catch (e){/* Ignore DOM boundary mismatches. */}
  }

  function changeTextBlockIndent(b, textEl, dir){
    if (!b || (b.type !== 'list' && b.type !== 'task')) return false;
    const cur = b.indent || 0;
    const next = Math.max(0, Math.min(LIST_INDENT_MAX, cur + dir * LIST_INDENT_STEP));
    if (next === cur) return true;
    const off = caretVisibleOffsetIn(textEl);
    flushPendingType();
    tx.updateBlock(doc, b.id, { indent: next });
    state.activeId = b.id;
    lastContextBlockId = b.id;
    rerenderActive(b, typeof off === 'number' ? off : null);
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
    return true;
  }

  function moveActiveBlock(b, textEl, dir){
    const idx = tx.blockIndex(doc, b.id);
    const dest = idx + dir;
    if (idx < 0 || dest < 0 || dest >= doc.blocks.length) return false;
    flushPendingType();
    const off = textEl ? caretVisibleOffsetIn(textEl) : null;
    tx.moveBlock(doc, idx, dest);
    state.activeId = b.id;
    lastContextBlockId = b.id;
    renderAll();
    activateBlock(b.id, typeof off === 'number' ? off : null);
    pushHistoryNow('structure');
    emit('user');
    refreshOutline();
    return true;
  }

  /** Tab / Shift+Tab inside the fenced code textarea (multi-line selections indent line-wise). */
  function indentCodeSelection(ta, outdent){
    const val = ta.value;
    const s = ta.selectionStart == null ? val.length : ta.selectionStart;
    const en = ta.selectionEnd == null ? s : ta.selectionEnd;
    const selected = val.slice(s, en);
    if (!outdent && !selected.includes('\n')){
      ta.value = val.slice(0, s) + '  ' + val.slice(en);
      ta.selectionStart = ta.selectionEnd = s + 2;
      return true;
    }
    const lineStart = val.lastIndexOf('\n', s - 1) + 1;
    let lineEnd = val.indexOf('\n', en);
    if (lineEnd < 0) lineEnd = val.length;
    if (en > s && val[en - 1] === '\n') lineEnd = en - 1;
    const lines = val.slice(lineStart, lineEnd).split('\n');
    const relS = s - lineStart;
    const relE = en - lineStart;
    let offset = 0, deltaStart = 0, deltaEnd = 0;
    const out = [];
    for (const line of lines){
      let added = 0, removed = 0, next = line;
      if (outdent){
        const m = /^(?:\t| {1,2})/.exec(line);
        if (m){ removed = m[0].length; next = line.slice(removed); }
      } else {
        next = '  ' + line;
        added = 2;
      }
      if (offset <= relS) deltaStart += added - removed;
      if (offset < relE) deltaEnd += added - removed;
      out.push(next);
      offset += line.length + 1;
    }
    if (relS === relE) deltaEnd = deltaStart;
    ta.value = val.slice(0, lineStart) + out.join('\n') + val.slice(lineEnd);
    const ns = Math.max(lineStart, Math.min(ta.value.length, s + deltaStart));
    const ne = Math.max(ns, Math.min(ta.value.length, en + deltaEnd));
    ta.selectionStart = ns;
    ta.selectionEnd = ne;
    return true;
  }

  function onBodyKeyDown(e){
    if (state.destroyed) return;
    const t = e.target;
    if (handleSelectAllShortcut(e)) return;
    // Inline atom inputs handle their own keys; do not trigger global undo or block shortcuts.
    if (t.classList && (t.classList.contains('imath-ta') || t.classList.contains('icode-ta'))) return;
    // Global undo/redo while focus is inside a block.
    if ((e.ctrlKey || e.metaKey) && !e.altKey){
      const lower = (e.key || '').toLowerCase();
      if (lower === 'z'){ e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (lower === 'y'){ e.preventDefault(); redo(); return; }
    }
    if (e.isComposing || e.keyCode === 229) return;
    // Programmatic cross-block/select-all selection: edit, copy, and navigation keys act on the block range.
    if (keyboardSel){
      if (handleProgramSelectionKeyDown(e)) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
          e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Alt' && e.key !== 'Meta' && e.key !== 'CapsLock'){
        keyboardSel = null;
      }
    }
    // Edge caret / whole-container selection is handled by its own keyboard state machine.
    if (state.edge && (t === edgeCaretEl || (edgeCaretEl && edgeCaretEl.contains(t)))){
      handleEdgeKeyDown(e);
      return;
    }

    // Slash menu keyboard navigation.
    if (state.slash && state.slash.menu && state.activeId === state.slash.blockId){
      const menu = state.slash.menu;
      if (e.key === 'ArrowDown'){ e.preventDefault(); menu.move(1); return; }
      if (e.key === 'ArrowUp'){ e.preventDefault(); menu.move(-1); return; }
      if (e.key === 'Enter' || e.key === 'Tab'){ e.preventDefault(); menu.pick(); return; }
      if (e.key === 'Escape'){ e.preventDefault(); closeSlash(); return; }
    }

    const blkEl = t.closest && t.closest('.blk');
    if (!blkEl) return;
    const b = tx.findBlock(doc, blkEl.dataset.id);
    if (!b) return;

    // Code block textarea.
    if (t.classList && t.classList.contains('blk-code-ta')){
      if (state.mode !== 'edit') return;
      // Shift+↑/↓ on the code block's first/last line with no inner selection moves focus to the adjacent block.
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey){
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        if (t.selectionStart === t.selectionEnd){
          const val = t.value;
          const pos = t.selectionStart == null ? val.length : t.selectionStart;
          const atFirstLine = dir < 0 && val.lastIndexOf('\n', pos - 1) === -1;
          const atLastLine = dir > 0 && val.indexOf('\n', pos) === -1;
          if (atFirstLine || atLastLine){
            e.preventDefault();
            const nb = neighborBlockAny(b.id, dir);
            if (nb){
              keyboardSel = { anchor: { kind: 'boundary', blockId: b.id, side: dir > 0 ? 'before' : 'after' }, focusBlockId: nb.id };
              applyKeyboardSelection();
            }
            return;
          }
        }
        return; // Within multi-line code, native textarea selection applies.
      }
      // ↑/↓ from the first/last code line moves to the adjacent block.
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && t.selectionStart === t.selectionEnd){
        const val = t.value;
        const pos = t.selectionStart == null ? val.length : t.selectionStart;
        const atFirstLine = e.key === 'ArrowUp' && val.lastIndexOf('\n', pos - 1) === -1;
        const atLastLine = e.key === 'ArrowDown' && val.indexOf('\n', pos) === -1;
        if ((atFirstLine || atLastLine) && neighborBlockAny(b.id, atFirstLine ? -1 : 1)){
          e.preventDefault();
          moveToAdjacentBlock(b.id, atFirstLine ? -1 : 1);
          return;
        }
      }
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey){
        e.preventDefault();
        indentCodeSelection(t, e.shiftKey);
        syncCode(b, t);
      }
      return;
    }

    if (!(t.classList && t.classList.contains('blk-text')) || state.activeId !== b.id || state.mode !== 'edit') return;
    lastContextBlockId = b.id;

    // Inline atom editing: if focus is still on the text block, return it to the atom input without block-level actions.
    const liveInline = t.querySelector && t.querySelector('.mnode.is-editing, .icode.is-editing');
    if (liveInline){
      const inp = liveInline.querySelector('.imath-ta, .icode-ta');
      if (inp) inp.focus();
      return;
    }

    // Ctrl/Cmd+Home/End jumps to the document edges; with Shift it selects toward that edge.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'Home' || e.key === 'End')){
      e.preventDefault();
      if (e.shiftKey){
        beginDocEdgeSelection(b, t, e.key === 'End');
      } else {
        keyboardSel = null;
        dragSel = null;
        moveToDocEdge(e.key === 'End');
      }
      return;
    }

    // Home on the first visual line of a marker-bearing block stops after the marker, not before it.
    if (e.key === 'Home' && !e.ctrlKey && !e.metaKey && !e.altKey && blockMarkerText(b) && rangeStartsOnFirstLine(t)){
      e.preventDefault();
      if (e.shiftKey){
        extendSelectionToVisibleOffset(t, 0);
      } else {
        keyboardSel = null;
        setCaretVisibleOffset(t, 0);
      }
      return;
    }

    // Tab / Shift+Tab: indent list items, or insert two spaces; never move focus out of the editor.
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey){
      e.preventDefault();
      if (b.type === 'list' || b.type === 'task'){
        changeTextBlockIndent(b, t, e.shiftKey ? -1 : 1);
        return;
      }
      if (!e.shiftKey){
        const sel = window.getSelection();
        const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
        const mkSpan0 = directMarkerSpan(t);
        const inMarker = !!(r && mkSpan0 && (mkSpan0.contains(r.startContainer) || mkSpan0.contains(r.endContainer)));
        if (!inMarker){
          try { document.execCommand('insertText', false, '  '); } catch (err){/* Ignore unsupported execCommand. */}
        }
      }
      return;
    }

    // Alt+↑/↓ moves the active block and keeps its caret.
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey && !e.ctrlKey && !e.metaKey){
      e.preventDefault();
      moveActiveBlock(b, t, e.key === 'ArrowUp' ? -1 : 1);
      return;
    }

    // Shift+←/→ at a text block edge extends the selection into the adjacent block.
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey){
      const sel = window.getSelection();
      const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
      if (r && r.collapsed && t.contains(r.startContainer)){
        const off = visibleOffsetAt(t, r.startContainer, r.startOffset);
        const dir = e.key === 'ArrowLeft' ? -1 : 1;
        const atEdge = dir < 0 ? off === 0 : off === visibleLength(t);
        if (atEdge){
          const nb = neighborBlockAny(b.id, dir);
          if (nb){
            e.preventDefault();
            keyboardSel = {
              anchor: { kind: 'text', blockId: b.id, offset: off },
              focusBlockId: nb.id,
            };
            applyKeyboardSelection();
          }
          return;
        }
      }
    }

    // Caret inside the block marker (## / - / >): let the browser edit the marker natively; only Enter splits the block.
    const mkSpan = directMarkerSpan(t);
    if (mkSpan){
      const sel = window.getSelection();
      const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
      const inMarker = r && (mkSpan.contains(r.startContainer) || mkSpan.contains(r.endContainer));
      if (inMarker){
        if (e.key === 'Enter' && !e.shiftKey){
          e.preventDefault();
          handleEnter(b, t, e.ctrlKey || e.metaKey);
          return;
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown'){
          // ↑/↓ inside the marker falls through to block navigation.
        } else {
          return;
        }
      }
    }

    // Shift+↑/↓: middle visual lines use native extension; first/last visual lines cross into adjacent blocks/containers.
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey){
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      const info = caretVisualLineInfo(t);
      if (info && (dir > 0 ? info.atLast : info.atFirst)){
        e.preventDefault();
        beginKeyboardVerticalFromText(b, t, dir);
      }
      return;
    }

    if (e.key === ' ' && b.type === 'paragraph'){
      const txt = serializeInlineDOM(t);
      const rule = matchInputRule(txt + ' ');
      if (rule){ e.preventDefault(); applyInputRule(b, rule); return; }
    }

    if (e.key === 'Enter' && !e.shiftKey){
      e.preventDefault();
      handleEnter(b, t, e.ctrlKey || e.metaKey);
      return;
    }

    // Arrow keys step over an inline math atom as one unit; at block edges they cross to the adjacent block.
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey){
      const hit = mnodeAtCaretBoundary(t, e.key === 'ArrowLeft' ? -1 : 1);
      if (hit){
        e.preventDefault();
        setCaretVisibleOffset(t, e.key === 'ArrowLeft' ? hit.start : hit.end);
        return;
      }
      const sel = window.getSelection();
      const r = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
      if (r && r.collapsed && t.contains(r.startContainer)){
        if (e.key === 'ArrowLeft' && isCaretAtStart(t) && neighborBlockAny(b.id, -1)){
          e.preventDefault();
          moveToAdjacentBlock(b.id, -1);
          return;
        }
        if (e.key === 'ArrowRight' && isCaretAtEnd(t) && neighborBlockAny(b.id, 1)){
          e.preventDefault();
          moveToAdjacentBlock(b.id, 1);
          return;
        }
      }
    }

    // Backspace / Delete next to a math atom removes the whole atom and records a separate undo step.
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.metaKey && !e.altKey){
      const hit = mnodeAtCaretBoundary(t, e.key === 'Backspace' ? -1 : 1);
      if (hit){
        e.preventDefault();
        deleteMnodeAtomically(b, t, hit);
        return;
      }
    }

    if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey && isCaretAtStart(t)){
      e.preventDefault();
      handleBackspace(b, t);
      return;
    }

    if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey && isCaretAtEnd(t)){
      e.preventDefault();
      handleDeleteForward(b, t);
      return;
    }

    if (e.key === 'ArrowUp' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey){
      const info = caretVisualLineInfo(t);
      if (info && info.atFirst){
        if (neighborBlockAny(b.id, -1)){ e.preventDefault(); moveToAdjacentBlock(b.id, -1); }
        return;
      }
      return;
    }
    if (e.key === 'ArrowDown' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey){
      const info = caretVisualLineInfo(t);
      if (info && info.atLast){
        if (neighborBlockAny(b.id, 1)){ e.preventDefault(); moveToAdjacentBlock(b.id, 1); }
        return;
      }
    }
  }

  function onBodyFocusOut(e){
    const t = e.target;
    if (!t || !t.classList) return;
    const blkEl = t.closest && t.closest('.blk');
    if (!blkEl) return;
    if (t.classList.contains('blk-code-ta')){
      setTimeout(() => {
        if (state.destroyed) return;
        if (!bodyEl.contains(document.activeElement)){
          emit('user');
          if (typeof opts.onBlur === 'function') opts.onBlur(getValue());
          pushHistoryNow('type');
        }
      }, 0);
      return;
    }
    if (t.classList.contains('blk-text')){
      setTimeout(() => {
        if (state.destroyed || !state.activeId) return;
        const activeEl = getBlockEl(state.activeId);
        const activeText = activeEl && activeEl.querySelector('.blk-text');
        if (activeText && (document.activeElement === activeText || activeText.contains(document.activeElement))) return;
        blurActive(false);
      }, 0);
    }
  }

  function onBodyChange(e){
    const t = e.target;
    if (!t || !t.matches || !t.matches('input[data-role="task-check"]')) return;
    const blkEl = t.closest('.blk');
    if (!blkEl) return;
    const b = tx.findBlock(doc, blkEl.dataset.id);
    if (!b || b.type !== 'task') return;
    if (state.mode !== 'edit'){ t.checked = !t.checked; return; }
    b.checked = !!t.checked;
    b.dirty = true;
    blkEl.classList.toggle('is-done', b.checked);
    emit('user');
    pushHistoryNow('structure');
    refreshOutline();
  }

  function onBodyClick(e){
    const a = e.target.closest && e.target.closest('a');
    if (a && a.closest('.blk.is-active')) e.preventDefault();
  }

  function programClipboardSpan(){
    if (!keyboardSel && !dragSel) return null;
    const span = selectionSpan();
    if (!span) return null;
    if (!keyboardSel && dragSel && span.start === span.end) return null;
    return span;
  }

  /** Copy/cut/paste events for body-focused cross-block selections target document.body, not bodyEl. */
  function clipboardEventInEditor(e){
    const ae = document.activeElement;
    if (ae && (ae === bodyEl || bodyEl.contains(ae))) return true;
    return !!(e.target && (e.target === bodyEl || bodyEl.contains(e.target)));
  }

  function writeClipboardEvent(e, text){
    if (e.clipboardData && typeof e.clipboardData.setData === 'function'){
      e.clipboardData.setData('text/plain', text);
    } else {
      copyText(text);
    }
  }

  function onBodyCopy(e){
    if (state.mode !== 'edit' || state.destroyed || !clipboardEventInEditor(e)) return;
    const span = programClipboardSpan();
    if (!span) return;
    const text = serializeSelectionMarkdown(span);
    writeClipboardEvent(e, text);
    e.preventDefault();
    e.stopPropagation();
  }

  function onBodyCut(e){
    if (state.mode !== 'edit' || state.destroyed || !clipboardEventInEditor(e)) return;
    const span = programClipboardSpan();
    if (!span) return;
    const text = serializeSelectionMarkdown(span);
    writeClipboardEvent(e, text);
    e.preventDefault();
    e.stopPropagation();
    deleteProgramSelection();
  }

  function onBodyPaste(e){
    if (state.mode !== 'edit' || state.destroyed || !clipboardEventInEditor(e)) return;
    const span = programClipboardSpan();
    if (!span) return;
    e.preventDefault();
    e.stopPropagation();
    const text = e.clipboardData && typeof e.clipboardData.getData === 'function'
      ? e.clipboardData.getData('text/plain')
      : '';
    if (text) pasteProgramSelection(text);
  }

  bodyEl.addEventListener('mousedown', onBodyMouseDown);
  bodyEl.addEventListener('input', onBodyInput);
  bodyEl.addEventListener('beforeinput', onBodyBeforeInput);
  document.addEventListener('copy', onBodyCopy);
  document.addEventListener('cut', onBodyCut);
  document.addEventListener('paste', onBodyPaste);
  bodyEl.addEventListener('compositionstart', onBodyCompositionStart);
  bodyEl.addEventListener('compositionend', onBodyCompositionEnd);
  bodyEl.addEventListener('keydown', onBodyKeyDown);
  bodyEl.addEventListener('focusout', onBodyFocusOut);
  bodyEl.addEventListener('change', onBodyChange);
  bodyEl.addEventListener('click', onBodyClick);
  bodyEl.addEventListener('contextmenu', onBodyContextMenu);
  scroll.addEventListener('mousedown', onScrollMouseDown);
  const onWinResize = () => { if (state.edge) positionEdgeCaret(); };
  window.addEventListener('resize', onWinResize);
  // Global undo/redo also works when focus is outside the body (handle button, body after undo, root blank);
  // only handle editor-internal or empty focus so host inputs keep their own Ctrl+Z.
  const onRootKeyDown = (e) => {
    if (state.destroyed || e.defaultPrevented) return;
    const target = e.target;
    if (target && target !== document.body && target !== document.documentElement && !root.contains(target)) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const lower = (e.key || '').toLowerCase();
    if (lower === 'z'){ e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    else if (lower === 'y'){ e.preventDefault(); redo(); }
  };
  document.addEventListener('keydown', onRootKeyDown);
  document.addEventListener('selectionchange', onSelectionChange);
  window.addEventListener('mousemove', onWindowMouseMove);
  window.addEventListener('mouseup', onWindowMouseUp);

  /* ---------------- Public operations ---------------- */

  function undo(){
    if (state.activeId) blurActive(true);
    const hadSel = !!(keyboardSel || dragSel);
    keyboardSel = null;
    dragSel = null;
    if (hadSel) clearSelectedEdit();
    setProgramBodyEditable(false);
    flushPendingType();
    closeSlash();
    const ok = history.undo();
    if (ok){ state.activeId = null; emit('undo'); refreshOutline(); notifyHistory(); }
    return ok;
  }

  function redo(){
    if (state.activeId) blurActive(true);
    const hadSel = !!(keyboardSel || dragSel);
    keyboardSel = null;
    dragSel = null;
    if (hadSel) clearSelectedEdit();
    setProgramBodyEditable(false);
    flushPendingType();
    closeSlash();
    const ok = history.redo();
    if (ok){ state.activeId = null; emit('redo'); refreshOutline(); notifyHistory(); }
    return ok;
  }

  function setMode(mode){
    const next = mode === 'read' ? 'read' : 'edit';
    if (next === state.mode) return state.mode;
    closeSlash();
    clearEdgeCaret();
    const hadSel = !!(keyboardSel || dragSel);
    keyboardSel = null;
    dragSel = null;
    if (hadSel) clearSelectedEdit();
    setProgramBodyEditable(false);
    if (next === 'read'){
      // Blur active cell/code/math editor first so it commits before switching to read-only.
      const ae = document.activeElement;
      if (ae && bodyEl.contains(ae) && ae.classList && (ae.classList.contains('tbl-cell') || ae.classList.contains('blk-code-lang') || ae.classList.contains('blk-math-ta') || ae.classList.contains('imath-ta') || ae.classList.contains('icode-ta'))) ae.blur();
    }
    if (state.mode === 'edit') blurActive(true);
    state.mode = next;
    root.classList.toggle('is-read', next === 'read');
    bodyEl.querySelectorAll('.blk-text').forEach(el => { el.contentEditable = 'false'; });
    bodyEl.querySelectorAll('.blk-code-ta').forEach(ta => { ta.readOnly = next !== 'edit'; });
    bodyEl.querySelectorAll('.blk-code-lang').forEach(inp => { inp.readOnly = next !== 'edit'; inp.tabIndex = next === 'edit' ? 0 : -1; });
    bodyEl.querySelectorAll('input[data-role="task-check"]').forEach(cb => { cb.disabled = next !== 'edit'; });
    if (typeof opts.onMode === 'function') opts.onMode(next);
    return next;
  }

  function setValue(md){
    closeSlash();
    if (state.histTimer){ clearTimeout(state.histTimer); state.histTimer = 0; }
    const hadSel = !!(keyboardSel || dragSel);
    keyboardSel = null;
    dragSel = null;
    if (hadSel) clearSelectedEdit();
    setProgramBodyEditable(false);
    state.activeId = null;
    const fresh = parseDoc(md == null ? '' : String(md));
    doc.blocks = fresh.blocks;
    doc.trailing = fresh.trailing;
    doc.meta = fresh.meta || {};
    renderAll();
    history.reset();
  }

  function focus(){
    if (state.mode !== 'edit') return false;
    const first = doc.blocks.find(b => TEXT_BLOCK_TYPES.has(b.type));
    if (first) return activateBlock(first.id, 0);
    if (!doc.blocks.length){
      const nb = mkBlock('paragraph', { md: '', inlines: [] });
      tx.insertBlock(doc, 0, nb);
      state.activeId = nb.id;
      renderAll();
      focusBlockEl(nb.id, 0);
      emit('user');
      scheduleHistory('type');
      return true;
    }
    return false;
  }

  function insertAtEnd(block){
    if (state.activeId) blurActive(true);
    tx.insertBlock(doc, doc.blocks.length, block);
    state.activeId = null;
    renderAll();
    pushHistoryNow('structure');
    emit('user');
    return block;
  }

  function command(name, payload){
    const p = payload || {};
    if (name === 'undo') return undo();
    if (name === 'redo') return redo();
    if (name === 'insertParagraph' || name === 'insertParagraphAtEnd'){
      const nb = insertAtEnd(mkBlock('paragraph', { md: p.md || '', inlines: parseInline(p.md || '') }));
      state.activeId = nb.id;
      const nw = replaceBlockDom(nb);
      const t = nw && nw.querySelector('.blk-text');
      if (t){
        t.contentEditable = 'true';
        t.focus();
        setCaretVisibleOffset(t, p.md ? visibleLength(t) : 0);
      }
      return nb;
    }
    if (name === 'insertTable' || name === 'insertTableAtEnd'){
      return insertAtEnd(mkBlock('table', createTable(p.cols || 3, p.rows == null ? 2 : p.rows, p.header)));
    }
    if (name === 'insertMathBlock' || name === 'insertMathBlockAtEnd'){
      const nb = insertAtEnd(mkBlock('math-block', { tex: p.tex || '', multiline: p.multiline !== false }));
      const blkEl = getBlockEl(nb.id);
      const card = blkEl && blkEl.querySelector('.blk-math');
      if (card && p.edit !== false) card.click();
      return nb;
    }
    if (name === 'insertCodeBlock' || name === 'insertCodeBlockAtEnd'){
      const nb = insertAtEnd(mkBlock('code', { lang: p.lang || '', code: p.code || '', inlines: [] }));
      const blkEl = getBlockEl(nb.id);
      const ta = blkEl && blkEl.querySelector('.blk-code-ta');
      if (ta && p.focus !== false) ta.focus();
      return nb;
    }
    if (name === 'insertExcalidraw' || name === 'insertExcalidrawAtEnd'){
      return insertAtEnd(mkBlock('excalidraw', {
        lang: 'excalidraw', rawBody: '', scene: p.scene || emptyScene(), sceneError: null,
      }));
    }
    if (name === 'insertHr' || name === 'insertHrAtEnd'){
      return insertAtEnd(mkBlock('hr', { md: '---' }));
    }
    return null;
  }

  const handle = {
    get root(){ return root; },
    get domToken(){ return domToken; },
    get mode(){ return state.mode; },
    value: getValue,
    getValue,
    setValue,
    setMode,
    bodyEl: () => bodyEl,
    scrollEl: () => scroll,
    scrollRatio(){
      const max = scroll.scrollHeight - scroll.clientHeight;
      return max > 0 ? Math.min(1, Math.max(0, scroll.scrollTop / max)) : 0;
    },
    setScrollRatio(r, smooth){
      const max = scroll.scrollHeight - scroll.clientHeight;
      window.requestAnimationFrame(() => {
        if (max > 0) scroll.scrollTo({ top: Math.max(0, Math.min(1, Number(r) || 0)) * max, behavior: smooth ? 'smooth' : 'auto' });
      });
    },
    focus,
    undo,
    redo,
    canUndo: () => history.canUndo(),
    canRedo: () => history.canRedo(),
    pushHistory: () => pushHistoryNow('structure'),
    command,
    destroy(){
      if (state.destroyed) return;
      state.destroyed = true;
      if (state.histTimer) clearTimeout(state.histTimer);
      closeSlash();
      bodyEl.removeEventListener('mousedown', onBodyMouseDown);
      bodyEl.removeEventListener('input', onBodyInput);
      bodyEl.removeEventListener('beforeinput', onBodyBeforeInput);
      document.removeEventListener('copy', onBodyCopy);
      document.removeEventListener('cut', onBodyCut);
      document.removeEventListener('paste', onBodyPaste);
      bodyEl.removeEventListener('compositionstart', onBodyCompositionStart);
      bodyEl.removeEventListener('compositionend', onBodyCompositionEnd);
      bodyEl.removeEventListener('keydown', onBodyKeyDown);
      bodyEl.removeEventListener('focusout', onBodyFocusOut);
      bodyEl.removeEventListener('change', onBodyChange);
      bodyEl.removeEventListener('click', onBodyClick);
      bodyEl.removeEventListener('contextmenu', onBodyContextMenu);
      scroll.removeEventListener('mousedown', onScrollMouseDown);
      window.removeEventListener('resize', onWinResize);
      document.removeEventListener('keydown', onRootKeyDown);
      document.removeEventListener('selectionchange', onSelectionChange);
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
      root.remove();
      if (typeof opts.onDestroy === 'function') opts.onDestroy();
    },
  };

  renderAll();
  history.reset();
  notifyHistory();
  if (typeof opts.onReady === 'function') opts.onReady(handle);
  return handle;
}