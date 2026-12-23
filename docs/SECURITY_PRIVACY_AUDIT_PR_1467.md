# Security and privacy audit — PR #1467 (D5/E16)

Branch: `feat/commercial-pricing-admin-invoice`
Audit date: 21 December 2026
Status: written self-audit of the code in this PR. **This is not an independent approval.** The
sections "Needs independent review" below list every part that still requires a second human or
agent reviewer before merge or release.

## 1. Scope

This PR closes parts of four issues on one branch:

- #737 / job 1 — public `/make-invoice` server-side save, PDF and email path.
- #1423 — CR10 benchmark evidence and the CR11 cost/pricing report with explicit unknowns.
- #1319 — Path A seller provisioning and metering, 15-entity group dashboard, month-end
  automation measurement, and Path B posted eliminations command.
- #1335 — B3 AI-credit grants, B4 admin step-up, B6/C7 legacy give-access retirement, D1 grant
  matrix, D3 browser specs, D4 grant migration dry-run, E4/E6/E7/E9/E10/E11/E12/E13 admin support
  and operations.

No live billing mode, charge, Stripe mode, customer access, production data, final price or money
policy is changed. All new metering and billing operations produce previews or snapshots marked
`not_charged`; no invoice or charge is created.

## 2. Trust boundaries and controls

### 2.1 Public `/make-invoice` capability (`publicFreeInvoiceRoutes.ts`, `freeInvoiceService.ts`)

Boundary: unauthenticated internet → server tables `publicFreeInvoices` only. There is no
workspace, ledger, posting, numbering sequence or actor.

- Input: strict schema in `freeInvoiceService.ts`; optional `customerEmail` validated in
  `src/lib/freeInvoice.ts` and again on the server.
- Token: random high-entropy `free_` capability token is returned once; only a hash is stored.
  The token identifies one saved free invoice.
- Expiry: record expires after 30 days; PDF and email both refuse expired records. The daily
  `retention` job calls `purgeExpiredPublicFreeInvoices` (`retentionService.applyRetention`) and
  deletes expired rows in bounded batches; live rows stay.
- Uniform response: unknown, malformed and expired tokens return the same 404 for PDF.
- PDF: `GET /:token/pdf` requires no session, supports `a4`/`letter` and `format=json`, uses the
  shared document PDF generator, and leaks no internal ids. Responses are `no-store`.
- Email: `POST /:token/email` requires an empty strict body `{}`; the recipient is the address
  saved with the invoice and cannot be overridden. Suppression is honoured. Missing mail
  configuration returns 503. It uses the same template, render and mail+PDF stack as main
  invoicing, but does not call `documentEmailService.emailInvoice` because that function writes a
  workspace send log.
- Email abuse caps: one send per token (409 on a second send, atomic record claim so concurrent
  retries cannot send twice); 3 per recipient per UTC day; 100 global per UTC day. Daily caps reuse
  the server-only PostgreSQL `rateLimitEntries` store through `SharedRateLimiter`. Recipient and
  global refusals return one uniform 429 with no token or address detail; when the cap store is
  unavailable the send fails closed with 503 and nothing leaves. Tests: `free-invoice-server`
  (`public free invoice email abuse caps`).
- Rate limits: public invoice limiter is mounted on the router before the public invoice router
  in `server.ts`. Responses are `no-store`.
- Storage: `supabase/migrations/20261221000004_public_free_invoices.sql` creates a server-only
  table; `20261221000005_public_free_invoices_select_grant.sql` adds the idempotent `SELECT`
  grant for `authenticated` without opening the table to other roles.
  `supabase/tests/rls.test.sql` lists it as server-only read/write and sandbox-private.
  Collection is kept on workspace purge (`KEPT_AFTER_WORKSPACE_PURGE`) because it is not workspace
  data.

### 2.2 Seller provisioning and metering (`seller*Service.ts`, `sellerRoutes.ts`)

