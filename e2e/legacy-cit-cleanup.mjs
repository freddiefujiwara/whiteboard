// One-time, manually dispatched legacy CIT maintenance. This is NOT part of
// normal CI. Only two pre-existing fixtures with exact, verified old shapes
// may be deleted; the caller must supply their IDs after inspection.
import assert from 'node:assert/strict';
import {canonicalBoard} from '../board.mjs';
import {historyId,isHistoryId} from '../history-sync.mjs';
import {HISTORY_LIMIT} from '../history.mjs';

const LIMIT=2;
// Old CIT used Date.now(), rather than the new UUID marker. Scope this
// maintenance to runs that predate the 2026-12-25 JST approval.
const LAST_LEGACY_RUN=Date.parse('2026-12-24T23:48:24Z');

const legacyBoard=(title,sub)=>canonicalBoard({schema:1,demo:true,objects:[
 {id:'bg',type:'rect',x:0,y:0,w:1200,h:675,color:'#ffffff'},
 {id:'box',type:'rect',x:60,y:60,w:1080,h:220,color:'#f4f4f4'},
 {id:'title',type:'text',x:90,y:100,w:1000,h:40,color:'#111111',text:title},
 {id:'sub',type:'text',x:90,y:170,w:1000,h:24,color:'#bf0000',text:sub},
]});

function originalMeta(entry){
 return isHistoryId(entry?.id)&&typeof entry.rev==='string'&&/^\d{13}$/.test(entry.rev)&&
  Object.keys(entry).every(key=>key==='id'||key==='rev');
}
export async function matchLegacyFixture(meta,snapshot,liveId){
 if(!originalMeta(meta)||meta.id===liveId||snapshot?.ok!==true)return false;
 const entry=snapshot.entry;
 if(!entry||!Object.keys(entry).every(key=>['id','rev','board'].includes(key))||
    entry.id!==meta.id||entry.rev!==meta.rev)return false;
 const sub=entry.board?.objects?.find(o=>o?.id==='sub')?.text;
 const m=typeof sub==='string'&&sub.match(/^staging only \/ run (\d{13}) \/ revision ([12])$/);
 if(!m)return false;
 const run=Number(m[1]),rev=Number(meta.rev);
 // A genuine legacy board was created during the same CI run.
 if(run>LAST_LEGACY_RUN||rev<run||rev-run>3600000)return false;
 const expected=legacyBoard(m[2]==='1'?'CIT staging board':'CIT staging board updated',sub);
 // Match every field, including object order, dimensions, text, colors,
 // schema, defaults, and orientation absence. Refuse edited/restored copies.
 return JSON.stringify(entry.board)===JSON.stringify(expected)&&await historyId(expected)===meta.id;
}

export async function oldestLegacyFixtures(entries,liveId,readSnapshot){
 assert.ok(Array.isArray(entries)&&entries.length===HISTORY_LIMIT&&
  entries.every(e=>isHistoryId(e?.id)&&typeof e.rev==='string'&&/^\d{13}$/.test(e.rev))&&
  new Set(entries.map(e=>e.id)).size===entries.length,
 'staging maintenance requires exactly 20 distinct entries with valid revisions; no writes');
 const sorted=[...entries].sort((a,b)=>Number(a.rev)-Number(b.rev)||b.id.localeCompare(a.id));
 const candidates=[];
 for(const meta of sorted){
  if(!originalMeta(meta)||meta.id===liveId)continue;
  const snapshot=await readSnapshot(meta.id);
  assert.ok(snapshot?.ok===true,'staging history read failed during inspection; no writes');
  if(await matchLegacyFixture(meta,snapshot,liveId)){
   candidates.push({id:meta.id,rev:meta.rev,editable:snapshot.editable===true});
   if(candidates.length===LIMIT)break;
  }
 }
 assert.equal(candidates.length,LIMIT,'fewer than two exact unedited non-live legacy CIT fixtures; no writes');
 return candidates;
}

export function approvedIds(raw){
 const ids=typeof raw==='string'?raw.trim().split(/\s+/):[];
 assert.ok(ids.length===LIMIT&&new Set(ids).size===LIMIT&&ids.every(isHistoryId),
 'deletion requires exactly two distinct approved fixture IDs');
 return ids;
}

export function assertSameCandidates(candidates,ids){
 assert.ok(candidates.length===LIMIT&&candidates.every((candidate,i)=>candidate.id===ids[i]),
  'approved IDs no longer match the oldest two verified eligible fixtures; no writes');
 assert.ok(candidates.every(candidate=>candidate.editable),
  'staging HISTORY_UPDATE_ENABLED=true required for expanded CIT; no cleanup writes');
}

// Called only by the manual maintenance entrypoint. Read/verify BOTH
// candidates completely before any deletion. Revalidate the live board,
// listing fingerprint and exact remaining fixture immediately before each
// write. A failed/unknown write is never replayed.
export async function deleteApprovedFixtures({ids,inspect,readState,readSnapshot,remove}){
 const start=await inspect();
 assertSameCandidates(start.candidates,ids);
 let expectedEntries=start.entries;
 for(const candidate of start.candidates){
  const state=await readState();
  assert.ok(state.liveId===start.liveId&&state.liveRev===start.liveRev&&
   JSON.stringify(state.entries)===JSON.stringify(expectedEntries),
   'staging changed after approval inspection; refusing further deletion');
  const snapshot=await readSnapshot(candidate.id);
  const meta=expectedEntries.find(e=>e.id===candidate.id);
  assert.ok(await matchLegacyFixture(meta,snapshot,state.liveId),'approved fixture changed; refusing deletion');
  await remove(candidate.id);
  expectedEntries=expectedEntries.filter(e=>e.id!==candidate.id);
 }
 const end=await readState();
 assert.ok(end.liveId===start.liveId&&end.liveRev===start.liveRev&&
  JSON.stringify(end.entries)===JSON.stringify(expectedEntries),'staging cleanup outcome not confirmed');
}
