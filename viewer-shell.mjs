import {historyId} from './history-sync.mjs';
import {createScreenSession,isLoggedIn,isBuildVersion,fetchNewestBuild} from './session.mjs';
import {createGoogleLogin} from './screen-login.mjs';
import {startKeepAwake,initialKeepAwake} from './tv.mjs';

// Sign-in state shared with the other screens and tabs.
export function installSession(app){
 const {env,io,ui,view,address}=app;
 const showAuthed=()=>{for(const el of [ui.logout,ui.pptxSave,ui.editLink,ui.deleteButton,ui.prev,ui.next,ui.sharedPicker])el.hidden=false;};
 const session=createScreenSession(env,{
  show(next,reason){
   if(reason==='logout'||(!isLoggedIn(next)&&(view.linked||app.transportAttempted))){
    app.disposeTransport?.();view.linked=false;app.refreshSharedPicker?.();io.location.replace(address.page().href);
   }else if(isLoggedIn(next)){
    if(view.linked&&(next.endpoint!==view.realtime.endpoint||next.viewToken!==view.realtime.viewToken||next.sessionToken!==view.realtime.sessionToken)){app.disposeTransport?.();io.location.reload();return;}
    ui.login.hidden=true;showAuthed();if(app.activateTransport){if(!view.linked)void app.activateTransport(next);return;}view.realtime=next;
    if(!view.linked){view.linked=true;view.last=Date.now();app.refreshLocalLayout?.();app.startAuthed();}
   }else if(io.window.BOARD_ENDPOINT&&io.window.GOOGLE_CLIENT_ID)startLogin();
   else app.setStatus('未設定');
  },
  onPending:()=>{app.setStatus('確認中');},
  onFailure:()=>{app.setStatus('ログイン失敗');},
 });
 app.session=session;
 app.onCredential=resp=>session.authenticate(resp);
 const startLogin=createGoogleLogin({
  getGoogle:()=>env.google,clientId:()=>io.window.GOOGLE_CLIENT_ID,
  button:()=>io.document.getElementById('gbtn'),callback:app.onCredential,
  setTimeout:io.setTimeout,prompt:true,document:io.document,
  onStart:()=>{ui.login.hidden=false;app.setStatus('ログイン');},
 });
 app.startLogin=startLogin;
}

// Default: TV on, PC/phone off (no side effects); banner toggle can enable anywhere.
export function installKeepAwake(app){
 const {env,io,ui}=app;
 const kaEnv={document:io.document,navigator:env.navigator??io.window.navigator??{},location:io.location,setInterval:io.setInterval,clearInterval:io.clearInterval};
 let stored=null;try{stored=io.localStorage.getItem('wb-keep-awake');}catch{}
 let keepAwake=initialKeepAwake({stored,userAgent:kaEnv.navigator.userAgent,search:io.location.search})?startKeepAwake(kaEnv):{enabled:false,stop(){}};
 const render=()=>{const on=keepAwake.enabled;ui.keepAwake.innerHTML=on?'<svg width="22" height="16" viewBox="0 0 24 18" aria-hidden="true" focusable="false"><rect x="2" y="2" width="20" height="12" rx="2" fill="#fbbf24" stroke="#d97706" stroke-width="2"/><circle cx="12" cy="8" r="2.6" fill="#fff7d6"/><path d="M12 14v2M8 17h8" fill="none" stroke="#d97706" stroke-width="2" stroke-linecap="round"/></svg>':'<svg width="22" height="16" viewBox="0 0 24 18" aria-hidden="true" focusable="false"><rect x="2" y="2" width="20" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 14v2M8 17h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';ui.keepAwake.setAttribute('aria-pressed',String(on));const label=on?'画面常時表示中（スクリーンセーバー対策ON）。押すと通常表示に戻ります':'通常表示中（スクリーンセーバー対策OFF）。押すと画面を常時表示します';ui.keepAwake.setAttribute('title',label);ui.keepAwake.setAttribute('aria-label',label);};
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
 const currentBuild=buildVersion(document), validBuild=isBuildVersion;
 const VERSION_INTERVAL_MS=60_000;
 let lastVersionCheck=-Infinity,checkingVersion=false;
 async function checkVersion(){
  if(!validBuild(currentBuild)||!ui.update.hidden||checkingVersion||document.hidden||performance.now()-lastVersionCheck<5_000)return;
  checkingVersion=true;lastVersionCheck=performance.now();
  try{
   const newest=await fetchNewestBuild(io,text=>buildVersion(new io.DOMParser().parseFromString(text,'text/html')));
   if(!newest)return;
   if(validBuild(newest)&&newest!==currentBuild)ui.update.hidden=false;
  }catch{}finally{checkingVersion=false;}
 }
 app.checkVersion=checkVersion;
 ui.update.addEventListener('click',()=>{
  const unified=app.transportMode==='unified';
  const next=unified?new URL(location.href):app.address.page();
  next.search=location.search;if(!unified)next.searchParams.delete('id');next.searchParams.set('v',String(Date.now()));
  location.replace(next.href);
 });
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkVersion();});
 if(validBuild(currentBuild)){
  checkVersion();
  const versionTimer=io.setInterval(checkVersion,VERSION_INTERVAL_MS);
  io.window.addEventListener('pagehide',event=>{if(!event.persisted)io.clearInterval(versionTimer);});
 }
}

// Retired timing links may contain a former reporting credential. Strip it
// locally without retaining it or making any request. Other fragment fields
// (such as a login link) are preserved for their normal handler.
export function stripLegacyMeasure(app){
 const {location,history}=app.io;
 const fragment=new URLSearchParams(location.hash.slice(1));
 if(!fragment.has('measure'))return;
 fragment.delete('measure');
 const rest=fragment.toString();
 try{history.replaceState(history.state,'',location.pathname+location.search+(rest?'#'+rest:''));}catch{}
}

export function installBannerActions(app){
 const {env,ui,view}=app;
 ui.logout.addEventListener('click',()=>app.session.logout());
 ui.pptxSave.addEventListener('click',async()=>{
  const board=view.currentBoard;
  if(!board){app.setStatus('図がありません');return;}
  // Use the displayed board's URL ID, never the address bar's query or fragment.
  const id=view.currentArchiveId??await historyId(board,env.crypto).catch(()=>null);
  try{app.setStatus('PPT準備中');const PptxGenJS=await env.loadPptxLib();await env.saveBoardAsPptx(board,PptxGenJS,id?`${id}.pptx`:undefined);app.setStatus('保存しました');}
  catch{app.setStatus('保存失敗');}
 });
}
