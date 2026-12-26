/**
 * The month-end checklist compares what the records add up to with what their accounts hold (monthEndAgreements.ts).
 * Dell Works invoices 300.00 in January, is paid 200.00 of it in February, and owes a supplier 120.00.
 * End of January: customers owe 300.00, suppliers are owed 120.00. End of February: 100.00 and 120.00.
 * Then 10.00 is written straight on the receivable account on 20 February: the account says 110.00.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

describe('the month-end checklist beside the accounts', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('agrees'); });
  after(async () => { await app?.stop(); });

  test('agrees as of each month, says a difference, and lets a person sign it off', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Dell Works', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: ['Mill Lane'] } } });
    await c.importRows('customers', [{ name: 'Alder' }]);
    await c.importRows('vendors', [{ name: 'Fern' }]);
    const receivable = c.codeOf('Receivables');
    const invoice = await c.invoice('INV-1', 'Alder', '2026-01-10', '2026-02-10', [['4000', 300_00]]);
    const cost = String((await c.rows('chartAccounts')).find(a => a.type === 'expense')!.code);
    await c.bill('B-1', 'Fern', '2026-01-12', '2026-02-12', [[cost, 120_00]]);
    await c.run('payment.receive', { paymentDate: '2026-02-05', amountCents: 200_00, cashAccountId: c.account('1010'), allocations: [{ documentId: invoice, documentType: 'invoice', amountCents: 200_00 }] });

    const month = async (day: string) => {
      const list = await c.report('registry/month-end-checklist', { asOfDate: day });
      const step = (id: string) => (list.rows as Row[]).find(row => row.id === id)?.cells;
      return { agreements: list.metadata.agreements, left: list.metadata.stepsLeft as string[], step };
    };
    const january = await month('2026-01-31');
    assert.deepEqual(january.agreements, [{ id: 'receivables', recordsCents: 300_00, booksCents: 300_00 }, { id: 'payables', recordsCents: 120_00, booksCents: 120_00 }], 'as it was then, though part was paid since');
    assert.deepEqual([january.step('receivables')?.state, january.step('receivables')?.detail], ['done', 'Both say $300.00 on 2026-01-31.']);
    assert.equal(january.step('stock'), undefined, 'a business without stock is not asked about it');

    await c.entry('2026-02-20', 'Written straight on the account', [[receivable, 10_00], ['4000', -10_00]]);
    const february = await month('2026-02-15');
    assert.deepEqual(february.agreements[0], { id: 'receivables', recordsCents: 100_00, booksCents: 110_00 });
    assert.deepEqual([february.step('receivables')?.state, february.step('payables')?.state], ['needs attention', 'done']);
    assert.match(String(february.step('receivables')?.detail), /come to \$100\.00; the receivable accounts hold \$110\.00 \(\$10\.00 apart\)/);
    assert.ok(february.left.includes('receivables'));
    assert.equal((await month('2026-01-31')).agreements[0].booksCents, 300_00, 'January is as it was');

    await c.run('period.signoff', { month: '2026-02', itemId: 'receivables' });
    const signed = await month('2026-02-15');
    assert.deepEqual([signed.step('receivables')?.state, signed.left.includes('receivables')], ['signed off', false]);
  });

  test('correct books are not called different: money waiting, wages, a loan, stock on an account alone, a refund taken back later', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Moss Lane', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: ['Mill Lane'] } } });
    await c.importRows('customers', [{ name: 'Alder' }]);
    await c.importRows('vendors', [{ name: 'Fern' }]);
    const chart = await c.rows('chartAccounts');
    // the ready-made chart has an account for deposits; many books that came from another program do not
    for (const account of chart.filter(a => a.category !== 'Cash' && /deposit|prepay|prepaid|advance/i.test(String(a.name)))) await app.db.collection('chartAccounts').doc(account.id).delete();
    await c.importRows('accounts', [['2290', 'Wages Payable', 'liability', 'Payables'], ['1390', 'Staff loan receivable', 'asset', 'Other']].map(([code, name, type, category]) => ({ code, name, type, category })));
    await c.readChart();
    const cost = String(chart.find(a => a.type === 'expense')!.code), bank = c.account('1010');
    const pay = (input: Row) => c.run('payment.receive', { cashAccountId: bank, ...input });
    const agreements = async (day: string) => (await c.report('registry/month-end-checklist', { asOfDate: day })).metadata.agreements as Array<{ id: string; recordsCents: number; booksCents: number }>;
    const agree = async (day: string, expected: Record<string, number>) => {
      const all = await agreements(day);
      assert.deepEqual(Object.fromEntries(all.map(a => [a.id, a.recordsCents])), expected, `${day}: ${JSON.stringify(all)}`);
      for (const one of all) assert.equal(one.booksCents, one.recordsCents, `${one.id} on ${day}`);
    };

    // customers: 100.00 invoiced and paid with 120.00, and 50.00 sent before any invoice. Suppliers: 70.00, paid with 90.00
    const invoice = await c.invoice('INV-1', 'Alder', '2026-01-10', '2026-02-10', [['4000', 100_00]]);
    await pay({ paymentDate: '2026-01-15', amountCents: 120_00, allocations: [{ documentId: invoice, documentType: 'invoice', amountCents: 100_00 }] });
    const early = await pay({ paymentDate: '2026-01-20', amountCents: 50_00, customerId: await c.idOf('customers', 'Alder'), allocations: [] });
    const bill = await c.bill('B-1', 'Fern', '2026-01-12', '2026-02-12', [[cost, 70_00]]);
    await pay({ paymentDate: '2026-01-18', amountCents: 90_00, allocations: [{ documentId: bill, documentType: 'bill', amountCents: 70_00 }] });
    // wages owed, a loan to a colleague, and food kept on the inventory account without items
    await c.entry('2026-01-31', 'Wages of January', [[cost, 40_00], ['2290', -40_00]]);
    await c.entry('2026-01-31', 'Lent to a colleague', [['1390', 15_00], ['1010', -15_00]]);
    const food = chart.find(a => a.category === 'Inventory');
    assert.ok(food, 'the ready-made chart of a restaurant has an inventory account');
    await c.entry('2026-01-31', 'Food in the kitchen', [[String(food.code), 50_00], ['1010', -50_00]]);
    await agree('2026-01-31', { receivables: -70_00, payables: -20_00 });

    // in February the 50.00 pays a new invoice: January stays as it was
    const second = await c.invoice('INV-2', 'Alder', '2026-02-03', '2026-03-03', [['4000', 80_00]]);
    await c.run('payment.apply', { paymentId: early.paymentId, date: '2026-02-05', allocations: [{ documentId: second, documentType: 'invoice', amountCents: 50_00 }] });
    await agree('2026-01-31', { receivables: -70_00, payables: -20_00 });
    await agree('2026-02-28', { receivables: 10_00, payables: -20_00 });

    // a credit of 40.00 in March, paid back that month; the refund is taken back in April
    await c.run('creditnote.create', { creditNote: { customerId: await c.idOf('customers', 'Alder'), customerName: 'Alder', number: 'CN-1', date: '2026-03-02', reason: 'Broken cups', amountCents: 40_00, status: 'open', items: [{ id: 'l1', description: 'Cups', quantity: 1, rateCents: 40_00, amountCents: 40_00, accountId: c.account('4000') }] } });
    const [credit] = await c.rows('creditNotes');
    const refund = await c.run('payment.creditrefund', { kind: 'customer', creditId: credit.id, amountCents: 40_00, date: '2026-03-25', cashAccountId: bank });
    await agree('2026-03-31', { receivables: 10_00, payables: -20_00 });
    await c.run('journal.reverse', { id: refund.transactionId, reversalDate: '2026-04-10', reason: 'Not sent' });
    await agree('2026-03-31', { receivables: 10_00, payables: -20_00 });
    await agree('2026-04-30', { receivables: -30_00, payables: -20_00 });
  });
});

describe('the month-end rates in the checklist', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('rates'); });
  after(async () => { await app?.stop(); });

  test('documents in another currency ask for the month-end rates, for each month as it was', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Fell Prints', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: ['Mill Lane'] } } });
    await c.importRows('customers', [{ name: 'Alder' }]);
    await c.importRows('vendors', [{ name: 'Fern' }]);
    if (!(await c.rows('chartAccounts')).some(a => /unreali[sz]ed/i.test(String(a.name)))) await c.importRows('accounts', [{ code: '7990', name: 'Unrealized FX Gain/Loss', type: 'expense' }]);
    await c.readChart();
    const cost = String((await c.rows('chartAccounts')).find(a => a.type === 'expense')!.code);
    const month = async (day: string) => {
      const list = await c.report('registry/month-end-checklist', { asOfDate: day });
      return { rates: list.metadata.rates as Row | undefined, step: (list.rows as Row[]).find(row => row.id === 'rates')?.cells as Row | undefined, records: (list.rows as Row[]).filter(row => String(row.id).startsWith('rates:')).map(row => row.cells.record), left: list.metadata.stepsLeft as string[] };
    };
    const dollars = await c.invoice('INV-1', 'Alder', '2026-01-10', '2026-02-10', [['4000', 300_00]]);
    await c.run('payment.receive', { paymentDate: '2026-02-05', amountCents: 300_00, cashAccountId: c.account('1010'), allocations: [{ documentId: dollars, documentType: 'invoice', amountCents: 300_00 }] });
    assert.deepEqual([(await month('2026-01-31')).rates, (await month('2026-01-31')).step], [undefined, undefined], 'books in one currency are not asked');

    // 100.00 pounds in January, 5,000 yen in February, the pounds paid on 5 March
    const pounds = await c.invoice('INV-2', 'Alder', '2026-01-12', '2026-02-12', [['4000', 100_00]], { currency: 'GBP', exchangeRate: 1.25 });
    await c.bill('B-1', 'Fern', '2026-02-03', '2026-03-03', [[cost, 5_000]], { currency: 'JPY', exchangeRate: 0.0065 });
    const january = await month('2026-01-31');
    assert.deepEqual(january.rates, { open: 1, currencies: ['GBP'], done: false });
    assert.deepEqual([january.step?.state, january.step?.count, january.records, january.left.includes('rates')], ['needs attention', 1, ['INV-2'], true]);
    assert.match(String(january.step?.detail), /^1 open in GBP on 2026-01-31: /);

    // an invoice in the books' own currency was paid in February: that has nothing to do with January's rates
    await c.run('period.fxrevaluation', { date: '2026-01-31', rates: { GBP: 1.3 } });
    const posted = await month('2026-01-31');
    assert.deepEqual([posted.rates, posted.step?.state, posted.step?.count, posted.records, posted.left.includes('rates')], [{ open: 0, currencies: [], done: true }, 'done', 0, [], false]);
    assert.deepEqual((await month('2026-02-28')).rates, { open: 2, currencies: ['GBP', 'JPY'], done: false }, 'January says nothing about February');

    await c.run('payment.receive', { paymentDate: '2026-03-05', amountCents: 100_00, paymentExchangeRate: 1.28, paymentRateSource: 'typed', cashAccountId: c.account('1010'), allocations: [{ documentId: pounds, documentType: 'invoice', amountCents: 100_00 }] });
    assert.deepEqual((await month('2026-02-28')).rates?.open, 2, 'paid since, open then');
    assert.deepEqual((await month('2026-03-31')).rates, { open: 1, currencies: ['JPY'], done: false });
    assert.equal((await month('2099-01-31')).rates, undefined, 'a day that has not come has no rates');

    await c.invoice('INV-3', 'Alder', '2026-01-20', '2026-02-20', [['4000', 40_00]], { currency: 'GBP', exchangeRate: 1.26 });
    const late = await month('2026-01-31');
    assert.deepEqual([late.rates, late.records], [{ open: 1, currencies: ['GBP'], done: false }, ['INV-3']], 'made after the rates of January were posted');
  });
});
