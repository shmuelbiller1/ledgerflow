/**
 * C-45: Sales tax by place — taxable sales, exempt sales, and tax collected per
 * country / state / county / city, with credit notes, unplaced/unconverted guards,
 * drill-through to Sales, and USD / JPY / KWD CSV export.
 */
import './helpers/dom';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SalesTaxByPlaceReportView from '../components/reporting/SalesTaxByPlaceReportView';
import { computeSalesTaxByPlace } from '../lib/tax/salesTaxByPlace';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { unnamedInteractives, assertKeyboardReachable, assertTablesNamed, assertNoSeriousAxeViolations } from './helpers/accessibility';

// D-38: the screen now draws a tax chart (recharts measures its box), as chart-kinds.test.tsx does
globalThis.ResizeObserver = window.ResizeObserver;

// D-38: the screen now draws a tax chart (recharts measures its box), as chart-kinds.test.tsx does
globalThis.ResizeObserver = window.ResizeObserver;

afterEach(() => {
  cleanup();
  mock.restoreAll();
});

test('C-45: computeSalesTaxByPlace groups country/state/county/city, nets credit notes, and isolates unplaced & unconverted docs', () => {
  const result = computeSalesTaxByPlace({
    startDate: '2026-03-01',
    endDate: '2026-03-31',
    baseCurrency: 'USD',
    customers: [
      {
        id: 'cust-exempt',
        metadata: {
          exemptionCertificate: { number: 'EX-100', issuedDate: '2025-01-01', expiresDate: '2027-01-01' },
          taxPlace: { country: 'US', state: 'TX', county: 'Travis', city: 'Austin' },
        },
      },
    ],
    invoices: [
      {
        id: 'inv-austin-taxable',
        status: 'sent',
        date: '2026-03-05',
        currency: 'USD',
        taxVersion: 2,
        taxAmountCents: 1_650,
        amountCents: 21_650,
        taxTreatment: 'standard',
        metadata: { taxPlace: { country: 'US', state: 'TX', county: 'Travis', city: 'Austin' } },
      },
      {
        id: 'inv-austin-exempt',
        status: 'paid',
        date: '2026-03-08',
        customerId: 'cust-exempt',
        currency: 'USD',
        taxVersion: 2,
        taxAmountCents: 0,
        amountCents: 15_000,
        taxTreatment: 'exempt',
      },
      // US sale with missing state -> unplaced, never guessed
      {
        id: 'inv-unplaced',
        status: 'sent',
        date: '2026-03-10',
        currency: 'USD',
        taxVersion: 2,
        taxAmountCents: 400,
        amountCents: 5_400,
        taxTreatment: 'standard',
        metadata: { taxPlace: { country: 'US' } },
      },
      // Foreign currency with no exchange rate -> isolated in unconvertedForeign
      {
        id: 'inv-jpy-no-fx',
        status: 'sent',
        date: '2026-03-12',
        currency: 'JPY',
        taxVersion: 2,
        taxAmountCents: 5_000,
        amountCents: 55_000,
        taxTreatment: 'standard',
        metadata: { taxPlace: { country: 'JP', city: 'Tokyo' } },
      },
    ],
    creditNotes: [
      {
        id: 'cn-austin',
        invoiceId: 'inv-austin-taxable',
        status: 'sent',
        date: '2026-03-15',
        currency: 'USD',
        taxVersion: 2,
        taxAmountCents: 330,
        amountCents: 4_330,
        taxTreatment: 'standard',
      },
    ],
  });

  assert.equal(result.rows.length, 1);
  const austin = result.rows[0];
  assert.equal(austin.country, 'US');
  assert.equal(austin.state, 'TX');
  assert.equal(austin.county, 'Travis');
  assert.equal(austin.city, 'Austin');
  assert.equal(austin.taxableSalesCents, 16_000);
  assert.equal(austin.exemptSalesCents, 15_000);
  assert.equal(austin.taxCollectedCents, 1_320);
  assert.equal(austin.grossSalesCents, 31_000);
  assert.equal(austin.documentCount, 3);
  assert.equal(austin.sampleInvoiceId, 'inv-austin-taxable');

  assert.equal(result.unplaced.documentCount, 1);
  assert.equal(result.unplaced.netCents, 5_000);
  assert.equal(result.unconvertedForeign.documentCount, 1);
  assert.deepEqual(result.unconvertedForeign.currencies, ['JPY']);
});

