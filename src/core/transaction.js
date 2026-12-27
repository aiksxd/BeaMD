/**
 * Document transactions: the single write path for block mutations.
 * Each helper updates the model, marks the block dirty, and maintains separator slices.
 */

import { mkBlock, TEXT_BLOCK_TYPES } from './model.js';
import { parseInline } from './inline-parser.js';
import { cloneTable } from './table-ops.js';
import { parseDoc } from './block-parser.js';

export function findBlock(doc, id){
  return (doc.blocks || []).find(b => b.id === id) || null;
}

export function blockIndex(doc, id){
  return (doc.blocks || []).findIndex(b => b.id === id);
}

/** Whether a block's serialized content ends with a newline. */
function endsWithNewline(block){
  if (block.dirty) {
    if (block.source && block.source.raw) return /[\r\n]$/.test(block.source.raw);
    return true;
  }
  return !!(block.source && /[\r\n]$/.test(block.source.raw || ''));
}

function ensureSource(block){
  if (!block.source) block.source = { start: -1, end: -1, raw: '', leading: '' };
  if (typeof block.source.leading !== 'string') block.source.leading = '';
  return block;
}

/** Update a text block; patch may contain md, level, checked, marker, indent, etc. */
export function updateBlock(doc, id, patch){
  const b = findBlock(doc, id);
  if (!b) return null;
  Object.assign(b, patch);
  b.dirty = true;
  if (Object.prototype.hasOwnProperty.call(patch, 'md')) b.inlines = parseInline(b.md == null ? '' : b.md);
  return b;
}

/** Convert a text block between paragraph, heading, list, task, and quote. */
export function setBlockType(doc, id, type, extra){
  const b = findBlock(doc, id);
  if (!b || !TEXT_BLOCK_TYPES.has(b.type) || !TEXT_BLOCK_TYPES.has(type)) return null;
  const md = b.md != null ? b.md : '';
  ['level', 'checked', 'marker', 'ordered', 'indent'].forEach(k => { delete b[k]; });
  b.type = type;
  if (type === 'heading') b.level = (extra && extra.level) || 1;
  if (type === 'list'){ b.marker = '-'; b.ordered = false; b.indent = 0; }
  if (type === 'task'){ b.marker = '-'; b.indent = 0; b.checked = false; }
  if (extra) Object.assign(b, extra);
  b.md = md;
  b.inlines = parseInline(md);
  b.dirty = true;
  return b;
}

/** Insert a block at a clamped index and fill in its separator. */
export function insertBlock(doc, index, block){
  const blocks = doc.blocks || (doc.blocks = []);
  const i = Math.max(0, Math.min(blocks.length, index | 0));
  ensureSource(block);
  if (!blocks.length){
    block.source.leading = '';
    if (doc.trailing && !doc.trailing.trim()) doc.trailing = '';
  } else if (i === 0){
    const oldFirst = blocks[0];
    ensureSource(oldFirst);
    block.source.leading = oldFirst.source.leading || '';
    oldFirst.source.leading = '\n';
  } else {
    const prev = blocks[i - 1];
    block.source.leading = endsWithNewline(prev) ? '\n' : '\n\n';
  }
  block.dirty = true;
  blocks.splice(i, 0, block);
  return block;
}

/** Remove a block by index; transfer leading blanks when removing the first block. */
export function removeBlockAt(doc, index){
  const blocks = doc.blocks || [];
  if (index < 0 || index >= blocks.length) return null;
  const removed = blocks.splice(index, 1)[0];
  if (!blocks.length){ doc.trailing = ''; }
  else if (index === 0){
    const first = blocks[0];
    ensureSource(first);
    if (removed.source && typeof removed.source.leading === 'string') first.source.leading = removed.source.leading;
  }
  return removed;
}

export function removeBlock(doc, id){
  const i = blockIndex(doc, id);
  return i < 0 ? null : removeBlockAt(doc, i);
}

/** Move a block and normalize separators. */
export function moveBlock(doc, from, to){
  const blocks = doc.blocks || [];
  if (from < 0 || from >= blocks.length) return false;
  const dest = Math.max(0, Math.min(blocks.length - 1, to | 0));
  if (dest === from) return false;
  const [b] = blocks.splice(from, 1);
  blocks.splice(dest, 0, b);
  normalizeSeparators(doc);
  return true;
}

