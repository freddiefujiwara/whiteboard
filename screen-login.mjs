// The one Google sign-in button flow for 表示・投稿・鍵. Screens differ
// only in their guard, what they show while waiting, and whether the
// One Tap prompt appears; the retry-until-the-library-loads loop, the
// button rendering and the on-demand library fetch live here so the three
// screens cannot drift apart.
const GSI_SRC='https://accounts.google.com/gsi/client';
export function createGoogleLogin({getGoogle,clientId,button,callback,setTimeout,prompt=false,canStart,onBlocked,onStart,markStarted,document}){
 let loading=false;
 // The Google Identity library is about 107 KB, so it is fetched the first time
 // a screen actually shows the sign-in button, not on every page load.
 const load=()=>{
  if(loading)return;
  loading=true;
  const head=document?.head;
  if(!head)return;
  const script=document.createElement('script');
  script.src=GSI_SRC;script.async=true;
  head.appendChild(script);
 };
 const start=()=>{
  if(canStart&&!canStart()){onBlocked?.();return;}
  onStart?.();
  const google=getGoogle();
  if(!google?.accounts?.id){load();setTimeout(start,300);return;}
  markStarted?.();
  google.accounts.id.initialize({client_id:clientId(),callback});
  google.accounts.id.renderButton(button(),{theme:'outline',size:'large'});
  if(prompt)google.accounts.id.prompt();
 };
 return start;
}
