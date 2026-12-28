import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import OwnPagesView from '../components/reporting/OwnPagesView';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { WhoDidWhat } from '../lib/whoDidWhat';
import { firstPagePeriods } from '../areas/reports/domain/personalPages/firstPage';
import { workspaceToday } from '../lib/utils';
import { endGuestDatabase, initializeGuestDatabase, startGuestDatabase } from '../lib/db/guestDatabase';
import { loadGuestSampleBook } from '../areas/reports/domain/personalPages/guestSampleBooks';

const today = workspaceToday();
const dates = firstPagePeriods(today, 1);
const lastYear = String(Number(today.slice(0, 4)) - 1);
const realFetch = globalThis.fetch;
const authBefore = useAuthStore.getState();
const ledgerBefore = useLedgerStore.getState();
const money = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

afterEach(() => {
  cleanup(); localStorage.clear(); sessionStorage.clear(); globalThis.fetch = realFetch;
  window.history.pushState({}, '', '/');
  useAuthStore.setState(authBefore, true);
  useLedgerStore.setState(ledgerBefore, true);
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const nowMeta = { incomeTotalCents: 13_475_000, cogsTotalCents: 0, expenseTotalCents: 975_000, netIncomeCents: 12_500_000 };
const beforeMeta = { incomeTotalCents: 13_475_000, cogsTotalCents: 0, expenseTotalCents: 1_543_000, netIncomeCents: 11_932_000 };

function billsAnswer(count = 2) {
  const rows = [
    { id: 'bill-contractor-1', cells: { party: 'Oakview Contractors', number: 'BILL-2025-001', kind: 'Bill', openCents: 148_000, lateCents: 148_000, daysLate: 559, dueDate: '2025-05-20' } },
    { id: 'bill-contractor-2', cells: { party: 'Oakview Contractors', number: 'BILL-2025-002', kind: 'Bill', openCents: 70_000, lateCents: 70_000, daysLate: 418, dueDate: '2025-10-08' } },
    ...Array.from({ length: Math.max(0, count - 2) }, (_, index) => ({
      id: `bill-extra-${index + 1}`, cells: { party: `Supplier ${index + 1}`, number: `EXTRA-${index + 1}`, kind: 'Bill', openCents: 10_000, lateCents: 0, daysLate: 0, dueDate: '2027-01-15' },
    })),
  ];
  return { reportId: 'open-bills', columns: [], rows, metadata: { openCents: rows.reduce((sum, row) => sum + Number(row.cells.openCents), 0), lateCents: 218_000, documentCount: rows.length }, emptyMessage: 'No open vendor payables.' };
}

const whoAnswer: WhoDidWhat = {
  who: [{ key: 'flo', kind: 'flo', name: 'Flo', count: 2 }, { key: 'person:test-user', kind: 'person', name: 'Test User', role: 'owner', count: 1 }],
  rows: [
    { id: 'row-1', at: '2026-11-12T10:00:00.000Z', who: 'flo', action: 'TRANSACTION_CREATED', text: 'Recorded November electricity for Alder Shop', record: { type: 'transaction', id: 'tx-1' }, undo: { command: 'journal.reverse', input: { id: 'tx-1' } } },
    { id: 'row-2', at: '2026-11-05T10:00:00.000Z', who: 'person:test-user', action: 'TRANSACTION_CREATED', text: 'Recorded the shared March electricity bill', record: { type: 'transaction', id: 'tx-2' } },
  ],
};

interface StubOptions { billsCount?: number; emptyBills?: boolean; invoices?: boolean; transactions?: unknown[]; forbid?: string[]; whoForbidden?: boolean }
function setUp(role: 'owner' | 'bookkeeper' | 'viewer' = 'owner', options: StubOptions = {}) {
  setComponentWorkspace(role, 'USD');
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, currency: 'USD', aiAnswers: 'off', dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] } as never] });
  useLedgerStore.setState({
    accounts: [], projects: [], transactions: (options.transactions ?? []) as never,
    invoices: options.invoices ? [{ id: 'inv-1' } as never] : [],
    bills: [{ id: 'bill-contractor-1' } as never],
    baseCurrency: 'USD',
  } as never);
  useLedgerStore.getState().setDimensionNodes([
    { id: 'alder', dimensionId: 'location', description: 'Alder Shop', status: 'active' },
    { id: 'cedar', dimensionId: 'location', description: 'Cedar Shop', status: 'active' },
  ] as never);
}

