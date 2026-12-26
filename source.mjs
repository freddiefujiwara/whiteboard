import {StaticCanvas,Rect,Textbox,Line,FabricImage} from 'fabric';
import PptxGenJS from 'pptxgenjs';
import {saveBoardAsPptx} from './pptx.mjs';
import {createBoardRenderer} from './board-renderer.mjs';
import {createViewerAddress} from './viewer-history.mjs';
import {installSession,installKeepAwake,installVersionCheck,stripLegacyMeasure,installBannerActions} from './viewer-shell.mjs';
import {createTextDraftStore} from './text-drafts.mjs';
import {negotiateProductionTransport} from './transport-mode.mjs';
import {installJournalViewer} from './journal-viewer.mjs';
import {readLegacyDraftRecovery} from './unsent-input.mjs';

// The viewer is assembled from small parts that share one `app` object:
//   io       browser APIs captured once at startup
//   ui       the screen's elements
//   view     every value that decides what the screen shows (see below)
//   address  the figure's URL (/whiteboard/<id>)
// Each install* function adds one responsibility to `app`. Parts call each
// other through `app`, so the order they are installed in does not matter;
// only the startup steps at the end of createApp run in a fixed order.

// What the screen shows, in one place.
function createViewState(route){
 return {
  // Live board, as published by the realtime server.
  rev:'',liveBoard:null,lastInsertRev:0,
  // Transient display commands (show_history) and a queued GAS fallback post.
  displayCursor:null,historyCursor:null,fallbackPreview:null,
  // The figure on screen. historyMode is true while it is not the live board.
  currentBoard:null,currentId:null,currentArchiveId:null,historyMode:Boolean(route.id),
  // The local timeline behind the ◀ ▶ arrows.
  entries:[],index:-1,sharedChoices:[],sharedArchiveIds:new Set(),sharing:false,
  // Realtime connection: polls after the most recently accepted revision.
  realtime:null,linked:false,sseHealthy:false,last:0,inFlight:0,errors:0,timer:undefined,
  // Screen flags.
  urlPushPending:false,deleting:false,
 };
}

function bindElements(document){
 const el=id=>document.getElementById(id);
 return {
  root:el('stage'),status:el('status'),textLayer:el('text-layer'),
  displayLink:el('display-link'),postLink:el('post-link'),magicLink:el('magic-link'),
  editLink:el('edit-link'),deleteButton:el('delete-board'),
  textSync:el('text-sync'),textStatus:el('text-sync-status'),textDiscard:el('text-draft-discard'),textRestore:el('text-draft-restore'),journalRetry:el('journal-draft-retry'),heldInput:el('journal-held-input'),heldOutput:el('journal-held-output'),
  prev:el('history-prev'),next:el('history-next'),sharedPicker:el('shared-picker'),sharedPanel:el('shared-panel'),sharedList:el('shared-list'),sharedClose:el('shared-close'),localFooter:el('local-history-footer'),
  login:el('login'),logout:el('logout'),pptxSave:el('pptx-save'),
  keepAwake:el('keep-awake'),update:el('update-board'),
 };
}

function linkPages(ui,address){
 ui.displayLink.href=address.page().href;
 ui.postLink.href=address.page('post/').href;
 ui.magicLink.href=address.page('magic/').href;
 ui.editLink.href=address.page('post/').href;
}

// Every change of the displayed figure runs here, one at a time.
function installQueue(app){
 let navigation=Promise.resolve();
 app.enqueue=step=>{const task=navigation.then(step);navigation=task.catch(()=>{});return task;};
}

