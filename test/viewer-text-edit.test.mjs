import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installTextEdit} from '../test-support/retired/viewer-text-edit.mjs';
import {historyId} from '../history-sync.mjs';

const base={schema:1,demo:true,orientation:'portrait',objects:[
 {id:'t',type:'text',x:10,y:20,w:300,h:24,color:'#123456',text:'元の文'},
 {id:'r',type:'rect',x:2,y:3,w:10,h:20,color:'#abcdef',text:''},
 {id:'s',type:'text',x:5,y:50,w:100,h:20,color:'#333333',text:'そのまま'},
 {id:'i',type:'image',x:0,y:100,w:100,h:100,color:'#ffffff',text:'',src:'data:image/png;base64,AAAA'},
]};
const tick=()=>new Promise(r=>setTimeout(r,1));
async function waitFor(check){for(let i=0;i<1000;i++){if(check())return;await tick();}assert.ok(check());}
function element(id=''){
 return {id,listeners:{},attributes:{},style:{},children:[],value:'',textContent:'',scrollHeight:42,
  addEventListener(k,f){this.listeners[k]=f;},setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];},
  replaceChildren(...c){this.children=c;},focus(opts){this.focused=true;this.focusOptions=opts;},setSelectionRange(a,b){this.selectionRange=[a,b];},blur(){this.fire('blur');},
  remove(){this.removed=true;},fire(k,e={}){return this.listeners[k](e);}};
}
function memoryStore(){
 const records=new Map();
 return {records,get:async id=>records.get(id),list:async()=>[...records.values()],
  append:async(id,s)=>records.set(id,{...records.get(id),id,steps:[...(records.get(id)?.steps??[]),s]}),
  ack:async(id,c,pending=false)=>{const r=records.get(id);if(r?.steps[0]?.contentId!==c)return false;const steps=r.steps.slice(1);if(pending)records.set(id,{id,steps,submitted:r.steps[0]});else if(steps.length)records.set(id,{id,steps});else records.delete(id);return true;},
  settle:async(id,c)=>{const r=records.get(id);if(r?.submitted?.contentId!==c)return false;const {submitted,...rest}=r;if(rest.steps.length)records.set(id,rest);else records.delete(id);return true;},
  conflict:async(id,c,reason)=>{const r=records.get(id);if((r?.steps[0]??r?.submitted)?.contentId===c)records.set(id,{...r,conflict:true,reason});},
  resume:async(id,c)=>{const r=records.get(id);if(r?.reason!=='history deleted'||r.steps[0]?.contentId!==c)return false;const {conflict,reason,...rest}=r;records.set(id,rest);return true;},
  discard:async id=>records.delete(id),
 };
}
async function setup({store=memoryStore(),linked=true,enabled=true}={}){
 const board=structuredClone(base),id=await historyId(board);
 const ui=Object.fromEntries(['textLayer','textSync','textStatus','textDiscard','textRestore'].map(k=>[k,element(k)]));
 const view={linked,currentId:id,currentBoard:board,liveBoard:board,rev:'10',currentArchiveId:null,realtime:{endpoint:'https://example.invalid/realtime',viewToken:'vt'},historyMode:false};
 let entry={id,rev:'10',board},visible=board,online=false,selection=null,editable=true,notFound=false,pending=false;
 const calls=[],timers=[],window=Object.assign(element(),{BOARD_ENDPOINT:'https://example.invalid/gas',getSelection:()=>selection,confirm:()=>true}),document=Object.assign(element(),{hidden:false,createElement:()=>element()});
 const app={ui,view,env:{crypto:globalThis.crypto},draftStore:store,historyEnabled:enabled,renderer:{setTextEditing(id,resize){calls.push(['editing',id]);resize?.();}},
  io:{window,document,setTimeout:(fn,ms)=>{timers.push({fn,ms});return timers.length;},clearTimeout:n=>{timers[n-1].cancelled=true;},AbortSignal,fetch:async(url,o)=>{
   const body=JSON.parse(o.body);calls.push([url,body]);
   if(!online)throw Error('offline');
   entry={...entry,board:body.board,contentId:await historyId(body.board)};
   return {ok:true,json:async()=>({ok:true,entry,pending})};
  }},
  historyRequest:async(...args)=>{calls.push(args);if(!online)throw Error('offline');return notFound?{ok:false,error:typeof notFound==='string'?notFound:undefined}:{ok:true,editable,entry,pending};},
  enqueue:async f=>f(),
  draw:async(b,a)=>{visible=await app.previewTextDraft(b,a);calls.push(['draw',visible,a]);},
  acceptHistoryEdit:async({entry:next},expected)=>{calls.push(['accepted',next,expected]);view.currentBoard=next.board;view.currentArchiveId=id;await app.draw(next.board,id);},
 };
 installTextEdit(app);await app.previewTextDraft(board,null);
 const tap=(objectId='t',fontSize)=>{const target=element('wb-text-'+objectId);target.firstChild={};target.style.fontSize=fontSize;ui.textLayer.fire('click',{target});return target.children[0];};
 return {app,ui,view,id,board,store,calls,tap,timers,window,document,
  get visible(){return visible;},get entry(){return entry;},
  online:()=>online=true,offline:()=>online=false,select:v=>selection=v,notFound:v=>notFound=v,editable:v=>editable=v,pending:v=>pending=v,
  external:async(b)=>entry={...entry,board:b,contentId:await historyId(b)}};
}

