import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReceiptFollowUpInbox } from '../components/purchases/ReceiptFollowUpInbox';
import { receiptDocumentMatches } from '../lib/receiptFollowUp';
import { buildReceiptFollowUpCsv, receiptFollowUpCsvFilename } from '../lib/receiptFollowUpCsv';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { auth } from '../firebase';
import { stubFetchWithBodies } from './helpers/dom';
import type { ReceiptFollowUpResult } from '../lib/receiptFollowUp';
import type { Attachment } from '../lib/attachments';
import { forgetKeptLists } from '../lib/keptLists';

afterEach(async () => {
  cleanup(); forgetKeptLists();
  useAuthStore.setState({ user: null, currentWorkspaceId: null, workspaces: [], isGuest: false });
  auth.currentUser = null;
  await getSupabase().auth.dispose();
});

const response = (over: Partial<ReceiptFollowUpResult> = {}) => ({
  status: 'success',
  data: {
    rows: [
      { attachmentId: 'receipt-old', billId: 'bill-1', billNumber: 'V-1', vendorName: 'Paper Co', receiptName: 'receipt-old.pdf',
        receivedAt: '2026-11-01T09:00:00.000Z', ageDays: 38, amountCents: 100_000, currency: 'USD', bankStatus: 'unmatched' as const },
      { attachmentId: 'receipt-unknown', billId: 'bill-2', billNumber: 'V-2', vendorName: 'Vendor unavailable', receiptName: 'receipt-unknown.jpg',
        receivedAt: '2026-11-02T09:00:00.000Z', ageDays: 37, amountCents: null, currency: null, bankStatus: 'not-checked' as const },
    ],
    complete: { receipts: true, bills: true, allocations: true, payments: true, bankLines: true },
    truncated: false,
    rowLimitReached: false,
    cutoffAt: '2026-11-25T09:00:00.000Z',
    asOf: '2026-12-09T09:00:00.000Z',
    ...over,
  },
});

test('CSV export quotes metadata, neutralizes spreadsheet formulas, and includes no file URL', () => {
  const row: ReceiptFollowUpResult['rows'][number] = {
    attachmentId: 'receipt-1', billId: 'bill-1', billNumber: 'B-1', vendorName: 'Paper Co',
    receiptName: '=HYPERLINK("https://example.test")', receivedAt: '2026-11-01T09:00:00.000Z', ageDays: 38,
    amountCents: 100_000, currency: 'USD', bankStatus: 'unmatched',
  };
  const csv = buildReceiptFollowUpCsv([row]);
  assert.ok(csv.startsWith('"Receipt","Vendor","Bill"'));
  assert.ok(csv.includes('"\'=HYPERLINK(""https://example.test"")"'), 'formula-like metadata is prefixed before CSV quoting');
  assert.ok(csv.includes('"Paper Co"'));
  assert.ok(csv.includes('"1000.00"'), 'USD minor units export as a stable currency-scaled decimal');
  const kwdCsv = buildReceiptFollowUpCsv([{ ...row, receiptName: 'kwd-receipt.pdf', amountCents: 100_000, currency: 'KWD' }]);
  assert.ok(kwdCsv.includes('"100.000"'), 'KWD minor units use three decimal places');
  assert.ok(csv.includes('"No bank line matched"'));
  assert.equal(csv.includes('fileUrl'), false);
  assert.equal(receiptFollowUpCsvFilename('2026-12-09T12:00:00Z'), 'receipt-follow-up-2026-12-09.csv');
  assert.equal(receiptFollowUpCsvFilename('invalid'), 'receipt-follow-up-export.csv');
});

