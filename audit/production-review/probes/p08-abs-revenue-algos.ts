// P-08-6: Intelligence algorithms that add Math.abs(line) for every revenue line (src/lib/algorithms/*). A credit note
// (debit to Sales) or a reversal entry (isReversal/reversesTxId, posted by deliveries, COGS, bad-debt recovery...) then
// RAISES revenue instead of lowering it. Books: sale $10,000, credit note $4,000 on it, rent $3,000, COGS $2,000 less $1,000 returned -> revenue $6,000, COGS $1,000, profit $2,000.
// Run: npx tsx audit/production-review/probes/p08-abs-revenue-algos.ts
import { buildAlgorithmContext } from '../../../src/lib/algorithms/types';
import { DUPONT_ANALYSIS_ALGO } from '../../../src/lib/algorithms/dupont-analysis';
import { CASH_CONVERSION_CYCLE_ALGO } from '../../../src/lib/algorithms/cash-conversion-cycle';
import { CUSTOMER_CHURN_ALGO } from '../../../src/lib/algorithms/customer-churn';
import { PROFITABILITY_HEATMAP_ALGO } from '../../../src/lib/algorithms/profitability-heatmap';
import { SAAS_UNIT_ECONOMICS_ALGO } from '../../../src/lib/algorithms/saas-unit-economics';
const accounts = [
  { id: 'bank', name: 'Bank', type: 'asset', category: 'Bank', role: 'cash' },
  { id: 'ar', name: 'Accounts Receivable', type: 'asset', category: 'Accounts Receivable', role: 'ar' },
  { id: 'sales', name: 'Sales', type: 'income', category: 'Revenue', role: 'revenue' },
  { id: 'rent', name: 'Rent', type: 'expense', category: 'Expense', role: 'expense' },
  { id: 'inv', name: 'Inventory', type: 'asset', category: 'Inventory', role: 'asset' },
  { id: 'cogs', name: 'Cost of goods sold', type: 'cost_of_goods', category: 'COGS', role: 'cogs' },
  { id: 'eq', name: 'Owner equity', type: 'equity', category: 'Equity', role: 'equity' },
].map(a => ({ ...a, balanceCents: ({ bank: 1_500_000, ar: 600_000, inv: 100_000, eq: -2_000_000 } as Record<string, number>)[a.id] ?? 0 })) as never[];
const T = (id: string, date: string, description: string, lines: Array<[string, number]>, extra = {}) =>
  ({ id, date, description, status: 'posted', contactId: 'c1', customerId: 'c1', totalAmountCents: Math.abs(lines[0][1]), lines: lines.map(([accountId, amountCents]) => ({ accountId, amountCents })), ...extra });
const tx = [
  T('cap', '2026-01-02', 'Owner capital', [['bank', 2_000_000], ['eq', -2_000_000]]),
  T('inv', '2026-03-01', 'Invoice INV-1 Acme', [['ar', 1_000_000], ['sales', -1_000_000]]),
  T('cn', '2026-03-10', 'Credit note CN-1 Acme', [['ar', -400_000], ['sales', 400_000]], { metadata: { creditNoteId: 'cn1' } }),
  T('rent', '2026-03-15', 'Rent', [['rent', 300_000], ['bank', -300_000]]),
  T('stock', '2026-02-01', 'Stock purchase', [['inv', 300_000], ['bank', -300_000]]),
  T('cogs1', '2026-03-01', 'COGS INV-1', [['cogs', 200_000], ['inv', -200_000]]),
  T('cogs2', '2026-03-10', 'COGS reversal CN-1 (goods returned)', [['cogs', -100_000], ['inv', 100_000]], { metadata: { isReversal: true, reversesTxId: 'cogs1' } }),
] as never[];
const ctx = buildAlgorithmContext(tx, accounts, '2026-06-30', { start: '2026-01-01', end: '2026-06-30' });
console.log('books: revenue $6,000.00 (10,000 - 4,000 credit note), COGS $1,000.00 (2,000 - 1,000 returned), rent $3,000.00 -> net income $2,000.00, margin 33.3%, gross margin 83.3%');
for (const a of [DUPONT_ANALYSIS_ALGO, CASH_CONVERSION_CYCLE_ALGO, CUSTOMER_CHURN_ALGO, PROFITABILITY_HEATMAP_ALGO, SAAS_UNIT_ECONOMICS_ALGO]) {
  try {
    const r = a.compute(ctx, Object.fromEntries(a.inputs.map(i => [i.id, (i as { defaultValue?: unknown }).defaultValue])));
    const m = (r.metrics || []).slice(0, 5).map((x: { label?: string; name?: string; value?: unknown }) => `${x.label ?? x.name}=${x.value}`).join(' | ');
    console.log(`${a.name}: ${m}`);
  } catch (e) { console.log(`${a.name}: threw ${(e as Error).message.slice(0, 100)}`); }
}
