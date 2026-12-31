/**
 * A credit note or a vendor credit that names no currency is in the books' own, as an invoice is. It was stored as US
 * dollars, so yen books counted a credit of ¥2,000 as $20.00 and paid ¥10 back instead of ¥1,000.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies } from './helpers/companyJourney';

describe('a credit without a currency is in the books\' own', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('credit-currency'); });
  after(async () => { await app?.stop(); });

  for (const currency of ['JPY', 'KWD']) test(`${currency} books`, { timeout: 60_000 }, async () => {
    const c = await app.company({ name: `Oak & Oar ${currency}`, kinds: ['multi_brand_ecommerce'], currency, timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    const customerId = await c.idOf('customers', 'Acme'), vendorId = await c.idOf('vendors', 'Claywork'), cashAccountId = c.account('1010');
    const row = { date: '2026-10-02', amountCents: 2_000, status: 'open' };
    await c.run('creditnote.create', { creditNote: { ...row, customerId, number: 'CN-1' } });
    await c.run('vendorcredit.create', { vendorCredit: { ...row, amountCents: 500, vendorId, number: 'VC-1' } });
    const [note] = await c.rows('creditNotes'), [vendorCredit] = await c.rows('vendorCredits');
    assert.ok([note, vendorCredit].every(x => !x.currency || x.currency === currency), JSON.stringify([note.currency, vendorCredit.currency]));
    const receivable = c.codeOf('Receivables'), payable = c.codeOf('Payables');
    let tb = await c.trialBalance('2026-12-31');
    assert.deepEqual([tb[receivable], tb[payable]], [-2_000, 500]);
    await c.run('payment.creditrefund', { kind: 'customer', creditId: note.id, amountCents: 1_000, cashAccountId, date: '2026-10-05' });
    await c.run('payment.creditrefund', { kind: 'vendor', creditId: vendorCredit.id, amountCents: 500, cashAccountId, date: '2026-10-05' });
    tb = await c.trialBalance('2026-12-31');
    assert.deepEqual([tb[receivable], tb[payable] ?? 0, tb[1010]], [-1_000, 0, -500]);
  });
});
