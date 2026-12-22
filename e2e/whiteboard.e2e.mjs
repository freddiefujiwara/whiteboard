// Playwright E2E for the whiteboard UI. Dummy data only; no real
// endpoints, accounts, or secrets. Run: npm run test:e2e
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, stat} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright';

const text = (id, x, y, w, h, t, color = '#111111') =>
  ({id, type: 'text', x, y, w, h, color, text: t});
const board = (rev, title) => ({
  schema: 1, demo: true,
  objects: [
    {id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'},
    text('title', 60, 60, 900, 40, title),
    text('sub', 60, 140, 900, 24, `dummy rev ${rev}`, '#bf0000'),
  ],
});
const emptyBoard = {schema: 1, demo: true, objects: []};

const {outputFiles: [bundle]} = await build({
  entryPoints: ['source.mjs'], bundle: true, platform: 'browser',
  format: 'iife', target: 'es2022', write: false,
});
const htmlTemplate = await readFile('index.html', 'utf8');

const state = {
  rev: 1, board: board(1, 'ダミーの図1'),
  pollFails: false, authOk: true, magicOk: true, noBoard: false,
  buildVer: '0123456789abcdef0123',
  counts: {auth: 0, magic: 0, timing: 0, poll: 0},
  lastAuth: null, lastMagic: null,
};
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/gas') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', () => {
        const j = JSON.parse(body || '{}');
        res.setHeader('content-type', 'application/json');
        if (j.action === 'auth') {
          state.counts.auth++; state.lastAuth = j;
          res.end(JSON.stringify(state.authOk
            ? {ok: true, endpoint: `http://127.0.0.1:${server.address().port}/realtime`, viewToken: 'dummy-view-token'}
            : {ok: false}));
        } else if (j.action === 'magic') {
          state.counts.magic++; state.lastMagic = j;
          res.end(JSON.stringify(state.magicOk
            ? {ok: true, endpoint: `http://127.0.0.1:${server.address().port}/realtime`, viewToken: 'dummy-view-token'}
            : {ok: false}));
        } else if (j.action === 'read_view') {
          state.counts.poll++;
          if (j.token !== 'dummy-view-token') { res.end(JSON.stringify({ok: false})); return; }
          if (state.pollFails) { res.statusCode = 500; res.end('{}'); return; }
          res.end(JSON.stringify(state.noBoard
            ? {ok: true, rev: '0'}
            : {ok: true, rev: String(state.rev), board: state.board}));
        } else {
          if (j.action === 'render_timing') state.counts.timing++;
          res.end(JSON.stringify({ok: true}));
        }
      });
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ok: false, error: 'login required'}));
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
  res.end(htmlTemplate.replaceAll('__WHITEBOARD_BUILD__', state.buildVer));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch();
async function newPage(viewport = {width: 1280, height: 800}) {
  const context = await browser.newContext({viewport});
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {origin: base});
  const page = await context.newPage();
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
      es.onmessage({data: typeof data === 'string' ? data : JSON.stringify(data)});
    };
  });
  return {context, page};
}
const {page} = await newPage();
const emit = (rev, b) => page.evaluate(([r, bb]) => window.__emitSse({rev: String(r), board: bb}), [rev, b]);
const firstText = p => p.evaluate(() => document.querySelector('.wb-text')?.textContent ?? null);
const waitText = (p, t) => p.waitForFunction(
  expected => document.querySelector('.wb-text')?.textContent === expected, t, {timeout: 10000});
const statusIs = (p, s) => p.waitForFunction(
  expected => document.getElementById('status').textContent === expected, s, {timeout: 10000});

const results = [];
const check = async (name, fn) => { await fn(); results.push(name); console.log('ok -', name); };

