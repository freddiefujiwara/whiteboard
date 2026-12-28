import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer,request} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {once} from 'node:events';
import {randomBytes,randomUUID} from 'node:crypto';
import {historyId} from '../history-sync.mjs';
import {fixture,eventually,generation,token,board,transportScope} from './unified-witness-fixture.mjs';
const out=process.env.UNIFIED_PRODUCTION_FRONTEND_OUT;
assert.ok(out&&path.isAbsolute(out),'explicit normal build output required');
const proxy=(req,res,target)=>{
 const url=new URL(target);
 assert.equal(url.protocol,'http:');
 assert.equal(url.hostname,'127.0.0.1');
 assert.ok(url.port&&!url.username&&!url.password);
 const up=request(url,{method:req.method,headers:{'Content-Type':req.headers['content-type']??'text/plain'}},r=>{
  res.writeHead(r.statusCode,{'Content-Type':r.headers['content-type']??'application/json','Cache-Control':'no-store'});
  r.pipe(res);
 });
 up.on('error',()=>{if(!res.headersSent)res.writeHead(503,{'Content-Type':'application/json'});if(!res.destroyed)res.end(JSON.stringify({ok:false,error:'unavailable'}));});
 res.on('close',()=>up.destroy());req.pipe(up);
};
async function pages(f,t){
 const screenB={blocked:false,connections:0,retryResponses:0,streams:new Set()};
 let origin;const server=createServer(async(req,res)=>{
  const url=new URL(req.url,origin);
  if(url.pathname==='/whiteboard/realtime'||url.pathname==='/whiteboard/realtime/events'){
   if(url.pathname.endsWith('/events')&&req.headers['x-cit-screen']==='b'){
    // An EventSource HTTP 503 is terminal in Chromium, unlike a broken
    // connection. A valid short SSE response with EOF keeps native retry
    // semantics while deliberately delivering no board notifications.
    if(screenB.blocked){screenB.retryResponses++;res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'}).end('retry: 250\n\n');return;}
    screenB.connections++;screenB.streams.add(res);res.once('close',()=>screenB.streams.delete(res));
   }
   return proxy(req,res,f.url+(url.pathname.endsWith('/events')?'/events':'')+url.search);
  }
  if(url.pathname==='/whiteboard/gas')return proxy(req,res,f.gas.url);
  if(url.pathname==='/whiteboard/config.js'){res.writeHead(200,{'Content-Type':'text/javascript'}).end('window.BOARD_ENDPOINT='+JSON.stringify(origin+'/whiteboard/gas')+';window.GOOGLE_CLIENT_ID="synthetic-client";');return;}
  const files={'/whiteboard/':'index.html','/whiteboard/app.js':'app.js','/whiteboard/pptx-lib.js':'pptx-lib.js','/whiteboard/post/':'post/index.html','/whiteboard/post/app.js':'post/app.js','/whiteboard/magic/':'magic/index.html','/whiteboard/magic/app.js':'magic/app.js'};
  let file=files[url.pathname];
  if(!file&&/^\/whiteboard\/(?:post\/)?[a-f0-9]{64}\/?$/.test(url.pathname))file='404.html';
  if(!file){res.writeHead(404).end();return;}
  res.writeHead(file==='404.html'?404:200,{'Content-Type':file.endsWith('.js')?'text/javascript':'text/html'}).end(await readFile(path.join(out,file)));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 origin='http://127.0.0.1:'+server.address().port;
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
 return {origin,screenB};
}
const currentId=page=>new URL(page.url()).pathname.match(/\/([a-f0-9]{64})\/?$/)?.[1]??null;
const text=(page,value)=>page.locator('#wb-text-title').filter({hasText:value}).waitFor();
async function publish(page,value){
 await page.locator('#json').fill(JSON.stringify(board(value)));
 await page.locator('#post-button').click();
 try{await page.locator('#status').filter({hasText:'統一履歴に保存しました'}).waitFor();}catch(e){throw Error('Publish status: '+await page.locator('#status').innerText(),{cause:e});}
}
test('normal /whiteboard/ and /post/: actual witnessed daemon, GAS RSA projection and independent durable authority, 2 browsers, stable edit, local/shared and PPT, outage publish/edit/delete replay',{timeout:90000},async t=>{
 const f=await fixture(t);f.launch();await f.ready();
 assert.deepEqual(await f.api('transport_mode'),{ok:true,mode:'unified',generation,scope:transportScope});
 const {origin,screenB}=await pages(f,t),browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE_PATH});
 t.after(()=>browser.close());
 async function context(opts={}){
  const c=await browser.newContext({...opts,serviceWorkers:'block'});
  await c.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await c.addInitScript(({origin,token})=>{if(location.origin!==origin)return;if(!localStorage.getItem('wb-session'))localStorage.setItem('wb-session',JSON.stringify({endpoint:origin+'/whiteboard/realtime',viewToken:token}));},{origin,token});
  return c;
 }
 const ca=await context(),cb=await context({viewport:{width:390,height:844},isMobile:true,hasTouch:true,extraHTTPHeaders:{'X-CIT-Screen':'b'}});
 const a=await ca.newPage(),b=await cb.newPage(),p=await ca.newPage();
 await Promise.all([a.goto(origin+'/whiteboard/'),b.goto(origin+'/whiteboard/'),p.goto(origin+'/whiteboard/post/')]);
 f.gas.state.projectionUnavailable=true;
 await publish(p,'最初の図');await text(a,'最初の図');await text(b,'最初の図');const first=currentId(a);
 assert.ok(first);assert.equal(currentId(b),first);assert.equal(currentId(p),first);
 // Retire the old distributor-only CIT without dropping its actual stream
 // loss, disconnected cache, polling recovery and reconnect assertions.
 await eventually(()=>screenB.connections>0&&screenB.streams.size>0,'B initial SSE connection');
 const oldConnections=screenB.connections;let readsBlocked=true,reads=0;
 const readRoute=route=>{
  if(route.request().method()!=='POST')return route.continue();
  if(readsBlocked)return route.fulfill({status:503,contentType:'application/json',body:'{"ok":false,"error":"unavailable"}'});
  reads++;return route.continue();
 };
 await b.route('**/whiteboard/realtime',readRoute);await b.route('**/whiteboard/gas',readRoute);
 screenB.blocked=true;for(const stream of screenB.streams)stream.destroy();
 await eventually(()=>screenB.streams.size===0,'B SSE disconnected');
 await publish(p,'二番目の図');await text(a,'二番目の図');
 assert.equal(await b.locator('#wb-text-title').textContent(),'最初の図');
 readsBlocked=false;await text(b,'二番目の図');assert.ok(reads>0);
 await eventually(()=>screenB.retryResponses>0,'B native EventSource retry while stream blocked');
 screenB.blocked=false;await eventually(()=>screenB.connections>oldConnections&&screenB.streams.size>0,'B SSE reconnect',15000);
 await b.unroute('**/whiteboard/realtime',readRoute);await b.unroute('**/whiteboard/gas',readRoute);
 const second=currentId(a);assert.notEqual(second,first);
 assert.equal(f.witness().rows,2);assert.equal(f.gas.gas.post('journal_read').confirmed.state.seq,0);
 f.gas.state.projectionUnavailable=false;f.gas.state.loseResponse=true;await f.restartBoth();
 await eventually(()=>f.readDisk().ackedSeq===2,'historical projections survive both restarts',15000);
 assert.equal(f.gas.gas.post('journal_read').confirmed.state.seq,2);await text(a,'二番目の図');await text(b,'二番目の図');
 await a.locator('#history-prev').click();await text(a,'最初の図');await text(b,'二番目の図');
 await a.locator('#shared-picker').click();await a.locator('.shared-choice[data-id="'+first+'"]').click();await text(b,'最初の図');
 assert.equal(currentId(a),first);assert.equal(currentId(b),first);
 const download=a.waitForEvent('download');await a.locator('#pptx-save').click();assert.equal((await download).suggestedFilename(),first+'.pptx');
 await a.locator('#wb-text-title').click();
 await a.getByRole('textbox',{name:'文字を編集'}).fill('直接編集');
 await a.getByRole('textbox',{name:'文字を編集'}).press('Control+Enter');await text(a,'直接編集');await text(b,'直接編集');assert.equal(currentId(a),first);
 const editor=await ca.newPage();await editor.goto(origin+'/whiteboard/post/'+first);
 await editor.locator('#history-save-panel').waitFor();await editor.locator('#json').fill(JSON.stringify(board('JSON編集')));
 await editor.locator('#save-history').click();await text(a,'JSON編集');await text(b,'JSON編集');assert.equal(currentId(editor),first);
 await eventually(()=>f.readDisk().ackedSeq===4,'GAS projection through real adapter');
 a.once('dialog',d=>d.accept());await a.locator('#delete-board').click();await text(a,'二番目の図');await text(b,'二番目の図');assert.equal(currentId(a),second);
 a.once('dialog',d=>d.accept());await a.locator('#delete-board').click();await a.locator('#wb-text-title').waitFor({state:'detached'});await b.locator('#wb-text-title').waitFor({state:'detached'});
 assert.equal(currentId(a),null);assert.equal((await f.api('history_list')).orderedIds.length,0);
 await eventually(()=>f.readDisk().ackedSeq===6,'all operations projected');
 assert.equal(f.witness().rows,6);assert.equal(f.gas.gas.post('journal_read').confirmed.state.seq,6);
 await f.stop();
 await p.locator('#json').fill(JSON.stringify(board('GAS保留から復旧')));
 await p.locator('#post-button').click();
 try{await p.locator('#status').filter({hasText:'GAS受理・本反映待ち'}).waitFor({timeout:15000});}catch(e){throw Error('Fallback status: '+await p.locator('#status').innerText(),{cause:e});}
 assert.equal(f.gas.gas.post('journal_read').pendingCount,1);
 assert.equal(f.gas.gas.post('journal_read').confirmed.state.seq,6);
 assert.equal(f.witness().rows,6);
 assert.equal(await a.locator('#wb-text-title').count(),0);
 assert.equal(await b.locator('#wb-text-title').count(),0);
 f.launch({bootstrap:false});await f.ready();
 await eventually(()=>f.readDisk().ackedSeq===7,'GAS fallback replay witnessed and projected',15000);
 await text(a,'GAS保留から復旧');await text(b,'GAS保留から復旧');
 assert.equal(f.gas.gas.post('journal_read').pendingCount,0);
 assert.equal(f.gas.gas.post('journal_read').confirmed.state.seq,7);
 assert.equal(f.witness().rows,7);
 const fallbackId=currentId(a);
 await f.stop();
 await a.locator('#status').filter({hasText:'GAS保存済みの履歴を表示中'}).waitFor();
 await a.waitForFunction(()=>!document.querySelector('#delete-board').disabled);
 await a.locator('#wb-text-title').click();
 await a.getByRole('textbox',{name:'文字を編集'}).fill('停止中の編集');
 await a.getByRole('textbox',{name:'文字を編集'}).press('Control+Enter');
 await eventually(()=>f.gas.gas.post('journal_read').pendingCount===1,'GAS accepted edit during outage',15000);
 assert.equal(f.witness().rows,7);
 assert.equal(f.gas.gas.post('journal_read').confirmed.state.seq,7);
 f.launch({bootstrap:false});await f.ready();
 await eventually(()=>f.readDisk().ackedSeq===8,'GAS fallback edit replay',15000);
 await text(a,'停止中の編集');await text(b,'停止中の編集');
 assert.equal(currentId(a),fallbackId);assert.equal(currentId(b),fallbackId);
 await f.stop();
 await a.locator('#status').filter({hasText:'GAS保存済みの履歴を表示中'}).waitFor();
 await a.waitForFunction(()=>!document.querySelector('#delete-board').disabled);
 a.once('dialog',d=>d.accept());await a.locator('#delete-board').click();
 await eventually(()=>f.gas.gas.post('journal_read').pendingCount===1,'GAS accepted delete during outage',15000);
 assert.equal(f.witness().rows,8);assert.equal(f.gas.gas.post('journal_read').confirmed.state.seq,8);
 f.launch({bootstrap:false});await f.ready();
 await eventually(()=>f.readDisk().ackedSeq===9,'GAS fallback delete replay',15000);
 await a.locator('#wb-text-title').waitFor({state:'detached'});await b.locator('#wb-text-title').waitFor({state:'detached'});
 assert.equal(f.witness().rows,9);assert.equal(f.gas.gas.post('journal_read').confirmed.state.seq,9);assert.equal(f.gas.gas.post('journal_read').pendingCount,0);


});

// Additional UI parity checks on the same pinned real witnessed authority.
// In contrast to the retired board.json/legacy archive, every figure is
// already a record, a deletion is a tombstone, and the tail is the latest.
// A pending mutation must not render as confirmed until its receipt exists.
async function parity(t){
 const f=await fixture(t);f.launch();await f.ready();
 const {origin}=await pages(f,t),browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE_PATH});
 t.after(()=>browser.close());
 const base=origin+'/whiteboard/',head=()=>f.readDisk().head,rows=()=>head().state.records;
 const settled=()=>eventually(()=>f.readDisk().ackedSeq===head().state.seq,'all exact witnessed projections settled',15000);
 async function context(opts={}){
  const c=await browser.newContext({...opts,serviceWorkers:'block'});
  await c.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  await c.addInitScript(({origin,token})=>{if(location.origin===origin&&!localStorage.getItem('wb-session'))localStorage.setItem('wb-session',JSON.stringify({endpoint:origin+'/whiteboard/realtime',viewToken:token}));},{origin,token});
  return c;
 }
 async function screen(opts={},id=''){
  const c=await context(opts),p=await c.newPage();await p.goto(base+id);return {c,p};
 }
 async function commit(type,{id=randomBytes(32).toString('hex'),scene,version}={}){
  await settled();
  const before=head(),op={generation,opId:randomUUID(),expectedSeq:before.state.seq,expectedDigest:before.digest,type,id};
  if(type==='edit'||type==='delete')op.expectedVersion=version??rows().find(r=>r.id===id).version;
  if(type!=='delete')op.board=scene;
  if(type==='publish')op.evictId=rows().length===20?rows()[0].id:null;
  const r=await f.api('journal_apply',{op});assert.equal(r.ok,true,JSON.stringify(r));
  await settled();return id;
 }
 const add=value=>commit('publish',{scene:typeof value==='string'?board(value):value});
 const byId=id=>rows().find(r=>r.id===id);
 const status=(p,value)=>p.locator('#status').filter({hasText:value}).waitFor();
 const at=(p,id)=>p.waitForURL(base+(id??''));
 const save=p=>p.locator('#status').filter({hasText:'統一履歴に保存しました'}).waitFor();
 return {f,browser,base,head,rows,byId,settled,context,screen,commit,add,status,at,save};
}
const phone={viewport:{width:390,height:844},isMobile:true,hasTouch:true};
const firstText=p=>p.locator('#wb-text-title').textContent();
async function inline(p,value,{touch=false,blur=false}={}){
 const title=p.locator('#wb-text-title'),input=p.locator('.wb-inline-input');
 if(touch)await title.tap();else await title.click();
 await input.waitFor({state:'visible'});await input.fill(value);
 if(blur)await p.locator('#status').click();else await input.press('Control+Enter');
}
const localPending=p=>p.evaluate(()=>{
 const keys=Object.keys(localStorage).filter(k=>k.startsWith('wb-unified:'));
 const entries=keys.map(k=>JSON.parse(localStorage.getItem(k)));
 return entries.find(e=>e?.op&&['local','pending','conflict','committed'].includes(e.status))??null;
});

