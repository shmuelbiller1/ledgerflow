/**
 * Beta report, 22 Dec: a new visitor saw screens that disagreed. These hold the figures together: the sample company
 * passes every data check, its receivables and payables are the sum of what is open, every payment has one entry, and
 * the books' own statements agree. The rules behind the report are checked on small books in other currencies too.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSampleBusinessYear, type SampleBusinessYearFixture } from '../lib/sampleBusinessYear';
import { DATA_CHECKS, runDataChecks, type CheckContext } from '../lib/dataChecks';
import { resolveAccountRole } from '../lib/accountUtils';
import { calculateAmountDue } from '../lib/documentMath';
import { computeCustomerBalanceSummary, computeVendorBalanceSummary } from '../server/reports/partyReports';
import { parseNaturalLanguageEntry } from '../lib/algorithms/nl-parser';
import { exactDocumentMatches, type NumberedRecord } from '../components/layout/paletteDocuments';
import type { ChartAccount } from '../types';

const context = (s: SampleBusinessYearFixture, today: string): CheckContext => ({
  transactions: s.transactions, accounts: s.accounts, invoices: s.invoices, bills: s.bills, recurring: s.recurring,
  inventory: s.inventory, bankLines: s.bankLines, payments: s.payments as CheckContext['payments'], customers: s.customers, vendors: s.vendors,
  creditNotes: s.creditNotes, vendorCredits: s.vendorCredits, stockMoves: s.stockMoves, dimensions: s.workspace.dimensions,
  today, baseCurrency: 'USD', workspaceCountry: 'US',
});
/** Debit-positive balance of every account with the role. */
const balance = (s: SampleBusinessYearFixture, role: 'ar' | 'ap') => {
  const ids = new Set(s.accounts.filter(a => resolveAccountRole(a) === role).map(a => a.id));
  return s.transactions.flatMap(t => t.lines).filter(l => ids.has(l.accountId)).reduce((n, l) => n + l.amountCents, 0);
};
const due = (documents: Array<Parameters<typeof calculateAmountDue>[0]>) => documents.reduce((n, d) => n + calculateAmountDue(d), 0);

for (const today of ['2026-12-22', '2027-01-03', '2027-06-15']) {
  test(`the sample company opened on ${today} agrees with itself`, () => {
    const s = buildSampleBusinessYear({ today });
    assert.deepEqual(runDataChecks(context(s, today)).map(f => f.title), []);
    assert.equal(balance(s, 'ar'), due(s.invoices), 'receivables are the open invoices');
    let cash = 0;
    for (const t of [...s.transactions].sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
      for (const l of t.lines) if (l.accountId === 'acc-bank-main') cash += l.amountCents;
      assert.ok(cash > 0, `the bank account is never overdrawn (${t.date})`);
    }
    assert.equal(-balance(s, 'ap'), due(s.bills), 'payables are the open bills; withholding is not in them');
    const sum = (rows: Array<{ balanceCents: number }>) => rows.reduce((n, r) => n + r.balanceCents, 0);
    assert.equal(sum(computeCustomerBalanceSummary(s.customers, s.invoices, s.payments, s.creditNotes, 'USD', today)), balance(s, 'ar'), 'customer balances');
    assert.equal(sum(computeVendorBalanceSummary(s.vendors, s.bills, s.payments, s.vendorCredits, 'USD', today)), -balance(s, 'ap'), 'vendor balances');
    assert.equal(s.transactions.flatMap(t => t.lines).reduce((n, l) => n + l.amountCents, 0), 0, 'the trial balance balances');
    for (const p of s.payments) assert.equal(s.transactions.filter(t => t.metadata?.paymentId === p.id).length, 1, p.id);
    assert.ok([...s.transactions, ...s.invoices, ...s.bills].every(r => String(r.date) <= today), 'nothing is dated after today');
  });
}

test('the planted gaps are a training fixture, asked for by name', () => {
  const s = buildSampleBusinessYear({ year: 2026, gaps: true });
  const found = runDataChecks(context(s, '2026-12-31')).map(f => f.checkId);
  assert.equal(found.filter(id => id === 'item-missing-pricing').length, 3);
  assert.equal(found.filter(id => id === 'filing-party-details').length, 6);
  assert.deepEqual(found.filter(id => id !== 'item-missing-pricing' && id !== 'filing-party-details'), []);
});

test('only money owed to suppliers is Accounts Payable', () => {
  const role = (name: string, extra: Partial<ChartAccount> = {}) => resolveAccountRole({ id: 'a', name, type: 'liability', ...extra } as ChartAccount);
  for (const name of ['Accounts Payable', 'Payables', 'Supplier Payable', 'Trade Payables', 'Taxi Drivers Payable', 'Premiums Payable to Insurance Carriers']) assert.equal(role(name), 'ap', name);
  for (const name of ['Supplier Withholding Payable', 'Payroll Payable', 'Wages Payable', 'VAT Payable', 'Sales Tax Payable', 'Loan Payable', 'Interest Payable', 'Notes Payable', 'Dividends Payable']) {
    assert.equal(role(name), 'liability', name);
  }
});

