/**
 * C-55, C-60, C-44 & C-59:
 * - C-55: honest capability table (`calculation` today across tax screens and CSV exports).
 * - C-60: declared-vs-verified fact summary on tax-profile facts.
 * - C-44 & C-59: TaxReturnsByRegistrationView — open, ready, and filed status per registration,
 *   computed boxes for Israeli VAT and US state sales tax, post-filing diffs, and USD/JPY/KWD CSV export.
 */
import './helpers/dom';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import TaxReturnsByRegistrationView from '../components/reporting/TaxReturnsByRegistrationView';
import {
  TAX_CAPABILITY_TABLE,
  summarizeProfileFacts,
  taxCapabilityCsvValue,
  taxCapabilityFor,
} from '../lib/tax/capability';
import { buildReturnsByRegistration } from '../lib/tax/returnsByRegistration';
import type { TaxProfiles } from '../lib/tax/profile';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { unnamedInteractives, assertKeyboardReachable, assertTablesNamed, assertNoSeriousAxeViolations } from './helpers/accessibility';

afterEach(() => {
  cleanup();
  mock.restoreAll();
});

function seedViewWorkspace(opts: {
  currency: string;
  taxProfiles: TaxProfiles;
  invoices?: Array<Record<string, unknown>>;
  isGuest?: boolean;
  withWorldDimension?: boolean;
}): string {
  setComponentWorkspace('accountant');
  markComponentCollectionsLoaded('invoices', 'bills', 'creditNotes', 'vendorCredits', 'customers', 'accounts');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({
    isGuest: opts.isGuest ?? true,
    workspaces: [{
      ...ws,
      currency: opts.currency,
      ...(opts.withWorldDimension ? { dimensions: [{ id: 'world', name: 'World' }] as unknown as NonNullable<typeof ws.dimensions> } : {}),
      taxProfiles: opts.taxProfiles,
    }],
  });
  useLedgerStore.setState({
    invoices: (opts.invoices ?? []).map(inv => ({ workspaceId: ws.id, ...inv })) as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
    bills: [],
    creditNotes: [],
    vendorCredits: [],
    customers: [],
    accounts: [],
  });
  return ws.id;
}

function captureCsvBlobs(): string[] {
  const blobs: string[] = [];
  mock.method(URL, 'createObjectURL', (blob: Blob) => {
    void blob.text().then(t => blobs.push(t));
    return 'blob:trr';
  });
  mock.method(URL, 'revokeObjectURL', () => {});
  mock.method(HTMLAnchorElement.prototype, 'click', () => {});
  return blobs;
}

const SAMPLE_PROFILES: TaxProfiles = {
  books: {
    name: 'Acme IL Ltd',
    place: { country: 'IL', city: 'Tel Aviv' },
    basis: 'accrual',
    registrations: [
      { kind: 'vat', number: '514000111', place: { country: 'IL' }, filing: 'monthly' },
      { kind: 'employer', number: '900111222', place: { country: 'IL' }, filing: 'monthly' },
    ],
  },
  labels: {
    'world:us-tx': {
      name: 'Acme Texas LLC',
      place: { country: 'US', state: 'TX', city: 'Austin' },
      registrations: [
        { kind: 'sales_tax', number: '32009998887', place: { country: 'US', state: 'TX' }, filing: 'quarterly' },
      ],
    },
  },
};

test('C-55 & C-60: capability table reports calculation status and summarizes declared profile facts', () => {
  for (const screenId of Object.keys(TAX_CAPABILITY_TABLE)) {
    assert.equal(taxCapabilityFor(screenId), 'calculation');
  }
  assert.equal(taxCapabilityCsvValue('tax-returns-by-registration', 'en'), 'Calculation only');
  assert.equal(taxCapabilityCsvValue('tax-returns-by-registration', 'he'), 'חישוב בלבד');

  const summary = summarizeProfileFacts(SAMPLE_PROFILES);
  assert.equal(summary.hasUnverified, true);
  assert.equal(summary.verifiedCount, 0);
  assert.ok(summary.declaredCount >= 5);
});

