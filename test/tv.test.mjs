import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isTv,startTvKeepAwake,startKeepAwake,initialKeepAwake,TV_TICK_MS} from '../tv.mjs';

const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};

function makeEnv(opts={}){
 const created=[],intervals=[],listeners={};
 const document={hidden:opts.hidden||false,
  body:{dataset:{},children:[],appendChild(el){this.children.push(el);}},
  createElement:tag=>{const el={tag,style:{},attrs:{},
   setAttribute(k,v){this.attrs[k]=v;},
   play:opts.play,pause:opts.pause,remove(){this.removed=true;}};
   if(opts.bare){delete el.setAttribute;delete el.remove;}
   created.push(el);return el;},
  addEventListener:(e,f)=>{listeners[e]=f;},
  removeEventListener:opts.bare?undefined:(e,f)=>{if(listeners[e]===f)delete listeners[e];}};
 const env={document,
  navigator:opts.navigator,
  location:{search:opts.search||''},
  setInterval:(f,ms)=>{intervals.push([f,ms]);return 7;},
  clearInterval:id=>{env.cleared=id;}};
 env.created=created;env.intervals=intervals;env.listeners=listeners;
 return env;
}

test('isTv: explicit flag wins, TV UA matches, PC/phone do not',()=>{
 assert.equal(isTv({search:'?tv=1'}),true);
 assert.equal(isTv({search:'?tv=0',userAgent:'SmartTV Tizen'}),false);
 assert.equal(isTv({userAgent:'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0)'}),true);
 assert.equal(isTv({userAgent:'Mozilla/5.0 (Web0S; Linux/SmartTV)'}),true);
 assert.equal(isTv({userAgent:'Mozilla/5.0 (Linux; Android TV 12; BRAVIA)'}),true);
 assert.equal(isTv({userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140'}),false);
 assert.equal(isTv({userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Safari'}),false);
 assert.equal(isTv(),false);
});

test('PC/phone: nothing is created, no timer, no wake lock',()=>{
 let wake=0;
 const env=makeEnv({navigator:{userAgent:'Mozilla/5.0 (iPhone) Safari',
  wakeLock:{request:async()=>{wake++;}}}});
 const keep=startTvKeepAwake(env);
 assert.equal(keep.enabled,false);
 keep.stop();
 assert.equal(env.created.length,0);
 assert.equal(env.intervals.length,0);
 assert.equal(env.document.body.children.length,0);
 assert.equal(env.document.body.dataset.tvKeepAwake,undefined);
 assert.equal(wake,0);
});

test('TV: wake lock, silent video, 1px dot and slow tick',async()=>{
 let plays=0,pauses=0,releases=0;const sentinelListeners={};
 const sentinel={addEventListener:(e,f)=>{sentinelListeners[e]=f;},
  release:async()=>{releases++;}};
 const env=makeEnv({search:'?tv=1',
  navigator:{userAgent:'PC',wakeLock:{request:async type=>{
   assert.equal(type,'screen');return sentinel;}}},
  play:()=>{plays++;return Promise.resolve();},
  pause:()=>{pauses++;}});
 const keep=startTvKeepAwake(env);
 await flush();
 assert.equal(keep.enabled,true);
 assert.equal(env.document.body.dataset.tvKeepAwake,'1');
 const [video,dot]=env.created;
 assert.equal(video.tag,'video');assert.equal(video.muted,true);
 assert.equal(video.loop,true);assert.equal(video.playsInline,true);
 assert.ok(video.src.startsWith('data:video/mp4;base64,'));
 assert.equal(video.style.width,'100%');assert.equal(video.style.height,'100%');assert.equal(dot.style.width,'1px');
 assert.equal(plays,1);
 assert.equal(env.intervals.length,1);
 assert.equal(env.intervals[0][1],TV_TICK_MS);
 assert.equal(TV_TICK_MS,10_000);
 env.intervals[0][0]();
 assert.equal(dot.style.opacity,'0.02');assert.equal(plays,2);
 env.intervals[0][0]();
 assert.equal(dot.style.opacity,'0.01');
 // hidden: pause, tick does nothing
 env.document.hidden=true;
 env.listeners.visibilitychange();
 assert.equal(pauses,1);
 env.intervals[0][0]();
 assert.equal(dot.style.opacity,'0.01');assert.equal(plays,3);
 // visible again: wake lock already held, video resumes
 env.document.hidden=false;
 env.listeners.visibilitychange();await flush();
 assert.equal(plays,4);
 // sentinel released by the browser: next visible re-acquires
 sentinelListeners.release();
 env.listeners.visibilitychange();await flush();
 keep.stop();await flush();
 assert.equal(env.cleared,7);
 assert.equal(video.removed,true);assert.equal(dot.removed,true);
 assert.equal(releases,1);
 assert.equal(env.listeners.visibilitychange,undefined);
 keep.stop();
 assert.equal(releases,1);
});

test('TV without wake lock / play / pause / remove still works',async()=>{
 const env=makeEnv({navigator:{userAgent:'SmartTV'},bare:true});
 const keep=startTvKeepAwake(env);
 await flush();
 assert.equal(keep.enabled,true);
 env.document.hidden=true;
 env.listeners.visibilitychange();
 env.intervals[0][0]();
 env.document.hidden=false;
 env.listeners.visibilitychange();await flush();
 keep.stop();
 assert.equal(env.cleared,7);
});

test('TV: wake lock rejection and play rejection are swallowed',async()=>{
 const env=makeEnv({search:'?tv=1',
  navigator:{wakeLock:{request:async()=>{throw Error('denied');}}},
  play:()=>Promise.reject(Error('autoplay'))});
 const keep=startTvKeepAwake(env);
 await flush();
 assert.equal(keep.enabled,true);
 keep.stop();
});

test('TV: sentinel without listener, release returning nothing',async()=>{
 const env=makeEnv({search:'?tv=1',
  navigator:{wakeLock:{request:async()=>({release:()=>undefined})}},
  play:()=>undefined,pause:()=>{}});
 const keep=startTvKeepAwake(env);
 await flush();
 keep.stop();await flush();
 assert.equal(env.cleared,7);
});

test('TV started hidden: no play or wake lock until visible',async()=>{
 let wake=0,plays=0;
 const env=makeEnv({search:'?tv=1',hidden:true,
  navigator:{wakeLock:{request:async()=>{wake++;return {release:async()=>{}};}}},
  play:()=>{plays++;return Promise.resolve();},pause:()=>{}});
 const keep=startTvKeepAwake(env);
 await flush();
 assert.equal(wake,0);assert.equal(plays,0);
 env.document.hidden=false;
 env.listeners.visibilitychange();await flush();
 assert.equal(wake,1);assert.equal(plays,1);
 keep.stop();
});

test('TV stopped before wake lock resolves does not re-acquire',async()=>{
 let resolveWake;const pending=new Promise(r=>{resolveWake=r;});
 const env=makeEnv({search:'?tv=1',
  navigator:{wakeLock:{request:()=>pending}},
  play:()=>Promise.resolve(),pause:()=>{}});
 const keep=startTvKeepAwake(env);
 keep.stop();
 let released=0;resolveWake({release:async()=>{released++;}});
 await flush();
 env.document.hidden=false;
 env.listeners.visibilitychange?.();
 await flush();
 assert.equal(keep.enabled,true);
 assert.equal(released,1);
});

test('initialKeepAwake: stored wins, TV default on, PC/phone off; startKeepAwake forces on',()=>{
 assert.equal(initialKeepAwake({stored:'1'}),true);
 assert.equal(initialKeepAwake({stored:'0',search:'?tv=1'}),false);
 assert.equal(initialKeepAwake({stored:null,search:'?tv=1'}),true);
 assert.equal(initialKeepAwake({}),false);
 const env=makeEnv({navigator:{userAgent:'iPhone'}});
 const keep=startKeepAwake(env);
 assert.equal(keep.enabled,true);keep.stop();
 assert.equal(env.document.body.dataset.tvKeepAwake,undefined);
});

test('fullscreen only when requested, exits on stop, failures swallowed',async()=>{
 let req=0,exit=0;
 const env=makeEnv({search:'?tv=1',navigator:{userAgent:'iPhone'}});
 env.document.documentElement={requestFullscreen:async()=>{req++;}};
 env.document.fullscreenElement={};env.document.exitFullscreen=async()=>{exit++;};
 const keep=startKeepAwake(env,{fullscreen:true});await flush();
 assert.equal(req,1);keep.stop();await flush();assert.equal(exit,1);
 const env2=makeEnv({search:'?tv=1',navigator:{}});
 env2.document.documentElement={requestFullscreen:()=>Promise.reject(Error('no'))};
 env2.document.fullscreenElement=null;env2.document.exitFullscreen=async()=>{exit++;};
 const k2=startKeepAwake(env2,{fullscreen:true});await flush();k2.stop();await flush();
 assert.equal(exit,1);
 const env3=makeEnv({search:'?tv=1',navigator:{}});
 const k3=startKeepAwake(env3,{fullscreen:true});k3.stop();
});

test('PC/phone keep-awake: Wake Lock only, no video/timer/fullscreen',async()=>{
 let wake=0,req=0,exit=0,releases=0;
 const env=makeEnv({navigator:{userAgent:'Mozilla/5.0 (iPhone) Safari',
  wakeLock:{request:async()=>{wake++;return {release:async()=>{releases++;}};}}}});
 env.document.documentElement={requestFullscreen:async()=>{req++;}};
 env.document.fullscreenElement={};env.document.exitFullscreen=async()=>{exit++;};
 const keep=startKeepAwake(env,{fullscreen:true});await flush();
 assert.equal(keep.enabled,true);
 assert.equal(wake,1);
 assert.equal(env.created.length,0);
 assert.equal(env.intervals.length,0);
 assert.equal(env.document.body.children.length,0);
 assert.equal(req,0);
 // hidden/visible: no video to pause, wake lock re-acquired after release
 env.document.hidden=true;env.listeners.visibilitychange();
 env.document.hidden=false;env.listeners.visibilitychange();await flush();
 keep.stop();await flush();
 assert.equal(exit,0);
 assert.equal(releases,1);
 assert.equal(env.cleared,undefined);
});
test('PC keep-awake without location still works',async()=>{
 const env=makeEnv({navigator:{userAgent:'PC'}});delete env.location;
 const keep=startKeepAwake(env);await flush();
 assert.equal(keep.enabled,true);assert.equal(env.created.length,0);keep.stop();
});
