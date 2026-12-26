import test from 'node:test';
import assert from 'node:assert/strict';
import {negotiateLegacyFixtureTransport,productionJournal} from '../transport-mode.mjs';
const authority='https://gas.example.invalid/exec',endpoint='https://dist.example.invalid/api';
const generation='a'.repeat(64),scope='b'.repeat(64),session={endpoint,viewToken:'v'.repeat(40),authority};
const opts={allowOfflineLegacy:true};
function setup(){
 const data=new Map(),calls=[];
 const env={window:{BOARD_ENDPOINT:authority},AbortSignal,localStorage:{
  getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)
 },fetch:async(url,o)=>{calls.push([url,JSON.parse(o.body).action]);return new Response(JSON.stringify({ok:true,mode:'legacy',generation:null,scope}));}};
 return {env,data,calls};
}
test('offline cached legacy proof is local-only; first login and all ordinary network clients still fail closed',async()=>{
 const {env,data}=setup();
 env.fetch=async()=>{throw Error('offline');};
 await assert.rejects(negotiateLegacyFixtureTransport(env,session,undefined,opts));
 const {env:online}=setup();
 const proof=await negotiateLegacyFixtureTransport(online,session);
 assert.equal(proof.mode,'legacy');
 online.fetch=env.fetch;
 const local=await negotiateLegacyFixtureTransport(online,session,undefined,opts);
 assert.equal(local.mode,'legacy-offline');
 assert.throws(()=>productionJournal(online,session,local));
 await assert.rejects(negotiateLegacyFixtureTransport(online,session));
 await assert.rejects(negotiateLegacyFixtureTransport(online,{...session,endpoint:'https://unrelated.example.invalid/api'},undefined,opts));
});
test('frozen, rejected, malformed, mismatched or already-unified mode cannot enter cached legacy controller',async()=>{
 const {env}=setup();await negotiateLegacyFixtureTransport(env,session);
 for(const r of [{ok:false,error:'forbidden'},{ok:true,mode:'frozen',generation:null,scope},{ok:true,mode:'legacy',generation:null,scope:'bad'}]){
  env.fetch=async()=>new Response(JSON.stringify(r));await assert.rejects(negotiateLegacyFixtureTransport(env,session,undefined,opts));
 }
 env.fetch=async url=>new Response(JSON.stringify(url===authority?{ok:true,mode:'legacy',generation:null,scope}:{ok:true,mode:'unified',generation,scope}));
 await assert.rejects(negotiateLegacyFixtureTransport(env,session,undefined,opts));
 env.fetch=async()=>new Response(JSON.stringify({ok:true,mode:'unified',generation,scope}));
 assert.equal((await negotiateLegacyFixtureTransport(env,session)).mode,'unified');
 env.fetch=async()=>{throw Error('offline');};
 await assert.rejects(negotiateLegacyFixtureTransport(env,session,undefined,opts));
});
test('cancelled transport fetch never uses cached legacy fallback',async()=>{
 const {env}=setup();await negotiateLegacyFixtureTransport(env,session);
 const controller=new AbortController();let started;
 const entered=new Promise(r=>started=r);
 env.fetch=async(url,o)=>new Promise((resolve,reject)=>{o.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});started();});
 const work=negotiateLegacyFixtureTransport(env,session,controller.signal,opts);
 await entered;controller.abort();await assert.rejects(work,/中止/);
});
