// Production transport negotiation. Only an authenticated gateway can choose a mode.
import {jsonPost} from './transport.mjs';
import {createUnifiedJournalClient} from './unified-stage-client.mjs';

const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const opaque=hex;
const validEndpoint=(value,page)=>{
 const u=new URL(value);
 return (u.protocol==='https:'||u.protocol==='http:'&&u.hostname==='127.0.0.1'&&page?.origin===u.origin)&&!u.username&&!u.password&&!u.search&&!u.hash;
};
const busy=Symbol('transport busy');
const unavailable=()=>Error('通信方式を確認できません');
function waitForTransportRetry(ms,signal){
 return new Promise((resolve,reject)=>{
  const canceled=()=>{clearTimeout(timer);reject(Error('通信を中止しました'));};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',canceled);resolve();},ms);
  signal?.addEventListener('abort',canceled,{once:true});
 });
}
const known=new WeakMap();
const marker=authority=>'wb-transport-authority:'+authority;
const legacyMarker=authority=>'wb-transport-legacy:'+authority;
const remembered=(storage,authority)=>{
 const raw=storage.getItem(marker(authority));
 if(raw===null)return null;
 const saved=JSON.parse(raw);
 if(!hex(saved?.generation)||!opaque(saved.scope))throw Error('保存された通信世代を確認できません');
 return saved;
};
export async function negotiateProductionTransport(env,session,signal,{allowOfflineLegacy=false,retryTransient=false}={}){
 const authority=env.window.BOARD_ENDPOINT,page=new URL(env.location?.href??'https://invalid.invalid/');
 if(!session?.endpoint||session.endpoint===authority||!session.viewToken||!validEndpoint(authority,page)||!validEndpoint(session.endpoint,page)||session.authority&&session.authority!==authority)throw Error('認証済み通信先を確認できません');
 async function probe(url,timeout){
  const timed=env.AbortSignal.timeout(timeout);
  let res;
  try{res=await jsonPost(env.fetch,url,{action:'transport_mode',token:session.viewToken},{signal:signal?AbortSignal.any([signal,timed]):timed});}
  catch(e){if(signal?.aborted)throw Error('通信を中止しました');return null;}
  if([502,503,504].includes(res.status))return null;
  const data=await res.json();
  if(signal?.aborted)throw Error('通信を中止しました');
  if(res.ok&&data?.ok===false&&data.error==='busy')return busy;
  if(!res.ok||data?.ok!==true||!opaque(data.scope)||!['legacy','unified','frozen'].includes(data.mode)||!(data.mode==='unified'?hex(data.generation):data.generation===null))throw unavailable();
  return data;
 }
 async function query(url,timeout){
  let result=await probe(url,timeout);
  if(retryTransient){
   // Retry read-only mode checks, never an authenticated refusal or a write.
   for(const delay of [400,1100]){
    if(result!==null&&result!==busy)break;
    signal?.throwIfAborted();
    await waitForTransportRetry(delay,signal);
    result=await probe(url,Math.min(timeout,6000));
   }
  }
  // A server that returned busy did respond: it is not an offline proof.
  if(result===busy)throw unavailable();
  return result;
 }
 const data=await query(authority,30000);
 if(!data){
  // A prior authenticated legacy session may restore DEVICE-LOCAL drafts.
  // This is not authorization to send any legacy request; recheck both
  // endpoints before network access. Explicit rejection is never fallback.
  if(allowOfflineLegacy&&!remembered(env.localStorage,authority)){
   const cached=JSON.parse(env.localStorage.getItem(legacyMarker(authority))??'null');
   if(cached?.endpoint===session.endpoint&&opaque(cached.scope))return Object.freeze({mode:'legacy-offline',authority});
  }
  throw Error('通信方式を確認できません');
 }
 if(data.mode==='frozen')throw Error('通信方式を確認できません');
 const distributor=await query(session.endpoint,5000);
 // A verified unified GAS authority is sufficient for outage recovery. A
 // missing/unknown legacy distributor is never proof of a safe legacy writer.
 if(distributor?(distributor.mode!==data.mode||distributor.scope!==data.scope||distributor.generation!==data.generation):data.mode!=='unified')throw Error('通信方式・世代を確認できません');
 const prior=remembered(env.localStorage,authority);
 if(data.mode==='legacy'&&data.generation===null&&opaque(data.scope)&&!prior){env.localStorage.setItem(legacyMarker(authority),JSON.stringify({endpoint:session.endpoint,scope:data.scope}));const result=Object.freeze({mode:'legacy',authority});known.set(result,{endpoint:session.endpoint,viewToken:session.viewToken});return result;}
 if(data.mode!=='unified'||!hex(data.generation)||!opaque(data.scope)||prior&&(prior.generation!==data.generation||prior.scope!==data.scope))throw Error('通信方式・世代を確認できません');
 env.localStorage.setItem(marker(authority),JSON.stringify({generation:data.generation,scope:data.scope}));
 const persisted=remembered(env.localStorage,authority);
 if(persisted?.generation!==data.generation||persisted.scope!==data.scope)throw Error('通信世代を端末に保存できません');
 const synthetic=page.protocol==='http:'&&page.hostname==='127.0.0.1'&&new URL(authority).origin===page.origin&&new URL(session.endpoint).origin===page.origin;
 const result=Object.freeze({mode:'unified',authority,generation:data.generation,scope:data.scope,synthetic});known.set(result,{endpoint:session.endpoint,viewToken:session.viewToken});return result;
}
export function productionJournal(env,session,verified,onPending){
 const proof=known.get(verified);
 if(!proof||proof.endpoint!==session.endpoint||proof.viewToken!==session.viewToken||verified.mode!=='unified'||verified.authority!==env.window.BOARD_ENDPOINT)throw Error('統一通信を認証できません');
 const markerRecord=remembered(env.localStorage,verified.authority);
 if(markerRecord?.generation!==verified.generation||markerRecord.scope!==verified.scope)throw Error('通信世代を確認できません');
 return createUnifiedJournalClient({mode:'unified',synthetic:verified.synthetic,generation:verified.generation,distributionUrl:session.endpoint,gasUrl:verified.authority,token:session.viewToken,storage:env.localStorage,storageKey:verified.authority+':'+verified.scope,locks:(env.navigator??env.window.navigator)?.locks??{request:async()=>{throw Error('端末の排他制御非対応：閲覧のみ');}},crypto:env.crypto,fetch:env.fetch,onPending});
}
