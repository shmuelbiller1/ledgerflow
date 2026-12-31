/**
 * MA12 (#1329): the trust flags the practice metrics read are stamped when posting from a suggestion.
 * - The inbox's batch save carries the stamps as dotted `metadata.*` keys — `metadata` itself is never
 *   sent for replacement (PR-029), and the server merges the stamps into the entry's own metadata.
 * - Accepting a suggestion unchanged stamps `suggestedAccountId`; changing the account also stamps
 *   `editedByHuman`. The reconcile-create path stamps the same pair (eg9 pins its side).
 * - `batchProblem` allows exactly these two dotted keys, with the types they must have.
 * - The readers honour them: a posted entry that sits on another account is not "untouched", and
 *   calibration counts a suggested-then-changed entry as overridden.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { makeTransaction } from './fixtures';
import { expenseAccounts } from './helpers/expenseAccounts';
import InboxView from '../components/ledger/InboxView';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { computeNoTouchRate, evaluateCalibratedAutoPost } from '../lib/practiceAutomation';
import { batchProblem } from '../server/services/ledgerBatchUpdate';
import type { Transaction } from '../types';

const accounts = expenseAccounts('meals', 'office');
const guess = (id: string, description: string) => makeTransaction({
  id, workspaceId: 'component-workspace', date: '2026-11-10', description, payee: description, status: 'draft', totalAmountCents: 1500,
  lines: [{ accountId: 'meals', amountCents: 1500 }, { accountId: 'bank', amountCents: -1500 }],
});
const realFetch = globalThis.fetch;
type SentBatch = { url: string; body: { updates?: Array<{ id: string; data: { lines: Array<{ accountId: string }>; [key: string]: unknown } }> } };
let sent: SentBatch[] = [];
beforeEach(() => {
  sent = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    sent.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
    return new Response('{}', { status: String(url).includes('/transactions/batch') ? 200 : 500 });
  }) as typeof fetch;
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('transactions', 'accounts');
  useLedgerStore.setState({ accounts, transactions: [guess('cafe', 'Corner Cafe')] });
});
afterEach(() => { cleanup(); globalThis.fetch = realFetch; useLedgerStore.setState({ transactions: [] }); });

function reviewRows(): HTMLElement[] {
  return Array.from(screen.getByRole('listbox', { name: 'Guesses to review' }).querySelectorAll<HTMLElement>('[data-review-row]'));
}
const savedData = () => {
  const batch = sent.find(s => s.url.includes('/transactions/batch'));
  assert.ok(batch, 'the batch save was sent');
  return batch!.body.updates![0].data;
};

test('MA12: accepting a guess stamps what was suggested, never the metadata object itself', async () => {
  render(<InboxView />);
  const [row] = reviewRows();
  await act(async () => { fireEvent.keyDown(row, { key: 'a' }); });
  const data = savedData();
  assert.equal(data['metadata.suggestedAccountId'], 'meals', 'the suggestion is recorded');
  assert.equal(data['metadata.editedByHuman'], undefined, 'nothing was changed');
  assert.equal('metadata' in data, false, 'metadata itself is never sent for replacement (PR-029)');
  assert.ok(data.lines.some(l => l.accountId === 'meals'), 'filed to the suggested account');
});

test('MA12: changing the account before accepting stamps the change too', async () => {
  render(<InboxView />);
  const [row] = reviewRows();
  row.focus();
  fireEvent.keyDown(row, { key: 'c' });
  fireEvent.change(screen.getByLabelText('Account for Corner Cafe'), { target: { value: 'office' } });
  await act(async () => { fireEvent.keyDown(row, { key: 'a' }); });
  const data = savedData();
  assert.equal(data['metadata.suggestedAccountId'], 'meals', 'the suggestion is still recorded');
  assert.equal(data['metadata.editedByHuman'], true, 'and so is the change away from it');
  assert.equal('metadata' in data, false, 'metadata itself is never sent for replacement (PR-029)');
  assert.ok(data.lines.some(l => l.accountId === 'office'), 'filed to the chosen account');
});

test('MA12: existing entry metadata never travels as dotted batch keys (Codex P1)', async () => {
  useLedgerStore.setState({ transactions: [{ ...guess('jrnl', 'Manual journal'), metadata: { entryClass: 'manual' } }] });
  render(<InboxView />);
  const [row] = reviewRows();
  await act(async () => { fireEvent.keyDown(row, { key: 'a' }); });
  const data = savedData();
  const dotted = Object.keys(data).filter(key => key.startsWith('metadata.'));
  assert.deepEqual(dotted.sort(), ['metadata.suggestedAccountId'], 'only the two allowed stamps, and only when they apply');
  assert.equal('metadata' in data, false, 'the metadata object itself is never sent');
  // the command's own gate accepts exactly this payload — an entryClass key would be a 400
  const updates = sent.find(s => s.url.includes('/transactions/batch'))!.body.updates!;
  assert.equal(batchProblem(updates as never), null);
  // and the local mirror merges rather than replaces
  const local = useLedgerStore.getState().transactions.find(t => t.id === 'jrnl');
  assert.deepEqual(local?.metadata, { entryClass: 'manual', suggestedAccountId: 'meals' });
});

test('MA12: a batch accepts exactly the two trust stamps, with their types', () => {
  assert.equal(
    batchProblem([{ id: 'tx1', data: { 'metadata.suggestedAccountId': 'office', 'metadata.editedByHuman': true } }]),
    null,
    'both stamps pass',
  );
  assert.match(String(batchProblem([{ id: 'tx1', data: { 'metadata.editedByHuman': 'yes' } }])), /not valid/);
  assert.match(String(batchProblem([{ id: 'tx1', data: { 'metadata.suggestedAccountId': 42 } }])), /not valid/);
  assert.match(String(batchProblem([{ id: 'tx1', data: { 'metadata.suggestedAccountId': '' } }])), /not valid/);
  assert.match(
    String(batchProblem([{ id: 'tx1', data: { metadata: { suggestedAccountId: 'office' } } }])),
    /cannot be changed/,
    'replacing metadata wholesale stays refused (PR-029)',
  );
  assert.match(String(batchProblem([{ id: 'tx1', data: { amountCents: 5 } }])), /cannot be changed/);
});

test('MA12: the no-touch reader counts an entry posted on another account as touched', () => {
  const line = {
    id: 'bl1', date: '2026-11-01', status: 'matched', matchedTransactionId: 'tx1',
    ruleIdsApplied: ['r1'], suggestion: { accountId: 'office' },
  };
  const posted = (accountId: string) => [
    { id: 'tx1', status: 'completed', lines: [{ accountId, amountCents: -100 }, { accountId: 'bank', amountCents: 100 }] },
  ] as unknown as Transaction[];

  const kept = computeNoTouchRate([line], posted('office'), '2026-11');
  assert.equal(kept.noTouchCount, 1, 'suggested account kept → untouched');

  const moved = computeNoTouchRate([line], posted('rent'), '2026-11');
  assert.equal(moved.noTouchCount, 0, 'posted elsewhere → not untouched');
  assert.equal(moved.editedAfterRuleCount, 1);
});

test('MA12: calibration counts a suggested-then-changed entry as overridden', () => {
  const make = (count: number, suggested: string, postedTo: string): Transaction[] =>
    Array.from({ length: count }, (_, i) => ({
      id: `h_${suggested}_${postedTo}_${i}`,
      uid: 'u1', workspaceId: 'ws1', date: '2026-10-10',
      description: 'GITHUB INC SUBSCRIPTION', payee: 'GitHub',
      totalAmountCents: 2000, currency: 'USD', status: 'completed', type: 'actual',
      metadata: { suggestedAccountId: suggested },
      lines: [
        { accountId: postedTo, accountName: postedTo, amountCents: 2000 },
        { accountId: 'cash', accountName: 'Cash', amountCents: -2000 },
      ],
    })) as unknown as Transaction[];

  const kept = evaluateCalibratedAutoPost({ payee: 'GitHub', suggestedAccountId: 'acc_saas' }, make(10, 'acc_saas', 'acc_saas'));
  assert.equal(kept.decision, 'auto_post', '10/10 kept as suggested');

  const moved = evaluateCalibratedAutoPost({ payee: 'GitHub', suggestedAccountId: 'acc_saas' }, make(10, 'acc_saas', 'acc_other'));
  assert.equal(moved.decision, 'needs_review', 'the same 10 all posted elsewhere → accuracy 0');
  assert.equal(moved.accuracy, 0);
});
