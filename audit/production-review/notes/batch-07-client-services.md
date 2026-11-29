# Batch 07: client services, core, stores, config (52 files, 8,320 lines) (done)

## Findings registered

| ID | Severity | File | One line |
|---|---|---|---|
| PR-046 | Medium | `src/modules/integrity/TruthEngine.ts` (`parseAmountToCents`) + CashMovement / CreditAction / BankLineAction / LandedCost dialogs | Every comma is deleted: "12,50" posts 1,250.00, "1.234,56" posts 1.23 in a decimal-comma locale (P-07-1). |
| PR-047 | Low | `src/services/strategicEngine.ts:316` + `DiagnosticConsole.tsx`, `useAIActions.ts` | The diagnostics analysis always crashes (missing `timeSeries`) and reports "AI service unavailable"; its text is "$" + cents/100 for any currency, with a flat 25% tax (P-07-2). |
| PR-048 | Medium | `src/services/strategicEngine.ts:450` + `CashFlowPredictor.tsx:203` | "Proj. Balance" starts from last month's net income, not the cash held: $112,000 in the bank is projected as $4,000 (P-07-3). |

**Extensions to earlier findings:**
- **PR-044:** the bulk Email (`DocumentBulkBar` → `bulkDocumentActions.emailInvoices`) sends and approves every selected held (`pending`) invoice. `sendPlan` skips only draft, void, cancelled and rejected.
- **PR-017:** none of the entity, firm-client, rental-unit, storage or payment-volume plan caps is wired to any command. Vault storage is not counted, because attachments are written straight from the browser.

## Open caveats from batches 03–06 closed this batch

- **`two_step_login` and `sandbox_no_live_read`:** both are RESTRICTIVE policies (`polpermissive = false` on 67 and 26 tables), so they are AND'ed with the read policies. `public.users` has only `self_read` for clients. The `lf_guard` trigger enforces allowed keys, immutable keys and period locks for client writes.
- **Delete account and aal2:** `verifyIdToken` refuses any non-aal2 token for a user with a verified authenticator (`supabaseAuth.ts:168-172`). API keys are refused on `/api/v1/auth/*` (`isPersonOnlyPath`, `apiAuthenticate.ts:39-47,156`). Assistant tokens work only on sandbox routes. No change needed.
- **accountMerge after commit:** `mergeAccounts` runs up to two cleanup transactions that rewrite rows still naming the merged account, with no posting-lock check. They only reach rows written between the scan and the commit. Main-pass rows were already lock-checked (`accountMergeService.ts` `closed[]`). Too narrow to register.
- **SSRF probe:** reran P-03-1 (unchanged). The live test is now a script, `probes/p03b-ssrf-live.ts`, and its output is in PROBES.
- **`requirePlanCapacity('firmClients')`:** has no callers (see PR-017).

## Checked and found correct

- **`TruthEngine` callers with `type="number"` inputs** (TransferModal, ReconciliationWizard, OpeningBalancesSetup, StockAdjust/Revalue, InventoryItemDialog, InvoiceModal discount/deposit/retainage, BudgetManager): the browser gives a dot decimal. `BankLineActionDialog` pre-fills with `formatDecimal`, which always writes a dot.
- **`TruthEngine` money maths:** Decimal.js with round-half-up throughout; the depreciation, loan and EOQ helpers guard their inputs.
- **Client action services** (`documentNumbers`, `clearanceActions`, `spreadActions`, `journalTemplateActions`, `workspacePriceLists`, `depositActions`, `receiptActions`, `clientQueryActions`, `bulkDocumentActions`, `stockRequests`, `LedgerPostService` re-exports): thin `runCommand` wrappers, so the server decides. Bulk payments keep an operation id per signature across retries. A sale receipt uses `x-operation-id: sale-receipt:<id>`. Client queries mask card numbers.
- **`attachmentActions`:** file checks plus an RLS insert; the index query is scoped by `workspace_id`; removal goes through the server.
- **`documentDownloads`:** bearer token, `encodeURIComponent` ids, object URLs revoked.
- **Auth screens** (`AuthScreen`, `SecondFactorScreen`, `NewPasswordScreen`, `TwoStepSetupScreen`, `twoStepSetup`, `recoveryCode`, `InitializationScreen`): no redirect parameters and no HTML injection. The new password uses the shared `passwordPolicy`. Two-step setup fails open in the client, but the server enforces it (above).
- **`useAuthStore`:** `isAdmin` from the profile is display-only. The server's `users.role` check is safe because clients cannot write `users` (register line ~839). Changing workspace resets the ledger store and saved views.
- **Stores** (`useRecentRecordsStore` keyed by uid and workspace, ids only; `useDataNeedsStore`; `useSupportStore`; `useNotificationStore`; `useRecordDetailsStore`; `useUIStore` prefs): no secrets or ledger data persisted.
- **`modules/billing/BillingService`:** `checkQuota` is labelled UX-only. `BillingAPI.chargeUser` is a stub with no callers in production code.
- **`model/*.ts`:** type declarations only.
- **Config:**
  - `supabaseProject.ts` holds a publishable key (meant to be public).
  - `pluginDiscovery` uses a build-time glob.
  - `brand`, `tabVisibility` (client display only), `partySides`, `routeIds`, `pageIndex`, `pageLabels`, `shortcuts`, `screenShortcuts`, `businessNavigation`, `systemGlossary` and `registry.tsx` are tab metadata; the server enforces roles.
  - `screenHelp` / `screenHelpHe` are descriptive text.

## Minor candidates (not registered)

- **`aiService.parsePersonalTaxProfile` fallback:** `text.includes('ca')` sets the state to CA for any text containing "ca" (because, can…); `'il'`/`'oh'` likewise. It invents `annualIncomeCents: 12000000` and a $2,000-per-child credit. It has no caller in `src` (dead code).
- **Default saved views** (`useSavedViewsStore.ts:69,132`): labelled "> $1,000" / "> $5,000" with fixed minor-unit thresholds, so a JPY workspace's view is "> ¥100,000".
- **Inventory "Rule Intel" toggle** (`StrategicEngine.analyzeUnitEconomics`): the "true cost" spreads all-time company overhead across stock items using description substring matches. It is opt-in and greyed out when "inaccurate".
- **"Repair chain"** (`integrityActions.ts:42-51` → `/transactions/batch`, `verification` is in `BATCH_FIELDS`): the client computes the transaction `verification` hashes and the toast says "cryptographically certified". The hash can be written by the client, so it is not evidence. The server audit-log chain is the real one.
- **`StrategicEngine.analyze`:** throws on a transaction with no `description` (`:182`).

## Lead for batch 08

- `vendor-1099-readiness` / `us-1099-preview` use "the existing 1099 threshold table". Check that table in `src/lib` against the 2026 threshold for 1099-NEC/MISC.
