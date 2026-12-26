// Local, unsubmitted input is never a journal operation and never replayed.
// A per-tab slot avoids clobbering a different tab's unfinished text. The
// scope and generation isolate held inputs from a new authority or cutover.
export function createUnsentStore(env,verified,kind){
 const storage=env.localStorage;
 const prefix='wb-journal-input:'+verified.authority+':'+verified.scope+':'+verified.generation+':'+kind+':';
 const key=prefix+env.crypto.randomUUID();
 let saved=null;
 function save(value){
  const raw=JSON.stringify({...value,kind,generation:verified.generation,scope:verified.scope});
  storage.setItem(key,raw);if(storage.getItem(key)!==raw)throw Error('端末下書きを保存できません');
  saved=raw;return true;
 }
 function clear(){
  if(saved!==null&&storage.getItem(key)===saved)storage.removeItem(key);
  saved=null;
 }
 function list(){
  const items=[];
  for(let i=0;i<(storage.length??0);i++){
   const k=storage.key(i);if(!k?.startsWith(prefix))continue;
   const raw=storage.getItem(k);
   try{const item=JSON.parse(raw);if(item.kind===kind&&item.generation===verified.generation&&item.scope===verified.scope)items.push(item);}
   catch{items.push({kind,held:true,unreadable:true});}
  }
  return items;
 }
 return {save,clear,list};
}
export function installHeldInputViewer(document,button,output,store,active=()=>true){
 if(!button||!output)return ()=>{};
 const refresh=()=>{
  if(!active())return 0;
  let entries=[];try{entries=store.list();}catch{entries=[{held:true,unreadable:true}];}
  button.hidden=entries.length===0;if(!entries.length)output.hidden=true;
  if(!output.hidden)output.value=JSON.stringify(entries,null,2);
  return entries.length;
 };
 button.addEventListener('click',()=>{if(!active())return;output.hidden=!output.hidden;if(!output.hidden){refresh();output.focus();output.select?.();}});
 refresh();return refresh;
}

// A legacy text draft is a recovery artifact, never a unified operation.
// Read and copy only; keep every original IndexedDB record and its CAS chain.
export async function readLegacyDraftRecovery(store,verified,storage){
 if(!store)return {legacyDrafts:false,legacyEntries:[]};
 try{
  const rows=await store.list();
  if(!Array.isArray(rows))throw Error('invalid legacy draft list');
  if(!rows.length)return {legacyDrafts:false,legacyEntries:[]};
  // The old database was authority-scoped, not generation-scoped. A
  // matching previously authenticated viewer role is required before showing
  // its private content to a new session. Unknown ownership stays held.
  const marker=JSON.parse(storage?.getItem('wb-transport-legacy:'+verified?.authority)??'null');
  if(!/^[a-f0-9]{64}$/.test(verified?.scope??'')||marker?.scope!==verified.scope)
   return {legacyDrafts:true,legacyEntries:[{held:true,unreadable:true,reason:'legacy scope unverified'}]};
  return {legacyDrafts:true,legacyEntries:structuredClone(rows)};
 }catch{return {legacyDrafts:true,legacyEntries:[{held:true,unreadable:true}]};}
}
export function includeLegacyRecovery(store,legacyEntries){
 return {...store,list:()=>{
  const entries=legacyEntries.map(draft=>({kind:'legacy-text-recovery',draft}));
  try{return [...entries,...store.list()];}catch{return [...entries,{held:true,unreadable:true}];}
 }};
}
