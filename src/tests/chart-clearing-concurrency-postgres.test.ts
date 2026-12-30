/**
 * PostgreSQL twin of chart-account-register-and-clearing-guards.test.ts (review ask): the foreign-owned
 * deterministic clearing / customer-deposits IDs and the concurrent overpayments there ran on MemoryDb,
 * whose transactions have no snapshot isolation or rollback. Here the same races run against the real
 * serializable store: concurrent clearingAccountId calls must converge on one victim-owned account and
 * concurrent online overpayments must each book once, with exactly one Customer Deposits account, the
 * foreign rows untouched, and the payments and allocations persisted.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test, type TestContext } from 'node:test';
import { Firestore, type DocumentData } from '../server/db/firestore';
import { quoteIdent } from '../server/db/pg/sql';
import { clearingAccountId, recordStripeInvoicePayment } from '../server/services/onlinePaymentService';

const url = process.env.LF_TEST_DATABASE_URL;
const tables = ['chartAccounts', 'customers', 'invoices', 'payments', 'paymentAllocations', 'transactions',
  'stripeProcessedEvents', 'numberingSeries', 'periodBalances', 'auditLogs', 'idempotencyKeys'];

describe('clearing account allocation races (PostgreSQL)', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 6 }); });
  after(() => live.terminate());

  async function setup(t: TestContext) {
    const tag = `ccr-${randomUUID()}`;
    const attackerWs = `${tag}-attacker`;
    const victimWs = `${tag}-victim`;
    const vid = (name: string) => `${victimWs}_${name}`;
    for (const ws of [attackerWs, victimWs]) {
      t.after(async () => {
        for (const table of tables) await live.pool.query(`delete from public.${quoteIdent(table)} where workspace_id = $1`, [ws]);
        await live.doc(`workspaces/${ws}`).delete();
      });
    }
    await live.doc(`workspaces/${attackerWs}`).create({ uid: `${attackerWs}-owner`, name: 'Attacker Books', members: [`${attackerWs}-owner`], roles: {}, currency: 'USD', timezone: 'UTC' });
    await live.doc(`workspaces/${victimWs}`).create({ uid: `${victimWs}-owner`, name: 'Victim Books', members: [`${victimWs}-owner`],
      roles: {}, currency: 'USD', timezone: 'UTC', defaultAccountMappings: { ar: vid('ar'), revenue: vid('rev') } });

    // foreign rows squatting the victim's deterministic account IDs
    await live.doc(`chartAccounts/${vid('stripe_clearing')}`).create({
      id: vid('stripe_clearing'), workspaceId: attackerWs, name: 'Foreign Clearing', type: 'asset', code: '1015' });
    await live.doc(`chartAccounts/${vid('customer_deposits')}`).create({
      id: vid('customer_deposits'), workspaceId: attackerWs, name: 'Foreign Deposits', type: 'liability', code: '2150' });
    // the victim's own chart and two open invoices
    await live.doc(`chartAccounts/${vid('ar')}`).create({
      id: vid('ar'), workspaceId: victimWs, name: 'Accounts Receivable', code: '1200', type: 'asset', subtype: 'receivable', category: 'Current Assets' });
    await live.doc(`chartAccounts/${vid('rev')}`).create({
      id: vid('rev'), workspaceId: victimWs, name: 'Sales Revenue', code: '4000', type: 'revenue', category: 'Revenue' });
    await live.doc(`customers/cust_1`).create({ id: 'cust_1', workspaceId: victimWs, name: 'Harbor Cafe' }).catch(() => undefined);
    for (const [name, number] of [['inv1', 'INV-100'], ['inv2', 'INV-101']] as const) {
      await live.doc(`invoices/${vid(name)}`).create({
        id: vid(name), workspaceId: victimWs, number, customerId: 'cust_1', customerName: 'Harbor Cafe',
        amountCents: 10_000, amountPaidCents: 0, currency: 'USD', status: 'sent', date: '2026-12-10', dueDate: '2026-12-30' });
    }
    const accountsOf = async (ws: string): Promise<DocumentData[]> =>
      (await live.collection('chartAccounts').where('workspaceId', '==', ws).get()).docs.map(d => d.data());
    return { attackerWs, victimWs, vid, accountsOf };
  }

  test('concurrent clearingAccountId calls converge on one victim-owned account', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const [first, second, third] = await Promise.all([
      clearingAccountId(live, f.victimWs),
      clearingAccountId(live, f.victimWs),
      clearingAccountId(live, f.victimWs),
    ]);
    assert.equal(first, second, 'concurrent callers must receive identical clearing account ID');
    assert.equal(second, third, 'all concurrent callers must converge on one clearing account');
    assert.notEqual(first, f.vid('stripe_clearing'), 'must not return the foreign-owned account ID');
    assert.equal((await live.doc(`chartAccounts/${first}`).get()).data()?.workspaceId, f.victimWs, 'the account is the victim\u2019s');
    assert.equal((await live.doc(`chartAccounts/${f.vid('stripe_clearing')}`).get()).data()?.workspaceId, f.attackerWs, 'foreign row untouched');
    const victimClearing = (await f.accountsOf(f.victimWs)).filter(a => /stripe/i.test(String(a.name || '')));
    assert.equal(victimClearing.length, 1, 'concurrent callers must persist exactly one clearing account');
    assert.equal(await clearingAccountId(live, f.victimWs), first, 'a repeat call reuses the victim clearing account');
  });

  test('concurrent online overpayments book once each on one Customer Deposits account', { timeout: 30_000 }, async t => {
    const f = await setup(t);
    const session = (id: string, amountTotal: number, invoiceId: string) => ({
      id, payment_status: 'paid', amount_total: amountTotal, currency: 'usd',
      payment_intent: `pi_${id}`, metadata: { invoiceId, workspaceId: f.victimWs, railSelectionVersion: '1', rail: 'card' },
    });
    const [result1, result2] = await Promise.all([
      recordStripeInvoicePayment(live, 'evt_overpay_1', 'checkout.session.completed', session('cs_overpay_1', 12_500, f.vid('inv1'))),
      recordStripeInvoicePayment(live, 'evt_overpay_2', 'checkout.session.completed', session('cs_overpay_2', 11_000, f.vid('inv2'))),
    ]);
    assert.equal(result1.status, 'recorded', JSON.stringify(result1));
    assert.equal(result2.status, 'recorded', JSON.stringify(result2));
    if (result1.status === 'recorded') assert.equal(result1.overpaidCents, 2_500);
    if (result2.status === 'recorded') assert.equal(result2.overpaidCents, 1_000);

    const victimDeposit = (await f.accountsOf(f.victimWs)).filter(a => /customer deposits/i.test(String(a.name || '')));
    assert.equal(victimDeposit.length, 1, 'concurrent overpayments must persist exactly one Customer Deposits account');
    assert.notEqual(victimDeposit[0].id, f.vid('customer_deposits'), 'the deposits account is not the foreign-owned ID');
    assert.equal((await live.doc(`chartAccounts/${f.vid('customer_deposits')}`).get()).data()?.workspaceId, f.attackerWs, 'foreign deposits row untouched');

    for (const invoiceId of [f.vid('inv1'), f.vid('inv2')]) {
      const invoice = (await live.doc(`invoices/${invoiceId}`).get()).data();
      assert.equal(invoice?.amountPaidCents, 10_000, `${invoiceId} settled exactly once against its own amount`);
      const allocations = (await live.collection('paymentAllocations').where('workspaceId', '==', f.victimWs).where('documentId', '==', invoiceId).get()).docs;
      const settled = allocations
        .map(d => d.data())
        .filter(row => row.kind !== 'reversal' && !row.reversedBy)
        .reduce((sum, row) => sum + (Number(row.amountCents) || 0), 0);
      assert.equal(settled, 10_000, `${invoiceId} has its allocation persisted once`);
    }
    const payments = await live.collection('payments').where('workspaceId', '==', f.victimWs).get();
    assert.equal(payments.docs.length, 2, 'both payments persisted');
  });
});
