# Unified whiteboard staging screen (isolated preview)

This screen uses the existing Fabric canvas renderer and Board JSON v1
validator. It is not imported or produced by the normal Whiteboard build.
It is not yet a replacement for the production viewer/post entry points.

## Local synthetic smoke test

Use reviewed checkouts of the merged distribution and GAS adapters. The
fixture pins their exact source hashes, executes GAS code only in a VM with
synthetic Drive/Properties/LockService, and starts the real local daemon.
No external service, real credential, real board or deployment is involved.

```sh
export UNIFIED_STAGE_OUT=/tmp/whiteboard-test/unified-stage
npm run build:unified-stage
export WHITEBOARD_DOTFILES_CHECKOUT=/absolute/path/to/dotfiles
export WHITEBOARD_GAS_ADAPTER_CHECKOUT=/absolute/path/to/whiteboard-gas
npm run test:unified-stage-cit
```

Playwright must have Chromium installed. An explicit
`CHROMIUM_EXECUTABLE_PATH` can select an already installed compatible browser.
The browser test creates the loopback HTTP server and same-origin proxies
automatically, serves the stage bundle and tests two independent screens.

## Real staging installation (operator only, not automatic)

The explicit stage build writes only to an absolute external folder named
`unified-stage`. Deploy its assets to an isolated HTTPS `/unified-stage/`
route, **not** the production whiteboard or shared legacy staging directory.
Supply a reviewed `config.js` alongside the bundle:

```js
window.WHITEBOARD_UNIFIED_STAGE = {
  mode: 'staging-isolated',
  generation: '<verified dedicated 64-hex generation>',
  distributionUrl: '<verified stage-only distributor endpoint>',
  gasUrl: '<verified stage-only Apps Script deployment endpoint>',
  gasTimeoutMs: 90000 // optional; 5,000–90,000 milliseconds, stage only
};
```

No writer key, owner claim, magic key or viewer token belongs in this file.
The user supplies the stage-scoped viewer token on the connection screen.
It persists only in sessionStorage for reload. The page has a no-referrer
policy. Normal production build cannot generate this route. The operator
must independently verify the CORS/reverse proxy, exact stage endpoints,
exclusive writer claim, initial migration snapshot and authorization before
making the route reachable. The dedicated real GAS smoke observed a read of approximately 49 seconds.
The stage GAS deadline defaults to 90 seconds; the distributor retains its
5-second deadline. During a long GAS wait the client probes the distributor
with the same operation ID and CAS base and cancels the losing request when
recovery is confirmed. A canceled request may have reached GAS, so the
original durable operation is always retained until verified acknowledgement.
The draft status is visible immediately after local durable storage. Background
read polling is coalesced and canceled before an edit, so a slow GAS read
cannot delay the initial local write; accepted or ambiguous write attempts
retain their exact operation identity.

The stage screen has one ordered history. New posts append, text or JSON
edits retain the selected stable ID in the URL, and deletion removes exactly
the selected ID (including the last one). Local footer arrows only navigate
that browser; shared arrows send an ephemeral display command, not a
publication or a change of latest. New posts follow the tail when the viewer
is on the latest page; earlier selection stays pinned. Pending fallback
operations are clearly labelled; the main canvas shows only confirmed
records. A pending operation is stored durably in localStorage and replayed
with the identical operation ID and compare-and-swap base. Native Web Locks
are required; unsupported browsers refuse activation. No automatic rebase
or deletion of conflicting work is allowed.

Legacy Google login, magic-link management, PPT export and production
navigation remain in the existing UI and are not activated by this test
screen. A production cutover is a separate review and migration.

## Normal-screen transport integration (prepared, not an activation)

The normal `/whiteboard/` and `/whiteboard/post/` entries negotiate the authenticated
`transport_mode` contract with the GAS authority and distribution endpoint.
An explicit agreement on legacy scope selects the existing controller; an
explicit verified unified generation selects the journal controller. In unified
mode, an unavailable distributor may use the confirmed GAS authority. Frozen,
malformed, rejected, mismatched or unknown modes do not permit writes.

A previously authenticated legacy scope may restore device-local boards and
drafts on a network outage. That local-only controller makes no legacy RPC or
SSE connection until both endpoints have confirmed legacy mode again. A new
unified proof instead reloads the page and preserves the old drafts without
replaying them. A previously recorded unified generation cannot downgrade.

Operational readiness is separate: provision and verify the intended
viewer-role scope on both endpoints while they still serve **legacy** mode;
do not deploy dependent normal pages into an unverified environment. The
production writer and the migration/activation remain separate work and are
not enabled by this frontend.

CI includes the existing legacy browser E2E suite and
`npm run test:unified-production-cit`: pinned reviewed distributor and GAS
adapter code runs with synthetic data on loopback, exercised by two browser
contexts and the normal frontend bundle. This is **not** real production
activation or a test of an independent production commit witness.
