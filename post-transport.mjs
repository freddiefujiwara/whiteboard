import {boardDimensions} from './board-size.mjs';
export function validatePost(raw){
 if(typeof raw!=='string'||raw.length>200000)throw Error('JSONが大きすぎます');
 const s=JSON.parse(raw);
 if(!s||s.demo!==true||s.schema!==1||!Array.isArray(s.objects)||s.objects.length>50)throw Error('Board JSON v1 を指定してください');
 boardDimensions(s);
 const seen=new Set();
 const objects=s.objects.map(o=>{
  if(!o||typeof o.id!=='string'||!/^[\w-]{1,40}$/.test(o.id)||seen.has(o.id)||!['rect','text','line','image'].includes(o.type))throw Error('不正なオブジェクト');
  seen.add(o.id);
  const {id,type,x,y,w,h,color='#214267',text='',src}=o;
  if([x,y,w,h].some(n=>typeof n!=='number'||!Number.isFinite(n)||n<0||n>1800)||w<=0||h<=0||!/^#[0-9a-f]{6}$/i.test(color)||typeof text!=='string'||text.length>200)throw Error('不正な位置・サイズ・色・テキスト');
  if(type==='image'&&(typeof src!=='string'||src.length>120000||!/^data:image\/(png|jpeg|webp);base64,[0-9A-Za-z+/]+=*$/.test(src)))throw Error('不正な画像');
  return {id,type,x,y,w,h,color,text,...(type==='image'?{src}:{})};
 });
 return {schema:1,demo:true,...(s.orientation===undefined?{}:{orientation:s.orientation}),objects};
}
export class RejectedPost extends Error{}
export async function request(fetch,AbortSignal,url,body,timeout=30000){
 const res=await fetch(url,{method:'POST',credentials:'omit',cache:'no-store',headers:{'Content-Type':'text/plain;charset=UTF-8'},signal:AbortSignal.timeout(timeout),body:JSON.stringify(body)});
 if(res.status>=400&&res.status<500)throw new RejectedPost('投稿先がリクエストを拒否しました');
 if(!res.ok)throw Error('通信に失敗しました');
 const data=await res.json();
 if(data?.ok===false){
  if(data.error==='busy')throw Error('一時的に混雑しています');
  throw new RejectedPost('投稿先に拒否されました');
 }
 if(data?.ok!==true)throw Error('応答を確認できません');
 return data;
}
export async function publish({fetch,AbortSignal,gateway,session,board,postId,submittedAt,onFallback=()=>{}}){
 const common={token:session.viewToken,postId,submittedAt,board};
 try{
  const r=await request(fetch,AbortSignal,session.endpoint,{action:'publish_view',...common});
  return {...r,route:'realtime'};
 }catch(e){if(e instanceof RejectedPost)throw e;}
 onFallback();
 const r=await request(fetch,AbortSignal,gateway,{action:'publish_fallback',...common});
 return {...r,route:'gas'};
}
export async function insertHistory({fetch,AbortSignal,gateway,session,board,onFallback=()=>{}}){
 try{
  const r=await request(fetch,AbortSignal,session.endpoint,{action:'insert_history',token:session.viewToken,board});
  return {...r,route:'realtime'};
 }catch(e){if(e instanceof RejectedPost)throw e;}
 onFallback();
 const r=await request(fetch,AbortSignal,gateway,{action:'insert_history',token:session.viewToken,board});
 return {...r,route:'gas'};
}
export async function reconcileFallback({historyRequest,fetch,AbortSignal,session,onPending,onSettled}){
 const {ok,pending}=await historyRequest('fallback_get',{});
 if(!ok||!pending)return;
 const {postId,submittedAt,board}=pending;
 try{
  const r=await request(fetch,AbortSignal,session.endpoint,{action:'publish_view',token:session.viewToken,postId,submittedAt,board},7000);
  await onSettled(r);
  await historyRequest('fallback_ack',{postId});
 }catch(e){if(!(e instanceof RejectedPost))await onPending(pending);}
}
