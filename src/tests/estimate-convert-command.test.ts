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

import { runRegisteredCommand } from '../server/utils/commandExecutor';
import { estimateStatusCommand } from '../server/commands/estimates';
import type { DomainEventEnvelope } from '../server/events/domainEvents';
import { orderPartInvoice, orderProgress } from '../lib/salesOrders';
import { buildWholeInvoice, quote, runConvert, seedBooks, SerialDb, type Row } from './helpers/estimateConvertTestUtils';
import { MemoryDb, fakeRequest, owner, runnerDependencies, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { addDaysYMD } from '../lib/calendarDate';
import { todayIn } from '../server/services/postingContextLoader';
import type { Estimate } from '../types';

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

test('the quote\'s own lines convert as written, and a refused line names the field that differs', async () => {
  const make = () => {
    const db = new MemoryDb();
    seedBooks(db, workspaceId);
    db.seed('estimates/est_1', quote());
    return db;
  };
  const base = buildWholeInvoice(quote());
  const convert = (db: MemoryDb, items: unknown) => runConvert(db, { id: 'est_1', invoice: { ...base, items }, postingDay: '2026-12-11' });
  const quotedLines = [{ description: 'Five chairs', quantity: 5, unitPriceCents: 50_000, amountCents: 250_000 }];
  const dbQuote = make();
  const fromQuote = await convert(dbQuote, quotedLines);
  assert.equal(fromQuote.ok, true, JSON.stringify(fromQuote));
  const saved = (dbQuote.entries('invoices')[0].data.items as Array<Record<string, unknown>>)[0];
  assert.deepEqual([saved.description, saved.quantity, saved.rateCents, saved.amountCents], ['Five chairs', 5, 50_000, 250_000]);

  const dbCanonical = make();
  assert.equal((await convert(dbCanonical, [{ description: 'Five chairs', quantity: 5, rateCents: 50_000, amountCents: 250_000 }])).ok, true, 'a line without the optional id and accountId converts');

  const dbWrong = make();
  const first = (base.items as Array<Record<string, unknown>>)[0];
  const wrongRate = await convert(dbWrong, [{ ...first, rateCents: 1 }]);
  assert.equal(wrongRate.ok, false);
  assert.match(String((wrongRate as { message?: string }).message), /line 1 differs in rateCents/);
  const wrongDescription = await convert(dbWrong, [{ ...first, description: 'Four chairs' }]);
  assert.match(String((wrongDescription as { message?: string }).message), /line 1 differs in description/);
  const extra = await convert(dbWrong, [{ ...first, taxRateCents: 1250 }]);
  assert.match(String((extra as { message?: string }).message), /line 1 has an extra field taxRateCents/);
  assert.equal(dbWrong.entries('invoices').length, 0, 'refused lines write nothing');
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

test('an accepted order marked expired is still invoiced whole', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const order = quote({ status: 'expired', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid });
  db.seed('estimates/est_1', order);
  const outcome = await runConvert(db, { id: 'est_1', invoice: buildWholeInvoice(order), postingDay: '2026-12-11' });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(db.entries('invoices').length, 1, 'the whole order made its invoice');
  const est = db.read('estimates/est_1')!;
  assert.equal(est.status, 'converted');
  assert.equal(String(est.convertedInvoiceId), String(db.entries('invoices')[0].data.id));
});

test('a bookkeeper accepts a quote that ended yesterday, and a past-date quote still converts in the books', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const bookkeeper = { ...owner, uid: 'book-1', email: 'book@example.test' };
  seedWorkspace(db, workspaceId, { timezone: 'UTC', members: [owner.uid, bookkeeper.uid], roles: { [bookkeeper.uid]: 'bookkeeper' } });
  const yesterday = addDaysYMD(todayIn('UTC'), -1);
  db.seed('estimates/est_1', quote({ status: 'sent', expiryDate: yesterday }));
  const accepted = await runStatus(db, { id: 'est_1', status: 'accepted' }, bookkeeper);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(db.read('estimates/est_1')!.status, 'accepted', 'a late yes from the business is accepted');
  assert.ok(db.read('estimates/est_1')!.orderedAt, 'the acceptance is stamped');

  db.seed('estimates/est_2', quote({ id: 'est_2', status: 'sent', expiryDate: '2020-01-01' }));
  const converted = await runConvert(db, { id: 'est_2', invoice: buildWholeInvoice(quote({ id: 'est_2' }), 'INV-LATE'), postingDay: '2026-12-11' });
  assert.equal(converted.ok, true, JSON.stringify(converted));
  assert.equal(db.read('estimates/est_2')!.status, 'converted', 'a past-date quote converts in the books');
  assert.equal(db.entries('invoices').length, 1, 'only the conversion made an invoice');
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
  if (!tooMuch.ok) {
    assert.equal(tooMuch.code, 'CONFLICT');
    assert.match(tooMuch.message, /left \(\$[\d,]+\.\d\d\)/, 'an amount of money, not a number of cents');
  }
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
      assert.match(String(refused.message), /own line|has an extra field|differs in|missing the field|carries fields|already paid|workspace|creator|creation time/, label);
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

test('a quote line with labels converts only with the same label content, in any key order', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const labels = { section: 'north', location: 'tel-aviv' };
  const quoteWithLabels = quote({ lines: [{ description: 'Consulting', quantity: 1, unitPriceCents: 250_000, amountCents: 250_000, dimensions: labels }] });
  db.seed('estimates/est_1', quoteWithLabels);
  const base = buildWholeInvoice(quoteWithLabels);
  const firstLine = () => ({ ...(base.items as Array<Record<string, unknown>>)[0] });

  const changed = { ...base, items: [{ ...firstLine(), dimensions: { section: 'south', location: 'tel-aviv' } }] };
  const refused = await runConvert(db, { id: 'est_1', invoice: changed, postingDay: '2026-12-11' });
  assert.equal(refused.ok, false, 'another label set is refused');
  if (!refused.ok) {
    assert.equal(refused.code, 'INVALID_INPUT');
    assert.match(String(refused.message), /line 1 differs in dimensions/);
  }
  assert.equal(db.entries('invoices').length, 0);
  assert.notEqual(db.read('estimates/est_1')!.status, 'converted');

  const reordered = { ...base, items: [{ ...firstLine(), dimensions: { location: 'tel-aviv', section: 'north' } }] };
  const accepted = await runConvert(db, { id: 'est_1', invoice: reordered, postingDay: '2026-12-11' });
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(db.entries('invoices').length, 1);
});
