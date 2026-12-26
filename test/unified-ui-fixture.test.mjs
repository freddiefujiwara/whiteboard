import test from 'node:test';
import assert from 'node:assert/strict';
import {createUnifiedUiFixture,board} from '../e2e/unified-ui-fixture.mjs';
import {createUnifiedJournalClient} from '../unified-journal-client.mjs';
import {historyId} from '../history-sync.mjs';

test('unified browser fixture serves bundled pages, exact authenticated read model and no legacy/journal writes', async t=>{
 const f=await createUnifiedUiFixture();t.after(()=>f.close());
 const origin=new URL(f.base).origin,dist=origin+'/realtime',gas=origin+'/gas';
 const rpc=(url,body)=>fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify(body)}).then(r=>r.json());
 const auth=await rpc(gas,{action:'auth',credential:'dummy-credential',sessionVersion:1});
 assert.equal(auth.viewToken,f.token);
 assert.match(auth.sessionToken,/^[a-f0-9]{64}$/);
 const capability={ok:true,mode:'unified',generation:f.generation,scope:f.scope};
 for(const endpoint of [dist,gas])assert.deepEqual(await rpc(endpoint,{action:'transport_mode',token:f.token}),capability);
 const map=new Map();
 const client=createUnifiedJournalClient({mode:'unified',synthetic:true,generation:f.generation,distributionUrl:dist,gasUrl:gas,token:f.token,storageKey:'test',storage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)},locks:{request:(_key,_opts,fn)=>fn({})}});
 const first=(await client.read()).head;
 assert.equal(first.records.length,1);assert.equal(first.latestId,f.records[0].id);
 const firstBoard=await client.history(first.latestId);
 assert.equal(await historyId(firstBoard.board),firstBoard.contentId);assert.notEqual(firstBoard.id,firstBoard.contentId);
 const id=await f.append(board(2,'next'));
 const second=(await client.onEvent({action:'journal_committed',generation:f.generation})).head;
 assert.equal(second.latestId,id);assert.equal(second.seq,first.seq+1);assert.equal(second.records.length,2);
 assert.deepEqual(await client.history(first.latestId),firstBoard);
 for(const [url,body] of [[dist,{action:'journal_read_view',token:f.token,generation:'b'.repeat(64)}],[dist,{action:'read_view',token:f.token,generation:f.generation}],[dist,{action:'journal_apply',token:f.token,generation:f.generation}],[gas,{action:'journal_pending_accept',token:f.token,generation:f.generation}],[gas,{action:'transport_mode',token:'wrong'}]]){
  assert.equal((await rpc(url,body)).ok,false);
 }
 assert.equal(f.headSeq,2);
 const management=await rpc(gas,{action:'magic_admin_status',sessionToken:auth.sessionToken});
 assert.equal(management.token,f.adminToken);
 assert.equal((await rpc(gas,{action:'magic',token:f.adminToken})).ok,true);
 await rpc(gas,{action:'logout_session',sessionToken:auth.sessionToken});
 assert.equal((await rpc(gas,{action:'magic_admin_status',sessionToken:auth.sessionToken})).ok,false);
 for(const path of ['','app.js','post/','post/app.js','magic/','magic/app.js','config.js']){
  const r=await fetch(f.base+path);assert.ok(r.ok);assert.ok((await r.text()).length>0);
 }
});
