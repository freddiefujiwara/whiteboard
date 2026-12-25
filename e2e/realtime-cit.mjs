// Loopback component integration test: actual Whiteboard browser build and
// pinned, unmodified dotfiles distributor. The GAS archive is a synthetic
// local dependency, NOT production or the real shared staging API.
import assert from 'node:assert/strict';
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
const directory=process.env.WHITEBOARD_DISTRIBUTOR_CHECKOUT||'.cit-distributor';
// Exact source from dotfiles #76 merge aa14ad40b233ee563fddbf4d1532555677e4e2ca.
// Reject a modified or floating checkout BEFORE starting any child process.
const sources=await Promise.all(Object.entries(scripts).map(async([name,digest])=>{
 const bytes=await readFile(path.join(directory,'.bin',name));
 assert.ok(createHash('sha256').update(bytes).digest('hex')===digest,'unexpected distributor source; refuse to execute');
 return [name,bytes];
}));
const HOME=await mkdtemp(path.join(tmpdir(),'whiteboard-realtime-cit-'));
const SCOPE='b'.repeat(64);
const KEY='synthetic-write-key-'.repeat(3),VIEW='synthetic-view-token-'.repeat(3),MAGIC='synthetic-magic-token-'.repeat(3);
const board=title=>canonicalBoard({schema:1,demo:true,objects:[{id:'title',type:'text',x:80,y:100,w:1000,h:40,color:'#111111',text:title}]});
const initial=board('local CIT initial live'),historical=board('local CIT archived original');
const archive=new Map(),deleted=new Set();
const historicalId=await historyId(historical);
archive.set(historicalId,{id:historicalId,rev:String(Date.now()-10000),board:historical});
const metadata=e=>{const {board,...rest}=e;return rest;};
let holdWrite=false,releaseWrite,writeGate=null,writeAttempts=0;
async function archiveRequest(body,base){
 if(body.action==='magic')return body.token===MAGIC?{ok:true,endpoint:base+'realtime',viewToken:VIEW}:{ok:false,error:'forbidden'};
 if(body.action==='render_timing')return {ok:true}; // local-only telemetry sink
 if(body.token!==VIEW)return {ok:false,error:'forbidden'};
 if(body.action==='transport_mode')return {ok:true,mode:'legacy',scope:SCOPE,generation:null};
 if(body.action==='fallback_get')return {ok:true,pending:null};
 if(body.action==='history_list')return {ok:true,entries:[...archive.values()].map(metadata).sort((a,b)=>Number(b.rev)-Number(a.rev)),deletedIds:(body.knownIds??[]).filter(id=>deleted.has(id))};
 if(body.action==='history_get'){
  const entry=archive.get(body.id);
  return entry?{ok:true,entry,editable:true}:{ok:false,error:'not found'};
 }
 if(body.action==='history_put'){
  const id=await historyId(body.board);
  if(deleted.has(id))return {ok:true,deleted:true,retained:false};
  const entry=archive.get(id)??{id,rev:body.rev,board:body.board};
  archive.set(id,entry);
  return {ok:true,retained:true,entry:metadata(entry)};
 }
 if(body.action==='history_update'){
  writeAttempts++;
  if(holdWrite)await writeGate;
  const entry=archive.get(body.id);
  if(!entry)return {ok:false,error:'not found'};
  const contentId=await historyId(body.board),current=entry.contentId??entry.id;
  if(contentId!==current&&body.expectedContentId!==current)return {ok:false,error:'history conflict'};
  if(contentId!==current)archive.set(body.id,{...entry,board:body.board,contentId});
  return {ok:true,entry:metadata(archive.get(body.id))};
 }
 throw Error('unsupported synthetic archive operation');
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

 // Polling is blocked for both browsers. A live edit can arrive only through
 // an SSE stream from the REAL pinned distributor, not the mock GAS.
 let lastSubmittedAt=Date.now();
 async function publish(scene,submittedAt=Math.max(Date.now(),lastSubmittedAt+1)){
  lastSubmittedAt=submittedAt;
  const payload={action:'publish_view',token:VIEW,postId:randomUUID(),submittedAt,board:scene};
  const result=await post(payload);assert.equal(result.ok,true);
  return {payload,result};
 }
 const next=board('local CIT SSE update'),started=Date.now();
 const {payload,result}=await publish(next);
 await Promise.all([waitText(one.page,next.objects[0].text),waitText(two.page,next.objects[0].text)]);
 console.log(`ok - loopback CIT 07: real distributor SSE only, two browser renders in ${Date.now()-started} ms (local, not production latency)`);
 const duplicate=await post(payload);
 assert.equal(duplicate.duplicate,true);assert.equal(duplicate.rev,result.rev);
 console.log('ok - loopback CIT 08: identical real distributor publication keeps revision');

 // Cut screen B's physical proxied SSE stream and also its polls. Screen A
 // must receive the new message while B retains the last rendered board.
 screenState.b.sseBlocked=true;
 for(const stream of screenState.b.streams)stream.destroy();
 await until(()=>screenState.b.streams.size===0,'screen B SSE did not close');
 const missed=board('local CIT disconnected update');await publish(missed);
 await waitText(one.page,missed.objects[0].text);
 assert.equal(await two.page.locator('.wb-text').first().textContent(),next.objects[0].text);
 // Real read_view polling catches up before SSE is re-enabled.
 screenState.b.pollBlocked=false;await waitText(two.page,missed.objects[0].text,20000);
 assert.ok(screenState.b.polls>0,'poll fallback reached distributor');
 const oldConnections=screenState.b.connections;
 screenState.b.sseBlocked=false;
 await until(()=>screenState.b.connections>oldConnections,'SSE did not reconnect',20000);
 screenState.b.pollBlocked=true;
 const reconnected=board('local CIT SSE after reconnect');await publish(reconnected);
 await Promise.all([waitText(one.page,reconnected.objects[0].text),waitText(two.page,reconnected.objects[0].text)]);
 console.log('ok - loopback CIT 07: actual stream loss, polling recovery, SSE reconnect and fresh notification');

 // Historical content notifications are emitted before the distributor's
 // durable outgoing GAS save completes. Hold the synthetic GAS response to
 // prove that waiting for storage is not the delivery critical path.
 const historyConnections={a:screenState.a.connections,b:screenState.b.connections};
 for(const viewer of [one,two]){
  await viewer.page.goto(base+'whiteboard/'+historicalId+'#magic='+MAGIC,{waitUntil:'domcontentloaded'});
  await waitText(viewer.page,historical.objects[0].text);
 }
 // Rendering a cached history is independent of the new auth/mode/SSE
 // handshake after navigation. Wait for a fresh stream in both contexts
 // before injecting the history event; otherwise this is a timing race.
 await until(()=>Object.entries(screenState).every(([name,s])=>s.connections>historyConnections[name]&&s.streams.size>0),'both navigated history viewers must reconnect SSE');
 const pre=await post({action:'read_view',token:VIEW});
 await post({action:'history_get',token:VIEW,id:historicalId,edit:true});
 holdWrite=true;writeGate=new Promise(resolve=>{releaseWrite=resolve;});
 const edited=board('local CIT history SSE before storage'),editedId=await historyId(edited);
 const editStart=Date.now();
 const accepted=await post({action:'history_update',token:VIEW,id:historicalId,expectedContentId:historicalId,board:edited});
 assert.equal(accepted.pending,true);
 await until(()=>writeAttempts>0,'distributor did not begin background archive write');
 await Promise.all([waitText(one.page,edited.objects[0].text),waitText(two.page,edited.objects[0].text)]);
 assert.equal(archive.get(historicalId).contentId,undefined,'backend is still deliberately blocked');
 console.log(`ok - loopback CIT 07: history SSE delivered to both screens before GAS substitute storage (${Date.now()-editStart} ms)`);
 holdWrite=false;releaseWrite();
 await until(()=>archive.get(historicalId)?.contentId===editedId,'background archive write did not settle');
 const live=await post({action:'read_view',token:VIEW});
 assert.equal(live.rev,pre.rev,'history update must preserve live revision');
 assert.equal(await historyId(live.board),await historyId(pre.board));
 console.log('ok - loopback CIT 07/10: background storage settled, archive and live contents remain distinct');
}finally{
 holdWrite=false;releaseWrite?.();
 await browser?.close();
 if(child?.exitCode===null){
  child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));
 }
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await rm(HOME,{recursive:true,force:true});
}
console.log('loopback distributor CIT passed (actual pinned distributor, synthetic GAS only)');
