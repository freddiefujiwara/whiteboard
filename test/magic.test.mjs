import test from 'node:test';import assert from 'node:assert/strict';import {createMagicAdmin} from '../magic.mjs';
function env(opts={}){
 const els={},calls=[],cap={},token='f'.repeat(64),state={token:opts.empty?null:token};
 const document={getElementById:id=>els[id]??={listeners:{},addEventListener(k,v){this.listeners[k]=v;}}};
 const google={accounts:{id:{initialize(o){cap.login=o.callback;},renderButton(){cap.ready=true;}}}};
 const window={BOARD_ENDPOINT:opts.endpoint??'https://example.invalid/gas',GOOGLE_CLIENT_ID:'client',google:opts.delay?null:google,confirm:()=>opts.yes!==false,listeners:{},addEventListener(k,f){this.listeners[k]=f;}};
 const e={document,window,location:{href:'https://example.invalid/whiteboard/magic/'+(opts.hash??''),hash:opts.noHash?undefined:(opts.hash??'')},...(opts.noHistory?{}:{history:{replaceState:(a,b,u)=>{cap.replaced=u;}}}),fetch:async(u,o)=>{
  const b=JSON.parse(o.body);calls.push(b);
  if(b.action==='magic')return {ok:true,status:200,json:async()=>opts.magicFail?{ok:false,error:'forbidden'}:{ok:true,endpoint:'https://example.invalid/live',viewToken:'vt'}};
  if(b.action==='magic_admin_status'&&opts.deferAdmin&&calls.length===1)await new Promise(r=>cap.unblock=r);
  if(b.action==='auth')return {ok:true,status:200,json:async()=>opts.fail?{ok:false,error:'forbidden'}:{ok:true,endpoint:'https://example.invalid/live',viewToken:'vt',admin:true,adminToken:'at'}};
  if(opts.fail||b.action==='magic_admin_'+opts.failAction)return {ok:true,status:200,json:async()=>({ok:false,error:'forbidden'})};
  if(b.action==='magic_admin_revoke')state.token=null;
  if(b.action==='magic_admin_issue'||b.action==='magic_admin_rotate')state.token=b.newToken;
  return {ok:true,status:200,json:async()=>opts.invalid?{ok:true,active:true,token:'x'}:{ok:true,active:!!state.token,token:state.token}};
 },AbortSignal:{timeout:x=>x},crypto:{getRandomValues:b=>b.fill(7)},navigator:{clipboard:{writeText:async x=>{if(opts.clipFail)throw Error();cap.clip=x;}}},setTimeout:f=>cap.timer=f};
 const store=new Map(Object.entries(opts.storage||{}));
 e.localStorage=opts.storageThrow?{getItem(){throw Error();},setItem(){throw Error();},removeItem(){throw Error();}}:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 return {e,els,calls,cap,token,state,google,store};
}
test('Google auth only, one link for display and posting, explicit rotation and revoke',async()=>{
 const {e,els,calls,cap,token,store}=env();const app=createMagicAdmin(e);
 assert.equal(els.management.hidden,true);assert.equal(els.rotate.disabled,true);
 await app.copy();await app.mutate('revoke');await app.authenticate({});assert.equal(calls.length,0);
 await cap.login({credential:'google'});
 assert.equal(els.management.hidden,false);assert.equal(els.issue.disabled,true);assert.equal(JSON.parse(store.get('wb-session')).adminToken,'at');assert.equal(JSON.parse(store.get('wb-session')).viewToken,'vt');assert.equal(store.has('wb-magic-credential'),false);
 await els['copy-link'].listeners.click();assert.equal(cap.clip,'https://example.invalid/whiteboard/#magic='+token);
 await app.mutate('issue');assert.equal(calls.length,2);
 await els.rotate.listeners.click();assert.equal(calls.at(-1).expectedToken,token);assert.equal(calls.at(-1).newToken,'07'.repeat(32));
 await els.revoke.listeners.click();assert.equal(calls.at(-1).action,'magic_admin_revoke');assert.equal(els.issue.disabled,false);
 await app.mutate('rotate');assert.equal(calls.length,4);
 await els.issue.listeners.click();assert.equal(calls.at(-1).expectedToken,null);assert.equal(els.state.textContent,'発行済み');
 els.logout.listeners.click();assert.equal(els.management.hidden,true);assert.equal(store.has('wb-session'),false);assert.equal(store.has('wb-magic-credential'),false);
});
test('confirms destructive actions, rejects login failures and handles browser/API errors',async()=>{
 const a=env({yes:false,clipFail:true});const app=createMagicAdmin(a.e);await a.cap.login({credential:'x'});
 await app.mutate('rotate');await app.mutate('revoke');assert.equal(a.calls.length,2);
 await app.copy();assert.equal(a.els.status.textContent,'コピーできませんでした');
 const b=env({fail:true});createMagicAdmin(b.e);await b.cap.login({credential:'x'});assert.equal(b.els.management.hidden,true);
 const c=env({failAction:'rotate'});createMagicAdmin(c.e);await c.cap.login({credential:'x'});await c.els.rotate.listeners.click();assert.match(c.els.status.textContent,/結果を確認できません/);assert.equal(c.els.management.hidden,true);
 const d=env({invalid:true});createMagicAdmin(d.e);await d.cap.login({credential:'x'});assert.equal(d.els.management.hidden,true);
 const f=env({endpoint:''});createMagicAdmin(f.e);assert.equal(f.els.status.textContent,'認証未設定');
 const g=env({delay:true,empty:true});createMagicAdmin(g.e);assert.ok(g.cap.timer);g.e.window.google=g.google;g.cap.timer();await g.cap.login({credential:'x'});assert.equal(g.els.state.textContent,'未発行');
});
test('busy prevents another action, copy or login, but logout takes effect immediately',async()=>{
 const {e,els,cap,calls}=env();let unblock;
 const original=e.fetch;e.fetch=async (...args)=>{if(JSON.parse(args[1].body).action==='magic_admin_rotate')await new Promise(r=>unblock=r);return original(...args)};
 const app=createMagicAdmin(e);await cap.login({credential:'x'});
 const p=app.mutate('rotate');await app.mutate('revoke');await app.copy();await app.authenticate({credential:'y'});els.logout.listeners.click();
 assert.equal(calls.length,2);assert.equal(els.management.hidden,true);unblock();await p;assert.equal(calls.length,3);assert.equal(els.management.hidden,true);
});

