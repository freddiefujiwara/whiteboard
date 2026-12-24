import {StaticCanvas,Rect,Textbox,Line,FabricImage} from 'fabric';
import PptxGenJS from 'pptxgenjs';
import {saveBoardAsPptx} from './pptx.mjs';
import {startKeepAwake,initialKeepAwake} from './tv.mjs';
import {createHistoryStore,makeEntry} from './history.mjs';
import {createScreenSession,isLoggedIn} from './session.mjs';
import {createBoardRenderer} from './board-renderer.mjs';
import {request,reconcileFallback} from './post-transport.mjs';
import {isHistoryId,historyId,syncHistoryRound,findLocalHistory,boardRoute} from './history-sync.mjs';
import {createViewerAddress,historyTimeline,sameBoard,detachedFrom,showHistoryArrows,STATUS,viewStatus,connectionStatus} from './viewer-history.mjs';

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
  displayCursor:null,fallbackPreview:null,
  // The figure on screen. historyMode is true while it is not the live board.
  currentBoard:null,currentId:null,historyMode:Boolean(route.id),
  // The local timeline behind the ◀ ▶ arrows.
  entries:[],index:-1,
  // Realtime connection.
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
  prev:el('history-prev'),next:el('history-next'),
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

// Boards this device has seen, kept in IndexedDB, and the arrows over them.
function installLocalHistory(app){
 const {ui,view,historyStore:store}=app;
 let writes=Promise.resolve();
 app.historySaved=()=>writes;
 app.saveHistory=(board,revision)=>{
  if(store)writes=writes.then(()=>store.add(makeEntry(board,revision,Date.now()))).catch(()=>{});
  app.scheduleArchive();
 };
 app.acceptInsert=j=>{
  if(!j.board||!Number.isSafeInteger(Number(j.rev)))return;
  view.lastInsertRev=Math.max(view.lastInsertRev,Number(j.rev));
  if(store)writes=writes.then(()=>store.merge({...makeEntry(j.board,j.rev,Date.now()),inserted:true})).then(()=>app.refreshArrows()).catch(()=>{});
  app.scheduleArchive();
 };
 app.refreshArrows=async()=>{
  const stored=store?await store.list().catch(()=>[]):[];
  const {entries,index}=historyTimeline(stored,view.liveBoard,view.currentBoard,view.rev);
  view.entries=entries;view.index=index;
  showHistoryArrows(ui.prev,ui.next,entries,index);
 };
}

// Drawing a figure and keeping its ID, URL and edit link in step with it.
function installDisplay(app){
 const {env,ui,renderer,address,view}=app;
 app.setStatus=text=>{ui.status.textContent=text;};
 app.showViewStatus=()=>app.setStatus(viewStatus(view.historyMode));
 app.setCurrentId=id=>{
  view.currentId=id;ui.deleteButton.disabled=view.deleting||!id;
  ui.editLink.href=address.page('post/'+(id??'')).href;
 };
 function updateLink(board){
  app.setCurrentId(null);
  if(app.historyEnabled)historyId(board,env.crypto).then(id=>{
   if(view.currentBoard===board){app.setCurrentId(id);if(!view.urlPushPending)address.showBoard(id,false);}
  }).catch(()=>{});
 }
 app.draw=async scene=>{
  const {dimensions,objects}=renderer.prepare(scene);
  const list=await objects;
  view.currentBoard=scene;renderer.paint(scene,dimensions,list);
  updateLink(scene);app.refreshArrows();
 };
 // Show the live board and point the address at it.
 app.showLive=async()=>{
  await app.draw(view.liveBoard);
  app.setCurrentId(await historyId(view.liveBoard,env.crypto));
  address.showBoard(view.currentId,false);
 };
}

