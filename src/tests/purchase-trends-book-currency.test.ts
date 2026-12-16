/**
 * Deep audit #1325 (HIGH, #1272): purchaseTrendsByVendor passed the period's end date where
 * computeVendorBalanceSummary takes the books' currency, so a JPY or KWD book was summed with
 * two-decimal scaling. Hand-worked: a ¥1,000 bill (1000 minor units, rate 1) in JPY books is 1000;
 * a KWD 1.250 bill (1250 minor units) in KWD books is 1250. Neither may come out ×100 or ÷10.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { purchaseTrendsByVendor } from '../lib/documentTrends';
import type { Bill, Vendor } from '../types';

const vendor = { id: 'v1', workspaceId: 'ws', uid: 'u', name: 'Supplier', category: '' } as Vendor;
const bill = (currency: string, amountCents: number) =>
  ({ id: `b-${currency}`, workspaceId: 'ws', uid: 'u', number: 'B1', vendorId: 'v1', date: '2026-03-10', status: 'unpaid', currency, amountCents, exchangeRate: 1, items: [] }) as unknown as Bill;

for (const [currency, minor] of [['JPY', 1000], ['KWD', 1250], ['USD', 1234]] as const) {
  test(`a ${currency} bill in ${currency} books keeps its own amount (${minor})`, () => {
    const rows = purchaseTrendsByVendor([vendor], [bill(currency, minor)], '2026-03-31', currency);
    assert.deepEqual(rows.map(r => [r.month, r.name, r.cents]), [['2026-03', 'Supplier', minor]]);
  });
}

test('a bill stamped with a time on the last day of a month stays in that month', () => {
  const stamped = { ...bill('JPY', 1000), date: '2026-02-28T09:00:00Z' } as Bill;
  const rows = purchaseTrendsByVendor([vendor], [stamped], '2026-03-31', 'JPY');
  assert.deepEqual(rows.map(r => [r.month, r.cents]), [['2026-02', 1000]]);
});
