import {makeEntry} from './history.mjs';
import {historyId,syncHistoryRound,findLocalHistory,checkedSnapshot,snapshotRecord,editedEntryId} from './history-sync.mjs';
import {historyTimeline,sameBoard,showHistoryArrows,sharedHistoryChoices,STATUS} from './viewer-history.mjs';
import {reconcileFallback,readHistory} from './post-transport.mjs';
import {jsonPost} from '../../transport.mjs';
import {realtimeUrl,readView} from './viewer-live.mjs';

// Boards this device has seen, kept in IndexedDB, and the arrows over them.
export function installLocalHistory(app){
 const {ui,view,historyStore:store}=app;
 let writes=Promise.resolve();
 app.historySaved=()=>writes;
 app.saveHistory=(board,revision)=>{
  if(store)writes=writes.then(()=>store.add(makeEntry(board,revision,Date.now()))).catch(()=>{});
  app.scheduleArchive();
 };
 app.acceptInsert=j=>{
  if(!j.board||!Number.isSafeInteger(Number(j.rev)))return;
  view.lastInsertRev=Math.max(view.lastInsertRev,Number(j.rev));
  if(store)writes=writes.then(()=>store.merge({...makeEntry(j.board,j.rev,Date.now()),inserted:true})).then(()=>app.refreshArrows()).catch(()=>{});
  app.scheduleArchive();
 };
 app.refreshArrows=async()=>{
  const stored=store?await store.list().catch(()=>[]):[];
  const board=view.liveBoard,liveId=board&&stored.some(e=>e.contentId)?await historyId(board).catch(()=>null):null;
  const knownLiveId=view.liveBoard===board?liveId:null;
  const {entries,index,liveEntry}=historyTimeline(stored,view.liveBoard,view.currentBoard,view.rev,view.currentArchiveId,knownLiveId);
  view.entries=entries;view.index=index;view.liveEntry=liveEntry;
  showHistoryArrows(ui.prev,ui.next,entries,index);
  // Resolve the live ID after updating local controls, but do not publish
  // an intermediate empty list that would close an open shared picker.
  // A newer draw invalidates this asynchronous thumbnail candidate.
  if(!liveId&&board&&app.historyEnabled&&view.liveBoard===board){
   const id=await historyId(board,app.env.crypto).catch(()=>null);
   if(view.entries!==entries||view.liveBoard!==board)return;
   view.sharedChoices=sharedHistoryChoices(entries,liveEntry,id,view.sharedArchiveIds);
  }else view.sharedChoices=sharedHistoryChoices(entries,liveEntry,knownLiveId,view.sharedArchiveIds);
  app.refreshSharedPicker?.();
 };
}

