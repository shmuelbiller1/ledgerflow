/**
 * C-53: Auditor access review CSV — C-35's member access review plus the workspace two-person rule
 * and approval delegations (active outgoing, active incoming, and expired or inactive records).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUDITOR_ACCESS_REVIEW_HEADERS,
  accessReviewRows,
  auditorAccessReviewCsvRows,
  auditorApprovalSummary,
} from '../lib/accessReview';

test('C-53: auditor CSV adds two-person rule, active delegations, and expired or inactive records', () => {
  const rows = accessReviewRows({
    ownerUid: 'u-owner',
    members: ['u-acct', 'u-book', 'u-view'],
    roles: { 'u-acct': 'accountant', 'u-book': 'bookkeeper', 'u-view': 'viewer' },
    requireTwoStep: true,
    auditLogs: [
      { action: 'TWO_STEP_REQUIREMENT_SET', uid: 'u-owner', timestamp: '2026-11-01T10:00:00Z' },
      { action: 'USER_LOGIN', uid: 'u-owner', userEmail: 'owner@acme.test', timestamp: '2026-11-10T10:00:00Z' },
      { action: 'USER_LOGIN', uid: 'u-acct', userEmail: 'acct@acme.test', timestamp: '2026-11-11T10:00:00Z' },
      { action: 'USER_LOGIN', uid: 'u-book', userEmail: 'book@acme.test', timestamp: '2026-11-12T10:00:00Z' },
    ],
  });

  const options = {
    twoPersonRule: true,
    asOfDate: '2026-12-02',
    approvalDelegates: [
      // Active valid delegation: owner -> bookkeeper
      { from: 'u-owner', to: 'u-book', until: '2026-12-31' },
      // Expired delegation: accountant -> owner
      { from: 'u-acct', to: 'u-owner', until: '2026-11-30' },
      // Inactive delegation: owner -> viewer (viewer cannot approve)
      { from: 'u-owner', to: 'u-view', until: '2026-12-20' },
    ],
  };

  const summary = auditorApprovalSummary(rows, options);
  assert.equal(summary.activeCount, 1);
  assert.equal(summary.inactiveCount, 2);
  assert.match(summary.summary, /Two-person rule: On/);
  assert.match(summary.summary, /1 active approval delegation as of 2026-12-02 \(2 expired or inactive on record\)/);

  const csv = auditorAccessReviewCsvRows(rows, options);
  assert.equal(csv.length, 4);
  for (const row of csv) assert.equal(row.length, AUDITOR_ACCESS_REVIEW_HEADERS.length);

  const [ownerRow, acctRow, bookRow, viewRow] = csv;
  assert.equal(ownerRow[9], 'On — may approve others, never own');
  assert.equal(ownerRow[10], 'book@acme.test (u-book) until 2026-12-31');
  assert.equal(ownerRow[11], '');
  assert.match(ownerRow[12], /to u-view until 2026-12-20 \(delegate not an eligible writer\)/);
  assert.match(ownerRow[12], /from acct@acme\.test \(u-acct\) until 2026-11-30 \(expired\)/);

  assert.equal(acctRow[9], 'On — may approve others, never own');
  assert.equal(acctRow[10], '');
  assert.match(acctRow[12], /to owner@acme\.test \(u-owner\) until 2026-11-30 \(expired\)/);

  assert.equal(bookRow[9], 'On — delegated approver for others (invoices & bills), never own');
  assert.equal(bookRow[11], 'owner@acme.test (u-owner) until 2026-12-31');

  assert.equal(viewRow[9], 'On — cannot approve');
  assert.match(viewRow[12], /from owner@acme\.test \(u-owner\) until 2026-12-20 \(delegate not an eligible writer\)/);
});

test('C-53: bookkeeper without an active incoming delegation shows On — cannot approve, and sole approver discloses bill selfApproved exception', () => {
  const rows = accessReviewRows({
    ownerUid: 'u-owner',
    members: ['u-book'],
    roles: { 'u-book': 'bookkeeper' },
    requireTwoStep: false,
    auditLogs: [],
  });
  const options = {
    twoPersonRule: true,
    asOfDate: '2026-12-02',
    approvalDelegates: [{ from: 'u-owner', to: 'u-book', until: '2026-11-01' }],
  };
  const summary = auditorApprovalSummary(rows, options);
  assert.match(summary.summary, /sole-approver exception.*selfApproved/);

  const csv = auditorAccessReviewCsvRows(rows, options);
  assert.equal(
    csv[0][9],
    'On — sole approver: may approve others; never own invoices, may self-approve own over-limit bills (selfApproved)',
  );
  assert.equal(csv[1][9], 'On — cannot approve');
});

