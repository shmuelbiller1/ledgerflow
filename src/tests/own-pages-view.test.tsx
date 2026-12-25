import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import OwnPagesView from '../components/reporting/OwnPagesView';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { ownPageLink } from '../lib/ownPages';

const realFetch = globalThis.fetch;
const authBefore = useAuthStore.getState();
afterEach(() => { cleanup(); globalThis.fetch = realFetch; localStorage.clear(); window.history.pushState({}, '', '/'); useAuthStore.setState(authBefore, true); });

const answers: string[] = [];
function books() {
  setComponentWorkspace('owner');
  answers.length = 0;
  globalThis.fetch = (async (input: string) => {
    const url = new URL(String(input), 'https://x.test');
    answers.push(url.pathname + url.search);
    const earlier = url.searchParams.get('startDate')?.startsWith('2025');
    return new Response(JSON.stringify({
      reportId: url.pathname.split('/').pop(), title: 'Profit and Loss', category: 'financial_statement', generatedAt: '2026-03-01T00:00:00Z',
      scope: { workspaceId: 'component-workspace', baseCurrency: 'JPY', timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' },
      columns: [{ id: 'account', header: 'Account', kind: 'text' }, { id: 'amount', header: 'Amount', kind: 'money_cents' }],
      rows: [{ id: 'a', cells: { account: 'Repairs', amount: earlier ? 900 : 1500 } }], emptyMessage: 'Nothing', provenance: { source: 'server', calculatedAt: '2026-03-01T00:00:00Z' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
}

test('a page is put together, kept, and opens with the figures beside the year before', async () => {
  books();
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'New page' }));
  fireEvent.change(screen.getByLabelText('Name of the page'), { target: { value: 'Morning' } });
  fireEvent.change(screen.getByLabelText('Period'), { target: { value: 'own' } });
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-02-01' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-31' } });
  assert.ok((screen.getByRole('button', { name: 'Save page' }) as HTMLButtonElement).disabled, 'dates the wrong way round cannot be saved');
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-02-28' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  assert.ok(screen.getByRole('heading', { name: 'Morning' }));
  await waitFor(() => assert.match(screen.getByRole('table').textContent!, /Repairs¥1,500¥900¥600/));
  assert.match(screen.getByRole('table').textContent!, /AmountAmount, beforeAmount, change/);
  cleanup();
  render(<OwnPagesView />);
  assert.ok(screen.getByRole('heading', { name: 'Morning' }), 'still there next time');
});

test('a page from a link is only shown until it is kept', async () => {
  books();
  const link = ownPageLink({ name: 'From Noa', parts: [{ report: 'cash-flow-statement', period: 'this-year', compare: 'none', labels: 'project=P1' }] }, 'component-workspace', 'https://x.test/');
  window.history.pushState({}, '', `/${new URL(link).search}#reports`);
  render(<OwnPagesView />);
  assert.ok(screen.getByText(/came with a link/));
  await waitFor(() => assert.equal(answers.length, 1));
  assert.match(answers[0], /cash-flow-statement\?.*labels=project%3DP1/);
  assert.equal(Object.keys(localStorage).filter(k => k.includes('own-pages')).length, 0);
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  assert.equal(screen.queryByText(/came with a link/), null);
  assert.ok(!window.location.search.includes('part='));
  assert.equal(Object.keys(localStorage).filter(k => k.includes('own-pages')).length, 1);
});

test('a link made for other books shows no figures of these books', () => {
  books();
  window.history.pushState({}, '', '/?report=my-pages&books=another&page=x&part=profit-and-loss~this-month~none#reports');
  render(<OwnPagesView />);
  assert.ok(screen.getByText(/for books you cannot open/));
  assert.equal(answers.length, 0);
});

test('a link with a part that cannot be read says so and asks nothing', () => {
  books();
  window.history.pushState({}, '', '/?report=my-pages&books=component-workspace&page=x&part=profit-and-loss~this-month~none~project#reports');
  render(<OwnPagesView />);
  assert.match(screen.getByRole('alert').textContent!, /cannot be shown/);
  assert.equal(answers.length, 0);
});
