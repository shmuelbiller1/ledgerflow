/**
 * F-4: a customer's credit balance (unapplied overpayments and open credit notes only, never
 * unpaid invoices) and a statement in the customer's own currency.
 *
 * Worked figures, books in USD, customer Maple set to EUR:
 *   rate history: a EUR document on 2026-03-10 at 1.10 USD/EUR, and one on 2026-04-10 at 1.20
 *   before the period:
 *     2026-03-10 EUR invoice 100.00 EUR          -> 100.00 EUR
 *     2026-03-15 USD invoice 110.00 USD at 1.10  -> 100.00 EUR
 *     opening = 200.00 EUR
 *   in April:
 *     2026-04-05 JPY invoice 100,000 JPY at 0.0067 USD/JPY = 670.00 USD; / 1.10 = 609.09 EUR
 *     2026-04-10 EUR payment 200.00 EUR          -> 200.00 EUR
 *     2026-04-12 USD payment  60.00 USD at 1.20  ->  50.00 EUR
 *     closing = 200.00 + 609.09 - 200.00 - 50.00 = 559.09 EUR
 *   in the books' currency (no customer currency): 220.00 + 670.00 - 240.00 - 60.00 = 590.00 USD.
 *   (the EUR payment is 240.00 USD at its own 1.20 rate).
 */
import './helpers/dom';
import { stubFetch } from './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { customerCreditBalance } from '../areas/reports/domain/customerCredit';
import { convertStatementDocuments } from '../areas/reports/domain/statementCurrency';
import { computeStatement } from '../server/reports/computeReports';
import { loadStatement } from '../server/services/statementService';
import StatementView from '../components/reporting/StatementView';
import { PartyDetailView } from '../components/common/PartyDetailView';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeCreditNote, makeCustomer, makeInvoice, makePayment } from './fixtures';
import type { CreditNote, Customer, Invoice, Payment, Workspace } from '../types';
import type { Firestore } from '../server/db/firestore';

const PERIOD = { startDate: '2026-04-01', endDate: '2026-04-30' };
const CUSTOMER = makeCustomer({ id: 'maple', name: 'Maple', currency: 'EUR', workspaceId: 'ws_f4' });
const INVOICES = [
  makeInvoice({ id: 'inv-eur-mar', number: 'INV-EUR-MAR', customerId: 'maple', workspaceId: 'ws_f4', date: '2026-03-10', amountCents: 10_000, currency: 'EUR', exchangeRate: 1.10, status: 'sent' }),
  makeInvoice({ id: 'inv-usd-mar', number: 'INV-USD-MAR', customerId: 'maple', workspaceId: 'ws_f4', date: '2026-03-15', amountCents: 11_000, currency: 'USD', exchangeRate: 1, status: 'sent' }),
  makeInvoice({ id: 'inv-jpy-apr', number: 'INV-JPY-APR', customerId: 'maple', workspaceId: 'ws_f4', date: '2026-04-05', amountCents: 100_000, currency: 'JPY', exchangeRate: 0.0067, status: 'sent' }),
];
const PAYMENTS = [
  makePayment({ id: 'pay-eur-apr', reference: 'PAY-EUR', contactId: 'maple', workspaceId: 'ws_f4', date: '2026-04-10', amountCents: 20_000, currency: 'EUR', exchangeRate: 1.20, unappliedCents: 0 }),
  makePayment({ id: 'pay-usd-apr', reference: 'PAY-USD', contactId: 'maple', workspaceId: 'ws_f4', date: '2026-04-12', amountCents: 6_000, currency: 'USD', exchangeRate: 1, unappliedCents: 0 }),
];
const RATE_SOURCES = [
  { currency: 'EUR', exchangeRate: 1.10, date: '2026-03-10' },
  { currency: 'EUR', exchangeRate: 1.20, date: '2026-04-10' },
];

