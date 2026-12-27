/**
 * Snapshot-based undo/redo history with time-window coalescing.
 * Capture and restore are supplied by the host; only `type` edits coalesce by default.
 */

/** Kind → coalescing window in milliseconds. Unlisted kinds create separate steps. */
export const COALESCE_KINDS = {
  type: 600,
};

export function createHistory(options){
  const opts = options || {};
  const limit = Math.max(2, opts.limit || 120);
  const capture = opts.capture;
  const restore = opts.restore;
  const now = opts.now || (() => Date.now());
  const keyOf = opts.key || ((snap) => JSON.stringify(snap));
  const coalesceTable = opts.coalesce || COALESCE_KINDS;

  let stack = [];
  let keys = [];
  let index = -1;
  let lastKind = '';
  let lastTime = 0;

  function reset(){
    stack = [capture()];
    keys = [keyOf(stack[0])];
    index = 0;
    lastKind = '';
    lastTime = 0;
    return stack[index];
  }

  function push(kind, label){
    const k = kind || 'edit';
    const snap = capture();
    const key = keyOf(snap);
    if (index >= 0 && keys[index] === key) return false;

    const t = now();
    const win = coalesceTable[k];
    if (win > 0 && lastKind === k && index === stack.length - 1 && index >= 0 && (t - lastTime) <= win){
      stack[index] = snap;
      keys[index] = key;
      lastTime = t;
      return true;
    }

    stack.length = index + 1;
    keys.length = index + 1;
    stack.push(snap);
    keys.push(key);
    if (stack.length > limit){
      stack.shift();
      keys.shift();
    }
    index = stack.length - 1;
    lastKind = k;
    lastTime = t;
    return true;
  }

  function undo(){
    if (index <= 0) return false;
    index--;
    restore(stack[index]);
    lastKind = '';
    return true;
  }

  function redo(){
    if (index >= stack.length - 1) return false;
    index++;
    restore(stack[index]);
    lastKind = '';
    return true;
  }

  return {
    reset, push, undo, redo,
    canUndo: () => index > 0,
    canRedo: () => index < stack.length - 1,
    size: () => stack.length,
    position: () => index,
  };
}