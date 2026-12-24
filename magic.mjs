import {createSharedSession,hasAdmin,isLoggedIn,watchBuildVersion} from './session.mjs';

export function createMagicAdmin(env){
 const {document:d,window:w,location,crypto,navigator:{clipboard},setTimeout}=env;
 const get=id=>d.getElementById(id);
 const management=get('management'),status=get('status'),login=get('login'),state=get('state');
 const buttons=['copy-link','issue','rotate','revoke','lock'];
 let token=null,unlocked=false,busy=false;
 const refresh=()=>{
  management.hidden=!unlocked;login.hidden=unlocked;
  state.textContent=token?'発行済み':'未発行';
  for(const id of buttons)get(id).disabled=busy||!unlocked||(id==='issue'?!!token:id==='lock'?false:!token);
 };
 const shared=createSharedSession(env,session=>{
  if(!hasAdmin(session)&&unlocked){unlocked=false;token=null;refresh();}
 });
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
   await load('magic_admin_status');
   status.textContent='管理者認証済み';
  }catch{unlocked=false;token=null;status.textContent='管理者認証に失敗しました。Googleで再ログインしてください。';}
  finally{busy=false;refresh();}
 };
 const restore=async()=>{
  const session=shared.restore();
  if(busy||unlocked)return;
  if(!hasAdmin(session)){
   status.textContent=isLoggedIn(session)
    ?'ログイン済みですが管理権限がありません。Googleでログインしてください。'
    :'Googleでログインしてください。';
   refresh();return;
  }
  busy=true;refresh();
  try{await load('magic_admin_status');status.textContent='管理者認証済み';}
  catch{unlocked=false;token=null;status.textContent='セッションが切れました。Googleで再ログインしてください。';}
  finally{busy=false;refresh();}
 };
 const startLogin=()=>{
  if(!w.google?.accounts?.id){setTimeout(startLogin,300);return;}
  w.google.accounts.id.initialize({client_id:w.GOOGLE_CLIENT_ID,callback:authenticate});
  w.google.accounts.id.renderButton(login,{theme:'outline',size:'large'});
 };
 const start=()=>{
  if(!w.BOARD_ENDPOINT||!w.GOOGLE_CLIENT_ID){status.textContent='認証未設定';refresh();return;}
  restore();startLogin();
 };
 const mutate=async action=>{
  if(!unlocked||busy||(action==='issue'?!!token:!token))return;
  if(action!=='issue'&&!w.confirm(action==='rotate'?'旧リンクを無効にして再発行しますか？':'既存リンクを無効化しますか？'))return;
  busy=true;refresh();status.textContent='処理中…';
  try{
   const fields={expectedToken:token};
   if(action!=='revoke')fields.newToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
   await load('magic_admin_'+action,fields);status.textContent=action==='revoke'?'リンクを無効化しました':'リンクを発行しました';
  }catch{unlocked=false;token=null;status.textContent='結果を確認できません。Googleで再ログインして現在の状態を確認してください。';}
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
 get('lock').addEventListener('click',()=>{
  if(busy)return;
  shared.logout();unlocked=false;token=null;
  status.textContent='管理を終了しました。';refresh();
 });
 refresh();start();
 return {authenticate,mutate,copy,restore};
}
/* c8 ignore start -- browser bootstrap */
if(typeof document!=='undefined'&&document.getElementById('management')){
 const env={document,window,location,fetch:window.fetch.bind(window),AbortSignal,crypto,navigator,setTimeout:window.setTimeout.bind(window),setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),localStorage};
 watchBuildVersion(env);
 createMagicAdmin(env);
}
/* c8 ignore stop */
