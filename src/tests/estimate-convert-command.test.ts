/**
 * #1333 P0.4: the quote's conversion is one atomic, idempotent command.
 *
 * The screen used to write the draft invoice with `invoice.create` and then the quote's stage with
 * `estimate.status` as two separate requests: a failure between them left a live invoice on a quote
 * still offered for conversion, and the next click — or a second screen — made a second invoice.
 * `estimate.convert` takes the invoice the screen built (the whole quote's conversion, or one part
 * of an accepted order) and moves the quote's stage in the same serializable transaction, re-reading
 * the quote (and the order's progress) inside it. These tests hold it to that: one request, one
 * invoice, a repeat that returns the invoice that exists, parts that stop at what the order has
 * left, and the refusals (declined, mismatched figures, viewer, not-an-order).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.SYSTEM_SALT ||= 'estimate-convert-test-salt-0123456789abcdef';

import { runRegisteredCommand, type CommandRunnerDependencies } from '../server/utils/commandExecutor';
import { estimateConvertCommand, estimateStatusCommand } from '../server/commands/estimates';
import type { DomainEventEnvelope } from '../server/events/domainEvents';
import { convertEstimateToInvoice } from '../lib/estimateConverter';
import { orderPartInvoice, orderProgress } from '../lib/salesOrders';
import { MemoryDb, fakeRequest, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import type { Estimate } from '../types';

/** The books a draft invoice is prepared against (the A-185 harness): accounts, the customer, open tables. */
function seedBooks(db: MemoryDb, ws: string): void {
  Object.assign(db, { tablesExist: async () => true });
  seedWorkspace(db, ws);
  const accounts = [
    { id: `${ws}_cash`, name: 'Cash & Cash Equivalents', type: 'asset', category: 'Cash & Cash Equivalents', code: '1000' },
    { id: `${ws}_ar`, name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100' },
    { id: `${ws}_sales`, name: 'Sales Revenue', type: 'income', category: 'Revenue', code: '4000' },
    { id: `${ws}_tax`, name: 'Sales Tax Payable', type: 'liability', category: 'Taxes', code: '2200' },
  ];
  for (const account of accounts) db.seed(`chartAccounts/${account.id}`, { workspaceId: ws, uid: owner.uid, balanceCents: 0, ...account });
  db.seed(`customers/${ws}_c1`, { id: `${ws}_c1`, workspaceId: ws, uid: owner.uid, name: 'Bright Side Co' });
}

type Row = Record<string, unknown>;

const quote = (fields: Row = {}): Row => ({
  id: 'est_1', workspaceId, uid: owner.uid, number: 'EST-1042', customerId: `${workspaceId}_c1`, customerName: 'Bright Side Co',
  date: '2026-11-16', expiryDate: '2026-12-16', amountCents: 250_000, currency: 'USD', status: 'sent',
  lines: [{ description: 'Five chairs', quantity: 5, unitPriceCents: 50_000, amountCents: 250_000 }],
  ...fields,
});

/** The invoice document exactly as the screen sends it: the converter's draft, its number and the link back. */
function buildWholeInvoice(est: Row, number = 'INV-1001'): Record<string, unknown> {
  const { id: _id, uid: _uid, workspaceId: _ws, ...draft } = convertEstimateToInvoice(est as unknown as Estimate);
  return {
    ...draft,
    id: `invoice-${number.toLowerCase()}`,
    uid: owner.uid,
    workspaceId,
    createdAt: '2026-12-11T10:00:00.000Z',
    number,
    currency: String(est.currency || 'USD'),
    metadata: { convertedFromEstimateId: est.id, convertedFromEstimateNumber: est.number },
  };
}

/** Serialize commits the way PostgreSQL's SERIALIZABLE isolation does: transactions run one at a time. */
class SerialDb extends MemoryDb {
  private tail: Promise<unknown> = Promise.resolve();
  override runTransaction<T>(handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> {
    const next = this.tail.then(() => super.runTransaction(handler));
    this.tail = next.catch(() => undefined);
    return next as Promise<T>;
  }
}

/** A transaction that rolls back every queued write when one fails, as the database does (SF-16 failure test). */
class AtomicMemoryDb extends MemoryDb {
  failMilestoneWrite = false;
  override apply(write: Parameters<MemoryDb['apply']>[0]): void {
    if (this.failMilestoneWrite && write.method === 'update' && write.path.startsWith('estimates/')) {
      throw new Error('simulated milestone marking failure');
    }
    super.apply(write);
  }
  override async runTransaction<T>(handler: Parameters<MemoryDb['runTransaction']>[0]): Promise<T> {
    const documents = (this as unknown as { documents: Map<string, Record<string, unknown>> }).documents;
    const before = new Map([...documents.entries()].map(([path, data]) => [path, JSON.parse(JSON.stringify(data)) as Record<string, unknown>]));
    try {
      return (await super.runTransaction(handler)) as T;
    } catch (error) {
      documents.clear();
      for (const [path, data] of before) documents.set(path, data);
      throw error;
    }
  }
}

function runConvert(db: MemoryDb, input: unknown, user = owner, deps?: CommandRunnerDependencies, operationId?: string) {
  return runRegisteredCommand(fakeRequest(user, { workspaceId, input }, operationId), { definition: estimateConvertCommand, workspaceId, input },
    deps ?? runnerDependencies(db));
}

/** The stage command the legacy two-write path used — a bookkeeper can still set a conversion's link. */
function runStatus(db: MemoryDb, input: Record<string, unknown>, user = owner) {
  return runRegisteredCommand(fakeRequest(user, { workspaceId, input }), { definition: estimateStatusCommand, workspaceId, input },
    runnerDependencies(db));
}

test('one request creates the draft invoice and marks the quote converted together', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', quote());
  const events: DomainEventEnvelope[] = [];
  const dependencies = runnerDependencies(db);
  dependencies.outboxWriter = (_ctx, _tx, envelopes) => { events.push(...envelopes); return []; };
  const input = { id: 'est_1', invoice: buildWholeInvoice(quote()), postingDay: '2026-12-11' };
  const operationId = 'estimate-whole-created-event';
  const outcome = await runConvert(db, input, owner, dependencies, operationId);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const data = (outcome as { data: { invoiceId: string; invoiceNumber: string; created: boolean; converted?: boolean } }).data;
  assert.equal(data.created, true);
  assert.equal(data.converted, true);
  assert.equal(data.invoiceNumber, 'INV-1001');
  const invoices = db.entries('invoices');
  assert.equal(invoices.length, 1, 'exactly one invoice exists');
  assert.equal(invoices[0].data.status, 'draft', 'it is a draft: nothing is sent or posted until reviewed');
  const est = db.read('estimates/est_1')!;
  assert.equal(est.status, 'converted');
  assert.equal(est.convertedInvoiceId, data.invoiceId, 'the quote names the invoice that took it over');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'invoice.created');
  assert.equal(events[0].entityId, data.invoiceId);
  assert.equal(events[0].payload.action, 'INVOICE_CREATED');

  const retry = await runConvert(db, {
    ...input, invoice: buildWholeInvoice(quote(), 'INV-1002'),
  }, owner, dependencies, operationId);
  assert.equal(retry.ok, true);
  assert.equal((retry as { replayed?: boolean }).replayed, true);
  assert.equal(events.length, 1, 'a replay does not emit a second invoice.created event');
});

