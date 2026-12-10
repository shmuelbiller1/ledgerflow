import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EstimatesView from '../components/sales/EstimatesView';
import PurchaseOrdersView from '../components/purchases/PurchaseOrdersView';
import PaymentsView from '../components/finance/PaymentsView';
import CreditNotesView from '../components/finance/CreditNotesView';
import FixedAssetsView from '../components/assets/FixedAssetsView';
import LoansView from '../components/finance/LoansView';
import { recordLinksFromTool, answerLinkHash, safeAnswerLinks } from '../lib/assistantRecordLinks';
import { parseRecordHash, type RecordType } from '../lib/recordLinks';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { setComponentWorkspace } from './helpers/componentFixtures';

const cases = [
  ['estimates', 'estimate', 'estimates', 'estimate', EstimatesView, { number: 'EST-27', customerName: 'Jade' }],
  ['purchaseOrders', 'purchaseOrder', 'purchase-orders', 'purchase order', PurchaseOrdersView, { poNumber: 'PO-27', vendorName: 'Jade' }],
  ['payments', 'payment', 'payments', 'payment', PaymentsView, { number: 'PAY-27', contactName: 'Jade' }],
  ['creditNotes', 'creditNote', 'credit-notes', 'credit note', CreditNotesView, { number: 'CR-27', customerName: 'Jade' }],
  ['vendorCredits', 'vendorCredit', 'credit-notes', 'vendor credit', CreditNotesView, { number: 'VC-27', vendorName: 'Jade' }],
  ['fixedAssets', 'asset', 'assets', 'asset', FixedAssetsView, { name: 'Jade equipment', assetTag: 'AT-27' }],
  ['loans', 'loan', 'loans', 'loan', LoansView, { lender: 'Jade bank', reference: 'LOAN-27' }],
] as const;
const originalFetch = globalThis.fetch;
let row: Record<string, unknown> | null;
let fail: boolean;
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
beforeEach(() => {
  setComponentWorkspace('viewer', 'USD');
  row = null; fail = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => String(input).includes('/rest/v1/')
    ? reply(fail ? { message: 'Offline' } : row ? [{ id: 'r1', data: row }] : [], fail ? 400 : 200) : reply({})) as typeof fetch;
});
afterEach(async () => { cleanup(); globalThis.fetch = originalFetch; useUIStore.setState({ focusRecord: null }); window.history.replaceState(null, '', '#dashboard'); await getSupabase().auth.dispose(); });

for (const [collection, type, tab, name, Component, data] of cases) {
  test(`${name}: scoped tool link opens an exact, read-only record independent of the list`, async () => {
    const [link] = recordLinksFromTool('get_record', { collection, record: { id: 'r1', ...data } });
    assert.deepEqual(parseRecordHash(answerLinkHash(link)), { tab, record: { type, id: 'r1' } });
    assert.deepEqual(safeAnswerLinks([{ type, id: 'new', label: 'reserved' }]), []);
    row = { workspaceId: 'component-workspace', ...data, status: 'open', amountCents: 990000, secret: 'hidden' };
    useUIStore.setState({ focusRecord: { type: type as RecordType, id: 'r1' } });
    render(<Component />);
    assert.ok(await screen.findByRole('heading', { name: `Linked ${name}` }));
    assert.match(document.body.textContent || '', /Jade/);
    assert.doesNotMatch(document.body.textContent || '', /990000|9,900|hidden/);
    assert.equal(screen.queryByRole('button', { name: /\b(edit|delete|post|send)\b/i }), null);
    assert.ok(screen.getByText(/read-only live record/i));
    assert.equal(screen.getByRole('heading', { name: `Linked ${name}` }).closest('[aria-current]')?.getAttribute('aria-current'), 'true');
  });
  test(`${name}: foreign record is never displayed`, async () => {
    row = { workspaceId: 'another-workspace', ...data };
    useUIStore.setState({ focusRecord: { type: type as RecordType, id: 'r1' } });
    render(<Component />);
    assert.ok(await screen.findByText(`That ${name} was not found in these books.`));
    assert.doesNotMatch(document.body.textContent || '', /Jade/);
  });
}

