import {productionJournal} from './transport-mode.mjs';
import {historyId} from './history-sync.mjs';

import {pendingLabel} from './journal-labels.mjs';
export function createJournalPost(env,session,verified,onPending,{legacyDrafts=false}={}){
 const life=new AbortController();
 const active=()=>!life.signal.aborted;
 const scoped={...env,fetch:(url,o)=>{
  life.signal.throwIfAborted();
  return env.fetch(url,{...o,signal:AbortSignal.any([o.signal,life.signal])});
 }};
 const client=productionJournal(scoped,session,verified,d=>{if(active())onPending(d);});
 const canWrite=!legacyDrafts&&typeof (env.navigator??env.window.navigator)?.locks?.request==='function';
 async function read(){
  life.signal.throwIfAborted();return client.read(life.signal);
 }
 async function history(id){
  const state=await read(),meta=state.head.records.find(r=>r.id===id);
  if(!meta)throw Error('図を取得できません');
  const entry=await client.history(id,life.signal);
  if(entry.id!==meta.id||entry.contentId!==meta.contentId||entry.version!==meta.version||await historyId(entry.board,env.crypto)!==entry.contentId)throw Error('履歴が更新されました');
  life.signal.throwIfAborted();return entry;
 }
 async function settle(result){
  if(!result)return {pending:null,label:''};
  if(result.status!=='committed')return {pending:result,label:pendingLabel(result.status)+(result.reason?'：'+result.reason:'')};
  // A lost response is never rebuilt; acknowledge only a verified receipt/head.
  const state=await read();
  if(state.head.seq<result.receipt.seq||state.head.seq===result.receipt.seq&&state.head.digest!==result.committedDigest)throw Error('配信済・確認中');
  await client.acknowledge(result.op.opId);
  return {pending:null,label:'統一履歴に保存しました',id:result.receipt.id,type:result.op.type};
 }
 async function submit(type,{id,board,version,confirmEviction}={}){
  if(!canWrite)throw Error('旧方式下書き保留または端末の排他制御非対応：閲覧のみ');
  life.signal.throwIfAborted();
  const state=await read();
  if(state.pending)throw Error('既存の下書きを先に確認してください');
  const payload={id,board,expectedVersion:version};
  if(type==='publish'){
   payload.evictId=state.head.records.length===20?state.head.records[0].id:null;
   if(payload.evictId&&!confirmEviction?.())return {canceled:true};
  }
  const op=client.prepare(type,payload);
  const result=await client.submit(op);
  return settle(result);
 }
 async function retry(){
  if(!canWrite)throw Error('旧方式下書き保留または端末の排他制御非対応：閲覧のみ');
  life.signal.throwIfAborted();
  const current=client.status().pending;
  if(current?.status==='conflict')throw Error('競合・下書き保留');
  return settle(await client.retry());
 }
 return {read,history,submit,retry,status:()=>client.status(),canWrite,close:()=>life.abort(),active};
}
