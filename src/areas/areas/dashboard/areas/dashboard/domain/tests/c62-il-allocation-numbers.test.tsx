/**
 * C-62: Israeli allocation number (מספר הקצאה / "חשבוניות ישראל") working report —
 * dated 2024–2026 ILS thresholds, 9-digit validation, masked buyer VAT, manual entry
 * drill-through to Sales (no live ITA API), and USD / JPY / KWD per-row CSV formatting.
 */
import './helpers/dom';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import IlAllocationNumbersReportView from '../components/reporting/IlAllocationNumbersReportView';
import { buildIlAllocationReport } from '../areas/tax/domain/tax/ilAllocationReport';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

afterEach(() => {
  cleanup();
  mock.restoreAll();
});

test('C-62: buildIlAllocationReport enforces 2024-2026 thresholds, 9-digit validation, and buyer VAT masking', () => {
  const customers = [
    { id: 'c-biz', name: 'Tel Aviv Corp', metadata: { vatNumber: '514999888' } },
    { id: 'c-unknown', name: 'Unrecorded Buyer' },
  ];

  const invoices = [
    // After 2026-06-01 threshold is 5,000 ILS (500,000 agorot): 6,000 ILS net + 18% VAT (1,080 ILS) -> missing!
    {
      id: 'inv-missing',
      invoiceNumber: 'INV-62-1',
      customerId: 'c-biz',
      status: 'sent',
      date: '2026-07-10',
      currency: 'ILS',
      taxVersion: 2,
      taxAmountCents: 108_000,
      amountCents: 708_000,
    },
    // Valid 9-digit number -> counted in complete, hidden unless includeComplete=true
    {
      id: 'inv-ok',
      invoiceNumber: 'INV-62-2',
      customerId: 'c-biz',
      status: 'paid',
      date: '2026-07-11',
      currency: 'ILS',
      taxVersion: 2,
      taxAmountCents: 108_000,
      amountCents: 708_000,
      metadata: { ilAllocationNumber: '123456789' },
    },
    // Invalid 5-digit number -> flagged as invalid
    {
      id: 'inv-bad',
      invoiceNumber: 'INV-62-3',
      customerId: 'c-biz',
      status: 'sent',
      date: '2026-07-12',
      currency: 'ILS',
      taxVersion: 2,
      taxAmountCents: 108_000,
      amountCents: 708_000,
      metadata: { ilAllocationNumber: '12345' },
    },
    // Missing buyer VAT above threshold -> unknown
    {
      id: 'inv-novat',
      invoiceNumber: 'INV-62-4',
      customerId: 'c-unknown',
      status: 'sent',
      date: '2026-07-13',
      currency: 'ILS',
      taxVersion: 2,
      taxAmountCents: 108_000,
      amountCents: 708_000,
    },
    // Below 2026-02 threshold (10,000 ILS): 6,000 ILS net in Feb 2026 -> not required!
    {
      id: 'inv-below-feb',
      invoiceNumber: 'INV-62-5',
      customerId: 'c-biz',
      status: 'sent',
      date: '2026-02-10',
      currency: 'ILS',
      taxVersion: 2,
      taxAmountCents: 108_000,
      amountCents: 708_000,
    },
  ];

  const openOnly = buildIlAllocationReport({
    invoices,
    customers,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    bookCurrency: 'ILS',
    includeComplete: false,
  });

  assert.equal(openOnly.counts.missingOrInvalid, 2);
  assert.equal(openOnly.counts.unknownOrReview, 1);
  assert.equal(openOnly.counts.complete, 1);
  assert.equal(openOnly.rows.length, 3);
  assert.equal(openOnly.rows[0].maskedBuyerVat, '•••9888');
  assert.equal(openOnly.rows[0].thresholdIlsCents, 500_000);

  const withComplete = buildIlAllocationReport({
    invoices,
    customers,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    bookCurrency: 'ILS',
    includeComplete: true,
  });
  assert.equal(withComplete.rows.length, 4);
});

