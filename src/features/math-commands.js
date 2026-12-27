/* ======================================================
   BeaMD · features/math-commands.js — \ 命令补全逻辑（纯函数）
   ------------------------------------------------------
   数据源：math-symbols.js 的 MATH_COMMANDS（[触发键, 含 $1/$2 槽位的 TeX]）
   · commandTokenAt：定位光标前的 \命令片段
   · matchCommands：前缀匹配 → 精确/同大小写优先 → 名字短 → 词表顺序，取前 10
   · prepareCommand：剥掉槽位记号，给出插入文本 / 首槽光标 / 预览 TeX
   ====================================================== */

import { MATH_COMMANDS } from './math-symbols.js';

const SLOT_RE = /\$\d+/g;
const PREVIEW_FILL = ['x', 'y', 'z', 'w'];

/** If the caret follows a `\abc` token, return its start and typed prefix; otherwise null. */
export function commandTokenAt(text, caret){
  const s = String(text == null ? '' : text);
  const pos = Math.max(0, Math.min(caret == null ? s.length : caret, s.length));
  const before = s.slice(0, pos);
  const m = before.match(/(^|[^\\])\\([a-zA-Z]*)$/);
  if (!m) return null;
  return { start: pos - m[2].length - 1, prefix: m[2] };
}

/**
 * Filter commands by prefix.
 * Order: exact match > case-matching prefix > case-insensitive prefix; ties by shorter name then source order.
 */
export function matchCommands(prefix, limit = 10, commands = MATH_COMMANDS){
  const p = String(prefix == null ? '' : prefix);
  const q = p.toLowerCase();
  const ranked = [];
  commands.forEach(([key, raw], idx) => {
    const lk = key.toLowerCase();
    if (!lk.startsWith(q)) return;
    const exact = key === p ? 0 : key.startsWith(p) ? 1 : 2;
    ranked.push({ key, raw, exact, len: key.length, idx });
  });
  // Bare `\` lists common commands in source order; prefixes rank by match quality, then shorter name.
  ranked.sort((a, b) => p
    ? (a.exact - b.exact || a.len - b.len || a.idx - b.idx)
    : (a.idx - b.idx));
  return ranked.slice(0, Math.max(0, limit)).map((it) => {
    const prep = prepareCommand(it.raw);
    return { key: it.key, raw: it.raw, ...prep };
  });
}

/** Convert a lexicon TeX entry to insertable text: strip slot markers; append a space for non-template commands. */
export function prepareCommand(raw){
  const src = String(raw == null ? '' : raw);
  const hasSlots = /\$\d+/.test(src);
  const tex = src.replace(SLOT_RE, '');
  let insert = tex;
  if (!hasSlots && /\\[a-zA-Z]+$/.test(insert)) insert += ' ';
  const slot = hasSlots && tex.includes('{}') ? tex.indexOf('{}') + 1 : null;
  const previewTex = src.replace(/\$(\d+)/g, (m, d) => PREVIEW_FILL[(Number(d) - 1) % PREVIEW_FILL.length]);
  return { tex: insert, slot, previewTex };
}

export { MATH_COMMANDS };