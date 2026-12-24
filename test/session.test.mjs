import test from 'node:test';import assert from 'node:assert/strict';
import {readSession,saveSession,saveCredential,readCredential,clearAdmin,clearSession,normalizeSession,mergeSession,isLoggedIn,hasAdmin,createSharedSession,createScreenSession,watchBuildVersion} from '../session.mjs';
function storage(initial={}){
 const store=new Map(Object.entries(initial));
 return {store,getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
}
const throwing={getItem(){throw Error();},setItem(){throw Error();},removeItem(){throw Error();}};
test('one saved object holds the session and its admin permission',()=>{
 const s=storage();
 assert.equal(readSession(s),null);assert.equal(readCredential(s),null);
 saveCredential(s,'cred');assert.deepEqual(readSession(s),{credential:'cred',admin:true});assert.equal(readCredential(s),'cred');
 saveSession(s,{endpoint:'https://example.invalid/',viewToken:'vt',admin:false});
 assert.deepEqual(readSession(s),{endpoint:'https://example.invalid/',viewToken:'vt',credential:'cred',admin:true});
 saveSession(s,{endpoint:'https://example.invalid/',viewToken:'vt2',admin:true,adminToken:'at'},'cred2');
 assert.deepEqual(readSession(s),{endpoint:'https://example.invalid/',viewToken:'vt2',adminToken:'at',admin:true});
 assert.equal(readCredential(s),null);
 clearAdmin(s);
 assert.deepEqual(readSession(s),{endpoint:'https://example.invalid/',viewToken:'vt2'});
 clearSession(s);assert.equal(readSession(s),null);
 assert.equal(normalizeSession(null),null);assert.equal(normalizeSession('x'),null);
 assert.equal(normalizeSession({endpoint:1,viewToken:'',admin:'yes'}),null);
 assert.equal(isLoggedIn({endpoint:'e',viewToken:'v'}),true);assert.equal(isLoggedIn({endpoint:'e'}),false);
 assert.equal(hasAdmin({adminToken:'a'}),true);assert.equal(hasAdmin({credential:'c'}),true);assert.equal(hasAdmin({}),false);
 assert.equal(mergeSession(null,null),null);
});
test('migrates the legacy credential key and clears credential-only sessions',()=>{
 const s=storage({'wb-magic-credential':'legacy'});
 assert.equal(readCredential(s),'legacy');
 assert.equal(s.store.has('wb-magic-credential'),false);
 assert.deepEqual(readSession(s),{credential:'legacy',admin:true});
 clearAdmin(s);assert.equal(readSession(s),null);
 const t=storage({'wb-session':'broken','wb-magic-credential':''});
 assert.equal(readSession(t),null);assert.equal(readCredential(t),null);
 const u=storage({'wb-session':'"text"'});
 assert.equal(readSession(u),null);
});
test('storage failures are ignored',()=>{
 assert.equal(readSession(throwing),null);assert.equal(readCredential(throwing),null);
 saveSession(throwing,{viewToken:'vt'});saveCredential(throwing,'cred');
 clearAdmin(throwing);clearSession(throwing);
});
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
test('shared manager: google and magic login, admin request, logout, other-tab changes',async()=>{
 const changes=[];
 const {env,store,listeners,calls}=managerEnv({google:{accounts:{id:{disableAutoSelect(){}}}}});
 const shared=createSharedSession(env,s=>changes.push(s));
 assert.equal(shared.restore(),null);
 const session=await shared.loginGoogle('cred');
 assert.equal(session.adminToken,'at');assert.equal(session.credential,undefined);
 assert.equal(shared.session,session);
 assert.deepEqual(await shared.adminRequest('magic_admin_status'),{ok:true,endpoint:'https://example.invalid/live',viewToken:'vt',admin:true,adminToken:'at'});
 assert.equal(calls.at(-1).adminToken,'at');
 // Magic login afterwards keeps the admin permission of the same session.
 const magic=await shared.loginMagic('tok');
 assert.equal(magic.adminToken,'at');
 // Another tab logs out: reflected immediately.
 store.delete('wb-session');listeners.storage({key:'wb-session'});
 assert.equal(shared.session,null);assert.equal(changes.at(-1),null);
 // Unrelated keys and unchanged values do not fire.
 listeners.storage({key:'other'});listeners.storage({key:'wb-session'});
 assert.equal(changes.length,1);
 // Another tab logs in.
 store.set('wb-session',JSON.stringify({endpoint:'e',viewToken:'v'}));
 listeners.storage({key:null});
 assert.equal(shared.session.viewToken,'v');assert.equal(changes.length,2);
 shared.logout();
 assert.equal(store.has('wb-session'),false);assert.equal(shared.session,null);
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

test('shared manager: legacy restore, rejected credential and admin proof',async()=>{
 const a=managerEnv({storage:{'wb-magic-credential':'legacy'}});
 const sharedA=createSharedSession(a.env);
 assert.equal(sharedA.restore().credential,'legacy');
 assert.equal(a.store.has('wb-magic-credential'),false);
 const b=managerEnv({storage:{'wb-session':JSON.stringify({endpoint:'e',viewToken:'v',credential:'stale'})},
  reply:()=>({ok:false,error:'forbidden'})});
 const sharedB=createSharedSession(b.env);sharedB.restore();
 await assert.rejects(sharedB.loginGoogle('stale'));
 assert.deepEqual(JSON.parse(b.store.get('wb-session')),{endpoint:'e',viewToken:'v'});
 await assert.rejects(sharedB.adminRequest('magic_admin_status'));
 const c=managerEnv({storage:{'wb-session':JSON.stringify({endpoint:'e',viewToken:'v',adminToken:'bad'})},
  reply:()=>({ok:false,error:'forbidden'})});
 const sharedC=createSharedSession(c.env);sharedC.restore();
 await assert.rejects(sharedC.adminRequest('magic_admin_status'));
 assert.deepEqual(JSON.parse(c.store.get('wb-session')),{endpoint:'e',viewToken:'v'});
 const d=managerEnv({reply:()=>({ok:true})});
 const sharedD=createSharedSession(d.env);
 await assert.rejects(sharedD.loginMagic('tok'),/auth failed/);
 const e=managerEnv({reply:body=>body.action==='auth'?{ok:false}:{ok:true,active:true,token:'x'.repeat(40)}});
 const sharedE=createSharedSession(e.env);
 sharedE.restore();
 await assert.rejects(sharedE.loginGoogle('x'));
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
  {endpoint:'e',viewToken:'v',adminToken:'at',admin:true});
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

test('transient failures never drop the saved session or admin permission',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 // Network failure during credential exchange: credential is kept.
 const a=managerEnv({storage:{'wb-session':JSON.stringify({endpoint:'e',viewToken:'v',credential:'cred'})}});
 a.env.fetch=async()=>{throw Error('down');};
 const sharedA=createSharedSession(a.env);sharedA.restore();await tick();
 assert.deepEqual(JSON.parse(a.store.get('wb-session')),{endpoint:'e',viewToken:'v',credential:'cred'});
 await assert.rejects(sharedA.adminRequest('magic_admin_status'));
 assert.equal(JSON.parse(a.store.get('wb-session')).credential,'cred');
 // GAS error other than forbidden (busy/500) also keeps the admin token.
 const b=managerEnv({storage:{'wb-session':JSON.stringify({endpoint:'e',viewToken:'v',adminToken:'at'})},
  reply:()=>({ok:false,error:'busy'})});
 const sharedB=createSharedSession(b.env);sharedB.restore();
 await assert.rejects(sharedB.adminRequest('magic_admin_status'));
 assert.equal(JSON.parse(b.store.get('wb-session')).adminToken,'at');
 await assert.rejects(sharedB.loginGoogle('cred'));
 assert.equal(JSON.parse(b.store.get('wb-session')).adminToken,'at');
});
test('restore exchanges a saved credential for an admin token in the background',async()=>{
 const tick=()=>new Promise(r=>setTimeout(r,0));
 const changes=[];
 const a=managerEnv({storage:{'wb-session':JSON.stringify({endpoint:'e',viewToken:'v',credential:'cred'})}});
 const shared=createSharedSession(a.env,s=>changes.push(s));
 const saved=shared.restore();
 assert.equal(saved.credential,'cred');
 await tick();await tick();
 const stored=JSON.parse(a.store.get('wb-session'));
 assert.equal(stored.adminToken,'at');assert.equal(stored.credential,undefined);
 assert.equal(changes.at(-1).adminToken,'at');
 assert.equal(a.calls[0].action,'auth');
});
test('admin request rolls the admin token forward',async()=>{
 let n=0;
 const a=managerEnv({storage:{'wb-session':JSON.stringify({endpoint:'e',viewToken:'v',adminToken:'old'})},
  reply:()=>({ok:true,active:true,token:'x'.repeat(40),adminToken:'new'+(++n)})});
 const shared=createSharedSession(a.env);shared.restore();
 await shared.adminRequest('magic_admin_status');
 assert.equal(JSON.parse(a.store.get('wb-session')).adminToken,'new1');
 await shared.adminRequest('magic_admin_status');
 assert.equal(a.calls.at(-1).adminToken,'new1');
 assert.equal(JSON.parse(a.store.get('wb-session')).adminToken,'new2');
});
test('login merges against the freshest saved session, not a stale tab copy',async()=>{
 const a=managerEnv({reply:body=>body.action==='magic'
  ?{ok:true,endpoint:'https://example.invalid/live',viewToken:'v',admin:false}
  :{ok:true,endpoint:'https://example.invalid/live',viewToken:'v',admin:true,adminToken:'at'}});
 const shared=createSharedSession(a.env);shared.restore();
 await shared.loginMagic('tok');
 // Another tab then gains admin permission; this tab must not clobber it.
 a.store.set('wb-session',JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'v',adminToken:'at',admin:true}));
 const again=await shared.loginMagic('tok');
 assert.equal(again.adminToken,'at');
 assert.equal(JSON.parse(a.store.get('wb-session')).adminToken,'at');
});
