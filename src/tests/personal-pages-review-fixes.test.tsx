/**
 * Personal pages PR2 ("Keep this"): write, save, read back, compare; choices; entries behind a figure; a kept page
 * opens and refreshes with AI turned off; Flo's offer keeps or drops.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FloOwnPageOffer } from '../areas/reports/ui/FloOwnPageOffer';
import OwnPagesView from '../components/reporting/OwnPagesView';
import { PersonalPageBricks } from '../areas/reports/ui/PersonalPageBricks';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useUIStore } from '../stores/useUIStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { checkRecipe, ownPagesKey, parseRecipeStore, withRecipe, type PageRecipe } from '../lib/ownPages';
import { formatMoney } from '../lib/moneyFormat';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { FIVE_SHOPS } from './helpers/fiveShops';

const realFetch = globalThis.fetch;
const authBefore = useAuthStore.getState();
afterEach(() => {
  cleanup(); globalThis.fetch = realFetch; localStorage.clear(); window.history.pushState({}, '', '/');
  useAuthStore.setState(authBefore, true);
  useLedgerStore.getState().setDimensionNodes([]);
  useLedgerStore.getState().setAccounts([]);
  useLedgerStore.getState().setVendors([]);
  useDataNeedsStore.setState({ asked: [], loaded: {}, loadedWorkspaceId: null, failed: {}, trouble: {} });
});

const SHOP_CHOICE = { id: 'shop', name: 'Shop', value: 'alder', sets: 'label', label: 'location' } as const;

function shopRecipe(over: Partial<PageRecipe> = {}): PageRecipe {
  const checked = checkRecipe({
    version: 3, id: 'page-shops', name: 'My shops', layer: 'person',
    choices: [SHOP_CHOICE],
    bricks: [{ id: 'electricity', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'lastYear', listensTo: ['shop'] }],
    ...over,
  });
  assert.ok(checked, 'the test recipe passes the recipe checks');
  return checked;
}

function setUp(presave?: PageRecipe): void {
  setComponentWorkspace('owner', 'USD');
  useLedgerStore.getState().setDimensionNodes(FIVE_SHOPS.map(shop => ({
    id: shop.id, dimensionId: 'location', description: shop.name, status: 'active',
  })) as never);
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, currency: 'USD', dimensions: [{ id: 'location', name: 'Location', role: 'informational' }] } as never] });
  if (presave) {
    const result = withRecipe(null, presave);
    assert.ok(!('problem' in result));
    localStorage.setItem(ownPagesKey('test-user', 'component-workspace'), result.text);
  }
}

function reportAnswer(reportId: string, params: URLSearchParams, amount?: number) {
  const baseCurrency = 'USD';
  const scope = { workspaceId: 'component-workspace', baseCurrency, timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' };
  if (reportId === 'general-ledger') {
    return {
      reportId, title: 'General Ledger', category: 'ledger', generatedAt: '2026-12-27T00:00:00Z', scope,
      columns: [
        { id: 'date', header: 'Date', kind: 'date' }, { id: 'account', header: 'Account', kind: 'text' },
        { id: 'description', header: 'Description', kind: 'text' }, { id: 'reference', header: 'Reference', kind: 'text' },
        { id: 'debitCents', header: 'Debit', kind: 'money_cents' }, { id: 'creditCents', header: 'Credit', kind: 'money_cents' },
        { id: 'runningBalanceCents', header: 'Balance', kind: 'money_cents' },
      ],
      rows: [{ id: 'gl:entry:shop-electricity:tx-1:0', depth: 1, cells: {
        date: '2026-01-12', account: '5100 — Electricity', description: 'Electricity Alder January', reference: 'FH-1',
        debitCents: 111100, creditCents: 0, runningBalanceCents: 111100,
      } }],
      totals: { date: '', account: 'Total Period Activity', description: '', reference: '', debitCents: 111100, creditCents: 0, runningBalanceCents: null },
      emptyMessage: 'No entries', provenance: { source: 'server', calculatedAt: '2026-12-27T00:00:00Z' },
    };
  }
  const value = amount ?? 111100;
  return {
    reportId, title: 'Profit and Loss', category: 'financial_statement', generatedAt: '2026-12-27T00:00:00Z', scope,
    columns: [
      { id: 'code', header: 'Code', kind: 'text' }, { id: 'account', header: 'Account', kind: 'text' },
      { id: 'section', header: 'Section', kind: 'text' }, { id: 'amountCents', header: 'Amount', kind: 'money_cents' },
    ],
    rows: [{ id: 'acc:shop-electricity', depth: 1, cells: {
      code: '5100', account: 'Electricity', section: 'Operating Expenses', amountCents: value,
    }, drilldown: { kind: 'account', targetId: 'shop-electricity', ...(params.get('startDate') ? { startDate: params.get('startDate')! } : {}), ...(params.get('endDate') ? { endDate: params.get('endDate')! } : {}) } }],
    totals: { code: '', account: 'Net Income', section: 'Summary', amountCents: value },
    emptyMessage: 'Nothing found', provenance: { source: 'server', calculatedAt: '2026-12-27T00:00:00Z' },
  };
}

interface Asked { url: string; reportId: string; params: URLSearchParams }
function stubReports(options: { refuseGL?: boolean; nextAmount?: () => number } = {}): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://x.test');
    const reportId = url.pathname.split('/').pop() || '';
    asked.push({ url: url.pathname + url.search, reportId, params: url.searchParams });
    if (!url.pathname.startsWith('/api/v1/reports/registry/')) {
      return new Response(JSON.stringify({ message: 'Not a report request' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    if (reportId === 'general-ledger' && options.refuseGL) {
      return new Response(JSON.stringify({ message: 'You do not have permission to open entries.' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }
    let amount: number | undefined;
    if (reportId === 'profit-and-loss') {
      const labels = url.searchParams.get('labels') || '';
      const lastYear = (url.searchParams.get('startDate') || '').startsWith('2025');
      if (lastYear) amount = 555500;
      else if (options.nextAmount) amount = options.nextAmount();
      else if (labels === 'location=birch') amount = 222200;
      else if (labels === 'location=cedar') amount = 333300;
      else if (labels === 'location=alder') amount = 111100;
      else amount = 999900;
    }
    return new Response(JSON.stringify(reportAnswer(reportId, url.searchParams, amount)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return asked;
}

test('entries behind a parent row and behind a child row each add up to their own figure, not the whole family', async () => {
  setUp();
  useLedgerStore.getState().setAccounts([
    { id: 'parent', name: 'Parent cost', type: 'expense' },
    { id: 'child', name: 'Child cost', type: 'expense', parentId: 'parent' },
    { id: 'grand', name: 'Grand cost', type: 'expense', parentId: 'child' },
  ] as never);
  const recipe = checkRecipe({
    version: 4, id: 'page-parent-child', name: 'Parent and child', layer: 'person', choices: [],
    bricks: [
      { id: 'parent', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'none', labels: '', account: 'parent' },
      { id: 'child', kind: 'report', report: 'profit-and-loss', period: 'this-year', compare: 'none', labels: '', account: 'child' },
    ],
  });
  assert.ok(recipe);
  setUp(recipe);
  const scope = { workspaceId: 'component-workspace', baseCurrency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' };
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://x.test');
    asked.push(url.pathname + url.search);
    if (url.pathname.endsWith('/profit-and-loss')) {
      return new Response(JSON.stringify({
        reportId: 'profit-and-loss', title: 'Profit & Loss', category: 'financial_statement', generatedAt: '2026-12-27T00:00:00Z', scope,
        columns: [{ id: 'account', header: 'Account', kind: 'text' }, { id: 'amountCents', header: 'Amount', kind: 'money_cents' }],
        rows: [
          { id: 'acc:parent', depth: 1, cells: { account: 'Parent cost', amountCents: 10000 }, drilldown: { kind: 'account', targetId: 'parent' } },
          { id: 'acc:child', depth: 1, cells: { account: 'Child cost', amountCents: 20000 }, drilldown: { kind: 'account', targetId: 'child' } },
        ],
        emptyMessage: 'Nothing found', provenance: { source: 'server', calculatedAt: '2026-12-27T00:00:00Z' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    const ledger = reportAnswer('general-ledger', url.searchParams) as { rows: Array<{ cells: Record<string, unknown> }>; totals: Record<string, unknown> };
    const accountId = url.searchParams.get('accountId');
    const amount = accountId === 'parent' ? 10000 : 20000;
    ledger.rows[0].cells = { ...ledger.rows[0].cells, description: `Entry ${accountId}`, debitCents: amount, creditCents: 0 };
    return new Response(JSON.stringify(ledger), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  render(<OwnPagesView />);
  await waitFor(() => assert.equal(screen.getAllByRole('button', { name: /Drill down into/ }).length, 2));
  const inspect = screen.getAllByRole('button', { name: /Drill down into/ });
  fireEvent.click(inspect[0]);
  await waitFor(() => assert.ok(asked.some(item => item.includes('/general-ledger') && item.includes('accountId=parent'))));
  await waitFor(() => assert.match(screen.getByTestId('own-page-entries').textContent!, /Entry parent/));
  const parentText = screen.getByTestId('own-page-entries').textContent!;
  assert.ok(parentText.includes(formatMoney(10000, 'USD')), 'the parent figure 100 is shown by its own entries');
  assert.equal(parentText.includes(formatMoney(30000, 'USD')), false, 'the child entries are not added to the parent figure');
  assert.equal(asked.some(item => item.includes('/general-ledger') && item.includes('accountId=child')), false);
  fireEvent.click(inspect[1]);
  await waitFor(() => assert.ok(asked.some(item => item.includes('/general-ledger') && item.includes('accountId=child'))));
  await waitFor(() => assert.match(screen.getAllByTestId('own-page-entries').map(node => node.textContent).join(' '), /Entry child/));
  assert.ok(screen.getAllByTestId('own-page-entries').map(node => node.textContent).join(' ').includes(formatMoney(20000, 'USD')), 'the child figure 200 is shown by its own entries');
});

test('each report with a party opens the right record type, and a sales-by-customer row opens a customer', async () => {
  const cases: Array<[string, 'customer' | 'vendor']> = [
    ['ar-aging-summary', 'customer'], ['open-invoices', 'customer'], ['sales-by-customer', 'customer'],
    ['ap-aging-summary', 'vendor'], ['open-bills', 'vendor'], ['expenses-by-vendor', 'vendor'],
  ];
  for (const [report, expected] of cases) {
    setUp();
    const scope = { workspaceId: 'component-workspace', baseCurrency: 'USD', timezone: 'UTC', fiscalYearStartMonth: 1, basis: 'accrual' };
    globalThis.fetch = (async () => new Response(JSON.stringify({
      reportId: report, title: report, category: 'report', generatedAt: '2026-12-27T00:00:00Z', scope,
      columns: [{ id: 'party', header: 'Party', kind: 'text' }, { id: 'amountCents', header: 'Amount', kind: 'money_cents' }],
      rows: [{ id: 'row-1', depth: 1, cells: { party: 'Party One', amountCents: 5000 }, drilldown: { kind: 'party', targetId: 'party-1' } }],
      emptyMessage: 'Nothing found', provenance: { source: 'server', calculatedAt: '2026-12-27T00:00:00Z' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    const recipe = checkRecipe({
      version: 2, id: `page-party-${report}`, name: `Party ${report}`, layer: 'person', choices: [],
      bricks: [{ id: 'r1', kind: 'report', report, period: 'this-year', compare: 'none', labels: '' }],
    });
    assert.ok(recipe, report);
    useUIStore.setState({ focusRecord: null });
    const view = render(<PersonalPageBricks recipe={recipe} workspaceId="component-workspace" />);
    fireEvent.click(await screen.findByRole('button', { name: /Drill down into/ }));
    assert.deepEqual(useUIStore.getState().focusRecord, { type: expected, id: 'party-1' }, `${report} opens a ${expected}`);
    view.unmount();
    cleanup();
  }
});

test('books without labels of their own use the built-in labels for the page, the offer and saving', async () => {
  setUp(shopRecipe());
  const workspace = useAuthStore.getState().workspaces[0];
  useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [] } as never] });
  const asked = stubReports();
  const view = render(<OwnPagesView />);
  await waitFor(() => assert.ok(asked.some(item => item.reportId === 'profit-and-loss' && item.params.get('labels') === 'location=alder')));
  assert.equal(screen.getByTestId('own-page-part').textContent!.includes('not possible'), false, 'the built-in Location label is known without a workspace label');
  assert.equal(screen.getByTestId('own-page-part').textContent!.includes('unknown label'), false);
  view.unmount();
  cleanup();

  setUp();
  useAuthStore.setState({ workspaces: [{ ...workspace, dimensions: [] } as never] });
  stubReports();
  const recipe = shopRecipe({ id: 'page-built-in-label', name: 'Built-in label page' });
  render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  const select = screen.getByLabelText('Choice Shop') as HTMLSelectElement;
  assert.ok(Array.from(select.options).some(option => option.value === 'alder'), 'the built-in Location values are offered');
  assert.equal(screen.queryByRole('alert'), null, 'the offer says nothing about a missing label');
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  assert.match(screen.getByRole('status').textContent!, /Kept in My pages/);
  assert.ok(parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes.some(item => item.id === 'page-built-in-label'), 'saving through recipeContextFor accepts the built-in label');
});

test('the offer shows only the period and comparison values the linked choices have, and Keep works', async () => {
  setUp();
  stubReports();
  const recipe = checkRecipe({
    version: 3, id: 'page-offer-narrow', name: 'Narrow offer', layer: 'person',
    choices: [
      { id: 'when', name: 'When', values: ['last-year'], value: 'last-year', sets: 'period' },
      { id: 'against', name: 'Compare with', values: ['lastYear'], value: 'lastYear', sets: 'compare' },
    ],
    bricks: [{ id: 'r1', kind: 'report', report: 'profit-and-loss', period: 'last-year', compare: 'lastYear', listensTo: ['when', 'against'] }],
  });
  assert.ok(recipe);
  render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  const period = screen.getByLabelText('Profit & Loss Period') as HTMLSelectElement;
  const compare = screen.getByLabelText('Profit & Loss Compare with') as HTMLSelectElement;
  assert.deepEqual(Array.from(period.options).map(option => option.value), ['last-year'], 'only the linked period choice values are shown');
  assert.deepEqual(Array.from(compare.options).map(option => option.value), ['lastYear'], 'only the linked compare choice values are shown');
  assert.equal(screen.queryByRole('alert'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  assert.match(screen.getByRole('status').textContent!, /Kept in My pages/);
  const stored = parseRecipeStore(localStorage.getItem(ownPagesKey('test-user', 'component-workspace'))!).recipes[0];
  assert.equal(stored.choices.find(choice => choice.id === 'when')?.value, 'last-year');
  assert.equal(stored.choices.find(choice => choice.id === 'against')?.value, 'lastYear');
});

test('a page kept from floating Flo appears at once in an already open My pages screen', async () => {
  setUp();
  stubReports();
  render(<OwnPagesView />);
  const recipe = shopRecipe({ id: 'page-from-flo', name: 'Page from Flo' });
  render(<FloOwnPageOffer recipe={recipe} workspaceId="component-workspace" />);
  fireEvent.click(screen.getByRole('button', { name: 'Keep this page' }));
  assert.ok(screen.getAllByRole('status').some(node => /Kept in My pages/.test(node.textContent!)), 'Flo says the page is kept');
  await waitFor(() => assert.ok(screen.getByRole('heading', { name: 'Page from Flo' })));
  assert.ok(screen.getByRole('button', { name: 'Change page' }));
});
