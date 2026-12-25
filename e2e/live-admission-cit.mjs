// Local component integration test: actual browser build, verified source
// from dotfiles and whiteboard-gas, synthetic VM services/Drive only.
// No live/staging URL, account or key is used.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer,request} from 'node:http';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {historyId} from '../history-sync.mjs';
import {canonicalBoard} from '../board.mjs';

const scripts={
 'whiteboard-server.mjs':'8b846824a485beade80d4d117ccb945eb4d3f1b092156832b5760e9f4f9b3fa4',
 'whiteboard-history-queue.mjs':'c22e15353fd4b957f62df09f170dfa8d023d0058762431439097ab6a52612cf7',
 'whiteboard-transport-contract.mjs':'78bb8caa05acd560c700e367c76e38b1e12e0ec0803dc765ec3cb2b4346e2f1a',
};
const directory=process.env.WHITEBOARD_DISTRIBUTOR_CHECKOUT;
const gasDirectory=process.env.WHITEBOARD_GAS_CHECKOUT;
assert.ok(directory&&gasDirectory,'set WHITEBOARD_DISTRIBUTOR_CHECKOUT and WHITEBOARD_GAS_CHECKOUT to matching local source trees');
// Reject an unexpected source version BEFORE starting any child process.
const sources=await Promise.all(Object.entries(scripts).map(async([name,digest])=>{
 const bytes=await readFile(path.join(directory,'.bin',name));
 assert.ok(createHash('sha256').update(bytes).digest('hex')===digest,'unexpected distributor source; refuse to execute');
 return [name,bytes];
}));

const SCOPE='b'.repeat(64);
const KEY='synthetic-write-key-'.repeat(3),VIEW='synthetic-view-token-'.repeat(3),MAGIC='synthetic-magic-token-'.repeat(3);
const board=title=>canonicalBoard({schema:1,demo:true,objects:[{id:'title',type:'text',x:80,y:100,w:1000,h:40,color:'#111111',text:title}]});
const initial=board('local CIT initial live'),historical=board('local CIT archived original');
const values={TRANSPORT_SCOPE:SCOPE,SYNTHETIC_DEMO_ENABLED:'true',BOARD_JSON_FILE_ID:'seed',BOARD_WRITE_KEY:'synthetic-other-post-key-'.repeat(3),HISTORY_RESTORE_KEY:KEY,VIEW_TOKEN:VIEW,MAGIC_TOKEN:MAGIC,board_meta:JSON.stringify({rev:String(Date.now()),chunks:1}),board_chunk_0:JSON.stringify(initial)};
const files=new Map();let allocated=0,held=false;
const owner={getEmail:()=> 'owner@example.invalid'};
const privateResource=(extra={})=>({isTrashed:()=>!!extra.trashed,getSharingAccess:()=> 'PRIVATE',getViewers:()=>[],getEditors:()=>[],getOwner:()=>owner,...extra});
const folder=privateResource({getId:()=> 'folder',createFile:(name,raw,mime)=>{
 const id='file-'+(++allocated),file=privateResource({getId:()=>id,raw,name,trashed:false,getBlob:()=>({getDataAsString:()=>file.raw}),isTrashed:()=>file.trashed,setTrashed:v=>{file.trashed=v;}});
 files.set(id,file);return file;
}});
const props={getProperty:k=>values[k],setProperties:o=>Object.assign(values,o)};
const ctx=vm.createContext({ContentService:{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})},PropertiesService:{getScriptProperties:()=>props},DriveApp:{Access:{PRIVATE:'PRIVATE'},createFolder:()=>folder,getFolderById:()=>folder,getFileById:id=>files.get(id)},Utilities:{getUuid:randomUUID,DigestAlgorithm:{SHA_256:'sha'},Charset:{UTF_8:'UTF-8'},computeDigest:(_,s)=>[...createHash('sha256').update(s).digest()].map(x=>x>127?x-256:x)},LockService:{getScriptLock:()=>{let owned=false;return {tryLock:()=>{if(held)return false;held=owned=true;return true;},hasLock:()=>owned,releaseLock:()=>{assert.equal(owned,true);held=owned=false;}};}}});
const gasSources={
 'Code.js':'0090213a023a99e8051d4cd1c1b0c448ae50ba2040d57ec8ebf7cc75a85cffc0',
 'UnifiedAdapter.js':'b9a390be01aaaa2afeeff4ef0591821b36958cf0a17ac9d7ffa59ad2dc7583d7',
 'UnifiedJournal.js':'4b24d476fc6e3492fc79e4d2bb7c41f2a2c83b60d54cf3a4fdf738f5a75aedb1',
 'JwtLibrary.js':'80ec32b73496d51270251f8d108d970b985200747d77a055218b76a19f75d71b',
};
for(const [name,digest] of Object.entries(gasSources)){const source=await readFile(path.join(gasDirectory,name));assert.equal(createHash('sha256').update(source).digest('hex'),digest,'unexpected GAS source; refuse to execute');new vm.Script(source.toString('utf8'),{filename:name}).runInContext(ctx);}
const gas=body=>ctx.doPost({postData:{contents:JSON.stringify(body)}});
const prior=[];
for(let i=0;i<18;i++){
 const result=gas({action:'history_put',token:VIEW,rev:String(i+1),board:board('existing '+i)});
 assert.equal(result.ok,true);prior.push(result.entry.id);
}
const initialId=await historyId(initial);
let holdWrite=true,releaseWrite,writeGate=new Promise(r=>releaseWrite=r),writeAttempts=0,prepareRequests=[],restoreRequests=[];
async function archiveRequest(body,base){
 values.REALTIME_ENDPOINT=base+'realtime';
 if(body.action==='history_put')return {ok:false,error:'busy'}; // ordinary background sync deliberately unavailable
 if(body.action==='render_timing')return {ok:true};
 if(body.action==='history_prepare_edit'){prepareRequests.push(body);}
 if(body.action==='history_restore_live'){restoreRequests.push(body);}
 if(body.action==='history_update'){writeAttempts++;if(holdWrite)await writeGate;}
 return gas(body);
}

