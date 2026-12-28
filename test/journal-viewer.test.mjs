import test from 'node:test';import assert from 'node:assert/strict';
import {installJournalViewer} from '../journal-viewer.mjs';
import {historyId} from '../history-sync.mjs';
const tick=()=>new Promise(r=>setTimeout(r,1));
async function waitFor(fn){for(let i=0;i<1000;i++){if(fn())return;await tick();}assert.ok(fn());}
const board=text=>({schema:1,demo:true,objects:[{id:'t',type:'text',x:10,y:10,w:200,h:20,color:'#123456',text},{id:'r',type:'rect',x:0,y:0,w:30,h:30,color:'#ffffff'}]});
const first='1'.repeat(64),second='2'.repeat(64),gen='a'.repeat(64);
function el(id=''){return {id,hidden:true,disabled:false,style:{},attrs:{},listeners:{},children:[],value:'',scrollHeight:40,
 addEventListener(k,f){this.listeners[k]=f;},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];},replaceChildren(...c){this.children=c;},append(...c){this.children.push(...c);},appendChild(c){c.parentNode=this;this.children.push(c);},focus(){},select(){},setSelectionRange(a,b){this.selection=[a,b];},remove(){this.removed=true;},blur(){this.listeners.blur?.();}};}
async function setup({route=null,canWrite=true,legacyDrafts=false,legacyEntries=[],emptyStart=false,windowNavigator=false,initialHistoryGate=null,authorityConfirm=false}={}){
 const b1=board('old'),b2=board('latest');let rows=[{id:first,version:1,order:1,board:b1,contentId:await historyId(b1)},{id:second,version:1,order:2,board:b2,contentId:await historyId(b2)}];
 if(emptyStart)rows=[];
 let seq=2,cursor=0,selected=second,pending=null,confirm=true,selection=null,failRead=false,submitMode='committed',sourceKind='distribution',badHistory=false,readGate=null,submitGate=null,historyGate=initialHistoryGate,afterPaint=null,missingHead=false;
 const requests=[],paints=[],addresses=[],timers=[],intervals=[],store=new Map(),statusState=()=>({head:missingHead?null:{seq,digest:seq.toString(16).padStart(64,'0'),records:rows.map(({board,...meta})=>meta),latestId:rows.at(-1)?.id??null,board:rows.at(-1)?.board??null,source:sourceKind},selectedId:selected,displayCursor:cursor,pending});
 const ui=Object.fromEntries('root status textLayer deleteButton editLink pptxSave prev next textSync textStatus textDiscard textRestore journalRetry heldInput heldOutput sharedPicker sharedPanel sharedList sharedClose localFooter'.split(' ').map(k=>[k,el(k)]));
 const window=Object.assign(el(),{getSelection:()=>selection,confirm:()=>confirm,navigator:{onLine:true,...(canWrite?{locks:{request(){}}}:{})}});
 const document=Object.assign(el(),{hidden:false,createElement:()=>el(),activeElement:null});
 let queue=Promise.resolve(),es,refreshLayout;
 const view={entries:[],index:-1,sharedChoices:[],realtime:{endpoint:'https://example.invalid/live'}};
 const storage={get length(){return store.size;},key:i=>[...store.keys()][i],getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 const app={env:{crypto:globalThis.crypto,navigator:windowNavigator?undefined:window.navigator,localStorage:storage},io:{window,document,EventSource:class {constructor(){es=this;}close(){this.closed=true;}},setTimeout:(f,ms)=>{timers.push({f,ms});return timers.length;},clearTimeout(){},setInterval:f=>{intervals.push(f);return intervals.length;},clearInterval(){}},ui,view,address:{route:{id:route},page:s=>({href:'https://example.invalid/whiteboard/'+s}),showBoard:(id,push)=>addresses.push({id,push})},renderer:{prepare:b=>({dimensions:{},objects:Promise.resolve(b.objects)}),paint:b=>{paints.push(b);afterPaint?.();},setTextEditing(id,resize){resize?.();},setNavigationLayout(fn){refreshLayout=fn;fn({width:1200,height:675,left:0,boardWidth:1200,boardHeight:675});}},enqueue:fn=>{const p=queue.then(fn);queue=p.catch(()=>{});return p;}};
 app.io.location={pathname:'/whiteboard/',search:'',href:'https://example.invalid/whiteboard/'};
 let notify;
 const client={status:statusState,read:async()=>{requests.push('read');if(readGate)await readGate.promise;if(failRead)throw Error('offline');return statusState();},history:async id=>{requests.push(['history',id]);if(historyGate)await historyGate.promise;const r=rows.find(r=>r.id===id);return badHistory?{...r,version:r.version+1}:r;},onEvent:async e=>{requests.push(['event',e]);if(e.id){selected=e.id;cursor=e.cursor;}return statusState();},show:async id=>{requests.push(['show',id]);selected=id;cursor++;return statusState();},prepare:(type,data)=>({type,...data,opId:'op'+seq}),submit:async op=>{
  requests.push(['submit',op]);pending={op,status:'local'};notify(pending);if(submitGate)await submitGate.promise;
  if(submitMode==='throw')throw Error('ambiguous');
  if(submitMode==='pending'||submitMode==='conflict'){pending={op,status:submitMode,reason:'held'};notify(pending);return pending;}
  if(op.type==='delete')rows=rows.filter(r=>r.id!==op.id);
  else rows=await Promise.all(rows.map(async r=>r.id===op.id?{...r,version:r.version+1,board:op.board,contentId:await historyId(op.board)}:r));
  seq++;pending={op,status:'committed',receipt:{seq},committedDigest:seq.toString(16).padStart(64,'0')};notify(pending);return pending;
 },retry:async()=>{requests.push('retry');return pending;},acknowledge:async id=>{requests.push(['ack',id]);pending=null;notify(null);},eventsUrl:()=>'/events'};
 let authority=null;
 const verified={authority:'https://example.invalid',scope:'c',generation:gen,...(authorityConfirm?{confirmed:false}:{})};
 const confirmAuthority=authorityConfirm?()=>new Promise((resolve,reject)=>{authority={resolve,reject};}):undefined;
 const dispose=installJournalViewer(app,view.realtime,verified,{makeClient:(env,session,verified,cb)=>{notify=cb;return client;},legacyDrafts,legacyEntries,...(confirmAuthority?{confirmAuthority}:{})});
 await waitFor(()=>Boolean(es));
 function tap(id='t',pointerType='touch'){const target=el('wb-text-'+id);target.firstChild={};ui.textLayer.listeners.click({target,pointerType});return target;}
 const flush=async()=>{await tick();await queue;await tick();};
 const resolveAuthority=async()=>{authority.resolve({confirmed:true});await tick();};
 const rejectAuthority=async()=>{authority.reject(Error('通信方式を確認できません'));await tick();};
 return {app,ui,view,window,document,requests,paints,addresses,timers,intervals,store,es,dispose,tap,flush,resolveAuthority,rejectAuthority,setSelection:v=>selection=v,setConfirm:v=>confirm=v,setFail:v=>failRead=v,setMissingHead:v=>missingHead=v,setAfterPaint:v=>afterPaint=v,setReadGate:v=>readGate=v,setHistoryGate:v=>historyGate=v,setSubmitGate:v=>submitGate=v,setSubmit:v=>submitMode=v,setSource:v=>{sourceKind=v;},setBadHistory:v=>{badHistory=v;},corrupt:(id)=>{rows=rows.map(r=>r.id===id?{...r,contentId:'f'.repeat(64),version:r.version+1}:r);seq++;},setPending:v=>{pending=v;notify(v);},layout:refreshLayout,external:async(text)=>{const b=board(text);rows=await Promise.all(rows.map(async r=>r.id===second?{...r,version:r.version+1,board:b,contentId:await historyId(b)}:r));seq++;}};
}
test('journal controller verified history, local/remote cursors, individual missing link, delete selection and empty tail',async()=>{
 const f=await setup();
 assert.equal(f.view.currentId,second);await waitFor(()=>f.view.sharedChoices.length===2);
 assert.ok(f.requests.some(r=>Array.isArray(r)&&r[0]==='history'));await f.app.navigateHistory(1);assert.equal(f.view.currentId,first);assert.equal(f.addresses.at(-1).push,true);
 await f.app.navigateHistory(-1);assert.equal(f.view.currentId,second);await f.app.navigateHistory(-1);assert.equal(f.view.currentId,second);
 await f.app.navigateSharedHistory(first);assert.equal(f.view.currentId,first);
 f.es.onmessage({data:JSON.stringify({id:second,cursor:2})});await f.flush();assert.equal(f.view.currentId,second);
 f.es.onmessage({data:'broken'});f.es.onerror();assert.match(f.ui.status.textContent,/再接続中/);
 f.setConfirm(false);await f.ui.deleteButton.listeners.click();assert.equal(f.view.currentId,second);
 f.setConfirm(true);await f.ui.deleteButton.listeners.click();assert.equal(f.view.currentId,first);await f.ui.deleteButton.listeners.click();assert.equal(f.view.currentId,null);
 assert.equal(f.requests.filter(x=>Array.isArray(x)&&x[0]==='submit').length,2);assert.equal(f.requests.filter(x=>Array.isArray(x)&&x[0]==='ack').length,2);
 f.dispose();f.dispose();assert.equal(f.es.closed,true);await f.app.navigateHistory(1);
 const missing=await setup({route:'f'.repeat(64)});assert.equal(missing.view.currentId,null);assert.match(missing.ui.status.textContent,/取得できません/);missing.dispose();
});
test('journal inline text keeps selection and IME, persists unsent then exact operation, conflicts never overwrite',async()=>{
 const f=await setup();
 f.setSelection({isCollapsed:false});assert.equal(f.tap().children.length,0);
 f.setSelection({isCollapsed:true});assert.equal(f.tap('other').children.length,0);
 let target=f.tap(),input=target.children[0];assert.equal(input.value,'latest');
 input.listeners.input();input.value='abandoned';input.listeners.input();assert.equal(f.store.size,1);
 input.listeners.keydown({key:'Escape',preventDefault(){}});await f.flush();assert.equal(f.store.size,0);assert.equal(f.view.currentBoard.objects[0].text,'latest');
 input=f.tap().children[0];input.listeners.blur();await f.flush();
 input=f.tap('t','mouse');assert.equal(input.children.length,0);f.timers.at(-1).f();input=input.children[0];
 input.value='日本語';input.listeners.compositionstart();input.listeners.input();input.listeners.keydown({key:'Enter',ctrlKey:true,preventDefault(){assert.fail('IME key must not submit');}});
 input.listeners.blur();input.listeners.compositionend();await f.flush();assert.equal(f.view.currentBoard.objects[0].text,'日本語');assert.equal(f.store.size,0);
 f.setSubmit('pending');input=f.tap().children[0];input.value='未同期';input.listeners.keydown({key:'Enter',ctrlKey:true,preventDefault(){}});await f.flush();
 assert.equal(f.view.currentBoard.objects[0].text,'日本語');assert.match(f.ui.textStatus.textContent,/GAS受理/);assert.equal(f.ui.deleteButton.disabled,true);
 await f.ui.journalRetry.listeners.click();assert.ok(f.requests.includes('retry'));
 f.setPending({op:{opId:'different'},status:'conflict',reason:'競合'});await f.ui.journalRetry.listeners.click();assert.match(f.ui.textStatus.textContent,/競合/);assert.equal(f.tap().children.length,0);
 f.dispose();
});
test('journal viewer offline, old-mode drafts or unsupported locks prevent new writes; refresh recovery preserves display',async()=>{
 for(const cfg of [{legacyDrafts:true},{canWrite:false}]){
  const f=await setup(cfg);assert.equal(f.ui.deleteButton.disabled,true);assert.match(f.ui.textStatus.textContent,/閲覧のみ/);await f.ui.deleteButton.listeners.click();assert.equal(f.tap().children.length,0);f.dispose();
 }
 const f=await setup();f.setFail(true);await f.app.poll();assert.match(f.ui.status.textContent,/offline/);assert.equal(f.ui.deleteButton.disabled,true);
 f.setFail(false);await f.external('remote edit');await f.app.poll();assert.equal(f.view.currentBoard.objects[0].text,'remote edit');
 f.layout({width:1200,height:600,left:100,boardWidth:1200,boardHeight:675});f.window.navigator.onLine=false;assert.equal(f.tap().children.length,0);
 f.window.navigator.onLine=true;f.document.hidden=true;f.intervals[0]();f.document.hidden=false;f.intervals[0]();await f.flush();
 f.es.onmessage({data:JSON.stringify({id:first,cursor:1})});await f.flush();assert.equal(f.view.currentId,first);
 f.dispose();
});


test('pending operation recovers after failed read instead of permanently skipping both refresh and retry',async()=>{
 const f=await setup();f.setPending({op:{opId:'same-op'},status:'local'});
 f.setFail(true);await f.app.poll();assert.match(f.ui.status.textContent,/offline/);
 f.setFail(false);const before=f.requests.filter(r=>r==='read').length;f.intervals[0]();await f.flush();
 assert.equal(f.requests.filter(r=>r==='read').length,before+1);assert.equal(f.ui.status.textContent,'接続中');
 f.intervals[0]();await f.flush();assert.ok(f.requests.includes('retry'));f.dispose();
});

test('journal picker does not send when offline; missing local URLs and stale committed receipt stay safely held',async()=>{
 const f=await setup();
 f.window.navigator.onLine=false;await assert.rejects(f.app.sharedShow(first));assert.ok(!f.requests.some(r=>Array.isArray(r)&&r[0]==='show'));
 f.window.navigator.onLine=true;
 f.app.io.location={pathname:'/whiteboard/'+'f'.repeat(64),search:'',href:'https://example.invalid/whiteboard/'+'f'.repeat(64)};
 await f.app.openSnapshot();assert.equal(f.view.currentId,null);assert.match(f.ui.status.textContent,/取得できません/);
 f.app.io.location={pathname:'/whiteboard/',search:'',href:'https://example.invalid/whiteboard/'};
 await f.app.openSnapshot();assert.equal(f.view.currentId,second);
 f.setPending({op:{opId:'old'},status:'committed',receipt:{seq:99},committedDigest:'f'.repeat(64)});
 await f.app.poll();assert.equal(f.ui.textSync.hidden,false);assert.ok(!f.requests.some(r=>Array.isArray(r)&&r[0]==='ack'));
 f.setPending({op:{opId:'local'},status:'local'});f.intervals[0]();await f.flush();assert.ok(f.requests.includes('retry'));
 f.dispose();await assert.rejects(f.app.sharedShow(first));f.app.connectSse();
});

test('ambiguous inline submit leaves exact pending record and unsent storage failure leaves editor open',async()=>{
 const f=await setup();let input=f.tap().children[0];input.value='retry text';
 const save=f.app.env.localStorage.setItem;f.app.env.localStorage.setItem=()=>{throw Error('quota');};
 input.listeners.input();assert.match(f.ui.status.textContent,/保存できません/);
 input.blur();await f.flush();assert.match(f.ui.status.textContent,/下書き保留/);assert.equal(f.requests.filter(r=>Array.isArray(r)&&r[0]==='submit').length,0);
 f.app.env.localStorage.setItem=save;
 f.setSubmit('throw');input.blur();await f.flush();assert.match(f.ui.status.textContent,/ambiguous/);assert.equal(f.view.currentBoard.objects[0].text,'latest');assert.equal(f.requests.filter(r=>Array.isArray(r)&&r[0]==='submit').length,1);
 assert.match(f.ui.textStatus.textContent,/端末保存済/);f.dispose();
});

test('journal inline editor delays mouse selection, handles IME fallback once, and leaves no queued write after teardown',async()=>{
 const f=await setup();
 const firstTarget=f.tap('t','mouse');assert.equal(firstTarget.children.length,0);
 const secondTarget=f.tap('t','mouse');assert.equal(secondTarget.children.length,0);
 f.timers.at(-1).f();const input=secondTarget.children[0];assert.ok(input);
 input.value='fallback IME';input.listeners.compositionstart();input.listeners.blur();
 const timer=f.timers.at(-1);assert.equal(timer.ms,100);timer.f();await f.flush();
 input.listeners.compositionend();await f.flush();assert.equal(f.view.currentBoard.objects[0].text,'fallback IME');assert.equal(f.requests.filter(r=>Array.isArray(r)&&r[0]==='submit').length,1);
 f.tap('t','mouse');const late=f.timers.at(-1);f.dispose();late.f();assert.equal(f.es.closed,true);assert.equal(f.requests.filter(r=>Array.isArray(r)&&r[0]==='submit').length,1);
});

test('journal viewer handles empty startup, confirmed GAS status, real gutters, and tampered board/history safely',async()=>{
 const empty=await setup({emptyStart:true,windowNavigator:true});assert.equal(empty.view.currentId,null);empty.dispose();
 const f=await setup({windowNavigator:true});await f.app.refreshArrows();await f.app.syncArchive();
 f.setSource('gas');await f.app.poll();assert.match(f.ui.status.textContent,/GAS保存済/);assert.equal(f.view.fallbackPreview,'confirmed-gas');
 f.layout({width:1800,height:675,left:300,boardWidth:1200,boardHeight:675});assert.equal(f.ui.prev.parentNode,f.ui.root);assert.equal(f.ui.prev.style.width,'300px');
 f.setSource('distribution');f.corrupt(second);await f.app.poll();assert.match(f.ui.status.textContent,/内容を確認できません/);assert.equal(f.view.currentBoard.objects[0].text,'latest');f.dispose();
 const bad=await setup();bad.corrupt(first);bad.setBadHistory(true);await bad.app.poll();
 await bad.app.navigateHistory(1);assert.match(bad.ui.status.textContent,/履歴が更新/);assert.equal(bad.view.currentId,second);
 bad.dispose();
});
test('journal inline edit holds old state after network loss or background head change, supports keyboard caret and Mac shortcut',async()=>{
 const f=await setup();const target=el('wb-text-t');target.firstChild={};
 f.setSelection({isCollapsed:true,focusNode:target.firstChild,focusOffset:2});
 f.ui.textLayer.listeners.click({target,detail:2});assert.equal(target.children.length,0);
 f.ui.textLayer.listeners.keydown({key:'Enter',target,preventDefault(){}});let input=target.children[0];assert.deepEqual(input.selection,[2,2]);
 input.value='offline input';input.listeners.input();f.window.navigator.onLine=false;input.blur();await f.flush();
 assert.match(f.ui.status.textContent,/現在は保存できません/);assert.equal(f.requests.filter(r=>Array.isArray(r)&&r[0]==='submit').length,0);assert.equal(f.store.size,1);
 f.window.navigator.onLine=true;await f.app.poll();f.es.onmessage({data:JSON.stringify({id:first,cursor:3})});
 await f.external('other editor');input.blur();await f.flush();assert.match(f.ui.status.textContent,/図の状態が更新/);
 input.listeners.keydown({key:'Escape',preventDefault(){}});await f.flush();
 await f.app.poll();f.setSelection(null);input=f.tap().children[0];input.value='Mac text';
 input.listeners.keydown({key:'Enter',metaKey:true,preventDefault(){}});await f.flush();assert.equal(f.view.currentBoard.objects[0].text,'Mac text');assert.equal(f.view.currentBoard.objects[1].id,'r');
 f.dispose();
});
test('journal deletion rechecks availability after confirmation and pending inline input survives failed local cleanup',async()=>{
 const f=await setup();f.window.confirm=()=>{f.window.navigator.onLine=false;return true;};
 await f.ui.deleteButton.listeners.click();assert.match(f.ui.status.textContent,/同期を確認/);assert.equal(f.view.currentId,second);
 f.window.navigator.onLine=true;const input=f.tap().children[0];input.value='held text';input.listeners.input();
 f.app.env.localStorage.removeItem=()=>{throw Error('disk');};
 input.listeners.keydown({key:'Escape',preventDefault(){}});await f.flush();assert.equal(f.store.size,1);assert.equal(f.view.currentBoard.objects[0].text,'latest');
 f.intervals[0]();f.dispose();await f.flush();
});

function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};}
test('journal read canceled by local navigation and duplicate refresh does not replace the selected view',async()=>{
 const f=await setup();const gate=deferred();f.setReadGate(gate);const before=f.requests.filter(r=>r==='read').length;
 const refreshing=f.app.poll();await waitFor(()=>f.requests.filter(r=>r==='read').length===before+1);await f.app.poll();
 const local=f.app.navigateHistory(1);await local;assert.equal(f.view.currentId,first);
 gate.resolve();await refreshing;assert.equal(f.view.currentId,first);f.dispose();f.app.refreshLocalLayout();
});
test('journal viewer stops pending completion after pagehide, preserving durable state and preventing further requests',async()=>{
 const f=await setup();const gate=deferred();f.setSubmitGate(gate);
 const input=f.tap().children[0];input.value='before close';input.blur();
 await waitFor(()=>f.requests.some(r=>Array.isArray(r)&&r[0]==='submit'));
 f.dispose();gate.resolve();await f.flush();assert.equal(f.es.closed,true);assert.equal(f.requests.filter(r=>Array.isArray(r)&&r[0]==='ack').length,0);
});
test('open inline editor blocks local popstate and ignores stale blur/clicks; thumbnails do not repaint after teardown',async()=>{
 const f=await setup();const input=f.tap().children[0];input.value='typing';
 f.app.io.location={pathname:'/whiteboard/'+first,search:'',href:'https://example.invalid/whiteboard/'+first};
 await f.app.openSnapshot();assert.equal(f.view.currentId,second);
 input.listeners.keydown({key:'Escape',preventDefault(){}});input.blur();await f.flush();
 assert.equal(f.requests.filter(r=>Array.isArray(r)&&r[0]==='submit').length,0);
 const gate=deferred();f.setHistoryGate(gate);f.corrupt(first);await f.app.poll();
 await waitFor(()=>f.requests.filter(r=>Array.isArray(r)&&r[0]==='history'&&r[1]===first).length>=2);
 f.dispose();gate.resolve();await f.flush();assert.equal(f.view.currentId,second);
});

