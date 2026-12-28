import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomUUID,generateKeyPairSync,sign} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
// Exact merged dotfiles #76, aa14ad40b233ee563fddbf4d1532555677e4e2ca.
const dotDirectory=process.env.WHITEBOARD_WITNESS_DOTFILES_CHECKOUT;
assert.ok(dotDirectory&&path.isAbsolute(dotDirectory),'absolute witness distributor checkout required');
const v2=process.env.WHITEBOARD_SCHEMA_V2_CIT==='1';
const v2Pins=v2?JSON.parse(fs.readFileSync(new URL('./schema-v2-source-pins.json',import.meta.url))):null;
const pins={".bin/whiteboard-server.mjs": "8b846824a485beade80d4d117ccb945eb4d3f1b092156832b5760e9f4f9b3fa4", ".bin/whiteboard-unified-server.mjs": "c5bb42a5533bbdade304c5f7a5212e0b7b6245e2468c883198d43c60b8ff93db", ".bin/whiteboard-transport-contract.mjs": "78bb8caa05acd560c700e367c76e38b1e12e0ec0803dc765ec3cb2b4346e2f1a", "prototype/whiteboard/unified-journal.mjs": "cfc799fb7cf13250103a98be8e745ee9e1f11abc87abeb02da8448ab34de14af", "prototype/whiteboard/chunked-bootstrap.mjs": "995a2c7bc5caa2062757961c0b4297d0181da7587d98e1890f344ca84446f1e1", "prototype/whiteboard/durable-writer.mjs": "232b00bca4ce2dad6574814b5457f078c49439edf74611f0478f32040c9aa1c4", "prototype/whiteboard/cutover-rehearsal-admission.mjs": "87d18c119021693faf71b867302b8647e50383b99e9cdf8a0293005ec9105b73", "prototype/whiteboard/production-witness.mjs": "c7a462de08699cb693a5966ea5f5c3d73292d553981444772ad2930899cbbdce", "prototype/whiteboard/witnessed-writer.mjs": "a219e8677ce41c9c20e27bf031814e054216062e1ba80d14a6b460a3f08dfb79", "prototype/whiteboard/durable-witness-authority.mjs": "32c427afe51b5d69c6afe57cd24a09f2493e23bb9b2658d2df1d92540c9036e5"};
for(const [name,digest] of Object.entries(v2?v2Pins.distributor:pins))assert.equal(createHash('sha256').update(fs.readFileSync(path.join(dotDirectory,name))).digest('hex'),digest,'unexpected witness distributor source; refuse to execute');
const {createJournalModel,latestId}=await import(path.join(dotDirectory,'prototype/whiteboard/unified-journal.mjs'));
const {cutoverDirectoryDigest}=await import(path.join(dotDirectory,'prototype/whiteboard/cutover-rehearsal-admission.mjs'));
const {createWitnessClient,witnessKeyId}=await import(path.join(dotDirectory,'prototype/whiteboard/production-witness.mjs'));
const {openSyntheticWitnessAuthority}=await import(path.join(dotDirectory,'prototype/whiteboard/durable-witness-authority.mjs'));

const normalize=v2?(await import(path.join(dotDirectory,'prototype/whiteboard/normalize-board.mjs'))).normalize:(()=>{
const source=fs.readFileSync(path.join(dotDirectory,'.bin/whiteboard-server.mjs'),'utf8');
const start=source.indexOf('function validate(s)'),end=source.indexOf('\nconst clients',start);
assert.ok(start>=0&&end>start);
return b=>JSON.parse(JSON.stringify(vm.runInNewContext(source.slice(start,end)+'\nvalidate')(b)));
})();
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

