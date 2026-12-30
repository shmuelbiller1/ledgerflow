/**
 * Connect your AI: plain-language page, setup step, finish-setup line, overview card, role
 * visibility, search words, help languages and coded reach counts.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ConnectAiSettings from '../areas/connect-ai/ui/ConnectAiSettings';
import { ConnectAiCard, ConnectAiLine } from '../areas/connect-ai/ui/ConnectAiPrompt';
import { connectAiDismissalKey, connectAiSeenKey, recordConnectAiSeen } from '../areas/connect-ai/ui/connectAi';
import SetupWizard from '../components/onboarding/SetupWizard';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { useAuthStore } from '../stores/useAuthStore';
import { pageIndex, searchPages } from '../config/pageIndex';
import { HOW_TO_ARTICLES } from '../lib/helpCenterArticles';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import { getSupabase } from '../lib/db/client';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});

const grant = (id = 'grant-fake', name = 'Fake Bookkeeping App') => ({
  id, clientId: 'partner-fake', clientName: name, purpose: 'Prepares bills for review', status: 'active',
  policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code',
  expiresAt: '2027-01-21T10:00:00.000Z', createdAt: '2026-12-28T10:00:00.000Z', updatedAt: '2026-12-28T10:00:00.000Z',
  revokedAt: null, operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
  budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 },
  usage: { day: '2026-12-28', requests: 0, evidence: 0, proposals: 0 }, schedules: [], lastAccessAt: null, lastError: null,
});

const ws = 'component-workspace';
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

beforeEach(() => {
  setComponentWorkspace('owner');
  useLedgerStore.setState({ accounts: [
    makeChartAccount({ id: 'cash', name: 'Checking', type: 'asset', category: 'Cash' }),
    makeChartAccount({ id: 'loan', name: 'Bank Loan', type: 'liability', category: 'Long-term' }),
    makeChartAccount({ id: 'obe', name: 'Opening Balance Equity', type: 'equity', category: 'Equity' }),
  ] });
  localStorage.removeItem(connectAiDismissalKey('test-user', ws));
  localStorage.removeItem(connectAiSeenKey('test-user', ws));
  useAuthStore.setState({ userProfile: null });
});

afterEach(async () => {
  cleanup();
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

describe('Connect your AI page and prompts', () => {
  test('a fake app connects through the copied address, the page shows it, and Stop access removes it', async () => {
    let copied = '';
    let serverGrants = [grant('grant-fake', 'Fake Bookkeeping App')];
    serverGrants = [];
    const events: Array<{ stage: string }> = [];
    let deleted = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { copied = text; } },
    });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/connect-ai/events') && method === 'POST') {
        events.push(JSON.parse(String(init?.body)) as { stage: string });
        return json({ status: 'success' });
      }
      if (url.endsWith(`/workspaces/${ws}/connected-apps`) && method === 'GET') {
        return json({ status: 'success', grants: serverGrants, assistantAddress: 'https://books.example/api/v1/agent/v1/mcp' });
      }
      if (url.includes(`/workspaces/${ws}/connected-apps/`) && method === 'DELETE') {
        deleted = url.split('/').pop() || '';
        serverGrants = serverGrants.filter(row => row.id !== deleted);
        return json({ status: 'success' });
      }
      return json({ status: 'error', message: `No answer for ${method} ${url}` }, 404);
    }) as typeof fetch;

    render(<ConnectAiSettings />);
    assert.ok(await screen.findByText('https://books.example/api/v1/agent/v1/mcp'));
    assert.ok(screen.getByText('No assistant is connected to these books yet.'));
    assert.ok(screen.getByRole('heading', { name: 'What is true about this connection' }));
    assert.match(screen.getByText(/We never see or ask for the password/).textContent || '', /password/);

    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
    await waitFor(() => assert.deepEqual(events, [{ stage: 'seen' }, { stage: 'started' }]));
    assert.equal(copied, 'https://books.example/api/v1/agent/v1/mcp');
    assert.ok(events.every(event => Object.keys(event).join() === 'stage'), 'counts carry no book data');

    // The fake app finished its sign-in: the next refresh sees the new connection; the server, not the browser, writes "finished".
    serverGrants = [grant()];
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    assert.ok(await screen.findByText('Fake Bookkeeping App'));
    assert.equal(events.some(event => event.stage === 'finished'), false, 'the browser never marks itself finished');

    fireEvent.click(screen.getByRole('button', { name: 'Manage' }));
    assert.ok(screen.getByRole('radio', { name: /Read only/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => assert.equal(deleted, 'grant-fake'));
    assert.ok(await screen.findByText('No assistant is connected to these books yet.'));
    assert.deepEqual(events, [{ stage: 'seen' }, { stage: 'started' }]);
  });

  test('someone who may not connect apps reads who can and gets no address or connect controls', async () => {
    setComponentWorkspace('accountant');
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return json({ status: 'success' });
    }) as typeof fetch;
    render(<ConnectAiSettings />);
    assert.ok(screen.getByText('Only an owner of these books can connect an AI.'));
    assert.match(screen.getByText(/ask an owner of these books/i).textContent || '', /ask an owner/i);
    assert.equal(screen.queryByRole('button', { name: 'Copy address' }), null);
    assert.equal(screen.queryByRole('button', { name: /Stop access/ }), null);
    assert.equal(calls.some(url => url.includes('/connected-apps')), false, 'no owner-only list is requested');
  });

  test('the line in Finish setting up and the Overview card share one request, send seen once, and stay hidden once dismissed', async () => {
    let requests = 0;
    const events: string[] = [];
    const preferences: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/connect-ai/events')) { events.push((JSON.parse(String(init?.body)) as { stage: string }).stage); return json({ status: 'success' }); }
      if (url.includes('/connected-apps')) { requests++; return json({ status: 'success', grants: [] }); }
      if (url.includes('/commands/user.preferences')) { preferences.push(JSON.parse(String(init?.body)).input as Record<string, unknown>); return json({ status: 'success', data: { changed: [] } }); }
      return json({ status: 'success' });
    }) as typeof fetch;

    const first = render(<><ConnectAiLine /><ConnectAiCard /></>);
    assert.ok(await screen.findByRole('heading', { name: 'Let your own AI help with the books' }));
    assert.ok(screen.getByText('Use your own AI'));
    assert.equal(requests, 1, 'the line and the card ask together once');
    assert.deepEqual(events, ['seen'], 'seen is sent once for both');

    fireEvent.click(screen.getByRole('button', { name: 'Hide this card' }));
    await waitFor(() => {
      assert.equal(screen.queryByRole('heading', { name: 'Let your own AI help with the books' }), null);
      assert.equal(screen.queryByText('Use your own AI'), null);
    });
    assert.equal(localStorage.getItem(connectAiDismissalKey('test-user', ws)), 'dismissed');
    await waitFor(() => assert.deepEqual(preferences, [{ connectAiDismissed: { workspaceId: ws, dismissed: true } }]));
    first.unmount();

    const before = requests;
    const seenBefore = events.length;
    render(<><ConnectAiLine /><ConnectAiCard /></>);
    await act(async () => { await Promise.resolve(); });
    assert.equal(screen.queryByText('Use your own AI'), null, 'a later visit does not bring it back');
    assert.equal(screen.queryByRole('heading', { name: 'Let your own AI help with the books' }), null);
    assert.equal(requests, before, 'when dismissed, nothing is asked');
    assert.equal(events.length, seenBefore, 'when dismissed, seen is not sent again');
  });

  test('a failed first seen request stays unseen; a successful one is remembered', async () => {
    localStorage.removeItem(connectAiSeenKey('test-user', ws));
    let posts = 0;
    let fail = true;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/connect-ai/events')) {
        posts++;
        return fail ? json({ status: 'error', message: 'down' }, 503) : json({ status: 'success' });
      }
      return json({ status: 'success' });
    }) as typeof fetch;
    await recordConnectAiSeen(ws, 'test-user');
    assert.equal(posts, 1);
    assert.equal(localStorage.getItem(connectAiSeenKey('test-user', ws)), null, 'a failed first request is not marked seen');
    fail = false;
    await recordConnectAiSeen(ws, 'test-user');
    assert.equal(posts, 2, 'the not-yet-seen person sends seen again');
    assert.equal(localStorage.getItem(connectAiSeenKey('test-user', ws)), 'seen', 'a successful request is remembered');
    await recordConnectAiSeen(ws, 'test-user');
    assert.equal(posts, 2, 'a remembered person is not counted again');
  });

  test('a hidden suggestion stays hidden on another device and is read again for other books', async () => {
    const second = { ...useAuthStore.getState().getCurrentWorkspace()!, id: 'second-workspace' };
    const profile = { uid: 'test-user', connectAiDismissed: { [ws]: true } };
    useAuthStore.setState({ userProfile: profile as never, workspaces: [...useAuthStore.getState().workspaces, second] });
    let requests = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/connected-apps')) { requests++; return json({ status: 'success', grants: [] }); }
      return json({ status: 'success' });
    }) as typeof fetch;
    const view = render(<><ConnectAiLine /><ConnectAiCard /></>);
    await act(async () => { await Promise.resolve(); });
    assert.equal(requests, 0, 'a phone sees the profile dismissal without asking');
    assert.equal(screen.queryByRole('heading', { name: 'Let your own AI help with the books' }), null);

    act(() => { useAuthStore.setState({ currentWorkspaceId: second.id }); });
    assert.ok(await screen.findByRole('heading', { name: 'Let your own AI help with the books' }), 'the other books read their own answer');
    assert.equal(requests, 1);
    view.unmount();
  });

  test('when an assistant is already connected, the prompts stay away and the browser never sends finished', async () => {
    const events: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/connect-ai/events')) { events.push((JSON.parse(String(init?.body)) as { stage: string }).stage); return json({ status: 'success' }); }
      if (url.includes('/connected-apps')) return json({ status: 'success', grants: [grant()] });
      return json({ status: 'success' });
    }) as typeof fetch;
    render(<><ConnectAiLine /><ConnectAiCard /></>);
    await waitFor(() => assert.equal(events.length, 1));
    assert.equal(events.includes('finished'), false);
    assert.equal(screen.queryByText('Use your own AI'), null);
    assert.equal(screen.queryByRole('heading', { name: 'Let your own AI help with the books' }), null);
  });

  test('when the connected-apps request fails, nothing is shown even to a connected owner', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes('/connected-apps')) return json({ status: 'error', message: 'down' }, 503);
      if (String(input).includes('/connect-ai/events')) return json({ status: 'success' });
      return json({ status: 'success' });
    }) as typeof fetch;
    render(<><ConnectAiLine /><ConnectAiCard /></>);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    assert.equal(screen.queryByText('Use your own AI'), null);
    assert.equal(screen.queryByRole('heading', { name: 'Let your own AI help with the books' }), null);
  });
});

describe('Connect your AI in setup, search and help', () => {
  test('new-book setup asks calmly; Yes shows three short steps with Copy address, and Continue finishes', async () => {
    const events: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/connect-ai/events')) { events.push((JSON.parse(String(init?.body)) as { stage: string }).stage); return json({ status: 'success' }); }
      if (url.endsWith(`/workspaces/${ws}/connected-apps`)) return json({ status: 'success', grants: [], assistantAddress: 'https://books.example/api/v1/agent/v1/mcp' });
      return json({ status: 'success' });
    }) as typeof fetch;
    render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
    fireEvent.click(screen.getByLabelText('Services', { exact: true }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });

    assert.ok(screen.getByRole('heading', { name: 'Connect your own AI' }));
    assert.ok(screen.getByText('Do you already use Claude, ChatGPT or another assistant?'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yes, show me' })); });
    assert.ok(await screen.findByRole('button', { name: 'Copy address' }));
    assert.equal(screen.getAllByRole('listitem').length >= 3, true);
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
    await waitFor(() => assert.ok(events.includes('started')));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    assert.ok(screen.getByRole('heading', { name: 'Your books are set up' }));
  });

  test('Not now lets setup go straight on and never blocks', async () => {
    globalThis.fetch = (async () => json({ status: 'success' })) as typeof fetch;
    render(<SetupWizard onStarted={() => {}} onDone={() => {}} />);
    fireEvent.click(screen.getByLabelText('Services', { exact: true }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })); });
    assert.ok(screen.getByRole('heading', { name: 'Connect your own AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    assert.ok(screen.getByRole('heading', { name: 'Your books are set up' }));
  });

  test('search finds the page with AI, Claude, ChatGPT, assistant and robot', () => {
    const english = pageIndex('en');
    for (const word of ['AI', 'Claude', 'ChatGPT', 'assistant', 'robot']) {
      assert.ok(
        searchPages(english, word).some(entry => entry.page.tab === 'settings' && entry.page.sub === 'connect-ai'),
        `"${word}" finds Connect your AI`,
      );
    }
    const hebrew = pageIndex('he');
    assert.ok(searchPages(hebrew, 'חיבור ה-AI שלכם').some(entry => entry.page.tab === 'settings' && entry.page.sub === 'connect-ai'));
    assert.ok(searchPages(hebrew, 'רובוט').some(entry => entry.page.tab === 'settings' && entry.page.sub === 'connect-ai'));
  });

  test('the help article points to the new page and has English, Hebrew and Spanish steps', () => {
    const article = HOW_TO_ARTICLES.find(item => item.id === 'howto-23-connect-assistant');
    assert.ok(article);
    assert.deepEqual(article.target, { tab: 'settings', sub: 'connect-ai' });
    assert.equal(article.stepsEn.length, 5);
    assert.equal(article.stepsHe.length, 5);
    assert.equal(article.stepsEs?.length, 5);
    assert.match(article.titleEs || '', /Conecta/);
    assert.match(article.stepsEs?.join(' ') || '', /Copiar dirección/);
    assert.match(article.stepsEn.join(' '), /never see or ask for/);
    assert.match(article.stepsHe.join(' '), /אף פעם לא רואים/);
  });

  test('the new page opens from the settings tab state too', async () => {
    useUIStore.setState({ activeTab: 'dashboard' });
    setComponentWorkspace('owner');
    globalThis.fetch = (async () => json({ status: 'success', grants: [] })) as typeof fetch;
    render(<ConnectAiSettings />);
    assert.ok(screen.getByRole('heading', { name: 'Connect your AI' }));
    assert.ok(await screen.findByText('No assistant is connected to these books yet.'));
  });
});
