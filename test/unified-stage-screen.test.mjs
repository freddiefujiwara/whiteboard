import test from 'node:test';
import assert from 'node:assert/strict';
import {stageOptions,createUnifiedStageScreen} from '../unified-stage-screen.mjs';
const gen='a'.repeat(64),id=n=>n.toString(16).padStart(64,'0');
const board=text=>({schema:1,demo:true,objects:[{id:'title',type:'text',x:0,y:0,w:500,h:32,color:'#214267',text}]});
const row=(n,text='text'+n,version=1)=>({id:id(n),contentId:id(n+version*100),version,order:n,board:board(text)});
const sleep=()=>new Promise(r=>setTimeout(r,5));
async function until(fn){for(let i=0;i<200;i++){if(fn())return;await sleep();}assert.ok(fn());}
function element(id=''){
 return {id,style:{},children:[],listeners:{},value:'',textContent:'',scrollHeight:40,
 addEventListener(k,fn){this.listeners[k]=fn;},fire(k,e={}){return this.listeners[k]?.(e);},setAttribute(){},removeAttribute(){},replaceChildren(...c){this.children=c;this.firstChild=c[0];},focus(){},setSelectionRange(a,b){this.range=[a,b];},blur(){this.fire('blur');}};
}
function setup({records=[row(1),row(2)],config,location='http://127.0.0.1/unified-stage/',locks={},saved=null}={}){
 const elements=new Map(),el=id=>{if(!elements.has(id))elements.set(id,element(id));return elements.get(id);};
  el('json-panel').hidden=true;el('connect').hidden=false;
 const doc={getElementById:el,createElement:()=>element()};
 let notifyPending,releaseSubmit,holdRead=false,readStarted=false,readAborted=false;
 let url=new URL(location),selection=null,confirm=true,seq=0,latest=records.at(-1)?.id??null,pending=null,cursor=1,selected=latest,source='distribution',failure=null,submitMode='commit',historyFailure=null,historyOverride=null,emptyHead=false,afterRead=null;
 const loc={get href(){return url.href;},get pathname(){return url.pathname;},get origin(){return url.origin;},get protocol(){return url.protocol;},get hostname(){return url.hostname;},reload(){w.reloaded=true;}};
 const win=element(),w=Object.assign(win,{navigator:{locks},crypto:globalThis.crypto,getSelection:()=>selection,confirm:()=>confirm,location:loc});
 const memory=new Map();if(saved)memory.set('wb-unified-stage-token:'+gen,saved);
 const sessionStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
 const timers=[],intervals=[],requests=[],renders=[],sources=[],set=()=>{latest=records.at(-1)?.id??null;};
 const status=()=>({head:emptyHead?null:{records,latestId:latest,board:records.at(-1)?.board??null,seq,digest:id(500+seq),source},pending,displayCursor:cursor,selectedId:selected??latest});
 const applyOp=op=>{
  seq++;
  if(op.type==='delete')records=records.filter(r=>r.id!==op.id);
  else if(op.type==='edit')records=records.map(r=>r.id===op.id?{...r,board:op.board,version:r.version+1,contentId:id(800+seq)}:r);
  else records=[...records,row(20+seq,op.board.objects[0].text)];
  set();
  pending={op,status:'committed',receipt:{opId:'op',seq},committedDigest:id(500+seq)};
  return pending;
 };
 const client={
  status,read:async signal=>{if(holdRead){readStarted=true;await new Promise((_,reject)=>signal.addEventListener('abort',()=>{readAborted=true;holdRead=false;reject(Error('read canceled'));},{once:true}));}if(failure)throw Error(failure);afterRead?.();return status();},onEvent:async e=>{requests.push(['event',e]);return status();},
  history:async id=>{if(historyFailure)throw Error(historyFailure);return historyOverride??records.find(r=>r.id===id);},
  prepare(type,p){requests.push(['prepare',type,p]);if(submitMode==='prepare-error')throw Error('conflict');return {type,...p,opId:'op'};},
  async submit(op){requests.push(['submit',op]);if(submitMode==='throw')throw Error('quota');if(submitMode==='hold'){pending={op,status:'local'};notifyPending(pending);await new Promise(r=>releaseSubmit=r);}if(submitMode==='pending'||submitMode==='conflict')return pending={op,status:submitMode,reason:submitMode==='conflict'?'snapshot conflict':undefined};return applyOp(op);},
  async retry(){requests.push(['retry']);return applyOp(pending.op);},
  async acknowledge(opId){requests.push(['ack',opId]);pending=null;},
  async show(id){requests.push(['show',id]);selected=id;cursor++;return status();},eventsUrl:()=>'/events',
 };
 const renderer={fit(){},prepare:b=>({dimensions:{},objects:Promise.resolve(b.objects)}),paint:b=>renders.push(b),setTextEditing:(i,fn)=>fn?.()};
 const env={document:doc,window:w,location:loc,history:{replaceState(a,b,p){url=new URL(p,url);}},localStorage:{},sessionStorage,fetch(){},
 EventSource:class{constructor(){sources.push(this);}close(){this.closed=true;}},ResizeObserver:class{observe(){}},
 setTimeout(fn){timers.push(fn);return timers.length;},clearTimeout(i){timers[i-1]=()=>{};},
 setInterval(fn){intervals.push(fn);return intervals.length;},clearInterval(i){intervals[i-1]=()=>{};},
 config:config??{mode:'staging-isolated',generation:gen,synthetic:true,distributionUrl:'/delivery',gasUrl:'/gas'}};
 const app=createUnifiedStageScreen(env,{makeClient:opts=>{requests.push(['connect',opts.token]);notifyPending=opts.onPending;return client;},makeRenderer:()=>renderer});
 return {app,el,w,env,requests,renders,sources,timers,intervals,memory,connect:()=>app.connect('x'.repeat(40)),setSelection:v=>selection=v,setConfirm:v=>confirm=v,setSubmit:v=>submitMode=v,holdRead:()=>{holdRead=true;},get readStarted(){return readStarted;},get readAborted(){return readAborted;},releaseSubmit:()=>releaseSubmit(),setFailure:v=>failure=v,setHistoryFailure:v=>historyFailure=v,setHistoryOverride:v=>historyOverride=v,setPending:v=>pending=v,setEmptyHead:v=>emptyHead=v,
 setState:(rows,{selectedId=null,newCursor=false,from='distribution'}={})=>{records=rows;set();selected=selectedId;source=from;if(newCursor)cursor++;seq++;},
 target:()=>{const e=element('wb-text-title');e.style.fontSize='12px';e.firstChild={};return e;},get url(){return url;},get status(){return el('status').textContent;}};
}
test('configuration validates exclusive stage route, protocol, and same-origin synthetic proxy',()=>{
 const cfg={mode:'staging-isolated',generation:gen,distributionUrl:'/delivery',gasUrl:'/gas',synthetic:true};
 assert.equal(stageOptions(cfg,new URL('http://127.0.0.1/unified-stage/')).gasTimeoutMs,90000);
 assert.equal(stageOptions({...cfg,gasTimeoutMs:60000},new URL('http://127.0.0.1/unified-stage/')).gasTimeoutMs,60000);
 assert.throws(()=>stageOptions({...cfg,gasTimeoutMs:90001},new URL('http://127.0.0.1/unified-stage/')));
 assert.equal(stageOptions(cfg,new URL('http://127.0.0.1/unified-stage/')).distributionUrl,'http://127.0.0.1/delivery');
 assert.throws(()=>stageOptions(cfg,new URL('http://example.invalid/unified-stage/')));
 assert.throws(()=>stageOptions({...cfg,gasUrl:'https://example.invalid'},new URL('http://127.0.0.1/unified-stage/')));
 assert.throws(()=>stageOptions(cfg,new URL('http://127.0.0.1/')));
 assert.throws(()=>stageOptions({...cfg,synthetic:false},new URL('http://127.0.0.1/unified-stage/')));
 assert.equal(stageOptions({...cfg,synthetic:false},new URL('https://example.invalid/unified-stage/')).synthetic,false);
});
test('stage connection is explicit, auth failure visible, no-lock browser refuses, reload restores session',async()=>{
 const bad=setup({config:{mode:'legacy'}});assert.match(bad.status,/ステージング専用/);await bad.connect();
 const no=setup({locks:null});await no.connect();assert.match(no.status,/Web Locks/);assert.equal(no.requests.length,0);
 const f=setup();f.setFailure('forbidden');await f.connect();assert.match(f.status,/forbidden/);f.setFailure(null);
 f.el('token').value='provided';f.el('connect-form').fire('submit',{preventDefault(){}});await until(()=>f.el('connect').hidden);
 assert.equal(f.memory.get('wb-unified-stage-token:'+gen),'provided');assert.equal(f.url.searchParams.get('id'),id(2));
 f.el('disconnect').fire('click');assert.equal(f.w.reloaded,true);assert.equal(f.memory.size,0);
 f.w.fire('pagehide');assert.equal(f.sources[0].closed,true);
 const restore=setup({saved:'session',location:'http://127.0.0.1/unified-stage/?id='+id(1)});await until(()=>restore.el('connect').hidden);assert.equal(restore.app.getState().current.id,id(1));
});
test('local navigation does not issue shared command; incoming shared cursor overrides local selection; deleted selection goes tail',async()=>{
 const f=setup();await f.connect();
 f.el('history-prev').fire('click');await until(()=>f.app.getState().current.id===id(1));assert.equal(f.requests.some(x=>x[0]==='show'),false);
 f.el('shared-next').fire('click');await until(()=>f.app.getState().current.id===id(2));assert.deepEqual(f.requests.find(x=>x[0]==='show'),['show',id(2)]);
 f.setState([row(1),row(2),row(3)],{selectedId:id(1),newCursor:true});await f.app.refresh({action:'show_history'});assert.equal(f.app.getState().current.id,id(1));
 f.setState([row(2),row(3)],{from:'gas'});await f.app.refresh();assert.equal(f.app.getState().current.id,id(3));assert.match(f.status,/GAS/);
 f.setState([]);await f.app.refresh();assert.equal(f.app.getState().current,null);assert.equal(f.url.searchParams.has('id'),false);
});
test('JSON posting and edit validate; cancel/capacity confirmation; pending keeps confirmed view and retry accepts same operation',async()=>{
 const f=setup();await f.connect();f.el('new-post').fire('click');assert.match(f.el('json-heading').textContent,/投稿/);
 f.el('json').value='bad';f.el('save-json').fire('click');await until(()=>f.status.startsWith('未確認'));f.el('cancel-json').fire('click');
 await until(()=>f.el('json-panel').hidden);f.el('edit-json').fire('click');f.el('json').value=JSON.stringify(board('edit'));f.setSubmit('pending');f.el('save-json').fire('click');
 await until(()=>f.el('draft-status').textContent.includes('GAS受理'));assert.equal(f.app.getState().current.board.objects[0].text,'text2');
 f.el('retry').fire('click');await until(()=>f.app.getState().current.board.objects[0].text==='edit');assert.equal(f.app.getState().pending,null);
 const full=setup({records:Array.from({length:20},(_,i)=>row(i+1))});await full.connect();full.setConfirm(false);full.el('new-post').fire('click');full.el('save-json').fire('click');await sleep();
 assert.equal(full.requests.some(x=>x[0]==='submit'),false);full.setConfirm(true);full.el('save-json').fire('click');await until(()=>full.requests.some(x=>x[0]==='submit'));
});
test('inline edit native selection, escape, IME and keyboard, local pending status and failure recovery',async()=>{
 const f=setup();await f.connect();
 f.setSelection({isCollapsed:false});let target=f.target();f.el('text-layer').fire('click',{target});assert.equal(target.children.length,0);
 f.setSelection(null);target=f.target();f.el('text-layer').fire('keydown',{key:'Enter',target,preventDefault(){}});let input=target.children[0];assert.equal(input.maxLength,200);
 input.value='cancel';input.fire('keydown',{key:'Escape',preventDefault(){}});assert.equal(f.requests.some(x=>x[0]==='submit'),false);
 target=f.target();f.el('text-layer').fire('click',{target,pointerType:'mouse',detail:1});f.timers.at(-1)();input=target.children[0];
 input.fire('compositionstart');input.value='IME';input.fire('keydown',{key:'Escape',isComposing:true,preventDefault(){assert.fail();}});input.blur();input.fire('compositionend');
 await until(()=>f.app.getState().current.board.objects[0].text==='IME');assert.equal(f.app.getState().current.id,id(2));
 target=f.target();f.el('text-layer').fire('click',{target});input=target.children[0];input.value='not saved';f.setSubmit('throw');input.fire('keydown',{key:'Enter',ctrlKey:true,preventDefault(){}});
 await until(()=>!f.el('json-panel').hidden);assert.match(f.el('json').value,/not saved/);assert.match(f.status,/quota/);
});
test('confirmed-only deletion, conflict status, connection errors and SSE refresh fallback',async()=>{
 const f=setup();await f.connect();f.setConfirm(false);f.el('delete-board').fire('click');await sleep();assert.equal(f.requests.some(x=>x[0]==='submit'),false);
 f.setConfirm(true);f.el('delete-board').fire('click');await until(()=>f.app.getState().current.id===id(1));
 f.setFailure('offline');await f.app.refresh();assert.match(f.status,/offline/);
 f.sources[0].onerror();assert.match(f.status,/再接続/);f.setFailure(null);
 f.sources[0].onmessage({data:'malformed'});await until(()=>f.status.includes('未確認'));
 f.sources[0].onmessage({data:JSON.stringify({action:'journal_committed'})});await until(()=>f.status==='配信接続中');
 f.setSubmit('conflict');f.el('edit-json').fire('click');f.el('save-json').fire('click');await until(()=>f.el('draft-status').textContent.includes('競合'));
 f.intervals[0]();await sleep();assert.equal(f.requests.some(x=>x[0]==='retry'),false);
});
test('disabled UI actions, stale snapshots and read errors preserve previous confirmed figure',async()=>{
 const f=setup();await f.app.refresh();f.el('retry').fire('click');f.el('history-prev').fire('click');f.el('edit-json').fire('click');f.el('save-json').fire('click');
 await sleep();await f.connect();await f.connect();
 f.el('history-next').fire('click');await sleep();assert.equal(f.app.getState().current.id,id(2));
 f.el('history-prev').fire('click');await until(()=>f.app.getState().current.id===id(1));
 f.el('history-prev').fire('click');await sleep();f.el('history-next').fire('click');await until(()=>f.app.getState().current.id===id(2));
 f.setEmptyHead(true);await f.app.refresh();f.setEmptyHead(false);
 f.setHistoryOverride(row(90));f.setState([row(1),row(2)],{selectedId:id(1),newCursor:true});await f.app.refresh();assert.match(f.status,/履歴が更新/);
 f.setPending({status:'unknown'});f.setHistoryOverride(null);await f.app.refresh();assert.match(f.el('draft-status').textContent,/下書き保留/);
 f.el('delete-board').fire('click');await until(()=>f.status.includes('下書き'));
});
test('normal publication, background retry and JSON failure retain captured base',async()=>{
 const f=setup();await f.connect();f.el('new-post').fire('click');f.el('json').value=JSON.stringify(board('new'));f.setSubmit('pending');f.el('save-json').fire('click');
 await until(()=>f.app.getState().pending?.status==='pending');f.intervals[0]();await until(()=>f.app.getState().current.board.objects[0].text==='new');
 assert.equal(f.app.getState().pinned,null);
 f.el('new-post').fire('click');f.setSubmit('throw');f.el('json').value=JSON.stringify(board('draft'));f.el('save-json').fire('click');await until(()=>f.status.includes('quota'));
 assert.match(f.el('json').value,/draft/);assert.equal(f.el('json-panel').hidden,false);
 f.intervals[0]();await f.app.refresh();await sleep();
 f.el('cancel-json').fire('click');await until(()=>f.el('json-panel').hidden);
 f.setPending({status:'committed',op:{opId:'op'},receipt:{seq:999}});await f.app.refresh();assert.match(f.el('draft-status').textContent,/確認中/);
 f.intervals[0]();await sleep();
});
test('text selection caret, double click, unchanged blur, IME timeout, and same-board non-text objects preserved',async()=>{
 const r=row(1);r.board.objects.push({id:'rect',type:'rect',x:20,y:50,w:20,h:30,color:'#123456',text:''});
 const f=setup({records:[r]});await f.connect();
 let target=f.target();target.id='not-text';f.el('text-layer').fire('click',{target});
 target=f.target();f.el('text-layer').fire('click',{target,pointerType:'mouse',detail:1});f.el('text-layer').fire('click',{target,pointerType:'mouse',detail:2});assert.equal(target.children.length,0);
 target=f.target();target.style.fontSize='';f.setSelection({isCollapsed:true,focusNode:target.firstChild,focusOffset:2});f.el('text-layer').fire('keydown',{target,key:' ',preventDefault(){}});
 let input=target.children[0];assert.deepEqual(input.range,[2,2]);input.blur();input.blur();
 target=f.target();f.setSelection(null);f.el('text-layer').fire('click',{target});input=target.children[0];f.el('text-layer').fire('click',{target:f.target()});
 input.value='changed';input.fire('compositionstart');input.blur();f.timers.at(-1)();await until(()=>f.app.getState().current.board.objects[0].text==='changed');assert.equal(f.app.getState().current.board.objects[1].type,'rect');
 target=f.target();f.el('text-layer').fire('click',{target});input=target.children[0];input.value='failure';f.setSubmit('throw');input.fire('keydown',{key:'Enter',metaKey:true,preventDefault(){}});
 await until(()=>!f.el('json-panel').hidden);assert.match(f.el('json').value,/rect/);
 f.el('cancel-json').fire('click');await sleep();f.el('text-layer').fire('click',{target:f.target(),pointerType:'mouse',detail:1});f.app.close();
});
test('delete target must still exist and be matching version before confirm',async()=>{
 const f=setup({records:[]});await f.connect();f.el('delete-board').fire('click');await until(()=>f.status.includes('削除を再確認'));
});

