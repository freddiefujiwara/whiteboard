import {createSharedSession,hasAdmin,isLoggedIn,watchBuildVersion} from './session.mjs';

export function createMagicAdmin(env){
 const {document:d,window:w,location,crypto,navigator:{clipboard},setTimeout}=env;
 const history=env.history??{replaceState(){}};
 const get=id=>d.getElementById(id);
 const management=get('management'),status=get('status'),login=get('login'),state=get('state'),logout=get('logout');
 const buttons=['copy-link','issue','rotate','revoke'];
 let loginRendered=false;
 let token=null,unlocked=false,busy=false;
 const shared=createSharedSession(env,session=>sync(session));
 const refresh=()=>{
  management.hidden=!unlocked;login.hidden=unlocked;
  logout.hidden=!isLoggedIn(shared.session);
  state.textContent=token?'発行済み':'未発行';
  for(const id of buttons)get(id).disabled=busy||!unlocked||(id==='issue'?!!token:!token);
 };
 const lockedStatus=session=>isLoggedIn(session)
  ?'ログイン済みですが管理権限がありません。Googleでログインしてください。'
  :'Googleでログインしてください。';
 // Same session, same restore as the display/post screens: a saved admin
 // permission shows management immediately, then the server check runs in
 // the background instead of making this screen wait behind a login UI.
 const unlock=async()=>{
  unlocked=true;status.textContent='管理者認証済み';refresh();
  busy=true;refresh();
  try{await load('magic_admin_status');status.textContent='管理者認証済み';}
  catch(error){if(error.authRejected){unlocked=false;token=null;status.textContent='セッションが切れました。Googleで再ログインしてください。';startLogin();}else status.textContent='状態を確認できません。セッションは保持しています。再読み込みしてください。';}
  finally{busy=false;refresh();}
 };
 const sync=session=>{
  if(busy)return;
  if(hasAdmin(session)&&!unlocked){unlock();return;}
  if(!hasAdmin(session)&&unlocked){unlocked=false;token=null;status.textContent=lockedStatus(session);startLogin();}
  else if(!unlocked)status.textContent=lockedStatus(session);
  refresh();
 };
 const load=async(action,fields={})=>{
  const result=await shared.adminRequest(action,fields);
  if(result.active===true&&typeof result.token==='string'&&result.token.length>=32)token=result.token;
  else if(result.active===false&&result.token===null)token=null;
  else throw Error('invalid response');
  unlocked=true;
 };
 const authenticate=async response=>{
  if(busy||typeof response?.credential!=='string')return;
  busy=true;refresh();
  try{
   await shared.loginGoogle(response.credential);
   unlocked=true;status.textContent='管理者認証済み';refresh();
   await load('magic_admin_status');
   status.textContent='管理者認証済み';
  }catch{unlocked=false;token=null;status.textContent='管理者認証に失敗しました。Googleで再ログインしてください。';startLogin();}
  finally{busy=false;refresh();}
 };
 const restore=async()=>{
  const session=shared.restore();
  if(busy||unlocked)return;
  if(hasAdmin(session)){await unlock();return;}
  status.textContent=lockedStatus(session);
  refresh();startLogin();
 };
 const startLogin=()=>{
  if(unlocked||loginRendered)return;
  if(!w.google?.accounts?.id){setTimeout(startLogin,300);return;}
  loginRendered=true;
  w.google.accounts.id.initialize({client_id:w.GOOGLE_CLIENT_ID,callback:authenticate});
  w.google.accounts.id.renderButton(login,{theme:'outline',size:'large'});
 };
 const start=async()=>{
  if(!w.BOARD_ENDPOINT||!w.GOOGLE_CLIENT_ID){status.textContent='認証未設定';refresh();return;}
  const magic=new URLSearchParams((location.hash??'').slice(1)).get('magic');
  if(magic){
   try{
    const session=await shared.loginMagic(magic);
    const u=new URL(location.href);u.hash='';
    history.replaceState(null,'',u.pathname+u.search);
    if(hasAdmin(session)){await unlock();return;}
    status.textContent=lockedStatus(session);refresh();startLogin();return;
   }catch{status.textContent='ログイン失敗';}
  }
  restore();
 };
 const mutate=async action=>{
  if(!unlocked||busy||(action==='issue'?!!token:!token))return;
  if(action!=='issue'&&!w.confirm(action==='rotate'?'旧リンクを無効にして再発行しますか？':'既存リンクを無効化しますか？'))return;
  busy=true;refresh();status.textContent='処理中…';
  try{
   const fields={expectedToken:token};
   if(action!=='revoke')fields.newToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
   await load('magic_admin_'+action,fields);status.textContent=action==='revoke'?'リンクを無効化しました':'リンクを発行しました';
  }catch(error){if(error.authRejected){unlocked=false;token=null;status.textContent='結果を確認できません。Googleで再ログインして現在の状態を確認してください。';startLogin();}else status.textContent='結果を確認できません。セッションは保持しています。再読み込みして現在の状態を確認してください。';}
  finally{busy=false;refresh();}
 };
 const copy=async()=>{
  if(!unlocked||!token||busy)return;
  const url=new URL('../',location.href);url.hash=new URLSearchParams({magic:token}).toString();
  try{await clipboard.writeText(url.href);status.textContent='リンクをコピーしました';}
  catch{status.textContent='コピーできませんでした';}
 };
 get('copy-link').addEventListener('click',copy);
 for(const action of ['issue','rotate','revoke'])get(action).addEventListener('click',()=>mutate(action));
 logout.addEventListener('click',()=>{
  if(busy)return;
  shared.logout();unlocked=false;token=null;
  status.textContent='ログアウトしました。Googleでログインしてください。';refresh();startLogin();
 });
 refresh();start();
 return {authenticate,mutate,copy,restore};
}
/* c8 ignore start -- browser bootstrap */
if(typeof document!=='undefined'&&document.getElementById('management')){
 const env={document,window,location,history,fetch:window.fetch.bind(window),AbortSignal,crypto,navigator,setTimeout:window.setTimeout.bind(window),setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),localStorage};
 watchBuildVersion(env);
 createMagicAdmin(env);
}
/* c8 ignore stop */