test('a repeat — a second click or a retry with a fresh number — returns the invoice that exists, never a second one', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', quote());
  const first = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(quote(), 'INV-1001'), postingDay: '2026-12-11' });
  assert.equal(first.ok, true);
  const firstId = (first as { data: { invoiceId: string } }).data.invoiceId;

  const repeat = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(quote(), 'INV-1002'), postingDay: '2026-12-11' });
  assert.equal(repeat.ok, true, 'a repeat is not an error, it is the same conversion again');
  const repeatData = (repeat as { data: { invoiceId: string; created: boolean } }).data;
  assert.equal(repeatData.created, false, 'nothing was created');
  assert.equal(repeatData.invoiceId, firstId, 'the caller gets the invoice the first attempt made');
  assert.equal(db.entries('invoices').length, 1, 'still exactly one invoice');
  assert.equal(db.read('estimates/est_1')!.convertedInvoiceId, firstId);
});

test('two screens converting at once: the loser gets the winner\'s invoice, and no second one exists', async () => {
  // Both prepares may see the open quote; only the in-transaction re-read decides, and the loser
  // returns the winner's invoice (SerialDb above commits the way SERIALIZABLE isolation does).
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', quote());
  const outcomes = await Promise.all(['INV-R1', 'INV-R2'].map(number =>
    runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(quote(), number), postingDay: '2026-12-11' })));
  assert.equal(outcomes.filter(outcome => outcome.ok).length, 2, JSON.stringify(outcomes));
  const results = outcomes.map(outcome => (outcome as { data: { invoiceId: string; created: boolean } }).data);
  assert.equal(results.filter(result => result.created).length, 1, 'exactly one caller created');
  assert.equal(results.filter(result => !result.created).length, 1, 'the other found the invoice that exists');
  assert.equal(db.entries('invoices').length, 1, 'one invoice, not two');
  const winner = results.find(result => result.created)!;
  const loser = results.find(result => !result.created)!;
  assert.equal(loser.invoiceId, winner.invoiceId, 'both callers leave holding the same invoice');
  assert.equal(db.read('estimates/est_1')!.convertedInvoiceId, winner.invoiceId);
});

test('the invoice must be the quote\'s own: another customer, total, currency or lines is refused', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', quote());
  const base = buildWholeInvoice(quote());
  const wrong: Array<[string, Record<string, unknown>]> = [
    ['another customer', { ...base, customerId: 'someone_else' }],
    ['another total', { ...base, amountCents: 1 }],
    ['another currency', { ...base, currency: 'EUR' }],
    ['other lines', { ...base, items: [{ description: 'Something else', quantity: 1, rateCents: 250_000, amountCents: 250_000 }] }],
    ['not a draft', { ...base, status: 'sent' }],
    ['does not name the quote', { ...base, metadata: { convertedFromEstimateId: 'est_other' } }],
  ];
  for (const [label, invoice] of wrong) {
    const refused = await runConvert(db, { id: 'est_1', invoice, postingDay: '2026-12-11' });
    assert.equal(refused.ok, false, label);
    if (!refused.ok) {
      assert.equal(refused.code, 'INVALID_INPUT', label);
      assert.match(String(refused.message), /quote|draft|customer|total|currency|lines/i, label);
    }
    assert.equal(db.entries('invoices').length, 0, `${label}: nothing was written`);
    assert.notEqual(db.read('estimates/est_1')!.status, 'converted', `${label}: the quote is untouched`);
  }
});

test('a declined quote is not converted into an invoice, and a viewer cannot convert at all', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', quote({ status: 'declined' }));
  const declined = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(quote()), postingDay: '2026-12-11' });
  assert.equal(declined.ok, false);
  if (!declined.ok) assert.equal(declined.code, 'CONFLICT');
  assert.equal(db.entries('invoices').length, 0);

  seedWorkspace(db, workspaceId, { members: [owner.uid, 'viewer-1'], roles: { 'viewer-1': 'viewer' } });
  db.seed('estimates/est_1', quote({ status: 'sent' }));
  const viewer = { uid: 'viewer-1', email: 'viewer@example.test', aal: 'aal2' as const, auth_time: Math.floor(Date.now() / 1000) };
  const refused = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(quote()), postingDay: '2026-12-11' }, viewer);
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.code, 'ROLE_REQUIRED');
  assert.equal(db.entries('invoices').length, 0);
});

test('an expired quote is closed and not converted into an invoice', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', quote({ status: 'expired' }));
  const refused = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(quote()), postingDay: '2026-12-11' });
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.code, 'CONFLICT');
    assert.match(String(refused.message), /expired/i);
  }
  assert.equal(db.entries('invoices').length, 0, 'no invoice was written');
  assert.equal(db.read('estimates/est_1')!.status, 'expired', 'the quote stays closed');
  assert.equal(db.read('estimates/est_1')!.convertedInvoiceId, undefined);
});

test('an already-converted quote hands back the invoice it names (the legacy two-write path included)', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('invoices/inv_old', { id: 'inv_old', workspaceId, number: 'INV-OLD', status: 'draft', amountCents: 250_000, currency: 'USD', metadata: { convertedFromEstimateId: 'est_1' } });
  db.seed('estimates/est_1', quote({ status: 'converted', convertedInvoiceId: 'inv_old' }));
  const outcome = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(quote(), 'INV-1009'), postingDay: '2026-12-11' });
  assert.equal(outcome.ok, true);
  const data = (outcome as { data: { invoiceId: string; invoiceNumber: string; created: boolean } }).data;
  assert.equal(data.created, false);
  assert.equal(data.invoiceId, 'inv_old');
  assert.equal(data.invoiceNumber, 'INV-OLD');
  assert.equal(db.entries('invoices').length, 1, 'no second invoice was made');

  // a converted quote with no invoice named is a conflict, not an invitation to make one
  db.seed('estimates/est_2', quote({ id: 'est_2', status: 'converted' }));
  const broken = await runConvert(db, { id: 'est_2', invoice: buildWholeInvoice(quote(), 'INV-1010'), postingDay: '2026-12-11' });
  assert.equal(broken.ok, false);
  if (!broken.ok) assert.equal(broken.code, 'CONFLICT');
  assert.equal(db.entries('invoices').length, 1);
});

