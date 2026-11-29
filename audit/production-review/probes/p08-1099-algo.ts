// P-08-1: the Intelligence Center's "1099-NEC Contractor Totals" (src/lib/algorithms/compliance-1099.ts) against the
// product's own dated threshold (src/lib/tax/us1099Preview.ts threshold1099Cents, $2,000 for payments made in 2026).
// Default inputs are year 2026 and threshold $600. The "cash basis" year test reads bill.paidAt || paymentDate || paidDate ||
// bill.date; the server never sets the first three on a bill (paymentService only writes amountPaidCents/status), so the
// year is the BILL date. Run: npx tsx audit/production-review/probes/p08-1099-algo.ts
import { COMPLIANCE_1099_ALGO } from '../../../src/lib/algorithms/compliance-1099';
import { threshold1099Cents } from '../../../src/lib/tax/us1099Preview';
const vendors = [
  { id: 'v1', name: 'Ann Design', is1099: true },
  { id: 'v2', name: 'Bob Plumbing', is1099: true },
];
// what a bill looks like after paymentService applies a payment: amountPaidCents + status, no payment date on the bill
const bills = [
  { id: 'b1', vendorId: 'v1', date: '2026-03-01', status: 'paid', amountCents: 150_000, amountPaidCents: 150_000, currency: 'USD' },
  { id: 'b2', vendorId: 'v2', date: '2025-12-20', status: 'paid', amountCents: 250_000, amountPaidCents: 250_000, currency: 'USD' }, // paid 2026-01-10
];
const no = () => false;
const ctx = { transactions: [], accounts: [], period: { start: '2026-01-01', end: '2026-12-31', days: 365 }, asOfDate: '2026-12-31', reportingCurrency: 'USD',
  entities: { vendors, bills }, accounting: { isCash: no, isRevenue: no, isCOGS: no, isExpense: no, isAR: no, isAP: no, isEquity: no, isLiability: no, isAsset: no } };
const defaults = Object.fromEntries(COMPLIANCE_1099_ALGO.inputs!.map(i => [i.key, (i as { defaultValue?: unknown }).defaultValue]));
console.log('default inputs:', JSON.stringify(defaults), '| product threshold for 2026 1099-NEC box 1a:', threshold1099Cents(2026, '1099-NEC', '1a'), 'cents');
console.log('payments: Ann $1,500.00 paid 2026-03 on a 2026-03 bill; Bob $2,500.00 paid 2026-01-10 on a 2025-12-20 bill');
for (const year of ['2026', '2025']) {
  const r = COMPLIANCE_1099_ALGO.compute(ctx as never, { ...defaults, year } as never);
  console.log(`year ${year}: ${r.insights[0]} rows=${JSON.stringify(r.rows.map(x => `${x.vendor} ${x.amount}`))}`);
}