test('history parity: reload/browser history, independent pinned screen, stable direct URL and shared picker 7-step jump',{timeout:90000},async t=>{
 const h=await parity(t),aId=await h.add('履歴A'),bId=await h.add('履歴B'),cId=await h.add('履歴C');
 const {p:a}=await h.screen(),{p:b}=await h.screen(phone);
 await text(a,'履歴C');await text(b,'履歴C');
 const unchanged=h.head().digest;
 await a.reload();await text(a,'履歴C');await h.at(a,cId);
 assert.equal(await a.locator('#copy-board-url').count(),0);assert.equal(await a.locator('#history-next').isDisabled(),true);
 await a.locator('#history-prev').click();await text(a,'履歴B');await h.at(a,bId);await h.status(a,'履歴表示中');
 assert.equal(await firstText(b),'履歴C');
 await a.locator('#history-prev').click();await text(a,'履歴A');await h.at(a,aId);
 await a.locator('#history-next').click();await text(a,'履歴B');
 await a.locator('#history-next').click();await text(a,'履歴C');await h.status(a,'接続中');
 await a.goBack();await text(a,'履歴B');await a.goForward();await text(a,'履歴C');
 assert.equal(h.head().digest,unchanged);
 await a.locator('#history-prev').click();await text(a,'履歴B');
 const dId=await h.add('履歴D');await text(b,'履歴D');assert.equal(await firstText(a),'履歴B');
 await a.locator('#history-next').click();await text(a,'履歴C');await a.locator('#history-next').click();await text(a,'履歴D');await h.at(a,dId);
 const direct=await h.screen(phone,aId);await text(direct.p,'履歴A');await h.at(direct.p,aId);
 assert.equal(await direct.p.locator('#live-board').count(),0);assert.equal(h.rows().at(-1).id,dId);
 const older=[];for(let i=8;i>=1;i--)older.push({id:await h.add('共有履歴 '+i),i});
 const liveId=await h.add('とても新しい図'),target=older.find(x=>x.i===7),seq=h.head().state.seq,digest=h.head().digest;
 await text(a,'とても新しい図');await text(b,'とても新しい図');
 await a.locator('#shared-picker').click();await a.locator('.shared-choice[data-id="'+target.id+'"]').waitFor();
 const order=await a.locator('.shared-choice').evaluateAll(nodes=>nodes.map(x=>x.dataset.id));
 assert.deepEqual(order.slice(0,9),[liveId,...older.slice().reverse().map(x=>x.id)]);assert.ok(order.length<=20);
 assert.equal(await a.locator('.shared-choice').first().getAttribute('aria-current'),'true');
 assert.deepEqual(await a.locator('.shared-badge:visible').allTextContents(),['最新・表示中']);
 assert.equal(await a.locator('.shared-label').count(),0);
 assert.match(await a.locator('.shared-choice').first().getAttribute('aria-label'),/図 1・最新・表示中：とても新しい図/);
 assert.ok((await a.locator('.shared-preview').first().boundingBox()).width>=200);
 assert.match(await a.locator('.shared-choice').first().locator('svg').textContent(),/とても新しい図/);
 const scroll=await a.locator('#shared-list').evaluate(e=>({height:e.clientHeight,content:e.scrollHeight}));
 assert.ok(scroll.content>scroll.height&&scroll.height<=460);
 await a.keyboard.press('Escape');assert.equal(await a.locator('#shared-panel').isHidden(),true);
 assert.equal(h.head().digest,digest);
 await a.locator('#shared-picker').click();await a.locator('.shared-choice[data-id="'+target.id+'"]').click();
 await text(a,'共有履歴 7');await text(b,'共有履歴 7');await h.at(a,target.id);await h.at(b,target.id);
 const fresh=await h.screen();await text(fresh.p,'とても新しい図');await fresh.c.close();
 await a.locator('#history-next').click();await text(a,'共有履歴 6');assert.equal(await firstText(b),'共有履歴 7');
 await b.locator('#shared-picker').click();await b.locator('.shared-choice[data-id="'+target.id+'"]').waitFor();
 assert.equal(await b.locator('.shared-choice[data-id="'+target.id+'"]').getAttribute('aria-current'),'true');
 assert.deepEqual((await b.locator('.shared-badge:visible').allTextContents()).sort(),['最新','表示中'].sort());
 const mobile=await b.locator('#shared-panel').boundingBox();assert.ok(mobile.x>=0&&mobile.x+mobile.width<=390);
 await b.locator('#shared-close').click();
 await b.locator('#shared-picker').click();await b.locator('.shared-choice[data-id="'+liveId+'"]').click();await text(a,'とても新しい図');await text(b,'とても新しい図');
 assert.equal(h.head().state.seq,seq);assert.equal(h.head().digest,digest);
 // Shared moves never change the canonical journal. Cached local navigation
 // still works when transport is unavailable in an already-open viewer.
 await b.context().setOffline(true);
 await b.waitForFunction(()=>document.querySelector('#shared-picker').disabled);
 assert.equal(await b.locator('#history-prev').isEnabled(),true);
 await b.locator('#history-prev').click();await text(b,'共有履歴 1');assert.equal(await firstText(a),'とても新しい図');
 await b.context().setOffline(false);
});