test('one tap opens inline input, preserves normal selection, Escape and unchanged blur do not save',async()=>{
 const f=await setup();
 f.select({isCollapsed:false});assert.equal(f.tap(),undefined);
 f.select({isCollapsed:true});
 assert.equal(f.tap('r'),undefined);
 f.view.linked=false;assert.equal(f.tap(),undefined);
 f.view.linked=true;f.view.currentId='elsewhere';assert.equal(f.tap(),undefined);
 f.view.currentId=f.id;f.app.historyEnabled=false;assert.equal(f.tap(),undefined);f.app.historyEnabled=true;
 let input=f.tap();assert.equal(input.value,'元の文');assert.equal(input.className,'wb-inline-input');assert.equal(input.focused,true);
 assert.equal(input.style.color,'#123456');assert.equal(input.style.height,'42px');assert.equal(input.maxLength,200);
 assert.equal(f.tap('s'),undefined);
 input.fire('input');input.value='cancel';let prevented=false;
 input.fire('keydown',{key:'Escape',preventDefault:()=>{prevented=true;}});
 assert.equal(prevented,true);assert.equal(f.store.records.size,0);
 input=f.tap();input.blur();assert.equal(f.store.records.size,0);
 assert.equal(f.ui.textSync.hidden,true);
});

test('offline edit is durable before any network write, preview does not mutate authoritative history, then syncs in order',async()=>{
 const f=await setup();
 let input=f.tap();input.value='変更1\n第二行';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.visible.objects[0].text==='変更1\n第二行');
 assert.deepEqual(f.view.currentBoard,base);assert.equal(f.ui.textStatus.textContent,'端末保存済・同期待ち');
 assert.equal(f.calls.some(([a])=>a==='https://example.invalid/realtime'),false);
 const first=f.store.records.get(f.id).steps[0];assert.equal(first.expectedContentId,f.id);
 input=f.tap('s');input.value='変更2';input.fire('keydown',{key:'Enter',ctrlKey:true,preventDefault(){}});
 await waitFor(()=>f.store.records.get(f.id).steps.length===2&&f.visible.objects[2].text==='変更2');
 const second=f.store.records.get(f.id).steps[1];assert.equal(second.expectedContentId,first.contentId);
 const replay=await setup({store:f.store});
 assert.equal((await replay.app.previewTextDraft(replay.board,null)).objects[2].text,'変更2');
 f.online();await f.window.fire('online');
 assert.equal(f.store.records.size,0);assert.equal(f.ui.textSync.hidden,true);
 const writes=f.calls.filter(([a])=>a==='https://example.invalid/realtime').map(([,b])=>b);
 assert.equal(writes.length,2);assert.equal(writes[0].expectedContentId,f.id);assert.equal(writes[1].expectedContentId,first.contentId);
 assert.equal(writes[1].id,f.id);assert.equal(writes[1].token,'vt');
 const expected=structuredClone(base);expected.objects[0].text='変更1\n第二行';expected.objects[2].text='変更2';
 assert.deepEqual(writes[1].board,expected);assert.deepEqual(f.view.currentBoard,expected);
});

