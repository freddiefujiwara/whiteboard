import test from 'node:test';import assert from 'node:assert/strict';import {createPostApp,renderPreview} from '../post.mjs';
import {createPostApp as createLegacyPostApp} from '../test-support/retired/legacy-post.mjs';
const board={schema:1,demo:true,objects:[
 {id:'a',type:'rect',x:0,y:0,w:30,h:20,color:'#abcdef'},
 {id:'b',type:'line',x:0,y:0,w:30,h:20,color:'#abcdef'},
 {id:'c',type:'image',x:0,y:0,w:30,h:20,color:'#abcdef',src:'data:image/png;base64,AAAA'},
 {id:'d',type:'text',x:0,y:0,w:30,h:20,color:'#abcdef',text:'hello'}]};
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const waitForEditor=async els=>{for(let i=0;i<50&&!els.json.value;i++)await new Promise(r=>setTimeout(r,10));};
function env(opts={}){
 const els={},store=new Map(Object.entries(opts.storage||{})),calls=[],cap={};
 const element=tag=>({tag,children:[],style:{},attrs:{},listeners:{},append(x){this.children.push(x);},replaceChildren(...x){this.children=x;},setAttribute(k,v){this.attrs[k]=v;},addEventListener(k,v){this.listeners[k]=v;}});
 const document={getElementById:id=>els[id]??=element(id),createElementNS:(ns,tag)=>element(tag),createElement:element};
 const window={BOARD_ENDPOINT:opts.endpoint??'https://example.invalid/gas',GOOGLE_CLIENT_ID:'client',listeners:{},addEventListener(k,f){this.listeners[k]=f;},google:opts.google===false?null:{accounts:{id:{initialize(o){cap.login=o.callback;},renderButton(){cap.ready=true;},disableAutoSelect(){cap.logout=true;}}}}};
 const session={ok:true,viewToken:'dummy',endpoint:'https://example.invalid/live'};
 const location={hash:opts.hash||'',pathname:opts.pathname||'/whiteboard/post/',search:opts.noSearch?undefined:(opts.search||''),href:opts.href||'https://example.invalid/whiteboard/post/'+(opts.hash||''),reload(){cap.reload=true;}};
 const e={document,window,location,history:{replaceState(s2,t,u){cap.replaced=u;}},localStorage:{getItem:k=>{if(opts.getThrow)throw Error();return store.get(k);},setItem:(k,v)=>{if(opts.setThrow)throw Error();store.set(k,v);},removeItem:k=>{if(opts.removeThrow)throw Error();store.delete(k);}},fetch:async(u,o)=>{const body=JSON.parse(o.body);calls.push(body);let data=await (opts.reply?.(body)??session);return {ok:true,status:200,json:async()=>data};},AbortSignal:{timeout:ms=>ms},crypto:opts.crypto||{randomUUID:()=>String(calls.length)},indexedDB:opts.indexedDB,setTimeout:f=>{cap.timer=f;}};
 return {e,els,store,calls,cap,session};
}
test('renders safe native preview of all board shapes',()=>{
 const {e}=env();const holder=e.document.getElementById('preview');renderPreview(e.document,holder,board);assert.equal(holder.children[0].children.length,4);assert.equal(holder.children[0].children[3].children[0].textContent,'hello');
});
test('auth, validation, direct publish, logout and no duplicate submit',async()=>{
 const {e,els,store,calls,cap}=env();const app=createLegacyPostApp(e);els.json.value=JSON.stringify(board);app.validate();assert.match(els.status.textContent,/ログインしてください/);assert.equal(els['post-button'].disabled,true);assert.equal(cap.ready,true);
 await cap.login({credential:'cred'});await flush();assert.equal(JSON.parse(store.get('wb-session')).credential,undefined);
 els.json.value='broken';app.validate();assert.equal(els['post-button'].disabled,true);
 els.json.value=JSON.stringify(board);els.json.listeners.input();assert.equal(els['post-button'].disabled,false);
 const p=els['post-button'].listeners.click();await els['post-button'].listeners.click();await p;assert.equal(calls.filter(x=>x.action==='publish_view').length,1);assert.match(els.status.textContent,/通常配信/);
 els.logout.listeners.click();assert.ok(cap.reload);assert.ok(cap.logout);assert.ok(!store.has('wb-session'));assert.ok(!store.has('wb-magic-credential'));
});
test('magic session, fallback and superseded',async()=>{
 const states={};const {e,els,calls,cap}=env({hash:'#magic=dummy',setThrow:true,reply:b=>b.action==='magic'?{ok:true,viewToken:'dummy',endpoint:'https://example.invalid/live'}:b.action==='publish_view'?states.result??Promise.reject(Error('network')):{ok:true,queued:true}});
 createLegacyPostApp(e);await flush();assert.ok(cap.replaced);
 els.json.value=JSON.stringify(board);els.json.listeners.input();await els['post-button'].listeners.click();assert.match(els.status.textContent,/GASに保存/);
 assert.equal(calls[1].postId,calls[2].postId);
 states.result={ok:true,superseded:true};await els['post-button'].listeners.click();assert.match(els.status.textContent,/新しい投稿/);
});
test('cached session and retry retains ID when both routes fail',async()=>{
 let succeeds=false;const {e,els,calls,session}=env({storage:{'wb-session':JSON.stringify({viewToken:'dummy',endpoint:'https://example.invalid/live'})},removeThrow:true,reply:()=>succeeds?{ok:true}:Promise.reject(Error('network'))});
 createLegacyPostApp(e);els.json.value=JSON.stringify(board);els.json.listeners.input();await els['post-button'].listeners.click();assert.match(els.status.textContent,/確認できません/);
 succeeds=true;await els['post-button'].listeners.click();assert.equal(calls[0].postId,calls.at(-1).postId);els.logout.listeners.click();
});
test('invalid login, missing config, delayed Google script, corrupt storage',async()=>{
 const a=env({endpoint:''});createLegacyPostApp(a.e);assert.match(a.els.status.textContent,/未設定/);
 const b=env({google:false,getThrow:true});createLegacyPostApp(b.e);assert.ok(b.cap.timer);
 b.e.window.google={accounts:{id:{initialize(){},renderButton(){b.cap.ready=true}}}};b.cap.timer();assert.ok(b.cap.ready);
 const c=env({hash:'#magic=x',reply:()=>({ok:true,endpoint:'javascript:alert(1)',viewToken:'dummy'})});createLegacyPostApp(c.e);await flush();assert.match(c.els.status.textContent,/ログイン失敗/);assert.ok(c.cap.ready);
 const d=env({storage:{'wb-session':'invalid'}});createLegacyPostApp(d.e);assert.ok(d.cap.ready);
});

