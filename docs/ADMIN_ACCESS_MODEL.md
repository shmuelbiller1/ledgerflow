# Admin access & entitlement model — #1335 A1–A3

_Status: living document, first published 11 Dec 2026 by the #1335 agent. Normative code:
`src/lib/entitlements.ts` (concepts + resolver, header documents A2/A3 in full) and
`src/lib/plans.ts` (plan definitions). Reviewed by AI #1 as part of PR #1339.
Coordination: #1337 owns quota/access-policy interfaces W11, W12, QT1, MB1 — this document
describes those surfaces but does not change them; #1333 owns customer-facing UI primitives._

This is the A1 reader/writer matrix, the A2 concept definitions and the A3 plan/resolver
precedence for issue #1335. Every claim names the file that proves it. Where policy is genuinely
ambiguous commercially, the question is listed under **Open owner decisions** instead of being
guessed.

---

## A2 — the concepts (never conflate them)

Normative definition lives in the header of `src/lib/entitlements.ts`. Summary:

| # | Concept | Stored where | Never implies |
|---|---------|--------------|---------------|
| 1 | **Verified identity** | Supabase `auth.users` (confirmation, `banned_until`, `deleted_at`, MFA factors, sessions) | privilege of any kind |
| 2 | **Platform admin privilege** | `users.role === 'admin'` + the `admins` index + the `admin` sign-in claim (all three, reconciled) | paid plan, tester status, workspace roles |
| 3 | **Workspace membership role** | `workspaces.roles` (owner/member inside one workspace) | platform administration |
| 4 | **Commercial paid subscription** | Stripe facts on the workspace: `stripeSubscriptionId`, `subscriptionStatus`, `subscriptionPlan`, `planEndsAt`, `paymentStatus` | access by itself (see suspension), nor the reverse |
| 5 | **Complimentary / tester entitlement** | durable `platformGrants` record (kind `complimentary` \| `tester`, actor, reason, scope, dates, status, revocation history) | platform admin rights, other customers' books, unbounded external AI spend |
| 6 | **Operational suspension** | `users.accountStatus === 'suspended'` (+ `suspendedAt`/`suspendedBy`/`suspendReason`), enforced by `authUserBanned` and `auth.sessions` deletion | deletion of books, any change to billing facts |
| 7 | **Usage / credit grants & overrides** | workspace `aiCreditsGranted(+Month)`, `computeCreditBalance`, explicit limit overrides (`maxSeats`, `maxEntities`, …) | a change of commercial plan |

Cross-cutting rule: **Stripe is the authority for money** (A7). An entitlement grant can grant
access but can never claim that charges stopped; `paid.*` in every screen reflects stored Stripe
state only.

---

## A3 — plans.ts and the effective-entitlement resolver

- **Plan definitions**: `src/lib/plans.ts` is the single plan/pricing table (`planFor(id)` →
  limits incl. seats, features, legacy-name mapping). Capacity gates, invites, billing routes,
  subscription lifecycle and the grant service all import it — no second plan table exists.
- **Resolver**: `resolveEffectiveEntitlement()` in `src/lib/entitlements.ts` answers, for one
  workspace, the full effective state with provenance (`planSource`, `billingBypassed`,
  `grant`, `discrepancies`). Precedence, in order:

  1. **Suspension first** — a suspended account has no access regardless of plan or grant;
     billing facts and books are untouched (`authUserBanned` in
     `src/server/auth/supabaseAuth.ts`, 30-second cache, fails closed on outages).
  2. **Stripe facts win for money** — `paid.*` mirrors stored Stripe state, never overwritten
     by a grant (`subscriptionLifecycleService`, `stripeWebhookRoutes`).
  3. **An active covering grant wins for access** — `billingBypassed` is true while a
     complimentary/tester grant covering the workspace is active (not revoked, not expired).
     Complimentary also raises the plan meter to its level (`full` → enterprise); a tester
     grant leaves the meter alone and never implies admin rights.
  4. **Mirror fields are materialised copies** — workspace `bypassBilling`,
     `bypassBillingGrantId`, `bypassBillingUntil` exist for legacy gates; when they disagree
     with the grant records **the grants win** and the disagreement is reported in
     `discrepancies` (surfaced in the directory detail, not hidden — C5).
  5. **Expiry/revocation make a grant inert** regardless of the mirror; with several grants,
     every covering active grant bypasses, and the reported grant is the longest-lasting.
  6. **Plan without a grant** comes from the workspace `plan` field — written by Stripe
     (paid) or by an explicit audited plan override; `planSource` says which.
  7. **No invented defaults** — unset resolves to Free with no bypass, exactly as the
     historical gates behave.