const screenState={
 a:{pollBlocked:true,sseBlocked:false,connections:0,polls:0,streams:new Set()},
 b:{pollBlocked:true,sseBlocked:false,connections:0,polls:0,streams:new Set()},
};
const localEndpoint='http://127.0.0.1:8911/';
const json=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
const readBody=async req=>{let raw='';for await(const part of req)raw+=part;return raw;};
let base,server,child,browser;
async function proxy(req,res,url,raw=''){
 const screen=screenState[req.headers['x-cit-screen']];
 const isStream=url.pathname==='/realtime/events';
 if(isStream&&screen?.sseBlocked)return json(res,503,{ok:false});
 if(!isStream&&screen&&req.method==='POST'&&JSON.parse(raw||'{}').action==='read_view'){
  if(screen.pollBlocked)return json(res,503,{ok:false});
  screen.polls++;
 }
 const upstream=request(localEndpoint.replace(/\/$/,'')+(isStream?'/events':'/')+url.search,
  {method:req.method,headers:{'Content-Type':'text/plain;charset=UTF-8'}},response=>{
   if(isStream&&response.statusCode===200&&screen){screen.connections++;screen.streams.add(res);}
   res.writeHead(response.statusCode??502,response.headers);
   response.pipe(res);
  });
 upstream.on('error',()=>{if(!res.headersSent)json(res,502,{ok:false});else res.destroy();});
 res.on('close',()=>{screen?.streams.delete(res);upstream.destroy();});
 upstream.end(raw);
}

