/**
 * An invoice in the books' own currency that still carries an old rate (3.65): the books hold it 3.65 times over until its
 * rate is set to 1 (Data Health points at it). Paying it or writing it off is the plain amount, so nothing is left once the rate is corrected.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('own currency with an old rate', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => {
    app = await startCompanies('old-rate');
    c = await app.company({ name: 'Copper Kite', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
  });
  after(() => app?.stop());

  /** As an old program version saved it: the rate on the document, and its entry at that rate. */
  const withOldRate = async (collection: string, id: string) => {
    await app.db.collection(collection).doc(id).update({ exchangeRate: 3.65 });
    const side = collection === 'invoices' ? 'invoiceId' : 'billId';
    for (const entry of (await c.rows('transactions')).filter(row => (row.metadata as Record<string, unknown> | undefined)?.[side] === id)) {
      const lines = (entry.lines as Array<{ amountCents: number }>).map(line => ({ ...line, amountCents: Math.round(line.amountCents * 3.65) }));
      await app.db.collection('transactions').doc(String(entry.id)).update({ lines });
    }
  };
  const balances = async (day: string) => {
    const books = await c.trialBalance(day);
    return { cash: books['1010'] ?? 0, receivable: books[c.codeOf('Receivables')] ?? 0, payable: books[c.codeOf('Payables')] ?? 0 };
  };

  test('paying takes the plain amount, beside another invoice too; with the rate corrected nothing is left', async () => {
    const old = await c.invoice('I-1', 'Acme', '2026-06-01', '2026-06-30', [['4000', 10_000]]);
    const plain = await c.invoice('I-2', 'Acme', '2026-06-01', '2026-06-30', [['4000', 2_000]]);
    const bill = await c.bill('B-1', 'Claywork', '2026-06-01', '2026-06-30', [['5200', 4_000]]);
    const lost = await c.invoice('I-3', 'Acme', '2026-06-01', '2026-06-30', [['4000', 1_000]]);
    await withOldRate('invoices', old);
    await withOldRate('invoices', lost);
    await withOldRate('bills', bill);
    assert.deepEqual(await balances('2026-06-02'), { cash: 0, receivable: 42_150, payable: -14_600 });

    const pay = { paymentDate: '2026-06-10', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010') };
    await c.run('payment.receive', { ...pay, customerId: await c.idOf('customers', 'Acme'), amountCents: 12_000,
      allocations: [{ documentType: 'invoice', documentId: plain, amountCents: 2_000 }, { documentType: 'invoice', documentId: old, amountCents: 10_000 }] });
    await c.run('payment.receive', { ...pay, vendorId: await c.idOf('vendors', 'Claywork'), amountCents: 4_000, allocations: [{ documentType: 'bill', documentId: bill, amountCents: 4_000 }] });
    await c.run('invoice.writeoff', { invoiceId: lost, date: '2026-06-10', badDebtAccountId: c.account('5200') });
    assert.deepEqual(await balances('2026-06-11'), { cash: 8_000, receivable: 29_150, payable: -10_600 });

    for (const [collection, docId] of [['invoices', old], ['invoices', lost], ['bills', bill]]) {
      const { id: _id, workspaceId: _w, createdAt: _c, updatedAt: _u, ...data } = (await c.rows(collection)).find(row => row.id === docId)!;
      await c.run('document.post', { action: 'update', collection, docId, data: { ...data, exchangeRate: 1 } });
    }
    assert.deepEqual(await balances('2026-06-30'), { cash: 8_000, receivable: 0, payable: 0 });
    assert.equal((await c.report('registry/ar-aging-summary', { asOfDate: '2026-06-30' })).metadata.totalCents, 0);
  });
});
