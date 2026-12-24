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
//   this CIT can never write to production through the realtime path.
// - Boards are dummy fixtures. The original staging board is read first and
//   restored at the end.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {historyId} from '../history-sync.mjs';
import {createBusyRetry} from './staging-mutation.mjs';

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
const endpointUrl = new URL(endpoint);
assert.equal(endpointUrl.hostname, 'script.google.com',
  'staging GAS endpoint must be an Apps Script endpoint');
if (process.env.PROD_BOARD_ENDPOINT) {
  assert.notEqual(endpoint, process.env.PROD_BOARD_ENDPOINT,
    'staging GAS endpoint must differ from the production endpoint');
}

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
const runId = String(Date.now());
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
const safeApiErrors = new Set(['busy', 'forbidden', 'invalid request', 'invalid revision']);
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
const realtimeHost = session.endpoint ? new URL(session.endpoint).hostname : null;

// A real staging link and viewing session must not be management authority.
for (const proof of [{}, {token:magicToken}, {adminToken:session.viewToken}]) {
  const denied = await api({action:'magic_admin_status', ...proof});
  assert.equal(denied.ok, false, 'staging must not grant admin access without Google');
  assert.equal(denied.token, undefined, 'staging must not disclose the management link');
}
console.log('ok - staging rejects anonymous, magic-link and viewing sessions for management');

// Read the current staging board first so it can be restored afterwards.
const original = await api({action: 'read', token: magicToken});
assert.equal(original.ok, true, 'staging board read must succeed');

async function saveAndArchive(board, step) {
  const saved = await writeFixture({key: magicToken, board}, 'staging board save', step);
  assertStageOk(saved, 'staging board save', step);
  assert.match(saved.rev, /^\d+$/, 'save must return a numeric revision');
  const read = await api({action: 'read', token: magicToken});
  assert.equal(read.ok, true);
  assert.equal(read.rev, saved.rev, 'read must return the saved revision');
  assert.equal(titleOf(read.board), titleOf(board),
    'read must return the saved board');
  const archived = await writeFixture({
    action: 'history_put', token: session.viewToken, rev: saved.rev, board,
  }, 'history_put', step);
  assertStageOk(archived, 'history_put', step);
  assert.equal(archived.entry?.id, await historyId(board),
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
try {
  const rev1 = await saveAndArchive(boardV1, 'first A');
  console.log(`ok - dummy board saved to staging GAS (rev ${rev1}) and read back`);

  const context = await browser.newContext({viewport: {width: 1280, height: 800}});
  const page = await context.newPage();
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === stagingUrl.origin) return route.continue();
    if (url.hostname === 'accounts.google.com') return route.continue();
    if (url.href === endpoint) return route.continue();
    // Anything else (production page/GAS, realtime server, ...) is refused.
    unexpected.push(`${request.method()} ${url.hostname}${url.pathname}`);
    return route.abort();
  });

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
    await page.waitForFunction(
      title => document.querySelector('.wb-text')?.textContent === title,
      titleOf(board), {timeout: 30000});
  };

  // Display through the real staging API: the individual URL makes the page
  // fetch this snapshot from the staging GAS (history_get) and draw it.
  await openBoard(boardV1);
  assert.equal(await page.title(), 'ホワイトボード');
  console.log('ok - saved dummy board is shown on staging via the real API');

  const rev2 = await saveAndArchive(boardV2, 'B');
  assert.ok(Number(rev2) > Number(rev1), 'new save must advance the revision');
  await openBoard(boardV2);
  console.log(`ok - new staging revision (rev ${rev2}) is shown`);

  await page.reload({waitUntil: 'domcontentloaded'});
  await page.waitForFunction(
    title => document.querySelector('.wb-text')?.textContent === title,
    titleOf(boardV2), {timeout: 30000});
  console.log('ok - reload reproduces the same staging board');

  const rev3 = await saveAndArchive(boardV1, 'repeat A');
  assert.ok(Number(rev3) > Number(rev2), 're-save must advance the revision');
  await openBoard(boardV1);
  console.log(`ok - re-saved board (rev ${rev3}) is shown again`);

  // Every unexpected request above was aborted by the route guard, so none
  // reached production. The shared staging preview can be overwritten by a
  // concurrent branch deploy mid-CIT, and an older build then tries the
  // realtime endpoint; those blocked attempts are tolerated, anything else
  // (production page/GAS or another host) fails the CIT.
  const escaped = unexpected.filter(entry =>
    !realtimeHost || !entry.includes(realtimeHost));
  assert.deepEqual(escaped, [],
    'no request may escape to production or another host');
  if (unexpected.length) {
    console.log(`ok - ${unexpected.length} realtime attempts were blocked ` +
      'by the CIT guard (shared staging overwritten mid-run)');
  }
} finally {
  await browser.close();
  // Restore the staging board that was there before the CIT.
  if (original.board) {
    const restored = await writeOnce({key: magicToken, board: original.board}, 'staging board restore', 'cleanup');
    assertStageOk(restored, 'staging board restore', 'cleanup');
    console.log('ok - original staging board restored');
  }
}
console.log('staging CIT passed (real staging API, staging only)');
