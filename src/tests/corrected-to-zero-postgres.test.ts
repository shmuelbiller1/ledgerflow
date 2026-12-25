/**
 * A document in the books that is corrected down to nothing leaves nothing there. Quill & Fern (fictional), yen and euro
 * books: an invoice and a bill of 4,000 each, sent, then saved again at 0, and at 2,500.
 *   - at 0 the entry of 4,000 is taken back: no account keeps anything of it, and the profit is 0
 *   - at 2,500 the books hold 2,500 and nothing of the 4,000
 *   - a credit note or a supplier's credit of 0 is refused and its 4,000 stays; voided, nothing of it is left
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('corrected to nothing', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('to-zero'); });
  after(async () => { await app?.stop(); });

  for (const currency of ['EUR', 'JPY']) test(`the books follow a document down to 0 and up again (${currency})`, async () => {
    const c: Company = await app.company({ name: `Quill & Fern ${currency}`, kinds: ['software_agency'], currency, timezone: 'Europe/Paris', labels: { project: { values: ['Shopfront'] } } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    const customer = { customerId: await c.idOf('customers', 'Acme'), customerName: 'Acme' }, vendor = { vendorId: await c.idOf('vendors', 'Claywork'), vendorName: 'Claywork' };
    const sales = c.account('4000'), cost = c.account('5200');
    const lines = (amountCents: number): Row => ({ amountCents, items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: amountCents, amountCents, accountId: sales }] });
    const kinds: Array<[string, (amountCents: number) => Row]> = [
      ['invoices', cents => ({ ...customer, ...lines(cents), status: 'sent', dueDate: '2026-07-10' })],
      ['bills', cents => ({ ...vendor, amountCents: cents, splits: [{ accountId: cost, amountCents: cents, description: 'Paper' }], status: 'approved', dueDate: '2026-07-10' })],
      ['creditNotes', cents => ({ ...customer, ...lines(cents), remainingCents: cents, status: 'open' })],
      ['vendorCredits', cents => ({ ...vendor, amountCents: cents, remainingCents: cents, status: 'open' })],
    ];
    for (const [collection, of] of kinds) {
      const docId = `${c.id}_${collection}`, common = { number: `N-${collection}`, date: '2026-06-10', currency };
      const save = (action: string, cents: number) => c.run('document.post', { action, collection, docId, data: { ...common, ...of(cents) } });
      const sizes = async () => [...new Set(Object.values(await c.trialBalance('2026-12-31')).map(Math.abs))];
      await save('create', 4_000);
      assert.deepEqual(await sizes(), [4_000], collection);
      if (collection === 'creditNotes' || collection === 'vendorCredits') {
        const answer = await c.refused('document.post', { action: 'update', collection, docId, data: { ...common, ...of(0) } });
        assert.equal(answer.status, 400, `${collection}: a credit of nothing is refused`);
        assert.deepEqual(await sizes(), [4_000], collection);
        await c.run('document.post', { action: 'update', collection, docId, data: { ...common, ...of(4_000), status: 'void' } });
        assert.deepEqual(await sizes(), [], collection);
        continue;
      }
      await save('update', 0);
      assert.deepEqual(await sizes(), [], `${collection} at 0 leaves nothing in the books`);
      await save('update', 2_500);
      assert.deepEqual(await sizes(), [2_500], collection);
      await save('update', 0);
      assert.deepEqual(await sizes(), [], collection);
    }
  });
});
