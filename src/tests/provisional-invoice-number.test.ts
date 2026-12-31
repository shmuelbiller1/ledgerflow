import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { invoiceCreateCommand } from '../server/commands/documents';
import { executeCommand } from '../server/utils/commandExecutor';
import { formatDocumentNumber, numberingDocId, resolveSeries } from '../server/services/numberingService';
import { previewNextDocumentNumber } from '../services/documentNumbers';
import { loadGuestCompany } from '../lib/guestCompany';
import { endGuestDatabase, guestRows, guestSession } from '../lib/db/guestDatabase';
import { previewGuestNumber, saveGuestNumbering } from '../lib/guestNumbering';
import { useAuthStore } from '../stores/useAuthStore';
import {
  captureResponse,
  fakeRequest,
  MemoryDb,
  owner,
  runnerDependencies,
  seedBooks,
  SerialDb,
} from './helpers/commandTestUtils';
import type { RequestUser } from '../server/auth/requestUser';

const initialAuth = useAuthStore.getState();
afterEach(() => {
  useAuthStore.getState().setIsGuest(false);
  useAuthStore.setState(initialAuth);
  endGuestDatabase();
});

function seedNumbering(db: MemoryDb, ws: string, nextNumber: number) {
  db.seed(`numberingSeries/${numberingDocId(ws, 'invoice')}`, {
    id: numberingDocId(ws, 'invoice'), workspaceId: ws, type: 'invoice',
    prefix: 'INV-', nextNumber, padding: 4, updatedAt: '2026-01-01T00:00:00.000Z',
  });
}

function invoice(ws: string, id: string, extra: Record<string, unknown> = {}) {
  return {
    id, workspaceId: ws, customerId: `${ws}_c1`, customerName: 'Bright Side Co',
    number: '', date: '2026-12-31', dueDate: '2026-12-31', status: 'draft',
    amountCents: 1000, taxAmountCents: 0, currency: 'USD',
    items: [{ description: 'Consulting', quantity: 1, rateCents: 1000, amountCents: 1000 }],
    ...extra,
  };
}

async function saveInvoice(db: MemoryDb, ws: string, body: Record<string, unknown>, operationId: string) {
  const input = { invoice: body };
  return executeCommand(
    fakeRequest(owner as RequestUser, { workspaceId: ws, input }, operationId),
    captureResponse().response,
    { definition: invoiceCreateCommand, workspaceId: ws, input },
    runnerDependencies(db),
  );
}

describe('provisional invoice numbers', () => {
  test('three previews do not consume a number; the one save takes the first number', async () => {
    const db = new MemoryDb();
    const ws = 'ws-provisional-peek';
    seedBooks(db, ws, 'USD');
    seedNumbering(db, ws, 1);

    const peek = () => {
      const stored = db.read(`numberingSeries/${numberingDocId(ws, 'invoice')}`);
      return formatDocumentNumber(resolveSeries('invoice', stored, db.read(`workspaces/${ws}`), '2026-12-31'));
    };
    assert.deepEqual([peek(), peek(), peek()], ['INV-0001', 'INV-0001', 'INV-0001'], 'opening the form three times shows the same number');
    assert.equal(db.read(`numberingSeries/${numberingDocId(ws, 'invoice')}`)?.nextNumber, 1, 'peeking writes nothing');

    const outcome = await saveInvoice(db, ws, invoice(ws, 'inv-peek'), 'op-peek-save');
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    if (outcome.ok) assert.equal((outcome.data as { documentNumber?: string }).documentNumber, 'INV-0001');
    assert.equal(db.read('invoices/inv-peek')?.number, 'INV-0001');
    assert.equal(db.read(`numberingSeries/${numberingDocId(ws, 'invoice')}`)?.nextNumber, 2);
  });

  test('two invoice saves at the same time get different numbers', async () => {
    const db = new SerialDb();
    const ws = 'ws-provisional-concurrent';
    seedBooks(db, ws, 'USD');
    seedNumbering(db, ws, 10);

    const [first, second] = await Promise.all([
      saveInvoice(db, ws, invoice(ws, 'inv-concurrent-a'), 'op-concurrent-a'),
      saveInvoice(db, ws, invoice(ws, 'inv-concurrent-b'), 'op-concurrent-b'),
    ]);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(second.ok, true, JSON.stringify(second));
    const numbers = [
      (first as { data: { documentNumber: string } }).data.documentNumber,
      (second as { data: { documentNumber: string } }).data.documentNumber,
    ];
    assert.equal(new Set(numbers).size, 2, 'simultaneous saves must not share a number');
    assert.deepEqual([...numbers].sort(), ['INV-0010', 'INV-0011']);
    assert.equal(db.read('invoices/inv-concurrent-a')?.number, (first as { data: { documentNumber: string } }).data.documentNumber);
    assert.equal(db.read('invoices/inv-concurrent-b')?.number, (second as { data: { documentNumber: string } }).data.documentNumber);
  });

  test('a form showing an already-used number saves with a fresh one and the response carries it', async () => {
    const db = new MemoryDb();
    const ws = 'ws-provisional-taken';
    seedBooks(db, ws, 'USD');
    seedNumbering(db, ws, 5);
    db.seed('invoices/inv-existing', invoice(ws, 'inv-existing', { number: 'INV-0005' }));

    const outcome = await saveInvoice(db, ws, invoice(ws, 'inv-taken', { number: 'INV-0005' }), 'op-taken');
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    assert.equal((outcome as { data: { documentNumber?: string } }).data.documentNumber, 'INV-0006');
    assert.equal(db.read('invoices/inv-taken')?.number, 'INV-0006');
    assert.equal(db.read('invoices/inv-existing')?.number, 'INV-0005', 'existing invoice keeps its number');
    assert.equal((db.read('invoices/inv-taken')?.metadata as Record<string, unknown> | undefined)?.provisionalNumber, undefined, 'the provisional marker is not stored');
  });

  test('a provisional marker is not stored and a blank number is allocated by the server', async () => {
    const db = new MemoryDb();
    const ws = 'ws-provisional-marker';
    seedBooks(db, ws, 'USD');
    seedNumbering(db, ws, 20);
    const outcome = await saveInvoice(db, ws, invoice(ws, 'inv-marker', {
      number: 'INV-0020', metadata: { provisionalNumber: true, memo: 'keep me' },
    }), 'op-marker');
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    assert.equal((outcome as { data: { documentNumber?: string } }).data.documentNumber, 'INV-0020');
    assert.equal(db.read('invoices/inv-marker')?.number, 'INV-0020');
    const metadata = db.read('invoices/inv-marker')?.metadata as Record<string, unknown> | undefined;
    assert.equal(metadata?.provisionalNumber, undefined);
    assert.equal(metadata?.memo, 'keep me');
  });

  test('a manual unused number is kept as typed', async () => {
    const db = new MemoryDb();
    const ws = 'ws-provisional-manual';
    seedBooks(db, ws, 'USD');
    seedNumbering(db, ws, 30);
    const outcome = await saveInvoice(db, ws, invoice(ws, 'inv-manual', { number: 'CUSTOM-77' }), 'op-manual');
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    assert.equal((outcome as { data: { documentNumber?: string } }).data.documentNumber, 'CUSTOM-77');
    assert.equal(db.read('invoices/inv-manual')?.number, 'CUSTOM-77');
    assert.equal(db.read(`numberingSeries/${numberingDocId(ws, 'invoice')}`)?.nextNumber, 30, 'manual numbers do not consume the series');
  });
});

