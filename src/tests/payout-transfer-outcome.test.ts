/**
 * #1513 LB-01 and LB-02: a vendor payout saves the payment first and sends the bank transfer second.
 * - Refused by the processor: nothing was sent, so the payment is voided and the bill is open again.
 * - No answer: the money may have gone, so the payment stays, cannot be voided yet, and asking again cannot pay twice.
 * - Voided: running the payout again sends nothing.
 * Figures: one bill of 48,000 minor units, one posting of 48,000, one reversal of 48,000.
 */
import assert from 'node:assert/strict';
import type express from 'express';
import test from 'node:test';
import type { Firestore } from '../server/db/firestore';
import { handlePayoutRun } from '../server/routes/paymentRoutes';
import { settleUnconfirmedPayouts, unrecordedPayouts, type PayoutTransfer } from '../server/services/payoutTransferService';
import { voidPayment } from '../server/services/paymentVoidService';
import type { Stripe } from '../server/services/stripeService';
import { MemoryDb } from './helpers/commandTestUtils';

const WS = 'ws_payout_outcome';
const UID = 'owner-1';
const AMOUNT = 48_000;
const HOUR = 3_600_000;
const refusal = (statusCode = 400, type = 'StripeInvalidRequestError') => Object.assign(new Error('Insufficient funds'), { type, statusCode });
const silence = () => Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' });

/** A processor that remembers what it accepted, by key, the way Stripe does. */
class Processor {
  sent: Array<{ id: string; key: string; params: Record<string, unknown>; created: number }> = [];
  calls = 0;
  /** what the next calls do: an error before anything is sent, `lost` (sent, the answer is lost), or nothing: it works */
  next: Array<Error | 'lost' | undefined> = [];
  listError?: Error;
  forgetKeys = false;
  /** set after the processor account is switched: the vendor's bank account is no longer visible */
  accountError?: Error;
  beforeAnswer?: () => Promise<void>;
  stripe = { transfers: {
    create: async (params: Record<string, unknown>, options: { idempotencyKey: string; stripeAccount?: string }) => {
      this.calls++;
      const step = this.next.shift();
      await this.beforeAnswer?.();
      if (step instanceof Error) throw step;
      let row = this.forgetKeys ? undefined : this.sent.find(s => s.key === options.idempotencyKey);
      if (row) assert.deepEqual(params, row.params, 'a repeated key must repeat the same request');
      else { row = { id: `tr_${this.sent.length + 1}`, key: options.idempotencyKey, params, created: Date.now() }; this.sent.push(row); }
      if (step === 'lost') throw silence();
      return { id: row.id };
    },
    list: (query: { destination: string }) => {
      const { listError, sent } = this;
      return (async function* rows() {
        if (listError) throw listError;
        for (const s of sent) if (s.params.destination === query.destination) yield { id: s.id, metadata: s.params.metadata };
      })();
    },
  }, accounts: { retrieve: async (id: string) => { if (this.accountError) throw this.accountError; return { id }; } } } as unknown as Stripe;
}