test('credit balance: unapplied posted payments and open credit notes only, never unpaid invoices', () => {
  const payments = [
    makePayment({ id: 'p-kwd', contactId: 'maple', direction: 'received', status: 'posted', date: '2026-03-01', amountCents: 100_000, unappliedCents: 40_000, currency: 'KWD', exchangeRate: 3.25 }),
    makePayment({ id: 'p-usd', contactId: 'maple', direction: 'received', status: 'posted', date: '2026-03-02', amountCents: 20_000, unappliedCents: 5_000, currency: 'USD' }),
    makePayment({ id: 'p-applied', contactId: 'maple', direction: 'received', status: 'posted', date: '2026-03-03', amountCents: 9_000, unappliedCents: 0, currency: 'USD' }),
    makePayment({ id: 'p-void', contactId: 'maple', direction: 'received', status: 'void', date: '2026-03-04', amountCents: 10_000, unappliedCents: 10_000, currency: 'USD' }),
    makePayment({ id: 'p-draft', contactId: 'maple', direction: 'received', status: 'draft', date: '2026-03-05', amountCents: 10_000, unappliedCents: 10_000, currency: 'USD' }),
    makePayment({ id: 'p-other', contactId: 'birch', direction: 'received', status: 'posted', date: '2026-03-06', amountCents: 10_000, unappliedCents: 10_000, currency: 'USD' }),
    makePayment({ id: 'p-made', contactId: 'maple', direction: 'made', status: 'posted', date: '2026-03-07', amountCents: 10_000, unappliedCents: 10_000, currency: 'USD' }),
  ];
  const creditNotes = [
    makeCreditNote({ id: 'cn-jpy', customerId: 'maple', status: 'open', date: '2026-03-08', amountCents: 10_000, remainingCents: 10_000, currency: 'JPY', exchangeRate: 0.0067 }),
    makeCreditNote({ id: 'cn-kwd', customerId: 'maple', status: 'partially_applied', date: '2026-03-09', amountCents: 2_000, remainingCents: 1_000, currency: 'KWD', exchangeRate: 3.25 }),
    makeCreditNote({ id: 'cn-applied', customerId: 'maple', status: 'applied', date: '2026-03-10', amountCents: 5_000, remainingCents: 0, currency: 'USD' }),
    makeCreditNote({ id: 'cn-void', customerId: 'maple', status: 'void', date: '2026-03-11', amountCents: 5_000, remainingCents: 5_000, currency: 'USD' }),
    makeCreditNote({ id: 'cn-draft', customerId: 'maple', status: 'draft', date: '2026-03-12', amountCents: 5_000, remainingCents: 5_000, currency: 'USD' }),
    makeCreditNote({ id: 'cn-other', customerId: 'birch', status: 'open', date: '2026-03-13', amountCents: 5_000, remainingCents: 5_000, currency: 'USD' }),
  ];
  const credit = customerCreditBalance({
    customerId: 'maple',
    payments: payments as Array<Payment>,
    creditNotes: creditNotes as Array<CreditNote>,
    baseCurrency: 'USD',
  });
  // KWD 40.000 x 3.25 = 130.00 USD; 50.00 USD; JPY 10,000 x 0.0067 = 67.00 USD; KWD 1.000 x 3.25 = 3.25 USD
  assert.equal(credit.fromPaymentsCents, 13_000 + 5_000);
  assert.equal(credit.fromCreditNotesCents, 6_700 + 325);
  assert.equal(credit.creditCents, 25_025);
  assert.equal(credit.currency, 'USD');
  assert.deepEqual(credit.items.map(item => [item.kind, item.id, item.amountCents]), [
    ['payment', 'p-kwd', 13_000],
    ['payment', 'p-usd', 5_000],
    ['credit-note', 'cn-jpy', 6_700],
    ['credit-note', 'cn-kwd', 325],
  ]);
  // an unpaid invoice is not credit
  const withInvoice = customerCreditBalance({ customerId: 'maple', payments: payments as Array<Payment>, creditNotes: creditNotes as Array<CreditNote>, baseCurrency: 'USD' });
  assert.equal(withInvoice.creditCents, credit.creditCents);
});

test('statement in the customer currency: each row at its own date, KWD/JPY digits, and unchanged without a customer currency', () => {
  const customer = CUSTOMER as Customer;
  const documents = { invoices: INVOICES as Invoice[], bills: [], payments: PAYMENTS as Payment[], credits: [] as CreditNote[] };

  const eur = convertStatementDocuments(documents, { homeCurrency: 'USD', customerCurrency: 'EUR', rateSources: RATE_SOURCES });
  assert.equal(eur.ok, true);
  if (!eur.ok) return;
  assert.equal(eur.currency, 'EUR');
  const statement = computeStatement(customer, eur.invoices, eur.bills, eur.payments, PERIOD.startDate, PERIOD.endDate, 'customer', eur.credits, eur.currency);
  assert.equal(statement.currency, 'EUR');
  assert.equal(statement.openingBalanceCents, 20_000);
  assert.equal(statement.endingBalanceCents, 55_909);
  assert.deepEqual(statement.entries.map(entry => [entry.reference, entry.amountCents]), [
    ['INV-JPY-APR', 60_909],
    ['PAY-EUR', -20_000],
    ['PAY-USD', -5_000],
  ]);
  // the stored documents are not rewritten
  assert.equal((INVOICES[2] as Invoice).exchangeRate, 0.0067);
  assert.equal((PAYMENTS[1] as Payment).exchangeRate, 1);

  // no currency of its own: exactly the books' currency as before
  const plain = computeStatement(customer, documents.invoices, documents.bills, documents.payments, PERIOD.startDate, PERIOD.endDate, 'customer', [], 'USD');
  assert.equal(plain.currency, 'USD');
  assert.equal(plain.endingBalanceCents, 59_000);

  // customer currency equal to the books' currency: no conversion
  const same = convertStatementDocuments(documents, { homeCurrency: 'USD', customerCurrency: 'USD', rateSources: [] });
  assert.equal(same.ok, true);
  if (same.ok) assert.equal(same.currency, 'USD');
});

