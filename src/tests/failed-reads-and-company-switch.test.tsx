/**
 * What a screen shows when the server says no, or when another company is opened while an answer is on its way:
 * never the last company's plan or keys, never a status that was not saved (docs/BUG_PATTERNS.md, silent-catch and
 * unchecked-write rows).
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import BillingSettings from '../components/platform/settings/BillingSettings';
import { ApiHubBilling } from '../components/platform/ApiHubBilling';
import SystemCommandCenter from '../components/platform/SystemCommandCenter';
import SupportView from '../components/support/SupportView';
import { useApiHubModel } from '../components/platform/useApiHubModel';
import { toast } from 'sonner';
import { auth } from '../firebase';
import { useAuthStore } from '../stores/useAuthStore';
import { useSupportStore } from '../stores/useSupportStore';
import type { SupportTicket } from '../types';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';
import { SAMPLE_UID, SAMPLE_WORKSPACE_ID } from '../lib/db/guestDatabase';

afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const json = (body: unknown, status = 200) => Response.json(body as object, { status });

/** Two companies of one owner; the first is open. */
function twoCompanies() {
  const first = setComponentWorkspace('owner');
  const second = { ...first, id: 'second-workspace', name: 'Second workspace' };
  useAuthStore.setState({ workspaces: [first, second] });
  return { first, second };
}

test('Settings, Billing: a plan that could not be read is said, cannot be bought over, and can be tried again', async t => {
  setComponentWorkspace('owner');
  let fail = true;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => (String(input).includes('/billing/status')
    ? (fail ? json({ message: 'busy' }, 503) : json({ plan: 'pro', effectivePlan: 'pro', hasSubscription: true, checkoutReady: true }))
    : json({ status: 'success' })));
  render(<BillingSettings />);
  await waitFor(() => assert.ok(screen.getByText(/The plan could not be loaded/)), { timeout: 15_000 });
  for (const button of screen.getAllByRole('button', { name: /^Upgrade to/ })) assert.equal((button as HTMLButtonElement).disabled, true);
  fail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Load the plan again' }));
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Manage Portal' })));
  assert.equal(screen.queryByText(/The plan could not be loaded/), null);
});

test('Settings, Billing: a slow answer for the first company does not land under the second one', async t => {
  const { second } = twoCompanies();
  let answerFirst: (r: Response) => void = () => {};
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.includes('/billing/status')) return json({ status: 'success' });
    if (url.includes(second.id)) return json({ plan: 'free', effectivePlan: 'free', hasSubscription: false, checkoutReady: true });
    return new Promise<Response>(resolve => { answerFirst = resolve; });
  });
  render(<BillingSettings />);
  act(() => useAuthStore.setState({ currentWorkspaceId: second.id }));
  await waitFor(() => assert.ok(screen.getByText(/No Stripe subscription is recorded/)));
  await act(async () => { answerFirst(json({ plan: 'enterprise', effectivePlan: 'enterprise', hasSubscription: true })); await new Promise(r => setTimeout(r, 20)); });
  assert.equal(screen.queryByRole('button', { name: 'Manage Portal' }), null);
  assert.ok(screen.getByText(/No Stripe subscription is recorded/));
});

test('Settings, Billing: a guest who picks a plan is asked to sign in', t => {
  const books = setComponentWorkspace('owner');
  useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: SAMPLE_WORKSPACE_ID, workspaces: [{ ...books, id: SAMPLE_WORKSPACE_ID, uid: SAMPLE_UID }] });
  auth.currentUser = null;
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => { calls.push(String(input)); return json([]); });
  const said = t.mock.method(toast, 'info', () => '');
  render(<BillingSettings />);
  const upgrade = screen.getAllByRole('button', { name: /^Upgrade to/ })[0] as HTMLButtonElement;
  assert.equal(upgrade.disabled, false);
  fireEvent.click(upgrade);
  assert.deepEqual(said.mock.calls.map(call => call.arguments[0]), ['Sign in to choose a plan.']);
  assert.equal(calls.some(url => url.includes('/billing/checkout')), false);
});

test('API page: opening another company clears the first one\'s plan and requests, even when the new reads fail', async t => {
  const { first, second } = twoCompanies();
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes(second.id)) return json({ message: 'busy' }, 503);
    if (url.includes('/billing/status')) return json({ plan: 'pro', effectivePlan: 'pro', effectiveSeatLimit: 25 });
    if (url.includes('/api/v1/logs')) return json([{ id: 'r1', path: '/api/v1/status', method: 'GET', statusCode: 200 }]);
    return json([]);
  });
  const { result } = renderHook(() => useApiHubModel());
  await waitFor(() => { assert.equal(result.current.billing?.effectivePlan, 'pro'); assert.equal(result.current.apiLogs.length, 1); });
  assert.equal(result.current.currentWorkspaceId, first.id);
  act(() => useAuthStore.setState({ currentWorkspaceId: second.id }));
  assert.equal(result.current.billing, null);
  assert.equal(result.current.apiLogs.length, 0);
  await waitFor(() => assert.ok(result.current.billingError), { timeout: 15_000 });
  render(<ApiHubBilling model={result.current} />);
  assert.ok(screen.getByRole('alert').textContent?.includes('The plan could not be loaded'));
  assert.ok(screen.getByRole('button', { name: 'Load the plan again' }));
});

