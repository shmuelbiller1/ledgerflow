// P-07-3: StrategicEngine.getForecast (src/services/strategicEngine.ts:425-480), shown as "Proj. Balance" in the Cash Flow
// Predictor's Liquidity Projections (components/planning/CashFlowPredictor.tsx:90-92,203). The balance starts at the LAST
// MONTH'S NET income-minus-expense (calculateTransactionImpact), not at the cash the business holds; the cash total the
// component already computes (line 57) is never passed in. Books: $100,000.00 in the bank (opening balance), then six
// months each with $10,000.00 of sales and $8,000.00 of expenses, all paid through the bank.
// Run: npx tsx audit/production-review/probes/p07-forecast-balance.ts
import { StrategicEngine } from '../../../src/services/strategicEngine';
const accounts = [
  { id: 'bank', name: 'Bank', type: 'asset', subtype: 'bank', currency: 'USD' },
  { id: 'obe', name: 'Opening Balance Equity', type: 'equity', currency: 'USD' },
  { id: 'sales', name: 'Sales', type: 'revenue', currency: 'USD' },
  { id: 'exp', name: 'Rent', type: 'expense', currency: 'USD' },
] as never[];
const tx: unknown[] = [{ id: 'open', description: 'Opening balance', date: '2026-04-01', status: 'posted', lines: [{ accountId: 'bank', amountCents: 10_000_000 }, { accountId: 'obe', amountCents: -10_000_000 }] }];
for (let m = 5; m <= 10; m++) {
  const d = `2026-${String(m).padStart(2, '0')}-15`;
  tx.push({ id: `s${m}`, description: 'Sales', date: d, status: 'posted', lines: [{ accountId: 'bank', amountCents: 1_000_000 }, { accountId: 'sales', amountCents: -1_000_000 }] });
  tx.push({ id: `e${m}`, description: 'Rent', date: d, status: 'posted', lines: [{ accountId: 'exp', amountCents: 800_000 }, { accountId: 'bank', amountCents: -800_000 }] });
}
const f = StrategicEngine.getForecast(tx as never[], accounts);
console.log('bank balance today: $112,000.00 (100,000 opening + 6 x 2,000 net)');
for (const p of f?.projections || []) console.log(`${p.month.padEnd(9)} inflow $${p.inflow.toFixed(2).padStart(10)}  outflow $${p.outflow.toFixed(2).padStart(10)}  Proj. Balance $${p.balance.toFixed(2)}`);