function stubReports(options: StubOptions = {}) {
  const asked: Array<{ url: string; reportId: string; params: URLSearchParams }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://x.test');
    asked.push({ url: url.pathname + url.search, reportId: url.pathname.split('/').pop() || '', params: new URLSearchParams(url.search) });
    if (url.pathname.includes('/who-did-what')) {
      if (options.whoForbidden) return json({ message: 'Not allowed' }, 403);
      return json({ data: whoAnswer });
    }
    if (!url.pathname.startsWith('/api/v1/reports/registry/')) return json({ message: 'This test expects only official reports and who-did-what' }, 500);
    const reportId = url.pathname.split('/').pop() || '';
    if (options.forbid?.includes(reportId)) return json({ message: 'Not allowed' }, 403);
    if (reportId === 'profit-and-loss') {
      const earlier = (url.searchParams.get('startDate') || '').startsWith(lastYear);
      const meta = earlier ? beforeMeta : nowMeta;
      const labels = url.searchParams.get('labels') || '';
      const income = labels === 'location=cedar' ? 9_000_000 : meta.incomeTotalCents;
      return json({ reportId, rows: [], metadata: { ...meta, incomeTotalCents: income }, emptyMessage: 'Nothing found' });
    }
    if (reportId === 'open-bills') return json(options.emptyBills ? { reportId, rows: [], metadata: { openCents: 0, lateCents: 0, documentCount: 0 }, emptyMessage: 'No open vendor payables.' } : billsAnswer(options.billsCount ?? 2));
    if (reportId === 'open-invoices') return json({ reportId, rows: [], metadata: { openCents: 0, lateCents: 0, documentCount: 0 }, emptyMessage: 'No open receivables.' });
    if (reportId === 'books-overview') return json({ reportId, rows: [], metadata: {}, emptyMessage: 'Nothing found' });
    if (reportId === 'balance-sheet') return json({ reportId, rows: [], metadata: {}, emptyMessage: 'Nothing found' });
    return json({ message: 'Unknown report' }, 404);
  }) as typeof fetch;
  return asked;
}

async function openFirstPage(): Promise<void> {
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
  await waitFor(() => assert.ok(screen.getByTestId('first-page')));
  await waitFor(() => assert.ok(screen.getByText(/Oakview Contractors bill BILL-2025-001 needs paying/)));
}

test('first page: the most urgent bill is Do this first, is not repeated in Needs you, and both late bills count', async () => {
  setUp();
  const asked = stubReports();
  await openFirstPage();
  const first = screen.getByTestId('first-do');
  assert.match(first.textContent!, /Do this first/);
  assert.match(first.textContent!, /BILL-2025-001 needs paying/);
  assert.match(first.textContent!, new RegExp(`${money(148_000).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} was due May 20, 2025 · 559 days late`));
  assert.equal(within(first).getByRole('button').textContent, 'Open bill');
  const needs = screen.getByTestId('first-needs');
  assert.match(needs.textContent!, /Needs you/);
  assert.match(needs.textContent!, /BILL-2025-002 needs paying/);
  assert.match(needs.textContent!, /2/);
  assert.doesNotMatch(needs.textContent!, /BILL-2025-001/, 'what stands in Do this first is not repeated in Needs you');
  const stand = screen.getByTestId('first-stand');
  assert.match(stand.textContent!, /Money in/);
  assert.match(stand.textContent!, new RegExp(money(13_475_000).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(stand.textContent!, /Profit/);
  assert.match(stand.textContent!, /2 bills · \$2,180\.00 overdue/);
  assert.match(stand.textContent!, /Same as last year/);
  assert.ok(asked.some(item => item.reportId === 'profit-and-loss' && item.params.get('startDate') === dates.period.startDate && item.params.get('endDate') === dates.period.endDate));
  assert.ok(asked.some(item => item.reportId === 'profit-and-loss' && item.params.get('startDate') === dates.before.startDate && item.params.get('endDate') === dates.before.endDate));
  assert.ok(asked.some(item => item.reportId === 'open-bills' && item.params.get('asOfDate') === today));
  assert.ok(!asked.some(item => item.reportId === 'open-invoices'), 'no invoices in the books means nothing about invoices');
});

test('first page works with AI off: open, refresh and filter call only official reports and who-did-what', async () => {
  setUp();
  const asked = stubReports();
  await openFirstPage();
  const before = asked.length;
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'location=cedar' } });
  await waitFor(() => assert.ok(asked.slice(before).some(item => item.params.get('labels') === 'location=cedar')));
  const afterFilter = asked.length;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => assert.ok(asked.length > afterFilter));
  assert.ok(asked.every(item => item.url.startsWith('/api/v1/reports/registry/') || item.url.includes('/who-did-what')));
  assert.equal(asked.filter(item => /assistant|flo|credit|ai-|gemini/i.test(item.url)).length, 0, 'no AI call and no credits');
  assert.equal(asked.filter(item => item.url.includes('/who-did-what')).length, 2, 'who-did-what is read again on refresh, without AI');
});

test('two currencies show the rate used', async () => {
  setUp('owner', { transactions: [{ id: 'tx-eur', currency: 'EUR', exchangeRate: 1.1 }] });
  stubReports({ transactions: [{ id: 'tx-eur', currency: 'EUR', exchangeRate: 1.1 }] });
  await openFirstPage();
  assert.ok(screen.getByTestId('first-page-rates').textContent!.includes('1 EUR = 1.10 USD'));
});

