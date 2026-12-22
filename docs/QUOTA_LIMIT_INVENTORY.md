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
| Companies / entities | `workspaceGroups.workspaceIds`, `workspace.entityCount`/`maxEntities` | `planCapacity.ts` `entities` middleware (when wired); `workspaceUsage` display | `limits.entities + extraEntities` or `maxEntities` | Yes | Yes | Approved commercial policy pending (#1423 CR-D4/CR9). Do not enable new caps blindly. |
| Accounting-firm client books | `workspace.firmClientCount`/`maxFirmClients` | `planCapacity.ts` `firmClients`; `workspaceUsage` display | `limits.firmClients + extraFirmClients` or `maxFirmClients` | Yes | Yes | No production writer found for `firmClientCount`; treated as legacy/display until approved. |
| Generic dimension values (branch, vehicle, project …) | `dimensionNodes` | None: the old rental-unit count was removed from the plans and the usage answer (22 Dec); old stored fields are ignored | None | n/a (not a gate) | n/a | CR-D4 decision: not a billing unit; no per-label cap for any trade. |
| Monthly online payment volume | `payments` rows (counted online payments, current UTC accounting month), plus active reservations | `paymentVolumeEnforcement.ts` `assertPaymentVolumeCapacity` / `reservePaymentVolumeCapacity` on public invoice checkout and vendor payout runs; `platformFeeBps` applies to card fees separately | plan fee bps + `paymentVolumeCents` (or explicit `maxMonthlyPaymentVolumeCents`) | Yes | Yes | Cap currency is the workspace currency (USD if unset). Plan allowance is USD cents and converts at the first day of the month with `lookupFreeFxRate('USD', currency, YYYY-MM-01)`; each payment converts with its recorded `paymentExchangeRate`/`exchangeRate`. A missing rate refuses 409 `PAYMENT_VOLUME_RATE_UNAVAILABLE` instead of guessing. Confirmed failed payouts do not count, and a retry reserves again; unknown outcomes stay counted until reconciled. This draft branch leaves the owner warning-vs-refusal policy open. |
| Ledger transactions / API monthly quota | `quotaMeters` (per workspace + UTC month), `apiQuotaMonthlyLimitCents` | `requirePlanCapacity('transactions')` only when an explicit monthly quota is configured; slot taken in the save transaction (`commandExecutor.ts`, `monthlyEntryQuota`) | explicit tenant quota; standard plans unlimited | Yes | Yes | QT1 (#1337): atomic slot inside save transaction; friendly pre-check is advisory only. |
| Document storage | `workspace.currentStorageMb`, `maxStorageMb`, `documents` rows (inline base64 JSONB path) | `planCapacity.ts` `storage`; `workspaceUsage` display | `limits.storageMb` or `maxStorageMb` | Yes | Yes | No approved production meter/writer found yet; CR6 defines real measurement before charging or blocking. |
| Compute / API cents (`computeCreditBalance`, `apiQuotaTotalCentsUsed`) | `billingCompute.ts`, `usageBilling.ts` (sharded counters), `billingRoutes.ts` (grant/reset) | `apiAuthenticate.ts`, `usageBilling.ts` charge path, telemetry display | workspace counter + global config multipliers | Yes (charge zeroed) | Yes (charge zeroed) | Counter is durable usage evidence; global config bypass is deployment-wide only. |
| API requests per day / developer usage quota | `scripts`/counter in `developerUsageQuota.ts` and route limits | `developerUsageQuota.ts` / rate limiter middleware; documented in `docs/runbooks/quota-units.md` | plan + workspace overrides | Yes if gate checks the shared bypass answer | Yes | Owned by #1337 (W11/QT1); not modified here. |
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

1. Approved per-plan allowances for seats, independent books, storage, AI turns/cost, bank
   connections, email/API and heavy reports (#1423 CR-D4/CR6/CR11).
2. Whether any separate legal-entity limit is sold, and its price.
3. Whether tester grants keep a plan-derived AI ceiling at the workspace's stored plan or a fixed
   tester cohort ceiling (current code keeps the plan-derived ceiling and does not raise the plan).
4. Seat policy on Free (plan lists 1; invite helper floors at 5) — #1423 CR5.
