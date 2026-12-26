import {validatePost,request,publish,insertHistory,updateHistory,readHistory} from './post-transport.mjs';
import {createScreenSession,isLoggedIn,watchBuildVersion} from './session.mjs';
import {createGoogleLogin} from './screen-login.mjs';
import {createHistoryStore} from './history.mjs';
import {findLocalHistory,historyId,isHistoryId,checkedSnapshot} from './history-sync.mjs';
import {renderPreview} from './board-preview.mjs';
import {negotiateProductionTransport} from './transport-mode.mjs';
import {createJournalPost} from './journal-post.mjs';
import {pendingLabel} from './journal-labels.mjs';
import {createUnsentStore,installHeldInputViewer,readLegacyDraftRecovery,includeLegacyRecovery} from './unsent-input.mjs';
import {createTextDraftStore} from './text-drafts.mjs';
export {renderPreview} from './board-preview.mjs';
export function createPostApp(env){
 const {document:d,window:w,location,history,fetch:rawFetch,AbortSignal,crypto,setTimeout}=env;
 let fetch=rawFetch;
 const get=id=>d.getElementById(id),input=get('json'),status=get('status'),button=get('post-button'),preview=get('preview'),login=get('login'),logout=get('logout'),insertBox=get('insert-history'),saveButton=get('save-history'),savePanel=get('history-save-panel'),retryButton=get('journal-post-retry');
 let session=null,board=null,inFlight=false,attempt=null,editLoaded=false,loadingEdit=false,editContentId=null;
 let journal=null,modeAbort=null,modeEpoch=0,editVersion=null,journalPending=null,savedInput='',unsent=null,heldRefresh=null;
 const editId=(()=>{const fromPath=location.pathname.match(/\/post\/([a-f0-9]{64})\/?$/)?.[1];const fromQuery=new URLSearchParams(location.search??'').get('id');return isHistoryId(fromPath)?fromPath:isHistoryId(fromQuery)?fromQuery:null;})();
 const gateway=w.BOARD_ENDPOINT;
 const isCurrent=(started,epoch)=>session===started&&modeEpoch===epoch;
 const requireCurrent=(started,epoch)=>{if(!isCurrent(started,epoch))throw Error('セッションが変わりました');};
 const refresh=()=>{
  const unavailable=!session||!board||inFlight||loadingEdit||Boolean(journal&&(journalPending||!journal.canWrite));
  if(retryButton){retryButton.hidden=!journalPending;retryButton.disabled=!session||!journal?.canWrite||inFlight||journalPending?.status==='conflict';}
  button.disabled=unavailable;input.disabled=inFlight||loadingEdit;
  savePanel.hidden=!editContentId;saveButton.disabled=unavailable||!editContentId;
 };
 // A shared snapshot is authoritative. Local-only figures can still be copied
 // to a new post, but require a shared history entry before in-place editing.
 const clearHeld=()=>{try{unsent.clear();heldRefresh();}catch{/* Keep the original local input if storage cleanup fails. */}};
 const loadEdit=async()=>{
  const started=session,startedEpoch=modeEpoch;editLoaded=true;loadingEdit=true;refresh();
  const u=new URL(location.href);
  if(u.searchParams.has('id')){u.searchParams.delete('id');history.replaceState(null,'',u.pathname.replace(/\/?$/,'/')+editId+u.search);}
  status.textContent='図を読み込み中…';
  try{
   let found=null;
   if(journal){const entry=await journal.history(editId);requireCurrent(started,startedEpoch);found=entry.board;editContentId=entry.contentId;editVersion=entry.version;}
   else try{
    const result=await readHistory({fetch,AbortSignal,gateway,session,body:{action:'history_get',token:session.viewToken,id:editId,edit:true}});
    const entry=await checkedSnapshot(result.entry,editId,crypto);
    requireCurrent(started,startedEpoch);
    found=entry.board;
    if(result.editable===true)editContentId=entry.contentId??editId;
   }catch{
    requireCurrent(started,startedEpoch);
    if(env.indexedDB&&crypto?.subtle){
     const entry=await findLocalHistory(createHistoryStore(env.indexedDB),editId).catch(()=>null);
     found=entry?.board??null;
    }
   }
   requireCurrent(started,startedEpoch);if(!found)throw Error('not found');
   input.value=JSON.stringify(found,null,2);savedInput=input.value;validate();
   if(board)status.textContent=editContentId?'編集中：同じURLで履歴を保存できます':'編集中：同じURLでは保存できません';
  }catch{if(isCurrent(started,startedEpoch))status.textContent='図を取得できません';}
  finally{if(isCurrent(started,startedEpoch)){loadingEdit=false;refresh();}}
 };
 async function activate(next,reason){
  const epoch=++modeEpoch;modeAbort?.abort();journal?.close();journal=null;journalPending=null;
  unsent=null;heldRefresh=null;const heldButton=get('journal-post-held'),heldOutput=get('journal-post-held-output');if(heldButton)heldButton.hidden=true;if(heldOutput)heldOutput.hidden=true;
  session=null;editContentId=null;editVersion=null;editLoaded=false;loadingEdit=false;inFlight=false;refresh();
  if(reason==='logout'){location.reload();return;}
  if(!isLoggedIn(next)){logout.hidden=true;startLogin();return;}
  login.hidden=true;logout.hidden=false;status.textContent='通信方式確認中';
  const cancel=new AbortController();modeAbort=cancel;
  const requireEpoch=()=>{if(epoch!==modeEpoch||cancel.signal.aborted)throw Error('セッションが変わりました');};
  try{
   const mode=await env.negotiateTransport(env,next,cancel.signal,{retryTransient:true});
   requireEpoch();
   if(mode.mode==='legacy'){
    fetch=(url,o)=>{cancel.signal.throwIfAborted();return rawFetch(url,{...o,signal:globalThis.AbortSignal.any([o.signal,cancel.signal])});};
   }else if(mode.mode==='unified'){
    const recovery=await readLegacyDraftRecovery(env.indexedDB?createTextDraftStore(env.indexedDB,gateway):null,mode,env.localStorage);
    requireEpoch();
    journal=createJournalPost(env,next,mode,d=>{if(epoch===modeEpoch){journalPending=d;refresh();if(d)status.textContent=pendingLabel(d.status);}},recovery);
    const state=await journal.read();
    requireEpoch();
    journalPending=state.pending;unsent=createUnsentStore(env,mode,'post');heldRefresh=installHeldInputViewer(d,heldButton,heldOutput,includeLegacyRecovery(unsent,recovery.legacyEntries),()=>epoch===modeEpoch);
   }else throw Error('通信方式を確認できません');
   session=next;status.textContent=journal&&!journal.canWrite?'旧方式下書き保留または端末の排他制御非対応：閲覧のみ':journalPending?'下書きの同期を確認してください':'ログイン済み';refresh();
   if(editId&&!editLoaded)await loadEdit();
  }catch(e){if(epoch===modeEpoch&&!cancel.signal.aborted){session=null;status.textContent='閲覧・保存停止：'+e.message;refresh();}}
 }
 const shared=createScreenSession(env,{
  show(next,reason){
   if(env.negotiateTransport)return activate(next,reason);
   if(reason==='logout'){location.reload();return;}
   if(isLoggedIn(next)&&/^https?:\/\//.test(next.endpoint)){
    session=next;login.hidden=true;logout.hidden=false;status.textContent='ログイン済み';refresh();
    if(editId&&!editLoaded)loadEdit();
   }else if(!isLoggedIn(next)||!session){
    const wasLoggedIn=Boolean(session);
    session=null;logout.hidden=true;startLogin();refresh();
    if(wasLoggedIn)status.textContent='ログアウトしました';
   }
  },
  onPending:()=>{status.textContent='認証確認中';},
  onFailure:()=>{status.textContent='ログイン失敗';},
 });
 const authenticate=body=>shared.authenticate({credential:body.credential,token:body.token});
 const startLogin=createGoogleLogin({
  getGoogle:()=>w.google,clientId:()=>w.GOOGLE_CLIENT_ID,button:()=>login,
  callback:resp=>authenticate({action:'auth',credential:resp.credential}),setTimeout,
  canStart:()=>gateway&&w.GOOGLE_CLIENT_ID,
  onBlocked:()=>{status.textContent='認証未設定';},
  onStart:()=>{login.hidden=false;},
 });
 const validate=()=>{
  try{board=validatePost(input.value);renderPreview(d,preview,board);status.textContent=session?'プレビュー準備完了':'ログインしてください';}
  catch(e){board=null;preview.replaceChildren();status.textContent='JSONエラー：'+e.message;}
  refresh();
 };
 input.addEventListener('input',()=>{validate();if(unsent){try{if(input.value===savedInput)unsent.clear();else unsent.save({id:editId,contentId:editContentId,recordVersion:editVersion,json:input.value});heldRefresh();}catch{status.textContent='端末下書きを保存できません。入力を控えてください';}}});
 saveButton.addEventListener('click',async()=>{
  if(!session||!board||!editContentId||inFlight||loadingEdit||journal&&(journalPending||!journal.canWrite||!editVersion))return;
  const started=session,startedEpoch=modeEpoch;inFlight=true;refresh();status.textContent='履歴を保存中…';
  try{
   if(journal){
    const result=await journal.submit('edit',{id:editId,board,version:editVersion});
    requireCurrent(started,startedEpoch);
    journalPending=journal.status().pending;clearHeld();status.textContent=result.label;
    if(result.id){const entry=await journal.history(result.id);requireCurrent(started,startedEpoch);editContentId=entry.contentId;editVersion=entry.version;savedInput=input.value;}
    return;
   }
   const contentId=await historyId(board,crypto);
   requireCurrent(started,startedEpoch);
   const {entry,pending}=await updateHistory({fetch,AbortSignal,gateway,session,id:editId,expectedContentId:editContentId,board,onFallback:()=>{requireCurrent(started,startedEpoch);status.textContent='通常配信の応答が取得できないためGASへ保存中…';}});
   requireCurrent(started,startedEpoch);if(entry?.id!==editId||(entry.contentId??entry.id)!==contentId)throw Error('保存内容を確認できません');
   editContentId=contentId;savedInput=input.value;status.textContent=pending?'同じURLで履歴を保存しました（GAS同期中）':'同じURLで履歴を保存しました';
  }catch(e){if(isCurrent(started,startedEpoch))status.textContent='履歴を保存できません：'+e.message;}
  finally{if(isCurrent(started,startedEpoch)){inFlight=false;refresh();}}
 });
 button.addEventListener('click',async()=>{
  if(!session||!board||inFlight||loadingEdit||journal&&(journalPending||!journal.canWrite))return;
  const started=session,startedEpoch=modeEpoch;const normalized=JSON.stringify(board);
  if(attempt?.normalized!==normalized)attempt={normalized,postId:crypto.randomUUID(),submittedAt:Date.now()};
  inFlight=true;refresh();const inserting=Boolean(insertBox?.checked);status.textContent=inserting?'履歴へ差し込み中…':'通常配信へ投稿中…';
  try{
   if(journal){
    const result=await journal.submit(inserting?'insert':'publish',{board,confirmEviction:()=>w.confirm('履歴は20件です。最も古い図を削除して投稿しますか？')});
    requireCurrent(started,startedEpoch);
    if(result.canceled){status.textContent='投稿を取り消しました';return;}
    journalPending=journal.status().pending;clearHeld();status.textContent=result.label;
    if(result.id){
     editContentId=null;editVersion=null;savedInput=input.value;
     const u=new URL(location.href);u.search='';history.replaceState(null,'',u.pathname.replace(/\/post\/(?:[a-f0-9]{64})?\/?$/,'/post/')+result.id);
    }
    return;
   }
   const result=inserting?await insertHistory({fetch,AbortSignal,gateway,session,board,onFallback:()=>{requireCurrent(started,startedEpoch);status.textContent='通常配信の応答が取得できないためGASへ差し込み中…';}}):await publish({fetch,AbortSignal,gateway,session,board,postId:attempt.postId,submittedAt:attempt.submittedAt,onFallback:()=>{requireCurrent(started,startedEpoch);status.textContent='通常配信の応答が取得できないためGASへ保存中…';}});
   requireCurrent(started,startedEpoch);if(inserting)status.textContent='履歴に差し込みました（表示中の図は変わりません）';
   else if(result.superseded)status.textContent='より新しい投稿があるため反映しませんでした';
   else if(result.route==='gas')status.textContent='GASに保存しました（本番反映待ち）';
   else status.textContent='通常配信で投稿を受理しました';
   attempt=null;savedInput=input.value;
   if(!result.superseded&&crypto?.subtle){
    const id=await historyId(board,crypto).catch(()=>null);
    requireCurrent(started,startedEpoch);
    if(id){if(id!==editId)editContentId=null;const u=new URL(location.href);u.search='';history.replaceState(null,'',u.pathname.replace(/\/post\/(?:[a-f0-9]{64})?\/?$/,'/post/')+id);}
   }
  }catch(e){if(isCurrent(started,startedEpoch))status.textContent='投稿結果を確認できません：'+e.message+'。同じ内容で再試行できます。';}
  finally{if(isCurrent(started,startedEpoch)){inFlight=false;refresh();}}
 });
 retryButton?.addEventListener('click',async()=>{
  if(!session||!journal||!journalPending||inFlight||journalPending.status==='conflict')return;
  const started=session,startedEpoch=modeEpoch;inFlight=true;refresh();
  try{const result=await journal.retry();if(isCurrent(started,startedEpoch)){journalPending=journal.status().pending;status.textContent=result.label;}}
  catch(e){if(isCurrent(started,startedEpoch))status.textContent='未確認：'+e.message;}
  finally{if(isCurrent(started,startedEpoch)){inFlight=false;refresh();}}
 });
 if(env.negotiateTransport){
  w.addEventListener('pagehide',()=>{modeEpoch++;modeAbort?.abort();journal?.close();});
  w.addEventListener('storage',event=>{
   if(journal&&event.key?.startsWith('wb-unified:')){try{journalPending=journal.status().pending;refresh();}catch{session=null;refresh();}}
  });
 }
 logout.addEventListener('click',()=>shared.logout());
 refresh();shared.start();
 return {validate,authenticate,refresh,loadEdit,canReload:()=>!inFlight&&!journalPending&&input.value===savedInput};
}
/* c8 ignore start -- browser bootstrap */
if(typeof document!=='undefined'&&document.getElementById('post-button')){
 const env={document,window,location,history,localStorage,fetch:window.fetch.bind(window),AbortSignal,crypto,setTimeout:window.setTimeout.bind(window),setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),indexedDB:window.indexedDB};
 env.negotiateTransport=negotiateProductionTransport;
 const app=createPostApp(env);watchBuildVersion(env,{canReload:app.canReload});
}
/* c8 ignore stop */
