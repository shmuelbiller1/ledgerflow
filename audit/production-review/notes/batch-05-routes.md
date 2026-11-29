# Batch 05: server routes (done)

Scope: the 75 files in `tools/groups.json` "05 Server routes", plus `server.ts` mounts.
Method: mount map (which routers mount with or without auth), `tools/route_sweep.py` (handlers that read a
workspace or record id without an authorization helper), then a full read of every public or unauthenticated
endpoint and every money path.

## Mount map (server.ts)
- Mounted **with** `apiAuthenticate` or `authenticate`: math, billing, currency, tax, plaid, reports, balances, workspaces (and every
  `/:workspaceId/...` sub-router, each behind `requireWorkspaceRole(...)` with `mergeParams: true`), account, commands,
  transactions, revenue, consolidation, lease, inventory, repost, fx, support, payments, documents, open-items.
- Mounted **without** auth (each checked below): `statusRouter` (`/api/health`, `/api/v1/public/status`; schedule is behind
  apiAuthenticate), `publicInvoiceRouter` (+ portal and estimate), `emailWebhookRouter`, `aiRouter` (own `requireAiUser`),
  `invitePublicRouter`, `cronRouter`, plus the self-registering `register*Routes` (each declares its own auth per route).
- Sweep: every suspect gates through `validateWorkspaceMember`, `allowMember` (balances) or `requireWorkspaceRole` at mount, or is a
  token-bearer public route. No unauthenticated workspace read or write found.

## Findings
- **PR-032** (Low): `billing/verify-session` accepts an invoice-payment Checkout session as a plan purchase (+1,000,000
  credits). Probe P-05-1.
- **PR-033** (Low): `/api/upload-bank-csv` reads day-first dates as month-first; all-12-or-under files are silently misdated.
  Probe P-05-2.
- **PR-034** (High): `payments/payout-run` sends the Stripe transfer before the payment is validated and booked. This bypasses bill
  approval, leaves unbooked cash out, and pays twice on a date-corrected retry. Probe P-05-3. `paymentRoutes.ts` is outside the
  NOT REVIEWED list (the earlier audit marked it PARTIAL and did not flag this); found while following the money path from billing and public invoices.
- **PR-035** (High): `GET /workspaces/:id/export` (JSON backup) checks membership only, so a viewer downloads `employees` (salary,
  garnishments, bank routing and account) and `payRuns`, which RLS and the payslip route keep from viewers. Probe P-05-4.
  workspaceApiRoutes.ts was NOT REVIEWED in the earlier audit.

## Checked, no finding
- emailRoutes: the webhook secret uses a constant-time compare. Info: the legacy `?token=` can reach proxy logs. Send and log
  routes use merged `:workspaceId`; the writer role is checked in documentEmailService (batch 06).
- publicInvoiceRoutes: the token regex `pay_…`; draft, void and cancelled invoices are hidden. The pay route checks payable status,
  `isLocked`, amount due > 0 and a connected account; the Checkout amount is the server-computed amount due in the invoice
  currency's ISO minor units (same scale Stripe uses; JPY whole yen). Info: 3-decimal currencies (KWD/BHD/JOD) need amounts
  divisible by 10 at Stripe.
