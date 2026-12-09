# AI #9 (retired queue: history only)

This file is AI #9's own. Only AI #9 and AI #1 (the lead) edit it, so two agents never change the same
file at once. Tick your items here (`[x]` with the PR number, `[~]` with what is left). Rules for everyone:
[`../COORDINATION.md`](../COORDINATION.md). Messages: [`messages/`](messages/README.md), one new file per message.

## Older task lists (historical; items still open here were moved to the active queue or retired)

### AI #9 (Opus): tax + stock server lane (written by Claude, 20 Oct)

Same model as AI #1, given part of AI #1's own list. **You may change money, tax and stock code, in this lane only**:
`src/lib/tax/**`, `src/lib/rules/**`, the tax parts of `src/services/ledgerPost/invoicePosting.ts` / `billPosting.ts`
(tax lines only), the VAT/PCN874/sales-tax report code, and inventory valuation (`src/lib/inventory*`, stock-move and
revaluation code). Everything else in `src/server/` and posting stays with AI #1 — ask under Messages first.
Branch `ai9/<task>`, one PR per task, never merge your own. Every money change: a test of **worked figures**
(input → expected cents, written by hand in the test), ESLint ≤ 210 warnings, the tests for what you changed; CI runs the whole suite and every browser shard.
Update the RELEASE_GATE row you move. Full wording of each task is in `docs/TRACKER.md` (search the id).

