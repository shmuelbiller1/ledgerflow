# Security remediation checkpoint — 2026-12-31

## Continuation update — local database verification (after `865488225`)

This section records work performed after the original checkpoint. The sections below are the original
handoff and finding register; their status labels are historical and must not be treated as current.

- Starting HEAD was `865488225e2c739d2e86b181460ad8ddbedf76c6`; PR #2148 was open, draft, and
  mergeable when inspected. The continuation changes are test-fixture corrections plus one auth
  comment correction; they do not weaken the invite/deletion compatibility contract.
- A fresh disposable PostgreSQL 19 database, `lf_test_handoff_865488`, was created on the existing
  embedded instance and connected through `127.0.0.1:55432`. No production or Supabase database URL was
  used. `npm run db:test-setup` exited 0 and applied the plain-Postgres stub and all migrations,
  including `20270101000000_auditlog_writer_read.sql` (RC-12).
- `npm run test:rules` exited 0 with `ALL RLS TESTS PASSED` against that migrated database.
- The first 12-file focused PostgreSQL run executed database-gated tests and finished with 75 passed,
  4 failed, and 0 skipped. The failures were stale fixtures: positive auth tests had no `auth.users`
  rows, the email-confirmation assertion ignored the intentional five-second cache, and the PostgreSQL
  payout test lacked the newly required `integrationConnections` row.
- Corrected `src/tests/supabase-auth.test.ts` to create/clean up live auth fixture rows and to advance
  past the email-confirmation cache window. Corrected the PostgreSQL payout fixture in
  `src/tests/s5-942-payout-run-idempotency.test.ts` to seed and clean up `integrationConnections`.
  Corrected the misleading missing-row comment in `src/server/auth/supabaseAuth.ts` only.
- The two affected suites then passed 18/18. The complete 12-file focused set then passed **89/89**
  tests with **0 failed and 0 skipped** (`/tmp/lf-handoff-db-focused-2.log`). The migration and RLS
  logs are `/tmp/lf-handoff-setup.log` and `/tmp/lf-handoff-rls.log`.
- Not completed in this continuation: a final typecheck/lint result, full coverage, full Playwright,
  UI review, and CI/SonarCloud verification of the new continuation commit. The last typecheck command
  was interrupted by the user and has no result; its leftover process was stopped. Earlier CI run
  `53087697928` for `865488225` had SonarCloud and the draft Playwright smoke check passing, but the
  lint/database-rules job failed in “Test source and CI utilities” and the production-build job failed
  in “Performance budgets (built bundle)”; other jobs were still running at the last inspection. Do
  not carry those results forward to the new HEAD without checking them.
- Next agent: review this continuation commit, rerun typecheck/lint, full coverage and Playwright, then
  inspect the new post-push CI/SonarCloud checks and review the UI if feasible. Reuse the loopback test
  database only after confirming it is still the disposable instance; never apply migrations to an
  unconfirmed or production database.

## What this checkpoint is

This is a continuation handoff, **not** a claim that every security finding is fixed.