for (const { currency, subtotal, tax, expectedCsvTaxable, expectedCsvTax } of [
  { currency: 'USD', subtotal: 25_000, tax: 2_000, expectedCsvTaxable: '250.00', expectedCsvTax: '20.00' },
  { currency: 'JPY', subtotal: 25_000, tax: 2_500, expectedCsvTaxable: '25000', expectedCsvTax: '2500' },
  { currency: 'KWD', subtotal: 25_000, tax: 1_250, expectedCsvTaxable: '25.000', expectedCsvTax: '1.250' },
]) {
  test(`C-45: SalesTaxByPlaceReportView drills to invoice and exports ${currency} CSV`, async () => {
    setComponentWorkspace('accountant');
    markComponentCollectionsLoaded('invoices', 'creditNotes', 'customers');
    const ws = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({
      isGuest: true,
      workspaces: [{ ...ws, currency }],
    });
    useLedgerStore.setState({
      invoices: [{
        id: `inv-place-${currency}`,
        invoiceNumber: 'INV-45',
        customerId: 'c1',
        customerName: 'Austin Buyer',
        status: 'sent',
        date: '2026-04-10',
        dueDate: '2026-05-10',
        currency,
        taxVersion: 2,
        taxAmountCents: tax,
        amountCents: subtotal + tax,
        taxTreatment: 'standard',
        metadata: { taxPlace: { country: 'US', state: 'TX', county: 'Travis', city: 'Austin' } },
        items: [],
      }] as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
      creditNotes: [],
      customers: [],
    });

    const blobs: string[] = [];
    mock.method(URL, 'createObjectURL', (blob: Blob) => {
      void blob.text().then(t => blobs.push(t));
      return 'blob:stp';
    });
    mock.method(URL, 'revokeObjectURL', () => {});
    mock.method(HTMLAnchorElement.prototype, 'click', () => {});

    render(<SalesTaxByPlaceReportView startDate="2026-04-01" endDate="2026-04-30" />);
    await waitFor(() => assert.ok(screen.getByText('Austin')));

    // Drill-through to invoice
    fireEvent.click(screen.getByRole('button', { name: '1' }));
    assert.deepEqual(useUIStore.getState().focusRecord, { type: 'invoice', id: `inv-place-${currency}` });

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => assert.equal(blobs.length, 1));
    assert.match(blobs[0], new RegExp(`"${expectedCsvTaxable.replace('.', '\\.')}"`));
    assert.match(blobs[0], new RegExp(`"${expectedCsvTax.replace('.', '\\.')}"`));
    assert.match(blobs[0], /"Travis","Austin"/);
  });
}

