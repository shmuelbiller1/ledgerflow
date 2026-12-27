/** EASE P-1: "1200/12" typed into any amount box becomes its answer, and the form hears only of finished amounts. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useDialog } from '../hooks/useDialog';
import { MoneyInput } from '../components/ui/MoneyInput';
import { installTypingKeys } from '../areas/platform/ui/typingKeys';
import { decimalText, isSum, sumCents } from '../lib/amountExpression';
import { parseInlineValue } from '../lib/inlineEdit';
import { readAmountCents } from '../lib/moneyFormat';

afterEach(cleanup);

test('what a sum is, and its answer in the currency', () => {
  assert.deepEqual(['1200/12', '100*1.17', '(40 + 5) / 3', '10-3', '1,200/12', '1200/12=', '=2×3'].map(t => sumCents(t, 'USD')), [10_000, 11_700, 1_500, 700, 10_000, null, 600]);
  assert.deepEqual(['100/3', '1.25*3'].map(t => [sumCents(t, 'JPY'), sumCents(t, 'KWD')]), [[33, 33_333], [4, 3_750]]);
  assert.deepEqual(['-5', '12.50', '100/0', '(5+3', '5+abc', '1,2.3+1', ''].map(t => sumCents(t, 'USD')), [null, null, null, null, null, null, null]);
  assert.equal(isSum('-5'), false);
  assert.deepEqual([decimalText(-1250, 2), decimalText(1200, 2), decimalText(5, 3), decimalText(7, 0)], ['-12.50', '12', '0.005', '7']);
  assert.equal(parseInlineValue('money', '250 + 49.90', 'USD'), 29_990);
  assert.equal(parseInlineValue('money', '250 / 0', 'USD'), null);
});

test('a number in a sum means what it means alone in the box, also where the comma is the decimal mark', () => {
  const Native = Intl.NumberFormat;
  // a browser in German
  Intl.NumberFormat = function (locale?: string, options?: Intl.NumberFormatOptions) { return new Native(locale ?? 'de-DE', options); } as unknown as typeof Intl.NumberFormat;
  try {
    assert.equal(readAmountCents('1,234', { currency: 'KWD' }), 1_234);
    assert.deepEqual([sumCents('1,234*2', 'KWD'), sumCents('12,50+1', 'USD'), sumCents('1.234,50/2', 'USD')], [2_468, 1_350, 61_725]);
  } finally { Intl.NumberFormat = Native; }
  assert.deepEqual([sumCents('1,234*2', 'KWD'), sumCents('1,234*2', 'USD')], [2_468_000, 246_800]);
});

test('an exchange rate box keeps the rate’s own decimals', () => {
  const stop = installTypingKeys();
  try {
    const Rate = () => { const [v, set] = useState('1'); return <><input aria-label="Rate" type="number" step="any" value={v} onChange={e => set(e.target.value)} /><output>{v}</output></>; };
    render(<Rate />);
    const box = screen.getByLabelText<HTMLInputElement>('Rate');
    fireEvent.keyDown(box, { key: '/' });
    fireEvent.input(box, { target: { value: '1/7000' } });
    fireEvent.focusOut(box);
    assert.equal(screen.getByRole('status').textContent, '0.0001428571');
    fireEvent.input(box, { target: { value: '1' } });
    fireEvent.keyDown(box, { key: '/' });
    fireEvent.input(box, { target: { value: '1/.5' } });
    fireEvent.focusOut(box);
    assert.equal(screen.getByRole('status').textContent, '2');
    fireEvent.input(box, { target: { value: '500000' } });
    fireEvent.keyDown(box, { key: '*' });
    fireEvent.input(box, { target: { value: '500000*2' } });
    fireEvent.focusOut(box);
    assert.equal(screen.getByRole('status').textContent, '1000000', 'a large count');
    fireEvent.input(box, { target: { value: '1e-7' } });
    fireEvent.keyDown(box, { key: '*' });
    assert.equal(box.value, '0.0000001*');
    fireEvent.input(box, { target: { value: '0.0000001*2' } });
    fireEvent.focusOut(box);
    assert.equal(screen.getByRole('status').textContent, '0.0000002');
    fireEvent.input(box, { target: { value: '100' } });
    for (const key of ['0', 'Shift', '+']) fireEvent.keyDown(box, { key, shiftKey: key !== '0' });
    assert.deepEqual([box.type, box.value], ['text', '100+'], 'the + of a US keyboard');
    fireEvent.input(box, { target: { value: '100+5' } });
    fireEvent.focusOut(box);
    assert.equal(screen.getByRole('status').textContent, '105');
  } finally { stop(); }
});

test('the money box: the amount follows while the sum is typed, and the answer is shown on leaving', () => {
  const heard: number[] = [];
  const Field = () => { const [v, set] = useState(0); return <MoneyInput value={v} currency="USD" onChange={x => { heard.push(x); set(x); }} />; };
  render(<Field />);
  const box = screen.getByRole<HTMLInputElement>('textbox');
  for (const text of ['1200', '1200/', '1200/1', '1200/12']) {
    fireEvent.change(box, { target: { value: text } });
    assert.notEqual(box.getAttribute('aria-invalid'), 'true', text);
  }
  assert.deepEqual(heard.slice(-1), [10_000]);
  fireEvent.blur(box);
  assert.equal(box.value, '100');
  fireEvent.change(box, { target: { value: '5/0' } });
  fireEvent.blur(box);
  assert.equal(box.getAttribute('aria-invalid'), 'true');
  assert.equal(heard.at(-1), 10_000, 'nothing is made of a sum without an answer');
});

test('Escape forgets a sum in the money box, and does not reach the dialog around it', () => {
  const stop = installTypingKeys();
  let closed = 0;
  const Dialog = () => {
    const [v, set] = useState(10_000);
    const { dialogProps, titleId } = useDialog(() => { closed++; });
    return <div {...dialogProps}><h2 id={titleId}>Invoice</h2><MoneyInput value={v} currency="USD" onChange={set} /><output>{v}</output></div>;
  };
  try {
    render(<Dialog />);
    const box = screen.getByRole<HTMLInputElement>('textbox');
    fireEvent.keyDown(box, { key: '/' });
    fireEvent.change(box, { target: { value: '100/' } });
    fireEvent.change(box, { target: { value: '100/2' } });
    assert.equal(screen.getByRole('status').textContent, '5000');
    fireEvent.keyDown(box, { key: 'Escape' });
    assert.deepEqual([box.value, screen.getByRole('status').textContent, closed], ['100', '10000', 0]);
    fireEvent.keyDown(box, { key: 'Escape' });
    assert.equal(closed, 1, 'the next one is the dialog’s');
  } finally { stop(); }
});

test('a number box: a sum begins after a typed digit, Enter shows the answer, Escape forgets it', () => {
  const stop = installTypingKeys();
  let saved = 0;
  const Form = () => {
    const [value, setValue] = useState('');
    return <><input aria-label="Amount" type="number" step="0.01" value={value} onChange={e => setValue(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter') saved++; }} /><output>{value}</output></>;
  };
  try {
    render(<Form />);
    const box = screen.getByLabelText<HTMLInputElement>('Amount');
    const heard = () => screen.getByRole('status').textContent;
    const type = (text: string) => { for (const key of text) if (fireEvent.keyDown(box, { key })) fireEvent.input(box, { target: { value: `${box.value}${key}` } }); };
    type('1200/7');
    assert.equal(box.value, '1200/7');
    assert.equal(heard(), '1200', 'the form does not hear of half a sum');
    fireEvent.keyDown(box, { key: 'Enter' });
    assert.deepEqual([box.value, heard(), box.type, saved], ['171.43', '171.43', 'number', 0]);
    fireEvent.keyDown(box, { key: 'Enter' });
    assert.equal(saved, 1, 'the next Enter is the form’s');
    type('0+1');
    fireEvent.keyDown(box, { key: 'Escape' });
    assert.deepEqual([box.value, heard()], ['171.430', '171.430']);
    // over a selected amount a minus begins a new amount: the browser's own business
    fireEvent.pointerDown(box);
    assert.equal(fireEvent.keyDown(box, { key: '-' }), true);
    assert.equal(box.type, 'number');
    fireEvent.input(box, { target: { value: '80' } });
    type('0*2');
    box.dispatchEvent(new window.Event('change', { bubbles: true })); // as the browser does before a box is left
    assert.equal(heard(), '800');
    fireEvent.focusOut(box);
    assert.deepEqual([box.value, heard()], ['1600', '1600']);
  } finally {
    stop();
  }
});