test('drawing while typing persists the old figure draft before replacing its layer',async()=>{
 const f=await setup();const input=f.tap();input.value='未送信';
 const changed=structuredClone(base);changed.objects[0].text='別の新しい図';
 await f.app.previewTextDraft(changed,null);
 assert.equal(f.store.records.get(f.id).steps[0].board.objects[0].text,'未送信');
 assert.equal(f.tap(),undefined);
});

test('conflict retains local draft and never overwrites, then explicit discard shows server content',async()=>{
 const f=await setup();const input=f.tap();input.value='私の下書き';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.visible.objects[0].text==='私の下書き');
 const other=structuredClone(base);other.objects[0].text='他端末で変更';await f.external(other);
 f.view.currentBoard=other;f.view.currentArchiveId=f.id;f.online();await f.app.syncTextDrafts();
 assert.equal(f.store.records.get(f.id).conflict,true);
 assert.equal(f.ui.textStatus.textContent,'競合：下書き保留');assert.equal(f.ui.textDiscard.hidden,false);
 assert.equal(f.tap(),undefined);assert.equal(f.visible.objects[0].text,'私の下書き');
 assert.equal(f.calls.some(([a])=>a==='https://example.invalid/realtime'),false);
 await f.ui.textDiscard.fire('click');assert.equal(f.store.records.size,0);assert.equal(f.visible.objects[0].text,'他端末で変更');
});

test('retry reconciles ambiguous accepted write without sending duplicates',async()=>{
 const f=await setup();const input=f.tap();input.value='同期の応答なし';input.blur();
 await waitFor(()=>f.store.records.size===1);
 const saved=f.store.records.get(f.id).steps[0];await f.external(saved.board);
 f.online();await f.app.syncTextDrafts();
 assert.equal(f.store.records.size,0);assert.equal(f.view.currentBoard.objects[0].text,'同期の応答なし');
 assert.equal(f.calls.some(([a])=>a==='https://example.invalid/realtime'),false);
});

test('unauthenticated/archiving/temporary denial does not send; changed session cancels read result',async()=>{
 const f=await setup();const input=f.tap();input.value='待機';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.timers.length>0);
 f.online();f.view.linked=false;await f.app.syncTextDrafts();f.view.linked=true;
 f.notFound(true);await f.app.syncTextDrafts();assert.equal(f.store.records.get(f.id).conflict,undefined);
 f.notFound(false);const read=f.app.historyRequest;f.app.historyRequest=async(...a)=>{f.view.realtime={...f.view.realtime};return read(...a);};
 await f.app.syncTextDrafts();f.app.historyRequest=read;
 assert.equal(f.store.records.get(f.id).conflict,undefined);
 f.editable(false);await f.app.syncTextDrafts();assert.equal(f.store.records.get(f.id).conflict,true);
 assert.equal(f.calls.some(([a])=>a==='https://example.invalid/realtime'),false);
});

test('definitive CAS rejection retains conflict and no GAS write; ambiguous failures retry by timer',async()=>{
 const f=await setup();const input=f.tap();input.value='conflict';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.timers.length>0);
 f.online();
 let rejected=false;
 f.app.io.fetch=async(url,o)=>{f.calls.push([url,JSON.parse(o.body)]);return rejected?{ok:true,json:async()=>({ok:false,error:'history conflict'})}:{ok:false,status:503};};
 await f.app.syncTextDrafts();assert.equal(f.store.records.get(f.id).conflict,undefined);
 await f.timers[0].fn();assert.equal(f.timers.length,2);
 rejected=true;await f.app.syncTextDrafts();assert.equal(f.store.records.get(f.id).conflict,true);
 assert.equal(f.calls.filter(([a])=>a==='https://example.invalid/gas').length,2);
});

test('local storage/length failures do not lose typed input; cancel recovers',async()=>{
 const f=await setup();let input=f.tap();input.value='x'.repeat(201);input.blur();
 await waitFor(()=>f.ui.textStatus.textContent.startsWith('端末保存失敗'));
 assert.equal(input.value.length,201);assert.equal(f.store.records.size,0);
 input.fire('keydown',{key:'Escape',preventDefault(){}});
 input=f.tap();input.value='draft';f.store.append=async()=>{throw null;};input.blur();
 await waitFor(()=>f.ui.textStatus.textContent.includes('再試行してください'));
 assert.equal(input.value,'draft');assert.equal(f.store.records.size,0);
});

