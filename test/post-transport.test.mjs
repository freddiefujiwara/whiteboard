import test from 'node:test';import assert from 'node:assert/strict';
import {validatePost,publish,request,RejectedPost,reconcileFallback} from '../test-support/retired/post-transport.mjs';
const board={schema:1,demo:true,objects:[{id:'title',type:'text',x:0,y:0,w:120,h:20,text:'test'}]};
const valid=()=>JSON.stringify(board);
const fake=(data,status=200)=>({ok:status>=200&&status<300,status,json:async()=>data});
const env={AbortSignal,gateway:'https://example.invalid/gas',session:{endpoint:'https://example.invalid/live',viewToken:'dummy'},board,postId:'a'.repeat(36),submittedAt:123};
test('validates schema, canonical fields, duplicate IDs, geometry and image',()=>{
 assert.equal(validatePost(valid()).objects[0].color,'#214267');
 assert.equal(validatePost(JSON.stringify({...board,orientation:'portrait'})).orientation,'portrait');
 assert.throws(()=>validatePost(null));assert.throws(()=>validatePost('x'.repeat(200001)));assert.throws(()=>validatePost('bad'));
 for(const v of [null,{}, {...board,orientation:'invalid'},{...board,objects:[board.objects[0],board.objects[0]]},{...board,objects:[{...board.objects[0],id:'!'}]},{...board,objects:[{...board.objects[0],x:-1}]},{...board,objects:[{...board.objects[0],type:'image',src:'https://outside'}]}])assert.throws(()=>validatePost(JSON.stringify(v)));
 const image={...board.objects[0],type:'image',src:'data:image/png;base64,AAAA'};
 assert.equal(validatePost(JSON.stringify({...board,objects:[image]})).objects[0].src,image.src);
});
test('primary accepted without fallback; network and busy fall back using same ID',async()=>{
 let calls=[];let count=0;const fetch=async(u,o)=>{calls.push([u,JSON.parse(o.body)]);return fake({ok:true})};
 assert.equal((await publish({...env,fetch})).route,'realtime');assert.equal(calls.length,1);
 calls=[];const fallback=async(u,o)=>{calls.push([u,JSON.parse(o.body)]);if(u===env.session.endpoint)throw Error('network');return fake({ok:true,queued:true})};
 assert.equal((await publish({...env,fetch:fallback,onFallback:()=>count++})).route,'gas');assert.equal(count,1);assert.equal(calls[0][1].postId,calls[1][1].postId);assert.equal(calls[0][1].submittedAt,calls[1][1].submittedAt);
 assert.equal((await publish({...env,fetch:async(u)=>u===env.gateway?fake({ok:true}):fake({ok:false,error:'busy'})})).route,'gas');
});
test('rejects forbidden, invalid and both failed',async()=>{
 for(const f of [async()=>fake({},403),async()=>fake({ok:false,error:'forbidden'})]){
  let attempted=false;await assert.rejects(publish({...env,fetch:f,onFallback:()=>attempted=true}),RejectedPost);assert.equal(attempted,false);
 }
 await assert.rejects(publish({...env,fetch:async()=>fake({},500)}));
 await assert.rejects(request(async()=>fake({bad:true}),AbortSignal,env.gateway,{}));
});
test('fallback pending is promoted and acked, but failed primary stays pending',async()=>{
 let actions=[];let preview=0,settled=0;
 const historyRequest=async(a,p)=>{actions.push([a,p]);return {ok:true,pending:{board,postId:env.postId,submittedAt:env.submittedAt}}};
 const opts={historyRequest,AbortSignal,session:env.session,onPending:async()=>preview++,onSettled:async()=>settled++};
 await reconcileFallback({...opts,fetch:async()=>fake({ok:true,duplicate:true})});assert.equal(settled,1);assert.equal(actions.at(-1)[0],'fallback_ack');
 await reconcileFallback({...opts,fetch:async()=>fake({},500)});assert.equal(preview,1);assert.equal(actions.at(-1)[0],'fallback_get');
 await reconcileFallback({...opts,fetch:async()=>fake({},403)});assert.equal(preview,1);
 await reconcileFallback({...opts,historyRequest:async()=>({ok:false})});await reconcileFallback({...opts,historyRequest:async()=>({ok:true,pending:null})});
});
test('insert history uses realtime then GAS fallback, rejected does not fall back',async()=>{
 const {insertHistory}=await import('../test-support/retired/post-transport.mjs');
 let calls=[];const ok=async(u,o)=>{calls.push([u,JSON.parse(o.body)]);return fake({ok:true,inserted:true})};
 assert.equal((await insertHistory({...env,fetch:ok})).route,'realtime');assert.equal(calls[0][1].action,'insert_history');
 const fb=async(u)=>u===env.session.endpoint?Promise.reject(Error('network')):fake({ok:true,inserted:true});
 assert.equal((await insertHistory({...env,fetch:fb})).route,'gas');
 await assert.rejects(insertHistory({...env,fetch:async()=>fake({},403)}),RejectedPost);
});


