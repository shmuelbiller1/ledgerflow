# PR #2148 — working review log

**Branch:** `arena/0e6ec153-ledgerflow`  
**Base:** `2783561aa40124c565256680e79c8f1e0f1cc061`  
**HEAD at the start of this continuation:** `eb431ab59132b5f574a48ffd058dba3cc9daaa90`  
**State:** open PR; remediation is being checkpointed on this branch. This is a review/work log, not a merge approval.

## How to use this log

Update the status after each verification or edit. “Focused pass” means only the named suites ran; it does not mean the PR is ready to merge. Keep unsuccessful attempts and their reasons below so they are not repeated by mistake.

## Review queue

| Review item | Current status | Next check |
|---|---|---|
| Digest pagination / ineligible backlog (`5110479131`, `5110614936`) | Pagination, per-workspace scan cursors, retry state, and delivery recovery are implemented. Focused digest suites passed, but chronological SQL keyset handling and stored-retry retention still need regression coverage. | Add PostgreSQL coverage for valid non-ISO timestamp ordering and invalid-page boundaries; preserve stored retries when a later workspace is processed. |
| Digest temporary workspace failure (`5110509371`, `5110614929`) | Retry records and delivery intents are present. Focused recovery tests passed, including a real PostgreSQL workspace-read failure. | Verify stored retries survive subsequent runs without duplicating an already-sent digest. |
| Payout recovery on non-2xx (`5110479138`, `5110614891`) | Solved in focused verification: dialog accepts a shaped `ServerCommandError.body`; route and component tests cover 409/422/502 and related outcomes. Latest run: 49/49 passed. | Keep malformed-body and retry behavior covered in the final full run. |
| Notification membership fixture (`5110614878`) | Stricter membership rule and stale-role test changes are present. | Confirm the focused notification suite remains green after later edits. |
| Platform admin directory relocation (`5110614881`) | File moved to `src/areas/platform/server/platformAdminDirectory.ts`; imports changed. | Run the change-scope check and verify no old-path imports remain. |
| Settings commit-time authorization (`5110614885`) | Owner/admin check was moved into command authorization and tests were added. | Re-check the refreshed-context path, including replay and revocation. |
| Missing workspace response (`5110614898`) | Route handling and a focused test are present. | Confirm the response is 403, not 500, for missing and foreign workspaces. |
| Error signature labels (`5110614904`) | Locale IDs and Hebrew/Spanish entries were added. | Check both English and translated labels at the consumer boundary. |
| Anonymous telemetry source (`5110614909`) | `anonymous_frontend` handling was changed and tests updated. | Verify returned groups and email source values. |
| Bulk replay target validation (`5110614914`) | Collection validation was moved ahead of replay-target reads. | Test invalid collections cannot reveal record existence; run replay authorization tests. |
| Bulk preparation transaction propagation (`5110614923`) | `options.transaction` support was added in part of the bulk path. | Trace `readLegacyBulkReplay` and `prepareDocumentRequest`; pass the active transaction through every preparation refresh. |
| Maintenance isolation (`5110614946`) | Stage selector and isolation test changes are present. | Run the focused PostgreSQL test and ensure sandbox housekeeping is not invoked by this test. |

## Additional audit items still open

- SEC-1: completed. All 142 stale reviewed associations, 12 additional inventory-only fingerprint drifts, and two new SQL definitions have individual dispositions in `docs/security/sec1-stale-record-review.json`. The named pin review/acceptance workflow regenerated the inventory; `src/tests/authz-inventory.test.ts` passes 13/13 (`/tmp/lf-sec1-final.log`).
- Waiting grants: confirmed by the route regression and the complete PostgreSQL suite (16/16). A recorded waiting grant may still be claimed after its original administrator is revoked; this is intentional, while listing/cancellation requires the replacement administrator.
- Emergency grants: confirmed at both route and direct service boundaries. `approveEmergencyGrant` calls `assertPlatformAdminAuthority` inside its transaction; the revoked-approver service regression passes 3/3 (`/tmp/lf-final-emergency.log`).
- Suspension fixtures: the E3 and API-key fixtures now provision and clean up the current-directory administrator required by the existing authority check. Product authorization code is unchanged; final focused suspension run passes 6/6. The separate actor-metadata compatibility audit item remains open.
- Membership responses: the canonical roster regression now expects the effective roster (including the implicit owner), while message envelopes and replay checks remain intact. The focused workspace run passes 20/20 (`/tmp/lf-final-workspace.log`).
- Stock/cogs identity projection, admin-directory fallback, and the other review-queue items remain subject to their named follow-up checks; this log is not a merge approval.