test('invalid sync response leaves durable draft; second tab already acknowledged does not draw stale data',async()=>{
 const f=await setup();const input=f.tap();input.value='pending';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.timers.length>0);
 f.online();f.app.io.fetch=async()=>({ok:true,json:async()=>({ok:true,entry:f.entry})});
 await f.app.syncTextDrafts();assert.equal(f.store.records.size,1);
 const step=f.store.records.get(f.id).steps[0];
 await f.external(step.board);f.store.ack=async()=>false;
 f.store.get=async()=>undefined;
 await f.app.syncTextDrafts();assert.equal(f.calls.some(([a])=>a==='accepted'),false);
});

test('discard failure, hidden visibility and unsupported storage do not mutate',async()=>{
 const f=await setup();await f.ui.textDiscard.fire('click');
 f.document.hidden=true;f.document.fire('visibilitychange');
 f.document.hidden=false;await f.document.fire('visibilitychange');
 const input=f.tap();input.value='保留';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.timers.length>0);
 const step=f.store.records.get(f.id).steps[0];await f.store.conflict(f.id,step.contentId);await f.app.previewTextDraft(f.board,f.id);
 f.store.discard=async()=>{throw Error('storage');};await f.ui.textDiscard.fire('click');assert.match(f.ui.textStatus.textContent,/破棄できません/);
 const g=await setup({enabled:false});assert.equal(g.tap(),undefined);
});

test('single mouse click waits for text selection; double/triple click cancels; stale pointer does not edit',async()=>{
 const f=await setup();const target=element('wb-text-t');
 f.ui.textLayer.fire('click',{target,detail:1,pointerType:'mouse'});
 assert.equal(target.children.length,0);assert.equal(f.timers[0].ms,250);
 f.ui.textLayer.fire('click',{target,detail:2,pointerType:'mouse'});
 assert.equal(f.timers[0].cancelled,true);
 f.ui.textLayer.fire('click',{target,detail:3,pointerType:'mouse'});assert.equal(f.timers.length,1);
 f.ui.textLayer.fire('click',{target,detail:1,pointerType:'mouse'});
 await f.app.previewTextDraft(f.board,f.id);f.timers[1].fn();assert.equal(target.children.length,0);
 f.ui.textLayer.fire('click',{target,detail:1,pointerType:'mouse'});f.timers[2].fn();assert.equal(target.children[0].value,'元の文');
});

test('Cmd+Enter commits; unrelated key leaves editing active; retry timer handles store outage',async()=>{
 const f=await setup();const input=f.tap();input.value='done';
 input.fire('keydown',{key:'a'});assert.equal(f.store.records.size,0);
 input.fire('keydown',{key:'Enter',metaKey:true,preventDefault(){}});
 await waitFor(()=>f.store.records.size===1);
 f.store.list=async()=>{throw Error('storage');};await f.app.syncTextDrafts();
 await waitFor(()=>f.timers.length>0);
});
test('local outbox hash mismatch never sends a corrupted patch',async()=>{
 const f=await setup();const input=f.tap();input.value='draft';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.timers.length>0);
 f.store.records.get(f.id).steps[0].objectId='r';f.online();await f.app.syncTextDrafts();
 assert.equal(f.store.records.get(f.id).conflict,true);
 assert.equal(f.calls.some(([a])=>a==='https://example.invalid/realtime'),false);
});

