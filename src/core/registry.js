/**
 * Data-driven editor tables: block labels, input rules, and slash commands.
 * Keep lookup data here instead of scattering branches through the DOM layer.
 */

export const BLOCK_TYPE_LABELS = {
  paragraph: '正文',
  heading: '标题',
  list: '列表',
  task: '任务',
  quote: '引用',
  code: '代码块',
  'math-block': '公式块',
  table: '表格',
  excalidraw: 'Excalidraw 画板',
  hr: '分隔线',
  'html-raw': '原始 HTML',
};

/** Prefix rules that convert a text block on its trailing space. */
export const INPUT_RULES = [
  { id: 'heading', re: /^(#{1,6})[ \t]$/, apply(m){ return { type: 'heading', extra: { level: m[1].length }, md: '' }; } },
  { id: 'task', re: /^[-*+][ \t]\[([ xX])\][ \t]$/, apply(m){ return { type: 'task', extra: { marker: '-', checked: m[1].toLowerCase() === 'x', indent: 0 }, md: '' }; } },
  { id: 'unordered-list', re: /^[-*+][ \t]$/, apply(){ return { type: 'list', extra: { marker: '-', ordered: false, indent: 0 }, md: '' }; } },
  { id: 'ordered-list', re: /^(\d+)[.)][ \t]$/, apply(m){ return { type: 'list', extra: { marker: m[1] + '.', ordered: true, indent: 0 }, md: '' }; } },
  { id: 'quote', re: /^>[ \t]$/, apply(){ return { type: 'quote', extra: {}, md: '' }; } },
  { id: 'math-block', re: /^\$\$[ \t]$/, apply(){ return { type: 'math-block', extra: { tex: '', multiline: true }, md: null }; } },
];

/** Match the current text against prefix rules; returns null when none match. */
export function matchInputRule(md){
  const s = md == null ? '' : String(md);
  for (const rule of INPUT_RULES){
    const m = rule.re.exec(s);
    if (m){ const r = rule.apply(m); return { id: rule.id, type: r.type, extra: r.extra || {}, md: r.md }; }
  }
  return null;
}

/** Slash-command palette entries. */
export const SLASH_COMMANDS = [
  { id: 'heading1', group: '基础', label: '一级标题', hint: '# ', badge: 'H1' },
  { id: 'heading2', group: '基础', label: '二级标题', hint: '## ', badge: 'H2' },
  { id: 'heading3', group: '基础', label: '三级标题', hint: '### ', badge: 'H3' },
  { id: 'paragraph', group: '基础', label: '正文段落', hint: '普通文本', badge: '¶' },
  { id: 'unordered-list', group: '列表', label: '无序列表', hint: '- ', badge: '•' },
  { id: 'ordered-list', group: '列表', label: '有序列表', hint: '1. ', badge: '1.' },
  { id: 'task', group: '列表', label: '任务清单', hint: '- [ ] ', badge: '☐' },
  { id: 'quote', group: '块', label: '引用', hint: '> ', badge: '❝' },
  { id: 'table', group: '插入', label: '表格', hint: 'GFM 表格（支持增删行列）', badge: '▦' },
  { id: 'math-block', group: '插入', label: '块级公式', hint: '$$ … $$', badge: '∑' },
  { id: 'code', group: '插入', label: '代码块', hint: '``` 围栏', badge: '</>' },
  { id: 'hr', group: '插入', label: '分隔线', hint: '---', badge: '—' },
  { id: 'excalidraw', group: '插入', label: 'Excalidraw 画板', hint: '```excalidraw 围栏', badge: '✎' },
];

/** Filter slash commands by label, hint, or id substring. */
export function filterSlashCommands(query){
  const q = String(query || '').trim().toLowerCase();
  if (!q) return SLASH_COMMANDS.slice();
  return SLASH_COMMANDS.filter(c => c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q) || c.id.includes(q));
}