/* ======================================================
   BeaMD · blocks/excalidraw.js — ```excalidraw 嵌入块（M1 占位预览）
   ------------------------------------------------------
   M4 接入兼容适配器：只读预览遮罩 ↔ 点击进入 Excalidraw 编辑 ↔
   退出回写 scene JSON。当前只显示场景摘要/错误，保证文档可完整往返。
   ====================================================== */

export function buildExcalidrawBlockView(ctx, b){
  const wrap = document.createElement('div');
  wrap.className = 'blk blk-exblock';
  wrap.dataset.id = b.id;
  wrap.dataset.blockType = 'excalidraw';
  wrap.appendChild(ctx.gutter(b));

  const box = document.createElement('div');
  box.className = 'blk-ex-wrap';
  const head = document.createElement('div');
  head.className = 'blk-ex-head';
  head.textContent = 'excalidraw · 嵌入块';
  const body = document.createElement('div');
  body.className = 'blk-ex-body';
  if (b.sceneError){
    body.textContent = '场景 JSON 解析失败：' + b.sceneError + '（原文已保留，不丢数据）';
    body.classList.add('is-error');
  } else if (b.scene && typeof b.scene === 'object'){
    const els = Array.isArray(b.scene.elements) ? b.scene.elements.length : 0;
    body.textContent = `type=${b.scene.type || 'excalidraw'} · version=${b.scene.version || 2} · ${els} 个元素 · 只读占位（M4 挂载真实画布）`;
  } else {
    body.textContent = '空场景 · 只读占位（M4 挂载真实画布）';
  }
  box.appendChild(head);
  box.appendChild(body);
  wrap.appendChild(box);
  return wrap;
}