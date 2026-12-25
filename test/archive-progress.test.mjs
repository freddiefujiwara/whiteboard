import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installArchive} from '../viewer-archive.mjs';
import {historyId,snapshotRecord} from '../history-sync.mjs';
import {pruneEntries} from '../history.mjs';
const board=text=>({schema:1,demo:true,objects:[{type:'text',id:'t',x:1,y:2,w:3,h:4,text}]});
async function record(text,rev){
 const b=board(text);return {id:await historyId(b),rev:String(rev),board:b};
}
function fixture(initial){
 let entries=initial.map(e=>snapshotRecord(e,100));
 const historyStore={list:async()=>entries,remove:async h=>{entries=entries.filter(e=>e.hash!==h);},merge:async e=>{entries=pruneEntries([...entries.filter(x=>x.hash!==e.hash),e]);return true;}};
 const view={linked:true,historyMode:true,sharedArchiveIds:new Set(initial.map(e=>e.id))};
 const shown=[];
 const app={view,historyStore,historyEnabled:true,io:{document:{hidden:false},setTimeout:()=>1,clearTimeout:()=>{}},address:{route:{id:'individual'}},historySaved:async()=>{},enqueue:async fn=>fn(),refreshArrows:async()=>shown.push([...view.sharedArchiveIds])};
 installArchive(app);
 return {app,view,shown,historyStore};
}
const metadata=({id,rev,contentId})=>({id,rev,...(contentId?{contentId}:{})});
test('temporary list failure keeps previously verified choices',async()=>{
 const a=await record('A',2),b=await record('B',1),f=fixture([a,b]);
 f.app.historyRequest=async()=>{throw Error('timeout');};
 await f.app.syncArchive();
 assert.deepEqual([...f.view.sharedArchiveIds],[a.id,b.id]);
});
test('cold start shows verified snapshots progressively despite later read error',async()=>{
 const a=await record('A',3),b=await record('B',2),c=await record('C',1),f=fixture([]);
 f.app.historyRequest=async(action,p)=>{
  if(action==='history_list')return {ok:true,entries:[a,b,c].map(metadata)};
  if(p.id===c.id)throw Error('timeout');
  return {ok:true,entry:p.id===a.id?a:b};
 };
 await f.app.syncArchive();
 assert.deepEqual([...f.view.sharedArchiveIds],[a.id,b.id]);
 assert.ok(f.shown.some(s=>s.length===1&&s[0]===a.id));
 assert.equal((await f.historyStore.list()).length,2);
});
test('authoritative list removes deleted or changed thumbnail even if following get fails',async()=>{
 const a=await record('A',3),b=await record('B',2),c=await record('C',1),edited=await record('C changed',1),f=fixture([a,b,c]);
 f.app.historyRequest=async(action)=>{
  if(action==='history_list')return {ok:true,entries:[metadata(a),{id:c.id,rev:c.rev,contentId:edited.id}],deletedIds:[b.id]};
  throw Error('timeout');
 };
 await f.app.syncArchive();
 assert.deepEqual([...f.view.sharedArchiveIds],[a.id]);
 assert.ok(!(await f.historyStore.list()).some(e=>e.remoteId===b.id));
});
