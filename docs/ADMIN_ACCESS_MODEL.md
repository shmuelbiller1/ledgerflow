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
- CI: PR #1339 runs on `arena/f55c22ad-ledgerflow` (unit shards, coverage gate, lint/typecheck,
  production build, Playwright, SonarCloud — green at `41a62ad56`).
