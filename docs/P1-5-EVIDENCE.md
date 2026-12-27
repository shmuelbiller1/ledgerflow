# P1.5 evidence: focus, touch targets and loading feedback

Issue: #1333 P1.5. Branch: `ai3/p1-5-focus-touch-loading`.
Rule checked: visible focus, keyboard operation, touch targets and loading feedback; keep reduced
motion, RTL and screen-reader semantics. No permission, rule, limit, baseline or timeout changed.

## Shared changes (existing design-system values only)

| Shared item | What changed | Value reused |
| --- | --- | --- |
| One focus style | In high contrast, inset rings stay inside their clipping parent (`outline-offset: -3px`) instead of switching to the outer `3px` offset. | Existing `--focus` ring and the existing 3px high-contrast ring width; no new colour. |
| One touch size | New `.dialog-close` class for dialog close controls. | Existing `--lf-control-height: 2.75rem` (44px) token and existing `inline-flex` centering. No new size. |
| One loading sign | Raw waiting buttons replaced by the shared `AsyncButton`. | Existing `AsyncButton`: `Loader2` spinner, `aria-busy="true"`, disabled while pending, one press at a time. Existing `sm` (36px compact desktop) and `md` (44px) sizes. |

Screens that were already right were not restyled: the global `:focus-visible` ring, the phone 44px
media rule, `AsyncButton`, `LoadingState`, `useDialog` focus trap/Escape/restore, and dialog close
buttons that already had `min-h-11 min-w-11` or `btn-icon` (for example `StockRevalueDialog`,
`PayrollImportDialog`, `FloFeedbackDialog`, `ReceiptFollowUpInbox`, `NotificationDrawer`).

## Faults found and fixed

### 1. Focus ring could be cut off in high contrast

- **File and line:** `src/index.css:456` high-contrast rule set `outline-offset: 3px !important`,
  overriding the inset rule that was at `src/index.css:466` (now line 472) for `.focus-ring-inset`
  and focusable scroll regions. A control that fills an `overflow-hidden` parent can use the inset
  ring: for example `src/components/ledger/ReconciliationView.tsx:250` (selectable row with
  `overflow-hidden focus-ring-inset`).
- **Before:** in high contrast the ring moved outside the control and could be clipped by the
  parent's edge, so keyboard focus could be invisible.
- **After:** `src/index.css:477` adds a high-contrast inset rule (`outline-offset: -3px
  !important`) for `.focus-ring-inset` and the focusable scroll-region selector. Normal contrast
  keeps `-2px`; light and dark keep `--focus`.
- **Proof:** `src/tests/p15-focus-touch-loading.test.tsx` — "high contrast keeps inset focus rings
  inside clipping parents". Existing browser checks `e2e/q3-visible-focus.spec.ts` and
  `e2e/design-system-interactions.spec.ts` cover visible focus in the rendered app (not run
  locally; see below).

### 2. Dialog close controls had touch targets below 44px

The audit found 54 close controls across 50 dialog/drawer components sized only by padding or a
small icon (`p-1`, `p-1.5`, `p-2`, `p-3` with a 16px icon, `w-10 h-10`, or no padding). On a
touch screen wider than 767px the phone media rule does not apply, so these targets were about
18–40px. Examples:

