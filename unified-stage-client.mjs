// Isolated staging only. This transport is intentionally not used by the
// legacy viewer/post entry points, and accepts only scoped viewer credentials.
const idOK=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuidOK=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x);
const counter=x=>Number.isSafeInteger(x)&&x>=0;
const copy=structuredClone;
const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const fields={publish:['board','evictId'],insert:['board'],edit:['board','expectedVersion'],delete:['expectedVersion']};
const validRecords=rows=>Array.isArray(rows)&&rows.length<=20&&rows.every(r=>r&&idOK(r.id)&&idOK(r.contentId)&&counter(r.version)&&r.version>0&&counter(r.order)&&r.order>0)&&new Set(rows.map(r=>r.id)).size===rows.length&&rows.every((r,i)=>i===0||rows[i-1].order<r.order||rows[i-1].order===r.order&&rows[i-1].id>r.id);
const tail=rows=>rows.at(-1)?.id??null;
const validOp=(op,generation)=>op&&op.generation===generation&&uuidOK(op.opId)&&counter(op.expectedSeq)&&idOK(op.expectedDigest)&&idOK(op.id)&&Object.hasOwn(fields,op.type)&&Object.keys(op).length===6+fields[op.type].length&&fields[op.type].every(k=>Object.hasOwn(op,k))&&(op.type==='publish'?(op.evictId===null||idOK(op.evictId)):op.type==='insert'||counter(op.expectedVersion)&&op.expectedVersion>0);
class Unavailable extends Error {}
class Rejected extends Error {}
function active(signal){if(signal?.aborted)throw new Unavailable('stage transport unavailable');}
function endpoint(raw,synthetic){
 const u=new URL(raw);
 if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||synthetic&&u.protocol==='http:'&&u.hostname==='127.0.0.1'))throw Error('invalid stage endpoint');
 return u;
}
// The caller supplies a stage-scoped opaque storage key and synchronous
// durable storage (e.g. localStorage). Never place credentials into storage.
// One unresolved operation per scope; retry never rebuilds the CAS base.
// The Web Locks API is required for atomic cross-tab ownership of each
// persistent scope. A browser without Web Locks refuses staging activation.
export function createUnifiedStageClient(options){
 if(options?.mode!=='staging-isolated')throw Error('explicit stage configuration required');
 return createUnifiedJournalClient(options);
}
export function createUnifiedJournalClient({mode,generation,distributionUrl,gasUrl,token,storage,storageKey,fetch=globalThis.fetch,crypto=globalThis.crypto,timeoutMs=5000,gasTimeoutMs=90000,onPending=()=>{},synthetic=false,locks=globalThis.navigator?.locks}){
 if(!['staging-isolated','unified'].includes(mode)||!idOK(generation)||typeof token!=='string'||token.length<32||typeof storageKey!=='string'||!storageKey||!storage||!crypto||typeof locks?.request!=='function'||!counter(timeoutMs)||timeoutMs===0||!counter(gasTimeoutMs)||gasTimeoutMs<5000||gasTimeoutMs>90000||typeof onPending!=='function')throw Error('explicit stage configuration required');
 const dist=endpoint(distributionUrl,synthetic),gas=endpoint(gasUrl,synthetic);
 if(dist.href===gas.href)throw Error('separate stage endpoints required');
 // Normal-page rehearsal uses explicit same-origin loopback only. A real
 // HTTPS deployment must never accept a synthetic GAS projection mode.
 const syntheticWitness=mode==='unified'&&synthetic&&dist.protocol==='http:'&&gas.origin===dist.origin;
 const key='wb-unified:'+generation+':'+storageKey;
 let head=null,selected=null,displayCursor=null;
 const exclusive=fn=>mode==='unified'?locks.request(key,{mode:'exclusive',signal:AbortSignal.timeout(timeoutMs)},fn):locks.request(key,{mode:'exclusive',ifAvailable:true},lock=>{if(!lock)throw Error('operation in progress');return fn();});
 function load(){const raw=storage.getItem(key);if(raw===null)return null;const d=JSON.parse(raw);if(!validOp(d.op,generation)||!['local','pending','conflict','committed'].includes(d.status))throw Error('invalid local pending operation');return d;}
 function changed(d){try{onPending(copy(d));}catch{}}
 function save(d){storage.setItem(key,JSON.stringify(d));if(JSON.stringify(load())!==JSON.stringify(d))throw Error('local operation not durable');changed(d);}
 function status(){return {head:copy(head),selectedId:selected??head?.latestId??null,displayCursor,pending:copy(load())};}
 async function rpc(url,body,cancel){
  const timeout=AbortSignal.timeout(url===gas?gasTimeoutMs:timeoutMs);
  const signal=cancel?AbortSignal.any([cancel,timeout]):timeout;
  active(signal);
  let r,data;
  try{r=await fetch(url.href,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},credentials:'omit',cache:'no-store',body:JSON.stringify({...body,...(mode==='unified'?{generation}:{}),token}),signal});}
  catch(e){throw new Unavailable('stage transport unavailable',{cause:e});}
  try{data=await r.json();}catch(e){if(r.status>=400&&r.status<500)throw new Rejected('stage request rejected');throw new Unavailable('stage transport unavailable',{cause:e});}
  active(signal);
  if(data?.ok!==true){
   if(!r.ok&&r.status>=500)throw new Unavailable('stage transport unavailable');
   throw new Rejected(typeof data?.error==='string'?data.error:'stage request rejected');
  }
  if(!r.ok)throw new Unavailable('stage transport unavailable');
  if(mode==='unified'&&data.generation!==generation)throw new Rejected('transport generation changed');
  return data;
 }
 function acceptHead(x,source){
  if(x.generation!==generation||!counter(x.seq)||!idOK(x.digest)||!validRecords(x.records)||x.latestId!==tail(x.records))throw Error('invalid stage snapshot');
  const latest=x.records.at(-1);
  if(latest?x.id!==latest.id||x.contentId!==latest.contentId||!x.board:x.id!==null||x.board!==null)throw Error('invalid latest board');
  if(head&&x.seq<head.seq){if(source==='gas')return false;throw Error('stage sequence rollback');}
  if(head&&x.seq===head.seq&&x.digest!==head.digest)throw Error('stage digest mismatch');
  head={generation,seq:x.seq,digest:x.digest,records:copy(x.records),latestId:x.latestId,board:copy(x.board),source,pendingCount:x.pendingCount??0,blocked:x.blocked??null};
  if(selected&&!x.records.some(r=>r.id===selected))selected=null;
  return true;
 }
 async function gasRead(cancel){
  const r=await rpc(gas,{action:'journal_pending_read',generation},cancel);
  const s=r.confirmed?.state;
  if(r.generation!==generation||r.authority!=='distributor'||(r.mode!==mode&&!(syntheticWitness&&r.mode==='staging-synthetic-witnessed'))||!counter(r.revision)||!counter(r.pendingCount)||s?.generation!==generation||!Array.isArray(s.receipts)||s.receipts.length!==s.seq||!validRecords(s.records))throw Error('invalid GAS projection');
  const digest=hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(s))));
  if(r.confirmed.digest!==digest)throw Error('invalid GAS projection digest');
  active(cancel);
  const last=s.records.at(-1);
  acceptHead({generation,seq:s.seq,digest,records:s.records,latestId:r.latestId,id:last?.id??null,contentId:last?.contentId??null,board:last?.board??null,pendingCount:r.pendingCount,blocked:r.blocked},'gas');
  return r;
 }
 function display(data){
  if(data?.action!=='show_history'||mode==='unified'&&data.generation!==generation||!counter(data.cursor)||!idOK(data.id)||!head?.records.some(r=>r.id===data.id))return false;
  if(displayCursor!==null&&data.cursor<=displayCursor)return false;
  displayCursor=data.cursor;selected=data.id===head.latestId?null:data.id;return true;
 }
 // During a slow GAS request, a recovered distributor can answer immediately.
 // Only a short one-at-a-time probe is in flight; losing results never write
 // pending storage, and their abort signal prevents a subsequent GAS accept.
 async function withRecovery(fallback,probe,cancel){
  active(cancel);
  const gasCancel=new AbortController(),probeCancel=new AbortController();
  const gasSignal=cancel?AbortSignal.any([cancel,gasCancel.signal]):gasCancel.signal;
  const probeSignal=cancel?AbortSignal.any([cancel,probeCancel.signal]):probeCancel.signal;
  let timer,finished=false;
  const recovery=new Promise((resolve,reject)=>{
   function schedule(){if(!finished)timer=setTimeout(check,Math.min(timeoutMs,4000));}
   async function check(){
    try{const result=await probe(probeSignal);if(result!==null)resolve(result);else schedule();}
    catch(e){if(e instanceof Unavailable)schedule();else reject(e);}
   }
   schedule();
  });
  try{return await Promise.race([fallback(gasSignal),recovery]);}
  finally{finished=true;clearTimeout(timer);gasCancel.abort();probeCancel.abort();}
 }
 async function distributionRead(cancel){
  const r=await rpc(dist,{action:'journal_read_view',...(displayCursor===null?{}:{displayAfter:displayCursor})},cancel);
  if(r.unified!==true||!counter(r.displayCursor))throw Error('invalid distributor snapshot');
  acceptHead(r,'distribution');
  if(displayCursor===null)displayCursor=r.displayCursor;else if(r.display)display(r.display);
  return status();
 }
 async function read(cancel){
  try{return await distributionRead(cancel);}
  catch(e){active(cancel);if(!(e instanceof Unavailable))throw e;}
  return withRecovery(async signal=>{await gasRead(signal);return status();},distributionRead,cancel);
 }
 async function history(id,cancel){
  if(!idOK(id))throw Error('invalid board id');
  async function distributionHistory(cancel){
   const r=await rpc(dist,{action:'history_get',id},cancel);
   if(r.generation!==generation||r.entry?.id!==id||!counter(r.seq)||!idOK(r.digest)||!validRecords([r.entry])||!r.entry.board)throw Error('invalid history response');
   return copy(r.entry);
  }
  try{return await distributionHistory(cancel);}
  catch(e){active(cancel);if(!(e instanceof Unavailable))throw e;}
  return withRecovery(async cancel=>{
   const r=await gasRead(cancel);
   if(head.seq!==r.confirmed.state.seq||head.digest!==r.confirmed.digest)throw Error('GAS projection behind confirmed head');
   const item=r.confirmed.state.records.find(x=>x.id===id);if(!item)throw Error('not found');return copy(item);
  },distributionHistory,cancel);
 }
 function prepare(type,{id,board,expectedVersion,evictId}={}){
  if(!head||!Object.hasOwn(fields,type)||load())throw Error('read confirmed history and settle existing operation first');
  const op={generation,opId:crypto.randomUUID(),expectedSeq:head.seq,expectedDigest:head.digest,type,id:id??hex(crypto.getRandomValues(new Uint8Array(32)))};
  if(type==='edit'||type==='delete'){
   const record=head.records.find(r=>r.id===id);if(!record||expectedVersion!==record.version)throw Error('record conflict');
   op.expectedVersion=expectedVersion;
  }
  if(type!=='delete')op.board=copy(board);
  if(type==='publish'){
   const expected=head.records.length===20?head.records[0].id:null;
   if((evictId??null)!==expected)throw Error('explicit oldest eviction required');
   op.evictId=expected;
  }
  if(type==='insert'&&head.records.length===20)throw Error('history capacity');
  if(!validOp(op,generation)||type!=='delete'&&(!op.board||typeof op.board!=='object'))throw Error('invalid operation');
  return copy(op);
 }
 async function receipt(op,r){
  const fingerprint=hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(stable(op)))));
  if(r?.opId!==op.opId||r.id!==op.id||r.seq!==op.expectedSeq+1||r.fingerprint!==fingerprint||r.evictedId!==(op.type==='publish'?op.evictId:null))throw Error('invalid commit receipt');
 }
 async function confirmedResult(d,r,digest){
  if(!idOK(digest))throw Error('invalid committed digest');
  await receipt(d.op,r);
  return {op:d.op,status:'committed',receipt:copy(r),committedDigest:digest};
 }
 async function distributionAttempt(d,cancel){
  try{
   const r=await rpc(dist,{action:'journal_apply',op:d.op},cancel);
   if(r.generation!==generation||!counter(r.seq)||r.seq<d.op.expectedSeq+1||!idOK(r.digest))throw Error('invalid distributor receipt envelope');
   return await confirmedResult(d,r.receipt,r.committedDigest);
  }catch(e){
   if(e instanceof Rejected){
    if(['pending recovery','writer stopped','pending conflict'].includes(e.message))return {op:d.op,status:d.status==='pending'?'pending':'local',reason:e.message};
    return {op:d.op,status:'conflict',reason:e.message};
   }
   throw e;
  }
 }
 async function fallbackAttempt(d,cancel){
  try{
   const r=await gasRead(cancel);
   const projected=r.confirmed.state;
   if(projected.seq>=d.op.expectedSeq&&!projected.receipts.some(x=>x.opId===d.op.opId)&&(projected.seq>d.op.expectedSeq||r.confirmed.digest!==d.op.expectedDigest))return {op:d.op,status:'conflict',reason:'snapshot conflict'};
   // A newer confirmed GAS snapshot with this exact receipt can settle a
   // lost response by retrying the same op; never synthesize receipt digest.
   active(cancel);
   const accepted=await rpc(gas,{action:'journal_pending_accept',generation,op:d.op,expectedRevision:r.revision},cancel);
   if(accepted.generation!==generation||typeof accepted.pending!=='boolean')throw Error('invalid fallback acknowledgement');
   if(!accepted.pending)return await confirmedResult(d,accepted.receipt,accepted.digest);
   return {op:d.op,status:'pending'};
  }catch(e){
   if(e instanceof Rejected&&e.message!=='fallback queue conflict')return {op:d.op,status:'conflict',reason:e.message};
   if(e instanceof Unavailable||e instanceof Rejected)return copy(load());
   throw e;
  }
 }
 async function attempt(d){
  // A durable committed result remains available until the UI explicitly
  // acknowledges it; reloading cannot mistake it for an unsent draft.
  if(d.status==='committed')return copy(d);
  let next;
  try{next=await distributionAttempt(d);}
  catch(e){
   if(!(e instanceof Unavailable))throw e;
   if(d.op.type==='insert')return copy(load()); // GAS fallback does not support insert.
   next=await withRecovery(cancel=>fallbackAttempt(d,cancel),async cancel=>{
    const result=await distributionAttempt(d,cancel);
    return result.status==='committed'||result.status==='conflict'?result:null;
   });
  }
  save(next);return copy(next);
 }
 async function submit(op){
  const exact=copy(op);
  return exclusive(()=>{
   if(load()||!validOp(exact,generation)||!head||exact.expectedSeq!==head.seq||exact.expectedDigest!==head.digest)throw Error('operation not ready');
   const d={op:exact,status:'local'};save(d);return attempt(d);
  });
 }
 async function retry(){
  return exclusive(()=>{const d=load();return d?attempt(d):null;});
 }
 async function acknowledge(opId){
  return exclusive(()=>{const d=load();if(mode==='unified'&&d===null){changed(null);return;}if(d?.status!=='committed'||d.op.opId!==opId)throw Error('no matching confirmed receipt');storage.removeItem(key);if(load()!==null)throw Error('local receipt not cleared');changed(null);});
 }
 async function show(id){
  if(!head?.records.some(r=>r.id===id))throw Error('not found');
  const r=await rpc(dist,{action:'show_history',id});if(!display(r)&&selected!==id&&id!==head.latestId)throw Error('invalid display acknowledgement');return status();
 }
 // SSE is only a hint to refresh complete ordered metadata. It must never
 // be treated as full snapshot data nor advance durable operation receipts.
 async function onEvent(event,cancel){
  active(cancel);
  if(mode==='unified'&&event?.generation!==generation)return read(cancel);
  if(event?.action==='show_history'){if(!head?.records.some(r=>r.id===event.id))await read(cancel);active(cancel);display(event);return status();}
  return read(cancel);
 }
 function eventsUrl(){const u=new URL(dist);u.pathname=u.pathname.replace(/\/$/,'')+'/events';u.searchParams.set('t',token);if(mode==='unified')u.searchParams.set('g',generation);return u.href;}
 return {status,read,history,prepare,submit,retry,acknowledge,show,onEvent,eventsUrl};
}
