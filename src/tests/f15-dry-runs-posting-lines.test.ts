/**
 * F-15: a test run previews the exact posting lines from the save path, says what else a save
 * would change, and counts drafts waiting for review as waiting, never as posted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPreviewPosting, postingOutcomes, postingPreviewLines } from '../areas/accounting/domain/postingPreview';
import { buildHealthCheckReport } from '../lib/ledgerHealthCheck';
import { isPostable } from '../lib/txFilters';
import { dryRunRules } from '../lib/rulesEngine';
import type { AutoRule, ChartAccount, Transaction } from '../types';

const accounts = [
  { id: 'bank', name: 'Bank', code: '1000', type: 'asset', workspaceId: 'ws' },
  { id: 'sales', name: 'Sales', code: '4000', type: 'revenue', workspaceId: 'ws' },
  { id: 'expense', name: 'Office', code: '5000', type: 'expense', workspaceId: 'ws' },
];
const dimensions = [{ id: 'world', name: 'Company', role: 'entity' }];
const tx = (overrides: Partial<Transaction> = {}): Transaction => ({
  id: 'tx1', workspaceId: 'ws', uid: 'u1', date: '2026-12-30', description: 'Paper', status: 'completed',
  currency: 'USD', totalAmountCents: 10000,
  lines: [
    { accountId: 'expense', amountCents: 10000, description: 'Paper', dimensions: { world: 'North', location: 'Shop' } },
    { accountId: 'bank', amountCents: -10000, description: 'Bank leg' },
  ],
  customerId: 'cust1', ...overrides,
} as Transaction);

test('F-15: exact posting lines carry date, account code, side, amount, currency, labels, party and memo', () => {
  const posting = buildPreviewPosting([tx()], {
    accounts: accounts as unknown as Array<Record<string, unknown>>, dimensions,
    parties: { cust1: { name: 'Acme', type: 'customer' } },
    workspace: { currency: 'USD' },
  });
  assert.ok(posting);
  assert.equal(posting.balanced, true);
  assert.equal(posting.debitTotalCents, 10000);
  assert.equal(posting.creditTotalCents, 10000);
  assert.equal(posting.wouldPost, true);
  const debit = posting.lines.find(line => line.accountId === 'expense')!;
  assert.deepEqual([debit.date, debit.accountCode, debit.accountName, debit.debitCents, debit.creditCents], ['2026-12-30', '5000', 'Office', 10000, 0]);
  assert.deepEqual([debit.currency, debit.company, debit.labels?.location, debit.partyName, debit.memo], ['USD', 'North', 'Shop', 'Acme', 'Paper']);
  assert.ok(postingPreviewLines(posting).some(line => line.includes('5000 Office') && line.includes('Debit USD 100.00')));
});

test('F-15: lines that cannot balance say exactly why', () => {
  const posting = buildPreviewPosting([tx({ lines: [
    { accountId: 'expense', amountCents: 10000 }, { accountId: 'bank', amountCents: -9500 },
  ] })], { accounts: accounts as unknown as Array<Record<string, unknown>>, workspace: { currency: 'USD' } });
  assert.ok(posting);
  assert.equal(posting.balanced, false);
  assert.equal(posting.imbalanceCents, 500);
  assert.match(posting.problems.join(' '), /differ by 5\.00/);
  assert.match(posting.problems.join(' '), /refused/);
  assert.equal(posting.wouldPost, false);
});

test('F-15: a draft or approval-held save stays waiting and never moves a balance', () => {
  const draft = buildPreviewPosting([tx({ status: 'draft' })], {
    accounts: accounts as unknown as Array<Record<string, unknown>>, workspace: { currency: 'USD' },
  })!;
  assert.equal(draft.wouldPost, false);
  assert.equal(draft.waitingForReview, true);
  assert.equal(draft.balanced, true);
  const outcomes = postingOutcomes(draft);
  assert.equal(outcomes[0].kind, 'draft');
  assert.match(outcomes[0].message, /does not post/);
  const held = buildPreviewPosting([], {
    accounts: accounts as unknown as Array<Record<string, unknown>>, workspace: { currency: 'USD' }, heldStatus: 'pending_approval',
  })!;
  assert.equal(held.waitingForReview, true);
  assert.equal(held.wouldPost, false);
  assert.match(held.problems.join(' '), /no ledger lines/);
  assert.equal(postingOutcomes(held)[0].kind, 'held_for_approval');
});

test('F-15: health check counts drafts as waiting, never as posted figures', () => {
  const draft = tx({ id: 'wait', status: 'draft', isFlagged: true, lines: [
    { accountId: 'uncategorized', amountCents: 10000 }, { accountId: 'bank', amountCents: -10000 },
  ] });
  const pending = tx({ id: 'pending', status: 'pending', totalAmountCents: 999999, lines: [
    { accountId: 'expense', amountCents: 999999 }, { accountId: 'bank', amountCents: -999999 },
  ] });
  assert.equal(isPostable(draft), false);
  assert.equal(isPostable(pending), false);
  const report = buildHealthCheckReport([tx(), draft, pending], [], 'USD');
  assert.equal(report.pending, 2);
  assert.equal(report.results.find(result => result.id === 'trial-balance')!.status, 'pass');
  assert.equal(report.results.find(result => result.id === 'uncategorized')!.status, 'pass');
  assert.equal(report.results.find(result => result.id === 'anomalies')!.status, 'pass');
  const drafts = report.results.find(result => result.id === 'drafts')!;
  assert.equal(drafts.status, 'warn');
  assert.match(drafts.message, /2 drafts are waiting for review/);
});

test('F-15: rule test run shows resulting posting lines and skips drafts waiting for review', () => {
  const rule: AutoRule = {
    id: 'r1', workspaceId: 'ws', name: 'Office rule', isActive: true,
    condition: { descriptionContains: 'Paper' }, action: { targetCategory: 'Supplies' },
  } as AutoRule;
  const draft = tx({ id: 'draft', status: 'draft' });
  const result = dryRunRules([rule], [tx(), draft], {
    workspaceId: 'ws', accounts: accounts as unknown as ChartAccount[], currency: 'USD',
  });
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].transactionId, 'tx1');
  assert.ok(result.matches[0].posting);
  assert.equal(result.matches[0].posting!.lines.length, 2);
  assert.equal(result.matches[0].posting!.balanced, true);
  assert.ok(result.matches[0].outcomes?.some(outcome => outcome.kind === 'posting'));
});
