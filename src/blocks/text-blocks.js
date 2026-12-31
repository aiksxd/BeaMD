/* ======================================================
   BeaMD · blocks/text-blocks.js — 文本类块 DOM（IR 风格）
   ------------------------------------------------------
   paragraph / heading / list / task / quote / hr。
   激活块（active）时用 markers=true 渲染行内标记，并在正文可编辑区
   开头放入可实时编辑的块级 Markdown 标记（## / - / 1. / - [ ] / >）；
   失焦/阅读态标记不进入 DOM，块级样式由独立装饰承担。
   事件全部由 editor 委托处理。
   ====================================================== */

import { parseInline } from '../core/inline-parser.js';
import { inlineToDOM } from '../dom/inline-view.js';

function textNodesFor(b){
  return Array.isArray(b.inlines) ? b.inlines : parseInline(b.md || '');
}

export function quoteDepth(b){
  return Math.max(1, Number(b && b.depth) || 1);
}

/** Quote nesting depth → indentation and alternating a/b color tokens. */
export function applyQuoteChrome(wrap, b){
  if (!wrap) return;
  wrap.classList.remove('blk-quote-tone-a', 'blk-quote-tone-b');
  if (!b || b.type !== 'quote'){
    wrap.style.removeProperty('--mde-quote-depth');
    return;
  }
  const depth = quoteDepth(b);
  wrap.classList.add(depth % 2 === 1 ? 'blk-quote-tone-a' : 'blk-quote-tone-b');
  wrap.style.setProperty('--mde-quote-depth', String(depth));
  wrap.dataset.quoteDepth = String(depth);
}

/** Editable block-level Markdown marker while active (including trailing space). */
export function blockMarkerText(b){
  if (b.type === 'heading') return '#'.repeat(Math.max(1, Math.min(6, b.level || 1))) + ' ';
  if (b.type === 'list') return (b.marker || (b.ordered ? '1.' : '-')) + ' ';
  if (b.type === 'task') return (b.marker || '-') + ' [' + (b.checked ? 'x' : ' ') + '] ';
  if (b.type === 'quote') return '> '.repeat(quoteDepth(b));
  return '';
}

function makeTextEl(b, active, renderers, resolveEqref){
  const t = document.createElement('span');
  t.className = 'blk-text';
  t.spellcheck = false;
  t.contentEditable = 'false';
  if (active){
    const mkText = blockMarkerText(b);
    if (mkText){
      const mk = document.createElement('span');
      mk.className = 'blk-mk';
      mk.dataset.blockMk = '1';
      mk.textContent = mkText;
      t.appendChild(mk);
    }
  }
  t.appendChild(inlineToDOM(textNodesFor(b), { markers: active, renderers, resolveEqref }));
  return t;
}

export function buildTextBlockView(ctx, b, olNum){
  const active = ctx.active(b);
  const wrap = document.createElement('div');
  wrap.className = 'blk blk-' + b.type;
  if (b.type === 'heading') wrap.classList.add('blk-h' + Math.max(1, Math.min(6, b.level || 1)));
  if (b.type === 'task' && b.checked) wrap.classList.add('is-done');
  if ((b.type === 'list' || b.type === 'task') && (b.indent || 0) > 0){
    wrap.style.setProperty('--mde-list-indent', ((b.indent || 0) * 0.55) + 'em');
  }
  if (active) wrap.classList.add('is-active');
  applyQuoteChrome(wrap, b);
  wrap.dataset.id = b.id;
  wrap.dataset.blockType = b.type;
  wrap.appendChild(ctx.gutter(b));

  const textEl = makeTextEl(b, active, ctx.renderers, ctx.resolveEqref);
  let host;

  if (b.type === 'heading'){
    const lvl = Math.max(1, Math.min(6, b.level || 1));
    host = document.createElement('h' + lvl);
    host.className = 'blk-h';
    host.appendChild(textEl);
  } else if (b.type === 'list'){
    host = document.createElement('div');
    host.className = 'blk-li';
    if (!active){
      const bu = document.createElement('span');
      bu.className = b.ordered ? 'blk-olnum' : 'blk-bullet';
      bu.textContent = b.ordered ? ((olNum || 1) + '.') : '•';
      host.appendChild(bu);
    }
    host.appendChild(textEl);
  } else if (b.type === 'task'){
    host = document.createElement('div');
    host.className = 'blk-li blk-task';
    if (!active){
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!b.checked;
      cb.tabIndex = -1;
      cb.disabled = ctx.mode() !== 'edit';
      cb.dataset.role = 'task-check';
      cb.setAttribute('aria-label', '切换任务完成状态');
      host.appendChild(cb);
    }
    host.appendChild(textEl);
  } else if (b.type === 'quote'){
    host = document.createElement('blockquote');
    host.className = 'blk-quote-inner';
    host.appendChild(textEl);
  } else {
    host = document.createElement('p');
    host.className = 'blk-p';
    host.appendChild(textEl);
  }
  wrap.appendChild(host);
  return wrap;
}

export function buildHrBlockView(ctx, b){
  const wrap = document.createElement('div');
  wrap.className = 'blk blk-hrblock';
  wrap.dataset.id = b.id;
  wrap.dataset.blockType = 'hr';
  wrap.appendChild(ctx.gutter(b));
  const hr = document.createElement('hr');
  hr.className = 'blk-hr';
  wrap.appendChild(hr);
  return wrap;
}