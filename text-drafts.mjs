// Unacknowledged edits are deliberately outside whiteboard-history: the
// archive's normal sync must never publish an optimistic board as a new ID.
const request=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
export function createTextDraftStore(indexedDB,scope){
 let database;
 const open=()=>database??=new Promise((resolve,reject)=>{
  const r=indexedDB.open('whiteboard-text-drafts:'+scope,1);
  r.onupgradeneeded=()=>r.result.createObjectStore('drafts',{keyPath:'id'});
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>{database=null;reject(r.error);};
 });
 const read=async key=>{const s=(await open()).transaction('drafts','readonly').objectStore('drafts');return request(key===undefined?s.getAll():s.get(key));};
 // Read/modify/write under a single transaction even with multiple tabs.
 const mutate=async(id,change)=>{
  const db=await open();
  return new Promise((resolve,reject)=>{
   const tx=db.transaction('drafts','readwrite'),s=tx.objectStore('drafts');
   let result,error;
   tx.oncomplete=()=>resolve(result);
   tx.onabort=()=>reject(error??tx.error);
   tx.onerror=()=>reject(tx.error);
   const r=s.get(id);
   r.onsuccess=()=>{
    try{
     const next=change(r.result);
     if(next===r.result){result=false;return;}
     if(next)s.put(next);else s.delete(id);
     result=true;
    }catch(e){error=e;tx.abort();}
   };
  });
 };
 return {
  get:id=>read(id),list:()=>read(),
  append:(id,step)=>mutate(id,old=>{
   if(old&&(old.conflict||(old.steps.at(-1)??old.submitted).contentId!==step.expectedContentId))throw Error('別の画面で下書きが変更されました');
   return {...old,id,steps:[...(old?.steps??[]),step]};
  }),
  ack:(id,contentId,pending=false)=>mutate(id,old=>{
   if(old?.steps[0]?.contentId!==contentId)return old;
   const steps=old.steps.slice(1);
   // A realtime receipt still needs durable GAS confirmation. Retain the
   // last accepted content locally; newer queued edits can build upon it.
   return pending?{id,steps,submitted:old.steps[0]}:steps.length?{id,steps}:null;
  }),
  settle:(id,contentId)=>mutate(id,old=>{
   if(old?.submitted?.contentId!==contentId)return old;
   const {submitted,...rest}=old;return rest.steps.length?rest:null;
  }),
  conflict:(id,contentId,reason)=>mutate(id,old=>(old?.steps[0]??old?.submitted)?.contentId===contentId?{...old,conflict:true,...(reason?{reason}:{})}:old),
  resume:(id,contentId)=>mutate(id,old=>{
   if(old?.reason!=='history deleted'||old.steps[0]?.contentId!==contentId)return old;
   const {conflict,reason,...rest}=old;return rest;
  }),
  discard:id=>mutate(id,old=>old?.conflict?null:old),
 };
}
