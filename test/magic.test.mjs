import test from 'node:test';import assert from 'node:assert/strict';import {createMagicAdmin} from '../magic.mjs';
const authority='https://example.invalid/gas';
const view={endpoint:'https://example.invalid/live',viewToken:'vt'};
const proof='b'.repeat(64);
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function owner(expiresAt=Date.now()+30*86400000){return {...view,sessionToken:proof,expiresAt,canManage:true,authority};}
function env(opts={}){
 const els={},calls=[],cap={},link='f'.repeat(64);let token=opts.empty?null:link;
 const document={getElementById:id=>els[id]??={listeners:{},addEventListener(k,v){this.listeners[k]=v;}}};
 const google={accounts:{id:{initialize(o){cap.login=o.callback;},renderButton(){cap.ready=true;}}}};
 const window={BOARD_ENDPOINT:opts.endpoint??authority,GOOGLE_CLIENT_ID:'client',google:opts.delay?null:google,confirm:()=>opts.yes!==false,listeners:{},addEventListener(k,f){this.listeners[k]=f;}};
 const store=new Map(Object.entries(opts.storage??{}));let auth=Boolean(store.get('wb-session')?.includes(proof));
 const e={document,window,location:{href:'https://example.invalid/whiteboard/magic/'+(opts.hash??''),hash:opts.hash??''},history:{replaceState(){}},
  fetch:async(u,o)=>{
   const b=JSON.parse(o.body);calls.push(b);
   const overridden=await opts.reply?.(b,cap);if(overridden)return {ok:true,json:async()=>overridden};
   if(b.action==='magic')return {ok:true,json:async()=>({ok:true,...view,adminToken:'discard'})};
   if(b.action==='auth'){auth=true;return {ok:true,json:async()=>({ok:true,...owner()})};}
   if(b.action==='logout_session'){auth=false;return {ok:true,json:async()=>({ok:true})};}
   if(!auth||b.sessionToken!==proof)return {ok:true,json:async()=>({ok:false,error:'forbidden'})};
   if(b.action==='magic_admin_revoke')token=null;
   if(b.action==='magic_admin_issue'||b.action==='magic_admin_rotate')token=b.newToken;
   return {ok:true,json:async()=>({ok:true,active:!!token,token})};
  },AbortSignal:{timeout:x=>x},crypto:{getRandomValues:b=>b.fill(7)},navigator:{clipboard:{writeText:async x=>{if(opts.clipFail)throw Error();cap.clip=x;}}},
  setTimeout:f=>{cap.timer=f;return 1;},
  localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)} };
 return {e,els,calls,cap,link,google,store};
}
const signIn=a=>a.cap.login({credential:'fixture-google'});
test('sign in once and manage without reusing or saving the Google ID token',async()=>{
 const a=env(),{e,els,calls,cap,link,store}=a;const app=createMagicAdmin(e);
 assert.equal(els.management.hidden,true);await app.authenticate({});await app.mutate('revoke');await app.copy();assert.equal(calls.length,0);
 await signIn(a);assert.equal(els.management.hidden,false);assert.equal(els.issue.disabled,true);
 assert.equal(JSON.parse(store.get('wb-session')).sessionToken,proof);assert.ok(!store.get('wb-session').includes('fixture-google'));
 await app.copy();assert.equal(cap.clip,'https://example.invalid/whiteboard/#magic='+link);
 await app.mutate('issue');assert.equal(calls.length,2);
 await els.rotate.listeners.click();assert.equal(calls.at(-1).expectedToken,link);assert.equal(calls.at(-1).newToken,'07'.repeat(32));
 await els.revoke.listeners.click();assert.equal(calls.at(-1).action,'magic_admin_revoke');assert.equal(els.issue.disabled,false);
 await app.mutate('rotate');assert.equal(calls.length,4);
 await els.issue.listeners.click();assert.equal(calls.at(-1).expectedToken,null);
 for(const request of calls.slice(1)){assert.equal(request.sessionToken,proof);assert.equal('credential' in request,false);assert.equal('adminToken' in request,false);}
 await els.logout.listeners.click();assert.equal(calls.at(-1).action,'logout_session');assert.equal(els.management.hidden,true);assert.equal(store.has('wb-session'),false);
});
test('old view-only storage cannot unlock 鍵; a shared owner session survives a reload',async()=>{
 const a=env({storage:{'wb-session':JSON.stringify({...view,adminToken:'old',credential:'old',admin:true}),'wb-magic-credential':'old'}});
 createMagicAdmin(a.e);assert.equal(a.els.management.hidden,true);assert.equal(a.calls.length,0);
 assert.deepEqual(JSON.parse(a.store.get('wb-session')),view);assert.equal(a.store.has('wb-magic-credential'),false);
 await signIn(a);assert.equal(a.els.management.hidden,false);
 createMagicAdmin(a.e);await tick();assert.equal(a.els.management.hidden,false);assert.equal(a.calls.filter(x=>x.action==='auth').length,1);
});
test('expiry and server rejections lock 鍵 even with a stored owner hint',async()=>{
 const storage={'wb-session':JSON.stringify(owner())};
 for(const reply of [()=>({ok:false,error:'forbidden'}),()=>{throw Error('offline');},()=>({ok:true,active:true,token:null})]){
  const a=env({storage,reply});createMagicAdmin(a.e);await tick();assert.equal(a.els.management.hidden,true);
 }
 const a=env({storage});const app=createMagicAdmin(a.e);await tick();
 const now=Date.now;
 try{Date.now=()=>now()+31*86400000;await app.copy();}
 finally{Date.now=now;}
 assert.equal(a.els.management.hidden,true);assert.match(a.els.status.textContent,/期限が切れました/);
});
test('cross-tab logout discards late management responses',async()=>{
 for(const action of ['magic_admin_status','magic_admin_rotate']){
  const a=env({storage:{'wb-session':JSON.stringify(owner())},reply:(b,cap)=>b.action===action?new Promise(r=>{cap.release=()=>r();}):null});
  const app=createMagicAdmin(a.e);await tick();
  const mutating=action==='magic_admin_rotate'?app.mutate('rotate'):null;
  a.store.delete('wb-session');a.e.window.listeners.storage({key:'wb-session'});
  assert.equal(a.els.management.hidden,true);
  a.cap.release();await mutating;await tick();
  assert.equal(a.els.management.hidden,true);assert.equal(a.store.has('wb-session'),false);
 }
});
test('busy, decline, copy errors and uncertain writes cannot replay a mutation',async()=>{
 const a=env({yes:false,clipFail:true});const app=createMagicAdmin(a.e);await signIn(a);
 await app.mutate('rotate');await app.mutate('revoke');await app.copy();assert.equal(a.calls.length,2);assert.match(a.els.status.textContent,/コピーできません/);
 for(const error of ['forbidden','busy']){
  const b=env({reply:r=>r.action==='magic_admin_rotate'?{ok:false,error}:null});const x=createMagicAdmin(b.e);await signIn(b);await x.mutate('rotate');
  assert.equal(b.els.management.hidden,error==='forbidden');assert.equal(JSON.parse(b.store.get('wb-session')).sessionToken,proof);
 }
 const c=env({reply:(r,cap)=>r.action==='magic_admin_rotate'?new Promise(resolve=>{cap.complete=()=>resolve({ok:true,active:false,token:null});}):null});const x=createMagicAdmin(c.e);await signIn(c);
 const changing=x.mutate('rotate');await x.mutate('revoke');await x.copy();await signIn(c);assert.equal(c.calls.length,3);c.cap.complete();await changing;
 const d=env({reply:r=>r.action.startsWith('magic_admin_')&&d.calls.length>2?{ok:false,error:'busy'}:null});
 const y=createMagicAdmin(d.e);await signIn(d);await y.mutate('rotate');
 assert.deepEqual(d.calls.slice(-2).map(r=>r.action),['magic_admin_rotate','magic_admin_status']);assert.equal(d.els.management.hidden,true);
});
test('guest, non-owner and unauthenticated state always keep management locked',async()=>{
 const a=env({hash:'#magic=dummy',delay:true});createMagicAdmin(a.e);await tick();
 assert.equal(a.els.management.hidden,true);assert.equal(a.calls[0].action,'magic');
 a.e.window.google=a.google;a.cap.timer();assert.equal(a.cap.ready,true);
 const b=env({endpoint:''});b.e.location.hash=undefined;createMagicAdmin(b.e);assert.equal(b.els.status.textContent,'認証未設定');
 const c=env({reply:r=>r.action==='auth'?{ok:true,...owner(),canManage:false}:null});createMagicAdmin(c.e);await signIn(c);
 assert.equal(c.els.management.hidden,true);assert.equal(c.calls.length,1);
});
test('failed login and a rejected logout do not claim success',async()=>{
 const a=env({reply:r=>r.action==='auth'?{ok:false,error:'forbidden'}:null});createMagicAdmin(a.e);await signIn(a);
 assert.match(a.els.status.textContent,/管理者のGoogleアカウント/);
 const b=env({reply:r=>r.action==='logout_session'?{ok:false,error:'busy'}:null});createMagicAdmin(b.e);await signIn(b);await b.els.logout.listeners.click();
 assert.equal(b.els.management.hidden,true);assert.match(b.els.status.textContent,/失効を確認できませんでした/);
});
test('expiry during status or a mutation prevents late UI unlock',async()=>{
 for(const hold of ['magic_admin_status','magic_admin_rotate']){
  let settle;
  const a=env({storage:{'wb-session':JSON.stringify(owner())},reply:r=>r.action===hold?new Promise(resolve=>{settle=resolve;}):null});
  const app=createMagicAdmin(a.e);await tick();const pending=hold==='magic_admin_rotate'?app.mutate('rotate'):null;
  const now=Date.now;
  try{Date.now=()=>now()+31*86400000;settle({ok:true,active:false,token:null});await pending;await tick();}
  finally{Date.now=now;}
  assert.equal(a.els.management.hidden,true);
 }
});
test('logout prevents late rejection and late recovery from changing the screen',async()=>{
 for(const action of ['magic_admin_rotate','magic_admin_status']){
  let reject,resolve;const a=env({reply:r=>{
   if(!a.hold)return;
   if(r.action===action)return new Promise((good,bad)=>{resolve=good;reject=bad;});
   if(r.action==='magic_admin_rotate')throw Error('uncertain');
  }});
  const app=createMagicAdmin(a.e);await signIn(a);a.hold=true;
  const pending=app.mutate('rotate');await tick();
  await a.els.logout.listeners.click();
  if(action==='magic_admin_rotate')reject(Error('late'));else resolve({ok:true,active:false,token:null});
  await pending;assert.equal(a.els.management.hidden,true);assert.match(a.els.status.textContent,/ログアウトしました/);
 }
});
