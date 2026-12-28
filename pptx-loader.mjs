// The PowerPoint export library is most of the viewer bundle, so it is fetched
// only when the PPT button is pressed. The separate bundle (pptx-lib.js, built
// from pptx-lib.entry.mjs) defines window.WBPptxGenJS.
export const PPTX_LIB_FILE='pptx-lib.js';
export const PPTX_LIB_GLOBAL='WBPptxGenJS';
export function createPptxLoader({document,location,window}){
 let pending=null;
 const ready=()=>window[PPTX_LIB_GLOBAL];
 return function loadPptxLib(){
  const loaded=ready();
  if(loaded)return Promise.resolve(loaded);
  if(pending)return pending;
  pending=new Promise((resolve,reject)=>{
   const script=document.createElement('script');
   const settle=ok=>{
    script.removeEventListener('load',onLoad);
    script.removeEventListener('error',onFail);
    pending=null;
    if(ok&&ready())resolve(ready());else reject(Error('PPTライブラリを読み込めません'));
   };
   const onLoad=()=>settle(true),onFail=()=>settle(false);
   script.addEventListener('load',onLoad);
   script.addEventListener('error',onFail);
   const version=document.querySelector('meta[name="whiteboard-build"]')?.content;
   script.src=new URL(PPTX_LIB_FILE+(version?'?v='+version:''),location.href).href;
   document.head.appendChild(script);
  });
  return pending;
 };
}
