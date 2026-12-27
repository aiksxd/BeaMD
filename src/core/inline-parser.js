/**
 * Inline Markdown parser and serializer.
 * Supports escapes, emphasis, strikethrough, code spans, links/images,
 * inline math, \eqref, and inline HTML. Nodes keep `raw` source slices;
 * untouched nodes serialize verbatim, edited nodes rebuild canonically.
 */

const ESC_RE = /([\\`*_\[\]$~])/g;
const WORD_RE = /[A-Za-z0-9]/;
const ESCAPABLE = new Set('\\`*_{}[]()#+-.!|~$<>');

function isWord(ch){ return !!ch && WORD_RE.test(ch); }

/** Find the next unescaped token at or after `from`; returns -1 when absent. */
function findUnescaped(s, token, from){
  let idx = s.indexOf(token, from);
  while (idx >= 0){
    let bs = 0;
    for (let k = idx - 1; k >= 0 && s[k] === '\\'; k--) bs++;
    if (bs % 2 === 0) return idx;
    idx = s.indexOf(token, idx + 1);
  }
  return -1;
}

function findSingleEm(s, ch, from){
  let idx = s.indexOf(ch, from);
  while (idx >= 0){
    let bs = 0;
    for (let k = idx - 1; k >= 0 && s[k] === '\\'; k--) bs++;
    const doubled = s[idx - 1] === ch || s[idx + 1] === ch;
    if (bs % 2 === 0 && !doubled) return idx;
    idx = s.indexOf(ch, idx + 1);
  }
  return -1;
}

function parseLinkTarget(inner){
  const t = String(inner || '').trim();
  if (!t) return { href: '', title: '' };
  let href = '', rest = '';
  if (t[0] === '<'){
    const e = t.indexOf('>');
    if (e < 0) return null;
    href = t.slice(1, e);
    rest = t.slice(e + 1).trim();
  } else {
    const m = /^(\S+)\s*(.*)$/.exec(t);
    if (!m) return null;
    href = m[1];
    rest = m[2];
  }
  let title = '';
  if (rest){
    const q = rest[0];
    const close = q === '"' ? '"' : q === "'" ? "'" : q === '(' ? ')' : '';
    if (close){
      const e = rest.lastIndexOf(close);
      if (e > 0) title = rest.slice(1, e);
    }
  }
  return { href, title };
}

function parseLinkAt(s, open){
  if (s[open] !== '[') return null;
  let depth = 0, close = -1;
  for (let j = open; j < s.length; j++){
    const c = s[j];
    if (c === '\\'){ j++; continue; }
    if (c === '[') depth++;
    else if (c === ']'){ depth--; if (depth === 0){ close = j; break; } }
  }
  if (close < 0 || s[close + 1] !== '(') return null;
  let pd = 0, pc = -1;
  for (let j = close + 1; j < s.length; j++){
    const c = s[j];
    if (c === '\\'){ j++; continue; }
    if (c === '(') pd++;
    else if (c === ')'){ pd--; if (pd === 0){ pc = j; break; } }
  }
  if (pc < 0) return null;
  const label = s.slice(open + 1, close);
  const target = parseLinkTarget(s.slice(close + 2, pc));
  if (!target) return null;
  return { label, href: target.href, title: target.title, end: pc + 1 };
}

function parseCodeSpan(s, i){
  let run = 1;
  while (s[i + run] === '`') run++;
  const fence = '`'.repeat(run);
  let search = i + run;
  while (search < s.length){
    const end = s.indexOf(fence, search);
    if (end < 0) return null;
    // The closing fence must be an exact backtick run.
    const before = s[end - 1] === '`';
    const after = s[end + run] === '`';
    if (!before && !after){
      if (end === i + run) return null;
      let code = s.slice(i + run, end);
      if (code.length >= 2 && code[0] === ' ' && code[code.length - 1] === ' ' && code.trim()) code = code.slice(1, -1);
      return { code, raw: s.slice(i, end + run), end: end + run };
    }
    search = end + 1;
  }
  return null;
}

function parseMathInline(s, i){
  if (s[i + 1] === '$') return null;
  if (i + 1 >= s.length || /\s/.test(s[i + 1])) return null;
  let j = i + 1;
  while (j < s.length){
    const c = s[j];
    if (c === '\\'){ j += 2; continue; }
    if (c === '\n') return null;
    if (c === '$'){
      const tex = s.slice(i + 1, j);
      if (tex && !/\s$/.test(tex)) return { tex, raw: s.slice(i, j + 1), end: j + 1 };
      return null;
    }
    j++;
  }
  return null;
}

function parseEqrefInline(s, i){
  if (!s.startsWith('\\eqref{', i)) return null;
  const close = s.indexOf('}', i + 7);
  if (close < 0) return null;
  const label = s.slice(i + 7, close).trim();
  if (!label || /[\s{}]/.test(label)) return null;
  return { label, raw: s.slice(i, close + 1), end: close + 1 };
}

function parseHtmlInline(s, i){
  const rest = s.slice(i);
  let m = /^<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>\n]*)?\/?>/.exec(rest);
  if (m) return m[0];
  m = /^<!--[\s\S]*?-->/.exec(rest);
  return m ? m[0] : null;
}

