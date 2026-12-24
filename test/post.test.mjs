import test from 'node:test';import assert from 'node:assert/strict';import {createPostApp,renderPreview} from '../post.mjs';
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
 const {e,els,store,calls,cap}=env();const app=createPostApp(e);els.json.value=JSON.stringify(board);app.validate();assert.match(els.status.textContent,/ログインしてください/);assert.equal(els['post-button'].disabled,true);assert.equal(cap.ready,true);
 await cap.login({credential:'cred'});await flush();assert.equal(JSON.parse(store.get('wb-session')).credential,undefined);
 els.json.value='broken';app.validate();assert.equal(els['post-button'].disabled,true);
 els.json.value=JSON.stringify(board);els.json.listeners.input();assert.equal(els['post-button'].disabled,false);
 const p=els['post-button'].listeners.click();await els['post-button'].listeners.click();await p;assert.equal(calls.filter(x=>x.action==='publish_view').length,1);assert.match(els.status.textContent,/通常配信/);
 els.logout.listeners.click();assert.ok(cap.reload);assert.ok(cap.logout);assert.ok(!store.has('wb-session'));assert.ok(!store.has('wb-magic-credential'));
});
test('magic session, fallback and superseded',async()=>{
 const states={};const {e,els,calls,cap}=env({hash:'#magic=dummy',setThrow:true,reply:b=>b.action==='magic'?{ok:true,viewToken:'dummy',endpoint:'https://example.invalid/live'}:b.action==='publish_view'?states.result??Promise.reject(Error('network')):{ok:true,queued:true}});
 createPostApp(e);await flush();assert.ok(cap.replaced);
 els.json.value=JSON.stringify(board);els.json.listeners.input();await els['post-button'].listeners.click();assert.match(els.status.textContent,/GASに保存/);
 assert.equal(calls[1].postId,calls[2].postId);
 states.result={ok:true,superseded:true};await els['post-button'].listeners.click();assert.match(els.status.textContent,/新しい投稿/);
});
test('cached session and retry retains ID when both routes fail',async()=>{
 let succeeds=false;const {e,els,calls,session}=env({storage:{'wb-session':JSON.stringify({viewToken:'dummy',endpoint:'https://example.invalid/live'})},removeThrow:true,reply:()=>succeeds?{ok:true}:Promise.reject(Error('network'))});
 createPostApp(e);els.json.value=JSON.stringify(board);els.json.listeners.input();await els['post-button'].listeners.click();assert.match(els.status.textContent,/確認できません/);
 succeeds=true;await els['post-button'].listeners.click();assert.equal(calls[0].postId,calls.at(-1).postId);els.logout.listeners.click();
});
test('invalid login, missing config, delayed Google script, corrupt storage',async()=>{
 const a=env({endpoint:''});createPostApp(a.e);assert.match(a.els.status.textContent,/未設定/);
 const b=env({google:false,getThrow:true});createPostApp(b.e);assert.ok(b.cap.timer);
 b.e.window.google={accounts:{id:{initialize(){},renderButton(){b.cap.ready=true}}}};b.cap.timer();assert.ok(b.cap.ready);
 const c=env({hash:'#magic=x',reply:()=>({ok:true,endpoint:'javascript:alert(1)',viewToken:'dummy'})});createPostApp(c.e);await flush();assert.match(c.els.status.textContent,/ログイン失敗/);assert.ok(c.cap.ready);
 const d=env({storage:{'wb-session':'invalid'}});createPostApp(d.e);assert.ok(d.cap.ready);
});

