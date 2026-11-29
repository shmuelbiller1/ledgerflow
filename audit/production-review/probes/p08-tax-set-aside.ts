// P-08-2: the dashboard's "Live tax and spending planning" (components/finance/TaxReserveWidget.tsx) shows
// "Est. Tax Set-Aside <taxRate>%" with a slider (default 30%), but the figure is calculateSafeToSpend(...).estimatedTaxCents
// (src/lib/algorithms/tax-set-aside.ts), which ignores the slider (fixed 21% "c_corp" default) and sums revenue and expense
// lines with Math.abs, so a voided invoice (original + reversal) counts twice instead of zero.
// Run: npx tsx audit/production-review/probes/p08-tax-set-aside.ts
import { calculateSafeToSpend } from '../../../src/lib/algorithms/tax-set-aside';
const accounts = [
  { id: 'ar', name: 'Accounts Receivable', type: 'asset', category: 'Accounts Receivable' },
  { id: 'bank', name: 'Bank', type: 'asset', category: 'Bank' },
  { id: 'sales', name: 'Sales', type: 'revenue', category: 'Revenue' },
  { id: 'rent', name: 'Rent', type: 'expense', category: 'Expense' },
] as never[];
const tx = [
  { id: 'inv', description: 'Invoice INV-1', date: '2026-03-01', status: 'posted', totalAmountCents: 1_000_000, lines: [{ accountId: 'ar', amountCents: 1_000_000 }, { accountId: 'sales', amountCents: -1_000_000 }] },
  { id: 'void', description: 'Void INV-1', date: '2026-03-02', status: 'posted', totalAmountCents: -1_000_000, lines: [{ accountId: 'ar', amountCents: -1_000_000 }, { accountId: 'sales', amountCents: 1_000_000 }] },
  { id: 'rent', description: 'Rent', date: '2026-03-05', status: 'posted', totalAmountCents: -200_000, lines: [{ accountId: 'rent', amountCents: 200_000 }, { accountId: 'bank', amountCents: -200_000 }] },
] as never[];
const r = calculateSafeToSpend(tx, accounts);
console.log('books: invoice $10,000.00 voided (net sales $0.00), rent $2,000.00 -> real profit -$2,000.00, no tax');
console.log(`calculateSafeToSpend: revenue ${r.revenueCents} expenses ${r.expensesCents} netProfit ${r.netProfitCents} estimatedTax ${r.estimatedTaxCents} (rate ${r.effectiveTaxRate.toFixed(0)}%)`);
console.log('widget shows: "Est. Tax Set-Aside 30%" (slider default) above', `$${(r.estimatedTaxCents / 100).toFixed(2)}`, '- the slider value is never passed to calculateSafeToSpend');
