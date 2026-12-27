#!/usr/bin/env node
/*
 * Render the BeaMD README poster boards from .github/assets/poster.html.
 *
 * Two stages:
 *   1. Capture — mount the REAL BeaMD editor (src/index.js + src/mdeditor.css + KaTeX)
 *      in scripts/poster-harness.html through headless Chrome (via playwright-core) and
 *      screenshot only the key regions (editor body, table block with a dragged cell
 *      range, inline-math editing atom, code fence with focused language token).
 *      Output: .github/assets/poster-shots/*.png (2× / 3× PNGs).
 *   2. Compose — render each <section class="board" id="board-<name>" data-file data-w data-h>
 *      in poster.html (brand layout + the real-editor shots) at its declared CSS size.
 *      Output: .github/assets/poster-*.png (2× PNGs).
 *
 * Usage:
 *   node scripts/render-posters.mjs             # capture shots + render every board
 *   node scripts/render-posters.mjs --scale=1   # compose at 1×
 *   node scripts/render-posters.mjs --skip-shots
 *   node scripts/render-posters.mjs --shots-only
 *   node scripts/render-posters.mjs --only=hero
 *   CHROME_PATH=/path/to/chrome node scripts/render-posters.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML_PATH = path.join(ROOT, '.github', 'assets', 'poster.html');
const OUT_DIR = path.dirname(HTML_PATH);
const SHOTS_DIR = path.join(OUT_DIR, 'poster-shots');
const HARNESS_PATH = path.join(ROOT, 'scripts', 'poster-harness.html');

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};
const scale = Number(opt('scale', 2));
const only = opt('only', null);
const skipShots = !!opt('skip-shots', false);
const shotsOnly = !!opt('shots-only', false);

/* ---------------------------------------------------------------- helpers */

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE_PATH,
    path.join(ROOT, 'node_modules', 'playwright-core'),
    path.join(ROOT, '..', 'BeaSense-app', 'node_modules', 'playwright-core'),
  ].filter(Boolean);
  try {
    return createRequire(path.join(ROOT, 'package.json'))('playwright-core');
  } catch { /* fall through to sibling / explicit locations */ }
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    try {
      return createRequire(path.join(dir, 'package.json'))(dir);
    } catch { /* try next */ }
  }
  return null;
}

function findKatexDir() {
  const candidates = [
    path.join(ROOT, '..', 'BeaSense-app', 'src', 'lib', 'katex'),
    path.join(ROOT, 'vendor', 'katex'),
    path.join(ROOT, 'node_modules', 'katex'),
  ];
  return candidates.find((d) => fs.existsSync(path.join(d, 'katex.min.js')) && fs.existsSync(path.join(d, 'katex.min.css'))) || null;
}

function pngSize(file) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(24);
  fs.readSync(fd, buf, 0, 24, 0);
  fs.closeSync(fd);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function reportShot(name) {
  const file = path.join(SHOTS_DIR, name);
  const { width, height } = pngSize(file);
  const kb = (fs.statSync(file).size / 1024).toFixed(0);
  console.log(`  ✓ shot ${name}  ${width}×${height}  ${kb} KB`);
}

/* ------------------------------------------------- stage 1: real-editor shots */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

