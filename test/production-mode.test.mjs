import test from 'node:test';
import assert from 'node:assert/strict';
import {negotiateLegacyFixtureTransport,negotiateProductionTransport,confirmTransportAuthority,productionJournal} from '../transport-mode.mjs';
import {createUnifiedJournalClient} from '../unified-journal-client.mjs';
import {webcrypto} from 'node:crypto';

const generation='a'.repeat(64),scope='c'.repeat(64),digest='d'.repeat(64);
const authority='https://gas.example.invalid/exec';
const session={endpoint:'https://dist.example.invalid/api',viewToken:'v'.repeat(40),authority};
function fixture(mode='legacy',version=null){
 const map=new Map(),calls=[];
 let response={ok:true,mode,generation:version,scope};
 const storage={getItem:key=>map.get(key)??null,setItem:(key,value)=>map.set(key,value),removeItem:key=>map.delete(key)};
 const locks={request:async(key,opts,fn)=>fn({name:key})};
 const env={window:{BOARD_ENDPOINT:authority,navigator:{locks}},crypto:webcrypto,AbortSignal,localStorage:storage,
  fetch:async(url,opts)=>{calls.push(JSON.parse(opts.body));return new Response(JSON.stringify(response));}};
 return {env,map,calls,response:value=>response=value};
}
test('only explicit authenticated legacy contract permits old transport; malformed and unavailable responses fail closed',async()=>{
 const f=fixture(),gate=await negotiateLegacyFixtureTransport(f.env,session);
 assert.equal(gate.mode,'legacy');assert.deepEqual(f.calls,[{action:'transport_mode',token:session.viewToken},{action:'transport_mode',token:session.viewToken}]);
 for(const response of [{ok:false,error:'unknown action'},{ok:false,error:'forbidden'},{ok:true},{ok:true,mode:'legacy',scope},{ok:true,mode:'legacy',generation:'x',scope},{ok:true,mode:'frozen',generation:null,scope},{ok:true,mode:'unified',generation,scope:'broken'}]){
  f.response(response);await assert.rejects(negotiateLegacyFixtureTransport(f.env,session));
 }
 f.env.fetch=async()=>{throw Error('network');};await assert.rejects(negotiateLegacyFixtureTransport(f.env,session));
 await assert.rejects(negotiateLegacyFixtureTransport(f.env,{...session,authority:'https://other.example.invalid'}));
});
test('read-only capability retries transient lock contention but remains fail-closed',async()=>{
 const payload={ok:true,mode:'unified',generation,scope},busy={ok:false,error:'busy'};
 const f=fixture('unified',generation),calls=[];
 f.env.fetch=async url=>{calls.push(url);return new Response(JSON.stringify(calls.length===1?busy:payload));};
 assert.equal((await negotiateLegacyFixtureTransport(f.env,session)).mode,'unified');
 assert.deepEqual(calls,[authority,authority,session.endpoint]);
 calls.length=0;
 f.env.fetch=async url=>{calls.push(url);return new Response(JSON.stringify(busy));};
 await assert.rejects(negotiateLegacyFixtureTransport(f.env,session),/通信方式/);
 assert.deepEqual(calls,[authority,authority,authority]);
 calls.length=0;
 f.env.fetch=async url=>{calls.push(url);return new Response(JSON.stringify({ok:false,error:'forbidden'}));};
 await assert.rejects(negotiateLegacyFixtureTransport(f.env,session));
 assert.deepEqual(calls,[authority]);
 calls.length=0;
 const cancel=new AbortController();
 f.env.fetch=async url=>{calls.push(url);setTimeout(()=>cancel.abort(),20);return new Response(JSON.stringify(busy));};
 await assert.rejects(negotiateLegacyFixtureTransport(f.env,session,cancel.signal),/通信を中止/);
 assert.deepEqual(calls,[authority]);
});
test('explicit unified proof binds authority and generation; downgrade or generation swap is never silent',async()=>{
 const f=fixture('unified',generation),proof=await negotiateLegacyFixtureTransport(f.env,session);
 assert.equal(proof.generation,generation);assert.equal(proof.scope,scope);
 assert.throws(()=>productionJournal(f.env,session,{...proof}));
 const journal=productionJournal(f.env,session,proof);
 assert.match(journal.eventsUrl(),/g=a{64}/);
 f.response({ok:true,mode:'legacy',generation:null,scope});await assert.rejects(negotiateLegacyFixtureTransport(f.env,session));
 f.response({ok:true,mode:'unified',generation:'b'.repeat(64),scope});await assert.rejects(negotiateLegacyFixtureTransport(f.env,session));
 assert.ok([...f.map.values()].every(value=>!value.includes(session.viewToken)));
});
test('production journal requires generation in all responses and requests while stage entry stays isolated',async()=>{
 const f=fixture('unified',generation),proof=await negotiateLegacyFixtureTransport(f.env,session);
 const journal=productionJournal(f.env,session,proof);
 const row={id:'1'.repeat(64),contentId:'2'.repeat(64),order:1,version:1};
 f.response({ok:true,unified:true,generation,seq:1,digest,records:[row],latestId:row.id,id:row.id,contentId:row.contentId,board:{schema:1,demo:true,objects:[]},displayCursor:0});
 const state=await journal.read();assert.equal(state.head.latestId,row.id);
 assert.deepEqual(f.calls.at(-1),{action:'journal_read_view',generation,token:session.viewToken});
 f.response({ok:true,action:'show_history',id:row.id,cursor:1,generation:'b'.repeat(64)});
 await assert.rejects(journal.show(row.id),/generation changed/);
 assert.deepEqual(f.calls.at(-1),{action:'show_history',id:row.id,generation,token:session.viewToken});
 f.response({ok:true,action:'show_history',id:row.id,cursor:1,generation});
 assert.equal((await journal.show(row.id)).selectedId,row.id);
 assert.throws(()=>createUnifiedJournalClient({mode:'staging-isolated'}));
 assert.throws(()=>createUnifiedJournalClient({mode:'legacy'}));
});