test('realtime acceptance retains local content until GAS settles; further edits chain while pending',async()=>{
 const f=await setup();f.online();f.pending(true);
 let input=f.tap();input.value='キューで受付';input.blur();
 await waitFor(()=>f.store.records.get(f.id)?.submitted&&f.timers.length>0);
 assert.equal(f.store.records.get(f.id).steps.length,0);
 assert.match(f.ui.textStatus.textContent,/配信済/);
 const accepted=f.store.records.get(f.id).submitted;
 assert.ok(f.calls.some(([action,,realtimeOnly])=>action==='history_get'&&realtimeOnly));
 input=f.tap('s');input.value='追加の文字';input.blur();
 await waitFor(()=>f.store.records.get(f.id)?.submitted?.contentId!==accepted.contentId&&f.store.records.get(f.id)?.steps.length===0);
 const last=f.store.records.get(f.id).submitted;
 assert.equal(last.expectedContentId,accepted.contentId);
 assert.equal(last.board.objects[0].text,'キューで受付');
 assert.equal(last.board.objects[2].text,'追加の文字');
 const replay=await setup({store:f.store});assert.equal((await replay.app.previewTextDraft(replay.board,null)).objects[2].text,'追加の文字');
 f.pending(false);await f.app.syncTextDrafts();
 assert.equal(f.store.records.size,0);assert.equal(f.ui.textSync.hidden,true);
});
test('server queue terminal conflict or deletion retains the accepted local draft',async()=>{
 for(const deleted of [false,true]){
  const f=await setup();f.online();f.pending(true);
  const input=f.tap();input.value='消してはいけない下書き';input.blur();
  await waitFor(()=>f.store.records.get(f.id)?.submitted&&f.timers.length>0);
  f.pending(false);
  if(deleted)f.notFound('not found');else await f.external(base);
  await f.app.syncTextDrafts();
  const record=f.store.records.get(f.id);assert.equal(record.conflict,true);
  assert.equal(record.submitted.board.objects[0].text,'消してはいけない下書き');
  assert.match(f.ui.textStatus.textContent,/競合/);
 }
});

test('storage read failure does not hide authoritative drawing or open an unsavable editor',async()=>{
 const f=await setup();f.store.get=async()=>{throw Error('storage');};
 assert.equal(await f.app.previewTextDraft(f.board,f.id),f.board);
 assert.match(f.ui.textStatus.textContent,/読み込めません/);
 assert.equal(f.tap(),undefined);
});


test('unarchived current live is safely prepared by distributor before editing',async()=>{
 const f=await setup();const input=f.tap();input.value='最新を編集';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.timers.length>0);
 f.online();f.notFound('not found');
 const request=f.app.historyRequest;
 f.app.historyRequest=async(action,params,...rest)=>{
  if(action==='history_prepare_edit'){
   f.calls.push([action,params,...rest]);
   assert.deepEqual(params,{id:f.id,expectedContentId:f.id});assert.deepEqual(rest,[true]);
   return {ok:true,entry:f.entry,editable:true};
  }
  return request(action,params,...rest);
 };
 await f.app.syncTextDrafts();
 assert.equal(f.store.records.size,0);
 assert.equal(f.entry.board.objects[0].text,'最新を編集');
 assert.equal(f.entry.id,f.id);
});
test('prepare refusal keeps local draft and explains capacity, deletion, permissions or changed live; transport retries',async()=>{
 for(const [error,label] of [['history capacity','履歴上限'],['history deleted','削除済'],['history update disabled','編集無効'],['current board changed','最新図変更']]){
  const f=await setup();const input=f.tap();input.value='保存する下書き';input.blur();
  await waitFor(()=>f.store.records.size===1&&f.timers.length>0);
  f.online();f.notFound('not found');
  const request=f.app.historyRequest;let prepares=0;
  f.app.historyRequest=async(action,params,...rest)=>{
   if(action==='history_prepare_edit'){prepares++;if(prepares===1)throw Error('offline');return {ok:false,error};}
   return request(action,params,...rest);
  };
  await f.app.syncTextDrafts();assert.equal(f.store.records.get(f.id).conflict,undefined);
  await f.app.syncTextDrafts();assert.equal(prepares,2);
  assert.equal(f.store.records.get(f.id).conflict,true);
  assert.equal(f.store.records.get(f.id).reason,error);
  assert.equal(f.store.records.get(f.id).steps[0].board.objects[0].text,'保存する下書き');
  assert.match(f.ui.textStatus.textContent,new RegExp(label));
  assert.equal(f.calls.some(([a])=>a==='https://example.invalid/realtime'),false);
 }
});
test('prepare aborts on changed session, never prepares an accepted or non-original step',async()=>{
 const f=await setup();const input=f.tap();input.value='変更';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.timers.length>0);
 f.online();f.notFound('not found');
 const req=f.app.historyRequest;
 let prepare=0,change='read';
 f.app.historyRequest=async(action,...args)=>{
  if(action==='history_prepare_edit'){prepare++;if(change==='prepare')f.view.realtime={...f.view.realtime};return {ok:true,entry:f.entry,editable:true};}
  if(change==='read')f.view.realtime={...f.view.realtime};
  return req(action,...args);
 };
 await f.app.syncTextDrafts();assert.equal(prepare,0);
 change='prepare';await f.app.syncTextDrafts();assert.equal(prepare,1);
 assert.equal(f.store.records.size,1);
 f.store.records.get(f.id).steps[0].expectedContentId='z';change='none';
 await f.app.syncTextDrafts();assert.equal(prepare,1);
});

