import {StaticCanvas,Rect,Textbox,Line,FabricImage} from 'fabric';
import PptxGenJS from 'pptxgenjs';
import {saveBoardAsPptx} from './pptx.mjs';
import {startKeepAwake,initialKeepAwake} from './tv.mjs';
import {createHistoryStore,makeEntry,hashBoard} from './history.mjs';
import {createScreenSession,isLoggedIn} from './session.mjs';
import {boardDimensions} from './board-size.mjs';
import {request,reconcileFallback} from './post-transport.mjs';
import {isHistoryId,historyId,syncHistoryRound,findLocalHistory,boardRoute,individualBoardUrl} from './history-sync.mjs';

export function createApp(env){
const {document,window,location,localStorage,fetch,EventSource,ResizeObserver,Image,history,performance,DOMParser,setTimeout,clearTimeout,setInterval,clearInterval,AbortSignal}=env;
const root=document.getElementById('stage'), status=document.getElementById('status'), textLayer=document.getElementById('text-layer');
let {width:WIDTH,height:HEIGHT}=boardDimensions();
const canvas=new env.StaticCanvas('board',{width:WIDTH,height:HEIGHT,backgroundColor:'#ffffff',renderOnAddRemove:false});
let rev='', linked=false, last=0, inFlight=0, timer, errors=0, currentBoard=null;
const historyStore=env.indexedDB?createHistoryStore(env.indexedDB):null;
const route=boardRoute(location);document.getElementById('display-link').href=new URL(route.base,location.href).href;document.getElementById('post-link').href=new URL(route.base+'post/',location.href).href;document.getElementById('magic-link').href=new URL(route.base+'magic/',location.href).href;const editLink=document.getElementById('edit-link'),deleteButton=document.getElementById('delete-board');editLink.href=new URL(route.base+'post/',location.href).href;const prevButton=document.getElementById('history-prev'),nextButton=document.getElementById('history-next');
const historyEnabled=Boolean(historyStore&&env.crypto?.subtle);
// A Pages 404 redirect serves the app at its base, then restore the clean URL.
if(route.id&&new URLSearchParams(location.search).has('id')){
 const u=new URL(individualBoardUrl(location,route.id));u.search=location.search;u.searchParams.delete('id');u.hash=location.hash;
 try{history.replaceState(history.state,'',u.pathname+u.search+u.hash);}catch{}
}
let displayCursor=null,initialSnapshot=Promise.resolve();
let archiveTimer=null,archiveSyncing=false,currentId=null,urlPushPending=false;
let liveBoard=null,historyMode=Boolean(route.id),fallbackPreview=null,entriesCache=[],currentIndex=-1;
let historyWrites=Promise.resolve(), navigation=Promise.resolve(), deleting=false;
const enqueue=step=>{const task=navigation.then(step);navigation=task.catch(()=>{});return task;};
const saveHistory=(board,revision)=>{if(historyStore)historyWrites=historyWrites.then(()=>historyStore.add(makeEntry(board,revision,Date.now()))).catch(()=>{});scheduleArchive();};
const sameBoard=(a,b)=>a&&b&&hashBoard(a)===hashBoard(b);
async function refreshArrows(){
 const stored=historyStore?await historyStore.list().catch(()=>[]):[];
 const rest=stored.filter(entry=>!sameBoard(entry.board,liveBoard));
 // Inserted figures sit on the newer side of the live board: pressing ▶
 // walks them in insertion order without ever replacing the live figure.
 const future=liveBoard?rest.filter(entry=>entry.inserted&&Number(entry.rev)>Number(rev)).sort((a,b)=>Number(b.rev)-Number(a.rev)):[];
 const older=rest.filter(entry=>!future.includes(entry));
 entriesCache=liveBoard?[...future,{board:liveBoard},...older]:stored;
 currentIndex=entriesCache.findIndex(entry=>sameBoard(entry.board,currentBoard));
 prevButton.disabled=currentIndex<0||currentIndex>=entriesCache.length-1;
 nextButton.disabled=currentIndex<=0;
 const ahead=currentIndex<0?0:entriesCache.slice(0,currentIndex).filter(entry=>entry.inserted).length;
 nextButton.textContent=ahead?'▶+'+ahead:'▶';
 nextButton.setAttribute('aria-label',ahead?'次の版（差し込み'+ahead+'件）':'次の版');
}
let lastInsertRev=0;
function acceptInsert(j){
 if(!j.board||!Number.isSafeInteger(Number(j.rev)))return;
 lastInsertRev=Math.max(lastInsertRev,Number(j.rev));
 if(historyStore)historyWrites=historyWrites.then(()=>historyStore.merge({...makeEntry(j.board,j.rev,Date.now()),inserted:true})).then(()=>refreshArrows()).catch(()=>{});
 scheduleArchive();
}
function boardUrl(id){
 const u=new URL(individualBoardUrl(location,id));u.search=location.search;u.searchParams.delete('id');u.searchParams.delete('v');
 return u.pathname+u.search;
}
function setBoardUrl(id,push){
 try{if(push)history.pushState(history.state,'',boardUrl(id));else history.replaceState(history.state,'',boardUrl(id));}catch{}
}
// Every figure gets its own /whiteboard/<sha256> URL in the address bar.
// The hash (which may carry a magic link) is dropped so the URL is shareable.
function setCurrentId(id){
 currentId=id;deleteButton.disabled=deleting||!id;
 editLink.href=new URL(route.base+'post/'+(id??''),location.href).href;
}
function updateLink(board){
 setCurrentId(null);
 if(historyEnabled)historyId(board,env.crypto).then(id=>{if(currentBoard===board){setCurrentId(id);if(!urlPushPending)setBoardUrl(id,false);}}).catch(()=>{});
}
async function historyRequest(action,params){
 const r=await fetch(window.BOARD_ENDPOINT,{method:'POST',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action,token:realtime.viewToken,...params})});
 if(!r.ok)throw Error('history unavailable');return r.json();
}
function scheduleArchive(ms=1000){
 if(!historyEnabled||!linked||document.hidden||archiveTimer!==null||archiveSyncing)return;
 archiveTimer=setTimeout(()=>{archiveTimer=null;return syncArchive();},ms);
}
async function syncArchive(){
 if(!historyEnabled||!linked||document.hidden||archiveSyncing)return;
 archiveSyncing=true;
 try{
  if(!route.id||!historyMode)await reconcileFallback({historyRequest,fetch,AbortSignal,session:realtime,
   onPending:pending=>enqueue(async()=>{
    if(Number(pending.submittedAt)<=Number(rev)||fallbackPreview===pending.postId)return;
    fallbackPreview=pending.postId;liveBoard=pending.board;
    if(!historyMode)await draw(pending.board);
    status.textContent=historyMode?'履歴表示中':'GAS予備表示中';
   }),
   onSettled:()=>enqueue(async()=>{
    if(!fallbackPreview)return;
    fallbackPreview=null;rev='';poll();
   }),
  }).catch(()=>{});
  await historyWrites;await syncHistoryRound(historyStore,historyRequest,id=>enqueue(async()=>{
   if(currentId===id&&liveBoard&&!sameBoard(currentBoard,liveBoard)){
    await draw(liveBoard);setCurrentId(await historyId(liveBoard,env.crypto));setBoardUrl(currentId,false);
    historyMode=false;status.textContent='接続中';
   }
  }));await refreshArrows();
 }
 catch{}finally{archiveSyncing=false;scheduleArchive(15000);}
}
async function fetchSnapshot(id){
 const r=await historyRequest('history_get',{id});
 if(!r.ok||r.entry?.id!==id||await historyId(r.entry.board)!==id)throw Error('not found');
 await draw(r.entry.board);saveHistory(r.entry.board,r.entry.rev);await historyWrites;
}
// A figure that is still the live board may not be archived yet; accept it
// only when its content hash matches the requested individual URL.
async function drawLiveIfMatches(){
 try{
  const u=new URL(realtime.endpoint);if(!['https:','http:'].includes(u.protocol))return false;
  const res=await fetch(u,{method:'POST',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(7000),
   headers:{'Content-Type':'text/plain;charset=UTF-8'},
   body:JSON.stringify({action:'read_view',token:realtime.viewToken})});
  const j=await res.json();
  if(!res.ok||!j.ok||!j.board||await historyId(j.board)!==route.id)return false;
  liveBoard=j.board;rev=j.rev;await draw(j.board);saveHistory(j.board,rev);await historyWrites;return true;
 }catch{return false;}
}
async function openSnapshot(){
 status.textContent='履歴取得中';
 try{
  const local=historyStore?await findLocalHistory(historyStore,route.id):null;
  if(local)await draw(local.board);else await fetchSnapshot(route.id);
  status.textContent='個別の図';
 }catch{status.textContent=await drawLiveIfMatches()?'個別の図':'図を取得できません';}
 // A live read can finish before an individual URL's asynchronous snapshot.
 // If they match, the viewer is at the rightmost (live) position either way.
 if(sameBoard(currentBoard,liveBoard))historyMode=false;
 await refreshArrows();scheduleArchive();
}
function startAuthed(){
 // Individual URLs still track the live board in the background (read-only),
 // so arrows can return to the newest figure and new arrivals are archived.
 if(route.id){initialSnapshot=openSnapshot();connectSse();poll();scheduleArchive();return;}
 if(historyStore)enqueue(async()=>{
  const entries=await historyStore.list().catch(()=>[]);
  if(!currentBoard&&entries.length){await draw(entries[0].board);status.textContent='接続待ち';}
 }).catch(()=>{});
 connectSse();poll();scheduleArchive();
}
let old=new Map(), view={r:1,ox:0,oy:0}, textEls=[];
const imageElements=new Map();
const IMAGE_DATA_URI=/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const MAX_IMAGE_DATA_URI_LENGTH=120000;
const MAX_CACHED_IMAGES=24;
// The key stays in this tab's memory; normal viewers never send telemetry.
const fragment=new URLSearchParams(location.hash.slice(1));
const timingCandidate=fragment.get('measure');
const timingKey=/^[A-Za-z0-9_-]{32,128}$/.test(timingCandidate??'')?timingCandidate:null;
if(timingKey){
 fragment.delete('measure');
 const rest=fragment.toString();
 try{history.replaceState(history.state,'',location.pathname+location.search+(rest?'#'+rest:''));}catch{}
}
const epochMs=t=>Math.round(performance.timeOrigin+t);
function reportTiming(revision,requested,received,rendered){
 const key=timingKey||realtime?.viewToken;
 if(!key)return;
 const body=JSON.stringify({action:'render_timing',key,rev:revision,
  requestedAtMs:epochMs(requested),receivedAtMs:epochMs(received),renderedAtMs:epochMs(rendered)});
 fetch(window.BOARD_ENDPOINT,{method:'POST',mode:'no-cors',credentials:'omit',
  headers:{'Content-Type':'text/plain;charset=UTF-8'},body,keepalive:true}).catch(()=>{});
}
function layoutTextLayer(){
 for(const {el,o} of textEls){
  el.style.left=`${view.ox+o.x*view.r}px`;el.style.top=`${view.oy+o.y*view.r}px`;
  el.style.width=`${o.w*view.r}px`;el.style.fontSize=`${o.h*view.r}px`;
 }
}
function fit(){
 const w=root.clientWidth,h=root.clientHeight;
 const r=Math.min(w/WIDTH,h/HEIGHT);
 view={r,ox:(w-WIDTH*r)/2,oy:(h-HEIGHT*r)/2};
 canvas.setDimensions({width:w,height:h});
 canvas.setViewportTransform([r,0,0,r,view.ox,view.oy]);canvas.renderAll();layoutTextLayer();
}
function validateImageSource(src){
 if(typeof src!=='string'||!IMAGE_DATA_URI.test(src)||src.length>MAX_IMAGE_DATA_URI_LENGTH)throw Error('invalid image');
}
function cacheDecodedImage(src,image){
 if(imageElements.size>=MAX_CACHED_IMAGES)imageElements.delete(imageElements.keys().next().value);
 imageElements.set(src,image);
}
async function element(o){
 const common={left:o.x,top:o.y,originX:'left',originY:'top',objectCaching:false,selectable:false,evented:false,fill:o.color};
 switch(o.type){
  case 'rect':return new env.Rect({...common,width:o.w,height:o.h,rx:14,ry:14});
  case 'text':return new env.Textbox(o.text,{...common,width:o.w,fontSize:o.h,fontFamily:'Arial, sans-serif',fontWeight:'600'});
  case 'line':return new env.Line([o.x,o.y,o.x+o.w,o.y+o.h],{stroke:o.color,strokeWidth:4,selectable:false,evented:false});
  case 'image': {
    validateImageSource(o.src);
    if(!imageElements.has(o.src)){
      const image=new Image();
      image.src=o.src;
      await image.decode();
      cacheDecodedImage(o.src,image);
    }
    const image=imageElements.get(o.src);
    return new env.FabricImage(image,{...common,scaleX:o.w/image.naturalWidth,scaleY:o.h/image.naturalHeight});
  }
  default:throw Error('unknown object');
 }
}
async function draw(scene){
 if(scene?.schema!==1||scene.demo!==true||!Array.isArray(scene.objects)||scene.objects.length>50)throw Error('invalid scene');
 const dimensions=boardDimensions(scene);
 const list=await Promise.all(scene.objects.map(async o=>{
  const sig=JSON.stringify(o),saved=old.get(o.id);return [o.id,saved?.sig===sig?saved:{sig,obj:await element(o)}];
 }));
 const changed=WIDTH!==dimensions.width;
 WIDTH=dimensions.width;HEIGHT=dimensions.height;
 currentBoard=scene;canvas.remove(...canvas.getObjects());canvas.add(...list.map(([,o])=>o.obj));old=new Map(list);
 textEls=scene.objects.filter(o=>o.type==='text'&&o.text).map(o=>{
  const el=document.createElement('div');el.className='wb-text';el.textContent=o.text;return {el,o};
 });
 textLayer.replaceChildren(...textEls.map(t=>t.el));
 if(changed)fit();else{canvas.renderAll();layoutTextLayer();}
 updateLink(scene);refreshArrows();
}
// Only the realtime server publishes live revisions. A local cached history
// can be drawn immediately at startup but must not override a live response.
function acceptBoard(j){return enqueue(async()=>{
 if(!j.board||!(Number(j.rev)>Number(rev||0)))return false;
 // Live revisions are tracked and archived even while a local snapshot is displayed.
 // History navigation never republishes a board or manufactures a revision.
 if(!historyMode)await draw(j.board);
 fallbackPreview=null;liveBoard=j.board;rev=j.rev;last=Date.now();saveHistory(j.board,rev);
 document.body.dataset.revision=rev;refreshArrows();
 if(historyMode&&sameBoard(j.board,currentBoard))historyMode=false;
 return !historyMode;
});}
// Display commands are transient and separate from live board revisions.
// Serialize with history navigation and live rendering; never publish a scene.
async function applyDisplay(command){
 if(!isHistoryId(command.id)||!Number.isSafeInteger(command.cursor)||command.cursor<=(displayCursor??-1))return;
 displayCursor=command.cursor;
 return enqueue(async()=>{
  const id=command.id;
  try{
   await initialSnapshot;await historyWrites;
   const local=liveBoard&&await historyId(liveBoard,env.crypto)===id?{board:liveBoard}:
    historyStore?await findLocalHistory(historyStore,id):null;
   if(local)await draw(local.board);else await fetchSnapshot(id);
   currentId=id;setBoardUrl(id,false);
   historyMode=!sameBoard(currentBoard,liveBoard);
   status.textContent=historyMode?'履歴表示中':'接続中';
   await refreshArrows();
  }catch{status.textContent='図を取得できません';}
 });
}
function delay(){return errors>2?2000:500;}
async function poll(){
 if(document.hidden||!linked||inFlight>=6)return;inFlight++;clearTimeout(timer);timer=setTimeout(poll,delay());const start=performance.now();
 try{
  const u=new URL(realtime.endpoint);if(!['https:','http:'].includes(u.protocol))throw Error();
  const requested=performance.now();
  const res=await fetch(u,{method:'POST',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(7000),
   headers:{'Content-Type':'text/plain;charset=UTF-8'},
   body:JSON.stringify({action:'read_view',token:realtime.viewToken,after:rev,insertAfter:lastInsertRev,...(displayCursor===null?{}:{displayAfter:displayCursor})})}),j=await res.json();
  const received=performance.now();
  if(!res.ok||!j.ok)throw Error();
  if(await acceptBoard(j)){
   const drawn=performance.now(), fetchMs=received-requested, drawMs=drawn-received, data=document.body.dataset;
   data.receivedMs=String(Math.round(drawn-start));
   data.receivedAtMs=String(Math.round(performance.timeOrigin+received));
   data.renderedAtMs=String(Math.round(performance.timeOrigin+drawn));
   data.requestToReceiveMs=fetchMs.toFixed(1);
   data.receiveToDrawMs=drawMs.toFixed(1);
   data.revision=rev;
   reportTiming(rev,requested,received,drawn);
  }
  errors=0;status.textContent=historyMode?'履歴表示中':rev?'接続中':'取得中';
  if(Array.isArray(j.inserts))for(const ins of j.inserts)acceptInsert(ins);
  if(j.display)await applyDisplay(j.display);
  if(Number.isSafeInteger(j.displayCursor))displayCursor=Math.max(displayCursor??0,j.displayCursor);
 }catch{errors++;if(!sseHealthy)status.textContent=fallbackPreview?'GAS予備表示中':'再接続中';}
 finally{inFlight--;}
}