Boundary: authenticated seller workspace/group → seller-owned group books. Never platform billing
fields.

- Seller key provisions a Path A client book into its own group, records provenance, and writes no
  billing fields. It refuses foreign groups, groups without the seller workspace, viewers and
  wrongly scoped keys.
- Metering preview and run use caller-entered rates in KWD and never save an invoice or charge.
  Snapshots use `chargeStatus: 'not_charged'`. A group id only scopes candidates: metering keeps a
  workspace only when the seller owns it (`uid === sellerUid`) or it is marked
  `provisionedBySeller.sellerWorkspaceId === sellerWorkspaceId`. A foreign workspace in the group
  is ignored and never billed.
- Plan save is owner-only and cannot change platform billing fields.
- Daily job `sellerMetering` creates one idempotent snapshot per opted-in seller and previous
  month; bad plans are skipped.
- Path B world workspaces are never counted as independent books.
- Table `sellerBillingRuns` is server-only in `rls.test.sql` and is purged with the workspace.
- `SellerBillingPanel` write actions return a boolean so failures are not swallowed.

### 2.3 Group dashboard and Path B eliminations

- Group dashboard is read-only, limited to 15 entities; 16 or more is refused with a clear
  message. It reuses the existing reporting engine and filters by caller access. Entity profile
  data drops logo bytes and keeps identity fields only.
- Path B world eliminations are posted through the command `worldPostEliminationsCommand`, not a
  second write path. Path B workspaces remain excluded from independent-book counts.

### 2.4 Admin step-up and AI-credit grants (B3/B4/B6/C7)

Boundary: authenticated platform admin with support capability → admin APIs.

- `requireAdminStepUp` requires a fresh AAL2 session (default window 900 seconds), refuses API
  keys, and returns 403 `ADMIN_STEP_UP_REQUIRED` with reason `api_key | mfa_required | stale_auth`.
  The verified user carries an explicit `auth_time_claim_present` marker; a token with no
  `auth_time` or `amr` timestamp claim is refused as `stale_auth` rather than treated as fresh.
  It is applied to admin writes in `adminDirectoryRoutes.ts`, `adminRoutes.ts` and the admin
  operations router. The two admin-triggered system writes (`POST /api/v1/system/recurring/process`
  and `POST /api/v1/system/telemetry/errors/digest`) use `requireSystemJobOrAdmin`: a valid
  `X-Cron-Secret` is a system job, while a Bearer person session must pass the same directory-backed
  `requireAdmin` and fresh-AAL2 `requireAdminStepUp` guards. `requireAdmin` refuses with 503 when no
  database is configured to verify the admin directory instead of calling `next()`.
- AI credits are a whole number with ceiling 10,000,000, previewed before grant, mirrored to
  `aiCreditsGranted`/`aiCreditsGrantedMonth` with `aiCreditsGrantSource`, enforced at read time in
  plan capacity for expiry and revocation, and protected from browser/restore overwrite
  (`workspaceRestoreService.ts`).
- `POST /api/v1/admin/give-access` is retired: it returns 410 `LEGACY_GIVE_ACCESS_RETIRED` and
  writes nothing. `GiveAccessPanel` renders the canonical `GrantManagementPanel`. Canonical
  `POST /api/v1/admin/plan-overrides` and existing role endpoint cover the former path.
- Grant preview is split from grant execution (`platformGrantPreview.ts` / `platformGrantService.ts`)
  so preview performs no write.

### 2.5 Admin support and operations (E4/E6/E7/E9/E10/E11/E12/E13)

Boundary: authenticated admin route `/api/v1/admin/operations/*`, gated by rational capability
matrix in `src/lib/supportRoles.ts`.

- The router is mounted in `server.ts` as
  `app.use('/api/v1/admin/operations', authenticate, router)`, so every path requires
  authentication before any handler runs. Except for the self endpoint `/me` and the invitation
  acceptance endpoint, every operation route also checks the support capability matrix; writes
  require step-up and write audit entries.
