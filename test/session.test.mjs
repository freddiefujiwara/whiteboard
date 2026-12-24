import test from 'node:test';import assert from 'node:assert/strict';
import {readSession,clearSession,normalizeSession,isLoggedIn,createSharedSession,createScreenSession,watchBuildVersion} from '../session.mjs';
function managerEnv(opts={}){
 const store=new Map(Object.entries(opts.storage||{}));
 const listeners={},calls=[];
 const env={
  window:{BOARD_ENDPOINT:'https://example.invalid/gas',google:opts.google,addEventListener:(k,f)=>{listeners[k]=f;}},
  localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
  fetch:async(u,o)=>{const body=JSON.parse(o.body);calls.push(body);
   const data=opts.reply?await opts.reply(body):{ok:true,endpoint:'https://example.invalid/live',viewToken:'vt',admin:true,adminToken:'at'};
   return {ok:data.ok!==false,status:data.ok===false?403:200,json:async()=>data};},
  AbortSignal:{timeout:ms=>ms},
 };
 return {env,store,listeners,calls};
}
test('only viewing fields are restored, stored and synchronized',async()=>{
 const endpoint='https://example.invalid/live', view={endpoint,viewToken:'vt'};
 const {env,store,listeners}=managerEnv({storage:{'wb-session':JSON.stringify({...view,adminToken:'old',credential:'old',admin:true}),'wb-magic-credential':'legacy'}});
 const changes=[];const shared=createSharedSession(env,s=>changes.push(s));
 assert.deepEqual(shared.restore(),view);assert.deepEqual(JSON.parse(store.get('wb-session')),view);
 assert.equal(store.has('wb-magic-credential'),false);
 assert.deepEqual(await shared.loginGoogle('credential'),view);
 assert.deepEqual(await shared.loginMagic('magic'),view);
 store.delete('wb-session');listeners.storage({key:'wb-session'});
 assert.equal(changes.at(-1),null);
 listeners.storage({key:'other'});
 assert.equal(changes.length,1);
 store.set('wb-session',JSON.stringify(view));listeners.storage({key:null});
 assert.deepEqual(changes.at(-1),view);
 shared.logout();assert.equal(store.has('wb-session'),false);assert.equal(shared.session,null);
 env.window.google={accounts:{id:{disableAutoSelect(){throw Error();}}}};shared.logout();
});
test('invalid or credential-only storage is removed, and inaccessible storage does not break the page',()=>{
 const {env,store}=managerEnv({storage:{'wb-session':'bad','wb-magic-credential':'old'}});
 assert.equal(createSharedSession(env).restore(),null);assert.equal(store.has('wb-magic-credential'),false);
 store.set('wb-session',JSON.stringify({credential:'old'}));assert.equal(createSharedSession(env).restore(),null);
 const broken={getItem(){throw Error();},setItem(){throw Error();},removeItem(){throw Error();}};
 assert.equal(readSession(broken),null);assert.equal(createSharedSession({...env,localStorage:broken}).restore(),null);clearSession(broken);
 assert.equal(normalizeSession(null),null);assert.equal(normalizeSession('bad'),null);
 assert.equal(normalizeSession({endpoint:1,viewToken:''}),null);assert.equal(isLoggedIn({endpoint:'e'}),false);
});
test('a late sign-in response cannot restore a logged-out session',async()=>{
 const {env,store,listeners}=managerEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'vt'})}});
 let resolve;env.fetch=()=>new Promise(r=>resolve=r);
 const shared=createSharedSession(env);shared.restore();
 const pending=shared.loginGoogle('dummy');
 store.delete('wb-session');listeners.storage({key:'wb-session'});
 resolve({ok:true,json:async()=>({ok:true,endpoint:'https://example.invalid/live',viewToken:'vt',adminToken:'at'})});
 assert.equal(await pending,null);assert.equal(store.has('wb-session'),false);
});

test('magic exchange consumes only its fragment parameter and tolerates history failures',async()=>{
 const {env}=managerEnv();
 env.location={href:'https://example.invalid/whiteboard/post/?id=board#magic=dummy&sample=1',hash:'#magic=dummy&sample=1'};
 let replaced,shown;
 const screen=createScreenSession(env,{show:s=>shown=s,onFailure:()=>assert.fail(),onPending(){}});
 env.history={state:{keep:true},replaceState(state,title,url){assert.deepEqual(state,{keep:true});replaced=url;throw Error('blocked');}};
 // Supply history at setup, as in an actual browser.
 await createScreenSession(env,{show:s=>shown=s,onFailure:()=>assert.fail(),onPending(){}}).start();
 assert.equal(replaced,'/whiteboard/post/?id=board#sample=1');assert.equal(shown.viewToken,'vt');
 await screen.start();assert.equal(shown.viewToken,'vt');
 env.location.hash=undefined;
 await screen.authenticate({token:'dummy'});assert.equal(shown.viewToken,'vt');
});

