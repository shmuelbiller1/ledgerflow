/** An account goes only when nothing names it any more: not an entry, and not a draft, a schedule, a rule, a product, a setting or its own opening balance. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('deleting an account', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies, c: Company;
  before(async () => {
    app = await startCompanies('account-delete');
    c = await app.company({ name: 'Bramble & Finch', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'UTC', labels: { location: { values: ['Lane'] } } });
    await c.importRows('customers', [{ name: 'Acme' }]); await c.importRows('vendors', [{ name: 'Claywork' }]);
  });
  after(async () => { await app.stop(); });
  let code = 7700;
  const keep = (table: string, at: string, data: Row) => app.db.collection(table).doc(`${c.id}_${at}`).set({ workspaceId: c.id, uid: app.owner, ...data });
  const ways: Record<string, (id: string, code: string) => Promise<unknown>> = {
    'a bill still in draft': (_id, at) => c.bill(`D${at}`, 'Claywork', '2026-03-05', '2026-04-05', [[at, 5_000]], { status: 'draft' }),
    'an invoice still in draft': (_id, at) => c.invoice(`D${at}`, 'Acme', '2026-03-05', '2026-04-05', [[at, 5_000]], { status: 'draft' }),
    'an account inside it': id => c.run('chartaccount.create', { code: '7790', name: 'Inside', type: 'expense', category: 'Expense', parentId: id }),
    'a repeating bill': (id, at) => keep('recurring', at, { isActive: true, billTemplate: { vendorName: 'Claywork', splits: [{ accountId: id, amountCents: 500 }] } }),
    'a bank rule': (id, at) => keep('autoRules', at, { name: 'Paint shop', action: { accountId: id } }),
    'a product': (id, at) => keep('inventory', at, { name: 'Easel', assetAccountId: id }),
  };
  ways['a default setting'] = id => app.db.collection('workspaces').doc(c.id).update({ stockMovesAccountId: id });
  ways['its opening balance'] = id => app.db.collection('chartAccounts').doc(id).update({ openingBalanceCents: 900 });
  const said: Record<string, RegExp> = { 'a bill still in draft': /1 bill,/, 'an account inside it': /1 inner account,/, 'a bank rule': /1 bank rule,/, 'a default setting': /1 default setting,/, 'its opening balance': /1 opening balance,/ };

  test('goes when nothing names it, also when a customer has the same id by chance', async () => {
    await c.addAccount('7780', 'Never used', 'expense', 'Expense');
    const id = c.account('7780'), acme = await c.idOf('customers', 'Acme');
    await app.db.collection('customers').doc(id).set({ workspaceId: c.id, uid: app.owner, name: 'Teasel', email: '' });
    await app.db.collection('estimates').doc(`${c.id}_Q1`).set({ workspaceId: c.id, uid: app.owner, number: 'Q1', customerId: id, customerName: 'Teasel', amountCents: 100, status: 'draft', date: '2026-03-01' });
    assert.notEqual(acme, id);
    await c.run('chartaccount.delete', { id });
    assert.ok(!(await c.rows('chartAccounts')).some((a: Row) => a.id === id));
  });

  for (const [what, name] of Object.entries(ways)) test(`is refused while ${what} names it`, async () => {
    const at = String(++code);
    await c.addAccount(at, `Studio costs ${at}`, what.includes('invoice') ? 'revenue' : 'expense', 'Expense');
    const id = c.account(at);
    await name(id, at);
    const answer = await c.refused('chartaccount.delete', { id });
    assert.equal(answer.status, 409, `${JSON.stringify(answer.body)}`);
    if (said[what]) assert.match(JSON.stringify(answer.body), said[what]);
    assert.ok((await c.rows('chartAccounts')).some((a: Row) => a.id === id));
  });
});