function parseDelimited(s, i, ch, items, flush){
  const dbl = ch + ch;
  // 1) Strong emphasis (** / __) or strikethrough (~~)
  if (s.startsWith(dbl, i)){
    const token = ch === '~' ? '~~' : dbl;
    if (ch === '~' || ((ch !== '_' || !isWord(s[i - 1])) )){
      const end = findUnescaped(s, token, i + 2);
      if (end > i + 2){
        const inner = s.slice(i + 2, end);
        const after = s[end + 2];
        const okBoundary = ch !== '_' || (!isWord(s[i - 1]) && !isWord(after));
        if (okBoundary && !/^\s/.test(inner) && !/\s$/.test(inner)){
          flush();
          items.push({ type: ch === '~' ? 'strike' : 'strong', children: parseInline(inner), raw: s.slice(i, end + 2) });
          return end + 2;
        }
      }
    }
    return -2; // Unmatched double marker: consume both characters as text.
  }
  // 2) Single-character emphasis (* / _)
  if (ch === '_' && isWord(s[i - 1])) return -1;
  if (i + 1 >= s.length || /\s/.test(s[i + 1])) return -1;
  const end = findSingleEm(s, ch, i + 1);
  if (end > i + 1){
    const inner = s.slice(i + 1, end);
    const after = s[end + 1];
    const okBoundary = ch !== '_' || (!isWord(s[i - 1]) && !isWord(after));
    if (okBoundary && !/\s$/.test(inner)){
      flush();
      items.push({ type: 'em', children: parseInline(inner), raw: s.slice(i, end + 1) });
      return end + 1;
    }
  }
  return -1;
}