async function deletedDraft(){
 const f=await setup();const input=f.tap();input.value='保存する下書き';input.blur();
 await waitFor(()=>f.store.records.size===1&&f.timers.length>0);
 const step=f.store.records.get(f.id).steps[0];
 await f.store.conflict(f.id,step.contentId,'history deleted');await f.app.previewTextDraft(f.board,f.id);
 f.online();f.notFound('not found');
 const request=f.app.historyRequest;
 const info={ok:true,id:f.id,rev:'10',tombstone:'1'};
 const restored={ok:true,retained:true,entry:{id:f.id,rev:'10'}};
 let preview=info,result=restored,confirmation=true,confirmations=0,restoreCalls=0,onInfo=()=>{},onRestore=()=>{},onConfirm=()=>{},onRead=()=>{};
 f.window.confirm=()=>{confirmations++;onConfirm();return confirmation;};
 f.app.historyRequest=async(action,params,...rest)=>{
  if(action==='history_restore_info'){f.calls.push([action,params,...rest]);onInfo();return preview;}
  if(action==='history_restore_live'){f.calls.push([action,params,...rest]);restoreCalls++;onRestore();if(result===restored)f.notFound(false);return result;}
  onRead();return request(action,params,...rest);
 };
 return {...f,get entry(){return f.entry;},get visible(){return f.visible;},step,info,restored,preview:v=>preview=v,result:v=>result=v,confirmation:v=>confirmation=v,
  onInfo:v=>onInfo=v,onRestore:v=>onRestore=v,onConfirm:v=>onConfirm=v,onRead:v=>onRead=v,
  get confirmations(){return confirmations;},get restoreCalls(){return restoreCalls;}};
}
test('read-only restore preview, cancellation leaves tombstone and draft; explicit confirmation resumes same ID',async()=>{
 const f=await deletedDraft();assert.equal(f.ui.textRestore.hidden,false);
 f.confirmation(false);await f.ui.textRestore.fire('click');
 assert.equal(f.confirmations,1);assert.equal(f.restoreCalls,0);
 assert.equal(f.store.records.get(f.id).conflict,true);
 f.confirmation(true);await f.ui.textRestore.fire('click');
 await waitFor(()=>f.store.records.size===0);
 assert.equal(f.confirmations,2);assert.equal(f.restoreCalls,1);
 assert.deepEqual(f.calls.find(([a])=>a==='history_restore_live'),['history_restore_live',{id:f.id,expectedContentId:f.id,expectedRev:'10',expectedTombstone:'1'},true]);
 assert.equal(f.entry.id,f.id);assert.equal(f.entry.board.objects[0].text,'保存する下書き');
 assert.equal(f.ui.textRestore.hidden,true);
});
test('already restored after lost response is reconciled read-only, then CAS without a second restore',async()=>{
 const f=await deletedDraft();f.notFound(false);
 await f.ui.textRestore.fire('click');await waitFor(()=>f.store.records.size===0);
 assert.equal(f.confirmations,0);assert.equal(f.restoreCalls,0);
});
test('older, changed, unauthenticated or competing restoration never writes, preserves local draft',async()=>{
 const f=await deletedDraft();
 f.view.linked=false;await f.ui.textRestore.fire('click');assert.equal(f.restoreCalls,0);f.view.linked=true;
 f.view.currentId='elsewhere';await f.ui.textRestore.fire('click');assert.equal(f.restoreCalls,0);f.view.currentId=f.id;
 f.view.liveBoard=null;await f.ui.textRestore.fire('click');assert.equal(f.restoreCalls,0);f.view.liveBoard=f.board;
 f.view.liveBoard={...f.board,orientation:'landscape'};await f.ui.textRestore.fire('click');assert.equal(f.restoreCalls,0);f.view.liveBoard=f.board;
 f.onRead(()=>{f.view.rev='11';});await f.ui.textRestore.fire('click');assert.equal(f.restoreCalls,0);f.view.rev='10';f.onRead(()=>{});
 f.onInfo(()=>{f.view.rev='11';});await f.ui.textRestore.fire('click');assert.equal(f.restoreCalls,0);f.view.rev='10';f.onInfo(()=>{});
 f.onConfirm(()=>{f.view.realtime={...f.view.realtime};});await f.ui.textRestore.fire('click');assert.equal(f.restoreCalls,0);f.onConfirm(()=>{});
 assert.equal(f.store.records.get(f.id).steps[0].contentId,f.step.contentId);
 assert.equal(f.ui.textRestore.hidden,false);
});
test('restore refusal, malformed receipt, network uncertainty and external conflict retain draft',async()=>{
 const f=await deletedDraft();
 for(const error of ['history capacity','history update disabled','current board changed','forbidden','busy']){
  f.preview({ok:false,error});await f.ui.textRestore.fire('click');assert.equal(f.restoreCalls,0);
 }
 for(const value of [{...f.info,id:'invalid'},{...f.info,rev:'999'},{...f.info,tombstone:null},{...f.info,tombstone:'x'}]){
  f.preview(value);await f.ui.textRestore.fire('click');assert.equal(f.restoreCalls,0);
 }
 f.preview(f.info);
 for(const error of ['history capacity','history update disabled','current board changed','history restore changed','forbidden','busy']){
  f.result({ok:false,error});await f.ui.textRestore.fire('click');assert.equal(f.store.records.get(f.id).conflict,true);
 }
 for(const value of [{...f.restored,retained:false},{...f.restored,entry:null},{...f.restored,entry:{id:f.id,rev:'999'}},{...f.restored,entry:{id:f.id,rev:'10',contentId:'x'}}]){
  f.result(value);await f.ui.textRestore.fire('click');assert.equal(f.store.records.get(f.id).conflict,true);
 }
 f.offline();await f.ui.textRestore.fire('click');assert.equal(f.ui.textRestore.hidden,false);f.online();
 f.notFound('forbidden');await f.ui.textRestore.fire('click');f.notFound(false);
 f.editable(false);await f.ui.textRestore.fire('click');f.editable(true);
 const other=structuredClone(f.board);other.objects[0].text='other';await f.external(other);await f.ui.textRestore.fire('click');
 assert.equal(f.store.records.get(f.id).steps[0].contentId,f.step.contentId);
});

