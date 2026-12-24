import {historyId,syncHistoryRound,boardRoute} from './history-sync.mjs';
import {detachedFrom,STATUS,viewStatus} from './viewer-history.mjs';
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
 function updateLink(board){
  app.setCurrentId(null);
  if(app.historyEnabled)historyId(board,env.crypto).then(id=>{
   if(view.currentBoard===board){app.setCurrentId(id);if(!view.urlPushPending)address.showBoard(id,false);}
  }).catch(()=>{});
 }
 app.draw=async scene=>{
  const {dimensions,objects}=renderer.prepare(scene);
  const list=await objects;
  view.currentBoard=scene;renderer.paint(scene,dimensions,list);
  updateLink(scene);app.refreshArrows();
 };
 // Show the live board and point the address at it.
 app.showLive=async()=>{
  await app.draw(view.liveBoard);
  app.setCurrentId(await historyId(view.liveBoard,env.crypto));
  address.showBoard(view.currentId,false);
 };
}

// ◀ ▶ and the browser's back/forward move between figures on this device only.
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
  await app.draw(view.entries[target].board);
  view.historyMode=detachedFrom(view.entries[target].board,view.liveBoard);app.showViewStatus();
  if(app.historyEnabled){app.setCurrentId(await historyId(view.entries[target].board,env.crypto));address.showBoard(view.currentId,true);}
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
    await app.draw(view.entries[0].board);
    if(app.historyEnabled)app.setCurrentId(await historyId(view.entries[0].board,env.crypto));
    view.historyMode=!view.liveBoard;app.showViewStatus();await app.refreshArrows();
   }
   return;
  }
  if(app.historyEnabled){
   for(let i=0;i<view.entries.length;i++){
    if(await historyId(view.entries[i].board,env.crypto)===id){
     await app.draw(view.entries[i].board);app.setCurrentId(id);
     view.historyMode=detachedFrom(view.entries[i].board,view.liveBoard);app.showViewStatus();await app.refreshArrows();return;
    }
   }
  }
  try{await app.fetchSnapshot(id);app.setCurrentId(id);view.historyMode=true;app.setStatus(STATUS.history);}
  catch{app.setStatus(STATUS.unavailable);if(view.currentId)address.showBoard(view.currentId,false);}
  await app.refreshArrows();
 }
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
   if(await historyId(entry.board,env.crypto)!==id)return entry.board;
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
    const replacement=id===liveId?await replacementFor(id):undefined;
    const prepared=await request(io.fetch,io.AbortSignal,view.realtime.endpoint,{action:'prepare_history_delete',token:view.realtime.viewToken,id,expectedRev:current.rev,...(replacement?{board:replacement}:{})});
    const result=await app.historyRequest('history_delete',{id});
    if(!result.ok||result.deleted!==true)throw Error('共有履歴の削除に失敗しました');
    for(const entry of await app.historyStore.list())if(await historyId(entry.board,env.crypto)===id)await app.historyStore.remove(entry.hash);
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
  const id=await historyId(board,env.crypto).catch(()=>null);
  try{await env.saveBoardAsPptx(board,env.PptxGenJS,id?`${id}.pptx`:undefined);app.setStatus('保存しました');}
  catch{app.setStatus('保存失敗');}
 });
}
