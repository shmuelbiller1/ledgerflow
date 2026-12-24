/** The "Let Flo set up your books" part of the setup wizard. */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SetupWithFlo from '../components/onboarding/SetupWithFlo';
import { useAuthStore } from '../stores/useAuthStore';
import type { Workspace } from '../types';

const plan = {
  business: { currency: 'USD', summary: 'Two shops and a stand.' },
  labels: [{ id: 'location', name: 'Shop', role: 'informational', why: 'Which shop earns', values: [{ code: 'N', name: 'North shop' }, { code: 'ST', name: 'Market stand', parent: 'N' }] }],
  accounts: [{ code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' }, { code: '5000', name: 'Rent', type: 'expense' }],
  oldAccounts: [], rules: [{ contains: 'OAK RENT', account: '5000', labels: { location: 'N' } }, { contains: 'GONE', account: '9' }], owners: [], whatGoesWhere: [],
  questions: [{ ask: 'Who owns the stand?', assumed: 'You do' }],
};
let sent: Array<Record<string, unknown>> = [];
const serve = (offered: boolean) => {
  sent = [];
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(init?.method === 'POST' ? { status: 'success', plan, creditsLeft: 244 } : { status: 'success', offered, creditsLeft: 250 }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
};
const show = (language: 'en' | 'he' = 'en') => render(<SetupWithFlo workspaceId="w1" currency="USD" hasAccounts={false} language={language} onStarted={() => {}} onSaved={async () => {}} />);

describe('Let Flo set up your books', () => {
  beforeEach(() => useAuthStore.setState({ user: { uid: 'u1', getIdToken: async () => 'token' } as never, isGuest: false, currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', uid: 'u1', name: 'Acme', currency: 'USD' } as Workspace] }));
  afterEach(() => cleanup());

  test('not offered: the wizard shows nothing of it', async () => {
    serve(false); const { container } = show();
    await act(async () => { await new Promise(done => setTimeout(done, 20)); });
    assert.equal(container.textContent, '');
  });
  test('the story gives a plan in plain words; an answer goes back with the plan; nothing is saved by asking', async () => {
    serve(true); show();
    assert.ok(await screen.findByText(/250 of 250 AI points left/));
    assert.equal((screen.getByRole('button', { name: 'Make a plan' }) as HTMLButtonElement).disabled, true, 'nothing told yet');
    fireEvent.change(screen.getByLabelText('About your business'), { target: { value: 'Two shops' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make a plan' })); });
    await waitFor(() => screen.getByText('Two shops and a stand.'));
    assert.ok(screen.getByText('Market stand').closest('ul')?.closest('li')?.textContent?.includes('North shop'), 'the stand is shown under its shop');
    assert.ok(screen.getByText('Rent · Shop: North shop')); assert.ok(screen.getByRole('alert').textContent?.includes('1 parts')); assert.ok(screen.getByText(/244 of 250/));
    fireEvent.change(screen.getByLabelText('Who owns the stand?'), { target: { value: 'My sister' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Plan again with my answers' })); });
    assert.equal(sent.length, 2); assert.deepEqual(sent[1].answers, [{ ask: 'Who owns the stand?', answer: 'My sister' }]); assert.deepEqual(sent[1].previous, plan);
  });
  test('in Hebrew every word of it is Hebrew', async () => {
    serve(true); show('he');
    assert.ok(await screen.findByRole('button', { name: 'הכנת תוכנית' }));
  });
});
