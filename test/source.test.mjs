import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../source.mjs';
import {createApp as createLegacyApp} from '../test-support/retired/legacy-source.mjs';

const board={schema:1,demo:true,objects:[
 {id:'r',type:'rect',x:0,y:0,w:100,h:50,color:'#dbeafe'},
 {id:'t',type:'text',x:10,y:10,w:80,h:20,color:'#111111',text:'hi'},
 {id:'l',type:'line',x:0,y:60,w:100,h:2,color:'#333333'},
 {id:'i',type:'image',x:0,y:70,w:40,h:20,color:'#000000',src:'data:image/png;base64,AAAA'},
]};
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
// Canvas 2D stand-in for the common renderer: records every draw call.
function recordingContext(canvas){
 const calls=[];canvas.calls=calls;
 return new Proxy({calls},{get(t,k){if(k in t)return t[k];if(k==='measureText')return s=>({width:s.length*10});return (...a)=>{calls.push([k,...a]);};},set(t,k,v){calls.push(['set',k,v]);return true;}});
}
const painted=(canvas,method)=>canvas.calls.filter(c=>c[0]===method);

function makeEnv(opts={}){
 const els={};
 const el=id=>els[id]??={id,hidden:id!=='stage',textContent:'',clientWidth:1200,clientHeight:675,children:[],style:{},
  appendChild(c){this.children.push(c);},replaceChildren(...c){this.children=c;},
  listeners:{},attrs:{},setAttribute(k,v){this.attrs[k]=v;},addEventListener(e,f){this.listeners[e]=f;},
  getContext(){return this.ctx??=recordingContext(this);}};
 const docListeners=[];
 const document={hidden:false,body:{dataset:{},appendChild:el=>{env.appended=el;}},
  createElement:tag=>({tag,children:[],style:{},className:'',textContent:'',listeners:{},attrs:{},setAttribute(k,v){this.attrs[k]=v;},addEventListener(e,f){this.listeners[e]=f;},
   appendChild(c){this.children.push(c);},replaceChildren(...c){this.children=c;}}),
  execCommand:opts.execCopy||(()=>true),
  getElementById:el,
  addEventListener:(e,f)=>docListeners.push([e,f]),
  querySelector:()=>opts.build?{content:opts.build}:null};
 el('update-board').hidden=true;
 const timers=[],intervals=[];
 const storage=new Map(Object.entries(opts.storage||{}));
 const fetches=[];
 const env={
  document,
  window:{BOARD_ENDPOINT:opts.endpoint??'https://example.invalid/exec',GOOGLE_CLIENT_ID:opts.clientId??'cid',navigator:opts.navigator,
   listeners:{},addEventListener(e,f){this.listeners[e]=f;}},
  location:{hash:opts.hash||'',href:opts.href||'https://example.invalid/whiteboard/',pathname:opts.pathname||'/whiteboard/',search:opts.search||'',
   reloads:0,reload(){this.reloads++;},replaced:null,replace(u){this.replaced=u;}},
  localStorage:{getItem:k=>{if(opts.storageThrow)throw Error();return storage.get(k)??null;},
   setItem:(k,v)=>{if(opts.setThrow)throw Error();storage.set(k,v);},
   removeItem:k=>{if(opts.removeThrow)throw Error();storage.delete(k);}},
  fetch:opts.fetch||(async(url,o)=>{fetches.push([url,o]);return {ok:true,json:async()=>({ok:true,rev:'1',board}),text:async()=>''};}),
  EventSource:class{constructor(u){env.es=this;this.url=u;}close(){this.closed=true;}},
  ResizeObserver:class{constructor(f){env.ro=f;}observe(r){env.observed=r;}},
  Image:class{async decode(){this.naturalWidth=40;this.naturalHeight=20;}},
  history:{state:null,replaceState:(s,t,u)=>{if(opts.historyThrow)throw Error();env.historyUrl=u;},pushState:(s,t,u)=>{if(opts.historyThrow)throw Error();env.historyUrl=u;(env.historyPushes??=[]).push(u);}},
  performance:{timeOrigin:1000,now:()=>opts.now??5000},
  DOMParser:class{parseFromString(html){return {querySelector:()=>{const m=html.match(/content="([a-f0-9]{20})"/);return m?{content:m[1]}:null;}};}},
  setTimeout:(f,ms)=>{timers.push([f,ms]);return timers.length;},
  clearTimeout:()=>{},
  setInterval:(f,ms)=>{intervals.push([f,ms]);return 99;},
  clearInterval:id=>{env.cleared=id;},
  AbortSignal:{timeout:ms=>({ms})},
  StaticCanvas:class{constructor(id,o){env.canvas=this;this.objects=[];}
   setDimensions(d){this.dims=d;}setViewportTransform(v){this.vp=v;}renderAll(){this.renders=(this.renders||0)+1;}
   getObjects(){return this.objects;}remove(...o){this.objects=this.objects.filter(x=>!o.includes(x));}
   add(...o){this.objects.push(...o);}},
  Rect:class{constructor(o){Object.assign(this,o);}},
  Textbox:class{constructor(t,o){this.text=t;Object.assign(this,o);}},
  Line:class{constructor(p,o){this.points=p;Object.assign(this,o);}},
  FabricImage:class{constructor(im,o){this.im=im;Object.assign(this,o);}},
  PptxGenJS:class{},
  loadPptxLib:opts.loadPptxLib||(async()=>class{}),
  saveBoardAsPptx:opts.save||(async()=>{}),
  google:opts.google,indexedDB:opts.indexedDB,crypto:opts.crypto,navigator:opts.navigator,
 };
 env.els=els;env.timers=timers;env.intervals=intervals;env.storage=storage;env.fetches=fetches;env.docListeners=docListeners;
 return env;
}
const googleOk=(env,capture={})=>({accounts:{id:{
 initialize:o=>{capture.init=o;},renderButton:(b,o)=>{capture.btn=[b,o];},prompt:()=>{capture.prompted=true;},
 disableAutoSelect:()=>{capture.disabled=true;}}}});

test('no endpoint configured shows unconfigured status',()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 createLegacyApp(env);
 assert.equal(env.els.status.textContent,'未設定');
});

test('login flow: prompt, credential success and failure',async()=>{
 const cap={};const env=makeEnv({crypto:globalThis.crypto});
 env.google=googleOk(env,cap);
 let authOk=true;
 env.fetch=async(url,o)=>{
  if(o?.body?.includes('"auth"'))return {ok:true,json:async()=>authOk?{ok:true,endpoint:'https://example.invalid/wb/',viewToken:'vt'}:{ok:false,error:'forbidden'}};
  return {ok:true,json:async()=>({ok:true,rev:'1',board})};
 };
 const app=createLegacyApp(env);
 assert.equal(env.els.login.hidden,false);
 assert.equal(cap.init.client_id,'cid');
 await cap.init.callback({credential:'cred'});
 await flush();
 assert.equal(env.els.login.hidden,true);
 assert.equal(env.els.logout.hidden,false);
 assert.equal(env.els['pptx-save'].hidden,false);
 assert.equal(env.els['display-link'].href,'https://example.invalid/whiteboard/');
 assert.equal(env.els['post-link'].href,'https://example.invalid/whiteboard/post/');
 assert.equal(env.els['magic-link'].href,'https://example.invalid/whiteboard/magic/');
 assert.equal(env.els['edit-link'].hidden,false);
 assert.equal(env.els['edit-link'].href,'https://example.invalid/whiteboard/post/');
 assert.equal(JSON.parse(env.storage.get('wb-session')).credential,undefined);
 assert.equal(app.getState().rev,'1');
 authOk=false;
 await app.onCredential({credential:'bad'});
 assert.equal(env.els.status.textContent,'ログイン失敗');
 assert.equal(JSON.parse(env.storage.get('wb-session')).credential,undefined);
 assert.equal(JSON.parse(env.storage.get('wb-session')).viewToken,'vt');
});

test('login waits for google script then retries',async()=>{
 const env=makeEnv();env.google=undefined;
 createLegacyApp(env);
 assert.equal(env.timers.at(-1)[1],300);
 const cap={};env.google=googleOk(env,cap);
 env.timers.at(-1)[0]();
 assert.equal(cap.prompted,true);
});

test('magic login success, failure falls back to login',async()=>{
 const env=makeEnv({hash:'#magic=tok'});
 env.fetch=async(url,o)=>{
  if(o?.body?.includes('"magic"'))return {ok:true,json:async()=>({ok:true,endpoint:'https://example.invalid/wb',viewToken:'vt'})};
  return {ok:true,json:async()=>({ok:true,rev:'2',board})};
 };
 createLegacyApp(env);await flush();
 assert.equal(env.els.logout.hidden,false);
 assert.ok(env.storage.get('wb-session'));

 const env2=makeEnv({hash:'#magic=tok'});const cap={};env2.google=googleOk(env2,cap);
 env2.fetch=async()=>({ok:true,json:async()=>({ok:false})});
 createLegacyApp(env2);await flush();
 assert.equal(env2.els.login.hidden,false);
});

test('session restore and broken storage',async()=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 createLegacyApp(env);await flush();
 assert.equal(env.els.logout.hidden,false);
 assert.equal(env.es.url.searchParams.get('t'),'vt');

 const env2=makeEnv({endpoint:'',clientId:'',storageThrow:true});
 createLegacyApp(env2);
 assert.equal(env2.els.status.textContent,'未設定');
});

test('sse message, invalid message, error reconnect',async()=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async()=>({ok:true,json:async()=>({ok:true,rev:'1',board})});
 const app=createLegacyApp(env);await flush();
 await env.es.onmessage({data:JSON.stringify({rev:'5',board})});
 assert.equal(app.getState().rev,'5');
 await env.es.onmessage({data:'not json'});
 await env.es.onmessage({data:JSON.stringify({rev:'3',board})});
 env.es.onerror();
 assert.equal(env.es.closed,true);
 assert.equal(env.timers.at(-1)[1],3000);
 env.timers.at(-1)[0]();
 assert.ok(env.es);
 // no endpoint: connectSse is a no-op
 const env2=makeEnv({endpoint:'',clientId:''});
 const app2=createLegacyApp(env2);
 app2.connectSse();
});

test('poll branches: hidden, errors, unchanged, local timing and no telemetry',async()=>{
 const key='a'.repeat(40);
 const env=makeEnv({hash:'#measure='+key+'&magic=tok'});
 let mode='ok';
 env.fetch=async(url,o)=>{
  env.fetches.push([String(url),o]);
  if(o?.body?.includes('"magic"'))return {ok:true,json:async()=>({ok:true,endpoint:'https://example.invalid/wb/',viewToken:'vt'})};
  if(mode==='fail')return {ok:false,json:async()=>({ok:false})};
  if(mode==='same')return {ok:true,json:async()=>({ok:true,rev:'1'})};
  return {ok:true,json:async()=>({ok:true,rev:String(env.revNext||1),board})};
 };
 const app=createLegacyApp(env);await flush();
 assert.ok(!env.historyUrl.includes('magic=tok'));
 env.revNext=2;await app.poll();await flush();
 assert.ok(!env.fetches.some(([u,o])=>o?.body?.includes('render_timing')));
 assert.equal(env.document.body.dataset.revision,'2');
 assert.ok(Number.isFinite(Number(env.document.body.dataset.receiveToDrawMs)));
 mode='same';await app.poll();
 mode='fail';await app.poll();await app.poll();await app.poll();await app.poll();
 assert.ok(app.getState().errors>2);
 env.document.hidden=true;await app.poll();
 env.document.hidden=false;
 // visibilitychange handler
 const vis=env.docListeners.filter(([e])=>e==='visibilitychange')[0][1];
 mode='ok';env.revNext=9;vis();await flush();
 env.document.hidden=true;vis();
});

test('authenticated fallback does not hide a healthy realtime connection',async()=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 let fail=true;
 env.fetch=async(url,o)=>{
  const body=JSON.parse(o.body);
  env.fetches.push([String(url),o,body]);
  return {ok:true,json:async()=>fail?{ok:false,error:'login required'}:{ok:true,rev:'6',board}};
 };
 const app=createLegacyApp(env);await flush();
 assert.equal(env.els.status.textContent,'再接続中');
 env.es.onopen();
 assert.equal(env.els.status.textContent,'取得中');
 await env.es.onmessage({data:JSON.stringify({rev:'5',board})});
 await app.poll();
 assert.equal(env.els.status.textContent,'接続中');
 assert.equal(app.getState().rev,'5');
 const [url,options,body]=env.fetches.at(-1);
 assert.equal(String(url),'https://example.invalid/wb/');
 assert.equal(options.method,'POST');
 assert.deepEqual(body,{action:'read_view',token:'vt',after:'5',insertAfter:0});
 env.es.onerror();
 await app.poll();
 assert.equal(env.els.status.textContent,'再接続中');
 assert.equal(app.getState().rev,'5');
 fail=false;await app.poll();
 assert.equal(app.getState().rev,'6');
 assert.equal(env.els.status.textContent,'接続中');
 env.es.onopen();
 assert.equal(env.els.status.textContent,'接続中');
});
test('poll rejects non-http endpoint and retired measurement fragment is scrubbed',async()=>{
 const key='b'.repeat(40);
 const env=makeEnv({hash:'#measure='+key,storage:{'wb-session':JSON.stringify({endpoint:'ftp://example.invalid/wb/',viewToken:'vt'})}});
 env.window.BOARD_ENDPOINT='ftp://example.invalid/exec';
 env.fetch=async()=>{throw Error('down');};
 const app=createLegacyApp(env);await flush();
 assert.equal(env.els.status.textContent,'再接続中');
 assert.ok(!env.historyUrl.includes('measure='));
});

