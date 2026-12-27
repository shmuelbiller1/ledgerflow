# P4.1 evidence: dialogs, menus and loading states

Scope: the dialogs, menus (action menu, filter popovers) and loading states pass against
`docs/DESIGN_SYSTEM.md` §5 (button/loading states, 44px targets), §9.1 (menu and popover variants)
and §11 (RTL, focus and touch). References #1333 and #1470. Branch:
`ai3/p4-1-dialogs-menus-loading`. No permission, rule, limit, baseline or timeout changed. No box
was ticked in #1333 or #1470.

## Fixes

| Area | Before | Fix | Where | Proof |
| --- | --- | --- | --- | --- |
| Action menu items | Plain `menuitem` rows were about 36px high; the checked Pivot toggle closed the menu; the selection-bar clear `X` was about 26px. | Every menu item has `min-h-11`; checked toggles stay open (`Pivot table`); clear selection is a 44px icon target. | `src/components/ledger/TransactionGridToolbar.tsx` | `src/tests/p12-menu-variants.test.tsx`; `src/tests/p41-dialogs-menus-loading.test.tsx` |
| Grid column filter popovers (8) | Raw `role="presentation"` panels: no dialog name, no focus entry, no Escape close or focus return; physical `left-0`/`right-0`; filter triggers and options under 44px; panels used `--ink` while the Columns dialog used `--surface`; amount panel used off-scale `p-5`. | One local `FilterPopover` built on the existing `useDialog`: labelled heading, focus entry, Escape close, focus return, `aria-haspopup`/`expanded`/`controls`; logical `start-0`/`end-0` and `text-start`; 44px triggers, options and actions; shared `--surface` panel and `p-4`; standard `.input-field` fields. | `src/components/ledger/TransactionGridBody.tsx` | `src/tests/p41-dialogs-menus-loading.test.tsx` (source contract; component needs the full virtual grid) |
| Saved-filters menu | Trigger had `aria-haspopup`/`aria-expanded` but no `aria-controls` link to its dialog. | Trigger names its panel id. | `src/components/ui/ListSavedFiltersMenu.tsx` | `src/tests/p12-menu-variants.test.tsx` |
| Why? popover | No `aria-expanded`/dialog role, no focus entry, no Escape close or focus return, physical `left-0`, trigger under 44px. | Uses `useDialog`: labelled dialog, focus entry, Escape close, focus return; `aria-haspopup="dialog"`/`expanded`/`controls`; logical `start-0`; 44px trigger. | `src/components/common/CategoryWhyPopover.tsx` | `src/tests/p41-dialogs-menus-loading.test.tsx` (rendered) |
| Make deposit dialog | Panel used `rounded-2xl` (16px) while the card radius is 12px; Cancel/Record buttons were bare about 36px; Record deposit changed to `Saving…` with no spinner or `aria-busy`; payment rows under 44px. | Panel uses `rounded-xl`; Cancel uses `.btn-tonal`; Record deposit uses `AsyncButton variant="primary" loading={busy}` with `loadingText`; payment rows and labels keep a 44px target. | `src/components/banking/MakeDepositDialog.tsx` | `src/tests/bank-line-deposit-ui.test.tsx` (rendered loading test); `src/tests/p41-dialogs-menus-loading.test.tsx`; `src/tests/dialog-keyboard-a259.test.tsx` |
| Report page loading | EC Sales List and Intrastat showed a bare `<p>Loading…</p>` (no skeleton, no status). | Both use the shared `LoadingState` skeleton. | `src/components/reporting/EcSalesListReportView.tsx`, `src/components/reporting/IntrastatReportView.tsx` | `src/tests/report-loading-skeleton.test.tsx`; `src/tests/eu-trade-report-views.test.tsx` |
| Report refresh loading sign | Full-history load buttons only changed their label; the provenance Refresh button had a spinner but no `aria-busy`. | `PurchaseItemTrendsView` and `BudgetActualReportView` use `AsyncButton variant="secondary" loading` (spinner + `aria-busy` + disabled); `ReportProvenanceNote` adds `aria-busy` while busy. | `src/components/reporting/PurchaseItemTrendsView.tsx`, `src/components/reporting/BudgetActualReportView.tsx`, `src/components/reporting/ReportProvenanceNote.tsx` | `src/tests/purchase-item-trends.test.tsx`; `src/tests/budget-actual-ui.test.tsx`; `src/tests/report-provenance-ui.test.tsx`; `src/tests/p41-dialogs-menus-loading.test.tsx` |

## Inventory after the change

`node scripts/frontend-control-inventory.mjs` (local snapshot): total 4,987; custom-clickable 104
(reviewed ceiling 116); hardcoded-color nodes 0; fields without `.input-field` 0; selected controls
without `.option-state` 0; `AsyncButton` consumers 31. Ratchets stay at or below their ceilings.

## Left for a later batch (found, not changed here)

- Dialog panel radius still uses `rounded-2xl` in several dialogs outside this pass
  (`HealthCheckModal`, `FloFeedbackDialog`, `QBOMigrationWizardView`, `ProductTour`, and others).
  Converting all dialogs is a wider visual change; only `MakeDepositDialog` was in this scope.
- Dialog close-button tap targets across 50 files belong to the open P1.5 PR #1818.
- `StockHistoryDialog` still shows text-only loading (`stockHistoryDialog.loading`) and is also
  touched by #1818; left untouched to avoid overlap.
- `FloQualityPanel` still shows a bare loading word in its card and `SandboxMatchFields` keeps
  inline loading text; both are agent/admin panels outside this small batch.
- The 8 grid filter popovers were verified by a source contract, not by rendering the full
  virtualized transaction grid in jsdom.

## Checks run

- `npx tsc --noEmit` — passed.
- `npx eslint` on all changed files — passed (0 errors; no warnings after removing an unused panel click handler).
- `src/tests/p12-menu-variants.test.tsx`, `src/tests/p41-dialogs-menus-loading.test.tsx`,
  `src/tests/report-loading-skeleton.test.tsx`, `src/tests/bank-line-deposit-ui.test.tsx` — 36 passed, 0 failed.
- `src/tests/eu-trade-report-views.test.tsx`, `src/tests/budget-actual-ui.test.tsx`,
  `src/tests/purchase-item-trends.test.tsx`, `src/tests/report-provenance-ui.test.tsx`,
  `src/tests/p41-dialogs-menus-loading.test.tsx` — 42 passed, 0 failed.
- `src/tests/dialog-keyboard-a259.test.tsx`, `src/tests/unsaved-changes-guard.test.tsx` — 22 passed, 0 failed.

## Not run / still needs CI

- Local Playwright Chromium cannot start in this workspace (`libglib-2.0.so.0` missing), so browser
  checks (`e2e/dialogs.spec.ts`, `e2e/phone-targets.spec.ts`, `e2e/p41-overlay-contrast-*.spec.ts`,
  RTL/theme matrices) were not run here. GitHub CI must run them.
- No live site, live database or real people/emails were used. All checks use local code and
  component fixtures.
- A person should spot-check the grid filter popovers at desktop and 390px, in light/dark and
  Hebrew RTL, because their layout changed from `--ink` to `--surface` and their triggers are 44px.
- Open PR #1818 (P1.5) touches `StockHistoryDialog`, which this PR does not touch. Open PR #1820
  (P1.9) touches `IntrastatReportView.tsx` and `EcSalesListReportView.tsx`; this PR edits the loading
  line in those two files, so a small merge conflict is possible.
