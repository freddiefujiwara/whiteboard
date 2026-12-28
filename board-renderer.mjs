// The viewer draws every figure through the Board JSON common renderer
// (the pinned board-json npm package). Whiteboard only owns the stage around
// it: sizing, the selectable HTML text layer, the image cache and hiding
// the text that is being edited in place. Schema 2 animations play from
// the moment a new figure is painted; static figures never schedule frames.
import {validateBoard,prepareBoard,renderBoard,fitViewport,boardDimensions,evaluateAnimation} from 'board-json';

const MAX_CACHED_IMAGES=24;
// Keep the backing store inside the common renderer's limits on very large
// or high-density screens instead of failing to draw.
const MAX_CANVAS_PIXELS=32_000_000,MAX_CANVAS_SIDE=16384,MAX_PIXEL_RATIO=8;

export function backingPixelRatio(width,height,devicePixelRatio){
 const wanted=Number.isFinite(devicePixelRatio)&&devicePixelRatio>0?devicePixelRatio:1;
 const fit=Math.min(MAX_PIXEL_RATIO,Math.sqrt(MAX_CANVAS_PIXELS/(width*height)),MAX_CANVAS_SIDE/width,MAX_CANVAS_SIDE/height)*0.999;
 return Math.min(wanted,fit);
}

function createTextLayer(document,layer){
 let entries=[];
 return {
  replace(objects){
   entries=objects.filter(o=>o.type==='text'&&o.text).map(o=>{
    const el=document.createElement('div');el.className='wb-text';el.id='wb-text-'+o.id;el.textContent=o.text;el.tabIndex=0;el.setAttribute('role','button');el.setAttribute('aria-label','文字を編集：'+o.text);return {el,o};
   });
   layer.replaceChildren(...entries.map(({el})=>el));
  },
  layout({scale,left,top},elapsedMs){
   for(const {el,o} of entries){
    el.style.left=`${left+o.x*scale}px`;el.style.top=`${top+o.y*scale}px`;
    el.style.width=`${o.w*scale}px`;el.style.fontSize=`${o.h*scale}px`;
    if(o.animation){
     const a=evaluateAnimation(o.animation,elapsedMs);
     el.style.transformOrigin=`50% ${o.h*scale/2}px`;
     el.style.transform=`translate(${a.translateX*scale}px,${a.translateY*scale}px) rotate(${a.rotation}deg) scale(${a.scaleX},${a.scaleY})`;
     el.style.visibility=a.opacity===0?"hidden":"visible";
    }
   }
  },
 };
}

export function createBoardRenderer(env,root,layer){
 const {document,Image}=env;
 const canvas=document.getElementById('board');
 const textLayer=createTextLayer(document,layer);
 const empty={board:{schema:1,demo:true,objects:[]},dimensions:boardDimensions(),images:new Map()};
 let scene=empty,dimensions=scene.dimensions;
 let size={width:0,height:0},view={scale:0,left:0,top:0};
 let navigationLayout=()=>{};
 let editingId=null,resizeEditor=null;
 const imageElements=new Map();
 let duration=0,elapsedMs=0,startedAt=null,frame=null;
 const clock=env.window;
 function stopAnimation(){
  if(frame!==null){clock.cancelAnimationFrame(frame);frame=null;}
 }
 function animate(timestamp){
  frame=null;startedAt??=timestamp;elapsedMs=Math.min(duration,Math.max(0,timestamp-startedAt));
  render();
 }
 function schedule(){
  if(duration>elapsedMs&&frame===null&&size.width>0&&size.height>0&&clock.requestAnimationFrame)frame=clock.requestAnimationFrame(animate);
 }

 async function loadImage(src){
  if(!imageElements.has(src)){
   const image=new Image();
   image.src=src;
   await image.decode();
   if(imageElements.size>=MAX_CACHED_IMAGES)imageElements.delete(imageElements.keys().next().value);
   imageElements.set(src,image);
  }
  return imageElements.get(src);
 }

 function layoutTextLayer(){textLayer.layout(view,elapsedMs);resizeEditor?.();}
 // The textarea draws only the active text. Leave it out of the canvas so
 // the transparent editor cannot double-print the old glyphs underneath.
 function visibleScene(){
  if(editingId===null)return scene;
  return {...scene,board:{...scene.board,objects:scene.board.objects.filter(o=>o.id!==editingId)}};
 }
 function render(){
  // A hidden stage (login screen) has no size; draw on the next fit.
  if(size.width>0&&size.height>0){
   const pixelRatio=backingPixelRatio(size.width,size.height,env.window?.devicePixelRatio);
   view=renderBoard(canvas,visibleScene(),{...size,pixelRatio,elapsedMs});
  }
  layoutTextLayer();schedule();
 }
 function setTextEditing(id,resize=null){editingId=id;resizeEditor=resize;render();}
 function fit(){
  const width=root.clientWidth,height=root.clientHeight;
  size={width,height};
  canvas.style.width=`${width}px`;canvas.style.height=`${height}px`;
  view=width>0&&height>0?fitViewport(width,height,dimensions):{scale:0,left:0,top:0};
  render();
  navigationLayout({width,height,left:view.left,boardWidth:dimensions.width,boardHeight:dimensions.height});
 }
 function setNavigationLayout(callback){navigationLayout=callback;fit();}

 // Validate and decode before changing the displayed board. An invalid
 // board throws here; an undecodable image rejects `objects`.
 function prepare(input){
  const board=validateBoard(input);
  return {dimensions:boardDimensions(board),objects:prepareBoard(board,{loadImage})};
 }
 function paint(_input,nextDimensions,prepared){
  // Supported orientations have distinct widths and fixed heights.
  const changed=dimensions.width!==nextDimensions.width;
  stopAnimation();duration=0;elapsedMs=0;startedAt=null;
  dimensions=nextDimensions;scene=prepared;
  for(const {animation:a} of prepared.board.objects){
   if(a)duration=Math.max(duration,a.iterations==="infinite"?Infinity:a.durationMs*a.iterations);
  }
  editingId=null;resizeEditor=null;
  textLayer.replace(prepared.board.objects);
  if(changed)fit();else render();
 }

 return {fit,layoutTextLayer,prepare,paint,setTextEditing,setNavigationLayout,stopAnimation};
}