test('successful and ambiguous inline commits preserve held-input copy if cleanup fails; Space opens accessible editor',async()=>{
 for(const mode of ['committed','throw']){
  const f=await setup();f.setSubmit(mode);
  const target=el('wb-text-t');f.ui.textLayer.listeners.keydown({key:' ',target,preventDefault(){}});
  const input=target.children[0];assert.ok(input);input.value='held after cleanup';input.listeners.input();
  f.app.env.localStorage.removeItem=()=>{throw Error('cleanup');};input.blur();await f.flush();
  assert.equal(f.store.size,1);assert.equal(f.requests.filter(r=>Array.isArray(r)&&r[0]==='submit').length,1);
  if(mode==='committed')assert.equal(f.view.currentBoard.objects[0].text,'held after cleanup');else assert.equal(f.view.currentBoard.objects[0].text,'latest');
  f.dispose();
 }
});
test('session disposal at paint boundary never acknowledges a confirmed pending receipt',async()=>{
 const f=await setup();const next=3;
 f.setPending({op:{opId:'confirmed'},status:'committed',receipt:{seq:next},committedDigest:next.toString(16).padStart(64,'0')});
 await f.external('server confirmed');f.setAfterPaint(()=>f.dispose());await f.app.poll();
 assert.equal(f.es.closed,true);assert.ok(!f.requests.some(r=>Array.isArray(r)&&r[0]==='ack'));
});

