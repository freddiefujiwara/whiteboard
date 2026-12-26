# History/mutation browser parity (local synthetic)

The new cases extend the existing witnessed daemon/GAS/browser CIT, rather than replacing real mutation coverage with client mocks. Existing pinned source and environment requirements remain unchanged. No real endpoints, keys or data are used.

| Retired browser case | Equivalent witnessed coverage |
|---|---|
| 24 reload/history arrows/back-forward | New history parity case: exact URL, pinned selection, unchanged head, navigation and reload |
| 25 two browsers, historical pin follows no new publication | New history parity case: independent screen, manually return to tail |
| 26 individual URL opens without write | New history parity case: separate authenticated browser, unchanged canonical tail |
| 27 post/preview/distribution/fallback | Existing witnessed outage publish replay plus new post/edit validity and preview |
| 30 shared picker 7-record jump/scroll/cancel/local navigation | New history parity case: ordered thumbnails, a11y, mobile geometry, cancel, 2-screen shared selection, fresh latest, local-only offline nav |
| 33 post from edited JSON creates new ID | New post/edit parity case, old stable record preserved |
| 34 historical same-ID edit | New post/edit parity case, version increases, order/tail preserved |
| 35 natural inline PC/touch layout/pixels/input | New post/edit parity case: original assertions for color, border, font, scale, pixels, IME, multiline |
| 36 blur commits same historical ID | New post/edit parity case: two screens, same ID/version/order unchanged tail |
| 37 latest edit preserving same ID and later publications | New latest edit case: single record, stable URL, next publication and local arrows |
| 38 unregistered latest legacy prepare | Retired impossible state: new latest always in canonical journal, legacy prepare action refused |
| 39 deleted latest legacy restore | Retired operation: tombstone persists; legacy restore and same-ID resurrection refused, direct deleted URL empty |
| 40 network cut/local draft/reload | New exact CAS persistence case: same op retained across failed mutation and fully offline negotiation, replay once after reconnect; second concurrent edit blocked rather than chain unconfirmed writes |
| 41 conflict and old discard | New exact CAS persistence case: other writer confirmed, draft retained across reload, retry disabled and no silent deletion/overwrite; old discard intentionally absent |
| 42 projection divergence after accepted edit | New delayed GAS projection case: independent witness receipt authoritative, reload unchanged, GAS legacy conflicting write refused, exact projection confirmed after recovery |
| 43 deletion/preceding tail/no resurrection | New latest edit case: cancel/confirm UI, tombstone and stale API denial; existing witnessed deletion to empty |
| 44 deleted latest yields edited preceding record with original URL | New latest edit case: prior edited record becomes tail and independent direct URL resolves edited text |
| 45 insert keeps separate live pointer | Unified ordered-tail behavior intentionally replaces old separate live pointer: insert appends stable records, pinned earlier viewer remains pinned, arrow progression and checkbox insert verified |

The browser binary was unavailable in the current environment, so browser results are **not yet verified**. Syntax, unchanged local unit/coverage gate, and explicit mapping document the pending CI verification.