test('draw validation, image cache eviction, unknown object',async()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 const app=createLegacyApp(env);
 await assert.rejects(()=>app.draw(null),/invalid scene/);
 await assert.rejects(()=>app.draw({schema:1,demo:true,objects:new Array(51)}),/invalid scene/);
 await assert.rejects(()=>app.element({type:'star',x:0,y:0,w:1,h:1,color:'#000000'}),/unknown/);
 await assert.rejects(()=>app.element({type:'image',x:0,y:0,w:1,h:1,color:'#000000',src:'https://x/y.png'}),/invalid image/);
 await app.draw(board);
 await app.draw(board); // cached sig path
 const many={schema:1,demo:true,objects:Array.from({length:25},(_,i)=>({id:'i'+i,type:'image',x:0,y:0,w:10,h:10,color:'#000000',src:'data:image/png;base64,AAA'+i}))};
 await app.draw(many);
 assert.equal(env.canvas.objects.length,25);
});

test('fit, resize observer',()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 const app=createLegacyApp(env);
 env.els.stage.clientWidth=600;env.els.stage.clientHeight=675;
 app.fit();
 assert.deepEqual(env.canvas.dims,{width:600,height:675});
 env.ro();
 assert.equal(env.observed,env.els.stage);
});

test('version check branches and update click',async()=>{
 const build='a'.repeat(20), newer='b'.repeat(20);
 let mode='newer';
 const env=makeEnv({endpoint:'',clientId:'',build});
 env.fetch=async()=>mode==='fail'?{ok:false,text:async()=>''}
  :{ok:true,text:async()=>`<meta name="whiteboard-build" content="${mode==='newer'?newer:build}">`};
 const app=createLegacyApp(env);await flush();
 assert.equal(env.els['update-board'].hidden,false);
 assert.equal(env.intervals[0][1],60000);
 env.els['update-board'].listeners.click();
 assert.ok(env.location.replaced.includes('v='));
 // pagehide
 env.window.listeners.pagehide({persisted:true});
 env.window.listeners.pagehide({persisted:false});
 assert.equal(env.cleared,99);
 // visibility triggers checkVersion (hidden update button blocks)
 const vis=env.docListeners.filter(([e])=>e==='visibilitychange')[1][1];
 vis();env.document.hidden=true;vis();

 const env2=makeEnv({endpoint:'',clientId:'',build});
 env2.fetch=async()=>{throw Error();};
 createLegacyApp(env2);await flush();
 assert.equal(env2.els['update-board'].hidden,true);

 const env3=makeEnv({endpoint:'',clientId:'',build});
 env3.fetch=async()=>({ok:false,text:async()=>''});
 createLegacyApp(env3);await flush();

 const env4=makeEnv({endpoint:'',clientId:'',build});
 env4.fetch=async()=>({ok:true,text:async()=>'<meta name="whiteboard-build" content="'+build+'">'});
 const app4=createLegacyApp(env4);await flush();
 await app4.checkVersion(); // too soon / already checked
});

test('logout and pptx save wiring',async()=>{
 let saveMode='ok';
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})},
  crypto:{subtle:{digest:async()=>{throw Error('unavailable');}}},
  save:async(_board,_Pptx,fileName)=>{assert.equal(fileName,undefined);if(saveMode==='fail')throw Error();}});
 const cap={};env.google=googleOk(env,cap);
 env.fetch=async()=>({ok:true,json:async()=>({ok:true,rev:'1',board})});
 createLegacyApp(env);await flush();
 await env.els['pptx-save'].listeners.click();
 assert.equal(env.els.status.textContent,'保存しました');
 saveMode='fail';
 await env.els['pptx-save'].listeners.click();
 assert.equal(env.els.status.textContent,'保存失敗');
 env.els.logout.listeners.click();
 assert.equal(cap.disabled,true);
 assert.equal(env.location.replaced,'https://example.invalid/whiteboard/');
 assert.equal(env.storage.get('wb-session'),undefined);

 const env2=makeEnv({endpoint:'',clientId:''});
 createLegacyApp(env2);
 await env2.els['pptx-save'].listeners.click();
 assert.equal(env2.els.status.textContent,'図がありません');
 // logout without google / storage throwing
 const env3=makeEnv({endpoint:'',clientId:'',removeThrow:true});
 env3.google=undefined;
 createLegacyApp(env3);
 env3.els.logout.listeners.click();
 assert.equal(env3.location.replaced,'https://example.invalid/whiteboard/');
});

test('retired measurement fragment: history failure and no-rest fragment',()=>{
 const key='c'.repeat(40);
 const env=makeEnv({hash:'#measure='+key,endpoint:'',clientId:'',historyThrow:true});
 createLegacyApp(env);
 const env2=makeEnv({hash:'#measure='+key,endpoint:'',clientId:''});
 createLegacyApp(env2);
 assert.ok(!env2.historyUrl.includes('#'));
});

test('auth storage failure is swallowed',async()=>{
 const cap={};const env=makeEnv({setThrow:true});
 env.google=googleOk(env,cap);
 env.fetch=async(url,o)=>o?.body?.includes('"auth"')
  ?{ok:true,json:async()=>({ok:true,endpoint:'https://example.invalid/wb/',viewToken:'vt'})}
  :{ok:true,json:async()=>({ok:true,rev:'1',board})};
 createLegacyApp(env);
 await cap.init.callback({credential:'x'});await flush();
 assert.equal(env.els.logout.hidden,false);
 const env2=makeEnv({hash:'#magic=t',setThrow:true});
 env2.fetch=async(url,o)=>o?.body?.includes('"magic"')
  ?{ok:true,json:async()=>({ok:true,endpoint:'https://example.invalid/wb/',viewToken:'vt'})}
  :{ok:true,json:async()=>({ok:true,rev:'1',board})};
 createLegacyApp(env2);await flush();
 assert.equal(env2.els.logout.hidden,false);
});

test("remaining branches: empty poll, sse without board",async()=>{
 const env=makeEnv({storage:{"wb-session":JSON.stringify({endpoint:"https://example.invalid/wb/",viewToken:"vt"})}});
 env.fetch=async()=>({ok:true,json:async()=>({ok:true})});
 const app=createLegacyApp(env);await flush();
 assert.equal(env.els.status.textContent,"取得中");
 await env.es.onmessage({data:JSON.stringify({rev:"9"})});
 await env.es.onmessage({data:JSON.stringify({rev:"5",board})});
});

test('authenticated sse retains local timing but never sends telemetry',async()=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 const bodies=[];
 env.fetch=async(url,o)=>{bodies.push(o?.body||'');return {ok:true,json:async()=>({ok:true,rev:'1',board})};}
 createLegacyApp(env);await flush();
 await env.es.onmessage({data:JSON.stringify({rev:'7',board})});await flush();
 assert.ok(!bodies.some(b=>b.includes('render_timing')));
 assert.equal(env.document.body.dataset.revision,'7');
 assert.ok(Number.isFinite(Number(env.document.body.dataset.receiveToDrawMs)));
 const env2=makeEnv({endpoint:'',clientId:''});
 createLegacyApp(env2);assert.ok(!env2.fetches.some(([,o])=>o?.body?.includes('render_timing')));
});

test('transparent text layer: selectable text over drawing, scaled on fit, replaced on redraw',async()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 const app=createLegacyApp(env);
 app.layoutTextLayer();
 await app.draw({schema:1,demo:true,objects:[
  {id:'a',type:'text',x:40,y:20,w:400,h:26,color:'#111111',text:'一目'},
  {id:'r',type:'rect',x:0,y:60,w:100,h:20,color:'#dbeafe'},
  {id:'e',type:'text',x:0,y:90,w:100,h:20,color:'#111111',text:''},
  {id:'b',type:'text',x:40,y:120,w:400,h:18,color:'#333333',text:'二目'}]});
 const layer=env.els['text-layer'];
 assert.deepEqual(layer.children.map(c=>[c.className,c.textContent]),[['wb-text','一目'],['wb-text','二目']]);
 assert.equal(layer.children[0].style.left,'40px');
 assert.equal(layer.children[0].style.top,'20px');
 assert.equal(layer.children[0].style.width,'400px');
 assert.equal(layer.children[0].style.fontSize,'26px');
 // Phone-size stage: contain-fit scale 0.5 with vertical letterbox offset.
 env.els.stage.clientWidth=600;env.els.stage.clientHeight=675;app.fit();
 assert.equal(layer.children[0].style.left,'20px');
 assert.equal(layer.children[0].style.top,'178.75px');
 assert.equal(layer.children[0].style.width,'200px');
 assert.equal(layer.children[0].style.fontSize,'13px');
 await app.draw({schema:1,demo:true,objects:[{id:'r',type:'rect',x:0,y:0,w:10,h:10,color:'#dbeafe'}]});
 assert.deepEqual(layer.children,[]);
});

// The tests below replace E2E checks that only exercised viewer logic.
const sessionEnv=(fetch)=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 if(fetch)env.fetch=fetch;
 return env;
};
const tb=(rev,title)=>({schema:1,demo:true,objects:[
 {id:'bg',type:'rect',x:0,y:0,w:1200,h:675,color:'#ffffff'},
 {id:'title',type:'text',x:60,y:60,w:900,h:40,color:'#111111',text:title},
 {id:'sub',type:'text',x:60,y:140,w:900,h:24,color:'#bf0000',text:`dummy rev ${rev}`}]});
const texts=env=>env.els['text-layer'].children.map(c=>c.textContent);

test('failed login keeps the board hidden and the login box visible',async()=>{
 const cap={};const env=makeEnv();env.google=googleOk(env,cap);
 env.fetch=async()=>({ok:true,json:async()=>({ok:false})});
 createLegacyApp(env);
 await cap.init.callback({credential:'bad'});await flush();
 assert.equal(env.els.status.textContent,'ログイン失敗');
 assert.equal(env.els.login.hidden,false);
 assert.equal(env.els.logout.hidden,true);
 assert.equal(env.els['pptx-save'].hidden,true);
 assert.deepEqual(texts(env),[]);
 assert.equal(env.storage.get('wb-session'),undefined);
});

test('failed magic link falls back to normal login without a board',async()=>{
 const cap={};const env=makeEnv({hash:'#magic=bad'});env.google=googleOk(env,cap);
 env.fetch=async()=>({ok:true,json:async()=>({ok:false})});
 createLegacyApp(env);await flush();
 assert.equal(env.els.login.hidden,false);
 assert.equal(env.els.logout.hidden,true);
 assert.equal(env.els.status.textContent,'ログイン失敗');
 assert.ok(cap.btn);
 assert.deepEqual(texts(env),[]);
});

test('sse ignores same/older revisions, broken data and invalid boards',async()=>{
 const env=sessionEnv(async()=>({ok:true,json:async()=>({ok:true,rev:'0'})}));
 const app=createLegacyApp(env);await flush();
 await env.es.onmessage({data:JSON.stringify({rev:'2',board:tb(2,'図2')})});
 assert.deepEqual(texts(env),['図2','dummy rev 2']);
 assert.equal(env.document.body.dataset.revision,'2');
 const bad=[
  {rev:'2',board:tb(2,'差し替え図')},
  {rev:'1',board:tb(1,'古い図')},
  {rev:'3',board:{schema:9,demo:true,objects:[]}},
  {rev:'3',board:{schema:1,demo:false,objects:[]}},
  {rev:'3',board:{schema:1,demo:true,objects:[{id:'x',type:'nope',x:0,y:0,w:10,h:10,color:'#111111'}]}},
  {rev:'3',board:{schema:1,demo:true,objects:Array.from({length:51},(_,i)=>({id:'x'+i,type:'text',x:0,y:0,w:100,h:20,color:'#111111',text:'超過'+i}))}},
 ];
 await env.es.onmessage({data:'not-json{'});
 for(const m of bad)await env.es.onmessage({data:JSON.stringify(m)});
 assert.deepEqual(texts(env),['図2','dummy rev 2']);
 assert.equal(app.getState().rev,'2');
 assert.equal(app.getState().currentBoard.objects[1].text,'図2');
 assert.equal(env.document.body.dataset.revision,'2');
});

test('sse accepts a 50-object board and an empty board',async()=>{
 const env=sessionEnv(async()=>({ok:true,json:async()=>({ok:true,rev:'0'})}));
 const app=createLegacyApp(env);await flush();
 const objects=[{id:'bg',type:'rect',x:0,y:0,w:1200,h:675,color:'#ffffff'},
  ...Array.from({length:49},(_,i)=>({id:'t'+i,type:'text',x:60,y:40,w:150,h:20,color:'#111111',text:'項目'+i}))];
 await env.es.onmessage({data:JSON.stringify({rev:'9',board:{schema:1,demo:true,objects}})});
 assert.equal(texts(env).length,49);
 assert.equal(texts(env)[0],'項目0');
 assert.equal(env.canvas.objects.length,50);
 await env.es.onmessage({data:JSON.stringify({rev:'10',board:{schema:1,demo:true,objects:[]}})});
 assert.deepEqual(texts(env),[]);
 assert.equal(env.canvas.objects.length,0);
 assert.equal(app.getState().rev,'10');
 assert.equal(env.els.status.textContent,'接続中');
});

