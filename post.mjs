import {boardDimensions} from './board-size.mjs';
import {validatePost,request,publish,insertHistory,updateHistory,readHistory} from './post-transport.mjs';
import {createScreenSession,isLoggedIn,watchBuildVersion} from './session.mjs';
import {createGoogleLogin} from './screen-login.mjs';
import {createHistoryStore} from './history.mjs';
import {findLocalHistory,historyId,isHistoryId,checkedSnapshot} from './history-sync.mjs';
export function renderPreview(doc,holder,board){
 const ns='http://www.w3.org/2000/svg',el=(tag,attrs)=>{const e=doc.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));return e;};
 const {width,height}=boardDimensions(board);
 const svg=el('svg',{viewBox:'0 0 '+width+' '+height,width,height,role:'img','aria-label':'ホワイトボードプレビュー'});
 for(const o of board.objects){
  let v;
  if(o.type==='rect')v=el('rect',{x:o.x,y:o.y,width:o.w,height:o.h,rx:14,fill:o.color});
  else if(o.type==='line')v=el('line',{x1:o.x,y1:o.y,x2:o.x+o.w,y2:o.y+o.h,stroke:o.color,'stroke-width':4});
  else if(o.type==='image')v=el('image',{x:o.x,y:o.y,width:o.w,height:o.h,href:o.src});
  else {
   v=el('foreignObject',{x:o.x,y:o.y,width:o.w,height:Math.max(o.h*8,height-o.y)});
   const text=doc.createElement('div');text.style.fontSize=o.h+'px';text.style.fontWeight='600';text.style.fontFamily='Arial,sans-serif';text.style.color=o.color;text.style.whiteSpace='pre-wrap';text.style.overflowWrap='break-word';text.textContent=o.text;v.append(text);
  }
  svg.append(v);
 }
 holder.replaceChildren(svg);
}
export function createPostApp(env){
 const {document:d,window:w,location,history,fetch,AbortSignal,crypto,setTimeout}=env;
 const get=id=>d.getElementById(id),input=get('json'),status=get('status'),button=get('post-button'),preview=get('preview'),login=get('login'),logout=get('logout'),insertBox=get('insert-history'),saveButton=get('save-history'),savePanel=get('history-save-panel');
 let session=null,board=null,inFlight=false,attempt=null,editLoaded=false,loadingEdit=false,editContentId=null;
 const editId=(()=>{const fromPath=location.pathname.match(/\/post\/([a-f0-9]{64})\/?$/)?.[1];const fromQuery=new URLSearchParams(location.search??'').get('id');return isHistoryId(fromPath)?fromPath:isHistoryId(fromQuery)?fromQuery:null;})();
 const gateway=w.BOARD_ENDPOINT;
 const refresh=()=>{
  const unavailable=!session||!board||inFlight||loadingEdit;
  button.disabled=unavailable;input.disabled=inFlight||loadingEdit;
  savePanel.hidden=!editContentId;saveButton.disabled=unavailable||!editContentId;
 };
 // A shared snapshot is authoritative. Local-only figures can still be copied
 // to a new post, but require a shared history entry before in-place editing.
 const loadEdit=async()=>{
  editLoaded=true;loadingEdit=true;refresh();
  const u=new URL(location.href);
  if(u.searchParams.has('id')){u.searchParams.delete('id');history.replaceState(null,'',u.pathname.replace(/\/?$/,'/')+editId+u.search);}
  status.textContent='図を読み込み中…';
  try{
   let found=null;
   try{
    const result=await readHistory({fetch,AbortSignal,gateway,session,body:{action:'history_get',token:session.viewToken,id:editId,edit:true}});
    const entry=await checkedSnapshot(result.entry,editId,crypto);
    found=entry.board;
    if(result.editable===true)editContentId=entry.contentId??editId;
   }catch{
    if(env.indexedDB&&crypto?.subtle){
     const entry=await findLocalHistory(createHistoryStore(env.indexedDB),editId).catch(()=>null);
     found=entry?.board??null;
    }
   }
   if(!found)throw Error('not found');
   input.value=JSON.stringify(found,null,2);validate();
   if(board)status.textContent=editContentId?'編集中：同じURLで履歴を保存できます':'編集中：同じURLでは保存できません';
  }catch{status.textContent='図を取得できません';}
  finally{loadingEdit=false;refresh();}
 };
 const shared=createScreenSession(env,{
  show(next,reason){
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
 input.addEventListener('input',validate);
 saveButton.addEventListener('click',async()=>{
  if(!session||!board||!editContentId||inFlight||loadingEdit)return;
  inFlight=true;refresh();status.textContent='履歴を保存中…';
  try{
   const contentId=await historyId(board,crypto);
   const {entry,pending}=await updateHistory({fetch,AbortSignal,gateway,session,id:editId,expectedContentId:editContentId,board,onFallback:()=>{status.textContent='通常配信の応答が取得できないためGASへ保存中…';}});
   if(entry?.id!==editId||(entry.contentId??entry.id)!==contentId)throw Error('保存内容を確認できません');
   editContentId=contentId;status.textContent=pending?'同じURLで履歴を保存しました（GAS同期中）':'同じURLで履歴を保存しました';
  }catch(e){status.textContent='履歴を保存できません：'+e.message;}
  finally{inFlight=false;refresh();}
 });
 button.addEventListener('click',async()=>{
  if(!session||!board||inFlight||loadingEdit)return;
  const normalized=JSON.stringify(board);
  if(attempt?.normalized!==normalized)attempt={normalized,postId:crypto.randomUUID(),submittedAt:Date.now()};
  inFlight=true;refresh();const inserting=Boolean(insertBox?.checked);status.textContent=inserting?'履歴へ差し込み中…':'通常配信へ投稿中…';
  try{
   const result=inserting?await insertHistory({fetch,AbortSignal,gateway,session,board,onFallback:()=>{status.textContent='通常配信の応答が取得できないためGASへ差し込み中…';}}):await publish({fetch,AbortSignal,gateway,session,board,postId:attempt.postId,submittedAt:attempt.submittedAt,onFallback:()=>{status.textContent='通常配信の応答が取得できないためGASへ保存中…';}});
   if(inserting)status.textContent='履歴に差し込みました（表示中の図は変わりません）';
   else if(result.superseded)status.textContent='より新しい投稿があるため反映しませんでした';
   else if(result.route==='gas')status.textContent='GASに保存しました（本番反映待ち）';
   else status.textContent='通常配信で投稿を受理しました';
   attempt=null;
   if(!result.superseded&&crypto?.subtle){
    const id=await historyId(board,crypto).catch(()=>null);
    if(id){if(id!==editId)editContentId=null;const u=new URL(location.href);u.search='';history.replaceState(null,'',u.pathname.replace(/\/post\/(?:[a-f0-9]{64})?\/?$/,'/post/')+id);}
   }
  }catch(e){status.textContent='投稿結果を確認できません：'+e.message+'。同じ内容で再試行できます。';}
  finally{inFlight=false;refresh();}
 });
 logout.addEventListener('click',()=>shared.logout());
 refresh();shared.start();
 return {validate,authenticate,refresh,loadEdit};
}
/* c8 ignore start -- browser bootstrap */
if(typeof document!=='undefined'&&document.getElementById('post-button')){
 const env={document,window,location,history,localStorage,fetch:window.fetch.bind(window),AbortSignal,crypto,setTimeout:window.setTimeout.bind(window),setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),indexedDB:window.indexedDB};
 watchBuildVersion(env);
 createPostApp(env);
}
/* c8 ignore stop */
