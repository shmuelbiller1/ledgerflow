/**
 * ANY-7 (#1319): nobody has to pick a currency each time. A new document starts in the first default that is set —
 * the customer or vendor, a label value on the lines, the person, the company — and that default can be changed on
 * the form where it is used. Typed amounts, a chosen currency and saved documents are never changed by a default.
 */
import './helpers/dom';
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeCustomer, makeInvoice, makeVendor } from './fixtures';
import { labelCurrency, startingCurrency } from '../lib/currencyDefaults';
import { applyLayout, resetLayout, snapshotLayout } from '../lib/layoutPreferences';
import { savePersonalCurrency } from '../lib/personalCurrency';
import { dimensionNodeInput } from '../server/commands/dimensions';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import InvoiceModal from '../components/sales/InvoiceModal';
import BillModal from '../components/purchases/BillModal';
import JournalEntryModal from '../components/ledger/JournalEntryModal';
import PersonalCurrencyPanel from '../components/platform/settings/PersonalCurrencyPanel';
import { LabelCurrencySelect } from '../components/platform/settings/LabelTreeControls';
import ReceivePaymentModal from '../components/sales/ReceivePaymentModal';
import { minorUnitRate } from '../lib/currencyMinorUnits';
import type { DimensionNode } from '../types';

const WS = 'component-workspace', UID = 'test-user';
const nodes: DimensionNode[] = [
  { id: 'E1', dimensionId: 'entity', description: 'North Company', defaultCurrency: 'EUR' },
  { id: 'E2', dimensionId: 'entity', description: 'North Branch', parentId: 'E1' },
  { id: 'E3', dimensionId: 'entity', description: 'South Company', defaultCurrency: 'GBP' },
  { id: 'E4', dimensionId: 'entity', description: 'Plain' },
];
const accounts = [makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' }), makeChartAccount({ id: 'exp', name: 'Supplies', type: 'expense' })];
const customers = [makeCustomer({ id: 'c-cad', name: 'Maple', currency: 'CAD' }), makeCustomer({ id: 'c-none', name: 'Plain Buyer' })];
const vendors = [makeVendor({ id: 'v-cad', name: 'Maple Supply', currency: 'CAD' }), makeVendor({ id: 'v-none', name: 'Plain Supply' })];
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
const currencyOf = (id: string) => (document.getElementById(id) as HTMLSelectElement).value;
let calls: ReturnType<typeof stubFetchWithBodies>;

beforeEach(() => {
  localStorage.clear();
  calls = stubFetchWithBodies(200, {});
  const ws = setComponentWorkspace('owner', 'USD');
  ws.dimensions = [{ id: 'entity', name: 'Company' }];
  useAuthStore.setState({ workspaces: [ws] });
  markComponentCollectionsLoaded('inventory', 'invoices', 'bills', 'accounts', 'taxRates', 'transactions');
  useLedgerStore.setState({ accounts, inventory: [], bills: [], invoices: [], transactions: [], taxRates: [], dimensionNodes: structuredClone(nodes) });
});
afterEach(() => { cleanup(); localStorage.clear(); });

const invoice = (props: Partial<React.ComponentProps<typeof InvoiceModal>> = {}) =>
  render(<InvoiceModal isOpen onClose={() => {}} onSave={() => {}} customers={customers} accounts={accounts} {...props} />);

test('the first default set wins: contact, label, person, company', () => {
  const lines = [{ dimensions: { entity: 'E1' } }];
  const base = { nodes, home: 'USD', personal: 'JPY' };
  assert.deepEqual(startingCurrency({ ...base, lines, party: { name: 'Maple', currency: 'cad' } }), { currency: 'CAD', from: 'party', name: 'Maple' });
  assert.equal(startingCurrency({ ...base, lines, party: { name: 'Plain Buyer' } }).from, 'label');
  assert.deepEqual(startingCurrency({ ...base, lines: [{}] }), { currency: 'JPY', from: 'person' });
  assert.deepEqual(startingCurrency({ ...base, personal: 'dollars', lines: [{}] }), { currency: 'USD', from: 'company' }, 'an unreadable default is no default');
});

test('a value follows the one above it; two labels that disagree leave the choice to the next default', () => {
  assert.deepEqual(labelCurrency(nodes[1], nodes), { currency: 'EUR', node: nodes[0] });
  assert.equal(labelCurrency(nodes[3], nodes), null);
  const loop: DimensionNode[] = [{ id: 'A', dimensionId: 'd', description: 'A', parentId: 'B' }, { id: 'B', dimensionId: 'd', description: 'B', parentId: 'A' }];
  assert.equal(labelCurrency(loop[0], loop), null, 'a loop ends');
  const lines = [{ dimensions: { entity: 'E1' } }, { dimensions: { entity: 'E3' } }];
  assert.deepEqual(startingCurrency({ lines, nodes, home: 'USD' }), { currency: 'USD', from: 'company' });
});

test('an invoice says nothing about defaults in the company currency, and follows the customer', () => {
  invoice();
  assert.equal(currencyOf('inv-currency'), 'USD');
  assert.equal(screen.queryByText(/default/i, { selector: 'button' }), null);
  change('Customer', 'Maple');
  assert.equal(currencyOf('inv-currency'), 'CAD');
  assert.ok(screen.getByText('Default for Maple'));
  change('Customer', 'Plain Buyer');
  assert.equal(currencyOf('inv-currency'), 'USD', 'the last customer\'s currency does not stay');
});

test('a label with a default sets the currency of an empty invoice, but never one with an amount or a chosen currency', () => {
  invoice();
  fireEvent.click(screen.getByRole('button', { name: /Labels for line 1/ }));
  change('Company for line 1', 'E2');
  assert.equal(currencyOf('inv-currency'), 'EUR');
  assert.ok(screen.getByText('Default for North Company'));
  change('Company for line 1', '');
  assert.equal(currencyOf('inv-currency'), 'USD');
  fireEvent.change(document.getElementById('inv-currency')!, { target: { value: 'JPY' } });
  change('Company for line 1', 'E1');
  assert.equal(currencyOf('inv-currency'), 'JPY', 'the person chose it');
  assert.ok(screen.getByText('Usually EUR for North Company'));
  cleanup();

  invoice({ initialInvoice: { items: [{ id: 'l', description: 'Work', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: 'rev' }] } });
  fireEvent.click(screen.getByRole('button', { name: /Labels for line 1/ }));
  change('Company for line 1', 'E1');
  assert.equal(currencyOf('inv-currency'), 'USD', '100.00 already typed keeps its meaning');
});

test('a saved invoice and a currency the caller gave are left alone', () => {
  savePersonalCurrency(UID, WS, 'EUR');
  invoice({ initialInvoice: { id: 'saved', customerId: 'c-none', customerName: 'Plain Buyer' } });
  assert.equal(currencyOf('inv-currency'), 'USD');
  assert.equal(screen.queryByText(/Your default/), null);
  cleanup();
  invoice({ initialInvoice: { currency: 'USD' } });
  assert.equal(currencyOf('inv-currency'), 'USD');
});

test('"Me": the default is set on the form, starts the next document, and is removed where it shows', async () => {
  invoice();
  fireEvent.change(document.getElementById('inv-currency')!, { target: { value: 'GBP' } });
  fireEvent.click(screen.getByRole('button', { name: 'Make GBP the default' }));
  const choices = screen.getByRole('group', { name: 'Start new documents in GBP for' });
  assert.deepEqual([...choices.querySelectorAll('button')].map(b => b.textContent), ['Me', 'Cancel'], 'no contact or label is on the form yet');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Me' })); });
  assert.ok(screen.getByText('Your default'));
  cleanup();

  render(<BillModal isOpen onClose={() => {}} onSave={() => {}} vendors={vendors} accounts={accounts} />);
  assert.equal(currencyOf('bill-currency'), 'GBP');
  change('Vendor', 'v-cad');
  assert.equal(currencyOf('bill-currency'), 'CAD', 'the vendor comes first');
  change('Vendor', 'v-none');
  assert.equal(currencyOf('bill-currency'), 'GBP');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove default' })); });
  assert.equal(currencyOf('bill-currency'), 'USD');
  assert.equal(calls.some(c => c.url.includes('/commands/')), false, 'a personal default is not written to the books');
});

test('the contact and the label can be given the default from the form', async () => {
  invoice();
  change('Customer', 'Plain Buyer');
  fireEvent.click(screen.getByRole('button', { name: /Labels for line 1/ }));
  change('Company for line 1', 'E4');
  fireEvent.change(document.getElementById('inv-currency')!, { target: { value: 'CHF' } });
  fireEvent.click(screen.getByRole('button', { name: 'Make CHF the default' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Plain' })); });
  await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/workspace.dimensionnode'))));
  const sent = calls.find(c => c.url.includes('/commands/workspace.dimensionnode'))!.body as { input: unknown };
  assert.deepEqual(sent.input, { dimensionId: 'entity', nodeId: 'E4', fields: { defaultCurrency: 'CHF' } });
  assert.ok(dimensionNodeInput.safeParse(sent.input).success, 'the server accepts what the form sends');
  await waitFor(() => assert.ok(screen.getByText('Default for Plain')));

  fireEvent.change(document.getElementById('inv-currency')!, { target: { value: 'SEK' } });
  fireEvent.click(screen.getByRole('button', { name: 'Make SEK the default' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Plain Buyer' })); });
  await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/customer.update'))));
  const customer = calls.find(c => c.url.includes('/commands/customer.update'))!.body as { input: { id: string; data: Record<string, unknown> } };
  assert.equal(customer.input.id, 'c-none');
  assert.deepEqual(customer.input.data, { currency: 'SEK' });
});

test('a view-only member can set only their own default', () => {
  const ws = setComponentWorkspace('viewer', 'USD');
  ws.dimensions = [{ id: 'entity', name: 'Company' }];
  useAuthStore.setState({ workspaces: [ws] });
  invoice({ initialInvoice: { customerId: 'c-cad', customerName: 'Maple' } });
  assert.equal(currencyOf('inv-currency'), 'CAD');
  assert.equal(screen.queryByRole('button', { name: 'Remove default' }), null, 'Maple\'s default is not theirs to change');
});

test('a journal entry starts in the default; a copied one and one with amounts do not', () => {
  savePersonalCurrency(UID, WS, 'EUR');
  const props = { isOpen: true, onClose: () => {}, user: useAuthStore.getState().user!, accounts, workspaceId: WS };
  render(<JournalEntryModal {...props} />);
  assert.equal(currencyOf('je-currency'), 'EUR');
  assert.ok(screen.getByText('Your default'));
  cleanup();
  render(<JournalEntryModal {...props} initialEntry={{ lines: [{ accountId: 'exp', accountName: 'Supplies', debit: 500, credit: 0 }, { accountId: 'rev', accountName: 'Sales', debit: 0, credit: 500 }] as never }} />);
  assert.equal(currencyOf('je-currency'), 'USD');
});

test('a document in another currency with no rate is not saved one for one; a draft, and a 1 typed on purpose, are', async () => {
  const saved: Array<Record<string, unknown>> = [];
  const items = [{ id: 'l', description: 'Work', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: 'rev' }];
  invoice({ onSave: value => { saved.push(value as Record<string, unknown>); }, initialInvoice: { customerId: 'c-cad', customerName: 'Maple', currency: 'CAD', items } });
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  await press('Save & Close');
  assert.equal(saved.length, 0);
  assert.equal(document.getElementById('inv-exchange-rate-error')?.textContent, 'No rate was found. Type about how much 1 CAD is in USD; the real rate is set when it is paid.');
  await press('Save Draft');
  assert.equal(saved.length, 1, 'a draft posts nothing yet');
  fireEvent.change(document.getElementById('inv-exchange-rate')!, { target: { value: '0.75' } });
  // another currency is another rate
  fireEvent.change(document.getElementById('inv-currency')!, { target: { value: 'DKK' } });
  assert.equal((document.getElementById('inv-exchange-rate') as HTMLInputElement).value, '', 'no rate is an empty box, not a 1');
  await press('Save & Close');
  assert.equal(saved.length, 1);
  fireEvent.change(document.getElementById('inv-exchange-rate')!, { target: { value: '1' } });
  await press('Save & Close');
  assert.deepEqual([saved.length, saved[1]?.currency, saved[1]?.exchangeRate], [2, 'DKK', 1]);
});

test('Settings: my usual currency, and a label value\'s default', async () => {
  render(<PersonalCurrencyPanel />);
  const mine = screen.getByLabelText('New documents start in') as HTMLSelectElement;
  assert.equal(mine.value, '');
  fireEvent.change(mine, { target: { value: 'EUR' } });
  assert.equal(mine.value, 'EUR');
  cleanup();
  let changed = 0;
  render(<LabelCurrencySelect dimensionId="entity" node={nodes[3]} home="USD" canWrite onChanged={() => { changed++; }} />);
  const label = screen.getByLabelText('Default currency of Plain');
  fireEvent.focus(label);
  await act(async () => { fireEvent.change(label, { target: { value: 'EUR' } }); });
  await waitFor(() => assert.equal(changed, 1));
  assert.equal(useLedgerStore.getState().dimensionNodes.find(n => n.id === 'E4')?.defaultCurrency, 'EUR');
});

test('a label\'s currency is saved one choice at a time', async () => {
  const answers: Array<() => void> = [];
  const real = globalThis.fetch;
  globalThis.fetch = (() => new Promise(done => { answers.push(() => done(Response.json({}))); })) as typeof fetch;
  try {
    render(<LabelCurrencySelect dimensionId="entity" node={nodes[3]} home="USD" canWrite onChanged={() => {}} />);
    const label = screen.getByLabelText('Default currency of Plain') as HTMLSelectElement;
    fireEvent.focus(label);
    await act(async () => { fireEvent.change(label, { target: { value: 'EUR' } }); });
    await waitFor(() => assert.equal(answers.length, 1));
    assert.deepEqual([label.disabled, label.value], [true, 'EUR']);
    await act(async () => { fireEvent.change(label, { target: { value: 'GBP' } }); });
    assert.equal(answers.length, 1, 'the second choice waits for the first');
    await act(async () => { answers[0](); });
    await waitFor(() => assert.equal(label.disabled, false));
  } finally { globalThis.fetch = real; }
});

test('the personal default follows the person to another device, belongs to them alone, and survives a layout reset', () => {
  savePersonalCurrency(UID, WS, 'EUR');
  savePersonalCurrency('someone-else', WS, 'GBP');
  const mine = snapshotLayout(UID)!;
  assert.deepEqual(Object.values(mine), ['EUR']);
  resetLayout(UID);
  assert.deepEqual(snapshotLayout(UID), mine);
  localStorage.clear();
  assert.equal(applyLayout(mine, UID), true);
  invoice();
  assert.equal(currencyOf('inv-currency'), 'EUR');
});

/** The bank's amount as the server books it (paymentService: the payment × the rate, in the books' minor units). */
const bookedBy = (sent: Record<string, unknown>, from: string, to: string) =>
  Math.round(Number(sent.amountCents) * minorUnitRate(Number(sent.paymentExchangeRate), from, to));

for (const [document, home, amountCents, typed, bankCents] of [
  ['EUR', 'USD', 100_000, '1063.27', 106_327],
  ['JPY', 'USD', 1_234_567, '7911.03', 791_103],
  ['KWD', 'JPY', 333_333, '163001', 163_001],
] as const) {
  test(`a ${document} payment in ${home} books is recorded at the amount the bank really received, to the last unit`, async () => {
    const ws = setComponentWorkspace('owner', home);
    useLedgerStore.setState({
      accounts: [makeChartAccount({ id: 'bank', name: 'Checking', type: 'asset', category: 'Cash' })], customers,
      invoices: [makeInvoice({ workspaceId: ws.id, id: 'i1', number: 'INV-1', customerId: 'c-none', status: 'sent', currency: document, exchangeRate: 1.08, amountCents, date: '2026-08-01' })],
    });
    render(<ReceivePaymentModal isOpen onClose={() => {}} defaultContactId="c-none" defaultDocumentId="i1" />);
    const bank = await screen.findByLabelText(`Your bank received (${home})`) as HTMLInputElement;
    assert.ok(screen.getByText('An estimate. Type the real amount from your bank.'));
    fireEvent.change(bank, { target: { value: typed } });
    assert.equal(bank.value, typed);
    assert.ok(screen.getByText('The rate comes from this amount.'));
    await act(async () => { fireEvent.click(screen.getByText('Record & Post Payment')); });
    const sent = calls.find(c => c.url === '/api/v1/payments')!.body as Record<string, unknown>;
    assert.equal(sent.amountCents, amountCents);
    assert.equal(sent.paymentRateSource, 'typed');
    assert.equal(bookedBy(sent, document, home), bankCents);
  });
}