// Shared history on GAS: background sync, single snapshots and fallback posts.
export function installArchive(app){
 const {io,view,address}=app;
 let timer=null,syncing=false,refreshRequested=false;
 app.historyRequest=async(action,params,realtimeOnly=false)=>{
  if(action==='history_list'||action==='history_get'||action==='history_prepare_edit'||action==='history_restore_info'||action==='history_restore_live')return readHistory({fetch:io.fetch,AbortSignal:io.AbortSignal,gateway:io.window.BOARD_ENDPOINT,session:view.realtime,body:{action,token:view.realtime.viewToken,...params},realtimeOnly});
  const r=await jsonPost(io.fetch,io.window.BOARD_ENDPOINT,{action,token:view.realtime.viewToken,...params},{signal:io.AbortSignal.timeout(15000)});
  if(!r.ok)throw Error('history unavailable');return r.json();
 };
 app.scheduleArchive=(ms=1000)=>{
  if(!app.historyEnabled||!view.linked||io.document.hidden||timer!==null||syncing)return;
  timer=io.setTimeout(()=>{timer=null;return app.syncArchive();},ms);
 };
 // Push invalidations reuse the authoritative, serialized archive sync.
 // If a sync is already in flight, do one more round immediately after it.
 app.refreshArchiveNow=()=>{
  if(timer!==null){io.clearTimeout(timer);timer=null;}
  if(syncing){refreshRequested=true;return;}
  return app.syncArchive();
 };
 // A post that only reached GAS is previewed until the realtime server takes it.
 const reconcile=()=>reconcileFallback({historyRequest:app.historyRequest,fetch:io.fetch,AbortSignal:io.AbortSignal,session:view.realtime,
  onPending:pending=>app.enqueue(async()=>{
   if(Number(pending.submittedAt)<=Number(view.rev)||view.fallbackPreview===pending.postId)return;
   view.fallbackPreview=pending.postId;view.liveBoard=pending.board;
   if(!view.historyMode)await app.draw(pending.board);
   app.setStatus(view.historyMode?STATUS.history:STATUS.fallback);
  }),
  onSettled:()=>app.enqueue(async()=>{
   if(!view.fallbackPreview)return;
   view.fallbackPreview=null;view.rev='';app.poll();
  }),
 });
 // A figure deleted elsewhere while on screen gives way to the live board.
 const onDeleted=id=>app.enqueue(async()=>{
  view.sharedArchiveIds.delete(id);
  if(view.currentId===id&&view.liveBoard&&(view.currentArchiveId||!sameBoard(view.currentBoard,view.liveBoard))){
   await app.showLive();
   view.historyMode=false;app.setStatus(STATUS.live);
  }
 });
 const onUpdated=entry=>app.enqueue(async()=>{
  if(view.currentId===entry.remoteId)await app.draw(entry.board,editedEntryId(entry));
 });
 app.acceptHistoryEdit=async(notice,expectedContentId=null)=>{
  const entry=await checkedSnapshot(notice.entry,notice.id);
  const record=snapshotRecord(entry,Date.now());
  await app.enqueue(async()=>{
   if(app.historyStore){
    if(expectedContentId!==null){
     const local=await findLocalHistory(app.historyStore,entry.id);
     if(local?.contentId&&local.contentId!==expectedContentId&&local.contentId!==entry.contentId)return;
    }
    await app.historyStore.merge(record);
   }
   if(view.currentId===entry.id)await app.draw(entry.board,editedEntryId(record));
  });
 };
 app.syncArchive=async()=>{
  if(!app.historyEnabled||!view.linked||io.document.hidden||syncing)return;
  syncing=true;
  try{
   if(!address.route.id||!view.historyMode)await reconcile().catch(()=>{});
   await app.historySaved();await syncHistoryRound(app.historyStore,app.historyRequest,onDeleted,onUpdated,async ids=>{view.sharedArchiveIds=new Set(ids);await app.refreshArrows();});
  }
  catch{await app.refreshArrows();}finally{syncing=false;const immediate=refreshRequested;refreshRequested=false;app.scheduleArchive(immediate?0:15000);}
 };
 app.fetchSnapshot=async id=>{
  const r=await app.historyRequest('history_get',{id});
  if(!r.ok)throw Error('not found');
  const entry=await checkedSnapshot(r.entry,id);
  view.sharedArchiveIds?.add(id);
  const local=app.historyStore?await findLocalHistory(app.historyStore,id):null;
  const record=snapshotRecord(entry,Date.now());
  if(app.historyStore){
   const kept=await app.historyStore.merge(record).catch(()=>false);
   if(kept&&local&&local.hash!==record.hash)await app.historyStore.remove(local.hash).catch(()=>{});
  }
  await app.draw(entry.board,editedEntryId(record));
  return entry;
 };
}

// Opening an individual figure URL, and what starts after sign-in.
export function installStartup(app){
 const {io,view,address}=app;
 const {route}=address;
 app.initialSnapshot=Promise.resolve();
 // A figure that is still the live board may not be archived yet; accept it
 // only when its content hash matches the requested individual URL.
 async function drawLiveIfMatches(){
  try{
   const res=await readView(io,realtimeUrl(view),view);
   const j=await res.json();
   if(!res.ok||!j.ok||!j.board||await historyId(j.board)!==route.id)return false;
   view.liveBoard=j.board;view.rev=j.rev;await app.draw(j.board);app.saveHistory(j.board,view.rev);await app.historySaved();return true;
  }catch{return false;}
 }
 app.openSnapshot=async()=>{
  app.setStatus(STATUS.snapshotLoading);
  try{
   const local=app.historyStore?await findLocalHistory(app.historyStore,route.id):null;
   if(local){
    await app.draw(local.board,editedEntryId(local));
    // Verify cached individual links with GAS without delaying the first frame.
    await app.fetchSnapshot(route.id).catch(()=>{});
   }else await app.fetchSnapshot(route.id);
   app.setStatus(STATUS.snapshot);
  }catch{app.setStatus(await drawLiveIfMatches()?STATUS.snapshot:STATUS.unavailable);}
  // A live read can finish before an individual URL's asynchronous snapshot.
  // If they match, the viewer is at the rightmost (live) position either way.
  if(view.currentArchiveId?view.liveBoard&&view.currentArchiveId===await historyId(view.liveBoard).catch(()=>null):sameBoard(view.currentBoard,view.liveBoard))view.historyMode=false;
  await app.refreshArrows();app.scheduleArchive();
 };
 app.startAuthed=()=>{
  app.syncTextDrafts();
  // Individual URLs still track the live board in the background (read-only),
  // so arrows can return to the newest figure and new arrivals are archived.
  if(route.id){app.initialSnapshot=app.openSnapshot();app.connectSse();app.poll();app.scheduleArchive();return;}
  if(app.historyStore)app.enqueue(async()=>{
   const entries=await app.historyStore.list().catch(()=>[]);
   if(!view.currentBoard&&entries.length){await app.draw(entries[0].board,editedEntryId(entries[0]));app.setStatus(STATUS.waiting);}
  }).catch(()=>{});
  app.connectSse();app.poll();app.scheduleArchive();
 };
}
