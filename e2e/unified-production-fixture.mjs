import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomUUID,webcrypto} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
const dotDirectory=process.env.WHITEBOARD_DOTFILES_CHECKOUT;
assert.ok(dotDirectory,'WHITEBOARD_DOTFILES_CHECKOUT is required');
const dotPins={".bin/whiteboard-server.mjs": "8b846824a485beade80d4d117ccb945eb4d3f1b092156832b5760e9f4f9b3fa4", ".bin/whiteboard-unified-server.mjs": "6f5b85f83f4bedf905774737b369fc3c304626c7b9f0866efd471a0c68e5dfe5", "prototype/whiteboard/unified-journal.mjs": "cfc799fb7cf13250103a98be8e745ee9e1f11abc87abeb02da8448ab34de14af", "prototype/whiteboard/durable-writer.mjs": "f2ede40bb878b095acf0fa26ee4dd6527db6a02cf6bc3365fcfd81df2bd7f9ec", "prototype/whiteboard/chunked-bootstrap.mjs": "263632a01696598fa91c5081937bbe9b1d1e92c1289481eb5c4343026ba8819d", "prototype/whiteboard/cutover-rehearsal-admission.mjs": "87d18c119021693faf71b867302b8647e50383b99e9cdf8a0293005ec9105b73", ".bin/whiteboard-transport-contract.mjs": "78bb8caa05acd560c700e367c76e38b1e12e0ec0803dc765ec3cb2b4346e2f1a"};
for(const [name,digest] of Object.entries(dotPins)){
 assert.equal(createHash('sha256').update(fs.readFileSync(path.join(dotDirectory,name))).digest('hex'),digest,'unexpected delivery source; refuse to execute');
}
const {createJournalModel,latestId}=await import(path.join(dotDirectory,'prototype/whiteboard/unified-journal.mjs'));
const source=fs.readFileSync(path.join(dotDirectory,'.bin/whiteboard-server.mjs'),'utf8');
const start=source.indexOf('function validate(s)'),end=source.indexOf('\nconst clients',start);
assert.ok(start>=0&&end>start);
const normalize=b=>JSON.parse(JSON.stringify(vm.runInNewContext(source.slice(start,end)+'\nvalidate')(b)));
const model=createJournalModel(normalize);
const serverFile=path.join(dotDirectory,'.bin/whiteboard-unified-server.mjs');
const generation='a'.repeat(64),key='journal-internal-'.padEnd(48,'k'),viewToken='synthetic-view-'.padEnd(48,'v');
const id=n=>n.toString(16).padStart(64,'0'),opId=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
const board=text=>({schema:1,demo:true,objects:[{id:'title',type:'text',x:0,y:0,w:100,h:20,text}]});
const snapshot={generation,records:[],tombstones:[],complete:true};
const genesis=model.initialize(snapshot).envelope;
const command=(head,type,id,n,extra)=>({generation,opId:opId(n),expectedSeq:head.state.seq,expectedDigest:head.digest,type,id,...extra});
const publish=(head,n,text)=>command(head,'publish',id(n),n,{board:board(text),evictId:null});
const result=r=>{assert.equal(r.ok,true,JSON.stringify(r));return r.envelope;};
const localFetch=(url,opts={})=>fetch(url,{...opts,signal:opts.signal??AbortSignal.timeout(1500)});
async function eventually(fn,description='condition',ms=7000){
 const deadline=Date.now()+ms;let last;
 while(Date.now()<deadline){
  try{last=await fn();if(last)return last;}catch(e){last=e;}
  await sleep(30);
 }
 assert.fail(description+' not satisfied: '+(last instanceof Error?last.message:JSON.stringify(last)));
}
async function listen(s){s.listen(0,'127.0.0.1');await once(s,'listening');return s.address().port;}
async function freePort(){const s=createServer();const port=await listen(s);await new Promise(r=>s.close(r));return port;}

