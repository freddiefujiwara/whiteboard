// One shared session for the display, post, and magic-admin screens.
// Every screen restores, logs in, logs out, and watches for changes through
// this module only; no screen keeps its own credential or restore path.
// The saved object is the realtime session (endpoint/viewToken) plus, for a
// Google login, the admin proof (adminToken issued by GAS, or the Google
// credential until GAS issues one). A magic-link login is the same session
// without the admin permission, so it cannot open magic administration.
export const SESSION_KEY='wb-session';
export const LEGACY_CREDENTIAL_KEY='wb-magic-credential';
const text=value=>typeof value==='string'&&value?value:null;
export function normalizeSession(raw){
 if(!raw||typeof raw!=='object')return null;
 const session={};
 if(text(raw.endpoint))session.endpoint=raw.endpoint;
 if(text(raw.viewToken))session.viewToken=raw.viewToken;
 if(text(raw.adminToken))session.adminToken=raw.adminToken;
 if(text(raw.credential))session.credential=raw.credential;
 if(raw.admin===true||session.adminToken)session.admin=true;
 return Object.keys(session).length?session:null;
}
export const isLoggedIn=session=>Boolean(session?.endpoint&&session?.viewToken);
export const hasAdmin=session=>Boolean(session?.adminToken||session?.credential);
export function readSession(storage){
 try{return normalizeSession(JSON.parse(storage.getItem(SESSION_KEY)||'null'));}catch{return null;}
}
function writeSession(storage,session){
 try{
  if(session)storage.setItem(SESSION_KEY,JSON.stringify(session));
  else storage.removeItem(SESSION_KEY);
  storage.removeItem(LEGACY_CREDENTIAL_KEY);
 }catch{}
 return session;
}
// Merge an auth/magic response into the previous session. Logging in again
// (including by magic link) never drops an admin permission already held.
export function mergeSession(previous,response,credential){
 const next=normalizeSession(response)??{};
 if(!next.endpoint)next.endpoint=previous?.endpoint;
 if(!next.viewToken)next.viewToken=previous?.viewToken;
 if(!next.adminToken&&previous?.adminToken)next.adminToken=previous.adminToken;
 const kept=next.adminToken?null:text(credential)??previous?.credential;
 if(kept)next.credential=kept;else delete next.credential;
 if(next.adminToken||next.credential)next.admin=true;else delete next.admin;
 return normalizeSession(next);
}
export function saveSession(storage,session,credential){
 return writeSession(storage,mergeSession(readSession(storage),session,credential));
}
export function saveCredential(storage,credential){
 return writeSession(storage,mergeSession(readSession(storage),{},credential));
}
export function readCredential(storage){
 const saved=readSession(storage);
 if(saved?.credential)return saved.credential;
 let legacy=null;try{legacy=storage.getItem(LEGACY_CREDENTIAL_KEY);}catch{}
 if(text(legacy)){saveCredential(storage,legacy);return legacy;}
 return null;
}
// Drop only the admin proof (expired credential / rejected admin token);
// the shared viewing session itself stays logged in on every screen.
export function clearAdmin(storage){
 const saved=readSession(storage);
 if(!saved)return null;
 const {adminToken,credential,admin,...rest}=saved;
 return writeSession(storage,normalizeSession(rest));
}
export const clearCredential=clearAdmin;
export function clearSession(storage){writeSession(storage,null);}