test('both transports must agree; only proven unified GAS permits unavailable distributor fallback',async()=>{
 const f=fixture('unified',generation);
 f.env.fetch=async url=>{
  if(url===session.endpoint)throw Error('offline');
  return new Response(JSON.stringify({ok:true,mode:'unified',generation,scope}));
 };
 assert.equal((await negotiateLegacyFixtureTransport(f.env,session)).mode,'unified');
 const mismatch=fixture('legacy',null);
 mismatch.env.fetch=async url=>new Response(JSON.stringify(url===authority?{ok:true,mode:'legacy',generation:null,scope}:{ok:true,mode:'frozen',generation:null,scope}));
 await assert.rejects(negotiateLegacyFixtureTransport(mismatch.env,session));
 mismatch.env.fetch=async url=>{if(url===session.endpoint)throw Error('offline');return new Response(JSON.stringify({ok:true,mode:'legacy',generation:null,scope}));};
 await assert.rejects(negotiateLegacyFixtureTransport(mismatch.env,session));
});

test('production mode rejects invalid locations, unpersisted proof and changed session binding',async()=>{
 const f=fixture('unified',generation);
 for(const next of [{},{...session,endpoint:authority},{...session,viewToken:''},{...session,endpoint:'http://example.invalid/api'},{...session,endpoint:'https://example.invalid/api?key=x'},{...session,endpoint:'https://name:pass@example.invalid/api'}])await assert.rejects(negotiateLegacyFixtureTransport(f.env,next));
 const proof=await negotiateLegacyFixtureTransport(f.env,session);
 assert.throws(()=>productionJournal(f.env,{...session,viewToken:'new'},proof));
 f.map.clear();assert.throws(()=>productionJournal(f.env,session,proof));
 const broken=fixture('unified',generation);broken.env.localStorage.setItem=()=>{};
 await assert.rejects(negotiateLegacyFixtureTransport(broken.env,session),/保存/);
 broken.env.localStorage.getItem=()=>JSON.stringify({generation:'bad',scope});
 await assert.rejects(negotiateLegacyFixtureTransport(broken.env,session),/保存/);
});

test('only same-origin loopback is accepted for synthetic proof; unavailable locks allow read but never write',async()=>{
 const f=fixture('unified',generation),local={endpoint:'http://127.0.0.1:1234/live',viewToken:session.viewToken,authority:'http://127.0.0.1:1234/gas'};
 f.env.location={href:'http://127.0.0.1:1234/whiteboard/'};f.env.window.BOARD_ENDPOINT=local.authority;
 const proof=await negotiateLegacyFixtureTransport(f.env,local);assert.equal(proof.synthetic,true);
 delete f.env.window.navigator.locks;
 const journal=productionJournal(f.env,local,proof);
 f.response({ok:true,unified:true,generation,seq:0,digest,records:[],latestId:null,id:null,board:null,displayCursor:0});
 await journal.read();await assert.rejects(journal.retry(),/閲覧のみ/);
 await assert.rejects(negotiateLegacyFixtureTransport(f.env,{...local,endpoint:'http://127.0.0.1:9999/live'}));
});

