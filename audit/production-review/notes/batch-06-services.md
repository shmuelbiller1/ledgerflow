# Batch 06: server services (109 files, 14,649 lines) (done)

## Findings registered

| ID | Severity | File | One line |
|---|---|---|---|
| PR-037 | Low | `src/lib/approvalDelegation.ts:15-17` + `services/billApprovalGuard.ts` / `invoiceApprovalGuard.ts` | A delegation keeps working after the delegator is removed or demoted (P-06-1) |
| PR-038 | Medium | `services/deepAuditWorker.ts:46-49,75-78,52` | The paid deep audit reads `income` accounts as no revenue; counts draft and void invoices as receivables (P-06-2) |
| PR-039 | Medium | `services/recategorizeService.ts:49-100` | `journal.recategorize` skips `documentEntryRefusal` and the client's two-line, no-tax, same-currency limits (P-06-3) |
| PR-040 | Low | `services/taxReturnService.ts` (`fileTaxReturn` transaction) | "Already filed" matches only an identical start and end; overlapping periods file twice |
| PR-041 | Low-Med | `services/contactMergeService.ts:17-37` | A merge re-points `payments.contactId` but not `customerId` / `vendorId`; the merged contact's unapplied deposit can't be applied (P-06-4) |
| PR-042 | Low | `services/aiBackendService.ts:70-79,154-162` + `routes/aiRoutes.ts:147-157` | With no model, `generate-forecast` returns the past as a forecast at 88% confidence and `analyze-trends` returns fixed text; 300 credits are charged and not refunded. |
| PR-043 | Medium | `services/pdfService.ts:177-180`, `chequePdf.ts:48`, `payslipPdf.ts:23` | Every PDF amount is `cents/100` with 2 decimals: a JPY 10,000 invoice prints JPY 100.00 and KWD 1.250 prints KWD 12.50 (P-06-6). |
| PR-044 | Medium | `services/documentEmailService.ts:99-111,159-160` | Emailing a held invoice lets the preparer approve it under the two-person rule (P-06-7). |
| PR-045 | Low-Med | `services/bookAlertService.ts:130-147`, `ledgerHealthService.ts:23,75,95` | The cash, budget and reconciliation-drift monitors use an unordered first 20,000 entries; false "cash is low" in P-06-8. |

PR-037 was extended: `deleteAccount` (leave path) also leaves `approvalDelegates`.

## Checked and found correct

