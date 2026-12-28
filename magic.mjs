import {createScreenSession,isLoggedIn,postJson,watchBuildVersion} from './session.mjs';
import {createGoogleLogin} from './screen-login.mjs';

// The management UI lives on Pages with the same session as view/post.
// Only GAS verifies owner permission and changes the single magic token.
export function createMagicAdmin(env){
 const {document:d,window:w,location,crypto,navigator:{clipboard},setTimeout}=env;
 const get=id=>d.getElementById(id);
 const management=get('management'),status=get('status'),login=get('login'),state=get('state'),logout=get('logout');
 const actions=['issue','rotate','revoke'],buttons=['copy-link',...actions];
 const configured=Boolean(w.BOARD_ENDPOINT&&w.GOOGLE_CLIENT_ID);
 let loginRendered=false,session=null,epoch=0,token=null,unlocked=false,busy=false,authenticating=false;
 const owner=s=>configured&&isLoggedIn(s)&&s.canManage===true&&s.sessionToken&&s.authority===w.BOARD_ENDPOINT&&s.expiresAt>Date.now();
 const refresh=()=>{
  management.hidden=!unlocked;login.hidden=unlocked||busy||authenticating;
  logout.hidden=!isLoggedIn(session);state.textContent=token?'発行済み':'未発行';
  for(const id of buttons)get(id).disabled=busy||authenticating||!unlocked||(id==='issue'?!!token:!token);
 };
 const shared=createScreenSession(env,{
  show,
  onPending:()=>{status.textContent='認証確認中';},
  onFailure:reason=>{status.textContent=reason==='logout'?'このブラウザからログアウトしましたが、サーバーでの失効を確認できませんでした。':'許可リストのGoogleアカウントでログインしてください。';},
 });
 const startLogin=createGoogleLogin({
  getGoogle:()=>w.google,clientId:()=>w.GOOGLE_CLIENT_ID,button:()=>login,
  callback:response=>authenticate(response),setTimeout,document:d,
  canStart:()=>configured&&!loginRendered,
  markStarted:()=>{loginRendered=true;},
 });
 const same=(generation,captured)=>epoch===generation&&session===captured;
 const request=async(action,captured,fields={})=>{
  if(!owner(captured))throw Error('owner session unavailable');
  return postJson(env,{action,sessionToken:captured.sessionToken,...fields});
 };
 function accept(result){
  if(result.active===true&&typeof result.token==='string'&&result.token.length>=32)token=result.token;
  else if(result.active===false&&result.token===null)token=null;
  else throw Error('invalid response');
 }
 function lock(message){
  token=null;unlocked=false;busy=false;status.textContent=message;refresh();startLogin();
 }
 async function show(next,reason){
  const generation=++epoch;session=next;token=null;unlocked=false;busy=false;
  if(!owner(next)){
   lock(!configured?'認証未設定':reason==='logout'?'ログアウトしました。Googleでログインしてください。':'鍵の管理にはGoogleログインが必要です。');
   return;
  }
  busy=true;status.textContent='セッション確認中';refresh();
  try{
   const result=await request('magic_admin_status',next);
   if(!same(generation,next))return;
   if(!owner(next))throw Error('expired session');
   accept(result);unlocked=true;status.textContent='認証済み';
  }catch{
   if(same(generation,next))lock('管理者認証に失敗しました。Googleで再ログインしてください。');
  }finally{if(same(generation,next)){busy=false;refresh();}}
 }
 async function authenticate(response){
  if(busy||authenticating||typeof response?.credential!=='string')return;
  authenticating=true;refresh();
  try{await shared.authenticate({credential:response.credential});}
  finally{authenticating=false;refresh();}
 }
 async function mutate(action){
  if(!actions.includes(action)||!unlocked||busy||authenticating||!owner(session)||(action==='issue'?!!token:!token))return;
  if(action!=='issue'&&!w.confirm(action==='rotate'?'旧リンクを無効にして再発行しますか？':'既存リンクを無効化しますか？'))return;
  const generation=epoch,captured=session;busy=true;refresh();status.textContent='処理中…';
  try{
   const fields={expectedToken:token};
   if(action!=='revoke')fields.newToken=Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
   const result=await request('magic_admin_'+action,captured,fields);
   if(!same(generation,captured))return;
   if(!owner(captured))throw Error('expired session');
   accept(result);status.textContent=action==='revoke'?'リンクを無効化しました':'リンクを発行しました';
  }catch{
   // Never retry an uncertain mutation. A read-only reconciliation returns
   // the current authoritative token, or leaves the owner screen locked.
   if(!same(generation,captured))return;
   try{
    const result=await request('magic_admin_status',captured);
    if(!same(generation,captured))return;
    if(!owner(captured))throw Error('expired session');
    accept(result);status.textContent='操作結果を確認できませんでした。現在の状態を表示しています。';
   }catch{if(same(generation,captured))lock('操作結果を確認できません。Googleでログインして状態を確認してください。');}
  }finally{if(same(generation,captured)){busy=false;refresh();}}
 }
 async function copy(){
  if(!unlocked||!token||busy||authenticating||!owner(session))return;
  const generation=epoch,captured=session,url=new URL('../',location.href);
  url.hash=new URLSearchParams({magic:token}).toString();
  try{await clipboard.writeText(url.href);if(same(generation,captured))status.textContent='リンクをコピーしました';}
  catch{if(same(generation,captured))status.textContent='リンクをコピーできませんでした';}
 }
 get('copy-link').addEventListener('click',copy);
 for(const action of actions)get(action).addEventListener('click',()=>mutate(action));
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