test('C-44 & C-59: buildReturnsByRegistration computes ready, open, and filed rows across IL VAT and US sales tax', () => {
  const rows = buildReturnsByRegistration({
    profiles: SAMPLE_PROFILES,
    order: ['world'],
    startDate: '2026-01-01',
    endDate: '2026-01-31',
    baseCurrency: 'ILS',
    invoices: [
      {
        id: 'inv-il-1',
        status: 'sent',
        date: '2026-01-10',
        currency: 'ILS',
        taxVersion: 2,
        taxAmountCents: 18_000,
        amountCents: 118_000,
      },
    ],
    creditNotes: [],
    bills: [
      {
        id: 'bill-il-1',
        status: 'open',
        date: '2026-01-12',
        currency: 'ILS',
        taxVersion: 2,
        taxAmountCents: 3_600,
        amountCents: 23_600,
        fixedAsset: true,
      },
    ],
    vendorCredits: [],
    usInvoices: [
      {
        id: 'inv-tx-1',
        status: 'paid',
        date: '2026-01-15',
        currency: 'USD',
        taxVersion: 2,
        taxAmountCents: 4_125,
        amountCents: 54_125,
        dimensions: { world: 'us-tx' },
        shippingAddress: { country: 'US', state: 'TX' },
        taxBreakdown: [
          { name: 'Texas state', rate: 0.0625, taxCents: 3_125 },
          { name: 'Austin city', rate: 0.02, taxCents: 1_000 },
        ],
      },
    ],
    usCreditNotes: [],
    customers: [],
    filedReturns: [
      {
        id: 'f-1',
        registration: 'sales_tax:US-TX:32009998887',
        startDate: '2026-01-01',
        endDate: '2026-01-31',
        boxes: [{ key: '1', label: 'Sales tax collected', cents: 4_000 }],
      },
    ],
  });

  assert.equal(rows.length, 3);
  const ilRow = rows.find(r => r.key === 'vat:IL:514000111')!;
  const empRow = rows.find(r => r.key === 'employer:IL:900111222')!;
  const txRow = rows.find(r => r.key === 'sales_tax:US-TX:32009998887')!;

  assert.equal(ilRow.status, 'ready');
  assert.equal(ilRow.netPayableCents, 14_400);
  assert.equal(ilRow.ilVat?.fixedAssetInputVatCents, 3_600);

  assert.equal(empRow.status, 'open');
  assert.equal(empRow.netPayableCents, null);

  assert.equal(txRow.status, 'filed');
  assert.equal(txRow.netPayableCents, 4_125);
  assert.ok(txRow.changesSinceFiling && txRow.changesSinceFiling.length >= 1);
});

for (const { currency, subtotal, tax, expectedCsvNet } of [
  { currency: 'USD', subtotal: 10_000, tax: 1_800, expectedCsvNet: '18.00' },
  { currency: 'JPY', subtotal: 10_000, tax: 1_800, expectedCsvNet: '1800' },
  { currency: 'KWD', subtotal: 10_000, tax: 1_800, expectedCsvNet: '1.800' },
]) {
  test(`C-44 & C-59: TaxReturnsByRegistrationView renders and exports CSV in ${currency}`, async () => {
    seedViewWorkspace({
      currency,
      taxProfiles: {
        books: {
          name: 'Books Entity',
          place: { country: 'IL' },
          registrations: [{ kind: 'vat', number: '515000999', place: { country: 'IL' }, filing: 'monthly' }],
        },
      },
      invoices: [{
        id: `inv-${currency}`,
        invoiceNumber: 'INV-1',
        customerId: 'c1',
        customerName: 'Buyer',
        status: 'sent',
        date: '2026-02-10',
        dueDate: '2026-03-10',
        currency,
        subtotalCents: subtotal,
        taxCents: tax,
        amountCents: subtotal + tax,
        taxTreatment: 'standard',
        items: [],
      }],
    });
    const blobs = captureCsvBlobs();

    render(<TaxReturnsByRegistrationView startDate="2026-02-01" endDate="2026-02-28" />);
    await waitFor(() => assert.ok(screen.getByText(/Calculation only/)));
    assert.ok(screen.getByText(/Books Entity · 515000999/));
    assert.ok(screen.getByText(/declared tax-profile fact/));

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => assert.equal(blobs.length, 1));
    assert.match(blobs[0], new RegExp(`"${expectedCsvNet.replace('.', '\\.')}"`));
    assert.match(blobs[0], /"Calculation only"/);
  });
}