async function captureShots() {
  const pw = loadPlaywright();
  if (!pw) {
    console.error('未找到 playwright-core；请先在 beamd 目录执行 npm install，或设置 PLAYWRIGHT_CORE_PATH。');
    process.exit(1);
  }
  const katexDir = findKatexDir();
  if (!katexDir) {
    console.error('未找到 KaTeX（katex.min.js / katex.min.css）；请确认 BeaSense-app/src/lib/katex 或 vendor/katex 存在。');
    process.exit(1);
  }
  const chrome = findChrome();
  const rootAbs = path.resolve(ROOT);
  const katexAbs = path.resolve(katexDir);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let file = null;
    if (url.pathname === '/' || url.pathname === '/harness.html') {
      file = HARNESS_PATH;
    } else if (url.pathname.startsWith('/beamd/')) {
      file = path.resolve(rootAbs, decodeURIComponent(url.pathname.slice('/beamd/'.length)));
      if (!file.startsWith(rootAbs + path.sep)) file = null;
    } else if (url.pathname.startsWith('/katex/')) {
      file = path.resolve(katexAbs, decodeURIComponent(url.pathname.slice('/katex/'.length)));
      if (!file.startsWith(katexAbs + path.sep)) file = null;
    }
    if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/harness.html`;

  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  console.log('采集真实编辑器关键区域…');
  const browser = await pw.chromium.launch({ headless: true, executablePath: chrome || undefined });
  const pageErrors = [];

  async function open(scene, w, deviceScaleFactor) {
    const context = await browser.newContext({
      deviceScaleFactor,
      viewport: { width: Math.max(w + 160, 1000), height: 1100 },
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(`${scene}: ${e.message}`));
    await page.goto(`${base}?scene=${scene}&w=${w}`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
    await page.waitForTimeout(300);
    return { context, page };
  }

  async function blockClip(page, selector, pad) {
    const box = await page.locator(selector).first().boundingBox();
    if (!box) throw new Error(`找不到元素 ${selector}`);
    return {
      x: Math.max(0, box.x - (pad.left || 0)),
      y: Math.max(0, box.y - (pad.top || 0)),
      width: box.width + (pad.left || 0) + (pad.right || 0),
      height: box.height + (pad.top || 0) + (pad.bottom || 0),
    };
  }

  /* Freeze the rendered TeX caret in its visible phase so screenshots never catch the blink off-phase. */
  async function freezeCaret(page) {
    await page.addStyleTag({
      content: `
        .blk-math .mde-math-caret::after,
        .imath-pv .mde-math-caret::after{ animation: none !important; opacity: 1 !important; }
      `,
    });
  }

  try {
    /* hero — whole editor body (key region), math workbench open with side panel collapsed.
       Put the TeX caret inside the numerator's "12" so both the source textarea caret and the
       KaTeX-rendered preview caret are visible at the same spot (bidirectional caret sync). */
    {
      const { context, page } = await open('hero', 860, 2);
      await page.locator('.blk-math .math-preview').click();
      await page.waitForTimeout(300);
      const sideHidden = await page.evaluate(() => document.querySelector('.blk-math-side')?.hidden === true);
      if (!sideHidden) throw new Error('公式工作台侧栏应默认折叠');
      await page.locator('.blk-math').hover();
      await freezeCaret(page);
      const synced = await page.evaluate(() => {
        const ta = document.querySelector('.blk-math textarea');
        if (!ta) return false;
        const idx = ta.value.indexOf('12');
        if (idx < 0) return false;
        ta.focus();
        ta.setSelectionRange(idx + 2, idx + 2);
        ta.dispatchEvent(new Event('select'));
        return !!document.querySelector('.blk-math .mde-math-caret');
      });
      if (!synced) throw new Error('公式工作台未渲染预览光标');
      await page.waitForTimeout(120);
      await page.locator('.mde-body').screenshot({ path: path.join(SHOTS_DIR, 'hero-body.png'), caret: 'initial' });
      reportShot('hero-body.png');
      await context.close();
    }

    /* tables — drag a cell range across the two data rows */
    {
      const { context, page } = await open('tables', 620, 3);
      const from = page.locator('.blk-tableblock [data-r="1"][data-c="0"]').first();
      const to = page.locator('.blk-tableblock [data-r="2"][data-c="2"]').first();
      const b1 = await from.boundingBox();
      const b2 = await to.boundingBox();
      if (!b1 || !b2) throw new Error('表格单元格未渲染');
      await page.mouse.move(b1.x + b1.width / 2, b1.y + b1.height / 2);
      await page.mouse.down();
      await page.mouse.move(b1.x + b1.width / 2 + 10, b1.y + b1.height / 2 + 5, { steps: 4 });
      await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(250);
      const ranged = await page.evaluate(() => document.querySelectorAll('.blk-tableblock .is-range').length);
      if (ranged < 6) throw new Error(`表格拖选失败，is-range 单元格数 = ${ranged}`);
      await page.locator('.blk-tableblock').hover();
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(SHOTS_DIR, 'tables.png'), clip: await blockClip(page, '.blk-tableblock', { left: 46, top: 8, right: 10, bottom: 8 }) });
      reportShot('tables.png');
      await context.close();
    }

    /* inline math — click the atom into its two-state editing pill; place the TeX caret after
       "=" so the source caret and the rendered preview caret are both visible in sync */
    {
      const { context, page } = await open('math', 720, 3);
      await page.locator('.mnode').first().click();
      await page.waitForTimeout(250);
      const editing = await page.locator('.mnode.is-editing').count();
      if (!editing) throw new Error('行内公式未进入编辑态');
      await page.locator('.blk').first().hover();
      await freezeCaret(page);
      const synced = await page.evaluate(() => {
        const ta = document.querySelector('.mnode.is-editing .imath-ta');
        if (!ta) return false;
        const idx = ta.value.indexOf('=');
        if (idx < 0) return false;
        ta.focus();
        ta.setSelectionRange(idx + 1, idx + 1);
        ta.dispatchEvent(new Event('select'));
        return !!document.querySelector('.mnode.is-editing .mde-math-caret');
      });
      if (!synced) throw new Error('行内公式未渲染预览光标');
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(SHOTS_DIR, 'math.png'), clip: await blockClip(page, '.blk', { left: 46, top: 8, right: 10, bottom: 8 }), caret: 'initial' });
      reportShot('math.png');
      await context.close();
    }

    /* code fence — focus the language token so the fence shows as ```js with js selected */
    {
      const { context, page } = await open('code', 560, 3);
      await page.locator('.blk-code-lang').first().click();
      await page.waitForTimeout(200);
      const fence = await page.evaluate(() => document.querySelector('.blk-code-lang')?.value);
      if (fence !== '```js') throw new Error(`代码围栏聚焦异常，value = ${JSON.stringify(fence)}`);
      await page.locator('.blk-code').hover();
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(SHOTS_DIR, 'code.png'), clip: await blockClip(page, '.blk-code', { left: 46, top: 8, right: 10, bottom: 8 }) });
      reportShot('code.png');
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
  if (pageErrors.length) {
    console.error('页面脚本报错：\n' + pageErrors.join('\n'));
    process.exit(1);
  }
}

