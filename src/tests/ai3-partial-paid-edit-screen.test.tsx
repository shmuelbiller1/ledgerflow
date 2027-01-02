/**
 * AI #3: the screen where an edit of a partially paid invoice is refused shows the real reason and what to do,
 * in the site's own text (English, Hebrew and Spanish), not a generic save error.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import InvoiceModal from '../components/sales/InvoiceModal';
import { useEntityOperations } from '../hooks/useEntityOperations';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';
import { makeChartAccount, makeCustomer } from './fixtures';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import type { Invoice } from '../types';

const customer = makeCustomer({ id: 'c1', name: 'Fern & Co' });
const account = makeChartAccount({ id: 'rev', name: 'Sales', type: 'income' });
const refusal = 'Cannot change the total of a paid or partially paid invoice. Void or unapply payments, credits, or write-offs first.';
const invoice: Invoice = {
  id: 'part-paid', workspaceId: 'component-workspace', number: 'INV-PP', customerId: 'c1', customerName: 'Fern & Co',
  status: 'partially_paid', amountCents: 10_000, lineSumCents: 10_000, amountPaidCents: 4_000,
  currency: 'USD', date: '2026-01-01', dueDate: '2026-01-31',
  items: [{ id: 'l1', description: 'Design', quantity: 1, rateCents: 10_000, amountCents: 10_000, accountId: 'rev' }],
} as Invoice;

const oldFetch = globalThis.fetch;
let sent: Array<Record<string, unknown>> = [];

function Harness() {
  const { updateEntity } = useEntityOperations();
  return (
    <InvoiceModal
      isOpen
      onClose={() => {}}
      customers={[customer]}
      accounts={[account]}
      initialInvoice={invoice}
      onSave={async saved => {
        const { id, ...updates } = saved;
        await updateEntity('invoices', String(id), updates as Partial<Invoice>);
      }}
    />
  );
}

beforeEach(() => {
  sent = [];
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('invoices', 'customers', 'accounts', 'taxRates', 'inventory', 'transactions');
  useLedgerStore.setState({ invoices: [invoice], accounts: [account], customers: [customer], taxRates: [], inventory: [], dimensionNodes: [], transactions: [] });
  useUIStore.setState({ language: 'en' });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/commands/invoice.update')) {
      sent.push(JSON.parse(String(init?.body)).input as Record<string, unknown>);
      return new Response(JSON.stringify({ status: 'error', command: 'invoice.update', code: 'CONFLICT', message: refusal }), {
        status: 409, headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});

afterEach(async () => {
  cleanup();
  useUIStore.setState({ language: 'en' });
  globalThis.fetch = oldFetch;
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

test('refused amount edit shows the real reason and next step in English, Hebrew and Spanish', async () => {
  const original = toast.error;
  const shown: Array<{ title: string; description?: string }> = [];
  (toast as unknown as { error: unknown }).error = (title: string, options?: { description?: string }) => {
    shown.push({ title, description: options?.description });
    return '';
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    for (const [language, title, remedy] of [
      ['en', 'This invoice has payments or a write-off recorded', /void or unapply the payment, credit or write-off first, then try again/i],
      ['he', 'בחשבונית הזו נרשמו תשלומים או מחיקת חוב', /נסו שוב/],
      ['es', 'Esta factura tiene pagos o una baja por insolvencia registrados', /vuelve a intentarlo/i],
    ] as const) {
      cleanup();
      sent = [];
      useUIStore.setState({ language });
      render(<Harness />);
      const rate = screen.getAllByLabelText(/^Rate/)[0] as HTMLInputElement;
      fireEvent.change(rate, { target: { value: '150' } });
      await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
      await waitFor(() => assert.equal(sent.length, 1, language));
      const data = sent[0].data as Record<string, unknown>;
      assert.equal(data.status, undefined, 'the edit does not send the untouched status');
      assert.equal('amountPaidCents' in data, false, 'the edit does not send the money already applied');
      assert.equal(data.amountCents, 15_000, 'the changed total is sent and refused by the guard');
      assert.equal(data.dueDate, '2026-01-31', 'the rest of the record is sent in full');
      await waitFor(() => assert.equal(shown.length > 0, true, language));
      const last = shown.at(-1)!;
      assert.equal(last.title, title, language);
      assert.match(last.description || '', remedy, language);
      assert.doesNotMatch(`${last.title} ${last.description}`, /Something went wrong|Some details aren|Algo ha salido|משהו השתבש/, language);
    }
  } finally {
    (toast as unknown as { error: unknown }).error = original;
    console.error = originalError;
  }
});

function HarnessFor({ document: doc }: { document: Invoice }) {
  const { updateEntity } = useEntityOperations();
  return (
    <InvoiceModal
      isOpen
      onClose={() => {}}
      customers={[customer]}
      accounts={[account]}
      initialInvoice={doc}
      onSave={async saved => {
        const { id, ...updates } = saved;
        await updateEntity('invoices', String(id), updates as Partial<Invoice>);
      }}
    />
  );
}

function acceptInvoiceUpdate() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/commands/invoice.update')) {
      sent.push(JSON.parse(String(init?.body)).input as Record<string, unknown>);
      return new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ status: 'success', data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

test('the refusal shows the exact sentence pair in English, Hebrew and Spanish', async () => {
  const original = toast.error;
  const shown: Array<{ title: string; description?: string }> = [];
  (toast as unknown as { error: unknown }).error = (title: string, options?: { description?: string }) => {
    shown.push({ title, description: options?.description });
    return '';
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    for (const [language, title, description] of [
      ['en', 'This invoice has payments or a write-off recorded', 'Once money is applied, the total, deposit, lines and status stay as they are. To change them, void or unapply the payment, credit or write-off first, then try again.'],
      ['he', 'בחשבונית הזו נרשמו תשלומים או מחיקת חוב', 'אחרי שנרשם כסף, הסכום הכולל, הפיקדון, השורות והסטטוס נשארים כפי שהם. כדי לשנות אותם, בטלו או הסירו קודם את התשלום, הזיכוי או מחיקת החוב, ואז נסו שוב.'],
      ['es', 'Esta factura tiene pagos o una baja por insolvencia registrados', 'Una vez aplicado dinero, el total, el depósito, las líneas y el estado se mantienen igual. Para cambiarlos, anula o desaplica primero el pago, el crédito o la baja por insolvencia y vuelve a intentarlo.'],
    ] as const) {
      cleanup();
      sent = [];
      shown.length = 0;
      useUIStore.setState({ language });
      render(<Harness />);
      const rate = document.getElementById('inv-item-rate-0') as HTMLInputElement;
      fireEvent.change(rate, { target: { value: '150' } });
      await act(async () => { fireEvent.click(screen.getByText(language === 'en' ? 'Save Draft' : language === 'he' ? 'שמירת טיוטה' : 'Guardar borrador')); });
      await waitFor(() => assert.equal(sent.length, 1, language));
      await waitFor(() => assert.equal(shown.length > 0, true, language));
      assert.equal(shown.at(-1)!.title, title, language);
      assert.equal(shown.at(-1)!.description, description, language);
    }
  } finally {
    (toast as unknown as { error: unknown }).error = original;
    console.error = originalError;
  }
});

test('an allowed due-date edit on a partially paid invoice omits status and settlement fields', async () => {
  acceptInvoiceUpdate();
  render(<HarnessFor document={invoice} />);
  const status = screen.getByLabelText('Status') as HTMLSelectElement;
  assert.equal(status.disabled, true, 'the payment-managed status is not editable on screen');
  const dueDate = document.getElementById('inv-due-date') as HTMLInputElement;
  fireEvent.change(dueDate, { target: { value: '2026-02-15' } });
  await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
  await waitFor(() => assert.equal(sent.length, 1));
  const data = sent[0].data as Record<string, unknown>;
  assert.equal(data.status, undefined, 'the edit does not send the payment-managed status');
  assert.deepEqual(['amountPaidCents', 'settledByRecordsCents', 'writtenOffCents'].filter(key => key in data), [], 'settlement fields are not sent');
  assert.equal(data.dueDate, '2026-02-15', 'the changed due date is sent');
  assert.equal(data.amountCents, 10_000, 'the total stays');
});

test('an old invoice with recorded money but a non-payment status locks status and omits it on edit', async () => {
  const oldInvoice = { ...invoice, id: 'old-part-paid', status: 'sent' as const, amountPaidCents: 4_000, settledByRecordsCents: 0, writtenOffCents: 0 } as Invoice;
  useLedgerStore.setState({ invoices: [oldInvoice], accounts: [account], customers: [customer], taxRates: [], inventory: [], dimensionNodes: [], transactions: [] });
  acceptInvoiceUpdate();
  render(<HarnessFor document={oldInvoice} />);
  const status = screen.getByLabelText('Status') as HTMLSelectElement;
  assert.equal(status.disabled, true, 'stored applied money also locks the status');
  const dueDate = document.getElementById('inv-due-date') as HTMLInputElement;
  fireEvent.change(dueDate, { target: { value: '2026-03-15' } });
  await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
  await waitFor(() => assert.equal(sent.length, 1));
  const data = sent[0].data as Record<string, unknown>;
  assert.equal(data.status, undefined, 'the old record edit does not send status');
  assert.equal('amountPaidCents' in data, false, 'the old applied money is not sent');
  assert.equal(data.dueDate, '2026-03-15');
});
