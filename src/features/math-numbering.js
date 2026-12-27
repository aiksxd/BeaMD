/* ======================================================
   BeaMD · features/math-numbering.js — 公式编号 / 标签 / 引用索引
   ------------------------------------------------------
   纯函数层，不碰 DOM：
   · 编号只存在 Markdown 的 \tag{...} 中（默认不编号、不占号）
   · \label{eq:x} 供正文 \eqref{eq:x} 解析，渲染前从 TeX 中剥离
   · 半自动：一键生成下一个数字编号 / 移除编号 / 重排全文编号
   ====================================================== */

/** Scan `\tag{...}` / `\tag*{...}` and `\label{...}` in TeX (skipping `\\` and escapes). */
export function parseMathMeta(tex){
  const s = tex == null ? '' : String(tex);
  const tags = [];
  const labels = [];
  let i = 0;
  while (i < s.length){
    if (s[i] !== '\\'){ i++; continue; }
    const tail = s.slice(i);
    const m = /^\\(tag|label)(\*)?\s*\{/.exec(tail);
    if (!m){
      // Skip `\\` (line break) and escaped characters so `\\tag` is not mistaken for a command.
      i += 2;
      continue;
    }
    const kind = m[1];
    const star = !!m[2];
    const braceStart = i + m[0].length - 1;
    let depth = 0, j = braceStart;
    for (; j < s.length; j++){
      if (s[j] === '\\'){ j++; continue; }
      if (s[j] === '{') depth++;
      else if (s[j] === '}'){
        depth--;
        if (depth === 0) break;
      }
    }
    if (depth !== 0 || j >= s.length){ i += 2; continue; }
    const raw = s.slice(i, j + 1);
    const inner = s.slice(braceStart + 1, j);
    if (kind === 'tag') tags.push({ value: inner, raw, start: i, end: j + 1, star });
    else labels.push({ name: inner.trim(), raw, start: i, end: j + 1 });
    i = j + 1;
  }
  return { tags, labels };
}

/** `\tag{1}` → 1; non-numeric tags (`*`, `A`, `2.1`) return null. */
export function numericTagValue(value){
  const t = String(value == null ? '' : value).trim();
  return /^\d+$/.test(t) ? Number(t) : null;
}

function removeRanges(s, ranges){
  let out = s;
  for (let k = ranges.length - 1; k >= 0; k--){
    const before = out.slice(0, ranges[k].start);
    let after = out.slice(ranges[k].end);
    if (/[ \t]$/.test(before) && /^[ \t]/.test(after)) after = after.replace(/^[ \t]+/, '');
    out = before + after;
  }
  return out.replace(/^[ \t]+|[ \t]+$/g, '');
}

/** Strip `\label{...}` for KaTeX rendering (KaTeX does not support `\label`). */
export function stripMathMeta(tex){
  const s = tex == null ? '' : String(tex);
  const labels = parseMathMeta(s).labels;
  if (!labels.length) return s;
  return removeRanges(s, labels);
}

/** Next numeric tag across the document: max numeric tag + 1. */
export function nextFormulaNumber(blocks){
  let max = 0;
  for (const b of blocks || []){
    if (!b || b.type !== 'math-block') continue;
    for (const tag of parseMathMeta(b.tex).tags){
      const n = numericTagValue(tag.value);
      if (n != null && n > max) max = n;
    }
  }
  return max + 1;
}

/** Append a numeric tag, removing conflicting `\notag` / `\nonumber`. */
export function addFormulaTag(tex, n){
  let t = String(tex == null ? '' : tex).replace(/[ \t]*\\(?:notag|nonumber)\b/g, '').replace(/\s+$/, '');
  const tag = '\\tag{' + n + '}';
  return t ? t + ' ' + tag : tag;
}

/** Append `\label{name}` to TeX. */
export function addFormulaLabel(tex, name){
  const t = String(tex == null ? '' : tex).replace(/\s+$/, '');
  const label = '\\label{' + String(name || '').trim() + '}';
  return t ? t + ' ' + label : label;
}

/** Remove all `\tag{...}` / `\tag*{...}` from TeX. */
export function removeFormulaTags(tex){
  const s = tex == null ? '' : String(tex);
  const tags = parseMathMeta(s).tags;
  if (!tags.length) return s;
  return removeRanges(s, tags);
}

/** Non-numeric tags are ignored by numeric renumbering; only numeric tags participate. */
export function isNumericTag(tag){ return numericTagValue(tag && tag.value) != null; }

/**
 * Plan "renumber all": assign numeric `\tag`s to 1..n in block order;
 * manual non-numeric tags (`\tag{*}`, `\tag{A}`, etc.) stay unchanged and consume no number.
 * Returns [{ blockId, oldTex, tex }] without mutating the model.
 */
export function planRenumberTags(blocks){
  const updates = [];
  let next = 1;
  for (const b of blocks || []){
    if (!b || b.type !== 'math-block') continue;
    const tags = parseMathMeta(b.tex).tags.filter(isNumericTag);
    if (!tags.length) continue;
    let out = b.tex == null ? '' : String(b.tex);
    for (let k = tags.length - 1; k >= 0; k--){
      out = out.slice(0, tags[k].start) + '\\tag{' + next + '}' + out.slice(tags[k].end);
    }
    if (out !== b.tex) updates.push({ blockId: b.id, oldTex: b.tex, tex: out });
    next++;
  }
  return updates;
}

/** Build the equation tag/label index for inline `\eqref` resolution and the context menu. */
export function buildMathIndex(blocks){
  const labels = new Map();
  const duplicates = new Set();
  const byBlock = new Map();
  let order = 0;
  for (const b of blocks || []){
    if (!b || b.type !== 'math-block') continue;
    order++;
    const meta = parseMathMeta(b.tex);
    const firstTag = meta.tags[0] || null;
    const number = firstTag ? String(firstTag.value).trim() : null;
    const info = {
      blockId: b.id,
      order,
      number,
      numeric: firstTag ? numericTagValue(firstTag.value) : null,
      tagCount: meta.tags.length,
      labels: meta.labels.map(l => l.name).filter(Boolean),
    };
    byBlock.set(b.id, info);
    for (const lab of meta.labels){
      if (!lab.name) continue;
      if (labels.has(lab.name)){ duplicates.add(lab.name); continue; }
      labels.set(lab.name, { ...info, label: lab.name });
    }
  }
  return { labels, duplicates, byBlock };
}

/** Resolve the state of a single `\eqref{label}` reference. */
export function resolveEqref(index, label){
  const key = String(label == null ? '' : label).trim();
  const hit = index && index.labels && index.labels.get(key);
  if (!hit) return { state: 'missing', label: key };
  if (hit.number == null || hit.number === '') return { state: 'unnumbered', label: key, blockId: hit.blockId, order: hit.order };
  return { state: 'ok', label: key, number: hit.number, blockId: hit.blockId, order: hit.order };
}

/** Generate a unique automatic label name (`eq:1`, `eq:2`, …). */
export function nextLabelName(blocks){
  const idx = buildMathIndex(blocks);
  let n = 1;
  while (idx.labels.has('eq:' + n)) n++;
  return 'eq:' + n;
}