test('C-45: standard taxed invoice stays taxable even if customer later receives an exemption certificate, and country filter resets across periods', async () => {
  const res = computeSalesTaxByPlace({
    startDate: '2026-06-01',
    endDate: '2026-06-30',
    baseCurrency: 'USD',
    customers: [{
      id: 'c-later-cert',
      metadata: {
        exemptionCertificate: { number: 'CERT-9', issuedDate: '2026-01-01', expiresDate: '2027-01-01' },
      },
    }],
    invoices: [{
      id: 'inv-std-taxed',
      customerId: 'c-later-cert',
      status: 'sent',
      date: '2026-06-10',
      currency: 'USD',
      taxVersion: 2,
      taxAmountCents: 825,
      amountCents: 10_825,
      taxTreatment: 'standard',
      metadata: { taxPlace: { country: 'US', state: 'TX', city: 'Dallas' } },
    }],
  });
  assert.equal(res.rows[0].taxableSalesCents, 10_000);
  assert.equal(res.rows[0].exemptSalesCents, 0);

  setComponentWorkspace('accountant');
  markComponentCollectionsLoaded('invoices', 'creditNotes', 'customers');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ isGuest: true, workspaces: [{ ...ws, currency: 'USD' }] });
  useLedgerStore.setState({
    invoices: [
      {
        id: 'inv-us-q1',
        status: 'sent',
        date: '2026-01-15',
        currency: 'USD',
        taxVersion: 2,
        taxAmountCents: 500,
        amountCents: 5_500,
        taxTreatment: 'standard',
        metadata: { taxPlace: { country: 'US', state: 'TX', city: 'Austin' } },
      },
      {
        id: 'inv-il-q2',
        status: 'sent',
        date: '2026-05-15',
        currency: 'USD',
        taxVersion: 2,
        taxAmountCents: 900,
        amountCents: 5_900,
        taxTreatment: 'standard',
        metadata: { taxPlace: { country: 'IL', city: 'Tel Aviv' } },
      },
    ] as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
    creditNotes: [],
    customers: [],
  });

  render(<SalesTaxByPlaceReportView startDate="2026-01-01" endDate="2026-01-31" />);
  await waitFor(() => assert.ok(screen.getByText('Austin')));
  const countrySelect = screen.getByLabelText('Country') as HTMLSelectElement;
  fireEvent.change(countrySelect, { target: { value: 'US' } });
  assert.equal(countrySelect.value, 'US');

  // Switch period to May 2026 where only IL exists -> filter falls back to ALL and shows Tel Aviv
  fireEvent.change(screen.getByLabelText('Reporting period start date'), { target: { value: '2026-05-01' } });
  fireEvent.change(screen.getByLabelText('Reporting period end date'), { target: { value: '2026-05-31' } });
  await waitFor(() => assert.ok(screen.getByText('Tel Aviv')));
  assert.equal((screen.getByLabelText('Country') as HTMLSelectElement).value, 'ALL');
});

test('C-52: sales tax by place passes the C-3/C-4 checks — named filter and drills, keyboard reach, captioned table, axe', async () => {
  setComponentWorkspace('accountant');
  markComponentCollectionsLoaded('invoices', 'creditNotes', 'customers');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ isGuest: true, workspaces: [{ ...ws, currency: 'USD' }] });
  useLedgerStore.setState({
    invoices: [{
      id: 'inv-a11y',
      invoiceNumber: 'INV-45',
      customerId: 'c1',
      customerName: 'Austin Buyer',
      status: 'sent',
      date: '2026-04-10',
      dueDate: '2026-05-10',
      currency: 'USD',
      taxVersion: 2,
      taxAmountCents: 1650,
      amountCents: 21650,
      taxTreatment: 'standard',
      metadata: { taxPlace: { country: 'US', state: 'TX', county: 'Travis', city: 'Austin' } },
      items: [],
    }] as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
    creditNotes: [],
    customers: [],
  });
  const view = render(<SalesTaxByPlaceReportView startDate="2026-04-01" endDate="2026-04-30" />);
  await waitFor(() => assert.ok(screen.getByText('Austin')));
  // C-3: the country filter and the drill-through are named controls.
  assert.deepEqual(unnamedInteractives(view.container), []);
  assert.ok((screen.getByLabelText('Country') as HTMLSelectElement).options.length >= 2, 'the filter lists its countries');
  assert.ok(screen.getByRole('button', { name: '1' }), 'the document-count drill is a button');
  // C-4: keyboard reach on every enabled control.
  assertKeyboardReachable(view.container);
  assertTablesNamed(view.container);
  await assertNoSeriousAxeViolations(view.container, 'sales tax by place');
});
