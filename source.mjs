import {StaticCanvas,Rect,Textbox,Line,FabricImage} from 'fabric';
import PptxGenJS from 'pptxgenjs';
import {saveBoardAsPptx} from './pptx.mjs';
import {startKeepAwake,initialKeepAwake} from './tv.mjs';
import {createHistoryStore,makeEntry,hashBoard} from './history.mjs';
import {boardDimensions} from './board-size.mjs';

export function createApp(env){
const {document,window,location,localStorage,fetch,EventSource,ResizeObserver,Image,history,performance,DOMParser,setTimeout,clearTimeout,setInterval,clearInterval,AbortSignal}=env;
const root=document.getElementById('stage'), status=document.getElementById('status'), textLayer=document.getElementById('text-layer');
let {width:WIDTH,height:HEIGHT}=boardDimensions();
const canvas=new env.StaticCanvas('board',{width:WIDTH,height:HEIGHT,backgroundColor:'#ffffff',renderOnAddRemove:false});
let rev='', linked=false, last=0, inFlight=0, timer, errors=0, currentBoard=null;
const historyStore=env.indexedDB?createHistoryStore(env.indexedDB):null;
let pendingSync=null,syncTimer=null,syncingBoard=null,historyMode=false;
let historyWrites=Promise.resolve(), navigation=Promise.resolve();
const enqueue=step=>{const task=navigation.then(step);navigation=task.catch(()=>{});return task;};
const saveHistory=(board,revision)=>{if(historyStore)historyWrites=historyWrites.then(()=>historyStore.add(makeEntry(board,revision,Date.now()))).catch(()=>{});};
const sameBoard=(a,b)=>a&&b&&hashBoard(a)===hashBoard(b);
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
}
// On a reload, a lagging fallback response must not replace a newer board
// already received by this browser. Do not read history until authenticated.
function acceptBoard(j){return enqueue(async()=>{
 if(!j.board||!(Number(j.rev)>Number(rev||0)))return false;
 let cached=false;
 if(!rev&&historyStore){
  const entries=await historyStore.list().catch(()=>[]);
  if(entries.length&&Number(entries[0].rev)>Number(j.rev)){j={board:entries[0].board,rev:entries[0].rev};cached=true;}
 }
 // A write_view is echoed back over both transports. Treat the echo as an
 // acknowledgement, not a newly visited board or a reason to reset navigation.
 if(sameBoard(j.board,pendingSync)||sameBoard(j.board,syncingBoard)){
  rev=j.rev;document.body.dataset.revision=rev;last=Date.now();return false;
 }
 await draw(j.board);
 rev=j.rev;last=Date.now();historyMode=false;pendingSync=null;saveHistory(j.board,rev);
 document.body.dataset.revision=rev;return !cached;
});}
function delay(){return errors>2?2000:500;}
async function poll(){
 if(document.hidden||!linked||inFlight>=6)return;inFlight++;clearTimeout(timer);timer=setTimeout(poll,delay());const start=performance.now();
 try{
  const u=new URL(window.BOARD_ENDPOINT,location.href);if(!['https:','http:'].includes(u.protocol))throw Error();
  const requested=performance.now();
  const res=await fetch(u,{method:'POST',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(7000),
   headers:{'Content-Type':'text/plain;charset=UTF-8'},
   body:JSON.stringify({action:'read_view',token:realtime.viewToken,after:rev})}),j=await res.json();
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
 }catch{errors++;if(!sseHealthy)status.textContent='再接続中';}
 finally{inFlight--;}
}

