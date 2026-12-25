# P1.9 — Buttons and custom clickables by area (evidence)

Issue: #1333, item P1.9 (OPEN-044). Branch: `ai3/p1-9-buttons-clickables`.
Scope of this batch: **Reports/Settings** report action buttons, plus one **Platform / Other modules** custom-clickable action (`ToolsCatalog`). Other areas are listed under "Areas left" with counts. No style, size or colour was invented: the batch uses the existing `.btn-tonal` and `.btn-primary` family in `src/index.css`.

## How the audit was done

- Read P1.9 in #1333 and the button and accessibility rules in `docs/DESIGN_SYSTEM.md` (§5, §11, §12).
- Ran `node scripts/frontend-control-inventory.mjs`: 4,908 JSX control candidates, 2,049 buttons, 109 custom-clickable candidates, 14 accessible-name candidates, 25 native file inputs. The inventory reported 0 missing state semantics, 0 plain-text links and 0 fields without the shared field class.
- Read all 109 custom-clickable candidates (AST review): most are modal backdrops that close on click, `role="presentation"` propagation wrappers, `AsyncButton` false positives, or clickable cards that already contain a real button for the same action. Real faults are named below and under "Areas left".
- Checked every `<a>` for missing `href`, `href="#"` or button role: none found. Checked role=button/tab/option/switch rows: listbox options are handled by the parent listbox.
- Counted native buttons with `disabled` but without a shared button class or `disabled:` utility. At the start this was 218; after this batch the current scan shows 177 left, listed below by area.

## Faults fixed in this batch

### F1 — Reports/Settings: disabled report actions had no disabled look

Area: Reports/Settings (`src/components/reporting`). Before: 38 report buttons with a `disabled` prop used a hand-rolled class string without `disabled:` styling (for example `BankHolidaysReportView.tsx:64`, `AgedReceivablesByRepReportView.tsx:67`, `CashForecast13WeekView.tsx:134`), so a disabled Export CSV or action button looked active. After: these buttons use the shared family, which supplies `disabled:opacity-50` in `src/index.css`. The full file:line list is in the table below; rows marked "yes (look fixed)" are the 38.

Proving tests:
- T1 `src/tests/p19-buttons-clickables.test.tsx` — "no report screen keeps a hand-rolled tonal or primary button copy" checks that no old class remains and that the shared family rule contains `disabled:opacity-50`.
- T2 `src/tests/p19-buttons-clickables.test.tsx` — "aged receivables export button uses btn-tonal and is disabled when there are no rows" renders the screen and asserts the disabled Export CSV button has `btn-tonal` and is disabled. "bank holidays export button uses the shared tonal class when rows are ready" checks the enabled case.

### F2 — Reports/Settings: same-action buttons looked different across report screens

Area: Reports/Settings. Before: 86 tonal/primary buttons in 58 files used 15 different hand-rolled class strings for the same controls (examples: `min-h-11 px-4 rounded border border-[var(--line)]` at `BankHolidaysReportView.tsx:64`, rounded-xl copies at `AccountantExportPackView.tsx:230` and `Form856ReportView.tsx:137`, and a panel/hover copy at `min-h-11 px-4 rounded border border-[var(--line)] bg-[var(--panel)] text-sm font-semibold hover:bg-[var(--surface)]`). Padding, radius, font weight and hover state differed for the same neutral tonal or brass primary button. After: 79 controls use `btn-tonal` and 7 use `btn-primary`; layout/behaviour, event handlers, form submit types and role gating are unchanged. The 15 variants are listed in the variant table.

Proving tests:
- T1 source contract (no old class remains).
- T2 rendered bank holidays export button uses `btn-tonal`.
- Existing screens still pass: `src/tests/bank-holidays-view.test.tsx` and `src/tests/aged-receivables-by-rep-view.test.tsx`.

### F3 — Reports/Settings: primary button filled with brass used the ink foreground token

Area: Reports/Settings. Before: `AccountantExportPackView.tsx:253` (`inline-flex ... bg-[var(--brass)] ... text-[var(--ink)]`) and `TaxLiabilityView.tsx:352` (`min-h-11 px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--ink)] text-sm font-bold disabled:opacity-50`) put the ink foreground on a brass fill instead of the on-brass token. After: both use `btn-primary`, which uses `text-[var(--on-brass)]` from the existing family.

Proving test: T3 `src/tests/p19-buttons-clickables.test.tsx` — "reporting does not fill a primary button brass with the ink token" scans reporting TSX and finds none.

