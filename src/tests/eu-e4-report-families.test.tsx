/**
 * EU-E4: the label filter on the other report families — cash flow, ageing (A/R and A/P) and the tax
 * return. Worked by hand: Tel Aviv sells 300.00 and pays 100.00 rent; Haifa sells 200.00.
 * Location = Tel Aviv leaves cash inflows 300.00 and outflows 100.00; Haifa's 200.00 is gone. A report
 * whose lists are incomplete does not offer the filter at all (hidden, never ignored).
 */
import { stubFetch, stubFetchWithBodies } from './helpers/dom';
import { expectedMoney } from './helpers/currencyExpectations';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import CashFlowView from '../components/ledger/CashFlowView';
import ARAgingReportView from '../components/reporting/ARAgingReportView';
import TaxLiabilityView from '../components/reporting/TaxLiabilityView';
import { scopeDocumentsToLabel, scopeTaxReturnDocuments } from '../lib/reportLabelScope';
import { buildTaxReturn, taxByRate, type TaxableDocument } from '../lib/taxReturnDocs';
import { calculateDocumentNet, calculateDocumentTax } from '../lib/documentMath';
import { documentEntityLabels } from '../areas/tax/domain/tax/ilVatReturn';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import type { Workspace } from '../types';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { addToDateISO, getLocalDateISO } from '../lib/utils';
import { makeBill, makeChartAccount, makeCustomer, makeInvoice, makeTransaction } from './fixtures';

const ago = (days: number) => addToDateISO(getLocalDateISO(), { days: -days });
const line = (accountId: string, amountCents: number, location: string) =>
  ({ accountId, amountCents, dimensions: { location } });
const labelValue = async (view: ReturnType<typeof render>, value: string) => {
  fireEvent.change(view.getByLabelText('Label kind'), { target: { value: 'location' } });
  fireEvent.change(view.getByLabelText('Label value'), { target: { value } });
};

/** The GBP tax workspace both tax tests share: a Tel Aviv invoice and bill, a Haifa invoice. */
function primeTaxLedger(): void {
  useAuthStore.setState({
    user: { uid: 'u1' } as never,
    currentWorkspaceId: 'w1',
    workspaces: [{ id: 'w1', name: 'W', currency: 'GBP', uid: 'owner-1', roles: { u1: 'owner' } } as unknown as Workspace],
  });
  useDataNeedsStore.setState({
    loadedWorkspaceId: 'w1',
    loaded: { invoices: true, bills: true, creditNotes: true, vendorCredits: true },
    failed: {},
  });
  useLedgerStore.setState({
    truncatedCollections: {}, isDataTruncated: false, dimensionNodes: [],
    invoices: [
      makeInvoice({ id: 'i1', amountCents: 12000, taxAmountCents: 2000, taxInclusive: true, taxVersion: 2, taxTreatment: 'standard', date: '2026-08-01', status: 'sent',
        items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 12000, amountCents: 12000, accountId: 'sales', dimensions: { location: 'Tel Aviv' } }] }),
      makeInvoice({ id: 'i2', amountCents: 5000, taxInclusive: true, taxVersion: 2, taxTreatment: 'zero_rated', date: '2026-08-02', status: 'sent',
        items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 5000, amountCents: 5000, accountId: 'sales', dimensions: { location: 'Haifa' } }] }),
    ],
    bills: [makeBill({ id: 'b1', amountCents: 6000, taxAmountCents: 1000, taxInclusive: true, taxVersion: 2, taxTreatment: 'standard', date: '2026-08-05', status: 'approved',
      splits: [{ amountCents: 6000, accountId: 'rent', taxRate: 20, dimensions: { location: 'Tel Aviv' } }] })],
    creditNotes: [],
    vendorCredits: [],
  });
}

