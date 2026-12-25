/**
 * A month-end currency revaluation starts from what the books hold (#1659, found by currencies-play-postgres.test.ts): after
 * part payments that can be a yen more or less than the open amount converted anew, and it stays under the branch it is of,
 * so the balance sheet and the profit of a branch have it too. Fictional company, real PostgreSQL, figures by hand.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('revaluation from the books', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  const today = new Date().toISOString().slice(0, 10), tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
  before(async () => {
    app = await startCompanies('revaluation-books');
    c = await app.company({ name: 'Heron Prints', currency: 'JPY', timezone: 'UTC', labels: { location: { values: ['Quayside', 'Hilltop'] } }, kinds: ['multi_brand_ecommerce'] });
    await c.importRows('customers', [{ name: 'Fernhollow' }]);
  });
  after(() => app?.stop());
  const sell = (number: string, cents: Array<[string, number]>) => c.invoice(number, 'Fernhollow', today, tomorrow, cents.map(([location, amount]) => ['4000', amount, { location }]), { currency: 'USD', exchangeRate: 150.5 });
  const of = async (branch: string, day: string) => c.byCode((await c.report('trial-balance', { asOfDate: day, labelDimension: 'location', labelValue: branch })).accounts, a => a.debit - a.credit);

  test('after part payments, and each branch its own part', async () => {
    const FX = c.codeOf('Rounding Differences');
    // Quayside: 1.03 dollars at 150.5 = 155.015, 155 yen. Paid 0.01 three times: 1.505 = 2 yen each. The books hold 149 yen
    // for the dollar that is left; converted anew it would be 150.5 = 151.
    const first = await sell('H-1', [['Quayside', 103]]);
    for (let i = 0; i < 3; i += 1) await c.run('payment.receive', { amountCents: 1, paymentDate: today, cashAccountId: c.account('1010'), customerId: await c.idOf('customers', 'Fernhollow'), entityName: 'Fernhollow', allocations: [{ documentId: first, documentType: 'invoice', amountCents: 1 }] });
    // 2.00 for Quayside and 4.00 for Hilltop: 301 and 602 yen
    await sell('H-2', [['Quayside', 200], ['Hilltop', 400]]);
    assert.deepEqual([(await of('Quayside', today))['1200'], (await of('Hilltop', today))['1200']], [149 + 301, 602]);

    // at 160 yen: 160 + 320 for Quayside, 640 for Hilltop
    await c.run('period.fxrevaluation', { date: today, rates: { USD: 160 } });
    const [quayside, hilltop] = [await of('Quayside', today), await of('Hilltop', today)];
    assert.deepEqual([quayside['1200'], quayside[FX]], [480, -30]);
    assert.deepEqual([hilltop['1200'], hilltop[FX]], [640, -38]);
    const next = await of('Quayside', tomorrow);
    assert.deepEqual([next['1200'], next[FX] ?? 0], [450, 0], 'gone the day after');

    await c.run('period.fxrevaluationundo', { date: today });
    assert.deepEqual([(await of('Quayside', today))['1200'], (await of('Hilltop', today))['1200']], [450, 602], 'undone for each branch');
  });
});
