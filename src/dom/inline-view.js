/**
 * Inline node rendering and visible-offset helpers.
 * `markers: true` exposes editable `.mk` syntax; read mode renders semantics only.
 * Math rendering uses the injected `renderers.katex`, falling back to plain text.
 */

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const HTML_ESCAPE_RE = /[&<>"']/g;

export function esc(s){
  return String(s == null ? '' : s).replace(HTML_ESCAPE_RE, c => HTML_ESCAPES[c]);
}

/** Normalize a KaTeX exception into a display message. */
export function formatMathError(error){
  return String((error && error.message) || '公式语法错误').replace(/^KaTeX parse error:\s*/i, '');
}

/** Render TeX through an injected KaTeX renderer, or return plain fallback HTML. */
export function renderMathHTML(tex, display, renderers){
  const source = tex == null ? '' : String(tex);
  const k = renderers && renderers.katex;
  if (k){
    try {
      if (typeof k.renderToString === 'function'){
        return k.renderToString(source, { displayMode: !!display, throwOnError: false, strict: 'ignore' });
      }
      if (typeof k.render === 'function'){
        const tmp = document.createElement('span');
        k.render(source, tmp, { displayMode: !!display, throwOnError: false, strict: 'ignore' });
        return tmp.innerHTML;
      }
    } catch (e){/* Fall back to plain TeX when the injected renderer throws. */}
  }
  return '<span class="math-fallback">' + esc(source) + '</span>';
}

function markerFor(n){
  if (n.type === 'strong') return n.raw && n.raw.startsWith('__') ? '__' : '**';
  if (n.type === 'em') return n.raw && n.raw.startsWith('_') ? '_' : '*';
  if (n.type === 'strike') return '~~';
  return '';
}

function linkTargetRaw(n){
  const raw = n.raw || '';
  const idx = raw.lastIndexOf('](');
  if (idx >= 0 && raw.endsWith(')')) return raw.slice(idx + 2, -1);
  const href = String(n.href || n.src || '');
  const hs = /\s/.test(href) ? '<' + href + '>' : href;
  return hs + (n.title ? ' "' + n.title + '"' : '');
}

/** Update an \eqref node in place from a resolved math index entry. */
export function applyEqrefDisplay(el, label, resolved){
  if (!el) return;
  const key = label == null ? '' : String(label);
  el.dataset.label = key;
  const r = resolved || { state: 'missing', label: key };
  if (r.state === 'ok'){
    el.textContent = '(' + r.number + ')';
    el.className = 'mde-eqref';
    el.dataset.state = 'ok';
    el.dataset.target = r.blockId || '';
    el.title = '\\eqref{' + key + '} → (' + r.number + ') · 点击跳转';
  } else if (r.state === 'unnumbered'){
    el.textContent = '(?)';
    el.className = 'mde-eqref is-unresolved is-unnumbered';
    el.dataset.state = 'unnumbered';
    el.dataset.target = r.blockId || '';
    el.title = '\\label{' + key + '} 所在公式未编号';
  } else {
    el.textContent = '(?)';
    el.className = 'mde-eqref is-unresolved';
    el.dataset.state = 'missing';
    delete el.dataset.target;
    el.title = '未定义引用：\\label{' + key + '}';
  }
}

function buildNodes(nodes, parent, markers, renderers, resolveEqref){
  const mk = (text) => {
    const sp = document.createElement('span');
    sp.className = 'mk';
    sp.setAttribute('aria-hidden', 'true');
    sp.textContent = text;
    return sp;
  };
  for (const n of nodes || []){
    if (!n) continue;
    switch (n.type){
      case 'text':
        parent.appendChild(document.createTextNode(markers && n.raw != null ? n.raw : (n.text || '')));
        break;
      case 'math-inline': {
        // Read mode renders the math atom only; `$` fences appear when editing.
        const wrap = document.createElement('span');
        wrap.className = 'mnode';
        wrap.dataset.tex = n.tex || '';
        wrap.contentEditable = 'false';
        const pv = document.createElement('span');
        pv.className = 'math-preview';
        pv.dataset.tex = n.tex || '';
        pv.dataset.display = '0';
        pv.innerHTML = renderMathHTML(n.tex || '', false, renderers);
        wrap.appendChild(pv);
        parent.appendChild(wrap);
        break;
      }
      case 'eqref': {
        const ref = document.createElement('span');
        ref.className = 'mde-eqref';
        ref.contentEditable = 'false';
        ref.dataset.label = n.label || '';
        applyEqrefDisplay(ref, n.label || '', resolveEqref ? resolveEqref(n.label || '') : null);
        parent.appendChild(ref);
        break;
      }
      case 'code-inline': {
        let fence = '`';
        if (n.raw){
          const m = /^`+/.exec(n.raw);
          if (m) fence = m[0];
        }
        const raw = n.raw != null ? String(n.raw) : (fence + (n.code == null ? '' : String(n.code)) + fence);
        // Read mode renders the code pill; backticks appear inside the editor.
        const wrap = document.createElement('span');
        wrap.className = 'icode';
        wrap.contentEditable = 'false';
        wrap.dataset.raw = raw;
        const c = document.createElement('code');
        c.textContent = n.code == null ? '' : String(n.code);
        wrap.appendChild(c);
        parent.appendChild(wrap);
        break;
      }
      case 'strong':
      case 'em':
      case 'strike': {
        const tag = n.type === 'strong' ? 'strong' : n.type === 'em' ? 'em' : 's';
        const marker = markerFor(n);
        if (markers) parent.appendChild(mk(marker));
        const el = document.createElement(tag);
        buildNodes(n.children || [], el, markers, renderers, resolveEqref);
        parent.appendChild(el);
        if (markers) parent.appendChild(mk(marker));
        break;
      }
      case 'link': {
        if (markers) parent.appendChild(mk('['));
        const a = document.createElement('a');
        a.href = n.href || '#';
        a.target = '_blank';
        a.rel = 'noopener';
        a.tabIndex = -1;
        buildNodes(n.children && n.children.length ? n.children : [{ type: 'text', text: n.label || '' }], a, false, renderers, resolveEqref);
        if (markers) a.addEventListener('mousedown', e => e.preventDefault());
        parent.appendChild(a);
        if (markers) parent.appendChild(mk('](' + linkTargetRaw(n) + ')'));
        break;
      }
      case 'image': {
        if (markers) parent.appendChild(mk('!['));
        const sp = document.createElement('span');
        sp.className = 'img-alt';
        sp.textContent = n.alt || 'image';
        parent.appendChild(sp);
        if (markers) parent.appendChild(mk('](' + linkTargetRaw(n) + ')'));
        break;
      }
      case 'html-inline': {
        if (markers) parent.appendChild(document.createTextNode(n.raw || ''));
        else if (/^<br\s*\/?>$/i.test(n.raw || '')) parent.appendChild(document.createElement('br'));
        else {
          const sp = document.createElement('span');
          sp.className = 'html-inline';
          sp.textContent = n.raw || '';
          parent.appendChild(sp);
        }
        break;
      }
      default:
        if (n.text != null) parent.appendChild(document.createTextNode(String(n.text)));
    }
  }
}

/** Render inline nodes into a DocumentFragment. */
export function inlineToDOM(nodes, opts){
  const o = opts || {};
  const frag = document.createDocumentFragment();
  buildNodes(nodes || [], frag, !!o.markers, o.renderers, o.resolveEqref);
  return frag;
}

function walkSerialized(node, out){
  if (node.nodeType === 3){ out.push(node.nodeValue); return; }
  if (node.nodeType !== 1) return;
  if (node.classList && node.classList.contains('blk-mk')) return; // Block markers are not part of b.md.
  if (node.classList && node.classList.contains('icode')){
    out.push(node.dataset.raw || ('`' + ((node.textContent || '')) + '`'));
    return;
  }
  if (node.classList && node.classList.contains('mde-eqref')){
    out.push('\\eqref{' + (node.dataset.label || '') + '}');
    return;
  }
  if (node.classList && node.classList.contains('mnode')){
    out.push('$' + (node.dataset.tex || '') + '$');
    return;
  }
  if (node.tagName === 'BR'){ out.push('\n'); return; }
  for (const ch of node.childNodes) walkSerialized(ch, out);
}

/** Serialize editable inline DOM (markers + atoms) to Markdown. */
export function serializeInlineDOM(root){
  const out = [];
  for (const ch of root.childNodes) walkSerialized(ch, out);
  return out.join('');
}

/** Serialize a cloned DocumentFragment to Markdown. */
export function serializeFragment(frag){
  const out = [];
  for (const ch of frag.childNodes) walkSerialized(ch, out);
  return out.join('');
}

/* Visible-character offsets: `.mk` adds no width; inline atoms count as one character. */

function isInlineAtom(n){
  return n.classList.contains('mnode') || n.classList.contains('mde-eqref') || n.classList.contains('icode');
}

export function visibleOffsetAt(el, node, offset){
  let count = 0, found = false;
  const countTree = (n) => {
    if (n.nodeType === 3){ count += n.nodeValue.length; return; }
    if (n.nodeType !== 1) return;
    if (n.classList.contains('mk') || n.classList.contains('blk-mk')) return;
    if (isInlineAtom(n)){ count += 1; return; }
    for (const ch of n.childNodes) countTree(ch);
  };
  const walk = (n) => {
    if (found) return;
    if (n === node){
      if (n.nodeType === 3){ count += Math.max(0, Math.min(offset, n.nodeValue.length)); found = true; return; }
      for (let i = 0; i < offset && i < n.childNodes.length; i++) countTree(n.childNodes[i]);
      found = true;
      return;
    }
    if (n.nodeType === 3){ count += n.nodeValue.length; return; }
    if (n.nodeType !== 1) return;
    if (n.classList.contains('mk') || n.classList.contains('blk-mk')) return;
    if (isInlineAtom(n)){ count += 1; return; }
    for (const ch of n.childNodes) walk(ch);
  };
  walk(el);
  return count;
}

export function visibleLength(el){
  let count = 0;
  const walk = (n) => {
    if (n.nodeType === 3){ count += n.nodeValue.length; return; }
    if (n.nodeType !== 1) return;
    if (n.classList.contains('mk') || n.classList.contains('blk-mk')) return;
    if (isInlineAtom(n)){ count += 1; return; }
    for (const ch of n.childNodes) walk(ch);
  };
  for (const ch of el.childNodes) walk(ch);
  return count;
}

/** Return the DOM boundary point for a visible-character offset (inline atoms count as 1).
    供块内光标定位与跨块键盘选区共用一个映射，避免两处遍历逻辑漂移。 */
export function domPointAtVisibleOffset(el, offset){
  let count = 0, point = null;
  const walk = (n) => {
    if (point) return;
    if (n.nodeType === 3){
      const len = n.nodeValue.length;
      if (offset <= count + len){
        point = { node: n, offset: Math.max(0, Math.min(len, offset - count)) };
        return;
      }
      count += len;
      return;
    }
    if (n.nodeType !== 1) return;
    if (n.classList.contains('mk') || n.classList.contains('blk-mk')) return;
    if (isInlineAtom(n)){
      if (offset <= count){
        const parent = n.parentNode;
        point = { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, n) };
        return;
      }
      if (offset === count + 1){
        const parent = n.parentNode;
        point = { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, n) + 1 };
        return;
      }
      count += 1;
      return;
    }
    for (const ch of n.childNodes) walk(ch);
  };
  for (const ch of el.childNodes) walk(ch);
  return point || { node: el, offset: el.childNodes.length };
}

export function setCaretVisibleOffset(el, offset){
  const point = domPointAtVisibleOffset(el, offset);
  const range = document.createRange();
  range.setStart(point.node, point.offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

export function isCaretAtStart(el){
  const sel = window.getSelection();
  if (!sel.rangeCount) return false;
  const r = sel.getRangeAt(0);
  if (!r.collapsed || !el.contains(r.startContainer)) return false;
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  return serializeFragment(pre.cloneContents()).length === 0;
}

export function isCaretAtEnd(el){
  const sel = window.getSelection();
  if (!sel.rangeCount) return false;
  const r = sel.getRangeAt(0);
  if (!r.collapsed || !el.contains(r.endContainer)) return false;
  const post = document.createRange();
  post.setStart(r.endContainer, r.endOffset);
  post.selectNodeContents(el);
  return serializeFragment(post.cloneContents()).trim().length === 0;
}

export function splitAtCaret(el){
  const sel = window.getSelection();
  if (!sel.rangeCount) return { before: serializeInlineDOM(el), after: '' };
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer)) return { before: serializeInlineDOM(el), after: '' };
  const pre = document.createRange();
  pre.selectNodeContents(el);
  pre.setEnd(r.startContainer, r.startOffset);
  const post = document.createRange();
  post.setStart(r.endContainer, r.endOffset);
  post.selectNodeContents(el);
  return { before: serializeFragment(pre.cloneContents()), after: serializeFragment(post.cloneContents()) };
}

/** Approximate visible character count of Markdown source (inline atoms count as 1). */
export function visibleLengthFromMd(md){
  return String(md || '').replace(/\\eqref\{[^}]*\}/g, 'x').replace(/\$([^$]*)\$/g, 'x').replace(/\*\*|__|\*|_|~~|`+/g, '').replace(/\\([\\`*_{}\[\]()#+\-.!|~$<>])/g, '$1').length;
}