/**
 * Sales by customer and expenses by supplier for one label, such as a branch (documentLabelShares.ts).
 * Harrow Bakes has two branches. January, in the books' dollars:
 *   INV-1 Alder  Harbour 100.00, Mill 200.00                        300.00
 *   INV-2 Birch  Mill 80.00, and 20.00 without a branch             100.00
 *   INV-3 Alder  100.01 pounds at 1.2345: Harbour 33.34, Mill 66.67  123.46  (Harbour 41.16, Mill 82.30)
 *   credit Alder for INV-1                                           50.00  (Harbour 16.67, Mill 33.33, as the invoice)
 *   B-1 Fern     Harbour 60.00, Mill 40.00                          100.00
 * Harbour sells 141.16 less 16.67, all to Alder. Mill sells 362.30 less 33.33. Without a branch: 20.00. Together 523.46 less 50.00.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

const H = { location: 'Harbour Street' }, M = { location: 'Mill Lane' };
const PERIOD = { startDate: '2026-01-01', endDate: '2026-01-31' };

describe('sales by customer and expenses by supplier for a label', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('party-labels'); });
  after(async () => { await app?.stop(); });

  test('each branch has its own part, and the branches with the rest are the whole', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Harrow Bakes', kinds: ['hospitality'], currency: 'USD', timezone: 'UTC', labels: { location: { values: [H.location, M.location] } } });
    await c.importRows('customers', [{ name: 'Alder' }, { name: 'Birch' }]);
    await c.importRows('vendors', [{ name: 'Fern' }]);
    const cost = String((await c.rows('chartAccounts')).find(a => a.type === 'expense')!.code);
    const first = await c.invoice('INV-1', 'Alder', '2026-01-10', '2026-02-10', [['4000', 100_00, H], ['4000', 200_00, M]]);
    await c.invoice('INV-2', 'Birch', '2026-01-11', '2026-02-10', [['4000', 80_00, M], ['4000', 20_00]]);
    await c.invoice('INV-3', 'Alder', '2026-01-12', '2026-02-10', [['4000', 33_34, H], ['4000', 66_67, M]], { currency: 'GBP', exchangeRate: 1.2345 });
    await c.invoice('INV-4', 'Birch', '2026-02-02', '2026-03-02', [['4000', 999_00, H]]);
    await c.bill('B-1', 'Fern', '2026-01-15', '2026-02-15', [[cost, 60_00, H], [cost, 40_00, M]]);
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_CN-1`, data: {
      number: 'CN-1', customerId: await c.idOf('customers', 'Alder'), customerName: 'Alder', invoiceId: first, date: '2026-01-20', status: 'open', currency: 'USD', amountCents: 50_00, remainingCents: 50_00 } });

    const read = async (report: string, labels?: string) => {
      const answer = await c.report(`registry/${report}`, { ...PERIOD, ...(labels ? { labels } : {}) });
      const [party, count, gross, credits] = report === 'sales-by-customer' ? ['customer', 'invoiceCount', 'grossSalesCents', 'creditNotesCents'] : ['vendor', 'billCount', 'grossBilledCents', 'vendorCreditsCents'];
      return { rows: Object.fromEntries((answer.rows as Row[]).map(row => [row.cells[party], [row.cells[count], row.cells[gross], row.cells[credits]]])) as Record<string, number[]>, said: answer.scope?.labelFilter?.expression as string | undefined };
    };
    const sales = (labels?: string) => read('sales-by-customer', labels);
    const all = await sales();
    assert.deepEqual([all.rows, all.said], [{ Alder: [2, 423_46, 50_00], Birch: [1, 100_00, 0] }, undefined]);
    const harbour = await sales('location=Harbour Street'), mill = await sales('location=Mill Lane'), none = await sales('location=Unassigned');
    // the profit and loss of a branch says the same sales
    for (const [labels, net] of [['location=Harbour Street', 124_49], ['location=Mill Lane', 328_97], ['location=Unassigned', 20_00]] as const) {
      assert.equal((await c.report('profit-and-loss', { ...PERIOD, labels })).income.total, net, labels);
      assert.equal(Object.values((await sales(labels)).rows).reduce((sum, [, gross, credits]) => sum + gross - credits, 0), net, labels);
    }
    assert.deepEqual(harbour.rows, { Alder: [2, 141_16, 16_67] }, 'Birch bought nothing there in January');
    assert.deepEqual(mill.rows, { Alder: [2, 282_30, 33_33], Birch: [1, 80_00, 0] });
    assert.deepEqual(none.rows, { Birch: [1, 20_00, 0] });
    assert.equal(harbour.said, 'location=Harbour Street', 'the answer says what it was asked for');
    assert.deepEqual((await sales('location!=Harbour Street')).rows, { Alder: [2, 282_30, 33_33], Birch: [1, 100_00, 0] });

    assert.deepEqual((await read('expenses-by-vendor', 'location=Harbour Street')).rows, { Fern: [1, 60_00, 0] });
    assert.deepEqual((await read('expenses-by-vendor', 'location=Harbour Street|Mill Lane')).rows, { Fern: [1, 100_00, 0] });
    const refusal = (report: string, labels: string) => c.report(`registry/${report}`, { ...PERIOD, labels }).then(() => 'answered', (error: Error) => error.message);
    assert.match(await refusal('sales-by-customer', 'colour=red'), /LABEL_UNKNOWN.*400 !== 200/s, 'a label that is not there is refused, never answered with the whole');
    for (const report of ['sales-by-customer', 'expenses-by-vendor', 'general-ledger']) for (const labels of ['location', 'location=Mill Lane|']) {
      assert.match(await refusal(report, labels), /LABEL_SYNTAX.*400 !== 200/s, `${report} ${labels}: what cannot be read is the caller's mistake, not a fault of the server`);
    }

    // an invoice of nothing is counted where its line belongs
    await c.invoice('INV-0', 'Birch', '2026-01-25', '2026-02-10', [['4000', 0, H]]);
    assert.deepEqual((await sales('location=Harbour Street')).rows, { Alder: [2, 141_16, 16_67], Birch: [1, 0, 0] });
    assert.deepEqual((await sales('location=Mill Lane')).rows.Birch, [1, 80_00, 0]);

    // books that keep Category as a label: a document is in none, so nobody is told that nothing was sold
    const books = app.db.collection('workspaces').doc(c.id);
    const kept = (await books.get()).data()!.dimensions as Row[];
    await books.update({ dimensions: [...kept, { id: 'category', name: 'Category' }] });
    assert.match(await refusal('sales-by-customer', 'category=Food Sales'), /LABEL_UN.*400 !== 200/s);
  });
});
