// Live staging GAS contract + deployed viewer, with a read-only distributor
// fixture made from the verified staging journal. No production traffic,
// staging mutations, or claims. Full mutation/recovery CIT runs separately
// against the real distributor and GAS adapter on synthetic loopback.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {historyId,isHistoryId} from '../history-sync.mjs';
import {assertStagingEndpoints,requestClass} from './staging-safety.mjs';

const stage=new URL(process.env.STAGING_URL||'https://freddiefujiwara.com/whiteboard/staging/');
assert.ok(stage.href==='https://freddiefujiwara.com/whiteboard/staging/','exact staging page required');
const endpoint=process.env.STAGING_BOARD_ENDPOINT,production=process.env.PROD_BOARD_ENDPOINT;
assertStagingEndpoints(endpoint,production);
const magic=process.env.WHITEBOARD_STAGING_MAGIC_TOKEN||'';
assert.ok(magic.length>=32,'staging magic secret required');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const readActions=new Set(['magic','transport_mode','journal_pending_read']);
async function api(body){
 assert.ok(readActions.has(body.action),'only stage reads are allowed');
 for(let attempt=0;attempt<4;attempt++){
  let result;
  try{
   const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
   if(!r.ok)throw Error('stage HTTP failed');
   result=await r.json();
  }catch{if(attempt===3)throw Error('staging read unavailable');await sleep(2000);continue;}
  if(result?.error==='busy'&&attempt<3){await sleep(2000);continue;}
  return result;
 }
 throw Error('staging read unavailable');
}
const expected=process.env.EXPECTED_STAGING_BUILD;
assert.ok(/^[a-f0-9]{20}$/.test(expected||''),'expected staging build required');
let served;
for(let i=0;i<12;i++){
 const html=await fetch(stage,{cache:'no-store'}).then(r=>r.text()).catch(()=> '');
 served=html.match(/whiteboard-build" content="([a-f0-9]{20})"/)?.[1];
 if(served===expected)break;
 await sleep(5000);
}
assert.ok(served===expected,'deployed staging page must match this CI build');
const js=await fetch(new URL('config.js',stage),{cache:'no-store'}).then(r=>r.text());
assert.ok(js.includes(JSON.stringify(endpoint))&&!js.includes(JSON.stringify(production)),'staging page must reference only its dedicated GAS');
const session=await api({action:'magic',token:magic});
assert.ok(session?.ok===true&&typeof session.viewToken==='string'&&session.viewToken.length>=32&&session.endpoint,'staging authentication failed');
const token=session.viewToken,realtime=new URL(session.endpoint);
assert.ok(realtime.protocol==='https:'&&!realtime.username&&!realtime.password&&!realtime.search&&!realtime.hash&&realtime.href!==endpoint&&realtime.href!==production,'invalid distributor URL');
const mode=await api({action:'transport_mode',token});
assert.ok(mode?.ok===true&&mode.mode==='unified'&&isHistoryId(mode.generation)&&isHistoryId(mode.scope),'staging must confirm its unified generation');
const generation=mode.generation;
const projected=await api({action:'journal_pending_read',token,generation});
assert.ok(projected?.ok===true&&projected.mode==='staging-isolated'&&projected.authority==='distributor'&&projected.generation===generation,'isolated staging journal required (production mode refused)');
const state=projected.confirmed?.state,digest=projected.confirmed?.digest;
assert.ok(state?.generation===generation&&Number.isSafeInteger(state.seq)&&state.seq>=0&&Array.isArray(state.receipts)&&state.receipts.length===state.seq&&Array.isArray(state.records)&&state.records.length<=20,'invalid confirmed journal');
assert.ok(isHistoryId(digest)&&createHash('sha256').update(JSON.stringify(state)).digest('hex')===digest,'confirmed journal digest mismatch');
const rows=state.records,ids=new Set();
for(const [i,row] of rows.entries()){
 assert.ok(isHistoryId(row.id)&&!ids.has(row.id)&&isHistoryId(row.contentId)&&Number.isSafeInteger(row.version)&&row.version>0&&Number.isSafeInteger(row.order)&&row.order>0,'invalid stage record metadata');
 assert.ok(i===0||rows[i-1].order<row.order||(rows[i-1].order===row.order&&rows[i-1].id>row.id),'invalid stage order');
 assert.ok(await historyId(row.board)===row.contentId,'stage board digest mismatch');ids.add(row.id);
}
const latest=rows.at(-1);
assert.ok(projected.latestId===(latest?.id??null)&&projected.pendingCount===0&&projected.blocked===null&&Number.isSafeInteger(projected.revision),'daily stage journal must be settled');
assert.ok(projected.preview?.expectedSeq===state.seq&&projected.preview?.expectedDigest===digest&&JSON.stringify(projected.preview.records)===JSON.stringify(rows),'stage preview must match confirmed head');
const wrong=generation==='0'.repeat(64)?'1'.repeat(64):'0'.repeat(64);
for(const payload of [{action:'journal_pending_read',token,generation:wrong},{action:'journal_pending_read',token:'invalid-test-token',generation}]){
 const denied=await api(payload);assert.ok(denied?.ok===false&&denied.error==='unified forbidden','stage must reject invalid generation and token');
}
console.log('ok - actual isolated staging GAS: auth, mode, sequence, digest, ordered history, settled queue, rejection');

// The returned realtime URL may be production. NEVER contact it. Only
// exact read requests get a fixture derived from the verified stage GAS.
// No request writes even to the stage GAS. A mutation is an explicit failure.
const snapshot={ok:true,unified:true,generation,seq:state.seq,digest,records:rows,latestId:latest?.id??null,id:latest?.id??null,contentId:latest?.contentId??null,board:latest?.board??null,pendingCount:0,blocked:null,displayCursor:0};
const browser=await chromium.launch();
try{
 for(const viewport of [{width:1280,height:800},{width:390,height:844}]){
  const context=await browser.newContext({viewport,serviceWorkers:'block'});
  const unexpected=[];let gasProbes=0,fixtureReads=0;
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),kind=requestClass(url,stage,endpoint,realtime);
   if((kind==='stage'||kind==='google')&&req.method()==='GET')return route.continue();
   let body;try{body=JSON.parse(req.postData()||'null');}catch{}
   if(kind==='gas'&&req.method()==='POST'&&body?.action==='transport_mode'&&body.token===token&&Object.keys(body).length===2){gasProbes++;return route.continue();}
   if(kind==='realtime'){
    const respond=value=>route.fulfill({status:200,contentType:'application/json',headers:{'access-control-allow-origin':stage.origin},body:JSON.stringify(value)});
    if(req.method()==='POST'&&url.href===realtime.href&&body?.token===token){
     if(body.action==='transport_mode'&&Object.keys(body).length===2)return respond(mode);
     if(body.generation===generation&&body.action==='journal_read_view'&&Object.keys(body).length===3){fixtureReads++;return respond(snapshot);}
     if(body.generation===generation&&body.action==='history_get'&&Object.keys(body).length===4){
      const entry=rows.find(r=>r.id===body.id);if(entry)return respond({ok:true,generation,seq:state.seq,digest,entry});
     }
    }
    if(req.method()==='GET'&&url.pathname===realtime.pathname.replace(/\/$/,'')+'/events')return route.abort();
   }
   unexpected.push(kind);return route.abort();
  });
  // The stage-authenticated viewing session is kept inside this ephemeral
  // isolated browser context. Credentials or actual record IDs are not logged.
  await context.addInitScript(({origin,stageSession})=>{if(location.origin===origin&&!localStorage.getItem('wb-session'))localStorage.setItem('wb-session',JSON.stringify(stageSession));},{origin:stage.origin,stageSession:{...session,authority:endpoint}});
  const page=await context.newPage();
  try{
   await page.goto(stage.href,{waitUntil:'domcontentloaded'});
   await page.waitForFunction(({latestId,base})=>{const u=new URL(location.href);return latestId?u.pathname===base+latestId&&document.querySelector('#edit-link')?.hidden===false:document.querySelector('#status')?.textContent==='接続中';},{latestId:latest?.id??null,base:stage.pathname},{timeout:45000});
   assert.ok(gasProbes>0&&fixtureReads>0&&unexpected.length===0,'guarded stage viewer must use real GAS mode and stage-derived snapshot only');
   console.log('ok - deployed stage viewer '+(viewport.width===390?'mobile':'desktop')+' rendered verified stage history (read-only fixture distributor)');
  }catch{throw Error('guarded staging viewer failed');}
  finally{await context.close();}
 }
}finally{await browser.close();}
console.log('ok - staging unified contract and read-only viewer; mutation/recovery covered by independent synthetic CIT');
