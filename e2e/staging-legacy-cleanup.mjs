// Uses only the existing staging CI secret. Never log raw requests or
// responses, URLs, credentials, or non-CIT history contents.
import assert from 'node:assert/strict';
import {assertStagingEndpoints} from './staging-safety.mjs';
import {approvedIds,oldestLegacyFixtures,deleteApprovedFixtures} from './legacy-cit-cleanup.mjs';
import {historyId} from '../history-sync.mjs';

const mode=process.env.LEGACY_CIT_MAINTENANCE;
assert.ok(process.env.GITHUB_EVENT_NAME==='push'&&
 process.env.GITHUB_REF==='refs/heads/maintenance/staging-cit-legacy-cleanup-20261225'&&['inspect','delete'].includes(mode),
 'legacy maintenance requires the exact one-time maintenance branch');
const endpoint=process.env.STAGING_BOARD_ENDPOINT;
assertStagingEndpoints(endpoint,process.env.PROD_BOARD_ENDPOINT);
const magicToken=process.env.WHITEBOARD_STAGING_MAGIC_TOKEN||'';
assert.ok(magicToken.length>=32,'staging CI secret is required');
const ids=mode==='delete'?approvedIds(process.env.LEGACY_CIT_IDS):null;
async function once(body){
 try{
  const signal=AbortSignal.timeout(30000);
  let res=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},
   body:JSON.stringify(body),signal,redirect:'manual'});
  // ContentService returns a 302/303 to a temporary Google's response URL.
  // Follow only as GET, never forward mutation body/token on redirects.
  if([302,303].includes(res.status)){
   const target=new URL(res.headers.get('location'));
   if(target.origin!=='https://script.googleusercontent.com'||target.pathname!=='/macros/echo')throw Error();
   res=await fetch(target,{method:'GET',signal,redirect:'error'});
  }
  if(!res.ok)throw Error();
  return await res.json();
 }catch{throw Error('staging API transport failed; outcome may be unknown; never retried');}
}
async function read(body){
 for(let attempt=0;attempt<3;attempt++){
  try{
   const result=await once(body);
   if(result?.ok===true)return result;
   if(result?.ok===false&&result.error==='busy')continue;
   throw Error('staging API read rejected');
  }catch(error){if(attempt===2)throw Error('staging API read unavailable');}
 }
 throw Error('staging API read unavailable');
}
const session=await read({action:'magic',token:magicToken});
assert.ok(typeof session.viewToken==='string'&&session.viewToken.length>=32,'staging view token unavailable');
const token=session.viewToken;
async function readState(){
 const live=await read({action:'read',token:magicToken});
 assert.ok(live.board&&typeof live.rev==='string','staging live board unavailable');
 const {entries}=await read({action:'history_list',token});
 return {liveId:await historyId(live.board),liveRev:live.rev,entries};
}
const readSnapshot=id=>read({action:'history_get',token,id,edit:true});
async function inspect(){
 const state=await readState();
 // #69 push run 51688521436 produced these exact staging revisions.\n const allowedRevs=new Set(['1798156079966','1798156090520','1798156099673']);\n const candidates=await oldestLegacyFixtures(state.entries,state.liveId,id=>allowedRevs.has(state.entries.find(e=>e.id===id)?.rev)?readSnapshot(id):Promise.resolve({ok:true}));
 return {...state,candidates};
}
if(mode==='inspect'){
 const {candidates}=await inspect();
 for(const candidate of candidates)console.log(`verified legacy CIT fixture: ${candidate.id} rev=${candidate.rev}`);
 console.log('staging history editing: '+(candidates.every(c=>c.editable)?'enabled':'DISABLED; expanded CIT cannot run yet'));
 console.log('read-only inspection complete; no writes');
}else{
 await deleteApprovedFixtures({ids,inspect,readState,readSnapshot,remove:async id=>{
  const result=await once({action:'history_delete',token,id});
  assert.ok(result?.ok===true&&result.deleted===true,'staging fixture deletion did not confirm; no retry');
  console.log(`approved legacy CIT fixture deleted: ${id}`);
 }});
 console.log('one-time staging maintenance complete; two slots freed; existing live and all other history preserved');
}