test('unchanged poll keeps polling without redrawing',async()=>{
 let n=0;
 const env=sessionEnv(async()=>{n++;return {ok:true,json:async()=>n===1?{ok:true,rev:'4',board:tb(4,'ポーリングの図')}:{ok:true,rev:'4'}};});
 const app=createLegacyApp(env);await flush();
 assert.deepEqual(texts(env),['ポーリングの図','dummy rev 4']);
 const mark=env.els['text-layer'].children[0],renders=env.canvas.renders;
 await app.poll();await app.poll();
 assert.ok(n>=3,'poll keeps requesting');
 assert.equal(env.timers.at(-1)[1],500,'next poll is scheduled');
 assert.equal(env.els['text-layer'].children[0],mark);
 assert.equal(env.canvas.renders,renders);
 assert.equal(env.document.body.dataset.revision,'4');
 assert.equal(env.els.status.textContent,'接続中');
});

test('text layer keeps long and markup-like text as plain text',async()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 const app=createLegacyApp(env);
 const long='あ'.repeat(120)+'<dummy>&"quote"';
 await app.draw({schema:1,demo:true,objects:[{id:'t',type:'text',x:60,y:60,w:1080,h:32,color:'#111111',text:long}]});
 const [el]=env.els['text-layer'].children;
 assert.equal(el.textContent,long);
 assert.equal(el.innerHTML,undefined,'never assigned as HTML');
 assert.equal(el.style.width,'1080px');
 assert.ok(60+1080<=1200,'text box stays inside the 1200px board');
});

test('pptx save can be repeated and same build shows no update notice',async()=>{
 let saves=0,loads=0;const build='a'.repeat(20);const lib=class LazyPptx{};
 const env=makeEnv({build,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})},
  loadPptxLib:async()=>{loads++;return lib;},
  save:async(_board,Pptx)=>{saves++;assert.equal(Pptx,lib,'the lazily loaded library is what converts the board');}});
 env.fetch=async(url,o)=>o?.body?{ok:true,json:async()=>({ok:true,rev:'1',board})}
  :{ok:true,text:async()=>`<meta name="whiteboard-build" content="${build}">`};
 createLegacyApp(env);await flush();
 await env.els['pptx-save'].listeners.click();
 await env.els['pptx-save'].listeners.click();
 assert.equal(saves,2);assert.equal(loads,2);
 assert.equal(env.els.status.textContent,'保存しました');
 assert.equal(env.els['update-board'].hidden,true);
});

test('sse reconnect closes the old stream and draws from the new one',async()=>{
 const env=sessionEnv(async()=>({ok:true,json:async()=>({ok:true,rev:'0'})}));
 const app=createLegacyApp(env);await flush();
 const first=env.es;
 first.onerror();
 assert.equal(first.closed,true);
 const [reconnect,ms]=env.timers.at(-1);
 assert.equal(ms,3000);
 reconnect();
 assert.notEqual(env.es,first);
 assert.equal(env.es.url.searchParams.get('t'),'vt');
 await env.es.onmessage({data:JSON.stringify({rev:'12',board:tb(12,'再接続後の図')})});
 assert.equal(texts(env)[0],'再接続後の図');
 assert.equal(app.getState().rev,'12');
});

test('TV keep-awake only on TV; PC/phone unaffected',async()=>{
 const pc=makeEnv({endpoint:'',clientId:''});
 const pcApp=createLegacyApp(pc);
 assert.equal(pcApp.keepAwake.enabled,false);
 assert.equal(pc.document.body.dataset.tvKeepAwake,undefined);pcApp.keepAwake.stop();
 assert.equal(pc.intervals.length,0);
 const tv=makeEnv({endpoint:'',clientId:'',search:'?tv=1',
  navigator:{userAgent:'Mozilla/5.0 (SMART-TV; Linux; Tizen)'}});
 tv.document.createElement=tag=>({tag,style:{},setAttribute(){},play:async()=>{},pause(){},remove(){}});
 const tvApp=createLegacyApp(tv);
 assert.equal(tvApp.keepAwake.enabled,true);
 assert.equal(tv.document.body.dataset.tvKeepAwake,'1');
 assert.equal(tv.intervals.length,1);
 tvApp.keepAwake.stop();
});
test('keep-awake toggle: PC default off, on/off persists, stored on',()=>{
 const pc=makeEnv({endpoint:'',clientId:''});
 pc.document.createElement=tag=>({tag,style:{},setAttribute(){},play:async()=>{},pause(){},remove(){}});
 const app=createLegacyApp(pc);
 assert.equal(app.keepAwake.enabled,false);
 assert.match(pc.els['keep-awake'].innerHTML,/fill="none"/);assert.doesNotMatch(pc.els['keep-awake'].innerHTML,/#fbbf24/);
 assert.equal(pc.els['keep-awake'].attrs.title,'通常表示中（スクリーンセーバー対策OFF）。押すと画面を常時表示します');
 assert.equal(pc.els['keep-awake'].attrs['aria-label'],'通常表示中（スクリーンセーバー対策OFF）。押すと画面を常時表示します');
 assert.equal(pc.els['keep-awake'].attrs['aria-pressed'],'false');
 pc.els['keep-awake'].listeners.click();
 assert.equal(app.keepAwake.enabled,true);
 assert.match(pc.els['keep-awake'].innerHTML,/fill="#fbbf24"/);
 assert.equal(pc.els['keep-awake'].attrs['aria-pressed'],'true');
 assert.equal(pc.els['keep-awake'].attrs.title,'画面常時表示中（スクリーンセーバー対策ON）。押すと通常表示に戻ります');
 assert.equal(pc.els['keep-awake'].attrs['aria-label'],'画面常時表示中（スクリーンセーバー対策ON）。押すと通常表示に戻ります');
 assert.equal(pc.document.body.dataset.tvKeepAwake,'1');
 pc.els['keep-awake'].listeners.click();
 assert.equal(app.keepAwake.enabled,false);
 assert.equal(pc.document.body.dataset.tvKeepAwake,undefined);app.keepAwake.stop();
 const stored=makeEnv({endpoint:'',clientId:'',storage:{'wb-keep-awake':'1'}});
 stored.document.createElement=tag=>({tag,style:{},setAttribute(){},play:async()=>{},pause(){},remove(){}});
 const storedApp=createLegacyApp(stored);
 assert.equal(storedApp.keepAwake.enabled,true);storedApp.keepAwake.stop();
 const off=makeEnv({endpoint:'',clientId:'',search:'?tv=1',storage:{'wb-keep-awake':'0'}});
 const offApp=createLegacyApp(off);assert.equal(offApp.keepAwake.enabled,false);offApp.keepAwake.stop();
 const throwing=makeEnv({endpoint:'',clientId:'',storageThrow:true,setThrow:true});
 throwing.document.createElement=tag=>({tag,style:{},setAttribute(){},play:async()=>{},pause(){},remove(){}});
 const throwApp=createLegacyApp(throwing);
 throwing.els['keep-awake'].listeners.click();
 assert.equal(throwApp.keepAwake.enabled,true);throwApp.keepAwake.stop();
});

test('history arrows browse locally without writes or changing the live revision',async()=>{
 const {makeEntry}=await import('../test-support/retired/history.mjs');const {historyId}=await import('../history-sync.mjs');
 const boards=[tb(1,'最初の図'),tb(2,'次の図')];const ids=[await historyId(boards[0]),await historyId(boards[1])];
 const {idb,data}=testHistoryDB();
 const bodies=[],exports=[];
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,
  search:'?tv=0&extra=sample-query',hash:'#sample-fragment',
  storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})},
  save:async(scene,_Pptx,fileName)=>{exports.push({scene,fileName});}});
 env.fetch=async(url,o)=>{bodies.push(o?.body||'');return {ok:true,json:async()=>({ok:true,rev:'1',board:boards[0]})};};
 const app=createLegacyApp(env);await flush();
 assert.equal(env.els['history-prev'].hidden,false);assert.equal(env.els['history-next'].hidden,false);
 await env.es.onmessage({data:JSON.stringify({rev:'2',board:boards[1]})});await flush();
 assert.equal(data.size,2);await waitUntil(()=>env.historyUrl==='/whiteboard/'+ids[1]+env.location.search);
 await env.els['pptx-save'].listeners.click();
 assert.equal(env.els['history-next'].disabled,true);assert.equal(env.els['history-prev'].disabled,false);
 await app.navigateHistory(1);
 assert.equal(texts(env)[0],'最初の図');assert.equal(env.els.status.textContent,'履歴表示中');
 assert.equal(env.historyUrl,'/whiteboard/'+ids[0]+env.location.search);assert.deepEqual(env.historyPushes,['/whiteboard/'+ids[0]+env.location.search]);
 await env.els['pptx-save'].listeners.click();
 assert.deepEqual(exports,[1,0].map(i=>({scene:boards[i],fileName:ids[i]+'.pptx'})));
 assert.equal(env.els['history-prev'].disabled,true);assert.equal(env.els['history-next'].disabled,false);
 assert.equal(app.getState().rev,'2');assert.ok(!bodies.some(b=>b.includes('write_view')));
 await app.navigateHistory(1);assert.equal(texts(env)[0],'最初の図');
 await app.navigateHistory(-1);assert.equal(texts(env)[0],'次の図');assert.equal(env.els.status.textContent,'接続中');
 assert.equal(env.historyUrl,'/whiteboard/'+ids[1]+env.location.search);assert.equal(env.els['history-next'].disabled,true);
 await app.navigateHistory(-1);assert.equal(texts(env)[0],'次の図');
 const env2=makeEnv({endpoint:'',clientId:''});const a2=createLegacyApp(env2);await a2.navigateHistory(1);
 const badIdb={open:()=>{const r={};queueMicrotask(()=>{r.error=new Error('x');r.onerror();});return r;}};
 const env3=makeEnv({indexedDB:badIdb,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env3.fetch=async()=>({ok:true,json:async()=>({ok:true,rev:'1',board})});const a3=createLegacyApp(env3);await flush();await a3.navigateHistory(1);
 const {idb:idb2}=testHistoryDB(boards.map((b,i)=>makeEntry(b,i+1,i+1)));
 const env4=makeEnv({indexedDB:idb2,endpoint:'',clientId:''});const a4=createLegacyApp(env4);await a4.navigateHistory(1);
 assert.equal(texts(env4)[0],'最初の図');assert.equal(env4.els.status.textContent,'履歴表示中');
});

test('landscape and portrait boards fit both viewport orientations and retain text alignment', async()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 const app=createLegacyApp(env);
 const scene=orientation=>({schema:1,demo:true,orientation,objects:[
  {id:'t',type:'text',x:60,y:40,w:150,h:20,color:'#111111',text:'test'}
 ]});
 for(const orientation of ['landscape','portrait',undefined]){
  await app.draw(scene(orientation));
  const [bw,bh]=orientation==='portrait'?[675,1200]:[1200,675];
  for(const [w,h] of [[390,810],[1280,720]]){
   Object.assign(env.els.stage,{clientWidth:w,clientHeight:h}); app.fit();
   const r=Math.min(w/bw,h/bh),ox=(w-bw*r)/2,oy=(h-bh*r)/2;
   assert.deepEqual(env.canvas.vp,[r,0,0,r,ox,oy]);
   const style=env.els['text-layer'].children[0].style;
   assert.equal(style.left,`${ox+60*r}px`);
   assert.equal(style.top,`${oy+40*r}px`);
   assert.equal(style.fontSize,`${20*r}px`);
  }
 }
 await app.draw(scene('portrait'));
 assert.equal(env.canvas.vp[0],Math.min(1280/675,720/1200));
 await assert.rejects(()=>app.draw(scene('diagonal')),/invalid orientation/);
 assert.equal(app.getState().currentBoard.orientation,'portrait');
 await app.draw(scene(undefined));
 assert.equal(env.canvas.vp[0],Math.min(1280/1200,720/675));
});


test('a new live revision is archived without interrupting local history; rapid right returns to live',async()=>{
 const {makeEntry}=await import('../test-support/retired/history.mjs');
 const boards=[tb(1,'A'),tb(2,'B'),tb(3,'C'),tb(4,'D')];
 const {idb,data}=testHistoryDB(boards.slice(0,3).map((b,i)=>makeEntry(b,i+1,10-i)));
 const env=makeEnv({indexedDB:idb,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 const actions=[];
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);actions.push(j.action);return {ok:true,json:async()=>({ok:true,rev:'3',board:boards[2]})};};
 const app=createLegacyApp(env);await flush();await flush();
 assert.equal(texts(env)[0],'C');await app.navigateHistory(1);assert.equal(texts(env)[0],'B');
 await env.es.onmessage({data:JSON.stringify({rev:'4',board:boards[3]})});await flush();
 assert.equal(data.size,4);assert.equal(texts(env)[0],'B');assert.equal(app.getState().rev,'4');assert.equal(env.els.status.textContent,'履歴表示中');
 await app.poll();env.es.onopen();assert.equal(env.els.status.textContent,'履歴表示中');
 await app.navigateHistory(1);assert.equal(texts(env)[0],'A');
 await Promise.all([app.navigateHistory(-1),app.navigateHistory(-1),app.navigateHistory(-1)]);
 assert.equal(texts(env)[0],'D');assert.equal(env.els.status.textContent,'接続中');
 assert.ok(!actions.includes('write_view'));assert.equal(app.getState().rev,'4');
});