test('post/edit parity: preview validation, new stable ID, same-ID overwrite and PC/touch inline appearance, cancel and commit',{timeout:90000},async t=>{
 const h=await parity(t),oldId=await h.add('保存前の履歴'),liveId=await h.add('とても新しい図');
 const {p:a}=await h.screen(phone),{p:b}=await h.screen({},oldId);await text(a,'とても新しい図');await text(b,'保存前の履歴');
 await a.locator('#edit-link').click();await a.locator('#json').waitFor();
 await a.waitForFunction(()=>document.querySelector('#json').value.includes('とても新しい図'));
 const originalJson=JSON.parse(await a.locator('#json').inputValue());
 await a.locator('#json').fill('bad');assert.equal(await a.locator('#post-button').isDisabled(),true);
 originalJson.objects.find(o=>o.id==='title').text='編集後の図';
 await a.locator('#json').fill(JSON.stringify(originalJson));await a.locator('#preview svg').waitFor();await a.locator('#post-button').click();await h.save(a);
 const newId=currentId(a);assert.ok(newId&&newId!==liveId);assert.equal(h.rows().at(-1).id,newId);
 assert.equal(h.byId(liveId).board.objects.find(o=>o.id==='title').text,'とても新しい図');
 await a.getByRole('link',{name:'表示'}).click();await text(a,'編集後の図');
 const order=h.rows().map(r=>r.id),oldVersion=h.byId(oldId).version;
 await b.locator('#edit-link').click();await b.locator('#save-history:enabled').waitFor();
 const editor=b.url(),json=JSON.parse(await b.locator('#json').inputValue());json.objects.find(o=>o.id==='title').text='保存後の履歴';
 await b.locator('#json').fill(JSON.stringify(json));await b.locator('#save-history').click();await h.save(b);
 assert.equal(b.url(),editor);assert.equal(h.byId(oldId).version,oldVersion+1);assert.deepEqual(h.rows().map(r=>r.id),order);
 assert.equal(h.rows().at(-1).id,newId);assert.equal(await firstText(a),'編集後の図');
 await b.goBack();await text(b,'保存後の履歴');await h.at(b,oldId);
 const mirror=await h.screen(phone,oldId);await text(mirror.p,'保存後の履歴');
 await inline(mirror.p,'履歴をタップして編集',{touch:true,blur:true});await text(mirror.p,'履歴をタップして編集');await text(b,'履歴をタップして編集');await h.settled();
 assert.equal(h.byId(oldId).contentId,await historyId(h.byId(oldId).board));assert.equal(h.byId(oldId).version,oldVersion+2);
 assert.deepEqual(h.rows().map(r=>r.id),order);assert.equal(h.rows().at(-1).id,newId);await h.at(mirror.p,oldId);await h.at(b,oldId);await mirror.c.close();
 // Canvas pixel and inline editor style assertions from the old browser test.
 for(const [name,viewport,touch] of [['pc',{width:1280,height:800},false],['touch',{width:390,height:844},true]]){
  const scene={schema:1,demo:true,objects:[
   {id:'bg',type:'rect',x:0,y:0,w:1200,h:675,color:'#d6f0e6'},
   {id:'title',type:'text',x:60,y:100,w:700,h:40,text:'自然な文字編集 '+name,color:'#bf0000'},
   {id:'sub',type:'text',x:60,y:300,w:900,h:28,text:'周囲の文字は変えません',color:'#0000bf'}]};
  const id=await h.add(scene),{p,c}=await h.screen({viewport,...(touch?{isMobile:true,hasTouch:true}:{})},id);
  const pixels=()=>p.evaluate(()=>{const canvas=document.querySelector('canvas'),data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;let red=0,blue=0,green=0;for(let i=0;i<data.length;i+=4){const[r,g,b]=[data[i],data[i+1],data[i+2]];if(r>140&&g<65&&b<65)red++;if(b>140&&r<65&&g<65)blue++;if(r===214&&g===240&&b===230)green++;}return {red,blue,green};});
  try{
   await text(p,scene.objects[1].text);const target=p.locator('#wb-text-title'),input=p.locator('.wb-inline-input');
   const box=await target.boundingBox(),before=await pixels(),scale=await p.evaluate(()=>visualViewport.scale);
   assert.ok(before.red>10&&before.blue>10&&before.green>100);
   if(touch)await target.tap();else await target.click();await input.waitFor({state:'visible'});
   const style=await input.evaluate(el=>{const c=getComputedStyle(el),parent=getComputedStyle(el.parentElement),r=el.getBoundingClientRect();return {background:c.backgroundColor,outline:c.outlineStyle,border:c.borderTopWidth,shadow:c.boxShadow,color:c.color,font:c.fontFamily,weight:c.fontWeight,fontSize:parseFloat(c.fontSize),parentFont:parseFloat(parent.fontSize),scale:new DOMMatrixReadOnly(c.transform).a,x:r.x,y:r.y,width:r.width,active:document.activeElement===el,maxLength:el.maxLength};});
   assert.equal(style.background,'rgba(0, 0, 0, 0)');assert.equal(style.outline,'none');assert.equal(style.border,'0px');assert.equal(style.shadow,'none');assert.equal(style.color,'rgb(191, 0, 0)');assert.match(style.font,/Arial/);assert.equal(style.weight,'600');assert.equal(style.active,true);assert.equal(style.maxLength,200);
   assert.ok(style.fontSize>=16&&Math.abs(style.fontSize*style.scale-style.parentFont)<.1);
   assert.ok(Math.abs(style.x-box.x)<1&&Math.abs(style.y-box.y+style.parentFont*.09375)<1&&Math.abs(style.width-box.width)<1);
   const during=await pixels();assert.equal(during.red,0);assert.equal(during.blue,before.blue);assert.ok(during.green>=before.green);assert.equal(await p.evaluate(()=>visualViewport.scale),scale);
   await input.dispatchEvent('compositionstart');await input.press('Escape');assert.equal(await input.count(),1);await input.dispatchEvent('compositionend');
   if(!touch){await input.press('Escape');await text(p,scene.objects[1].text);assert.equal((await pixels()).red,before.red);await target.focus();await target.press('Enter');await input.waitFor({state:'visible'});}
   await input.fill('日本語を自然に編集\n二行目');assert.ok(await input.evaluate(el=>el.scrollHeight>=2*parseFloat(getComputedStyle(el).lineHeight)-1));
   await p.locator('#status').click();await text(p,'日本語を自然に編集');await h.settled();await h.at(p,id);
   assert.equal(h.byId(id).board.objects[1].text,'日本語を自然に編集\n二行目');assert.equal(h.byId(id).board.objects[2].text,scene.objects[2].text);
  }finally{await c.close();}
 }
});

