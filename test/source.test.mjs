import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../source.mjs';

const board={schema:1,demo:true,objects:[
 {id:'r',type:'rect',x:0,y:0,w:100,h:50,color:'#dbeafe'},
 {id:'t',type:'text',x:10,y:10,w:80,h:20,color:'#111111',text:'hi'},
 {id:'l',type:'line',x:0,y:60,w:100,h:2,color:'#333333'},
 {id:'i',type:'image',x:0,y:70,w:40,h:20,color:'#000000',src:'data:image/png;base64,AAAA'},
]};
const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};

function makeEnv(opts={}){
 const els={};
 const el=id=>els[id]??={id,hidden:id!=='stage',textContent:'',clientWidth:1200,clientHeight:675,children:[],style:{},
  appendChild(c){this.children.push(c);},replaceChildren(...c){this.children=c;},
  listeners:{},addEventListener(e,f){this.listeners[e]=f;}};
 const docListeners=[];
 const document={hidden:false,body:{dataset:{},appendChild:el=>{env.appended=el;}},
  createElement:tag=>({tag,children:[],style:{},className:'',textContent:'',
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
  location:{hash:opts.hash||'',href:opts.href||'https://example.invalid/whiteboard/',pathname:'/whiteboard/',search:'',
   reloads:0,reload(){this.reloads++;},replaced:null,replace(u){this.replaced=u;}},
  localStorage:{getItem:k=>{if(opts.storageThrow)throw Error();return storage.get(k)??null;},
   setItem:(k,v)=>{if(opts.setThrow)throw Error();storage.set(k,v);},
   removeItem:k=>{if(opts.removeThrow)throw Error();storage.delete(k);}},
  fetch:opts.fetch||(async(url,o)=>{fetches.push([url,o]);return {ok:true,json:async()=>({ok:true,rev:'1',board}),text:async()=>''};}),
  EventSource:class{constructor(u){env.es=this;this.url=u;}close(){this.closed=true;}},
  ResizeObserver:class{constructor(f){env.ro=f;}observe(r){env.observed=r;}},
  Image:class{async decode(){this.naturalWidth=40;this.naturalHeight=20;}},
  history:{state:null,replaceState:(s,t,u)=>{if(opts.historyThrow)throw Error();env.historyUrl=u;}},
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
  saveBoardAsPptx:opts.save||(async()=>{}),
  google:opts.google,
 };
 env.els=els;env.timers=timers;env.intervals=intervals;env.storage=storage;env.fetches=fetches;env.docListeners=docListeners;
 return env;
}
const googleOk=(env,capture={})=>({accounts:{id:{
 initialize:o=>{capture.init=o;},renderButton:(b,o)=>{capture.btn=[b,o];},prompt:()=>{capture.prompted=true;},
 disableAutoSelect:()=>{capture.disabled=true;}}}});

test('no endpoint configured shows unconfigured status',()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 createApp(env);
 assert.equal(env.els.status.textContent,'公開先が未設定です');
});

test('login flow: prompt, credential success and failure',async()=>{
 const cap={};const env=makeEnv();
 env.google=googleOk(env,cap);
 let authOk=true;
 env.fetch=async(url,o)=>{
  if(o?.body?.includes('"auth"'))return {ok:true,json:async()=>authOk?{ok:true,endpoint:'https://example.invalid/wb/',viewToken:'vt'}:{ok:false}};
  return {ok:true,json:async()=>({ok:true,rev:'1',board})};
 };
 const app=createApp(env);
 assert.equal(env.els.login.hidden,false);
 assert.equal(cap.init.client_id,'cid');
 await cap.init.callback({credential:'cred'});
 await flush();
 assert.equal(env.els.login.hidden,true);
 assert.equal(env.els.logout.hidden,false);
 assert.equal(env.els['pptx-save'].hidden,false);
 assert.ok(env.storage.get('wb-session'));
 assert.equal(app.getState().rev,'1');
 authOk=false;
 await app.onCredential({credential:'bad'});
 assert.equal(env.els.status.textContent,'ログインできませんでした');
});

test('login waits for google script then retries',async()=>{
 const env=makeEnv();env.google=undefined;
 createApp(env);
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
 createApp(env);await flush();
 assert.equal(env.els.logout.hidden,false);
 assert.ok(env.storage.get('wb-session'));

 const env2=makeEnv({hash:'#magic=tok'});const cap={};env2.google=googleOk(env2,cap);
 env2.fetch=async()=>({ok:true,json:async()=>({ok:false})});
 createApp(env2);await flush();
 assert.equal(env2.els.login.hidden,false);
});

test('session restore and broken storage',async()=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 createApp(env);await flush();
 assert.equal(env.els.logout.hidden,false);
 assert.equal(env.es.url.searchParams.get('t'),'vt');

 const env2=makeEnv({endpoint:'',clientId:'',storageThrow:true});
 createApp(env2);
 assert.equal(env2.els.status.textContent,'公開先が未設定です');
});