test('the file pointer must still match the current workspace and exact bill before preview', () => {
  const row: ReceiptFollowUpResult['rows'][number] = {
    attachmentId: 'receipt-old', billId: 'bill-1', billNumber: 'V-1', vendorName: 'Paper Co', receiptName: 'receipt-old.pdf',
    receivedAt: '2026-11-01T09:00:00.000Z', ageDays: 38, amountCents: 100_000, currency: 'USD', bankStatus: 'unmatched',
  };
  const document = {
    uid: 'test-user', workspaceId: 'component-workspace', name: 'receipt.pdf', createdAt: '2026-11-01T09:00:00.000Z',
    linkedCollection: 'bills', linkedId: 'bill-1', fileUrl: 'data:application/pdf;base64,JVBERi0=',
  };
  assert.equal(receiptDocumentMatches(document, 'component-workspace', row), true);
  assert.equal(receiptDocumentMatches({ ...document, workspaceId: 'another-workspace' }, 'component-workspace', row), false);
  assert.equal(receiptDocumentMatches({ ...document, linkedId: 'bill-2' }, 'component-workspace', row), false);
  assert.equal(receiptDocumentMatches({ ...document, linkedCollection: 'invoices' }, 'component-workspace', row), false);
  assert.equal(receiptDocumentMatches({ ...document, fileUrl: '' }, 'component-workspace', row), false);
  assert.equal(receiptDocumentMatches({ ...document, name: '' }, 'component-workspace', row), false);
  assert.equal(receiptDocumentMatches({ ...document, uid: undefined }, 'component-workspace', row), false);
  assert.equal(receiptDocumentMatches(null, 'component-workspace', row), false);
});

test('Purchases exposes a viewer-readable receipt inbox, oldest first, with honest incomplete status', async () => {
  setComponentWorkspace('viewer');
  const calls = stubFetchWithBodies(200, response());
  render(<ReceiptFollowUpInbox readReceipt={async (_workspaceId, row) => ({
    id: row.attachmentId, uid: 'test-user', workspaceId: 'component-workspace', name: row.receiptName,
    fileUrl: 'data:application/pdf;base64,JVBERi0=', mimeType: 'application/pdf', createdAt: row.receivedAt,
    linkedCollection: 'bills', linkedId: row.billId,
  } as Attachment)} />);

  fireEvent.click(screen.getByRole('button', { name: 'Receipts to match' }));
  await waitFor(() => assert.ok(screen.getByText('receipt-old.pdf')));
  assert.equal(calls[0].url, '/api/v1/workspaces/component-workspace/receipt-follow-up');
  assert.ok(screen.getByText('No bank line matched'));
  assert.ok(screen.getByText('Bank match not checked'));
  assert.ok(screen.getByText('Paper Co'));
  const visibleText = document.body.textContent || '';
  assert.ok(visibleText.indexOf('receipt-old.pdf') < visibleText.indexOf('receipt-unknown.jpg'), 'rows follow the server oldest-first order');

  fireEvent.click(screen.getAllByRole('button', { name: 'Open receipt' })[0]);
  await waitFor(() => assert.ok(screen.getByTitle('Preview receipt-old.pdf')));
  assert.ok(screen.getByRole('dialog', { name: 'receipt-old.pdf' }));
});

test('receipt inbox search narrows by receipt, vendor, or bill and reports when there are no matches', async () => {
  setComponentWorkspace('viewer');
  globalThis.fetch = (async () => new Response(JSON.stringify(response()), { status: 200 })) as typeof fetch;
  render(<ReceiptFollowUpInbox />);
  fireEvent.click(screen.getByRole('button', { name: 'Receipts to match' }));
  await waitFor(() => assert.ok(screen.getByText('receipt-old.pdf')));
  const search = screen.getByRole('searchbox', { name: 'Search receipts, vendors, or bills' });

  fireEvent.change(search, { target: { value: 'v-2' } });
  assert.ok(screen.getByText('receipt-unknown.jpg'), 'bill number search is case-insensitive');
  assert.equal(screen.queryByText('receipt-old.pdf'), null);
  assert.ok(screen.getByText('Showing 1 of 2 receipts'));

  fireEvent.change(search, { target: { value: 'does-not-exist' } });
  assert.ok(screen.getByText(/No receipts match/));
  assert.equal(screen.queryByRole('button', { name: 'Open receipt' }), null);
});

