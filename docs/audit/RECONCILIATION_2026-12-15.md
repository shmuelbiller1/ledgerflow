# Reconciliation ledger — 2026-12-15

**Basis:** origin/main `93dc279c7`. 93dc279c7 = #1366 merged 16:50Z; it changed 11 source files (PivotSheet, PivotSheetView, ProfitAndLossView, BudgetManager, amountExpression, moneyFormat, projectProfitability, reportLabelScope, txFilters, TruthEngine, balanceSnapshots). Every row citing them was re-verified; all other rows cite files unchanged since d92565003, so their @d92565003 evidence holds at 93dc279c7.
**Rule:** every verdict comes from code, probes or tests on main. A tick, PR title, comment or doc is never proof.
**Generated** from `RECONCILIATION_2026-12-15.json` (the source of truth). This file adds to history: earlier reports (`TRUTH_AUDIT_2026-12-15.md`) are kept unchanged and disagreements are listed below.

## Coverage

- **363 checkboxes** in 13 open issues, every one with a verdict (0 unreviewed).
- **22 items** of recently closed #1316 (closed "completed" with 0/22 ticked).
- **5** open issues without checklists.

| Verdict | Boxes |
|---|---|
| DONE | 144 |
| PARTIAL | 42 |
| IN PROGRESS | 20 |
| OPEN | 148 |
| NEEDS OWNER | 5 |
| DUPLICATE | 2 |
| OBSOLETE | 2 |
| **Total** | **363** |

| Issue | Boxes | Ticked on GitHub | DONE | PARTIAL | IN PROGRESS | OPEN | NEEDS OWNER | DUPLICATE | OBSOLETE |
|---|---|---|---|---|---|---|---|---|---|
| #1335 | 42 | 15 | 15 | 12 | 1 | 11 | 3 |  |  |
| #1333 | 43 | 5 | 5 | 6 |  | 32 |  |  |  |
| #1332 | 10 | 0 |  |  |  | 10 |  |  |  |
| #1329 | 28 | 2 | 2 |  |  | 26 |  |  |  |
| #1325 | 45 | 7 | 7 | 1 |  | 32 | 1 | 2 | 2 |
| #1324 | 11 | 1 | 1 |  |  | 10 |  |  |  |
| #1322 | 21 | 5 | 5 |  | 8 | 8 |  |  |  |
| #1321 | 13 | 2 | 2 |  | 7 | 4 |  |  |  |
| #1319 | 38 | 21 | 21 | 7 |  | 9 | 1 |  |  |
| #1317 | 7 | 0 |  |  | 4 | 3 |  |  |  |
| #1081 | 71 | 67 | 67 | 3 |  | 1 |  |  |  |
| #1067 | 26 | 16 | 16 | 10 |  |  |  |  |  |
| #150 | 8 | 3 | 3 | 3 |  | 2 |  |  |  |

## Checkbox corrections (applied on GitHub)