// Shared history on GAS: background sync, single snapshots and fallback posts.
function installArchive(app){
 const {io,view,address}=app;
 let timer=null,syncing=false;
 app.historyRequest=async(action,params)=>{
  const r=await io.fetch(io.window.BOARD_ENDPOINT,{method:'POST',credentials:'omit',cache:'no-store',signal:io.AbortSignal.timeout(15000),headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action,token:view.realtime.viewToken,...params})});
  if(!r.ok)throw Error('history unavailable');return r.json();
 };
 app.scheduleArchive=(ms=1000)=>{
  if(!app.historyEnabled||!view.linked||io.document.hidden||timer!==null||syncing)return;
  timer=io.setTimeout(()=>{timer=null;return app.syncArchive();},ms);
 };
 // A post that only reached GAS is previewed until the realtime server takes it.
 const reconcile=()=>reconcileFallback({historyRequest:app.historyRequest,fetch:io.fetch,AbortSignal:io.AbortSignal,session:view.realtime,
  onPending:pending=>app.enqueue(async()=>{
   if(Number(pending.submittedAt)<=Number(view.rev)||view.fallbackPreview===pending.postId)return;
   view.fallbackPreview=pending.postId;view.liveBoard=pending.board;
   if(!view.historyMode)await app.draw(pending.board);
   app.setStatus(view.historyMode?STATUS.history:STATUS.fallback);
  }),
  onSettled:()=>app.enqueue(async()=>{
   if(!view.fallbackPreview)return;
   view.fallbackPreview=null;view.rev='';app.poll();
  }),
 });
 // A figure deleted elsewhere while on screen gives way to the live board.
 const onDeleted=id=>app.enqueue(async()=>{
  if(view.currentId===id&&view.liveBoard&&!sameBoard(view.currentBoard,view.liveBoard)){
   await app.showLive();
   view.historyMode=false;app.setStatus(STATUS.live);
  }
 });
 app.syncArchive=async()=>{
  if(!app.historyEnabled||!view.linked||io.document.hidden||syncing)return;
  syncing=true;
  try{
   if(!address.route.id||!view.historyMode)await reconcile().catch(()=>{});
   await app.historySaved();await syncHistoryRound(app.historyStore,app.historyRequest,onDeleted);await app.refreshArrows();
  }
  catch{}finally{syncing=false;app.scheduleArchive(15000);}
 };
 app.fetchSnapshot=async id=>{
  const r=await app.historyRequest('history_get',{id});
  if(!r.ok||r.entry?.id!==id||await historyId(r.entry.board)!==id)throw Error('not found');
  await app.draw(r.entry.board);app.saveHistory(r.entry.board,r.entry.rev);await app.historySaved();
 };
}

// The realtime server's read_view request, shared by polling and individual URLs.
function realtimeUrl(view){
 const u=new URL(view.realtime.endpoint);
 if(!['https:','http:'].includes(u.protocol))throw Error();
 return u;
}
function readView(io,url,view,extra){
 return io.fetch(url,{method:'POST',cache:'no-store',credentials:'omit',signal:io.AbortSignal.timeout(7000),
  headers:{'Content-Type':'text/plain;charset=UTF-8'},
  body:JSON.stringify({action:'read_view',token:view.realtime.viewToken,...extra})});
}