test('receipt search folds Hebrew marks without changing the displayed vendor name', async () => {
  setComponentWorkspace('owner');
  const payload = response();
  payload.data.rows[0].vendorName = 'שָׁלוֹם';
  globalThis.fetch = (async () => new Response(JSON.stringify(payload), { status: 200 })) as typeof fetch;
  render(<ReceiptFollowUpInbox />);
  fireEvent.click(screen.getByRole('button', { name: 'Receipts to match' }));
  await waitFor(() => assert.ok(screen.getByText('receipt-old.pdf')));

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search receipts, vendors, or bills' }), { target: { value: 'שלום' } });
  assert.ok(screen.getByText('receipt-old.pdf'), 'Hebrew marks are ignored for comparison');
  assert.ok(screen.getByText('שָׁלוֹם'), 'stored vendor text remains unchanged');
});

test('receipt preview keeps keyboard focus in the dialog and returns it to the open control', async () => {
  setComponentWorkspace('viewer');
  const originalGetClientRects = HTMLElement.prototype.getClientRects;
  HTMLElement.prototype.getClientRects = function () { return [{}] as unknown as DOMRectList; };
  globalThis.fetch = (async () => new Response(JSON.stringify(response()), { status: 200 })) as typeof fetch;
  render(<ReceiptFollowUpInbox readReceipt={async (_workspaceId, row) => ({
    id: row.attachmentId, uid: 'test-user', workspaceId: 'component-workspace', name: row.receiptName,
    fileUrl: 'data:application/pdf;base64,JVBERi0=', mimeType: 'application/pdf', createdAt: row.receivedAt,
    linkedCollection: 'bills', linkedId: row.billId,
  } as Attachment)} />);
  fireEvent.click(screen.getByRole('button', { name: 'Receipts to match' }));
  await waitFor(() => assert.ok(screen.getByText('receipt-old.pdf')));
  const openButton = screen.getAllByRole('button', { name: 'Open receipt' })[0];
  fireEvent.click(openButton);
  await waitFor(() => assert.ok(screen.getByTitle('Preview receipt-old.pdf')));

  const closeButton = screen.getByRole('button', { name: 'Close receipt preview' });
  const downloadButton = screen.getByRole('link', { name: 'Download receipt' });
  screen.getByTitle('Preview receipt-old.pdf').focus();
  assert.strictEqual(document.activeElement, closeButton, 'the PDF browsing context cannot steal keyboard ownership from the modal');
  downloadButton.focus();
  fireEvent.keyDown(downloadButton, { key: 'Tab' });
  assert.strictEqual(document.activeElement, closeButton, 'Tab wraps rather than escaping the nested preview dialog');
  fireEvent.keyDown(closeButton, { key: 'Escape' });
  await waitFor(() => assert.equal(screen.queryByRole('dialog', { name: 'receipt-old.pdf' }), null));
  assert.strictEqual(document.activeElement, openButton, 'closing the preview restores focus to its source row control');
  HTMLElement.prototype.getClientRects = originalGetClientRects;
});

test('receipt inbox filters actionable and unchecked rows independently and can clear all filters', async () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => new Response(JSON.stringify(response()), { status: 200 })) as typeof fetch;
  render(<ReceiptFollowUpInbox />);
  fireEvent.click(screen.getByRole('button', { name: 'Receipts to match' }));
  await waitFor(() => assert.ok(screen.getByText('receipt-old.pdf')));

  const noMatch = screen.getByRole('button', { name: 'No match 1' });
  const notChecked = screen.getByRole('button', { name: 'Not checked 1' });
  assert.equal(noMatch.getAttribute('aria-pressed'), 'false');
  fireEvent.click(notChecked);
  assert.equal(notChecked.getAttribute('aria-pressed'), 'true');
  assert.ok(screen.getByText('receipt-unknown.jpg'));
  assert.equal(screen.queryByText('receipt-old.pdf'), null);
  assert.ok(screen.getByText('Showing 1 of 2 receipts'));

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search receipts, vendors, or bills' }), { target: { value: 'Paper Co' } });
  assert.ok(screen.getByText(/No receipts match “Paper Co” in this status filter/));
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  assert.ok(screen.getByText('receipt-old.pdf'));
  assert.ok(screen.getByText('receipt-unknown.jpg'));
  assert.equal(screen.getByRole('button', { name: 'All 2' }).getAttribute('aria-pressed'), 'true');
});

