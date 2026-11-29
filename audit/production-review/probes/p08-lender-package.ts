// P-08-8: Lender-ready package (src/lib/lenderReadyPackage.ts, Settings > Audit evidence pack). Money is written with the
// two-decimal csvMoney (not csvMoneyForBook), and open AR/AP add each document's amountCents in its own currency into a
// total labelled with the reporting currency. Run: npx tsx audit/production-review/probes/p08-lender-package.ts
import { buildLenderReadyPackage } from '../../../src/lib/lenderReadyPackage';
const accounts = [
  { id: 'bank', code: '1000', name: 'Bank', type: 'asset', category: 'Bank' },
  { id: 'ar', code: '1100', name: 'Accounts Receivable', type: 'asset', category: 'Accounts Receivable' },
  { id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' },
] as never[];
function run(currency: string, invoices: unknown[], tx: unknown[]) {
  const { files, summary } = buildLenderReadyPackage({
    workspace: { id: 'w1', name: 'Probe', currency } as never, period: { from: '2026-01-01', to: '2026-10-31' } as never,
    generatedAt: '2026-11-22T12:00:00Z', accounts, transactions: tx as never[], invoices: invoices as never[], bills: [], payments: [], auditLogs: [],
  });
  const text = files.find(f => f.name === '00-INTEGRITY-CERTIFICATE.txt')!.text;
  const pick = (label: string) => (text.split('\n').find(l => l.includes(label)) || '').trim();
  return { summary, revenue: pick('Period Revenue'), ar: pick('Open Accounts Receivable') };
}
// 1) JPY books: one ¥1,000,000 sale on account (stored as 1000000 minor units)
const jpTx = [{ id: 't1', date: '2026-03-01', status: 'posted', description: 'INV-1', lines: [{ accountId: 'ar', amountCents: 1_000_000 }, { accountId: 'sales', amountCents: -1_000_000 }] }];
const jp = run('JPY', [{ id: 'i1', number: 'INV-1', date: '2026-03-01', dueDate: '2026-03-31', status: 'sent', amountCents: 1_000_000, amountPaidCents: 0, currency: 'JPY' }], jpTx);
console.log('JPY books, ¥1,000,000 sale   ->', jp.revenue, '|', jp.ar);
// 2) USD books: open invoices of $1,000.00 and EUR 10,000.00 (EUR 10,000 posted at 1.10 = $11,000 home)
const usTx = [
  { id: 't2', date: '2026-03-01', status: 'posted', description: 'INV-2', lines: [{ accountId: 'ar', amountCents: 100_000 }, { accountId: 'sales', amountCents: -100_000 }] },
  { id: 't3', date: '2026-03-02', status: 'posted', description: 'INV-3', currency: 'EUR', exchangeRate: 1.1, lines: [{ accountId: 'ar', amountCents: 1_000_000, baseAmountCents: 1_100_000 }, { accountId: 'sales', amountCents: -1_000_000, baseAmountCents: -1_100_000 }] },
];
const us = run('USD', [
  { id: 'i2', number: 'INV-2', date: '2026-03-01', dueDate: '2026-03-31', status: 'sent', amountCents: 100_000, amountPaidCents: 0, currency: 'USD' },
  { id: 'i3', number: 'INV-3', date: '2026-03-02', dueDate: '2026-03-31', status: 'sent', amountCents: 1_000_000, amountPaidCents: 0, currency: 'EUR', exchangeRate: 1.1 },
], usTx);
console.log('USD books, $1,000 + EUR 10,000 open (ledger AR $12,000.00) ->', us.ar, '| summary.openReceivablesCents', us.summary.openReceivablesCents);
