import {productionJournal,confirmTransportAuthority} from './transport-mode.mjs';
import {createUnsentStore,installHeldInputViewer,includeLegacyRecovery} from './unsent-input.mjs';
import {installSharedPicker} from './shared-picker.mjs';
import {showHistoryArrows,hasLocalGutters} from './viewer-history.mjs';
import {boardRoute,historyId} from './history-sync.mjs';
import {validateStoredBoard,validatePost} from './board-validation.mjs';

import {pendingLabel} from './journal-labels.mjs';
const empty={schema:1,demo:true,objects:[]};
const canon=b=>validatePost(JSON.stringify(b));

export function installJournalViewer(app,session,verified,{makeClient=productionJournal,legacyDrafts=false,legacyEntries=[],confirmAuthority=confirmTransportAuthority}={}){
 const {env,io,ui,view,address,renderer}=app;
 const life=new AbortController(),active=()=>!life.signal.aborted;
 const safeEnv={...env,fetch:(url,o)=>{
  life.signal.throwIfAborted();
  return env.fetch(url,{...o,signal:AbortSignal.any([o.signal,life.signal])});
 }};
 let head=null,current=null,pinned=address.route.id,lastCursor=null,loaded=false,invalidRoute=false;
 let busy=false,editing=null,refreshing=false,refreshCancel=null,queued=false,source=null,timer=null,clickTimer=null;
 let pending=null,cache=new Map(),thumbCancel=null,healthy=false,sceneEpoch=0;
 const canWrite=!legacyDrafts&&typeof (env.navigator??io.window.navigator)?.locks?.request==='function';
 // Writes stay closed until the GAS authority confirms the distributor answer.
 let writeBlock=verified.confirmed===false?'通信方式を確認中：閲覧のみ':null;
 const writable=()=>canWrite&&!writeBlock;
 const status=text=>{if(active())ui.status.textContent=text;};
 app.setStatus=status;
 const network=()=>active()&&healthy&&view.linked&&(env.navigator??io.window.navigator)?.onLine!==false;
 const retryable=()=>['local','pending','committed'].includes(pending?.status);
 const unsent=createUnsentStore(env,verified,'viewer');
 const heldRefresh=installHeldInputViewer(io.document,ui.heldInput,ui.heldOutput,includeLegacyRecovery(unsent,legacyEntries),active);
 const client=makeClient(safeEnv,session,verified,d=>{if(active()){pending=d;controls();}});
 function controls(){
  if(!active())return;
  view.deleting=busy||Boolean(editing);view.errors=(!healthy||head?.blocked)?1:0;view.fallbackPreview=head?.source==='gas'?'confirmed-gas':null;
  view.rev=head?String(head.seq):'';
  ui.deleteButton.disabled=!writable()||!network()||!current||busy||Boolean(editing)||Boolean(pending);ui.editLink.hidden=!current;
  ui.pptxSave.disabled=!current;ui.prev.disabled=busy||Boolean(editing);ui.next.disabled=ui.prev.disabled;
  if(!busy&&!editing)showHistoryArrows(ui.prev,ui.next,view.entries,view.index);
  ui.textSync.hidden=!pending&&!writeBlock&&canWrite&&!heldRefresh();ui.textStatus.textContent=legacyDrafts?'旧方式の下書き保留：閲覧のみ':!canWrite?'端末の排他制御非対応：閲覧のみ':writeBlock??(pending?pendingLabel(pending.status)+(pending.reason?'：'+pending.reason:''):'');
  ui.textDiscard.hidden=true;ui.textRestore.hidden=true;
  if(ui.journalRetry){ui.journalRetry.hidden=!pending;ui.journalRetry.disabled=!network()||busy||Boolean(editing)||!retryable();}
  app.refreshSharedPicker?.();
 }
 // Confirm both the journal metadata and the canonical payload, not merely ID.
 async function verifiedBoard(meta,raw){
  const board=validateStoredBoard(raw);
  if(await historyId(board,env.crypto)!==meta.contentId)throw Error('図の内容を確認できません');
  return {...meta,board};
 }
 async function entryFor(meta,signal){
  const key=meta.id+':'+meta.contentId+':'+meta.version;
  const saved=cache.get(key);if(saved)return saved;
  let entry;
  if(meta.board)entry=await verifiedBoard(meta,meta.board);
  else if(meta.id===head.latestId)entry=await verifiedBoard(meta,head.board);
  else {
   const row=await client.history(meta.id,signal);
   if(row.id!==meta.id||row.contentId!==meta.contentId||row.version!==meta.version)throw Error('履歴が更新されました');
   entry=await verifiedBoard(meta,row.board);
  }
  signal?.throwIfAborted();life.signal.throwIfAborted();cache.set(key,entry);return entry;
 }
 async function paint(entry,push=false){
  const b=entry?.board??empty,scene=renderer.prepare(b),objects=await scene.objects;
  life.signal.throwIfAborted();
  sceneEpoch++;renderer.paint(b,scene.dimensions,objects);
  current=entry;view.currentBoard=entry?.board??null;view.currentId=entry?.id??null;view.currentArchiveId=view.currentId;
  view.index=view.entries.findIndex(e=>e.id===view.currentId);
  view.historyMode=Boolean(entry&&entry.id!==head?.latestId);
  ui.editLink.href=address.page('post/'+(view.currentId??'')).href;
  if(!invalidRoute)address.showBoard(view.currentId,push);
  controls();
 }
 // Shared picker is existing UI. Only verified thumbnails become choices.
 function loadThumbnails(snapshot){
  thumbCancel?.abort();const cancel=new AbortController();thumbCancel=cancel;
  const records=[...snapshot.records].reverse(),signal=AbortSignal.any([life.signal,cancel.signal]);
  const key=r=>r.id+':'+r.contentId+':'+r.version;
  const publish=()=>{
   if(signal.aborted||head?.seq!==snapshot.seq||head?.digest!==snapshot.digest)return;
   // Do not mislabel an older figure as the latest while its preview loads.
   if(!records.length||!cache.has(key(records[0]))){view.sharedChoices=[];}
   else view.sharedChoices=records.map(r=>cache.get(key(r))).filter(Boolean);
   app.refreshSharedPicker?.();
  };
  publish();
  void (async()=>{
   let position=0;
   async function worker(){while(!signal.aborted&&position<records.length){const r=records[position++];try{await entryFor(r,signal);publish();}catch{}}}
   await Promise.all([worker(),worker(),worker()]);
  })();
 }
 function cancelRead(){refreshCancel?.abort();thumbCancel?.abort();}
 async function apply(state,{initial=false,push=false,signal}={}){
  life.signal.throwIfAborted();signal?.throwIfAborted();
  if(!state.head){healthy=false;controls();throw Error('確認済み履歴を取得できません');}
  const previous=head;head=state.head;pending=state.pending;healthy=true;
  view.entries=[...head.records].reverse();
  if(!initial&&lastCursor!==null&&state.displayCursor!==null&&state.displayCursor!==lastCursor){pinned=state.selectedId===head.latestId?null:state.selectedId;invalidRoute=false;}
  if(state.displayCursor!==null)lastCursor=state.displayCursor;
  if(pinned&&!head.records.some(r=>r.id===pinned)){
   if(!loaded&&address.route.id){invalidRoute=true;await paint(null);status('図を取得できません');loaded=true;loadThumbnails(head);return;}
   pinned=null;
  }
  const id=invalidRoute?null:pinned??head.latestId,meta=head.records.find(r=>r.id===id);
  if(meta&&(!current||current.id!==id||current.contentId!==meta.contentId||current.version!==meta.version))await paint(await entryFor(meta,signal),push);
  else if(!meta&&current||!loaded&&!meta)await paint(null,push);
  else if(current){current={...meta,board:current.board};view.index=view.entries.findIndex(e=>e.id===id);}
  if(!active()||signal?.aborted)return;
  loaded=true;
  if(canWrite&&pending?.status==='committed'&&head.seq>=pending.receipt.seq&&(head.seq!==pending.receipt.seq||head.digest===pending.committedDigest)){
   await client.acknowledge(pending.op.opId);pending=client.status().pending;
  }
  if(!previous||previous.seq!==head.seq||previous.digest!==head.digest||thumbCancel?.signal.aborted){const retained=new Set(head.records.map(r=>r.id+':'+r.contentId+':'+r.version));for(const k of cache.keys())if(!retained.has(k))cache.delete(k);loadThumbnails(head);}
  status(invalidRoute?'図を取得できません':head.source==='gas'?'GAS保存済みの履歴を表示中':view.historyMode?'履歴表示中':'接続中');
  controls();
 }
 async function refresh(event,initial=false){
  if(!active()||refreshing||editing||busy)return;
  refreshing=true;const cancel=new AbortController();refreshCancel=cancel;
  try{const state=event?await client.onEvent(event,cancel.signal):await client.read(cancel.signal);if(active()&&!cancel.signal.aborted&&!editing)await apply(state,{initial,signal:cancel.signal});}
  catch(e){if(active()&&!cancel.signal.aborted){healthy=false;pending=client.status().pending;status('未確認：'+e.message);controls();}}
  finally{refreshing=false;if(refreshCancel===cancel)refreshCancel=null;}
 }
 function run(fn){cancelRead();return app.enqueue(async()=>{if(active())return fn();}).catch(e=>{status('未確認：'+e.message);});}
 async function local(id,push){
  if(editing||busy||!head)return;
  if(id&&!head.records.some(r=>r.id===id)){invalidRoute=true;pinned=id;}else {invalidRoute=false;pinned=id===head.latestId?null:id;}
  await apply(client.status(),{initial:true,push});
 }
 app.navigateHistory=delta=>run(async()=>{const target=view.entries[Math.max(0,view.index)+delta];if(target)await local(target.id,true);});
 app.openSnapshot=()=>run(()=>local(boardRoute(io.location).id,false));
 app.poll=()=>refresh();app.syncArchive=()=>refresh();
 app.sharedShow=async id=>{
  if(!network()||editing||busy||!head?.records.some(r=>r.id===id))throw Error('共有表示を確認できません');
  cancelRead();
  await app.enqueue(async()=>{const next=await client.show(id);if(active()){pinned=next.selectedId===next.head.latestId?null:next.selectedId;invalidRoute=false;await apply(next);}});
 };
 app.refreshArrows=async()=>controls();
 let geometry=null;
 app.refreshLocalLayout=()=>{
  if(!geometry||!active())return;
  const {width,height,left,boardWidth,boardHeight}=geometry;
  const gutters=hasLocalGutters(width,height+(ui.localFooter.hidden?0:44),boardWidth,boardHeight),host=gutters?ui.root:ui.localFooter;
  ui.localFooter.hidden=gutters;
  for(const button of [ui.prev,ui.next]){if(button.parentNode!==host)host.appendChild(button);button.style.width=gutters?Math.max(0,Math.floor(left))+'px':'';}
 };
 renderer.setNavigationLayout(layout=>{geometry=layout;app.refreshLocalLayout();});
 app.historyEnabled=true;
 view.linked=true;
 installSharedPicker(app);
 ui.prev.addEventListener('click',()=>app.navigateHistory(1));
 ui.next.addEventListener('click',()=>app.navigateHistory(-1));
 io.window.addEventListener('popstate',app.openSnapshot);
 async function deleteEntry(entry){
  if(!writable()||!network()||!head||pending||busy)throw Error('下書きの同期を確認してください');
  const op=client.prepare('delete',{id:entry.id,expectedVersion:entry.version});
  busy=true;controls();
  try{pending=await client.submit(op);}
  finally{busy=false;pending=client.status().pending;controls();}
  await refresh();
 }
 async function retry(){
  if(!writable()||!network()||busy||editing||!retryable())return;
  busy=true;controls();
  try{pending=await client.retry();}
  finally{busy=false;pending=client.status().pending;controls();}
  await refresh();
 }
 ui.journalRetry?.addEventListener('click',()=>run(retry));
 ui.deleteButton.addEventListener('click',()=>{
  const base=current;
  return run(async()=>{
   if(!base||current?.id!==base.id||current.version!==base.version||!writable()||pending||editing||busy||!network())return;
   if(!io.window.confirm('表示中の図を共有履歴から削除しますか？'))return;
   await deleteEntry(base);
  });
 });
 function restoreInput(draft){
  const {target,object,input}=draft;
  target.textContent=object.text;input.remove();target.style.height='';target.tabIndex=0;target.setAttribute('role','button');target.setAttribute('aria-label','文字を編集：'+object.text);renderer.setTextEditing(null);
 }
 async function finish(cancel=false){
  const draft=editing;
  if(!draft||draft.finishing||!active())return;draft.finishing=true;
  const value=draft.input.value;let submittedOpId=null;
  if(cancel||value===draft.object.text){try{unsent.clear();}catch{}restoreInput(draft);editing=null;controls();return;}
  try{
   unsent.save({id:draft.entry.id,contentId:draft.entry.contentId,recordVersion:draft.entry.version,seq:draft.seq,digest:draft.digest,objectId:draft.object.id,text:value});
   const board=canon({...draft.entry.board,objects:draft.entry.board.objects.map(o=>o.id===draft.object.id?{...o,text:value}:o)});
   if(!writable()||!network()||busy||pending)throw Error('現在は保存できません');
   // The editor remains in place until the operation has a durable local record.
   const base=client.status().head;if(base?.seq!==draft.seq||base.digest!==draft.digest)throw Error('図の状態が更新されました。下書きは保留します');
   const op=client.prepare('edit',{id:draft.entry.id,expectedVersion:draft.entry.version,board});
   submittedOpId=op.opId;busy=true;controls();
   try{pending=await client.submit(op);}
   finally{busy=false;pending=client.status().pending;}
   try{unsent.clear();}catch{}restoreInput(draft);editing=null;controls();await refresh();
  }catch(e){
   if(pending?.op?.opId===submittedOpId&&submittedOpId){try{unsent.clear();}catch{}restoreInput(draft);editing=null;}
   else draft.finishing=false;
   controls();status('下書き保留：'+e.message);
  }
 }
 function openEditor(event){
  if(!active()||!writable()||!network()||busy||pending||editing||!current)return;
  const selection=io.window.getSelection?.();if(selection&&!selection.isCollapsed)return;
  const target=event.target,object=current.board.objects.find(o=>o.type==='text'&&target.id==='wb-text-'+o.id);if(!object)return;
  cancelRead();const input=io.document.createElement('textarea');input.className='wb-inline-input';input.value=object.text;input.maxLength=200;input.style.color=object.color;input.setAttribute('aria-label','文字を編集');
  const caret=selection?.focusNode&&selection.focusNode===target.firstChild?selection.focusOffset:object.text.length;
  const draft={target,object,input,entry:current,seq:head.seq,digest:head.digest};editing=draft;
  const resize=()=>{const font=Number.parseFloat(target.style.fontSize)||object.h,scale=Math.min(1,font/16);input.style.fontSize=Math.max(16,font)+'px';input.style.width=100/scale+'%';input.style.transform='translateY('+(-font*.09375)+'px) scale('+scale+')';input.style.height='auto';input.style.height=input.scrollHeight+'px';target.style.height=input.scrollHeight*scale+'px';};
  let composing=false,blurred=false;
  const commit=()=>{if(editing===draft)void run(()=>finish());};
  input.addEventListener('input',()=>{resize();try{if(input.value===object.text)unsent.clear();else unsent.save({id:current.id,contentId:current.contentId,recordVersion:current.version,seq:draft.seq,digest:draft.digest,objectId:object.id,text:input.value});heldRefresh();ui.textSync.hidden=false;}catch{status('端末下書きを保存できません。入力を控えてください');}});
  input.addEventListener('compositionstart',()=>composing=true);
  input.addEventListener('compositionend',()=>{composing=false;resize();if(blurred)commit();});
  input.addEventListener('blur',()=>{if(composing){blurred=true;io.setTimeout(()=>{if(blurred&&editing===draft)commit();},100);}else commit();});
  input.addEventListener('keydown',e=>{if(composing||e.isComposing||e.keyCode===229)return;if(e.key==='Escape'){e.preventDefault();void run(()=>finish(true));}else if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();input.blur();}});
  target.tabIndex=-1;target.removeAttribute('role');target.replaceChildren(input);renderer.setTextEditing(object.id,resize);input.focus({preventScroll:true});input.setSelectionRange(caret,caret);controls();
 }
 ui.textLayer.addEventListener('click',event=>{
  if(clickTimer!==null){io.clearTimeout(clickTimer);clickTimer=null;}
  if(event.detail>1)return;
  if(event.pointerType==='mouse'){const epoch=sceneEpoch;clickTimer=io.setTimeout(()=>{clickTimer=null;if(sceneEpoch===epoch)openEditor(event);},250);}else openEditor(event);
 });
 ui.textLayer.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.id?.startsWith('wb-text-')){e.preventDefault();openEditor(e);}});
 function poll(){
  if(!active()||queued||io.document.hidden||editing||busy)return;
  queued=true;void app.enqueue(async()=>{if(!active())return;pending=client.status().pending;if(writable()&&network()&&(pending?.status==='local'||pending?.status==='pending'))await retry();else await refresh();}).catch(e=>status('未確認：'+e.message)).finally(()=>{queued=false;});
 }
 app.connectSse=()=>{
  if(!active()||source)return;
  source=new io.EventSource(client.eventsUrl());
  source.onmessage=e=>{if(!active()||editing||busy||queued)return;try{const event=JSON.parse(e.data);queued=true;void app.enqueue(()=>refresh(event)).catch(e=>status('未確認：'+e.message)).finally(()=>queued=false);}catch{}};
  source.onerror=()=>status('配信再接続中');
 };
 const dispose=()=>{if(!active())return;life.abort();cancelRead();source?.close();if(timer!==null)io.clearInterval(timer);if(clickTimer!==null)io.clearTimeout(clickTimer);view.linked=false;};
 app.disposeTransport=dispose;
 io.window.addEventListener('pagehide',dispose);
 io.window.addEventListener('online',poll);
 io.document.addEventListener('visibilitychange',poll);
 controls();
 // The figure is already readable; ask the GAS authority to confirm the
 // distributor answer, and open writes only when it agrees.
 if(verified.confirmed===false)void (async()=>{
  try{
   await confirmAuthority(safeEnv,session,verified,life.signal);
   if(!active())return;
   writeBlock=null;controls();
  }catch(e){if(!active())return;writeBlock='通信方式を確認できません：閲覧のみ';status(writeBlock);controls();}
 })();
 void app.enqueue(async()=>{await refresh(null,true);if(active()){app.connectSse();timer=io.setInterval(poll,4000);}});
 return dispose;
}
