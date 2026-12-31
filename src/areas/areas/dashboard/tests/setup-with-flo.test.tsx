/** The "Let Flo set up your books" part of the setup wizard. */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SetupWithFlo from '../components/onboarding/SetupWithFlo';
import { formatMoney } from '../lib/moneyFormat';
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
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    useAuthStore.setState({ user: { uid: 'u1', getIdToken: async () => 'token' } as never, isGuest: false, currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', uid: 'u1', name: 'Acme', currency: 'USD' } as Workspace] });
  });
  afterEach(() => { cleanup(); window.history.replaceState({}, '', '/'); });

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

  test('a pending plan shows every kind of write before yes, with repair counts and its own currency', async () => {
    const richPlan = {
      business: {
        name: 'Northwind Trading', legalName: 'Northwind Trading LLC', currency: 'USD', country: 'JP', timezone: 'Asia/Tokyo',
        fiscalYearStartMonth: 4, businessTypes: ['shop', 'service'], paymentTermDays: [30],
        accountingBasis: 'accrual', address: { line1: '1 Harbor Road', city: 'Boston', country: 'US' }, summary: 'Two shops and a stand.',
      },
      labels: [{
        id: 'branch', name: 'Shop', role: 'informational', why: 'Which shop earns',
        values: [
          { code: 'N', name: 'North shop', legalName: 'Northwind North LLC', currency: 'JPY', address: { line1: '2 Maple Street', city: 'Toronto', country: 'CA' }, taxIds: [{ country: 'CA', kind: 'tax', value: 'VAL-TAX-9' }] },
          { code: 'S', name: 'South shop' },
        ],
      }],
      accounts: [{ code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' }, { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' }, { code: '4000', name: 'Sales', type: 'revenue' }, { code: '5000', name: 'Rent', type: 'expense' }],
      oldAccounts: [{ from: 'Old sales', account: '4000', labels: { branch: 'N' } }], oldBalances: [{ from: 'Old sales', amountCents: 123_450 }],
      rules: [], owners: [], whatGoesWhere: [], questions: [], modules: ['invoices', 'banking'],
      openingBalances: { date: '2026-01-01', lines: [{ account: '4000', amountCents: 123_450 }] },
      sharedCosts: [{ match: 'Head office rent', how: 'equal', shares: [{ percent: 50, account: '5000', labels: { branch: 'N' } }, { percent: 50, account: '5000' }] }],
      taxSettings: [{ country: 'US', kind: 'sales_tax', number: 'BIZ-TAX-7', ratePercent: 8.25, foundIn: 'tax certificate' }],
      labelRepairs: [{ label: 'branch', action: 'merge', from: 'N', into: 'S', reason: 'one shop' }],
    };
    const repairPreview = {
      repairs: [{ label: 'branch', action: 'merge', from: 'N', into: 'S', entriesChange: 3, closedEntries: 1, closedMonths: ['2025-12'] }],
      entriesChange: 3, closedEntries: 1, closedMonths: ['2025-12'],
    };
    let asked = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked = String(input);
      return new Response(JSON.stringify({ status: 'success', pending: { id: 'p1', plan: richPlan, preview: { repairPreview } } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    window.history.replaceState({}, '', '/?setupReview=p1');
    show();
    await screen.findByText('Also changed by this plan');
    assert.match(asked, /\/setup-plan\/pending\/p1$/);
    for (const text of [
      'Northwind Trading', 'Northwind Trading LLC', 'USD', 'JP', 'Accrual', 'Asia/Tokyo', '4', 'shop, service', '30', 'invoices, banking',
      '1 Harbor Road, Boston, US', 'Tax rates and tax numbers', 'Opening balances (1)', '2026-01-01', 'Label repairs (1)',
      'Shared-cost rules (1)', 'Label value details',
    ]) assert.ok(screen.getByText(text), `shows ${text}`);
    assert.ok(screen.getByText(/Head office rent/));
    assert.ok(screen.getByText('Merge', { exact: false }).closest('p')?.textContent?.includes('North shop'), 'repair names the value');
    assert.ok(screen.getByText(/3 entries change/));
    assert.ok(screen.getByText(/1 closed-month entries stay unchanged/));
    assert.ok(screen.getByText(/US sales_tax/));
    assert.ok(screen.getByText(/8.25% rate/));
    assert.ok(screen.getByText(/Tax number BIZ-TAX-7/));
    assert.ok(screen.getByText(/Equally/));
    assert.ok(screen.getAllByText(/50%/).length >= 2);
    assert.ok(screen.getByText(formatMoney(123_450, 'USD')));
    assert.ok(screen.getByText(/Legal name: Northwind North LLC/));
    assert.ok(screen.getByText(/Address: 2 Maple Street, Toronto, CA/));
    assert.ok(screen.getByText(/Tax number: CA tax VAL-TAX-9/));
    assert.ok(screen.getByText(/Currency: JPY/));
  });

  test('a connected AI pending plan shows Plan again with my answers and sends them to the server, not to Flo', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET', ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (url.endsWith('/setup-plan/pending/p3')) {
        return new Response(JSON.stringify({ status: 'success', pending: { id: 'p3', plan, connectedAi: true, clientName: 'Outside AI' } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'success', id: 'p3', answers: [{ ask: 'Who owns the stand?', answer: 'My sister' }], pending: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    window.history.replaceState({}, '', '/?setupReview=p3&workspaceId=w1');
    render(<SetupWithFlo workspaceId="w1" currency="USD" hasAccounts={false} language="en" onStarted={() => {}} onSaved={async () => {}} />);
    await screen.findByText('Two shops and a stand.');
    const again = await screen.findByRole('button', { name: 'Plan again with my answers' }) as HTMLButtonElement;
    assert.equal(again.disabled, true, 'nothing answered yet');
    fireEvent.change(screen.getByLabelText('Who owns the stand?'), { target: { value: 'My sister' } });
    await act(async () => { fireEvent.click(again); });
    await waitFor(() => assert.equal(calls.some(c => c.method === 'POST'), true));
    const post = calls.find(c => c.method === 'POST')!;
    assert.match(post.url, /\/api\/v1\/workspaces\/w1\/setup-plan\/pending\/p3\/answers$/);
    assert.deepEqual(post.body, { answers: [{ ask: 'Who owns the stand?', answer: 'My sister' }] }, 'only answers go to the server');
    assert.equal(calls.some(c => c.method === 'POST' && c !== post), false, 'no Flo model call and no browser-to-AI call');
    await waitFor(() => assert.match(screen.getByRole('status').textContent || '', /answers were sent/i));
    assert.equal((screen.getByRole('button', { name: 'Plan again with my answers' }) as HTMLButtonElement).disabled, true, 'one request per re-plan');
  });

  test('approval carries the reviewed revision and a stale refusal shows the new plan', async () => {
    const reviewPlan = (summary: string) => ({
      business: { currency: 'USD', summary }, labels: [],
      accounts: [{ code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' }, { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' }, { code: '4000', name: 'Sales', type: 'revenue' }],
      oldAccounts: [], rules: [], owners: [], whatGoesWhere: [], questions: [],
    });
    let gets = 0;
    const posts: unknown[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/setup-plan/pending/p9/approve') && init?.method === 'POST') {
        posts.push(init.body ? JSON.parse(String(init.body)) : undefined);
        return new Response(JSON.stringify({ status: 'error', code: 'PLAN_CHANGED', message: 'The setup plan changed since you reviewed it. Review the new plan before approving.' }), { status: 409, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith('/setup-plan/pending/p9')) {
        gets++;
        return new Response(JSON.stringify({ status: 'success', pending: { id: 'p9', revision: gets === 1 ? 'rev-old' : 'rev-new', plan: reviewPlan(gets === 1 ? 'Old plan summary.' : 'New plan summary.'), connectedAi: true } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;
    window.history.replaceState({}, '', '/?setupReview=p9&workspaceId=w1');
    render(<SetupWithFlo workspaceId="w1" currency="USD" hasAccounts={false} language="en" onStarted={() => {}} onSaved={async () => {}} />);
    await screen.findByText('Old plan summary.');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use this plan' })); });
    await waitFor(() => assert.deepEqual(posts, [{ revision: 'rev-old' }]));
    await screen.findByText('New plan summary.');
    assert.match(screen.getByRole('alert').textContent || '', /plan changed/i);
    assert.equal(screen.queryByText('Old plan summary.'), null);
  });

  test('a plan without a currency shows amounts in the books currency', async () => {
    const noCurrencyPlan = {
      business: { summary: 'Yen books.' },
      labels: [{ id: 'branch', name: 'Shop', role: 'informational', why: 'Which shop earns', values: [{ code: 'N', name: 'North shop' }, { code: 'S', name: 'South shop' }] }],
      accounts: [{ code: '1100', name: 'Customers', type: 'asset', kind: 'receivable' }, { code: '2000', name: 'Suppliers', type: 'liability', kind: 'payable' }, { code: '4000', name: 'Sales', type: 'revenue' }],
      oldAccounts: [{ from: 'Old sales', account: '4000', labels: { branch: 'N' } }], oldBalances: [{ from: 'Old sales', amountCents: 123_450 }],
      rules: [], owners: [], whatGoesWhere: [], questions: [],
      openingBalances: { date: '2026-01-01', lines: [{ account: '4000', amountCents: 1000 }] },
    };
    globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'success', pending: { id: 'p2', plan: noCurrencyPlan } }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    window.history.replaceState({}, '', '/?setupReview=p2');
    render(<SetupWithFlo workspaceId="w1" currency="JPY" hasAccounts={false} language="en" onStarted={() => {}} onSaved={async () => {}} />);
    await screen.findByText('Yen books.');
    assert.ok(screen.getByText(formatMoney(1000, 'JPY')), 'opening balance uses the books currency');
    assert.ok(screen.getByText(formatMoney(123_450, 'JPY'), { exact: false }), 'the report uses the books currency');
    assert.equal(screen.queryByText(formatMoney(1000, 'USD')), null);
  });

  test('a review link for books this person cannot open says why in words', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'error', code: 'ROLE_REQUIRED', message: 'Only an owner or accountant can set up these books' }), { status: 403, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    window.history.replaceState({}, '', '/?setupReview=p1&workspaceId=w1');
    show();
    const alert = await screen.findByRole('alert');
    assert.match(alert.textContent || '', /Only an owner or an accountant/);
  });
});
