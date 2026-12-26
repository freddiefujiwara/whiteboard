import {historyId,checkedSnapshot} from './history-sync.mjs';
import {updateHistory,validatePost,RejectedPost} from './post-transport.mjs';

// Inline edits are queued durably before sending. The renderer previews
// pending content, but the authoritative view/currentBoard and archive never
// contain an unacknowledged edit.
export function installTextEdit(app){
 const {env,io,ui,view,draftStore:store}=app;
 let presented=null,editor=null,saving=null,syncing=false,restoring=false,timer=null,clickTimer=null;
 const status=(text='',conflict=false,canRestore=false)=>{
  ui.textSync.hidden=!text;
  ui.textStatus.textContent=text;
  ui.textDiscard.hidden=!conflict;
  ui.textDiscard.disabled=restoring;
  ui.textRestore.hidden=!canRestore;
  ui.textRestore.disabled=restoring;
 };
 const holdLabels={'history capacity':'履歴上限：下書き保留','history deleted':'削除済：下書き保留','history update disabled':'編集無効：下書き保留','current board changed':'最新図変更：下書き保留'};
 const restoreLabels={'history capacity':'履歴上限','history update disabled':'編集無効','current board changed':'最新図変更','history restore changed':'削除状態変更',forbidden:'復元権限なし'};
 const restorable=record=>record?.conflict&&record.reason==='history deleted'&&!record.submitted&&record.steps[0]?.expectedContentId===record.id;
 const queueStatus=record=>status(record?.conflict?(holdLabels[record.reason]??'競合：下書き保留'):record?.steps?.length===0?'配信済・GAS同期待ち':record?'端末保存済・同期待ち':'',Boolean(record?.conflict),Boolean(restorable(record)));
 const redraw=id=>app.enqueue(async()=>{
  if(view.currentId===id)await app.draw(view.currentBoard,view.currentArchiveId);
 });
 const schedule=()=>{
  if(timer!==null)return;
  timer=io.setTimeout(()=>{timer=null;return app.syncTextDrafts();},5000);
 };
 const changeText=(board,objectId,text)=>validatePost(JSON.stringify({...board,objects:board.objects.map(o=>o.id===objectId&&o.type==='text'?{...o,text}:o)}));
 function finish(repaint=true){
  if(!editor)return saving;
  const draft=editor;editor=null;
  const value=draft.input.value;
  if(value===draft.object.text){
   draft.target.textContent=draft.object.text;
   draft.input.remove();draft.target.style.height='';draft.target.tabIndex=0;draft.target.setAttribute('role','button');draft.target.setAttribute('aria-label','文字を編集：'+draft.object.text);app.renderer.setTextEditing(null);queueStatus(draft.record);return saving;
  }
  const task=Promise.resolve().then(async()=>{
   try{
    const {id,board,object}=draft;
    const updated=changeText(board,object.id,value);
    const step={objectId:object.id,text:value,expectedContentId:await historyId(board,env.crypto),contentId:await historyId(updated,env.crypto),board:updated};
    await store.append(id,step);
    queueStatus({}); // local persistence succeeded; do not wait for network
   }catch(e){
    editor=draft;status('端末保存失敗：'+(e?.message??'再試行してください'));
    throw e;
   }
  }).finally(()=>{saving=null;});
  saving=task;
  task.then(()=>{
   if(repaint)redraw(draft.id).catch(()=>{});
   app.syncTextDrafts();
  }).catch(()=>{});
  return task;
 }
 app.previewTextDraft=async(scene,archiveId)=>{
  if(!store||!app.historyEnabled)return scene;
  // A remote update/navigation while typing must not throw the input away.
  await finish(false);
  const id=archiveId??await historyId(scene,env.crypto);
  let record;
  try{record=await store.get(id);}
  catch{presented=null;status('端末下書きを読み込めません');return scene;}
  const board=(record?.steps.at(-1)??record?.submitted)?.board??scene;
  presented={id,board,record};queueStatus(record);
  return board;
 };
 async function syncStep(record){
  const {id,steps:[step]}=record,session=view.realtime;
  // The accepted realtime queue may be newer than GAS. While it is pending,
  // a fallback GAS read cannot prove either completion or a conflict.
  let result=await app.historyRequest('history_get',{id,edit:true},Boolean(record.submitted));
  // The distributor can safely admit its verified current live board to
  // the archive. Never submit a draft or a browser-supplied board/revision.
  // A missing historical board cannot be resurrected by this operation.
  if(result.error==='not found'&&!record.submitted&&step?.expectedContentId===id){
   if(!view.linked||view.realtime!==session)return false;
   result=await app.historyRequest('history_prepare_edit',{id,expectedContentId:id},true);
   if(!view.linked||view.realtime!==session)return false;
   if(!result.ok&&Object.hasOwn(holdLabels,result.error))await store.conflict(id,step.contentId,result.error);
  }
  if(!result.ok){
   if(record.submitted&&['not found','forbidden','history update disabled'].includes(result.error))await store.conflict(id,(step??record.submitted).contentId);
   return false; // may not have reached the shared archive yet
  }
  let entry=await checkedSnapshot(result.entry,id,env.crypto),pending=result.pending===true;
  const current=entry.contentId??id;
  if(!view.linked||view.realtime!==session)return false;
  if(!step){
   if(pending)return false;
   const submitted=record.submitted.contentId;
   if(current===submitted)return store.settle(id,submitted);
   await store.conflict(id,submitted);return false;
  }
  if(current!==step.contentId){
   if(current!==step.expectedContentId||result.editable!==true){await store.conflict(id,step.contentId);return false;}
   const board=changeText(entry.board,step.objectId,step.text);
   if(await historyId(board,env.crypto)!==step.contentId){await store.conflict(id,step.contentId);return false;}
   try{
    const saved=await updateHistory({fetch:io.fetch,AbortSignal:io.AbortSignal,gateway:io.window.BOARD_ENDPOINT,session,id,expectedContentId:step.expectedContentId,board});
    entry=await checkedSnapshot(saved.entry,id,env.crypto);pending=saved.pending===true;
    if((entry.contentId??id)!==step.contentId)throw Error('保存内容を確認できません');
   }catch(e){
    if(e instanceof RejectedPost){await store.conflict(id,step.contentId);return false;}
    throw e; // an ambiguous result is reconciled by history_get next round
   }
  }
  if(await store.ack(id,step.contentId,pending))await app.acceptHistoryEdit({id,entry},step.expectedContentId);
  return true;
 }
 app.syncTextDrafts=async()=>{
  if(!store||!view.linked||syncing)return;
  syncing=true;
  try{
   for(const record of await store.list()){
    let next=record;
    while(next&&!next.conflict&&view.linked){
     if(!await syncStep(next).catch(()=>false))break;
     next=await store.get(record.id);
    }
   }
   const records=await store.list();
   if(records.some(r=>!r.conflict))schedule();
   if(presented){presented.record=records.find(r=>r.id===presented.id);queueStatus(presented.record);}
  }catch{schedule();}
  finally{syncing=false;}
 };
 io.window.addEventListener('online',()=>app.syncTextDrafts());
 io.document.addEventListener('visibilitychange',()=>{if(!io.document.hidden)app.syncTextDrafts();});
 // Restoring a deleted shared history is never automatic. The distributor
 // provides a read-only confirmation of the actual live revision/tombstone,
 // then verifies those same values again during the explicit restore.
 ui.textRestore.addEventListener('click',async()=>{
  const record=presented?.record;
  if(restoring||!restorable(record)||!view.linked)return;
  const {id,steps:[step]}=record,session=view.realtime,rev=view.rev;
  const stillCurrent=()=>view.linked&&view.realtime===session&&view.currentId===id&&view.rev===rev;
  restoring=true;status('復元確認中：下書き保留',true,true);
  try{
   if(!stillCurrent()||!view.liveBoard||await historyId(view.liveBoard,env.crypto)!==id)throw Error('最新図変更');
   // If a previous restore response was lost, a read-only check can resume
   // the existing archive without issuing another restore mutation.
   const archived=await app.historyRequest('history_get',{id,edit:true},true);
   if(!stillCurrent())throw Error('最新図変更');
   if(archived.ok){
    const entry=await checkedSnapshot(archived.entry,id,env.crypto);
    if(archived.editable!==true||![step.expectedContentId,step.contentId].includes(entry.contentId??id))throw Error('競合');
   }else{
    if(archived.error!=='not found')throw Error('復元未確認');
    const info=await app.historyRequest('history_restore_info',{id},true);
    if(!stillCurrent())throw Error('最新図変更');
    if(!info.ok)throw Error(restoreLabels[info.error]??'復元未確認');
    if(info.id!==id||info.rev!==rev||typeof info.tombstone!=='string'||!/^1$|^[a-f0-9-]{36}$/i.test(info.tombstone))throw Error('復元未確認');
    if(!io.window.confirm('削除済みの最新図だけを共有履歴に復元し、この下書きを同期します。よろしいですか？')){queueStatus(record);return;}
    if(!stillCurrent())throw Error('最新図変更');
    const result=await app.historyRequest('history_restore_live',{id,expectedContentId:id,expectedRev:rev,expectedTombstone:info.tombstone},true);
    if(!result.ok)throw Error(restoreLabels[result.error]??'復元未確認');
    if(result.retained!==true||result.entry?.id!==id||result.entry.rev!==rev||(result.entry.contentId??id)!==id)throw Error('復元未確認');
   }
   const resumed=await store.resume(id,step.contentId);
   if(presented?.id===id){presented.record=await store.get(id);queueStatus(presented.record);}
   if(resumed){app.syncTextDrafts();schedule();}
  }catch(e){
   const label=['競合',...Object.values(restoreLabels)].includes(e?.message)?e.message:'復元未確認';
   if(presented?.id===id)status(label+'：下書き保留',true,true);
  }finally{restoring=false;ui.textRestore.disabled=false;ui.textDiscard.disabled=false;}
 });
 ui.textDiscard.addEventListener('click',async()=>{
  if(restoring||!presented?.record?.conflict)return;
  const id=presented.id;
  try{await store.discard(id);await redraw(id);}
  catch{status('下書きを破棄できません',true);}
 });
 function openEditor(event){
  if(!store||!view.linked||!app.historyEnabled||!presented||view.currentId!==presented.id||editor||saving||presented.record?.conflict)return;
  // Drag/long-press selection and copying still works as in the normal view.
  const selection=io.window.getSelection?.();
  if(selection&&!selection.isCollapsed)return;
  const object=presented.board.objects.find(o=>o.type==='text'&&event.target.id==='wb-text-'+o.id);
  if(!object)return;
  const target=event.target,input=io.document.createElement('textarea');
  input.className='wb-inline-input';input.value=object.text;input.maxLength=200;
  input.style.color=object.color;input.setAttribute('aria-label','文字を編集');
  const caret=selection?.focusNode&&selection.focusNode===target.firstChild?selection.focusOffset:object.text.length;
  const draft={...presented,object,target,input};editor=draft;
  // Keep the visible typography at the board's fitted size while the input
  // itself stays at least 16 CSS px (avoids iOS Safari focus auto-zoom).
  const resize=()=>{
   const font=Number.parseFloat(target.style.fontSize)||object.h,scale=Math.min(1,font/16);
   input.style.fontSize=Math.max(16,font)+'px';
   input.style.width=100/scale+'%';
   // Fabric's canvas baseline sits slightly above the textarea line box.
   // Compensate at the visible font size, including a scaled mobile input.
   input.style.transform='translateY('+(-font*0.09375)+'px) scale('+scale+')';
   input.style.height='auto';input.style.height=input.scrollHeight+'px';
   target.style.height=input.scrollHeight*scale+'px';
  };
  let composing=false,blurred=false;
  const commit=()=>{if(editor===draft)finish()?.catch(()=>{});};
  input.addEventListener('input',resize);
  input.addEventListener('compositionstart',()=>{composing=true;});
  input.addEventListener('compositionend',()=>{composing=false;resize();if(blurred){blurred=false;commit();}});
  input.addEventListener('blur',()=>{
   if(!composing){commit();return;}
   // WebKit can deliver blur before compositionend. Let the final IME text
   // arrive first, with a bounded fallback if compositionend never fires.
   blurred=true;io.setTimeout(()=>{if(blurred){blurred=false;composing=false;commit();}},100);
  });
  input.addEventListener('keydown',e=>{
   if(composing||e.isComposing||e.keyCode===229)return;
   if(e.key==='Escape'){e.preventDefault();input.value=object.text;input.blur();target.focus({preventScroll:true});}
   else if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();input.blur();}
  });
  target.tabIndex=-1;target.removeAttribute('role');target.removeAttribute('aria-label');target.replaceChildren(input);app.renderer.setTextEditing(object.id,resize);
  input.focus({preventScroll:true});input.setSelectionRange(caret,caret);return true;
 }
 ui.textLayer.addEventListener('keydown',event=>{
  if((event.key==='Enter'||event.key===' ')&&event.target.id?.startsWith('wb-text-')&&openEditor(event))event.preventDefault();
 });
 ui.textLayer.addEventListener('click',event=>{
  if(clickTimer!==null){io.clearTimeout(clickTimer);clickTimer=null;}
  if(event.detail>1)return;
  // A mouse click waits briefly for double/triple-click selection. A touch
  // tap opens immediately; a long-press selection is detected in openEditor.
  if(event.pointerType==='mouse'){
   const start=presented;
   clickTimer=io.setTimeout(()=>{clickTimer=null;if(presented===start)openEditor(event);},250);
  }else openEditor(event);
 });
}
