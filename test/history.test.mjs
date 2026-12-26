import {test} from 'node:test';
import assert from 'node:assert/strict';
import {hashBoard,titleOf,makeEntry,pruneEntries,createHistoryStore,HISTORY_LIMIT} from '../test-support/retired/history.mjs';

const board=t=>({schema:1,demo:true,objects:[{id:'t',type:'text',x:0,y:0,w:100,h:20,color:'#111111',text:t}]});

test('hash, title, entry',()=>{
 assert.equal(hashBoard(board('a')),hashBoard(board('a')));
 assert.notEqual(hashBoard(board('a')),hashBoard(board('b')));
 assert.equal(titleOf(board('題名')),'題名');
 assert.equal(titleOf({objects:[{type:'rect'}]}),'図');
 assert.equal(titleOf(board('x'.repeat(50))).length,40);
 const e=makeEntry(board('a'),123,1000);
 assert.deepEqual([e.rev,e.time,e.title],['123',1000,'a']);
});

test('prune keeps newest 20 and dedupes hash',()=>{
 const entries=Array.from({length:25},(_,i)=>makeEntry(board('t'+i),i,i));
 const kept=pruneEntries(entries);
 assert.equal(kept.length,HISTORY_LIMIT);
 assert.equal(kept[0].title,'t24');
 assert.equal(kept.at(-1).title,'t5');
 const dup=[makeEntry(board('a'),1,1),makeEntry(board('a'),2,2)];
 assert.equal(pruneEntries(dup).length,1);
 assert.equal(pruneEntries(dup)[0].rev,'2');
 const sameTime=[makeEntry(board('a'),1,5),makeEntry(board('b'),2,5)];
 assert.equal(pruneEntries(sameTime)[0].rev,'2');
 const lateOlder=[makeEntry(board('a'),1,10),makeEntry(board('b'),2,5)];
 assert.equal(pruneEntries(lateOlder)[0].rev,'2');
});

function fakeIdb(opts={}){
 const data=new Map();
 const request=result=>{const r={result};queueMicrotask(()=>opts.fail?r.onerror():r.onsuccess());if(opts.fail)r.error=new Error('idb');return r;};
 const store={
  getAll:()=>request([...data.values()]),
  put:e=>{data.set(e.hash,e);return request(e.hash);},
  delete:h=>{data.delete(h);return request(undefined);},
 };
 const db={createObjectStore:()=>store,transaction:()=>({objectStore:()=>store})};
 return {data,open:()=>{const r={result:db};queueMicrotask(()=>{r.onupgradeneeded?.();opts.openFail?(r.error=new Error('open'),r.onerror()):r.onsuccess();});return r;}};
}

test('store add/list, dedupe, prune old',async()=>{
 const idb=fakeIdb();const store=createHistoryStore(idb);
 assert.equal(await store.add(makeEntry(board('a'),1,1)),true);
 assert.equal(await store.add(makeEntry(board('a'),2,2)),false);
 for(let i=0;i<25;i++)await store.add(makeEntry(board('t'+i),i,10+i));
 const list=await store.list();
 assert.equal(list.length,20);
 assert.equal(list[0].title,'t24');
 assert.equal(idb.data.size,20);
 const top=list[0];assert.equal(await store.merge({...top,rev:'500',remoteId:'a'.repeat(64)}),true);assert.equal((await store.list())[0].rev,'500');
 assert.equal(await store.add(makeEntry(board('not retained'),1,1)),false);assert.equal(idb.data.size,20);
 await store.remove(top.hash);assert.equal(idb.data.has(top.hash),false);
});

test('store errors reject',async()=>{
 await assert.rejects(()=>createHistoryStore(fakeIdb({openFail:true})).list(),/open/);
 await assert.rejects(()=>createHistoryStore(fakeIdb({fail:true})).list(),/idb/);
});
