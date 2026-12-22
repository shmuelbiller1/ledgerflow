/**
 * The editable review screen: server plan/context counts, the typed bill editor (save to the sandbox
 * step route, dirty-state approval block, cancel, error keeps text), selection preview and bulk
 * location edit, reorder, receipt, and the Hebrew RTL labels.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SandboxReviewView from '../components/ledger/SandboxReviewView';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { FetchCall } from './helpers/dom';
import { getSupabase } from '../lib/db/client';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';

const SANDBOX = '11111111-1111-4111-8111-111111111111';
const S1 = '22222222-2222-4222-8222-222222222222';
const S2 = '33333333-3333-4333-8333-333333333333';
const S3 = '44444444-4444-4444-8444-444444444444';
const S4 = '55555555-5555-4555-8555-555555555555';
const S5 = '66666666-6666-4666-8666-666666666666';
const S6 = '77777777-7777-4777-8777-777777777777';
const CALCULATED_FIELDS = ['acceptedCents', 'payableCents', 'paidCents', 'cashCents'] as const;
const trialBalance = { accounts: [{ id: 'ap', name: 'Accounts Payable', code: '2000', type: 'liability', debit: 0, credit: 72000, netSigned: -72000 }], totalDebit: 72000, totalCredit: 72000, isBalanced: true };

const bill = (id: string, position: number, number: string, amountCents: number, projectId: string | null, sourceRef: string, state = 'pending') => ({
  id, position, command: 'bill.create', state, failureReason: null, inverse: null, recordIds: [], dependencies: [],
  input: { bill: {
    vendorId: 'vendor-1', vendorName: 'Northwind Supplies', number, date: '2026-12-01', dueDate: '2026-12-31',
    status: 'pending', currency: 'USD', amountCents, taxAmountCents: 0,
    ...(projectId ? { projectId } : {}), splits: [{ accountId: 'exp', amountCents, description: 'Materials' }],
    metadata: { sourceRef },
  } },
  preview: {
    title: `Bill ${number}`, lines: [`Bill ${number}`], effects: [], allocatedIds: { 'bills:0': `record-${id}` }, entityId: `record-${id}`,
    accounts: [{ accountId: 'ap', accountName: 'Accounts Payable', amountCents }],
  },
});

function fiveLocation(missingFixed: boolean) {
  const h6 = bill(S6, 6, 'E-105', 18_000, missingFixed ? 'location-5' : null, 'E-105');
  const steps = [
    bill(S1, 1, 'E-101', 11_200, 'location-1', 'E-101'),
    bill(S2, 2, 'E-102', 14_600, 'location-2', 'E-102'),
    bill(S3, 3, 'E-102', 14_600, 'location-2', 'E-102'),
    bill(S4, 4, 'E-103', 12_800, 'location-3', 'E-103'),
    bill(S5, 5, 'E-104', 15_400, 'location-4', 'E-104'),
    h6,
  ];
  const ready = missingFixed ? [S1, S2, S4, S5, S6] : [S1, S2, S4, S5];
  const amounts = missingFixed
    ? [{ currency: 'USD', acceptedCents: 72_000, payableCents: 72_000, paidCents: 0, cashCents: 0, calculatedFields: [...CALCULATED_FIELDS], unestablishedFields: [], unestablishedStepIds: [] }]
    : [{ currency: 'USD', acceptedCents: 54_000, payableCents: 54_000, paidCents: 0, cashCents: 0, calculatedFields: [...CALCULATED_FIELDS], unestablishedFields: [], unestablishedStepIds: [] }];
  const skipped = [
    { stepId: S3, reason: 'duplicate', message: 'Duplicate: same evidence as step 2' },
    ...(missingFixed ? [] : [{ stepId: S6, reason: 'dimension-required', message: 'Choose Location' }]),
  ];
  return {
    id: SANDBOX, revision: 'rev-1', outcome: 'review', accepted: [], skipped: [],
    steps,
    context: { workspaceName: 'Northwind Homes', currency: 'USD', submittedBy: 'owner@example.test', source: 'assistant', freshAt: '2026-12-21T10:00:00Z' },
    plan: {
      revision: 'rev-1', readyStepIds: ready, readyRecordCount: ready.length, readyStepCount: ready.length,
      categories: {
        ready, needsInput: missingFixed ? [] : [S6], duplicates: [S3], separateConfirmation: [], completed: [], needsRecheck: [], failed: [],
      },
      skipped, amounts,
    },
  };
}

function stubServer(answers: Record<string, (call: FetchCall) => { status?: number; body: unknown }>): FetchCall[] {
  const calls: FetchCall[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), method: init?.method || 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const key = `${call.method} ${call.url.replace(/^.*\/api\/v1/, '')}`;
    const answer = answers[key]?.(call) ?? { status: 404, body: { status: 'error', message: `No answer for ${key}` } };
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

const baseAnswers = (review: unknown, sandbox = SANDBOX) => ({
  'GET /workspaces/component-workspace/sandboxes': () => ({ body: { sandboxes: [{ id: sandbox, createdAt: '2026-12-21T09:00:00Z', expiresAt: '2026-12-28T09:00:00Z', pendingSteps: 5 }] } }),
  [`GET /workspaces/component-workspace/sandboxes/${sandbox}`]: () => ({ body: review }),
  [`POST /workspaces/component-workspace/sandboxes/${sandbox}/tools/run_report`]: () => ({ body: trialBalance }),
});

function seedLedger() {
  const workspace = setComponentWorkspace('owner', 'USD');
  useAuthStore.setState(s => ({ workspaces: s.workspaces.map(w => w.id === workspace.id
    ? { ...w, dimensions: [{ id: 'project', name: 'Location' }] as never } : w) }));
  useLedgerStore.setState({
    projects: [{ id: 'location-1', name: 'Location 1' }, { id: 'location-2', name: 'Location 2' }, { id: 'location-3', name: 'Location 3' }, { id: 'location-4', name: 'Location 4' }, { id: 'location-5', name: 'Location 5' }] as never,
    accounts: [{ id: 'ap', name: 'Accounts Payable', type: 'liability', category: 'Payables', code: '2000' }, { id: 'exp', name: 'Office Expense', type: 'expense', category: 'Operating', code: '6000' }] as never,
  });
}

describe('Editable sandbox review screen', () => {
  afterEach(async () => { cleanup(); useUIStore.setState({ language: 'en' }); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

  test('five-location summary, typed edit saves to the sandbox step route, and accept-all returns a receipt', async () => {
    seedLedger();
    const initial = fiveLocation(false);
    const fixed = fiveLocation(true);
    let accepted = false;
    const acceptedReview = {
      ...fixed,
      revision: 'rev-2', outcome: 'accepted', accepted: [S1, S2, S4, S5, S6],
      steps: fixed.steps.map(step => step.id === S3 ? step : { ...step, state: 'accepted', inverse: { command: 'bill.delete', input: {} } }),
      plan: {
        ...fixed.plan, revision: 'rev-2', readyStepIds: [], readyStepCount: 0, readyRecordCount: 0,
        categories: { ready: [], needsInput: [], duplicates: [S3], separateConfirmation: [], completed: [S1, S2, S4, S5, S6], needsRecheck: [], failed: [] },
        skipped: [{ stepId: S3, reason: 'duplicate', message: 'Duplicate: same evidence as step 2' }],
        amounts: [],
      },
      receipt: {
        sandboxId: SANDBOX, revision: 'rev-2', decidedBy: 'test-user', decidedAt: '2026-12-21T10:05:00Z',
        accepted: [S1, S2, S4, S5, S6], skipped: [{ stepId: S3, reason: 'duplicate', message: 'Duplicate: same evidence as step 2' }],
        acceptedRecords: 5, acceptedSteps: 5, delivery: 'none', amounts: [{ currency: 'USD', acceptedCents: 72_000, payableCents: 72_000, paidCents: 0, cashCents: 0, calculatedFields: [...CALCULATED_FIELDS], unestablishedFields: [], unestablishedStepIds: [] }],
        outcomes: ['Bill E-101', 'Bill E-102', 'Bill E-103', 'Bill E-104', 'Bill E-105'], empty: false,
      },
    };
    const calls = stubServer({
      ...baseAnswers(initial),
      [`PUT /workspaces/component-workspace/sandboxes/${SANDBOX}/steps/${S6}`]: () => ({ body: fixed }),
      [`POST /workspaces/component-workspace/sandboxes/${SANDBOX}/accept`]: () => { accepted = true; return { body: acceptedReview }; },
      [`GET /workspaces/component-workspace/sandboxes/${SANDBOX}`]: () => ({ body: accepted ? acceptedReview : initial }),
    });
    render(<SandboxReviewView />);
    await screen.findByRole('button', { name: 'Accept all ready steps' });
    assert.ok(screen.getByText('Northwind Homes'));
    assert.ok(screen.getByText('owner@example.test'));
    assert.match(screen.getByRole('button', { name: 'Accept all ready steps' }).textContent || '', /Accept all 4 ready.*\$540\.00/);
    assert.match(document.body.textContent || '', /Duplicate: same evidence as step 2/);
    assert.match(document.body.textContent || '', /Choose Location/);
    assert.match(document.body.textContent || '', /Payable.*\$540\.00/);
    assert.match(document.body.textContent || '', /Paid.*\$0\.00/);

    fireEvent.click(screen.getByLabelText('Edit Bill E-105'));
    const form = await screen.findByRole('form', { name: 'Edit Bill E-105' });
    const projectSelect = within(form).getByLabelText('Location') as HTMLSelectElement;
    fireEvent.change(projectSelect, { target: { value: 'location-5' } });
    await screen.findByText('Unsaved changes — save or cancel before approving.');
    assert.equal(screen.getByRole('button', { name: 'Accept all ready steps' }).hasAttribute('disabled'), true, 'approval waits for the open edit');
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save changes' })); });
    const put = calls.find(call => call.method === 'PUT' && call.url.endsWith(`/steps/${S6}`));
    const putBody = put?.body as { revision: string; input: { bill: Record<string, unknown> } };
    assert.equal(putBody.revision, 'rev-1');
    assert.equal(putBody.input.bill.projectId, 'location-5');
    assert.equal(putBody.input.bill.vendorId, 'vendor-1');
    assert.deepEqual(putBody.input.bill.splits, [{ accountId: 'exp', amountCents: 18_000, description: 'Materials' }]);
    assert.deepEqual(putBody.input.bill.metadata, { sourceRef: 'E-105' });
    await waitFor(() => assert.match(screen.getByRole('button', { name: 'Accept all ready steps' }).textContent || '', /Accept all 5 ready.*\$720\.00/));
    assert.equal(screen.getByRole('button', { name: 'Accept all ready steps' }).hasAttribute('disabled'), false);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Accept all ready steps' })); });
    const accept = calls.find(call => call.url.endsWith('/accept'));
    assert.deepEqual(accept?.body, { revision: 'rev-1' });
    await screen.findByText('Receipt');
    assert.match(document.body.textContent || '', /Accepted records5/);
    assert.match(document.body.textContent || '', /Payable.*\$720\.00/);
    assert.match(document.body.textContent || '', /Paid.*\$0\.00/);
    assert.match(document.body.textContent || '', /No external delivery/);
    assert.match(document.body.textContent || '', /Duplicate: same evidence as step 2/);
  });

  test('the editor keeps text on a save error and Escape cancels without saving; bulk edit, reorder and selection preview call the server plan routes', async () => {
    seedLedger();
    const fixed = fiveLocation(true);
    const three = {
      ...fixed,
      steps: fixed.steps.slice(0, 3).map(step => step.id === S3 ? { ...step, input: fixed.steps[0].input, preview: { ...fixed.steps[0].preview, title: 'Bill E-201' } } : step) as typeof fixed.steps,
      plan: {
        revision: 'rev-1', readyStepIds: [S1, S2], readyRecordCount: 2, readyStepCount: 2,
        categories: { ready: [S1, S2], needsInput: [], duplicates: [S3], separateConfirmation: [], completed: [], needsRecheck: [], failed: [] },
        skipped: [{ stepId: S3, reason: 'duplicate', message: 'Duplicate: same evidence as step 2' }],
        amounts: [{ currency: 'USD', acceptedCents: 25_800, payableCents: 25_800, paidCents: 0, cashCents: 0, calculatedFields: [...CALCULATED_FIELDS], unestablishedFields: [], unestablishedStepIds: [] }],
      },
    };
    let editManyBody: unknown;
    let orderBody: unknown;
    let planBody: unknown;
    let review: typeof three = three;
    const calls = stubServer({
      ...baseAnswers(three),
      [`GET /workspaces/component-workspace/sandboxes/${SANDBOX}`]: () => ({ body: review }),
      [`PUT /workspaces/component-workspace/sandboxes/${SANDBOX}/steps/${S1}`]: () => ({ status: 409, body: { status: 'error', code: 'SANDBOX_INVALID', message: 'The bank account is closed' } }),
      [`POST /workspaces/component-workspace/sandboxes/${SANDBOX}/plan`]: call => {
        planBody = call.body;
        return { body: { ...review, plan: { ...review.plan, selected: { stepIds: [S1, S2], prerequisiteIds: [S1], recordCount: 1, stepCount: 2, skipped: [], amounts: [{ currency: 'USD', acceptedCents: 25_800, payableCents: 25_800, paidCents: 0, cashCents: 0, calculatedFields: [...CALCULATED_FIELDS], unestablishedFields: [], unestablishedStepIds: [] }] } } } };
      },
      [`POST /workspaces/component-workspace/sandboxes/${SANDBOX}/steps/edit-many`]: call => {
        editManyBody = call.body;
        review = { ...three, revision: 'rev-2', plan: { ...three.plan, revision: 'rev-2' }, steps: three.steps.map(step => step.id === S1 ? { ...step, input: { bill: { ...step.input.bill, projectId: 'location-2' } } } : step) as unknown as typeof three.steps };
        return { body: review };
      },
      [`PUT /workspaces/component-workspace/sandboxes/${SANDBOX}/steps/order`]: call => {
        orderBody = call.body;
        return { body: review };
      },
    });
    render(<SandboxReviewView />);
    await screen.findByRole('button', { name: 'Accept all ready steps' });
    fireEvent.click(screen.getByLabelText('Edit Bill E-101'));
    const form = await screen.findByRole('form', { name: 'Edit Bill E-101' });
    const numberInput = within(form).getByLabelText('Bill number') as HTMLInputElement;
    fireEvent.change(numberInput, { target: { value: 'E-101-EDITED' } });
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save changes' })); });
    await screen.findByText('The bank account is closed');
    assert.equal((within(form).getByLabelText('Bill number') as HTMLInputElement).value, 'E-101-EDITED', 'the typed text is kept after a failed save');
    fireEvent.keyDown(form, { key: 'Escape' });
    await waitFor(() => assert.equal(screen.queryByRole('form', { name: 'Edit Bill E-101' }), null));
    assert.equal(calls.filter(call => call.method === 'PUT' && call.url.endsWith(`/steps/${S1}`)).length, 1);

    fireEvent.click(screen.getByLabelText('Select Bill E-101'));
    fireEvent.click(screen.getByLabelText('Select Bill E-102'));
    await waitFor(() => assert.ok(planBody));
    assert.deepEqual(planBody, { stepIds: [S1, S2], revision: 'rev-1' });
    await screen.findByText(/Accept selected 2 · .*includes 1 prerequisites · 1 records, 1 internal steps/);

    fireEvent.change(screen.getByLabelText('Location', { selector: '#bulk-project' }), { target: { value: 'location-2' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apply to selected (2)' })); });
    assert.equal((editManyBody as { revision: string }).revision, 'rev-1');
    assert.deepEqual((editManyBody as { stepIds: string[] }).stepIds, [S1, S2]);
    assert.deepEqual((editManyBody as { patch: unknown }).patch, { projectId: 'location-2' });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move Bill E-101 down' })); });
    await waitFor(() => assert.ok(orderBody));
    assert.equal((orderBody as { revision: string }).revision, 'rev-2');
    assert.deepEqual((orderBody as { stepIds: string[] }).stepIds, [S2, S1, S3]);
  });

  test('a review-changed save keeps the editor mounted and its text when the step moves category', async () => {
    seedLedger();
    const initial = fiveLocation(true);
    const moved = {
      ...initial, revision: 'rev-2', outcome: 'review-changed',
      steps: initial.steps.map(step => step.id === S1 ? { ...step, state: 'needs-recheck' } : step),
      plan: {
        ...initial.plan, revision: 'rev-2', readyStepIds: [S2, S4, S5, S6], readyStepCount: 4, readyRecordCount: 4,
        categories: { ...initial.plan.categories, ready: [S2, S4, S5, S6], needsRecheck: [S1] },
      },
    };
    let review = initial as typeof moved;
    const calls = stubServer({
      ...baseAnswers(initial),
      [`GET /workspaces/component-workspace/sandboxes/${SANDBOX}`]: () => ({ body: review }),
      [`PUT /workspaces/component-workspace/sandboxes/${SANDBOX}/steps/${S1}`]: () => { review = moved; return { body: moved }; },
    });
    render(<SandboxReviewView />);
    await screen.findByRole('button', { name: 'Accept all ready steps' });
    fireEvent.click(screen.getByLabelText('Edit Bill E-101'));
    const form = await screen.findByRole('form', { name: 'Edit Bill E-101' });
    fireEvent.change(within(form).getByLabelText('Bill number'), { target: { value: 'E-101-KEPT' } });
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save changes' })); });
    await screen.findByText('The books changed since review. Review the changes, then try again.');
    assert.ok(calls.some(call => call.method === 'PUT' && call.url.endsWith(`/steps/${S1}`)));
    assert.equal((within(form).getByLabelText('Bill number') as HTMLInputElement).value, 'E-101-KEPT',
      'moving the step to Changed since review does not remount the editor');
  });

  test('multi-split bill and invoice item editors expose explicit line amounts and keep untouched line keys', async () => {
    seedLedger();
    const initial = fiveLocation(true);
    const splitBill = { bill: {
      ...(initial.steps[0].input as { bill: Record<string, unknown> }).bill,
      amountCents: 10_000,
      splits: [
        { accountId: 'exp', amountCents: 6_000, description: 'Part A' },
        { accountId: 'exp', amountCents: 4_000, description: 'Part B' },
      ],
    } };
    const custom = { ...initial, steps: initial.steps.map(step => step.id === S1 ? { ...step, input: splitBill } : step) };
    let body: { input: { bill: { splits: Array<{ accountId: string; amountCents: number; description: string }> } } } | undefined;
    stubServer({
      ...baseAnswers(custom),
      [`PUT /workspaces/component-workspace/sandboxes/${SANDBOX}/steps/${S1}`]: call => {
        body = call.body as typeof body;
        return { body: { ...custom, revision: 'rev-2' } };
      },
    });
    const view = render(<SandboxReviewView />);
    await screen.findByRole('button', { name: 'Accept all ready steps' });
    fireEvent.click(screen.getByLabelText('Edit Bill E-101'));
    const form = await screen.findByRole('form', { name: 'Edit Bill E-101' });
    assert.ok(within(form).getByText('Split lines'));
    fireEvent.change(within(form).getByLabelText('Split 1 amount'), { target: { value: '50' } });
    fireEvent.change(within(form).getByLabelText('Split 2 amount'), { target: { value: '50' } });
    fireEvent.change(within(form).getByLabelText('Split 2 category'), { target: { value: 'ap' } });
    fireEvent.change(within(form).getByLabelText('Split 2 description'), { target: { value: 'Part B edited' } });
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save changes' })); });
    assert.deepEqual(body?.input.bill.splits, [
      { accountId: 'exp', amountCents: 5_000, description: 'Part A' },
      { accountId: 'ap', amountCents: 5_000, description: 'Part B edited' },
    ]);
    view.unmount();

    const invoiceStep = {
      id: S1, position: 1, command: ['invoice', 'create'].join('.'), state: 'pending', failureReason: null, inverse: null, recordIds: [], dependencies: [],
      input: { invoice: { customerId: 'customer-1', customerName: 'Acme', number: 'INV-1', date: '2026-12-01', dueDate: '2026-12-31',
        status: 'sent', currency: 'USD', amountCents: 10_000, items: [
          { itemId: 'item-1', description: 'A', quantity: 1, rateCents: 6_000, amountCents: 6_000 },
          { itemId: 'item-2', description: 'B', quantity: 2, rateCents: 2_000, amountCents: 4_000 },
        ] } },
      preview: { title: 'Invoice INV-1', lines: ['Invoice INV-1'], effects: [], allocatedIds: { 'invoices:0': 'inv-1' }, entityId: 'inv-1',
        accounts: [{ accountId: 'ar', accountName: 'Receivables', amountCents: 10_000 }] },
    };
    const invoiceReview = { ...initial, steps: [invoiceStep], plan: {
      ...initial.plan, readyStepIds: [S1], readyStepCount: 1, readyRecordCount: 1,
      categories: { ready: [S1], needsInput: [], duplicates: [], separateConfirmation: [], completed: [], needsRecheck: [], failed: [] },
      skipped: [], amounts: [{ currency: 'USD', acceptedCents: 10_000, payableCents: 0, paidCents: 0, cashCents: 0, calculatedFields: ['acceptedCents'], unestablishedFields: ['payableCents', 'paidCents', 'cashCents'], unestablishedStepIds: [] }],
    } };
    let invoiceBody: { input: { invoice: { amountCents: number; items: Array<{ itemId: string; description: string; amountCents: number }> } } } | undefined;
    stubServer({
      ...baseAnswers(invoiceReview),
      [`PUT /workspaces/component-workspace/sandboxes/${SANDBOX}/steps/${S1}`]: call => {
        invoiceBody = call.body as typeof invoiceBody;
        return { body: { ...invoiceReview, revision: 'rev-2' } };
      },
    });
    render(<SandboxReviewView />);
    await screen.findByRole('button', { name: 'Accept all ready steps' });
    fireEvent.click(screen.getByLabelText('Edit Invoice INV-1'));
    const invoiceForm = await screen.findByRole('form', { name: 'Edit Invoice INV-1' });
    assert.ok(within(invoiceForm).getByText('Line items'));
    fireEvent.change(within(invoiceForm).getByLabelText('Item 1 amount'), { target: { value: '70' } });
    fireEvent.change(within(invoiceForm).getByLabelText('Item 2 description'), { target: { value: 'B edited' } });
    fireEvent.change(within(invoiceForm).getByLabelText('Amount', { exact: true }), { target: { value: '110' } });
    await act(async () => { fireEvent.click(within(invoiceForm).getByRole('button', { name: 'Save changes' })); });
    assert.equal(invoiceBody?.input.invoice.amountCents, 11_000);
    assert.deepEqual(invoiceBody?.input.invoice.items, [
      { itemId: 'item-1', description: 'A', quantity: 1, rateCents: 7_000, amountCents: 7_000 },
      { itemId: 'item-2', description: 'B edited', quantity: 2, rateCents: 2_000, amountCents: 4_000 },
    ]);
  });

  test('an inventory-linked item quantity is kept and an indivisible amount is refused before save', async () => {
    seedLedger();
    const initial = fiveLocation(true);
    const invoiceStep = {
      id: S1, position: 1, command: ['invoice', 'create'].join('.'), state: 'pending', failureReason: null, inverse: null, recordIds: [], dependencies: [],
      input: { invoice: { customerId: 'customer-1', customerName: 'Acme', number: 'INV-2', date: '2026-12-01', dueDate: '2026-12-31',
        status: 'sent', currency: 'USD', amountCents: 3_000, items: [
          { itemId: 'item-1', description: 'Widgets', quantity: 3, rateCents: 1_000, amountCents: 3_000 },
        ] } },
      preview: { title: 'Invoice INV-2', lines: ['Invoice INV-2'], effects: [], allocatedIds: { 'invoices:0': 'inv-2' }, entityId: 'inv-2',
        accounts: [{ accountId: 'ar', accountName: 'Receivables', amountCents: 3_000 }] },
    };
    const invoiceReview = { ...initial, steps: [invoiceStep], plan: {
      ...initial.plan, readyStepIds: [S1], readyStepCount: 1, readyRecordCount: 1,
      categories: { ready: [S1], needsInput: [], duplicates: [], separateConfirmation: [], completed: [], needsRecheck: [], failed: [] },
      skipped: [], amounts: [{ currency: 'USD', acceptedCents: 3_000, payableCents: 0, paidCents: 0, cashCents: 0, calculatedFields: ['acceptedCents'], unestablishedFields: ['payableCents', 'paidCents', 'cashCents'], unestablishedStepIds: [] }],
    } };
    const calls = stubServer(baseAnswers(invoiceReview));
    render(<SandboxReviewView />);
    await screen.findByRole('button', { name: 'Accept all ready steps' });
    fireEvent.click(screen.getByLabelText('Edit Invoice INV-2'));
    const form = await screen.findByRole('form', { name: 'Edit Invoice INV-2' });
    fireEvent.change(within(form).getByLabelText('Item 1 amount'), { target: { value: '100' } });
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save changes' })); });
    await screen.findByText(/whole-cent rate/);
    assert.equal(calls.some(call => call.method === 'PUT'), false, 'refused item amount never reaches the server');
  });

  test('an untouched split without a description keeps its exact shape when another bill field changes', async () => {
    seedLedger();
    const initial = fiveLocation(true);
    const base = initial.steps[0].input as { bill: Record<string, unknown> };
    const splitBill = { bill: { ...base.bill, amountCents: 10_000, splits: [
      { accountId: 'exp', amountCents: 6_000 },
      { accountId: 'exp', amountCents: 4_000 },
    ] } };
    const custom = { ...initial, steps: initial.steps.map(step => step.id === S1 ? { ...step, input: splitBill } : step) };
    let body: { input: { bill: { vendorName: string; splits: Array<Record<string, unknown>> } } } | undefined;
    stubServer({
      ...baseAnswers(custom),
      [`PUT /workspaces/component-workspace/sandboxes/${SANDBOX}/steps/${S1}`]: call => {
        body = call.body as typeof body;
        return { body: { ...custom, revision: 'rev-2' } };
      },
    });
    render(<SandboxReviewView />);
    await screen.findByRole('button', { name: 'Accept all ready steps' });
    fireEvent.click(screen.getByLabelText('Edit Bill E-101'));
    const form = await screen.findByRole('form', { name: 'Edit Bill E-101' });
    fireEvent.change(within(form).getByLabelText('Vendor'), { target: { value: 'Corrected Vendor' } });
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save changes' })); });
    assert.equal(body?.input.bill.vendorName, 'Corrected Vendor');
    assert.deepEqual(body?.input.bill.splits, splitBill.bill.splits);
    assert.equal('description' in (body?.input.bill.splits[0] ?? {}), false);
  });

  test('five-location plan and receipt mark a non-document posting amount as unavailable instead of zero', async () => {
    seedLedger();
    const base = fiveLocation(true);
    const journal = {
      id: '88888888-8888-4888-8888-888888888888', position: 7, command: ['journal', 'create'].join('.'), state: 'pending', failureReason: null, inverse: null, recordIds: [], dependencies: [],
      input: { transaction: { date: '2026-12-02', description: 'Move cash', lines: [
        { accountId: 'bank', amountCents: 5_000 }, { accountId: 'exp', amountCents: -5_000 }] } },
      preview: { title: 'Journal entry Move cash', lines: ['Move cash'], effects: [], allocatedIds: { 'transactions:0': 'tx-1' }, entityId: 'tx-1',
        accounts: [{ accountId: 'bank', amountCents: 5_000 }, { accountId: 'exp', amountCents: -5_000 }] },
    };
    const unestablished = ['acceptedCents', 'payableCents', 'paidCents', 'cashCents'];
    const amount = { currency: 'USD', acceptedCents: 72_000, payableCents: 72_000, paidCents: 0, cashCents: 0,
      calculatedFields: [], unestablishedFields: unestablished, unestablishedStepIds: [journal.id] };
    const initial = {
      ...base,
      steps: [...base.steps, journal],
      plan: {
        ...base.plan, readyStepIds: [...base.plan.readyStepIds, journal.id], readyStepCount: 6, readyRecordCount: 6,
        categories: { ...base.plan.categories, ready: [...base.plan.categories.ready, journal.id] },
        amounts: [amount],
      },
    };
    const acceptedReview = {
      ...initial, revision: 'rev-2', outcome: 'accepted', accepted: [S1, S2, S4, S5, S6, journal.id],
      steps: initial.steps.map(step => step.id === S3 ? step : { ...step, state: 'accepted', inverse: { command: 'bill.delete', input: {} } }),
      receipt: {
        sandboxId: SANDBOX, revision: 'rev-2', decidedBy: 'test-user', decidedAt: '2026-12-21T10:05:00Z',
        accepted: [S1, S2, S4, S5, S6, journal.id], skipped: [{ stepId: S3, reason: 'duplicate', message: 'Duplicate: same evidence as step 2' }],
        acceptedRecords: 6, acceptedSteps: 6, delivery: 'none', amounts: [amount],
        outcomes: ['Bill E-101', 'Bill E-102', 'Bill E-103', 'Bill E-104', 'Bill E-105', 'Journal entry Move cash'], empty: false,
      },
    };
    let accepted = false;
    stubServer({
      ...baseAnswers(initial),
      [`GET /workspaces/component-workspace/sandboxes/${SANDBOX}`]: () => ({ body: accepted ? acceptedReview : initial }),
      [`POST /workspaces/component-workspace/sandboxes/${SANDBOX}/accept`]: () => { accepted = true; return { body: acceptedReview }; },
    });
    render(<SandboxReviewView />);
    await screen.findByRole('button', { name: 'Accept all ready steps' });
    assert.match(document.body.textContent || '', /Payable.*Unavailable/);
    assert.match(document.body.textContent || '', /Unavailable from these steps: 7\. Journal entry Move cash/);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Accept all ready steps' })); });
    await screen.findByText('Receipt');
    const receipt = screen.getByRole('heading', { name: 'Receipt' }).parentElement as HTMLElement;
    assert.match(receipt.textContent || '', /Unavailable from these steps: 7\. Journal entry Move cash/);
    assert.match(receipt.textContent || '', /Amounts are calculated from the accepted steps' postings/);
  });

  test('Hebrew RTL: review summary, plan counts, reasons and receipt labels are translated', async () => {
    seedLedger();
    useUIStore.setState({ language: 'he' });
    const initial = fiveLocation(false);
    const calls = stubServer(baseAnswers(initial));
    render(<SandboxReviewView />);
    await screen.findByRole('button', { name: 'אישור כל הצעדים המוכנים' });
    assert.ok(calls.length > 0);
    assert.ok(screen.getByText('סיכום הבדיקה'));
    assert.ok(screen.getByText('חברה'));
    assert.ok(screen.getByText('הוגש על ידי'));
    assert.match(screen.getByRole('button', { name: 'אישור כל הצעדים המוכנים' }).textContent || '', /אישור כל 4 המוכנים/);
    assert.match(document.body.textContent || '', /כפילות: אותה ראיה כמו בצעד 2/);
    assert.match(document.body.textContent || '', /בחרו Location/);
    assert.match(document.body.textContent || '', /למסור לספק/);
    assert.doesNotMatch(document.body.textContent || '', /Review summary|Needs your input|Duplicates|Accept all/);
  });
});