test('legacy credentials are erased without interrupting the saved viewing session',()=>{
 const a=env({storage:{'wb-session':JSON.stringify({credential:'old',adminToken:'old',endpoint:'https://example.invalid/live',viewToken:'vt'}),'wb-magic-credential':'old'}});
 createLegacyPostApp(a.e);assert.equal(a.calls.length,0);assert.equal(a.els.status.textContent,'ログイン済み');assert.equal(a.store.has('wb-magic-credential'),false);
 assert.deepEqual(JSON.parse(a.store.get('wb-session')),{endpoint:'https://example.invalid/live',viewToken:'vt'});
 const b=env({storage:{'wb-session':JSON.stringify({endpoint:'javascript:alert(1)',viewToken:'dummy'})}});createLegacyPostApp(b.e);assert.ok(b.cap.ready);
});
test('logout without the Google script still clears the shared session',()=>{
 const {e,els,store,cap}=env({google:false,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy',credential:'cred'}),'wb-magic-credential':'legacy'}});
 createLegacyPostApp(e);els.logout.listeners.click();
 assert.equal(store.has('wb-session'),false);assert.equal(store.has('wb-magic-credential'),false);assert.ok(cap.reload);
 e.window.google={accounts:{id:{disableAutoSelect(){throw Error();}}}};els.logout.listeners.click();
});

test('other-tab login and logout reflect immediately',async()=>{
 const {e,els,store,cap}=env();createLegacyPostApp(e);
 assert.equal(cap.ready,true);
 store.set('wb-session',JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt'}));
 e.window.listeners.storage({key:'wb-session'});
 assert.equal(els.status.textContent,'ログイン済み');assert.equal(els.logout.hidden,false);
 store.set('wb-session',JSON.stringify({endpoint:'javascript:alert(1)',viewToken:'vt'}));
 e.window.listeners.storage({key:'wb-session'});
 assert.equal(els.status.textContent,'ログイン済み');
 store.delete('wb-session');
 e.window.listeners.storage({key:'wb-session'});
 assert.equal(els.status.textContent,'ログアウトしました');assert.equal(els.logout.hidden,true);
});

test('edit URL loads the figure JSON into the editor and saving makes a new figure',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const id=await historyId(board);
 const edited={...board,objects:board.objects.map(o=>o.id==='d'?{...o,text:'edited'}:o)};
 const a=env({search:'?id='+id,href:'https://example.invalid/whiteboard/post/?id='+id,
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},
  crypto:{randomUUID:()=>'p1',subtle:globalThis.crypto.subtle},
  reply:b=>b.action==='history_get'?{ok:true,entry:{id,rev:'1',board}}:{ok:true}});
 createLegacyPostApp(a.e);await waitForEditor(a.els);
 assert.equal(a.calls[0].action,'history_get');assert.equal(a.calls[0].id,id);
 assert.deepEqual(JSON.parse(a.els.json.value),board);
 assert.match(a.els.status.textContent,/編集中/);
 assert.equal(a.cap.replaced,'/whiteboard/post/'+id);
 assert.equal(a.els['post-button'].disabled,false);
 a.els.json.value=JSON.stringify(edited);a.els.json.listeners.input();
 await a.els['post-button'].listeners.click();await flush();
 assert.equal(a.cap.replaced,'/whiteboard/post/'+await historyId(edited));
 const b=env({pathname:'/whiteboard/post/'+id,href:'https://example.invalid/whiteboard/post/'+id,
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},
  reply:()=>({ok:true,entry:{id:'0'.repeat(64),rev:'1',board}})});
 createLegacyPostApp(b.e);await flush();
 assert.equal(b.els.status.textContent,'図を取得できません');
});
test('edit URL falls back to a local copy when GAS has no editable entry',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const {createHistoryStore,makeEntry}=await import('../test-support/retired/history.mjs');
 const id=await historyId(board);
 const data=new Map();
 const request=result=>{const r={result};queueMicrotask(()=>r.onsuccess());return r;};
 const store={getAll:()=>request([...data.values()]),put:e=>{data.set(e.hash,e);return request(e.hash);},delete:h=>{data.delete(h);return request(undefined);}};
 const db={createObjectStore:()=>store,transaction:()=>({objectStore:()=>store})};
 const idb={open:()=>{const r={result:db};queueMicrotask(()=>{r.onupgradeneeded?.();r.onsuccess();});return r;}};
 await createHistoryStore(idb).add(makeEntry(board,'1',1));
 const a=env({pathname:'/whiteboard/post/'+id,href:'https://example.invalid/whiteboard/post/'+id,indexedDB:idb,
  crypto:{randomUUID:()=>'p1',subtle:globalThis.crypto.subtle},
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})}});
 createLegacyPostApp(a.e);for(let i=0;i<50&&!a.els.json.value;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(a.calls.length,1);assert.equal(a.calls[0].action,'history_get');
 assert.equal(a.els['history-save-panel'].hidden,true);
 assert.deepEqual(JSON.parse(a.els.json.value),board);
});

