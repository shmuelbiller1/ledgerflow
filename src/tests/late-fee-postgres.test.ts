/** EASE P-2: the invoice of a late fee is an ordinary one in the books, and keeps for which invoice and to which day it was counted. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { feesFor, lateDaysToCharge, lateFeeCents, type LateFeeDocument } from '../areas/sales/domain/lateFee';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('late fee in the books', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => {
    app = await startCompanies('late-fee');
    c = await app.company({ name: 'Copper Kite', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
  });
  after(() => app?.stop());

  test('the late invoice stays as it was, the fee is owed beside it, and its days are not offered again', async () => {
    const id = await c.invoice('I-1', 'Acme', '2026-06-01', '2026-06-30', [['4000', 100_000]]);
    const list = async () => (await c.rows('invoices')) as unknown as LateFeeDocument[];
    const original = (await list()).find(row => row.id === id)!;
    const late = lateDaysToCharge(original, await list(), '2026-08-29')!;
    assert.equal(late.days, 60);
    const amountCents = lateFeeCents(late, { yearlyBps: 1200, fixedCents: 4000 });
    assert.equal(amountCents, 5973);

    const fee = await c.invoice('F-1', 'Acme', '2026-08-29', '2026-08-29', [['4000', amountCents]]);
    const saved = (await list()).find(row => row.id === fee)!;
    const lateFee = { invoiceId: id, from: '2026-06-30', through: '2026-08-29', yearlyBps: 1200, fixedCents: 4000 };
    await c.run('document.post', { action: 'update', collection: 'invoices', docId: fee, data: { metadata: { ...(saved.metadata as object), lateFee } } });

    const after = await list();
    assert.deepEqual(feesFor(id, after).map(row => [row.invoice.id, row.mark]), [[fee, lateFee]]);
    assert.equal(lateDaysToCharge(original, after, '2026-09-08')?.days, 10);
    const books = await c.trialBalance('2026-08-29');
    assert.equal(books[c.codeOf('Receivables')], 105_973);
    assert.equal(books['4000'], -105_973);
    assert.deepEqual(await c.healthProblems('2026-08-29'), []);

    // somebody else prepared the same fee at the same time: it can wait as a draft, it cannot be issued
    const post = (docId: string, status: string, mark: object) => ({ action: 'create', collection: 'invoices', docId, data: { ...saved, id: docId, number: docId, status, amountPaidCents: 0, metadata: { lateFee: mark } } });
    const refused = await c.refused('document.post', post('F-2', 'sent', lateFee));
    assert.equal(refused.status, 409);
    assert.match(JSON.stringify(refused.body), /Late fee F-1 already charges some of these days/);
    await c.run('document.post', post('F-3', 'draft', lateFee));
    assert.equal((await c.refused('document.post', { action: 'update', collection: 'invoices', docId: 'F-3', data: { status: 'sent' } })).status, 409);
    // the days after the first fee are free, and the first can still be corrected
    await c.run('document.post', post('F-4', 'sent', { ...lateFee, from: '2026-08-29', through: '2026-09-08' }));
    await c.run('document.post', { action: 'update', collection: 'invoices', docId: fee, data: { notes: 'agreed by phone' } });
    // a fee waiting as a draft is not issued once its invoice is void; an issued one can still be corrected
    await c.run('document.post', post('F-5', 'draft', { ...lateFee, from: '2026-09-08', through: '2026-09-18' }));
    await c.run('document.post', { action: 'update', collection: 'invoices', docId: id, data: { status: 'void' } });
    const gone = await c.refused('document.post', { action: 'update', collection: 'invoices', docId: 'F-5', data: { status: 'sent' } });
    assert.match(JSON.stringify(gone.body), /no longer stands/);
    await c.run('document.post', { action: 'update', collection: 'invoices', docId: fee, data: { notes: 'to be cancelled too' } });
  });
});