test('part billing: a part stops at what the order has left, and the part that finishes it closes the order', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const runPart = (est: Row, cents: number, number: string) => {
    const progress = orderProgress(est as unknown as Estimate, db.entries('invoices').map(entry => entry.data) as never);
    const draft = orderPartInvoice(est as unknown as Estimate, progress, cents, `${number} part`);
    return runConvert(db, {
      id: est.id,
      invoice: { ...draft, id: `invoice-${number.toLowerCase()}`, number, currency: String(est.currency || 'USD') },
      postingDay: '2026-12-11',
      partCents: cents,
    });
  };

  const first = await runPart(order, 100_000, 'INV-P1');
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(db.entries('invoices').length, 1);
  assert.equal(db.read('estimates/est_1')!.status, 'accepted', 'a part does not close the order');

  // 150_000 is left; asking for 200_000 is refused before anything is written
  const tooMuch = await runPart(order, 200_000, 'INV-P2');
  assert.equal(tooMuch.ok, false);
  if (!tooMuch.ok) assert.equal(tooMuch.code, 'CONFLICT');
  assert.equal(db.entries('invoices').length, 1, 'the refused part wrote nothing');

  const finish = await runPart(order, 150_000, 'INV-P3');
  assert.equal(finish.ok, true, JSON.stringify(finish));
  assert.equal(db.entries('invoices').length, 2, 'the refused attempt did not leak an invoice');
  const finished = db.read('estimates/est_1')!;
  assert.equal(finished.status, 'converted', 'the part that finishes the order walks the one-way door');
  const lastInvoice = db.entries('invoices').find(entry => entry.data.number === 'INV-P3')!;
  assert.equal(finished.convertedInvoiceId, lastInvoice.data.id, 'the order names its final invoice');

  // and once converted, no further part is billed
  const afterClose = await runPart(order, 1_000, 'INV-P4');
  assert.equal(afterClose.ok, false);
  if (!afterClose.ok) assert.equal(afterClose.code, 'CONFLICT');
  assert.equal(db.entries('invoices').length, 2);
});

test('part billing refuses a part asked for on something that is not an accepted order', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', quote({ status: 'sent' }));
  const draft = orderPartInvoice(quote() as unknown as Estimate, orderProgress(quote() as unknown as Estimate, []), 100_000, 'part');
  const refused = await runConvert(db, {
    id: 'est_1',
    invoice: { ...draft, id: 'invoice-inv-x', number: 'INV-X', currency: 'USD' },
    postingDay: '2026-12-11',
    partCents: 100_000,
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.code, 'CONFLICT');
  assert.equal(db.entries('invoices').length, 0);
});