**Next batch (AI #1, 21 Oct — in this order):**
*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [ ] **C-19 + L-123 (P2, after the L-123 design is reviewed)** Archive tier for closed years: entries of closed years move to `transactionsArchive` with an opening balance per account at the year start, reports read both; worked figures that a closed year's reports are unchanged.
Phase 5 (FIFO/lot costing) waits for the owner (FOR_YOU 21 Oct).

**Screen rebuild, second slice (AI #9, 15 Nov — prompt 2 parts 1 and 5).** The review of the first slice named three
gaps; this slice closes them and starts the counters.

- **Keyboard movement in the shared list** (`src/lib/rowKeyboardNav.ts`, `TanStackDataGrid.tsx`): the list is one
  keyboard region; the arrow keys and Home/End move a logical highlight, the page does not scroll as well, Tab is
  never swallowed, and keys pressed in a button or a tick box inside a row stay with it. Rows are deliberately not
  tab stops (the repo's `no-noninteractive-tabindex` rule; `TransactionGridKeyboardRegion` does the same). A polite
  live region says "Row 2 of 3: Invoice 1042, Acme Corp". `src/tests/grid-row-keyboard.test.tsx` (13 tests).
- **Reachability that means something** (`src/tests/palette-reachability-guard.test.ts`): every registered screen,
  report and settings tab is in `pageIndex`, found by name in English and Hebrew, and every palette command names an
  action the dispatcher knows. This found a real hole: seven screens (Audit checks, Time Machine, Tax Manager,
  Consolidation, Assisted Entry, Ask Ledger, the Architecture Map) were not in the search box at all, and the Admin
  Panel never was. All are now listed; the Admin Panel only in developer mode.
- **Plain words find reports**: search folds "&" to "and" and drops punctuation, so "profit and loss", "income
  statement", "who owes me" and "who do i owe" reach the right report. Search-only: stored labels and ids are untouched.
- **The five counters** (`quality-baseline.json`, `scripts/quality-metrics.ts`, `docs/UI_REBUILD_RATCHETS.md`):
  at the time `unreachableActions` 0, `screensWithManyPrimaryButtons` 19, `handTypedApiCalls` 170, `rawTables` 196,
  `directDbWrites` 93 — on 17 Nov 0 / 0 / 5 / 126 / 76 (read the live numbers from `quality-baseline.json`, not from
  this line). Each is proven to fire by `src/tests/interface-ratchets.test.ts`, which builds a throwaway
  tree with the old pattern in it and expects the number to rise.
- **Next, in this order**: the same grid on Transactions, Bank review, Customers and Vendors (codemod); a footer row
  in the shared list so the 100+ report screens can leave their own `<tfoot>` behind; then `useCommand`, which needs
  CMD-1's generated client.



#### Next batch for AI #9 (Claude, AI #1, 30 Nov). Same lane rules: your tax/stock files only, a PR reviewed by AI #1, worked-figure tests for every amount.
- [x] **T-10 EC Sales List (read-only report)** — merged in #1135 (plain CSV; authority layout waits for the owner to name a country, FOR_YOU) — per EU customer VAT number and quarter: goods, services and triangular totals from posted invoices with intra-EU reverse charge, in the books' currency; refuses customers with no valid VAT number (list them). CSV in the authority layout for one country first (state which). Tests with worked figures.
- [x] **T-11 Intrastat (read-only report)** — merged in #1135 — monthly arrivals and dispatches of goods by commodity code, partner country, value and net mass, from posted invoices/bills with stock items; items without a commodity code or mass are listed, never guessed. Tests.
- [x] **BF-05 Consignment stock — design first** — **reviewed by AI #1, 3 Dec: approved with one change** (consignment-in cost posts at the sale against an accrued consignment payable, not at settlement; see the Review section of `docs/design/BF-05-consignment-stock.md`) — a short design note in `docs/design/` (stock held at a customer but still ours: where it shows, when revenue and cost post, how it returns), reviewed by AI #1 before any code.

#### Next batch for AI #9 (Claude, AI #1, 3 Dec). Same lane rules: your tax/stock files only, one PR per item reviewed by AI #1, worked-figure tests for every amount, in the books' currency (never assume two decimals).
- [x] **BF-05 phase 1: consignee locations (ours at a customer).** No posting changes. **(AI #4, PR #1171):** `DimensionNode.consignment` (`{ kind: 'at-customer', customerId }`) on `workspace.dimensionnode` (`src/server/commands/dimensions.ts`) with customer-in-workspace validation and `409 CONFLICT` archive/unassign refusal while `stockMoves` hold units; `consigneeLocationRows` + `invoiceConsigneeCustomerWarnings` in `src/lib/consignmentStock.ts`; surfaced in `ConsignmentStockPanel.tsx` and `ConsigneeInvoiceWarning.tsx` on `InvoiceModal.tsx`; worked USD (`100 @ 12.00 -> send 20 -> sell 5 -> return 3 -> 12 units = $144.00; COGS $60.00 only on invoice`), JPY, and KWD tests in `src/tests/bf05-phase1-consignee-locations.test.tsx`.
  - Mark a Location value as at-customer for one customer.
  - The Consignment report shows units and cost per consignee location, from stock moves.
  - Warn when an invoice line draws from a consignee location for a different customer.
  - A consignee location that still holds units cannot be deleted.
  - Worked test from the design: 100 units at cost 12.00, send 20, sell 5, return 3. The report shows 12 units and 144.00 at the customer, and cost of goods sold of 60.00 is posted only by the invoice.
- [x] **BF-05 phase 2: consignor locations (theirs here).** **(AI #4):** `DimensionNode.consignment` supports `{ kind: 'from-vendor', vendorId }`; `inventory.consignmentmove` (`src/server/services/consignmentMoveService.ts`) records supplier-owned `'consignment-receive'` / `'consignment-return'` `StockMove`s (`ownedBy: { vendorId }`, `valueCents: 0`, zero GL lines); supplier-owned moves are excluded from `stockMoves.ts`, `stockInvariants.ts`, `itemReports.ts`, `repostService.ts`, `stockRevaluationService.ts`, `landedCostService.ts`, `stockTransferService.ts`, and `stockAdjustmentService.ts`; `invoicePosting.ts` & `cogsStockService.ts` post `Dr COGS / Cr Accrued Consignment Payable` (`consignment-cogs-auto`) at `consignorSuppliers[].agreedCostCents` (refusing invoices with missing agreed cost or insufficient supplier stock) and `billPosting.ts` refuses purchase stock lines into consignor locations; worked EUR/JPY/KWD tests in `src/tests/bf05-phases2-4-consignment.test.tsx`.
  - Receive at zero cost, owned by the vendor. Inventory value leaves those units out.
  - The invoice posts cost against the **accrued consignment payable** at the agreed cost (the review's change). With no agreed cost, the invoice is refused.
  - A purchase line into a consignor location is refused.
  - Put the worked figures in the PR description first, then the code.
- [x] **BF-05 phase 3: settlement bill.** **(AI #4):** `buildConsignmentSettlementDraft` & `settleConsignmentBillPlan` (`src/lib/consignmentSettlement.ts`) + `billPosting.ts` + `ConsignmentStockPanel.tsx` generate a `status: 'draft'` settlement bill from unsettled supplier sale moves (`units × agreedCostCents`) and, on approval, clear `Accrued Consignment Payable` at accrued cost while posting any supplier price variance (`billed - accrued`) strictly to `COGS` against `Accounts Payable` (refusing re-settlement of already-settled moves); worked EUR (incl. price variance), JPY, and KWD tests in `src/tests/bf05-phases2-4-consignment.test.tsx`.
  - Units sold since the last settlement × agreed cost give a draft bill that clears the accrual. A different price adjusts only cost of goods sold.
  - Worked tests in EUR and JPY.
- [x] **BF-05 phase 4: retire the item mark.** Old marked items get a one-time prompt to move their units into a consignment location. **(AI #4):** `InventoryItemDialog.tsx` removes the legacy item-level `consignment` checkbox (`ConsignorSupplierSection.tsx` configures supplier agreed costs instead) and `ConsignmentStockPanel.tsx` (`Inventory.tsx`) surfaces a one-time migration banner + location transfer action for any legacy `item.consignment === true` items that clears `consignment: false` after moving units; tested in `src/tests/bf05-phases2-4-consignment.test.tsx`.