test('edit URL with local miss falls back to GAS; invalid id is ignored',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const id=await historyId(board);
 const data=new Map();
 const request=result=>{const r={result};queueMicrotask(()=>r.onsuccess());return r;};
 const store={getAll:()=>request([...data.values()]),put:e=>{data.set(e.hash,e);return request(e.hash);},delete:h=>{data.delete(h);return request(undefined);}};
 const db={createObjectStore:()=>store,transaction:()=>({objectStore:()=>store})};
 const idb={open:()=>{const r={result:db};queueMicrotask(()=>{r.onupgradeneeded?.();r.onsuccess();});return r;}};
 const a=env({pathname:'/whiteboard/post/'+id,href:'https://example.invalid/whiteboard/post/'+id,indexedDB:idb,
  crypto:{randomUUID:()=>'p1',subtle:globalThis.crypto.subtle},
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},
  reply:b=>b.action==='history_get'?{ok:true,entry:{id,rev:'1',board}}:{ok:true}});
 createLegacyPostApp(a.e);for(let i=0;i<50&&!a.els.json.value;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(a.calls[0].action,'history_get');
 assert.deepEqual(JSON.parse(a.els.json.value),board);
 const missing=env({pathname:'/whiteboard/post/'+id,indexedDB:idb,crypto:{randomUUID:()=>'p1',subtle:globalThis.crypto.subtle},
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},reply:()=>({ok:false})});
 createLegacyPostApp(missing.e);for(let i=0;i<50&&missing.els.status.textContent!=='図を取得できません';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(missing.els.status.textContent,'図を取得できません');
 const b=env({noSearch:true,search:'?id=not-a-hash',storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})}});
 createLegacyPostApp(b.e);await flush();
 assert.equal(b.calls.length,0);assert.equal(b.els.status.textContent,'ログイン済み');
});
test('insert checkbox posts to history without replacing the live figure',async()=>{
 const {e,els,calls}=env({storage:{'wb-session':JSON.stringify({viewToken:'dummy',endpoint:'https://example.invalid/live'})},reply:b=>b.action==='insert_history'?{ok:true,inserted:true}:{ok:true}});
 createLegacyPostApp(e);els.json.value=JSON.stringify(board);els.json.listeners.input();
 els['insert-history'].checked=true;
 await els['post-button'].listeners.click();
 assert.equal(calls.filter(x=>x.action==='insert_history').length,1);
 assert.equal(calls.filter(x=>x.action==='publish_view').length,0);
 assert.match(els.status.textContent,/履歴に差し込みました/);
});
test('insert falls back to GAS with status',async()=>{
 const {e,els}=env({storage:{'wb-session':JSON.stringify({viewToken:'dummy',endpoint:'https://example.invalid/live'})},reply:(()=>{let n=0;return b=>b.action==='insert_history'&&++n===1?Promise.reject(Error('network')):{ok:true,inserted:true};})()});
 // realtime and GAS share the reply stub; first insert call fails, second succeeds
 createLegacyPostApp(e);els.json.value=JSON.stringify(board);els.json.listeners.input();els['insert-history'].checked=true;
 await els['post-button'].listeners.click();
 assert.match(els.status.textContent,/履歴に差し込みました/);
});


test('only a verified shared entry can be edited in place, with conflict and retry handling',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const id=await historyId(board),next={...board,objects:[{...board.objects[3],text:'changed'}]},contentId=await historyId(next);
 let reply,updates=0;
 const a=env({pathname:'/whiteboard/post/'+id,href:'https://example.invalid/whiteboard/post/'+id,
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},crypto:{randomUUID:()=> 'p',subtle:globalThis.crypto.subtle},
  reply:b=>b.action==='history_get'?{ok:true,entry:{id,rev:'1',board},editable:true}:(updates++,reply)});
 createLegacyPostApp(a.e);
 await a.els['save-history'].listeners.click();assert.equal(updates,0);
 await waitForEditor(a.els);assert.equal(a.els['history-save-panel'].hidden,false);
 a.els.json.value=JSON.stringify(next);a.els.json.listeners.input();
 reply={ok:false,error:'history conflict'};await a.els['save-history'].listeners.click();assert.match(a.els.status.textContent,/先に保存/);
 reply={ok:true};await a.els['save-history'].listeners.click();assert.match(a.els.status.textContent,/保存内容を確認できません/);
 reply={ok:true,entry:{id,contentId:'f'.repeat(64)}};await a.els['save-history'].listeners.click();assert.match(a.els.status.textContent,/保存内容を確認できません/);
 reply={ok:true,entry:{id,contentId}};await a.els['save-history'].listeners.click();assert.match(a.els.status.textContent,/同じURLで履歴を保存しました/);
 assert.equal(a.calls.at(-1).id,id);assert.equal(a.calls.at(-1).expectedContentId,id);assert.equal(a.cap.replaced,undefined);
 reply={ok:true,entry:{id,contentId},pending:true};await a.els['save-history'].listeners.click();assert.equal(a.calls.at(-1).expectedContentId,contentId);assert.match(a.els.status.textContent,/GAS同期中/);
 assert.ok(a.calls.slice(1).every(c=>c.action==='history_update'));
 const unchanged=env({pathname:'/whiteboard/post/'+id,href:'https://example.invalid/whiteboard/post/'+id,
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},crypto:{randomUUID:()=> 'p',subtle:globalThis.crypto.subtle},
  reply:b=>b.action==='history_get'?{ok:true,entry:{id,rev:'1',board},editable:true}:{ok:true,entry:{id}}});
 createLegacyPostApp(unchanged.e);await waitForEditor(unchanged.els);await unchanged.els['save-history'].listeners.click();assert.match(unchanged.els.status.textContent,/同じURLで履歴を保存しました/);
});


