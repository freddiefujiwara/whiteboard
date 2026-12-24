import {createScreenSession,isLoggedIn,watchBuildVersion} from './session.mjs';
import {createGoogleLogin} from './screen-login.mjs';

// The key-management screen itself is served from GAS (?page=magic).
// This Pages route is only the seamless hand-over: it shares the same
// login session as viewing/posting, and once an allowlisted Google
// session exists it redirects to the GAS screen with the session in
// the fragment (never sent to the server). A magic link alone has no
// session token, so it can never reach key management.
export function keyScreenUrl(endpoint,sessionToken){
 const url=new URL(endpoint);
 url.searchParams.set('page','magic');
 url.hash=new URLSearchParams({session:sessionToken}).toString();
 return url.href;
}
export function createMagicAdmin(env){
 const {document:d,window:w,location,setTimeout}=env;
 const get=id=>d.getElementById(id);
 const status=get('status'),login=get('login'),logout=get('logout');
 const configured=Boolean(w.BOARD_ENDPOINT&&w.GOOGLE_CLIENT_ID);
 let loginRendered=false,redirected=false;
 const shared=createScreenSession(env,{
  show,
  onPending:()=>{status.textContent='認証確認中';},
  onFailure:reason=>{
   status.textContent=reason==='logout'?'このブラウザからログアウトしましたが、サーバーでの失効を確認できませんでした。':'許可リストのGoogleアカウントでログインしてください。';
  },
 });
 const startLogin=createGoogleLogin({
  getGoogle:()=>w.google,clientId:()=>w.GOOGLE_CLIENT_ID,button:()=>login,
  callback:response=>authenticate(response),setTimeout,
  canStart:()=>configured&&!loginRendered,
  markStarted:()=>{loginRendered=true;},
 });
 function show(session,reason){
  logout.hidden=!isLoggedIn(session);
  if(session?.canManage&&session.sessionToken&&configured){
   if(!redirected){
    redirected=true;
    status.textContent='鍵画面へ移動しています';
    location.replace(keyScreenUrl(w.BOARD_ENDPOINT,session.sessionToken));
   }
   return;
  }
  redirected=false;
  login.hidden=false;
  status.textContent=!configured?'認証未設定'
   :reason==='logout'?'ログアウトしました。Googleでログインしてください。'
   :'鍵の管理にはGoogleログインが必要です。';
  startLogin();
 }
 const authenticate=async response=>{
  if(typeof response?.credential!=='string')return;
  await shared.authenticate({credential:response.credential});
 };
 logout.addEventListener('click',()=>shared.logout());
 shared.start();
 return {authenticate};
}
/* c8 ignore start -- browser bootstrap */
if(typeof document!=='undefined'&&document.getElementById('login')){
 const env={document,window,location,history,fetch:window.fetch.bind(window),AbortSignal,crypto,navigator,setTimeout:window.setTimeout.bind(window),clearTimeout:window.clearTimeout.bind(window),setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),localStorage};
 watchBuildVersion(env);
 createMagicAdmin(env);
}
/* c8 ignore stop */
