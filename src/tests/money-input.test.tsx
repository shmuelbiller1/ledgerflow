/**
 * F-15: the one money input. Amounts are kept in minor units of a known currency, parsed with the
 * shared currency-aware parser, and only finished amounts are committed — so 0.1 + 0.2-style drift
 * cannot reach the books, and yen (no decimals) and dinars (three) scale by their own exponent.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MoneyInput } from '../components/ui/MoneyInput';

afterEach(() => { cleanup(); });

function renderInput(props: Partial<React.ComponentProps<typeof MoneyInput>> & { value: number }) {
  const changes: number[] = [];
  const commits: number[] = [];
  render(
    <MoneyInput
      {...props}
      onChange={minorUnits => { changes.push(minorUnits); }}
      onCommit={() => { commits.push(1); }}
    />,
  );
  return {
    changes,
    commits,
    input: screen.getByRole('textbox') as HTMLInputElement,
  };
}

test('F-15: a typed two-decimal amount becomes minor units without float drift', () => {
  const { input, changes } = renderInput({ value: 0, currency: 'USD' });
  act(() => { fireEvent.change(input, { target: { value: '0.1' } }); });
  act(() => { fireEvent.change(input, { target: { value: '0.2' } }); });
  assert.deepEqual(changes, [10, 20], '0.1 is 10 cents, 0.2 is 20 cents — no 0.1+0.2 drift');
  act(() => { fireEvent.change(input, { target: { value: '12.34' } }); });
  assert.equal(changes.at(-1), 1234);
});

test('F-15: yen has no decimals', () => {
  const yen = renderInput({ value: 0, currency: 'JPY' });
  act(() => { fireEvent.change(yen.input, { target: { value: '1000' } }); });
  assert.deepEqual(yen.changes, [1000], '¥1,000 is 1000 minor units, not 100000');
});

test('F-15: dinars have three decimals', () => {
  const kwd = renderInput({ value: 0, currency: 'KWD' });
  act(() => { fireEvent.change(kwd.input, { target: { value: '1.234' } }); });
  assert.deepEqual(kwd.changes, [1234], 'KWD 1.234 is 1234 fils');
});

test('F-15: a partial amount is not committed and the field keeps the last good value', () => {
  const { input, changes } = renderInput({ value: 1230, currency: 'USD' });
  assert.equal(input.value, '12.30', "the field shows the amount in major units, to the currency decimals");
  act(() => { fireEvent.change(input, { target: { value: '12.' } }); });
  assert.deepEqual(changes, [], 'a partial amount is not committed');
  act(() => { fireEvent.blur(input); });
  assert.equal(input.value, '12.30', 'on leave the field falls back to the last committed value');
});

test('F-15: a malformed amount is refused and marked invalid', () => {
  const { input, changes } = renderInput({ value: 500, currency: 'USD' });
  act(() => { fireEvent.change(input, { target: { value: '1.2.3' } }); });
  act(() => { fireEvent.blur(input); });
  assert.deepEqual(changes, [], 'a malformed amount is never committed');
  assert.equal(input.value, '5.00');
  assert.equal(input.getAttribute('aria-invalid'), 'true');
});

test('F-15: Enter commits a finished amount', () => {
  const { input, changes, commits } = renderInput({ value: 0, currency: 'USD' });
  act(() => { fireEvent.change(input, { target: { value: '9.99' } }); });
  act(() => { fireEvent.keyDown(input, { key: 'Enter' }); });
  assert.deepEqual(changes, [999]);
  assert.equal(commits.length, 1);
});

test('F-15: an external change refreshes the field', () => {
  const { rerender } = render(<MoneyInput value={100} currency="USD" onChange={() => {}} />);
  assert.equal((screen.getByRole('textbox') as HTMLInputElement).value, '1.00');
  rerender(<MoneyInput value={2500} currency="USD" onChange={() => {}} />);
  assert.equal((screen.getByRole('textbox') as HTMLInputElement).value, '25.00');
});
