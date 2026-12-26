import {boardRoute,individualBoardUrl} from './history-sync.mjs';

export function showHistoryArrows(prev,next,entries,index){
 prev.disabled=index<0||index>=entries.length-1;
 next.disabled=index<=0;
 next.textContent='▶';
 next.setAttribute('aria-label','この端末だけ次の版');
}

// Check whether the real painted rectangle has a touch-size left/right gutter.
// Use the height before a fallback footer is reserved, so resizing cannot
// oscillate between footer and gutter layouts.
export function hasLocalGutters(width,fullHeight,boardWidth,boardHeight){
 const scale=Math.min(width/boardWidth,fullHeight/boardHeight);
 return (width-boardWidth*scale)/2>=44;
}

export function createViewerAddress(location,history){
 const route=boardRoute(location);
 const page=(suffix='')=>new URL(route.base+suffix,location.href);
 const individual=id=>{
  const url=new URL(individualBoardUrl(location,id));
  url.search=location.search;
  url.searchParams.delete('id');
  return url;
 };
 function restoreRedirect(){
  // Pages serves the app at its base after a 404. Keep the fragment here,
  // since sign-in can still need it before a board is displayed.
  if(route.id&&new URLSearchParams(location.search).has('id')){
   const url=individual(route.id);url.hash=location.hash;
   try{history.replaceState(history.state,'',url.pathname+url.search+url.hash);}catch{}
  }
 }
 const sharePath=id=>{
  // A confirmed empty journal has no history ID. Return to the viewer root.
  const url=id===null?page():individual(id);
  url.search=location.search;
  url.searchParams.delete('id');url.searchParams.delete('v');
  return url.pathname+url.search;
 };
 function showBoard(id,push){
  // The shareable address drops the magic-link fragment and the update marker.
  try{if(push)history.pushState(history.state,'',sharePath(id));else history.replaceState(history.state,'',sharePath(id));}catch{}
 }
 return {route,page,restoreRedirect,showBoard};
}
