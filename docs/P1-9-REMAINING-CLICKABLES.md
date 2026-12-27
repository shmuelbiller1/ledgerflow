# P1.9 remaining custom clickables and their reasons

**2026-12-26:** This list is from branch `ai3/p19-batch-9` (commit `6a3bad8f5`), which has the lowest `customClickable` count: **91** across **51** files. The ceiling in `docs/frontend-control-inventory-baseline.json` is 116. The real count on this branch is 91, so once these PRs land the ceiling can be lowered to the merged count. This document does not change the baseline file.

`TODO` marks a real gap on this branch that must move next. It is not a reason to stay.

| File | Count | Reason |
| --- | ---: | --- |
| `src/areas/platform/ui/OldLabelConversion.tsx` | 2 | Native control: the two `AsyncButton` controls render native `<button>` elements through the shared primitive. |
| `src/areas/purchases/ui/BillFooter.tsx` | 3 | Native control: the three `AsyncButton` controls render native `<button>` elements through the shared primitive. |
| `src/areas/stock/ui/InventoryItemDialog.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={requestClose}`) is a real gap and must move next. |
| `src/components/charts/ChartDragBrush.tsx` | 1 | Drag or brush surface: the `div role="group"` with `onPointerDown`/`onPointerMove`/`onPointerUp` is the brush, so the pointer is the input. |
| `src/components/common/CategoryWhyPopover.tsx` | 2 | TODO: the `role="presentation"` wrapper `div` (`stopPropagation`) and the fixed backdrop `div` (`onClick` close) are real gaps and must move next. |
| `src/components/common/PartyRowActions.tsx` | 1 | TODO: the `span role="presentation"` (`onClick` `stopPropagation`) is a real gap and must move next. |
| `src/components/dev/ComponentGallery.tsx` | 1 | Native control: the `AsyncButton` demo row renders native `<button>` elements through the shared primitive. |
| `src/components/finance/CurrencyConverter.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={onClose}`) is a real gap and must move next. |
| `src/components/finance/FiscalPeriodManager.tsx` | 1 | TODO: the `role="presentation"` period card `div` (`onClick` selects the period) is a real gap; the inner `button` is the accessible control. |
| `src/components/finance/IntercompanyManager.tsx` | 2 | TODO: the `motion.div` backdrop (`onClick={closeTransferModal}`) is a real gap; the `AsyncButton` post control is a native button. |
| `src/components/finance/PlaidConnectButton.tsx` | 2 | Native control: the two `ConnectButton` components render local native `<button>` elements. |
| `src/components/finance/TaxManager.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={requestCloseTaxModal}`) is a real gap and must move next. |
| `src/components/forensics/DocumentEntanglement.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={onClose}`) is a real gap and must move next. |
| `src/components/forensics/Vault.tsx` | 4 | TODO: the `motion.div` document card (`onClick` selects the document) and `motion.div` backdrop are real gaps; the two `AsyncButton` controls are native buttons. |
| `src/components/intelligence/AICommandCenter.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={onClose}`) is a real gap and must move next. |
| `src/components/intelligence/DiagnosticConsole.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={onClose}`) is a real gap and must move next. |
| `src/components/intelligence/FloFeedbackDialog.tsx` | 1 | TODO: the `div aria-hidden="true"` backdrop (`onClick={close}`) is a real gap and must move next. |
| `src/components/intelligence/IntelligenceCenter.tsx` | 1 | TODO: the `motion.div` mobile menu backdrop (`onClick` closes the menu) is a real gap and must move next. |
| `src/components/intelligence/ProjectProfitMatrix.tsx` | 1 | Chart point: the Recharts `BarChart` `onClick` selects a project, and keyboard access is being added in a separate PR. |
| `src/components/layout/CommandPalette.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={onClose}`) is a real gap and must move next. |
| `src/components/layout/DrillDownModal.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={onClose}`) is a real gap and must move next. |
| `src/components/layout/ShortcutOverlay.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={onClose}`) is a real gap and must move next. |
| `src/components/layout/TemplateSelector.tsx` | 2 | Native control: the two `AsyncButton` controls render native `<button>` elements through the shared primitive. |
| `src/components/ledger/BankFeedImport.tsx` | 2 | TODO: the two `role="presentation"` `div` wrappers (`onClick`/`onKeyDown` `stopPropagation`) are real gaps and must move next. |
| `src/components/ledger/ChartOfAccountsView.tsx` | 1 | TODO: the fixed `div role="presentation" aria-hidden="true"` backdrop (`onClick` closes options) is a real gap and must move next. |
| `src/components/ledger/JournalEntryModal.tsx` | 3 | TODO: the `motion.div` backdrop is a real gap; the `motion.button` suggestion chip and `AsyncButton` submit render native buttons. |
| `src/components/ledger/Ledger.tsx` | 2 | Native control: `TabButton` and `AsyncButton` both render native `<button>` elements. |
| `src/components/ledger/MagicEntry.tsx` | 2 | TODO: the `div role="presentation" aria-hidden="true"` backdrop is a real gap; the `AsyncButton` save renders a native button. |
| `src/components/ledger/PivotSheetView.tsx` | 1 | Native control: the table row (`<tr>`) toggles with its inner `aria-expanded` `<button>`; wrapping the row in a button would break the table. |
| `src/components/ledger/ReconciliationView.tsx` | 6 | TODO: the `motion.div` bank card, `div role="presentation"` bank line and fixed backdrop `div` are real gaps; `motion.button` and the two `AsyncButton` controls render native buttons. |
| `src/components/ledger/StatementImporter.tsx` | 1 | Native control: the `AsyncButton` import control renders a native `<button>` through the shared primitive. |
| `src/components/ledger/TimeMachine.tsx` | 1 | Native control: the `AsyncButton` create-branch control renders a native `<button>` through the shared primitive. |
| `src/components/ledger/TransactionGridBody.tsx` | 7 | TODO: seven `role="presentation"` popover panel `div`s with `stopPropagation` are real gaps and must move next. |
| `src/components/ledger/TransactionGridShared.tsx` | 1 | TODO: the `div role="presentation"` row with `onClick`/`onDoubleClick` focus and edit is a real gap and must move next. |
| `src/components/migration/QBOMigrationWizardView.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={onClose}`) is a real gap and must move next. |
| `src/components/planning/BudgetManager.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={closeBudgetModal}`) is a real gap and must move next. |
| `src/components/platform/ToolsCatalog.tsx` | 1 | TODO: the `motion.div` tool card (`onClick` opens the sandbox) is a real gap and must move next. |
| `src/components/platform/settings/BackupExportSettings.tsx` | 5 | Native control: the five `AsyncButton` controls render native `<button>` elements through the shared primitive. |
| `src/components/platform/settings/DimensionsSettings.tsx` | 1 | Native control: the `AsyncButton` save control renders a native `<button>` through the shared primitive. |
| `src/components/platform/settings/LabelTreeControls.tsx` | 1 | Native control: the `AsyncButton` convert control renders a native `<button>` through the shared primitive. |
| `src/components/platform/settings/SecuritySettings.tsx` | 5 | Native control: the five `AsyncButton` controls render native `<button>` elements through the shared primitive. |
| `src/components/projects/ProjectsView.tsx` | 4 | TODO: the `motion.div` project card (`onClick` selects the project) is a real gap; the three `AsyncButton` controls render native buttons. |
| `src/components/purchases/BillModal.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={requestClose}`) is a real gap and must move next. |
| `src/components/purchases/PurchaseOrderLines.tsx` | 1 | Native control: the native table row (`<tr>`) has only an Enter-key shortcut and native inputs; it is not a pointer clickable and needs no shared button. |
| `src/components/sales/InvoiceModal.tsx` | 1 | TODO: the `motion.div` backdrop (`onClick={requestClose}`) is a real gap and must move next. |
| `src/components/sales/InvoiceModalOptionsAndFooter.tsx` | 4 | Native control: the four `AsyncButton` controls render native `<button>` elements through the shared primitive. |
| `src/components/transactions/InlineEntryRow.tsx` | 1 | Native control: `AccountChoice` renders a native `<select>` (or `<output>`), so a shared button would break it. |
| `src/components/ui/ConfirmButton.tsx` | 1 | Native control: `ConfirmButton` wraps the shared `AsyncButton`, which renders a native `<button>`. |
| `src/components/ui/ModalShell.tsx` | 1 | TODO: the shared modal backdrop `motion.div` (`onClick={onClose}`) is a real gap and must move next. |
| `src/components/ui/TanStackDataGrid.tsx` | 1 | Native control: the native table row (`<tr>`) selects the active row and uses the grid keyboard navigation; a shared button would break the table row. |
| `src/core/layout/RootLayout.tsx` | 1 | TODO: the mobile/tablet backdrop `div role="presentation" aria-hidden="true"` (`onClick={toggleSidebar}`) is a real gap and must move next. |
| **Total** | **91** | **51 files: 31 TODO, 20 stay with a stated reason.** |
