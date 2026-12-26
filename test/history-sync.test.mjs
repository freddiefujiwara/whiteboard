import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {historyId,historyBoardJson,syncHistoryRound,findLocalHistory,snapshotRecord,checkedSnapshot,boardRoute,individualBoardUrl,isHistoryId} from '../test-support/retired/history-sync.mjs';
import {makeEntry,pruneEntries} from '../test-support/retired/history.mjs';
const board=(label,orientation)=>({schema:1,demo:true,...(orientation?{orientation}:{}),objects:[{type:'text',id:'t',x:1,y:2,w:3,h:4,text:label}]});
const entry=(label,rev)=>makeEntry(board(label),rev,100);
function local(items){let entries=items;return {list:async()=>entries,remove:async hash=>{entries=entries.filter(e=>e.hash!==hash);},merge:async e=>{entries=pruneEntries([...entries.filter(x=>x.hash!==e.hash),e]);}};}
function service(){const records=new Map(),calls=[];let fail='';const request=async(action,p)=>{calls.push({action,p});if(action===fail)return {ok:false};if(action==='history_list')return {ok:true,entries:[...records.values()].map(({id,rev})=>({id,rev}))};if(action==='history_put'){const id=await historyId(p.board),existing=records.get(id);const rev=existing&&Number(existing.rev)<Number(p.rev)?existing.rev:p.rev;records.set(id,{id,rev,board:p.board});return {ok:true,entry:{id,rev}};}const e=records.get(p.id);return e?{ok:true,entry:{...e}}:{ok:false};};return {request,records,calls,fail:x=>{fail=x;}};}
test('ID is stable SHA-256 matching validated shape and respects orientation & embedded image',async()=>{
 const a=board('a','portrait');const json=historyBoardJson(a),o=JSON.parse(json);assert.equal(o.objects[0].color,'#214267');assert.equal(await historyId(a),createHash('sha256').update(json).digest('hex'));assert.equal(await historyId(a,globalThis.crypto),createHash('sha256').update(json).digest('hex'));assert.notEqual(await historyId(a),await historyId(board('a','landscape')));const im={schema:1,demo:true,objects:[{id:'i',type:'image',x:0,y:0,w:3,h:4,src:'data:image/png;base64,AAAA'}]};assert.equal(JSON.parse(historyBoardJson(im)).objects[0].src,im.objects[0].src);assert.equal(JSON.parse(historyBoardJson(im)).objects[0].text,'');
});
test('two devices merge old and new history, no repeated uploads, local order converges',async()=>{
 const s=service(),a=local([entry('A',2),entry('B',3)]),b=local([entry('C',4),entry('A',1),entry('A',1)]);
 await syncHistoryRound(a,s.request);await syncHistoryRound(b,s.request);await syncHistoryRound(a,s.request);
 assert.deepEqual((await a.list()).map(e=>e.title),['C','B','A']);assert.deepEqual((await b.list()).map(e=>e.title),['C','B','A']);assert.equal((await a.list()).at(-1).rev,'1');
 const count=s.calls.filter(c=>c.action==='history_put'||c.action==='history_get').length;await syncHistoryRound(a,s.request);assert.equal(s.calls.filter(c=>c.action==='history_put'||c.action==='history_get').length,count);
 assert.equal((await findLocalHistory(a,await historyId(board('B')))).title,'B');assert.equal(await findLocalHistory(a,'0'.repeat(64)),null);
 const tie=local([entry('D',7),entry('E',7)]);await syncHistoryRound(tie,s.request);assert.equal((await tie.list()).filter(e=>e.rev==='7').length,2);
});
test('failed network/invalid reply does not remove local history',async()=>{
 const a=local([entry('A',1)]),s=service();s.fail('history_list');await assert.rejects(syncHistoryRound(a,s.request),/history unavailable/);assert.equal((await a.list()).length,1);
 s.fail('history_put');await assert.rejects(syncHistoryRound(a,s.request),/history write failed/);
 await assert.rejects(syncHistoryRound(a,async(action)=>action==='history_list'?{ok:true,entries:[]}:{ok:true,entry:{id:'bad'}}),/history write failed/);
 await assert.rejects(syncHistoryRound(local([]),async()=>({ok:true,entries:[{id:'bad',rev:'2'}]})),/invalid history ID/);
 const id=await historyId(board('A'));for(const response of [{ok:false},{ok:true,entry:{id:'bad'}},{ok:true,entry:{id,rev:'1',board:board('tampered')}}])await assert.rejects(syncHistoryRound(local([]),async(action)=>action==='history_list'?{ok:true,entries:[{id,rev:'1'}]}:response),/history read failed/);
 await assert.rejects(syncHistoryRound(a,async()=>({ok:true})),/history unavailable/);
});
test('individual URLs are credential-free and handle production/staging and GitHub Pages query redirect',()=>{
 const id='a'.repeat(64),base='https://example.invalid';const loc=(pathname,search='')=>({pathname,search,href:base+pathname+search+'#magic=secret'});
 assert.equal(boardRoute(loc('/whiteboard/')).id,null);assert.equal(boardRoute(loc('/whiteboard/'+id)).id,id);assert.equal(boardRoute(loc('/whiteboard/','?id='+id)).id,id);assert.equal(boardRoute(loc('/whiteboard/staging/'+id)).id,id);assert.equal(individualBoardUrl(loc('/whiteboard/staging/','?v=1'),id),base+'/whiteboard/staging/'+id);assert.equal(individualBoardUrl(loc('/whiteboard/'),id),base+'/whiteboard/'+id);assert.equal(isHistoryId(1),false);assert.throws(()=>individualBoardUrl(loc('/whiteboard/'),'bad'),/invalid history ID/);
});

