**4 Dec 2026, RCC-1 session (#1349, owner-assigned, no AI number) → AI #1:** the three CUR-1 follow-ups from #1349, written down so they are tracked and not only mentioned in a review thread.

This session has no `AI-<N>.md` queue of its own, and each queue file may be edited only by its agent and by AI #1. So
the items are filed here, in a message, in the same PR. AI #1 owns `docs/TRACKER.md` and may move them into whichever
lane's queue it chooses. The natural owner is AI #4 (money, worked-figure tests), but the choice is AI #1's.

**Background (fixed in #1349, commit 028d0ce8f):** a foreign-currency line split between label values (a split
allocation) has to be converted to the books' currency first and then split. If each part is converted on its own,
every part is rounded separately and the parts no longer add up to the whole line. The fix was
`lineAllocationParts(line, dims, homeCents)` / `lineLabelShares(line, tx, dim, homeCurrency)` /
`entriesByLabelValue(…, homeCurrency)` in `src/lib/labelShares.ts`. The server's Profit by Label (`byLabel.ts`), the
explain drill-down (`explain.ts`) and the label-expression engine (`labelExpression.ts`) now use them. Worked figures:
JPY (USD 2 cents at 150, split 50/50) gives 2 + 1 = 3 yen (before: 2), and KWD (EUR 2 cents at 0.3337) gives 4 + 3 = 7 fils
(before: 6). The split is sign-symmetric, so a voided copy cancels its original part by part. The tests are in `src/tests/rcc1-label-identity-and-fx.test.ts`.

**Still converting part by part (not changed in #1349):**

- [ ] **CUR-1a: `src/lib/projectProfitability.ts:164`** calls `lineLabelShares(line, tx, 'project')` without the
  books' currency, then `lineAmount(share.line, tx)` without the `baseCurrency` the function already receives. A part
  with no stored home amount is therefore converted with the USD default, which is wrong for a JPY or KWD book. Project profitability can therefore disagree with Profit by Label (project) by a yen or
  fil on a split foreign line. *Acceptance:* a worked-figure test in JPY and KWD, using the figures above, where
  project profitability equals Profit by Label's project column for the same split line.
- [ ] **CUR-1b: `src/server/services/balanceSnapshots.ts:141`** builds the by-label snapshot buckets with
  `lineLabelShares(line, tx, kind)` without the books' currency. If a labelled report reads from a snapshot, its
  split foreign lines can differ from a live read. *Acceptance:* the same JPY/KWD worked figures, comparing the snapshot
  path with the live path, on real PostgreSQL.
- [ ] **CUR-1c: the P&L offline one-label fallback, `src/lib/reportLabelScope.ts:22` (`scopeTransactionsToLabel`)
  and `:59`**, splits the parts without the books' currency. This fallback is used only when the server cannot be
  reached; a server `LABEL_*` refusal is never replaced by local figures (#1349). *Acceptance:* the offline P&L for
  one value equals the server's figure for the same split foreign line, in JPY and KWD.
- [ ] **CUR-1d (not yet assessed, same call pattern):** `PivotSheet.tsx:152/208`, the actuals in
  `BudgetManager.tsx:166` and `consignmentSettlement.ts:493` also call `lineAllocationParts` without the
  converted whole. Before anything is changed, check whether each one works in the books' currency or in the line's
  own amount. Only a currency-converting consumer has this flaw.

None of these is ticked: no fix and no test exists yet.