test('C-44 & C-59: US sales-tax permit on JPY books formats USD output as USD and flags unconverted JPY docs', async () => {
  seedViewWorkspace({
    currency: 'JPY',
    taxProfiles: {
      books: {
        name: 'Tokyo US Seller',
        place: { country: 'US', state: 'TX' },
        registrations: [{ kind: 'sales_tax', number: 'TX-888', place: { country: 'US', state: 'TX' }, filing: 'quarterly' }],
      },
    },
    invoices: [{
      id: 'inv-usd-on-jpy',
      number: 'INV-US-1',
      customerId: 'c1',
      customerName: 'Dallas Buyer',
      status: 'sent',
      date: '2026-02-10',
      dueDate: '2026-03-10',
      currency: 'USD',
      taxVersion: 2,
      taxAmountCents: 4_125,
      amountCents: 54_125,
      taxTreatment: 'standard',
      metadata: { taxPlace: { country: 'US', state: 'TX' } },
      items: [],
    }],
  });
  const blobs = captureCsvBlobs();

  render(<TaxReturnsByRegistrationView startDate="2026-02-01" endDate="2026-02-28" />);
  await waitFor(() => assert.ok(screen.getAllByText('$41.25').length >= 1));

  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  await waitFor(() => assert.equal(blobs.length, 1));
  assert.match(blobs[0], /"USD","41\.25"/);

  // Unconverted JPY invoice without exchangeRate marks unconvertedCount > 0 and keeps status open
  const unconverted = buildReturnsByRegistration({
    profiles: {
      books: {
        name: 'Tokyo US Seller',
        place: { country: 'US', state: 'TX' },
        registrations: [{ kind: 'sales_tax', number: 'TX-888', place: { country: 'US', state: 'TX' } }],
      },
    },
    order: ['world'],
    startDate: '2026-02-01',
    endDate: '2026-02-28',
    baseCurrency: 'JPY',
    invoices: [],
    creditNotes: [],
    bills: [],
    vendorCredits: [],
    usInvoices: [{
      id: 'inv-jpy-no-fx',
      status: 'sent',
      date: '2026-02-10',
      currency: 'JPY',
      taxVersion: 2,
      taxAmountCents: 1_000,
      amountCents: 11_000,
      metadata: { taxPlace: { country: 'US', state: 'TX' } },
    }],
    usCreditNotes: [],
    customers: [],
  });
  assert.equal(unconverted[0].unconvertedCount, 1);
  assert.equal(unconverted[0].status, 'open');
  assert.equal(unconverted[0].netPayableCents, 0);
});