test('unified latest edits are one stable record; deletion tombstones cannot be prepared/restored or republished under the same ID; insertion is the ordered tail',{timeout:90000},async t=>{
 const h=await parity(t),previous=await h.add('直前の履歴'),id=await h.add('最新の直接編集前');
 const {p:a}=await h.screen(phone),{p:b}=await h.screen(phone);
 await text(a,'最新の直接編集前');await text(b,'最新の直接編集前');
 const count=h.rows().length,order=h.rows().map(r=>r.id),version=h.byId(id).version;
 const title=a.locator('#wb-text-title'),input=a.locator('.wb-inline-input');
 await title.tap();await input.waitFor({state:'visible'});assert.equal(await input.inputValue(),'最新の直接編集前');
 assert.equal(await a.locator('#text-edit-dialog').count(),0);await input.fill('取消');await input.press('Escape');
 await input.waitFor({state:'detached'});await text(a,'最新の直接編集前');
 await a.waitForFunction(()=>document.querySelector('#wb-text-title')?.getAttribute('role')==='button'&&!document.querySelector('#delete-board').disabled);
 assert.equal(h.byId(id).version,version);assert.equal(await localPending(a),null);
 // This is a separate touch gesture, not a synthetic double-tap on an
 // editor which was just dismissed. A blank canvas tap also clears any
 // mobile text selection left by the previous touch.
 await a.locator('#stage').tap();
 await a.waitForFunction(()=>window.getSelection()?.isCollapsed!==false);
 await inline(a,'最新を文字編集',{touch:true,blur:true});await text(a,'最新を文字編集');await text(b,'最新を文字編集');await h.settled();
 for(const p of [a,b]){await h.at(p,id);await h.status(p,'接続中');assert.equal(await p.locator('#history-next').isDisabled(),true);}
 assert.equal(h.rows().length,count);assert.deepEqual(h.rows().map(r=>r.id),order);assert.equal(h.byId(id).version,version+1);
 await a.locator('#history-prev').click();await text(a,'直前の履歴');await a.locator('#history-next').click();await text(a,'最新を文字編集');
 const next=await h.add('次の新規投稿');await text(a,'次の新規投稿');await text(b,'次の新規投稿');
 await a.locator('#history-prev').click();await text(a,'最新を文字編集');await h.at(a,id);await a.locator('#history-next').click();await h.at(a,next);
 // The old unregistered-live path and tombstone restoration are prohibited:
 // even the latest figure is a canonical record from its initial publication.
 const seq=h.head().state.seq;
 for(const action of ['history_prepare_edit','history_restore_live'])assert.equal((await h.f.api(action,{id:next,expectedContentId:h.byId(next).contentId})).ok,false);
 assert.equal(h.head().state.seq,seq);assert.ok(h.byId(next));
 assert.equal(await a.locator('#edit-link + #delete-board').isVisible(),true);
 a.once('dialog',d=>d.dismiss());await a.locator('#delete-board').click();await text(a,'次の新規投稿');assert.equal(h.head().state.seq,seq);
 a.once('dialog',d=>d.accept());await a.locator('#delete-board').click();await text(a,'最新を文字編集');await text(b,'最新を文字編集');await h.settled();
 assert.equal(h.rows().at(-1).id,id);assert.equal(h.byId(next),undefined);assert.ok(h.head().state.tombstones.some(r=>r.id===next&&r.kind==='deleted'));
 const deletedHead=h.head();
 const stale={generation,opId:randomUUID(),expectedSeq:deletedHead.state.seq,expectedDigest:deletedHead.digest,type:'publish',id:next,board:board('stale recreation'),evictId:null};
 assert.equal((await h.f.api('journal_apply',{op:stale})).ok,false);
 assert.equal((await h.f.api('history_get',{id:next})).ok,false);
 assert.equal(h.f.gas.gas.post('history_put',{id:next,rev:String(seq),board:board('次の新規投稿')},{token}).ok,false);
 assert.equal(h.head().digest,deletedHead.digest);
 const missing=await h.screen({},next);await h.status(missing.p,'図を取得できません');assert.equal(await missing.p.locator('.wb-text').count(),0);assert.equal(await missing.p.locator('#text-draft-restore').isHidden(),true);await missing.c.close();
 const restored=await h.screen({},id);await text(restored.p,'最新を文字編集');await h.at(restored.p,id);await restored.c.close();
 // In unified semantics insert is an ordered record, not a second live
 // timeline. It advances the tail; a historical selection remains pinned.
 await a.locator('#history-prev').click();await h.at(a,previous);
 const insert1=await h.commit('insert',{scene:board('差し込み1')}),insert2=await h.commit('insert',{scene:board('差し込み2')});
 assert.equal(await firstText(a),'直前の履歴');await text(b,'差し込み2');
 for(const label of ['最新を文字編集','差し込み1','差し込み2']){await a.locator('#history-next').click();await text(a,label);}
 assert.deepEqual(h.rows().slice(-2).map(r=>[r.id,r.inserted]),[[insert1,true],[insert2,true]]);
 await a.getByRole('link',{name:'投稿'}).click();await a.locator('#json').fill(JSON.stringify(board('差し込み3')));await a.locator('#insert-history').check();await a.locator('#post-button').click();await h.save(a);await text(b,'差し込み3');
 assert.equal(h.rows().at(-1).inserted,true);assert.equal(h.rows().at(-1).id,currentId(a));
});

