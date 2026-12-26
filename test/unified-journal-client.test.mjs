import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import {createUnifiedJournalClient} from '../unified-journal-client.mjs';
const generation='a'.repeat(64),token='v'.repeat(40),digest='b'.repeat(64);
const id=n=>n.toString(16).padStart(64,'0'),board=text=>({schema:1,objects:[{text}]}),record=(n,version=1)=>({id:id(n),contentId:id(n+100),order:n,version,board:board('figure'+n)});
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const receipt=op=>({opId:op.opId,id:op.id,seq:op.expectedSeq+1,fingerprint:hash(stable(op)),evictedId:op.evictId??null});
function fixture(){
 const held=new Set(),locks={request:async(key,opts,fn)=>{assert.equal(opts.mode,'exclusive');assert.ok(opts.signal instanceof AbortSignal);if(held.has(key))throw Error('operation in progress');held.add(key);try{return await fn({name:key});}finally{held.delete(key);}}};
 const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 let rows=[record(1),record(2)],seq=0,headDigest=digest,displayCursor=10,requests=[],off=false,deny=null,gasOff=false,gasRevision=0,gasPending=null,settled=null,display=null,rawResponse=null;
 const snapshot=()=>({ok:true,unified:true,generation,seq,digest:headDigest,records:rows,latestId:rows.at(-1)?.id??null,id:rows.at(-1)?.id??null,contentId:rows.at(-1)?.contentId??null,board:rows.at(-1)?.board??null,displayCursor,...(display?{display}:{})});
 const gasState=()=>{const s={generation,seq,records:rows,tombstones:[],receipts:settled?[settled.receipt]:[]};return {ok:true,generation,authority:'distributor',mode:'unified',revision:gasRevision,pendingCount:gasPending?1:0,confirmed:{state:s,digest:hash(s)},latestId:rows.at(-1)?.id??null,preview:{records:[record(99)],latestId:id(99)}}};
 const options={mode:'unified',generation,distributionUrl:'https://dist.example.invalid',gasUrl:'https://gas.example.invalid',token,storage,storageKey:'device-a',crypto:webcrypto,locks,fetch:async(url,opts)=>{
  const body=JSON.parse(opts.body);requests.push({url,body});assert.equal(body.token,token);assert.equal(body.generation,generation);assert.ok(!('key'in body));assert.equal(opts.credentials,'omit');
  if(rawResponse){const r=typeof rawResponse==='function'?rawResponse(body,url):rawResponse;if(r){rawResponse=null;return r;}}
  const respond=(data,status=200)=>new Response(JSON.stringify(data),{status});
  if(url.includes('gas.')){
   if(gasOff)throw Error('offline');
   if(body.action==='journal_pending_read')return respond(gasState());
   if(body.action==='journal_pending_accept'){gasPending=body.op;gasRevision++;return respond({ok:true,generation,pending:true});}
  }
  if(off)throw Error('offline');
  if(body.action==='journal_read_view')return respond(snapshot());
  if(body.action==='history_get'){const entry=rows.find(r=>r.id===body.id);return respond(entry?{ok:true,generation,seq,digest:headDigest,entry}:{ok:false,error:'not found'});}
  if(body.action==='show_history'){display={action:'show_history',generation,id:body.id,cursor:++displayCursor};return respond({ok:true,...display});}
  if(body.action==='journal_apply'){
   if(deny)return respond({ok:false,error:deny},409);
   if(settled?.receipt.opId===body.op.opId)return respond(settled);
   const op=body.op;seq++;
   if(op.type==='edit')rows=rows.map(r=>r.id===op.id?{...r,board:op.board,version:r.version+1}:r);
   if(op.type==='delete')rows=rows.filter(r=>r.id!==op.id);
   headDigest=id(200+seq);settled={ok:true,generation,seq,digest:headDigest,committedDigest:headDigest,receipt:receipt(op)};
   return respond(settled);
  }
  throw Error('unexpected action');
 }};
 return {options,storage,map,requests,client:()=>createUnifiedJournalClient(options),offline:v=>off=v,gasOffline:v=>gasOff=v,deny:v=>deny=v,rows:v=>rows=v,gasHead:()=>headDigest=gasState().confirmed.digest,raw:r=>rawResponse=r,gasPending:()=>gasPending,snapshot,gasState,advance:(nextSeq,nextDigest,receiptRow)=>{seq=nextSeq;headDigest=nextDigest;settled=receiptRow;}};
}
test('explicit stage configuration, scoped token, ordered tail and shared display only',async()=>{
 const f=fixture(),c=f.client();
 assert.throws(()=>createUnifiedJournalClient({...f.options,mode:'legacy'}));
 assert.throws(()=>createUnifiedJournalClient({...f.options,distributionUrl:'http://example.invalid'}));
 assert.throws(()=>createUnifiedJournalClient({...f.options,gasUrl:'https://gas.example.invalid/?key=secret'}));
 assert.match(c.eventsUrl(),/\/events\?t=v+/);
 assert.equal((await c.read()).head.latestId,id(2));
 assert.equal((await c.show(id(1))).selectedId,id(1));
 assert.equal((await c.read()).selectedId,id(1));
 assert.equal(c.status().head.latestId,id(2));
 assert.equal((await c.history(id(1))).id,id(1));
 await c.onEvent({action:'show_history',generation,id:id(2),cursor:12});
 assert.equal(c.status().selectedId,id(2));
 await c.onEvent({action:'show_history',generation,id:id(1),cursor:11});
 assert.equal(c.status().selectedId,id(2));
 assert.equal(f.map.size,0);
});
test('durable exact operation, commit receipt, same stable board and no extra publish',async()=>{
 const f=fixture(),c=f.client();await c.read();
 assert.throws(()=>c.prepare('edit',{id:id(2),expectedVersion:2,board:board('new')}));
 const op=c.prepare('edit',{id:id(2),expectedVersion:1,board:board('new')});
 const result=await c.submit(op);assert.equal(result.status,'committed');assert.equal(result.receipt.id,id(2));
 assert.equal((await f.client().retry()).receipt.opId,op.opId);
 assert.match([...f.map.values()][0],/committed/);assert.ok(![...f.map.values()][0].includes(token));
 await assert.rejects(c.acknowledge('wrong'));
 await c.acknowledge(op.opId);assert.equal(c.status().pending,null);
 const next=await c.read();assert.equal(next.head.records.length,2);assert.equal(next.head.latestId,id(2));assert.equal(next.head.board.objects[0].text,'new');
});
test('offline exact fallback request persists across reload and retry waits for recovery',async()=>{
 const f=fixture(),c=f.client();f.gasHead();await c.read();const op=c.prepare('delete',{id:id(2),expectedVersion:1});
 f.offline(true);const queued=await c.submit(op);assert.equal(queued.status,'pending');assert.deepEqual(f.gasPending(),op);assert.equal(c.status().head.latestId,id(2));
 const restored=f.client();assert.deepEqual(restored.status().pending.op,op);assert.equal((await restored.read()).head.latestId,id(2));assert.equal(restored.status().head.records.length,2);
 f.offline(false);f.deny('pending recovery');assert.equal((await restored.retry()).status,'pending');f.deny(null);
 const done=await restored.retry();assert.equal(done.status,'committed');assert.deepEqual(done.op,op);await restored.acknowledge(op.opId);assert.equal((await restored.read()).head.latestId,id(1));
});
test('offline storage survives unavailable GAS and no mutation follows explicit CAS rejection',async()=>{
 const f=fixture(),c=f.client();await c.read();const op=c.prepare('edit',{id:id(1),expectedVersion:1,board:board('changed')});
 f.offline(true);f.gasOffline(true);assert.equal((await c.submit(op)).status,'local');
 f.offline(false);f.deny('snapshot conflict');const r=await f.client().retry();assert.equal(r.status,'conflict');assert.equal(r.reason,'snapshot conflict');assert.equal(f.gasPending(),null);
 assert.deepEqual(r.op,op);assert.equal((await c.retry()).status,'conflict');
});
test('oldest eviction explicit and insert capacity, invalid response cannot mark committed',async()=>{
 const f=fixture();f.rows(Array.from({length:20},(_,i)=>record(i+1)));const c=f.client();await c.read();
 assert.throws(()=>c.prepare('publish',{board:board('new')}));assert.throws(()=>c.prepare('insert',{board:board('new')}));
 const op=c.prepare('publish',{board:board('new'),evictId:id(1)});assert.equal(op.evictId,id(1));
 f.raw(new Response(JSON.stringify({ok:true,generation,seq:1,digest,committedDigest:digest,receipt:{...receipt(op),fingerprint:digest}})));
 await assert.rejects(c.submit(op),/invalid commit receipt/);assert.equal(c.status().pending.status,'local');
});
test('reject stale/mismatching canonical snapshots and never display speculative projection',async()=>{
 const f=fixture(),c=f.client();await c.read();
 f.raw(new Response(JSON.stringify({ok:true,unified:true,generation,seq:0,digest:id(99),records:[record(1)],latestId:id(1),id:id(1),contentId:id(101),board:board('x'),displayCursor:10})));
 await assert.rejects(c.read(),/digest mismatch/);
 f.offline(true);assert.equal((await c.read().catch(e=>e.message)),'stage digest mismatch');
});
test('storage write failure prevents every network mutation; missing storage and operation rejected',async()=>{
 const f=fixture(),c=f.client();await c.read();
 assert.throws(()=>c.prepare('edit',{id:id(99),expectedVersion:1,board:board('x')}));
 const op=c.prepare('delete',{id:id(1),expectedVersion:1});
 f.storage.setItem=()=>{throw Error('quota');};
 const count=f.requests.length;await assert.rejects(c.submit(op),/quota/);assert.equal(f.requests.length,count);
 assert.equal(await c.retry(),null);
 assert.throws(()=>createUnifiedJournalClient({...f.options,storage:null}));
});
test('HTTP authorization rejection never sends a fallback operation; explicit retry uses original op',async()=>{
 const f=fixture(),c=f.client();await c.read();const op=c.prepare('edit',{id:id(1),expectedVersion:1,board:board('new')});
 f.raw(new Response('forbidden',{status:403}));
 const denied=await c.submit(op);assert.equal(denied.status,'conflict');assert.equal(f.gasPending(),null);
 const recovered=await c.retry();assert.equal(recovered.status,'committed');assert.deepEqual(recovered.op,op);
});
test('unavailable insert remains local and is not placed into unsupported GAS FIFO',async()=>{
 const f=fixture(),c=f.client();await c.read();const op=c.prepare('insert',{board:board('insert')});
 f.offline(true);assert.equal((await c.submit(op)).status,'local');assert.equal(f.gasPending(),null);
 assert.ok(f.requests.every(x=>!x.url.includes('gas.')));
});
test('confirmed GAS history serves offline reads; absent record and failed remote display do not mutate',async()=>{
 const f=fixture(),c=f.client();f.gasHead();await c.read();f.offline(true);
 assert.equal((await c.history(id(1))).id,id(1));await assert.rejects(c.history(id(99)),/not found/);
 await assert.rejects(c.history('bad'),/invalid board id/);await assert.rejects(c.show(id(1)),/unavailable/);
 await assert.rejects(c.show(id(99)),/not found/);
});
const response=(data,status=200)=>new Response(JSON.stringify(data),{status});
test('Web Locks guard each durable scope across tabs, including receipt clearing',async()=>{
 const f=fixture(),a=f.client(),b=f.client();await a.read();await b.read();
 const op=a.prepare('delete',{id:id(2),expectedVersion:1}),other=b.prepare('delete',{id:id(1),expectedVersion:1});
 const inProgress=a.submit(op);
 await assert.rejects(b.submit(other),/operation in progress/);
 await assert.rejects(b.retry(),/operation in progress/);
 await assert.rejects(b.acknowledge(op.opId),/operation in progress/);
 assert.equal((await inProgress).status,'committed');
 await assert.rejects(b.submit(other),/operation not ready/);
 f.storage.removeItem=()=>{};await assert.rejects(b.acknowledge(op.opId),/local receipt not cleared/);
 assert.equal(b.status().pending.op.opId,op.opId);
 assert.throws(()=>createUnifiedJournalClient({...f.options,locks:null}));
 const defaultLocks=()=>createUnifiedJournalClient({...f.options,locks:undefined});
 if(typeof globalThis.navigator?.locks?.request==='function')assert.doesNotThrow(defaultLocks);else assert.throws(defaultLocks);
});
test('staging endpoints, input readiness, invalid local records and storage readback are fail closed',async()=>{
 const f=fixture(),c=f.client();
 assert.throws(()=>createUnifiedJournalClient({...f.options,gasUrl:f.options.distributionUrl}));
 assert.doesNotThrow(()=>createUnifiedJournalClient({...f.options,synthetic:true,distributionUrl:'http://127.0.0.1:8080'}));
 assert.throws(()=>c.prepare('publish',{board:board('x')}));
 await c.read();assert.throws(()=>c.prepare('edit',{id:id(1),expectedVersion:1,board:null}),/invalid operation/);
 assert.throws(()=>c.prepare('invalid'));
 const op=c.prepare('publish',{board:board('x')});f.storage.setItem=()=>{};await assert.rejects(c.submit(op),/local operation not durable/);
 f.map.set('wb-unified:'+generation+':device-a',JSON.stringify({op,status:'bogus'}));
 assert.throws(()=>c.status(),/invalid local pending operation/);
});
test('empty history, equal-order tie and selected deletion; SSE fetches newly referenced ID',async()=>{
 const f=fixture(),c=f.client();f.rows([]);assert.equal((await c.read()).head.latestId,null);
 f.rows([{...record(2),order:1},record(1)]);
 await c.onEvent({action:'show_history',generation,id:id(2),cursor:11});
 assert.equal(c.status().selectedId,id(2));
 f.rows([record(1)]);await c.onEvent({action:'journal_committed',generation});assert.equal(c.status().selectedId,id(1));
 f.raw(response({ok:true,generation,action:'bad'}));await assert.rejects(c.show(id(1+1)),/not found/);
});
test('invalid canonical read and history response do not replace confirmed head',async()=>{
 const f=fixture(),c=f.client();await c.read();
 f.raw(response({...f.snapshot(),unified:false}));await assert.rejects(c.read(),/invalid distributor snapshot/);
 f.raw(response({...f.snapshot(),latestId:id(1)}));await assert.rejects(c.read(),/invalid stage snapshot/);
 f.raw(response({...f.snapshot(),board:null}));await assert.rejects(c.read(),/invalid latest board/);
 f.advance(2,id(202));await c.read();
 f.advance(1,id(201));await assert.rejects(c.read(),/stage sequence rollback/);
 f.raw(response({ok:true,generation,entry:record(2),seq:1,digest}));await assert.rejects(c.history(id(1)),/invalid history response/);
 await assert.rejects(c.history(id(99)),/not found/);
});
test('stale GAS projection is never used to read historical board after newer durable head',async()=>{
 const f=fixture(),c=f.client();f.advance(1,id(201));await c.read();
 f.advance(0,digest);f.offline(true);
 assert.equal((await c.read()).head.seq,1);
 await assert.rejects(c.history(id(1)),/GAS projection behind confirmed head/);
 f.raw((b)=>b.action==='journal_pending_read'?response({...f.gasState(),mode:'production'}):undefined);
 await assert.rejects(c.read(),/invalid GAS projection/);
 f.raw((b)=>b.action==='journal_pending_read'?response({...f.gasState(),confirmed:{...f.gasState().confirmed,digest}}):undefined);
 await assert.rejects(c.read(),/invalid GAS projection digest/);
});
test('empty GAS confirmed projection and invalid distributor acknowledgement are rejected appropriately',async()=>{
 const f=fixture(),c=f.client();f.rows([]);f.offline(true);assert.equal((await c.read()).head.latestId,null);
 const op=c.prepare('publish',{board:board('x')});
 f.offline(false);f.raw(response({ok:true,generation,seq:1,digest,committedDigest:'bad',receipt:receipt(op)}));
 await assert.rejects(c.submit(op),/invalid committed digest/);
 f.raw(response({ok:true,generation,seq:0,digest,committedDigest:digest,receipt:receipt(op)}));
 await assert.rejects(c.retry(),/invalid distributor receipt envelope/);
 f.deny('writer stopped');assert.equal((await c.retry()).status,'local');
});
test('fallback transport status and rejected operation paths preserve original draft',async()=>{
 for(const bad of [new Response('not JSON',{status:503}),response({ok:false,error:'down'},503),response({ok:true},503)]){
  const f=fixture(),c=f.client();f.gasHead();await c.read();const op=c.prepare('delete',{id:id(2),expectedVersion:1});
  f.raw(bad);assert.equal((await c.submit(op)).status,'pending');assert.deepEqual(f.gasPending(),op);
 }
 const f=fixture(),c=f.client();await c.read();const op=c.prepare('delete',{id:id(2),expectedVersion:1});
 f.raw(response({ok:false}));assert.equal((await c.submit(op)).reason,'stage request rejected');
});
test('fallback revision conflict retries, malformed accept is not accepted, and authenticated rejection remains draft',async()=>{
 const f=fixture(),c=f.client();f.gasHead();await c.read();const op=c.prepare('delete',{id:id(2),expectedVersion:1});f.offline(true);
 const onAccept=data=>f.raw(b=>b.action==='journal_pending_accept'?response(data):undefined);
 onAccept({ok:false,error:'fallback queue conflict'});assert.equal((await c.submit(op)).status,'local');
 onAccept({ok:true,generation});await assert.rejects(c.retry(),/invalid fallback acknowledgement/);
 onAccept({ok:false,error:'unified forbidden'});assert.equal((await c.retry()).status,'conflict');
 onAccept({ok:true,generation,pending:false,receipt:receipt(op),digest:id(201)});assert.equal((await c.retry()).status,'committed');
});
test('GAS ahead with a different receipt cannot poison shared FIFO with stale operation',async()=>{
 const f=fixture(),c=f.client();f.gasHead();await c.read();const op=c.prepare('delete',{id:id(2),expectedVersion:1});f.offline(true);
 f.advance(1,id(202),{receipt:{...receipt(op),opId:'00000000-0000-4000-8000-000000000003'}});
 assert.equal((await c.submit(op)).reason,'snapshot conflict');assert.equal(f.gasPending(),null);
});
test('publish receipt uses explicit eviction field; bad shared display response does not select record',async()=>{
 const f=fixture(),c=f.client();await c.read();
 f.raw(response({ok:true,generation,action:'bad'}));await assert.rejects(c.show(id(1)),/invalid display acknowledgement/);
 const op=c.prepare('publish',{board:board('x')});assert.equal(op.evictId,null);
 assert.equal((await c.submit(op)).status,'committed');
});

