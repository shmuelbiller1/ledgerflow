/**
 * What docs/REPORT_FILTER_COVERAGE.md says about a route beyond its contract, by "mount METHOD path". Only the
 * document's generator (reportCoverage.ts) reads this, so it stays out of reportContracts.ts, which the server loads.
 */
export const ROUTE_NOTES: Readonly<Record<string, string>> = {
  'reports GET /pl': 'Alias of /profit-and-loss.',
  'reports GET /balance-sheet': 'asOfDate is the same as endDate (both must agree when both are given).',
  'reports GET /trial-balance': 'endDate is the same as asOfDate (both must agree when both are given).',
  'reports GET /cash-flow': 'openingCashCents/closingCashCents: with a label filter, from labelled cash lines since the beginning, without the cash accounts\' own opening balances. Cash the filter cannot attribute (an unlabelled bank line for lines both inside and outside it, or cash-only lines that do not net to zero) is shown on the Unexplained cash line, with the entry count in labelScope.note; the rest of the report is still shown.',
  'reports GET /budget-vs-actual': 'One calendar month. Budgets are per account, so label filters are refused.',
  'reports GET /budget-vs-actual/explain': 'The same budget-vs-actual reader with period, basis, currency, exact totals, missing-budget accounts and paged source lines (including unbudgeted account lines). dimensionId attributes actuals by any configured label (dimensionId=entity uses the Company / World / Entity axis); value narrows that attribution. Budgets stay at account level.',
  'reports GET /aging': 'Open documents today, by days overdue (type=ar|ap).',
  'reports GET /statement': 'A customer or vendor statement; entity is its own one-entity scope (statementByEntity.ts), not a general label filter.',
  'reports GET /explain': 'Without startDate it is a balance and includes the accounts\' own opening balances, unless a label filter is given (they carry no label).',
  'reports POST /explain': 'The same, with the parameters in the body (a long list of accounts).',
  'reports GET /by-label': 'The P&L split by every value of one label (dimensionId), adding back to the P&L; a further label filter is refused.',
  'reports GET /balance-sheet-by-label': 'One value\'s balance sheet; the accounts\' own opening balances are reported apart (notLabelled), as they carry no label.',
  'reports GET /group-summary': 'Several workspaces side by side; translated when reportCurrency is given.',
  'balances GET /': 'Per-account cents of every postable entry to asOf, without the accounts\' own opening balances; byLabel=1 adds label → value → account, never a filter.',
  'balances GET /dashboard-snapshot': 'Raw workspace-scoped dashboard collections (accounts, transactions, invoices, bills, customers, vendors; includeScenarios=1 adds scenarios) read in one serializable read-only transaction for Dashboard Refresh, with the browser caps.',
  'balances GET /tag-breakdown': 'Split by every tag; a filter by label is refused.',
  'balances GET /profitability': 'by=project groups by the project label; it is a breakdown, never a filter.',
  'balances GET /registration-threshold': 'entity and activity name the labels to group by, not values to filter on.',
  'balances GET /general-ledger': 'Every account; a label filter is refused here — use /api/v1/reports/general-ledger?labels=…',
};
