import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {createUnifiedStageClient} from '../unified-stage-client.mjs';
import {fixture,eventually,generation,token,board} from './unified-stage-fixture.mjs';
const held=new Set(),locks={request:async(key,opts,fn)=>{if(held.has(key))return fn(null);held.add(key);try{return await fn({name:key});}finally{held.delete(key);}}};
function makeClient(f,storageKey,storage=new Map()){
 const c=createUnifiedStageClient({mode:'staging-isolated',synthetic:true,generation,distributionUrl:f.url,gasUrl:f.gas.url,token,crypto:webcrypto,storageKey,locks,
 storage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},timeoutMs:1500});
 return {c,storage};
}
test('stage browser transport contract against actual local distributor and actual GAS VM',{timeout:20000},async t=>{
 const f=await fixture(t),gas=f.gas.gas;
 f.launch();await f.ready();
 const {c:a,storage}=makeClient(f,'a'),{c:b}=makeClient(f,'b');
 await a.read();await b.read();assert.equal(a.status().head.latestId,null);
 const abort=new AbortController();
 t.after(()=>abort.abort());
 const stream=await fetch(b.eventsUrl(),{signal:abort.signal});
 assert.equal(stream.status,200);
 const reader=stream.body.getReader(),decoder=new TextDecoder();
 let buffer='',events=[];
 async function nextEvent(predicate){
  for(;;){
   const index=buffer.indexOf('\n\n');
   if(index>=0){
    const raw=buffer.slice(0,index);buffer=buffer.slice(index+2);
    if(raw.startsWith('data: ')){const value=JSON.parse(raw.slice(6));events.push(value);if(predicate(value))return value;}
    continue;
   }
   const chunk=await reader.read();assert.equal(chunk.done,false);buffer+=decoder.decode(chunk.value,{stream:true});
  }
 }
 await nextEvent(x=>x.unified===true);
 const first=a.prepare('publish',{board:board('first')});
 const accepted=await a.submit(first);assert.equal(accepted.status,'committed');await a.acknowledge(first.opId);
 await a.read();await b.onEvent(await nextEvent(x=>x.action==='journal_committed'));assert.equal(b.status().head.latestId,first.id);
 const second=a.prepare('publish',{board:board('second')});assert.equal((await a.submit(second)).status,'committed');await a.acknowledge(second.opId);
 await a.read();await b.read();
 await a.show(first.id);await b.onEvent(await nextEvent(x=>x.action==='show_history'));assert.equal(b.status().selectedId,first.id);assert.equal(b.status().head.latestId,second.id);
 const edit=a.prepare('edit',{id:first.id,expectedVersion:1,board:board('edited')});
 assert.equal((await a.submit(edit)).status,'committed');await a.acknowledge(edit.opId);
 await a.read();await b.onEvent(await nextEvent(x=>x.action==='journal_committed'&&x.receipt.opId===edit.opId));assert.equal((await b.history(first.id)).board.objects[0].text,'edited');assert.equal(b.status().head.records.length,2);
 await eventually(()=>f.readDisk().ackedSeq===3,'projection settled');
 const removal=a.prepare('delete',{id:second.id,expectedVersion:1});
 abort.abort();await f.stop();assert.equal((await a.submit(removal)).status,'pending');
 const reload=makeClient(f,'a',storage).c;assert.deepEqual(reload.status().pending.op,removal);
 await reload.read();assert.equal(reload.status().head.latestId,second.id); // no speculative display
 assert.equal(gas.post('journal_read').preview.latestId,first.id);
 f.launch({bootstrap:false});await f.ready();
 await eventually(()=>f.readDisk().ackedSeq===4,'pending recovery');
 const done=await reload.retry();assert.equal(done.status,'committed');assert.deepEqual(done.op,removal);await reload.acknowledge(removal.opId);
 await reload.read();await b.read();assert.equal(reload.status().head.latestId,first.id);assert.equal(b.status().head.records.length,1);
 assert.ok(f.gas.state.requests.filter(x=>x.action.startsWith('journal_pending')).every(x=>x.token===token&&!Object.hasOwn(x,'key')));
 assert.equal(gas.values.board_meta,undefined);assert.equal(gas.values.whiteboard_history_index,undefined);
});
