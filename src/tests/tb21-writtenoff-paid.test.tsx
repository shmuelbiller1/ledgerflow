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
import { calculateAmountDue } from '../lib/documentMath';
import { openBaseCents } from '../server/reports/partyReports';
import { computeDocumentBalances } from '../lib/reportGenerators';
import type { Invoice } from '../types';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { moneyMatcher, expectedMoney } from './helpers/currencyExpectations';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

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
    assert.ok(screen.getByText(/written off/i), 'the screen has a written-off figure');
    assert.ok(screen.getAllByText(moneyMatcher(expectedMoney(100_00))).length >= 1, 'the screen shows paid 100.00');
    assert.ok(screen.getAllByText(moneyMatcher(expectedMoney(150_00))).length >= 1, 'the screen shows written off 150.00');
    cleanup();
  });
});