test('restores saved admin session on reload, clears it when expired',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 const a=env({storage:{'wb-magic-credential':'saved'}});createMagicAdmin(a.e);await tick();
 assert.equal(a.els.management.hidden,false);assert.equal(a.calls[0].credential,'saved');
 assert.equal(a.els.status.textContent,'管理者認証済み');assert.equal(a.calls[0].action,'auth');assert.equal(a.calls[0].credential,'saved');assert.equal(a.calls[1].adminToken,'at');assert.equal(JSON.parse(a.store.get('wb-session')).adminToken,'at');assert.equal(JSON.parse(a.store.get('wb-session')).credential,undefined);assert.equal(a.store.has('wb-magic-credential'),false);
 const b=env({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/',viewToken:'vt',credential:'stale'})},fail:true});createMagicAdmin(b.e);await tick();
 assert.equal(b.els.management.hidden,true);
 assert.deepEqual(JSON.parse(b.store.get('wb-session')),{endpoint:'https://example.invalid/',viewToken:'vt'});
 assert.match(b.els.status.textContent,/セッションが切れました/);
 const c=env({storageThrow:true});const app=createMagicAdmin(c.e);await tick();
 await c.cap.login({credential:'x'});assert.equal(c.els.management.hidden,false);
 c.els.logout.listeners.click();assert.equal(c.els.management.hidden,true);
 await app.restore();assert.equal(c.els.management.hidden,true);
});

test('shared session without admin permission, and other-tab logout',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 const a=env({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',admin:false})}});
 createMagicAdmin(a.e);await tick();
 assert.equal(a.els.management.hidden,true);
 assert.match(a.els.status.textContent,/管理権限がありません/);
 assert.equal(a.calls.length,0);
 const b=env();createMagicAdmin(b.e);await tick();
 assert.match(b.els.status.textContent,/Googleでログイン/);
 const c=env({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'at'})}});
 createMagicAdmin(c.e);await tick();
 assert.equal(c.els.management.hidden,false);assert.equal(c.calls[0].adminToken,'at');
 c.store.delete('wb-session');c.e.window.listeners.storage({key:'wb-session'});
 assert.equal(c.els.management.hidden,true);
});
test('restore while unlocked is a no-op',async()=>{
 const a=env();const app=createMagicAdmin(a.e);
 await a.cap.login({credential:'x'});
 assert.equal(a.els.management.hidden,false);
 await app.restore();
 assert.equal(a.els.management.hidden,false);
});