let realtime=null, sseHealthy=false;
function showAuthed(){
 document.getElementById('logout').hidden=false;document.getElementById('pptx-save').hidden=false;editLink.hidden=false;deleteButton.hidden=false;prevButton.hidden=false;nextButton.hidden=false;
}
const shared=createScreenSession(env,{
 show(next,reason){
  if(reason==='logout'||(!isLoggedIn(next)&&linked)){
   linked=false;location.replace(new URL(route.base,location.href).href);
  }else if(isLoggedIn(next)){
   if(linked&&(next.endpoint!==realtime.endpoint||next.viewToken!==realtime.viewToken)){location.reload();return;}
   document.getElementById('login').hidden=true;showAuthed();realtime=next;
   if(!linked){linked=true;last=Date.now();startAuthed();}
  }else if(window.BOARD_ENDPOINT&&window.GOOGLE_CLIENT_ID)startLogin();
  else status.textContent='未設定';
 },
 onPending:()=>{status.textContent='確認中';},
 onFailure:()=>{status.textContent='ログイン失敗';},
});
const onCredential=resp=>shared.authenticate(resp);
function connectSse(){
 if(!realtime?.endpoint)return;
 const u=new URL(realtime.endpoint); u.pathname=u.pathname.replace(/\/?$/,'/events');
 u.searchParams.set('t',realtime.viewToken);
 const es=new EventSource(u);
 es.onopen=()=>{sseHealthy=true;status.textContent=historyMode?'履歴表示中':rev?'接続中':'取得中';};
 es.onmessage=async ev=>{
  try{const j=JSON.parse(ev.data);
   if(j.action==='show_history'){await applyDisplay(j);return;}
   if(j.action==='insert_history'){acceptInsert(j);return;}
   const received=performance.now();if(await acceptBoard(j)){sseHealthy=true;status.textContent='接続中';reportTiming(rev,received,received,performance.now());}
  }catch{}
 };
 es.onerror=()=>{sseHealthy=false;es.close();setTimeout(connectSse,3000);};
}
function startLogin(){
 const box=document.getElementById('login'); box.hidden=false;
 status.textContent='ログイン';
 const init=()=>{env.google.accounts.id.initialize({client_id:window.GOOGLE_CLIENT_ID,callback:onCredential});
  env.google.accounts.id.renderButton(document.getElementById('gbtn'),{theme:'outline',size:'large'});
  env.google.accounts.id.prompt();};
 if(env.google?.accounts?.id)init(); else setTimeout(startLogin,300);
}
new ResizeObserver(fit).observe(root);fit();
// Default: TV on, PC/phone off (no side effects); banner toggle can enable anywhere.
const kaEnv={document,navigator:env.navigator??window.navigator??{},location,setInterval,clearInterval};
let storedKa=null;try{storedKa=localStorage.getItem('wb-keep-awake');}catch{}
let keepAwake=initialKeepAwake({stored:storedKa,userAgent:kaEnv.navigator.userAgent,search:location.search})?startKeepAwake(kaEnv):{enabled:false,stop(){}};
const kaBtn=document.getElementById('keep-awake');
const renderKa=()=>{kaBtn.textContent=keepAwake.enabled?'☀ ON':'☀ OFF';kaBtn.setAttribute('aria-pressed',String(keepAwake.enabled));};
renderKa();
kaBtn.addEventListener('click',()=>{
 if(keepAwake.enabled){keepAwake.stop();keepAwake={enabled:false,stop(){}};}
 else keepAwake=startKeepAwake(kaEnv,{fullscreen:true});
 try{localStorage.setItem('wb-keep-awake',keepAwake.enabled?'1':'0');}catch{}
 renderKa();
});
document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(!document.hidden){last=Date.now();poll();scheduleArchive();}});
shared.start();