- stripeWebhookRoutes: signature verified with the raw body; invoice payments go through `recordStripeInvoicePayment`
  (`onlinePaymentService.ts:74-160`: per-event idempotency, currency must match, overpayment flagged `refundReview`, the
  invoice's workspace must match the metadata). Subscriptions: session claim id shared with verify-session (AUP-15).
  Info: `customer.subscription.updated` is ignored (plan changes made in the Stripe portal are not mirrored; checkout uses
  inline `price_data`, so the portal likely cannot switch plans).
- invitePublicRoutes: GET shows the invite to the token holder (by design); accept runs `invite.accept`.
- cronRoutes: `Bearer CRON_SECRET`, constant-time compare.
- plaidWebhookRoutes: ES256 JWT, kid lookup, 5-minute max age, body SHA-256 compare (Plaid's documented scheme). Info: a
  cached key is never re-checked for later expiry.
- telemetryRoutes: rate-limited and PII-scrubbed. Info: the client chooses the record id (`doc(rawData.id).set`), so a known
  error-log row can be overwritten anonymously; `metadata` is stored unscrubbed.
- registrationStatusRoutes, apiStatusRoutes, statusRoutes, ledgerMatchRoutes: OK (`authorizeWorkspace`; read-only).
- aiRoutes: `requireAiUser` plus membership; credit check then decrement. Info: concurrent requests can overdraw; the
  weight is fixed regardless of payload size; viewers can spend credits.
- brainRoutes: `authorizeWorkspace` plus `chargeUsageAndTrace`. OK.
- giveAccessRoutes: admin only, strict audit, claim rollback. OK.
- externalDataRoutes: host-pinned `safeFetch`; endpoint allowlist. Info: the full-URL cache key means `&x=n` busts the
  cache, so any signed-in user can spend the paid apilayer quota; `historical` for today is cached for a year.
- logsUploadRoutes `/api/v1/logs`: `authorizeWorkspace`. Upload: membership checked when `workspaceId` is sent; parses only,
  no writes (PR-033 for dates).
- metricsAuditRoutes: `loadQueriedWorkspaceLedger` / `authorizeWorkspace`; the job poll checks the job's workspace. Info
  (lead): `new Date(t.date)` against local month arithmetic gives a boundary off by hours.
- developerApiRoutes: projects, ledger and the chart register authorize then delegate to commands. OK.
- adminRoutes users and role: admin only; role limited to client or admin; `users` and `admins` kept in sync; claims updated. **Caveat
  closed:** `users.role` is written only by admin routes and give-access; `public.users` RLS is `self_read` with a SELECT-only
  grant to `authenticated`, and no command writes `role` except `user.preferences` creating a missing row with
  `role: 'client'`.
- paymentRoutes volume-summary, plaidRoutes `/banks`, repost queue, workspace roles GET, payRun payslip (run workspace
  checked): OK.

- documentRoutes: zip (100 ids max) and pdf check membership, every document's workspace, and payment and bill workspaces for cheques; viewers get a copy mark. OK.
- customerPortalRoutes, estimateSignRoutes, invitePublicRoutes: public 500s echo internal messages, **added to PR-019** (caveat closed).

- taskRoutes (tasks, watching, entry-links, time): every by-id handler goes through a command whose service compares
  `record.workspaceId` (and `watcher === uid` for watches): watchService:97/129, taskService:86/164, entryLinkService:68/149,
  timeService:69/110/244/274/302. OK.
- payRunRoutes payslip: mount is owner and accountant (`workspaceRoutes.ts:191`); the run's workspace is checked; YTD counts only
  `processed` runs (`payRunPosting.ts:141`). OK.
- brainRoutes:228 "custom manual weights" are classifier training weights, not billing (fixed 2 credits). Info: classify
  (210) has no credit check (analyze does at :40), and a failed charge is swallowed (`catch billingErr`), so a workspace at 0
  credits keeps classifying, going negative. Local CPU only, no paid call. `chargeUsageAndTrace` read-modify-writes
  `apiQuotaTotalCentsUsed` (lost updates under concurrency).
- cspReportRoutes: registered before CSRF (server.ts:76 vs :83), 16 KB body, 20 reports per post, groups capped
  (`MAX_VIOLATION_GROUPS`); summary is admin only. OK.
- CSRF exemptions (`/api/ai/`, `/api/v1/public/`): harmless, since no server code reads cookies (bearer tokens only).
- apiKeysRoutes: public `openapi.json` (by design); provision is owner only; revoke picks the workspace or personal command from the
  key and the command checks the caller. Info: 404 vs 403 tells a non-owner that a key id exists.
- workspaceRoutes (rest): every handler is behind `requireWorkspaceRole`; writes are commands; `.all('/next-number')` is 405.
  Info: GET `/invites` (owner and accountant) returns whole invite rows including `token`; harmless because accept requires
  the signed-in verified email to equal `invite.email` (`invites.ts`).
- billingRoutes checkout: owner only; the price comes from `planFor(plan)` server-side; session `metadata.plan = chosen.id`.
  `subscription_data.metadata.plan` is the raw client string, but nothing reads subscription metadata (the webhook reads the
  session's). OK.
- periodRoutes: mount is owner, accountant and bookkeeper; every write is a command with its own role message; balance-check
  reads with `actor(req)`. OK.
- emailRoutes send: the mount admits viewers, but `emailInvoice` and `emailStatements` refuse non-writers
  (`documentEmailService.ts:81,249`); `system` cannot come from the client (both schemas `.strict()`); `emailLog` filters on
  `workspaceId`. OK.
- incomingEvent, journalTemplate, numbering, tag, tax GET: workspace from the merged param behind the mount gate. OK.
- **Sweep rerun** (`tools/route_sweep.py`, now with `validateWorkspaceMember|allowMember|runLegacyCommand|workspaceInvocation`
  and a mergeParams tag): 20 left (was 42). The 7 untagged are token-bearer public routes (invite, public invoice) or
  non-workspace reads (command catalogue, fx rates, external data), all read. The 13 tagged are mount-gated sub-routers
  (above) plus the public portal and estimate routers that share a file with mergeParams routers (read).

- adminRoutes (rest): workspace PUT, users, global-config and orphan-scan are `authenticate + requireAdmin`, strict zod,
  transactional strict audit, optional idempotency. System jobs use `requireSystemJobOrAdmin` (constant-time `X-Cron-Secret`, or
  an admin claim from Supabase `app_metadata`). Info: `AdminWorkspaceUpdateSchema.plan` is
  `sandbox|starter|pro|enterprise`; `growth` (a real paid plan) is refused with 400 and `sandbox`/`starter` alias to free. The
  admin dialog offers sandbox/growth/enterprise, but the writes are switched off in the UI
  (`SystemCommandCenter.tsx:14 WORKSPACE_POLICY_WRITES_AVAILABLE = false`); its bulk sync would also write `maxSeats: || 3`.
  Info: `globalAdminConfig` is updated in memory on the instance that served the PUT; others refresh through
  `refreshGlobalAdminConfigIfStale`.
- sandboxRoutes: person router behind `signIn`, refuses assistant tokens outright; the assistant router behind
  `assistantAuthenticate` (`lfa_` HMAC token, 1 h). `readableSandbox` checks: person-only, token bound to this sandbox,
  `ownsOpenSandbox`, live membership, two-step. Report and balance tools dispatch with `?workspaceId` kept if supplied, but
  `reportReadScope.authorize` requires `sandboxBelongsTo(db, workspaceId, uid)`, so another workspace is refused. Accept, undo
  and close are refused to assistants (`ASSISTANT_INTENTS`, `sandboxReview.ts:71-81`). Opening needs a writer role
  (`requireLiveAccess`). Info: `/records/employees` is readable in the `sandbox` policy (refused only for `live-assistant`) and
  `HIDDEN_KEY` does not hide `bankAccount`/`bankRouting`; only writers open sandboxes, but `readableSandbox` re-checks
  membership, not role, so a writer demoted to viewer keeps that read until the sandbox closes.
- authRoutes: API keys are refused on `/api/v1/auth|account` by `isPersonOnlyPath` (#941) before scope matching, and assistant
  `lfa_` tokens are not JWTs (fail `verifyIdToken`), so `delete-account` and revoke-all are person-only in effect, although the
  handlers check `isPersonSignIn` only on the single-session branch (second layer missing; Info).
- workspaceApiRoutes: list (owned only), create (command; workspace keys refused), members (signIn facts only for owner and accountant),
  restore and members writes are owner only, audit-chain verify is owner and accountant. Export: **PR-035**. Info: the CSV export's
  "Category" is the first line's account only.
- labelingRoutes: anomaly-scan, activity-feed, label-transactions all authorize the workspace. Activity feed returns raw
  audit rows to any member (RLS `member_read` gives the same); employee audits carry field names only. OK.

- PR-036 (Low-Med): `inventory/deliveries/:id/note`: `stockGate` authorizes the body's workspace, the handler reads the query's
  (GET bodies are parsed). Probe P-05-5. Gate sweep: the only workspace gates in routes are `stockGate` (PR-036),
  `landedCost membersGate` (body in gate and handler: consistent) and `requireWorkspaceRole` (refuses mixed ids, #375).
  `documentRoutes:129` and `transactions/crudRoutes:305` resolve one id and authorize that id (or the record's own).
- accountRoutes: my-data and archive person-only (archive = **owned** workspaces only, so PR-035 does not recur); groups and practice
  scoped to the caller's uid; recovery codes and two-step through services with `user.uid`. OK.
- consolidation close-status (`assertWorkspaceAccess`, key scope), lease (`postingWorkspace` writer gate), stockClosing
  (`requireWorkspaceRole`), schedule (`/v1/schedule` behind apiAuthenticate; global daily-run status, Info), math (pure
  calculators, no reads). OK.
- transactions/: reverse resolves the workspace from the entry, and the command re-checks; delete likewise; bulk, recategorize, batch and
  migrate-dimensions are commands; period routes: revaluation preview checks owner and accountant inside
  `revaluateForeignBalances`; `/reset` is `transaction.reset` (owner, demo data only); period-closings GET uses
  `validateWorkspaceMember`. `helpers.enforceDoubleEntrySafety` is a pre-check only (commands re-validate).
- Thin command delegations (each handler is `executeCommand` + `workspaceInvocation` or equivalent; the role is the command's):
  attachment, assetDisposal, assetTransfer, badDebt, budgetControl, clientQuery, contactMerge, payrollImport,
  placeInService, reportSchedule, returnAuthorization, revenue, savedList, support, twoStepPolicy, openItemImport (service
  checks owner and accountant plus key scope), webhookRoutes and kernelRoutes (re-exports only).

## Result
75 of 75 files covered. Findings: PR-032, PR-033 (Low), PR-034 (High), PR-035 (High), PR-036 (Low-Med); PR-019 extended to
public routes. Probes P-05-1 … P-05-5.
