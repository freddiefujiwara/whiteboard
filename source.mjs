import {StaticCanvas,Rect,Textbox,Line,FabricImage} from 'fabric';
import PptxGenJS from 'pptxgenjs';
import {saveBoardAsPptx} from './pptx.mjs';

export function createApp(env){
const {document,window,location,localStorage,fetch,EventSource,ResizeObserver,Image,history,performance,DOMParser,setTimeout,clearTimeout,setInterval,clearInterval,AbortSignal}=env;
const root=document.getElementById('stage'), status=document.getElementById('status'), WIDTH=1200,HEIGHT=675;
const canvas=new env.StaticCanvas('board',{width:WIDTH,height:HEIGHT,backgroundColor:'#ffffff',renderOnAddRemove:false});
let rev='', linked=false, last=0, inFlight=0, timer, errors=0, currentBoard=null;
let old=new Map();
const imageElements=new Map();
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
function fit(){
 const w=root.clientWidth,h=root.clientHeight;
 const r=Math.min(w/WIDTH,h/HEIGHT);
 canvas.setDimensions({width:w,height:h});
 canvas.setViewportTransform([r,0,0,r,(w-WIDTH*r)/2,(h-HEIGHT*r)/2]);canvas.renderAll();
}
async function element(o){
 const common={left:o.x,top:o.y,originX:'left',originY:'top',objectCaching:false,selectable:false,evented:false,fill:o.color};
 switch(o.type){
  case 'rect':return new env.Rect({...common,width:o.w,height:o.h,rx:14,ry:14});
  case 'text':return new env.Textbox(o.text,{...common,width:o.w,fontSize:o.h,fontFamily:'Arial, sans-serif',fontWeight:'600'});
  case 'line':return new env.Line([o.x,o.y,o.x+o.w,o.y+o.h],{stroke:o.color,strokeWidth:4,selectable:false,evented:false});
  case 'image': {
    if(typeof o.src!=='string'||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(o.src)||o.src.length>120000)throw Error('invalid image');
    if(!imageElements.has(o.src)){const im=new Image();im.src=o.src;await im.decode();if(imageElements.size>=24)imageElements.delete(imageElements.keys().next().value);imageElements.set(o.src,im);}
    const im=imageElements.get(o.src);return new env.FabricImage(im,{...common,scaleX:o.w/im.naturalWidth,scaleY:o.h/im.naturalHeight});
  }
  default:throw Error('unknown object');
 }
}
async function draw(scene){
 if(scene?.schema!==1||scene.demo!==true||!Array.isArray(scene.objects)||scene.objects.length>50)throw Error('invalid scene');
 const list=await Promise.all(scene.objects.map(async o=>{
  const sig=JSON.stringify(o),saved=old.get(o.id);return [o.id,saved?.sig===sig?saved:{sig,obj:await element(o)}];
 }));
 currentBoard=scene;canvas.remove(...canvas.getObjects());canvas.add(...list.map(([,o])=>o.obj));old=new Map(list);canvas.renderAll();
}
function delay(){return errors>2?2000:500;}
async function poll(){
 if(document.hidden||!linked||inFlight>=6)return;inFlight++;clearTimeout(timer);timer=setTimeout(poll,delay());const start=performance.now();
 try{
  const u=new URL(window.BOARD_ENDPOINT,location.href);if(!['https:','http:'].includes(u.protocol))throw Error();
  if(rev)u.searchParams.set('after',rev);u.searchParams.set('_',String(Date.now()));
  const requested=performance.now();
  const res=await fetch(u,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(7000)}),j=await res.json();
  const received=performance.now();
  if(!res.ok||!j.ok)throw Error();
  if(j.board&&Number(j.rev)>Number(rev||0)){
   await draw(j.board);
   const drawn=performance.now(), fetchMs=received-requested, drawMs=drawn-received, data=document.body.dataset;
   rev=j.rev;last=Date.now();
   data.receivedMs=String(Math.round(drawn-start));
   data.receivedAtMs=String(Math.round(performance.timeOrigin+received));
   data.renderedAtMs=String(Math.round(performance.timeOrigin+drawn));
   data.requestToReceiveMs=fetchMs.toFixed(1);
   data.receiveToDrawMs=drawMs.toFixed(1);
   data.revision=rev;
   reportTiming(rev,requested,received,drawn);
  }
  errors=0;status.textContent='接続中 · '+(rev?'最新の図を表示':'初回取得中');
 }catch{errors++;status.textContent='接続を再確認中';}
 finally{inFlight--;}
}