// Opening an individual figure URL, and what starts after sign-in.
function installStartup(app){
 const {io,view,address}=app;
 const {route}=address;
 app.initialSnapshot=Promise.resolve();
 // A figure that is still the live board may not be archived yet; accept it
 // only when its content hash matches the requested individual URL.
 async function drawLiveIfMatches(){
  try{
   const res=await readView(io,realtimeUrl(view),view);
   const j=await res.json();
   if(!res.ok||!j.ok||!j.board||await historyId(j.board)!==route.id)return false;
   view.liveBoard=j.board;view.rev=j.rev;await app.draw(j.board);app.saveHistory(j.board,view.rev);await app.historySaved();return true;
  }catch{return false;}
 }
 app.openSnapshot=async()=>{
  app.setStatus(STATUS.snapshotLoading);
  try{
   const local=app.historyStore?await findLocalHistory(app.historyStore,route.id):null;
   if(local)await app.draw(local.board);else await app.fetchSnapshot(route.id);
   app.setStatus(STATUS.snapshot);
  }catch{app.setStatus(await drawLiveIfMatches()?STATUS.snapshot:STATUS.unavailable);}
  // A live read can finish before an individual URL's asynchronous snapshot.
  // If they match, the viewer is at the rightmost (live) position either way.
  if(sameBoard(view.currentBoard,view.liveBoard))view.historyMode=false;
  await app.refreshArrows();app.scheduleArchive();
 };
 app.startAuthed=()=>{
  // Individual URLs still track the live board in the background (read-only),
  // so arrows can return to the newest figure and new arrivals are archived.
  if(route.id){app.initialSnapshot=app.openSnapshot();app.connectSse();app.poll();app.scheduleArchive();return;}
  if(app.historyStore)app.enqueue(async()=>{
   const entries=await app.historyStore.list().catch(()=>[]);
   if(!view.currentBoard&&entries.length){await app.draw(entries[0].board);app.setStatus(STATUS.waiting);}
  }).catch(()=>{});
  app.connectSse();app.poll();app.scheduleArchive();
 };
}

// Render timing reports. The key stays in this tab's memory; normal viewers
// never send telemetry.
function installTiming(app){
 const {io,view}=app;const {location,history,performance}=io;
 const fragment=new URLSearchParams(location.hash.slice(1));
 const candidate=fragment.get('measure');
 const timingKey=/^[A-Za-z0-9_-]{32,128}$/.test(candidate??'')?candidate:null;
 if(timingKey){
  fragment.delete('measure');
  const rest=fragment.toString();
  try{history.replaceState(history.state,'',location.pathname+location.search+(rest?'#'+rest:''));}catch{}
 }
 const epochMs=t=>Math.round(performance.timeOrigin+t);
 app.reportTiming=(revision,requested,received,rendered)=>{
  const key=timingKey||view.realtime?.viewToken;
  if(!key)return;
  const body=JSON.stringify({action:'render_timing',key,rev:revision,
   requestedAtMs:epochMs(requested),receivedAtMs:epochMs(received),renderedAtMs:epochMs(rendered)});
  io.fetch(io.window.BOARD_ENDPOINT,{method:'POST',mode:'no-cors',credentials:'omit',
   headers:{'Content-Type':'text/plain;charset=UTF-8'},body,keepalive:true}).catch(()=>{});
 };
}

