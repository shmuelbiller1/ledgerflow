/**
 * Four people press the same button in the same moment, each for themselves (#1659, "Several people at once"; paying, editing and
 * closing are in together-play). Real server, real PostgreSQL: it is done exactly once, the books move by one, and the other three
 * are told why in a sentence. The figures are worked out by hand: what is owed, sold, worn off and in stock.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { addDaysYMD, getLocalDateISO } from '../lib/calendarDate';
import { convertEstimateToInvoice } from '../lib/estimateConverter';
import type { Estimate } from '../types';
import { estimateConvertCommand } from '../server/commands/estimates';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const PEOPLE = 4;
const DAY = '2026-01-05', DUE = '2026-02-05', END = '2027-12-31';

describe('the same button in the same moment', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies, c: Company, alder = '', mill = '';
  before(async () => {
    app = await startCompanies('same-moment');
    c = await open('KWD');
    await c.importRows('customers', [{ name: 'Alder' }]);
    await c.importRows('vendors', [{ name: 'Mill' }]);
    alder = await c.idOf('customers', 'Alder'); mill = await c.idOf('vendors', 'Mill');
    await c.addAccount('1015', 'Undeposited Funds', 'asset', 'Undeposited Funds');
  });
  after(() => app?.stop());

  async function open(currency: string) {
    const books = await app.company({ name: `Heron ${currency}`, currency, timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
    const accounts = [['1510', 'Vans', 'asset'], ['1590', 'Vans worn off', 'asset'], ['2310', 'Payroll owed', 'liability'], ['2410', 'Income of later months', 'liability'],
      ['5050', 'Cost of goods', 'expense'], ['5990', 'Bad debt', 'expense'], ['6610', 'Wages', 'expense'], ['6620', 'Payroll taxes', 'expense'], ['6820', 'Wear', 'expense'], ['6830', 'Gain or loss', 'expense']];
    await books.importRows('accounts', accounts.map(([code, name, type]) => ({ code, name, type })));
    await books.readChart();
    return books;
  }

  /** Everybody presses at once: one is told it is done. How the trial balance moved must be `moves`. */
  async function once(name: string, input: (person: number) => Row, moves: Record<string, number>, books = c): Promise<Row> {
    const was = await books.trialBalance(END);
    const told = await Promise.all(Array.from({ length: PEOPLE }, (_, person) => books.refused(name, input(person))));
    const is = await books.trialBalance(END);
    const story = `${name}: ${told.map(t => `${t.status} ${JSON.stringify(t.body).slice(0, 200)}`).join('\n  ')}`;
    const moved = Object.fromEntries([...new Set([...Object.keys(was), ...Object.keys(is)])].map(code => [code, (is[code] || 0) - (was[code] || 0)] as const).filter(([, by]) => by !== 0));
    assert.deepEqual(moved, moves, story);
    const done = told.filter(t => t.status < 300);
    assert.equal(done.length, 1, story);
    for (const late of told.filter(t => t.status >= 300)) {
      assert.ok(late.status < 500, story);
      assert.match(String(late.body.message), /\w+ \w+/, story);
    }
    return done[0].body.data as Row;
  }

  test('an invoice is written off, and that is taken back', async () => {
    const invoiceId = await c.invoice('W-1', 'Alder', DAY, DUE, [['4000', 50_000]]);
    await once('invoice.writeoff', () => ({ invoiceId, badDebtAccountId: c.account('5990'), date: '2026-01-20' }), { 1200: -50_000, 5990: 50_000 });
    await once('invoice.writeoffreverse', () => ({ invoiceId, date: '2026-01-21' }), { 1200: 50_000, 5990: -50_000 });
  });

  test('an invoice is spread over months: a later month has its quarter once', async () => {
    const invoiceId = await c.invoice('S-1', 'Alder', DAY, DUE, [['4000', 50_000]]);
    const waiting = async () => (await c.trialBalance('2026-02-28'))['2410'];
    await once('invoice.spread', () => ({ invoiceId, revenueAccountId: c.account('4000'), deferredAccountId: c.account('2410'), amountCents: 50_000, months: 4, startMonth: '2026-02' }), {});
    assert.equal(await waiting(), -37_500);
    await once('invoice.spreadundo', () => ({ invoiceId }), {});
    assert.equal(await waiting(), undefined);
  });

  test('an asset wears off for a month, is sold, and the sale is taken back', async () => {
    await c.entry('2026-01-03', 'A van', [['1510', 1_200_000], ['1010', -1_200_000]]);
    const assetId = `${c.id}_van`;
    await c.run('record.save', { collection: 'assets', create: true, id: assetId, data: { name: 'Van', purchaseDate: '2026-01-03', purchasePriceCents: 1_200_000, salvageValueCents: 0, usefulLifeYears: 1,
      depreciationMethod: 'straight-line', accumulatedDepreciationCents: 0, status: 'active', assetAccountId: c.account('1510'), accumulatedAccountId: c.account('1590'), expenseAccountId: c.account('6820') } });
    // a month's wear is asked for as often as one likes: it is booked once, the others answer that nothing was left to book
    const wear = await Promise.all(Array.from({ length: PEOPLE }, () => c.run('period.depreciation', { month: '2026-02' })));
    assert.deepEqual(wear.map(w => w.totalCents).sort((a, b) => a - b), [0, 0, 0, 100_000]);
    assert.equal((await c.trialBalance(END))['1590'], -100_000);
    // sold for 300,000 with March's wear: 1,200,000 less 200,000 worn off is 1,000,000, a loss of 700,000
    const sale = { 1010: 300_000, 1510: -1_200_000, 1590: 100_000, 6820: 100_000, 6830: 700_000 };
    await once('asset.dispose', () => ({ assetId, date: '2026-03-31', proceedsCents: 300_000, proceedsAccountId: c.account('1010'), gainLossAccountId: c.account('6830') }), sale);
    await once('asset.undispose', () => ({ assetId }), Object.fromEntries(Object.entries(sale).map(([code, by]) => [code, -by])));
  });

  const quote = async (number: string, line: Row, more: Row = {}) => (await c.run('estimate.save', { number, customerId: alder, customerName: 'Alder', date: DAY, expiryDate: addDaysYMD(getLocalDateISO(), 30), currency: 'KWD', amountCents: line.amountCents, lines: [line], ...more })).id as string;

  test('a quote becomes one invoice, and everybody is shown that one; an order is placed with the supplier once', async () => {
    const id = await quote('Q-1', { description: 'Five chairs', quantity: 5, unitPriceCents: 10_000, amountCents: 50_000 });
    const { id: _id, uid: _uid, workspaceId: _books, ...draft } = convertEstimateToInvoice((await c.rows('estimates')).find(r => r.id === id) as unknown as Estimate);
    const made = await Promise.all(Array.from({ length: PEOPLE }, (_, i) => c.run('estimate.convert', { id, invoice: { ...draft, id: `${c.id}_from${i}`, number: `F-${i}`, currency: 'KWD', metadata: { convertedFromEstimateId: id, convertedFromEstimateNumber: 'Q-1' } } })));
    assert.equal(new Set(made.map(m => m.invoiceId)).size, 1);
    assert.equal(made.filter(m => m.created).length, 1);
    assert.equal((await c.rows('invoices')).filter(i => i.metadata?.convertedFromEstimateId === id).length, 1);

    // the same with the other person done exactly between reading the quote and reading the invoices
    const late = await quote('Q-1b', { description: 'Five chairs', quantity: 5, unitPriceCents: 10_000, amountCents: 50_000 });
    const { id: _lateId, uid: _lateUid, workspaceId: _lateBooks, ...lateDraft } = convertEstimateToInvoice((await c.rows('estimates')).find(r => r.id === late) as unknown as Estimate);
    const asked = (n: number) => ({ id: late, invoice: { ...lateDraft, id: `${c.id}_late${n}`, number: `L-${n}`, currency: 'KWD', metadata: { convertedFromEstimateId: late, convertedFromEstimateNumber: 'Q-1b' } } });
    let first: Row | undefined;
    const db = { collection: (name: string) => (name !== 'estimates' ? app.db.collection(name) : { doc: (key: string) => ({ get: async () => {
      const read = await app.db.collection(name).doc(key).get();
      first ??= await c.run('estimate.convert', asked(1));
      return read;
    } }) }) };
    const found = await estimateConvertCommand.prepare!({ db, workspaceId: c.id, actor: app.owner, workspace: (await app.db.collection('workspaces').doc(c.id).get()).data() } as never, asked(2) as never);
    assert.equal((found as { convertedInvoiceId?: string }).convertedInvoiceId, first!.invoiceId);

    const order = await quote('Q-2', { description: 'Lamp', quantity: 2, unitPriceCents: 10_000, amountCents: 20_000, dropShip: true });
    await c.run('estimate.status', { id: order, status: 'accepted' });
    await once('estimate.dropship', () => ({ id: order, vendorId: mill }), {});
    assert.equal((await c.rows('purchaseOrders')).length, 1);
  });

  test('goods leave and come back once, and new costs one after the other end with stock and account the same', async () => {
    const { id: itemId } = await c.run('inventoryitem.save', { name: 'Pump', unitPriceCents: 9_000, unitCostCents: 4_000, reorderPoint: 0 });
    await c.bill('B-1', 'Mill', DAY, DUE, [['1300', 40_000, undefined, { itemId, quantity: 10 }] as never]);
    const orderId = await quote('Q-3', { itemId, description: 'Pump', quantity: 6, unitPriceCents: 9_000, amountCents: 54_000 });
    await c.run('estimate.status', { id: orderId, status: 'accepted' });
    await c.run('inventory.stockpolicy', { goodsLeaveWith: 'delivery' });
    const accounts = { inventoryAccountId: c.account('1300'), cogsAccountId: c.account('5050') };
    // four of six leave: a second four would be more than was ordered
    await once('inventory.deliver', i => ({ orderId, deliveryId: `dlv_abcdefgh${i}`, date: '2026-01-20', lines: [{ position: 0, quantity: 4 }], ...accounts }), { 1300: -16_000, 5050: 16_000 });
    await once('inventory.return', i => ({ orderId, returnId: `ret_abcdefgh${i}`, date: '2026-01-21', lines: [{ position: 0, quantity: 3 }], ...accounts }), { 1300: 12_000, 5050: -12_000 });
    // 10 less 4 and 3 back are 9
    await Promise.all(Array.from({ length: PEOPLE }, (_, i) => c.run('inventory.revalue', { itemId, newUnitCostCents: 5_000 + i, inventoryAccountId: c.account('1300'), offsetAccountId: c.account('5050'), reason: 'New price', requestId: `abcdefgh${i}`, date: '2026-01-22' })));
    const item = (await c.rows('inventory')).find(r => r.id === itemId)!;
    assert.equal(item.quantityAtHand, 9);
    assert.equal((await c.trialBalance(END))['1300'], 9 * item.unitCostCents);
  });

  test('hours go on one invoice', async () => {
    const { id } = await c.run('time.log', { entry: { date: '2026-01-04', minutes: 60, description: 'Work', billable: true, customerId: alder } });
    for (const to of ['submitted', 'approved']) await c.run('time.move', { entryIds: [id], to });
    const invoices: string[] = [];
    for (let i = 0; i < PEOPLE; i++) invoices.push(await c.invoice(`T-${i}`, 'Alder', DAY, DUE, [['4000', 9_000]]));
    const { invoiceId } = await once('time.invoice', i => ({ entryIds: [id], invoiceId: invoices[i] }), {});
    assert.equal((await c.rows('documents')).find(d => d.id === id)!.invoiceId, invoiceId);
  });

  test('money taken in goes to the bank once', async () => {
    const documentId = await c.invoice('D-1', 'Alder', DAY, DUE, [['4000', 30_000]]);
    await c.run('payment.receive', { paymentDate: '2026-01-20', amountCents: 30_000, cashAccountId: c.account('1015'), allocations: [{ documentId, documentType: 'invoice', amountCents: 30_000 }] });
    const [payment] = await c.rows('payments');
    await once('payment.deposit', () => ({ bankAccountId: c.account('1010'), date: '2026-01-31', paymentIds: [payment.id] }), { 1010: 30_000, 1015: -30_000 });
  });

  test('a pay run is posted once and taken back once', async () => {
    const usd = await open('USD');
    for (const [name, salaryCents] of [['Ana', 12_000_00], ['Bo', 24_000_00]] as const) await usd.run('employee.create', { id: `${usd.id}_${name}`, name, salaryCents, payFrequency: 'Monthly', filingStatus: 'Single', workerType: 'contractor', state: 'TX' });
    await usd.run('payroll.posting', { enabled: true });
    // a twelfth of 12,000 and of 24,000
    const { payRunId } = await once('payroll.run', () => ({ date: '2026-01-30', bankAccountId: usd.account('1010'), wagesAccountId: usd.account('6610'), taxExpenseAccountId: usd.account('6620'), liabilitiesAccountId: usd.account('2310') }), { 1010: -3_000_00, 6610: 3_000_00 }, usd);
    await once('payroll.undo', () => ({ payRunId }), { 1010: 3_000_00, 6610: -3_000_00 }, usd);
  });

  test('open foreign amounts are valued once, a tax period is filed once, a year is closed once', async () => {
    await c.invoice('X-1', 'Alder', DAY, DUE, [['4000', 100_000]], { currency: 'EUR', exchangeRate: 0.33 });
    await once('period.fxrevaluation', () => ({ date: '2026-01-31', rates: { EUR: 0.35 } }), {});
    await once('tax.file', () => ({ startDate: '2026-01-01', endDate: '2026-01-31' }), {});
    await once('period.yearclose', () => ({ closingDate: '2025-12-31', lockPeriod: true }), {});
  });
});
