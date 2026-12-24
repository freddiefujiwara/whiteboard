import test from 'node:test';import assert from 'node:assert/strict';import {createMagicAdmin} from '../magic.mjs';
const view={endpoint:'https://example.invalid/live',viewToken:'vt'};
const expires=()=>Math.floor(Date.now()/1000)+300;
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function env(opts={}){
 const els={},calls=[],cap={},link='f'.repeat(64);let token=opts.empty?null:link;
 const document={getElementById:id=>els[id]??={listeners:{},addEventListener(k,v){this.listeners[k]=v;}}};
 const google={accounts:{id:{initialize(o){cap.login=o.callback;},renderButton(){cap.ready=true;}}}};
 const window={BOARD_ENDPOINT:opts.endpoint??'https://example.invalid/gas',GOOGLE_CLIENT_ID:'client',google:opts.delay?null:google,confirm:()=>opts.yes!==false,listeners:{},addEventListener(k,f){this.listeners[k]=f;}};
 const store=new Map(Object.entries(opts.storage??{}));
 const e={document,window,location:{href:'https://example.invalid/whiteboard/magic/'+(opts.hash??''),hash:opts.hash??''},history:{replaceState(){}},
  fetch:async(u,o)=>{
   const b=JSON.parse(o.body);calls.push(b);
   const overridden=await opts.reply?.(b,cap);if(overridden)return {ok:true,json:async()=>overridden};
   if(b.action==='magic'||b.action==='auth')return {ok:true,json:async()=>({ok:true,...view,adminToken:'discard'})};
   if(b.action==='magic_admin_revoke')token=null;
   if(b.action==='magic_admin_issue'||b.action==='magic_admin_rotate')token=b.newToken;
   return {ok:true,json:async()=>({ok:true,active:!!token,token,expiresAt:expires()})};
  },AbortSignal:{timeout:x=>x},crypto:{getRandomValues:b=>b.fill(7)},navigator:{clipboard:{writeText:async x=>{if(opts.clipFail)throw Error();cap.clip=x;}}},
  setTimeout:(f,delay)=>{cap.timer=f;cap.delay=delay;return 1;},clearTimeout:()=>{cap.cleared=true;},
  localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)} };
 return {e,els,calls,cap,link,google,store};
}
const signIn=a=>a.cap.login({credential:'google'});
test('every management request uses the in-memory Google credential; no credential is saved',async()=>{
 const a=env(),{e,els,calls,cap,link,store}=a;const app=createMagicAdmin(e);
 assert.equal(els.management.hidden,true);await app.authenticate({});await app.mutate('revoke');await app.copy();assert.equal(calls.length,0);
 await signIn(a);assert.equal(els.management.hidden,false);assert.equal(els.issue.disabled,true);
 assert.deepEqual(JSON.parse(store.get('wb-session')),view);assert.equal(cap.delay>0,true);
 await app.copy();assert.equal(cap.clip,'https://example.invalid/whiteboard/#magic='+link);
 await app.mutate('issue');assert.equal(calls.length,2);
 await els.rotate.listeners.click();assert.equal(calls.at(-1).expectedToken,link);assert.equal(calls.at(-1).newToken,'07'.repeat(32));
 await els.revoke.listeners.click();assert.equal(calls.at(-1).action,'magic_admin_revoke');assert.equal(els.issue.disabled,false);
 await app.mutate('rotate');assert.equal(calls.length,4);
 await els.issue.listeners.click();assert.equal(calls.at(-1).expectedToken,null);assert.equal(els.state.textContent,'発行済み');
 for(const request of calls){assert.equal(request.credential,'google');assert.equal('adminToken' in request,false);}
 els.logout.listeners.click();assert.equal(els.management.hidden,true);assert.equal(store.has('wb-session'),false);
});
test('old stored proof is erased; a fresh Google sign-in is needed after reload',async()=>{
 const a=env({storage:{'wb-session':JSON.stringify({...view,adminToken:'old',credential:'old',admin:true}),'wb-magic-credential':'old'}});
 createMagicAdmin(a.e);assert.equal(a.els.management.hidden,true);assert.equal(a.calls.length,0);
 assert.deepEqual(JSON.parse(a.store.get('wb-session')),view);assert.equal(a.store.has('wb-magic-credential'),false);
 await signIn(a);assert.equal(a.calls.length,1);assert.equal(a.els.management.hidden,false);
 createMagicAdmin(a.e);assert.equal(a.els.management.hidden,true);assert.equal(a.calls.length,1);
});
test('expiry locks only the key screen, and a non-owner or failed check cannot unlock it',async()=>{
 const a=env();createMagicAdmin(a.e);await signIn(a);a.cap.timer();
 assert.equal(a.els.management.hidden,true);assert.match(a.els.status.textContent,/期限が切れました/);
 assert.deepEqual(JSON.parse(a.store.get('wb-session')),view);
 const denied=env({reply:()=>({ok:false,error:'forbidden'})});createMagicAdmin(denied.e);await signIn(denied);
 assert.equal(denied.els.management.hidden,true);assert.match(denied.els.status.textContent,/管理者のGoogle/);
 const offline=env({reply:()=>{throw Error('offline');}});createMagicAdmin(offline.e);await signIn(offline);
 assert.equal(offline.els.management.hidden,true);assert.match(offline.els.status.textContent,/認証を確認できません/);
 for(const expiresAt of [null,1]){const b=env({reply:()=>({ok:true,expiresAt})});createMagicAdmin(b.e);await signIn(b);assert.match(b.els.status.textContent,/期限が切れました/);}
 const c=env({reply:()=>({ok:true,expiresAt:expires(),active:true,token:null})});createMagicAdmin(c.e);await signIn(c);assert.match(c.els.status.textContent,/認証を確認できません/);
});
test('cross-tab logout does not wait for an in-flight sign-in or mutation',async()=>{
 for(const action of ['magic_admin_status','magic_admin_rotate']){
  const a=env({storage:{'wb-session':JSON.stringify(view)},reply:(b,cap)=>b.action===action?new Promise(r=>{cap.release=()=>r();}):null});
  const app=createMagicAdmin(a.e),signing=signIn(a);
  if(action!=='magic_admin_status')await signing;
  const mutating=action==='magic_admin_rotate'?app.mutate('rotate'):null;
  a.store.delete('wb-session');a.e.window.listeners.storage({key:'wb-session'});
  assert.equal(a.els.management.hidden,true);
  a.cap.release();await signing;await mutating;
  assert.equal(a.els.management.hidden,true);assert.equal(a.store.has('wb-session'),false);
 }
});
test('busy, decline, copy failure and mutation failure leave the viewing session intact',async()=>{
 const a=env({yes:false,clipFail:true});const app=createMagicAdmin(a.e);await signIn(a);
 await app.mutate('rotate');await app.mutate('revoke');await app.copy();assert.equal(a.calls.length,2);assert.match(a.els.status.textContent,/コピーできません/);
 for(const error of ['forbidden','busy']){
  const b=env({reply:r=>r.action==='magic_admin_rotate'?{ok:false,error}:null});const x=createMagicAdmin(b.e);await signIn(b);await x.mutate('rotate');
  assert.equal(b.els.management.hidden,error==='forbidden');assert.deepEqual(JSON.parse(b.store.get('wb-session')),view);
 }
 const c=env({reply:(r,cap)=>r.action==='magic_admin_rotate'?new Promise(resolve=>{cap.complete=()=>resolve();}):null});const x=createMagicAdmin(c.e);await signIn(c);
 const changing=x.mutate('rotate');await x.mutate('revoke');await x.copy();await signIn(c);assert.equal(c.calls.length,3);c.cap.complete();await changing;
});
test('legacy magic link opens the viewing session only and Google script can load late',async()=>{
 const a=env({hash:'#magic=dummy',delay:true});createMagicAdmin(a.e);await tick();
 assert.equal(a.els.management.hidden,true);assert.equal(a.calls[0].action,'magic');
 a.e.window.google=a.google;a.cap.timer();assert.equal(a.cap.ready,true);
 const b=env({endpoint:''});b.e.location.hash=undefined;createMagicAdmin(b.e);assert.equal(b.els.status.textContent,'認証未設定');
});

