/**
 * Entries that a record outside the ledger follows: undone by themselves, the record keeps saying one thing and the books
 * another. Linden & Ash (fictional), dollar books, November 2026, amounts in cents.
 *   written off, then its entry reversed:  the invoice stays "written off" while the receivable is owed again: refused
 *   a credit paid back, entry reversed:    allowed, and the credit is open again for that amount
 *   a month-end currency revaluation:      it reverses itself the next day, so a second reversal counts twice: refused;
 *                                          it moves the account each invoice was posted to, not the default one
 *   an asset placed in service:            the asset stays in service: refused, its own undo is asked for
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { addDaysYMD } from '../lib/fiscalCalendar';
import { lineAmount } from '../lib/txFilters';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const ENOUGH = { timeout: 60_000 };

describe('entries a record outside the ledger follows', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let receivable: string;
  const find = async (table: string, id: string) => (await c.rows(table)).find(r => r.id === id) as Row;
  const balance = async (accountId: string) => (await c.rows('transactions')).filter(t => t.status !== 'void').flatMap(t => (t.lines as Row[])
    .filter(l => l.accountId === accountId).map(l => lineAmount(l as never, t as never, 'USD'))).reduce((sum, cents) => sum + cents, 0);
  const refused = async (id: string, says: RegExp) => {
    const before = (await c.rows('transactions')).length;
    const edited = await c.refused('journal.edit', { id, partialUpdate: { metadata: {} } });
    assert.equal(edited.status, 409, JSON.stringify(edited.body));
    const answer = await c.refused('journal.reverse', { id });
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    assert.match(JSON.stringify(answer.body), says);
    assert.equal((await c.rows('transactions')).length, before, 'nothing was posted');
  };

  before(async () => {
    app = await startCompanies('record-entries');
    c = await app.company({ name: 'Linden & Ash', kinds: ['service'], currency: 'USD', timezone: 'America/New_York', labels: {} });
    await c.importRows('customers', [{ name: 'Birchway' }]);
    receivable = c.account(c.codeOf('Receivables'));
  });
  after(async () => { await app?.stop(); });

  test('a write-off is undone on its invoice', ENOUGH, async () => {
    // due well after any date this test moves the invoice to: the subject here is the write-off lock, not TB-14
    const invoice = await c.invoice('L-1', 'Birchway', '2026-11-02', '2026-12-12', [['4000', 300_00]]);
    await c.addAccount('5990', 'Bad debt', 'expense', 'Expense');
    const early = await c.refused('invoice.writeoff', { invoiceId: invoice, badDebtAccountId: c.account('5990'), date: '2026-11-01' });
    assert.match(JSON.stringify(early.body), /cannot be earlier than the invoice date/);
    await c.run('invoice.writeoff', { invoiceId: invoice, badDebtAccountId: c.account('5990'), date: '2026-11-20' });
    const saved = await find('invoices', invoice);
    const redate = (date: string) => ({ action: 'update', collection: 'invoices', docId: invoice, data: { ...saved, date } });
    assert.match(JSON.stringify((await c.refused('document.post', redate('2026-11-25'))).body), /written off on 2026-11-20/);
    await c.run('document.post', redate('2026-11-20'));
    await refused((await find('invoices', invoice)).writeOffTransactionId, /source document/);
    assert.equal(await balance(receivable), 0);
    await c.run('invoice.writeoffreverse', { invoiceId: invoice, date: '2026-11-21' });
    assert.equal(await balance(receivable), 300_00, 'its own undo still works');
    await refused((await find('invoices', invoice)).writeOffReversalTransactionId, /source document/);
  });

  test('reversing what was paid back of a credit opens the credit again', ENOUGH, async () => {
    const start = await balance(receivable);
    const id = `${c.id}_CN-1`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: id, data: { number: 'CN-1', customerId: await c.idOf('customers', 'Birchway'), customerName: 'Birchway', date: '2026-11-04', status: 'open', currency: 'USD', amountCents: 90_00, remainingCents: 90_00 } });
    const { transactionId } = await c.run('payment.creditrefund', { kind: 'customer', creditId: id, amountCents: 90_00, cashAccountId: c.account('1010'), date: '2026-11-05' });
    const rewritten = await c.refused('journal.reverse', { id: transactionId, replacement: { lines: [{ accountId: receivable, amountCents: 1 }, { accountId: c.account('1010'), amountCents: -1 }] } });
    assert.equal(rewritten.status, 409, JSON.stringify(rewritten.body));
    const early = await c.refused('journal.reverse', { id: transactionId, reversalDate: '2026-11-04' });
    assert.equal(early.status, 400, JSON.stringify(early.body));
    const edited = await c.refused('journal.edit', { id: transactionId, partialUpdate: { metadata: {} } });
    assert.equal(edited.status, 409, JSON.stringify(edited.body));
    await c.run('journal.edit', { id: transactionId, partialUpdate: { notes: 'Paid by wire' } });

    await c.run('journal.reverse', { id: transactionId, reversalDate: '2026-11-06' });
    const credit = await find('creditNotes', id);
    assert.deepEqual([credit.status, credit.remainingCents, credit.refundedCents], ['open', 90_00, 0]);
    assert.equal(await balance(receivable) - start, -90_00, 'the customer is owed it again');
    const twice = await c.refused('journal.reverse', { id: transactionId });
    assert.equal(twice.status, 400, JSON.stringify(twice.body));
  });

  test('an entry typed in by hand that calls itself a refund opens no credit', ENOUGH, async () => {
    const id = `${c.id}_CN-2`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: id, data: { number: 'CN-2', customerId: await c.idOf('customers', 'Birchway'), customerName: 'Birchway', date: '2026-11-04', status: 'open', currency: 'USD', amountCents: 80_00, remainingCents: 80_00 } });
    await c.run('payment.creditrefund', { kind: 'customer', creditId: id, amountCents: 80_00, cashAccountId: c.account('1010'), date: '2026-11-05' });
    const typed = (metadata?: Row) => c.refused('journal.create', { transaction: { id: `${c.id}_fake`, workspaceId: c.id, date: '2026-11-06', description: 'Not a refund', currency: 'USD', status: 'completed', type: 'actual',
      ...(metadata ? { metadata } : {}), lines: [{ accountId: receivable, amountCents: 1 }, { accountId: c.account('1010'), amountCents: -1 }] } });
    const metadata = { type: 'credit-refund', refundOfCreditId: id, creditKind: 'customer', documentAmountCents: 80_00 };
    assert.equal((await typed(metadata)).status, 400, 'nobody types a refund');
    // one from before that was refused
    assert.equal((await typed()).status, 200);
    await app.db.collection('transactions').doc(`${c.id}_fake`).update({ metadata });
    const fake = (await c.rows('transactions')).find(t => t.description === 'Not a refund')!;
    const answer = await c.refused('journal.reverse', { id: fake.id });
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    assert.equal((await find('creditNotes', id)).remainingCents, 0, 'it was paid back once');
  });

  test('a supplier\'s refund is undone the same way', ENOUGH, async () => {
    await c.importRows('vendors', [{ name: 'Oakhand' }]);
    const id = `${c.id}_VC-1`;
    await c.run('document.post', { action: 'create', collection: 'vendorCredits', docId: id, data: { number: 'VC-1', vendorId: await c.idOf('vendors', 'Oakhand'), vendorName: 'Oakhand', date: '2026-11-04', status: 'open', currency: 'USD', amountCents: 70_00, remainingCents: 70_00 } });
    const { transactionId } = await c.run('payment.creditrefund', { kind: 'vendor', creditId: id, amountCents: 30_00, cashAccountId: c.account('1010'), date: '2026-11-05' });
    await c.run('journal.reverse', { id: transactionId, reversalDate: '2026-11-06' });
    const credit = await find('vendorCredits', id);
    assert.deepEqual([credit.status, credit.remainingCents, credit.refundedCents, credit.refundTransactionIds], ['open', 70_00, 0, []]);
  });

  test('a currency revaluation moves the account each invoice stands on, and is undone as one', ENOUGH, async () => {
    const today = new Date().toISOString().slice(0, 10);
    await c.addAccount('1900', 'Export customers receivable', 'asset', 'Receivables');
    await c.addAccount('4980', 'Stock revaluation', 'revenue', 'Revenue');
    await c.addAccount('4991', 'Unrealized exchange differences', 'revenue', 'Revenue');
    const euros = { currency: 'EUR', exchangeRate: 1.1 };
    const home = await c.invoice('L-2', 'Birchway', addDaysYMD(today, -9), today, [['4000', 100_00]], euros);
    const defaults = (id: string | null) => c.run('workspace.settings', { defaultAccountMappings: id ? { ar: id } : {} });
    await defaults(c.account('1900'));
    const abroad = await c.invoice('L-3', 'Birchway', addDaysYMD(today, -8), today, [['4000', 200_00]], euros);
    await defaults(null);
    assert.ok(home && abroad);
    // at 1.20, 100 euros are worth 10 dollars more and 200 euros 20 more
    const run = await c.run('period.fxrevaluation', { rates: { EUR: 1.2 } });
    const lines = Object.fromEntries((run.lines as Row[]).map(l => [l.accountId, l.amountCents]));
    assert.deepEqual(lines, { [receivable]: 10_00, [c.account('1900')]: 20_00, [c.account('4991')]: -30_00 }, 'not on the ready-made exchange account, which holds the realized ones');
    await refused(run.transactionId, /Undo that revaluation/);
    await refused(run.reversalTransactionId, /Undo that revaluation/);
    await c.run('period.fxrevaluationundo', { date: run.date });
    assert.equal(await balance(c.account('4991')), 0);
  });

  test('an asset placed in service is undone on the asset, and a spread bill on the bill', ENOUGH, async () => {
    await c.addAccount('1590', 'Construction in progress', 'asset', 'Fixed Assets');
    await c.addAccount('1591', 'Workshop equipment', 'asset', 'Fixed Assets');
    const id = `${c.id}_kiln`;
    await c.run('record.save', { create: true, collection: 'assets', id, data: { name: 'Kiln', status: 'in_progress', purchaseDate: '2026-11-01', purchasePriceCents: 5_000_00, assetAccountId: c.account('1590'), usefulLifeYears: 5 } });
    await c.run('asset.placeservice', { assetId: id, assetAccountId: c.account('1591'), usefulLifeYears: 5, date: '2026-11-10' });
    await refused((await find('assets', id)).placedInService.transactionId, /Undo that on the asset/);

    await c.addAccount('1490', 'Prepaid expenses', 'asset', 'Prepaid');
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    const bill = await c.bill('B-1', 'Claywork', '2026-11-02', '2026-11-30', [['5200', 120_00]]);
    await c.run('bill.spread', { billId: bill, expenseAccountId: c.account('5200'), prepaidAccountId: c.account('1490'), amountCents: 120_00, months: 2, startMonth: '2026-11' });
    for (const entry of (await c.rows('transactions')).filter(t => t.metadata?.spreadOfBillId === bill)) await refused(entry.id, /Undo the spread/);
  });
});
