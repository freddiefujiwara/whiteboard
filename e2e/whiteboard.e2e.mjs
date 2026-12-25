// Playwright E2E for the whiteboard UI. Dummy data only; no real
// endpoints, accounts, or secrets. Run: npm run test:e2e
// Scope: only what needs a real browser (canvas pixels, CSS layout,
// selection/clipboard, downloads, localStorage + reload, navigation).
// Pure viewer logic (revision/validation rules, status texts, reconnect
// timers, error fallbacks) is covered in test/source.test.mjs.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {readFile, stat} from 'node:fs/promises';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {historyId} from '../history-sync.mjs';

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

const {outputFiles: [bundle]} = await build({
  entryPoints: ['source.mjs'], bundle: true, platform: 'browser',
  format: 'iife', target: 'es2022', write: false,
});
const htmlTemplate = await readFile('index.html', 'utf8');
const {outputFiles:[postBundle]}=await build({entryPoints:['post.mjs'],bundle:true,platform:'browser',format:'iife',target:'es2022',write:false});
const postHtml=await readFile('post.html','utf8');
const magicHtml=await readFile('magic.html','utf8');
const {outputFiles:[magicBundle]}=await build({entryPoints:['magic.mjs'],bundle:true,platform:'browser',format:'iife',target:'es2022',write:false});
let adminToken='a'.repeat(64);
const sessions=new Map();
let pendingPost=null,postFails=false;const postRequests=[];

