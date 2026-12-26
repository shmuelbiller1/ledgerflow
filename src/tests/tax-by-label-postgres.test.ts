/** Tax for one branch: as its lines on the tax account say it, and every branch with the rest adds up to the whole report. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

const H = { location: 'Harbour Street' }, M = { location: 'Mill Lane' }, VALUES = [H.location, M.location, 'Unassigned'];

describe('tax by label', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('tax-by-label'); });
  after(async () => { await app?.stop(); });

  test('sales, purchases, credits, another currency and a line without tax', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Larch Kitchens', kinds: ['hospitality'], currency: 'GBP', timezone: 'UTC', labels: { location: { values: [H.location, M.location] } } });
    await c.importRows('customers', [{ name: 'Alder' }]);
    await c.importRows('vendors', [{ name: 'Fern' }]);
    const period = { startDate: '2026-03-01', endDate: '2026-03-31' }, taxed = (cents: number, more: Row = {}) => ({ taxVersion: 2, taxRate: 20, taxAmountCents: cents, ...more });
    const taxAccount = (await c.rows('chartAccounts')).find(a => /Tax Payable/.test(a.name)) as Row;
    // by hand: 100.00 and 50.00 at 20% are 20.00 and 10.00; the credit takes back a third of it, 10.00 as 6.67 and 3.33
    const one = await c.invoice('INV-1', 'Alder', '2026-03-02', '2026-04-02', [['4000', 100_00, H], ['4000', 50_00, M]], taxed(30_00));
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_CN-1`, data: { number: 'CN-1', customerId: await c.idOf('customers', 'Alder'), customerName: 'Alder', invoiceId: one, date: '2026-03-10', status: 'open', currency: 'GBP', ...taxed(10_00), amountCents: 60_00, remainingCents: 60_00 } });
    await c.invoice('INV-2', 'Alder', '2026-03-03', '2026-04-03', [['4000', 33_33, H], ['4000', 33_34]], taxed(13_33, { currency: 'USD', exchangeRate: 0.7891 }));
    // only 40.00 of these 90.00 is taxed
    await c.invoice('INV-3', 'Alder', '2026-03-04', '2026-04-04', [['4000', 40_00, M, { taxRate: 20 }], ['4000', 50_00, M, { taxExempt: true }]], taxed(8_00));
    await c.bill('B-1', 'Fern', '2026-03-05', '2026-04-05', [['5200', 60_00, H], ['5200', 15_00]], taxed(15_00));
    await c.invoice('INV-4', 'Alder', '2026-03-06', '2026-04-06', [['4000', 500_00, M]]);

    const read = async (labels?: string) => {
      const { rows, metadata, scope } = await c.report('registry/tax-summary', { ...period, ...(labels ? { labels } : {}) });
      const sum = (key: string, side: string) => (rows as Row[]).filter(r => String(r.cells.direction).startsWith(side)).reduce((total, r) => total + r.cells[key], 0);
      return { owed: metadata.netTaxLiabilityCents as number, figures: [sum('taxableBaseCents', 'Output'), sum('taxCents', 'Output'), sum('taxableBaseCents', 'Input'), sum('taxCents', 'Input')], scope };
    };
    const whole = await read(), parts = await Promise.all(VALUES.map(value => read(`location=${value}`)));
    whole.figures.forEach((figure, i) => assert.equal(parts.reduce((sum, part) => sum + part.figures[i], 0), figure, `figure ${i} of the branches and the rest is the whole`));
    const onAccount = async (value: string) => {
      const { accounts } = await c.report('trial-balance', { asOfDate: period.endDate, labels: `location=${value}` });
      const found = (accounts as Row[]).find(a => a.id === taxAccount.id);
      return found ? found.credit - found.debit : 0;
    };
    assert.deepEqual(parts.map(part => part.owed), await Promise.all(VALUES.map(onAccount)), 'as the tax account says it under each label');
    // Mill Lane: 50.00 less a third, and 40.00 of the third invoice; tax 10.00 − 3.33 + 8.00
    assert.deepEqual(parts[1].figures, [73_33, 14_67, 0, 0]);
    assert.ok(parts[1].scope.labelFilter);
    // a branch without tax has no part of the amount that is taxed; a purchase line on the tax account itself; equal lines
    const only = async (month: string, value?: string) => {
      const { rows } = await c.report('registry/tax-summary', { startDate: `${month}-01`, endDate: `${month}-28`, ...(value ? { labels: `location=${value}` } : {}) });
      return (rows as Row[]).map(r => [r.cells.taxableBaseCents, r.cells.taxCents]);
    };
    await c.invoice('INV-5', 'Alder', '2026-04-02', '2026-05-02', [['4000', 100_00, H, { taxTreatment: 'zero_rated' }], ['4000', 100_00, M, { taxTreatment: 'exempt' }]], { taxVersion: 2, taxAmountCents: 0 });
    assert.deepEqual([await only('2026-04'), await only('2026-04', H.location), await only('2026-04', M.location)], [[[100_00, 0]], [[100_00, 0]], [[0, 0]]]);
    await c.bill('B-2', 'Fern', '2026-05-02', '2026-06-02', [['5200', 100_00, H], [String(taxAccount.code), 30_00, H]], taxed(26_00));
    assert.deepEqual([await only('2026-05'), await only('2026-05', H.location), await only('2026-05', 'Unassigned')], [[[130_00, -26_00]], [[130_00, 0]], [[0, -26_00]]], 'its tax line carries no branch in the books either');
    await c.invoice('INV-6', 'Alder', '2026-06-02', '2026-07-02', [['4000', 50_01, H], ['4000', 50_01, M]], { taxVersion: 2, taxRate: 5, taxAmountCents: 5_05, currency: 'USD', exchangeRate: 0.7893 });
    const [[half]] = await only('2026-06', H.location), [[other]] = await only('2026-06', M.location);
    assert.ok(Math.abs(half - other) <= 1, `two equal lines: ${half} and ${other}`);

    // prices with their tax in them: 120.00 at 20% and 110.00 at 10% are 100.00 each before it
    await c.invoice('INV-7', 'Alder', '2026-07-02', '2026-08-02', [['4000', 120_00, H, { taxRate: 20, taxAmountCents: 20_00 }], ['4000', 110_00, M, { taxRate: 10, taxAmountCents: 10_00 }]], { taxVersion: 2, taxInclusive: true, taxAmountCents: 30_00, amountCents: 230_00 });
    assert.deepEqual([(await only('2026-07'))[0][0], (await only('2026-07', H.location))[0][0], (await only('2026-07', M.location))[0][0]], [200_00, 100_00, 100_00]);

    const refused = await c.report('registry/tax-summary', { ...period, labels: 'category=Revenue' }).then(() => 'answered', (error: Error) => error.message);
    assert.match(refused, /LABEL_UN/);
  });
});
