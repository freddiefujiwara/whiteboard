import {jsonPost} from './transport.mjs';
// Shared browser session for viewing, posting, and owner-only key management.
export const SESSION_KEY='wb-session';
export const LEGACY_CREDENTIAL_KEY='wb-magic-credential';
const text=value=>typeof value==='string'&&value?value:null;
export function normalizeSession(raw){
 if(!raw||typeof raw!=='object')return null;
 const session={};
 if(text(raw.endpoint))session.endpoint=raw.endpoint;
 if(text(raw.viewToken))session.viewToken=raw.viewToken;
 if(raw.sessionToken!==undefined){
  if(!/^[a-f0-9]{64}$/.test(raw.sessionToken)||!Number.isSafeInteger(raw.expiresAt)||raw.expiresAt<=Date.now()||!text(raw.authority))return null;
  Object.assign(session,{sessionToken:raw.sessionToken,expiresAt:raw.expiresAt,canManage:raw.canManage===true,authority:raw.authority});
 }
 return Object.keys(session).length?session:null;
}
export const isLoggedIn=session=>Boolean(session?.endpoint&&session?.viewToken);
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
export function clearSession(storage){writeSession(storage,null);}

export async function postJson(env,body){
 const res=await jsonPost(env.fetch,env.window.BOARD_ENDPOINT,body,{signal:env.AbortSignal.timeout(30000),keepalive:body.action==='logout_session'});
 const data=await res.json();
 if(!res.ok||data?.ok!==true)throw Object.assign(Error(data?.error||'auth failed'),{authRejected:data?.error==='forbidden'});
 return data;
}
// The single session manager all three screens use. onChange(session) fires
// when another tab changes the session, so every open screen reflects the
// same state immediately; a screen handles its own login/logout directly.
export function createSharedSession(env,onChange=()=>{}){
 const storage=env.localStorage;
 let current=null,revision=0,timer;
 const gateway=env.window.BOARD_ENDPOINT;
 const belongs=saved=>!saved?.sessionToken||saved.authority===gateway;
 const local=()=>{const saved=readSession(storage);return belongs(saved)?saved:null;};
 const revoke=session=>session?.sessionToken?postJson(env,{action:'logout_session',sessionToken:session.sessionToken}):Promise.resolve();
 const expire=()=>{
  if(!current?.expiresAt)return;
  if(Date.now()<current.expiresAt){schedule();return;}
  const saved=readSession(storage);
  if(!saved)clearSession(storage);
  apply(belongs(saved)?saved:null,true);
 };
 const schedule=()=>{
  env.window.clearTimeout?.(timer);
  if(current?.expiresAt)timer=env.window.setTimeout?.(expire,Math.max(0,Math.min(2**31-1,current.expiresAt-Date.now())));
 };
 const apply=(session,external=false)=>{current=session;revision++;schedule();if(external)onChange(session);return session;};
 const restore=()=>{
  const saved=local();
  // Do not overwrite a different deployment's bound session.
  if(saved||!readSession(storage))writeSession(storage,saved);
  return apply(saved);
 };
 const login=async body=>{
  const started=revision;
  const data=await postJson(env,body);
  const incoming={...data,authority:gateway};
  if(started!==revision){
   if(data.sessionToken!==current?.sessionToken)void revoke(incoming).catch(()=>{});
   return current;
  }
  const session=normalizeSession(incoming);
  if(!isLoggedIn(session)||!/^https?:\/\//.test(session.endpoint))throw Error('auth failed');
  const previous=current??local();
  apply(writeSession(storage,session));
  if(previous?.sessionToken!==session.sessionToken)void revoke(previous).catch(()=>{});
  return session;
 };
 const manager={
  get session(){return current;},
  restore,
  loginGoogle:credential=>login({action:'auth',credential,sessionVersion:1}),
  loginMagic:token=>login({action:'magic',token}),
  logout:()=>{
   const previous=current??local();
   if(previous||!readSession(storage))clearSession(storage);
   try{(env.google??env.window.google)?.accounts?.id?.disableAutoSelect();}catch{}
   apply(null);
   return revoke(previous);
  },
 };
 env.window.addEventListener?.('storage',event=>{
  if(event.key!==SESSION_KEY&&event.key!==LEGACY_CREDENTIAL_KEY&&event.key!==null)return;
  const next=local();
  if(JSON.stringify(next)!==JSON.stringify(current)||!next)apply(next,true);
 });
 env.document?.addEventListener?.('visibilitychange',()=>{if(!env.document.hidden)expire();});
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
  authenticate,
  start:()=>{
   const saved=shared.restore();
   const token=new URLSearchParams((location.hash??'').slice(1)).get('magic');
   if(window.BOARD_ENDPOINT&&token)return authenticate({token});
   return show(saved,'restore');
  },
  logout:()=>{
   const pending=shared.logout();
   show(null,'logout');
   return pending.catch(()=>{if(!shared.session)onFailure('logout');});
  },
 };
}
// HTML is cached by the host for up to 10 minutes, so a just-deployed build
// can lag behind on a phone. Poll the build marker without cache and reload
// once when a newer build appears, instead of waiting for the cache.
export const isBuildVersion=value=>/^[a-f0-9]{20}$/.test(value??'');
// Fetch the deployed page without cache and read its build marker.
// Returns null when the fetch fails or the marker is absent; `parse`
// lets each screen read the marker the way it already did.
export async function fetchNewestBuild(env,parse){
 const url=new URL('.',env.location.href);
 url.searchParams.set('wb_check',String(Date.now()));
 const response=await env.fetch(url,{cache:'no-store',signal:env.AbortSignal.timeout(5000)});
 if(!response.ok)return null;
 return parse(await response.text());
}
export function watchBuildVersion(env,{intervalMs=60000}={}){
 const meta=env.document.querySelector('meta[name="whiteboard-build"]');
 const current=meta?.content;
 if(!isBuildVersion(current))return ()=>{};
 let stopped=false,checking=false;
 const check=async()=>{
  if(stopped||checking||env.document.hidden)return;
  checking=true;
  try{
   const newest=await fetchNewestBuild(env,text=>text.match(/name="whiteboard-build" content="([a-f0-9]{20})"/)?.[1]);
   if(newest&&newest!==current&&!stopped){stopped=true;env.location.reload();}
  }catch{}finally{checking=false;}
 };
 check();
 const timer=env.setInterval(check,intervalMs);
 const onVisible=()=>{if(!env.document.hidden)check();};
 env.document.addEventListener?.('visibilitychange',onVisible);
 return ()=>{stopped=true;env.clearInterval(timer);};
}
