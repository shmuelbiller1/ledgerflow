/** EASE P-21: a review row pushed aside with a finger: forward accepts, back opens the account; anything less does nothing. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SwipeRow } from '../areas/platform/ui/SwipeRow';

afterEach(() => { cleanup(); document.documentElement.dir = ''; });

function open(dir?: 'rtl') {
  const did: string[] = [];
  render(
    <div style={{ direction: dir ?? 'ltr' }}>
      <SwipeRow data-testid="row" forward={{ label: 'Accept it', run: () => did.push('forward') }} back={{ label: 'Change it', run: () => did.push('back') }}>
        <span>Shell</span><input aria-label="Label" />
      </SwipeRow>
    </div>,
  );
  const row = screen.getByTestId('row');
  row.style.direction = dir ?? 'ltr';
  Object.defineProperty(row, 'clientWidth', { value: 360, configurable: true });
  const at = (clientX: number, clientY = 100) => ({ touches: [{ clientX, clientY }] });
  return {
    did, row, at,
    drag(points: Array<[number, number?]>, from: Element = row) {
      fireEvent.touchStart(from, at(...points[0]));
      for (const point of points.slice(1)) fireEvent.touchMove(from, at(...point));
      fireEvent.touchEnd(from, { touches: [] });
    },
  };
}

test('far enough forward accepts, far enough back opens the account; the words show while it moves', () => {
  const { did, drag, row, at } = open();
  drag([[100], [130], [210]]);
  drag([[250], [220], [140]]);
  assert.deepEqual(did, ['forward', 'back']);
  assert.equal(screen.queryByText('Accept it'), null);
  fireEvent.touchStart(row, at(100)); fireEvent.touchMove(row, at(130));
  assert.ok(screen.getByText('Accept it'));
  fireEvent.touchCancel(row);
  assert.equal(screen.queryByText('Accept it'), null);
  assert.equal(did.length, 2);
});

test('in a right-to-left language the ways are the other way round', () => {
  const { did, drag } = open('rtl');
  drag([[250], [220], [140]]);
  assert.deepEqual(did, ['forward']);
});

test('a tap, a short push, one taken back, a scroll, two fingers, the edge and a field do nothing', () => {
  const { did, drag, row, at } = open();
  drag([[100], [104]]);
  drag([[100], [160]]);
  drag([[100], [210], [110]]);
  drag([[100, 100], [112, 140], [260, 160]]);
  drag([[10], [60], [200]]);
  drag([[100], [130], [260]], screen.getByLabelText('Label'));
  fireEvent.touchStart(row, at(100));
  fireEvent.touchMove(row, { touches: [{ clientX: 230, clientY: 100 }, { clientX: 300, clientY: 100 }] });
  fireEvent.touchEnd(row, { touches: [] });
  assert.deepEqual(did, []);
});
