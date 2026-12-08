/**
 * KBD-2 (owner, 8 Dec: "add the lists and put the best first"): every choice list puts the app's guess first, then
 * what was used most and most recently, then the rest by name; the keyboard picker keeps that order, so Tab takes
 * the best choice.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { accountUses, addUse, fieldUses, fieldValues, rankBest, rankStrings, type Uses } from '../lib/suggestionRanking';
import { forgetPicks, installKeyboardSuggest, orderChoices, pickFieldKey } from '../lib/keyboardSuggest';
import { mileagePlaces } from '../lib/expenseClaims';
import type { Transaction } from '../types';

const TODAY = '2026-12-08';
const tx = (date: string, accountId: string, extra: Partial<Transaction> = {}) =>
  ({ id: `${date}-${accountId}`, date, description: 'x', status: 'completed', lines: [{ accountId, amountCents: 1 }], ...extra }) as unknown as Transaction;

describe('best-first ranking', () => {
  test('recent use outweighs old use; unused choices follow by name', () => {
    const uses = accountUses([
      tx('2025-01-10', 'old'), tx('2025-02-10', 'old'), tx('2025-03-10', 'old'), // three uses, almost two years ago
      tx('2026-12-01', 'recent'), // one use last week
      tx('2026-12-02', 'void', { status: 'void' }), tx('2026-12-02', 'draft', { status: 'draft' }),
    ], TODAY);
    const accounts = ['zeta', 'old', 'alpha', 'recent', 'void', 'draft'].map(id => ({ id, name: id }));
    assert.deepEqual(rankBest(accounts, { idOf: a => a.id, nameOf: a => a.name, uses }).map(a => a.id),
      ['recent', 'old', 'alpha', 'draft', 'void', 'zeta']);
  });

  test("the app's guess goes first even when it was used less", () => {
    const uses: Uses = new Map();
    for (let i = 0; i < 5; i++) addUse(uses, 'busy', TODAY, TODAY);
    const ranked = rankBest([{ id: 'busy' }, { id: 'guess' }], { idOf: a => a.id, nameOf: a => a.id, uses, firstId: 'guess' });
    assert.deepEqual(ranked.map(a => a.id), ['guess', 'busy']);
  });

  test('strings are de-duplicated ignoring case, and values only seen in use are included', () => {
    const uses = fieldUses([tx('2026-12-01', 'a', { payee: 'Amazon' }), tx('2026-11-01', 'a', { payee: 'amazon' }), tx('2026-10-01', 'a', { payee: 'Shufersal' })], t => t.payee, TODAY);
    const out = rankStrings(['Zap', 'AMAZON '], uses);
    assert.equal(out.filter(v => v.toLowerCase() === 'amazon').length, 1);
    assert.equal(out[0].toLowerCase(), 'amazon');
    assert.deepEqual(out.slice(1), ['Shufersal', 'Zap']);
    assert.equal(rankStrings(['ILS', 'USD', 'EUR'], new Map(), 'usd')[0], 'USD');
  });

  test('voided, draft and deleted entries are not suggested and do not count as use', () => {
    const txs = [
      tx('2026-12-01', 'a', { payee: 'Kept' }),
      tx('2026-12-02', 'b', { payee: 'Voided', status: 'void' }),
      tx('2026-12-03', 'c', { payee: 'Draft', status: 'draft' }),
      tx('2026-12-04', 'd', { payee: 'Deleted', deletedAt: '2026-12-05' }),
    ];
    assert.deepEqual(fieldValues(txs, t => t.payee), ['Kept']);
    assert.deepEqual([...fieldUses(txs, t => t.payee, TODAY).keys()], ['Kept']);
    assert.deepEqual([...accountUses(txs, TODAY).keys()], ['a']);
  });

  test('earlier picks in a field come right after the guess; one memory per kind of field', () => {
    const ordered = orderChoices([{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }, { value: 'c', label: 'c', suggested: true }, { value: 'd', label: 'd' }], ['d', 'b']);
    assert.deepEqual(ordered.map(c => c.value), ['c', 'd', 'b', 'a']);
    assert.equal(pickFieldKey(':r5:-account-options-3'), pickFieldKey(':r9:-account-options-0'));
    assert.equal(pickFieldKey('«r1»-payee-list'), '-payee-list');
  });

  test('mileage places are read back from earlier claim lines', () => {
    assert.deepEqual(mileagePlaces([
      'Mileage Office → Client A (12 km × ILS 2.50/km): visit',
      'Mileage Client A → Airport (30 km × ILS 2.50/km)',
      'Per diem (2 days × ILS 300.00)',
      undefined,
    ]), ['Client A', 'Airport', 'Office']);
  });
});

describe('the picker keeps the best-first order', () => {
  let stop: () => void = () => undefined;
  beforeEach(() => { forgetPicks(); stop = installKeyboardSuggest(document); });
  afterEach(() => { stop(); cleanup(); });

  function Field() {
    const [value, setValue] = useState('');
    return (
      <div>
        <input aria-label="Account" list="acct-list-0" value={value} onChange={e => setValue(e.target.value)} />
        <datalist id="acct-list-0">
          <option value="Rent">Rent</option>
          <option value="Repairs">Repairs</option>
          <option value="Refunds" data-suggested="true">Refunds</option>
        </datalist>
        <output data-testid="kept">{value}</output>
      </div>
    );
  }
  const typeIn = (input: HTMLInputElement, text: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const press = (el: Element, k: string) => act(() => { el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
  const shown = () => Array.from(document.querySelectorAll('[role="listbox"] [role="option"]')).map(o => o.textContent);

  test("the guess is first and labelled, so Tab takes it", () => {
    render(<Field />);
    const input = screen.getByLabelText('Account') as HTMLInputElement;
    act(() => input.focus());
    typeIn(input, 'Re');
    assert.deepEqual(shown(), ['Refunds · suggested', 'Rent', 'Repairs']);
    press(input, 'Tab');
    assert.equal(screen.getByTestId('kept').textContent, 'Refunds');
  });

  test('a choice picked before comes next, also on another line of the same kind', () => {
    const { unmount } = render(<Field />);
    let input = screen.getByLabelText('Account') as HTMLInputElement;
    act(() => input.focus());
    typeIn(input, 'Rep');
    press(input, 'Enter');
    assert.equal(screen.getByTestId('kept').textContent, 'Repairs');
    act(() => input.blur());
    unmount();
    render(<Field />);
    input = screen.getByLabelText('Account') as HTMLInputElement;
    act(() => input.focus());
    typeIn(input, 'Re');
    assert.deepEqual(shown(), ['Refunds · suggested', 'Repairs', 'Rent']);
  });
});
