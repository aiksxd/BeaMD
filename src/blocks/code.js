/* ======================================================
   BeaMD · blocks/code.js — 围栏代码块（独立 textarea）
   ------------------------------------------------------
   代码块不进 contenteditable：保留缩进、Tab 插两个空格、高度自适应。
   顶栏是可直接编辑的围栏标记：选中时显示 ```lang，修改语言实时写回；
   删掉多余反引号（<3 个）时降级为行内代码（0 个则为普通段落）。
   ====================================================== */

const FENCE = '```';

import { makeCopyButton } from '../dom/copy-button.js';
import { highlightCodeHTML } from '../features/code-highlight.js';

export function autosizeCode(ta){
  if (!ta) return;
  ta.style.height = 'auto';
  ta.style.height = Math.max(38, ta.scrollHeight) + 'px';
}

/** Refresh the highlighted layer behind a code textarea and sync its scroll offset. */
export function refreshCodeHighlight(ta, lang, renderers){
  if (!ta || !ta.closest) return;
  const box = ta.closest('.blk-code-wrap');
  const codeEl = box && box.querySelector('.blk-code-hl code');
  if (!codeEl) return;
  codeEl.innerHTML = highlightCodeHTML(ta.value, lang, renderers && renderers.hljs);
  const pre = codeEl.parentElement;
  if (pre) pre.style.transform = 'translate(' + (-ta.scrollLeft || 0) + 'px,' + (-ta.scrollTop || 0) + 'px)';
}

/** Parse fence input: `ticks` is the leading backtick count, `lang` the trimmed language name. */
function parseFenceInput(raw){
  const s = String(raw == null ? '' : raw).replace(/\u00a0/g, ' ').replace(/^\s+/, '');
  const m = /^(`*)([\s\S]*)$/.exec(s);
  const ticks = m ? m[1].length : 0;
  const rest = m ? m[2] : s;
  return { ticks, lang: rest.replace(/[`\s]+/g, '') };
}

