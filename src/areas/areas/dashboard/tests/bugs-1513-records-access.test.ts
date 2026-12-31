/** Issue #1513: LB-24 (names), LB-30, LB-32, LB-33. */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { MAX_VIOLATION_GROUPS, cspViolationSummary, recordCspViolation, resetCspViolations } from '../server/http/cspViolations';
import { sendError } from '../server/http/serverKit';
import { withoutServerFaultDetails } from '../server/http/securityMiddleware';
import { namesSupplier, COMPLIANCE_1099_ALGO } from '../lib/algorithms/compliance-1099';
import { vendorUpdateCommand } from '../server/commands/vendors';
import { pruneRateLimitEntries } from '../server/middleware/sharedRateLimiter';

test('LB-30: a server fault’s thrown wording is not sent; a refusal’s details still are', () => {
  const sent: Array<Record<string, unknown>> = [];
  const res = { status() { return this; }, json(body: Record<string, unknown>) { sent.push(body); }, getHeader: () => undefined, locals: {} } as unknown as express.Response;
  sendError(res, 'Failed to fetch tax data', 500, 'connect ECONNREFUSED 10.0.0.5:5432');
  sendError(res, 'Invalid request', 400, 'amount is required');
  assert.equal(sent[0].details, undefined);
  assert.equal(sent[1].details, 'amount is required');
});

test('LB-32: one-off junk does not keep a later real violation out', () => {
  resetCspViolations();
  for (let i = 0; i < MAX_VIOLATION_GROUPS + 5; i++) recordCspViolation({ directive: 'img-src', blockedSource: `junk${i}`, documentPath: '/' });
  // junk sent twice must not lock new reports out either
  for (const g of cspViolationSummary().groups) recordCspViolation(g);
  recordCspViolation({ directive: 'script-src', blockedSource: 'real', documentPath: '/' });
  const summary = cspViolationSummary();
  assert.equal(summary.groups.length, MAX_VIOLATION_GROUPS);
  assert.ok(summary.groups.some(g => g.blockedSource === 'real'));
  resetCspViolations();
});

test('LB-30: a route that writes its own 500 answer sends no thrown wording either', () => {
  let sent: Record<string, unknown> = {};
  const res = { statusCode: 500, json(body: Record<string, unknown>) { sent = body; return this; } } as unknown as express.Response;
  withoutServerFaultDetails({} as express.Request, res, () => undefined);
  res.json({ status: 'error', message: 'The tags could not be read', details: 'relation "tags" does not exist' });
  assert.deepEqual(sent, { status: 'error', message: 'The tags could not be read' });
});

test('LB-24: a supplier is matched on its whole name, in the payee or the description', () => {
  assert.equal(namesSupplier('Joanne Smithson', 'Ann'), false);
  assert.equal(namesSupplier('Check to Joe Smith', 'Joe Smith'), true);
  assert.equal(namesSupplier('ACME Ltd', 'Acme Ltd.'), true);
});

test('LB-24: one payment counts for one supplier, the longest name that matches', () => {
  const vendors = [{ id: 'a', name: 'Acme', is1099: true }, { id: 'b', name: 'Acme Supplies', is1099: true }];
  const pay = (id: string, extra: Record<string, unknown>) => ({ id, date: '2026-05-01', status: 'posted', ...extra,
    lines: [{ accountId: 'exp', amountCents: 300_000 }, { accountId: 'cash', amountCents: -300_000 }] });
  const run = (tx: unknown) => COMPLIANCE_1099_ALGO.compute({
    transactions: [tx], entities: { vendors, bills: [] }, reportingCurrency: 'USD',
    accounting: { isExpense: (id: string) => id === 'exp', isCOGS: () => false },
  } as never, { year: '2026', threshold: 600 }).rows as Array<{ id: string }>;
  assert.deepEqual(run(pay('t1', { payee: 'Acme Supplies' })).map(r => r.id), ['b']);
  assert.deepEqual(run(pay('t2', { vendorId: 'b', description: 'Refund from Acme' })).map(r => r.id), ['b']);
  // the payee wins over a longer supplier name in the description
  assert.deepEqual(run(pay('t3', { payee: 'Acme', description: 'Paid through Acme Supplies' })).map(r => r.id), ['a']);
  // of two records with one name, the one on the 1099 list gets the payment
  vendors.unshift({ id: 'dup', name: 'Acme', is1099: false });
  assert.deepEqual(run(pay('t4', { payee: 'Acme' })).map(r => r.id), ['a']);
});