function testHistoryDB(entries=[]){
 const data=new Map(entries.map(e=>[e.hash,e]));
 const request=result=>{const r={result};queueMicrotask(()=>r.onsuccess());return r;};
 const store={getAll:()=>request([...data.values()]),put:e=>{data.set(e.hash,e);return request(e.hash);},delete:h=>{data.delete(h);return request();}};
 const db={transaction:()=>({objectStore:()=>store})};
 return {data,idb:{open:()=>{const r={result:db};queueMicrotask(()=>r.onsuccess());return r;}}};
}
async function waitUntil(predicate){const deadline=Date.now()+5000;while(Date.now()<deadline){if(predicate())return;await new Promise(r=>setTimeout(r,5));}assert.ok(predicate());}
test('background archive sync, direct realtime transport and credential-free individual URL',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');
 const a=tb(1,'archive A'),b=tb(2,'live B');const aid=await historyId(a),bid=await historyId(b);
 const {idb,data}=testHistoryDB([makeEntry(a,1,1)]);let authHistory=true,pendingResolve;
 const remote=new Map([[aid,{id:aid,rev:'1',board:a}]]);const urls=[];
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>{const req=JSON.parse(o.body);urls.push([String(url),req.action]);
  if(req.action==='read_view')return {ok:true,json:async()=>({ok:true,rev:'2',board:b})};
  if(req.action==='history_list')return authHistory?{ok:true,json:async()=>({ok:true,entries:[...remote.values()].map(({id,rev})=>({id,rev}))})}:{ok:false};
  if(req.action==='history_put'){const id=await historyId(req.board);remote.set(id,{id,rev:req.rev,board:req.board});return {ok:true,json:async()=>({ok:true,entry:{id,rev:req.rev}})};}
  if(req.action==='history_get')return {ok:true,json:async()=>({ok:true,entry:remote.get(req.id)})};
  throw Error('unexpected '+req.action);};
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='live B');
 await waitUntil(()=>env.historyUrl==='/whiteboard/'+bid);assert.equal(env.els['history-next'].disabled,true);
 const timer=env.timers.find(t=>t[1]===1000);assert.ok(timer);await timer[0]();
 assert.ok(urls.some(([u,a])=>u==='https://example.invalid/wb/'&&a==='read_view'));assert.ok(urls.some(([u,a])=>u==='https://example.invalid/exec'&&a==='history_put'));
 assert.equal(data.size,2);assert.equal(remote.size,2);assert.equal(env.els['history-prev'].disabled,false);
 authHistory=false;await app.syncArchive();assert.ok(env.timers.some(t=>t[1]===15000));
 env.document.hidden=true;await app.syncArchive();env.document.hidden=false;
 assert.equal(env.els['live-board'],undefined);
 env.els['history-prev'].listeners.click();await waitUntil(()=>texts(env)[0]==='archive A');
 env.els['history-next'].listeners.click();await waitUntil(()=>texts(env)[0]==='live B');assert.equal(env.els['history-next'].disabled,true);
});
test('individual URL renders locally or fetches one authenticated snapshot and never publishes live board',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');const a=tb(4,'snapshot'),id=await historyId(a);
 for(const mode of ['local','remote','none','missing','bad-id','tampered']){
  const local=mode==='local'?testHistoryDB([{...makeEntry(a,4,1),remoteId:id}]):testHistoryDB();
  const env=makeEnv({indexedDB:mode==='none'?undefined:local.idb,crypto:globalThis.crypto,search:'?id='+id,historyThrow:mode==='missing',storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});const actions=[];
  const fail=['missing','bad-id','tampered'].includes(mode);
  env.fetch=async(url,o)=>{const j=JSON.parse(o.body);actions.push(j.action);
   if(j.action==='read_view')return {ok:true,json:async()=>fail?{ok:false}:{ok:true,rev:'4',board:a}};
   return {ok:true,json:async()=>mode==='missing'?{ok:false}:mode==='bad-id'?{ok:true,entry:{id:'x'}}:mode==='tampered'?{ok:true,entry:{id,rev:'4',board:tb(5,'bad')}}:{ok:true,entry:{id,rev:'4',board:a}}};};
  createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='snapshot'||env.els.status.textContent==='図を取得できません');
  await new Promise(r=>setTimeout(r,30));
  assert.equal(env.els['history-prev'].hidden,false);assert.equal(env.els['history-next'].hidden,false);assert.equal(env.els['history-prev'].disabled,true);assert.equal(env.els['history-next'].disabled,true);assert.equal(env.els['live-board'],undefined);assert.ok(env.es);if(mode!=='missing')assert.ok(env.historyUrl.includes(id));
  if(fail)assert.equal(env.els.status.textContent,'図を取得できません');else assert.equal(texts(env)[0],'snapshot');
  assert.deepEqual(actions.sort(),fail?['history_get','read_view','read_view']:['history_get','read_view']);
  assert.ok(!actions.includes('write_view'));
 }
});
test('queued fallback previews only a newer post, preserves history, and restores live after replay',async()=>{
 const {makeEntry}=await import('../test-support/retired/history.mjs');const a=tb(1,'older'),b=tb(2,'live'),c=tb(3,'queued'),d=tb(4,'new queue');
 const {idb}=testHistoryDB([makeEntry(a,1,1)]);let pending={postId:'a',submittedAt:1,board:c},fail=false,readFail=false,acks=0;
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);
  let value;
  if(j.action==='read_view'){if(readFail)throw Error();value={ok:true,rev:'2',board:b};}
  else if(j.action==='fallback_get')value={ok:true,pending};
  else if(j.action==='publish_view'){if(fail)throw Error();value={ok:true,rev:'2',superseded:true};}
  else if(j.action==='fallback_ack'){acks++;value={ok:true};}
  else if(j.action==='history_list')value={ok:true,entries:[]};
  else value={ok:true};
  return {ok:true,status:200,json:async()=>value};
 };
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='live');await app.syncArchive();assert.equal(acks,1);
 fail=true;await app.syncArchive();assert.equal(texts(env)[0],'live');
 pending={postId:'b',submittedAt:3,board:c};await app.syncArchive();assert.equal(texts(env)[0],'queued');assert.equal(env.els.status.textContent,'GAS予備表示中');
 await app.syncArchive();readFail=true;await app.poll();assert.equal(env.els.status.textContent,'GAS予備表示中');
 await app.navigateHistory(1);pending={postId:'c',submittedAt:4,board:d};await app.syncArchive();assert.equal(env.els.status.textContent,'履歴表示中');
 await app.navigateHistory(-1);assert.equal(texts(env)[0],'new queue');
 fail=false;readFail=false;await app.syncArchive();await waitUntil(()=>texts(env)[0]==='live');
});

test('browser back/forward switches figure and URL; unknown id fetches or restores URL',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const boards=[tb(1,'A図'),tb(2,'B図'),tb(3,'C図')];
 const ids=[];for(const b of boards)ids.push(await historyId(b));
 const {idb}=testHistoryDB();
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,search:'?v=9&tv=1',storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);
  if(j.action==='history_get')return {ok:true,json:async()=>({ok:false})};
  return {ok:true,json:async()=>({ok:true,rev:'1',board:boards[0]})};};
 const app=createLegacyApp(env);await flush();
 await env.es.onmessage({data:JSON.stringify({rev:'2',board:boards[1]})});
 await env.es.onmessage({data:JSON.stringify({rev:'3',board:boards[2]})});
 await waitUntil(()=>env.historyUrl==='/whiteboard/'+ids[2]+'?tv=1');
 const pop=async path=>{env.location.pathname=path;await env.window.listeners.popstate();await new Promise(r=>setTimeout(r,30));};
 await pop('/whiteboard/'+ids[1]);assert.equal(texts(env)[0],'B図');assert.equal(env.els.status.textContent,'履歴表示中');
 assert.equal(env.els['history-next'].disabled,false);assert.equal(env.els['history-prev'].disabled,false);
 await pop('/whiteboard/'+ids[0]);assert.equal(texts(env)[0],'A図');assert.equal(env.els['history-prev'].disabled,true);
 await pop('/whiteboard/'+ids[2]);assert.equal(texts(env)[0],'C図');assert.equal(env.els.status.textContent,'接続中');
 assert.equal(env.els['history-next'].disabled,true);
 await pop('/whiteboard/'+ids[2]);assert.equal(texts(env)[0],'C図');
 await pop('/whiteboard/');assert.equal(texts(env)[0],'C図');assert.equal(env.historyUrl,'/whiteboard/'+ids[2]+'?tv=1');
 await pop('/whiteboard/'+'f'.repeat(64));assert.equal(env.els.status.textContent,'図を取得できません');
 assert.equal(texts(env)[0],'C図');assert.equal(env.historyUrl,'/whiteboard/'+ids[2]+'?tv=1');
});

test('snapshot arrows and popstate use archived entries; fetched figure joins history',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');
 const a=tb(1,'古い図'),b=tb(2,'新しい図'),c=tb(3,'取得した図');
 const aid=await historyId(a),bid=await historyId(b),cid=await historyId(c);
 const {idb}=testHistoryDB([makeEntry(a,1,1),makeEntry(b,2,2)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,search:'?id='+aid,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);return {ok:true,json:async()=>j.action==='history_get'&&j.id===cid?{ok:true,entry:{id:cid,rev:'3',board:c}}:{ok:false}};};
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='古い図');await flush();
 assert.equal(env.els['history-prev'].disabled,true);assert.equal(env.els['history-next'].disabled,false);
 await app.navigateHistory(-1);assert.equal(texts(env)[0],'新しい図');assert.equal(env.els.status.textContent,'履歴表示中');
 assert.equal(env.historyUrl,'/whiteboard/'+bid);assert.equal(env.els['history-next'].disabled,true);
 env.location.pathname='/whiteboard/'+aid;env.location.search='';
 await env.window.listeners.popstate();await new Promise(r=>setTimeout(r,30));
 assert.equal(texts(env)[0],'古い図');assert.equal(env.els.status.textContent,'履歴表示中');
 env.location.pathname='/whiteboard/';
 await env.window.listeners.popstate();await new Promise(r=>setTimeout(r,30));
 assert.equal(texts(env)[0],'新しい図');assert.equal(env.els.status.textContent,'履歴表示中');
 // A figure not in local history is fetched once and then browsable.
 env.location.pathname='/whiteboard/'+cid;
 await env.window.listeners.popstate();await waitUntil(()=>texts(env)[0]==='取得した図');
 assert.equal(texts(env)[0],'取得した図');assert.equal(env.els.status.textContent,'履歴表示中');
});

test('popstate with no figure or no crypto leaves the board and URL alone',async()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 createLegacyApp(env);
 await env.window.listeners.popstate();await flush();
 assert.equal(env.els.status.textContent,'未設定');assert.equal(env.historyUrl,undefined);
 const env2=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env2.fetch=async(url,o)=>{const j=JSON.parse(o.body);
  if(j.action==='history_get')return {ok:true,json:async()=>({ok:false})};
  return {ok:true,json:async()=>({ok:true,rev:'1',board})};};
 createLegacyApp(env2);await flush();assert.equal(texts(env2)[0],'hi');assert.equal(env2.historyUrl,undefined);
 env2.location.pathname='/whiteboard/'+'e'.repeat(64);
 await env2.window.listeners.popstate();await new Promise(r=>setTimeout(r,30));
 assert.equal(env2.els.status.textContent,'図を取得できません');assert.equal(env2.historyUrl,undefined);
 env2.location.pathname='/whiteboard/';
 await env2.window.listeners.popstate();await flush();
 assert.equal(texts(env2)[0],'hi');assert.equal(env2.els.status.textContent,'接続中');
});

test('individual URL update failures do not break drawing',async()=>{
 const env=makeEnv({endpoint:'',clientId:'',indexedDB:testHistoryDB().idb,crypto:{subtle:{digest:async()=>{throw Error('no');}}}});
 const app=createLegacyApp(env);
 await app.draw(tb(1,'描ける図'));await flush();
 assert.equal(texts(env)[0],'描ける図');assert.equal(env.historyUrl,undefined);
});

test('arrow navigation still switches figure when pushState throws',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');
 const a=tb(1,'古い図'),b=tb(2,'新しい図');const aid=await historyId(a);
 const {idb}=testHistoryDB([makeEntry(a,1,1),makeEntry(b,2,2)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,historyThrow:true,search:'?id='+aid,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async()=>({ok:true,json:async()=>({ok:false})});
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='古い図');
 await app.navigateHistory(-1);assert.equal(texts(env)[0],'新しい図');
});

test('individual URL falls back to the live board only when the hash matches',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const a=tb(7,'ライブの図'),id=await historyId(a);
 const run=async({endpoint='https://example.invalid/wb/',readView})=>{
  const env=makeEnv({indexedDB:testHistoryDB().idb,crypto:globalThis.crypto,search:'?id='+id,storage:{'wb-session':JSON.stringify({endpoint,viewToken:'vt'})}});
  env.fetch=async(url,o)=>{const j=JSON.parse(o.body);
   if(j.action==='history_get')return {ok:true,json:async()=>({ok:false})};
   return readView();};
  createLegacyApp(env);await waitUntil(()=>['個別の図','図を取得できません'].includes(env.els.status.textContent));
  return env;
 };
 const match=await run({readView:async()=>({ok:true,json:async()=>({ok:true,rev:'7',board:a})})});
 assert.equal(texts(match)[0],'ライブの図');assert.equal(match.els['history-next'].disabled,true);
 const mismatch=await run({readView:async()=>({ok:true,json:async()=>({ok:true,rev:'8',board:tb(8,'別の図')})})});
 assert.equal(mismatch.els.status.textContent,'図を取得できません');
 const noBoard=await run({readView:async()=>({ok:true,json:async()=>({ok:true,rev:'0'})})});
 assert.equal(noBoard.els.status.textContent,'図を取得できません');
 const httpFail=await run({readView:async()=>({ok:false,json:async()=>({ok:true,rev:'7',board:a})})});
 assert.equal(httpFail.els.status.textContent,'図を取得できません');
 const thrown=await run({readView:async()=>{throw Error('down');}});
 assert.equal(thrown.els.status.textContent,'図を取得できません');
 const badProtocol=await run({endpoint:'ftp://example.invalid/wb/',readView:async()=>({ok:true,json:async()=>({ok:true,rev:'7',board:a})})});
 assert.equal(badProtocol.els.status.textContent,'図を取得できません');
});