### F4 — Platform / Other modules: ToolsCatalog card action was not a real button

Area: Platform / Other modules (`src/components/platform/ToolsCatalog.tsx`). Before: line 325, the "Open" action inside each clickable tool card was a `<button>` with no `type`, no own `onClick` (it relied on the parent card click through bubbling), and no `disabled` state for tools that are not implemented; a backlog tool announced an active button that did nothing. After: lines 325–327, the button has `type="button"`, its own `onClick` that stops propagation and calls `setActiveSandbox({ id: tool.id, name: tool.name })`, and `disabled={!tool.implemented}`; the existing muted/cursor-not-allowed styling remains for backlog tools. The card's outer click is unchanged for pointer users.

Proving test: T4 `src/tests/p19-buttons-clickables.test.tsx` — "ToolsCatalog open action is a real button with its own handler and disabled backlog state" checks the source contract.

## Before and after — report button variants

| ID | Before class (hand-rolled copy) | After | Buttons |
|---|---|---|---:|
| V1 | `min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm font-semibold disabled:opacity-40` | `btn-tonal` | 5 |
| V2 | `inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--brass)] px-4 py-2 text-sm font-bold text-[var(--ink)]` | `btn-primary` | 1 |
| V3 | `inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-4 py-2 text-sm font-semibold` | `btn-tonal` | 1 |
| V4 | `min-h-11 px-4 py-2 text-sm font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center gap-2` | `btn-tonal` | 7 |
| V5 | `min-h-11 px-4 rounded border border-[var(--line)]` | `btn-tonal` | 48 |
| V6 | `min-h-11 px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] inline-flex items-center gap-1.5` | `btn-primary` | 4 |
| V7 | `min-h-11 px-4 rounded border border-[var(--line)] disabled:opacity-50` | `btn-tonal` | 9 |
| V8 | `min-h-11 px-4 rounded border border-[var(--line)] text-sm font-medium disabled:opacity-50` | `btn-tonal` | 1 |
| V9 | `min-h-11 px-4 rounded border border-[var(--line)] font-semibold disabled:opacity-40` | `btn-tonal` | 1 |
| V10 | `min-h-11 px-4 rounded border border-[var(--line)] text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed` | `btn-tonal` | 2 |
| V11 | `min-h-11 px-4 rounded border border-[var(--line)] bg-[var(--panel)] text-sm font-semibold hover:bg-[var(--surface)]` | `btn-tonal` | 1 |
| V12 | `min-h-11 px-4 rounded border border-[var(--line)] text-sm` | `btn-tonal` | 2 |
| V13 | `min-h-11 px-4 rounded border border-[var(--line)] text-sm font-medium` | `btn-tonal` | 2 |
| V14 | `min-h-11 px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--ink)] text-sm font-bold disabled:opacity-50` | `btn-primary` | 1 |
| V15 | `min-h-11 px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] inline-flex items-center gap-1.5 disabled:opacity-50` | `btn-primary` | 1 |

## Before and after — every changed report button

Line numbers are the same before and after for these one-line class replacements. Every row is covered by T1 (no old class remains in reporting). T2 proves the shared class on rendered report export buttons and the disabled look on the disabled aged-receivables export button; rows marked "yes (look fixed)" get the same shared `disabled:opacity-50` rule.

