# LedgerFlow — AI #2 final, accurate list — 2 December 2026

**FINAL for the AI #2 slice at the code pin below.** Every status in this file was read or executed
against `main` `606483d536200fb536f01c0571ec3aa84d5a77e5` plus this branch's commits; anything
dependent on CI's live PostgreSQL / Linux Chromium shards or on AI #1's server/migration lane is
stated explicitly. No `docs/RELEASE_GATE.md` workflow row (W1–W14) was promoted or claimed; every
tax screen remains honestly labeled **Calculation only** (`status: 'calculation'`).

| Field | Value |
|---|---|
| **Code pin (`main`)** | `35484ccd16d5e15c89ecfaf5cdca8e591468f925` (branched from `606483d536200fb536f01c0571ec3aa84d5a77e5`, merged `845f3505a0077c00bf3f1618350e6e685fdff22c` and `35484ccd16d5e15c89ecfaf5cdca8e591468f925`) |
| **This session's branch** | `arena/915772d3-ledgerflow` (**PR #1121**) |
| **Author / lane** | AI #2 (Codex): screens, reports, settings lists, bilingual help, CSV exports, and audit verification. Zero money-posting, server, schema, or migration changes. |
| **Prior baseline** | `audit/AI2_FINAL_ACCURATE_LIST_2026-11-10.md` |

---

## 1 · Delivered in this session on `arena/915772d3-ledgerflow`

