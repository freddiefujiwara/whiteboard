import {createUnifiedStageClient} from './unified-stage-client.mjs';
import {createBoardRenderer} from './board-renderer.mjs';
import {validatePost} from './post-transport.mjs';

const textStatus={local:'端末保存済・配信待ち',pending:'GAS受理・本反映待ち',conflict:'競合・下書き保留',committed:'配信済・確認中'};
const example={schema:1,demo:true,objects:[{id:'title',type:'text',x:80,y:80,w:1040,h:48,color:'#214267',text:'ステージング接続テスト'}]};
const parseBoard=b=>validatePost(JSON.stringify(b));
const validId=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
export function stageOptions(config,location){
 if(location.pathname!=='/unified-stage/'||config?.mode!=='staging-isolated')throw Error('ステージング専用設定が必要です');
 const synthetic=config.synthetic===true;
 if(synthetic&&location.hostname!=='127.0.0.1')throw Error('合成テストはlocalhost専用です');
 if(!synthetic&&location.protocol!=='https:')throw Error('HTTPSが必要です');
 const distributionUrl=new URL(config.distributionUrl,location.href),gasUrl=new URL(config.gasUrl,location.href);
 if(synthetic&&(distributionUrl.origin!==location.origin||gasUrl.origin!==location.origin))throw Error('合成テストは同一origin専用です');
 const gasTimeoutMs=Object.hasOwn(config,'gasTimeoutMs')?config.gasTimeoutMs:90000;
 if(!Number.isSafeInteger(gasTimeoutMs)||gasTimeoutMs<5000||gasTimeoutMs>90000)throw Error('GAS待ち時間は5000〜90000msで指定してください');
 return {mode:config.mode,generation:config.generation,distributionUrl:distributionUrl.href,gasUrl:gasUrl.href,gasTimeoutMs,synthetic};
}
// Separate stage controller. The renderer and canonical board validator are
// the production implementations; no legacy history writes are reachable.
export function createUnifiedStageScreen(env,{makeClient=createUnifiedStageClient,makeRenderer=createBoardRenderer}={}){
 const {document:d,window:w,location,history,localStorage,sessionStorage,EventSource,ResizeObserver}=env;
 const el=id=>d.getElementById(id);
 const ui={root:el('stage'),layer:el('text-layer'),status:el('status'),draft:el('draft-status'),connect:el('connect'),token:el('token'),connectForm:el('connect-form'),
  prev:el('history-prev'),next:el('history-next'),sharedPrev:el('shared-prev'),sharedNext:el('shared-next'),post:el('new-post'),edit:el('edit-json'),remove:el('delete-board'),retry:el('retry'),disconnect:el('disconnect'),
  panel:el('json-panel'),json:el('json'),save:el('save-json'),cancel:el('cancel-json'),heading:el('json-heading')};
 let config=null,client=null,renderer=null,source=null,lastCursor=null,current=null,pinned=null,latest=null,records=[],pending=null,editing=null,jsonMode=null,busy=false,closed=false,timer=null,clickTimer=null;
 let queue=Promise.resolve(),refreshCancel=null,pollQueued=false;
 const cancelRefresh=()=>refreshCancel?.abort();
 const enqueue=fn=>{const p=queue.then(fn);queue=p.catch(()=>{});return p;};
 const status=s=>{ui.status.textContent=s;};
 const report=e=>{status('未確認：'+e.message);};
 function controls(){
  const disabled=!client||busy||Boolean(editing)||Boolean(jsonMode),index=records.findIndex(r=>r.id===current?.id);
  ui.prev.disabled=disabled||index<=0;ui.next.disabled=disabled||index<0||index>=records.length-1;
  ui.sharedPrev.disabled=ui.prev.disabled;ui.sharedNext.disabled=ui.next.disabled;
  ui.post.disabled=disabled||Boolean(pending);ui.edit.disabled=ui.post.disabled||!current;ui.remove.disabled=ui.edit.disabled;
  ui.retry.disabled=!client||busy||!pending||Boolean(editing)||Boolean(jsonMode);
  ui.disconnect.disabled=!client||busy||Boolean(editing);
  ui.draft.textContent=pending?(textStatus[pending.status]??'下書き保留')+(pending.reason?'：'+pending.reason:''):'';
  ui.save.disabled=busy;ui.cancel.disabled=busy;
 }
 function address(id){
  const u=new URL(location.href);
  if(id)u.searchParams.set('id',id);else u.searchParams.delete('id');
  if(u.href!==location.href)history.replaceState(null,'',u.pathname+u.search);
 }
 async function draw(entry){
  const board=parseBoard(entry?.board??{schema:1,demo:true,objects:[]});
  const scene=renderer.prepare(board);renderer.paint(board,scene.dimensions,await scene.objects);
  current=entry?{...entry,board}:null;address(current?.id);controls();
 }
 async function apply(state,{initial=false,signal}={}){
  signal?.throwIfAborted();
  const head=state.head;pending=state.pending;
  if(!head){controls();return;}
  records=head.records;latest=head.latestId;
  if(!initial&&state.displayCursor!==null&&lastCursor!==null&&state.displayCursor!==lastCursor)pinned=state.selectedId===latest?null:state.selectedId;
  lastCursor=state.displayCursor;
  if(pinned&&!records.some(r=>r.id===pinned))pinned=null;
  const chosen=pinned??latest,meta=records.find(r=>r.id===chosen);
  if(pending?.status==='committed'&&head.seq>=pending.receipt.seq&&(head.seq!==pending.receipt.seq||head.digest===pending.committedDigest)){
   await client.acknowledge(pending.op.opId);pending=client.status().pending;
  }
  if(!meta)await draw(null);
  else if(current?.id!==chosen||current.contentId!==meta.contentId){
   const entry=chosen===latest?{...meta,board:head.board}:await client.history(chosen,signal);
   signal?.throwIfAborted();
   if(entry.id!==meta.id||entry.contentId!==meta.contentId||entry.version!==meta.version)throw Error('履歴が更新されました。再読み込みしてください');
   await draw(entry);
  }else {current={...meta,board:current.board};address(chosen);}
  status(head.source==='gas'?'GAS保存済みの履歴を表示中':'配信接続中');
  controls();
 }
 async function refresh(event,initial=false){
  if(!client||closed||editing||jsonMode)return;
  const cancel=new AbortController();refreshCancel=cancel;
  try{const state=event?await client.onEvent(event,cancel.signal):await client.read(cancel.signal);
   if(!cancel.signal.aborted&&!editing&&!jsonMode)await apply(state,{initial,signal:cancel.signal});}
  catch(e){if(!cancel.signal.aborted){pending=client.status().pending;report(e);controls();}}
  finally{if(refreshCancel===cancel)refreshCancel=null;}
 }
 async function write(type,board,base){
  if(!client||pending||busy)throw Error('下書きを先に同期してください');
  const payload=type==='publish'?{board,evictId:records.length===20?records[0].id:null}:{id:base.id,expectedVersion:base.version,...(type==='edit'?{board}:{})};
  const op=client.prepare(type,payload);busy=true;controls();
  // Repaint only confirmed records. A submitted fallback is a separate
  // durable pending operation, never an optimistic authoritative figure.
  try{pending=await client.submit(op);if(type==='publish'&&pending.status==='committed')pinned=null;}
  finally{busy=false;pending=client.status().pending;controls();}
  await refresh();
 }
 async function retry(){
  if(!client||busy||!pending)return;
  busy=true;controls();
  try{pending=await client.retry();if(pending?.status==='committed'&&pending.op.type==='publish')pinned=null;}
  finally{busy=false;pending=client.status().pending;controls();}
  await refresh();
 }
 function listen(){
  source=new EventSource(client.eventsUrl());
  source.onmessage=e=>{void enqueue(async()=>{try{await refresh(JSON.parse(e.data));}catch(error){report(error);}});};
  source.onerror=()=>{status('配信再接続中');};
  timer=env.setInterval(()=>{if(pollQueued||closed||editing||jsonMode||busy)return;pollQueued=true;void enqueue(async()=>{if(closed||editing||jsonMode||busy)return;pending=client.status().pending;if(pending&&pending.status!=='conflict'&&pending.status!=='committed')await retry();else await refresh();}).catch(report).finally(()=>pollQueued=false);},4000);
 }
 async function connect(token){
  if(client||closed)return;
  try{
   if(!config)throw Error('ステージング専用設定が必要です');
   if(!w.navigator?.locks)throw Error('Web Locks非対応：編集を開始できません');
   client=makeClient({...config,token,storage:localStorage,storageKey:'stage-screen',onPending:d=>{pending=d;controls();},locks:w.navigator.locks,crypto:w.crypto,fetch:env.fetch});
   // Authenticate before persisting the viewer session or opening events.
   const state=await client.read();
   if(!renderer){renderer=makeRenderer(env,ui.root,ui.layer);new ResizeObserver(renderer.fit).observe(ui.root);renderer.fit();}
   pinned=new URL(location.href).searchParams.get('id');if(!validId(pinned)||pinned===state.head?.latestId)pinned=null;
   await apply(state,{initial:true});
   sessionStorage.setItem('wb-unified-stage-token:'+config.generation,token);
   ui.connect.hidden=true;ui.token.value='';listen();
  }catch(e){client=null;report(e);controls();}
 }
 async function navigate(delta,shared){
  if(!client||editing||jsonMode||busy)return;
  const next=records[records.findIndex(r=>r.id===current?.id)+delta];if(!next)return;
  if(shared){await apply(await client.show(next.id));}
  else {pinned=next.id===latest?null:next.id;await apply(client.status(),{initial:true});}
 }
 function openJson(type){
  if(!client||pending||busy||editing||jsonMode||(type==='edit'&&!current))return;
  cancelRefresh();jsonMode={type,base:current};ui.panel.hidden=false;ui.heading.textContent=type==='edit'?'同じ図を編集':'新しい図を投稿';
  ui.json.value=JSON.stringify(type==='edit'?current.board:example,null,2);ui.json.focus();controls();
 }
 function closeJson(){jsonMode=null;ui.panel.hidden=true;controls();}
 async function saveJson(){
  if(!jsonMode||busy)return;
  const {type,base}=jsonMode;
  const board=validatePost(ui.json.value);
  if(type==='publish'&&records.length===20&&!w.confirm('履歴は20件です。最も古い図を削除して投稿しますか？'))return;
  const draft=ui.json.value;closeJson();
  try{await write(type,board,base);}catch(e){if(!client.status().pending){jsonMode={type,base};ui.panel.hidden=false;ui.json.value=draft;controls();}throw e;}
 }
 function finishText(cancel=false){
  if(!editing||editing.finishing)return;
  const draft=editing;draft.finishing=true;
  const {entry,object,target,input}=draft;
  const value=input.value;
  target.textContent=object.text;target.tabIndex=0;target.setAttribute('role','button');target.setAttribute('aria-label','文字を編集：'+object.text);renderer.setTextEditing(null);controls();
  if(cancel||value===object.text){editing=null;controls();return;}
  void enqueue(async()=>{
   editing=null;
   const board=parseBoard({...entry.board,objects:entry.board.objects.map(o=>o.id===object.id?{...o,text:value}:o)});
   await write('edit',board,entry);
  }).catch(e=>{report(e);if(!client.status().pending){jsonMode={type:'edit',base:entry};ui.panel.hidden=false;ui.heading.textContent='未保存：元の版を保持';ui.json.value=JSON.stringify({...entry.board,objects:entry.board.objects.map(o=>o.id===object.id?{...o,text:value}:o)},null,2);controls();}});
 }
 function textEditor(event){
  if(!client||busy||pending||editing||jsonMode||!current)return;
  const selection=w.getSelection();if(selection&&!selection.isCollapsed)return;
  const target=event.target,object=current.board.objects.find(o=>o.type==='text'&&target.id==='wb-text-'+o.id);if(!object)return;
  const input=d.createElement('textarea');input.className='wb-inline-input';input.value=object.text;input.maxLength=200;input.style.color=object.color;input.setAttribute('aria-label','文字を編集');
  const caret=selection?.focusNode&&selection.focusNode===target.firstChild?selection.focusOffset:object.text.length;
  cancelRefresh();editing={entry:current,object,target,input};
  const resize=()=>{const font=Number.parseFloat(target.style.fontSize)||object.h,scale=Math.min(1,font/16);input.style.fontSize=Math.max(16,font)+'px';input.style.width=100/scale+'%';input.style.transform='translateY('+(-font*.09375)+'px) scale('+scale+')';input.style.height='auto';input.style.height=input.scrollHeight+'px';};
  let composing=false,blurred=false;
  input.addEventListener('input',resize);
  input.addEventListener('compositionstart',()=>composing=true);
  input.addEventListener('compositionend',()=>{composing=false;if(blurred)finishText();});
  input.addEventListener('blur',()=>{if(composing){blurred=true;env.setTimeout(()=>{if(editing?.input===input&&blurred)finishText();},100);}else finishText();});
  input.addEventListener('keydown',e=>{if(composing||e.isComposing||e.keyCode===229)return;if(e.key==='Escape'){e.preventDefault();finishText(true);}else if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();input.blur();}});
  target.tabIndex=-1;target.removeAttribute('role');target.replaceChildren(input);renderer.setTextEditing(object.id,resize);input.focus({preventScroll:true});input.setSelectionRange(caret,caret);controls();
 }
 const run=fn=>()=>{cancelRefresh();void enqueue(fn).catch(report);};
 ui.connectForm.addEventListener('submit',e=>{e.preventDefault();const token=ui.token.value;void enqueue(()=>connect(token));});
 ui.prev.addEventListener('click',run(()=>navigate(-1,false)));ui.next.addEventListener('click',run(()=>navigate(1,false)));
 ui.sharedPrev.addEventListener('click',run(()=>navigate(-1,true)));ui.sharedNext.addEventListener('click',run(()=>navigate(1,true)));
 ui.post.addEventListener('click',()=>openJson('publish'));ui.edit.addEventListener('click',()=>openJson('edit'));
 ui.save.addEventListener('click',run(saveJson));ui.cancel.addEventListener('click',()=>{closeJson();void enqueue(()=>refresh());});
 ui.remove.addEventListener('click',()=>{cancelRefresh();const base=current;void enqueue(async()=>{if(!base||current?.id!==base.id||current.version!==base.version)throw Error('図が更新されました。削除を再確認してください');if(w.confirm('この図を削除しますか？'))await write('delete',null,base);}).catch(report);});
 ui.retry.addEventListener('click',run(retry));
 ui.layer.addEventListener('click',event=>{
  if(clickTimer!==null){env.clearTimeout(clickTimer);clickTimer=null;}
  if(event.detail>1)return;
  if(event.pointerType==='mouse'){
   const entry=current;clickTimer=env.setTimeout(()=>{clickTimer=null;if(current===entry)textEditor(event);},250);
  }else textEditor(event);
 });
 ui.layer.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.id?.startsWith('wb-text-')){e.preventDefault();textEditor(e);}});
 ui.disconnect.addEventListener('click',()=>{sessionStorage.removeItem('wb-unified-stage-token:'+config.generation);w.location.reload();});
 function close(){closed=true;cancelRefresh();source?.close();if(timer!==null)env.clearInterval(timer);if(clickTimer!==null)env.clearTimeout(clickTimer);}
 w.addEventListener('pagehide',close);controls();
 try{config=stageOptions(env.config,location);const saved=sessionStorage.getItem('wb-unified-stage-token:'+config.generation);if(saved)void enqueue(()=>connect(saved));else status('ステージング閲覧キーを入力してください');}
 catch(e){report(e);}
 return {connect,refresh,close,getState:()=>({current,latest,pinned,pending})};
}