- **`approvalDelegateService` / `delegationProblem`:** at grant time the delegator must be owner or accountant; `to` must be a member, not a viewer and not self; `until` is between today and +92 days. (The gap after grant time is PR-037.)
- **`workspaceGroupService`:** `openable` means owner or member and not deleted. Create refuses ids that are not openable; update checks the added ids. `shown()` filters workspaceIds, parent, ownership, investments and acquired to what the reader can open. Reads need the owner or `sharedWith`. Info: group-level `rates` are not filtered.
- **`customerPortalService`:** create and revoke need a writer role and the customer in that workspace, and both are audited. `portalView` needs a `cp_[a-f0-9]{48}` token and hides draft, void and approval-held invoices. Info: a GET writes a `paymentToken`; `owedCents` counts the home currency only.
- **`estimateSignService`:** link creation needs a writer and the estimate in the workspace, and refuses drafts and closed estimates. The 192-bit `es_` token is checked by regex before lookup. Signing re-reads the estimate in a transaction, rechecks the token and state, and validates the name and `agree === true`. Recurring estimates strip `signToken`. A double sign gets 409.
- **`ledgerBulkCommit` (legacy `journal.bulk` path, queued check):** `wsId` comes from the request or the first transaction. The developer-key scope is checked. Membership is checked at preflight, then **the role is checked again inside the transaction** (`LEDGER_WRITER_ROLES`, line 239). Each transaction's `workspaceId` is overwritten with `wsId`. An `entityMutation` is limited to six collections, and an existing entity in another workspace gets 403. `journal.bulk` refuses document-typed entries (`commands/ledgerBulk.ts:40`).
- **`deepAuditWorker` access:** the job poll (`metricsAuditRoutes.ts:275-300`) authorizes the workspace and checks `job.workspaceId`. (The wrong figures are PR-038.)
- **`entryLinkService`:** writer role; both entries must be in the workspace; limited to `MAX_LINKS_PER_ENTRY`; unlink checks kind and workspace. The in-transaction variants repeat the checks.
- **`returnAuthorizationService`:** the idempotency key is workspace-scoped. Customer and invoice must be in the workspace and belong to each other, and the invoice must be issued. Lines must be stock lines of the invoice. Capacity is checked against earlier RMAs. Transitions check roles in `transitionReturnAuthorization` and use `expectedStatus` for concurrency. A linked credit note must be in the workspace.
- **`clientQueryService`:** membership is checked in the transaction. Viewers cannot ask. The entry must be in the workspace. Card numbers are masked. Closing needs the asker, an owner or an accountant.
- **`stageService`:** owner or accountant defines stages; a writer moves a record. The record must be in the workspace and the stage must be in the set.
- **`watchService`:** membership checked; `lastChange` is workspace-scoped (no existence oracle across workspaces); unwatch needs the watcher. `runWatches` notifications go to the workspace.
- **`taxReturnService` (except PR-040):** filing needs owner or accountant. The registration must be in force for the period. The return id includes a hash of the registration. A whole-workspace return and per-registration returns exclude each other. The figures come from the same `buildTaxReturn` / `usSalesTaxReturn` as the report. The UI compares same-period changes (`TaxLiabilityView.tsx:114-115`).
- **`balanceService` (core):** the `periodBalances` snapshots are marked stale by the security-definer trigger `lf_period_balances_stale` on every insert, update or delete of a transaction, using both the old and the new date. `freshSnapshot` ignores stale snapshots. `balancesAsOf` reads only entries after `snapshot.asOf`. `chartaccount.update` cannot change `type`. A category change only moves an amount between COGS and expense, which leaves `retainedEarnings` unchanged. Sandboxes never use snapshots.

