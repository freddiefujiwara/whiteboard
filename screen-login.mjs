// The one Google sign-in button flow for 表示・投稿・鍵. Screens differ
// only in their guard, what they show while waiting, and whether the
// One Tap prompt appears; the retry-until-the-library-loads loop and the
// button rendering live here so the three screens cannot drift apart.
export function createGoogleLogin({getGoogle,clientId,button,callback,setTimeout,prompt=false,canStart,onBlocked,onStart,markStarted}){
 const start=()=>{
  if(canStart&&!canStart()){onBlocked?.();return;}
  onStart?.();
  const google=getGoogle();
  if(!google?.accounts?.id){setTimeout(start,300);return;}
  markStarted?.();
  google.accounts.id.initialize({client_id:clientId(),callback});
  google.accounts.id.renderButton(button(),{theme:'outline',size:'large'});
  if(prompt)google.accounts.id.prompt();
 };
 return start;
}
