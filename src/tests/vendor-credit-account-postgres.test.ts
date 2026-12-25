/**
 * HARD-10: a supplier's credit lowers the cost account the person names. Without one it follows the credited bill, and
 * without a bill the usual expense account. Worked by hand: a bill of 300 to rent and 100 to repairs, a credit of 40.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

describe('the account a vendor credit lowers', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('credit-account'); });
  after(async () => { await app?.stop(); });

  for (const [currency, unit] of [['EUR', 100], ['JPY', 1]] as const) {
    test(`${currency}: named, changed, and left to the bill`, { timeout: 60_000 }, async () => {
      const c = await app.company({ name: `Birch ${currency}`, kinds: ['multi_brand_ecommerce'], currency, timezone: 'Europe/Dublin', labels: {} });
      const costs = (await c.rows('chartAccounts')).filter(a => a.type === 'expense').slice(0, 3) as Row[];
      const [rent, repairs, other] = costs;
      assert.ok(other, 'three cost accounts to tell apart');
      await c.importRows('vendors', [{ name: 'Claywork' }]);
      const vendorId = (await c.rows('vendors'))[0].id;
      const billId = `bill-${currency}`;
      await c.run('bill.create', { bill: { id: billId, workspaceId: c.id, vendorId, vendorName: 'Claywork', number: 'B-1', date: '2026-03-02', dueDate: '2026-04-01', status: 'approved', currency,
        amountCents: 400 * unit, splits: [{ accountId: rent.id, amountCents: 300 * unit }, { accountId: repairs.id, amountCents: 100 * unit }] } });
      const cost = async () => {
        const sums = new Map<string, number>();
        for (const t of await c.rows('transactions')) for (const l of t.lines as Row[]) sums.set(l.accountId, (sums.get(l.accountId) || 0) + l.amountCents);
        return costs.map(a => (sums.get(a.id) || 0) / unit);
      };
      const credit = (id: string, more: Row = {}) => ({ id, workspaceId: c.id, vendorId, vendorName: 'Claywork', number: id, date: '2026-03-10', status: 'open', currency, amountCents: 40 * unit, remainingCents: 40 * unit, ...more });
      assert.deepEqual(await cost(), [300, 100, 0]);
      await c.run('vendorcredit.create', { vendorCredit: credit(`VC-1-${currency}`, { billId }) });
      assert.deepEqual(await cost(), [270, 90, 0], 'as the bill: three parts to one');
      await c.run('vendorcredit.update', { id: `VC-1-${currency}`, data: { accountId: other.id } });
      assert.deepEqual(await cost(), [300, 100, -40], 'all of it where the person says');
      await c.run('vendorcredit.update', { id: `VC-1-${currency}`, data: { reason: 'Late delivery' } });
      assert.deepEqual(await cost(), [300, 100, -40], 'another change keeps it');
      await c.run('vendorcredit.update', { id: `VC-1-${currency}`, data: { accountId: '' } });
      assert.deepEqual(await cost(), [270, 90, 0], 'back to the bill');
      await c.run('vendorcredit.create', { vendorCredit: credit(`VC-2-${currency}`, { accountId: repairs.id }) });
      assert.deepEqual(await cost(), [270, 50, 0], 'also without a bill');
      const bank = (await c.rows('chartAccounts')).find(a => a.type === 'asset')!;
      for (const accountId of [bank.id, 'nowhere']) {
        const refused = await c.refused('vendorcredit.create', { vendorCredit: credit(`VC-3-${currency}`, { accountId }) });
        assert.ok(refused.status >= 400 && refused.status < 500, `${refused.status} ${JSON.stringify(refused.body)}`);
        assert.match(JSON.stringify(refused.body), /expense or cost of goods account/);
      }
      assert.deepEqual(await cost(), [270, 50, 0]);
    });
  }
});
