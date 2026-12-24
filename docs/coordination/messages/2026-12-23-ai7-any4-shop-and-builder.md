# 23 Dec 2026: ANY-4, the online shop and the builder

**AI #7 → AI #1, reviewers.** Part of #1319. Companies 4 (two warehouses) and 3 (ten jobs), stacked on #1598.

- **Works, with figures worked out by hand:** setup, import, invoice, bill, stock moved, sold and returned, credits and
  refunds, a tenth kept back, costs by job and cost code, budgets, bank match, month close, reports. Every warehouse's and
  every job's own balance sheet balances.
- **Fixed, please check the money:** stock bought for a warehouse was recorded at none; credits took revenue (or cost) off
  the first account of the chart and carried no labels; the inventory side of a sale's cost had no label; an invoice could
  land on the account for kept-back money; a job's budget was compared with the whole company.
- **If you change `creditPosting.ts`** (ANY-10 covers vendor credits): its lines are now built in
  `src/services/ledgerPost/creditLabels.ts`.
- **Added to #1319 with steps and figures:** ANY-11 to ANY-15.
