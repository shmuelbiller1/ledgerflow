# Agent #20 — SEC-2a: wrong-object / cross-workspace matrix (first slice)

**Date:** 2026-12-01. **Application revision:** `1847d0f235ba90f886229a6558d43aac156f1084` (current `main`).
**Status:** SEC-2 remains **[~] in progress**. This slice proves six cases on the surfaces S-8 did not
cover; it does not complete SEC-2. No server, money, migration or baseline change is made by this PR.

## Method

Disposable local PostgreSQL 17.7 (`lf_agent20_test`, 80 migrations, RLS passing) with two workspaces
(A: owner/bookkeeper/viewer; B: owner only), real HTTP through `createApp()`, and independent
database reads before/after every refused operation. Each case has a permitted positive control
(the same actor succeeding in their own workspace) and denied controls (cross-workspace ID,
non-member workspace path, wrong role, API key). Refusals must leave the target workspace's
`transactions`, `auditLogs` and `outboxEvents` counts unchanged where money could move.

Test file: `src/tests/security-sec2-cross-workspace.test.ts` — **6 passed; 0 failed; 0 skipped**.

## Results (all NOT_REPRODUCED — the forbidden operation was refused)

| # | Forbidden operation | Paths tested | Result |
|---|---|---|---|
| 1 | Delete B's attachment (`documents` row) from A | Legacy `DELETE /workspaces/:wsA/attachments/:id`, command `document.remove`, API key, viewer deleting another member's file | Refused (404/403); B row intact; owner deleting own file succeeds (200) |
| 2 | Write off B's invoice from A | Legacy `POST /workspaces/:wsA/invoices/:id/write-off`, command `invoice.writeoff`; bookkeeper in own workspace | Refused; B invoice/ledger/audit/outbox unchanged; owner writing off own invoice succeeds and settles it |
| 3 | List/delete B's journal template from A | `GET/DELETE /workspaces/:ws/journal-templates` | Refused; B template intact; owner deleting own template succeeds |
| 4 | Read/accept B's sandbox draft from A; assistant token on wrong sandbox | Person router (`GET`, `POST accept`), assistant router (`GET /sandboxes/:id`), API-key list | Refused (404/403); assistant token reads own sandbox (200), refused for another (403 `ASSISTANT_SANDBOX_MISMATCH`); B owner reads own sandbox (200); B sandbox row, audit and outbox counts unchanged by independent reads |
| 5 | Read/export B's AI memory from A; write memory into B via command | `GET /workspaces/:ws/sandboxes/memory` and `/memory/export`; commands `assistant.setmemory` (cross envelope + API key) and `assistant.forgetmemory` (non-member envelope) | Refused (403); B marker never in response; A owner reads and exports own memory (200), setmemory persists a verified `memorySettings` row; B owner forgetmemory deletes exactly their own rows; B message count unchanged across refusals |
| 6 | Direct SQL as browser `authenticated` role with A claims | `SELECT`/`INSERT` on `public.documents` for B | 0 B rows visible; cross-tenant insert fails `42501`; A rows visible |

Why these hold (source, for the reviewer): `document.remove` and `document.save` compare the stored
row's `workspaceId` to the invocation workspace inside the transaction; `badDebtService.prepare`
loads the invoice and requires `invoice.workspaceId === input.workspaceId` before posting;
`journaltemplate.remove` checks the stored template's workspace and kind; sandbox reads require
`ownsOpenSandbox(id, workspaceId, personId)` plus live membership; memory reads name both
workspace and person and refuse API keys. The tests above prove the HTTP behaviour, not just the
source shape.

## Reviewed-coverage associations

`docs/security/authz-reviewed-coverage.json` now records 9 manually reviewed entries (5 commands,
4 routes) pinned to this test file, its assertions and revision `1847d0f…`. Each pin states only
what the test actually asserts (the memory command pins describe command-envelope refusals and
positive controls, not the GET routes). The SEC-1 gate fails if any of those entries' source,
policy or metadata changes, until a reviewer re-checks them.

### Re-review: `document.remove` after #1094 (revision `c98dfb9…`)

#1094 (PR-027) changed `src/server/commands/attachments.ts`: `document.save`'s **preview** now 404s
when the stored document belongs to another workspace. A command fingerprint covers the whole owning
file, so the `document.remove` pin went stale and the SEC-1 gate turned `main` red. Re-checked:
`documentRemoveCommand` (handler, preview, `checkRemoval`), `mayRemoveAttachment`, its roles and
API-key metadata are unchanged, and `document.remove` is not `selfCommitting`, so the new PR-023 executor
branch from the same PR does not apply to it. `security-sec2-cross-workspace.test.ts` ran against a fresh
PostgreSQL 17.7 with all migrations: **6 passed, 0 failed**, including the attachments case. The pin's
assertions still hold as written. Only `fingerprint` and `reviewedAtRevision` changed.

## Inventory regeneration

`docs/security/authz-inventory.json` was regenerated (entries only; `runtimeRoutes` preserved)
because `main` advanced after SEC-1: 1,224 entries before and after, 0 added, 0 removed,
61 supplemental fingerprints changed (owning source files changed on `main`), 399 runtime routes
unchanged. `sourceRevision` updated to `1847d0f…`. All 9 new coverage pins verified unchanged
by the regeneration. SEC-1 gate: **12 passed**.

## What remains open in SEC-2

Payments/bank-line/journal-entry paths beyond S-8/S-38/S-39 and the odoo-gap suites; browser
database functions beyond the `documents` RLS case; AI read-tool paths for cross-workspace record
IDs; parent-child cases where a parent permission is reused on a child owned by another member
(e.g. invoice parent vs payment child, document link targets); and the full SEC-3 stored-record
workspace-resolution audit. Each needs its own actor/target/path matrix with the same
positive/negative/independent-read discipline. No finding here is claimed externally reproduced;
no production data was used.
