# The monthly entry quota: units and rollout

Status: **open for owner sign-off** (raised by the review of PR #1340, finding P2). Until the owner confirms
the two decisions below, the behaviour described here is what ships and what the tests pin.

The field is `workspaces.apiQuotaMonthlyLimitCents`. It is entered as dollars in the platform console
(`WorkspacePolicyDialog` multiplies by 100) and stored in cents. **Nothing sets it by default**: no plan carries
a value, and `requirePlanCapacity('transactions')` only activates when a tenant has one explicitly configured.
Standard plans leave ledger entries uncapped (Strategy 7), so automation is never penalized.

## Decision 1 — one metered entry costs $1 of the field (100 cents)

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

**If the owner decides the field should mean "cents per entry" instead** (1 entry per cent, i.e. 100 entries per
dollar), the change is `ENTRY_CHARGE_CENTS = 1`; no other call site changes. Making the two budgets one
budget is a larger change and out of scope for #1337.

## Decision 2 — the meter starts when it is deployed; nothing is back-filled by inference

The meter is a counter document per workspace per month (`quotaMeters`), written only inside the same
transaction as the entry it counts. The first month a workspace's counter is written it records
`cutoverFrom = YYYY-MM`, so the month a tenant started being metered is visible on the counter itself.

Entries saved **before** this deploy carry no manual-journal marker. Those rows cannot be told apart from
automated postings (invoice accruals, payments, cost of goods sold) by any field they hold: the review, and the
QT1 design, forbid inferring provenance from missing metadata — and in the real database a missing JSON key is
not even expressible as a filter (`== null` never matches an absent `jsonb` key). Any "reconstruct this month"
query would therefore be a guess that either over-charges tenants for their invoices or overlooks real journals.

So the rollout policy is an **explicit cutover**, not a silent reset:

1. The meter is authoritative from the first month it observes a workspace. That month starts at zero unless
   an operator seeds it (step 2).
2. If a tenant must carry forward usage from the month of deployment, an operator seeds the counter once, from
   a **human-reviewed** number — the journals support can see in the tenant's own ledger — with a one-off
   insert into `quotaMeters` (`id = qm_<YYYY-MM>_<sha256(workspaceId, month) prefix>`, `count` = reviewed
   journals). There is no API that lets a client set it, and the counter never decreases afterwards.
3. The month rolls over on the server's UTC clock (`quotaMonth()`), the same clock the old `monthly` filter
   used, so year boundaries and timezone edges behave as they did.

The consequence to accept: for the month a tenant is first metered, only its post-deploy journals count unless
an operator seeds the counter. Because the field is opt-in per tenant (see above), that set is small and
support-led, which is why a cutover is safe here where a general backfill would not be.