| # | File and line (before = after) | Variant | After | Disabled prop | Proving test |
|---:|---|---|---|---|---|
| 1 | `src/components/reporting/AccountantExportPackView.tsx:230` | V1 | `btn-tonal` | yes (had look) | T1, T2 |
| 2 | `src/components/reporting/AccountantExportPackView.tsx:253` | V2 | `btn-primary` | no | T1, T2 |
| 3 | `src/components/reporting/AccountantExportPackView.tsx:257` | V3 | `btn-tonal` | no | T1, T2 |
| 4 | `src/components/reporting/AgedInventoryByLotReportView.tsx:115` | V4 | `btn-tonal` | no | T1, T2 |
| 5 | `src/components/reporting/AgedReceivablesByRepReportView.tsx:67` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 6 | `src/components/reporting/BankHolidaysReportView.tsx:64` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 7 | `src/components/reporting/BankingValidationReportView.tsx:74` | V5 | `btn-tonal` | no | T1, T2 |
| 8 | `src/components/reporting/BillRetentionReportView.tsx:127` | V4 | `btn-tonal` | no | T1, T2 |
| 9 | `src/components/reporting/BillRetentionReportView.tsx:200` | V6 | `btn-primary` | no | T1, T2 |
| 10 | `src/components/reporting/CashForecast13WeekView.tsx:134` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 11 | `src/components/reporting/CustomerCreditLimitReportView.tsx:76` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 12 | `src/components/reporting/CustomerItemCodesView.tsx:119` | V4 | `btn-tonal` | no | T1, T2 |
| 13 | `src/components/reporting/CustomerItemCodesView.tsx:167` | V6 | `btn-primary` | no | T1, T2 |
| 14 | `src/components/reporting/CustomerLifetimeValueReportView.tsx:65` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 15 | `src/components/reporting/CycleCountReportView.tsx:184` | V7 | `btn-tonal` | yes (had look) | T1, T2 |
| 16 | `src/components/reporting/CycleCountReportView.tsx:185` | V5 | `btn-tonal` | no | T1, T2 |
| 17 | `src/components/reporting/CycleCountReportView.tsx:226` | V7 | `btn-tonal` | yes (had look) | T1, T2 |
| 18 | `src/components/reporting/DataQualityReportView.tsx:229` | V8 | `btn-tonal` | yes (had look) | T1, T2 |
| 19 | `src/components/reporting/DocumentNumberGapsReportView.tsx:94` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 20 | `src/components/reporting/DunningLettersReportView.tsx:275` | V9 | `btn-tonal` | yes (had look) | T1, T2 |
| 21 | `src/components/reporting/DunningLettersReportView.tsx:298` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 22 | `src/components/reporting/DuplicateBillsReviewView.tsx:110` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 23 | `src/components/reporting/DuplicateContactReviewReportView.tsx:102` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 24 | `src/components/reporting/EcSalesListReportView.tsx:61` | V10 | `btn-tonal` | yes (had look) | T1, T2 |
| 25 | `src/components/reporting/EntityFilingsCalendarView.tsx:139` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 26 | `src/components/reporting/EntityFilingsCalendarView.tsx:148` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 27 | `src/components/reporting/ExpenseByEmployeeReportView.tsx:81` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 28 | `src/components/reporting/ExpenseReceiptChecklistReportView.tsx:142` | V5 | `btn-tonal` | no | T1, T2 |
| 29 | `src/components/reporting/ExpenseReceiptChecklistReportView.tsx:159` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 30 | `src/components/reporting/Form856ReportView.tsx:137` | V1 | `btn-tonal` | yes (had look) | T1, T2 |
| 31 | `src/components/reporting/Form856ReportView.tsx:161` | V1 | `btn-tonal` | yes (had look) | T1, T2 |
| 32 | `src/components/reporting/GoldenTaxFixturesReportView.tsx:68` | V5 | `btn-tonal` | no | T1, T2 |
| 33 | `src/components/reporting/GrossMarginByItemGroupReportView.tsx:67` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 34 | `src/components/reporting/GsaPerDiemReportView.tsx:88` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 35 | `src/components/reporting/IlSelfEmploymentNiReportView.tsx:79` | V5 | `btn-tonal` | no | T1, T2 |
| 36 | `src/components/reporting/IntrastatReportView.tsx:70` | V10 | `btn-tonal` | yes (had look) | T1, T2 |
| 37 | `src/components/reporting/InventoryTurnoverReportView.tsx:50` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 38 | `src/components/reporting/InventoryTurnoverReportView.tsx:58` | V5 | `btn-tonal` | no | T1, T2 |
| 39 | `src/components/reporting/IsraelAdvanceTaxReportView.tsx:246` | V11 | `btn-tonal` | no | T1, T2 |
| 40 | `src/components/reporting/IsraelMonthJourneyReportView.tsx:352` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 41 | `src/components/reporting/IsraelMonthJourneyReportView.tsx:354` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 42 | `src/components/reporting/IsraelMonthJourneyReportView.tsx:375` | V12 | `btn-tonal` | no | T1, T2 |
| 43 | `src/components/reporting/IsraeliAnnualPartySummaryView.tsx:107` | V4 | `btn-tonal` | no | T1, T2 |
| 44 | `src/components/reporting/IsraeliBankCodesReportView.tsx:105` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 45 | `src/components/reporting/MileageRatesReportView.tsx:46` | V5 | `btn-tonal` | no | T1, T2 |
| 46 | `src/components/reporting/MilestoneBillingReportView.tsx:83` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 47 | `src/components/reporting/MilestoneBillingReportView.tsx:88` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 48 | `src/components/reporting/PickPackShipPanel.tsx:213` | V7 | `btn-tonal` | yes (had look) | T1, T2 |
| 49 | `src/components/reporting/PickPackShipPanel.tsx:216` | V7 | `btn-tonal` | yes (had look) | T1, T2 |
| 50 | `src/components/reporting/PurchasePriceVarianceReportView.tsx:85` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 51 | `src/components/reporting/ReorderSuggestionsReportView.tsx:176` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 52 | `src/components/reporting/ReorderSuggestionsReportView.tsx:180` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 53 | `src/components/reporting/RetentionReviewReportView.tsx:239` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 54 | `src/components/reporting/ReturnAuthorizationsPanel.tsx:355` | V7 | `btn-tonal` | yes (had look) | T1, T2 |
| 55 | `src/components/reporting/ReturnAuthorizationsPanel.tsx:356` | V7 | `btn-tonal` | yes (had look) | T1, T2 |
| 56 | `src/components/reporting/ReturnAuthorizationsPanel.tsx:362` | V7 | `btn-tonal` | yes (had look) | T1, T2 |
| 57 | `src/components/reporting/ReturnAuthorizationsPanel.tsx:372` | V7 | `btn-tonal` | yes (had look) | T1, T2 |
| 58 | `src/components/reporting/RulePackCoverageReportView.tsx:77` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 59 | `src/components/reporting/SalesByTerritoryReportView.tsx:82` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 60 | `src/components/reporting/SampleYearBenchmarkReportView.tsx:72` | V13 | `btn-tonal` | no | T1, T2 |
| 61 | `src/components/reporting/SampleYearBenchmarkReportView.tsx:80` | V13 | `btn-tonal` | no | T1, T2 |
| 62 | `src/components/reporting/SerialLotLookupReportView.tsx:132` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 63 | `src/components/reporting/ShippingMethodsView.tsx:135` | V4 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 64 | `src/components/reporting/ShippingMethodsView.tsx:202` | V6 | `btn-primary` | no | T1, T2 |
| 65 | `src/components/reporting/SubscriptionPlansReportView.tsx:68` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 66 | `src/components/reporting/TaxCodeSuggestionsReportView.tsx:119` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 67 | `src/components/reporting/TaxLiabilityView.tsx:352` | V14 | `btn-primary` | yes (had look) | T1, T2 |
| 68 | `src/components/reporting/ThreeWayMatchReviewView.tsx:79` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 69 | `src/components/reporting/TimeByProjectReportView.tsx:55` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 70 | `src/components/reporting/TimeByProjectReportView.tsx:65` | V5 | `btn-tonal` | no | T1, T2 |
| 71 | `src/components/reporting/TopPartiesReportView.tsx:113` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 72 | `src/components/reporting/UniformStructureReportView.tsx:278` | V1 | `btn-tonal` | yes (had look) | T1, T2 |
| 73 | `src/components/reporting/UniformStructureReportView.tsx:283` | V1 | `btn-tonal` | yes (had look) | T1, T2 |
| 74 | `src/components/reporting/Us1099PreviewReportView.tsx:148` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 75 | `src/components/reporting/Us1099PreviewReportView.tsx:149` | V5 | `btn-tonal` | no | T1, T2 |
| 76 | `src/components/reporting/Us1099PreviewReportView.tsx:199` | V5 | `btn-tonal` | no | T1, T2 |
| 77 | `src/components/reporting/UsFilingCalendarReportView.tsx:70` | V5 | `btn-tonal` | no | T1, T2 |
| 78 | `src/components/reporting/UsQuarterJourneyReportView.tsx:148` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 79 | `src/components/reporting/UsQuarterJourneyReportView.tsx:164` | V12 | `btn-tonal` | no | T1, T2 |
| 80 | `src/components/reporting/Vendor1099ReadinessReportView.tsx:98` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 81 | `src/components/reporting/VendorPriceHistoryReportView.tsx:90` | V5 | `btn-tonal` | yes (look fixed) | T1, T2 |
| 82 | `src/components/reporting/VendorQuotesCompareView.tsx:175` | V4 | `btn-tonal` | no | T1, T2 |
| 83 | `src/components/reporting/VendorQuotesCompareView.tsx:258` | V15 | `btn-primary` | yes (had look) | T1, T2 |
| 84 | `src/components/reporting/WarrantyRegisterPanel.tsx:123` | V7 | `btn-tonal` | yes (had look) | T1, T2 |
| 85 | `src/components/reporting/WorkOrdersView.tsx:129` | V4 | `btn-tonal` | no | T1, T2 |
| 86 | `src/components/reporting/WorkOrdersView.tsx:173` | V6 | `btn-primary` | no | T1, T2 |