describe('EU-E4: the label filter across report families', () => {
  afterEach(() => { cleanup(); });

  test('scopeDocumentsToLabel keeps documents whose invoice items or bill splits carry the value', () => {
    const telAviv = makeInvoice({ id: 'i-ta', items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 30000, amountCents: 30000, accountId: 'sales', dimensions: { location: 'Tel Aviv' } }] });
    const haifa = makeInvoice({ id: 'i-ha', items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 20000, amountCents: 20000, accountId: 'sales', dimensions: { location: 'Haifa' } }] });
    const billTa = makeBill({ id: 'b-ta', splits: [{ amountCents: 10000, accountId: 'rent', dimensions: { location: 'Tel Aviv' } }] });
    const legacy = { id: 'legacy', dimensions: { location: 'tel aviv' } }; // older records keep labels on the document
    const scoped = scopeDocumentsToLabel([telAviv, haifa, billTa, legacy], { dimensionId: 'location', value: 'Tel Aviv' });
    assert.deepEqual(scoped.map(d => d.id), ['i-ta', 'b-ta', 'legacy']);
    assert.deepEqual(scopeDocumentsToLabel([telAviv, haifa], null).map(d => d.id), ['i-ta', 'i-ha']);
  });

  test('EU-E4 tax return: a document split between labels counts only its part for each (Codex P2 on #1160)', () => {
    // 100.00 to Tel Aviv and 200.00 to Haifa, 60.00 tax on the whole invoice; a credit of 30.00 + 6.00 tax on it
    const invoice = { id: 'i-split', amountCents: 36_000, taxAmountCents: 6_000, taxVersion: 2, items: [line('rev', 10_000, 'Tel Aviv'), line('rev', 20_000, 'Haifa')] };
    const credit = { id: 'cn-split', invoiceId: 'i-split', amountCents: 3_600, taxAmountCents: 600, taxVersion: 2 };
    const all = { invoices: [invoice], bills: [], creditNotes: [credit], vendorCredits: [] };
    const figures = (value: string) => {
      const scoped = scopeTaxReturnDocuments(all, { dimensionId: 'location', value });
      return { net: calculateDocumentNet(scoped.invoices[0]), tax: calculateDocumentTax(scoped.invoices[0]), creditNet: calculateDocumentNet(scoped.creditNotes[0]), creditTax: calculateDocumentTax(scoped.creditNotes[0]), lines: scoped.invoices[0].items?.length };
    };
    assert.deepEqual(figures('Tel Aviv'), { net: 10_000, tax: 2_000, creditNet: 1_000, creditTax: 200, lines: 1 });
    assert.deepEqual(figures('Haifa'), { net: 20_000, tax: 4_000, creditNet: 2_000, creditTax: 400, lines: 1 });
    // the two parts add back up to the whole return
    const period = { startDate: '2000-01-01', endDate: '2100-01-01' };
    const box = (value: string | null) => {
      const scoped = scopeTaxReturnDocuments({ ...all, invoices: [{ ...invoice, status: 'sent', date: '2026-01-10' }] }, value ? { dimensionId: 'location', value } : null);
      return buildTaxReturn({ ...period, invoices: scoped.invoices as TaxableDocument[], bills: [], creditNotes: [], claimable: () => true }).boxes.map(b => b.cents);
    };
    assert.deepEqual(box('Tel Aviv').map((c, i) => c + box('Haifa')[i]), box(null));
  });

  test('EU-E4 tax return: a split document\'s tax follows each line\'s own rate', () => {
    // a zero-rated 100.00 line for Tel Aviv and a 200.00 line at 20% for Haifa: all 40.00 of tax is Haifa's
    const bill = { id: 'b-rates', amountCents: 34_000, taxAmountCents: 4_000, taxVersion: 2, splits: [{ ...line('exp', 10_000, 'Tel Aviv'), taxRate: 0 }, { ...line('exp', 20_000, 'Haifa'), taxRate: 20 }] };
    const scoped = (value: string) => scopeTaxReturnDocuments({ invoices: [], bills: [bill], creditNotes: [], vendorCredits: [] }, { dimensionId: 'location', value }).bills[0];
    assert.equal(calculateDocumentTax(scoped('Tel Aviv')), 0);
    assert.equal(calculateDocumentNet(scoped('Tel Aviv')), 10_000);
    assert.equal(calculateDocumentTax(scoped('Haifa')), 4_000);
    assert.equal(calculateDocumentNet(scoped('Haifa')), 20_000);
  });

  test('EU-E4 tax return: tax-inclusive lines split by their own net and tax (Codex P1 on #1160)', () => {
    // 120.00 for Tel Aviv including 20% (100.00 + 20.00) and 110.00 for Haifa including 10% (100.00 + 10.00)
    const bill = { id: 'b-incl', amountCents: 23_000, taxAmountCents: 3_000, taxVersion: 2, pricesIncludeTax: true,
      splits: [{ ...line('exp', 12_000, 'Tel Aviv'), taxRate: 20 }, { ...line('exp', 11_000, 'Haifa'), taxRate: 10 }] };
    const scoped = (value: string) => scopeTaxReturnDocuments({ invoices: [], bills: [bill], creditNotes: [], vendorCredits: [] }, { dimensionId: 'location', value }).bills[0];
    assert.deepEqual([calculateDocumentNet(scoped('Tel Aviv')), calculateDocumentTax(scoped('Tel Aviv'))], [10_000, 2_000]);
    assert.deepEqual([calculateDocumentNet(scoped('Haifa')), calculateDocumentTax(scoped('Haifa'))], [10_000, 1_000]);
  });

  test('EU-E4 tax return: the labels\' parts add back up to the document in whole minor units (Codex P2 on #1160)', () => {
    // two equal tax-inclusive lines of 60.03: net 100.05 and tax 20.01 do not halve evenly
    const invoice = { id: 'i-odd', amountCents: 12_006, taxAmountCents: 2_001, taxVersion: 2, pricesIncludeTax: true, selfAssessedTaxCents: 3,
      items: [{ ...line('rev', 6_003, 'Tel Aviv'), taxRate: 20 }, { ...line('rev', 6_003, 'Haifa'), taxRate: 20 }] };
    const credit = { id: 'cn-odd', invoiceId: 'i-odd', amountCents: 1_201, taxAmountCents: 201, taxVersion: 2 };
    const all = { invoices: [invoice], bills: [], creditNotes: [credit], vendorCredits: [] };
    const parts = ['Tel Aviv', 'Haifa'].map(value => scopeTaxReturnDocuments(all, { dimensionId: 'location', value }));
    const sum = (pick: (p: (typeof parts)[number]) => number) => pick(parts[0]) + pick(parts[1]);
    assert.equal(sum(p => calculateDocumentNet(p.invoices[0])), calculateDocumentNet(invoice));
    assert.equal(sum(p => calculateDocumentTax(p.invoices[0])), 2_001);
    assert.equal(sum(p => calculateDocumentNet(p.creditNotes[0])), 1_000);
    assert.equal(sum(p => calculateDocumentTax(p.creditNotes[0])), 201);
    assert.equal(sum(p => p.invoices[0].selfAssessedTaxCents || 0), 3);
  });

  test('EU-E4 tax return: a narrowed invoice keeps the seller of the whole invoice (Codex P2 on #1160)', () => {
    // the first line names the subsidiary; filtering to the second line's location must not hand the VAT to the books
    const invoice = { id: 'i-seller', amountCents: 23_600, taxAmountCents: 3_600, taxVersion: 2,
      items: [{ accountId: 'rev', amountCents: 10_000, dimensions: { world: 'entity/sub', location: 'Haifa' } }, line('rev', 10_000, 'Tel Aviv')] };
    const scoped = scopeTaxReturnDocuments({ invoices: [invoice], bills: [], creditNotes: [], vendorCredits: [] }, { dimensionId: 'location', value: 'Tel Aviv' }).invoices[0];
    assert.equal(scoped.items?.length, 1);
    assert.deepEqual(documentEntityLabels(scoped), { world: 'entity/sub', location: 'Haifa' });
    assert.equal(calculateDocumentTax(scoped), 1_800);
  });

  test('EU-E4 tax return: prices saved as excluding tax are not read as including it by the older flag (Codex P2 on #1160)', () => {
    // the forms save taxInclusive: true either way; pricesIncludeTax: false says the 100.00 lines are before tax
    const bill = { id: 'b-excl', amountCents: 23_000, taxAmountCents: 3_000, taxVersion: 2, pricesIncludeTax: false, taxInclusive: true,
      splits: [{ ...line('exp', 10_000, 'Tel Aviv'), taxRate: 20 }, { ...line('exp', 10_000, 'Haifa'), taxRate: 10 }] };
    const scoped = scopeTaxReturnDocuments({ invoices: [], bills: [bill], creditNotes: [], vendorCredits: [] }, { dimensionId: 'location', value: 'Tel Aviv' }).bills[0];
    assert.deepEqual([calculateDocumentNet(scoped), calculateDocumentTax(scoped)], [10_000, 2_000]);
  });

  test('EU-E4 tax return: the parts of a two-part tax code add back up across labels too (Codex P2 on #1160)', () => {
    // 2 units of tax, 1 for each part, on two equally labelled lines
    const invoice = { id: 'i-parts', status: 'sent', date: '2026-03-02', amountCents: 202, taxAmountCents: 2, taxVersion: 2,
      taxBreakdown: [{ name: 'GST', rate: 1, taxCents: 1 }, { name: 'PST', rate: 1, taxCents: 1 }],
      items: [{ ...line('rev', 100, 'Tel Aviv'), taxRate: 1 }, { ...line('rev', 100, 'Haifa'), taxRate: 1 }] };
    const rows = (value: string | null) => {
      const scoped = scopeTaxReturnDocuments({ invoices: [invoice], bills: [], creditNotes: [], vendorCredits: [] }, value ? { dimensionId: 'location', value } : null);
      return taxByRate({ invoices: scoped.invoices as TaxableDocument[], bills: [], startDate: '2026-01-01', endDate: '2026-12-31', baseCurrency: 'USD', claimable: () => true });
    };
    const taxOf = (list: ReturnType<typeof rows>, name: string) => list.find(r => r.name === name)?.salesTaxCents ?? 0;
    for (const name of ['GST', 'PST']) {
      assert.equal(taxOf(rows('Tel Aviv'), name) + taxOf(rows('Haifa'), name), taxOf(rows(null), name), `${name} reconciles`);
    }
    assert.equal(taxOf(rows('Tel Aviv'), 'GST') + taxOf(rows('Tel Aviv'), 'PST'), 1, 'each label keeps its own tax');
  });

  test('EU-E4 cash flow: Location = Tel Aviv leaves only its movements', async () => {
    stubFetch(404);
    setComponentWorkspace('owner');
    const chart = [
      makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'sales', code: '4000', name: 'Sales', type: 'income', category: 'Revenue' }),
      makeChartAccount({ id: 'rent', code: '6100', name: 'Rent', type: 'expense', category: 'Operating' }),
    ];
    const ledger = [
      makeTransaction({ id: 't1', date: '2026-03-02', status: 'completed', posted: true, description: 'TA sale',
        lines: [line('cash', 30000, 'Tel Aviv'), line('sales', -30000, 'Tel Aviv')] } as never),
      makeTransaction({ id: 't2', date: '2026-03-03', status: 'completed', posted: true, description: 'Haifa sale',
        lines: [line('cash', 20000, 'Haifa'), line('sales', -20000, 'Haifa')] } as never),
      // the label sits only on the category line — the shape the grid produces; the cash counterpart
      // must survive the filter or the outflow vanishes (Codex P2 on #1160)
      makeTransaction({ id: 't3', date: '2026-03-04', status: 'completed', posted: true, description: 'TA rent',
        lines: [line('rent', 10000, 'Tel Aviv'), { accountId: 'cash', amountCents: -10000 }] } as never),
      // one entry allocating two labels, each pair labelled down to its own cash line: Tel Aviv's
      // filter must take 50.00 of it, never the Haifa pair's 80.00 (Codex P2 on #1160)
      makeTransaction({ id: 't4', date: '2026-03-05', status: 'completed', posted: true, description: 'split rent',
        lines: [line('rent', 5000, 'Tel Aviv'), { accountId: 'cash', amountCents: -5000, dimensions: { location: 'Tel Aviv' } },
          line('rent', 8000, 'Haifa'), { accountId: 'cash', amountCents: -8000, dimensions: { location: 'Haifa' } }] } as never),
      // two labelled category lines over ONE unlabelled cash line: the cash cannot be attributed to
      // Tel Aviv alone, so it is shown on its own Unexplained cash line rather than guessed or refused
      makeTransaction({ id: 't5', date: '2026-03-06', status: 'completed', posted: true, description: 'shared cash',
        lines: [line('rent', 3000, 'Tel Aviv'), line('rent', 2000, 'Haifa'), { accountId: 'cash', amountCents: -5000 }] } as never),
      // a fully unlabelled entry: it belongs to no label, so a label filter must drop it entirely —
      // otherwise every unlabelled movement would contaminate every labelled statement (Codex P2 on #1160)
      makeTransaction({ id: 't6', date: '2026-03-07', status: 'completed', posted: true, description: 'unlabelled rent',
        lines: [{ accountId: 'rent', amountCents: 7000 }, { accountId: 'cash', amountCents: -7000 }] } as never),
    ];
    useLedgerStore.setState({ accounts: chart, transactions: ledger, truncatedCollections: {}, isDataTruncated: false, dimensionNodes: [] });
    const view = render(<CashFlowView startDate="2026-03-01" endDate="2026-03-31" />);
    // the outflow row prints its figure in parentheses, so match on the figure's presence — on the innermost
    // element whose whole text holds it: on KWD books the code and the figure are separate text pieces
    const shows = (cents: number) => (_content: string, element: Element | null) => {
      const figure = expectedMoney(cents);
      return Boolean(element?.textContent?.includes(figure)) && ![...(element?.children || [])].some(child => child.textContent?.includes(figure));
    };
    // inflows 500.00, outflows 350.00 (100 + 50 + 80 + 50 + 70 unlabelled)
    await waitFor(() => assert.ok(view.getAllByText(shows(50000)).length > 0, 'inflows 500.00'));
    assert.ok(view.getAllByText(shows(35000)).length > 0, 'outflows 350.00 with the unlabelled rent');
    await labelValue(view, 'Tel Aviv');
    // TB-9: t5's one unlabelled cash line pays for Tel Aviv's 30.00 and Haifa's 20.00 rent. The books do not say how
    // much of that cash is Tel Aviv's, so the rest of the report is shown and the 50.00 sits on its own named line.
    await waitFor(() => assert.ok(view.getByText('Unexplained cash'), 'the unexplained cash has its own named line'));
    assert.equal(view.queryByTestId('cf-label-refusal'), null);
    assert.ok(view.getAllByText(shows(30000)).length > 0, 'Tel Aviv inflows 300.00');
    assert.ok(view.getAllByText(shows(15000)).length > 0, 'Tel Aviv outflows 150.00 without guessing t5\'s cash');
    assert.ok(view.getAllByText(shows(5000)).length > 0, 't5\'s 50.00 unlabelled cash is on its own line');
    assert.equal((view.getByRole('button', { name: 'Export to Excel' }) as HTMLButtonElement).disabled, false, 'the report can be exported');
    // once that entry is gone (its bank line labelled or split), the filter answers as before
    act(() => useLedgerStore.setState({ transactions: ledger.filter(t => t.id !== 't5') }));
    await waitFor(() => assert.equal(view.queryAllByText(shows(50000)).length, 0, "Haifa's 200.00 is gone"));
    assert.equal(view.queryByTestId('cf-label-refusal'), null);
    assert.ok(view.getAllByText(shows(30000)).length > 0, 'inflows 300.00');
    assert.ok(view.getAllByText(shows(15000)).length > 0,
      'outflows 150.00 — 100 from the rent whose label is alone on its line (its unlabelled cash counterpart kept), 50 from the Tel Aviv pair, none from Haifa');
    assert.equal(view.queryAllByText(shows(28000)).length, 0, 'the other labels’ cash is out');
    assert.equal(view.queryAllByText(shows(7000)).length, 0, 'the fully unlabelled rent belongs to no label and drops out (Codex P2 on #1160)');
    // hidden, not ignored: once entries are left out of this browser the filter is off everywhere —
    // no control, and the figures are the whole loaded ledger again, not a scoped partial one
    act(() => useLedgerStore.setState({ truncatedCollections: { transactions: true } }));
    assert.equal(view.queryByLabelText('Label kind'), null);
    await waitFor(() => assert.ok(view.getAllByText(shows(50000)).length > 0, 'capped: the filter is off, the full loaded ledger shows'));
  });

  test('EU-E4 cash flow in yen books: the label-scoped browser figures convert with the books’ currency (Codex P2 on #1160)', async () => {
    stubFetch(404);
    setComponentWorkspace('owner', 'JPY');
    const chart = [
      makeChartAccount({ id: 'cash', code: '1000', name: 'Cash', type: 'asset', category: 'Cash' }),
      makeChartAccount({ id: 'rent', code: '6100', name: 'Rent', type: 'expense', category: 'Operating' }),
    ];
    // A USD 100 payment at 150 JPY/USD with no stored baseAmountCents: in yen books the outflow is
    // ¥15,000 (15,000 minor units). Without the books' currency the conversion defaults to USD
    // minor units and shows 1,500,000 — the exact figure this test must never see.
    const ledger = [
      makeTransaction({ id: 'fx1', date: '2026-03-02', status: 'completed', posted: true, description: 'USD rent',
        currency: 'USD', exchangeRate: 150,
        lines: [
          { accountId: 'rent', amountCents: 10000, dimensions: { location: 'Tel Aviv' } },
          { accountId: 'cash', amountCents: -10000, dimensions: { location: 'Tel Aviv' } },
        ] } as never),
    ];
    useLedgerStore.setState({ accounts: chart, transactions: ledger, truncatedCollections: {}, isDataTruncated: false, dimensionNodes: [] });
    const view = render(<CashFlowView startDate="2026-03-01" endDate="2026-03-31" />);
    await labelValue(view, 'Tel Aviv');
    // an independent yen oracle, not the app's own formatter — JPY minor units ARE yen (0 decimals)
    const yen = (minor: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'JPY' }).format(minor);
    await waitFor(() => assert.ok(view.getAllByText((content: string) => content.includes(yen(15000))).length > 0,
      `outflow ¥15,000, got figures: ${view.getAllByText(/\d/).map(n => n.textContent).join(' | ')}`));
    assert.equal(view.queryAllByText((content: string) => content.includes('1,500,000')).length, 0,
      'never the USD-scaled figure');
  });

  test('EU-E4 ageing: Location = Tel Aviv keeps only the labelled party', async () => {
    stubFetch(404);
    setComponentWorkspace('owner', 'USD');
    markComponentCollectionsLoaded('customers', 'vendors', 'invoices', 'bills', 'transactions', 'accounts');
    useLedgerStore.setState({
      truncatedCollections: {}, isDataTruncated: false,
      customers: [makeCustomer({ id: 'a', name: 'Acme' }), makeCustomer({ id: 'b', name: 'Bob' })],
      vendors: [],
      invoices: [
        makeInvoice({ id: 'i1', customerId: 'a', amountCents: 50000, date: ago(10), dueDate: ago(-20), status: 'sent',
          items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 50000, amountCents: 50000, accountId: 'sales', dimensions: { location: 'Tel Aviv' } }] }),
        makeInvoice({ id: 'i2', customerId: 'b', amountCents: 10000, date: ago(150), dueDate: ago(120), status: 'overdue',
          items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: 'sales', dimensions: { location: 'Haifa' } }] }),
      ],
      bills: [],
      dimensionNodes: [],
    });
    const view = render(<ARAgingReportView />);
    assert.ok(view.getByRole('row', { name: 'Open the customer aging detail for Acme' }), 'both parties before the filter');
    assert.ok(view.getByRole('row', { name: 'Open the customer aging detail for Bob' }));
    await labelValue(view, 'Tel Aviv');
    await waitFor(() => assert.equal(view.queryByRole('row', { name: 'Open the customer aging detail for Bob' }), null, "Haifa's party is gone"));
    assert.ok(view.getByRole('row', { name: 'Open the customer aging detail for Acme' }));
    // hidden, not ignored: a capped invoice list does not offer the filter, and the filter itself is
    // off — every party is back rather than a scoped view of a partial list
    act(() => useLedgerStore.setState({ truncatedCollections: { invoices: true } }));
    assert.equal(view.queryByLabelText('Label kind'), null);
    await waitFor(() => assert.ok(view.getByRole('row', { name: 'Open the customer aging detail for Bob' }), 'capped: the filter is off, every party shows'));
  });

  test('RCC-1 ageing CSV: a filtered file ends with its "Label filter" row; an unfiltered one has none', async () => {
    stubFetch(404);
    setComponentWorkspace('owner', 'USD');
    useAuthStore.setState(state => ({ workspaces: state.workspaces.map(w => ({ ...w, dimensions: [{ id: 'location', name: 'Location' }] })) }) as never);
    markComponentCollectionsLoaded('customers', 'vendors', 'invoices', 'bills', 'transactions', 'accounts');
    useLedgerStore.setState({
      truncatedCollections: {}, isDataTruncated: false,
      customers: [makeCustomer({ id: 'a', name: 'Acme' }), makeCustomer({ id: 'b', name: 'Bob' })],
      vendors: [],
      invoices: [
        makeInvoice({ id: 'i1', customerId: 'a', amountCents: 50000, date: ago(10), dueDate: ago(-20), status: 'sent',
          items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 50000, amountCents: 50000, accountId: 'sales', dimensions: { location: 'Tel Aviv' } }] }),
        makeInvoice({ id: 'i2', customerId: 'b', amountCents: 10000, date: ago(150), dueDate: ago(120), status: 'overdue',
          items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: 'sales', dimensions: { location: 'Haifa' } }] }),
      ],
      bills: [],
      dimensionNodes: [],
    });
    const created = URL.createObjectURL;
    const revoked = URL.revokeObjectURL;
    let blob: Blob | undefined;
    URL.createObjectURL = (value => { blob = value as Blob; return 'blob:aging'; }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = () => {};
    const download = async (): Promise<string[]> => {
      blob = undefined;
      fireEvent.click(view.getByRole('button', { name: /Export CSV/i }));
      await waitFor(() => assert.ok(blob, 'exported'));
      return (await blob!.text()).replace(/^\uFEFF/, '').split('\r\n');
    };
    const view = render(<ARAgingReportView />);
    try {
      const whole = await download();
      assert.equal(whole.length, 3, 'header, Acme, Bob');
      assert.ok(!whole.some(row => row.includes('Label filter')), 'no filter, no row');
      await labelValue(view, 'Tel Aviv');
      await waitFor(() => assert.equal(view.queryByRole('row', { name: 'Open the customer aging detail for Bob' }), null));
      const filtered = await download();
      assert.deepEqual(filtered.map(row => row.split(',')[0]), ['"Customer"', '"Acme"', '"Label filter"']);
      assert.match(filtered.at(-1)!, /^"Label filter","Location is Tel Aviv"(,"")+$/);
      assert.equal(filtered.at(-1)!.split(',').length, filtered[0].split(',').length, 'one cell per column');
    } finally {
      URL.createObjectURL = created;
      URL.revokeObjectURL = revoked;
    }
  });

  test('EU-E4 tax return: Location = Tel Aviv keeps its boxes, credits follow their invoice', async () => {
    stubFetchWithBodies(200, { returns: [] });
    primeTaxLedger();
    const view = render(<TaxLiabilityView startDate="2026-07-01" endDate="2026-09-30" />);
    const box = (key: string) => within(view.getByRole('table', { name: 'Tax return boxes' })).getAllByRole('row')
      .find(r => r.textContent?.startsWith(key))?.textContent || '';
    const fileButton = () => view.getByRole('button', { name: 'File this return' }) as HTMLButtonElement;
    assert.match(box('1'), /£20\.00/, 'tax on sales before the filter');
    assert.match(box('8'), /£50\.00/, 'zero-rated Haifa sales before the filter');
    await waitFor(() => assert.equal(fileButton().disabled, false, 'filing is ready before the filter'));
    await labelValue(view, 'Tel Aviv');
    await waitFor(() => assert.doesNotMatch(box('8'), /50\.00/, "Haifa's zero-rated sales are gone"));
    assert.match(box('1'), /£20\.00/, "Tel Aviv's tax stays");
    assert.match(box('4'), /£10\.00/, "Tel Aviv's bill still reclaims its tax");
    // filing records the whole period — it is off over a label-scoped preview, and back when cleared
    assert.equal(fileButton().disabled, true, 'filing is disabled while the preview is label-scoped');
    fireEvent.change(view.getByLabelText('Label kind'), { target: { value: '' } });
    await waitFor(() => assert.equal(fileButton().disabled, false, 'clearing the label re-enables filing'));
    // hidden, not ignored: a capped invoice list does not offer the filter
    act(() => useDataNeedsStore.setState({ loaded: { invoices: false, bills: true, creditNotes: true, vendorCredits: true } }));
    act(() => useLedgerStore.setState({ truncatedCollections: { invoices: true } }));
    assert.equal(view.queryByLabelText('Label kind'), null);
  });

  test('EU-E4 tax return: the filed comparison is hidden while the label filter is on', async () => {
    stubFetchWithBodies(200, { returns: [{ id: 'r1', startDate: '2026-07-01', endDate: '2026-09-30', boxes: [], filedAt: '2026-10-05T09:00:00.000Z', reference: 'Q3' }] });
    primeTaxLedger();
    const view = render(<TaxLiabilityView startDate="2026-07-01" endDate="2026-09-30" />);
    await waitFor(() => assert.ok(view.queryByText(/Filed on/), 'the filed banner shows before the filter'));
    await labelValue(view, 'Tel Aviv');
    // an empty `changes` must not read as "nothing has changed" — no comparison is made under a filter
    await waitFor(() => assert.equal(view.queryByText(/Filed on/), null, 'the comparison is hidden while the label is on'));
    assert.equal(view.queryByText(/Nothing has changed/), null, 'nor the empty-comparison line');
    fireEvent.change(view.getByLabelText('Label kind'), { target: { value: '' } });
    await waitFor(() => assert.ok(view.queryByText(/Filed on/), 'back once the label is cleared'));
  });

  // D-38 × EU-E4 (merge of #1170 with main): the chart of tax to pay by month reads the same label-scoped documents as
  // the boxes. Worked by hand, in pounds: August = Tel Aviv's sale tax £20.00 − its bill's £10.00 = £10.00; September =
  // a Haifa sale of £60.00 including £10.00 tax = £10.00. Location = Tel Aviv: August £10.00, September £0.00.
  test('D-38 tax return chart: the months follow the label filter, like the boxes', async () => {
    stubFetchWithBodies(200, { returns: [] });
    primeTaxLedger();
    act(() => useLedgerStore.setState(state => ({ invoices: [...state.invoices,
      makeInvoice({ id: 'i3', amountCents: 6000, taxAmountCents: 1000, taxInclusive: true, taxVersion: 2, taxTreatment: 'standard', date: '2026-09-10', status: 'sent',
        items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 6000, amountCents: 6000, accountId: 'sales', dimensions: { location: 'Haifa' } }] })] })));
    const view = render(<TaxLiabilityView startDate="2026-07-01" endDate="2026-09-30" />);
    const chart = view.getByRole('region', { name: 'Tax to pay by month' });
    fireEvent.click(within(chart).getByRole('button', { name: 'Table' }));
    const month = (label: string) => within(chart).getAllByRole('row').find(r => r.textContent?.includes(label))?.textContent || '';
    assert.match(month('2026-08'), /£10\.00/, 'August before the filter');
    assert.match(month('2026-09'), /£10\.00/, 'September before the filter: the Haifa sale');
    await labelValue(view, 'Tel Aviv');
    await waitFor(() => assert.match(month('2026-09'), /£0\.00/, 'September without Haifa'));
    assert.match(month('2026-08'), /£10\.00/, 'August is all Tel Aviv');
  });
});

