import {createScreenSession,isLoggedIn} from './session.mjs';
import {startKeepAwake,initialKeepAwake} from './tv.mjs';

// Sign-in state shared with the other screens and tabs.
export function installSession(app){
 const {env,io,ui,view,address}=app;
 const showAuthed=()=>{for(const el of [ui.logout,ui.pptxSave,ui.editLink,ui.deleteButton,ui.prev,ui.next])el.hidden=false;};
 const session=createScreenSession(env,{
  show(next,reason){
   if(reason==='logout'||(!isLoggedIn(next)&&view.linked)){
    view.linked=false;io.location.replace(address.page().href);
   }else if(isLoggedIn(next)){
    if(view.linked&&(next.endpoint!==view.realtime.endpoint||next.viewToken!==view.realtime.viewToken)){io.location.reload();return;}
    ui.login.hidden=true;showAuthed();view.realtime=next;
    if(!view.linked){view.linked=true;view.last=Date.now();app.startAuthed();}
   }else if(io.window.BOARD_ENDPOINT&&io.window.GOOGLE_CLIENT_ID)startLogin();
   else app.setStatus('未設定');
  },
  onPending:()=>{app.setStatus('確認中');},
  onFailure:()=>{app.setStatus('ログイン失敗');},
 });
 app.session=session;
 app.onCredential=resp=>session.authenticate(resp);
 function startLogin(){
  ui.login.hidden=false;
  app.setStatus('ログイン');
  const init=()=>{env.google.accounts.id.initialize({client_id:io.window.GOOGLE_CLIENT_ID,callback:app.onCredential});
   env.google.accounts.id.renderButton(io.document.getElementById('gbtn'),{theme:'outline',size:'large'});
   env.google.accounts.id.prompt();};
  if(env.google?.accounts?.id)init(); else io.setTimeout(startLogin,300);
 }
 app.startLogin=startLogin;
}

// Default: TV on, PC/phone off (no side effects); banner toggle can enable anywhere.
export function installKeepAwake(app){
 const {env,io,ui}=app;
 const kaEnv={document:io.document,navigator:env.navigator??io.window.navigator??{},location:io.location,setInterval:io.setInterval,clearInterval:io.clearInterval};
 let stored=null;try{stored=io.localStorage.getItem('wb-keep-awake');}catch{}
 let keepAwake=initialKeepAwake({stored,userAgent:kaEnv.navigator.userAgent,search:io.location.search})?startKeepAwake(kaEnv):{enabled:false,stop(){}};
 const render=()=>{ui.keepAwake.textContent=keepAwake.enabled?'☀ ON':'☀ OFF';ui.keepAwake.setAttribute('aria-pressed',String(keepAwake.enabled));};
 render();
 ui.keepAwake.addEventListener('click',()=>{
  if(keepAwake.enabled){keepAwake.stop();keepAwake={enabled:false,stop(){}};}
  else keepAwake=startKeepAwake(kaEnv,{fullscreen:true});
  try{io.localStorage.setItem('wb-keep-awake',keepAwake.enabled?'1':'0');}catch{}
  render();
 });
 return {get current(){return keepAwake;}};
}

// Offer a reload when a newer build has been deployed.
export function installVersionCheck(app){
 const {io,ui}=app;const {document,location,performance}=io;
 const buildVersion=doc=>doc.querySelector('meta[name="whiteboard-build"]')?.content;
 const currentBuild=buildVersion(document), validBuild=value=>/^[a-f0-9]{20}$/.test(value??'');
 const VERSION_INTERVAL_MS=60_000;
 let lastVersionCheck=-Infinity,checkingVersion=false;
 async function checkVersion(){
  if(!validBuild(currentBuild)||!ui.update.hidden||checkingVersion||document.hidden||performance.now()-lastVersionCheck<5_000)return;
  checkingVersion=true;lastVersionCheck=performance.now();
  try{
   const url=new URL('.',location.href);
   url.searchParams.set('wb_check',String(Date.now()));
   const response=await io.fetch(url,{cache:'no-store',signal:io.AbortSignal.timeout(5000)});
   if(!response.ok)return;
   const newest=buildVersion(new io.DOMParser().parseFromString(await response.text(),'text/html'));
   if(validBuild(newest)&&newest!==currentBuild)ui.update.hidden=false;
  }catch{}finally{checkingVersion=false;}
 }
 app.checkVersion=checkVersion;
 ui.update.addEventListener('click',()=>{
  const next=app.address.page();
  next.search=location.search;next.searchParams.delete('id');next.searchParams.set('v',String(Date.now()));
  location.replace(next.href);
 });
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkVersion();});
 if(validBuild(currentBuild)){
  checkVersion();
  const versionTimer=io.setInterval(checkVersion,VERSION_INTERVAL_MS);
  io.window.addEventListener('pagehide',event=>{if(!event.persisted)io.clearInterval(versionTimer);});
 }
}
