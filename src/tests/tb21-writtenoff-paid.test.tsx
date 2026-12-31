/**
 * TB-21: a written-off amount is not paid. An invoice for 250.00, a payment of 100.00 and a write-off of 150.00
 * shows paid 100.00, written off 150.00 and open 0. The screen data, the command answer and the report figures agree.
 */
import './helpers/dom';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import InvoiceRecordPage from '../components/sales/InvoiceRecordPage';
import { calculateAmountDue, documentPaidCents, documentSettledByRecordsCents, writtenOffFoldedIntoPaid } from '../lib/documentMath';
import { openBaseCents } from '../server/reports/partyReports';
import { computeDocumentBalances } from '../lib/reportGenerators';
import type { Invoice } from '../types';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { moneyMatcher } from './helpers/currencyExpectations';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

/** These fixtures are explicitly USD books, independent of the currency the suite runs under. */
const usdMoney = (minor: number) => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2,
}).format(minor / 100);

describe('TB-21: written-off is not paid', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  const realFetch = globalThis.fetch;

  before(async () => {
    app = await startCompanies('tb21-writtenoff');
    c = await app.company({ name: 'Birch & Co', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    await c.addAccount('5990', 'Bad Debt Expense', 'expense', 'Expense');
  });
  after(async () => {
    globalThis.fetch = realFetch;
    await app?.stop();
  });

  test('250 invoice, 100 payment, 150 write-off: paid 100, written off 150, open 0 on screen, answer and report', async () => {
    const customerId = await c.idOf('customers', 'Acme');
    const invoiceId = await c.invoice('TB21-1', 'Acme', '2026-06-01', '2026-06-30', [['4000', 250_00]]);
    await c.run('payment.receive', {
      customerId, amountCents: 100_00, paymentDate: '2026-06-10', paymentMethod: 'bank_transfer',
      cashAccountId: c.account('1010'),
      allocations: [{ documentId: invoiceId, documentType: 'invoice', amountCents: 100_00 }],
    });
    const answer = await c.run('invoice.writeoff', { invoiceId, date: '2026-06-20', badDebtAccountId: c.account('5990') });
    const invoice = (await c.rows('invoices')).find(row => row.id === invoiceId) as unknown as Invoice;

    // the stored document the screen and reports read keeps paid and written off apart
    assert.equal(invoice.amountPaidCents, 100_00, 'invoice data: paid 100.00');
    assert.equal(invoice.writtenOffCents, 150_00, 'invoice data: written off 150.00');
    assert.equal(calculateAmountDue(invoice), 0, 'invoice data: open 0');

    // the command answer carries the same three figures
    assert.equal(answer.writtenOffCents, 150_00, 'command answer: written off 150.00');
    assert.equal(answer.amountPaidCents, 100_00, 'command answer: paid 100.00');
    assert.equal(answer.openCents, 0, 'command answer: open 0');
    assert.equal(openBaseCents(invoice, 'USD'), 0, 'report open amount is 0');
    assert.deepEqual(computeDocumentBalances([invoice]), { totalAmountCents: 250_00, totalPaidCents: 100_00, totalDueCents: 0 }, 'report paid is 100.00');

    // the invoice record screen shows paid 100.00 and written off 150.00, with 0 still due
    setComponentWorkspace('owner', 'USD');
    useUIStore.setState({ language: 'en', focusRecord: null, activeTab: 'sales' });
    stubFetch(404);
    markComponentCollectionsLoaded('auditLogs', 'customers', 'invoices', 'payments', 'transactions');
    useLedgerStore.setState({
      customers: (await c.rows('customers')) as never,
      payments: [],
      transactions: [],
      invoices: [{ ...invoice, workspaceId: 'component-workspace' }] as never,
    });
    render(
      <InvoiceRecordPage
        invoiceId={invoiceId}
        onBack={() => {}}
        onEdit={() => {}}
        onSendEmail={() => {}}
        onReceivePayment={() => {}}
        onPreviewPdf={() => {}}
        onDownloadPdf={() => {}}
        onVoid={() => {}}
        onOpenCustomer={() => {}}
      />,
    );
    assert.ok(screen.getAllByText(/written off/i).length >= 1, 'the screen has a written-off figure');
    assert.ok(screen.getAllByText(moneyMatcher(usdMoney(100_00))).length >= 1, 'the screen shows paid 100.00');
    assert.ok(screen.getAllByText(moneyMatcher(usdMoney(150_00))).length >= 1, 'the screen shows written off 150.00');
    cleanup();
  });
});

describe('TB-21 write-off storage shapes (no database)', () => {
  // a legacy folded write-off: 10,000 total, an 8,000 payment and a 2,000 write-off stored the old way
  const legacyFolded = { amountCents: 10_000, amountPaidCents: 10_000, settledByRecordsCents: 10_000, writtenOffCents: 2_000 };
  // the same invoice after its payment is voided, normalized at the void boundary (marker set)
  const normalizedAfterVoid = { amountCents: 10_000, amountPaidCents: 0, settledByRecordsCents: 0, writtenOffCents: 2_000, paidExcludesWriteOff: true };

  test('a folded legacy write-off is detected before any mutation and read as written off, not paid', () => {
    assert.equal(writtenOffFoldedIntoPaid(legacyFolded), true);
    assert.equal(documentPaidCents(legacyFolded), 8_000);
    assert.equal(documentSettledByRecordsCents(legacyFolded), 8_000);
    assert.equal(calculateAmountDue(legacyFolded), 0);
  });

  test('after a void normalizes the document, the marker keeps the split: 8,000 due, no fictitious payment', () => {
    assert.equal(writtenOffFoldedIntoPaid(normalizedAfterVoid), false, 'the marker, not the figures, says the counters are split');
    assert.equal(documentPaidCents(normalizedAfterVoid), 0);
    assert.equal(calculateAmountDue(normalizedAfterVoid), 8_000, 'reversing the write-off reopens the full 8,000, not 6,000');
  });

  test('a folded write-off whose payment was voided before the split still reads as folded', () => {
    // the old void lowered paid/settled by the 8,000 payment but left the 2,000 write-off inside both
    const voidedBeforeSplit = { amountCents: 10_000, amountPaidCents: 2_000, settledByRecordsCents: 2_000, writtenOffCents: 2_000 };
    assert.equal(writtenOffFoldedIntoPaid(voidedBeforeSplit), true, 'both counters still contain the written-off part');
    assert.equal(documentPaidCents(voidedBeforeSplit), 0, 'no fictitious payment remains');
    assert.equal(documentSettledByRecordsCents(voidedBeforeSplit), 0);
    assert.equal(calculateAmountDue(voidedBeforeSplit), 8_000, 'the voided payment is due again, the write-off is not paid');
  });

  test('a write-off recorded without paid counters was never folded into them', () => {
    const countersAbsent = { amountCents: 5_000, writtenOffCents: 5_000 };
    assert.equal(writtenOffFoldedIntoPaid(countersAbsent), false);
    assert.equal(documentPaidCents(countersAbsent), 0);
    assert.equal(calculateAmountDue(countersAbsent), 0);
    assert.equal(openBaseCents(countersAbsent, 'USD'), 0);
  });

  test('a separate write-off comes off the base-currency open balance at its stored base figure', () => {
    // USD book, EUR invoice at 2 USD per EUR cent-unit: total 10,000 -> 20,000 base;
    // payments of 2,000 + 2,000 cleared 8,000 base, the 6,000 write-off cleared 12,000 base
    const writtenOff = {
      amountCents: 10_000, amountPaidCents: 4_000, settledByRecordsCents: 4_000, settledByRecordsBaseCents: 8_000,
      writtenOffCents: 6_000, writtenOffBaseCents: 12_000, paidExcludesWriteOff: true,
      currency: 'EUR', exchangeRate: 2,
    };
    assert.equal(openBaseCents(writtenOff, 'USD'), 0, 'fully settled in base too: paid base + write-off base = total base');
    // one 2,000 payment voided: 2,000 still due in EUR, and the base balance says the same at the stored bases
    const afterVoid = { ...writtenOff, amountPaidCents: 2_000, settledByRecordsCents: 2_000, settledByRecordsBaseCents: 4_000 };
    assert.equal(calculateAmountDue(afterVoid), 2_000);
    assert.equal(openBaseCents(afterVoid, 'USD'), 4_000, '20,000 - 4,000 settled base - 12,000 write-off base: not 16,000');
  });

  test('a folded write-off already inside the settled base is not subtracted twice', () => {
    const folded = {
      amountCents: 10_000, amountPaidCents: 10_000, settledByRecordsCents: 10_000, settledByRecordsBaseCents: 20_000,
      writtenOffCents: 6_000, currency: 'EUR', exchangeRate: 2,
    };
    assert.equal(openBaseCents(folded, 'USD'), 0);
  });
});

describe('TB-21 invoice screen figures (no database)', () => {
  test('250 total, 50 deposit, 100 paid, 100 written off: the deposit is shown and the state says written off, not paid', () => {
    setComponentWorkspace('owner', 'USD');
    useUIStore.setState({ language: 'en', focusRecord: null, activeTab: 'sales' });
    stubFetch(404);
    markComponentCollectionsLoaded('auditLogs', 'customers', 'invoices', 'payments', 'transactions');
    const invoice = {
      id: 'inv-screen', workspaceId: 'component-workspace', number: 'INV-21', customerId: 'cust-1', customerName: 'Acme',
      date: '2026-06-01', dueDate: '2026-06-30', status: 'paid', currency: 'USD',
      amountCents: 250_00, amountPaidCents: 100_00, depositCents: 50_00,
      writtenOffCents: 100_00, paidExcludesWriteOff: true,
      items: [{ id: 'l1', description: 'Work', quantity: 1, rateCents: 250_00, amountCents: 250_00, accountId: 'sales' }],
    };
    useLedgerStore.setState({
      customers: [{ id: 'cust-1', name: 'Acme' }] as never,
      payments: [], transactions: [], invoices: [invoice] as never,
    });
    render(
      <InvoiceRecordPage
        invoiceId="inv-screen"
        onBack={() => {}}
        onEdit={() => {}}
        onSendEmail={() => {}}
        onReceivePayment={() => {}}
        onPreviewPdf={() => {}}
        onDownloadPdf={() => {}}
        onVoid={() => {}}
        onOpenCustomer={() => {}}
      />,
    );
    assert.ok(screen.getByText(/deposit received/i), 'the applied deposit is shown as its own figure');
    assert.ok(screen.getAllByText(moneyMatcher(usdMoney(50_00))).length >= 1, 'the screen shows the 50.00 deposit');
    assert.ok(screen.getAllByText(moneyMatcher(usdMoney(100_00))).length >= 2, 'the screen shows paid 100.00 and written off 100.00');
    assert.ok(screen.getAllByText(/written off/i).length >= 2, 'the written-off state is shown in the badge and the status metric, not "paid"');
    cleanup();
  });
});
