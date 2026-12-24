// Every screen talks to GAS and the realtime server the same way:
// a JSON body sent as text/plain (no CORS preflight), no credentials,
// no cache. Timeout, mode and keepalive stay per-caller choices.
export function jsonPost(fetch,url,body,{signal,mode,keepalive}){
 return fetch(url,{method:'POST',...(mode?{mode}:{}),credentials:'omit',cache:'no-store',
  ...(keepalive?{keepalive:true}:{}),headers:{'Content-Type':'text/plain;charset=UTF-8'},
  ...(signal?{signal}:{}),body:JSON.stringify(body)});
}
