// Read-only staging endpoint and route guards.
import assert from 'node:assert/strict';

export function assertStagingEndpoints(endpoint, production){
 const valid=value=>typeof value==='string'&&/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(value);
 assert.ok(valid(endpoint),'staging GAS endpoint must be an exact Apps Script deployment URL');
 assert.ok(valid(production),'PROD_BOARD_ENDPOINT is required to prevent production writes');
 assert.ok(endpoint!==production,'staging GAS endpoint must differ from production');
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
