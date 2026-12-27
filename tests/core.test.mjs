import test from 'node:test';
import assert from 'node:assert/strict';
import * as BeaMD from '../src/index.js';
import { parseDoc, reparseBlock } from '../src/core/block-parser.js';
import { serializeDoc, serializeBlock } from '../src/core/serializer.js';
import { parseInline, serializeInline } from '../src/core/inline-parser.js';
import { mkBlock } from '../src/core/model.js';
import { createHistory } from '../src/core/history.js';
import { tableToGrid, insertTableRow, deleteTableCol, pasteTableTSV, transposeTable } from '../src/core/table-ops.js';
import { parseMathMeta, buildMathIndex, resolveEqref, addFormulaTag, planRenumberTags } from '../src/features/math-numbering.js';
import { cleanMathWithMap, sourceOffsetForClean, buildCaretTex, mathCaretCandidates, CARET_MARKER_CLASS } from '../src/features/math-caret.js';
import { highlightCodeHTML, resolveCodeLanguage } from '../src/features/code-highlight.js';

const SAMPLE = `# BeaMD

段落含 **粗体**、\`行内代码\`、$a^2+b^2$ 与引用 \\eqref{eq:e}。

> 外层引用
> > 嵌套引用

- 列表甲
- 列表乙

1. 有序一
2. 有序二

- [ ] 未完成
- [x] 已完成

| 名称 | 值 |
| :--- | ---: |
| 甲 | $\\frac{1}{2}$ |

\`\`\`js
const answer = 42;
\`\`\`

$$
E = mc^2 \\tag{1} \\label{eq:e}
$$

\`\`\`excalidraw
{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}
\`\`\`

---
`;

test('入口导出与版本', () => {
  assert.equal(BeaMD.VERSION, '0.2.0');
  assert.equal(typeof BeaMD.createEditor, 'function');
  assert.equal(typeof BeaMD.parseDoc, 'function');
  assert.equal(typeof BeaMD.tableOps.insertTableRow, 'function');
});

test('综合文档逐字节往返', () => {
  const doc = parseDoc(SAMPLE);
  assert.ok(doc.blocks.length >= 9);
  assert.equal(serializeDoc(doc), SAMPLE);
});

test('未修改块保留原始切片，修改块规范化重建', () => {
  const doc = parseDoc(SAMPLE);
  const codeIdx = doc.blocks.findIndex(b => b.type === 'code');
  assert.ok(codeIdx >= 0);
  BeaMD.updateBlock(doc, doc.blocks[codeIdx].id, { code: 'let x = 1;' });
  const out = serializeDoc(doc);
  assert.ok(out.includes('```js\nlet x = 1;\n```'));
  const mathIdx = doc.blocks.findIndex(b => b.type === 'math-block');
  BeaMD.updateMathBlock(doc, doc.blocks[mathIdx].id, 'a^2+b^2=c^2');
  const out2 = serializeDoc(doc);
  assert.ok(out2.includes('$$\na^2+b^2=c^2\n$$'));
  assert.ok(out2.includes('段落含 **粗体**'), '其余块保持原始切片');
});

test('表格操作：增行 / 删列 / TSV 粘贴 / 转置', () => {
  let t = BeaMD.tableOps.createTable(2, 2, ['A', 'B']);
  t = BeaMD.tableOps.setTableCell(t, 1, 0, 'x');
  t = insertTableRow(t, 1);
  assert.equal(tableToGrid(t).length, 4, '表头 + 3 数据行');
  const t2 = pasteTableTSV(t, 1, 0, [['p', 'q'], ['r', 's']]);
  assert.deepEqual(tableToGrid(t2)[1].slice(0, 2), ['p', 'q']);
  assert.deepEqual(tableToGrid(t2)[2].slice(0, 2), ['r', 's']);
  const t3 = deleteTableCol(t2, 1);
  assert.equal(tableToGrid(t3)[0].length, 1);
  const tt = transposeTable(BeaMD.tableOps.createTable(3, 1, ['A', 'B', 'C']));
  const tg = tableToGrid(tt);
  assert.equal(tg.length, 3, '3 列 + 1 数据行转置后为 3 行（表头 + 2 数据行）');
  assert.equal(tg[0].length, 2, '转置后列数等于原行数（表头 + 1 数据行）');
});

test('行内解析与序列化往返', () => {
  const md = '前 **b** _i_ ~~s~~ `c` $x^2$ [链接](https://example.com) 后';
  const inlines = parseInline(md);
  assert.equal(serializeInline(inlines), md);
});

test('事务：拆分 / 合并 / 插入 / 删除', () => {
  const doc = parseDoc('第一段\n\n第二段\n');
  const first = doc.blocks[0];
  BeaMD.splitTextBlock(doc, first.id, 1);
  assert.equal(doc.blocks.length, 3);
  BeaMD.mergeWithPrevious(doc, doc.blocks[2].id);
  assert.equal(doc.blocks.length, 2);
  BeaMD.insertBlock(doc, 1, mkBlock('paragraph', { md: '中间', inlines: parseInline('中间') }));
  assert.equal(doc.blocks.length, 3);
  BeaMD.removeBlock(doc, doc.blocks[1].id);
  assert.equal(doc.blocks.length, 2);
});

