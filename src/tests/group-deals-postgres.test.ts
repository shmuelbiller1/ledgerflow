/**
 * What the companies of a group did with each other and with others (#1659, found by group-play-postgres.test.ts), each fault by
 * itself with figures by hand. Fictional companies, real PostgreSQL, the commands the screens use.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';
import { callApi } from './helpers/liveApiServer';
import { translate } from '../server/reports/groupReport';

test('a translated column adds up, whatever each line was rounded to', () => {
  // 1.01 + nothing sold less 0.33 and 0.33 at 1.5: 1.515 = 1.52, 0.495 = 0.50 twice; the profit of the column is 0.52 (0.35 at 1.5 is 0.525 = 0.53)
  const own = { income: 101, cogs: 33, grossProfit: 68, expense: 33, netIncome: 35, totalAssets: 35, totalLiabilities: 0, totalEquity: 35, equityAccounts: 0, earlierProfit: 0 };
  const seen = translate(own, { closing: 1.5, average: 1.5, historical: 1.5 }, 'EUR', 'USD');
  assert.deepEqual([seen.income, seen.cogs, seen.expense, seen.grossProfit, seen.netIncome], [152, 50, 50, 102, 52]);
  assert.equal(seen.totalAssets, seen.totalLiabilities + seen.totalEquity);
});

describe('deals inside and outside a group', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let [holding, works, friend]: Company[] = [];
  let groupId = '';
  before(async () => {
    app = await startCompanies('group-deals');
    const open = async (name: string) => {
      const c = await app.company({ name, currency: 'USD', timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
      await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' }); // room for three companies
      return c;
    };
    [holding, works, friend] = [await open('Maple Holding'), await open('Rowan Works'), await open('Hazel Friends')];
    const { status, json } = await callApi(app.base, 'POST', '/api/v1/account/groups', { token: app.token, body: { name: 'Maple and Rowan', workspaceIds: [holding.id, works.id] } });
    assert.equal(status, 201, JSON.stringify(json));
    groupId = String((json as Row).group.id);
  });
  after(() => app?.stop());
  const total = async (startDate: string, endDate: string) => (await app.groupSummary({ groupId, startDate, endDate })).total as Row;
  const deal = (from: Company, to: Company, amountCents: number, date: string, [gives, gets]: [string, string]) => from.run('journal.intercompany', { sourceWorkspaceId: from.id, targetWorkspaceId: to.id, amountCents, date, sourceAccountId: from.account(gives), targetAccountId: to.account(gets) });

  test('what a company outside the group owes, or is owed, stays in the group', async () => {
    await deal(holding, friend, 70_00, '2026-01-10', ['1010', '1010']); // lent to a friend: 70.00 is still to come
    await deal(friend, works, 25_00, '2026-01-11', ['1010', '1010']); // borrowed from the friend: 25.00 is owed
    await deal(holding, works, 40_00, '2026-01-12', ['1010', '1010']); // between the two: nobody's outside
    const t = await total('2026-01-01', '2026-01-31');
    assert.deepEqual([t.totalAssets, t.totalLiabilities, t.eliminated.assets, t.eliminated.liabilities], [70_00 + 25_00 - 70_00, 25_00, 40_00, 40_00]);
  });

  test('undoing a deal later does not change the month it was made in, and is taken out in its own month', async () => {
    const fee = await deal(holding, works, 10_00, '2026-02-10', ['4000', '5000']);
    const february = await total('2026-02-01', '2026-02-28');
    assert.deepEqual([february.income, february.cogs, february.netIncome], [0, 0, 0], 'the group did not sell to itself');
    await holding.run('journal.reverse', { id: fee.sourceTxId, reversalDate: '2026-04-05' });
    await works.run('journal.reverse', { id: fee.targetTxId, reversalDate: '2026-04-06' });
    assert.deepEqual(await total('2026-02-01', '2026-02-28'), february, 'February is what it was');
    for (const [from, to] of [['2026-04-01', '2026-04-30'], ['2026-01-01', '2026-12-31']]) {
      const t = await total(from, to);
      assert.deepEqual([t.income, t.cogs, t.netIncome], [0, 0, 0], `${from} to ${to}`);
    }
  });

  test('goods one company still holds of another: the profit is out while they are there, and gone from the day they go back', async () => {
    // Rowan sells Maple goods that cost it 60.00 for 100.00 in May; both sides are undone in June
    const stock = (await holding.rows('chartAccounts')).find(a => a.role === 'inventory' || /inventory/i.test(a.name))!;
    const sale = await works.run('journal.intercompany', { sourceWorkspaceId: works.id, targetWorkspaceId: holding.id, amountCents: 100_00, date: '2026-05-10', sourceAccountId: works.account('4000'), targetAccountId: stock.id });
    const own = (await works.rows('chartAccounts')).find(a => a.code === stock.code)!;
    await works.entry('2026-05-10', 'Cost of the goods', [['5000', 60_00], [String(own.code), -60_00]]);
    const may = await total('2026-05-01', '2026-05-31');
    assert.deepEqual([may.income, may.cogs, may.netIncome, may.eliminated.unrealizedProfit], [0, 0, 0, 40_00]);
    await works.run('journal.reverse', { id: sale.sourceTxId, reversalDate: '2026-06-02' });
    await holding.run('journal.reverse', { id: sale.targetTxId, reversalDate: '2026-06-02' });
    assert.deepEqual(await total('2026-05-01', '2026-05-31'), may, 'May is what it was');
    const june = await total('2026-06-01', '2026-06-30');
    // the cost of the goods was not undone: 60.00 of cost stays in May's and the year's own books, June has none
    assert.deepEqual([june.income, june.cogs, june.eliminated.unrealizedProfit ?? 0], [0, 60_00, 0]);
  });

  test('of goods from two sales, the one that was sent back leaves no profit in stock; a fee takes no cost of goods', async () => {
    const code = String((await holding.rows('chartAccounts')).find(a => a.role === 'inventory' || /inventory/i.test(a.name))!.code);
    const sell = async (date: string, price: number, cost: number) => {
      const sale = await deal(works, holding, price, date, ['4000', code]);
      await works.entry(date, 'Cost of the goods', [['5000', cost], [code, -cost]]);
      return sale;
    };
    const profitInStock = async (from: string, to: string) => (await total(from, to)).eliminated.unrealizedProfit ?? 0;
    // 100.00 of goods that cost 60.00 and 200.00 that cost 120.00: 40.00 and 80.00 of profit. Maple undoes the first.
    const first = await sell('2026-07-05', 100_00, 60_00);
    await sell('2026-07-06', 200_00, 120_00);
    assert.equal(await profitInStock('2026-07-01', '2026-07-10'), 120_00);
    await holding.run('journal.reverse', { id: first.targetTxId, reversalDate: '2026-07-20' });
    assert.equal(await profitInStock('2026-07-01', '2026-07-31'), 80_00);
    // on one day fees, undone and not, and goods for 200.00 that cost 120.00: 80.00 more
    for (const undone of [true, true, true, false, false]) {
      const fee = await deal(works, holding, 100_00, '2026-08-10', ['4000', '5000']);
      if (undone) for (const [c, id] of [[works, fee.sourceTxId], [holding, fee.targetTxId]] as const) await c.run('journal.reverse', { id, reversalDate: '2026-08-12' });
    }
    await sell('2026-08-10', 200_00, 120_00);
    assert.equal(await profitInStock('2026-08-01', '2026-08-31'), 160_00);
  });
});
