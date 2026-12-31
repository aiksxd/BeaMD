/**
 * Block math editor: KaTeX preview, inline TeX editing, fence editing,
 * command completion, and a collapsible template/symbol/matrix side panel.
 * Changes are auto-saved; the panel closes on outside click, Esc, or Ctrl/Cmd+Enter.
 */

import { renderMathHTML, formatMathError } from '../dom/inline-view.js';
import { MATH_TEMPLATES, MATH_SYMBOL_GROUPS, symbolInsertText, MATH_MATRIX_STYLES, MATH_MATRIX_LIMITS, buildMatrixTex } from '../features/math-symbols.js';
import { commandTokenAt, matchCommands } from '../features/math-commands.js';
import { stripMathMeta } from '../features/math-numbering.js';
import { buildCaretTex, mathCaretCandidates, mapPreviewClickToCaret } from '../features/math-caret.js';
import { makeCopyButton } from '../dom/copy-button.js';

// Side panel state is runtime-only and shared across math blocks (collapsed by default).
let sideOpen = false;

/** Find the next `{}` slot from `from` in `dir`; returns the inner caret offset. */
function findSlot(text, from, dir){
  const re = /\{\}/g;
  let m, best = null;
  while ((m = re.exec(text))){
    const pos = m.index + 1;
    if (dir > 0 && pos > from){ best = pos; break; }
    if (dir < 0 && pos < from) best = pos;
  }
  return best;
}

function makeBtn(cls, text, title, dataset){
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = cls;
  btn.textContent = text;
  if (title) btn.title = title;
  if (dataset){
    for (const k of Object.keys(dataset)) btn.dataset[k] = String(dataset[k]);
  }
  return btn;
}

/** Build a compact icon/text button. */