const update=document.getElementById('update-board');
const buildVersion=doc=>doc.querySelector('meta[name="whiteboard-build"]')?.content;
const currentBuild=buildVersion(document), validBuild=value=>/^[a-f0-9]{20}$/.test(value??'');
const VERSION_INTERVAL_MS=60_000;
let lastVersionCheck=-Infinity,checkingVersion=false;
async function checkVersion(){
 if(!validBuild(currentBuild)||!update.hidden||checkingVersion||document.hidden||performance.now()-lastVersionCheck<5_000)return;
 checkingVersion=true;lastVersionCheck=performance.now();
 try{
  const url=new URL('.',location.href);
  url.searchParams.set('wb_check',String(Date.now()));
  const response=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(5000)});
  if(!response.ok)return;
  const newest=buildVersion(new DOMParser().parseFromString(await response.text(),'text/html'));
  if(validBuild(newest)&&newest!==currentBuild)update.hidden=false;
 }catch{}finally{checkingVersion=false;}
}
update.addEventListener('click',()=>{
 const next=new URL(route.base,location.href);
 next.search=location.search;next.searchParams.delete('id');next.searchParams.set('v',String(Date.now()));
 location.replace(next.href);
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkVersion();});
if(validBuild(currentBuild)){
 checkVersion();
 const versionTimer=setInterval(checkVersion,VERSION_INTERVAL_MS);
 window.addEventListener('pagehide',event=>{if(!event.persisted)clearInterval(versionTimer);});
}


