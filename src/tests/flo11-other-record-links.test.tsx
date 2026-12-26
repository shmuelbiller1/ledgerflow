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
import TwoLensesLedger from '../components/ledger/TwoLensesLedger';
import FiscalPeriodManager from '../components/finance/FiscalPeriodManager';
import Vault from '../components/forensics/Vault';
import Reconciliation from '../components/ledger/Reconciliation';
import Inventory from '../components/inventory/Inventory';
import BudgetManager from '../components/planning/BudgetManager';
import TaxManager from '../components/finance/TaxManager';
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
  ['journalEntries', 'journalEntry', 'ledger', 'journal entry', TwoLensesLedger, { description: 'Jade adjustment', date: '2026-01-02' }],
  ['periods', 'period', 'fiscal-periods', 'period', FiscalPeriodManager, { periodId: 'Jade period', status: 'open' }],
  ['documents', 'document', 'vault', 'document', Vault, { name: 'Jade document', mimeType: 'application/pdf' }],
  ['reconciliations', 'reconciliation', 'reconciliation', 'reconciliation', Reconciliation, { statementDate: 'Jade statement', status: 'completed' }],
  ['stockMoves', 'stockMove', 'inventory', 'stock move', Inventory, { itemName: 'Jade chair', kind: 'purchase' }],
  ['budgets', 'budget', 'budgets', 'budget', BudgetManager, { targetId: 'Jade', targetType: 'project', period: '2026' }],
  ['taxRates', 'taxRate', 'taxes', 'tax code', TaxManager, { name: 'Jade sales tax', type: 'Sales', jurisdiction: 'NY' }],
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
afterEach(async () => { cleanup(); window.__ledgerBaseCurrency = 'USD'; globalThis.fetch = originalFetch; useUIStore.setState({ focusRecord: null }); window.history.replaceState(null, '', '#dashboard'); await getSupabase().auth.dispose(); });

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
  test(`${name}: offline, retry, missing and incomplete records are distinct`, async () => {
    fail = true;
    useUIStore.setState({ focusRecord: { type: type as RecordType, id: 'r1' } });
    render(<Component />);
    assert.ok(await screen.findByText(`The linked ${name} could not be checked.`, { exact: false }));
    assert.equal(screen.queryByText(`That ${name} was not found in these books.`), null);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    assert.ok(await screen.findByText(`That ${name} was not found in these books.`));
    assert.equal(screen.queryByRole('heading', { name: `Linked ${name}` }), null);
    // A sparse record is still found; never fill in amounts or fields from a capped list.
    row = { workspaceId: 'component-workspace' };
    act(() => useUIStore.setState({ focusRecord: { type: type as RecordType, id: 'different-record' } }));
    assert.ok(await screen.findByRole('heading', { name: `Linked ${name}` }));
    assert.doesNotMatch(document.body.textContent || '', /9,900|hidden|Jade/);
    assert.ok(screen.getByText(/Related records, derived balances and actions are not shown/));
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
  const { searchRecords, getRecord, listRecords } = await import('../server/services/sandboxTools');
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
    ['periods', 'periodId', '2026-11'],
    ['stockMoves', 'itemName', 'Item 8401'],
    ['taxRates', 'name', 'Sales tax 8401'],
  ] as const;
  const created: Array<[string, string]> = [];
  try {
    for (const [collection, field, value] of checks) {
      for (const [book, suffix] of [[workspaceId, 'own'], [foreign, 'foreign']] as const) {
        const id = `${workspaceId}_${field}_${suffix}`;
        // the program saves fixed assets in `assets`
        const table = collection === 'fixedAssets' ? 'assets' : collection;
        await db.collection(table).doc(id).set({ workspaceId: book, [field]: value, bankAccountNumber: 'never expose' });
        created.push([table, id]);
      }
      const result = await searchRecords(db, workspaceId, { text: value, collections: [collection] }, 'live-assistant');
      assert.equal(result.matches.length, 1);
      assert.equal(result.matches[0].record[field], value);
      assert.equal(result.matches[0].record.bankAccountNumber, undefined);
      assert.equal(recordLinksFromTool('search_records', result).length, 1);
      const listed = await getRecord(db, workspaceId, { collection, id: `${workspaceId}_${field}_own` }, 'live-assistant');
      assert.equal((listed.record as Record<string, unknown>)[field], value);
      const page = await listRecords(db, workspaceId, { collection, fields: [field] }, 'live-assistant');
      assert.ok(page.records.some(record => record[field] === value));
    }
    const wrongId = `${workspaceId}_wrong`;
    await db.collection('customers').doc(wrongId).set({ workspaceId, name: 'Ordinary', poNumber: 'private-po', assetTag: 'private-tag', contactName: 'private-contact', lender: 'private-lender', reference: 'private-reference' });
    created.push(['customers', wrongId]);
    const wrong = await getRecord(db, workspaceId, { collection: 'customers', id: wrongId }, 'live-assistant');
    assert.deepEqual(wrong.record, { id: wrongId, name: 'Ordinary' });
    const result = await searchRecords(db, workspaceId, { text: 'private-po', collections: ['customers'] }, 'live-assistant');
    assert.equal(result.matches.length, 0);
    await assert.rejects(listRecords(db, workspaceId, { collection: 'customers', fields: ['poNumber'] }, 'live-assistant'), /not available/);
  } finally {
    for (const [collection, id] of created) await db.collection(collection).doc(id).delete();
  }
});