test('a timer paused by the browser cannot allow an expired credential to act',async()=>{
 const a=env(),app=createMagicAdmin(a.e);await signIn(a);
 const now=Date.now;
 try{Date.now=()=>now()+3600000;await app.copy();}
 finally{Date.now=now;}
 assert.equal(a.els.management.hidden,true);assert.match(a.els.status.textContent,/期限が切れました/);
});

test('the owner can manage links even if the separate viewing sign-in fails',async()=>{
 const a=env({reply:b=>b.action==='auth'?{ok:false,error:'forbidden'}:null});
 createMagicAdmin(a.e);await signIn(a);
 assert.equal(a.els.management.hidden,false);assert.equal(a.els.logout.hidden,false);
 assert.equal(a.store.has('wb-session'),false);
});

test('uncertain writes are never replayed, and an unavailable status locks only the key',async()=>{
 let fail=false;
 const a=env({reply:r=>fail&&r.action.startsWith('magic_admin_')?{ok:false,error:'busy'}:null});
 const app=createMagicAdmin(a.e);await signIn(a);fail=true;await app.mutate('rotate');
 assert.deepEqual(a.calls.slice(-2).map(r=>r.action),['magic_admin_rotate','magic_admin_status']);
 assert.equal(a.els.management.hidden,true);assert.deepEqual(JSON.parse(a.store.get('wb-session')),view);
});

test('expiry stops pending write recovery and pending status refresh',async()=>{
 for(const phase of ['rotate','status']){
  let running=false,settle;
  const a=env({reply:r=>{
   if(!running)return null;
   if(r.action==='magic_admin_'+phase)return new Promise(resolve=>{settle=resolve;});
   return {ok:false,error:'busy'};
  }});
  const app=createMagicAdmin(a.e);await signIn(a);running=true;
  const pending=app.mutate('rotate');await tick();
  const now=Date.now;
  try{Date.now=()=>now()+3600000;settle(phase==='rotate'?{ok:false,error:'busy'}:{ok:true,active:false,token:null});await pending;}
  finally{Date.now=now;}
  assert.equal(a.els.management.hidden,true);assert.match(a.els.status.textContent,/期限が切れました/);
 }
});
