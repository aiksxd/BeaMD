/* BeaMD 独立库浏览器冒烟测试（无 KaTeX 依赖：使用最小 fake 渲染器） */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright-core')); }
catch (e){
  console.error('未找到 playwright-core；请先在 beamd 目录执行 npm install（并安装 Chromium）。');
  process.exit(1);
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };
const HTML = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/src/mdeditor.css">
<style>html,body{margin:0;height:100%}#host{height:100vh;padding:20px 80px 60px;box-sizing:border-box;overflow:auto}</style>
</head><body><div id="host"></div>
<script>
window.katex = {
  renderToString(tex){
    const marker = /\\\\htmlClass\\{mde-math-caret\\}/.test(tex) ? '<span class="mde-math-caret"></span>' : '';
    return '<span class="katex">' + marker + String(tex).replace(/</g, '&lt;') + '</span>';
  },
  render(){ return this.renderToString(arguments[0]); },
};
</script>
<script type="module">
import * as BeaMD from '/src/index.js';
window.BeaMD = BeaMD;
window.__ready = true;
</script></body></html>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/test.html'){ res.writeHead(200, { 'content-type': MIME['.html'] }); res.end(HTML); return; }
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.resolve(ROOT, rel);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()){ res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
await page.goto(`http://127.0.0.1:${port}/test.html`);
await page.waitForFunction(() => window.__ready === true);

let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond){ pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra == null ? '' : JSON.stringify(extra)); } };
const wait = (ms) => page.waitForTimeout(ms);

const DOC = `# 标题

第一段正文。

| A | B |
| --- | --- |
| 1 | 2 |

\`\`\`js
const a = 1;
\`\`\`

$$
E = mc^2
$$

- 列表项

> 引用
`;

await page.evaluate((md) => {
  window.__events = [];
  window.__ed = window.BeaMD.createEditor(document.getElementById('host'), {
    value: md,
    renderers: { katex: window.katex },
    onChange: (ev) => window.__events.push(ev),
  });
}, DOC);
await wait(80);

let st = await page.evaluate((md) => ({
  blocks: document.querySelectorAll('.mde-body > .blk').length,
  value: window.__ed.value(),
  exact: window.__ed.value() === md,
  version: window.BeaMD.VERSION,
  root: !!document.querySelector('.mde'),
}), DOC);
ok(st.version === '0.2.0' && st.root && st.blocks >= 6 && st.exact, '独立包入口加载：初始文档逐字节往返', st);

// 文本块：激活、输入、撤销/重做（等待防抖历史落盘）
await page.locator('.blk-paragraph .blk-text').first().click();
await page.keyboard.press('End');
await page.keyboard.type(' X');
await wait(80);
st = await page.evaluate(() => ({ value: window.__ed.value(), active: !!document.querySelector('.blk.is-active'), userEvents: window.__events.filter(e => e.source === 'user').length }));
ok(st.active && st.value.includes('第一段正文。 X') && st.userEvents > 0, '文本块可激活编辑并实时写回模型、触发 onChange', st);
await wait(650);
await page.keyboard.press('Control+z');
await wait(80);
st = await page.evaluate(() => ({ value: window.__ed.value(), canRedo: window.__ed.canRedo() }));
ok(!st.value.includes('第一段正文。 X') && st.canRedo, '全局撤销回到上一历史步', st);
await page.keyboard.press('Control+Shift+z');
await wait(80);
st = await page.evaluate(() => window.__ed.value());
ok(st.includes('第一段正文。 X'), '全局重做恢复输入', st.slice(0, 40));

// 表格单元格
await page.locator('.tbl-grid td[data-r="1"][data-c="0"] .tbl-cell').click();
await wait(40);
await page.keyboard.type('Z');
await page.keyboard.press('Tab');
await wait(80);
st = await page.evaluate(() => window.__ed.value());
ok(st.includes('| 1Z | 2 |') && st.includes('| :--- | :--- |'), '表格单元格进入编辑并写回 Markdown', st.slice(0, 200));

// 代码块语言围栏
await page.locator('.blk-code-lang').click();
await page.keyboard.type('ts');
await page.keyboard.press('Enter');
await wait(80);
st = await page.evaluate(() => window.__ed.value());
ok(st.includes('```ts\nconst a = 1;'), '代码块语言可在 ``` 围栏上直接修改并写回', st);

// 块级公式工作台
await page.locator('.blk-mathblock .math-preview').click();
await wait(80);
st = await page.evaluate(() => ({ open: !!document.querySelector('.blk-math-edit'), active: document.activeElement && document.activeElement.className }));
ok(st.open && String(st.active).includes('blk-math-ta'), '点击公式预览打开编辑工作台并聚焦 TeX 输入', st);
await page.locator('.blk-math-ta').fill('a^2 + b^2 = c^2');
await wait(80);
st = await page.evaluate(() => window.__ed.value());
ok(st.includes('a^2 + b^2 = c^2'), '公式输入自动保存写回 Markdown', st);
await page.keyboard.press('Escape');
await wait(60);

// 模式切换（同树同实例）与销毁
const beforeMode = await page.evaluate(() => ({ token: window.__ed.domToken, root: window.__ed.root, body: window.__ed.bodyEl(), mode: window.__ed.mode }));
st = await page.evaluate(() => {
  window.__ed.setMode('read');
  const read = {
    token: window.__ed.domToken, root: window.__ed.root, body: window.__ed.bodyEl(), mode: window.__ed.mode,
    isRead: window.__ed.root.classList.contains('is-read'),
    codeReadOnly: document.querySelector('.blk-code-ta').readOnly,
    clickable: (() => { document.querySelector('.blk-paragraph .blk-text').click(); return !!document.querySelector('.blk.is-active'); })(),
  };
  window.__ed.setMode('edit');
  read.backMode = window.__ed.mode;
  read.codeEditable = !document.querySelector('.blk-code-ta').readOnly;
  return read;
});
ok(st.mode === 'read' && st.isRead && st.codeReadOnly && !st.clickable && st.backMode === 'edit' && st.codeEditable, 'setMode 同树换态：只读态禁用编辑与激活，切回可编辑', st);
ok(st.token === beforeMode.token && st.root === beforeMode.root && st.body === beforeMode.body, '模式切换复用同一根节点与内容根', { token: st.token, sameRoot: st.root === beforeMode.root, sameBody: st.body === beforeMode.body });

st = await page.evaluate(() => {
  const before = document.getElementById('host').children.length;
  window.__ed.destroy();
  return { before, after: document.getElementById('host').children.length };
});
ok(st.before >= 1 && st.after === 0, 'destroy() 移除编辑器 DOM', st);
ok(errors.length === 0, '无 console/pageerror', errors.slice(0, 5));

console.log(`\n===== BeaMD e2e: PASS ${pass} / FAIL ${fail} =====`);
await browser.close();
server.close();
process.exit(fail ? 1 : 0);