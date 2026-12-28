import test from 'node:test';
import assert from 'node:assert/strict';
import {negotiateProductionTransport,productionJournal} from '../transport-mode.mjs';
import {webcrypto} from 'node:crypto';
const authority='https://gas.example.invalid/exec',endpoint='https://dist.example.invalid/api',scope='b'.repeat(64),generation='a'.repeat(64);
const session={endpoint,authority,viewToken:'v'.repeat(40)};
function setup(payload){
 const calls=[],map=new Map(),env={window:{BOARD_ENDPOINT:authority,navigator:{locks:{request:async(k,o,fn)=>fn({})}}},AbortSignal,crypto:webcrypto,localStorage:{getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)},fetch:async(url,o)=>{calls.push([url,JSON.parse(o.body)]);return new Response(JSON.stringify(payload));}};
 return {calls,map,env};
}
test('normal production bootstrap explicitly refuses retired remote or cached legacy without touching storage',async()=>{
 const f=setup({ok:true,mode:'legacy',generation:null,scope});
 f.map.set('wb-transport-legacy:'+authority,JSON.stringify({endpoint,scope}));
 const before=[...f.map];
 await assert.rejects(negotiateProductionTransport(f.env,session),/通信方式/);
 assert.deepEqual(f.calls,[[endpoint,{action:'transport_mode',token:session.viewToken}]]);assert.deepEqual([...f.map],before);
 f.env.fetch=async()=>{throw Error('offline');};
 await assert.rejects(negotiateProductionTransport(f.env,session,undefined,{allowOfflineLegacy:true}),/通信方式/);
 assert.deepEqual([...f.map],before);
 const gas=setup({ok:true,mode:'legacy',generation:null,scope});const seen=[];
 gas.env.fetch=async url=>{seen.push(url);if(url===endpoint)throw Error('offline');return new Response(JSON.stringify({ok:true,mode:'legacy',generation:null,scope}));};
 await assert.rejects(negotiateProductionTransport(gas.env,session),/旧方式は終了/);
 assert.deepEqual(seen,[endpoint,authority]);
 assert.deepEqual([...gas.map],[]);
});
test('normal production bootstrap still permits only verified unified generation and confirmed GAS fallback',async()=>{
 const f=setup({ok:true,mode:'unified',generation,scope});
 const proof=await negotiateProductionTransport(f.env,session);
 assert.equal(proof.mode,'unified');assert.equal(proof.generation,generation);assert.equal(proof.confirmed,false);
 assert.match(productionJournal(f.env,session,proof).eventsUrl(),/g=a{64}/);
 // Only the distributor is asked before the figure can be drawn; the GAS
 // authority is confirmed separately and the generation is stored then.
 assert.deepEqual(f.calls.map(([url])=>url),[endpoint]);assert.deepEqual([...f.map],[]);
 const g=setup({ok:true,mode:'unified',generation,scope});
 g.env.fetch=async url=>{if(url===endpoint)throw Error('offline');return new Response(JSON.stringify({ok:true,mode:'unified',generation,scope}));};
 assert.equal((await negotiateProductionTransport(g.env,session)).generation,generation);
 g.env.fetch=async()=>new Response(JSON.stringify({ok:true,mode:'frozen',generation:null,scope}));
 await assert.rejects(negotiateProductionTransport(g.env,session));
});