const transportScope='c'.repeat(64);
const token=viewToken,stage='synthetic-stage',folderId='synthetic-unified-folder',pointer='UNIFIED_JOURNAL_POINTER',claimKey='UNIFIED_JOURNAL_CLAIM';
const ownerId='00000000-0000-4000-8000-000000000001';
const hash=b=>createHash('sha256').update(JSON.stringify(b)).digest('hex');
// Local manual cross-CIT: execute only the reviewed GAS adapter sources
// from a caller-specified checkout, with synthetic services and loopback HTTP.
const gasDirectory=process.env.WHITEBOARD_GAS_ADAPTER_CHECKOUT;
assert.ok(gasDirectory,'WHITEBOARD_GAS_ADAPTER_CHECKOUT is required');
const expectedSources={"Code.js": "0090213a023a99e8051d4cd1c1b0c448ae50ba2040d57ec8ebf7cc75a85cffc0", "UnifiedJournal.js": "4b24d476fc6e3492fc79e4d2bb7c41f2a2c83b60d54cf3a4fdf738f5a75aedb1", "UnifiedAdapter.js": "5eb4d1764a1b84f1993b16bb0ca1e5b4a8ff535cec06878c3b486b05e7fc44b4", "JwtLibrary.js": "80ec32b73496d51270251f8d108d970b985200747d77a055218b76a19f75d71b"};
const sources=Object.entries(expectedSources).map(([name,digest])=>{
 const bytes=fs.readFileSync(path.join(gasDirectory,name));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),digest,'unexpected GAS source; refuse to execute');
 return {name,source:bytes.toString('utf8')};
});
function gasFixture(options={}){
 const values={SYNTHETIC_DEMO_ENABLED:'true',BOARD_JSON_FILE_ID:'seed',VIEW_TOKEN:token,BOARD_WRITE_KEY:'old-write-key'.repeat(3),MAGIC_TOKEN:'old-magic-key'.repeat(3),
  UNIFIED_JOURNAL_ENABLED:'true',UNIFIED_JOURNAL_ENV:'staging',UNIFIED_JOURNAL_STAGING_SCRIPT_ID:stage,UNIFIED_JOURNAL_GENERATION:generation,
  UNIFIED_JOURNAL_KEY:key,UNIFIED_JOURNAL_FOLDER_ID:folderId,TRANSPORT_SCOPE:transportScope,...options.values};
 const calls={allocated:0,sets:0,claimSets:0,released:0,folderReads:0},files=new Map(),fault={...options.fault};
 const owner={getEmail:()=> 'owner@example.invalid'},resource=(extra={})=>({getOwner:()=>owner,getViewers:()=>[],getEditors:()=>[],getSharingAccess:()=> 'PRIVATE',isTrashed:()=>false,...extra});
 const props={getProperty:k=>values[k],setProperty:(k,v)=>{assert.ok([pointer,claimKey,'UNIFIED_JOURNAL_BOOTSTRAP'].includes(k));const mode=k===pointer?fault.set:fault.claimSet;if(k===pointer)calls.sets++;else calls.claimSets++;if(mode==='before')throw Error('set failed');values[k]=v;if(mode==='after')throw Error('ambiguous');},setProperties:o=>Object.assign(values,o)};
 const folder=resource({getId:()=>folderId,createFile:(name,raw,mime)=>{
  assert.match(name,/^unified-(?:journal|bootstrap-(?:index|chunk))-[a-f0-9-]{36}\.json$/);assert.equal(mime,'application/json');
  if(fault.create)throw Error('quota');
  const fileId='f'+(++calls.allocated),file=resource({name,raw,getId:()=>fileId,getName:()=>file.name,getBlob:()=>({getDataAsString:()=>file.raw}),
   getParents:()=>{let used=false;return {hasNext:()=>!used,next:()=>{used=true;return {getId:()=>file.parent};}};},
   parent:folderId,setTrashed:()=>assert.fail('never trash any file')});
  if(fault.filePrivate)file.getSharingAccess=()=> 'ANYONE';
  if(fault.fileName)file.name='wrong';
  if(fault.fileParent)file.parent='other';
  if(fault.fileRead)file.raw+=' ';
  files.set(fileId,file);return file;
 }});
 let held=false;
 const context=vm.createContext({ContentService:{MimeType:{JSON:'json'},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})},PropertiesService:{getScriptProperties:()=>props},
  ScriptApp:{getScriptId:()=>fault.project??stage},DriveApp:{Access:{PRIVATE:'PRIVATE'},getFolderById:id=>{calls.folderReads++;assert.equal(id,folderId);return folder;},getFileById:id=>files.get(id)},
  Utilities:{getUuid:randomUUID,base64DecodeWebSafe:s=>[...Buffer.from(s,'base64url')].map(x=>x>127?x-256:x),base64EncodeWebSafe:bytes=>Buffer.from(bytes.map(x=>x&255)).toString('base64url'),DigestAlgorithm:{SHA_256:'sha'},Charset:{UTF_8:'UTF-8'},computeDigest:(_,s)=>[...createHash('sha256').update(s).digest()].map(x=>x>127?x-256:x)},
  LockService:{getScriptLock:()=>{let own=false;return {tryLock:()=>{fault.beforeLock?.();if(fault.busy||held)return false;held=own=true;return true;},hasLock:()=>own,releaseLock:()=>{assert.equal(own,true);held=own=false;calls.released++;}};}}});
 for(const s of sources)new vm.Script(s.source,{filename:process.cwd()+'/'+s.name}).runInContext(context);
 const normalize=b=>JSON.parse(JSON.stringify(context.validate_(b))),model=createJournalModel(normalize);
 const snapshot=(records=[],tombstones=[])=>({generation,records,tombstones,complete:true});
 const post=(action,fields={},auth={key,owner:ownerId})=>context.doPost({postData:{contents:JSON.stringify({action,generation,...auth,...fields})}});
 const claim=(owner=ownerId)=>post('journal_claim',{owner});
 const init=(records=[],tombstones=[])=>{const got=claim();return got.ok?post('journal_init',{snapshot:snapshot(records,tombstones)}):got;};
 const publish=(head,n,text,number=n,evictId=null)=>({generation,opId:opId(number),expectedSeq:head.state.seq,expectedDigest:head.digest,type:'publish',id:id(n),board:board(text),evictId});
 const cmd=(head,type,n,number,extra)=>({generation,opId:opId(number),expectedSeq:head.state.seq,expectedDigest:head.digest,type,id:id(n),...extra});
 const record=(n,order)=>{const b=normalize(board('fixture'+n));return {id:id(n),contentId:hash(b),version:1,order,inserted:false,board:b};};
 const project=(head,op)=>{const r=model.apply(head,op);assert.equal(r.ok,true,JSON.stringify(r));return {r,response:post('journal_project',{op,receipt:r.receipt,digest:r.envelope.digest})};};
 const file=()=>files.get(JSON.parse(values[pointer]).fileId);
 return {values,calls,files,fault,folder,context,model,post,init,claim,snapshot,publish,cmd,record,project,file};
}
async function mockGas(){
 const gas=gasFixture(),state={hold:false,loseResponse:false,loseReleaseResponse:false,waiters:[],requests:[]};
 const remote=createServer(async(req,res)=>{
  let raw='';for await(const buf of req)raw+=buf;
  const body=JSON.parse(raw);state.requests.push(body);
  if(body.action==='journal_project'&&state.hold)await new Promise(resolve=>state.waiters.push(resolve));
  const result=gas.context.doPost({postData:{contents:raw}});
  if(body.action==='journal_project'&&state.loseResponse){state.loseResponse=false;return res.destroy();}
  if(body.action==='journal_release'&&state.loseReleaseResponse){state.loseReleaseResponse=false;return res.destroy();}
  if(!res.destroyed)res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result));
 });
 const port=await listen(remote);
 return {state,gas,url:'http://127.0.0.1:'+port,
  release(){state.hold=false;for(const resolve of state.waiters.splice(0))resolve();},
  async close(){this.release();remote.closeAllConnections();await new Promise(resolve=>remote.close(resolve));}
 };
}
async function fixture(t,{primed=false,configPatch={},envPatch={},remotePatch={}}={}){
 const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'whiteboard-unified-'));
 const gas=await mockGas();if(primed)gas.state.confirmed=structuredClone(genesis);Object.assign(gas.state,remotePatch);
 const configPath=path.join(directory,'config.json'),listenPort=await freePort();
 let proc=null,logs='';
 const url='http://127.0.0.1:'+listenPort;
 const body={mode:'synthetic-local',generation,key,viewToken,endpoint:gas.url,directory,listenPort,bootstrap:snapshot,transportScope,...configPatch};
 const http=(payload)=>localFetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}).then(r=>r.json());
 const api=(action,extra={})=>http({action,token:viewToken,...(action==='transport_mode'?{}:{generation}),...extra});
 function launch({bootstrap=true,initialize=bootstrap,release=false}={}){
  const config={...body};if(!bootstrap)delete config.bootstrap;
  fs.writeFileSync(configPath,JSON.stringify(config),{mode:0o600});
  logs='';
  proc=spawn(process.execPath,[serverFile,configPath,...(initialize?['--initialize']:release?['--release']:[])],{
    env:{PATH:process.env.PATH,HOME:directory,WHITEBOARD_UNIFIED_TEST:'1',...envPatch},stdio:['ignore','pipe','pipe'],
  });
  proc.stdout.on('data',b=>logs+=b);proc.stderr.on('data',b=>logs+=b);
  return proc;
 }
 async function ready(){
  await eventually(async()=>{
   if(proc.exitCode!==null)assert.fail('adapter exited: '+logs);
   const r=await api('read_view');return r.ok;
  },'adapter startup '+logs);
 }
 async function stop(){
  if(proc&&proc.exitCode===null&&proc.signalCode===null){
   const exit=once(proc,'exit');proc.kill('SIGTERM');
   const killed=await Promise.race([exit.then(()=>true),sleep(3000).then(()=>false)]);
   if(!killed){proc.kill('SIGKILL');await exit;}
  }
  proc=null;
 }
 const f={directory,gas,url,api,http,launch,ready,stop,
  readDisk:()=>JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8')).data,
  logs:()=>logs};
 t.after(async()=>{await stop();await gas.close();fs.rmSync(directory,{recursive:true,force:true});});
 return f;
}

export {fixture,eventually,generation,token,board,transportScope};
