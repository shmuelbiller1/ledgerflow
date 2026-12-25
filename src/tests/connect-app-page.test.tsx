/** The page where a person lets an outside assistant in: plain words, nothing extra ticked, a real "no". */
import './helpers/dom';
import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import fs from 'node:fs';
import { useAuthStore } from '../stores/useAuthStore';
import OAuthAuthorizePage from '../components/OAuthAuthorizePage';
import { forgetConnectLink, rememberConnectLink, takeConnectLink } from '../lib/pendingConnect';

const LINK = `/oauth/authorize?${new URLSearchParams({
  client_id: 'lfapp_abcdefghijklmnop1234', redirect_uri: 'https://assistant.example/callback', response_type: 'code', state: 's1',
  code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', scope: 'capabilities.read reports.read evidence.submit bills.propose support.report status.read',
})}`;
const savedFetch = globalThis.fetch;
let sent: Record<string, unknown> | undefined;
let registeredFor: string | undefined;

const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

describe('connecting an outside assistant', () => {
  beforeEach(() => {
    sent = undefined;
    registeredFor = undefined;
    window.history.replaceState(null, '', LINK);
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/oauth/client?')) return Response.json({ status: 'success', client: { client_name: 'Helpful Robot', redirect_uris: ['https://assistant.example/callback'], ...(registeredFor ? { scope: registeredFor } : {}) } });
      if (url.endsWith('/oauth/authorize')) { sent = JSON.parse(String(init?.body)); return Response.json({ status: 'error', code: 'INVALID_INPUT', message: 'stopped here by the test' }, { status: 400 }); }
      return Response.json({});
    }) as typeof fetch;
    useAuthStore.setState({
      isGuest: false, user: { uid: 'u1' } as never, currentWorkspaceId: 'w2',
      workspaces: [{ id: 'w1', name: 'Harbor Bakery', uid: 'u1', roles: { u1: 'owner' } }, { id: 'w2', name: 'Client Books', uid: 'other', roles: { u1: 'accountant' } }] as never,
    });
  });
  afterEach(() => { cleanup(); globalThis.fetch = savedFetch; window.history.replaceState(null, '', '/'); });

  test('says the name is the app\'s own claim, where you go next, and ticks only reading', async () => {
    render(<OAuthAuthorizePage />);
    await screen.findByText(/calls itself “Helpful Robot”/);
    assert.ok(screen.getByText(/can't vouch for this one/));
    assert.ok(screen.getByText(/you go back to: assistant\.example/));
    assert.equal(box(/Read the main reports/).checked, true);
    assert.equal(box(/Prepare a draft bill.*the app asked for this/).checked, false);
    assert.equal(box(/Hand in details/).checked, false);
  });

  test('an app that prepares work can be kept to some kinds of it', async () => {
    render(<OAuthAuthorizePage />);
    await screen.findByText(/Helpful Robot/);
    assert.equal(screen.queryByRole('checkbox', { name: /^Stock$/ }), null);
    fireEvent.click(box(/Prepare invoices, entries, payments/));
    assert.equal(box(/^Stock$/).checked, true);
    for (const kind of [/^Purchases/, /^Payments/, /^Bank lines/, /^Entries/, /^Stock$/, /^Projects/, /^Files/]) fireEvent.click(box(kind));
    assert.equal(box(/^Sales/).disabled, true, 'one kind always stays');
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => assert.ok(sent));
    assert.deepEqual(sent!.work, ['sales']);
  });

  test('an app may record by itself up to the amount typed here; without one it asks every time', async () => {
    const books = { id: 'w1', name: 'Harbor Bakery', uid: 'u1', currency: 'KWD', roles: { u1: 'owner' } };
    useAuthStore.setState({ workspaces: [books] as never });
    const patched: Array<{ url: string; body: unknown }> = [];
    const usual = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/oauth/authorize')) return Response.json({ status: 'success', redirectUrl: '#back', grantId: 'grant_1', codeExpiresAt: '' });
      if (url.endsWith('/recording')) { patched.push({ url, body: JSON.parse(String(init?.body)) }); return Response.json({ status: 'error', code: 'X', message: 'not now' }, { status: 409 }); }
      return usual(input as RequestInfo, init);
    }) as typeof fetch;
    render(<OAuthAuthorizePage />);
    await screen.findByText(/Helpful Robot/);
    assert.equal(screen.queryByLabelText(/Record without asking/), null);
    fireEvent.click(box(/Prepare invoices, entries, payments/));
    fireEvent.click(box(/Record the work it prepared by itself/));
    const amount = screen.getByLabelText('Record without asking, up to (KWD)');
    fireEvent.change(amount, { target: { value: '12.500' } });
    fireEvent.blur(amount);
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await screen.findByText(/it will ask every time.*not now/);
    assert.deepEqual(patched, [{ url: '/api/v1/workspaces/w1/connected-apps/grant_1/recording', body: { mode: 'record_alone', enabled: true, askAboveCents: 12500 } }]);
    assert.ok(screen.getByRole('link', { name: 'Continue to the app' }), 'the app is connected all the same');
  });

  test('it goes in the books under the name the owner gives it', async () => {
    render(<OAuthAuthorizePage />);
    await screen.findByText(/Helpful Robot/);
    const name = screen.getByLabelText(/What to call it/) as HTMLInputElement;
    assert.equal(name.value, 'Helpful Robot');
    fireEvent.change(name, { target: { value: 'Month-end helper' } });
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => assert.equal(sent?.name, 'Month-end helper'));
  });

  test('only books you own are offered; drafting brings handing in; the length is sent', async () => {
    render(<OAuthAuthorizePage />);
    await screen.findByText(/Helpful Robot/);
    const books = screen.getByLabelText('Set of books') as HTMLSelectElement;
    assert.deepEqual([...books.options].map(option => option.text), ['Harbor Bakery']);
    fireEvent.click(box(/Prepare a draft bill/));
    assert.equal(box(/Hand in details/).checked, true);
    fireEvent.change(screen.getByLabelText(/Stop access after/), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => assert.ok(sent));
    assert.equal(sent!.workspaceId, 'w1');
    assert.equal(sent!.expiresInDays, 7);
    assert.equal(sent!.scope, 'capabilities.read reports.read evidence.submit bills.propose support.report status.read');
    await screen.findByText(/stopped here by the test/);
  });

  test('an app that registered for reports only is offered no more than that and reporting a problem, and can still be allowed', async () => {
    registeredFor = 'reports.read';
    render(<OAuthAuthorizePage />);
    await screen.findByText(/Helpful Robot/);
    assert.equal(screen.queryByRole('checkbox', { name: /Prepare a draft bill/ }), null);
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => assert.ok(sent));
    assert.equal(sent!.scope, 'capabilities.read reports.read support.report status.read');
    await screen.findByText(/stopped here by the test/);
  });

  test('a person who owns no books cannot allow it, and a guest is asked to sign in', async () => {
    useAuthStore.setState({ workspaces: [{ id: 'w2', name: 'Client Books', uid: 'other', roles: { u1: 'accountant' } }] as never });
    const { unmount } = render(<OAuthAuthorizePage />);
    await screen.findByText(/Only the owner/);
    assert.equal((screen.getByRole('button', { name: 'Allow' }) as HTMLButtonElement).disabled, true);
    unmount();
    useAuthStore.setState({ isGuest: true, user: null });
    render(<OAuthAuthorizePage />);
    assert.ok(screen.getByText(/needs an account/));
    fireEvent.click(screen.getByRole('button', { name: 'Sign in or sign up' }));
    assert.equal(useAuthStore.getState().isGuest, false);
  });

  test('the link survives a sign-in that leaves the site: once, this path only, fifteen minutes', () => {
    rememberConnectLink(1_000);
    window.history.replaceState(null, '', '/');
    assert.equal(takeConnectLink(2_000), LINK);
    assert.equal(takeConnectLink(2_000), null);
    window.history.replaceState(null, '', LINK);
    rememberConnectLink(1_000);
    assert.equal(takeConnectLink(1_000 + 16 * 60_000), null);
    window.history.replaceState(null, '', '/?x=1');
    rememberConnectLink();
    assert.equal(takeConnectLink(), null);
    forgetConnectLink();
  });

  test('the live site sends the sign-in discovery addresses to the server, not to the app page', () => {
    const { rewrites } = JSON.parse(fs.readFileSync('vercel.json', 'utf8')) as { rewrites: Array<{ source: string; destination: string }> };
    const target = (path: string) => rewrites.find(rule => new RegExp(`^${rule.source.replace('/.well-known', '/\\.well-known')}$`).test(path))?.destination;
    for (const path of ['/.well-known/oauth-protected-resource/api/v1/agent/v1/mcp', '/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server']) assert.equal(target(path), '/api/index', path);
    assert.equal(target('/oauth/authorize'), '/index.html');
    assert.equal(target('/api/v1/agent/v1/mcp'), '/api/index');
    assert.equal(target('/invoices'), '/index.html');
  });
});