| File | Before line(s) | Before class shape |
| --- | --- | --- |
| `src/components/intelligence/DiagnosticConsole.tsx` | 165 | no padding or size; 18px icon |
| `src/components/platform/ApiHubKeys.tsx` | 229 | `p-1 px-1.5` (about 26px) |
| `src/components/inventory/StockAdjustDialog.tsx` | 123 | `p-1` (about 28px) |
| `src/components/ui/BulkPaymentDialog.tsx` | 70 | `p-1` (about 28px) |
| `src/components/purchases/ExpenseClaims.tsx` | 348 | `p-1` (about 28px) |
| `src/components/purchases/PaymentRunDialog.tsx` | 172 | `p-1` (about 28px) |
| `src/components/sales/ReceivePaymentModal.tsx` | 369 | `p-1` (about 28px) |
| `src/components/inventory/CategoryManagerDialog.tsx` | 58 | `p-1` (about 28px) |
| `src/components/inventory/StockCountDialog.tsx` | 84 | `p-1` (about 28px) |
| `src/components/inventory/StockHistoryDialog.tsx` | 105 | `p-1` (about 28px) |
| `src/components/assets/TransferAssetDialog.tsx` | 120 | `p-1` (about 28px) |
| `src/components/assets/DisposeAssetDialog.tsx` | 106 | `p-1` (about 28px) |
| `src/components/assets/FixedAssetsView.tsx` | 391 | `p-1.5` (about 28px) |
| `src/components/sales/InvoiceEmailDialog.tsx` | 97 | `p-1` (about 24px) |
| `src/components/sales/WriteOffModal.tsx` | 83 | `p-1` (about 28px) |
| `src/components/sales/EstimateDepositDialog.tsx` | 84 | `p-1` (about 28px) |
| `src/components/sales/OrderDeliveryDialog.tsx` | 158 | `p-1` (about 28px) |
| `src/components/sales/OrderInvoiceDialog.tsx` | 98 | `p-1` (about 28px) |
| `src/components/ledger/MergeAccountDialog.tsx` | 81 | `p-1` (about 28px) |
| `src/components/common/MergePartyDialog.tsx` | 81 | `p-1` (about 28px) |
| `src/components/common/PartyModal.tsx` | 218 | `p-1` (about 28px) |
| `src/components/common/OpeningDocumentsDialog.tsx` | 158 | `p-1` (about 28px) |
| `src/components/common/StagedAttachmentsField.tsx` | 230 | `p-1.5` (about 28px) |
| `src/components/hr/PayrollModals.tsx` | 91, 301 | `p-1.5` (about 28px) |
| `src/components/banking/CashMovementDialog.tsx` | 142 | `p-1.5` (about 28px) |
| `src/components/banking/TransferModal.tsx` | 189 | `p-1.5` (about 28px) |
| `src/components/platform/settings/RulesSettingsView.tsx` | 368, 445 | `p-1.5` (about 28px) |
| `src/components/platform/settings/TeamSettings.tsx` | 484 | `p-1` (about 26px) |
| `src/components/purchases/PurchaseOrdersView.tsx` | 623, 690 | `p-1.5` (about 28px) |
| `src/components/purchases/ReceiptEmailInboxModal.tsx` | 257 | `p-1.5` (about 28px) |
| `src/components/reporting/RegisteredReportExplorer.tsx` | 256 | `px-2.5 py-1.5 text-xs` (about 28px) |
| `src/components/system/HealthCheckModal.tsx` | 47 | `p-2` (about 36px) |
| `src/components/inventory/CogsDialog.tsx` | 73 | `p-2` (about 36px) |
| `src/components/platform/ToolSandbox.tsx` | 190 | `p-3` with 16px icon (about 40px) |
| `src/components/ledger/Ledger.tsx` | 463 | `p-2` (about 36px) |
| `src/components/ledger/JournalEntryModal.tsx` | 522 | `p-2` (about 36px) |
| `src/components/ledger/StatementImporter.tsx` | 504 | `p-2` (about 36px) |
| `src/components/ledger/MagicEntry.tsx` | 441 | `p-2` (about 36px) |
| `src/components/ledger/BankFeedImport.tsx` | 354 | `w-10 h-10` (40px) |
| `src/components/finance/TaxManager.tsx` | 528 | `w-10 h-10` (40px) |
| `src/components/finance/CurrencyConverter.tsx` | 145 | `p-2` with 20px icon (about 36px) |
| `src/components/finance/PaymentsView.tsx` | 221 | `p-1.5` with 16px icon (about 28px) |
| `src/components/transactions/SplitEditor.tsx` | 158 | `p-2` (about 36px) |
| `src/components/transactions/TransactionEditModalView.tsx` | 98 | `p-2` with 18px icon (about 34px) |
| `src/components/projects/ProjectsView.tsx` | 424, 537 | `p-2` (about 36px) |
| `src/components/intelligence/IntelligenceCenter.tsx` | 452 | `p-1` with 13px icon (about 21px) |
| `src/components/ui/PdfPreviewModal.tsx` | 140 | `p-2` (about 36px) |
| `src/components/ui/SavedViewsManagerModal.tsx` | 249, 726 | `p-2` (about 36px); `px-4 py-1.5` (about 28px high) |
| `src/components/legal/LegalModal.tsx` | 186 | `px-5 py-2` (about 32px high) |

