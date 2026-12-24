/**
 * #1319 ANY-4, company 3: Cobalt Ridge Builders (fictional), a builder with ten jobs, books in Canadian dollars, October
 * 2026. Each job is billed once with a tenth kept back until it is finished; costs carry a job and a cost code.
 *
 * Worked out by hand, in dollars. Kept = a tenth of what is billed. Job 10 is not billed yet, job 5 loses money.
 *
 *   job     billed      kept  material subcontract  hire  permits     profit    received       cash
 *   01   10,000.00  1,000.00  3,000.00    2,500.00   400      100   4,000.00   10,000.00   6,500.00  (kept part paid too)
 *   02    8,000.00    800.00  2,200.00    3,000.00   300      100   2,400.00    7,200.00   4,600.00
 *   03   12,500.00  1,250.00  5,000.00    4,000.00   500      250   2,750.00   11,250.00   5,500.00
 *   04    6,000.00    600.00  1,500.00    1,800.00   200       50   2,450.00              -1,750.00
 *   05    4,000.00    400.00  2,500.00    1,900.00     0      100    -500.00              -2,600.00
 *   06   20,000.00  2,000.00  7,000.00    6,500.00   900      300   5,300.00   18,000.00   9,800.00
 *   07    9,000.00    900.00  3,100.00    2,700.00   350      150   2,700.00              -3,600.00
 *   08    3,333.30    333.33  1,000.10      900.20     0       33   1,400.00              -1,033.10
 *   09   15,000.00  1,500.00  6,000.00    4,500.00   650      200   3,650.00              -6,850.00
 *   10        0.00      0.00    800.00        0.00     0      450  -1,250.00              -1,250.00
 *        87,833.30  8,783.33 32,100.10   27,800.20 3,300    1,733  22,900.00   46,450.00   9,316.90
 *
 * The owner put in 40,000.00, for no job in particular: cash 49,316.90. Material, hire and permits are paid; the
 * subcontractors are not, so 27,800.20 is owed. Customers owe the billed part less the tenth: jobs 04 5,400.00,
 * 05 3,600.00, 07 8,100.00, 08 2,999.97, 09 13,500.00 = 33,599.97; and the tenths, less job 01's: 7,783.33.
 * Assets 49,316.90 + 33,599.97 + 7,783.33 = 90,700.20 = 27,800.20 owed + 40,000.00 + 22,900.00.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { budgetedResult } from '../lib/budgetByLabel';
import { startCompanies, type Companies, type Company, type DocumentLine, type Row } from './helpers/companyJourney';

const JOBS = ['Job 01', 'Job 02', 'Job 03', 'Job 04', 'Job 05', 'Job 06', 'Job 07', 'Job 08', 'Job 09', 'Job 10'];
const BILLED = [10_000_00, 8_000_00, 12_500_00, 6_000_00, 4_000_00, 20_000_00, 9_000_00, 3_333_30, 15_000_00];
const KEPT = [1_000_00, 800_00, 1_250_00, 600_00, 400_00, 2_000_00, 900_00, 333_33, 1_500_00];
const COSTS: Array<[bill: string, account: string, costCode: string, perJob: number[]]> = [
  ['B-1', '5000', 'Material', [3_000_00, 2_200_00, 5_000_00, 1_500_00, 2_500_00, 7_000_00, 3_100_00, 1_000_10, 6_000_00, 800_00]],
  ['B-2', '5100', 'Subcontract', [2_500_00, 3_000_00, 4_000_00, 1_800_00, 1_900_00, 6_500_00, 2_700_00, 900_20, 4_500_00, 0]],
  ['B-3', '5200', 'Hire', [400_00, 300_00, 500_00, 200_00, 0, 900_00, 350_00, 0, 650_00, 0]],
  ['B-3', '5300', 'Permits', [100_00, 100_00, 250_00, 50_00, 100_00, 300_00, 150_00, 33_00, 200_00, 450_00]],
];
/** per job: profit, cash, customers owe, kept back, owed to subcontractors */
const EXPECTED = [
  [4_000_00, 6_500_00, 0, 0, 2_500_00], [2_400_00, 4_600_00, 0, 800_00, 3_000_00], [2_750_00, 5_500_00, 0, 1_250_00, 4_000_00],
  [2_450_00, -1_750_00, 5_400_00, 600_00, 1_800_00], [-500_00, -2_600_00, 3_600_00, 400_00, 1_900_00], [5_300_00, 9_800_00, 0, 2_000_00, 6_500_00],
  [2_700_00, -3_600_00, 8_100_00, 900_00, 2_700_00], [1_400_00, -1_033_10, 2_999_97, 333_33, 900_20], [3_650_00, -6_850_00, 13_500_00, 1_500_00, 4_500_00],
  [-1_250_00, -1_250_00, 0, 0, 0],
];