- Branch: `arena/0e6ec153-ledgerflow` (the existing PR branch, PR #2148).
- Branch base recorded for this session: `2783561aa40124c565256680e79c8f1e0f1cc061`.
- HEAD before the original checkpoint: `0426ea8a8827871d1dd81f065d5df8221bb6ea1f`.
- The checkpoint includes the current dirty tree, including the pre-existing dirty work, so that work is not discarded. Use the commit diff to separate earlier changes from the active remediation edits described below.
- No review replies were sent. At the original checkpoint, database/RLS verification was not possible because `LF_TEST_DATABASE_URL` was unset; the continuation update above records the later local verification.

## Active remediation in this checkpoint

### RC-4 / INV-SEC — inviter authority

Changed:

- `src/server/commands/invites.ts`: workspace `invite.accept` now checks that a recorded inviter is still a workspace owner before acceptance. A missing `invitedByUid` field retains the deliberate legacy-row compatibility exception; an explicitly null or otherwise invalid inviter is refused with `INVITER_NOT_AUTHORIZED`.
- `src/server/services/adminInvitationService.ts`: staff/platform-admin invitation acceptance now reloads the inviter's current access and requires `invitations.send`. Platform-admin invitations retain the additional directory-admin check.
- `src/server/services/accountDeletionService.ts` and `src/tests/security-s48-deletion-email-scan.test.ts`: sent invites are still retained for erasure/audit history with `invitedByUid` cleared, but the old comment saying they remain a valid acceptance path was corrected. Acceptance now treats the explicit null as no current inviter authority.
- `src/tests/inviter-authority.test.ts`: new database-independent coverage for a demoted inviter, an explicitly cleared inviter, the legacy missing-field exception, revoked staff inviter authority, and successful current-authority acceptance.

Compatibility decision to review: old workspace rows with no inviter field remain accepted; rows whose inviter was explicitly cleared do not. This preserves the S-48 deletion contract without leaving a deleted inviter able to re-arm access.

Remaining verification: run the PostgreSQL route and S-48 suites with `LF_TEST_DATABASE_URL`, and review whether product wants a different legacy-invite policy.

### RC-3 — suspension across credentials and live access

Changed:

- New `src/server/auth/personSuspension.ts`: profile and auth-provider suspension helpers, including a runner/transaction variant. Non-UUID legacy principals can still be checked against their profile; auth-provider lookups are limited to UUID person IDs because auth provider rows use UUIDs.
- `src/server/auth/agentGrant.ts`: `assertAgentGrantUsable` refuses suspended people with `ACCOUNT_SUSPENDED`.
- `src/server/commands/sandboxReview.ts`: live sandbox access checks suspension on the batch runner; the `db` argument is now passed at the inspected call sites.
- `src/server/routes/sandboxRoutes.ts`: readable sandbox and live-book paths check suspension.
- `src/tests/person-suspension.test.ts`: covers legacy profile suspension, both runner reads, and use of the transaction's own runner.

Remaining verification: `assistantToken.ts` itself still verifies signature/expiry rather than performing a live suspension lookup; the route/service gates are the containment point. Run the sandbox, agent-grant, API-key suspension, and PostgreSQL suites. Review the deliberate non-UUID compatibility behavior against production identity requirements.

### RC-9 — collection-aware partner authorization

Changed:

- `src/server/services/agentPrepare.ts`: `record.save` now maps the plain-record collections to work kinds (`purchaseOrders` → purchases, `estimates` → sales, `inventory` → stock, `projects` → projects, `loans` → payments, `assets`/`taxRates` → entries), and recurring templates are classified by their template/type. Restricted unknown or ambiguous saves fail closed.
- `src/tests/partner-connection-limits.test.ts`: new generic record-save collection/template regressions.

Current discovery behavior: a restricted grant without collection input does not expose `record.save` through the ordinary command list. Word-aware discovery that offers an unambiguous allowed collection, plus explicit route coverage, is still unfinished. Prepare and sandbox refusal paths have the new input checks, but executable route/DB verification is not complete.

### RC-7 — sensitive API-key reads

Changed:

- `src/server/auth/apiAuthenticate.ts`: person-only classification now covers non-CSV workspace exports, payslips, email inbox/inbox routes, and workspace invite lists. Transaction CSV remains key-readable.
- `src/tests/api-key-person-only-941.test.ts`: added sensitive-read cases. The uppercase `FORMAT=CSV` case is now correctly expected to be person-only because the export route only recognizes lowercase `format`; lowercase `format=CSV` remains key-readable because the route lowercases the value.

Remaining verification: exercise the actual routes and database-backed role/CSV behavior. The classifier change alone is not route/RLS proof.

## Full finding register

| ID | Priority | Checkpoint status |
|---|---|---|
| U-1 | P0 | Unresolved: legacy Stripe webhook/account binding and invoice payment trust boundaries need coordinated work. |
| U-2 | P0 | Unresolved: payout funding/transfer authority needs coordinated work. |
| PAY-1 | P1 | Unresolved: payout creation/replay/recovery/settlement and caller restrictions remain. |
| RC-1 | P1 | Candidate changes exist in the dirty tree; final diff and executable verification are still required. |
| RC-2 | P1 | Candidate changes exist; final diff and executable verification are still required. |
| RC-7 | P1 | Partial: classifier and focused regression added; route/DB verification remains. |
| RC-8 | P1 | Candidate changes exist; final diff and executable verification are still required. |
| RC-6a | P1 | Candidate changes exist; final diff and executable verification are still required. |
| RC-6b | P1 | Candidate changes exist; final diff and executable verification are still required. |
| RC-6c | P1 | Unresolved: branding/payment-instruction authority guard is still needed. |
| RC-9 | P1 | Partial: collection-aware prepare/refusal added; discovery and executable/DB coverage remain. |
| RC-3 | P1 | Partial: grant/sandbox suspension gates added and unit-tested; full credential/route/DB coverage remains. |
| RC-4 | P1 | Partial: inviter rechecks added with explicit legacy compatibility decision; DB verification remains. |
| R4 | P1 | Unresolved: scheduled-report recipient membership and related verification remain. |
| RC-12 | P1 | Unresolved: scheduled-report recipients and live RLS/masking verification remain. |
| RC-10a | P1 | Unresolved: general financial rewrite refusal for ordinary posted journals is not implemented. |
| RC-10b | P1 | Unresolved: server-owned metadata stripping and deliberate financial/non-financial policy remain. |
| RC-11 | P1 | Not remediated in this checkpoint; needs focused source review and disposition. |
| RC-5 | P1 | Candidate changes exist; final diff and executable verification are still required. |
| ADM-MAP | P2 | Candidate changes exist; account deletion now removes `admins/{uid}`, but explicit regression coverage is still needed. |
| KEY-LIST | P2 | Candidate changes exist; final diff and executable verification are still required. |
| INV-SEC | P2 | Partial: staff invitation authority recheck added; route/DB verification remains. |
| KEY-EXP | P2 | Needs an explicit product/security disposition; not resolved here. |
| AI-CR | P2 | Needs an explicit product/security disposition; not resolved here. |
| AUTH-8 | P2 | Unresolved: live-session and auth-row/cache behavior remains. |

## Detailed unresolved findings to carry forward

- **U-1:** legacy `/api/webhook/stripe` verifies the signature but not `event.account`. `recordStripeInvoicePayment` trusts session metadata identifiers and uses the invoice's stored `workspaceId`. The separate `/api/webhooks/:provider` gateway verifies the signed account, requires unique connection mapping, and rejects foreign invoices. Preserve supported late checkout settlement after disconnect; legacy reachability depends on Stripe endpoint configuration.
- **U-2 / PAY-1:** `sendPayoutTransfer` calls platform `stripe.transfers.create` without `source_transaction` or connected-account funding. `handlePayoutRun` permits owner/accountant/bookkeeper roles without an inspected explicit API-key/second-factor restriction. Vendor `stripeConnectAccountId` is required but is not the funding source. Creation, replay, recovery, and settlement need coordinated changes.
- **RC-6c:** branding commands use accountant roles and `howToPayChange` without an owner-only payment-instruction guard.
- **AUTH-8:** `verifyIdToken` skips the live-session check when `session_id` is absent, missing auth rows are treated as not banned, and confirmed-user state is cached for the process lifetime. `signTestJwt` supports optional `sessionId`; approximately 75 call sites need a compatibility/fixture strategy.
- **R4 / RC-12:** digest membership rechecks exist, but scheduled-report recipients remain free-form and are not membership-checked. Employee audit salary/hourly masking and live RLS behavior still need executable/database verification.
- **RC-10a / RC-10b:** full `journal.edit` still lacks a general refusal for every financial rewrite of an ordinary posted journal. `stripServerOwnedEntryFields` does not remove `metadata.isGhost` or `metadata.isYearEndClose`; `journal.create` uses the same helper. `journal-edit-commands.test.ts` expects a full description edit of a `completed` entry to succeed, so financial versus non-financial policy must be distinguished deliberately.
- **RC-9 details:** the plain collection allow-list is `assets`, `estimates`, `inventory`, `loans`, `projects`, `purchaseOrders`, `recurring`, and `taxRates`. `recordKinds.ts` has dedicated schemas and `OWN_ACTION` maps projects/inventory/estimates to dedicated commands. The new mapping covers those plain collections, but discovery and executable/route/DB verification are unfinished.
- **RC-7 details:** before the edits, full JSON export had a writer-role check, CSV export remained member-readable, and the invite list was owner-only. The new classifier covers non-CSV exports, payslips, email-inbox/inbox, and invite lists while leaving transaction CSV key-readable.
- **RC-3 details:** API keys already checked auth/profile suspension. The new helpers cover grant usability and live sandbox access. `assistantToken.ts` still verifies signature/expiry only; full route/grant integration and database tests remain.

## Verification at this checkpoint

- `npm run lint:types` — passed (`/tmp/lf-types-checkpoint.log`).
- Focused checkpoint runtime suite — **27 passed, 0 failed**. Several PostgreSQL suites printed `SKIP` because `LF_TEST_DATABASE_URL` is not set (`/tmp/lf-checkpoint-tests.log`).
- Final focused inviter/suspension/API-key suite — **9 passed, 0 failed** (`/tmp/lf-checkpoint-focused.log`).
- `git diff --check` and `git diff --cached --check` — passed before the checkpoint commit.
- Earlier salted focused run: **56 passed, 1 skipped, 0 failed** (`/tmp/lf-focused-current.log`); it predates the latest edits and is not a substitute for the current run.

## Merge and continuation notes

- Earlier merge inspection reported conflicts in `docs/security/authz-inventory.json`, `docs/security/authz-reviewed-coverage.json`, and `src/server/services/documentPostService.ts`. Re-check the current PR merge state before merging; the latest PR read showed an open draft PR with mergeability `UNKNOWN`.
- Recommended continuation order: (1) review the RC-4 compatibility decision, (2) finish RC-9 discovery and route tests, (3) run all suspension/API-key/sandbox PostgreSQL tests, (4) address RC-10 and AUTH-8, then (5) resolve the remaining P0/P1 findings and regenerate security evidence only from verified results.
- Do not treat database-gated skips as DB/RLS verification, and do not mark findings fixed without the corresponding executable evidence.
