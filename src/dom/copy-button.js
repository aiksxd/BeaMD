/* ======================================================
   BeaMD · dom/copy-button.js — 公式块 / 代码块右上角复制按钮
   ------------------------------------------------------
   统一的内联 SVG 按钮：点击复制 getText() 返回的源码/代码文本，
   成功后图标短暂切换为 ✓ 提示；不触发外层块的点击/聚焦逻辑。
   ====================================================== */

import { uiIconSVG } from './block-icons.js';

export async function copyTextToClipboard(text){
  const s = text == null ? '' : String(text);
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function'){
      await navigator.clipboard.writeText(s);
      return true;
    }
  } catch (e){/* Fall back to execCommand. */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return !!ok;
  } catch (e){
    return false;
  }
}

/**
 * Create a top-right copy SVG button.
 * @param {{ getText: () => string, title?: string, cls?: string }} opts
 */
export function makeCopyButton(opts){
  const o = opts || {};
  const baseTitle = o.title || '复制';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'blk-copy-btn' + (o.cls ? ' ' + o.cls : '');
  btn.title = baseTitle;
  btn.setAttribute('aria-label', baseTitle);
  btn.innerHTML = uiIconSVG('copy', 'blk-copy-icon');
  let timer = 0;
  let touchStart = null;
  async function doCopy(){
    let ok = false;
    try {
      const text = typeof o.getText === 'function' ? o.getText() : '';
      ok = await copyTextToClipboard(text);
    } catch (err){ ok = false; }
    btn.classList.toggle('is-copied', ok);
    btn.innerHTML = uiIconSVG(ok ? 'check' : 'copy', 'blk-copy-icon');
    btn.title = ok ? '已复制' : '复制失败';
    btn.setAttribute('aria-label', ok ? '已复制' : '复制失败');
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (!btn.isConnected) return;
      btn.classList.remove('is-copied');
      btn.innerHTML = uiIconSVG('copy', 'blk-copy-icon');
      btn.title = baseTitle;
      btn.setAttribute('aria-label', baseTitle);
    }, 1200);
  }
  btn.addEventListener('touchstart', (e) => {
    const t = e.touches && e.touches.length === 1 ? e.touches[0] : null;
    touchStart = t ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  // Touch taps run directly on touchend so a surrounding mousedown capture handler
  // cannot replace the button before the browser synthesizes a click.
  btn.addEventListener('touchend', (e) => {
    const st = touchStart;
    touchStart = null;
    if (!st) return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t || Math.abs(t.clientX - st.x) > 10 || Math.abs(t.clientY - st.y) > 10) return;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    doCopy();
  }, { passive: false });
  btn.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    doCopy();
  });
  return btn;
}