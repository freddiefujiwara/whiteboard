import {historyId,syncHistoryRound,boardRoute,entryId,editedEntryId} from './history-sync.mjs';
import {detachedFrom,STATUS,viewStatus,hasLocalGutters} from './viewer-history.mjs';
import {request} from './post-transport.mjs';

// Drawing a figure and keeping its ID, URL and edit link in step with it.
export function installDisplay(app){
 const {env,ui,renderer,address,view}=app;
 app.setStatus=text=>{ui.status.textContent=text;};
 app.showViewStatus=()=>app.setStatus(viewStatus(view.historyMode));
 app.setCurrentId=id=>{
  view.currentId=id;ui.deleteButton.disabled=view.deleting||!id;
  ui.editLink.href=address.page('post/'+(id??'')).href;
 };
 function updateLink(board,archiveId){
  app.setCurrentId(null);
  if(app.historyEnabled)Promise.resolve(archiveId??historyId(board,env.crypto)).then(id=>{
   if(view.currentBoard===board){
    app.setCurrentId(id);
    if(!view.urlPushPending)address.showBoard(id,false);
   }
  }).catch(()=>{});
 }
 app.draw=async (scene,archiveId=null)=>{
  const visible=await app.previewTextDraft(scene,archiveId);
  const {dimensions,objects}=renderer.prepare(visible);
  const list=await objects;
  view.currentBoard=scene;view.currentArchiveId=archiveId;renderer.paint(visible,dimensions,list);
  updateLink(scene,archiveId);app.refreshArrows();
 };
 app.pointAtLive=(push=false)=>address.showBoard(view.currentId,push);
 app.drawLatest=async board=>{
  // A newly connected follower can already have the edit in its cache.
  const stored=app.historyEnabled?await app.historyStore.list().catch(()=>[]):[];
  const id=stored.some(e=>e.contentId)?await historyId(board,env.crypto).catch(()=>null):null;
  const entry=stored.find(e=>e.contentId&&e.remoteId===id);
  await app.draw(entry?.board??board,entry?.remoteId??null);
 };
 // Show the live board and point the address at it.
 app.showLive=async()=>{
  await app.refreshArrows();
  const entry=view.liveEntry;
  await app.draw(entry.board,editedEntryId(entry));
  app.setCurrentId(await entryId(entry,env.crypto));
  app.pointAtLive();
 };
}

// The margin/footer controls and browser back/forward remain local; the
// labeled header arrows dispatch one authenticated shared display command.
export function installNavigation(app){
 const {env,io,ui,view,address}=app;
 app.navigateHistory=delta=>app.enqueue(async()=>{
  await app.historySaved();await app.refreshArrows();
  if(!view.entries.length)return;
  // Use the local timeline only; moving between entries never changes live.
  const index=Math.max(0,view.index);
  const target=Math.min(Math.max(index+delta,0),view.entries.length-1);
  if(target===index)return;
  view.urlPushPending=true;
  const entry=view.entries[target],isLive=entry===view.liveEntry;
  await app.draw(entry.board,editedEntryId(entry));
  view.historyMode=!isLive&&(Boolean(entry.contentId)||detachedFrom(entry.board,view.liveBoard));app.showViewStatus();
  if(app.historyEnabled){app.setCurrentId(await entryId(entry,env.crypto));if(view.historyMode)address.showBoard(view.currentId,true);else app.pointAtLive(true);}
  view.urlPushPending=false;
  await app.refreshArrows();
 });
 // Browser back/forward moves between individual figure URLs.
 async function onPopState(){
  const id=boardRoute(io.location).id;
  if(id&&id===view.currentId)return;
  await app.historySaved();await app.refreshArrows();
  if(!id){
   if(view.entries.length){
    if(view.liveBoard)await app.showLive();
    else{const entry=view.entries[0];await app.draw(entry.board,editedEntryId(entry));if(app.historyEnabled)app.setCurrentId(await entryId(entry,env.crypto));}
    view.historyMode=!view.liveBoard;app.showViewStatus();await app.refreshArrows();
   }
   return;
  }
  if(app.historyEnabled){
   for(const entry of view.entries){
    if(await entryId(entry,env.crypto)===id){
     const isLive=entry===view.liveEntry;
     await app.draw(entry.board,editedEntryId(entry));app.setCurrentId(id);
     view.historyMode=!isLive&&(Boolean(entry.contentId)||detachedFrom(entry.board,view.liveBoard));app.showViewStatus();await app.refreshArrows();return;
    }
   }
  }
  try{await app.fetchSnapshot(id);app.setCurrentId(id);view.historyMode=true;app.setStatus(STATUS.history);}
  catch{app.setStatus(STATUS.unavailable);if(view.currentId)address.showBoard(view.currentId,false);}
  await app.refreshArrows();
 }
 // The actual Fabric paint occupies only its fitted rectangle. Gutter controls
 // are outside that rectangle, below selectable text, never over board content.
 let geometry=null;
 app.refreshLocalLayout=()=>{
  if(!geometry||!view.linked)return;
  const {width,height,left,boardWidth,boardHeight}=geometry;
  const gutters=hasLocalGutters(width,height+(ui.localFooter.hidden?0:44),boardWidth,boardHeight);
  const host=gutters?ui.root:ui.localFooter;
  ui.localFooter.hidden=gutters;
  for(const button of [ui.prev,ui.next]){
   if(button.parentNode!==host)host.appendChild(button);
   button.style.width=gutters?Math.max(0,Math.floor(left))+'px':'';
  }
 };
 app.renderer.setNavigationLayout(layout=>{geometry=layout;app.refreshLocalLayout();});
 const online=()=>view.linked&&view.realtime?.endpoint&&view.rev&&!view.fallbackPreview
  &&!view.errors&&(env.navigator??io.window.navigator)?.onLine!==false&&!view.sharing&&!view.deleting;
 app.refreshSharedArrows=()=>{
  const ready=online();
  ui.sharedPrev.disabled=!ready||!view.sharedTargets.prev;
  ui.sharedNext.disabled=!ready||!view.sharedTargets.next;
 };
 app.navigateSharedHistory=async delta=>{
  if(!online())return;
  const id=view.sharedTargets[delta>0?'prev':'next'];
  if(!id)return;
  const session=view.realtime;
  view.sharing=true;app.refreshSharedArrows();
  try{
   const result=await request(io.fetch,io.AbortSignal,session.endpoint,{action:'show_history',token:session.viewToken,id},7000);
   if(result.id!==id||!Number.isSafeInteger(result.cursor))throw Error();
   if(view.linked&&view.realtime===session)await app.applyDisplay({id,cursor:result.cursor});
  }catch{if(view.linked&&view.realtime===session)app.setStatus('共有表示の切替を確認できません');}
  finally{view.sharing=false;app.refreshSharedArrows();}
 };
 ui.sharedPrev.addEventListener('click',()=>app.navigateSharedHistory(1));
 ui.sharedNext.addEventListener('click',()=>app.navigateSharedHistory(-1));
 io.window.addEventListener('offline',app.refreshSharedArrows);
 io.window.addEventListener('online',app.refreshSharedArrows);
 app.refreshSharedArrows();
 ui.prev.addEventListener('click',()=>app.navigateHistory(1));
 ui.next.addEventListener('click',()=>app.navigateHistory(-1));
 io.window.addEventListener('popstate',()=>app.enqueue(onPopState));
}