test('new Pages keeps editing disabled when GAS does not advertise it, even for a previously edited URL',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const updated={...board,objects:[{...board.objects[3],text:'edited but disabled'}]};
 const id=await historyId(board),contentId=await historyId(updated);
 const a=env({pathname:'/whiteboard/post/'+id,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},
  crypto:{randomUUID:()=> 'p',subtle:globalThis.crypto.subtle},reply:()=>({ok:true,entry:{id,contentId,rev:'1',board:updated}})});
 createLegacyPostApp(a.e);await waitForEditor(a.els);
 assert.equal(a.els['history-save-panel'].hidden,true);assert.equal(a.els['save-history'].disabled,true);
 assert.equal(JSON.parse(a.els.json.value).objects[0].text,'edited but disabled');
 await a.els['save-history'].listeners.click();assert.equal(a.calls.length,1);
});


test('save same URL uses direct GAS backup after unavailable realtime response',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const id=await historyId(board);let updates=0;
 const a=env({pathname:'/whiteboard/post/'+id,href:'https://example.invalid/whiteboard/post/'+id,
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},crypto:{randomUUID:()=> 'p',subtle:globalThis.crypto.subtle},
  reply:b=>b.action==='history_get'?{ok:true,entry:{id,rev:'1',board},editable:true}:++updates===1?Promise.reject(Error('network')):{ok:true,entry:{id}}});
 createLegacyPostApp(a.e);await waitForEditor(a.els);await a.els['save-history'].listeners.click();
 assert.equal(a.els.status.textContent,'同じURLで履歴を保存しました');assert.equal(updates,2);
 assert.deepEqual(a.calls.at(-1),a.calls.at(-2));
});

// Normal post/editor entry points, not the dedicated staging screen.
test('production journal publishes and edits same stable URL with one exact operation and no legacy write',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const {historyId}=await import('../history-sync.mjs');
 const {createHash}=await import('node:crypto');
 const generation='a'.repeat(64),scope='b'.repeat(64),token='v'.repeat(40);
 let seq=0,digest='c'.repeat(64),rows=[];
 const operations=[];
 const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
 const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 async function reply(body){
  if(body.action==='transport_mode')return {ok:true,mode:'unified',generation,scope};
  assert.equal(body.generation,generation);
  if(body.action==='journal_read_view'){const last=rows.at(-1);return {ok:true,unified:true,generation,seq,digest,records:rows,latestId:last?.id??null,id:last?.id??null,contentId:last?.contentId??null,board:last?.board??null,displayCursor:0};}
  if(body.action==='history_get')return {ok:true,generation,seq,digest,entry:rows.find(r=>r.id===body.id)};
  if(body.action==='journal_apply'){
   const op=body.op;assert.equal(op.expectedSeq,seq);assert.equal(op.expectedDigest,digest);operations.push(op);
   const contentId=await historyId(op.board);
   if(op.type==='publish')rows=[...rows,{id:op.id,version:1,order:rows.length+1,contentId,board:op.board}];
   else if(op.type==='edit'){const old=rows.find(r=>r.id===op.id);assert.equal(op.expectedVersion,old.version);rows=rows.map(r=>r.id===op.id?{...r,version:r.version+1,contentId,board:op.board}:r);}
   else throw Error('unexpected operation');
   seq++;digest=hash({seq,rows});
   const receipt={opId:op.opId,id:op.id,seq,fingerprint:hash(stable(op)),evictedId:op.evictId??null};
   return {ok:true,generation,seq,digest,committedDigest:digest,receipt};
  }
  throw Error('legacy call '+body.action);
 }
 function setup(settings={}){
  const f=env({...settings,crypto:globalThis.crypto,reply,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:token}),...settings.storage}});
  f.e.negotiateTransport=negotiateProductionTransport;f.e.AbortSignal=globalThis.AbortSignal;
  f.e.window.navigator={locks:{request:async(key,opts,fn)=>fn({name:key})}};
  f.e.localStorage.getItem=k=>f.store.get(k)??null;
  return f;
 }
 const a=setup();createPostApp(a.e);
 a.els.json.value=JSON.stringify(board);a.els.json.listeners.input();
 for(let i=0;i<50&&a.els['post-button'].disabled;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(a.els['post-button'].disabled,false);
 await a.els['post-button'].listeners.click();
 assert.equal(operations.length,1);assert.equal(operations[0].type,'publish');const id=operations[0].id;
 assert.equal(a.cap.replaced,'/whiteboard/post/'+id);assert.notEqual(id,await historyId(board));
 assert.ok(![...a.store.keys()].some(k=>k.startsWith('wb-unified:')));
 const b=setup({pathname:'/whiteboard/post/'+id,href:'https://example.invalid/whiteboard/post/'+id,storage:Object.fromEntries(a.store)});
 createPostApp(b.e);await waitForEditor(b.els);assert.equal(b.els['save-history'].disabled,false);
 const edited={...board,objects:board.objects.map(o=>o.id==='d'?{...o,text:'changed'}:o)};
 b.els.json.value=JSON.stringify(edited);b.els.json.listeners.input();
 await b.els['save-history'].listeners.click();
 assert.equal(operations.length,2);assert.equal(operations[1].type,'edit');assert.equal(operations[1].id,id);assert.equal(rows.length,1);assert.equal(rows[0].version,2);
 assert.equal(rows[0].board.objects[3].text,'changed');
 assert.ok([...a.calls,...b.calls].every(x=>['transport_mode','journal_read_view','journal_apply','history_get'].includes(x.action)));
});

