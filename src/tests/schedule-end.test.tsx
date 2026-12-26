/**
 * CD-01: a schedule can have a last day, and an entry of the journal can be recorded again on a day to come, once or
 * until a day. By hand: monthly from 31 January until 30 April runs on 31 Jan, 28 Feb, 31 Mar and 30 Apr: four times.
 */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { canRepeatFrom, repeatingEntry, runsLeft, withEnd } from '../areas/accounting/domain/scheduleEnd';
import JournalView, { type JournalListEntry } from '../components/ledger/JournalView';
import RecurringTransactionsView from '../components/ledger/RecurringTransactionsView';
import { cashForecast13Week } from '../lib/cashForecast13Week';
import { addDaysYMD, getLocalDateISO } from '../lib/calendarDate';
import { getSupabase } from '../lib/db/client';
import { findDueRecurring } from '../lib/recurringEngine';
import { estimateDraftsDue } from '../lib/recurringEstimates';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { RecurringTransaction, Transaction } from '../types';
import { inlineEditName } from './helpers/inlineEditName';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const plan = { id: 'r1', workspaceId: 'component-workspace', description: 'Van loan', type: 'entry', frequency: 'monthly', nextOccurrence: '2026-01-31', anchorDay: 31,
  endDate: '2026-04-30', isActive: true, status: 'active', amountCents: 1_000, template: {}, createdAt: '2026-01-01' } as unknown as RecurringTransaction;

describe('the last day of a schedule', () => {
  test('counts the runs left, and nothing is made after it however late the job comes', () => {
    assert.equal(runsLeft(plan), 4);
    assert.equal(runsLeft({ ...plan, endDate: undefined }), null);
    assert.equal(runsLeft({ ...plan, endDate: '2026-01-30' }), 0);
    const days = (rule: RecurringTransaction) => findDueRecurring([rule], '2026-12-25').generatedTransactions.map(g => g.transaction.date);
    assert.deepEqual(days(plan), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    assert.deepEqual(days({ ...plan, endDate: '2026-01-31' }), ['2026-01-31'], 'only once');
    assert.deepEqual(days({ ...plan, endDate: '2026-01-30' }), []);
    assert.equal(days({ ...plan, endDate: '' }).length, 11, 'without a last day it goes on');
    assert.equal(estimateDraftsDue([plan], '2026-12-25').length, 4);
  });

  test('a schedule without any day is never due and does not stop the others', () => {
    const dayless = { ...plan, id: 'r2', nextOccurrence: undefined, createdAt: undefined } as unknown as RecurringTransaction;
    assert.deepEqual(findDueRecurring([dayless, plan], '2026-12-25').generatedTransactions.map(g => g.templateId), ['r1', 'r1', 'r1', 'r1']);
  });

  test('the cash forecast stops with it', () => {
    const forecast = (endDate?: string) => cashForecast13Week({ asOf: '2026-01-01', homeCurrency: 'USD', openingCashCents: 0, invoices: [], bills: [],
      recurring: [{ id: 'r1', label: 'Van loan', amountCents: 1_000, frequency: 'weekly', nextOccurrence: '2026-01-05', endDate, isActive: true, status: 'active', direction: 'outflow' }] });
    const lines = (endDate?: string) => JSON.stringify(forecast(endDate)).match(/"r1@/g)?.length ?? 0;
    assert.equal(lines('2026-01-19'), 3);
    assert.ok(lines() > 10);
  });

  test('a new last day ends a schedule, or starts a finished one again', () => {
    assert.deepEqual(withEnd(plan, '2026-01-30'), { endDate: '2026-01-30', isActive: false, status: 'completed' });
    assert.deepEqual(withEnd({ ...plan, status: 'paused' }, '2026-09-30'), { endDate: '2026-09-30' }, 'a paused one stays paused');
    assert.deepEqual(withEnd({ ...plan, status: 'completed' }, ''), { endDate: '', isActive: true, status: 'active' });
    assert.equal(canRepeatFrom('2026-01-31', '', '2026-02-01'), false, 'not in the past');
    assert.equal(canRepeatFrom('2026-03-01', '2026-02-28', '2026-02-01'), false);
    assert.equal(canRepeatFrom('2026-03-01', '2026-03-01', '2026-02-01'), true);
  });
});

describe('the screens', () => {
  afterEach(async () => { cleanup(); await getSupabase().auth.dispose(); });

  test('the list says when a schedule ends and how many runs are left; a finished one says so', async () => {
    setComponentWorkspace('bookkeeper');
    markComponentCollectionsLoaded('recurring');
    useLedgerStore.setState({ recurring: [plan, { ...plan, id: 'r2', description: 'Old plan', isActive: false, status: 'completed' }, { ...plan, id: 'r3', description: 'Rent', endDate: undefined }] });
    const calls = stubFetchWithBodies(200, null);
    render(<RecurringTransactionsView />);
    const row = (name: RegExp) => screen.getAllByRole('row').find(r => name.test(r.textContent || ''))!;
    assert.match(row(/Van loan/).textContent!, /4 more/);
    assert.match(row(/Rent/).textContent!, /No end/);
    assert.match(row(/Old plan/).textContent!, /Finished/);
    assert.equal(within(row(/Old plan/)).queryByRole('button', { name: /Resume/ }), null, 'a new last day starts it again, not Resume');
    fireEvent.click(screen.getByRole('button', { name: inlineEditName('Edit Last day of Van loan') }));
    fireEvent.change(screen.getByLabelText('Last day of Van loan'), { target: { value: '2026-01-15' } });
    await act(async () => { fireEvent.keyDown(screen.getByLabelText('Last day of Van loan'), { key: 'Enter' }); });
    const saved = calls.find(c => c.url.includes('/commands/record.save'))?.body as { input: { data: Record<string, unknown> } };
    assert.deepEqual([saved.input.data.endDate, saved.input.data.isActive, saved.input.data.status], ['2026-01-15', false, 'completed']);
  });

  test('an entry typed in the journal is scheduled again: once, or until a day', async () => {
    const entry: JournalListEntry = { id: 'e1', uid: 'u', workspaceId: 'w', date: '2026-01-05', description: 'Van loan', createdAt: '', kind: 'journal', lines: [] };
    const asked: unknown[] = [];
    let ok = false;
    render(<JournalView journalEntries={[entry, { ...entry, id: 'e2', description: 'Undone', reversedBy: 'x' }]} formatCurrency={String} canEdit onRepeat={async (e, repeat) => { asked.push([e.id, repeat]); return ok; }} />);
    assert.equal(screen.queryByRole('button', { name: /Repeat Undone/ }), null);
    fireEvent.click(screen.getByRole('button', { name: 'Repeat Van loan (Jan 05, 2026)' }));
    const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Schedule it' });
    assert.ok(save().disabled, 'no day yet');
    const first = addDaysYMD(getLocalDateISO(), 10);
    fireEvent.change(screen.getByLabelText('From'), { target: { value: first } });
    await act(async () => { fireEvent.click(save()); });
    assert.deepEqual(asked, [['e1', { frequency: 'monthly', first, last: '' }]]);
    assert.ok(save(), 'what was typed stays when it was not saved');
    ok = true;
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'once' } });
    await act(async () => { fireEvent.click(save()); });
    assert.deepEqual(asked[1], ['e1', { frequency: 'monthly', first, last: first }]);
    await waitFor(() => assert.equal(screen.queryByRole('button', { name: 'Schedule it' }), null));
  });
});