test('malformed journal adapter state is read-only, unknown held status cannot retry, same page does not duplicate history',async()=>{
 const f=await setup();const before=f.addresses.length;
 await f.app.navigateHistory(0);assert.equal(f.addresses.length,before);
 f.setPending({op:{opId:'unknown'},status:'unknown'});
 assert.match(f.ui.textStatus.textContent,/下書き保留/);assert.equal(f.ui.journalRetry.disabled,true);assert.equal(f.ui.deleteButton.disabled,true);
 await f.ui.journalRetry.listeners.click();f.intervals[0]();await f.flush();assert.ok(!f.requests.includes('retry'));
 f.setPending(null);f.setMissingHead(true);await f.app.poll();
 assert.match(f.ui.status.textContent,/確認済み履歴を取得できません/);assert.equal(f.ui.deleteButton.disabled,true);assert.equal(f.view.currentId,second);
 f.dispose();
});

test('ordinary confirmed polling does not swallow a mouse edit click, but a changed scene invalidates it',async()=>{
 const f=await setup();const target=f.tap('t','mouse'),timer=f.timers.at(-1);
 await f.app.poll();timer.f();assert.equal(target.children.length,1);
 target.children[0].listeners.keydown({key:'Escape',preventDefault(){}});await f.flush();
 const stale=f.tap('t','mouse'),oldTimer=f.timers.at(-1);
 await f.external('new version');await f.app.poll();oldTimer.f();
 assert.equal(stale.children.length,0);assert.equal(f.view.currentBoard.objects[0].text,'new version');f.dispose();
});