test('snapshot becomes live when the live board matches the displayed figure',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');
 const a=tb(1,'表示中の図'),b=tb(2,'ライブの図');const aid=await historyId(a);
 const {idb}=testHistoryDB([makeEntry(a,1,1)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,search:'?id='+aid,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 const actions=[];
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);actions.push(j.action);
  if(j.action==='read_view')return {ok:true,json:async()=>({ok:true,rev:'2',board:b})};
  return {ok:true,json:async()=>({ok:false})};};
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='表示中の図');await flush();
 assert.equal(env.els['history-next'].disabled,false);
 await app.syncArchive();assert.ok(!actions.includes('fallback_get'));
 await env.es.onmessage({data:JSON.stringify({rev:'3',board:a})});await flush();
 assert.equal(env.els.status.textContent,'接続中');assert.equal(env.els['history-next'].disabled,true);
 await app.syncArchive();assert.ok(actions.includes('fallback_get'));
});

test('an existing board session survives removing legacy admin fields',async()=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt',credential:'old',adminToken:'old'}),'wb-magic-credential':'old'}});
 createLegacyApp(env);await flush();
 assert.equal(env.els.logout.hidden,false);assert.equal(env.storage.has('wb-magic-credential'),false);
 assert.deepEqual(JSON.parse(env.storage.get('wb-session')),{endpoint:'https://example.invalid/wb/',viewToken:'vt'});
 assert.equal(env.fetches.some(([,o])=>o?.body?.includes('old')),false);
});

test('other-tab login and logout reflect immediately',async()=>{
 const env=makeEnv();const cap={};env.google=googleOk(env,cap);
 createLegacyApp(env);await flush();
 assert.equal(env.els.login.hidden,false);
 env.storage.set('wb-session',JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'}));
 env.window.listeners.storage({key:'wb-session'});await flush();
 assert.equal(env.els.login.hidden,true);assert.equal(env.els.logout.hidden,false);
 env.storage.set('wb-session',JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'new-vt'}));
 env.window.listeners.storage({key:'wb-session'});
 assert.equal(env.location.reloads,1);
 env.storage.set('wb-session',JSON.stringify({endpoint:'https://other.invalid/wb/',viewToken:'new-vt'}));
 env.window.listeners.storage({key:'wb-session'});
 assert.equal(env.location.reloads,2);
 env.storage.delete('wb-session');
 env.window.listeners.storage({key:'wb-session'});
 assert.equal(env.location.replaced,'https://example.invalid/whiteboard/');
});


test('remote history switch updates URL locally, uses archive only on cache miss, never republishes',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const a=tb(1,'ローカル履歴'),b=tb(2,'最新図'),c=tb(3,'共有履歴'),d=tb(4,'次の投稿');
 const [aid,bid,cid]=await Promise.all([a,b,c].map(x=>historyId(x)));
 const {idb}=testHistoryDB();
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,search:'?tv=1',storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 const actions=[];let remote={ok:true,rev:'1',board:a,displayCursor:100};
 env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);actions.push(j);
  if(j.action==='history_get')return {ok:true,json:async()=>j.id===cid?{ok:true,entry:{id:cid,rev:'1',board:c}}:{ok:false}};
  if(j.action==='read_view')return {ok:true,json:async()=>remote};
  return {ok:true,json:async()=>({ok:true})};
 };
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='ローカル履歴');
 await env.es.onmessage({data:JSON.stringify({rev:'2',board:b})});
 await waitUntil(()=>env.historyUrl==='/whiteboard/'+bid+'?tv=1');
 const show=(id,cursor)=>env.es.onmessage({data:JSON.stringify({action:'show_history',id,cursor})});
 await show(aid,101);assert.equal(texts(env)[0],'ローカル履歴');assert.equal(env.historyUrl,'/whiteboard/'+aid+'?tv=1');
 assert.equal(env.els.status.textContent,'履歴表示中');assert.equal(app.getState().rev,'2');
 assert.equal(actions.filter(x=>x.action==='history_get').length,0);
 await show(cid,102);assert.equal(texts(env)[0],'共有履歴');assert.equal(env.historyUrl,'/whiteboard/'+cid+'?tv=1');
 await show(aid,101);await show(cid,102);await show('bad',103);await show(cid,'103');
 assert.equal(texts(env)[0],'共有履歴');assert.equal(actions.filter(x=>x.action==='history_get').length,1);
 await show('f'.repeat(64),103);assert.equal(texts(env)[0],'共有履歴');assert.equal(env.els.status.textContent,'図を取得できません');
 await show(bid,104);assert.equal(texts(env)[0],'最新図');assert.equal(env.els.status.textContent,'接続中');
 // Polling fallback and duplicate suppression (SSE may have been disconnected).
 remote={ok:true,rev:'2',unchanged:true,displayCursor:105,display:{id:aid,cursor:105}};
 await app.poll();assert.equal(texts(env)[0],'ローカル履歴');
 assert.equal(actions.filter(x=>x.action==='read_view').at(-1).displayAfter,104);
 await env.es.onmessage({data:JSON.stringify({rev:'3',board:d})});
 assert.equal(texts(env)[0],'ローカル履歴');assert.equal(app.getState().rev,'3');
 await app.navigateHistory(-1);assert.ok(!actions.some(x=>['write_view','publish_view','show_history'].includes(x.action)));
});

test('remote history switch still resolves shared ID if local IndexedDB is unavailable',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const a=tb(1,'共有図'),id=await historyId(a);
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>({ok:true,json:async()=>JSON.parse(o.body).action==='history_get'?{ok:true,entry:{id,rev:'1',board:a}}:{ok:true,rev:'2',board}});
 createLegacyApp(env);await flush();
 await env.es.onmessage({data:JSON.stringify({action:'show_history',id,cursor:11})});
 assert.equal(texts(env)[0],'共有図');assert.equal(env.historyUrl,'/whiteboard/'+id);
});


test('latest individual URL follows new publications even if live read finishes before snapshot',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const a=tb(1,'最新を開く'),b=tb(2,'次の配信'),id=await historyId(a);
 let release;const awaited=new Promise(resolve=>{release=resolve;});
 const env=makeEnv({indexedDB:testHistoryDB().idb,crypto:globalThis.crypto,search:'?id='+id,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);
  if(j.action==='history_get'){await awaited;return {ok:true,json:async()=>({ok:true,entry:{id,rev:'1',board:a}})};}
  if(j.action==='read_view')return {ok:true,json:async()=>({ok:true,rev:'1',board:a})};
  return {ok:true,json:async()=>({ok:true})};
 };
 const app=createLegacyApp(env);await waitUntil(()=>app.getState().rev==='1');
 release();await waitUntil(()=>texts(env)[0]==='最新を開く'&&env.els['history-next'].disabled===true);
 await env.es.onmessage({data:JSON.stringify({rev:'2',board:b})});
 assert.equal(texts(env)[0],'次の配信');assert.equal(app.getState().rev,'2');
});

test('delete button cancels safely, deletes older figure and restores previous live figure with CAS',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');
 const a=tb(1,'old A'),b=tb(2,'old B'),c=tb(3,'live C');
 const [aid,bid,cid]=await Promise.all([a,b,c].map(x=>historyId(x)));
 const {idb,data}=testHistoryDB([makeEntry(a,1,1),makeEntry(b,2,2),makeEntry(c,3,3)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 let confirm=false,live=c,rev='3',reject=false,fail=false;
 env.window.confirm=()=>confirm;
 const remote=new Map([[aid,{id:aid,rev:'1',board:a}],[bid,{id:bid,rev:'2',board:b}],[cid,{id:cid,rev:'3',board:c}]]);
 const removed=new Set(),actions=[];
 env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);actions.push(j);
  let res;
  if(j.action==='read_view')res={ok:true,rev,board:live};
  else if(j.action==='history_list')res={ok:true,entries:[...remote.values()].map(({id,rev})=>({id,rev})),deletedIds:(j.knownIds??[]).filter(x=>removed.has(x))};
  else if(j.action==='history_put'){const id=await historyId(j.board);remote.set(id,{id,rev:j.rev,board:j.board});res={ok:true,entry:{id,rev:j.rev}};}
  else if(j.action==='prepare_history_delete'){
   if(reject==='empty')throw Error();
   if(reject)res={ok:false,error:'conflict'};else{assert.equal(j.expectedRev,rev);if(j.board){live=j.board;rev='4';res={ok:true,rev,replaced:true};}else res={ok:true,rev,replaced:false};}
  }else if(j.action==='history_delete'){
   if(fail)res={ok:false};else{remote.delete(j.id);removed.add(j.id);res={ok:true,deleted:true};}
  }else res={ok:true};
  return {ok:true,json:async()=>res};
 };
 const app=createLegacyApp(env);await waitUntil(()=>env.historyUrl==='/whiteboard/'+cid);
 assert.equal(env.els['delete-board'].hidden,false);
 await env.els['delete-board'].listeners.click();assert.ok(!actions.some(x=>x.action==='history_delete'));
 confirm=true;await app.navigateHistory(1);assert.equal(texts(env)[0],'old B');
 reject=true;await env.els['delete-board'].listeners.click();assert.ok(!removed.has(bid));
 reject='empty';await env.els['delete-board'].listeners.click();assert.equal(env.els.status.textContent,'削除できませんでした');reject=false;
 fail=true;await env.els['delete-board'].listeners.click();assert.ok(!removed.has(bid));fail=false;
 await env.els['delete-board'].listeners.click();assert.ok(removed.has(bid));assert.equal(texts(env)[0],'live C');assert.equal(data.size,2);
 await env.els['delete-board'].listeners.click();assert.ok(removed.has(cid));assert.equal(texts(env)[0],'old A');assert.equal(app.getState().rev,'4');assert.equal(data.size,1);
 assert.equal(env.historyUrl,'/whiteboard/'+aid);
 await env.els['delete-board'].listeners.click();assert.equal(env.els.status.textContent,'最後の図は削除できません');assert.ok(!removed.has(aid));
 await app.syncArchive();
 const empty=makeEnv({endpoint:'',clientId:''});createLegacyApp(empty);await empty.els['delete-board'].listeners.click();
});
test('other device observing removed history follows current live figure',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');
 const a=tb(1,'old A'),b=tb(2,'live B');const aid=await historyId(a),bid=await historyId(b);
 const {idb,data}=testHistoryDB([makeEntry(a,1,1),makeEntry(b,2,2)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);return {ok:true,json:async()=>j.action==='read_view'?{ok:true,rev:'2',board:b}:j.action==='history_list'?{ok:true,entries:[{id:bid,rev:'2'}],deletedIds:j.knownIds.includes(aid)?[aid]:[]}:{ok:true}}};
 const app=createLegacyApp(env);await waitUntil(()=>env.historyUrl==='/whiteboard/'+bid);await app.navigateHistory(1);assert.equal(texts(env)[0],'old A');
 await app.syncArchive();assert.equal(texts(env)[0],'live B');assert.equal(data.size,1);
});

test('inserted figures wait on the newer side without a badge and present in insertion order',async()=>{
 const live=tb(2,'live'),ins1=tb(3,'insert 1'),ins2=tb(4,'insert 2');
 const {idb}=testHistoryDB();
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);if(j.action==='history_list')return {ok:true,json:async()=>({ok:true,entries:[]})};return {ok:true,json:async()=>({ok:true,rev:'2',board:live})};};
 const app=createLegacyApp(env);await flush();
 assert.equal(texts(env)[0],'live');
 await env.es.onmessage({data:JSON.stringify({action:'insert_history',rev:'3',board:ins1})});await flush();
 await env.es.onmessage({data:JSON.stringify({action:'insert_history',rev:'4',board:ins2})});await flush();
 // Display does not change; two inserted figures wait ahead without a badge.
 assert.equal(texts(env)[0],'live');assert.equal(app.getState().rev,'2');
 assert.equal(env.els['history-next'].textContent,'▶');assert.equal(env.els['history-next'].disabled,false);
 await app.navigateHistory(-1);assert.equal(texts(env)[0],'insert 1');
 assert.equal(env.els['history-next'].textContent,'▶');
 await app.navigateHistory(-1);assert.equal(texts(env)[0],'insert 2');
 assert.equal(env.els['history-next'].textContent,'▶');assert.equal(env.els['history-next'].disabled,true);
 await app.navigateHistory(1);assert.equal(texts(env)[0],'insert 1');
 await app.navigateHistory(1);assert.equal(texts(env)[0],'live');assert.equal(env.els.status.textContent,'接続中');
});