test('C-44 & C-59: failed filed-history disables CSV, offers retry, and succeeds on retry', async () => {
  seedViewWorkspace({
    isGuest: false,
    currency: 'ILS',
    taxProfiles: {
      books: {
        name: 'Tel Aviv Co',
        place: { country: 'IL' },
        registrations: [{ kind: 'vat', number: '516000111', place: { country: 'IL' }, filing: 'monthly' }],
      },
    },
  });

  let attempts = 0;
  mock.method(globalThis, 'fetch', async () => {
    attempts++;
    if (attempts === 1) {
      return new Response(JSON.stringify({ error: 'Offline' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ returns: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  render(<TaxReturnsByRegistrationView startDate="2026-02-01" endDate="2026-02-28" />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Try again' })));
  assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);

  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, false));
});

test('C-44 & C-59: USD invoice on JPY books keeps exact USD cents (ignores USD->JPY rate) and multi-registration summary CSV gates on all rows', async () => {
  // 1. USD invoice with USD->JPY rate 150 stays 800 USD cents; EUR->JPY rate 162 on JPY books is treated as unconverted
  const rows = buildReturnsByRegistration({
    profiles: {
      books: {
        name: 'Tokyo Group',
        place: { country: 'IL' },
        registrations: [{ kind: 'vat', number: '519000222', place: { country: 'IL' }, filing: 'monthly' }],
      },
      labels: {
        'world:us': {
          name: 'US Branch',
          place: { country: 'US', state: 'TX' },
          registrations: [{ kind: 'sales_tax', number: 'TX-999', place: { country: 'US', state: 'TX' }, filing: 'quarterly' }],
        },
      },
    },
    order: ['world'],
    startDate: '2026-02-01',
    endDate: '2026-02-28',
    baseCurrency: 'JPY',
    invoices: [],
    creditNotes: [],
    bills: [],
    vendorCredits: [],
    usInvoices: [
      {
        id: 'inv-usd-on-jpy',
        status: 'sent',
        date: '2026-02-10',
        currency: 'USD',
        exchangeRate: 150,
        dimensions: { world: 'us' },
        taxVersion: 2,
        taxAmountCents: 800,
        amountCents: 10_800,
        metadata: { taxPlace: { country: 'US', state: 'TX' } },
      },
      {
        id: 'inv-eur-on-jpy',
        status: 'sent',
        date: '2026-02-12',
        currency: 'EUR',
        exchangeRate: 162,
        dimensions: { world: 'us' },
        taxVersion: 2,
        taxAmountCents: 500,
        amountCents: 5_500,
        metadata: { taxPlace: { country: 'US', state: 'TX' } },
      },
    ],
    usCreditNotes: [],
    customers: [],
  });

  const usRow = rows.find(r => r.engine === 'us_sales_tax')!;
  assert.equal(usRow.outputCurrency, 'USD');
  assert.equal(usRow.netPayableCents, 800);
  assert.equal(usRow.unconvertedCount, 1);
  assert.equal(usRow.status, 'open');

  // 2. Selecting the complete IL registration still keeps the summary Export CSV disabled when the US registration has unconverted docs
  seedViewWorkspace({
    currency: 'JPY',
    withWorldDimension: true,
    taxProfiles: {
      books: {
        name: 'Tokyo Group',
        place: { country: 'IL' },
        registrations: [{ kind: 'vat', number: '519000222', place: { country: 'IL' }, filing: 'monthly' }],
      },
      labels: {
        'world:us': {
          name: 'US Branch',
          place: { country: 'US', state: 'TX' },
          registrations: [{ kind: 'sales_tax', number: 'TX-999', place: { country: 'US', state: 'TX' }, filing: 'quarterly' }],
        },
      },
    },
    invoices: [{
      id: 'inv-eur-on-jpy',
      invoiceNumber: 'US-EUR-1',
      customerId: 'c1',
      customerName: 'Austin Buyer',
      status: 'sent',
      date: '2026-02-12',
      dueDate: '2026-03-12',
      currency: 'EUR',
      exchangeRate: 162,
      dimensions: { world: 'us' },
      taxVersion: 2,
      taxAmountCents: 500,
      amountCents: 5_500,
      metadata: { taxPlace: { country: 'US', state: 'TX' } },
      items: [],
    }],
  });

  render(<TaxReturnsByRegistrationView startDate="2026-02-01" endDate="2026-02-28" />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Tokyo Group · 519000222' })));
  // First row (Tokyo Group IL VAT) is selected and complete, so its individual boxes CSV is enabled,
  // while the multi-registration summary Export CSV remains disabled due to US Branch's excluded EUR doc.
  assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
  assert.equal((screen.getByRole('button', { name: 'Export return boxes CSV' }) as HTMLButtonElement).disabled, false);

  // 3. IL VAT registration with a foreign USD invoice lacking an exchange rate stays incomplete (open),
  // excludes the unconverted invoice rather than assuming rate=1, and reports unconvertedCount = 1.
  const ilUnconverted = buildReturnsByRegistration({
    profiles: {
      books: {
        name: 'Tel Aviv Studio',
        place: { country: 'IL' },
        registrations: [{ kind: 'vat', number: '514777333', place: { country: 'IL' }, filing: 'monthly' }],
      },
    },
    order: ['world'],
    startDate: '2026-02-01',
    endDate: '2026-02-28',
    baseCurrency: 'ILS',
    invoices: [{
      id: 'inv-il-usd-no-fx',
      status: 'sent',
      date: '2026-02-15',
      currency: 'USD',
      taxVersion: 2,
      taxAmountCents: 1_800,
      amountCents: 11_800,
    }],
    creditNotes: [],
    bills: [],
    vendorCredits: [],
    usInvoices: [],
    usCreditNotes: [],
    customers: [],
  });
  assert.equal(ilUnconverted[0].engine, 'il_vat');
  assert.equal(ilUnconverted[0].unconvertedCount, 1);
  assert.equal(ilUnconverted[0].status, 'open');
  assert.equal(ilUnconverted[0].netPayableCents, 0);

  // 4. Multi-state US seller (NY + TX permits): unconverted EUR sale delivered to TX flags ONLY TX,
  // leaving NY Ready, and an unconverted EUR export abroad (DE) flags neither permit.
  const multiState = buildReturnsByRegistration({
    profiles: {
      books: {
        name: 'US Multi-State Seller',
        place: { country: 'US', state: 'NY' },
        registrations: [
          { kind: 'sales_tax', number: 'NY-100', place: { country: 'US', state: 'NY' }, filing: 'quarterly' },
          { kind: 'sales_tax', number: 'TX-200', place: { country: 'US', state: 'TX' }, filing: 'quarterly' },
        ],
      },
    },
    order: ['world'],
    startDate: '2026-02-01',
    endDate: '2026-02-28',
    baseCurrency: 'USD',
    invoices: [],
    creditNotes: [],
    bills: [],
    vendorCredits: [],
    usInvoices: [
      {
        id: 'inv-eur-tx',
        status: 'sent',
        date: '2026-02-10',
        currency: 'EUR',
        taxVersion: 2,
        taxAmountCents: 825,
        amountCents: 10_825,
        metadata: { taxPlace: { country: 'US', state: 'TX' } },
      },
      {
        id: 'inv-eur-de',
        status: 'sent',
        date: '2026-02-11',
        currency: 'EUR',
        taxVersion: 2,
        taxAmountCents: 0,
        amountCents: 10_000,
        metadata: { taxPlace: { country: 'DE' } },
      },
    ],
    usCreditNotes: [],
    customers: [],
  });
  const nyPermit = multiState.find(r => r.number === 'NY-100')!;
  const txPermit = multiState.find(r => r.number === 'TX-200')!;
  assert.equal(nyPermit.unconvertedCount, 0);
  assert.equal(nyPermit.status, 'ready');
  assert.equal(txPermit.unconvertedCount, 1);
  assert.equal(txPermit.status, 'open');
});

test('C-44 & C-59: preserves parent invoice line-level seller labels on converted credit notes and recognizes sole-registration whole-workspace filings', () => {
  // 1. February EUR credit (rate 1.1) against an excluded January EUR invoice carrying seller labels on items[0].dimensions
  const creditRows = buildReturnsByRegistration({
    profiles: {
      books: {
        name: 'NY Books',
        place: { country: 'US', state: 'NY' },
        registrations: [{ kind: 'sales_tax', number: 'NY-100', place: { country: 'US', state: 'NY' }, filing: 'quarterly' }],
      },
      labels: {
        'world:tx': {
          name: 'TX Entity',
          place: { country: 'US', state: 'TX' },
          registrations: [{ kind: 'sales_tax', number: 'TX-200', place: { country: 'US', state: 'TX' }, filing: 'quarterly' }],
        },
      },
    },
    order: ['world'],
    startDate: '2026-02-01',
    endDate: '2026-02-28',
    baseCurrency: 'USD',
    invoices: [],
    creditNotes: [],
    bills: [],
    vendorCredits: [],
    usInvoices: [{
      id: 'inv-jan-eur-no-fx',
      status: 'sent',
      date: '2026-01-15',
      currency: 'EUR',
      taxVersion: 2,
      taxAmountCents: 80,
      amountCents: 1_080,
      metadata: { taxPlace: { country: 'US', state: 'TX' } },
      items: [{ description: 'Widget', amountCents: 1_000, dimensions: { world: 'tx' } }],
    }],
    usCreditNotes: [{
      id: 'cn-feb-eur-fx',
      invoiceId: 'inv-jan-eur-no-fx',
      status: 'issued',
      date: '2026-02-10',
      currency: 'EUR',
      exchangeRate: 1.1,
      taxVersion: 2,
      taxAmountCents: 80,
      amountCents: 1_080,
    }],
    customers: [],
  });
  const txRow = creditRows.find(r => r.number === 'TX-200')!;
  assert.equal(txRow.status, 'ready');
  assert.equal(txRow.netPayableCents, -88);

  // 2. Workspace with a sole IL VAT registration (plus non-return withholding/employer files) recognizes a whole-workspace filing
  const soleVatRows = buildReturnsByRegistration({
    profiles: {
      books: {
        name: 'Tel Aviv Studio',
        place: { country: 'IL' },
        registrations: [
          { kind: 'vat', number: '514001111', place: { country: 'IL' }, filing: 'monthly' },
          { kind: 'employer', number: '900123456', place: { country: 'IL' }, filing: 'monthly' },
        ],
      },
    },
    order: ['world'],
    startDate: '2026-03-01',
    endDate: '2026-03-31',
    baseCurrency: 'ILS',
    invoices: [{
      id: 'inv-il-mar',
      status: 'sent',
      date: '2026-03-12',
      currency: 'ILS',
      taxVersion: 2,
      taxAmountCents: 1_800,
      amountCents: 11_800,
    }],
    creditNotes: [],
    bills: [],
    vendorCredits: [],
    usInvoices: [],
    usCreditNotes: [],
    customers: [],
    filedReturns: [{
      id: 'tr-whole-mar',
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      filedAt: '2026-04-10T10:00:00Z',
      reference: 'SHAAM-WHOLE-1',
      boxes: [{ key: '5', label: 'Net tax payable', cents: 9_999 }],
    }],
  });
  const ilVatRow = soleVatRows.find(r => r.number === '514001111')!;
  assert.equal(ilVatRow.status, 'filed');
  assert.equal(ilVatRow.filedCopy?.reference, 'SHAAM-WHOLE-1');
  // Aggregate whole-workspace boxes are kept separate from per-registration diffing
  assert.equal(ilVatRow.changesSinceFiling, null);
});

test('C-44 & C-59: disables return-box and summary CSV exports when a US sale has no destination state recorded', async () => {
  seedViewWorkspace({
    currency: 'USD',
    taxProfiles: {
      books: {
        name: 'US Seller',
        place: { country: 'US', state: 'TX' },
        registrations: [{ kind: 'sales_tax', number: 'TX-555', place: { country: 'US', state: 'TX' }, filing: 'quarterly' }],
      },
    },
    invoices: [{
      id: 'inv-us-unplaced',
      invoiceNumber: 'US-UNPLACED-1',
      customerId: 'c1',
      customerName: 'Mystery US Buyer',
      status: 'sent',
      date: '2026-02-10',
      dueDate: '2026-03-10',
      currency: 'USD',
      taxVersion: 2,
      taxAmountCents: 800,
      amountCents: 10_800,
      metadata: { taxPlace: { country: 'US' } },
      items: [],
    }],
  });

  render(<TaxReturnsByRegistrationView startDate="2026-02-01" endDate="2026-02-28" />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'US Seller · TX-555' })));
  assert.equal((screen.getByRole('button', { name: 'Export CSV' }) as HTMLButtonElement).disabled, true);
  assert.equal((screen.getByRole('button', { name: 'Export return boxes CSV' }) as HTMLButtonElement).disabled, true);
});




test('C-52: the tax returns screen passes the C-3/C-4 checks — named controls, keyboard reach, captioned tables, axe', async () => {
  seedViewWorkspace({
    currency: 'USD',
    taxProfiles: {
      books: {
        name: 'Books Entity',
        place: { country: 'IL' },
        registrations: [{ kind: 'vat', number: '515000999', place: { country: 'IL' }, filing: 'monthly' }],
      },
    },
    invoices: [{
      id: 'inv-a11y',
      invoiceNumber: 'INV-1',
      customerId: 'c1',
      customerName: 'Buyer',
      status: 'sent',
      date: '2026-02-10',
      dueDate: '2026-03-10',
      currency: 'USD',
      subtotalCents: 1000,
      taxCents: 180,
      amountCents: 1180,
      taxTreatment: 'standard',
      items: [],
    }],
  });
  const view = render(<TaxReturnsByRegistrationView startDate="2026-02-01" endDate="2026-02-28" />);
  await waitFor(() => assert.ok(screen.getByText(/Books Entity · 515000999/)));
  // C-3: every control carries an accessible name; the registration drill and the exports are buttons.
  assert.deepEqual(unnamedInteractives(view.container), []);
  assert.ok(screen.getByRole('button', { name: 'Books Entity · 515000999' }), 'the drill names its registration');
  // C-4: every enabled control takes keyboard focus (native Tab/Enter/Space behaviour).
  assertKeyboardReachable(view.container);
  // Screen reader: tables are announced by their caption, not as bare "table".
  assertTablesNamed(view.container);
  await assertNoSeriousAxeViolations(view.container, 'tax returns by registration');
});
