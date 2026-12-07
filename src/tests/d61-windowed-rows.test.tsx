import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RowTable } from '../components/ui/RowTable';
import ReportTableScroll from '../components/reporting/ReportTableScroll';
import { WINDOW_OVERSCAN, WINDOW_THRESHOLD, windowRange, windowSpacers } from '../lib/windowRange';

/**
 * D-61: the rows a long list draws. The figures are worked by hand: 36 px rows, the first row at
 * 100 px, a visible band 0…900 px, overscan 20.
 */

afterEach(() => { cleanup(); localStorage.clear(); });

/**
 * A stand-in for the browser's layout, which the test DOM lacks: body rows stack from `listTop`, each as tall
 * as `heightOf(rowIndex)`; spacer rows take their inline height.
 */
function withLayout<T>(listTop: number, heightOf: (index: number) => number, run: () => T): T {
  const rowHeight = (tr: Element) => tr.hasAttribute('data-window-spacer')
    ? Number.parseFloat((tr.firstElementChild as HTMLElement).style.height) || 0
    : heightOf(Number(tr.getAttribute('aria-rowindex') ?? 2) - 2);
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.tagName === 'TR' && this.parentElement?.tagName === 'TBODY') {
      let top = listTop;
      for (const row of Array.from(this.parentElement.children)) {
        const height = rowHeight(row);
        if (row === this) return { top, bottom: top + height, height, left: 0, right: 800, width: 800, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
        top += height;
      }
    }
    return original.call(this);
  };
  try { return run(); } finally { Element.prototype.getBoundingClientRect = original; }
}

test('D-61: at the top, rows 0…25 are visible and 20 more are drawn below them', () => {
  // visible rows: (0 − 100) / 36 → row −2.8 (floor −3) … (900 − 100) / 36 = 22.2 (ceil 23); with overscan: 0 … 43
  assert.deepEqual(windowRange({ count: 600, rowsTop: 100, viewTop: 0, viewBottom: 900, rowHeight: 36 }), { start: 0, end: 43 });
});

test('D-61: scrolled into the middle, the window follows with 20 rows either side', () => {
  // the list starts 10,000 px above the band: (0 + 10000) / 36 = 277.8 → 277 − 20 = 257; (900 + 10000) / 36 = 302.8 → 303 + 20 = 323
  assert.deepEqual(windowRange({ count: 600, rowsTop: -10_000, viewTop: 0, viewBottom: 900, rowHeight: 36 }), { start: 257, end: 323 });
  // spacers: 257 × 36 = 9,252 px above; (600 − 323) × 36 = 9,972 px below
  assert.deepEqual(windowSpacers({ start: 257, end: 323 }, 600, 36), { above: 9_252, below: 9_972 });
});

test('D-61: at the end, the last row is drawn and nothing runs past it', () => {
  // 600 × 36 = 21,600 px of rows; the band shows the last 900 px: rowsTop = 900 − 21,600 = −20,700
  assert.deepEqual(windowRange({ count: 600, rowsTop: -20_700, viewTop: 0, viewBottom: 900, rowHeight: 36 }), { start: 555, end: 600 });
});

test('D-61: a list wholly below or above the band keeps the rows nearest to it', () => {
  assert.deepEqual(windowRange({ count: 600, rowsTop: 5_000, viewTop: 0, viewBottom: 900, rowHeight: 36 }), { start: 0, end: WINDOW_OVERSCAN });
  assert.deepEqual(windowRange({ count: 600, rowsTop: -50_000, viewTop: 0, viewBottom: 900, rowHeight: 36 }), { start: 600 - WINDOW_OVERSCAN, end: 600 });
});

test('D-61: no measurement (0 px rows) or an empty list draws every row / none', () => {
  assert.deepEqual(windowRange({ count: 600, rowsTop: 0, viewTop: 0, viewBottom: 900, rowHeight: 0 }), { start: 0, end: 600 });
  assert.deepEqual(windowRange({ count: 0, rowsTop: 0, viewTop: 0, viewBottom: 900, rowHeight: 36 }), { start: 0, end: 0 });
});

const columns = [
  { header: 'Line', cell: (row: { n: number }) => `Line ${row.n}` },
  { header: 'Amount', align: 'right' as const, cell: (row: { n: number }) => String(row.n) },
];
const rowsOf = (count: number) => Array.from({ length: count }, (_, i) => ({ n: i + 1 }));

