# Agent #20 — SEC-2b: money routes, journal accounts, AI read tools, RLS beyond `documents`

**Date:** 2026-12-01. **Application revision:** `c98dfb9cb619fda9ea5dd1ea302140a59a5c8a65` (current `main`,
includes the merged #1094 safeFetch fix and #1097 batch 6).
**Status:** SEC-2 remains **[~] in progress**. This slice extends SEC-2a (`docs/security/sec2a-cross-workspace.md`)
to the money doors S-8/S-38/S-39 probed only through commands, plus the AI read-tool surface and the two
remaining RLS tables. No server, money, migration or baseline change is made by this PR.

## Method

Same discipline as SEC-2a: disposable local PostgreSQL (`lf_agent20_test`), two workspaces, real HTTP
through `createApp()`, a shared harness (`src/tests/helpers/secHarness.ts`), permitted positive controls,
and independent database reads (`payments`, `transactions`, `auditLogs`, `outboxEvents` counts plus
deep row compares) bracketing every refused money operation.

Test file: `src/tests/security-sec2b-money-ai-read.test.ts` — **6 passed; 0 failed; 0 skipped**.
Combined with SEC-2a + S-8/S-38/S-39 + odoo-gap suites: **27 passed; 0 failed; 0 skipped**.

## Results

| # | Forbidden operation | Doors tested | Result |
|---|---|---|---|
| 1 | Pay B from A through the legacy route | `POST /api/v1/payments`: B envelope; B invoice allocated inside A envelope; viewer | NOT_REPRODUCED — refused; B rows/audit/outbox unchanged; own invoice payment succeeds and settles it |
| 2 | Apply/void B's payment from A | `POST /api/v1/payments/:id/apply`, `/:id/void` with B payment id under A envelope | NOT_REPRODUCED — 404 with B payment row deep-equal unchanged; own apply then void succeed (paid cents verified by reads) |
| 3 | Credits/deposits on B | `credits/apply` (B envelope; A's own usable credit aimed at B invoice → 404 naming the invoice rule), `credits/auto-apply` (B envelope), `deposits` (schema-valid B envelope with B payment ids) | NOT_REPRODUCED — refused; B unchanged; positive controls: own credit applies to own invoice (remaining verified), own undeposited payment deposits (depositTransactionId verified) |
| 4 | Post a journal through B's accounts | `journal.create` command and legacy `POST /api/v1/transactions`, owner and bookkeeper, balanced lines on B AR/cash | NOT_REPRODUCED — nothing posts; A `transactions`/`auditLogs`/`outboxEvents` and B counts all unchanged; **but see the finding below** |
| 5 | AI read tools crossing workspaces | Sandbox `get_record`/`search_records` (person router + assistant token), records route with B invoice id, B workspace path addressing A's sandbox | NOT_REPRODUCED — B id 404 with no B content in the answer; B secret name matches nothing; own ids answer 200; no writes |
| 6 | Browser SQL on the remaining tables | `authenticated` role, A claims: `public.payments`, `public."bankLines"` | NOT_REPRODUCED — fixtures verified to exist in B first (independent reads), then 0 B rows visible as the browser role; forged cross-tenant insert `42501`; A rows visible |

## Finding (owner action, not patched — `src/server` is AI #1's lane)

**Journal line accounts from another workspace are answered as HTTP 500, not a 4xx refusal.**
`journal.create` (and the legacy `POST /api/v1/transactions` route) refuses a balanced entry whose
lines name Tenant B's accounts — `TransactionValidator` step 4 throws
`PostingInputError('… does not belong to authorized workspace.')`, nothing is written — but
`PostingInputError` carries no `status` and `reason: 'INVALID_INPUT'`, so `errorOutcome`
(`src/server/utils/commandExecutor.ts`) maps it to `500 "An internal server error occurred."`,
and the legacy route's prepare-catch does the same (`crudRoutes.ts` explicitly comments the
500-masking). Suggested owner fix: map `PostingInputError` with `INVALID_INPUT` to 400 (or
403 for the ownership case) in `errorOutcome` and the legacy prepare-catch. The regression
test pins the security property (no post, no writes, B account ids not echoed) and states
the 500 expectation in a comment so a status remap is a conscious test change. Not a leak:
no Tenant B data is returned, and the answer is masked.

## Reviewed-coverage associations

`docs/security/authz-reviewed-coverage.json` grew from 9 to 22 pins: the six legacy payment routes,
the legacy transactions POST route, `journal.create`, `payment.receive`/`apply`/`void`, and the two
sandbox tool routes, each stating only what the test asserts. The inventory was regenerated for
revision `c98dfb9…` (1,232 entries before/after, 0 added/removed, 59 supplemental fingerprints
updated from the #1094/#1097 review-fix commits, 399 runtime routes unchanged); all 22 pins
verified stable against the regeneration. SEC-1 gate: **12 passed**.

## What remains open in SEC-2

Browser database functions on collections beyond `documents`/`payments`/`bankLines` (RLS), the
`lf_sandbox` role on those tables (S-8 covers it for its fixture set), AI *proposal* paths on
foreign IDs (sandbox drafts that reference other workspaces' records on accept), payroll/pay-run
legacy routes (`/payout-run`), and the full SEC-3 stored-record workspace-resolution audit.
No finding here is claimed externally reproduced; no production data was used.