test('insert via poll, invalid insert ignored, old inserted entry stays older side',async()=>{
 const {makeEntry}=await import('../test-support/retired/history.mjs');
 const live=tb(5,'live5'),old=tb(3,'old inserted'),ins=tb(6,'poll insert');
 const {idb}=testHistoryDB([{...makeEntry(old,'3',1),inserted:true},makeEntry(tb(2,'normal old'),'2',1)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 let delivered=false,pollsReady=false;
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);if(j.action==='history_list')return {ok:true,json:async()=>({ok:true,entries:[]})};const give=!delivered&&j.insertAfter===0&&pollsReady;if(give)delivered=true;return {ok:true,json:async()=>({ok:true,rev:'5',board:live,...(give?{inserts:[{rev:'6',board:ins}]}:{})})};};
 const app=createLegacyApp(env);await flush();
 assert.equal(texts(env)[0],'live5');assert.equal(env.els['history-next'].textContent,'▶');
 await env.es.onmessage({data:JSON.stringify({action:'insert_history'})});await flush();
 await env.es.onmessage({data:JSON.stringify({action:'insert_history',rev:'x',board:ins})});await flush();
 assert.equal(env.els['history-next'].textContent,'▶');
 pollsReady=true;await app.poll();await flush();await flush();
 assert.equal(texts(env)[0],'live5');assert.equal(env.els['history-next'].textContent,'▶');
 await app.navigateHistory(-1);assert.equal(texts(env)[0],'poll insert');
 await app.navigateHistory(1);assert.equal(texts(env)[0],'live5');
 await app.navigateHistory(1);assert.equal(texts(env)[0],'old inserted');
});


test('an edit of the live ID replaces its sole timeline slot and keeps following new posts',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');
 const live=tb(10,'still live'),edited=tb(10,'archive edit'),later=tb(10,'another archive edit'),newer=tb(11,'new post');
 const id=await historyId(live),firstContent=await historyId(edited),laterContent=await historyId(later);
 let archive={id,rev:'10',contentId:firstContent,board:edited};
 const {idb}=testHistoryDB([makeEntry(live,10,1)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 const sent=[];
 env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);sent.push(j.action);
  let response={ok:false};
  if(j.action==='read_view')response={ok:true,rev:'10',board:live};
  if(j.action==='history_list')response={ok:true,entries:[archive]};
  if(j.action==='history_get')response={ok:true,entry:archive};
  return {ok:true,json:async()=>response};
 };
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='still live');
 await app.syncArchive();await waitUntil(()=>texts(env)[0]==='archive edit');
 assert.equal(env.historyUrl,'/whiteboard/'+id);
 assert.equal(env.els['history-next'].disabled,true);assert.equal(env.els['history-prev'].disabled,true);
 await app.navigateHistory(1);assert.equal(texts(env)[0],'archive edit');
 archive={id,rev:'10',contentId:laterContent,board:later};await app.syncArchive();await waitUntil(()=>texts(env)[0]==='another archive edit');
 await app.poll();assert.equal(texts(env)[0],'another archive edit');assert.equal(env.els.status.textContent,'接続中');
 await env.es.onmessage({data:JSON.stringify({rev:'11',board:newer})});await waitUntil(()=>texts(env)[0]==='new post');
 await app.navigateHistory(1);assert.equal(texts(env)[0],'another archive edit');assert.equal(env.historyUrl,'/whiteboard/'+id);
 await app.navigateHistory(-1);assert.equal(texts(env)[0],'new post');
 assert.equal(env.els['history-next'].disabled,true);assert.ok(!sent.includes('write_view'));assert.ok(!sent.includes('publish_view'));
});


test('cached original is replaced on direct reopen and current live is a display-command fallback',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');
 const before=tb(1,'before'),after=tb(2,'after'),live=tb(3,'live');
 const id=await historyId(before),contentId=await historyId(after),liveId=await historyId(live);
 const {idb,data}=testHistoryDB([makeEntry(before,1,1)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,search:'?id='+id,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);
  const result=j.action==='read_view'?{ok:true,rev:'3',board:live}:j.action==='history_get'&&j.id===id?{ok:true,entry:{id,rev:'1',contentId,board:after}}:{ok:false};
  return {ok:true,json:async()=>result};
 };
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='after');
 assert.equal(data.size,2);assert.ok(data.has(id));assert.ok(!data.has(makeEntry(before,1,1).hash));
 // Force a local miss while the live snapshot is still held by the viewer.
 data.delete(makeEntry(live,3,1).hash);
 await env.es.onmessage({data:JSON.stringify({action:'show_history',id:liveId,cursor:1})});
 assert.equal(app.getState().rev,'3');assert.equal(texts(env)[0],'live');
});


test('history edit SSE and missed-notification polling refresh immediately while preserving live and URL',async()=>{
 const {historyId}=await import('../history-sync.mjs');const {makeEntry}=await import('../test-support/retired/history.mjs');
 const old=tb(1,'original'),live=tb(3,'live'),edit=tb(1,'updated'),again=tb(1,'updated again');
 const id=await historyId(old),liveId=await historyId(live);
 let entry={id,rev:'1',board:old},cursor=10,notice=null,reads=0,blocked=null,entered=false,advertise=false;
 const {idb}=testHistoryDB([makeEntry(old,1,1)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,search:'?id='+id,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);let result={ok:true};
  if(j.action==='read_view')result={ok:true,rev:'3',board:live,...(advertise?{historyCursor:cursor}:{}),...(notice&&j.historyAfter<cursor?{historyChanged:notice}:{})};
  if(j.action==='history_list'){reads++;if(blocked){entered=true;await blocked;}result={ok:true,entries:[entry,{id:liveId,rev:'3',board:live}]};}
  if(j.action==='history_get')result={ok:true,entry:j.id===id?entry:{id:liveId,rev:'3',board:live}};
  return {ok:true,json:async()=>result};
 };
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='original');await app.syncArchive();const before=reads;
 await env.es.onmessage({data:JSON.stringify({action:'history_updated',id:'bad',cursor:11})});assert.equal(reads,before);
 await env.es.onmessage({data:JSON.stringify({action:'history_updated',id,cursor:10.5})});assert.equal(reads,before);
 await env.es.onmessage({data:JSON.stringify({action:'history_updated',id,cursor:10})});assert.ok(reads>before);advertise=true;
 entry={id,rev:'1',contentId:await historyId(edit),board:edit};cursor=11;
 await env.es.onmessage({data:JSON.stringify({action:'history_updated',id,cursor})});await waitUntil(()=>texts(env)[0]==='updated');
 assert.equal(app.getState().rev,'3');assert.equal(env.historyUrl,'/whiteboard/'+id);
 const n=reads;await env.es.onmessage({data:JSON.stringify({action:'history_updated',id,cursor})});assert.equal(reads,n);
 entry={id,rev:'1',contentId:await historyId(again),board:again};cursor=12;notice={action:'history_updated',id,cursor};
 await app.poll();await waitUntil(()=>texts(env)[0]==='updated again');assert.equal(app.getState().rev,'3');
 let release;blocked=new Promise(r=>release=r);
 const inflight=app.syncArchive();await waitUntil(()=>entered);
 cursor=13;await env.es.onmessage({data:JSON.stringify({action:'history_updated',id,cursor,entry,pending:true})});
 release();blocked=null;await inflight;
 assert.ok(env.timers.some(t=>t[1]===0));await env.timers.findLast(t=>t[1]===0)[0]();
 assert.equal(texts(env)[0],'updated again');
 entry={id,rev:'1',board:old};cursor=14;
 await env.es.onmessage({data:JSON.stringify({action:'history_updated',id,cursor,error:'history conflict'})});
 await waitUntil(()=>texts(env)[0]==='original');
 assert.equal(env.historyUrl,'/whiteboard/'+id);
 await env.es.onmessage({data:JSON.stringify({action:'history_updated',id:liveId,cursor:15,error:'history conflict'})});
});

test('initial read establishes the archive notification baseline without replaying older edits',async()=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 const requests=[];
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);requests.push(j);return {ok:true,json:async()=>({ok:true,rev:'1',board:tb(1,'live'),historyCursor:8})};};
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='live');
 await app.poll();assert.equal(requests.filter(j=>j.action==='read_view').at(-1).historyAfter,8);
});

test('archive writes still fail clearly when GAS is unavailable',async()=>{
 const {installArchive}=await import('../test-support/retired/viewer-archive.mjs');
 const app={io:{fetch:async()=>({ok:false}),AbortSignal,window:{BOARD_ENDPOINT:'https://example.invalid/gas'}},view:{realtime:{viewToken:'vt'}},address:{}};
 installArchive(app);
 await assert.rejects(app.historyRequest('history_put',{}),/history unavailable/);
});

test('cached edit of the live ID is rendered by a new follower and reopens at the rightmost slot',async()=>{
 const {historyId,snapshotRecord}=await import('../test-support/retired/history-sync.mjs');
 const live=tb(10,'live source'),edited=tb(10,'cached edit');
 const id=await historyId(live),entry={id,rev:'10',board:edited,contentId:await historyId(edited)};
 for(const direct of [false,true]){
  const {idb}=testHistoryDB([snapshotRecord(entry,Date.now())]);
  const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,search:direct?'?id='+id:'',storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
  let release;const gate=new Promise(r=>release=r);
  env.fetch=async(url,o)=>{const j=JSON.parse(o.body);if(direct&&j.action==='read_view')await gate;return {ok:true,json:async()=>j.action==='read_view'?{ok:true,rev:'10',board:live}:j.action==='history_get'?{ok:true,entry}:{ok:false}};};
  const app=createLegacyApp(env);
  if(direct){await waitUntil(()=>texts(env)[0]==='cached edit'&&env.els.status.textContent==='個別の図');release();}
  await waitUntil(()=>texts(env)[0]==='cached edit'&&app.getState().rev==='10');
  for(let i=0;i<20&&env.els.status.textContent!=='接続中';i++){await app.poll();await new Promise(r=>setTimeout(r,5));}
  await waitUntil(()=>env.els.status.textContent==='接続中'&&env.historyUrl==='/whiteboard/'+id);
  assert.equal(env.els['history-next'].disabled,true);
  await env.es.onmessage({data:JSON.stringify({rev:'11',board:tb(11,'new')})});await waitUntil(()=>texts(env)[0]==='new');
 }
});

test('late HTTP acknowledgment cannot overwrite a newer cached SSE history entry',async()=>{
 const {installArchive}=await import('../test-support/retired/viewer-archive.mjs');
 const {historyId,snapshotRecord}=await import('../test-support/retired/history-sync.mjs');
 const old=tb(1,'old'),mid=tb(1,'middle'),latest=tb(1,'latest');
 const id=await historyId(old),midId=await historyId(mid),latestId=await historyId(latest);
 const incoming={id,rev:'1',board:mid,contentId:midId};
 for(const [current,expected,merged] of [[null,id,true],[incoming,id,true],[{id,rev:'1',board:old,contentId:id},id,true],[{id,rev:'1',board:latest,contentId:latestId},id,false]]){
  const values=current?[snapshotRecord(current,1)]:[];
  const calls=[];
  const app={io:{},view:{currentId:id},address:{},historyStore:{list:async()=>values,merge:async r=>calls.push(r)},enqueue:async f=>f(),draw:async(...a)=>calls.push(a)};
  installArchive(app);await app.acceptHistoryEdit({id,entry:incoming},expected);
  assert.equal(calls.length,merged?2:0);
 }
});

test('refreshing timeline ignores a stale live digest when a new post arrives',async()=>{
 const {installLocalHistory}=await import('../test-support/retired/viewer-archive.mjs');
 const {historyId,snapshotRecord}=await import('../test-support/retired/history-sync.mjs');
 const before=tb(1,'old live'),after=tb(2,'new live'),edited=tb(1,'edit');
 const entry={id:await historyId(before),rev:'1',board:edited,contentId:await historyId(edited)};
 const env=makeEnv(),view={liveBoard:before,currentBoard:after,rev:'2'};
 const app={ui:{prev:env.document.getElementById('history-prev'),next:env.document.getElementById('history-next')},view,historyStore:{list:async()=>[snapshotRecord(entry,1)]}};
 const crypto=globalThis.crypto,original=crypto.subtle.digest;let release,entered=false;
 const gate=new Promise(r=>release=r);
 crypto.subtle.digest=async function(...args){entered=true;await gate;return original.apply(this,args);};
 try{
  installLocalHistory(app);const pending=app.refreshArrows();await waitUntil(()=>entered);view.liveBoard=after;release();await pending;
  assert.equal(view.entries[0].board,after);
 }finally{crypto.subtle.digest=original;}
});

test('an unobserved edited live archive protects deletion until its content is displayed',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const {makeEntry}=await import('../test-support/retired/history.mjs');
 const live=tb(10,'still live'),edited=tb(10,'archive edit'),id=await historyId(live);
 let archive={id,rev:'10',contentId:await historyId(edited),board:edited},listFail=true;
 const {idb}=testHistoryDB([makeEntry(live,10,1)]);
 const env=makeEnv({indexedDB:idb,crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.window.confirm=()=>true;
 const sent=[];
 env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);sent.push(j.action);
  let response={ok:false};
  if(j.action==='read_view')response={ok:true,rev:'10',board:live};
  if(j.action==='history_list')response=listFail?{ok:false}:{ok:true,entries:archive?[archive]:[]};
  if(j.action==='history_get'&&archive)response={ok:true,entry:archive};
  if(j.action==='history_delete'){assert.equal(j.id,id);archive=null;response={ok:true,deleted:true};}
  return {ok:true,json:async()=>response};
 };
 const app=createLegacyApp(env);await waitUntil(()=>texts(env)[0]==='still live'&&env.historyUrl==='/whiteboard/'+id);
 await env.els['delete-board'].listeners.click();assert.match(env.els.status.textContent,/共有履歴を確認できません/);
 listFail=false;await env.els['delete-board'].listeners.click();assert.match(env.els.status.textContent,/履歴を開いてから/);
 await app.syncArchive();await waitUntil(()=>texts(env)[0]==='archive edit');
 await env.els['delete-board'].listeners.click();assert.equal(texts(env)[0],'still live');
 assert.ok(!sent.includes('prepare_history_delete'));assert.ok(!sent.includes('publish_view'));
});

