/**
 * C-57: Rule outcome viewer — applied, displaced, blocked (missing verified facts),
 * undecided (conflicting dimension facts), and official authority sources per entry.
 */
import './helpers/dom';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RuleOutcomeViewerReportView from '../components/reporting/RuleOutcomeViewerReportView';
import { evaluateWorkspaceRuleOutcomes } from '../lib/rules/outcomeViewer';
import type { TaxEffect } from '../lib/rules/packs';
import type { Rule } from '../lib/rules/rules';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

afterEach(() => {
  cleanup();
  mock.restoreAll();
});

const TEST_RULES: Array<Rule<TaxEffect>> = [
  {
    id: 'us-ny-standard',
    name: 'New York state sales tax',
    scope: 'line',
    when: [
      { attribute: 'country', op: 'in', values: ['US'] },
      { attribute: 'state', op: 'in', values: ['NY'] },
    ],
    combine: 'accumulate',
    effect: { kind: 'rate', level: 'state', name: 'NY State', rate: 0.04 },
    validFrom: '2020-01-01',
    source: { authority: 'NY Dept of Taxation', url: 'https://www.tax.ny.gov/' },
    status: 'calculation',
  },
  {
    id: 'us-ny-clothing-exempt',
    name: 'New York clothing exemption under $110',
    scope: 'line',
    when: [
      { attribute: 'country', op: 'in', values: ['US'] },
      { attribute: 'state', op: 'in', values: ['NY'] },
      { attribute: 'productCategory', op: 'in', values: ['clothing'] },
    ],
    combine: 'override',
    targets: ['us-ny-standard'],
    effect: { kind: 'rate', level: 'state', name: 'NY Clothing Exempt', rate: 0 },
    validFrom: '2020-01-01',
    source: { authority: 'NY Dept of Taxation Pub 718-C', url: 'https://www.tax.ny.gov/pubs_and_bulls/' },
    status: 'calculation',
  },
  {
    id: 'eu-reverse-charge-check',
    name: 'EU cross-border reverse charge (requires verified VAT)',
    scope: 'document',
    when: [{ attribute: 'buyerVatStatus', op: 'in', values: ['valid'] }],
    requiresVerified: ['buyerVatStatus'],
    combine: 'accumulate',
    effect: { kind: 'reverse-charge', mechanism: 'eu-intra-community-b2b', note: 'Reverse charge' } as unknown as TaxEffect,
    validFrom: '2020-01-01',
    source: { authority: 'European Commission VAT', url: 'https://taxation-customs.ec.europa.eu/' },
    status: 'calculation',
  },
  {
    id: 'conflict-sensitive-rule',
    name: 'Accounting basis rule',
    scope: 'line',
    when: [{ attribute: 'accountingMethod', op: 'in', values: ['accrual', 'cash'] }],
    combine: 'accumulate',
    effect: { kind: 'rate', level: 'country', name: 'Basis Check', rate: 0 },
    validFrom: '2020-01-01',
    source: { authority: 'IRS Pub 538', url: 'https://www.irs.gov/publications/p538' },
    status: 'calculation',
  },
];

test('C-57: evaluateWorkspaceRuleOutcomes surfaces applied, displaced, blocked, and undecided rules with official sources', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01',
    endDate: '2026-05-31',
    dimensionOrder: ['world', 'branch'],
    profiles: {
      books: { name: 'Books', place: { country: 'US', state: 'NY' } },
      labels: {
        'world:hq': { name: 'HQ', basis: 'accrual' },
        'branch:east': { name: 'East', basis: 'cash' },
      },
    },
    customers: [{ id: 'c-eu', taxId: 'DE123456789', country: 'DE' }],
    items: [{ id: 'item-shirt', taxCategory: 'clothing' }],
    invoices: [
      {
        id: 'inv-57',
        invoiceNumber: 'INV-57',
        customerName: 'Berlin Apparel',
        customerId: 'c-eu',
        status: 'sent',
        date: '2026-05-10',
        dimensions: { world: 'hq', branch: 'east' },
        metadata: { taxPlace: { country: 'US', state: 'NY' } },
        items: [{ itemId: 'item-shirt' }],
      },
    ],
    rules: TEST_RULES,
  });

  const invEntry = entries.find(e => e.id === 'invoice:inv-57')!;
  assert.ok(invEntry);
  assert.equal(invEntry.appliedCount, 1);
  assert.equal(invEntry.displacedCount, 1);
  assert.equal(invEntry.blockedCount, 1);
  assert.equal(invEntry.undecidedCount, 1);

  assert.equal(invEntry.items.find(i => i.bucket === 'applied')?.rule.id, 'us-ny-clothing-exempt');
  assert.equal(invEntry.items.find(i => i.bucket === 'displaced')?.rule.id, 'us-ny-standard');
  assert.equal(invEntry.items.find(i => i.bucket === 'blocked')?.rule.id, 'eu-reverse-charge-check');
  assert.equal(invEntry.items.find(i => i.bucket === 'undecided')?.rule.id, 'conflict-sensitive-rule');
});