test('unified local draft persists exact CAS on interrupted transport/reload, retries once, and conflicts preserve original draft without overwrite',{timeout:90000},async t=>{
 const h=await parity(t),id=await h.add('オフライン前');
 const {p:a,c}=await h.screen(phone,id),{p:b}=await h.screen({},id);
 await text(a,'オフライン前');await text(b,'オフライン前');
 let cut=true,fullCut=false;const sent=[];
 // Block only mutation RPCs: authenticated confirmed reads still work,
 // which makes the reload check deterministic without pretending a fresh
 // fully-disconnected tab can negotiate authentication.
 await c.route('**/whiteboard/realtime',async r=>{
  const body=r.request().postDataJSON();
  if(fullCut)return r.abort();
  if(body?.action==='journal_apply'){sent.push(structuredClone(body.op));if(cut)return r.fulfill({status:503,contentType:'application/json',body:'{"ok":false,"error":"unavailable"}'});}
  return r.continue();
 });
 await c.route('**/whiteboard/gas',async r=>{
  const body=r.request().postDataJSON();
  if(fullCut)return r.abort();
  if(body?.action==='journal_pending_accept'){if(cut)return r.fulfill({status:503,contentType:'application/json',body:'{"ok":false,"error":"unavailable"}'});}
  return r.continue();
 });
 await inline(a,'オフラインの文字',{touch:true,blur:true});
 await a.locator('#text-sync-status').filter({hasText:'端末保存済'}).waitFor();
 const draft=await localPending(a);assert.ok(draft?.op);assert.equal(draft.op.id,id);assert.equal(h.byId(id).board.objects[0].text,'オフライン前');
 assert.equal(await firstText(b),'オフライン前');
 // Unconfirmed content never masquerades as the canonical board. A reload
 // must preserve the operation ID, expected sequence/version and payload.
 await a.reload();await text(a,'オフライン前');await a.locator('#text-sync-status').filter({hasText:'端末保存済'}).waitFor();
 assert.deepEqual((await localPending(a)).op,draft.op);
 await a.locator('#wb-text-title').tap();assert.equal(await a.locator('.wb-inline-input').count(),0);
 fullCut=true;await a.reload();await a.locator('#status').filter({hasText:'閲覧・保存停止'}).waitFor();
 assert.deepEqual((await localPending(a)).op,draft.op);assert.equal(await a.locator('.wb-text').count(),0);
 fullCut=false;await a.reload();await text(a,'オフライン前');assert.deepEqual((await localPending(a)).op,draft.op);
 const baseSeq=h.head().state.seq;cut=false;await a.evaluate(()=>window.dispatchEvent(new Event('online')));
 await text(a,'オフラインの文字');await text(b,'オフラインの文字');await h.settled();await h.at(a,id);
 assert.equal(h.head().state.seq,baseSeq+1);assert.equal(h.byId(id).board.objects[0].text,'オフラインの文字');
 assert.ok(sent.length>=2&&sent.every(op=>JSON.stringify(op)===JSON.stringify(draft.op)));
 await a.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith('wb-unified:')&&JSON.parse(localStorage.getItem(k))?.op));
 // Now keep an exact draft while another writer updates the same record.
 cut=true;sent.length=0;
 await inline(a,'保留する下書き',{touch:true,blur:true});await a.locator('#text-sync-status').filter({hasText:'端末保存済'}).waitFor();
 const conflict=await localPending(a);assert.ok(conflict?.op);
 await h.commit('edit',{id,scene:board('他端末の確定版')});await text(b,'他端末の確定版');
 cut=false;await a.evaluate(()=>window.dispatchEvent(new Event('online')));
 await a.locator('#text-sync-status').filter({hasText:'競合・下書き保留'}).waitFor();
 const held=await localPending(a);assert.equal(held.status,'conflict');assert.deepEqual(held.op,conflict.op);
 assert.equal(h.byId(id).board.objects[0].text,'他端末の確定版');await text(a,'他端末の確定版');
 await a.reload();await text(a,'他端末の確定版');await a.locator('#text-sync-status').filter({hasText:'競合・下書き保留'}).waitFor();
 assert.deepEqual((await localPending(a)).op,conflict.op);assert.equal(await a.locator('#delete-board').isDisabled(),true);
 assert.equal(await a.locator('#journal-draft-retry').isDisabled(),true);
 // No legacy discard/restore endpoint and no silent overwrite on reload.
 assert.equal(await a.locator('#text-draft-discard').isHidden(),true);assert.equal(await a.locator('#text-draft-restore').isHidden(),true);
 assert.equal(h.byId(id).board.objects[0].text,'他端末の確定版');assert.equal(await firstText(b),'他端末の確定版');
});