// An old history thumbnail may resolve while a newer head is being painted.
// It must never publish the old snapshot's choices after the head has moved.
test('thumbnail completion during a newer head paint cannot publish stale choices',async()=>{
 const initialHistoryGate=deferred(),paintGate=deferred(),paintStarted=deferred();
 const f=await setup({initialHistoryGate});
 try {
  await waitFor(()=>f.requests.some(r=>Array.isArray(r)&&r[0]==='history'&&r[1]===first));
  assert.deepEqual(f.view.sharedChoices.map(r=>r.id),[second]);
  const basePrepare=f.app.renderer.prepare;
  f.app.renderer.prepare=b=>{const scene=basePrepare(b);paintStarted.resolve();return {...scene,objects:paintGate.promise.then(()=>scene.objects)};};
  // Intercept the real digest so we can wait for the old thumbnail's verification, without relying on a timer race.
  const verified=deferred(),subtle=f.app.env.crypto.subtle;
  const originalDigest=subtle.digest.bind(subtle);
  // The pending history read returns the existing verified old row after the new head begins repainting.
  await f.external('new head');
  const polling=f.app.poll();await paintStarted.promise;
  const before=f.view.sharedChoices.map(r=>r.id);
  f.app.env.crypto={subtle:{digest:async(...args)=>{const result=await originalDigest(...args);verified.resolve();return result;}}};
  initialHistoryGate.resolve();
  // Wait for observed hash completion and its queued continuation, not a time-dependent race.
  await verified.promise;await tick();
  assert.deepEqual(f.view.sharedChoices.map(r=>r.id),before);
  paintGate.resolve();await polling;
  await waitFor(()=>f.view.sharedChoices.length===2);
  assert.equal(f.view.sharedChoices[0].board.objects[0].text,'new head');
 }finally{initialHistoryGate.resolve();paintGate.resolve();f.dispose();}
});