test('C-57: RuleOutcomeViewerReportView renders real rule pack outcomes, drills to source invoice, and exports CSV', async () => {
  setComponentWorkspace('accountant');
  markComponentCollectionsLoaded('invoices', 'bills', 'customers', 'vendors', 'inventory');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({
    isGuest: true,
    workspaces: [{
      ...ws,
      currency: 'ILS',
      taxProfiles: {
        books: {
          name: 'Tel Aviv Studio',
          place: { country: 'IL', city: 'Tel Aviv' },
          registrations: [{ kind: 'vat', number: '514888777', place: { country: 'IL' }, filing: 'monthly' }],
        },
      },
    }],
  });
  useLedgerStore.setState({
    invoices: [{
      id: 'inv-il-57',
      invoiceNumber: 'INV-IL-57',
      customerId: 'c1',
      customerName: 'Haifa Client',
      status: 'sent',
      date: '2026-05-15',
      dueDate: '2026-06-15',
      currency: 'ILS',
      taxVersion: 2,
      taxAmountCents: 1_800,
      amountCents: 11_800,
      taxTreatment: 'standard',
      metadata: { taxPlace: { country: 'IL', city: 'Haifa' } },
      items: [],
    }] as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
    bills: [],
    customers: [],
    vendors: [],
    inventory: [],
  });

  const blobs: string[] = [];
  mock.method(URL, 'createObjectURL', (blob: Blob) => {
    void blob.text().then(t => blobs.push(t));
    return 'blob:rov';
  });
  mock.method(URL, 'revokeObjectURL', () => {});
  mock.method(HTMLAnchorElement.prototype, 'click', () => {});

  render(<RuleOutcomeViewerReportView startDate="2026-05-01" endDate="2026-05-31" />);
  await waitFor(() => assert.ok(screen.getByText(/INV-IL-57 · Haifa Client/)));

  fireEvent.click(screen.getByRole('button', { name: 'INV-IL-57 · Haifa Client' }));
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Open source document' })));

  // Verify external source links carry rel="noopener noreferrer"
  const links = document.querySelectorAll('a[target="_blank"]');
  assert.ok(links.length >= 1);
  for (const link of links) {
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
    assert.match(link.getAttribute('href') || '', /^https:\/\//);
  }

  fireEvent.click(screen.getByRole('button', { name: 'Open source document' }));
  assert.deepEqual(useUIStore.getState().focusRecord, { type: 'invoice', id: 'inv-il-57' });

  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  await waitFor(() => assert.equal(blobs.length, 1));
  assert.match(blobs[0], /"INV-IL-57 · Haifa Client"/);
  assert.match(blobs[0], /"https:\/\//);
  assert.match(blobs[0], /"Calculation only"/);
});

test('C-57: cross-border EU reverse charge, Eilat special area, metadata.vatNumber, persisted doc.number, and per-line evaluation', () => {
  // 1. Cross-border DE supplier -> FR buyer with metadata.vatNumber (verified)
  const euEntries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01',
    endDate: '2026-05-31',
    profiles: {
      books: { name: 'Berlin GmbH', place: { country: 'DE' } },
    },
    customers: [{
      id: 'c-fr',
      country: 'FR',
      metadata: {
        vatNumber: 'FR987654321',
        vatVerifiedBy: 'VIES',
        vatVerifiedAt: '2026-05-01',
      },
    }],
    invoices: [{
      id: 'inv-eu-1',
      number: 'DE-2026-01',
      customerName: 'Paris SAS',
      customerId: 'c-fr',
      status: 'sent',
      date: '2026-05-12',
      metadata: { taxPlace: { country: 'FR' }, supplyKind: 'services' },
      items: [],
    }],
  });
  const euInv = euEntries.find(e => e.id === 'invoice:inv-eu-1')!;
  assert.equal(euInv.label, 'DE-2026-01 · Paris SAS');
  assert.deepEqual(euInv.composed.facts.country?.values, ['DE']);
  assert.deepEqual(euInv.composed.facts.buyerCountry?.values, ['FR']);
  assert.ok(euInv.items.some(i => i.bucket === 'applied' && i.rule.id === 'eu-rc-services-de'));

  // 2. Israeli Eilat sale emits district: 'eilat' and applies Eilat 0% rule
  const eilatEntries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01',
    endDate: '2026-05-31',
    profiles: {
      books: { name: 'Eilat Shop', place: { country: 'IL' } },
    },
    invoices: [{
      id: 'inv-eilat',
      number: 'IL-EILAT-1',
      status: 'sent',
      date: '2026-05-12',
      metadata: { taxPlace: { country: 'IL', city: 'Eilat' } },
      items: [],
    }],
  });
  const eilatInv = eilatEntries.find(e => e.id === 'invoice:inv-eilat')!;
  assert.deepEqual(eilatInv.composed.facts.district?.values, ['eilat']);
  assert.ok(eilatInv.items.some(i => i.bucket === 'applied' && i.rule.id.includes('eilat')));

  // 3. Mixed-line NY invoice evaluates line rules per line using persisted productTaxCategory
  const mixedEntries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01',
    endDate: '2026-05-31',
    profiles: {
      books: { name: 'NYC Store', place: { country: 'US', state: 'NY' } },
    },
    items: [
      { id: 'it-shirt', name: 'Shirt', productTaxCategory: 'clothing' },
      { id: 'it-laptop', name: 'Laptop', productTaxCategory: 'general' },
    ],
    invoices: [{
      id: 'inv-mixed',
      number: 'NY-MIX-1',
      status: 'sent',
      date: '2026-05-12',
      metadata: { taxPlace: { country: 'US', state: 'NY' } },
      items: [{ itemId: 'it-shirt' }, { itemId: 'it-laptop' }],
    }],
    rules: TEST_RULES,
  });
  const mixedInv = mixedEntries.find(e => e.id === 'invoice:inv-mixed')!;
  // Line 1 applies clothing exempt & displaces standard; Line 2 applies standard!
  assert.ok(mixedInv.items.some(i => i.bucket === 'applied' && i.rule.id === 'us-ny-clothing-exempt'));
  assert.ok(mixedInv.items.some(i => i.bucket === 'displaced' && i.rule.id === 'us-ny-standard'));
  assert.ok(mixedInv.items.some(i => i.bucket === 'applied' && i.rule.id === 'us-ny-standard'));
});