test('safe live admission uses only the distributor endpoint',async()=>{
 const {installArchive}=await import('../test-support/retired/viewer-archive.mjs');
 const calls=[],realtime={endpoint:'https://example.invalid/distributor',viewToken:'vt'};
 const app={io:{fetch:async(url,o)=>{calls.push([url,JSON.parse(o.body)]);return {ok:true,json:async()=>({ok:false,error:'history capacity'})};},AbortSignal,window:{BOARD_ENDPOINT:'https://example.invalid/gas'}},view:{realtime},address:{}};
 installArchive(app);
 const id='a'.repeat(64);
 assert.deepEqual(await app.historyRequest('history_prepare_edit',{id,expectedContentId:id},true),{ok:false,error:'history capacity'});
 assert.deepEqual(calls,[[realtime.endpoint,{action:'history_prepare_edit',token:'vt',id,expectedContentId:id}]]);
});

test('restore confirmation and mutation use only the distributor, never direct GAS',async()=>{
 const {installArchive}=await import('../test-support/retired/viewer-archive.mjs');
 const calls=[],realtime={endpoint:'https://example.invalid/distributor',viewToken:'vt'};
 const app={io:{fetch:async(url,o)=>{calls.push([url,JSON.parse(o.body)]);return {ok:false,status:503};},AbortSignal,window:{BOARD_ENDPOINT:'https://example.invalid/gas'}},view:{realtime},address:{}};
 installArchive(app);
 for(const action of ['history_restore_info','history_restore_live'])await assert.rejects(app.historyRequest(action,{id:'a'.repeat(64)}),/history unavailable/);
 assert.deepEqual(calls.map(c=>c[0]),[realtime.endpoint,realtime.endpoint]);
});

test('editing leaves only the active text out of the common Canvas and restores it on cancel or repaint',async()=>{
 const {createBoardRenderer}=await import('../board-renderer.mjs');
 const env=makeEnv(),canvas=env.document.getElementById('board'),renderer=createBoardRenderer(env,env.document.getElementById('stage'),env.document.getElementById('text-layer'));
 const draw=async(b=board)=>{const {dimensions,objects}=renderer.prepare(b);renderer.paint(b,dimensions,await objects);};
 const texts=()=>painted(canvas,'fillText').map(c=>c[1]);
 const reset=()=>{canvas.calls.length=0;};
 renderer.fit();await draw();
 assert.deepEqual(texts(),['hi']);assert.equal(painted(canvas,'drawImage').length,1);assert.equal(painted(canvas,'roundRect').length,1);
 assert.equal(canvas.width,1200);assert.equal(canvas.style.width,'1200px');
 const textEl=env.document.getElementById('text-layer').children[0];assert.equal(textEl.tabIndex,0);assert.equal(textEl.attrs.role,'button');assert.match(textEl.attrs['aria-label'],/文字を編集/);assert.equal(textEl.style.left,'10px');
 let resizes=0;reset();
 renderer.setTextEditing('t',()=>resizes++);assert.deepEqual(texts(),[]);assert.equal(painted(canvas,'drawImage').length,1);assert.equal(painted(canvas,'roundRect').length,1);
 const first=resizes;renderer.fit();assert.ok(resizes>first);
 reset();renderer.setTextEditing(null);assert.deepEqual(texts(),['hi']);
 renderer.setTextEditing('t',()=>resizes++);reset();await draw();assert.deepEqual(texts(),['hi']);
 reset();renderer.setTextEditing('missing');assert.deepEqual(texts(),['hi']);renderer.setTextEditing(null);
});

test('common renderer: validation, image cache, hidden stage, orientation and pixel-ratio limits',async()=>{
 const {createBoardRenderer,backingPixelRatio}=await import('../board-renderer.mjs');
 const env=makeEnv(),stage=env.document.getElementById('stage'),canvas=env.document.getElementById('board');
 let decodes=0;env.Image=class{async decode(){decodes++;if(this.src.endsWith('BAD='))throw Error('decode');}};
 const renderer=createBoardRenderer(env,stage,env.document.getElementById('text-layer'));
 const layouts=[];renderer.setNavigationLayout(l=>layouts.push(l));
 assert.deepEqual(layouts.at(-1),{width:1200,height:675,left:0,boardWidth:1200,boardHeight:675});
 const draw=async b=>{const {dimensions,objects}=renderer.prepare(b);renderer.paint(b,dimensions,await objects);};
 // Invalid boards never reach the screen; the common library decides.
 assert.throws(()=>renderer.prepare(null),/Invalid Board JSON/);
 assert.throws(()=>renderer.prepare({schema:1,demo:true,objects:[{id:'l',type:'line',x:0,y:0,w:10,h:0,color:'#000000'}]}),/position or size/);
 await assert.rejects(renderer.prepare({schema:1,demo:true,objects:[{id:'i',type:'image',x:0,y:0,w:1,h:1,src:'data:image/png;base64,BAD='}]}).objects,/decode/);
 // Images decode once and the cache keeps at most 24.
 const many={schema:1,demo:true,objects:Array.from({length:25},(_,i)=>({id:'i'+i,type:'image',x:0,y:0,w:10,h:10,color:'#000000',src:'data:image/png;base64,AA'+String(i).padStart(2,'A')}))};
 decodes=0;await draw(many);assert.equal(decodes,25);assert.equal(painted(canvas,'drawImage').slice(-25).length,25);
 await draw({...many,objects:many.objects.slice(1)});assert.equal(decodes,25);
 await draw({...many,objects:many.objects.slice(0,1)});assert.equal(decodes,26);
 // A hidden stage has no size: nothing is drawn until it is fitted again.
 canvas.calls.length=0;stage.clientWidth=0;renderer.fit();assert.equal(canvas.calls.length,0);assert.equal(layouts.at(-1).left,0);
 // Portrait boards refit the stage; schema 2 shapes draw in their time-0 state.
 stage.clientWidth=1200;
 const v2={schema:2,demo:true,orientation:'portrait',objects:[
  {id:'e',type:'ellipse',x:10,y:10,w:100,h:50,color:'#ff0000',animation:{durationMs:1000,keyframes:[{t:0,translateX:40,opacity:0.5},{t:1000,translateX:400,opacity:1}]}},
  {id:'p',type:'polygon',x:0,y:0,w:100,h:100,color:'#00ff00',points:[[0,0],[1,0],[0,1]]}]};
 canvas.calls.length=0;await draw(v2);
 assert.equal(layouts.at(-1).boardWidth,675);assert.equal(painted(canvas,'ellipse').length,1);assert.equal(painted(canvas,'closePath').length,1);
 assert.deepEqual(painted(canvas,'translate')[0],['translate',10+50+40,10+25]);
 assert.ok(canvas.calls.some(c=>c[0]==='set'&&c[1]==='globalAlpha'));
 // Very large or dense screens stay inside the renderer's backing-store limits.
 assert.equal(backingPixelRatio(1200,675,2),2);assert.equal(backingPixelRatio(1200,675,undefined),1);assert.equal(backingPixelRatio(1200,675,-1),1);
 const r=backingPixelRatio(3840,2160,3);assert.ok(3840*r*2160*r<=32_000_000&&r<3);
 assert.ok(backingPixelRatio(16000,10,4)*16000<=16384);
 env.window.devicePixelRatio=2;renderer.fit();assert.equal(canvas.width,2400);
});

// Production entry point mode dispatch: no legacy traffic before proof.
test('verified journal viewer uses normal URL, local navigation, shared picker and generation-bound reads only',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const {historyId}=await import('../history-sync.mjs');
 const boards=[tb(1,'旧図'),tb(2,'最新図')],ids=['1'.repeat(64),'2'.repeat(64)],generation='a'.repeat(64),digest='b'.repeat(64),scope='c'.repeat(64),token='v'.repeat(40);
 const rows=await Promise.all(boards.map(async(b,i)=>({id:ids[i],contentId:await historyId(b),version:1,order:i+1,board:b})));
 const env=makeEnv({crypto:globalThis.crypto,navigator:{onLine:true,locks:{request:async(key,opts,fn)=>fn({name:key})}},storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/realtime',viewToken:token})}});
 env.AbortSignal=globalThis.AbortSignal;
 let cursor=0,display=null;const calls=[];
 env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);calls.push(j);
  let result;
  if(j.action==='transport_mode')result={ok:true,mode:'unified',generation,scope};
  else if(j.action==='journal_read_view')result={ok:true,unified:true,generation,seq:2,digest,records:rows,latestId:ids[1],id:ids[1],contentId:rows[1].contentId,board:boards[1],displayCursor:cursor,...(display?{display}:{})};
  else if(j.action==='history_get')result={ok:true,generation,seq:2,digest,entry:rows.find(r=>r.id===j.id)};
  else if(j.action==='show_history'){display={action:'show_history',generation,id:j.id,cursor:++cursor};result={ok:true,...display};}
  else throw Error('unexpected legacy action '+j.action);
  return {ok:true,json:async()=>result};
 };
 const app=createApp(env);
 await waitUntil(()=>texts(env)[0]==='最新図'&&env.es);
 assert.equal(env.historyUrl,'/whiteboard/'+ids[1]);
 assert.equal(env.els['edit-link'].href,'https://example.invalid/whiteboard/post/'+ids[1]);
 assert.match(String(env.es.url),/g=a{64}/);
 await app.navigateHistory(1);assert.equal(texts(env)[0],'旧図');assert.equal(calls.some(j=>j.action==='show_history'),false);
 await waitUntil(()=>env.els['shared-picker'].disabled===false);
 await app.navigateSharedHistory(ids[1]);assert.equal(texts(env)[0],'最新図');
 assert.equal(calls.filter(j=>j.action==='show_history').length,1);
 env.location.pathname='/whiteboard/'+ids[0];env.location.href='https://example.invalid'+env.location.pathname;
 await app.openSnapshot();assert.equal(texts(env)[0],'旧図');
 assert.ok(calls.filter(j=>j.action!=='transport_mode').every(j=>j.generation===generation));
 await app.poll();app.connectSse();assert.ok(!calls.some(j=>['read_view','publish_view','history_list','history_update','fallback_ack'].includes(j.action)));
});

test('unknown mode blocks old startup and stale login outcome cannot start either controller',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/realtime',viewToken:'v'.repeat(40)})}});
 env.negotiateTransport=negotiateProductionTransport;env.AbortSignal=globalThis.AbortSignal;
 const actions=[];env.fetch=async(url,o)=>{actions.push(JSON.parse(o.body).action);return {ok:true,json:async()=>({ok:false,error:'unknown action'})};};
 const app=createApp(env);await flush();
 assert.equal(app.getState().linked,false);
 assert.equal(env.els['delete-board'].disabled,true);
 assert.equal(env.els['shared-picker'].disabled,true);
 assert.equal(env.es,undefined);assert.deepEqual(actions,['transport_mode']);
 await app.poll();assert.deepEqual(actions,['transport_mode']);
});

test('verified legacy activation stays compatible, revokes the active feed on logout, and ignores late SSE',async()=>{
 const {negotiateLegacyFixtureTransport}=await import('../transport-mode.mjs');
 const scope='c'.repeat(64),token='v'.repeat(40);
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/realtime',viewToken:token})}});
 env.negotiateTransport=negotiateLegacyFixtureTransport;env.AbortSignal=globalThis.AbortSignal;
 const actions=[];
 env.fetch=async(url,o)=>{
  const j=JSON.parse(o.body);actions.push(j.action);
  return {ok:true,json:async()=>j.action==='transport_mode'?{ok:true,mode:'legacy',generation:null,scope}:{ok:true,rev:'1',board}};
 };
 const app=createLegacyApp(env);await waitUntil(()=>app.getState().rev==='1'&&env.es);
 assert.equal(actions[0],'transport_mode');assert.ok(actions.includes('read_view'));
 const stream=env.es;env.els.logout.listeners.click();await flush();
 assert.equal(stream.closed,true);assert.equal(app.getState().linked,false);
 const before=actions.length;await stream.onmessage({data:JSON.stringify({rev:'2',board:tb(2,'late')})});
 await app.poll();assert.equal(actions.length,before);assert.equal(app.getState().rev,'1');
});

test('logout during pending mode verification cannot activate either controller',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const scope='c'.repeat(64),token='v'.repeat(40);
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/realtime',viewToken:token})}});
 env.negotiateTransport=negotiateProductionTransport;env.AbortSignal=globalThis.AbortSignal;
 let release;const gate=new Promise(r=>release=r);const actions=[];
 env.fetch=async(url,o)=>{actions.push(JSON.parse(o.body).action);await gate;return {ok:true,json:async()=>({ok:true,mode:'legacy',generation:null,scope})};};
 const app=createApp(env);env.els.logout.listeners.click();release();await flush();
 assert.equal(app.getState().linked,false);assert.equal(env.es,undefined);assert.deepEqual(actions,['transport_mode']);
});

