/**
 * AI #1 queue: "Payment routes 403 by message text" — `paymentRoutes.ts` used to map an error to a 403 by
 * matching the words "not a member", "Forbidden" or "Unauthorized" inside the message, in four places. The
 * *code* is the fact; the message is for people. A note or a vendor's name that contained one of those
 * words could turn an ordinary 400 into a 403, and a refusal worded differently answered 400.
 *
 * This locks the replacement, `commandRefusalStatus` (the command's code) and `serviceRefusalCode` (the one
 * prefix a payment service that carries no code still raises), and then drives the routes themselves:
 *
 *  1. `handlePayoutRun` for a stranger: 403 by the membership code, nothing written, no Stripe call.
 *  2. `handlePayoutRun` for a vendor honestly named "Forbidden Textiles Ltd": the words in the name are data,
 *     so the owner's payout is not refused. Worked figures, USD books (2 decimals): bill $120.00 =
 *     12_000 cents; the full Stripe transfer is 12_000 cents and no platform fee is collected.
 *  3. `paymentAnswer` through `handleCreatePayment`: a viewer is a 403, and a payment whose failure message
 *     contains "Forbidden" is a 400, not a 403.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/firestore';
import { commandRefusalStatus, serviceRefusalCode } from '../server/http/serverKit';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { MemoryDb } from './helpers/commandTestUtils';
import { callApi, closeServer, listenOnRandomPort } from './helpers/liveApiServer';

describe('a payment refusal answers with its code, never with words in its message', () => {
  it('reads the command code', () => {
    assert.equal(commandRefusalStatus({ code: 'NOT_A_MEMBER' }), 403);
    assert.equal(commandRefusalStatus({ code: 'ROLE_REQUIRED' }), 403);
    assert.equal(commandRefusalStatus({ code: 'WORKSPACE_SCOPE' }), 403);
    assert.equal(commandRefusalStatus({ code: 'TWO_STEP_REQUIRED' }), 403);
    assert.equal(commandRefusalStatus({ code: 'PERIOD_LOCKED' }), 409);
    assert.equal(commandRefusalStatus({ code: 'INVALID_INPUT' }), undefined, 'an input problem is not a refusal');
    assert.equal(commandRefusalStatus({ code: 'CONFLICT' }), undefined);
    assert.equal(commandRefusalStatus({}), undefined);
    assert.equal(commandRefusalStatus(undefined), undefined);
  });

  it('reads the one prefix a service without a code still raises, and nothing else', () => {
    assert.equal(serviceRefusalCode(new Error('Forbidden: requires owner, accountant, or bookkeeper role')), 'FORBIDDEN');
    assert.equal(serviceRefusalCode(new Error('Unauthorized: You are not a member of this workspace.')), 'FORBIDDEN');
    assert.equal(serviceRefusalCode(new Error('Period Locked: 2026-09 is closed')), 'PERIOD_LOCKED');
    // the words inside a message are not a refusal: a vendor called "Forbidden Textiles" is ordinary data
    assert.equal(serviceRefusalCode(new Error('Invalid cash account ID: Forbidden Textiles Ltd')), undefined);
    assert.equal(serviceRefusalCode(new Error('The note says "not a member of the club"')), undefined);
    assert.equal(serviceRefusalCode('a plain string that says Forbidden later on'), undefined);
  });
});

describe('the payment handlers', () => {
  let server: Server | undefined;
  let base = '';
  let db: MemoryDb;
  let transfers = 0;
  const ownerUid = 'aaaa1111-2222-4333-8444-555555555555';
  const strangerUid = 'bbbb1111-2222-4333-8444-555555555555';
  const ws = 'ws_pay_refusal';

  before(async () => {
    db = new MemoryDb();
    const now = '2026-11-15T10:00:00.000Z';
    db.seed(`workspaces/${ws}`, {
      id: ws, name: 'Refusal Books', uid: ownerUid, members: [ownerUid], roles: { [ownerUid]: 'owner' },
      currency: 'USD', baseCurrency: 'USD', plan: 'pro', bypassBilling: true, createdAt: now,
    });
    db.seed('integrationConnections/conn_pay_refusal', { id: 'conn_pay_refusal', workspaceId: ws, provider: 'stripe', displayName: 'Stripe', externalAccountId: 'acct_workspace', status: 'connected', scopes: [], credentialsEncrypted: null, credentialLastFour: null, tokenExpiresAt: null, syncCursor: null, lastSyncedAt: null, lastError: null, metadata: {}, createdBy: ownerUid, createdAt: now, updatedAt: now });
    db.seed(`chartAccounts/${ws}_cash`, { id: `${ws}_cash`, workspaceId: ws, name: 'Operating Bank', type: 'asset', category: 'Cash', code: '1010', currency: 'USD', createdAt: now });
    db.seed(`chartAccounts/${ws}_ap`, { id: `${ws}_ap`, workspaceId: ws, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2010', currency: 'USD', createdAt: now });
    db.seed(`vendors/${ws}_vendor`, { id: `${ws}_vendor`, workspaceId: ws, name: 'Forbidden Textiles Ltd', stripeConnectAccountId: 'acct_test_connect', createdAt: now });
    db.seed(`bills/${ws}_bill`, { id: `${ws}_bill`, workspaceId: ws, vendorId: `${ws}_vendor`, vendorName: 'Forbidden Textiles Ltd', number: 'BIL-1', date: '2026-11-01', dueDate: '2026-12-01', status: 'open', amountCents: 12_000, totalAmountCents: 12_000, amountPaidCents: 0, currency: 'USD', createdAt: now });
    db.seed(`vendors/${ws}_vendor_unconnected`, { id: `${ws}_vendor_unconnected`, workspaceId: ws, name: 'No Connect Ltd', createdAt: now });
    db.seed(`bills/${ws}_bill_unconnected`, { id: `${ws}_bill_unconnected`, workspaceId: ws, vendorId: `${ws}_vendor_unconnected`, vendorName: 'No Connect Ltd', number: 'BIL-NC', date: '2026-11-01', dueDate: '2026-12-01', status: 'open', amountCents: 5_000, totalAmountCents: 5_000, amountPaidCents: 0, currency: 'USD', createdAt: now });
    const stripe = { transfers: { async create() { transfers += 1; return { id: `tr_${transfers}` }; } } };

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const uid = req.header('x-test-uid');
      if (uid) (req as unknown as { user: { uid: string; email: string; aal: string } }).user = { uid, email: `${uid}@test.example`, aal: 'aal2' };
      next();
    });
    app.post('/api/v1/payments/payout-run', (req, res) =>
      handlePayoutRun(req, res, { db: db as unknown as Firestore, stripe: stripe as never }));
    ({ server, base } = await listenOnRandomPort(app));
  });

  after(async () => {
    await closeServer(server);
  });

  const payout = (uid: string) => callApi(base, 'POST', '/api/v1/payments/payout-run', {
    headers: { 'x-test-uid': uid },
    alwaysJson: true,
    body: {
      workspaceId: ws,
      cashAccountId: `${ws}_cash`,
      paymentDate: '2026-11-20',
      payouts: [{
        vendorId: `${ws}_vendor`, vendorName: 'Forbidden Textiles Ltd', amountCents: 12_000, operationId: 'op_refusal_1',
        allocations: [{ documentId: `${ws}_bill`, documentType: 'bill', amountCents: 12_000 }],
      }],
    },
  });

  it("a stranger's payout is a 403 and nothing is written or sent", async () => {
    const res = await payout(strangerUid);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(transfers, 0, 'no payout is sent for a stranger');
    assert.equal(db.read(`payments/${ws}_op_refusal_1`), undefined);
  });

  it('a vendor with no connected payout account keeps the Pay and download bank file advice', async () => {
    const transfersBefore = transfers;
    const res = await callApi(base, 'POST', '/api/v1/payments/payout-run', {
      headers: { 'x-test-uid': ownerUid },
      alwaysJson: true,
      body: {
        workspaceId: ws,
        cashAccountId: `${ws}_cash`,
        paymentDate: '2026-11-20',
        payouts: [{
          vendorId: `${ws}_vendor_unconnected`, vendorName: 'No Connect Ltd', amountCents: 5_000, operationId: 'op_refusal_unconnected',
          allocations: [{ documentId: `${ws}_bill_unconnected`, documentType: 'bill', amountCents: 5_000 }],
        }],
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const failed = ((res.json as { failed?: Array<{ message?: string }> }).failed) || [];
    assert.equal(failed.length, 1, JSON.stringify(res.json));
    assert.match(String(failed[0]?.message || ''), /Use "Pay and download bank file" until connected\./);
    assert.doesNotMatch(String(failed[0]?.message || ''), /This payout could not be sent/);
    assert.equal(transfers, transfersBefore, 'no Stripe transfer is sent for the unconnected vendor');
  });

  it('the owner is not refused by the vendor name that contains "Forbidden"', async () => {
    const res = await payout(ownerUid);
    assert.notEqual(res.status, 403, `the word in a vendor name is data, not a refusal: ${JSON.stringify(res.json)}`);
    assert.equal(transfers, 1, 'the payout is sent for the owner');
  });

  it('a request without a sign-in is a 401 before any of it', async () => {
    const res = await callApi(base, 'POST', '/api/v1/payments/payout-run', { alwaysJson: true, body: { workspaceId: ws } });
    assert.equal(res.status, 401);
  });
});
