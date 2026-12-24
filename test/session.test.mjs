import test from 'node:test';import assert from 'node:assert/strict';
import {readSession,clearSession,normalizeSession,mergeSession,isLoggedIn,createSharedSession,createScreenSession,watchBuildVersion} from '../session.mjs';
function managerEnv(opts={}){
 const store=new Map(Object.entries(opts.storage||{}));
 const listeners={},calls=[];
 const env={
  window:{BOARD_ENDPOINT:'https://example.invalid/gas',google:opts.google,addEventListener:(k,f)=>{listeners[k]=f;}},
  localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
  fetch:async(u,o)=>{const body=JSON.parse(o.body);calls.push(body);
   const data=opts.reply?opts.reply(body):{ok:true,endpoint:'https://example.invalid/live',viewToken:'vt',admin:true,adminToken:'at'};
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
 listeners.storage({key:'other'});listeners.storage({key:'wb-session'});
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
 assert.equal(mergeSession(null,null),null);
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
test('merge keeps previous endpoint and build watch tolerates fetch failure',async()=>{
 assert.deepEqual(mergeSession({endpoint:'e',viewToken:'v',adminToken:'at'},{}),
  {endpoint:'e',viewToken:'v'});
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
