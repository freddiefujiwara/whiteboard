import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createBusyRetry} from '../e2e/staging-mutation.mjs';
const busy={ok:false,error:'busy'};
const payload={action:'synthetic-test'};
test('explicit busy permits one identical retry after a short delay, once per CIT',async()=>{
 const trace=[];let calls=0;
 const retry=createBusyRetry({delay:n=>trace.push(n),onBusy:(...label)=>trace.push(label)});
 const send=async body=>{assert.equal(body,payload);return ++calls===2?{ok:true}:busy;};
 assert.deepEqual(await retry(send,payload,'history_put','repeat A'),{ok:true});
 assert.deepEqual(trace,[['history_put','repeat A'],450]);
 assert.equal(await retry(send,payload,'staging board save','repeat A'),busy);
 assert.equal(calls,3);
});
test('persistent busy is left visible after retry; negative or ambiguous responses are never retried',async()=>{
 let calls=0;
 const retry=createBusyRetry({delay:()=>{}});
 assert.equal(await retry(async()=>{calls++;return busy;},payload),busy);assert.equal(calls,2);
 for(const result of [{ok:false,error:'forbidden'},null,{error:'busy'},{ok:0,error:'busy'},{ok:false,error:'invalid request'},{ok:false,error:'unknown'},{ok:true,error:'busy'}]){
  const once=createBusyRetry({delay:()=>assert.fail('must not delay')});let n=0;
  assert.equal(await once(async()=>{n++;return result;},payload),result);assert.equal(n,1);
 }
});
test('communication failure before or after a known busy is never replayed',async()=>{
 const lost=new Error('simulated unknown outcome');
 for(const before of [false,true]){
  let n=0;
  const once=createBusyRetry({delay:()=>{}});
  await assert.rejects(()=>once(async()=>{if(++n===1&&before)return busy;throw lost;},payload),e=>e===lost);
  assert.equal(n,before?2:1);
 }
});
