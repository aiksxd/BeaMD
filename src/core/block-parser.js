/**
 * Block-level Markdown parser with source slicing.
 * Each block keeps its raw source (including the trailing newline) and leading blanks.
 * Unknown constructs stay intact as raw HTML/paragraph blocks.
 */

import { mkBlock } from './model.js';
import { parseInline } from './inline-parser.js';
import { splitTableRow, isTableSep, alignFromSep, parseTableFromLines } from './table-text.js';

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CLOSE_FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
const HR_RE = /^ {0,3}((\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
const QUOTE_RE = /^ {0,3}> ?(.*)$/;

/** Parse a quote line into nesting depth and content (`> > x` and `>> x` supported). */
function parseQuoteLine(text){
  let i = 0;
  while (i < text.length && i < 3 && text[i] === ' ') i++;
  let depth = 0;
  while (i < text.length && text[i] === '>'){
    depth++;
    i++;
    if (text[i] === ' ' || text[i] === '\t') i++;
    // Allow 0–3 spaces between quote markers (`>  > x`).
    let j = i, sp = 0;
    while (j < text.length && text[j] === ' ' && sp < 3){ j++; sp++; }
    if (text[j] === '>'){ i = j; continue; }
    break;
  }
  if (!depth) return null;
  return { depth, content: text.slice(i) };
}
const LIST_RE = /^(\s*)([-*+]|\d+[.)])[ \t]+(.*)$/;
const TASK_RE = /^\[([ xX])\](?:[ \t]+(.*))?$/;
const MATH_SINGLE_RE = /^ {0,3}\$\$(.+?)\$\$[ \t]*$/;
const MATH_OPEN_RE = /^ {0,3}\$\$[ \t]*$/;
const MATH_CLOSE_RE = /^[ \t]*\$\$[ \t]*$/;
const HTML_BLOCK_RE = /^ {0,3}<(?:!--|\/?[A-Za-z][A-Za-z0-9-]*)(?:[\s>]|$)/;

function splitLines(src){
  const lines = [];
  const len = src.length;
  let start = 0;
  while (start < len){
    let nl = src.indexOf('\n', start);
    if (nl < 0) nl = len;
    const end = nl < len ? nl + 1 : len;
    const raw = src.slice(start, end);
    const textEnd = nl < len && nl > start && src.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
    lines.push({ text: src.slice(start, textEnd), raw, start, end });
    start = end;
  }
  return lines;
}

function isBlank(text){ return /^[ \t]*$/.test(text); }

/** Parse a table header separator, or return null when no table starts here. */
function parseTableStart(lines, i){
  if (i + 1 >= lines.length) return null;
  const head = lines[i].text;
  if (head.indexOf('|') < 0) return null;
  const sep = lines[i + 1].text;
  if (!isTableSep(sep)) return null;
  const header = splitTableRow(head);
  if (!header.length) return null;
  const align = alignFromSep(sep);
  return align.length === header.length ? { header, align } : null;
}

function mathSingleAt(text){
  const m = MATH_SINGLE_RE.exec(text);
  if (!m || !m[1].trim()) return null;
  return m[1].trim();
}

/** Whether a line starts a new block (terminates paragraph accumulation). */
function startsBlockAt(lines, i){
  const text = lines[i].text;
  if (isBlank(text)) return true;
  if (FENCE_RE.test(text)) return true;
  if (MATH_OPEN_RE.test(text) || mathSingleAt(text) != null) return true;
  if (HEADING_RE.test(text) || HR_RE.test(text) || QUOTE_RE.test(text) || LIST_RE.test(text)) return true;
  if (HTML_BLOCK_RE.test(text)) return true;
  if (parseTableStart(lines, i)) return true;
  return false;
}

function finishBlock(type, fields, lines, startLine, endLine, leading, src){
  const start = lines[startLine].start;
  const end = lines[endLine].end;
  return mkBlock(type, fields, { start, end, raw: src.slice(start, end), leading });
}

/** Parse a full Markdown document into a Document. */
export function parseDoc(src){
  const source = src == null ? '' : String(src);
  const lines = splitLines(source);
  const blocks = [];
  let trailing = '';
  let i = 0;
  const L = lines.length;

  while (i < L){
    let leading = '';
    while (i < L && isBlank(lines[i].text)){ leading += lines[i].raw; i++; }
    if (i >= L){ trailing = leading; break; }

    const first = lines[i].text;

    // 1) Fenced code / Excalidraw
    let fm = FENCE_RE.exec(first);
    if (fm){
      const fch = fm[1][0], flen = fm[1].length;
      const info = fm[2].trim();
      let j = i + 1, close = -1;
      while (j < L){
        const cm = CLOSE_FENCE_RE.exec(lines[j].text);
        if (cm && cm[1][0] === fch && cm[1].length >= flen){ close = j; break; }
        j++;
      }
      const endLine = close >= 0 ? close : L - 1;
      const bodyLines = [];
      const bodyEnd = close >= 0 ? close : L;
      for (let k = i + 1; k < bodyEnd; k++) bodyLines.push(lines[k].text);
      const body = bodyLines.join('\n');
      const lang = info ? info.split(/\s+/)[0] : '';
      let block;
      if (lang.toLowerCase() === 'excalidraw'){
        let scene = null, sceneError = null;
        if (body.trim()){
          try {
            const parsed = JSON.parse(body.trim());
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) scene = parsed;
            else sceneError = '场景 JSON 不是对象';
          } catch (e){ sceneError = e && e.message ? e.message : '场景 JSON 解析失败'; }
        }
        block = finishBlock('excalidraw', { lang: 'excalidraw', rawBody: body, scene, sceneError }, lines, i, endLine, leading, source);
      } else {
        block = finishBlock('code', { lang, code: body, inlines: parseInline(body) }, lines, i, endLine, leading, source);
      }
      blocks.push(block); i = endLine + 1; continue;
    }

    // 2) Block math: single-line $$…$$ or a $$ fenced body
    const singleTex = mathSingleAt(first);
    if (singleTex != null){
      blocks.push(finishBlock('math-block', { tex: singleTex, multiline: false }, lines, i, i, leading, source));
      i++; continue;
    }
    if (MATH_OPEN_RE.test(first)){
      let j = i + 1, close = -1;
      while (j < L){ if (MATH_CLOSE_RE.test(lines[j].text)){ close = j; break; } j++; }
      if (close >= 0){
        const texLines = [];
        for (let k = i + 1; k < close; k++) texLines.push(lines[k].text);
        const tex = texLines.join('\n').replace(/^\s*\n|\n\s*$/g, '').trim();
        blocks.push(finishBlock('math-block', { tex, multiline: true }, lines, i, close, leading, source));
        i = close + 1; continue;
      }
    }

    // 3) Heading
    const hm = HEADING_RE.exec(first);
    if (hm){
      const md = (hm[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim();
      blocks.push(finishBlock('heading', { level: hm[1].length, md, inlines: parseInline(md) }, lines, i, i, leading, source));
      i++; continue;
    }

    // 4) Horizontal rule
    if (HR_RE.test(first)){
      blocks.push(finishBlock('hr', { md: first.trim() }, lines, i, i, leading, source));
      i++; continue;
    }

    // 5) GFM table
    const tableStart = parseTableStart(lines, i);
    if (tableStart){
      const tableTexts = [lines[i].text, lines[i + 1].text];
      let j = i + 2;
      while (j < L && !isBlank(lines[j].text) && lines[j].text.indexOf('|') >= 0 && !FENCE_RE.test(lines[j].text) && !HEADING_RE.test(lines[j].text)){
        tableTexts.push(lines[j].text); j++;
      }
      const table = parseTableFromLines(tableTexts);
      if (table){
        blocks.push(finishBlock('table', table, lines, i, j - 1, leading, source));
        i = j; continue;
      }
    }

    // 6) Quotes: group consecutive lines of equal depth so nested levels can alternate styles.
    if (parseQuoteLine(first)){
      let j = i;
      let firstGroup = true;
      while (j < L){
        const head = parseQuoteLine(lines[j].text);
        if (!head) break;
        const depth = head.depth;
        const mdLines = [];
        let e = j;
        while (e < L){
          const q = parseQuoteLine(lines[e].text);
          if (!q || q.depth !== depth) break;
          mdLines.push(q.content);
          e++;
        }
        const md = mdLines.join('\n');
        blocks.push(finishBlock('quote', { depth, md, inlines: parseInline(md) }, lines, j, e - 1, firstGroup ? leading : '', source));
        firstGroup = false;
        j = e;
      }
      i = j; continue;
    }

    // 7) List / task items: one block per item; indentation is kept for serialization.
    const lm = LIST_RE.exec(first);
    if (lm){
      const marker = lm[2], content = lm[3], indent = lm[1].length;
      const tm = TASK_RE.exec(content);
      if (tm){
        const checked = tm[1].toLowerCase() === 'x';
        const md = tm[2] != null ? tm[2] : '';
        blocks.push(finishBlock('task', { marker, indent, checked, md, inlines: parseInline(md) }, lines, i, i, leading, source));
      } else {
        const ordered = /^\d/.test(marker);
        blocks.push(finishBlock('list', { marker, ordered, indent, md: content, inlines: parseInline(content) }, lines, i, i, leading, source));
      }
      i++; continue;
    }

    // 8) Raw HTML: preserve verbatim until a blank line.
    if (HTML_BLOCK_RE.test(first)){
      let j = i;
      while (j < L && !isBlank(lines[j].text)) j++;
      const rawLines = [];
      for (let k = i; k < j; k++) rawLines.push(lines[k].text);
      blocks.push(finishBlock('html-raw', { md: rawLines.join('\n') }, lines, i, j - 1, leading, source));
      i = j; continue;
    }

    // 9) Paragraph: accumulate until a blank line or another block start.
    let j = i + 1;
    while (j < L && !startsBlockAt(lines, j)) j++;
    const mdLines = [];
    for (let k = i; k < j; k++) mdLines.push(lines[k].text);
    const md = mdLines.join('\n');
    blocks.push(finishBlock('paragraph', { md, inlines: parseInline(md) }, lines, i, j - 1, leading, source));
    i = j;
  }

  return { blocks, trailing, meta: {} };
}

/** Refresh derived inline fields after editing a single block. */
export function reparseBlock(block){
  const md = block.md == null ? '' : String(block.md);
  if (block.type === 'paragraph' || block.type === 'quote' || block.type === 'list' || block.type === 'task' || block.type === 'heading'){
    block.inlines = parseInline(md);
  }
  return block;
}