test('saved admin permission shows management immediately, without a Google button',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 const a=env({deferAdmin:true,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'at'})}});
 createMagicAdmin(a.e);
 // Before the server check answers, the screen already looks logged in,
 // exactly like the display/post screens restoring the same session.
 assert.equal(a.els.management.hidden,false);
 assert.equal(a.els.login.hidden,true);
 assert.equal(a.els.logout.hidden,false);
 assert.equal(a.cap.ready,undefined);
 a.cap.unblock();await tick();
 assert.equal(a.els.status.textContent,'管理者認証済み');
 assert.equal(a.cap.ready,undefined);
});
test('other-tab login unlocks, other-tab logout locks',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 const a=env();createMagicAdmin(a.e);await tick();
 assert.equal(a.els.management.hidden,true);
 a.store.set('wb-session',JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'at'}));
 a.e.window.listeners.storage({key:'wb-session'});await tick();
 assert.equal(a.els.management.hidden,false);
 assert.equal(a.els.status.textContent,'管理者認証済み');
 a.store.set('wb-session',JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt'}));
 a.e.window.listeners.storage({key:'wb-session'});
 assert.equal(a.els.management.hidden,true);
 assert.match(a.els.status.textContent,/管理権限がありません/);
 assert.equal(a.els.logout.hidden,false);
 a.store.delete('wb-session');
 a.e.window.listeners.storage({key:'wb-session'});
 assert.match(a.els.status.textContent,/Googleでログイン/);
 assert.equal(a.els.logout.hidden,true);
});
test('magic link joins the same session without admin, Google login adds permission',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 const a=env({hash:'#magic=dummy'});createMagicAdmin(a.e);await tick();await tick();
 assert.equal(a.calls[0].action,'magic');
 assert.equal(a.cap.replaced,'/whiteboard/magic/');
 assert.equal(a.els.management.hidden,true);
 assert.match(a.els.status.textContent,/管理権限がありません/);
 assert.equal(a.els.logout.hidden,false);
 await a.cap.login({credential:'x'});
 assert.equal(a.els.management.hidden,false);
 const b=env({hash:'#magic=dummy',magicFail:true});createMagicAdmin(b.e);await tick();await tick();
 assert.equal(b.els.management.hidden,true);
 assert.match(b.els.status.textContent,/Googleでログイン/);
 const c=env({hash:'#magic=dummy',storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'at'})}});
 createMagicAdmin(c.e);await tick();await tick();
 assert.equal(c.els.management.hidden,false);
 assert.equal(JSON.parse(c.store.get('wb-session')).adminToken,'at');
});

test('missing history/hash is tolerated and cross-tab logout is not lost during admin status',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 const a=env({noHash:true});createMagicAdmin(a.e);await tick();
 assert.match(a.els.status.textContent,/Googleでログイン/);
 const d=env({noHistory:true,hash:'#magic=dummy'});createMagicAdmin(d.e);await tick();await tick();
 assert.match(d.els.status.textContent,/管理権限がありません/);
 const b=env({deferAdmin:true,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'at'})}});
 createMagicAdmin(b.e);
 b.store.delete('wb-session');
 b.e.window.listeners.storage({key:'wb-session'});
 assert.equal(b.els.management.hidden,true);
 assert.equal(b.els.logout.hidden,true);
 b.cap.unblock();await tick();
 assert.equal(b.els.management.hidden,true);
 assert.equal(b.els['copy-link'].disabled,true);
 assert.equal(b.store.has('wb-session'),false);
});

test('a different admin session is checked after the old request finishes',async()=>{
 const a=env({deferAdmin:true,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'old'})}});
 createMagicAdmin(a.e);
 a.store.set('wb-session',JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'new'}));
 a.e.window.listeners.storage({key:'wb-session'});
 assert.equal(a.els.management.hidden,true);
 a.cap.unblock();await new Promise(r=>setTimeout(r,0));
 assert.equal(a.calls.at(-1).adminToken,'new');
 assert.equal(a.els.management.hidden,false);
});

test('transient status failure keeps management and the session',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 const a=env({failAction:'status',storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'at'})}});
 // failAction only fails magic_admin_status with a non-forbidden error path:
 a.e.fetch=async(u,o)=>{const b=JSON.parse(o.body);a.calls.push(b);
  if(b.action==='magic_admin_status')throw Error('down');
  return {ok:true,status:200,json:async()=>({ok:true,active:true,token:a.token})};};
 createMagicAdmin(a.e);await tick();await tick();
 assert.equal(a.els.management.hidden,false);
 assert.match(a.els.status.textContent,/セッションは保持/);
 assert.equal(JSON.parse(a.store.get('wb-session')).adminToken,'at');
});

test('transient mutate failure keeps management unlocked',async()=>{
 const a=env();const app=createMagicAdmin(a.e);
 await a.cap.login({credential:'x'});
 assert.equal(a.els.management.hidden,false);
 const original=a.e.fetch;
 a.e.fetch=async(...args)=>{if(JSON.parse(args[1].body).action==='magic_admin_rotate')throw Error('down');return original(...args);};
 await app.mutate('rotate');
 assert.equal(a.els.management.hidden,false);
 assert.match(a.els.status.textContent,/セッションは保持/);
 assert.equal(JSON.parse(a.store.get('wb-session')).adminToken,'at');
});

test('logout during status check or a failing mutation is not undone',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 const a=env({deferAdmin:true,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'at'})}});
 createMagicAdmin(a.e);
 a.els.logout.listeners.click();
 a.cap.unblock();await tick();
 assert.equal(a.els.management.hidden,true);
 assert.equal(a.store.has('wb-session'),false);
 const b=env();const app=createMagicAdmin(b.e);
 await b.cap.login({credential:'x'});
 let fail;const original=b.e.fetch;
 b.e.fetch=async(...args)=>{if(JSON.parse(args[1].body).action==='magic_admin_rotate')await new Promise((_,rej)=>fail=rej);return original(...args);};
 const p=app.mutate('rotate');
 b.els.logout.listeners.click();
 fail(Error('down'));await p;
 assert.equal(b.els.management.hidden,true);
 assert.equal(b.store.has('wb-session'),false);
});