test('a locally durable draft is visible immediately during slow GAS save',async()=>{
 const f=setup();await f.connect();f.setSubmit('hold');
 f.el('edit-json').fire('click');f.el('json').value=JSON.stringify(board('slow edit'));f.el('save-json').fire('click');
 await until(()=>f.el('draft-status').textContent.includes('端末保存済・配信待ち'));
 assert.equal(f.app.getState().current.board.objects[0].text,'text2');assert.equal(f.app.getState().pending.status,'local');
 f.releaseSubmit();await until(()=>f.app.getState().current.board.objects[0].text==='slow edit');
 assert.equal(f.app.getState().pending,null);
});

test('slow periodic read is canceled immediately by inline editing, and periodic reads coalesce',async()=>{
 const f=setup();await f.connect();f.holdRead();f.intervals[0]();await until(()=>f.readStarted);
 f.intervals[0]();f.intervals[0]();
 const target=f.target();f.el('text-layer').fire('click',{target});await until(()=>f.readAborted);
 const input=target.children[0];input.value='edit while polling';f.setSubmit('hold');input.fire('keydown',{key:'Enter',ctrlKey:true,preventDefault(){}});
 await until(()=>f.el('draft-status').textContent.includes('端末保存済'));assert.equal(f.app.getState().current.board.objects[0].text,'text2');
 f.releaseSubmit();await until(()=>f.app.getState().current.board.objects[0].text==='edit while polling');
});
test('a queued periodic read skips when the user opens an editor first',async()=>{
 const f=setup();await f.connect();f.holdRead();f.intervals[0]();f.el('edit-json').fire('click');
 await sleep();assert.equal(f.readStarted,false);assert.equal(f.el('json-panel').hidden,false);
});
