import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import OwnPagesView from '../components/reporting/OwnPagesView';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { ownPageLink } from '../lib/ownPages';
import { endGuestDatabase, initializeGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';
import { buildGuestSampleBook, loadGuestSampleBook } from '../areas/reports/domain/personalPages/guestSampleBooks';
import { useUIStore } from '../stores/useUIStore';
import { registerAreaText, setChosenLanguage } from '../locales/table';
import heOwnPages from '../locales/he/own-pages.json' with { type: 'json' };
import esOwnPages from '../locales/es/own-pages.json' with { type: 'json' };

registerAreaText('he', 'own-pages', heOwnPages);
registerAreaText('es', 'own-pages', esOwnPages);
const realFetch = globalThis.fetch;
const authBefore = useAuthStore.getState();
const ledgerBefore = useLedgerStore.getState();
afterEach(() => { cleanup(); globalThis.fetch = realFetch; localStorage.clear(); endGuestDatabase(); window.history.pushState({}, '', '/'); useAuthStore.setState(authBefore, true); useLedgerStore.setState(ledgerBefore, true); setChosenLanguage('en'); useUIStore.setState({ language: 'en' }); });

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

test('a page from a newer version is shown for reading only and is kept when another page is saved', async () => {
  books();
  const future = { version: 4, name: 'From the future', bricks: [{ id: 'x1', kind: 'sheet' }] };
  const key = `ledgerflow:own-pages:v2:${JSON.stringify(['test-user', 'component-workspace'])}`;
  localStorage.setItem(key, JSON.stringify({ version: 2, pages: [future] }));
  render(<OwnPagesView />);
  assert.ok(screen.getByText(/newer version/));
  assert.ok(screen.getByText('From the future'));
  assert.equal(screen.queryByRole('button', { name: 'Change page' }), null);
  fireEvent.click(screen.getByRole('button', { name: 'New page' }));
  fireEvent.change(screen.getByLabelText('Name of the page'), { target: { value: 'Fresh' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save page' }));
  const stored = JSON.parse(localStorage.getItem(key)!) as { pages: unknown[] };
  assert.ok(stored.pages.some(p => JSON.stringify(p) === JSON.stringify(future)), 'the newer page is not rewritten');
  assert.ok(stored.pages.some(p => JSON.stringify(p).includes('Fresh')), 'the new page is kept beside it');
});

for (const [language, rows] of [['he', heOwnPages], ['es', esOwnPages]] as const) {
  test(`the guest sample offer follows the screen language (${language})`, async () => {
    startGuestDatabase();
    initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
    const book = buildGuestSampleBook('five-shops');
    useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest', workspaces: [{ id: 'guest', name: book.name, currency: 'USD', dimensions: book.dimensions }] } as never);
    loadGuestSampleBook('five-shops');
    useUIStore.setState({ language });
    setChosenLanguage(language);
    render(<OwnPagesView />);
    const offer = await screen.findByTestId('guest-sample-offer', {}, { timeout: 15000 });
    await waitFor(() => assert.ok(screen.getByRole('button', { name: rows.guestOfferTry })), { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: rows.guestOfferTry }));
    const name = await screen.findByLabelText(rows.offerName) as HTMLInputElement;
    assert.equal(name.value, rows.fiveShopsPageName);
    for (const choice of [rows.fiveShopsShop, rows.fiveShopsWhen, rows.fiveShopsCompare]) {
      assert.ok(screen.getByRole('combobox', { name: `${rows.offerChoice} ${choice}` }), `choice ${choice} follows the language`);
    }
    assert.ok(offer);
  });
}

test('a report that cannot do what a page asks says "Not possible here" with the reason and asks the server nothing', async () => {
  books();
  const key = `ledgerflow:own-pages:v2:${JSON.stringify(['test-user', 'component-workspace'])}`;
  const recipe = { version: 2, id: 'page-bad', name: 'Budget by label', layer: 'person', choices: [], bricks: [
    { id: 'r1', kind: 'report', report: 'budget-vs-actual', period: 'this-month', compare: 'none', labels: 'project=P1' },
  ] };
  localStorage.setItem(key, JSON.stringify({ version: 2, pages: [recipe] }));
  render(<OwnPagesView />);
  assert.ok(screen.getByText('Not possible here'));
  assert.ok(screen.getByText(/cannot be filtered by labels/));
  assert.equal(answers.length, 0, 'never shows more than was asked for');
  assert.equal(document.querySelector('table'), null);
});