test('production legacy post requires both mode proofs and uses old publish only after authorization',async()=>{
 const {negotiateLegacyFixtureTransport}=await import('../transport-mode.mjs');
 const scope='c'.repeat(64),token='v'.repeat(40);
 const f=env({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:token})},reply:j=>j.action==='transport_mode'?{ok:true,mode:'legacy',generation:null,scope}:{ok:true,rev:'1'}});
 f.e.negotiateTransport=negotiateLegacyFixtureTransport;f.e.AbortSignal=globalThis.AbortSignal;f.e.localStorage.getItem=k=>f.store.get(k)??null;
 createLegacyPostApp(f.e);f.els.json.value=JSON.stringify(board);f.els.json.listeners.input();
 for(let i=0;i<50&&f.els['post-button'].disabled;i++)await new Promise(r=>setTimeout(r,10));
 await f.els['post-button'].listeners.click();assert.deepEqual(f.calls.map(j=>j.action),['transport_mode','transport_mode','publish_view']);
 assert.match(f.els.status.textContent,/通常配信/);
});
test('production post retries exact held operation, refuses conflicts, observes cross-tab pending and closes on pagehide',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const {historyId}=await import('../history-sync.mjs');
 const {createHash}=await import('node:crypto');
 const generation='a'.repeat(64),scope='b'.repeat(64),token='v'.repeat(40),digest='d'.repeat(64);
 let policy='writer stopped',seq=0,rows=[],retryDigest=digest;const ops=[];
 const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
 const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 const f=env({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:token})},reply:async j=>{
  if(j.action==='transport_mode')return {ok:true,mode:'unified',generation,scope};
  if(j.action==='journal_read_view'){const last=rows.at(-1);return {ok:true,unified:true,generation,seq,digest:retryDigest,records:rows,latestId:last?.id??null,id:last?.id??null,contentId:last?.contentId??null,board:last?.board??null,displayCursor:0};}
  if(j.action==='journal_apply'){ops.push(j.op);if(policy==='invalid receipt')return {ok:true,generation,seq:1,digest,committedDigest:digest,receipt:{}};if(policy)return {ok:false,error:policy};
   const op=j.op,contentId=await historyId(op.board);rows=[{id:op.id,version:1,order:1,contentId,board:op.board}];seq++;retryDigest=hash(rows);
   return {ok:true,generation,seq,digest:retryDigest,committedDigest:retryDigest,receipt:{opId:op.opId,id:op.id,seq,fingerprint:hash(stable(op)),evictedId:null}};
  }
  throw Error('unexpected '+j.action);
 }});
 f.e.negotiateTransport=negotiateProductionTransport;f.e.AbortSignal=globalThis.AbortSignal;f.e.localStorage.getItem=k=>f.store.get(k)??null;f.e.window.navigator={locks:{request:async(k,o,fn)=>fn({name:k})}};
 const app=createPostApp(f.e);f.els.json.value=JSON.stringify(board);f.els.json.listeners.input();
 for(let i=0;i<50&&f.els['post-button'].disabled;i++)await new Promise(r=>setTimeout(r,10));
 await f.els['journal-post-retry'].listeners.click();assert.equal(ops.length,0);
 await f.els['post-button'].listeners.click();assert.equal(ops.length,1);assert.equal(f.els['post-button'].disabled,true);assert.equal(f.els['journal-post-retry'].hidden,false);
 policy='invalid receipt';await f.els['journal-post-retry'].listeners.click();assert.match(f.els.status.textContent,/未確認/);assert.equal(ops.length,2);
 policy=null;await f.els['journal-post-retry'].listeners.click();assert.equal(ops.length,3);assert.deepEqual(ops[0],ops[1]);assert.deepEqual(ops[1],ops[2]);assert.equal(f.els['journal-post-retry'].hidden,true);
 policy='snapshot conflict';await f.els['post-button'].listeners.click();assert.equal(ops.length,4);
 await f.els['journal-post-retry'].listeners.click();assert.equal(ops.length,4);
 const pendingKey=[...f.store.keys()].find(k=>k.startsWith('wb-unified:'));assert.ok(pendingKey);f.e.window.listeners.storage({key:pendingKey});
 f.store.set(pendingKey,'corrupt');f.e.window.listeners.storage({key:pendingKey});assert.equal(f.els['post-button'].disabled,true);
 f.e.window.listeners.pagehide();assert.equal(app.canReload(),false);await f.els['post-button'].listeners.click();assert.equal(ops.length,4);
});


