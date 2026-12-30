/**
 * F-14: a connected app can turn a quote into an invoice whole or in part.
 * The app's request may carry the quote's own lines; the command fills the quote's customer,
 * currency, date, due date and number, and uses the lines the app sent.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

process.env.SYSTEM_SALT ||= 'quote-connector-test-salt-0123456789abc';

import { runConvert, quote, seedBooks } from './helpers/estimateConvertTestUtils';
import { MemoryDb, owner, seedWorkspace, workspaceId } from './helpers/commandTestUtils';
import { calculateDueDate } from '../lib/paymentTerms';

const orderWithTwoLines = () => quote({
  status: 'accepted', orderedAt: '2026-12-01T10:00:00.000Z', orderedBy: owner.uid,
  amountCents: 250_000,
  lines: [
    { description: 'Consulting', quantity: 1, unitPriceCents: 150_000, amountCents: 150_000 },
    { description: 'Design', quantity: 1, unitPriceCents: 100_000, amountCents: 100_000 },
  ],
});

test('a connected app converts a whole quote from the quote\'s own lines and gets the screen\'s draft', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const est = quote();
  db.seed('estimates/est_1', est);
  const sent = {
    id: 'est_1',
    invoice: { status: 'draft', items: est.lines }, // an exact copy of the quote's lines, no id or number
  };
  const result = await runConvert(db, sent);
  assert.equal(result.ok, true, JSON.stringify(result));
  const data = (result as { data: { invoiceId: string; invoiceNumber: string; created: boolean } }).data;
  assert.equal(data.created, true);
  const invoice = db.read(`invoices/${data.invoiceId}`)!;
  assert.equal(invoice.status, 'draft');
  assert.equal(invoice.customerId, est.customerId);
  assert.equal(invoice.customerName, est.customerName);
  assert.equal(invoice.currency, 'USD');
  assert.equal(invoice.amountCents, 250_000);
  assert.equal(invoice.number, data.invoiceNumber);
  assert.match(String(invoice.number), /^INV-\d{4}-\d{4}$/);
  assert.ok(invoice.date);
  assert.equal(invoice.dueDate, calculateDueDate(String(invoice.date), 'net_30'));
  assert.deepEqual((invoice.items as Array<Record<string, unknown>>).map(({ description, quantity, rateCents, amountCents }) => ({ description, quantity, rateCents, amountCents })),
    [{ description: 'Five chairs', quantity: 5, rateCents: 50_000, amountCents: 250_000 }], 'the lines sent are used as sent');
  assert.equal((invoice.metadata as Record<string, unknown>).convertedFromEstimateId, 'est_1');
  assert.equal((invoice.metadata as Record<string, unknown>).convertedFromEstimateNumber, 'EST-1042');

  const after = db.read('estimates/est_1')!;
  assert.equal(after.status, 'converted');
  assert.equal(after.convertedInvoiceId, data.invoiceId);
  const meta = after.metadata as { convertedInvoices: Array<Record<string, unknown>>; openCents?: number };
  assert.deepEqual(meta.convertedInvoices.map(row => ({ id: row.id, number: row.number, amountCents: row.amountCents })),
    [{ id: data.invoiceId, number: data.invoiceNumber, amountCents: 250_000 }], 'the quote links to the invoice it made');
  assert.equal(meta.openCents, 0);
});

test('a connected app bills an accepted order in parts with the lines it asks for, until the order is used up', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const order = orderWithTwoLines();
  db.seed('estimates/est_1', order);
  const part = (line: Record<string, unknown>) => runConvert(db, { id: 'est_1', invoice: { status: 'draft', items: [line] } });

  const first = await part({ description: 'Consulting', quantity: 1, unitPriceCents: 100_000, amountCents: 100_000 });
  assert.equal(first.ok, true, JSON.stringify(first));
  const firstId = (first as { data: { invoiceId: string } }).data.invoiceId;
  const firstInvoice = db.read(`invoices/${firstId}`)!;
  assert.equal(firstInvoice.amountCents, 100_000, 'the invoice carries the part asked for');
  assert.equal((firstInvoice.items as Array<Record<string, unknown>>)[0].description, 'Consulting');
  assert.equal((firstInvoice.items as Array<Record<string, unknown>>)[0].quantity, 1);
  let est = db.read('estimates/est_1')!;
  assert.equal(est.status, 'accepted', 'a part does not close the order');
  assert.equal((est.metadata as Record<string, unknown>).openCents, 150_000);
  assert.equal(((est.metadata as Record<string, unknown>).convertedInvoices as unknown[]).length, 1);

  const second = await part({ description: 'Design', quantity: 1, unitPriceCents: 100_000, amountCents: 100_000 });
  assert.equal(second.ok, true, JSON.stringify(second));
  const secondId = (second as { data: { invoiceId: string } }).data.invoiceId;
  est = db.read('estimates/est_1')!;
  assert.equal(est.status, 'accepted');
  assert.equal((est.metadata as Record<string, unknown>).openCents, 50_000);

  const third = await part({ description: 'Consulting', quantity: 1, unitPriceCents: 50_000, amountCents: 50_000 });
  assert.equal(third.ok, true, JSON.stringify(third));
  const thirdId = (third as { data: { invoiceId: string } }).data.invoiceId;
  est = db.read('estimates/est_1')!;
  assert.equal(est.status, 'converted', 'the part that uses up the order closes it');
  assert.equal(est.convertedInvoiceId, thirdId);
  assert.equal((est.metadata as Record<string, unknown>).openCents, 0);
  assert.deepEqual(((est.metadata as Record<string, unknown>).convertedInvoices as Array<Record<string, unknown>>).map(row => row.id),
    [firstId, secondId, thirdId], 'the quote shows every invoice made from it');
  for (const id of [firstId, secondId, thirdId]) {
    assert.equal((db.read(`invoices/${id}`)!.metadata as Record<string, unknown>).convertedFromEstimateId, 'est_1');
  }

  const tooMany = await part({ description: 'Consulting', quantity: 1, unitPriceCents: 1, amountCents: 1 });
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) assert.equal(tooMany.code, 'CONFLICT');
  assert.equal(db.entries('invoices').length, 3, 'a refusal writes no fourth invoice');
});

test('connector conversion refusals are real, readable and change nothing', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  const est = quote();
  db.seed('estimates/est_1', est);
  const snapshot = () => JSON.stringify({ invoices: db.entries('invoices'), est: db.read('estimates/est_1') });

  const before = snapshot();
  const notAcceptedDb = new MemoryDb();
  seedBooks(notAcceptedDb, workspaceId);
  notAcceptedDb.seed('estimates/est_1', orderWithTwoLines());
  notAcceptedDb.seed('estimates/est_1', quote({ id: 'est_1', number: 'EST-1042', status: 'sent', amountCents: 250_000, lines: orderWithTwoLines().lines as never }));
  const partOnQuote = await runConvert(notAcceptedDb, { id: 'est_1', invoice: { status: 'draft', items: [{ description: 'Consulting', quantity: 1, unitPriceCents: 150_000, amountCents: 150_000 }] } });
  assert.equal(partOnQuote.ok, false);
  if (!partOnQuote.ok) assert.equal(partOnQuote.code, 'CONFLICT');
  if (!partOnQuote.ok) assert.match(partOnQuote.message, /accepted order|accepted quote/i);
  assert.equal(notAcceptedDb.entries('invoices').length, 0);

  const wrongLines = await runConvert(db, { id: 'est_1', invoice: { status: 'draft', items: [{ description: 'Something else', quantity: 1, rateCents: 250_000, amountCents: 250_000 }] } });
  assert.equal(wrongLines.ok, false);
  if (!wrongLines.ok) assert.equal(wrongLines.code, 'INVALID_INPUT');
  if (!wrongLines.ok) assert.match(wrongLines.message, /lines|own line/i);
  assert.equal(snapshot(), before, 'a refused line writes nothing');

  const wrongAmount = await runConvert(db, { id: 'est_1', invoice: { status: 'draft', items: [{ description: 'Five chairs', quantity: 5, unitPriceCents: 50_000, amountCents: 240_000 }] } });
  assert.equal(wrongAmount.ok, false);
  if (!wrongAmount.ok) assert.equal(wrongAmount.code, 'INVALID_INPUT');
  assert.equal(snapshot(), before);

  const foreign = await runConvert(db, { id: 'est_missing', invoice: { status: 'draft', items: est.lines } });
  assert.equal(foreign.ok, false);
  if (!foreign.ok) assert.equal(foreign.code, 'NOT_FOUND');
  if (!foreign.ok) assert.match(foreign.message, /workspace/i);

  seedWorkspace(db, workspaceId, { members: [owner.uid, 'viewer-1'], roles: { 'viewer-1': 'viewer' } });
  const viewer = { uid: 'viewer-1', email: 'viewer@example.test', aal: 'aal2' as const, auth_time: Math.floor(Date.now() / 1000) };
  const refusedViewer = await runConvert(db, { id: 'est_1', invoice: { status: 'draft', items: est.lines } }, viewer);
  assert.equal(refusedViewer.ok, false);
  if (!refusedViewer.ok) assert.equal(refusedViewer.code, 'ROLE_REQUIRED');
  assert.equal(snapshot(), before);
});

test('a part cannot ask for more than the order has left', async () => {
  const db = new MemoryDb();
  seedBooks(db, workspaceId);
  db.seed('estimates/est_1', orderWithTwoLines());
  const first = await runConvert(db, { id: 'est_1', invoice: { status: 'draft', items: [{ description: 'Design', quantity: 1, unitPriceCents: 100_000, amountCents: 100_000 }] } });
  assert.equal(first.ok, true, JSON.stringify(first));
  const before = JSON.stringify({ invoices: db.entries('invoices'), est: db.read('estimates/est_1') });
  const tooMuch = await runConvert(db, { id: 'est_1', invoice: { status: 'draft', items: [{ description: 'Consulting', quantity: 1, unitPriceCents: 150_001, amountCents: 150_001 }] } });
  assert.equal(tooMuch.ok, false);
  if (!tooMuch.ok) assert.equal(tooMuch.code, 'CONFLICT');
  if (!tooMuch.ok) assert.match(tooMuch.message, /left/i);
  assert.equal(JSON.stringify({ invoices: db.entries('invoices'), est: db.read('estimates/est_1') }), before);
  assert.equal(db.entries('invoices').length, 1);
});
