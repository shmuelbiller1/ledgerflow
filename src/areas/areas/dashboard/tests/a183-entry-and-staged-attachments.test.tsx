import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import InvoiceModal from '../components/sales/InvoiceModal';
import BillModal, { type BillDraft } from '../components/purchases/BillModal';
import JournalView, { type JournalListEntry } from '../components/ledger/JournalView';
import PaymentsView from '../components/finance/PaymentsView';
import StagedAttachmentsField from '../components/common/StagedAttachmentsField';
import { MAX_ATTACHMENT_BYTES } from '../lib/attachments';
import { getSupabase } from '../lib/db/client';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount, makeCustomer, makePayment, makeVendor } from './fixtures';
import type { Invoice } from '../types';

const PageFile = (window as unknown as { File: typeof File }).File;

describe('A-183: drag-and-drop + safe preview across staged forms, journal entries, and payments', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    setComponentWorkspace('bookkeeper');
    markComponentCollectionsLoaded('bills', 'customers', 'invoices', 'payments', 'vendors');
  });

  afterEach(async () => {
    cleanup();
    globalThis.fetch = origFetch;
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  test('StagedAttachmentsField supports drag-and-drop, refuses >700 KB files, and previews PNG/PDF safely before save', async () => {
    function Harness() {
      const [files, setFiles] = React.useState<File[]>([]);
      return (
        <StagedAttachmentsField
          inputId="test-staged"
          label="Files"
          recordNoun="journal entry"
          files={files}
          setFiles={setFiles}
        />
      );
    }
    render(<React.StrictMode><Harness /></React.StrictMode>);
    const dropzone = screen.getByTestId('test-staged-dropzone');
    const big = new PageFile(['x'], 'too-big.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: MAX_ATTACHMENT_BYTES + 10 });
    const png = new PageFile(['pngdata'], 'workpaper.png', { type: 'image/png' });
    const csv = new PageFile(['a,b\n1,2'], 'export.csv', { type: 'text/csv' });

    await act(async () => {
      fireEvent.drop(dropzone, { dataTransfer: { files: [big, png, csv] } });
    });

    assert.ok(screen.getByRole('button', { name: "Don't attach workpaper.png" }));
    assert.ok(screen.getByRole('button', { name: "Don't attach export.csv" }));
    assert.equal(screen.queryByRole('button', { name: "Don't attach too-big.png" }), null, 'oversize file refused');
    assert.equal(screen.queryByRole('button', { name: 'Preview export.csv' }), null, 'non-image/PDF not embedded');

    fireEvent.click(screen.getByRole('button', { name: 'Preview workpaper.png' }));
    await waitFor(() => assert.ok(screen.getByRole('dialog', { name: 'workpaper.png' })));
    assert.ok(screen.getByRole('img', { name: 'workpaper.png' }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'workpaper.png' }), { key: 'Escape' });
    await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));
  });

  test('new InvoiceModal and new BillModal accept dropped files via shared staged dropzone and hand them over on save', async () => {
    globalThis.fetch = (async () => new Response('null', { status: 404 })) as typeof fetch;
    useLedgerStore.setState({ inventory: [], taxRates: [] });

    const savedInvoices: Array<Partial<Invoice> & { attachmentFiles?: File[] }> = [];
    render(
      <InvoiceModal
        isOpen
        onClose={() => {}}
        onSave={inv => { savedInvoices.push(inv); }}
        customers={[makeCustomer({ id: 'c_1', name: 'Acme Ltd' })]}
        accounts={[makeChartAccount({ id: 'rev_1', name: 'Sales', type: 'income' })]}
      />,
    );
    fireEvent.change(screen.getByLabelText('Customer'), { target: { value: 'Acme Ltd' } });
    fireEvent.change(screen.getByLabelText('Item / Description'), { target: { value: 'Consulting' } });
    fireEvent.change(screen.getByLabelText(/^Rate/), { target: { value: '250' } });

    const pdf = new PageFile(['%PDF-1.4'], 'quote.pdf', { type: 'application/pdf' });
    await act(async () => {
      fireEvent.drop(screen.getByTestId('inv-attachments-dropzone'), { dataTransfer: { files: [pdf] } });
    });
    assert.ok(screen.getByRole('button', { name: 'Preview quote.pdf' }));
    await act(async () => { fireEvent.click(screen.getByText('Save Draft')); });
    await waitFor(() => assert.equal(savedInvoices.length, 1));
    assert.deepEqual(savedInvoices[0].attachmentFiles?.map(f => f.name), ['quote.pdf']);

    cleanup();

    const savedBills: BillDraft[] = [];
    render(
      <BillModal
        isOpen
        onClose={() => {}}
        onSave={b => { savedBills.push(b); }}
        vendors={[makeVendor({ id: 'v_1', name: 'Office Supply Co' })]}
        accounts={[makeChartAccount({ id: 'exp_1', name: 'Supplies', type: 'expense' })]}
      />,
    );
    fireEvent.change(screen.getByLabelText('Vendor'), { target: { value: 'v_1' } });
    const receiptPdf = new PageFile(['%PDF-1.4'], 'supplier-bill.pdf', { type: 'application/pdf' });
    await act(async () => {
      fireEvent.drop(screen.getByTestId('bill-file-upload-dropzone'), { dataTransfer: { files: [receiptPdf] } });
    });
    assert.ok(screen.getByRole('button', { name: 'Preview supplier-bill.pdf' }));
    assert.ok(screen.getByRole('button', { name: "Don't attach supplier-bill.pdf" }));
    assert.match(document.body.textContent || '', /Kept with the bill when you save it/);
  });

  test('JournalView and PaymentsView link shared AttachmentsPanel with drag-and-drop and document.save', async () => {
    const writes: Array<{ workspaceId: string; input: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || 'GET';
      if (url.includes('/rest/v1/documents') && method === 'GET') {
        return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/commands/document.save')) {
        const parsed = JSON.parse(String(init?.body || '{}')) as { workspaceId: string; input: Record<string, unknown> };
        writes.push(parsed);
        return new Response(JSON.stringify({ ok: true, data: { id: `doc_${writes.length}` } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    const je: JournalListEntry = {
      id: 'tx_je_1',
      uid: 'test-user',
      workspaceId: 'component-workspace',
      date: '2026-11-05',
      description: 'Year-end accrual',
      createdAt: '2026-11-05T10:00:00Z',
      kind: 'journal',
      lines: [
        { accountId: 'exp', accountName: 'Legal Expense', debit: 40_000, credit: 0 },
        { accountId: 'acc', accountName: 'Accrued Liabilities', debit: 0, credit: 40_000 },
      ],
    };

    render(<JournalView journalEntries={[je]} formatCurrency={c => `$${(c / 100).toFixed(2)}`} canEdit />);
    fireEvent.click(screen.getByRole('button', { name: 'Files for Year-end accrual on Nov 05, 2026' }));
    await waitFor(() => assert.ok(screen.getByTestId('attachment-dropzone')));
    const jePdf = new PageFile(['%PDF-1.4'], 'accrual-schedule.pdf', { type: 'application/pdf' });
    await act(async () => {
      fireEvent.drop(screen.getByTestId('attachment-dropzone'), { dataTransfer: { files: [jePdf] } });
    });
    await waitFor(() => assert.equal(writes.length, 1), { timeout: 5_000 });
    assert.deepEqual(
      [writes[0].input.name, writes[0].input.linkedCollection, writes[0].input.linkedId],
      ['accrual-schedule.pdf', 'transactions', 'tx_je_1'],
    );

    cleanup();

    useLedgerStore.setState({
      invoices: [],
      bills: [],
      customers: [],
      vendors: [],
      payments: [
        makePayment({
          id: 'pmt_99',
          contactName: 'Acme Corp',
          direction: 'received',
          status: 'posted',
          amountCents: 75_000,
          currency: 'USD',
          date: '2026-11-06',
          reference: 'WIRE-99',
        }),
      ],
    });
    render(<PaymentsView />);
    fireEvent.click(screen.getByRole('button', { name: 'Files for payment WIRE-99' }));
    await waitFor(() => assert.ok(screen.getByTestId('attachment-dropzone')));
    const wireAdvice = new PageFile(['%PDF-1.4'], 'wire-advice.pdf', { type: 'application/pdf' });
    await act(async () => {
      fireEvent.drop(screen.getByTestId('attachment-dropzone'), { dataTransfer: { files: [wireAdvice] } });
    });
    await waitFor(() => assert.equal(writes.length, 2), { timeout: 5_000 });
    assert.deepEqual(
      [writes[1].input.name, writes[1].input.linkedCollection, writes[1].input.linkedId],
      ['wire-advice.pdf', 'payments', 'pmt_99'],
    );
  });
});