// Production session epochs: stale results, legacy draft migration, and reload.
test('mode proof delayed across logout is ignored even when the transport resolves despite cancellation',async()=>{
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:'v'.repeat(40)})}});
 let release;env.negotiateTransport=()=>new Promise(r=>release=r);
 const app=createApp(env);env.els.logout.listeners.click();release({mode:'legacy'});await flush();
 assert.equal(app.getState().linked,false);assert.equal(env.es,undefined);assert.equal(env.fetches.length,0);
 assert.equal(app.draw,undefined);assert.equal(app.connectSse(),undefined);assert.equal(app.navigateHistory(1),undefined);assert.equal(app.navigateSharedHistory('x'),undefined);assert.equal(app.syncArchive,undefined);assert.equal(app.openSnapshot(),undefined);
});
test('verified unified viewer holds old local drafts without replay, keeps individual URL on build refresh, and tears down on session change',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const {historyId}=await import('../history-sync.mjs');
 const generation='a'.repeat(64),scope='c'.repeat(64),token='v'.repeat(40),id='1'.repeat(64),b=tb(1,'保存済み'),contentId=await historyId(b);
 const session={endpoint:'https://example.invalid/live',viewToken:token};
 for(const verify of [async()=>[{steps:[{board:b}]}],async()=>{throw Error('disk');}]){
  const env=makeEnv({crypto:globalThis.crypto,pathname:'/whiteboard/'+id,href:'https://example.invalid/whiteboard/'+id,build:'0'.repeat(20),navigator:{onLine:true,locks:{request:async(k,o,fn)=>fn({name:k})}},storage:{'wb-session':JSON.stringify(session)}});
  env.negotiateTransport=negotiateProductionTransport;env.AbortSignal=globalThis.AbortSignal;env.draftStore={list:verify};
  const calls=[];
  env.fetch=async(url,o)=>{
   if(!o?.body)return {ok:true,text:async()=>'<meta name="whiteboard-build" content="'+ '1'.repeat(20)+'">'};
   const j=JSON.parse(o.body);calls.push(j.action);
   const result=j.action==='transport_mode'?{ok:true,mode:'unified',generation,scope}:{ok:true,unified:true,generation,seq:1,digest:'b'.repeat(64),records:[{id,contentId,version:1,order:1,board:b}],latestId:id,id,contentId,board:b,displayCursor:0};
   return {ok:true,json:async()=>result};
  };
  createApp(env);await waitUntil(()=>texts(env)[0]==='保存済み'&&env.es);
  assert.equal(env.els['delete-board'].disabled,true);assert.match(env.els['text-sync-status'].textContent,/旧方式/);
  env.els['update-board'].listeners.click();assert.match(env.location.replaced,new RegExp('/whiteboard/'+id+'\\?v='));
  env.storage.set('wb-session',JSON.stringify({...session,viewToken:'w'.repeat(40)}));env.window.listeners.storage({key:'wb-session'});await flush();
  assert.equal(env.es.closed,true);assert.equal(env.location.reloads,1);assert.ok(!calls.some(x=>['history_update','journal_apply'].includes(x)));
 }
});
test('late legacy SSE open/error and connect after logout do not schedule feed recovery',async()=>{
 const {negotiateLegacyFixtureTransport}=await import('../transport-mode.mjs');
 const scope='c'.repeat(64),token='v'.repeat(40);
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:token})}});
 env.negotiateTransport=negotiateLegacyFixtureTransport;env.AbortSignal=globalThis.AbortSignal;
 env.fetch=async(url,o)=>({ok:true,json:async()=>JSON.parse(o.body).action==='transport_mode'?{ok:true,mode:'legacy',generation:null,scope}:{ok:true,rev:'1',board}});
 const app=createLegacyApp(env);await waitUntil(()=>app.getState().rev==='1'&&env.es);
 const stream=env.es;stream.onerror();assert.ok(env.timers.some(x=>x[1]===3000));
 env.els.logout.listeners.click();await flush();const n=env.timers.length;
 stream.onopen();stream.onerror();app.connectSse();assert.equal(env.timers.length,n);assert.equal(env.es,stream);
});


test('concurrent session restoration aborts older mode proof; unsupported mode never starts controller',async()=>{
 const token='v'.repeat(40),session={endpoint:'https://example.invalid/live',viewToken:token};
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)}});
 const calls=[];env.negotiateTransport=(env,session,signal)=>new Promise(resolve=>calls.push({resolve,signal}));
 const app=createApp(env);env.storage.set('wb-session',JSON.stringify({...session,viewToken:'w'.repeat(40)}));env.window.listeners.storage({key:'wb-session'});
 assert.equal(calls.length,2);assert.equal(calls[0].signal.aborted,true);calls[0].resolve({mode:'legacy'});calls[1].resolve({mode:'unexpected'});await flush();
 assert.equal(app.getState().linked,false);assert.equal(env.es,undefined);assert.match(env.els.status.textContent,/停止/);
});
test('logout while old-draft index is checking cannot start unified viewer',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const generation='a'.repeat(64),scope='c'.repeat(64),token='v'.repeat(40);
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/live',viewToken:token})}});
 env.negotiateTransport=negotiateProductionTransport;env.AbortSignal=globalThis.AbortSignal;let release,started;
 const gate=new Promise(r=>release=r),entered=new Promise(r=>started=r);env.draftStore={list:async()=>{started();await gate;return [];}};
 env.fetch=async()=>({ok:true,json:async()=>({ok:true,mode:'unified',generation,scope})});
 const app=createApp(env);await entered;env.els.logout.listeners.click();release();await flush();
 assert.equal(app.getState().linked,false);assert.equal(env.es,undefined);
});
test('reauthentication received while disposed old controller remains in page reloads, never installs another feed',async()=>{
 const {negotiateLegacyFixtureTransport}=await import('../transport-mode.mjs');
 const token='v'.repeat(40),scope='c'.repeat(64),session={endpoint:'https://example.invalid/live',viewToken:token};
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)}});
 env.negotiateTransport=negotiateLegacyFixtureTransport;env.AbortSignal=globalThis.AbortSignal;
 env.fetch=async(url,o)=>({ok:true,json:async()=>JSON.parse(o.body).action==='transport_mode'?{ok:true,mode:'legacy',generation:null,scope}:{ok:true,rev:'1',board}});
 const app=createLegacyApp(env);await waitUntil(()=>app.getState().rev==='1');const stream=env.es;
 env.els.logout.listeners.click();env.storage.set('wb-session',JSON.stringify({...session,viewToken:'w'.repeat(40)}));env.window.listeners.storage({key:'wb-session'});await flush();
 assert.equal(env.location.reloads,1);assert.equal(env.es,stream);assert.equal(stream.closed,true);
});

test('offline legacy reload is local-only until authenticated mode is reconfirmed; unified recovery reloads without a legacy request',async()=>{
 const {negotiateLegacyFixtureTransport}=await import('../transport-mode.mjs');
 const scope='c'.repeat(64),generation='a'.repeat(64),token='v'.repeat(40),session={endpoint:'https://example.invalid/live',viewToken:token};
 for(const recovered of ['legacy','unified']){
  const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)}});
  env.negotiateTransport=negotiateLegacyFixtureTransport;env.AbortSignal=globalThis.AbortSignal;
  let mode='legacy';const actions=[];
  env.fetch=async(url,o)=>{
   const action=JSON.parse(o.body).action;actions.push(action);
   if(action==='transport_mode'){
    if(mode==='offline')throw Error('offline');
    return {ok:true,status:200,json:async()=>({ok:true,mode,generation:mode==='unified'?generation:null,scope})};
   }
   assert.equal(mode,'legacy','legacy transport is forbidden before positive proof');
   return {ok:true,json:async()=>({ok:true,rev:'1',board})};
  };
  await negotiateLegacyFixtureTransport(env,session);
  actions.length=0;mode='offline';
  const app=createLegacyApp(env);await waitUntil(()=>app.getState().linked);await flush();
  assert.equal(env.es,undefined);assert.ok(actions.every(a=>a==='transport_mode'));
  mode='frozen';await app.poll();assert.equal(env.es,undefined);assert.ok(actions.every(a=>a==='transport_mode'));
  mode=recovered;await app.poll();
  if(recovered==='legacy'){
   await waitUntil(()=>app.getState().rev==='1'&&env.es);
   assert.ok(actions.includes('read_view'));
  }else{
   await waitUntil(()=>env.location.reloads===1);
   assert.equal(env.es,undefined);assert.ok(actions.every(a=>a==='transport_mode'));
  }
 }
});

test('unexpected refreshed offline proof stays local; calls before authorization cannot start network',async()=>{
 const token='v'.repeat(40),session={endpoint:'https://example.invalid/live',viewToken:token};
 const env=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)}});
 env.AbortSignal=globalThis.AbortSignal;
 let resolve;const gate=new Promise(r=>resolve=r);
 let calls=0;env.negotiateTransport=async()=>++calls===1?gate:{mode:'unexpected'};
 const app=createLegacyApp(env);
 assert.equal(app.poll(),undefined);assert.equal(app.openSnapshot(),undefined);
 resolve({mode:'legacy-offline'});await waitUntil(()=>app.getState().linked);await flush();
 await app.poll();assert.equal(env.es,undefined);assert.equal(env.fetches.length,0);
});

test('unified-only viewer reauth after disposal reloads, and stale legacy injection never starts any feed',async()=>{
 const {historyId}=await import('../history-sync.mjs');
 const token='v'.repeat(40),scope='c'.repeat(64),generation='a'.repeat(64),id='1'.repeat(64),contentId=await historyId(board),session={endpoint:'https://example.invalid/live',viewToken:token};
 const env=makeEnv({crypto:globalThis.crypto,navigator:{onLine:true,locks:{request:async(k,o,fn)=>fn({})}},storage:{'wb-session':JSON.stringify(session)}});env.AbortSignal=globalThis.AbortSignal;
 const calls=[];
 env.fetch=async(url,o)=>{const j=JSON.parse(o.body);calls.push(j.action);return {ok:true,json:async()=>j.action==='transport_mode'?{ok:true,mode:'unified',generation,scope}:{ok:true,unified:true,generation,seq:1,digest:'d'.repeat(64),records:[{id,contentId,version:1,order:1,board}],latestId:id,id,contentId,board,displayCursor:0}};};
 const app=createApp(env);await waitUntil(()=>app.getState().rev==='1'&&env.es);
 const stream=env.es;assert.equal(app.keepAwake.enabled,false);
 env.els.logout.listeners.click();env.storage.set('wb-session',JSON.stringify({...session,viewToken:'w'.repeat(40)}));env.window.listeners.storage({key:'wb-session'});await flush();
 assert.equal(env.location.reloads,1);assert.equal(env.es,stream);assert.equal(stream.closed,true);
 const retired=makeEnv({crypto:globalThis.crypto,storage:{'wb-session':JSON.stringify(session)}});retired.negotiateTransport=async()=>({mode:'legacy'});retired.AbortSignal=globalThis.AbortSignal;
 const denied=createApp(retired);await flush();assert.equal(denied.getState().linked,false);assert.equal(retired.es,undefined);assert.equal(retired.fetches.length,0);
});

test('leaving the viewer cancels a pending network retry without enabling controls',async()=>{
 const {negotiateProductionTransport}=await import('../transport-mode.mjs');
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/realtime',viewToken:'v'.repeat(40)})}});
 let signal;
 env.negotiateTransport=(env,session,currentSignal,opts)=>{
  signal=currentSignal;
  return negotiateProductionTransport(env,session,signal,opts);
 };
 env.AbortSignal=globalThis.AbortSignal;
 const actions=[];
 env.fetch=async(url,opts)=>{actions.push(JSON.parse(opts.body).action);return new Response(null,{status:503});};
 const app=createApp(env);await flush();
 assert.equal(env.els.status.textContent,'通信方式確認中');
 assert.equal(env.els['edit-link'].hidden,true);
 assert.equal(env.els['delete-board'].disabled,true);
 env.window.listeners.pagehide({persisted:true});
 assert.equal(signal.aborted,false);
 env.window.listeners.pagehide({persisted:false});
 assert.equal(signal.aborted,true);
 await new Promise(resolve=>setTimeout(resolve,400));
 assert.deepEqual(actions,['transport_mode']);
 assert.equal(app.getState().linked,false);
 assert.equal(env.es,undefined);
});

test('animation clock: finite and infinite playback, text overlay transforms, resize, replacement and stop',async()=>{
 const {createBoardRenderer}=await import('../board-renderer.mjs');
 const env=makeEnv(),stage=env.document.getElementById('stage'),layer=env.document.getElementById('text-layer'),canvas=env.document.getElementById('board');
 let next=0,frames=new Map();
 env.window.requestAnimationFrame=cb=>{frames.set(++next,cb);return next;};
 env.window.cancelAnimationFrame=id=>frames.delete(id);
 const tick=t=>{const [id,cb]=frames.entries().next().value;frames.delete(id);cb(t);};
 const r=createBoardRenderer(env,stage,layer);
 const draw=async b=>{const s=r.prepare(b);r.paint(b,s.dimensions,await s.objects);};
 const v2={schema:2,demo:true,objects:[{id:'t',type:'text',text:'Animated',x:10,y:20,w:50,h:20,animation:{durationMs:100,iterations:1,keyframes:[{t:0,opacity:0},{t:100,opacity:1,translateX:50}]}}]};
 r.fit();await draw(v2);
 assert.equal(frames.size,1);assert.equal(layer.children[0].style.visibility,'hidden');
 r.fit();assert.equal(frames.size,1);
 tick(1000);tick(1050);assert.equal(layer.children[0].style.visibility,'visible');assert.match(layer.children[0].style.transform,/translate\(25px/);
 tick(1100);assert.equal(frames.size,0);assert.match(layer.children[0].style.transform,/translate\(50px/);
 await draw({...v2,objects:v2.objects.map(o=>({...o,animation:{...o.animation,iterations:'infinite'}}))});
 tick(1200);tick(1250);assert.equal(frames.size,1);
 stage.clientWidth=0;r.fit();tick(1300);assert.equal(frames.size,0);
 stage.clientWidth=1200;r.fit();assert.equal(frames.size,1);
 await draw(board);assert.equal(frames.size,0);
 await draw(v2);assert.equal(frames.size,1);r.stopAnimation();assert.equal(frames.size,0);
 assert.ok(canvas.calls.length);
});
