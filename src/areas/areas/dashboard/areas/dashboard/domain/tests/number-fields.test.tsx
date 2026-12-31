/** P2-23: a number box keeps the amount that was typed or pasted, whatever the wheel does and however the amount is written. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { guardNumberFields, pastedNumber } from '../lib/numberFields';

afterEach(cleanup);

test('an amount as other programs write it, as plain digits; never a guess', () => {
  const read = Object.fromEntries(['1,250.00', '$1,250.00', '1.250,00', '1.250.000', '12,50', '1 250,5', '(12.00)', '-$3.10', '12.50-', '₪1,250.50', 'USD 12.50', '1,234.567', '12,34,567.00', '1,250',
    '1,2.3', '3 + 4', 'about 5', '12/31/2026', ''].map(text => [text, pastedNumber(text)]));
  assert.deepEqual(read, {
    '1,250.00': '1250.00', '$1,250.00': '1250.00', '1.250,00': '1250.00', '1.250.000': '1250000', '12,50': '12.50', '1 250,5': '1250.5', '(12.00)': '-12.00', '-$3.10': '-3.10', '12.50-': '-12.50',
    '₪1,250.50': '1250.50', 'USD 12.50': '12.50', '1,234.567': '1234.567', '12,34,567.00': '1234567.00', '1,250': '1250',
    '1,2.3': null, '3 + 4': null, 'about 5': null, '12/31/2026': null, '': null,
  });
});

function Box() {
  const [value, setValue] = useState('');
  return <><input aria-label="Amount" type="number" value={value} onChange={e => setValue(e.target.value)} /><output>{value}</output></>;
}

test('paste goes into the form; what is no amount leaves the box as it was; the wheel lets go of it', () => {
  const stop = guardNumberFields();
  try {
    render(<Box />);
    const box = screen.getByLabelText<HTMLInputElement>('Amount');
    const paste = (text: string) => {
      const event = createEvent.paste(box, { clipboardData: { getData: () => text } });
      fireEvent(box, event);
      return event.defaultPrevented;
    };
    assert.equal(paste('1.250,00'), true);
    assert.equal(screen.getByRole('status').textContent, '1250.00');
    assert.equal(paste('12/31/2026'), true, 'a date does not become 12312026');
    assert.equal(screen.getByRole('status').textContent, '1250.00');
    assert.equal(paste('42.10'), false, 'a plain number is the browser’s own business');
    box.focus();
    fireEvent.wheel(box);
    assert.notEqual(document.activeElement, box);
  } finally {
    stop();
  }
});
