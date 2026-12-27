/**
 * Markdown serializer for documents and blocks.
 * Clean blocks reuse `source.raw`; dirty blocks rebuild canonically.
 * Leading blank lines live on the following block so parse → serialize stays lossless.
 */

import { serializeInline, maxBacktickRun } from './inline-parser.js';
import { tableToMd } from './table-text.js';

/** Markdown body of a text block, excluding block prefixes. */
export function blockMd(b){
  if (b.md != null) return String(b.md);
  return serializeInline(b.inlines || []);
}

function serializeCode(b){
  const code = b.code == null ? '' : String(b.code);
  const fence = '`'.repeat(Math.max(3, maxBacktickRun(code) + 1));
  return fence + (b.lang || '') + '\n' + code + '\n' + fence;
}

function serializeExcalidraw(b){
  if (b.scene && typeof b.scene === 'object'){
    return '```excalidraw\n' + JSON.stringify(b.scene) + '\n```';
  }
  return '```excalidraw\n' + (b.rawBody || '') + '\n```';
}

/** Serialize block content without its trailing newline or leading blanks. */
export function serializeBlockContent(b){
  switch (b.type){
    case 'paragraph':
      return blockMd(b);
    case 'heading': {
      const md = blockMd(b);
      const level = Math.max(1, Math.min(6, b.level || 1));
      return '#'.repeat(level) + (md ? ' ' + md : '');
    }
    case 'list':
      return ' '.repeat(b.indent || 0) + (b.marker || '-') + ' ' + blockMd(b);
    case 'task': {
      const md = blockMd(b);
      return ' '.repeat(b.indent || 0) + (b.marker || '-') + ' [' + (b.checked ? 'x' : ' ') + ']' + (md ? ' ' + md : '');
    }
    case 'quote': {
      const lines = blockMd(b).split('\n');
      const depth = Math.max(1, Number(b.depth) || 1);
      const prefix = Array.from({ length: depth }, () => '>').join(' ');
      return lines.map(l => (l ? prefix + ' ' + l : prefix)).join('\n');
    }
    case 'hr':
      return '---';
    case 'code':
      return serializeCode(b);
    case 'math-block':
      if (b.multiline) return '$$\n' + (b.tex || '') + '\n$$';
      return '$$' + (b.tex || '') + '$$';
    case 'table':
      return tableToMd(b.header || [], b.align || [], b.rows || []);
    case 'excalidraw':
      return serializeExcalidraw(b);
    case 'html-raw':
      return b.md != null ? String(b.md) : (b.source && b.source.raw ? b.source.raw : '');
    default:
      return b.md != null ? String(b.md) : '';
  }
}

/** Serialize one block, preserving its original trailing-newline convention. */
export function serializeBlock(b){
  if (!b.dirty && b.source && typeof b.source.raw === 'string' && b.source.raw !== ''){
    return b.source.raw;
  }
  const text = serializeBlockContent(b);
  const src = b.source;
  const wantNl = src && src.raw ? /[\r\n]$/.test(src.raw) : true;
  return wantNl ? text + '\n' : text;
}

/** Serialize the full document to Markdown. */
export function serializeDoc(doc){
  const blocks = (doc && doc.blocks) || [];
  const parts = [];
  for (let i = 0; i < blocks.length; i++){
    const b = blocks[i];
    if (b.source && typeof b.source.leading === 'string') parts.push(b.source.leading);
    else if (i > 0) parts.push('\n');
    parts.push(serializeBlock(b));
  }
  if (doc && doc.trailing) parts.push(doc.trailing);
  return parts.join('');
}