test('generation-mismatched event triggers verified read only, never a display command',async()=>{
 const f=fixture('unified',generation),proof=await negotiateLegacyFixtureTransport(f.env,session),journal=productionJournal(f.env,session,proof);
 const row={id:'1'.repeat(64),contentId:'2'.repeat(64),order:1,version:1};
 f.response({ok:true,unified:true,generation,seq:1,digest,records:[row],latestId:row.id,id:row.id,contentId:row.contentId,board:{schema:1,demo:true,objects:[]},displayCursor:0});
 await journal.read();await journal.onEvent({action:'show_history',id:row.id,cursor:1,generation:'f'.repeat(64)});
 assert.equal(journal.status().displayCursor,0);assert.equal(f.calls.at(-1).action,'journal_read_view');
 await journal.onEvent({action:'show_history',id:row.id,cursor:1,generation});assert.equal(journal.status().displayCursor,1);
});

test('malformed or refused mode response never falls back; 503 on distributor allowed only for proven unified GAS',async()=>{
 const f=fixture('unified',generation),payload={ok:true,mode:'unified',generation,scope};
 f.env.fetch=async url=>url===authority?new Response(JSON.stringify(payload)):new Response('',{status:503});
 assert.equal((await negotiateLegacyFixtureTransport(f.env,session)).mode,'unified');
 f.env.fetch=async url=>url===authority?new Response(JSON.stringify(payload)):new Response(JSON.stringify({...payload,scope:'e'.repeat(64)}));
 await assert.rejects(negotiateLegacyFixtureTransport(f.env,session));
 f.env.fetch=async()=>new Response('broken');await assert.rejects(negotiateLegacyFixtureTransport(f.env,session));
 f.env.fetch=async()=>new Response(JSON.stringify(payload),{status:403});await assert.rejects(negotiateLegacyFixtureTransport(f.env,session));
});


test('journal post adapter handles verified history, capacity confirmation, read-only and epoch closure',async()=>{
 const {createJournalPost}=await import('../journal-post.mjs');
 const {historyId}=await import('../history-sync.mjs');
 const b={schema:1,demo:true,objects:[]},contentId=await historyId(b),id=n=>n.toString(16).padStart(64,'0');
 const rows=Array.from({length:20},(_,i)=>({id:id(i+1),contentId,version:1,order:i+1,board:b}));
 const f=fixture('unified',generation),proof=await negotiateLegacyFixtureTransport(f.env,session);
 const snap={ok:true,unified:true,generation,seq:1,digest,records:rows,latestId:id(20),id:id(20),contentId,board:b,displayCursor:0};
 let invalidHistory=false,historyMissing=false;const calls=[];
 f.env.fetch=async(url,o)=>{const j=JSON.parse(o.body);calls.push(j);
  let data;
  if(j.action==='journal_read_view')data=snap;
  else if(j.action==='history_get')data={ok:true,generation,seq:1,digest,entry:{...rows[0],board:invalidHistory?{...b,orientation:'portrait'}:b,version:historyMissing?2:1}};
  else throw Error('unexpected write');
  return new Response(JSON.stringify(data));
 };
 const post=createJournalPost(f.env,session,proof,()=>{});
 assert.equal((await post.history(id(1))).id,id(1));
 await assert.rejects(post.history(id(99)),/取得できません/);
 invalidHistory=true;await assert.rejects(post.history(id(1)),/更新/);invalidHistory=false;
 historyMissing=true;await assert.rejects(post.history(id(1)),/更新/);
 assert.deepEqual(await post.submit('publish',{board:b,confirmEviction:()=>false}),{canceled:true});
 await assert.rejects(post.submit('insert',{board:b}),/capacity/);
 assert.deepEqual(await post.retry(),{pending:null,label:''});assert.ok(!calls.some(j=>j.action==='journal_apply'));
 const held=createJournalPost(f.env,session,proof,()=>{},{legacyDrafts:true});assert.equal(held.canWrite,false);await assert.rejects(held.submit('publish',{board:b}),/閲覧のみ/);await assert.rejects(held.retry(),/閲覧のみ/);
 post.close();assert.equal(post.active(),false);await assert.rejects(post.read());await assert.rejects(post.submit('publish',{board:b}));await assert.rejects(post.retry());
});

