// Simple board history: last 20 generations in IndexedDB, deduped by hash.
export const HISTORY_LIMIT=20;
export function hashBoard(board){
 const s=JSON.stringify(board);let h=5381;
 for(let i=0;i<s.length;i++)h=((h<<5)+h+s.charCodeAt(i))>>>0;
 return h.toString(16).padStart(8,'0');
}
export function titleOf(board){
 const t=board.objects.find(o=>o.type==='text'&&o.text);
 return t?t.text.slice(0,40):'図';
}
export function makeEntry(board,rev,time){
 return {hash:hashBoard(board),rev:String(rev),time,title:titleOf(board),board};
}
export function pruneEntries(entries,limit=HISTORY_LIMIT){
 const seen=new Set(),kept=[];
 for(const e of [...entries].sort((a,b)=>Number(b.rev)-Number(a.rev)||(a.remoteId??a.hash).localeCompare(b.remoteId??b.hash)||b.time-a.time)){
  if(seen.has(e.hash))continue;
  seen.add(e.hash);kept.push(e);
  if(kept.length>=limit)break;
 }
 return kept;
}
const req=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
export function createHistoryStore(indexedDB){
 let dbPromise=null;
 const open=()=>{
  if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{
   const r=indexedDB.open('whiteboard-history',1);
   r.onupgradeneeded=()=>r.result.createObjectStore('boards',{keyPath:'hash'});
   r.onsuccess=()=>resolve(r.result);
   r.onerror=()=>reject(r.error);
  });
  return dbPromise;
 };
 const store=async mode=>(await open()).transaction('boards',mode).objectStore('boards');
 async function persist(entry,replace){
  const s=await store('readwrite'),all=await req(s.getAll());
  if(!replace&&all.some(e=>e.hash===entry.hash))return false;
  const combined=[...all.filter(e=>e.hash!==entry.hash),entry];
  const keep=new Set(pruneEntries(combined).map(e=>e.hash));
  if(keep.has(entry.hash))await req(s.put(entry));
  for(const e of all)if(!keep.has(e.hash))await req(s.delete(e.hash));
  return keep.has(entry.hash);
 }
 return {
  async list(){return pruneEntries(await req((await store('readonly')).getAll()));},
  async add(entry){return persist(entry,false);},
  async merge(entry){return persist(entry,true);},
  async remove(hash){return req((await store('readwrite')).delete(hash));},
 };
}
