import {renderPreview} from './board-preview.mjs';
import {request,validatePost} from './post-transport.mjs';

// One authenticated show_history per explicit choice. Local navigation and
// opening/closing this popover never send a display command.
export function installSharedPicker(app){
 const {env,io,ui,view}=app,{sharedPicker:trigger,sharedPanel:panel,sharedList:list,sharedClose:cancel}=ui;
 let rendered='',buttons=[];
 const choices=()=>view.sharedChoices;
 const online=()=>view.linked&&view.realtime?.endpoint&&view.rev&&!view.fallbackPreview
  &&!view.errors&&(env.navigator??io.window.navigator)?.onLine!==false&&!view.sharing&&!view.deleting;
 const label=(choice,index)=>'図 '+(index+1)+(index===0?'・最新':'')+(choice.id===view.currentId?'・表示中':'');
 const accessible=(choice,index)=>{const objects=Array.isArray(choice.board.objects)?choice.board.objects:[];const text=objects.find(o=>o?.type==='text'&&typeof o.text==='string'&&o.text.trim())?.text;return label(choice,index)+(text?'：'+text.slice(0,60):'');};
 function close(focus=true){
  if(panel.hidden)return;
  panel.hidden=true;trigger.setAttribute('aria-expanded','false');rendered='';buttons=[];list.replaceChildren();
  if(focus&&!trigger.disabled)trigger.focus();
 }
 function mark(){
  buttons.forEach((button,index)=>{
   const choice=choices()[index],current=choice.id===view.currentId;
   button.setAttribute('aria-current',String(current));button.setAttribute('aria-label',accessible(choice,index));
   const badge=button.lastChild;badge.textContent=[index===0?'最新':'',current?'表示中':''].filter(Boolean).join('・');badge.hidden=!badge.textContent;
  });
 }
 function render(){
  const signature=choices().map(c=>c.id+':'+c.contentId).join('|');
  if(signature!==rendered){
   const focus=io.document.activeElement?.dataset?.id,scroll=list.scrollTop;
   buttons=choices().map(choice=>{
    const b=io.document.createElement('button');b.type='button';b.className='shared-choice';b.dataset.id=choice.id;
    const preview=io.document.createElement('span');preview.className='shared-preview';preview.setAttribute('aria-hidden','true');
    try{renderPreview(io.document,preview,validatePost(JSON.stringify(choice.board)));}catch{preview.textContent='プレビュー不可';b.disabled=true;}
    const badge=io.document.createElement('span');badge.className='shared-badge';badge.setAttribute('aria-hidden','true');badge.hidden=true;
    b.append(preview,badge);b.addEventListener('click',()=>app.navigateSharedHistory(choice.id));return b;
   });
   list.replaceChildren(...buttons);rendered=signature;list.scrollTop=scroll;
   if(focus)buttons.find(b=>b.dataset.id===focus)?.focus({preventScroll:true});
  }
  mark();
 }
 app.refreshSharedPicker=()=>{
  trigger.disabled=!online()||!choices().length;
  if(panel.hidden)return;
  if(trigger.disabled)close(false);else render();
 };
 app.navigateSharedHistory=async id=>{
  if(!online())return;
  const choice=choices().find(c=>c.id===id);if(!choice)return;
  try{validatePost(JSON.stringify(choice.board));}catch{app.setStatus('共有図を確認できません');return;}
  const session=view.realtime;
  close();view.sharing=true;app.refreshSharedPicker();
  try{
   if(app.sharedShow){await app.sharedShow(id);return;}
   const result=await request(io.fetch,io.AbortSignal,session.endpoint,{action:'show_history',token:session.viewToken,id},7000);
   if(result.id!==id||!Number.isSafeInteger(result.cursor))throw Error();
   if(view.linked&&view.realtime===session)await app.applyDisplay({id,cursor:result.cursor});
  }catch{if(view.linked&&view.realtime===session)app.setStatus('共有表示の切替を確認できません');}
  finally{view.sharing=false;app.refreshSharedPicker();}
 };
 trigger.addEventListener('click',()=>{
  if(!panel.hidden){close();return;}
  if(!online()||!choices().length)return;
  panel.hidden=false;trigger.setAttribute('aria-expanded','true');render();
  // Start at the newest end. Focus the displayed page only if it is one
  // of the first five; otherwise the down-list marker remains discoverable.
  list.scrollTop=0;
  (buttons.slice(0,5).find(b=>!b.disabled&&b.dataset.id===view.currentId)??buttons.find(b=>!b.disabled)??cancel).focus({preventScroll:true});
 });
 cancel.addEventListener('click',()=>close());
 io.document.addEventListener('pointerdown',event=>{if(!panel.hidden&&!panel.contains(event.target)&&!trigger.contains(event.target))close(false);});
 io.document.addEventListener('keydown',event=>{
  if(panel.hidden)return;
  if(event.key==='Escape'){event.preventDefault();close();return;}
  const enabled=buttons.filter(b=>!b.disabled),index=enabled.indexOf(io.document.activeElement);
  if(index<0)return;
  const next={ArrowDown:Math.min(index+1,enabled.length-1),ArrowUp:Math.max(index-1,0),Home:0,End:enabled.length-1}[event.key];
  if(next!==undefined){event.preventDefault();enabled[next].focus();}
 });
 io.window.addEventListener('offline',app.refreshSharedPicker);
 io.window.addEventListener('online',app.refreshSharedPicker);
 app.refreshSharedPicker();
}
