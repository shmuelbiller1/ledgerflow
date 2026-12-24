/**
 * #1319 ANY-4, company 1: Harbourline Group (fictional), November 2026. A bakery, a print shop, a delivery firm and a
 * rowing club keep one set of books in euros and share one bank account; the group also owns a paper firm in Japan with
 * its own books in yen. The club has money given for one purpose, a new boathouse, which is a long project.
 *
 * Worked out by hand, in euros:
 *                             bakery      print shop   delivery     club          all
 *   put in by the owner      8,000.00     20,000.00    6,000.00    1,000.00   35,000.00
 *   sales                    2,400.00      3,500.00    1,800.00               7,700.00
 *   menus printed for bakery  -200.00        200.00                                0.00
 *   gift for the boathouse                                          5,000.00    5,000.00
 *   goods sold                -900.00     -1,100.00                            -2,000.00
 *   fuel, boathouse                                      -450.00  -1,200.00    -1,650.00
 *   rent 999.99, shared       -400.00       -300.00     -200.00      -99.99      -999.99
 *   profit                     900.00      2,300.00    1,150.00    3,700.01     8,050.01
 *   cash                     9,100.00     10,400.00    5,650.00    5,200.01    30,350.01
 *     (the owner's money; customers paid 2,400.00, 2,000.00 and 300.00; flour 900.00, fuel 450.00, 700.00 of the
 *      boathouse bill and the rent are paid; the print shop bought the firm abroad for 10,000.00 and lent it 1,300.00)
 *   customers owe                0          1,500.00    1,500.00                3,000.00
 *   owed to suppliers            0          1,100.00        0          500.00    1,600.00
 *   between the companies   owes 200.00   is owed 200.00
 * Assets 30,350.01 + 3,000.00 + 200.00 + 10,000.00 + 1,300.00 = 44,850.01 = 1,600.00 + 200.00 + 35,000.00 + 8,050.01.
 * Of the 5,000.00 for the boathouse 1,200.00 is used: 3,800.00 left (4,300.00 of cash less 500.00 still to pay).
 *
 * Japan, in yen: 1,600,000 put in, 200,000 borrowed; sales 500,000 (300,000 received), paper 200,000 paid, freight 100,000
 * owed. Profit 200,000; cash 1,900,000; assets 2,100,000; owed 100,000 + 200,000.
 * In euros, one yen being 0.0065 at the end, 0.0064 on average and 0.00625 when bought: sales 3,200.00, paper 1,280.00,
 * freight 640.00, profit 1,280.00; assets 13,650.00, owed 1,950.00; equity 10,000.00 + 1,280.00, and 420.00 from the rate.
 *
 * The group: profit 8,050.01 + 1,280.00 = 9,330.01. Assets 44,850.01 + 13,650.00 less the loan 1,300.00 and the
 * 10,000.00 paid for the firm = 47,200.01; owed 1,800.00 + 1,950.00 - 1,300.00 = 2,450.00; equity 44,750.01.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { LABEL_CHOICES } from '../lib/businessPresets';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const [BAKERY, PRINT, DELIVERY, CLUB] = ['Oven Street Bakery', 'Two Colour Print', 'Swiftbarrow Delivery', 'Harbour Rowing Club'];
const COMPANIES = [BAKERY, PRINT, DELIVERY, CLUB];
const of = (world: string, more: Record<string, string> = {}) => ({ world, ...more });
const BOATHOUSE = of(CLUB, { fund: 'Boathouse money', project: 'New boathouse' });

describe('a mixed group: four companies in one set of books and one abroad', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let abroad: Company;
  let group = '';
  before(async () => { app = await startCompanies('any4-group'); });
  after(async () => { await app?.stop(); });

  test('setup and import: four trades in one set of books, and a second set in yen', { timeout: 90_000 }, async () => {
    c = await app.company({
      name: 'Harbourline Group', kinds: ['hospitality', 'retail', 'logistics', 'nonprofit'], currency: 'EUR', timezone: 'Europe/Vienna',
      extraLabels: LABEL_CHOICES.filter(d => ['world', 'project'].includes(d.id)),
      labels: { world: { values: COMPANIES, ownBalance: true }, fund: { values: ['Boathouse money'] }, project: { values: ['New boathouse'] } },
    });
    await c.addAccount('1300', 'Due from our other companies', 'asset', 'Current Assets');
    await c.addAccount('2300', 'Due to our other companies', 'liability', 'Current Liabilities');
    await c.addAccount('1600', 'Shares in Kasumi Paper', 'asset', 'Investments');
    await c.importRows('customers', [{ name: 'Lindgrove Hotel' }, { name: 'Pinecrest School' }]);
    await c.importRows('vendors', [{ name: 'Millrace Flour' }, { name: 'Broadquay Property' }, { name: 'Tidemark Builders' }]);

    abroad = await app.company({ name: 'Kasumi Paper', kinds: ['retail'], currency: 'JPY', timezone: 'Asia/Tokyo', labels: {} });
    await abroad.importRows('customers', [{ name: 'Aoba Stationery' }]);
    await abroad.importRows('vendors', [{ name: 'Minato Freight' }]);
  });

  test('November in euros: one bank account for four companies, a shared rent, work done for each other', { timeout: 120_000 }, async () => {
    await c.entry('2026-11-01', 'Owner puts money in', [
      ['1010', 8_000_00, of(BAKERY)], ['3000', -8_000_00, of(BAKERY)], ['1010', 20_000_00, of(PRINT)], ['3000', -20_000_00, of(PRINT)],
      ['1010', 6_000_00, of(DELIVERY)], ['3000', -6_000_00, of(DELIVERY)], ['1010', 1_000_00, of(CLUB)], ['3000', -1_000_00, of(CLUB)],
    ]);
    await c.entry('2026-11-02', 'Gift for the new boathouse', [['1010', 5_000_00, BOATHOUSE], ['4030', -5_000_00, BOATHOUSE]]);
    await c.entry('2026-11-02', 'Kasumi Paper bought', [['1600', 10_000_00, of(PRINT)], ['1010', -10_000_00, of(PRINT)]]);
    await c.entry('2026-11-12', 'Menus printed for the bakery', [['5230', 200_00, of(BAKERY)], ['2300', -200_00, of(BAKERY)], ['1300', 200_00, of(PRINT)], ['4010', -200_00, of(PRINT)]]);

    // one invoice for two companies: bread, and bringing it
    const hotel = await c.invoice('X-1', 'Lindgrove Hotel', '2026-11-05', '2026-12-05', [['4000', 2_400_00, of(BAKERY)], ['4020', 300_00, of(DELIVERY)]]);
    const school = await c.invoice('X-2', 'Pinecrest School', '2026-11-06', '2026-12-06', [['4010', 3_500_00, of(PRINT)]]);
    await c.invoice('X-3', 'Pinecrest School', '2026-11-19', '2026-12-19', [['4020', 1_500_00, of(DELIVERY)]]);
    const supplies = await c.bill('B-1', 'Millrace Flour', '2026-11-04', '2026-11-18', [['5000', 900_00, of(BAKERY)], ['5020', 450_00, of(DELIVERY)]]);
    await c.bill('B-2', 'Millrace Flour', '2026-11-09', '2026-12-09', [['5010', 1_100_00, of(PRINT)]]);
    const rent = await c.bill('B-3', 'Broadquay Property', '2026-11-10', '2026-11-24', [['5230', 400_00, of(BAKERY)], ['5230', 300_00, of(PRINT)], ['5230', 200_00, of(DELIVERY)], ['5230', 99_99, of(CLUB)]]);
    const boathouse = await c.bill('B-4', 'Tidemark Builders', '2026-11-13', '2026-12-13', [['5030', 1_200_00, BOATHOUSE]]);

    await c.importStatement(['Date,Description,Amount', '2026-11-17,LINDGROVE HOTEL,2700.00', '2026-11-18,MILLRACE FLOUR,-1350.00', '2026-11-20,PINECREST SCHOOL,2000.00', '2026-11-24,BROADQUAY PROPERTY,-999.99', '2026-11-26,TIDEMARK BUILDERS,-700.00'].join('\n'));
    await c.payFromLine('LINDGROVE', [[hotel, 2_700_00]]);
    await c.payFromLine('MILLRACE', [[supplies, 1_350_00]]);
    await c.payFromLine('PINECREST', [[school, 2_000_00]]);
    await c.payFromLine('BROADQUAY', [[rent, 999_99]]);
    await c.payFromLine('TIDEMARK', [[boathouse, 700_00]]);
  });

  test('November in yen, and a loan between the two sets of books', { timeout: 90_000 }, async () => {
    await abroad.entry('2026-11-02', 'Shares paid in', [['1010', 1_600_000], ['3000', -1_600_000]]);
    const sale = await abroad.invoice('J-1', 'Aoba Stationery', '2026-11-09', '2026-12-09', [['4000', 500_000]]);
    await abroad.entry('2026-11-10', 'Paper bought and sold on', [['5000', 200_000], ['1010', -200_000]]);
    await abroad.bill('J-B1', 'Minato Freight', '2026-11-11', '2026-12-11', [['5100', 100_000]]);
    await abroad.importStatement(['Date,Description,Amount', '2026-11-25,AOBA STATIONERY,300000'].join('\n'));
    await abroad.payFromLine('AOBA', [[sale, 300_000]]);
    await c.run('journal.intercompany', {
      sourceWorkspaceId: c.id, targetWorkspaceId: abroad.id, amountCents: 1_300_00, targetAmountCents: 200_000, date: '2026-11-16', description: 'Loan to Kasumi Paper',
      sourceAccountId: c.account('1010'), targetAccountId: abroad.account('1010'), sourceDimensions: of(PRINT),
    });
    await c.readChart();
    await abroad.readChart();
    group = (await c.run('groups.create', {
      name: 'Harbourline and Kasumi', workspaceIds: [c.id, abroad.id], parentId: c.id, ownership: { [abroad.id]: 100 },
      investments: { [abroad.id]: c.account('1600') }, acquired: { [abroad.id]: '2026-11-02' },
    })).group.id;
  });

  const figuresHold = async () => {
    const { tb, balances, profit, columns, sheets } = await c.booksAgree('2026-11-01', '2026-11-30', 'world', COMPANIES, { ownBalance: true });
    const lent = Object.keys(tb).filter(code => !['1010', '1100', '1300', '1600', '2000', '2300', '3000', '4000', '4010', '4020', '4030', '5000', '5010', '5020', '5030', '5230'].includes(code));
    assert.deepEqual(lent.map(code => tb[code]), [1_300_00], `one account holds the loan: ${lent}`);
    assert.deepEqual({ ...tb, [lent[0]]: 0 }, {
      1010: 30_350_01, 1100: 3_000_00, 1300: 200_00, 1600: 10_000_00, 2000: -1_600_00, 2300: -200_00, 3000: -35_000_00,
      4000: -2_400_00, 4010: -3_700_00, 4020: -1_800_00, 4030: -5_000_00, 5000: 900_00, 5010: 1_100_00, 5020: 450_00, 5030: 1_200_00, 5230: 1_199_99, [lent[0]]: 0,
    });
    assert.equal(profit.netIncome, 8_050_01);
    assert.deepEqual([balances.totalAssets, balances.totalLiabilities, balances.totalEquity], [44_850_01, 1_800_00, 35_000_00]);
    assert.deepEqual(COMPANIES.map(name => columns.columns.find((x: Row) => x.value === name).netIncome), [900_00, 2_300_00, 1_150_00, 3_700_01]);
    const [cash, owed, vendors] = ['1010', '1100', '2000'].map(code => c.account(code));
    assert.deepEqual(COMPANIES.map(name => [sheets[name].assets[cash] || 0, sheets[name].assets[owed] || 0, sheets[name].liabilities[vendors] || 0]), [[9_100_00, 0, 0], [10_400_00, 1_500_00, 1_100_00], [5_650_00, 1_500_00, 0], [5_200_01, 0, 500_00]]);
    assert.equal(sheets.notLabelled.totalAssets, 0, 'everything belongs to one of the four');

    const purpose = (await c.report('balance-sheet-by-label', { dimensionId: 'fund', value: 'Boathouse money', endDate: '2026-11-30' })).sheet;
    assert.deepEqual([purpose.assets[cash], purpose.totalLiabilities, purpose.netIncome, purpose.isBalanced], [4_300_00, 500_00, 3_800_00, true]);
    const project = await c.report('by-label', { dimensionId: 'project', startDate: '2026-11-01', endDate: '2026-11-30' });
    assert.equal(project.columns.find((x: Row) => x.value === 'New boathouse').expense, 1_200_00);

    assert.equal(Object.values(await abroad.trialBalance('2026-11-30')).filter(n => n > 0).reduce((a, b) => a + b, 0), 2_400_000);
    const yen = await abroad.report('balance-sheet', { endDate: '2026-11-30' });
    assert.deepEqual([yen.totalAssets, yen.totalLiabilities, yen.netIncome, yen.isBalanced], [2_100_000, 300_000, 200_000, true]);

    const summary = await app.groupSummary({ groupId: group, startDate: '2026-11-01', endDate: '2026-11-30', reportCurrency: 'EUR', rates: JSON.stringify({ JPY: { closing: 0.0065, average: 0.0064, historical: 0.00625 } }) });
    const japan = summary.members.find((m: Row) => m.workspaceId === abroad.id).translated;
    assert.deepEqual([japan.income, japan.cogs, japan.expense, japan.netIncome, japan.totalAssets, japan.totalLiabilities, japan.cta], [3_200_00, 1_280_00, 640_00, 1_280_00, 13_650_00, 1_950_00, 420_00]);
    const t = summary.total;
    assert.deepEqual([t.income, t.cogs, t.expense, t.netIncome], [16_100_00, 3_280_00, 3_489_99, 9_330_01]);
    assert.deepEqual([t.totalAssets, t.totalLiabilities, t.totalEquity], [47_200_01, 2_450_00, 44_750_01]);
    assert.deepEqual([t.eliminated.assets, t.eliminated.liabilities, t.eliminated.difference, t.eliminated.investment, t.eliminated.goodwill], [1_300_00, 1_300_00, 0, 10_000_00, 0]);
    assert.deepEqual([summary.intercompany.matched, summary.intercompany.unmatched], [1, []]);
  };

  test('the reports show the figures worked out by hand: each company, the four together, Japan, and the whole group', { timeout: 60_000 }, async () => {
    await figuresHold();
    // the Fund label a non-profit brings asks for a value on every entry, also of the three companies that have none (ANY-16)
    assert.deepEqual((await c.healthProblems('2026-12-01')).map(h => h.counts), [{ high: 0, medium: 0, low: 14 }]);
    assert.deepEqual(await abroad.healthProblems('2026-12-01'), []);
  });

  test('November is reconciled and closed in both sets of books, and the figures are the same', { timeout: 60_000 }, async () => {
    await c.reconcile('1010', '2026-11-30', 30_350_01);
    await abroad.reconcile('1010', '2026-11-30', 1_900_000);
    for (const books of [c, abroad]) await books.closeMonth('2026-11');
    await c.refusedAsClosed('2026-11-30', [['5230', 1_00, of(BAKERY)], ['1010', -1_00, of(BAKERY)]]);
    await abroad.refusedAsClosed('2026-11-30', [['5100', 100], ['1010', -100]]);
    await figuresHold();
  });
});
