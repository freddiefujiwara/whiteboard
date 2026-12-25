import {boardDimensions} from './board-size.mjs';
import {canonicalBoard,canonicalObject} from './board.mjs';
import {jsonPost} from './transport.mjs';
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
  return canonicalObject(o);
 });
 return canonicalBoard(s,objects);
}
export class RejectedPost extends Error{}
export class RestorationBusy extends Error{}
export async function request(fetch,AbortSignal,url,body,timeout=30000){
 const res=await jsonPost(fetch,url,body,{signal:AbortSignal.timeout(timeout)});
 if(res.status===409){
  let data;try{data=await res.json();}catch{}
  if(data?.error==='history restoration in progress')throw new RestorationBusy('履歴の復元中です。少し待って再試行してください');
 }
 if(res.status>=400&&res.status<500)throw new RejectedPost('投稿先がリクエストを拒否しました');
 if(!res.ok)throw Error('通信に失敗しました');
 const data=await res.json();
 if(data?.ok===false){
  if(data.error==='history conflict')throw new RejectedPost('別の画面で先に保存されています。入力内容を控えてから開き直してください');
  if(data.error==='busy')throw Error('一時的に混雑しています');
  throw new RejectedPost('投稿先に拒否されました');
 }
 if(data?.ok!==true)throw Error('応答を確認できません');
 return data;
}
// Realtime first; a definitive rejection never falls back, anything else
// retries once through GAS and reports which route accepted the board.
async function withGasFallback(primary,fallback,onFallback){
 try{
  const r=await primary();
  return {...r,route:'realtime'};
 }catch(e){if(e instanceof RejectedPost||e instanceof RestorationBusy)throw e;}
 onFallback();
 const r=await fallback();
 return {...r,route:'gas'};
}
export async function publish({fetch,AbortSignal,gateway,session,board,postId,submittedAt,onFallback=()=>{}}){
 const common={token:session.viewToken,postId,submittedAt,board};
 return withGasFallback(
  ()=>request(fetch,AbortSignal,session.endpoint,{action:'publish_view',...common}),
  ()=>request(fetch,AbortSignal,gateway,{action:'publish_fallback',...common}),
  onFallback);
}
export async function insertHistory({fetch,AbortSignal,gateway,session,board,onFallback=()=>{}}){
 const body={action:'insert_history',token:session.viewToken,board};
 return withGasFallback(
  ()=>request(fetch,AbortSignal,session.endpoint,body),
  ()=>request(fetch,AbortSignal,gateway,body),
  onFallback);
}
// Read from realtime first so an accepted but unsynced edit remains editable.
export async function readHistory({fetch,AbortSignal,gateway,session,body,realtimeOnly=false}){
 const prepare=['history_prepare_edit','history_restore_info','history_restore_live'].includes(body.action);
 try{
  const response=await jsonPost(fetch,session.endpoint,body,{signal:AbortSignal.timeout(prepare?30000:7000)});
  if(response.ok)return response.json();
  if(response.status===undefined)return {ok:false};
 }catch{}
 if(realtimeOnly||prepare)throw Error('history unavailable');
 const response=await jsonPost(fetch,gateway,body,{signal:AbortSignal.timeout(15000)});
 if(!response.ok)throw Error('history unavailable');
 return response.json();
}
export async function updateHistory({fetch,AbortSignal,gateway,session,id,expectedContentId,board,onFallback=()=>{}}){
 const body={action:'history_update',token:session.viewToken,id,expectedContentId,board};
 return withGasFallback(
  ()=>request(fetch,AbortSignal,session.endpoint,body),
  ()=>request(fetch,AbortSignal,gateway,body),
  onFallback);
}
export async function reconcileFallback({historyRequest,fetch,AbortSignal,session,onPending,onSettled}){
 const {ok,pending}=await historyRequest('fallback_get',{});
 if(!ok||!pending)return;
 const {postId,submittedAt,board}=pending;
 try{
  const r=await request(fetch,AbortSignal,session.endpoint,{action:'publish_view',token:session.viewToken,postId,submittedAt,board},7000);
  await onSettled(r);
  await historyRequest('fallback_ack',{postId});
 }catch(e){if(!(e instanceof RejectedPost||e instanceof RestorationBusy))await onPending(pending);}
}