const state = {
  rev: 1, board: board(1, 'ダミーの図1'),
  pollFails: false, authOk: true, magicOk: true, noBoard: false,
  buildVer: '0123456789abcdef0123',
  counts: {auth: 0, magic: 0, timing: 0, poll: 0, writes: 0},
  lastAuth: null, lastMagic: null,
};
const archives=new Map(),deletedIds=new Set(),heldHistory=new Set();
const displayClients=new Set();
let displayCursor=0,historyCursor=0,historyChanged=null,prepareRequests=[],restoreRequests=[],blockedArchiveId=null;
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if(url.pathname==='/realtime/events'&&url.searchParams.get('t')==='dummy-view-token'){
    res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});
    res.write(': connected\n\n');displayClients.add(res);req.on('close',()=>displayClients.delete(res));return;
  }
  if (url.pathname === '/gas' || url.pathname === '/realtime') {
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => body += c);
      req.on('end', async () => {
        const j = JSON.parse(body || '{}');
        res.setHeader('content-type', 'application/json');
        if (j.action === 'auth') {
          state.counts.auth++; state.lastAuth = j;
          if(!state.authOk){res.end(JSON.stringify({ok:false}));return;}
          assert.equal(j.sessionVersion,1);
          const sessionToken=randomBytes(32).toString('hex'),expiresAt=Date.now()+30*86400000;
          sessions.set(sessionToken,expiresAt);
          res.end(JSON.stringify({ok:true,endpoint:`http://127.0.0.1:${server.address().port}/realtime`,viewToken:'dummy-view-token',canManage:true,sessionToken,expiresAt}));
        } else if(j.action==='logout_session'){
          sessions.delete(j.sessionToken);res.end(JSON.stringify({ok:true}));
        } else if (j.action === 'magic') {
          state.counts.magic++; state.lastMagic = j;
          res.end(JSON.stringify(state.magicOk
            ? {ok: true, endpoint: `http://127.0.0.1:${server.address().port}/realtime`, viewToken: 'dummy-view-token', admin: false}
            : {ok: false}));
        } else if (j.action === 'read_view') {
          assert.equal(url.pathname,'/realtime');state.counts.poll++;
          if (j.token !== 'dummy-view-token') { res.end(JSON.stringify({ok: false})); return; }
          if (state.pollFails) { res.statusCode = 500; res.end('{}'); return; }
          res.end(JSON.stringify(state.noBoard
            ? {ok: true, rev: '0'}
            : {ok: true, rev: String(state.rev), board: state.board,historyCursor,...(historyChanged&&Number.isSafeInteger(j.historyAfter)&&j.historyAfter<historyCursor?{historyChanged}:{})}));
        } else if(j.action==='show_history'){
          assert.equal(url.pathname,'/realtime');
          if(j.token!=='dummy-view-token'){res.writeHead(403);res.end('{}');return;}
          const command={action:'show_history',id:j.id,cursor:++displayCursor};
          for(const client of displayClients)client.write(`data: ${JSON.stringify(command)}\n\n`);
          res.end(JSON.stringify({ok:true,...command}));
        } else if(j.action?.startsWith('magic_admin_')){
          assert.equal(j.credential,undefined);
          const expiresAt=sessions.get(j.sessionToken);
          if(!expiresAt||expiresAt<=Date.now()){res.end(JSON.stringify({ok:false,error:'forbidden'}));return;}
          if(j.action==='magic_admin_revoke')adminToken=null;
          if(j.action==='magic_admin_issue'||j.action==='magic_admin_rotate')adminToken=j.newToken;
          res.end(JSON.stringify({ok:true,active:!!adminToken,token:adminToken,expiresAt}));
        } else if(j.action==='publish_view'){
          postRequests.push(j);
          if(postFails){res.statusCode=503;res.end('{}');return;}
          state.rev=Date.now();state.board=j.board;res.end(JSON.stringify({ok:true,rev:String(state.rev)}));
        } else if(j.action==='insert_history'){
          postRequests.push(j);
          const id=await historyId(j.board);const rev=String(Math.max(Date.now(),state.rev+1,...[...archives.values()].map(e=>Number(e.rev)+1)));
          archives.set(id,{id,rev,board:j.board,inserted:true});
          const item={action:'insert_history',id,rev,board:j.board};
          for(const client of displayClients)client.write(`data: ${JSON.stringify(item)}\n\n`);
          res.end(JSON.stringify({ok:true,inserted:true,id,rev}));
        } else if(j.action==='publish_fallback'){
          postRequests.push(j);pendingPost=j;res.end(JSON.stringify({ok:true,queued:true}));
        } else if(j.action==='fallback_get'){
          res.end(JSON.stringify({ok:true,pending:pendingPost}));
        } else if(j.action==='fallback_ack'){
          if(pendingPost?.postId===j.postId)pendingPost=null;res.end(JSON.stringify({ok:true,cleared:true}));
        } else if(j.action==='prepare_history_delete'){
          assert.equal(url.pathname,'/realtime');
          if(j.token!=='dummy-view-token'||j.expectedRev!==String(state.rev)){res.writeHead(409);res.end('{}');return;}
          const replacing=await historyId(state.board)===j.id;
          if(replacing){state.rev++;state.board=j.board;}
          res.end(JSON.stringify({ok:true,rev:String(state.rev),replaced:replacing}));
        } else if(j.action==='history_delete'){
          assert.equal(url.pathname,'/gas');
          if(j.token!=='dummy-view-token'){res.writeHead(403);res.end('{}');return;}
          archives.delete(j.id);deletedIds.add(j.id);res.end(JSON.stringify({ok:true,deleted:true}));
        } else if(j.action==='history_list'){
          res.end(JSON.stringify({ok:true,entries:[...archives.values()].map(({id,rev,inserted,contentId})=>({id,rev,...(inserted?{inserted:true}:{}),...(contentId?{contentId}:{})})),deletedIds:(j.knownIds||[]).filter(id=>deletedIds.has(id))}));
        } else if(j.action==='history_put'){
          const id=await historyId(j.board),old=archives.get(id);if(id===blockedArchiveId){res.writeHead(503);res.end('{}');return;}if(deletedIds.has(id)){res.end(JSON.stringify({ok:true,deleted:true,entry:{id,rev:j.rev}}));return;}if(!old||(!old.contentId&&Number(j.rev)<Number(old.rev)))archives.set(id,{id,rev:j.rev,board:j.board,...(j.inserted?{inserted:true}:{})});
          res.end(JSON.stringify({ok:true,entry:{id,rev:archives.get(id).rev}}));
        } else if(j.action==='history_prepare_edit'){
          assert.equal(url.pathname,'/realtime');prepareRequests.push(j);
          const id=await historyId(state.board);
          if(j.token!=='dummy-view-token'){res.end(JSON.stringify({ok:false,error:'forbidden'}));return;}
          if(j.id!==id||j.expectedContentId!==id){res.end(JSON.stringify({ok:false,error:'current board changed'}));return;}
          if(deletedIds.has(id)){res.end(JSON.stringify({ok:false,error:'history deleted'}));return;}
          const entry=archives.get(id)??{id,rev:String(state.rev),board:state.board};archives.set(id,entry);
          res.end(JSON.stringify({ok:true,entry,editable:true}));
        } else if(j.action==='history_restore_info'||j.action==='history_restore_live'){
          assert.equal(url.pathname,'/realtime');const id=await historyId(state.board),rev=String(state.rev);
          if(j.token!=='dummy-view-token'||j.id!==id){res.end(JSON.stringify({ok:false,error:'current board changed'}));return;}
          if(!deletedIds.has(id)){res.end(JSON.stringify({ok:false,error:'history restore changed'}));return;}
          if(j.action==='history_restore_info'){res.end(JSON.stringify({ok:true,id,rev,tombstone:'1'}));return;}
          restoreRequests.push(j);
          if(j.expectedRev!==rev||j.expectedContentId!==id||j.expectedTombstone!=='1'){res.end(JSON.stringify({ok:false,error:'history restore changed'}));return;}
          const entry={id,rev,board:state.board};archives.set(id,entry);deletedIds.delete(id);
          res.end(JSON.stringify({ok:true,retained:true,entry,editable:true}));
        } else if(j.action==='history_get'){
          const entry=archives.get(j.id);res.end(JSON.stringify(entry?{ok:true,entry,editable:j.edit===true,...(heldHistory.has(j.id)?{pending:true}:{})}:{ok:false,error:'not found'}));
        } else if(j.action==='history_update'){
          postRequests.push({...j,route:url.pathname});
          if(j.token!=='dummy-view-token'){res.end(JSON.stringify({ok:false,error:'forbidden'}));return;}
          const old=archives.get(j.id);
          if(!old||(old.contentId??old.id)!==j.expectedContentId){res.end(JSON.stringify({ok:false,error:'history conflict'}));return;}
          const entry={...old,board:j.board,contentId:await historyId(j.board)};archives.set(j.id,entry);
          if(url.pathname==='/realtime'){
            historyChanged={action:'history_updated',id:j.id,cursor:++historyCursor,entry,pending:true};
            for(const client of displayClients)client.write(`data: ${JSON.stringify(historyChanged)}\n\n`);
          }
          res.end(JSON.stringify({ok:true,entry,...(url.pathname==='/realtime'?{pending:true}:{})}));
        } else {
          if (j.action === 'render_timing') state.counts.timing++;
          if (j.action === 'write_view') { state.counts.writes++;res.end(JSON.stringify({ok:false}));return; }
          res.end(JSON.stringify({ok: true}));
        }
      });
      return;
    }
    if(url.searchParams.get('page')==='magic'){
      // Stand-in for the GAS-served key screen (real page is unit-tested
      // in whiteboard-gas): same header, session from the fragment.
      res.setHeader('content-type','text/html');
      res.end(`<!doctype html><html lang="ja"><head><meta charset="UTF-8"><style>
        *{box-sizing:border-box}body{margin:0}.wb-header{display:flex;align-items:center;height:42px;padding:4px 8px;background:#fff}
        .wb-tabs{display:flex;gap:3px}.tab{width:32px;height:30px;display:inline-flex;align-items:center;justify-content:center}
        </style></head><body><header class="wb-header"><nav class="wb-tabs">
        <a class="tab" href="/">表示</a><a class="tab" href="/post/">投稿</a>
        <a class="tab" href="#" aria-current="page">鍵</a></nav><span id="status">準備中</span></header>
        <main><h1>マジックリンク管理</h1><section id="management" hidden><h2 id="state"></h2>
        <button id="copy-link">マジックリンクをコピー</button>
        <button id="issue">発行</button><button id="rotate">再発行</button><button id="revoke">無効化</button>
        </section></main><script>
        var session=new URLSearchParams(location.hash.slice(1)).get('session');
        history.replaceState(null,'',location.pathname+location.search);
        var token=null;
        function el(id){return document.getElementById(id)}
        function refresh(){el('management').hidden=!session;el('state').textContent=token?'発行済み':'未発行';
          el('copy-link').disabled=!token;el('issue').disabled=!!token;
          el('rotate').disabled=!token;el('revoke').disabled=!token}
        function request(action,fields){var body={action:action,sessionToken:session};
          for(var k in fields||{})body[k]=fields[k];
          return fetch('/gas',{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify(body)})
            .then(r=>r.json()).then(d=>{if(!d.ok)throw Error(d.error);return d})}
        function accept(r){token=r.active?r.token:null}
        request('magic_admin_status').then(r=>{accept(r);el('status').textContent='認証済み';refresh()})
          .catch(()=>{session=null;el('status').textContent='管理できません';refresh()});
        el('copy-link').addEventListener('click',()=>{navigator.clipboard.writeText(location.origin+'/#magic='+token)
          .then(()=>{el('status').textContent='リンクをコピーしました'})});
        ['issue','rotate','revoke'].forEach(a=>el(a).addEventListener('click',()=>{
          if(a!=='issue'&&!confirm('続けますか？'))return;
          var fields={expectedToken:token};
          if(a!=='revoke')fields.newToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
          request('magic_admin_'+a,fields).then(r=>{accept(r);
            el('status').textContent=a==='revoke'?'リンクを無効化しました':'リンクを発行しました';refresh()});
        }));
        </script></body></html>`);
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ok: false, error: 'login required'}));
    return;
  }
  if(['/magic/app.js','/whiteboard/magic/app.js'].includes(url.pathname)){res.setHeader('content-type','text/javascript');res.end(magicBundle.contents);return;}
  if(['/magic/','/whiteboard/magic/'].includes(url.pathname)){res.setHeader('content-type','text/html');res.end(magicHtml);return;}
  if(['/post/app.js','/whiteboard/post/app.js'].includes(url.pathname)){res.setHeader('content-type','text/javascript');res.end(postBundle.contents);return;}
  if(['/post/','/whiteboard/post/'].includes(url.pathname)||/^\/(whiteboard\/)?post\/[a-f0-9]{64}$/.test(url.pathname)){res.setHeader('content-type','text/html');res.end(postHtml);return;}
  if (['/config.js','/whiteboard/config.js'].includes(url.pathname)) {
    res.setHeader('content-type', 'text/javascript');
    res.end(`window.BOARD_ENDPOINT='http://127.0.0.1:${server.address().port}/gas';window.GOOGLE_CLIENT_ID='dummy-client-id';`);
    return;
  }
  if (url.pathname.endsWith('/app.js')) {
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
async function newPage(viewport = {width: 1280, height: 800}, opts = {}) {
  const context = await browser.newContext({viewport, userAgent: opts.userAgent,...(opts.touch?{hasTouch:true,isMobile:true}:{})});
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
  if(!opts.realSse)await page.addInitScript(() => {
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
const waitText = (p, t, timeout=10000) => p.waitForFunction(
  expected => document.querySelector('.wb-text')?.textContent === expected, t, {timeout});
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
    assert.equal(await page.locator('#status').textContent(), 'ログイン');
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
    assert.equal(state.lastAuth.sessionVersion,1);
  });

  await check('セッションが保存され、リロード後もログイン不要', async () => {
    const saved = await page.evaluate(() => localStorage.getItem('wb-session'));
    assert.ok(saved && JSON.parse(saved).viewToken === 'dummy-view-token' && JSON.parse(saved).adminToken === undefined && JSON.parse(saved).credential === undefined);
    assert.match(JSON.parse(saved).sessionToken,/^[a-f0-9]{64}$/);
    assert.equal(await page.locator('#display-link').getAttribute('aria-current'), 'page');
    assert.equal(await page.locator('#post-link').isVisible(), true);
    assert.equal(await page.locator('#magic-link').isVisible(), true);
    await page.reload();
    await waitText(page, 'ダミーの図1');
    assert.equal(await page.locator('#dummy-login').count(), 0);
    assert.equal(await page.locator('#logout').isVisible(), true);
    const authCount=state.counts.auth;
    await page.locator('#magic-link').click();
    await page.waitForSelector('#management:not([hidden])');
    assert.equal(await page.locator('#dummy-login').count(),0);
    assert.equal(state.counts.auth,authCount);
    if(process.env.WB_AUTH_SCREENSHOT)await page.screenshot({path:process.env.WB_AUTH_SCREENSHOT});
    await page.getByRole('link',{name:'表示'}).click();
    await waitText(page,'ダミーの図1');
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

  await check('図を投稿（SSE）すると画面が切り替わる', async () => {
    await emit(2, board(2, 'ダミーの図2'));
    await waitText(page, 'ダミーの図2');
    assert.equal(await page.evaluate(() => document.body.dataset.revision), '2');
  });

  await check('ポーリングでも新しい図に切り替わる', async () => {
    state.rev = 4; state.board = board(4, 'ポーリングの図');
    await waitText(page, 'ポーリングの図');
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

  await check('オブジェクト50件の図が表示される', async () => {
    const objects = [{id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'}];
    for (let i = 0; i < 49; i++) {
      objects.push(text(`t${i}`, 60 + (i % 7) * 160, 40 + Math.floor(i / 7) * 85, 150, 20, `項目${i}`));
    }
    await emit(9, {schema: 1, demo: true, objects});
    await page.waitForFunction(() => document.querySelectorAll('.wb-text').length === 49);
    assert.equal(await firstText(page), '項目0');
  });

  await check('PowerPointを表示中の図の個別URLのIDで保存できる', async () => {
    await page.waitForURL(/\/whiteboard\/[a-f0-9]{64}$/);
    const id = new URL(page.url()).pathname.split('/').at(-1);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#pptx-save'),
    ]);
    assert.equal(download.suggestedFilename(), `${id}.pptx`);
    assert.ok((await stat(await download.path())).size > 1000, 'pptx should not be empty');
    assert.match(await page.locator('#status').textContent(), /保存しました|接続中/);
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

  await check('縦長資料がスマホ・PCに収まり縦横の変更も反映される', async () => {
    state.rev = 12; state.board = {schema: 1, demo: true, orientation: 'portrait', objects: [
      {id:'bg', type:'rect', x:0,y:0,w:675,h:1200,color:'#ffffff'},
      text('title',60,40,150,20,'縦長テスト'),
      text('bottom',60,1100,500,25,'最後の行'),
    ]};
    await emit(12,state.board); await waitText(page,'縦長テスト');
    for(const [w,h] of [[390,844],[1280,800]]){
      const m=await aspect(w,h);
      const scale=Math.min(m.stageW/675,m.stageH/1200);
      assert.ok(Math.abs(m.elW-150*scale)<2);
      assert.ok(Math.abs(m.left-(60*scale+(m.stageW-675*scale)/2))<2);
      assert.ok(Math.abs(m.top-(40*scale+(m.stageH-1200*scale)/2))<2);
      assert.ok(Math.abs(m.font-20*scale)<1);
      assert.ok(await page.evaluate(()=>{
        const a=document.querySelector('#stage').getBoundingClientRect();
        const b=document.querySelectorAll('.wb-text')[1].getBoundingClientRect();
        return b.top>=a.top&&b.bottom<=a.bottom+1&&b.right<=a.right+1;
      }));
    }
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
    assert.equal(await page.evaluate(()=>location.pathname),'/whiteboard/'+await historyId(state.board));
  });

  await check('PCではテレビ対策が無効（動画・タイマーなし）', async () => {
    assert.equal(await page.evaluate(() => document.body.dataset.tvKeepAwake), undefined);
    assert.equal(await page.locator('#tv-keep-awake-video').count(), 0);
    assert.equal(await page.locator('#tv-keep-awake-dot').count(), 0);
  });

  await check('テレビUAでは対策が有効でログイン・描画も壊れない', async () => {
    const {context: c3, page: p3} = await newPage({width: 1920, height: 1080},
      {userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36'});
    await p3.goto(base);
    await p3.waitForSelector('#dummy-login');
    assert.equal(await p3.evaluate(() => document.body.dataset.tvKeepAwake), '1');
    const v = p3.locator('#tv-keep-awake-video');
    assert.equal(await v.count(), 1);
    assert.equal(await v.evaluate(el => el.muted && el.loop && el.playsInline), true);
    assert.ok(await v.evaluate(el => el.getBoundingClientRect().width) > 100);
    assert.equal(await p3.locator('#tv-keep-awake-dot').count(), 1);
    await p3.click('#dummy-login');
    await waitText(p3, '更新後の図');
    await c3.close();
  });

  await check('?tv=1で有効、?tv=0でテレビUAでも無効', async () => {
    const {context: c4, page: p4} = await newPage();
    await p4.goto(base + '?tv=1');
    assert.equal(await p4.evaluate(() => document.body.dataset.tvKeepAwake), '1');
    await c4.close();
    const {context: c5, page: p5} = await newPage({width: 1920, height: 1080},
      {userAgent: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)'});
    await p5.goto(base + '?tv=0');
    assert.equal(await p5.evaluate(() => document.body.dataset.tvKeepAwake), undefined);
    assert.equal(await p5.locator('#tv-keep-awake-video').count(), 0);
    await c5.close();
  });

  await check('バナー切替でPCでも有効化でき、iPhone幅で一段', async () => {
    const {context: c6, page: p6} = await newPage({width: 390, height: 844});
    await p6.goto(base);
    await p6.waitForSelector('#keep-awake');
    assert.equal(await p6.locator('#keep-awake svg').count(), 1);
    assert.equal(await p6.locator('#keep-awake rect').getAttribute('fill'), 'none');
    assert.equal(await p6.locator('#keep-awake').getAttribute('aria-pressed'), 'false');
    assert.match(await p6.locator('#keep-awake').getAttribute('title'), /通常表示中/);
    assert.equal(await p6.evaluate(() => document.body.dataset.tvKeepAwake), undefined);
    await p6.click('#keep-awake');
    assert.equal(await p6.locator('#keep-awake rect').getAttribute('fill'), '#fbbf24');
    assert.equal(await p6.locator('#keep-awake').getAttribute('aria-pressed'), 'true');
    assert.match(await p6.locator('#keep-awake').getAttribute('title'), /画面常時表示中/);
    assert.equal(await p6.evaluate(() => getComputedStyle(document.querySelector('#keep-awake')).backgroundColor), 'rgb(255, 240, 194)');
    assert.equal(await p6.evaluate(() => { const b = document.querySelector('#keep-awake'); return b.scrollWidth <= b.clientWidth; }), true);
    assert.equal(await p6.evaluate(() => document.body.dataset.tvKeepAwake), '1');
    assert.equal(await p6.locator('#tv-keep-awake-video').count(), 0); // PC/phone: Wake Lock only
    assert.equal(await p6.evaluate(() => document.fullscreenElement), null);
    const oneLine = await p6.evaluate(() => {
      const h = document.querySelector('header');
      const tops = [...h.querySelectorAll('strong,#status,button:not([hidden]),a:not([hidden])')].filter(el=>el.getBoundingClientRect().height>0).map(el => Math.round(el.getBoundingClientRect().top));
      return h.getBoundingClientRect().height < 48 && Math.max(...tops) - Math.min(...tops) < 12;
    });
    assert.equal(oneLine, true);
    await p6.click('#keep-awake');
    assert.equal(await p6.evaluate(() => document.body.dataset.tvKeepAwake), undefined);
    assert.equal(await p6.locator('#tv-keep-awake-video').count(), 0);
    await c6.close();
  });

  await check('スマホの履歴ボタンは大きく、PPTから離れ、連打で拡大しないCSSを持つ', async () => {
    const original=page.viewportSize();
    try{
      for(const width of [320,390]){
        await page.setViewportSize({width,height:844});
        await page.waitForFunction(()=>document.querySelector('#history-prev').parentElement.id==='local-history-footer');
        const controls=await page.evaluate(()=>{
          const bounds=id=>{const e=document.getElementById(id),r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,touch:getComputedStyle(e).touchAction};};
          return {ppt:bounds('pptx-save'),prev:bounds('history-prev'),next:bounds('history-next'),sharedPicker:bounds('shared-picker'),viewport:innerWidth,boardTouch:getComputedStyle(document.getElementById('stage')).touchAction};
        });
        assert.ok(controls.ppt.bottom<controls.prev.top-8,'PPT is separated vertically from local history controls');
        assert.ok(controls.ppt.right<controls.sharedPicker.left,'PPT is separated horizontally from shared history controls');
        assert.ok(controls.sharedPicker.right<=controls.viewport,'shared picker stays within header');
        assert.ok(controls.prev.width>=38&&controls.next.width>=38);
        assert.ok(controls.prev.height>=34&&controls.next.height>=34);
        assert.equal(controls.prev.touch,'manipulation');assert.equal(controls.next.touch,'manipulation');
        assert.equal(controls.boardTouch,'auto','do not disable board pinch zoom');
        assert.ok(controls.next.right<=controls.viewport,'last history control stays inside viewport');
      }
    } finally {await page.setViewportSize(original);}
  });

  await check('リロード後も通常配信の最新版を表示し、左右矢印で1版ずつ移動する', async () => {
    // Direct realtime remains authoritative; stale GAS is never polled.
    const a=board(100,'履歴A'),b=board(101,'履歴B'),c=board(102,'履歴C');
    await emit(100,a);await waitText(page,'履歴A');
    await emit(101,b);await waitText(page,'履歴B');
    await emit(102,c);await waitText(page,'履歴C');
    await page.waitForFunction(async()=>{
      const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('whiteboard-history',1);q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
      try{const values=await new Promise((resolve,reject)=>{const q=db.transaction('boards','readonly').objectStore('boards').getAll();q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});return values.some(e=>e.rev==='102');}
      finally{db.close();}
    });
    state.rev=102;state.board=c;
    await page.reload();await waitText(page,'履歴C');
    await page.waitForSelector('#history-prev:not([hidden])');
    assert.equal(await page.locator('#copy-board-url').count(),0);
    assert.equal(await page.locator('#history-next').isDisabled(),true);
    assert.equal(await page.evaluate(()=>location.pathname),'/whiteboard/'+await historyId(c));
    await page.click('#history-prev');await waitText(page,'履歴B');
    await statusIs(page, '履歴表示中');
    assert.equal(await page.evaluate(()=>location.pathname),'/whiteboard/'+await historyId(b));
    assert.equal(await page.locator('#history-next').isDisabled(),false);
    await page.click('#history-prev');await waitText(page,'履歴A');
    await page.click('#history-next');await waitText(page,'履歴B');
    await page.click('#history-next');await waitText(page,'履歴C');
    await statusIs(page, '接続中');
    assert.equal(await page.locator('#history-next').isDisabled(),true);
    await page.goBack();await waitText(page,'履歴B');
    assert.equal(await page.evaluate(()=>location.pathname),'/whiteboard/'+await historyId(b));
    await page.goForward();await waitText(page,'履歴C');
    assert.equal(state.rev,102);assert.deepEqual(state.board,c);assert.equal(state.counts.writes,0);
  });

  await check('別ブラウザの最新表示を過去版閲覧で変えず、新着を裏で保存して右端で戻る', async()=>{
    const {context:mirrorContext,page:mirror}=await newPage({width:390,height:844});
    try{
      await mirror.goto(base+'#magic=dummy-magic-token');await waitText(mirror,'履歴C');
      await page.click('#history-prev');await waitText(page,'履歴B');
      assert.equal(await firstText(mirror),'履歴C');assert.equal(state.counts.writes,0);
      const d=board(103,'履歴D');state.rev=103;state.board=d;
      await emit(103,d);await waitText(mirror,'履歴D');
      assert.equal(await firstText(page),'履歴B');await statusIs(page,'履歴表示中');
      await page.click('#history-next');await waitText(page,'履歴C');
      await page.click('#history-next');await waitText(page,'履歴D');await statusIs(page,'接続中');
      assert.equal(state.counts.writes,0);assert.equal(state.rev,103);assert.deepEqual(state.board,d);
      await page.reload();await waitText(page,'履歴D');
    }finally{await mirrorContext.close();}
  });

  await check('個別URLを別ブラウザで開いてもライブ板に書き込まない',async()=>{
    const b=board(200,'共有履歴URL'),id=await historyId(b);archives.set(id,{id,rev:'200',board:b});
    const {context,page:p}=await newPage({width:390,height:844});
    try{await p.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(p,'共有履歴URL');assert.equal(await p.locator('#history-prev').isVisible(),true);assert.equal(await p.locator('#live-board').count(),0);assert.equal(await p.evaluate(()=>window.__esList.length),1);assert.equal(await p.evaluate(()=>location.pathname),'/whiteboard/'+id);}
    finally{await context.close();}
  });

  await check('投稿画面: magic認証、JSONプレビュー、通常配信、GASフォールバック',async()=>{
    const {context,p}=await (async()=>{const {context,page:p}=await newPage({width:390,height:844});return {context,p};})();
    const viewer=await newPage({width:1280,height:800});
    try{
      const headerBox=async()=>p.evaluate(()=>{const h=document.querySelector('header').getBoundingClientRect();
        const tabs=[...document.querySelectorAll('.wb-tabs .tab')].map(a=>Math.round(a.getBoundingClientRect().width));
        return {height:Math.round(h.height),tabs};});
      // A fresh live viewer is intentional: preceding tests browse pinned URLs.
      await viewer.page.goto(base+'#magic=dummy-magic-token');
      await waitText(viewer.page,state.board.objects.find(o=>o.id==='title').text);
      await statusIs(viewer.page,'接続中');
      await p.goto(base+'post/#magic=dummy-magic-token');assert.equal(await p.locator('#preview-button').count(),0);
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='ログイン済み');
      const postHeader=await headerBox();
      await p.locator('#json').fill('bad');assert.equal(await p.locator('#post-button').isDisabled(),true);
      await p.locator('#json').fill(JSON.stringify(board(1000,'投稿の図')));
      await p.waitForSelector('#preview svg');await p.locator('#post-button').click();
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('通常配信で投稿を受理'));
      await waitText(viewer.page,'投稿の図');
      assert.equal(await viewer.page.locator('#post-link').isVisible(),true);
      assert.match(await viewer.page.locator('#post-link').getAttribute('href'),/whiteboard\/post\/$/);
      assert.equal(await viewer.page.locator('#magic-link').isVisible(),true);
      assert.match(await viewer.page.locator('#magic-link').getAttribute('href'),/whiteboard\/magic\/$/);
      postFails=true;
      await p.locator('#json').fill(JSON.stringify(board(1001,'予備の図')));
      await p.locator('#post-button').click();
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('GASに保存'));
      assert.equal(postRequests.at(-1).postId,postRequests.at(-2).postId);assert.ok(pendingPost);
      postFails=false;
      await waitText(viewer.page,'予備の図',25000);
    }finally{postFails=false;await context.close();await viewer.context.close();}
  });
  await check('マジックリンク管理: 既存の閲覧セッションでは管理不可、Googleログイン後にコピー・再発行・無効化',async()=>{
    const {context,page:p}=await newPage({width:390,height:844});
    try{
      const headerBox=async()=>p.evaluate(()=>{const h=document.querySelector('header').getBoundingClientRect();
        const tabs=[...document.querySelectorAll('.wb-tabs .tab')].map(a=>Math.round(a.getBoundingClientRect().width));
        return {height:Math.round(h.height),tabs};});
      await p.goto(base+'post/#magic=dummy-magic-token');
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='ログイン済み');
      const postHeader=await headerBox();
      await p.getByRole('link',{name:'マジックリンク管理'}).click();
      await p.waitForSelector('#dummy-login');
      assert.deepEqual(await headerBox(),postHeader);
      assert.match(await p.locator('#status').textContent(),/Googleログインが必要です/);
      assert.equal(await p.locator('#management').count(),0);
      await p.click('#dummy-login');await p.waitForURL(/\/gas\?page=magic/);await p.waitForSelector('#management:not([hidden])');
      assert.equal(Math.round((await p.locator('header').boundingBox()).height),42);
      await p.click('#copy-link');
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='リンクをコピーしました');
      assert.equal(await p.evaluate(()=>navigator.clipboard.readText()),base+'#magic='+adminToken);
      // A freshly opened browser using the single link can reach the posting
      // page using the same authentication session, not a second share token.
      const {context:shareContext,page:share}=await newPage({width:390,height:844});
      try{
        await share.goto(base+'#magic='+adminToken);
        await share.waitForSelector('#post-link:not([hidden])');
        await share.locator('#post-link').click();
        await share.waitForFunction(()=>document.querySelector('#status')?.textContent==='ログイン済み');
      }finally{await shareContext.close();}

      const old=adminToken;p.once('dialog',x=>x.dismiss());await p.click('#rotate');assert.equal(adminToken,old);
      p.once('dialog',x=>x.accept());await p.click('#rotate');
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='リンクを発行しました');
      assert.notEqual(adminToken,old);
      p.once('dialog',x=>x.accept());await p.click('#revoke');
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='リンクを無効化しました');
      assert.equal(adminToken,null);
      assert.equal(await p.locator('#copy-link').isDisabled(),true);
      await p.click('#issue');await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='リンクを発行しました');
      assert.match(adminToken,/^[a-f0-9]{64}$/);
      const authCount=state.counts.auth;
      await p.goto(base+'magic/');await p.waitForURL(/\/gas\?page=magic/);await p.waitForSelector('#management:not([hidden])');
      assert.equal(await p.locator('a[aria-current="page"]').textContent(),'鍵');
      // The same owner session persists across reloads and route changes.
      await p.getByRole('link',{name:'表示'}).click();
      await waitText(p,'予備の図');
      assert.deepEqual(await headerBox(),postHeader);
      assert.equal(await p.locator('#logout').isVisible(),true);
      await p.locator('#magic-link').click();
      await p.waitForURL(/\/gas\?page=magic/);await p.waitForSelector('#management:not([hidden])');
      assert.equal(state.counts.auth,authCount);
      if(process.env.WB_AUTH_SCREENSHOT)await p.screenshot({path:process.env.WB_AUTH_SCREENSHOT});
      await p.getByRole('link',{name:'表示'}).click();await waitText(p,'予備の図');
      await p.click('#logout');
      assert.equal(await p.evaluate(()=>localStorage.getItem('wb-session')),null);
      await p.goto(base+'magic/');await p.waitForSelector('#dummy-login');
      assert.equal(await p.locator('#management').count(),0);
    }finally{await context.close();}
  });
  await check('表示・投稿・鍵の別タブでログインとログアウトが即時に揃う',async()=>{
    const {context,page:display}=await newPage({width:390,height:844});
    try{
      await context.route('https://accounts.google.com/gsi/client',route=>route.fulfill({
        contentType:'text/javascript',body:`window.google={accounts:{id:{initialize(){},renderButton(el){el.append('Google');},prompt(){},disableAutoSelect(){}}}};`,
      }));
      const magic=await context.newPage(),post=await context.newPage();
      await Promise.all([magic.goto(base+'magic/'),display.goto(base),post.goto(base+'post/')]);
      await display.click('#dummy-login');
      await magic.waitForURL(/\/gas\?page=magic/);await magic.waitForSelector('#copy-link:enabled');
      await display.waitForSelector('#pptx-save:visible');
      await statusIs(post,'ログイン済み');
      const proof=await post.evaluate(()=>JSON.parse(localStorage.getItem('wb-session')).sessionToken);
      await post.click('#logout');
      await display.waitForSelector('#login:visible');
      await post.waitForSelector('#login:visible');
      await magic.goto(base+'magic/');await magic.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('Googleログインが必要です'));
      assert.equal(await display.locator('#pptx-save').isHidden(),true);
      assert.equal(await magic.evaluate(()=>localStorage.getItem('wb-session')),null);
      assert.equal(sessions.has(proof),false);
    }finally{await context.close();}
  });
  await check('共有サムネイル: 2画面で7件飛び、スクロール・取消・最新板不変・端末移動',async()=>{
    const revision=Math.max(Date.now(),state.rev+12,...[...archives.values()].map(e=>Number(e.rev)+12));
    const live=board(revision,'とても新しい図'),liveId=await historyId(live),older=[];
    for(let i=1;i<=8;i++){
      const scene=board(revision-i,'共有履歴 '+i),id=await historyId(scene);older.push({id,scene});
      archives.set(id,{id,rev:String(revision-i),board:scene});
    }
    const target=older[6];
    state.rev=revision;state.board=live;
    const makeScreen=viewport=>newPage(viewport,{realSse:true});
    const first=await makeScreen({width:1200,height:650}),second=await makeScreen({width:390,height:844});
    try{
      for(const screen of [first,second]){
        await screen.page.goto(base+'#magic=dummy-magic-token');await waitText(screen.page,'とても新しい図');
      }
      const deadline=Date.now()+5000;while(displayClients.size!==2&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
      assert.equal(displayClients.size,2);
      const initialCursor=displayCursor;
      await first.page.waitForFunction(()=>!document.querySelector('#shared-picker').disabled);
      await first.page.click('#shared-picker');
      await first.page.locator('.shared-choice[data-id="'+target.id+'"]').waitFor();
      const order=await first.page.locator('.shared-choice').evaluateAll(nodes=>nodes.map(x=>x.dataset.id));
      assert.deepEqual(order.slice(0,9),[liveId,...older.map(e=>e.id)]);assert.ok(order.length<=20);
      assert.equal(await first.page.locator('.shared-choice').first().getAttribute('aria-current'),'true');
      assert.deepEqual(await first.page.locator('.shared-badge:visible').allTextContents(),['最新・表示中']);
      assert.equal(await first.page.locator('.shared-label').count(),0);
      assert.match(await first.page.locator('.shared-choice').first().getAttribute('aria-label'),/図 1・最新・表示中：とても新しい図/);
      const preview=await first.page.locator('.shared-preview').first().boundingBox();assert.ok(preview.width>=200);
      assert.match(await first.page.locator('.shared-choice').first().locator('svg').textContent(),/とても新しい図/);
      assert.equal(displayCursor,initialCursor);
      const scroll=await first.page.locator('#shared-list').evaluate(e=>({height:e.clientHeight,content:e.scrollHeight}));
      assert.ok(scroll.content>scroll.height);assert.ok(scroll.height<=460);
      if(process.env.WHITEBOARD_PICKER_SCREENSHOT_DIR)await first.page.screenshot({path:process.env.WHITEBOARD_PICKER_SCREENSHOT_DIR+'/picker-desktop.png'});
      await first.page.keyboard.press('Escape');assert.equal(await first.page.locator('#shared-panel').isHidden(),true);
      assert.equal(displayCursor,initialCursor);
      await first.page.click('#shared-picker');await first.page.locator('.shared-choice[data-id="'+target.id+'"]').click();
      for(const screen of [first,second]){
        await waitText(screen.page,'共有履歴 7');
        assert.equal(new URL(screen.page.url()).pathname,'/whiteboard/'+target.id);
        await statusIs(screen.page,'履歴表示中');
      }
      assert.equal(displayCursor,initialCursor+1);
      assert.equal(state.rev,revision);assert.deepEqual(state.board,live);assert.equal(state.counts.writes,0);
      const fresh=await makeScreen({width:1200,height:650});
      try{await fresh.page.goto(base+'#magic=dummy-magic-token');await waitText(fresh.page,'とても新しい図');}
      finally{await fresh.context.close();}
      await first.page.waitForFunction(()=>document.querySelector('#history-next').parentElement.id==='stage');
      await first.page.click('#history-next');await waitText(first.page,'共有履歴 6');
      assert.equal(await firstText(second.page),'共有履歴 7');assert.equal(displayCursor,initialCursor+1);
      await second.page.click('#shared-picker');
      await second.page.locator('.shared-choice[data-id="'+target.id+'"]').waitFor();
      assert.equal(await second.page.locator('.shared-choice[data-id="'+target.id+'"]').getAttribute('aria-current'),'true');
      assert.equal(await second.page.locator('.shared-badge:visible').count(),2);
      assert.deepEqual((await second.page.locator('.shared-badge:visible').allTextContents()).sort(),['最新','表示中'].sort());
      const mobile=await second.page.locator('#shared-panel').boundingBox();assert.ok(mobile.x>=0&&mobile.x+mobile.width<=390);
      if(process.env.WHITEBOARD_PICKER_SCREENSHOT_DIR)await second.page.screenshot({path:process.env.WHITEBOARD_PICKER_SCREENSHOT_DIR+'/picker-mobile.png'});
      await second.page.locator('#shared-close').click();assert.equal(displayCursor,initialCursor+1);
      await second.page.click('#shared-picker');await second.page.locator('.shared-choice[data-id="'+liveId+'"]').click();
      await waitText(second.page,'とても新しい図');await waitText(first.page,'とても新しい図');
      assert.equal(displayCursor,initialCursor+2);
      await first.page.context().setOffline(true);
      await first.page.waitForFunction(()=>document.querySelector('#shared-picker').disabled);
      assert.equal(await first.page.locator('#history-prev').isEnabled(),true);
      await first.page.context().setOffline(false);
    }finally{await first.context.close();await second.context.close();}
  });

  await check('端末移動ボタンはスマホ・タブレットの4通りの実際の余白か独立フッターに収まる',async()=>{
    const originalBoard=state.board,originalRevision=state.rev;
    try{for(const orientation of ['landscape','portrait'])for(const viewport of [{width:390,height:844},{width:844,height:390}]){
      const revision=Math.max(Date.now(),state.rev+2);
      const scene={...board(revision,'余白テスト'),orientation};
      scene.objects=[text('title',30,30,300,40,'余白テスト')];
      state.rev=revision;state.board=scene;
      const {context,page:p}=await newPage(viewport);
      try{
        await p.goto(base+'#magic=dummy-magic-token');await waitText(p,'余白テスト');
        await p.waitForFunction(()=>!document.querySelector('#history-prev').hidden);
        const width=orientation==='landscape'?1200:675,height=orientation==='landscape'?675:1200;
        const measure=()=>p.evaluate(({width,height})=>{
          const stage=document.querySelector('#stage').getBoundingClientRect();
          const fit=Math.min(stage.width/width,stage.height/height),gutter=(stage.width-width*fit)/2;
          const right=stage.right-gutter,left=stage.left+gutter;
          const a=document.querySelector('#history-prev'),b=document.querySelector('#history-next');
          const ar=a.getBoundingClientRect(),br=b.getBoundingClientRect();
          return {gutter,local: a.parentElement.id,localNext:b.parentElement.id,ar:{left:ar.left,right:ar.right,top:ar.top,bottom:ar.bottom,width:ar.width},br:{left:br.left,right:br.right,top:br.top,bottom:br.bottom,width:br.width},left,right,stageBottom:stage.bottom};
        },{width,height});
        let m=await measure();
        const expected=m.gutter>=44? 'stage':'local-history-footer';
        // The fallback itself can make the gutter slightly wider; do not
        // insist on moving it back into a board that otherwise has no margin.
        if(expected==='local-history-footer')assert.equal(m.local,expected);
        assert.equal(m.local,m.localNext);
        if(m.local==='stage'){
          assert.ok(m.ar.right<=m.left+1&&m.br.left>=m.right-1);
          assert.ok(m.ar.width>=44&&m.br.width>=44);
        }else assert.ok(m.ar.top>=m.stageBottom-1&&m.br.top>=m.stageBottom-1);
        if(process.env.WB_NAV_SCREENSHOT)await p.screenshot({path:process.env.WB_NAV_SCREENSHOT+'-'+orientation+'-'+viewport.width+'.png'});
      }finally{await context.close();}
    }}finally{state.board=originalBoard;state.rev=originalRevision;}
  });

  await check('バナー: iPhone幅で細く一段に収まり画面アイコンがはみ出さない',async()=>{
    const {context,page:p}=await newPage({width:390,height:844});
    try{
      const measure=()=>p.evaluate(()=>{
        const h=document.querySelector('header'),hr=h.getBoundingClientRect();
        const keep=document.querySelector('#keep-awake');
        const tabs=[...document.querySelectorAll('.wb-tabs .tab')].map(a=>Math.round(a.getBoundingClientRect().width));
        return {height:Math.round(hr.height),tabs,
          headerScroll:h.scrollWidth,headerClient:h.clientWidth,
          docScroll:document.documentElement.scrollWidth,
          keepText:keep?.textContent||null,keepFill:keep?.querySelector('rect')?.getAttribute('fill')||null,
          keepFits:keep?keep.scrollWidth<=keep.clientWidth:null,
          keepRight:keep?Math.round(keep.getBoundingClientRect().right):null};
      });
      await p.goto(base+'#magic=dummy-magic-token');
      await statusIs(p,'接続中');
      let m=await measure();
      assert.equal(m.height,42);assert.ok(m.headerScroll<=m.headerClient);
      assert.ok(m.docScroll<=390);assert.equal(m.keepText,null);assert.equal(m.keepFill,'none');
      assert.equal(m.keepFits,true);assert.ok(m.keepRight<=390);
      await p.locator('#keep-awake').click();
      m=await measure();
      assert.equal(m.keepText,null);assert.equal(m.keepFill,'#fbbf24');assert.equal(m.keepFits,true);
      assert.ok(m.headerScroll<=m.headerClient);
      const displayTabs=m.tabs;
      await p.locator('#post-link').click();
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='ログイン済み');
      m=await measure();
      assert.equal(m.height,42);assert.deepEqual(m.tabs,displayTabs);
      assert.ok(m.headerScroll<=m.headerClient);assert.ok(m.docScroll<=390);
      await p.getByRole('link',{name:'マジックリンク管理'}).click();
      await p.waitForSelector('#dummy-login');
      m=await measure();
      assert.equal(m.height,42);assert.deepEqual(m.tabs,displayTabs);
      assert.ok(m.headerScroll<=m.headerClient);assert.ok(m.docScroll<=390);
    }finally{await context.close();}
  });

  await check('編集: 表示中の図を/post/<ハッシュ>で開いて保存すると新しい図になる',async()=>{
    const {context,page:p}=await newPage({width:390,height:844});
    try{
      await p.goto(base+'#magic=dummy-magic-token');
      await waitText(p,'とても新しい図');
      const href=await p.locator('#edit-link').getAttribute('href');
      assert.match(href,/\/post\/[a-f0-9]{64}$/);
      await p.locator('#edit-link').click();
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('編集中'));
      const json=JSON.parse(await p.locator('#json').inputValue());
      assert.equal(json.objects.find(o=>o.id==='title').text,'とても新しい図');
      json.objects.find(o=>o.id==='title').text='編集後の図';
      await p.locator('#json').fill(JSON.stringify(json));
      await p.locator('#post-button').click();
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('通常配信で投稿を受理'));
      assert.match(p.url(),/\/post\/[a-f0-9]{64}$/);
      assert.notEqual(p.url(),href);
      await p.getByRole('link',{name:'表示'}).click();
      await waitText(p,'編集後の図');
    }finally{await context.close();}
  });
  await check('上書き: 同じ履歴URLと順番で図を更新し、ライブを変えない',async()=>{
    const old=board(1,'保存前の履歴'),id=await historyId(old),rev=String(state.rev-1),current=state.board,liveRev=state.rev;
    archives.set(id,{id,rev,board:old});
    const first=await newPage({width:390,height:844}), second=await newPage({width:390,height:844},{realSse:true});
    try{
      const p=first.page,other=second.page;
      await p.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(p,'保存前の履歴');
      await other.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(other,'保存前の履歴');
      const connectedBy=Date.now()+5000;while(displayClients.size===0&&Date.now()<connectedBy)await new Promise(r=>setTimeout(r,25));
      assert.ok(displayClients.size>0);
      await p.locator('#edit-link').click();await p.waitForSelector('#save-history:enabled');
      const editor=p.url(),json=JSON.parse(await p.locator('#json').inputValue());
      json.objects.find(o=>o.id==='title').text='保存後の履歴';
      await p.locator('#json').fill(JSON.stringify(json));
      await p.locator('#save-history').click();
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent.startsWith('同じURLで履歴を保存しました'));
      if(process.env.WHITEBOARD_EDIT_SCREENSHOT)await p.screenshot({path:process.env.WHITEBOARD_EDIT_SCREENSHOT});
      assert.equal(postRequests.at(-1).route,'/realtime');
      assert.equal(p.url(),editor);assert.equal(archives.get(id).rev,rev);assert.equal(state.rev,liveRev);assert.equal(state.board,current);
      await p.goBack();await waitText(p,'保存後の履歴');assert.equal(new URL(p.url()).pathname,'/whiteboard/'+id);
      await waitText(other,'保存後の履歴',8000);
      assert.equal(new URL(other.url()).pathname,'/whiteboard/'+id);
    }finally{archives.delete(id);await first.context.close();await second.context.close();}
  });
  await check('直接文字編集: PC/タッチ画面で白いフォームを出さず、文字・背景・倍率を維持',async()=>{
    const rev=String(Math.max(Date.now(),state.rev+2));
    const scene={schema:1,demo:true,objects:[
      {id:'bg',type:'rect',x:0,y:0,w:1200,h:675,color:'#d6f0e6'},
      text('title',60,100,700,40,'Natural inline text / 自然な文字編集','#bf0000'),
      text('sub',60,300,900,28,'周囲の文字は変えません','#0000bf'),
    ]};
    // Each browser visits its own synthetic ID; cancelling or saving does
    // not depend on unrelated fixtures or the current live board.
    for(const [name,viewport,touch] of [['pc',{width:1280,height:800},false],['touch',{width:390,height:844},true]]){
      const fixture=structuredClone(scene);fixture.objects[1].text+=' '+name;
      const id=await historyId(fixture);archives.set(id,{id,rev,board:fixture});
      const {context,page:p}=await newPage(viewport,{touch,realSse:true});
      const pixels=()=>p.evaluate(()=>{
        const c=document.querySelector('canvas'),data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        let red=0,blue=0,green=0;
        for(let i=0;i<data.length;i+=4){
          const [r,g,b]=[data[i],data[i+1],data[i+2]];
          if(r>140&&g<65&&b<65)red++;
          if(b>140&&r<65&&g<65)blue++;
          if(r===214&&g===240&&b===230)green++;
        }
        return {red,blue,green};
      });
      try{
        await p.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(p,fixture.objects[1].text);
        const target=p.locator('#wb-text-title'),input=p.locator('.wb-inline-input');
        const originalBox=await target.boundingBox(),originalPixels=await pixels();
        const originalScale=await p.evaluate(()=>visualViewport.scale);
        assert.ok(originalPixels.red>10&&originalPixels.blue>10&&originalPixels.green>100);
        if(process.env.WHITEBOARD_INLINE_SCREENSHOT)await p.screenshot({path:process.env.WHITEBOARD_INLINE_SCREENSHOT+'-'+name+'-before.png'});
        if(touch)await target.tap();else await target.click();
        await input.waitFor({state:'visible'});
        const style=await input.evaluate(el=>{
          const c=getComputedStyle(el),parent=getComputedStyle(el.parentElement),box=el.getBoundingClientRect();
          return {background:c.backgroundColor,outline:c.outlineStyle,border:c.borderTopWidth,shadow:c.boxShadow,color:c.color,font:c.fontFamily,weight:c.fontWeight,fontSize:parseFloat(c.fontSize),parentFont:parseFloat(parent.fontSize),scale:new DOMMatrixReadOnly(c.transform).a,x:box.x,y:box.y,width:box.width,active:document.activeElement===el,maxLength:el.maxLength};
        });
        assert.equal(style.background,'rgba(0, 0, 0, 0)');assert.equal(style.outline,'none');assert.equal(style.border,'0px');assert.equal(style.shadow,'none');
        assert.equal(style.color,'rgb(191, 0, 0)');assert.match(style.font,/Arial/);assert.equal(style.weight,'600');assert.equal(style.active,true);assert.equal(style.maxLength,200);
        assert.ok(style.fontSize>=16);assert.ok(Math.abs(style.fontSize*style.scale-style.parentFont)<.1);
        assert.ok(Math.abs(style.x-originalBox.x)<1&&Math.abs(style.y-originalBox.y+style.parentFont*0.09375)<1&&Math.abs(style.width-originalBox.width)<1);
        const editingPixels=await pixels();assert.equal(editingPixels.red,0);assert.equal(editingPixels.blue,originalPixels.blue);assert.ok(editingPixels.green>=originalPixels.green);
        assert.equal(await p.evaluate(()=>visualViewport.scale),originalScale);
        if(process.env.WHITEBOARD_INLINE_SCREENSHOT)await p.screenshot({path:process.env.WHITEBOARD_INLINE_SCREENSHOT+'-'+name+'-editing.png',caret:'initial'});
        await input.dispatchEvent('compositionstart');await input.press('Escape');assert.equal(await input.count(),1);await input.dispatchEvent('compositionend');
        if(!touch){
          await input.press('Escape');await waitText(p,fixture.objects[1].text);assert.equal((await pixels()).red,originalPixels.red);
          await target.focus();await target.press('Enter');
        }
        await input.fill('日本語を自然に編集\n二行目');
        assert.ok(await input.evaluate(el=>el.scrollHeight>=2*parseFloat(getComputedStyle(el).lineHeight)-1));
        await p.locator('#status').click();await waitText(p,'日本語を自然に編集\n二行目');
        await p.waitForFunction(()=>document.querySelector('#text-sync')?.hidden);
        assert.equal(archives.get(id).board.objects[1].text,'日本語を自然に編集\n二行目');
        assert.equal(archives.get(id).board.objects[2].text,fixture.objects[2].text);
      }finally{await context.close();archives.delete(id);}
    }
  });
  await check('直接文字編集: タップとフォーカス解除だけで同じ履歴URLに保存',async()=>{
    const old=board(1,'直接編集前の履歴'),id=await historyId(old),rev=String(state.rev-1),live=state.board,liveRev=state.rev;
    archives.set(id,{id,rev,board:old});
    const first=await newPage({width:390,height:844}),second=await newPage({width:390,height:844},{realSse:true});
    try{
      const p=first.page,other=second.page;
      await p.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(p,'直接編集前の履歴');
      await other.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(other,'直接編集前の履歴');
      const title=p.locator('#wb-text-title'),input=p.locator('.wb-inline-input');
      assert.equal(await p.locator('#text-edit').count(),0);assert.equal(await p.locator('#text-edit-dialog').count(),0);
      await title.click();assert.equal(await input.inputValue(),'直接編集前の履歴');
      await input.fill('取消の文字');await input.press('Escape');await waitText(p,'直接編集前の履歴');
      await title.click();await input.fill('変更された文字');await p.locator('#status').click();
      await waitText(p,'変更された文字');await waitText(other,'変更された文字');
      assert.equal(await input.count(),0);
      assert.equal(new URL(p.url()).pathname,'/whiteboard/'+id);assert.equal(new URL(other.url()).pathname,'/whiteboard/'+id);
      const expected=structuredClone(old);expected.objects[1].text='変更された文字';
      const actual=archives.get(id).board;
      assert.deepEqual(actual.objects.map(o=>({...o,text:o.text??''})),expected.objects.map(o=>({...o,text:o.text??''})));
      assert.equal(archives.get(id).rev,rev);assert.equal(state.rev,liveRev);assert.equal(state.board,live);
      assert.equal(postRequests.at(-1).action,'history_update');assert.equal(postRequests.at(-1).route,'/realtime');
      await p.reload();await waitText(p,'変更された文字');
    }finally{archives.delete(id);await first.context.close();await second.context.close();}
  });
  await check('直接文字編集: 最新フォローの2端末が同じIDで更新、一つの履歴スロット、新規投稿にも追従',async()=>{
    const liveRev=Math.max(Date.now(),state.rev+2),live=board(liveRev,'最新の直接編集前'),id=await historyId(live);
    const prior=board(liveRev-1,'直前の履歴'),priorId=await historyId(prior);archives.set(priorId,{id:priorId,rev:String(liveRev-1),board:prior});
    archives.set(id,{id,rev:String(liveRev),board:live});state.rev=liveRev;state.board=live;
    const first=await newPage({width:390,height:844},{realSse:true}),second=await newPage({width:390,height:844},{realSse:true});
    try{
      const p=first.page,other=second.page;
      // The previous arrow is tested only after the target archive is actually
      // available on this browser. Shared background sync is asynchronous.
      await p.goto(base+'?id='+priorId+'#magic=dummy-magic-token');await waitText(p,'直前の履歴');
      await p.goto(base);await waitText(p,'最新の直接編集前');await statusIs(p,'接続中');
      await other.goto(base+'#magic=dummy-magic-token');await waitText(other,'最新の直接編集前');await statusIs(other,'接続中');
      const originalPath=new URL(p.url()).pathname;
      await p.locator('#wb-text-title').click();await p.locator('.wb-inline-input').fill('最新を文字編集');
      await p.locator('#status').click();
      for(const screen of [p,other]){
        await waitText(screen,'最新を文字編集');await statusIs(screen,'接続中');
        assert.equal(new URL(screen.url()).pathname,originalPath);
        await screen.waitForFunction(()=>document.querySelector('#history-next').disabled);
      }
      assert.equal(archives.get(id).board.objects[1].text,'最新を文字編集');
      assert.equal(state.board,live);assert.equal(state.rev,liveRev);
      await p.locator('#history-prev').click();await waitText(p,'直前の履歴');await statusIs(p,'履歴表示中');
      await p.locator('#history-next').click();await waitText(p,'最新を文字編集');await statusIs(p,'接続中');
      state.rev=liveRev+1;state.board=board(state.rev,'次の新規投稿');
      for(const screen of [p,other])await waitText(screen,'次の新規投稿');
      await p.locator('#history-prev').click();await waitText(p,'最新を文字編集');
      assert.equal(new URL(p.url()).pathname,originalPath);
      await p.locator('#history-next').click();await waitText(p,'次の新規投稿');
    }finally{await first.context.close();await second.context.close();archives.delete(id);archives.delete(priorId);}
  });
  await check('直接文字編集: 未登録の最新図でも配信サーバーの安全な初回登録から同じIDへ即時反映',async()=>{
    const liveRev=Math.max(Date.now(),state.rev+2),live=board(liveRev,'未登録の最新図'),id=await historyId(live);
    state.rev=liveRev;state.board=live;archives.delete(id);blockedArchiveId=id;
    const first=await newPage({width:390,height:844},{realSse:true}),second=await newPage({width:390,height:844},{realSse:true});
    const before=prepareRequests.length;
    try{
      // The mock rejects ordinary history_put for this ID from all viewers.
      // The edit must not depend on background sync or upload its draft.
      for(const screen of [first.page,second.page]){
        await screen.goto(base+'#magic=dummy-magic-token');await waitText(screen,'未登録の最新図');await statusIs(screen,'接続中');
      }
      const p=first.page,other=second.page;assert.equal(archives.has(id),false);
      const originalPath=new URL(p.url()).pathname;
      await p.locator('#wb-text-title').click();await p.locator('.wb-inline-input').fill('未登録図を直接編集');await p.locator('#status').click();
      for(const screen of [p,other]){
        await waitText(screen,'未登録図を直接編集');await statusIs(screen,'接続中');
        assert.equal(new URL(screen.url()).pathname,originalPath);
        await screen.waitForFunction(()=>document.querySelector('#history-next').disabled);
      }
      assert.deepEqual(prepareRequests.slice(before),[{action:'history_prepare_edit',token:'dummy-view-token',id,expectedContentId:id}]);
      assert.equal(archives.get(id).board.objects[1].text,'未登録図を直接編集');
      assert.equal(archives.get(id).rev,String(liveRev));assert.equal(state.board,live);assert.equal(state.rev,liveRev);
      assert.equal(postRequests.at(-1).action,'history_update');
      state.rev=liveRev+1;state.board=board(state.rev,'未登録図編集後の新規投稿');
      for(const screen of [p,other])await waitText(screen,'未登録図編集後の新規投稿');
    }finally{await first.context.close();await second.context.close();archives.delete(id);blockedArchiveId=null;}
  });
  await check('直接文字編集: 削除済み最新図は明示確認だけ復元し、端末下書きと同一IDを保持',async()=>{
    const liveRev=Math.max(Date.now(),state.rev+2),live=board(liveRev,'削除済みの最新図'),id=await historyId(live);
    state.rev=liveRev;state.board=live;archives.delete(id);deletedIds.add(id);blockedArchiveId=id;
    const first=await newPage({width:390,height:844},{realSse:true}),second=await newPage({width:390,height:844},{realSse:true});
    const before=restoreRequests.length;
    try{
      const p=first.page,other=second.page;
      for(const screen of [p,other]){await screen.goto(base+'#magic=dummy-magic-token');await waitText(screen,'削除済みの最新図');await statusIs(screen,'接続中');}
      await p.locator('#wb-text-title').click();await p.locator('.wb-inline-input').fill('復元する下書き');await p.locator('#status').click();
      await p.locator('#text-draft-restore').waitFor({state:'visible'});
      assert.match(await p.locator('#text-sync-status').textContent(),/削除済/);
      assert.equal(archives.has(id),false);assert.equal(await firstText(other),'削除済みの最新図');
      await p.reload();await waitText(p,'復元する下書き');await p.locator('#text-draft-restore').waitFor({state:'visible'});
      p.once('dialog',d=>d.dismiss());await p.locator('#text-draft-restore').click();
      await p.waitForFunction(()=>!document.querySelector('#text-draft-restore').disabled);
      assert.equal(restoreRequests.length,before);assert.equal(deletedIds.has(id),true);
      p.once('dialog',d=>d.accept());await p.locator('#text-draft-restore').click();
      await waitText(other,'復元する下書き');await p.locator('#text-draft-restore').waitFor({state:'hidden'});
      assert.deepEqual(restoreRequests.slice(before),[{action:'history_restore_live',token:'dummy-view-token',id,expectedContentId:id,expectedRev:String(liveRev),expectedTombstone:'1'}]);
      assert.equal(archives.get(id).board.objects[1].text,'復元する下書き');
      assert.equal(archives.get(id).rev,String(liveRev));assert.equal(state.board,live);assert.equal(state.rev,liveRev);
      assert.equal(deletedIds.has(id),false);
      assert.equal(postRequests.at(-1).action,'history_update');
    }finally{await first.context.close();await second.context.close();archives.delete(id);deletedIds.delete(id);blockedArchiveId=null;}
  });
  await check('直接文字編集: API切断中に端末へ保存し再読込、復帰後に同じIDへ順次同期',async()=>{
    const old=board(1,'オフライン前'),id=await historyId(old),rev=String(state.rev-1);
    archives.set(id,{id,rev,board:old});
    const {context,page:p}=await newPage({width:390,height:844});
    let offline=false;
    try{
      for(const endpoint of ['**/gas','**/realtime'])await p.route(endpoint,r=>offline?r.abort():r.continue());
      await p.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(p,'オフライン前');
      offline=true;
      await p.locator('#wb-text-title').click();await p.locator('.wb-inline-input').fill('オフラインの文字');
      await p.locator('#status').click();await waitText(p,'オフラインの文字');
      assert.match(await p.locator('#text-sync-status').textContent(),/端末保存済/);
      await p.locator('#wb-text-sub').click();await p.locator('.wb-inline-input').fill('二番目の文字');await p.locator('#status').click();
      await p.waitForFunction(()=>document.querySelector('#wb-text-sub')?.textContent==='二番目の文字');
      assert.equal(archives.get(id).board.objects[1].text,'オフライン前');
      await p.reload();await waitText(p,'オフラインの文字');
      assert.equal(await p.locator('#wb-text-sub').textContent(),'二番目の文字');
      assert.match(await p.locator('#text-sync-status').textContent(),/端末保存済/);
      offline=false;await p.evaluate(()=>window.dispatchEvent(new Event('online')));
      await p.waitForFunction(()=>document.querySelector('#text-sync')?.hidden);
      assert.equal(archives.get(id).board.objects[1].text,'オフラインの文字');
      assert.equal(archives.get(id).board.objects[2].text,'二番目の文字');
      assert.equal(new URL(p.url()).pathname,'/whiteboard/'+id);
      assert.equal(archives.has(await historyId(archives.get(id).board)),false);
    }finally{offline=false;await context.close();archives.delete(id);}
  });
  await check('直接文字編集: オフライン中に他端末が変更したら競合保留、破棄するまで送らない',async()=>{
    const old=board(1,'競合前'),id=await historyId(old),rev=String(state.rev-1);
    archives.set(id,{id,rev,board:old});
    const {context,page:p}=await newPage();let offline=false;
    try{
      for(const endpoint of ['**/gas','**/realtime'])await p.route(endpoint,r=>offline?r.abort():r.continue());
      await p.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(p,'競合前');
      offline=true;
      await p.locator('#wb-text-title').click();await p.locator('.wb-inline-input').fill('保留する下書き');
      await p.locator('#status').click();await waitText(p,'保留する下書き');
      const changed=structuredClone(old);changed.objects[1].text='他端末の確定版';
      archives.set(id,{id,rev,board:changed,contentId:await historyId(changed)});
      offline=false;await p.evaluate(()=>window.dispatchEvent(new Event('online')));
      await p.locator('#text-draft-discard').waitFor({state:'visible'});
      assert.match(await p.locator('#text-sync-status').textContent(),/競合/);assert.equal(await firstText(p),'保留する下書き');
      assert.equal(archives.get(id).board.objects[1].text,'他端末の確定版');
      await p.reload();await waitText(p,'保留する下書き');assert.match(await p.locator('#text-sync-status').textContent(),/競合/);
      await p.locator('#text-draft-discard').click();await waitText(p,'他端末の確定版');
      assert.equal(archives.get(id).board.objects[1].text,'他端末の確定版');
    }finally{offline=false;await context.close();archives.delete(id);}
  });
  await check('直接文字編集: 配信受付後のGAS競合も端末下書きを保持',async()=>{
    const old=board(1,'配信前'),id=await historyId(old),rev=String(state.rev-1);
    archives.set(id,{id,rev,board:old});heldHistory.add(id);
    const {context,page:p}=await newPage();
    try{
      await p.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(p,'配信前');
      await p.locator('#wb-text-title').click();await p.locator('.wb-inline-input').fill('配信済み下書き');await p.locator('#status').click();
      await waitText(p,'配信済み下書き');await p.waitForFunction(()=>document.querySelector('#text-sync-status')?.textContent.includes('配信済'));
      assert.equal(archives.get(id).board.objects[1].text,'配信済み下書き');
      await p.reload();await waitText(p,'配信済み下書き');
      assert.match(await p.locator('#text-sync-status').textContent(),/配信済/);
      const changed=structuredClone(old);changed.objects[1].text='保存側の競合版';
      archives.set(id,{id,rev,board:changed,contentId:await historyId(changed)});heldHistory.delete(id);
      await p.evaluate(()=>window.dispatchEvent(new Event('online')));
      await p.locator('#text-draft-discard').waitFor({state:'visible'});
      assert.equal(await firstText(p),'配信済み下書き');
      assert.equal(archives.get(id).board.objects[1].text,'保存側の競合版');
    }finally{heldHistory.delete(id);await context.close();archives.delete(id);}
  });
  await check('削除: 編集の右に表示、最新図を削除すると一つ前が最新になり別端末も復活させない',async()=>{
    const revision=Math.max(Date.now(),state.rev+2);
    const prior=board(revision-1,'削除後の最新図'),current=board(revision,'削除する図');
    const priorId=await historyId(prior),currentId=await historyId(current);
    archives.set(priorId,{id:priorId,rev:String(revision-1),board:prior});
    archives.set(currentId,{id:currentId,rev:String(revision),board:current});
    state.rev=revision;state.board=current;
    const first=await newPage({width:390,height:844}),second=await newPage({width:390,height:844});
    try{
      for(const screen of [first,second]){
        await screen.page.goto(base+'#magic=dummy-magic-token');await waitText(screen.page,'削除する図');
      }
      assert.equal(await first.page.locator('#edit-link + #delete-board').isVisible(),true);
      first.page.once('dialog',dialog=>dialog.dismiss());
      await first.page.click('#delete-board');assert.equal(await firstText(first.page),'削除する図');
      first.page.once('dialog',dialog=>dialog.accept());
      await first.page.click('#delete-board');await waitText(first.page,'削除後の最新図');
      await waitText(second.page,'削除後の最新図');
      assert.equal(await historyId(state.board),priorId);assert.equal(archives.has(currentId),false);
      assert.equal(deletedIds.has(currentId),true);
      await second.page.waitForFunction(()=>document.querySelector('#history-next')?.disabled===true);
      const stale=await fetch(base+'gas',{method:'POST',body:JSON.stringify({action:'history_put',token:'dummy-view-token',rev:String(revision),board:current})});
      assert.equal((await stale.json()).deleted,true);assert.equal(archives.has(currentId),false);
    }finally{await first.context.close();await second.context.close();}
  });
  await check('最新図を削除すると、編集済みの一つ前の図が表示され、元の個別URLも残る',async()=>{
    const revision=Math.max(Date.now(),state.rev+2);
    const original=board(revision-1,'前の履歴の元の内容'),edited=board(revision-1,'前の履歴の修正後'),live=board(revision,'削除する最新図');
    const [id,contentId,liveId]=await Promise.all([original,edited,live].map(b=>historyId(b)));
    archives.set(id,{id,rev:String(revision-1),board:edited,contentId});
    archives.set(liveId,{id:liveId,rev:String(revision),board:live});
    state.rev=revision;state.board=live;
    const first=await newPage(),second=await newPage();
    try{
      await first.page.goto(base+'#magic=dummy-magic-token');await waitText(first.page,'削除する最新図');
      first.page.once('dialog',dialog=>dialog.accept());await first.page.click('#delete-board');
      await waitText(first.page,'前の履歴の修正後');
      assert.equal(await historyId(state.board),contentId);assert.ok(deletedIds.has(liveId));
      assert.equal(archives.get(id).rev,String(revision-1));assert.equal(archives.get(id).contentId,contentId);
      await second.page.goto(base+'?id='+id+'#magic=dummy-magic-token');await waitText(second.page,'前の履歴の修正後');
      assert.equal(new URL(second.page.url()).pathname,'/whiteboard/'+id);
    }finally{archives.delete(id);archives.delete(contentId);await first.context.close();await second.context.close();}
  });
  await check('履歴差し込み: 表示は変わらず▶で差し込み順にプレゼンできる',async()=>{
    const {context,page:p}=await newPage({width:390,height:844},{realSse:true});
    try{
      await p.goto(base+'#magic=dummy-magic-token');
      await p.waitForFunction(()=>document.querySelector('#history-next')&&!document.querySelector('#history-next').hidden);
      await p.waitForFunction(()=>document.querySelector('.wb-text')?.textContent);
      const liveTitle=await firstText(p);
      for(const title of ['差し込み1','差し込み2']){
        const r=await fetch(base+'realtime',{method:'POST',body:JSON.stringify({action:'insert_history',token:'dummy-view-token',board:board(Date.now(),title)})});
        assert.equal((await r.json()).inserted,true);
      }
      await p.waitForFunction(()=>{const b=document.querySelector('#history-next');return b&&!b.disabled&&b.textContent==='▶';});
      assert.equal(await firstText(p),liveTitle);
      await p.click('#history-next');await waitText(p,'差し込み1');
      assert.equal(await p.locator('#history-next').textContent(),'▶');
      await p.click('#history-next');await waitText(p,'差し込み2');
      assert.match(p.url(),/\/[a-f0-9]{64}$/);
      // Post screen checkbox inserts without replacing the live figure.
      await p.getByRole('link',{name:'投稿'}).click();
      await p.locator('#json').fill(JSON.stringify(board(Date.now(),'差し込み3')));
      await p.locator('#insert-history').check();
      await p.locator('#post-button').click();
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('履歴に差し込みました'));
    }finally{await context.close();}
  });
  console.log(`\n${results.length} e2e checks passed`);
} finally {
  await browser.close();
  server.close();
}