let realtime=null;
function showAuthed(){
 document.getElementById('logout').hidden=false;document.getElementById('pptx-save').hidden=false;document.getElementById('copy-text').hidden=false;
}
async function onCredential(resp){
 status.textContent='ログイン確認中';
 try{
  const r=await fetch(window.BOARD_ENDPOINT,{method:'POST',credentials:'omit',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action:'auth',credential:resp.credential})});
  const j=await r.json();
  if(!j.ok)throw Error();
  document.getElementById('login').hidden=true;showAuthed();
  realtime=j;try{localStorage.setItem('wb-session',JSON.stringify(j));}catch{} linked=true; last=Date.now();
  connectSse(); poll();
 }catch{status.textContent='ログインできませんでした';}
}
function connectSse(){
 if(!realtime?.endpoint)return;
 const u=new URL(realtime.endpoint); u.pathname=u.pathname.replace(/\/?$/,'/events');
 u.searchParams.set('t',realtime.viewToken);
 const es=new EventSource(u);
 es.onmessage=async ev=>{
  try{const j=JSON.parse(ev.data);
   if(j.board&&Number(j.rev)>Number(rev||0)){const received=performance.now();await draw(j.board);rev=j.rev;last=Date.now();document.body.dataset.revision=rev;status.textContent='接続中 · 最新の図を表示';reportTiming(rev,received,received,performance.now());}
  }catch{}
 };
 es.onerror=()=>{es.close();setTimeout(connectSse,3000);};
}
function startLogin(){
 const box=document.getElementById('login'); box.hidden=false;
 status.textContent='ログインが必要です';
 const init=()=>{env.google.accounts.id.initialize({client_id:window.GOOGLE_CLIENT_ID,callback:onCredential});
  env.google.accounts.id.renderButton(document.getElementById('gbtn'),{theme:'outline',size:'large'});
  env.google.accounts.id.prompt();};
 if(env.google?.accounts?.id)init(); else setTimeout(startLogin,300);
}
new ResizeObserver(fit).observe(root);fit();
document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(!document.hidden){last=Date.now();poll();}});
let saved=null;try{saved=JSON.parse(localStorage.getItem('wb-session')||'null');}catch{}
const magicToken=new URLSearchParams(location.hash.slice(1)).get('magic');
if(magicToken&&window.BOARD_ENDPOINT){
 status.textContent='ログイン確認中';
 fetch(window.BOARD_ENDPOINT,{method:'POST',credentials:'omit',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action:'magic',token:magicToken})})
  .then(r=>r.json()).then(j=>{if(!j.ok)throw Error();realtime=j;try{localStorage.setItem('wb-session',JSON.stringify(j));}catch{}linked=true;last=Date.now();showAuthed();connectSse();poll();})
  .catch(()=>startLogin());
}else if(saved?.endpoint&&saved?.viewToken){realtime=saved;linked=true;last=Date.now();showAuthed();connectSse();poll();}
else if(window.BOARD_ENDPOINT&&window.GOOGLE_CLIENT_ID)startLogin();else status.textContent='公開先が未設定です';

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

document.getElementById('logout').addEventListener('click',()=>{try{env.google.accounts.id.disableAutoSelect();}catch{}try{localStorage.removeItem('wb-session');}catch{}location.reload();});

// Copy the board text in object order. A transparent selectable layer would
// have to track the canvas fit transform and SSE redraws, so a banner button
// is the minimal change that leaves rendering untouched.
async function copyText(){
 if(!currentBoard){status.textContent='コピーできる文字がまだありません';return;}
 const text=currentBoard.objects.filter(o=>o.type==='text').map(o=>o.text).filter(Boolean).join('\n');
 if(!text){status.textContent='コピーできる文字がありません';return;}
 try{await window.navigator.clipboard.writeText(text);status.textContent='文字をコピーしました';return;}catch{}
 // Fallback for browsers without the async clipboard API (older mobile Safari).
 try{
  const ta=document.createElement('textarea');
  try{
   ta.value=text;ta.readOnly=true;
   ta.style.position='fixed';ta.style.opacity='0';ta.style.fontSize='16px';
   document.body.appendChild(ta);ta.select();ta.setSelectionRange(0,text.length);
   if(!document.execCommand('copy'))throw Error();
  }finally{ta.remove();}
  status.textContent='文字をコピーしました';
 }catch{status.textContent='文字をコピーできませんでした';}
}
document.getElementById('copy-text').addEventListener('click',copyText);
document.getElementById('pptx-save').addEventListener('click',async()=>{
 if(!currentBoard){status.textContent='保存できる図がまだありません';return;}
 try{await env.saveBoardAsPptx(currentBoard,env.PptxGenJS);status.textContent='PowerPoint形式で保存しました';}
 catch{status.textContent='PowerPoint形式で保存できませんでした';}
});
return {fit,draw,poll,onCredential,connectSse,startLogin,checkVersion,reportTiming,element,copyText,
 getState:()=>({rev,linked,errors,currentBoard,last,inFlight})};
}

/* c8 ignore start -- browser bootstrap wiring; verified by build and staging */
if(typeof document!=='undefined'&&document.getElementById('stage')){
 createApp({document,window,location,localStorage,fetch:window.fetch.bind(window),EventSource,ResizeObserver,Image,history,performance,DOMParser,
  setTimeout:window.setTimeout.bind(window),clearTimeout:window.clearTimeout.bind(window),
  setInterval:window.setInterval.bind(window),clearInterval:window.clearInterval.bind(window),
  AbortSignal,StaticCanvas,Rect,Textbox,Line,FabricImage,PptxGenJS,saveBoardAsPptx,
  get google(){return window.google;}});
}
/* c8 ignore stop */