export function buildMathBlockView(ctx, b){
  const wrap = document.createElement('div');
  wrap.className = 'blk blk-mathblock';
  wrap.dataset.id = b.id;
  wrap.dataset.blockType = 'math-block';
  wrap.appendChild(ctx.gutter(b));

  const card = document.createElement('div');
  card.className = 'blk-math';
  const pv = document.createElement('div');
  pv.className = 'math-preview math-display';
  pv.dataset.tex = b.tex || '';
  pv.dataset.display = '1';
  pv.innerHTML = renderMathHTML(stripMathMeta(b.tex || ''), true, ctx.renderers);
  const hint = document.createElement('span');
  hint.className = 'blk-math-hint';
  hint.textContent = '✎';
  hint.title = ctx.mode() === 'edit' ? '点击编辑公式 · 右键编号' : '';
  hint.setAttribute('aria-hidden', 'true');
  card.title = ctx.mode() === 'edit' ? '点击编辑公式 · 右键编号' : '';
  card.appendChild(pv);
  card.appendChild(hint);
  card.appendChild(makeCopyButton({
    getText: () => b.tex || '',
    title: '复制公式源码（TeX）',
    cls: 'blk-math-copy',
  }));
  wrap.appendChild(card);

  let suppressOpenUntil = 0;
  card.addEventListener('click', (e) => {
    if (ctx.mode() !== 'edit') return;
    if (e.target.closest && e.target.closest('.blk-math-edit')) return;
    if (e.target.closest && e.target.closest('.blk-copy-btn')) return;
    if (card.querySelector('.blk-math-edit')) return;
    if (Date.now() < suppressOpenUntil) return;
    e.stopPropagation();
    // Resolve the source caret before the layout changes so the first click lands at the clicked position.
    const clickOnPreview = !!(e.target.closest && e.target.closest('.math-preview'));
    const initialCaret = clickOnPreview
      ? mapPreviewClickToCaret(ctx.renderers && ctx.renderers.katex, pv, b.tex || '', e.clientX, e.clientY, true)
      : null;
    hint.hidden = true;
    card.classList.add('is-editing');

    /* ---------- Editor panel ---------- */
    const box = document.createElement('div');
    box.className = 'blk-math-edit';
    const ta = document.createElement('textarea');
    ta.className = 'blk-math-ta';
    ta.rows = 3;
    ta.spellcheck = false;
    ta.value = b.tex || '';
    ta.placeholder = '输入 TeX，例如 E = mc^2';
    ta.setAttribute('aria-label', 'TeX 源码');

    const err = document.createElement('div');
    err.className = 'blk-math-err';
    err.setAttribute('role', 'alert');
    err.hidden = true;

    /* Two columns: TeX editor on the left, collapsible tool panels on the right. */
    const work = document.createElement('div');
    work.className = 'blk-math-work';
    const main = document.createElement('div');
    main.className = 'blk-math-main';
    const side = document.createElement('aside');
    side.className = 'blk-math-side';
    let closed = false;
    let changed = false;
    let onDocDown = null;
    let insidePointerUntil = 0;

    function makeSection(key, label){
      const sec = document.createElement('section');
      sec.className = 'blk-math-sec';
      sec.dataset.sec = key;
      const head = document.createElement('div');
      head.className = 'blk-math-sec-head';
      const nameEl = document.createElement('span');
      nameEl.className = 'blk-math-sec-name';
      nameEl.textContent = label;
      head.appendChild(nameEl);
      const body = document.createElement('div');
      body.className = 'blk-math-sec-body';
      body.dataset.secBody = key;
      sec.appendChild(head);
      sec.appendChild(body);
      return { sec, head, body };
    }

    // Panel 1: template grid.
    const tplSec = makeSection('templates', '模板');
    const tplGrid = document.createElement('div');
    tplGrid.className = 'blk-math-tpl-grid';
    for (const tpl of MATH_TEMPLATES){
      tplGrid.appendChild(makeBtn('blk-math-tool blk-math-tpl', tpl.glyph, tpl.title, { tpl: tpl.id }));
    }
    tplSec.body.appendChild(tplGrid);

    // Panel 2: grouped symbol palette.
    const symSec = makeSection('symbols', '符号');
    const panel = document.createElement('div');
    panel.className = 'blk-math-symbols';
    const tabs = document.createElement('div');
    tabs.className = 'blk-math-sym-tabs';
    const grid = document.createElement('div');
    grid.className = 'blk-math-sym-grid';
    panel.appendChild(tabs);
    panel.appendChild(grid);

    let activeGroup = MATH_SYMBOL_GROUPS[0] ? MATH_SYMBOL_GROUPS[0].id : '';
    function renderSymbols(){
      tabs.innerHTML = '';
      grid.innerHTML = '';
      for (const g of MATH_SYMBOL_GROUPS){
        const tab = makeBtn('blk-math-sym-tab', g.label, g.label, { group: g.id });
        if (g.id === activeGroup){ tab.classList.add('is-on'); tab.setAttribute('aria-pressed', 'true'); }
        tabs.appendChild(tab);
      }
      const g = MATH_SYMBOL_GROUPS.find(x => x.id === activeGroup) || MATH_SYMBOL_GROUPS[0];
      if (!g) return;
      for (const [glyph, tex] of g.items){
        grid.appendChild(makeBtn('blk-math-sym', glyph, tex, { tex }));
      }
    }
    renderSymbols();

    symSec.body.appendChild(panel);

    // Panel 3: matrix builder with row/column steppers and bracket styles.
    const matSec = makeSection('matrix', '矩阵');
    const matPanel = document.createElement('div');
    matPanel.className = 'blk-math-matrix';
    const matState = { rows: MATH_MATRIX_LIMITS.defaultRows, cols: MATH_MATRIX_LIMITS.defaultCols };

    const steppers = document.createElement('div');
    steppers.className = 'blk-math-steppers';
    const stepVals = {};
    const stepDefs = [
      { dim: 'rows', label: '行', aria: '矩阵行数' },
      { dim: 'cols', label: '列', aria: '矩阵列数' },
    ];
    stepDefs.forEach((def, i) => {
      if (i > 0){
        const x = document.createElement('span');
        x.className = 'blk-math-dim-x';
        x.setAttribute('aria-hidden', 'true');
        x.textContent = '×';
        steppers.appendChild(x);
      }
      const stp = document.createElement('div');
      stp.className = 'blk-math-stepper';
      stp.dataset.dim = def.dim;
      const dec = makeBtn('blk-math-step-btn', '−', '减少' + def.label, { step: def.dim, delta: -1 });
      dec.setAttribute('aria-label', '减少' + def.aria);
      const val = document.createElement('span');
      val.className = 'blk-math-step-val';
      val.dataset.stepVal = def.dim;
      val.textContent = String(matState[def.dim]);
      stepVals[def.dim] = val;
      const inc = makeBtn('blk-math-step-btn', '+', '增加' + def.label, { step: def.dim, delta: 1 });
      inc.setAttribute('aria-label', '增加' + def.aria);
      stp.appendChild(dec);
      stp.appendChild(val);
      stp.appendChild(inc);
      steppers.appendChild(stp);
    });
    matPanel.appendChild(steppers);

    const matStyles = document.createElement('div');
    matStyles.className = 'blk-math-mat-styles';
    for (const style of MATH_MATRIX_STYLES){
      const btn = makeBtn('blk-math-mat-style', style.glyph, '', { mat: style.id });
      matStyles.appendChild(btn);
    }
    matPanel.appendChild(matStyles);
    matSec.body.appendChild(matPanel);

    function renderMatrixState(){
      for (const def of stepDefs){
        const v = stepVals[def.dim];
        if (v) v.textContent = String(matState[def.dim]);
      }
      for (const style of MATH_MATRIX_STYLES){
        const btn = matStyles.querySelector('[data-mat="' + style.id + '"]');
        if (!btn) continue;
        const label = style.title + ' ' + matState.rows + '×' + matState.cols;
        btn.title = label;
        btn.setAttribute('aria-label', label);
      }
    }
    renderMatrixState();

    side.appendChild(tplSec.sec);
    side.appendChild(symSec.sec);
    side.appendChild(matSec.sec);

    // Editable fences at top-left and bottom-right; `$` count stays in sync.
    // One `$` converts the block to inline math, empty fences convert it to plain text.
    let fence = null;
    let fenceEnd = null;
    function syncFenceValues(v, source){
      if (fence && fence !== source) fence.value = v;
      if (fenceEnd && fenceEnd !== source) fenceEnd.value = v;
    }
    function makeFenceInput(cls, aria, title){
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'blk-math-fence' + (cls ? ' ' + cls : '');
      inp.value = '$$';
      inp.spellcheck = false;
      inp.autocomplete = 'off';
      inp.setAttribute('aria-label', aria);
      inp.title = title;
      inp.addEventListener('input', () => {
        if (closed) return;
        const v = inp.value.replace(/[\s\u00a0]+/g, '');
        if (v === '$'){
          closed = true;
          syncFenceValues('$', null);
          unbindDoc();
          closeSuggest();
          if (ctx.convertMathToInline) ctx.convertMathToInline(b, ta.value);
          return;
        }
        if (v === ''){
          closed = true;
          syncFenceValues('', null);
          unbindDoc();
          closeSuggest();
          if (ctx.convertMathToPlain) ctx.convertMathToPlain(b, ta.value);
          return;
        }
        if (v === '$$') syncFenceValues('$$', inp);
      });
      inp.addEventListener('blur', () => {
        if (closed || !inp.isConnected) return;
        const v = inp.value.replace(/[\s\u00a0]+/g, '');
        if (v !== '$$') syncFenceValues('$$', null);
      });
      inp.addEventListener('keydown', (ev) => {
        if (ctx.handleSelectAll && ctx.handleSelectAll(ev)) return;
        ev.stopPropagation();
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter'){ ev.preventDefault(); inp.blur(); }
        else if (ev.key === 'Escape'){ ev.preventDefault(); syncFenceValues('$$', null); inp.blur(); ta.focus(); }
      });
      return inp;
    }
    fence = makeFenceInput('', '公式左围栏', '编辑 $$ 围栏：删成一个 $ 降为行内公式（与右下围栏同步）');
    fenceEnd = makeFenceInput('blk-math-fence-end', '公式右围栏', '编辑 $$ 围栏：与左上围栏同步 $ 数量');

    const fenceRow = document.createElement('div');
    fenceRow.className = 'blk-math-fence-row';
    fenceRow.appendChild(fence);
    fenceRow.addEventListener('mousedown', (ev) => {
      if (ev.target === fence) return;
      ev.preventDefault();
      ev.stopPropagation();
      fence.focus();
      fence.setSelectionRange(fence.value.length, fence.value.length);
    });
    const divider = document.createElement('div');
    divider.className = 'blk-math-divider';
    divider.appendChild(fenceRow);
    divider.addEventListener('mousedown', (ev) => {
      if (ev.target.closest && ev.target.closest('input, button')) return;
      ev.preventDefault();
      ev.stopPropagation();
      closeSuggest();
      ta.focus();
    });
    const codeWrap = document.createElement('div');
    codeWrap.className = 'blk-math-code';
    codeWrap.appendChild(ta);
    codeWrap.appendChild(fenceEnd);
    main.appendChild(pv);
    main.appendChild(divider);
    main.appendChild(codeWrap);
    main.appendChild(err);

    /* Render preview and syntax error in a single KaTeX pass; inject caret marker while focused. */
    function renderPreview(tex){
      const focused = document.activeElement === ta;
      const caret = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
      const k = ctx.renderers && ctx.renderers.katex;
      let html = '';
      let errMsg = '';
      if (focused && k && typeof k.renderToString === 'function'){
        const built = buildCaretTex(tex, caret);
        if (built){
          try {
            html = k.renderToString(built.tex, { displayMode: true, throwOnError: true, strict: 'ignore', trust: true });
          } catch (e){ errMsg = formatMathError(e); }
        }
      }
      if (!html){
        const source = stripMathMeta(tex);
        let rendered = false;
        if (k && typeof k.renderToString === 'function'){
          try {
            html = k.renderToString(source, { displayMode: true, throwOnError: true, strict: 'ignore' });
            rendered = true;
            errMsg = '';
          } catch (e){
            if (!errMsg) errMsg = formatMathError(e);
          }
        }
        if (!rendered) html = renderMathHTML(source, true, ctx.renderers);
      }
      pv.innerHTML = html;
      pv.dataset.tex = tex;
      err.textContent = errMsg;
      err.hidden = !errMsg;
      box.classList.toggle('has-error', !!errMsg);
    }
    const syncCaret = () => {
      if (closed) return;
      if (document.activeElement !== ta) return;
      renderPreview(ta.value);
    };

    function onPreviewMouseDown(ev){
      if (closed) return;
      if (ev.button != null && ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      closeSuggest();
      ta.focus();
      const off = mapPreviewClickToCaret(ctx.renderers && ctx.renderers.katex, pv, ta.value, ev.clientX, ev.clientY, true);
      if (off != null) ta.setSelectionRange(off, off);
      syncCaret();
    }
    pv.addEventListener('mousedown', onPreviewMouseDown);

    // Command suggestion popover, anchored near the caret.
    const sug = document.createElement('div');
    sug.className = 'blk-math-suggest';
    sug.setAttribute('role', 'listbox');
    sug.setAttribute('aria-label', '命令补全');
    sug.hidden = true;
    main.appendChild(sug);
    work.appendChild(main);
    work.appendChild(side);

    /* Right-panel toggle; collapsing returns to the single-column layout. */
    const sideToggle = makeBtn('blk-math-side-toggle', '', '', { sideToggle: '1' });
    function applySideState(){
      work.classList.toggle('is-side-collapsed', !sideOpen);
      side.hidden = !sideOpen;
      sideToggle.textContent = sideOpen ? '›' : '‹';
      const label = sideOpen ? '收起模板与符号' : '展开模板与符号';
      sideToggle.title = label;
      sideToggle.setAttribute('aria-label', label);
      sideToggle.setAttribute('aria-expanded', sideOpen ? 'true' : 'false');
    }
    applySideState();
    sideToggle.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      sideOpen = !sideOpen;
      applySideState();
      ta.focus();
    });
    divider.appendChild(sideToggle);
    box.appendChild(work);
    card.appendChild(box);

    function unbindDoc(){
      if (onDocDown){
        document.removeEventListener('mousedown', onDocDown, true);
        onDocDown = null;
      }
    }
    // Collapse on outside pointerdown only; clicks inside the card keep the editor open.
    onDocDown = (ev) => {
      if (closed) return;
      if (card.contains(ev.target)){
        insidePointerUntil = Date.now() + 250;
        return;
      }
      suppressOpenUntil = Date.now() + 250;
      close();
    };
    document.addEventListener('mousedown', onDocDown, true);

    const live = () => {
      const tex = ta.value;
      if (ctx.updateMath) ctx.updateMath(b, tex, b.multiline !== false);
      else { b.tex = tex; b.dirty = true; }
      renderPreview(tex);
      if (ctx.refreshEqrefs) ctx.refreshEqrefs();
      changed = true;
      if (ctx.notifyUser) ctx.notifyUser();
      if (ctx.scheduleHistory) ctx.scheduleHistory('type');
    };

    const close = () => {
      if (closed) return;
      closed = true;
      unbindDoc();
      closeSuggest();
      pv.removeEventListener('mousedown', onPreviewMouseDown);
      // Remove the caret marker and restore plain rendering when closing.
      pv.innerHTML = renderMathHTML(stripMathMeta(ta.value), true, ctx.renderers);
      pv.dataset.tex = ta.value;
      card.insertBefore(pv, hint);
      card.classList.remove('is-editing');
      box.remove();
      hint.hidden = false;
      if (changed && ctx.commit) ctx.commit(b, 'type');
    };

    /* ---------- Command autocomplete ---------- */
    let sugItems = [];
    let sugIndex = 0;
    let sugToken = null;
    let sugOpen = false;
    const sugCache = new Map();

    function escHTML(s){
      return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function previewHTML(it){
      if (sugCache.has(it.key)) return sugCache.get(it.key);
      const k = ctx.renderers && ctx.renderers.katex;
      let html = '';
      if (k && typeof k.renderToString === 'function'){
        try {
          html = k.renderToString(it.previewTex, { displayMode: false, throwOnError: true, strict: 'ignore' });
        } catch (e){ html = ''; }
      }
      if (!html) html = '<span class="blk-math-sug-fallback">' + escHTML(it.key) + '</span>';
      sugCache.set(it.key, html);
      return html;
    }

    function closeSuggest(){
      sugOpen = false;
      sugItems = [];
      sugToken = null;
      sug.hidden = true;
      sug.innerHTML = '';
    }

    function positionSuggest(){
      const tr = ta.getBoundingClientRect();
      const mr = main.getBoundingClientRect();
      const cs = getComputedStyle(ta);
      const mirror = document.createElement('div');
      mirror.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;left:-9999px;top:0;box-sizing:border-box;white-space:pre-wrap;overflow-wrap:break-word;word-break:break-word;';
      mirror.style.width = ta.clientWidth + 'px';
      mirror.style.font = cs.font;
      mirror.style.padding = cs.padding;
      mirror.style.lineHeight = cs.lineHeight;
      mirror.style.letterSpacing = cs.letterSpacing;
      mirror.textContent = ta.value.slice(0, ta.selectionStart == null ? ta.value.length : ta.selectionStart);
      const marker = document.createElement('span');
      marker.textContent = '\u200b';
      mirror.appendChild(marker);
      document.body.appendChild(mirror);
      const lh = parseFloat(cs.lineHeight) || 17;
      const x = marker.offsetLeft - ta.scrollLeft - 8;
      const y = marker.offsetTop - ta.scrollTop + lh + 4;
      mirror.remove();
      const baseX = tr.left - mr.left + ta.clientLeft;
      const baseY = tr.top - mr.top + ta.clientTop;
      const left = Math.max(0, Math.min(baseX + x, Math.max(0, main.clientWidth - (sug.offsetWidth || 200))));
      sug.style.left = left + 'px';
      sug.style.top = Math.max(0, baseY + y) + 'px';
    }

    function renderSuggest(){
      if (!sugItems.length){ closeSuggest(); return; }
      sug.innerHTML = '';
      sugItems.forEach((it, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'blk-math-sug' + (i === sugIndex ? ' is-on' : '');
        btn.dataset.sugIndex = String(i);
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', i === sugIndex ? 'true' : 'false');
        btn.title = '\\' + it.key;
        const p = document.createElement('span');
        p.className = 'blk-math-sug-pv';
        p.innerHTML = previewHTML(it);
        const k = document.createElement('span');
        k.className = 'blk-math-sug-key';
        k.textContent = '\\' + it.key;
        btn.appendChild(p);
        btn.appendChild(k);
        sug.appendChild(btn);
      });
      sug.hidden = false;
      sugOpen = true;
      positionSuggest();
    }

    function updateSuggest(){
      if (closed) return;
      const caret = ta.selectionEnd == null ? ta.value.length : ta.selectionEnd;
      const tok = commandTokenAt(ta.value, caret);
      if (!tok){ closeSuggest(); return; }
      const items = matchCommands(tok.prefix, 10);
      if (!items.length){ closeSuggest(); return; }
      sugToken = tok;
      sugItems = items;
      sugIndex = 0;
      renderSuggest();
    }

    function applySuggest(item){
      if (!item || !sugToken) return;
      const tok = sugToken;
      const end = ta.selectionEnd == null ? tok.start + 1 + tok.prefix.length : ta.selectionEnd;
      closeSuggest();
      ta.setRangeText(item.tex, tok.start, end, 'end');
      let caret = tok.start + item.tex.length;
      if (item.slot != null) caret = tok.start + item.slot;
      ta.setSelectionRange(caret, caret);
      ta.focus();
      live();
    }

    function insertAtCaret(text){
      closeSuggest();
      const start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
      const end = ta.selectionEnd == null ? start : ta.selectionEnd;
      ta.setRangeText(text, start, end, 'end');
      // Templates and slotted symbols place the caret inside the first `{}`.
      let caret = start + text.length;
      const rel = text.indexOf('{}');
      if (rel >= 0) caret = start + rel + 1;
      ta.setSelectionRange(caret, caret);
      ta.focus();
      live();
    }

    ta.addEventListener('input', () => {
      live();
      updateSuggest();
    });
    ta.addEventListener('click', () => { updateSuggest(); syncCaret(); });
    ta.addEventListener('keyup', () => { if (!sugOpen) syncCaret(); });
    ta.addEventListener('select', () => syncCaret());
    ta.addEventListener('mouseup', () => syncCaret());
    ta.addEventListener('focus', () => syncCaret());
    ta.addEventListener('blur', () => { if (!closed) renderPreview(ta.value); });
    ta.addEventListener('keydown', (ev) => {
      if (ctx.handleSelectAll && ctx.handleSelectAll(ev)) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      if (sugOpen && !ev.ctrlKey && !ev.metaKey && !ev.altKey){
        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp'){
          ev.preventDefault();
          ev.stopPropagation();
          const n = sugItems.length;
          if (n) sugIndex = (sugIndex + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n;
          renderSuggest();
          return;
        }
        if ((ev.key === 'Enter' && !ev.shiftKey) || (ev.key === 'Tab' && !ev.shiftKey)){
          ev.preventDefault();
          ev.stopPropagation();
          applySuggest(sugItems[sugIndex]);
          return;
        }
        if (ev.key === 'Escape'){
          ev.preventDefault();
          ev.stopPropagation();
          closeSuggest();
          return;
        }
        if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'Home' || ev.key === 'End') closeSuggest();
      }
      if (ev.key === 'Escape' || (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey))){
        ev.preventDefault();
        ev.stopPropagation();
        close();
        return;
      }
      if (ev.key === 'Tab' && !ev.ctrlKey && !ev.metaKey && !ev.altKey){
        ev.preventDefault();
        ev.stopPropagation();
        const pos = findSlot(ta.value, ta.selectionStart, ev.shiftKey ? -1 : 1);
        if (pos != null){ ta.setSelectionRange(pos, pos); syncCaret(); }
        return;
      }
      ev.stopPropagation();
    });

    // Apply a suggestion on click; mousedown is prevented to keep textarea focus.
    sug.addEventListener('click', (ev) => {
      const btn = ev.target.closest && ev.target.closest('button');
      if (!btn) return;
      applySuggest(sugItems[Number(btn.dataset.sugIndex)]);
    });

    // Keep textarea focus on side-panel buttons and non-input main areas (preview, blank space).
    box.addEventListener('mousedown', (ev) => {
      if (ev.target.closest && ev.target.closest('button')){ ev.preventDefault(); return; }
      if (ev.target.closest && ev.target.closest('input, textarea, select, a')) return;
      if (ev.target.closest && ev.target.closest('.blk-math-main')){
        ev.preventDefault();
        ta.focus();
      }
    });
    side.addEventListener('click', (ev) => {
      const btn = ev.target.closest && ev.target.closest('button');
      if (!btn) return;
      if (btn.dataset.tpl){
        const tpl = MATH_TEMPLATES.find(x => x.id === btn.dataset.tpl);
        if (tpl) insertAtCaret(tpl.tex);
        return;
      }
      if (btn.dataset.step){
        const dim = btn.dataset.step;
        const delta = Number(btn.dataset.delta) || 0;
        const lim = MATH_MATRIX_LIMITS;
        matState[dim] = Math.max(lim.min, Math.min(lim.max, matState[dim] + delta));
        renderMatrixState();
        ta.focus();
        return;
      }
      if (btn.dataset.mat){
        const style = MATH_MATRIX_STYLES.find(x => x.id === btn.dataset.mat);
        if (style) insertAtCaret(buildMatrixTex(matState.rows, matState.cols, style.id));
        return;
      }
      if (btn.dataset.group){
        activeGroup = btn.dataset.group;
        renderSymbols();
        ta.focus();
        return;
      }
      if (btn.dataset.tex){
        insertAtCaret(symbolInsertText(btn.dataset.tex));
      }
    });

    // Close only when focus leaves the whole math card.
    box.addEventListener('focusout', (ev) => {
      if (closed) return;
      const next = ev.relatedTarget;
      if (next && card.contains(next)) return;
      if (!next){
        setTimeout(() => {
          if (closed) return;
          if (Date.now() < insidePointerUntil) return;
          const ae = document.activeElement;
          if (ae && card.contains(ae)) return;
          suppressOpenUntil = Date.now() + 250;
          close();
        }, 0);
        return;
      }
      suppressOpenUntil = Date.now() + 250;
      close();
    });

    ta.focus();
    const startCaret = initialCaret == null
      ? ta.value.length
      : Math.max(0, Math.min(ta.value.length, initialCaret));
    ta.setSelectionRange(startCaret, startCaret);
    renderPreview(ta.value);
  });
  return wrap;
}