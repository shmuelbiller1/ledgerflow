/** In Settings the owner changes what a connected app may do, and allows or declines what is new, without connecting it again. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import AppPermissions from '../components/platform/settings/AppPermissions';
import { PARTNER_OPERATION_NAMES, type PartnerGrantPublic } from '../lib/agentPartnerContract';

afterEach(cleanup);
const grant = (more: Partial<PartnerGrantPublic> = {}) => ({ id: 'g1', clientName: 'Helper', oauthFlow: 'authorization_code_pkce', status: 'active', operations: ['capabilities.read', 'reports.read', 'status.read'], newOperations: [], addSafe: false, ...more }) as unknown as PartnerGrantPublic;
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let sent: Array<Record<string, unknown>> = [];
let listed = 0;
const show = (shown: PartnerGrantPublic, reply = () => answer({ status: 'success', grant: shown })) => {
  sent = []; listed = 0;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body)).permissions as Record<string, unknown>); return reply(); }) as typeof fetch;
  render(<AppPermissions grant={shown} workspaceId="w1" busy={false} onSaved={async () => { listed += 1; }} />);
};
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const box = (name: RegExp) => screen.getByLabelText(name) as HTMLInputElement;

test('only what changed is sent, with what it needs', async () => {
  show(grant());
  await press('Change what it may do');
  assert.equal(box(/Read the main reports/).checked, true);
  assert.equal(box(/See what it is allowed to do/).disabled, true);
  fireEvent.click(box(/Read the main reports/));
  fireEvent.click(box(/Prepare a draft bill/));
  assert.equal(box(/Hand in details/).checked, true);
  fireEvent.click(box(/Switch on safe new abilities/));
  await press('Save');
  assert.deepEqual(sent, [{ grantId: 'g1', seen: [], add: ['evidence.submit', 'bills.propose'], remove: ['reports.read'], addWork: [], removeWork: [], addSafe: true }]);
  assert.equal(listed, 1);
  assert.match(screen.getByRole('status').textContent ?? '', /within 15 minutes/);
});

test('a list read again while the form is open gives nothing back', async () => {
  sent = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body)).permissions as Record<string, unknown>); return answer({ status: 'success' }); }) as typeof fetch;
  const panel = (shown: PartnerGrantPublic) => <AppPermissions grant={shown} workspaceId="w1" busy={false} onSaved={async () => undefined} />;
  const { rerender } = render(panel(grant({ operations: ['capabilities.read', 'reports.read', 'books.read', 'status.read'], addSafe: true })));
  await press('Change what it may do');
  rerender(panel(grant({ operations: ['capabilities.read', 'reports.read', 'support.report', 'status.read'] })));
  fireEvent.click(box(/Read the main reports/));
  await press('Save');
  assert.deepEqual(sent, [{ grantId: 'g1', seen: [], add: [], remove: ['reports.read'], addWork: [], removeWork: [] }]);
});

test('something new is offered by name: allow it, or not now', async () => {
  const fresh = grant({ newOperations: ['support.report'] });
  show(fresh);
  assert.ok(screen.getByText('New: Helper can also do this, if you allow it'));
  assert.ok(screen.getByText(/Tell our support/));
  await press('Allow');
  assert.deepEqual(sent, [{ grantId: 'g1', seen: ['support.report'], add: ['support.report'] }]);
  cleanup();
  show(fresh);
  await press('Not now');
  assert.deepEqual(sent, [{ grantId: 'g1', seen: ['support.report'] }]);
});

test('a key is never offered recording by itself, and a refusal keeps the choices on the screen', async () => {
  show(grant({ oauthFlow: 'connection_key' }), () => answer({ status: 'error', code: 'RECENT_SIGN_IN_REQUIRED', message: 'For your security, sign out and sign in again, then try this once more.' }, 403));
  await press('Change what it may do');
  assert.equal(screen.queryByLabelText(/Record the work it prepared/), null);
  assert.equal(screen.getAllByRole('checkbox').length, PARTNER_OPERATION_NAMES.length - 1 + 1);
  fireEvent.click(box(/Read everything in these books/));
  await press('Save');
  assert.match(screen.getByRole('alert').textContent ?? '', /sign in again/);
  assert.equal(box(/Read everything in these books/).checked, true);
});
