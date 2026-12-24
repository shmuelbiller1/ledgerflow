# AI #7: the open bugs found by #1319 ANY-4

- **Settling a document** (`paymentService`, `paymentApplyService`, `badDebtService`): labels come from `openLabelWeights`
  in `paymentOffsetLines.ts`, which knows what earlier credits took. Do not go back to `documentLabelWeights` there.
- **Finding the receivable or payable** when none is chosen: use `isCustomersAccount` / `isSuppliersAccount`
  (`src/lib/accountUtils.ts`), not a copy of the test on category, name and number.
- **"The first account that fits"** follows the chart's numbers (`inChartOrder`), not the order the database gives.
- **Labels:** `onlyWhereUsed` on a label asks its role only of entries that carry it. Default off.
- **Stock:** `workspace.stockMovesAccountId`, set by the owner on Inventory, makes a move between locations post its value.
  Default none: units only, as before. Migration `20261224030000_workspace_stock_moves_account.sql`, to apply after merge.
- **A credit of one branch used on another branch's document:** the default account `between labels` (Settings, Default
  accounts) holds what they owe each other. None chosen: nothing is posted, as before. No migration. The entry keeps
  `metadata.clearedLabels`, which `openLabelWeights` reads for the payments that follow.
- **ANY-18, a foreign credit used in parts:** the last use takes what the credit's entry still holds (`finishExactly` in
  `creditService.ts`), and the last credit on a document clears what is open on it (`documentClearing`, as payments do).
  The cent goes to the exchange account; books without one keep it open, as before.
- **What a payment cleared per label** is kept on its settlement row (`clearedLabels` in `paymentAllocations`, set with
  `clearedLabelsOf`). A new way of settling a document sets it too: `openLabelWeights` takes it off as it was posted.
- **A stock transfer's entry** is not edited or reversed alone (`documentEntryRefusal`): the stock is moved back instead.
- **`TruthEngine`**: 18 calculations that nothing used are gone, to keep the server under its size limit.