export function createApp(env){
 const {document,window,location,localStorage,fetch,EventSource,ResizeObserver,history,performance,DOMParser,setTimeout,clearTimeout,setInterval,clearInterval,AbortSignal}=env;
 const io={document,window,location,localStorage,fetch,EventSource,history,performance,DOMParser,setTimeout,clearTimeout,setInterval,clearInterval,AbortSignal};
 const ui=bindElements(document);
 const renderer=createBoardRenderer(env,ui.root,ui.textLayer);
 const address=createViewerAddress(location,history);
 linkPages(ui,address);
 const app={env,io,ui,renderer,address,draftStore:env.draftStore,
  view:createViewState(address.route)};
 const {view}=app;
 stripLegacyMeasure(app);
 installQueue(app);
  app.setStatus=text=>{ui.status.textContent=text;};
  let ticket=0,negotiation=null,mode=null;
  app.disposeTransport=()=>{ticket++;negotiation?.abort();view.linked=false;};
  window.addEventListener('pagehide',event=>{if(!event.persisted)app.disposeTransport();});
  app.activateTransport=async next=>{
   if(mode){io.location.reload();return;}
   app.transportAttempted=true;const my=++ticket;negotiation?.abort();const cancel=new AbortController();negotiation=cancel;
   view.linked=false;app.setStatus('通信方式確認中');
   ui.deleteButton.disabled=true;ui.prev.disabled=true;ui.next.disabled=true;ui.sharedPicker.disabled=true;ui.editLink.hidden=true;ui.pptxSave.disabled=true;
   try{
    const verified=await (env.negotiateTransport??negotiateProductionTransport)(env,next,cancel.signal,{retryTransient:true});
    if(my!==ticket||cancel.signal.aborted)return;
    if(verified.mode==='unified'){
     view.realtime=next;
     // Keep any old-mode draft untouched; never replay it as journal mutation.
     const recovery=await readLegacyDraftRecovery(app.draftStore,verified,localStorage);
     if(my!==ticket||cancel.signal.aborted)return;
     app.transportMode=mode='unified';const dispose=app.disposeTransport;
     const stop=installJournalViewer(app,next,verified,recovery);
     app.disposeTransport=()=>{dispose();stop();};
    }else throw Error('通信方式を確認できません');
   }catch(e){if(my===ticket&&!cancel.signal.aborted){view.linked=false;app.setStatus('閲覧・保存停止：'+e.message);}}
  };
 // Startup steps, in order.
 address.restoreRedirect();
 installSession(app);
 new ResizeObserver(renderer.fit).observe(ui.root);renderer.fit();
 const keepAwake=installKeepAwake(app);
 app.session.start();
 installVersionCheck(app);
 installBannerActions(app);
 return {fit:renderer.fit,poll:(...a)=>app.poll?.(...a),navigateHistory:(...a)=>app.navigateHistory?.(...a),navigateSharedHistory:(...a)=>app.navigateSharedHistory?.(...a),onCredential:app.onCredential,connectSse:(...a)=>app.connectSse?.(...a),startLogin:app.startLogin,checkVersion:app.checkVersion,element:renderer.element,layoutTextLayer:renderer.layoutTextLayer,openSnapshot:(...a)=>app.openSnapshot?.(...a),
  get keepAwake(){return keepAwake.current;},
  getState:()=>({rev:view.rev,linked:view.linked,errors:view.errors,currentBoard:view.currentBoard,last:view.last,inFlight:view.inFlight})};
}

/* c8 ignore start -- browser bootstrap wiring; verified by build and staging */
if(typeof document!=='undefined'&&document.getElementById('stage')){
 createApp({document,window,location,localStorage,fetch:window.fetch.bind(window),EventSource,ResizeObserver,Image,history,performance,DOMParser,
  setTimeout:window.setTimeout.bind(window),clearTimeout:window.clearTimeout.bind(window),
  setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),
  AbortSignal,negotiateTransport:negotiateProductionTransport,navigator:window.navigator,indexedDB:window.indexedDB,draftStore:window.indexedDB?createTextDraftStore(window.indexedDB,window.BOARD_ENDPOINT):null,crypto:window.crypto,StaticCanvas,Rect,Textbox,Line,FabricImage,PptxGenJS,saveBoardAsPptx,
  get google(){return window.google;}});
}
/* c8 ignore stop */