test('second click/discard during restore does not race, and navigation or another tab does not corrupt status',async()=>{
 const f=await deletedDraft();let release,entered=false;
 const hold=new Promise(r=>release=r),request=f.app.historyRequest;
 f.app.historyRequest=async(action,...args)=>{if(action==='history_restore_info'){entered=true;await hold;}return request(action,...args);};
 const inflight=f.ui.textRestore.fire('click');await waitFor(()=>entered);
 await f.ui.textRestore.fire('click');await f.ui.textDiscard.fire('click');assert.equal(f.store.records.size,1);
 const other={...f.board,orientation:'landscape'};await f.app.previewTextDraft(other,null);f.view.currentId=await historyId(other);
 release();await inflight;assert.equal(f.restoreCalls,0);assert.equal(f.ui.textRestore.hidden,true);
 const g=await deletedDraft();g.store.resume=async()=>false;await g.ui.textRestore.fire('click');assert.equal(g.store.records.size,1);
 const h=await deletedDraft();h.app.historyRequest=async()=>{throw null;};await h.ui.textRestore.fire('click');assert.match(h.ui.textStatus.textContent,/復元未確認/);
 const i=await deletedDraft();i.onRestore(()=>{void i.app.previewTextDraft({...i.board,orientation:'landscape'},'elsewhere');});await i.ui.textRestore.fire('click');await waitFor(()=>i.store.records.size===0);
});

