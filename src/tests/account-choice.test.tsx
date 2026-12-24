/** EASY-5: one bank account is written out, two are a list, and an account the form does not use is never shown as if it did. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AccountChoice } from '../components/ui/AccountChoice';

const one = { id: 'a', name: 'Checking', code: '1010' }, two = { id: 'b', name: 'Savings' };
afterEach(cleanup);

test('one account in use is text, still found by its label', () => {
  render(<label htmlFor="pay">From bank account<AccountChoice id="pay" accounts={[one]} value="a" onPick={() => undefined} /></label>);
  assert.equal(screen.getByLabelText('From bank account').textContent, '1010 – Checking');
  assert.equal(screen.queryByRole('combobox'), null);
});

test('one account the form has not taken is still a choice to make', () => {
  render(<AccountChoice aria-label="Bank" accounts={[one]} value="" onPick={() => undefined} />);
  assert.ok(screen.getByRole('combobox', { name: 'Bank' }));
});

test('two accounts are a list; none says so', () => {
  const picked: string[] = [];
  const view = render(<AccountChoice aria-label="Bank" accounts={[one, two]} value="a" onPick={id => picked.push(id)} nameOf={a => a.name} />);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b' } });
  assert.deepEqual(picked, ['b']);
  view.rerender(<AccountChoice aria-label="Bank" accounts={[]} value="" onPick={() => undefined} none="Add a bank account first" />);
  assert.ok(screen.getByRole('option', { name: 'Add a bank account first' }));
});
