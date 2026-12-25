import test from 'node:test';
import assert from 'node:assert/strict';
import {createMagicAdmin} from '../magic.mjs';
const authority='https://example.invalid/gas',view={endpoint:'https://example.invalid/live',viewToken:'vt'};
const proof='b'.repeat(64),initial='a'.repeat(64);
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function owner(){return {...view,sessionToken:proof,expiresAt:Date.now()+30*86400000,canManage:true,authority};}
function env(opts={}){
 const els={},calls=[],cap={},replaced=[],clipboard=[],store=new Map(Object.entries(opts.storage??{}));
 let token=opts.token===undefined?initial:opts.token,confirm=true,copyFailure=false,copyGate=null,reply=opts.reply,cryptoFailure=false;
 const document={getElementById:id=>els[id]??={listeners:{},addEventListener(k,v){this.listeners[k]=v;}}};
 const google={accounts:{id:{initialize(o){cap.login=o.callback;},renderButton(){cap.ready=true;},disableAutoSelect(){cap.disabled=true;}}}};
 const window={BOARD_ENDPOINT:opts.endpoint??authority,GOOGLE_CLIENT_ID:'client',google:opts.delay?null:google,listeners:{},addEventListener(k,f){this.listeners[k]=f;},confirm:()=>confirm};
 const e={document,window,location:{href:'https://example.invalid/whiteboard/magic/'+(opts.hash??''),hash:opts.hash??'',replace:u=>replaced.push(u)},history:{replaceState(){}},
  fetch:async(u,o)=>{
   const b=JSON.parse(o.body);calls.push(b);assert.equal(u,window.BOARD_ENDPOINT);assert.equal(o.credentials,'omit');assert.equal(o.cache,'no-store');
   const overridden=await reply?.(b,cap);if(overridden)return {ok:true,json:async()=>overridden};
   if(b.action==='magic')return {ok:true,json:async()=>({ok:true,...view})};
   if(b.action==='auth')return {ok:true,json:async()=>({ok:true,...owner()})};
   if(b.action==='logout_session')return {ok:true,json:async()=>({ok:true})};
   if(b.action.startsWith('magic_admin_')){
    assert.equal(b.credential,undefined);assert.equal(b.viewToken,undefined);
    if(b.sessionToken!==proof)return {ok:true,json:async()=>({ok:false,error:'forbidden'})};
    if(b.action!=='magic_admin_status'){
     if(b.expectedToken!==token)return {ok:true,json:async()=>({ok:false,error:'conflict'})};
     token=b.action==='magic_admin_revoke'?null:b.newToken;
    }
    return {ok:true,json:async()=>({ok:true,active:token!==null,token})};
   }
   return {ok:true,json:async()=>({ok:true})};
  },AbortSignal:{timeout:x=>x},
  crypto:{getRandomValues:a=>{if(cryptoFailure)throw Error('crypto');return globalThis.crypto.getRandomValues(a);}},
  navigator:{clipboard:{writeText:async t=>{if(copyGate)await copyGate;if(copyFailure)throw Error('clipboard');clipboard.push(t);}}},
  setTimeout:f=>{cap.timer=f;return 1;},
  localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)} };
 const logoutExternal=()=>{store.delete('wb-session');window.listeners.storage({key:'wb-session'});};
 return {e,els,calls,cap,store,replaced,google,clipboard,logoutExternal,setConfirm:v=>confirm=v,setCopyFailure:v=>copyFailure=v,setCopyGate:v=>copyGate=v,setReply:v=>reply=v,setCryptoFailure:v=>cryptoFailure=v,get token(){return token;},setToken:v=>token=v};
}
const signIn=a=>a.cap.login({credential:'fixture-google'});
const restored=()=>env({storage:{'wb-session':JSON.stringify(owner())}});
const waitFor=async predicate=>{for(let i=0;i<100;i++){if(predicate())return;await tick();}assert.ok(predicate());};
test('same-origin management checks the owner session before enabling; no redirect or persisted Google proof',async()=>{
 const a=env(),app=createMagicAdmin(a.e);assert.equal(a.els.management.hidden,true);assert.equal(a.els['copy-link'].disabled,true);
 await app.authenticate({});await app.copy();await app.mutate('issue');assert.equal(a.calls.length,0);
 await signIn(a);assert.equal(a.els.management.hidden,false);assert.equal(a.els.login.hidden,true);assert.equal(a.els.state.textContent,'発行済み');
 assert.deepEqual(a.calls.map(x=>x.action),['auth','magic_admin_status']);
 assert.equal(a.calls[1].sessionToken,proof);assert.equal(a.replaced.length,0);assert.equal(a.e.location.href,'https://example.invalid/whiteboard/magic/');
 assert.ok(!a.store.get('wb-session').includes('fixture-google'));assert.ok(!a.store.get('wb-session').includes(initial));
 await a.els['copy-link'].listeners.click();assert.deepEqual(a.clipboard,['https://example.invalid/whiteboard/#magic='+initial]);
 a.setCopyFailure(true);await app.copy();assert.match(a.els.status.textContent,/コピーできません/);
});
test('stored owner uses current GAS status on reload with no second Google login',async()=>{
 const a=restored(),gate=deferred();a.setReply(b=>b.action==='magic_admin_status'?gate.promise:null);
 const app=createMagicAdmin(a.e);assert.equal(a.els.management.hidden,true);assert.equal(a.els['copy-link'].disabled,true);
 await app.authenticate({credential:'duplicate'});await app.mutate('rotate');
 assert.equal(a.calls.length,1);assert.equal(a.calls[0].action,'magic_admin_status');
 gate.resolve({ok:true,active:true,token:initial});await waitFor(()=>!a.els.management.hidden);
 assert.equal(a.replaced.length,0);assert.equal(a.cap.ready,undefined);
});
test('single link issuance, rotation and revoke preserve CAS, explicit confirmations and owner token',async()=>{
 const a=env({storage:{'wb-session':JSON.stringify(owner())},token:null});const app=createMagicAdmin(a.e);await waitFor(()=>!a.els.management.hidden);
 assert.equal(a.els.state.textContent,'未発行');assert.equal(a.els.issue.disabled,false);assert.equal(a.els.rotate.disabled,true);
 await app.mutate('invalid');await app.mutate('rotate');await app.copy();assert.equal(a.calls.length,1);
 await a.els.issue.listeners.click();const one=a.token;assert.match(one,/^[a-f0-9]{64}$/);assert.equal(a.calls.at(-1).expectedToken,null);
 await app.mutate('issue');assert.equal(a.calls.length,2);
 a.setConfirm(false);await app.mutate('rotate');await app.mutate('revoke');assert.equal(a.calls.length,2);
 a.setConfirm(true);await a.els.rotate.listeners.click();const two=a.token;assert.notEqual(two,one);
 assert.equal(a.calls.at(-1).expectedToken,one);assert.equal(a.calls.at(-1).sessionToken,proof);assert.match(a.els.status.textContent,/発行しました/);
 await a.els.revoke.listeners.click();assert.equal(a.token,null);assert.deepEqual(a.calls.at(-1),{action:'magic_admin_revoke',sessionToken:proof,expectedToken:two});
 assert.match(a.els.status.textContent,/無効化しました/);assert.equal(a.els.state.textContent,'未発行');
});
test('magic-only guest and non-manage owner claim cannot access management; unconfigured fails closed',async()=>{
 const a=env({hash:'#magic=dummy',delay:true});const app=createMagicAdmin(a.e);await tick();
 assert.equal(a.calls[0].action,'magic');assert.equal(a.els.management.hidden,true);assert.match(a.els.status.textContent,/Googleログインが必要です/);
 await app.mutate('issue');await app.copy();assert.equal(a.calls.length,1);
 a.e.window.google=a.google;a.cap.timer();assert.equal(a.cap.ready,true);
 const b=env({reply:r=>r.action==='auth'?{ok:true,...owner(),canManage:false}:null});createMagicAdmin(b.e);await signIn(b);
 assert.equal(b.els.management.hidden,true);assert.equal(b.calls.filter(x=>x.action.startsWith('magic_admin')).length,0);assert.match(b.els.status.textContent,/Googleログインが必要です/);
 const c=env({endpoint:''});c.e.location.hash=undefined;createMagicAdmin(c.e);assert.equal(c.els.status.textContent,'認証未設定');assert.equal(c.replaced.length,0);
});
test('denied login, malformed or forbidden owner status, logout and failed revocation hide management',async()=>{
 const a=env({reply:r=>r.action==='auth'?{ok:false,error:'forbidden'}:null});createMagicAdmin(a.e);await signIn(a);
 assert.match(a.els.status.textContent,/許可リスト/);assert.equal(a.els.management.hidden,true);
 for(const malformed of [{ok:true,active:true,token:'short'},{ok:false,error:'forbidden'}]){
  const b=restored();b.setReply(r=>r.action==='magic_admin_status'?malformed:null);createMagicAdmin(b.e);await tick();
  assert.equal(b.els.management.hidden,true);assert.match(b.els.status.textContent,/管理者認証に失敗/);assert.equal(b.cap.ready,true);
 }
 const b=restored();createMagicAdmin(b.e);await waitFor(()=>!b.els.management.hidden);
 await b.els.logout.listeners.click();assert.equal(b.els.management.hidden,true);assert.equal(b.store.has('wb-session'),false);assert.match(b.els.status.textContent,/ログアウトしました/);
 const c=restored();c.setReply(r=>r.action==='logout_session'?{ok:false,error:'busy'}:null);createMagicAdmin(c.e);await waitFor(()=>!c.els.management.hidden);
 await c.els.logout.listeners.click();assert.match(c.els.status.textContent,/失効を確認できませんでした/);assert.equal(c.els.management.hidden,true);
});
test('uncertain rotation is never repeated; read-only reconciliation or lock; crypto failure cannot mutate',async()=>{
 const a=restored(),app=createMagicAdmin(a.e);await waitFor(()=>!a.els.management.hidden);
 a.setToken('d'.repeat(64));await app.mutate('rotate'); // expectedToken conflict
 assert.equal(a.calls.filter(x=>x.action==='magic_admin_rotate').length,1);assert.match(a.els.status.textContent,/現在の状態/);
 await app.copy();assert.match(a.clipboard.at(-1),/#magic=d{64}$/);
 const mutationCount=a.calls.filter(x=>x.action==='magic_admin_rotate').length;
 a.setCryptoFailure(true);await app.mutate('rotate');assert.equal(a.calls.filter(x=>x.action==='magic_admin_rotate').length,mutationCount);
 a.setCryptoFailure(false);a.setReply(r=>r.action.startsWith('magic_admin')?{ok:false,error:'forbidden'}:null);await app.mutate('rotate');
 assert.equal(a.els.management.hidden,true);assert.match(a.els.status.textContent,/操作結果を確認できません/);
});
test('cross-tab logout and session replacement fence late status/mutation/clipboard responses',async()=>{
 const a=restored(),gate=deferred();a.setReply(r=>r.action==='magic_admin_status'?gate.promise:null);createMagicAdmin(a.e);a.logoutExternal();
 gate.resolve({ok:true,active:true,token:initial});await tick();assert.equal(a.els.management.hidden,true);assert.equal(a.els['copy-link'].disabled,true);
 const b=restored(),app=createMagicAdmin(b.e);await waitFor(()=>!b.els.management.hidden);
 const pending=deferred();b.setReply(r=>r.action==='magic_admin_rotate'?pending.promise:null);const op=app.mutate('rotate');await app.mutate('rotate');await app.copy();
 assert.equal(b.calls.filter(x=>x.action==='magic_admin_rotate').length,1);b.logoutExternal();pending.resolve({ok:true,active:true,token:'f'.repeat(64)});await op;assert.equal(b.els.management.hidden,true);
 const c=restored(),capp=createMagicAdmin(c.e);await waitFor(()=>!c.els.management.hidden);
 const clip=deferred();c.setCopyGate(clip.promise);const copying=capp.copy();c.logoutExternal();clip.resolve();await copying;assert.doesNotMatch(c.els.status.textContent,/コピーしました/);
});
test('expired owner cannot enable management or send a mutation, even with delayed replies',async()=>{
 const original=Date.now;let now=original();Date.now=()=>now;
 try{
  const a=restored(),gate=deferred();a.setReply(r=>r.action==='magic_admin_status'?gate.promise:null);createMagicAdmin(a.e);
  now+=31*86400000;gate.resolve({ok:true,active:true,token:initial});await tick();assert.equal(a.els.management.hidden,true);
  const b=restored(),app=createMagicAdmin(b.e);await waitFor(()=>!b.els.management.hidden);
  b.e.crypto.getRandomValues=arr=>{now+=31*86400000;return globalThis.crypto.getRandomValues(arr);};
  await app.mutate('rotate');assert.equal(b.calls.some(x=>x.action==='magic_admin_rotate'),false);assert.equal(b.els.management.hidden,true);
  const c=restored(),capp=createMagicAdmin(c.e);await waitFor(()=>!c.els.management.hidden);
  const opGate=deferred();c.setReply(r=>r.action==='magic_admin_rotate'?opGate.promise:null);
  const op=capp.mutate('rotate');now+=31*86400000;opGate.resolve({ok:true,active:true,token:'f'.repeat(64)});await op;assert.equal(c.els.management.hidden,true);
  const d=restored(),dapp=createMagicAdmin(d.e);await waitFor(()=>!d.els.management.hidden);
  const readGate=deferred();d.setReply(r=>r.action==='magic_admin_rotate'?{ok:false,error:'conflict'}:r.action==='magic_admin_status'?readGate.promise:null);
  const recovering=dapp.mutate('rotate');await waitFor(()=>d.calls.filter(x=>x.action==='magic_admin_status').length===2);
  now+=31*86400000;readGate.resolve({ok:true,active:true,token:initial});await recovering;assert.equal(d.els.management.hidden,true);
 }finally{Date.now=original;}
});
test('logout fences a rejected mutation and its pending read-only reconciliation',async()=>{
 const a=restored(),app=createMagicAdmin(a.e);await waitFor(()=>!a.els.management.hidden);
 const gate=deferred();a.setReply(r=>r.action==='magic_admin_rotate'?gate.promise:null);const op=app.mutate('rotate');
 a.logoutExternal();gate.resolve({ok:false,error:'forbidden'});await op;assert.equal(a.calls.filter(x=>x.action==='magic_admin_status').length,1);assert.equal(a.els.management.hidden,true);
 const b=restored(),bapp=createMagicAdmin(b.e);await waitFor(()=>!b.els.management.hidden);
 const readGate=deferred();b.setReply(r=>r.action==='magic_admin_rotate'?{ok:false,error:'conflict'}:r.action==='magic_admin_status'?readGate.promise:null);
 const recovering=bapp.mutate('rotate');await waitFor(()=>b.calls.filter(x=>x.action==='magic_admin_status').length===2);
 b.logoutExternal();readGate.resolve({ok:true,active:true,token:'d'.repeat(64)});await recovering;assert.equal(b.els.management.hidden,true);
});