test('production post rejects unknown proof and late login result; failed migration index is read-only',async()=>{
 const token='v'.repeat(40),generation='a'.repeat(64),scope='b'.repeat(64),session={endpoint:'https://example.invalid/live',viewToken:token};
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const f=env({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)}});
 f.e.negotiateTransport=async()=>({mode:'unexpected'});f.e.AbortSignal=globalThis.AbortSignal;createPostApp(f.e);await flush();
 assert.match(f.els.status.textContent,/停止/);assert.equal(f.els['post-button'].disabled,true);assert.equal(f.calls.length,0);
 const stale=env({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)}});let release;
 stale.e.negotiateTransport=()=>new Promise(r=>release=r);stale.e.AbortSignal=globalThis.AbortSignal;
 createPostApp(stale.e);stale.els.logout.listeners.click();release({mode:'legacy'});await flush();
 assert.ok(stale.cap.reload);assert.equal(stale.calls.length,0);
 const old=env({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)},reply:j=>j.action==='transport_mode'?{ok:true,mode:'unified',generation,scope}:{ok:true,unified:true,generation,seq:0,digest:'c'.repeat(64),records:[],latestId:null,id:null,board:null,displayCursor:0}});
 old.e.negotiateTransport=negotiateProductionTransport;old.e.AbortSignal=globalThis.AbortSignal;old.e.localStorage.getItem=k=>old.store.get(k)??null;old.e.window.navigator={locks:{request:async(k,o,fn)=>fn({name:k})}};
 old.e.window.addEventListener=(key,fn)=>{const prev=old.e.window.listeners[key];old.e.window.listeners[key]=prev?event=>{prev(event);fn(event);}:fn;};
 old.e.indexedDB={open(){const req={error:Error('broken')};queueMicrotask(()=>req.onerror());return req;}};
 createPostApp(old.e);await flush();for(let i=0;i<50&&!old.els.status.textContent?.includes('閲覧のみ');i++)await new Promise(r=>setTimeout(r,10));
 assert.match(old.els.status.textContent,/閲覧のみ/);assert.equal(old.els['post-button'].disabled,true);
 old.store.delete('wb-session');old.e.window.listeners.storage({key:'wb-session'});await flush();assert.equal(old.els.logout.hidden,true);
});
test('full journal posting requires explicit oldest eviction and insert remains a distinct operation',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');const {historyId}=await import('../history-sync.mjs');
 const token='v'.repeat(40),generation='a'.repeat(64),scope='b'.repeat(64),id=n=>n.toString(16).padStart(64,'0'),contentId=await historyId(board);
 const rows=Array.from({length:20},(_,i)=>({id:id(i+1),contentId,version:1,order:i+1,board}));let records=rows,approval=false,seq=1,headDigest='c'.repeat(64);
 const f=env({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:token})},
 reply:j=>j.action==='transport_mode'?{ok:true,mode:'unified',generation,scope}:j.action==='journal_read_view'?{ok:true,unified:true,generation,seq,digest:headDigest,records,latestId:records.at(-1).id,id:records.at(-1).id,contentId,board,displayCursor:0}:{ok:false,error:'snapshot conflict'}});
 f.e.negotiateTransport=negotiateProductionTransport;f.e.AbortSignal=globalThis.AbortSignal;f.e.localStorage.getItem=k=>f.store.get(k)??null;f.e.window.navigator={locks:{request:async(k,o,fn)=>fn({name:k})}};f.e.window.confirm=()=>approval;
 createPostApp(f.e);f.els.json.value=JSON.stringify(board);f.els.json.listeners.input();
 for(let i=0;i<50&&f.els['post-button'].disabled;i++)await new Promise(r=>setTimeout(r,10));
 await f.els['post-button'].listeners.click();assert.match(f.els.status.textContent,/取り消/);assert.ok(!f.calls.some(j=>j.action==='journal_apply'));
 // Reduce fixture count before an explicitly requested insertion; the
 // simulator refuses the edit, so no authoritative state is changed.
 records=rows.slice(0,19);seq=2;headDigest='d'.repeat(64);f.els['insert-history'].checked=true;await f.els['post-button'].listeners.click();
 assert.equal(f.calls.find(j=>j.action==='journal_apply').op.type,'insert');assert.match(f.els.status.textContent,/競合/);
});
test('production post ignores a late legacy publication after logout',async()=>{
 const {negotiateLegacyFixtureTransport}=await import('../transport-mode.mjs');const token='v'.repeat(40),scope='c'.repeat(64),session={endpoint:'https://example.invalid/live',viewToken:token};
 let release,started;const gate=new Promise(r=>release=r),entered=new Promise(r=>started=r);
 const f=env({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)},reply:async j=>{if(j.action==='transport_mode')return {ok:true,mode:'legacy',generation:null,scope};started();await gate;return {ok:true,rev:'1'};}});
 f.e.negotiateTransport=negotiateLegacyFixtureTransport;f.e.AbortSignal=globalThis.AbortSignal;f.e.localStorage.getItem=k=>f.store.get(k)??null;
 const app=createLegacyPostApp(f.e);f.els.json.value=JSON.stringify(board);f.els.json.listeners.input();
 for(let i=0;i<50&&f.els['post-button'].disabled;i++)await new Promise(r=>setTimeout(r,10));
 const work=f.els['post-button'].listeners.click();await entered;f.els.logout.listeners.click();release();await work;
 assert.equal(f.cap.replaced,undefined);assert.equal(f.els['post-button'].disabled,true);assert.equal(app.canReload(),false);
});


test('journal post holds unsubmitted JSON safely on return to baseline, local quota error and reopen with exact pending',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const token='v'.repeat(40),generation='a'.repeat(64),scope='b'.repeat(64),session={endpoint:'https://example.invalid/live',viewToken:token};
 let policy='writer stopped';
 const reply=j=>j.action==='transport_mode'?{ok:true,mode:'unified',generation,scope}:j.action==='journal_read_view'?{ok:true,unified:true,generation,seq:0,digest:'c'.repeat(64),records:[],latestId:null,id:null,board:null,displayCursor:0}: {ok:false,error:policy};
 function setup(storage={}){
  const f=env({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session),...storage},reply});
  f.e.negotiateTransport=negotiateProductionTransport;f.e.AbortSignal=globalThis.AbortSignal;f.e.window.navigator={locks:{request:async(k,o,fn)=>fn({name:k})}};f.e.localStorage.getItem=k=>f.store.get(k)??null;
  let fail=false,failRemove=false;
  f.e.localStorage.setItem=(k,v)=>{if(fail&&k.startsWith('wb-journal-input:'))throw Error('quota');f.store.set(k,v);};
  f.e.localStorage.removeItem=k=>{if(failRemove&&k.startsWith('wb-journal-input:'))throw Error('cleanup');f.store.delete(k);};
  return {f,fail:v=>fail=v,failRemove:v=>failRemove=v};
 }
 const {f,fail,failRemove}=setup();createPostApp(f.e);
 for(let i=0;i<50&&!f.els.status.textContent?.includes('ログイン済み');i++)await new Promise(r=>setTimeout(r,10));
 fail(true);f.els.json.value=JSON.stringify(board);f.els.json.listeners.input();assert.match(f.els.status.textContent,/端末下書き/);
 fail(false);f.els.json.listeners.input();assert.ok([...f.store.keys()].some(k=>k.startsWith('wb-journal-input:')));
 f.els.json.value='';f.els.json.listeners.input();assert.ok(![...f.store.keys()].some(k=>k.startsWith('wb-journal-input:')));
 f.els.json.value=JSON.stringify(board);f.els.json.listeners.input();failRemove(true);
 await f.els['post-button'].listeners.click();
 assert.ok([...f.store.keys()].some(k=>k.startsWith('wb-journal-input:')));assert.ok([...f.store.keys()].some(k=>k.startsWith('wb-unified:')));
 const reopened=setup(Object.fromEntries(f.store)).f;createPostApp(reopened.e);
 for(let i=0;i<50&&!reopened.els.status.textContent?.includes('下書きの同期');i++)await new Promise(r=>setTimeout(r,10));
 assert.match(reopened.els.status.textContent,/下書きの同期/);assert.equal(reopened.els['post-button'].disabled,true);
 assert.equal(reopened.calls.filter(j=>j.action==='journal_apply').length,0);
});
test('legacy edit fetch and update response after logout cannot change the current input or saved URL',async()=>{
 const {negotiateLegacyFixtureTransport}=await import('../transport-mode.mjs');const {historyId}=await import('../history-sync.mjs');
 const token='v'.repeat(40),scope='c'.repeat(64),session={endpoint:'https://example.invalid/live',viewToken:token};
 const id=await historyId(board);
 for(const delayed of ['history_get','history_update']){
  let release,started;const gate=new Promise(r=>release=r),entered=new Promise(r=>started=r);
  const f=env({pathname:'/whiteboard/post/'+id,href:'https://example.invalid/whiteboard/post/'+id,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)},reply:async j=>{
   if(j.action==='transport_mode')return {ok:true,mode:'legacy',generation:null,scope};
   if(j.action===delayed){started();await gate;}
   if(j.action==='history_get')return {ok:true,editable:true,entry:{id,rev:'1',board}};
   if(j.action==='history_update')return {ok:true,entry:{id,rev:'1',board:j.board,contentId:await historyId(j.board)}};
   throw Error('unexpected '+j.action);
  }});
  f.e.negotiateTransport=negotiateLegacyFixtureTransport;f.e.AbortSignal=globalThis.AbortSignal;f.e.localStorage.getItem=k=>f.store.get(k)??null;
  createLegacyPostApp(f.e);
  let work;
  if(delayed==='history_update'){await waitForEditor(f.els);f.els.json.value=JSON.stringify({...board,objects:board.objects.map(o=>o.id==='d'?{...o,text:'edit'}:o)});f.els.json.listeners.input();work=f.els['save-history'].listeners.click();}
  await entered;f.els.logout.listeners.click();release();if(work)await work;await flush();
  assert.equal(f.els['post-button'].disabled,true);assert.ok(f.cap.reload);
  if(delayed==='history_get')assert.equal(f.els.json.value,undefined);
 }
});


