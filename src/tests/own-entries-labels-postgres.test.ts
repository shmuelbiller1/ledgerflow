/**
 * Entries the program makes by itself keep the branch they belong to: a bill or an invoice spread over months, and the
 * depreciation, move and sale of an asset. Larkfield Bakeries (fictional), two branches with a balance sheet each, books in
 * US dollars, January to May 2026. Through the real commands and a real database.
 *
 * Worked out by hand, in dollars (H = Harbour Street, M = Mill Lane):
 *
 *   insurance 1,200.01 over three months: 400.00, 400.00, 400.01. A month's 400.00 goes over 700.01 and 500.00, so
 *     H 233.33 and M 166.67; then what is left (466.68 and 333.33) shares the next 400.00: 233.34 and 166.66; the
 *     last month gets the rest: 233.34 and 166.67. H 700.01, M 500.00.
 *   van 12,000.00 over 60 months from February: 200.00 a month. At H until 10 April, then at M.
 *   oven 3,600.00 over 36 months from February: 100.00 a month, at M.
 *   the van goes to M at 12,000.00 - 400.00 = 11,600.00, and is sold on 15 May for 10,000.00: with May's 200.00 it had lost
 *     800.00, so the loss is 12,000.00 - 800.00 - 10,000.00 = 1,200.00, at M.
 *
 *                                    H             M
 *   insurance                     700.01        500.00
 *   depreciation                  400.00        800.00   (M: 100, 100, 300, 300)
 *   loss on the van                           1,200.00
 *   result                     -1,100.01     -2,500.00
 *   cash                       20,000.00     16,400.00   (M: 10,000 - 3,600 + 10,000)
 *   oven, less 400.00                         3,200.00
 *   between the branches       11,600.00    -11,600.00
 *   total assets               31,600.00      8,000.00
 *   owed to vendors            12,700.01        500.00
 *   the owner's money          20,000.00     10,000.00
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { heldByBranch } from './helpers/heldByBranch';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const H = { location: 'Harbour Street' }, M = { location: 'Mill Lane' };
const BRANCHES = [H.location, M.location];
const OPTIONS = { timeout: 120_000 };

describe('entries the program makes keep their branch', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('own-entries'); });
  after(async () => { await app?.stop(); });

  const open = async (name: string, currency: string) => {
    const c = await app.company({ name, kinds: ['hospitality'], currency, timezone: 'UTC', labels: { location: { values: BRANCHES, ownBalance: true } } });
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' }); // three companies for one owner
    await c.importRows('accounts', [
      ['1410', 'Prepaid Expenses', 'asset'], ['1610', 'Vehicles and Ovens', 'asset'], ['1690', 'Accumulated Depreciation', 'asset'], ['1980', 'Between branches', 'asset'],
      ['2410', 'Deferred Revenue', 'liability'], ['6810', 'Insurance', 'expense'], ['6820', 'Depreciation Expense', 'expense'], ['6830', 'Loss on assets sold', 'expense'],
    ].map(([code, account, type]) => ({ code, name: account, type })));
    await c.readChart();
    await c.importRows('vendors', [{ name: 'Fernhill Cover' }, { name: 'Oakmoor Motors' }]);
    await c.importRows('customers', [{ name: 'Alder & Finch' }]);
    return c;
  };
  const asset = (c: Company, id: string, more: Row) => c.run('record.save', { collection: 'assets', create: true, id: `${c.id}_${id}`, data: {
    name: id, salvageValueCents: 0, depreciationMethod: 'straight-line', accumulatedDepreciationCents: 0, status: 'active',
    assetAccountId: c.account('1610'), accumulatedAccountId: c.account('1690'), expenseAccountId: c.account('6820'), ...more,
  } });
  const saved = async (c: Company, id: string) => (await c.rows('assets')).find(a => a.id === `${c.id}_${id}`) as Row;
  const depreciate = async (c: Company, ...months: string[]) => { for (const month of months) await c.run('period.depreciation', { month }); };
  const held = heldByBranch;

  test('insurance over three months, a van that changes branch and is sold, an oven', OPTIONS, async () => {
    const c = await open('Larkfield Bakeries', 'USD');
    await c.entry('2026-01-02', 'Owner puts money in', [['1010', 20_000_00, H], ['1010', 10_000_00, M], ['3000', -20_000_00, H], ['3000', -10_000_00, M]]);
    const cover = await c.bill('B-1', 'Fernhill Cover', '2026-01-15', '2026-02-15', [['6810', 700_01, H], ['6810', 500_00, M]]);
    await c.run('bill.spread', { billId: cover, expenseAccountId: c.account('6810'), prepaidAccountId: c.account('1410'), amountCents: 1_200_01, months: 3, startMonth: '2026-01' });
    const months: Row = {};
    for (const [month, end] of [['01', '31'], ['02', '28'], ['03', '31']]) {
      const by = await c.report('by-label', { dimensionId: 'location', startDate: `2026-${month}-01`, endDate: `2026-${month}-${end}` });
      months[month] = Object.fromEntries(by.columns.filter((x: Row) => x.expense).map((x: Row) => [x.value ?? x.name, x.expense]));
    }
    assert.deepEqual(months, { '01': { 'Harbour Street': 233_33, 'Mill Lane': 166_67 }, '02': { 'Harbour Street': 233_34, 'Mill Lane': 166_66 }, '03': { 'Harbour Street': 233_34, 'Mill Lane': 166_67 } });
    assert.deepEqual(await held(c, '1410', '2026-01-31'), { 'Harbour Street': 466_68, 'Mill Lane': 333_33 });
    assert.deepEqual(await held(c, '1410', '2026-03-31'), {});

    const vanBill = await c.bill('B-2', 'Oakmoor Motors', '2026-01-20', '2026-06-20', [['1610', 12_000_00, H]]);
    await asset(c, 'van', { purchaseDate: '2026-01-20', purchasePriceCents: 12_000_00, usefulLifeYears: 5, sourceBillId: vanBill, sourceBillLine: 0 });
    await c.entry('2026-01-25', 'Oven', [['1610', 3_600_00, M], ['1010', -3_600_00, M]]);
    await asset(c, 'oven', { purchaseDate: '2026-01-25', purchasePriceCents: 3_600_00, usefulLifeYears: 3, dimensions: M });
    await depreciate(c, '2026-02', '2026-03');
    assert.deepEqual((await saved(c, 'van')).dimensions, H, 'the van took the branch of its bill line');
    assert.deepEqual(await held(c, '1690', '2026-03-31'), { 'Harbour Street': -400_00, 'Mill Lane': -200_00 });

    await c.run('asset.transfer', { assetId: `${c.id}_van`, date: '2026-04-10', dimensions: M, betweenAccountId: c.account('1980') });
    await depreciate(c, '2026-04');
    await c.run('asset.dispose', { assetId: `${c.id}_van`, date: '2026-05-15', proceedsCents: 10_000_00, proceedsAccountId: c.account('1010'), gainLossAccountId: c.account('6830') });
    await depreciate(c, '2026-05');

    const { profit, columns, sheets, tb } = await c.booksAgree('2026-01-01', '2026-05-31', 'location', BRANCHES, { ownBalance: true });
    assert.equal(profit.netIncome, -3_600_01);
    assert.deepEqual(Object.fromEntries(columns.columns.filter((x: Row) => x.netIncome).map((x: Row) => [x.value ?? x.name, x.netIncome])), { 'Harbour Street': -1_100_01, 'Mill Lane': -2_500_00 });
    assert.deepEqual([sheets['Harbour Street'].totalAssets, sheets['Mill Lane'].totalAssets, sheets.notLabelled.totalAssets], [31_600_00, 8_000_00, 0]);
    assert.deepEqual([sheets['Harbour Street'].totalLiabilities, sheets['Mill Lane'].totalLiabilities], [12_700_01, 500_00]);
    assert.deepEqual(await held(c, '1980', '2026-05-31'), { 'Harbour Street': 11_600_00, 'Mill Lane': -11_600_00 });
    assert.equal(tb['1980'], undefined, 'nothing is left between the branches for the company');
    assert.deepEqual(await held(c, '1610', '2026-05-31'), { 'Mill Lane': 3_600_00 });
    assert.deepEqual(await held(c, '1690', '2026-05-31'), { 'Mill Lane': -400_00 });

    // the sale undone, then the move: the van is at Harbour Street as if neither had been
    await c.run('asset.undispose', { assetId: `${c.id}_van` });
    const early = await c.refused('asset.undotransfer', { assetId: `${c.id}_van` });
    assert.equal(early.status, 409, `April was depreciated at Mill Lane: ${JSON.stringify(early.body)}`);
    assert.deepEqual((await saved(c, 'van')).dimensions, M);
  });

  test('where every line must name its branch, in yen: income over months, depreciation, part of an asset sold', OPTIONS, async () => {
    const c = await open('Larkfield Kyoto', 'JPY');
    const workspace = (await app.db.collection('workspaces').doc(c.id).get()).data() as Row;
    await c.run('workspace.dimensionaxes', { dimensions: workspace.dimensions.map((d: Row) => (d.id === 'location' ? { ...d, enforceOnPost: true } : d)) });
    await c.entry('2026-01-02', 'Owner puts money in', [['1010', 900_000, H], ['1010', 900_000, M], ['3000', -900_000, H], ['3000', -900_000, M]]);
    // 100,001 over four months: 25,000 three times, then 25,001. A month: 60,001 and 40,000 parts of 100,001
    const invoice = await c.invoice('INV-1', 'Alder & Finch', '2026-02-03', '2026-03-03', [['4000', 60_001, H], ['4000', 40_000, M]]);
    await c.run('invoice.spread', { invoiceId: invoice, revenueAccountId: c.account('4000'), deferredAccountId: c.account('2410'), amountCents: 100_001, months: 4, startMonth: '2026-02' });
    assert.deepEqual(await held(c, '4000', '2026-02-28'), { 'Harbour Street': -15_000, 'Mill Lane': -10_000 });
    assert.deepEqual(await held(c, '2410', '2026-02-28'), { 'Harbour Street': -45_001, 'Mill Lane': -30_000 });
    assert.deepEqual(await held(c, '4000', '2026-05-31'), { 'Harbour Street': -60_001, 'Mill Lane': -40_000 });

    await c.entry('2026-01-25', 'Oven', [['1610', 360_000, H], ['1010', -360_000, H]]);
    await asset(c, 'oven', { purchaseDate: '2026-01-25', purchasePriceCents: 360_000, usefulLifeYears: 3, dimensions: H });
    await depreciate(c, '2026-02'); // 10,000
    // a quarter sold in March: 90,000 of cost and 5,000 of the 20,000 lost by then, for 80,000: a loss of 5,000
    await c.run('asset.dispose', { assetId: `${c.id}_oven`, date: '2026-03-20', portionPercent: 25, proceedsCents: 80_000, proceedsAccountId: c.account('1010'), gainLossAccountId: c.account('6830') });
    assert.deepEqual(await held(c, '6830', '2026-03-31'), { 'Harbour Street': 5_000 });
    // between two branches that each have to balance, the value has to pass through an account
    const refused = await c.refused('asset.transfer', { assetId: `${c.id}_oven`, date: '2026-04-02', dimensions: M });
    assert.ok(refused.status >= 400 && refused.status < 500, JSON.stringify(refused.body));
    await c.run('asset.transfer', { assetId: `${c.id}_oven`, date: '2026-04-02', dimensions: M, betweenAccountId: c.account('1980') });
    assert.deepEqual(await held(c, '1980', '2026-04-30'), { 'Harbour Street': 255_000, 'Mill Lane': -255_000 }); // 270,000 less 15,000
    const share = await c.refused('asset.undispose', { assetId: `${c.id}_oven` });
    assert.equal(share.status, 409, `the quarter would come back to a branch the oven has left: ${JSON.stringify(share.body)}`);
    await c.run('asset.undotransfer', { assetId: `${c.id}_oven` });
    assert.deepEqual((await saved(c, 'oven')).dimensions, H);
    await c.run('asset.undispose', { assetId: `${c.id}_oven` });
    assert.deepEqual(await held(c, '1610', '2026-12-31'), { 'Harbour Street': 360_000 });
    assert.deepEqual(await held(c, '1690', '2026-12-31'), { 'Harbour Street': -10_000 });
    const { sheets } = await c.booksAgree('2026-01-01', '2026-05-31', 'location', BRANCHES, { ownBalance: true });
    assert.equal(sheets.notLabelled.totalAssets, 0);
  });

  test('an asset depreciated before it had a branch: what is taken back is taken from where it is', OPTIONS, async () => {
    const c = await open('Larkfield Pantry', 'USD');
    const bill = await c.bill('B-1', 'Oakmoor Motors', '2026-01-10', '2026-02-10', [['1610', 6_000_00, H], ['1610', 2_400_00, M]]);
    for (const [id, line, cost, lost] of [['mixer', 0, 6_000_00, 500_00], ['fridge', 1, 2_400_00, 200_00]] as const) {
      await asset(c, id, { purchaseDate: '2026-01-10', purchasePriceCents: cost, usefulLifeYears: 5, sourceBillId: bill, sourceBillLine: line });
      // as saved by the program until today: depreciation posted with no branch, 5 months of 100.00 and of 40.00
      await c.entry('2026-06-30', `Depreciation ${id}`, [['6820', lost], ['1690', -lost]]);
      await app.db.collection('assets').doc(`${c.id}_${id}`).update({ accumulatedDepreciationCents: lost, depreciatedThrough: '2026-06' });
    }
    // sold in June for 5,000.00: Harbour Street gave up 6,000.00 for it, and the 500.00 is given back where it was posted
    await c.run('asset.dispose', { assetId: `${c.id}_mixer`, date: '2026-06-30', proceedsCents: 5_000_00, proceedsAccountId: c.account('1010'), gainLossAccountId: c.account('6830') });
    assert.deepEqual(await held(c, '6830', '2026-06-30'), { 'Harbour Street': 1_000_00, none: -500_00 });
    assert.deepEqual(await held(c, '1610', '2026-06-30'), { 'Mill Lane': 2_400_00 });
    // the fridge is told its branch: the cost is there already, the depreciation follows
    await c.run('asset.transfer', { assetId: `${c.id}_fridge`, date: '2026-06-30', dimensions: M });
    assert.deepEqual(await held(c, '1610', '2026-06-30'), { 'Mill Lane': 2_400_00 });
    assert.deepEqual(await held(c, '1690', '2026-06-30'), { 'Mill Lane': -200_00 });
    await depreciate(c, '2026-07');
    assert.deepEqual(await held(c, '1690', '2026-07-31'), { 'Mill Lane': -240_00 });
  });
});