test('legacy credentials are erased without interrupting the saved viewing session',()=>{
 const a=env({storage:{'wb-session':JSON.stringify({credential:'old',adminToken:'old',endpoint:'https://example.invalid/live',viewToken:'vt'}),'wb-magic-credential':'old'}});
 createPostApp(a.e);assert.equal(a.calls.length,0);assert.equal(a.els.status.textContent,'ログイン済み');assert.equal(a.store.has('wb-magic-credential'),false);
 assert.deepEqual(JSON.parse(a.store.get('wb-session')),{endpoint:'https://example.invalid/live',viewToken:'vt'});
 const b=env({storage:{'wb-session':JSON.stringify({endpoint:'javascript:alert(1)',viewToken:'dummy'})}});createPostApp(b.e);assert.ok(b.cap.ready);
});
test('logout without the Google script still clears the shared session',()=>{
 const {e,els,store,cap}=env({google:false,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy',credential:'cred'}),'wb-magic-credential':'legacy'}});
 createPostApp(e);els.logout.listeners.click();
 assert.equal(store.has('wb-session'),false);assert.equal(store.has('wb-magic-credential'),false);assert.ok(cap.reload);
 e.window.google={accounts:{id:{disableAutoSelect(){throw Error();}}}};els.logout.listeners.click();
});

test('other-tab login and logout reflect immediately',async()=>{
 const {e,els,store,cap}=env();createPostApp(e);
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
 createPostApp(a.e);await waitForEditor(a.els);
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
 createPostApp(b.e);await flush();
 assert.equal(b.els.status.textContent,'図を取得できません');
});
test('edit URL falls back to a local copy when GAS has no editable entry',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const {createHistoryStore,makeEntry}=await import('../history.mjs');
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
 createPostApp(a.e);for(let i=0;i<50&&!a.els.json.value;i++)await new Promise(r=>setTimeout(r,10));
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
 createPostApp(a.e);for(let i=0;i<50&&!a.els.json.value;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(a.calls[0].action,'history_get');
 assert.deepEqual(JSON.parse(a.els.json.value),board);
 const missing=env({pathname:'/whiteboard/post/'+id,indexedDB:idb,crypto:{randomUUID:()=>'p1',subtle:globalThis.crypto.subtle},
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},reply:()=>({ok:false})});
 createPostApp(missing.e);for(let i=0;i<50&&missing.els.status.textContent!=='図を取得できません';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(missing.els.status.textContent,'図を取得できません');
 const b=env({noSearch:true,search:'?id=not-a-hash',storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})}});
 createPostApp(b.e);await flush();
 assert.equal(b.calls.length,0);assert.equal(b.els.status.textContent,'ログイン済み');
});
test('insert checkbox posts to history without replacing the live figure',async()=>{
 const {e,els,calls}=env({storage:{'wb-session':JSON.stringify({viewToken:'dummy',endpoint:'https://example.invalid/live'})},reply:b=>b.action==='insert_history'?{ok:true,inserted:true}:{ok:true}});
 createPostApp(e);els.json.value=JSON.stringify(board);els.json.listeners.input();
 els['insert-history'].checked=true;
 await els['post-button'].listeners.click();
 assert.equal(calls.filter(x=>x.action==='insert_history').length,1);
 assert.equal(calls.filter(x=>x.action==='publish_view').length,0);
 assert.match(els.status.textContent,/履歴に差し込みました/);
});
test('insert falls back to GAS with status',async()=>{
 const {e,els}=env({storage:{'wb-session':JSON.stringify({viewToken:'dummy',endpoint:'https://example.invalid/live'})},reply:(()=>{let n=0;return b=>b.action==='insert_history'&&++n===1?Promise.reject(Error('network')):{ok:true,inserted:true};})()});
 // realtime and GAS share the reply stub; first insert call fails, second succeeds
 createPostApp(e);els.json.value=JSON.stringify(board);els.json.listeners.input();els['insert-history'].checked=true;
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
 createPostApp(a.e);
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
 createPostApp(unchanged.e);await waitForEditor(unchanged.els);await unchanged.els['save-history'].listeners.click();assert.match(unchanged.els.status.textContent,/同じURLで履歴を保存しました/);
});


test('new Pages keeps editing disabled when GAS does not advertise it, even for a previously edited URL',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const updated={...board,objects:[{...board.objects[3],text:'edited but disabled'}]};
 const id=await historyId(board),contentId=await historyId(updated);
 const a=env({pathname:'/whiteboard/post/'+id,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'dummy'})},
  crypto:{randomUUID:()=> 'p',subtle:globalThis.crypto.subtle},reply:()=>({ok:true,entry:{id,contentId,rev:'1',board:updated}})});
 createPostApp(a.e);await waitForEditor(a.els);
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
 createPostApp(a.e);await waitForEditor(a.els);await a.els['save-history'].listeners.click();
 assert.equal(a.els.status.textContent,'同じURLで履歴を保存しました');assert.equal(updates,2);
 assert.deepEqual(a.calls.at(-1),a.calls.at(-2));
});