for (const { currency, netMinor, taxMinor, fxToIls, expectedCsvNet } of [
  { currency: 'USD', netMinor: 200_000, taxMinor: 36_000, fxToIls: 3.6, expectedCsvNet: '2000.00' },
  { currency: 'JPY', netMinor: 300_000, taxMinor: 54_000, fxToIls: 0.025, expectedCsvNet: '300000' },
  { currency: 'KWD', netMinor: 600_000, taxMinor: 108_000, fxToIls: 12, expectedCsvNet: '600.000' },
]) {
  test(`C-62: IlAllocationNumbersReportView drills to Sales and preserves ${currency} decimals in CSV`, async () => {
    setComponentWorkspace('accountant');
    markComponentCollectionsLoaded('invoices', 'customers');
    const ws = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({
      isGuest: true,
      workspaces: [{ ...ws, currency: 'ILS' }],
    });
    useLedgerStore.setState({
      customers: [{
        id: 'cust-il',
        name: 'Herzliya Tech Ltd',
        email: 'ap@herzliya.test',
        metadata: { vatNumber: '515222333' },
      }] as unknown as ReturnType<typeof useLedgerStore.getState>['customers'],
      invoices: [{
        id: `inv-alloc-${currency}`,
        invoiceNumber: `INV-AL-${currency}`,
        customerId: 'cust-il',
        customerName: 'Herzliya Tech Ltd',
        status: 'sent',
        date: '2026-08-15',
        dueDate: '2026-09-15',
        currency,
        exchangeRate: fxToIls,
        taxVersion: 2,
        taxAmountCents: taxMinor,
        amountCents: netMinor + taxMinor,
        items: [],
      }] as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
    });

    const blobs: string[] = [];
    mock.method(URL, 'createObjectURL', (blob: Blob) => {
      void blob.text().then(t => blobs.push(t));
      return 'blob:ila';
    });
    mock.method(URL, 'revokeObjectURL', () => {});
    mock.method(HTMLAnchorElement.prototype, 'click', () => {});

    render(<IlAllocationNumbersReportView startDate="2026-08-01" endDate="2026-08-31" />);
    await waitFor(() => assert.ok(screen.getByRole('button', { name: `INV-AL-${currency}` })));

    fireEvent.click(screen.getByRole('button', { name: `INV-AL-${currency}` }));
    assert.deepEqual(useUIStore.getState().focusRecord, { type: 'invoice', id: `inv-alloc-${currency}` });

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => assert.equal(blobs.length, 1));
    assert.match(blobs[0], new RegExp(`"${currency}","${expectedCsvNet.replace('.', '\\.')}"`));
    assert.match(blobs[0], /"5000\.00"/); // 5,000.00 ILS threshold
    assert.match(blobs[0], /"Calculation only"/);
  });
}

test('C-62: skips non-Israeli USD invoices on US books and multi-entity non-IL sellers', () => {
  const usOnly = buildIlAllocationReport({
    startDate: '2026-07-01',
    endDate: '2026-07-31',
    bookCurrency: 'USD',
    profiles: {
      books: {
        name: 'Austin LLC',
        place: { country: 'US', state: 'TX' },
        registrations: [{ kind: 'sales_tax', number: 'TX-1', place: { country: 'US', state: 'TX' } }],
      },
      labels: {
        'world:il': {
          name: 'Tel Aviv Branch',
          place: { country: 'IL' },
          registrations: [{ kind: 'vat', number: '514000222', place: { country: 'IL' } }],
        },
      },
    },
    dimensionOrder: ['world'],
    customers: [{ id: 'c1', name: 'Buyer', metadata: { vatNumber: '515000111' } }],
    invoices: [
      {
        id: 'inv-us-100',
        number: 'US-100',
        customerId: 'c1',
        status: 'sent',
        date: '2026-07-10',
        currency: 'USD',
        taxVersion: 2,
        taxAmountCents: 825,
        amountCents: 10_825,
      },
      {
        id: 'inv-il-usd-no-fx',
        number: 'IL-USD-1',
        customerId: 'c1',
        status: 'sent',
        date: '2026-07-11',
        currency: 'USD',
        dimensions: { world: 'il' },
        taxVersion: 2,
        taxAmountCents: 36_000,
        amountCents: 236_000,
      },
    ],
  });

  assert.equal(usOnly.rows.length, 1);
  assert.equal(usOnly.rows[0].invoiceNumber, 'IL-USD-1');
  assert.equal(usOnly.rows[0].rowState, 'unknown');

  // Israeli seller on USD books: USD invoice with exchangeRate=1 (USD->USD, not USD->ILS) stays unknown
  // rather than silently disappearing as below-threshold, while an ILS invoice on USD books uses native agorot.
  const nonIlsBooks = buildIlAllocationReport({
    startDate: '2026-07-01',
    endDate: '2026-07-31',
    bookCurrency: 'USD',
    profiles: {
      books: {
        name: 'Tel Aviv Tech (USD Books)',
        place: { country: 'IL' },
        registrations: [{ kind: 'vat', number: '514000999', place: { country: 'IL' } }],
      },
    },
    customers: [{ id: 'c1', name: 'Haifa Corp', vatNumber: '515999888' }],
    invoices: [
      {
        id: 'inv-usd-rate1',
        number: 'IL-USD-RATE1',
        customerId: 'c1',
        status: 'sent',
        date: '2026-07-12',
        currency: 'USD',
        exchangeRate: 1,
        taxVersion: 2,
        taxAmountCents: 36_000,
        amountCents: 236_000,
      },
      {
        id: 'inv-ils-on-usd',
        number: 'IL-ILS-NATIVE',
        customerId: 'c1',
        status: 'sent',
        date: '2026-07-13',
        currency: 'ILS',
        exchangeRate: 0.28,
        taxVersion: 2,
        taxAmountCents: 108_000,
        amountCents: 708_000,
      },
    ],
  });
  assert.equal(nonIlsBooks.rows.length, 2);
  const usdRow = nonIlsBooks.rows.find(r => r.invoiceNumber === 'IL-USD-RATE1')!;
  assert.equal(usdRow.rowState, 'unknown');
  assert.equal(usdRow.reason, 'no-exchange-rate');
  const ilsRow = nonIlsBooks.rows.find(r => r.invoiceNumber === 'IL-ILS-NATIVE')!;
  assert.equal(ilsRow.rowState, 'missing');
  assert.equal(ilsRow.assessmentStatus, 'required');
});