test('journal post refuses outstanding legacy draft; logout during draft-index read never starts journal network',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const token='v'.repeat(40),generation='a'.repeat(64),scope='b'.repeat(64),session={endpoint:'https://example.invalid/live',viewToken:token};
 function setup(){
  const f=env({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)},reply:j=>j.action==='transport_mode'?{ok:true,mode:'unified',generation,scope}:{ok:true,unified:true,generation,seq:0,digest:'c'.repeat(64),records:[],latestId:null,id:null,board:null,displayCursor:0}});
  f.e.negotiateTransport=negotiateProductionTransport;f.e.AbortSignal=globalThis.AbortSignal;f.e.localStorage.getItem=k=>f.store.get(k)??null;f.e.window.navigator={locks:{request:async(k,o,fn)=>fn({name:k})}};
  let request,entered;const ready=new Promise(r=>entered=r);
  f.e.indexedDB={open(){request={};entered();return request;}};
  const resolve=()=>{request.result={transaction:()=>({objectStore:()=>({getAll:()=>{const r={result:[{id:'old',steps:[{board}]}]};queueMicrotask(()=>r.onsuccess());return r;}})})};request.onsuccess();};
  return {f,ready,resolve};
 }
 const first=setup();createPostApp(first.f.e);await first.ready;first.resolve();
 for(let i=0;i<50&&!first.f.els.status.textContent?.includes('閲覧のみ');i++)await new Promise(r=>setTimeout(r,10));
 assert.match(first.f.els.status.textContent,/閲覧のみ/);assert.equal(first.f.els['post-button'].disabled,true);
 const stale=setup();createPostApp(stale.f.e);await stale.ready;stale.f.els.logout.listeners.click();stale.resolve();await flush();
 assert.ok(stale.f.cap.reload);assert.ok(!stale.f.calls.some(j=>j.action==='journal_read_view'));
});


test('logout while exact receipt acknowledgment waits for the other-tab lock never updates old post or editor URL',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const {historyId}=await import('../history-sync.mjs');const {createHash}=await import('node:crypto');
 const generation='a'.repeat(64),scope='b'.repeat(64),token='v'.repeat(40),id='1'.repeat(64);
 const stable=x=>Array.isArray(x)?x.map(stable):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,stable(x[k])])):x;
 const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 for(const type of ['publish','edit']){
  let rows=type==='edit'?[{id,version:1,order:1,contentId:await historyId(board),board}]:[],seq=0,digest='c'.repeat(64),lockCount=0,release,entered;
  const wait=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
  const url='https://example.invalid/whiteboard/post/'+(type==='edit'?id:'');
  const f=env({pathname:new URL(url).pathname,href:url,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:token})},reply:async j=>{
   if(j.action==='transport_mode')return {ok:true,mode:'unified',generation,scope};
   if(j.action==='journal_read_view'){const last=rows.at(-1);return {ok:true,unified:true,generation,seq,digest,records:rows,latestId:last?.id??null,id:last?.id??null,contentId:last?.contentId??null,board:last?.board??null,displayCursor:0};}
   if(j.action==='history_get')return {ok:true,generation,seq,digest,entry:rows.find(r=>r.id===j.id)};
   if(j.action==='journal_apply'){const op=j.op,contentId=await historyId(op.board);rows=[{id:op.id,version:type==='edit'?2:1,order:1,contentId,board:op.board}];seq++;digest=hash(rows);return {ok:true,generation,seq,digest,committedDigest:digest,receipt:{opId:op.opId,id:op.id,seq,fingerprint:hash(stable(op)),evictedId:null}};}
   throw Error('unexpected '+j.action);
  }});
  f.e.negotiateTransport=negotiateProductionTransport;f.e.AbortSignal=globalThis.AbortSignal;f.e.localStorage.getItem=k=>f.store.get(k)??null;
  f.e.window.navigator={locks:{request:async(k,o,fn)=>{lockCount++;if(lockCount===2){entered();await gate;}return fn({name:k});}}};
  createPostApp(f.e);
  if(type==='edit')await waitForEditor(f.els);
  f.els.json.value=JSON.stringify({...board,objects:board.objects.map(o=>o.id==='d'?{...o,text:'late'}:o)});f.els.json.listeners.input();
  for(let i=0;i<50&&f.els['post-button'].disabled;i++)await new Promise(r=>setTimeout(r,10));
  const work=f.els[type==='edit'?'save-history':'post-button'].listeners.click();await wait;
  f.els.logout.listeners.click();release();await work;
  assert.ok(f.cap.reload);assert.equal(f.els['post-button'].disabled,true);assert.equal(f.cap.replaced,undefined);
  assert.equal(f.calls.filter(j=>j.action==='journal_apply').length,1);
 }
});

