import {jsonPost} from './transport.mjs';
import {isHistoryId,historyId,findLocalHistory,editedEntryId} from './history-sync.mjs';
import {sameBoard,detachedFrom,STATUS,connectionStatus} from './viewer-history.mjs';

// The realtime server's read_view request, shared by polling and individual URLs.
export function realtimeUrl(view){
 const u=new URL(view.realtime.endpoint);
 if(!['https:','http:'].includes(u.protocol))throw Error();
 return u;
}
export function readView(io,url,view,extra){
 return jsonPost(io.fetch,url,{action:'read_view',token:view.realtime.viewToken,...extra},{signal:io.AbortSignal.timeout(7000)});
}

// Render timing reports. The key stays in this tab's memory; normal viewers
// never send telemetry.
export function installTiming(app){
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
  jsonPost(io.fetch,io.window.BOARD_ENDPOINT,{action:'render_timing',key,rev:revision,
   requestedAtMs:epochMs(requested),receivedAtMs:epochMs(received),renderedAtMs:epochMs(rendered)},
   {mode:'no-cors',keepalive:true}).catch(()=>{});
 };
}

// The live feed: SSE plus read_view polling, both delivering the same messages.
export function installLiveFeed(app){
 const {env,io,view,address}=app;const {document,performance}=io;
 // Only the realtime server publishes live revisions. A local cached history
 // can be drawn immediately at startup but must not override a live response.
 app.acceptBoard=j=>app.enqueue(async()=>{
  if(!j.board||!(Number(j.rev)>Number(view.rev||0)))return false;
  // Live revisions are tracked and archived even while a local snapshot is displayed.
  // History navigation never republishes a board or manufactures a revision.
  if(!view.historyMode)await app.drawLatest(j.board);
  view.fallbackPreview=null;view.liveBoard=j.board;view.rev=j.rev;view.last=Date.now();app.saveHistory(j.board,view.rev);
  document.body.dataset.revision=view.rev;app.refreshArrows();
  if(view.historyMode&&(view.currentArchiveId?view.currentArchiveId===await historyId(j.board,env.crypto).catch(()=>null):sameBoard(j.board,view.currentBoard)))view.historyMode=false;
  return !view.historyMode;
 });
 // Display commands are transient and separate from live board revisions.
 // Serialize with history navigation and live rendering; never publish a scene.
 let pendingDisplay=Promise.resolve();
 async function applyDisplay(command){
  if(!isHistoryId(command.id)||!Number.isSafeInteger(command.cursor))return;
  if(command.cursor<=(view.displayCursor??-1))return pendingDisplay;
  view.displayCursor=command.cursor;
  pendingDisplay=app.enqueue(async()=>{
   const id=command.id;
   try{
    await app.initialSnapshot;await app.historySaved();
    const local=app.historyStore?await findLocalHistory(app.historyStore,id):null;
    if(local)await app.draw(local.board,editedEntryId(local));
    else{
     try{await app.fetchSnapshot(id);}
     catch(e){if(view.liveBoard&&await historyId(view.liveBoard,env.crypto)===id)await app.draw(view.liveBoard);else throw e;}
    }
    app.setCurrentId(id);address.showBoard(id,false);
    view.historyMode=view.liveBoard&&await historyId(view.liveBoard,env.crypto).catch(()=>null)===id?false:Boolean(view.currentArchiveId)||detachedFrom(view.currentBoard,view.liveBoard);
    app.showViewStatus();
    await app.refreshArrows();
   }catch{app.setStatus(STATUS.unavailable);}
  });
  return pendingDisplay;
 }
 app.applyDisplay=applyDisplay;
 async function applyHistoryChange(command){
  if(!isHistoryId(command.id)||!Number.isSafeInteger(command.cursor)||command.cursor<=(view.historyCursor??-1))return;
  view.historyCursor=command.cursor;
  if(command.entry)await app.acceptHistoryEdit(command);
  if(command.error&&view.historyMode&&view.currentId===command.id)app.setStatus('履歴同期の競合・拒否：保存済みの内容を再取得します');
  await app.refreshArchiveNow();
 }
 const delay=()=>view.errors>2?2000:app.pollIntervalMs;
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
   const res=await readView(io,u,view,{after:view.rev,insertAfter:view.lastInsertRev,...(view.displayCursor===null?{}:{displayAfter:view.displayCursor}),...(view.historyCursor===null?{}:{historyAfter:view.historyCursor})}),j=await res.json();
   const received=performance.now();
   if(!res.ok||!j.ok)throw Error();
   if(await app.acceptBoard(j))recordTiming(start,requested,received);
   view.errors=0;app.setStatus(connectionStatus(view.historyMode,view.rev));
   if(Array.isArray(j.inserts))for(const ins of j.inserts)app.acceptInsert(ins);
   if(j.display)await applyDisplay(j.display);
   if(Number.isSafeInteger(j.displayCursor))view.displayCursor=Math.max(view.displayCursor??0,j.displayCursor);
   if(j.historyChanged)await applyHistoryChange(j.historyChanged);
   if(Number.isSafeInteger(j.historyCursor))view.historyCursor=Math.max(view.historyCursor??0,j.historyCursor);
  }catch{view.errors++;if(!view.sseHealthy)app.setStatus(view.fallbackPreview?STATUS.fallback:STATUS.reconnecting);}
  finally{view.inFlight--;app.refreshSharedPicker?.();}
 };
 let liveSource=null,liveRetry=null;
 app.stopLegacyFeed=()=>{liveSource?.close();if(liveRetry!==null)io.clearTimeout(liveRetry);io.clearTimeout(view.timer);};
 app.connectSse=()=>{
  if(!view.realtime?.endpoint||app.activateTransport&&!view.linked||app.legacyNetworkReady&&!app.legacyNetworkReady())return;
  const u=new URL(view.realtime.endpoint); u.pathname=u.pathname.replace(/\/?$/,'/events');
  u.searchParams.set('t',view.realtime.viewToken);
  const es=new io.EventSource(u);liveSource=es;
  es.onopen=()=>{if(app.activateTransport&&!view.linked)return;view.sseHealthy=true;app.setStatus(connectionStatus(view.historyMode,view.rev));app.refreshSharedPicker?.();};
  es.onmessage=async ev=>{
   if(app.activateTransport&&!view.linked)return;
   try{const j=JSON.parse(ev.data);
    if(j.action==='show_history'){await applyDisplay(j);return;}
    if(j.action==='history_updated'){await applyHistoryChange(j);return;}
    if(j.action==='insert_history'){app.acceptInsert(j);return;}
    const received=performance.now();
    if(await app.acceptBoard(j)){view.sseHealthy=true;app.setStatus(STATUS.live);app.reportTiming(view.rev,received,received,performance.now());}
   }catch{}
  };
  es.onerror=()=>{view.sseHealthy=false;app.refreshSharedPicker?.();es.close();if(!app.activateTransport||view.linked)liveRetry=io.setTimeout(app.connectSse,3000);};
 };
}
