// Screensaver prevention. TV-like browsers (or ?tv=1) keep the strong
// form that works on TVs: wake lock + silent video + tick + fullscreen.
// PC/phone get Wake Lock only: no video, no timer, no fullscreen, so
// no battery drain or flicker beyond the lock itself.
// A TV whose own idle timer overrides the browser can still blank;
// that case needs the TV's screensaver / auto-off setting changed.
const TV_UA=/smart-?tv|tizen|web0s|webos|android tv|googletv|google tv|bravia|aft[a-z0-9]|crkey|hbbtv|netcast|viera|philipstv|appletv|roku|fire tv/i;
// 2s, 16x16, silent. Muted looping playback is what some TV browsers
// count as activity; it is never visible or audible.
const SILENT_VIDEO='data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAXAbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAB9AAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAll0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAB9AAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAfQAAAAAAABAAAAAAHRbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAgABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABfG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAATxzdGJsAAAAuHN0c2QAAAAAAAAAAQAAAKhhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2MC4zMS4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAALmF2Y0MBQsAe/+EAFmdCwB7ZHsBEAAADAAQAAAMACDxYuSABAAVoy4PLIAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAApAAAAKQAAAABhzdHRzAAAAAAAAAAEAAAACAABAAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAABAAAAAQAAABxzdHN6AAAAAAAAAAAAAAACAAAChgAAAAoAAAAYc3RjbwAAAAAAAAACAAAGBQAACKsAAAKRdHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAgAAAAAAAAfQAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAJGVkdHMAAAAcZWxzdAAAAAAAAAABAAAH0AAABAAAAQAAAAACCW1kaWEAAAAgbWRoZAAAAAAAAAAAAAAAAAAAH0AAAEKAVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5kbGVyAAAAAbRtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAXhzdGJsAAAAfnN0c2QAAAAAAAAAAQAAAG5tcDRhAAAAAAAAAAEAAAAAAAAAAAABABAAAAAAH0AAAAAAADZlc2RzAAAAAAOAgIAlAAIABICAgBdAFQAAAAAAH0AAAAE/BYCAgAUViFblAAaAgIABAgAAABRidHJ0AAAAAAAAH0AAAAE/AAAAIHN0dHMAAAAAAAAAAgAAABAAAAQAAAAAAQAAAoAAAAAoc3RzYwAAAAAAAAACAAAAAQAAAAEAAAABAAAAAgAAAAgAAAABAAAAWHN0c3oAAAAAAAAAAAAAABEAAAAVAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAAAQAAAAEAAAABAAAABxzdGNvAAAAAAAAAAMAAAXwAAAIiwAACLUAAAAac2dwZAEAAAByb2xsAAAAAgAAAAH//wAAABxzYmdwAAAAAHJvbGwAAAABAAAAEQAAAAEAAABidWR0YQAAAFptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAAC1pbHN0AAAAJal0b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYwLjE2LjEwMAAAAAhmcmVlAAAC7W1kYXTeAgBMYXZjNjAuMzEuMTAyAAIwQA4AAAJwBgX//2zcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5ZjkgLSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MCByZWY9MyBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgxOjB4MTExIG1lPWhleCBzdWJtZT03IHBzeT0xIHBzeV9yZD0xLjAwOjAuMDAgbWl4ZWRfcmVmPTEgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0xIDh4OGRjdD0wIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PS0yIHRocmVhZHM9MSBsb29rYWhlYWRfdGhyZWFkcz0xIHNsaWNlZF90aHJlYWRzPTAgbnI9MCBkZWNpbWF0ZT0xIGludGVybGFjZWQ9MCBibHVyYXlfY29tcGF0PTAgY29uc3RyYWluZWRfaW50cmE9MCBiZnJhbWVzPTAgd2VpZ2h0cD0wIGtleWludD0yNTAga2V5aW50X21pbj0xIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAADmWIhAW///8PRQABT3+AARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAcAAAAGQZo4CvqAARggBwEYIAcBGCAHARggBwEYIAcBGCAHARggBwEYIAc=';
export const TV_TICK_MS=10_000;

export function isTv({userAgent='',search=''}={}){
 const tv=new URLSearchParams(search).get('tv');
 if(tv==='1')return true;
 if(tv==='0')return false;
 return TV_UA.test(userAgent);
}

export function initialKeepAwake({stored,userAgent='',search=''}={}){
 return stored==='1'||(stored!=='0'&&isTv({userAgent,search}));
}
export function startTvKeepAwake(env){
 const {navigator={},location}=env;
 if(!isTv({userAgent:navigator.userAgent,search:location.search}))return {enabled:false,stop(){}};
 return startKeepAwake(env);
}
export function startKeepAwake(env,{fullscreen=false}={}){
 const {document,navigator={},location,setInterval,clearInterval}=env;
 const tv=isTv({userAgent:navigator.userAgent,search:location?.search});
 document.body.dataset.tvKeepAwake='1';
 let sentinel=null,stopped=false,on=false;
 async function acquire(){
  if(stopped||document.hidden||sentinel||!navigator.wakeLock?.request)return;
  try{
   sentinel=await navigator.wakeLock.request('screen');
   if(stopped){sentinel.release?.()?.catch?.(()=>{});sentinel=null;return;}
   sentinel.addEventListener?.('release',()=>{sentinel=null;});
  }catch{sentinel=null;}
 }
 let video=null,dot=null,timer=null;
 if(tv){
 video=document.createElement('video');
 video.id='tv-keep-awake-video';video.muted=true;video.loop=true;video.playsInline=true;
 video.setAttribute?.('aria-hidden','true');
 Object.assign(video.style,{position:'fixed',inset:'0',width:'100%',height:'100%',opacity:'0.01',pointerEvents:'none',objectFit:'cover'});
 video.src=SILENT_VIDEO;
 document.body.appendChild(video);
 dot=document.createElement('div');
 dot.id='tv-keep-awake-dot';
 dot.setAttribute?.('aria-hidden','true');
 Object.assign(dot.style,{position:'fixed',right:'0',bottom:'0',width:'1px',height:'1px',opacity:'0.01',background:'#ffffff',pointerEvents:'none'});
 document.body.appendChild(dot);
 }
 function play(){
  if(!video)return;
  if(document.hidden)return;
  video.play?.()?.catch?.(()=>{});
 }
 if(tv)timer=setInterval(()=>{
  if(document.hidden)return;
  on=!on;dot.style.opacity=on?'0.02':'0.01';play();
 },TV_TICK_MS);
 const onVisibility=()=>{
  if(document.hidden)video?.pause?.();
  else{acquire();play();}
 };
 document.addEventListener('visibilitychange',onVisibility);
 acquire();play();
 if(tv&&fullscreen)document.documentElement?.requestFullscreen?.()?.catch?.(()=>{});
 return {enabled:true,stop(){
  if(stopped)return;
  stopped=true;if(timer!==null)clearInterval(timer);delete document.body.dataset.tvKeepAwake;
  document.removeEventListener?.('visibilitychange',onVisibility);
  video?.pause?.();video?.remove?.();dot?.remove?.();
  if(tv&&fullscreen&&document.fullscreenElement)document.exitFullscreen?.()?.catch?.(()=>{});
  sentinel?.release?.()?.catch?.(()=>{});
  sentinel=null;
 }};
}