describe('a builder with ten jobs', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  const invoices: string[] = [];
  before(async () => { app = await startCompanies('any4-builder'); });
  after(async () => { await app?.stop(); });

  test('setup and import: Canadian dollars, ten jobs, cost codes, people from a spreadsheet', { timeout: 60_000 }, async () => {
    c = await app.company({ name: 'Cobalt Ridge Builders', kinds: ['construction'], currency: 'CAD', timezone: 'America/Toronto', labels: { project: { values: JOBS }, cost_code: { values: ['Material', 'Subcontract', 'Hire', 'Permits'] } } });
    await c.importRows('customers', [{ name: 'Fernhollow Estates' }]);
    await c.importRows('vendors', [{ name: 'Tallpine Timber' }, { name: 'Quillstone Trades' }, { name: 'Marshgate Hire' }]);
    assert.equal((await c.rows('dimensionNodes')).length, 14);
  });

  test('October: jobs billed with a tenth kept back, costs by job and cost code, the bank matched', { timeout: 120_000 }, async () => {
    await c.entry('2026-10-01', 'Owner puts money in', [['1010', 40_000_00], ['3000', -40_000_00]]);
    for (const [i, amount] of BILLED.entries()) {
      invoices.push(await c.invoice(`INV-${JOBS[i].slice(-2)}`, 'Fernhollow Estates', '2026-10-05', '2026-11-04', [['4000', amount, { project: JOBS[i] }]], { retainageCents: KEPT[i] }));
    }
    const costLines = (bill: string): DocumentLine[] => COSTS.filter(([b]) => b === bill)
      .flatMap(([, account, cost_code, perJob]) => perJob.flatMap((amount, i): DocumentLine[] => (amount ? [[account, amount, { project: JOBS[i], cost_code }]] : [])));
    const material = await c.bill('B-1', 'Tallpine Timber', '2026-10-06', '2026-10-20', costLines('B-1'));
    await c.bill('B-2', 'Quillstone Trades', '2026-10-20', '2026-11-19', costLines('B-2'));
    const hire = await c.bill('B-3', 'Marshgate Hire', '2026-10-21', '2026-10-28', costLines('B-3'));

    await c.importStatement(['Date,Description,Amount', '2026-10-16,FERNHOLLOW STAGE ONE,27450.00', '2026-10-19,TALLPINE TIMBER,-32100.10', '2026-10-23,FERNHOLLOW STAGE TWO,18000.00', '2026-10-27,MARSHGATE HIRE,-5033.00', '2026-10-30,FERNHOLLOW FINAL JOB 01,1000.00'].join('\n'));
    await c.payFromLine('STAGE ONE', [[invoices[0], 9_000_00], [invoices[1], 7_200_00], [invoices[2], 11_250_00]]);
    await c.payFromLine('TALLPINE', [[material, 32_100_10]]);
    await c.payFromLine('STAGE TWO', [[invoices[5], 18_000_00]]);
    await c.payFromLine('MARSHGATE', [[hire, 5_033_00]]);
    await c.payFromLine('FINAL JOB 01', [[invoices[0], 1_000_00]]);
  });

  const figuresHold = async () => {
    // ownBalance: each job's own balance sheet must balance
    const { tb, balances, profit, columns, sheets } = await c.booksAgree('2026-10-01', '2026-10-31', 'project', JOBS, { ownBalance: true });
    assert.deepEqual(tb, { 1010: 49_316_90, 1210: 33_599_97, 1225: 7_783_33, 2000: -27_800_20, 3000: -40_000_00, 4000: -87_833_30, 5000: 32_100_10, 5100: 27_800_20, 5200: 3_300_00, 5300: 1_733_00 });
    assert.deepEqual([profit.income.total, profit.cogs.total, profit.expense.total, profit.netIncome], [87_833_30, 32_100_10, 32_833_20, 22_900_00]);
    assert.deepEqual([balances.totalAssets, balances.totalLiabilities, balances.totalEquity], [90_700_20, 27_800_20, 40_000_00]);
    assert.deepEqual(columns.columns.map((x: Row) => [x.value, x.netIncome]), JOBS.map((job, i) => [job, EXPECTED[i][0]]));
    const [cash, owed, kept, vendors] = ['1010', '1210', '1225', '2000'].map(code => c.account(code));
    const of = (side: Row, id: string) => side[id] || 0;
    assert.deepEqual(JOBS.map(j => [of(sheets[j].assets, cash), of(sheets[j].assets, owed), of(sheets[j].assets, kept), of(sheets[j].liabilities, vendors)]), EXPECTED.map(([, ...rest]) => rest));
    assert.equal(sheets.notLabelled.totalAssets, 40_000_00, 'the owner\'s money is for no job');

    const codes = await c.report('by-label', { dimensionId: 'cost_code', startDate: '2026-10-01', endDate: '2026-10-31' });
    assert.deepEqual(codes.columns.map((x: Row) => [x.value, x.cogs + x.expense]).sort(), [['Hire', 3_300_00], ['Material', 32_100_10], ['Permits', 1_733_00], ['Subcontract', 27_800_20], ['Unassigned', 0]]);
    assert.equal((await c.report('aging', { type: 'ap' })).total, 27_800_20);
  };

  test('the reports show the figures worked out by hand, for the company, each job and each cost code', { timeout: 60_000 }, async () => {
    await figuresHold();
    // what customers owe on paper is the two receivable accounts together
    assert.equal((await c.report('aging', { type: 'ar' })).total, 33_599_97 + 7_783_33);
    assert.deepEqual((await c.rows('invoices')).filter(i => i.status === 'paid').map(i => i.number), ['INV-01'], 'job 01 is paid in full, the kept part too');
    assert.deepEqual(await c.healthProblems('2026-11-01'), []);
  });

  test('a budget for the company and one for a job are compared with what was spent', { timeout: 60_000 }, async () => {
    const save = (code: string, amountCents: number, value?: string) => c.run('budget.save', { targetId: c.account(code), amountCents, period: 'monthly', startDate: '2026-10-01', ...(value ? { label: { dimensionId: 'project', value } } : {}) });
    await save('5100', 27_000_00);
    // job 05 was planned to earn 4,000 - 2,000 - 1,500 - 100 = 400, and lost 500
    for (const [code, amount] of [['4000', 4_000_00], ['5000', 2_000_00], ['5100', 1_500_00], ['5300', 100_00]] as const) await save(code, amount, 'Job 05');
    const rows = await c.report('budget-vs-actual', { month: '2026-10' }) as unknown as Row[];
    assert.deepEqual(rows.map(r => [r.accountCode, r.budget, r.actual, r.variance]), [['5100', 27_000_00, 27_800_20, -800_20]], 'the company\'s budget; a job\'s own is not set against the whole company');
    const [budgets, accounts, nodes] = [await c.rows('budgets'), await c.rows('chartAccounts'), await c.rows('dimensionNodes')];
    const planned = (value: string) => budgetedResult({ budgets, accounts, nodes, dimensionId: 'project', start: '2026-10-01', end: '2026-10-31', value } as never);
    assert.deepEqual([planned('Job 05'), planned('Job 06')], [400_00, 0]);
  });

  test('the bank is reconciled and October is closed: it takes nothing more, and the figures stay', { timeout: 60_000 }, async () => {
    await c.reconcile('1010', '2026-10-31', 49_316_90);
    await c.closeMonth('2026-10');
    await c.refusedAsClosed('2026-10-31', [['1010', 1_00], ['4000', -1_00]]);
    await c.entry('2026-11-02', 'Skip hire refund', [['1010', 75_00, { project: 'Job 02' }], ['5200', -75_00, { project: 'Job 02' }]]);
    await figuresHold();
  });
});