export function buildCodeBlockView(ctx, b){
  const wrap = document.createElement('div');
  wrap.className = 'blk blk-code';
  wrap.dataset.id = b.id;
  wrap.dataset.blockType = 'code';
  wrap.appendChild(ctx.gutter(b));

  const box = document.createElement('div');
  box.className = 'blk-code-wrap';
  const head = document.createElement('div');
  head.className = 'blk-code-head';

  const lang = document.createElement('input');
  lang.type = 'text';
  lang.className = 'blk-code-lang';
  lang.value = b.lang || '';
  lang.placeholder = 'text';
  lang.spellcheck = false;
  lang.autocomplete = 'off';
  lang.setAttribute('aria-label', '代码类型');
  lang.title = '点击编辑围栏 ```语言';
  const editable = ctx.mode() === 'edit';
  lang.readOnly = !editable;
  lang.tabIndex = editable ? 0 : -1;

  let origLang = b.lang || '';
  let origDirty = !!b.dirty;
  let changed = false;
  let markerMode = false;
  let degraded = false;
  let selEditMarker = false;

  // While selected in block edit chrome, show the ```lang fence without stealing focus.
  function syncSelEditMarker(){
    if (degraded || ctx.mode() !== 'edit') return;
    if (selEditMarker && !markerMode){
      lang.value = FENCE + (b.lang || '');
      lang.classList.add('is-marker');
    } else if (!markerMode){
      lang.classList.remove('is-marker');
      lang.value = b.lang || '';
    }
  }
  wrap.addEventListener('bmd-select-edit', (ev) => {
    selEditMarker = !!(ev.detail && ev.detail.on);
    syncSelEditMarker();
  });

  lang.addEventListener('focus', () => {
    if (ctx.mode() !== 'edit' || degraded || markerMode) return;
    markerMode = true;
    origLang = b.lang || '';
    origDirty = !!b.dirty;
    lang.value = FENCE + (b.lang || '');
    lang.classList.add('is-marker');
    // Language selection: typing replaces it; ←/Home allows deleting backticks to downgrade.
    try { lang.setSelectionRange(FENCE.length, lang.value.length); } catch (err){/* Ignore. */}
  });

  lang.addEventListener('input', () => {
    if (ctx.mode() !== 'edit' || degraded) return;
    const parsed = parseFenceInput(lang.value);
    if (parsed.ticks < 2){
      degraded = true;
      const mode = parsed.ticks >= 1 ? 'inline' : 'plain';
      if (typeof ctx.degradeCode === 'function') ctx.degradeCode(b, mode);
      return;
    }
    // Two backticks left: wait before downgrading, in case the user deletes to one (inline) or blurs.
    if (parsed.ticks === 2) return;
    const next = parsed.lang;
    if (next === (b.lang || '')) return;
    b.lang = next;
    b.dirty = true;
    changed = true;
    refresh();
    ctx.notifyUser();
  });

  lang.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter'){
      e.preventDefault();
      e.stopPropagation();
      lang.blur();
      return;
    }
    if (e.key === 'Escape'){
      e.preventDefault();
      e.stopPropagation();
      if (markerMode && lang.value !== FENCE + origLang){
        b.lang = origLang;
        b.dirty = origDirty;
        changed = false;
        ctx.notifyUser();
      }
      markerMode = false;
      lang.classList.remove('is-marker');
      lang.value = origLang;
      refresh();
      lang.blur();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key || '').toLowerCase() === 'z') e.stopPropagation();
  });

  lang.addEventListener('blur', () => {
    if (degraded || !lang.isConnected) return;
    if (ctx.mode() !== 'edit'){
      markerMode = false;
      lang.classList.remove('is-marker');
      lang.value = b.lang || '';
      return;
    }
    if (markerMode){
      const parsed = parseFenceInput(lang.value);
      if (parsed.ticks < 3){
        degraded = true;
        if (typeof ctx.degradeCode === 'function') ctx.degradeCode(b, parsed.ticks >= 1 ? 'inline' : 'plain');
        return;
      }
      markerMode = false;
      lang.classList.remove('is-marker');
      lang.value = b.lang || '';
    } else {
      lang.value = b.lang || '';
    }
    if (changed){
      // Language is discrete: commit each change as its own history step.
      ctx.commit(b, 'structure');
      origLang = b.lang || '';
      origDirty = !!b.dirty;
      changed = false;
    }
  });

  head.appendChild(lang);
  head.appendChild(makeCopyButton({
    getText: () => (b.code == null ? '' : String(b.code)),
    title: '复制代码',
    cls: 'blk-code-copy',
  }));
  // Clicking anywhere in the header focuses the language input (covers padding/child hits).
  head.addEventListener('mousedown', (e) => {
    if (e.target === lang || (e.target.closest && e.target.closest('.blk-copy-btn')) || (ctx.mode && ctx.mode() !== 'edit')) return;
    e.preventDefault();
    lang.focus();
  });

  const body = document.createElement('div');
  body.className = 'blk-code-body';
  const hl = document.createElement('div');
  hl.className = 'blk-code-hl';
  hl.setAttribute('aria-hidden', 'true');
  const hlPre = document.createElement('pre');
  hlPre.className = 'blk-code-hl-pre';
  const hlCode = document.createElement('code');
  hlCode.className = 'hljs';
  hlPre.appendChild(hlCode);
  hl.appendChild(hlPre);

  const ta = document.createElement('textarea');
  ta.className = 'blk-code-ta';
  ta.spellcheck = false;
  ta.value = b.code == null ? '' : String(b.code);
  ta.readOnly = !editable;
  ta.setAttribute('aria-label', '代码块');
  ta.placeholder = '在这里写代码…';

  function refresh(){
    refreshCodeHighlight(ta, b.lang || '', ctx.renderers);
  }
  function syncScroll(){
    hlPre.style.transform = 'translate(' + (-ta.scrollLeft || 0) + 'px,' + (-ta.scrollTop || 0) + 'px)';
  }
  ta.addEventListener('scroll', syncScroll);
  ta.addEventListener('compositionstart', () => box.classList.add('is-composing'));
  ta.addEventListener('compositionend', () => {
    box.classList.remove('is-composing');
    refresh();
  });

  body.appendChild(hl);
  body.appendChild(ta);
  box.appendChild(head);
  box.appendChild(body);
  wrap.appendChild(box);
  refresh();
  requestAnimationFrame(() => autosizeCode(ta));
  return wrap;
}