for (const [currency, amount] of [['USD', 12_345], ['ILS', 12_345], ['JPY', 1_235], ['KWD', 123_450]] as const) {
  test(`${currency}: an unapplied credit is no difference, and a home-currency rate is pointed at`, () => {
    const check = (id: string, ctx: Partial<CheckContext>) => DATA_CHECKS.find(c => c.id === id)!.run({
      transactions: [], accounts: [], invoices: [], bills: [], recurring: [], today: '2026-12-22', baseCurrency: currency, ...ctx,
    });
    const credit = Math.round(amount / 5);
    const books: Partial<CheckContext> = {
      accounts: [{ id: 'ar', name: 'Accounts Receivable', type: 'asset' } as ChartAccount],
      invoices: [{ id: 'i1', number: 'I-1', status: 'sent', currency, amountCents: amount } as never],
      transactions: [
        { id: 't1', status: 'posted', currency, lines: [{ accountId: 'ar', amountCents: amount }, { accountId: 'x', amountCents: -amount }] } as never,
        { id: 't2', status: 'posted', currency, lines: [{ accountId: 'ar', amountCents: -credit }, { accountId: 'x', amountCents: credit }] } as never,
      ],
    };
    assert.deepEqual(check('control-balance', { ...books, creditNotes: [{ id: 'c1', status: 'open', currency, amountCents: credit, remainingCents: credit }] }), []);
    assert.equal(check('control-balance', books).length, 1, 'without the credit the difference is real');
    assert.deepEqual(check('home-currency-rate', { invoices: [{ id: 'i2', status: 'sent', currency, exchangeRate: 3.65, amountCents: amount } as never] }).map(f => f.id), ['home-rate-invoice-i2']);
  });
}

test('a payment posted twice, or not at all, is reported; one that points at its entry is found', () => {
  const run = (transactions: unknown[], payment: Record<string, unknown> = {}) => DATA_CHECKS.find(c => c.id === 'payment-ledger')!.run({
    transactions: transactions as never, accounts: [], invoices: [], bills: [], recurring: [], today: '2026-12-22', baseCurrency: 'USD',
    payments: [{ id: 'p1', date: '2026-12-01', amountCents: 500, currency: 'USD', ...payment }],
  }).map(f => f.title);
  const entry = (id: string, metadata?: Record<string, unknown>) => ({ id, date: '2026-12-01', status: 'posted', totalAmountCents: 500, lines: [], metadata });
  const posted = { paymentId: 'p1', type: 'payment-posting' };
  assert.deepEqual(run([entry('t1', posted)]), []);
  assert.deepEqual(run([entry('t1')], { ledgerTransactionId: 't1' }), []);
  assert.match(run([entry('t1', posted), entry('t2', posted)])[0], /more than once/);
  assert.match(run([entry('t1', { paymentId: 'other' })], { ledgerTransactionId: 't1' })[0], /no entry in the ledger/);
});

test('a document number is looked up, never read as money', () => {
  for (const typed of ['INV-2026-0349', 'bill-2026-0214', 'PO-2026-0001', 'invoice 1042', '#2231', '2026', '2026-12-22', '12/22/2026', '+1-555-0210']) {
    assert.equal(parseNaturalLanguageEntry(typed, 'USD').type, 'unknown', typed);
  }
  assert.equal(parseNaturalLanguageEntry('paid $80 for INV-2026-0349', 'USD').amountCents, 8_000);
  for (const [typed, cents] of [['coffee 5', 500], ['gas-40', 4_000], ['coffee/5', 500]] as const) assert.equal(parseNaturalLanguageEntry(typed, 'USD').amountCents, cents, typed);
  assert.equal(parseNaturalLanguageEntry('paid 10-15 lunch', 'USD').amountCents, 1_000);
  // a word joined to an amount is still money; only a record's own shape is not
  for (const [typed, cents] of [['gas-400', 40_000], ['paid rent-1200', 120_000], ['gas400', 40_000], ['coffee_450', 45_000]] as const) assert.equal(parseNaturalLanguageEntry(typed, 'USD').amountCents, cents, typed);
  for (const typed of ['bill-1042', 'po-7781', 'inv2026', 'acme-2026-0349', 'abc-0042']) assert.equal(parseNaturalLanguageEntry(typed, 'USD').type, 'unknown', typed);
  const records: NumberedRecord[] = [{ type: 'invoice', id: 'i1', number: 'INV-2026-0349', kind: 'Invoice' }, { type: 'invoice', id: 'i2', number: 'INV-2026-03490', kind: 'Invoice' }];
  assert.deepEqual(exactDocumentMatches(records, ' inv-2026-0349 ').map(r => r.id), ['i1']);
  assert.deepEqual(exactDocumentMatches(records, 'INV-2026-03').map(r => r.id), []);
});
