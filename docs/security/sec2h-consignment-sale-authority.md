# SEC-2h — live supplier authority for consignment sales

AI #4 author evidence. Session date: 4 December 2026 (supplied session date, not
publication chronology). Continues SEC-1/SEC-2 after maintainer-merged #1326;
this is not independent certification of the whole security matrix.

## Contract and reproduction

Authoritative owner: `prepareStockMoves` in
`src/server/services/cogsStockService.ts`, called inside the existing ledger
commit transaction. Producer: invoice planning reads the stored location's
supplier mark and produces consigned COGS/accrued-liability entries. Consumers:
stock history, owned inventory, GL, invoice reports and supplier settlement.

At pre-fix revision `1dead866`, a legitimate receipt was followed by deleting,
moving to B, or clearing the supplier's workspace. Both `invoice.create` and
legacy `/documents/invoices/:id/post` then returned **200** and posted a new
liability. The first valid fixture run had **6 failures / 1 passing reversal
control**. Initial fixture work first exposed a missing cash-account setup;
that unrelated 400 was corrected before recording the six 200 regressions.

This is **REPRODUCED_LOCAL** ownership/liability integrity failure. It does not
prove that a foreign vendor row was read/disclosed/modified, nor that the normal
location editor can create a foreign mark. Its creation check is not continuing
authority over a supplier that later moves or disappears.

The service now batch-reads distinct suppliers of **new sale** moves in the same
transaction. Missing or non-local parents cause a generic 404 before any ledger,
stock, invoice, account, numbering, audit or outbox commit. No second posting or
permission system was introduced. Receive/return's existing supplier check from
#1326 remains unchanged. New accrual calculations, currencies and account roles
are unchanged.

Historical sale reversals still use the original recorded ownership and remain
subject to existing same-workspace/original-entry/replay controls. Deleting a
supplier must not trap the earlier sale's reversal. A repost that accrues a new
sale is still checked; the exemption is not blanket permission for new entries.

## Real-boundary matrix (11 tests)

`src/tests/security-sec2h-consignment-sales-postgres.test.ts` uses production
Express routes, real ES256 JWTs and a migrated disposable PostgreSQL 17.6 database.
An independent `pg.Client`, not the response or application cache, reads state.

- 6 cases: missing, foreign and unscoped suppliers × command/legacy posting;
  404 and unchanged both-books snapshots; restoring the same supplier locally
  permits the identical invoice and exact expected journal/stock figures.
- 2 cases: command/legacy viewer, foreign workspace envelope and no sign-in;
  403/403/401, unchanged state; local accountant control succeeds.
- Sandbox: supplier moves to B after legitimate draft; accept returns
  `review-changed`, no accepted IDs, failed step and unchanged live state.
  Restoration, fresh review and explicit recheck then accept the sale.
- Concurrent distinct command/legacy invoices against 10 remaining units:
  one 200, one 409; exactly 1 invoice, 2 journals, 1 stock move; 4 held units,
  owned inventory unchanged. Requests run together; this is not a claim to
  force every possible transaction interleaving.
- Void: earlier valid sale, supplier deleted, then void; 4 persisted journals
  (2 originals and 2 reversals), all account net sums zero, stock restored to 20,
  owned inventory still zero.

Snapshots cover workspace rows, the specific supplier even when unscoped,
remembered decisions and both workspaces' customers/vendors/inventory/locations,
stockMoves, invoices, transactions, accounts, audit, outbox, notifications,
numbering, idempotency, periodBalances/repostQueue, payments and allocations.

The documents router's real pre-auth PDF limiter initially refused the repeated
fixture's 11th request with 429. Each disposable legacy-route fixture now uses
one unique **actual loopback socket source address** shared by its own requests.
No forwarded-header spoofing, reset, raised limit or production limiter bypass.
Unsigned controls send the normal custom client header so they reach sign-in
rather than merely testing CSRF refusal.

## Hand-worked figures

6 × 3500 book minor = 21000 receivable/revenue; 6 × 2200 = 13200 COGS/accrued
liability. Cash and owned Inventory are unchanged. Each journal sums to zero.

| Books | Dr A/R / Cr Revenue | Dr COGS / Cr Accrued |
| --- | --- | --- |
| USD | +210.00 / −210.00 | +132.00 / −132.00 |
| JPY | +21000 / −21000 | +13200 / −13200 |
| KWD | +21.000 / −21.000 | +13.200 / −13.200 |

Physical controls: 20−6=14 supplier-owned units; competing six-unit sales with
10 available must leave 4, never −2. Void restores 14+6=20. No FX is guessed.
Existing BF-05 FX, sale-time accrual, settlement-variance and migration tests are
retained as neighbors, not replaced with this fixture.

## Verification and limitations

- New suite + SEC-2g + existing BF-05 lifecycle: **28 pass / 0 fail / 0 skipped
  each USD, JPY, KWD**, Pacific/Auckland.
- Invoice COGS, journal reversal, stock history and authority-at-commit: **28 pass**.
- Inventory / untested ratchet: **19 pass**; only 1 related-test navigation list
  refreshed, no policy/fingerprint/source pin/manual-coverage promotion.
- Types and touched ESLint pass. No migration, schema, RLS or browser privilege
  change. Hosted deployment, official tax validation and the broader SEC audit
  remain unverified. Full CI and independent review are still required.
- Impact atlas at `1dead866`: stock owner → shared ledger commit → invoice command,
  legacy document route, sandbox replay, stock/report consumers; existing reversal
  validation inspected before preserving the historical path.

Open #1340/#1339/#1338 overlap only the inventory file; this batch refreshes one
related-test hint with metadata-preserving assertions. No shared stock-service
or new-suite overlap was found. Independent reviewer must inspect the new live
supplier read, original-entry reversal authority, all changed call paths and
both-books/no-partial-write assertions, not merely green CI.