test('witnessed edit remains authoritative across reload while delayed GAS projection refuses unwitnessed conflicting data',{timeout:90000},async t=>{
 const h=await parity(t),id=await h.add('配信前'),{p:a}=await h.screen(phone,id),{p:b}=await h.screen({},id);
 await text(a,'配信前');await text(b,'配信前');
 const before=h.f.gas.gas.post('journal_read').confirmed;
 h.f.gas.state.projectionUnavailable=true;
 try{
  await inline(a,'配信済み下書き',{touch:true,blur:true});await text(a,'配信済み下書き');await text(b,'配信済み下書き');await h.at(a,id);
  assert.equal(h.f.gas.gas.post('journal_read').confirmed.digest,before.digest);
  assert.equal(h.byId(id).board.objects[0].text,'配信済み下書き');
  const committed=h.head(),receipt=committed.state.receipts.at(-1);
  assert.equal(h.f.witness().rows,committed.state.seq);assert.equal(receipt.id,id);assert.equal(receipt.seq,committed.state.seq);
  await a.reload();await text(a,'配信済み下書き');await h.at(a,id);
  // The old archive could diverge from the acknowledged live board. It is
  // no longer a second write authority. A conflicting legacy request must
  // fail closed rather than replace acknowledged journal content.
  const conflicting=await h.f.gas.gas.post('history_update',{id,expectedContentId:before.state.records.at(-1).contentId,board:board('保存側の競合版')},{token});
  assert.equal(conflicting.ok,false);assert.equal(h.f.gas.gas.post('journal_read').confirmed.digest,before.digest);
  assert.equal(h.head().digest,committed.digest);assert.equal(await firstText(b),'配信済み下書き');
  h.f.gas.state.projectionUnavailable=false;await h.settled();
  assert.equal(h.f.gas.gas.post('journal_read').confirmed.digest,committed.digest);
  assert.equal(h.byId(id).board.objects[0].text,'配信済み下書き');assert.equal(await firstText(a),'配信済み下書き');
 }finally{h.f.gas.state.projectionUnavailable=false;}
});

