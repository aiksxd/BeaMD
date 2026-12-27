/**
 * Source ↔ KaTeX preview caret mapping.
 * Inserts an invisible marker at safe TeX boundaries; marker geometry gives the
 * preview position of a source offset and powers click-to-source mapping.
 */

import { parseMathMeta } from './math-numbering.js';

export const CARET_MARKER_CLASS = 'mde-math-caret';
export const CARET_MARKER_TEX = '\\htmlClass{' + CARET_MARKER_CLASS + '}{\\vphantom{|}}';

// Commands that consume the following token/group, so a marker directly after them is unsafe.
const ARG_COMMANDS = new Set([
  'frac', 'dfrac', 'tfrac', 'cfrac', 'binom', 'dbinom', 'tbinom',
  'sqrt', 'text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'textnormal',
  'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathtt', 'mathcal', 'mathbb', 'mathfrak', 'mathnormal', 'operatorname',
  'overline', 'underline', 'bar', 'hat', 'widehat', 'tilde', 'widetilde', 'vec', 'dot', 'ddot', 'dddot',
  'acute', 'grave', 'breve', 'check', 'overbrace', 'underbrace', 'boxed', 'cancel', 'bcancel', 'xcancel', 'sout',
  'overset', 'underset', 'stackrel', 'substack',
  'color', 'textcolor', 'htmlClass', 'htmlStyle', 'htmlData', 'htmlId',
  'phantom', 'vphantom', 'hphantom',
  'left', 'right', 'middle', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr',
  'begin', 'end', 'pmod', 'bmod', 'xrightarrow', 'xleftarrow',
  'tag', 'label',
]);

/** Strip `\label{...}` and map original offsets to cleaned offsets. */
export function cleanMathWithMap(tex){
  const src = tex == null ? '' : String(tex);
  const labels = parseMathMeta(src).labels.slice().sort((a, b) => a.start - b.start);
  const map = new Array(src.length + 1);
  let clean = '';
  let oi = 0;
  for (const r of labels){
    if (r.start < oi) continue;
    for (let i = oi; i < r.start; i++){ map[i] = clean.length; clean += src[i]; }
    for (let i = r.start; i < r.end; i++) map[i] = clean.length;
    oi = r.end;
  }
  for (let i = oi; i < src.length; i++){ map[i] = clean.length; clean += src[i]; }
  map[src.length] = clean.length;
  return { clean, map };
}

/** Map a cleaned offset back to the nearest original source offset. */
export function sourceOffsetForClean(map, cleanOffset){
  let best = 0;
  for (let i = 0; i < map.length; i++){
    if (map[i] === cleanOffset) best = i;
    else if (map[i] > cleanOffset) break;
  }
  return best;
}

function isSpace(ch){
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v';
}

function isLetterCode(code){
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function tokenize(s){
  const out = [];
  let i = 0;
  while (i < s.length){
    const ch = s[i];
    if (isSpace(ch)){
      let j = i + 1;
      while (j < s.length && isSpace(s[j])) j++;
      out.push({ type: 'space', start: i, end: j, text: s.slice(i, j) });
      i = j;
    } else if (ch === '\\'){
      let j = i + 1;
      if (j < s.length && isLetterCode(s.charCodeAt(j))){
        while (j < s.length && isLetterCode(s.charCodeAt(j))) j++;
      } else if (j < s.length){
        j++;
      }
      out.push({ type: 'cmd', start: i, end: j, text: s.slice(i, j) });
      i = j;
    } else if (ch === '{' || ch === '}' || ch === '[' || ch === ']' || ch === '^' || ch === '_'){
      out.push({ type: ch, start: i, end: i + 1, text: ch });
      i++;
    } else {
      out.push({ type: 'char', start: i, end: i + 1, text: ch });
      i++;
    }
  }
  return out;
}

function isSafeBoundary(prev, next){
  if (!prev && !next) return true;
  // Superscript/subscript markers bind to adjacent tokens.
  if (next && (next.type === '^' || next.type === '_')) return false;
  if (prev && (prev.type === '^' || prev.type === '_')) return false;
  if (prev && prev.type === 'cmd'){
    const name = prev.text.slice(1);
    if (ARG_COMMANDS.has(name)) return false;
    // Optional arguments such as \\[2pt] also capture adjacent tokens.
    if (next && next.type === '[') return false;
  }
  // Adjacent braced arguments of multi-argument commands (\frac{a}{b}).
  if (prev && prev.type === '}' && next && next.type === '{') return false;
  // Inside optional arguments such as \sqrt[3]{x}.
  if (prev && prev.type === '[' && next && next.type !== ']') return false;
  if (prev && prev.type !== '[' && next && next.type === ']') return false;
  return true;
}

/** All safe marker offsets in ascending order (linear scan over tokens). */
function safeBoundaryList(clean, limit){
  const tokens = tokenize(clean).filter(t => t.type !== 'space');
  const bounds = new Set([0, clean.length]);
  for (const t of tokens){
    bounds.add(t.start);
    bounds.add(t.end);
  }
  const sorted = Array.from(bounds).sort((a, b) => a - b);
  const list = [];
  let k = 0;
  let prev = null;
  for (const off of sorted){
    if (typeof limit === 'number' && off > limit) continue;
    while (k < tokens.length && tokens[k].end <= off){
      prev = tokens[k];
      k++;
    }
    const next = k < tokens.length && tokens[k].start >= off ? tokens[k] : null;
    if (isSafeBoundary(prev, next)) list.push(off);
  }
  return list;
}

/** Closest safe boundary to `offset`, never crossing `limit`. */
export function nearestSafeMathOffset(clean, offset, limit){
  const list = safeBoundaryList(clean, limit);
  let best = null;
  let bestD = Infinity;
  for (const off of list){
    const d = Math.abs(off - offset);
    if (d < bestD || (d === bestD && off > best)){
      best = off;
      bestD = d;
    }
  }
  if (best == null) return typeof limit === 'number' ? limit : clean.length;
  return best;
}

/**
 * Locate the first \tag{...} / \tag*{...} argument.
 * @returns {{cmdStart:number, argStart:number, argEnd:number}|null}
 */
export function findTagArg(clean){
  const s = clean == null ? '' : String(clean);
  const re = /\\tag\*?(?![a-zA-Z])/g;
  let m;
  while ((m = re.exec(s))){
    let i = m.index + m[0].length;
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] !== '{') continue;
    const argStart = i + 1;
    let depth = 1;
    let j = argStart;
    for (; j < s.length; j++){
      const ch = s[j];
      if (ch === '\\'){ j++; continue; }
      if (ch === '{') depth++;
      else if (ch === '}'){
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth === 0) return { cmdStart: m.index, argStart, argEnd: j };
  }
  return null;
}