test('journal post retains conflicts and a commit whose confirmed projection cannot be independently verified',async()=>{
 const {createJournalPost}=await import('../journal-post.mjs');const {createHash}=await import('node:crypto');
 const b={schema:1,demo:true,objects:[]};
 const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
 const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 const f=fixture('unified',generation),proof=await negotiateLegacyFixtureTransport(f.env,session);
 let conflict=true,after=false,opCount=0;
 f.env.fetch=async(url,o)=>{const j=JSON.parse(o.body);let data;
  if(j.action==='journal_read_view')data={ok:true,unified:true,generation,seq:after?1:0,digest,records:[],latestId:null,id:null,board:null,displayCursor:0};
  else if(j.action==='journal_apply'){opCount++;const op=j.op;if(conflict)data={ok:false,error:'snapshot conflict'};else {after=true;data={ok:true,generation,seq:1,digest,committedDigest:'e'.repeat(64),receipt:{opId:op.opId,id:op.id,seq:1,fingerprint:hash(stable(op)),evictedId:null}};}}
  else throw Error('unexpected action');
  return new Response(JSON.stringify(data));
 };
 const p=createJournalPost(f.env,session,proof,()=>{});
 assert.equal((await p.submit('publish',{board:b})).pending.status,'conflict');
 await assert.rejects(p.retry(),/競合/);await assert.rejects(p.submit('publish',{board:b}),/既存/);assert.equal(opCount,1);
 // A separate device's clean store can test an independent commit.
 const next=fixture('unified',generation);next.env.fetch=f.env.fetch;
 // Reacquire proof against the verified contract with a clean browser.
 const clean=fixture('unified',generation),cleanProof=await negotiateLegacyFixtureTransport(clean.env,session);clean.env.fetch=f.env.fetch;
 conflict=false;after=false;const q=createJournalPost(clean.env,session,cleanProof,()=>{});
 await assert.rejects(q.submit('publish',{board:b}),/配信済・確認中/);
 assert.equal(q.status().pending.status,'committed');assert.equal(opCount,2);
});


test('late JSON transport proof after body parsing is rejected on cancellation',async()=>{
 const f=fixture('unified',generation),abort=new AbortController();let release,started;
 const entered=new Promise(r=>started=r),gate=new Promise(r=>release=r);
 f.env.fetch=async()=>({ok:true,json:async()=>{started();await gate;return {ok:true,mode:'unified',generation,scope};}});
 const work=negotiateLegacyFixtureTransport(f.env,session,abort.signal);
 await entered;abort.abort();release();await assert.rejects(work,/中止/);assert.equal(f.map.size,0);
});
test('journal post with unresponsive distributor and GAS retains local operation without a speculative success',async()=>{
 const {createJournalPost}=await import('../journal-post.mjs');
 const f=fixture('unified',generation),proof=await negotiateLegacyFixtureTransport(f.env,session),b={schema:1,demo:true,objects:[]};
 f.env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);
  if(j.action==='journal_read_view')return new Response(JSON.stringify({ok:true,unified:true,generation,seq:0,digest,records:[],latestId:null,id:null,board:null,displayCursor:0}));
  throw Error('offline');
 };
 const p=createJournalPost(f.env,session,proof,()=>{});const result=await p.submit('publish',{board:b});
 assert.equal(result.pending.status,'local');assert.equal(result.label,'端末保存済・配信待ち');assert.equal(p.status().pending.op.opId,result.pending.op.opId);
});