## ToolsCatalog before and after

| File and line | Before | After | Proving test |
|---|---|---|---|
| `src/components/platform/ToolsCatalog.tsx:325` (before), `:325-327` (after) | `<button className={cn(...)} aria-label={...}>` with no `type`, no own `onClick`, no `disabled` | `<button type="button" disabled={!tool.implemented} onClick={event => { event.stopPropagation(); if (tool.implemented) setActiveSandbox({ id: tool.id, name: tool.name }); }} className={cn(...)} aria-label={...}>` | T4 |

## Tests run

Command (focused only, touched tests):

```
NODE_ENV=test SYSTEM_SALT=test-ledgerflow-salt-32b-deterministic node --no-concurrent-sparkplug --no-concurrent-recompilation --import tsx --test --test-force-exit --test-timeout=300000 src/tests/p19-buttons-clickables.test.tsx src/tests/bank-holidays-view.test.tsx src/tests/aged-receivables-by-rep-view.test.tsx
```

Result: 7 tests, 4 suites, 7 pass, 0 fail. `npx tsc --noEmit` passed. `npx eslint` passed on the new test and on the touched representative TSX files (`ToolsCatalog.tsx`, `BankHolidaysReportView.tsx`, `AgedReceivablesByRepReportView.tsx`, `AccountantExportPackView.tsx`). `git diff --check` is run before commit.

