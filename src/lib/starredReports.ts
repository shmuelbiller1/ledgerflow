/**
 * EU-F3: the eight reports Reports offers first, chosen by the kinds of business, until the person pins their own
 * (Alt+P on a report, or Bookmarks) — then theirs are shown instead. Every id is a registered report.
 */
const CORE = ['pnl', 'balance-sheet', 'cash-flow', 'ar-aging', 'ap-aging'];
const BY_BUSINESS: Record<string, string[]> = {
  retail: ['sales-trends', 'inventory-turnover', 'expense-by-category'],
  manufacturing: ['inventory-turnover', 'gross-profit-by-customer', 'budget-actual'],
  hospitality: ['sales-trends', 'expense-by-category', 'budget-actual'],
  realestate: ['by-label', 'expense-by-category', 'budget-actual'],
  nonprofit: ['income-by-source', 'budget-actual', 'expense-by-category'],
  saas: ['sales-trends', 'gross-profit-by-customer', 'customer-balance-summary'],
  service: ['gross-profit-by-customer', 'customer-balance-summary', 'expense-by-category'],
  creative: ['gross-profit-by-customer', 'customer-balance-summary', 'expense-by-category'],
};
const OTHERWISE = ['expense-by-category', 'gross-profit-by-customer', 'budget-actual'];

/** The first five for everyone, then the favourites of each kind of business in turn: three for one kind, up to six for several. */
export function starredReports(business: string | readonly string[] | undefined): string[] {
  const kinds = typeof business === 'string' ? [business] : business || [];
  const lists = kinds.flatMap(kind => BY_BUSINESS[kind] ? [BY_BUSINESS[kind]] : []);
  if (lists.length === 0) return [...CORE, ...OTHERWISE];
  const inTurn = [0, 1, 2].flatMap(place => lists.map(list => list[place]));
  return [...CORE, ...[...new Set(inTurn)].slice(0, 6)];
}