function serve(){
 return createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,base??'http://127.0.0.1');
   if(url.pathname==='/gas'&&req.method==='POST')return json(res,200,await archiveRequest(JSON.parse(await readBody(req)),base));
   if(['/realtime','/realtime/events'].includes(url.pathname))return await proxy(req,res,url,req.method==='POST'?await readBody(req):'');
   if(!url.pathname.startsWith('/whiteboard/'))return json(res,404,{ok:false});
   const rel=url.pathname.slice('/whiteboard/'.length);
   if(rel==='config.js'){
    res.writeHead(200,{'Content-Type':'text/javascript'});return res.end(`window.BOARD_ENDPOINT=${JSON.stringify(base+'gas')};window.GOOGLE_CLIENT_ID="synthetic";`);
   }
   const file=rel===''?'index.html':rel==='app.js'?'app.js':/^[a-f0-9]{64}$/.test(rel)?'404.html':null;
   if(!file)return json(res,404,{ok:false});
   const bytes=await readFile(path.join('dist',file));
   res.writeHead(file==='404.html'?404:200,{'Content-Type':file.endsWith('.js')?'text/javascript':'text/html;charset=utf-8'});
   res.end(bytes);
  }catch{if(!res.headersSent)json(res,500,{ok:false});else res.destroy();}
 });
}
const listen=(s,port)=>new Promise((resolve,reject)=>{
 s.once('error',reject);s.listen(port,'127.0.0.1',()=>{s.removeListener('error',reject);resolve(s.address().port);});
});
async function until(test,message,ms=15000){
 const end=Date.now()+ms;
 while(!await test()){
  if(Date.now()>=end)throw Error(message);
  await new Promise(resolve=>setTimeout(resolve,50));
 }
}
async function post(body){
 assert.ok(child?.exitCode===null,'local distributor is not running');
 const result=await fetch(localEndpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error'});
 assert.ok(result.ok,'local distributor rejected request');
 return result.json();
}
const waitText=(p,title,ms=10000)=>p.waitForFunction(value=>document.querySelector('.wb-text')?.textContent===value,title,{timeout:ms});
async function openScreen(name){
 const context=await browser.newContext({serviceWorkers:'block',extraHTTPHeaders:{'X-CIT-Screen':name}});
 // No browser request may reach production, Google, or another host.
 await context.route('**/*',route=>{
  const url=new URL(route.request().url());
  return url.origin===new URL(base).origin&&
   (url.pathname.startsWith('/whiteboard/')||['/gas','/realtime','/realtime/events'].includes(url.pathname))
   ?route.continue():route.abort();
 });
 const page=await context.newPage();
 await page.goto(base+'whiteboard/#magic='+MAGIC);
 await waitText(page,initial.objects[0].text);
 return {context,page};
}

const HOME=await mkdtemp(path.join(tmpdir(),'whiteboard-live-admission-cit-'));
try{
 const config=path.join(HOME,'.config','whiteboard'),code=path.join(HOME,'distributor');
 await mkdir(config,{recursive:true});await mkdir(code,{recursive:true});
 const data=path.join(HOME,'.local','share','whiteboard');await mkdir(data,{recursive:true});
 await Promise.all([
  writeFile(path.join(config,'write-key'),KEY,{mode:0o600}),
  writeFile(path.join(config,'view-token'),VIEW,{mode:0o600}),
  writeFile(path.join(data,'board.json'),JSON.stringify(initial)),
  ...sources.map(([name,bytes])=>writeFile(path.join(code,name),bytes)),
 ]);
 // The pinned server has a fixed port: fail if anything already owns it.
 // Do not probe or send requests to an existing service.
 const probe=createServer();await listen(probe,8911);await new Promise(resolve=>probe.close(resolve));
 server=serve();const port=await listen(server,0);base=`http://127.0.0.1:${port}/`;
 child=spawn(process.execPath,[path.join(code,'whiteboard-server.mjs')],{
  env:{HOME,PATH:process.env.PATH??'',WHITEBOARD_HISTORY_ENDPOINT:base+'gas',WHITEBOARD_TRANSPORT_SCOPE:SCOPE,NO_PROXY:'127.0.0.1,localhost'},
  stdio:['ignore','pipe','pipe'],
 });
 let ready=false,output='';
 child.stdout.on('data',buf=>{output+=buf.toString();if(output.includes('whiteboard-server on 127.0.0.1:8911'))ready=true;});
 child.stderr.resume();
 await until(()=>ready&&child.exitCode===null,'isolated distributor failed to start');
 browser=await chromium.launch();
 const one=await openScreen('a'),two=await openScreen('b');
 await until(()=>screenState.a.connections>0&&screenState.b.connections>0,'two SSE streams did not connect');

 const rawBefore=await post({action:'read_view',token:VIEW});
 assert.equal(await historyId(rawBefore.board),initialId);
 assert.equal(gas({action:'history_get',token:VIEW,id:initialId}).error,'not found');
 const edited='live edited by direct tap';
 await one.page.locator('#wb-text-title').click();
 await one.page.locator('.wb-inline-input').fill(edited);
 await one.page.locator('#status').click();
 await Promise.all([waitText(one.page,edited),waitText(two.page,edited)]);
 await until(()=>writeAttempts>0,'new queued write did not start');
 assert.equal(prepareRequests.length,1);
 assert.deepEqual(prepareRequests[0],{action:'history_prepare_edit',token:VIEW,id:initialId,expectedContentId:initialId,rev:rawBefore.rev,board:rawBefore.board});
 assert.equal(gas({action:'history_get',token:VIEW,id:initialId}).entry.board.objects[0].text,initial.objects[0].text);
 assert.equal(gas({action:'history_list',token:VIEW}).entries.length,19);
 const rawAfter=await post({action:'read_view',token:VIEW});assert.equal(rawAfter.rev,rawBefore.rev);assert.deepEqual(rawAfter.board,rawBefore.board);
 console.log('ok: both real browsers received SSE for safely admitted live ID before GAS storage settled; live revision unchanged');
 holdWrite=false;releaseWrite();
 await until(()=>gas({action:'history_get',token:VIEW,id:initialId}).entry.board.objects[0].text===edited,'GAS did not settle');
 assert.deepEqual(gas({action:'history_list',token:VIEW}).entries.map(e=>e.id).sort(),[...prior,initialId].sort());
 // Reproduce the legacy bug: a raw live remains after its archive was
 // deleted. Ordinary sync and editing must NOT resurrect that tombstone.
 const next=board('tombstoned raw live'),nextId=await historyId(next);
 let submittedAt=Date.now();
 const publish=async scene=>post({action:'publish_view',token:VIEW,postId:randomUUID(),submittedAt:submittedAt=Math.max(Date.now(),submittedAt+1),board:scene});
 assert.equal((await publish(next)).ok,true);
 const rawNext=await post({action:'read_view',token:VIEW});
 values['whiteboard_history_deleted_'+nextId]='1'; // old deployment's marker, same failure as production
 assert.equal(gas({action:'history_restore_info',token:VIEW,id:nextId}).error,'forbidden');
 assert.equal(gas({action:'history_restore_live',token:VIEW,id:nextId,expectedContentId:nextId,rev:rawNext.rev,board:rawNext.board,expectedTombstone:'1'}).error,'forbidden');
 await Promise.all([waitText(one.page,next.objects[0].text),waitText(two.page,next.objects[0].text)]);
 const restoredText='restored draft follows live';
 await one.page.locator('#wb-text-title').click();await one.page.locator('.wb-inline-input').fill(restoredText);await one.page.locator('#status').click();
 await one.page.locator('#text-draft-restore').waitFor({state:'visible'});
 assert.match(await one.page.locator('#text-sync-status').textContent(),/削除済/);
 assert.equal(await two.page.locator('#wb-text-title').textContent(),next.objects[0].text);
 assert.equal(gas({action:'history_get',token:VIEW,id:nextId}).error,'not found');
 // A tombstoned individual URL needs the authenticated live read for
 // initial rendering. Resume normal startup polling only for this reload,
 // then block it again so the second screen's edit still proves SSE.
 screenState.a.pollBlocked=false;
 await one.page.reload();await waitText(one.page,restoredText);await one.page.locator('#text-draft-restore').waitFor({state:'visible'});
 screenState.a.pollBlocked=true;
 one.page.once('dialog',d=>d.dismiss());await one.page.locator('#text-draft-restore').click();
 await one.page.waitForFunction(()=>!document.querySelector('#text-draft-restore').disabled);
 assert.equal(restoreRequests.length,0);assert.equal(gas({action:'history_get',token:VIEW,id:nextId}).error,'not found');
 holdWrite=true;writeGate=new Promise(r=>releaseWrite=r);const previousWrites=writeAttempts;
 one.page.once('dialog',d=>d.accept());await one.page.locator('#text-draft-restore').click();
 await Promise.all([waitText(one.page,restoredText),waitText(two.page,restoredText)]);
 await until(()=>writeAttempts>previousWrites,'restored queued edit did not start');
 assert.equal(restoreRequests.length,1);
 assert.deepEqual(restoreRequests[0],{action:'history_restore_live',token:VIEW,key:KEY,id:nextId,expectedContentId:nextId,rev:rawNext.rev,board:rawNext.board,expectedTombstone:'1'});
 assert.equal(gas({action:'history_get',token:VIEW,id:nextId}).entry.board.objects[0].text,next.objects[0].text);
 const same=await post({action:'read_view',token:VIEW});assert.deepEqual(same.board,rawNext.board);assert.equal(same.rev,rawNext.rev);
 holdWrite=false;releaseWrite();
 await until(()=>gas({action:'history_get',token:VIEW,id:nextId}).entry.board.objects[0].text===restoredText,'restored edit did not settle');
 const keep=[...prior,initialId,nextId].sort();
 assert.deepEqual(gas({action:'history_list',token:VIEW}).entries.map(e=>e.id).sort(),keep);
 console.log('ok: tombstoned real live held after reload/cancel; explicit restore then 2-screen SSE, same stable ID/revision, existing histories retained');
 // With 20 occupied slots, neither ordinary admission nor explicit restore
 // can delete an existing figure to make room.
 const full=board('third unarchived live'),fullId=await historyId(full);
 assert.equal((await publish(full)).ok,true);
 await Promise.all([waitText(one.page,full.objects[0].text),waitText(two.page,full.objects[0].text)]);
 await one.page.locator('#wb-text-title').click();await one.page.locator('.wb-inline-input').fill('capacity draft');await one.page.locator('#status').click();
 await one.page.waitForFunction(()=>document.querySelector('#text-sync-status').textContent.includes('履歴上限'));
 assert.equal(await two.page.locator('#wb-text-title').textContent(),full.objects[0].text);
 assert.equal(gas({action:'history_get',token:VIEW,id:fullId}).error,'not found');
 const tomb=board('fourth tombstoned live'),tombId=await historyId(tomb);
 assert.equal(gas({action:'history_delete',token:VIEW,id:tombId}).deleted,true);
 assert.equal((await publish(tomb)).ok,true);
 await Promise.all([waitText(one.page,tomb.objects[0].text),waitText(two.page,tomb.objects[0].text)]);
 await one.page.locator('#wb-text-title').click();await one.page.locator('.wb-inline-input').fill('capacity restore draft');await one.page.locator('#status').click();
 await one.page.locator('#text-draft-restore').waitFor({state:'visible'});
 one.page.once('dialog',d=>d.accept());await one.page.locator('#text-draft-restore').click();
 await one.page.waitForFunction(()=>document.querySelector('#text-sync-status').textContent.includes('履歴上限'));
 assert.equal(await two.page.locator('#wb-text-title').textContent(),tomb.objects[0].text);
 assert.equal(gas({action:'history_get',token:VIEW,id:tombId}).error,'not found');
 assert.deepEqual(gas({action:'history_list',token:VIEW}).entries.map(e=>e.id).sort(),keep);
 assert.equal([...files.values()].filter(f=>f.trashed).length,2); // only replaced versions of the two edited IDs
 console.log('ok: full 20-entry archive preserved all existing IDs/files on both admission and explicit restoration; original tombstone retained');
}finally{
 holdWrite=false;releaseWrite?.();
 await browser?.close();
 if(child?.exitCode===null){
  child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));
 }
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await rm(HOME,{recursive:true,force:true});
}
console.log('live admission CIT passed (verified distributor and GAS source, synthetic services only)');
