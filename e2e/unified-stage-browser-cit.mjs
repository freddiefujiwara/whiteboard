import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer,request} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {once} from 'node:events';
import {fixture,eventually,generation,token,board} from './unified-stage-fixture.mjs';

const out=process.env.UNIFIED_STAGE_OUT;
assert.ok(out&&path.isAbsolute(out)&&path.basename(out)==='unified-stage');
const proxy=(req,res,target)=>{
 const upstream=request(target,{method:req.method,headers:{'Content-Type':req.headers['content-type']??'text/plain'}},r=>{res.writeHead(r.statusCode,{'Content-Type':r.headers['content-type']??'application/json','Cache-Control':'no-store'});r.pipe(res);});
 upstream.on('error',()=>{if(!res.headersSent)res.writeHead(503,{'Content-Type':'application/json'});if(!res.destroyed)res.end(JSON.stringify({ok:false,error:'unavailable'}));});
 res.on('close',()=>upstream.destroy());req.pipe(upstream);
};
async function stageServer(f,t){
 const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname==='/unified-stage/delivery'||url.pathname==='/unified-stage/delivery/events')return proxy(req,res,f.url+(url.pathname.endsWith('/events')?'/events':'')+url.search);
  if(url.pathname==='/unified-stage/gas')return proxy(req,res,f.gas.url);
  if(url.pathname==='/unified-stage/config.js'){res.writeHead(200,{'Content-Type':'text/javascript'}).end('window.WHITEBOARD_UNIFIED_STAGE='+JSON.stringify({mode:'staging-isolated',generation,synthetic:true,distributionUrl:'/unified-stage/delivery',gasUrl:'/unified-stage/gas'})+';');return;}
  const files={'/unified-stage/':['index.html','text/html'],'/unified-stage/app.js':['app.js','text/javascript']};
  if(!files[url.pathname]){res.writeHead(404).end();return;}
  const [file,mime]=files[url.pathname];res.writeHead(200,{'Content-Type':mime}).end(await readFile(path.join(out,file)));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
 return 'http://127.0.0.1:'+server.address().port+'/unified-stage/';
}
const showText=(page,value)=>page.locator('#wb-text-title').filter({hasText:value}).waitFor();
const submit=async(page,value)=>{
 await page.locator('#new-post').click();await page.locator('#json').fill(JSON.stringify(board(value)));await page.locator('#save-json').click();
};
const connect=async(page,url)=>{
 await page.goto(url);await page.locator('#token').fill(token);await page.locator('#connect-form button').click();await page.locator('#connect').waitFor({state:'hidden'});
};
const idFrom=page=>new URL(page.url()).searchParams.get('id');
test('real Chromium stage screen: stable URL, local/shared navigation, edits, deletion and GAS fallback',{timeout:60000},async t=>{
 const f=await fixture(t);f.launch();await f.ready();
 const url=await stageServer(f,t),browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE_PATH});
 t.after(()=>browser.close());
 const ca=await browser.newContext(),cb=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 const unsupported=await browser.newPage();
 await unsupported.addInitScript(()=>Object.defineProperty(navigator,'locks',{value:undefined}));
 await unsupported.goto(url);await unsupported.locator('#token').fill(token);await unsupported.locator('#connect-form button').click();
 await unsupported.locator('#status').filter({hasText:'Web Locks非対応'}).waitFor();assert.equal(await unsupported.locator('#connect').isVisible(),true);
 assert.equal((await f.api('read_view')).seq,0);await unsupported.close();
 const a=await ca.newPage(),b=await cb.newPage();await connect(a,url);await connect(b,url);
 await submit(a,'最初の図');await showText(a,'最初の図');await showText(b,'最初の図');const first=idFrom(a);assert.ok(first);assert.equal(idFrom(b),first);
 await submit(a,'二番目の図');await showText(a,'二番目の図');await showText(b,'二番目の図');const second=idFrom(a);assert.notEqual(second,first);
 await a.locator('#history-prev').click();await showText(a,'最初の図');await showText(b,'二番目の図');
 await a.locator('#shared-next').click();await showText(a,'二番目の図');await a.locator('#shared-prev').click();await showText(a,'最初の図');await showText(b,'最初の図');
 const stable=first;assert.equal(idFrom(a),stable);
 await a.locator('#wb-text-title').click();await a.getByRole('textbox',{name:'文字を編集'}).fill('直接編集');await a.getByRole('textbox',{name:'文字を編集'}).press('Control+Enter');
 await showText(a,'直接編集');await showText(b,'直接編集');assert.equal(idFrom(a),stable);assert.equal(idFrom(b),stable);
 await a.locator('#edit-json').click();await a.locator('#json').fill(JSON.stringify(board('JSON編集')));await a.locator('#save-json').click();await showText(a,'JSON編集');await showText(b,'JSON編集');
 assert.equal(idFrom(a),stable);await eventually(()=>f.readDisk().ackedSeq===4,'all edits projected');
 // A real outage leaves the canonical visible figure intact while the exact
 // browser-local operation is durably queued in GAS and survives reload.
 await f.stop();
 await a.locator('#wb-text-title').click();await a.getByRole('textbox',{name:'文字を編集'}).fill('停止中の編集');await a.getByRole('textbox',{name:'文字を編集'}).press('Control+Enter');
 await a.locator('#draft-status').filter({hasText:'GAS受理・本反映待ち'}).waitFor();await showText(a,'JSON編集');
 await a.reload();await a.locator('#connect').waitFor({state:'hidden'});await a.locator('#draft-status').filter({hasText:'GAS受理・本反映待ち'}).waitFor();assert.equal(idFrom(a),stable);
 f.launch({bootstrap:false});await f.ready();await eventually(()=>f.readDisk().ackedSeq===5,'fallback committed');
 await showText(a,'停止中の編集');await showText(b,'停止中の編集');assert.equal(idFrom(a),stable);
 // A separate screen edits the same stable ID while another input is
 // open. The stale operation must remain a local conflict, not overwrite.
 const cc=await browser.newContext(),c=await cc.newPage();await connect(c,url+'?id='+stable);await showText(c,'停止中の編集');
 await c.locator('#wb-text-title').click();await c.getByRole('textbox',{name:'文字を編集'}).fill('古い下書き');
 await b.locator('#edit-json').click();await b.locator('#json').fill(JSON.stringify(board('競合判定の正本')));await b.locator('#save-json').click();await showText(b,'競合判定の正本');await showText(a,'競合判定の正本');
 await c.getByRole('textbox',{name:'文字を編集'}).press('Control+Enter');await c.locator('#draft-status').filter({hasText:'競合・下書き保留'}).waitFor();
 assert.equal((await f.api('history_get',{id:stable})).entry.board.objects[0].text,'競合判定の正本');
 const held=await c.evaluate(()=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('wb-unified:')))));
 assert.equal(held.status,'conflict');assert.equal(held.op.board.objects[0].text,'古い下書き');assert.equal(held.op.id,stable);
 await cc.close();

 a.once('dialog',async dialog=>dialog.accept());await a.locator('#delete-board').click();await showText(a,'二番目の図');assert.equal(idFrom(a),second);
 a.once('dialog',async dialog=>dialog.accept());await a.locator('#delete-board').click();await a.locator('#wb-text-title').waitFor({state:'detached'});
 assert.equal(idFrom(a),null);assert.equal((await f.api('history_list')).orderedIds.length,0);
});