test('part billing refuses a draft that arrives already marked paid (no payment exists yet)', async () => {
  // Codex P1 on #1338: amountPaidCents is an allowed conversion field, so a part must check it is zero
  // the way a whole conversion does — otherwise the invoice shows less due with no payment behind it.
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const draft = orderPartInvoice(order as unknown as Estimate, orderProgress(order as unknown as Estimate, []), 100_000, 'part');
  const refused = await runConvert(db, {
    id: 'est_1',
    invoice: { ...draft, id: 'invoice-inv-paid', number: 'INV-PAID', currency: 'USD', amountPaidCents: 75_000 },
    postingDay: '2026-12-11',
    partCents: 100_000,
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.code, 'INVALID_INPUT');
  assert.equal(db.entries('invoices').length, 0);
});

test('part billing rechecks remaining stock quantities inside the transaction', async () => {
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = quote({
    status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid,
    amountCents: 250_000,
    lines: [
      { itemId: 'item-chair', description: 'Chairs', quantity: 2, unitPriceCents: 50_000, amountCents: 100_000 },
      { itemId: 'item-table', description: 'Tables', quantity: 3, unitPriceCents: 50_000, amountCents: 150_000 },
    ],
  });
  db.seed('estimates/est_1', order);
  const staleProgress = orderProgress(order as unknown as Estimate, []);
  const inputFor = (id: string, number: string, quantities: number[]) => {
    const selection = { mode: 'quantities' as const, quantities };
    const cents = quantities[0] * 50_000 + quantities[1] * 50_000;
    const draft = orderPartInvoice(order as unknown as Estimate, staleProgress, cents, `Part of order ${number}`, selection);
    return { id: 'est_1', invoice: { ...draft, id, uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number, currency: 'USD' }, postingDay: '2026-12-11', partCents: cents };
  };
  const first = await runConvert(db, inputFor('invoice-chair-one', 'INV-CHAIR-1', [1, 0]), owner, undefined, 'chair-one');
  assert.equal(first.ok, true, JSON.stringify(first));
  const staleSecond = await runConvert(db, inputFor('invoice-chair-two', 'INV-CHAIR-2', [2, 0]), owner, undefined, 'chair-two');
  assert.equal(staleSecond.ok, false);
  if (!staleSecond.ok) {
    assert.equal(staleSecond.code, 'CONFLICT');
    assert.match(String(staleSecond.message), /remaining quantity for Chairs/);
  }
  assert.equal(db.entries('invoices').length, 1, 'the stale second part cannot over-invoice stock quantities');
});

test('part invoice lines cannot change order-line identity, unit price, or amount', async () => {
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = quote({
    status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid,
    lines: [{ itemId: 'item-chair', description: 'Five chairs', quantity: 5, unitPriceCents: 50_000, amountCents: 250_000 }],
  });
  db.seed('estimates/est_1', order);
  const progress = orderProgress(order as unknown as Estimate, []);
  const selection = { mode: 'quantities' as const, quantities: [2] };
  const draft = orderPartInvoice(order as unknown as Estimate, progress, 250_000, 'part of order EST-1042', selection);
  const mutatedItems = (draft.items || []).map(item => ({ ...item, itemId: 'item-red-chair', rateCents: 125_000, amountCents: 250_000 }));
  const refused = await runConvert(db, {
    id: 'est_1',
    invoice: { ...draft, id: 'invoice-mutated-part', uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number: 'INV-MUTATED', currency: 'USD', amountCents: 250_000, items: mutatedItems },
    postingDay: '2026-12-11', partCents: 250_000,
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.code, 'CONFLICT');
  assert.equal(db.entries('invoices').length, 0);
});

test('a non-stock part cannot change order-line description, account, tax rate or item', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const order = quote({
    status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid,
    lines: [{ description: 'Consulting', quantity: 1, unitPriceCents: 250_000, amountCents: 250_000 }],
  });
  db.seed('estimates/est_1', order);
  const progress = orderProgress(order as unknown as Estimate, []);
  const draft = orderPartInvoice(order as unknown as Estimate, progress, 100_000, '50% of order EST-1042');
  const baseLine = (draft.items || [])[0] as Record<string, unknown>;
  const mutated: Array<[string, Record<string, unknown>]> = [
    ['another description', { ...baseLine, description: 'Totally different' }],
    ['an account', { ...baseLine, accountId: 'attacker_account' }],
    ['a tax rate', { ...baseLine, taxRate: 99 }],
    ['a stock item', { ...baseLine, itemId: 'some_item' }],
    ['another metadata link', { ...baseLine, metadata: { orderLine: 1 } }],
    ['a different amount', { ...baseLine, amountCents: 50_000 }],
  ];
  for (const [label, line] of mutated) {
    const id = `invoice-bad-${label.replace(/\W+/g, '-')}`;
    const refused = await runConvert(db, {
      id: 'est_1',
      invoice: { ...draft, id, uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number: 'INV-BAD', currency: 'USD', items: [line] },
      postingDay: '2026-12-11', partCents: 100_000,
    });
    assert.equal(refused.ok, false, label);
    if (!refused.ok) assert.equal(refused.code, 'INVALID_INPUT', label);
    assert.equal(db.entries('invoices').length, 0, `${label}: nothing was written`);
    assert.equal(db.read('estimates/est_1')!.status, 'accepted', `${label}: the order is untouched`);
  }

  const clean = await runConvert(db, {
    id: 'est_1',
    invoice: { ...draft, id: 'invoice-clean-part', uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number: 'INV-CLEAN', currency: 'USD' },
    postingDay: '2026-12-11', partCents: 100_000,
  });
  assert.equal(clean.ok, true, JSON.stringify(clean));
  assert.equal(db.entries('invoices').length, 1);
});

test('idempotency distinguishes identical-priced stock lines by source position and item', async () => {
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = quote({
    status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid,
    amountCents: 100_000,
    lines: [
      { itemId: 'item-blue', description: 'Chair', quantity: 1, unitPriceCents: 50_000, amountCents: 50_000 },
      { itemId: 'item-red', description: 'Chair', quantity: 1, unitPriceCents: 50_000, amountCents: 50_000 },
    ],
  });
  db.seed('estimates/est_1', order);
  const staleProgress = orderProgress(order as unknown as Estimate, []);
  const inputFor = (id: string, number: string, quantities: number[]) => {
    const selection = { mode: 'quantities' as const, quantities };
    const draft = orderPartInvoice(order as unknown as Estimate, staleProgress, 50_000, 'part of order EST-1042', selection);
    return { id: 'est_1', invoice: { ...draft, id, uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number, currency: 'USD' }, postingDay: '2026-12-11', partCents: 50_000 };
  };
  const blue = await runConvert(db, inputFor('invoice-blue', 'INV-BLUE', [1, 0]), owner, undefined, 'same-part-operation');
  assert.equal(blue.ok, true, JSON.stringify(blue));
  const red = await runConvert(db, inputFor('invoice-red', 'INV-RED', [0, 1]), owner, undefined, 'same-part-operation');
  assert.equal(red.ok, false);
  if (!red.ok) assert.equal(red.code, 'CONFLICT');
  assert.equal(db.entries('invoices').length, 1);
  assert.equal((db.read('invoices/invoice-blue')!.items as Array<Record<string, unknown>>)[0].itemId, 'item-blue');
});

test('one operation id bills one part: concurrent tabs and a lost response replay, never a second invoice', async () => {
  // #1333 P1: the tab derives the operation id from the order and what it has billed so far, so two
  // screens at the same point — or a resend after a lost response — are the SAME attempt: the second
  // replays the first result (the hash ignores the draft's per-tab stamps) instead of billing twice.
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const operationId = 'estconv_est_1_p100000_i0';
  const billPart = (draftId: string) => {
    const progress = orderProgress(order as unknown as Estimate, []);
    const draft = orderPartInvoice(order as unknown as Estimate, progress, 100_000, 'Part 1 of order EST-1042');
    return runConvert(db, {
      id: 'est_1',
      invoice: { ...draft, id: draftId, number: 'INV-Q1', currency: 'USD' },
      postingDay: '2026-12-11',
      partCents: 100_000,
    }, owner, undefined, operationId);
  };

  // two tabs click at the same moment: different draft ids, same logical request, same operation id
  const outcomes = await Promise.all([billPart('inv_tab_a'), billPart('inv_tab_b')]);
  assert.equal(outcomes.filter(outcome => outcome.ok).length, 2, JSON.stringify(outcomes));
  const results = outcomes.map(outcome => (outcome as { data: { invoiceId: string }; replayed?: boolean }).data.invoiceId);
  assert.equal(results[0], results[1], 'both callers leave holding the same invoice');
  assert.equal(outcomes.filter(outcome => (outcome as { replayed?: boolean }).replayed).length, 1, 'exactly one execution, one replay');
  assert.equal(db.entries('invoices').length, 1, 'one part, one invoice');

  // a lost response: the tab resends the very same attempt later
  const resend = await billPart('inv_tab_c');
  assert.equal(resend.ok, true, JSON.stringify(resend));
  assert.equal((resend as { replayed?: boolean }).replayed, true, 'the resend replays the stored result');
  assert.equal((resend as { data: { invoiceId: string } }).data.invoiceId, results[0]);
  assert.equal(db.entries('invoices').length, 1, 'the resend wrote nothing new');
});

test('a resend under one operation id replays even with a freshly allocated number and a new posting day', async () => {
  // The tab's stamps are not the attempt: next-number allocates a different number once the first
  // invoice exists, and midnight rolls the posting day over — still the same logical request, so it
  // replays the stored invoice instead of being refused as "the same id for a different request".
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const operationId = 'estconv_est_1_p100000_i0';
  const bill = (draftId: string, number: string, postingDay: string) => {
    const progress = orderProgress(order as unknown as Estimate, []);
    const draft = orderPartInvoice(order as unknown as Estimate, progress, 100_000, 'Part 1 of order EST-1042');
    return runConvert(db, {
      id: 'est_1',
      invoice: { ...draft, id: draftId, number, currency: 'USD' },
      postingDay,
      partCents: 100_000,
    }, owner, undefined, operationId);
  };

  const first = await bill('inv_r1', 'INV-R1', '2026-12-11');
  assert.equal(first.ok, true, JSON.stringify(first));
  const firstId = (first as { data: { invoiceId: string } }).data.invoiceId;

  const retry = await bill('inv_r2', 'INV-R2', '2026-12-12');
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal((retry as { replayed?: boolean }).replayed, true, 'the retry replays the stored result');
  const retryData = (retry as { data: { invoiceId: string; invoiceNumber: string } }).data;
  assert.equal(retryData.invoiceId, firstId, 'the retry holds the invoice the first attempt made');
  assert.equal(retryData.invoiceNumber, 'INV-R1', 'and the number that attempt actually used — not the fresh one it sent');
  assert.equal(db.entries('invoices').length, 1, 'the retry wrote nothing new');
  assert.equal(db.read('estimates/est_1')!.status, 'accepted', 'a replayed part does not re-run the write');
});

test('a committed part replays before remaining-balance checks even when it used most of the order', async () => {
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const progress = orderProgress(order as unknown as Estimate, []);
  const draft = orderPartInvoice(order as unknown as Estimate, progress, 200_000, 'Part 1 of order EST-1042');
  const operationId = 'part-over-half-retry';
  const firstInput = { id: 'est_1', invoice: { ...draft, id: 'invoice-200k', number: 'INV-200K', currency: 'USD' }, postingDay: '2026-12-11', partCents: 200_000 };
  const first = await runConvert(db, firstInput, owner, undefined, operationId);
  assert.equal(first.ok, true, JSON.stringify(first));
  const firstInvoiceId = (first as { data: { invoiceId: string } }).data.invoiceId;
  assert.equal(orderProgress(order as unknown as Estimate, db.entries('invoices').map(row => row.data as never)).leftCents, 50_000);

  const retry = await runConvert(db, {
    ...firstInput,
    invoice: { ...firstInput.invoice, number: 'INV-200K-RETRY' },
  }, owner, undefined, operationId);
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal((retry as { replayed?: boolean }).replayed, true, 'a committed retry is replayed before current billability is checked');
  assert.equal((retry as { data: { invoiceId: string } }).data.invoiceId, firstInvoiceId);
  assert.equal(db.entries('invoices').length, 1);
});

test('a voided, cancelled, or deleted part can be replaced; a live retry still replays and events stay exactly once', async () => {
  for (const inactiveStatus of ['void', 'cancelled', 'deleted'] as const) {
    const db = new SerialDb();
    seedBooks(db, workspaceId);
    const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
    db.seed('estimates/est_1', order);
    const events: DomainEventEnvelope[] = [];
    const dependencies = runnerDependencies(db);
    dependencies.outboxWriter = (_ctx, _tx, envelopes) => { events.push(...envelopes); return []; };
    const operationId = `estconv_est_1_p100000_i0_${inactiveStatus}`;
    const makePart = (number: string) => {
      const progress = orderProgress(order as unknown as Estimate, db.entries('invoices').map(row => row.data as never));
      const draft = orderPartInvoice(order as unknown as Estimate, progress, 100_000, 'Part 1 of order EST-1042');
      return { id: 'est_1', invoice: { ...draft, id: `invoice-${number.toLowerCase()}`, uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number, currency: 'USD' }, postingDay: '2026-12-11', partCents: 100_000 };
    };

    const first = await runConvert(db, makePart('INV-P1'), owner, dependencies, operationId);
    assert.equal(first.ok, true, `${inactiveStatus}: ${JSON.stringify(first)}`);
    const firstData = (first as { data: { invoiceId: string; created: boolean } }).data;
    assert.equal(firstData.created, true);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'invoice.created');

    if (inactiveStatus === 'deleted') {
      await db.collection('invoices').doc(firstData.invoiceId).delete();
    } else {
      const oldInvoice = db.read(`invoices/${firstData.invoiceId}`)!;
      db.seed(`invoices/${firstData.invoiceId}`, { ...oldInvoice, status: inactiveStatus });
    }

    const replacementInput = makePart('INV-P2');
    const replacement = await runConvert(db, replacementInput, owner, dependencies, operationId);
    assert.equal(replacement.ok, true, `${inactiveStatus}: ${JSON.stringify(replacement)}`);
    assert.equal((replacement as { replayed?: boolean }).replayed, false, `${inactiveStatus}: stale success must not replay`);
    const replacementData = (replacement as { data: { invoiceId: string; invoiceNumber: string; created: boolean } }).data;
    assert.equal(replacementData.created, true);
    assert.notEqual(replacementData.invoiceId, firstData.invoiceId);
    assert.equal(replacementData.invoiceNumber, 'INV-P2');
    assert.equal(events.length, 2, 'the replacement is a new invoice.created event');
    assert.equal(events[1].type, 'invoice.created');
    assert.equal(events[1].entityId, replacementData.invoiceId);
    const durableOperations = db.entries('idempotencyKeys');
    assert.equal(durableOperations.length, 2, 'replacement receives its own durable identity; the original record remains');
    assert.notEqual(durableOperations[0].id, durableOperations[1].id);
    assert.ok(durableOperations.some(row => (row.data.result as { invoiceId?: string })?.invoiceId === firstData.invoiceId),
      'the original identity still names the first invoice');
    assert.ok(durableOperations.some(row => (row.data.result as { invoiceId?: string })?.invoiceId === replacementData.invoiceId),
      'the replacement identity names the new invoice');

    const retry = await runConvert(db, {
      ...replacementInput,
      invoice: { ...replacementInput.invoice, number: 'INV-P3' },
    }, owner, dependencies, operationId);
    assert.equal(retry.ok, true, `${inactiveStatus}: ${JSON.stringify(retry)}`);
    assert.equal((retry as { replayed?: boolean }).replayed, true, 'a genuine retry replays the replacement');
    assert.equal((retry as { data: { invoiceId: string } }).data.invoiceId, replacementData.invoiceId);
    assert.equal(events.length, 2, 'replay does not emit a duplicate event');
    assert.equal(db.read('estimates/est_1')!.status, 'accepted');
  }
});