const token=viewToken,stage='synthetic-stage',folderId='synthetic-unified-folder',pointer='UNIFIED_JOURNAL_POINTER',claimKey='UNIFIED_JOURNAL_CLAIM',uploadKey='UNIFIED_JOURNAL_BOOTSTRAP',cutoverState='UNIFIED_CUTOVER_STATE',cutoverProof='UNIFIED_CUTOVER_PROOF',productionChallenge='UNIFIED_PRODUCTION_CHALLENGE';
const ownerId='00000000-0000-4000-8000-000000000001';
const hash=b=>createHash('sha256').update(JSON.stringify(b)).digest('hex');
// Local manual cross-CIT: execute only the reviewed GAS adapter sources
// from a caller-specified checkout, with synthetic services and loopback HTTP.
// Exact merged whiteboard-gas #42, 70f901aa673e328b0b76e8f2e12421263bb2a22c.
const gasDirectory=process.env.WHITEBOARD_WITNESS_GAS_CHECKOUT;
assert.ok(gasDirectory&&path.isAbsolute(gasDirectory),'absolute witness GAS checkout required');
const expectedSources={'Code.js':'0090213a023a99e8051d4cd1c1b0c448ae50ba2040d57ec8ebf7cc75a85cffc0','UnifiedJournal.js':'4b24d476fc6e3492fc79e4d2bb7c41f2a2c83b60d54cf3a4fdf738f5a75aedb1','UnifiedAdapter.js':'b9a390be01aaaa2afeeff4ef0591821b36958cf0a17ac9d7ffa59ad2dc7583d7','JwtLibrary.js':'80ec32b73496d51270251f8d108d970b985200747d77a055218b76a19f75d71b'};
const sources=Object.entries(v2?v2Pins.gas:expectedSources).map(([name,digest])=>{
 const bytes=fs.readFileSync(path.join(gasDirectory,name));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),digest,'unexpected GAS source; refuse to execute');
 return {name,source:bytes.toString('utf8')};
});
function gasFixture(options={}){
 const values={SYNTHETIC_DEMO_ENABLED:'true',BOARD_JSON_FILE_ID:'seed',VIEW_TOKEN:token,BOARD_WRITE_KEY:'old-write-key'.repeat(3),MAGIC_TOKEN:'old-magic-key'.repeat(3),
  UNIFIED_JOURNAL_ENABLED:'true',UNIFIED_JOURNAL_ENV:'staging',UNIFIED_JOURNAL_STAGING_SCRIPT_ID:stage,UNIFIED_JOURNAL_GENERATION:generation,
  UNIFIED_JOURNAL_KEY:key,UNIFIED_JOURNAL_FOLDER_ID:folderId,...options.values};
 const calls={allocated:0,sets:0,claimSets:0,released:0,folderReads:0},files=new Map(),fault={...options.fault};
 const owner={getEmail:()=> 'owner@example.invalid'},resource=(extra={})=>({getOwner:()=>owner,getViewers:()=>[],getEditors:()=>[],getSharingAccess:()=> 'PRIVATE',isTrashed:()=>false,...extra});
 const props={getProperty:k=>values[k],setProperty:(k,v)=>{assert.ok([pointer,claimKey,uploadKey,cutoverState,productionChallenge,'UNIFIED_PROJECTION_WITNESS_BINDING','UNIFIED_PROJECTION_WITNESS_CHALLENGE'].includes(k));const mode=k===pointer?fault.set:fault.claimSet;if(k===pointer)calls.sets++;else calls.claimSets++;if(mode==='before')throw Error('set failed');values[k]=v;if(mode==='after')throw Error('ambiguous');},setProperties:o=>Object.assign(values,o)};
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
 const gas=gasFixture(),state={hold:false,loseResponse:false,loseReleaseResponse:false,loseBootstrap:null,waiters:[],requests:[]};
 const remote=createServer(async(req,res)=>{
  let raw='';for await(const buf of req)raw+=buf;
  const body=JSON.parse(raw);state.requests.push(body);
  if(body.action==='journal_projection_challenge'&&state.projectionUnavailable)return res.writeHead(503).end('{}');
  if(body.action==='journal_project'&&state.hold)await new Promise(resolve=>state.waiters.push(resolve));
  const result=gas.context.doPost({postData:{contents:raw}});
  if(body.action==='journal_project'&&state.loseResponse){state.loseResponse=false;return res.destroy();}
  if(body.action==='journal_release'&&state.loseReleaseResponse){state.loseReleaseResponse=false;return res.destroy();}
  if(body.action===state.loseBootstrap){state.loseBootstrap=null;return res.destroy();}
  if(!res.destroyed)res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(result));
 });
 const port=await listen(remote);
 return {state,gas,url:'http://127.0.0.1:'+port,
  release(){state.hold=false;for(const resolve of state.waiters.splice(0))resolve();},
  async close(){this.release();remote.closeAllConnections();await new Promise(resolve=>remote.close(resolve));}
 };
}
async function fixture(t,{primed=false,configPatch={},envPatch={},remotePatch={},directoryPrefix='whiteboard-unified-',configFactory}={}){
 const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),directoryPrefix));
 const gas=await mockGas();if(primed)gas.state.confirmed=structuredClone(genesis);Object.assign(gas.state,remotePatch);
 const configPath=path.join(directory,'config.json'),listenPort=await freePort();
 let proc=null,logs='';
 const url='http://127.0.0.1:'+listenPort;
 const body={mode:'synthetic-local',generation,key,viewToken,endpoint:gas.url,directory,listenPort,bootstrap:snapshot,...configPatch,...configFactory?.(directory)};
 const http=(payload)=>localFetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}).then(r=>r.json());
 const api=(action,extra={})=>http({action,token:viewToken,...(['synthetic-witnessed','synthetic-witnessed-projection'].includes(body.mode)?{generation}:{}),...extra});
 function launch({bootstrap=true,initialize=bootstrap,release=false,overrides={},extraEnv={}}={}){
  const config={...body,...overrides};if(!bootstrap)delete config.bootstrap;
  fs.writeFileSync(configPath,JSON.stringify(config),{mode:0o600});
  logs='';
  proc=spawn(process.execPath,[serverFile,configPath,...(initialize?['--initialize']:release?['--release']:[])],{
    env:{PATH:process.env.PATH,HOME:directory,WHITEBOARD_UNIFIED_TEST:'1',...envPatch,...extraEnv},stdio:['ignore','pipe','pipe'],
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
 const f={directory,gas,url,api,http,launch,ready,stop,config:body,
  readDisk:()=>JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'),'utf8')).data,
  logs:()=>logs};
 t.after(async()=>{await stop();await gas.close();fs.rmSync(directory,{recursive:true,force:true});});
 return f;
}

const transportScope='c'.repeat(64);
async function witnessedBrowserFixture(t){
 const kp=generateKeyPairSync('rsa',{modulusLength:2048}),jwk=kp.publicKey.export({format:'jwk'}),kid=witnessKeyId(jwk),clientToken='synthetic-browser-witness-token-0123456789',owner=ownerId,scope=transportScope;
 let identity;
 const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'whiteboard-witness-authority-')),authorities=[];
 const f=await fixture(t,{directoryPrefix:'whiteboard-unified-witness-projection-',envPatch:{WHITEBOARD_UNIFIED_WITNESS_TEST:'1'},configFactory:dir=>({mode:'synthetic-witnessed-projection',transportScope:scope,witnessGenesis:genesis.digest,witnessIdentity:(identity={scope,generation,owner,hostDigest:id(41),writerDirectoryDigest:cutoverDirectoryDigest(generation,owner,dir),proofDigest:id(42)})})});
 async function authority(anchor,initialize){const a=await openSyntheticWitnessAuthority({mode:'synthetic-witness-authority',directory,identity,genesis:{seq:0,digest:genesis.digest},anchor,initialize,privateKey:kp.privateKey,keyId:kid,clientToken});authorities.push(a);return a;}
 const zero={seq:0,digest:genesis.digest};let a=await authority(zero,true);
 t.after(async()=>{for(const a of authorities.reverse())await a.close();fs.rmSync(directory,{recursive:true,force:true});});
 const witnessConfig=()=>({mode:'synthetic-witness',endpoint:a.endpoint,jwk,keyId:kid,clientToken});
 Object.assign(f.gas.gas.values,{UNIFIED_PROJECTION_WITNESS_TEST:'true',UNIFIED_PROJECTION_WITNESS_IDENTITY:JSON.stringify(identity),UNIFIED_PROJECTION_WITNESS_JWK:JSON.stringify(jwk),UNIFIED_PROJECTION_WITNESS_GENESIS:genesis.digest,TRANSPORT_SCOPE:scope});
 const launch=f.launch;f.launch=options=>launch({...options,overrides:{...options?.overrides,witness:witnessConfig()}});
 f.witness=()=>a.status();
 f.restartBoth=async()=>{const high=a.status().checkpoint;await f.stop();await a.close();a=await authority(high,false);f.launch({bootstrap:false});await f.ready();};
 return f;
}
export {witnessedBrowserFixture as fixture,eventually,generation,token,board,transportScope};
