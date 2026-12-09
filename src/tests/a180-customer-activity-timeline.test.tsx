import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CustomerRecordPage from '../components/sales/CustomerRecordPage';
import { buildCustomerActivityTimeline } from '../lib/customerActivityTimeline';
import { customerEmailLog, emailInvoice } from '../server/services/documentEmailService';
import { setMailTransportForTests } from '../server/services/mailer';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { MemoryDb } from './helpers/commandTestUtils';
import { makeCustomer, makeInvoice, makePayment } from './fixtures';

describe('A-180: unified customer activity timeline (invoices, payments, emails, notes; USD, JPY, KWD)', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    setMailTransportForTests(null);
    globalThis.fetch = origFetch;
    useUIStore.setState({ language: 'en' });
  });

  test('buildCustomerActivityTimeline merges invoices, payments, emails, and noteLog newest-first across USD, JPY, KWD', () => {
    const customer = makeCustomer({
      id: 'c_multi',
      name: 'Pacific Partners',
      noteLog: [
        { id: 'n_1', text: 'Called AP desk — wire scheduled', at: '2026-11-04T14:30:00Z', by: 'owner@pacific.test' },
      ],
    });
    const invoices = [
      makeInvoice({ id: 'inv_jpy', number: 'INV-JPY-10', customerId: 'c_multi', amountCents: 18_500, amountPaidCents: 3_500, currency: 'JPY', date: '2026-11-01', status: 'sent' }),
      makeInvoice({
        id: 'inv_kwd',
        number: 'INV-KWD-20',
        customerId: 'c_multi',
        amountCents: 24_750,
        amountPaidCents: 0,
        currency: 'KWD',
        date: '2026-11-03',
        status: 'overdue',
        metadata: {
          dunningLog: [{ invoiceId: 'inv_kwd', step: 1, sentAt: '2026-11-05T09:00:00Z', channel: 'email', recipient: 'ap@pacific.test' }],
        },
      }),
      makeInvoice({ id: 'inv_other', number: 'INV-OTHER', customerId: 'c_someone_else', amountCents: 99_000, currency: 'USD', date: '2026-11-06', status: 'sent' }),
    ];
    const payments = [
      makePayment({ id: 'p_jpy', contactId: 'c_multi', direction: 'received', status: 'posted', amountCents: 3_500, currency: 'JPY', date: '2026-11-02', method: 'bank_transfer', reference: 'WIRE-77' }),
      makePayment({ id: 'p_void', contactId: 'c_multi', direction: 'received', status: 'void', amountCents: 50_000, currency: 'USD', date: '2026-11-07' }),
    ];
    const emailEvents = [
      {
        id: 'ev_1',
        documentId: 'inv_kwd',
        documentType: 'invoice',
        invoiceNumber: 'INV-KWD-20',
        dunningStep: 1,
        event: 'sent',
        recipient: 'ap@pacific.test',
        subject: 'Friendly reminder: invoice INV-KWD-20',
        template: 'dunning',
        timestamp: '2026-11-05T09:00:00Z',
      },
      {
        id: 'ev_stmt',
        documentId: 'c_multi',
        documentType: 'statement',
        event: 'sent',
        recipient: 'ap@pacific.test',
        subject: 'Monthly statement — Pacific Partners',
        template: 'statement',
        timestamp: '2026-11-06T08:00:00Z',
      },
    ];

    const timeline = buildCustomerActivityTimeline({
      customer,
      invoices,
      payments,
      emailEvents,
      baseCurrency: 'USD',
    });

    // Expected order newest-first: statement email (Nov 6) -> dunning email (Nov 5, deduped!) -> note (Nov 4) -> KWD invoice (Nov 3) -> JPY payment (Nov 2) -> JPY invoice (Nov 1)
    assert.deepEqual(
      timeline.map(item => `${item.kind}:${item.at.slice(0, 10)}`),
      [
        'email:2026-11-06',
        'email:2026-11-05',
        'note:2026-11-04',
        'invoice:2026-11-03',
        'payment:2026-11-02',
        'invoice:2026-11-01',
      ],
    );
    const kwdInv = timeline.find(i => i.id === 'invoice:inv_kwd')!;
    assert.equal(kwdInv.amountCents, 24_750);
    assert.equal(kwdInv.openCents, 24_750);
    assert.equal(kwdInv.currency, 'KWD');

    const jpyInv = timeline.find(i => i.id === 'invoice:inv_jpy')!;
    assert.equal(jpyInv.amountCents, 18_500);
    assert.equal(jpyInv.openCents, 15_000);
    assert.equal(jpyInv.currency, 'JPY');
  });

  test('server customerEmailLog collects customer invoice sends, legacy invoice logs, and statements with workspace isolation', async () => {
    setMailTransportForTests(async () => ({ delivered: true, provider: 'test', messageId: 'm_1' }));
    const db = new MemoryDb();
    await db.collection('workspaces').doc('ws_1').set({
      id: 'ws_1',
      uid: 'u_owner',
      name: 'Harbor Co',
      currency: 'USD',
      members: ['u_owner'],
      roles: { u_owner: 'owner' },
    });
    await db.collection('customers').doc('c_1').set({
      id: 'c_1',
      workspaceId: 'ws_1',
      name: 'Delta Co',
      email: 'billing@delta.example',
    });
    await db.collection('invoices').doc('inv_1').set({
      id: 'inv_1',
      workspaceId: 'ws_1',
      customerId: 'c_1',
      customerName: 'Delta Co',
      number: 'INV-101',
      amountCents: 40_000,
      currency: 'USD',
      status: 'sent',
      date: '2026-11-01',
      dueDate: '2026-11-15',
    });
    // Legacy invoice email event (without customerId field) + statement event + another workspace's event
    await db.collection('emailEvents').doc('ev_legacy').set({
      id: 'ev_legacy',
      workspaceId: 'ws_1',
      documentId: 'inv_1',
      documentType: 'invoice',
      template: 'reminder',
      event: 'sent',
      recipient: 'billing@delta.example',
      subject: 'Reminder INV-101',
      timestamp: '2026-11-02T10:00:00Z',
    });
    await db.collection('emailEvents').doc('ev_stmt').set({
      id: 'ev_stmt',
      workspaceId: 'ws_1',
      documentId: 'c_1',
      documentType: 'statement',
      template: 'statement',
      event: 'sent',
      recipient: 'billing@delta.example',
      subject: 'Statement for Delta Co',
      timestamp: '2026-11-03T10:00:00Z',
    });
    await db.collection('emailEvents').doc('ev_foreign').set({
      id: 'ev_foreign',
      workspaceId: 'ws_other',
      documentId: 'c_1',
      customerId: 'c_1',
      template: 'statement',
      event: 'sent',
      recipient: 'leak@other.example',
      subject: 'Foreign workspace email',
      timestamp: '2026-11-04T10:00:00Z',
    });

    await emailInvoice(db as never, {
      workspaceId: 'ws_1',
      uid: 'u_owner',
      invoiceId: 'inv_1',
      template: 'invoice',
      baseUrl: 'https://app.ledgerflow.test',
    });

    const events = await customerEmailLog(db as never, 'ws_1', 'c_1');
    assert.equal(events.length, 3);
    assert.ok(events.every(e => e.recipient === 'billing@delta.example'));
    assert.deepEqual(events.map(e => e.template), ['invoice', 'statement', 'reminder']);
  });

  test('CustomerRecordPage renders unified activity timeline with server emails, filters, JPY/KWD formatting, and Hebrew labels', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/emails/log/c_live?scope=customer')) {
        return new Response(JSON.stringify({
          status: 'success',
          events: [{
            id: 'ev_live_1',
            documentId: 'inv_kwd_live',
            documentType: 'invoice',
            invoiceNumber: 'INV-KWD-5',
            event: 'sent',
            recipient: 'accounts@gulf.example',
            subject: 'Invoice INV-KWD-5 from Oasis',
            template: 'invoice',
            timestamp: '2026-11-10T12:00:00Z',
          }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    useAuthStore.setState({
      isGuest: false,
      user: { uid: 'u_1', email: 'owner@oasis.test' } as never,
      currentWorkspaceId: 'ws_live',
      workspaces: [{
        id: 'ws_live',
        uid: 'u_1',
        name: 'Oasis',
        currency: 'KWD',
        members: ['u_1'],
        roles: { u_1: 'owner' },
      }] as never,
    });
    markComponentCollectionsLoaded('bills', 'customers', 'invoices', 'payments', 'vendors');
    useLedgerStore.setState({
      customers: [makeCustomer({
        id: 'c_live',
        name: 'Gulf Trading',
        email: 'accounts@gulf.example',
        noteLog: [{ id: 'n_live', text: 'Confirmed delivery at Shuwaikh port', at: '2026-11-09T08:00:00Z', by: 'owner@oasis.test' }],
      })],
      invoices: [
        makeInvoice({ id: 'inv_kwd_live', number: 'INV-KWD-5', customerId: 'c_live', amountCents: 15_500, currency: 'KWD', date: '2026-11-08', dueDate: '2026-11-25', status: 'sent' }),
        makeInvoice({ id: 'inv_jpy_live', number: 'INV-JPY-6', customerId: 'c_live', amountCents: 12_000, exchangeRate: 0.002, currency: 'JPY', date: '2026-11-07', dueDate: '2026-11-20', status: 'sent' }),
      ],
      payments: [
        makePayment({ id: 'p_kwd_live', contactId: 'c_live', direction: 'received', status: 'posted', amountCents: 5_500, currency: 'KWD', date: '2026-11-11', method: 'bank_transfer', reference: 'KWD-REF-1' }),
      ],
      bills: [],
      vendors: [],
    });

    render(<CustomerRecordPage customerId="c_live" onBack={() => {}} />);
    const section = screen.getByTestId('customer-activity-timeline');
    await waitFor(() => assert.match(section.textContent || '', /Invoice INV-KWD-5 from Oasis/));
    assert.match(section.textContent || '', /Confirmed delivery at Shuwaikh port/);
    assert.match(section.textContent || '', /¥12,000/);
    assert.match(section.textContent || '', /15\.500/);

    // Filter to Emails only
    fireEvent.click(within(section).getByRole('button', { name: 'Emails' }));
    assert.match(section.textContent || '', /Invoice INV-KWD-5 from Oasis/);
    assert.doesNotMatch(section.textContent || '', /Confirmed delivery at Shuwaikh port/);

    // Switch UI language to Hebrew -> RTL heading
    cleanup();
    useUIStore.setState({ language: 'he' });
    render(<CustomerRecordPage customerId="c_live" onBack={() => {}} />);
    assert.ok(screen.getByTestId('customer-activity-timeline').textContent?.includes('ציר פעילות לקוח'));
  });
});
