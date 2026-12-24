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
 for(const e of [...entries].sort((a,b)=>Number(b.rev)-Number(a.rev)||b.time-a.time)){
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
 return {
  async list(){return pruneEntries(await req((await store('readonly')).getAll()));},
  async add(entry){
   const s=await store('readwrite');
   const all=await req(s.getAll());
   if(all.some(e=>e.hash===entry.hash))return false;
   await req(s.put(entry));
   const keep=new Set(pruneEntries([...all,entry]).map(e=>e.hash));
   for(const e of all)if(!keep.has(e.hash))await req(s.delete(e.hash));
   return true;
  },
 };
}
