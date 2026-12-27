/**
 * Core document model: blocks, inline nodes, and source slices.
 * Pure data, no DOM dependencies.
 *
 * `source` preserves round-trip fidelity:
 *   leading  blank lines before the block
 *   raw      block source text (excluding leading blank lines)
 *   start/end offsets into the original Markdown (-1 for new blocks)
 * Clean blocks serialize from `source.raw`; dirty blocks are rebuilt canonically.
 */

let idSeq = 0;

/** Generate a runtime-only block id (never serialized). */
export function nextId(prefix){
  idSeq += 1;
  return (prefix || 'b') + idSeq;
}

/** Reset the id sequence for deterministic tests. */
export function resetIds(){
  idSeq = 0;
}

/** Create a block; fields override defaults and may include a preset `id`. */
export function mkBlock(type, fields, source){
  const f = fields || {};
  const b = {
    id: f.id || nextId(),
    type,
    dirty: false,
    source: source || { start: -1, end: -1, raw: '', leading: '' },
  };
  for (const k of Object.keys(f)){
    if (k === 'id') continue;
    b[k] = f[k];
  }
  return b;
}

/** Deep-clone a document snapshot (pure JSON-compatible data). */
export function cloneDoc(doc){
  if (typeof structuredClone === 'function') return structuredClone(doc);
  return JSON.parse(JSON.stringify(doc));
}

/** Editable text block types. */
export const TEXT_BLOCK_TYPES = new Set(['paragraph', 'heading', 'list', 'task', 'quote']);