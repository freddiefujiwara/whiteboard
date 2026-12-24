import {createScreenSession,isLoggedIn,postJson,watchBuildVersion} from './session.mjs';

export function createMagicAdmin(env){
 const {document:d,window:w,location,crypto,navigator:{clipboard},setTimeout}=env;
 const get=id=>d.getElementById(id);
 const management=get('management'),status=get('status'),login=get('login'),state=get('state'),logout=get('logout');
 const buttons=['copy-link','issue','rotate','revoke'];
 const configured=Boolean(w.BOARD_ENDPOINT&&w.GOOGLE_CLIENT_ID);
 let loginRendered=false,token=null,authorized=null,busy=false,generation=0;
 const shared=createScreenSession(env,{
  show,
  onPending:()=>{status.textContent='認証確認中';},
  onFailure:reason=>{
   status.textContent=reason==='logout'?'このブラウザからログアウトしましたが、サーバーでの失効を確認できませんでした。':'管理者のGoogleアカウントでログインしてください。';
  },
 });
 function startLogin(){
  if(!configured||loginRendered)return;
  if(!w.google?.accounts?.id){setTimeout(startLogin,300);return;}
  loginRendered=true;
  w.google.accounts.id.initialize({client_id:w.GOOGLE_CLIENT_ID,callback:authenticate});
  w.google.accounts.id.renderButton(login,{theme:'outline',size:'large'});
 }
 function refresh(){
  management.hidden=!authorized;login.hidden=Boolean(authorized);
  logout.hidden=!isLoggedIn(shared.session);
  state.textContent=token?'発行済み':'未発行';
  for(const id of buttons)get(id).disabled=busy||!authorized||(id==='issue'?!!token:!token);
 }
 function lock(message){
  generation++;authorized=null;token=null;busy=false;
  status.textContent=message;refresh();startLogin();
 }
 const expired=()=>lock('セッションの期限が切れました。Googleで再ログインしてください。');
 const valid=()=>{
  if(!authorized)return false;
  if(Date.now()<authorized.expiresAt)return true;
  expired();return false;
 };
 const request=(action,sessionToken,fields={})=>postJson(env,{action,sessionToken,...fields});
 const accept=result=>{
  if(result.active===true&&typeof result.token==='string'&&result.token.length>=32)token=result.token;
  else if(result.active===false&&result.token===null)token=null;
  else throw Error('invalid response');
 };
 async function show(session,reason){
  const started=++generation;
  authorized=null;token=null;busy=false;
  if(!session?.canManage||!session.sessionToken){
   lock(!configured?'認証未設定':reason==='logout'?'ログアウトしました。Googleでログインしてください。':'鍵の管理には管理者のGoogleログインが必要です。');
   return;
  }
  status.textContent='セッション確認中';refresh();
  try{
   const result=await request('magic_admin_status',session.sessionToken);
   if(started!==generation)return;
   if(session.expiresAt<=Date.now()){expired();return;}
   accept(result);authorized=session;status.textContent='管理者認証済み';refresh();
  }catch(error){
   if(started===generation)lock(error.authRejected?'管理者のGoogleアカウントでログインしてください。':'認証を確認できません。もう一度お試しください。');
  }
 }
 const authenticate=async response=>{
  if(busy||typeof response?.credential!=='string')return;
  await shared.authenticate({credential:response.credential});
 };
 const mutate=async action=>{
  if(!valid()||busy||(action==='issue'?!!token:!token))return;
  if(action!=='issue'&&!w.confirm(action==='rotate'?'旧リンクを無効にして再発行しますか？':'既存リンクを無効化しますか？'))return;
  const started=generation,proof=authorized.sessionToken;
  busy=true;refresh();status.textContent='処理中…';
  try{
   const fields={expectedToken:token};
   if(action!=='revoke')fields.newToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
   const result=await request('magic_admin_'+action,proof,fields);
   if(started!==generation||!valid())return;
   accept(result);status.textContent=action==='revoke'?'リンクを無効化しました':'リンクを発行しました';
  }catch(error){
   if(started!==generation||!valid())return;
   if(error.authRejected){lock('Googleで再ログインしてください。');return;}
   // A failed write might have landed. Refresh state, never replay the write.
   try{
    const result=await request('magic_admin_status',proof);
    if(started!==generation||!valid())return;
    accept(result);status.textContent='操作結果を確認できませんでした。現在の状態を表示しています。';
   }catch{if(started===generation)lock('操作結果を確認できません。Googleでログインして状態を確認してください。');}
  }finally{if(started===generation){busy=false;refresh();}}
 };
 const copy=async()=>{
  if(!valid()||!token||busy)return;
  const url=new URL('../',location.href);url.hash=new URLSearchParams({magic:token}).toString();
  try{await clipboard.writeText(url.href);status.textContent='リンクをコピーしました';}
  catch{status.textContent='リンクをコピーできませんでした';}
 };
 get('copy-link').addEventListener('click',copy);
 for(const action of ['issue','rotate','revoke'])get(action).addEventListener('click',()=>mutate(action));
 logout.addEventListener('click',()=>shared.logout());
 refresh();shared.start();
 return {authenticate,mutate,copy};
}
/* c8 ignore start -- browser bootstrap */
if(typeof document!=='undefined'&&document.getElementById('management')){
 const env={document,window,location,history,fetch:window.fetch.bind(window),AbortSignal,crypto,navigator,setTimeout:window.setTimeout.bind(window),clearTimeout:window.clearTimeout.bind(window),setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),localStorage};
 watchBuildVersion(env);
 createMagicAdmin(env);
}
/* c8 ignore stop */
