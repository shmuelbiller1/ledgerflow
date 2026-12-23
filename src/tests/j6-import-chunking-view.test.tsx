import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import ImportSettings from '../components/platform/settings/ImportSettings';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { getSupabase } from '../lib/db/client';

/**
 * Q6 / #1477: a file larger than the per-request row limit (MAX_IMPORT_ROWS) imports in chunks of
 * at most 2000 rows — every row is covered, in file order, with no silent skip. A refused chunk is
 * reported per row, with its file row number (not its chunk-local one), and the rest of the file
 * still imports.
 */

const ROWS_IN_FILE = 2010; // one over the per-request limit
const BIG_ROWS = 10_001; // the issue's own acceptance figure

const customersTable = () => {
  const table = ['Name,Email'];
  for (let i = 1; i <= ROWS_IN_FILE; i++) table.push(`Customer ${i},customer${i}@example.test`);
  return table.join('\n');
};

beforeEach(() => {
  setComponentWorkspace('owner', 'USD');
  markComponentCollectionsLoaded('customers', 'vendors', 'inventory', 'accounts');
  useLedgerStore.setState({ customers: [], vendors: [], inventory: [], accounts: [] } as never);
});

afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

const upload = async (text: string) => {
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [{ name: 'big.csv', type: 'text/csv', text: async () => text, arrayBuffer: async () => new TextEncoder().encode(text).buffer }] } });
  });
};

test('Q6: a 2,010-row file imports as two chunks, every row covered, in file order', async () => {
  const calls: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/import-records')) {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json({ created: 2000, batchId: `imp_${calls.length}`, skipped: [], openingStockCents: 0, dryRun: false });
    }
    return Response.json({});
  };
  render(<ImportSettings />);
  await upload(customersTable());
  // the batched note makes the split explicit once the file is read
  await screen.findByText(/imported in 2 batches of up to/);
  fireEvent.click(screen.getByRole('button', { name: /Import \d+ customers/i }));
  await act(async () => { await new Promise(r => setTimeout(r, 50)); });
  assert.equal(calls.length, 2, 'one request per chunk');
  assert.equal((calls[0].rows as Array<Record<string, unknown>>).length, 2000, 'the first chunk is full');
  assert.equal((calls[1].rows as Array<Record<string, unknown>>).length, 10, 'the second chunk carries the remainder');
  const names = [...(calls[0].rows as Array<Record<string, unknown>>), ...(calls[1].rows as Array<Record<string, unknown>>)].map(r => String((r as { name?: unknown }).name));
  assert.equal(names[0], 'Customer 1');
  assert.equal(names[2009], 'Customer 2010');
});

test('Q6: a 10,000+ row file imports in batches, every row covered', async () => {
  const calls: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/import-records')) {
      calls.push(JSON.parse(String(init?.body)));
      return Response.json({ created: 2000, batchId: `imp_${calls.length}`, skipped: [], openingStockCents: 0, dryRun: false });
    }
    return Response.json({});
  };
  render(<ImportSettings />);
  await upload([
    'Name,Email',
    ...Array.from({ length: BIG_ROWS }, (_, i) => `Big Customer ${i + 1},big${i + 1}@example.test`),
  ].join('\n'));
  await screen.findByText(/imported in 6 batches/);
  fireEvent.click(screen.getByRole('button', { name: /Import \d+ customers/i }));
  const deadline = Date.now() + 30_000;
  while (calls.length < 6 && Date.now() < deadline) {
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
  }
  assert.equal(calls.length, 6, 'one request per chunk');
  assert.deepEqual(calls.map(c => (c.rows as Array<unknown>).length), [2000, 2000, 2000, 2000, 2000, 1]);
  const names = calls.flatMap(c => (c.rows as Array<{ name: string }>).map(r => r.name));
  assert.equal(names[0], 'Big Customer 1');
  assert.equal(names[names.length - 1], 'Big Customer 10001');
});

