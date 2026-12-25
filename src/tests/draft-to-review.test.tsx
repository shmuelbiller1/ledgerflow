/**
 * #1470 B02 and B03: the intended draft opens from the side panel and from a notice, a draft that is gone is
 * said to be gone, another account never sees the last person's draft, and the review names the app that sent a step.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DraftsToReview from '../components/layout/DraftsToReview';
import NotificationDrawer from '../components/layout/NotificationDrawer';
import Sidebar from '../components/layout/Sidebar';
import SandboxReviewView from '../components/ledger/SandboxReviewView';
import { onOpenDrafts, requestDraft, shareOpenDrafts, takeRequestedDraft } from '../lib/draftToReview';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useNotificationStore } from '../stores/useNotificationStore';
import { useUIStore } from '../stores/useUIStore';
import { setComponentWorkspace } from './helpers/componentFixtures';

const WS = 'component-workspace';
const ME = 'test-user';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const draft = (id: string, pendingSteps = 1) => ({ id, createdAt: '2026-12-20T10:00:00Z', expiresAt: '2026-12-27T10:00:00Z', pendingSteps });
const step = (id: string, title: string, submittedApp?: string) => ({
  id, position: 1, command: 'customer.create', input: {}, recordIds: [], dependencies: [], state: 'pending', failureReason: null, inverse: null,
  preview: { title, lines: [], effects: [], allocatedIds: {}, ...(submittedApp ? { submittedApp } : {}) },
});
const context = { workspaceName: 'Test workspace', currency: 'USD', submittedBy: 'test@example.test', source: 'assistant', freshAt: '2026-12-20T10:00:00Z' };

let drafts: ReturnType<typeof draft>[] = [];
let steps: Record<string, ReturnType<typeof step>[]> = {};
let lists = 0;
let holdReview = false;
const originalFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  setComponentWorkspace('owner');
  sessionStorage.clear();
  drafts = [draft(A), draft(B)]; steps = { [A]: [step('s-a', 'Draft A step')], [B]: [step('s-b', 'Draft B step')] }; lists = 0; holdReview = false;
  useNotificationStore.setState({ notifications: [], isDrawerOpen: false });
  useUIStore.setState({ isSidebarOpen: true, language: 'en', activeTab: 'dashboard' });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input).replace(/^.*\/api\/v1/, '');
    if (path === `/workspaces/${WS}/sandboxes`) { lists++; return json({ sandboxes: drafts }); }
    const id = /\/sandboxes\/([0-9a-f-]+)$/.exec(path)?.[1];
    if (id && holdReview) return new Promise<Response>(() => { /* never answers */ });
    if (id && steps[id]) return json({ id, revision: 'r1', steps: steps[id], accepted: [], skipped: [], outcome: 'review', context });
    if (path.endsWith('/tools/run_report')) return json({ accounts: [], totalDebit: 0, totalCredit: 0, isBalanced: true });
    return json({});
  }) as typeof fetch;
});
afterEach(async () => { cleanup(); globalThis.fetch = originalFetch; sessionStorage.clear(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const panel = (onOpen = () => {}) => render(<DraftsToReview workspaceId={WS} uid={ME} label="Assistant drafts" expanded active={false} onOpen={onOpen} />);

test('the side panel counts waiting steps and opens the draft that waits, not an empty one', async () => {
  drafts = [draft(A, 0), draft(B, 3)];
  let opened = 0;
  panel(() => { opened++; });
  fireEvent.click(await screen.findByRole('button', { name: 'Assistant drafts (3)' }));
  assert.equal(opened, 1);
  render(<SandboxReviewView />);
  assert.ok(await screen.findByText('Draft B step'));
  assert.equal(screen.queryByText('Draft A step'), null);
});

test('nothing waiting: the side panel shows nothing; a list read elsewhere updates it without a second read', async () => {
  drafts = [draft(A, 0)];
  panel();
  await waitFor(() => assert.equal(lists, 1));
  assert.equal(screen.queryByTestId('drafts-to-review'), null);
  act(() => shareOpenDrafts(WS, ME, [draft(A, 2)]));
  assert.ok(screen.getByRole('button', { name: 'Assistant drafts (2)' }));
  act(() => shareOpenDrafts(WS, 'someone-else', [draft(B, 9)]));
  assert.ok(screen.getByRole('button', { name: 'Assistant drafts (2)' }), "another person's list is not counted");
  assert.equal(lists, 1);
});

test('the side panel is part of the menu for a person who may draft, and never asks for a view-only person', async () => {
  const menu = () => render(<Sidebar activeTab={'dashboard' as never} setActiveTab={tab => useUIStore.setState({ activeTab: tab })} onLogout={() => {}} projects={[]}
    onNewProject={() => {}} workspaces={useAuthStore.getState().workspaces} currentWorkspaceId={WS} onSelectWorkspace={() => {}} onNewWorkspace={() => {}} onAction={() => {}} />);
  menu();
  fireEvent.click(await screen.findByTestId('drafts-to-review'));
  assert.equal(useUIStore.getState().activeTab, 'sandbox-review');
  assert.equal(takeRequestedDraft(WS, ME), A);
  cleanup();
  lists = 0;
  setComponentWorkspace('viewer');
  menu();
  await act(async () => { await Promise.resolve(); });
  assert.equal(lists, 0);
  assert.equal(screen.queryByTestId('drafts-to-review'), null);
});

test('a notice opens the draft it is about, even when the review page is already open on another one', async () => {
  useNotificationStore.setState({ isDrawerOpen: true, notifications: [{
    id: 'n1', workspaceId: WS, uid: ME, kind: 'draft.ready', title: 'Harbor Mail prepared a bill for you to check', message: 'Nothing is recorded until you accept it.',
    read: true, createdAt: '2026-12-20T10:00:00Z', linkTab: 'sandbox-review', recordId: B,
  }] });
  render(<><SandboxReviewView /><NotificationDrawer /></>);
  assert.ok(await screen.findByText('Draft A step'));
  fireEvent.click(screen.getByRole('button', { name: /Harbor Mail prepared a bill/ }));
  assert.ok(await screen.findByText('Draft B step'));
  assert.equal(useUIStore.getState().activeTab, 'sandbox-review');
});

const bill = (id: string, title: string) => ({ ...step(id, title), command: 'bill.create',
  input: { bill: { vendorId: 'v1', vendorName: 'Juniper Print', number: 'J-1', date: '2026-12-01', dueDate: '2026-12-31', status: 'draft', currency: 'USD', amountCents: 5000, taxAmountCents: 0,
    splits: [{ accountId: 'a1', amountCents: 5000, description: 'Paper' }] } } });

test('a notice about the draft on screen shows the step that was just added to it', async () => {
  render(<SandboxReviewView />);
  await screen.findByText('Draft A step');
  steps[A] = [step('s-a', 'Draft A step'), { ...step('s-new', 'Just added'), position: 2 }];
  act(() => { requestDraft(WS, ME, A); });
  assert.ok(await screen.findByText('Just added'));
});

test('the requested draft opens when the browser keeps no storage', async () => {
  const set = Storage.prototype.setItem;
  Storage.prototype.setItem = () => { throw new Error('storage is switched off'); };
  try {
    requestDraft(WS, ME, B);
    render(<SandboxReviewView />);
    assert.ok(await screen.findByText('Draft B step'));
  } finally { Storage.prototype.setItem = set; }
});

test('a request while a step is open for editing: the other draft can be worked on at once', async () => {
  steps = { [A]: [bill('s-a', 'Draft A bill')], [B]: [bill('s-b', 'Draft B bill')] };
  render(<SandboxReviewView />);
  fireEvent.click(await screen.findByLabelText('Edit Draft A bill'));
  await screen.findByRole('form', { name: 'Edit Draft A bill' });
  act(() => { requestDraft(WS, ME, B); });
  const edit = await screen.findByLabelText('Edit Draft B bill') as HTMLButtonElement;
  assert.equal(edit.disabled, false, 'nothing of draft A holds draft B back');
  assert.equal(screen.queryByText('Unsaved changes — save or cancel before approving.'), null);
});

test('a request while there are unsaved edits waits for them, then opens', async () => {
  steps = { [A]: [bill('s-a', 'Draft A bill')], [B]: [bill('s-b', 'Draft B bill')] };
  render(<SandboxReviewView />);
  fireEvent.click(await screen.findByLabelText('Edit Draft A bill'));
  const form = await screen.findByRole('form', { name: 'Edit Draft A bill' });
  const number = within(form).getByDisplayValue('J-1') as HTMLInputElement;
  fireEvent.change(number, { target: { value: 'J-2' } });
  act(() => { requestDraft(WS, ME, B); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  assert.equal((within(screen.getByRole('form', { name: 'Edit Draft A bill' })).getByDisplayValue('J-2') as HTMLInputElement).value, 'J-2', 'the edit is still there');
  fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
  assert.ok(await screen.findByLabelText('Edit Draft B bill'));
});

test('a requested draft that is closed or expired is said to be gone', async () => {
  drafts = [draft(A)];
  requestDraft(WS, ME, B);
  render(<SandboxReviewView />);
  assert.ok(await screen.findByText('The draft you asked for is closed or has expired.'));
  assert.ok(await screen.findByText('Draft A step'));
});

test('after another account signs in on this tab, neither the last draft nor the last request is used', async () => {
  requestDraft(WS, ME, B);
  render(<SandboxReviewView />);
  assert.ok(await screen.findByText('Draft B step'));
  requestDraft(WS, ME, A);
  await screen.findByText('Draft A step');
  drafts = [draft(A), draft(B)]; holdReview = true;
  act(() => { requestDraft(WS, ME, B); useAuthStore.setState(state => ({ user: { ...state.user!, uid: 'second-user' } })); });
  assert.equal(screen.queryByText('Draft A step'), null, "the last person's steps leave the screen at once");
  await waitFor(() => assert.equal((screen.getByLabelText('Sandbox') as HTMLSelectElement).value, A, 'the first of their own drafts, not the one the last person asked for'));
  assert.equal(takeRequestedDraft(WS, ME), B, "the last person's request was not used");
});

test('the review names the app that sent a step, and Flo for the rest', async () => {
  steps[A] = [step('s-a', 'Sent bill', 'Harbor Mail'), { ...step('s-c', 'Flo step'), position: 2 }];
  render(<SandboxReviewView />);
  await screen.findByText('Sent bill');
  assert.ok(screen.getByText('Harbor Mail, Flo'));
});

test('a screen that opens after the drafts were read knows them at once, and only for its own person and books', () => {
  const heard: string[] = [];
  shareOpenDrafts('late-books', ME, [draft(A, 2)] as never);
  const stops = [['late-books', ME], ['late-books', 'someone-else'], ['other-books', ME]].map(([books, person]) => onOpenDrafts(books, person, list => heard.push(`${books}/${person}:${list.length}`)));
  assert.deepEqual(heard, [`late-books/${ME}:1`]);
  shareOpenDrafts('late-books', ME, []);
  assert.deepEqual(heard, [`late-books/${ME}:1`, `late-books/${ME}:0`]);
  for (const stop of stops) stop();
});