test('C-57: destination replacement clears inherited Eilat special area, and untaxed US bills emit taxCollectedBySeller=no', () => {
  // 1. Seller in Eilat billing Tel Aviv clears inherited district: 'eilat' so standard IL VAT applies
  const ilEntries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01',
    endDate: '2026-05-31',
    profiles: {
      books: { name: 'Eilat Dealer', place: { country: 'IL', city: 'Eilat', district: 'eilat' } },
    },
    invoices: [{
      id: 'inv-tlv-from-eilat',
      number: 'IL-TLV-1',
      status: 'sent',
      date: '2026-05-14',
      metadata: { taxPlace: { country: 'IL', city: 'Tel Aviv' } },
      items: [],
    }],
  });
  const tlvInv = ilEntries.find(e => e.id === 'invoice:inv-tlv-from-eilat')!;
  assert.equal(tlvInv.composed.facts.district, undefined);
  assert.deepEqual(tlvInv.composed.facts.city?.values, ['Tel Aviv']);
  assert.equal(tlvInv.items.some(i => i.bucket === 'applied' && i.rule.id === 'il-vat-area-eilat'), false);
  assert.ok(tlvInv.items.some(i => i.bucket === 'applied' && i.rule.id === 'il-vat-2025-01-01'));

  // 2. US Texas bill with explicit taxAmountCents: 0 and a taxable item emits taxCollectedBySeller='no' and applies TX use tax,
  // an uncategorized zero-tax bill blocks use tax awaiting productCategory, and a stub bill leaves taxCollectedBySeller absent.
  const txEntries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01',
    endDate: '2026-05-31',
    profiles: {
      books: { name: 'Austin Studio', place: { country: 'US', state: 'TX' } },
    },
    items: [{ id: 'it-desk', name: 'Office Desk', productTaxCategory: 'general' }],
    bills: [
      {
        id: 'bill-tx-zero',
        number: 'B-TX-0',
        status: 'approved',
        date: '2026-05-15',
        amountCents: 50_000,
        taxAmountCents: 0,
        splits: [{ itemId: 'it-desk' }],
      },
      {
        id: 'bill-tx-uncat',
        number: 'B-TX-UNCAT',
        status: 'approved',
        date: '2026-05-15',
        amountCents: 50_000,
        taxAmountCents: 0,
      },
      {
        id: 'bill-tx-unknown',
        number: 'B-TX-UNK',
        status: 'approved',
        date: '2026-05-16',
        amountCents: 50_000,
      },
    ],
  });
  const zeroBill = txEntries.find(e => e.id === 'bill:bill-tx-zero')!;
  assert.deepEqual(zeroBill.composed.facts.taxCollectedBySeller?.values, ['no']);
  assert.ok(zeroBill.items.some(i => i.bucket === 'applied' && i.rule.id.startsWith('us-use-tax-tx')));

  const uncatBill = txEntries.find(e => e.id === 'bill:bill-tx-uncat')!;
  assert.equal(uncatBill.items.some(i => i.bucket === 'applied' && i.rule.id.startsWith('us-use-tax-tx')), false);
  assert.ok(uncatBill.items.some(i => i.bucket === 'blocked' && i.rule.id.startsWith('us-use-tax-tx')));

  const unknownBill = txEntries.find(e => e.id === 'bill:bill-tx-unknown')!;
  assert.equal(unknownBill.composed.facts.taxCollectedBySeller, undefined);
  assert.equal(unknownBill.items.some(i => i.bucket === 'applied' && i.rule.id.startsWith('us-use-tax-tx')), false);
});