test('stage GAS timeout is independently bounded and does not lengthen distributor deadline',async()=>{
 const f=fixture();
 for(const value of [4999,90001,90000.5,'90000',null])assert.throws(()=>createUnifiedJournalClient({...f.options,gasTimeoutMs:value}));
 const calls=[],original=AbortSignal.timeout;
 AbortSignal.timeout=ms=>{calls.push(ms);return original(ms);};
 try{
  f.gasHead();const c=createUnifiedJournalClient({...f.options,timeoutMs:5000,gasTimeoutMs:90000});await c.read();
  assert.deepEqual(calls,[5000]);f.offline(true);await c.read();
  assert.deepEqual(calls,[5000,5000,90000]);
 }finally{AbortSignal.timeout=original;}
});
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const holdUntilAbort=(signal,onAbort)=>new Promise((resolve,reject)=>{
 signal.addEventListener('abort',()=>{onAbort();reject(Error('aborted'));},{once:true});
});
test('durable local draft is reported immediately; recovered distributor interrupts slow GAS read',async()=>{
 const f=fixture(),notifications=[],sent=[];let aborted=false;
 const original=f.options.fetch;
 const c=createUnifiedJournalClient({...f.options,timeoutMs:5,gasTimeoutMs:90000,onPending:d=>notifications.push(d),fetch:async(url,opts)=>{
  const b=JSON.parse(opts.body);if(b.action==='journal_apply')sent.push(b.op);
  if(b.action==='journal_pending_read'){f.offline(false);return holdUntilAbort(opts.signal,()=>aborted=true);}
  return original(url,opts);
 }});
 await c.read();const op=c.prepare('edit',{id:id(2),expectedVersion:1,board:board('recovered')});
 f.offline(true);const inFlight=c.submit(op);await delay(0);
 assert.equal(c.status().pending.status,'local');assert.deepEqual(notifications[0].op,op);
 const result=await inFlight;assert.equal(result.status,'committed');assert.equal(aborted,true);
 assert.ok(sent.length>=2&&sent.every(x=>JSON.stringify(x)===JSON.stringify(op)));
 assert.equal(f.gasPending(),null);await c.acknowledge(op.opId);assert.equal(notifications.at(-1),null);
});
test('recovery interrupts an ambiguous GAS accept without inventing a second operation ID',async()=>{
 const f=fixture(),sent=[],accepted=[];let aborted=false;
 const original=f.options.fetch,c=createUnifiedJournalClient({...f.options,timeoutMs:5,gasTimeoutMs:90000,fetch:async(url,opts)=>{
  const b=JSON.parse(opts.body);
  if(b.action==='journal_apply')sent.push(b.op);
  if(b.action==='journal_pending_accept'){
   accepted.push(b.op);await original(url,opts); // GAS may have accepted even though reply is lost
   f.offline(false);return holdUntilAbort(opts.signal,()=>aborted=true);
  }
  return original(url,opts);
 }});
 f.gasHead();await c.read();const op=c.prepare('delete',{id:id(2),expectedVersion:1});f.offline(true);
 const result=await c.submit(op);assert.equal(result.status,'committed');assert.equal(aborted,true);
 assert.deepEqual(accepted,[op]);assert.ok(sent.length>=2&&sent.every(x=>JSON.stringify(x)===JSON.stringify(op)));
 assert.deepEqual(f.gasPending(),op);assert.equal((await c.retry()).receipt.opId,op.opId);
});
test('slow GAS can still finish while distributor remains down or is temporarily replaying pending work',async()=>{
 for(const recovering of [false,true]){
  const f=fixture(),notifications=[],sent=[];const original=f.options.fetch;
  const c=createUnifiedJournalClient({...f.options,timeoutMs:5,gasTimeoutMs:90000,onPending:d=>notifications.push(d),fetch:async(url,opts)=>{
   const b=JSON.parse(opts.body);if(b.action==='journal_apply')sent.push(b.op);
   if(b.action==='journal_pending_read'){if(recovering){f.offline(false);f.deny('pending recovery');}await delay(30);}
   return original(url,opts);
  }});
  f.gasHead();await c.read();const op=c.prepare('edit',{id:id(2),expectedVersion:1,board:board('offline')});f.offline(true);
  const r=await c.submit(op);assert.equal(r.status,'pending');assert.deepEqual(f.gasPending(),op);
  assert.ok(sent.length>=2&&sent.every(x=>JSON.stringify(x)===JSON.stringify(op)));
  assert.deepEqual(notifications.map(x=>x.status),['local','pending']);
 }
});
test('explicit conflict from recovered distributor preserves the draft and stops GAS fallback',async()=>{
 const f=fixture();let aborted=false;const original=f.options.fetch;
 const c=createUnifiedJournalClient({...f.options,timeoutMs:5,gasTimeoutMs:90000,fetch:async(url,opts)=>{
  const b=JSON.parse(opts.body);if(b.action==='journal_pending_read'){f.offline(false);f.deny('snapshot conflict');return holdUntilAbort(opts.signal,()=>aborted=true);}
  return original(url,opts);
 }});
 await c.read();const op=c.prepare('delete',{id:id(2),expectedVersion:1});f.offline(true);
 const r=await c.submit(op);assert.equal(r.status,'conflict');assert.equal(r.reason,'snapshot conflict');assert.deepEqual(r.op,op);
 assert.equal(f.gasPending(),null);assert.equal(aborted,true);
});
test('slow GAS read and history fetch are interruptible by the recovered distributor',async()=>{
 for(const kind of ['read','history']){
  const f=fixture();let aborted=false;const original=f.options.fetch;
  const c=createUnifiedJournalClient({...f.options,timeoutMs:5,gasTimeoutMs:90000,fetch:async(url,opts)=>{
   const b=JSON.parse(opts.body);if(b.action==='journal_pending_read'){f.offline(false);return holdUntilAbort(opts.signal,()=>aborted=true);}
   return original(url,opts);
  }});
  await c.read();f.offline(true);
  const r=kind==='read'?await c.read():await c.history(id(1));assert.equal(aborted,true);
  assert.equal(kind==='read'?r.head.source:r.id,kind==='read'?'distribution':id(1));
 }
});
test('notification callback failure cannot erase an already persisted draft',async()=>{
 const f=fixture(),c=createUnifiedJournalClient({...f.options,onPending:()=>{throw Error('view removed');}});
 await c.read();const op=c.prepare('delete',{id:id(2),expectedVersion:1});
 assert.equal((await c.submit(op)).status,'committed');await c.acknowledge(op.opId);assert.equal(c.status().pending,null);
 assert.throws(()=>createUnifiedJournalClient({...f.options,onPending:null}));
});