test('refresh replaces the snapshot so a newly matched receipt drops out of the inbox', async () => {
  setComponentWorkspace('owner');
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    const body = requests === 1 ? response() : response({ rows: [] });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  render(<ReceiptFollowUpInbox />);
  fireEvent.click(screen.getByRole('button', { name: 'Receipts to match' }));
  await waitFor(() => assert.ok(screen.getByText('receipt-old.pdf')));
  assert.ok(screen.getByText(/Checked/));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh receipt follow-up' }));
  await waitFor(() => assert.ok(screen.getByText('No older receipts need bank matching.')));
  assert.equal(screen.queryByText('receipt-old.pdf'), null, 'a fresh read replaces old rows rather than preserving a stale match state');
  assert.equal(requests, 2);
});

test('the response row cap is explained separately from incomplete source reads', async () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async () => new Response(JSON.stringify(response({
    truncated: true,
    rowLimitReached: true,
  })), { status: 200 })) as typeof fetch;
  render(<ReceiptFollowUpInbox />);
  fireEvent.click(screen.getByRole('button', { name: 'Receipts to match' }));
  await waitFor(() => assert.ok(screen.getByText(/display limit/)));
  assert.ok(screen.getByText(/newer receipts may be omitted/));
  assert.equal(screen.queryByText(/source reached its read limit/), null);
});

test('a capped read and fetch failure are explicit, and retry recovers without claiming an empty inbox', async () => {
  setComponentWorkspace('owner');
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    if (requests === 1) return new Response(JSON.stringify({ status: 'error', message: 'temporarily unavailable' }), { status: 503 });
    return new Response(JSON.stringify(response({ truncated: true, complete: { receipts: false, bills: true, allocations: true, payments: true, bankLines: true } })), { status: 200 });
  }) as typeof fetch;
  render(<ReceiptFollowUpInbox />);
  fireEvent.click(screen.getByRole('button', { name: 'Receipts to match' }));
  await waitFor(() => assert.ok(screen.getByText(/Couldn't load receipt follow-up/)));
  assert.ok(screen.getByText(/temporarily unavailable/));
  fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
  await waitFor(() => assert.ok(screen.getByText(/Some records could not be checked because a source reached its read limit/)));
  assert.ok(screen.getByText('Bank match not checked'));
  assert.equal(requests, 2);
});

test('changing workspace closes the inbox and discards the previous workspace response', async () => {
  setComponentWorkspace('owner');
  let finishOldRequest: ((response: Response) => void) | undefined;
  globalThis.fetch = (() => new Promise<Response>(resolve => { finishOldRequest = resolve; })) as typeof fetch;
  render(<ReceiptFollowUpInbox />);
  fireEvent.click(screen.getByRole('button', { name: 'Receipts to match' }));
  await waitFor(() => assert.ok(finishOldRequest));
  const current = useAuthStore.getState().workspaces[0];
  act(() => useAuthStore.setState({ currentWorkspaceId: 'other-workspace', workspaces: [{ ...current, id: 'other-workspace' }] }));
  await waitFor(() => assert.equal(screen.queryByRole('dialog', { name: 'Receipt follow-up' }), null));
  finishOldRequest!(new Response(JSON.stringify(response()), { status: 200 }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(screen.queryByText('receipt-old.pdf'), null, 'a late response cannot repopulate the old workspace inbox');
});