test('C-57: multi-line invoices and bills compose profile facts per line dimension independently of line order', () => {
  const profiles = {
    books: { name: 'US Group', place: { country: 'US' } },
    labels: {
      'world:ny': { name: 'NY Store', place: { country: 'US', state: 'NY' } },
      'world:nj': { name: 'NJ Store', place: { country: 'US', state: 'NJ' } },
      'world:tx': { name: 'TX Office', place: { country: 'US', state: 'TX' } },
      'world:wa': { name: 'WA Office', place: { country: 'US', state: 'WA' } },
    },
  };
  const items = [{ id: 'it-shirt', name: 'Shirt', productTaxCategory: 'clothing' }];

  const runOrder = (invWorlds: string[], billWorlds: string[]) => evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01',
    endDate: '2026-05-31',
    profiles,
    items,
    invoices: [{
      id: 'inv-ny-nj',
      number: 'INV-MULTI',
      status: 'sent',
      date: '2026-05-20',
      items: invWorlds.map(w => ({ itemId: 'it-shirt', dimensions: { world: w } })),
    }],
    bills: [{
      id: 'bill-tx-wa',
      number: 'BILL-MULTI',
      status: 'approved',
      date: '2026-05-20',
      amountCents: 20_000,
      taxAmountCents: 0,
      splits: billWorlds.map(w => ({ itemId: 'it-shirt', dimensions: { world: w } })),
    }],
  });

  const forward = runOrder(['ny', 'nj'], ['tx', 'wa']);
  const reversed = runOrder(['nj', 'ny'], ['wa', 'tx']);

  const invFwd = forward.find(e => e.id === 'invoice:inv-ny-nj')!;
  const invRev = reversed.find(e => e.id === 'invoice:inv-ny-nj')!;
  // Both NY and NJ rules appear regardless of which line came first
  assert.ok(invFwd.items.some(i => i.rule.id.includes('ny')));
  assert.ok(invFwd.items.some(i => i.rule.id.includes('nj')));
  assert.deepEqual(
    invFwd.items.map(i => `${i.bucket}:${i.rule.id}`),
    invRev.items.map(i => `${i.bucket}:${i.rule.id}`),
  );
  assert.deepEqual(invFwd.composed.facts.state?.values, ['NJ', 'NY']);
  assert.deepEqual(invRev.composed.facts.state?.values, ['NJ', 'NY']);

  const billFwd = forward.find(e => e.id === 'bill:bill-tx-wa')!;
  const billRev = reversed.find(e => e.id === 'bill:bill-tx-wa')!;
  assert.ok(billFwd.items.some(i => i.bucket === 'applied' && i.rule.id.startsWith('us-use-tax-tx')));
  assert.ok(billFwd.items.some(i => i.bucket === 'applied' && i.rule.id.startsWith('us-use-tax-wa')));
  assert.deepEqual(
    billFwd.items.map(i => `${i.bucket}:${i.rule.id}`),
    billRev.items.map(i => `${i.bucket}:${i.rule.id}`),
  );

  // Sales tax holiday cap check: TX Back-to-School 2026 (2026-08-07..09, clothing < $100)
  // $500 clothing line is over the cap -> standard TX sales tax stays applied, holiday does NOT apply;
  // $60 clothing line is within the cap -> holiday applies and displaces standard TX sales tax.
  const holidayEntries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-08-01',
    endDate: '2026-08-31',
    bookCurrency: 'USD',
    profiles: {
      books: { name: 'Austin Store', place: { country: 'US', state: 'TX' } },
    },
    items,
    invoices: [
      {
        id: 'inv-tx-over-cap',
        number: 'TX-OVER-500',
        status: 'sent',
        date: '2026-08-07',
        currency: 'USD',
        items: [{ itemId: 'it-shirt', rateCents: 50_000, quantity: 1, amountCents: 50_000 }],
      },
      {
        id: 'inv-tx-under-cap',
        number: 'TX-UNDER-60',
        status: 'sent',
        date: '2026-08-07',
        currency: 'USD',
        items: [{ itemId: 'it-shirt', rateCents: 6_000, quantity: 1, amountCents: 6_000 }],
      },
    ],
  });

  const overCap = holidayEntries.find(e => e.id === 'invoice:inv-tx-over-cap')!;
  assert.equal(overCap.items.some(i => i.bucket === 'applied' && i.rule.id === 'us-holiday-tx-back-to-school-2026'), false);
  assert.ok(overCap.items.some(i => i.bucket === 'applied' && i.rule.id.startsWith('us-sales-tx')));

  const underCap = holidayEntries.find(e => e.id === 'invoice:inv-tx-under-cap')!;
  assert.ok(underCap.items.some(i => i.bucket === 'applied' && i.rule.id === 'us-holiday-tx-back-to-school-2026'));
  assert.ok(underCap.items.some(i => i.bucket === 'displaced' && i.rule.id.startsWith('us-sales-tx')));
});