test('历史栈：连续输入按时间窗合并，结构操作独立，上限裁剪', () => {
  let t = 0;
  let state = { v: 0 };
  const hist = createHistory({
    limit: 4,
    now: () => t,
    capture: () => ({ ...state }),
    restore: (s) => { state = { ...s }; },
  });
  hist.reset();
  state.v = 1; hist.push('type'); t = 200;
  state.v = 2; hist.push('type'); t = 400;
  assert.equal(hist.size(), 2, '600ms 内连续输入合并为一步');
  t = 2000; state.v = 3; hist.push('type'); t = 2200;
  assert.equal(hist.size(), 3, '超过时间窗另起一步');
  state.v = 4; hist.push('structure');
  assert.equal(hist.size(), 4);
  state.v = 5; hist.push('structure');
  assert.equal(hist.size(), 4, '超过上限裁剪最旧快照');
  assert.equal(hist.undo(), true);
  assert.equal(state.v, 4);
  assert.equal(hist.undo(), true);
  assert.equal(state.v, 3);
  assert.equal(hist.redo(), true);
  assert.equal(state.v, 4);
});

test('公式编号：解析 tag/label、索引与 \\eqref 解析', () => {
  const tex = 'E = mc^2 \\tag{2} \\label{eq:e}';
  const meta = parseMathMeta(tex);
  assert.equal(meta.tags.length, 1);
  assert.equal(meta.tags[0].value, '2');
  assert.equal(meta.labels[0].name, 'eq:e');
  assert.equal(addFormulaTag('x^2', 5), 'x^2 \\tag{5}');
  const blocks = [
    { type: 'math-block', tex: 'a=b \\tag{1} \\label{eq:a}' },
    { type: 'math-block', tex: 'c=d \\tag{3} \\label{eq:c}' },
  ];
  const idx = buildMathIndex(blocks);
  assert.equal(resolveEqref(idx, 'eq:a').number, '1');
  assert.equal(resolveEqref(idx, 'eq:c').number, '3');
  assert.equal(resolveEqref(idx, 'eq:missing').state, 'missing');
  const plan = planRenumberTags(blocks);
  assert.equal(plan.length, 1, '已是 1 的 tag 不变，只重写编号为 3 的第二条');
  assert.ok(plan[0].tex.includes('\\tag{2}'));
});

test('公式光标：安全边界、\\label 清理与 \\tag 收敛', () => {
  const tex = '\\frac{a}{b} + \\sqrt{x} \\label{eq:1} \\tag{3}';
  const { clean, map } = cleanMathWithMap(tex);
  assert.ok(!clean.includes('\\label'));
  assert.ok(clean.includes('\\tag{3}'));
  assert.equal(sourceOffsetForClean(map, clean.indexOf('\\sqrt')), tex.indexOf('\\sqrt'));
  const cands = mathCaretCandidates(tex);
  assert.ok(cands.length > 4);
  assert.ok(cands.some(c => c.markerAt >= clean.indexOf('{3}')));
  const built = buildCaretTex(tex, tex.indexOf('b'));
  assert.ok(built.tex.includes(CARET_MARKER_CLASS));
  assert.ok(built.tex.indexOf(CARET_MARKER_CLASS) < built.tex.indexOf('\\tag'));
});

test('代码高亮：已知语言高亮，未知/空语言安全回退', () => {
  const calls = [];
  const hljs = {
    getLanguage: (name) => (['js', 'python'].includes(String(name).toLowerCase()) ? { name } : null),
    highlight: (code, opts) => { calls.push(opts); return { value: '<span class="hljs-keyword">const</span> ' + code.slice(6) }; },
  };
  assert.equal(resolveCodeLanguage('JS', hljs), 'js');
  assert.equal(resolveCodeLanguage('unknown', hljs), 'plaintext');
  assert.equal(highlightCodeHTML('const a = 1;', 'js', hljs), '<span class="hljs-keyword">const</span> a = 1;');
  assert.deepEqual(calls[0], { language: 'js', ignoreIllegals: true });
  assert.equal(highlightCodeHTML('a < b & c', 'unknown', hljs), 'a &lt; b &amp; c');
  assert.equal(highlightCodeHTML('a < b', '', hljs), 'a &lt; b');
  assert.equal(highlightCodeHTML('<b>x</b>', 'js', null), '&lt;b&gt;x&lt;/b&gt;');
  const throwing = { getLanguage: () => ({}), highlight: () => { throw new Error('bad'); } };
  assert.equal(highlightCodeHTML('<x>', 'js', throwing), '&lt;x&gt;');
});

test('改类型 / 斜杠菜单 / 输入规则可独立使用', () => {
  const doc = parseDoc('# H\n');
  const b = doc.blocks[0];
  BeaMD.setBlockType(doc, b.id, 'heading', { level: 2 });
  assert.ok(serializeDoc(doc).startsWith('## H'));
  reparseBlock(b);
  assert.ok(Array.isArray(b.inlines));
  assert.equal(BeaMD.matchInputRule('##', ' '), null);
  assert.equal(BeaMD.filterSlashCommands('表格')[0].id, 'table');
});