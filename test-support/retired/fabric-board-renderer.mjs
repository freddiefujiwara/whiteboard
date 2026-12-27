// Retired Fabric renderer, kept only for the legacy viewer test harness.
// The production viewer draws through the Board JSON common renderer
// (../../board-renderer.mjs) since 02A.
import {boardDimensions} from '../../board-size.mjs';

const IMAGE_DATA_URI=/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const MAX_IMAGE_DATA_URI_LENGTH=120000;
const MAX_CACHED_IMAGES=24;

// Fabric and selectable HTML text share this board-to-stage transform.
function fitViewport(w,h,{width,height}){
 const scale=Math.min(w/width,h/height);
 return {scale,left:(w-width*scale)/2,top:(h-height*scale)/2};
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
  layout({scale,left,top}){
   for(const {el,o} of entries){
    el.style.left=`${left+o.x*scale}px`;el.style.top=`${top+o.y*scale}px`;
    el.style.width=`${o.w*scale}px`;el.style.fontSize=`${o.h*scale}px`;
   }
  },
 };
}

export function createBoardRenderer(env,root,layer){
 const {document,Image}=env;
 let dimensions=boardDimensions();
 const canvas=new env.StaticCanvas('board',{...dimensions,backgroundColor:'#ffffff',renderOnAddRemove:false});
 const textLayer=createTextLayer(document,layer);
 let view={scale:1,left:0,top:0};
 let navigationLayout=()=>{};
 let renderedObjects=new Map();
 let editingId=null,resizeEditor=null;
 const imageElements=new Map();

 function layoutTextLayer(){textLayer.layout(view);resizeEditor?.();}
 // The textarea draws only the active text. Hide its canvas twin so the
 // transparent editor cannot double-print the old glyphs underneath it.
 function setTextEditing(id,resize=null){
  const old=renderedObjects.get(editingId);
  if(old)old.obj.visible=true;
  editingId=id;resizeEditor=resize;
  const active=renderedObjects.get(id);
  if(active)active.obj.visible=false;
  render();
 }
 function render(){canvas.renderAll();layoutTextLayer();}
 function fit(){
  const width=root.clientWidth,height=root.clientHeight;
  view=fitViewport(width,height,dimensions);
  canvas.setDimensions({width,height});
  canvas.setViewportTransform([view.scale,0,0,view.scale,view.left,view.top]);
  render();
  navigationLayout({width,height,left:view.left,boardWidth:dimensions.width,boardHeight:dimensions.height});
 }
 function setNavigationLayout(callback){navigationLayout=callback;fit();}

 async function element(o){
  const common={left:o.x,top:o.y,originX:'left',originY:'top',objectCaching:false,selectable:false,evented:false,fill:o.color};
  switch(o.type){
   case 'rect':return new env.Rect({...common,width:o.w,height:o.h,rx:14,ry:14});
   case 'text':return new env.Textbox(o.text,{...common,width:o.w,fontSize:o.h,fontFamily:'Arial, sans-serif',fontWeight:'600'});
   case 'line':return new env.Line([o.x,o.y,o.x+o.w,o.y+o.h],{stroke:o.color,strokeWidth:4,selectable:false,evented:false});
   case 'image':{
    const src=o.src;
    if(typeof src!=='string'||!IMAGE_DATA_URI.test(src)||src.length>MAX_IMAGE_DATA_URI_LENGTH)throw Error('invalid image');
    if(!imageElements.has(src)){
     const image=new Image();
     image.src=src;
     await image.decode();
     if(imageElements.size>=MAX_CACHED_IMAGES)imageElements.delete(imageElements.keys().next().value);
     imageElements.set(src,image);
    }
    const image=imageElements.get(src);
    return new env.FabricImage(image,{...common,scaleX:o.w/image.naturalWidth,scaleY:o.h/image.naturalHeight});
   }
   default:throw Error('unknown object');
  }
 }

 // Finish validating and decoding before changing the displayed board.
 function prepare(scene){
  if(scene?.schema!==1||scene.demo!==true||!Array.isArray(scene.objects)||scene.objects.length>50)throw Error('invalid scene');
  return {
   dimensions:boardDimensions(scene),
   objects:Promise.all(scene.objects.map(async o=>{
    const sig=JSON.stringify(o),saved=renderedObjects.get(o.id);
    return [o.id,saved?.sig===sig?saved:{sig,obj:await element(o)}];
   })),
  };
 }
 function paint(scene,nextDimensions,objects){
  // Supported orientations have distinct widths and fixed heights.
  const changed=dimensions.width!==nextDimensions.width;
  dimensions=nextDimensions;
  const old=renderedObjects.get(editingId);
  if(old)old.obj.visible=true;
  editingId=null;resizeEditor=null;
  canvas.remove(...canvas.getObjects());canvas.add(...objects.map(([,o])=>o.obj));
  renderedObjects=new Map(objects);
  textLayer.replace(scene.objects);
  if(changed)fit();else render();
 }

 return {fit,element,layoutTextLayer,prepare,paint,setTextEditing,setNavigationLayout};
}