async function postJson(env,body){
 const res=await env.fetch(env.window.BOARD_ENDPOINT,{method:'POST',credentials:'omit',cache:'no-store',headers:{'Content-Type':'text/plain;charset=UTF-8'},signal:env.AbortSignal.timeout(30000),body:JSON.stringify(body)});
 const data=await res.json();
 if(!res.ok||data?.ok!==true)throw Object.assign(Error(data?.error||'auth failed'),{authRejected:data?.error==='forbidden'});
 return data;
}
// The single session manager all three screens use. onChange(session) fires
// when another tab changes the session, so every open screen reflects the
// same state immediately; a screen handles its own login/logout directly.
export function createSharedSession(env,onChange=()=>{}){
 const storage=env.localStorage;
 let current=null,revision=0,upgrading=false;
 const apply=(session,external=false)=>{current=session;revision++;if(external)onChange(session);return session;};
 const restore=()=>{
  let saved=readSession(storage);
  if(!saved?.credential&&!saved?.adminToken){
   const legacy=readCredential(storage);
   if(legacy)saved=readSession(storage);
  }
  apply(saved);
  // A session saved before admin tokens existed holds only the ~1-hour
  // Google credential. Exchange it for the 30-day admin token in the
  // background on whichever screen opens first, instead of letting it
  // expire and cutting only the magic screen.
  if(isLoggedIn(saved)&&saved.credential&&!saved.adminToken&&env.window.BOARD_ENDPOINT&&!upgrading){
   upgrading=true;
   login({action:'auth',credential:saved.credential},true)
    .catch(()=>{})
    .finally(()=>{upgrading=false;});
  }
  return saved;
 };
 const login=async(body,notify=false)=>{
  const started=revision;
  let data;
  try{data=await postJson(env,body);}
  catch(error){
   // Only an explicit rejection means the credential expired; a transient
   // network/GAS failure must never drop the saved session. If another
   // tab changed the session meanwhile, its state wins.
   if(error.authRejected&&started===revision&&body.credential&&!readSession(storage)?.adminToken)apply(clearAdmin(storage));
   throw error;
  }
  if(started!==revision)return current;
  // Merge against the freshest saved session, not this tab's stale copy,
  // so a login here cannot clobber another tab's newer permission.
  const session=mergeSession(readSession(storage),data,body.credential);
  if(!isLoggedIn(session)||!/^https?:\/\//.test(session.endpoint))throw Error('auth failed');
  return apply(writeSession(storage,session),notify);
 };
 const manager={
  get session(){return current;},
  restore,
  loginGoogle:credential=>login({action:'auth',credential}),
  loginMagic:token=>login({action:'magic',token}),
  // Admin operations carry the shared session's admin proof, whichever
  // screen obtained it. A rejected proof is dropped, not the session.
  adminRequest:async(action,fields={})=>{
   const started=revision;
   const saved=readSession(storage)??current;
   const proof=saved?.adminToken?{adminToken:saved.adminToken}:{credential:saved?.credential};
   let result;
   try{result=await postJson(env,{action,...proof,...fields});}
   catch(error){
    // Only an explicit rejection drops the admin proof; a transient
    // failure keeps the shared session exactly as it was.
    if(error.authRejected&&started===revision)apply(clearAdmin(storage));
    throw error;
   }
   if(started!==revision)throw Error('session changed');
   // GAS re-issues the admin token on admin calls: rolling renewal keeps
   // the same session alive instead of expiring 30 days after login.
   if(typeof result.adminToken==='string'&&result.adminToken)
    apply(writeSession(storage,mergeSession(readSession(storage),{adminToken:result.adminToken})));
   return result;
  },
  logout:()=>{
   clearSession(storage);
   try{(env.google??env.window.google)?.accounts?.id?.disableAutoSelect();}catch{}
   return apply(null);
  },
 };
 env.window.addEventListener?.('storage',event=>{
  if(event.key!==SESSION_KEY&&event.key!==LEGACY_CREDENTIAL_KEY&&event.key!==null)return;
  const next=readSession(storage);
  if(JSON.stringify(next)!==JSON.stringify(current))apply(next,true);
 });
 return manager;
}
// Common startup and login flow. Screens render their own authorized controls.
export function createScreenSession(env,{show,onFailure,onPending}){
 const {window,location,history}=env;
 const shared=createSharedSession(env,session=>show(session,'storage'));
 const authenticate=async({credential,token})=>{
  onPending();
  let session;
  try{session=token?await shared.loginMagic(token):await shared.loginGoogle(credential);}
  catch{
   await show(shared.session,'failed');
   onFailure();return;
  }
  if(token&&isLoggedIn(session)){
   const fragment=new URLSearchParams((location.hash??'').slice(1));
   fragment.delete('magic');
   const u=new URL(location.href);u.hash=fragment.toString();
   try{history?.replaceState(history.state,'',u.pathname+u.search+u.hash);}catch{}
  }
  await show(session,'login');
 };
 return {
  get session(){return shared.session;},
  adminRequest:shared.adminRequest,
  authenticate,
  start:()=>{
   const saved=shared.restore();
   const token=new URLSearchParams((location.hash??'').slice(1)).get('magic');
   if(window.BOARD_ENDPOINT&&token)return authenticate({token});
   if(window.BOARD_ENDPOINT&&!isLoggedIn(saved)&&saved?.credential)return authenticate({credential:saved.credential});
   return show(saved,'restore');
  },
  logout:()=>show(shared.logout(),'logout'),
 };
}
// HTML is cached by the host for up to 10 minutes, so a just-deployed build
// can lag behind on a phone. Poll the build marker without cache and reload
// once when a newer build appears, instead of waiting for the cache.
export function watchBuildVersion(env,{intervalMs=60000}={}){
 const meta=env.document.querySelector('meta[name="whiteboard-build"]');
 const current=meta?.content;
 if(!/^[a-f0-9]{20}$/.test(current??''))return ()=>{};
 let stopped=false,checking=false;
 const check=async()=>{
  if(stopped||checking||env.document.hidden)return;
  checking=true;
  try{
   const url=new URL('.',env.location.href);
   url.searchParams.set('wb_check',String(Date.now()));
   const response=await env.fetch(url,{cache:'no-store',signal:env.AbortSignal.timeout(5000)});
   if(!response.ok)return;
   const newest=(await response.text()).match(/name="whiteboard-build" content="([a-f0-9]{20})"/)?.[1];
   if(newest&&newest!==current&&!stopped){stopped=true;env.location.reload();}
  }catch{}finally{checking=false;}
 };
 check();
 const timer=env.setInterval(check,intervalMs);
 const onVisible=()=>{if(!env.document.hidden)check();};
 env.document.addEventListener?.('visibilitychange',onVisible);
 return ()=>{stopped=true;env.clearInterval(timer);};
}