for (const [currency, value, expected] of [['USD', 1234, 'USD 12.34'], ['JPY', 1234, 'JPY 1,234'], ['KWD', 1234, 'KWD 1.234'], ['AFN', 1234, 'AFN 1,234']] as const) {
  test(`payment record displays ${currency} stored minor units without using the window fallback`, async () => {
    row = { workspaceId: 'component-workspace', number: 'PAY-27', currency, amountCents: value };
    window.__ledgerBaseCurrency = 'EUR';
    useUIStore.setState({ focusRecord: { type: 'payment', id: 'r1' } });
    render(<PaymentsView />);
    assert.ok(await screen.findByText(expected));
  });
}

test('missing or unsupported currency and malformed amounts never become invented figures', async () => {
  row = { workspaceId: 'component-workspace', number: 'PAY-27', currency: 'XYZ', amountCents: 1234 };
  useUIStore.setState({ focusRecord: { type: 'payment', id: 'r1' } });
  render(<PaymentsView />);
  assert.ok(await screen.findByText('PAY-27'));
  assert.equal(screen.queryByText('Recorded amount'), null);
  assert.ok(screen.getByText(/omitted when their currency is missing or unrecognized/));
});


test('every new record type links only when the draft and live versions match', async () => {
  const { sameInLiveBooks } = await import('../server/services/assistantTurnHandler');
  for (const [collection, type] of cases) {
    const [link] = recordLinksFromTool('get_record', { collection, record: { id: 'r1', name: 'Record' } });
    const base = { workspaceId: 'one', name: 'Record' };
    const db = (data: unknown) => ({ collection: () => ({ doc: () => ({ get: async () => ({ data: () => data }) }) }) }) as never;
    assert.equal((await sameInLiveBooks(db(base), db(base), 'one', [link]))[0].type, type);
    assert.deepEqual(await sameInLiveBooks(db(base), db({ ...base, name: 'Changed' }), 'one', [link]), []);
    assert.deepEqual(await sameInLiveBooks(db(undefined), db(base), 'one', [link]), []);
    assert.deepEqual(await sameInLiveBooks(db({ ...base, workspaceId: 'other' }), db(base), 'one', [link]), []);
  }
});


for (const type of ['creditNote', 'vendorCredit'] as const) {
  test(`${type}: does not display a saved remaining balance as a current derived balance`, async () => {
    row = { workspaceId: 'component-workspace', number: 'C-27', currency: 'USD', amountCents: 10000, remainingCents: 1234 };
    useUIStore.setState({ focusRecord: { type, id: 'r1' } });
    render(<CreditNotesView />);
    assert.ok(await screen.findByRole('heading', { name: type === 'creditNote' ? 'Linked credit note' : 'Linked vendor credit' }));
    assert.ok(screen.getByText('USD 100.00'));
    assert.equal(screen.queryByText('USD 12.34'), null);
    assert.equal(screen.queryByText('Recorded remaining'), null);
  });
}


test('tax code link does not misrepresent a baseline as the current rate', async () => {
  row = { workspaceId: 'component-workspace', name: 'Sales tax', rate: 0.05, components: [{ rate: 0.03 }], timeSeries: [{ rate: 0.2 }] };
  useUIStore.setState({ focusRecord: { type: 'taxRate', id: 'r1' } });
  render(<TaxManager />);
  assert.ok(await screen.findByRole('heading', { name: 'Linked tax code' }));
  assert.ok(screen.getByText(/Rates may change over time or have multiple components/));
  assert.doesNotMatch(document.body.textContent || '', /5%|3%|20%|0\.05|0\.03|0\.2/);
});


test('tax code link distinguishes missing and offline and retries without inventing a rate', async () => {
  fail = true;
  useUIStore.setState({ focusRecord: { type: 'taxRate', id: 'r1' } });
  render(<TaxManager />);
  assert.ok(await screen.findByText(/linked tax code could not be checked/));
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  assert.ok(await screen.findByText('That tax code was not found in these books.'));
  assert.equal(screen.queryByRole('heading', { name: 'Linked tax code' }), null);
});
