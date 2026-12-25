import {makeEntry,HISTORY_LIMIT} from './history.mjs';
import {canonicalBoard} from './board.mjs';
export const isHistoryId=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
// Match the server's validated shape, including its default values/order.
export function historyBoardJson(board){
 return JSON.stringify(canonicalBoard(board));
}
export async function historyId(board,crypto=globalThis.crypto){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(historyBoardJson(board)));
 return [...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
}
const order=(a,b)=>Number(b.rev)-Number(a.rev)||a.id.localeCompare(b.id);
export const entryId=(entry,crypto)=>entry.remoteId??historyId(entry.board,crypto);
export const editedEntryId=entry=>entry.contentId?entry.remoteId:null;
export async function findLocalHistory(store,id){
 const entries=await store.list();
 const remote=entries.find(entry=>entry.remoteId===id);if(remote)return remote;
 for(const entry of entries)if(await entryId(entry)===id)return entry;
 return null;
}
export async function checkedSnapshot(entry,id,crypto=globalThis.crypto){
 const contentId=entry?.contentId??id;
 if(entry?.id!==id||!isHistoryId(contentId)||await historyId(entry.board,crypto)!==contentId)throw Error('invalid history snapshot');
 return entry;
}
export function snapshotRecord(entry,time){
 return {...makeEntry(entry.board,entry.rev,time),remoteId:entry.id,
  ...(entry.contentId?{hash:entry.id,contentId:entry.contentId}:{}),...(entry.inserted?{inserted:true}:{})};
}
// One serialized background round, no render callbacks. Pull only missing
// snapshots, upload only missing IDs/older original revisions; the server's
// revision order is authoritative once it acknowledges an entry.
export async function syncHistoryRound(store,request,onDeleted=()=>{},onUpdated=()=>{},onProgress=()=>{}){
 const local=await store.list(), localById=new Map();
 for(const entry of local){const id=await entryId(entry);if(!localById.has(id)||entry.contentId)localById.set(id,entry);}
 const remove=async id=>{
  const localEntry=localById.get(id);
  if(localEntry){for(const entry of local)if(await entryId(entry)===id)await store.remove(entry.hash);localById.delete(id);await onDeleted(id);}
 };
 const list=async()=>{
  const result=await request('history_list',{knownIds:[...localById.keys()]});
  if(!result.ok||!Array.isArray(result.entries))throw Error('history unavailable');
  if(result.deletedIds!==undefined){
   if(!Array.isArray(result.deletedIds)||!result.deletedIds.every(id=>isHistoryId(id)&&localById.has(id)))throw Error('invalid deleted history');
   for(const id of new Set(result.deletedIds))await remove(id);
  }
  if(!result.entries.every(e=>isHistoryId(e?.id)&&(e.contentId===undefined||isHistoryId(e.contentId))))throw Error('invalid history ID');
  return result.entries;
 };
 // After a valid list, keep only matching verified cache entries. Report
 // each additional verified snapshot instead of waiting for the entire round.
 const verified=new Set();
 const report=()=>onProgress([...verified]);
 const acceptList=async remote=>{
  verified.clear();
  for(const meta of remote){
   const entry=localById.get(meta.id);
   if(entry?.remoteId===meta.id&&entry.contentId===meta.contentId)verified.add(meta.id);
  }
  await report();
 };
 const acceptSnapshot=async id=>{if(!verified.has(id)){verified.add(id);await report();}};
 let remote=await list();await acceptList(remote);const remoteById=new Map(remote.map(e=>[e.id,e]));
 const combined=new Map(remote.map(e=>[e.id,e]));
 for(const [id,entry] of localById){const prior=combined.get(id);if(!entry.contentId&&!prior?.contentId&&(!prior||Number(entry.rev)<Number(prior.rev)))combined.set(id,{id,rev:entry.rev});}
 const desired=[...combined.values()].sort(order).slice(0,HISTORY_LIMIT);
 let uploaded=false;
 for(const {id} of desired){
  const entry=localById.get(id),existing=remoteById.get(id);
  if(entry&&!entry.contentId&&!existing?.contentId&&(!existing||Number(entry.rev)<Number(existing.rev))){
   const result=await request('history_put',{rev:entry.rev,board:entry.board,...(entry.inserted?{inserted:true}:{})});
   if(!result.ok||result.entry?.id!==id)throw Error('history write failed');
   if(result.deleted===true)await remove(id);
   else uploaded=true;
  }
 }
 if(uploaded){remote=await list();await acceptList(remote);}
 const retained=new Set(remote.map(e=>e.id));
 for(const [id,entry] of localById)if(entry.contentId&&!retained.has(id))await remove(id);
 for(const meta of remote){
  const entry=localById.get(meta.id);
  if(entry&&entry.contentId===meta.contentId){
   if(entry.rev!==meta.rev||entry.remoteId!==meta.id||Boolean(entry.inserted)!==Boolean(meta.inserted)){
    const {inserted,...rest}=entry;await store.merge({...rest,rev:meta.rev,remoteId:meta.id,...(meta.inserted?{inserted:true}:{})});
   }
   if(!entry.contentId){await acceptSnapshot(meta.id);continue;}
  }else{
   const result=await request('history_get',{id:meta.id});
   if(!result.ok)throw Error('history read failed');
   const data=await checkedSnapshot(result.entry,meta.id).catch(()=>{throw Error('history read failed');});
   const record=snapshotRecord(data,Date.now());
   await store.merge(record);
   if(data.contentId||entry?.contentId)await onUpdated(record);
   if(entry?.contentId&&!data.contentId)await store.remove(entry.hash);
  }
  // Remove a cached original after the verified replacement is stored. A live
  // read on another tab can still have added the old content as a local entry.
  if(meta.contentId)for(const old of local)if(old.hash!==meta.id&&await entryId(old)===meta.id)await store.remove(old.hash);
  await acceptSnapshot(meta.id);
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
