// Staging CIT (component integration test) against the real staging API.
//
// Safety rules:
// - Only the staging page and the staging GAS endpoint are used. A production
//   page URL, or a GAS endpoint equal to the production endpoint, is refused
//   before anything is written.
// - The magic token comes from the WHITEBOARD_STAGING_MAGIC_TOKEN environment
//   variable (a GitHub Actions secret in CI). It is never printed or stored
//   in the repository.
// - Browser traffic is guarded: only the staging origin, the Google sign-in
//   script host, and the exact staging GAS endpoint may be contacted. The
//   realtime endpoint returned by the magic exchange (which currently points
//   at the production realtime server) is blocked by the route guard, so
//   this CIT can never contact production through the realtime path. The
//   exact read-only legacy mode handshake alone is answered by a test
//   fixture based on the actual staging GAS capability; not a live peer.
// - Boards are dummy fixtures. The original staging board is read first and
//   restored at the end.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {randomUUID} from 'node:crypto';
import {historyId} from '../history-sync.mjs';
import {HISTORY_LIMIT} from '../history.mjs';
import {createBusyRetry} from './staging-mutation.mjs';
import {assertStagingEndpoints,assertFixtureCapacity,fixtureCleanupIds,shouldRestore,requestClass,guardedLegacyCapability} from './staging-safety.mjs';

const stagingUrl = new URL(
  process.env.STAGING_URL || 'https://freddiefujiwara.com/whiteboard/staging/');
assert.equal(stagingUrl.origin, 'https://freddiefujiwara.com',
  'CIT must run against the staging origin only');
assert.equal(stagingUrl.pathname, '/whiteboard/staging/',
  'CIT must run against staging only, never production');

const magicToken = process.env.WHITEBOARD_STAGING_MAGIC_TOKEN || '';
assert.ok(magicToken.length >= 32,
  'WHITEBOARD_STAGING_MAGIC_TOKEN env (Actions secret) is required');

async function stagingEndpoint() {
  if (process.env.STAGING_BOARD_ENDPOINT) return process.env.STAGING_BOARD_ENDPOINT;
  const config = await (await fetch(new URL('config.js', stagingUrl))).text();
  const match = config.match(/BOARD_ENDPOINT="([^"]+)"/);
  assert.ok(match, 'staging config.js must expose BOARD_ENDPOINT');
  return match[1];
}
const endpoint = await stagingEndpoint();
assertStagingEndpoints(endpoint,process.env.PROD_BOARD_ENDPOINT);

// Reads may retry transport failures. A write with an unknown response is
// never replayed: the request may already have advanced the live revision.
async function apiOnce(body) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {'Content-Type': 'text/plain;charset=UTF-8'},
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (res.status !== 200) throw Error('staging GAS must return 200');
  return res.json();
}
async function api(body) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try { return await apiOnce(body); }
    catch {
      if (attempt === 3) throw Error('staging GAS read failed');
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}
async function writeOnce(body, operation, step) {
  try { return await apiOnce(body); }
  catch { throw Error(`${operation} failed at ${step}: request outcome unknown; not retried`); }
}
const oneBusyRetry = createBusyRetry({onBusy(operation, step) {
  console.log(`retry - ${operation} at ${step}: busy; retrying once`);
}});
function writeFixture(body, operation, step) {
  return oneBusyRetry(value => writeOnce(value, operation, step), body, operation, step);
}

const text = (id, x, y, w, h, value, color = '#111111') =>
  ({id, type: 'text', x, y, w, h, color, text: value});
const runId = randomUUID();
const dummyBoard = (title, sub) => ({
  schema: 1,
  demo: true,
  objects: [
    {id: 'bg', type: 'rect', x: 0, y: 0, w: 1200, h: 675, color: '#ffffff'},
    {id: 'box', type: 'rect', x: 60, y: 60, w: 1080, h: 220, color: '#f4f4f4'},
    text('title', 90, 100, 1000, 40, title),
    text('sub', 90, 170, 1000, 24, sub, '#bf0000'),
  ],
});
const boardV1 = dummyBoard('CIT staging board', `staging only / run ${runId} / revision 1`);
const boardV2 = dummyBoard('CIT staging board updated', `staging only / run ${runId} / revision 2`);
const titleOf = board => board.objects.find(o => o.id === 'title')?.text;

