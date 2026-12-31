/**
 * Job 4 (free invoice maker unified with main invoicing): one invoice model, one line rule,
 * one tax engine, one currency list. Both entry points (the public free maker and the main
 * invoice form helpers) must produce identical figures.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FREE_INVOICE_STORAGE_KEY, FREE_INVOICE_CURRENCIES, claimFreeInvoice, clearFreeInvoice, freeInvoiceTotals,
  lineAmount, parseRate, pendingFreeInvoice, readFreeInvoice, stashFreeInvoice, toInvoiceDraft, type FreeInvoice,
} from '../lib/freeInvoice';
import { lineAmountCents } from '../lib/invoiceLines';
import { customRateCode, documentTotals, percentRateCode, taxPercentShown, taxPercentStored } from '../areas/tax/domain/taxCodes';
import { WORLD_CURRENCIES } from '../lib/currencyMinorUnits';

const base: FreeInvoice = {
  from: 'Dana Design', to: 'Acme Ltd', number: 'INV-2026-0007', date: '2026-11-16', dueDate: '2026-11-30', currency: 'USD', taxRate: 17,
  lines: [{ description: 'Logo design', quantity: 2, rateCents: 12_050 }, { description: 'Business cards', quantity: 1, rateCents: 4_900 }],
};

test('free maker totals are the main documentTotals engine', () => {
  const free = freeInvoiceTotals(base);
  // main path: lineAmountCents per line, then documentTotals with a percent-based tax code
  const lines = base.lines.reduce((s, l) => s + lineAmountCents(l.quantity, l.rateCents), 0);
  const main = documentTotals(lines, 0, percentRateCode(base.taxRate), false, 'half_up');
  assert.equal(free.subtotal, lines);
  assert.equal(free.tax, main.taxCents);
  assert.equal(free.total, main.amountCents);
  assert.deepEqual(free, { subtotal: 29_000, tax: 4_930, total: 33_930 });
});

test('both entry points agree for every rounding policy', () => {
  const inv = { lines: [{ description: 'x', quantity: 1, rateCents: 10_005 }], taxRate: 10 };
  for (const rounding of ['half_up', 'half_even', 'down'] as const) {
    const free = freeInvoiceTotals(inv, rounding);
    const main = documentTotals(10_005, 0, percentRateCode(10), false, rounding);
    assert.deepEqual(free, { subtotal: main.subtotalCents, tax: main.taxCents, total: main.amountCents }, rounding);
  }
});

test('percent values below 1 keep their percent meaning in the free maker and the main invoice form', () => {
  // free maker works in percent: 0.5 means 0.5%.
  const free = freeInvoiceTotals({ lines: [{ description: 'x', quantity: 1, rateCents: 10_000 }], taxRate: 0.5 });
  assert.equal(free.tax, 50);
  // main invoice form stores 1% or less as a fraction and reads it back the same way.
  const stored = taxPercentStored(0.5);
  assert.equal(stored, 0.005);
  assert.equal(taxPercentShown(stored), 0.5);
  assert.equal(customRateCode(stored)?.components[0].rate, 0.5);
  assert.equal(documentTotals(10_000, 0, customRateCode(stored), false).taxCents, free.tax);
});

test('line amounts use the shared invoice line rule', () => {
  for (const [q, rate] of [[2, 12_050], [1.5, 99], [0.25, 4_001], [3, 0]] as const) {
    assert.equal(lineAmount({ description: 'x', quantity: q, rateCents: rate }), lineAmountCents(q, rate));
  }
});

test('free maker and main invoice share the same currency list and minor units (JPY, KWD)', () => {
  for (const c of WORLD_CURRENCIES) assert.ok(FREE_INVOICE_CURRENCIES.includes(c), c);
  assert.equal(parseRate('1200', 'JPY'), 1200, 'yen has no decimals');
  assert.equal(parseRate('12.3', 'JPY'), null);
  assert.equal(parseRate('12.345', 'KWD'), 12_345, 'KWD has three decimals');
  assert.equal(parseRate('12.3456', 'KWD'), null);
  const jpy = toInvoiceDraft({ ...base, currency: 'JPY' });
  assert.equal(jpy.currency, 'JPY');
  assert.equal(jpy.amountCents, 33_930, 'amounts stay integer minor units of JPY');
});

test('the hand-off draft is a v2 main invoice draft with number, due date and customer kept', () => {
  const draft = toInvoiceDraft(base);
  assert.equal(draft.number, 'INV-2026-0007');
  assert.equal(draft.dueDate, '2026-11-30');
  assert.equal(draft.customerName, 'Acme Ltd');
  assert.equal(draft.taxVersion, 2);
  assert.equal(draft.taxInclusive, true);
  assert.equal(draft.pricesIncludeTax, false);
  assert.equal(draft.amountCents, draft.lineSumCents! + draft.taxAmountCents!);
  assert.equal(draft.taxBreakdown?.[0]?.taxCents, draft.taxAmountCents);
  assert.deepEqual(draft.items?.map(i => i.amountCents), [24_100, 4_900]);
});

test('a guest draft can move into a real workspace only by explicit claim, and is not visible before', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  assert.ok(stashFreeInvoice(storage, base));
  assert.ok(pendingFreeInvoice(storage));
  assert.equal(readFreeInvoice(storage, { sample: false, uid: 'u1', workspaceId: 'w1' }), null, 'unclaimed never opens automatically');
  assert.equal(claimFreeInvoice(storage, 'u1', 'w1'), true);
  assert.equal(pendingFreeInvoice(storage), null);
  assert.ok(readFreeInvoice(storage, { sample: false, uid: 'u1', workspaceId: 'w1' }));
  assert.equal(readFreeInvoice(storage, { sample: false, uid: 'u2', workspaceId: 'w1' }), null, 'another person cannot read it');
  assert.equal(claimFreeInvoice(storage, 'u2', 'w2'), false, 'already claimed');
  clearFreeInvoice(storage);
  assert.equal(store.get(FREE_INVOICE_STORAGE_KEY), undefined);
  store.set(FREE_INVOICE_STORAGE_KEY, '{broken');
  assert.equal(pendingFreeInvoice(storage), null);
});