- **Enforcement points that follow this precedence** (each with tests, PR #1339):
  token verification (`supabaseAuth.ts`), compute/API gates (`apiAuthenticate.ts`,
  `usageBilling.ts` pass a grant-derived bypass explicitly so a stale mirror cannot widen
  access), plan capacity (`planCapacity.ts` — quota interface itself is #1337's QT1),
  AI credit gates (grant kinds in `platformGrantService`), seat limits
  (`workspaceAdmin.ts` → `SEAT_LIMIT_REACHED`), directory detail (`adminDirectoryService.ts`).

### Open owner decisions (A3/A7 — explicit gates, not guesses)

1. Customer-visible wording when a complimentary grant covers a workspace that also has an
   active paid subscription (access from the grant, charges from Stripe — what does B7 show
   as the headline?).
2. Whether the audited plan override (`AdminWorkspaceUpdateSchema.plan`) stays available to
   platform admins after B6 retires the legacy give-access presets, and who may use it.
3. Restore-on-revoke target for accounts whose `plan` field was overwritten by the legacy
   give-access path before grants existed (C6 migration must not guess — discrepancy report
   first).
4. Tester-grant + live Stripe subscription: display policy for real customers who are also
   in the tester cohort (E7 distinguishes them; the billing label is a commercial decision).

---

## A1 — reader/writer matrix

Authority legend: **Identity** = Supabase auth row; **Directory** = `users` profile + `admins`
index (transactional, `adminIdentityService`); **Stripe** = webhook-verified facts;
**Grants** = `platformGrants` records; **Workspace** = workspace document (audited admin
write or Stripe write); **Config** = `globalConfig`.

### 1. Identity, privilege, lifecycle

| Field / record | Writers (file) | Readers (file) | Authority | Scope | Status |
|---|---|---|---|---|---|
| `auth.users.email`, `email_confirmed_at`, providers | `authRoutes.ts` (signup/confirm), `authSessionService.ts` | `supabaseAuth.ts` (token checks), `adminDirectoryService.ts` (directory auth summary) | Identity | person | active |
| `auth.users.banned_until` | `supabaseAuth.ts setUserBanned` (called by `adminIdentityService.suspendAccount`) | `supabaseAuth.ts authUserBanned` (30 s cache, fail-closed) | Identity | person | active (E3) |
| `auth.users.deleted_at` | `supabaseAuth.ts deleteUser` | directory (`accountState: deleted`), token checks | Identity | person | active |
| `auth.mfa_factors`, `auth.sessions`, refresh tokens | `authRoutes.ts`, `authSessionService.ts` (self-service), `supabaseAuth.ts revokeRefreshTokens` (suspension) | `supabaseAuth.ts hasVerifiedAuthenticator` / session checks | Identity | person | active |
| `users.role` (profile) + `admins` index | `adminIdentityService.stagePlatformAdminRole` (one transaction, audited) — reached from `adminRoutes.ts` role PUT and the role command | `requireAdmin` (directory check), `assertNotLastPlatformAdmin`, directory listing | Directory | person | active (C1) |
| `admin` sign-in claim | `syncAdminClaims` (`adminRoutes.ts` role path after DB commit; legacy adapter in `giveAccessRoutes.ts` compensates on failure) | `verifyIdToken` → `requireAdmin` (claims first) | Identity projection of Directory | person | active (C2 drift reconciled by directory `reconcile`) |
| `users.accountStatus`, `suspendedAt/By`, `suspendReason` | `adminIdentityService.suspendAccount` / `reactivatePlatformUser` | directory `accountState`, suspend filters, admin panel Status column | Directory | person | active (E3/E15) |
| profile `customLimit`, `computeCreditLimit` | `adminRoutes.ts` PUT (`AdminUserUpdateSchema`) — kept for API compatibility | **none** (traced 11 Dec: zero server readers) | dormant | person | **dormant — UI removed in E15, no reader ever existed** |

### 1b. Test-account and workspace provisioning (A1)

| Path | Writers (file) | Readers (file) | Authority | Scope | Status |
|---|---|---|---|---|---|
| Self sign-up account | `authRoutes.ts` → Supabase auth (`auth.users`) | `supabaseAuth.ts` (token verification), `adminDirectoryService.ts` (directory reconciliation/orphaned identities) | Identity | person | active; email confirmation required, no admin-set password |
| Workspace creation | `workspace.create` and `workspace.apicreate` (`src/server/commands/workspaceApi.ts`); `workspaceAdmin.ts` | `adminDirectoryService.ts` (owned/member relationships), `platformGrantService.ts` (owner grants) | Workspace | person (person-scoped developer key for `workspace.apicreate`; unscoped key refused) | active; a new workspace is covered by an existing `all_owned_workspaces` grant at resolve time (A4) |
| Workspace member invitation | `workspace.addmember` / invite commands (`src/server/commands/workspaceAdmin.ts`, `invites.ts`) | `invites` and workspace `members`/`roles`; `billingRoutes.ts` status seat count | Identity + Workspace | workspace owner/accountant | active; seat limit resolves through the shared effective policy (B7) |
| Platform admin bootstrap (CLI) | `scripts/grant-admin.ts` (`setCustomUserClaims` + `users.role` + `admins` index + strict audit row) | `requireAdmin`, `adminDirectoryService.ts` | Directory + claim projection | person | active, operator-run only; not a test-account creator |
| Test/tester access grant | `POST /api/v1/admin/platform-grants` (`adminDirectoryRoutes.ts` → `platformGrantService.createPlatformGrant`) | resolver, directory, customer billing status | Grants | person, `all_owned_workspaces` or `selected_workspaces` | active (A5/B3); tester does **not** create an isolated sandbox and keeps AI spend ceilings |
| Synthetic test accounts and fixtures | Test-only helpers (`src/tests/helpers/liveApiServer.ts`, `startOwnerApp`, `secured` route tests) and disposable DB setup (`scripts/db-test.ts`); generated UUID users/workspaces, deleted in `after()` | Test assertions only | Test database | disposable `LF_TEST_DATABASE_URL` | active in tests only; never runs against production data |
| Production test-account seeder | **none** | — | — | — | **does not exist by design**; tester accounts are ordinary verified accounts plus a durable audited tester grant. No admin password creation or verification bypass (E4 boundary). |

### 2. Commercial (plans, Stripe, mirrors)

| Field / record | Writers (file) | Readers (file) | Authority | Scope | Status |
|---|---|---|---|---|---|
| `workspace.plan` | `stripeWebhookRoutes.ts` + `subscriptionLifecycleService.ts` (paid events), `adminRoutes.ts` workspace PUT (audited override), legacy `giveAccessRoutes.ts` (preset overwrites) | `plans.ts planFor` consumers: `planCapacity`, `invites`, `workspaceAdmin`, `billingRoutes`, `platformGrantService`, `subscriptionLifecycleService` | Stripe (paid) / audited override | workspace | active; legacy writer pending B6/C6 |
| `stripeSubscriptionId`, `subscriptionStatus`, `subscriptionPlan`, `planEndsAt`, `paymentStatus` | Stripe webhooks only (`stripeWebhookRoutes.ts`, `subscriptionLifecycleService.ts`) | `entitlements.ts` (`paid.*`), billing screens, lifecycle guards | **Stripe** | workspace | active (C3 order-independence covered by signed-only dedupe + lifecycle tests) |
| `bypassBilling`, `bypassBillingGrantId`, `bypassBillingUntil` (mirror) | `platformGrantService.mirrorForOutcome` (grants), legacy `giveAccessRoutes.ts`, workspace PUT (audited) | legacy gates receive a **grant-derived** value (`usageBilling.ts`, `planCapacity.ts`); mirror disagreement reported by `adminDirectoryService.ts` | Grants (mirror is a copy) | workspace | active; direct legacy reads being retired (B6/C7) |
| `globalConfig.bypassBilling`, rate multipliers, caps | `PUT /api/v1/admin/global-config` (`adminRoutes.ts`) | `apiAuthenticate.ts` (global bypass), billing rate maths, command-center display | Config | deployment | active (global only, never per-workspace) |
| Dormant bulk baseline writer | `SystemCommandCenter.tsx` (`handleBulkApplyBaseline`) behind `WORKSPACE_POLICY_WRITES_AVAILABLE=false` | — | — | workspace | **dormant — must never be enabled as a shortcut (owner rule)** |

### 3. Grants (A5 durable tester/complimentary)

| Field / record | Writers (file) | Readers (file) | Authority | Scope | Status |
|---|---|---|---|---|---|
| `platformGrants` create/extend/revoke | `platformGrantService.ts` via `adminDirectoryRoutes.ts` (Zod reason ≥ 8 chars, idempotent, audited) + expiry cron `platformGrantExpiry` (`jobRegistry`/`jobSchedule`) | `entitlements.ts` resolver, directory list/detail/grant filters, panel Status/grant columns | Grants | `all_owned_workspaces` \| `selected_workspaces` | active (batch 2) |
| Tester classification | grant kind `tester` (+ `purpose`) | directory grant filter, resolver (meter untouched) | Grants | person | active; legacy "tester" mentions that exist only in audit text from `giveAccessRoutes` are **not** durable grants (flagged for C6) |

### 4. Credits, seats, quotas (A6 inventory)

| Field / record | Writers (file) | Readers (file) | Authority | Scope | Status |
|---|---|---|---|---|---|
| `computeCreditBalance` | `billingCompute.ts` (spend), `billingRoutes.ts` (grants/reset) | `apiAuthenticate.ts` gate, `billingCompute.ts`, telemetry display | Workspace counter | workspace | active |
| `aiCreditsGranted(+Month)` | billing grant paths (workspace write, audited) | AI routes/credits via grant-aware entitlement checks | Grants/Workspace | workspace | active |
| Seat limits (`maxSeats`, plan `limits.seats`) | workspace PUT (`AdminWorkspaceUpdateSchema`), plan defaults | `workspaceAdmin.ts` (402 `SEAT_LIMIT_REACHED`), `invites.ts` | plans.ts + override | workspace | active |
| `apiQuotaMonthlyLimitCents` / used | workspace PUT, billing reset | `usageBilling.ts` | Workspace + Config | workspace | active |
| Developer usage quota, plan-capacity quota interface | — | `planCapacity.ts`, `developerUsageQuota.ts` | plans.ts | workspace | **owned by #1337 (QT1/W11) — coordinated, not patched here** |
| Per-user monetary/compute limits | PUT users (compat) | none | — | person | dormant (E15) |

Full quota/limit gate inventory and which grant waives which gate (A6):
[`docs/QUOTA_LIMIT_INVENTORY.md`](QUOTA_LIMIT_INVENTORY.md). It is a documentation inventory; the
code owners remain `plans.ts`, `planCapacity.ts`, `aiCredits.ts` and the #1337 quota contract.

### 4b. A7 — Stripe lifecycle, grants and restore-on-revoke

- **Stripe is the authority for money.** `stripeWebhookRoutes.ts` and
  `subscriptionLifecycleService.ts` write `plan`, `subscriptionPlan`, `subscriptionStatus`,
  `planEndsAt` and `paymentStatus`. `createPlatformGrant`, `revokePlatformGrant`,
  `extendPlatformGrant` and `expireDuePlatformGrants` never write Stripe fields; they only write
  the grant row and the workspace mirror (`bypassBilling*`, `planBeforeGrant`, `plan`).
- **Renewal:** a paid `invoice.paid` renewal keeps the Stripe plan and tops up compute credits
  once per invoice (`recordSubscriptionRenewed`, renewal claim id). An active complimentary grant
  keeps the plan meter at the grant level while its mirror is active; the Stripe facts are still
  recorded and shown as `paid.*`.
- **Cancellation:** `customer.subscription.updated` with `cancel_at_period_end`/`cancel_at` keeps
  the plan and records `planEndsAt` until the paid period ends; the later canceled/deleted event
  clears the subscription pointer and status. A grant does not prevent cancellation and a
  cancellation does not revoke a grant automatically; each is an explicit, separately audited
  action. The Billing screen says Stripe charges remain separate from an access grant.
- **Restore-on-revoke:** `mirrorForOutcome` restores the plan meter only when the ended grant had
  displaced it, and chooses the **current** Stripe plan (`subscriptionPlan` only while
  `stripeSubscriptionId` is live) before the recorded `planBeforeGrant` baseline; otherwise it
  leaves the existing/audited override plan alone. Revoking one of several grants recomputes from
  the remaining active covering grants (including co-owners'). A tester grant never changes the
  plan meter.
- **Explicit confirmed billing actions only:** admin screens never cancel, refund or charge Stripe
  from an entitlement grant; the Manage Portal link is the only billing action surface and
  requires the operator's own Stripe session. No live billing path is triggered by tests.
- **Verified by:** `src/tests/acc7-platform-grant-lifecycle.test.ts` (restore current Stripe plan,
  stale `subscriptionPlan` ignored after cancellation, paid facts retained), `src/tests/acc6-admin-directory.test.ts`
  (drift and expiry), `src/tests/subscription-lifecycle.test.ts` and `src/tests/b7-customer-effective-policy.test.tsx`
  (customer status and wording).

### 4c. C4 — Authorization / RLS review of grant, directory, support, API-key and Flo surfaces

Recorded from the route, service and RLS inspection on this branch (no new access was added):

| Surface | Who may call | Boundary enforced | Evidence |
|---|---|---|---|
| `GET /api/v1/admin/users`, `/users/:id`, `/identity` | authenticated + `requireAdmin` (Supabase token and directory check) | admin-only; directory rows are metadata/relationships only, no transactions, bank lines, tax IDs or documents | `adminDirectoryRoutes.ts`, `adminDirectoryService.ts`; `acc6-admin-directory.test.ts`, `d1-admin-grant-api-matrix.test.ts` (signed-out/non-admin 401/403) |
| `POST /api/v1/admin/platform-grants` (and `/preview`, `/:id/extend`, `/:id/revoke`) | authenticated + `requireAdmin`; every write audited strictly in one transaction with idempotent operation key | admin-only; scope revalidated against ownership at commit; no direct browser DB writes; preview is read-only | `adminDirectoryRoutes.ts`, `platformGrantService.ts`; `acc7`, `acc6`, `d1-admin-grant-api-matrix.test.ts` |
| Support operations (`support` commands / routes) | workspace role policy enforced by `executeCommand`/route guards; support ticket rows are workspace-scoped | ordinary users cannot read another workspace; platform support does not receive broad accounting access | `src/server/commands/support.ts`, `supportThreads.ts`, `docs/security/authz-inventory.json` |
| API keys | scoped key + `apiKeyScope` + acting role; `workspace.apicreate` is person-scoped and refuses workspace-scoped keys | no admin-only route is reachable with an API key; scoped keys stay inside their workspace | `src/server/commands/workspaceApi.ts`, `docs/security/authz-reviewed-coverage.json` |
| Flo / assistant tools | command/tool policy and workspace membership; platform-admin tools are separate | Flo cannot grant entitlements or read another customer's books; assistant world boundary is fail-closed when enabled | `docs/security/flo-command-inventory.json`, `docs/MULTI_ENTITY_CUSTOMIZATION.md` |
| Restore / import | owner/accountant role for `workspace.restorebackup`; `PROTECTED_WORKSPACE_FIELDS` excludes ownership, membership, billing, plan, seats, credits, grant mirrors and Stripe facts; `platformGrants` is not a restorable collection | a crafted backup cannot grant admin, tester status, credits, paid plan or billing bypass | `src/server/services/workspaceRestoreService.ts`; `src/tests/workspace-restore.test.ts` “never restores ownership, roles, billing, entitlement grants, credits or overrides” |
| Support timeline (`GET /api/v1/admin/operations/timeline`) | platform admin, or a support role with `operations.view` | account, access, plan, sign-in, team and support events in full; every other audit row shows only what kind of event, who and when. The list of readable events is explicit (`SUPPORT_ACTIONS`), so a new event is hidden until someone adds it. **Until the closing PR this screen showed the full text of accounting events (customer names, amounts) to support roles.** | `adminOperationsService.ts`; `i1335-admin-closing-checks.test.ts` |
| Workspace view (`GET /api/v1/admin/workspaces/:id`) | platform admin | named administrative fields only; before, the whole stored workspace row was sent, with the customer's own settings | `adminTelemetryService.ts` (`DETAIL_FIELDS`); same test |
| Audit file (`POST /api/v1/admin/audit-logs/export`) | platform admin with a fresh two-step sign-in, and a written reason | metadata only, no descriptions or before/after values; at most 10,000 rows, and the file says when it was cut; the export writes its own audit row first | `adminAuditRead.ts`; same test |
| RLS (database) | workspace member/role policies in Supabase; browser direct DML refused on financial collections; admin directory reads go through the server | cross-workspace reads/writes denied at the database boundary | `supabase/tests/rls.test.sql`, `docs/SELLER_SECURITY_SHEET.md` |

Support-role capability checks (`supportRolesService.ts`, E6) and admin-assisted data-rights requests
(`dataRightsService.ts` / `adminOperationsRoutes.ts`, E12) are implemented. E12 now requires an
identity-verification method and reference on every new request (signed-in session, verified email
or support ticket), stores it on the request, records the method in the initial history note, and
records the method and reference in the audit details. An independent third-party security review (E16) remains open for
the owner.

### 5. Audit & operations

| Record | Writers | Readers | Notes |
|---|---|---|---|
| Audit rows (`writeAuditLogStrict` inside the mutating transaction; `writeServerAuditLog` outside) | every service above (role, suspend, grant, plan, credit, global-config changes) | audit tab (`SystemCommandCenter`), security tests (`aup19`, `sec13*`) | before/after minimal safe fields, actor, time, reason — no secrets |
| Idempotency keys (`executeIdempotent`, scoped operation keys) | role/plan/credit mutations | same services (replay returns first result) | C5: no misleading success on partial updates |

---

## Evidence

- Resolver, concepts and precedence: `src/lib/entitlements.ts` (header = A2/A3 text).
- Grants lifecycle: `src/tests/acc7-platform-grant-lifecycle.test.ts` (15/15).
- Directory, drift, orphans, filters: `src/tests/acc6-admin-directory.test.ts` (7/7).
- Suspension + sessions + fail-closed ban check: `src/tests/supabase-auth.test.ts`,
  `src/tests/security-sec13f-public-auth-and-account-routes.test.ts`.
- Claims/profile/index reconciliation: `src/tests/s27-platform-admin-management.test.tsx`.
- Legacy-limit removal and explicit operations: `src/tests/e15-misleading-limit-controls.test.tsx`.
- Route/authz inventory regenerated post-merge: `docs/security/authz-inventory.json` (1293
  entries; `authz-inventory.test.ts` + `authz-untested-ratchet.test.ts` 19/19).
- B5 workspace detail/defaults server + negative tests: `src/tests/acc6-workspace-defaults.test.ts`
  (signed-out/non-admin 403, preview/apply parity, idempotent replay, protected plan/balance/seats/
  paid facts preserved, audit records prior workspace values, grant coverage excludes strangers/expired).
- B3/E7 preview and tester cohort: `src/tests/b3-grant-management-panel.test.tsx`
  (`previews the before/after effect before confirming and shows the tester cohort details`).
- A4/D1 API matrix (real PostgreSQL): `src/tests/d1-admin-grant-api-matrix.test.ts`
  (future-owned workspace after grant, selected vs all scope, member vs owner, paid facts retained
  on revoke, tester does not raise plan meter, unauthorized callers refused, preview writes nothing).
- E14 live-vs-simulated telemetry: `src/tests/e14-admin-live-telemetry.test.tsx`.
- C6/D4 offline dry-run report: `scripts/grant-migration-report.mjs`,
  `scripts/grant-migration-report.test.mjs`, `docs/GRANT_MIGRATION_DRY_RUN.md`.
- C4 restore guard: `src/tests/workspace-restore.test.ts` protected-field test above.
- CI: run in this PR's GitHub Actions checks (draft tier quick checks; full tier when ready).

## Update 21 Dec 2026 (PR #1467): B3 credits, B4 step-up, B6/C7 retirement, D1/D3/D4

- **B3 explicit AI-credit grant:** `PlatformGrantRecord.aiCredits` (whole number 1–10,000,000,
  admin-chosen at grant time; no price/cost policy) is validated by
  `src/server/services/platformGrantCredits.ts`, stored on the grant and previewed per workspace
  (`platformGrantPreview.ts`). The existing `aiCreditsGranted` / `aiCreditsGrantedMonth` meter is
  the materialised mirror (marked by `aiCreditsGrantSource: 'platform_grant'`); `assistantUsage()`
  resolves active covering grants so expiry/revocation stop credits immediately. One credit system,
  not a second meter. Migration `20261221000003_admin_grants_credits.sql` adds a DB check constraint.
- **B4 admin step-up:** `src/server/services/adminStepUpService.ts` (`requireAdminStepUp`) enforces
  AAL2 person sessions with a fresh sign-in (default 900 s, no API key) on grant create/revoke/
  extend, plan override, suspension/reactivation/session revocation, identity reconcile and
  platform-admin role changes. Refusal: 403 `ADMIN_STEP_UP_REQUIRED` with reason
  `api_key | mfa_required | stale_auth`. Exact window and mandatory MFA enrollment remain owner
  policy decisions. Evidence: `b4-admin-step-up.test.ts`, `d1-admin-grant-api-matrix.test.ts`.
- **B6/C7 retired give-access:** `POST /api/v1/admin/give-access` now answers `410
  LEGACY_GIVE_ACCESS_RETIRED` with canonical replacements and writes nothing
  (`legacyGiveAccessCompat.ts`, `giveAccessRoutes.ts`); `GiveAccessPanel` renders the canonical
  `GrantManagementPanel`; plan override uses canonical `POST /api/v1/admin/plan-overrides`;
  admin roles use `PUT /api/v1/admin/users/:userId/role`. `giveAccess()` remains only as a
  deprecated in-process adapter for historical tests. Evidence: `b6-give-access-retired.test.ts`,
  `b3-grant-management-panel.test.tsx`, `s27-platform-admin-management.test.tsx`.
- **D1 matrix:** `d1-admin-grant-api-matrix.test.ts` fails instead of skipping in CI when
  `LF_TEST_DATABASE_URL` is absent; `scripts/d1-admin-grant-matrix-ci.mjs` and
  `docs/D1_ADMIN_GRANT_MATRIX.md` record the real-PostgreSQL coverage and CI step.
- **D3 journeys:** `e2e/d3-admin-grant-journey.spec.ts` and
  `e2e/d3-customer-billing-journey.spec.ts` (mocked APIs, no live billing).
- **D4 comparison:** `scripts/grant-migration-report.mjs` compares current stored policy with the
  proposed canonical resolver outcome per exported workspace; read-only, no writes.

## Update 21 Dec 2026 (follow-up branch `feat/commercial-pricing-enforcement`)

- **CR6 enforcement:** existing plan limits in `src/lib/plans.ts` are now enforced with authoritative
  counts and the same effective-plan/grant answer (`src/server/services/planLimitEnforcement.ts`):
  storage on `document.save`, email-receipt attachment and vendor portal upload; firm clients on
  `seller.provisionclient`; owned entities on `workspace.create` and `workspace.apicreate`; monthly
  outbound emails against `limits.emailsPerMonth` (50/500/2,500/10,000), including document/reminder
  emails, immediate notice emails, the daily notice digest and scheduled report emails. Refusals are
  HTTP 402 with stable codes (`STORAGE_CAPACITY_EXCEEDED`, `FIRM_CLIENT_CAPACITY_EXCEEDED`,
  `ENTITY_CAPACITY_EXCEEDED`, `EMAIL_CAPACITY_EXCEEDED`) and a plain-language reason; covering
  grants/legacy bypass still waive the gates. Payment-volume enforcement moved with its migration to
  draft PR #1549; this PR does not ship that policy. No plan price or add-on was changed.
- **CR6 storage aggregate:** every file writer stores the measured exact size as `storageBytes`;
  live PostgreSQL sums that cached number in SQL without loading file bodies. Legacy rows without
  the cache are measured once and written back in the same transaction. Memory/sandbox transactions
  use the same cache with a row walk.
- **CR6 email allowance:** `assertEmailAllowance` counts sent events with SQL `count(*)` on live
  PostgreSQL (row walk only on MemoryDb/sandbox). Document emails, immediate notices, daily digests
  and scheduled reports all check and log against the same workspace monthly allowance.
- **CR6/CR9 usage consistency:** `workspaceUsage` counts entities and firm clients with the same owned,
  seller-provisioned and non-deleted rules as enforcement, and the rental-unit compatibility field is
  gone. Trade-neutral guard test added for posting/permission/limit/price code (ANY-6).
- **E15 preview gate:** `GrantManagementPanel` requires a current, acceptable before/after preview
  (`ok: true`) before creating a grant; a changed form invalidates the preview.
- **B4 orphan-scan step-up:** `POST /api/v1/admin/integrity/orphan-scan` now requires
  `requireAdminStepUp` (`b4-admin-step-up.test.ts`).
- **E14 wording:** the live telemetry list now says simulated events are counted separately.
- **#1319 export mode:** `scripts/close-automation-measure.ts --input <export.json>` measures a real
  workspace export without a database; see `docs/CLOSE_AUTOMATION_MEASUREMENT.md`.
- **Audit wording:** `docs/SECURITY_PRIVACY_AUDIT_PR_1467.md` now says a foreign group workspace is
  skipped (ignored) and not billed, matching `sellerMeteringService.ts`.
- **Not changed:** no prices, charges, Stripe mode, customer access or production data.

## Closing check of #1335 (24 Dec 2026)

**Before and after (D5).** Before #1335 each screen and each limit decided for itself from `bypassBilling`, `plan` and
the Stripe fields. Now one function answers, `resolveEffectiveEntitlement` in `src/lib/entitlements.ts`, and everything
below reads that answer:

| Question | Before the closing check | Now |
|---|---|---|
| What an administrator sees in the workspace list | first 100 workspaces, invented defaults ("sandbox", 3 seats, 1 user), every ledger row of 30 workspaces downloaded every 15 seconds to count them | every workspace by page and search, counted by the database, plan and seats from the resolver, "Not set" when nothing is stored |
| What a workspace's page says | raw stored row; grants only if among the newest 200 of the platform | administrative fields, plan in force and its source, whether Stripe still charges, every covering grant |
| What the customer's Billing, Team and Usage screens say | three different wordings | one wording (`src/lib/planSourceText.ts`) |
| What the migration report proposes | its own copy of the rules, which had drifted | the same resolver |
| Free access by a bare flag | `PUT /admin/workspaces/:id` accepted `bypassBilling: true` with no reason and no end | refused; only a grant gives free access |
| A grant confirmed on one set of workspaces | written to whatever the person owned at that moment | refused when the set changed since the preview |
| A grant or suspension for an id nobody uses | recorded | refused (404) |

**Evidence (E16).** `src/tests/i1335-admin-closing-checks.test.ts`, on real PostgreSQL with made-up accounts: 120 workspaces
paged and searched, a grant older than 210 newer ones, 400 accounting events in a support timeline with none of their text
shown, the audit file, and the customer's answer next to the administrator's in ten cases (free, alias, paid, override, legacy
bypass, paid with a grant, paid tester, co-owner's grant, ended grant, kept legacy bypass). `scripts/grant-migration-report.test.mjs`
checks the report against the resolver.

**Exceptions, on purpose.**
- Requests and server errors in the workspace list come from the last 100 requests one server instance answered. The screen says so.
- Bulk writes to all workspaces stay switched off.
- The four questions under "Open owner decisions" and the live migration (C6) wait for the owner.
- The review above is by the author. The independent one (D5, E16) is for AI #1 or an outside reviewer.