test('LB-27: the same bank details in another key order are not a change; a new number alerts', async () => {
  const stored = { accountName: 'A', routingCode: '111', accountNumber: '00001234' };
  let alerts = 0;
  const run = async (accountNumber: string) => {
    const ctx = { workspaceId: 'w', actor: 'owner', db: { collection: () => ({ doc: () => ({}) }) }, afterCommit: () => { alerts++; } };
    const tx = { get: async () => ({ data: () => ({ id: 'v', workspaceId: 'w', name: 'Acme', bankDetails: stored }) }), update: () => undefined };
    return await vendorUpdateCommand.handler(ctx as never, tx as never, { id: 'v', data: { bankDetails: { accountName: 'A', accountNumber, routingCode: '111' } } } as never) as { bankChange?: unknown };
  };
  assert.equal((await run('00001234')).bankChange, undefined);
  assert.equal(alerts, 0);
  const changed = await run('99995678');
  assert.equal(alerts, 1);
  assert.doesNotMatch(JSON.stringify(changed.bankChange), /9999|0000/, 'no full number');
});

const url = process.env.LF_TEST_DATABASE_URL;

test('LB-33: rate-limit counters are removed once their window is long past', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, async () => {
  process.env.DATABASE_URL = url;
  const { getDb } = await import('../server/db/firestore');
  const db = getDb();
  const now = Date.parse('2026-12-22T00:00:00Z');
  const old = db.collection('rateLimitEntries').doc(`rl_old_${process.pid}`);
  const live = db.collection('rateLimitEntries').doc(`rl_live_${process.pid}`);
  await old.set({ keyHash: 'a', windowStart: now - 8 * 86_400_000, count: 1, workspaceId: '' });
  await live.set({ keyHash: 'b', windowStart: now - 3_600_000, count: 1, workspaceId: '' });
  assert.ok(await pruneRateLimitEntries(db, now) >= 1);
  assert.equal((await old.get()).exists, false);
  assert.equal((await live.get()).exists, true);
  await live.delete();
});

test('LB-24: the 1099 estimate counts a paid bill in the year it was paid, and says when it cannot tell', () => {
  const vendors = [{ id: 'a', name: 'Acme', is1099: true }];
  const bill = (id: string, date: string) => ({ id, vendorId: 'a', date, status: 'paid', amountCents: 300_000, amountPaidCents: 300_000, currency: 'USD' });
  const payment = (id: string, date: string, billId: string, status = 'posted') => ({ id, contactId: 'a', direction: 'made', date, status, amountCents: 300_000, currency: 'USD', allocations: [{ documentId: billId, documentType: 'bill', amountCents: 300_000 }] });
  const run = (year: string, bills: unknown[], payments: unknown[]) => COMPLIANCE_1099_ALGO.compute({
    transactions: [], entities: { vendors, bills, payments }, reportingCurrency: 'USD', accounting: { isExpense: () => false, isCOGS: () => false },
  } as never, { year, threshold: 600 });
  // billed in December 2025, paid in January 2026
  assert.equal(run('2026', [bill('b1', '2025-12-20')], [payment('p1', '2026-01-05', 'b1')]).rows!.length, 1);
  assert.equal(run('2025', [bill('b1', '2025-12-20')], [payment('p1', '2026-01-05', 'b1')]).rows!.length, 0);
  // no payment record: by the bill date, with a warning
  const old = run('2026', [bill('b2', '2026-03-01')], []);
  assert.equal(old.rows!.length, 1);
  assert.match(old.insights!.join(' '), /1 paid bill\(s\) have no payment record/);

  // a voided payment paid nothing and its bill is open again
  assert.equal(run('2026', [{ ...bill('b3', '2026-03-01'), status: 'open', amountPaidCents: 0 }], [payment('p3', '2026-03-02', 'b3', 'void')]).rows!.length, 0);
});