test('a failed read is retryable; a user switch discards the old exact result', async () => {
  fail = true;
  useUIStore.setState({ focusRecord: { type: 'estimate', id: 'r1' } });
  render(<EstimatesView />);
  assert.ok(await screen.findByText(/could not be checked/));
  fail = false; row = { workspaceId: 'component-workspace', number: 'EST-27' };
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.ok(await screen.findByText('EST-27'));
  row = null;
  const user = useAuthStore.getState().user!;
  act(() => useAuthStore.setState({ user: { ...user, uid: 'other-user' } }));
  assert.equal(screen.queryByText('EST-27'), null);
  assert.ok(await screen.findByText('That estimate was not found in these books.'));
});

test('late read is ignored after a workspace change', async () => {
  let resolveFirst: ((response: Response) => void) | undefined;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).includes('/rest/v1/estimates')) return reply({});
    if (!resolveFirst) return new Promise<Response>(resolve => { resolveFirst = resolve; });
    return reply([]);
  }) as typeof fetch;
  useUIStore.setState({ focusRecord: { type: 'estimate', id: 'r1' } });
  render(<EstimatesView />);
  await waitFor(() => assert.ok(resolveFirst));
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  await act(async () => resolveFirst!(reply([{ id: 'r1', data: { workspaceId: 'component-workspace', number: 'Old estimate' } }])));
  assert.equal(screen.queryByText('Old estimate'), null);
  assert.ok(await screen.findByText('That estimate was not found in these books.'));
});

test('live record identifiers are searchable and disclosed only on their reviewed collection', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, async () => {
  process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
  const { getDb } = await import('../server/db/firestore');
  const { searchRecords, getRecord } = await import('../server/services/sandboxTools');
  const { randomBytes } = await import('node:crypto');
  const db = getDb();
  const workspaceId = `flo11_types_${randomBytes(5).toString('hex')}`;
  const foreign = `${workspaceId}_other`;
  const checks = [
    ['purchaseOrders', 'poNumber', 'PO-8401'],
    ['fixedAssets', 'assetTag', 'AT-8401'],
    ['payments', 'contactName', 'Jade 8401'],
    ['loans', 'lender', 'Lender 8401'],
    ['loans', 'reference', 'LOAN-8401'],
  ] as const;
  const created: Array<[string, string]> = [];
  try {
    for (const [collection, field, value] of checks) {
      for (const [book, suffix] of [[workspaceId, 'own'], [foreign, 'foreign']] as const) {
        const id = `${workspaceId}_${field}_${suffix}`;
        await db.collection(collection).doc(id).set({ workspaceId: book, [field]: value, bankAccountNumber: 'never expose' });
        created.push([collection, id]);
      }
      const result = await searchRecords(db, workspaceId, { text: value, collections: [collection] }, 'live-assistant');
      assert.equal(result.matches.length, 1);
      assert.equal(result.matches[0].record[field], value);
      assert.equal(result.matches[0].record.bankAccountNumber, undefined);
      assert.equal(recordLinksFromTool('search_records', result).length, 1);
      const listed = await getRecord(db, workspaceId, { collection, id: `${workspaceId}_${field}_own` }, 'live-assistant');
      assert.equal((listed.record as Record<string, unknown>)[field], value);
    }
    const wrongId = `${workspaceId}_wrong`;
    await db.collection('customers').doc(wrongId).set({ workspaceId, name: 'Ordinary', poNumber: 'private-po', assetTag: 'private-tag', contactName: 'private-contact', lender: 'private-lender', reference: 'private-reference' });
    created.push(['customers', wrongId]);
    const wrong = await getRecord(db, workspaceId, { collection: 'customers', id: wrongId }, 'live-assistant');
    assert.deepEqual(wrong.record, { id: wrongId, name: 'Ordinary' });
    const result = await searchRecords(db, workspaceId, { text: 'private-po', collections: ['customers'] }, 'live-assistant');
    assert.equal(result.matches.length, 0);
  } finally {
    for (const [collection, id] of created) await db.collection(collection).doc(id).delete();
  }
});