test('startup asks the distributor first and confirms the GAS authority afterwards, in that order',async()=>{
 const {env}=fixture('unified',generation),calls=[];
 env.fetch=async(url,o)=>{calls.push([url,JSON.parse(o.body).action]);return Response.json({ok:true,mode:'unified',generation,scope});};
 const verified=await negotiateProductionTransport(env,session,new AbortController().signal,{retryTransient:true});
 assert.equal(verified.mode,'unified');assert.equal(verified.confirmed,false);
 // The figure can be drawn on the distributor answer alone; nothing is stored yet.
 assert.deepEqual(calls,[[session.endpoint,'transport_mode']]);
 assert.equal(env.localStorage.getItem('wb-transport-authority:'+authority),null);
 const confirmed=await confirmTransportAuthority(env,session,verified,new AbortController().signal);
 assert.equal(confirmed.confirmed,true);assert.equal(confirmed.generation,generation);
 assert.deepEqual(calls,[[session.endpoint,'transport_mode'],[authority,'transport_mode']]);
 assert.deepEqual(JSON.parse(env.localStorage.getItem('wb-transport-authority:'+authority)),{generation,scope});
});
test('startup retries transient distributor failures within the existing two-retry budget and falls back to GAS only when it is unreachable',async()=>{
 const {env}=fixture('unified',generation),calls=[];
 env.fetch=async url=>{calls.push(url);
  if(calls.length===1)throw Error('network');
  if(calls.length===2)return new Response(null,{status:502});
  return Response.json({ok:true,mode:'unified',generation,scope});};
 assert.equal((await negotiateProductionTransport(env,session,new AbortController().signal,{retryTransient:true})).mode,'unified');
 assert.deepEqual(calls,[session.endpoint,session.endpoint,session.endpoint]);
 calls.length=0;
 env.fetch=async url=>{calls.push(url);return new Response(null,{status:503});};
 await assert.rejects(negotiateProductionTransport(env,session,undefined,{retryTransient:true}),/通信方式/);
 assert.deepEqual(calls,[session.endpoint,session.endpoint,session.endpoint,authority,authority,authority]);
});
test('three busy GAS answers stop only the writes; the distributor answer already painted the figure',async()=>{
 const {env}=fixture('unified',generation),calls=[];
 env.fetch=async url=>{calls.push(url);return url===session.endpoint?Response.json({ok:true,mode:'unified',generation,scope}):Response.json({ok:false,error:'busy'});};
 const verified=await negotiateProductionTransport(env,session);
 assert.equal(verified.confirmed,false);
 await assert.rejects(confirmTransportAuthority(env,session,verified,undefined),/通信方式/);
 assert.deepEqual(calls,[session.endpoint,authority,authority,authority]);
 assert.equal(env.localStorage.getItem('wb-transport-authority:'+authority),null);
 // A generation swap or a downgrade from the authority is refused as well.
 for(const answer of [{ok:true,mode:'unified',generation:'b'.repeat(64),scope},{ok:true,mode:'legacy',generation:null,scope},{ok:true,mode:'frozen',generation:null,scope}]){
  env.fetch=async url=>url===session.endpoint?Response.json({ok:true,mode:'unified',generation,scope}):Response.json(answer);
  const proof=await negotiateProductionTransport(env,session);
  await assert.rejects(confirmTransportAuthority(env,session,proof,undefined),/通信方式/);
  assert.equal(env.localStorage.getItem('wb-transport-authority:'+authority),null);
 }
});
test('the confirmation only accepts the proof it issued and never trusts a foreign one',async()=>{
 const {env}=fixture('unified',generation);
 env.fetch=async()=>Response.json({ok:true,mode:'unified',generation,scope});
 const proof=await negotiateProductionTransport(env,session);
 // A copy is not the proof the negotiation issued.
 await assert.rejects(confirmTransportAuthority(env,session,{...proof}),/統一通信/);
 // A confirmed proof cannot be confirmed twice, and the session binding must hold.
 const confirmed=await confirmTransportAuthority(env,session,proof);
 await assert.rejects(confirmTransportAuthority(env,session,confirmed),/統一通信/);
 await assert.rejects(confirmTransportAuthority(env,{...session,viewToken:'x'.repeat(40)},{...proof}),/統一通信/);
});
test('opt-in startup retry does not repeat rejected or malformed capability responses',async()=>{
 const {env}=fixture('unified',generation);
 for(const response of [()=>Response.json({ok:false,error:'forbidden'},{status:403}),()=>Response.json({ok:false,error:'forbidden'}),()=>Response.json({ok:true,mode:'frozen',generation:null,scope}),()=>Response.json({ok:true,mode:'unified',generation,scope:'invalid'}),()=>new Response('<html>invalid</html>')]){
  const calls=[];env.fetch=async url=>{calls.push(url);return response();};
  await assert.rejects(negotiateProductionTransport(env,session,undefined,{retryTransient:true}));
  assert.deepEqual(calls,[session.endpoint]);
 }
 const controller=new AbortController(),calls=[];
 env.fetch=async url=>{calls.push(url);controller.abort();return new Response(null,{status:503});};
 await assert.rejects(negotiateProductionTransport(env,session,controller.signal,{retryTransient:true}),/中止/);
 await assert.rejects(negotiateProductionTransport(env,session,controller.signal,{retryTransient:true}),/中止/);
 assert.deepEqual(calls,[session.endpoint]);
 const networkAbort=new AbortController();
 env.fetch=async()=>{networkAbort.abort();throw Error('aborted');};
 await assert.rejects(negotiateProductionTransport(env,session,networkAbort.signal,{retryTransient:true}),/中止/);
 const bodyAbort=new AbortController();
 env.fetch=async()=>({ok:true,async json(){bodyAbort.abort();return {ok:true,mode:'unified',generation,scope};}});
 await assert.rejects(negotiateProductionTransport(env,session,bodyAbort.signal,{retryTransient:true}),/中止/);
});

