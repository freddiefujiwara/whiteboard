import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer,request} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {once} from 'node:events';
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
 let origin;const server=createServer(async(req,res)=>{
  const url=new URL(req.url,origin);
  if(url.pathname==='/whiteboard/realtime'||url.pathname==='/whiteboard/realtime/events')return proxy(req,res,f.url+(url.pathname.endsWith('/events')?'/events':'')+url.search);
  if(url.pathname==='/whiteboard/gas')return proxy(req,res,f.gas.url);
  if(url.pathname==='/whiteboard/config.js'){res.writeHead(200,{'Content-Type':'text/javascript'}).end('window.BOARD_ENDPOINT='+JSON.stringify(origin+'/whiteboard/gas')+';window.GOOGLE_CLIENT_ID="synthetic-client";');return;}
  const files={'/whiteboard/':'index.html','/whiteboard/app.js':'app.js','/whiteboard/post/':'post/index.html','/whiteboard/post/app.js':'post/app.js','/whiteboard/magic/':'magic/index.html','/whiteboard/magic/app.js':'magic/app.js'};
  let file=files[url.pathname];
  if(!file&&/^\/whiteboard\/(?:post\/)?[a-f0-9]{64}\/?$/.test(url.pathname))file='404.html';
  if(!file){res.writeHead(404).end();return;}
  res.writeHead(file==='404.html'?404:200,{'Content-Type':file.endsWith('.js')?'text/javascript':'text/html'}).end(await readFile(path.join(out,file)));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 origin='http://127.0.0.1:'+server.address().port;
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
 return origin;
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
 const origin=await pages(f,t),browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE_PATH});
 t.after(()=>browser.close());
 async function context(opts={}){
  const c=await browser.newContext({...opts,serviceWorkers:'block'});
  await c.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await c.addInitScript(({origin,token})=>{if(location.origin!==origin)return;if(!localStorage.getItem('wb-session'))localStorage.setItem('wb-session',JSON.stringify({endpoint:origin+'/whiteboard/realtime',viewToken:token}));},{origin,token});
  return c;
 }
 const ca=await context(),cb=await context({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const a=await ca.newPage(),b=await cb.newPage(),p=await ca.newPage();
 await Promise.all([a.goto(origin+'/whiteboard/'),b.goto(origin+'/whiteboard/'),p.goto(origin+'/whiteboard/post/')]);
 f.gas.state.projectionUnavailable=true;
 await publish(p,'最初の図');await text(a,'最初の図');await text(b,'最初の図');const first=currentId(a);
 assert.ok(first);assert.equal(currentId(b),first);assert.equal(currentId(p),first);
 await publish(p,'二番目の図');await text(a,'二番目の図');await text(b,'二番目の図');const second=currentId(a);assert.notEqual(second,first);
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
