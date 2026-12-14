# SEC-2g — consignment movement supplier authority

AI #4 author evidence; needs independent audit. Session date: 4 December 2026
(supplied session date, not publication chronology).

## REPRODUCED_LOCAL → fixed locally

`inventory.consignmentmove` resolved an active supplier-owned location in the
requested workspace and checked the inventory item's workspace, but trusted the
location's saved `consignment.vendorId`. It never read that supplier during the
movement transaction. A stale, imported or otherwise inconsistent mark could
therefore create a local stock ownership row naming a missing or foreign supplier.
This is an integrity/authority gap, **not evidence that the foreign supplier row
was modified or its private fields were read**. The usual dimension-mark creation
path already checks suppliers; that prior check does not authorize all later uses.

Before the fix, the new real HTTP/ES256/PostgreSQL suite had **3 passes / 3 failures**:
foreign, missing, and moved-to-B suppliers all returned **200**, not 404. The
response included the attempted ownership marker. The saved location and supplier
state were deliberately prepared as test fixtures; no claim is made that all those
states can be created through an ordinary user's mark-editing screen.

`consignmentMoveInTransaction` now reads `vendors/{vendorId}` through the existing
transaction before reading holdings/writing movements or audit. It returns a
non-disclosing 404 unless the supplier exists in the same workspace. This applies
to both receive and return, and does not alter posting calculations or introduce a
second stock workflow. The source change is seven lines, including comments.

## Persisted matrix

`src/tests/security-sec2g-consignment-postgres.test.ts` uses the production app,
actual ES256 claims, and an independent raw `pg.Client`, with disposable A/B books.

| Case | Result and independent control |
| --- | --- |
| Bookkeeper receives 20 then returns 4 | 2 supplier-owned stock moves, 16 units held, owned inventory still 0, no GL or account/numbering/outbox/notification changes |
| Foreign item / foreign location | 404 / 400; both books, stock, audit and all observed side-effect collections unchanged |
| Viewer / owner A with B envelope / unsigned | 403 / 403 / 401; unchanged raw snapshots |
| Foreign, missing or moved supplier (3 tests) | Both receive and return 404, no foreign supplier name, both books unchanged; restored local supplier allows exactly one receive |
| Closed period / service item | `PERIOD_LOCKED` 400 / invalid movement 400, no partial write; restored physical item and open period permit accountant |
| Two concurrent return requests for 15 of 20 held | One 200 / one 409; exactly one return move and one new audit, remaining 5, no GL or owned-stock mutation |

Snapshots include workspace rows and inventory, locations, vendors, stockMoves,
transactions, chartAccounts, auditLogs, outboxEvents, notifications,
numberingSeries, idempotencyKeys, periodBalances and repostQueue for **both** books.
The concurrent-return test starts real HTTP requests together; unlike the SEC-2f
binding barrier it does **not** force all possible transaction orderings.

## Figures and verification

The unchanged stock rule is `20 received − 4 returned = 16 supplier-owned units`;
owned quantity remains 0. Competing 15-unit returns must leave `20 − 15 = 5`, never
−10. All movement `valueCents` / `unitCostCents` are 0, irrespective of the supplier's
quoted unit cost: receiving/returning unsold supplier stock posts zero debits and
zero credits. This is not a sale or settlement/FX test. Existing BF-05 EUR/JPY/KWD
worked lifecycle, accrual, variance, FX and migration tests are also run to catch
regressions; no independent accounting certification is claimed.

No migration, table, column, RLS policy, browser privilege, route or command metadata
changes. There is no separate legacy consignment movement handler; the command's
existing service is shared. Flo disallows `inventory.consignmentmove` in
`sandboxStepCommands`, so this evidence does not claim an assistant acceptance path.

## Independent review required

Review the new transaction read against the existing `dimensions.checkConsignee`
supplier validation, transaction retry/dependency semantics and the stock audit
write ordering. Verify no partial stock/audit/outbox state on denial, local controls
and the zero-GL invariant. Inspect source and assertions, not just green statuses.
Hosted deployment verification and the rest of SEC-1/SEC-2 remain open.

## Author validation

- Final combined SEC-2f + SEC-2g + BF-05 lifecycle + authority-at-commit:
  **37 pass / 0 fail / 0 skipped each USD, JPY, KWD**, Pacific/Auckland.
- Authorization inventory + untested ratchet + SEC-13(e) live command-authority
  tests: **27 pass / 0 fail / 0 skipped**. No inventory metadata changed.
- TypeScript, touched ESLint and diff check pass. Full GitHub CI and independent
  review remain required after delivery of this additional complete task.
- Impact atlas at bab6a040: service → inventoryFlow command → inventory barrel →
  command registry / inventory route + BF-05 tests; no open-PR file overlap.
  New suite dependencies traced directly; no claim that a HEAD index included it.
