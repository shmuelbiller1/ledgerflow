// SF-17 and SF-18: a bill waiting for a yes shows where to give it, and a search says which dates it covers.
import './helpers/dom';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ColumnDef } from '@tanstack/react-table';
import type { Bill } from '../types';
import type { FilterCriteria } from '../model/ledger';
import { buildBillColumns } from '../components/purchases/billColumns';
import { SearchedDates } from '../components/ledger/SearchedDates';
import { makeBill } from './fixtures';

afterEach(cleanup);

const nothing = async () => undefined;

function renderActions(bill: Bill, options: { held?: boolean; canEdit?: boolean } = {}) {
  const edited: string[] = [];
  const columns = buildBillColumns({
    purchasesText: (_key, fallback) => fallback,
    canEditContacts: options.canEdit ?? true,
    updateEntity: nothing,
    billOpenerId: id => id,
    openRecord: () => undefined,
    onPreviewPdf: () => undefined,
    onEdit: opened => { edited.push(opened.id); },
    onUndoSpread: nothing,
    onSpread: () => undefined,
    onPay: () => undefined,
    onVoid: nothing,
    onDelete: nothing,
    isHeld: () => options.held ?? false,
  });
  const cell = (columns.find(column => column.id === 'actions') as ColumnDef<Bill, unknown>).cell as (context: { row: { original: Bill } }) => React.ReactNode;
  render(<>{cell({ row: { original: bill } })}</>);
  return edited;
}

const waiting = () => makeBill({ id: 'b1', number: 'B-7', vendorId: 'v1', status: 'pending', amountCents: 4000 });

test('a bill waiting for approval offers "Review and approve" in the list, which opens the bill', () => {
  const edited = renderActions(waiting());
  fireEvent.click(screen.getByRole('button', { name: 'Actions for bill B-7' }));
  assert.equal(screen.queryByRole('menuitem', { name: 'Pay' }), null, 'it cannot be paid yet');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Review and approve bill B-7' }));
  assert.deepEqual(edited, ['b1']);
});

test('the list offers no approval over the limit, to a viewer, or once approved', () => {
  for (const [options, status, payable] of [
    [{ held: true }, 'pending', false],
    [{ canEdit: false }, 'pending', false],
    [{}, 'approved', true],
  ] as const) {
    renderActions({ ...waiting(), status }, options);
    fireEvent.click(screen.getByRole('button', { name: 'Actions for bill B-7' }));
    assert.equal(screen.queryByRole('menuitem', { name: 'Review and approve bill B-7' }), null);
    assert.equal(Boolean(screen.queryByRole('menuitem', { name: 'Pay' })), payable);
    cleanup();
  }
});

test('a search says which dates it covers, and one press searches them all', () => {
  const changes: FilterCriteria[] = [];
  const criteria: FilterCriteria = { startDate: '2026-01-01', endDate: '2026-12-31', selectedStatuses: ['posted'] };
  const { rerender } = render(<SearchedDates searching={false} criteria={criteria} onChange={next => changes.push(next)} />);
  assert.equal(screen.queryByRole('button'), null, 'nothing is said while nobody searches');
  rerender(<SearchedDates searching criteria={criteria} onChange={next => changes.push(next)} />);
  assert.match(document.body.textContent || '', /Only entries from .*2026.* to .*2026.* are searched/);
  fireEvent.click(screen.getByRole('button', { name: 'Search all dates' }));
  assert.equal(changes[0].startDate, undefined);
  assert.equal(changes[0].endDate, undefined);
  assert.deepEqual(changes[0].selectedStatuses, ['posted'], 'the other filters stay');
  rerender(<SearchedDates searching criteria={changes[0]} onChange={() => undefined} />);
  assert.equal(screen.queryByRole('button'), null);
});