describe('the daily job', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  test('an entry repeated until a day is recorded with its lines and labels, then the schedule is finished', async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const { processRecurring } = await import('../server/services/recurringService');
    const { getDb } = await import('../server/db/firestore');
    const db = getDb(), ws = `ws_end_${crypto.randomBytes(4).toString('hex')}`, uid = `${ws}-owner`;
    try {
      await db.collection('workspaces').doc(ws).set({ uid, name: 'Ends Co', currency: 'EUR', timezone: 'UTC' });
      await db.collection('chartAccounts').doc(`${ws}_loan`).set({ workspaceId: ws, name: 'Van loan', type: 'liability', code: '2500' });
      await db.collection('chartAccounts').doc(`${ws}_bank`).set({ workspaceId: ws, name: 'Bank', type: 'asset', category: 'Cash', code: '1000' });
      const typed = { id: 't', uid, workspaceId: ws, date: '2026-01-05', description: 'Van loan', currency: 'EUR', exchangeRate: 1, totalAmountCents: 70_000, createdAt: '', status: 'completed',
        lines: [{ accountId: `${ws}_loan`, amountCents: 70_000, dimensions: { vehicle: 'van' } }, { accountId: `${ws}_bank`, amountCents: -70_000 }] } as unknown as Transaction;
      const schedule = repeatingEntry(typed, { frequency: 'monthly', first: '2026-02-05', last: '2026-04-04' });
      assert.equal(schedule.amountCents, 70_000);
      await db.collection('recurring').doc(`${ws}_r`).set({ ...schedule, workspaceId: ws, uid, createdAt: '2026-01-05T00:00:00Z' });
      const saved = async () => (await db.collection('recurring').doc(`${ws}_r`).get()).data();
      assert.equal((await processRecurring(db, '2026-02-05', ws)).processedCount, 1);
      assert.deepEqual([(await saved())?.isActive, (await saved())?.status], [true, 'active']);
      assert.equal((await processRecurring(db, '2026-06-30', ws)).processedCount, 1, 'only 5 March: 5 April is after the last day');
      assert.deepEqual([(await saved())?.isActive, (await saved())?.status, (await saved())?.generatedCount], [false, 'completed', 2]);
      assert.equal((await processRecurring(db, '2026-12-31', ws)).processedCount, 0);
      const entries = (await db.collection('transactions').where('workspaceId', '==', ws).get()).docs.map(d => d.data()).sort((a, b) => String(a.date).localeCompare(String(b.date)));
      assert.deepEqual(entries.map(e => [e.date, e.lines[0].amountCents, e.lines[0].dimensions?.vehicle, e.lines[1].amountCents]), [['2026-02-05', 70_000, 'van', -70_000], ['2026-03-05', 70_000, 'van', -70_000]]);
    } finally {
      for (const table of ['recurring', 'transactions', 'chartAccounts', 'notifications', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
      await db.terminate();
    }
  });
});