test('sse message, invalid message, error reconnect',async()=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.fetch=async()=>({ok:true,json:async()=>({ok:true,rev:'1',board})});
 const app=createApp(env);await flush();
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
 const app2=createApp(env2);
 app2.connectSse();
});

test('poll branches: hidden, errors, unchanged, timing report',async()=>{
 const key='a'.repeat(40);
 const env=makeEnv({hash:'#measure='+key+'&magic=tok'});
 let mode='ok';
 env.fetch=async(url,o)=>{
  env.fetches.push([String(url),o]);
  if(o?.body?.includes('"magic"'))return {ok:true,json:async()=>({ok:true,endpoint:'https://example.invalid/wb/',viewToken:'vt'})};
  if(o?.body?.includes('render_timing'))return {ok:true,json:async()=>({})};
  if(mode==='fail')return {ok:false,json:async()=>({ok:false})};
  if(mode==='same')return {ok:true,json:async()=>({ok:true,rev:'1'})};
  return {ok:true,json:async()=>({ok:true,rev:String(env.revNext||1),board})};
 };
 const app=createApp(env);await flush();
 assert.ok(env.historyUrl.includes('magic=tok'));
 env.revNext=2;await app.poll();await flush();
 assert.ok(env.fetches.some(([u,o])=>o?.body?.includes('render_timing')));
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
  if(body.action==='render_timing')return {ok:true};
  env.fetches.push([String(url),o,body]);
  return {ok:true,json:async()=>fail?{ok:false,error:'login required'}:{ok:true,rev:'6',board}};
 };
 const app=createApp(env);await flush();
 assert.equal(env.els.status.textContent,'接続を再確認中');
 env.es.onopen();
 assert.equal(env.els.status.textContent,'接続中 · 初回取得中');
 await env.es.onmessage({data:JSON.stringify({rev:'5',board})});
 await app.poll();
 assert.equal(env.els.status.textContent,'接続中 · 最新の図を表示');
 assert.equal(app.getState().rev,'5');
 const [url,options,body]=env.fetches.at(-1);
 assert.equal(url,'https://example.invalid/exec');
 assert.equal(options.method,'POST');
 assert.deepEqual(body,{action:'read_view',token:'vt',after:'5'});
 env.es.onerror();
 await app.poll();
 assert.equal(env.els.status.textContent,'接続を再確認中');
 assert.equal(app.getState().rev,'5');
 fail=false;await app.poll();
 assert.equal(app.getState().rev,'6');
 assert.equal(env.els.status.textContent,'接続中 · 最新の図を表示');
 env.es.onopen();
 assert.equal(env.els.status.textContent,'接続中 · 最新の図を表示');
});
test('poll rejects non-http endpoint and timing fetch failure is swallowed',async()=>{
 const key='b'.repeat(40);
 const env=makeEnv({hash:'#measure='+key,storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 env.window.BOARD_ENDPOINT='ftp://example.invalid/exec';
 env.fetch=async()=>{throw Error('down');};
 const app=createApp(env);await flush();
 assert.equal(env.els.status.textContent,'接続を再確認中');
 app.reportTiming('1',0,1,2);await flush();
});

test('draw validation, image cache eviction, unknown object',async()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 const app=createApp(env);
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
 const app=createApp(env);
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
 const app=createApp(env);await flush();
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
 createApp(env2);await flush();
 assert.equal(env2.els['update-board'].hidden,true);

 const env3=makeEnv({endpoint:'',clientId:'',build});
 env3.fetch=async()=>({ok:false,text:async()=>''});
 createApp(env3);await flush();

 const env4=makeEnv({endpoint:'',clientId:'',build});
 env4.fetch=async()=>({ok:true,text:async()=>'<meta name="whiteboard-build" content="'+build+'">'});
 const app4=createApp(env4);await flush();
 await app4.checkVersion(); // too soon / already checked
});

test('logout and pptx save wiring',async()=>{
 let saveMode='ok';
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})},
  save:async()=>{if(saveMode==='fail')throw Error();}});
 const cap={};env.google=googleOk(env,cap);
 env.fetch=async()=>({ok:true,json:async()=>({ok:true,rev:'1',board})});
 createApp(env);await flush();
 await env.els['pptx-save'].listeners.click();
 assert.equal(env.els.status.textContent,'PowerPoint形式で保存しました');
 saveMode='fail';
 await env.els['pptx-save'].listeners.click();
 assert.equal(env.els.status.textContent,'PowerPoint形式で保存できませんでした');
 env.els.logout.listeners.click();
 assert.equal(cap.disabled,true);
 assert.equal(env.location.reloads,1);
 assert.equal(env.storage.get('wb-session'),undefined);

 const env2=makeEnv({endpoint:'',clientId:''});
 createApp(env2);
 await env2.els['pptx-save'].listeners.click();
 assert.equal(env2.els.status.textContent,'保存できる図がまだありません');
 // logout without google / storage throwing
 const env3=makeEnv({endpoint:'',clientId:'',removeThrow:true});
 env3.google=undefined;
 createApp(env3);
 env3.els.logout.listeners.click();
 assert.equal(env3.location.reloads,1);
});

