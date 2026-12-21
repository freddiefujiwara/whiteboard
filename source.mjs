import {StaticCanvas,Rect,Textbox,Line,FabricImage} from 'fabric';
const root=document.getElementById('stage'), status=document.getElementById('status'), WIDTH=1200,HEIGHT=675;
const canvas=new StaticCanvas('board',{width:WIDTH,height:HEIGHT,backgroundColor:'#ffffff',renderOnAddRemove:false});
let rev='', linked=false, last=0, running=false, timer, errors=0;
let old=new Map();
const imageElements=new Map();
function fit(){
 const ratio=Math.max(.05,Math.min((root.clientWidth-12)/WIDTH,(root.clientHeight-12)/HEIGHT));
 canvas.setDimensions({width:Math.round(WIDTH*ratio),height:Math.round(HEIGHT*ratio)});
 canvas.setViewportTransform([ratio,0,0,ratio,0,0]);canvas.renderAll();
}
async function element(o){
 const common={left:o.x,top:o.y,originX:'left',originY:'top',objectCaching:false,selectable:false,evented:false,fill:o.color};
 switch(o.type){
  case 'rect':return new Rect({...common,width:o.w,height:o.h,rx:14,ry:14});
  case 'text':return new Textbox(o.text,{...common,width:o.w,fontSize:o.h,fontFamily:'Arial, sans-serif',fontWeight:'600'});
  case 'line':return new Line([o.x,o.y,o.x+o.w,o.y+o.h],{stroke:o.color,strokeWidth:4,selectable:false,evented:false});
  case 'image': {
    if(typeof o.src!=='string'||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(o.src)||o.src.length>120000)throw Error('invalid image');
    if(!imageElements.has(o.src)){const im=new Image();im.src=o.src;await im.decode();if(imageElements.size>=24)imageElements.delete(imageElements.keys().next().value);imageElements.set(o.src,im);}
    const im=imageElements.get(o.src);return new FabricImage(im,{...common,scaleX:o.w/im.naturalWidth,scaleY:o.h/im.naturalHeight});
  }
  default:throw Error('unknown object');
 }
}
async function draw(scene){
 if(scene?.schema!==1||scene.demo!==true||!Array.isArray(scene.objects)||scene.objects.length>50)throw Error('invalid scene');
 const list=await Promise.all(scene.objects.map(async o=>{
  const sig=JSON.stringify(o),saved=old.get(o.id);return [o.id,saved?.sig===sig?saved:{sig,obj:await element(o)}];
 }));
 canvas.remove(...canvas.getObjects());canvas.add(...list.map(([,o])=>o.obj));old=new Map(list);canvas.renderAll();
}
function delay(){return errors?Math.min(8000,1000*2**(errors-1)):Date.now()-last<60e3?700:1800;}
async function poll(){
 if(running||document.hidden||!linked)return;running=true;clearTimeout(timer);const start=performance.now();
 try{
  const u=new URL(window.BOARD_ENDPOINT,location.href);if(!['https:','http:'].includes(u.protocol))throw Error();
  if(rev)u.searchParams.set('after',rev);u.searchParams.set('_',String(Date.now()));
  const res=await fetch(u,{cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(7000)}),j=await res.json();
  if(!res.ok||!j.ok)throw Error();
  if(j.board&&j.rev!==rev){await draw(j.board);rev=j.rev;last=Date.now();document.body.dataset.revision=rev;document.body.dataset.receivedMs=String(Math.round(performance.now()-start));}
  errors=0;status.textContent='接続中 · '+(rev?'最新の図を表示':'初回取得中');
 }catch{errors++;status.textContent='接続を再確認中';}
 finally{running=false;if(!document.hidden)timer=setTimeout(poll,Math.max(100,delay()-(performance.now()-start)));}
}
new ResizeObserver(fit).observe(root);fit();
document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(!document.hidden){last=Date.now();poll();}});
if(window.BOARD_ENDPOINT){linked=true;last=Date.now();poll();}else status.textContent='公開先が未設定です';