/**
 * Build KaTeX source with a caret marker at the nearest safe boundary.
 * @returns {{ tex:string, at:number, clean:string, markerOffset:number }|null}
 */
export function buildCaretTex(tex, caretOffset){
  const src = tex == null ? '' : String(tex);
  const { clean, map } = cleanMathWithMap(src);
  const tag = findTagArg(clean);
  const raw = Number(caretOffset) || 0;
  let c = map[Math.max(0, Math.min(src.length, raw))];
  let at;
  if (tag){
    if (c >= tag.argStart){
      // Inside/after \tag{...}: place the marker in the tag argument so the number shows the caret.
      const inner = clean.slice(tag.argStart, tag.argEnd);
      const relC = Math.min(c, tag.argEnd) - tag.argStart;
      const relAt = nearestSafeMathOffset(inner, relC);
      at = tag.argStart + relAt;
    } else {
      // Before \tag: stay before the command start.
      at = nearestSafeMathOffset(clean, c, tag.cmdStart);
    }
  } else {
    at = nearestSafeMathOffset(clean, c);
  }
  return {
    tex: clean.slice(0, at) + CARET_MARKER_TEX + clean.slice(at),
    at,
    clean,
    markerOffset: at,
  };
}

/**
 * Candidate source offsets for preview → source click mapping.
 * @returns {{sourceOffset:number, markerAt:number}[]}
 */
export function mathCaretCandidates(tex){
  const src = tex == null ? '' : String(tex);
  const { clean, map } = cleanMathWithMap(src);
  const tag = findTagArg(clean);
  const out = [];
  const seen = new Set();
  const push = (cleanAt) => {
    const key = String(cleanAt) + ':' + (tag && cleanAt >= tag.argStart ? 'tag' : 'body');
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ markerAt: cleanAt, sourceOffset: sourceOffsetForClean(map, cleanAt) });
  };
  if (tag){
    for (const off of safeBoundaryList(clean, tag.cmdStart)) push(off);
    const inner = clean.slice(tag.argStart, tag.argEnd);
    for (const rel of safeBoundaryList(inner)) push(tag.argStart + rel);
  } else {
    for (const off of safeBoundaryList(clean)) push(off);
  }
  return out;
}

/**
 * Map a click inside a KaTeX preview to the nearest source caret offset.
 * Temporarily renders candidate marker positions and measures their geometry.
 */
export function mapPreviewClickToCaret(katex, previewEl, tex, clientX, clientY, displayMode){
  if (!katex || typeof katex.renderToString !== 'function' || !previewEl) return null;
  const candidates = mathCaretCandidates(tex);
  if (!candidates.length) return null;

  const savedHTML = previewEl.innerHTML;
  const savedLeft = previewEl.scrollLeft;
  const savedTop = previewEl.scrollTop;
  const seen = new Set();
  let best = null;

  for (const candidate of candidates){
    const built = buildCaretTex(tex, candidate.sourceOffset);
    if (!built || seen.has(built.tex)) continue;
    seen.add(built.tex);
    let html = '';
    try {
      html = katex.renderToString(built.tex, { displayMode: !!displayMode, throwOnError: true, strict: 'ignore', trust: true });
    } catch (e){
      continue;
    }
    previewEl.innerHTML = html;
    const marker = previewEl.querySelector('.' + CARET_MARKER_CLASS);
    if (!marker) continue;
    const rect = marker.getBoundingClientRect();
    const score = Math.abs(clientY - (rect.top + rect.height / 2)) * 5 + Math.abs(clientX - rect.right);
    if (!best || score < best.score) best = { score, offset: candidate.sourceOffset };
  }

  previewEl.innerHTML = savedHTML;
  previewEl.scrollLeft = savedLeft;
  previewEl.scrollTop = savedTop;
  return best ? best.offset : null;
}