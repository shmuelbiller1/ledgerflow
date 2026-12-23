/**
 * #1319 ANY-4, company 6: Lumen Tide Clinics (fictional), three clinics, books in Japanese yen (no decimals: every figure
 * below is whole yen), October 2026. One supplier sends its bill in euros, two rates apart.
 *
 * Worked out by hand (A = Aobadai, K = Kitahama, T = Tenjin):
 *
 *                                 A            K            T        together
 *   owner put in             3,000,000    2,000,000    1,000,000    6,000,000
 *   patients at the desk       800,000      620,000      455,000    1,875,000
 *   insurer, invoice 1       1,234,567      765,433                 2,000,000   paid in full
 *   company check-ups, 2                                 333,333      333,333   + 10% tax 33,333 = 366,666; 100,000 paid
 *   supplies, EUR 1,000.00     96,300       64,200                    160,500   at 160.5; EUR 600.00 A, 400.00 K
 *     paid at 162.00                                                  162,000   1,500 lost on the exchange
 *   rent (open)                250,001      250,000      250,000      750,001
 *   wages                      900,000      700,000      400,000    2,000,000
 *
 *   income                   2,034,567    1,385,433      788,333    4,208,333
 *   profit before exchange     788,266      371,233      138,333    1,297,832
 *   exchange loss, by share        900          600                     1,500
 *   profit                     787,366      370,633      138,333    1,296,332
 *   cash   A 3,000,000 + 800,000 + 1,234,567 - 97,200 - 900,000 = 4,037,367
 *          K 2,000,000 + 620,000 +   765,433 - 64,800 - 700,000 = 2,620,633
 *          T 1,000,000 + 455,000 +   100,000          - 400,000 = 1,155,000          7,813,000
 *   customers owe                                        266,666      266,666
 *   owed to vendors            250,001      250,000      250,000      750,001
 *   tax owed                                              33,333       33,333
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const A = { location: 'Aobadai' }, K = { location: 'Kitahama' }, T = { location: 'Tenjin' };
const CLINICS = [A, K, T].map(l => l.location);

describe('a clinic group with books in yen', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => { app = await startCompanies('any4-clinics'); });
  after(async () => { await app?.stop(); });

  test('setup and import: yen books, three clinics, people and accounts from a spreadsheet', { timeout: 60_000 }, async () => {
    c = await app.company({ name: 'Lumen Tide Clinics', kinds: ['healthcare'], currency: 'JPY', timezone: 'Asia/Tokyo', labels: { location: { values: CLINICS, ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Harborlight Mutual' }, { name: 'Pinebridge Works' }]);
    await c.importRows('vendors', [{ name: 'Medivale Supplies', currency: 'EUR' }, { name: 'Kestrel Buildings' }]);
    await c.readChart();
    assert.equal((await c.rows('vendors')).length, 2);
  });

  test('October: patients, invoices, a bill in euros, the bank, wages', { timeout: 60_000 }, async () => {
    await c.entry('2026-10-01', 'Owner puts money in', [
      ['1010', 3_000_000, A], ['1010', 2_000_000, K], ['1010', 1_000_000, T], ['3000', -3_000_000, A], ['3000', -2_000_000, K], ['3000', -1_000_000, T]]);
    await c.entry('2026-10-30', 'Patients at the desk', [
      ['1010', 800_000, A], ['1010', 620_000, K], ['1010', 455_000, T], ['4000', -800_000, A], ['4000', -620_000, K], ['4000', -455_000, T]]);
    const insurer = await c.invoice('INV-1', 'Harborlight Mutual', '2026-10-05', '2026-11-04', [['4100', 1_234_567, A], ['4100', 765_433, K]]);
    const checkups = await c.invoice('INV-2', 'Pinebridge Works', '2026-10-12', '2026-11-11', [['4000', 333_333, T]], { taxAmountCents: 33_333, taxRate: 10 });
    const supplies = await c.bill('B-1', 'Medivale Supplies', '2026-10-06', '2026-10-20', [['5000', 600_00, A], ['5000', 400_00, K]], { currency: 'EUR', exchangeRate: 160.5 });
    await c.bill('B-2', 'Kestrel Buildings', '2026-10-01', '2026-10-31', [['5300', 250_001, A], ['5300', 250_000, K], ['5300', 250_000, T]]);
    await c.entry('2026-10-30', 'Wages', [['5100', 900_000, A], ['5100', 700_000, K], ['5100', 400_000, T], ['1010', -900_000, A], ['1010', -700_000, K], ['1010', -400_000, T]]);

    const read = await c.importStatement(['Date,Description,Amount', '2026-10-19,FURIKOMI HARBORLIGHT,2000000', '2026-10-20,WIRE MEDIVALE,-162000', '2026-10-26,FURIKOMI PINEBRIDGE,100000'].join('\n'));
    assert.deepEqual(read.map(l => l.amountCents), [2_000_000, -162_000, 100_000], 'yen has no hundredths');
    await c.payFromLine('HARBORLIGHT', [[insurer, 2_000_000]]);
    await c.payFromLine('PINEBRIDGE', [[checkups, 100_000]]);

    // a yen line cannot say what a euro bill was paid at: the program asks for the payment on the bill, then the match
    const wire = await c.bankLine('MEDIVALE');
    const guess = await c.refused('reconciliations.banklinepay', { id: wire.id, bankAccountId: c.account('1010'), allocations: [{ documentId: supplies, amountCents: 1_000_00 }] });
    assert.deepEqual([guess.status, /EUR, not JPY/.test(String(guess.body.message))], [409, true], JSON.stringify(guess.body));
    const paid = await c.run('payment.receive', { vendorId: await c.idOf('vendors', 'Medivale Supplies'), entityName: 'Medivale Supplies', amountCents: 1_000_00, paymentDate: '2026-10-20', cashAccountId: c.account('1010'), paymentMethod: 'bank_transfer', paymentExchangeRate: 162, paymentRateSource: 'typed', allocations: [{ documentId: supplies, documentType: 'bill', amountCents: 1_000_00 }] });
    await c.run('reconciliations.bankline', { id: wire.id, data: { status: 'matched', matchedTransactionId: paid.transactionId } });
    assert.ok((await c.rows('bankLines')).every(l => l.status === 'matched'));
    await c.readChart();
  });

  const figuresHold = async () => {
    const { tb, balances, profit, columns, sheets, flow } = await c.booksAgree('2026-10-01', '2026-10-31', 'location', CLINICS, { ownBalance: true });
    assert.deepEqual([balances.totalAssets, balances.totalLiabilities, balances.totalEquity, profit.netIncome], [8_079_666, 783_334, 6_000_000, 1_296_332]);
assert.deepEqual(tb, { 1010: 7_813_000, 1200: 266_666, 2000: -750_001, 2100: -33_333, 3000: -6_000_000, 4000: -2_208_333, 4100: -2_000_000, 5000: 160_500, 5100: 2_000_000, 5300: 750_001, 8999: 1_500 });
    assert.deepEqual(columns.columns.map((x: Row) => [x.value, x.income, x.netIncome]), [['Aobadai', 2_034_567, 787_366], ['Kitahama', 1_385_433, 370_633], ['Tenjin', 788_333, 138_333]]);
    assert.deepEqual(CLINICS.map(b => [sheets[b].assets[c.account('1010')], sheets[b].totalAssets, sheets[b].totalLiabilities]), [[4_037_367, 4_037_367, 250_001], [2_620_633, 2_620_633, 250_000], [1_155_000, 1_421_666, 283_333]]);
    assert.equal(sheets.notLabelled.totalAssets, 0, 'nothing is left without a clinic');
    assert.deepEqual([flow.operating.total, flow.financing.total], [1_813_000, 6_000_000]);
    assert.deepEqual([(await c.report('aging', { type: 'ar' })).total, (await c.report('aging', { type: 'ap' })).total], [266_666, 750_001]);
  };

  test('the reports show the figures worked out by hand, for the group and for each clinic', { timeout: 60_000 }, async () => {
    await figuresHold();
    assert.deepEqual(await c.healthProblems('2026-11-01'), []);
  });

  test('the bank is reconciled and October is closed: it takes nothing more, and the figures stay', { timeout: 60_000 }, async () => {
    await c.reconcile('1010', '2026-10-31', 7_813_000);
    await c.closeMonth('2026-10');
    await c.refusedAsClosed('2026-10-31', [['1010', 100, A], ['4000', -100, A]]);
    await c.entry('2026-11-02', 'Patients, November', [['1010', 45_000, A], ['4000', -45_000, A]]);
    await figuresHold();
    assert.equal((await c.trialBalance('2026-11-02'))['1010'], 7_858_000);
  });
});
