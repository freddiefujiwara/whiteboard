import assert from 'node:assert/strict';
import {test} from 'node:test';
import {canonicalBoard} from '../board.mjs';
import {historyId} from '../history-sync.mjs';
import {matchLegacyFixture,oldestLegacyFixtures,approvedIds,assertSameCandidates,deleteApprovedFixtures} from '../e2e/legacy-cit-cleanup.mjs';
const RUN=Date.parse('2026-12-24T20:00:00Z');
async function fixture(n,{part=1}={}){
 const run=RUN+n*10000;
 const board=canonicalBoard({schema:1,demo:true,objects:[
  {id:'bg',type:'rect',x:0,y:0,w:1200,h:675,color:'#ffffff'},
  {id:'box',type:'rect',x:60,y:60,w:1080,h:220,color:'#f4f4f4'},
  {id:'title',type:'text',x:90,y:100,w:1000,h:40,color:'#111111',text:part===1?'CIT staging board':'CIT staging board updated'},
  {id:'sub',type:'text',x:90,y:170,w:1000,h:24,color:'#bf0000',text:`staging only / run ${run} / revision ${part}`},
 ]});
 const id=await historyId(board),rev=String(run+200);
 return {meta:{id,rev},snapshot:{ok:true,editable:true,entry:{id,rev,board}}};
}
const live='f'.repeat(64);
test('legacy fixture verification is exact including full board, old marker, hash, untouched metadata, and live protection',async()=>{
 const f=await fixture(1);
 assert.equal(await matchLegacyFixture(f.meta,f.snapshot,live),true);
 const f2=await fixture(2,{part:2});
 assert.equal(await matchLegacyFixture(f2.meta,f2.snapshot,live),true);
 assert.equal(await matchLegacyFixture(f.meta,f.snapshot,f.meta.id),false);
 for(const meta of [{...f.meta,contentId:f.meta.id},{...f.meta,inserted:true},{...f.meta,id:'a'.repeat(64)},{...f.meta,rev:String(RUN)}])
  assert.equal(await matchLegacyFixture(meta,f.snapshot,live),false);
 for(const mutate of [
  e=>e.board.objects[0].w=1199,e=>e.board.objects[3].text='staging only / run '+RUN+' / revision 2',
  e=>e.board.objects[3].text='staging only / run 9999999999999 / revision 1',
  e=>e.board.objects[2].text='real user board',e=>e.contentId=e.id,e=>e.board.orientation='landscape',
 ]){const altered=structuredClone(f.snapshot);mutate(altered.entry);assert.equal(await matchLegacyFixture(f.meta,altered,live),false);}
});
async function staging(){
 const fixtures=await Promise.all(Array.from({length:20},(_,i)=>fixture(i)));
 let entries=fixtures.map(f=>f.meta).reverse();
 let liveId=live,liveRev='1798150000000';
 const deleted=[];
 const snapshots=new Map(fixtures.map(f=>[f.meta.id,f.snapshot]));
 const readState=async()=>({entries:structuredClone(entries),liveId,liveRev});
 const readSnapshot=async id=>structuredClone(snapshots.get(id));
 const inspect=async()=>({...await readState(),candidates:await oldestLegacyFixtures(entries,liveId,readSnapshot)});
 const remove=async id=>{deleted.push(id);entries=entries.filter(e=>e.id!==id);};
 return {fixtures,deleted,inspect,readState,readSnapshot,remove,changeLive:()=>liveRev='changed',snapshots};
}
test('read-only selection picks oldest two qualifying, ignoring live, modified and unrelated old boards',async()=>{
 const s=await staging(),entries=(await s.readState()).entries;
 const fs=s.fixtures;
 s.snapshots.get(fs[1].meta.id).entry.board.objects[2].text='unrelated';
 entries[entries.findIndex(e=>e.id===fs[2].meta.id)].contentId='0'.repeat(64);
 const candidates=await oldestLegacyFixtures(entries,fs[0].meta.id,s.readSnapshot);
 assert.deepEqual(candidates.map(c=>c.id),[fs[3].meta.id,fs[4].meta.id]);
 assert.deepEqual(s.deleted,[]);
 await assert.rejects(()=>oldestLegacyFixtures(entries.slice(1),live,s.readSnapshot),/exactly 20/);
});
test('delete only two exact approved IDs; repeated request cannot consume more fixtures',async()=>{
 const s=await staging();
 const initial=await s.readState(),candidates=(await s.inspect()).candidates;
 const ids=candidates.map(c=>c.id);
 assert.deepEqual(approvedIds(ids.join(' ')),ids);
 for(const raw of ['',ids[0],ids[0]+' '+ids[0],ids.join(' ')+' '+s.fixtures[4].meta.id])assert.throws(()=>approvedIds(raw));
 assert.throws(()=>assertSameCandidates(candidates,[...ids].reverse()),/no longer match/);
 await deleteApprovedFixtures({...s,ids});
 assert.deepEqual(s.deleted,ids);
 const after=await s.readState();
 assert.deepEqual(after.entries,initial.entries.filter(e=>!ids.includes(e.id)));
 assert.equal(after.liveId,initial.liveId);
 assert.equal(after.liveRev,initial.liveRev);
 await assert.rejects(()=>deleteApprovedFixtures({...s,ids}),/exactly 20/);
 assert.deepEqual(s.deleted,ids);
});
test('no deletion if unapproved candidate, disabled edit flag, changed live/list, or modified snapshot',async()=>{
 const s=await staging(),ids=(await s.inspect()).candidates.map(c=>c.id);
 await assert.rejects(()=>deleteApprovedFixtures({...s,ids:[ids[1],ids[0]]}),/no longer match/);
 const snapshot=s.snapshots.get(ids[0]);snapshot.editable=false;
 await assert.rejects(()=>deleteApprovedFixtures({...s,ids}),/HISTORY_UPDATE_ENABLED/);
 snapshot.editable=true;
 const inspect=async()=>{const state=await s.inspect();s.changeLive();return state;};
 await assert.rejects(()=>deleteApprovedFixtures({...s,ids,inspect}),/staging changed/);
 const oldInspect=async()=>{const state=await s.inspect();s.snapshots.get(ids[0]).entry.board.objects[2].text='edited';return state;};
 await assert.rejects(()=>deleteApprovedFixtures({...s,ids,inspect:oldInspect}),/fixture changed/);
 assert.deepEqual(s.deleted,[]);
});
test('unknown first deletion outcome is never replayed or followed by another mutation',async()=>{
 const s=await staging(),ids=(await s.inspect()).candidates.map(c=>c.id);
 const remove=async id=>{await s.remove(id);throw Error('unknown outcome');};
 await assert.rejects(()=>deleteApprovedFixtures({...s,ids,remove}),/unknown outcome/);
 assert.deepEqual(s.deleted,[ids[0]]);
});