try {
  await page.goto(base);
  await check('ページの基本表示（タイトル・言語・aria）', async () => {
    assert.equal(await page.title(), 'ホワイトボード');
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'ja');
    assert.equal(await page.locator('#board').getAttribute('aria-label'), '共有ホワイトボード');
    assert.equal(await page.locator('#text-layer').getAttribute('aria-label'), '選択できる文字');
    assert.equal(await page.locator('#update-board').isHidden(), true);
  });

  await check('未ログインでは図が見えない', async () => {
    await page.waitForSelector('#dummy-login');
    assert.equal(await page.locator('#login').isVisible(), true);
    assert.equal(await page.locator('.wb-text').count(), 0);
    assert.equal(await page.locator('#pptx-save').isHidden(), true);
    assert.equal(await page.locator('#logout').isHidden(), true);
    assert.equal(await page.locator('#status').textContent(), 'ログインが必要です');
  });

  await check('ログイン失敗ではエラー表示になり図は見えない', async () => {
    state.authOk = false;
    await page.click('#dummy-login');
    await statusIs(page, 'ログインできませんでした');
    assert.equal(await page.locator('.wb-text').count(), 0);
    assert.equal(await page.locator('#login').isVisible(), true);
    state.authOk = true;
  });

  await check('ログイン後に図が見え、ボタンと接続表示が出る', async () => {
    await page.click('#dummy-login');
    await waitText(page, 'ダミーの図1');
    assert.equal(await page.locator('#login').isHidden(), true);
    assert.equal(await page.locator('#pptx-save').isVisible(), true);
    assert.equal(await page.locator('#logout').isVisible(), true);
    assert.match(await page.locator('#status').textContent(), /接続中/);
    assert.equal(state.lastAuth.action, 'auth');
    assert.equal(state.lastAuth.credential, 'dummy-credential');
  });

  await check('セッションが保存され、リロード後もログイン不要', async () => {
    const saved = await page.evaluate(() => localStorage.getItem('wb-session'));
    assert.ok(saved && JSON.parse(saved).viewToken === 'dummy-view-token');
    await page.reload();
    await waitText(page, 'ダミーの図1');
    assert.equal(await page.locator('#dummy-login').count(), 0);
    assert.equal(await page.locator('#logout').isVisible(), true);
  });

  await check('ログアウトでセッションが消えログイン画面に戻る', async () => {
    await page.click('#logout');
    await page.waitForSelector('#dummy-login');
    assert.equal(await page.evaluate(() => localStorage.getItem('wb-session')), null);
    assert.equal(await page.locator('.wb-text').count(), 0);
    await page.click('#dummy-login');
    await waitText(page, 'ダミーの図1');
  });

  await check('マジックリンクでログインできる', async () => {
    const {context: c2, page: p2} = await newPage();
    await p2.goto(base + '#magic=dummy-magic-token');
    await waitText(p2, 'ダミーの図1');
    assert.equal(await p2.locator('#logout').isVisible(), true);
    assert.equal(state.lastMagic.token, 'dummy-magic-token');
    await c2.close();
  });

  await check('マジックリンク失敗時は通常ログインに落ちる', async () => {
    state.magicOk = false;
    const {context: c2, page: p2} = await newPage();
    await p2.goto(base + '#magic=bad-token');
    await p2.waitForSelector('#dummy-login');
    assert.equal(await p2.locator('.wb-text').count(), 0);
    await c2.close();
    state.magicOk = true;
  });

  await check('図を投稿（SSE）すると画面が切り替わる', async () => {
    await emit(2, board(2, 'ダミーの図2'));
    await waitText(page, 'ダミーの図2');
    assert.equal(await page.evaluate(() => document.body.dataset.revision), '2');
  });

  await check('同じrev・古いrevの投稿は無視される', async () => {
    await emit(2, board(2, '差し替え図'));
    await emit(1, board(1, '古い図'));
    await page.waitForTimeout(400);
    assert.equal(await firstText(page), 'ダミーの図2');
  });

  await check('壊れたSSEデータ・不正な図は無視され表示が保たれる', async () => {
    await page.evaluate(() => window.__emitSse('not-json{'));
    await emit(3, {schema: 9, demo: true, objects: []});
    await emit(3, {schema: 1, demo: true, objects: [{id: 'x', type: 'nope', x: 0, y: 0, w: 10, h: 10, color: '#111111'}]});
    await page.waitForTimeout(400);
    assert.equal(await firstText(page), 'ダミーの図2');
  });

  await check('ポーリングでも新しい図に切り替わる', async () => {
    state.rev = 4; state.board = board(4, 'ポーリングの図');
    await waitText(page, 'ポーリングの図');
  });

  await check('未変更のポーリングでは再描画されない', async () => {
    const before = await page.evaluate(() => {
      window.__mark = document.querySelector('.wb-text');
      return document.body.dataset.revision;
    });
    const polls = state.counts.poll;
    await page.waitForTimeout(1600);
    assert.ok(state.counts.poll > polls, 'polling continues');
    assert.equal(await page.evaluate(() =>
      document.querySelector('.wb-text') === window.__mark), true);
    assert.equal(await page.evaluate(() => document.body.dataset.revision), before);
  });

  await check('描画タイミングが計測送信される', async () => {
    assert.ok(state.counts.timing > 0, `timing posts: ${state.counts.timing}`);
  });

  await check('透明文字レイヤーの文字を選択してコピーできる', async () => {
    const el = page.locator('.wb-text').first();
    assert.equal(await el.evaluate(e => getComputedStyle(e).color), 'rgba(0, 0, 0, 0)');
    assert.equal(await el.evaluate(e => getComputedStyle(e).userSelect), 'text');
    await el.click({clickCount: 3});
    assert.equal(await page.evaluate(() => getSelection().toString()), 'ポーリングの図');
    await page.keyboard.press('Control+c');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'ポーリングの図');
  });

  await check('文字レイヤーは図の文字を順序どおり全部持つ', async () => {
    assert.deepEqual(await page.locator('.wb-text').allTextContents(),
      ['ポーリングの図', 'dummy rev 4']);
  });

  await check('空の図でも壊れない', async () => {
    await emit(5, emptyBoard);
    await page.waitForFunction(() => document.querySelectorAll('.wb-text').length === 0);
    assert.match(await page.locator('#status').textContent(), /接続中/);
  });

  const countPixels = (pred) => page.evaluate((src) => {
    const c = document.getElementById('board');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const f = new Function('r', 'g', 'b', `return ${src}`);
    let n = 0;
    for (let i = 0; i < d.length; i += 16) if (f(d[i], d[i + 1], d[i + 2])) n++;
    return n;
  }, pred);

  await check('箱・線・文字がキャンバスに描画される', async () => {
    await emit(6, {schema: 1, demo: true, objects: [
      {id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'},
      {id: 'box', type: 'rect', x: 100, y: 100, w: 300, h: 200, color: '#bf0000'},
      {id: 'ln', type: 'line', x: 100, y: 400, w: 500, h: 100, color: '#111111'},
      text('t', 500, 100, 500, 40, '箱と線の図'),
    ]});
    await waitText(page, '箱と線の図');
    await page.waitForTimeout(300);
    assert.ok(await countPixels('r>150&&g<80&&b<80') > 100, 'red box pixels');
    assert.ok(await countPixels('r<60&&g<60&&b<60') > 10, 'dark line/text pixels');
  });

  await check('画像入りの図が表示される', async () => {
    const src = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 20; c.height = 20;
      const x = c.getContext('2d'); x.fillStyle = '#00aa00'; x.fillRect(0, 0, 20, 20);
      return c.toDataURL('image/png');
    });
    await emit(7, {schema: 1, demo: true, objects: [
      {id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'},
      {id: 'img', type: 'image', x: 100, y: 100, w: 400, h: 300, color: '#ffffff', src},
      text('t', 600, 100, 400, 40, '画像の図'),
    ]});
    await waitText(page, '画像の図');
    await page.waitForTimeout(300);
    assert.ok(await countPixels('g>120&&r<80&&b<80') > 100, 'green image pixels');
  });

  await check('長い文字・特殊文字がそのまま文字レイヤーに入る', async () => {
    const long = 'あ'.repeat(120) + '<dummy>&"quote"';
    await emit(8, {schema: 1, demo: true, objects: [
      {id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'},
      text('t', 60, 60, 1080, 32, long),
    ]});
    await waitText(page, long);
    assert.equal(await page.locator('#text-layer script').count(), 0);
    const box = await page.locator('.wb-text').first().boundingBox();
    const stage = await page.locator('#stage').boundingBox();
    assert.ok(box.x >= stage.x - 1 && box.x + box.width <= stage.x + stage.width + 1);
  });

  await check('オブジェクト50件の図が表示される', async () => {
    const objects = [{id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'}];
    for (let i = 0; i < 49; i++) {
      objects.push(text(`t${i}`, 60 + (i % 7) * 160, 40 + Math.floor(i / 7) * 85, 150, 20, `項目${i}`));
    }
    await emit(9, {schema: 1, demo: true, objects});
    await page.waitForFunction(() => document.querySelectorAll('.wb-text').length === 49);
    assert.equal(await firstText(page), '項目0');
  });

  await check('51件以上の図は無視される', async () => {
    const objects = Array.from({length: 51}, (_, i) => text(`x${i}`, 0, 0, 100, 20, `超過${i}`));
    await emit(10, {schema: 1, demo: true, objects});
    await page.waitForTimeout(400);
    assert.equal(await firstText(page), '項目0');
  });

  await check('PowerPoint保存ボタンでダウンロードできる', async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#pptx-save'),
    ]);
    assert.match(download.suggestedFilename(), /\.pptx$/);
    assert.ok((await stat(await download.path())).size > 1000, 'pptx should not be empty');
    await statusIs(page, 'PowerPoint形式で保存しました');
  });

  await check('PowerPoint保存は繰り返しできる', async () => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#pptx-save'),
    ]);
    assert.match(download.suggestedFilename(), /\.pptx$/);
  });

  await check('図がまだ無いときは保存できない旨が出る', async () => {
    state.noBoard = true;
    const {context: c2, page: p2} = await newPage();
    await p2.goto(base);
    await p2.waitForSelector('#dummy-login');
    await p2.click('#dummy-login');
    await statusIs(p2, '接続中 · 初回取得中');
    await p2.click('#pptx-save');
    await statusIs(p2, '保存できる図がまだありません');
    await c2.close();
    state.noBoard = false;
  });

  const aspect = async (w, h) => {
    await page.setViewportSize({width: w, height: h});
    await page.waitForTimeout(350);
    return page.evaluate(() => {
      const stage = document.getElementById('stage').getBoundingClientRect();
      const el = document.querySelector('.wb-text');
      const r = el.getBoundingClientRect();
      return {stageW: stage.width, stageH: stage.height, elW: r.width,
        font: parseFloat(getComputedStyle(el).fontSize),
        left: r.left - stage.left, top: r.top - stage.top,
        right: stage.right - r.right, bottom: stage.bottom - r.bottom};
    });
  };
  // Current board: 項目0 at (60,40), w=150, h=20.
  const checkAspect = m => {
    const scale = Math.min(m.stageW / 1200, m.stageH / 675);
    assert.ok(Math.abs(m.elW - 150 * scale) < 2, `width ${m.elW} vs ${150 * scale}`);
    assert.ok(Math.abs(m.font - 20 * scale) < 1, `font ${m.font} vs ${20 * scale}`);
    assert.ok(Math.abs(m.elW / m.font - 150 / 20) < 0.5, 'aspect preserved');
    assert.ok(m.left >= 0 && m.top >= 0 && m.right >= -1 && m.bottom >= -1, 'inside stage');
    return scale;
  };

  await check('PC幅で図が歪まず中央に収まる', async () => {
    const m = await aspect(1280, 800);
    const scale = checkAspect(m);
    assert.ok(Math.abs(m.left - (60 * scale + (m.stageW - 1200 * scale) / 2)) < 2);
  });

  await check('スマホ幅で図が歪まない', async () => {
    checkAspect(await aspect(390, 844));
  });

  await check('横長・縦長の極端な画面でも歪まない', async () => {
    checkAspect(await aspect(1600, 500));
    checkAspect(await aspect(500, 1200));
    checkAspect(await aspect(1280, 800));
  });

  await check('予備取得に失敗してもSSE接続中の表示は維持する', async () => {
    state.pollFails = true;
    const polls = state.counts.poll;
    await page.waitForResponse(response => response.url() === base + 'gas' && response.status() === 500);
    assert.ok(state.counts.poll > polls);
    await statusIs(page, '接続中 · 最新の図を表示');
  });

  await check('両方の接続が切れたときに再接続表示になる', async () => {
    await page.evaluate(() => window.__esList.at(-1).onerror());
    await statusIs(page, '接続を再確認中');
  });

  await check('接続が戻ると接続中表示に復旧する', async () => {
    state.pollFails = false;
    state.rev = 11; state.board = board(11, '復旧後の図');
    await waitText(page, '復旧後の図');
    assert.match(await page.locator('#status').textContent(), /接続中/);
  });

  await check('SSE切断で自動再接続する', async () => {
    const before = await page.evaluate(() => window.__esList.length);
    await page.evaluate(() => {
      window.__esList[window.__esList.length - 1].onerror();
    });
    await page.waitForFunction(n => window.__esList.length > n, before, {timeout: 8000});
    assert.equal(await page.evaluate(() =>
      window.__esList[window.__esList.length - 2].closed === true), true);
    await emit(12, board(12, '再接続後の図'));
    await waitText(page, '再接続後の図');
  });

  await check('同じ版では更新通知が出ない', async () => {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(600);
    assert.equal(await page.locator('#update-board').isHidden(), true);
  });

  await check('新版があると更新通知が出て、押すと再読み込みされる', async () => {
    state.buildVer = 'abcdef0123456789abcd';
    await page.waitForTimeout(5200); // checkVersion throttles to 5s
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(() =>
      !document.getElementById('update-board').hidden, null, {timeout: 8000});
    state.rev = 13; state.board = board(13, '更新後の図');
    await Promise.all([
      page.waitForNavigation({timeout: 10000}),
      page.click('#update-board'),
    ]);
    await waitText(page, '更新後の図');
    assert.match(page.url(), /[?&]v=\d+/);
  });

  await check('設定が無いときは未設定表示になる', async () => {
    const {context: c2, page: p2} = await newPage();
    await p2.route(/\/config\.js(\?.*)?$/, route => route.fulfill({
      contentType: 'text/javascript', body: '',
    }));
    await p2.goto(base);
    await statusIs(p2, '公開先が未設定です');
    assert.equal(await p2.locator('.wb-text').count(), 0);
    await c2.close();
  });

  console.log(`\n${results.length} e2e checks passed`);
} finally {
  await browser.close();
  server.close();
}
