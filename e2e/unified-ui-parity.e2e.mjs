// Browser regressions for the normal unified read UI. Synthetic read-only journal transport;
// mutation, durable receipt and fallback are tested by actual daemon/GAS browser CIT.
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {chromium} from 'playwright';
import {createUnifiedUiFixture,board,text} from './unified-ui-fixture.mjs';

const fixture=await createUnifiedUiFixture();
const {base,token,generation,state,records,sessions,append}=fixture;
let browser;
try{browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE_PATH});}catch(error){await fixture.close();throw error;}
async function newPage(viewport = {width: 1280, height: 800}, opts = {}) {
  const context = await browser.newContext({viewport, userAgent: opts.userAgent,...(opts.touch?{hasTouch:true,isMobile:true}:{})});
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {origin: new URL(base).origin});
  const page = await context.newPage();
  await context.route('**/*',route=>new URL(route.request().url()).origin===new URL(base).origin?route.continue():route.abort());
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
const emit = async (_fixtureLabel,b) => {await page.waitForFunction(()=>window.__esList?.some(es=>!es.closed));const id=await append(b);await page.evaluate(g=>window.__emitSse({action:'journal_committed',generation:g}),generation);return id;};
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
    assert.ok(saved);
    const parsed=JSON.parse(saved);
    assert.equal(parsed.viewToken,token);
    for(const forbidden of ['adminToken','credential','fixture'])assert.equal(Object.hasOwn(parsed,forbidden),false,forbidden+' must not be persisted');
    assert.match(parsed.sessionToken,/^[a-f0-9]{64}$/);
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
    await p2.goto(base + '#magic='+fixture.adminToken);
    await waitText(p2, 'ダミーの図1');
    assert.equal(await p2.locator('#logout').isVisible(), true);
    assert.equal(state.lastMagic.token,fixture.adminToken);
    await c2.close();
  });

  await check('図を投稿（SSE）すると画面が切り替わる', async () => {
    await page.waitForFunction(()=>window.__esList?.some(es=>!es.closed));
    const stream=await page.evaluate(()=>window.__esList.at(-1).url);
    assert.equal(new URL(stream).searchParams.get('g'),generation);
    assert.equal(new URL(stream).searchParams.get('t'),token);
    const id=await emit(2, board(2, 'ダミーの図2'));
    await waitText(page, 'ダミーの図2');
    assert.equal(new URL(page.url()).pathname,'/whiteboard/'+id);
    assert.equal(records.at(-1).id,id);
    assert.equal(fixture.headSeq,2);
  });

  await check('ポーリングでも新しい図に切り替わる', async () => {
    const id=await append(board(4,'ポーリングの図'));
    const before=state.counts.poll;
    await waitText(page, 'ポーリングの図');
    assert.equal(new URL(page.url()).pathname,'/whiteboard/'+id);
    assert.ok(state.counts.poll>before);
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
    const portrait = {schema: 1, demo: true, orientation: 'portrait', objects: [
      {id:'bg', type:'rect', x:0,y:0,w:675,h:1200,color:'#ffffff'},
      text('title',60,40,150,20,'縦長テスト'),
      text('bottom',60,1100,500,25,'最後の行'),
    ]};
    await emit(12,portrait); await waitText(page,'縦長テスト');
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
    const pinnedId=new URL(page.url()).pathname.split('/').at(-1);
    const updateId=await emit(13,board(13,'更新後の図'));
    await waitText(page,'更新後の図');
    await page.locator('#history-prev').click();
    await waitText(page,'縦長テスト');
    assert.equal(new URL(page.url()).pathname,'/whiteboard/'+pinnedId);
    await Promise.all([
      page.waitForNavigation({timeout: 10000}),
      page.click('#update-board'),
    ]);
    // Unified reload retains the explicit stable address; next navigates to the new tail.
    await waitText(page,'縦長テスト');
    assert.equal(new URL(page.url()).pathname,'/whiteboard/'+pinnedId);
    await page.locator('#history-next').click();
    await waitText(page,'更新後の図');
    assert.equal(new URL(page.url()).pathname,'/whiteboard/'+updateId);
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


  await check('マジックリンク管理: 既存の閲覧セッションでは管理不可、Googleログイン後にコピー・再発行・無効化',async()=>{
    const {context,page:p}=await newPage({width:390,height:844});
    try{
      const headerBox=async()=>p.evaluate(()=>{const h=document.querySelector('header').getBoundingClientRect();
        const tabs=[...document.querySelectorAll('.wb-tabs .tab')].map(a=>Math.round(a.getBoundingClientRect().width));
        return {height:Math.round(h.height),tabs};});
      await p.goto(base+'post/#magic='+fixture.adminToken);
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='ログイン済み');
      const postHeader=await headerBox();
      await p.getByRole('link',{name:'マジックリンク管理'}).click();
      await p.waitForSelector('#dummy-login');
      assert.deepEqual(await headerBox(),postHeader);
      assert.match(await p.locator('#status').textContent(),/Googleログインが必要です/);
      assert.equal(await p.locator('#management').isHidden(),true);
      await p.click('#dummy-login');await p.waitForURL(/\/magic\/$/);await p.waitForSelector('#management:not([hidden])');
      assert.equal(p.url(),base+'magic/');
      assert.equal(Math.round((await p.locator('header').boundingBox()).height),42);
      await p.click('#copy-link');
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='リンクをコピーしました');
      assert.equal(await p.evaluate(()=>navigator.clipboard.readText()),base+'#magic='+fixture.adminToken);
      // A freshly opened browser using the single link can reach the posting
      // page using the same authentication session, not a second share token.
      const {context:shareContext,page:share}=await newPage({width:390,height:844});
      try{
        await share.goto(base+'#magic='+fixture.adminToken);
        await share.waitForSelector('#post-link:not([hidden])');
        await share.locator('#post-link').click();
        await share.waitForFunction(()=>document.querySelector('#status')?.textContent==='ログイン済み');
      }finally{await shareContext.close();}

      const old=fixture.adminToken;p.once('dialog',x=>x.dismiss());await p.click('#rotate');assert.equal(fixture.adminToken,old);
      p.once('dialog',x=>x.accept());await p.click('#rotate');
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='リンクを発行しました');
      assert.notEqual(fixture.adminToken,old);
      p.once('dialog',x=>x.accept());await p.click('#revoke');
      await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='リンクを無効化しました');
      assert.equal(fixture.adminToken,null);
      assert.equal(await p.locator('#copy-link').isDisabled(),true);
      await p.click('#issue');await p.waitForFunction(()=>document.querySelector('#status')?.textContent==='リンクを発行しました');
      assert.match(fixture.adminToken,/^[a-f0-9]{64}$/);
      const authCount=state.counts.auth;
      await p.reload();await p.waitForURL(/\/magic\/$/);await p.waitForSelector('#management:not([hidden])');
      assert.equal(await p.locator('a[aria-current="page"]').textContent(),'鍵');
      // The same owner session persists across reloads and route changes.
      await p.getByRole('link',{name:'表示'}).click();
      await waitText(p,'更新後の図');
      assert.deepEqual(await headerBox(),postHeader);
      assert.equal(await p.locator('#logout').isVisible(),true);
      await p.locator('#magic-link').click();
      await p.waitForURL(/\/magic\/$/);await p.waitForSelector('#management:not([hidden])');
      assert.equal(state.counts.auth,authCount);
      if(process.env.WB_AUTH_SCREENSHOT)await p.screenshot({path:process.env.WB_AUTH_SCREENSHOT});
      await p.getByRole('link',{name:'表示'}).click();await waitText(p,'更新後の図');
      await p.click('#logout');
      assert.equal(await p.evaluate(()=>localStorage.getItem('wb-session')),null);
      await p.goto(base+'magic/');await p.waitForSelector('#dummy-login');
      assert.equal(await p.locator('#management').isHidden(),true);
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
      await magic.waitForURL(/\/magic\/$/);await magic.waitForSelector('#copy-link:enabled');
      await display.waitForSelector('#pptx-save:visible');
      await statusIs(post,'ログイン済み');
      const proof=await post.evaluate(()=>JSON.parse(localStorage.getItem('wb-session')).sessionToken);
      await post.click('#logout');
      await display.waitForSelector('#login:visible');
      await post.waitForSelector('#login:visible');
      await magic.waitForSelector('#management',{state:'hidden'});await magic.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('Googleログインが必要です'));assert.equal(new URL(magic.url()).pathname,'/whiteboard/magic/');
      assert.equal(await display.locator('#pptx-save').isHidden(),true);
      assert.equal(await magic.evaluate(()=>localStorage.getItem('wb-session')),null);
      assert.equal(sessions.has(proof),false);
    }finally{await context.close();}
  });
  await check('端末移動ボタンはスマホ・タブレットの4通りの実際の余白か独立フッターに収まる',async()=>{
    for(const orientation of ['landscape','portrait'])for(const viewport of [{width:390,height:844},{width:844,height:390}]){
      const revision=fixture.headSeq+1;
      const scene={...board(revision,'余白テスト'),orientation};
      scene.objects=[text('title',30,30,300,40,'余白テスト')];
      await append(scene);
      const {context,page:p}=await newPage(viewport);
      try{
        await p.goto(base+'#magic='+fixture.adminToken);await waitText(p,'余白テスト');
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
    }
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
      await p.goto(base+'#magic='+fixture.adminToken);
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

  assert.ok(state.requests.some(r=>r.action==='journal_read_view'));
  assert.ok(state.requests.some(r=>r.action==='transport_mode'));
  assert.ok(state.requests.every(r=>['auth','logout_session','magic','magic_admin_status','magic_admin_issue','magic_admin_rotate','magic_admin_revoke','transport_mode','journal_read_view','history_get'].includes(r.action)), 'no legacy RPC');
  console.log(`PASS ${results.length} journal browser parity cases`);
} finally {
  await browser.close();
  await fixture.close();
}