function navigateHistory(delta){
 const step=async()=>{
  await historyWrites;await refreshArrows();
  if(!entriesCache.length)return;
  // The authoritative live board is the rightmost position, regardless of
  // prior replays of an older snapshot. All other positions are local-only.
  const index=Math.max(0,currentIndex);
  const target=Math.min(Math.max(index+delta,0),entriesCache.length-1);
  if(target===index)return;
  urlPushPending=true;
  await draw(entriesCache[target].board);
  historyMode=!liveBoard||!sameBoard(entriesCache[target].board,liveBoard);status.textContent=historyMode?'履歴表示中':'接続中';
  if(historyEnabled){setCurrentId(await historyId(entriesCache[target].board,env.crypto));setBoardUrl(currentId,true);}
  urlPushPending=false;
  await refreshArrows();
 };
 return enqueue(step);
}
prevButton.addEventListener('click',()=>navigateHistory(1));
nextButton.addEventListener('click',()=>navigateHistory(-1));
// Browser back/forward moves between individual figure URLs.
async function onPopState(){
 const id=boardRoute(location).id;
 if(id&&id===currentId)return;
 await historyWrites;await refreshArrows();
 if(!id){
  if(entriesCache.length){await draw(entriesCache[0].board);if(historyEnabled)setCurrentId(await historyId(entriesCache[0].board,env.crypto));historyMode=!liveBoard;status.textContent=historyMode?'履歴表示中':'接続中';await refreshArrows();}
  return;
 }
 if(historyEnabled){
  for(let i=0;i<entriesCache.length;i++){
   if(await historyId(entriesCache[i].board,env.crypto)===id){
    await draw(entriesCache[i].board);setCurrentId(id);historyMode=!liveBoard||!sameBoard(entriesCache[i].board,liveBoard);status.textContent=historyMode?'履歴表示中':'接続中';await refreshArrows();return;
   }
  }
 }
 try{await fetchSnapshot(id);setCurrentId(id);historyMode=true;status.textContent='履歴表示中';}
 catch{status.textContent='図を取得できません';if(currentId)setBoardUrl(currentId,false);}
 await refreshArrows();
}
window.addEventListener('popstate',()=>enqueue(onPopState));

