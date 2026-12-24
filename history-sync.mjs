import {makeEntry,HISTORY_LIMIT} from './history.mjs';
export const isHistoryId=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
// Match the server's validated shape, including its default values/order.
export function historyBoardJson(board){
 const {orientation}=board;
 return JSON.stringify({schema:1,demo:true,...(orientation===undefined?{}:{orientation}),objects:board.objects.map(o=>{
  const {id,type,x,y,w,h,color='#214267',text='',src}=o;
  return {id,type,x,y,w,h,color,text,...(type==='image'?{src}:{})};
 })});
}
export async function historyId(board,crypto=globalThis.crypto){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(historyBoardJson(board)));
 return [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
const order=(a,b)=>Number(b.rev)-Number(a.rev)||a.id.localeCompare(b.id);
export async function findLocalHistory(store,id){
 for(const entry of await store.list())if(await historyId(entry.board)===id)return entry;
 return null;
}
// One serialized background round, no render callbacks. Pull only missing
// snapshots, upload only missing IDs/older original revisions; the server's
// revision order is authoritative once it acknowledges an entry.
export async function syncHistoryRound(store,request,onDeleted=()=>{}){
 const local=await store.list(), localById=new Map();
 for(const entry of local){const id=await historyId(entry.board);if(!localById.has(id))localById.set(id,entry);}
 const remove=async id=>{
  const localEntry=localById.get(id);
  if(localEntry){await store.remove(localEntry.hash);localById.delete(id);await onDeleted(id);}
 };
 const list=async()=>{
  const result=await request('history_list',{knownIds:[...localById.keys()]});
  if(!result.ok||!Array.isArray(result.entries))throw Error('history unavailable');
  if(result.deletedIds!==undefined){
   if(!Array.isArray(result.deletedIds)||!result.deletedIds.every(id=>isHistoryId(id)&&localById.has(id)))throw Error('invalid deleted history');
   for(const id of new Set(result.deletedIds))await remove(id);
  }
  return result.entries;
 };
 let remote=await list();const remoteById=new Map(remote.map(e=>[e.id,e]));
 const combined=new Map(remote.map(e=>[e.id,e]));
 for(const [id,entry] of localById){const prior=combined.get(id);if(!prior||Number(entry.rev)<Number(prior.rev))combined.set(id,{id,rev:entry.rev});}
 const desired=[...combined.values()].sort(order).slice(0,HISTORY_LIMIT);
 let uploaded=false;
 for(const {id} of desired){
  const entry=localById.get(id),existing=remoteById.get(id);
  if(entry&&(!existing||Number(entry.rev)<Number(existing.rev))){
   const result=await request('history_put',{rev:entry.rev,board:entry.board,...(entry.inserted?{inserted:true}:{})});
   if(!result.ok||result.entry?.id!==id)throw Error('history write failed');
   if(result.deleted===true)await remove(id);
   else uploaded=true;
  }
 }
 if(uploaded)remote=await list();
 for(const meta of remote){
  if(!isHistoryId(meta.id))throw Error('invalid history ID');
  const entry=localById.get(meta.id);
  if(entry){if(entry.rev!==meta.rev||entry.remoteId!==meta.id||Boolean(entry.inserted)!==Boolean(meta.inserted))await store.merge({...entry,rev:meta.rev,remoteId:meta.id,...(meta.inserted?{inserted:true}:{})});continue;}
  const result=await request('history_get',{id:meta.id});
  if(!result.ok||result.entry?.id!==meta.id||await historyId(result.entry.board)!==meta.id)throw Error('history read failed');
  await store.merge({...makeEntry(result.entry.board,result.entry.rev,Date.now()),remoteId:meta.id,...(meta.inserted||result.entry.inserted?{inserted:true}:{})});
 }
 return remote;
}
export function boardRoute(location){
 const base=location.pathname.startsWith('/whiteboard/staging/')?'/whiteboard/staging/':'/whiteboard/';
 const pathId=location.pathname.slice(base.length);
 const candidate=new URLSearchParams(location.search).get('id')||pathId;
 return {base,id:isHistoryId(candidate)?candidate:null};
}
export function individualBoardUrl(location,id){
 if(!isHistoryId(id))throw Error('invalid history ID');
 return new URL(boardRoute(location).base+id,location.href).href;
}