test('late GAS response after recovery cannot replace confirmed distributor state',async()=>{
 const f=fixture();let done=false;const original=f.options.fetch;
 const c=createUnifiedJournalClient({...f.options,timeoutMs:5,fetch:async(url,opts)=>{
  if(JSON.parse(opts.body).action==='journal_pending_read'){f.offline(false);await delay(30);done=true;}
  return original(url,opts);
 }});
 await c.read();f.offline(true);assert.equal((await c.read()).head.source,'distribution');
 await delay(45);assert.equal(done,true);assert.equal(c.status().head.source,'distribution');
});
test('invalid recovered distributor snapshot rejects and cancels outstanding GAS',async()=>{
 const f=fixture();let aborted=false;const original=f.options.fetch;
 const c=createUnifiedJournalClient({...f.options,timeoutMs:5,fetch:async(url,opts)=>{
  if(JSON.parse(opts.body).action==='journal_pending_read'){f.offline(false);f.raw(new Response(JSON.stringify({ok:true,generation,unified:false})));return holdUntilAbort(opts.signal,()=>aborted=true);}
  return original(url,opts);
 }});
 await c.read();f.offline(true);await assert.rejects(c.read(),/invalid distributor snapshot/);assert.equal(aborted,true);
});

test('caller can cancel background GAS read or history without sending a write',async()=>{
 for(const kind of ['read','history','event']){
  const f=fixture();let started,aborted=false;const waiting=new Promise(r=>started=r),original=f.options.fetch;
  const c=createUnifiedJournalClient({...f.options,timeoutMs:5,fetch:async(url,opts)=>{
   if(JSON.parse(opts.body).action==='journal_pending_read'){started();return holdUntilAbort(opts.signal,()=>aborted=true);}
   return original(url,opts);
  }});
  await c.read();f.offline(true);const stop=new AbortController();
  const r=kind==='read'?c.read(stop.signal):kind==='history'?c.history(id(1),stop.signal):c.onEvent({action:'journal_committed',generation},stop.signal);
  await waiting;stop.abort();await assert.rejects(r,/stage transport unavailable/);assert.equal(aborted,true);assert.equal(f.gasPending(),null);
 }
});
