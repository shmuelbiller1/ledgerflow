/**
 * #1319 ANY-4, company 4: Paper Lantern Goods (fictional), an online shop with two warehouses, books in British pounds,
 * September 2026. Two items: Lantern (bought at 12.00, sold at 30.00) and Kite (bought at 8.50, sold at 21.00).
 *
 * Worked out by hand, in pounds (D = Dock Four, C = Canal Yard):
 *
 *                                        D           C       together
 *   owner put in                    3,000.00    2,000.00     5,000.00
 *   bought: 100 lanterns, 60 kites  1,200.00      510.00     1,710.00   paid from the bank
 *   moved: 20 lanterns D → C        (units only; the books keep the 240.00 where it was bought, see below)
 *   sold: 40 lanterns; 10 lanterns, 25 kites
 *     goods                         1,200.00      825.00     2,025.00
 *     delivery charged                 75.00                    75.00
 *     tax, 20%                        255.00      165.00       420.00   invoice 2,520.00, paid in full
 *     cost of the goods               480.00      332.50       812.50
 *   3 lanterns come back from D
 *     credit note                      90.00                    90.00   + tax 18.00 = 108.00, paid back
 *     cost back into stock             36.00                    36.00
 *   marketplace fees                  152.00      100.00       252.00
 *   parcels bill (open)               100.00       80.00       180.00
 *
 *   income                          1,185.00      825.00     2,010.00
 *   cost of goods                     444.00      332.50       776.50
 *   other costs                       252.00      180.00       432.00
 *   profit                            489.00      312.50       801.50
 *   cash                            3,070.00    2,380.00     5,450.00
 *   stock in the books                756.00      177.50       933.50   = 53 lanterns, 35 kites
 *   stock on the shelves        43 lanterns    10 lanterns, 35 kites   (516.00 and 417.50: 240.00 apart from the books)
 *   tax owed                          237.00      165.00       402.00
 *   owed to vendors                   100.00       80.00       180.00
 *   total assets                    3,826.00    2,557.50     6,383.50
 *
 * October, after the close: 60.00 of cash sales at D; 10 kites go back from C to their maker, who pays back 85.00; and
 * 36.00 of goodwill (30.00 + tax 6.00) is given back on the September invoice with no goods. That is shared over the
 * invoice's lines by amount, in whole pence: of the 30.00, D 17.14 + 1.07 = 18.21 and C 4.29 + 7.50 = 11.79; of the
 * tax, D 3.43 + 0.21 = 3.64 and C 0.86 + 1.50 = 2.36; so 21.85 leaves D and 14.15 leaves C.
 *
 *   cash                            3,108.15    2,450.85     5,559.00
 *   stock in the books                756.00       92.50       848.50
 *   tax owed                          233.36      162.64       396.00
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const D = { location: 'Dock Four' }, C = { location: 'Canal Yard' };
const WAREHOUSES = [D, C].map(l => l.location);

describe('an online shop with two warehouses', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let lantern = '', kite = '';
  before(async () => { app = await startCompanies('any4-shop'); });
  after(async () => { await app?.stop(); });

  const stock = async () => Object.fromEntries((await c.rows('inventory')).map(i => [i.name, i.quantityAtHand]));

  test('setup and import: pounds, two warehouses, items and people from a spreadsheet', { timeout: 60_000 }, async () => {
    c = await app.company({ name: 'Paper Lantern Goods', kinds: ['multi_brand_ecommerce'], currency: 'GBP', timezone: 'Europe/London', labels: { location: { values: WAREHOUSES, ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Marketplace buyers' }]);
    await c.importRows('vendors', [{ name: 'Foldwell Papers' }, { name: 'Swiftlet Parcels' }]);
    await c.importRows('items', [{ name: 'Lantern', sku: 'LAN', unitPriceCents: '30.00' }, { name: 'Kite', sku: 'KIT', unitPriceCents: '21.00' }]);
    lantern = await c.idOf('inventory', 'Lantern');
    kite = await c.idOf('inventory', 'Kite');
    assert.deepEqual((await c.rows('inventory')).map(i => [i.name, i.unitPriceCents]).sort(), [['Kite', 21_00], ['Lantern', 30_00]]);
  });

  test('September: buying stock, moving it, selling it, a return and its refund, the fees', { timeout: 60_000 }, async () => {
    await c.entry('2026-09-01', 'Owner puts money in', [['1010', 3_000_00, D], ['1010', 2_000_00, C], ['3000', -3_000_00, D], ['3000', -2_000_00, C]]);
    const goods = await c.bill('B-1', 'Foldwell Papers', '2026-09-02', '2026-09-16', [['1300', 1_200_00, D, { itemId: lantern, quantity: 100 }], ['1300', 510_00, C, { itemId: kite, quantity: 60 }]]);
    assert.deepEqual(await stock(), { Lantern: 100, Kite: 60 });
    await c.run('inventory.transfer', { itemId: lantern, from: 'Dock Four', to: 'Canal Yard', quantity: 20, date: '2026-09-04' });
    const tooMany = await c.refused('inventory.transfer', { itemId: lantern, from: 'Dock Four', to: 'Canal Yard', quantity: 81, date: '2026-09-04' });
    assert.equal(tooMany.status, 400, JSON.stringify(tooMany.body));

    const sale = await c.invoice('INV-1', 'Marketplace buyers', '2026-09-10', '2026-09-24', [
      ['4000', 1_200_00, D, { itemId: lantern, quantity: 40, rateCents: 30_00 }], ['4000', 300_00, C, { itemId: lantern, quantity: 10, rateCents: 30_00 }],
      ['4000', 525_00, C, { itemId: kite, quantity: 25, rateCents: 21_00 }], ['4100', 75_00, D]], { taxAmountCents: 420_00, taxRate: 20 });
    assert.deepEqual(await stock(), { Lantern: 50, Kite: 35 });

    await c.importStatement(['Date,Description,Amount', '2026-09-15,FOLDWELL PAPERS,-1710.00', '2026-09-22,MARKETPLACE PAYOUT,2520.00'].join('\n'));
    await c.payFromLine('FOLDWELL', [[goods, 1_710_00]]);
    await c.payFromLine('MARKETPLACE', [[sale, 2_520_00]]);
    await c.entry('2026-09-22', 'Marketplace fees', [['5100', 152_00, D], ['5100', 100_00, C], ['1010', -152_00, D], ['1010', -100_00, C]]);
    await c.bill('B-2', 'Swiftlet Parcels', '2026-09-28', '2026-10-12', [['5200', 100_00, D], ['5200', 80_00, C]]);

    const customerId = await c.idOf('customers', 'Marketplace buyers');
    const credit = (id: string, quantity: number, amountCents: number, taxAmountCents: number) => ({ action: 'create', collection: 'creditNotes', docId: `${c.id}_${id}`, data: {
      number: id, customerId, customerName: 'Marketplace buyers', invoiceId: sale, date: '2026-09-25', status: 'open', currency: 'GBP', amountCents, remainingCents: amountCents, taxVersion: 2, taxAmountCents, returnedGoods: [{ invoiceLineId: 'l1', itemId: lantern, quantity }] } });
    const more = await c.refused('document.post', credit('CN-0', 41, 1_476_00, 246_00));
    assert.ok(more.status >= 400 && /come back/.test(JSON.stringify(more.body)), `more than were sold cannot come back: ${JSON.stringify(more.body)}`);
    await c.run('document.post', credit('CN-1', 3, 108_00, 18_00));
    assert.deepEqual(await stock(), { Lantern: 53, Kite: 35 });
    await c.run('payment.creditrefund', { kind: 'customer', creditId: `${c.id}_CN-1`, amountCents: 108_00, cashAccountId: c.account('1010'), date: '2026-09-26' });
  });

  const figuresHold = async () => {
    const { tb, balances, profit, columns, sheets } = await c.booksAgree('2026-09-01', '2026-09-30', 'location', WAREHOUSES, { ownBalance: true });
    assert.deepEqual(tb, { 1010: 5_450_00, 1300: 933_50, 2000: -180_00, 2100: -402_00, 3000: -5_000_00, 4000: -1_935_00, 4100: -75_00, 5000: 776_50, 5100: 252_00, 5200: 180_00 });
    assert.deepEqual([profit.income.total, profit.cogs.total, profit.expense.total, profit.netIncome], [2_010_00, 776_50, 432_00, 801_50]);
    assert.deepEqual([balances.totalAssets, balances.totalLiabilities, balances.totalEquity], [6_383_50, 582_00, 5_000_00]);
    assert.deepEqual(columns.columns.map((x: Row) => [x.value, x.income, x.cogs, x.expense, x.netIncome]), [['Canal Yard', 825_00, 332_50, 180_00, 312_50], ['Dock Four', 1_185_00, 444_00, 252_00, 489_00]]);
    const stockAccount = c.account('1300'), cash = c.account('1010');
    assert.deepEqual(WAREHOUSES.map(w => [sheets[w].assets[cash], sheets[w].assets[stockAccount], sheets[w].totalAssets, sheets[w].totalLiabilities]), [[3_070_00, 756_00, 3_826_00, 337_00], [2_380_00, 177_50, 2_557_50, 245_00]]);
    assert.equal(sheets.notLabelled.totalAssets, 0, 'nothing is left without a warehouse');
    assert.deepEqual([(await c.report('aging', { type: 'ar' })).total, (await c.report('aging', { type: 'ap' })).total], [0, 180_00]);
  };

  test('the reports show the figures worked out by hand, for the shop and for each warehouse', { timeout: 60_000 }, async () => {
    await figuresHold();
    // what is on the shelves: the stock history agrees with the count, and its value with the account
    const moves = (await c.rows('stockMoves')).reduce((at: Record<string, number>, m) => ({ ...at, [`${m.locationId} ${m.itemName}`]: (at[`${m.locationId} ${m.itemName}`] || 0) + m.quantity }), {});
    assert.deepEqual(moves, { 'Dock Four Lantern': 43, 'Canal Yard Lantern': 10, 'Canal Yard Kite': 35 });
    const items = (await c.report('inventory-details', { startDate: '2026-09-01', endDate: '2026-09-30' })).items as Row[];
    assert.equal(items.reduce((sum, i) => sum + i.closing.valueCents, 0), 933_50);
    // where it is comes from the whole history, also when the report starts on the last day
    const lastDay = (await c.report('inventory-details', { startDate: '2026-09-30', endDate: '2026-09-30' })).items as Row[];
    assert.deepEqual(Object.fromEntries(lastDay.flatMap(i => i.atLocations.map((p: Row) => [`${p.location} ${i.itemName}`, p.quantity]))), moves);
    assert.deepEqual(await c.healthProblems('2026-10-01'), []);
  });

  test('the bank is reconciled and September is closed: it takes nothing more, and the figures stay', { timeout: 60_000 }, async () => {
    await c.reconcile('1010', '2026-09-30', 5_450_00);
    await c.closeMonth('2026-09');
    await c.refusedAsClosed('2026-09-30', [['1010', 1_00, D], ['4000', -1_00, D]]);
    await c.entry('2026-10-02', 'Market stall', [['1010', 60_00, D], ['4000', -60_00, D]]);
    await figuresHold();
  });

  test('October: goods go back to their maker, and money is given back with no goods', { timeout: 60_000 }, async () => {
    await c.run('document.post', { action: 'create', collection: 'vendorCredits', docId: `${c.id}_VC-1`, data: {
      number: 'VC-1', vendorId: await c.idOf('vendors', 'Foldwell Papers'), vendorName: 'Foldwell Papers', billId: `${c.id}_B-1`, date: '2026-10-05', status: 'open', currency: 'GBP',
      amountCents: 85_00, remainingCents: 85_00, returnedGoods: [{ billLine: 1, itemId: kite, quantity: 10, valueCents: 85_00 }] } });
    await c.run('payment.creditrefund', { kind: 'vendor', creditId: `${c.id}_VC-1`, amountCents: 85_00, cashAccountId: c.account('1010'), date: '2026-10-06' });
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_CN-2`, data: {
      number: 'CN-2', customerId: await c.idOf('customers', 'Marketplace buyers'), customerName: 'Marketplace buyers', invoiceId: `${c.id}_INV-1`, date: '2026-10-07', status: 'open', currency: 'GBP',
      amountCents: 36_00, remainingCents: 36_00, taxVersion: 2, taxAmountCents: 6_00 } });
    await c.run('payment.creditrefund', { kind: 'customer', creditId: `${c.id}_CN-2`, amountCents: 36_00, cashAccountId: c.account('1010'), date: '2026-10-08' });

    const { tb, columns, sheets } = await c.booksAgree('2026-10-01', '2026-10-31', 'location', WAREHOUSES, { ownBalance: true });
    assert.deepEqual([tb[1010], tb[1300], tb[2000], tb[2100]], [5_559_00, 848_50, -180_00, -396_00]);
    const [cash, stockAccount, tax] = ['1010', '1300', '2100'].map(code => c.account(code));
    assert.deepEqual(WAREHOUSES.map(w => [sheets[w].assets[cash], sheets[w].assets[stockAccount], sheets[w].liabilities[tax]]), [[3_108_15, 756_00, 233_36], [2_450_85, 92_50, 162_64]]);
    assert.deepEqual(columns.columns.map((x: Row) => [x.value, x.netIncome]), [['Canal Yard', -11_79], ['Dock Four', 41_79]]);
    const kites = (await c.rows('stockMoves')).filter(m => m.itemId === kite).sort((a, b) => a.date.localeCompare(b.date)).map(m => [m.kind, m.locationId, m.quantity]);
    assert.deepEqual(kites, [['purchase', 'Canal Yard', 60], ['sale', 'Canal Yard', -25], ['purchase-return', 'Canal Yard', -10]]);
    assert.deepEqual(await c.healthProblems('2026-11-01'), []);
  });

  test('November: a bill corrected to name the other warehouse takes its goods there, and a return takes them from there', { timeout: 60_000 }, async () => {
    const at = async () => {
      const moves = (await c.rows('stockMoves')).filter(m => m.itemId === lantern);
      return WAREHOUSES.map(w => moves.filter(m => m.locationId === w).reduce((sum, m) => sum + m.quantity, 0));
    };
    assert.deepEqual(await at(), [43, 10]);
    const docId = await c.bill('B-3', 'Foldwell Papers', '2026-11-02', '2026-11-30', [['1300', 60_00, D, { itemId: lantern, quantity: 5 }]]);
    assert.deepEqual(await at(), [48, 10]);
    const saved = (await c.rows('bills')).find(b => b.id === docId)!;
    const save = (change: Row) => c.run('document.post', { action: 'update', collection: 'bills', docId, data: { ...saved, ...change } });
    await save({ splits: saved.splits.map((split: Row) => ({ ...split, dimensions: C })) });
    assert.deepEqual(await at(), [43, 15]);
    assert.deepEqual([await stock(), (await c.rows('inventory')).find(i => i.id === lantern)!.unitCostCents], [{ Lantern: 58, Kite: 25 }, 12_00]);
    // one is sent back to the maker: from where they are now, not from where the bill first put them
    await c.run('document.post', { action: 'create', collection: 'vendorCredits', docId: `${c.id}_VC-2`, data: { number: 'VC-2', vendorId: await c.idOf('vendors', 'Foldwell Papers'), vendorName: 'Foldwell Papers', billId: docId, date: '2026-11-03', status: 'open', currency: 'GBP',
      amountCents: 12_00, remainingCents: 12_00, returnedGoods: [{ billLine: 0, itemId: lantern, quantity: 1, valueCents: 12_00 }] } });
    assert.deepEqual(await at(), [43, 14]);
  });
});
