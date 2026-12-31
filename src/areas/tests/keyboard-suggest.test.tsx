/**
 * The keyboard suggestion list (owner, 8 Dec: "select without the mouse … with Tab the first, the rest with the
 * arrows, through the whole program"). Every `<input list>` field gets it from one place, so this test drives a real
 * React controlled field the way the screens use them: the value the screen keeps must be the chosen one.
 */
import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React, { useEffect, useRef, useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { installKeyboardSuggest, matchSuggestions, firstMatchIsOffered } from '../lib/keyboardSuggest';

const choices = ['Checking', 'Cash on hand', 'Accounts Receivable', 'Rent expense'];

function Field({ onSeen, onEscape }: { onSeen?: (v: string) => void; onEscape?: () => void }) {
  const [value, setValue] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // a dialog closes on Escape the way useDialog does: a listener on its own node
    const node = dialog.current;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onEscape?.(); };
    node?.addEventListener('keydown', onKey);
    return () => node?.removeEventListener('keydown', onKey);
  }, [onEscape]);
  return (
    <div role="dialog" aria-modal="true" ref={dialog}>
      <label htmlFor="acct">Account</label>
      <input id="acct" list="acct-list" value={value} onChange={e => { setValue(e.target.value); onSeen?.(e.target.value); }} />
      <datalist id="acct-list">
        {choices.map(c => <option key={c} value={c} />)}
        <option value="loc_7">Main warehouse</option>
      </datalist>
      <input aria-label="Next" />
      <output data-testid="kept">{value}</output>
    </div>
  );
}

function type(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

function key(target: Element, name: string, init: KeyboardEventInit = {}) {
  const event = new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event;
}

const listbox = () => document.querySelector('[role="listbox"]') as HTMLElement | null;
const shown = () => Array.from(document.querySelectorAll('[role="listbox"] [role="option"]')).map(o => o.textContent);

describe('keyboard suggestion list', () => {
  let stop: () => void = () => undefined;
  beforeEach(() => { stop = installKeyboardSuggest(document); });
  afterEach(() => { stop(); cleanup(); });

  test('matches: the ones that start with the text first, then the ones that contain it', () => {
    const list = ['Rent expense', 'Accounts Receivable', 'Recurring'].map(v => ({ value: v, label: v }));
    assert.deepEqual(matchSuggestions(list, 're').map(c => c.value), ['Rent expense', 'Recurring', 'Accounts Receivable']);
    assert.equal(firstMatchIsOffered(matchSuggestions(list, 'ceiv'), 'ceiv'), false);
    assert.equal(firstMatchIsOffered(matchSuggestions(list, 'ren'), 'ren'), true);
  });

  test('typing opens the list with the first match highlighted, and Tab takes it', () => {
    render(<Field />);
    const input = screen.getByLabelText('Account') as HTMLInputElement;
    act(() => input.focus());
    assert.equal(input.getAttribute('role'), 'combobox');
    assert.equal(input.hasAttribute('list'), false, 'the browser popup is off while the field has focus');
    type(input, 'ch');
    assert.deepEqual(shown(), ['Checking']);
    assert.equal(input.getAttribute('aria-expanded'), 'true');
    assert.equal(input.getAttribute('aria-activedescendant'), listbox()!.querySelector('[aria-selected="true"]')!.id);
    const tab = key(input, 'Tab');
    assert.equal(tab.defaultPrevented, false, 'focus still moves on');
    assert.equal(input.value, 'Checking');
    assert.equal(screen.getByTestId('kept').textContent, 'Checking', 'the screen keeps the chosen value');
    assert.equal(listbox()!.style.display, 'none');
  });

  test('arrows move through the choices and Enter takes one without submitting', () => {
    render(<Field />);
    const input = screen.getByLabelText('Account') as HTMLInputElement;
    act(() => input.focus());
    type(input, 'c');
    assert.deepEqual(shown(), ['Checking', 'Cash on hand', 'Accounts Receivable', 'Main warehouse · loc_7']);
    key(input, 'ArrowDown');
    key(input, 'ArrowDown');
    key(input, 'ArrowUp');
    assert.equal(listbox()!.querySelector('[aria-selected="true"]')!.textContent, 'Cash on hand');
    const enter = key(input, 'Enter');
    assert.equal(enter.defaultPrevented, true);
    assert.equal(screen.getByTestId('kept').textContent, 'Cash on hand');
  });

  test('ArrowDown on an empty field opens every choice; a choice whose value is an id shows its name', () => {
    render(<Field />);
    const input = screen.getByLabelText('Account') as HTMLInputElement;
    act(() => input.focus());
    key(input, 'ArrowDown');
    assert.equal(shown().length, 5);
    assert.equal(shown()[4], 'Main warehouse · loc_7');
    key(input, 'ArrowUp');
    key(input, 'Enter');
    assert.equal(screen.getByTestId('kept').textContent, 'loc_7');
  });

  test('a match only in the middle is not highlighted, so Tab keeps a new name as typed', () => {
    render(<Field />);
    const input = screen.getByLabelText('Account') as HTMLInputElement;
    act(() => input.focus());
    type(input, 'ceiv');
    assert.deepEqual(shown(), ['Accounts Receivable']);
    assert.equal(listbox()!.querySelector('[aria-selected="true"]'), null);
    key(input, 'Tab');
    assert.equal(screen.getByTestId('kept').textContent, 'ceiv');
  });

  test('Escape closes the list and keeps the dialog open; a second Escape reaches the dialog', () => {
    let escapes = 0;
    render(<Field onEscape={() => { escapes += 1; }} />);
    const input = screen.getByLabelText('Account') as HTMLInputElement;
    act(() => input.focus());
    type(input, 'ren');
    key(input, 'Escape');
    assert.equal(escapes, 0);
    assert.equal(listbox()!.style.display, 'none');
    assert.equal(screen.getByTestId('kept').textContent, 'ren');
    key(input, 'Escape');
    assert.equal(escapes, 1);
  });

  test('a click on a choice takes it; leaving the field puts the list attribute back', () => {
    render(<Field />);
    const input = screen.getByLabelText('Account') as HTMLInputElement;
    act(() => input.focus());
    type(input, 'rent');
    const option = listbox()!.querySelector('[role="option"]') as HTMLElement;
    act(() => { option.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
    assert.equal(screen.getByTestId('kept').textContent, 'Rent expense');
    act(() => (screen.getByLabelText('Next') as HTMLInputElement).focus());
    assert.equal(input.getAttribute('list'), 'acct-list');
    assert.equal(input.hasAttribute('role'), false);
  });
});
