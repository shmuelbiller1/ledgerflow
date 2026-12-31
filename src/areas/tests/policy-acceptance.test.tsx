import './helpers/dom';
import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react';
import { POLICY_VERSION, hasAcceptedCurrentPolicy, policyAcceptanceRecord, readPolicyAcceptance } from '../lib/legal/policy';
import { PolicyAcceptanceScreen } from '../components/legal/PolicyAcceptanceScreen';

afterEach(() => cleanup());

describe('Policy acceptance record', () => {
  test('records the current version, the time and where it was accepted', () => {
    const r = policyAcceptanceRecord('signup', new Date('2026-12-20T10:00:00Z'));
    assert.deepEqual(r, { version: POLICY_VERSION, acceptedAt: '2026-12-20T10:00:00.000Z', via: 'signup' });
    assert.equal(hasAcceptedCurrentPolicy(r), true);
  });

  test('an older version, a missing record or a malformed one is not accepted', () => {
    assert.equal(hasAcceptedCurrentPolicy(null), false);
    assert.equal(hasAcceptedCurrentPolicy(readPolicyAcceptance(undefined)), false);
    assert.equal(hasAcceptedCurrentPolicy(readPolicyAcceptance({ version: '2025-01-01', acceptedAt: '2025-01-01T00:00:00Z' })), false);
    assert.equal(readPolicyAcceptance({ version: POLICY_VERSION, acceptedAt: 'not a date' }), null);
    assert.equal(readPolicyAcceptance({ version: 7, acceptedAt: '2026-12-20T00:00:00Z' }), null);
  });
});

describe('Accept-the-policy screen after sign-in', () => {
  test('nothing is saved until the box is ticked; then the acceptance is saved', async () => {
    let saved = 0;
    render(<PolicyAcceptanceScreen language="en" onAccept={async () => { saved++; }} onSignOut={() => {}} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'I agree, continue' })); });
    assert.match(screen.getByRole('alert').textContent || '', /Terms of Service and Privacy Policy/);
    assert.equal(saved, 0);
    fireEvent.click(screen.getByRole('checkbox', { name: /I have read and agree to the/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'I agree, continue' })); });
    assert.equal(saved, 1);
  });

  test('a failed save says so and keeps the person on the screen', async () => {
    render(<PolicyAcceptanceScreen language="en" onAccept={async () => { throw new Error('offline'); }} onSignOut={() => {}} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /I have read and agree to the/ }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'I agree, continue' })); });
    await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /could not be saved/));
  });

  test('Hebrew reads right to left', () => {
    render(<PolicyAcceptanceScreen language="he" onAccept={async () => {}} onSignOut={() => {}} />);
    assert.equal(screen.getByRole('main').getAttribute('dir'), 'rtl');
    assert.ok(screen.getByRole('button', { name: 'אני מסכים/ה, המשך' }));
  });
});
