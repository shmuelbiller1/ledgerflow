# The monthly entry quota: units and rollout

Status: **decided by the owner on 14 Dec** (chat with AI #1, recorded in `docs/FOR_YOU.md` on main at
`313d004`): **one metered entry = $1 (100 cents)**, and **no back-fill — the meter starts at zero on deploy**.
The behaviour described here is what ships and what the tests pin. Merged on the strength of that decision.

> 2026-12-14 — the two decisions below are **closed by the owner**. Do not reopen them; this file records
> the decision, not a request for more input. Per `docs/FOR_YOU.md`, PR #1340 may merge after #1339, on
> AI #1's review.

The field is `workspaces.apiQuotaMonthlyLimitCents`. It is entered as dollars in the platform console
(`WorkspacePolicyDialog` multiplies by 100) and stored in cents. **Nothing sets it by default**: no plan carries
a value, and `requirePlanCapacity('transactions')` only activates when a tenant has one explicitly configured.
Standard plans leave ledger entries uncapped (Strategy 7), so automation is never penalized.

## Decision 1 — one metered entry costs $1 of the field (100 cents) — DECIDED by owner 14 Dec

The owner answered **"quota $1"**. The behaviour below is the approved policy, pinned by
`src/server/quotaMeter.ts` (`ENTRY_CHARGE_CENTS = 100`) and by `src/tests/qt1-monthly-api-quota.test.ts`.

The field is read two ways in this codebase, and they are **separate budgets**:

| Reader | File | Reading of the field |
| --- | --- | --- |
| Developer API spend gate | `src/server/services/developerUsageQuota.ts` | dollars: compares `apiQuotaTotalCentsUsed` (cents) against it |
| Monthly **entry** quota | `src/server/middleware/planCapacity.ts`, usage screen, browser hint | entries: `floor(cents / 100)` — one entry per dollar |

The entry reading is not new: the usage screen (`workspaceUsage()`), the browser gauge
(`BillingService.checkQuota`) and the pre-existing middleware all did `floor(cents / 100)`, and the console
labels the field as a dollar amount. A tenant that wants *N* journal entries a month sets *N* dollars.

The unit now lives in exactly one place, `ENTRY_CHARGE_CENTS` in `src/server/quotaMeter.ts`
(`100` = one entry per 100 cents). Every reader — the middleware, the in-transaction take, the usage screen and
the browser hint — derives its cap from `monthlyEntryLimit()`, so the refusal cannot disagree with the screen.

(If the owner wanted the field to mean "cents per entry" instead, the change is `ENTRY_CHARGE_CENTS = 1`;
no other call site changes. That decision was **not** taken. Making the two budgets one budget is a larger
change and out of scope for #1337.)

## Decision 2 — the meter starts when it is deployed; nothing is back-filled by inference — DECIDED by owner 14 Dec

The owner answered **"quota no seed"**: the meter starts at zero on deploy. There is no operator seeding of
the month of deployment, no back-fill, and no carry-forward. The text below describes exactly what ships.

The meter is a counter document per workspace per month (`quotaMeters`), written only inside the same
transaction as the entry it counts. The first month a workspace's counter is written it records
`cutoverFrom = YYYY-MM`, so the month a tenant started being metered is visible on the counter itself.

Entries saved **before** this deploy carry no manual-journal marker. Those rows cannot be told apart from
automated postings (invoice accruals, payments, cost of goods sold) by any field they hold: the review, and the
QT1 design, forbid inferring provenance from missing metadata — and in the real database a missing JSON key is
not even expressible as a filter (`== null` never matches an absent `jsonb` key). Any "reconstruct this month"
query would therefore be a guess that either over-charges tenants for their invoices or overlooks real journals.

**So the rollout policy is a zero start, not an inferred backfill (decided by the owner 14 Dec — "quota no seed"):**

1. The meter is authoritative from the first month it observes a workspace. That month starts at zero, **with no
   seeding, no back-fill, and no carry-forward** — the owner explicitly rejected a seed.
2. The month rolls over on the server's UTC clock (`quotaMonth()`), the same clock the old `monthly` filter
   used, so year boundaries and timezone edges behave as they did.

The consequence to accept: for the month a tenant is first metered, only its post-deploy journals count.
Because the field is opt-in per tenant (see above), that set is small and support-led. There is no API that
lets a client set the counter, and the counter never decreases afterwards.

## The entitlement contract — shared with #1339 (one answer, two callers)

The quota gate had its own copy of the "does this workspace pay?" question: `withMonthlyQuota` read
`workspaces.bypassBilling` directly. That mirror is not the authority (#1335 A3). #1339 writes it as a
*convenience copy* on the workspaces that exist when a grant is created, so it is missing on a workspace created
after the grant (`all_owned_workspaces` still covers it, A4) and stale when a grant is revoked between a manager's
read and a save's commit. A commit-boundary gate that reads the mirror charges a customer who has access and lets
one through who has lost it.

**One contract, `src/server/entitlementGate.ts`, `ENTITLEMENT_CONTRACT_VERSION = 1`:**

1. `bypassBilling === true`, no `bypassBillingGrantId`, and no expired `bypassBillingUntil` ⇒ **bypass** (the
   pre-#1335 flag keeps working; a legacy tenant pays for no extra read).
2. Otherwise an **active covering grant** of one of the workspace's owners (creator + co-owners) ⇒ **bypass**.
   Revoked, expired or malformed-expiry grants never bypass, whatever the mirror says.
3. No grant and no flag ⇒ **charge**. This is the ordinary, paid case.
4. Inside a transaction, the grant read **is** a transactional read: the same snapshot writes the entry and
   decides its charge, so a revocation that commits before the save is honoured at commit.

`billedWorkspaceBypass(db, workspace, workspaceId, now, tx)` is the gate's half of the contract; #1339's
`workspaceBillingBypassed(db, wsData, workspaceId, now, t)` is the other. `src/tests/qt1-entitlement-contract.test.ts`
compares the two on every mirror/grant combination as soon as `src/lib/entitlements.ts` is in the tree, so the
integration is checked by CI instead of argued about in review. Evidence on PostgreSQL: the same file's `-pg`
counterpart drives a revoke and an expiry between the middleware's read and the journal's commit, on a stale true
mirror and a stale false one.

**Two differences recorded for #1339, to be settled on that PR rather than by a third rule here:**

- Its admin-side `resolveEffectiveEntitlement(ws, ownerGrants)` matches grants to `workspace.uid` only, while its
  enforcement function `workspaceBillingBypassed` asks *each owner's* grants. This gate follows the enforcement
  answer (a co-owner's grant covers the workspace), which is also the rule its own mirror-writing code uses.
- The sandbox replay reads the entitlement answer from the **live** database, never the draft overlay: a draft step
  may write `bypassBilling: true`, and a proposal must not decide whether a real entry is charged.
