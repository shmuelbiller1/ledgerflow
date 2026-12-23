/**
 * #1319 ANY-4, company 2: Marrow & Thyme Kitchens (fictional), three branches, books in US dollars, November 2026.
 *
 * Worked out by hand, in dollars (H = Harbour Street, M = Mill Lane, S = Station Road):
 *
 *                                 H           M           S         together
 *   owner put in              10,000.00   12,000.00    8,000.00     30,000.00
 *   till, food                 9,000.00    7,500.00    6,000.00     22,500.00
 *   till, drinks               2,100.00    1,900.00    1,250.00      5,250.00
 *   invoice 1 (paid)           4,200.00f   1,300.00d                 5,500.00
 *   invoice 2, + 8% tax                                2,000.00f     2,000.00   tax 160.00, 1,000.00 paid
 *   food bill (paid)           3,000.00    2,400.00    1,800.00      7,200.00
 *   rent bill (open)           3,000.01    3,000.00    3,000.00      9,000.01
 *   wages                      4,000.00    3,500.00    3,000.00     10,500.00
 *   bank fee                      12.00       12.00       12.00         36.00
 *
 *   income                    15,300.00   10,700.00    9,250.00     35,250.00
 *   profit                     5,287.99    1,788.00    1,438.00      8,513.99
 *   cash                      18,288.00   16,788.00   11,438.00     46,514.00
 *   customers owe                                      1,160.00      1,160.00
 *   owed to vendors            3,000.01    3,000.00    3,000.00      9,000.01
 *   total assets              18,288.00   16,788.00   12,598.00     47,674.00
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const H = { location: 'Harbour Street' }, M = { location: 'Mill Lane' }, S = { location: 'Station Road' };
const BRANCHES = [H, M, S].map(l => l.location);

describe('a restaurant chain with three branches', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => { app = await startCompanies('any4-restaurant'); });
  after(async () => { await app?.stop(); });

  test('setup: the ready-made books can take an invoice, a bill and a tax', { timeout: 60_000 }, async () => {
    c = await app.company({ name: 'Marrow & Thyme Kitchens', kinds: ['hospitality'], currency: 'USD', timezone: 'America/New_York', labels: { location: { values: BRANCHES, ownBalance: true } } });
    const chart = await c.rows('chartAccounts');
    for (const [what, has] of Object.entries({
      'accounts receivable': (a: Row) => a.type === 'asset' && a.category === 'Receivables',
      'accounts payable': (a: Row) => a.type === 'liability' && a.category === 'Payables',
      'a tax account': (a: Row) => a.type === 'liability' && a.category === 'Tax',
    })) assert.ok(chart.some(has), `the ready-made accounts have ${what}`);
  });

  test('import: customers, vendors and one account of their own from a spreadsheet', { timeout: 60_000 }, async () => {
    await c.importRows('customers', [{ name: 'Blue Heron Events' }, { name: 'Larkspur Hall' }]);
    await c.importRows('vendors', [{ name: 'Tidewater Provisions' }, { name: 'Copperfield Lettings' }]);
    await c.importRows('accounts', [{ code: '5400', name: 'Rent', type: 'expense' }, { code: '5500', name: 'Bank charges', type: 'expense' }]);
    await c.readChart();
    assert.equal((await c.rows('customers')).length, 2);
    assert.equal((await c.rows('vendors')).length, 2);
  });

  test('November: takings, invoices, bills, the bank, wages', { timeout: 60_000 }, async () => {
    await c.entry('2026-11-01', 'Owner puts money in', [
      ['1010', 10_000_00, H], ['1010', 12_000_00, M], ['1010', 8_000_00, S], ['3000', -10_000_00, H], ['3000', -12_000_00, M], ['3000', -8_000_00, S]]);
    await c.entry('2026-11-28', 'Till takings', [
      ['1010', 11_100_00, H], ['4000', -9_000_00, H], ['4100', -2_100_00, H],
      ['1010', 9_400_00, M], ['4000', -7_500_00, M], ['4100', -1_900_00, M],
      ['1010', 7_250_00, S], ['4000', -6_000_00, S], ['4100', -1_250_00, S]]);
    const one = await c.invoice('INV-1', 'Blue Heron Events', '2026-11-05', '2026-12-05', [['4000', 4_200_00, H], ['4100', 1_300_00, M]]);
    const two = await c.invoice('INV-2', 'Larkspur Hall', '2026-11-10', '2026-12-10', [['4000', 2_000_00, S]], { taxAmountCents: 160_00, taxRate: 8 });
    const food = await c.bill('B-1', 'Tidewater Provisions', '2026-11-06', '2026-11-20', [['5000', 3_000_00, H], ['5000', 2_400_00, M], ['5000', 1_800_00, S]]);
    await c.bill('B-2', 'Copperfield Lettings', '2026-11-01', '2026-12-01', [['5400', 3_000_01, H], ['5400', 3_000_00, M], ['5400', 3_000_00, S]]);
    await c.entry('2026-11-30', 'Wages', [['5200', 4_000_00, H], ['5200', 3_500_00, M], ['5200', 3_000_00, S], ['1010', -4_000_00, H], ['1010', -3_500_00, M], ['1010', -3_000_00, S]]);

    const read = await c.importStatement(['Date,Description,Amount', '2026-11-18,ACH BLUE HERON EVENTS,5500.00', '2026-11-19,CARD TIDEWATER PROVISIONS,-7200.00', '2026-11-25,ACH LARKSPUR HALL,1000.00'].join('\n'));
    assert.deepEqual(read.map(l => l.amountCents), [5_500_00, -7_200_00, 1_000_00]);
    // the two that fit one open document exactly are offered; the part payment is for a person to decide
    const offered = (await c.matches()).matches as Row[];
    assert.deepEqual(offered.filter(m => m.verdict === 'clear').flatMap(m => m.documents.map((d: Row) => d.id)).sort(), [one, food].sort(), JSON.stringify(offered));
    await c.payFromLine('BLUE HERON', [[one, 5_500_00]]);
    await c.payFromLine('TIDEWATER', [[food, 7_200_00]]);
    await c.payFromLine('LARKSPUR', [[two, 1_000_00]]);
    await c.entry('2026-11-30', 'Bank fee, shared', [['5500', 12_00, H], ['5500', 12_00, M], ['5500', 12_00, S], ['1010', -12_00, H], ['1010', -12_00, M], ['1010', -12_00, S]]);
    assert.ok((await c.rows('bankLines')).every(l => l.status === 'matched'));
  });

  const figuresHold = async () => {
    const { tb, balances, profit, columns, sheets, flow } = await c.booksAgree('2026-11-01', '2026-11-30', 'location', BRANCHES, { ownBalance: true });
    const ar = c.codeOf('Receivables'), ap = c.codeOf('Payables'), tax = c.codeOf('Tax');
    assert.deepEqual(tb, { 1010: 46_514_00, [ar]: 1_160_00, [ap]: -9_000_01, [tax]: -160_00, 3000: -30_000_00, 4000: -28_700_00, 4100: -6_550_00, 5000: 7_200_00, 5200: 10_500_00, 5400: 9_000_01, 5500: 36_00 });
    assert.deepEqual([profit.income.total, profit.cogs.total, profit.expense.total, profit.netIncome], [35_250_00, 7_200_00, 19_536_01, 8_513_99]);
    assert.deepEqual([balances.totalAssets, balances.totalLiabilities, balances.totalEquity], [47_674_00, 9_160_01, 30_000_00]);
    assert.deepEqual(columns.columns.map((x: Row) => [x.value, x.income, x.cogs, x.expense, x.netIncome]), [
      ['Harbour Street', 15_300_00, 3_000_00, 7_012_01, 5_287_99],
      ['Mill Lane', 10_700_00, 2_400_00, 6_512_00, 1_788_00],
      ['Station Road', 9_250_00, 1_800_00, 6_012_00, 1_438_00]]);
    assert.deepEqual(BRANCHES.map(b => [sheets[b].totalAssets, sheets[b].assets[c.account('1010')], sheets[b].totalLiabilities, sheets[b].totalEquity]), [
      [18_288_00, 18_288_00, 3_000_01, 10_000_00], [16_788_00, 16_788_00, 3_000_00, 12_000_00], [12_598_00, 11_438_00, 3_160_00, 8_000_00]]);
    assert.equal(sheets.notLabelled.totalAssets, 0, 'nothing is left without a branch');
    assert.deepEqual([flow.operating.total, flow.financing.total], [16_514_00, 30_000_00]);
    assert.deepEqual([(await c.report('aging', { type: 'ar' })).total, (await c.report('aging', { type: 'ap' })).total], [1_160_00, 9_000_01], 'who owes what is what the two accounts hold');
  };

  test('the reports show the figures worked out by hand, for the chain and for each branch', { timeout: 60_000 }, async () => {
    await figuresHold();
    assert.deepEqual(await c.healthProblems('2026-12-01'), []);
  });

  test('the bank is reconciled and November is closed: it takes nothing more, and the figures stay', { timeout: 60_000 }, async () => {
    await c.reconcile('1010', '2026-11-30', 46_514_00);
    await c.closeMonth('2026-11');
    await c.refusedAsClosed('2026-11-30', [['1010', 1_00, H], ['4000', -1_00, H]]);
    await c.entry('2026-12-01', 'Till takings, December', [['1010', 500_00, H], ['4000', -500_00, H]]);
    await figuresHold();
    // the next month starts from the closed one
    assert.equal((await c.trialBalance('2026-12-01'))['1010'], 47_014_00);
  });
});
