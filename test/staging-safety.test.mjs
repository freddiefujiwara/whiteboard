import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertStagingEndpoints,assertFixtureCapacity,fixtureCleanupIds,shouldRestore,requestClass,guardedLegacyCapability} from '../e2e/staging-safety.mjs';
const id=n=>n.toString(16).padStart(64,'0');
const stage='https://script.google.com/macros/s/staging/exec';
const prod='https://script.google.com/macros/s/production/exec';
test('staging must be distinct from explicitly identified production and have exact HTTPS deployment URL',()=>{
 assert.doesNotThrow(()=>assertStagingEndpoints(stage,prod));
 for(const [a,b] of [[stage,stage],[stage,undefined],[stage+'?x=1',prod],['http://script.google.com/macros/s/staging/exec',prod],[stage,'https://example.com/exec']])
  assert.throws(()=>assertStagingEndpoints(a,b));
});
test('history capacity preflight never risks eviction of existing entries',()=>{
 const entries=Array.from({length:18},(_,i)=>({id:id(i)}));
 assert.doesNotThrow(()=>assertFixtureCapacity(entries,[id(20),id(21)]));
 assert.throws(()=>assertFixtureCapacity([...entries,{id:id(19)}],[id(20),id(21)]),/no fixtures written/);
 for(const ids of [[id(2),id(20)],[id(20),id(20)],['bad']])assert.throws(()=>assertFixtureCapacity(entries,ids));
});
test('cleanup deletes only explicitly owned fixture IDs and restore never overwrites unrelated board',()=>{
 const existing=new Set([id(1)]);
 assert.deepEqual(fixtureCleanupIds([{id:id(1)},{id:id(2)},{id:id(3)}],existing,[id(1),id(2),id(4)]),[id(2)]);
 assert.equal(shouldRestore(id(1),id(1),[id(2)]),false);
 assert.equal(shouldRestore(id(2),id(1),[id(2)]),true);
 assert.throws(()=>shouldRestore(id(3),id(1),[id(2)]),/not overwriting/);
});
test('route classifier allows only staging paths and exact stage GAS, identifies but never allows realtime',()=>{
 const stageUrl=new URL('https://freddiefujiwara.com/whiteboard/staging/');
 const realtime=new URL('https://a.ze.gs/whiteboard/');
 const classify=url=>requestClass(new URL(url),stageUrl,stage,realtime);
 assert.equal(classify(stageUrl.href+'post/?id=foo'),'stage');
 assert.equal(classify(stage),'gas');
 assert.equal(classify('https://accounts.google.com/gsi/client'),'google');
 for(const url of [realtime.href,realtime.href+'events?t=secret'])assert.equal(classify(url),'realtime');
 for(const url of [prod,stage+'?x=1','https://freddiefujiwara.com/whiteboard/','https://freddiefujiwara.com/whiteboard/staging-foo/','https://a.ze.gs/other','https://fake.com/a.ze.gs/whiteboard/'])
  assert.equal(classify(url),'unexpected');
});

test('staging CIT simulates only the exact legacy mode read, never a production call or write',()=>{
 const realtime=new URL('https://a.ze.gs/whiteboard/'),token='test-session',capability={ok:true,mode:'legacy',scope:id(3),generation:null};
 const req={url:realtime,realtime,method:'POST',body:{action:'transport_mode',token},token,capability};
 assert.deepEqual(guardedLegacyCapability(req),capability);
 for(const patch of [{url:new URL(realtime.href+'events')},{url:new URL(realtime.href+'?x=1')},{method:'GET'},{body:null},{body:{action:'publish_view',token}},{body:{action:'transport_mode',token:'wrong'}},{body:{action:'transport_mode',token,board:{}}},{capability:{...capability,mode:'unified'}},{capability:{...capability,scope:'invalid'}},{capability:{...capability,generation:id(2)}},{capability:null}])assert.equal(guardedLegacyCapability({...req,...patch}),null);
});