test('LB-24: one payment is counted once, and only money that was paid', () => {
  const vendors = [{ id: 'a', name: 'Acme', is1099: true }];
  const entry = (id: string, metadata: Record<string, string>, credit: string, amountCents = 300_000) => ({ id, date: '2026-02-01', status: 'completed', type: 'actual', description: 'Acme', metadata,
    lines: [{ accountId: 'exp', amountCents }, { accountId: credit, amountCents: -amountCents }] });
  const total = (bills: unknown[], payments: unknown[], transactions: unknown[] = []) => COMPLIANCE_1099_ALGO.compute({
    transactions, entities: { vendors, bills, payments }, reportingCurrency: 'USD', accounting: { isExpense: (id: string) => id === 'exp', isCOGS: () => false, isAP: (id: string) => id === 'ap' },
  } as never, { year: '2026', threshold: 600 }).rows!.map(r => String(r.amount))[0];
  const bill = (extra: Record<string, unknown>) => ({ id: 'b1', vendorId: 'a', date: '2026-01-10', status: 'paid', amountCents: 300_000, amountPaidCents: 300_000, currency: 'USD', ...extra });
  const payment = (extra: Record<string, unknown> = {}) => ({ id: 'p1', contactId: 'a', direction: 'made', date: '2026-02-01', status: 'posted', amountCents: 300_000, currency: 'USD', allocations: [{ documentId: 'b1', documentType: 'bill', amountCents: 300_000 }], ...extra });
  const once = total([bill({ settledByRecordsCents: 300_000 })], [payment()]);
  assert.match(once, /3,000/);
  // the bill's own entry and the payment's entry (with an exchange difference) add nothing
  assert.equal(total([bill({ settledByRecordsCents: 300_000 })], [payment()], [entry('t1', { billId: 'b1' }, 'ap'), entry('t2', { paymentId: 'p1' }, 'cash', 500)]), once);
  // an unpaid bill's entry is a debt, not a payment
  assert.equal(total([bill({ status: 'open', amountPaidCents: 0 })], [], [entry('t3', {}, 'ap')]), undefined);
  // settled by a vendor credit: no money paid
  assert.equal(total([bill({ settledByRecordsCents: 300_000 })], []), undefined);
  // a vendor credit's own entry is not a payment
  assert.equal(total([], [], [entry('t4', { vendorCreditId: 'vc1' }, 'ap')]), undefined);
  assert.equal(total([], [], [{ ...entry('t5', { vendorCreditId: 'vc1' }, 'exp'), lines: [{ accountId: 'ap', amountCents: 300_000 }, { accountId: 'exp', amountCents: -300_000 }] }]), undefined);
  // an older row whose settled figure misses one of two payments is not counted again
  assert.equal(total([bill({ settledByRecordsCents: 100_000 })], [payment()]), once);
  // part by a payment record, the rest marked paid without one
  assert.equal(total([bill({ settledByRecordsCents: 100_000 })], [payment({ amountCents: 100_000, allocations: [{ documentId: 'b1', documentType: 'bill', amountCents: 100_000 }] })]), once);
  // a payment saved without a vendor belongs to the bill's vendor
  assert.equal(total([bill({ settledByRecordsCents: 300_000 })], [payment({ contactId: null })]), once);
  // one payment with no vendor over two suppliers' bills: each gets its own bill's share
  const both = COMPLIANCE_1099_ALGO.compute({
    transactions: [], reportingCurrency: 'USD', accounting: { isExpense: () => false, isCOGS: () => false },
    entities: {
      vendors: [{ id: 'a', name: 'Acme', is1099: true }, { id: 'b', name: 'Beta', is1099: true }],
      bills: [bill({ settledByRecordsCents: 300_000 }), bill({ id: 'b2', vendorId: 'b', amountCents: 250_000, amountPaidCents: 250_000, settledByRecordsCents: 250_000 })],
      payments: [payment({ contactId: null, amountCents: 550_000, allocations: [{ documentId: 'b1', documentType: 'bill', amountCents: 300_000 }, { documentId: 'b2', documentType: 'bill', amountCents: 250_000 }] })],
    },
  } as never, { year: '2026', threshold: 600 }).rows!.map(r => [r.id, String(r.amount).replace(/[^0-9]/g, '')]);
  assert.deepEqual(both, [['a', '300000'], ['b', '250000']]);
  // a foreign payment counts at the payment day's rate
  assert.match(total([], [payment({ currency: 'EUR', exchangeRate: 1, paymentExchangeRate: 1.1, allocations: [] })]), /3,300/);
});
