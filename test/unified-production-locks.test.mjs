import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {createUnifiedJournalClient} from '../unified-journal-client.mjs';

test('production tabs queue receipt acknowledgement and never erase a newer pending operation',async()=>{
 const generation='a'.repeat(64),scope='c'.repeat(64),digest='d'.repeat(64);
 const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 let queue=Promise.resolve(),calls=0;
 const locks={request(key,options,fn){
  assert.equal(options.mode,'exclusive');assert.equal(options.ifAvailable,undefined);assert.ok(options.signal instanceof AbortSignal);
  calls++;
  const next=queue.then(()=>fn({name:key}));queue=next.catch(()=>{});return next;
 }};
 const options={mode:'unified',generation,distributionUrl:'https://example.invalid/live',gasUrl:'https://example.invalid/gas',token:'v'.repeat(40),storage,storageKey:scope,crypto:webcrypto,locks,fetch:async()=>new Response(JSON.stringify({ok:true,unified:true,generation,seq:0,digest,records:[],latestId:null,id:null,board:null,displayCursor:0}))};
 const first=createUnifiedJournalClient(options),second=createUnifiedJournalClient(options);
 await first.read();await second.read();
 const op=first.prepare('publish',{board:{schema:1,demo:true,objects:[]}});
 const key='wb-unified:'+generation+':'+scope;
 storage.setItem(key,JSON.stringify({op,status:'committed'}));
 await Promise.all([first.acknowledge(op.opId),second.acknowledge(op.opId)]);
 assert.equal(calls,2);assert.equal(first.status().pending,null);
 const newer=first.prepare('publish',{board:{schema:1,demo:true,objects:[]}});
 storage.setItem(key,JSON.stringify({op:newer,status:'local'}));
 await assert.rejects(second.acknowledge(op.opId),/no matching confirmed receipt/);
 assert.equal(first.status().pending.op.opId,newer.opId);
});
