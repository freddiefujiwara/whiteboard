import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertStagingEndpoints,requestClass} from '../e2e/staging-safety.mjs';
const stage='https://script.google.com/macros/s/staging/exec';
const prod='https://script.google.com/macros/s/production/exec';
test('staging must be distinct from explicitly identified production and have exact HTTPS deployment URL',()=>{
 assert.doesNotThrow(()=>assertStagingEndpoints(stage,prod));
 for(const [a,b] of [[stage,stage],[stage,undefined],[stage+'?x=1',prod],['http://script.google.com/macros/s/staging/exec',prod],[stage,'https://example.com/exec']])
  assert.throws(()=>assertStagingEndpoints(a,b));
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