test('timing key history failure and no-rest fragment',()=>{
 const key='c'.repeat(40);
 const env=makeEnv({hash:'#measure='+key,endpoint:'',clientId:'',historyThrow:true});
 createApp(env);
 const env2=makeEnv({hash:'#measure='+key,endpoint:'',clientId:''});
 createApp(env2);
 assert.ok(!env2.historyUrl.includes('#'));
});

test('auth storage failure is swallowed',async()=>{
 const cap={};const env=makeEnv({setThrow:true});
 env.google=googleOk(env,cap);
 env.fetch=async(url,o)=>o?.body?.includes('"auth"')
  ?{ok:true,json:async()=>({ok:true,endpoint:'https://example.invalid/wb/',viewToken:'vt'})}
  :{ok:true,json:async()=>({ok:true,rev:'1',board})};
 createApp(env);
 await cap.init.callback({credential:'x'});await flush();
 assert.equal(env.els.logout.hidden,false);
 const env2=makeEnv({hash:'#magic=t',setThrow:true});
 env2.fetch=async(url,o)=>o?.body?.includes('"magic"')
  ?{ok:true,json:async()=>({ok:true,viewToken:'vt'})}
  :{ok:true,json:async()=>({ok:true,rev:'1',board})};
 createApp(env2);await flush();
 assert.equal(env2.els.logout.hidden,false);
});

test("remaining branches: no timing key, empty poll, sse without board",async()=>{
 const env=makeEnv({storage:{"wb-session":JSON.stringify({endpoint:"https://example.invalid/wb/",viewToken:"vt"})}});
 env.fetch=async()=>({ok:true,json:async()=>({ok:true})});
 const app=createApp(env);await flush();
 assert.equal(env.els.status.textContent,"接続中 · 初回取得中");
 app.reportTiming("1",0,1,2);
 await env.es.onmessage({data:JSON.stringify({rev:"9"})});
 await env.es.onmessage({data:JSON.stringify({rev:"5",board})});
});

test('timing uses session view token on sse and no-ops without session',async()=>{
 const env=makeEnv({storage:{'wb-session':JSON.stringify({endpoint:'https://example.invalid/wb/',viewToken:'vt'})}});
 const bodies=[];
 env.fetch=async(url,o)=>{bodies.push(o?.body||'');return {ok:true,json:async()=>({ok:true,rev:'1',board})};}
 createApp(env);await flush();
 await env.es.onmessage({data:JSON.stringify({rev:'7',board})});await flush();
 assert.ok(bodies.some(b=>b.includes('render_timing')&&b.includes('"key":"vt"')));
 const env2=makeEnv({endpoint:'',clientId:''});
 const app2=createApp(env2);app2.reportTiming('1',0,1,2);
});

test('transparent text layer: selectable text over drawing, scaled on fit, replaced on redraw',async()=>{
 const env=makeEnv({endpoint:'',clientId:''});
 const app=createApp(env);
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
