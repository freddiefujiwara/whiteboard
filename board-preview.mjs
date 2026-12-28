import {boardDimensions} from './board-size.mjs';
import {prepareBoard,renderBoard} from 'board-json';
export function renderPreview(doc,holder,board){
 if(board.schema===2){
  const canvas=doc.createElement('canvas'),{width,height}=boardDimensions(board);
  canvas.width=width;canvas.height=height;canvas.setAttribute('role','img');canvas.setAttribute('aria-label','ホワイトボードプレビュー');
  canvas.style.aspectRatio=width+'/'+height;
  holder.replaceChildren(canvas);
  // Render only the new canvas: an older asynchronous decode cannot replace
  // a more recent preview. Thumbnails and PPT deliberately show time zero.
  return prepareBoard(board).then(scene=>renderBoard(canvas,scene,{width,height,pixelRatio:1,elapsedMs:0})).catch(()=>{
   canvas.setAttribute('aria-label','プレビュー不可');
  });
 }
 const ns='http://www.w3.org/2000/svg',el=(tag,attrs)=>{const e=doc.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));return e;};
 const {width,height}=boardDimensions(board);
 const svg=el('svg',{viewBox:'0 0 '+width+' '+height,width,height,role:'img','aria-label':'ホワイトボードプレビュー'});
 for(const o of board.objects){
  let v;
  if(o.type==='rect')v=el('rect',{x:o.x,y:o.y,width:o.w,height:o.h,rx:14,fill:o.color});
  else if(o.type==='line')v=el('line',{x1:o.x,y1:o.y,x2:o.x+o.w,y2:o.y+o.h,stroke:o.color,'stroke-width':4});
  else if(o.type==='image')v=el('image',{x:o.x,y:o.y,width:o.w,height:o.h,href:o.src});
  else {
   v=el('foreignObject',{x:o.x,y:o.y,width:o.w,height:Math.max(o.h*8,height-o.y)});
   const text=doc.createElement('div');text.style.fontSize=o.h+'px';text.style.fontWeight='600';text.style.fontFamily='Arial,sans-serif';text.style.color=o.color;text.style.whiteSpace='pre-wrap';text.style.overflowWrap='break-word';text.textContent=o.text;v.append(text);
  }
  svg.append(v);
 }
 holder.replaceChildren(svg);
}
