import test from 'node:test';import assert from 'node:assert/strict';
import {createUnsentStore} from '../unsent-input.mjs';
test('unsubmitted input survives reload and another tab, but cannot cross generation/scope or clear another tab',()=>{
 const map=new Map();let n=0;const storage={get length(){return map.size;},key:i=>[...map.keys()][i],getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 const env={localStorage:storage,crypto:{randomUUID:()=>String(++n)}},verified={authority:'https://example.invalid',scope:'s',generation:'g'};
 const a=createUnsentStore(env,verified,'viewer'),b=createUnsentStore(env,verified,'viewer');
 a.save({text:'first',id:'a'});b.save({text:'second',id:'b'});
 assert.deepEqual(a.list().map(r=>r.text),['first','second']);assert.deepEqual(createUnsentStore(env,verified,'viewer').list().map(r=>r.id),['a','b']);
 assert.equal(createUnsentStore(env,{...verified,generation:'new'},'viewer').list().length,0);
 assert.equal(createUnsentStore(env,{...verified,scope:'other'},'viewer').list().length,0);
 assert.equal(createUnsentStore(env,verified,'post').list().length,0);
 a.clear();assert.deepEqual(b.list().map(r=>r.text),['second']);
 b.clear();assert.equal(map.size,0);
});

test('held-input preview reveals only local scoped entries; absent/broken storage fails safely',async()=>{
 const {installHeldInputViewer}=await import('../unsent-input.mjs');
 const button={hidden:true,addEventListener(k,f){this.click=f;}},output={hidden:true,value:'',focus(){this.focused=true;},select(){this.selected=true;}};
 let active=true,entries=[{text:'held'}],broken=false;
 const store={list:()=>{if(broken)throw Error();return entries;}};
 const refresh=installHeldInputViewer({},button,output,store,()=>active);
 assert.equal(button.hidden,false);button.click();assert.equal(output.hidden,false);assert.equal(JSON.parse(output.value)[0].text,'held');assert.ok(output.focused&&output.selected);
 button.click();assert.equal(output.hidden,true);broken=true;button.click();assert.equal(JSON.parse(output.value)[0].unreadable,true);
 active=false;assert.equal(refresh(),0);button.click();active=true;broken=false;entries=[];assert.equal(refresh(),0);assert.equal(button.hidden,true);assert.equal(output.hidden,true);
 assert.equal(typeof installHeldInputViewer({},null,output,store),'function');
});

test('unsent storage readback failure never clears another slot; corrupt local entries remain visible',()=>{
 const map=new Map();let ignore=false;
 const storage={get length(){return map.size;},key:i=>[...map.keys()][i],getItem:k=>map.get(k)??null,setItem:(k,v)=>{if(!ignore)map.set(k,v);},removeItem:k=>map.delete(k)};
 const env={localStorage:storage,crypto:{randomUUID:()=>'id'}},verified={authority:'https://example.invalid',scope:'s',generation:'g'};
 const store=createUnsentStore(env,verified,'viewer');store.clear();ignore=true;assert.throws(()=>store.save({text:'unsaved'}),/保存/);
 ignore=false;store.save({text:'saved'});const key=[...map.keys()][0];map.set(key,'bad');store.clear();assert.equal(map.get(key),'bad');assert.equal(store.list()[0].unreadable,true);
 map.set(key,JSON.stringify({kind:'viewer',generation:'wrong',scope:'s'}));assert.equal(store.list().length,0);
});


test('default active held-input viewer exposes copied local input only while explicitly opened',async()=>{
 const {installHeldInputViewer}=await import('../unsent-input.mjs');
 const button={hidden:true,addEventListener(k,f){this.click=f;}},output={hidden:true,focus(){},select(){}};
 const refresh=installHeldInputViewer({},button,output,{list:()=>[{text:'held'}]});
 assert.equal(refresh(),1);button.click();assert.equal(JSON.parse(output.value)[0].text,'held');button.click();assert.equal(output.hidden,true);
});

test('legacy recovery is local read-only, copies complete original chain without writing or clearing',async()=>{
 const {readLegacyDraftRecovery,includeLegacyRecovery}=await import('../unsent-input.mjs');
 const row={id:'old-id',steps:[{board:{objects:[{text:'unsent'}]},expectedContentId:'old-content'}],submitted:{contentId:'accepted'},conflict:true};
 let reads=0;
 const store={list:async()=>{reads++;return [row];},discard:()=>assert.fail('must not delete legacy draft'),append:()=>assert.fail('must not modify legacy draft')};
 const verified={authority:'https://gas.example.invalid/exec',scope:'a'.repeat(64)},storage={getItem:()=>JSON.stringify({scope:verified.scope})};
 const recovery=await readLegacyDraftRecovery(store,verified,storage);
 assert.equal(recovery.legacyDrafts,true);assert.equal(reads,1);assert.deepEqual(recovery.legacyEntries,[row]);
 recovery.legacyEntries[0].steps[0].board.objects[0].text='copy only';
 assert.equal(row.steps[0].board.objects[0].text,'unsent');
 const ordinary=[{kind:'viewer',text:'new'}],combined=includeLegacyRecovery({list:()=>ordinary},recovery.legacyEntries);
 assert.deepEqual(combined.list(),[{kind:'legacy-text-recovery',draft:recovery.legacyEntries[0]},...ordinary]);
 assert.deepEqual(includeLegacyRecovery({list:()=>{throw Error('storage unavailable');}},recovery.legacyEntries).list(),[{kind:'legacy-text-recovery',draft:recovery.legacyEntries[0]},{held:true,unreadable:true}]);
 assert.deepEqual(await readLegacyDraftRecovery(store,verified,{getItem:()=>null}),{legacyDrafts:true,legacyEntries:[{held:true,unreadable:true,reason:'legacy scope unverified'}]});
 assert.deepEqual(await readLegacyDraftRecovery(store,{...verified,scope:'b'.repeat(64)},storage),{legacyDrafts:true,legacyEntries:[{held:true,unreadable:true,reason:'legacy scope unverified'}]});
 assert.deepEqual(await readLegacyDraftRecovery(store,{authority:verified.authority},storage),{legacyDrafts:true,legacyEntries:[{held:true,unreadable:true,reason:'legacy scope unverified'}]});
 assert.deepEqual(await readLegacyDraftRecovery(null),{legacyDrafts:false,legacyEntries:[]});
 assert.deepEqual(await readLegacyDraftRecovery({list:async()=>[]}),{legacyDrafts:false,legacyEntries:[]});
 for(const list of [async()=>{throw Error('unreadable');},async()=>null])assert.deepEqual(await readLegacyDraftRecovery({list}),{legacyDrafts:true,legacyEntries:[{held:true,unreadable:true}]});
});
