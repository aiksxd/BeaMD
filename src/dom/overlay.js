/* ======================================================
   BeaMD · dom/overlay.js — 浮层菜单（块操作 / 斜杠命令）
   ------------------------------------------------------
   不进入文档流；同一时刻只存在一个浮层。键盘上下/回车由编辑器
   在输入框 keydown 中调用 move()/pick() 驱动。
   ====================================================== */

let current = null;

export function closePopup(){
  if (!current) return;
  current.el.remove();
  document.removeEventListener('mousedown', current.onDocDown, true);
  current = null;
}

export function getPopup(){ return current; }

/**
 * @param {object} o
 * @param {Element} [o.anchorEl] Positioning anchor element
 * @param {DOMRect} [o.rect]    Explicit rectangle override
 * @param {string} [o.title]
 * @param {Array} o.items  [{label, badge, hint, run, danger, sep}]
 * @param {Function} [o.onPick] Shared click callback; per-item `item.run` is also supported
 * @param {string} [o.className]
 * @param {number} [o.activeIndex]
 */
export function openPopupMenu(o){
  closePopup();
  const wrap = document.createElement('div');
  wrap.className = 'mde-pop ' + (o.className || '');
  wrap.setAttribute('role', 'listbox');
  if (o.title){
    const t = document.createElement('div');
    t.className = 'mde-pop-title';
    t.textContent = o.title;
    wrap.appendChild(t);
  }
  const selectable = [];
  for (const it of o.items || []){
    if (!it) continue;
    if (it.sep){
      const d = document.createElement('div');
      d.className = 'mde-pop-sep';
      wrap.appendChild(d);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mde-pop-item' + (it.danger ? ' is-danger' : '');
    btn.setAttribute('role', 'option');
    const ic = document.createElement('span');
    ic.className = 'mde-pop-ic';
    ic.textContent = it.badge || '';
    const lb = document.createElement('span');
    lb.className = 'mde-pop-label';
    lb.textContent = it.label || '';
    btn.appendChild(ic);
    btn.appendChild(lb);
    if (it.hint){
      const hint = document.createElement('span');
      hint.className = 'mde-pop-hint';
      hint.textContent = it.hint;
      btn.appendChild(hint);
    }
    const run = typeof it.run === 'function' ? it.run : null;
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closePopup();
      if (o.onPick) o.onPick(it);
      else if (run) run(it);
    });
    wrap.appendChild(btn);
    selectable.push({ item: it, el: btn });
  }
  document.body.appendChild(wrap);

  const rect = o.rect || (o.anchorEl ? o.anchorEl.getBoundingClientRect() : null);
  if (rect){
    const left = Math.min(window.innerWidth - (wrap.offsetWidth || 220) - 8, Math.max(8, rect.left));
    const below = rect.bottom + 6;
    const top = below + wrap.offsetHeight > window.innerHeight - 8 ? Math.max(8, rect.top - wrap.offsetHeight - 6) : below;
    wrap.style.left = left + 'px';
    wrap.style.top = top + 'px';
  } else {
    wrap.style.left = '8px';
    wrap.style.top = '8px';
  }

  const menu = {
    el: wrap,
    selectable,
    index: Math.max(0, Math.min(selectable.length - 1, o.activeIndex || 0)),
    onDocDown(e){
      if (!wrap.contains(e.target)) closePopup();
    },
    paint(){
      selectable.forEach((s, i) => s.el.classList.toggle('is-active', i === menu.index));
      const cur = selectable[menu.index];
      if (cur && cur.el.scrollIntoView) cur.el.scrollIntoView({ block: 'nearest' });
    },
    move(delta){
      if (!selectable.length) return;
      menu.index = (menu.index + delta + selectable.length) % selectable.length;
      menu.paint();
    },
    pick(i){
      const cur = selectable[i == null ? menu.index : i];
      if (!cur) return;
      closePopup();
      if (typeof o.onPick === 'function') o.onPick(cur.item);
      else if (typeof cur.item.run === 'function') cur.item.run(cur.item);
    },
  };
  document.addEventListener('mousedown', menu.onDocDown, true);
  current = menu;
  menu.paint();
  return menu;
}