/** Parse inline Markdown into inline nodes. */
export function parseInline(src){
  const s = src == null ? '' : String(src);
  const items = [];
  let buf = '';
  const flush = () => { if (buf){ items.push({ type: 'text', text: buf, raw: buf }); buf = ''; } };
  let i = 0;
  while (i < s.length){
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === 'e'){
      const eq = parseEqrefInline(s, i);
      if (eq){ flush(); items.push({ type: 'eqref', label: eq.label, raw: eq.raw }); i = eq.end; continue; }
    }
    if (ch === '\\' && i + 1 < s.length && ESCAPABLE.has(s[i + 1])){
      flush();
      items.push({ type: 'text', text: s[i + 1], raw: s.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if (ch === '$'){
      const m = parseMathInline(s, i);
      if (m){ flush(); items.push({ type: 'math-inline', tex: m.tex, raw: m.raw }); i = m.end; continue; }
      buf += ch; i++; continue;
    }
    if (ch === '`'){
      const m = parseCodeSpan(s, i);
      if (m){ flush(); items.push({ type: 'code-inline', code: m.code, raw: m.raw }); i = m.end; continue; }
      buf += ch; i++; continue;
    }
    if (ch === '!' && s[i + 1] === '['){
      const m = parseLinkAt(s, i + 1);
      if (m){ flush(); items.push({ type: 'image', alt: m.label, src: m.href, title: m.title, raw: s.slice(i, m.end) }); i = m.end; continue; }
      buf += ch; i++; continue;
    }
    if (ch === '['){
      const m = parseLinkAt(s, i);
      if (m){ flush(); items.push({ type: 'link', href: m.href, title: m.title, children: parseInline(m.label), raw: s.slice(i, m.end) }); i = m.end; continue; }
      buf += ch; i++; continue;
    }
    if (ch === '*' || ch === '_' || ch === '~'){
      const next = parseDelimited(s, i, ch, items, flush);
      if (next > 0){ i = next; continue; }
      if (next === -2){ buf += ch + ch; i += 2; continue; }
      buf += ch; i++; continue;
    }
    if (ch === '<'){
      const raw = parseHtmlInline(s, i);
      if (raw){ flush(); items.push({ type: 'html-inline', raw }); i += raw.length; continue; }
      buf += ch; i++; continue;
    }
    buf += ch; i++;
  }
  flush();
  return items;
}

/** Clear `raw` from a node and its descendants so serialization rebuilds them. */
export function invalidateInline(node){
  if (!node || typeof node !== 'object') return;
  delete node.raw;
  if (Array.isArray(node.children)) node.children.forEach(invalidateInline);
}

/** Concatenate visible plain text from inline nodes (outline, word count, search). */
export function inlinePlainText(nodes){
  let out = '';
  for (const n of nodes || []){
    if (!n) continue;
    if (n.type === 'text') out += n.text || '';
    else if (n.type === 'code-inline') out += n.code || '';
    else if (n.type === 'math-inline') out += n.tex || '';
    else if (n.type === 'eqref') out += n.raw || ('\\eqref{' + (n.label || '') + '}');
    else if (n.type === 'html-inline') out += '';
    else if (n.type === 'link') out += inlinePlainText(n.children);
    else if (n.type === 'image') out += n.alt || '';
    else if (n.children) out += inlinePlainText(n.children);
  }
  return out;
}

/* ---------- Serialization ---------- */

function escapeText(text){
  return String(text == null ? '' : text).replace(ESC_RE, '\\$1');
}

/** Longest consecutive backtick run in `text`. */
export function maxBacktickRun(text){
  const s = String(text == null ? '' : text);
  let max = 0, run = 0;
  for (let i = 0; i < s.length; i++){
    if (s.charCodeAt(i) === 96){
      run++;
      if (run > max) max = run;
    } else {
      run = 0;
    }
  }
  return max;
}

function codeFenceFor(code){
  return '`'.repeat(Math.max(1, maxBacktickRun(code) + 1));
}

function linkTarget(href, title){
  const h = String(href == null ? '' : href);
  const hs = /\s/.test(h) ? '<' + h + '>' : h;
  if (title) return hs + ' "' + String(title).replace(/"/g, '\\"') + '"';
  return hs;
}

function serializeNode(n){
  if (!n) return '';
  if (n.raw != null) return n.raw;
  switch (n.type){
    case 'text': return escapeText(n.text);
    case 'strong': return '**' + serializeInline(n.children) + '**';
    case 'em': return '*' + serializeInline(n.children) + '*';
    case 'strike': return '~~' + serializeInline(n.children) + '~~';
    case 'code-inline': {
      const code = String(n.code == null ? '' : n.code);
      const fence = codeFenceFor(code);
      const pad = fence.length > 1 && (code.startsWith('`') || code.endsWith('`')) ? ' ' : '';
      return fence + pad + code + pad + fence;
    }
    case 'math-inline': return '$' + (n.tex || '') + '$';
    case 'eqref': return '\\eqref{' + (n.label || '') + '}';
    case 'link': return '[' + serializeInline(n.children || [{ type: 'text', text: n.label || '' }]) + '](' + linkTarget(n.href, n.title) + ')';
    case 'image': return '![' + (n.alt || '') + '](' + linkTarget(n.src, n.title) + ')';
    case 'html-inline': return n.raw || '';
    case 'br': return '\n';
    default: return n.text != null ? escapeText(n.text) : '';
  }
}

/** Serialize inline nodes to Markdown; untouched nodes reuse `raw`. */
export function serializeInline(nodes){
  return (nodes || []).map(serializeNode).join('');
}