let realtime=null, sseHealthy=false;
function showAuthed(){
 document.getElementById('logout').hidden=false;document.getElementById('pptx-save').hidden=false;document.getElementById('history-prev').hidden=false;document.getElementById('history-next').hidden=false;
}
async function onCredential(resp){
 status.textContent='確認中';
 try{
  const r=await fetch(window.BOARD_ENDPOINT,{method:'POST',credentials:'omit',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action:'auth',credential:resp.credential})});
  const j=await r.json();
  if(!j.ok)throw Error();
  document.getElementById('login').hidden=true;showAuthed();
  realtime=j;try{localStorage.setItem('wb-session',JSON.stringify(j));}catch{} linked=true; last=Date.now();
  connectSse(); poll();
 }catch{status.textContent='ログイン失敗';}
}
function connectSse(){
 if(!realtime?.endpoint)return;
 const u=new URL(realtime.endpoint); u.pathname=u.pathname.replace(/\/?$/,'/events');
 u.searchParams.set('t',realtime.viewToken);
 const es=new EventSource(u);
 es.onopen=()=>{sseHealthy=true;status.textContent=historyMode?'履歴表示中':rev?'接続中':'取得中';};
 es.onmessage=async ev=>{
  try{const j=JSON.parse(ev.data);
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
document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(!document.hidden){last=Date.now();poll();}});
let saved=null;try{saved=JSON.parse(localStorage.getItem('wb-session')||'null');}catch{}
const magicToken=new URLSearchParams(location.hash.slice(1)).get('magic');
if(magicToken&&window.BOARD_ENDPOINT){
 status.textContent='確認中';
 fetch(window.BOARD_ENDPOINT,{method:'POST',credentials:'omit',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action:'magic',token:magicToken})})
  .then(r=>r.json()).then(j=>{if(!j.ok)throw Error();realtime=j;try{localStorage.setItem('wb-session',JSON.stringify(j));}catch{}linked=true;last=Date.now();showAuthed();connectSse();poll();})
  .catch(()=>startLogin());
}else if(saved?.endpoint&&saved?.viewToken){realtime=saved;linked=true;last=Date.now();showAuthed();connectSse();poll();}
else if(window.BOARD_ENDPOINT&&window.GOOGLE_CLIENT_ID)startLogin();else status.textContent='未設定';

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
 const next=new URL(location.href);
 next.searchParams.set('v',String(Date.now()));
 location.replace(next.href);
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkVersion();});
if(validBuild(currentBuild)){
 checkVersion();
 const versionTimer=setInterval(checkVersion,VERSION_INTERVAL_MS);
 window.addEventListener('pagehide',event=>{if(!event.persisted)clearInterval(versionTimer);});
}


async function syncPending(){
 if(!pendingSync||!realtime?.viewToken||syncingBoard)return;
 const board=syncingBoard=pendingSync;
 let retry=false;
 try{
  const r=await fetch(window.BOARD_ENDPOINT,{method:'POST',credentials:'omit',headers:{'Content-Type':'text/plain;charset=UTF-8'},
   body:JSON.stringify({action:'write_view',token:realtime.viewToken,board})});
  const j=await r.json();if(!j.ok)throw Error();
  await enqueue(()=>{
   if(Number(j.rev)>Number(rev)){rev=j.rev;document.body.dataset.revision=rev;}
   if(pendingSync===board)pendingSync=null;
  });
 }catch{retry=pendingSync===board;if(retry){clearTimeout(syncTimer);syncTimer=setTimeout(syncPending,5000);}}
 finally{syncingBoard=null;if(!retry)syncPending();}
}
function navigateHistory(delta){
 const step=async()=>{
  await historyWrites;
  const entries=historyStore?await historyStore.list().catch(()=>[]):[];
  if(!entries.length)return;
  // Find the displayed board instead of relying on an index that an incoming
  // echo or insertion can invalidate. The selected board stays at its place.
  const index=Math.max(0,entries.findIndex(entry=>sameBoard(entry.board,currentBoard)));
  const target=Math.min(Math.max(index+delta,0),entries.length-1);
  if(target===index)return;
  const entry=entries[target];
  await draw(entry.board);
  historyMode=true;status.textContent='履歴表示中';
  pendingSync=entry.board;syncPending();
 };
 return enqueue(step);
}
document.getElementById('history-prev').addEventListener('click',()=>navigateHistory(1));
document.getElementById('history-next').addEventListener('click',()=>navigateHistory(-1));

document.getElementById('logout').addEventListener('click',()=>{try{env.google.accounts.id.disableAutoSelect();}catch{}try{localStorage.removeItem('wb-session');}catch{}location.reload();});

document.getElementById('pptx-save').addEventListener('click',async()=>{
 if(!currentBoard){status.textContent='図がありません';return;}
 try{await env.saveBoardAsPptx(currentBoard,env.PptxGenJS);status.textContent='保存しました';}
 catch{status.textContent='保存失敗';}
});
return {fit,draw,poll,navigateHistory,onCredential,connectSse,startLogin,checkVersion,reportTiming,element,layoutTextLayer,get keepAwake(){return keepAwake;},
 getState:()=>({rev,linked,errors,currentBoard,last,inFlight})};
}

/* c8 ignore start -- browser bootstrap wiring; verified by build and staging */
if(typeof document!=='undefined'&&document.getElementById('stage')){
 createApp({document,window,location,localStorage,fetch:window.fetch.bind(window),EventSource,ResizeObserver,Image,history,performance,DOMParser,
  setTimeout:window.setTimeout.bind(window),clearTimeout:window.clearTimeout.bind(window),
  setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),
  AbortSignal,navigator:window.navigator,indexedDB:window.indexedDB,StaticCanvas,Rect,Textbox,Line,FabricImage,PptxGenJS,saveBoardAsPptx,
  get google(){return window.google;}});
}
/* c8 ignore stop */
