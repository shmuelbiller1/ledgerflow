# Quota and limit gate inventory (#1335 A6)

Status: documentation inventory of every quota/limit gate found on main at this branch. It does
not add, raise or enforce any limit. Plan definitions live in `src/lib/plans.ts`; the one
effective-entitlement policy is `src/lib/entitlements.ts` (`resolveEffectiveEntitlement`). Where a
grant waives an ordinary workspace gate, `workspaceGrantState` / `workspaceBillingBypassed`
(`src/server/services/platformGrantService.ts`) is the single bypass answer. Tester grants waive
ordinary workspace billing gates but **never** waive external-AI spend/turn ceilings
(`aiSpendBypassed`).

Coordination: #1423 CR6/CR9 owns the approved commercial resource definitions (storage, AI,
bank connections, email/API, heavy reports, independent books, seats). This inventory records the
gates as they exist today so enforcement and display can be reconciled without a second system.

| Gate / resource | Storage and writer | Reader / enforcement | Plan basis | Waived by complimentary grant? | Waived by tester grant? | Notes / safety ceiling |
|---|---|---|---|---|---|---|
| Seats (workspace members) | `workspaces.members`/`roles`; `workspace.addmember` and invites (`workspaceAdmin.ts`, `invites.ts`), admin workspace PUT (`maxSeats`) | `workspaceAdmin.ts` invite/addmember; `billingRoutes.ts` status seat limit; `planCapacity.ts` `seats` middleware | `seatLimitFor(plan, maxSeats)`; explicit `maxSeats` wins | Yes (bypass) | Yes (bypass) | Plan table lists 1/5/25/1000; the shared helper floors at 5 unless `maxSeats` is set — see #1423 CR5 for owner seat policy. |
| Companies / entities | `workspaces` rows owned by the user, durable seller/client markers | `planLimitEnforcement.ts` `assertEntityCapacity` on `workspace.create` and `workspace.apicreate`; `workspaceUsage` uses the same owned, non-seller-provisioned, non-deleted count | `limits.entities + extraEntities` or `maxEntities` | Yes | Yes | Approved counts are the final plan table (#1518). Seller-provisioned books stay firm clients, not extra owned entities. |
| Accounting-firm client books | `workspaces.provisionedBySeller.sellerWorkspaceId` (durable marker) | `planLimitEnforcement.ts` `assertFirmClientCapacity` on `seller.provisionclient`; `workspaceUsage` uses the same durable non-deleted count | `limits.firmClients + extraFirmClients` or `maxFirmClients` | Yes | Yes | No reliance on the old `firmClientCount` mirror; retained fields are not counted. |
| Generic dimension values (branch, vehicle, project …) | `dimensionNodes` | None: the old rental-unit count was removed from the plans and the usage answer (22 Dec); old stored fields are ignored | None | n/a (not a gate) | n/a | CR-D4 decision: not a billing unit; no per-label cap for any trade. |
| Monthly online payment volume | `payments` rows (counted online payments in the accounting month), plus active reservations | `paymentVolumeEnforcement.ts` `assertPaymentVolumeCapacity` / `reservePaymentVolumeCapacity` on public invoice checkout and vendor payout runs; `platformFeeBps` applies to card fees separately | plan fee bps + `paymentVolumeCents` (or explicit `maxMonthlyPaymentVolumeCents`) | Yes | Yes | Owner chose the refusal policy: over-limit payments and payouts are refused (402 `PAYMENT_VOLUME_CAPACITY_EXCEEDED`). Cap currency is the workspace currency (USD if unset). The plan allowance is USD cents and converts at the first day of the month with `lookupFreeFxRate('USD', currency, YYYY-MM-01)`; each payment converts with its recorded `paymentExchangeRate`/`exchangeRate`, and payouts reserve in their bills' currency and rate. A missing rate refuses 409 `PAYMENT_VOLUME_RATE_UNAVAILABLE` instead of guessing. Verified legacy payouts (stored transfer reference and `payoutTransfer.state` `'sent'`) count. Only confirmed processor refusals (no reference, `refused` state) stay outside usage; a void of a processed payment keeps its volume counted. Unknown outcomes stay counted until reconciled. |
| Ledger transactions / API monthly quota | `quotaMeters` (per workspace + UTC month), `apiQuotaMonthlyLimitCents` | `requirePlanCapacity('transactions')` only when an explicit monthly quota is configured; slot taken in the save transaction (`commandExecutor.ts`, `monthlyEntryQuota`) | explicit tenant quota; standard plans unlimited | Yes | Yes | QT1 (#1337): atomic slot inside save transaction; friendly pre-check is advisory only. |
| Document storage | `documents.storageBytes` cached exact byte size written by attachment save/replace, email-receipt attachment and vendor portal upload; legacy rows without it are measured once and saved | `assertStorageCapacity` on `document.save`, email-receipt attachment and vendor portal upload; live PostgreSQL sums cached `storageBytes` in SQL without loading file bodies; rows without the cache are read once, measured and written back in the same transaction; `workspaceUsage` display reads stored `currentStorageMb` | `limits.storageMb` or `maxStorageMb` | Yes | Yes | `storageBytes` is measured from recorded `sizeBytes` and decoded data-URI bytes, so a supplied size can never lower the real bytes. A supplied `currentStorageMb` mirror is not the enforcement count. |
| Compute / API cents (`computeCreditBalance`, `apiQuotaTotalCentsUsed`) | `billingCompute.ts`, `usageBilling.ts` (sharded counters), `billingRoutes.ts` (grant/reset) | `apiAuthenticate.ts`, `usageBilling.ts` charge path, telemetry display | workspace counter + global config multipliers | Yes (charge zeroed) | Yes (charge zeroed) | Counter is durable usage evidence; global config bypass is deployment-wide only. |
| API requests per day / developer usage quota | `scripts`/counter in `developerUsageQuota.ts` and route limits | `developerUsageQuota.ts` / rate limiter middleware; documented in `docs/runbooks/quota-units.md` | plan + workspace overrides | Yes if gate checks the shared bypass answer | Yes | Owned by #1337 (W11/QT1); not modified here. |
| Monthly outbound emails | `emailEvents` with `event: 'sent'` (workspace, current UTC month) | `assertEmailAllowance` (SQL `count(*)` on live PostgreSQL, row fallback on MemoryDb/sandbox) before document invoice/statement/receipt/remittance sends, immediate notice emails, daily notice digest (one count per included workspace) and scheduled report emails; each delivered email logs an `emailEvents` sent row with workspace and kind | `limits.emailsPerMonth` (50 / 500 / 2,500 / 10,000) | Yes | Yes | Counted sends: document emails, immediate notices, digest, scheduled reports. Failed/refused attempts do not count. Public free-invoice email limits are separate per-token limits. |
| Assistant model turns | `billingLedgerTraces` `ASSISTANT_TURN` rows current UTC month | `planCapacity.ts` `assistantUsage` / `assistantLimitRefusal` / `reserveAssistantModelTurn` | `assistantModelTurnsPerMonth` or `maxAssistantModelTurns` | Yes, unless tester | **No** (`aiSpendBypassed` false for tester) | Safety ceiling: reservation row under advisory lock prevents concurrent overspend; code/cache answers free. |
| Assistant estimated cost | same traces (`costCents`, unpriced count) | `assistantUsage`, `assistantLimitRefusal` | `assistantCentsPerMonth` or `maxAssistantCents` | Yes, unless tester | **No** | Provider-missing cost is shown as unpriced, never guessed; CR7 reconciles with invoices. |
| AI credits | `billingLedgerTraces` (`aiCredits`, holds), workspace `aiCreditsGranted(+Month)`, `aiCreditsPlanOverride`, markup | `aiCreditBalance` (`src/lib/aiCredits.ts`), `assistantLimitRefusal`, `assistantUsage` | plan included credits + explicit workspace grant/override | Yes unless `aiUnlimited`/tester behavior applies | **No** (tester keeps credits bounded) | Failed turns are not charged; unresolved holds lapse after 10 minutes; explicit per-workspace `aiUnlimited` is a separate override. |
| Global registration / free workspace caps | `globalConfig.maxRegistrationLimit`, `freeWorkspaceTxCap` | global config routes and any registration gate that reads `globalAdminConfig` | deployment config | n/a | n/a | Deployment-level safety; admin PUT updates an audited global doc. |
| Request rate limits | in-memory/shared limiter keyed by user/workspace/route | `src/server/middleware/rateLimit*.ts` | deployment/route policy | No (safety) | No (safety) | Never waived by a grant; protects shared infrastructure. |
| Admin workspace policy defaults | `admins/workspaceDefaults` (`concurrentUserLimit`, `apiQuotaMonthlyLimitCents`, multipliers, `freeWorkspaceTxCap`) | `adminRoutes.ts` GET/PUT defaults; workspace detail panel | operator defaults | n/a | n/a | B5: applies only operational policy fields; never touches plan, balances, seats, subscriptions or grants. |
| Assistant world read boundary | `workspace.allowedWorldPaths` | assistant read tools (`docs/MULTI_ENTITY_CUSTOMIZATION.md`) | workspace policy | No | No | Fail-closed data-scope boundary, not a billing meter. |

## Not gates (explicitly outside this inventory)

- Ledger entry counts on standard plans are unlimited (`plans.ts` `transactions: null`); only an
  explicit API quota meters manual API journal saves.
- Ordinary dimension values (property, vehicle, project, custom axes) are customer coordinates,
  not a commercial resource (CR-D4).
- Payment processing fees (CR-D1) and the platform's own Stripe subscription are commercial/billing
  facts, not quota gates; live billing changes need owner approval.

## Open owner decisions (not guessed here)

1. Yearly prices for the final plan table (#1423 CR9); monthly prices are already in `plans.ts`.
2. Whether any separate legal-entity limit is sold, and its price.
3. Whether tester grants keep a plan-derived AI ceiling at the workspace's stored plan or a fixed
   tester cohort ceiling (current code keeps the plan-derived ceiling and does not raise the plan).
4. Seat policy on Free (plan lists 1; invite helper floors at 5) — #1423 CR5.
5. Stripe card-fee payer (CR-D1), second Supabase project (CR-D2), emailed PDF link token, and the
   other items in the PR body's "Needs Shmuel decision" list.
