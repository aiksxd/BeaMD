/**
 * Pure table-structure operations.
 * Coordinates include the header row: r=0 is the header, r=1.. map to rows[r-1].
 * Every function returns a new table object and never mutates its input.
 */

function colCount(t){
  let n = (t.header || []).length;
  (t.rows || []).forEach(r => { if (r.length > n) n = r.length; });
  return Math.max(1, n);
}

function alignAt(t, i){
  const a = t.align && t.align[i];
  return a === 'center' || a === 'right' ? a : 'left';
}

function normalize(t){
  const cols = colCount(t);
  const pad = (r) => Array.from({ length: cols }, (_, i) => (r && r[i] != null ? r[i] : ''));
  return {
    header: pad(t.header || []),
    align: Array.from({ length: cols }, (_, i) => alignAt(t, i)),
    rows: (t.rows || []).map(pad),
  };
}

/** Deep-clone a table and pad all rows to the column count. */
export function cloneTable(t){
  return normalize(t || { header: [], align: [], rows: [] });
}

/** Create an empty table (3 columns, 2 data rows by default). */
export function createTable(cols, bodyRows, headerLabels){
  const c = Math.max(1, cols || 3);
  const n = bodyRows == null ? 2 : Math.max(0, bodyRows);
  const header = Array.from({ length: c }, (_, i) => (headerLabels && headerLabels[i] != null ? headerLabels[i] : ''));
  const rows = Array.from({ length: n }, () => Array.from({ length: c }, () => ''));
  return { header, align: Array.from({ length: c }, () => 'left'), rows };
}

function emptyRow(cols){ return Array.from({ length: cols }, () => ''); }

/** Read a cell by merged coordinates. */
export function getTableCell(t, r, c){
  if (r <= 0) return (t.header && t.header[c]) || '';
  const row = t.rows && t.rows[r - 1];
  return row && row[c] != null ? row[c] : '';
}

export function setTableCell(t, r, c, value){
  const out = cloneTable(t);
  const v = value == null ? '' : String(value);
  if (r <= 0) out.header[c] = v;
  else if (r - 1 < out.rows.length) out.rows[r - 1][c] = v;
  return out;
}

/** Insert an empty row at merged row index `at` (header row is preserved). */
export function insertTableRow(t, at){
  const out = cloneTable(t);
  const cols = out.header.length;
  const r = Math.max(1, Math.min(out.rows.length + 1, at | 0));
  out.rows.splice(r - 1, 0, emptyRow(cols));
  return out;
}

/** Delete a row; deleting the header promotes the first data row, or clears it if empty. */
export function deleteTableRow(t, at){
  const out = cloneTable(t);
  const r = at | 0;
  if (r <= 0){
    if (out.rows.length){
      out.header = out.rows[0].slice();
      out.rows.shift();
    } else {
      out.header = out.header.map(() => '');
    }
    return out;
  }
  const i = r - 1;
  if (i >= 0 && i < out.rows.length) out.rows.splice(i, 1);
  return out;
}

/** Insert an empty column at index `at` (0..cols). */
export function insertTableCol(t, at){
  const out = cloneTable(t);
  const cols = out.header.length;
  const c = Math.max(0, Math.min(cols, at | 0));
  out.header.splice(c, 0, '');
  out.align.splice(c, 0, 'left');
  out.rows.forEach(r => r.splice(c, 0, ''));
  return out;
}

/** Delete a column; keep at least one empty column because GFM requires it. */
export function deleteTableCol(t, at){
  const out = cloneTable(t);
  const cols = out.header.length;
  const c = at | 0;
  if (cols <= 1){
    out.header = [''];
    out.align = ['left'];
    out.rows = out.rows.map(() => ['']);
    return out;
  }
  if (c < 0 || c >= cols) return out;
  out.header.splice(c, 1);
  out.align.splice(c, 1);
  out.rows.forEach(r => r.splice(c, 1));
  return out;
}

export function setTableAlign(t, col, align){
  const out = cloneTable(t);
  if (col < 0 || col >= out.header.length) return out;
  out.align[col] = align === 'center' || align === 'right' ? align : 'left';
  return out;
}

/** Clear a rectangular range in merged coordinates (inclusive). */
export function clearTableRange(t, r1, c1, r2, c2){
  const out = cloneTable(t);
  const ra = Math.max(0, Math.min(r1, r2)), rb = Math.min(out.rows.length, Math.max(r1, r2));
  const ca = Math.max(0, Math.min(c1, c2)), cb = Math.min(out.header.length - 1, Math.max(c1, c2));
  for (let r = ra; r <= rb; r++){
    for (let c = ca; c <= cb; c++){
      if (r <= 0) out.header[c] = '';
      else out.rows[r - 1][c] = '';
    }
  }
  return out;
}

/** Convert to a plain grid where grid[0] is the header row. */
export function tableToGrid(t){
  const out = cloneTable(t);
  return [out.header.slice()].concat(out.rows.map(r => r.slice()));
}

/** Transpose the full matrix; the original first column becomes the new header. */
export function transposeTable(t){
  const grid = tableToGrid(t);
  const cols = grid[0].length;
  const transposed = [];
  for (let c = 0; c < cols; c++) transposed.push(grid.map(row => row[c] != null ? row[c] : ''));
  if (!transposed.length) return cloneTable(t);
  return {
    header: transposed[0].slice(),
    align: Array.from({ length: transposed.length }, () => 'left'),
    rows: transposed.slice(1).map(r => r.slice()),
  };
}

/** Export a rectangular range as TSV. */
export function tableRangeToTSV(t, r1, c1, r2, c2){
  const out = cloneTable(t);
  const ra = Math.max(0, Math.min(r1, r2)), rb = Math.min(out.rows.length, Math.max(r1, r2));
  const ca = Math.max(0, Math.min(c1, c2)), cb = Math.min(out.header.length - 1, Math.max(c1, c2));
  const lines = [];
  for (let r = ra; r <= rb; r++){
    const cells = [];
    for (let c = ca; c <= cb; c++) cells.push(getTableCell(out, r, c).replace(/\t/g, ' ').replace(/\r?\n/g, ' '));
    lines.push(cells.join('\t'));
  }
  return lines.join('\n');
}

/** Paste a 2D array at merged coordinates, expanding rows and columns as needed. */
export function pasteTableTSV(t, startR, startC, grid){
  if (!grid || !grid.length) return cloneTable(t);
  let g = tableToGrid(t);
  const sr = Math.max(0, startR | 0), sc = Math.max(0, startC | 0);
  const width = Math.max(g[0].length, sc + Math.max(...grid.map(r => r.length)));
  const height = Math.max(g.length, sr + grid.length);
  g = g.map(row => { const n = row.slice(); while (n.length < width) n.push(''); return n; });
  while (g.length < height) g.push(emptyRow(width));
  for (let r = 0; r < grid.length; r++){
    for (let c = 0; c < grid[r].length; c++){
      g[sr + r][sc + c] = grid[r][c] == null ? '' : String(grid[r][c]);
    }
  }
  return {
    header: g[0],
    align: Array.from({ length: width }, (_, i) => alignAt(t, i)),
    rows: g.slice(1),
  };
}