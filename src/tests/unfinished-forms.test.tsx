/**
 * EASY-6: a form left half-written is on the "Unfinished work" list, "Continue" there opens it filled in without asking
 * again, and estimates and purchase orders are kept too. What was typed in one company never shows up in another.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import UnfinishedWorkPanel from '../components/layout/UnfinishedWorkPanel';
import EstimatesView from '../components/sales/EstimatesView';
import ExpenseClaims from '../components/purchases/ExpenseClaims';
import { makeChartAccount } from './fixtures';
import { continueDraft, draftKey, keptWith, listFormDrafts, takeContinue, writeFormDraft } from '../lib/formDrafts';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const WS = 'component-workspace';
let uid = '';
beforeEach(() => {
  localStorage.clear();
  setComponentWorkspace('owner');
  uid = useAuthStore.getState().user!.uid;
  markComponentCollectionsLoaded('customers', 'estimates', 'payments', 'invoices');
  useLedgerStore.setState({ estimates: [], customers: [{ id: 'c1', name: 'Cedar Studio' }] as never });
  useUIStore.setState({ language: 'en', activeTab: 'dashboard' as never, newRecord: null, focusRecord: null });
});
afterEach(cleanup);

test('the list names each form and whom it is about, only for this person and these books', () => {
  const keep = (form: Parameters<typeof draftKey>[0], value: unknown, id?: string, ws = WS, who: string | undefined = uid) => assert.ok(writeFormDraft(draftKey(form, ws, id, who), value));
  keep('invoice', { invoice: { customerName: 'Cedar Studio' }, items: [] });
  keep('bill', { bill: { vendorName: 'Harbor Print' }, splits: [] }, 'bill-7');
  keep('journal-entry', { description: '', lines: [] });
  keep('invoice', { invoice: { customerName: 'Other company' }, items: [] }, undefined, 'other-books');
  keep('invoice', { invoice: { customerName: 'Other person' }, items: [] }, undefined, WS, 'someone-else');
  localStorage.setItem(`lf_form_draft:${WS}:no-such-form:new:${uid}`, JSON.stringify({ savedAt: Date.now(), value: {} }));
  localStorage.setItem(draftKey('estimate', WS, undefined, uid), 'not json');
  assert.deepEqual(listFormDrafts(uid, WS).map(d => [d.form, d.documentId, d.about]).sort(), [['bill', 'bill-7', 'Harbor Print'], ['invoice', undefined, 'Cedar Studio'], ['journal-entry', undefined, '']]);
  assert.deepEqual(listFormDrafts(null, WS), [], 'without a signed-in person nobody’s own drafts are shown');

  render(<UnfinishedWorkPanel />);
  assert.ok(screen.getByText('New invoice · Cedar Studio'));
  assert.ok(screen.getByText('Changes to bill · Harbor Print'));
  assert.equal(screen.queryByText(/Other/), null);
  fireEvent.click(screen.getByRole('button', { name: 'Continue Changes to bill · Harbor Print' }));
  assert.deepEqual(useUIStore.getState().focusRecord, { type: 'bill', id: 'bill-7' }, 'a saved bill opens on its own page');
  fireEvent.click(screen.getByRole('button', { name: 'Discard New invoice · Cedar Studio' }));
  assert.equal(screen.queryByText('New invoice · Cedar Studio'), null);
  assert.equal(localStorage.getItem(draftKey('invoice', WS, undefined, uid)), null);
});

test('an estimate left for another page is listed, and Continue opens it filled in', async () => {
  const view = render(<><EstimatesView /><UnfinishedWorkPanel /></>);
  fireEvent.click(screen.getByRole('button', { name: 'New Estimate' }));
  await act(async () => { fireEvent.change(screen.getByLabelText('Customer *'), { target: { value: 'c1' } }); });
  await act(async () => { fireEvent.change(screen.getByLabelText(/^Amount \(/), { target: { value: '120' } }); });
  view.unmount(); // going to another page

  render(<UnfinishedWorkPanel />);
  fireEvent.click(screen.getByRole('button', { name: 'Continue New estimate · Cedar Studio' }));
  assert.equal(useUIStore.getState().activeTab, 'estimates');
  cleanup();
  render(<EstimatesView />);
  await waitFor(() => assert.equal((screen.getByLabelText(/^Amount \(/) as HTMLInputElement).value, '120'));
  assert.equal((screen.getByLabelText('Customer *') as HTMLSelectElement).value, 'c1');
  assert.equal(screen.queryByText(/Continue your unsaved/), null, 'it was already answered in the list');
});

test('an expense claim is kept, stays open when its save is refused, and is off the list once it is saved', async () => {
  let answer = false;
  const claims = () => <ExpenseClaims bills={[]} vendors={[]} accounts={[makeChartAccount({ id: 'travel', name: 'Travel', type: 'expense', category: 'Operating Expenses' })]}
    userRole="bookkeeper" uid={uid} currency="USD" onSubmit={async () => answer} onDecide={() => {}} />;
  const view = render(claims());
  fireEvent.click(screen.getByRole('button', { name: 'New expense claim' }));
  fireEvent.change(screen.getByLabelText('Who paid'), { target: { value: 'Dana' } });
  fireEvent.change(screen.getByLabelText('What, line 1'), { target: { value: 'Taxi' } });
  fireEvent.change(screen.getByLabelText('Category, line 1'), { target: { value: 'travel' } });
  fireEvent.change(screen.getByLabelText('Amount, line 1'), { target: { value: '23' } });
  view.unmount(); // going to another page

  const list = render(<UnfinishedWorkPanel />);
  fireEvent.click(screen.getByRole('button', { name: 'Continue New expense claim · Dana' }));
  assert.equal(useUIStore.getState().activeTab, 'purchases');
  list.unmount();
  render(claims());
  await waitFor(() => assert.equal((screen.getByLabelText('Amount, line 1') as HTMLInputElement).value, '23'));
  assert.equal(useUIStore.getState().newRecord, null, 'the link is used once');

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit for approval' })); });
  assert.equal((screen.getByLabelText('What, line 1') as HTMLInputElement).value, 'Taxi', 'a refused save keeps the form and what was typed');
  assert.equal(listFormDrafts(uid, WS).length, 1);

  answer = true;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Submit for approval' })); });
  assert.equal(screen.queryByLabelText('What, line 1'), null);
  assert.equal(listFormDrafts(uid, WS).length, 0);
});

test('a form still open after changing company is not kept in the other one', async () => {
  const first = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [first, { ...first, id: 'second-books', name: 'Second' }] });
  render(<EstimatesView />);
  fireEvent.click(screen.getByRole('button', { name: 'New Estimate' }));
  await act(async () => { fireEvent.change(screen.getByLabelText(/^Amount \(/), { target: { value: '75' } }); });
  await act(async () => { useAuthStore.setState({ currentWorkspaceId: 'second-books' }); });
  await act(async () => { fireEvent.change(screen.getByLabelText(/^Amount \(/), { target: { value: '76' } }); });
  assert.equal(listFormDrafts(uid, 'second-books').length, 0);
  assert.equal(listFormDrafts(uid, WS).length, 1);
});

test('"Continue" answers for one form, once; a value of another shape is not taken back', () => {
  continueDraft('a');
  assert.equal(takeContinue('b'), false);
  assert.equal(takeContinue('a'), true);
  assert.equal(takeContinue('a'), false);
  assert.equal(keptWith({ name: 'x', rows: [{}] }, ['name'], 'rows'), true);
  assert.equal(keptWith({ name: 1, rows: [{}] }, ['name'], 'rows'), false);
  assert.equal(keptWith({ name: 'x', rows: [null] }, ['name'], 'rows'), false);
  assert.equal(keptWith(null, [], 'rows'), false);
});