test('C-57: excludes domestic US sales-tax rules when a US seller ships to a foreign destination', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-08-01',
    endDate: '2026-08-31',
    bookCurrency: 'USD',
    profiles: {
      books: { name: 'Austin Exporter', place: { country: 'US', state: 'TX' } },
    },
    customers: [{ id: 'c-paris', country: 'FR' }],
    invoices: [
      {
        id: 'inv-tx-export-ship',
        number: 'TX-EXP-FR',
        status: 'sent',
        date: '2026-08-15',
        currency: 'USD',
        shippingAddress: { country: 'FR' },
        metadata: { channel: 'marketplace' },
        items: [{ description: 'Exported hardware', rateCents: 10_000, quantity: 1, amountCents: 10_000 }],
      },
      {
        id: 'inv-tx-export-cust',
        number: 'TX-EXP-CUST',
        status: 'sent',
        date: '2026-08-16',
        currency: 'USD',
        customerId: 'c-paris',
        items: [],
      },
    ],
  });

  const exportShip = entries.find(e => e.id === 'invoice:inv-tx-export-ship')!;
  assert.equal(exportShip.items.some(i => i.rule.id.startsWith('us-sales-tx')), false);
  assert.equal(exportShip.items.some(i => i.rule.id.startsWith('us-marketplace-tx')), false);

  const exportCust = entries.find(e => e.id === 'invoice:inv-tx-export-cust')!;
  assert.equal(exportCust.items.some(i => i.rule.id.startsWith('us-sales-tx')), false);
});

