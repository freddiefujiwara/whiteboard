import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTextDraftStore} from '../text-drafts.mjs';

function fakeIDB(){
 const data=new Map();let failOpen=false,failRead=false,failTransaction=false,unexpectedAbort=false,opens=0;
 const req=(value,fail=false)=>{const r={result:value,error:Error('read')};queueMicrotask(()=>fail?r.onerror():r.onsuccess());return r;};
 const db={
  createObjectStore(name,opts){assert.equal(name,'drafts');assert.deepEqual(opts,{keyPath:'id'});},
  transaction(name,mode){
   assert.equal(name,'drafts');
   const tx={error:Error('transaction'),aborted:false,
    abort(){this.aborted=true;queueMicrotask(()=>this.onabort());},
    objectStore(){return {
     getAll:()=>req([...data.values()],failRead),
     get:id=>{
      if(mode==='readonly')return req(data.get(id),failRead);
      const r={result:data.get(id)};
      queueMicrotask(()=>{
       if(failTransaction){tx.onerror();return;}
       if(unexpectedAbort){tx.abort();return;}
       r.onsuccess();if(!tx.aborted)tx.oncomplete();
      });
      return r;
     },
     put:r=>data.set(r.id,r),delete:id=>data.delete(id),
    };}
   };
   return tx;
  },
 };
 const idb={open(name,version){
  assert.equal(name,'whiteboard-text-drafts:scope');assert.equal(version,1);opens++;
  const r={result:db,error:Error('open')};
  queueMicrotask(()=>{if(failOpen)r.onerror();else{r.onupgradeneeded();r.onsuccess();}});
  return r;
 }};
 return {idb,data,get opens(){return opens;},failOpen:v=>failOpen=v,failRead:v=>failRead=v,failTransaction:v=>failTransaction=v,unexpectedAbort:v=>unexpectedAbort=v};
}
const a={expectedContentId:'id',contentId:'a',board:{objects:[]}},b={expectedContentId:'a',contentId:'b',board:{objects:[]}};
test('draft queue stores each edit in order, acknowledge only matching head; separate database',async()=>{
 const db=fakeIDB(),store=createTextDraftStore(db.idb,'scope');
 assert.deepEqual(await store.list(),[]);assert.equal(await store.get('id'),undefined);
 assert.equal(await store.append('id',a),true);assert.equal(await store.append('id',b),true);
 assert.equal(db.opens,1);assert.deepEqual(await store.get('id'),{id:'id',steps:[a,b]});
 assert.equal(await store.ack('id','other'),false);assert.equal(await store.ack('missing','a'),false);
 await assert.rejects(store.append('id',a),/別の画面/);
 assert.equal(await store.ack('id','a'),true);assert.deepEqual((await store.list())[0].steps,[b]);
 assert.equal(await store.ack('id','b'),true);assert.deepEqual(await store.list(),[]);
});
test('conflict and explicit discard retain unrelated draft and do not discard pending work',async()=>{
 const db=fakeIDB(),store=createTextDraftStore(db.idb,'scope');
 await store.append('id',a);await store.append('other',a);
 assert.equal(await store.discard('id'),false);assert.equal(await store.discard('missing'),false);
 assert.equal(await store.conflict('id','invalid'),false);assert.equal(await store.conflict('missing','a'),false);
 assert.equal(await store.conflict('id','a'),true);
 assert.equal((await store.get('id')).conflict,true);
 await assert.rejects(store.append('id',b),/別の画面/);
 assert.equal(await store.discard('id'),true);assert.equal(await store.get('id'),undefined);
 assert.ok(await store.get('other'));
});
test('database failures reject instead of confirming a local save; opening can retry',async()=>{
 const db=fakeIDB(),store=createTextDraftStore(db.idb,'scope');
 db.failOpen(true);await assert.rejects(store.list(),/open/);
 db.failOpen(false);await store.list();assert.equal(db.opens,2);
 db.failRead(true);await assert.rejects(store.get('id'),/read/);
 db.failRead(false);db.failTransaction(true);
 await assert.rejects(store.append('id',a),/transaction/);
 assert.equal(await store.get('id'),undefined);
 db.failTransaction(false);db.unexpectedAbort(true);await assert.rejects(store.append('id',a),/transaction/);
});

test('realtime accepted drafts survive until confirmation, while unsent steps remain ordered',async()=>{
 const db=fakeIDB(),store=createTextDraftStore(db.idb,'scope');
 await store.append('id',a);assert.equal(await store.ack('id','a',true),true);
 assert.deepEqual(await store.get('id'),{id:'id',steps:[],submitted:a});
 assert.equal(await store.ack('id','a'),false);
 await store.append('id',b);assert.equal((await store.get('id')).submitted,a);
 assert.equal(await store.settle('id','missing'),false);assert.equal(await store.settle('missing','a'),false);
 assert.equal(await store.settle('id','a'),true);assert.deepEqual(await store.get('id'),{id:'id',steps:[b]});
 await store.ack('id','b',true);assert.equal(await store.conflict('id','b'),true);
 assert.equal((await store.get('id')).submitted,b);
 assert.equal(await store.discard('id'),true);
 await store.append('id',a);await store.ack('id','a',true);await store.settle('id','a');assert.equal(await store.get('id'),undefined);
});

test('admission refusal reason persists with the protected draft',async()=>{
 const db=fakeIDB(),store=createTextDraftStore(db.idb,'scope');
 await store.append('id',a);
 assert.equal(await store.conflict('id','a','history capacity'),true);
 assert.deepEqual(await store.get('id'),{id:'id',steps:[a],conflict:true,reason:'history capacity'});
});

test('only a matching deleted draft can resume after explicit restoration',async()=>{
 const db=fakeIDB(),store=createTextDraftStore(db.idb,'scope');
 await store.append('id',a);await store.append('id',b);
 assert.equal(await store.resume('missing','a'),false);
 assert.equal(await store.resume('id','a'),false);
 await store.conflict('id','a','history capacity');assert.equal(await store.resume('id','a'),false);
 await store.conflict('id','a','history deleted');assert.equal(await store.resume('id','b'),false);
 assert.equal(await store.resume('id','a'),true);assert.deepEqual(await store.get('id'),{id:'id',steps:[a,b]});
});
