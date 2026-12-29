/** Real PostgreSQL SERIALIZABLE regressions for PR #1237: invoice credits and dunning claims. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootSec13LiveContext } from './helpers/sec13RouteMatrix';
import { fakeRequest } from './helpers/commandTestUtils';
import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { creditNoteCreateCommand, creditNoteUpdateCommand, invoiceUpdateCommand } from '../server/commands/documents';
import { invoiceEmailCommand } from '../areas/sales/commands/invoiceEmail';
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

test('SF-42: an owner reconciles an unknown approved invoice email before it may be approved again', { skip: !process.env.LF_TEST_DATABASE_URL }, async () => {
  const ctx = await bootSec13LiveContext('sf42');
  const mails: MailMessage[] = [];
  try {
    const db = ctx.db;
    const user = { uid: ctx.uids.ownerA, aal: 'aal2' as const, auth_time: Math.floor(Date.now() / 1000) };
    const deps = { getDb: () => db, auditWriter: async () => 'test-audit', outboxWriter: false as const, checkCapacity: async () => {} };
    const customerId = `${ctx.wsA}-sf42-customer`;
    await db.collection('customers').doc(customerId).set({ uid: user.uid, workspaceId: ctx.wsA, name: 'Maple Works', email: 'billing@maple.example' });
    const invoiceId = `${ctx.wsA}-sf42-inv`, secondId = `${ctx.wsA}-sf42-inv2`, thirdId = `${ctx.wsA}-sf42-inv3`;
    for (const [id, number] of [[invoiceId, 'INV-SF42-1'], [secondId, 'INV-SF42-2'], [thirdId, 'INV-SF42-3']] as const) {
      await db.collection('invoices').doc(id).set({ id, uid: user.uid, workspaceId: ctx.wsA, customerId, customerName: 'Maple Works',
        number, currency: 'USD', amountCents: 12500, date: '2026-12-01', dueDate: '2026-12-20', status: 'sent' });
    }
    const send = (id: string) => {
      const input = { invoiceId: id, template: 'invoice' as const };
      return runRegisteredCommand(fakeRequest(user, input), { definition: invoiceEmailCommand, workspaceId: ctx.wsA, input }, deps);
    };
    const claimFor = async (id: string) => {
      const rows = await db.collection('emailEvents').where('workspaceId', '==', ctx.wsA).where('invoiceId', '==', id).get();
      const row = rows.docs.find(d => d.id.startsWith('approved-'));
      assert.ok(row, 'the approved send left its claim');
      return row!;
    };
    const route = (id: string) => `/api/v1/workspaces/${ctx.wsA}/emails/invoices/${id}`;
    const reconcile = (id: string, claimId: string, sent: boolean, evidence: string, token = ctx.tokens.ownerA) =>
      ctx.call('POST', route(id), token, { reconciliation: { claimId, sent, evidence } });

    // Provider timeout: outcome unknown, the claim blocks another approval today.
    setMailTransportForTests(async message => { mails.push(message); throw new Error('provider timeout'); });
    assert.equal((await send(invoiceId)).ok, true);
    const firstClaim = await claimFor(invoiceId);
    assert.equal(firstClaim.data().event, 'ambiguous');
    await firstClaim.ref.update({ timestamp: new Date(Date.now() - 16 * 60_000).toISOString() });

    // Permission unchanged: only an owner reconciles.
    assert.equal((await reconcile(invoiceId, firstClaim.id, false, 'Viewer checked', ctx.tokens.viewerA)).status, 403);
    assert.equal((await reconcile(invoiceId, firstClaim.id, false, 'Provider search shows no delivery')).status, 200);
    const checked = (await firstClaim.ref.get()).data()!;
    assert.deepEqual([checked.event, checked.reconciledBy, checked.evidence],
      ['retry-authorized', ctx.uids.ownerA, 'Provider search shows no delivery'], 'reconcile records what the owner saw');
    assert.ok(checked.reconciledAt, 'and when they saw it');
    const reconcileAudits = await db.collection('auditLogs')
      .where('workspaceId', '==', ctx.wsA).where('action', '==', 'INVOICE_EMAIL_RECONCILED').get();
    const reconcileAudit = reconcileAudits.docs.find(d => d.data().entityId === invoiceId)?.data();
    assert.ok(reconcileAudit, 'reconcile writes its own audit row');
    assert.equal(reconcileAudit.uid, ctx.uids.ownerA, 'the audit row names the owner');
    assert.equal(reconcileAudit.details?.claimId, firstClaim.id, 'and the claim');
    assert.equal(reconcileAudit.details?.evidenceLength, 'Provider search shows no delivery'.length, 'and the evidence length');

    // Confirmed non-delivery allows one new approval the same day, with a new provider key.
    setMailTransportForTests(async message => { mails.push(message); return { delivered: true, provider: 'test', messageId: 'sf42-retry' }; });
    assert.equal((await send(invoiceId)).ok, true);
    assert.equal(mails.length, 2);
    assert.match(mails[1].idempotencyKey || '', /-2$/);
    const sentRow = (await firstClaim.ref.get()).data()!;
    assert.deepEqual([sentRow.event, sentRow.attempt], ['sent', 2]);
    assert.deepEqual([sentRow.reconciledBy, sentRow.reconciledAt, sentRow.evidence], [undefined, undefined, undefined],
      'a new attempt starts without the earlier reconcile fields');
    const blocked = await send(invoiceId);
    assert.equal(blocked.ok, false);
    assert.match(String((blocked as { message?: string }).message), /already approved today/);
    assert.equal(mails.length, 2, 'the reconciled sent email is not sent twice');

    // Confirmed delivery closes the claim: the same day another approval is refused.
    setMailTransportForTests(async message => { mails.push(message); throw new Error('provider timeout'); });
    assert.equal((await send(secondId)).ok, true);
    const secondClaim = await claimFor(secondId);
    await secondClaim.ref.update({ timestamp: new Date(Date.now() - 16 * 60_000).toISOString() });
    assert.equal((await reconcile(secondId, secondClaim.id, true, 'Provider shows accepted message sf42-2')).status, 200);
    const delivered = (await secondClaim.ref.get()).data()!;
    assert.deepEqual([delivered.event, delivered.reconciledBy, delivered.evidence],
      ['sent', ctx.uids.ownerA, 'Provider shows accepted message sf42-2']);
    setMailTransportForTests(async message => { mails.push(message); return { delivered: true, provider: 'test' }; });
    const before = mails.length;
    const afterDelivered = await send(secondId);
    assert.equal(afterDelivered.ok, false);
    assert.match(String((afterDelivered as { message?: string }).message), /already approved today/);
    assert.equal(mails.length, before);

    // A crash after the claim moved to `sending` stays blocked 15 minutes, then reconciles like ambiguous.
    setMailTransportForTests(async message => { mails.push(message); throw new Error('provider timeout'); });
    assert.equal((await send(thirdId)).ok, true);
    const thirdClaim = await claimFor(thirdId);
    await thirdClaim.ref.update({ event: 'sending' });
    assert.equal((await reconcile(thirdId, thirdClaim.id, false, 'Too soon after the crash')).status, 409,
      'a fresh sending claim waits for the 15-minute check');
    await thirdClaim.ref.update({ timestamp: new Date(Date.now() - 16 * 60_000).toISOString() });
    assert.equal((await reconcile(thirdId, thirdClaim.id, false, 'Provider shows no message after the crash')).status, 200,
      'a sending claim past 15 minutes can be reconciled');
    const crashed = (await thirdClaim.ref.get()).data()!;
    assert.equal(crashed.event, 'retry-authorized');
    setMailTransportForTests(async message => { mails.push(message); return { delivered: true, provider: 'test', messageId: 'sf42-sending-retry' }; });
    const beforeThird = mails.length;
    assert.equal((await send(thirdId)).ok, true);
    assert.equal(mails.length, beforeThird + 1);
    assert.match(mails[mails.length - 1].idempotencyKey || '', /-2$/);
  } finally {
    setMailTransportForTests(null);
    await ctx.close(['emailEvents', 'invoices', 'customers', 'notifications']);
  }
});
