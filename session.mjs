// Shared login session for the display, post, and magic-admin screens.
// One saved object: the realtime session (endpoint/viewToken) plus, when the
// user signed in with Google, the Google credential the magic-admin screen
// needs. A magic-link login has no credential, so it cannot open admin.
export const SESSION_KEY='wb-session';
export const LEGACY_CREDENTIAL_KEY='wb-magic-credential';
export function readSession(storage){
 try{const saved=JSON.parse(storage.getItem(SESSION_KEY)||'null');return saved&&typeof saved==='object'?saved:null;}catch{return null;}
}
function writeSession(storage,session){
 try{storage.setItem(SESSION_KEY,JSON.stringify(session));storage.removeItem(LEGACY_CREDENTIAL_KEY);}catch{}
}
export function saveSession(storage,session,credential){
 const existing=readSession(storage);
 const kept=credential||session.credential||existing?.credential;
 writeSession(storage,kept?{...session,credential:kept}:session);
}
export function saveCredential(storage,credential){
 writeSession(storage,{...readSession(storage),credential});
}
export function readCredential(storage){
 const saved=readSession(storage);
 if(typeof saved?.credential==='string'&&saved.credential)return saved.credential;
 let legacy=null;try{legacy=storage.getItem(LEGACY_CREDENTIAL_KEY);}catch{}
 if(typeof legacy==='string'&&legacy){saveCredential(storage,legacy);return legacy;}
 return null;
}
export function clearCredential(storage){
 const saved=readSession(storage);
 try{
  if(saved?.endpoint||saved?.viewToken){const {credential,...rest}=saved;storage.setItem(SESSION_KEY,JSON.stringify(rest));}
  else storage.removeItem(SESSION_KEY);
  storage.removeItem(LEGACY_CREDENTIAL_KEY);
 }catch{}
}
export function clearSession(storage){
 try{storage.removeItem(SESSION_KEY);storage.removeItem(LEGACY_CREDENTIAL_KEY);}catch{}
}