// Deleting the displayed figure from the shared history.
export function installDelete(app){
 const {env,io,ui,view}=app;
 async function replacementFor(id){
  // Reconcile tombstones first so the previous figure cannot be a deleted one.
  await syncHistoryRound(app.historyStore,app.historyRequest);
  for(const entry of await app.historyStore.list()){
   if(await entryId(entry,env.crypto)!==id&&await historyId(entry.board,env.crypto)!==id)return entry.board;
  }
  throw Error('最後の図は削除できません');
 }
 async function deleteCurrent(){
  const id=view.currentId;
  if(!id||!view.linked||!app.historyEnabled||view.deleting)return;
  if(!io.window.confirm('表示中の図を共有履歴から削除しますか？ 最新の図なら一つ前の図を最新にします。'))return;
  view.deleting=true;ui.deleteButton.disabled=true;
  app.setStatus('削除中');
  try{
   await app.enqueue(async()=>{
    await app.historySaved();
    const current=await request(io.fetch,io.AbortSignal,view.realtime.endpoint,{action:'read_view',token:view.realtime.viewToken});
    const liveId=await historyId(current.board,env.crypto);
    const listing=await app.historyRequest('history_list',{});
    if(!listing.ok||!Array.isArray(listing.entries))throw Error('共有履歴を確認できません');
    const archive=listing.entries.find(entry=>entry.id===id);
    const archiveOnly=Boolean(archive?.contentId);
    if(archiveOnly&&!view.currentArchiveId&&archive.contentId!==liveId&&id===liveId)throw Error('履歴を開いてから削除してください');
    const replacement=!archiveOnly&&id===liveId?await replacementFor(id):undefined;
    const prepared=archiveOnly?{}:await request(io.fetch,io.AbortSignal,view.realtime.endpoint,{action:'prepare_history_delete',token:view.realtime.viewToken,id,expectedRev:current.rev,...(replacement?{board:replacement}:{})});
    const result=await app.historyRequest('history_delete',{id});
    if(!result.ok||result.deleted!==true)throw Error('共有履歴の削除に失敗しました');
    for(const entry of await app.historyStore.list())if(await entryId(entry,env.crypto)===id)await app.historyStore.remove(entry.hash);
    if(prepared.replaced){
     view.liveBoard=replacement;view.rev=prepared.rev;
     io.document.body.dataset.revision=view.rev;app.saveHistory(view.liveBoard,view.rev);
    }else{view.liveBoard=current.board;view.rev=current.rev;}
    view.historyMode=false;await app.showLive();
    await app.refreshArrows();app.setStatus('削除しました');
   });
  }catch(e){app.setStatus(e.message||'削除できませんでした');}
  finally{view.deleting=false;ui.deleteButton.disabled=!view.currentId;}
 }
 ui.deleteButton.addEventListener('click',deleteCurrent);
}

export function installBannerActions(app){
 const {env,ui,view}=app;
 ui.logout.addEventListener('click',()=>app.session.logout());
 ui.pptxSave.addEventListener('click',async()=>{
  const board=view.currentBoard;
  if(!board){app.setStatus('図がありません');return;}
  // Use the displayed board's URL ID, never the address bar's query or fragment.
  const id=view.currentArchiveId??await historyId(board,env.crypto).catch(()=>null);
  try{await env.saveBoardAsPptx(board,env.PptxGenJS,id?`${id}.pptx`:undefined);app.setStatus('保存しました');}
  catch{app.setStatus('保存失敗');}
 });
}
