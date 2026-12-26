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
        assert.match(JSON.stringify(refused.body), /expense or cost of goods account of these books, or an asset/);
      }
      assert.deepEqual(await cost(), [270, 50, 0]);
    });
  }
});

describe('a credit on an asset the bill bought (SF-11)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('credit-asset'); });
  after(async () => { await app?.stop(); });

  for (const [currency, unit] of [['EUR', 100], ['JPY', 1]] as const) {
    test(`${currency}: a credit on equipment lowers the equipment, never below what the bill put there`, { timeout: 60_000 }, async () => {
      const c = await app.company({ name: `Rowan ${currency}`, kinds: ['multi_brand_ecommerce'], currency, timezone: 'Europe/Dublin', labels: {} });
      await c.addAccount('1590', 'Printing press', 'asset', 'Fixed Assets');
      const paper = (await c.rows('chartAccounts')).find(a => a.type === 'expense')! as Row;
      const stock = (await c.rows('chartAccounts')).find(a => a.type === 'asset' && a.category === 'Inventory') as Row | undefined;
      await c.importRows('vendors', [{ name: 'Claywork' }]);
      const vendorId = (await c.rows('vendors'))[0].id, billId = `press-${currency}`, pressId = String((await c.rows('chartAccounts')).find(a => a.code === '1590')!.id);
      await c.run('bill.create', { bill: { id: billId, workspaceId: c.id, vendorId, vendorName: 'Claywork', number: 'B-7', date: '2026-03-02', dueDate: '2026-04-01', status: 'approved', currency,
        amountCents: 600 * unit, splits: [{ accountId: pressId, amountCents: 100 * unit }, { accountId: paper.id, amountCents: 500 * unit }] } });
      const on = async () => {
        const sums = new Map<string, number>();
        for (const t of await c.rows('transactions')) for (const l of t.lines as Row[]) sums.set(l.accountId, (sums.get(l.accountId) || 0) + l.amountCents);
        return [pressId, paper.id].map(id => (sums.get(id) || 0) / unit);
      };
      const credit = (id: string, amount: number, more: Row = {}) => ({ vendorCredit: { id: `${id}-${currency}`, workspaceId: c.id, vendorId, vendorName: 'Claywork', number: id, billId, date: '2026-03-10', status: 'open', currency, amountCents: amount * unit, remainingCents: amount * unit, ...more } });
      assert.deepEqual(await on(), [100, 500]);
      const much = await c.refused('vendorcredit.create', credit('X-1', 300, { accountId: pressId }));
      assert.match(JSON.stringify(much.body), /left on .*Printing press/);
      await c.run('vendorcredit.create', credit('X-2', 60));
      assert.deepEqual(await on(), [90, 450], 'without a choice: as the bill, one part to five');
      await c.run('vendorcredit.create', credit('X-3', 80, { accountId: pressId }));
      assert.deepEqual(await on(), [10, 450]);
      assert.ok((await c.refused('vendorcredit.create', credit('X-4', 11, { accountId: pressId }))).status < 500, 'the other credits count too');
      await c.run('vendorcredit.update', { id: `X-3-${currency}`, data: { amountCents: 90 * unit, remainingCents: 90 * unit } });
      assert.deepEqual(await on(), [0, 450], 'its own earlier entry does not count against it');
      await c.run('vendorcredit.create', credit('X-5', 60));
      const [left, rest] = await on();
      assert.deepEqual([left, left + rest < 450], [0, true], 'nothing is left on the press, so none of it goes there');
      // two credits saved at the same moment: each alone fits in what the second press bill put there, together they do not
      const twice = `twice-${currency}`;
      await c.run('bill.create', { bill: { id: twice, workspaceId: c.id, vendorId, vendorName: 'Claywork', number: 'B-8', date: '2026-03-02', dueDate: '2026-04-01', status: 'approved', currency,
        amountCents: 100 * unit, splits: [{ accountId: pressId, amountCents: 100 * unit }] } });
      const post = (id: string) => c.run('vendorcredit.create', credit(id, 80, { billId: twice, accountId: pressId })).then(() => 'saved', (err: Error) => err.message);
      const both = await Promise.all([post('Y-1'), post('Y-2')]);
      assert.equal(both.filter(answer => answer === 'saved').length, 1, both.join(' | '));
      assert.deepEqual((await on())[0], 20, 'never below nothing');
      if (stock) assert.ok((await c.refused('vendorcredit.create', credit('X-6', 5, { accountId: stock.id }))).status < 500);
    });
  }
});
