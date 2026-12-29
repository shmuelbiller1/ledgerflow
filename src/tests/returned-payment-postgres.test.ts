/**
 * CE-06: the bank takes a payment back (a returned check), in the real program. By hand, in dollars:
 * a check of 120.00 for an invoice of 120.00 and one of 80.00 for one of 80.00 wait in Undeposited Funds and go to the bank
 * together on 5 March: bank 200.00. The bank returns the first on 12 March and charges 15.00 for it:
 *   until 11 March  bank 200.00, nothing owed
 *   from 12 March   bank 200.00 − 120.00 − 15.00 = 65.00, bank charges 15.00, 120.00 owed again, nothing in the drawer
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { bankClearance } from '../areas/banking/domain/bankClearance';
import { DATA_CHECKS, runDataChecks } from '../lib/dataChecks';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('CE-06: a payment the bank took back', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies, c: Company, acme = '', deposit = '', charge = '';
  const paid: Record<string, string> = {};
  const receive = async (invoice: string, cents: number, account: string, more: Row = {}) => String((await c.run('payment.receive', {
    customerId: acme, amountCents: cents, paymentDate: '2026-03-02', paymentMethod: 'check', cashAccountId: c.account(account),
    allocations: [{ documentId: invoice, documentType: 'invoice', amountCents: cents }], ...more,
  })).paymentId);
  const has = async (day: string) => { const t = await c.trialBalance(day); return { bank: t['1010'] ?? 0, drawer: t['1015'] ?? 0, owed: t[c.codeOf('Receivables')] ?? 0, fees: t['6990'] ?? 0 }; };
  const row = async (table: string, id: string) => (await c.rows(table)).find((r: Row) => r.id === id)!;
  const back = (paymentId: string, more: Row = {}, fee: Row = {}) => ({ paymentId, date: '2026-03-12', returnedByBank: fee, ...more });

  before(async () => {
    app = await startCompanies('returned-payment');
    c = await app.company({ name: 'Marlow Kites', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    acme = await c.idOf('customers', 'Acme');
    await c.addAccount('1015', 'Undeposited Funds', 'asset', 'Cash');
    await c.addAccount('6990', 'Returned check charges', 'expense', 'Other');
    for (const [number, cents] of [['I-1', 12_000], ['I-2', 8_000], ['I-3', 5_000]] as const) await c.invoice(number, 'Acme', '2026-03-01', '2026-03-31', [['4000', cents]]);
    paid.one = await receive(`${c.id}_I-1`, 12_000, '1015');
    paid.two = await receive(`${c.id}_I-2`, 8_000, '1015');
    deposit = String((await c.run('payment.deposit', { paymentIds: [paid.one, paid.two], bankAccountId: c.account('1010'), date: '2026-03-05' })).transactionId);
  });
  after(() => app?.stop());

  test('what cannot be is refused and changes nothing', async () => {
    const before = await c.trialBalance('2026-12-31');
    const waiting = await receive(`${c.id}_I-3`, 1_000, '1015');
    const refused = async (input: Row, says: RegExp) => { const answer = await c.refused('payment.void', input); assert.ok(answer.status >= 400 && answer.status < 500, JSON.stringify(answer)); assert.match(JSON.stringify(answer.body), says); };
    await refused(back(paid.one, { date: '2026-03-04' }), /before it had it on 2026-03-05/);
    await refused(back(waiting), /not taken to the bank yet/);
    await refused(back(paid.one, {}, { feeCents: 1_500 }), /expense account/);
    await refused(back(paid.one, {}, { feeCents: 1_500, feeAccountId: c.account('4000') }), /expense account/);
    await refused({ paymentId: paid.one }, /undo the deposit first/);
    await c.run('payment.void', { paymentId: waiting });
    assert.deepEqual(await c.trialBalance('2026-12-31'), before);
  });

  test('the money leaves the bank on its day, the invoice is due again, and the charge is its own entry', async () => {
    const done = await c.run('payment.void', back(paid.one, {}, { feeCents: 1_500, feeAccountId: c.account('6990') }));
    assert.deepEqual(await has('2026-03-11'), { bank: 20_000, drawer: 0, owed: 5_000, fees: 0 });
    assert.deepEqual(await has('2026-03-12'), { bank: 6_500, drawer: 0, owed: 17_000, fees: 1_500 });
    const invoice = await row('invoices', `${c.id}_I-1`), payment = await row('payments', paid.one);
    assert.deepEqual([invoice.amountPaidCents, invoice.status !== 'paid'], [0, true]);
    assert.deepEqual([payment.status, payment.voidDate, payment.returnedByBank], ['void', '2026-03-12', { date: '2026-03-12', bankAccountId: c.account('1010') }]);
    charge = String(done.feeTransactionId);
    // the statement shows two lines, so the books hold two entries
    assert.equal(done.transactionIds.length, 1);
    assert.deepEqual((await row('transactions', done.feeTransactionId)).lines.map((l: Row) => [l.accountId, l.amountCents]), [[c.account('6990'), 1_500], [c.account('1010'), -1_500]]);
  });

  test('the list of the bank waits for each line the statement will show', async () => {
    const seen = bankClearance(c.account('1010'), await c.rows('transactions') as never, [], '2026-03-01', '2026-03-31', 'USD', []);
    assert.equal(seen.bookBalanceCents, 6_500);
    assert.deepEqual(seen.rows.map(r => r.amountCents).toSorted((a, b) => a - b), [-12_000, -1_500, 20_000]);
  });

  test('pressed again, it is not returned twice', async () => {
    const before = await c.trialBalance('2026-12-31');
    await c.run('payment.void', back(paid.one, {}, { feeCents: 1_500, feeAccountId: c.account('6990') }));
    assert.deepEqual(await c.trialBalance('2026-12-31'), before);
  });

  test('the deposit did happen, so it can no longer be undone', async () => {
    const answer = await c.refused('journal.reverse', { id: deposit, reversalDate: '2026-03-20' });
    assert.equal(answer.status, 409, JSON.stringify(answer.body));
    assert.match(JSON.stringify(answer.body), /did happen and stays/);
  });

  test('a payment straight into the bank, returned from the bank line that shows it', async () => {
    const before = await has('2026-12-31');
    const direct = await receive(`${c.id}_I-3`, 5_000, '1010');
    assert.equal((await has('2026-12-31')).bank, before.bank + 5_000);
    await c.importStatement('Date,Description,Amount\n2026-03-12,RETURNED ITEM,-50.00\n2026-03-13,RETURNED ITEM OTHER,-49.00\n');
    const [line, other] = [await c.bankLine('ITEM'), await c.bankLine('OTHER')];
    const wrong = await c.refused('payment.void', back(direct, {}, { bankLineId: other.id }));
    assert.equal(wrong.status, 409);
    assert.match(JSON.stringify(wrong.body), /not the amount of the payment/);
    const done = await c.run('payment.void', back(direct, {}, { bankLineId: line.id }));
    const matched = await row('bankLines', line.id);
    assert.deepEqual([matched.status, matched.matchedTransactionId, matched.matchedPaymentId ?? null, (await row('bankLines', other.id)).status], ['matched', done.transactionIds[0], null, 'pending'], 'the line shows the void payment\'s reversal, not a payment made from it');
    assert.equal(done.feeTransactionId, undefined);
    assert.deepEqual(await has('2026-12-31'), before);
  });

  test('our own check to a vendor comes back: the money is in the bank again and the bill is due', async () => {
    await c.importRows('vendors', [{ name: 'Borel' }]);
    const vendorId = await c.idOf('vendors', 'Borel');
    const bill = await c.bill('B-1', 'Borel', '2026-03-01', '2026-03-31', [['6990', 7_000]]);
    const before = await c.trialBalance('2026-12-31');
    const made = await c.run('payment.receive', { vendorId, amountCents: 7_000, paymentDate: '2026-03-03', paymentMethod: 'check', cashAccountId: c.account('1010'), allocations: [{ documentId: bill, documentType: 'bill', amountCents: 7_000 }] });
    await c.run('payment.void', back(String(made.paymentId), {}, { feeCents: 900, feeAccountId: c.account('6990') }));
    const now = await c.trialBalance('2026-12-31');
    assert.deepEqual([now['1010'], now['6990']], [before['1010'] - 900, before['6990'] + 900]);
    assert.equal((await row('bills', bill)).amountPaidCents, 0);
  });

  test('a euro payment: the bank loses what it got, and the euro invoice is due again', async () => {
    // €100.00 invoiced at 1.10 = $110.00, paid at 1.20 = $120.00 in the bank, $10.00 gained; the return takes all three back
    const before = await c.trialBalance('2026-12-31');
    const euro = await c.invoice('I-4', 'Acme', '2026-03-01', '2026-03-31', [['4000', 10_000]], { currency: 'EUR', exchangeRate: 1.1 });
    const issued = await c.trialBalance('2026-12-31');
    const payment = await receive(euro, 10_000, '1015', { paymentExchangeRate: 1.2 });
    await c.run('payment.deposit', { paymentIds: [payment], bankAccountId: c.account('1010'), date: '2026-03-06' });
    assert.equal((await has('2026-12-31')).bank, (before['1010'] ?? 0) + 12_000);
    await c.run('payment.void', back(payment));
    const zero = (rows: Record<string, number>) => Object.fromEntries(Object.entries(rows).filter(([, cents]) => cents));
    assert.deepEqual(zero(await c.trialBalance('2026-12-31')), zero(issued));
    assert.equal((await row('invoices', euro)).amountPaidCents, 0);
  });

  test('a charge typed wrongly is undone alone: the return stands', async () => {
    const before = await has('2026-12-31');
    await c.run('journal.reverse', { id: charge, reversalDate: '2026-03-12' });
    assert.deepEqual(await has('2026-12-31'), { ...before, bank: before.bank + 1_500, fees: before.fees - 1_500 });
    assert.equal((await row('payments', paid.one)).status, 'void');
  });

  test('the books check themselves clean', async () => {
    const [transactions, payments, invoices] = await Promise.all(['transactions', 'payments', 'invoices'].map(table => c.rows(table)));
    const alarms = runDataChecks({ transactions, payments, invoices, baseCurrency: 'USD' } as never, DATA_CHECKS.filter(d => d.id === 'payment-ledger'));
    assert.deepEqual(alarms.map(a => a.title), []);
    // only advice (an old invoice, a customer without an address), nothing wrong
    const counts = (await c.healthProblems('2026-12-31')).map(p => [p.counts.high, p.counts.medium]);
    assert.deepEqual(counts, [[0, 0]]);
  });
});