- **After:** every control listed above now carries `dialog-close` from `src/index.css:252`, which
  sets `min-height` and `min-width` to `var(--lf-control-height)` (44px) and centers the icon.
  Existing padding, radius, colour and hover styles stay as they were. A wider control such as
  "Close" in `SavedViewsManagerModal` keeps its text and gets the same 44px minimum.
- **Proof:** `src/tests/p15-focus-touch-loading.test.tsx` — "dialog close controls use one 44px
  target based on the existing control height token" and "every audited dialog close button
  carries the shared touch target" (source contract over all 50 files).

### 3. Waits with only a disabled button and no loading sign

| Screen / file | Before line(s) | Before fault | After |
| --- | --- | --- | --- |
| Transactions selection bar — `src/components/transactions/SelectionBar.tsx` | 109 (Apply), 126 (Set) | Raw `button.btn-primary`/`button.btn-tonal` disabled while `accountBusy`/`labelBusy`; label did not change, no spinner or `aria-busy`. | `AsyncButton` at lines 109 and 126 with `loading={accountBusy}` / `loading={labelBusy}`, spinner + `aria-busy`, and the existing duplicate-save guard. |
| Time — hourly rates — `src/components/collaboration/TimeRatesPanel.tsx` | 57 (Remove), 74 (Set the rate) | Raw buttons awaited `PUT /time/rates`; Set the rate was disabled only for invalid input and showed no spinner; Remove stayed clickable while saving. | Shared `pending` state; `AsyncButton` at lines 62 (Remove, ghost `sm`) and 79 (Set the rate, secondary `md`), with spinner, `aria-busy`, disabled while pending. |
| Time — `src/components/collaboration/TimeView.tsx` | 280 (Log it), 291 (Submit my time), 303–304 (Approve / Send back), 309 (Approve all), 377 (Remove), 403 (Make draft invoice) | `log` and `makeInvoice` set `busy` and disabled controls, but no button showed a pending sign. `move` and `remove` did not guard at all: repeated presses could send duplicate requests. Raw buttons also used `px-3 py-1.5` (about 32px) without the shared size. | `AsyncButton` at current lines 287, 298, 310, 311, 316, 384 and 410. A shared `guard` (lines 153–157) allows one action at a time and each button shows the spinner and `aria-busy` while its request runs. Row actions use the existing compact `sm` size; main actions use the standard 44px size. |

- **Proof:** `src/tests/p15-focus-touch-loading.test.tsx` — rendered tests:
  - "SelectionBar Set shows a spinner and aria-busy while a bulk save runs"
  - "TimeRatesPanel Set the rate waits with the shared loading sign"
  - "TimeView Approve waits with the shared loading sign and blocks a duplicate request"
  - "TimeView Log waits with the shared loading sign while the entry is saved"

## Checks run

- `npx eslint` on all changed TypeScript/TSX files — passed (exit 0).
- `npx tsc --noEmit` — passed (exit 0).
- Focused unit tests (all passed, 30 tests; DB-backed time tests skipped locally because
  `LF_TEST_DATABASE_URL` is not set):
  `src/tests/p15-focus-touch-loading.test.tsx`, `src/tests/one-press-at-a-time.test.tsx`,
  `src/tests/time-tracking.test.tsx`, `src/tests/design-system-contract.test.ts`.
- `src/tests/p15-focus-touch-loading.test.tsx` re-run after adding the hourly-rate case — 7 passed.

## Still needs a human / CI

- Local Playwright cannot launch Chromium in this workspace (`libglib-2.0.so.0` missing), so
  `e2e/q3-visible-focus.spec.ts`, `e2e/design-system-interactions.spec.ts`,
  `e2e/phone-targets.spec.ts` and the phase-9 matrices were not run locally. CI must run them.
- The high-contrast focus fix has a source contract test here, but no rendered browser check was
  run on this machine; a person should confirm a focused `ReconciliationView` row and a focusable
  scroll region with high contrast on.
- Dialog close controls were checked by source contract and typecheck, not by opening each dialog;
  a person should spot-check a few dialogs at tablet width and with keyboard Tab.
- The redesigned Time action rows (`AsyncButton` ghost/compact on Approve, Send back, Remove)
  keep their text and names; a person should confirm the row layout still looks right at 390px
  and 1280px, and in Hebrew RTL.
- No merge and no box ticked in this change.