// The live feed: SSE plus read_view polling, both delivering the same messages.
function installLiveFeed(app){
 const {env,io,view,address}=app;const {document,performance}=io;
 // Only the realtime server publishes live revisions. A local cached history
 // can be drawn immediately at startup but must not override a live response.
 app.acceptBoard=j=>app.enqueue(async()=>{
  if(!j.board||!(Number(j.rev)>Number(view.rev||0)))return false;
  // Live revisions are tracked and archived even while a local snapshot is displayed.
  // History navigation never republishes a board or manufactures a revision.
  if(!view.historyMode)await app.draw(j.board);
  view.fallbackPreview=null;view.liveBoard=j.board;view.rev=j.rev;view.last=Date.now();app.saveHistory(j.board,view.rev);
  document.body.dataset.revision=view.rev;app.refreshArrows();
  if(view.historyMode&&sameBoard(j.board,view.currentBoard))view.historyMode=false;
  return !view.historyMode;
 });
 // Display commands are transient and separate from live board revisions.
 // Serialize with history navigation and live rendering; never publish a scene.
 async function applyDisplay(command){
  if(!isHistoryId(command.id)||!Number.isSafeInteger(command.cursor)||command.cursor<=(view.displayCursor??-1))return;
  view.displayCursor=command.cursor;
  return app.enqueue(async()=>{
   const id=command.id;
   try{
    await app.initialSnapshot;await app.historySaved();
    const local=view.liveBoard&&await historyId(view.liveBoard,env.crypto)===id?{board:view.liveBoard}:
     app.historyStore?await findLocalHistory(app.historyStore,id):null;
    if(local)await app.draw(local.board);else await app.fetchSnapshot(id);
    view.currentId=id;address.showBoard(id,false);
    view.historyMode=detachedFrom(view.currentBoard,view.liveBoard);
    app.showViewStatus();
    await app.refreshArrows();
   }catch{app.setStatus(STATUS.unavailable);}
  });
 }
 const delay=()=>view.errors>2?2000:500;
 function recordTiming(start,requested,received){
  const drawn=performance.now(), fetchMs=received-requested, drawMs=drawn-received, data=document.body.dataset;
  data.receivedMs=String(Math.round(drawn-start));
  data.receivedAtMs=String(Math.round(performance.timeOrigin+received));
  data.renderedAtMs=String(Math.round(performance.timeOrigin+drawn));
  data.requestToReceiveMs=fetchMs.toFixed(1);
  data.receiveToDrawMs=drawMs.toFixed(1);
  data.revision=view.rev;
  app.reportTiming(view.rev,requested,received,drawn);
 }
 app.poll=async()=>{
  if(document.hidden||!view.linked||view.inFlight>=6)return;
  view.inFlight++;io.clearTimeout(view.timer);view.timer=io.setTimeout(app.poll,delay());const start=performance.now();
  try{
   const u=realtimeUrl(view);
   const requested=performance.now();
   const res=await readView(io,u,view,{after:view.rev,insertAfter:view.lastInsertRev,...(view.displayCursor===null?{}:{displayAfter:view.displayCursor})}),j=await res.json();
   const received=performance.now();
   if(!res.ok||!j.ok)throw Error();
   if(await app.acceptBoard(j))recordTiming(start,requested,received);
   view.errors=0;app.setStatus(connectionStatus(view.historyMode,view.rev));
   if(Array.isArray(j.inserts))for(const ins of j.inserts)app.acceptInsert(ins);
   if(j.display)await applyDisplay(j.display);
   if(Number.isSafeInteger(j.displayCursor))view.displayCursor=Math.max(view.displayCursor??0,j.displayCursor);
  }catch{view.errors++;if(!view.sseHealthy)app.setStatus(view.fallbackPreview?STATUS.fallback:STATUS.reconnecting);}
  finally{view.inFlight--;}
 };
 app.connectSse=()=>{
  if(!view.realtime?.endpoint)return;
  const u=new URL(view.realtime.endpoint); u.pathname=u.pathname.replace(/\/?$/,'/events');
  u.searchParams.set('t',view.realtime.viewToken);
  const es=new io.EventSource(u);
  es.onopen=()=>{view.sseHealthy=true;app.setStatus(connectionStatus(view.historyMode,view.rev));};
  es.onmessage=async ev=>{
   try{const j=JSON.parse(ev.data);
    if(j.action==='show_history'){await applyDisplay(j);return;}
    if(j.action==='insert_history'){app.acceptInsert(j);return;}
    const received=performance.now();
    if(await app.acceptBoard(j)){view.sseHealthy=true;app.setStatus(STATUS.live);app.reportTiming(view.rev,received,received,performance.now());}
   }catch{}
  };
  es.onerror=()=>{view.sseHealthy=false;es.close();io.setTimeout(app.connectSse,3000);};
 };
}

