/**
 * #1316 M2 / #1319 Phase 0: the bank-statement upload says how its dates are written. The server read every
 * `d/m/yyyy` file month-first unless told otherwise, and this screen never told it, so 03/04/2026 (3 April) was booked
 * on 4 March without a word. Now the screen sends `dateOrder` (default: work it out from the file), and when the file
 * could be read either way (the server answers 422) it says so and lets the person choose.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BankFeedImport from '../components/ledger/BankFeedImport';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import { getSupabase } from '../lib/db/client';
import { toast } from 'sonner';

const rows = [{ id: 'r1', date: '2026-04-03', description: 'Coffee', amountCents: -450 }];
let sent: string[] = [];
let answerAmbiguous = false;
let answerRowErrors = false;
const toastErrors: string[] = [];
const realToastError = toast.error;

beforeEach(() => {
  sent = [];
  answerAmbiguous = false;
  answerRowErrors = false;
  toastErrors.length = 0;
  toast.error = ((title: unknown, options?: { description?: unknown }) => { toastErrors.push(`${String(title)} ${String(options?.description ?? '')}`); return 0; }) as typeof toast.error;
  setComponentWorkspace('owner');
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/api/upload-bank-csv')) {
      const order = (init?.body as FormData).get('dateOrder');
      sent.push(String(order));
      if (answerAmbiguous && order === 'auto') {
        return new Response(JSON.stringify({ status: 'error', code: 'DATE_ORDER_AMBIGUOUS', message: 'Ambiguous date order' }), { status: 422, headers: { 'Content-Type': 'application/json' } });
      }
      if (answerRowErrors) {
        const message = '1 row could not be read, so nothing was imported. Fix it in the file and upload it again (row 1: Invalid amount: abc).';
        return new Response(JSON.stringify({ status: 'error', message, rejected: [{ row: 1, reason: 'Invalid amount: abc' }] }), { status: 422, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(async () => { toast.error = realToastError; cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const accounts = [makeChartAccount({ id: 'checking', name: 'Business Checking', type: 'asset', category: 'Cash' })];

function stageFile() {
  render(<BankFeedImport workspaceId="component-workspace" accounts={accounts} onImport={() => {}} onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText('Upload bank statement'), { target: { files: [new File(['date,amount\n03/04/2026,-4.50\n'], 'statement.csv', { type: 'text/csv' })] } });
}

test('the upload sends the date order; the default works it out from the file', async () => {
  stageFile();
  const picker = await screen.findByLabelText('Dates in the file') as HTMLSelectElement;
  assert.equal(picker.value, 'auto');
  assert.deepEqual([...picker.options].map(o => o.value), ['auto', 'day', 'us']);
  fireEvent.click(screen.getByRole('button', { name: /upload file/i }));
  await screen.findByText('Coffee');
  assert.deepEqual(sent, ['auto']);
});

test('a day-first statement can be said to be day-first', async () => {
  stageFile();
  fireEvent.change(await screen.findByLabelText('Dates in the file'), { target: { value: 'day' } });
  fireEvent.click(screen.getByRole('button', { name: /upload file/i }));
  await screen.findByText('Coffee');
  assert.deepEqual(sent, ['day']);
});

test('a file that could be read either way is not imported; the screen asks, and the second upload uses the choice', async () => {
  answerAmbiguous = true;
  stageFile();
  fireEvent.click(await screen.findByRole('button', { name: /upload file/i }));
  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent || '', /day-first or month-first .* Nothing was imported/);
  assert.equal(screen.queryByText('Coffee'), null);
  const picker = screen.getByLabelText('Dates in the file');
  assert.equal(picker.getAttribute('aria-describedby'), alert.id, 'the choice is described by the problem');
  assert.equal(picker.getAttribute('aria-invalid'), 'true', 'and is marked as the field to correct');
  fireEvent.change(picker, { target: { value: 'day' } });
  await waitFor(() => assert.equal(screen.queryByRole('alert'), null));
  fireEvent.click(screen.getByRole('button', { name: /upload file/i }));
  await screen.findByText('Coffee');
  assert.deepEqual(sent, ['auto', 'day']);
});

test('rows the server could not read are not mistaken for a date-order question: the server\'s reasons are reported', async () => {
  answerRowErrors = true;
  stageFile();
  fireEvent.click(await screen.findByRole('button', { name: /upload file/i }));
  await waitFor(() => assert.equal(toastErrors.length, 1));
  assert.match(toastErrors[0], /row 1: Invalid amount: abc/, 'the person sees which row and why');
  assert.equal(screen.queryByRole('alert'), null, 'no day-first / month-first question for a bad amount');
  assert.equal(screen.getByLabelText('Dates in the file').getAttribute('aria-invalid'), null);
  assert.equal(screen.queryByText('Coffee'), null);
  assert.deepEqual(sent, ['auto']);
});

test('keys pressed on Connect bank, Sync and the date choice reach the controls', async () => {
  render(<BankFeedImport workspaceId="component-workspace" accounts={accounts} onImport={() => {}} onClose={() => {}} />);
  assert.equal(fireEvent.keyDown(screen.getByRole('button', { name: 'Connect Bank' }), { key: 'Enter' }), true);
  assert.equal(fireEvent.keyDown(screen.getByRole('button', { name: 'Sync from Plaid' }), { key: 'Enter' }), true);
  fireEvent.change(screen.getByLabelText('Upload bank statement'), { target: { files: [new File(['date,amount\n03/04/2026,-4.50\n'], 'statement.csv', { type: 'text/csv' })] } });
  const picker = await screen.findByLabelText('Dates in the file');
  assert.equal(fireEvent.keyDown(picker, { key: 'ArrowDown' }), true);
});

test('clicking the date-order select does not open the file chooser', async () => {
  stageFile();
  const picker = await screen.findByLabelText('Dates in the file');
  const input = screen.getByLabelText('Upload bank statement') as HTMLInputElement;
  let chooserOpened = 0;
  const countOpen = (event: Event) => { if (event.target === input) chooserOpened += 1; };
  input.addEventListener('click', countOpen);
  fireEvent.click(picker);
  input.removeEventListener('click', countOpen);
  assert.equal(chooserOpened, 0, 'the date-order select stays out of the dropzone file picker');
});