test('a voided, cancelled, or deleted final part can be replaced without reopening the accepted order', async () => {
  for (const inactiveStatus of ['void', 'cancelled', 'deleted'] as const) {
    const db = new SerialDb();
    seedBooks(db, workspaceId);
    const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
    db.seed('estimates/est_1', order);
    const events: DomainEventEnvelope[] = [];
    const dependencies = runnerDependencies(db);
    dependencies.outboxWriter = (_ctx, _tx, envelopes) => { events.push(...envelopes); return []; };
    const operationId = `final-part-replace-${inactiveStatus}`;
    const initialProgress = orderProgress(order as unknown as Estimate, []);
    const invoiceFor = (number: string) => {
      const draft = orderPartInvoice(order as unknown as Estimate, initialProgress, initialProgress.leftCents, 'Final part of order EST-1042');
      return { id: 'est_1', invoice: { ...draft, id: `invoice-${number}`, uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number, currency: 'USD' }, postingDay: '2026-12-11', partCents: initialProgress.leftCents };
    };
    const first = await runConvert(db, invoiceFor('INV-FINAL-1'), owner, dependencies, operationId);
    assert.equal(first.ok, true, `${inactiveStatus}: ${JSON.stringify(first)}`);
    const firstData = (first as { data: { invoiceId: string } }).data;
    assert.equal(db.read('estimates/est_1')!.status, 'converted');
    if (inactiveStatus === 'deleted') await db.collection('invoices').doc(firstData.invoiceId).delete();
    else {
      const oldInvoice = db.read(`invoices/${firstData.invoiceId}`)!;
      db.seed(`invoices/${firstData.invoiceId}`, { ...oldInvoice, status: inactiveStatus });
    }

    const replacementInput = invoiceFor('INV-FINAL-2');
    const replacement = await runConvert(db, replacementInput, owner, dependencies, operationId);
    assert.equal(replacement.ok, true, `${inactiveStatus}: ${JSON.stringify(replacement)}`);
    assert.equal((replacement as { replayed?: boolean }).replayed, false);
    const replacementData = (replacement as { data: { invoiceId: string; created: boolean } }).data;
    assert.equal(replacementData.created, true);
    assert.notEqual(replacementData.invoiceId, firstData.invoiceId);
    assert.equal(db.read('estimates/est_1')!.status, 'converted', 'the order stays closed to editing');
    assert.equal(db.read('estimates/est_1')!.convertedInvoiceId, replacementData.invoiceId);
    assert.equal(events.length, 2, 'replacement emits one new event');
    const retry = await runConvert(db, { ...replacementInput, invoice: { ...replacementInput.invoice, number: 'INV-FINAL-3' } }, owner, dependencies, operationId);
    assert.equal(retry.ok, true, `${inactiveStatus}: ${JSON.stringify(retry)}`);
    assert.equal((retry as { replayed?: boolean }).replayed, true, 'a retry of the replacement replays');
    assert.equal((retry as { data: { invoiceId: string } }).data.invoiceId, replacementData.invoiceId);
    assert.equal(events.length, 2);
  }
});

