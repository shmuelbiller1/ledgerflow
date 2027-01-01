/**
 * #1513 LB-01 on real PostgreSQL: the daily check finds unanswered payouts by their stored state, and a payment is
 * either voided or being sent, never both, when the two happen at the same moment. The rules: payout-transfer-outcome.test.ts.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type express from 'express';
import { after, before, describe, it } from 'node:test';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { createPaymentIdempotent } from '../server/services/paymentService';
import { sendPayoutTransfer, settleUnconfirmedPayouts, type PayoutTransfer } from '../server/services/payoutTransferService';
import { voidPayment } from '../server/services/paymentVoidService';
import type { Stripe } from '../server/services/stripeService';
import { insertUser, makeAccount, makeWorkspace, readDoc, restoreEnv, saveEnv, setTestEnv, type Db } from './helpers/secHarness';

describe('vendor payouts on PostgreSQL', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_payout_${tag}`;
  const uid = crypto.randomUUID();
  const savedEnv = saveEnv();
  const sent: Array<{ id: string; metadata: Record<string, string> }> = [];
  let loseAnswer = false;
  const stripe = { transfers: {
    create: async (params: { metadata: Record<string, string> }) => {
      const row = { id: `tr_${sent.length + 1}`, metadata: params.metadata };
      sent.push(row);
      if (loseAnswer) throw new Error('socket hang up');
      return row;
    },
    list: () => (async function* rows() { yield* sent; })(),
  }, accounts: { retrieve: async () => ({}) } } as unknown as Stripe;
  let db: Db;

  const save = async (name: string) => {
    const bill = `${ws}_${name}`;
    const day = '2026-11-01';
    await db.collection('vendors').doc(`${ws}_v`).set({ id: `${ws}_v`, workspaceId: ws, name: 'Vendor' });
    await db.collection('bills').doc(bill).set({ id: bill, workspaceId: ws, uid, vendorId: `${ws}_v`, vendorName: 'Vendor', number: name, date: day, dueDate: '2099-01-01', status: 'open', amountCents: 48_000, totalAmountCents: 48_000, amountPaidCents: 0, currency: 'USD' });
    const transfer: PayoutTransfer = { state: 'pending', operationId: `${name}-${tag}`, batchId: 'pob_1', destination: 'acct_v' };
    const created = await createPaymentIdempotent(db, {
      workspaceId: ws, uid, amountCents: 48_000, paymentDate: '2026-11-20', cashAccountId: `${ws}_cash`, offsetAccountId: `${ws}_ap`, paymentMethod: 'vendor_payout',
      vendorId: `${ws}_v`, entityName: 'Vendor', allocations: [{ documentId: bill, documentType: 'bill', amountCents: 48_000 }],
    }, transfer.operationId, undefined, { payoutTransferMetadataVersion: 1, payoutTransfer: transfer }) as { paymentId: string };
    const send = () => sendPayoutTransfer(db, stripe, { workspaceId: ws, uid, paymentId: created.paymentId, ...transfer }, 'pro');
    return { bill, paymentId: created.paymentId, send };
  };
  const paid = async (bill: string) => (await readDoc(db)('bills', bill))!.amountPaidCents;

  before(async () => {
    setTestEnv('payout');
    db = (await import('../server/db/firestore')).getDb();
    await insertUser(db, uid, `owner_${tag}@payout.test`);
    await makeWorkspace(db, ws, 'Payout Books', uid, { [uid]: 'owner' });
    await db.collection('integrationConnections').doc(`${ws}_stripe`).set({ id: `${ws}_stripe`, workspaceId: ws, provider: 'stripe', displayName: 'Stripe', externalAccountId: 'acct_workspace', status: 'connected', scopes: [], credentialsEncrypted: null, credentialLastFour: null, tokenExpiresAt: null, syncCursor: null, lastSyncedAt: null, lastError: null, metadata: {}, createdBy: uid, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    await makeAccount(db, `${ws}_cash`, ws, '1010', 'Bank', 'asset', 'Cash');
    await makeAccount(db, `${ws}_ap`, ws, '2010', 'Accounts Payable', 'liability', 'Payables');
  });
  after(() => restoreEnv(savedEnv));

  it('the daily check stores the transfer that went out and opens the bill of the one never sent', async () => {
    const lost = await save('lost');
    const never = await save('never');
    loseAnswer = true;
    await assert.rejects(lost.send(), { code: 'PAYOUT_UNCONFIRMED' });
    loseAnswer = false;
    const later = Date.now() + 2 * 3_600_000;
    const result = await settleUnconfirmedPayouts(db, stripe, later);
    assert.ok(result.sent >= 1 && result.undone >= 1, JSON.stringify(result));
    assert.equal((await readDoc(db)('payments', lost.paymentId))!.referenceNumber, sent[0].id);
    assert.equal(await paid(lost.bill), 48_000);
    assert.equal((await readDoc(db)('payments', never.paymentId))!.status, 'void');
    assert.equal(await paid(never.bill), 0);
  });

  it('voided and sent at the same moment: one of them wins, never both', async () => {
    for (let i = 0; i < 6; i += 1) {
      const payout = await save(`race${i}`);
      const before = sent.length;
      const [sending, voiding] = await Promise.allSettled([payout.send(), voidPayment(db, { workspaceId: ws, uid, paymentId: payout.paymentId })]);
      const went = sent.length - before;
      assert.equal(went, sending.status === 'fulfilled' ? 1 : 0);
      const stored = (await readDoc(db)('payments', payout.paymentId))!;
      if (sending.status === 'rejected') {
        assert.equal((sending.reason as { code?: string }).code, 'PAYOUT_VOIDED');
        assert.equal(voiding.status, 'fulfilled');
        assert.equal(stored.status, 'void');
        assert.equal(await paid(payout.bill), 0);
      } else if (voiding.status === 'rejected') {
        assert.equal((voiding.reason as { status?: number }).status, 409);
        assert.equal(await paid(payout.bill), 48_000);
      } else {
        // voided after the transfer id was stored: a person undoing a payout they can see was sent
        assert.ok(stored.referenceNumber);
      }
    }
  });

  it('the same payout asked twice at the same moment, with the name typed differently, is paid once and never undone', async () => {
    // Stripe's rules for a key: one request at a time, and a repeat must be the same request.
    const byKey = new Map<string, { id: string; params: string }>();
    const busy = new Set<string>();
    const strict = { transfers: {
      create: async (params: Record<string, unknown>, { idempotencyKey: key }: { idempotencyKey: string }) => {
        const refuse = (statusCode: number) => Object.assign(new Error('idempotency'), { type: 'StripeIdempotencyError', statusCode });
        if (busy.has(key)) throw refuse(409);
        busy.add(key);
        await new Promise(resolve => setTimeout(resolve, 15));
        busy.delete(key);
        const known = byKey.get(key);
        if (known && known.params !== JSON.stringify(params)) throw refuse(400);
        if (!known) byKey.set(key, { id: `tr_twice_${byKey.size + 1}`, params: JSON.stringify(params) });
        return { id: byKey.get(key)!.id };
      },
      list: () => (async function* rows() { /* nothing older */ })(),
    } } as unknown as Stripe;
    type Answer = { completed: Array<{ payoutReference: string }>; failed: Array<{ code?: string; message: string }> };
    const vendor = `${ws}_twice`;
    await db.collection('vendors').doc(vendor).set({ id: vendor, workspaceId: ws, name: 'Vendor', stripeConnectAccountId: 'acct_twice' });
    for (let i = 0; i < 6; i += 1) {
      const bill = `${ws}_twice${i}`;
      await db.collection('bills').doc(bill).set({ id: bill, workspaceId: ws, uid, vendorId: vendor, vendorName: 'Vendor', number: `twice${i}`, date: '2026-11-01', dueDate: '2099-01-01', status: 'open', amountCents: 48_000, totalAmountCents: 48_000, amountPaidCents: 0, currency: 'USD' });
      const ask = async (vendorName: string) => {
        let answer: unknown;
        const res = { status() { return this; }, json(body: unknown) { answer = body; return this; } };
        await handlePayoutRun({ user: { uid, aal: 'aal2' }, body: { workspaceId: ws, cashAccountId: `${ws}_cash`, paymentDate: '2026-11-20', payouts: [{
          vendorId: vendor, vendorName, amountCents: 48_000, operationId: `twice${i}-${tag}`, allocations: [{ documentId: bill, documentType: 'bill', amountCents: 48_000 }],
        }] } } as unknown as express.Request, res as unknown as express.Response, { db, stripe: strict });
        return answer as Answer;
      };
      const both = await Promise.all([ask('Vendor'), ask('VENDOR LTD')]);
      assert.ok(both.some(a => a.completed?.length === 1), JSON.stringify(both));
      for (const a of both) for (const f of a.failed) assert.equal(f.code, 'PAYOUT_UNCONFIRMED', f.message);
      const again = await ask('Vendor again');
      assert.equal(again.completed[0]?.payoutReference, `tr_twice_${i + 1}`, JSON.stringify(again));
      assert.equal(byKey.size, i + 1, 'one transfer for each payout');
      const rows = (await db.collection('payments').where('workspaceId', '==', ws).where('vendorId', '==', vendor).get()).docs.map(d => d.data());
      assert.equal(rows.length, i + 1, 'one payment for each payout');
      assert.ok(rows.every(row => row.status !== 'void' && row.referenceNumber));
      assert.equal(await paid(bill), 48_000);
    }
  });
});