test('C-57: gates US purchase-bill use-tax rules by dated item taxability (exempt, reduced, unknown)', () => {
  const entries = evaluateWorkspaceRuleOutcomes({
    startDate: '2026-06-01',
    endDate: '2026-06-30',
    profiles: {
      books: { name: 'US Group', place: { country: 'US' } },
      labels: {
        'world:nj': { name: 'NJ Office', place: { country: 'US', state: 'NJ' } },
        'world:ut': { name: 'UT Office', place: { country: 'US', state: 'UT' } },
      },
    },
    items: [
      { id: 'it-shirt', name: 'Shirt', productTaxCategory: 'clothing' },
      { id: 'it-bread', name: 'Groceries', productTaxCategory: 'groceries' },
    ],
    bills: [
      {
        id: 'bill-nj-shirt',
        number: 'B-NJ-SHIRT',
        status: 'approved',
        date: '2026-06-01',
        amountCents: 10_000,
        taxAmountCents: 0,
        splits: [{ itemId: 'it-shirt', dimensions: { world: 'nj' } }],
      },
      {
        id: 'bill-ut-food',
        number: 'B-UT-FOOD',
        status: 'approved',
        date: '2026-06-02',
        amountCents: 10_000,
        taxAmountCents: 0,
        splits: [{ itemId: 'it-bread', dimensions: { world: 'ut' } }],
      },
    ],
  });

  const njShirt = entries.find(e => e.id === 'bill:bill-nj-shirt')!;
  assert.equal(njShirt.items.some(i => i.bucket === 'applied' && i.rule.id.startsWith('us-use-tax-nj')), false);

  const utFood = entries.find(e => e.id === 'bill:bill-ut-food')!;
  const utUseTax = utFood.items.find(i => i.bucket === 'applied' && i.rule.id.startsWith('us-use-tax-ut'));
  assert.ok(utUseTax);
  assert.ok(utUseTax.effectSummary.includes('1.75%'));
});




// R-5: a year has thousands of entries; the table draws 200 at a time (the counts and the CSV keep every one).
test('C-57: a long period draws the first 200 entries, the rest on request; the CSV has every entry', async () => {
  setComponentWorkspace('accountant');
  markComponentCollectionsLoaded('invoices', 'bills', 'customers', 'vendors', 'inventory');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({ isGuest: true, workspaces: [{ ...ws, currency: 'ILS', taxProfiles: { books: {
    name: 'Tel Aviv Studio', place: { country: 'IL', city: 'Tel Aviv' },
    registrations: [{ kind: 'vat', number: '514888777', place: { country: 'IL' }, filing: 'monthly' }],
  } } }] });
  useLedgerStore.setState({
    invoices: Array.from({ length: 250 }, (_, i) => ({
      id: `inv-${i}`, invoiceNumber: `INV-${String(i).padStart(3, '0')}`, customerId: 'c1', customerName: 'Haifa Client', status: 'sent',
      date: '2026-05-15', dueDate: '2026-06-15', currency: 'ILS', taxVersion: 2, taxAmountCents: 1_800, amountCents: 11_800,
      taxTreatment: 'standard', metadata: { taxPlace: { country: 'IL', city: 'Haifa' } }, items: [],
    })) as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
    bills: [], customers: [], vendors: [], inventory: [],
  });
  const blobs: string[] = [];
  mock.method(URL, 'createObjectURL', (blob: Blob) => { void blob.text().then(t => blobs.push(t)); return 'blob:rov'; });
  mock.method(URL, 'revokeObjectURL', () => {});
  mock.method(HTMLAnchorElement.prototype, 'click', () => {});

  render(<RuleOutcomeViewerReportView startDate="2026-05-01" endDate="2026-05-31" />);
  const drawn = () => screen.queryAllByRole('button', { name: /^INV-\d{3} · Haifa Client$/ }).length;
  await waitFor(() => assert.ok(drawn() > 0));
  const total = 251; // the books' own profile entry and the 250 invoices
  assert.ok(drawn() < 250, `a first page, not every invoice (drew ${drawn()})`);
  assert.ok(screen.getByRole('button', { name: `Show all ${total} entries` }));
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  await waitFor(() => assert.equal(blobs.length, 1));
  assert.equal((blobs[0].match(/"INV-\d{3} · Haifa Client"/g) || []).length >= 250, true, 'the CSV has every invoice');
  fireEvent.click(screen.getByRole('button', { name: `Show all ${total} entries` }));
  await waitFor(() => assert.equal(drawn(), 250));
});
