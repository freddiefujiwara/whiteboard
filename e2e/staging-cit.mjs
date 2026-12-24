// Staging CIT (component integration test) for the deployed staging page.
//
// Safety / reproducibility rules:
// - Only the staging page is opened. A production URL is refused.
// - Every cross-origin request is intercepted in the browser. The staging
//   GAS endpoint, Google sign-in and the realtime endpoint are never
//   actually contacted, so production data cannot be read or written.
// - The board is a fixed synthetic fixture saved into an in-memory store
//   in this script; saving a new revision and reloading must reproduce
//   exactly the same text. No clock, randomness or real token is used.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {historyId} from '../history-sync.mjs';

const stagingUrl = new URL(
  process.env.STAGING_URL || 'https://freddiefujiwara.com/whiteboard/staging/');
assert.equal(stagingUrl.pathname, '/whiteboard/staging/',
  'CIT must run against staging only, never production');

const text = (id, x, y, w, h, value, color = '#111111') =>
  ({id, type: 'text', x, y, w, h, color, text: value});
const syntheticBoard = (title, sub) => ({
  schema: 1,
  demo: true,
  objects: [
    {id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'},
    {id: 'box', type: 'rect', x: 60, y: 60, w: 1080, h: 220, color: '#f4f4f4'},
    text('title', 90, 100, 1000, 40, title),
    text('sub', 90, 170, 1000, 24, sub, '#bf0000'),
  ],
});
const boardV1 = syntheticBoard('CIT synthetic board', 'staging only / revision 1');
const boardV2 = syntheticBoard('CIT synthetic board updated', 'staging only / revision 2');

// In-memory synthetic store: this is the "save" side of the CIT. Revisions
// are deterministic (1001, 1002, ...) so reruns behave identically.
const store = {rev: '0', board: null, saves: 0};
function saveSyntheticBoard(board) {
  assert.equal(board.schema, 1);
  assert.equal(board.demo, true);
  assert.ok(Array.isArray(board.objects) && board.objects.length <= 50);
  store.saves += 1;
  store.rev = String(1000 + store.saves);
  store.board = structuredClone(board);
  return store.rev;
}

const archives=new Map();
const actions = [];
const unexpected = [];
const rev1 = saveSyntheticBoard(boardV1);

const browser = await chromium.launch();
try {
  const context = await browser.newContext({viewport: {width: 1280, height: 800}});
  const page = await context.newPage();
  // Realtime must never leave the browser either.
  await page.addInitScript(() => {
    window.__citEventSources = [];
    window.EventSource = class {
      constructor(url) { this.url = String(url); window.__citEventSources.push(this.url); }
      close() { this.closed = true; }
    };
  });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === stagingUrl.origin) return route.continue();
    if (url.hostname === 'accounts.google.com') {
      // The sign-in script tag is in the page, but CIT never loads it.
      return route.fulfill({contentType: 'text/javascript', body: ''});
    }
    if (['script.google.com','example.invalid'].includes(url.hostname) && request.method() === 'POST') {
      const body = JSON.parse(request.postData() || '{}');
      actions.push(body.action);
      let json;
      if (body.action === 'magic') {
        assert.equal(body.token, 'synthetic-magic');
        json = {ok: true, endpoint: 'https://example.invalid/realtime',
          viewToken: 'synthetic-view'};
      } else if (body.action === 'read_view') {
        assert.equal(url.hostname,'example.invalid');assert.equal(body.token, 'synthetic-view');
        json = {ok: true, rev: store.rev, board: store.board};
      } else if(body.action==='history_list'){
        assert.equal(url.hostname,'script.google.com');json={ok:true,entries:[...archives.values()].map(({id,rev})=>({id,rev}))};
      } else if(body.action==='history_put'){
        assert.equal(url.hostname,'script.google.com');const id=await historyId(body.board);archives.set(id,{id,rev:body.rev,board:body.board});json={ok:true,entry:{id,rev:body.rev}};
      } else if(body.action==='history_get'){
        assert.equal(url.hostname,'script.google.com');const entry=archives.get(body.id);json=entry?{ok:true,entry}:{ok:false};
      } else if (body.action === 'render_timing') {
        json = {ok: true};
      } else {
        unexpected.push(`${request.method()} ${url.hostname} ${body.action || ''}`);
        return route.abort();
      }
      return route.fulfill({json,
        headers: {'Access-Control-Allow-Origin': stagingUrl.origin}});
    }
    unexpected.push(`${request.method()} ${url.hostname}${url.pathname}`);
    return route.abort();
  });

  const waitBoard = async (title, rev) => {
    await page.waitForFunction(
      ([t, r]) => document.querySelector('.wb-text')?.textContent === t &&
        document.body.dataset.revision === r,
      [title, rev], {timeout: 15000});
  };

  // GitHub Pages can lag behind the staging deploy; retry the staging
  // page itself (never production) until the new build is served.
  let loaded = false;
  for (let attempt = 0; attempt < 12 && !loaded; attempt++) {
    const resp = await page.goto(stagingUrl.href + '#magic=synthetic-magic',
      {waitUntil: 'domcontentloaded'}).catch(() => null);
    loaded = resp?.status() === 200;
    if (!loaded) await page.waitForTimeout(10000);
  }
  assert.ok(loaded, 'staging page did not return 200');
  assert.equal(await page.title(), 'ホワイトボード');

  await waitBoard('CIT synthetic board', rev1);
  assert.match(await page.locator('#status').textContent(), /接続中/);
  assert.equal(await page.locator('#logout').isVisible(), true);
  assert.equal(await page.locator('#pptx-save').isVisible(), true);
  assert.deepEqual(
    await page.evaluate(() =>
      [...document.querySelectorAll('.wb-text')].map(e => e.textContent)),
    ['CIT synthetic board', 'staging only / revision 1']);
  console.log('ok - saved synthetic board is shown on staging');

  const rev2 = saveSyntheticBoard(boardV2);
  await waitBoard('CIT synthetic board updated', rev2);
  console.log('ok - saving a new synthetic revision switches the staging board');

  await page.evaluate(() => history.replaceState(null, '', location.pathname));
  await page.reload({waitUntil: 'domcontentloaded'});
  await waitBoard('CIT synthetic board updated', rev2);
  const rev3 = saveSyntheticBoard(boardV1);
  await waitBoard('CIT synthetic board', rev3);
  console.log('ok - reload and re-save reproduce the same synthetic board');

  assert.equal(actions.filter(a => a === 'magic').length, 1);
  assert.ok(actions.includes('read_view'));
  assert.ok(!actions.includes('auth'), 'no real Google sign-in in CIT');
  assert.deepEqual(unexpected, [], 'no cross-origin request may escape interception');
  const sources = await page.evaluate(() => window.__citEventSources);
  assert.ok(sources.length >= 1 &&
    sources.every(u => u.startsWith('https://example.invalid/realtime/events')),
    'realtime endpoint must stay synthetic');
  console.log(`staging CIT passed (${store.saves} synthetic saves, staging only)`);
} finally {
  await browser.close();
}
