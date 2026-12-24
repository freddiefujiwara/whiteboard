import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installTextEdit} from '../viewer-text-edit.mjs';
import {historyId} from '../history-sync.mjs';

const base={schema:1,demo:true,orientation:'portrait',objects:[
 {id:'t',type:'text',x:10,y:20,w:300,h:24,color:'#123456',text:'元の文'},
 {id:'r',type:'rect',x:2,y:3,w:10,h:20,color:'#abcdef',text:''},
 {id:'s',type:'text',x:5,y:50,w:100,h:20,color:'#333333',text:'そのまま'},
 {id:'i',type:'image',x:0,y:100,w:100,h:100,color:'#ffffff',text:'',src:'data:image/png;base64,AAAA'},
]};
function element(){
 return {listeners:{},attributes:{},value:'',textContent:'',disabled:false,open:false,
  addEventListener(k,f){this.listeners[k]=f;},setAttribute(k,v){this.attributes[k]=v;},
  showModal(){this.open=true;},close(){this.open=false;this.listeners.close();},
  focus(){this.focused=true;},fire(k,event={}){return this.listeners[k](event);}};
}
async function setup(){
 const board=structuredClone(base),id=await historyId(board);
 const ui=Object.fromEntries(['textEdit','textLayer','textDialog','textStatus','textInput','textSave','textCancel'].map(k=>[k,element()]));
 const view={linked:true,currentId:id,currentBoard:board,realtime:{endpoint:'https://example.invalid/realtime',viewToken:'vt'},historyMode:false};
 const entry={id,rev:'10',board};
 const calls=[],app={ui,view,env:{crypto:globalThis.crypto},
  io:{window:{BOARD_ENDPOINT:'https://example.invalid/gas'},AbortSignal,fetch:async(url,o)=>{
   const body=JSON.parse(o.body);calls.push([url,body]);
   const response={ok:true,entry:{...entry,board:body.board,contentId:await historyId(body.board)}};
   return {ok:true,json:async()=>response};
  }},
  address:{showBoard(...args){calls.push(['address',...args]);}},historyEnabled:true,
  historyRequest:async(...args)=>{calls.push(args);return {ok:true,editable:true,entry};},
  historyStore:{merge:async r=>calls.push(['merge',r])},enqueue:async f=>f(),
  draw:async(b,a)=>{view.currentBoard=b;calls.push(['draw',b,a]);},
  setCurrentId:i=>calls.push(['id',i]),showViewStatus:()=>calls.push(['status']),
 };
 installTextEdit(app);
 const tap=target=>ui.textLayer.fire('click',{target:{id:target}}),toggle=()=>ui.textEdit.fire('click'),save=()=>ui.textSave.fire('click');
 return {app,ui,view,id,board,entry,calls,tap,toggle,save,open:()=>{toggle();tap('wb-text-t');}};
}

test('text editing is explicit, keeps normal selection, ignores non-text and supports cancel and no-op',async()=>{
 const {app,ui,view,tap,toggle,save,calls}=await setup();
 tap('wb-text-t');assert.equal(ui.textDialog.open,false);
 view.linked=false;toggle();assert.deepEqual(ui.textEdit.attributes,{});
 view.linked=true;view.currentId=null;toggle();assert.deepEqual(ui.textEdit.attributes,{});
 view.currentId='x';app.historyEnabled=false;toggle();assert.deepEqual(ui.textEdit.attributes,{});
 app.historyEnabled=true;toggle();assert.equal(ui.textEdit.attributes['aria-pressed'],'true');
 assert.equal(ui.textLayer.attributes['data-editing'],'true');
 view.linked=false;tap('wb-text-t');assert.equal(ui.textDialog.open,false);
 view.linked=true;view.currentId=null;tap('wb-text-t');assert.equal(ui.textDialog.open,false);
 view.currentId='x';tap('wb-text-r');assert.equal(ui.textDialog.open,false);
 tap('wb-text-t');assert.equal(ui.textInput.value,'元の文');assert.equal(ui.textInput.focused,true);
 tap('wb-text-s');assert.equal(ui.textInput.value,'元の文');
 ui.textCancel.fire('click');assert.equal(ui.textDialog.open,false);
 await save();assert.deepEqual(calls,[]);
 tap('wb-text-t');await save();assert.equal(ui.textDialog.open,false);assert.deepEqual(calls,[]);
 toggle();assert.equal(ui.textLayer.attributes['data-editing'],'false');
 let blocked=false;ui.textDialog.fire('cancel',{preventDefault:()=>{blocked=true;}});assert.equal(blocked,false);
});

