# Production-code review: findings register

Scope: the 2,083 production files that the 2026-11-22 audit left NOT REVIEWED, plus 81 production files added to `main` after that audit's inventory was taken (listed in `COVERAGE.md`). Test files are covered by the automated scan only.
Mode: report only. No product code was changed.
Base commit: `e2d21e1e` (main, after PR #1074).

Severity:
- **High:** wrong money, tax or ledger figures, or a security gap a user can reach.
- **Medium:** a wrong figure or fact shown to the user, or a gap that needs a second mistake before it causes harm.
- **Low-Med:** a wrong figure on a read-only screen, export or filter, or a defect that is real but narrow; nothing wrong is posted.
- **Low:** defense in depth, misleading code, or narrow edge cases.
- **Info:** dead code or notes.

## Summary

| Severity | Count | Findings |
|---|---:|---|
| High | 3 | PR-034, PR-035, PR-057 |
| Medium | 21 | PR-001, 013, 015, 025, 026, 029, 038, 039, 043, 044, 046, 048, 049, 050, 051, 052, 054, 056, 058, 060, 061 |
| Low-Med | 10 | PR-002, 023, 036, 041, 045, 053, 062, 063, 064, 065 |
| Low | 30 | PR-003 to 010, 012, 014, 016 to 022, 024, 027, 028, 030 to 033, 037, 040, 042, 047, 055, 059 |
| Info | 1 | PR-011 |
| **Total** | **65** | |

The most common root cause is currency handling: 14 of the 65 findings (PR-018, 029, 043, 051, 053, 056, 057, 059, 060, 061, 062, 063, 064, 065, including the High PR-057) ignore the document's currency or convert amounts with a fixed 100 instead of the currency's own minor units, so 0-decimal (JPY) and 3-decimal (KWD) books are wrong by 100× or 10×. The fix pattern exists in the code base already (`lib/currencyMinorUnits.ts`, `readAmountCents`, `formatDecimal`, `csvMoneyIn`).

Every finding gives the file and line, what happens, and a reproduction. Commands that reproduce a finding are in `PROBES.md`.

| ID | Sev | Area | File:line | One line |
|---|---|---|---|---|
| PR-001 | Medium | Sales tax | `src/lib/tax/usExemptionCertificates.ts:95-98` | The SST member list includes LA and MS (not members) and TN (associate only), and leaves out GA and UT (full members). The certificates screen shows it as the "full member states" list. |
| PR-002 | Low-Med | Sales tax | `src/lib/tax/usNexus.ts:43,62,63,97` | AK (local), LA, ME and WY still apply the 200-transaction test that each state has repealed, so the watch reports "crossed" for a seller with $50,000 of sales and 250 orders. |
| PR-003 | Low | Sales tax | `src/lib/tax/usNexus.ts:57-58` | Indiana is recorded as sales-only from 2019. It had the 200-transaction test until 1 Jan 2024. This matters only for years before 2024. |
| PR-004 | Low | AI privacy | `src/server/services/sandboxTools.ts:31,69-79` with `src/server/routes/sandboxRoutes.ts:139-176` | The sandbox read door (`policy = 'sandbox'`) returns employee `bankRouting`, `bankAccount` and `salaryCents` in clear. The live-assistant policy blocks them. |
| PR-005 | Low | Database | `supabase/migrations/20261122070000_invoice_unit_cost_micro.sql:4-6` | The migration turns `invoices` from server-only (`allowed_keys = '{}'`) into a one-key browser allowlist, and its comment says the field is "client-writable". |
| PR-006 | Low | Database | `20261122070000_invoice_unit_cost_micro.sql:10-12` with `lf_inventory_cost_guard` | `unitCostMicroCents` was made browser-allowed on `inventory`, but the stock-on-hand cost guard checks only `unitCostCents`. |
| PR-007 | Low | Validation | `src/lib/tax/vatNumberFormat.ts:115-119` | A French VAT number whose two-character key happens to be a country code (for example `AT123456789`) is flagged "prefix does not match the selected country". |
| PR-008 | Low | Validation | `src/lib/tax/vatNumberFormat.ts:64` | UK 12-digit branch VAT numbers and `HA` health-authority numbers are flagged as the wrong format. |
| PR-009 | Low | Israel tax | `src/lib/tax/ilWithholdingDefaults.ts:186-195` | For a date before the table starts (2026-01-01), the function still returns `ratePercent: 30` while its reason says "No default is asserted for this date". |
| PR-010 | Low | Database | `20260924190000_init.sql` `lf_period_open` (now superseded for writes) | The lock check compares dates as text, `d > lockDate`. A date carrying a time (`2026-01-31T10:00`) counts as after a lock date of `2026-01-31`. No browser write path is open today (see Batch 01). |
| PR-011 | Info | Dead code | `src/services/ledgerPost/paymentPosting.ts:12-129` | `postPaymentLedger` has no callers. Payments are posted by `paymentService` on the server. |
| PR-012 | Low | Sales tax | `src/lib/tax/usSalesTaxHolidayCalendar.ts:253-262` | Windows that span two years (Skagway, Oct 2026 to Mar 2027) appear in the 2027 month list under month `2026-10`. |
| PR-013 | Medium | Canada tax | `src/lib/tax/caFilingCalendar.ts:70-90` | QST bands use $1.2M where Revenu Québec uses $1.5M, and the annual due date is "four months after year end" where Revenu Québec says three months. The table shows a due date one month after the real one. |
| PR-014 | Low | Tax profile | `src/lib/tax/profile.ts:118` | When the seller profile is assembled, a blank `city`, `postalCode` or `district` is filled in from a less specific profile even when that profile is in a different state. Example: a TX branch with no city inherits `Los Angeles 90012` from the books. |
| PR-015 | Medium | Reports | `src/server/reports/itemReports.ts:114` | Sales by Item adds `line.amountCents` as entered. On a tax-inclusive invoice that figure includes VAT, but the posting books revenue net of tax: ₪118.00 shown against ₪100.00 booked. Credit notes are not read at all. The same function feeds five other margin and profitability reports. |
| PR-016 | Low | Security (latent) | `src/server/utils/safeFetch.ts:82-109` | The SSRF guard lets IPv4-mapped and other embedded-IPv4 IPv6 literals through: `http://[::ffff:127.0.0.1]/` and `[::ffff:169.254.169.254]` reached a loopback-only service in a live test. No current caller passes a user-supplied URL; every call sets `allowedHostnames`. |
| PR-017 | Low | Billing | `src/server/middleware/planCapacity.ts:66-83` | **Fixed in #1340 (issue #1337).** The "monthly" API quota in dollars was enforced as a cap on the count of every ledger entry ever made, counting invoice and payment postings too, while only manual journals were refused. It now counts this UTC month's manual journals, by the server's `metadata.entryClass = 'manual'` marker (`src/server/journalEntryClass.ts`), and the usage screen and client hint read the same figure. Still open: the quota is a dollar figure divided by 100 into an entry count (money vs. entries is a product decision). Extended, still open: the company, rental-unit, firm-client and 500 MB storage plan limits are never enforced (no command declares those capacities). |
| PR-018 | Low | Security (defense in depth) | `src/server/http/origins.ts:26-48`, `securityMiddleware.ts:17-22,52-56` | The CORS and CSRF origin allowlist trusts every subdomain of shared hosting (`*.web.app`, `*.run.app`, `*.googleusercontent.com`, …) and any private-LAN origin. `NGINX_PORT` (common on ordinary nginx hosts) switches off frame protection. Impact is limited because auth is bearer-only, with no cookies. |
| PR-019 | Low | Security (information) | `src/server/utils/legacyCommandRoute.ts:46`, `assetCommandRoute.ts:28`, `ledgerBatchCommandRoute.ts:33,61`, `commandResponses.ts:25`, `journalDocumentAnswer.ts:9`, `legacyPostingAnswer.ts:19`; **public, unauthenticated:** `customerPortalRoutes.ts:44`, `estimateSignRoutes.ts:20` (portal view, estimate view and sign), `invitePublicRoutes.ts` (lookup and accept 500s) | Seven legacy response adapters, and four token-bearer public routes reachable without signing in, put the raw internal `error.message` back into 500 responses, which `errorOutcome` had replaced with a generic message. |
| PR-020 | Low | Access control | RLS `member_read` on `estimates`, `invoices`, `customers` (jsonb `data`) | The public-link credentials `signToken`, `paymentToken` and `portalToken` can be read by every member, viewers included. A viewer can use `/estimate/<token>/sign` to accept an estimate as the customer: status becomes `accepted` and `orderedBy: 'customer'`, which a viewer cannot otherwise do. |
| PR-021 | Low | Billing / availability | `src/server/commands/billingCompute.ts:36-58`, `auth/apiAuthenticate.ts:179-190` | `billing.recordcompute` is open to every role (viewer included), and the caller states its own `weightScore` (1–1000). The workspace's 100,000 compute credits fall to zero after 100 calls, and every API-key request then gets 402. It also runs on frozen and pending-deletion workspaces. |
| PR-022 | Low | Period close | `src/server/commands/periods.ts:44-49` | `fiscalYearStart('2025-02-28')` returns `2024-02-29`. The prior year ended on 2024-02-29, so that day's income and expense are counted in both year-close P&Ls (`period.yearclose` net income and the stored `periodClosings` record). |
| PR-023 | Low-Med | Reliability / money integrity | `src/server/utils/commandExecutor.ts:550-584` and 49 handlers that ignore `tx` (`workspaceHousekeeping` 15, `payroll` 6, `payments` 6, `documentAdjustments` 6, `assets` 6, …) | These handlers open their own transaction while the command's outer transaction holds a pool connection. (1) N concurrent calls on a pool of N block the pool until `connectionTimeoutMillis`, and every other request on the instance stalls (reproduced). (2) The inner work commits even if the outer transaction (idempotency record, audit) later fails or is retried, so the same Idempotency-Key runs the money effect again. `refundCredit` (and `payroll.run` with `again: true`) has no repeat guard. |
| PR-024 | Low | Intercompany | `src/server/commands/journalIntercompany.ts:15,34,44-50` | `amountCents` may be negative (only 0 is refused), but the cross-currency `targetAmountCents` must be positive. A −100 USD / 90 EUR transfer books cash *in* on both sides: source DR Cash 100 / CR Due-From 100, target DR Cash 90 / CR Due-To 90. Both companies then show a payable to the other, and the pair cannot eliminate on consolidation. |
| PR-025 | Medium | Document integrity | `src/server/services/documentPostService.ts:170-268,282-300,367-372`; `src/server/commands/documents.ts:181` | `invoice/bill/creditnote/vendorcredit.create` accept a caller-supplied `id`. If it names an existing document of the same workspace, the save merges into it, and every protection keyed to `action === 'update'` / `!== 'create'` is skipped: settled and written-off limits, applied or refunded credit limits, the spread (DR-02) lock and the existing-posting-date lock. Probe P-04-5: a settled $300 invoice cut to $1, and a fully applied $100 credit refilled to $250 available, both refused as `update` and accepted as `create`. |
| PR-026 | Medium | Ledger integrity | `src/server/commands/chartAccounts.ts:291-326` | `chartaccount.delete` checks only top-level fields (`transactions.accountId/categoryId/fromAccountId/toAccountId`, …), but posted entries name their accounts in `lines[].accountId`. Three of the six collections it checks (`billLines`, `invoiceLines`, `bankRules`) have no table. Probe P-04-4: an expense account carrying a posted $2,500 entry was deleted, and the entry still points at the missing account. |
| PR-027 | Low | Tenant isolation | `chartAccounts.ts:331-334`, `support.ts:107-110,201-204`, `inventoryStock.ts:268-275`, `attachments.ts:108-111` | Several command `preview` handlers read a record by id and return its fields without checking `workspaceId === ctx.workspaceId` (their `handler`s do check). A member of any workspace who knows a foreign id can read a chart account's code and name, a support ticket's subject, or an inventory item's name, quantity and unit cost, or confirm that a document exists. Probe P-04-3. Most ids are random, which limits the impact. |
| PR-028 | Low | Sales orders | `src/server/commands/plainRecordGuards.ts:15,55-61` | `record.save` locks an accepted or converted estimate's `ESTIMATE_DEAL_KEYS` (`status, items, lines, subtotalCents, taxCents, discountCents, totalCents, customerId, currency`), but estimates store their total in `amountCents`. That is the field `estimate.save` refuses after acceptance and the field the order-limit check reads at commit (`ledgerBulkCommit.ts:270`). A bookkeeper can raise an accepted order's `amountCents` (and its `milestones`) through `record.save`, then invoice past the agreed total. Probe P-04-6. |
| PR-029 | Medium | Ledger integrity | `src/server/services/ledgerBatchUpdate.ts:29-34,155-158` | `journal.batchupdate` (bookkeeper+, or an API key with `write:transactions`) may replace an entry's `metadata`. The "belongs to a source document" guard reads the *stored* `metadata.invoiceId/billId/paymentId/creditNoteId/vendorCreditId`, so one batch clears it and the entry is detached from its document. The document's next ordinary edit no longer finds the old posting to reverse, and posts again. Probe P-04-7 (live): a 1,000.00 invoice, a metadata-only batch, then a no-change edit of the invoice gives AR 2,000.00. After detaching, the entry's lines are also open to batch edits. |
| PR-030 | Low | Audit trail | `src/server/commands/audit.ts:24-64` | `auditlog.append` (bookkeeper+, API keys included) accepts any `^[A-Z][A-Z0-9_]{2,63}$` action, including server-reserved names. Nothing marks the row as client-appended, and logic reads those names: `FISCAL_YEAR_CLOSE` with `details.lockPeriod=true, closingDate≤lockDate` drives the period-balance snapshot rebuild dates (`balanceService.ts:358-367,385,400,419`). `USER_LOGIN`, `ROLE_CHANGE` and `TWO_STEP_REQUIREMENT_SET` drive the access-review rows (`src/lib/accessReview.ts:149-161`), so a member can fake their own "signed in after two-step was required" state or a role change for someone else. |
| PR-031 | Low | Internal control | `src/server/commands/vendors.ts:109-142`, `src/components/purchases/PaymentRunDialog.tsx:54,67-79` | `vendor.update` (bookkeeper+, API keys included: not `peopleOnly`) can replace `bankDetails.accountNumber/routingCode` with no second approval, no owner notification and no before/after audit. The audit row is just `VENDOR_UPDATED` "Updated vendor X", and the preview lists only field names. The payment run's "Pay and download bank file" then writes the new account into the bank CSV. This is the classic vendor bank-detail-change fraud path; the only trace left is `updatedAt`. |
| PR-032 | Low | Billing | `src/server/routes/billingRoutes.ts:124-170` | `POST /billing/verify-session` grants plan credits for any **paid** Checkout session whose `metadata.workspaceId` matches. It does not check `mode === 'subscription'` or that `metadata.plan` is set. A customer-invoice payment session (`publicInvoiceRoutes.ts:205-213`: mode `payment`, `metadata {invoiceId, workspaceId}`) qualifies, so an owner who pays 0.50 on their own invoice's public link gets +1,000,000 compute credits (probe P-05-1). Each new invoice session can be claimed again. The same call sets `plan = planFor(undefined)` = free and nulls `stripeSubscriptionId` (self-harm for paying workspaces). Precondition: the workspace has a `stripeConnectAccountId` (no self-serve path sets it today). |
| PR-033 | Low | Import / dates | `src/server/routes/logsUploadRoutes.ts:95-118` (`normalizeDate`), `src/components/ledger/BankFeedImport.tsx:72-90` | The bank-feed CSV upload reads every `a/b/yyyy` date as month/day with no date-order choice and no use of the workspace locale. The other importer (`StatementImporter.tsx` with `israeliBankCsv` `IsraeliBankDateOrder`) has that control. A day-first statement (UK, IL, EU, AU) is refused whole when any day is above 12; when every day is 12 or less it is **accepted** with every date in another month (probe P-05-2: 3–12 Oct 2026 becomes 10 Mar, 10 Jul, 10 Dec 2026). |
| PR-034 | High | Money movement | `src/server/routes/paymentRoutes.ts:285-345` | `POST /payments/payout-run` creates the live Stripe transfer (`stripe.transfers.create`, `:309`) **before** `createPaymentIdempotent` validates and books the payment (`:311`). Every refusal inside the booking (bill over the approval limit not yet approved, locked period, overpayment, void or draft bill, invalid cash account, currency mix) comes after the money has left, and the item is just listed as `failed`, with no reversal and no booking. The transfer idempotency key includes the pay date (`payoutBatchId`), so a retry with a corrected date sends a **second** transfer. Probe P-05-3: 5,400.00 transferred, 200.00 booked, and a 5,000.00 bill awaiting approval was paid by a bookkeeper. Precondition: the vendor has `stripeConnectAccountId` (live vendor payouts set up). |
| PR-035 | High | Security (access) | `src/server/routes/workspaceApiRoutes.ts:105-189` (`handleWorkspaceExport`), `src/server/services/workspaceRestoreService.ts:421-437` | `GET /api/v1/workspaces/:id/export` (and `/api/workspaces/:id/export`) checks only membership (`authorizeWorkspace`, any role). The JSON backup holds every `RESTORE_COLLECTIONS` table, including `employees` (salary, garnishment orders, `bankRouting`, `bankAccount` in plain text) and `payRuns` (each person's gross and net). A **viewer** downloads all of it, though RLS (`employee_read`, `payrun_read` = `lf_can_write`) and the payslip route (owner and accountant) keep those rows from viewers. Probe P-05-4: viewer gets HTTP 200 with the bank account and salary; the same viewer under RLS sees 0 employees and 0 pay runs. |
| PR-036 | Low-Med | Security (tenant isolation) | `src/server/routes/inventoryRoutes.ts:144-168` with `stockGate` (`:217-233`) | `GET /inventory/deliveries/:deliveryId/note`: `stockGate` authorizes `body.workspaceId \|\| params \|\| query`, the handler loads `req.query.workspaceId`. `express.json` parses a GET body, so a member of workspace A sends body `{"workspaceId":"A"}` with `?workspaceId=B&orderId=<B's order>` and receives B's delivery note PDF (company, customer, order number, customer reference, items, quantities). `requireWorkspaceRole` refuses a request naming two workspaces (#375); `stockGate` does not. Needs B's order id and the 80-bit random delivery id, hence Low-Med. Probe P-05-5. |
| PR-037 | Low | Approval control | `src/lib/approvalDelegation.ts:15-17` (`approvesInPlace`), `src/server/services/approvalDelegateService.ts`, `commands/workspaceAdmin.ts` (`removemember`, `updaterole`) | An approval delegation (up to 92 days) keeps working after the delegator is removed from the workspace or demoted. `approvesInPlace` matches only `to` and `until`, and removing or demoting a member never touches `approvalDelegates`. The owner cannot cancel someone else's delegation (`clear` drops only the caller's own). A bookkeeper delegate goes on approving invoices and bills over the limit. Probe P-06-1. |
| PR-038 | Medium | Reports (paid analysis) | `src/server/services/deepAuditWorker.ts:46-49,75-78,52` | The paid deep audit (`audit.deep`, 1,200 credits) counts revenue only for accounts of type `revenue`; templates and the default chart use `income`. Revenue reads 0, EBITDA = −expenses, valuation $0 / negative, concentration 0%. Draft and void invoices count as overdue receivables. The public API `GET /api/v1/metrics` and `/api/v1/metrics/summary` (`metricsAuditRoutes.ts:41,60,87,111,221`) use the same test. Probe P-06-2. |
| PR-039 | Medium | Ledger integrity | `src/server/services/recategorizeService.ts:49-100` (`journal.recategorize`, `POST /api/v1/transactions/recategorize`) | The server moves every non-bank line of any posted entry. Only the client rules engine refuses document postings, locked, split, taxed and cross-currency entries. A writer (API key, agent or a client bug) can move an invoice payment's AR line to Sales, leaving AR owed on a paid invoice and the sale counted twice; a VAT line is folded into an expense account. Probe P-06-3. |
| PR-040 | Low | Tax filing | `src/server/services/taxReturnService.ts` (`fileTaxReturn`, `samePeriod` filter) | "Already filed" matches only an identical start and end date. Overlapping periods (Jan–Mar, then Mar–May; a month inside a filed quarter) are accepted, so the same sales are filed on two returns. Filing locks nothing. Reproduction from the code. |
| PR-041 | Low-Med | Receivables / payables | `src/server/services/contactMergeService.ts:17-37` (refs) | A contact merge re-points `payments.contactId` but not `payments.customerId` / `vendorId`. `applyUnappliedPayment` matches on `customerId`, so the merged-away contact's unapplied deposit can no longer be applied ("belongs to another customer"), and that contact is deleted. Probe P-06-4. |
| PR-042 | Low | AI / billing | `src/server/services/aiBackendService.ts:70-79,154-162` with `src/server/routes/aiRoutes.ts:147-157` | With no model key (or no history), `generate-forecast` returns the past points as the "forecast" with confidence 88 and no `degraded` flag. `analyze-trends` returns fixed text ("Expense velocity consistent with operations.", "AI trend analysis complete."). The route charges 300 credits before the task runs and refunds only when it throws, so these canned answers are paid for. From the code (no probe). |
| PR-043 | Medium | Documents / currency | `src/server/services/pdfService.ts:177-180`, `chequePdf.ts:48,65-70`, `payslipPdf.ts:23` | Every PDF amount is `cents / 100` with 2 decimals, whatever the currency. Amounts are stored in the currency's minor unit (whole yen, KWD fils), so a JPY 10,000 invoice PDF prints "JPY 100.00" and a KWD 1.250 invoice prints "KWD 12.50". The email body for the same invoice is right. The invoice PDF is the attachment of the invoice email. Cheques (figures and words) and payslips have the same fault. Probe P-06-6. |
| PR-044 | Medium | Approval control | `src/server/services/documentEmailService.ts:99-111,159-160` | With the two-person rule on, an accountant's own over-limit invoice stays "awaiting", and approving it by a save is refused. But the Email button (`POST …/email/invoices/:id`) lets any owner or accountant send a held invoice and stores `approval: approved`, decided by the sender. `mayApprove` is never called, so the preparer approves their own invoice and it reaches the customer. Probe P-06-7. |
| PR-045 | Low-Med | Monitoring | `src/server/services/bookAlertService.ts:130-147`, `ledgerHealthService.ts:23,66-95` | The daily book-alert job reads at most 20,000 transactions, unordered, and works out cash on hand and budget use from them. The weekly health job does the same for the reconciliation-drift check and unusual entries; it marks `truncated` for the data checks only. In larger books the cash-low alert gives a wrong figure, and drift alerts can fire (or baselines shift) without any change. Probe P-06-8: books holding $20,050.00 got "Cash is low … hold $20,000.00". |
| PR-046 | Medium | Data entry / currency | `src/modules/integrity/TruthEngine.ts` (`parseAmountToCents`: `.replace(/,/g, '')`); free-text callers `components/banking/CashMovementDialog.tsx:70,82`, `finance/CreditActionDialog.tsx:55`, `ledger/BankLineActionDialog.tsx:50`, `reporting/LandedCostPostPanel.tsx:51` | The app offers decimal-comma money locales (de-DE, fr-FR, es-ES, it-IT, nl-NL, de-CH) and its main parser reads "12,50" as 12.50 (AF-011). These four free-text fields use TruthEngine, which deletes every comma: "12,50" posts €1,250.00, "0,99" posts €99.00, "1.234,56" posts €1.23. Probe P-07-1. |
| PR-047 | Low | Client analytics | `src/services/strategicEngine.ts:316-317` (`runMonteCarlo`), `:54,112,127,142`; `components/intelligence/DiagnosticConsole.tsx:90-117`; `hooks/useAIActions.ts:25` | The diagnostics console's analysis always fails ("Error: AI service unavailable"): `analyze` reads `metrics.timeSeries`, which neither caller supplies. Behind the crash the insight text uses "$" + cents/100 for any currency, a flat 25% "tax liability", and (in `useAIActions`) fixed made-up metrics. Probe P-07-2. |
| PR-048 | Medium | Forecast | `src/services/strategicEngine.ts:450` (`currentBalance = last month's inflow - outflow`); shown as "Proj. Balance" in `components/planning/CashFlowPredictor.tsx:90-92,203` | The cash-flow forecast's projected balance starts from last month's net income-minus-expense, not from the cash the business holds. Books holding $112,000.00 are projected at $4,000.00 next month, rising to $14,000.00. The cash total the component already computes (line 57) is never passed in. Probe P-07-3. The 13-week runway on the same screen adds foreign-currency invoices and bills at face value (`ownerAdvisor.ts:150,248`). |
| PR-049 | Medium | 1099 | `src/lib/algorithms/compliance-1099.ts:28-35,43,67-74,79-100` | The Intelligence tool "1099-NEC Contractor Totals" uses a $600 threshold by default, not the product's own $2,000 for payments made in 2026 (`lib/tax/us1099Thresholds.ts`). It puts payments in a year by the bill date, because the payment date fields it reads are never written. A $2,500 payment made 2026-01-10 on a 2025-12-20 bill is reported for 2025. Probe P-08-1. |
| PR-050 | Medium | Dashboard tax | `src/components/finance/TaxReserveWidget.tsx:26,70,102,209,302-306` with `src/lib/algorithms/tax-set-aside.ts:6,12-35,53` | The Dashboard "Est. Tax Set-Aside 30%" figure ignores its own slider. It is a flat 21% of all-time Σ\|revenue lines\| − Σ\|expense lines\|, so a voided $10,000 invoice plus $2,000 of rent (a $2,000 loss) shows a $3,780.00 tax set-aside. Probe P-08-2. |
| PR-051 | Medium | Expense claims | `src/lib/corporateCardImport.ts:238` with `src/components/purchases/ExpenseClaims.tsx:44,257` | Corporate-card statement import writes each line as `(minor / 100).toFixed(2)` and reads it back in the claim currency's minor units. A ¥5,000 charge becomes a ¥50 claim line and KWD 1.250 becomes KWD 12.500. Probe P-08-3. |
| PR-052 | Medium | Export | `src/lib/ofx-exporter.ts:15,58,70-73,84,95-96` | The OFX export declares `CURDEF` as the account's currency, but writes the home-currency amount (`lineAmount`) divided by 100. `LEDGERBAL` is today's balance dated at the period end. A ¥10,000 deposit is exported as `TRNAMT 100.00`, and a €100 deposit in USD books as `110.00` EUR. Probe P-08-4. |
| PR-053 | Low-Med | Export / migration | `src/lib/cashForecast13Week.ts:254-255`, `consignmentStock.ts:108`, `duplicateBills.ts:173`, `importAcceptance.ts:47-58` | CSV exports and the migration acceptance check assume 2 decimals. A JPY 13-week forecast exports ¥500,000 as `5000.00`. The acceptance check reads "1,234,000" as 123,400,000 minor units, so JPY books that match exactly are "not accepted", and it rejects 3-decimal amounts. The same two-decimal `csvMoney` writes about 15 other book-currency exports (trial balance, ledger and journal CSV, QIF export, evidence pack, inventory). Probe P-08-5. |
| PR-054 | Medium | Intelligence | `src/lib/algorithms/dupont-analysis.ts:34-39`, `cash-conversion-cycle.ts:39,43`, `profitability-heatmap.ts:33`, `capital-budgeting.ts:56-59`, `customer-churn.ts:36`, `saas-unit-economics.ts:37`, `tax-set-aside.ts:33,35` | Intelligence algorithms add `Math.abs` of every revenue, COGS and expense line, so credit notes and reversal entries raise revenue and cost instead of lowering them. On books with $6,000 of net revenue and a 33.3% margin, DuPont shows a 57.14% margin and a 40% ROE (real 10%), and DSO shows 156 days (real 365). Probe P-08-6. |
| PR-055 | Low | Bills list | `src/components/purchases/billColumns.tsx:111` | The bills list marks a bill "Overdue" with `new Date(dueDate) < new Date()`: in US time zones that is true from 7 pm (EST) the evening before the due date, and it includes drafts and fully credited bills. The bill page (`BillRecordPage.tsx:109`, `daysOverdue` with the local date) says the same bills are not overdue. Probe P-08-7. |
| PR-056 | Medium | Lender package | `src/lib/lenderReadyPackage.ts:10,127,358-398,477-484` | The lender-ready package (Settings > Audit evidence pack) writes every figure with the two-decimal `csvMoney`, so JPY books certify ¥1,000,000 of revenue as "10000.00 JPY". Open AR/AP add each document's `amountCents` in its own currency into a reporting-currency total: $1,000 + EUR 10,000 open is certified as "11000.00 USD" against $12,000 of ledger AR. Probe P-08-8. |
| PR-057 | High | Payments | `src/lib/paymentRun.ts:84` with `components/purchases/PaymentRunDialog.tsx:37,51,67-69,229` | The payment-run bank file ("Pay and download bank file", which online banking imports) writes each amount with two decimals beside the workspace currency. A KWD 1.250 bill goes to the bank as `12.50 KWD` (10 times the bill, while the books record 1.250), and a ¥500,000 bill as `5000.00 JPY`. Probe P-08-9. |
| PR-058 | Medium | Consolidation | `src/lib/intercompanyElimination.ts:56-108` with `components/finance/Consolidation.tsx:19-27` | The Consolidation screen counts drafts, voids and forecasts (no `isPostable`), adds \|line\| for revenue and expense, and "eliminates" half of \|every line\| of any intercompany entry from both revenue and expense, bank lines included. US $50,000 sales, UK $10,000 rent and a $20,000 cash transfer show as net income $110,000.00 (real $40,000.00), with UK rent eliminated to $0. Probe P-08-10. |
| PR-059 | Low | Intelligence | `src/lib/algorithms/*.ts` (18 of 58 files, 42 places; e.g. `cash-runway.ts:121-122`, `duplicate-detection.ts:125,135,150`, `currency-exposure.ts:69`, `monte-carlo.ts:134-135`, `niche-tools.ts:51-53,121-122,188-190,262-264,338`) | Intelligence metrics print money as `` `$${cents / 100}` ``, ignoring `ctx.reportingCurrency` (used by only 11 algorithms). A JPY workspace's ¥5,000,000 cash shows as "$50,000"; EUR books show dollars. Reproduction: grep (below). |
| PR-060 | Medium | Import | `src/lib/xeroDocumentsImport.ts:128-143` with `components/platform/settings/XeroDocumentsImport.tsx:62,164` | The Xero documents import always reads amounts as two-decimal and multiplies by 100, with no guard for the workspace currency (the bank statement importer refuses non-two-decimal currencies). In a JPY workspace a ¥55,000 Xero invoice becomes a ¥5,500,000 draft invoice. Probe P-08-11. |
| PR-061 | Medium | Quick entry | `src/components/ledger/MagicEntry.tsx:89,99,226-227` | Quick entry parses typed text without the books' currency (the command palette passes it) and edits amounts as two-decimal hundredths, then posts in the books' currency. In JPY books "Paid 5000 for lunch" posts ¥500,000; in KWD books "1.250" posts KWD 0.125. The preview shows the wrong figure before saving. Probe P-10-1. |
| PR-062 | Low-Med | Invoice and bill lists | `src/components/sales/salesColumns.tsx:141`, `src/components/purchases/billColumns.tsx:140` | The Amount column of the invoice list and the bill list formats `amountCents` (held in the document's own currency) with `formatCurrency(cents)` and no currency, so it uses the workspace's. In USD books a ¥1,000,000 invoice shows "$10,000.00", a €1,000 invoice "$1,000.00", a KWD 1,250 bill "$12,500.00". The same file uses `inv.currency` for the same amount at :240 and :339. Probe P-10-2. |
| PR-063 | Low-Med | Dashboard safe-to-spend | `src/components/finance/TaxReserveWidget.tsx:27,35-36,85,94,101,122` | The "Live tax and spending" autopilot subtracts each open bill due before payday at its full face value (ignores `amountPaidCents` and the bill's currency), subtracts two reserves that are switched on by default and were never entered (insurance $1,200/yr, software $480/yr), and turns its dollar defaults into minor units with `× 100` (¥120,000/yr insurance and a ¥20,000 buffer in yen books). A $9,000 bill with $8,500 paid locks $9,000. Probe P-10-3. |
| PR-064 | Low-Med | Planning and report inputs | `src/components/reporting/CashForecast13WeekView.tsx:21-27`, `src/components/reporting/LandedCostPreviewReportView.tsx:43-48`, `src/components/planning/CashFlowPredictor.tsx:83` | Three input boxes turn the typed amount into minor units with a fixed `× 100`, then use and show it in the books' or receipt's currency: 13-week forecast opening cash "1000000" in JPY books becomes ¥100,000,000 (KWD 1,000.000 becomes KWD 100.000); landed-cost freight "50000" on a JPY receipt becomes ¥5,000,000 (landed unit cost ¥52,000 instead of ¥2,500; the post panel beside it reads ¥50,000); hiring what-if salary ¥6,000,000 becomes ¥600,000,000. Read-only screens. Probe P-10-4. |
| PR-065 | Low-Med | Register filters | `src/components/ledger/TransactionGridBody.tsx:345,359`, `src/components/intelligence/AICommandCenter.tsx:65-66`, `src/hooks/useAIActions.ts:100-101` | The register's Min Value / Max Value boxes and the AI query filter put a raw number into `filterCriteria.minAmount/maxAmount`, compared at `lib/TransactionQueryEngine.ts:399-400` with `absAmount` (base minor units / 100). The typed search box got the MU-01 currency fix; these did not. In JPY books "Min 5000" hides a ¥250,000 entry and "Max 300000" lets ¥900,000 through; "show expenses over 5000" shows only entries over ¥500,000; in KWD books the bounds are 10 times too small. Probe P-10-5. |

---

## PR-001: Streamlined Sales Tax member list is wrong (Medium)

`src/lib/tax/usExemptionCertificates.ts:95-98`:

```ts
export const SST_MEMBER_STATES: string[] = [
  'AR', 'IN', 'IA', 'KS', 'KY', 'LA', 'MI', 'MN', 'MS', 'NE', 'NV', 'NJ',
  'NC', 'ND', 'OH', 'OK', 'RI', 'SD', 'TN', 'VT', 'WA', 'WV', 'WI', 'WY',
];
```

According to the SST Governing Board FAQ (https://www.streamlinedsalestax.org/Shared-Pages/faqs/faqs---about-streamlined), the 23 full members are AR, GA, IN, IA, KS, KY, MI, MN, NE, NV, NJ, NC, ND, OH, OK, RI, SD, UT, VT, WA, WV, WI and WY. Tennessee is the only associate member. Louisiana and Mississippi are not members.

Observed (`PROBES.md` P-02-1): `certificateAcceptance` returns `GA=see-mtc-list UT=see-mtc-list LA=sst-member MS=sst-member TN=sst-member`.

Impact: `CustomerTaxCertificatesView.tsx:88` prints the list under "Streamlined Sales Tax (SST) full member states (24)". A seller who relies on it could accept an SST multistate exemption certificate for a Mississippi or Louisiana sale, where the form is not valid. That would be uncollected tax the seller owes. It could also lead the seller to refuse a valid SST form from a Georgia or Utah buyer.

Fix direction: replace LA and MS with GA and UT. Either mark TN as associate, or drop the word "full" from the label. Add a dated source row.

## PR-002: repealed 200-transaction tests still applied (Low-Medium)

`usNexus.ts` gives AK (L43), LA (L62), ME (L63) and WY (L97) `transactions: 200, test: 'either'` with no end date. Recorded repeals:
- Maine: 1 Jan 2022.
- Louisiana: 1 Aug 2023.
- Wyoming: 1 Jul 2024 (HB 197).
- Alaska Remote Seller Sales Tax Commission: 1 Jan 2025.

The file itself says "summaries differ ... kept until confirmed".

Observed (P-02-2): `nexusWatch({state, salesCents: 5_000_000, orders: 250}, '2026-11-22')` returns `crossed=true` for WY, LA, ME and AK. In each case $50,000 of sales and 250 orders creates no obligation.

Impact: the nexus-watch report tells a seller they have crossed a threshold they have not crossed. The likely result is an unneeded registration and filing obligation. It cannot lead to under-collection.

## PR-003: Indiana history (Low)

`usNexus.ts:57`: `simple('IN', ..., '2019-01-01')` means sales only for every year. Indiana repealed its 200-transaction test effective 1 Jan 2024. A "last year" window for 2023 or earlier understates Indiana. With today's date the last-year window is 2025, so nothing is wrong today.

## PR-004: sandbox read door returns employee bank details (Low)

The server-side assistant turn always calls tools with `'live-assistant'`. That policy refuses `employees` and keeps only a scalar allowlist (`sandboxTools.ts:41-79`).

The HTTP tool door `POST /:sandboxId/tools/:tool` and the record routes (`sandboxRoutes.ts:139-176`) use the default `'sandbox'` policy. That policy goes through `redact()`, which removes only keys matching `HIDDEN_KEY = /(secret|token|hash|password|passcode|otp|apikey|signature|paymentlink|portallink|portalurl|signlink|accesscode)/i` (L31). The `employees` rows written by `employee.create` and `employee.update` (`src/server/commands/employees.ts:77-79`) hold `bankRouting`, `bankAccount` and `salaryCents` in plain text, and none of those names match.

Only a person with ledger-writer rights can open a sandbox (`requireLiveAccess` in `sandboxReview.ts:85-96`), and writers can already read those rows under RLS (`employee_read` uses `lf_can_write`). So this is not a privilege escalation. It is a data-minimisation gap: an external assistant holding the sandbox token receives direct-deposit numbers, and the in-app assistant is deliberately denied them.

Fix direction: apply `isLiveSensitive` (or the `LIVE_SENSITIVE_KEY` list) in `redact()` as well.

## PR-005 / PR-006: `unitCostMicroCents` allowlist migration (Low)

In `20261111000000_ledger_integrity_and_rls_hardening.sql` §4a, server-only tables got `allowed_keys = '{}'`. `invoices` was server-only by then: settlement moved to the server in `20261111120000`.

`20261122070000_invoice_unit_cost_micro.sql` runs `coalesce(allowed_keys,'{}') || array['unitCostMicroCents']` with no `WHERE` guard. On a fresh database (P-01-3), `invoices.allowed_keys` is now `{unitCostMicroCents}`, with cardinality 1. On `inventory`, the same key was added to a 32-key allowlist. `lf_inventory_cost_guard` (P-01-4) blocks a browser change to `unitCostCents` on stock on hand, but not to `unitCostMicroCents`.

Today neither gap can be reached. P-01-2 shows `public` has **no** permissive INSERT, UPDATE or DELETE policy for any browser role, so every browser write is refused before these triggers matter. Both are defense-in-depth regressions: the comment states a wrong premise ("client-writable"), and the F-03 invariant that server-only tables carry `'{}'` no longer holds for `invoices`.

## PR-007 / PR-008: VAT number format false warnings (Low)

`checkVatNumber('AT123456789', 'FR')` returns `country-mismatch` (P-02-3). French keys are two characters drawn from `[A-HJ-NP-Z0-9]`, so a key such as `AT`, `DE` or `SE` gets read as a foreign prefix.

`checkVatNumber('GB123456789001', 'GB')` returns `format`. HMRC issues 12-digit branch numbers and `HA` + 3 digits for health authorities. These are warnings only, but they tell the user a valid number is wrong.

## PR-009: withholding suggestion before the table starts (Low)

`suggestedWithholdingRate({paymentType:'services-or-assets', residence:'israel', date:'2025-06-01'})` returns `ratePercent: 30` and the reason "No default is asserted for this date (the table starts 2026-01-01)". A screen that reads `ratePercent` will still pre-fill 30%. Return `undefined`, or a null rate, when `date < row.validFrom`.

## PR-010: text comparison in `lf_period_open` (Low)

`d > (w.data->>'lockDate')` compares `text` values. With `lockDate = '2026-01-31'` and `d = '2026-01-31T10:00:00Z'`, the comparison is true, so the date counts as open even though it falls on the lock date. The function now runs only for browser writes through `lf_guard`, and none are permitted (P-01-2). Keep it in mind if a browser write path is reopened: compare `left(d,10)`.

## PR-011: dead browser payment posting (Info)

`postPaymentLedger` is exported through `LedgerPostService.postPaymentLedger`, but nothing calls it. `grep -rn "postPaymentLedger(" src` finds only its definition. Its reversal path also defaults `currency` to `'USD'` (L210) and `exchangeRate` to `1` (L211). Remove it so no one revives it.

## PR-012: cross-year holiday rows (Low)

`holidayCalendarMonthsForYear(2027)` groups by `row.from.slice(0,7)`, so the Skagway window is listed as month `2026-10` inside the 2027 view. This affects display only.


## PR-013: Quebec QST filing bands and annual due date (Medium)

`caFilingCalendar.ts:70-90` sets the QST rows to:
- annual: `≤ $1,200,000`, "due four months after the end of the fiscal year"
- quarterly: `$1.2M–$6M`
- monthly: `> $6M`

Revenu Québec assigns annual reporting at taxable sales of $1,500,000 or less, quarterly above $1.5M up to $6M, and monthly above $6M. These are the same bands the CRA uses for GST. An annual GST/QST return is due **three** months after the fiscal year ends. Sources: the 2026 guides at https://calculqc.com/en/blog/gst-qst-filing-deadline-2026 and https://en.bankeo.ca/blog/guide-tps-tvq-entreprise-quebec, both quoting Revenu Québec.

Observed (P-02-4):
- `caFilingBandFor('QST', 130_000_000)` returns `quarterly`. Revenu Québec would assign annual.
- `caFilingBandFor('QST', 100_000_000).due` returns "four months after the end of the fiscal year".

Impact: `caFilingPack.ts:30` turns these rows into filing rules, and `entityFilings` shows them as the obligation. A Quebec annual filer reading the table would plan to file a month after the real deadline, which risks late-filing penalties and interest. A filer between $1.2M and $1.5M is told quarterly when annual is assigned. That one is a nuisance rather than a penalty risk.

## PR-014: seller place merges fields across states (Low)

`resolveSellerProfile` runs `out.place = { ...profile.place, ...stripEmpty(out.place) }` from the most specific profile to the least specific. Any field left blank in the specific profile is inherited, whether or not the less specific profile is in the same state or region.

Observed (P-02-4): books `{US, CA, Los Angeles, 90012}` with label `branch:tx` `{US, TX}` resolves to `{"country":"US","state":"TX","city":"Los Angeles","postalCode":"90012"}`.

`resolveLineTax.ts:101,129` uses `seller.place` as the buyer's place when the buyer has none (an over-the-counter sale), and as the domestic rate lookup. So a TX branch sale is looked up with a California city. Today TX has no city-level rows here, so the result falls back to the state rate. The same inheritance carries an Israeli books city of `Eilat` into a branch profile that states only `{country: 'IL'}` (`resolveLineTax.ts:146`).

Fix direction: inherit `city`, `county`, `district` and `postalCode` only when `state` (or `region`) matches.


## PR-015: Sales by Item counts VAT on tax-inclusive invoices and ignores credit notes (Medium)

`computeSalesByItem` (`itemReports.ts:98-114`) adds `toBaseCents(line.amountCents)` for each line. When a document is entered with `pricesIncludeTax` (taxCodes `documentTotals`: `amountCents = base` when prices include tax; the default for bills in `BillModal.tsx:165`, and common for Israeli B2C), the line amounts include the tax. `postInvoiceLedger` books revenue as total minus tax (`TransactionTemplates.buildInvoiceLines`).

Observed (P-03-2): a one-line invoice of ₪118.00 including ₪18.00 VAT.
- `computeSalesByItem` gives `salesCents = 11800`.
- The posting lines are `[["ar",11800],["rev",-10000],["vat",-1800]]`.

Sales by Item therefore shows sales 18% above the P&L, and margin is overstated by the same ₪18.00. At a 17% or 18% VAT rate, every tax-inclusive line is overstated by 1/1.18 ≈ 15.25% of its gross.

The input type takes no credit notes, so a returned item is still counted as sold.

Downstream consumers are `useServerSalesByItem`, `balanceService.ts:527` (assistant), `customerGrossProfit`, `customerLifetimeValue`, `grossMarginByGroup`, `profitabilityLines` and `documentTrends`.

Document-level `discountCents` is also not deducted. The posting books it to a separate discount account, so "gross sales" is defensible there. The report should still say so.

## PR-016: SSRF guard accepts IPv6 forms of internal IPv4 addresses (Low, latent)

`new URL()` serializes `[::ffff:127.0.0.1]` as `[::ffff:7f00:1]`. `isPrivateOrReservedIPv6` only recognizes the dotted `::ffff:a.b.c.d` form (L103) and has no rule for:
- `::a.b.c.d` (IPv4-compatible)
- `64:ff9b::/96` (NAT64)
- `2002::/16` (6to4)

Observed (P-03-1 and a live test):
- `resolveSafeTarget` ALLOWED `[::ffff:127.0.0.1]`, `[::ffff:169.254.169.254]`, `[::ffff:10.0.0.1]`, `[::127.0.0.1]`, `[64:ff9b::a9fe:a9fe]` and `[2002:7f00:1::]`.
- `safeFetch('http://[::ffff:127.0.0.1]:<port>/')` returned `200 INTERNAL-ONLY-SECRET` from a server bound only to 127.0.0.1.
- Decimal, short and hex IPv4 forms (`127.1`, `2130706433`, `0x7f.1`) are refused correctly, because the URL parser normalizes them.

Today every caller passes a fixed host plus `allowedHostnames` (FX, OpenTaxRate, apilayer, mailers), and that check runs first. So nothing is exploitable now. The function is documented as the SSRF boundary, though, and the first feature that fetches a user-supplied URL (webhooks, logo import, e-invoicing endpoints) would inherit the hole.

Fix direction: parse the address and test the embedded IPv4 for `::ffff:0:0/96`, `::/96`, `64:ff9b::/96` and `2002::/16`. Better still, check the address the socket actually connects to.

## PR-017: API transaction quota is a lifetime entry count against a monthly dollar figure (Low) — counting fixed in #1340

**Status (11 Dec 2026):** the counting is fixed in draft #1340 (issue #1337, task QT1). The quota meters what
it refuses — the entries the gated paths save (`journal.create`, `POST /transactions`,
`POST /transactions/batch-create`, and the sandbox replay of a metered step) — for the current UTC month, from a
per-workspace counter row (`quotaMeters`, `src/server/quotaMeter.ts`):

- the slot is taken **inside the same serialized transaction as the save** (the middleware's pre-transaction
  check stays as the friendly early refusal), so two requests holding the last slot cannot both pass, and a
  refused save writes nothing;
- the counter only ever grows, so editing an entry (including dropping its metadata) or deleting it cannot give
  the month's quota back — the meter is not the ledger;
- `workspaceUsage().entries` and the browser's hint read the same counter and the same unit, so the screen and
  the refusal cannot disagree;
- the unit is pinned once, in `ENTRY_CHARGE_CENTS` (one entry per 100 cents of the field), and the rollout is an
  explicit cutover recorded on each counter (`cutoverFrom`), never a backfill inferred from missing metadata —
  see `docs/runbooks/quota-units.md`, which carries the two decisions awaiting the owner's sign-off.

Tests: `qt1-monthly-api-quota.test.ts` (meter, concurrency, immutability, rollover, legacy routes, units),
`qt1-monthly-api-quota-pg.test.ts` and the database cases in `batch-create.test.ts` /
`sandbox-step-admission.test.ts` / `workspace-usage.test.tsx` (real PostgreSQL).

## PR-017 (original report): API transaction quota is a lifetime entry count against a monthly dollar figure (Low)

The admin UI labels `apiQuotaMonthlyLimitCents` "Quota ($)" (`SystemTelemetryPanel.tsx:406`, `WorkspacePolicyDialog.tsx:312`). `requirePlanCapacity('transactions')` turns it into `txCap = floor(cents / 100)` and compares that with `count(*)` of every `transactions` row in the workspace, with no month filter.

That count includes invoice accruals, payments, COGS and reversals. The gate runs only on:
- `journal.create`, `ledger.ts:60`
- two vertical commands
- legacy `POST /transactions` and `/batch-create`

Example: a $50.00 quota means 50 entries ever. A workspace that has posted 30 invoices (30 accruals plus about 30 payments) is refused its first manual journal, and invoices keep posting.

Fix direction: decide whether the quota is money or entries. Filter by the current month, and gate every entry-creating command or none.

**Extension (open caveat closed):**
- `requirePlanCapacity` is wired only for `transactions` (three commands plus two legacy routes) and `seats` (`workspace.addmember`). Nothing declares `capacity: 'entities'`, `'firmClients'`, `'rentalUnits'`, `'paymentVolume'` or `'storage'` (`grep "capacity: '" src/server/commands`).
- Nothing writes `firmClientCount` or `rentalUnitCount`.
- The plan limits in `src/lib/plans.ts` are therefore not enforced: "1 company, up to 2 rental units" and the "500 MB document vault" on Free; firm clients 1/5/25/250. The branches at `planCapacity.ts:84-160` (all but `transactions` and `seats`) are unreachable.
- Attachments are written by the browser straight into `documents` (`services/attachmentActions.ts` → `saveDocument`, under RLS), so nothing counts vault use. The only storage cap is the 50 MB sandbox-draft limit (`db/pg/sandboxReviewStore.ts:30`).
- `paymentVolumeCents` is used only to compute the platform fee (`src/lib/paymentVolumeFee.ts:161`), which is correct.

## PR-018: origin allowlist trusts shared-hosting domains and private networks (Low, defense in depth)

`createOriginCheck` allows:
- any `https://*.run.app`, `*.google.com`, `*.googleusercontent.com`, `*.web.app`, `*.firebaseapp.com` and `*.cloudworkstations.dev` origin. Anyone can host a page there.
- any `http(s)://10.x`, `172.16-31.x` and `192.168.x` origin.

The CORS middleware reflects these with `credentials: true`, and CSRF accepts them. The API authenticates only with a bearer header; there are no cookies anywhere in `src`. So a hostile origin still cannot act as a user without the token, which is why this is Low.

Separately, `isAiStudioProxy()` is true whenever `NGINX_PORT` is set. That variable is common on ordinary nginx deployments, and it sets `frame-ancestors *` and turns off `frameguard`, which allows clickjacking of the signed-in app.

Fix direction: build the list from `APP_URL`, `ALLOWED_ORIGINS` and Vercel only, unless an explicit development flag is set. Key the AI Studio switch on `IS_AI_STUDIO_PREVIEW` alone.

## PR-019: legacy response adapters leak internal error text (Low)

`errorOutcome` (`commandExecutor.ts:251`) replaces any 5xx message with "An internal server error occurred." Seven adapters read `outcome.error.message` again and return it to the client:
- `legacyAnswer`: `details`
- `assetAnswer`: `details`
- `recategorizeAnswer`: `error`
- `batchAnswer`: `error`
- `commandFailureResponse`: `details`
- `journalDocumentAnswer`: `error`
- `legacyPostingAnswer`: `error`, with the status downgraded to 400

`handleApiError` and `sendError` also return messages as-is. This exposes Postgres error text (constraint, column and relation names) and stack-adjacent detail.

The member and role checks run first, so the text reaches only callers already allowed to run the command.



Addendum (batch 05): the same pattern is on routes that need no sign-in. `publicPortalRouter.get('/:token')` (`customerPortalRoutes.ts:44`) and the estimate `fail()` helper (`estimateSignRoutes.ts:20`, used by GET `/:token` and POST `/:token/sign`) answer 500 with `details: err.message`. `invitePublicRoutes.ts` does the same on lookup (`sendError(..., 500, errorMessage(err))`) and accept (`details: errorMessage(result.error)`). Anyone with a link, or anyone guessing token-shaped strings that reach a database error, sees internal messages (SQL or driver text). `publicInvoiceRoutes.ts` does not (it answers `Internal server error`).
## PR-020: viewers can read public-link tokens and accept estimates as the customer (Low)

The browser reads `estimates`, `invoices` and `customers` through `member_read` (`lf_is_member(workspace_id)`, any role). The row is a single jsonb `data` column, so column grants cannot hide the server-written link credentials. `CustomerQuotesReportView.tsx:127,205` also puts `/e/<signToken>` into the report output for anyone who can open it.

`estimateSignService.signEstimate` needs only the token and a typed name. It writes `{ signature, status: 'accepted', orderedAt, orderedBy: 'customer' }` and an audit line with `uid: 'customer'`. So a viewer (read-only by role) can turn any open estimate into an accepted order and attribute it to the customer, with only the request IP logged.

The invoice `paymentToken` lets them only start a Stripe checkout to the business's own connected account, which is harmless. The `portalToken` shows a customer's invoices, which a viewer can already read.

Fix direction: keep link tokens out of `data`. Use a server-only table, or strip them in a security-invoker view for the viewer role. Alternatively, record the token creator and refuse sign links when the creator lacks the `estimate.update` role.


## PR-021: anyone in a workspace can drain its API compute credit (Low)

- `billing.recordcompute` has `roles: COMMAND_ROLES`, which includes `viewer`.
- It is the only command besides two others that a `write:transactions` key may call (`apiAuthenticate.ts:62`).
- `assertWorkspaceActiveForCommand` skips the frozen and pending-deletion checks for it (`commandExecutor.ts:280`).
- Each call subtracts the caller-chosen `weightScore` (capped at 1000) from `computeCreditBalance` and adds `round(weight × 0.1)` to `apiQuotaTotalCentsUsed`.
- The API-key pre-flight refuses every key request with 402 once the sharded balance is ≤ 0 (unless `bypassBilling`).

Worked figure: from the default 100,000 credits, 100 viewer calls with `weightScore: 1000` give a balance of 0. The workspace's integrations then all fail with "Payment Required" until an admin refills the balance. The cost also shows up as 10,000 usage cents.

Fix direction:
- Meter on the server where the work happens, rather than trusting a client report.
- At minimum, restrict the command to the server (system job) or to writer roles, and cap it per user and period.

## PR-022: year-close start date is one day early after a leap-year February year end (Low)

`fiscalYearStart` takes the same month-day one year back and adds a day, using Feb 28 when that date does not exist. That is right for a Feb 29 close (2024-02-29 gives 2023-03-01). It is wrong for the year after: the 2025-02-28 close gives 2024-02-29, but the year before ended on 2024-02-29.

Worked figure: probe output `2025-02-28 -> 2024-02-29` and `2029-02-28 -> 2028-02-29`.

Effects:
- `calculateNetIncome(…, '2024-02-29', '2025-02-28')` and `writeClosing` → `computeProfitAndLoss(yearStart, yearEnd)` include Feb 29 2024 activity that is already in the FY2024 closing.
- The year-close audit line and the closing record overstate (or understate) net income by that day's P&L.
- Balance-sheet snapshots are cumulative and are not affected.

Fix direction: derive the start from the previous closing's `yearEnd + 1` when one exists. Otherwise use "the day after the same month-end one year earlier" (end-of-month aware).


## PR-023: self-committing command handlers inside the command transaction (Low-Med)

`runRegisteredCommand` runs `handlerInTransaction` inside `db.runTransaction` or `executeIdempotent`: serializable, retried up to 8 times. That callback first reads the workspace row (`assertCommandCommitAccess`) and then calls the handler.

49 handlers ignore the `tx` argument and call a service that does `db.runTransaction(...)` again: a second connection and a separate commit. Examples:
- `invoice.writeoff`, `bill.spread`
- `payment.creditrefund` (`refundCredit`), `payment.void` (`voidPayment`), `payment.deposit` (`createDeposit`)
- payroll runs
- asset disposals
- the `workspaceHousekeeping` merges

**1. Pool starvation (reproduced, P-04-2).** Each call holds connection A (outer) while waiting for connection B (inner). With a pool of 2 and two concurrent calls, both outers hold the only connections and both inners time out: `#0 FAILED after 3218 ms: timeout exceeded when trying to connect`.

In production the standalone pool is 10 with a 15 s timeout (`poolConfig.ts:27,84`). Ten concurrent such commands, for example a bulk UI action, freeze all database access on that instance for 15 s, and then all ten fail.

**2. Lost exactly-once.**
- The idempotency record and the command audit row are written in the outer transaction. The money effect is committed by the inner one.
- If the outer then fails (serialization failure after the inner commit, a connection error, or an audit-write error), the client's retry with the same `Idempotency-Key` finds no record and runs the handler again.
- `executeIdempotent`'s own retry loop also re-invokes the handler.
- Most services refuse a repeat by state: `voidPayment` checks already void, `createDeposit` checks `depositTransactionId`, and `postPayRun` uses `refuseSameDay`. `applyCredit` and `applyUnappliedPayment` dedupe on `ctx.operationId`. `refundCredit` has no such guard: a repeated `payment.creditrefund` posts a second DR A/R / CR Cash refund, bounded only by the credit's remaining balance. The same happens with `payroll.run` sent with `again: true`.

Fix direction: pass `tx` into the services (they already take a `db`), or mark such commands `selfCommitting` so the executor runs them outside a transaction and writes the idempotency record after the service commits, keyed into the service's own transaction.


## PR-024: intercompany transfer with a negative amount across currencies (Low; code-traced)

`intercompanyInput.amountCents` is `z.number().int()`, and `prepareIntercompany` refuses only `!amountCents`. Same currency: `targetCents = amountCents`, so both sides flip together, which is a consistent reverse transfer. Different currencies: `givenTargetCents` must be `> 0` (L46).

So with `amountCents: -10000` (USD) and `targetAmountCents: 9000` (EUR):

| Book | Line | amountCents | Meaning |
|---|---|---|---|
| Source (USD) | Due From target | −10000 | credit: the source now *owes* the target |
| Source (USD) | Cash | +10000 | debit: cash **in** |
| Target (EUR) | Cash | +9000 | debit: cash **in** |
| Target (EUR) | Due To source | −9000 | credit: the target owes the source |

`TransactionValidator` makes `totalAmountCents` absolute (L67-72) and leaves the balanced signed lines alone, so both entries post. Cash is created on both sides, and each company records a payable to the other. Intercompany elimination (Due From against Due To) then fails by 2 × the amount.

Fix direction: require `amountCents > 0` and express direction by swapping source and target, or apply the sign of `amountCents` to `targetCents`.


## PR-025: `create` with an existing id bypasses the settled, applied, spread and lock guards (Medium)

`prepareCreate` (`documents.ts:181`) uses `data.id` when the caller sends one. `prepareDocumentPost` refuses a foreign-workspace id (`:283-285`) but, for a same-workspace id, builds `document = {...existing, ...data}` and continues with `action: 'create'`. Each protection is keyed to the action:

| Guard | Condition | Location |
|---|---|---|
| Applied/refunded credit: total, remaining, currency, back-to-draft | `if (action === 'create') { …; return; }` before the existing-credit checks | `documentPostService.ts:198-202` |
| DR-02 spread document | `action === 'update' && existing` | `:244` |
| Settled or written-off invoice/bill: back-to-draft, `amountPaidCents`, total | `action === 'update' && existing` | `:254` |
| A8-007 lock on existing live posting dates and the existing date | `if (action !== 'create')` | `:300-305`, and again in `beforeWrite` at `:371` |

INT-2 (`ledgerBulkCommit.ts:281-315`) does not catch this: the server builds the reversal of the live posting from fresh context, so there is no second live posting. The entity write is `t.set(…, {merge: true})` for create and update alike (`ledgerBulkCommit.ts:420`).

Probe `probes/p04-create-over-existing.ts` (live `lf_review`, same fixture as `src/tests/agent8-2026-11-16-p0-audit.test.ts`), exact output:

```
invoice settled: update → draft, paid 0      REFUSED  → 409 Cannot change a settled or written-off invoice to draft.
invoice settled: update amount 100           REFUSED  → 409 Document total cannot be reduced below recorded settlements and write-offs (30000).
invoice settled: CREATE same id amount 100   ACCEPTED → status=paid amountCents=100 amountPaidCents=30000 remainingCents=- settledByRecordsCents=30000
credit applied: update amount 25000          REFUSED  → 409 Cannot change the total of a credit note that has already been applied or refunded.
credit applied: CREATE same id amount 25000  ACCEPTED → status=applied amountCents=25000 amountPaidCents=- remainingCents=25000 settledByRecordsCents=-
locked: first post in June (open)            ACCEPTED → status=sent amountCents=50000 amountPaidCents=- remainingCents=- settledByRecordsCents=-
locked: update date → 2026-07-02             REFUSED  → 409 Period Locked: 2026-06-15 is in a closed period (closed through 2026-06-30).
locked: CREATE same id date 2026-07-02       ACCEPTED → status=sent amountCents=50000 amountPaidCents=- remainingCents=- settledByRecordsCents=-
  entries for the locked invoice: [{"d":"2026-06-15","r":null,"t":"50000"},{"d":"2026-11-29","r":"true","t":"50000"},{"d":"2026-07-02","r":null,"t":"50000"}]
```

Effects:
- **Settled invoice:** a $300 invoice with $300 of recorded payments now totals $1, so $299 sits as an unexplained overpayment.
- **Applied credit note:** a fully applied credit reopens with $250 to apply again. This double-counts a credit the customer already used.
- **Locked period:** the June figures stay intact, because the reversal is dated today (sandbox clock 2026-11-29). But the document leaves the closed month, which `update` refuses.

Roles: owner, accountant and bookkeeper (`documents.ts:125`). This is an insider/role-boundary issue, not a cross-tenant one.

Fix direction: in `prepareDocumentPost` and again in `beforeWrite`, refuse `action === 'create'` when `existing` is set (409 "already exists; use update"). Alternatively, treat it as an update for every guard.

## PR-026: deleting a chart account ignores posted entry lines (Medium)

`ACCOUNT_REFERENCES` (`chartAccounts.ts:291-298`) checks `transactions.{accountId,categoryId,fromAccountId,toAccountId}`, `journalEntries.accountId`, `budgets.accountId`, and `billLines` / `invoiceLines` / `bankRules`. `TransactionSchema` (`src/schemas.ts:42-68`) has no top-level account field; a posting names accounts only in `lines[].accountId`. `billLines`, `invoiceLines` and `bankRules` have no table in the 75-migration schema, so pgFirestore logs "has no table; reads return nothing". The check therefore passes for any non-system account, however much has been posted to it. Only `isSystem` accounts are protected.

The client hides this: `workspaceActions.ts:110-113` checks `lines` against the transactions loaded into the store and offers "archive" instead. The UI comment at `:141` says the server "refuses an account that anything names (a line, …)". The server does not, and the assistant/API path (`chartaccount.delete` is a registered command, risk high) has no client check.

Probe `probes/p04-chart-delete-lines.ts` (live `lf_review`):

```
[Database] Collection "billLines" has no table; reads return nothing.
[Database] Collection "invoiceLines" has no table; reads return nothing.
[Database] Collection "bankRules" has no table; reads return nothing.
handler result: {"id":"probe-chartdel-acc","name":"Rent expense"}
account row still exists: false
posted entry still names it: {"accountId":"probe-chartdel-acc","amountCents":250000}
```

Balance computations seed their maps from the chart (`LedgerEngine.computeDimensionalBalances:267-271`), so lines on the deleted account have no account to roll into. Statements built from the chart lose those amounts, and the deletion cannot be undone (`inverse()` is null). Other references are not checked at all: document lines, items' income/expense/inventory accounts, workspace `defaultAccountMappings`, autoRules and recurring templates.

Fix direction: test `lines[].accountId` (jsonb containment on `transactions.data->'lines'`), check the real collections (`autoRules`, `recurring`, `inventory`, documents' lines, workspace mappings), and run the reads on `tx`.

## PR-027: command previews read foreign-workspace records by id (Low)

The executor's preview path (`commandExecutor.ts:630-662`) checks membership and role for `ctx.workspaceId`, then calls `command.preview(ctx, input)`. The previews below fetch `collection(x).doc(input.id)` and return fields with only an `exists` check:

| Command | Lines | Returned |
|---|---|---|
| `chartaccount.delete` | `chartAccounts.ts:331-338` | account code and name |
| `support.status` | `support.ts:201-205` | ticket subject (triage roles) |
| `support.ticket` | `support.ts:106-110` | whether the ticket id exists |
| `inventory.revalue` | `inventoryStock.ts:268-280` | item name, quantity on hand, unit cost (`prepareRevalueStock` validates only the accounts) |
| `document.save` | `attachments.ts:108-111` | whether the document id exists |

Probe `probes/p04-preview-cross-tenant.ts` (stub db returning a row with `workspaceId: 'ws_OTHER'`):

```
chartaccount.delete preview: {"title":"Delete the account 6990 Owner loan – J. Doe (confidential)","lines":["This cannot be undone — it is only allowed while nothing names the account."]}
support.status preview:      {"title":"Mark the ticket closed","lines":["Refund dispute with ACME, ref 4471"]}
```

Exploitation needs the foreign id. Chart and inventory ids are random (`doc()` / `acc_<uuid>`), and support ids are `feedback-<uuid>` from `feedbackTicket.ts:45` but client-chosen in `SupportView`. Client-supplied ids (`chartaccount.register` takes `input.id`) can be predictable. The handlers themselves are correctly scoped.

Fix direction: apply the handler's `workspaceId !== ctx.workspaceId → 404` check in each preview, or add a shared `ownedDoc(ctx, collection, id)` helper.


## PR-028: generic record save can change an accepted order's total (Low)

`estimate.save` (`estimates.ts:143-148`) refuses `lines` and `amountCents` once a quote is not `draft`/`sent`. The generic `record.save` command (`plainRecords.ts:103-137`, roles owner/accountant/bookkeeper) accepts `estimates` and relies on `guardPlainRecordSave`. For locked estimates that guard compares only `ESTIMATE_DEAL_KEYS` (`plainRecordGuards.ts:15`), which name `totalCents`/`items`/`subtotalCents` but not `amountCents` or `milestones`. Estimates are written with `amountCents` (`estimates.ts:64`), and the order-limit check reads exactly that field (`ledgerBulkCommit.ts:270`: `totalCents = est.data()?.amountCents`).

Probe `probes/p04-estimate-record-save.ts` (stub tx, accepted estimate of 10 000):

```
lines (guarded key)  REFUSED  → An accepted or converted estimate cannot be edited; make a new revision.
amountCents          ACCEPTED → {"amountCents":50000}
milestones           ACCEPTED → {"milestones":[{"id":"m1","label":"All","percent":100}]}
```

Effect: the accepted order now reads 500.00, so invoices converted from it may total up to 500.00 rather than the agreed 100.00, and order reports show the wrong value. The same guard set also leaves `expiryDate`, `date` and `description` writable, which is harmless.

Fix direction: add `amountCents` and `milestones` (or every key `estimate.save` locks) to `ESTIMATE_DEAL_KEYS`, or route estimates out of `PLAIN_RECORD_COLLECTIONS`.


## PR-029: batch update can detach a posted entry from its source document (Medium)

`BATCH_FIELDS` (`ledgerBatchUpdate.ts:29-34`) includes `metadata` and `isLocked`. `batchWrites` refuses `lines`/`status` changes to an entry whose **stored** metadata names a source document (`:155-158`), and refuses revaluation entries via `revaluationEntryLock(entry)` (`:138`). Both checks read the row before the update, while `metadata` itself is written as sent (`t.update(ref, {...updateData})`, a whole-field replace). Two batches therefore get past both guards:

1. `{ id, data: { metadata: {} } }`: accepted, because only `lines`/`status` are gated.
2. The entry is now an ordinary manual entry. Its document no longer owns it, and its lines can be batch-edited (the total and home value stay pinned, but amounts can move between accounts, for example from AR to Cash).

Every document-posting path finds a document's live entries by `metadata.<docKey>`: the posting builders' reversal set (`documentPostService.ts:288-295`) and INT-2 (`ledgerBulkCommit.ts:303-315`). So the next save of the invoice treats it as never posted and books a second accrual.

Probe `probes/p04-batch-metadata-detach.ts` (live `lf_review`, all calls as a bookkeeper), exact output:

```
1. invoice 1,000.00 posted; AR = 100000 | accrual 6fbac28a-cabf-443d-81a6-55b602d04c2e metadata.type = invoice-accrual
2. batch edit of its lines:      REFUSED → Entry 6fbac28a-cabf-443d-81a6-55b602d04c2e belongs to a source document; update or void th
3. batch replace of its metadata: ACCEPTED → {"updated":1}
4. ordinary edit of the invoice (same 1,000.00): ACCEPTED; AR now = 200000
   entries: [{"t":null,"i":null,"a":"100000","r":""},{"t":"invoice-accrual","i":"ws_p047_c1cebb_inv1","a":"100000","r":""}]
```

The reverse direction is also open (code-traced): `journal.create` and `journal.bulk` refuse a manual entry whose metadata names a document (`serverPostedDocuments.ts:5-13`). A batch, however, can add `metadata: {invoiceId: X, isReversal: true, reversesTxId: <X's accrual>}` to any manual entry afterwards. The posting builders then treat X's live accrual as already reversed.

Reachability: the bookkeeper role and up, `allowPlatformAdmin`, and API keys with `write:transactions` (`apiAuthenticate.ts:72` maps every `/transactions` path to it). No client screen sends `metadata` in a batch (`grep` of `/api/v1/transactions/batch` callers), so this needs a deliberate API or assistant call. A careless integration that sends `metadata: {note}` would trigger it by accident.

Fix direction: drop `metadata` from `BATCH_FIELDS`, or merge it and refuse changes to server-owned keys (`type`, `invoiceId`, `billId`, `paymentId`, `creditNoteId`, `vendorCreditId`, `isReversal`, `reversesTxId`, revaluation and depreciation links). Also drop `isLocked`.


## PR-030: client-appended audit notes can use server-reserved action names (Low)

`auditAppendInput.action` is checked only against `ACTION = /^[A-Z][A-Z0-9_]{2,63}$/` (`audit.ts:24,28`). `details` is `Record<string, string|number|boolean|null>`, and the row is written through the same `writeServerAuditLog` the server uses, with no `source: 'client'` marker. `uid` is forced to the actor, but the action and details are free. Code-traced readers that trust the action name:

- `balanceService.closedYearEndsFromLogs` (`:358-367`): any `FISCAL_YEAR_CLOSE` row with `details.lockPeriod === true` and a `closingDate` on or before the lock date adds a snapshot date. `snapshotRebuildPlan` and `rebuildSnapshotsInTransaction` then build a frozen `periodBalances` row there. The figures come from real entries, so the effect is extra snapshot rows, not wrong totals.
- `src/lib/accessReview.ts:149-161` (the access-review / audit evidence screen): a bookkeeper can append `USER_LOGIN` (uid = self), so their row shows "required-on" (proof of passing two-step login) without a real sign-in after the rule was set. They can also append `ROLE_CHANGE` with `details.targetUid = <someone>` or `TWO_STEP_REQUIREMENT_SET` to move the rule date.

The only client caller (`src/hooks/transactionActions/shared.ts:83`) sends ordinary activity notes.

Fix direction: give appended notes a `CLIENT_` prefix or `details.source = 'client'`, or keep a reserved-name deny list (every action the server writes), and have `accessReview` / `balanceService` ignore client-sourced rows.


## PR-031: vendor bank-detail changes are unaudited and unapproved (Low)

`VendorRecordSchema.bankDetails` (`vendors.ts:38-42`) is editable through `vendor.update` by owner, accountant and bookkeeper, and by API keys (no `peopleOnly`). The patch is a plain `tx.update` (`:118-125`). `audit()` records only the action and the vendor name (`:135-142`), so the old and new account numbers are not kept anywhere. The client edit path is `PartyProfilePanel.tsx:127-130`.

`PaymentRunDialog.tsx` reads `vendor.bankDetails` (`:54`) into `bankFileRows`, and `downloadBankFile` (`:67-69`) runs right after the payments are recorded (`:79`). A changed account number therefore reaches the bank file in the same session, and nothing shows that the details changed since the last run.

Code-traced only; no probe needed (the flow is a straight read and write).

Fix direction: on a `bankDetails` change, write the masked before/after into the audit details, notify owners (`notify(... onlyUids: owners)`), and flag the vendor "bank details changed on <date>" in the payment run until an owner confirms. Optionally make bank-detail changes owner-only or `peopleOnly`.


## PR-032: verify-session accepts invoice-payment Checkout sessions as plan purchases (Low)

`billingRoutes.ts` verify-session (`:124-170`) retrieves the session and proceeds when `session.payment_status === 'paid' && session.metadata?.workspaceId === workspaceId` (the caller must be that workspace's owner). It then sets `plan: planFor(session.metadata?.plan).id`, grants `computeCreditBalance += 1,000,000` (10,000,000 for enterprise), and overwrites `stripeCustomerId`/`stripeSubscriptionId` with the session's values, which are null for a one-off payment. The once-per-session claim (`checkoutSessionClaimId`) stops replays of the same session, but not new sessions.

The public invoice pay route creates exactly such sessions: `mode: 'payment'`, `metadata: { invoiceId, workspaceId, paymentToken, … }` (`publicInvoiceRoutes.ts:190-222`). Path: an owner issues a 0.50 invoice to themselves, pays it on `/i/<token>` (the money goes to their own connected account, less fees), and posts that `cs_…` id to verify-session. The webhook path is not affected: it requires `session.mode === 'subscription' || session.metadata?.plan` (`stripeWebhookRoutes.ts:39`).

Credits gate AI turns (`aiRoutes.ts:122-152`, `brainRoutes.ts:37`), developer API calls (`apiAuthenticate.ts:184`) and deep audits (`developerUsageQuota.ts:9`), all of which cost the platform money.

Precondition: `connectedPayoutAccount(workspace)` must be set, or the pay route answers 409. No server code writes `workspaces.stripeConnectAccountId`, and the `workspaces` RLS gives members read only (`member_read`), so today it is staff-configured. Any future self-serve Connect onboarding makes this open to every workspace.

Probe `probes/p05-verify-session-invoice.ts` (Stripe `retrieve` stubbed the same way as `src/tests/aup15-billing-credit-once.test.ts`; live `lf_review`), exact output:

```
before: plan = free | computeCreditBalance = 100000
verify-session with an INVOICE payment session (mode=payment, amount 0.50, no plan): 200 {"status":"success","plan":"free"}
after:  plan = free | computeCreditBalance = 1100000 | computeLimit = 1000000
```

Fix direction: require `session.mode === 'subscription'`, a `metadata.plan` that resolves to a paid plan, and `session.subscription`. Also skip the update when `metadata.invoiceId` is present.


## PR-033: bank-feed CSV upload misreads day-first dates (Low)

`POST /api/upload-bank-csv` (used by `BankFeedImport.tsx:82`) normalizes dates with `usMatch = /^(\d{1,2})[/|-](\d{1,2})[/|-](\d{2,4})$/` and maps the parts to `[, m, d, y]` (`logsUploadRoutes.ts:100-104`). Only `civilDateParts` then rejects impossible dates. The upload is all-or-nothing (`:160-164`), so:

- a day-first file with any day above 12 is refused whole (functional failure for UK, IL, EU and AU users);
- a day-first file whose days are all 12 or less (a weekly or early-month export) is accepted, and every date moves to another month, sometimes a future one. The next step maps and imports these rows as bank lines.

The app already has a date-order control (`StatementFormatControls.tsx`, `israeliBankCsv.ts` `IsraeliBankDateOrder`) on the other statement importer. This route takes no such input, and `workspace.locale/country` is not consulted.

Probe `probes/p05-bank-csv-dates.ts` (real route and real `authenticate`; HS256 test secret; probe user seeded into `auth.users` and removed afterwards), exact output:

```
UK statement, 3-12 Oct 2026 (day-first): HTTP 200 Rent → 2026-03-10 | Client receipt → 2026-07-10 | Card fee → 2026-12-10
UK statement, 3-28 Oct 2026 (day-first): HTTP 422 {"status":"error","message":"1 row could not be read, so nothing was imported. Fix it in the file and upload it again (row 2: The date \"28/10/2026\" is not a r
```

Fix direction: accept a `dateOrder` field (default from the workspace country), detect the order from the whole file (any first part above 12 means day-first), and refuse ambiguous files instead of guessing.


## PR-034: vendor payout run sends money before the payment is validated (High)

Order of operations per payout item (`paymentRoutes.ts:255-345`):

1. `committedPaymentReplay`: replay of an already-booked operation.
2. The vendor belongs to the workspace and has `stripeConnectAccountId`.
3. **`stripe.transfers.create({ amount: item.amountCents, destination, … }, { idempotencyKey: payout_<ws>_<op>_<fingerprint(params)> })`**: the money moves.
4. `createPaymentIdempotent(...)`, which runs `createPaymentInTransaction`: role, `assertPostingOpen(paymentDate)`, cash and offset account in the workspace, document exists and is not void, draft, cancelled or rejected, **`billAwaitsApproval` (`BILL_PAID_BEFORE_APPROVAL`, G-19)**, same currency, and no allocation above the remaining balance (`paymentService.ts:228-335`).
5. If step 4 throws, the `catch` pushes the item to `failed` (`:337-343`). The transfer from step 3 is neither reversed (`transfers.createReversal`) nor recorded anywhere except Stripe.

Consequences:
- **Approval control bypass:** a bookkeeper can pay a bill that still awaits owner approval. The money goes to the vendor and the books refuse the payment.
- **Unbooked cash out:** any locked-period, overpayment or bad-cash-account refusal leaves a real transfer with no payment, no AP reduction and no audit row (the run audit is written only when `completed.length > 0`).
- **Double payment on retry:** `transferParams.description` contains `payoutBatchId = pob_<payDate>_<op>`, so the idempotency fingerprint changes with the date. Fixing the date and retrying sends a new transfer, and only the second one is booked.
- `item.amountCents` is never checked against the allocations' sum before transferring.

Probe `probes/p05-payout-transfer-first.ts` (real `paymentRouter` and real payment service on live `lf_review`; `stripe.transfers.create` stubbed with Stripe's idempotency-key behaviour; caller is a bookkeeper), exact output:

```
1. 5,000.00 bill awaiting approval (limit 1,000.00): HTTP 200 completed=0 failed=A bill over the approval limit is approved before it is paid | transfers so far=1 (500000 cents) | payments booked=0
2. 200.00 approved bill, pay date in locked September: HTTP 200 completed=0 failed=Period Locked: 2026-09-20 is in a closed period (closed through 2026-0 | transfers so far=2 (520000 cents) | payments booked=0
3. same item retried with the date corrected to Oct: HTTP 200 completed=1 failed=0 | transfers so far=3 (540000 cents) | payments booked=1
```

Precondition: Stripe is configured and the vendor row has `stripeConnectAccountId`. No user-facing path writes that field today; the payment run UI tells users to connect payout accounts (`PaymentRunDialog.tsx:210`).

Fix direction: validate first. Run `createPaymentInTransaction` (or a dry-run of its checks) and write a `pending_transfer` payment plus the idempotency key in one transaction, then transfer, then mark it sent. On transfer failure, void the pending payment. Keep the transfer idempotency key stable per `operationId` (drop the date from the fingerprinted params), and refuse `amountCents ≠ Σ allocations`.


## PR-035: a viewer's backup export contains payroll and employee bank details (High)

`handleWorkspaceExport` (`workspaceApiRoutes.ts:105`) runs `authorizeWorkspace(authReq, workspaceId)`, a membership check with no role list, and then `exportWorkspaceBackup(db, workspaceId, uid)`. That function reads every `BACKUP_TABLES` collection with the server's database handle, so RLS does not apply. The tables include `employees` and `payRuns` (`workspaceRestoreService.ts:79-80`), plus customers, vendors, bank lines and everything else.

What the rest of the product allows a viewer:

| Path | Viewer |
|---|---|
| Browser reads of `employees` (RLS `employee_read`: writer, or the employee's own row via `timeUid`) | refused |
| Browser reads of `payRuns` (RLS `payrun_read` = `lf_can_write`) | refused |
| Payslip PDF (`/pay-runs` mount, `requireWorkspaceRole(['owner','accountant'])`) | refused |
| Restore (`requireWorkspaceRole(['owner'])`) | refused |
| **Backup export** | **allowed: everything** |

`Employee` (`src/model/operations.ts:163-193`) holds `salaryCents`, `deductions` (garnishments by name, e.g. a child-support order), `filingStatus`, `bankRouting`, `bankAccount` and `bankAccountType`. These are stored in plain text (`commands/employees.ts:77-79`) and feed the NACHA direct-deposit file.

Probe `probes/p05-viewer-backup-payroll.ts` (real `registerWorkspaceApiRoutes`, real `apiAuthenticate` with an HS256 test token, live `lf_review`; the caller is a verified user whose role is `viewer`). Run with `env NODE_ENV=test npx tsx …`. Exact output:

```
viewer GET /export: HTTP 200
  employee: Dana Cohen salaryCents=14500000 bankRouting=021000021 bankAccount=000123456789 deductions=[{"kind":"garnishment","name":"Child support order 22-1187","amountCents":85000}]
  payRun: [{"name":"Dana Cohen","netCents":801200,"employeeId":"ws_p054_e1be76_e1","grossCents":1208333}]
same viewer under RLS: workspace row visible=1 (claims work), employees visible=0, payRuns visible=0
```

The same holds for an API key with `read:workspaces` scope. That needs an owner to create the key, so it is less of a concern, but the key then carries payroll data the owner may not expect.

Fix direction: require a writer role for the JSON backup (it is the input to an owner-only restore), or build the export per role and leave out `employees` and `payRuns` (and other payroll tables) unless the caller is owner or accountant. The CSV branch (transactions only) can stay open to members. Consider also masking `bankAccount` (last 4) in any export that is not the owner's.


## PR-036: delivery note readable across workspaces through a GET body (Low-Med)

`stockGate` (`inventoryRoutes.ts:222-227`) picks the workspace to authorize as `req.body.workspaceId || req.params.workspaceId || req.query.workspaceId`. The delivery-note handler (`:147`) ignores the body and uses `req.query.workspaceId`. It then checks only that the order belongs to *that* workspace (`order.workspaceId !== workspaceId`), not that the caller may read it. The global JSON parser (`applyJsonBodyParser`, 1 MB) parses bodies on GET requests too.

The other `stockGate` routes are POSTs whose handlers use `workspaceOf(req)` (body first, the same order the gate uses), and their commands re-check membership. `landedCostRouter`'s `membersGate` reads the body in both places. Only this GET mixes sources.

Probe `probes/p05-delivery-note-cross-tenant.ts` (real `createInventoryRouter`, live `lf_review`; the caller is the owner of A with no role in B; the GET body is sent with `node:http` because `fetch` refuses GET bodies, as curl would send it). Exact output:

```
A. intruder, query names B only: HTTP 403 application/json {"error":"Forbidden"}
B. intruder, GET body {"workspaceId":A} + query B: HTTP 200 application/pdf 17946 bytes, header names "inline; filename="delivery_note_SO-1042_2026-11-02.pdf"", plain text in PDF: Victim Ltd
```

Exploitability: the caller needs B's sales-order (estimate) id and a delivery id (`dlv_` + 20 hex chars, client-made with `crypto.getRandomValues`). The PDF shows only the first 8 of those hex chars. So this is a broken isolation check rather than a guessable leak.

Fix direction: apply #375's rule in `stockGate` (refuse when body, params and query name different workspaces), and have the handler use the workspace the gate checked (put it on `res.locals`).


## PR-037: approval delegation outlives the delegator (Low)

`setApprovalDelegate` checks at grant time that the delegator is an owner or accountant and that the delegate is a non-viewer member (`delegationProblem`). After that, the server guards (`billApprovalGuard.ts:26-27`, `invoiceApprovalGuard.ts:25`) treat `approvesInPlace(workspace, uid, today)` as approval authority. That function only looks for an unexpired entry with `to === uid`; it never checks that `from` is still a member with an approving role. Nothing clears the entry when membership changes: `workspace.removemember` and `workspace.updaterole` leave `approvalDelegates` as it is. The only way to remove it is `setApprovalDelegate({ clear: true })` by the delegator, who may no longer be in the workspace.

Probe `probes/p06-stale-delegation.ts` (real `serverBillApproval` and `serverApproval`; a held 5,000.00 bill entered by another bookkeeper, approval limit 1,000.00). Exact output:

```
control: bookkeeper C (no delegation) approves: refused: Only owners and accountants approve or reject a bill over the approval limit
delegate B, accountant A still in the workspace: bill 5,000.00 (limit 1,000.00) -> approved by book_B
delegate B, A REMOVED from the workspace: bill 5,000.00 (limit 1,000.00) -> approved by book_B
delegate B, A DEMOTED to viewer: bill 5,000.00 (limit 1,000.00) -> approved by book_B
invoice 5,000.00, A removed: delegate B -> approved by book_B
```

The delegate still cannot approve their own entry when another approver exists (the second-person check). The delegate also counts toward that check (`soleApprover`), so a stale delegation can stop a real sole owner from self-approving.

Also: `deleteAccount` (`accountDeletionService.ts`, `plan.leave`) removes the person with `withoutMember` and leaves `approvalDelegates` untouched, so a delegation from someone who deleted their account keeps working too.

Fix direction: in `approvesInPlace`, require that `from` is still a member with role owner or accountant (and `to` is not a viewer). Drop a person's delegations, both given and received, in `removemember` and `updaterole`. Let an owner list and revoke any delegation.


## PR-038: the deep audit reads every `income` account as no revenue (Medium)

**Where:** `src/server/services/deepAuditWorker.ts`
- Lines 46-49: `if (a.type === 'revenue') totalRevenue -= bal; if (a.type === 'expense') totalExpense += bal;`
- Lines 75-78: the per-customer revenue uses the same `a?.type === 'revenue'` test.
- Line 52: receivables are `invoices.filter(inv => inv.status !== 'paid')`.

**What happens:**
- `ChartAccountType` allows both `income` and `revenue`. The chart templates use `type: 'income'` 48 times; `'revenue'` appears 3 times in all of `src/lib` and `src/server`. `calculateNetIncome` (`src/lib/txFilters.ts:402`) accepts both; the worker accepts only `revenue`.
- With an `income` chart, revenue is 0. So EBITDA is minus the expenses, the base valuation is `max(0, EBITDA) × 4.5` = $0, and the "adjusted" valuation goes negative after the receivable drag. The customer ranking is empty, so the concentration check reports "healthy" whatever the real concentration is.
- COGS accounts (`cost_of_goods`) are left out of the expenses.
- Draft and void invoices are counted as receivables, with an 8% "cost of capital" charge for every day since their due date.
- The figures are all-time, not for a period.
- `$` is hard-coded in the narrative whatever the workspace currency.
- The job still finishes as `completed` and takes 1,200 compute credits (`incrementShardedCounter(... -1200)`).

**Who can reach it:** owner, accountant or bookkeeper, through `audit.deep` (`src/server/commands/deepAudit.ts`). Platform admins can run it too.

**Reproduction:** P-06-2 (`probes/p06-deep-audit-income.ts`, stub db, `env NODE_ENV=test`). The ledger has 100,000.00 of sales on an `income` account, 20,000.00 of rent, one draft invoice and one void invoice:
```
ebitdaCents: -2000000 | impliedValuationBaseCents: 0 | adjusted: -416438
concentration ratio: 0 | ranking: []
receivables counted: inv_draft_1 Draft Co 5000000; inv_void_1 Void Co 3000000
```

**Fix direction:** classify accounts with `isIncomeAccount` / `resolveAccountRole` (as `calculateNetIncome` does), and count COGS. Take receivables from posted, open invoices only (not draft, void or credit). Use a period, and format money in the workspace currency.

**Extension (batch 08):** the public metrics API has the same root cause. `src/server/routes/metricsAuditRoutes.ts`:
- `GET /api/v1/metrics` (line 41) and `GET /api/v1/metrics/summary` (line 221) sum revenue only for `acc.type === 'revenue'`. On the default chart (`income`) they return `grossRevenueCents: 0` and `netIncomeCents` = −expenses.
- The SaaS (line 60) and real-estate (line 87) archetype metrics use the same test, so MRR and rental revenue read 0.
- The retail COGS test (line 111) is `a.type === 'expense'` plus a name match, so a `cost_of_goods`-typed account is never found: gross profit, margin and inventory turnover come back `null` ("unknown") even when COGS is posted.
- `currentAssetsCents` is every asset account, including fixed assets.
These figures are what an API key holder (an integration or a BI tool) receives. The API docs page (`components/platform/ApiHubAnalysisDocs.tsx:13-22`) advertises the endpoint.


## PR-039: `journal.recategorize` skips the document-posting guard and the client's other limits (Medium)

**Where:**
- `src/server/services/recategorizeService.ts:49-100` (`recategorize`).
- `src/server/commands/transactions.ts:33` (`journal.recategorize`: roles owner, accountant, bookkeeper; in the command manifest).

**What the server checks:**
- The role.
- Both accounts belong to the workspace.
- The entry is in the workspace and is not void or certified.
- `expectedUpdatedAt`, when sent.
- The closed period.
- The named bank account is a cash account and the entry has a line on it.
- The target is active and is not the bank.

Then `recategorizedLines` moves **every** other line to the target.

**What it does not check:** the client's `previewFinancialAction` (`src/lib/rulesEngine.ts:116-131`) refuses all of these before it sends the request. The server repeats none of them:
- **Entries linked to a document** (`invoiceId`, `billId`, `paymentId`, `loanId`, `payrollId`, `assetId`), locked entries and reversals. `journal.update`, `journal.delete` and `journal.reverse` refuse a document's own posting with `documentEntryRefusal` (`ledgerEditGuards.ts:86`); recategorize never calls it.
- **Entries that are not a two-line pair**, and entries with tax or splits. A VAT line is moved into the target account along with the net line.
- **A target account in another currency.** The cents are moved without conversion.
- **An expense rule's target role** (expense or COGS).

**Effect:** the ledger stops agreeing with the documents. An invoice that the AR subledger shows as paid still shows as owed in the AR control account, and its income is booked twice. A bill payment moved off AP doubles the expense. Recoverable VAT ends up in an expense account and drops out of the VAT return. The UI path (auto-rules) is protected; the API, developer keys, the agent command surface and any future client are not.

**Reproduction:** P-06-3 (`probes/p06-recategorize-document-entry.ts`, live `lf_review`; the caller is a bookkeeper):
```
journal.update guard on the payment entry: This entry belongs to a source document. ...
invoice payment: AR line -> Sales    ACCEPTED ({"changed":1}) -> lines: cash 30000, rev -30000
taxed purchase -> EUR account        ACCEPTED ({"changed":1}) -> lines: cash -11000, eur 10000, eur 1000
after: AR ledger balance 30000 (INV-1 is paid, so 0 expected) | Sales -60000 (-30000 expected)
```

**Fix direction:** apply `documentEntryRefusal` (plus locked, reversal and event-linked checks) in `recategorize`. Require the same two-line, untaxed, unsplit shape the client requires, or move only the single counter line. Refuse a target whose currency differs from the line's.


## PR-040: the duplicate-filing check compares only identical periods (Low)

**Where:** `src/server/services/taxReturnService.ts`, in the `fileTaxReturn` transaction:
```
const samePeriod = (...).docs.map(d => d.data()).filter(r => r.startDate === input.startDate && r.endDate === input.endDate);
```

**What happens:**
- A return for 2026-01-01..2026-03-31 is filed. A return for 2026-03-01..2026-05-31, or for 2026-02-01..2026-02-28, is then accepted. Both store boxes computed from the same documents, so March's (or February's) sales and tax are recorded as filed twice.
- Filing sets no lock. Documents in a filed period can still change afterwards (`TaxLiabilityView.tsx:114-115` shows the differences only for the identical period and suggests closing the period).
- There is no record of which return a document was filed in.

**Who:** owner or accountant (`tax.file`).

**Reproduction (from the code):** file period A, then a period B that overlaps A with a different start or end. Both `t.create` calls succeed, because only `ref` (same dates) and `samePeriod` (same dates) are checked.

**Fix direction:** refuse a period that overlaps a filed one in the same registration scope, unless it is marked as an amendment. Optionally set a tax lock date when a return is filed.

## PR-041: contact merge leaves payments' `customerId` / `vendorId`, stranding unapplied deposits (Low-Med)

**Where:** `src/server/services/contactMergeService.ts:17-37`. The `refs` list re-points `payments.contactId` only.

**What happens:**
- `createPaymentInTransaction` stores `contactId` **and** `customerId` / `vendorId` (`paymentService.ts:418,437-438`).
- After a merge, a payment from the removed contact has `contactId = keep` but `customerId = removed`.
- `applyUnappliedPayment` takes `partyId = payment.customerId` (`paymentService.ts:655`) and refuses any document of another party (`:673`). Every invoice now belongs to the kept customer, and the removed customer is deleted, so the unapplied amount can never be applied.
- `advancePayments.ts:61` lists the payment under the kept customer (it reads `contactId` first), so the screen offers a credit that the server refuses.
- The vendor side is the same.
- **Also not re-pointed:** `paymentAllocations.partyId`, and the removed contact's `metadata` (for example RMAs) when the kept contact already has `metadata`, because `mergedPartyFields` only fills empty fields.

**Who:** owner or accountant (`mergeContacts`).

**Reproduction:** P-06-4 (`probes/p06-merge-strands-deposit.ts`, live `lf_review`):
```
merge "Acme Ltd." into "Acme Ltd"                    OK  {..."moved":{"payments":1}}
payment after merge: contactId=acme customerId=acme2 unappliedCents=50000
duplicate customer still exists: false
apply the deposit to INV-1 (Acme Ltd)                REFUSED 400 INV-1 belongs to another customer
```

**Workaround today:** void the payment and enter it again under the kept customer.

**Fix direction:** add `payments.customerId` / `payments.vendorId` and `paymentAllocations.partyId` to `refs`, and merge `metadata` keys instead of skipping when the kept contact has some.


## PR-042: AI fallbacks return canned results and still charge credits (Low)

**Where:** `src/server/services/aiBackendService.ts:70-79` (`generate-forecast`), `:154-162` (`analyze-trends`); the charge is at `src/server/routes/aiRoutes.ts:147-157`.

**What happens:**
- `generate-forecast`, when there is no model client or no transactions, returns `points` equal to the historical totals and `confidence: points.length > 5 ? 88 : 60`. It has no `degraded` flag, unlike the error branch (`degraded: true, confidence: null`). The client (`src/services/aiService.ts:125`) gets a "forecast" that is the past, with 88% confidence.
- `analyze-trends`, with no model client, returns `trends: ["Expense velocity consistent with operations."]` and `strategicAdvice: ["AI trend analysis complete."]`. These are fixed sentences, not an analysis.
- `aiRoutes.ts:152` takes `TASK_WEIGHTS[task]` (300 for both) from `computeCreditBalance` before `processTask`. The refund (`:161-165`) runs only when the task throws. These branches return normally, so the workspace pays for them.

**Who:** any workspace member who calls `POST /api/ai/process` (or the UI action), on an installation without `GEMINI_API_KEY` or while the key is missing.

**Reproduction:** from the code. With `GEMINI_API_KEY` unset, `AIBackendService.processTask('analyze-trends', { transactions: [] })` returns the fixed text above.

**Suggested direction:** return `{ degraded: true, source: 'unavailable' }` with no figures (as `strategic-analysis` does), and refund or don't charge degraded answers.

## PR-043: PDFs format every amount as two-decimal cents, whatever the currency (Medium)

**Where:**
- `src/server/services/pdfService.ts:177-180`: `money` divides by 100 and formats with exactly 2 decimals (`toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })`). This is used for every line, the subtotal, tax, discount, total, deposit and amount due.
- `src/server/services/chequePdf.ts:48`: the same `/ 100`. `:65-66` gives the figures and `amountInWords(cents)` ("… and 56/100"). `:70` prints the currency code as the unit for non-USD cheques.
- `src/server/services/payslipPdf.ts:23`: the same `/ 100`.
- Also, in an audit sentence only: `deletionRecord.ts:33`.

**What happens:**
- Amounts are stored in the currency's minor unit. `parseAmountToCents` (`src/lib/moneyFormat.ts:185`) scales by `currencyDigits`: 0 for JPY, 3 for KWD/BHD/OMR/JOD/TND/LYD/IQD.
- The email text uses `formatMoney` (currency-aware), so the email body and the attached PDF disagree.
- JPY 10,000 prints as JPY 100.00 (100 times too small). KWD 1.250 prints as KWD 12.50 (10 times too big).
- This affects the invoice, estimate, sales order, credit note, statement, bill, purchase order and vendor credit PDFs, plus cheques and payslips.

**Who:** any workspace whose currency (or a document's currency) does not have 2 decimals. The documents go to customers, vendors (cheques) and employees (payslips).

**Reproduction:** P-06-6 (`probes/p06-pdf-minor-units.ts`, no setup):
```
USD: typed "100.00" -> stored 10000 minor units | email body: $100.00 | PDF line: USD 100.00 | PDF total: USD 100.00
JPY: typed "10000" -> stored 10000 minor units | email body: ¥10,000 | PDF line: JPY 100.00 | PDF total: JPY 100.00
KWD: typed "1.250" -> stored 1250 minor units | email body: KWD 1.250 | PDF line: KWD 12.50 | PDF total: KWD 12.50
```

**Suggested direction:** format with `minorToMajor` / `currencyDigits` (`src/lib/currencyMinorUnits.ts`). Write the cheque fraction with the currency's digits, or refuse cheques in currencies without 2 decimals.

## PR-044: emailing a held invoice approves it, bypassing the two-person rule (Medium)

**Where:** `src/server/services/documentEmailService.ts:99-111` (the hold check) and `:159-160` (the approval write).

**What happens:**
- `serverApproval` (`invoiceApprovalGuard.ts`) enforces the two-person rule on saves:
  - An approver's own save that issues an over-limit invoice stores `approval: awaiting, requestedBy: <them>`.
  - An attempt to approve it themselves is refused with `TWO_PERSON_REFUSAL`.
- `emailInvoice` checks `holdsSending(...)`. If the invoice is held and the sender `isApproverRole` (owner or accountant), it sends anyway. It then writes `approval: approvalDecision(settings, 'approved', { uid: input.uid })`, so `decidedBy` is the sender.
- There is no `twoPersonOn` / `mayApprove` check. The accountant who prepared the invoice approves it by emailing it, and the customer receives it.
- The same path lets an approver send an invoice that the other approver sent back (`rejected`). This also marks it approved.
- **Smaller issue:** a delegate who approves in someone's place (`approvesInPlace`, BG-07) is recognised by `serverApproval` but not here.
- **Bulk path (found in batch 07):** `DocumentBulkBar` → `services/bulkDocumentActions.ts:57` `emailInvoices` calls the same route for every selected invoice. `sendPlan` (`src/lib/bulkDocuments.ts:34,72`) skips only `draft`, `void`, `cancelled` and `rejected`. A held invoice has status `pending`, so one bulk Email sends and approves every held invoice in the selection.

**Who:** an accountant (or owner) in a workspace with `twoPersonRule: true` and invoice approval on.

**Reproduction:** P-06-7 (`probes/p06-email-two-person.ts`, live `lf_review`, test mail transport):
```
accountant issues a 5,000.00 invoice (limit 1,000.00) -> approval stored: {"state":"awaiting","thresholdCents":100000,"requestedAt":"…","requestedBy":"u_a_9b0bdc"}
accountant approves own invoice via save: REFUSED -> Under the two-person rule, someone else approves what you prepared
accountant clicks Email: SENT to p067-9b0bdc@example.com
mail transport saw: [ 'p067-9b0bdc@example.com "Invoice INV-1 from P067" attachments=1' ]
invoice after: status sent | approval {"state":"approved","decidedBy":"the accountant (preparer)"}
```

**Suggested direction:** in `emailInvoice`, when the invoice is held, apply the same rule as `serverApproval`. Refuse when `twoPersonOn(workspace)` and `!mayApprove(true, uid, approval.requestedBy || invoice.uid)`. Also consider refusing to send a `rejected` invoice without an explicit approval.

## PR-045: daily and weekly monitors compute from a capped, unordered subset of entries (Low-Med)

**Where:**
- `src/server/services/bookAlertService.ts:130-147`: `limit(table === 'transactions' ? 20000 : 2000)`, then `cashPosition(...)` and `budgetsOver(...)`.
- `src/server/services/ledgerHealthService.ts:23` (cap 20,000): `data.truncated` (`:69`) is passed to `runDataChecks` only. `reconciliationDrift(...)` (`:75`) and `unusualEntries(...)` (`:95`) use the truncated list as if it were complete.

**What happens:**
- The query has no order, so the subset is arbitrary and changes as entries are added.
- **Cash-low alert:** the cash figure is the sum over the subset. Probe: books holding $20,050.00 (above the $20,025.00 threshold) were told "Cash is low … hold $20,000.00".
- **Budget alerts:** spending can be under-counted or over-counted.
- **Reconciliation drift:** `balancesAsOf` over the subset gives a different book balance on each run. This sends "no longer matches its reconciled statement" alerts without any change, and stores a shifted baseline, which can mask real drift later.

**Who:** workspaces with more than 20,000 transaction rows (or more than 2,000 accounts or budgets).

**Reproduction:** P-06-8 (`probes/p06-monitor-cap.ts`, live `lf_review`, seeds 20,050 entries):
```
seeded: 20050 entries, true cash balance 2005000 cents; alert threshold 2002500 cents (cash is ABOVE it)
checkBookAlerts notified: 1 [
  'Cash is low | The bank and cash accounts hold $20,000.00, below the $20,025.00 you asked to be told about.'
]
```

**Suggested direction:** compute these balances in SQL (sum of line amounts per account up to a date), as the balance service does. Or skip the alert and the drift baseline when the read is truncated.

## PR-046: decimal-comma amounts are misread by ×100 or ÷100 in four money dialogs (Medium)

**Where:**
- `src/modules/integrity/TruthEngine.ts`, `parseAmountToCents`: `s.replace(/[$€£¥]/g, '').replace(/,/g, '')` before `new Decimal(s)`.
- Free-text (`type="text"` / `inputMode="decimal"`) fields that use it:
  - `components/banking/CashMovementDialog.tsx:70,82` (cash in / cash out entry, posted with no confirmation step).
  - `components/finance/CreditActionDialog.tsx:55` (apply or refund a customer or vendor credit).
  - `components/ledger/BankLineActionDialog.tsx:50` (amounts per document when paying from a bank line, and split lines).
  - `components/reporting/LandedCostPostPanel.tsx:51` (manual landed-cost amount).
- The other callers use `type="number"` inputs (TransferModal, ReconciliationWizard, OpeningBalancesSetup, StockAdjust/Revalue, InventoryItemDialog, InvoiceModal discount/deposit/retainage, BudgetManager). The browser hands them a dot-decimal value, so they are not affected.

**What happens:**
- `src/lib/moneyFormat.ts` offers `MONEY_LOCALES` with decimal-comma styles and its own parser accepts "12,50" as 12.50 (`decimalCommaAsPoint`, AF-011).
- TruthEngine treats every comma as a thousands separator: "12,50" → 1250.00, "0,99" → 99.00. A European thousands dot is read as the decimal point: "1.234,56" → 1.23. "1 234,56" throws.
- Cash movement: posts the entry with the wrong amount (the sentence shown after posting is the only feedback).
- Credit: refuses when the misread amount is over the credit's balance; otherwise applies or refunds the wrong amount ("1.234,56" refunds 1.23).
- Bank line pay: a misread smaller allocation is accepted; a larger one is refused by the server's "no more than the line" check. Pre-filled values are safe because `formatDecimal` always writes a dot.

**Who:** anyone typing amounts the way their locale writes them, in particular workspaces using a decimal-comma money style.

**Reproduction:** P-07-1 (`probes/p07-decimal-comma.ts`, no setup):
```
typed "12,50"      TruthEngine (cash movement, credit, bank line, transfer): 125000     moneyFormat (de-DE): 1250
typed "1.234,56"   TruthEngine (cash movement, credit, bank line, transfer): 123        moneyFormat (de-DE): 123456
typed "1 234,56"   TruthEngine (cash movement, credit, bank line, transfer): throws (Integrity Violation: Invalid amount format: 1 234,56) moneyFormat (de-DE): 123456
typed "0,99"       TruthEngine (cash movement, credit, bank line, transfer): 9900       moneyFormat (de-DE): 99
typed "12.50"      TruthEngine (cash movement, credit, bank line, transfer): 1250       moneyFormat (de-DE): 1250
```

**Suggested direction:** make `TruthEngine.parseAmountToCents` use the same text normalisation as `moneyFormat.parseAmountToCents` (or delegate to it), honouring the workspace money locale.

## PR-047: the diagnostics console's analysis always fails, and its insight text is currency-blind (Low)

**Where:** `src/services/strategicEngine.ts:316-317` (`runMonteCarlo` reads `metrics.timeSeries.filter`), `:54` (runway), `:112,127` (vendor prices), `:142` (tax); callers `components/intelligence/DiagnosticConsole.tsx:90-117` and `hooks/useAIActions.ts:25-26`.

**What happens:**
- Both callers build `metrics` with `kpis` only. `analyze` reaches `runMonteCarlo`, which throws `TypeError: Cannot read properties of undefined (reading 'filter')`. The console's catch prints "Error: AI service unavailable. Please check your connection.", which points the user at the network. `analyze` also throws on any transaction with no `description` (`:182`).
- `useAIActions.handleAnalyzeTrends` passes fixed metrics (`revenue: 1000, expenses: 500, prevExpenses: 400, totalCash: 5000`) for every workspace. Its result is not rendered anywhere today.
- Once the crash is fixed, the text would show "$" + `cents / 100` for every currency, and a "tax liability" of a flat 25% of profit for every jurisdiction. The console's revenue and expense figures are all-time totals, and the previous period is invented as 90% of expenses.

**Who:** anyone opening the diagnostics console (shortcut `diagnostics`) and running a free-text query.

**Reproduction:** P-07-2 (`probes/p07-system-intel.ts`, no setup):
```
workspace currency JPY; cash ¥1,000,000; all-time revenue ¥3,000,000; all-time expenses ¥5,000,000
1) metrics exactly as DiagnosticConsole builds them: THROWS TypeError: Cannot read properties of undefined (reading 'filter') -> the console prints "Error: AI service unavailable. Please check your connection."
2) the same metrics plus timeSeries: [] (what the insights would say once the crash is fixed):
   [System Intel] Structural Concentration: Sector 'exp' represents 100.0% of total capital flow. Diversification recommended.
   [System Intel] Liquidity Constraint Detected: Deterministic check: Velocity-weighted Liquidity Proxy is 0.90. Business may face friction meeting short-term obligations.
3) revenue and expenses swapped (profit ¥2,000,000):
   [System Intel] Tax Liability Projection: Projected tax liability for current cycle is approximately $5,000. Allocate to reserve.
```

**Suggested direction:** pass `timeSeries` (or guard it), report the real error, format money with the workspace currency, and drop or label the flat-rate tax line.

## PR-048: the cash-flow forecast's projected balance ignores the cash on hand (Medium)

**Where:** `src/services/strategicEngine.ts:450`: `let currentBalance = inflowValues[last] - outflowValues[last]`; shown as "Proj. Balance" in `components/planning/CashFlowPredictor.tsx:203` (`formatCurrency(p.balance * 100)`).

**What happens:**
- The running balance starts from the last month's net income minus expense (`calculateTransactionImpact`, an income-statement figure), then adds each forecast month's net.
- The cash the business holds is never used. The component computes it at line 57 (`currentCash`) but does not pass it in.
- Projection months start from today + 1 month, whatever the last month with data.

**Who:** everyone who opens the Cash Flow Predictor's Liquidity Projections.

**Reproduction:** P-07-3 (`probes/p07-forecast-balance.ts`, no setup): $100,000.00 opening bank balance, then six months of $10,000.00 sales and $8,000.00 expenses through the bank:
```
bank balance today: $112,000.00 (100,000 opening + 6 x 2,000 net)
Dec 2026  inflow $  10000.00  outflow $   8000.00  Proj. Balance $4000.00
Jan 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $6000.00
Feb 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $8000.00
Mar 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $10000.00
Apr 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $12000.00
May 2027  inflow $  10000.00  outflow $   8000.00  Proj. Balance $14000.00
```

**Suggested direction:** start from the cash balance (`currentCash`) and add the forecast net per month; label the inflow and outflow as income and expense if they stay accrual-based.

**Extension (batch 08):** the "13-week tax-safe runway" on the same screen (`CashFlowPredictor.tsx:66-78` → `src/lib/ownerAdvisor.ts:202-300`) has its own currency problem:
- It adds `calculateAmountDue(inv)` (line 150) and `calculateAmountDue(b)` (line 248), which are in each document's own currency, to the home-currency starting cash. A EUR 10,000 receivable counts as $10,000.
- The income-tax reserve is a fixed 20% (`estimatedIncomeTaxReserveBps: 2000`, `CashFlowPredictor.tsx:75`) on every positive week, not taken from the workspace.
- The other 13-week forecast (`src/lib/cashForecast13Week.ts:86,133`) leaves other-currency documents out and lists them.

## PR-049: the "1099-NEC Contractor Totals" tool uses a $600 threshold and the bill date (Medium)

**Where:** `src/lib/algorithms/compliance-1099.ts`.
- Inputs: `year` defaults to 2026 (19-26), and `threshold` defaults to 600 (28-35, used at 43).
- Year test: `bill.paidAt || paymentDate || paidDate || bill.date` (67-74).
- Vendor match: payee or description substring (79-100).
- Registered as `1099_totals` in `lib/algorithms/index.ts:137`. Shown in the Intelligence Center (`components/intelligence/IntelligenceCenter.tsx:575`, `intelligenceChannels.ts:54`) and the Tool Sandbox.

**What happens:**
- The threshold is $600 for every year. The product's own table (`lib/tax/us1099Thresholds.ts`, `us1099Preview.ts` `threshold1099Cents`) puts the NEC/MISC threshold at $2,000 for payments made in 2026, and `dataQualityChecks.ts:197,286` already use that table. The tool's insight ("Found N vendors exceeding the $600.00 threshold for tax year 2026") therefore over-reports for 2026.
- The tool calls itself cash basis, but the server never writes `paidAt`, `paymentDate` or `paidDate` on a bill. `server/services/paymentService.ts:340-353,684-693` sets the paid amount and status only, so the year is the bill's date. A December bill paid in January lands in the wrong tax year.
- Vendors are matched by payee or description substring, so "Ann" also collects "Joanne Ltd".

**Who:** US workspaces that use the Intelligence Center at year end to decide who gets a 1099-NEC.

**Reproduction:** P-08-1 (`probes/p08-1099-algo.ts`, no setup):
```
default inputs: {"year":"2026","threshold":600} | product threshold for 2026 1099-NEC box 1a: 200000 cents
payments: Ann $1,500.00 paid 2026-03 on a 2026-03 bill; Bob $2,500.00 paid 2026-01-10 on a 2025-12-20 bill
year 2026: Found 1 vendors exceeding the $600.00 threshold for tax year 2026. rows=["Ann Design $1,500.00"]
year 2025: Found 1 vendors exceeding the $600.00 threshold for tax year 2025. rows=["Bob Plumbing $2,500.00"]
```

**Suggested direction:** take the threshold from `threshold1099Cents(year)`, assign payments by the payment entry's date (the payment transactions carry it), and match vendors by `vendorId`/`contactId`.

## PR-050: the Dashboard tax set-aside ignores its own rate slider and counts reversals as profit (Medium)

**Where:** `src/components/finance/TaxReserveWidget.tsx` (mounted at `Dashboard.tsx:272`, "Live tax and spending planning").
- `taxRate` state, default 30 (line 26), shown as a badge at 209 and as a slider at 302-306.
- The figure is `calculateSafeToSpend(transactions.filter(isPostable), accounts)` (line 70), then `estimatedTax = taxReserveResult.estimatedTaxCents` (102), shown at 211 and 293.
- The algorithm is `src/lib/algorithms/tax-set-aside.ts:6-84`.

**What happens:**
- `taxRate` is never passed in. The figure always uses the default `entityType = 'c_corp'`, a flat 21% (line 53), while the badge says 30% or whatever the slider is set to.
- Profit is Σ|revenue lines| − Σ|expense lines| (lines 33, 35) over every transaction the widget holds, not the year to date. Credit notes, voids and other reversal entries (`isReversal`/`reversesTxId`, posted by deliveries, COGS, bad-debt recovery and FX revaluation) add to revenue instead of cancelling it.
- The same function's `rawCash` (12-23) sums every entry's `totalAmountCents`, not the cash accounts. The widget uses its own `liquidCash`, but the Intelligence version (`TAX_SET_ASIDE_ALGO`, `ease_3`) shows `rawCash` as "Raw Liquidity", with "$" hard-coded (line 112).
- Committed bills (74-86) count the full `amountCents` of every bill that is not paid or void, so drafts, part-paid bills (the paid part is not taken off) and foreign-currency bills (summed as home minor units) all count. `formatCurrency` is called with no currency throughout.

**Who:** every workspace; the widget is on the Dashboard.

**Reproduction:** P-08-2 (`probes/p08-tax-set-aside.ts`, no setup):
```
books: invoice $10,000.00 voided (net sales $0.00), rent $2,000.00 -> real profit -$2,000.00, no tax
calculateSafeToSpend: revenue 2000000 expenses 200000 netProfit 1800000 estimatedTax 378000 (rate 21%)
widget shows: "Est. Tax Set-Aside 30%" (slider default) above $3780.00 - the slider value is never passed to calculateSafeToSpend
```

**Suggested direction:** pass the slider rate (or the workspace tax profile) into the calculation, use signed P&L for the current fiscal year to date (as the Reports module does), and subtract `amountPaidCents` from committed bills while leaving out drafts.

## PR-051: corporate-card import scales yen and dinar claim lines by 100 (Medium)

**Where:** `src/lib/corporateCardImport.ts:238` (`amountText: (signedCents / 100).toFixed(2)`); used at `src/components/purchases/ExpenseClaims.tsx:257` (`amount: c.amountText`) and read back at line 44 (`readAmountCents(l.amount, { currency })`).

**What happens:** The CSV is parsed in the claim currency's minor units (`parseSignedAmountCents(raw, expectedCurrency)`, lines 198-211). That figure is turned into text with a fixed 2 decimals, and the text is parsed again in the claim currency. For a 0-decimal currency the amount is divided by 100. For a 3-decimal currency it is multiplied by 10. The line shows the wrong figure ("50.00" for a ¥5,000 hotel), and if nobody notices, the claim is filed and reimbursed at that amount.

**Who:** expense claims in JPY, KRW, HUF-style 0-decimal or KWD/BHD/OMR 3-decimal currencies that are filled from a card statement.

**Reproduction:** P-08-3 (`probes/p08-card-import.ts`, no setup):
```
USD: statement says 120.50 -> charge.amountCents 12050 -> line text "120.50" -> claim line amountCents 12050  (same)
JPY: statement says 5000 -> charge.amountCents 5000 -> line text "50.00" -> claim line amountCents 50  (÷100)
KWD: statement says 1.250 -> charge.amountCents 1250 -> line text "12.50" -> claim line amountCents 12500  (x10)
```

**Suggested direction:** format `amountText` with the currency's minor units (the same helper `readAmountCents` uses), or carry `amountCents` into the draft line directly.

## PR-052: OFX export writes home-currency hundredths under the account's currency (Medium)

**Where:** `src/lib/ofx-exporter.ts`: `CURDEF` from `account.currency` (15, 58); `TRNAMT` = `lineAmount(line, tx) / 100` with `toFixed(2)` (70-73, 84); `LEDGERBAL` = `account.balanceCents / 100` with `DTASOF` = period end (95-96). Used by `components/platform/settings/WorkspaceExportDialog.tsx` and `DeveloperSettings.tsx`.

**What happens:**
- `lineAmount` returns the home-currency amount (`baseAmountCents`, `txFilters.ts:91-95`). A foreign-currency bank account is exported in home-currency figures under its own `CURDEF`.
- Every amount is divided by 100. A JPY account's ¥10,000 deposit is written `100.00`; a KWD account's amounts are 10 times too large.
- `LEDGERBAL` is today's balance, but it is dated at the end of the chosen period, so an export for an earlier period claims a closing balance it never had.

**Who:** users who export OFX to load into other accounting or personal-finance software, for non-USD-style or foreign-currency accounts, or for a past period.

**Reproduction:** P-08-4 (`probes/p08-ofx.ts`, no setup):
```
JPY account, ¥10,000 deposit          -> CURDEF=JPY TRNAMT=100.00 BALAMT=100.00 DTASOF=20261031235959
EUR account in USD books, €100.00 in  -> CURDEF=EUR TRNAMT=110.00 BALAMT=100.00 DTASOF=20261031235959
```

**Suggested direction:** write the line's own-currency `amountCents` for foreign accounts, format with the currency's minor units, and compute `BALAMT` as of `DTASOF`.

## PR-053: CSV exports and the migration acceptance check assume two decimals (Low-Med)

**Where:**
- `src/lib/cashForecast13Week.ts:254-255` (13-week forecast CSV).
- `src/lib/consignmentStock.ts:108` (consignment CSV, `cents / 100` as a number).
- `src/lib/duplicateBills.ts:173` (duplicate-bill CSV).
- `src/lib/importAcceptance.ts:47-58` (`amountCents` reads `whole * 100 + 2 decimals`; `money()`).

**What happens:** In a JPY (0-decimal) workspace every exported figure is 1/100 of the real one. A KWD (3-decimal) workspace exports figures 10 times too large. The migration acceptance check (`readSourceTrialBalance`/`compareImport`) turns "1,234,000" into 123,400,000 minor units, so JPY books that match the source exactly report "balance differs" and are not accepted. A 3-decimal amount ("1.250") is unreadable (`null`).

**Who:** 0- and 3-decimal home-currency workspaces using these exports or the migration acceptance screen.

**Reproduction:** P-08-5 (`probes/p08-two-decimal-exports.ts`, no setup):
```
13-week forecast CSV, JPY books (in ¥500,000, out ¥200,000, closing ¥1,300,000): ["1","2026-11-23","2026-11-29","5000.00","2000.00","3000.00","13000.00"]
consignment CSV, JPY item at ¥1,200 x 3: ["Tea","T1","Out (ours, elsewhere)",3,"box",12,36]
import acceptance amountCents("1,234,000") = 123400000 (JPY books hold 1234000)  amountCents("1.250") = null (KWD)
JPY books that match the source exactly -> accepted: false | first difference: {"accountId":"bank","label":"Bank","sourceCents":123400000,"ledgerCents":1234000,"differenceCents":-122166000,"why":"balance differs"}
```

**Also (same writer):** `csvMoney` with no currency (always two decimals) also writes these book-currency exports:
- `lib/workspaceExports.ts:131,153-154` (ledger lines, trial balance) and `:181` (QIF export `T` amount).
- `lib/auditEvidencePack.ts:215,225,235`.
- `components/ledger/TrialBalanceView.tsx:309-310`, `TransactionGrid.tsx:353`, `TransactionGridToolbar.tsx`, `QueryView.tsx`, `PivotSheetView.tsx`, `ClosingBalanceCheck.tsx`, `ChartOfAccountsView.tsx`.
- `hooks/transactionActions/workspaceActions.ts:96-97`.
- `components/inventory/Inventory.tsx:496-497`.
- Report CSVs that write `(cents / 100).toFixed(2)` directly: `components/reporting/CustomerQuotesReportView.tsx:202`, `DeliveryNotesReportView.tsx:234-235`, `ExpensePolicyReportView.tsx:96`, `LandedCostPreviewReportView.tsx:199-203`; and the QBO migration preview's "Debit ($)" / "Credit ($)" columns (`components/migration/QBOMigrationWizardView.tsx:144-145`).
**Extension (batch 10):** the Excel exports of three statements divide by 100 whatever the currency, under a header that says `Currency: JPY` (`lib/excelExport.ts:42`): `components/ledger/TrialBalanceView.tsx:327-336`, `BalanceSheetView.tsx:32-34,306-343`, `CashFlowView.tsx:209-226`. The P&L Excel export does it right (`lib/plExport.ts:35`, `minorToMajor`). Also the cycle count CSV, `components/reporting/CycleCountReportView.tsx:183`. Code-read, same pattern as the probed CSVs.

The money paths (bank file, lender package) are PR-056 and PR-057.

**Suggested direction:** use the home currency's minor units in these places, as `formatCurrency` and `readAmountCents` already do.

## PR-054: Intelligence algorithms count credit notes and reversals as more revenue and cost (Medium)

**Where:** each algorithm adds `Math.abs(lineAmount(...))` per line, whatever its direction:
- `src/lib/algorithms/dupont-analysis.ts:34-39`
- `cash-conversion-cycle.ts:39,43`
- `profitability-heatmap.ts:33`
- `capital-budgeting.ts:56-59`
- `customer-churn.ts:36`
- `saas-unit-economics.ts:37`
- `tax-set-aside.ts:33,35` (PR-050)

**What happens:** A credit note debits Sales, and a reversal entry flips the original lines. Both should lower revenue (or COGS), but each adds its absolute value. Profit margins, asset turnover, ROE, DSO/DIO and margin heatmaps are therefore overstated or distorted in proportion to the credit notes, returns and reversals in the period. `number-explainer.ts:27-34` shows the sign-aware pattern these should follow.

**Who:** every workspace that opens these Intelligence Center tools and has issued a credit note, recorded a return or reversed an entry.

**Reproduction:** P-08-6 (`probes/p08-abs-revenue-algos.ts`, no setup). Sale $10,000, credit note $4,000, COGS $2,000 less $1,000 returned (reversal entry), rent $3,000, equity $20,000:
```
books: revenue $6,000.00 (10,000 - 4,000 credit note), COGS $1,000.00 (2,000 - 1,000 returned), rent $3,000.00 -> net income $2,000.00, margin 33.3%, gross margin 83.3%
DuPont ROE Decomposition: Return on Equity (ROE)=40.00% | Net Profit Margin=57.14% | Asset Turnover=0.64x | Equity Multiplier (Leverage)=1.10x
Cash Conversion Cycle (CCC): Cash Conversion Cycle=400 Days | DIO (Inventory)=243 Days | DSO (Receivables)=156 Days | DPO (Payables)=0 Days
Customer Churn & Attrition Analysis: Overall Churn Rate=0.0% | Total Customers=2 | Active=2 | At Risk=0 | Churned=0
Profitability Margin Heatmap: Overall Profit Margin=57.1% | High-Margin Projects=1 | At-Risk Projects=0
SaaS Unit Economics (LTV/CAC): Status=Insufficient SaaS Data
```
The real figures are: net margin 33.3%, asset turnover 6,000/22,000 = 0.27x, ROE 2,000/20,000 = 10%, DSO 6,000/6,000 × 365 = 365 days.

**Suggested direction:** use signed revenue (−Σ credit-positive amounts) and signed costs, as the reporting module does; share one helper across the algorithms.

## PR-055: the bills list shows "Overdue" on the due date and for drafts (Low)

**Where:** `src/components/purchases/billColumns.tsx:111`: `b.dueDate && new Date(b.dueDate) < new Date() && b.status !== 'paid' && b.status !== 'void'`.

**What happens:** `new Date('2026-11-22')` is midnight UTC, which is 19:00 on 21 Nov in New York. West of UTC, a bill is badged "Overdue" on its due date and from the evening before. The test also ignores drafts, and settled bills whose status is not `paid` (fully credited). The bill page uses `daysOverdue(bill, getLocalDateISO())` and excludes drafts and settled bills (`BillRecordPage.tsx:109`), so the list and the page disagree.

**Reproduction:** P-08-7 (`TZ=America/New_York npx tsx audit/production-review/probes/p08-bill-overdue.ts`). The bill page also excludes the draft through `!isDraft`:
```
TZ=America/New_York now=Sun Nov 22 2026 10:00:00 bill "due today" (open, due 2026-11-22): list badge Overdue=true | bill page daysOverdue=0
TZ=America/New_York now=Sun Nov 22 2026 10:00:00 bill "draft, due yesterday" (draft, due 2026-11-21): list badge Overdue=true | bill page daysOverdue=1
```

**Suggested direction:** reuse the bill page's rule (`daysOverdue` with `getLocalDateISO()`, excluding drafts and settled bills).

## PR-056: the lender-ready package certifies two-decimal and mixed-currency figures (Medium)

**Where:** `src/lib/lenderReadyPackage.ts` (built in `components/platform/settings/AuditEvidencePackPanel.tsx:161`).
- Every amount uses `csvMoney` (line 10; about 30 calls), which always writes two decimals. `csvExport.ts:46` `csvMoneyForBook` exists for exactly this case.
- Open AR/AP (358-398): `reconstructDocumentOpenCentsAsOf` returns the document's `amountCents` minus payments (127), which is in the document's currency. The loop adds it to `openReceivablesCents`/`openPayablesCents` whatever `inv.currency` is.
- The `00-INTEGRITY-CERTIFICATE.txt` "KEY FINANCIAL FIGURES" (477-484) and the summary print those totals with the reporting currency.

**What happens:** A JPY or KWD workspace hands a lender figures 100 times too small or 10 times too large. A USD workspace with foreign-currency invoices or bills certifies an open AR/AP total that mixes euros and dollars at face value, which disagrees with the trial balance in the same package.

**Who:** owners who send the package to a bank or lender.

**Reproduction:** P-08-8 (`probes/p08-lender-package.ts`, no setup):
```
JPY books, ¥1,000,000 sale   -> Period Revenue:                                10000.00 JPY | Open Accounts Receivable:                      10000.00 JPY
USD books, $1,000 + EUR 10,000 open (ledger AR $12,000.00) -> Open Accounts Receivable:                      11000.00 USD | summary.openReceivablesCents 1100000
```

**Suggested direction:** use `csvMoneyForBook(currency)` for book-currency figures and `csvMoneyIn(doc.currency)` for document rows. Convert open document amounts to the home currency (as the AR aging report does) before adding them up.

## PR-057: the payment-run bank file scales yen and dinar payments by 100 (High)

**Where:** `src/lib/paymentRun.ts:77-89` (`bankFileRows`: `csvMoney(p.amountCents), options.currency`). Called from `components/purchases/PaymentRunDialog.tsx:67-69` ("Download bank file" at 218 and "Pay and download bank file" at 229). The currency is the workspace's (37). `paymentPlan(..., 'bill', currency)` keeps only bills in that currency (51), so `amountCents` is in its minor units.

**What happens:** `csvMoney` always places the decimal point two digits from the right. The file is meant for upload to online banking (the code comment at line 76 says so):
- 3-decimal currencies (KWD, BHD, OMR, JOD, TND): the bank is asked for 10 times the bill.
- 0-decimal currencies (JPY, KRW and others): the bank is asked for 1/100 of it, or rejects the file.
"Pay and download" records the payments in the books at the correct amount at the same moment, so the books and the bank disagree and the overpayment shows only at reconciliation.

**Who:** workspaces whose home currency does not use two decimals and that pay vendors with the bank file.

**Reproduction:** P-08-9 (`probes/p08-payment-run-file.ts`, no setup):
```
USD workspace, bill due $1,250.00 (stored 125000) -> bank file Amount="1250.00" Currency="USD"
JPY workspace, bill due ¥500,000 (stored 500000) -> bank file Amount="5000.00" Currency="JPY"
KWD workspace, bill due KWD 1.250 (stored 1250) -> bank file Amount="12.50" Currency="KWD"
```

**Suggested direction:** write the amount with `csvMoneyForCurrency(options.currency)`, and add a test with a 0-decimal and a 3-decimal currency.

## PR-058: the Consolidation screen counts drafts and forecasts and "eliminates" cash transfers from profit (Medium)

**Where:** `src/lib/intercompanyElimination.ts` `generateConsolidatedSummary` (43-108), used by `components/finance/Consolidation.tsx:19-27` (registry `consolidation`, also inside the Intelligence Center).

**What happens:**
- **Every entry the store holds is counted.** There is no `isPostable` filter (56-91), so drafts, voided entries and forecasts all count.
- **Amounts are unsigned.** Revenue and expense take |`line.amountCents`| (77-85), so credit notes and reversals add (as in PR-054). The figure is `amountCents`, not the home amount, so foreign-currency lines are added at face value.
- **The elimination is a guess.** For any entry flagged `isIntercompany`, or whose lines carry more than one `world`, half of |every line| is added to `eliminatedTransferCents` (87-90), bank and receivable lines included. That total is subtracted from both consolidated revenue and consolidated expense, each floored at 0 (101-103).
- **The figures don't agree.** Consolidated net income is raw revenue − raw expense with no elimination, so it disagrees with the revenue and expense shown beside it.
- The self-proving Due From/Due To panel on the same screen (`buildSelfProvingEliminations`) is a separate calculation and is not affected.

**Who:** multi-entity workspaces that use the Consolidation screen.

**Reproduction:** P-08-10 (`probes/p08-consolidation.ts`, no setup):
```
books (posted only): US sales $50,000.00, UK rent $10,000.00, a $20,000.00 cash transfer US->UK (no P&L) -> consolidated revenue $50,000.00, expense $10,000.00, eliminations $0.00
screen: per entity US rev $120000.00 exp $0.00; UK rev $0.00 exp $10000.00
screen: Intercompany Eliminations $20000.00 | consolidated revenue $100000.00 expense $0.00 net $110000.00
```

**Suggested direction:** filter with `isPostable`, use signed home-currency amounts by account role, and eliminate only matched intercompany revenue/expense (and Due From/Due To) pairs, as the self-proving panel already matches them.

## PR-059: Intelligence metrics hard-code "$" and two decimals (Low)

**Where:** 42 places in 18 of the 58 files in `src/lib/algorithms/` write money as `` `$${(cents / 100)...}` ``, for example:
- `cash-runway.ts:121-122` ("$" cash and burn).
- `duplicate-detection.ts:125,135,150` ("Capital at Risk").
- `currency-exposure.ts:69` ("Total FX Exposure", in a tool about currencies).
- `monte-carlo.ts:134-135`, `expense-velocity.ts:158-159`, `find-my-error.ts:108`, `fenwick.ts:121`, `interest-rate-sensitivity.ts:59-60`.
- `niche-tools.ts:51-53,121-122,188-190,262-264,338`.
- `tax-set-aside.ts:112` (PR-050).

`AlgorithmContext.reportingCurrency` (`types.ts:55`) carries the workspace currency, but only 11 algorithms read it.

**What happens:** In non-USD workspaces every one of these metrics shows a dollar sign. In 0- or 3-decimal currencies the figure is also scaled wrongly (¥5,000,000 shows as "$50,000").

**Reproduction:**
```
$ cd src/lib/algorithms && grep -l '`\$\${' *.ts | wc -l; grep -c '`\$\${' *.ts | awk -F: '{s+=$2} END{print s}'; grep -l reportingCurrency *.ts | wc -l
18
42
12   (11 algorithms + types.ts)
```

**Suggested direction:** format with `formatCurrency(minor, ctx.reportingCurrency)` in all algorithms.

## PR-060: the Xero documents import inflates yen amounts 100 times (Medium)

**Where:** `src/lib/xeroDocumentsImport.ts:128-143` (`xeroMoneyCents`: `BigInt(whole) * 100n + 2-digit fraction`). Used by `readXeroDocumentsCsv` with `currency` = the workspace currency (`components/platform/settings/XeroDocumentsImport.tsx:62,164`). The currency is used only to skip documents in another currency (lines 271-273).

**What happens:**
- In a 0-decimal workspace (JPY, KRW and others), every unit amount, tax and total is stored 100 times too large. The screen previews it with `formatCurrency(cents, currency)` as ¥5,500,000.
- A 3-decimal file (KWD) is refused outright ("at most two decimals"), so those workspaces cannot use the import at all.
- `components/ledger/StatementImporter.tsx:149-150` shows the guard this screen lacks.
- Imports are drafts (`status: 'draft'`, `posted: false`), so someone has to post them before the ledger changes.

**Also:** `src/lib/payrollProviderImport.ts:104-117` (`payrollCents`) has the same fixed ×100 and is posted server-side by `server/services/payrollImportService.ts`. The supported providers are US payroll services (USD), so it matters only for a non-two-decimal workspace that imports a US provider file.

**Reproduction:** P-08-11 (`probes/p08-xero-jpy.ts`, no setup):
```
Xero export (JPY org): INV-100 net ¥50,000, tax ¥5,000, total ¥55,000
draft invoice: netCents 5000000 taxCents 500000 totalCents 5500000 (JPY minor unit = 1 yen -> shown as ¥5,500,000)
KWD org, total KWD 1.375 -> refused: Xero CSV row 2: "1.250" is not an amount with at most two decimals.
```

**Suggested direction:** parse with the workspace currency's minor units (`readAmountCents(text, { currency })`), or refuse non-two-decimal workspaces as the statement importer does.

## PR-061: quick entry posts yen 100 times too large and dinars 10 times too small (Medium)

**Where:** `src/components/ledger/MagicEntry.tsx` (opened from `layout/CommandPortal.tsx:91`).
- The fallback parse is `parseNaturalLanguageEntry(text)` with no currency (lines 89 and 99). `CommandPalette.tsx:70` passes `workspace.currency`.
- The AI parse, `aiService.parseMagicEntry(text, ...)` (line 78), is also given no currency.
- The amount box shows `(parsed.amount / 100).toFixed(2)` and stores `Math.round(parseFloat(value) * 100)` (226-227).
- The entry is posted through `handleQuickAdd` with `currency: booksCurrency` (161-177).

**What happens:** `parseNaturalLanguageEntry` defaults to two decimals. In 0-decimal books, "5000" becomes 500,000 minor units (¥500,000). In 3-decimal books, "1.250" becomes 125 fils (KWD 0.125). The edit box has the same scale problem: for a correct ¥5,000 it shows "50.00", and typing 5000 saves ¥500,000. The confirmation shows the wrong amount in the books' currency (`formatCurrency` defaults to the workspace currency), so posting it takes someone not noticing.

**Who:** 0- and 3-decimal workspaces using quick entry.

**Reproduction:** P-10-1 (`probes/p10-magic-entry.ts`, no setup):
```
JPY books, typed "Paid 5000 for lunch with client" (¥5,000):
  CommandPalette parse: 5000 minor units = ¥5,000
  MagicEntry parse:     500000 minor units = ¥500,000 -> posted with currency JPY
  edit box for a correct ¥5,000 (5000 minor): shows "50.00"; typing 5000 over it saves 500000 minor (¥500,000); leaving it saves 5000
KWD books, typed "Paid 1.250 for taxi" (KWD 1.250 = 1250 fils): MagicEntry parse 125 fils (KWD 0.125)
```

**Suggested direction:** pass the books' currency to both parses, and edit the amount with `formatDecimal(minor, currency)` / `readAmountCents(text, { currency })` and `amountStep(currency)`.

---

## PR-062: the invoice and bill lists show foreign amounts in the home currency (Low-Med)

**Where:** `src/components/sales/salesColumns.tsx:141` and `src/components/purchases/billColumns.tsx:140`, the Amount column of the invoice list (`Sales.tsx:58`) and of the bill list (`Purchases.tsx:36`). Both do `formatCurrency(row.original.amountCents || 0)` with no currency. Smaller copy: `components/finance/TaxReserveWidget.tsx:345` (upcoming bills list).

**What happens:** an invoice's or bill's `amountCents` is held in the document's own currency (`model/documents.ts`; `ReceivePaymentModal.tsx:104-108` reads it with `inv.currency`). `formatCurrency` without a currency uses the workspace's, so a foreign document shows the home symbol and the home scale. The same file already passes `inv.currency` for the same amount in the deposit button (:240) and the void confirmation (:339). The list's summary cards above are correct (they convert with `owedInBase`, `Sales.tsx:311-317`). The rows show no currency anywhere else.

**Who:** any workspace that issues or receives documents in another currency. For 0- and 3-decimal currencies the figure is also 100 or 10 times off.

**Reproduction:** P-10-2 (`probes/p10-document-list-currency.tsx`, no setup) renders the real column cells:
```
Workspace currency USD.
  invoice ¥1,000,000 (about $6,500): list Amount column shows "$10,000.00"; correct "¥1,000,000"
  bill    ¥1,000,000 (about $6,500): list Amount column shows "$10,000.00"
  invoice €1,000.00: list Amount column shows "$1,000.00"; correct "€1,000.00"
  bill    €1,000.00: list Amount column shows "$1,000.00"
  invoice KWD 1,250.000 (about $4,070): list Amount column shows "$12,500.00"; correct "KWD 1,250.000"
  bill    KWD 1,250.000 (about $4,070): list Amount column shows "$12,500.00"
```

**Suggested direction:** `formatCurrency(amountCents, row.currency || homeCurrency)` in both columns (and the widget list).

## PR-063: the dashboard's safe-to-spend subtracts bills at face value and invented reserves (Low-Med)

**Where:** `src/components/finance/TaxReserveWidget.tsx` (Dashboard, "Live tax and spending", autopilot mode). This is the widget PR-050 is about; PR-050 covers its tax slider, this covers the other deductions.
- Upcoming bills (74-86): every bill not `paid`/`void` with a due date up to the chosen payday, summed as `b.amountCents`. Partial payments (`amountPaidCents`), the bill's currency and drafts are not considered.
- Irregular reserves (33-39, 89-98): four hard-coded templates in dollars; insurance ($1,200/yr) and software ($480/yr) are active by default. Each becomes `annualCost * 100 / periodDays * 30` minor units.
- Safety buffer (27, 101): a slider "in dollars", `safetyBuffer * 100` minor units.
- The daily message divides by 100 and prints "$" (122, 138).

**What happens:** the "All checks passed! You can safely deploy up to ..." / "Your safety margin is thin" verdict is computed from cash minus these. A bill that is mostly paid is deducted in full; a foreign bill is deducted at its foreign number; reserves nobody entered are deducted; in yen books the dollar defaults become ¥120,000/yr, ¥48,000/yr and a ¥20,000 buffer.

**Who:** users of the autopilot mode. It is advice, nothing is posted.

**Reproduction:** P-10-3 (`probes/p10-safe-to-spend.tsx`, no setup) renders the component's own source with only the initial mode switched to autopilot:
```
USD books, $10,000 cash; one $9,000 bill due in 5 days, $8,500 already paid ($500 left):
  Your safety margin is thin. You can safely spend up to $74/day until your next income event on 2026-12-09 to remain fully balanced.
  Lock $9,000.00 matching 1 impending bills
  General Business Liability Insurance $1,200.00/yr ($98.63/mo)
  Enterprise Software & API Subscriptions $480.00/yr ($39.45/mo)
JPY books, ¥1,000,000 cash; one ¥100,000 bill due in 5 days, unpaid:
  All checks passed! You can safely deploy up to ¥866,192 today without impacting tax reserves, upcoming bills, or your safety buffer.
  Lock ¥100,000 matching 1 impending bills
  General Business Liability Insurance ¥120,000/yr (¥9,863/mo)
  Enterprise Software & API Subscriptions ¥48,000/yr (¥3,945/mo)
USD books, $10,000 cash; one EUR bill of €1,000.00 (amountCents 100000, document currency) due in 5 days:
  All checks passed! You can safely deploy up to $8,661.92 today without impacting tax reserves, upcoming bills, or your safety buffer.
  Lock $1,000.00 matching 1 impending bills
  General Business Liability Insurance $1,200.00/yr ($98.63/mo)
  Enterprise Software & API Subscriptions $480.00/yr ($39.45/mo)
```
In the first case the correct deduction is the $500 left, which gives about $9,161 to spend, not $74/day.

**Suggested direction:** deduct `calculateAmountDue` converted with the bill's rate, skip drafts, start the reserve templates switched off and in the books' currency, and read the buffer with the currency's digits.

## PR-064: three planning and report input boxes read typed amounts as hundredths (Low-Med)

**Where:**
- `src/components/reporting/CashForecast13WeekView.tsx:21-27` `centsFromText` (opening cash), used at :48 and passed to `cashForecast13Week` with `homeCurrency`.
- `src/components/reporting/LandedCostPreviewReportView.tsx:43-48` `toCents` (freight, duty and handling), used at :134 and shown in the receipt's currency (:269, :322-343).
- `src/components/planning/CashFlowPredictor.tsx:83` `Math.round(hireSalaryDollars * 100)` (hiring what-if), shown with `formatCurrency` in the workspace currency (:311).

**What happens:** the typed number is multiplied by 100 whatever the currency, so in 0-decimal books it is 100 times too large and in 3-decimal books 10 times too small. The landed-cost post panel on the same screen (`LandedCostPostPanel.tsx:51`) parses with the currency, so the preview and the amount actually posted disagree.

**Who:** 0- and 3-decimal workspaces. All three are read-only; nothing wrong is posted.

**Reproduction:** P-10-4 (`probes/p10-report-input-hundredths.ts`, no setup; the two parsers are taken from the component source at run time):
```
13-week cash forecast, JPY books, opening cash typed "1000000" (¥1,000,000):
  opening used 100000000 minor -> week 13 closing shows ¥100,000,000
13-week cash forecast, KWD books, opening cash typed "1000.000" (KWD 1,000.000):
  opening used 100000 minor -> week 13 closing shows KWD 100.000
Landed cost preview, JPY receipt of 100 units at ¥2,000 (goods ¥200,000), freight typed "50000" (¥50,000):
  extra used 5000000 minor -> freight ¥5,000,000, landed total ¥5,200,000, landed unit cost ¥52,000 (correct ¥2,500)
  the post panel beside it (LandedCostPostPanel.tsx:51) parses the same "50000" as 50000 minor
Hiring what-if (CashFlowPredictor.tsx:83 uses Math.round(hireSalaryDollars * 100): true), JPY books, salary typed 6000000 (¥6,000,000):
  annualBaseSalaryCents = 600000000 -> ¥600,000,000 a year
```

**Suggested direction:** `readAmountCents(text, { currency })` in all three.

## PR-065: the register's amount filters are on the wrong scale outside two-decimal currencies (Low-Med)

**Where:**
- `src/components/ledger/TransactionGridBody.tsx:345,359`: the filter panel's Min Value / Max Value boxes store `Number.parseFloat(e.target.value)`.
- `src/components/intelligence/AICommandCenter.tsx:65-66` and `src/hooks/useAIActions.ts:100-101`: the AI query sets `minAmount = minAmountCents / 100`, where `IntentResolver.resolve` (`lib/intentResolver.ts:82-83`) parses without a currency.
- Compared at `lib/TransactionQueryEngine.ts:399-400` with `_normalized.absAmount`, which is base minor units / 100 (`kernel/ledger/LedgerEngine.ts:134`). `useLedgerComputation.ts:211` passes `filterCriteria` through unchanged.

**What happens:** the search box was fixed for this (MU-01, `TransactionQueryEngine.ts:80-82` reads a typed amount in the books' minor units), but the structured filters were not. In yen books a typed bound is 100 times too large; in dinar books 10 times too small. Entries are hidden or let through, so a review that relies on the filter misses them.

**Who:** 0- and 3-decimal workspaces filtering the register by amount.

**Reproduction:** P-10-5 (`probes/p10-register-amount-filter.ts`, no setup) runs the real query engine:
```
JPY books, entries: lunch ¥5,000, laptop ¥250,000, van ¥900,000
  grid Min Value typed 5000 (onChange: Number.parseFloat) -> ["van ¥900,000"]
  grid Max Value typed 300000 -> ["lunch ¥5,000","laptop ¥250,000","van ¥900,000"]
  typed search "> 5000" (MU-01 path, for comparison) -> ["laptop ¥250,000","van ¥900,000"]
KWD books, entries: taxi KWD 1.250, rent KWD 450.000
  grid Min Value typed 100 (KWD 100) -> ["rent KWD 450.000"] (rent is KWD 450 and passes; a Min of KWD 1,000 also passes rent:  ["rent KWD 450.000"] )
JPY books, AI query "show expenses over 5000": minAmountCents 500000 -> filter.minAmount 5000 (AICommandCenter.tsx:65) -> ["van ¥900,000"]
```

**Suggested direction:** convert the boxes and the AI bounds the way `typedAmount` does (`parseAmountToCents(text, currency) / 100`), and pass the currency to `IntentResolver.resolve`.

---

## Checked and found correct (not findings)

These records show the area was looked at.

- **RLS end state** (fresh database, all 75 migrations, `ALL RLS TESTS PASSED`):
  - Every table in `public`, `sandbox` and `assistant` has RLS on. The `sandbox_read.*` entries without RLS are `security_invoker` views over RLS tables, which is the intended design.
  - `anon` has no table privileges.
  - The `sandbox`, `sandbox_read` and `assistant` schemas are not usable by `anon` or `authenticated`.
- **Scan leads M1, M2 and M3 are false positives:**
  - M1: the names are schema-qualified.
  - M2: `using (true)` is on `lf_rules` for `lf_sandbox` only, which is the collection catalog.
  - M3: `set search_path` is on the next line. In the catalog, every `SECURITY DEFINER` function has a fixed `search_path` (P-01-1).
- **Trigger functions:** some show `EXECUTE` for `anon` (`lf_rma_guard`, `lf_warranty_guard`, `lf_inventory_cost_guard`). Postgres refuses to call a trigger function directly, so there is no exposure.
- **`lf_enforce_balanced_ledger`:** `floor(x*rate+0.5)` matches JS `Math.round` for negative halves (−2.5 → −2). The residual is assigned to the largest line, the same as `settleHomeCurrency`.
- **Payroll RLS:** `employees` and `payRuns` are limited to writers, plus a linked employee for their own row. The live assistant refuses `employees`, and payroll commands are filtered out of provider turns (`assistantTurnHandler.ts:136-137`).
- **Values confirmed against the cited sources:**
  - Israeli ID checksum (weights 1-2 from the left on the 9-digit padded form).
  - SSN area rules.
  - W-2 Social Security wage bases ($176,100 for 2025, $184,500 for 2026).
  - Israel VAT 18% from 2025-01-01.
  - Texas back-to-school 2026 window (first Friday of August = 7 Aug).
  - Florida 2025-2026 August holiday caps.
  - GSA first and last day at 75%.
  - The US filing due-date weekday arithmetic (epoch day 0 = Thursday).
- **`paymentPosting` currency path:** the amount is converted once (`documentMinorRate`), and `inBaseCurrency` then sets line rates to 1. There is no double conversion.

### Batch 03 (server platform)
- `verifyIdToken`: alg is pinned per path; issuer and audience are checked; `role=authenticated` and a UUID `sub` are required; admin comes only from `app_metadata`, which the user cannot write. aal2 is enforced when the user has a TOTP factor or a workspace requires two-step login.
- `authenticate`: admin via `users.role === 'admin'` is safe. The browser can only SELECT `users` (RLS `self_read`). Server writes set `role: 'client'` (`user.provision`, `user.preferences` skeleton) or go through the admin-only give-access route. The preference patches are nested maps and cannot reach `role`.
- API keys: SHA-256 with `timingSafeEqual`, the workspace prefix must match the stored `workspaceId`, expiry is honored, person-only paths are refused, and scope comes per method and path. `developerWorkspaceId` is enforced in `validateWorkspaceMember`, `isWorkspaceMemberData` and `commandAccess`.
- Assistant tokens: HMAC-SHA256 with a derived key, constant-time compare, and both `exp > now` and `exp - now ≤ TTL` checked.
- `getWorkspaceUserRole` returns `viewer` for non-members. Every caller either checks membership first or requires a writer role. `workspace.removemember` deletes both `members` and `roles`.
- `requireOpenPeriod` skips the stored date when the body names a new date, but `journalEdit.ts:63` checks `current.date`, and so does the DB trigger `lf_period_open`.
- Command executor: membership and role are checked again inside the commit transaction; parsed `input.workspaceId` must equal the invocation; operation-ID shape is validated; idempotency replay checks actor and payload hash. Implicit 10-minute replay of identical header-less requests is the deliberate ID-01 fix from #1002.
- pg layer: identifiers go through `quoteIdent`, values are parameterized, `limit` and `offset` are checked as safe integers (pgFirestore L151/156), and sandbox reads use `set local role lf_sandbox` with transaction-local GUCs.
- `requestContext`, `logger.scrubFields` and `safeRequestTarget` redact invite, public-invoice and pay tokens from logs.
- Uploads: multer has an 8 MB limit and one file; `uploadedFilePath` stays inside the upload folder; magic-byte checks refuse PE, ELF and Mach-O files.
- Dependency-free `zipStore` CRC and headers are correct for archives under 4 GB.


### Provisional leads from batches 01-03: decisions
- **P1** became PR-020. It was broadened from the portal and payment tokens to the estimate `signToken`, the one that changes data.
- **P3** is OK. `lf.allow_corrupt_fixture` is honored only when `not lf_is_client()` (server roles). A browser session cannot get past it.
- **P4** is Info only. Duplicate settlement guards are harmless; the stray "s" in a message is cosmetic.
- **P6** is Info. The browser cannot create `journalEntries` (`useEntityOperations.ts:377` refuses) and no server command writes them. The only way in is a backup restore (`workspaceRestoreService.ts:77`). The client Trial Balance (`TrialBalanceView.tsx:164`) and `LedgerEngine.ts:362` add stand-alone entries (no `transactionId` or `parentEventId`), but the server `balanceService` and the reports read only `transactions`. A workspace restored from an old backup that still holds stand-alone entries would show different trial balances on the two paths. There is no live path today.
- **T4** is Info. `ilAdjustDueDateForRestDay` gets only the 15th, so the missing month rollover cannot trigger. Holidays (Rosh Hashana, Pesach) are not moved, which affects about one due date per year.
- **T2, T3, the T8 remainder and the TX SaaS item** stay Info in `notes/batch-02-tax-ledger.md`. They are rule-content questions that need an Israeli or US tax source check before anyone acts on them.
- **Implicit idempotency** is by design (ID-01), and it is listed under Batch 03 "checked". The risk that a genuine identical payment entered twice within 10 minutes is silently merged is noted there for the product owner.