// The old fixed v1 source CIT remains intact. This separate opt-in run uses
// pinned schema-2 server/GAS sources with the same synthetic witness harness.
if(process.env.WHITEBOARD_SCHEMA_V2_CIT==='1')test('schema 2 Faceboard idle: actual post, live blink, stable edit, reload, PPT and outage replay',{timeout:90000},async t=>{
 const h=await parity(t);
 const {p:a,c}=await h.screen();
 const {p:b}=await h.screen(phone);
 const p=await c.newPage();await p.goto(h.base+'post/');
 await publish(p,'v1 original');await text(a,'v1 original');const oldId=currentId(a);
 await h.settled();const old=structuredClone(h.byId(oldId));
 const scene=JSON.parse(await readFile(new URL('../test/fixtures/faceboard-idle-1.0.5.json',import.meta.url),'utf8'));
 const digest=await historyId(scene);
 assert.equal(digest,'aeeb05072d863f6663a522b940a871b7a87045a3d24e8e61fdde631933ccacdc');
 await p.locator('#json').fill(JSON.stringify(scene));await p.locator('#preview canvas').waitFor();
 await p.waitForFunction(()=>{const c=document.querySelector('#preview canvas');return c.getContext('2d').getImageData(538,240,1,1).data[0]===70;});
 await p.locator('#post-button').click();await h.save(p);
 await a.locator('#wb-text-state').filter({hasText:'待機中'}).waitFor();
 await b.locator('#wb-text-state').filter({hasText:'待機中'}).waitFor();
 const id=currentId(a);assert.notEqual(id,oldId);assert.equal(currentId(b),id);
 await h.settled();
 assert.deepEqual(h.byId(oldId),old);
 assert.equal(h.byId(id).contentId,digest);
 const canonical=h.byId(id).board;
 assert.equal(canonical.schema,2);assert.ok(canonical.objects.some(o=>o.type==='polygon'));assert.ok(canonical.objects.find(o=>o.id==='left-eye').animation);
 assert.equal(h.f.gas.gas.post('journal_read').confirmed.state.records.find(r=>r.id===id).contentId,digest);
 // Read a real pixel near the upper edge of the left eye. This dark pixel
 // becomes light when the actual authored 5400ms blink reaches its minimum.
 const eye=light=>a.waitForFunction(light=>{
   const c=document.querySelector('#board'),scale=Math.min(c.width/1200,c.height/675),x=(c.width-1200*scale)/2+538*scale,y=(c.height-675*scale)/2+240*scale;
   const [r,g,b]=c.getContext('2d').getImageData(Math.round(x),Math.round(y),1,1).data;return light?r>200:r<100&&g<120&&b<140;
 },light,{timeout:9000});
 await eye(false);await eye(true);await eye(false);
 await a.setViewportSize({width:1010,height:740});await eye(false);
 await p.goto(h.base+'post/'+id);await p.locator('#save-history').waitFor({state:'visible'});
 const loaded=JSON.parse(await p.locator('#json').inputValue());assert.deepEqual(loaded,canonical);
 loaded.objects.find(o=>o.id==='state').text='修正済み';
 await p.locator('#json').fill(JSON.stringify(loaded));await p.locator('#save-history').click();await h.save(p);
 await a.locator('#wb-text-state').filter({hasText:'修正済み'}).waitFor();
 await b.locator('#wb-text-state').filter({hasText:'修正済み'}).waitFor();
 assert.equal(currentId(a),id);await h.settled();
 assert.equal(h.byId(id).contentId,await historyId(loaded));
 assert.deepEqual(h.byId(id).board.objects.find(o=>o.id==='left-eye').animation,canonical.objects.find(o=>o.id==='left-eye').animation);
 await a.reload();await a.locator('#wb-text-state').filter({hasText:'修正済み'}).waitFor();
 const download=a.waitForEvent('download');await a.locator('#pptx-save').click();assert.equal((await download).suggestedFilename(),id+'.pptx');
 // During an outage, schema2 is queued in the real GAS adapter; both live
 // screens retain the confirmed figure until the witnessed replay succeeds.
 const beforeRecovery=h.head().state.seq;
 await h.f.stop();
 await p.locator('#json').fill(JSON.stringify(scene));await p.locator('#post-button').click();
 await h.status(p,'GAS受理・本反映待ち');assert.equal(h.f.gas.gas.post('journal_read').pendingCount,1);
 assert.equal(await a.locator('#wb-text-state').textContent(),'修正済み');
 h.f.launch({bootstrap:false});await h.f.ready();
 // A settled old head is not proof the queued operation was replayed.
 await eventually(()=>{
  const remote=h.f.gas.gas.post('journal_read'),local=h.head();
  return local.state.seq===beforeRecovery+1&&remote.confirmed.state.seq===beforeRecovery+1&&
   remote.pendingCount===0&&remote.confirmed.digest===local.digest&&
   h.f.readDisk().ackedSeq===beforeRecovery+1&&h.f.witness().rows===beforeRecovery+1;
 },'exact v2 queued operation witnessed and projected',15000);
 assert.equal(h.f.gas.gas.post('journal_read').pendingCount,0);
 await b.locator('#wb-text-state').filter({hasText:'待機中'}).waitFor();
 // Reloaded individual URLs stay pinned to their existing record.
 await a.goto(h.base);await a.locator('#wb-text-state').filter({hasText:'待機中'}).waitFor();
 assert.equal(h.rows().at(-1).contentId,digest);assert.deepEqual(h.byId(oldId),old);

 // One finite two-cycle board exercises all transform fields and exact
 // image switches through the real parser, renderer and persisted record.
 const blue='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',green='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC';
 const full={schema:2,demo:true,objects:[
   {id:'marker',type:'text',text:'全機能確認',x:20,y:20,w:200,h:20},
   {id:'image',type:'image',x:100,y:100,w:80,h:80,src:blue,animation:{durationMs:1500,iterations:2,keyframes:[{t:0},{t:1000,src:green},{t:1500}]}},
   {id:'shape',type:'rect',x:400,y:200,w:100,h:40,color:'#ff0000',animation:{durationMs:1500,iterations:2,keyframes:[{t:0},{t:1000,translateX:100,translateY:80,scaleX:2,scaleY:0.5,rotation:90,opacity:0.5},{t:1500}]}}
 ]};
 await p.goto(h.base+'post/');await p.locator('#json').fill(JSON.stringify(full));await p.locator('#post-button').click();await h.save(p);
 await a.locator('#wb-text-marker').waitFor();
 await h.settled();
 const content=await historyId(full);assert.equal(h.rows().at(-1).contentId,content);
 assert.equal(h.f.gas.gas.post('journal_read').confirmed.state.records.at(-1).contentId,content);
 function pixel(x,y,expected){return a.waitForFunction(({x,y,expected})=>{
  const c=document.querySelector('#board'),s=Math.min(c.width/1200,c.height/675);
  const p=c.getContext('2d').getImageData(Math.round((c.width-1200*s)/2+x*s),Math.round((c.height-675*s)/2+y*s),1,1).data;
  return expected.every((v,i)=>Math.abs(p[i]-v)<4);
 },{x,y,expected},{timeout:10000});}
 await pixel(140,140,[0,0,255]);
 await pixel(140,140,[0,255,0]);
 await pixel(140,140,[0,0,255]);
 await pixel(140,140,[0,255,0]);
 await pixel(550,240,[255,127,127]); // rotated, scaled, translated, half opacity
 await pixel(590,300,[255,255,255]); // rotated shape is narrow horizontally
 await pixel(450,220,[255,255,255]); // original placement is empty
 await a.waitForTimeout(1700); // beyond the final cycle: both values hold
 await pixel(140,140,[0,255,0]);await pixel(550,240,[255,127,127]);
});
