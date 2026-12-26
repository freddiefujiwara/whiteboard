import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {createUnifiedJournalClient} from '../unified-journal-client.mjs';
const generation='a'.repeat(64),state={generation,seq:0,records:[],tombstones:[],receipts:[]};
const digest=createHash('sha256').update(JSON.stringify(state)).digest('hex');
const response=mode=>({ok:true,generation,authority:'distributor',mode,revision:0,pendingCount:0,confirmed:{state,digest},latestId:null});
function setup({mode='unified',synthetic=false,distributionUrl='https://dist.example.invalid/api',gasUrl='https://gas.example.invalid/exec',gasMode='unified'}={}){
 const map=new Map();
 return createUnifiedJournalClient({mode,generation,distributionUrl,gasUrl,synthetic,crypto:webcrypto,token:'v'.repeat(40),storageKey:'scope',storage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)},locks:{request:(k,o,fn)=>fn({})},fetch:async url=>{
  if(url===distributionUrl)throw Error('unavailable');
  return new Response(JSON.stringify(response(gasMode)));
 }});
}
test('normal-page witnessed synthetic fallback accepts exact mode only on same-origin loopback; real HTTPS never accepts rehearsal authority',async()=>{
 const loopback={synthetic:true,distributionUrl:'http://127.0.0.1:4040/live',gasUrl:'http://127.0.0.1:4040/gas',gasMode:'staging-synthetic-witnessed'};
 assert.equal((await setup(loopback).read()).head.source,'gas');
 await assert.rejects(setup({...loopback,gasMode:'staging-isolated'}).read(),/invalid GAS projection/);
 await assert.rejects(setup({...loopback,gasUrl:'http://127.0.0.1:4041/gas'}).read(),/invalid GAS projection/);
 await assert.rejects(setup({gasMode:'staging-synthetic-witnessed'}).read(),/invalid GAS projection/);
 await assert.rejects(setup({synthetic:true,gasMode:'staging-synthetic-witnessed'}).read(),/invalid GAS projection/);
 assert.equal((await setup().read()).head.source,'gas');
 assert.throws(()=>setup({mode:'staging-isolated',gasMode:'staging-isolated'}),/explicit stage configuration required/);
});
