/**
 * #1470 B09, B11 and B15 on the review screen: bulk labels, finding and selecting steps across pages, the
 * match and payment editors, and the way forward for a step without an editor.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SandboxReviewView from '../components/ledger/SandboxReviewView';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';
import { db } from '../firebase';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';

const SANDBOX = '11111111-1111-4111-8111-111111111111';
const BASE = `/workspaces/component-workspace/sandboxes/${SANDBOX}`;
const idOf = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
type Step = { id: string; position: number; command: string; state: string; input: unknown; preview: Record<string, unknown> } & Record<string, unknown>;

const step = (n: number, command: string, title: string, input: unknown, state = 'pending'): Step => ({
  id: idOf(n), position: n, command, state, input, failureReason: null, inverse: null, recordIds: [], dependencies: [],
  preview: { title, lines: [title], effects: [], allocatedIds: {}, entityId: `record-${n}` },
});
const bill = (n: number, vendor: string, state = 'pending') => step(n, 'bill.create', `Bill B-${n} ${vendor}`, { bill: {
  vendorName: vendor, number: `B-${n}`, date: '2026-12-01', dueDate: '2026-12-31', currency: 'USD', amountCents: 1_000, splits: [{ accountId: 'exp', amountCents: 1_000 }] } }, state);

function reviewOf(steps: Step[], needsInput: string[] = []) {
  const ready = steps.filter(row => row.state === 'pending' && !needsInput.includes(row.id)).map(row => row.id);
  return {
    id: SANDBOX, revision: 'rev-1', outcome: 'review', accepted: [], skipped: [], steps,
    context: { workspaceName: 'Northwind Homes', currency: 'USD', submittedBy: 'owner@example.test', source: 'assistant', freshAt: '2026-12-21T10:00:00Z' },
    plan: { revision: 'rev-1', readyStepIds: ready, readyRecordCount: ready.length, readyStepCount: ready.length, skipped: [], amounts: [],
      categories: { ready, needsInput, duplicates: [], separateConfirmation: [], completed: [], failed: [], needsRecheck: steps.filter(row => row.state === 'needs-recheck').map(row => row.id) } },
  };
}

/** `after` is what the server answers once steps are removed. */
function open(review: ReturnType<typeof reviewOf>, after = review) {
  const calls: Array<{ key: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method || 'GET'} ${String(input).replace(/^.*\/api\/v1/, '')}`;
    calls.push({ key, body: typeof init?.body === 'string' ? JSON.parse(init.body) : {} });
    const stepIds = (calls.at(-1)?.body.stepIds ?? []) as string[];
    const body = key === 'GET /workspaces/component-workspace/sandboxes' ? { sandboxes: [{ id: SANDBOX, createdAt: '2026-12-21T09:00:00Z', expiresAt: '2026-12-28T09:00:00Z', pendingSteps: 5 }] }
      : key.endsWith('/tools/run_report') ? { accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true }
        : key.endsWith('/plan') ? { ...review, plan: { ...review.plan, selected: { stepIds, prerequisiteIds: [], recordCount: stepIds.length, stepCount: stepIds.length, skipped: [], amounts: [] } } }
          : key.endsWith('/reject') ? after : review;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  render(<SandboxReviewView />);
  return { sent: (key: string) => calls.filter(call => call.key === key).map(call => call.body) };
}

const shown = () => screen.queryAllByTestId('sandbox-step').length;
const press = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const acceptSelected = () => screen.getByRole('button', { name: /^Accept selected/ });

describe('Reviewing many drafted steps', () => {
  afterEach(async () => { cleanup(); useUIStore.setState({ language: 'en' }); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });
  const seed = (extra: Record<string, unknown> = {}, currency = 'USD') => {
    const workspace = setComponentWorkspace('owner', currency);
    useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => w.id === workspace.id ? { ...w, dimensions: [{ id: 'project', name: 'Project' }, { id: 'vehicle', name: 'Vehicle' }] as never } : w) }));
    useDataNeedsStore.setState({ loaded: { bankLines: true, invoices: true, bills: true } } as never);
    useLedgerStore.setState({ projects: [], transactions: [], bankLines: [], invoices: [], bills: [],
      accounts: [{ id: 'exp', name: 'Office Expense', type: 'expense', code: '6000' }, { id: 'bank', name: 'Bank', type: 'asset', category: 'Cash', code: '1000' }],
      dimensionNodes: [{ id: 'van-1', dimensionId: 'vehicle', description: 'Delivery van' }, { id: 'van-0', dimensionId: 'vehicle', description: 'Sold van', status: 'archived' }], ...extra } as never);
  };

  test('selecting everything found covers every page, stays apart from all ready, and never takes a step the books moved under', async () => {
    seed();
    const steps = Array.from({ length: 60 }, (_, i) => bill(i + 1, i % 2 ? 'Harbor Paper' : 'Summit Tools', i === 59 ? 'needs-recheck' : 'pending'));
    const { sent } = open(reviewOf(steps));
    await screen.findByText('Page 1 of 3');
    assert.equal(shown(), 25);
    fireEvent.change(screen.getByLabelText('Search these steps'), { target: { value: 'harbor' } });
    await screen.findByText('Page 1 of 2');
    screen.getByText(/30 of 60 steps found · 0 selected · 1 changed since review: read and select each one yourself/);
    await press('Select this page (25)');
    await press('Select all 29 found, on every page');
    await waitFor(() => assert.equal(acceptSelected().textContent, 'Accept selected (29)'));
    screen.getByText(/^Selected rows will change: 2\. .* 12\. Bill B-12 Harbor Paper and 23 more$/);
    screen.getByRole('button', { name: 'Accept all ready steps' });
    await press('Next page');
    assert.equal(shown(), 5);
    const harbor = steps.filter((row, i) => i % 2 && row.state === 'pending').map(row => row.id);
    fireEvent.change(screen.getByLabelText('Search these steps'), { target: { value: 'summit' } });
    await screen.findByText(/29 selected but not in this list/);
    await waitFor(() => assert.equal((acceptSelected() as HTMLButtonElement).disabled, false));
    await act(async () => { fireEvent.click(acceptSelected()); });
    assert.deepEqual(sent(`POST ${BASE}/accept`), [{ revision: 'rev-1', stepIds: harbor }], 'all pages, and no step confirmed unread');
  });

  test('a filter in use stays on screen when the draft gets short, so it can be cleared', async () => {
    seed();
    const steps = Array.from({ length: 6 }, (_, i) => bill(i + 1, i ? 'Harbor Paper' : 'Summit Tools'));
    open(reviewOf(steps), reviewOf(steps.slice(1)));
    fireEvent.change(await screen.findByLabelText('Search these steps'), { target: { value: 'summit' } });
    assert.equal(shown(), 1);
    await press('Select this page (1)');
    await press('Remove selected');
    await screen.findByText('No step matches. Change the search or show all steps.');
    fireEvent.change(screen.getByLabelText('Search these steps'), { target: { value: '' } });
    assert.equal(shown(), 5);
    assert.equal(screen.queryByLabelText('Search these steps'), null);
  });

  test('one bulk edit puts a label on bills that still need one; they cannot be accepted until they have it', async () => {
    seed();
    const steps = [bill(1, 'Harbor Paper'), bill(2, 'Harbor Paper'), step(3, 'tasks.create', 'Task Call back', { task: {} })];
    const { sent } = open(reviewOf(steps, [idOf(1), idOf(2)]));
    fireEvent.click(await screen.findByLabelText('Select Bill B-1 Harbor Paper'));
    fireEvent.click(screen.getByLabelText('Select Bill B-2 Harbor Paper'));
    screen.getByText('2 selected cannot be accepted from here yet: they can only be changed or removed.');
    assert.equal((acceptSelected() as HTMLButtonElement).disabled, true);
    assert.equal(screen.queryByLabelText('Search these steps'), null, 'a short draft has no filter');
    const panel = within(screen.getByRole('group', { name: 'Bulk edit' }));
    const vehicle = panel.getByLabelText('Vehicle');
    assert.deepEqual(within(vehicle).getAllByRole('option').map(row => row.textContent), ['—', 'Delivery van']);
    fireEvent.change(vehicle, { target: { value: 'van-1' } });
    await press('Apply to selected (2)');
    assert.deepEqual(sent(`POST ${BASE}/steps/edit-many`), [{ revision: 'rev-1', stepIds: [idOf(1), idOf(2)], patch: { dimensions: { vehicle: 'van-1' } } }]);
    assert.deepEqual(sent(`POST ${BASE}/plan`), [], 'nothing to plan when nothing chosen can be accepted');
  });

  test('a match is moved to another entry that moved the same money', async () => {
    const entry = (id: string, amountCents: number, extra = {}) => ({ id, date: '2026-09-01', description: `Entry ${id}`, currency: 'USD', totalAmountCents: amountCents, type: 'journal', status: 'completed',
      lines: [{ accountId: 'exp', amountCents }, { accountId: 'bank', amountCents: -amountCents }], ...extra });
    const row = (id: string, matchedTransactionId?: string) => ({ id, accountId: 'bank', date: '2026-09-02', description: `Line ${id}`, amountCents: -500, status: matchedTransactionId ? 'matched' : 'pending', matchedTransactionId });
    seed({ transactions: [entry('a', 500), entry('b', 500), entry('taken', 500), entry('void', 500, { status: 'void' }), entry('other-amount', 900)], bankLines: [row('one'), row('two', 'taken')] });
    const operations = [{ id: 'one', type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: 'a' } }, { id: 'a', type: 'updateTransaction', data: { isCleared: true } }];
    const { sent } = open(reviewOf([step(1, 'reconciliations.reconcile', 'Match one', { operations })]));
    fireEvent.click(await screen.findByLabelText('Edit Match one'));
    const entries = screen.getByLabelText('Matched entry');
    assert.deepEqual(within(entries).getAllByRole('option').map(option => (option as HTMLOptionElement).value).sort(), ['a', 'b'], 'not one already matched, void, or of another amount');
    screen.getByText('$5.00', { exact: false, selector: 'bdi' });
    fireEvent.change(entries, { target: { value: 'b' } });
    await press('Save changes');
    assert.deepEqual(sent(`PUT ${BASE}/steps/${idOf(1)}`), [{ revision: 'rev-1', input: { operations: [
      { id: 'one', type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: 'b' } }, { id: 'b', type: 'updateTransaction', data: { isCleared: true } }] } }]);
  });

  test('payment amounts are typed in the currency of the document paid, and are not offered when it is unknown', async () => {
    seed({ invoices: [{ id: 'inv-1', number: 'INV-7', customerName: 'Acme Design', currency: 'JPY', amountCents: 900 }],
      bills: [{ id: 'inv-1', number: 'B-9', vendorName: 'Same id, another list', currency: 'USD', amountCents: 900 }] });
    const pay = (n: number, documentId: string) => step(n, 'payment.apply', `Apply ${documentId}`, { paymentId: 'pay-1', allocations: [{ documentId, documentType: 'invoice', amountCents: 900 }] });
    const { sent } = open(reviewOf([pay(1, 'inv-1'), pay(2, 'inv-gone')]));
    fireEvent.click(await screen.findByLabelText('Edit Apply inv-gone'));
    await screen.findByText(/their currency is not known and the amounts cannot be changed/);
    await press('Cancel');
    fireEvent.click(screen.getByLabelText('Edit Apply inv-1'));
    const amount = screen.getByLabelText('Amount for INV-7 · Acme Design') as HTMLInputElement;
    assert.equal(amount.value, '900', 'yen have no decimals');
    fireEvent.change(amount, { target: { value: '0' } });
    fireEvent.blur(amount);
    await press('Save changes');
    screen.getByText(/Keep an amount on at least one document/);
    assert.deepEqual(sent(`PUT ${BASE}/steps/${idOf(1)}`), [], '900 yen never becomes a payment without a currency');
    fireEvent.change(amount, { target: { value: '450' } });
    fireEvent.blur(amount);
    await press('Save changes');
    assert.deepEqual(sent(`PUT ${BASE}/steps/${idOf(1)}`), [{ revision: 'rev-1', input: { paymentId: 'pay-1', allocations: [{ documentId: 'inv-1', documentType: 'invoice', amountCents: 450 }] } }]);
  });

  test('a document or bank line beyond the loaded lists is read by its id', async t => {
    seed({ transactions: [{ id: 'a', date: '2026-09-01', description: 'Entry a', currency: 'USD', totalAmountCents: 500, type: 'journal', status: 'completed', lines: [{ accountId: 'exp', amountCents: 500 }, { accountId: 'bank', amountCents: -500 }] }] });
    const saved: Record<string, Record<string, unknown>> = {
      'inv-old': { workspaceId: 'component-workspace', number: 'INV-1', customerName: 'Acme Design', currency: 'JPY' },
      'inv-elsewhere': { workspaceId: 'another-workspace', number: 'INV-2', customerName: 'Other books', currency: 'JPY' },
      'line-old': { workspaceId: 'component-workspace', accountId: 'bank', date: '2026-09-02', description: 'Old line', amountCents: -500, status: 'pending' },
    };
    t.mock.method(db, 'client', () => ({ from: () => {
      let id = '';
      const query = { select: () => query, eq: (_: string, value: string) => { id = value; return query; }, maybeSingle: async () => ({ data: saved[id] ? { id, data: saved[id] } : null, error: null }) };
      return query;
    } }) as unknown as ReturnType<typeof db.client>);
    const pay = (n: number, documentId: string) => step(n, 'payment.apply', `Apply ${documentId}`, { paymentId: 'pay-1', allocations: [{ documentId, documentType: 'invoice', amountCents: 900 }] });
    const match = step(3, 'reconciliations.reconcile', 'Match old line', { operations: [{ id: 'line-old', type: 'updateBankLine', data: { status: 'matched', matchedTransactionId: 'a' } },
      { id: 'a', type: 'updateTransaction', data: { isCleared: true, clearedDate: '2026-09-02' } }] });
    open(reviewOf([pay(1, 'inv-old'), pay(2, 'inv-elsewhere'), match]));
    fireEvent.click(await screen.findByLabelText('Edit Apply inv-old'));
    assert.equal((await screen.findByLabelText('Amount for INV-1 · Acme Design') as HTMLInputElement).value, '900');
    await press('Cancel');
    fireEvent.click(screen.getByLabelText('Edit Apply inv-elsewhere'));
    await screen.findByText(/their currency is not known and the amounts cannot be changed/);
    assert.equal(screen.queryByText(/Other books/), null);
    await press('Cancel');
    fireEvent.click(screen.getByLabelText('Edit Match old line'));
    await screen.findByText(/Old line/, { selector: 'bdi' });
    assert.equal((screen.getByLabelText('Matched entry') as HTMLSelectElement).value, 'a');
  });

  test('a step without an editor says so, holds nothing up, and can be removed from there', async () => {
    seed();
    const { sent } = open(reviewOf([step(1, 'tasks.create', 'Task Call back', { task: {} })]));
    fireEvent.click(await screen.findByLabelText('Edit Task Call back'));
    screen.getByText(/No editor is available for this step yet/);
    assert.equal((screen.getByRole('button', { name: 'Accept all ready steps' }) as HTMLButtonElement).disabled, false);
    assert.equal(screen.queryByText(/Unsaved changes/), null);
    await press('Remove this step');
    assert.deepEqual(sent(`POST ${BASE}/reject`), [{ revision: 'rev-1', stepIds: [idOf(1)] }]);
  });
});
