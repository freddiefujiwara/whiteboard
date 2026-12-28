// Production transport negotiation. Only an authenticated gateway can choose a mode.
import {jsonPost} from './transport.mjs';
import {createUnifiedJournalClient} from './unified-journal-client.mjs';

const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const opaque=hex;
const validEndpoint=(value,page)=>{
 const u=new URL(value);
 return (u.protocol==='https:'||u.protocol==='http:'&&u.hostname==='127.0.0.1'&&page?.origin===u.origin)&&!u.username&&!u.password&&!u.search&&!u.hash;
};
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
function waitForRetry(signal){
 return new Promise((resolve,reject)=>{
  const canceled=()=>{clearTimeout(timer);reject(Error('通信を中止しました'));};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',canceled);resolve();},350);
  signal?.addEventListener('abort',canceled,{once:true});
 });
}
// One transport_mode POST, with the shared busy/transient retry budget.
function transportQuery(env,session,signal,retryTransient){
 return async function query(url,timeout,attempt=0){
  if(signal?.aborted)throw Error('通信を中止しました');
  const timed=env.AbortSignal.timeout(timeout);
  let res;
  try{res=await jsonPost(env.fetch,url,{action:'transport_mode',token:session.viewToken},{signal:signal?AbortSignal.any([signal,timed]):timed});}
  catch{/* A failed fetch leaves no response to validate. */}
  if(signal?.aborted)throw Error('通信を中止しました');
  // Share the existing busy retry budget with brief startup network failures.
  // Authenticated refusals and invalid capability data are never retried.
  if(!res||[502,503,504].includes(res.status)){
   if(!retryTransient||attempt>=2)return null;
   await waitForRetry(signal);
   return query(url,Math.min(timeout,6000),attempt+1);
  }
  const data=await res.json();
  if(signal?.aborted)throw Error('通信を中止しました');
  if(res.ok&&data?.ok===false&&data.error==='busy'&&attempt<2){
   await waitForRetry(signal);
   return query(url,timeout,attempt+1);
  }
  if(!res.ok||data?.ok!==true||!opaque(data.scope)||!['legacy','unified','frozen'].includes(data.mode)||!(data.mode==='unified'?hex(data.generation):data.generation===null))throw Error('通信方式を確認できません');
  return data;
 };
}
async function negotiateTransport(env,session,signal,{allowOfflineLegacy=false,allowLegacy=false,retryTransient=false}={}){
 const authority=env.window.BOARD_ENDPOINT,page=new URL(env.location?.href??'https://invalid.invalid/');
 if(!session?.endpoint||session.endpoint===authority||!session.viewToken||!validEndpoint(authority,page)||!validEndpoint(session.endpoint,page)||session.authority&&session.authority!==authority)throw Error('認証済み通信先を確認できません');
 const query=transportQuery(env,session,signal,retryTransient);
 const data=await query(authority,30000);
 if(!data){
  // A prior authenticated legacy session may restore DEVICE-LOCAL drafts.
  // This is not authorization to send any legacy request; recheck both
  // endpoints before network access. Explicit rejection is never fallback.
  if(allowLegacy&&allowOfflineLegacy&&!remembered(env.localStorage,authority)){
   const cached=JSON.parse(env.localStorage.getItem(legacyMarker(authority))??'null');
   if(cached?.endpoint===session.endpoint&&opaque(cached.scope))return Object.freeze({mode:'legacy-offline',authority});
  }
  throw Error('通信方式を確認できません');
 }
 if(data.mode==='frozen')throw Error('通信方式を確認できません');
 if(!allowLegacy&&data.mode!=='unified')throw Error('旧方式は終了しました。統一履歴を確認できません');
 const distributor=await query(session.endpoint,5000);
 // A verified unified GAS authority is sufficient for outage recovery. A
 // missing/unknown legacy distributor is never proof of a safe legacy writer.
 if(distributor?(distributor.mode!==data.mode||distributor.scope!==data.scope||distributor.generation!==data.generation):data.mode!=='unified')throw Error('通信方式・世代を確認できません');
 const prior=remembered(env.localStorage,authority);
 if(allowLegacy&&data.mode==='legacy'&&data.generation===null&&opaque(data.scope)&&!prior){env.localStorage.setItem(legacyMarker(authority),JSON.stringify({endpoint:session.endpoint,scope:data.scope}));const result=Object.freeze({mode:'legacy',authority});known.set(result,{endpoint:session.endpoint,viewToken:session.viewToken});return result;}
 if(data.mode!=='unified'||!hex(data.generation)||!opaque(data.scope)||prior&&(prior.generation!==data.generation||prior.scope!==data.scope))throw Error('通信方式・世代を確認できません');
 env.localStorage.setItem(marker(authority),JSON.stringify({generation:data.generation,scope:data.scope}));
 const persisted=remembered(env.localStorage,authority);
 if(persisted?.generation!==data.generation||persisted.scope!==data.scope)throw Error('通信世代を端末に保存できません');
 const synthetic=page.protocol==='http:'&&page.hostname==='127.0.0.1'&&new URL(authority).origin===page.origin&&new URL(session.endpoint).origin===page.origin;
 const result=Object.freeze({mode:'unified',authority,generation:data.generation,scope:data.scope,synthetic});known.set(result,{endpoint:session.endpoint,viewToken:session.viewToken});return result;
}
// Normal browser bootstrap cannot authorize a retired remote mode. The
// compatibility harness below remains solely for existing characterization
// tests until their legacy browser/UI fixtures have been ported.
// Startup asks the distributor first. It answers in a fraction of a second and
// checks the token and generation itself, so the figure can be drawn before the
// slow GAS round trip. The GAS authority is confirmed in the background and no
// write is allowed until it agrees (confirmTransportAuthority).
export async function negotiateProductionTransport(env,session,signal,{retryTransient=false}={}){
 const authority=env.window.BOARD_ENDPOINT,page=new URL(env.location?.href??'https://invalid.invalid/');
 if(!session?.endpoint||session.endpoint===authority||!session.viewToken||!validEndpoint(authority,page)||!validEndpoint(session.endpoint,page)||session.authority&&session.authority!==authority)throw Error('認証済み通信先を確認できません');
 const query=transportQuery(env,session,signal,retryTransient);
 const distributor=await query(session.endpoint,5000);
 // A verified unified GAS authority alone still permits outage reads.
 if(!distributor)return negotiateTransport(env,session,signal,{retryTransient});
 if(distributor.mode!=='unified'||!hex(distributor.generation)||!opaque(distributor.scope))throw Error('通信方式・世代を確認できません');
 const prior=remembered(env.localStorage,authority);
 if(prior&&(prior.generation!==distributor.generation||prior.scope!==distributor.scope))throw Error('通信方式・世代を確認できません');
 const synthetic=page.protocol==='http:'&&page.hostname==='127.0.0.1'&&new URL(authority).origin===page.origin&&new URL(session.endpoint).origin===page.origin;
 const result=Object.freeze({mode:'unified',authority,generation:distributor.generation,scope:distributor.scope,synthetic,confirmed:false});
 known.set(result,{endpoint:session.endpoint,viewToken:session.viewToken});
 return result;
}
// The GAS authority must agree with the distributor before anything is written.
// The generation marker is stored here, once both sides agree.
export async function confirmTransportAuthority(env,session,verified,signal){
 const authority=env.window.BOARD_ENDPOINT,proof=known.get(verified);
 if(!proof||proof.endpoint!==session?.endpoint||proof.viewToken!==session?.viewToken||verified?.mode!=='unified'||verified.confirmed!==false||verified.authority!==authority)throw Error('統一通信を認証できません');
 const data=await transportQuery(env,session,signal,true)(authority,30000);
 if(!data||data.mode!=='unified'||data.generation!==verified.generation||data.scope!==verified.scope)throw Error('通信方式・世代を確認できません');
 env.localStorage.setItem(marker(authority),JSON.stringify({generation:data.generation,scope:data.scope}));
 const persisted=remembered(env.localStorage,authority);
 if(persisted?.generation!==data.generation||persisted.scope!==data.scope)throw Error('通信世代を端末に保存できません');
 return Object.freeze({mode:'unified',authority,generation:verified.generation,scope:verified.scope,synthetic:verified.synthetic,confirmed:true});
}
export const negotiateLegacyFixtureTransport=(env,session,signal,opts)=>negotiateTransport(env,session,signal,{...opts,allowLegacy:true});
export function productionJournal(env,session,verified,onPending){
 const proof=known.get(verified);
 if(!proof||proof.endpoint!==session.endpoint||proof.viewToken!==session.viewToken||verified.mode!=='unified'||verified.authority!==env.window.BOARD_ENDPOINT)throw Error('統一通信を認証できません');
 const markerRecord=remembered(env.localStorage,verified.authority);
 const markerMatches=markerRecord?.generation===verified.generation&&markerRecord.scope===verified.scope;
 // A not-yet-confirmed read may run without a marker: the GAS confirmation
 // writes it. A confirmed one always needs it, and a stale one never passes.
 if(verified.confirmed===false?markerRecord&&!markerMatches:!markerMatches)throw Error('通信世代を確認できません');
 return createUnifiedJournalClient({mode:'unified',synthetic:verified.synthetic,generation:verified.generation,distributionUrl:session.endpoint,gasUrl:verified.authority,token:session.viewToken,storage:env.localStorage,storageKey:verified.authority+':'+verified.scope,locks:(env.navigator??env.window.navigator)?.locks??{request:async()=>{throw Error('端末の排他制御非対応：閲覧のみ');}},crypto:env.crypto,fetch:env.fetch,onPending});
}
