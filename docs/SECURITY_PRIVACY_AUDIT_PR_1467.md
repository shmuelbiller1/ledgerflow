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
- Expiry: record expires after 30 days; PDF and email both refuse expired records.
- Uniform response: unknown, malformed and expired tokens return the same 404 for PDF.
- PDF: `GET /:token/pdf` requires no session, supports `a4`/`letter` and `format=json`, uses the
  shared document PDF generator, and leaks no internal ids. Responses are `no-store`.
- Email: `POST /:token/email` requires an empty strict body `{}`; the recipient is the address
  saved with the invoice and cannot be overridden. Suppression is honoured. Missing mail
  configuration returns 503. It uses the same template, render and mail+PDF stack as main
  invoicing, but does not call `documentEmailService.emailInvoice` because that function writes a
  workspace send log.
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
  Snapshots use `chargeStatus: 'not_charged'`.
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
  operations router.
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
- E4 invitations use Supabase invite; no password bypass.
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

Local checks on 21 December 2026 (Node v24.22.1, portable PostgreSQL 17.2 for the CR10 run):

- `npx tsc --noEmit` — exit 0.
- ESLint on every changed/new TS/TSX/MJS file — exit 0.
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

## 5. Needs independent review (D5/E16)

This list is not optional. Every item below needs a second human or agent reviewer before release:

1. **Seat-policy and entitlement semantics** — `src/lib/entitlements.ts`,
   `planCapacity.ts`, `platformGrantCredits.ts`, and the interaction between plan capacity,
   AI-credit grants, expiry and revocation. Confirm no alternative entitlement source exists.
2. **B4 admin step-up** — `adminStepUpService.ts` and every admin write it guards. Confirm the
   900-second window, AAL2 freshness, refusal of API keys, and that no admin write was missed.
3. **B6/C7 legacy give-access retirement** — confirm no client, script, integration or admin
   workflow still depends on `POST /api/v1/admin/give-access` and that the 410 path writes
   nothing.
4. **Public free-invoice capability** — token entropy/hash, rate limits, expiry, uniform 404,
   recipient lock, suppression, `no-store`, PDF content/leakage and the email path. Confirm use of
   the shared template/mail/PDF stack is acceptable without calling `documentEmailService.emailInvoice`.
5. **Admin data rights and tester reset (E7/E12)** — `dataRightsService.ts`,
   `testerCohortService.ts`, `adminOperationsRoutes.ts`. Confirm confirmation checks, scope,
   audit, and that export/delete cannot affect another workspace or paid environment. These were
   not executed in this PR.
6. **Admin invitations and support roles (E4/E6)** — capability matrix approval is still an owner
   policy decision; confirm least privilege and separation from platform admin.
7. **Seller provisioning, metering and billing snapshots** — `sellerProvisioningService.ts`,
   `sellerMeteringService.ts`, `sellerBillingRunService.ts`, `sellerRoutes.ts`,
   `SellerBillingPanel.tsx`. Confirm seller scoping, owner-only plan save, no charge/invoice
   creation, Path B exclusion and idempotent daily snapshots.
8. **Group dashboard and Path B eliminations** — `groupDashboardService.ts`,
   `groupDashboardRoutes.ts`, `worldEliminationService.ts`, `worldEliminations.ts`. Confirm the
   15-entity cap, caller access filtering, profile data minimization, and that eliminations post
   only through the command path.
9. **Database RLS and server-only tables** — all four new migrations and `rls.test.sql`. Confirm
   server-only access lists, purge/preserve classification, and checksums.
10. **Financial, tax, PDF and email paths** — shared PDF/email behavior, free-invoice email
    recipient handling, and any amount/currency formatting in seller previews. No final prices or
    money policy were chosen here; confirm none slipped in.
11. **D1 PostgreSQL-backed grant matrix in CI** — `d1-admin-grant-matrix-ci.mjs`,
    `d1-admin-grant-api-matrix.test.ts`. Confirm the CI database is disposable, not production,
    and the matrix covers step-up, AI credits, plan override and legacy 410.
12. **D3 browser journeys** — `e2e/d3-admin-grant-journey.spec.ts`,
    `e2e/d3-customer-billing-journey.spec.ts`. These use mocked APIs and could not run in the local
    browser; confirm they run in CI and cover the real admin and customer billing journeys.
13. **CR10/CR11 evidence** — `docs/perf.md`, `docs/COST_AND_PRICING_MODEL.md`,
    `scripts/cr11-pricing-model.mjs`. Confirm benchmark methodology, that recorded numbers match
    the run, and that provider-cost unknowns are explicit nulls rather than invented figures.

## 6. Known limits of this audit

- This audit was written by the implementing agent and is not an independent review.
- Local browser/Playwright could not run in the workspace; D3 journeys and UI behavior are verified
  only through CI where available.
- The both-invoice-entry-points database test is DB-gated and runs in CI, not locally by default.
- Owner decisions on prices, fee payer, allowances, seller rates, AI-credit policy, support-role
  policy, production grant migration and legacy retirement timing remain open for Shmuel; see the
  PR description table.