test('an earlier voided part can be replaced when the still-active final invoice remains linked', async () => {
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const progressFor = () => orderProgress(order as unknown as Estimate, db.entries('invoices').map(row => row.data as never));
  const bill = (id: string, cents: number, number: string, operationId: string) => {
    const progress = progressFor();
    const draft = orderPartInvoice(order as unknown as Estimate, progress, cents, `Part ${number} of order EST-1042`);
    return runConvert(db, { id: 'est_1', invoice: { ...draft, id, uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number, currency: 'USD' }, postingDay: '2026-12-11', partCents: cents }, owner, undefined, operationId);
  };
  const first = await bill('invoice-earlier-part', 100_000, 'INV-EARLY', 'early-part');
  const final = await bill('invoice-still-active-final', 150_000, 'INV-FINAL-ACTIVE', 'final-part');
  assert.equal(first.ok, true);
  assert.equal(final.ok, true);
  assert.equal(db.read('estimates/est_1')!.convertedInvoiceId, 'invoice-still-active-final');
  db.seed('invoices/invoice-earlier-part', { ...db.read('invoices/invoice-earlier-part')!, status: 'void' });
  assert.equal(progressFor().leftCents, 100_000);

  const replacement = await bill('invoice-earlier-replacement', 100_000, 'INV-EARLY-REPLACEMENT', 'replace-earlier-part');
  assert.equal(replacement.ok, true, JSON.stringify(replacement));
  assert.equal((replacement as { data: { created: boolean } }).data.created, true);
  assert.equal(progressFor().leftCents, 0);
  assert.equal(db.read('estimates/est_1')!.convertedInvoiceId, (replacement as { data: { invoiceId: string } }).data.invoiceId);
});

// SF-16: invoicing a milestone created the invoice first and marked the milestone in a second request.
// When only the second write failed, the milestone stayed open and a second press made a second invoice.
// Now the milestone travels with estimate.convert and is marked in the same transaction.
const milestoneOrder = (fields: Row = {}): Row => quote({
  status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid,
  milestones: [
    { id: 'm1', label: 'Signing', percent: 30 },
    { id: 'm2', label: 'The rest', percent: 70 },
  ],
  ...fields,
});

function milestonePartInput(est: Row, cents: number, id: string, number: string, milestoneId?: string) {
  const progress = orderProgress(est as unknown as Estimate, []);
  const draft = orderPartInvoice(est as unknown as Estimate, progress, cents, `part of order ${String(est.number || '')}`);
  return {
    id: est.id,
    invoice: { ...draft, id, uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number, currency: String(est.currency || 'USD') },
    postingDay: '2026-12-11',
    partCents: cents,
    ...(milestoneId ? { milestoneId } : {}),
  };
}

test('a milestone part marks the milestone in the same transaction; a second press or an already-invoiced milestone makes no second invoice', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const order = milestoneOrder();
  db.seed('estimates/est_1', order);
  const input = milestonePartInput(order, 75_000, 'invoice-ms-1', 'INV-MS-1', 'm1');
  const first = await runConvert(db, input, owner, undefined, 'milestone-m1');
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(db.entries('invoices').length, 1);
  const marked = db.read('estimates/est_1')!.milestones as Array<{ id: string; invoicedAt?: string }>;
  assert.ok(marked.find(m => m.id === 'm1')!.invoicedAt, 'the milestone is marked invoiced with the invoice');
  assert.equal(marked.find(m => m.id === 'm2')!.invoicedAt, undefined, 'the other milestone stays open');

  // a lost response is resent with the same operation id: it replays, no second invoice
  const replay = await runConvert(db, { ...input, invoice: { ...input.invoice, number: 'INV-MS-RETRY' } }, owner, undefined, 'milestone-m1');
  assert.equal(replay.ok, true, JSON.stringify(replay));
  assert.equal((replay as { replayed?: boolean }).replayed, true);
  assert.equal((replay as { data: { invoiceId: string } }).data.invoiceId, (first as { data: { invoiceId: string } }).data.invoiceId);
  assert.equal(db.entries('invoices').length, 1, 'a replay makes no second invoice');

  // a second press or another tab with a fresh operation id and fresh invoice id is refused: the milestone is invoiced
  const again = await runConvert(db, milestonePartInput(order, 75_000, 'invoice-ms-2', 'INV-MS-2', 'm1'), owner, undefined, 'milestone-m1-again');
  assert.equal(again.ok, false);
  if (!again.ok) {
    assert.equal(again.code, 'CONFLICT');
    assert.match(String(again.message), /already invoiced/i);
  }
  assert.equal(db.entries('invoices').length, 1, 'two invoices for one milestone are impossible');
});

test('two requests for the same milestone at the same time make one invoice', async () => {
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = milestoneOrder();
  db.seed('estimates/est_1', order);
  const outcomes = await Promise.all([
    runConvert(db, milestonePartInput(order, 75_000, 'invoice-race-1', 'INV-MS-R1', 'm1'), owner, undefined, 'milestone-race-1'),
    runConvert(db, milestonePartInput(order, 75_000, 'invoice-race-2', 'INV-MS-R2', 'm1'), owner, undefined, 'milestone-race-2'),
  ]);
  assert.equal(outcomes.filter(outcome => outcome.ok).length, 1, JSON.stringify(outcomes));
  const refused = outcomes.find(outcome => !outcome.ok)!;
  assert.equal(refused.code, 'CONFLICT');
  assert.match(String(refused.message), /already invoiced/i);
  assert.equal(db.entries('invoices').length, 1, 'one invoice, whichever arrived first');
  assert.equal((db.read('estimates/est_1')!.milestones as Array<{ id: string; invoicedAt?: string }>).filter(m => m.invoicedAt).length, 1);
});