function books(currency = 'USD') {
  const db = new MemoryDb();
  const at = '2026-11-15T10:00:00.000Z';
  db.seed(`workspaces/${WS}`, { id: WS, uid: UID, members: [UID], roles: { [UID]: 'owner' }, currency, baseCurrency: currency, plan: 'pro', bypassBilling: true, createdAt: at });
  db.seed('integrationConnections/conn_stripe_payout', { id: 'conn_stripe_payout', workspaceId: WS, provider: 'stripe', displayName: 'Stripe', externalAccountId: 'acct_workspace', status: 'connected', scopes: [], credentialsEncrypted: null, credentialLastFour: null, tokenExpiresAt: null, syncCursor: null, lastSyncedAt: null, lastError: null, metadata: {}, createdBy: UID, createdAt: at, updatedAt: at });
  db.seed('chartAccounts/cash', { id: 'cash', workspaceId: WS, name: 'Bank', type: 'asset', category: 'Cash', code: '1010', currency, status: 'active', isActive: true });
  db.seed('chartAccounts/ap', { id: 'ap', workspaceId: WS, name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2010', currency, status: 'active', isActive: true });
  for (const v of ['v1', 'v2']) {
    db.seed(`vendors/${v}`, { id: v, workspaceId: WS, name: `Vendor ${v}`, stripeConnectAccountId: `acct_${v}` });
    db.seed(`bills/bill_${v}`, { id: `bill_${v}`, workspaceId: WS, vendorId: v, vendorName: `Vendor ${v}`, number: v, date: '2026-11-01', dueDate: '2099-12-01', status: 'open', amountCents: AMOUNT, totalAmountCents: AMOUNT, amountPaidCents: 0, currency });
  }
  return db;
}

type Answer = {
  completed: Array<{ vendorId: string; payoutReference: string }>;
  failed: Array<{ vendorId: string; code?: string; message: string }>;
  status: string;
  httpStatus: number;
};
async function run(db: MemoryDb, processor: { stripe: Stripe }, items: Array<[vendor: string, operationId: string]>, user: { uid: string; aal?: string } = { uid: UID, aal: 'aal2' }, amount = AMOUNT): Promise<Answer> {
  let answer: unknown;
  let httpStatus = 200;
  const res = { status(code: number) { httpStatus = code; return this; }, json(body: unknown) { answer = body; return this; } };
  await handlePayoutRun({
    user, body: { workspaceId: WS, cashAccountId: 'cash', paymentDate: '2026-11-20', payouts: items.map(([v, operationId]) => ({
      vendorId: v, vendorName: `Vendor ${v}`, amountCents: amount, operationId, allocations: [{ documentId: `bill_${v}`, documentType: 'bill', amountCents: amount }],
    })) },
  } as unknown as express.Request, res as unknown as express.Response, { db: db as unknown as Firestore, stripe: processor.stripe });
  return { ...(answer as Omit<Answer, 'httpStatus'>), httpStatus };
}
const live = (db: MemoryDb) => db as unknown as Firestore;
const payments = (db: MemoryDb) => db.entries('payments').map(p => p.data as Record<string, unknown> & { payoutTransfer: PayoutTransfer });
const payoutAudits = (db: MemoryDb) => db.entries('auditLogs').map(entry => entry.data as { action?: string; entityId?: string; details?: Record<string, unknown> }).filter(row => row.action === 'VENDOR_PAYOUT_PAYMENT_EXECUTED');
const paid = (db: MemoryDb, v = 'v1') => db.read(`bills/bill_${v}`)!.amountPaidCents;
/** What the payout left in accounts payable: 48,000 while paid, 0 once undone. */
const payable = (db: MemoryDb) => db.entries('transactions').flatMap(t => (t.data.lines as Array<{ accountId: string; amountCents: number }>)).filter(l => l.accountId === 'ap').reduce((n, l) => n + l.amountCents, 0);
const age = (db: MemoryDb, hours: number) => {
  for (const { id, data } of db.entries('payments')) {
    const back = new Date(Date.now() - hours * HOUR).toISOString();
    const transfer = data.payoutTransfer as PayoutTransfer;
    db.seed(`payments/${id}`, { ...data, createdAt: back, payoutTransfer: { ...transfer, ...(transfer.lastAttemptAt ? { firstAttemptAt: back, lastAttemptAt: back } : {}) } });
  }
};

// Stripe takes forints and króna in hundredths: 48,000 are sent as 4,800,000 and booked as 48,000
for (const [currency, sent] of [['USD', AMOUNT], ['JPY', AMOUNT], ['KWD', AMOUNT], ['HUF', AMOUNT * 100], ['ISK', AMOUNT * 100]] as const) {
  test(`a refused transfer leaves nothing paid, and a new payout pays the bill once (${currency})`, async () => {
    const db = books(currency); const bank = new Processor(); bank.next = [refusal()];
    const first = await run(db, bank, [['v1', 'op-1'], ['v2', 'op-2']]);
    assert.deepEqual(first.failed.map(f => [f.vendorId, f.code]), [['v1', 'PAYOUT_REFUSED']]);
    assert.deepEqual(first.completed.map(c => c.vendorId), ['v2'], 'one refusal does not stop the others');
    assert.equal(paid(db), 0); assert.equal(paid(db, 'v2'), AMOUNT);
    assert.equal(payable(db), AMOUNT, 'only the second vendor is paid in the books');
    assert.equal((await run(db, bank, [['v1', 'op-3']])).completed.length, 1);
    assert.equal(paid(db), AMOUNT); assert.equal(payable(db), 2 * AMOUNT);
    assert.deepEqual(bank.sent.map(s => [s.params.amount, s.params.currency]), Array(2).fill([sent, currency.toLowerCase()]));
  });
}

test('a KWD payout with a non-zero last fils digit is refused before anything is sent', async () => {
  const db = books('KWD');
  for (const id of ['v1', 'v2']) {
    db.seed(`bills/bill_${id}`, { ...db.read(`bills/bill_${id}`)!, amountCents: 48_001, totalAmountCents: 48_001 });
  }
  const bank = new Processor();
  const answer = await run(db, bank, [['v1', 'kwd-bad']], { uid: UID, aal: 'aal2' }, 48_001);
  assert.equal(answer.failed.length, 1);
  assert.equal(answer.failed[0].code, 'PAYOUT_REFUSED');
  assert.equal(bank.sent.length, 0, 'no processor transfer is created for an amount Stripe cannot take');
  assert.equal(paid(db), 0);
});

test('payout batch responses distinguish completed, partial, refused, and unconfirmed outcomes', async () => {
  const completedDb = books(); const completedBank = new Processor();
  const completed = await run(completedDb, completedBank, [['v1', 'status-ok-1'], ['v2', 'status-ok-2']]);
  assert.equal(completed.httpStatus, 200);
  assert.equal(completed.status, 'success');

  const partialDb = books(); const partialBank = new Processor(); partialBank.next = [refusal()];
  const partial = await run(partialDb, partialBank, [['v1', 'status-part-1'], ['v2', 'status-part-2']]);
  assert.equal(partial.httpStatus, 207);
  assert.equal(partial.status, 'partial');
  assert.equal(partial.completed.length, 1);
  assert.equal(partial.failed.length, 1);

  const refusedDb = books(); const refusedBank = new Processor(); refusedBank.next = [refusal(), refusal()];
  const refused = await run(refusedDb, refusedBank, [['v1', 'status-no-1'], ['v2', 'status-no-2']]);
  assert.equal(refused.httpStatus, 422);
  assert.equal(refused.status, 'error');
  assert.equal(refused.completed.length, 0);

  const uncertainDb = books(); const uncertainBank = new Processor(); uncertainBank.next = [silence()];
  const uncertain = await run(uncertainDb, uncertainBank, [['v1', 'status-unknown-1']]);
  assert.equal(uncertain.httpStatus, 502);
  assert.equal(uncertain.status, 'error');
  assert.equal(uncertain.failed[0].code, 'PAYOUT_UNCONFIRMED');
});

test('a definitely voided payout is a 409 rather than a successful empty batch', async () => {
  const db = books(); const bank = new Processor(); bank.next = [refusal()];
  await run(db, bank, [['v1', 'status-void-1']]);
  const again = await run(db, bank, [['v1', 'status-void-1']]);
  assert.equal(again.failed[0].code, 'PAYOUT_VOIDED');
  assert.equal(again.httpStatus, 409);
  assert.equal(again.status, 'error');
  assert.equal(again.completed.length, 0);
});

test('a vendor payout uses the workspace connected account balance and is refused without one', async () => {
  const db = books(); const bank = new Processor();
  const seen: Array<{ idempotencyKey?: string; stripeAccount?: string }> = [];
  const stripe = { transfers: {
    create: async (_params: Record<string, unknown>, options: { idempotencyKey: string; stripeAccount?: string }) => {
      seen.push(options);
      return { id: `tr_${seen.length}` };
    },
    list: bank.stripe.transfers.list,
  } } as unknown as Stripe;
  let answer: unknown;
  const res = { status() { return this; }, json(body: unknown) { answer = body; return this; } };
  await handlePayoutRun({
    user: { uid: UID, aal: 'aal2' },
    body: { workspaceId: WS, cashAccountId: 'cash', paymentDate: '2026-11-20', payouts: [{ vendorId: 'v1', vendorName: 'Vendor v1', amountCents: AMOUNT, operationId: 'funded-op', allocations: [{ documentId: 'bill_v1', documentType: 'bill', amountCents: AMOUNT }] }] },
  } as unknown as express.Request, res as unknown as express.Response, { db: db as unknown as Firestore, stripe });
  assert.equal((answer as { completed: unknown[] }).completed.length, 1);
  assert.equal(seen[0].stripeAccount, 'acct_workspace', 'the transfer is drawn from the workspace connected account');

  const noConnection = books();
  noConnection.seed('integrationConnections/conn_stripe_payout', { ...noConnection.read('integrationConnections/conn_stripe_payout')!, status: 'disconnected' });
  const blockedBank = new Processor();
  let blocked: unknown;
  await handlePayoutRun({
    user: { uid: UID, aal: 'aal2' },
    body: { workspaceId: WS, cashAccountId: 'cash', paymentDate: '2026-11-20', payouts: [{ vendorId: 'v1', vendorName: 'Vendor v1', amountCents: AMOUNT, operationId: 'unfunded-op', allocations: [{ documentId: 'bill_v1', documentType: 'bill', amountCents: AMOUNT }] }] },
  } as unknown as express.Request, { status() { return this; }, json(body: unknown) { blocked = body; return this; } } as unknown as express.Response, { db: noConnection as unknown as Firestore, stripe: blockedBank.stripe });
  assert.equal((blocked as { failed: Array<{ code?: string }> }).failed[0].code, 'PAYOUT_REFUSED');
  assert.equal(blockedBank.calls, 0, 'no platform-balance transfer is attempted');
});

test('payout-run requires fresh two-step verification for owner and accountant, and refuses API keys', async () => {
  const db = books(); const bank = new Processor();
  const ws = db.read(`workspaces/${WS}`)!;
  db.seed(`workspaces/${WS}`, {
    ...ws, members: [UID, 'accountant-1'], roles: { [UID]: 'owner', 'accountant-1': 'accountant' },
  });
  for (const [label, user] of [
    ['owner without aal2', { uid: UID, aal: 'aal1' }],
    ['accountant without aal2', { uid: 'accountant-1', aal: 'aal1' }],
    ['owner API key', { uid: UID, aal: 'aal2', developerWorkspaceId: WS }],
    ['accountant API key', { uid: 'accountant-1', aal: 'aal2', developerWorkspaceId: WS, usedApiKeyId: 'key-1' }],
  ] as const) {
    let status = 200; let body: unknown;
    await handlePayoutRun({
      user, body: { workspaceId: WS, cashAccountId: 'cash', paymentDate: '2026-11-20', payouts: [{ vendorId: 'v1', vendorName: 'Vendor v1', amountCents: AMOUNT, operationId: `blocked-${label}`, allocations: [{ documentId: 'bill_v1', documentType: 'bill', amountCents: AMOUNT }] }] },
    } as unknown as express.Request, { status(code: number) { status = code; return this; }, json(value: unknown) { body = value; return this; } } as unknown as express.Response, { db: db as unknown as Firestore, stripe: bank.stripe });
    assert.equal(status, 403, label);
    assert.equal((body as { code?: string }).code, 'TWO_STEP_REQUIRED', label);
  }
  assert.equal(bank.calls, 0);
  assert.equal(db.entries('payments').length, 0);
});

test('payout-run allows an accountant with two-step sign-in', async () => {
  const db = books(); const bank = new Processor();
  const ws = db.read(`workspaces/${WS}`)!;
  db.seed(`workspaces/${WS}`, {
    ...ws, members: [UID, 'accountant-1'], roles: { [UID]: 'owner', 'accountant-1': 'accountant' },
  });
  const answer = await run(db, bank, [['v1', 'accountant-op']], { uid: 'accountant-1', aal: 'aal2' });
  assert.equal(answer.httpStatus, 200);
  assert.equal(answer.completed.length, 1);
  assert.equal(bank.calls, 1, 'the accountant sends the transfer');
  assert.equal(payments(db).length, 1, 'the accountant records the payment');
});

test('payout-run refuses a bookkeeper, a viewer, and a platform admin who is not a member even with two-step sign-in', async () => {
  for (const [label, user, expectedCode] of [
    ['bookkeeper', { uid: 'bookkeeper-1', aal: 'aal2' }, 'ROLE_REQUIRED'],
    ['viewer', { uid: 'viewer-1', aal: 'aal2' }, 'ROLE_REQUIRED'],
    ['platform admin', { uid: 'admin-1', aal: 'aal2', admin: true, platformAdminDirectoryChecked: true }, undefined],
  ] as const) {
    const db = books(); const bank = new Processor();
    const ws = db.read(`workspaces/${WS}`)!;
    const inWorkspace = label !== 'platform admin';
    db.seed(`workspaces/${WS}`, {
      ...ws, members: inWorkspace ? [UID, user.uid] : [UID],
      roles: inWorkspace ? { [UID]: 'owner', [user.uid]: label === 'bookkeeper' ? 'bookkeeper' : 'viewer' } : { [UID]: 'owner' },
    });
    let status = 200; let body: unknown;
    await handlePayoutRun({
      user,
      body: { workspaceId: WS, cashAccountId: 'cash', paymentDate: '2026-11-20', payouts: [{ vendorId: 'v1', vendorName: 'Vendor v1', amountCents: AMOUNT, operationId: `blocked-${label}`, allocations: [{ documentId: 'bill_v1', documentType: 'bill', amountCents: AMOUNT }] }] },
    } as unknown as express.Request, { status(code: number) { status = code; return this; }, json(value: unknown) { body = value; return this; } } as unknown as express.Response, { db: db as unknown as Firestore, stripe: bank.stripe });
    assert.equal(status, 403, label);
    if (expectedCode) assert.equal((body as { code?: string }).code, expectedCode, label);
    assert.equal(bank.calls, 0, `${label} sends no transfer`);
    assert.equal(db.entries('payments').length, 0, `${label} writes no payment`);
  }
});

test('each completed vendor payout writes its own audit row once, including through settlement', async () => {
  const db = books(); const bank = new Processor();
  const result = await run(db, bank, [['v1', 'op-a'], ['v2', 'op-b']]);
  assert.equal(result.completed.length, 2);
  const rows = payoutAudits(db);
  assert.equal(rows.length, 2, 'one row per sent payment');
  const byVendor = Object.fromEntries(rows.map(row => [row.details?.vendorId, row]));
  const completed = Object.fromEntries(result.completed.map(item => [item.vendorId, item]));
  for (const vendor of ['v1', 'v2']) {
    const payment = payments(db).find(p => p.vendorId === vendor)!;
    assert.equal(byVendor[vendor]?.entityId, payment.id);
    assert.equal(byVendor[vendor]?.details?.paymentId, payment.id);
    assert.equal(byVendor[vendor]?.details?.amountCents, AMOUNT);
    assert.equal(byVendor[vendor]?.details?.payoutReference, completed[vendor].payoutReference);
    assert.equal(typeof byVendor[vendor]?.details?.payoutBatchId, 'string');
  }
  // A repeated request replays the stored payment without writing a second per-payment row.
  assert.equal((await run(db, bank, [['v1', 'op-a'], ['v2', 'op-b']])).completed.length, 2);
  assert.equal(payoutAudits(db).length, 2, 'replays add no per-payment audit row');
});

test('a missing target in a later payout refuses the whole batch before any write or transfer', async () => {
  const missingVendorDb = books();
  const missingVendorBank = new Processor();
  const missingVendor = await run(missingVendorDb, missingVendorBank, [
    ['v1', 'missing-vendor-first'],
    ['missing-vendor', 'missing-vendor-second'],
  ]);
  assert.equal(missingVendor.httpStatus, 404, JSON.stringify(missingVendor));
  assert.equal(missingVendorDb.entries('payments').length, 0);
  assert.equal(missingVendorBank.calls, 0);
  assert.equal(paid(missingVendorDb), 0);

  const missingBillDb = books();
  const missingBillBank = new Processor();
  await missingBillDb.collection('bills').doc('bill_v2').delete();
  const missingBill = await run(missingBillDb, missingBillBank, [
    ['v1', 'missing-bill-first'],
    ['v2', 'missing-bill-second'],
  ]);
  assert.equal(missingBill.httpStatus, 404, JSON.stringify(missingBill));
  assert.equal(missingBillDb.entries('payments').length, 0);
  assert.equal(missingBillBank.calls, 0);
  assert.equal(paid(missingBillDb), 0);
});

test('LB-02: a payout whose payment was voided sends nothing when it is run again', async () => {
  const db = books(); const bank = new Processor(); bank.next = [refusal()];
  await run(db, bank, [['v1', 'op-1']]);
  const calls = bank.calls;
  const again = await run(db, bank, [['v1', 'op-1']]);
  assert.equal(again.failed[0].code, 'PAYOUT_VOIDED');
  assert.equal(bank.calls, calls); assert.equal(bank.sent.length, 0); assert.equal(paid(db), 0);
});

test('a payout voided while the bank had not answered never claims that nothing was sent', async () => {
  const db = books(); const bank = new Processor(); bank.next = ['lost'];
  await run(db, bank, [['v1', 'op-1']]);
  age(db, 49);
  await voidPayment(live(db), { workspaceId: WS, uid: UID, paymentId: String(payments(db)[0].id) });
  const again = await run(db, bank, [['v1', 'op-1']]);
  assert.equal(again.failed[0].code, 'PAYOUT_VOIDED_UNKNOWN');
  assert.match(again.failed[0].message, /Check the payment processor/);
  assert.equal(bank.sent.length, 1);
});

test('the daily check undoes a payout even after the person who made it lost access', async () => {
  const db = books(); const bank = new Processor(); bank.next = [silence()];
  await run(db, bank, [['v1', 'op-1']]);
  age(db, 2);
  const [made] = db.entries('payments');
  db.seed(`payments/${made.id}`, { ...made.data, uid: 'left-the-company' });
  assert.deepEqual(await settleUnconfirmedPayouts(live(db), bank.stripe), { sent: 0, undone: 1, left: 0 });
  assert.equal(paid(db), 0);
});

test('no answer: the bill stays paid, voiding waits, and asking again finds the one transfer', async () => {
  const db = books(); const bank = new Processor(); bank.next = [undefined, 'lost'];
  const first = await run(db, bank, [['v2', 'op-2'], ['v1', 'op-1']]);
  assert.equal(first.failed[0].code, 'PAYOUT_UNCONFIRMED');
  assert.equal(paid(db), AMOUNT);
  const waiting = payments(db).find(p => p.vendorId === 'v1')!;
  await assert.rejects(voidPayment(live(db), { workspaceId: WS, uid: UID, paymentId: String(waiting.id) }), { status: 409 });
  // asked again on its own, and after the vendor's payout account changed: still the request the bank already has
  db.seed('vendors/v1', { ...db.read('vendors/v1')!, stripeConnectAccountId: 'acct_changed' });
  assert.equal((await run(db, bank, [['v1', 'op-1']])).completed[0].payoutReference, 'tr_2');
  assert.equal(bank.sent.length, 2); assert.equal(payments(db).length, 2); assert.equal(payable(db), 2 * AMOUNT);
});

for (const [name, error] of [['rate limited', refusal(429, 'StripeRateLimitError')], ['same key still running', refusal(409, 'StripeIdempotencyError')], ['key used for another request', refusal(400, 'StripeIdempotencyError')], ['server error', refusal(500, 'StripeAPIError')]] as const) {
  test(`${name} is not a refusal: the payment is kept`, async () => {
    const db = books(); const bank = new Processor(); bank.next = [error];
    assert.equal((await run(db, bank, [['v1', 'op-1']])).failed[0].code, 'PAYOUT_UNCONFIRMED');
    assert.equal(paid(db), AMOUNT);
  });
}

test('a refusal after an unanswered try does not undo a transfer that went out', async () => {
  const db = books(); const bank = new Processor(); bank.next = ['lost', refusal(401, 'StripeAuthenticationError')];
  await run(db, bank, [['v1', 'op-1']]);
  assert.equal((await run(db, bank, [['v1', 'op-1']])).completed[0].payoutReference, 'tr_1');
  assert.equal(paid(db), AMOUNT);
});

test('a refusal after an unanswered try, when the lookup fails too, stays unconfirmed', async () => {
  const db = books(); const bank = new Processor(); bank.next = ['lost', refusal(401, 'StripeAuthenticationError')];
  await run(db, bank, [['v1', 'op-1']]);
  bank.listError = new Error('no access');
  assert.equal((await run(db, bank, [['v1', 'op-1']])).failed[0].code, 'PAYOUT_UNCONFIRMED');
  assert.equal(paid(db), AMOUNT);
});

test('a refusal after an unanswered try, when the lookup finds no transfer yet, keeps the payment until reconciliation', async () => {
  const db = books(); const bank = new Processor(); bank.next = ['lost', refusal(401, 'StripeAuthenticationError')];
  await run(db, bank, [['v1', 'op-1']]);
  // The earlier request is still in flight, so the bank does not list its transfer yet.
  bank.sent.length = 0;
  const retry = await run(db, bank, [['v1', 'op-1']]);
  assert.equal(retry.failed[0].code, 'PAYOUT_UNCONFIRMED');
  assert.equal(paid(db), AMOUNT, 'an empty lookup does not prove the earlier try sent nothing');
  assert.equal(payments(db)[0].payoutTransfer?.state, 'sending');
});

test('a day later the bank may have forgotten the key: the transfer is looked up, not sent again', async () => {
  const db = books(); const bank = new Processor(); bank.next = ['lost'];
  await run(db, bank, [['v1', 'op-1']]);
  age(db, 30); bank.forgetKeys = true;
  assert.equal((await run(db, bank, [['v1', 'op-1']])).completed[0].payoutReference, 'tr_1');
  assert.equal(bank.calls, 1); assert.equal(bank.sent.length, 1);
});

test('voiding while the transfer is being sent is refused', async () => {
  const db = books(); const bank = new Processor(); let voided: unknown;
  bank.beforeAnswer = async () => { voided = await voidPayment(live(db), { workspaceId: WS, uid: UID, paymentId: String(payments(db)[0].id) }).catch(e => (e as { status: number }).status); };
  assert.equal((await run(db, bank, [['v1', 'op-1']])).completed.length, 1);
  assert.equal(voided, 409); assert.equal(paid(db), AMOUNT);
});

test('the daily check stores a transfer that went out, undoes one that did not, and leaves a fresh one alone', async () => {
  const db = books(); const bank = new Processor(); bank.next = ['lost', silence()];
  await run(db, bank, [['v1', 'op-1'], ['v2', 'op-2']]);
  assert.deepEqual(await settleUnconfirmedPayouts(live(db), bank.stripe), { sent: 0, undone: 0, left: 0 });
  age(db, 5);
  assert.deepEqual(await settleUnconfirmedPayouts(live(db), bank.stripe), { sent: 1, undone: 1, left: 0 });
  assert.equal(payments(db).find(p => p.vendorId === 'v1')!.referenceNumber, 'tr_1');
  assert.equal(paid(db), AMOUNT); assert.equal(paid(db, 'v2'), 0); assert.equal(payable(db), AMOUNT);
  assert.equal(payoutAudits(db).filter(row => row.details?.vendorId === 'v1').length, 1, 'settlement writes the per-payment audit once');
  assert.deepEqual(await settleUnconfirmedPayouts(live(db), bank.stripe), { sent: 0, undone: 0, left: 0 }, 'a second run has nothing to do');
  assert.equal(payoutAudits(db).filter(row => row.details?.vendorId === 'v1').length, 1, 'a second settlement adds no audit row');
  assert.equal((await run(db, bank, [['v2', 'op-2']])).failed[0].code, 'PAYOUT_VOIDED');
});

test('the daily check undoes nothing when the bank cannot be asked', async () => {
  const db = books(); const bank = new Processor(); bank.next = ['lost'];
  await run(db, bank, [['v1', 'op-1']]);
  age(db, 5); bank.listError = silence();
  assert.deepEqual(await settleUnconfirmedPayouts(live(db), bank.stripe), { sent: 0, undone: 0, left: 1 });
  assert.equal(paid(db), AMOUNT);
});

test('LB-36: after the processor account is switched, nothing is undone on an empty search', async () => {
  const db = books(); const bank = new Processor(); bank.next = [silence()];
  await run(db, bank, [['v1', 'op-1']]);
  age(db, 5); bank.accountError = refusal(403, 'StripePermissionError');
  assert.deepEqual(await settleUnconfirmedPayouts(live(db), bank.stripe), { sent: 0, undone: 0, left: 1 });
  bank.next = [refusal(403, 'StripePermissionError')];
  assert.equal((await run(db, bank, [['v1', 'op-1']])).failed[0].code, 'PAYOUT_UNCONFIRMED', 'a retry on the wrong account undoes nothing either');
  assert.equal(paid(db), AMOUNT);
});

test('LB-36: a payout saved with no transfer state is reported, not ignored and not undone', async () => {
  const db = books(); const bank = new Processor();
  await run(db, bank, [['v1', 'op-1']]);
  const [{ id, data }] = db.entries('payments');
  const { payoutTransfer: _t, ...old } = data as Record<string, unknown>;
  db.seed(`payments/${id}`, { ...old, referenceNumber: '', reference: '', memo: 'Processor ACH payout (pob_old)', createdAt: '2026-11-01T00:00:00.000Z' });
  assert.deepEqual(await unrecordedPayouts(live(db)), [id]);
  assert.deepEqual(await settleUnconfirmedPayouts(live(db), bank.stripe), { sent: 0, undone: 0, left: 0 }, 'logged, and the daily job does not fail on it');
  assert.equal(paid(db), AMOUNT);
  // a payment typed in today with the same memo is not reported
  db.seed(`payments/${id}`, { ...db.read(`payments/${id}`)!, createdAt: '2027-01-01T00:00:00.000Z' });
  assert.deepEqual(await unrecordedPayouts(live(db)), []);
});

test('a server that stopped before sending: the daily check opens the bill again', async () => {
  const db = books(); const bank = new Processor();
  await run(db, bank, [['v1', 'op-1']]);
  const [{ id, data }] = db.entries('payments');
  db.seed(`payments/${id}`, { ...data, referenceNumber: '', reference: '', payoutTransfer: { ...(data.payoutTransfer as PayoutTransfer), state: 'pending', firstAttemptAt: undefined, lastAttemptAt: undefined } });
  age(db, 5);
  assert.equal((await settleUnconfirmedPayouts(live(db), bank.stripe)).undone, 1);
  assert.equal(paid(db), 0);
});

/** A processor fixture that scopes transfers to one Stripe account, like Stripe does. */
class AccountScopedProcessor {
  calls: Array<{ account?: string; key: string; params: Record<string, unknown> }> = [];
  sent: Array<{ id: string; account?: string; key: string; params: Record<string, unknown>; metadata?: Record<string, unknown> }> = [];
  stripe = { transfers: {
    create: async (params: Record<string, unknown>, options: { idempotencyKey: string; stripeAccount?: string }) => {
      this.calls.push({ account: options.stripeAccount, key: options.idempotencyKey, params });
      const row = { id: `tr_${this.sent.length + 1}`, account: options.stripeAccount, key: options.idempotencyKey, params, metadata: params.metadata as Record<string, unknown> };
      this.sent.push(row);
      return { id: row.id };
    },
    list: (query: { destination: string }, options?: { stripeAccount?: string }) => {
      const account = options?.stripeAccount;
      const sent = this.sent;
      return (async function* rows() {
        for (const row of sent) if (row.account === account && row.params.destination === query.destination) yield { id: row.id, metadata: row.metadata };
      })();
    },
  }, accounts: { retrieve: async (id: string) => ({ id }) } } as unknown as Stripe;
}

test('a pre-upgrade sending payout with no funding account makes no provider call and stays pending reconciliation', async () => {
  const db = books();
  const initial = new Processor();
  await run(db, initial, [['v1', 'op-pre']]);
  const [{ id, data }] = db.entries('payments');
  const stored = data as Record<string, unknown> & { payoutTransfer: PayoutTransfer };
  const { sourceAccountId: _funding, ...attempted } = stored.payoutTransfer;
  const old = new Date(Date.now() - 5 * HOUR).toISOString();
  db.seed(`payments/${id}`, {
    ...stored, reference: '', referenceNumber: '', memo: 'Processor ACH payout (pob_old)',
    payoutTransfer: { ...attempted, state: 'sending', firstAttemptAt: old, lastAttemptAt: old },
  });
  const bank = new AccountScopedProcessor();
  const metadata = { operationId: attempted.operationId, workspaceId: WS };
  bank.sent.push({
    id: 'tr_platform', account: undefined, key: 'platform-key',
    params: { destination: 'acct_v1', metadata }, metadata,
  });
  const retry = await run(db, bank, [['v1', 'op-pre']]);
  assert.equal(retry.failed[0].code, 'PAYOUT_UNCONFIRMED');
  assert.equal(bank.calls.length, 0, 'no second transfer is created on any account');
  assert.equal(bank.sent.length, 1, 'only the original platform transfer exists');
  assert.equal(paid(db), AMOUNT);
  assert.notEqual(payments(db)[0].status, 'void');
  const afterRetry = payments(db)[0].payoutTransfer;
  assert.equal(afterRetry.state, 'sending');
  assert.equal(afterRetry.sourceAccountId, undefined, 'the connected account is not guessed for an old attempt');
  age(db, 5);
  assert.deepEqual(await settleUnconfirmedPayouts(live(db), bank.stripe), { sent: 0, undone: 0, left: 1 });
  assert.equal(paid(db), AMOUNT);
  assert.notEqual(payments(db)[0].status, 'void');
});

test('LB-03: books with no currency are refused before anything is saved or sent', async () => {
  const db = books(); const bank = new Processor();
  const { currency: _c, baseCurrency: _b, ...workspace } = db.read(`workspaces/${WS}`)!;
  db.seed(`workspaces/${WS}`, workspace);
  assert.equal((await run(db, bank, [['v1', 'op-1']])).failed.length, 1);
  assert.equal(bank.calls, 0); assert.equal(payments(db).length, 0);
});