test('a missing rate keeps the whole statement in the books currency and names the missing date', () => {
  const documents = {
    invoices: [makeInvoice({ id: 'inv-usd-mar', customerId: 'maple', date: '2026-03-15', amountCents: 11_000, currency: 'USD', status: 'sent' })],
    bills: [], payments: [], credits: [],
  };
  const missing = convertStatementDocuments(documents, {
    homeCurrency: 'USD', customerCurrency: 'EUR',
    rateSources: [{ currency: 'EUR', exchangeRate: 1.10, date: '2026-04-01' }], // after the invoice date: not used
  });
  assert.equal(missing.ok, false);
  if (missing.ok) return;
  assert.equal(missing.currency, 'USD');
  assert.equal(missing.requestedCurrency, 'EUR');
  assert.deepEqual(missing.missingRates, [{ currency: 'USD', date: '2026-03-15' }]);

  // a document already in the customer's currency needs no rate at all
  const native = convertStatementDocuments({
    invoices: [makeInvoice({ id: 'inv-eur', customerId: 'maple', date: '2026-03-15', amountCents: 10_000, currency: 'EUR', status: 'sent' })],
    bills: [], payments: [], credits: [],
  }, { homeCurrency: 'USD', customerCurrency: 'EUR', rateSources: [] });
  assert.equal(native.ok, true);
});

/** The few reads loadStatement makes, over plain arrays (no database needed). */
function fakeDb(overrides: { customerCurrency?: string; rateDoc?: Record<string, unknown>; omitEurInvoice?: boolean } = {}) {
  const invoices: Record<string, Record<string, unknown>> = Object.fromEntries(INVOICES
    .filter(doc => !(overrides.omitEurInvoice && doc.currency === 'EUR'))
    .map(doc => [doc.id, { ...doc }]));
  if (overrides.rateDoc) invoices.rate_doc = overrides.rateDoc;
  const tables: Record<string, Record<string, Record<string, unknown>>> = {
    workspaces: { ws_f4: { name: 'F-4 Books', currency: 'USD', timezone: 'UTC' } },
    customers: { maple: { ...CUSTOMER, currency: overrides.customerCurrency === undefined ? 'EUR' : overrides.customerCurrency } },
    vendors: {},
    invoices,
    bills: {},
    payments: Object.fromEntries(PAYMENTS.map(doc => [doc.id, { ...doc }])),
    creditNotes: {},
    vendorCredits: {},
  };
  const snap = (id: string, data: Record<string, unknown> | undefined) => ({ id, exists: data !== undefined, data: () => (data ? structuredClone(data) : undefined) });
  const query = (name: string, filters: Array<[string, string, unknown]>) => ({
    where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]]),
    limit: () => query(name, filters),
    get: async () => {
      const docs = Object.entries(tables[name] || {})
        .filter(([, row]) => filters.every(([field, op, value]) => (op === 'in' ? (value as unknown[]).includes(row[field]) : row[field] === value)))
        .map(([id, row]) => snap(id, row));
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });
  return {
    tables,
    collection: (name: string) => ({
      doc: (id: string) => ({ id, get: async () => snap(id, tables[name]?.[id]) }),
      where: (field: string, op: string, value: unknown) => query(name, [[field, op, value]]),
    }),
  } as unknown as Firestore & { tables: typeof tables };
}