/** Normalize inter-block spacing to a single blank line. */
export function normalizeSeparators(doc){
  (doc.blocks || []).forEach((b, i) => {
    ensureSource(b);
    b.source.leading = i === 0 ? '' : '\n';
  });
}

/**
 * Split a text block at a Markdown character offset.
 * `opts.inheritStyle === false` forces the new block to be a plain paragraph;
 * by default the second block inherits heading/list/task/quote style.
 */
export function splitTextBlock(doc, id, offset, opts){
  const b = findBlock(doc, id);
  if (!b || !TEXT_BLOCK_TYPES.has(b.type)) return null;
  const inherit = !opts || opts.inheritStyle !== false;
  const md = b.md != null ? String(b.md) : '';
  const at = Math.max(0, Math.min(md.length, offset == null ? md.length : offset | 0));
  const left = md.slice(0, at), right = md.slice(at);
  b.md = left; b.inlines = parseInline(left); b.dirty = true;
  const nx = mkBlock('paragraph', { md: right, inlines: parseInline(right) });
  if (inherit){
    if (b.type === 'heading'){
      Object.assign(nx, { type: 'heading', level: Math.max(1, Math.min(6, b.level || 1)) });
    } else if (b.type === 'list'){
      Object.assign(nx, { type: 'list', marker: b.marker || '-', ordered: !!b.ordered, indent: b.indent || 0 });
    } else if (b.type === 'task'){
      Object.assign(nx, { type: 'task', marker: b.marker || '-', indent: b.indent || 0, checked: false });
    } else if (b.type === 'quote'){
      Object.assign(nx, { type: 'quote', depth: Math.max(1, b.depth || 1) });
    }
  }
  const idx = blockIndex(doc, id);
  insertBlock(doc, idx + 1, nx);
  return nx;
}

/** Merge a text block into its previous text block (Backspace at start). */
export function mergeWithPrevious(doc, id){
  const i = blockIndex(doc, id);
  if (i <= 0) return null;
  const cur = doc.blocks[i], prev = doc.blocks[i - 1];
  if (!cur || !prev) return null;
  if (!TEXT_BLOCK_TYPES.has(cur.type) || !TEXT_BLOCK_TYPES.has(prev.type)) return null;
  const merged = (prev.md != null ? prev.md : '') + (cur.md != null ? cur.md : '');
  prev.md = merged;
  prev.inlines = parseInline(merged);
  prev.dirty = true;
  doc.blocks.splice(i, 1);
  return prev;
}

/** Replace a table block's data using a pure updater function. */
export function updateTable(doc, id, updater){
  const b = findBlock(doc, id);
  if (!b || b.type !== 'table') return null;
  const cur = cloneTable({ header: b.header || [], align: b.align || [], rows: b.rows || [] });
  const next = typeof updater === 'function' ? updater(cur) : updater;
  if (!next) return b;
  b.header = next.header || [];
  b.align = next.align || [];
  b.rows = next.rows || [];
  b.dirty = true;
  return b;
}

/** Update a math block's TeX source. */
export function updateMathBlock(doc, id, tex, multiline){
  const b = findBlock(doc, id);
  if (!b || b.type !== 'math-block') return null;
  b.tex = tex == null ? '' : String(tex);
  if (typeof multiline === 'boolean') b.multiline = multiline;
  b.dirty = true;
  return b;
}

/** Write an Excalidraw scene into a block. */
export function updateExcalidrawScene(doc, id, scene, height){
  const b = findBlock(doc, id);
  if (!b || b.type !== 'excalidraw') return null;
  b.scene = scene;
  b.sceneError = null;
  if (height != null) b.height = height;
  b.dirty = true;
  return b;
}

/** Replace the whole document from Markdown while preserving source slices. */
export function replaceDocFromMarkdown(doc, md){
  const fresh = parseDoc(md);
  doc.blocks = fresh.blocks;
  doc.trailing = fresh.trailing;
  return doc;
}