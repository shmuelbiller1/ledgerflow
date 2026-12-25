/**
 * #1333 P0.4: idempotent part billing and milestone marking inside `estimate.convert`.
 *
 * These tests hold the command to one invoice per part or milestone, replay of a lost response,
 * replacement of a voided part, and the refusal of a changed line, id or milestone.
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