test('API page: a sandbox answer for the first company does not show under the second one', async t => {
  const { second } = twoCompanies();
  let answer: (r: Response) => void = () => {};
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => (String(input).includes('/api/v1/status')
    ? new Promise<Response>(resolve => { answer = resolve; }) : json([])));
  const { result } = renderHook(() => useApiHubModel());
  let run: Promise<unknown> = Promise.resolve();
  act(() => { run = result.current.runSandboxRequest(); });
  await waitFor(() => assert.equal(result.current.sandboxLoading, true));
  act(() => result.current.setSandboxSelectedKey('lf_id_first.secret'));
  act(() => useAuthStore.setState({ currentWorkspaceId: second.id }));
  assert.equal(result.current.sandboxSelectedKey, '', 'the first company\'s key is not kept for the second');
  await act(async () => { answer(json({ company: 'first' })); await run; });
  assert.equal(result.current.sandboxResult, null);
  assert.equal(result.current.sandboxStatus, null);
  assert.equal(result.current.sandboxLoading, false);
});

test('Support: a status that was not saved goes back to what it was', async t => {
  const workspace = setComponentWorkspace('owner');
  useAuthStore.setState({ isAdmin: true });
  const ticket = { id: 'ticket-1', workspaceId: workspace.id, uid: 'test-user', subject: 'Question', status: 'open', createdAt: '2026-12-01T00:00:00Z', lastMessageAt: '2026-12-01T00:00:00Z' } as unknown as SupportTicket;
  useSupportStore.setState({ tickets: [ticket], messages: [], selectedTicketId: ticket.id });
  const said: string[] = [];
  const realAlert = globalThis.alert;
  globalThis.alert = window.alert = (m?: unknown) => { said.push(String(m)); };
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/commands/support.status')) return json({ ok: false, message: 'not allowed' }, 403);
    return json(url.includes('/supportTickets') ? [{ id: ticket.id, data: ticket, updated_at: ticket.createdAt }] : []);
  });
  try {
    render(<SupportView />);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark done' }));
    await waitFor(() => assert.equal(said.length, 1), { timeout: 15_000 });
    const status = () => useSupportStore.getState().tickets.find(row => row.id === ticket.id)?.status;
    assert.equal(status(), 'open');
    // two changes on their way, both refused: back to what the server has, not to the first change
    fireEvent.click(screen.getByRole('button', { name: 'Mark done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => assert.equal(said.length, 3));
    assert.equal(status(), 'open');
  } finally {
    globalThis.alert = window.alert = realAlert;
    useAuthStore.setState({ isAdmin: false });
    cleanup();
    await getSupabase().removeAllChannels();
  }
});

test('Admin console: a price typed while the last save is on its way is kept', async t => {
  setComponentWorkspace('owner');
  const config = { creditCostMultiplier: 1, quotaCentsMultiplier: 1, bypassBilling: false, customKeyCreditCharge: 10, customKeyCentsCharge: 0, maxRegistrationLimit: 100, freeWorkspaceTxCap: 100 };
  let answer: (r: Response) => void = () => {};
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/admin/telemetry') return json({ status: 'success', tenants: [], liveLogs: [] });
    if (url === '/api/v1/admin/users') return json({ status: 'success', users: [] });
    if (url === '/api/v1/admin/global-config' && init?.method === 'PUT') return new Promise<Response>(resolve => { answer = resolve; });
    return json({ status: 'success', globalAdminConfig: config });
  });
  render(<SystemCommandCenter />);
  const save = () => screen.getByRole('button', { name: /Save baseline pricing/ }) as HTMLButtonElement;
  await waitFor(() => assert.equal(save().disabled, false));
  const field = () => save().closest('form')!.querySelector('input[type="number"], input[inputmode="decimal"], input[type="text"]') as HTMLInputElement;
  fireEvent.change(field(), { target: { value: '2' } });
  fireEvent.submit(save().closest('form')!);
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Save baseline pricing' }) as HTMLButtonElement).disabled, true));
  fireEvent.change(field(), { target: { value: '3' } });
  await act(async () => { answer(json({ status: 'success', data: { ...config, creditCostMultiplier: 2 } })); await new Promise(r => setTimeout(r, 20)); });
  assert.equal(Number(field().value), 3);
});

test('Admin console: a save that ends after the filter was changed re-reads the new filter', async t => {
  setComponentWorkspace('owner');
  const person = { uid: 'person-1', email: 'person@example.test', role: 'client', accountStatus: 'active' };
  const reads: string[] = [];
  let answer: ((r: Response) => void) | undefined;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/admin/telemetry') return json({ status: 'success', tenants: [], liveLogs: [] });
    if (init?.method === 'PUT') return new Promise<Response>(resolve => { answer = resolve; });
    if (url.startsWith('/api/v1/admin/users')) { reads.push(url); return json({ status: 'success', users: [person] }); }
    return json({ status: 'success' });
  });
  render(<SystemCommandCenter />);
  fireEvent.click(screen.getByRole('button', { name: 'Deep User Matrix' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Modify' }));
  fireEvent.submit(screen.getByRole('button', { name: 'Deploy Directives' }).closest('form')!);
  await waitFor(() => assert.ok(answer, 'the save is on its way'));
  const status = screen.getAllByRole('combobox', { hidden: true }).find(box => [...box.querySelectorAll('option')].some(o => o.textContent === 'Any status'))!;
  fireEvent.change(status, { target: { value: 'suspended' } });
  await waitFor(() => assert.match(reads.at(-1)!, /status=suspended/));
  const before = reads.length;
  await act(async () => { answer?.(json({ status: 'success' })); });
  await waitFor(() => assert.ok(reads.length > before));
  for (const url of reads.slice(before)) assert.match(url, /status=suspended/);
});