test('old text draft copy is visible in unified viewer without any mutation or replay',async()=>{
 const draft={id:first,submitted:{contentId:'legacy accepted'},steps:[{board:board('held old draft')}],conflict:true};
 const f=await setup({legacyDrafts:true,legacyEntries:[draft]});
 assert.equal(f.ui.heldInput.hidden,false);f.ui.heldInput.listeners.click();
 assert.equal(f.ui.heldOutput.hidden,false);assert.deepEqual(JSON.parse(f.ui.heldOutput.value),[{kind:'legacy-text-recovery',draft}]);
 assert.equal(f.ui.deleteButton.disabled,true);assert.ok(!f.requests.some(x=>Array.isArray(x)&&x[0]==='submit'));
 f.dispose();assert.deepEqual(draft.steps[0].board,board('held old draft'));
});

test('a slow GAS confirmation never delays the first paint and keeps every write closed until it agrees',async()=>{
 const f=await setup({authorityConfirm:true});
 // The figure is on screen while the authority confirmation is still pending.
 assert.equal(f.view.currentId,second);assert.ok(f.paints.length>=1);
 assert.equal(f.ui.deleteButton.disabled,true);
 assert.equal(f.ui.textSync.hidden,false);
 assert.equal(f.ui.textStatus.textContent,'通信方式を確認中：閲覧のみ');
 // Deleting and text editing stay closed: no operation is prepared.
 await f.ui.deleteButton.listeners.click();
 assert.ok(!f.requests.some(r=>Array.isArray(r)&&r[0]==='submit'));
 f.setSelection({isCollapsed:true});f.tap();
 assert.equal(f.tap().children.length,0);
 await f.resolveAuthority();
 assert.equal(f.ui.deleteButton.disabled,false);
 assert.equal(f.ui.textSync.hidden,true);
 assert.equal(f.ui.textStatus.textContent,'');
});
test('three busy GAS answers leave the figure readable and stop only the writes',async()=>{
 const f=await setup({authorityConfirm:true});
 assert.equal(f.view.currentId,second);
 await f.rejectAuthority();
 assert.equal(f.view.currentId,second);
 assert.equal(f.ui.deleteButton.disabled,true);
 assert.equal(f.ui.textStatus.textContent,'通信方式を確認できません：閲覧のみ');
 assert.equal(f.ui.status.textContent,'通信方式を確認できません：閲覧のみ');
 await f.ui.deleteButton.listeners.click();
 assert.ok(!f.requests.some(r=>Array.isArray(r)&&r[0]==='submit'));
 // Reading keeps working: a further refresh still paints the live figure.
 await f.app.poll();await f.flush();
 assert.equal(f.view.currentId,second);
 f.dispose();
});

test('a confirmation that settles after the viewer is gone changes nothing',async()=>{
 const a=await setup({authorityConfirm:true});
 a.dispose();await a.resolveAuthority();
 assert.notEqual(a.ui.status.textContent,'通信方式を確認できません：閲覧のみ');
 const b=await setup({authorityConfirm:true});
 b.dispose();await b.rejectAuthority();
 assert.notEqual(b.ui.status.textContent,'通信方式を確認できません：閲覧のみ');
 assert.equal(b.ui.deleteButton.disabled,true);
});