- E4 invitations use Supabase invite; no password bypass. The pending invitation record is saved
  before the email is sent: if the save fails, no email leaves. If the mail provider fails after
  the save, the pending record is removed so the address can be invited again.
- E6 support roles are least privilege and keep staff roles separate from platform admin.
- E7 tester cohort feedback and environment reset: reset only for a tester-owned, isolated,
  unpaid environment, with confirmation and audit.
- E9 timeline validates its target.
- E10 overview reports `null`, not zero, when queries fail.
- E11 billing ops is read-only, resolves through the same resolver, fails closed when the database
  is missing, and masks subscription ids.
- E12 data rights checks confirmation before any database work, then calls existing audited export
  and deletion services. **Export and delete were not executed in this PR.**
- E13 notes are admin-scoped and audited.
- Table `admin_operations` records are covered by `20261221000002_admin_operations.sql` and
  `rls.test.sql`.

### 2.6 Database, RLS and migrations

New migrations, all additive and server-only where required:

- `supabase/migrations/20261221000001_seller_billing_metering.sql`
- `supabase/migrations/20261221000002_admin_operations.sql`
- `supabase/migrations/20261221000003_admin_grants_credits.sql`
- `supabase/migrations/20261221000004_public_free_invoices.sql`
- `supabase/migrations/20261221000005_public_free_invoices_select_grant.sql`

`supabase/migration-checksums.json` was regenerated (109 entries). `supabase/tests/rls.test.sql`
adds `publicFreeInvoices` and `sellerBillingRuns` to server-only read/write and sandbox-private
checks. `src/constants/collections.ts` classifies new collections for workspace purge/preserve.

### 2.7 Route, command and guard surfaces

- New command barrels: `SELLER_BILLING_COMMANDS` and `worldPostEliminationsCommand`, generated
  schemas/SDK refreshed with `npm run commands:generate`.
- New public free routes are recorded as reviewed exceptions in `scripts/commands-baseline.ts`
  because there is no workspace or signed-in actor for a command; they write no workspace
  collection and the email route is an external send.
- `adminOperationsRoutes.ts` uses literal `/api/v1/admin/operations/...` paths so the admin route
  baseline classifies them as admin routes.
- `docs/security/authz-inventory.json` regenerated (1371 entries, 459 runtime routes). Four stale
  `docs/security/authz-reviewed-coverage.json` entries were refreshed with test references for
  B3/B4/B6.
- Quality ratchets are unchanged or improved: `server.ts` condensed to 186 lines (baseline 187),
  new panels use the shared `RowTable` so `rawTables` stays at baseline 2, UTC date count stays 0.

## 3. Files by area (exact paths)

New:

- `src/server/services/freeInvoiceService.ts`
- `src/server/routes/publicFreeInvoiceRoutes.ts`
- `src/lib/supportRoles.ts`
- `src/server/services/supportRolesService.ts`
- `src/server/services/adminInvitationService.ts`
- `src/server/services/adminNotesService.ts`
- `src/server/services/testerCohortService.ts`
- `src/server/services/dataRightsService.ts`
- `src/server/services/adminOperationsService.ts`
- `src/server/services/adminStepUpService.ts`
- `src/server/services/legacyGiveAccessCompat.ts`
- `src/server/services/platformGrantCredits.ts`
- `src/server/services/closeAutomationService.ts`
- `src/server/services/sellerProvisioningService.ts`
- `src/server/services/sellerMeteringService.ts`
- `src/server/services/sellerBillingRunService.ts`
- `src/server/services/groupDashboardService.ts`
- `src/server/services/worldEliminationService.ts`
- `src/server/routes/adminOperationsRoutes.ts`
- `src/server/routes/groupDashboardRoutes.ts`
- `src/server/routes/sellerRoutes.ts`
- `src/server/commands/sellerBilling.ts`
- `src/server/commands/worldEliminations.ts`
- `src/lib/closeAutomationMeasurement.ts`
- `src/components/platform/AdminOperationsPanel.tsx`
- `src/components/platform/SellerBillingPanel.tsx`
- `src/components/reporting/GroupDashboardView.tsx`
- `src/tests/free-invoice-server.test.ts`
- `src/tests/free-invoice-maker-server.test.tsx`
- `src/tests/admin-support-roles.test.ts`
- `src/tests/admin-operations-routes.test.ts`
- `src/tests/admin-operations-panel.test.tsx`
- `src/tests/b3-ai-credit-grant.test.ts`
- `src/tests/b4-admin-step-up.test.ts`
- `src/tests/b6-give-access-retired.test.ts`
- `src/tests/close-automation-measurement.test.ts`
- `src/tests/group-dashboard.test.tsx`
- `src/tests/seller-billing-commands.test.ts`
- `src/tests/seller-billing-panel.test.tsx`
- `src/tests/world-eliminations.test.ts`
- `scripts/close-automation-measure.ts`
- `scripts/d1-admin-grant-matrix-ci.mjs`
- `e2e/d3-admin-grant-journey.spec.ts`
- `e2e/d3-customer-billing-journey.spec.ts`
- `docs/ADMIN_SUPPORT_AND_OPS.md`
- `docs/D1_ADMIN_GRANT_MATRIX.md`
- `docs/MULTI_ENTITY_GROUP_DASHBOARD.md`
- `docs/SELLER_PROVISIONING.md`
- `docs/SECURITY_PRIVACY_AUDIT_PR_1467.md` (this file)
- `supabase/migrations/20261221000001_seller_billing_metering.sql`
- `supabase/migrations/20261221000002_admin_operations.sql`
- `supabase/migrations/20261221000003_admin_grants_credits.sql`
- `supabase/migrations/20261221000004_public_free_invoices.sql`
- `supabase/migrations/20261221000005_public_free_invoices_select_grant.sql`

Modified (security-relevant):

- `server.ts` (router mounts, line ratchet)
- `src/components/platform/GrantManagementPanel.tsx`, `GiveAccessPanel.tsx`,
  `SystemCommandCenterView.tsx`
- `src/components/platform/settings/BillingSettings.tsx`, `GroupsSettings.tsx`
- `src/components/public/FreeInvoiceMaker.tsx`, `src/lib/freeInvoice.ts`
- `src/lib/entitlements.ts`
- `src/server/middleware/planCapacity.ts`
- `src/server/routes/adminDirectoryRoutes.ts`, `adminRoutes.ts`, `giveAccessRoutes.ts`
- `src/server/services/platformGrantPreview.ts`, `platformGrantService.ts`,
  `workspaceRestoreService.ts`
- `src/server/jobs/jobRegistry.ts`, `src/lib/jobSchedule.ts`
- `src/constants/collections.ts`, `supabase/tests/rls.test.sql`
- `scripts/commands-baseline.ts`, `scripts/command-route-protocols.ts`
- `docs/security/authz-inventory.json`, `docs/security/authz-reviewed-coverage.json`
- `docs/ADMIN_ACCESS_MODEL.md`, `docs/GRANT_MIGRATION_DRY_RUN.md`,
  `docs/CLOSE_AUTOMATION_MEASUREMENT.md`, `docs/SELLER_BILLING_METERING.md`,
  `docs/MULTI_ENTITY_CUSTOMIZATION.md`, `docs/FREE_INVOICE_MAKER.md`
- `docs/perf.md`, `docs/COST_AND_PRICING_MODEL.md`, `scripts/cr11-pricing-model.mjs`,
  `scripts/cr11-pricing-model.test.mjs`, `scripts/grant-migration-report.mjs`,
  `scripts/grant-migration-report.test.mjs`

## 4. Evidence

Local checks on 21 December 2026 (Node v24.22.1, portable PostgreSQL 17.2):