// Sign-in state shared with the other screens and tabs.
function installSession(app){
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
function installKeepAwake(app){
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
function installVersionCheck(app){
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

// ◀ ▶ and the browser's back/forward move between figures on this device only.
function installNavigation(app){
 const {env,io,ui,view,address}=app;
 app.navigateHistory=delta=>app.enqueue(async()=>{
  await app.historySaved();await app.refreshArrows();
  if(!view.entries.length)return;
  // Use the local timeline only; moving between entries never changes live.
  const index=Math.max(0,view.index);
  const target=Math.min(Math.max(index+delta,0),view.entries.length-1);
  if(target===index)return;
  view.urlPushPending=true;
  await app.draw(view.entries[target].board);
  view.historyMode=detachedFrom(view.entries[target].board,view.liveBoard);app.showViewStatus();
  if(app.historyEnabled){app.setCurrentId(await historyId(view.entries[target].board,env.crypto));address.showBoard(view.currentId,true);}
  view.urlPushPending=false;
  await app.refreshArrows();
 });
 // Browser back/forward moves between individual figure URLs.
 async function onPopState(){
  const id=boardRoute(io.location).id;
  if(id&&id===view.currentId)return;
  await app.historySaved();await app.refreshArrows();
  if(!id){
   if(view.entries.length){
    await app.draw(view.entries[0].board);
    if(app.historyEnabled)app.setCurrentId(await historyId(view.entries[0].board,env.crypto));
    view.historyMode=!view.liveBoard;app.showViewStatus();await app.refreshArrows();
   }
   return;
  }
  if(app.historyEnabled){
   for(let i=0;i<view.entries.length;i++){
    if(await historyId(view.entries[i].board,env.crypto)===id){
     await app.draw(view.entries[i].board);app.setCurrentId(id);
     view.historyMode=detachedFrom(view.entries[i].board,view.liveBoard);app.showViewStatus();await app.refreshArrows();return;
    }
   }
  }
  try{await app.fetchSnapshot(id);app.setCurrentId(id);view.historyMode=true;app.setStatus(STATUS.history);}
  catch{app.setStatus(STATUS.unavailable);if(view.currentId)address.showBoard(view.currentId,false);}
  await app.refreshArrows();
 }
 ui.prev.addEventListener('click',()=>app.navigateHistory(1));
 ui.next.addEventListener('click',()=>app.navigateHistory(-1));
 io.window.addEventListener('popstate',()=>app.enqueue(onPopState));
}

// Deleting the displayed figure from the shared history.
function installDelete(app){
 const {env,io,ui,view}=app;
 async function replacementFor(id){
  // Reconcile tombstones first so the previous figure cannot be a deleted one.
  await syncHistoryRound(app.historyStore,app.historyRequest);
  for(const entry of await app.historyStore.list()){
   if(await historyId(entry.board,env.crypto)!==id)return entry.board;
  }
  throw Error('最後の図は削除できません');
 }
 async function deleteCurrent(){
  const id=view.currentId;
  if(!id||!view.linked||!app.historyEnabled||view.deleting)return;
  if(!io.window.confirm('表示中の図を共有履歴から削除しますか？ 最新の図なら一つ前の図を最新にします。'))return;
  view.deleting=true;ui.deleteButton.disabled=true;
  app.setStatus('削除中');
  try{
   await app.enqueue(async()=>{
    await app.historySaved();
    const current=await request(io.fetch,io.AbortSignal,view.realtime.endpoint,{action:'read_view',token:view.realtime.viewToken});
    const liveId=await historyId(current.board,env.crypto);
    const replacement=id===liveId?await replacementFor(id):undefined;
    const prepared=await request(io.fetch,io.AbortSignal,view.realtime.endpoint,{action:'prepare_history_delete',token:view.realtime.viewToken,id,expectedRev:current.rev,...(replacement?{board:replacement}:{})});
    const result=await app.historyRequest('history_delete',{id});
    if(!result.ok||result.deleted!==true)throw Error('共有履歴の削除に失敗しました');
    for(const entry of await app.historyStore.list())if(await historyId(entry.board,env.crypto)===id)await app.historyStore.remove(entry.hash);
    if(prepared.replaced){
     view.liveBoard=replacement;view.rev=prepared.rev;
     io.document.body.dataset.revision=view.rev;app.saveHistory(view.liveBoard,view.rev);
    }else{view.liveBoard=current.board;view.rev=current.rev;}
    view.historyMode=false;await app.showLive();
    await app.refreshArrows();app.setStatus('削除しました');
   });
  }catch(e){app.setStatus(e.message||'削除できませんでした');}
  finally{view.deleting=false;ui.deleteButton.disabled=!view.currentId;}
 }
 ui.deleteButton.addEventListener('click',deleteCurrent);
}

function installBannerActions(app){
 const {env,ui,view}=app;
 ui.logout.addEventListener('click',()=>app.session.logout());
 ui.pptxSave.addEventListener('click',async()=>{
  const board=view.currentBoard;
  if(!board){app.setStatus('図がありません');return;}
  // Use the displayed board's URL ID, never the address bar's query or fragment.
  const id=await historyId(board,env.crypto).catch(()=>null);
  try{await env.saveBoardAsPptx(board,env.PptxGenJS,id?`${id}.pptx`:undefined);app.setStatus('保存しました');}
  catch{app.setStatus('保存失敗');}
 });
}

export function createApp(env){
 const {document,window,location,localStorage,fetch,EventSource,ResizeObserver,history,performance,DOMParser,setTimeout,clearTimeout,setInterval,clearInterval,AbortSignal}=env;
 const io={document,window,location,localStorage,fetch,EventSource,history,performance,DOMParser,setTimeout,clearTimeout,setInterval,clearInterval,AbortSignal};
 const ui=bindElements(document);
 const renderer=createBoardRenderer(env,ui.root,ui.textLayer);
 const historyStore=env.indexedDB?createHistoryStore(env.indexedDB):null;
 const address=createViewerAddress(location,history);
 linkPages(ui,address);
 const app={env,io,ui,renderer,address,historyStore,
  historyEnabled:Boolean(historyStore&&env.crypto?.subtle),
  view:createViewState(address.route)};
 const {view}=app;
 for(const install of [installQueue,installLocalHistory,installDisplay,installArchive,installStartup,installLiveFeed])install(app);
 // Startup steps, in order.
 address.restoreRedirect();
 installTiming(app);
 installSession(app);
 new ResizeObserver(renderer.fit).observe(ui.root);renderer.fit();
 const keepAwake=installKeepAwake(app);
 document.addEventListener('visibilitychange',()=>{clearTimeout(view.timer);if(!document.hidden){view.last=Date.now();app.poll();app.scheduleArchive();}});
 app.session.start();
 installVersionCheck(app);
 installNavigation(app);
 installDelete(app);
 installBannerActions(app);
 return {fit:renderer.fit,draw:app.draw,poll:app.poll,navigateHistory:app.navigateHistory,onCredential:app.onCredential,connectSse:app.connectSse,startLogin:app.startLogin,checkVersion:app.checkVersion,reportTiming:app.reportTiming,element:renderer.element,layoutTextLayer:renderer.layoutTextLayer,syncArchive:app.syncArchive,openSnapshot:app.openSnapshot,
  get keepAwake(){return keepAwake.current;},
  getState:()=>({rev:view.rev,linked:view.linked,errors:view.errors,currentBoard:view.currentBoard,last:view.last,inFlight:view.inFlight})};
}

/* c8 ignore start -- browser bootstrap wiring; verified by build and staging */
if(typeof document!=='undefined'&&document.getElementById('stage')){
 createApp({document,window,location,localStorage,fetch:window.fetch.bind(window),EventSource,ResizeObserver,Image,history,performance,DOMParser,
  setTimeout:window.setTimeout.bind(window),clearTimeout:window.clearTimeout.bind(window),
  setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),
  AbortSignal,navigator:window.navigator,indexedDB:window.indexedDB,crypto:window.crypto,StaticCanvas,Rect,Textbox,Line,FabricImage,PptxGenJS,saveBoardAsPptx,
  get google(){return window.google;}});
}
/* c8 ignore stop */