test('when the milestone marking fails, the transaction rolls back and no invoice stays', async () => {
  const db = new AtomicMemoryDb();
  seedBooks(db, workspaceId);
  const order = milestoneOrder();
  db.seed('estimates/est_1', order);
  db.failMilestoneWrite = true;
  const failed = await runConvert(db, milestonePartInput(order, 75_000, 'invoice-ms-fail', 'INV-MS-FAIL', 'm1'), owner, undefined, 'milestone-fail');
  assert.equal(failed.ok, false, 'the failed marking fails the whole step');
  assert.equal(db.entries('invoices').length, 0, 'no invoice stays when its milestone could not be marked');
  const untouched = db.read('estimates/est_1')!;
  assert.equal((untouched.milestones as Array<{ id: string; invoicedAt?: string }>).find(m => m.id === 'm1')!.invoicedAt, undefined);
  assert.equal(untouched.status, 'accepted');

  // once marking works again, one retry makes one invoice and marks the milestone
  db.failMilestoneWrite = false;
  const retry = await runConvert(db, milestonePartInput(order, 75_000, 'invoice-ms-retry', 'INV-MS-RETRY', 'm1'), owner, undefined, 'milestone-fail');
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal(db.entries('invoices').length, 1);
  assert.ok((db.read('estimates/est_1')!.milestones as Array<{ id: string; invoicedAt?: string }>).find(m => m.id === 'm1')!.invoicedAt);
});

test('a milestone that is missing, not the part named, or sent without a part is refused with no invoice', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const order = milestoneOrder();
  db.seed('estimates/est_1', order);

  const missing = await runConvert(db, milestonePartInput(order, 75_000, 'invoice-ms-missing', 'INV-MS-MISSING', 'm-ghost'));
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.code, 'NOT_FOUND');

  const wrongPart = await runConvert(db, milestonePartInput(order, 75_000, 'invoice-ms-wrong', 'INV-MS-WRONG', 'm2'));
  assert.equal(wrongPart.ok, false);
  if (!wrongPart.ok) assert.equal(wrongPart.code, 'INVALID_INPUT');

  const wholeWithMilestone = await runConvert(db, {
    id: 'est_1',
    invoice: buildWholeInvoice(order, 'INV-MS-WHOLE'),
    postingDay: '2026-12-11',
    milestoneId: 'm1',
  });
  assert.equal(wholeWithMilestone.ok, false);
  if (!wholeWithMilestone.ok) assert.equal(wholeWithMilestone.code, 'INVALID_INPUT');

  assert.equal(db.entries('invoices').length, 0, 'none of the refused milestone requests made an invoice');
  assert.equal((db.read('estimates/est_1')!.milestones as Array<{ id: string; invoicedAt?: string }>).filter(m => m.invoicedAt).length, 0);
});

test('a conversion cannot overwrite an existing invoice id under a new operation id', async () => {
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const progressFor = () => orderProgress(order as unknown as Estimate, db.entries('invoices').map(row => row.data as never));
  const makePart = (cents: number, number: string) => {
    const progress = orderProgress(order as unknown as Estimate, db.entries('invoices').map(row => row.data as never));
    const draft = orderPartInvoice(order as unknown as Estimate, progress, cents, `Part of order EST-1042`);
    return { id: 'est_1', invoice: { ...draft, id: 'invoice-same-id', uid: owner.uid, workspaceId, createdAt: '2026-12-11T10:00:00.000Z', number, currency: 'USD' }, postingDay: '2026-12-11', partCents: cents };
  };
  const first = await runConvert(db, makePart(100_000, 'INV-ORIGINAL'), owner, undefined, 'first-operation');
  assert.equal(first.ok, true, JSON.stringify(first));
  const before = db.read('invoices/invoice-same-id');
  const second = await runConvert(db, makePart(150_000, 'INV-OVERWRITE'), owner, undefined, 'different-operation');
  assert.equal(second.ok, false);
  assert.equal((second as { code?: string }).code, 'CONFLICT');
  assert.deepEqual(db.read('invoices/invoice-same-id'), before, 'the existing draft is not overwritten');
  assert.equal(progressFor().leftCents, 150_000);
});

test('the whole of an order with something already invoiced is refused: the part that is left is the only draft', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const progress0 = orderProgress(order as unknown as Estimate, []);
  const partDraft = orderPartInvoice(order as unknown as Estimate, progress0, 100_000, 'Part 1 of order EST-1042');
  const firstPart = await runConvert(db, { id: 'est_1', invoice: { ...partDraft, id: 'invoice-inv-p1', number: 'INV-P1', currency: 'USD' }, postingDay: '2026-12-11', partCents: 100_000 });
  assert.equal(firstPart.ok, true, JSON.stringify(firstPart));
  assert.equal(db.read('estimates/est_1')!.status, 'accepted', 'a part does not convert the order');

  // the whole quote's conversion arrives — its total would bill the invoiced 100_000 a second time
  const whole = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(order, 'INV-W1'), postingDay: '2026-12-12' });
  assert.equal(whole.ok, false, 'the whole conversion is refused');
  if (!whole.ok) {
    assert.equal(whole.code, 'CONFLICT');
    assert.match(String(whole.message), /bill what is left as a part/);
  }
  assert.equal(db.entries('invoices').length, 1, 'no second invoice was made');
  assert.equal(db.read('estimates/est_1')!.status, 'accepted', 'the order is untouched');
});

test('a whole conversion and a part at once: one wins, the other refuses, and one invoice exists', async () => {
  const db = new SerialDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const partRun = (async () => {
    const progress = orderProgress(order as unknown as Estimate, []);
    const draft = orderPartInvoice(order as unknown as Estimate, progress, 100_000, 'Part 1 of order EST-1042');
    return runConvert(db, { id: 'est_1', invoice: { ...draft, id: 'invoice-race-p', number: 'INV-RACE-P', currency: 'USD' }, postingDay: '2026-12-11', partCents: 100_000 });
  })();
  const wholeRun = runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(order, 'INV-RACE-W'), postingDay: '2026-12-11' });
  const outcomes = await Promise.all([partRun, wholeRun]);
  assert.equal(outcomes.filter(outcome => outcome.ok).length, 1, JSON.stringify(outcomes));
  const refusedOutcome = outcomes.find(outcome => !outcome.ok)!;
  assert.equal(refusedOutcome.code, 'CONFLICT', 'whichever lost, it refused as a conflict');
  assert.equal(db.entries('invoices').length, 1, 'one invoice, whichever won');
  const survivor = String(db.entries('invoices')[0].data.number);
  assert.ok(['INV-RACE-P', 'INV-RACE-W'].includes(survivor), 'the survivor is the winner\'s invoice');
  assert.equal(db.read('estimates/est_1')!.status, survivor === 'INV-RACE-P' ? 'accepted' : 'converted',
    'a part leaves the order open; the whole walks the one-way door');
});

