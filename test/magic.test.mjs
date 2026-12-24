import test from 'node:test';import assert from 'node:assert/strict';import {createMagicAdmin,keyScreenUrl} from '../magic.mjs';
const authority='https://example.invalid/gas';
const view={endpoint:'https://example.invalid/live',viewToken:'vt'};
const proof='b'.repeat(64);
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function owner(){return {...view,sessionToken:proof,expiresAt:Date.now()+30*86400000,canManage:true,authority};}
function env(opts={}){
 const els={},calls=[],cap={},replaced=[];
 const document={getElementById:id=>els[id]??={listeners:{},addEventListener(k,v){this.listeners[k]=v;}}};
 const google={accounts:{id:{initialize(o){cap.login=o.callback;},renderButton(){cap.ready=true;}}}};
 const window={BOARD_ENDPOINT:opts.endpoint??authority,GOOGLE_CLIENT_ID:'client',google:opts.delay?null:google,listeners:{},addEventListener(k,f){this.listeners[k]=f;}};
 const store=new Map(Object.entries(opts.storage??{}));
 const e={document,window,location:{href:'https://example.invalid/whiteboard/magic/'+(opts.hash??''),hash:opts.hash??'',replace:u=>replaced.push(u)},history:{replaceState(){}},
  fetch:async(u,o)=>{
   const b=JSON.parse(o.body);calls.push(b);
   const overridden=await opts.reply?.(b,cap);if(overridden)return {ok:true,json:async()=>overridden};
   if(b.action==='magic')return {ok:true,json:async()=>({ok:true,...view})};
   if(b.action==='auth')return {ok:true,json:async()=>({ok:true,...owner()})};
   if(b.action==='logout_session')return {ok:true,json:async()=>({ok:true})};
   return {ok:true,json:async()=>({ok:true})};
  },AbortSignal:{timeout:x=>x},crypto:{},navigator:{},
  setTimeout:f=>{cap.timer=f;return 1;},
  localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)} };
 return {e,els,calls,cap,store,replaced,google};
}
const signIn=a=>a.cap.login({credential:'fixture-google'});
test('key screen URL is the GAS page with the session only in the fragment',()=>{
 assert.equal(keyScreenUrl(authority,proof),authority+'?page=magic#session='+proof);
});
test('allowlisted Google login hands over seamlessly to the GAS key screen',async()=>{
 const a=env();const app=createMagicAdmin(a.e);
 assert.equal(a.replaced.length,0);
 await app.authenticate({});assert.equal(a.calls.length,0);
 await signIn(a);
 assert.deepEqual(a.replaced,[authority+'?page=magic#session='+proof]);
 assert.equal(a.els.status.textContent,'鍵画面へ移動しています');
 assert.ok(!a.store.get('wb-session').includes('fixture-google'));
 // A second show does not redirect twice.
 a.e.window.listeners.storage({key:'wb-session'});await tick();
 assert.equal(a.replaced.length,1);
});
test('a stored allowlisted session redirects on reload without a new login',async()=>{
 const a=env({storage:{'wb-session':JSON.stringify(owner())}});
 createMagicAdmin(a.e);await tick();
 assert.deepEqual(a.replaced,[authority+'?page=magic#session='+proof]);
 assert.equal(a.calls.length,0);
});
test('magic link alone and non-manage sessions never reach the key screen',async()=>{
 const a=env({hash:'#magic=dummy',delay:true});createMagicAdmin(a.e);await tick();
 assert.equal(a.calls[0].action,'magic');assert.equal(a.replaced.length,0);
 assert.match(a.els.status.textContent,/Googleログインが必要です/);
 a.e.window.google=a.google;a.cap.timer();assert.equal(a.cap.ready,true);
 const b=env({reply:r=>r.action==='auth'?{ok:true,...owner(),canManage:false}:null});
 createMagicAdmin(b.e);await signIn(b);
 assert.equal(b.replaced.length,0);assert.match(b.els.status.textContent,/Googleログインが必要です/);
 const c=env({endpoint:''});c.e.location.hash=undefined;createMagicAdmin(c.e);
 assert.equal(c.els.status.textContent,'認証未設定');assert.equal(c.replaced.length,0);
});
test('failed login and logout keep the hand-over locked',async()=>{
 const a=env({reply:r=>r.action==='auth'?{ok:false,error:'forbidden'}:null});
 createMagicAdmin(a.e);await signIn(a);
 assert.match(a.els.status.textContent,/許可リストのGoogleアカウント/);assert.equal(a.replaced.length,0);
 const b=env({storage:{'wb-session':JSON.stringify(view)}});
 createMagicAdmin(b.e);await tick();
 await b.els.logout.listeners.click();await tick();
 assert.match(b.els.status.textContent,/ログアウトしました/);assert.equal(b.store.has('wb-session'),false);
 const c=env({storage:{'wb-session':JSON.stringify(owner())},reply:r=>r.action==='logout_session'?{ok:false,error:'busy'}:null});
 createMagicAdmin(c.e);await tick();
 await c.els.logout.listeners.click();await tick();
 assert.match(c.els.status.textContent,/失効を確認できませんでした/);
});
