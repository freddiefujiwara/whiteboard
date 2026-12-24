import {createScreenSession,isLoggedIn,postJson,watchBuildVersion} from './session.mjs';

export function createMagicAdmin(env){
 const {document:d,window:w,location,crypto,navigator:{clipboard},setTimeout,clearTimeout}=env;
 const get=id=>d.getElementById(id);
 const management=get('management'),status=get('status'),login=get('login'),state=get('state'),logout=get('logout');
 const buttons=['copy-link','issue','rotate','revoke'];
 const configured=Boolean(w.BOARD_ENDPOINT&&w.GOOGLE_CLIENT_ID);
 let loginRendered=false,token=null,credential=null,busy=false,generation=0,expiresAt=0,timer;
 const shared=createScreenSession(env,{
  show(session,reason){
   if(!session&&(reason==='logout'||reason==='storage'))lock('ログアウトしました。Googleでログインしてください。');
   else if(!credential){
    status.textContent=configured?'鍵の管理にはGoogleログインが必要です。':'認証未設定';
    if(configured)startLogin();
   }
   refresh();
  },
  onPending(){},onFailure(){},
 });
 const refresh=()=>{
  management.hidden=!credential;login.hidden=Boolean(credential);
  logout.hidden=!credential&&!isLoggedIn(shared.session);
  state.textContent=token?'発行済み':'未発行';
  for(const id of buttons)get(id).disabled=busy||!credential||(id==='issue'?!!token:!token);
 };
 const lock=message=>{
  generation++;credential=null;token=null;expiresAt=0;clearTimeout(timer);
  status.textContent=message;refresh();startLogin();
 };
 const expired=()=>lock('Google認証の期限が切れました。鍵画面だけ再ログインしてください。');
 const valid=()=>{
  if(!credential)return false;
  if(Date.now()<expiresAt)return true;
  expired();return false;
 };
 const startLogin=()=>{
  if(!configured||credential||loginRendered)return;
  if(!w.google?.accounts?.id){setTimeout(startLogin,300);return;}
  loginRendered=true;
  w.google.accounts.id.initialize({client_id:w.GOOGLE_CLIENT_ID,callback:authenticate});
  w.google.accounts.id.renderButton(login,{theme:'outline',size:'large'});
 };
 const request=(action,proof,fields={})=>postJson(env,{action,credential:proof,...fields});
 const accept=result=>{
  if(result.active===true&&typeof result.token==='string'&&result.token.length>=32)token=result.token;
  else if(result.active===false&&result.token===null)token=null;
  else throw Error('invalid response');
 };
 const authenticate=async response=>{
  if(busy||typeof response?.credential!=='string')return;
  const started=generation,proof=response.credential;
  busy=true;status.textContent='認証確認中';refresh();
  try{
   const result=await request('magic_admin_status',proof);
   if(started!==generation)return;
   if(!Number.isSafeInteger(result.expiresAt)||result.expiresAt*1000<=Date.now()){expired();return;}
   accept(result);credential=proof;expiresAt=result.expiresAt*1000;
   timer=setTimeout(expired,expiresAt-Date.now());
   status.textContent='管理者認証済み';
   if(!isLoggedIn(shared.session))await shared.authenticate({credential:proof});
  }catch(error){if(started===generation)lock(error.authRejected?'管理者のGoogleアカウントでログインしてください。':'認証を確認できません。もう一度お試しください。');}
  finally{busy=false;refresh();}
 };
 const mutate=async action=>{
  if(!valid()||busy||(action==='issue'?!!token:!token))return;
  if(action!=='issue'&&!w.confirm(action==='rotate'?'旧リンクを無効にして再発行しますか？':'既存リンクを無効化しますか？'))return;
  const started=generation;
  busy=true;refresh();status.textContent='処理中…';
  try{
   const fields={expectedToken:token};
   if(action!=='revoke')fields.newToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
   const result=await request('magic_admin_'+action,credential,fields);
   if(started!==generation||!valid())return;
   accept(result);status.textContent=action==='revoke'?'リンクを無効化しました':'リンクを発行しました';
  }catch(error){
   if(started!==generation||!valid())return;
   if(error.authRejected){lock('Googleで再ログインしてください。');return;}
   // A failed write might have landed. Refresh state, never replay the write.
   try{
    const result=await request('magic_admin_status',credential);
    if(started!==generation||!valid())return;
    accept(result);status.textContent='操作結果を確認できませんでした。現在の状態を表示しています。';
   }catch{if(started===generation)lock('操作結果を確認できません。Googleでログインして状態を確認してください。');}
  }finally{busy=false;refresh();}
 };
 const copy=async()=>{
  if(!valid()||!token||busy)return;
  const url=new URL('../',location.href);url.hash=new URLSearchParams({magic:token}).toString();
  try{await clipboard.writeText(url.href);status.textContent='リンクをコピーしました';}
  catch{status.textContent='コピーできませんでした';}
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