async function deleteCurrent(){
 const id=currentId;
 if(!id||!linked||!historyEnabled||deleting)return;
 if(!window.confirm('表示中の図を共有履歴から削除しますか？ 最新の図なら一つ前の図を最新にします。'))return;
 deleting=true;deleteButton.disabled=true;
 status.textContent='削除中';
 try{
  await enqueue(async()=>{
   await historyWrites;
   const current=await request(fetch,AbortSignal,realtime.endpoint,{action:'read_view',token:realtime.viewToken});
   const liveId=await historyId(current.board,env.crypto);
   let replacement;
   if(id===liveId){
    // Reconcile tombstones first so the previous figure cannot be a deleted one.
    await syncHistoryRound(historyStore,historyRequest);
    for(const entry of await historyStore.list()){
     if(await historyId(entry.board,env.crypto)!==id){replacement=entry.board;break;}
    }
    if(!replacement)throw Error('最後の図は削除できません');
   }
   const prepared=await request(fetch,AbortSignal,realtime.endpoint,{action:'prepare_history_delete',token:realtime.viewToken,id,expectedRev:current.rev,...(replacement?{board:replacement}:{})});
   const result=await historyRequest('history_delete',{id});
   if(!result.ok||result.deleted!==true)throw Error('共有履歴の削除に失敗しました');
   for(const entry of await historyStore.list())if(await historyId(entry.board,env.crypto)===id)await historyStore.remove(entry.hash);
   if(prepared.replaced){
    liveBoard=replacement;rev=prepared.rev;
    document.body.dataset.revision=rev;saveHistory(liveBoard,rev);
   }else{liveBoard=current.board;rev=current.rev;}
   historyMode=false;await draw(liveBoard);setCurrentId(await historyId(liveBoard,env.crypto));setBoardUrl(currentId,false);
   await refreshArrows();status.textContent='削除しました';
  });
 }catch(e){status.textContent=e.message||'削除できませんでした';}
 finally{deleting=false;deleteButton.disabled=!currentId;}
}
deleteButton.addEventListener('click',deleteCurrent);

document.getElementById('logout').addEventListener('click',()=>shared.logout());

document.getElementById('pptx-save').addEventListener('click',async()=>{
 const board=currentBoard;
 if(!board){status.textContent='図がありません';return;}
 // Use the displayed board's URL ID, never the address bar's query or fragment.
 const id=await historyId(board,env.crypto).catch(()=>null);
 try{await env.saveBoardAsPptx(board,env.PptxGenJS,id?`${id}.pptx`:undefined);status.textContent='保存しました';}
 catch{status.textContent='保存失敗';}
});
return {fit,draw,poll,navigateHistory,onCredential,connectSse,startLogin,checkVersion,reportTiming,element,layoutTextLayer,syncArchive,openSnapshot,get keepAwake(){return keepAwake;},
 getState:()=>({rev,linked,errors,currentBoard,last,inFlight})};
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

