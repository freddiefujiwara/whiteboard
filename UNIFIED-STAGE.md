# Unified whiteboard transport

The separate staging preview has been retired. The normal viewer and post entries are the only application UI. Shared staging verification is read-only; synthetic loopback integration tests exercise writes, fallback and recovery.

## Normal-screen transport integration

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