test('remote tombstone removes only matching local figures and blocks stale upload',async()=>{
 const a=local([entry('A',1),entry('B',2)]);
 const aid=await historyId(board('A')),bid=await historyId(board('B'));
 const deleted=[];
 const request=async(action,p)=>{
  if(action==='history_list'){assert.ok(p.knownIds.includes(bid));return {ok:true,entries:[{id:bid,rev:'2'}],deletedIds:[aid]};}
  throw Error('Unexpected '+action);
 };
 await syncHistoryRound(a,request,id=>deleted.push(id));
 assert.deepEqual((await a.list()).map(e=>e.title),['B']);assert.deepEqual(deleted,[aid]);
 const b=local([entry('A',1)]);await syncHistoryRound(b,async action=>action==='history_list'?{ok:true,entries:[],deletedIds:[]}:{ok:true,entry:{id:aid},deleted:true});
 assert.equal((await b.list()).length,0);
 for(const deletedIds of ['invalid',['bad'],[bid]])await assert.rejects(syncHistoryRound(local([entry('A',1)]),async()=>({ok:true,entries:[],deletedIds})),/invalid deleted history/);
});
test('inserted flag propagates both ways',async()=>{
 const a=local([{...entry('I',5),inserted:true}]);
 const seen=[];
 await syncHistoryRound(a,async(action,p)=>{seen.push([action,p]);if(action==='history_list')return {ok:true,entries:seen.filter(x=>x[0]==='history_put').map(()=>({id:seen.id,rev:'5',inserted:true}))};seen.id=await historyId(p.board);return {ok:true,entry:{id:seen.id,rev:'5',inserted:true}};});
 assert.equal(seen.find(x=>x[0]==='history_put')[1].inserted,true);
 const remoteId=await historyId(board('R'));
 const b=local([]);
 await syncHistoryRound(b,async(action)=>action==='history_list'?{ok:true,entries:[{id:remoteId,rev:'9',inserted:true}]}:{ok:true,entry:{id:remoteId,rev:'9',inserted:true,board:board('R')}});
 assert.equal((await b.list())[0].inserted,true);
});


test('an edited reference replaces an original in cache and does not merge equal content at a second URL',async()=>{
 const first=entry('original',10),same=entry('same content',8),id=await historyId(first.board),contentId=await historyId(same.board);
 const second={id:contentId,rev:'8',board:same.board};
 const before={id,rev:'10',board:first.board};let meta={...before,board:same.board,contentId,inserted:true};
 const cache=local([first,same]),updates=[],calls=[];
 const req=async(action,p)=>{
  calls.push(action);
  if(action==='history_get')return {ok:true,entry:p.id===id?meta:second};
  if(action==='history_list')return {ok:true,entries:meta?[meta,second]:[second]};
  throw Error('Should not upload');
 };
 await syncHistoryRound(cache,req,undefined,r=>updates.push(r));
 assert.deepEqual(calls,['history_list','history_get']);assert.equal(updates.length,1);
 assert.equal((await findLocalHistory(cache,id)).contentId,contentId);
 assert.equal((await findLocalHistory(cache,contentId)).contentId,undefined);
 assert.deepEqual((await cache.list()).map(e=>e.title),['same content','same content']);
 calls.length=0;
 await cache.merge(first);await syncHistoryRound(cache,req);
 assert.deepEqual(calls,['history_list']);assert.equal((await cache.list()).length,2);
 assert.equal((await findLocalHistory(cache,id)).title,'same content');
 meta=null;await syncHistoryRound(cache,req);assert.equal(await findLocalHistory(cache,id),null);
 await assert.rejects(checkedSnapshot({...before,contentId:'bad'},id),/invalid history snapshot/);
 await assert.rejects(syncHistoryRound(cache,async()=>({ok:true,entries:[{id,contentId:'bad'}]})),/invalid history ID/);
 const discovered=local([]);meta={...before,contentId,board:same.board};
 await syncHistoryRound(discovered,req);assert.equal((await discovered.list()).length,2);
 assert.equal(snapshotRecord(meta,1).hash,id);
});