test('history update is realtime first, safe fallback with same id and digest, definitive rejection never falls back',async()=>{
 const {updateHistory}=await import('../test-support/retired/post-transport.mjs');
 const id='a'.repeat(64),expectedContentId='b'.repeat(64);
 const calls=[];let fallback=0;
 const args={...env,id,expectedContentId,onFallback:()=>fallback++};
 const ok=async(u,o)=>{calls.push([u,JSON.parse(o.body)]);return fake({ok:true,entry:{id}});};
 assert.equal((await updateHistory({...args,fetch:ok})).route,'realtime');assert.equal(calls[0][0],env.session.endpoint);
 const fail=async(u,o)=>{calls.push([u,JSON.parse(o.body)]);return u===env.session.endpoint?fake({},502):fake({ok:true,entry:{id}});};
 assert.equal((await updateHistory({...args,fetch:fail})).route,'gas');assert.equal(calls.at(-1)[0],env.gateway);
 assert.deepEqual(calls.at(-2)[1],calls.at(-1)[1]);assert.equal(fallback,1);
 assert.equal((await updateHistory({...env,id,expectedContentId,fetch:fail})).route,'gas');
 for(const rejection of [fake({ok:false,error:'history conflict'}),fake({},403)]){
  await assert.rejects(updateHistory({...args,fetch:async()=>rejection}),RejectedPost);
 }
 assert.equal(fallback,1);
});
test('history reads fall back to GAS for unavailable realtime, preserving request',async()=>{
 const {readHistory}=await import('../test-support/retired/post-transport.mjs');
 const body={action:'history_get',id:'a'.repeat(64),token:'dummy'};
 const calls=[];
 assert.deepEqual(await readHistory({...env,body,fetch:async(u,o)=>{calls.push([u,JSON.parse(o.body)]);return u===env.session.endpoint?fake({},403):fake({ok:true,entry:{id:body.id}});}}),{ok:true,entry:{id:body.id}});
 assert.deepEqual(calls.map(c=>c[1]),[body,body]);
 assert.deepEqual(await readHistory({...env,body,fetch:async(u)=>{if(u===env.session.endpoint)throw Error('offline');return fake({ok:true});}}),{ok:true});
 await assert.rejects(readHistory({...env,body,fetch:async()=>fake({},500)}));
});

test('realtime-only confirmation never treats the older GAS snapshot as queue completion',async()=>{
 const {readHistory}=await import('../test-support/retired/post-transport.mjs');
 const calls=[],session={endpoint:'https://realtime.invalid',viewToken:'vt'},body={action:'history_get',id:'a'.repeat(64),edit:true};
 const args={fetch:async url=>{calls.push(url);throw Error('offline');},AbortSignal,gateway:'https://gas.invalid',session,body,realtimeOnly:true};
 await assert.rejects(readHistory(args),/history unavailable/);
 assert.deepEqual(calls,[session.endpoint]);
});

test('live admission is realtime-only even when caller forgets, with a longer preparation timeout',async()=>{
 const {readHistory}=await import('../test-support/retired/post-transport.mjs');
 const calls=[],session={endpoint:'https://realtime.invalid',viewToken:'vt'},body={action:'history_prepare_edit',id:'a'.repeat(64),expectedContentId:'a'.repeat(64)};
 const args={fetch:async(url,o)=>{calls.push([url,JSON.parse(o.body)]);return fake({},503);},AbortSignal:{timeout:ms=>{assert.equal(ms,30000);return undefined;}},gateway:'https://gas.invalid',session,body};
 await assert.rejects(readHistory(args),/history unavailable/);
 assert.deepEqual(calls,[[session.endpoint,body]]);
});

test('restoration lock is transient but never falls back to GAS or marks a normal conflict',async()=>{
 const {RestorationBusy,updateHistory}=await import('../test-support/retired/post-transport.mjs');
 let calls=0;const fetch=async()=>{calls++;return fake({ok:false,error:'history restoration in progress'},409);};
 await assert.rejects(updateHistory({...env,fetch,id:'a'.repeat(64),expectedContentId:'a'.repeat(64)}),RestorationBusy);
 assert.equal(calls,1);
 await assert.rejects(request(async()=>fake({},409),AbortSignal,env.gateway,{}),RejectedPost);
 await assert.rejects(request(async()=>({ok:false,status:409,json:async()=>{throw Error('nonjson');}}),AbortSignal,env.gateway,{}),RejectedPost);
 let pending=0;
 await reconcileFallback({...env,fetch,historyRequest:async()=>({ok:true,pending:{board,postId:env.postId,submittedAt:env.submittedAt}}),onPending:()=>pending++,onSettled:()=>{}});
 assert.equal(pending,0);
});
