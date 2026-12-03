/**
 * Audit #1002, MU-01: amounts typed or shown in a screen are read and written in the document
 * currency's own minor units, not cents. Hand-checked: ¥1,250 is 1250 minor units (no decimals),
 * $12.50 is 1250, KWD 1.250 is 1250 (three decimals). Before the fix each screen scaled by 100, so
 * ¥1,250 became 125000 and KWD 1.250 was refused or saved as 125.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { formatDecimal, readAmountCents } from '../lib/utils';
import { blankEstimateLine, estimateLinesProblem } from '../lib/estimateLines';
import { TruthEngine } from '../modules/integrity/TruthEngine';
import ExpenseClaims, { type NewClaim } from '../components/purchases/ExpenseClaims';
import { makeChartAccount } from './fixtures';
import type { Vendor } from '../types';

const CASES = [
  { currency: 'JPY', typed: '1250', minor: 1250, shown: '1250' },
  { currency: 'USD', typed: '12.50', minor: 1250, shown: '12.50' },
  { currency: 'KWD', typed: '1.250', minor: 1250, shown: '1.250' },
] as const;

describe('MU-01: the amount helpers screens use round-trip per currency', () => {
  for (const c of CASES) {
    test(`${c.currency}: typed ${c.typed} is ${c.minor} minor units and shows back as ${c.shown}`, () => {
      assert.equal(readAmountCents(c.typed, { currency: c.currency }), c.minor);
      assert.equal(TruthEngine.parseAmountToCents(c.typed, c.currency), c.minor);
      assert.equal(formatDecimal(c.minor, c.currency), c.shown, 'an input pre-filled from minor units');
      assert.equal(readAmountCents(formatDecimal(c.minor, c.currency), { currency: c.currency }), c.minor, 'shown then read is unchanged');
    });
  }

  test('formatDecimal without a currency stays in cents (CSV exports keep their shape)', () => {
    assert.equal(formatDecimal(1005), '10.05');
    assert.equal(formatDecimal(-5), '-0.05');
    assert.equal(formatDecimal(-5, 'JPY'), '-5');
    assert.equal(formatDecimal(5, 'KWD'), '0.005');
  });
});

describe('MU-01: a quote line is priced in the quote currency', () => {
  for (const c of CASES) {
    test(`${c.currency}: a line priced ${c.typed} is ${c.minor} and is accepted`, () => {
      const line = { ...blankEstimateLine('Chair', c.typed, c.currency), quantity: 2, quantityText: '2' };
      assert.equal(line.rateCents, c.minor);
      assert.equal(estimateLinesProblem([{ ...line, amountCents: 2 * line.rateCents }], c.currency), null);
    });
  }
  test('a three-decimal KWD price is not refused as a typo', () => {
    const line = blankEstimateLine('Chair', '1.255', 'KWD');
    assert.equal(line.rateCents, 1255);
    assert.equal(estimateLinesProblem([line], 'KWD'), null);
  });
});

describe('MU-01: an expense claim records the amount in the claim currency', () => {
  const accounts = [makeChartAccount({ id: 'travel', name: 'Travel', type: 'expense', category: 'Operating Expenses' })];
  const vendors = [{ id: 'dana', name: 'Dana', type: 'employee' }] as unknown as Vendor[];
  beforeEach(() => { localStorage.clear(); });
  afterEach(() => cleanup());

  for (const c of CASES) {
    test(`${c.currency}: an expense of ${c.typed} is saved as ${c.minor}`, async () => {
      const submitted: NewClaim[] = [];
      render(<ExpenseClaims bills={[]} vendors={vendors} accounts={accounts} userRole="owner" uid="u1" currency={c.currency}
        onSubmit={claim => { submitted.push(claim); }} onDecide={() => undefined} />);
      fireEvent.click(screen.getByText('New expense claim'));
      fireEvent.change(screen.getByPlaceholderText('Name'), { target: { value: 'Dana' } });
      fireEvent.change(screen.getByLabelText('What, line 1'), { target: { value: 'Taxi' } });
      fireEvent.change(screen.getByLabelText('Category, line 1'), { target: { value: 'travel' } });
      fireEvent.change(screen.getByLabelText('Amount, line 1'), { target: { value: c.typed } });
      fireEvent.click(screen.getByText('Submit for approval'));
      await waitFor(() => assert.equal(submitted.length, 1));
      assert.equal(submitted[0].lines[0].amountCents, c.minor);
    });
  }
});