- **`ledgerBatchUpdate`:** the role is checked in the transaction, and so are the posting lock on the old and new dates and the revaluation lock. Settled entries cannot change lines, status or flags. Document postings cannot change lines or status. A posted entry keeps its total, rate and home value. Statuses come from an allow-list, and `postedStatusRefusal` applies. (The `metadata` detach route is batch-04's p04-batch-metadata-detach finding.)
- **`badDebtService`:** owner or accountant. Refuses draft, void, cancelled, rejected and paid invoices. Books the base amount at the invoice's own rate, with a matching allocation row. Reversal refuses a second reversal or a date before the write-off. Approval holds only block sending (`holdsSending`), so a held invoice is already in AR.
- **`periodClosingService`:** versioned closings; earlier ones are superseded; no entry is posted (`entryPosted: false`).
- **`recoveryCodeService`:** HMAC-SHA256 with `SYSTEM_SALT`, keyed by uid; codes are unbiased; timing-safe compare; 5 failures per hour; a code is spent in a transaction, and is given back if removing the authenticator fails.
- **`accountDeletionService`:** a sole owner with other members is blocked. Emails are pseudonymised in audit logs, support messages and error logs. Groups are removed or unshared. (Delegations: see PR-037.)
- **`onlinePaymentService` + `stripeWebhookRoutes`:** the signature is verified; idempotent per event id inside the transaction; currency must match; `payment_status === 'paid'` is required (async methods book once, on `async_payment_succeeded`). An overpayment goes to deposits with a refund review. An invoice session never reaches the credit-provisioning branch.
- **`workspacePurgeService`:** respects legal hold; resumable cursor; fails if storage cleanup fails in production; clears the assistant memory tables.
- **`creditLimitGuard`:** the override needs owner or accountant plus a reason, and is audited. Reads happen inside the save transaction.
- **`numberingService`:** allocated in a transaction; a change needs owner or accountant and refuses a number at or below the highest used for the new prefix.
- **`budgetGuard`:** P-06-5 shows `block` refusing an over-budget bill with the right figures. A bill update adds only the net change, because the reversal is part of the checked entries.
- **`bankLineService` / `depositService`:** the commands require `LEDGER_WRITERS`. A bank line must be pending and in the home currency. The bank account must be a cash account of the workspace. Pay-from-line needs a single party and allocations no larger than the line. Split lines must add up and cannot use the bank itself, and `TransactionValidator.ts:120` refuses accounts from another workspace. Deposits need payments waiting in one Undeposited Funds account, not vendor payments and not already deposited, with foreign payments at their base amount.

- **`contactMergeService`** (apart from PR-041): owner or accountant; runs in one transaction; has a look-alike check; handles `linkedVendorId`; re-points recurring templates; writes an audit entry.
- **`ledgerBatchUpdate`, a small gap:** the postings of `loanId`, `payrollId` and `assetId` entries are not refused the way document postings are. These are not source documents in `DOCUMENT_POSTING_TYPES`, so this matches the guard's design.
- **`stockRevaluationService`:**
  - Idempotent by request id; checks the period lock, the inventory-role account and a non-cash offset.
  - Refuses future dates, later stock moves and standard-cost items.
  - Small gap: a replayed request id does not check that the itemId matches.
- **`stockAdjustmentService`:**
  - `STOCK_ROLES` (owner, accountant, bookkeeper).
  - `counts[].counted` is required, finite and non-negative (`commands/inventoryStock.ts:115`), so there is no NaN.
  - Backdating is marked by the DB repost trigger.
  - See the minor candidates for the account roles.
- **`cogsRecognitionService`:** `STOCK_ROLES`; the period lock comes through the validator. See the minor candidates.
- **`stockClosingService`:** requires the books to be locked through `asOf`, with no lock exception.
- **`assetTransferService`:**
  - WRITERS; the lock is checked through the validator.
  - Undo checks the lock and later depreciation. It voids by a direct status update, which is a small style point.
- **`payrollImportService`:** checks the account kinds and the period lock per pay date. The hash key allows a re-import after a void.
- **`journalDocumentService`:** membership and `mayPostEntries` are re-checked in the transaction, and so is the period lock. Idempotency is optional.
- **`accountMergeService` / `lib/accountMerge.ts`:**
  - Owner or accountant; same type and currency; system and role accounts are refused.
  - Posted tables in closed periods are refused.
  - Non-posted references (rules, budgets, items, recurring, bank lines, settings) are re-pointed, which a merge must do.
- **Auth and session services (`authSession`, `twoStepPolicy`, `memberSignIn`, `personalData`, `authAudit`):**
  - Session list and revoke are scoped to `user_id` with a UUID check.
  - The two-step requirement needs the owner at aal2.
  - The two-person rule needs two approvers.
  - Sign-in facts go only to owners and accountants, for the workspace's own members (`workspaceApiRoutes.ts:89-94`).
  - The personal-data export covers only the caller's own rows.
  - `/auth/audit` takes `req.ip`, not X-Forwarded-For. A workspace login audit is written only when the caller is a member.
- **`timeService`:**
  - Roles are re-read; people must be members; only approvers log time for others.
  - Paid and invoiced time is locked.
  - `markInvoiced` (transaction version) refuses void invoices.
  - See the minor candidates for self-approval.
- **`recordImportService`:**
  - The command requires owner, accountant or bookkeeper; accounts need owner or accountant (`workspaceAdmin.ts:101-165`).
  - Opening stock goes through the validator, into Inventory against Opening Balance Equity.
  - Undo reverses the opening stock and keeps records in use.
- **`auditLogService`:** the hash chain covers the identity fields (`chainHash`) and the full entry (`entryHash`). Writes inside a transaction use the transaction's chain head.
- **`taskService`:** the router is behind the `members` middleware (`taskRoutes.ts:130`). Givers are owner, accountant or bookkeeper; the assignee must be a member; status and remove follow ownership rules.
- **`errorDigestService` / `emailService`:** the digest route is `requireSystemJobOrAdmin`; all inserted text is HTML-escaped.
- **`sandboxTools`:** already registered as PR-004 (employee bank details and salary through the `sandbox` read policy). Opening a sandbox needs `LEDGER_WRITER_ROLES` (`sandboxReview.ts:84-96`).
- **`bankRuleService`:** re-running needs owner or accountant; works in chunked transactions; re-checks each line's workspace and state.
- **`ledgerEditGuards`:** read as the source for PR-039.
- **`retentionService`:** owner only; legal hold skips pruning; only `sent`, `failed` and `delivered` email events are pruned.
- **`practiceService`:** reads only `openable(db, uid)` workspaces.
- **Workspace settings services (`module`, `customerGroup`, `paymentType`, `priceList`, `allocationRule`, `salesRep`, `taxProfile`, `roleDashboard`, `stockPolicy`, `brandingService`):** each checks the role inside the transaction and writes an audit entry.
- **`dimensionMigrationService`:** writers; re-checked in the transaction; refuses an entry changed in the meantime; checks the posting lock per entry.
- **`templateService`:** the command needs owner or accountant (`workspaceAdmin.ts:51-58`). See the minor candidates.
- **`FxService`:** `safeFetch` with a host allowlist; currency codes are validated.
- **`statementService`:** the contact must belong to the workspace.
- **`stockTransferService`:** the period lock is checked; the item must be in the workspace.
- **`paymentFailureService`:** each Stripe event id is recorded once.
- **`notificationService` / `notificationEmailService` / `mentionService`:** recipients come from the workspace's own members; the notification id is a hash, so duplicates are dropped.
- **`taxRecomputeService`:** has no callers in `src` (unreachable).
- **Other files read with nothing to note:** `assetRegister`, `maintenance`, `assetReminder`, `classifierTraining` (filters by `workspaceId` after the global query), `copyMark`, `approvalNotifications`, `afterPayment`, `invoiceView`, `deletionRecord`, `stripeService`, `shardedCounter`, `storedSandboxProposal`, `developerUsageQuota`, `workspaceOwners`, `serverPostedDocuments`, `repostMarker`, `aiGateway`, `assistantCatalog`, `assistantToolDefinitions`, `sandboxEffects`, `mailer`, `deliveryNotePdf`, `pdfText`, `statusService`, `stockMoveService`, `reminderService` (it skips held invoices), `usageBilling`, `bidi-js.d.ts`.

## Minor candidates (not registered)

- **`tag.change`** (`tagService.changeTag`, bookkeeper and up) rewrites `tags` on transactions in closed periods and on certified entries. A `kind:value` tag is a reporting dimension (`balanceService.labelKinds`), so closed-period dimension reports can change. No posting-lock check.
- **`deepAuditWorker`** hard-codes the user email `api-client@ledgerflow.io` in its billing trace.
- **`stockAdjustmentService` / `cogsRecognitionService`:** no account-role checks. Any account can be passed as "Inventory" or the offset, even a cash account. Revaluation does check. There is no future-date check. The COGS unit cost and the standard-cost check are read outside the transaction.
- **`timeService.moveTime`:** an owner or accountant can approve their own submitted time, even with the two-person rule on. The pay run that pays it does have its own two-person approval (`payRunService.ts:295-302`).
- **`recordImportService.usedIds`:** undoing an import checks transactions, bill splits, invoice lines and payment deposit accounts. It does not check items' accounts, bank rules, budgets, bank lines, or lines on draft credit notes and vendor credits. Items used only on bills or purchase orders without stock moves can be deleted.
- **`templateService.applyTemplateInTransaction`:** when there are no transactions it deletes every non-system account, including accounts that pending bank lines, items or draft documents point to.
- **`documentEmailService.isSuppressed`:** a bounce or complaint in any workspace suppresses that address in all workspaces. This is probably intended.
- **`copyMarkService`:** `emailInvoice` takes the Israeli "original" mark before sending. A failed send uses up the original, and the next PDF says "copy".
- **`aiRoutes` credit check:** "balance > 0, then charge" is not atomic, so parallel requests can overdraw a little.
- **`usageBilling`:** a read-modify-write of `apiQuotaTotalCentsUsed`, so concurrent charges can be lost.

## Remaining queue

- None. All 109 files are read.
- `workspaceRestoreService` is not in batch 06. It was read in batch 05 for PR-035.
