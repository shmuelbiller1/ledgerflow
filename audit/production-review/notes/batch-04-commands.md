# Batch 04: server commands (74 files, 15,111 lines)

Status: **in progress.**

## Read so far
journalReverse, journalEdit (all), periods (all), documentAdjustments, journalIntercompany, inventoryFlow (L1-320),
purchaseOrderApprovalGuard, budgetControl, billingCompute, workspaceApi (L1-70), workspaceAdmin `updaterole`,
groups (`update` and share visibility via `workspaceGroupService.shown`), payroll `payroll.run`, payments (handler shapes).
Cross-cutting sweeps:
- Roles on every command: viewer-open writes are person-scoped or self-service, except `billing.recordcompute` (PR-021).
- Which commands are `risk: 'high'`, and their legacy routes.
- Which handlers ignore `tx` (PR-023).
- The `capacity:` users (PR-017).

## Findings
PR-021 (billing.recordcompute), PR-022 (fiscalYearStart), PR-023 (self-committing handlers), PR-024 (intercompany sign).

## Checked, no finding
- `journal.reverse`: workspace match, already-reversed and reversal-of-reversal refusals, document entries refused, locks checked on the reversal and replacement dates. The validator rebuilds totals, and stock moves are prepared for both.
- `journal.update`: partial updates cannot touch lines, amounts, dates, workspace or uid. Status changes go through `certifyRefusal` and `postedStatusRefusal`, and FX fields on posted entries are frozen. A full update checks the lock on both the old and the new date.
- `journal.delete`: drafts only. Document entries and reconciled or cleared entries are refused.
- PO approval guard: approval stamps cannot come from the client (L39-42). Growth or a currency change needs re-approval. Self-approval goes through `orderDecisionProblem`.
- `period.*`: close, reopen and unlock are owner/accountant, and year-close is owner only. Year-close refuses future dates and trapped drafts.
- High-risk commands with legacy addresses: `workspace.restorebackup` has its own aal2 guard (#941). `account.merge`, `contact.merge`, `security.twostep` and `security.twoperson` skip the aal2 rule through `workspaceInvocation` (deliberate, L60-61). API keys cannot reach them (`write:workspaces` is never issued; `apiScopes.ts`). An owner signed in without two-step has no factor anyway, and a workspace that requires two-step forces aal2 at sign-in. **Info only.**
- `workspace.addmember`: an unknown email becomes a placeholder `uid_<md5>` member, which uses a seat but cannot match a real sign-in (UUID `sub`). **Info.**
- `inventory.deliver` and `inventory.return`: the schema allows any finite quantity, but the service keeps only `quantity > 0` lines.
- Groups: reads are filtered to the workspaces the reader can open (`shown`); sharing does not widen access.
- `voidPayment`, `createDeposit` and `postPayRun` refuse a repeat by state (relevant to PR-023).

## Turn 3 reads (workspaceHousekeeping, documents, apiKeys, chartAccounts, inventoryItems, workspaceSettings, time, estimates, dimensions, customers, sandboxReview, inventoryStock, autoRules, savedLists, support, plainRecords)

### New findings
- PR-025 (Med): `documents.ts` create with an existing id bypasses the settled, applied-credit, spread and existing-date-lock guards (probe P-04-5, live).
- PR-026 (Med): `chartaccount.delete` checks top-level fields only; posted lines are not checked; 3 of 6 collections have no table (probe P-04-4, live).
- PR-027 (Low): previews without a workspace check: chartaccount.delete, support.status, support.ticket, inventory.revalue, document.save (probe P-04-3).
- PR-028 (Low): `record.save` on an accepted estimate can change `amountCents` / `milestones` (probe P-04-6).

### Checked, no finding
- workspaceHousekeeping (15 commands): roles as expected (merges owner/accountant; contact.delete, journaltemplate, portal link, estimate.signlink owner/accountant/bookkeeper; security.twostep / twoperson owner + allowPlatformAdmin; branding, reportschedule owner/accountant). Minor: `workspace.branding` writes and audits outside a tx (PR-023 pattern); `journaltemplate.save` looks up its name outside the tx, so concurrent duplicates are possible (Info).
- documents (12 commands): all go through `prepareDocumentPost`; a cross-workspace id gets 403; locks, settlement and claim are rechecked in `beforeWrite`; credit limit in the tx. INT-2 (`ledgerBulkCommit.ts:281-315`) refuses a second live posting. The create-over-existing gap is PR-025.
- apiKeys (5 commands): provision is owner + allowPlatformAdmin + peopleOnly + recent sign-in 30 min; scopes validated; sha256 hash compared with timingSafeEqual (`apiAuthenticate.ts:146-152`); revoke checks the workspace; `user.aikeyset` / `aikeyremove` write only the key fields.
- chartAccounts: update, create and register are correctly scoped; create rejects a duplicate code inside the tx; register refuses an existing id. Delete is PR-026; preview is PR-027.
- inventoryItems: cost and standard-cost changes are refused while stock is on hand; the card cannot write `quantityAtHand` (strict schema). Info: delete allows negative on-hand (only `> 0` refused); `bundleParts[].itemId` not checked for workspace.
- workspaceSettings: modules / openingbalances / setupcomplete / retention (owner) / nextnumber / standardcosting. `...input` spreads come after the trusted keys, but every input schema is strict with no workspaceId/uid keys, so OK. The standard-costing variance account is workspace-checked.
- time: role matrix via service (`canEdit` / `canMove` in the command file; viewers may log their own time). The services are in batch 06.
- estimates: create/update scoped; `estimate.status` permits declined→accepted and does not verify that `convertedInvoiceId` exists (Info). `estimate.save` on an accepted quote still allows currency / customer / milestones (Info: milestones are display-only, and over-invoicing is capped by `amountCents` at commit, except via PR-028). `estimate.dropship` prices the PO at the sales unit price (Info, documented "at their prices") and reads the estimate outside the tx.
- dimensions: node row id is `${ws}_${dim}_${node}`; the bulk `dimensionnodes` / `dimensionnodesmigrate` skip the owner check that the single save has, but workspace ids are fixed-length `ws_<32hex>` (`workspaceApi.ts:84`), so no cross-workspace prefix collision (Info).
- customers / vendors: update schemas omit id / workspaceId / importBatchId; name and linked-vendor uniqueness checked in the tx; warranty records only via the dedicated command.
- sandboxReview: person-only; assistant tokens limited to add/review/edit/reorder/reject in their own sandbox; accept replays through `assertCommandCommitAccess` + `authorizeInput` + the aal2 rule for high risk (`sandboxStepCommands.ts:55-76,136-149`); undo runs the inverse via `runRegisteredCommand`.
- inventoryStock: the optional `workspaceId` inputs are ignored (ctx used). Revalue preview is PR-027.
- autoRules: `setAmountCents` / `deleteTransaction` are accepted in the schema but ignored by the engine (`rulesEngine.ts:109,271`) and stripped from AI output (`aiBackendService.ts:416`).
- savedLists: owner/accountant, passthrough body, services validate (batch 06: check `setApprovalDelegate` validates that `to` is a member).
- support: support.ts:146 `Math.random` message id is Info (timestamp-prefixed). `support.message` as admin requires `ctx.user.admin`, but the command has no allowPlatformAdmin, so a platform admin must also be a member (functional, Info).
- plainRecords: collections assets / estimates / inventory / loans / projects / purchaseOrders / recurring / taxRates; server keys stripped; create-vs-existing enforced (contrast PR-025); asset ledger keys, inventory quantity and cost, received PO terms guarded. Info: asset `costCents` / useful life editable after depreciation (prospective change); loans `payments` editable (register only).

## Turn 4–5 reads (all of the rest of batch 04)

New findings: **PR-029** (Medium: batch update replaces `metadata`, detaching an entry from its source document; live probe P-04-7), **PR-030** (Low: `auditlog.append` accepts server-reserved actions that `balanceService` and `accessReview` read), **PR-031** (Low: vendor bank-detail change has no audit, approval or notification, and feeds the payment-run bank file).

Checked, no new finding:
- projects: delete and restore scoped through the `${ws}_${id}` tombstone; create has a quota check. tasks: delegates to taskService (batch 06).
- verticalAccounting: lease and revenue post journal documents with a derived operationId; a different payload under the same key is refused (`commandExecutor.ts:513`). Info.
- employees: scoped, strict schemas. Info: client-supplied `createdAt`.
- workspaceSettingsPanel: currency change needs empty books (rechecked in tx); `invoiceApproval` is owner-only.
- account: recovery codes person-scoped; a failed authenticator removal restores the code.
- attachments: `document.save` workspace-checks `linkedTransactionId` (Info: `linkedCollection`/`linkedId` unchecked). Server keeps `fileUrl` raw, but every client sink uses `safeEmbeddedDocumentUrl`/`safeDownloadDocumentUrl` (`src/lib/documentUrl.ts`).
- rulePatterns, records (allowlist; estimates editable only as draft), importMaps, bootstrap (person-scoped; personal id = base64url(uid)): OK.
- budgets: scoped. Info: `targetId` not workspace-checked; a bookkeeper can raise a budget to pass budget control.
- transactionHousekeeping: reset is owner, high risk, demo-only, rechecked in tx.
- contactBalances: contact and documents scoped to the workspace; recomputes from open documents. OK.
- supportThreads: admin reply needs platform admin; a user reply needs to be the opener or a workspace member. OK.
- userPreferences: person-scoped; `reportPreferences.workspaceId` is a label only. OK.
- transactions: `journal.recategorize` delegates (batch 06). `journal.batchupdate` traced into `ledgerBatchUpdate.ts`, giving **PR-029**. Its other guards (account ownership, total and home value pinned, posted rate, settled flags, period lock on old and new date) are correct.
- entryLinks, returns, clientQueries, stages, watches, tagAndTax, numbering, alerts: thin delegations, with the workspace and actor taken from ctx. Services are queued for batch 06.
- ledger (`journal.create`): input workspaceId must match; `documentPostedByServer` refuses document metadata; duplicate id refused in tx. OK.
- ledgerBulk: entry workspaceId must match; legacy key path keeps the hash. OK.
- consolidation: every entity checked for membership and role, in authorizeInput, prepare and the tx; API keys limited to their own workspace. OK.
- presence, notifications (row uid must be the actor), workspaceLifecycle, bankFeeds (bank scoped; peopleOnly), deepAudit (quota; worker in batch 06), inventory (re-export): OK.
- invites: verified email, signature, expiry, email match, seat cap. Accepting overwrites an existing member's role with the invite role, which only an owner can issue (`workspace.invite` is owner + peopleOnly). OK.
- workspaceInvites: revoke scoped, owner, peopleOnly. OK.
- audit: gives **PR-030**.
- registry and defaultRegistry: name, role and describe validation. Every one of the 214 literal command names is registered (230 in the live registry). OK.
- sandboxRebuild: savepoint per step; dependency order enforced; a rebuilt id must stay the same. OK.
- workspaceAdmin (rest): applytemplate is OK (lead 4 closed: `templateService.ts:90` sets id, uid and workspaceId after the spread). importrecords: accounts need owner or accountant, rechecked in the handler. updaterole: owner, peopleOnly, creator and last owner protected. invite: owner, peopleOnly, seat recheck in tx. scheduledeletion: owner, peopleOnly. savetemplate: OK.
- vendors: create and update scoped, strict; gives **PR-031**.
- payroll (rest): import is peopleOnly; approve and reject go through `waitingRun`, and `mayApprove` enforces the two-person rule (`payRunService.ts:296-302`). OK.
- groups (rest): person-scoped, owner-only reads (`readOwnGroup`), membership validated in workspaceGroupService (batch 06). Info: the `groups.share` message "No one signs in with that email" is an account-existence oracle.

Batch 06 queue added by this batch: workspaceGroupService (membership of `workspaceIds`), ledgerRecategorize, entryLinkService, returnsService, clientQueryService, stageService, watchService, tagService and taxFiling, numberingService, bookAlertService, deepAuditWorker.

## Still to read
Nothing; batch 04 is complete.
