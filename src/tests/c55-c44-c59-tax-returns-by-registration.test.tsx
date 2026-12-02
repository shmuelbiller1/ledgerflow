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
import { getSupabase } from '../lib/db/client';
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

const auth = getSupabase().auth;
afterEach(async () => {
  cleanup();
  mock.restoreAll();
  getSupabase().realtime.disconnect();
  await auth.dispose();
});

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
        subtotalCents: 100_000,
        taxCents: 18_000,
        amountCents: 118_000,
        taxTreatment: 'standard',
      },
    ],
    creditNotes: [],
    bills: [
      {
        id: 'bill-il-1',
        status: 'open',
        date: '2026-01-12',
        currency: 'ILS',
        subtotalCents: 20_000,
        taxCents: 3_600,
        amountCents: 23_600,
        taxTreatment: 'standard',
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
        subtotalCents: 50_000,
        taxCents: 4_125,
        amountCents: 54_125,
        taxTreatment: 'standard',
        dimensions: { world: 'us-tx' },
        shippingAddress: { country: 'US', state: 'TX' },
        taxBreakdown: [{ name: 'Texas state', taxCents: 3_125 }, { name: 'Austin city', taxCents: 1_000 }],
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
    setComponentWorkspace('accountant');
    markComponentCollectionsLoaded('invoices', 'bills', 'creditNotes', 'vendorCredits', 'customers', 'accounts');
    const ws = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({
      isGuest: true,
      workspaces: [{
        ...ws,
        currency,
        taxProfiles: {
          books: {
            name: 'Books Entity',
            place: { country: 'IL' },
            registrations: [{ kind: 'vat', number: '515000999', place: { country: 'IL' }, filing: 'monthly' }],
          },
        },
      }],
    });
    useLedgerStore.setState({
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
      }] as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
      bills: [],
      creditNotes: [],
      vendorCredits: [],
      customers: [],
      accounts: [],
    });

    const blobs: string[] = [];
    mock.method(URL, 'createObjectURL', (blob: Blob) => {
      void blob.text().then(t => blobs.push(t));
      return 'blob:trr';
    });
    mock.method(URL, 'revokeObjectURL', () => {});
    mock.method(HTMLAnchorElement.prototype, 'click', () => {});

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