/* ------------------------------------------------- stage 2: compose poster boards */

function renderBoards() {
  const chrome = findChrome();
  if (!chrome) {
    console.error('未找到 Chrome / Chromium / Edge；请设置 CHROME_PATH 环境变量后重试。');
    process.exit(1);
  }
  const source = fs.readFileSync(HTML_PATH, 'utf8');
  const boards = [...source.matchAll(/<section[^>]*\bid="board-([a-z0-9-]+)"[^>]*\bdata-file="([^"]+)"[^>]*\bdata-w="(\d+)"[^>]*\bdata-h="(\d+)"/g)]
    .map((m) => ({ id: m[1], file: m[2], width: Number(m[3]), height: Number(m[4]) }))
    .filter((b) => !only || b.id === only);

  if (!boards.length) {
    console.error('poster.html 中没有找到可渲染的 board。');
    process.exit(1);
  }
  const baseUrl = pathToFileURL(HTML_PATH).href;
  let failed = 0;
  for (const board of boards) {
    const out = path.join(OUT_DIR, board.file);
    if (fs.existsSync(out)) fs.rmSync(out); // avoid mistaking a stale file for a fresh capture
    const chromeArgs = [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--no-first-run',
      '--force-device-scale-factor=' + scale,
      `--window-size=${board.width},${board.height}`,
      `--screenshot=${out}`,
      '--virtual-time-budget=2500',
      `${baseUrl}?board=${board.id}`,
    ];
    if (process.platform === 'linux') chromeArgs.unshift('--no-sandbox');
    const res = spawnSync(chrome, chromeArgs, { encoding: 'utf8' });
    if (!fs.existsSync(out) || fs.statSync(out).size === 0) {
      failed++;
      console.error(`✗ ${board.file} 渲染失败 (exit ${res.status})`);
      if (res.stderr) console.error(String(res.stderr).split('\n').slice(-4).join('\n'));
      continue;
    }
    const kb = (fs.statSync(out).size / 1024).toFixed(0);
    console.log(`✓ ${board.file}  ${board.width * scale}×${board.height * scale}  ${kb} KB`);
  }
  if (failed) {
    console.error(`\n${failed} 张海报渲染失败。`);
    process.exit(1);
  }
  console.log(`\n完成：${boards.length} 张海报已写入 ${path.relative(ROOT, OUT_DIR)}/`);
}

if (!skipShots) await captureShots();
if (!shotsOnly) renderBoards();