test('saves only selected text with CAS under the same ID, then leaves edit mode',async()=>{
 const {ui,view,id,board,calls,open,save}=await setup();open();
 ui.textInput.value='新しい\n文字';await save();
 const [read,write,merge,draw,selected,address,status]=calls;
 assert.deepEqual(read,['history_get',{id,edit:true}]);
 assert.equal(write[0],'https://example.invalid/realtime');assert.equal(write[1].id,id);
 assert.equal(write[1].expectedContentId,id);assert.equal(write[1].token,'vt');
 assert.equal(write[1].action,'history_update');
 const expected=structuredClone(board);expected.objects[0].text='新しい\n文字';
 assert.deepEqual(write[1].board,expected);assert.deepEqual(board,base);
 assert.equal(merge[1].remoteId,id);assert.deepEqual(draw,['draw',expected,id]);
 assert.deepEqual(selected,['id',id]);assert.deepEqual(address,['address',id,false]);assert.deepEqual(status,['status']);
 assert.equal(view.historyMode,true);assert.equal(ui.textDialog.open,false);
 assert.equal(ui.textEdit.attributes['aria-pressed'],'false');assert.equal(ui.textInput.disabled,false);
});

test('rejects edit if the displayed figure or session changes, or shared history is not editable',async()=>{
 for(const invalidate of [
  f=>{f.view.linked=false;}, f=>{f.view.currentId='different';},
  f=>{f.view.currentBoard=structuredClone(f.board);},
  f=>{f.view.realtime={...f.view.realtime};},
  f=>{f.app.historyRequest=async()=>({ok:false});},
  f=>{f.app.historyRequest=async()=>({ok:true,editable:false});},
 ]){
  const f=await setup();f.open();f.ui.textInput.value='draft';invalidate(f);await f.save();
  assert.match(f.ui.textStatus.textContent,/履歴を保存できません/);
  assert.equal(f.ui.textInput.value,'draft');assert.equal(f.ui.textDialog.open,true);
  assert.equal(f.ui.textSave.disabled,false);assert.equal(f.calls.some(([a])=>a==='https://example.invalid/realtime'),false);
 }
});

test('rejects changed snapshot, board switching during read, too long text and mismatched save response',async()=>{
 for(const invalidate of [
  async f=>{const board=structuredClone(f.board);board.objects[0].text='other';f.app.historyRequest=async()=>({ok:true,editable:true,entry:{...f.entry,board,contentId:await historyId(board)}});},
  async f=>{f.app.historyRequest=async()=>{f.view.currentId='different';return {ok:true,editable:true,entry:f.entry};};},
  async f=>{f.ui.textInput.value='x'.repeat(201);},
  async f=>{f.app.io.fetch=async()=>({ok:true,json:async()=>({ok:true,entry:f.entry})});},
 ]){
  const f=await setup();f.open();f.ui.textInput.value='draft';await invalidate(f);await f.save();
  assert.match(f.ui.textStatus.textContent,/履歴を保存できません/);
  assert.equal(f.ui.textDialog.open,true);assert.equal(f.ui.textSave.disabled,false);
 }
});

test('prevents concurrent saves and escape while saving; does not replace a newer display',async()=>{
 const f=await setup();f.open();f.ui.textInput.value='draft';
 let resume,entered;const gate=new Promise(resolve=>{resume=resolve;}),started=new Promise(resolve=>{entered=resolve;});
 const original=f.app.io.fetch;f.app.io.fetch=async(...args)=>{entered();await gate;return original(...args);};
 const saving=f.save();
 assert.equal(f.ui.textSave.disabled,true);
 let prevented=false;f.ui.textDialog.fire('cancel',{preventDefault:()=>{prevented=true;}});
 assert.equal(prevented,true);
 await f.save();await started;
 f.view.currentId='newer';resume();await saving;
 assert.equal(f.calls.filter(([a])=>a==='https://example.invalid/realtime').length,1);
 assert.equal(f.calls.some(([a])=>a==='draw'),false);
 assert.equal(f.ui.textDialog.open,false);
});

test('server conflict does not overwrite or fall back, GAS fallback still verifies the saved response',async()=>{
 const f=await setup();f.open();f.ui.textInput.value='draft';
 f.app.io.fetch=async(url,o)=>{f.calls.push([url,JSON.parse(o.body)]);return {ok:true,json:async()=>({ok:false,error:'history conflict'})};};
 await f.save();assert.match(f.ui.textStatus.textContent,/別の画面/);
 assert.equal(f.calls.filter(([a])=>a==='https://example.invalid/realtime').length,1);
 assert.equal(f.calls.some(([a])=>a==='https://example.invalid/gas'),false);
 assert.equal(f.ui.textDialog.open,true);
 const g=await setup();g.open();g.ui.textInput.value='draft';
 const original=g.app.io.fetch;g.app.io.fetch=async(url,o)=>url.includes('realtime')?{ok:false,status:503}:original(url,o);
 await g.save();assert.equal(g.ui.textDialog.open,false);assert.ok(g.calls.some(([a])=>a==='https://example.invalid/gas'));
});

test('a save rejection without a message stays in the dialog',async()=>{
 const f=await setup();f.open();f.ui.textInput.value='draft';
 f.app.historyRequest=async()=>{throw null;};
 await f.save();assert.equal(f.ui.textDialog.open,true);assert.match(f.ui.textStatus.textContent,/通信結果を確認できません/);
});