test('D-61: a windowed RowTable without layout (no row height) still draws every row, with no spacers', () => {
  const { container } = render(<RowTable windowed caption="Lines" rows={rowsOf(WINDOW_THRESHOLD + 100)} rowKey={row => row.n} columns={columns} />);
  assert.equal(container.querySelectorAll('tbody > tr').length, WINDOW_THRESHOLD + 100);
  assert.equal(container.querySelectorAll('[data-window-spacer]').length, 0);
  assert.match(container.querySelector('tbody > tr:last-child')?.textContent || '', /Line 300/);
});

test('D-61: up to 200 rows, or without the prop, the table is exactly as before', () => {
  for (const props of [{ windowed: true, rows: rowsOf(WINDOW_THRESHOLD) }, { windowed: false, rows: rowsOf(500) }]) {
    const { container } = render(<RowTable caption="Lines" rowKey={row => row.n} columns={columns} {...props} />);
    assert.equal(container.querySelectorAll('tbody > tr').length, props.rows.length);
    assert.equal(container.querySelectorAll('[data-window-row], [data-window-spacer]').length, 0);
    assert.equal(container.querySelector('table')?.hasAttribute('aria-rowcount'), false);
    cleanup();
  }
});

/**
 * Codex review of #1214: rows of very different heights (36 px before row 250, 72 px after) with the list
 * scrolled 10,000 px used to feed each window's average height back into the next window until React gave
 * up ("Maximum update depth exceeded"). A simulated layout stands in for the browser: rows stack from the
 * list's top, spacers take their inline height.
 */
test('D-61: rows of different heights settle on one window instead of looping', () => {
  const errors: unknown[] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => { errors.push(args[0]); };
  try { withLayout(-10_000, index => (index < 250 ? 36 : 72), () => {
    const { container } = render(<RowTable windowed caption="Lines" rows={rowsOf(600)} rowKey={row => row.n} columns={columns} />);
    const drawn = container.querySelectorAll('tbody > tr[data-window-row]');
    assert.ok(drawn.length > 0 && drawn.length < 120, `a window, not the whole list (${drawn.length})`);
    assert.deepEqual(errors.filter(e => /Maximum update depth/.test(String(e))), []);
    // and the drawn rows cover the visible band (0 … innerHeight): no blank gap at either edge
    assert.ok(drawn[0].getBoundingClientRect().top <= 0, `top edge covered (${drawn[0].getBoundingClientRect().top})`);
    assert.ok(drawn[drawn.length - 1].getBoundingClientRect().bottom >= window.innerHeight, 'bottom edge covered');
  }); } finally {
    console.error = consoleError;
  }
});

/**
 * Codex review of #1214: in a report with column controls (Expiring Lots), the spacer rows of a windowed list
 * made the table look "not rectangular", so Show all (over 200 rows) took away column moving, export templates
 * and the displayed-rows CSV. And that CSV read only the drawn rows.
 */
test('D-61: a windowed report keeps its column controls, and the displayed-rows CSV has every row', async () => {
  const csv: Blob[] = [];
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = (file: Blob) => { csv.push(file); return 'blob:d61'; };
  URL.revokeObjectURL = () => {};
  try {
    await withLayout(0, () => 36, async () => {
      const { container } = render(<ReportTableScroll><RowTable windowed caption="Lots" rows={rowsOf(300)} rowKey={row => row.n} columns={[...columns, { header: 'Lot', cell: (row: { n: number }) => `L-${row.n}` }]} /></ReportTableScroll>);
      const drawn = container.querySelectorAll('tbody > tr[data-window-row]').length;
      assert.ok(drawn > 0 && drawn < 120, `windowed (${drawn} rows drawn)`);
      fireEvent.click(await screen.findByRole('button', { name: /^Columns/ }));
      const exportButton = await waitFor(() => screen.getByRole('button', { name: 'Export displayed rows CSV' }));
      assert.ok(screen.getByRole('button', { name: /Move Amount earlier/i }), 'column moving is offered');
      fireEvent.click(exportButton);
      assert.equal(csv.length, 1, 'one CSV downloaded');
      const lines = (await csv[0].text()).replace(/^\uFEFF/, '').trim().split(/\r?\n/);
      // a header and all 300 rows, in order, with no blank spacer lines: not just the ~60 drawn
      assert.equal(lines.length, 301);
      assert.deepEqual([lines[0], lines[1], lines[300]], ['"Line","Amount","Lot"', '"Line 1","1","L-1"', '"Line 300","300","L-300"']);
      // and back to the window afterwards
      await waitFor(() => assert.ok(container.querySelectorAll('tbody > tr[data-window-row]').length < 120));
    });
  } finally {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  }
});