// Never write a response, request, exception, or credential to the CI log.
// Report only a known rejection label and which synthetic fixture step failed.
const safeApiErrors = new Set(['busy', 'forbidden', 'invalid request', 'invalid revision', 'conflict', 'not found', 'history conflict', 'history update disabled']);
function assertStageOk(result, operation, step) {
  if (result?.ok === true) return;
  const reason = safeApiErrors.has(result?.error) ? result.error : 'unclassified response';
  assert.fail(`${operation} failed at ${step}: ${reason}`);
}

// Authenticate against the staging GAS only. The returned realtime endpoint
// is treated as production and must never be contacted by this CIT.
const session = await api({action: 'magic', token: magicToken});
assert.equal(session.ok, true, 'staging magic exchange must succeed');
assert.ok(session.viewToken, 'staging magic exchange must return a view token');
const realtime = session.endpoint ? new URL(session.endpoint) : null;
const token = session.viewToken;
// A read-only capability check may transiently return busy while GAS holds its lock.
// Keep the same strict legacy-only gate; log only allowlisted status and
// structural booleans, never the response, token, generation, or scope.
let stageCapability;
for (let attempt = 0; attempt < 4; attempt++) {
  stageCapability = await api({action:'transport_mode',token});
  if (stageCapability?.error !== 'busy' || attempt === 3) break;
  console.log('retry - staging transport_mode: busy');
  await new Promise(resolve => setTimeout(resolve, 2000));
}
const mode = ['legacy','unified','frozen'].includes(stageCapability?.mode) ? stageCapability.mode : 'unknown';
const capabilityError = ['busy','forbidden','transport scope unavailable','invalid request','invalid unified action','journal unavailable'].includes(stageCapability?.error) ? stageCapability.error : 'unclassified';
const generationIsNull = stageCapability?.generation === null;
const scopeIsValid = /^[a-f0-9]{64}$/.test(stageCapability?.scope);
assert.ok(stageCapability?.ok === true && mode === 'legacy' && generationIsNull && scopeIsValid,
  `real staging GAS must confirm its provisioned legacy capability before fixture writes (ok=${stageCapability?.ok === true}, mode=${mode}, generationIsNull=${generationIsNull}, scopeIsValid=${scopeIsValid}, error=${capabilityError})`);
console.log('ok - real staging GAS confirmed legacy mode');

// A real staging link and viewing session must not be management authority.
for (const proof of [{}, {token:magicToken}, {adminToken:session.viewToken}]) {
  const denied = await api({action:'magic_admin_status', ...proof});
  assert.equal(denied.ok, false, 'staging must not grant admin access without Google');
  assert.ok(denied.token===undefined, 'staging must not disclose the management link');
}
console.log('ok - staging rejects anonymous, magic-link and viewing sessions for management');

// Read the current staging board first so it can be restored afterwards.
const original = await api({action: 'read', token: magicToken});
assert.equal(original.ok, true, 'staging board read must succeed');

assert.ok(original.board,'staging live board must be present before CIT writes');
const originalId=await historyId(original.board);
const fixtureIds=await Promise.all([boardV1,boardV2].map(board=>historyId(board)));
const initialList=await api({action:'history_list',token});
assertStageOk(initialList,'history_list','capacity preflight');
assertFixtureCapacity(initialList.entries,fixtureIds);
const initialIds=new Set(initialList.entries.map(e=>e.id));
const knownFixtureIds=new Set(fixtureIds);
assert.ok(!knownFixtureIds.has(originalId),'fixture must differ from original live board');

// When an existing snapshot is available, check the staging feature flag
// without making any write. Otherwise check it on our first new fixture.
async function requireEditable(id){
 const r=await api({action:'history_get',token,id,edit:true});
 assertStageOk(r,'history_get','edit feature preflight');
 assert.equal(r.editable,true,'staging API must return editable:true for authenticated history editing');
 return r.entry;
}
if(initialList.entries.length)await requireEditable(initialList.entries[0].id);

let expectedLiveRev=original.rev;
async function saveAndArchive(board, step) {
  // The live write has a real revision CAS, so overlapping writers are not
  // overwritten. Leave history cleanup independent of restoration below.
  const saved = await writeFixture({key: magicToken, rev:expectedLiveRev, board}, 'staging board save', step);
  assertStageOk(saved, 'staging board save', step);
  assert.match(saved.rev, /^\d+$/, 'save must return a numeric revision');
  expectedLiveRev=saved.rev;
  const read = await api({action: 'read', token: magicToken});
  assert.equal(read.ok, true);
  assert.equal(read.rev, saved.rev, 'read must return the saved revision');
  const id=await historyId(board);
  assert.ok(await historyId(read.board)===id,'read must return the saved board');
  const before=await api({action:'history_list',token});
  assertStageOk(before,'history_list','before archive');
  const present=before.entries.some(e=>e.id===id);
  if(!present)assertFixtureCapacity(before.entries,[id]);
  const archived = await writeFixture({
    action: 'history_put', token, rev: saved.rev, board,
  }, 'history_put', step);
  assertStageOk(archived, 'history_put', step);
  assert.equal(archived.retained,true,'history_put must retain fixture without eviction');
  assert.equal(archived.entry?.id, id,
    'history_put must archive under the board hash id');
  return saved.rev;
}

