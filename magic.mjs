import {request} from './post-transport.mjs';
import {readCredential,saveCredential,clearCredential,clearSession} from './session.mjs';

export function createMagicAdmin(env){
 const {document:d,window:w,location,fetch,AbortSignal,crypto,navigator:{clipboard},setTimeout,localStorage}=env;
 const get=id=>d.getElementById(id);
 const management=get('management'),status=get('status'),login=get('login'),state=get('state');
 const buttons=['copy-link','issue','rotate','revoke','lock'];
 let credential=null,token=null,unlocked=false,busy=false;
 const refresh=()=>{
  management.hidden=!unlocked;login.hidden=unlocked;
  state.textContent=token?'発行済み':'未発行';
  for(const id of buttons)get(id).disabled=busy||!unlocked||(id==='issue'?!!token:id==='lock'?false:!token);
 };
 const reset=(message,clear=clearCredential)=>{credential=null;token=null;unlocked=false;busy=false;clear(localStorage);status.textContent=message;refresh();};
 const load=async (action,fields={})=>{
  const result=await request(fetch,AbortSignal,w.BOARD_ENDPOINT,{action,credential,...fields});
  if(result.active===true&&typeof result.token==='string'&&result.token.length>=32)token=result.token;
  else if(result.active===false&&result.token===null)token=null;
  else throw Error('invalid response');
  unlocked=true;
 };
 const authenticate=async response=>{
  if(busy||typeof response?.credential!=='string')return;
  credential=response.credential;busy=true;refresh();
  try{await load('magic_admin_status');saveCredential(localStorage,credential);status.textContent='管理者認証済み';}
  catch{reset('管理者認証に失敗しました。Googleで再ログインしてください。');}
  finally{busy=false;refresh();}
 };
 const restore=async()=>{
  const saved=readCredential(localStorage);
  if(!saved||busy||unlocked)return;
  credential=saved;busy=true;refresh();
  try{await load('magic_admin_status');status.textContent='管理者認証済み';}
  catch{reset('セッションが切れました。Googleで再ログインしてください。');}
  finally{busy=false;refresh();}
 };
 const startLogin=()=>{
  if(!w.google?.accounts?.id){setTimeout(startLogin,300);return;}
  w.google.accounts.id.initialize({client_id:w.GOOGLE_CLIENT_ID,callback:authenticate});
  w.google.accounts.id.renderButton(login,{theme:'outline',size:'large'});
 };
 const start=()=>{
  if(!w.BOARD_ENDPOINT||!w.GOOGLE_CLIENT_ID){reset('認証未設定');return;}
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
  }catch{reset('結果を確認できません。Googleで再ログインして現在の状態を確認してください。');}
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
 get('lock').addEventListener('click',()=>{if(!busy)reset('管理を終了しました。',clearSession);});
 refresh();start();
 return {authenticate,mutate,copy,restore};
}
/* c8 ignore start -- browser bootstrap */
if(typeof document!=='undefined'&&document.getElementById('management'))createMagicAdmin({document,window,location,fetch:window.fetch.bind(window),AbortSignal,crypto,navigator,setTimeout:window.setTimeout.bind(window),localStorage});
/* c8 ignore stop */