test('a deleted label falls back to all books in plain words', async () => {
  setUp();
  const asked = stubReports();
  await openFirstPage();
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'location=cedar' } });
  await waitFor(() => assert.ok(asked.some(item => item.params.get('labels') === 'location=cedar')));
  act(() => { useLedgerStore.getState().setDimensionNodes([] as never); });
  await waitFor(() => assert.ok(screen.getByText(/That label is no longer in these books\. Showing all books\./)));
  await waitFor(() => assert.ok(asked.some(item => item.reportId === 'profit-and-loss' && !item.params.get('labels'))));
  assert.equal(screen.queryByLabelText('Show'), null, 'no empty filter is left behind');
});

test('a person with fewer rights sees no Undo, and a refused report says not allowed for you', async () => {
  setUp('viewer');
  stubReports();
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
  await waitFor(() => assert.ok(screen.getByTestId('first-done')));
  await waitFor(() => assert.ok(screen.getByText(/Not allowed for you: your role can look around/)));
  assert.equal(screen.queryAllByRole('button', { name: /Undo:/ }).length, 0, 'no undo for a viewer');
  assert.ok(screen.getByRole('button', { name: 'Open: Recorded November electricity for Alder Shop' }), 'opening a record is still allowed');
  cleanup();
  sessionStorage.clear();

  setUp('viewer');
  stubReports({ forbid: ['profit-and-loss'] });
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
  await waitFor(() => assert.ok(screen.getByText('Not allowed for you')));
  assert.ok(screen.getByText('Your role cannot see these figures.'));
});

test('Needs you shows at most five, most urgent first, then Show all', async () => {
  setUp();
  stubReports({ billsCount: 8 });
  await openFirstPage();
  const needs = screen.getByTestId('first-needs');
  assert.equal(within(needs).getAllByRole('listitem').length, 5);
  const showAll = within(needs).getByRole('button', { name: 'Show all (7)' });
  fireEvent.click(showAll);
  assert.equal(within(needs).getAllByRole('listitem').length, 7);
  assert.ok(within(needs).getByRole('button', { name: 'Show fewer' }));
});

test('a guest opens the first page with the made-up sample books; nothing leaves the browser and what a guest cannot do is said', async () => {
  startGuestDatabase();
  try {
    initializeGuestDatabase({ workspaces: { guest: { id: 'guest', name: 'old', currency: 'USD' } }, chartAccounts: {}, transactions: {}, dimensionNodes: {}, payments: {}, paymentAllocations: {} });
    useAuthStore.setState({ user: null, isGuest: true, currentWorkspaceId: 'guest', workspaces: [{ id: 'guest', name: 'Five shops', currency: 'USD', dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] }] } as never);
    loadGuestSampleBook('five-shops');
    let fetched = 0;
    globalThis.fetch = (async () => { fetched += 1; throw new Error('a guest first page must not call the server'); }) as typeof fetch;
    render(<OwnPagesView />);
    fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
    await waitFor(() => assert.ok(screen.getByText(/Oakview Contractors bill BILL-2025-001 needs paying/)), { timeout: 10000 });
    assert.match(screen.getByTestId('first-needs').textContent!, /BILL-2025-002 needs paying/);
    assert.equal(screen.queryByRole('button', { name: /Undo:/ }), null);
    assert.ok(screen.getByText(/Sample books stay in this browser\. You can look around, but you cannot add, change or undo records here\./));
    assert.ok(screen.getByText(/Not possible here/));
    assert.ok(screen.getByText(/keep no history of who did what/));
    assert.equal(fetched, 0, 'no request leaves the browser');
  } finally {
    endGuestDatabase();
  }
});

test('when nothing waits, the calm line stands once and Needs you adds no empty list', async () => {
  setUp();
  stubReports({ emptyBills: true });
  render(<OwnPagesView />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
  await waitFor(() => assert.ok(screen.getByTestId('first-do')));
  await waitFor(() => assert.equal(screen.getAllByText('Nothing needs you today.').length, 1));
  assert.equal(screen.queryByTestId('first-needs'), null);
});

test('the mark opens the feedback window, and one press goes back to My pages', async () => {
  setUp();
  stubReports();
  let feedback = 0;
  const listener = () => { feedback += 1; };
  window.addEventListener('ledgerflow:feedback', listener);
  try {
    render(<OwnPagesView />);
    const mark = screen.getByRole('button', { name: 'New: tell us what you think' });
    fireEvent.click(mark);
    assert.equal(feedback, 1);
    fireEvent.click(screen.getByRole('button', { name: 'Open the first page' }));
    await waitFor(() => assert.ok(screen.getByTestId('first-page')));
    fireEvent.click(screen.getByRole('button', { name: 'Back to My pages' }));
    await waitFor(() => assert.ok(screen.getByTestId('first-page-try')));
    assert.equal(screen.queryByTestId('first-page'), null);
  } finally {
    window.removeEventListener('ledgerflow:feedback', listener);
  }
});
