/**
 * F-10: the shared grid renders only the rows inside the viewport on a large ledger. The table keeps
 * its DOM shape (spacer rows reserve the scrolled-away space), every row selector keeps working, and
 * scrolling moves the window without ever rendering the whole list.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TanStackDataGrid } from '../components/ui/TanStackDataGrid';

afterEach(() => { cleanup(); });

interface Row { id: string; name: string; amount: number }

const columns = [
  { id: 'name', header: 'Name', cell: ({ row }: { row: { original: Row } }) => row.original.name },
  { id: 'amount', header: 'Amount', cell: ({ row }: { row: { original: Row } }) => row.original.amount },
];

function rows(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({ id: `r${i}`, name: `Row ${i}`, amount: i }));
}

/** jsdom does not compute scrollHeight/clientHeight; make the region a bounded scroll container. */
function makeScrollable(scroller: HTMLElement, clientHeight = 560) {
  Object.defineProperty(scroller, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 5000 * 44, configurable: true });
  const view = scroller.ownerDocument.defaultView;
  assert.ok(view, 'jsdom provides a window for scroll events');
  scroller.dispatchEvent(new (view.Event)('scroll'));
}

test('F-10: a large list renders a window of rows, not the whole body', async () => {
  const { container } = render(<TanStackDataGrid caption="Big" data={rows(5000)} columns={columns} rowHeaderColumn="name" pageSize={1000} />);
  makeScrollable(container.querySelector('[role="region"]') as HTMLElement);
  await act(async () => { /* let the overflow measurement settle */ });
  const rendered = container.querySelectorAll('[data-grid-row]');
  assert.ok(rendered.length < 120, `only a window is rendered, got ${rendered.length} rows`);
  assert.ok(rendered.length > 0);
  assert.ok(screen.getByText('Row 0'), 'the first row is in the initial window');
});

test('F-10: scrolling moves the window and the rows follow', async () => {
  const { container } = render(<TanStackDataGrid caption="Big" data={rows(5000)} columns={columns} rowHeaderColumn="name" pageSize={1000} />);
  const scroller = container.querySelector('[role="region"]') as HTMLElement;
  Object.defineProperty(scroller, 'scrollTop', { value: 40_000, configurable: true });
  Object.defineProperty(scroller, 'clientHeight', { value: 560, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', { value: 5000 * 44, configurable: true });
  act(() => {
    const view = scroller.ownerDocument.defaultView;
  assert.ok(view, 'jsdom provides a window for scroll events');
  scroller.dispatchEvent(new (view.Event)('scroll'));
  });
  // 40000px / 44px per row: the window is now around row 909
  const moved = await screen.findByText('Row 909', {}, { timeout: 1000 });
  assert.ok(moved, 'a row near the scroll position is rendered');
  assert.equal(screen.queryByText('Row 0'), null, 'the top of the list is scrolled away');
  const rendered = container.querySelectorAll('[data-grid-row]');
  assert.ok(rendered.length < 120, `still only a window after scrolling, got ${rendered.length}`);
});

test('F-10: a small list renders every row (no virtualization)', () => {
  const { container } = render(<TanStackDataGrid caption="Small" data={rows(30)} columns={columns} rowHeaderColumn="name" pageSize={50} />);
  assert.equal(container.querySelectorAll('[data-grid-row]').length, 30, 'small lists render in full');
  assert.ok(screen.getByText('Row 29'));
});

test('F-10: printing renders the complete list, not the virtual window', async () => {
  const { container } = render(<TanStackDataGrid caption="Big" data={rows(5000)} columns={columns} rowHeaderColumn="name" pageSize={1000} />);
  makeScrollable(container.querySelector('[role="region"]') as HTMLElement);
  await act(async () => { /* let the overflow measurement settle */ });
  // virtualized: the last row is outside the window
  assert.equal(screen.queryByText('Row 4999'), null, 'the last row is not rendered while virtualized');
  // printing must disable virtualization so the printed table holds every row
  act(() => { window.dispatchEvent(new window.Event('beforeprint')); });
  await act(async () => { /* let the printing render settle */ });
  assert.ok(screen.getByText('Row 4999'), 'printing renders the complete list, not the window');
  const rendered = container.querySelectorAll('[data-grid-row]');
  assert.equal(rendered.length, 5000, `printing renders every row, got ${rendered.length}`);
  act(() => { window.dispatchEvent(new window.Event('afterprint')); });
});

test('F-10: a keyboard jump scrolls the virtual window so the row lands in view', async () => {
  const { container } = render(<TanStackDataGrid caption="Big" data={rows(5000)} columns={columns} rowHeaderColumn="name" pageSize={1000} />);
  const scroller = container.querySelector('[role="region"]') as HTMLElement;
  makeScrollable(scroller);
  await act(async () => { /* let the overflow measurement settle */ });
  assert.equal(screen.queryByText('Row 999'), null, 'the last page row is outside the initial window');
  act(() => { scroller.focus(); });
  // End jumps the highlight to the last row of the page; the virtualizer must scroll it into view
  act(() => { fireEvent.keyDown(scroller, { key: 'End' }); });
  const landed = await screen.findByText('Row 999', {}, { timeout: 1000 });
  assert.ok(landed, 'the keyboard-selected row is scrolled into the virtual window and rendered');
});
