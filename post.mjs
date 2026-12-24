import {boardDimensions} from './board-size.mjs';
import {validatePost,request,publish} from './post-transport.mjs';
import {createSharedSession,isLoggedIn,watchBuildVersion} from './session.mjs';
import {createHistoryStore} from './history.mjs';
import {findLocalHistory,historyId,isHistoryId} from './history-sync.mjs';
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
 const {document:d,window:w,location,history,localStorage,fetch,AbortSignal,crypto,setTimeout}=env;
 const get=id=>d.getElementById(id),input=get('json'),status=get('status'),button=get('post-button'),preview=get('preview'),login=get('login'),logout=get('logout');
 let session=null,board=null,inFlight=false,attempt=null,editLoaded=false;
 const editId=(()=>{const fromPath=location.pathname.match(/\/post\/([a-f0-9]{64})\/?$/)?.[1];const fromQuery=new URLSearchParams(location.search??'').get('id');return isHistoryId(fromPath)?fromPath:isHistoryId(fromQuery)?fromQuery:null;})();
 const gateway=w.BOARD_ENDPOINT;
 const refresh=()=>{button.disabled=!session||!board||inFlight;input.disabled=inFlight;};
 const setSession=s=>{
  if(!isLoggedIn(s)||!/^https?:\/\//.test(s.endpoint))throw Error('認証に失敗しました');
  session=s;
  login.hidden=true;logout.hidden=false;status.textContent='ログイン済み';refresh();
  if(editId&&!editLoaded)loadEdit();
 };
 // /post/<board hash>: put the displayed figure's JSON into the editor.
 // Local history first (the live board is saved there), then GAS history.
 const loadEdit=async()=>{
  editLoaded=true;
  const u=new URL(location.href);
  if(u.searchParams.has('id')){u.searchParams.delete('id');history.replaceState(null,'',u.pathname.replace(/\/?$/,'/')+editId+u.search);}
  status.textContent='図を読み込み中…';
  try{
   let found=null;
   if(env.indexedDB&&crypto?.subtle){
    const entry=await findLocalHistory(createHistoryStore(env.indexedDB),editId).catch(()=>null);
    found=entry?.board??null;
   }
   if(!found){
    const result=await request(fetch,AbortSignal,gateway,{action:'history_get',token:session.viewToken,id:editId});
    if(result.entry?.id!==editId)throw Error('not found');
    found=result.entry.board;
   }
   input.value=JSON.stringify(found,null,2);
   validate();
   if(board)status.textContent='編集中：保存すると新しい図になります';
  }catch{status.textContent='図を取得できません';}
 };
 const shared=createSharedSession(env,next=>{
  if(isLoggedIn(next)&&next!==session){try{setSession(next);}catch{}}
  else if(!isLoggedIn(next)&&session){session=null;logout.hidden=true;status.textContent='ログアウトしました';startLogin();refresh();}
 });
 const authenticate=async body=>{
  try{
   const s=body.action==='magic'?await shared.loginMagic(body.token):await shared.loginGoogle(body.credential);
   setSession(s);
   if(body.action==='magic'){const u=new URL(location.href);u.hash='';history.replaceState(null,'',u.pathname+u.search);}
  }catch{status.textContent='ログイン失敗';startLogin();}
 };
 const startLogin=()=>{
  if(!gateway||!w.GOOGLE_CLIENT_ID){status.textContent='認証未設定';return;}
  login.hidden=false;
  if(!w.google?.accounts?.id){setTimeout(startLogin,300);return;}
  w.google.accounts.id.initialize({client_id:w.GOOGLE_CLIENT_ID,callback:resp=>authenticate({action:'auth',credential:resp.credential})});
  w.google.accounts.id.renderButton(login,{theme:'outline',size:'large'});
 };
 const validate=()=>{
  try{board=validatePost(input.value);renderPreview(d,preview,board);status.textContent=session?'プレビュー準備完了':'ログインしてください';}
  catch(e){board=null;preview.replaceChildren();status.textContent='JSONエラー：'+e.message;}
  refresh();
 };
 input.addEventListener('input',validate);get('preview-button').addEventListener('click',validate);
 button.addEventListener('click',async()=>{
  if(!session||!board||inFlight)return;
  const normalized=JSON.stringify(board);
  if(attempt?.normalized!==normalized)attempt={normalized,postId:crypto.randomUUID(),submittedAt:Date.now()};
  inFlight=true;refresh();status.textContent='通常配信へ投稿中…';
  try{
   const result=await publish({fetch,AbortSignal,gateway,session,board,postId:attempt.postId,submittedAt:attempt.submittedAt,onFallback:()=>{status.textContent='通常配信の応答が取得できないためGASへ保存中…';}});
   if(result.superseded)status.textContent='より新しい投稿があるため反映しませんでした';
   else if(result.route==='gas')status.textContent='GASに保存しました（本番反映待ち）';
   else status.textContent='通常配信で投稿を受理しました';
   attempt=null;
   if(!result.superseded&&crypto?.subtle){
    const id=await historyId(board,crypto).catch(()=>null);
    if(id){const u=new URL(location.href);u.search='';history.replaceState(null,'',u.pathname.replace(/\/post\/(?:[a-f0-9]{64})?\/?$/,'/post/')+id);}
   }
  }catch(e){status.textContent='投稿結果を確認できません：'+e.message+'。同じ内容で再試行できます。';}
  finally{inFlight=false;refresh();}
 });
 logout.addEventListener('click',()=>{shared.logout();location.reload();});
 refresh();
 const magic=new URLSearchParams(location.hash.slice(1)).get('magic');
 if(magic&&gateway)authenticate({action:'magic',token:magic});
 else{
  const saved=shared.restore();
  if(isLoggedIn(saved)){try{setSession(saved);}catch{startLogin();}}
  else if(saved?.credential&&gateway)authenticate({action:'auth',credential:saved.credential});
  else startLogin();
 }
 return {validate,authenticate,refresh,loadEdit};
}
/* c8 ignore start -- browser bootstrap */
if(typeof document!=='undefined'&&document.getElementById('post-button')){
 const env={document,window,location,history,localStorage,fetch:window.fetch.bind(window),AbortSignal,crypto,setTimeout:window.setTimeout.bind(window),setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),indexedDB:window.indexedDB};
 watchBuildVersion(env);
 createPostApp(env);
}
/* c8 ignore stop */
