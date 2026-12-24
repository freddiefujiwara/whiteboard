import {createScreenSession,hasAdmin,isLoggedIn,watchBuildVersion} from './session.mjs';

export function createMagicAdmin(env){
 const {document:d,window:w,location,crypto,navigator:{clipboard},setTimeout}=env;
 const get=id=>d.getElementById(id);
 const management=get('management'),status=get('status'),login=get('login'),state=get('state'),logout=get('logout');
 const buttons=['copy-link','issue','rotate','revoke'];
 let loginRendered=false;
 let token=null,unlocked=false,busy=false,proof=null,ready=false;
 const shared=createScreenSession(env,{
  show(session,reason){
   if(reason==='upgrading'){status.textContent='認証確認中';refresh();return;}
   return sync(session);
  },
  onPending:()=>{status.textContent='認証確認中';},
  onFailure:()=>{if(!unlocked)status.textContent='ログイン失敗。Googleでログインしてください。';},
 });
 const refresh=()=>{
  management.hidden=!unlocked;login.hidden=unlocked;
  logout.hidden=!isLoggedIn(shared.session);
  state.textContent=ready?(token?'発行済み':'未発行'):'状態未確認';
  for(const id of buttons)get(id).disabled=busy||!unlocked||!ready||(id==='issue'?!!token:!token);
 };
 const lockedStatus=session=>isLoggedIn(session)
  ?'ログイン済みですが管理権限がありません。Googleでログインしてください。'
  :'Googleでログインしてください。';
 // Same session, same restore as the display/post screens: a saved admin
 // permission shows management immediately, then the server check runs in
 // the background instead of making this screen wait behind a login UI.
 const unlock=async()=>{
  unlocked=true;busy=true;status.textContent='管理者認証済み';refresh();
  try{await load('magic_admin_status');}
  catch(error){if(unlocked)reportFailure(error,'状態を確認できません。');}
  finally{finish();}
 };
 const adminProof=session=>session?.adminToken??session?.credential??null;
 const finish=()=>{
  busy=false;
  const next=adminProof(shared.session);
  if(next&&proof!==next)sync(shared.session);
  else{proof=next;refresh();}
 };
 const sync=session=>{
  const next=adminProof(session);
  if(next!==proof){unlocked=false;token=null;ready=false;}
  if(w.BOARD_ENDPOINT&&isLoggedIn(session)&&hasAdmin(session)&&!busy&&!unlocked){proof=next;return unlock();}
  if(!busy||!next)proof=next;
  if(!unlocked){
   status.textContent=w.BOARD_ENDPOINT&&w.GOOGLE_CLIENT_ID?lockedStatus(session):'認証未設定';
   if(w.BOARD_ENDPOINT&&w.GOOGLE_CLIENT_ID)startLogin();
  }
  refresh();
 };
 const load=async(action,fields={})=>{
  const result=await shared.adminRequest(action,fields);
  if(result.active===true&&typeof result.token==='string'&&result.token.length>=32)token=result.token;
  else if(result.active===false&&result.token===null)token=null;
  else throw Error('invalid response');
  ready=true;
 };
 const reportFailure=(error,message)=>{
  ready=false;token=null;
  if(error.authRejected){unlocked=false;status.textContent=message+'Googleで再ログインしてください。';startLogin();}
  else status.textContent=message+'セッションは保持しています。再読み込みしてください。';
 };
 const authenticate=response=>{
  if(!busy&&typeof response?.credential==='string')return shared.authenticate(response);
 };
 const restore=()=>shared.start();
 const startLogin=()=>{
  if(unlocked||loginRendered)return;
  if(!w.google?.accounts?.id){setTimeout(startLogin,300);return;}
  loginRendered=true;
  w.google.accounts.id.initialize({client_id:w.GOOGLE_CLIENT_ID,callback:authenticate});
  w.google.accounts.id.renderButton(login,{theme:'outline',size:'large'});
 };
 const mutate=async action=>{
  if(!unlocked||!ready||busy||(action==='issue'?!!token:!token))return;
  if(action!=='issue'&&!w.confirm(action==='rotate'?'旧リンクを無効にして再発行しますか？':'既存リンクを無効化しますか？'))return;
  busy=true;refresh();status.textContent='処理中…';
  try{
   const fields={expectedToken:token};
   if(action!=='revoke')fields.newToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
   await load('magic_admin_'+action,fields);status.textContent=action==='revoke'?'リンクを無効化しました':'リンクを発行しました';
  }catch(error){if(unlocked)reportFailure(error,'結果を確認できません。');}
  finally{finish();}
 };
 const copy=async()=>{
  if(!unlocked||!token||busy)return;
  const url=new URL('../',location.href);url.hash=new URLSearchParams({magic:token}).toString();
  try{await clipboard.writeText(url.href);status.textContent='リンクをコピーしました';}
  catch{status.textContent='コピーできませんでした';}
 };
 get('copy-link').addEventListener('click',copy);
 for(const action of ['issue','rotate','revoke'])get(action).addEventListener('click',()=>mutate(action));
 logout.addEventListener('click',()=>shared.logout());
 refresh();restore();
 return {authenticate,mutate,copy,restore};
}
/* c8 ignore start -- browser bootstrap */
if(typeof document!=='undefined'&&document.getElementById('management')){
 const env={document,window,location,history,fetch:window.fetch.bind(window),AbortSignal,crypto,navigator,setTimeout:window.setTimeout.bind(window),setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),localStorage};
 watchBuildVersion(env);
 createMagicAdmin(env);
}
/* c8 ignore stop */
