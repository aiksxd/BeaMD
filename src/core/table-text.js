/**
 * Pure GFM table text helpers: row splitting, delimiter parsing, alignment,
 * canonical serialization, and TSV conversion. Cell values stay as Markdown source.
 */

/** Split one GFM row, preserving escaped pipes and trimming outer whitespace. */
export function splitTableRow(line){
  const t = String(line == null ? '' : line).trim();
  if (!t) return [];
  const cells = [];
  let cur = '';
  let i = 0;
  if (t[0] === '|') i = 1;
  for (; i < t.length; i++){
    const ch = t[i];
    if (ch === '\\' && i + 1 < t.length){
      cur += ch + t[i + 1];
      i++;
      continue;
    }
    if (ch === '|'){
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  let bs = 0;
  for (let k = t.length - 2; k >= 0 && t[k] === '\\'; k--) bs++;
  const endedWithPipe = t[t.length - 1] === '|' && bs % 2 === 0;
  if (!endedWithPipe || cur.trim() !== '') cells.push(cur.trim());
  return cells;
}

const SEP_CELL_RE = /^:?-+:?$/;

/** Whether a line is a GFM table delimiter row. */
export function isTableSep(line){
  const t = String(line == null ? '' : line).trim();
  if (!t || t.indexOf('-') < 0) return false;
  const cells = splitTableRow(t);
  return cells.length > 0 && cells.every(c => SEP_CELL_RE.test(c));
}

/** Convert a delimiter row into alignment names (left/center/right). */
export function alignFromSep(line){
  return splitTableRow(line).map(c => {
    const l = c.startsWith(':'), r = c.endsWith(':');
    if (l && r) return 'center';
    if (r) return 'right';
    return 'left';
  });
}

/** Normalize a cell: newlines become <br> and unescaped pipes become \|. */
export function escapeTableCell(cell){
  const s = String(cell == null ? '' : cell).replace(/\r?\n/g, '<br>');
  let out = '';
  for (let i = 0; i < s.length; i++){
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length){ out += ch + s[i + 1]; i++; continue; }
    if (ch === '|'){ out += '\\|'; continue; }
    out += ch;
  }
  return out;
}

function sepCell(align){
  if (align === 'center') return ':---:';
  if (align === 'right') return '---:';
  return ':---';
}

/** Serialize a table model as canonical GFM Markdown. */
export function tableToMd(header, align, rows){
  const h = header || [];
  const rs = rows || [];
  let cols = h.length;
  rs.forEach(r => { if (r && r.length > cols) cols = r.length; });
  if (cols < 1) cols = 1;
  const fill = (arr) => Array.from({ length: cols }, (_, i) => escapeTableCell(arr && arr[i] != null ? arr[i] : ''));
  const lines = [];
  lines.push('| ' + fill(h).join(' | ') + ' |');
  lines.push('| ' + Array.from({ length: cols }, (_, i) => sepCell(align && align[i])).join(' | ') + ' |');
  for (const r of rs) lines.push('| ' + fill(r).join(' | ') + ' |');
  return lines.join('\n');
}

/** Parse GFM table lines into `{ header, align, rows }`, or null if invalid. */
export function parseTableFromLines(textLines){
  if (!textLines || textLines.length < 2) return null;
  const header = splitTableRow(textLines[0]);
  if (!header.length) return null;
  if (!isTableSep(textLines[1])) return null;
  const rawAlign = alignFromSep(textLines[1]);
  if (rawAlign.length !== header.length) return null;
  const align = header.map((_, i) => rawAlign[i] || 'left');
  const rows = [];
  for (let i = 2; i < textLines.length; i++){
    const cells = splitTableRow(textLines[i]);
    const row = header.map((_, c) => cells[c] != null ? cells[c] : '');
    rows.push(row);
  }
  return { header, align, rows };
}

/** Serialize a table to TSV (header row first). */
export function tableToTSV(header, rows){
  const norm = (r) => (r || []).map(c => String(c == null ? '' : c).replace(/\t/g, ' ').replace(/\r?\n/g, ' ')).join('\t');
  return [norm(header)].concat((rows || []).map(norm)).join('\n');
}

/** Parse TSV into rows, preserving empty cells and dropping trailing blank lines. */
export function parseTSV(text){
  const s = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  if (!s) return [];
  let lines = s.split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.map(line => line.split('\t'));
}