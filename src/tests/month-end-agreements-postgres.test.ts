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
});
