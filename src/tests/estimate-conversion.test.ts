/**
 * Estimate → invoice (H-24, L-163): a draft invoice with the estimate's lines, going through the
 * posting path; no screen writes invoices, bills, credits or payments to the database directly.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { convertEstimateToInvoice } from '../lib/estimateConverter';
import type { Estimate } from '../types';

const estimate: Estimate = {
  id: 'est1', uid: 'u1', workspaceId: 'w1', number: 'EST-7', customerId: 'c1', customerName: 'Acme',
  amountCents: 25000, date: '2026-09-01', status: 'accepted', createdAt: '2026-09-01T00:00:00Z',
  lines: [
    { description: 'Design', quantity: 2, unitPriceCents: 10000, amountCents: 20000 },
    { description: 'Hosting', quantity: 1, unitPriceCents: 5000, amountCents: 5000 },
  ],
};

describe('estimate conversion', () => {
  test('a draft invoice with the lines, stable ids and no made-up account', () => {
    const inv = convertEstimateToInvoice(estimate);
    assert.equal(inv.status, 'draft');
    assert.equal(inv.amountCents, 25000);
    assert.deepEqual(inv.items?.map(i => [i.id, i.description, i.quantity, i.rateCents, i.amountCents, i.accountId]), [
      ['est1-0', 'Design', 2, 10000, 20000, ''],
      ['est1-1', 'Hosting', 1, 5000, 5000, ''],
    ]);
  });

  test('an estimate saved as one amount becomes one line', () => {
    const inv = convertEstimateToInvoice({ ...estimate, lines: [] });
    assert.deepEqual(inv.items?.map(i => [i.description, i.amountCents]), [['Estimate EST-7', 25000]]);
  });

  test('a declined or expired estimate is refused, but an expired order still converts', () => {
    assert.throws(() => convertEstimateToInvoice({ ...estimate, status: 'declined' }));
    assert.throws(() => convertEstimateToInvoice({ ...estimate, status: 'expired' }));
    const order = { ...estimate, status: 'expired' as const, orderedAt: '2026-12-01T10:00:00.000Z' };
    assert.equal(convertEstimateToInvoice(order).amountCents, estimate.amountCents);
  });

  test('a sent quote past its expiry date still converts in the books; an order past its date too', () => {
    assert.equal(convertEstimateToInvoice({ ...estimate, status: 'sent', expiryDate: '2020-01-01' }).amountCents, estimate.amountCents);
    const orderPastDate = { ...estimate, status: 'accepted' as const, orderedAt: '2026-12-01T10:00:00.000Z', expiryDate: '2020-01-01' };
    assert.equal(convertEstimateToInvoice(orderPastDate).amountCents, estimate.amountCents);
  });

  // #1333 P1: a legacy estimate carries no currency. The helper must not compute in one currency
  // and let the screen relabel the result: it copies minor units verbatim and never stamps a
  // currency — the screen adds `est.currency || workspaceCurrency` (JPY here, KWD there).
  test('legacy no-currency estimates keep their minor units: JPY and KWD books relabel, never rescale', () => {
    const cases: Array<[string, number, Array<[string, number, number]>]> = [
      ['JPY', 123_456, [['Delivery', 1, 80_000], ['Install', 1, 43_456]]],
      ['KWD', 98_765, [['Delivery', 1, 50_000], ['Install', 1, 48_765]]],
    ];
    for (const [book, total, lines] of cases) {
      const legacy: Estimate = {
        ...estimate,
        amountCents: total,
        lines: lines.map(([description, quantity, unitPriceCents]) => ({ description, quantity, unitPriceCents, amountCents: unitPriceCents })),
      };
      const inv = convertEstimateToInvoice(legacy);
      assert.equal(inv.amountCents, total, `${book}: the draft total is the estimate's own minor units`);
      assert.equal((inv.items ?? []).reduce((sum, item) => sum + item.amountCents, 0), total, `${book}: line totals add up untouched`);
      assert.deepEqual((inv.items ?? []).map(item => [item.quantity, item.rateCents, item.amountCents]),
        lines.map(([, quantity, rateCents]) => [quantity, rateCents, rateCents]), `${book}: every line is copied, not converted`);
      assert.equal('currency' in inv, false, `${book}: the helper never stamps a currency for the screen to trust`);
    }
  });

  test('guard: screens never write money documents straight to the database (they skip the ledger)', () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir).flatMap(name => {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) return name === 'tests' || name === 'server' ? [] : walk(p);
      return /\.(ts|tsx)$/.test(name) ? [p] : [];
    });
    const direct = /(addDoc|setDoc|updateDoc|deleteDoc)\(\s*(collection|doc)\(db,\s*['"](invoices|bills|creditNotes|vendorCredits|payments|transactions)['"]/;
    const offenders = walk('src').flatMap(f => fs.readFileSync(f, 'utf8').split('\n').map((l, i) => direct.test(l) ? `${f}:${i + 1}: ${l.trim()}` : '').filter(Boolean));
    assert.deepEqual(offenders, []);
    assert.ok(direct.test("const invRef = await addDoc(collection(db, 'invoices'), invData);"));
  });
});