33 boxes edited on 15 Dec (26 at 17:00Z on #1335, #1067, #150, #1329, #1325, #1319, #1081, then 7 in the second pass on #1335 and #1319): 21 set [x], 12 set [~], each with an evidence note; verified by re-reading the bodies (box counts unchanged, no registry key changed).

**[x] → [~] (partial, gaps named) (12):** GH1335-11 (B4), GH1335-13 (B6), GH1335-41 (E15), GH1067-1 (box 1), GH1067-8 (box 8), GH1067-17 (box 17), GH1067-19 (box 19), GH1067-24 (box 24), GH1319-33 (box 33), GH1081-65 (box 65), GH1081-68 (box 68), GH1081-70 (CUR-1)

**[ ] → [x] (21):** GH1335-3 (A3), GH1335-5 (A5), GH1335-23 (D2), GH1067-23 (box 23), GH150-1 (AF-001), GH1329-13 (box 13), GH1325-4 (box 4), GH1325-7 (box 7), GH1325-24 (box 24), GH1325-26 (box 26), GH1325-30 (box 30), GH1325-34 (box 34), GH1319-9 (box 9), GH1319-10 (box 10), GH1319-12 (box 12), GH1319-13 (box 13), GH1319-16 (box 16), GH1319-34 (box 34), GH1081-14 (box 14), GH150-3 (AF-003), GH150-5 (AF-005)

**Issues filed:** #1371 hosted DB missing the 4 turnExecutions migrations (NF-HOSTED-TURNEXEC); #1372 #1316 follow-up: 13 untracked findings (NF-1316-CLOSED-OPEN); #1373 S-19 backup verification failing + nightly cancelled (NF-S19, NF-NIGHTLY); #1374 OPEN.md refresh workflow failing (NF-OPENMD-REFRESH).

**Comments:** #1316: item-by-item status, pointer to #1372.

**#1316:** 17 unfixed items. G6→GH1325-5, G1→#1372, G3→#1372, G2→GH1325-40, G4→#1372, G5→#1372, K1→#1372, K2→GH1325-21, K3→#1372, H1→GH1325-1, H2→#1372, M1→#1372, M3→#1372, L1→#1372, L3→#1372, L6→#1372, N1→#1372.

**Registry:** `docs/open-registry-overrides.json` gains 35 entries and corrects 7, covering IN PROGRESS, NEEDS OWNER, DUPLICATE and OBSOLETE rows, owner/evidence for DONE boxes (status comes from the GitHub tick, never an override), plus the stale #1333 P0 overrides. `scripts/open-registry.mjs` now keeps `[~]`/`[X]` boxes. `docs/OPEN.md` is not hand-edited; the refresh workflow regenerates it once #1374 is fixed.

## New findings

1. **[high] Hosted DB is missing the four assistant."turnExecutions" migrations from #1327** (AI #1, #1371). Supabase sbxxbbscuwmlkvcvkbxi list_migrations (99 repo vs 91 hosted names); read-only probe: turnExecutions table, person_key index, scope/abandoned_at columns, scope/state checks all absent. Sandbox migrations (4) are present outside the history table. → assistantTurnHandler.ts:225-233 calls claimTurn (INSERT into the missing table) for every draft turn and every live turn with a turnId; floTurn.ts:43 always sends one. If production runs main ≥ b1361b199 (12 Dec), every Flo turn fails; sandboxHousekeeping cleanup also fails. Scale check (pg_stat, read-only): the hosted public schema holds test-scale data only (3 users, 3 workspaces, 7 transactions, 2 invoices), so this blocks Flo for testers on the hosted project; no customer books are affected. Not verified whether the deployed app runs main ≥ #1327; there is no log access from here. **Fix:** Apply 20261210100000..20261210130000 in order on the hosted project (AI #1 applies migrations per AGENTS.md), then re-probe.
2. **[high] #1316 closed as "completed" with 0/22 boxes ticked; 13 findings are tracked nowhere** (Owner, #1372). gh api issues/1316: state_reason completed, closed 2026-12-10T18:45Z by owner; registry has 0 items for #1316; only M2/L2/L4/L5/H3 moved to #1319 and G2/G6/H1/K2 are duplicated in #1325. → G1 (cross-workspace email-receipt id collision, multi-tenant), H2 (foreign-currency Stripe booked 1:1), G3, G4, G5, K1, K3, M1, M3, L1, L3, N1 are still in the code with no tracker; L6 needs an owner decision. **Fix:** Reopen #1316 or file a successor issue listing the 13 items; see ledger closed_issue_items.
3. **[info] PR #1366 merged during the audit (93dc279c7, 16:50Z)** (AI #4). 12 test files 134/134 pass on main; probes confirm DC1/DC2 → #1322 DC1, #1081 PR-046 and #1325 item 26 are now DONE; CUR-1 stays PARTIAL; #1332 AF1 and PP1 stay OPEN **Fix:** Tick DC1, PR-046 and #1325 item 26
4. **[medium] #1067: five ticked items are only PARTIAL and one unticked item is DONE** (AI #6). GH1067-1, 8, 17, 19, 24 untick; GH1067-23 tick (see rows) → Issue overstates completion **Fix:** Edit the checkboxes (done in this reconciliation)
5. **[medium] #1335 B4, B6, E15 ticked but PARTIAL; A3 and D2 DONE but unticked** (AI #1). GH1335-11, 13, 41 untick; GH1335-3, 23 tick → Issue overstates/understates completion **Fix:** Edit the checkboxes
6. **[medium] #1335 B7: GET /api/billing/status ignores the effective entitlement** (AI #1). billingRoutes status path builds from raw plan; fix only in open PR #1369 (1 failing check: Unit tests on JPY books 3/3) → A granted workspace can show a different plan to the customer than to admins **Fix:** Fix PR #1369 CI, review, merge
7. **[low] #1335 B5 lacks tests for the consolidated admin path** (AI #1). GH1335-12 row → Regression risk **Fix:** Add tests
8. **[medium] #1321 W10 and W13 have no fix anywhere (not in #1358/#1331)** (AI #5). GH1321 rows → Still open while the recovery PRs suggest the issue is covered **Fix:** Schedule
9. **[high] Recovery PRs #1358 and #1331 carry 19 IN PROGRESS fixes but both have 18 failing checks; #1358 says DO NOT MERGE** (AI #1). gh pr view: FAILURE 18 / SKIPPED 5 / SUCCESS 14 on both → #1317/#1321/#1322 fixes are stranded **Fix:** Pick one PR, fix CI, close the other
10. **[info] #1324 TY1 fixed by #1357 but issue untouched at the time of pass 1** (AI #4). GH1324 TY1 row → — **Fix:** Tick
11. **[info] #1343 closed by the owner without a comment; nightly run was green** (Owner). closed 2026-12-14T16:26Z → — **Fix:** —
12. **[high] Scheduled "Backup verification (S-19)" fails on 13 and 14 Dec; no issue tracks it** (AI #1, #1373). runs 49152055078, 49393867343 — step "Check Supabase Management API backup status" → Backups are not verified **Fix:** File an issue; check the Management API token/secret
13. **[medium] "Nightly stability" cancelled four nights in a row (11–14 Dec)** (AI #1, #1373). gh api actions/runs?event=schedule → No nightly signal **Fix:** Investigate concurrency/timeout
14. **[high] "OPEN.md refresh" workflow keeps failing on main at "Propose the refresh as a reviewable PR"** (AI #1, #1374). runs 49491042013, 49490998695, 49488520665, 49488420650 failed; 49491021848 cancelled. Logs are not reachable from the audit sandbox, cause unverified. → docs/OPEN.md and docs/open-registry-github.json stay stale; the registry shows ticked boxes as open (cache: #1067 0 ticked vs 20 live) **Fix:** Read the job log; likely PR-creation permission for GITHUB_TOKEN
15. **[medium] open-registry parseIssueBody drops [~] and [X] boxes** (AI #1). scripts/open-registry.mjs parseIssueBody (~1399) only matches [ ] and [x] → A partial box marked [~] per AGENTS.md disappears from OPEN.md; #1333 has 2 [~] boxes not in the registry **Fix:** Accept [~] (status in-progress) and [X]

## Registry disagreements

58 boxes where the `docs/OPEN.md` status and the verdict disagree (rows the registry merged as `duplicate` are excluded). Most come from the stale GitHub cache (see the OPEN.md refresh finding); the checkbox edits and overrides in this reconciliation fix them at the source.

| Verdict | Registry status | Boxes |
|---|---|---|
| DONE | open | 45 |
| PARTIAL | done | 8 |
| DONE | in-progress | 5 |

PARTIAL but `done` in the registry: GH1335-1 (OPEN-559), GH1335-10 (OPEN-568), GH1335-11 (OPEN-569), GH1335-13 (OPEN-571), GH1335-41 (OPEN-599), GH1319-33 (OPEN-546), GH1081-68 (OPEN-508), GH1081-70 (OPEN-510)

## Disagreements with earlier reports

Report: docs/audit/TRUTH_AUDIT_2026-12-15.md (basis a4dd37a; last edited 0c5bb5a1f). TRUTH_AUDIT is kept unchanged. #1067 cannot be mapped row-for-row (30 TRUTH_AUDIT rows vs 26 boxes); its section verdicts agree except where this ledger marks items 1, 8, 17, 19, 24 PARTIAL (untick).

| Item | TRUTH_AUDIT | This ledger | Reason |
|---|---|---|---|
| GH1335 A2 | PARTIAL | DONE | resolver + separate concepts exist on main (#1339); see box evidence |
| GH1335 A3 | PARTIAL | DONE | plans.ts + resolveEffectiveEntitlement are the single path (#1339) |
| GH1335 A4 | PARTIAL | NEEDS OWNER | see ledger row evidence |
| GH1335 A5 | PARTIAL | DONE | see ledger row evidence — second pass: the sample company shows a status bar "Sample company — sign up to keep your own" (LedgerBackupReminder.tsx:28-29, compact-notices test); platformGrants are durable and audited (ac… |
| GH1335 A6 | PARTIAL | NEEDS OWNER | see ledger row evidence |
| GH1335 A7 | PARTIAL | NEEDS OWNER | see ledger row evidence |
| GH1335 B4 | DONE | PARTIAL | ticked but customer screens still read raw plan (pass-1 re-check) |
| GH1335 B5 | OPEN | PARTIAL | see ledger row evidence |
| GH1335 B6 | DONE | PARTIAL | ticked but gaps remain (pass-1 re-check) |
| GH1335 B7 | OPEN | IN PROGRESS | PR #1369 opened after TRUTH_AUDIT |
| GH1335 C7 | PARTIAL | PARTIAL (agrees after second pass) | see ledger row evidence — second pass: E15 removed the dormant per-user limits; qt1-entitlement-contract pins one contract and the authz inventory ratchet flags new writers, but the legacy give-access plan-override path… |
| GH1335 D2 | OPEN | DONE | verification evidence present on main (pass 1) |
| GH1335 E3 | PARTIAL | DONE | implemented on main (pass 1) |
| GH1335 E5 | PARTIAL | DONE | implemented on main (pass 1) |
| GH1335 E12 | OPEN | PARTIAL | see ledger row evidence |
| GH1335 E14 | OPEN | PARTIAL | see ledger row evidence — second pass: B1/B2 give filters, truthful counts, drill-down with provenance and drift (tests pass); source timestamps and explicit unknowns on summaries are not shown; no admin export exists |
| GH1335 E15 | DONE | PARTIAL | ticked but gaps remain (pass-1 re-check) |

## Issues without checklists

| Issue | Verdict | Evidence | Owner |
|---|---|---|---|
| #1343 | **DONE — CLOSED by owner 2026-12-14T16:26Z (no comment)** | fixed by #1344 (5322bfe18, test snapshot); nightly CI 49349679996 on 8fd48b184 (14 Dec) passed every job incl. "Unit tests on JPY books (2/3)", the job that failed in 49132001345 | root cause tracked in #1345 |
| #1345 | **OPEN** | sandboxStepCommands.ts:158 still records a read of the whole workspace row; ledgerHealthService.ts:84 still writes ledgerHealth to it; #1344 changed only a test | AI #1 |
| #1029 | **PARTIAL** | explicit allowlist field policy for people/party collections (assistantFieldPolicy.ts, e47d3599e; imported by sandboxTools.ts) + adversarial tests (dde7fe678); assistant-field-policy + assistant-live-privacy pass. Remaining: free text explicitly unclassified; policy is per collection, not role/purp… | AI #1 |
| #1223 | **OPEN** | no server scheduler, delivery, consent or unsubscribe code: git grep onboardingEmail in src/server and supabase is empty @66e1ed684 | AI #1 (lead-owned boundary) |
| #1207 | **DONE — eligible to close after #1321/#1322 B-6 items are tr…** | all five handoff contracts landed: G-17: DONE; FLO-11: DONE; FLO-12: DONE; B-5: DONE; B-6: DONE | AI #1 |

### #1207 items

| Item | Verdict | Evidence |
|---|---|---|
| G-17 | **DONE** | vendor portal upload/staging/inbox accept-reject landed (#1281, #1282 7261b1230); defects F4/N1 tracked in #1317 |
| FLO-11 | **DONE** | customer/vendor/other record links with found/not-found/foreign/cache tests: flo11-answer-record-links, flo11-other-record-links, flo11-read-collection-inventory (85/85 with the privacy tests) |
| FLO-12 | **DONE** | batch route (#1225, a2fc96c3a) and unmocked browser-to-PG failure journey e2e/flo12-turn-browser-pg.spec.ts (a53257c3d #1352). Second pass: flo12-* node/PG tests 27/27 (bank-http, bank-match-batch, batch-steps, reminder-http, turn-idempotency). The Playwright journey could not be re-run here (no br… |
| B-5 | **DONE** | #1220 server source/importBatchId; BankLineDetails.tsx shows "reported by the import, not verified" and "source not recorded"; b5-bank-line-details-csv + bank-line-details pass |
| B-6 | **DONE** | receiptBillLinkage.ts (e00d76d83, #1288); b6-receipt-bill-linkage passes; its known money defects are #1321/#1322 boxes, audited there |

## Per-issue ledger

### #1335

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 A1 | OPEN-559 | [ ] | **PARTIAL** | reader/writer matrix with writers, readers, authority, scope and status for identity, commercial, grants, credits/seats/quotas, audit (docs/ADMIN_ACCESS_MODEL.md §A1, #1339) | test-account provisioning is not covered (no row) | docs/ADMIN_ACCESS_MODEL.md:87-142 @66e1ed684 |  | AI #1 |
| 2 A2 | — | [x] | **DONE** | 7 concepts and precedence |  | src/lib/entitlements.ts:1-50; docs/ADMIN_ACCESS_MODEL.md §A2 @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 3 A3 | OPEN-561 | [x] | **DONE** | plans.ts reused; resolveEffectiveEntitlement is the one resolver behind entitlementGate, planCapacity and the admin directory; precedence, expiry, multiple grants, legacy mirror documented | the customer billing status route does not use it — tracked at B7 | src/lib/entitlements.ts:215; src/server/entitlementGate.ts; src/server/middleware/planCapacity.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 4 A4 | OPEN-562 | [ ] | **NEEDS OWNER** | scope all_owned_workspaces / selected_workspaces; all_owned also covers workspaces owned later (coversFutureWorkspaces); ownership re-validated in the grant transaction | owner to confirm the future-owned rule (docs/FOR_YOU.md 15 Dec TRUTH_AUDIT, #1335 A4) | platformGrantService.ts:261,390; acc7 "re-validates ownership" @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… | Owner |
| 5 A5 | OPEN-563 | [x] | **DONE** | durable audited platformGrants (actor, reason, scope, dates, status, revocation history); tester never implies admin; the sample company shows a status bar "Sample company — sign up to keep your own" |  | LedgerBackupReminder.tsx:28-29; entitlements.ts | t1335nv: 28/28 (b1-directory-landing, b2-directory-detail, compact-notices, qt1-entitlement-contract, authz-inventory) | AI #1 |
| 6 A6 | OPEN-564 | [ ] | **NEEDS OWNER** | gates inventoried in docs/ADMIN_ACCESS_MODEL.md §4 | which gates each grant waives awaits the owner (docs/FOR_YOU.md 15 Dec, #1335 A6) | docs/ADMIN_ACCESS_MODEL.md:124-133 @66e1ed684 |  | Owner |
| 7 A7 | OPEN-565 | [ ] | **NEEDS OWNER** | Stripe facts never overwritten by a grant; revocation restores the current Stripe plan | four commercial decisions listed in docs/ADMIN_ACCESS_MODEL.md "Open owner decisions" and docs/FOR_YOU.md (A7/C3) | acc7: "revocation restores the CURRENT Stripe plan" @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… | Owner |
| 8 B1 | OPEN-566 | [x] | **DONE** | directory and user detail (adminDirectoryService.ts, adminDirectoryRoutes.ts) |  | src/server/services/adminDirectoryService.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 9 B2 | OPEN-567 | [x] | **DONE** | directory and user detail (adminDirectoryService.ts, adminDirectoryRoutes.ts) |  | src/server/services/adminDirectoryService.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 10 B3 | OPEN-568 | [ ] | **PARTIAL** | grant complimentary/tester, choose scope incl. future-owned notice, extend with reason, revoke (GrantManagementPanel.tsx) | no before/after effective-result preview in the grant flow; credits are optional and absent | src/components/platform/GrantManagementPanel.tsx:219-480 @66e1ed684 | b3-grant-management-panel | AI #1 |
| 11 B4 | OPEN-569 | [~] | **PARTIAL** | admin grant/revoke separate from grants; self/last-admin protection; refresh tokens revoked on revoke (adminIdentityService.ts:410,496) | no fresh-authentication / MFA step-up on admin grant (no such middleware found) | src/server/services/adminIdentityService.ts @66e1ed684 | s27-platform-admin-management | AI #1 |
| 12 B5 | OPEN-570 | [ ] | **PARTIAL** | WorkspaceDetailPanel and GlobalDefaultsPanel with preview and per-target outcomes (4f498e564, 15 Dec) | (1) no server or negative security tests for GET /api/v1/admin/workspaces/:id and GET/PUT /api/v1/admin/workspace-defaults (UI tests use a mocked fetch); (2) the audit row's "before" holds the requested defaults, not th… | src/server/routes/adminRoutes.ts (workspace-defaults PUT) @66e1ed684 | b5-workspace-detail-defaults (mocked fetch) | AI #1 |
| 13 B6 | OPEN-571 | [~] | **PARTIAL** | GiveAccessPanel no longer mounted (only s27 test imports it); GrantManagementPanel replaces its grant/admin sections | the legacy /api/v1/admin/give-access route remains the plan-override path; separation of operations/support/billing/access and use of the #1333 shared primitives not delivered (#1333 P0 merged only today, 66e1ed684); ag… | src/components/platform/GrantManagementPanel.tsx:8,57,107; src/server/routes/giveAccessRoutes.ts:136 @66e1ed684 | b3-grant-management-panel | AI #1 |
| 14 B7 | OPEN-572 | [ ] | **IN PROGRESS** | — | fix in PR #1369 (billingRoutes status uses the effective policy; Billing/Team screens; b7-customer-effective-policy test) — open, 31 pass / 1 FAILURE / 5 skipped, not merged. On main: GET /api/billing/status builds the … | src/server/routes/billingRoutes.ts:194-231; src/components/platform/settings/BillingSettings.tsx:111 @66e1ed684 | none | AI #1 |
| 15 C1 | OPEN-573 | [x] | **DONE** | commands/services with audit and idempotency; claims/profile/index reconciliation |  | adminIdentityService.ts; platformGrantService.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 16 C2 | OPEN-574 | [x] | **DONE** | commands/services with audit and idempotency; claims/profile/index reconciliation |  | adminIdentityService.ts; platformGrantService.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 17 C3 | OPEN-575 | [x] | **DONE** | Stripe current state wins over older events; cancellation invalidates the grant baseline; renewal once per event |  | stripeWebhookRoutes.ts @66e1ed684 | subscription-lifecycle (PG) 15/15; acc7 |  |
| 18 C4 | OPEN-576 | [ ] | **PARTIAL** | restore/import strips plan, roles, bypassBilling, credits and grant-provenance fields | no recorded authorization/RLS review of grant, list, support, API-key and Flo access | src/server/services/workspaceRestoreService.ts:150-158 @66e1ed684 | subscription-lifecycle: "a restored backup cannot rewrite the Stripe-sourced plan facts" | AI #1 |
| 19 C5 | OPEN-577 | [x] | **DONE** | strict audit inside the mutating transaction; operation IDs; partial outcomes reported | B5's audit "before" defect is tracked at B5 | writeAuditLogStrict usages; ADMIN_ACCESS_MODEL §5 @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 20 C6 | OPEN-578 | [ ] | **OPEN** | resolver reports mirror/grant discrepancies; legacy bypass preserved | no read-only migration discrepancy report or dry-run for legacy bypassBilling, plan aliases and overrides; no rollback plan | entitlements.ts discrepancies; docs/ADMIN_ACCESS_MODEL.md owner decision 3 @66e1ed684 |  | AI #1 |
| 21 C7 | OPEN-579 | [ ] | **PARTIAL** | E15 removed the dormant per-user limits; qt1-entitlement-contract pins one entitlement contract (TS = SQL mirror); the authz inventory ratchet flags new routes/commands | the overlapping legacy /api/v1/admin/give-access plan-override path still exists (same gap as B6) | qt1-entitlement-contract.test.ts; authz-inventory.test.ts; giveAccessRoutes.ts | t1335nv: 28/28 (b1-directory-landing, b2-directory-detail, compact-notices, qt1-entitlement-contract, authz-inventory) | AI #1 |
| 22 D1 | OPEN-580 | [ ] | **PARTIAL** | real-DB tests: qt1-entitlement-contract-pg, subscription-lifecycle; grant lifecycle cases in acc7 | no matrix over the HTTP API covering before/after new workspace creation × scope × member/owner × unauthorized/cross-tenant | src/tests/qt1-entitlement-contract-pg.test.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… | AI #1 |
| 23 D2 | OPEN-581 | [x] | **DONE** | Stripe fixtures; out-of-order cancel; replayed invoice events; revoke with a live subscription restores the current Stripe plan; charge path separate from access |  | subscription-lifecycle.test.ts:74,119,180; acc7:251,654 @66e1ed684 | subscription-lifecycle 15/15 (PG); acc7 |  |
| 24 D3 | OPEN-582 | [ ] | **OPEN** | — | no browser journey for find tester → grant → verify → revoke (e2e has none) | e2e/ @66e1ed684 | none | AI #1 |
| 25 D4 | OPEN-583 | [ ] | **OPEN** | — | no comparison of current vs proposed policy on representative records |  |  | AI #1 |
| 26 D5 | OPEN-584 | [ ] | **OPEN** | — | independent STRONG review not recorded |  |  | AI #1 |
| 27 E1 | OPEN-585 | [x] | **DONE** | directory, summary, lifecycle, security support, workspace relations |  | adminDirectoryService.ts; adminIdentityService.ts; authSessionService.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 28 E2 | OPEN-586 | [x] | **DONE** | directory, summary, lifecycle, security support, workspace relations |  | adminDirectoryService.ts; adminIdentityService.ts; authSessionService.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 29 E3 | — | [x] | **DONE** | directory, summary, lifecycle, security support, workspace relations |  | adminDirectoryService.ts; adminIdentityService.ts; authSessionService.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 30 E4 | OPEN-588 | [ ] | **OPEN** | — | no admin invitation flow (invite, status, resend, revoke) |  |  | AI #1 |
| 31 E5 | — | [x] | **DONE** | directory, summary, lifecycle, security support, workspace relations |  | adminDirectoryService.ts; adminIdentityService.ts; authSessionService.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 32 E6 | OPEN-590 | [ ] | **OPEN** | — | no scoped support roles |  |  | Owner |
| 33 E7 | OPEN-591 | [ ] | **PARTIAL** | tester kind on grants | no cohort purpose, feedback, testing status or environment view | entitlements.ts PlatformGrantKind @66e1ed684 |  | AI #1 |
| 34 E8 | OPEN-592 | [x] | **DONE** | directory, summary, lifecycle, security support, workspace relations |  | adminDirectoryService.ts; adminIdentityService.ts; authSessionService.ts @66e1ed684 | acc7-platform-grant-lifecycle, acc6-admin-directory, b3-grant-management-panel, b5-workspace-detail-defaults, e15-misle… |  |
| 35 E9 | OPEN-593 | [ ] | **OPEN** | — | no support timeline |  |  | AI #1 |
| 36 E10 | OPEN-594 | [ ] | **OPEN** | — | no usage/operational overview with defined periods and denominators |  |  | AI #1 |
| 37 E11 | OPEN-595 | [ ] | **OPEN** | — | no admin billing operations view (amounts, invoices, renewal from Stripe records) |  |  | AI #1 |
| 38 E12 | OPEN-596 | [ ] | **PARTIAL** | self-service account archive and deletion exist (FLO-5 b49a6c7c9; accountDeletionService) | no reviewed admin-assisted request flow with identity verification and status history |  |  | AI #1 |
| 39 E13 | OPEN-597 | [ ] | **OPEN** | — | no support notes/tags |  |  | AI #1 |
| 40 E14 | OPEN-598 | [ ] | **PARTIAL** | directory with server-side filters, search, truthful counts and orphans (B1); drill-down to detail with effective access, provenance and drift (B2); no mock metrics found | source timestamps and explicit unknowns on the summaries are not shown by any test; no admin export (nothing to redact) | SystemCommandCenter.tsx:478; adminDirectoryRoutes.ts | t1335nv: 28/28 (b1-directory-landing, b2-directory-detail, compact-notices, qt1-entitlement-contract, authz-inventory) | AI #1 |
| 41 E15 | OPEN-599 | [~] | **PARTIAL** | numeric presets replaced by explicit grant/limit/suspension operations; dormant per-user limits traced (E15) | "confirmed before/after effective results" not shown before a grant is applied (same gap as B3) | e15-misleading-limit-controls @66e1ed684 | e15 | AI #1 |
| 42 E16 | OPEN-600 | [ ] | **OPEN** | — | independent security/privacy review not recorded |  |  | AI #1 |

### #1333

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 P0.1 | OPEN-002 | [x] | **DONE** | Estimates tab in Sales (SalesSubTabs.tsx) and the daily rail (DAILY_TOOL_IDS includes estimates); module/permission gates kept |  | src/config/businessNavigation.ts:4; src/components/sales/SalesSubTabs.tsx @d92565003 | p0-estimates-discoverability, estimate-convert-command, estimate-conversion, inline-edit, feedback-widget, theme-contra… |  |
| 2 P0.2 | OPEN-003 | [x] | **DONE** | labelled New/Convert/order actions; invoice number opens the linked invoice |  | src/components/sales/EstimatesView.tsx @d92565003 | p0-estimates-discoverability, estimate-convert-command, estimate-conversion, inline-edit, feedback-widget, theme-contra… |  |
| 3 P0.3 | OPEN-004 | [x] | **DONE** | e2e/estimate-lifecycle-journey.spec.ts from the daily rail → Sales → estimate → draft invoice → order invoiced in two parts | not re-run here (no browser); passed in #1338 CI browser shards 1-5 | e2e/estimate-lifecycle-journey.spec.ts @d92565003 | #1338 CI Browser shard 1-5 SUCCESS |  |
| 4 P0.4 | OPEN-005 | [x] | **DONE** | one atomic idempotent estimate.convert command; declined refused (estimates.ts:366); replay returns the existing invoice | independent accounting review asked for in the box is tracked at P4.7 | src/server/commands/estimates.ts:505-760 @d92565003 | estimate-convert-command (26 incl. concurrency, replay) |  |
| 5 P0.5 | OPEN-006 | [~] | **PARTIAL** | semantic --on-brass/--brass-hover tokens, AsyncButton fixed, token contrast tested both themes | rendered checks of hover/focus/pressed/loading/disabled/selected in both themes | src/index.css; src/components/ui/AsyncButton.tsx @d92565003 | theme-contrast-pairs | AI #6 |
| 6 P0.6 | OPEN-007 | [x] | **DONE** | always-visible pencil + dashed underline in InlineEdit (used by RecordInlineField) |  | src/components/ui/InlineEdit.tsx @d92565003 | inline-edit |  |
| 7 P0.7 | OPEN-008 | [~] | **PARTIAL** | shared ::file-selector-button, filename, size, Replace/Remove | browser test of visible picker activation; progress display | src/components/support/FeedbackWidget.tsx @d92565003 | feedback-widget | AI #6 |
| 8 P1.1 | OPEN-036 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 9 P1.2 | OPEN-037 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 10 P1.3 | OPEN-038 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 11 P1.4 | OPEN-039 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 12 P1.5 | OPEN-040 | [ ] | **PARTIAL** | pre-existing contrast gates (e2e/contrast.spec.ts, d72-contrast-every-screen.spec.ts, e2e/support/a11yGate.ts) | no standardized focus/touch-target/loading feedback work under #1333 | e2e/d72-contrast-every-screen.spec.ts @d92565003 |  | AI #6 |
| 13 P1.6 | OPEN-041 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 14 P1.7 | OPEN-042 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 15 P1.8 | OPEN-043 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 16 P1.9 | OPEN-044 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 17 P1.10 | OPEN-045 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 18 P1.11 | OPEN-046 | [ ] | **OPEN** | — | no primitive inventory, variant spec, AST inventory tool, baseline counts, batch migration or control-style CI guard exists (git grep for inventory/catalog/ratchet terms empty) |  |  | AI #6 |
| 19 P2.1 | OPEN-162 | [ ] | **PARTIAL** | pageIndex() already derives pages from APP_TABS/report/screen/settings registries with module and admin filtering | no inventory of actions, roles, business types or disabled-module status as a catalog | src/config/pageIndex.ts:94 @d92565003 |  | AI #6 |
| 20 P2.2 | OPEN-163 | [ ] | **PARTIAL** | pageIndex entries come from the registries (no divergent source) with English keywords and Hebrew keywords for 3 settings | no stable IDs per feature, descriptions, Hebrew names for every entry, or availability reasons | src/config/pageIndex.ts:5-40 @d92565003 |  | AI #6 |
| 21 P2.3 | OPEN-164 | [ ] | **OPEN** | — | not started (no catalog/areas mapping beyond DAILY_TOOL_IDS; no catalog-driven pin, breadcrumbs, shared matcher reuse, gating explanations or tests) |  |  | AI #6 |
| 22 P2.4 | OPEN-165 | [ ] | **OPEN** | — | not started (no catalog/areas mapping beyond DAILY_TOOL_IDS; no catalog-driven pin, breadcrumbs, shared matcher reuse, gating explanations or tests) |  |  | AI #6 |
| 23 P2.5 | OPEN-166 | [ ] | **OPEN** | — | not started (no catalog/areas mapping beyond DAILY_TOOL_IDS; no catalog-driven pin, breadcrumbs, shared matcher reuse, gating explanations or tests) |  |  | AI #6 |
| 24 P2.6 | OPEN-167 | [ ] | **OPEN** | — | not started (no catalog/areas mapping beyond DAILY_TOOL_IDS; no catalog-driven pin, breadcrumbs, shared matcher reuse, gating explanations or tests) |  |  | AI #6 |
| 25 P2.7 | OPEN-168 | [ ] | **PARTIAL** | searchPages: folded substring match, every word must appear | no synonyms beyond static keywords, no typo tolerance, no ranking, no full-sentence handling | src/config/pageIndex.ts:143-150 @d92565003 |  | AI #6 |
| 26 P2.8 | OPEN-169 | [ ] | **OPEN** | — | not started (no catalog/areas mapping beyond DAILY_TOOL_IDS; no catalog-driven pin, breadcrumbs, shared matcher reuse, gating explanations or tests) |  |  | AI #6 |
| 27 P2.9 | OPEN-170 | [ ] | **OPEN** | — | not started (no catalog/areas mapping beyond DAILY_TOOL_IDS; no catalog-driven pin, breadcrumbs, shared matcher reuse, gating explanations or tests) |  |  | AI #6 |
| 28 P2.10 | OPEN-171 | [ ] | **OPEN** | — | not started (no catalog/areas mapping beyond DAILY_TOOL_IDS; no catalog-driven pin, breadcrumbs, shared matcher reuse, gating explanations or tests) |  |  | AI #6 |
| 29 P3.1 | OPEN-453 | [ ] | **OPEN** | — | FeedbackWidget has no feature suggestions (no match/suggest code in FeedbackWidget.tsx) | src/components/support/FeedbackWidget.tsx @d92565003 |  | AI #6 |
| 30 P3.2 | OPEN-454 | [ ] | **OPEN** | — | FeedbackWidget has no feature suggestions (no match/suggest code in FeedbackWidget.tsx) | src/components/support/FeedbackWidget.tsx @d92565003 |  | AI #6 |
| 31 P3.3 | OPEN-455 | [ ] | **OPEN** | — | FeedbackWidget has no feature suggestions (no match/suggest code in FeedbackWidget.tsx) | src/components/support/FeedbackWidget.tsx @d92565003 |  | AI #6 |
| 32 P3.4 | OPEN-456 | [ ] | **OPEN** | — | FeedbackWidget has no feature suggestions (no match/suggest code in FeedbackWidget.tsx) | src/components/support/FeedbackWidget.tsx @d92565003 |  | AI #6 |
| 33 P3.5 | OPEN-457 | [ ] | **OPEN** | — | FeedbackWidget has no feature suggestions (no match/suggest code in FeedbackWidget.tsx) | src/components/support/FeedbackWidget.tsx @d92565003 |  | AI #6 |
| 34 P3.6 | OPEN-458 | [ ] | **OPEN** | — | FeedbackWidget has no feature suggestions (no match/suggest code in FeedbackWidget.tsx) | src/components/support/FeedbackWidget.tsx @d92565003 |  | AI #6 |
| 35 P3.7 | OPEN-459 | [ ] | **OPEN** | — | FeedbackWidget has no feature suggestions (no match/suggest code in FeedbackWidget.tsx) | src/components/support/FeedbackWidget.tsx @d92565003 |  | AI #6 |
| 36 P4.1 | OPEN-460 | [ ] | **OPEN** | — | not started under #1333 (pre-existing contrast specs do not cover the requested state matrix, journeys or published counts) |  |  | AI #6 |
| 37 P4.2 | OPEN-461 | [ ] | **OPEN** | — | not started under #1333 (pre-existing contrast specs do not cover the requested state matrix, journeys or published counts) |  |  | AI #6 |
| 38 P4.3 | OPEN-462 | [ ] | **OPEN** | — | not started under #1333 (pre-existing contrast specs do not cover the requested state matrix, journeys or published counts) |  |  | AI #6 |
| 39 P4.4 | OPEN-463 | [ ] | **OPEN** | — | not started under #1333 (pre-existing contrast specs do not cover the requested state matrix, journeys or published counts) |  |  | AI #6 |
| 40 P4.5 | OPEN-464 | [ ] | **OPEN** | — | not started under #1333 (pre-existing contrast specs do not cover the requested state matrix, journeys or published counts) |  |  | AI #6 |
| 41 P4.6 | OPEN-465 | [ ] | **OPEN** | — | not started under #1333 (pre-existing contrast specs do not cover the requested state matrix, journeys or published counts) |  |  | AI #6 |
| 42 P4.7 | OPEN-466 | [ ] | **OPEN** | — | no independent review or owner/tester acceptance recorded |  |  | Owner |
| 43 P4.8 | OPEN-467 | [ ] | **OPEN** | — | closing rule; not satisfiable while items remain |  |  | Owner |

### #1332

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 PT1 | OPEN-035 | [ ] | **OPEN** | — | workspaceSettingsInput.safeParse({paymentTermDays:[10,90]}) → false; schema still integer (workspaceSettingsPanel.ts:52) while the screen sends a list | src/server/commands/workspaceSettingsPanel.ts:52; PaymentTermsSettings.tsx:36 @66e1ed684 | probe .arena/p1332.ts, .arena/p2.ts @66e1ed684 | AI #6 |
| 2 NL1 | OPEN-157 | [ ] | **OPEN** | — | parseNaturalLanguageEntry("Received $12,000","USD") → 1200 cents; "Paid 1,250 for rent" → 100 | src/lib/algorithms/nl-parser.ts; src/lib/textShape.ts firstAmountText @66e1ed684 | probe .arena/p1332.ts, .arena/p2.ts @66e1ed684 | AI #4 |
| 3 CC1 | OPEN-158 | [ ] | **OPEN** | — | parseCorporateCardCsv with "412,50" (EUR) → amountCents 4125000 (41,250.00) | src/lib/corporateCardImport.ts @66e1ed684 | probe .arena/p1332.ts, .arena/p2.ts @66e1ed684 | AI #4 |
| 4 AF1 | OPEN-159 | [ ] | **OPEN** | — | still OPEN after #1366 (it reused the two-digit AF-011 rule): probe KWD '12,500'→12500000 fils (12,500 dinars), TND '12,5'→125000 | src/lib/moneyFormat.ts @93dc279c7 | probe on 93dc279c7 | AI #4 |
| 5 ME1 | OPEN-160 | [ ] | **OPEN** | — | typedCurrencyProblem unchanged: any 3-letter ISO word next to a number blocks the save (TOP, ALL, CUP) | src/components/ledger/MagicEntry.tsx:29-47 @66e1ed684 | code read @66e1ed684 | AI #6 |
| 6 PP1 | OPEN-161 | [ ] | **OPEN** | — | archived projects still skipped by the name map (projectProfitability.ts:91,111) after #1366 | src/lib/projectProfitability.ts:91,111 @93dc279c7 | code read @66e1ed684 | AI #4 |
| 7 MN1 | OPEN-449 | [ ] | **OPEN** | — | cleanMerchantName("3M COMPANY") → "Company"; "24 HOUR FITNESS" → "Hour Fitness"; "A1 AUTO PARTS" → "Auto Parts" | src/lib/merchantNames.ts:41 @66e1ed684 | probe .arena/p1332.ts, .arena/p2.ts @66e1ed684 | AI #6 |
| 8 PL1 | OPEN-450 | [ ] | **OPEN** | — | String(ws?.currency \|\| "USD") still at plaidRoutes.ts:114,364 and plaidWebhookRoutes.ts:94 | src/server/routes/plaidRoutes.ts:114,364 @66e1ed684 | grep @66e1ed684 | AI #1 |
| 9 PL2 | OPEN-451 | [ ] | **OPEN** | — | keyCache is a process-life Map; expired_at checked only on fetch | src/server/routes/plaidWebhookRoutes.ts:20,32-46 @66e1ed684 | code read | AI #1 |
| 10 FL1 | OPEN-452 | [ ] | **OPEN** | — | fromPlaywrightJson keeps the worst retry status: a test failed→passed in two runs is reported "broken" | src/lib/flakyReport.ts:90-92 @66e1ed684 | probe .arena/p1332.ts, .arena/p2.ts @66e1ed684 | AI #2 |

### #1329

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 box 1 | OPEN-032 | [ ] | **OPEN** | — | handler filters members and deletes roles[uid] but never changes data.uid; countWorkspaceOwners counts the creator | src/server/commands/workspaceApi.ts (workspace.removemember) @d92565003 | code read | AI #1 |
| 2 box 2 | OPEN-033 | [x] | **DONE** | metadata removed from BATCH_FIELDS, so a batch cannot set isGhost/isYearEndClose; settled/source-document guards (#1355 989a1e945) |  | src/server/services/ledgerBatchUpdate.ts:53-60,151-165 @d92565003 | security-pr029-batch-lineage-postgres (PG) pass |  |
| 3 box 3 | OPEN-034 | [ ] | **OPEN** | — | classifyStatementSection still maps role fx_rounding to 'asset' | src/lib/lenderReadyPackage.ts:110 @d92565003 | code read | AI #4 |
| 4 box 4 | OPEN-142 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | documentPostService.ts @d92565003 | 27/27 pass on 93dc279c7 with PG (security-pr029-batch-lineage-postgres, qt1-monthly-api-quota{,-pg}, qt1-journal-create… | AI #1 |
| 5 box 5 | OPEN-143 | [ ] | **OPEN** | — | only converted→other refused; accepted→accepted resets orderedAt/orderedBy; declined unlocks the deal (LOCKED_ESTIMATE has no 'declined'); #1338 rewrote conversion, not this | src/server/commands/estimates.ts (estimate.status); plainRecordGuards.ts:14 @d92565003 | code read | AI #1 |
| 6 box 6 | OPEN-144 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | creditLimitGuard.ts; customers.ts @d92565003 | code unchanged | AI #1 |
| 7 box 7 | OPEN-145 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | budgets.ts; budgetGuard.ts @d92565003 | code unchanged | AI #1 |
| 8 box 8 | OPEN-146 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix (PR #1358 guards unitCostMicroCents/itemType, not standardCostCents) | plainRecordGuards.ts; deliveryService.ts @d92565003 | code unchanged | AI #1 |
| 9 box 9 | OPEN-147 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | paymentService.ts; paymentVoidService.ts @d92565003 | code unchanged | AI #1 |
| 10 box 10 | OPEN-148 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix (#1358 RC2 hunk is cross-request matching, not entry status) | reconciliationWriteService.ts; closeChecklist.ts @d92565003 | code unchanged | AI #1 |
| 11 box 11 | OPEN-149 | [ ] | **OPEN** | — | ledgerBatchUpdate still treats any lines key as touching amounts and refuses lines on document entries; entryActions sends dimensions + full lines | ledgerBatchUpdate.ts:153-166; entryActions.ts @d92565003 | code read | AI #6 |
| 12 box 12 | OPEN-150 | [ ] | **OPEN** | — | merchantKey takes the first non-noise word; NOISE has no paypal/zelle/venmo/transfer; rule has no sign (file unchanged since 2026-11-12) | src/lib/ruleFromDecision.ts:9-27 @d92565003 | probe: merchantKey() returns "paypal" for both "PAYPAL *ACME STORE" and "PAYPAL *NETFLIX", "zelle" for both Zelle payee… | AI #6 |
| 13 box 13 | OPEN-151 | [x] | **DONE** | the P&L sheet now writes a Cost of sales section (#1349 63164708a); ProfitAndLossView passes data incl. cogs | no dedicated export test for COGS (agent7 export test covers JPY/KWD only) | src/lib/plExport.ts:66-71; ProfitAndLossView.tsx:403 @d92565003 | code read |  |
| 14 box 14 | OPEN-152 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | yearEndArchive.ts @d92565003 | code unchanged | AI #4 |
| 15 box 15 | OPEN-153 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | selfBalancingDimensions.ts @d92565003 | code unchanged | AI #4 |
| 16 box 16 | OPEN-154 | [ ] | **OPEN** | — | Consolidation.tsx still calls buildSelfProvingEliminations([{ workspaceId, transactions }]) with one bucket | src/components/**/Consolidation.tsx:29-31 @d92565003 | code read | AI #4 |
| 17 box 17 | OPEN-155 | [ ] | **OPEN** | — | historical aging still throws when settled cents have no payment record | src/lib/lenderReadyPackage.ts:186-193 @d92565003 | code read | AI #4 |
| 18 box 18 | OPEN-156 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | scheduledReportService.ts @d92565003 | code unchanged | AI #5 |
| 19 box 19 | OPEN-439 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | documentPostService.ts:100-112 @d92565003 | code unchanged | AI #1 |
| 20 box 20 | OPEN-440 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | documentPostService.ts (assertClaimDecision) @d92565003 | code unchanged | AI #1 |
| 21 box 21 | OPEN-441 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | taxReturnService.ts:206 @d92565003 | code unchanged | AI #3 |
| 22 box 22 | OPEN-442 | [ ] | **OPEN** | — | trigger not redefined after 20261202120000; no jsonb_typeof boolean check | supabase/migrations (lf_enforce_balanced_ledger) @d92565003 | PG probe on embedded Postgres 17 (all migrations): an unbalanced entry (+100000/−1 amountCents) is REFUSED "Double-entr… | AI #1 |
| 23 box 23 | OPEN-443 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | PaymentRunDialog.tsx; paymentVolumeFee.ts @d92565003 | code unchanged | AI #4 |
| 24 box 24 | OPEN-444 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | practiceService.ts:37-56 @d92565003 | code unchanged | AI #5 |
| 25 box 25 | OPEN-445 | [ ] | **OPEN** | — | draftKey is prefix:workspaceId:form:documentId — no uid | src/hooks/useFormDraft.tsx:13 @d92565003 | code read | AI #6 |
| 26 box 26 | OPEN-446 | [ ] | **OPEN** | — | usageBilling.ts:64-67 still writes usedCents + deltaCents from the snapshot read (no FieldValue.increment) | src/server/services/usageBilling.ts:64-67 @d92565003 | code read | AI #4 |
| 27 box 27 | OPEN-447 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix | workspaceSettingsPanel.ts:81-86 @d92565003 | code unchanged | AI #4 |
| 28 box 28 | OPEN-448 | [ ] | **OPEN** | — | cited files unchanged since the repro (git log --since 2026-12-10T18:39 empty) and no open PR touches the fix (PR #1358 plainRecordGuards hunk has no loans branch) | plainRecordGuards.ts:34-72; loansCommands.ts @d92565003 | code unchanged | AI #1 |

### #1325

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 box 1 | OPEN-027 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it — also #1316 H1 which was CLOSED "completed" on 2026-12-10 with the box unticked | stripeConnectService.ts:331-374 @d92565003 | code read | AI #4 |
| 2 box 2 | OPEN-028 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it; note: #1321 W1 currently blocks the path | stripeConnectService.ts:379 @d92565003 | code read | AI #4 |
| 3 box 3 | OPEN-029 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it (#1358 allocationBackfill hunk is W3 allocation index, not write-off dedupe) | allocationBackfillService.ts:267; badDebtService.ts:126 @d92565003 | code read | AI #4 |
| 4 box 4 | OPEN-030 | [x] | **DONE** | requireAdmin now also requires the DB directory to agree; a removed admin with a stale JWT claim gets 403 (#1339 e87dd282d) | no test asserts the 403 after directory revocation | serverKit.ts:405-436 (requireAdmin re-reads admins/users directory, fails closed 503) @d92565003 | s27-platform-admin-management pass (no revocation case) | AI #1 |
| 5 box 5 | OPEN-031 | [ ] | **OPEN** | — | caller passes period.endDate into the baseCurrency slot (5th) and baseCurrency into timezone (8th) — also #1316 G6 which was CLOSED "completed" on 2026-12-10 with the box unticked | documentTrends.ts:32 vs partyReports.ts:133-141 @d92565003 | code read | AI #4 |
| 6 box 6 | OPEN-127 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | workspaceHousekeeping.ts:119 @d92565003 | code read | AI #1 |
| 7 box 7 | OPEN-128 | [x] | **DONE** | a paid attempt that ends refused now counts against the per-person daily limit (d02d81f8f, #1340 W11) |  | usTaxLive.ts:60-71 (paid refusals count) @d92565003 | w11-daily-usage-limit pass | AI #4 |
| 8 box 8 | OPEN-129 | [ ] | **DUPLICATE** | — | same bug as GH1321 W7; fix only in PR #1358 (draft, 18 failing checks) | domainEvents.ts:262-429 @d92565003 | — | AI #4 |
| 9 box 9 | OPEN-130 | [ ] | **OPEN** | — | generalLedgerOver still calls computeGeneralLedger(accounts, entries, from, to, undefined, opening) without homeCurrency (7th arg) | balanceService.ts:420-424; computeReports.ts:390 @d92565003 | code read | AI #4 |
| 10 box 10 | OPEN-131 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | paymentRoutes.ts:359 @d92565003 | code read | AI #4 |
| 11 box 11 | OPEN-132 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it (#1358 hunk only fixes row index) | recordImportService.ts:232 @d92565003 | code read | AI #4 |
| 12 box 12 | OPEN-133 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | euTradeReports.ts:222 @d92565003 | code read | AI #3 |
| 13 box 13 | OPEN-134 | [ ] | **OPEN** | — | checkout.session.completed still overwrites stripeSubscriptionId and grants credits when incoming != current; nothing cancels/flags the old subscription | stripeWebhookRoutes.ts:70-80 @d92565003 | code read | AI #1 |
| 14 box 14 | OPEN-135 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | numberingService.ts:63,94,128-138 @d92565003 | code read | AI #4 |
| 15 box 15 | OPEN-136 | [ ] | **OPEN** | — | runReminders and runDunningReminders still run in Promise.all | reminderService.ts:163 @d92565003 | code read | AI #4 |
| 16 box 16 | OPEN-137 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | deliveryService.ts:183 @d92565003 | code read | AI #4 |
| 17 box 17 | OPEN-138 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it (grid still sets {...l, project: v} only) | TransactionGridShared.tsx:260-261 @d92565003 | code read | AI #6 |
| 18 box 18 | OPEN-139 | [ ] | **OPEN** | — | amount still built from formatCurrency text with non-digits stripped | ExpenseClaims.tsx:174 @d92565003 | code read | AI #6 |
| 19 box 19 | OPEN-140 | [ ] | **DUPLICATE** | — | same bug as GH1317 F4; fix only in PR #1358/#1331 (status !== rejected) | vendorUploadService.ts:119 @d92565003 | — | AI #1 |
| 20 box 20 | OPEN-141 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | statementByEntity.ts:293 @d92565003 | code read | AI #4 |
| 21 box 21 | OPEN-414 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it — also #1316 K2 which was CLOSED "completed" on 2026-12-10 with the box unticked | labelingRoutes.ts:41 @d92565003 | code read | AI #4 |
| 22 box 22 | OPEN-415 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | contactLikeness.ts:36 @d92565003 | code read | AI #1 |
| 23 box 23 | OPEN-416 | [ ] | **OPEN** | — | CreditActionDialog still uses target.currency \|\| 'USD' (33,50,59) | CreditActionDialog.tsx:33-59 @d92565003 | code read | AI #4 |
| 24 box 24 | OPEN-417 | [x] | **DONE** | refuseEstimatedPosting refuses any book whose currency is not exactly USD, incl. unset (ebfde251d, #1287) |  | payRunService.ts:86-91 @d92565003 | code read | AI #4 |
| 25 box 25 | OPEN-418 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | TransactionQueryEngine.ts:359 @d92565003 | code read | AI #4 |
| 26 box 26 | OPEN-419 | [x] | **DONE** | DC2: expressions scale the exact rational to the currency minor unit before the single rounding (#1366, 2c6235a78, merged 93dc279c7) |  | src/lib/amountExpression.ts; TruthEngine.ts @93dc279c7 | t1366: the 12 test files of #1366 re-run on main 93dc279c7: 134/134 pass (dc2-expression-precision); probe on 93dc279c7… | AI #4 |
| 27 box 27 | OPEN-420 | [ ] | **OPEN** | — | Copilot.tsx:76 \|\| 'USD'; FloDraftSteps.tsx:34 currency='USD'; sandboxRoutes.ts:248 : 'USD' | Copilot.tsx:76; FloDraftSteps.tsx:34; sandboxRoutes.ts:248 @d92565003 | code read | AI #6 |
| 28 box 28 | OPEN-421 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | internalSubscribers.ts:250 @d92565003 | code read | AI #4 |
| 29 box 29 | OPEN-422 | [ ] | **PARTIAL** | reversal now uses documentBookCurrency (PR-011) | chequePdf.ts:65 still payment.currency \|\| 'USD' | paymentPosting.ts:91-92 (documentBookCurrency); chequePdf.ts:65 @d92565003 | code read | AI #4 |
| 30 box 30 | OPEN-423 | [x] | **DONE** | auto date order resolves month-first when any second part >12; refuses only truly ambiguous files (a1f8d7316) |  | logsUploadRoutes.ts:219-232 (detectDateOrder: second part >12 → us) @d92565003 | i1316-phase0-hardening M2 pass | AI #4 |
| 31 box 31 | OPEN-028 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | stripeConnectService.ts:405,585 @d92565003 | code read | AI #4 |
| 32 box 32 | OPEN-425 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | retryWithBackoff.ts:90; aiGateway.ts:86 @d92565003 | code read | AI #6 |
| 33 box 33 | OPEN-426 | [x] | **DONE** | same fix as GH1321 W12 (#1340) |  | fieldReencryption.ts (d02d81f8f) @d92565003 | see GH1321-W12 | AI #1 |
| 34 box 34 | OPEN-427 | [x] | **DONE** | every reply incl. 402/503 is now saved under the turn id (completeTurn/saveTurnResult with fitReplyBody) (b1361b199, #1327) | no test asserts a 402/503 refusal is returned by GET …/turn/:turnId | assistantTurnHandler.ts:236-242 (reply saves every status), 267-373 @d92565003 | flo12-turn-idempotency + flo-turn-results pass (size cases) | AI #6 |
| 35 box 35 | OPEN-428 | [ ] | **OPEN** | — | inline date edit still saves only {date}; dueDate not recomputed from terms | InvoiceRecordPage.tsx:371 @d92565003 | code read | AI #6 |
| 36 box 36 | OPEN-429 | [ ] | **OPEN** | — | still p.monthlyUsd * 100 === price.unit_amount; price.currency not checked | subscriptionLifecycleService.ts:51-53 @d92565003 | code read | AI #1 |
| 37 box 37 | OPEN-430 | [ ] | **OBSOLETE** | — | not a bug: foreign-currency withholding becomes a problem → incomplete=true | vendorWithholdingReport.ts:21; taxCharts.ts:95 @d92565003 | code read (confirms owner cross-check) | AI #3 |
| 38 box 38 | OPEN-431 | [ ] | **OPEN** | — | DEFAULT_PAYOUT_CURRENCY = env \|\| 'USD' used when the workspace has no currency | paymentRoutes.ts:201,245 @d92565003 | code read | AI #4 |
| 39 box 39 | OPEN-432 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it (#1358 hunk is cross-request matching, not the merge order) | reconciliationWriteService.ts:338 @d92565003 | code read | AI #4 |
| 40 box 40 | OPEN-433 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it — also #1316 G2 which was CLOSED "completed" on 2026-12-10 with the box unticked | receiptEmailParser.ts:218 @d92565003 | code read | AI #4 |
| 41 box 41 | OPEN-434 | [ ] | **OPEN** | — | file unchanged since filing (2026-12-10T16:07) and no open PR fixes it | receipt-capture.ts:153 @d92565003 | code read | AI #4 |
| 42 box 42 | OPEN-435 | [ ] | **NEEDS OWNER** | — | pin still reads "Independent review of this change requested"; no independent review recorded | authz-reviewed-coverage.json:9193 @d92565003 | code read | Owner |
| 43 box 43 | OPEN-436 | [ ] | **OPEN** | code fix merged (no "Recorded remaining" in src/components) | AI-6.md:99 still [~] "pending independent review and merge" though "Recorded remaining" is gone from src | docs/coordination/AI-6.md:99 @d92565003 | code read | AI #6 |
| 44 box 44 | OPEN-437 | [ ] | **OPEN** | — | still : 'USD' (same as item 27) | sandboxRoutes.ts:248 @d92565003 | code read | AI #6 |
| 45 box 45 | OPEN-438 | [ ] | **OBSOLETE** | — | hardening only: the single throw is the closed-session check; a bad saved copy is caught | src/lib/db/guestDatabase.ts:44-56 @d92565003 | code read (confirms owner cross-check) | AI #6 |

### #1324

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 LC2 | OPEN-025 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #4 |
| 2 TY1 | OPEN-026 | [x] | **DONE** | 2027 1099 rows ($2,100) + missing-year protection; merged #1357 (2026-12-15 04:00); the 14 Dec comment "not merged" is outdated |  | src/lib/tax/us1099Thresholds.ts:54 @66e1ed684 | data-checks (2019/2028/2030/2099), data-quality-checks, ledger-health, us-quarter-journey, audit-ar-1099: 64/64 |  |
| 3 BG1 | OPEN-123 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #4 |
| 4 PY1 | OPEN-124 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #4 |
| 5 PC1 | OPEN-125 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #4 |
| 6 LC1 | OPEN-126 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #4 |
| 7 CSP1 | OPEN-409 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #1 |
| 8 RL1 | OPEN-410 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #1 |
| 9 PL1 | OPEN-411 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #1 |
| 10 US1 | OPEN-412 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #4 |
| 11 XR1 | OPEN-413 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | see issue @66e1ed684 | code unchanged @66e1ed684 | AI #5 |

### #1322

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 RC1 | OPEN-001 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: reconcile → updateTransaction can change status/date/links (reconciliationWriteService.ts:323 only blocks certified/void for non-admins) — 🔴 Critical |  | none on main | AI #1 |
| 2 UF1 | OPEN-020 | [ ] | **OPEN** | — | uniform file defect; cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | src/lib/uniformBooksInput.ts @66e1ed684 | code unchanged | AI #3 |
| 3 UF2 | OPEN-021 | [ ] | **OPEN** | — | uniform file defect; cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | src/lib/uniformBooksInput.ts @66e1ed684 | code unchanged | AI #3 |
| 4 UF3 | OPEN-022 | [ ] | **OPEN** | — | uniform file defect; cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | src/lib/uniformBooksInput.ts @66e1ed684 | code unchanged | AI #3 |
| 5 DR1 | OPEN-023 | [x] | **DONE** | document.remove restricted to file rows (#1364 a4dd37a76) |  | src/server/commands (document.remove) @66e1ed684 | dr1-document-remove-files-only |  |
| 6 AS1 | OPEN-024 | [ ] | **OPEN** | — | record.save asset fields; cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR (PR #1358 plainRecordGuards hunk covers items only) | src/server/commands/plainRecordGuards.ts @66e1ed684 | code read | AI #1 |
| 7 RC2 | OPEN-119 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: BR-05 check is in-request only |  | none on main | AI #1 |
| 8 IT1 | OPEN-120 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: itemType change allowed with stock on hand |  | none on main | AI #1 |
| 9 EM1 | OPEN-121 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: employee.update lets bookkeepers/API keys change bank and pay fields; no validation |  | none on main | AI #1 |
| 10 CA1 | OPEN-122 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: chartaccount.register open to bookkeepers and skips create checks |  | none on main | AI #1 |
| 11 PR1 | OPEN-405 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: unitCostMicroCents not locked |  | none on main | AI #1 |
| 12 DS1 | OPEN-406 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: drop-ship PO currency \|\| 'USD' |  | none on main | AI #1 |
| 13 RC3 | OPEN-407 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: reconciliationWriteService.ts:242 \|\| 'USD' |  | none on main | AI #1 |
| 14 MT1 | OPEN-408 | [ ] | **OPEN** | — | mt940Parser unchanged; latent (no caller) | src/lib/mt940Parser.ts @66e1ed684 | code unchanged | AI #4 |
| 15 BU1 | OPEN-552 | [x] | **DONE** | journal.batchupdate keeps invoice posting lineage (#1355 989a1e945) |  | src/server/services/ledgerBatchUpdate.ts:53-60,160-166 (metadata not in the batch allowlist; posting links rechecked) | 27/27 pass on 93dc279c7 with PG (security-pr029-batch-lineage-postgres, qt1-monthly-api-quota{,-pg}, qt1-journal-create… |  |
| 16 DC1 | OPEN-553 | [x] | **DONE** | TruthEngine applies the shared AF-011 decimal-comma rule per numeric literal before removing grouping commas (#1366, f5c3e1af7, merged 93dc279c7) |  | src/modules/integrity/TruthEngine.ts; src/lib/moneyFormat.ts @93dc279c7 | t1366: the 12 test files of #1366 re-run on main 93dc279c7: 134/134 pass; probe on 93dc279c7: EUR '12,50'→1250, '1.234,… | AI #4 |
| 17 QT1 | OPEN-554 | [x] | **DONE** | monthly quota meters manual journals via an in-transaction counter (#1340) |  | src/server/middleware/planCapacity.ts (quotaMeters counter in the command transaction); src/server/db/pg/commandStage.ts | 27/27 pass on 93dc279c7 with PG (security-pr029-batch-lineage-postgres, qt1-monthly-api-quota{,-pg}, qt1-journal-create… |  |
| 18 RV1 | OPEN-555 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | journalReverse.ts / journalIntercompany.ts @66e1ed684 | code unchanged | AI #1 |
| 19 RV2 | OPEN-556 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | journalReverse.ts / journalIntercompany.ts @66e1ed684 | code unchanged | AI #1 |
| 20 IC1 | OPEN-557 | [ ] | **OPEN** | — | cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | journalReverse.ts / journalIntercompany.ts @66e1ed684 | code unchanged | AI #1 |
| 21 MB1 | OPEN-558 | [x] | **DONE** | MEMBER_ADDED audited once in the same transaction (#1340) |  | src/server/commands/workspaceApi.ts:43-50 @66e1ed684 | workspace-api-commands "MB1" 7/7 |  |

### #1321

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 W1 | OPEN-016 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: Stripe connections verified with the per-connection secret named in the URL (inboundWebhookGateway.ts) |  | none on main | AI #1 |
| 2 W2 | OPEN-017 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: recordImportService.ts:186 input.rows[r.row - 1] (off by one) |  | none on main | AI #5 |
| 3 W3 | OPEN-018 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: allocationId('payment', p.id, p.id, a.documentId) has no allocation index (allocationBackfillService.ts:226) |  | none on main | AI #1 |
| 4 W4 | OPEN-019 | [ ] | **OPEN** | — | euTradeReports.ts:107 doc.exchangeRate \|\| 1; cited files unchanged since the line-level repro (git log --since 2026-12-10 empty) and no open PR | src/lib/tax/euTradeReports.ts:107 @66e1ed684 | code read | AI #3 |
| 5 W5 | OPEN-115 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: commandIngestion.ts unchanged since repro |  | none on main | AI #5 |
| 6 W6 | OPEN-116 | [ ] | **OPEN** | — | emailAfterSave recomputed on every attempt from the re-read previousInvoice (useEntityOperations.ts:511), so a retry after a committed first try never e-mails | src/hooks/useEntityOperations.ts:511,591 @66e1ed684 | code read @66e1ed684 | AI #6 |
| 7 W7 | OPEN-117 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: envelope has no currency (domainEvents.ts unchanged since repro) |  | none on main | AI #1 |
| 8 W8 | OPEN-118 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: outcomeViewer evaluates every invoice/bill status (no status filter at :445/:556) |  | none on main | AI #3 |
| 9 W9 | OPEN-400 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main still has the defect: receiptBillLinkage.ts:174 skips every 'document' row, deposits included |  | none on main | AI #1 |
| 10 W10 | OPEN-401 | [ ] | **OPEN** | — | externalDataRoutes.ts:140 still maps /not found/ to "Workspace not found" 404; fix only in PR #1358 (draft, "DO NOT MERGE", CI 18 failing); the 10 Dec comment saying "already fixed" is wrong | src/server/routes/externalDataRoutes.ts:140 @66e1ed684 | code read | AI #1 |
| 11 W11 | OPEN-402 | [x] | **DONE** | 200/day cap reserved inside store.runTransaction before the lookup (#1340 d02d81f8f) |  | src/server/services/usTaxLive.ts:129-148 @66e1ed684 | w11-daily-usage-limit (in #1337 set) |  |
| 12 W12 | OPEN-403 | [x] | **DONE** | mismatch → concurrent only; commit failure → failed only |  | src/server/services/fieldReencryption.ts:110-125 @66e1ed684 | security-sec0-keyring-rotation |  |
| 13 W13 | OPEN-404 | [ ] | **OPEN** | — | manifest default 5.5 (percent) still fed to summarizeLeaseSchedule, which takes a fraction; PR #1358 (draft, "DO NOT MERGE", CI 18 failing) adds only a comment; the 10 Dec "already fixed" claim is wrong | src/domain/accounting/verticalSchedules.ts:62-73 @66e1ed684 | code read | AI #3 |

### #1319

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 box 1 | OPEN-514 | [x] | **DONE** | BankFeedImport sends dateOrder; detectDateOrder (a1f8d7316) |  | logsUploadRoutes.ts:219-232 @d92565003 | i1316-phase0-hardening M2 pass | AI #3 |
| 2 box 2 | OPEN-515 | [x] | **DONE** | exact FIELD_ENCRYPTION_KEY_V<N> names only (a1f8d7316) |  | encryptionKeyring.ts @d92565003 | i1316-phase0-hardening L4 pass | AI #3 |
| 3 box 3 | OPEN-516 | [x] | **DONE** | dedupe keyed on the signed body only (a1f8d7316) |  | inboundWebhookGateway.ts @d92565003 | i1316-phase0-hardening L2 pass | AI #3 |
| 4 box 4 | OPEN-517 | [x] | **DONE** | Gmail callbackUrl limited to this app; localhost refused in production (#1328) |  | gmailComposioService.ts @d92565003 | i1316-phase0-hardening L5 pass | AI #3 |
| 5 box 5 | OPEN-518 | [ ] | **OPEN** | — | no consolidation.postEliminations command; docs say verify does not post | src/server/commands/consolidation.ts; docs/MULTI_ENTITY_INTERCOMPANY.md @d92565003 | grep: no postEliminations in src | AI #4 |
| 6 box 6 | OPEN-519 | [ ] | **OPEN** | — | consolidation still uses only caller-passed exchangeRates; no freeFxRates fetch/quarantine | docs/MULTI_ENTITY_INTERCOMPANY.md:69-74 @d92565003 | grep | AI #4 |
| 7 box 7 | OPEN-520 | [x] | **DONE** | documented in docs/MULTI_ENTITY_INTERCOMPANY.md with guard test (#1330) |  | docs/MULTI_ENTITY_INTERCOMPANY.md @d92565003 | journal-intercompany-command (not re-run) | AI #3 |
| 8 box 8 | OPEN-521 | [ ] | **PARTIAL** | Entity profiles settings page (legal name, tax IDs, address, logo) per books and per label value, registered in registry.tsx:642 | no parent-company / group relation field; 15-entity manageability not shown | src/lib/entityProfiles.ts:43-60; EntityProfileSettings.tsx @d92565003 | code read | AI #3 |
| 9 box 9 | OPEN-522 | [x] | **DONE** | (a) labels/world values are created in Settings and shown on entries; (b) TaxProfilesSettings attaches a tax profile per label value; (c) LabelRoles.tsx sets informational/attributed/self-balancing per label (owners/acc… |  | src/components/platform/settings/LabelRoles.tsx:1-30; TaxProfilesSettings.tsx | tnv: 57/57 (dim3-label-roles, c55-c44-c59-tax-returns-by-registration, aup01-branding-profiles, entity-branding, brandi… | AI #3 |
| 10 box 10 | OPEN-523 | [x] | **DONE** | Consolidation screen (registry 'consolidation') lists each company's statement (summary.worldStatements) and the 'Intercompany Eliminations' total, plus the Due From/Due To matched pairs | no dedicated render test (only action-buttons) | src/components/finance/Consolidation.tsx:26,59,91,104-108,145; src/config/registry.tsx:105,727 | code read | AI #3 |
| 11 box 11 | OPEN-524 | [ ] | **PARTIAL** | works: a world value's saved profile (place + sales-tax registration) becomes the seller; resolve-line-tax.test resolves a Texas seller from label world:tx | "document the steps" not done — only one line in EXTENDING_TAX_BANKS_INTEGRATIONS.md:27 | src/lib/tax/profile.ts resolveSellerProfile; resolveLineTax.ts | tnv: 57/57 (dim3-label-roles, c55-c44-c59-tax-returns-by-registration, aup01-branding-profiles, entity-branding, brandi… | AI #3 |
| 12 box 12 | OPEN-525 | [x] | **DONE** | composeFacts composes facts from every dimension with inheritance and conflict handling; productTaxabilityPack conditions on productCategory |  | src/lib/rules/packs/productTaxabilityPack.ts:44; rule-graph.test.ts:44-96 | tnv: 57/57 (dim3-label-roles, c55-c44-c59-tax-returns-by-registration, aup01-branding-profiles, entity-branding, brandi… | AI #3 |
| 13 box 13 | OPEN-526 | [x] | **DONE** | buildReturnsByRegistration computes one return per registration in force (IL VAT + US sales tax), keeps line-level seller labels, multi-registration summary | separate-3-world-values fixture not present (2 registrations tested) | src/lib/tax/returnsByRegistration.ts | tnv: 57/57 (dim3-label-roles, c55-c44-c59-tax-returns-by-registration, aup01-branding-profiles, entity-branding, brandi… | AI #3 |
| 14 box 14 | OPEN-527 | [ ] | **OPEN** | — | no world-elimination command and no doc explaining why self-balancing closes the gap | grep: none @d92565003 | — | AI #3 |
| 15 box 15 | OPEN-528 | [ ] | **OPEN** | — | no blueprint creates axes, label values, tax profiles, facts or rules; only projectTemplates and the AI custom blueprint UI exist | src/lib/projectTemplates.ts; src/components/platform/settings/BlueprintSettings.tsx | grep: no dimension/tax-profile writes in blueprint code | AI #3 |
| 16 box 16 | OPEN-529 | [x] | **DONE** | branding per workspace and per label/entity (BrandingProfilesSettings) reaches invoice PDFs (pdfService labelBranding), document emails (documentEmailService:25,166) and the customer portal page |  | pdfService.ts; documentEmailService.ts:25,166; CustomerPortalPage.tsx; brandingService.ts | tnv: 57/57 (dim3-label-roles, c55-c44-c59-tax-returns-by-registration, aup01-branding-profiles, entity-branding, brandi… | AI #3 |
| 17 box 17 | OPEN-530 | [ ] | **OPEN** | — | customerPortalRoutes has no world/dimension filter; a world-A customer is not restricted from world-B invoices by label | src/server/routes/customerPortalRoutes.ts (no world/dimension reference) @d92565003 | grep | AI #1 |
| 18 box 18 | OPEN-531 | [ ] | **NEEDS OWNER** | — | owner must choose the reseller metering unit before anything is built | billingRoutes.ts (platform billing only) @d92565003 | — | Owner |
| 19 box 19 | OPEN-532 | [ ] | **OPEN** | — | no server code imports onboardingEmails; tracked by #1223 (OPEN) | src/lib/onboardingEmails.ts @d92565003 | grep src/server: none | AI #5 |
| 20 box 20 | OPEN-533 | [ ] | **PARTIAL** | workspace.create, workspace.dimensionnode and workspace.dimensionaxes declare apiKeyScope 'write:workspaces' | workspace-tax-profile write by API key not confirmed; no end-to-end provisioning proof | bootstrap.ts:106; dimensions.ts:240,297 @d92565003 | code read | AI #1 |
| 21 box 21 | OPEN-534 | [ ] | **OPEN** | — | contract not published as a partner/plugin API doc (only ROADMAP mentions it) | src/extensions/contract.ts @d92565003 | grep docs | AI #3 |
| 22 box 22 | OPEN-535 | [ ] | **PARTIAL** | custom fields can be defined (customFields.ts, CustomFieldsSettings with showOnSales/showOnExpenses) | no invoice, bill, journal, customer or vendor screen renders them: only the settings page imports src/lib/customFields | src/lib/customFields.ts; CustomFieldsSettings.tsx | tnv: 57/57 (dim3-label-roles, c55-c44-c59-tax-returns-by-registration, aup01-branding-profiles, entity-branding, brandi… | AI #3 |
| 23 box 23 | OPEN-536 | [ ] | **PARTIAL** | any number of axes with informational/attributed/self-balancing roles (dimensions.ts, LabelRoles UI, dim3 test) | not documented as the first reseller customization with a worked example (no such doc) | src/server/commands/dimensions.ts; LabelRoles.tsx | tnv: 57/57 (dim3-label-roles, c55-c44-c59-tax-returns-by-registration, aup01-branding-profiles, entity-branding, brandi… | AI #3 |
| 24 box 24 | OPEN-537 | [ ] | **OPEN** | — | no enforceOnPost flag anywhere in src | grep enforceOnPost: none @d92565003 | — | AI #3 |
| 25 box 25 | OPEN-538 | [x] | **DONE** | docs/EXTENDING_TAX_BANKS_INTEGRATIONS.md §1 (#1330) |  | docs/EXTENDING_TAX_BANKS_INTEGRATIONS.md @d92565003 | t1319: 60/60 pass (assistant-field-policy, assistant-live-privacy, audit-chain-truthful-status, group-close-status, i13… | AI #3 |
| 26 box 26 | OPEN-539 | [x] | **DONE** | same guide §2 (#1330) |  | docs/EXTENDING_TAX_BANKS_INTEGRATIONS.md @d92565003 | t1319: 60/60 pass (assistant-field-policy, assistant-live-privacy, audit-chain-truthful-status, group-close-status, i13… | AI #3 |
| 27 box 27 | OPEN-540 | [x] | **DONE** | same guide §3 (#1330) |  | docs/EXTENDING_TAX_BANKS_INTEGRATIONS.md @d92565003 | t1319: 60/60 pass (assistant-field-policy, assistant-live-privacy, audit-chain-truthful-status, group-close-status, i13… | AI #3 |
| 28 box 28 | OPEN-541 | [ ] | **PARTIAL** | rls.test.sql cited in docs/SECURITY_CONTROLS.md | no seller-facing security sheet exists | docs/SECURITY_CONTROLS.md @d92565003 | grep | AI #3 |
| 29 box 29 | OPEN-542 | [x] | **DONE** | audit chain shown as tamper evidence with full server check (#1346 d4a3e506d) |  | d4a3e506d @d92565003 | t1319: 60/60 pass (assistant-field-policy, assistant-live-privacy, audit-chain-truthful-status, group-close-status, i13… | AI #3 |
| 30 box 30 | OPEN-543 | [x] | **DONE** | Month-End Close shows per-company close state (#1346) |  | d4a3e506d @d92565003 | t1319: 60/60 pass (assistant-field-policy, assistant-live-privacy, audit-chain-truthful-status, group-close-status, i13… | AI #3 |
| 31 box 31 | OPEN-544 | [x] | **DONE** | retry wording + key fixed (#1328, a1f8d7316) |  | runCommand.ts; useCommand.ts @d92565003 | i1316-phase0-hardening pass | AI #3 |
| 32 box 32 | OPEN-545 | [x] | **DONE** | Reports → Rule outcomes + per-line trail on invoice/bill pages (8fd48b184) |  | 8fd48b184 @d92565003 | t1319: 60/60 pass (assistant-field-policy, assistant-live-privacy, audit-chain-truthful-status, group-close-status, i13… | AI #3 |
| 33 box 33 | OPEN-546 | [~] | **PARTIAL** | denylist fixed: hidden-field oracle closed, IDs/DOB/withholding hidden, fail-closed field classification test (#1330) | #1029 still open (member-level vendor rows via RLS, free text); per-world scoping not done | #1330; assistant field policy @d92565003 | t1319: 60/60 pass (assistant-field-policy, assistant-live-privacy, audit-chain-truthful-status, group-close-status, i13… | AI #1 |
| 34 box 34 | OPEN-547 | [x] | **DONE** | versioned keys: adopting FIELD_ENCRYPTION_KEY_V<N> stamps enc:vN: and keeps legacy blobs readable; fieldReencryption service; L4 exact key names (#1328) |  | src/server/services/fieldReencryption.ts; encryptionKeyring.ts | tnv: 57/57 (dim3-label-roles, c55-c44-c59-tax-returns-by-registration, aup01-branding-profiles, entity-branding, brandi… | AI #1 |
| 35 box 35 | OPEN-548 | [ ] | **OPEN** | — | no measurement of auto-match/auto-categorize share exists | grep: none @d92565003 | — | AI #3 |
| 36 box 36 | OPEN-549 | [x] | **DONE** | LIVE: hosted project sbxxbbscuwmlkvcvkbxi history lists dimension_nodes_consignment, workspace_entity_profiles, vendor_portal_links_and_uploads (applied 2026-12-10T18:54) | NEW FINDING: the four assistant_turn_* migrations (#1327, 20261210100000-130000) are NOT on the hosted DB (no turnExecutions table) | Supabase list_migrations + schema probe 2026-12-15 @d92565003 | live read-only query | AI #1 |
| 37 box 37 | OPEN-550 | [x] | **DONE** | checked 10 Dec; L6 owner confirmation tracked as GH1316-L6 |  | server-bundle-boundary.test.ts @d92565003 | — | AI #3 |
| 38 box 38 | OPEN-551 | [x] | **DONE** | #887 CLOSED 2026-12-10T18:47Z |  | gh issue view 887 @d92565003 | — | AI #3 |

### #1317

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 F1 | OPEN-015 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) adds 1 Jan and day-after-validTo | main: factChangeDates still starts with {31 Dec} only | src/lib/tax/entityFilings.ts:46-56 @66e1ed684 | none on main | AI #1 |
| 2 F2 | OPEN-111 | [ ] | **OPEN** | — | result/percent/remaining still use salesCents only; undecidedCents ignored; not in PR #1358 | src/lib/registrationThresholdWatch.ts:366-370 @66e1ed684 | code read | AI #3 |
| 3 F3 | OPEN-112 | [ ] | **OPEN** | — | entity.split("+") unchanged; not in PR #1358 | src/lib/tax/entityFilings.ts:31; EntityFilingsCalendarView.tsx:67 @66e1ed684 | code read | AI #3 |
| 4 F4 | OPEN-113 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) (skip rejected rows in dedupe) | main: duplicate match ignores status | src/server/services/vendorUploadService.ts:116-120 @66e1ed684 | none on main | AI #1 |
| 5 F5 | OPEN-114 | [ ] | **OPEN** | — | reportRoutes.ts:76 still maps /not.found/i to "Workspace not found"; also :362, :380; not in PR #1358 | src/server/routes/reportRoutes.ts:76,362,380 @66e1ed684 | code read | AI #1 |
| 6 N1 | OPEN-398 | [ ] | **IN PROGRESS** | fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) (stores safeUploadName, strips bidi controls) | main: fileName = raw body.fileName; inbox downloads it | vendorUploadService.ts:160; VendorUploadsInbox.tsx:69 @66e1ed684 | none on main | AI #1 |
| 7 N2 | OPEN-399 | [ ] | **IN PROGRESS** | notification fix in PR #1358 (draft, "DO NOT MERGE", CI 18 failing) | main: notificationService.ts:97 passes ""; alerts.ts:44 passes "" → formatMoney "USD" (moneyFormat.ts:79); the PR does not touch the alert path | src/server/services/notificationService.ts:97; src/server/commands/alerts.ts:44 @66e1ed684 | code read | AI #1 |

### #1081

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 box 1 | OPEN-012 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-034) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 2 box 2 | OPEN-013 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-035) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 3 box 3 | OPEN-014 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-057) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 4 box 4 | OPEN-090 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-001) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 5 box 5 | OPEN-091 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-013) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 6 box 6 | OPEN-092 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-015) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 7 box 7 | OPEN-093 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-025) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 8 box 8 | OPEN-094 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-026) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 9 box 9 | OPEN-095 | [x] | **DONE** | metadata removed from batch allowlist (#1355 989a1e945) |  | ledgerBatchUpdate.ts:53-60 @d92565003 | 27/27 pass on 93dc279c7 with PG (security-pr029-batch-lineage-postgres, qt1-monthly-api-quota{,-pg}, qt1-journal-create… | AI #4 |
| 10 box 10 | OPEN-096 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-038) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 11 box 11 | OPEN-097 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-039) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 12 box 12 | OPEN-098 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-043) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 13 box 13 | OPEN-099 | [x] | **DONE** | fixed in #1355 per box; documentEmailService changed in 989a1e945 |  | documentEmailService.ts (989a1e945) @d92565003 | not re-run individually | AI #4 |
| 14 box 14 | OPEN-100 | [x] | **DONE** | same fix as GH1322 DC1 (#1366, f5c3e1af7, merged 93dc279c7) |  | src/modules/integrity/TruthEngine.ts @93dc279c7 | t1366: the 12 test files of #1366 re-run on main 93dc279c7: 134/134 pass; probe on 93dc279c7: EUR '12,50'→1250, '1.234,… | AI #4 |
| 15 box 15 | OPEN-101 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-048) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 16 box 16 | OPEN-102 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-049) @d92565003 | probe: 1099-NEC threshold 2025 $600, 2026 $2,000 | AI #4 |
| 17 box 17 | OPEN-103 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-050) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 18 box 18 | OPEN-104 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-051) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 19 box 19 | OPEN-105 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-052) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 20 box 20 | OPEN-106 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-054) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 21 box 21 | OPEN-107 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-056) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 22 box 22 | OPEN-108 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-058) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 23 box 23 | OPEN-109 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-060) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 24 box 24 | OPEN-110 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-061) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 25 box 25 | OPEN-358 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-002) @d92565003 | probe: nexusThreshold AK/LA/ME/WY 2026 → no transaction test | AI #4 |
| 26 box 26 | OPEN-359 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-023) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 27 box 27 | OPEN-360 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-036) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 28 box 28 | OPEN-361 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-041) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 29 box 29 | OPEN-362 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-045) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 30 box 30 | OPEN-363 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-053) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 31 box 31 | OPEN-364 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-062) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 32 box 32 | OPEN-365 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-063) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 33 box 33 | OPEN-366 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-064) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 34 box 34 | OPEN-367 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-065) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 35 box 35 | OPEN-368 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-003) @d92565003 | probe: IN 2023 → 200 txns, 2024 → none | AI #4 |
| 36 box 36 | OPEN-369 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-004) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 37 box 37 | OPEN-370 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-005) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 38 box 38 | OPEN-371 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-006) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 39 box 39 | OPEN-372 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-007) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 40 box 40 | OPEN-373 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-008) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 41 box 41 | OPEN-374 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-009) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 42 box 42 | OPEN-375 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-010) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 43 box 43 | OPEN-376 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-012) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 44 box 44 | OPEN-377 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-014) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 45 box 45 | OPEN-378 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-016) @d92565003 | probe: ::ffff:127.0.0.1, ::ffff:7f00:1, 64:ff9b::a00:1 all private | AI #4 |
| 46 box 46 | OPEN-379 | [x] | **DONE** | quota now counts per month by the documented meter (#1340, verified by AI #1 on a4dd37a) |  | planCapacity.ts (#1340) @d92565003 | w11/quota tests in #1340 (pass1) | AI #4 |
| 47 box 47 | OPEN-380 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-018) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 48 box 48 | OPEN-381 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-019) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 49 box 49 | OPEN-382 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-020) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 50 box 50 | OPEN-383 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-021) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 51 box 51 | OPEN-384 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-022) @d92565003 | probe: fiscalYearStart('2025-02-28') = 2024-03-01 | AI #4 |
| 52 box 52 | OPEN-385 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-024) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 53 box 53 | OPEN-386 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-027) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 54 box 54 | OPEN-387 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-028) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 55 box 55 | OPEN-388 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-030) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 56 box 56 | OPEN-389 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-031) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 57 box 57 | OPEN-390 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-032) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 58 box 58 | OPEN-391 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-033) @d92565003 | i1316-phase0-hardening M2 pass | AI #4 |
| 59 box 59 | OPEN-392 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-037) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 60 box 60 | OPEN-393 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-040) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 61 box 61 | OPEN-394 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-042) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 62 box 62 | OPEN-395 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-047) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 63 box 63 | OPEN-396 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-055) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 64 box 64 | OPEN-397 | [x] | **DONE** | fixed in #1094 (c98dfb9cb, merged 2026-12-01) per box |  | #1094 c98dfb9cb (PR-059) @d92565003 | t1081: all 28 test files added/changed by #1094 re-run on main: 262/262 pass | AI #4 |
| 65 box 65 | OPEN-505 | [~] | **PARTIAL** | #1094 fixed the USD/1 reversal fallback inside paymentPosting.ts (PR-011 comment at :91) | postPaymentLedger still exists and is exported via LedgerPostService.postPaymentLedger; no production caller (only eg2-client-void-retired test) — the dead code was not removed | src/services/ledgerPost/paymentPosting.ts:23; LedgerPostService.ts:5,22 @d92565003 | grep callers | AI #4 |
| 66 box 66 | OPEN-506 | [x] | **DONE** | scanner + ratchet exist (scripts/currency-reporter.mjs, currency-baseline.json, npm run currency:scan) |  | scripts/currency-*.{ts,mjs}; currency-baseline.json @d92565003 | currency:scan ran: total 838 (+39 marked) | AI #4 |
| 67 box 67 | OPEN-507 | [x] | **DONE** | JPY/KWD test runs exist (#1086/#1091) |  | src/tests (JPY/KWD fixtures) @d92565003 | agent7 export JPY/KWD test exists | AI #4 |
| 68 box 68 | OPEN-508 | [~] | **PARTIAL** | baseline lowered from 1,186 to 838 counted places (usd-fallback 101/219, no-currency 7/284, fixed-hundred 91/69, to-fixed-2 49/18) | npm run currency:scan on 93dc279c7 still counts 838 places (was 1,186); not 0 yet, so the box is still in progress | currency-baseline.json; npm run currency:scan @ main @d92565003 | currency:scan run 2026-12-15 | AI #4 |
| 69 box 69 | OPEN-509 | [ ] | **OPEN** | — | money helper signatures still take an optional currency | src/lib/utils (formatCurrency etc.) @d92565003 | — | AI #4 |
| 70 CUR-1 | OPEN-510 | [~] | **PARTIAL** | lineAmount/toHomeMinor accept homeCurrency and some callers pass it (#1083/#1086) | toHomeMinor still falls back to DOCUMENT_HOME_CURRENCY='USD' (txFilters.ts:109,121,154); 189 of 259 lineAmount call sites pass no homeCurrency. #1366 (CUR-1a–d) fixed project, snapshot, label-scope, pivot and budget con… | src/lib/txFilters.ts:104-154 @93dc279c7 | grep call sites @93dc279c7; t1366: the 12 test files of #1366 re-run on main 93dc279c7: 134/134 pass | AI #4 |
| 71 CUR-2 | OPEN-511 | [x] | **DONE** | quick entry no longer hangs under non-USD books |  | magic-entry-lines.test.tsx @d92565003 | magic-entry-lines 20/20 pass | AI #4 |

### #1067

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 box 1 | OPEN-480 | [~] | **PARTIAL** | switch "Remember conversations across sessions" OFF by default, cost explanation with token estimate, export and delete (FloMemorySettings.tsx; assistant.setmemory/forgetmemory) | "actual usage thereafter" is not shown (the turn returns memory.historyTokens, assistantTurnHandler.ts:394, but no screen displays it); "inspect" exists only as a JSON download, no in-app view | src/components/intelligence/FloMemorySettings.tsx:64-90; src/server/commands/floMemory.ts @66e1ed684 | flo-memory, flo-memory-store (PG), flo-memory-turn, flo-memory-ui, us-tax-service: 28/28 pass | AI #6 |
| 2 box 2 | OPEN-481 | [x] | **DONE** | every query keyed by workspace_id + user_id; 365-day retention applied before each read; redactSecrets before storage; writes are registered commands (role check, audit) |  | src/server/services/conversationStore.ts:9,38,80; conversationMemory.ts:45 @66e1ed684 | flo-memory, flo-memory-store (PG), flo-memory-turn, flo-memory-ui, us-tax-service: 28/28 pass |  |
| 3 box 3 | OPEN-482 | [x] | **DONE** | ordered originals with seq/created_at/version/provenance kept apart from read-time summaries; history fenced "not permission" | task-level resume is item 4 | conversationStore.ts:100-105; conversationMemory.ts:203 @66e1ed684 | flo-memory, flo-memory-store (PG), flo-memory-turn, flo-memory-ui, us-tax-service: 28/28 pass |  |
| 4 box 4 | OPEN-483 | [ ] | **PARTIAL** | yesterday's messages return in context, fenced; memory never authorizes (every change needs a new proposal) | no selection of one task's messages, no stored sandbox proposal IDs, no re-check of proposal validity/expiry | conversationMemory.ts:203; assistantTurnHandler.ts:249-259 @66e1ed684 | flo-memory-turn | AI #6 |
| 5 box 5 | OPEN-484 | [x] | **DONE** | memory off: no history read, nothing saved; viewers use the same path |  | assistantTurnHandler.ts:249-259,387 @66e1ed684 | flo-memory, flo-memory-store (PG), flo-memory-turn, flo-memory-ui, us-tax-service: 28/28 pass |  |
| 6 box 6 | OPEN-485 | [x] | **DONE** | 1/7/30 days or 8k/16k/32k tokens, whichever first; defaults 1 day / 16k |  | conversationMemory.ts planContext; COMPRESS_DAYS/BUDGET_TOKENS @66e1ed684 | flo-memory: "8k / 16k / 32k budgets", "history older than the chosen days" |  |
| 7 box 7 | OPEN-486 | [x] | **DONE** | TypeScript port: countTokens, dedupe, extractFacts, summarize, planContext, renderHistory |  | src/server/services/conversationMemory.ts @66e1ed684 | flo-memory |  |
| 8 box 8 | OPEN-487 | [~] | **PARTIAL** | compact fact-keeping summary; originals kept; summary fenced as untrusted history | no on-demand retrieval of relevant original messages by Flo (omitted ones are only listed as "#N … kept in storage") | conversationMemory.ts:141,207 @66e1ed684 | flo-memory | AI #6 |
| 9 box 9 | OPEN-488 | [x] | **DONE** | omitted messages listed and kept word for word; export returns them with version and provenance |  | conversationMemory.ts:150-189; conversationStore.ts exportMessages @66e1ed684 | flo-memory: "nothing is silently dropped" |  |
| 10 box 10 | OPEN-489 | [x] | **DONE** | KEEP_RECENT newest verbatim; compaction computed at read time (idempotent, no AI cost); concurrent appends safe (#1126) |  | conversationMemory.ts; conversationStore.ts appendMessages @66e1ed684 | flo-memory: "planned quickly"; #1126 |  |
| 11 box 11 | OPEN-490 | [ ] | **PARTIAL** | assertions for numbers/entities, the "$500 → $50" correction, cross-day age, per-workspace isolation, deletion, 8k/16k/32k, injection fenced | no cost measurement against stateless Flo | src/tests/flo-memory.test.ts:44-96; flo-memory-store.test.ts @66e1ed684 | flo-memory, flo-memory-store (PG), flo-memory-turn, flo-memory-ui, us-tax-service: 28/28 pass | AI #6 |
| 12 box 12 | OPEN-491 | [x] | **DONE** | invoice route, Flo live tool and Flo sandbox tool all call usTaxLive.lookupUsSalesTaxFor; one external_api_cache |  | externalDataRoutes.ts:121,143; sandboxRoutes.ts:241; usTaxLive.ts:93 @66e1ed684 | us-tax-service |  |
| 13 box 13 | OPEN-492 | [x] | **DONE** | cache → keyless free → paid within budget |  | usTaxService.ts:113-176 @66e1ed684 | us-tax-service: cache hit, free success, 422→paid, 429→paid |  |
| 14 box 14 | OPEN-493 | [x] | **DONE** | free-tier pause on 429 with Retry-After, coalescing, per-person daily limit, paid budget |  | usTaxService.ts; usTaxLive.ts:23,79-93 @66e1ed684 | us-tax-service: coalescing; w11-daily-usage-limit |  |
| 15 box 15 | OPEN-494 | [x] | **DONE** | 422 ADDRESS_NEEDS_CONFIRMATION falls to paid; 400 and 422 UNSUPPORTED_STATE never spend |  | usTaxService.ts:150-152 @66e1ed684 | us-tax-service: "never retried on the paid key" |  |
| 16 box 16 | OPEN-495 | [x] | **DONE** | PAID_LOOKUP_COST_USD = 1.95/1000; Retry-After honoured |  | usTaxService.ts:12 @66e1ed684 | us-tax-service |  |
| 17 box 17 | OPEN-496 | [~] | **PARTIAL** | parser keeps state (checked against the request), match, jurisdictions (uncertain refused), locationCode, parts[].code/ids, source, query date, taxability status/rate; component sum checked | not parsed: alternatives, reporting, taxability treatment, citations, conditions | src/server/services/usTaxService.ts:66-99 @66e1ed684 | us-tax-service: conflicting state / uncertain / parts that do not add up | AI #4 |
| 18 box 18 | OPEN-497 | [x] | **DONE** | item code taxability used only when determinate; conditional/not_researched go to review |  | usTaxService.ts:85-92 @66e1ed684 | us-tax-service: "taxability by item code" |  |
| 19 box 19 | OPEN-498 | [~] | **PARTIAL** | read-only lookup_us_sales_tax with validated input and tenant-scoped customer resolution (customerTaxAddress.lookupUsSalesTaxForTool) | the last sentence (keep the full jurisdiction breakdown on invoices; no percentage-only tax-code match) is not done — resolveLineTax.ts:173 still matches by rate; tracked as item 20 | customerTaxAddress.ts:90; assistantToolDefinitions.ts @66e1ed684 | us-tax-service: "input is validated" | AI #4 |
| 20 box 20 | — | [ ] | **PARTIAL** | the custom-rate path keeps the provider's named parts (metadata.customTaxParts → customRateCode) instead of one generic "Tax" | taxChoiceFor still picks a saved tax code by effective percentage alone (resolveLineTax.ts:173), so a code for another locality with the same rate is chosen; source and jurisdiction IDs are not saved on lines | src/components/sales/InvoiceModal.tsx:479; src/lib/taxCodes.ts:158-165; src/lib/tax/resolveLineTax.ts:166-175 @66e1ed684 | none for the percentage match | AI #4 |
| 21 box 21 | OPEN-499 | [x] | **DONE** | only usable answers cached; TTL 365 days for a past date, 7 for today; one key for free and paid; no secret in the key |  | usTaxLive.ts:29-42; usTaxService.ts:53 @66e1ed684 | us-tax-service: "cache key holds no key" |  |
| 22 box 22 | OPEN-500 | [x] | **DONE** | route cache/free/paid and refusal reason returned; paid calls counted with costUsd; paid budget from the environment (0 = off) |  | usTaxService.ts:17,128-176; usTaxLive.ts:49-53 @66e1ed684 | us-tax-service: "paid budget reads the environment" |  |
| 23 box 23 | OPEN-501 | [x] | **DONE** | delivered as the four steps: 124015411 (1), bcbdeed34 (2), 53bcbac94 (3-4), d25f53322 (#1069); invoice jurisdiction part tracked at item 20 |  | git history @66e1ed684 |  |  |
| 24 box 24 | OPEN-502 | [~] | **PARTIAL** | 15 mocked-provider tests incl. cache, free, 422→paid, 429→paid, no credit, conflicts, taxability, coalescing; daily egress limit in w11-daily-usage-limit | no PII-masking test | src/tests/us-tax-service.test.ts; w11-daily-usage-limit.test.ts @66e1ed684 | us-tax-service 13/13 | AI #4 |
| 25 box 25 | OPEN-503 | [ ] | **PARTIAL** | turn tests memory OFF/ON, per-workspace/person isolation, injection fenced, tax input validation | no tests for expired sandbox proposals (feature missing, item 4), credits, replay; no full sample-books integration run | flo-memory-turn, flo-memory-store, us-tax-service @66e1ed684 | flo-memory, flo-memory-store (PG), flo-memory-turn, flo-memory-ui, us-tax-service: 28/28 pass | AI #6 |
| 26 box 26 | OPEN-504 | [ ] | **PARTIAL** | ordinary screens remain (tax rate on the invoice screen, support pages) | no doc states what works, what is unverified and what needs tax/accounting professional review for memory and the tax tool | docs (no feature doc found) @66e1ed684 |  | AI #6 |

### #150

| Box | OPEN ID | Tick | Verdict | Done | Remaining | Code evidence | Tests | Owner |
|---|---|---|---|---|---|---|---|---|
| 1 AF-001 | OPEN-607 | [x] | **DONE** | cursor advanced in the ingest transaction with an expected-cursor check (#151 closed 2026-10-29) | separate 200-page give-up is #1324 PL1 | src/server/services/plaidIngest.ts:186-187 @66e1ed684 |  |  |
| 2 AF-002 | OPEN-608 | [ ] | **PARTIAL** | per-label slices balance exactly: spreadLabels lets the largest line absorb each label's remainder, others split by largest-remainder allocateCents (#152) | payment/credit/FX extensions named in the box not shown by any test | src/kernel/templates/TransactionTemplates.ts:21-90 @d92565003 | t150: 50/50 pass (aud01-statement-scope, labels-every-side, db-tls-config, backup-restore, audit-f6-f7-restore, lifecyc… | AI #4 |
| 3 AF-003 | OPEN-609 | [x] | **DONE** | statement scope follows the selected period/entity on screen, JSON and PDF (AUD-01; #141 CLOSED 2026-11-10) |  | #141; aud01-statement-scope @d92565003 | t150: 50/50 pass (aud01-statement-scope, labels-every-side, db-tls-config, backup-restore, audit-f6-f7-restore, lifecyc… | AI #4 |
| 4 AF-004 | OPEN-610 | [ ] | **PARTIAL** | composeFacts/evaluateRules drive reports and the rule-outcome trail (8fd48b184) | invoice tax hint (TaxPlaceSuggestion.tsx:3,61) still uses the old resolveSellerProfile — not yet one authoritative path | src/components/sales/TaxPlaceSuggestion.tsx:61 @d92565003 | code read | AI #3 |
| 5 AF-005 | OPEN-611 | [x] | **DONE** | #130, #131 and #143 CLOSED (10–11 Nov); RMA via rma.request/rma.move commands |  | #130 #131 #143; stock-valuation, lifecycle-commands @d92565003 | t150: 50/50 pass (aud01-statement-scope, labels-every-side, db-tls-config, backup-restore, audit-f6-f7-restore, lifecyc… | AI #4 |
| 6 AF-006 | OPEN-612 | [ ] | **PARTIAL** | AUD-02 restore checks run inside the restore transaction (workspaceRestoreService.ts:240-320); AUD-20 verifies TLS when DATABASE_CA_CERT is set | without DATABASE_CA_CERT the pool connects unauthenticated (warning only) — production env not verifiable from here; report-cache authorization freshness not evidenced | poolConfig.ts:66-76; workspaceRestoreService.ts:240-320 @d92565003 | t150: 50/50 pass (aud01-statement-scope, labels-every-side, db-tls-config, backup-restore, audit-f6-f7-restore, lifecyc… | AI #1 |
| 7 box 7 | OPEN-613 | [ ] | **OPEN** | — | the full subsystem/function audit was never completed |  |  | AI #7 |
| 8 box 8 | OPEN-614 | [ ] | **OPEN** | — | docs/FIRST_TESTERS_GATE.md: "Status: NOT CERTIFIED"; no Stage A gate evidence | docs/FIRST_TESTERS_GATE.md:3 @66e1ed684 |  | Owner |

### #1316 (closed 2026-12-10 "completed", 0/22 ticked)

| Item | Verdict | Done | Remaining | Code evidence | Owner | Tracked as |
|---|---|---|---|---|---|---|
| G6 | **OPEN** | — | duplicated as GH1325-5 (open): documentTrends.ts:32 passes period.endDate into baseCurrency | documentTrends.ts:32 @d92565003 | AI #4 | GH1325-5 |
| G1 | **OPEN** | — | id still sha256([messageId, fileUrl]) — no workspaceId; cited file unchanged since #1316 was filed (2026-12-10T06:06); not tracked by any open issue or the registry | documents.ts:430-431 @d92565003 | AI #4 | #1372 |
| G3 | **OPEN** | — | cited file unchanged since #1316 was filed (2026-12-10T06:06); not tracked by any open issue or the registry | receiptEmailParser.ts @d92565003 | AI #4 | #1372 |
| G2 | **OPEN** | — | duplicated as GH1325-40 (open) | receiptEmailParser.ts:218 @d92565003 | AI #4 | GH1325-40 |
| G4 | **OPEN** | — | cited file unchanged since #1316 was filed (2026-12-10T06:06); not tracked by any open issue or the registry | useDraftCreditNoteFromInvoice.ts @d92565003 | AI #6 | #1372 |
| G5 | **OPEN** | — | cited file unchanged since #1316 was filed (2026-12-10T06:06); not tracked by any open issue or the registry | DunningLettersReportView.tsx @d92565003 | AI #6 | #1372 |
| K1 | **OPEN** | — | cited file unchanged since #1316 was filed (2026-12-10T06:06); not tracked by any open issue or the registry | apiKeysRoutes.ts @d92565003 | AI #1 | #1372 |
| K2 | **OPEN** | — | duplicated as GH1325-21 (open) | labelingRoutes.ts:41 @d92565003 | AI #4 | GH1325-21 |
| K3 | **OPEN** | — | withResponseRequestId still defined locally (commandExecutor.ts:64) instead of importing responseRequestId | commandExecutor.ts:64-89 @d92565003 | AI #1 | #1372 |
| H1 | **OPEN** | — | duplicated as GH1325-1 (open) | stripeConnectService.ts:331-374 @d92565003 | AI #4 | GH1325-1 |
| H2 | **OPEN** | — | cited file unchanged since #1316 was filed (2026-12-10T06:06); not tracked by any open issue or the registry | stripeConnectService.ts @d92565003 | AI #4 | #1372 |
| H3 | **DONE** | fixed in #1328: the retry after a timeout re-uses the key, so "Nothing will be duplicated" is now true |  | src/hooks/useCommand.ts:104-141 (unanswered ref: a retry of an unanswered press with the same input re-sends the same Idempotency-Key) | AI #3 | GH1319-31 |
| M1 | **OPEN** | — | cited file unchanged since #1316 was filed (2026-12-10T06:06); not tracked by any open issue or the registry | stripeConnectService.ts @d92565003 | AI #4 | #1372 |
| M2 | **DONE** | BankFeedImport sends dateOrder; detectDateOrder (a1f8d7316); GH1319-1 |  | logsUploadRoutes.ts:219-232 @d92565003 | AI #3 | GH1319-1 |
| M3 | **OPEN** | — | cited file unchanged since #1316 was filed (2026-12-10T06:06); not tracked by any open issue or the registry | authRoutes.ts @d92565003 | AI #1 | #1372 |
| L1 | **OPEN** | — | linkedCollection still free text used as a table name; a missing record or a row without workspaceId is accepted (a4dd37a76 did not change this) | attachments.ts:42,91-99 @d92565003 | AI #1 | #1372 |
| L2 | **DONE** | signed-only webhook dedupe (a1f8d7316); GH1319-3 |  | inboundWebhookGateway.ts @d92565003 | AI #3 | GH1319-3 |
| L3 | **OPEN** | — | cited file unchanged since #1316 was filed (2026-12-10T06:06); not tracked by any open issue or the registry | ofx-exporter.ts @d92565003 | AI #4 | #1372 |
| L4 | **DONE** | exact FIELD_ENCRYPTION_KEY_V<N> names only (a1f8d7316); GH1319-2 |  | encryptionKeyring.ts @d92565003 | AI #3 | GH1319-2 |
| L5 | **DONE** | Gmail callback origin check (a1f8d7316/#1328); GH1319-4 |  | gmailComposioService.ts @d92565003 | AI #3 | GH1319-4 |
| L6 | **NEEDS OWNER** | — | gate still 4.2 MB; owner must confirm 4.2 MB or name a cut | server-bundle-boundary.test.ts:104-108 @d92565003 | Owner | #1372 |
| N1 | **OPEN** | — | re-apply migration header still says "changed two migrations" (init.sql edit unnamed) | 20261202010000_reapply_1094_rule_fixes.sql:1 @d92565003 | AI #1 | #1372 |

## Verification log (pass 2)

- **GH1067-2** — kept DONE: conversationStore.ts:112-115 clearMessages deletes conversationMessages for (workspace,user) and stamps cleared_at; forgetPerson/forgetWorkspace delete turnExecutions/turnResults/messages/memorySettings. Note: clearMessages leaves turnResults (reply bodies expire after 1h via sandboxHousekeeping).
- **GH1067-21** — kept DONE: usTaxService.ts:136-139 writes the cache only after parseUsTax succeeds (ok:true); refusals return before the write.
- **GH1067-19/20** — kept PARTIAL: item texts re-read; 19 last sentence = 20 (counted once in 20); resolveLineTax.ts:173 percentage-only match still present.
- **GH1067 matrix** — confirmed: flo-memory{,-store,-turn,-ui}: 15/15 pass with PG; lookup_us_sales_tax registered at assistantToolDefinitions.ts:36.
- **GH1332-8 PL1** — kept OPEN: plaidRoutes.ts:114 and :364 still String(ws?.currency || 'USD').
- **GH1324-8 RL1** — kept OPEN: no delete/expire/prune of rateLimitEntries anywhere in src/server; no job registered.
- **GH1324-9 PL1** — kept OPEN: plaidRoutes.ts:213 still for (pages < 200).
- **GH1335-14 B7** — OPEN → IN PROGRESS: PR #1369 open: 31 pass, 1 FAILURE (Unit tests on JPY books 3/3), 5 skipped.
- **GH1322-16 DC1** — OPEN → IN PROGRESS → DONE: PR #1366 now carries code (TruthEngine, moneyFormat, dc1-* tests), green 36/18 skipped, mergeable. Merged 16:50Z as 93dc279c7; re-verified: t1366: the 12 test files of #1366 re-run on main 93dc279c7: 134/134 pass
- **#1207 FLO-12** — not re-run here (browser): kept DONE on CI evidence from pass 1; Playwright browser shards are skipped on main CI and ran only on PR CI.
- **GH1316-H3 / GH1319-31** — confirmed DONE: useCommand.ts:104-141 keeps the unanswered key and re-sends it for the same request; use-command.test.tsx passes
- **GH1329-2 / BU1 / QT1** — confirmed: security-pr029-batch-lineage-postgres now run with PG: 27/27 pass on 93dc279c7 with PG (security-pr029-batch-lineage-postgres, qt1-monthly-api-quota{,-pg}, qt1-journal-create-marker)
- **GH1319 NEEDS VERIFICATION (9,10,11,12,13,15,16,22,23,34) and GH1335 A5/C7/E14** — settled: 7 DONE (1319-9,10,12,13,16,34; 1335-A5), 5 PARTIAL (1319-11,22,23; 1335-C7,E14), 1 OPEN (1319-15): tnv 57/57 and t1335nv 28/28 with PG; code reads cited per row; the 7 DONE boxes ticked on GitHub with evidence notes (re-read, no key changes)
- **GH1329 MA5 / MA15** — OPEN confirmed by probe: MA5: an unbalanced entry is refused with isGhost:false ("Double-entry violation… got 99999") but accepted with isGhost "true"/"yes"/"1" (trigger 20261130010000:77 ::boolean). MA15: merchantKey gives "paypal" for both PAYPAL *ACME STORE and PAYPAL *NETFLIX (same for Zelle, Venmo)
- **#1207 FLO-12** — DONE kept; browser half not re-run: flo12-* 27/27 with PG; Playwright browser unavailable in sandbox
- **PR #1375 CI** — fixed: "Test source and CI utilities" failed on scripts/open-registry.test.mjs: (1) status "done" overrides on 12 GitHub boxes not ticked in the stale cache (repo rule: done must come from a tick); (2) duplicateOf without a line number. The overrides now carry owner/evidence only (all 12 boxes are ticked on GitHub, so the next cache refresh marks them done, blocked by #1374), and duplicate targets name the box number. 36/36 and the step 180/180 locally
- **GH1329 / GH1325 "cited files unchanged" rows (37)** — confirmed OPEN: git log d92565003..origin/main 576aae2c4 over every cited file of all 37 rows returns no commits; GH1325-17 TransactionGridShared.tsx:258-261 still copies the transaction project onto every line
- **origin/main moved 93dc279c7 → 576aae2c4** — no verdict affected: the only new commit adds a README quality-gate badge (1 file)

## Tests run

- pass 1 @66e1ed684 — #1067 28/28; #1335 75/75 + PG 15/15; #1207 85/85 + 30/30; #1324 64/64; #1322 28/28 + 7/7 (332 tests)
- #1333 — p0-estimates-discoverability, estimate-convert-command, estimate-conversion, inline-edit, feedback-widget, theme-contrast-pairs, sales-orders, order-items: 130/130
- #1325 — i1316-phase0-hardening, w11-daily-usage-limit, flo12-turn-idempotency (PG), flo-turn-results, s27-platform-admin-management, aup30-bank-csv-fail-closed: 47/47
- #1319 — assistant-field-policy, assistant-live-privacy, audit-chain-truthful-status, group-close-status, i1319-addability-docs, i1319-tax-rule-trail: 60/60
- #1081 — all 28 test files of #1094: 262/262; magic-entry-lines (CUR-2): 20/20; pure-function probes PR-002/003/016/022/049
- #150 — aud01-statement-scope, labels-every-side, db-tls-config, backup-restore, audit-f6-f7-restore, lifecycle-commands, stock-valuation: 50/50
- #1067 matrix — flo-memory, flo-memory-store, flo-memory-turn, flo-memory-ui: 15/15
- npm run currency:scan: total 838 (+39 marked currency-fixed)
- Live (read-only): Supabase list_migrations + schema probe on project sbxxbbscuwmlkvcvkbxi
- #1366 merged — its 12 test files on 93dc279c7: 134/134; TruthEngine probes; currency:scan unchanged 838
- BU1/QT1 — security-pr029-batch-lineage-postgres, qt1-monthly-api-quota(+pg), qt1-journal-create-marker: 27/27 (PG)
- NEEDS VERIFICATION pass — tnv: 57/57 (dim3-label-roles, c55-c44-c59-tax-returns-by-registration, aup01-branding-profiles, entity-branding, branding-settings, security-sec0-keyring-rotation, rule-graph, resolve-line-tax, custom-fields-settings); t1335nv: 28/28 (b1-directory-landing, b2-directory-detail, compact-notices, qt1-entitlement-contract, authz-inventory)
- flo12-*: 27/27 with PG; #1329 MA5 PG probe and MA15 probe (both reproduce); scripts/open-registry.test.mjs 36/36 after the override fix; CI "Test source and CI utilities" step 180/180 locally
- TOTAL: 1,201 tests run, 1,201 pass, 0 fail, 0 skipped (PG tests ran against embedded Postgres 17); plus 2 probes and the 180 CI-utility tests