Browser-only checks were not run locally: Playwright Chromium cannot start in this VM (missing `libglib-2.0.so.0`). CI runs them.

## Areas left (with counts)

These are real remaining faults or unbatched local patterns. They were not half-changed; no control in them was touched.

- **Disabled-look gaps (native `<button>` with `disabled` and no `.btn-*` class or `disabled:` utility), current scan: 177.** By area: platform 72 (includes Settings), ledger 34, reporting 20, intelligence 11, common 8, inventory 6, finance 5, hr 4, purchases 4, ui 4, layout 3, sales 3, assets 1, onboarding 1, support 1. Reporting's remaining 20 are compact/local controls (examples: `ReportTableScroll.tsx:157-158`, `ExportTemplateControls.tsx:40`, `CustomerTaxCertificatesView.tsx:69`, `VendorTaxRecordsView.tsx:46`, `VendorWithholdingView.tsx:58`, `DiscountMismatchView.tsx:58`, `ReportNote.tsx:69`). They need a separate by-area batch with compact button sizing checked; they were not blindly replaced.
- **Raw native buttons with local classes:** 1,728 buttons still do not use a `.btn-*` class (current scan). Many are compact, segmented, icon-only or intentional variants; these are not all faults and need area-by-area review.
- **Custom clickable gaps left: 2** — `src/components/charts/ChartDragBrush.tsx:31` (pointer-only brush range, no keyboard equivalent) and `src/components/intelligence/ProjectProfitMatrix.tsx:36` (BarChart `onClick` selection, no keyboard alternative). Both are in other modules; fixing them needs a keyboard interaction design, so they are left for their own batch.
- **Custom clickables checked and found not faulty in this pass:** modal backdrops in ledger/platform/purchases/sales/transactions; `role="presentation"` wrappers; cards with a nested real button (`ReconciliationView.tsx:234,418`, `FiscalPeriodManager.tsx:177`, `ProjectsView.tsx:150`, `Vault.tsx:454`, `PivotSheetView.tsx:241`); `TanStackDataGrid.tsx:680` (keyboard props present); `WorkspaceSwitcher.tsx:92` (option in a listbox).
- **Links:** no real link-as-button or button-as-link faults found in this pass; none changed.
- **Other modules not audited button-by-button:** Sales/Purchases, Banking/Reconciliation, Journal/Accounts, Inbox/Documents/Support, Payroll/Inventory/Assets/Projects, public pages and remaining Platform/Settings screens. Counts above show where the disabled-look gaps are concentrated; these areas need their own P1.9 batches.

## Remaining work for a human

- Review the draft PR and wait for CI (browser/visual checks do not run in this VM).
- Confirm that the compact report controls left in reporting (20 disabled-look gaps, plus the 89 distinct local class strings in 82 files) should get a smaller compact button token rather than the default 44px `.btn-tonal`; this batch did not invent one.
- Decide the keyboard interaction for the two chart custom clickables before fixing them.
- Do not merge or tick #1333 P1.9 from this batch; other areas remain.
