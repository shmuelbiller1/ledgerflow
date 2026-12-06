/**
 * Settings → Scheduled reports (K-28): owners add a schedule (a bad address refused, nothing saved),
 * send one now and stop one; others only see the list.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ScheduledReportsSettings from '../components/platform/settings/ScheduledReportsSettings';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { getSupabase } from '../lib/db/client';
import { listCompletions } from '../lib/inlineEdit';

const realFetch = globalThis.fetch;
const stub = () => {
  const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method || 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : {} });
    const body = url.includes('/send-now') ? { status: 'success', sent: 1, failed: [], period: { label: '2026-09' } } : null;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return calls;
};
const withSchedules = (role: 'owner' | 'viewer', scheduledReports: unknown[]) => {
  const ws = setComponentWorkspace(role);
  useAuthStore.setState({ workspaces: [{ ...ws, scheduledReports } as never] });
};
const pl = { id: 'pl', report: 'profit-and-loss', frequency: 'monthly', recipients: ['owner@example.com'] };

describe('Scheduled reports settings', () => {
  afterEach(async () => { cleanup(); globalThis.fetch = realFetch; await getSupabase().auth.dispose(); });

  test('add: a bad address is refused and nothing saved; a good one is saved with the others', async () => {
    withSchedules('owner', [pl]);
    const calls = stub();
    render(<ScheduledReportsSettings />);
    fireEvent.change(screen.getByLabelText('Report'), { target: { value: 'balance-sheet' } });
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'weekly' } });
    fireEvent.change(screen.getByLabelText('Email to (commas between addresses)'), { target: { value: 'not-an-address' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })); });
    assert.equal(calls.filter(c => c.url.includes('/commands/workspace.settings')).length, 0);
    fireEvent.change(screen.getByLabelText('Email to (commas between addresses)'), { target: { value: 'a@b.co, c@d.org' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })); });
    await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/workspace.settings'))));
    const saved = (calls.find(c => c.url.includes('/commands/workspace.settings'))!.body as
      { input: { scheduledReports: Array<Record<string, unknown>> } }).input.scheduledReports;
    assert.equal(saved.length, 2);
    assert.deepEqual([saved[1].report, saved[1].frequency, saved[1].recipients], ['balance-sheet', 'weekly', ['a@b.co', 'c@d.org']]);
  });

  test('Send now asks the server; stopping saves the list without it', async () => {
    withSchedules('owner', [pl]);
    const calls = stub();
    render(<ScheduledReportsSettings />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send Profit and loss now' })); });
    await waitFor(() => assert.ok(calls.some(c => c.url.endsWith('/report-schedules/pl/send-now'))));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop Profit and loss monthly' })); });
    await waitFor(() => assert.ok(calls.some(c => c.url.includes('/commands/workspace.settings'))));
    assert.deepEqual((calls.find(c => c.url.includes('/commands/workspace.settings'))!.body as
      { input: { scheduledReports: unknown[] } }).input.scheduledReports, []);
  });

  test('a viewer sees the list but cannot change it', () => {
    withSchedules('viewer', [pl]);
    stub();
    render(<ScheduledReportsSettings />);
    assert.ok(screen.getByText('Profit and loss'));
    assert.equal(screen.queryByRole('button', { name: 'Add' }), null);
    assert.equal(screen.queryByRole('button', { name: /Send .* now/ }), null);
  });
  describe('who a report goes to changes in place (I-22)', () => {
    const title = 'Click to edit who profit and loss monthly is sent to';
    const label = 'Who Profit and loss monthly is sent to';
    const edit = async (value: string) => {
      await act(async () => { fireEvent.click(screen.getByTitle(title)); });
      const input = screen.getByLabelText(label) as HTMLInputElement;
      fireEvent.change(input, { target: { value } });
      await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    };
    const settingsSaves = <T extends { url: string }>(calls: T[]) => calls.filter(c => c.url.includes('/commands/workspace.settings'));

    test('an owner types new addresses on the schedule; the rest of it and the other schedules are saved unchanged', async () => {
      const bs = { id: 'bs', report: 'balance-sheet', frequency: 'weekly', recipients: ['books@example.com'] };
      withSchedules('owner', [pl, bs]);
      const calls = stub();
      render(<ScheduledReportsSettings />);
      await edit('a@b.co; c@d.org');
      await waitFor(() => assert.equal(settingsSaves(calls).length, 1));
      const saved = (settingsSaves(calls)[0].body as { input: { scheduledReports: unknown[] } }).input.scheduledReports;
      assert.deepEqual(saved, [{ ...pl, recipients: ['a@b.co', 'c@d.org'] }, bs]);
    });

    test('I-23: the box suggests the addresses the schedules already use, added to those typed', async () => {
      const bs = { id: 'bs', report: 'balance-sheet', frequency: 'weekly', recipients: ['books@example.com', 'Owner@example.com'] };
      withSchedules('owner', [pl, bs]);
      stub();
      render(<ScheduledReportsSettings />);
      await act(async () => { fireEvent.click(screen.getByTitle(title)); });
      const input = screen.getByLabelText(label) as HTMLInputElement;
      const options = () => [...(input.list?.querySelectorAll('option') || [])].map(o => o.getAttribute('value'));
      // owner@ is on both schedules (any case is one) and already in this box; books@ is offered after it
      assert.ok(options().includes('owner@example.com, books@example.com'));
      assert.ok(!options().some(o => /owner@example\.com, owner@example\.com/i.test(o || '')), 'an address already typed is not offered again');
    });

    test('no address, or a bad one, is refused before anything is saved', async () => {
      withSchedules('owner', [pl]);
      const calls = stub();
      render(<ScheduledReportsSettings />);
      await edit('');
      // still open after the refusal: type the next try into it
      const input = screen.getByLabelText(label) as HTMLInputElement;
      fireEvent.change(input, { target: { value: 'not-an-address' } });
      await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
      assert.ok(screen.getByLabelText(label), 'still open to fix');
      assert.equal(settingsSaves(calls).length, 0);
    });

    test('a refusal from the server keeps what was typed open to fix', async () => {
      withSchedules('owner', [pl]);
      globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'error', message: 'Forbidden' }), { status: 403, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
      render(<ScheduledReportsSettings />);
      await edit('a@b.co');
      await waitFor(() => assert.equal((screen.getByLabelText(label) as HTMLInputElement).value, 'a@b.co'));
    });

    test('a viewer sees the addresses as plain text', () => {
      withSchedules('viewer', [pl]);
      stub();
      render(<ScheduledReportsSettings />);
      assert.equal(screen.queryByTitle(title), null);
      assert.ok(screen.getByText('owner@example.com'));
    });
  });
});

test('I-23 listCompletions: completes the item being typed, keeps the others as typed, any case is one value', () => {
  const pool = ['Wholesale', 'north', 'VIP'];
  assert.deepEqual(listCompletions('', pool), ['Wholesale', 'north', 'VIP']);
  assert.deepEqual(listCompletions('vip', pool), ['vip, Wholesale', 'vip, north'], 'a whole value is kept, not replaced');
  assert.deepEqual(listCompletions('wholesale, no', pool), ['wholesale, north'], 'the partial last item is completed with what matches it');
  assert.deepEqual(listCompletions('a, b, ', pool), ['a, b, Wholesale', 'a, b, north', 'a, b, VIP'], 'after a comma, the next item');
  // the part typed narrows before the limit: the 40th address is offered once its start is typed (Codex P2 on #1176)
  const many = Array.from({ length: 40 }, (_, i) => `user${String(i).padStart(2, '0')}@example.com`);
  assert.equal(listCompletions('', many).length, 30);
  assert.deepEqual(listCompletions('a@b.co, user39', many), ['a@b.co, user39@example.com']);
});