test('failed Google login does not erase an existing viewing session',async()=>{
 const endpoint='https://example.invalid/live',view={endpoint,viewToken:'v'};
 const {env,store}=managerEnv({storage:{'wb-session':JSON.stringify(view)},reply:()=>({ok:false,error:'forbidden'})});
 const shared=createSharedSession(env);shared.restore();
 await assert.rejects(shared.loginGoogle('bad'),/forbidden/);assert.deepEqual(JSON.parse(store.get('wb-session')),view);
 const empty=managerEnv({reply:()=>({ok:true})});
 await assert.rejects(createSharedSession(empty.env).loginMagic('bad'),/auth failed/);
});
test('build version watch reloads once on a newer build',async()=>{
 const build='a'.repeat(20),newer='b'.repeat(20);
 let mode='same',reloads=0,intervalFn,visibleFn,cleared=false;
 const env={
  document:{hidden:false,querySelector:()=>({content:build}),addEventListener:(k,f)=>{visibleFn=f;}},
  location:{href:'https://example.invalid/whiteboard/magic/',reload(){reloads++;}},
  fetch:async()=>mode==='fail'?{ok:false,text:async()=>''}:{ok:true,text:async()=>`<meta name="whiteboard-build" content="${mode==='newer'?newer:build}">`},
  AbortSignal:{timeout:ms=>ms},
  setInterval:f=>{intervalFn=f;return 7;},clearInterval:()=>{cleared=true;},
 };
 const stop=watchBuildVersion(env);
 await new Promise(r=>setTimeout(r,0));assert.equal(reloads,0);
 mode='fail';await intervalFn();assert.equal(reloads,0);
 env.document.hidden=true;visibleFn();env.document.hidden=false;
 mode='newer';visibleFn();await new Promise(r=>setTimeout(r,0));
 assert.equal(reloads,1);
 await intervalFn();assert.equal(reloads,1);
 stop();assert.equal(cleared,true);
 const none=watchBuildVersion({...env,document:{hidden:false,querySelector:()=>null}});
 none();
});
test('build watch tolerates fetch failure',async()=>{
 const build='a'.repeat(20);
 const env={document:{hidden:false,querySelector:()=>({content:build}),addEventListener(){}},
  location:{href:'https://example.invalid/whiteboard/',reload(){throw Error();}},
  fetch:async()=>{throw Error('down');},AbortSignal:{timeout:ms=>ms},
  setInterval:()=>1,clearInterval(){}};
 const stop=watchBuildVersion(env);
 await new Promise(r=>setTimeout(r,0));stop();
});
test('manager without a change callback still tracks other tabs',()=>{
 const {env,store,listeners}=managerEnv();
 const shared=createSharedSession(env);
 shared.restore();
 store.set('wb-session',JSON.stringify({endpoint:'e',viewToken:'v'}));
 listeners.storage({key:'wb-session'});
 assert.equal(shared.session.viewToken,'v');
});

test('viewing session survives transient and explicit sign-in failures',async()=>{
 const saved={endpoint:'https://example.invalid/live',viewToken:'v'};
 for(const reply of [()=>{throw Error('down');},()=>({ok:false,error:'forbidden'})]){
  const a=managerEnv({storage:{'wb-session':JSON.stringify(saved)},reply});
  const shared=createSharedSession(a.env);shared.restore();
  await assert.rejects(shared.loginGoogle('cred'));
  assert.deepEqual(shared.session,saved);
  assert.deepEqual(JSON.parse(a.store.get('wb-session')),saved);
 }
});

