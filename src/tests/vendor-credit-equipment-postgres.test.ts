/**
 * SF-11: a supplier credit for an equipment bill belongs on the equipment asset, not only on a cost account.
 * This runs through the same commands and posting path as the credit screen, on a disposable PostgreSQL book.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

describe('SF-11: a vendor credit can lower the equipment asset', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  before(async () => { app = await startCompanies('credit-equipment'); });
  after(async () => { await app?.stop(); });

  test('the named fixed-asset account is accepted and its debit is reduced', { timeout: 60_000 }, async () => {
    const c = await app.company({ name: 'Equipment credit', kinds: ['retail'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.addAccount('1915', 'Shop equipment', 'asset', 'Fixed Assets');
    await c.importRows('vendors', [{ name: 'Equipment Supplier' }]);
    const vendorId = await c.idOf('vendors', 'Equipment Supplier');
    const equipmentId = c.account('1915');
    const billId = await c.bill('B-EQUIPMENT', 'Equipment Supplier', '2026-03-02', '2026-04-01', [['1915', 100_000]]);
    const creditId = `${c.id}_VC-EQUIPMENT`;
    const credit: Row = {
      id: creditId, workspaceId: c.id, vendorId, vendorName: 'Equipment Supplier', number: 'VC-EQUIPMENT',
      billId, date: '2026-03-10', status: 'open', currency: 'USD', amountCents: 40_000, remainingCents: 40_000,
      accountId: equipmentId,
    };
    const answer = await c.refused('vendorcredit.create', { vendorCredit: credit });
    assert.ok(answer.status < 300, `equipment account was refused: ${answer.status} ${JSON.stringify(answer.body)}`);

    const equipmentBalance = (await c.rows('transactions'))
      .flatMap(t => t.lines as Row[])
      .filter(l => l.accountId === equipmentId)
      .reduce((sum, l) => sum + l.amountCents, 0);
    assert.equal(equipmentBalance, 60_000, 'the $1,000 bill less the $400 credit leaves $600 on equipment');
    const apBalance = (await c.rows('transactions'))
      .flatMap(t => t.lines as Row[])
      .filter(l => l.accountId === c.account('2000'))
      .reduce((sum, l) => sum + l.amountCents, 0);
    assert.equal(apBalance, -60_000, 'the payable is reduced by the same credit');
  });
});
