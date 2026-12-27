/** EASE P-5 and P-6: dates by one key, and Ctrl+Enter saves the dialog somebody is typing in. */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { dateForKey, installTypingKeys } from '../areas/platform/ui/typingKeys';
import { MoneyInput } from '../components/ui/MoneyInput';
import { workspaceToday } from '../lib/calendarDate';

afterEach(cleanup);
const wait = () => act(async () => { await new Promise(done => setTimeout(done, 20)); });

test('one key, one date', () => {
  const by = (key: string, value: string, code = `Key${key}`) => dateForKey({ key, code }, value, '2026-12-26');
  assert.deepEqual([by('T', '2026-01-01'), by('+', '2026-12-31', 'Equal'), by('-', '2026-03-01', 'Minus'), by('M', '2028-02-10'), by('H', '2028-02-10'), by('א', '', 'KeyT'), by('+', '', 'Equal'), by('x', '2026-01-01')],
    ['2026-12-26', '2027-01-01', '2026-02-28', '2028-02-01', '2028-02-29', '2026-12-26', '2026-12-27', null]);
});

test('a date box hears them, inside its limits; a minus while typing the date is the browser’s', () => {
  const stop = installTypingKeys();
  const Field = () => { const [v, set] = useState('2026-06-30'); return <><input aria-label="Day" type="date" max="2026-07-01" value={v} onChange={e => set(e.target.value)} /><output>{v}</output></>; };
  try {
    render(<Field />);
    const box = screen.getByLabelText('Day');
    const press = (key: string, code = '') => { fireEvent.keyDown(box, { key, code }); return screen.getByRole('status').textContent; };
    assert.equal(press('+'), '2026-07-01');
    assert.equal(press('+'), '2026-07-01', 'not past the last day allowed');
    press('1');
    assert.equal(press('-'), '2026-07-01');
    assert.equal(press('-'), '2026-06-30');
    assert.equal(press('m', 'KeyM'), '2026-06-01');
    if (workspaceToday() <= '2026-07-01') assert.equal(press('t', 'KeyT'), workspaceToday());
  } finally { stop(); }
});

test('Ctrl+Enter presses the one save button of the dialog, never a button that is off or one of two', async () => {
  const stop = installTypingKeys();
  const pressed: string[] = [];
  const main = (name: string, disabled = false) => <button type="button" className="btn-primary" disabled={disabled} onClick={() => pressed.push(name)}>{name}</button>;
  try {
    render(<>
      <input aria-label="page" />{main('page save')}
      <div role="dialog"><input aria-label="one" />{main('one')}<button type="button">Cancel</button></div>
      <div role="dialog"><input aria-label="two" />{main('two a')}{main('two b')}</div>
      <div role="dialog"><input aria-label="off" />{main('off', true)}</div>
      <div role="dialog"><form onSubmit={e => { e.preventDefault(); pressed.push('form'); }}><textarea aria-label="form" /><button type="submit">Save</button></form>{main('beside')}</div>
      <div role="dialog"><input aria-label="own" onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); pressed.push('its own'); } }} />{main('own')}</div>
      <div role="dialog"><MoneyInput value={5} currency="USD" onChange={() => {}} ariaLabel="money" />{main('money')}</div>
    </>);
    for (const field of ['page', 'one', 'two', 'off', 'form', 'own', 'money']) {
      screen.getByLabelText(field).focus();
      fireEvent.keyDown(screen.getByLabelText(field), { key: 'Enter', ctrlKey: true });
      await wait();
    }
    assert.deepEqual(pressed, ['one', 'form', 'its own', 'money']);
    fireEvent.keyDown(screen.getByLabelText('one'), { key: 'Enter' });
    await wait();
    assert.equal(pressed.length, 4, 'a plain Enter is as before');
  } finally { stop(); }
});