test('Q6: a refused chunk is reported per file row, and the rest of the file still imports', async () => {
  let call = 0;
  globalThis.fetch = async (input, _init) => {
    const url = String(input);
    if (url.endsWith('/import-records')) {
      call += 1;
      if (call === 1) return Response.json({ created: 2000, batchId: 'imp_1', skipped: [], openingStockCents: 0, dryRun: false });
      return Response.json({ message: 'Row 2 has problems', details: [{ row: 2, message: 'Name is missing' }] }, { status: 400 });
    }
    return Response.json({});
  };
  render(<ImportSettings />);
  await upload(customersTable());
  await screen.findByText(/2 batches/);
  fireEvent.click(screen.getByRole('button', { name: /Import \d+ customers/i }));
  await act(async () => { await new Promise(r => setTimeout(r, 100)); });
  assert.equal(call, 2);
  const refused = await screen.findByRole('alert', { name: /Batches refused/i });
  const text = refused.textContent || '';
  assert.match(text, /Row 2002/);
  assert.match(text, /Name is missing/);
});

test('Q7: chunk 2 refused — the retry sends only chunk 2, never the rows chunk 1 already saved', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  let importCall = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/import-records')) {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (body.dryRun) {
        // the check lists the file's matching customer in chunk 1 so the user can choose "Add anyway"
        const rows = (body.rows as unknown[]).length;
        const matches = rows === 2000 ? [{ row: 2, label: 'Customer 1', existing: [{ id: 'old-1', name: 'Customer 1' }], on: ['name'], choice: 'skip' }] : [];
        return new Response(JSON.stringify({ created: 2, batchId: 'imp_check', skipped: [], openingStockCents: 0, dryRun: true, matches }), { status: 200 });
      }
      importCall += 1;
      if (importCall === 1) return new Response(JSON.stringify({ created: 2000, batchId: 'imp_chunk1', skipped: [], openingStockCents: 0, dryRun: false }), { status: 200 });
      if (importCall === 2) return new Response(JSON.stringify({ message: 'Row 2002 has problems', details: [{ row: 2, message: 'Name is missing' }] }), { status: 400 });
      return new Response(JSON.stringify({ created: 10, batchId: 'imp_chunk2', skipped: [], openingStockCents: 0, dryRun: false }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  };
  render(<ImportSettings />);
  await upload(customersTable());
  await screen.findByText(/2 batches/);
  // check first: the duplicate review appears and offers "Add anyway" for the matching row
  fireEvent.click(screen.getByRole('button', { name: /Check against existing customers/i }));
  await screen.findByTestId('import-duplicate-choices');
  fireEvent.click(screen.getByRole('radio', { name: /Add anyway/i }));
  // the import: chunk 1 commits, chunk 2 is refused
  fireEvent.click(screen.getByRole('button', { name: /Import \d+ customers/i }));
  await act(async () => { await new Promise(r => setTimeout(r, 100)); });
  await screen.findByRole('alert', { name: /Batches refused/i });
  const importsBefore = bodies.filter(b => b.dryRun === false).length;
  const sendsBefore = bodies.filter(b => b.dryRun === false).reduce((sum, b) => sum + (b.rows as unknown[]).length, 0);
  assert.equal(importsBefore, 2, 'chunk 1 and chunk 2 sent once each');
  assert.equal(sendsBefore, 2010);
  // retry: only chunk 2 goes out, with the same choice — never chunk 1's rows again
  fireEvent.click(screen.getByRole('button', { name: /Import \d+ customers/i }));
  const deadline = Date.now() + 10_000;
  while (bodies.filter(b => b.dryRun === false).length < 3 && Date.now() < deadline) {
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });
  }
  const importBodies = bodies.filter(b => b.dryRun === false);
  assert.equal(importBodies.length, 3, 'the retry sends only the chunk that was refused');
  const rowsSent = importBodies.map(b => (b.rows as unknown[]).length);
  assert.deepEqual(rowsSent, [2000, 10, 10], 'chunk 1 sent once; chunk 2 sent twice; chunk 2 always the file’s tail');
  assert.equal(importBodies[2].duplicates, undefined, 'chunk 2’s retry carries no duplicate choice — the matching row is in committed chunk 1');
});
