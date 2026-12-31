import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ChartDragBrush from '../components/charts/ChartDragBrush';
import ChartFrame from '../components/charts/ChartFrame';
import { setComponentWorkspace } from './helpers/componentFixtures';

/**
 * #909-class guard at a rendered boundary: the chart brush divided by `rows.length` to place its
 * selection track. An empty report makes that 0/0 — a `NaN` width, which a browser drops, and the
 * block then fills the whole track while the "Selected:" line names no month at all.
 *
 * The rows are controlled props here, so this is the real component, not a shape assertion.
 */

const rows = (labels: string[]) => labels.map(label => ({ id: label, label }));

describe('chart drag brush track (#909 class)', () => {
  afterEach(() => cleanup());

  test('an empty report draws no selection track at all', () => {
    const { container } = render(
      <ChartDragBrush title="Profit" rows={[]} start={0} end={0} onChange={() => {}} />,
    );
    // The only absolutely-positioned band is the selection track; with no months there is none.
    const bands = [...container.querySelectorAll('div[aria-hidden="true"].absolute')];
    assert.equal(bands.length, 0, 'no track is drawn when there are no rows');
    assert.doesNotMatch(container.innerHTML, /NaN|Infinity/, 'no invalid width reaches the DOM');
  });

  test('a real selection keeps its proportion inside the track', () => {
    const { container } = render(
      <ChartDragBrush title="Profit" rows={rows(['Jan', 'Feb', 'Mar', 'Apr'])} start={1} end={1} onChange={() => {}} />,
    );
    const bands = [...container.querySelectorAll('div[aria-hidden="true"].absolute')];
    assert.equal(bands.length, 1);
    const track = bands[0] as HTMLElement;
    // Jan..Apr, selecting one of four months: a quarter of the track, offset one month in.
    assert.equal(track.style.width, '25%');
    assert.equal(track.style.left, '25%');
  });

  test('keyboard arrows select a month, Enter applies it, and Escape clears the selection', () => {
    const changes: Array<[number, number]> = [];
    const valueRows = [{ id: 'jan', label: 'Jan', value: 10 }, { id: 'feb', label: 'Feb', value: 20 }, { id: 'mar', label: 'Mar', value: 30 }, { id: 'apr', label: 'Apr', value: 40 }];
    render(
      <ChartDragBrush title="Profit" rows={valueRows} start={0} end={3} onChange={range => changes.push(range)}
        describePoint={row => `${row.label}: ${row.value}%`} />,
    );
    const brush = screen.getByRole('region', { name: 'Profit drag brush' });
    assert.equal(brush.getAttribute('tabindex'), '0');
    brush.focus();
    fireEvent.keyDown(brush, { key: 'ArrowRight' });
    fireEvent.keyDown(brush, { key: 'ArrowRight' });
    assert.equal(screen.getByRole('status').getAttribute('aria-label'), 'Feb: 20%');
    fireEvent.keyDown(brush, { key: 'Enter' });
    assert.deepEqual(changes, [[1, 1]]);
    fireEvent.keyDown(brush, { key: 'ArrowRight' });
    fireEvent.keyDown(brush, { key: 'Escape' });
    assert.equal(screen.queryByRole('status'), null);
  });

  test('the keyboard-selected month has an accessible name with its value and unit', () => {
    const valueRows = [{ id: 'jan', label: 'Jan', value: 10 }, { id: 'feb', label: 'Feb', value: 20 }];
    render(<ChartDragBrush title="Profit" rows={valueRows} start={0} end={1} onChange={() => {}} describePoint={row => `${row.label}: ${row.value}%`} />);
    const brush = screen.getByRole('region', { name: 'Profit drag brush' });
    brush.focus();
    fireEvent.keyDown(brush, { key: 'ArrowRight' });
    assert.ok(screen.getByRole('status', { name: 'Jan: 10%' }));
  });

  test('ChartFrame gives the brush keyboard selection the month value and currency', () => {
    setComponentWorkspace('owner', 'USD');
    render(
      <ChartFrame title="Profit" time rows={[{ id: 'jan', label: 'Jan', profit: 1200 }, { id: 'feb', label: 'Feb', profit: 2400 }]}
        series={[{ key: 'profit', name: 'Profit' }]} onRangeChange={() => {}}>
        {() => <div>plot</div>}
      </ChartFrame>,
    );
    const brush = screen.getByRole('region', { name: 'Profit drag brush' });
    brush.focus();
    fireEvent.keyDown(brush, { key: 'ArrowRight' });
    assert.match(screen.getByRole('status', { name: /Jan/ }).getAttribute('aria-label') || '', /\$12\.00/);
  });

  test('a stale range is clamped instead of drawing a width the browser rejects', () => {
    // A selection can outlive the rows it was made on (a shorter report, a new period). The maths
    // then produces a negative width; the track must stay inside [0,100] and never say NaN.
    const reversed = render(
      <ChartDragBrush title="Profit" rows={rows(['Jan', 'Feb'])} start={5} end={1} onChange={() => {}} />,
    );
    const empty = [...reversed.container.querySelectorAll('div[aria-hidden="true"].absolute')][0] as HTMLElement;
    assert.equal(empty.style.width, '0%', 'a reversed range draws no track');
    cleanup();

    const past = render(
      <ChartDragBrush title="Profit" rows={rows(['Jan', 'Feb'])} start={500} end={500} onChange={() => {}} />,
    );
    const track = [...past.container.querySelectorAll('div[aria-hidden="true"].absolute')][0] as HTMLElement;
    for (const value of [track.style.width, track.style.left]) {
      assert.match(value, /^-?\d+(\.\d+)?%$/, `${value} is a real percentage`);
      const number = Number.parseFloat(value);
      assert.ok(number >= 0 && number <= 100, `${value} stays inside the track`);
    }
  });
});