test('natural inline input mirrors original text size; small text uses 16px input with inverse scale and width',async()=>{
 const f=await setup();
 let input=f.tap('t','10px');assert.equal(input.style.fontSize,'16px');assert.equal(input.style.width,'160%');
 assert.equal(input.style.transform,'translateY(-0.9375px) scale(0.625)');assert.deepEqual(input.focusOptions,{preventScroll:true});
 assert.deepEqual(input.selectionRange,[base.objects[0].text.length,base.objects[0].text.length]);
 assert.deepEqual(f.calls.at(-1),['editing','t']);input.blur();assert.deepEqual(f.calls.at(-1),['editing',null]);
 input=f.tap('t','30px');assert.equal(input.style.fontSize,'30px');assert.equal(input.style.width,'100%');assert.equal(input.style.transform,'translateY(-2.8125px) scale(1)');input.blur();
 const target=element('wb-text-t');target.firstChild={};f.select({isCollapsed:true,focusNode:target.firstChild,focusOffset:2});
 f.ui.textLayer.fire('click',{target});assert.deepEqual(target.children[0].selectionRange,[2,2]);target.children[0].blur();
});
test('IME composition never accepts Escape or Ctrl+Enter as editor shortcuts; compositionend saves committed multiline text',async()=>{
 const f=await setup(),input=f.tap();input.fire('compositionstart');input.value='日本語';
 let prevented=0;const preventDefault=()=>prevented++;
 input.fire('keydown',{key:'Escape',preventDefault});input.fire('keydown',{key:'Enter',ctrlKey:true,preventDefault});
 assert.equal(prevented,0);assert.equal(f.store.records.size,0);
 input.fire('compositionend');input.fire('keydown',{key:'Enter',metaKey:true,isComposing:true,preventDefault});
 input.fire('keydown',{key:'Escape',keyCode:229,preventDefault});assert.equal(prevented,0);
 input.value='日本語の確定\n二行目';input.fire('keydown',{key:'Enter',ctrlKey:true,preventDefault});assert.equal(prevented,1);
 await waitFor(()=>f.store.records.size===1);assert.equal(f.store.records.get(f.id).steps[0].board.objects[0].text,'日本語の確定\n二行目');
});
test('blur before compositionend saves final value once, with a bounded fallback; stale timer cannot save a new editor',async()=>{
 const f=await setup(),input=f.tap();input.fire('compositionstart');input.value='編集中';input.blur();
 assert.equal(f.store.records.size,0);const timer=f.timers.find(t=>t.ms===100);assert.ok(timer);
 input.value='確定';input.fire('compositionend');await waitFor(()=>f.store.records.size===1);timer.fn();
 assert.equal(f.store.records.get(f.id).steps.length,1);assert.equal(f.store.records.get(f.id).steps[0].board.objects[0].text,'確定');
 const g=await setup(),other=g.tap();other.fire('compositionstart');other.value='入力';other.blur();g.timers.find(t=>t.ms===100).fn();
 await waitFor(()=>g.store.records.size===1);other.fire('compositionend');assert.equal(g.store.records.get(g.id).steps.length,1);
});

test('keyboard activation of a focused text opens inline editor, Escape returns focus, typing Enter stays native',async()=>{
 const f=await setup(),target=element('wb-text-t');let prevented=0;
 const key=(k,t=target)=>f.ui.textLayer.fire('keydown',{key:k,target:t,preventDefault:()=>prevented++});
 key('ArrowLeft');key('Enter',element('not-text'));assert.equal(prevented,0);
 key('Enter');assert.equal(prevented,1);const input=target.children[0];assert.equal(input.focused,true);assert.equal(target.tabIndex,-1);assert.equal(target.attributes.role,undefined);
 key('Enter',input);assert.equal(prevented,1);
 key(' ',target);assert.equal(prevented,1); // already open
 input.fire('keydown',{key:'Escape',preventDefault(){}});assert.equal(target.focused,true);assert.equal(target.tabIndex,0);assert.equal(target.attributes.role,'button');
 key(' ');assert.equal(prevented,2);target.children[0].blur();
 key('Enter',{id:undefined});assert.equal(prevented,2);
});