- `npx tsc --noEmit` — exit 0.
- ESLint on every changed/new TS/TSX/MJS file — exit 0.
- `node scripts/d1-admin-grant-matrix-ci.mjs` against a disposable loopback PostgreSQL database —
  exit 0 (6/6 D1/B3/B6/C7 matrix tests).
- Independent-audit regression tests — pass: `seller-billing-commands` (foreign workspace in group
  refused and not billed), `free-invoice-server` (expired row removed, live row stays; one send
  per token, recipient and global daily caps, uniform cap error, fail-closed cap store),
  `retention` with PostgreSQL (expired public free invoice purged, live row kept),
  `b4-admin-step-up` (system writes guarded; `requireAdmin` refuses with no database),
  `admin-support-roles` (invitation saved before email; save failure sends no email; email failure
  removes the record), `security-sec13ab-admin-and-public-routes` (stale admin token refused on
  both system writes, fresh admin with MFA passes), `admin-operations-routes`,
  `aud05-job-registry`, `job-schedule`, `auth-gates`.
- `npx tsx --test` on guard suites — pass:
  `commands-baseline`, `commands-generated`, `quality-ratchet`, `rules-coverage-guard`,
  `allowed-fields-guard`, `schema-drift`, `bug-patterns`, `authz-inventory`,
  `authz-untested-ratchet`, `migration-checksums`, `security-sec13j`, `security-sec13k`,
  `security-sec13m`.
- Focused new/affected tests — pass: free-invoice server/maker, public-free-invoice routes,
  seller billing commands/panel, group dashboard, world eliminations, close automation
  measurement, admin support roles/operations, B3 AI-credit grant, B4 step-up, B6 legacy give
  access retirement, job registry/schedule. The both-entry-points DB test is skipped locally
  without `LF_TEST_DATABASE_URL` and runs in CI.
- Script tests: `node --test scripts/cr11-cost-sensitivity.test.mjs
  scripts/cr11-pricing-model.test.mjs scripts/grant-migration-report.test.mjs` — 19/19 pass.
- `node scripts/migration-checksums.mjs` — ok, 109 migrations.
- `docs/security/authz-inventory.json` regenerated; reviewed coverage refreshed.
- CR10 benchmark numbers recorded from the real local run in `docs/perf.md`; correctness
  assertions passed. CR11 report regenerated from saved evidence with explicit nulls.

GitHub CI evidence is in PR #1467 checks on the head commit of this branch. The final status and
head sha are recorded in the PR description and the hand-off reply.

## 5. Independent review status (D5/E16)

Independent reviewer findings on `2e75d61b990e995768ca9ec956cb3e344feb0a52` are fixed on this
branch. Each item is marked **Fixed** or **Still open**. D5/E16 approval itself still needs the
second reviewer to recheck the new head; this document is not self-approval.

1. **Seat-policy and entitlement semantics** — **Fixed.** Free is 1 seat, paid plans keep
   5/25/1,000, the floor of 5 is removed, and the effective-entitlement resolver is the only
   source. Covered by `cr5-seat-policy`, `planCapacity`, `b7-customer-effective-policy` and
   `workspace-usage` tests.
2. **B4 admin step-up** — **Fixed.** Every admin-triggered system write now uses the same admin
   directory check and fresh-AAL2 step-up as other admin writes. The two routes are
   `POST /api/v1/system/recurring/process` and `POST /api/v1/system/telemetry/errors/digest`.
   `requireAdmin` now refuses with 503 when no database is configured. Tests: `b4-admin-step-up`
   (no-database refusal and source guards) and `security-sec13ab-admin-and-public-routes` (stale
   admin refused, fresh admin with MFA passes, cron secret still works).
3. **B6/C7 legacy give-access retirement** — **Fixed.** `POST /api/v1/admin/give-access` returns
   410 `LEGACY_GIVE_ACCESS_RETIRED` and writes nothing; `GiveAccessPanel` uses the canonical
   grant panel. No client, script or admin workflow still depends on the retired route
   (`b6-give-access-retired`, D1 matrix).
