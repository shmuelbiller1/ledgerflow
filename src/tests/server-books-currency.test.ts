/** LB-14/LB-15 (#1513): code that is told no currency reads the books', never dollars by guess. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { booksCurrency, documentCurrency } from '../lib/bookCurrency';
import { IntentResolver } from '../lib/intentResolver';
import { findDueRecurring } from '../lib/recurringEngine';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import { foreignPositions } from '../areas/reports/domain/bookRatios';
import { CURRENCY_EXPOSURE_ALGO } from '../lib/algorithms/currency-exposure';
import { chargeableFee, fromStripeAmount, toStripeAmount } from '../lib/stripeAmount';
import { currencyDigits, WORLD_CURRENCIES } from '../lib/currencyMinorUnits';

test('a document is in its own currency, else its books\', else the one default', () => {
  assert.equal(documentCurrency({ currency: 'eur' }, { currency: 'ILS' }), 'EUR');
  assert.equal(documentCurrency({}, { currency: 'ILS' }), 'ILS');
  assert.equal(documentCurrency(undefined, undefined), booksCurrency(null));
  assert.equal(booksCurrency({ currency: ' ' }), 'USD');
});

test('a typed amount is read in the books\' own units: 500 yen is 500, 1.5 dinars is 1,500', () => {
  const cents = (text: string, currency: string) => IntentResolver.resolveEntry(text, { currency })?.[0].amountCents;
  assert.equal(cents('spent 500 on tea', 'JPY'), -500);
  assert.equal(cents('spent 1.5 on tea', 'KWD'), -1_500);
  assert.equal(cents('spent 2.50 on tea', 'USD'), -250);
  assert.equal(cents('spent 2.5k on tea', 'JPY'), -2_500);
  assert.equal(cents('spent 1.2k on tea', 'JPY'), -1_200);
  assert.equal(cents('spent 1.5m on tea', 'KWD'), -1_500_000_000);
});

test('a schedule that names no currency leaves it to its books, and keeps one it names', () => {
  const rule = { id: 'r', isActive: true, description: 'Rent', amountCents: 100, frequency: 'monthly', nextOccurrence: '2026-11-01', createdAt: '2026-01-01', template: {} };
  const run = (template: object) => findDueRecurring([{ ...rule, template } as never], '2026-11-01').generatedTransactions[0].transaction;
  assert.equal('currency' in run({}), false);
  assert.equal(run({ currency: 'EUR' }).currency, 'EUR');
});

test('shekel books are not exposed to shekels', () => {
  const home = { id: 'bank', type: 'asset', currency: 'ILS', balanceCents: 10_000 }, foreign = { id: 'dollars', type: 'asset', currency: 'USD', balanceCents: 35_000 };
  const run = (accounts: unknown[]) => JSON.stringify(CURRENCY_EXPOSURE_ALGO.compute({ transactions: [], accounts, reportingCurrency: 'ILS' } as never, { shockPct: 10 }));
  assert.match(run([home]), /No foreign currency/);
  assert.match(run([home, foreign]), /"currency":"USD"/);
  assert.doesNotMatch(run([home, foreign]), /"currency":"ILS"/);
});

test('currency exposure: a later invoice is not in it yet, and money owed to us without an invoice is, once', () => {
  const invoice = { id: 'i1', status: 'sent', currency: 'USD', exchangeRate: 3.5, amountCents: 10_000 };
  const owed = { id: 'dollars-owed', type: 'asset', role: 'ar', currency: 'USD', balanceCents: 42_000 };
  const exposure = (books: { invoices?: unknown[]; accounts?: unknown[]; entries?: unknown[]; mappings?: Record<string, string> }) => foreignPositions({ accounts: [], entries: [], ...books } as never, 'ILS', '2026-12-26');
  assert.deepEqual(exposure({ invoices: [{ ...invoice, date: '2026-12-26' }] }), [{ currency: 'USD', netBaseCents: 35_000 }]);
  assert.deepEqual(exposure({ invoices: [{ ...invoice, date: '2027-02-01' }] }), []);
  assert.deepEqual(exposure({ accounts: [owed] }), [{ currency: 'USD', netBaseCents: 42_000 }], 'brought in as an opening balance, no invoice');
  const posted = { lines: [{ accountId: 'dollars-owed' }], metadata: { invoiceId: 'i1' } };
  assert.deepEqual(exposure({ accounts: [owed], invoices: [{ ...invoice, date: '2026-12-01' }], entries: [posted] }), [{ currency: 'USD', netBaseCents: 42_000 }], 'the invoice is inside that balance already');
  // the invoice's own entry is older than the period looked at: still not counted twice
  const ctx = buildAlgorithmContext([{ id: 'old', date: '2026-01-05', status: 'completed', type: 'actual', ...posted }] as never, [owed] as never, '2026-12-26', { start: '2026-12-01', end: '2026-12-26' }, 'ILS', { invoices: [{ ...invoice, date: '2026-01-05' }] } as never);
  assert.equal(ctx.transactions.length, 0);
  assert.deepEqual(foreignPositions({ accounts: ctx.accounts, entries: ctx.entriesToDate ?? [], invoices: ctx.entities?.invoices }, 'ILS', ctx.asOfDate), [{ currency: 'USD', netBaseCents: 42_000 }]);
  // posted there first, taken back, and posted again on an account in the books' own currency: the account is empty, the invoice open
  const moved = [{ id: 'e1', ...posted }, { id: 'e2', ...posted, metadata: { invoiceId: 'i1', reversesTxId: 'e1' } }, { id: 'e3', lines: [{ accountId: 'owed' }], metadata: { invoiceId: 'i1' } }];
  assert.deepEqual(exposure({ accounts: [{ ...owed, balanceCents: 0 }], invoices: [{ ...invoice, date: '2026-12-01' }], entries: moved }), [{ currency: 'USD', netBaseCents: 35_000 }]);
  // 100 dollars sold, 20 of them received into a dollar bank: 20 in the bank and 80 still owed, at 3.5
  const bank = { id: 'dollar-bank', type: 'asset', role: 'cash', currency: 'USD', balanceCents: 7_000 };
  const received = { lines: [{ accountId: 'dollar-bank' }, { accountId: 'owed' }], metadata: { invoiceId: 'i1' } };
  assert.deepEqual(exposure({ accounts: [bank], invoices: [{ ...invoice, date: '2026-12-01', amountPaidCents: 2_000 }], entries: [received] }), [{ currency: 'USD', netBaseCents: 35_000 }]);
  // 20 dollars of the 100 are held back, in an account in shekels: 80 in the dollar account (28,000) and 20 beside it (7,000)
  const heldBack = { id: 'held', code: '1210', name: 'Retainage Receivable', type: 'asset', category: 'Receivables', currency: 'ILS', balanceCents: 7_000 };
  const split = { lines: [{ accountId: 'dollars-owed' }, { accountId: 'held' }], metadata: { invoiceId: 'i1' } }, withHeld = { ...invoice, date: '2026-12-01', retainageCents: 2_000 };
  assert.deepEqual(exposure({ accounts: [{ ...owed, balanceCents: 28_000 }, heldBack], invoices: [withHeld], entries: [split] }), [{ currency: 'USD', netBaseCents: 35_000 }]);
  assert.deepEqual(exposure({ accounts: [{ ...owed, balanceCents: 28_000 }, { ...heldBack, currency: 'USD' }], invoices: [withHeld], entries: [split] }), [{ currency: 'USD', netBaseCents: 35_000 }], 'both kept in dollars: nothing beside them');
  assert.deepEqual(exposure({ accounts: [{ ...heldBack, currency: 'USD' }], invoices: [withHeld], entries: [split] }), [{ currency: 'USD', netBaseCents: 35_000 }], 'only the part held back is kept in dollars');
  // the books post it to an account chosen for that, though another one has the usual name
  const chosen = { id: 'chosen', code: '1215', name: 'Kept by customers', type: 'asset', category: 'Receivables', currency: 'USD', balanceCents: 7_000 };
  const toChosen = { lines: [{ accountId: 'dollars-owed' }, { accountId: 'chosen' }], metadata: { invoiceId: 'i1' } };
  assert.deepEqual(exposure({ accounts: [{ ...owed, balanceCents: 28_000 }, chosen, { ...heldBack, balanceCents: 0 }], invoices: [withHeld], entries: [toChosen], mappings: { retainage: 'chosen' } }), [{ currency: 'USD', netBaseCents: 35_000 }]);
});

test('Stripe gets the same money, in its own units, and it comes back the same', () => {
  assert.deepEqual([['USD', 1_050], ['JPY', 1_050], ['HUF', 1_050], ['ISK', 5], ['KWD', 1_050]].map(([c, n]) => toStripeAmount(n as number, c as string)), [1_050, 1_050, 105_000, 500, 1_050]);
  assert.equal(toStripeAmount(12_345, 'KWD'), null, 'Stripe takes no single fils, and the amount is not rounded for the customer');
  assert.equal(toStripeAmount(100, 'LBP'), null, 'a currency whose units at Stripe are not known is refused');
  assert.equal(chargeableFee(57, 'KWD'), 50);
  for (const currency of WORLD_CURRENCIES) {
    const sent = toStripeAmount(1_230, currency);
    assert.equal(sent === null ? null : fromStripeAmount(sent, currency), 1_230, `${currency} (${currencyDigits(currency)} decimals)`);
  }
});
