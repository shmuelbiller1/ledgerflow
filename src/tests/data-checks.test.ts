/**
 * Data-health checks (src/lib/dataChecks.ts, launch step 8): each check finds its problem and
 * nothing else, and every finding links to its record.
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { DATA_CHECKS, runDataChecks, RECORD_TABS } from '../lib/dataChecks';
import type { CheckContext } from '../lib/dataChecks';
import { makeBill, makeChartAccount, makeInvoice, makeTransaction } from './fixtures';
import { parseRecordHash, recordHash } from '../lib/recordLinks';

const base = (): CheckContext => ({
  transactions: [], accounts: [makeChartAccount({ id: 'cash' }), makeChartAccount({ id: 'rev', type: 'income' })],
  invoices: [], bills: [], recurring: [], inventory: [], today: '2026-09-28', baseCurrency: 'USD',
});
const ids = (ctx: CheckContext, checkId: string) => runDataChecks(ctx).filter(f => f.checkId === checkId).map(f => f.record?.id);

describe('Data-health checks', () => {
  test('TY1: year rollover pauses only the unavailable 1099 threshold and retains other findings', () => {
    const ctx = { ...base(), transactions: [makeTransaction({ id: 'missing-account', currency: 'USD',
      lines: [{ accountId: 'gone', amountCents: 100 }, { accountId: 'cash', amountCents: -100 }] })],
      inventory: [{ id: 'missing-price', itemType: 'service' as const, unitPriceCents: 0 }] };
    assert.ok(runDataChecks({ ...ctx, today: '2026-12-31' }).every(f => !f.id.includes('1099-threshold')));
    const covered = runDataChecks({ ...ctx, today: '2027-01-01' });
    assert.ok(covered.every(f => !f.id.includes('1099-threshold')), 'the published 2027 row is active');
    for (const year of [2019, 2028, 2030, 2099]) {
      const findings = runDataChecks({ ...ctx, today: `${year}-01-01` });
      assert.ok(findings.some(f => f.checkId === 'missing-account'));
      assert.ok(findings.some(f => f.checkId === 'item-missing-pricing'));
      const notes = findings.filter(f => f.id.includes('1099-threshold'));
      assert.equal(notes.length, 1);
      assert.match(notes[0].description, new RegExp(`${year}.*1099.*threshold.*not recorded.*paused`, 'i'));
      assert.ok(!findings.some(f => f.id.startsWith('check-error-')), 'a missing reference is not an unexpected exception');
    }
  });

  test('TY1: an unexpected check failure is visible, isolated, and does not leak raw error details', () => {
    const findings = runDataChecks(base(), [
      { id: 'before', label: 'Before', remedy: '', run: () => [{ id: 'first', checkId: 'before', severity: 'low', title: 'First', description: '' }] },
      { id: 'broken', label: 'Broken check', remedy: '', run: () => { throw new Error('secret tax ID 123-45-6789'); } },
      { id: 'after', label: 'After', remedy: '', run: () => [{ id: 'last', checkId: 'after', severity: 'high', title: 'Last', description: '' }] },
    ]);
    assert.deepEqual(findings.map(f => f.id), ['last', 'check-error-broken', 'first']);
    assert.equal(findings[1].checkId, 'broken');
    assert.match(findings[1].description, /could not finish.*other checks/i);
    assert.doesNotMatch(JSON.stringify(findings), /123-45-6789/);
  });

  test('a clean workspace has no findings', () => {
    const ctx = base();
    ctx.transactions = [makeTransaction({ currency: 'USD', id: 't1', date: '2026-09-01', lines: [{ accountId: 'cash', amountCents: 500 }, { accountId: 'rev', amountCents: -500 }] })];
    ctx.invoices = [makeInvoice({ currency: 'USD', id: 'i1', number: 'INV-1', status: 'sent', amountCents: 500, dueDate: '2026-10-01', items: [{ id: 'a', description: 'x', quantity: 1, rateCents: 500, amountCents: 500, accountId: 'rev' }] })];
    assert.deepEqual(runDataChecks(ctx), []);
  });

  test('unbalanced entries are found using each line\'s exchange rate', () => {
    const ctx = base();
    ctx.transactions = [
      makeTransaction({ currency: 'USD', id: 'bad', date: '2026-09-01', lines: [{ accountId: 'cash', amountCents: 500 }, { accountId: 'rev', amountCents: -400 }] }),
      // 100 at 1.1 = 110 against −110: balanced in the home currency
      makeTransaction({ currency: 'USD', id: 'fx', date: '2026-09-01', lines: [{ accountId: 'cash', amountCents: 100, exchangeRate: 1.1 }, { accountId: 'rev', amountCents: -110 }] }),
      makeTransaction({ currency: 'USD', id: 'draft', date: '2026-09-01', status: 'draft', lines: [{ accountId: 'cash', amountCents: 1 }] }),
    ];
    assert.deepEqual(ids(ctx, 'unbalanced'), ['bad']);
  });

  test('duplicate invoice numbers and bills entered twice for the same vendor', () => {
    const ctx = base();
    ctx.invoices = [
      makeInvoice({ currency: 'USD', id: 'a', number: 'INV-7', status: 'sent', amountCents: 1 }), makeInvoice({ currency: 'USD', id: 'b', number: 'inv-7 ', status: 'paid', amountCents: 1 }),
      makeInvoice({ currency: 'USD', id: 'c', number: 'INV-7', status: 'void', amountCents: 1 }), makeInvoice({ currency: 'USD', id: 'd', number: 'INV-8', status: 'sent', amountCents: 1 }),
    ];
    ctx.bills = [
      makeBill({ currency: 'USD', id: 'x', vendorId: 'v1', number: 'A-100', status: 'pending' }), makeBill({ currency: 'USD', id: 'y', vendorId: 'v1', number: 'A-100', status: 'paid' }),
      makeBill({ currency: 'USD', id: 'z', vendorId: 'v2', number: 'A-100', status: 'pending' }),
    ];
    assert.deepEqual(ids(ctx, 'duplicate-invoice-number'), ['b']);
    assert.deepEqual(ids(ctx, 'duplicate-bill'), ['y']);
  });

  test('BUG-28: a deposit counts as paid; drafts and void documents are not overpaid', () => {
    const ctx = base();
    const of10000 = (id: string, more: object) => makeInvoice({ currency: 'USD', id, status: 'partially_paid', amountCents: 10_000, ...more });
    ctx.invoices = [
      of10000('deposit-too', { depositCents: 6_000, amountPaidCents: 6_000 }), // 12,000 received for 10,000
      of10000('exactly', { status: 'paid', depositCents: 4_000, amountPaidCents: 6_000 }),
      of10000('void', { status: 'void', amountPaidCents: 12_000 }),
      of10000('draft', { status: 'draft', amountPaidCents: 12_000 }),
    ];
    assert.deepEqual(ids(ctx, 'overpaid'), ['deposit-too']);
    assert.match(runDataChecks(ctx).find(f => f.checkId === 'overpaid')!.description, /120\.00.*100\.00/);
  });

  test('future-dated entries, empty invoices, overpayments, foreign documents at rate 1, negative stock', () => {
    const ctx = base();
    ctx.transactions = [makeTransaction({ currency: 'USD', id: 'late', date: '2026-12-01', lines: [{ accountId: 'cash', amountCents: 5 }, { accountId: 'rev', amountCents: -5 }] })];
    ctx.invoices = [
      makeInvoice({ currency: 'USD', id: 'empty', status: 'sent', amountCents: 0, items: [] }),
      makeInvoice({ currency: 'USD', id: 'noacct', status: 'sent', amountCents: 500, items: [{ id: 'a', description: 'x', quantity: 1, rateCents: 500, amountCents: 500, accountId: '' }] }),
      makeInvoice({ currency: 'USD', id: 'over', status: 'paid', amountCents: 500, amountPaidCents: 600, items: [{ id: 'a', description: 'x', quantity: 1, rateCents: 500, amountCents: 500, accountId: 'rev' }] }),
      makeInvoice({  id: 'eur', status: 'sent', amountCents: 500, currency: 'EUR', exchangeRate: 1, items: [{ id: 'a', description: 'x', quantity: 1, rateCents: 500, amountCents: 500, accountId: 'rev' }] }),
    ];
    ctx.inventory = [{ id: 'widget', name: 'Widget', quantityAtHand: -2 }, { id: 'ok', quantityAtHand: 3 }];
    assert.deepEqual(ids(ctx, 'future-dated'), ['late']);
    assert.deepEqual(ids(ctx, 'empty-invoice'), ['empty', 'noacct']);
    assert.deepEqual(ids(ctx, 'overpaid'), ['over']);
    assert.deepEqual(ids(ctx, 'foreign-without-rate'), ['eur']);
    assert.deepEqual(ids(ctx, 'negative-stock'), ['widget']);
  });

  test('every check has a remedy, and every record type opens a screen', () => {
    for (const check of DATA_CHECKS) assert.ok(check.remedy.length > 10, check.id);
    for (const tab of Object.values(RECORD_TABS)) assert.ok(tab.length > 0);
    assert.equal(new Set(DATA_CHECKS.map(c => c.id)).size, DATA_CHECKS.length, 'ids are unique');
  });

  test('record links: a hash names the screen and the record, and round-trips', () => {
    assert.equal(recordHash({ type: 'invoice', id: 'abc 1/2' }), 'sales/invoice/abc%201%2F2');
    assert.deepEqual(parseRecordHash('#sales/invoice/abc%201%2F2'), { tab: 'sales', record: { type: 'invoice', id: 'abc 1/2' } });
    assert.deepEqual(parseRecordHash('#transactions'), { tab: 'transactions' });
    assert.deepEqual(parseRecordHash('#access_token=eyJ.x.y&expires_in=3600&provider=google'), { tab: '' }, 'sign-in data is not a page: the dashboard opens');
    assert.deepEqual(parseRecordHash('#error=access_denied&error_description=x'), { tab: '' });
    assert.deepEqual(parseRecordHash('#sales/unknown/x'), { tab: 'sales' });
    assert.deepEqual(parseRecordHash('#sales/invoice/%E0%A4%A'), { tab: 'sales' });
    assert.deepEqual(parseRecordHash(''), { tab: '' });
  });
});

describe('Data-health checks added later', () => {
  test('a balanced foreign entry is not called unbalanced because of rounding (L-164)', () => {
    const ctx = base();
    // €0.05 and −€0.05 at 1.1: each line rounds on its own (6 and −5), the entry still balances
    ctx.transactions = [makeTransaction({  id: 'eur', date: '2026-09-01', currency: 'EUR', exchangeRate: 1.1, lines: [{ accountId: 'cash', amountCents: 5 }, { accountId: 'rev', amountCents: -5 }] })];
    assert.deepEqual(ids(ctx, 'unbalanced'), []);
    const finding = runDataChecks({ ...base(), transactions: [makeTransaction({ currency: 'USD', id: 'off', date: '2026-09-01', lines: [{ accountId: 'cash', amountCents: 1250 }, { accountId: 'rev', amountCents: -1000 }] })] })[0];
    assert.match(finding.description, /\$2\.50/);
  });

  test('suspense, uncategorized and clearing accounts that are not at zero (Z-11)', () => {
    const ctx = base();
    ctx.accounts.push(
      makeChartAccount({ id: 'susp', name: 'Suspense', type: 'asset' }),
      makeChartAccount({ id: 'uncat', name: 'Uncategorized Expense', type: 'expense' }),
      makeChartAccount({ id: 'clear', name: 'Payroll Clearing', type: 'liability' }),
    );
    ctx.transactions = [
      makeTransaction({ currency: 'USD', id: 'a', date: '2026-09-01', lines: [{ accountId: 'susp', amountCents: 4200 }, { accountId: 'cash', amountCents: -4200 }] }),
      makeTransaction({ currency: 'USD', id: 'b', date: '2026-09-02', lines: [{ accountId: 'clear', amountCents: -900 }, { accountId: 'cash', amountCents: 900 }] }),
      makeTransaction({ currency: 'USD', id: 'c', date: '2026-09-03', lines: [{ accountId: 'clear', amountCents: 900 }, { accountId: 'cash', amountCents: -900 }] }), // cleared again
      makeTransaction({ currency: 'USD', id: 'd', date: '2026-09-04', status: 'draft', lines: [{ accountId: 'uncat', amountCents: 300 }, { accountId: 'cash', amountCents: -300 }] }),
    ];
    const found = runDataChecks(ctx).filter(f => f.checkId === 'suspense-balance');
    assert.deepEqual(found.map(f => f.record), [{ type: 'account', id: 'susp' }]);
    assert.match(found[0].title, /Suspense holds \$42\.00/);
    assert.match(found[0].description, /1 line\(s\).*debit balance/);
  });

  test('bank lines waiting more than 30 days, one finding per bank account, linked to the oldest (Z-13)', () => {
    const ctx = base();
    ctx.accounts.push(makeChartAccount({ id: 'chk', name: 'Checking' }), makeChartAccount({ id: 'sav', name: 'Savings' }));
    const line = (id: string, accountId: string, date: string, status: 'pending' | 'matched' | 'ignored' = 'pending') =>
      ({ id, uid: 'u', workspaceId: 'w', accountId, date, description: `line ${id}`, amountCents: 100, status });
    ctx.bankLines = [
      line('old', 'chk', '2026-07-01'),
      line('older', 'chk', '2026-06-15'),
      line('recent', 'chk', '2026-09-20'),       // under 30 days
      line('edge', 'sav', '2026-08-29'),         // exactly 30 days: not yet
      line('done', 'sav', '2026-01-01', 'matched'),
      line('skip', 'sav', '2026-01-01', 'ignored'),
    ];
    const found = runDataChecks(ctx).filter(f => f.checkId === 'stale-unreconciled');
    assert.equal(found.length, 1);
    assert.deepEqual(found[0].record, { type: 'bankLine', id: 'older' });
    assert.match(found[0].title, /2 bank line\(s\) in Checking/);
    assert.equal(RECORD_TABS.bankLine, 'reconciliation');
  });

  test('an entry the bank cleared more than 3 days before it was made (CB-21)', () => {
    const ctx = base();
    const tx = (id: string, date: string) => makeTransaction({ currency: 'USD', id, date, description: id, lines: [{ accountId: 'cash', amountCents: -500 }, { accountId: 'rev', amountCents: 500 }] });
    ctx.transactions = [tx('cheque', '2026-09-20'), tx('ok', '2026-09-20'), tx('near', '2026-09-20')];
    const line = (id: string, date: string, matched: string) => ({ id, uid: 'u', workspaceId: 'w', accountId: 'cash', date, description: id, amountCents: -500, status: 'matched' as const, matchedTransactionId: matched });
    ctx.bankLines = [line('l1', '2026-09-10', 'cheque'), line('l2', '2026-09-22', 'ok'), line('l3', '2026-09-17', 'near')];
    const found = runDataChecks(ctx).filter(f => f.checkId === 'cleared-before-issued');
    assert.deepEqual(found.map(f => f.record?.id), ['cheque'], 'three days apart is how banks and books date the same payment');
    assert.match(found[0].title, /\(2026-09-20\) was cleared by a statement line of 2026-09-10/);
  });

  test('a payment without its entry, or with another amount; void and older payments are not checked (CB-23)', () => {
    const ctx = base();
    const posting = (id: string, paymentId: string, cents: number, extra = {}) => makeTransaction({ currency: 'USD', id, date: '2026-09-05', totalAmountCents: cents, metadata: { type: 'payment-posting', paymentId }, lines: [{ accountId: 'cash', amountCents: cents }, { accountId: 'rev', amountCents: -cents }], ...extra });
    ctx.transactions = [posting('t1', 'p1', 50_000), posting('t2', 'p2', 30_000), posting('t3', 'p3', 10_000, { reversalEventId: 'r' }), posting('t5', 'p5', 11_000)];
    ctx.payments = [
      { id: 'p1', number: 'PAY-1', amountCents: 50_000, paymentDate: '2026-09-05' },
      { id: 'p2', number: 'PAY-2', amountCents: 25_000, paymentDate: '2026-09-05', contactName: 'Acme' },
      { id: 'p3', number: 'PAY-3', amountCents: 10_000, paymentDate: '2026-09-05' },
      { id: 'p4', number: 'PAY-4', amountCents: 10_000, paymentDate: '2026-09-06', status: 'void' },
      { id: 'p5', number: 'PAY-5', amountCents: 10_000, exchangeRate: 1.1, paymentDate: '2026-09-06' },
      { id: 'p6', number: 'PAY-6', amountCents: 10_000, paymentDate: '2020-01-01' },
    ];
    const found = runDataChecks(ctx).filter(f => f.checkId === 'payment-ledger');
    assert.deepEqual(found.map(f => f.title), ['Payment PAY-2 (Acme) is $250.00, its entry $300.00', 'Payment PAY-3 has no entry in the ledger']);
    assert.deepEqual(found[0].record, { type: 'transaction', id: 't2' });
    assert.deepEqual(runDataChecks({ ...ctx, payments: undefined }).filter(f => f.checkId === 'payment-ledger'), [], 'not checked without the payments');
  });
});

for (const [currency, expected] of [['JPY', '¥12,345'], ['KWD', 'KWD\u00a012.345']] as const) {
  test(`${currency} data-check findings show the unbalanced amount in the books minor units`, () => {
    const ctx = base(); ctx.baseCurrency = currency;
    ctx.transactions = [makeTransaction({ id: 'matrix-off', currency, exchangeRate: 1, date: '2026-09-01',
      lines: [{ accountId: 'cash', amountCents: 13345 }, { accountId: 'rev', amountCents: -1000 }] })];
    const finding = runDataChecks(ctx).find(f => f.checkId === 'unbalanced');
    assert.ok(finding); assert.ok(finding.description.includes(expected));
    assert.equal(finding.record?.id, 'matrix-off');
  });
}