## Verification already recorded

Final continuation runs (in addition to the earlier evidence below):

- SEC-1 inventory gate: 13/13 (`/tmp/lf-sec1-final.log`); TypeScript `npm run lint:types` passed (`/tmp/lf-types-final-precheck.log`).
- Digest signed-in-user coverage: 8/8 (`/tmp/lf-final-digest.log`); revoked-approver emergency service: 3/3 (`/tmp/lf-final-emergency.log`).
- Waiting-access PostgreSQL: 16/16 (`/tmp/lf-final-waiting.log`); suspension fixtures: 6/6 (`/tmp/lf-final-suspension.log`).
- SQL surface/catalog checks: 8/8 (`/tmp/lf-final-sql.log`); workspace membership/commands: 20/20 (`/tmp/lf-final-workspace.log`).
- Final guard-heavy SEC-1 run: 85/85 (`/tmp/lf-sec1-guard-final.log`); related follow-up: 406/406 and additional inventory-owner suites: 73/73 (`/tmp/lf-sec1-related-tests-remaining-final.log`, `/tmp/lf-sec1-additional-inventory-tests.log`).

These results are evidence for the named run only, not a substitute for the final full checks:

- Latest payout run: 49/49 passed (`/tmp/lf-payout-current-review.log`).
- Latest notification/error-digest run: 23 tests, 22 passed / 1 skipped (`/tmp/lf-notification-error-current-review.log`).
- Latest authorization/settings/transaction run: 45/45 passed (`/tmp/lf-auth-current-review.log`).
- Latest real-PostgreSQL digest run (including the existing pagination and workspace-retry tests): 21/21 passed (`/tmp/lf-digest-baseline-current2.log`). The first attempt without a database password failed during fixture setup and is not a product result (`/tmp/lf-digest-baseline-current.log`).
- Focused no-DB review run: 91 tests, 90 passed / 1 skipped (`/tmp/lf-review-focused-nodb-current.log`).
- Focused PostgreSQL review run: 41/41 (`/tmp/lf-review-focused-db-current.log`).
- Digest malformed-read work: PostgreSQL 21/21 and no-DB recovery 10/10 (`/tmp/lf-notification-after-malformed1.log`, `/tmp/lf-digest-recovery-after-malformed1.log`).
- Waiting grants: PostgreSQL 15/15; grant/admin no-DB 20 passed (`/tmp/lf-waiting-after3.log`, `/tmp/lf-grant-admin-after2.log`).
- SEC-1 classifier rerun exited 0: 1,309 coverage entries, 1,647 discovered surfaces, 1,645 inventory entries, 142 stale records (`/tmp/lf-sec1-current-classify-latest.log`). This was read-only; no pins were regenerated or accepted.

## Failed or incomplete attempts to avoid repeating

- A full `npm test` run was intentionally stopped and is incomplete; do not cite it as verification.
- An earlier security run failed with FX 503; it was historical, not a current result.
- An identity-flow aggregate assertion was wrong; use the corrected per-transaction counts in `/tmp/lf-identity-flow-focused2.log`.
- `/tmp/lf-reviews-current.json` is concatenated JSON; use an array-aware parser or `/tmp/lf-reviews-now.json`.
- A top-level-await digest probe failed under the CJS transform. Use the wrapped probe form; see `/tmp/lf-digest-sql-probe3.log` for the successful post-fix probe.

## PR review replies

No review replies have been sent. The saved comment IDs are `5110479131`, `5110479138`, `5110509371`, `5110614878`, `5110614881`, `5110614885`, `5110614891`, `5110614898`, `5110614904`, `5110614909`, `5110614914`, `5110614923`, `5110614929`, `5110614936`, and `5110614946`. Saved review IDs are `6575849423`, `6575884964`, `6575928980`, `6575980304`, `6576012730`, and `6576834827`.

Before replying, re-fetch the current PR state, verify the relevant code and test evidence, and answer only the findings that remain applicable.
