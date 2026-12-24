// Staging-only safety checks. The test owns only its fresh fixture IDs.
import assert from 'node:assert/strict';
import {HISTORY_LIMIT} from '../history.mjs';
import {isHistoryId} from '../history-sync.mjs';

export function assertStagingEndpoints(endpoint, production){
 const valid=value=>typeof value==='string'&&/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(value);
 assert.ok(valid(endpoint),'staging GAS endpoint must be an exact Apps Script deployment URL');
 assert.ok(valid(production),'PROD_BOARD_ENDPOINT is required to prevent production writes');
 assert.ok(endpoint!==production,'staging GAS endpoint must differ from production');
}

export function assertFixtureCapacity(entries,ids){
 assert.ok(Array.isArray(entries)&&entries.every(e=>isHistoryId(e?.id)),'staging history list is invalid');
 assert.ok(entries.length+ids.length<=HISTORY_LIMIT,
  `staging history has ${entries.length}/${HISTORY_LIMIT} entries; ${ids.length} free slots required (no fixtures written)`);
 assert.ok(new Set(ids).size===ids.length&&ids.every(id=>isHistoryId(id)&&!entries.some(e=>e.id===id)),
  'staging fixture IDs must be unique and not already present');
}

export function fixtureCleanupIds(entries,originalIds,fixtureIds){
 return fixtureIds.filter(id=>!originalIds.has(id)&&entries.some(e=>e.id===id));
}

// Never restore over another writer; a failed/unknown fixture write may still
// have succeeded, so identify ownership by the exact synthetic board digest.
export function shouldRestore(currentId,originalId,fixtureIds){
 if(currentId===originalId)return false;
 assert.ok(fixtureIds.includes(currentId),'staging live board changed outside this run; not overwriting');
 return true;
}

export function requestClass(url,stagingUrl,endpoint,realtime){
 if(url.origin===stagingUrl.origin&&url.pathname.startsWith(stagingUrl.pathname))return 'stage';
 if(url.href===endpoint)return 'gas';
 if(url.origin==='https://accounts.google.com')return 'google';
 if(realtime&&url.origin===realtime.origin){
  const path=realtime.pathname.replace(/\/$/,'');
  if(url.pathname.replace(/\/$/,'')===path||url.pathname===path+'/events')return 'realtime';
 }
 return 'unexpected';
}