test('the conversion link is scoped: missing and foreign are one refusal, and only this quote\'s invoice can be linked or read back', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', quote());
  // an invoice held by ANOTHER workspace, an invoice here that names a different quote, and this
  // quote's own invoice — the three a bookkeeper can pass to estimate.status
  db.seed('invoices/inv_foreign', { id: 'inv_foreign', workspaceId: 'other_ws', number: 'INV-FOREIGN', status: 'draft', amountCents: 250_000, currency: 'USD', metadata: { convertedFromEstimateId: 'est_9' } });
  db.seed('invoices/inv_wrong', { id: 'inv_wrong', workspaceId, number: 'INV-WRONG', status: 'draft', amountCents: 1, currency: 'USD', metadata: { convertedFromEstimateId: 'est_9' } });
  db.seed('invoices/inv_ok', { id: 'inv_ok', workspaceId, number: 'INV-OK', status: 'draft', amountCents: 250_000, currency: 'USD', metadata: { convertedFromEstimateId: 'est_1' } });

  const setLink = (convertedInvoiceId: string) => runStatus(db, { id: 'est_1', status: 'converted', convertedInvoiceId });
  const foreign = await setLink('inv_foreign');
  const missing = await setLink('inv_ghost');
  assert.equal(foreign.ok, false, 'a foreign invoice cannot be linked');
  assert.equal(missing.ok, false, 'a missing invoice cannot be linked');
  if (!foreign.ok && !missing.ok) {
    assert.equal(foreign.code, 'NOT_FOUND');
    assert.equal(missing.code, 'NOT_FOUND');
    assert.equal(String(foreign.message), String(missing.message), 'missing and foreign are one refusal — the id says nothing about another workspace');
  }
  const wrongQuote = await setLink('inv_wrong');
  assert.equal(wrongQuote.ok, false, 'an invoice from another quote cannot be linked');
  if (!wrongQuote.ok) assert.equal(wrongQuote.code, 'INVALID_INPUT');
  assert.equal(db.read('estimates/est_1')!.convertedInvoiceId, undefined, 'the quote names no invoice after every refusal');

  const linked = await setLink('inv_ok');
  assert.equal(linked.ok, true, JSON.stringify(linked));
  assert.equal(db.read('estimates/est_1')!.convertedInvoiceId, 'inv_ok', 'its own invoice links');

  // the read-back (estimate.convert on a converted quote) refuses with the same words
  db.seed('estimates/est_2', quote({ id: 'est_2', status: 'converted', convertedInvoiceId: 'inv_foreign' }));
  db.seed('estimates/est_3', quote({ id: 'est_3', status: 'converted', convertedInvoiceId: 'inv_ghost' }));
  db.seed('estimates/est_4', quote({ id: 'est_4', status: 'converted', convertedInvoiceId: 'inv_wrong' }));
  const readBack = async (estId: string) => runConvert(db, { id: estId, invoice: buildWholeInvoice(quote({ id: estId })), postingDay: '2026-12-11' });
  const readForeign = await readBack('est_2');
  const readMissing = await readBack('est_3');
  assert.equal(readForeign.ok, false, 'a converted quote pointing abroad cannot be read back');
  assert.equal(readMissing.ok, false, 'a converted quote pointing nowhere cannot be read back');
  if (!readForeign.ok && !readMissing.ok) {
    assert.equal(readForeign.code, 'NOT_FOUND');
    assert.equal(readMissing.code, 'NOT_FOUND');
    assert.equal(String(readForeign.message), String(missing.message), 'set and read refuse with the same words');
    assert.equal(String(readMissing.message), String(missing.message), 'set and read refuse with the same words');
  }
  const readWrong = await readBack('est_4');
  assert.equal(readWrong.ok, false, 'an invoice from another quote is not read back as this one\'s');
  if (!readWrong.ok) assert.equal(readWrong.code, 'INVALID_INPUT');
  assert.equal(db.entries('invoices').length, 3, 'no invoice was created by any of it');
});

test('the draft is the quote\'s own line for line: tax, account, item, cost and dimensions cannot be smuggled', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  // a quote that sells a stock item: its derived line carries the item, so dropping or swapping it
  // changes what stock and cost the invoice would move — with the amounts untouched
  const stockQuote = quote({ lines: [{ itemId: 'item-chair', description: 'Five chairs', quantity: 5, unitPriceCents: 50_000, amountCents: 250_000 }] });
  db.seed('estimates/est_1', stockQuote);
  const base = buildWholeInvoice(stockQuote);
  const firstLine = () => ({ ...(base.items as Array<Record<string, unknown>>)[0] });
  const withItem = (changes: Record<string, unknown>) => ({ ...base, items: [{ ...firstLine(), ...changes }] });
  const withoutItem = () => {
    const { itemId: _dropped, ...rest } = firstLine();
    return { ...base, items: [rest] };
  };

  const smuggling: Array<[string, Record<string, unknown>]> = [
    ['a line tax rate', withItem({ taxRate: 15 })],
    ['a revenue account', withItem({ accountId: `${workspaceId}_sales` })],
    ['a reporting dimension', withItem({ dimensions: { Project: 'P1' } })],
    ['a cost snapshot', withItem({ unitCostCents: 4500 })],
    ['the stock item dropped', withoutItem()],
    ['another stock item', withItem({ itemId: 'item-other' })],
    ['the document tax code', { ...base, taxCodeId: 'tax_std' }],
    ['a document tax rate', { ...base, taxRate: 20 }],
    ['a legacy explicit document tax amount', { ...base, taxAmountCents: 2_000 }],
    ['a different workspace stamp', { ...base, workspaceId: 'another-workspace' }],
    ['a different creator stamp', { ...base, uid: 'another-user' }],
    ['an invalid creation timestamp', { ...base, createdAt: 'not-a-timestamp' }],
    ['an unknown future document field', { ...base, futurePostingField: 'unapproved' }],
    ['a discount', { ...base, discountCents: 100 }],
    ['an amount already paid', { ...base, amountPaidCents: 100 }],
    ['a posting stamp', { ...base, posted: true }],
  ];
  for (const [label, invoice] of smuggling) {
    const refused = await runConvert(db, { id: 'est_1', invoice, postingDay: '2026-12-11' });
    assert.equal(refused.ok, false, label);
    if (!refused.ok) {
      assert.equal(refused.code, 'INVALID_INPUT', label);
      assert.match(String(refused.message), /own line|carries fields|already paid|workspace|creator|creation time/, label);
    }
    assert.equal(db.entries('invoices').length, 0, `${label}: nothing was written`);
    assert.notEqual(db.read('estimates/est_1')!.status, 'converted', `${label}: the quote is untouched`);
  }

  // and the untouched converter draft still converts — the strictness is the derivation itself
  const clean = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(stockQuote), postingDay: '2026-12-11' });
  assert.equal(clean.ok, true, JSON.stringify(clean));
  assert.equal(db.entries('invoices').length, 1, 'the quote\'s own draft goes through');
  assert.equal(db.read('estimates/est_1')!.status, 'converted');
});