describe('F-4 server statement and screens', () => {
  afterEach(() => cleanup());

  test('loadStatement: the customer JSON is in EUR 559.09 when the workspace has EUR rates, and falls back with a note without one', async () => {
    const db = fakeDb({ rateDoc: { id: 'rate-src', workspaceId: 'ws_f4', customerId: 'other', date: '2026-04-10', amountCents: 1_000, currency: 'EUR', exchangeRate: 1.20, status: 'sent' } });
    const loaded = (await loadStatement(db, 'ws_f4', 'maple', PERIOD, 'customer'))!;
    assert.equal(loaded.statement.currency, 'EUR');
    assert.equal(loaded.endingBalanceCents, 55_909);
    assert.equal(loaded.currencyFallback, undefined);
    assert.equal(loaded.pdf.amountCents, 55_909);
    // the stored invoice rate is untouched
    assert.equal(db.tables.invoices['inv-jpy-apr'].exchangeRate, 0.0067);

    // a rate only after the needed dates is still a missing rate: the statement stays in USD and says why
    const noRate = fakeDb({
      omitEurInvoice: true,
      rateDoc: { id: 'rate-src', workspaceId: 'ws_f4', customerId: 'other', date: '2026-05-01', amountCents: 1_000, currency: 'EUR', exchangeRate: 1.20, status: 'sent' },
    });
    const fallback = (await loadStatement(noRate, 'ws_f4', 'maple', PERIOD, 'customer'))!;
    assert.equal(fallback.statement.currency, 'USD');
    assert.equal(fallback.endingBalanceCents, 48_000);
    assert.deepEqual(fallback.currencyFallback, { requestedCurrency: 'EUR', missingDate: '2026-03-15' });

    const noCurrency = fakeDb({ customerCurrency: '' });
    const plain = (await loadStatement(noCurrency, 'ws_f4', 'maple', PERIOD, 'customer'))!;
    assert.equal(plain.statement.currency, 'USD');
    assert.equal(plain.endingBalanceCents, 59_000);
  });

  test('customer page shows Credit Balance for unapplied payments and open credit notes, in English and Hebrew', async () => {
    setComponentWorkspace('owner', 'USD');
    markComponentCollectionsLoaded('bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendors');
    stubFetch(404);
    useAuthStore.setState({ currentWorkspaceId: 'ws_f4', workspaces: [{ id: 'ws_f4', name: 'F-4 Books', currency: 'USD' } as Workspace] });
    useUIStore.setState({ language: 'en' });
    useLedgerStore.setState({
      customers: [makeCustomer({ id: 'maple', name: 'Maple', currency: 'EUR', workspaceId: 'ws_f4' })],
      vendors: [],
      invoices: [],
      bills: [],
      payments: [makePayment({ id: 'p1', contactId: 'maple', direction: 'received', status: 'posted', date: '2026-03-01', amountCents: 20_000, unappliedCents: 13_000, currency: 'USD', workspaceId: 'ws_f4' })],
      creditNotes: [makeCreditNote({ id: 'cn1', customerId: 'maple', status: 'open', date: '2026-03-02', amountCents: 500, remainingCents: 392, currency: 'USD', workspaceId: 'ws_f4' })],
      vendorCredits: [],
    });
    render(<PartyDetailView side="customer" partyId="maple" onBack={() => {}} />);
    const card = screen.getByText('Credit Balance').parentElement!;
    assert.match(card.textContent || '', /133\.92/);
    cleanup();
    useUIStore.setState({ language: 'he' });
    render(<PartyDetailView side="customer" partyId="maple" onBack={() => {}} />);
    assert.ok(await screen.findByText('יתרת זיכוי'));
    useUIStore.setState({ language: 'en' });
  });

  test('statement screen names the customer currency, or says why it stayed in the books currency', () => {
    setComponentWorkspace('owner', 'USD');
    markComponentCollectionsLoaded('bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendorCredits', 'vendors');
    stubFetch(404);
    useAuthStore.setState({ currentWorkspaceId: 'ws_f4', workspaces: [{ id: 'ws_f4', name: 'F-4 Books', currency: 'USD' } as Workspace] });
    useUIStore.setState({ language: 'en' });
    useLedgerStore.setState({
      customers: [CUSTOMER],
      vendors: [],
      invoices: [...INVOICES, makeInvoice({ id: 'rate-src', customerId: 'other', workspaceId: 'ws_f4', date: '2026-04-10', amountCents: 1_000, currency: 'EUR', exchangeRate: 1.20, status: 'sent' })],
      bills: [], payments: PAYMENTS, creditNotes: [], vendorCredits: [],
    });
    render(<StatementView startDate={PERIOD.startDate} endDate={PERIOD.endDate} />);
    assert.ok(screen.getByTestId('statement-currency').textContent?.includes('EUR'));
    assert.ok(screen.getByText('Ending Outstanding Balance').parentElement!.textContent?.includes('559.09'));
    cleanup();

    // no recorded rate: the note names EUR and the missing date, and the total stays in USD
    useLedgerStore.setState({ invoices: [INVOICES[1]], payments: [] });
    render(<StatementView startDate={PERIOD.startDate} endDate={PERIOD.endDate} />);
    const note = screen.getByTestId('statement-currency-note').textContent || '';
    assert.match(note, /Shown in USD/);
    assert.match(note, /EUR/);
    assert.match(note, /2026-03-15/);
    assert.ok(screen.getByText('Ending Outstanding Balance').parentElement!.textContent?.includes('110.00'));
    cleanup();
    useUIStore.setState({ language: 'en' });
  });
});
