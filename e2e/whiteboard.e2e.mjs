// Playwright E2E for the whiteboard UI. Dummy data only; no real
// endpoints, accounts, or secrets. Run: npm run test:e2e
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright';

const board = (rev, title) => ({
  schema: 1, demo: true,
  objects: [
    {id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'},
    {id: 'title', type: 'text', x: 60, y: 60, w: 900, h: 40, color: '#111111', text: title},
    {id: 'sub', type: 'text', x: 60, y: 140, w: 900, h: 24, color: '#bf0000', text: `dummy rev ${rev}`},
  ],
});

// Build the real bundle and serve it with a dummy config.
const {outputFiles: [bundle]} = await build({
  entryPoints: ['source.mjs'], bundle: true, platform: 'browser',
  format: 'iife', target: 'es2022', write: false,
});
const html = (await readFile('index.html', 'utf8'))
  .replaceAll('__WHITEBOARD_BUILD__', '0123456789abcdef0123');
let currentRev = 1;
let pollFails = false;
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/gas') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        const j = JSON.parse(body || '{}');
        if (j.action === 'auth' || j.action === 'magic') {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ok: true, endpoint: `http://127.0.0.1:${server.address().port}/realtime`, viewToken: 'dummy-view-token'}));
        } else { res.end(JSON.stringify({ok: true})); }
      });
      return;
    }
    if (pollFails) { res.statusCode = 500; res.end('{}'); return; }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ok: true, rev: String(currentRev), board: board(currentRev, currentRev === 1 ? 'ダミーの図1' : 'ダミーの図2')}));
    return;
  }
  if (url.pathname === '/config.js') {
    res.setHeader('content-type', 'text/javascript');
    res.end(`window.BOARD_ENDPOINT='http://127.0.0.1:${server.address().port}/gas';window.GOOGLE_CLIENT_ID='dummy-client-id';`);
    return;
  }
  if (url.pathname === '/app.js') {
    res.setHeader('content-type', 'text/javascript');
    res.end(bundle.contents);
    return;
  }
  res.setHeader('content-type', 'text/html');
  res.end(html);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
const context = await browser.newContext({viewport: {width: 1280, height: 800}});
await context.grantPermissions(['clipboard-read', 'clipboard-write'], {origin: base});
const page = await context.newPage();
// Stub Google Identity Services and EventSource (controllable SSE).
await page.route('https://accounts.google.com/gsi/client', route => route.fulfill({
  contentType: 'text/javascript',
  body: `window.google={accounts:{id:{
    initialize(o){window.__credCb=o.callback;},
    renderButton(el){const b=document.createElement('button');b.id='dummy-login';b.textContent='dummy login';
      b.onclick=()=>window.__credCb({credential:'dummy-credential'});el.appendChild(b);},
    prompt(){}, disableAutoSelect(){}}}};`,
}));
await page.addInitScript(() => {
  window.__esList = [];
  window.EventSource = class {
    constructor(url) { this.url = url; window.__esList.push(this); }
    close() { this.closed = true; }
  };
  window.__emitSse = data => {
    const es = window.__esList[window.__esList.length - 1];
    es.onmessage({data: JSON.stringify(data)});
  };
});

const results = [];
const check = async (name, fn) => { await fn(); results.push(name); console.log('ok -', name); };

try {
  await page.goto(base);
  await check('未ログインでは図が見えず、ログイン後に見える', async () => {
    await page.waitForSelector('#dummy-login');
    assert.equal(await page.locator('#login').isVisible(), true);
    assert.equal(await page.locator('.wb-text').count(), 0);
    assert.equal(await page.locator('#pptx-save').isHidden(), true);
    await page.click('#dummy-login');
    await page.waitForFunction(() =>
      document.querySelector('.wb-text')?.textContent === 'ダミーの図1');
    assert.equal(await page.locator('#login').isHidden(), true);
    assert.equal(await page.locator('#pptx-save').isVisible(), true);
    assert.match(await page.locator('#status').textContent(), /接続中/);
  });

  await check('図を投稿すると画面が切り替わる', async () => {
    currentRev = 2;
    await page.evaluate(b => window.__emitSse({rev: '2', board: b}), board(2, 'ダミーの図2'));
    await page.waitForFunction(() =>
      document.querySelector('.wb-text')?.textContent === 'ダミーの図2');
  });

  await check('透明文字レイヤーの文字を選択してコピーできる', async () => {
    const el = page.locator('.wb-text').first();
    const color = await el.evaluate(e => getComputedStyle(e).color);
    assert.equal(color, 'rgba(0, 0, 0, 0)');
    await el.click({clickCount: 3});
    const selected = await page.evaluate(() => getSelection().toString());
    assert.equal(selected, 'ダミーの図2');
    await page.keyboard.press('Control+c');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(copied, 'ダミーの図2');
  });

  await check('PowerPoint保存ボタンでダウンロードできる', async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#pptx-save'),
    ]);
    assert.match(download.suggestedFilename(), /\.pptx$/);
    const path = await download.path();
    const {statSync} = await import('node:fs');
    assert.ok(statSync(path).size > 1000, 'pptx should not be empty');
    await page.waitForFunction(() =>
      document.getElementById('status').textContent.includes('保存しました'));
  });

  await check('スマホ幅で図が歪まない', async () => {
    await page.setViewportSize({width: 390, height: 844});
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const stage = document.getElementById('stage').getBoundingClientRect();
      const el = document.querySelector('.wb-text');
      const r = el.getBoundingClientRect();
      return {stageW: stage.width, stageH: stage.height,
        elW: r.width, font: parseFloat(getComputedStyle(el).fontSize),
        left: r.left - stage.left, top: r.top - stage.top};
    });
    // contain-fit: scale = min(stageW/1200, stageH/675); title w=900,h=40 at (60,60)
    const scale = Math.min(m.stageW / 1200, m.stageH / 675);
    assert.ok(Math.abs(m.elW - 900 * scale) < 2, `width ${m.elW} vs ${900 * scale}`);
    assert.ok(Math.abs(m.font - 40 * scale) < 1, `font ${m.font} vs ${40 * scale}`);
    assert.ok(Math.abs(m.elW / m.font - 900 / 40) < 0.5, 'aspect preserved');
    assert.ok(m.left >= 0 && m.top >= 0, 'inside stage');
  });

  await check('接続が切れたときに再接続表示になる', async () => {
    pollFails = true;
    await page.waitForFunction(() =>
      document.getElementById('status').textContent === '接続を再確認中',
      null, {timeout: 10000});
  });

  console.log(`\n${results.length}/6 e2e checks passed`);
} finally {
  await browser.close();
  server.close();
}