// The staging preview is shared between branches, and GitHub Pages can lag
// behind a deploy. When CI passes the expected build marker, wait until the
// staging page actually serves that build before exercising it.
if (process.env.EXPECTED_STAGING_BUILD) {
  const expected = process.env.EXPECTED_STAGING_BUILD;
  let served = null;
  for (let attempt = 0; attempt < 12 && served !== expected; attempt++) {
    const html = await (await fetch(stagingUrl, {cache: 'no-store'})).text()
      .catch(() => '');
    served = html.match(/whiteboard-build" content="([a-f0-9]{20})"/)?.[1] ?? null;
    if (served !== expected) {
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
  // Best effort only: a concurrent branch deploy can overwrite the shared
  // staging preview, and the route guard below still prevents any contact
  // with production, so a marker mismatch is a warning, not a failure.
  console.log(served === expected
    ? 'ok - staging page serves the expected build'
    : 'warn - staging page serves a different build (shared preview); ' +
      'continuing with the production guard active');
}

const browser = await chromium.launch();
const unexpected = [];
let blockedRealtime=0,isolatedModeResponses=0;
let started=false;
const allowedBrowserActions=new Set(['magic','history_get','history_list','read','read_view','fallback_get','history_put','history_update','transport_mode']);
const editedBoard=dummyBoard('CIT history edited',`staging only / run ${runId} / edit`);
const staleBoard=dummyBoard('CIT stale edit',`staging only / run ${runId} / stale`);
const editContentId=await historyId(editedBoard),staleContentId=await historyId(staleBoard);
const retryBoard=dummyBoard('CIT retry after lost response',`staging only / run ${runId} / retry`);
const retryContentId=await historyId(retryBoard);
const browserEditIds=new Set([editContentId,staleContentId,retryContentId]);
async function newGuardedPage(faults={}){

 const context=await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block'});
 const page=await context.newPage();
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  const kind=requestClass(url,stagingUrl,endpoint,realtime);
  if(kind==='stage'||kind==='google')return route.continue();
  if(kind==='gas'){
   // A deployed frontend may write history while it syncs. Permit only the
   // current run's synthetic boards and the exact approved edit payloads.
   if(req.method()==='POST'){
    try{
     const body=JSON.parse(req.postData()||'{}');
     if(!allowedBrowserActions.has(body.action))throw Error();
     if(body.action==='history_put'&&!knownFixtureIds.has(await historyId(body.board)))throw Error();
     if(body.action==='history_update'&&(body.id!==fixtureIds[0]||!browserEditIds.has(await historyId(body.board))))throw Error();
     // Fault injection is restricted to already-authorized stage requests
     // for this run. Real GAS responses are not replaced by mock successes.
     if(faults.offlineReads&&['history_list','history_get'].includes(body.action)){
      faults.blockedReads=(faults.blockedReads??0)+1;
      return route.abort('timedout');
     }
     if(faults.loseUpdateReply&&body.action==='history_update'&&await historyId(body.board)===retryContentId){
      faults.loseUpdateReply=false;
      faults.updateBody=body;
      // Send the exact guarded request to real staging and deliberately lose
      // only its response at the browser. Never repeat an unknown result here.
      const accepted=await writeOnce(body,'history_update','lost reply injection');
      faults.committed=accepted?.ok===true&&accepted.entry?.id===body.id&&accepted.entry?.contentId===retryContentId;
      if(!faults.committed)unexpected.push('lost reply injection did not commit');
      return route.abort('timedout');
     }
     if(faults.updateBody&&body.action==='history_update')faults.replayMatches=JSON.stringify(body)===JSON.stringify(faults.updateBody);
     return route.continue();
    }catch{unexpected.push('unexpected staging mutation');return route.abort();}
   }
   if(req.method()==='GET')return route.continue();
  }
  if(kind==='realtime'){
   let body;try{body=JSON.parse(req.postData()||'null');}catch{}
   const capability=guardedLegacyCapability({url,method:req.method(),body,realtime,token,capability:stageCapability});
   if(capability){isolatedModeResponses++;return route.fulfill({status:200,contentType:'application/json',headers:{'access-control-allow-origin':'https://freddiefujiwara.com'},body:JSON.stringify(capability)});}
   blockedRealtime++;
  }else unexpected.push('unexpected browser request');
  return route.abort();
 });
 return {context,page};
}
const waitBoard=(page,board)=>page.waitForFunction(
 title=>document.querySelector('.wb-text')?.textContent===title,
 titleOf(board),{timeout:30000});
const individualUrl=(id,authenticated=true)=>`${stagingUrl.href}${id}${authenticated?'#magic='+magicToken:''}`;
const editUrl=id=>`${stagingUrl.href}post/?id=${id}#magic=${magicToken}`;
function assertIndividualUrl(page,id){
 const url=new URL(page.url());
 assert.ok(url.origin===stagingUrl.origin&&url.pathname===stagingUrl.pathname+id&&!url.searchParams.has('id')&&!url.hash,
  'viewer must keep the original canonical individual URL without credentials');
}
async function getFixture(id,contentId,board){
 const r=await api({action:'history_get',token,id});
 assertStageOk(r,'history_get','fixture verification');
 assert.equal(r.entry.id,id);
 assert.equal(r.entry.contentId??r.entry.id,contentId);
 assert.ok(await historyId(r.entry.board)===await historyId(board),'unexpected fixture contents');
 return r.entry;
}
async function assertLiveUnchanged(rev,board){
 const current=await api({action:'read',token:magicToken});
 assertStageOk(current,'read','live unchanged');
 assert.equal(current.rev,rev,'history operation must not change the live revision');
 assert.ok(await historyId(current.board)===await historyId(board),'history operation must not overwrite live contents');
}
// A confirmed busy response during cleanup can be retried once, independent
// of the test's one retry budget. Unknown write outcomes are never replayed.
const cleanupWrite=(body,operation)=>createBusyRetry({onBusy:()=>console.log(`retry - ${operation} during cleanup: busy`)})
 (value=>writeOnce(value,operation,'cleanup'),body,operation,'cleanup');
async function deleteFixture(id,step){
 assert.ok(knownFixtureIds.has(id)&&!initialIds.has(id),'refusing to delete a non-fixture');
 const body={action:'history_delete',token,id};
 const deleted=step==='cleanup'?await cleanupWrite(body,'history_delete'):await writeFixture(body,'history_delete',step);
 assertStageOk(deleted,'history_delete',step);
 assert.equal(deleted.deleted,true);
}
let scenario='existing staging board scenario';
try {
  started=true;
  const rev1 = await saveAndArchive(boardV1, 'first A');
  console.log(`ok - dummy board saved to staging GAS (rev ${rev1}) and read back`);
  const idA=fixtureIds[0],idB=fixtureIds[1];
  await requireEditable(idA);

  const {context,page}=await newGuardedPage();
  const openBoard = async board => {
    const id = await historyId(board);
    const url = `${stagingUrl.href}?id=${id}#magic=${magicToken}`;
    let loaded = false;
    for (let attempt = 0; attempt < 12 && !loaded; attempt++) {
      const resp = await page.goto(url, {waitUntil: 'domcontentloaded'})
        .catch(() => null);
      loaded = resp?.status() === 200;
      if (!loaded) await page.waitForTimeout(10000);
    }
    assert.ok(loaded, 'staging page did not return 200');
    await waitBoard(page,board);
  };

  // Existing end-to-end staging scenario (retain the original sequence).
  await openBoard(boardV1);
  assert.equal(await page.title(), 'ホワイトボード');
  console.log('ok - saved dummy board is shown on staging via the real API');

  const rev2 = await saveAndArchive(boardV2, 'B');
  assert.ok(Number(rev2) > Number(rev1), 'new save must advance the revision');
  await openBoard(boardV2);
  console.log(`ok - new staging revision (rev ${rev2}) is shown`);

  await page.reload({waitUntil: 'domcontentloaded'});
  await waitBoard(page,boardV2);
  console.log('ok - reload reproduces the same staging board');

  const rev3 = await saveAndArchive(boardV1, 'repeat A');
  assert.ok(Number(rev3) > Number(rev2), 're-save must advance the revision');
  await openBoard(boardV1);
  console.log(`ok - re-saved board (rev ${rev3}) is shown again`);
  await context.close();

  // Individual URL access from a truly fresh browser context. The canonical
  // path is opened directly, not just the query-based fallback.
  scenario='individual URL';
  const visitor=await newGuardedPage();
  await visitor.page.goto(individualUrl(idB),{waitUntil:'domcontentloaded'});
  await waitBoard(visitor.page,boardV2);
  assertIndividualUrl(visitor.page,idB);
  await visitor.context.close();
  console.log('ok - CIT individual URL: fresh browser loads the correct archived board');

  // Authentication rejection, at both browser and API boundaries. Do not
  // send a valid token with the unauthorized requests.
  scenario='authentication rejection';
  const anonymous=await newGuardedPage();
  await anonymous.page.goto(individualUrl(idA,false),{waitUntil:'domcontentloaded'});
  await anonymous.page.locator('#login').waitFor({state:'visible',timeout:30000});
  assert.equal(await anonymous.page.locator('.wb-text').count(),0,'anonymous viewer must not see the board');
  assert.ok(!(await anonymous.page.locator('#edit-link').isVisible()),'anonymous viewer must not expose edit controls');
  await anonymous.context.close();
  const invalidToken=randomUUID();
  for(const body of [
   {action:'history_list'},
   {action:'history_get',id:idA,token:invalidToken},
   {action:'history_update',id:idA,expectedContentId:idA,board:staleBoard,token:invalidToken},
   {action:'history_delete',id:idA,token:invalidToken},
  ]){
   // An unexpected authorization success is a hard failure. Only fresh test
   // fixture data can be affected by these negative mutation requests.
   const denial=body.action==='history_list'||body.action==='history_get'?await api(body):await writeOnce(body,body.action,'auth rejection');
   assert.ok(denial.ok===false&&denial.error==='forbidden','staging history API must reject invalid credentials');
   assert.ok(!denial.entry&&!denial.entries,'denial must not disclose history');
  }
  await getFixture(idA,idA,boardV1);
  console.log('ok - CIT authentication rejection: anonymous viewer and invalid history read/write/delete denied');

  // Two independent editors load the same shared entry before either writes.
  // Save the first editor with the real staging GAS fallback and assert that
  // the old stable ID, order and live board stay unchanged.
  scenario='same-ID edit';
  const before=await api({action:'history_list',token});
  assertStageOk(before,'history_list','before edit');
  const baseEntry=await getFixture(idA,idA,boardV1);
  const first=await newGuardedPage(),second=await newGuardedPage();
  for(const editor of [first,second]){
   await editor.page.goto(editUrl(idA),{waitUntil:'domcontentloaded'});
   await editor.page.waitForSelector('#save-history:enabled',{timeout:45000});
   const json=JSON.parse(await editor.page.locator('#json').inputValue());
   assert.ok(await historyId(json)===idA,'both editors must begin on the original snapshot');
  }
  const address=first.page.url();
  await first.page.locator('#json').fill(JSON.stringify(editedBoard));
  await first.page.locator('#save-history').click();
  await first.page.waitForFunction(()=>document.querySelector('#status')?.textContent==='同じURLで履歴を保存しました',null,{timeout:45000});
  assert.ok(first.page.url()===address,'editing must keep the editor URL');
  const updated=await getFixture(idA,editContentId,editedBoard);
  assert.equal(updated.rev,baseEntry.rev,'editing preserves the history position');
  const after=await api({action:'history_list',token});
  assertStageOk(after,'history_list','after edit');
  assert.ok(JSON.stringify(after.entries.map(e=>e.id))===JSON.stringify(before.entries.map(e=>e.id)),
   'same-ID edit must preserve history order and count');
  await assertLiveUnchanged(rev3,boardV1);

  const editedViewer=await newGuardedPage();
  await editedViewer.page.goto(individualUrl(idA),{waitUntil:'domcontentloaded'});
  await waitBoard(editedViewer.page,editedBoard);
  assertIndividualUrl(editedViewer.page,idA);
  await editedViewer.context.close();

  console.log('ok - CIT same-ID edit: browser save, new content digest, original URL/order and live board preserved');

  // Deterministic overlapping editors: second client still holds the old
  // digest when first client finishes. It must reject the stale CAS.
  scenario='CAS conflict';
  await second.page.locator('#json').fill(JSON.stringify(staleBoard));
  await second.page.locator('#save-history').click();
  await second.page.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('別の画面で先に保存されています'),null,{timeout:45000});
  assert.equal(await second.page.locator('#json').inputValue(),JSON.stringify(staleBoard),'conflict keeps unsaved user input');
  await getFixture(idA,editContentId,editedBoard);
  await assertLiveUnchanged(rev3,boardV1);
  await first.context.close();await second.context.close();
  console.log('ok - CIT CAS conflict: stale second editor rejected; accepted contents and live board unchanged');

  // Two already-open, authenticated clients have independent IndexedDB
  // caches. One device temporarily loses GAS archive reads; neither receives
  // production realtime events (they are deliberately blocked above).
  scenario='network failure and recovery';
  const online=await newGuardedPage(),offlineFaults={offlineReads:false},offline=await newGuardedPage(offlineFaults);
  for(const viewer of [online,offline]){
   await viewer.page.goto(individualUrl(idA),{waitUntil:'domcontentloaded'});
   await waitBoard(viewer.page,editedBoard);
   assertIndividualUrl(viewer.page,idA);
  }
  offlineFaults.offlineReads=true;
  const loss={loseUpdateReply:true};
  const retryEditor=await newGuardedPage(loss);
  await retryEditor.page.goto(editUrl(idA),{waitUntil:'domcontentloaded'});
  await retryEditor.page.waitForSelector('#save-history:enabled',{timeout:45000});
  const retryInput=JSON.stringify(retryBoard);
  await retryEditor.page.locator('#json').fill(retryInput);
  await retryEditor.page.locator('#save-history').click();
  await retryEditor.page.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('履歴を保存できません'),null,{timeout:60000});
  assert.ok(loss.committed,'real staging accepted the request before the browser lost its reply');
  assert.equal(await retryEditor.page.locator('#json').inputValue(),retryInput,'unknown outcome preserves unsaved input');
  const committed=await getFixture(idA,retryContentId,retryBoard);
  assert.equal(committed.rev,baseEntry.rev);
  await assertLiveUnchanged(rev3,boardV1);
  console.log('ok - CIT network failure: real write succeeded but browser lost response; input preserved and API checked');

  scenario='identical resubmission';
  const beforeReplay=await api({action:'history_list',token});
  assertStageOk(beforeReplay,'history_list','before retry');
  await retryEditor.page.locator('#save-history').click();
  await retryEditor.page.waitForFunction(()=>document.querySelector('#status')?.textContent==='同じURLで履歴を保存しました',null,{timeout:60000});
  assert.equal(loss.replayMatches,true,'second browser submission is the identical request, including its old expectedContentId');
  const replayed=await getFixture(idA,retryContentId,retryBoard);
  assert.equal(replayed.rev,committed.rev,'idempotent replay must keep original history revision');
  const afterReplay=await api({action:'history_list',token});
  assertStageOk(afterReplay,'history_list','after retry');
  assert.ok(JSON.stringify(beforeReplay.entries)===JSON.stringify(afterReplay.entries),'replay must not duplicate/move history entries');
  await assertLiveUnchanged(rev3,boardV1);
  await retryEditor.context.close();
  console.log('ok - CIT identical resubmission: same payload accepted without duplicate/reorder/live revision change');

  scenario='multiple-device archive convergence';
  // Allow realistic staging latency: background history sync is scheduled
  // after the previous round + 15s. No reload is used for initial convergence.
  await online.page.bringToFront();
  await online.page.waitForFunction(title=>document.querySelector('.wb-text')?.textContent===title,titleOf(retryBoard),{timeout:120000});
  await offline.page.bringToFront();
  await offline.page.waitForFunction(title=>document.querySelector('.wb-text')?.textContent===title,titleOf(editedBoard),{timeout:30000});
  const stopWaiting=Date.now()+90000;
  while(!offlineFaults.blockedReads&&Date.now()<stopWaiting)await new Promise(resolve=>setTimeout(resolve,500));
  assert.ok(offlineFaults.blockedReads>0,'temporarily disconnected device attempted a real archive sync');
  assert.equal(await offline.page.locator('.wb-text').first().textContent(),titleOf(editedBoard),'disconnected device keeps its cached figure');
  offlineFaults.offlineReads=false;
  await offline.page.waitForFunction(title=>document.querySelector('.wb-text')?.textContent===title,titleOf(retryBoard),{timeout:120000});
  for(const viewer of [online,offline])assertIndividualUrl(viewer.page,idA);
  // A cached restart must also reproduce the updated content under the same ID.
  await offline.page.reload({waitUntil:'domcontentloaded'});
  await waitBoard(offline.page,retryBoard);
  assertIndividualUrl(offline.page,idA);
  await online.context.close();await offline.context.close();
  console.log('ok - CIT multiple devices: online sync, disconnected cache, automatic reconnect and cached restart converge');

  scenario='data boundaries';
  // Exercise valid/invalid boundaries on the SAME run-owned archive ID.
  // Creating a 21st entry in shared history would evict pre-existing data;
  // instead check the 20-ID capacity API and over-limit read rejection.
  const empty={schema:1,demo:true,objects:[]};
  const emptyId=await historyId(empty);
  async function updateBoundary(board,expected,step){
   const result=await writeFixture({action:'history_update',token,id:idA,expectedContentId:expected,board},'history_update',step);
   assertStageOk(result,'history_update',step);
   const contentId=await historyId(board);
   assert.equal(result.entry?.id,idA);
   assert.equal(result.entry?.contentId??result.entry?.id,contentId);
   const entry=await getFixture(idA,contentId,board);
   assert.equal(entry.rev,baseEntry.rev);
   return contentId;
  }
  await updateBoundary(empty,retryContentId,'empty board');
  const emptyViewer=await newGuardedPage();
  await emptyViewer.page.goto(individualUrl(idA),{waitUntil:'domcontentloaded'});
  await emptyViewer.page.locator('#edit-link').waitFor({state:'visible',timeout:30000});
  await emptyViewer.page.waitForFunction(id=>document.querySelector('#edit-link')?.href.endsWith('/'+id),idA,{timeout:30000});
  assertIndividualUrl(emptyViewer.page,idA);
  assert.equal(await emptyViewer.page.locator('.wb-text').count(),0,'authenticated empty board contains no text');
  await emptyViewer.context.close();
  const boundary={schema:1,demo:true,objects:[
   text('title',20,20,1150,20,'x'.repeat(200)),
   {id:'image',type:'image',x:80,y:120,w:100,h:100,color:'#ffffff',
    src:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='},
  ]};
  const boundaryId=await updateBoundary(boundary,emptyId,'valid 200 chars and embedded image');
  const imageViewer=await newGuardedPage();
  await imageViewer.page.goto(individualUrl(idA),{waitUntil:'domcontentloaded'});
  await waitBoard(imageViewer.page,boundary);
  assertIndividualUrl(imageViewer.page,idA);
  // The red 1×1 PNG is scaled by Fabric into the board image rectangle.
  // Inspect an interior pixel of the rendered canvas, accounting for fit.
  const redPixel=await imageViewer.page.evaluate(()=>{
   const canvas=document.querySelector('#board'),ctx=canvas.getContext('2d');
   const width=canvas.clientWidth,height=canvas.clientHeight;
   const scale=Math.min(width/1200,height/675);
   const x=(width-1200*scale)/2+130*scale,y=(height-675*scale)/2+170*scale;
   const pixel=ctx.getImageData(Math.floor(x*canvas.width/width),Math.floor(y*canvas.height/height),1,1).data;
   return pixel[0]>220&&pixel[1]<50&&pixel[2]<50&&pixel[3]===255;
  });
  assert.ok(redPixel,'embedded image must actually render in the browser');
  await imageViewer.context.close();
  for(const invalid of [
   {...boundary,objects:[{...boundary.objects[0],text:'x'.repeat(201)},boundary.objects[1]]},
   {...boundary,objects:[boundary.objects[0],{...boundary.objects[1],src:'https://example.invalid/image.png'}]},
   {...boundary,objects:[boundary.objects[0],{...boundary.objects[1],src:'data:image/png;base64,'+'A'.repeat(120000)}]},
  ]){
   const refused=await writeOnce({action:'history_update',token,id:idA,expectedContentId:boundaryId,board:invalid},'history_update','invalid boundary');
   assert.ok(refused.ok===false&&refused.error==='invalid request','invalid text/image boundary must be denied');
   await getFixture(idA,boundaryId,boundary);
  }
  const atLimit=await api({action:'history_list',token});
  assertStageOk(atLimit,'history_list','capacity boundary');
  assert.ok(atLimit.entries.length<=HISTORY_LIMIT&&[...initialIds].every(id=>atLimit.entries.some(entry=>entry.id===id)),
   'shared history stays within limit; all pre-existing entries preserved');
  const knownIds=atLimit.entries.map(e=>e.id);
  while(knownIds.length<HISTORY_LIMIT){
   const candidate=(await historyId(dummyBoard('CIT capacity probe',runId+'-'+knownIds.length)));
   assert.ok(!knownIds.includes(candidate),'synthetic capacity ID is distinct');
   knownIds.push(candidate);
  }
  assertStageOk(await api({action:'history_list',token,knownIds}),'history_list','20 known IDs');
  const overflow=await api({action:'history_list',token,knownIds:[...knownIds,await historyId(dummyBoard('CIT overflow probe',runId))]});
  assert.ok(overflow.ok===false&&overflow.error==='invalid ids','21 known IDs must be rejected');
  // Restore the fixture contents for the original deletion scenario below.
  await updateBoundary(editedBoard,boundaryId,'restore synthetic history');
  await assertLiveUnchanged(rev3,boardV1);
  console.log('ok - CIT data boundaries: authenticated empty board, embedded image/200 chars, 201/external/oversize rejection, 20/21 ID limits without eviction');


  // Actual GAS history deletion, not UI live-delete (the latter would call
  // the realtime endpoint, which this staging-only CIT deliberately blocks).
  scenario='history deletion';
  await deleteFixture(idB,'deletion scenario');
  const deletedRead=await api({action:'history_get',token,id:idB});
  assert.ok(deletedRead.ok===false&&deletedRead.error==='not found','deleted ID must not read back');
  const listing=await api({action:'history_list',token,knownIds:[idB]});
  assertStageOk(listing,'history_list','after deletion');
  assert.ok(!listing.entries.some(e=>e.id===idB)&&listing.deletedIds.includes(idB),'deleted ID absent and tombstoned');
  const replay=await writeFixture({action:'history_put',token,rev:rev2,board:boardV2},'history_put','stale deleted fixture');
  assertStageOk(replay,'history_put','stale deleted fixture');
  assert.ok(replay.deleted===true&&replay.retained===false,'stale offline copy must not resurrect a deleted fixture');
  const finalDeleted=await api({action:'history_get',token,id:idB});
  assert.ok(finalDeleted.ok===false&&finalDeleted.error==='not found','replay must not resurrect deleted fixture');
  await getFixture(idA,editContentId,editedBoard);
  await assertLiveUnchanged(rev3,boardV1);
  console.log('ok - CIT history deletion: read/list/tombstone and stale replay verified against real GAS');

  assert.equal(unexpected.length,0,'unexpected browser requests were blocked by the staging guard');
  assert.ok(isolatedModeResponses>0,'staging browser must negotiate the isolated legacy peer');
  console.log(`ok - ${isolatedModeResponses} isolated read-only legacy handshakes; zero realtime network contact`);
  if(blockedRealtime)console.log(`ok - ${blockedRealtime} realtime requests blocked by the staging guard`);
} catch(error) {
  // Playwright errors may include the URL's magic fragment or browser input.
  // Keep assertion messages (only synthetic/boolean data) but do not log
  // arbitrary browser or network exceptions.
  if(error instanceof assert.AssertionError)throw new Error(`CIT ${scenario}: ${error.message}`);
  throw new Error(`CIT ${scenario} failed; browser/API details omitted to protect credentials`);
} finally {
  // Close every browser before cleanup, so no background sync resurrects data.
  // Try restoration and fixture cleanup independently even on test failure.
  try {await browser.close();}
  finally {
   if(started){
    try {
     const current=await api({action:'read',token:magicToken});
     assertStageOk(current,'read','before restoration');
     const currentId=await historyId(current.board);
     if(shouldRestore(currentId,originalId,fixtureIds)){
      const restored=await cleanupWrite({key:magicToken,rev:current.rev,board:original.board},'staging board restore');
      assertStageOk(restored,'staging board restore','cleanup');
      const read=await api({action:'read',token:magicToken});
      assertStageOk(read,'staging board read','after restoration');
      assert.ok(await historyId(read.board)===originalId,'restoration must reproduce original board');
     }
     console.log('ok - original staging board preserved/restored');
    } finally {
     const list=await api({action:'history_list',token});
     assertStageOk(list,'history_list','cleanup');
     let failedCleanup=false;
     for(const id of fixtureCleanupIds(list.entries,initialIds,fixtureIds)){
      try {await deleteFixture(id,'cleanup');}
      catch {failedCleanup=true;}
     }
     const result=await api({action:'history_list',token});
     assertStageOk(result,'history_list','verify cleanup');
     assert.ok(!failedCleanup&&result.entries.every(e=>!knownFixtureIds.has(e.id)),'all current-run history fixtures must be removed');
     assert.ok([...initialIds].every(id=>result.entries.some(e=>e.id===id)),'existing staging history must not be evicted');
     console.log('ok - only current-run synthetic history fixtures cleaned');
    }
   }
  }
}
console.log('staging CIT passed (real staging API, staging only)');