4. **Public free-invoice capability** — **Fixed for code findings; Still open for Shmuel.**
   Token entropy/hash, rate limits, expiry, uniform 404, recipient lock, suppression, `no-store`,
   PDF leakage and the shared template/mail/PDF stack are covered. Bot review finding (round 1):
   anonymous email abuse is capped to one send per token, 3 per recipient per UTC day and 100
   global per UTC day, with one uniform 429 refusal and fail-closed 503 when the cap store is
   unavailable; tested in `free-invoice-server`. The daily `retention` job now
   deletes expired rows and keeps live rows (`free-invoice-server`, `retention` database tests).
   **Still open for Shmuel:** whether the emailed PDF link should carry the capability token.
5. **Admin data rights and tester reset (E7/E12)** — **Fixed.** Confirmation checks, scope,
   audit, tester-only reset and paid-environment refusal are covered by
   `admin-operations-routes` against PostgreSQL. Export/delete were confirmed in tests, not run
   on production data.
6. **Admin invitations and support roles (E4/E6)** — **Fixed for code findings; Still open for
   Shmuel:** capability-matrix approval is an owner policy decision. Invitation records are now
   saved before the email; a save failure sends no email and a provider failure removes the
   pending record (`admin-support-roles` tests). Least privilege and separation from platform
   admin are covered (`admin-support-roles`, `admin-operations-routes`).
7. **Seller provisioning, metering and billing snapshots** — **Fixed.** Group metering now keeps
   only workspaces owned by the seller or marked `provisionedBySeller.sellerWorkspaceId ===
   sellerWorkspaceId`; a foreign workspace in the group is skipped (ignored) and not billed. Owner-only
   plan save, no charge/invoice creation, Path B exclusion and idempotent daily snapshots are
   covered by `seller-billing-commands` and `seller-billing-panel` tests.
8. **Group dashboard and Path B eliminations** — **Fixed.** No finding; the 15-entity cap, caller
   access filtering, profile data minimization and command-only eliminations post are covered by
   `group-dashboard` and `world-eliminations` tests.
9. **Database RLS and server-only tables** — **Fixed.** No finding; all five new migrations are
   additive/server-only where required, `publicFreeInvoices` and `sellerBillingRuns` are in the
   `rls.test.sql` server-only/sandbox checks, and migration checksums match.
10. **Financial, tax, PDF and email paths** — **Fixed.** No price, charge or money policy was
    added; shared PDF/email behavior and recipient handling are tested. **Still open for Shmuel:**
    the emailed PDF link capability-token decision (same decision as item 4).
11. **D1 PostgreSQL-backed grant matrix in CI** — **Fixed.** `node
    scripts/d1-admin-grant-matrix-ci.mjs` passes 6/6 locally against a disposable loopback
    PostgreSQL, and the full GitHub CI runs the matrix. It covers step-up, AI credits, plan
    override and legacy 410.
12. **D3 browser journeys** — **Fixed.** Both mocked browser specs passed in GitHub CI browser
    shards on the previous head; the new head is rechecked by full CI before hand-off.
13. **CR10/CR11 evidence** — **Fixed.** No finding; benchmark numbers are in `docs/perf.md`,
    regenerated cost ranges and explicit nulls are in `docs/COST_AND_PRICING_MODEL.md`, and CR5 is
    recorded as decided (Free 1 seat).

## 6. Known limits of this audit

- This audit was written by the implementing agent and is not an independent review.
- Local browser/Playwright could not run in the workspace; D3 journeys and UI behavior are verified
  only through CI where available.
- The both-invoice-entry-points database test is DB-gated and runs in CI, not locally by default.
- Owner decisions on the emailed PDF link capability token (review item 4), prices, fee payer,
  allowances, seller rates, AI-credit policy, support-role policy, production grant migration and
  legacy retirement timing remain open for Shmuel; see the PR description table.
