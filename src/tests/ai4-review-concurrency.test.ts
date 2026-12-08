/** Real PostgreSQL SERIALIZABLE regressions for PR #1237: invoice credits and dunning claims. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootSec13LiveContext } from './helpers/sec13RouteMatrix';
import { fakeRequest } from './helpers/commandTestUtils';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { creditNoteCreateCommand, creditNoteUpdateCommand, invoiceUpdateCommand } from '../server/commands/documents';
import { emailInvoice } from '../server/services/documentEmailService';
import { setMailTransportForTests, type MailMessage } from '../server/services/mailer';

// The existing CI database fixture runs this; never point it at a production database.
test('AI #4: PostgreSQL concurrent invoice-credit issuance and durable dunning/reconciliation', { skip: !process.env.LF_TEST_DATABASE_URL }, async () => {
  const ctx = await bootSec13LiveContext('ai4review');
  try {
    const db = ctx.db;
    const user = { uid: ctx.uids.ownerA, aal: 'aal2' as const, auth_time: Math.floor(Date.now() / 1000) };
    const deps = { getDb: () => db, auditWriter: async () => 'test-audit', outboxWriter: false as const, checkCapacity: async () => {} };
    for (const currency of ['JPY', 'KWD']) {
      await db.collection('workspaces').doc(ctx.wsA).update({ currency });
      for (const [suffix, code, name, type] of [['cash', '1000', 'Cash & Cash Equivalents', 'asset'], ['ar', '1100', 'Accounts Receivable', 'asset'], ['sales', '4000', 'Sales Revenue', 'income']]) {
        const id = `${ctx.wsA}-${suffix}`;
        if (!(await db.collection('chartAccounts').doc(id).get()).exists) await ctx.seedAccount(ctx.wsA, id, code, name, type);
      }
      const invoiceId = `${ctx.wsA}-${currency}-inv`;
      const amountCents = currency === 'JPY' ? 10000 : 100000;
      await db.collection('customers').doc(`${ctx.wsA}-customer`).set({ uid: user.uid, workspaceId: ctx.wsA, name: 'Buyer', email: 'buyer@example.test' });
      await db.collection('invoices').doc(invoiceId).set({ id: invoiceId, uid: user.uid, workspaceId: ctx.wsA, customerId: `${ctx.wsA}-customer`,
        number: `INV-${currency}`, currency, amountCents, date: '2026-01-01', dueDate: '2026-01-02', status: 'sent' });
      const run = (definition: Parameters<typeof runRegisteredCommand>[1]['definition'], input: unknown) =>
        runRegisteredCommand(fakeRequest(user, input), { definition, workspaceId: ctx.wsA, input }, deps);
      const ids = ['a', 'b'].map(n => `${invoiceId}-credit-${n}`);
      for (const id of ids) assert.equal((await run(creditNoteCreateCommand, { creditNote: { id, number: id, customerId: `${ctx.wsA}-customer`, invoiceId,
        currency, amountCents, remainingCents: amountCents, status: 'draft', date: '2026-01-03' } })).ok, true);
      const issued = await Promise.all(ids.map(id => run(creditNoteUpdateCommand, { id, data: { status: 'open' } })));
      assert.equal(issued.filter(r => r.ok).length, 1, JSON.stringify(issued));
      assert.equal(issued.filter(r => !r.ok && r.status === 409).length, 1, JSON.stringify(issued));
      const credits = await db.collection('creditNotes').where('workspaceId', '==', ctx.wsA).where('invoiceId', '==', invoiceId).get();
      assert.equal(credits.docs.filter(d => d.data().status === 'open').reduce((sum, d) => sum + Number(d.data().amountCents), 0), amountCents);
      // Opposite-side write skew: lowering the invoice and issuing its waiting credit overlap.
      const raceInvoice = `${invoiceId}-edit-race`, raceCredit = `${raceInvoice}-credit`;
      await db.collection('invoices').doc(raceInvoice).set({ id: raceInvoice, uid: user.uid, workspaceId: ctx.wsA,
        customerId: `${ctx.wsA}-customer`, number: raceInvoice, currency, amountCents, date: '2026-01-01', status: 'sent' });
      assert.equal((await run(creditNoteCreateCommand, { creditNote: { id: raceCredit, number: raceCredit, invoiceId: raceInvoice,
        customerId: `${ctx.wsA}-customer`, currency, amountCents: amountCents * 0.8, remainingCents: amountCents * 0.8, status: 'draft', date: '2026-01-03' } })).ok, true);
      const race = await Promise.all([
        run(invoiceUpdateCommand, { id: raceInvoice, data: { amountCents: amountCents / 2 } }),
        run(creditNoteUpdateCommand, { id: raceCredit, data: { status: 'open' } }),
      ]);
      assert.equal(race.filter(r => r.ok).length, 1, JSON.stringify(race));
      assert.equal(race.filter(r => !r.ok && r.status === 409).length, 1, JSON.stringify(race));
      const parent = (await db.collection('invoices').doc(raceInvoice).get()).data()!;
      const child = (await db.collection('creditNotes').doc(raceCredit).get()).data()!;
      assert.ok(child.status === 'draft' || Number(child.amountCents) <= Number(parent.amountCents), 'parent/credit invariant survives either commit order');
      const messages: MailMessage[] = [];
      setMailTransportForTests(async msg => { messages.push(msg); return { delivered: true, provider: 'test', messageId: 'pg-provider-accepted' }; });
      const send = (system: boolean) => emailInvoice(db, { workspaceId: ctx.wsA, uid: user.uid, invoiceId, template: 'dunning', system, baseUrl: 'https://app.example.test' });
      const delivered = await Promise.allSettled([send(false), send(true)]);
      assert.equal(messages.length, 1, 'serializable claim excludes overlapping manual/cron delivery');
      assert.equal(delivered.filter(r => r.status === 'fulfilled').length, 1);
      const log = await db.collection('emailEvents').where('workspaceId', '==', ctx.wsA).where('invoiceId', '==', invoiceId).get();
      const claim = log.docs.find(d => d.id.startsWith('dunning-'))!;
      assert.equal(claim.data().event, 'sent');
      // Simulate a crash after acceptance but before recording the result; recovering never sends.
      await claim.ref.update({ event: 'ambiguous', timestamp: '2026-01-01T00:00:00Z' });
      const route = `/api/v1/workspaces/${ctx.wsA}/emails/invoices/${invoiceId}`;
      const reconcile = (evidence: string) => ({ reconciliation: { claimId: claim.id, sent: true, evidence } });
      assert.equal((await ctx.call('POST', route, undefined, reconcile('Unsigned request'))).status, 401);
      assert.equal((await ctx.call('POST', route, ctx.tokens.ownerA, reconcile(''))).status, 400);
      for (const token of [ctx.tokens.viewerA, ctx.tokens.accountantA, ctx.tokens.bookkeeperA, ctx.tokens.ownerB]) {
        assert.equal((await ctx.call('POST', route, token, reconcile('Provider confirms accepted'))).status, 403);
      }
      assert.equal((await claim.ref.get()).data()?.event, 'ambiguous', 'refused requests do not release the claim');
      assert.equal((await ctx.call('POST', route.replace(invoiceId, 'wrong-invoice'), ctx.tokens.ownerA, reconcile('Wrong invoice'))).status, 409);
      const recovered = await ctx.call('POST', route, ctx.tokens.ownerA, reconcile('Provider confirms pg-provider-accepted'));
      assert.equal(recovered.status, 200, recovered.text);
      await assert.rejects(() => send(false));
      assert.equal(messages.length, 1);
    }
  } finally {
    setMailTransportForTests(null);
    await ctx.close(['emailEvents', 'invoices', 'creditNotes', 'transactions', 'customers']);
  }
});
