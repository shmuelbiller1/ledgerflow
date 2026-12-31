/**
 * OR-3: the owner's own fields are columns of the lists. Hand-checked: they stand before Actions, an own field named like a
 * column of the list gets another name, the file has them and drops the ones that are hidden, and a list without own fields
 * stays exactly as it was.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { getSupabase } from '../lib/db/client';
import { useOwnFieldColumns } from '../hooks/useOwnFieldColumns';
import { ownFieldText } from '../lib/customFields';
import { TanStackDataGrid } from '../components/ui/TanStackDataGrid';
import { listExportTable } from '../lib/listCsvExports';
import { useAuthStore } from '../stores/useAuthStore';

interface Row { id: string; number: string; date: string; metadata?: { customFields?: Record<string, unknown> } }

const rows: Row[] = [
  { id: 'a', number: 'INV-1', date: '2026-11-02', metadata: { customFields: { vessel: 'Blue Heron', crates: 12, date: '2026-11-20' } } },
  { id: 'b', number: 'INV-2', date: '2026-11-03' },
  { id: 'c', number: 'INV-3', date: '2026-11-04', metadata: { customFields: { crates: 0 } } },
];
const parts = {
  columns: [
    { accessorKey: 'number', header: 'Number' },
    { accessorKey: 'date', header: 'Date' },
    { id: 'actions', header: 'Actions', cell: () => 'open' },
  ],
  columnNames: ['Selection', 'Number', 'Date', 'Actions'],
  exportConfig: { filename: 'x.csv', headers: ['Number', 'Date'], columns: [1, 2], mapRow: (r: Row) => [r.number, r.date] },
};
const fields = [
  { id: '1', entityType: 'invoice', key: 'vessel', label: 'Vessel', type: 'text' },
  { id: '2', entityType: 'invoice', key: 'crates', label: 'Crates', type: 'number' },
  { id: '3', entityType: 'invoice', key: 'date', label: 'Date', type: 'date' },
  { id: '4', entityType: 'bill', key: 'pallet', label: 'Pallet', type: 'text' },
];
const books = (customFields?: unknown[]) => useAuthStore.setState({
  currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', uid: 'u1', name: 'W', currency: 'USD', ...(customFields ? { customFields } : {}) }] as never,
});

afterEach(async () => { cleanup(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

test('a list without own fields is unchanged', () => {
  books();
  const { result } = renderHook(() => useOwnFieldColumns<Row>('invoice', parts));
  assert.equal(result.current.columns, parts.columns);
  assert.equal(result.current.columnNames, parts.columnNames);
  assert.equal(result.current.exportConfig, parts.exportConfig);
  assert.equal(result.current.ownCount, 0);
});

test('own fields stand before Actions, and the file has them unless their column is hidden', () => {
  books(fields);
  const { result } = renderHook(() => useOwnFieldColumns<Row>('invoice', parts));
  const list = result.current;
  assert.deepEqual(list.columnNames, ['Selection', 'Number', 'Date', 'Vessel', 'Crates', 'Date (2)', 'Actions']);
  assert.equal(list.columns.length, 6);
  assert.equal(list.columns.at(-1)?.id, 'actions');
  assert.deepEqual(listExportTable(list.exportConfig, rows), {
    headers: ['Number', 'Date', 'Vessel', 'Crates', 'Date (2)'],
    rows: [['INV-1', '2026-11-02', 'Blue Heron', 12, '2026-11-20'], ['INV-2', '2026-11-03', '', '', ''], ['INV-3', '2026-11-04', '', 0, '']],
  });
  assert.deepEqual(listExportTable(list.exportConfig, rows, [2, 4]).headers, ['Number', 'Vessel', 'Date (2)'], 'hidden: the date of the list and Crates');
});

test('a list that shows no Actions column gets them at the end', () => {
  books(fields);
  const { result } = renderHook(() => useOwnFieldColumns<Row>('invoice', { ...parts, columns: parts.columns.slice(0, 2), columnNames: ['Number', 'Date'] }, false));
  assert.deepEqual(result.current.columnNames, ['Number', 'Date', 'Vessel', 'Crates', 'Date (2)']);
  assert.equal(result.current.columns.at(-1)?.id, 'own:date');
});

test('the list shows and sorts them, and the search text has what they hold', () => {
  books(fields);
  function List() {
    const list = useOwnFieldColumns<Row>('invoice', parts);
    return <TanStackDataGrid caption="Invoices" data={[...rows].reverse()} columns={list.columns} columnNames={list.columnNames} columnLabel="Invoices"
      columnScope="own-fields-test" selectable selectedIds={new Set()} onSelectionChange={() => undefined} mobileLayout="table" getRowId={r => r.id} />;
  }
  render(<List />);
  const table = screen.getByRole('table', { name: 'Invoices' });
  assert.ok(within(table).getByText('Blue Heron'));
  assert.ok(within(table).getByText('12'));
  assert.equal(within(table).getAllByText('—').length, 5, 'an empty own field is a dash, a zero is a zero');
  const bodyRows = () => within(table).getAllByRole('row').slice(1).map(r => r.textContent || '');
  assert.match(bodyRows()[0], /INV-3/);
  const crates = within(table).getByRole('columnheader', { name: /Crates/ });
  fireEvent.click(within(crates).queryByRole('button') ?? crates);
  assert.deepEqual(bodyRows().map(r => r.match(/INV-\d/)?.[0]), ['INV-3', 'INV-1', 'INV-2'], 'sorted by the own number field, the one without a number last');
  assert.match(ownFieldText(rows[0]), /Blue Heron 12/);
  assert.equal(ownFieldText(rows[1]), '');
});