| Item | Status | Files & tests | What landed |
|---|---|---|---|
| **C-53** — Access review CSV for auditors | `[x]` Done (`b712fb0`, `4bb9fda`) | `src/lib/accessReview.ts`, `src/components/platform/settings/AccessReviewPanel.tsx`, `src/tests/c53-auditor-access-review.test.tsx`, `src/tests/access-review-panel.test.tsx` | Adds the workspace two-person rule (`twoPersonRule`) and active/expired approval delegations (`approvalDelegates`, verified via `approvesInPlace`) to a 13-column `Auditor CSV` export plus an inline approval-control summary banner on Settings → Security → Access review while preserving the existing 9-column `Export CSV` unchanged. |
| **C-44 & C-59** — Tax return list & return screen per registration | `[x]` Done (`5bfd81b`, `ac2dd42`) | `src/lib/tax/returnsByRegistration.ts`, `src/components/reporting/TaxReturnsByRegistrationView.tsx` (`id: 'tax-returns-by-registration'`), `src/tests/c55-c44-c59-tax-returns-by-registration.test.tsx` | Lists every active tax registration (`vat:IL:*`, `sales_tax:US-*`, `ein:US:*`, etc.) with `open` / `ready` / `filed` status, computes Israel VAT (`ilVatReturn`) and US state sales tax (`usSalesTaxReturn`) return boxes read-only, flags post-filing diffs against `filedTaxReturns` (`compareWithFiledReturn`), prints cleanly, and exports book-currency CSV (`csvMoneyForBook`) in USD, JPY, and KWD. |
| **C-55 & C-60** — Honest tax capability table & declared-vs-verified facts notice | `[~]` Foundation shipped (`5bfd81b`, `ac2dd42`) | `src/lib/tax/capability.ts`, `src/components/reporting/TaxCapabilityNotice.tsx`, `src/tests/c55-c44-c59-tax-returns-by-registration.test.tsx` | Centralizes `TAX_CAPABILITY_TABLE` (every entry `'calculation'` today: *"Calculation only — not reviewed by an accountant, not filing-ready"*) and `summarizeProfileFacts` (disclosing declared vs verified profile facts with a direct Settings → Tax profiles link), wired across all four new tax/rule reports and their CSV exports. Kept `[~]` until adopted by pre-existing tax screens/server PDFs and C-56 verification persistence. |
| **C-45** — Sales tax by place report | `[x]` Done (`ddfe926`) | `src/lib/tax/salesTaxByPlace.ts`, `src/components/reporting/SalesTaxByPlaceReportView.tsx` (`id: 'sales-tax-by-place'`), `src/tests/c45-sales-tax-by-place.test.tsx` | Aggregates counted invoices and credit notes by `Country → State/Province → County → City` (shipping address → customer address → seller profile fallback), allocates multi-component `taxBreakdown` (`country`/`state`/`county`/`city`/`district`), isolates unplaced and unconverted foreign-currency documents instead of guessing FX, drills to source invoices (`openRecord`), and exports book-currency CSV (`csvMoneyForBook`) in USD, JPY, and KWD. |
| **C-57** — Rule outcome viewer | `[x]` Done (`9d4c049`, `ac2dd42`) | `src/lib/rules/outcomeViewer.ts`, `src/components/reporting/RuleOutcomeViewerReportView.tsx` (`id: 'rule-outcomes'`), `src/tests/c57-rule-outcome-viewer.test.tsx` | Evaluates the live `taxRulePacks()` graph (`evaluateRules`) read-only across workspace entity profiles, counted invoices, and counted bills, showing `applied`, `displaced` (override/exclusion), `blocked` (missing verified facts), and `undecided` (conflicting label facts) rules alongside composed facts, label conflicts, official source URLs (`rel="noopener noreferrer"`), document drill-through, and CSV export. |
| **C-62** — Israel allocation number report (מספר הקצאה) | `[x]` Done (`5fc6a8c`) | `src/lib/tax/ilAllocationReport.ts`, `src/components/reporting/IlAllocationNumbersReportView.tsx` (`id: 'il-allocation-numbers'`), `src/tests/c62-il-allocation-numbers.test.tsx` | Lists counted Israeli tax invoices above the dated 2024–2026 ITA thresholds (25,000 / 20,000 / 10,000 / 5,000 ILS net before VAT) that lack a valid 9-digit confirmation number (plus malformed numbers and missing buyer VAT / FX review rows), masks buyer VAT IDs, drills to Sales for manual entry (plainly stating no live ITA API connection), and exports per-row currency CSV (`csvMoneyIn`) in USD, JPY, and KWD. |
| **PR-062 (#1081) tail** — Sales written-off badge currency | `[x]` Done (`34d6745`, `ac2dd42`) | `src/components/sales/salesColumns.tsx:164`, `src/tests/pr062-sales-writtenoff-currency.test.tsx` | Formats `inv.writtenOffCents` in `inv.currency || homeCurrency` instead of defaulting to workspace currency, reducing `currency:scan` `screens no-currency` from `304` to `303` (`total` `1,202 → 1,201`) and verified in USD, JPY, and KWD. |

Every new report (`tax-returns-by-registration`, `sales-tax-by-place`, `rule-outcomes`, `il-allocation-numbers`) is wired 1-to-1 across `src/config/registry.tsx`, `src/config/routeIds.ts`, `src/config/screenHelp.ts`, `src/config/screenHelpHe.ts`, `src/components/reporting/ReportPicker.tsx`, `src/lib/helpCenterArticles.ts`, `src/lib/reportQuestions.ts`, `src/lib/i18n/reportTranslationsMore4.ts` (`reports-translation-guard.test.ts`), and `e2e/view-registry-coverage.spec.ts`.

---

## 2 · Complete AI #2 queue status (`docs/COORDINATION.md`)

| ID | Status | Accurate current state |
|---|---|---|
| **C-42** | `[P]` Parked | Payroll forms layouts (941, 940, W-2/W-3, Israel 102/106) — parked Stage 3 per PLAN §15. |
| **C-44** | `[x]` Done | Shipped in `5bfd81b` (`TaxReturnsByRegistrationView.tsx`). |
| **C-45** | `[x]` Done | Shipped in `ddfe926` (`SalesTaxByPlaceReportView.tsx`). |
| **C-46** | `[~]` Partial | `TaxCodeSuggestionsReportView` is live; inline side panel on `InvoiceModal`/`BillModal` lines awaits AI #1's reserved document modals. |
| **C-49** | `[P]` Parked | Payroll tax calendar — parked Stage 3 per PLAN §15. |
| **C-50 / C-64** | `[ ]` Open | Tax / Israeli VAT summary section inside `ReportPackDialog` (C-30 report pack) — ready to wire over `returnsByRegistration.ts` / `ilVatReturn.ts` in a dedicated PR. |
| **C-51 / C-69 / C-92** | `[ ]` / `[~]` Open | All 4 new reports shipped today are 100% EN/HE translated (`reports-translation-guard.test.ts`); repo-wide glossary/column sweep across legacy views remains open. |
| **C-52 / C-70 / C-93** | `[ ]` / `[~]` Open | Today's 4 reports use accessible `ReportSchedule` (`<caption>`, `<th scope>`) and labelled controls; repo-wide screen-by-screen manual + axe audit across all reports remains open. |
| **C-53** | `[x]` Done | Shipped in `b712fb0` (`AccessReviewPanel.tsx` + `src/lib/accessReview.ts`). |
| **C-55** | `[~]` Partial | `src/lib/tax/capability.ts` + `TaxCapabilityNotice.tsx` + CSV capability column shipped on the 4 new tax/rule reports (`5bfd81b`); rolling onto older tax screens & server PDFs remains open. |
| **C-56** | `[ ]` Blocked on AI #1 | `src/lib/rules/facts.ts` exists, but `facts` / `factSources` are not in `workspaces` `lf_rules.allowed_keys` or `SAVED_LIST_COMMANDS`; saving verified stamps requires AI #1's migration + server command first. |
| **C-57** | `[x]` Done | Shipped in `9d4c049` (`RuleOutcomeViewerReportView.tsx`). |
| **C-59** | `[x]` Done | Shipped in `5bfd81b` (`TaxReturnsByRegistrationView.tsx`). |
| **C-60** | `[~]` Partial | `summarizeProfileFacts` + `TaxCapabilityNotice.tsx` shipped on the 4 new reports (`5bfd81b`); depends on C-56 for verified stamps and rollout onto older tax screens. |
| **C-62** | `[x]` Done | Shipped in `5fc6a8c` (`IlAllocationNumbersReportView.tsx`). |
| **C-66** | `[ ]` Open | Per-user saved list filters across invoices, bills, and payments (`Sales.tsx` / `Purchases.tsx` coordination needed). |
| **C-71** | `[~]` Partial | Main document lists and all registered reports (including all 4 added today via `ReportEmptyState`) have next-action empty states; auxiliary admin sub-lists remain uncertified. |
| **C-78** | `[~]` Blocked on AI #1 | Per-party statement screen exists; by-entity server PDF/send route belongs to `src/server/` (AI #1, A-72). |
| **C-88** | `[~]` Partial | Client `Reports` / `ReportPackDialog` share print headers and isolated RTL money; server PDF routes still own separate headers/footers. |
| **C-99** | `[~]` Blocked on AI #1 | Per-entity `legalName`/addresses/logo need a `workspaces` allowlist migration + model in AI #1's lane. |

---

## 3 · Verification of `FINDINGS.md` (`#1081`, `PR-001`..`PR-065`) & cross-lane handoffs

Direct source inspection on `main` `606483d` (post-`#1094` and `#1107`) plus this branch confirms:
- **All 65 items (`PR-001`..`PR-065`) in `FINDINGS.md` are remediated in code**, including the High items (`PR-034` payout booking-before-transfer order, `PR-035` viewer export redaction, `PR-057` `csvMoneyForCurrency` in `src/lib/paymentRun.ts:74`), the tax/validation items (`PR-001` SST GA/UT members, `PR-002`/`PR-003` nexus history, `PR-007`/`PR-008` VAT format, `PR-009` IL withholding pre-2026, `PR-012` cross-year holidays, `PR-013` QST `$1.5M`/3-month due date, `PR-014` cross-state seller profile merge, `PR-016` IPv6 SSRF guard re-applied in `#1107`), and the 14 currency-minor-unit items (`PR-046` `TruthEngine`, `PR-050`/`PR-063` `TaxReserveWidget`, `PR-051` `corporateCardImport`, `PR-052` `ofx-exporter`, `PR-053` `csv-book-currency-guard`, `PR-056` `lenderReadyPackage`, `PR-057` `paymentRun`, `PR-060` `xeroDocumentsImport`, `PR-061` `MagicEntry`, `PR-062` `salesColumns`/`billColumns` including today's `writtenOffCents` tail in `34d6745`, `PR-064` planning/report inputs, `PR-065` register min/max filters).
- **Cross-lane notes reported to AI #1 in `docs/COORDINATION.md` Messages (not patched here — server/money lane):**
  1. `C-56` verified-fact persistence needs `facts` / `factSources` added via a new migration + `SAVED_LIST_COMMANDS` handler on `workspaces`.
  2. `src/lib/tax/usSalesTaxReturn.ts:51` converts foreign-currency sales with `exchangeRate > 0` to hardcoded `'USD'` (`convertMinorUnits(cents, rate, from, 'USD')`) rather than the workspace book currency (`returnsByRegistration.ts` preserves `outputCurrency: 'USD'` and flags unconverted non-USD documents).
  3. `src/server/services/invoiceApprovalGuard.ts:25` and `src/server/services/documentEmailService.ts:169` pass UTC `now.slice(0, 10)` to `approvesInPlace`, whereas `billApprovalGuard` and `AccessReviewPanel.tsx` evaluate delegation expiry on the workspace local day.

---

## 4 · Local verification gates executed on `arena/915772d3-ledgerflow`

- `NODE_OPTIONS="--max-old-space-size=6144" npx tsc --noEmit -p tsconfig.json` → **0 errors**.
- `npx eslint` on all touched `.ts`/`.tsx` files → **0 errors, 0 warnings**.
- `npm run build` → **clean** (`5,334` modules; `app-*.js` = **257.45 kB**, below the `259,988 B` Stage-6 cap; `build/server.cjs` and `build/api.cjs` clean).
- `src/tests/quality-ratchet.test.ts` → **pass** (`anyCount: 0`, `utcDateCount: 5`, `arrayIndexKeys: 0`, `blankNoOpener: 0`, `consoleLog: 0`, `filesOver800: 0`, `orphanFiles: 0`, `suppressionCount: 0`, `untestedViews: 0`, `rawTables: 2`, `handTypedApiCalls: 5`, `screensWithManyPrimaryButtons: 0` — zero cap increases).
- `npx tsx scripts/currency-patterns.ts` (`currency:scan`) → **improved** (`screens no-currency` `304 → 303`, total `1,202 → 1,201`, zero increases in any bucket).
- `NODE_ENV=test npx tsx --test $(node scripts/ci-doc-tests.mjs)` → **69/69 pass** (including `authz-inventory.test.ts` 12/12 with 0 surface/relatedTests drift, `help-pages-coverage.test.ts`, `release-gate-table.test.ts`, `capabilities-guard.test.ts`, `stage6-footprint-optimization.test.ts`, `vercel-ignore-boundary.test.ts`).
- Guard & a11y suites (`reports-translation-guard.test.ts`, `sales-translation-guard.test.ts`, `screen-help.test.tsx`, `report-picker.test.tsx`, `eu-f3-report-questions.test.tsx`, `csv-book-currency-guard.test.ts`, `table-a11y-guard.test.ts`, `shared-list-ratchet.test.ts`, `report-currency-and-capped-926.test.tsx`, `rules-coverage-guard.test.ts`, `pwa-bundle-optimization.test.ts`) → **all pass**.
- Feature & currency suites (`c53-auditor-access-review.test.tsx`, `access-review-panel.test.tsx`, `c55-c44-c59-tax-returns-by-registration.test.tsx`, `c45-sales-tax-by-place.test.tsx`, `c57-rule-outcome-viewer.test.tsx`, `c62-il-allocation-numbers.test.tsx`, `pr062-sales-writtenoff-currency.test.tsx`) → **all pass across USD, JPY, and KWD** and under both **`TZ=Pacific/Auckland`** and **`TZ=America/Los_Angeles`**.