describe('provisional invoice numbers in the sample company', () => {
  test('previews do not consume; a guest save allocates the shown number, and a duplicate gets a fresh one', async () => {
    useAuthStore.setState({ user: null, isGuest: false });
    useAuthStore.getState().setIsGuest(true);
    loadGuestCompany();
    const ws = 'guest';
    const existing = guestRows('invoices')[0];
    assert.ok(existing, 'sample has an invoice');
    saveGuestNumbering(ws, 'invoice', { prefix: 'DEMO-', nextNumber: 41, padding: 4 });

    const previews = await Promise.all([
      previewNextDocumentNumber(ws, 'invoice'),
      previewNextDocumentNumber(ws, 'invoice'),
      previewNextDocumentNumber(ws, 'invoice'),
    ]);
    assert.deepEqual(previews, ['DEMO-0041', 'DEMO-0041', 'DEMO-0041']);
    assert.equal(previewGuestNumber(ws, 'invoice'), 'DEMO-0041');
    assert.equal(guestRows('sampleCounters').find(row => row.id.includes('invoice'))?.data.next, 41, 'preview does not change the sample counter');

    const { guestCommandTransport } = await import('../services/commandTransportService');
    const ctx = { workspaceId: ws, actorUid: owner.uid, sampleSession: guestSession() };
    const base = { ...existing.data, workspaceId: ws, date: '2026-12-31', dueDate: '2026-12-31', status: 'draft' };
    const created = await guestCommandTransport.execute('invoice.create', {
      invoice: { ...base, id: 'guest-inv-provisional-a', number: 'DEMO-0041', metadata: { provisionalNumber: true } },
    }, { ...ctx, operationId: 'guest-provisional-a' });
    assert.equal(created.documentNumber, 'DEMO-0041');
    assert.equal(guestRows('invoices').find(row => row.id === 'guest-inv-provisional-a')?.data.number, 'DEMO-0041');
    assert.equal((guestRows('invoices').find(row => row.id === 'guest-inv-provisional-a')?.data.metadata as Record<string, unknown> | undefined)?.provisionalNumber, undefined);
    assert.equal(guestRows('sampleCounters').find(row => row.id.includes('invoice'))?.data.next, 42);

    const taken = await guestCommandTransport.execute('invoice.create', {
      invoice: { ...base, id: 'guest-inv-provisional-b', number: 'DEMO-0041' },
    }, { ...ctx, operationId: 'guest-provisional-b' });
    assert.equal(taken.documentNumber, 'DEMO-0042');
    assert.equal(guestRows('invoices').find(row => row.id === 'guest-inv-provisional-b')?.data.number, 'DEMO-0042');
  });
});