test('the distributor answer alone must be a valid unified generation and never contradict a stored one',async()=>{
 const f=fixture('unified',generation);
 f.env.fetch=async()=>Response.json({ok:true,mode:'unified',generation,scope});
 f.env.localStorage.setItem('wb-transport-authority:'+authority,JSON.stringify({generation,scope}));
 const proof=await negotiateProductionTransport(f.env,{...session,authority});
 assert.equal(proof.generation,generation);assert.equal(proof.confirmed,false);
 await assert.rejects(negotiateProductionTransport(f.env,{...session,authority:'https://other.example.invalid/exec'}),/認証済み通信先/);
 f.env.localStorage.setItem('wb-transport-authority:'+authority,JSON.stringify({generation:'b'.repeat(64),scope}));
 await assert.rejects(negotiateProductionTransport(f.env,session),/通信方式/);
 f.env.localStorage.setItem('wb-transport-authority:'+authority,JSON.stringify({generation,scope:'d'.repeat(64)}));
 await assert.rejects(negotiateProductionTransport(f.env,session),/通信方式/);
});
test('loopback startup marks a synthetic proof and still waits for the authority',async()=>{
 const f=fixture('unified',generation);
 const local={endpoint:'http://127.0.0.1:1234/live',viewToken:session.viewToken,authority:'http://127.0.0.1:1234/gas'};
 f.env.location={href:'http://127.0.0.1:1234/whiteboard/'};f.env.window.BOARD_ENDPOINT=local.authority;
 f.env.fetch=async()=>Response.json({ok:true,mode:'unified',generation,scope});
 const proof=await negotiateProductionTransport(f.env,local);
 assert.equal(proof.synthetic,true);assert.equal(proof.confirmed,false);
});
test('a confirmation that cannot store the generation stays closed',async()=>{
 const f=fixture('unified',generation);
 f.env.fetch=async()=>Response.json({ok:true,mode:'unified',generation,scope});
 const proof=await negotiateProductionTransport(f.env,session);
 f.env.localStorage.setItem=()=>{};
 await assert.rejects(confirmTransportAuthority(f.env,session,proof),/保存/);
});
test('an unconfirmed journal opens reads only while no stored generation contradicts it',async()=>{
 const f=fixture('unified',generation);
 f.env.fetch=async()=>Response.json({ok:true,mode:'unified',generation,scope});
 const proof=await negotiateProductionTransport(f.env,session);
 assert.ok(productionJournal(f.env,session,proof));
 f.env.localStorage.setItem('wb-transport-authority:'+authority,JSON.stringify({generation,scope}));
 assert.ok(productionJournal(f.env,session,proof));
 f.env.localStorage.setItem('wb-transport-authority:'+authority,JSON.stringify({generation:'b'.repeat(64),scope}));
 assert.throws(()=>productionJournal(f.env,session,proof),/通信世代/);
});

test('a stored generation with a different scope is refused on the GAS path too',async()=>{
 const f=fixture('unified',generation);
 f.env.localStorage.setItem('wb-transport-authority:'+authority,JSON.stringify({generation,scope:'d'.repeat(64)}));
 f.env.fetch=async url=>{if(url===session.endpoint)throw Error('offline');return Response.json({ok:true,mode:'unified',generation,scope});};
 await assert.rejects(negotiateProductionTransport(f.env,session),/通信方式/);
});