test('unified-only normal post supports Google sign-in, failure, query ID, exact edit refusal and local input validation',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const generation='a'.repeat(64),scope='b'.repeat(64),token='v'.repeat(40),id='1'.repeat(64),contentId=await historyId(board);
 const session={endpoint:'https://example.invalid/live',viewToken:token};
 function setup(settings={}){
  let failure=true,denied=true;
  const f=env({...settings,crypto:globalThis.crypto,reply:async body=>{
   if(body.action==='auth'){if(failure)throw Error('login failure');return {ok:true,...session};}
   if(body.action==='transport_mode')return {ok:true,mode:'unified',generation,scope};
   if(body.action==='journal_read_view')return {ok:true,unified:true,generation,seq:1,digest:'c'.repeat(64),records:[{id,contentId,version:1,order:1,board}],latestId:id,id,contentId,board,displayCursor:0};
   if(body.action==='history_get')return denied?{ok:false,error:'not found'}:{ok:true,generation,seq:1,digest:'c'.repeat(64),entry:{id,contentId,version:1,order:1,board}};
   if(body.action==='journal_apply')return {ok:true,generation,seq:2,digest:'invalid'};
   throw Error('unexpected action '+body.action);
  }});
  f.e.AbortSignal=globalThis.AbortSignal;f.e.localStorage.getItem=k=>f.store.get(k)??null;f.e.window.navigator={locks:{request:async(k,o,fn)=>fn({name:k})}};
  return {f,allow(){failure=false;denied=false;},denyHistory(){denied=true;}};
 }
 const missing=setup({endpoint:'',noSearch:true});createPostApp(missing.f.e);assert.equal(missing.f.els.status.textContent,'認証未設定');
 const a=setup({search:'?id='+id,href:'https://example.invalid/whiteboard/post/?id='+id});
 const app=createPostApp(a.f.e);await app.authenticate({credential:'bad'});assert.equal(a.f.els.status.textContent,'ログイン失敗');
 a.allow();a.denyHistory();await a.f.cap.login({credential:'good'});await flush();
 assert.match(a.f.els.status.textContent,/図を取得できません/);assert.equal(a.f.els['save-history'].disabled,true);
 assert.match(a.f.cap.replaced,new RegExp(id+'$'));
 await a.f.els['save-history'].listeners.click();assert.ok(!a.f.calls.some(x=>x.action==='journal_apply'));
 const b=setup({pathname:'/whiteboard/post/'+id,href:'https://example.invalid/whiteboard/post/'+id,storage:{'wb-session':JSON.stringify(session)}});
 b.allow();const editor=createPostApp(b.f.e);await waitForEditor(b.f.els);assert.equal(b.f.els['save-history'].disabled,false);
 b.f.els.json.value='broken';editor.validate();assert.ok(!editor.canReload());assert.equal(b.f.els['save-history'].disabled,true);
 b.f.els.json.value=JSON.stringify(board);editor.validate();editor.refresh();
 await b.f.els['save-history'].listeners.click();assert.ok(b.f.calls.some(x=>x.action==='journal_apply'));assert.match(b.f.els.status.textContent,/履歴を保存できません/);
 const c=setup({storage:{'wb-session':JSON.stringify(session)}});c.allow();const poster=createPostApp(c.f.e);
 c.f.els.json.value=JSON.stringify(board);poster.validate();for(let i=0;i<50&&c.f.els['post-button'].disabled;i++)await new Promise(r=>setTimeout(r,10));
 await c.f.els['post-button'].listeners.click();assert.match(c.f.els.status.textContent,/投稿結果を確認できません/);assert.ok([...c.f.store.keys()].some(k=>k.startsWith('wb-unified:')));
});

test('v2 preview uses the common Canvas renderer at time zero, and catches decode/render errors',async()=>{
 const {e}=env(),holder=e.document.getElementById('preview');
 const calls=[];
 e.document.createElement=()=>({style:{},setAttribute(k,v){this[k]=v;},getContext(){
  return new Proxy({},{get(_target,key){return (...args)=>{calls.push([key,...args]);};}});
 }});
 const v2={schema:2,demo:true,objects:[{id:'a',type:'ellipse',x:1,y:2,w:30,h:20,color:'#abcdef',animation:{durationMs:100,keyframes:[{t:0,translateX:5},{t:100,translateX:50}]}}]};
 await renderPreview(e.document,holder,v2);
 assert.equal(holder.children[0].width,1200);assert.ok(calls.some(x=>x[0]==='ellipse'));
 assert.deepEqual(calls.find(x=>x[0]==='translate'),['translate',21,12]);
 e.document.createElement=()=>({style:{},setAttribute(k,v){this[k]=v;},getContext(){return null;}});
 await renderPreview(e.document,holder,v2);assert.equal(holder.children[0]['aria-label'],'プレビュー不可');
});
