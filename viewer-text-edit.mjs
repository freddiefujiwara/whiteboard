import {historyId,checkedSnapshot,snapshotRecord} from './history-sync.mjs';
import {updateHistory,validatePost} from './post-transport.mjs';

// A separate mode keeps the original text selection and clipboard behavior
// intact. The dialog edits only the tapped object's text, never its geometry.
export function installTextEdit(app){
 const {env,io,ui,view,address}=app;
 let enabled=false,draft=null,saving=false;
 const mode=on=>{
  enabled=on;
  ui.textEdit.setAttribute('aria-pressed',String(on));
  ui.textLayer.setAttribute('data-editing',String(on));
 };
 ui.textEdit.addEventListener('click',()=>{
  if(view.linked&&view.currentId&&app.historyEnabled)mode(!enabled);
 });
 ui.textLayer.addEventListener('click',event=>{
  if(!enabled||!view.linked||!view.currentId||draft)return;
  const board=view.currentBoard;
  const object=board.objects.find(o=>o.type==='text'&&event.target.id==='wb-text-'+o.id);
  if(!object)return;
  draft={id:view.currentId,board,object,session:view.realtime};
  ui.textInput.value=object.text;ui.textStatus.textContent='';
  ui.textDialog.showModal();ui.textInput.focus();
 });
 ui.textCancel.addEventListener('click',()=>ui.textDialog.close());
 ui.textDialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
 ui.textDialog.addEventListener('close',()=>{draft=null;});
 ui.textSave.addEventListener('click',async()=>{
  if(!draft||saving)return;
  const {id,board,object,session}=draft;
  const value=ui.textInput.value;
  if(value===object.text){ui.textDialog.close();return;}
  const unchanged=()=>view.linked&&view.currentId===id&&view.currentBoard===board&&view.realtime===session;
  saving=true;ui.textInput.disabled=ui.textSave.disabled=ui.textCancel.disabled=true;
  ui.textStatus.textContent='履歴を保存中…';
  try{
   if(!unchanged())throw Error('表示中の図が変わりました。開き直してください');
   const result=await app.historyRequest('history_get',{id,edit:true});
   if(!result.ok||result.editable!==true)throw Error('同じURLで保存できる共有履歴がありません');
   const entry=await checkedSnapshot(result.entry,id,env.crypto);
   const expectedContentId=entry.contentId??id;
   if(await historyId(board,env.crypto)!==expectedContentId||!unchanged())throw Error('別の画面で先に変更されています。開き直してください');
   const updated=validatePost(JSON.stringify({...entry.board,objects:entry.board.objects.map(o=>o.id===object.id?{...o,text:value}:o)}));
   const saved=await updateHistory({fetch:io.fetch,AbortSignal:io.AbortSignal,gateway:io.window.BOARD_ENDPOINT,session,id,expectedContentId,board:updated});
   const checked=await checkedSnapshot(saved.entry,id,env.crypto);
   if((checked.contentId??id)!==await historyId(updated,env.crypto))throw Error('保存内容を確認できません');
   await app.enqueue(async()=>{
    // The SSE may have already rendered this edit or a different screen may
    // have been selected during the request. Never overwrite either with a
    // late HTTP response. The HTTP result is enough for a disconnected viewer.
    if(!unchanged())return;
    await app.historyStore.merge(snapshotRecord(checked,Date.now()));
    view.historyMode=true;
    await app.draw(checked.board,id);
    app.setCurrentId(id);address.showBoard(id,false);app.showViewStatus();
   });
   ui.textDialog.close();mode(false);
  }catch(e){ui.textStatus.textContent='履歴を保存できません：'+(e?.message??'通信結果を確認できません');}
  finally{saving=false;ui.textInput.disabled=ui.textSave.disabled=ui.textCancel.disabled=false;}
 });
}