const deadline=()=>Date.now()+30*86400000;
const authority='https://example.invalid/gas';
const view={endpoint:'https://example.invalid/live',viewToken:'view'};
const login=(token='a'.repeat(64),expiresAt=deadline())=>({...view,sessionToken:token,expiresAt,canManage:true});
const persisted=()=>({...login(),authority});
test('normal Google login is shared and a guest exchange does not preserve owner permission',async()=>{
 const {env,store,listeners,calls}=managerEnv({reply:body=>({ok:true,...(body.action==='auth'?login():body.action==='magic'?view:{})})});
 const m=createSharedSession(env);await m.loginGoogle('fixture-google');
 assert.equal(calls[0].sessionVersion,1);
 assert.equal(m.session.canManage,true);assert.equal(JSON.parse(store.get('wb-session')).authority,authority);
 assert.ok(!store.get('wb-session').includes('fixture-google'));
 const second=createSharedSession(env);assert.equal(second.restore().sessionToken,m.session.sessionToken);
 await second.loginMagic('guest');assert.deepEqual(second.session,view);
 assert.equal(calls.at(-1).action,'logout_session');
 listeners.storage({key:'wb-session'});assert.deepEqual(second.session,view);
});
test('binding prevents sending another deployment’s credential, which is left intact',async()=>{
 const original={...persisted(),authority:'https://example.invalid/stage'};
 const {env,store,calls}=managerEnv({storage:{'wb-session':JSON.stringify(original)}});
 const m=createSharedSession(env);assert.equal(m.restore(),null);await m.logout();
 assert.deepEqual(JSON.parse(store.get('wb-session')),original);assert.equal(calls.length,0);
});
test('expiry check re-arms a long timer, survives visibility changes and clears at the fixed deadline',async()=>{
 let timer,wait,visible;
 const data=persisted(),changed=[];
 const {env,store}=managerEnv({storage:{'wb-session':JSON.stringify(data)}});
 env.window.setTimeout=(f,ms)=>{timer=f;wait=ms;return 1;};env.window.clearTimeout=()=>{};
 env.document={hidden:true,addEventListener:(_,f)=>{visible=f;}};
 const m=createSharedSession(env,s=>changed.push(s));m.restore();assert.equal(wait,2**31-1);
 timer();assert.equal(m.session.expiresAt,data.expiresAt);
 visible();assert.equal(changed.length,0);
 const real=Date.now;
 try{Date.now=()=>data.expiresAt;env.document.hidden=false;visible();}finally{Date.now=real;}
 assert.equal(m.session,null);assert.equal(store.has('wb-session'),false);assert.deepEqual(changed,[null]);
 visible();
});
test('bad managed responses and saved fields cannot become sessions',()=>{
 for(const invalid of [{sessionToken:'x'}, {expiresAt:1}, {expiresAt:'infinite'}, {authority:null}])assert.equal(normalizeSession({...persisted(),...invalid}),null);
 assert.equal(normalizeSession({...persisted(),canManage:'true'}).canManage,false);
});
test('late sign-in is discarded and revoked after cross-tab logout',async()=>{
 let release;
 const {env,store,listeners,calls}=managerEnv({reply:body=>body.action==='auth'?new Promise(resolve=>{release=resolve;}):{ok:true}});
 const m=createSharedSession(env);m.restore();
 const pending=m.loginGoogle('fixture');
 listeners.storage({key:'wb-session'});
 release({ok:true,...login()});await pending;
 assert.equal(store.has('wb-session'),false);assert.equal(m.session,null);
 assert.deepEqual(calls.map(x=>x.action),['auth','logout_session']);
});
test('logout clears immediately, uses keepalive, and reports server failure',async()=>{
 const data=persisted();const {env,store}=managerEnv({storage:{'wb-session':JSON.stringify(data)}});
 let failed,shown,release;
 env.location={hash:''};env.fetch=(_u,o)=>{assert.equal(o.keepalive,true);return new Promise(resolve=>{release=resolve;});};
 const screen=createScreenSession(env,{show:(s,reason)=>{shown=[s,reason];},onPending(){},onFailure:r=>{failed=r;}});
 screen.start();const pending=screen.logout();assert.equal(store.has('wb-session'),false);assert.deepEqual(shown,[null,'logout']);
 release({ok:true,json:async()=>({ok:false,error:'busy'})});await pending;assert.equal(failed,'logout');
});
test('other deployment stays intact if it replaces storage before expiry',()=>{
 const prior=persisted(),replacement={...login('b'.repeat(64),prior.expiresAt+86400000),authority:'https://example.invalid/staging'};
 const a=managerEnv({storage:{'wb-session':JSON.stringify(prior)}});let timer;
 a.env.window.setTimeout=f=>{timer=f;return 1;};
 const m=createSharedSession(a.env);m.restore();a.store.set('wb-session',JSON.stringify(replacement));
 const real=Date.now;
 try{Date.now=()=>prior.expiresAt;timer();}finally{Date.now=real;}
 assert.equal(m.session,null);assert.deepEqual(JSON.parse(a.store.get('wb-session')),replacement);
});
test('an obsolete failed response cannot restore or revoke the currently shared login',async()=>{
 const original=persisted();
 let respond;
 const a=managerEnv({reply:()=>new Promise(resolve=>{respond=resolve;})});
 const m=createSharedSession(a.env);m.restore();const waiting=m.loginGoogle('fixture');
 a.store.set('wb-session',JSON.stringify(original));a.listeners.storage({key:'wb-session'});
 respond({ok:true,...original});await waiting;
 assert.deepEqual(m.session,original);assert.equal(a.calls.length,1);
});
